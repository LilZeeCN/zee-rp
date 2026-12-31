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
import { diffRpBytes, inspectRpBytes, readDocumentTreeMaps, compareMatchedPageTopology } from '../scripts/rp-browser-core.mjs';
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
    const flat = createBlankPage(scene, 'Child').file;
    const before = nestLastPageUnderFirst(flat);
    // Moving a page in the sitemap alone is a semantic change, even without widget edits.
    for (const d of [diffRp(flat, before), await diffRpBytes(flat, before)]) {
      assert.equal(d.summary?.totalChanges ?? d.totalChanges, 1);
      assert.equal(d.changes.pages[0].page, 'Child');
      assert.deepEqual(d.changes.pages[0].changes.folder, { before: [], after: ['Page 1'] });
    }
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

test('document tree projection: package identity, hierarchy, real folders and damaged references are independent', () => {
  const ref = value => ({ tag: 3, value });
  const pair = (type, id) => ({ tag: 0x13, values: [type, id] });
  const str = text => ({ tag: 8, text });
  const list = (...items) => ({ tag: 2, items });
  const dict = props => ({ tag: 1, entries: Object.entries(props).map(([key, value]) => [str(key), value]) });
  const objects = new Map();
  const obj = (id, props) => {
    const object = { id, body: dict(props) };
    objects.set(id, object); return object;
  };
  const node = (id, ...children) => obj(id, { children: list(...children.map(ref)) });
  const info = (id, name, type, guid) => obj(id, { 'package-name': str(name), 'package-id': pair(type, guid) });
  const map = (id, root, entries) => obj(id, { tree: ref(root), 'node-table': { tag: 1, entries: entries.map(([id, v]) => [ref(id), v]) } });
  const doc = obj(1, { PackageInfos: list(...[101,102,103,104,105].map(ref)), sitemap: ref(2), mastermap: ref(3) });
  info(101,'Parent',1,201); info(102,'Child',1,202); info(103,'Sibling',1,203);
  info(104,'MasterParent',2,204); info(105,'MasterChild',2,205);
  node(10,11,17); node(11,12,13); node(12,14); node(13); node(14); node(17);
  obj(51,{name:str('Folder')});obj(52,{name:str('EmptyFolder')});
  map(2,10,[[11,ref(51)],[12,pair(1,201)],[13,pair(1,203)],[14,pair(1,202)],[17,ref(52)]]);
  node(20,21);node(21,22);node(22);
  map(3,20,[[21,pair(2,204)],[22,pair(2,205)]]);
  const strings=['Axure:Page','Axure:Master'];
  const errors=[];
  const read=()=>readDocumentTreeMaps({objects},doc,strings,(kind,message,extra)=>errors.push({kind,...extra}));
  let {site,masterMap}=read();
  assert.deepEqual(site.items.map(p=>[p.name,p.folder,p.guidIndex]),[
    ['Parent',['Folder'],201],['Child',['Folder','Parent'],202],['Sibling',['Folder'],203]]);
  assert.deepEqual(site.folders,[{name:'Folder',folder:[]},{name:'EmptyFolder',folder:[]}]);
  assert.deepEqual(masterMap.items.map(p=>[p.name,p.folder]),[['MasterParent',[]],['MasterChild',['MasterParent']]]);
  assert.deepEqual(errors,[]);
  // Package reference remains a page even when its PackageInfo is missing.
  field(doc.body,'PackageInfos').items.splice(0,1);
  // A bad child cycle must not cause unbounded recursion or duplicate valid pages.
  field(objects.get(14).body,'children').items.push(ref(12));
  ({site}=read());
  assert.equal(site.items[0].guidIndex,201);
  assert.equal(site.items.length,3);
  assert.deepEqual(errors.map(e=>e.kind),['missing-tree-package-info','repeated-tree-node']);
});

test('matched page topology: same-name identities, relative reorder and insertion are distinct', () => {
  const a={name:'Same',folder:[]}, b={name:'Same',folder:[]}, c={name:'C',folder:[]};
  const a2={name:'Same',folder:['F']}, b2={name:'Same',folder:[]}, c2={name:'C',folder:[]}, added={name:'new',folder:[]};
  const matches=[[a,a2],[b,b2],[c,c2]];
  const reordered=compareMatchedPageTopology(matches,[a,b,c],[added,b2,a2,c2]);
  assert.deepEqual(reordered.map(e=>[e.kind,e.page,e.changes]),[
    ['modified',a2,{folder:{before:[],after:['F']},order:{before:0,after:1}}],
    ['moved',b2,{order:{before:1,after:0}}]]);
  const insertion=compareMatchedPageTopology(matches,[a,b,c],[added,a2,b2,c2]);
  assert.deepEqual(insertion.map(e=>[e.kind,e.page,e.changes]),[['modified',a2,{folder:{before:[],after:['F']}}]]);
});
