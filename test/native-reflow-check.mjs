import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generatePrototype } from '../scripts/mcp-tools.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { verifyOfficialPreview } from '../scripts/authoring-workflow.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('../benchmarks/native-handoff/reflow/service-intake.rp1.json', import.meta.url)));
const native = (spec, cwd, name) => generatePrototype({
  spec, cwd, output: join(cwd, name), verifyMode: 'fast', noCache: true, nativeHandoff: 'strict',
});
const target = (id, props) => ({ action: 'expect', target: id, expect: props });
const page = name => ({ action: 'expect', expect: { page: name } });
const click = id => ({ action: 'click', target: id });
const fill = value => ({ action: 'fill', target: 'intake/reference', value });

test('a single editable repair flow reflows the same widgets and native cases', { timeout: 120000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'zee-reflow-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const r = native(fixture(), cwd, 'service.rp');
  assert.equal(r.status, 'completed', JSON.stringify(r.diagnostics));
  assert.equal(r.editorHandoff.events, 2);
  assert.equal(r.editorHandoff.cases, 4);
  const actual = readRp(readFileSync(r.output), { includeUsage: true });
  const widgets = actual.pages.find(p => p.name === '报修登记').widgets;
  assert.equal(widgets.filter(w => w.name === '取件号' && w.type === 'TextBox').length, 1);
  assert.equal(widgets.filter(w => w.name === '核对并登记' && w.interactions.length === 1).length, 1);
  const build = JSON.parse(readFileSync(join(cwd, 'service.assets/build-report.json')));
  assert.equal(build.nativeAssembly, 'shared-graph');
  const bounds = JSON.parse(readFileSync(join(cwd, 'service.assets/compile-plan.json'))).pages;
  assert.deepEqual(bounds[0].adaptiveOverrides['inp-reference'].desk, { x: 470, y: 208, w: 366, h: 50 });
  assert.equal(bounds[1].adaptiveOverrides['btn-back'].desk.w, 832);
  assert.equal(bounds[0].adaptiveAudits.desk.structuralOk, true);

  if (process.env.ZEE_VERIFY_ADAPTIVE_OFFICIAL !== '1') {
    t.diagnostic('Set ZEE_VERIFY_ADAPTIVE_OFFICIAL=1 for Axure official-player geometry and recovery.');
    return;
  }
  for (const [width, x, y, fieldWidth] of [[390,44,424,302], [880,470,208,366]]) {
    const steps = [
      page('报修登记'), target('intake/reference', { x, y, width: fieldWidth, tolerance: 2 }),
      target('intake/send', { x, y: y + 112, tolerance: 2 }),
      click('intake/send'), target('intake/feedback', { text: '请先填写取件号' }),
      fill('fix72'), click('intake/send'), target('intake/feedback', { text: '取件号不符，请核对纸质单' }),
      target('intake/reference', { value: 'fix72' }),
      fill('Fix72'), click('intake/send'), page('登记结果'),
      target('ticket/next', { text: '保留纸质单。请到一楼维修台交接器具。' }),
      click('ticket/back'), page('报修登记'),
    ];
    const proof = await verifyOfficialPreview({ rp: r.output, cwd, engine: 'official',
      viewport: { width, height: 840 }, proofDirectory: false, steps });
    assert.equal(proof.status, 'completed', JSON.stringify({ width, failures: proof.failedSteps, diagnostics: proof.diagnostics }));
    assert.equal(proof.passed, steps.length);
  }
});

test('reflow rejects legacy mode, unknown containers and reserved manual geometry', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'zee-reflow-invalid-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const [i, mutate] of [
    spec => { delete spec.adaptiveViews[0].activation; },
    spec => { spec.pages[0].reflow.desk.missing = 'row'; },
    spec => { spec.pages[0].root.children[1].adaptive = { desk: { x: 48 } }; },
    spec => {
      spec.adaptiveViews[0].width = 595;
      for (const box of spec.pages[0].root.children[2].children) box.w = 320;
    },
  ].entries()) {
    const spec = fixture();
    mutate(spec);
    const out = `bad-${i}.rp`;
    const r = native(spec, cwd, out);
    assert.equal(r.status, 'failed');
    assert.ok(r.diagnostics?.some(d => d.code === 'E_REFLOW'), JSON.stringify(r));
    assert.ok(!existsSync(join(cwd, out)));
  }
});

test('old manual adaptive input geometry also moves the compiler-owned field border and page background', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'zee-reflow-owned-geometry-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const spec = fixture();
  for (const screen of spec.pages) delete screen.reflow;
  const intake = spec.pages[0].root;
  intake.adaptive = { desk: { w: 880 } };
  const field = intake.children[2].children[1].children[1];
  field.adaptive = { desk: { x: 470, y: 208, w: 366 } };
  const r = native(spec, cwd, 'owned.rp');
  assert.equal(r.status, 'completed', JSON.stringify(r.diagnostics));
  const plan = JSON.parse(readFileSync(join(cwd, 'owned.assets/compile-plan.json')));
  const view = plan.pages[0].adaptiveOverrides;
  assert.deepEqual(view['bg-inp-reference'].desk, view['inp-reference'].desk);
  assert.deepEqual(view['bg-grp-sheet'].desk, view['grp-sheet'].desk);
});
