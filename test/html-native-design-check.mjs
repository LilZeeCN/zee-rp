import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, renameSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { findChromeExecutable } from '../studio/cdp.mjs';
import { decodePng } from '../studio/png-decode.mjs';
import { parseSvgPathD } from '../studio/vector-paths.mjs';
import { readRp } from '../scripts/rp-read.mjs';

const repo=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const evidence=process.env.ZEE_TEST_HTML_DESIGN_EVIDENCE;
const entry=process.env.ZEE_TEST_MCP_BINARY??join(repo,'bin','mcp.mjs');
const desktop={width:1080,height:644};
const rows=[
  {id:'p1',title:'帆布包内袋',material:'粗棉线',state:'已到齐'},
  {id:'p2',title:'田径外套拉链',material:'5号拉链',state:'待补货'},
  {id:'p3',title:'围裙口袋开线',material:'黑色麻线',state:'已到齐'},
];
const repairSource=join(repo,'test/fixtures/html-native-design-post-layout.html');
const repair={source:repairSource,viewport:desktop,
  requiredNative:[{type:'repeater',page:'page_1',target:'repair-data'}]};
const native={variables:{filterMode:{type:'text',value:'all'}},datasets:{tickets:{rows}}};
const mapping={native,pages:{page_1:{
  vectors:['stitch-art'],
  names:{'queue-board':'修补派工队列',headline:'队列标题',filter:'只看材料到齐按钮',clear:'恢复全部按钮',
    status:'筛选状态标签',stitch:'可编辑主针脚','repair-title':'修补项目','repair-material':'所需材料','repair-ready':'领件状态'},
  repeaters:{repairs:{id:'repair-data',name:'真实修补单数据中继器',reason:'应用到整组真实工单的材料筛选需要保留数据和行模板',
    dataset:'tickets',key:'id',rows:['ticket-1','ticket-2','ticket-3'],
    fields:{'repair-title':'title','repair-material':'material','repair-ready':'state'}}},
  on:{filter:{click:{cases:[
    {label:'尚未筛选：只留可开工',when:{op:'==',left:{variable:'filterMode'},right:'all'},
      actions:[{type:'data-filter',target:{ref:'repair-data'},name:'ready',where:{op:'==',left:{item:'state'},right:'已到齐'}},
        {type:'set-variable',variable:'filterMode',value:'ready'},{type:'set-text',target:'status',text:'可开工 · 2 件'}]},
    {label:'已在可开工视图：保留筛选',else:true,actions:[{type:'set-text',target:'status',text:'可开工 · 2 件'}]},
  ]}}},
  click:{clear:[{type:'data-clear-filter',target:{ref:'repair-data'},name:'ready'},
    {type:'set-variable',variable:'filterMode',value:'all'},{type:'set-text',target:'status',text:'全部 · 3 件'}]},
}}};
const legacy=design=>({...design,mode:'inline-compat'});
const digest=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const text=(target,v)=>({action:'expect',target,expect:{text:v}});
const eq=(variable,equals)=>({action:'expect',expect:{variable,equals}});
const click=target=>({action:'click',target});
const txt=(i,v)=>text('page_1/repair-data/item/repair-title['+i+']',v);
const available=()=>{try{return spawnSync(findChromeExecutable(),['--version']).status===0;}catch{return false;}};

async function session(t,name) {
  const dir=evidence?join(resolve(evidence),name):mkdtempSync(join(tmpdir(),'zee-html-design-'));
  mkdirSync(dir,{recursive:true});
  const client=new Client({name:'html-native-design-acceptance',version:'1.0.0'});
  await client.connect(new StdioClientTransport({command:process.execPath,args:[entry],cwd:dir,env:{...process.env},stderr:'pipe'}));
  t.after(async()=>{await client.close();if(!evidence)rmSync(dir,{recursive:true,force:true});});
  let n=0;
  const call=async(tool,args,{fail=false,label=null}={})=>{
    const raw=await client.callTool({name:tool,arguments:args}, {timeout:180000});
    const r=raw.structuredContent??JSON.parse(raw.content.find(c=>c.type==='text').text);
    if(evidence){
      const key=label??(++n+'-'+tool);
      writeFileSync(join(dir,key+'.json'),JSON.stringify({args,result:r},null,2)+'\n');
      raw.content.filter(c=>c.type==='image').forEach((c,i)=>writeFileSync(join(dir,key+'-'+i+'.png'),Buffer.from(c.data,'base64')));
    }
    if(fail)assert(raw.isError||r.status==='failed'||r.ok===false,JSON.stringify(r).slice(0,7000));
    else assert(!raw.isError&&r.status!=='failed'&&r.ok!==false,JSON.stringify(r).slice(0,8200));
    return r;
  };
  return {client,dir,call};
}

