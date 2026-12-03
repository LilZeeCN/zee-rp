import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generatePrototype } from '../scripts/mcp-tools.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { verifyOfficialPreview } from '../scripts/authoring-workflow.mjs';

const fixture = () => ({
  language: 'rp/1', target: 9, name: '原生自适应',
  adaptiveViews: [
    { id: 'desk', name: '桌面', width: 760, activation: 'native' },
    { id: 'wide', name: '宽屏', width: 1060, activation: 'native' },
  ],
  pages: [
    { id: 'entry', name: '自适应测试', canvas: [390, 820],
      root: { id: 'world', type: 'box', layout: 'stack', w: 390, h: 820, children: [
        { id: 'title', type: 'label', x: 26, y: 20, w: 200, h: 60, text: '同一页面的原生布局' },
        { id: 'pick', name: '继续办理', type: 'button', x: 26, y: 170, w: 220, h: 52, text: '继续办理',
          adaptive: { desk: { x: 310, y: 180, w: 310, h: 52 }, wide: { x: 480, y: 190, w: 480, h: 52 } },
          on: { click: [{ type: 'link', page: 'done' }] } },
      ] } },
    { id: 'done', name: '完成', canvas: [390, 820],
      root: { id: 'doneRoot', type: 'box', layout: 'column', w: 390, h: 820,
        children: [{ id: 'ok', type: 'label', text: '已经办理完成', w: 280, h: 64 }] } },
  ],
});

test('native adaptive sets add no page dispatcher; the single button uses its own click at three widths', { timeout: 120000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'zee-native-adaptive-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const output = join(cwd, 'adaptive.rp');
  const built = generatePrototype({ spec: fixture(), output, cwd, verifyMode: 'fast', noCache: true, nativeHandoff: 'strict' });
  assert.equal(built.status, 'completed', JSON.stringify(built.diagnostics));
  assert.equal(built.editorHandoff.events, 1);
  assert.equal(built.editorHandoff.cases, 1);
  const structure = readRp(readFileSync(output), { includeUsage: true });
  assert.equal(structure.counts.interactions, 1);
  if (process.env.ZEE_VERIFY_ADAPTIVE_OFFICIAL !== '1') {
    t.diagnostic('Set ZEE_VERIFY_ADAPTIVE_OFFICIAL=1 to exercise official Axure previews.');
    return;
  }
  for (const [width, x, widgetWidth] of [[390, 26, 220], [880, 310, 310], [1200, 480, 480]]) {
    const result = await verifyOfficialPreview({ rp: output, cwd, engine: 'official', proofDirectory: false,
      viewport: { width, height: 820 }, steps: [
        { action: 'expect', target: 'entry/pick', expect: { x, width: widgetWidth, tolerance: 2 } },
        { action: 'click', target: 'entry/pick' },
        { action: 'expect', expect: { page: '完成' } },
      ] });
    assert.equal(result.status, 'completed', JSON.stringify({ width, failed: result.failedSteps, diagnostics: result.diagnostics }));
    assert.equal(result.passed, 3);
  }
});

test('native activation rejects explicit scripts, mixed view sets and duplicate breakpoint widths', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'zee-native-adaptive-invalid-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const [i, mutate] of [
    v => { v[0].condition = '<='; },
    v => { delete v[1].activation; },
    v => { v[1].width = v[0].width; },
    v => { v[0].height = 900; },
  ].entries()) {
    const spec = fixture();
    mutate(spec.adaptiveViews);
    const output = join(cwd, `invalid-${i}.rp`);
    const built = generatePrototype({ spec, output, cwd, verifyMode: 'fast', nativeHandoff: 'strict' });
    assert.equal(built.status, 'failed');
    assert.ok(built.diagnostics?.some(d => d.code === 'E_ADAPTIVE'), JSON.stringify(built));
    assert.ok(!existsSync(output));
  }
});
