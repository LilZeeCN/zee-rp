import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { designDiagnostics } from '../scripts/design-foundation.mjs';
import { bindFinalExport, checkFinalExport, finalFileHash } from '../scripts/preview-final-file.mjs';
import { verifyOfficialPreview } from '../scripts/authoring-workflow.mjs';
import { generatePrototype } from '../scripts/mcp-tools.mjs';
import { spawnPythonSync } from '../scripts/python.mjs';
const inventoryDesign = {
  version:1, audience:'仓库运营人员',
  direction:{ rationale:'快速扫读库存。', font:'Arial',
    palette:{ background:'#F3F6F5',surface:'#FFFFFF',ink:'#172433',muted:'#51676A',accent:'#174D86',onAccent:'#FFFFFF' } },
  pages:{ inventory:{ surface:'desktop', firstScreen:'看清库存', informationOrder:'先筛选，再看数据',
    primaryAction:'表头新建，行内编辑', visualPurpose:'对齐字段便于逐行核对', focal:'products', medium:'interface',
    choice:'table', rationale:'可批量选择',
    alternatives:[{id:'table',lead:'大表',order:'筛选后展示完整结果',action:'操作在表头'},
      {id:'detail',lead:'单品详情',order:'选择一条后读详情',action:'操作在详情关键信息旁'}] } },
};

test('fresh product briefs start the same process and bypass no required tasks', () => {
  for (const brief of ['做一个听展会的品牌官网', '商品批量编辑后台', '校聚校园活动 APP']) {
    const result = generatePrototype({ brief });
    assert.equal(result.status, 'needs-design-decisions');
    assert.deepEqual(result.requiredPerKeyPage, ['firstScreen','informationOrder','primaryAction','visualPurpose']);
    assert.equal(result.storyboard, undefined);
  }
  const incomplete = structuredClone(inventoryDesign);
  delete incomplete.pages.inventory.firstScreen;
  delete incomplete.pages.inventory.primaryAction;
  incomplete.pages.inventory.alternatives[1] = {...incomplete.pages.inventory.alternatives[0],id:'alternate'};
  const result = generatePrototype({ design:incomplete });
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.diagnostics.map(issue => issue.pointer), [
    '/design/pages/inventory/firstScreen','/design/pages/inventory/primaryAction','/design/pages/inventory/alternatives',
  ]);
});

test('new design requires the declared asset and rejects silent business or flagship defaults', () => {
  const design = structuredClone(inventoryDesign);
  design.pages.inventory.focal = 'focus';
  design.pages.inventory.medium = 'image';
  assert.equal(designDiagnostics(design).at(-1).code, 'E_DESIGN_ASSET');
  design.pages.inventory.medium = 'interface';
  const cwd = mkdtempSync(join(tmpdir(), 'zee-design-gate-'));
  try {
    const spec = {pages:[{id:'inventory',composition:{title:'Demo',blocks:[{id:'focus',role:'intro',text:'Primary'}]}}]};
    for (const composition of [spec.pages[0].composition,{...spec.pages[0].composition,layout:'flagship'}]) {
      spec.pages[0].composition = composition;
      const result = generatePrototype({design,spec,cwd,output:'demo.rp'});
      assert.equal(result.status,'failed');
      assert.equal(result.diagnostics[0].code,'E_DESIGN_DECISION');
    }
    const source = {pages:[{id:'inventory',root:{type:'box',id:'focus',w:400,h:600,children:[
      {type:'image',id:'cover',w:320,h:176,src:'asset-slot'},
    ]}}]};
    assert.equal(generatePrototype({design,spec:source,cwd,output:'demo.rp'}).diagnostics[0].code,'E_DESIGN_ASSET');
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});

test('each native chart state uses a shared zero origin, baseline and unit', () => {
  const child = spawnPythonSync(['-c',`
from rplang.visual_relations import compile_bar_chart
import json
print(json.dumps(compile_bar_chart({"type":"bar-chart","id":"activity","w":762,"h":100,
 "unit":"场","maximum":150,"categories":["演出","志愿"],"series":{"week":[38,0],"month":[109,150]}},"/chart")))
  `], {env:{...process.env,PYTHONPATH:new URL('../scripts',import.meta.url).pathname},encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);
  const chart = JSON.parse(child.stdout);
  assert.equal(chart.type,'dynamic-panel');
  const [week,month] = chart.states.map(state => Object.fromEntries(state.root.children.map(node => [node.id,node])));
  assert.equal(week.weekBar0.w,129);
  assert.equal(month.monthBar0.w,371);
  assert.equal(week.weekBar0.x,month.monthBar0.x);
  assert.equal(month.monthBar1.w,510);
  assert.equal(week.weekValue0.text,'38 场');
  assert.equal(month.monthValue0.text,'109 场');
  assert.equal(week.weekValue1.text,'0 场');
  assert.equal(week.weekBar1,undefined);
});

test('final verification rejects a candidate RP, changed artifacts and unbound HTML before launching Chrome', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'zee-final-'));
  try {
    const rp = join(cwd,'final.rp'), html = join(cwd,'official'), start = join(html,'start.html');
    writeFileSync(rp,'saved in RP9');
    mkdirSync(html);
    writeFileSync(start,'official player');
    const expectedRpSha256 = finalFileHash(rp);
    const request = {rp,html,expectedRpSha256,engine:'official',cwd};
    assert.equal((await verifyOfficialPreview(request)).code,'E_HTML_FINAL_MANIFEST');
    const manifest = bindFinalExport(rp,html,expectedRpSha256);
    assert.deepEqual(checkFinalExport(rp,html,expectedRpSha256),manifest);
    const source = readFileSync(rp);
    writeFileSync(rp,'other candidate');
    assert.equal((await verifyOfficialPreview(request)).code,'E_HTML_FINAL_RP');
    writeFileSync(rp,source);
    writeFileSync(start,'different HTML');
    assert.equal((await verifyOfficialPreview(request)).code,'E_HTML_FINAL_MISMATCH');
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});

