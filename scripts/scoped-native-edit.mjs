import { createHash } from 'node:crypto';
import { linkSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { diffRp } from './diff-rp.mjs';
import { assertNotProtected, assertWritable } from './engine.mjs';
import { encodePayload, field, parsePayload, walkNodes } from './parse-payload.mjs';
import { readRp } from './rp-read.mjs';
import { encodeRecord, readRecords, replaceRecords } from './rp-records.mjs';

const usage = 'zee-rp scoped-edit <source.rp> <new-copy.rp> --plan <plan.json>';
const fields = ['text', 'name', 'x', 'y', 'w', 'h'];
const geometry = { x: [101, 'X'], y: [101, 'Y'], w: [105, 'Width'], h: [105, 'Height'] };
const fail = message => { throw new Error('Scoped edit refused: ' + message); };
const plainObject = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const widgetGuid = w => w.guid?.toLowerCase();
const present = (edit, key) => Object.hasOwn(edit, key);
const newValue = (edit, key, before) => present(edit, key) ? edit[key] : before[key];

function validatePlan(plan) {
  if (!plainObject(plan) || Object.keys(plan).some(k => !['page', 'edits'].includes(k))
    || typeof plan.page !== 'string' || !plan.page.trim() || !Array.isArray(plan.edits)
    || plan.edits.length < 1 || plan.edits.length > 100) {
    fail('plan must contain one exact page name and 1–100 edits');
  }
  const guids = new Set();
  const edits = plan.edits.map(edit => {
    if (!plainObject(edit) || Object.keys(edit).some(k => k !== 'guid' && !fields.includes(k))
      || typeof edit.guid !== 'string' || !/^[a-f0-9]{32}$/i.test(edit.guid)
      || !fields.some(k => present(edit, k))) fail('each edit needs a widget GUID and at least one of ' + fields.join(', '));
    const guid = edit.guid.toLowerCase();
    if (guids.has(guid)) fail('repeated widget GUID ' + guid);
    guids.add(guid);
    for (const key of fields.filter(k => present(edit, k))) {
      const value = edit[key];
      if (key === 'text' || key === 'name') {
        if (typeof value !== 'string') fail(key + ' must be a string');
      } else if (!Number.isFinite(value) || (['w', 'h'].includes(key) && value < 0)) {
        fail(key + ' must be finite; dimensions must be non-negative');
      }
    }
    return { ...edit, guid };
  });
  return { page: plan.page, edits };
}

function onePage(rp, page) {
  const matches = rp.pages.filter(p => p.name === page);
  if (matches.length !== 1 || !Number.isInteger(matches[0].record)) fail('expected exactly one editable page named ' + page);
  return matches[0];
}

function oneWidget(page, guid) {
  const matches = page.widgets.filter(w => widgetGuid(w) === guid);
  if (matches.length !== 1) fail('widget ' + guid + ' must be a unique top-level widget on ' + page.name);
  return matches[0];
}

function simpleTextNode(graph, widget) {
  let block = field(widget.body, 'RichTextBlock') ?? field(widget.body, 'TextBlock');
  if (block?.tag === 3) block = graph.objects.get(block.value)?.body;
  if (!block) return;
  const nodes = [];
  walkNodes([block], node => {
    if (node.tag === 1) for (const [key, val] of node.entries) {
      if (key.text === 'Text' && val.tag === 8) nodes.push(val);
    }
  });
  return nodes.length === 1 ? nodes[0] : nodes.length === 0 ? field(block, 'text') : undefined;
}

function utf8Node(node, value, strings, key) {
  if (node?.tag !== 8) fail('no existing simple ' + key + ' field to edit');
  let i = strings.indexOf(value);
  if (i < 0) i = strings.push(value) - 1;
  node.value = i + 1;
  node.text = value;
}

// Reconstruct the only byte-level change the caller authorized independently
// of the writer. Replacing a whole record in the writer is not authorization
// to modify anything other than these exact slots and append-only strings.
function prepare(before, inputPlan) {
  const plan = validatePlan(inputPlan);
  const prior = readRp(before);
  const page = onePage(prior, plan.page);
  const records = readRecords(before);
  const record = records.find(r => r.index === page.record);
  if (record?.className !== 'Axure:Page') fail('page is not a native Page record');
  const graph = parsePayload(record);
  if (!encodeRecord(record, record.strings, encodePayload(graph.roots)).equals(record.raw)) {
    fail('page record cannot be re-encoded byte-for-byte');
  }
  const strings = [...record.strings];
  const targets = new Map();
  for (const edit of plan.edits) {
    const existing = oneWidget(page, edit.guid);
    const widget = graph.objects.get(existing.id);
    if (!widget) fail('widget is not owned by the page record');
    if (!fields.some(k => present(edit, k) && existing[k] !== edit[k])) fail('no visible change planned for ' + edit.guid);
    targets.set(edit.guid, { edit, existing });
    if (present(edit, 'text')) utf8Node(simpleTextNode(graph, widget), edit.text, strings, 'text');
    if (present(edit, 'name')) utf8Node(field(field(widget.body, 'name-block') ?? {}, 'text'), edit.name, strings, 'name');
    const coords = Object.keys(geometry).filter(k => present(edit, k));
    if (!coords.length) continue;
    const style = graph.objects.get(field(widget.body, 'MyStyle')?.value);
    const props = field(style?.body ?? {}, 'PropList')?.items ?? [];
    for (const key of coords) {
      const [code, propName] = geometry[key];
      const matches = props.filter(prop => ((field(prop, 'DOAName')?.value ?? 0) & 0x3fffffff) === code);
      if (matches.length !== 1) fail('missing or ambiguous geometry slot ' + key);
      const prop = matches[0];
      const node = field(field(prop, 'Value') ?? {}, propName);
      if (node?.tag !== 6) fail('unsupported geometry slot ' + key);
      field(prop, 'DOAName').value = (0xc0000000 + code) >>> 0;
      node.value = edit[key];
    }
  }
  const expected = replaceRecords(before, [{ record, raw: encodeRecord(record, strings, encodePayload(graph.roots)) }]);
  const snapshots = visibleWidgets(prior);
  return { plan, page, records, targets, expected, snapshots };
}

function visibleWidgets(project) {
  const widgets = new Map(project.containedWidgets.map(w => [w.record + ':' + w.id, w]));
  for (const page of project.pages) for (const w of page.widgets) widgets.set(page.record + ':' + w.id, w);
  return widgets;
}

function verifyPrepared(before, after, { plan, page, records, targets, expected, snapshots }) {
  const next = readRp(after);
  const structure = {
    unparseable: next.records.unparseable,
    danglingRefs: next.counts.danglingRefs,
    problems: next.counts.problems,
    sentinelSlotsNonZero: next.counts.sentinelSlotsNonZero,
  };
  if (Object.values(structure).some(Boolean)) fail('candidate does not pass structural validation');
  const nextRecords = readRecords(after);
  const untouched = [];
  if (records.length !== nextRecords.length) fail('candidate changed record count');
  for (const original of records) {
    const updated = nextRecords.find(r => r.index === original.index);
    if (!updated || original.className !== updated.className) fail('candidate changed record identities');
    if (original.index === page.record) continue;
    if (!before.subarray(original.offset - 4, original.offset + original.compressedSize)
      .equals(after.subarray(updated.offset - 4, updated.offset + updated.compressedSize))) {
      fail('candidate changed an out-of-scope compressed record #' + original.index);
    }
    untouched.push(original.index);
  }
  if (!after.equals(expected)) fail('candidate changed bytes beyond the exact declared field edits');
  const afterPage = onePage(next, plan.page);
  const allowedReadback = new Map();
  for (const { edit, existing } of targets.values()) {
    const widget = oneWidget(afterPage, edit.guid);
    if (widget.id !== existing.id) fail('candidate changed widget object identities');
    allowedReadback.set(page.record + ':' + existing.id, edit);
  }
  const actual = visibleWidgets(next);
  if (actual.size !== snapshots.size) fail('candidate changed visible widget count');
  for (const [id, existing] of snapshots) {
    const widget = actual.get(id), edit = allowedReadback.get(id) ?? {};
    if (!widget || widgetGuid(widget) !== widgetGuid(existing)) fail('candidate changed widget object identities');
    for (const key of fields) if (widget[key] !== newValue(edit, key, existing)) fail('unexpected readback for widget ' + id + '.' + key);
  }
  const { changes } = diffRp(before, after);
  if (changes.pages.length || changes.variables.length || changes.interactions.length) fail('candidate changed page structure, variables, or interactions');
  for (const change of changes.widgets) {
    const target = targets.get(change.guid?.toLowerCase());
    if (!target || change.kind !== 'modified' || change.page !== plan.page) fail('candidate changed a widget outside the declared scope');
    for (const key of Object.keys(change.changes)) {
      if (key === 'geometry' && Object.keys(geometry).some(k => present(target.edit, k))) continue;
      if ((key === 'name' || key === 'text') && present(target.edit, key)) continue;
      fail('candidate changed an undeclared semantic field: ' + key);
    }
  }
  return {
    status: 'verified',
    page: plan.page,
    changedRecord: page.record,
    unchangedRecords: untouched.length,
    unchangedRecordIndices: untouched,
    editedWidgets: [...targets.values()].map(({ edit, existing }) => ({
      guid: edit.guid,
      changes: Object.fromEntries(fields.filter(k => present(edit, k)).map(k => [k, { before: existing[k], after: edit[k] }])),
    })),
    sourceSha256: hash(before),
    outputSha256: hash(after),
    structure,
  };
}

export function verifyScopedNativeEdit({ before, after, plan }) {
  return verifyPrepared(before, after, prepare(before, plan));
}

export async function scopedNativeEdit({ source, output, plan }) {
  if (typeof source !== 'string' || typeof output !== 'string'
    || extname(source).toLowerCase() !== '.rp' || extname(output).toLowerCase() !== '.rp') fail('source and output must be .rp paths');
  assertNotProtected(source);
  const sourcePath = realpathSync(resolve(source));
  assertNotProtected(sourcePath);
  if (!statSync(sourcePath).isFile()) fail('source must be a regular file');
  const destination = resolve(output);
  assertWritable(destination);
  const directory = realpathSync(dirname(destination));
  const target = join(directory, basename(destination));
  assertWritable(target);
  if (lstatSync(target, { throwIfNoEntry: false })) fail('output already exists; choose a fresh file');
  const before = readFileSync(sourcePath);
  const prepared = prepare(before, plan);
  const { sessionTools } = await import('./mcp-tools.mjs');
  const stage = mkdtempSync(join(directory, '.zee-scoped-'));
  try {
    const draft = join(stage, 'candidate.rp');
    const handler = sessionTools.find(t => t.name === 'rp_patch').handler;
    handler({
      source: sourcePath,
      output: draft,
      cwd: directory,
      edits: [...prepared.targets.values()].map(({ edit: { guid, ...updates }, existing }) =>
        ({ ...updates, target: { record: prepared.page.record, id: existing.id } })),
    });
    const after = readFileSync(draft);
    const report = verifyPrepared(before, after, prepared);
    if (!readFileSync(sourcePath).equals(before)) fail('source bytes changed during the operation');
    // Publish a verified file atomically without replacing even a racing writer's output.
    linkSync(draft, target);
    return { ...report, source: sourcePath, output: target, sourceUnchanged: true };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export async function runScopedNativeEditCli(argv) {
  if (argv.length === 1 && ['--help', '-h'].includes(argv[0])) {
    console.log(usage);
    return;
  }
  const [source, output, flag, planPath] = argv;
  if (argv.length !== 4 || flag !== '--plan') throw new Error(usage);
  assertNotProtected(planPath);
  const plan = JSON.parse(readFileSync(planPath, 'utf8'));
  const result = await scopedNativeEdit({ source, output, plan });
  console.log(JSON.stringify(result, null, 2));
  return result;
}
