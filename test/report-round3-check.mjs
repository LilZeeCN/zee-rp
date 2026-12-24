// Positive workflow regressions from the third external report, through real stdio MCP.
// 特殊形态保留理由（gaps #7）：单会话 MCP stdio 顺序客户端第三轮报告回归，末尾输出 JSON 结构化汇总。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { readRecords } from '../scripts/rp-records.mjs';
import { parsePayload, field } from '../scripts/parse-payload.mjs';
import { readRp } from '../scripts/rp-read.mjs';

const root = process.env.AXURE_TEST_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '..');
const keep = process.env.AXURE_ROUND3_OUTPUT;
const work = keep ? resolve(keep) : mkdtempSync(join(tmpdir(), 'zee-round3-'));
mkdirSync(work, { recursive: true });
const client = new Client({ name: 'round3-workflows', version: '1.0' });
const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'bin/mcp.mjs')], cwd: work,
  env: { ...process.env, AXURE_WRITE_ROOT: work }, stderr: 'pipe' });
const checks = [];
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const fixture = name => JSON.parse(readFileSync(join(root, 'test/fixtures', name), 'utf8'));
const record = name => { checks.push(name); console.log('PASS', name); };
async function call(name, args, error = false) {
  const raw = await client.callTool({ name, arguments: args }, { timeout: 300000 });
  if (name === 'rp_inspect' && args?.view === 'interactions') assert(Buffer.byteLength(JSON.stringify(raw)) < 50000, 'including both MCP content representations');
  const result = raw.structuredContent ?? JSON.parse(raw.content[0].text);
  assert.equal(Boolean(raw.isError), error, JSON.stringify(result));
  return result;
}
async function waitJob(id) {
  const until = Date.now() + 300000;
  while (Date.now() < until) {
    const job = await call('jobs', { action: 'get', id });
    if (!['queued', 'running'].includes(job.status)) return job;
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('job timeout');
}
function allFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? allFiles(join(dir, e.name)) : [join(dir, e.name)]);
}
try {
  await client.connect(transport);
  const info = await call('runtime_info', {});
  assert.equal(info.restartRequired, false);
  assert.equal(info.root, root);
  const runtime = fixture('round3-runtime-rows.json');
  const source = join(work, 'runtime.json'); writeFileSync(source, JSON.stringify(runtime));
  const generated = await call('generate_prototype', { spec: JSON.stringify(runtime), output: 'runtime.rp', compact: false });
  assert.equal(generated.status, 'completed');
  assert.deepEqual(readRp(readFileSync(generated.output)).globalVariables.map(v => v.name).sort(), Object.keys(runtime.variables).sort());
  record('JSON-text spec generates; RP/1 contains only declared globals');
  // generate(spec) stores a snapshot; revise the author-owned source with the same semantics.
  const originals = [source, generated.output, generated.baseline].map(p => [p, hash(p)]);
  const args = { source, rp: generated.output, operations: [{ target: 'p/btn', property: 'text', value: '新按钮' }] };
  for (const async of [false, true]) {
    const reply = await call('revise_prototype', { ...args, dryRun: true, async });
    const result = async ? (await waitJob(reply.id)).result : reply;
    assert.equal(result.status, 'planned');
    record(`runtime data-add dryRun async=${async}`);
  }
  const started = Date.now();
  const job = await call('revise_prototype', { ...args, async: true });
  assert.equal(job.type, 'revise-prototype'); assert.equal(job.status, 'queued');
  assert(Date.now() - started < 5000, 'async revise must return a handle promptly');
  const finished = await waitJob(job.id);
  assert.equal(finished.status, 'completed', JSON.stringify(finished));
  const revised = finished.result;
  assert.equal(revised.status, 'completed');
  assert.equal((await call('rp_inspect', { view: 'verify', path: revised.output })).syncStatus.state, 'in_sync');
  assert(!readdirSync(work).some(n => n.startsWith('.revision-')));
  for (const path of [revised.source, revised.baseline, revised.contactSheet, revised.report, revised.artifacts.ir]) assert(existsSync(path), path);
  assert(!JSON.stringify(revised).includes('.revision-'));
  assert(!readFileSync(revised.baseline, 'utf8').includes('.revision-'));
  for (const path of allFiles(revised.artifacts.directory).filter(p => p.endsWith('.json')))
    assert(!readFileSync(path, 'utf8').includes('.revision-'), path);
  const restored = JSON.parse(readFileSync(revised.source, 'utf8'));
  assert.deepEqual(restored.pages[0].root.children[1].onClick[1].rows, runtime.pages[0].root.children[1].onClick[1].rows);
  for (const [path, digest] of originals) assert.equal(hash(path), digest);
  const cancelled = await call('jobs', { action: 'cancel', id: job.id });
  assert.equal(cancelled.cancelled, false); assert.equal(cancelled.reason, 'already_completed');
  record('async revise publishes durable assets, preserves expressions/inputs, removes staging, syncs cleanly');
  for (const [modeLabel, extra] of [
    ['sync+auto', { output: 'auto' }],
    ['sync+explicit', { output: 'runtime-sync-explicit.rp' }],
    ['async+explicit', { output: 'runtime-async-explicit.rp', async: true }],
    ['async+auto', { output: 'auto', async: true }],
  ]) {
    const reply = await call('revise_prototype', { ...args, ...extra });
    const res = extra.async ? (await waitJob(reply.id)).result : reply;
    assert.equal(res.status, 'completed', modeLabel);
    assert.equal(res.report, join(res.output.replace(/\.rp$/i, '.assets'), 'revision-report.json'), modeLabel);
    assert(existsSync(res.output) && existsSync(res.report), modeLabel);
    assert.equal(JSON.parse(readFileSync(res.report, 'utf8')).output, res.output, modeLabel);
    assert.equal((await call('rp_inspect', { view: 'verify', path: res.output })).syncStatus.state, 'in_sync', modeLabel);
  }
  record('revise_prototype all four modes (sync/async x auto/explicit) publish .rp and .assets cleanly');
  const first = await call('revise_prototype', { ...args, dryRun: true, async: true });
  const queued = await call('revise_prototype', { ...args, dryRun: true, async: true });
  const cancelledQueued = await call('jobs', { action: 'cancel', id: queued.id });
  assert.equal(cancelledQueued.cancelled, true);
  assert.equal(cancelledQueued.reason, 'cancelled_queued');
  assert.equal((await waitJob(first.id)).status, 'completed');
  record('revision queue cancellation leaves the active revision responsive');

  await call('axure_open', { path: revised.output });
  const located = await call('rp_inspect', { view: 'locate', query: '新按钮' });
  const candidate = located.candidates[0];
  assert(candidate);
  for (const encode of [v => v, JSON.stringify]) {
    const target = encode({ record: candidate.record, id: candidate.id, container: candidate.container });
    const inspected = await call('rp_inspect', { view: 'widget', target });
    assert.equal(inspected.id, candidate.id);
    await call('rp_patch', { target, text: '定位验证' });
    await call('rp_patch', { target, name: '精确定位按钮' });
    await call('rp_patch', { target, x: 24 });
    await call('rp_patch', { target, color: '#123456' });
    record(`target ${typeof target}: rp_inspect(widget) + rp_patch(text/rename/geometry/style)`);
  }
  const nested = (await call('rp_inspect', { view: 'locate', query: 'p/rep/item/rt' })).candidates.find(c => c.container.length && c.type !== 'Layer');
  assert(nested);
  for (const encode of [v => v, JSON.stringify]) {
    const target = encode({ record: nested.record, id: nested.id, container: nested.container });
    assert.equal((await call('rp_inspect', { view: 'widget', target })).id, nested.id);
    await call('rp_patch', { target, text: '行内容' });
    await call('rp_patch', { target, name: '行文字' });
    await call('rp_patch', { target, x: 2 });
    await call('rp_patch', { target, color: '#234567' });
  }
  record('container exact target object/JSON-text across rp_inspect & rp_patch');
  for (const spec of [runtime, JSON.stringify(runtime)]) {
    assert.equal((await call('diagnose_prototype', { source: spec })).ok, true);
    const bound = structuredClone(runtime); bound.pages[0].root.children[1].text = '=text(var.seq)';
    assert.equal((await call('diagnose_prototype', { mode: 'binding', source: typeof spec === 'string' ? JSON.stringify(bound) : bound, target: 'p/btn' })).ok, true);
    const sync = await call('sync_prototype', { spec, rp: generated.output, mode: 'lift', outSource: join(work, `lift-${typeof spec}.json`) });
    assert.equal(sync.ok, true);
    const review = await call('diagnose_prototype', { mode: 'image', spec: typeof spec === 'string' ? JSON.stringify({ frames: [] }) : { frames: [] } });
    assert.notEqual(review.status, 'failed');
  }
  record('source/spec object and JSON-text family');

  const masters = fixture('round3-master-slot.json');
  assert.equal((await call('diagnose_prototype', { source: masters })).ok, true);
  const invalid = [
    ['E_PROPERTY', s => { s.pages[1].slot.body[0].adaptive.mob.fontSize = 14; }],
    ['E_ADAPTIVE', s => { s.pages[1].slot.body[0].adaptive.ghost = { w: 200 }; }],
    ['E_SIZE', s => { s.pages[1].slot.body[0].adaptive.mob.w = -1; }],
    ['E_TYPE', s => { s.pages[1].slot.body[0].adaptive.mob.w = 'bad'; }],
    ['E_ADAPTIVE', s => { s.masters.shell_m.layout[0].children[0].adaptive = { mob: { w: 200 } }; }],
    ['E_ADAPTIVE', s => { s.pages[0].slot.body[0].template.children[0].adaptive = { mob: { w: 200 } }; }],
    ['E_ADAPTIVE', s => { delete s.views; s.pages[1].slot.body[0] = { type: 'dynamic-panel', id: 'ap', w: 300, h: 100,
      states: [{ id: 'one', root: { type: 'label', id: 'inside', text: 'x', adaptive: { mob: { w: 200 } } } }] }; }],
  ];
  for (const [code, mutate] of invalid) {
    const bad = structuredClone(masters); mutate(bad);
    const diagnosis = await call('diagnose_prototype', { source: bad }, true);
    assert.equal(diagnosis.diagnostics[0].code, code, JSON.stringify(diagnosis));
    assert(!JSON.stringify(diagnosis).includes('Traceback'));
  }
  record('adaptive legal slot + invalid property/view/size/type/master/repeater rejected during check');
  const withNavigation = structuredClone(masters);
  withNavigation.masters.shell_m.layout[0].children.unshift({ type: 'button', id: 'home', text: '首页', w: 120, h: 36, onClick: [{ goto: 'list' }] });
  const master = await call('generate_prototype', { spec: withNavigation, output: 'master.rp', compact: false });
  assert.equal(master.status, 'completed');
  assert(!JSON.stringify(master.audit).includes('WARN_UNKNOWN_PROP'));
  const records = readRecords(readFileSync(master.output));
  assert.equal(records.filter(r => r.className === 'Axure:Master').length, 1);
  const { sourceMap } = JSON.parse(readFileSync(master.baseline, 'utf8'));
  const bodyLabels = ['list/sum', 'detail/det_t'].map(id => sourceMap.find(s => s.id === id).native[0]);
  let adaptive = false;
  for (const rec of records.filter(r => r.className === 'Axure:Page')) {
    const g = parsePayload(rec), objects = [...g.objects.values()];
    const page = objects.find(o => o.className === 'Axure:Page');
    const diagram = g.objects.get(field(page.body, 'diagram').value);
    const order = field(diagram.body, 'diagram-objects').items.map(i => g.objects.get(i.value));
    const reference = objects.find(o => o.className === 'Axure:DiagramObject:ReferenceDiagramObject');
    assert(reference);
    const name = o => field(field(o.body ?? {}, 'name-block') ?? {}, 'text')?.text ?? '';
    const screen = order.findIndex(o => name(o).endsWith('-img-device-screen-base'));
    const body = bodyLabels.find(label => label.record === rec.index);
    assert(body && screen >= 0);
    assert(screen < order.indexOf(reference));
    assert(order.indexOf(reference) < order.findIndex(o => o.id === body.id));
    assert(objects.some(o => o.className === 'Axure:DiagramObject:Layer'
      && field(o.body, 'DiagramObjects')?.items.some(i => i.value === reference.id)), 'master must share the page scene group');
    const props = field(g.objects.get(field(reference.body, 'MyStyle').value).body, 'PropList').items;
    const loc = props.find(p => field(p, 'DOAName').value === 3221225573);
    assert.equal(field(field(loc, 'Value'), 'X').value, 20);
    assert.equal(field(field(loc, 'Value'), 'Y').value, 20);
    if (body === bodyLabels[1]) adaptive = field(g.objects.get(body.id).body, 'AdaptiveStyles').items.length > 0;
  }
  assert(adaptive);
  const masterEvents = await call('rp_inspect', { view: 'interactions', path: master.output, widget: 'home' });
  assert(masterEvents.contained.some(w => w.master && w.interactions.some(e => e.event === 'OnClick')), 'master definition interactions must survive pagination');
  assert(masterEvents.items.some(w => w.master && w.interactions.some(e => e.event === 'OnClick')));
  const summary = readRp(readFileSync(master.output));
  assert.deepEqual([summary.records.unparseable, summary.counts.danglingRefs, summary.counts.problems], [0, 0, 0]);
  record('master native slots, reference geometry/layer order and adaptive overrides');

  const large = structuredClone(runtime);
  const button = large.pages[0].root.children[1];
  button.onClick = Array.from({ length: 12 }, () => ({ goto: 'p' }));
  large.pages[0].root.children = Array.from({ length: 28 }, (_, i) => ({ ...button, id: `b${i}` }));
  large.pages[0].canvas = [420, 1800];
  large.pages[0].root = { type: 'box', id: 'root', layout: 'column', w: 'fill', h: 'fill', gap: 12,
    children: large.pages[0].root.children };
  const big = await call('generate_prototype', { spec: large, output: 'large.rp' });
  const seen = new Set(); let offset = 0, total;
  do {
    const page = await call('rp_inspect', { view: 'interactions', path: big.output, limit: 5, offset });
    assert(Buffer.byteLength(JSON.stringify(page)) < 50000);
    total = page.total;
    for (const w of page.pages.flatMap(p => p.widgets)) { assert(!seen.has(w.id)); seen.add(w.id); assert.equal(w.interactions[0].cases[0].actions.length, 12); }
    offset = page.nextOffset;
  } while (offset !== null);
  assert.equal(seen.size, total);
  const filtered = await call('rp_inspect', { view: 'interactions', path: big.output, widget: 'p/b5' });
  assert.equal(filtered.total, 1);
  assert.equal(filtered.items.length, 1);
  assert.deepEqual(filtered.items[0].interactions, filtered.pages[0].widgets[0].interactions);
  record('rp_inspect(interactions) pagination complete, bounded responses and logical widget filter');

  const makeButton = id => ({ type: 'button', id, text: id, w: 160, h: 28, onClick: [{ goto: 'mix' }] });
  const mixed = { language: 'rp/1', domain: 'test', variables: { counter: { type: 'number', value: 0 } }, pages: [
    { id: 'mix', canvas: [600, 600], on: { load: [{ set: { $counter: 1 } }] }, root: {
      type: 'box', id: 'root', layout: 'column', w: 'fill', h: 'fill', gap: 12, children: [
        ...Array.from({ length: 4 }, (_, i) => makeButton(`top${i}`)),
        { type: 'dynamic-panel', id: 'panel', w: 'fill', h: 260, states: [{ id: 'one', root: {
          type: 'box', id: 'body', layout: 'column', w: 'fill', h: 'fill', gap: 8,
          children: Array.from({ length: 6 }, (_, i) => makeButton(`nested${i}`)),
        } }] },
      ],
    } },
  ] };
  const mixedRp = await call('generate_prototype', { spec: mixed, output: 'mixed.rp' });
  const mixedArgs = { view: 'interactions', path: mixedRp.output, page: 'mix', limit: 5 };
  const full = await call('rp_inspect', { ...mixedArgs, limit: 100 });
  assert.equal(full.total, 11); assert.equal(full.items.length, 11);
  const initial = await call('rp_inspect', mixedArgs);
  const defaults = await call('rp_inspect', { view: 'interactions', path: mixedRp.output, page: 'mix' });
  assert.deepEqual(defaults.items, full.items, 'omitting both offset and limit starts at the first owner');
  assert.equal(initial.contained.length, 0, 'first page has top-level owners, not nested owners');
  assert.equal(initial.pages[0].pageInteractions.length, 1);
  assert.equal(initial.pages[0].widgets.length, 4);
  assert.equal(initial.items.length, 5, 'unified first page is nonempty');
  for (const skip of [0, 1, 2, 5, 10, 11, 12]) {
    const response = await call('rp_inspect', { ...mixedArgs, offset: skip });
    const expected = full.items.slice(skip, skip + 5);
    assert.deepEqual(response.items, expected, `offset=${skip} must skip owners`);
    assert.equal(response.offset, skip);
    assert.equal(response.returned, expected.length);
    assert.equal(response.hasMore, skip + expected.length < 11);
    assert.equal(response.nextOffset, response.hasMore ? skip + expected.length : null);
  }
  const gathered = [];
  let next = 0;
  do {
    const response = await call('rp_inspect', { ...mixedArgs, offset: next });
    gathered.push(...response.items); next = response.nextOffset;
  } while (next !== null);
  assert.deepEqual(gathered, full.items, 'mixed owners traverse once without omissions');
  assert.equal(new Set(gathered.map(w => `${w.kind}/${w.record}/${w.id ?? ''}`)).size, 11);
  record('mixed page/top-level/nested owners: default and offset 0/1/2/5/10/11/12 have exact slice semantics');
  writeFileSync(join(work, 'round3-results.json'), JSON.stringify({ ok: true, root, checks, outputs: { generated, revised, master, large: big.output } }, null, 2));
  console.log(JSON.stringify({ ok: true, checks: checks.length, work }));
} finally {
  await client.close();
  if (!keep) rmSync(work, { recursive: true, force: true });
}