test('v2 decision changes emitted native geometry, typography, surface and density', () => {
  const cwd = mkdtempSync(join(tmpdir(),'zee-regions-'));
  const previous = structuredClone(inventoryDesign);
  previous.version = 2;
  previous.direction.surface = {card:5};
  previous.direction.density = {row:32};
  previous.direction.typography = {headline:20};
  const {inventory:decision}=previous.pages;
  decision.actionWeights={action:'primary'};
  const place = (id,y) => ({id,x:24,y,w:350,h:100});
  decision.alternatives[0].regions = [place('table',40),place('details',165)];
  decision.alternatives[1].regions = [place('details',40),place('table',165)];
  const spec={language:'rp/1',pages:[{id:'inventory',name:'证据页',canvas:{w:450,h:450},designRegions:{
    table:[
      {id:'products',type:'box',x:0,y:0,w:350,h:96,layout:'stack',fill:'$ui.palette.accent',radius:'$ui.surface.card',
        children:[{id:'heading',type:'label',text:'库存核对',x:16,y:6,w:250,h:'$ui.density.row',
          color:'$ui.palette.onAccent',fontSize:'$ui.typography.headline'}]},
    ],
    details:[{id:'action',type:'button',text:'查询',icon:'search',x:0,y:0,w:118,h:42,fill:'$ui.palette.accent',color:'$ui.palette.onAccent'}],
  }}]};
  try {
    const render=(design,file)=>{
      const result=generatePrototype({cwd,output:file+'.rp',spec,design,verifyMode:'fast'});
      assert.equal(result.status,'completed',JSON.stringify(result.diagnostics));
      const scene=JSON.parse(readFileSync(join(cwd,file+'.assets','inventory.axvg.json'),'utf8'));
      const flatten=items=>items.flatMap(item=>[item,...flatten(item.scene?.items??[]),...(item.backgroundShape?[item.backgroundShape]:[])]);
      return flatten(scene.scene.items);
    };
    const initial=render(previous,'table');
    const changed=structuredClone(previous);
    changed.pages.inventory.choice='detail';
    Object.assign(changed.direction,{surface:{card:15},density:{row:46},typography:{headline:26}});
    changed.direction.palette.accent='#BB483A';
    changed.pages.inventory.actionWeights.action='plain';
    const after=render(changed,'details');
    const named=(nodes, suffix)=>nodes.find(node=>node.name?.endsWith(suffix));
    const plate=nodes=>nodes.find(node=>node.backgroundFills?.length&&node.name?.endsWith('products'));
    const sourcePlate=plate(initial), alternatePlate=plate(after);
    assert.equal(alternatePlate.rect.location.y-sourcePlate.rect.location.y,125);
    assert.notDeepEqual(alternatePlate.backgroundFills,sourcePlate.backgroundFills);
    assert.notDeepEqual(alternatePlate.corners,sourcePlate.corners);
    const label=named(initial,'heading'), afterLabel=named(after,'heading');
    assert.notEqual(afterLabel.rect.size.height,label.rect.size.height);
    assert.notEqual(afterLabel.text.paragraphs[0].inlines[0].size,label.text.paragraphs[0].inlines[0].size);
    assert(named(initial,'action--face').backgroundFills.length > 0);
    assert.equal(named(after,'action--face').backgroundFills.length,0);
    assert(initial.some(node=>node.name?.includes('--vector-')&&node.itemType===1&&node.backgroundFills?.[0]?.type!==3));
    const painted=structuredClone(previous);
    painted.pages.inventory.alternatives[1].regions=painted.pages.inventory.alternatives[0].regions;
    assert(designDiagnostics(painted).some(item=>item.message.includes('实际变化')));
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});
