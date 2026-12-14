import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createEmptyStudioDocument } from '../studio/document.mjs';
import { StudioDocumentStore } from '../studio/commands.mjs';
import { exportStudioDocumentToRp, exportStudioDocumentToRp1 } from '../studio/export-rp.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { resolvePreviewSymbol, selectVerifyEngine } from '../scripts/preview-runtime.mjs';
import { nativeTemplateSkipReason } from './host-capabilities.mjs';

test('cross-page widget actions are rejected at write time while ordinary text set-text stays supported', () => {
  const store = new StudioDocumentStore(createEmptyStudioDocument({ domain: 'web' }));
  const seeded = store.applyTransaction({ commands: [
    { type: 'addNode', node: { type: 'label', id: 'title', text: 'Initial', x: 20, y: 20, w: 160, h: 32 } },
    { type: 'addNode', node: { type: 'box', id: 'card', x: 20, y: 70, w: 160, h: 60, fill: '#CCCCCC' } },
    { type: 'addPage', pageId: 'other', name: 'Other' },
    { type: 'addNode', pageId: 'other', node: { type: 'button', id: 'back', text: 'Back', x: 20, y: 20, w: 120, h: 44 } },
  ] });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  const beforeRevision = store.appliedRevision;
  const bad = store.applyTransaction({ commands: [
    { type: 'setInteraction', pageId: 'other', nodeId: 'back', event: 'click', actions: [{ type: 'show', target: 'home/card' }, { type: 'link', page: 'home' }] },
  ] });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'E_ACTION_SCOPE');
  assert.equal(store.appliedRevision, beforeRevision, 'atomic transaction must leave revision unchanged');
  const good = store.applyTransaction({ commands: [
    { type: 'setInteraction', pageId: 'other', nodeId: 'back', event: 'click', actions: [{ type: 'set-text', target: 'home/title', text: 'Changed on the way home' }, { type: 'link', page: 'home' }] },
  ] });
  assert.equal(good.ok, true, JSON.stringify(good));
});

test('local text and visibility writes persist across native navigation and exported RP1 roundtrips cleanly', { timeout: 60000, skip: nativeTemplateSkipReason() }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'zee-trial-persist-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new StudioDocumentStore(createEmptyStudioDocument({ domain: 'web' }));
  const res = store.applyTransaction({ commands: [
    { type: 'addNode', node: { type: 'button', id: 'evening', text: 'Evening', x: 20, y: 20, w: 140, h: 44, on: { click: [{ type: 'set-text', target: 'time', text: '17:40' }] } } },
    { type: 'addNode', node: { type: 'label', id: 'time', text: '06:20', x: 20, y: 80, w: 140, h: 32 } },
    { type: 'addNode', node: { type: 'button', id: 'hideCard', text: 'Hide', x: 20, y: 120, w: 140, h: 44, on: { click: [{ type: 'hide', target: 'card' }] } } },
    { type: 'addNode', node: { type: 'box', id: 'card', x: 20, y: 180, w: 140, h: 40, fill: '#CCCCCC' } },
    { type: 'addNode', node: { type: 'button', id: 'go', text: 'Go', x: 20, y: 230, w: 140, h: 44, on: { click: [{ type: 'link', page: 'other' }] } } },
    { type: 'addPage', pageId: 'other', name: 'Other' },
    { type: 'addNode', pageId: 'other', node: { type: 'button', id: 'back', text: 'Back', x: 20, y: 20, w: 140, h: 44, on: { click: [{ type: 'link', page: 'home' }] } } },
  ] });
  assert.equal(res.ok, true, JSON.stringify(res));

  const native = await exportStudioDocumentToRp(store.doc, { outRpPath: join(dir, 'persist.rp') });
  assert.equal(native.report.summary.threeZerosPassed, true);
  assert.equal(native.report.crossPageTextState.length, 1);
  assert.equal(native.report.pageWidgetState.length, 1);
  const checked = spawnSync('python3', ['-c', `
import json,sys
sys.path.insert(0, sys.argv[2] + '/scripts')
from rp_language import ReferenceRuntime
r=ReferenceRuntime(json.load(open(sys.argv[1])))
r.trigger('evening','click'); r.trigger('hideCard','click'); r.trigger('go','click'); r.trigger('back','click')
assert r.current_page == 'home'
assert r.widgets[r.resolve_trigger_name('time')]['text'] == '17:40'
assert r.widgets[r.resolve_trigger_name('card')]['visible'] is False
print('persistent-state-ok')
`, native.sourcePath, new URL('..', import.meta.url).pathname], { encoding: 'utf8' });
  assert.equal(checked.status, 0, checked.stderr || checked.stdout);
  assert.match(checked.stdout, /persistent-state-ok/);

  const rp1 = await exportStudioDocumentToRp1(store.doc, { outRp1Path: join(dir, 'persist.rp1') });
  assert.equal(rp1.roundtrip.structuralOk, true, JSON.stringify(rp1.roundtrip));
  assert.equal(rp1.roundtrip.aestheticOk, true, JSON.stringify(rp1.roundtrip));
  assert.equal(rp1.roundtrip.warningCount, 0);
});

test('multiline input exports as an editable native TextArea instead of degrading to TextBox', { timeout: 60000, skip: nativeTemplateSkipReason() }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'zee-trial-textarea-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new StudioDocumentStore(createEmptyStudioDocument({ domain: 'web' }));
  const res = store.applyTransaction({ commands: [
    { type: 'addNode', node: { type: 'input', id: 'notes', multiline: true, value: 'line one\nline two', x: 24, y: 24, w: 320, h: 112 } },
  ] });
  assert.equal(res.ok, true, JSON.stringify(res));
  const out = join(dir, 'textarea.rp');
  const exported = await exportStudioDocumentToRp(store.doc, { outRpPath: out });
  assert.equal(exported.report.summary.threeZerosPassed, true);
  assert.equal(exported.report.entries.some(item => item.nodeId === 'notes' && item.feature === 'input.multiline'), false);
  const parsed = readRp(readFileSync(out));
  assert(parsed.pages[0].widgets.some(w => w.type === 'TextArea'), `expected native TextArea, got ${parsed.pages[0].widgets.map(w => w.type).join(', ')}`);
});

test('component template targets resolve from Studio-style aliases and fast mode never overrides an explicit engine', () => {
  const map = { symbols: [{
    id: 'list/resourcesPanel/ready/resources/item/entry/open',
    logicalId: 'list/resourcesPanel/ready/resources/item/entry/open',
    label: 'open', name: 'btn-open', display: 'btn-open', pageId: 'list',
  }] };
  assert.equal(resolvePreviewSymbol(map, 'entry__open').id, map.symbols[0].id);
  assert.equal(selectVerifyEngine({ engine: 'official', fast: true }), 'official');
  assert.equal(selectVerifyEngine({ engine: 'studio-html', fast: true }), 'studio-html');
  assert.equal(selectVerifyEngine({ fast: true }), 'studio-html');
  assert.equal(selectVerifyEngine({}), 'auto');
});
