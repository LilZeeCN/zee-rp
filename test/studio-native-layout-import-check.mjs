import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {findChromeExecutable} from '../studio/cdp.mjs';
import {readRp} from '../scripts/rp-read.mjs';
import {sha256} from '../studio/document.mjs';
import {resolveDocumentScene} from '../studio/scene-resolver.mjs';

function chromiumReady() {
  try {return spawnSync(findChromeExecutable(),['--version']).status===0;}
  catch {return false;}
}
const PNG=fileURLToPath(new URL('./fixtures/g7-transparent.png',import.meta.url));
const entry=fileURLToPath(new URL('../bin/mcp.mjs',import.meta.url));
const stages = [
  {type:'box',id:'base',x:0,y:0,w:400,h:320,fill:'#F9F3E8'},
  {type:'box',id:'assembly',x:30,y:40,w:310,h:176,layout:'stack',fill:'#00000000',children:[
    {type:'label',id:'stageTitle',x:0,y:0,w:260,h:50,text:'Stage schedule',fontSize:26,color:'#1C2121'},
    {type:'box',id:'track',x:0,y:65,w:264,h:76,layout:'stack',fill:'#00000000',children:[
      {type:'box',id:'prior',x:0,y:0,w:150,h:20,fill:'#28756A'},
      {type:'box',id:'next',x:115,y:32,w:98,h:20,fill:'#14292499'},
      {type:'box',id:'moved',x:150,y:32,w:98,h:20,fill:'#14292499',visible:false},
    ]},
  ]},
  {type:'button',id:'confirm',x:30,y:231,w:180,h:48,text:'Move rehearsal',fill:'#182010',color:'#FFFFFF',
   on:{click:[{type:'hide',target:'next'},{type:'show',target:'moved'},{type:'set-text',target:'stageTitle',text:'No conflict'}]}},
  {type:'image',id:'sticker',x:327,y:17,w:39,h:37,src:PNG},
  {type:'path',id:'unsupported-vector',x:310,y:233,w:52,h:36,fill:'#C34134',
   d:'M 0 0 L 52 0 L 26 36 Z'},
];
test('bare .rp opens with ordered native geometry/images and truthful limits; original bytes remain untouched', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zee-rp-native-import-'));
  const client=new Client({name:'native-layout-receipt',version:'1.0.0'});
  t.after(async()=>{await client.close();rmSync(dir,{recursive:true,force:true});});
  const call=async (name,args,allowError=false)=>{
    const response=await client.callTool({name,arguments:args}, {timeout:90000});
    const value=response.structuredContent ?? JSON.parse(response.content[0].text);
    if (!allowError) assert(!response.isError && value.ok!==false,JSON.stringify(value).slice(0,2700));
    return value;
  };
  await client.connect(new StdioClientTransport({command:process.execPath,args:[entry],cwd:dir,env:{...process.env},stderr:'pipe'}));
  const seedSpecs=join(dir,'seed.json');
  const {writeFileSync}=await import('node:fs');
  writeFileSync(seedSpecs,JSON.stringify({language:'rp/1',target:9,domain:'mobile',name:'Schedule',pages:[
    {id:'home',name:'Schedule',canvas:{w:400,h:320},root:{type:'box',id:'scene',layout:'stack',w:400,h:320,
      fill:'#F9F3E8',children:stages}},
  ]}));
  const seedDir=join(dir,'seed-project');
  const out=await call('studio_open_project',{projectDir:seedDir,sourcePath:seedSpecs,port:0});
  const exported=await call('studio_export',{url:out.url,baseRevision:out.appliedRevision,format:'rp',outRpPath:join(dir,'native.rp')});
  assert.equal(exported.threeZerosPassed,true);
  const rawDir=join(dir,'bare');mkdirSync(rawDir);
  const rp=join(rawDir,'alone.rp');copyFileSync(exported.outRpPath,rp);
  const original=readFileSync(rp), native=readRp(original,{includeLayout:true}).pages[0];
  const initial=await call('studio_open_project',{projectDir:join(dir,'import1'),sourcePath:rp,port:0});
  const second=await call('studio_open_project',{projectDir:join(dir,'import2'),sourcePath:rp,port:0});
  const report=initial.importCompatibility.nativeLayout;
  assert.equal(report.axureVersion,9);
  assert.equal(report.status,'partial');
  assert.equal(report.originalPreserved,true);
  assert(report.issues.some(i=>i.code==='non-rectangular-native-vector'),JSON.stringify(report));
  const doc=JSON.parse(readFileSync(join(dir,'import1','document.json')));
  const secondDoc=JSON.parse(readFileSync(join(dir,'import2','document.json')));
  assert.deepEqual(doc.pages,secondDoc.pages);
  const page=resolveDocumentScene(doc,{projectDir:join(dir,'import1')}).pages[0];
  const pw=(name)=>native.widgets.find(w=>w.name===name);
  const byRaw=(name)=>page.nodes.find(n=>n.id==='rp_'+pw(name)?.guid);
  const specs=Object.fromEntries([['title','txt-stageTitle'],['prior','grp-prior'],['next','grp-next'],['moved','grp-moved'],['button','btn-confirm']].map(([k,n])=>[k,byRaw(n)]));
  assert.deepEqual([page.board.screenW,page.board.screenH],[400,320]);
  for(const n of ['txt-stageTitle','grp-prior','grp-next','grp-moved','btn-confirm']){
    const ow=pw(n),lw=byRaw(n);
    assert.deepEqual([lw.x,lw.y,lw.w,lw.h],[ow.x,ow.y,ow.w,ow.h],n);
  }
  assert.equal(specs.title.fontSize,26);
  assert.equal(specs.title.text,'Stage schedule');
  assert.equal(specs.prior.fill,'#28756A');
  assert.equal(specs.next.fill,'#14292499');
  assert.equal(specs.next.text,'');
  assert.equal(specs.prior.parentId,specs.next.parentId);
  assert.equal(specs.moved.parentId,specs.next.parentId);
  assert(specs.prior.renderOrder < specs.next.renderOrder);
  assert.equal(specs.moved.visible,false);
  const image=Object.entries(doc.assetsManifest).find(([,v])=>v.sha256===sha256(readFileSync(PNG)));
  assert(image?.[1].embeddedInOriginal);
  assert.deepEqual(readFileSync(join(dir,'import1',image[0])),readFileSync(PNG));
  const browser=chromiumReady();
  const replay=await call('studio_scenario',{url:initial.url,hitTest:browser,startPageId:page.id,steps:[
    {action:'click',target:specs.button.id,expect:{visible:{[specs.next.id]:false,[specs.moved.id]:true},
     text:{[specs.title.id]:'No conflict'}}},
  ]});
  assert.equal(replay.assertionCount,3);
  if (!browser) t.diagnostic('Chromium not executable: verified semantic actions, did not verify pointer/visual evidence.');
  else {
    const shot=await call('studio_screenshot',{url:initial.url,revision:initial.appliedRevision});
    assert.deepEqual([shot.width,shot.height],[800,640]);
    assert.equal(replay.executionLayer,'studio-semantic+real-browser-pointer');
  }
  const args={url:initial.url,format:'rp',baseRevision:initial.appliedRevision};
  const limited=await call('studio_export',{...args,outRpPath:join(dir,'partial.rp')});
  assert.equal(limited.threeZerosPassed,true);
  assert.equal(limited.validationPassed,false);
  assert.equal(limited.report.summary.importComplete,false);
  let op=await call('studio_export',{...args,async:true,requestKey:'partial-native'});
  for(let i=0;i<300 && ['running','queued'].includes(op.status);i++){
    await new Promise(resolve=>setTimeout(resolve,100));
    op=await call('studio_operations',{action:'get',id:op.id,url:initial.url});
  }
  assert.equal(op.status,'succeeded',JSON.stringify(op.diagnostic));
  assert.equal(op.resultSummary.validationPassed,false);
  assert.equal(op.resultSummary.importLossCount,report.issueCount);
  const blocked=await call('studio_export',{url:initial.url,format:'rp',outRpPath:rp},true);
  assert.equal(blocked.code,'E_EXPORT_IMPORT_ORIGINAL');
  assert.deepEqual(readFileSync(rp),original);
  for(const [url,projectDir] of [[initial.url,join(dir,'import1')],[second.url,join(dir,'import2')],[out.url,seedDir]])
    await call('studio_open_project',{action:'close',url,projectDir});
});

