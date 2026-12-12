// End-to-end client: generation and editing use only the public MCP transport.
// 特殊形态保留理由（gaps #7）：单会话 MCP stdio 顺序客户端生成与改稿回归，末尾输出 JSON 结构化汇总。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const keep = process.env.AXURE_MCP_TEST_OUTPUT;
const work = keep ? resolve(keep) : mkdtempSync(join(tmpdir(), 'zee-rp-generate-'));
if (keep) mkdirSync(work, { recursive: false });
const spec = JSON.parse(readFileSync(join(root, 'examples/rp-language/mcp-three-pages.json')));
const protectedPath = join(work, 'protected.rp');
const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'bin/mcp.mjs')], cwd: work,
  env: { ...process.env, AXURE_WRITE_ROOT: work, AXURE_PROTECTED_PATHS: protectedPath }, stderr: 'pipe' });
const client = new Client({ name: 'mcp-prototype-acceptance', version: '1.0.0' });
const results = [];
let generated;
const call = async (name, args) => {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120000 });
  assert(!result.isError, result.content[0].text);
  return result.structuredContent ?? JSON.parse(result.content[0].text);
};
const readRpViaMcp = async (rpPath, layout = false) => {
  const res = await call('rp_command', { action: 'run', command: 'rp-read', args: [rpPath, '--json', ...(layout?['--include-layout']:[])] });
  const payload = res.truncated ? JSON.parse(readFileSync(res.fullReportPath, 'utf8')) : res;
  return JSON.parse(payload.stdout);
};
const failure = async args => {
  const result = await client.callTool({ name: 'generate_prototype', arguments: args });
  assert(result.isError, 'expected a failed MCP result');
  return result.structuredContent ?? JSON.parse(result.content[0].text);
};
async function check(name, action) {
  try { await action(); results.push({ name, passed: true }); console.log(`PASS ${name}`); }
  catch (error) { results.push({ name, passed: false, detail: error.message }); console.log(`FAIL ${name}: ${error.message}`); }
}
try {
  await client.connect(transport);
  await check('discover structured generation entry', async () => {
    const tools = (await client.listTools()).tools;
    const tool = tools.find(t => t.name === 'generate_prototype');
    assert(tool); assert(tool.inputSchema.properties.spec.oneOf.find(s => s.type === 'object').properties.pages);
    assert(tool.inputSchema.properties.spec.oneOf.some(s => s.type === 'string'));
    assert.equal(new Set(tools.map(t => t.name)).size, tools.length);
  });
  await check('ambiguous aggregate is rejected before rendering on both public paths', async () => {
    const rp1 = [
      'rp/1 target=9 name="Shared rows" domain=web theme=enterprise-light',
      'model Task id=text',
      'dataset tasks model=Task',
      '  - id="a"',
      'computed total op=count dataset=tasks',
      'page #home [600x520] name="Tasks"',
      '  column #body [fillxfill] padding=16 gap=8',
      ...['first', 'second'].flatMap(id => [
        '    repeater #' + id + ' [fillx100] dataset=tasks key=id rowHeight=40',
        '      :template',
        '        label #key [160x30] "=item.id"',
      ]),
    ].join('\n');
    const output = join(work, 'should-not-generate.rp');
    const diagnosed = await client.callTool({ name: 'diagnose_prototype', arguments: { rp1 } });
    const diagnosis = diagnosed.structuredContent ?? JSON.parse(diagnosed.content[0].text);
    const generated = await failure({ rp1, output });
    for (const result of [diagnosis, generated]) {
      assert.equal(result.diagnostics[0].code, 'E_COMPUTED_AMBIGUOUS');
      assert.equal(result.diagnostics[0].sourceSpan.line, 5);
    }
    assert(!existsSync(output));
  });
  await check('RP/1 rowOn reads the clicked row and builds editable native actions', async () => {
    const rp1 = [
      'rp/1 target=9 name="Row context" domain=web theme=enterprise-light',
      'model Task id=text title=text',
      'dataset tasks model=Task',
      '  - id="a" title="Alpha"',
      '  - id="b" title="Beta"',
      'var selected: text = ""',
      'page #home [600x520] name="Tasks"',
      '  column #body [fillxfill] padding=16 gap=8',
      '    data-table #clusters [fillx220] dataset=tasks key=id columns=[{"field":"title"}] rowOn={"click":[{"set":{"$selected":"=caller.title"}},{"goto":"details"}]}',
      'page #details [600x520] name="Details"',
      '  column #detail [fillxfill] padding=16',
      '    label #selected [200x40] "=var.selected"',
    ].join('\n');
    const diagnosis = await call('diagnose_prototype', { rp1 });
    assert.equal(diagnosis.ok, true, JSON.stringify(diagnosis));
    const result = await call('generate_prototype', {
      rp1, output: join(work, 'row-context-9.rp'), nativeHandoff: 'strict', noCache: true, compact: false,
    });
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.editorHandoff.status, 'passed');
    assert.equal(result.eventCoverage.declared, result.eventCoverage.materialized);
    assert(result.eventCoverage.declared > 0);
  });
  await check('native RP/1 repeaters retain their parent and drawing order without any row controls', async () => {
    const rp1 = [
      'rp/1 target=9 name="Packing layer probe" domain=web theme=enterprise-light',
      'model Parcel id=text title=text',
      'dataset orders model=Parcel',
      '  - id="a" title="Crate A"',
      '  - id="b" title="Crate B"',
      'page #home [640x420] name="Pack station"',
      '  box #body [640x420] layout=stack fill=#FFFFFF',
      '    box #rack [500x280] x=40 y=54 layout=stack name="Packing rack"',
      '      box #mat [442x172] x=0 y=0 fill=#EEF6F0 name="Backing mat"',
      '      repeater #orders [400x108] x=16 y=22 dataset=orders key=id rowHeight=46 rowGap=8 name="Packing orders"',
      '        :template',
      '          box #entry [400x46] layout=stack',
      '            label #title [140x32] x=230 y=7 "=item.title"',
      '      box #tag [47x18] x=360 y=24 fill=#286A58 name="Top tab"',
    ];
    const output=join(work,'repeater-layer-placement.rp');
    const built=await call('generate_prototype',{rp1:rp1.join('\n'),output,includeImage:false,noCache:true});
    assert.equal(built.status,'completed',JSON.stringify(built.diagnostics));
    const truth=await readRpViaMcp(output,true);
    const page=truth.pages[0], byName=Object.fromEntries(page.widgets.map(w=>[w.name,w]));
    const repeater=byName['Packing orders'], rack=byName['Packing rack'];
    const before=byName['Backing mat'].id, after=byName['Top tab'].id;
    assert.equal(repeater.className,'Axure:DiagramObject:Repeater');
    assert.deepEqual([repeater.x,repeater.y,repeater.w,repeater.h],[56,76,400,108]);
    assert.deepEqual(rack.nativeLayout.childIds,[before,repeater.id,after]);
    assert(page.diagramObjects.indexOf(before)<page.diagramObjects.indexOf(repeater.id)
      && page.diagramObjects.indexOf(repeater.id)<page.diagramObjects.indexOf(after));
    assert.equal(truth.counts.danglingRefs,0);
    assert(!page.widgets.some(w=>w.name.startsWith('__native-slot-')));
    const unsupported=[...rp1];
    unsupported.splice(-1,0,
      '            repeater #nested [170x46] dataset=orders key=id rowHeight=24',
      '              :template',
      '                label #nested-title [150x24] "=item.title"');
    const refused=await failure({rp1:unsupported.join('\n'),output:join(work,'unsupported-repeater-input.rp')});
    assert.equal(refused.diagnostics[0].code,'E_ROW_CONTAINER');
    assert(!existsSync(join(work,'unsupported-repeater-input.rp')));
  });
  await check('authoring routes to a proved shared board and carries the official replay', async () => {
    for (const capability of ['native-adaptive-switch', 'native-repeater-itemload']) {
      const routed = await call('prototype_recipe', { capability, includeSource: true });
      assert(routed.recipes[0].sourceText.includes('rp/1'));
      assert.equal(routed.recipes[0].verify.arguments.viewport.width, 1400);
      assert.equal(routed.recipes[0].verify.arguments.virtualClock, true);
    }
    const refused = await call('prototype_recipe', { capability: 'typed-native-fcalls' });
    assert.equal(refused.nativeAuthoring.state, 'not-eligible');
    assert.deepEqual(refused.recipes, []);
    const catalog = await call('prototype_recipe', { capability: 'shared-repeater-views', includeSource: true });
    assert.equal(catalog.nativeAuthoring.evidence.scope, 'reference-fixture');
    assert.match(catalog.recipes[0].sourceText, /dataset tasks model=Task shared=true/);
    assert.equal(catalog.recipes[0].verify.arguments.engine, 'official');
    const result = await call('generate_prototype', {
      recipe: catalog.recipes[0].id, output: join(work, 'shared-board.rp'), nativeHandoff: 'strict', noCache: true, compact: false,
    });
    assert.equal(result.nativeAcceptance.status, 'not-run');
    assert.equal(result.nativeAcceptance.nextAction.arguments.rp, result.output);
    assert.deepEqual(result.nativeAcceptance.nextAction.arguments.steps, catalog.recipes[0].verify.arguments.steps);
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.editorHandoff.status, 'passed');
    const assetDir = result.output.replace(/\.rp$/, '.assets');
    const plan = JSON.parse(readFileSync(join(assetDir, 'compile-plan.json'), 'utf8'));
    assert.equal(plan.pages[0].repeaters.length, 4);
    assert(plan.pages[0].repeaters.every(rep => rep.rows.length === 9));
    const native = await readRpViaMcp(result.output);
    assert.equal(native.counts.danglingRefs, 0);
    assert.equal(result.eventCoverage.declared, result.eventCoverage.materialized);
  });
  await check('one MCP call expands semantic pages and verifies actual native handoff', async () => {
    const semantic = JSON.parse(readFileSync(join(root, 'examples/composition/workshop.json')));
    const result = await call('generate_prototype', { spec: semantic, output: join(work,'semantic.rp') });
    assert.equal(result.status,'completed');
    assert.equal(result.editorHandoff.mode,'strict');
    assert.equal(result.editorHandoff.status,'passed');
    const native = await readRpViaMcp(result.output);
    const control = native.pages[0].widgets.find(w=>w.name==='确认预约');
    assert.equal(control.interactions[0].cases[0].description,'未填写：提示输入');
    assert.equal(result.verification.axureOpened,false);
  });
  await check('fast public generation reuses the compiler without leaking one plan into the next', async () => {
    const a=JSON.parse(readFileSync(join(root,'examples/composition/workshop.json')));
    const b=JSON.parse(readFileSync(join(root,'examples/composition/night-ride.json')));
    const request = (spec, name) => ({ spec, output:join(work,name+'.rp'), verifyMode:'fast',
      nativeHandoff:'strict', noCache:true });
    const broken=structuredClone(a); broken.pages[0].composition.title='';
    assert.equal((await failure(request(broken,'fast-invalid'))).stage,'compile');
    assert.equal(existsSync(join(work,'fast-invalid.rp')),false);
    const [ra,rb]=await Promise.all([
      call('generate_prototype',request(a,'fast-a')),call('generate_prototype',request(b,'fast-b')),
    ]);
    assert.equal(ra.pages[0].name,'选择工作坊');
    assert.equal(rb.pages[0].name,'车况确认');
    for(const result of [ra,rb]){
      assert.equal(result.editorHandoff.status,'passed');
      const record=JSON.parse(readFileSync(join(result.output.replace(/\.rp$/,'.assets'),'build-report.json')));
      assert.equal(record.nativeAssembly,'shared-graph');
    }
  });
  await check('one MCP call builds three pages, shared components and cross-page data actions', async () => {
    const supplied = structuredClone(spec); delete supplied.language; delete supplied.target;
    generated = await call('generate_prototype', { spec: supplied, output: join(work, 'three-pages.rp'), compact: false });
    assert.equal(supplied.language, undefined);
    assert.deepEqual(generated.pages.map(p => p.id), ['list', 'detail', 'result']);
    assert.deepEqual(generated.structure, { unparseable: 0, danglingRefs: 0, problems: 0 });
    assert.equal(generated.audit.aestheticOk, true);
    assert.deepEqual(generated.audit.warnings, []);
    assert(generated.previews?.list && existsSync(generated.previews.list));
    assert.equal(generated.eventCoverage.declared, generated.eventCoverage.materialized);
    assert(generated.eventCoverage.declared >= 6);
    assert.equal(generated.sha256, createHash('sha256').update(readFileSync(generated.output)).digest('hex'));
    assert.deepEqual(generated.verification, { structure: true, axureOpened: false, guiEdited: false, saveReopened: false, preview: false });
    assert.equal(JSON.parse(readFileSync(generated.artifacts.source)).language, 'rp/1');
    const rp = await readRpViaMcp(generated.output);
    assert.equal(rp.pages.length, 3);
    const actions = rp.pages.flatMap(p => p.widgets.flatMap(w => (w.interactions ?? []).flatMap(e => e.cases.flatMap(c => c.actions))));
    assert(actions.some(a => JSON.stringify(a).includes('topic')));
    assert(actions.some(a => JSON.stringify(a).includes('plan')));
  });
  await check('generated file can enter the existing editing session and target widgets by name or logical id', async () => {
    await call('axure_open', { path: generated.output });
    await call('rp_patch', { target: { name: '列表标题' }, text: 'MCP 编辑后的复习列表' });
    await call('rp_patch', { target: { name: 'hint', page: '复习列表' }, text: '按逻辑 ID 命中编辑后的说明' });
    await call('axure_save', { as: join(work, 'mcp-edited.rp') });
    const rp = await readRpViaMcp(join(work, 'mcp-edited.rp'));
    assert(rp.pages[0].widgets.some(w => w.text === 'MCP 编辑后的复习列表'));
    assert(rp.pages[0].widgets.some(w => w.text === '按逻辑 ID 命中编辑后的说明'));
  });
  await check('missing widget reports exact page, widget and source pointer without publishing output', async () => {
    const broken = structuredClone(spec);
    broken.pages[1].root.children[3].onClick[0].value.widget.ref = 'missing';
    const output = join(work, 'bad-widget.rp');
    const result = await failure({ spec: broken, output });
    const d = result.diagnostics.find(d => d.code === 'E_REFERENCE');
    assert.equal(d.pageId, 'detail'); assert.equal(d.widgetId, 'submit');
    assert(d.pointer.startsWith('/pages/1/root/children/3/'));
    assert(!existsSync(output)); assert(existsSync(join(result.artifacts.directory, 'last-failure.json')));
  });
  await check('unknown cross-page destination is rejected with source context', async () => {
    const broken = structuredClone(spec);
    broken.pages[1].root.children[3].onClick[1].page = 'missing';
    const output = join(work, 'bad-page.rp');
    const result = await failure({ spec: broken, output });
    assert(result.diagnostics.some(d => d.code === 'E_PAGE' && d.pageId === 'detail' && d.widgetId === 'submit'));
    assert(!existsSync(output));
  });
  await check('strict audit blocks delivery and keeps page-level layout diagnostics', async () => {
    const sparse = structuredClone(spec);
    sparse.pages[0].canvas = { w: 420, h: 650 };
    sparse.pages[0].root.h = 650;
    const output = join(work, 'strict.rp');
    const result = await failure({ spec: sparse, output, strictAudit: true });
    assert(result.diagnostics.some(d => d.code === 'E_LAYOUT' && d.pageName));
    assert(!existsSync(output));
  });
  await check('twelve-page input is assembled by the same MCP entry without changing the editing chain', async () => {
    const before = await call('axure_save', {});
    const twelve = structuredClone(spec);
    for (let i = 4; i <= 12; i++) twelve.pages.push({ id: `p${i}`, name: `复习页${i}`, canvas: { w: 420, h: 650 }, root: {
      type: 'box', id: 'root', layout: 'column', padding: 24, children: [
        { type: 'label', id: 'title', text: `第 ${i} 页`, w: 350, h: 44 },
        { type: 'button', id: 'back', text: '返回列表', w: 200, h: 44, onClick: [{ type: 'link', page: 'list' }] },
      ],
    } });
    const result = await call('generate_prototype', { spec: twelve, output: join(work, 'twelve-pages.rp'), compact: false });
    assert.equal(result.pages.length, 12); assert.equal(new Set(result.pages.map(p => p.record)).size, 12);
    assert.equal(result.eventCoverage.declared, result.eventCoverage.materialized);
    assert.deepEqual((await call('axure_save', {})).chain, before.chain);
  });
  await check('relative output, overwrite: true and compact: true work cleanly', async () => {
    const rel = await call('generate_prototype', { spec, output: 'relative-out.rp', compact: true });
    assert.equal(rel.output, join(realpathSync.native(work), 'relative-out.rp'));
    assert.equal(rel.artifacts, undefined);
    assert(rel.previews?.list);
    const over = await call('generate_prototype', { spec, output: 'relative-out.rp', overwrite: true, compact: true });
    assert.equal(over.status, 'completed');
  });
  await check('RP/1 source file generates a native RP9 with a relative output', async () => {
    const source = join(root, 'examples/authoring/mobile-cards.rp1');
    const result = await call('generate_prototype', { source, output: '从源码生成.rp', compact: false });
    assert.equal(result.output, join(realpathSync.native(work), '从源码生成.rp'));
    assert.deepEqual(result.structure, { unparseable: 0, danglingRefs: 0, problems: 0 });
    assert.equal(result.eventCoverage.declared, result.eventCoverage.materialized);
    const rp = await readRpViaMcp(result.output);
    assert.equal(rp.pages.length, result.pages.length);
    assert.ok(rp.counts.widgets > 0);
  });
  await check('RP/1 native gestures and timed state changes pass the public stdio compiler', async () => {
    const source = join(root, 'examples/rp-language/native-gestures.rp1');
    const generated = await call('generate_prototype', {
      source, output: join(work, 'rp1-native-gestures.rp'), compact: false,
    });
    assert.deepEqual(generated.structure, { unparseable: 0, danglingRefs: 0, problems: 0 });
    assert.equal(generated.eventCoverage.declared, generated.eventCoverage.materialized);
    const rp = await readRpViaMcp(generated.output);
    const widgets = rp.pages[0].widgets;
    const events = widgets.flatMap(widget => widget.interactions ?? []);
    const actions = events.flatMap(event => event.cases.flatMap(kase => kase.actions));
    assert(events.some(event => event.event === 'OnSwipeRight'));
    assert(events.some(event => event.event === 'OnDragDrop'));
    assert(actions.some(action => action.rp1?.repeatInterval === 450));
    assert(actions.some(action => action.rp1?.mode === 'current'));
    assert(widgets.some(widget => widget.maxLength === 7));
  });
  await check('existing, protected and skill-root outputs fail before modifying a file while sibling workdirs work freely', async () => {
    const digest = createHash('sha256').update(readFileSync(generated.output)).digest('hex');
    await failure({ spec, output: generated.output });
    assert.equal(createHash('sha256').update(readFileSync(generated.output)).digest('hex'), digest);
    await failure({ spec, output: protectedPath }); assert(!existsSync(protectedPath));
    await failure({ spec, output: join(root, 'blocked-in-skill-root.rp') });
    assert(!existsSync(join(root, 'blocked-in-skill-root.rp')));
    const siblingDir = mkdtempSync(join(tmpdir(), 'zee-rp-sibling-free-'));
    try {
      const freeOut = await call('generate_prototype', { spec, output: 'free-sibling.rp', cwd: siblingDir, compact: true });
      assert.equal(freeOut.output, join(realpathSync.native(siblingDir), 'free-sibling.rp'));
    } finally {
      rmSync(siblingDir, { recursive: true, force: true });
    }
    await failure({ spec: { pages: [] }, output: join(work, 'empty.rp') });
    assert(!existsSync(join(work, 'empty.rp')));
  });
  await check('locate matches logical id with display name, progress-bar binds variable, and multiline paragraph supports set-text and rp_patch', async () => {
    const round2Spec = {
      language: 'rp/1',
      target: 9,
      variables: { done: '20' },
      pages: [{
        id: 'home',
        name: '今日',
        device: 'iphone-17',
        root: {
          type: 'phone-shell',
          id: 'shell',
          title: '知序 · 考研复习',
          children: [
            { label: 'headline', name: '今日主标题', text: '把今天，稳稳学扎实。', w: 354, h: 48, fontSize: 22, fontWeight: 700 },
            { type: 'progress-bar', id: 'prog', label: '今日进度', value: { variable: 'done' } },
            { paragraph: 'meaning', text: '旧段落第一行。\n旧段落第二行。\n旧段落第三行。', w: 354, h: 96, fontSize: 16 },
            { button: 'btnShort', text: '换成短释义', w: 354, h: 44, onClick: { set: { '@meaning': '短释义：先回忆，再查漏。' } } },
          ],
        },
      }],
    };
    const r2 = await call('generate_prototype', { spec: round2Spec, output: 'round2.rp', compact: true });
    assert.equal(r2.status, 'completed');
    const loc = await call('rp_inspect', { view: 'locate', path: r2.output, query: 'headline', page: '今日' });
    assert.equal(loc.total, 1);
    assert.equal(loc.candidates[0].name, '今日主标题');
    await call('axure_open', { path: r2.output });
    await call('rp_patch', { target: { name: 'meaning', page: '今日' }, text: '整段应只剩下这一句。' });
    const saved = await call('axure_save', { as: join(work, 'round2-edited.rp') });
    const rp = await readRpViaMcp(saved.physicalPath);
    const leftover = rp.pages[0].widgets.filter(w => String(w.text ?? '').includes('旧段落'));
    assert.equal(leftover.length, 0);
    assert(rp.pages[0].widgets.some(w => w.text === '整段应只剩下这一句。'));
  });
} finally {
  await client.close();
  if (keep) writeFileSync(join(work, 'report.json'), JSON.stringify({ generated, results }, null, 2) + '\n');
  else rmSync(work, { recursive: true, force: true });
}
const failed = results.filter(r => !r.passed).length;
console.log(JSON.stringify({ evidence: 'real-stdio-mcp', total: results.length, passed: results.length - failed, failed }));
process.exitCode = failed ? 1 : 0;