test('MCP exports a native HTML table and Studio edits a single cell without ungrouping', {skip:!available()&&'Chrome/Chromium not available'}, async t=>{
  const {dir,call}=await session(t,'order-grid');
  const output=join(dir,'orders.rp');
  const html=`<style>table{border-collapse:collapse}td,th{width:140px;height:38px;padding:0 12px;border:1px solid #ccddee}
    thead{background:#dceafe}tbody tr:first-child{background:#f1f5f9}td:last-child{text-align:right}</style>
    <h1>采购订单</h1><table id="orders"><thead><tr><th>门店</th><th>状态</th><th>金额</th></tr></thead>
    <tbody><tr><td>滨江店</td><td>已入库</td><td id="amount">555.00</td></tr>
    <tr><td>湖滨店</td><td></td><td>320.00</td></tr></tbody></table>`;
  const frozen=await call('generate_prototype',{output,design:{html,viewport:desktop,requiredNative:[{type:'table',target:'orders'}]}});
  const built=await call('generate_prototype',{output,design:{draft:frozen.draft,mapping:{}}});
  assert(built.editorHandoff.nativeSlots.some(s=>s.id==='orders'&&s.type==='Table'&&s.rowCount===3&&s.columnCount===3));
  function verify(path,amount){
    const page=readRp(readFileSync(path),{full:true,includeLayout:true}).pages[0],widgets=page.widgets;
    const tables=widgets.filter(w=>w.type==='Table'),cells=widgets.filter(w=>w.type==='TableCell');
    assert.equal(tables.length,1);
    assert.equal(cells.length,9);
    assert.equal(widgets.filter(w=>w.type==='Layer').length,0,'No artificial canvas wrapper on generation or reimport');
    const rest=widgets.filter(w=>!['Table','TableCell'].includes(w.type));
    assert.equal(widgets.length,11,'Exactly one native table, nine native cells, and the title; no fake canvas controls');
    assert.equal(rest.length,1);assert.equal(rest[0].type,'VectorShape');assert.match(rest[0].text,/^(采购订单|另一份原稿)$/);
    assert.equal(page.nativePageStyle.background,'#FFFFFF');
    assert.deepEqual(page.nativePageStyle.viewerDimensions,{w:desktop.width,h:0});assert.equal(page.nativePageStyle.viewerMode,"web");
    const {rows,columns,cells:refs}=tables[0].raw;
    assert.deepEqual([rows,columns],[3,3]);
    assert.deepEqual(refs.map(c=>c.ref),cells.map(c=>c.className+'#'+c.id));
    assert.deepEqual(cells.map(c=>c.text??''),['门店','状态','金额','滨江店','已入库',amount,'湖滨店','','320.00']);
    assert.equal(cells[0].nativeLayout.fill,'#DCEAFE');
    assert.equal(cells[3].nativeLayout.fill,'#F1F5F9');
    assert.equal(cells[5].nativeLayout.textAlign,'right');
    assert.equal(cells[5].nativeLayout.textPaddingX,12);
    return cells[5].guid;
  }
  const amountGuid=verify(output,'555.00');
  const alternate=join(dir,'alternate.rp');
  const other=await call('generate_prototype',{output:alternate,design:{html:html.replace('采购订单','另一份原稿'),viewport:desktop}});
  const alternateDoc=await call('generate_prototype',{output:alternate,includeImage:false,design:{draft:other.draft,mapping:{}}});
  const bundleDir=join(dir,'bundle');
  const projectDir=join(dir,'edit'),{url}=await call('studio_open_project',{projectDir,sourcePath:built.source,port:0});
  try{
    const ctx=await call('studio_inspect',{url,view:'context'});
    const edit=await call('studio_command',{url,pageId:'page_1',baseRevision:ctx.appliedRevision,
      idempotencyKey:'single-cell',commands:[{type:'setText',nodeId:'amount',text:'628.50'}]});
    const edited=join(dir,'edited.rp');
    const result=await call('studio_export',{url,baseRevision:edit.appliedRevision,format:'rp',outRpPath:edited});
    assert(result.validationPassed,JSON.stringify(result.report.geometryAlignment));
    assert.equal(result.report.geometryAlignment.totalCompared,11);
    await call('studio_export',{url,format:'bundle',action:'export',bundleDir});
    verify(edited,'628.50');
    const artifacts=[alternate,alternate+'.baseline.json',alternate+'.source/source.json',alternateDoc.source,
      alternate+'.source/frozen-design.json',alternate+'.source/native-mapping.json'];
    const before=artifacts.map(digest);
    const dest={url,baseRevision:edit.appliedRevision,format:'rp',outRpPath:alternate};
    for (const overwrite of [undefined,false]) {
      const conflict=await call('studio_export',{...dest,overwrite},{fail:true});
      assert.equal(conflict.code,'EEXIST');
      assert.deepEqual(artifacts.map(digest),before);
    }
    const replaced=await call('studio_export',{...dest,overwrite:true});
    assert(replaced.validationPassed);
    verify(alternate,'628.50');
    assert(!JSON.stringify(replaced).includes('.zee-publish-'));
    assert.equal(JSON.parse(readFileSync(alternate+'.baseline.json')).rpSha256,digest(alternate));
    verify(output,'555.00');
  }finally{await call('studio_open_project',{action:'close',url,projectDir});}
  renameSync(projectDir,projectDir+'-offline');
  renameSync(output+'.source',output+'.source-offline');
  const restore=join(dir,'relocated');
  const pack={format:'bundle',bundleDir};
  const valid=await call('studio_export',{...pack,action:'verify'});
  assert(valid.ok);
  await call('studio_export',{...pack,action:'import',targetProjectDir:restore,overwrite:false});
  for (const file of ['native-mapping.json','frozen-design.json','authored-html/page_1.html.txt']) {
    const path=join(bundleDir,file);
    renameSync(path,path+'.offline');
    const invalid=await call('studio_export',{...pack,action:'verify'},{fail:true});
    assert(invalid.fileMismatches.some(m=>m.path===file));
    renameSync(path+'.offline',path);
  }
  const manifestPath=join(bundleDir,'bundle-manifest.json');
  const manifest=JSON.parse(readFileSync(manifestPath));
  manifest.files=manifest.files.filter(f=>f.path!=='native-mapping.json');
  writeFileSync(manifestPath,JSON.stringify(manifest));
  const unlisted=await call('studio_export',{...pack,action:'verify'},{fail:true});
  assert(unlisted.fileMismatches.some(m=>m.reason==='unlisted'));
  const restored=await call('studio_open_project',{projectDir:restore,port:0});
  try {
    const args={url:restored.url,baseRevision:restored.appliedRevision,format:'rp'};
    const moved=await call('studio_export',{...args,outRpPath:join(dir,'relocated.rp')});
    verify(moved.outRpPath,'628.50');
    let op=await call('studio_export',{...args,async:true,requestKey:'move-frozen-table'});
    for(let i=0;i<300 && ['running','queued'].includes(op.status);i++){
      await new Promise(resolve=>setTimeout(resolve,100));
      op=await call('studio_operations',{action:'get',url:args.url,id:op.id});
    }
    assert.equal(op.status,'succeeded',JSON.stringify(op.diagnostic));
    assert.equal(op.resultSummary.validationPassed,true);
    assert.equal(op.resultSummary.geometryCompared,11);
    verify(op.resultSummary.output,'628.50');
  } finally {await call('studio_open_project',{action:'close',url:restored.url,projectDir:restore});}

  const bare=join(dir,'no-companions.rp'), edited=join(dir,'edited-bare.rp');
  copyFileSync(output,bare);
  const before=digest(bare);
  const open=async (path,name,fn)=>{
    const projectDir=join(dir,name);
    const {url,appliedRevision,importCompatibility}=await call('studio_open_project',{projectDir,sourcePath:path,port:0});
    try {
      assert.equal(importCompatibility.nativeLayout.issueCount,0,JSON.stringify(importCompatibility.nativeLayout.issues));
      const doc=JSON.parse(readFileSync(join(projectDir,'document.json')));
      await fn({url,baseRevision:appliedRevision},doc.pages[0]);
    } finally {await call('studio_open_project',{action:'close',url,projectDir});}
  };
  await open(bare,'bare-studio',async (args,page)=>{
    const edit=await call('studio_command',{...args,pageId:page.id,idempotencyKey:'single-bare-cell',
      commands:[{type:'setText',nodeId:'rp_'+amountGuid,text:'628.50'}]});
    const exported=await call('studio_export',{...args,baseRevision:edit.appliedRevision,format:'rp',outRpPath:edited});
    assert(exported.validationPassed,JSON.stringify(exported.report.geometryAlignment));
    assert.equal(exported.report.geometryAlignment.coverage,1);
    verify(edited,'628.50');
  });
  const reopened=join(dir,'reopened.rp');
  copyFileSync(edited,reopened);
  await open(reopened,'reopened-studio',async (args,page)=>{
    assert.match(JSON.stringify(page),/628\.50/);
    const again=await call('studio_export',{...args,format:'rp',outRpPath:join(dir,'again.rp')});
    verify(again.outRpPath,'628.50');
  });
  assert.equal(digest(bare),before);
});

test('HTML table defaults keep blank cells and distinguish action targets from unrelated copy', {skip:!available()&&'Chrome/Chromium not available'}, async t=>{
  const {dir,call}=await session(t,'plain-grid');
  const output=join(dir,'plain.rp');
  const html=`<button id="select">选择</button><p id="notice">待更新</p>
    <table id="plain"><tr><th>门店名称</th><th>交接状态</th></tr><tr><td id="text">西湖店</td><td></td></tr></table>
    <table id="live"><tr><td id="status">待发货</td><td>滨江店</td></tr></table>`;
  const frozen=await call('generate_prototype',{output,design:{html,viewport:desktop}});
  const click={select:[{type:'set-text',target:'status',text:'已发货'}]};
  const slots={plain:{type:'table',id:'plain',name:'交接班'}};
  await call('generate_prototype',{output,design:{draft:frozen.draft,mapping:{pages:{page_1:{click,slots}}}}});
  const widgets=readRp(readFileSync(output),{includeLayout:true}).pages[0].widgets;
  assert.deepEqual(widgets.filter(w=>w.type==='Table').map(w=>w.name),['交接班']);
  assert.deepEqual(widgets.filter(w=>w.type==='TableCell').map(w=>w.text??''),['门店名称','交接状态','西湖店','']);
  assert(widgets.some(w=>w.type==='VectorShape'&&w.text==='待发货'));
});

test('HTML table frame and row separators move to just the exposed cell edges', {skip:!available()&&'Chrome/Chromium not available'}, async t=>{
  const {dir,call}=await session(t,'row-separators');
  const output=join(dir,'separators.rp');
  const html=`<style>table{border-collapse:collapse;border:1px solid #ccddee}tr{border-bottom:1px solid #ccddee}
    td{height:40px;width:140px}</style><table><tr><td>滨江店</td><td>待收货</td></tr>
    <tr><td>湖滨店</td><td>已入库</td></tr></table>`;
  const frozen=await call('generate_prototype',{output,design:{html,viewport:desktop}});
  await call('generate_prototype',{output,design:{draft:frozen.draft,mapping:{}}});
  const widgets=readRp(readFileSync(output),{full:true}).pages[0].widgets;
  const sides=['left','top','right','bottom'];
  assert.deepEqual(widgets.filter(w=>w.type==='TableCell').map(w=>sides.map(s=>w.raw[s+'-border-width'])),
    [[1,1,0,1],[0,1,1,1],[1,0,0,1],[0,0,1,1]]);
});

test('HTML table promotion preserves merged layouts and interactive row owners', {skip:!available()&&'Chrome/Chromium not available'}, async t=>{
  const {dir,call}=await session(t,'grid-fallback');
  const output=join(dir,'fallback.rp');
  const html=`<style>table{border-collapse:collapse}td{width:168px;height:36px;border:1px solid #ccddee}</style>
    <p id="notice">请选择</p><table id="actions"><tr id="pick"><td>滨江店</td><td>已入库</td></tr></table>
    <table id="merged"><tr><td colspan="2">配送安排</td></tr><tr><td>湖滨店</td><td>待发货</td></tr></table>`;
  const frozen=await call('generate_prototype',{output,design:{html,viewport:desktop}});
  const on={pick:{click:[{type:'set-text',target:'notice',text:'已选择'}]}};
  const build=(page,opts)=>call('generate_prototype',{output,design:{draft:frozen.draft,mapping:{pages:{page_1:page}}}},opts);
  const rejected=await build({on,slots:{merged:{type:'table',id:'merged'}}},{fail:true});
  assert.equal(rejected.code,'E_DESIGN_REQUIRED_NATIVE');
  assert(!existsSync(output));
  await build({on});
  const widgets=readRp(readFileSync(output),{includeLayout:true}).pages[0].widgets;
  assert(!widgets.some(w=>w.type==='Table'));
  assert(widgets.some(w=>w.type==='Layer'&&w.interactions?.some(a=>a.event==='OnClick')));
  assert(widgets.some(w=>w.text==='配送安排'));
});

