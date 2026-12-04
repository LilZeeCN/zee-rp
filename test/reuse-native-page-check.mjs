import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generatePrototype } from '../scripts/mcp-tools.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { reuseNativePage } from '../scripts/reuse-native-page.mjs';

test('native page reuse clones editable behavior and never publishes an ambiguous or unverified edit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zee-rp-reuse-check-'));
  try {
    const source = join(dir, 'source.rp');
    const generated = generatePrototype({
      rp1: [
        'rp/1 target=9 name="Reusable Flow"',
        'page #home name="Original"',
        '  box #root [480x320] layout=column gap=8 padding=8',
        '    label #title [220x28] "Original title"',
        '    label #dup1 [220x28] "Repeat"',
        '    label #dup2 [220x28] "Repeat"',
        '    panel #switcher [300x100]',
        '      state #start',
        '        label #start_label [180x28] "Ready"',
        '      state #end',
        '        label #end_label [180x28] "Complete"',
        '    button #go [100x40] "Switch"',
        '      +onClick [{"type":"set-panel-state","target":"switcher","state":"end"}]',
      ].join('\n'),
      output: source, cwd: dir,
    });
    assert.equal(generated.status, 'completed', JSON.stringify(generated.diagnostics));
    const originalBytes = readFileSync(source);
    const before = readRp(originalBytes);
    const original = before.pages.find(page => page.name === 'Original');
    assert.equal(original.counts.interactions, 1);
    const output = join(dir, 'variant.rp');
    const input = { source, output, existingPage: 'Original', newPage: 'Variant' };
    const report = await reuseNativePage({ ...input, plan: {
      text: [{ target: { text: 'Original title' }, value: 'Copy only' }],
      steps: [{ action: 'expect', target: { text: 'Original title' }, expect: { text: 'Copy only' } }],
    } }, { verify: async ({ rp, steps, engine }) => {
      assert.equal(engine, 'official');
      assert.equal(existsSync(output), false);
      const clone = readRp(readFileSync(rp)).pages.find(page => page.name === 'Variant');
      assert.equal(steps[0].target.guid, clone.widgets.find(widget => widget.text === 'Copy only').guid);
      assert.notEqual(steps[0].target.guid, original.widgets.find(widget => widget.text === 'Original title').guid);
      return { evidence: 'axure-official-html-cdp', passed: 1, total: 1, verification: { behaviorVerified: true } };
    } });
    assert.equal(report.ownedPanelStates, 2);
    assert.equal(report.preview.status, 'passed');
    assert.equal(report.structuralVerification.originalRecordsRetained, before.records.total - 1);
    assert.deepEqual(readFileSync(source), originalBytes);
    const after = readRp(readFileSync(output));
    assert.ok(after.pages.find(page => page.name === 'Original').widgets.some(widget => widget.text === 'Original title'));
    const variant = after.pages.find(page => page.name === 'Variant');
    assert.ok(variant.widgets.some(widget => widget.text === 'Copy only'));
    assert.equal(variant.counts.interactions, 1);
    assert.deepEqual(variant.widgets.find(widget => widget.panel).panel.map(state => state.name),
      original.widgets.find(widget => widget.panel).panel.map(state => state.name));
    await assert.rejects(reuseNativePage(input), /Output already exists/);
    const rejectedOutput = join(dir, 'rejected.rp');
    const rejected = { ...input, output: rejectedOutput };
    await assert.rejects(reuseNativePage({ ...rejected, plan: { text: [{ target: { text: 'Repeat' }, value: 'Ambiguous' }] } }), /exactly one item; found 2/);
    await assert.rejects(reuseNativePage({ ...rejected, plan: { steps: [{ action: 'expect', expect: { page: 'Never' } }] } },
      { verify: async () => ({ evidence: 'axure-official-html-cdp', passed: 0, total: 1, verification: { behaviorVerified: false } }) }), /Official preview did not pass/);
    await assert.rejects(reuseNativePage({ ...rejected, plan: { steps: [{ action: 'expect', expect: { visualBaseline: 'unsafe' } }] } }), /allowed keys/);
    assert.equal(existsSync(rejectedOutput), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