test('bare native Repeater never invents row clones, filters or navigation', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zee-native-repeater-limit-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {generatePrototype}=await import('../scripts/mcp-tools.mjs');
  const {importToStudioDocument}=await import('../studio/document.mjs');
  const {exportStudioDocumentToRp}=await import('../studio/export-rp.mjs');
  const spec=JSON.parse(readFileSync(new URL('./fixtures/rp-row-forms.json',import.meta.url)));
  spec.datasets.records.rows=Array.from({length:40},(_,i)=>({id:'Record '+i,note:'Note '+i,ready:i%2===0,category:'Any'}));
  const source=join(dir,'rows.json'),output=join(dir,'source.rp');writeFileSync(source,JSON.stringify(spec));
  const built=generatePrototype({cwd:dir,source,output,compact:false});
  assert.equal(built.status,'completed',JSON.stringify(built.diagnostics??built).slice(0,3000));
  const bareDir=join(dir,'bare'),studioDir=join(dir,'studio');mkdirSync(bareDir);mkdirSync(studioDir);
  const rp=join(bareDir,'only.rp');copyFileSync(output,rp);const original=readFileSync(rp);
  const native=readRp(original,{full:true,includeLayout:true}).pages[0].widgets.find(w=>w.type==='Repeater');
  assert(native);assert.equal(native.raw.Data.body.rows.length,40);
  const doc=importToStudioDocument(rp,{projectDir:studioDir});
  const report=doc.sourceMeta.nativeImport;
  assert.equal(report.status,'partial');
  assert(report.proxyWidgets>0);
  assert(report.issues.some(i=>i.code==='native-only-widget'&&i.detail?.includes('Repeater')),JSON.stringify(report));
  const serialized=JSON.stringify(doc.pages);
  assert(!serialized.includes('nativeRepeater')&&!serialized.includes('repeaterRowData')&&!serialized.includes('Record 39'));
  assert.deepEqual(readFileSync(rp),original);
  const result=await exportStudioDocumentToRp(doc,{projectDir:studioDir,outRpPath:join(dir,'limited.rp')});
  assert.equal(result.validationPassed,false);
  assert.equal(result.report.summary.importComplete,false);
  assert.deepEqual(readFileSync(rp),original);
});