test('MCP promotes a blank design by operation, not industry words; old Studio edits remain scoped', {skip:!available()&&'Chrome/Chromium not available'}, async t=>{
  const {client,dir,call}=await session(t,'ordinary');
  assert(client.getInstructions().includes('first freely design ordinary HTML/CSS/SVG'));
  const known=await client.listTools();
  assert.equal(known.tools.find(t=>t.name==='generate_prototype').inputSchema.properties.design.type,'object');
  const blank=await call('studio_open_project',{projectDir:join(dir,'blank'),domain:'mobile',port:0});
  try{
    const brief='把社区的旧书交换规则做成一页，读者先知道能不能直接换，点一下看无人值守时该怎么交接。';
    const plan=await call('studio_stage',{url:blank.url,stage:'planning',brief,target:{pageId:'home'}});
    assert.equal(plan.brief.task,brief);assert.equal(plan.routing.authoringRoute,'html-native-design');
    assert.equal(plan.referencePack,null);assert.deepEqual(plan.availableReferencePacks,[]);
    assert.equal(plan.authoring.nextCall.arguments.topic,'html-design');
    const help=await call(plan.authoring.nextCall.tool,plan.authoring.nextCall.arguments);
    assert.equal(help.route,'html-native-design');
    assert(!JSON.stringify(help).includes('背单词'));
    assert.equal(help.stage,'author-html');
    assert.equal(help.capabilities,undefined);
    assert(!JSON.stringify(help).includes('data-rp-slot'));
    assert(!JSON.stringify(client.getInstructions()).includes('dynamic-panel'));
    // Static request intentionally does not name a widget or ask for SVG.
    const html='<!doctype html><meta charset=utf-8><title>旧书换手 · 共用书架</title><style>*{box-sizing:border-box}body{margin:0;background:#f5e9d4;color:#12362c;font-family:"PingFang SC",sans-serif}main{width:100%;height:800px;padding:30px}header{border-bottom:1px solid #446556;padding-bottom:30px}h1{margin:90px 0 18px;font-size:44px;line-height:1.16}p{font-weight:500;line-height:1.5}button{margin-top:36px;height:56px;width:250px;border:0;border-radius:0;background:#12362c;color:white;font-size:18px}</style><main id="guide" data-rp-name="交接说明"><header id="shelf">03 号架 / 留一本，取一本</header><h1 id="heading" data-rp-name="书架主标题">今晚还能换</h1><p id="notice" data-rp-name="交接提示">放下一本完好的书，就能带走一本。</p><button id="closed" data-rp-name="无人值守切换">现在没人值守</button></main><script type="application/json" id="rp-native-contract">{"click":{"closed":[{"type":"set-text","target":"notice","text":"把书和借阅签一起放在下层。"}]}}</script>';
    const output=join(dir,'books.rp');
    const plain=html.slice(0,html.indexOf('<script')).replace(/ data-rp-name="[^"]*"/g,'');
    const frozen=await call('generate_prototype',{output,design:{html:plain,viewport:{width:390,height:800}}});
    assert.equal(frozen.status,'awaiting-mapping');assert(!existsSync(output));
    const late=await call('studio_describe',{topic:'html-design',name:'actions',draft:frozen.draft});
    assert.equal(late.stage,'map-native');assert(late.capabilities.actions);
    const d=await call('generate_prototype',{output,design:{draft:frozen.draft,mapping:{pages:{page_1:{
      names:{heading:'书架主标题',closed:'无人值守切换',guide:'交接说明'},
      click:{closed:[{type:'set-text',target:'notice',text:'把书和借阅签一起放在下层。'}]},
    }}}},verify:true,includeImage:true,
      verifySteps:[text('notice','放下一本完好的书，就能带走一本。'),click('closed'),text('notice','把书和借阅签一起放在下层。')]});
    assert.equal(d.route,'html-native-design');assert.equal(d.behaviorVerification.passed,3);
    assert.equal(d.designProjection.pages[0].nativeSlots.length,0);
    assert.equal(d.designProjection.pages[0].projected.length,0);
    assert.equal(d.behaviorVerification.previewInput,'matching-studio-snapshot');
    const png=readFileSync(d.behaviorVerification.screenshot);
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[390,800]);
    assert(existsSync(d.behaviorVerification.proofReport));
    const hash=digest(output);
    const opened=await call('studio_open_project',{projectDir:join(dir,'edit-projected'),sourcePath:d.source,port:0});
    try {
      const ctx=await call('studio_inspect',{url:opened.url,view:'context'});
      const found=await call('studio_inspect',{url:opened.url,view:'nodes',pageId:'page_1',nodeId:'heading'});
      const planEdit=await call('studio_stage',{url:opened.url,stage:'edit',brief:'只把主标题改为今晚照常换，其他不动',
        target:{pageId:'page_1',nodeIds:['heading'],revision:ctx.appliedRevision}});
      assert.equal(planEdit.routing.authoringRoute,'in-place-native');
      assert.equal(planEdit.authoring.nextCall.tool,'studio_command');
      assert.equal(planEdit.defaultNewDesign,undefined);
      assert(found.nodes.some(n=>n.text==='今晚还能换'));
      const replacement=await call('studio_command',{url:opened.url,pageId:'page_1',baseRevision:ctx.appliedRevision,
        idempotencyKey:'edit-title-only',commands:[{type:'setText',nodeId:'heading',text:'今晚照常换'}]});
      const edited=join(dir,'books-edited.rp');
      await call('studio_export',{url:opened.url,baseRevision:replacement.appliedRevision,format:'rp',outRpPath:edited});
      const actual=readRp(readFileSync(edited),{includeLayout:true});
      assert.equal(actual.pages[0].widgets.find(w=>w.name==='书架主标题').text,'今晚照常换');
      assert.equal(actual.pages[0].widgets.find(w=>w.name==='无人值守切换').interactions[0].event,'OnClick');
      assert.equal(digest(output),hash);
      assert.equal(readFileSync(edited+'.source/authored-html/page_1.html.txt','utf8'),plain);
      const rejected=await call('studio_open_project',{projectDir:join(dir,'edit-projected'),design:{html},port:0},{fail:true});
      assert.equal(rejected.code??rejected.diagnostics?.[0]?.code,'E_DESIGN_REPLACE');
    } finally {await call('studio_open_project',{action:'close',url:opened.url,projectDir:join(dir,'edit-projected')});}
  } finally {await call('studio_open_project',{action:'close',url:blank.url,projectDir:join(dir,'blank')});}
});

