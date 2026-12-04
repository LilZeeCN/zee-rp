import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importToStudioDocument } from '../studio/document.mjs';
import { resolveDocumentScene } from '../studio/scene-resolver.mjs';
import { generatePrototype } from '../scripts/mcp-tools.mjs';
import { readRp } from '../scripts/rp-read.mjs';

const children = (count, h = 120) => Array.from({ length: count }, (_, i) => ({
  type: 'label', id: 'entry_' + i, text: 'Entry ' + i, w: 300, h, fontSize: 15,
}));
const page = (id, count, other = {}) => ({
  id, name: id, canvas: { w: 390, h: 844 }, ...other,
  root: { type: 'box', id: 'body', layout: 'column', w: 'fill', h: 'fill', children: children(count) },
});
const spec = () => ({
  language: 'rp/1', target: 9, domain: 'mobile', name: 'Project tab-bar geometry',
  tabBar: ['short', 'long'],
  pages: [page('short', 1), page('long', 5), page('exempt', 2, { tabBar: false })],
});

test('RP/1 project tabs share a canvas-bottom edge in emitted RP9 and Studio', t => {
  const dir = mkdtempSync(join(tmpdir(), 'zee-project-tabs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = spec();
  const rp = join(dir, 'project-tabs.rp');
  const built = generatePrototype({ spec: source, output: rp, cwd: dir });
  assert.equal(built.status, 'completed', JSON.stringify(built.diagnostics));
  const native = readRp(readFileSync(rp), { includeUsage: true });
  const studio = resolveDocumentScene(importToStudioDocument(source)).pages;
  assert.equal(native.version, 9);
  for (const id of ['short', 'long']) {
    const target = native.pages.find(p => p.name === id);
    const bar = target.widgets.find(w => w.y === 788 && w.h === 56);
    assert.ok(bar, 'RP9 bottom section on ' + id);
    const links = target.widgets.filter(w => w.y >= bar.y && w.interactions?.length);
    assert.equal(links.length, 2);
    assert.ok(links.some(w => w.interactions.some(i => i.cases.some(c => c.actions.some(a => a.type === 'link')))));
    const scene = studio.find(p => p.id === id);
    const stBar = scene.nodes.find(n => n.id === id + '_tabs');
    assert.deepEqual([stBar.y, stBar.h, stBar.w], [788, 56, 390]);
    const content = scene.nodes.find(n => n.id === 'body');
    assert.equal(content.overflow, 'auto');
    assert.equal(content.y + content.h, stBar.y);
  }
  assert.ok(!native.pages.find(p => p.name === 'exempt').widgets.some(w => w.y === 788 && w.h === 56));
  assert.ok(!studio.find(p => p.id === 'exempt').nodes.some(n => n.id === 'exempt_tabs'));
  assert.equal(source.pages[0].root.children.length, 1, 'normalization must not mutate a caller spec');
});

test('an authored tab-bar opt-out is preserved and implicit geometry uses the page canvas', () => {
  const source = spec();
  delete source.pages[0].canvas;
  source.pages[1].root.children.push({ type:'tab-bar', id:'local_tabs', items:['authored'], h:50 });
  const out = resolveDocumentScene(importToStudioDocument(source)).pages;
  const short = out.find(p => p.id === 'short');
  assert.equal(short.nodes.find(n => n.id === 'short_tabs').y, 812 - 56);
  const long = out.find(p => p.id === 'long');
  assert.ok(long.nodes.some(n => n.id === 'local_tabs'));
  assert.ok(!long.nodes.some(n => n.id === 'long_tabs'));
});

test('a phone-shell with an object body still keeps injected project tabs below its scroll region', () => {
  const source = spec();
  source.pages[0].root = { type:'phone-shell', id:'phone', w:390, h:844, padding:0, gap:0, body:{
    type:'box', id:'content', layout:'column', w:'fill', h:'hug', children:children(1),
  }};
  const result = resolveDocumentScene(importToStudioDocument(source)).pages[0];
  const tab = result.nodes.find(n=>n.id==='short_tabs');
  const body = result.nodes.find(n=>n.id==='short_tabs_body');
  assert.deepEqual([tab.y,tab.h], [788,56]);
  assert.equal(body.overflow,'auto');
  assert.equal(body.y + body.h,tab.y);
  assert.ok(result.nodes.some(n=>n.id==='entry_0'));
});

test('strict native generation rejects content that exceeds the reserved tab region', t => {
  const dir = mkdtempSync(join(tmpdir(), 'zee-project-tabs-overflow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = spec();
  source.pages[1].root.children = children(7);
  const result = generatePrototype({
    spec: source, output: join(dir, 'overlap.rp'), cwd: dir, strictAudit: true,
  });
  assert.equal(result.status, 'failed');
  assert.match(JSON.stringify(result.diagnostics), /no_container_overflow/);
});
