import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { synthesizeBlankProject } from '../scripts/blank-synthesizer.mjs';
import { createBlankPage } from '../scripts/create-blank-page.mjs';
import { createGlobalVariable } from '../scripts/create-global-variable.mjs';
import { diffRp, formatDiffRp } from '../scripts/diff-rp.mjs';
import { addInteractions } from '../scripts/ix-actions.mjs';
import { generatePrototype } from '../scripts/mcp-tools.mjs';
import { writeNativeScene } from '../scripts/native-scene.mjs';
import { setWidgetText } from '../scripts/set-widget-text.mjs';
import { encodePayload, field, parsePayload } from '../scripts/parse-payload.mjs';
import { diffRpBytes, inspectRpBytes } from '../scripts/rp-browser-core.mjs';
import { encodeRecord, readRecords, replaceRecord } from '../scripts/rp-records.mjs';
import { readRp } from '../scripts/rp-read.mjs';

// 把站点地图最后一个顶层页面挪到第一个页面下面，等价于在 Axure 页面树里缩进成子页。
function nestLastPageUnderFirst(file) {
  const record = readRecords(file).find(item => item.className === 'Axure:DesignDocument');
  const doc = parsePayload(record);
  const root = doc.objects.get(doc.roots.find(node => node.tag === 0x0f).value);
  const site = doc.objects.get(field(root.body, 'sitemap').value);
  const top = field(doc.objects.get(field(site.body, 'tree').value).body, 'children').items;
  const childRef = top.pop();
  const parentRef = top[0];
  field(doc.objects.get(parentRef.value).body, 'children').items.push(childRef);
  field(doc.objects.get(childRef.value).body, 'parent-node').value = parentRef.value;
  return replaceRecord(file, record, encodeRecord(record, record.strings, encodePayload(doc.roots)));
}