test('one file contains named native groups, non-clamped editable SVG, actual Axure Repeater data and named conditional Cases', {skip:!available()&&'Chrome/Chromium not available'}, async t=>{
  const {dir,call}=await session(t,'repeater');
  const output=join(dir,'百针修补铺.rp');
  const verifySteps=[text('status','全部 · 3 件'),txt(0,rows[0].title),txt(1,rows[1].title),txt(2,rows[2].title),
    click('filter'),eq('filterMode','ready'),text('status','可开工 · 2 件'),txt(0,rows[0].title),txt(1,rows[2].title),
    click('filter'),txt(1,rows[2].title),click('clear'),eq('filterMode','all'),txt(1,rows[1].title),txt(2,rows[2].title)];
  const authored=join(dir,'authored.html');
  writeFileSync(authored,readFileSync(repairSource));
  const frozen=await call('generate_prototype',{output,design:{...repair,source:authored}},{label:'freeze-original'});
  assert.equal(frozen.status,'awaiting-mapping');assert(!existsSync(output));
  assert(frozen.pages[0].measured.some(n=>n.id==='title-2'&&n.parentId==='ticket-2'));
  assert(!readFileSync(authored,'utf8').includes('data-rp-slot'));
  const scalar=await call('studio_describe',{topic:'html-design',name:'repeater',draft:frozen.draft});
  assert.match(scalar.guidance,/第一行/);
  // Even when the caller edits the original file after submission, use the frozen bytes.
  writeFileSync(authored,'<!doctype html><p>Not the frozen candidate.</p>');
  const changedDraft=join(dir,'requires-refreeze.json');
  writeFileSync(changedDraft,readFileSync(frozen.draft.path,'utf8')+'\n');
  const stale=await call('generate_prototype',{output,design:{draft:{...frozen.draft,path:changedDraft},mapping},includeImage:false},{fail:true});
  assert.equal(stale.code,'E_DESIGN_DRAFT_STALE');assert(!existsSync(output));
  const noBindings=await call('generate_prototype',{output,design:{draft:frozen.draft,mapping:{}},includeImage:false},{fail:true});
  assert.equal(noBindings.code,'E_DESIGN_REQUIRED_NATIVE');assert(!existsSync(output));
  const broken=structuredClone(mapping);
  broken.native.datasets.tickets.rows[1].title='Wrong initial data';
  const incompatible=await call('generate_prototype',{output,design:{draft:frozen.draft,mapping:broken},includeImage:false},{fail:true});
  assert.equal(incompatible.code,'E_DESIGN_REPEATER_BINDING');assert(!existsSync(output));
  const built=await call('generate_prototype',{output,design:{draft:frozen.draft,mapping},verify:true,verifySteps,includeImage:false},{label:'MCP-build-repeater'});
  assert.equal(built.designProjection.draftSha256,frozen.draft.sha256);
  assert.deepEqual(readFileSync(output+'.source/authored-html/page_1.html.txt'),readFileSync(repairSource));
  assert.deepEqual(JSON.parse(readFileSync(output+'.source/native-mapping.json','utf8')),mapping);
  assert.equal(built.route,'html-native-design');
  assert.equal(built.behaviorVerification.passed,verifySteps.length);
  assert.equal(built.behaviorVerification.verification.behaviorVerified,true);
  assert.equal(built.behaviorVerification.previewInput,'matching-studio-snapshot');
  assert.deepEqual(built.structure,{unparseable:0,danglingRefs:0,problems:0});
  assert.equal(built.editorHandoff.status,'passed');
  assert.equal(built.editorHandoff.officialEditorNotRun,true);
  assert.equal(built.designProjection.pages[0].projected.length,3);
  const {pages,containedWidgets}=readRp(readFileSync(output),{full:true,includeVectors:true,includeLayout:true,includeUsage:true});
  const {widgets}=pages[0];
  assert(!widgets.some(w=>w.type==='ImageBox'||w.type==='Image'));
  const repeater=widgets.find(w=>w.name==='真实修补单数据中继器');
  assert.equal(repeater.className,'Axure:DiagramObject:Repeater');
  assert.deepEqual([repeater.x,repeater.y,repeater.w,repeater.h],[436,370,588,160]);
  assert.equal(built.designProjection.pages[0].nativeSlots[0].derivedFrom.rowGap,8);
  const data=repeater.raw.Data.body;
  const fields=new Map(data.columns.map(c=>[c.body['variable-id'],c.body.name]));
  assert.deepEqual([...fields.values()],['id','title','material','state']);
  assert.deepEqual(data.rows.map(row=>Object.fromEntries(row.body.elements.map(({body})=>[fields.get(body['column-id']),body.value]))),rows);
  assert.match(repeater.raw.BaseDiagram.ref,/Axure:RepeatableDiagram/);
  assert.equal(repeater.interactions.find(i=>i.event==='OnItemLoad').cases[0].actions.filter(a=>a.type==='set-text').length,3);
  const template=containedWidgets.filter(w=>w.container?.some(c=>String(c).startsWith(repeater.name)));
  assert(template.some(w=>w.name==='所需材料'&&w.type==='VectorShape'));
  for(const [name,id] of [['修补项目','repair-title'],['所需材料','repair-material'],['领件状态','repair-ready']]){
    const item=template.find(w=>w.name===name);
    const before=frozen.pages[0].measured.find(w=>w.id===id);
    assert(item&&before,JSON.stringify({name,id}));
    assert(Math.abs(repeater.x+item.x-before.x)<=1&&Math.abs(repeater.y+item.y-before.y)<=1,
      JSON.stringify({name,before,native:[repeater.x+item.x,repeater.y+item.y]}));
  }
  const filter=widgets.find(w=>w.name==='只看材料到齐按钮');
  const cases=filter.interactions.find(ix=>ix.event==='OnClick').cases;
  assert.deepEqual(cases.map(c=>c.description),['尚未筛选：只留可开工','已在可开工视图：保留筛选']);
  assert.equal(cases[0].hasCondition,true);
  assert.equal(cases[0].usage.expressions.length,0);
  assert.match(cases[0].actions[0].type,/AddFilterToRepeaterAction/);
  assert.match(cases[0].actions[0].human,/真实修补单数据中继器/);
  assert.match(widgets.find(w=>w.name==='恢复全部按钮').interactions[0].cases[0].actions[0].type,/RemoveFilterFromRepeaterAction/);
  const layout=widgets.find(w=>w.name==='修补派工队列');
  assert.equal(layout.nativeLayout.isGroup,true);assert(layout.nativeLayout.childIds.includes(filter.id));
  assert.equal(widgets.find(w=>w.name==='队列标题').text,'今晚的修补单');
  const stitch=widgets.find(w=>w.name==='可编辑主针脚');
  assert.equal(stitch.shape,300);
  const [curve]=stitch.controlPoints;
  assert.equal(curve.length,4);
  const flattened=curve.map(({Path:p})=>[stitch.x+p.X*stitch.w,stitch.y+p.Y*stitch.h]);
  const expected=[[107,340],[179,328],[247,336],[324,335]];
  assert(flattened.every((point,i)=>point.every((n,a)=>Math.abs(n-expected[i][a])<=1.25)),JSON.stringify({flattened,expected}));
  const firstHandle=curve[0].HigherHandle;
  assert(Math.abs(stitch.x+firstHandle.X*stitch.w-141)<=1.25);
  assert(Math.abs(stitch.y+firstHandle.Y*stitch.h-292)<=1.25);
  if(evidence)writeFileSync(join(dir,'native-readback.json'),JSON.stringify({groups:[layout],filter,cases,repeater,template,stitch,flattened,expected},null,2)+'\n');
  const decorOut=join(dir,'lookalike.rp');
  const decor=await call('generate_prototype',{output:decorOut,design:{source:repairSource,viewport:desktop},includeImage:false},{label:'lookalike-freeze'});
  await call('generate_prototype',{output:decorOut,design:{draft:decor.draft,mapping:{}},includeImage:false},{label:'lookalike-no-native'});
  const dc=readRp(readFileSync(decorOut),{includeLayout:true});
  assert(!dc.pages[0].widgets.some(w=>w.type==='Repeater'));
  assert(rows.every(row=>dc.pages[0].widgets.some(w=>w.text===row.title)));
  const oldTitle=dc.pages[0].widgets.find(w=>w.text==='今晚的修补单');
  const newTitle=widgets.find(w=>w.name==='队列标题');
  assert.deepEqual([oldTitle.x,oldTitle.y,oldTitle.w,oldTitle.h],[newTitle.x,newTitle.y,newTitle.w,newTitle.h]);
  const inspect=await call('rp_inspect',{view:'verify',path:output});
  assert.deepEqual(inspect.structure,built.structure);
  for(const [label,steps] of [['initial',[txt(1,rows[1].title)]],['filtered',[click('filter'),txt(1,rows[2].title)]],['restored',[click('filter'),click('clear'),txt(1,rows[1].title)]]]){
    const r=await call('verify_prototype',{rp:output,engine:'studio-html',frame:'artboard',viewport:{width:1080,height:756},noCache:true,
      screenshot:join(dir,label+'.png'),steps},{label:'Chromium-'+label});
    assert.equal(r.passed,steps.length);
    const png=readFileSync(r.screenshot);assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[1080,644]);
  }
  assert.equal(digest(join(dir,'initial.png')),digest(join(dir,'restored.png')));
  assert.notEqual(digest(join(dir,'initial.png')),digest(join(dir,'filtered.png')));
  if(process.platform==='linux'&&evidence){
    const official=await call('verify_prototype',{rp:output,engine:'official',steps:[txt(1,rows[1].title)],noCache:true},{fail:true,label:'official-host-boundary'});
    assert.equal(official.verification.browserLoaded,false);
  }
});

test('marked design rejects invalid objects, runs no scripts or external requests, and never falls to legacy HTML', {skip:!available()&&'Chrome/Chromium not available'}, async t=>{
  const {dir,call}=await session(t,'isolation');
  let hits=0,connections=0;
  const sentinel=createServer((_req,res)=>{hits++;res.end('sentinel');});
  sentinel.on('connection',()=>connections++);
  sentinel.listen(0,'127.0.0.1');await once(sentinel,'listening');
  t.after(()=>sentinel.close());
  const target='http://127.0.0.1:'+sentinel.address().port+'/sentinel';
  const output=join(dir,'static.rp');
  const staticText='<style>body{background:#fff}p{width:180px;height:24px}</style><p id="safe">Unchanged</p>';
  const built=await call('generate_prototype',{output,verifyMode:'fast',
    design:{mode:'inline-compat',html:staticText+'<link rel=preconnect href="'+target+'"><script>document.querySelector("p").textContent="Script ran";fetch('+JSON.stringify(target)+')</script><style>@import url("'+target+'"); p{background-image:url("'+target+'"),linear-gradient(red,blue)}</style>'}});
  assert.equal(built.designProjection.pages[0].scriptsIgnored,1);
  assert(!readFileSync(built.source,'utf8').includes(target));
  const page=readRp(readFileSync(output)).pages[0];
  assert(page.widgets.some(w=>w.text==='Unchanged'));
  assert(!page.widgets.some(w=>w.text==='Script ran'));
  const cases=[
    ['remote',{source:target},'E_DESIGN_SOURCE'],
    ['external-image',{html:staticText+'<img style="width:30px;height:40px" src="'+target+'">'},'E_DESIGN_BROWSER'],
    ['file-image',{html:staticText+'<img style="width:30px;height:40px" src="./other-local-file.png">'},'E_DESIGN_BROWSER'],
    ['inline-action',{html:staticText+'<button id="go">Go</button><script type="application/json" id="rp-native-contract">{"click":{"go":["open-link url='+target+'"]}}</script>'},'E_DESIGN_CONTRACT'],
    ['missing-slot',{html:staticText+'<div id="missing" data-rp-slot style="width:100px;height:48px"></div>'},'E_DESIGN_CONTRACT'],
    ['unmaterialized-action',{html:staticText+'<button id="fill">Test</button><script type="application/json" id="rp-native-contract">{"click":{"fill":[{"type":"set-text","target":"not-there","text":"Missing"}]}}</script>'},'E_EXPORT_COMPILE_FAILED'],
  ];
  for(const [name,design,code] of cases){
    const bad=join(dir,name+'.rp');
    const rejected=await call('generate_prototype',{design:legacy(design),output:bad,verifyMode:'fast'},{fail:true});
    assert.equal(rejected.code,code,JSON.stringify(rejected));
    assert(!existsSync(bad)&&!existsSync(bad+'.source')&&!existsSync(bad+'.lock'));
  }
  const old=digest(output);
  const rejected=await call('generate_prototype',{design:legacy({html:staticText}),output,overwrite:true},{fail:true});
  assert.equal(rejected.code,'E_DESIGN_REPLACE');
  assert.equal(digest(output),old);
  assert.equal(hits,0);assert.equal(connections,0);
});

