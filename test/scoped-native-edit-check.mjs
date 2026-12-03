import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { synthesizeBlankProject } from '../scripts/blank-synthesizer.mjs';
import { writeNativeScene } from '../scripts/native-scene.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { readRecords } from '../scripts/rp-records.mjs';
import { scopedNativeEdit, verifyScopedNativeEdit } from '../scripts/scoped-native-edit.mjs';

async function checkScopedEdit(t, source, page, widgetName, dir) {
  const before = readFileSync(source);
  const info = readRp(before);
  const widget = info.pages.find(p => p.name === page).widgets.find(w => w.name === widgetName);
  assert.match(widget.guid, /^[0-9a-f]{32}$/);
  const output = join(dir, 'allowed.rp');
  const plan = { page, edits: [{ guid: widget.guid, x: widget.x + 10, name: 'Scoped title', text: 'Scoped text' }] };
  const result = await scopedNativeEdit({ source, output, plan });
  assert.equal(result.status, 'verified');
  assert.equal(result.unchangedRecords, readRecords(before).length - 1);
  assert.deepEqual(readFileSync(source), before);
  assert.equal(result.sourceUnchanged, true);
  assert.deepEqual(Object.values(result.structure), [0, 0, 0, 0]);
  const after = readFileSync(output);
  assert.equal(verifyScopedNativeEdit({ before, after, plan }).outputSha256, result.outputSha256);
  await assert.rejects(scopedNativeEdit({ source, output, plan }), /already exists/);
  assert.deepEqual(readFileSync(output), after);

  const secondField = join(dir, 'changes-y-too.rp');
  await scopedNativeEdit({ source, output: secondField, plan: {
    page, edits: [{ ...plan.edits[0], y: widget.y + 10 }],
  } });
  assert.throws(() => verifyScopedNativeEdit({ before, after: readFileSync(secondField), plan }), /bytes beyond the exact declared/);

  const outOfScopeBytes = Buffer.from(after);
  const other = readRecords(after).find(record => record.index !== result.changedRecord);
  // Tweak the advisory GZIP header XFL byte (not payload or checksum).
  outOfScopeBytes[other.offset + 8] ^= 1;
  assert.equal(readRecords(outOfScopeBytes).length, readRecords(after).length);
  assert.throws(() => verifyScopedNativeEdit({ before, after: outOfScopeBytes, plan }), /out-of-scope compressed record/);

  const refused = join(dir, 'refused.rp');
  await assert.rejects(scopedNativeEdit({ source, output: refused, plan: { ...plan, page: 'Unlisted page' } }), /exactly one editable page/);
  assert.equal(existsSync(refused), false);
  await assert.rejects(scopedNativeEdit({ source, output: refused, plan: { page, edits: [{ guid: 'f'.repeat(32), x: 77 }] } }), /unique top-level widget/);
  assert.equal(existsSync(refused), false);
  await assert.rejects(scopedNativeEdit({ source, output: refused, plan: { page, edits: [{ guid: widget.guid, fill: '#f00' }] } }), /each edit needs/);
  assert.equal(existsSync(refused), false);
  const onPage = new Set(info.pages.find(p => p.name === page).widgets.map(w => w.guid));
  const otherWidget = info.pages.filter(p => p.name !== page).flatMap(p => p.widgets).find(w => w.guid && !onPage.has(w.guid));
  if (otherWidget) {
    await assert.rejects(scopedNativeEdit({ source, output: refused, plan: {
      page, edits: [...plan.edits, { guid: otherWidget.guid, x: 900 }],
    } }), /unique top-level widget/);
    assert.equal(existsSync(refused), false);
  }
  assert.deepEqual(readFileSync(source), before);
}

test('scoped native edit verifies exact changes and fails closed before publication', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'zee-scoped-native-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'synthetic.rp');
  writeFileSync(source, writeNativeScene(synthesizeBlankProject({ version: 9, pageName: 'Editable' }), {
    scene: { items: [{
      itemType: 1, type: 0, name: 'Original',
      rect: { location: { x: 10, y: 20 }, size: { width: 90, height: 40 } },
      text: { paragraphs: [{ horizontalAlignment: 0, inlines: [
        { text: 'Original text', family: 'Arial', size: 16, weight: 400, textColor: { r: 0, g: 0, b: 0 } },
      ] }] },
    }] },
  }));
  await checkScopedEdit(t, source, 'Editable', 'Original', dir);
});

test('scoped native edit on an Axure-authored RP11 two-page repeater fixture', {
  skip: !process.env.ZEE_SCOPED_EDIT_FIXTURE,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'zee-scoped-native-rp11-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = process.env.ZEE_SCOPED_EDIT_FIXTURE;
  assert.equal(readRp(readFileSync(source)).version, 11);
  await checkScopedEdit(t, source, 'Steps 5-6', 'FilterButton', dir);
});
