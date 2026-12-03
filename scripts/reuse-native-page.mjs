import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { clonePageByIndex } from './duplicate-page.mjs';
import { assertNotProtected, assertWritable } from './engine.mjs';
import { readRp } from './rp-read.mjs';
import { readRecords } from './rp-records.mjs';
import { setRecordWidgetText } from './set-widget-text.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { throw new Error(message); };
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
function keys(value, allowed, context) {
  if (!isObject(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    fail(`${context} must be an object with allowed keys: ${allowed.join(', ')}`);
  }
}

function unique(items, predicate, description) {
  const found = items.filter(predicate);
  if (found.length !== 1) fail(`${description} must match exactly one item; found ${found.length}`);
  return found[0];
}

function selectWidget(page, selector, context) {
  keys(selector, ['guid', 'name', 'text'], context);
  const present = Object.keys(selector);
  if (present.length !== 1) fail(`${context} needs exactly one of guid, name, or text`);
  const field = present[0];
  const value = selector[field];
  if (typeof value !== 'string' || !value.length || (field === 'guid' && !/^[0-9a-f]{32}$/i.test(value))) {
    fail(`${context} selector ${field} is invalid`);
  }
  return unique(page.widgets, widget => widget[field] === (field === 'guid' ? value.toLowerCase() : value),
    `${context} ${field}=${JSON.stringify(value)} on ${JSON.stringify(page.name)}`);
}

function parsePlan(plan, page) {
  keys(plan, ['text', 'steps'], 'Plan');
  for (const key of Object.keys(plan))
    if (!Array.isArray(plan[key])) fail(`Plan ${key} must be an array`);
  const edits = (plan.text ?? []).map((entry, index) => {
    keys(entry, ['target', 'value', 'runIndex'], `Text override ${index + 1}`);
    const widget = selectWidget(page, entry.target, `Text override ${index + 1} target`);
    if (typeof entry.value !== 'string') fail('Text override value must be a string');
    if (entry.runIndex !== undefined && (!Number.isInteger(entry.runIndex) || entry.runIndex < 0)) {
      fail('Text override runIndex must be a non-negative integer');
    }
    return { widget, value: entry.value, runIndex: entry.runIndex };
  });
  const seen = new Map();
  for (const { widget, runIndex } of edits) {
    const prior = seen.get(widget.id) ?? [];
    if (prior.length && (runIndex === undefined || prior.includes(undefined) || prior.includes(runIndex))) {
      fail(`Duplicate text override for widget #${widget.id}`);
    }
    seen.set(widget.id, [...prior, runIndex]);
  }
  const expectations = ['text', 'panelState', 'visible', 'enabled', 'checked', 'value', 'page'];
  const steps = (plan.steps ?? []).map((entry, index) => {
    const context = `Preview step ${index + 1}`;
    if (entry?.action === 'wait') {
      keys(entry, ['action', 'ms'], context);
      if (!Number.isInteger(entry.ms) || entry.ms < 0 || entry.ms > 30000) fail(`${context}: wait.ms must be 0–30000`);
      return entry;
    }
    if (!['click', 'expect'].includes(entry?.action)) fail(`${context}: use click, expect, or wait`);
    keys(entry, entry.action === 'click' ? ['action', 'target'] : ['action', 'target', 'expect'], context);
    if (entry.action === 'expect') {
      keys(entry.expect, expectations, `${context}.expect`);
      const fields = Object.keys(entry.expect);
      if (!fields.length || fields.some(key => typeof entry.expect[key] !==
          (['visible', 'enabled', 'checked'].includes(key) ? 'boolean' : 'string'))) {
        fail(`${context}.expect needs at least one primitive assertion`);
      }
      if (entry.target === undefined && (fields.length !== 1 || fields[0] !== 'page')) {
        fail(`${context} requires a target unless asserting only the page`);
      }
    }
    const widget = entry.target === undefined && entry.action === 'expect' ? null
      : selectWidget(page, entry.target, `${context} target`);
    return { ...entry, target: widget };
  });
  if (steps.length && !steps.some(step => step.action === 'expect')) fail('Preview steps require an expect assertion');
  return { edits, steps };
}

function originalRecordsRetained(original, output) {
  const keyOf = (file, record) => `${record.className}:${hash(file.subarray(record.offset, record.offset + record.compressedSize))}`;
  const available = new Map();
  for (const record of readRecords(output)) {
    const key = keyOf(output, record);
    available.set(key, (available.get(key) ?? 0) + 1);
  }
  let retained = 0;
  for (const record of readRecords(original)) {
    if (record.className === 'Axure:DesignDocument') continue;
    const key = keyOf(original, record);
    if (!available.get(key)) fail(`An original record changed: ${record.className} #${record.index}`);
    available.set(key, available.get(key) - 1);
    retained++;
  }
  return retained;
}

async function officialReplay(input) {
  const { verifyOfficialPreview } = await import('./authoring-workflow.mjs');
  return verifyOfficialPreview(input);
}

export async function reuseNativePage({ source, output, existingPage, newPage, plan = {} }, { verify = officialReplay } = {}) {
  if (![source, output, existingPage, newPage].every(value => typeof value === 'string' && value.trim())) {
    fail('Source, output, existing page name, and new page name are required');
  }
  if ([source, output].some(path => extname(path).toLowerCase() !== '.rp')) fail('Both file paths must end in .rp');
  assertNotProtected(source);
  const sourcePath = realpathSync(source);
  assertNotProtected(sourcePath);
  assertWritable(output);
  const outputPath = join(realpathSync(dirname(resolve(output))), basename(output));
  assertWritable(outputPath);
  if (sourcePath === outputPath || existsSync(outputPath)) fail('Output already exists; choose a new .rp path');
  const bytes = readFileSync(sourcePath);
  const original = readRp(bytes);
  const sourcePage = unique(original.pages, page => page.name === existingPage, `Source page ${JSON.stringify(existingPage)}`);
  if (sourcePage.record === null) fail('Source page has no readable native record');
  if (original.pages.some(page => page.name === newPage)) fail(`Page name already exists: ${newPage}`);
  const { edits, steps } = parsePlan(plan, sourcePage);
  const { file, report } = clonePageByIndex(bytes, sourcePage.record, newPage);
  const findClone = result => unique(result.pages, page => page.name === newPage, `New page ${JSON.stringify(newPage)}`);
  const cloned = findClone(readRp(file));
  const mapped = widget => {
    const match = unique(cloned.widgets, item => item.id === widget.id && item.className === widget.className, `Cloned widget #${widget.id}`);
    if (!match.guid || match.guid === widget.guid) fail(`Cloned widget #${widget.id} does not have a new native GUID`);
    return match;
  };
  const replaySteps = steps.map(({ target, ...step }) => target ? { ...step, target: { guid: mapped(target).guid } } : step);
  const work = mkdtempSync(join(dirname(outputPath), '.zee-reuse-'));
  try {
    let candidate = join(work, '0.rp');
    writeFileSync(candidate, file, { flag: 'wx' });
    const overrides = edits.map(({ widget, value, runIndex }, index) => {
      const target = mapped(widget);
      const next = join(work, `${index + 1}.rp`);
      setRecordWidgetText(candidate, next, cloned.record, target.id, value, { runIndex });
      candidate = next;
      return { sourceGuid: widget.guid, guid: target.guid, name: target.name, ...(runIndex === undefined ? {} : { runIndex }), value };
    });
    const published = readFileSync(candidate);
    const final = readRp(published);
    const newPageSummary = findClone(final);
    if (newPageSummary.record === null || final.pages.length !== original.pages.length + 1) fail('Could not re-read exactly one new native page');
    const originalRecords = originalRecordsRetained(bytes, published);
    if (newPageSummary.counts.widgets !== sourcePage.counts.widgets ||
        newPageSummary.counts.dynamicPanels !== sourcePage.counts.dynamicPanels ||
        newPageSummary.counts.interactions !== sourcePage.counts.interactions) {
      fail('Copied page did not preserve widget, panel, or interaction counts');
    }
    let preview = { status: 'not-requested' };
    if (replaySteps.length) {
      const result = await verify({ rp: candidate, page: newPage, cwd: work, engine: 'official', steps: replaySteps, verifyCache: false });
      if (result.evidence !== 'axure-official-html-cdp' || result.passed !== replaySteps.length || !result.verification?.behaviorVerified) {
        fail(`Official preview did not pass; no output written. ${JSON.stringify(result.failedSteps?.[0] ?? result.message ?? result.code ?? result.status)}`);
      }
      preview = { status: 'passed', evidence: result.evidence, passed: result.passed, total: result.total };
    }
    if (hash(readFileSync(sourcePath)) !== hash(bytes)) fail('The source changed during reuse; no output written');
    linkSync(candidate, outputPath);
    return {
      status: 'completed', source: sourcePath, output: outputPath, sourcePage: existingPage, newPage, version: final.version,
      ownedPanelStates: report.ownedStates, overrides,
      structuralVerification: { originalRecordsRetained: originalRecords, ...newPageSummary.counts },
      preview,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function runReusePageCli(argv) {
  if (!argv.length || argv[0] === '--help') {
    console.log('Usage: zee-rp reuse-page <source.rp> <new-copy.rp> <existing-page> <new-page> [--plan <plan.json>]');
    return;
  }
  const [source, output, existingPage, newPage, flag, planPath, ...extra] = argv;
  if (extra.length || (flag && (flag !== '--plan' || !planPath))) fail('Expected only optional --plan <plan.json> after the page names');
  if (planPath) assertNotProtected(planPath);
  const plan = planPath ? JSON.parse(readFileSync(planPath, 'utf8')) : {};
  const report = await reuseNativePage({ source, output, existingPage, newPage, plan });
  console.log(JSON.stringify(report, null, 2));
  return report;
}