test('malformed path terminates immediately and rejects missing, stray and nonfinite parameters',()=>{
  for(const d of ['M 1 2 Z 5','M 1 L 3 3','M 1 1 L','M 1e500 1 L 2 3'])assert.throws(()=>parseSvgPathD(d),{code:'E_VECTOR_PATH_SYNTAX'});
});

test('Studio HTML input directly opens a new project retaining genuine named dynamic panel states across pages', {skip:!available()&&'Chrome/Chromium not available'}, async t=>{
  const {dir,call}=await session(t,'studio-panel');
  const vp={width:390,height:550};
  const nativePanel={id:'details',type:'dynamic-panel',states:[
    {id:'normal',name:'初始交接'},
    {id:'changed',name:'改为篮投',root:{type:'label',id:'after',name:'篮投文案',w:250,h:40,text:'请放入蓝色篮子。'}},
  ]};
  const pack=JSON.stringify({slots:{details:nativePanel},click:{
    next:[{type:'set-panel-state',target:'details',state:'changed'}],
    done:[{type:'link',page:'stamped'}],
  }});
  const html='<!doctype html><meta charset=utf-8><title>交接</title><style>body{margin:20px}div{width:300px;height:75px;background:#eee}button{height:43px;padding:10px}</style><h1 id="title">车间交接</h1><div id="details"><p id="before">现在交给领工人。</p></div><button id="next" data-rp-name="改为篮投按钮">改为篮投</button><button id="done" data-rp-name="登记完成按钮">完成登记</button><script type="application/json" id="rp-native-contract">'+pack+'</script>';
  const stamped='<!doctype html><meta charset=utf-8><title>完成登记</title><h1 id="confirmation">已盖章</h1>';
  const projectDir=join(dir,'studio');
  const plain=html.slice(0,html.indexOf('<script')).replace(/ data-rp-name="[^"]*"| data-rp-slot/g,'');
  const frozen=await call('studio_open_project',{projectDir,port:0,design:{name:'交接验证',requiredNative:['dynamic-panel'],
    pages:[{id:'handoff',html:plain,viewport:vp},{id:'stamped',html:stamped,viewport:vp}]}});
  assert.equal(frozen.status,'awaiting-mapping');assert(!existsSync(projectDir));
  const open=await call('studio_open_project',{projectDir,port:0,design:{draft:frozen.draft,mapping:{pages:{
    handoff:{...JSON.parse(pack),names:{details:'交接状态面板',before:'待交接文案',next:'改为篮投按钮',done:'登记完成按钮'}},
  }}}});
  try{
    assert.equal(open.designProjection.route,'html-native-design');
    assert.equal(open.designProjection.pages.length,2);
    const ctx=await call('studio_inspect',{url:open.url,view:'context'});
    const output=join(dir,'panel.rp');
    await call('studio_export',{url:open.url,baseRevision:ctx.appliedRevision,format:'rp',outRpPath:output});
    const rp=readRp(readFileSync(output),{includeLayout:true,full:true,includeUsage:true});
    assert.equal(readFileSync(output+'.source/authored-html/handoff.html.txt','utf8'),plain);
    const p=rp.pages[0].widgets.find(w=>w.name==='交接状态面板');
    assert.equal(p.type,'DynamicPanel');
    assert(rp.containedWidgets.some(w=>w.name==='待交接文案'));
    assert(rp.containedWidgets.some(w=>w.name==='篮投文案'));
    const v=await call('verify_prototype',{rp:output,engine:'studio-html',page:'handoff',noCache:true,
      steps:[text('before','现在交给领工人。'),click('next'),text('after','请放入蓝色篮子。'),click('done'),text('confirmation','已盖章')]});
    assert.equal(v.passed,5);assert.equal(v.verification.behaviorVerified,true);
  } finally {await call('studio_open_project',{action:'close',url:open.url,projectDir});}
});

