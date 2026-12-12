import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { findChromeExecutable } from '../studio/cdp.mjs';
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
    const raw=await client.callTool({name:tool,arguments:args},undefined,{timeout:180000});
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