test('diff-rp: 真阴性对比报告零噪音，真阳性精确命中两处已知修改', () => {
  const work = mkdtempSync(join(tmpdir(), 'zee-diff-rp-'));
  try {
    const blank = synthesizeBlankProject({ version: 9 });
    const base = writeNativeScene(blank, {
      scene: {
        items: [
          {
            itemType: 1, type: 0, name: 'TitleLabel', rect: { location: { x: 20, y: 20 }, size: { width: 200, height: 32 } },
            text: { paragraphs: [{ horizontalAlignment: 0, inlines: [{ text: 'Old Title', family: 'Arial', size: 16, weight: 400, textColor: { r: 0, g: 0, b: 0 } }] }] },
          },
          {
            itemType: 1, type: 0, name: 'ActionBtn', rect: { location: { x: 20, y: 80 }, size: { width: 120, height: 40 } },
            text: { paragraphs: [{ horizontalAlignment: 1, inlines: [{ text: 'Go', family: 'Arial', size: 14, weight: 600, textColor: { r: 255, g: 255, b: 255 } }] }] },
          },
          {
            itemType: 1, type: 0, name: 'UntouchedBox', rect: { location: { x: 20, y: 140 }, size: { width: 120, height: 40 } },
            text: { paragraphs: [{ horizontalAlignment: 0, inlines: [{ text: 'Static', family: 'Arial', size: 12, weight: 400, textColor: { r: 0, g: 0, b: 0 } }] }] },
          },
        ],
      },
    });
    const basePath = join(work, 'base.rp');
    const step1Path = join(work, 'step1.rp');
    const step2Path = join(work, 'step2.rp');
    writeFileSync(basePath, base);

    // 真阴性：自身对比零变更
    const same = diffRp(basePath, basePath);
    assert.equal(same.hasChanges, false);
    assert.equal(same.summary.totalChanges, 0);
    assert.match(formatDiffRp(same), /无结构变化/);

    // 真阳性：仅修改 TitleLabel 文本 + 给 ActionBtn 添加 OnClick
    setWidgetText(basePath, step1Path, 'Page 1', 'TitleLabel', 'New Title');
    const { file: afterIx } = addInteractions(readFileSync(step1Path), 'ActionBtn', [
      { event: 'OnClick', actions: [{ type: 'wait', ms: 50 }] },
    ]);
    writeFileSync(step2Path, afterIx);

    const diff = diffRp(basePath, step2Path);
    assert.equal(diff.hasChanges, true);
    assert.equal(diff.summary.totalChanges, 2);
    assert.equal(diff.summary.widgetsModified, 1);
    assert.equal(diff.summary.interactionsChanged, 1);
    assert.equal(diff.changes.widgets[0].widget, 'TitleLabel');
    assert.deepEqual(diff.changes.widgets[0].changes.text, { before: 'Old Title', after: 'New Title' });
    assert.equal(diff.changes.interactions[0].widget, 'ActionBtn');
    assert.equal(diff.changes.interactions[0].after[0].event, 'OnClick');
    assert.ok(!diff.changes.widgets.some(w => w.widget === 'UntouchedBox'));

    // 页面增删 + 全局变量增改
    const withPage = createBlankPage(afterIx, 'Second Page').file;
    const withVar = createGlobalVariable(withPage, 'StepCount', { defaultValue: '7' }).file;
    const structuralDiff = diffRp(step2Path, withVar);
    assert.equal(structuralDiff.summary.pagesAdded, 1);
    assert.equal(structuralDiff.summary.variablesChanged, 1);
    assert.equal(structuralDiff.changes.pages[0].page, 'Second Page');
    assert.equal(structuralDiff.changes.variables[0].name, 'StepCount');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('diff-rp: 多页 RP/1 性能与 GUI 重存真阴性（存在本地样本时）', () => {
  const work = mkdtempSync(join(tmpdir(), 'zee-diff-perf-'));
  try {
    const gen = generatePrototype({
      recipe: 'mobile-cards',
      output: join(work, 'cards.rp'),
      cwd: work,
    });
    assert.equal(gen.status, 'completed', JSON.stringify(gen.diagnostics));
    const t0 = performance.now();
    const selfDiff = diffRp(gen.output, gen.output);
    const ms = performance.now() - t0;
    assert.equal(selfDiff.summary.totalChanges, 0);
    assert.ok(ms < 2000, `diffRp took ${ms.toFixed(1)} ms`);

    const calcA = '/Users/lilzee/axure-exp/outputs/native-program-20261127/calculator-nameless.rp';
    const calcB = '/Users/lilzee/axure-exp/outputs/native-program-20261127/calculator-nameless-gui.rp';
    if (existsSync(calcA) && existsSync(calcB)) {
      const guiDiff = diffRp(calcA, calcB);
      assert.equal(guiDiff.summary.totalChanges, 0, JSON.stringify(guiDiff.changes, null, 2));
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('diff-rp: 带子页的页面仍按页面读取，页内改动不漏报', async () => {
  const work = mkdtempSync(join(tmpdir(), 'zee-diff-rp-nested-'));
  try {
    const scene = writeNativeScene(synthesizeBlankProject({ version: 9 }), {
      scene: {
        items: [{
          itemType: 1, type: 0, name: 'ParentLabel', rect: { location: { x: 20, y: 20 }, size: { width: 200, height: 32 } },
          text: { paragraphs: [{ horizontalAlignment: 0, inlines: [{ text: 'Before', family: 'Arial', size: 16, weight: 400, textColor: { r: 0, g: 0, b: 0 } }] }] },
        }],
      },
    });
    const before = nestLastPageUnderFirst(createBlankPage(scene, 'Child').file);
    const beforePath = join(work, 'before.rp');
    const afterPath = join(work, 'after.rp');
    writeFileSync(beforePath, before);

    for (const rp of [readRp(before), await inspectRpBytes(before)]) {
      assert.deepEqual(rp.pages.map(page => [page.name, page.folder]), [['Page 1', []], ['Child', ['Page 1']]]);
      assert.deepEqual(rp.sitemap.folders, []);
      assert.ok(rp.pages[0].widgets.some(widget => widget.name === 'ParentLabel'));
    }

    setWidgetText(beforePath, afterPath, 'Page 1', 'ParentLabel', 'After');
    for (const diff of [diffRp(beforePath, afterPath), await diffRpBytes(before, readFileSync(afterPath))]) {
      assert.equal(diff.hasChanges, true);
      assert.deepEqual(diff.changes.widgets.map(change => [change.kind, change.page, change.widget]), [['modified', 'Page 1', 'ParentLabel']]);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