test('queued MCP generation uses the same native bridge, not a different default', {skip:!available()&&'Chrome/Chromium not available'}, async t=>{
  const {dir,call}=await session(t,'queued');
  const output=join(dir,'queued.rp'), source=join(dir,'source.html');
  writeFileSync(source,'<!doctype html><meta charset="utf-8"><title>Queued design</title><h1 id="title">Queued design</h1>');
  const wait=async(draftDesign)=>{
    const queued=await call('generate_prototype',{design:draftDesign,output,async:true,verifyMode:'fast'});
    let status;
    for(let i=0;i<150;i++){
      status=await call('jobs',{action:'get',id:queued.id});
      if (['completed','failed','cancelled'].includes(status.status))break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.equal(status.status,'completed',JSON.stringify(status));
    return status.result;
  };
  const frozen=await wait({source});
  assert.equal(frozen.status,'awaiting-mapping');assert(!existsSync(output));
  const outcome=await wait({draft:frozen.draft,mapping:{}});
  assert.equal(outcome.route,'html-native-design');
  assert.equal(digest(output),outcome.sha256);
});

test('frozen HTML row checkboxes are real independent native inputs after explicit repeater binding', {
  skip:!available()&&'Chrome/Chromium not available',
}, async t=>{
  const {dir,call}=await session(t,'row-checks');
  const makeHtml=(differing=false)=>`<!doctype html><meta charset="utf-8"><title>Seal Packing Queue</title>
    <style>body{margin:0;font:16px Arial;color:#14251c;background:white}
    #rack{position:absolute;left:30px;top:40px;width:470px;height:210px}
    .ticket{position:absolute;left:12px;width:400px;height:52px;background:#edf5ef}
    label,.name,input{position:absolute;top:12px}.name{left:188px;width:155px;height:32px}
    label{left:43px;width:70px;height:28px}input{left:14px;margin:0;width:20px;height:20px}
    #above,#below{position:absolute;left:12px;width:140px;height:22px}</style>
    <div id="rack"><div id="above" style="top:0;background:#a9c1ad"></div>
    <div id="first" class="ticket" style="top:32px"><input id="sealed-a" type="checkbox"><label for="sealed-a">Sealed</label><span id="crate-a" class="name">Crate A</span></div>
    <div id="second" class="ticket" style="top:92px"><input id="sealed-b" type="checkbox" ${differing?'checked':''}><label for="sealed-b">Sealed</label><span id="crate-b" class="name">Crate B</span></div>
    <div id="below" style="top:156px;background:#27443a"></div></div>`;
  const output=join(dir,'seals.rp');
  const source={viewport:{width:640,height:420},requiredNative:[{type:'repeater',target:'orders'}]};
  const nativeMapping={native:{datasets:{packing:{rows:[{id:'a',title:'Crate A'},{id:'b',title:'Crate B'}]}}},pages:{page_1:{
    names:{rack:'Packing group',above:'Header strip',below:'Footer strip','sealed-a':'Sealed checkbox'},
    repeaters:{rack:{id:'orders',name:'Packing repeater',reason:'The user acts on separate orders',dataset:'packing',key:'id',
      rows:['first','second'],fields:{'crate-a':'title'}}},
  }}};
  const draft=await call('generate_prototype',{output,design:{...source,html:makeHtml()}});
  const final=await call('generate_prototype',{output,noCache:true,includeImage:false,design:{draft:draft.draft,mapping:nativeMapping}});
  assert.equal(final.status,'completed');
  const native=readRp(readFileSync(output),{includeLayout:true,includeUsage:true}), widgets=native.pages[0].widgets;
  assert.deepEqual([native.counts.danglingRefs,native.counts.problems],[0,0]);
  const ids=Object.fromEntries(widgets.map(w=>[w.name,w.id]));
  assert.equal(widgets.find(w=>w.name==='Sealed checkbox').className,'Axure:DiagramObject:Checkbox');
  const repeater=widgets.find(w=>w.name==='Packing repeater');
  assert.equal(repeater.className,'Axure:DiagramObject:Repeater');
  assert(native.containedWidgets.some(w=>w.name==='Sealed checkbox' && w.type==='Checkbox'
    && w.container?.some(layer=>String(layer).startsWith(repeater.name))));
  const group=widgets.find(w=>w.name==='Packing group').nativeLayout;
  assert.deepEqual(group.childIds.filter(id=>['Header strip','Packing repeater','Footer strip'].some(name=>ids[name]===id)),
    [ids['Header strip'],ids['Packing repeater'],ids['Footer strip']]);
  assert(!widgets.some(w=>w.name.startsWith('__native-slot-')));

  const badOutput=join(dir,'inconsistent.rp');
  const different=await call('generate_prototype',{output:badOutput,design:{...source,html:makeHtml(true)}});
  const refused=await call('generate_prototype',{output:badOutput,design:{draft:different.draft,mapping:nativeMapping}},{fail:true});
  assert.equal(refused.diagnostics[0].code,'E_DESIGN_REPEATER_BINDING');
  assert(!existsSync(badOutput));
  if(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'){
    const check=(rowIndex,checked)=>({action:'expect',target:'Sealed checkbox',rowIndex,expect:{checked}});
    const played=await call('verify_prototype',{rp:output,engine:'official',page:'Seal Packing Queue',noCache:true,steps:[
      check(0,false),check(1,false),{action:'click',target:'Sealed checkbox',rowIndex:0,expect:{checked:true,hitTarget:true}},
      check(1,false),{action:'click',target:'Sealed checkbox',rowIndex:0,expect:{checked:false}},
    ]});
    assert.equal(played.verification.officialHtmlExported,true);
    assert.equal(played.passed,5);
    assert.equal(played.verification.behaviorVerified,true);
  }
});


test('typed HTML row bindings keep real form classes, initial values and row-specific events after freeze', {
  skip:!available()&&'Chrome/Chromium not available',
}, async t=>{
  const {dir,call}=await session(t,'typed-row-fields');
  const rows=[{id:'a',title:'Lot Fern',tag:'A-15',note:'Fern in bag',ready:false,lane:'East'},
    {id:'b',title:'Lot Reed',tag:'B-22',note:'Reed in tray',ready:true,lane:'West'}];
  const html=(bad=false)=>`<!doctype html><meta charset="utf-8"><title>Seed Dispatch</title>
  <style>body{margin:0;background:#f7faf6;color:#213c2a;font:15px Arial}
  #shelf{position:absolute;left:30px;top:58px;width:672px;height:274px;background:#f0f5ed}
  .seedRow{position:absolute;left:12px;width:648px;height:72px;background:white}
  .seedRow span,.seedRow input,.seedRow textarea,.seedRow select{position:absolute;box-sizing:border-box;margin:0}
  .heading{left:9px;top:13px;width:113px;height:28px}
  .ready{left:124px;top:14px;width:19px;height:19px}
  .barcode{left:155px;top:9px;width:100px;height:34px}
  .notes{left:269px;top:9px;width:150px;height:43px}
  .lanes{left:430px;top:9px;width:84px;height:34px}
  .ranks{left:525px;top:9px;width:105px;height:53px}
  #swap,#restore{position:absolute;top:12px;left:30px;width:112px;height:34px}
  #restore{left:156px}</style>
  <button id="swap">Reverse</button><button id="restore">Restore</button>
  <div id="shelf">${rows.map(({id,title,tag,note,ready,lane},i)=>`
    <div id="row-${id}" class="seedRow" style="top:${40+i*86}px">
      <span class="heading" id="lot-${id}">${title}</span>
      <input class="ready" id="ready-${id}" type="checkbox" ${ready?'checked':''}>
      <input class="barcode" id="code-${id}" value="${tag}">
      <textarea class="notes" id="memo-${id}">${note}</textarea>
      <select class="lanes" id="lane-${id}"><option ${lane==='East'?'selected':''}>East</option>
        <option ${lane==='West'?'selected':''} ${bad&&i===1?'value="western"':''}>West</option></select>
      <select class="ranks" id="rank-${id}" multiple size="3"><option selected>First</option><option>Second</option><option selected>Third</option></select>
    </div>`).join('')}</div>`;
  const viewport={width:760,height:465};
  const output=join(dir,'seed-dispatch.rp');
  const requiredNative=[{type:'repeater',target:'dispatch'},{type:'checkbox',target:'ready-a'},
    {type:'textarea',target:'memo-a'},{type:'listbox',target:'rank-a'}];
  const draft=await call('generate_prototype',{output,design:{html:html(),viewport,requiredNative}});
  const mapping={native:{datasets:{seeds:{rows}}},pages:{page_1:{
    repeaters:{shelf:{id:'dispatch',name:'Seed lots repeater',reason:'Review each physical seed lot independently',
      dataset:'seeds',key:'id',rows:['row-a','row-b'],fields:{
        'lot-a':'title','code-a':{column:'tag',property:'value'},'memo-a':{column:'note',property:'value'},
        'ready-a':{column:'ready',property:'checked'},'lane-a':{column:'lane',property:'selected'},
      },
    }},
    on:{'ready-a':{click:[{type:'set-text',target:'lot-a',text:'Checked locally'}]}},
    click:{swap:[{type:'data-sort',target:'dispatch',column:'id',direction:'descending'}],
      restore:[{type:'data-clear-sort',target:'dispatch'}]},
  }}};
  const result=await call('generate_prototype',{output,noCache:true,includeImage:false,design:{draft:draft.draft,mapping}});
  assert.equal(result.status,'completed');
  assert.equal(result.designProjection.draftSha256,draft.draft.sha256);
  const rowObjects=result.editorHandoff.nativeSlots.filter(w=>w.owner==='dispatch');
  assert.deepEqual(rowObjects.map(w=>w.type).sort(),['Checkbox','ComboBox','ListBox','TextArea','TextBox']);
  const at=(id,index)=>'page_1/dispatch/item/'+id+'['+index+']';
  const ck=(i,checked)=>({action:'expect',target:at('ready-a',i),expect:{checked}});
  const list=(i,selectedOptions)=>({action:'expect',target:at('rank-a',i),expect:{selectedOptions}});
  const steps=[ck(0,false),ck(1,true),text(at('lot-a',0),'Lot Fern'),text(at('code-a',1),'B-22'),
    text(at('memo-a',0),'Fern in bag'),text(at('memo-a',1),'Reed in tray'),text(at('lane-a',0),'East'),text(at('lane-a',1),'West'),
    list(1,['First','Third']),{action:'click',target:at('ready-a',0),expect:{checked:true,hitTarget:true}},
    text(at('lot-a',0),'Checked locally'),text(at('lot-a',1),'Lot Reed'),
    click('swap'),text(at('lot-a',0),'Lot Reed'),ck(0,true),ck(1,false),text(at('lane-a',0),'West'),
    click('restore'),text(at('lot-a',0),'Lot Fern'),text(at('memo-a',1),'Reed in tray')];
  for(const engine of ['studio-html',...(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'?['official']:[])]){
    const verify=await call('verify_prototype',{rp:output,engine,page:'Seed Dispatch',viewport,compact:false,noCache:true,timeoutMs:1800,steps},{label:'typed-'+engine});
    assert.equal(verify.verification.behaviorVerified,true,JSON.stringify(verify.steps?.filter(x=>x.status!=='passed')));
    assert.equal(verify.passed,steps.length);
  }
  const rejected=join(dir,'lost-select-values.rp');
  const badDraft=await call('generate_prototype',{output:rejected,design:{html:html(true),viewport,requiredNative}});
  const bad=await call('generate_prototype',{output:rejected,design:{draft:badDraft.draft,mapping}},{fail:true});
  assert.equal(bad.diagnostics[0].code,'E_DESIGN_REPEATER_BINDING');
  assert.match(bad.diagnostics[0].message,/cannot preserve the authored input type, options/);
  assert(!existsSync(rejected));
});

test('frozen text, editable curves and a full paged dataset survive strict RP/1 regeneration', {skip:!available()&&'Chrome/Chromium not available'}, async t=>{
  const {dir,call}=await session(t,'paged');
  const output=join(dir,'paged.rp');
  // This text paints outside its 1 px wrapper. A skipped element must not
  // silently disappear from both the frozen draft and the projection.
  const duplicate='<p id="mapped">不得漏掉</p><div id="unmapped" style="width:1px;white-space:nowrap">不得漏掉</div>';
  const lost=await call('generate_prototype',{output,design:{html:duplicate,viewport:desktop}},{fail:true});
  assert.equal(lost.diagnostics[0].code,'E_DESIGN_TEXT_LOSS');
  const html=readFileSync(repairSource,'utf8')
    .replace('待补区','<span><span>待补区</span></span>')
    .replace('全部 · 3 件','每页 3 件')
    .replace('</main>','<button id="last" style="top:464px;left:506px;width:78px;height:36px">末页</button></main>');
  const frozen=await call('generate_prototype',{output,design:{html,viewport:desktop,requiredNative:repair.requiredNative}});
  const first=JSON.parse(readFileSync(frozen.draft.path)).pages[0];
  const copy='材料到齐才能领件。\n缺材料的放回待补区。';
  assert.equal(first.measured.find(n=>n.id==='side-body').text,copy);
  assert.equal(first.textRuns.filter(r=>r.nodeId==='side-body').map(r=>r.text).join(''),copy.replace('\n',''));
  assert.equal(first.textRuns.find(r=>r.anchor==='status').rects[0].x,758);
  const paged=structuredClone(mapping);
  const config=paged.pages.page_1;
  delete config.on;
  config.click={last:[{type:'data-page',target:{ref:'repair-data'},page:'last'}]};
  const records=paged.native.datasets.tickets.rows;
  for(let n=4;n<=300;n++){
    const row=rows[(n-1)%3];
    records.push({...row,id:'p'+n,title:row.title+' · '+n});
  }
  const build=fail=>call('generate_prototype',{output,design:{draft:frozen.draft,mapping:paged},includeImage:false,strictAudit:true},{fail});
  const reject=async()=>{
    const r=await build(true);
    assert.equal(r.diagnostics[0].code,'E_DESIGN_REPEATER_BINDING');
    assert(!existsSync(output));
  };
  await reject();
  config.repeaters.repairs.pageSize=2;
  await reject();
  config.repeaters.repairs.pageSize=3;
  const last=records[299];
  records[299]={...last,id:'p1'};
  await reject();
  records[299]={...last};
  delete records[299].material;
  await reject();
  records[299]=last;
  const built=await build(false);
  const rep=built.designProjection.pages[0].nativeSlots.find(s=>s.id==='repair-data');
  assert.deepEqual([rep.rowCount,rep.visibleRowCount,rep.pageSize],[300,3,3]);
  const projectDir=join(dir,'work');
  const {url}=await call('studio_open_project',{projectDir,sourcePath:built.source,port:0});
  const outRp1Path=join(dir,'paged.rp1');
  try{
    const {appliedRevision}=await call('studio_inspect',{url,view:'context'});
    const exported=await call('studio_export',{url,baseRevision:appliedRevision,format:'rp1',outRp1Path});
    assert.equal(exported.roundtripContract,'bidirectional-strict-clean',JSON.stringify(exported.roundtrip));
    assert.deepEqual(exported.roundtrip.vectors,{expected:3,preserved:3});
    assert.match(exported.rp1Text,/label #status .*align=left/);
    assert.match(exported.rp1Text,/label #session .*align=right .*letterSpacing=2/);
  }finally{await call('studio_open_project',{action:'close',url,projectDir});}
  const rebuilt=join(dir,'rebuilt.rp');
  await call('generate_prototype',{source:outRp1Path,output:rebuilt,strictAudit:true,includeImage:false});
  const inspect=path=>{
    const {widgets}=readRp(readFileSync(path),{full:true,includeLayout:true,includeVectors:true}).pages[0];
    assert(widgets.some(w=>w.text===copy));
    const data=widgets.find(w=>w.type==='Repeater').raw.Data.body;
    const columns=new Map(data.columns.map(c=>[c.body['variable-id'],c.body.name]));
    assert.deepEqual(data.rows.map(r=>Object.fromEntries(r.body.elements.map(({body})=>
      [columns.get(body['column-id']),body.value]))),records);
    const curves=widgets.filter(w=>w.shape===300);
    assert.deepEqual(curves.map(w=>w.controlPoints[0].length),[8,4,4]);
    assert.equal(curves[1].name,'可编辑主针脚');
    return curves.map(({name,x,y,w,h,controlPoints})=>({name,x,y,w,h,controlPoints}));
  };
  assert.deepEqual(inspect(rebuilt),inspect(output));
  const steps=[txt(0,rows[0].title),click('last'),txt(0,records[297].title),txt(2,last.title)];
  for(const engine of ['studio-html',...(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'?['official']:[])]){
    const r=await call('verify_prototype',{rp:output,engine,noCache:true,viewport:{width:1080,height:756},steps});
    assert.equal(r.passed,steps.length);
  }
});

test('campus links keep one clickable Group each and eligible monochrome icons survive native and RP/1 roundtrips', {skip:!available()&&'Chrome/Chromium not available'}, async t=>{
  const {dir,call}=await session(t,'campus-icons');
  const output=join(dir,'icons.rp');
  const html=`<meta charset=utf-8><style>body{margin:0;font:16px Arial;color:#243953;background:#e7f0ee}#card,#nav{display:flex;width:340px;height:96px;align-items:center;justify-content:space-around;margin:20px;background:#fff} #nav{background:transparent}svg{width:24px;height:24px}#status{margin:20px;width:260px;height:36px}</style>
<a id="card"><svg id="arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M15 5L8 12L15 19"/></svg><span id="title">校园摄影展</span><span id="time">周五 18:30</span></a>
<div role="link" id="nav"><svg viewBox="0 0 24 24" fill="none" stroke="#334455" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><circle cx="10" cy="10" r="6"/><line x1="15" y1="15" x2="21" y2="21"/></svg><span id="tab">搜索活动</span></div>
<div id="status">等待选择</div>
<svg id="badge" viewBox="0 0 24 24"><path d="M2 2H20V21H2Z" fill="#a32871"/></svg>
<svg id="art" viewBox="0 0 24 24"><defs><linearGradient id="g"><stop stop-color="#a28"/><stop offset="1" stop-color="#f0a"/></linearGradient></defs><circle cx="12" cy="12" r="10" fill="url(#g)"/></svg>
<svg id="multi" viewBox="0 0 24 24"><path d="M1 1H10V20H1Z" fill="red"/><path d="M12 1H23V20H12Z" fill="blue"/></svg>
<svg id="fx" viewBox="0 0 24 24"><path d="M4 4H20V20H4Z" filter="blur(1px)" fill="green"/></svg>`;
  const {draft,pages}=await call('generate_prototype',{output,design:{html,viewport:{width:390,height:844}}});
  const candidates=pages[0].vectorCandidates;
  assert.equal(candidates.length,3);
  assert(candidates.includes('arrow')&&candidates.includes('badge'));
  const contract=await call('studio_describe',{topic:'html-design',draft});
  assert.match(contract.capabilities.actions,/Group/);assert.match(contract.capabilities.vectors,/autoVectors/);
  assert.match(contract.capabilities.master,/Master/);assert.match(contract.capabilities.folder,/folder/);
  assert.match(contract.capabilities['dynamic-panel'],/DynamicPanel/);
  const mapping={autoVectors:true,pages:{page_1:{folder:['学生端','发现'],names:{card:'活动卡片',nav:'搜索入口',status:'当前状态'},
    click:{card:[{type:'set-text',target:'status',text:'已查看'}]},
    on:{nav:{click:[{type:'set-text',target:'status',text:'搜索中'}]}}}}};
  const built=await call('generate_prototype',{output,design:{draft,mapping},includeImage:false,nativeHandoff:'strict'});
  assert.equal(built.editorHandoff.status,'passed');
  assert.equal(built.editorHandoff.events,2);
  const paths=built.designProjection.pages[0].projected;
  assert.equal(paths.length,4);assert(paths.every(p=>p.automatic));
  assert.deepEqual(new Set(paths.map(p=>p.island)),new Set(candidates));
  const page=readRp(readFileSync(output),{includeVectors:true,includeLayout:true}).pages[0];
  assert.equal(page.nativePageStyle.alignment,'center');assert.deepEqual(page.folder,['学生端','发现']);assert.equal(page.nativePageStyle.viewerDimensions.h,0);
  assert.equal(page.widgets.filter(w=>w.type==='ImageBox').length,3);
  assert.equal(page.widgets.filter(w=>w.shape===300&&w.controlPoints.length).length,4);
  const owners=page.widgets.filter(w=>w.interactions?.length);
  assert.deepEqual(owners.map(w=>w.name),['活动卡片','搜索入口']);
  for (const w of owners){
    assert.equal(w.type,'Layer');assert(w.nativeLayout.childIds.length>=3);
    assert.equal(w.interactions.length,1);assert.equal(w.interactions[0].cases[0].description,'');
  }
  const projectDir=join(dir,'roundtrip');
  const {url}=await call('studio_open_project',{projectDir,sourcePath:built.source,port:0});
  try{
    const {appliedRevision}=await call('studio_inspect',{url,view:'context'});
    const exported=await call('studio_export',{url,baseRevision:appliedRevision,format:'rp1',outRp1Path:join(dir,'icons.rp1')});
    assert.deepEqual(exported.roundtrip.vectors,{expected:4,preserved:4});
    assert.match(exported.rp1Text,/folder=.*学生端.*发现/);
  }finally{await call('studio_open_project',{action:'close',url,projectDir});}
  const steps=[click('card'),text('status','已查看'),click('nav'),text('status','搜索中')];
  for(const engine of ['studio-html',...(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'?['official']:[])]){
    const r=await call('verify_prototype',{rp:output,engine,noCache:true,steps});
    assert.equal(r.passed,steps.length);
  }
  const other=join(dir,'manual.rp');
  const m={autoVectors:true,pages:{page_1:{alignment:'left',autoVectors:false,vectors:['arrow'],nativeViewer:{w:390,h:844}}}};
  const explicit=await call('generate_prototype',{output:other,design:{draft,mapping:m},includeImage:false});
  assert.equal(explicit.designProjection.pages[0].projected.length,1);
  const manual=readRp(readFileSync(other),{includeLayout:true}).pages[0];
  assert.equal(manual.nativePageStyle.alignment,'left');assert.equal(manual.nativePageStyle.viewerMode,'device');assert.equal(manual.widgets.filter(w=>w.type==='ImageBox').length,5);
});

test('automatic SVG budget reserves required paths and falls back per whole icon', {skip:!available()&&'Chrome/Chromium not available'}, async t=>{
  const {dir,call}=await session(t,'vector-budget');
  const output=join(dir,'budget.rp');
  const points=Array.from({length:1000},(_,i)=>[3+i%17,4+i%13].join(' ')).join('L');
  const icon=id=>`<svg width="24" height="24" viewBox="0 0 24 24" id="${id}"><path d="M${points}Z" fill="black"/></svg>`;
  const html='<body>'+['a1','a2','a3','a4','required'].map(icon).join('')+'</body>';
  const {draft}=await call('generate_prototype',{output,design:{html,viewport:{width:390,height:844}}});
  const mapping={pages:{page_1:{autoVectors:true,vectors:['required']}}};
  const result=await call('generate_prototype',{output,design:{draft,mapping},includeImage:false});
  const paths=result.designProjection.pages[0].projected;
  assert.equal(paths.reduce((sum,p)=>sum+p.points,0),4000);
  assert.deepEqual(paths.map(p=>p.island),['required','a1','a2','a3']);
  assert.equal(readRp(readFileSync(output)).pages[0].widgets.filter(w=>w.type==='ImageBox').length,1);
});

test('raster SVG fallback preserves browser CSS paint and safe local definitions', {skip:!available()&&'Chrome/Chromium not available'}, async t=>{
  const {dir,call}=await session(t,'svg-raster-paint');
  const output=join(dir,'paint.rp');
  const html=`<style>
  body {--accent:#FF0000;color:#0000FF;margin:0}
  svg {display:block}
  .left {fill:var(--accent)} .right {fill:currentColor}
  .stop1 {stop-color:#FF0000} .stop2 {stop-color:#0000FF}
  .stroke {fill:none;stroke:#00FF00;stroke-width:4px;stroke-opacity:0.5}
  </style>
  <svg id="split" opacity="0.5" width="80" height="40" viewBox="0 0 80 40">
    <rect class="left" width="40" height="40"/><rect class="right" x="40" width="40" height="40"/>
  </svg>
  <svg id="gradient" width="80" height="40" viewBox="0 0 80 40">
    <defs><linearGradient id="gradient-def"><stop class="stop1" offset="0"/><stop class="stop2" offset="1"/></linearGradient>
      <clipPath id="clip-local"><rect width="80" height="20"/></clipPath></defs>
    <rect width="80" height="40" fill="url(#gradient-def)" clip-path="url(#clip-local)"/>
  </svg>
  <svg id="stroke" width="80" height="40" viewBox="0 0 80 40"><path class="stroke" d="M5 20H75"/></svg>
  <svg id="used" width="80" height="40" viewBox="0 0 80 40"><defs><rect id="stamp" width="40" height="40"/></defs>
   <use href="#stamp" fill="#FF0000"/><use href="#stamp" x="40" fill="#0000FF"/></svg>
  <svg id="styled_use" width="80" height="40" viewBox="0 0 80 40">
    <style>#css-stamp{fill:#00FF00}</style><defs><rect id="css-stamp" width="40" height="40"/></defs>
    <use href="#css-stamp" fill="#FF0000"/><use href="#css-stamp" x="40" fill="#0000FF"/>
  </svg>`;
  const {draft}=await call('generate_prototype',{output,design:{html,viewport:{width:390,height:320}}});
  const result=await call('generate_prototype',{output,design:{draft,mapping:{pages:{page_1:{autoVectors:true}}}},includeImage:false});
  assert.equal(result.status,'completed',JSON.stringify(result).slice(0,1200));
  const spec=JSON.parse(readFileSync(result.source));
  function find(node,id){return node.id===id?node:(node.children??[]).map(c=>find(c,id)).find(Boolean);}
  function image(id){const n=find(spec.pages[0].root,id);assert.equal(n.type,'image',id);return decodePng(readFileSync(join(dirname(result.source),n.src)));}
  function at(im,x,y){const start=(y*im.width+x)*4;return [...im.pixels.slice(start,start+4)];}
  const split=image('split');assert.equal(find(spec.pages[0].root,'split').opacity,0.5);assert.deepEqual(at(split,10,10),[255,0,0,255]);assert.deepEqual(at(split,65,10),[0,0,255,255]);
  const gradient=image('gradient');
  assert(at(gradient,3,10)[0]>235&&at(gradient,3,10)[2]<20);
  assert(at(gradient,76,10)[2]>235&&at(gradient,76,10)[0]<20);
  assert.equal(at(gradient,40,30)[3],0);
  const line=image('stroke'),rgba=at(line,40,20);assert(rgba[1]>245&&rgba[0]<10&&rgba[2]<10&&Math.abs(rgba[3]-128)<=1,JSON.stringify(rgba));
  const used=image('used');assert.deepEqual(at(used,10,10),[255,0,0,255]);assert.deepEqual(at(used,65,10),[0,0,255,255]);
  const styled=image('styled_use');assert.deepEqual(at(styled,10,10),[0,255,0,255]);assert.deepEqual(at(styled,65,10),[0,255,0,255]);
});

test('optional SVG path collisions with generated HTML IDs fall back per complete icon', {skip:!available()&&'Chrome/Chromium not available'}, async t=>{
  const {dir,call}=await session(t,'auto-vector-generated-id');
  const output=join(dir,'icons.rp');
  const html='<style>body{margin:0;font:16px Arial;background:#EEE}#card{position:absolute;left:20px;top:20px;width:320px;height:80px;display:block}#card svg{position:absolute;left:5px;top:20px;width:24px;height:24px}#card span{position:absolute;right:5px;top:20px;width:60px;height:26px}#status{position:absolute;left:20px;top:120px;width:120px;height:30px}#ok{position:absolute;left:20px;top:170px;width:24px;height:24px}</style>'+
    '<a id="card"><svg id="icon" viewBox="0 0 24 24"><path id="html_label_2" d="M2 2H20V20H2Z"/></svg><span>文字</span></a>'+
    '<div id="status">结果</div><svg id="ok" viewBox="0 0 24 24"><path id="realpath" d="M2 2H20V20H2Z"/></svg>';
  const frozen=await call('generate_prototype',{output,design:{html,viewport:{width:390,height:844}}});
  assert.equal(frozen.status,'awaiting-mapping');
  assert(frozen.pages[0].measured.some(n=>n.id==='html_label_2'&&n.text==='文字'));
  assert.deepEqual(frozen.pages[0].vectorCandidates,['ok']);
  const mapping={autoVectors:true,pages:{page_1:{click:{card:[{type:'set-text',target:'status',text:'成功'}]}}}};
  const built=await call('generate_prototype',{output,design:{draft:frozen.draft,mapping},includeImage:false,nativeHandoff:'strict'});
  assert.equal(built.status,'completed');assert.equal(built.editorHandoff.status,'passed');
  assert.deepEqual(built.designProjection.pages[0].projected,[{id:'realpath',island:'ok',points:4,automatic:true}]);
  const page=readRp(readFileSync(output),{includeVectors:true,includeLayout:true}).pages[0];
  assert.equal(page.widgets.filter(w=>w.type==='ImageBox').length,1);
  assert.equal(page.widgets.filter(w=>w.shape===300&&w.controlPoints.length).length,1);
  assert(page.widgets.some(w=>w.text==='文字'));
  const required=await call('generate_prototype',{output:join(dir,'required.rp'),design:{draft:frozen.draft,mapping:{pages:{page_1:{vectors:['icon']}}}},includeImage:false},{fail:true});
  assert.equal(required.status,'failed');assert.equal(required.code,'E_DESIGN_VECTOR');assert.match(required.message,/html_label_2/);
});