test('unresolved native local variable is not silently converted to zero or empty text', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'zee-unresolved-lvar-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {importToStudioDocument}=await import('../studio/document.mjs');
  const {buildStudioRp1Spec,exportStudioDocumentToRp}=await import('../studio/export-rp.mjs');
  const doc=importToStudioDocument({language:'rp/1',target:9,domain:'web',variables:{amount:{type:'number',value:1}},pages:[{
    id:'home',name:'Home',canvas:{w:400,h:320},root:{type:'box',id:'root',layout:'stack',w:400,h:320,children:[
      {id:'save',type:'button',x:20,y:20,w:120,h:40,text:'Save',onClick:[{type:'set-variable',variable:'amount',value:7}]}
    ]}}]},{projectDir:dir});
  const button=doc.pages[0].root.children[0];
  const actions=button.on.click;
  assert(Array.isArray(actions),JSON.stringify(button.on));
  actions[0].value='=LVAR1';
  const spec=buildStudioRp1Spec(doc,{projectDir:dir}).exportSpec;
  assert(JSON.stringify(spec).includes('=LVAR1'),'unresolved native value was silently replaced');
  await assert.rejects(exportStudioDocumentToRp(doc,{projectDir:dir,outRpPath:join(dir,'should-not-exist.rp')}));
});
