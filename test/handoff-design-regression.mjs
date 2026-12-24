import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,mkdirSync,readdirSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generateCreativeDesign} from '../studio/creative-delivery.mjs';
import {authoringTools,verifyOfficialPreview} from '../scripts/authoring-workflow.mjs';
import {generatePrototype} from '../scripts/mcp-tools.mjs';
import {readRp} from '../scripts/rp-read.mjs';
const html=`<meta charset="utf-8"><title>仓位复核</title><style>*{box-sizing:border-box}body{margin:0;font:16px Arial}#shelf{position:absolute;left:20px;top:100px;width:350px;height:140px}.row{position:absolute;left:0;width:320px;height:50px;background:#eee}.row input{position:absolute;left:20px;top:8px;width:16px;height:16px;margin:0}.row select{position:absolute;left:160px;top:5px;width:110px;height:35px}.row span{position:absolute;left:70px;top:5px;width:80px;height:35px}#stock,#check,#lock,#unlock,#message{position:absolute;top:20px;height:35px}#stock{left:10px;width:100px}#check{left:122px;width:72px}#lock{left:198px;width:72px}#unlock{left:274px;width:72px}#message{top:63px;left:20px;width:270px;background:white} </style>
<input id="stock" placeholder="库存"><button id="check">读取</button><button id="lock">锁定</button><button id="unlock">解锁</button><div id="message"> </div><div id="shelf"><div class="row" id="ra" style="top:0"><input id="ca" type="checkbox" checked><span id="qa">35</span><select id="sa"><option selected>入库</option><option>待验</option></select></div><div class="row" id="rb" style="top:66px"><input type="checkbox" id="cb"><span id="qb">0</span><select id="sb"><option>入库</option><option selected>待验</option></select></div></div>`;
test('native HTML handoff composes measured rows, blank message, real numeric errors, widget actions and safe overwrite',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'zee-stock-holdout-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const output=join(dir,'holdout.rp'); const gen=opts=>generateCreativeDesign({cwd:dir,output,...opts});
 const frozen=await gen({design:{html,viewport:{width:640,height:360},requiredNative:[{type:'repeater',target:'inventory'},{type:'checkbox',target:'ca'},{type:'input',target:'stock'}]}});
 assert.equal(frozen.status,'awaiting-mapping',JSON.stringify(frozen).slice(0,300));
 const mapping={native:{datasets:{bins:[{id:'a',qty:35,done:true,stage:'入库'},{id:'b',qty:0,done:false,stage:'待验'}]},variables:{visits:{type:'number',value:0},rowKey:{type:'text',value:''}}},pages:{page_1:{
 repeaters:{shelf:{id:'inventory',name:'实物库存',reason:'逐条核对库存',dataset:'bins',key:'id',rows:['ra','rb'],fields:{qa:'qty',ca:{column:'done',property:'checked'},sa:{column:'stage',property:'selected'}}}},
 initial:{check:{disabled:true}},
 on:{ca:{click:{cases:[{label:'选中本行',when:'=@ca.checked === true',actions:[{type:'set-variable',variable:'rowKey',value:'=item.id'},{type:'data-update',target:'inventory',where:'=item.id === $rowKey',set:{done:true}}]},{label:'取消本行',else:true,actions:[{type:'set-variable',variable:'rowKey',value:'=item.id'},{type:'data-update',target:'inventory',where:'=item.id === $rowKey',set:{done:false}}]}]}},inventory:{itemload:{cases:[{label:'计入本次仓位复核',actions:[{type:'set-variable',variable:'visits',value:'=$visits+1'}]}]}}},
 click:{lock:[{type:'disable',target:'stock'}],unlock:[{type:'enable',target:'check'},{type:'enable',target:'stock'},{type:'focus',target:'stock'}],check:[{type:'set-text',target:'message',text:'=text(number(trim(@stock)))'}]}
 }}};
 const design={draft:frozen.draft,mapping};const run=await gen({design});assert.equal(run.status,'completed',JSON.stringify(run).slice(0,2400));
 assert.equal(run.editorHandoff.status,'passed');const before=readFileSync(output);
 const r=readRp(before,{full:true,includeUsage:true});const pages=r.pages[0],rep=pages.widgets.find(n=>n.name==='实物库存');
 const load=rep.interactions.find(e=>e.event==='OnItemLoad');
 assert.deepEqual(load.cases.map(c=>c.description),['计入本次仓位复核'],'automatic hydration should share the authored unconditional case');
 assert.deepEqual(load.cases[0].actions.map(a=>a.type),['set-text','set-check','set-option','set-variable']);
 assert.equal(rep.raw.Data.body.rows.length,2);assert(!rep.raw.Data.circular);assert(!pages.interactions?.length,'single-page UI needs no state restoration OnLoad');
 const opts={rp:output,cwd:dir,engine:'official',page:'仓位复核',noCache:true,fast:true,proofDirectory:false,source:JSON.parse(readFileSync(run.baseline)).sourcePath};
 const at=(id,i)=>'page_1/inventory/item/'+id+'['+i+']';
 const rowSteps=[{action:'expect',target:at('qa',0),expect:{text:'35'}},{action:'expect',target:at('qa',1),expect:{text:'0'}},{action:'expect',target:at('ca',0),expect:{checked:true}},{action:'expect',target:at('ca',1),expect:{checked:false}},{action:'expect',target:at('sa',0),expect:{text:'入库'}},{action:'expect',target:at('sa',1),expect:{text:'待验'}},{action:'expect',expect:{variable:'visits',equals:2}}];
 const steps=[...rowSteps,{action:'click',target:at('ca',1)},{action:'expect',target:at('ca',1),expect:{checked:true}},{action:'expect',target:at('ca',0),expect:{checked:true}},{action:'click',target:at('ca',0)},{action:'expect',target:at('ca',0),expect:{checked:false}},{action:'expect',target:at('ca',1),expect:{checked:true}},{action:'expect',target:'check',expect:{enabled:false}},{action:'click',target:'lock'},{action:'expect',target:'stock',expect:{enabled:false}},{action:'click',target:'unlock'},{action:'expect',target:'check',expect:{enabled:true}},{action:'expect',target:'stock',expect:{enabled:true,focused:true}}];
 for(const [str,result] of [['abc','NaN'],['0','0'],[' 35 ','35'],['-1','-1'],['1.5','1.5']])steps.push({action:'fill',target:'stock',value:str},{action:'click',target:'check'},{action:'expect',target:'message',expect:{text:result}});
 for(const engine of ['studio-html',...(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'?['official']:[])]){
   const played=await verifyOfficialPreview({...opts,engine,steps});assert.equal(played.status,'completed',JSON.stringify(played).slice(-4200));assert.equal(played.passed,steps.length);
 }
 // Named unconditional prefixes merge; each later conditional group retains its name and order.
 // A leading predicate must not absorb mandatory hydration.
 for(const conditionalFirst of [false,true]){
   const mixed=structuredClone(mapping), actions=mixed.pages.page_1.on.inventory.itemload;
   mixed.native.variables.selectedRows={type:'number',value:0};
   const conditional={cases:[{label:'核对选中商品',when:'=item.done === true',actions:[{type:'set-variable',variable:'selectedRows',value:'=$selectedRows+1'},{type:'set-selected',target:'qa',selected:true}]},{label:'核对未选商品',else:true,actions:[{type:'set-selected',target:'qa',selected:false}]}]};
   mixed.pages.page_1.on.inventory.itemload=conditionalFirst?[conditional,actions]:[actions,conditional];
   const outputMixed=join(dir,conditionalFirst?'conditional.rp':'mixed.rp');
   const result=await generateCreativeDesign({cwd:dir,output:outputMixed,design:{draft:frozen.draft,mapping:mixed}});
   assert.equal(result.status,'completed',JSON.stringify(result).slice(-3000));
   const event=readRp(readFileSync(outputMixed),{full:true}).pages[0].widgets.find(w=>w.name==='实物库存').interactions.find(e=>e.event==='OnItemLoad');
   const named=event.cases.map(c=>c.description);
   if(conditionalFirst){assert.deepEqual(named.slice(-3),['核对选中商品','核对未选商品','计入本次仓位复核']);assert(named.length>3);}
   else assert.deepEqual(named,['计入本次仓位复核','核对选中商品','核对未选商品']);
   for(const c of event.cases.filter(c=>c.description==='计入本次仓位复核')) {
     assert.equal(c.hasCondition,false,'unconditional initialization needs no redundant native If true beside real conditions');
     assert.equal(c.isNewIfGroup,true);
   }
   const prefix=event.cases.slice(0,named.indexOf('核对选中商品')).flatMap(c=>c.actions);
   assert.equal(prefix.filter(a=>a.type==='set-check').length,1);
   assert.equal(prefix.filter(a=>a.type==='set-option').length,1);
   const mixSteps=[...rowSteps,{action:'expect',expect:{variable:'selectedRows',equals:1}}];
   for(const engine of ['studio-html',...(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'?['official']:[])]){
     const played=await verifyOfficialPreview({...opts,rp:outputMixed,source:JSON.parse(readFileSync(result.baseline)).sourcePath,engine,steps:mixSteps});
     assert.equal(played.status,'completed',JSON.stringify(played).slice(-4200));assert.equal(played.passed,mixSteps.length);
   }
 }
 const inbox=join(dir,'unmodified');mkdirSync(inbox);const only=join(inbox,'original.rp');copyFileSync(output,only);
 if(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'){
   const verify=authoringTools({}).find(tool=>tool.name==='verify_prototype');
   const checked=await verify.handler({cwd:inbox,rp:'original.rp',engine:'official',fast:true,steps:[]});assert.equal(checked.status,'completed',JSON.stringify(checked).slice(-1200));
   assert.deepEqual(readdirSync(inbox),['original.rp']);assert.deepEqual(readFileSync(only),before);
 }
 const failed=await generateCreativeDesign({cwd:dir,output,design,overwrite:true,verify:true},{preview:()=>({status:'failed'})});
 assert.equal(failed.status,'failed');assert.deepEqual(readFileSync(output),before);
 writeFileSync(join(output+'.source','my-notes.txt'),'保留我的编辑');
 const rerun=await gen({design,overwrite:true});assert.equal(rerun.status,'completed',JSON.stringify(rerun).slice(0,350));
 assert.equal(readFileSync(join(rerun.previousBundle,'holdout.rp.source','my-notes.txt'),'utf8'),'保留我的编辑');
 writeFileSync(output,Buffer.concat([readFileSync(output),Buffer.from('modified')]));
 assert.equal((await gen({design,overwrite:true})).code,'E_DESIGN_REPLACE');
});

test("native row selection retains its visual state across sort, filter and page rebuilds",async t=>{
const dir=mkdtempSync(join(tmpdir(),'zee-checkable-views-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
const s=JSON.parse(readFileSync(new URL('./fixtures/rp-row-forms.json',import.meta.url)));
s.variables={rowKey:{type:'text',value:''}};s.datasets.records.rows.push({id:'Row 3',note:'Third',ready:false,category:'Hot'});
const root=s.pages[0].root, rep=root.children[1];rep.pageSize=1;
const cb=rep.template.children.find(n=>n.id==='ck');
cb.on={click:{cases:[{label:'Check current row',when:'=@ck.checked === true',actions:[{type:'set-variable',variable:'rowKey',value:'=item.id'},{type:'data-update',target:'rep',where:'=item.id === $rowKey',set:{ready:true}}]},{label:'Clear current row',else:true,actions:[{type:'set-variable',variable:'rowKey',value:'=item.id'},{type:'data-update',target:'rep',where:'=item.id === $rowKey',set:{ready:false}}]}]}};
const btn=(id,x,text,onClick)=>({type:'button',id,x,y:430,w:150,h:38,text,onClick});
root.children.push({id:'page_ck',name:'Page check',type:'checkbox',x:1050,y:430,w:22,h:22,text:'',checked:false},btn('next',20,'Next',[{type:'data-page',target:'rep',page:'next'}]),btn('prev',180,'Previous',[{type:'data-page',target:'rep',page:'previous'}]),btn('sort',340,'Descending',[{type:'data-sort',target:'rep',column:'id',direction:'descending'}]),btn('filter',500,'Filter ready',[{type:'data-filter',target:'rep',name:'done',where:'=item.ready'}]),btn('restore',660,'Restore',[{type:'data-clear-filter',target:'rep',name:'done'},{type:'data-clear-sort',target:'rep'}]));
const source=join(dir,'selection-views.json');writeFileSync(source,JSON.stringify(s));const rp=join(dir,'selection-views.rp');const built=generatePrototype({source,output:rp,cwd:dir,compact:false});assert.equal(built.status,'completed',JSON.stringify(built.diagnostics??built).slice(0,3000));
const a=id=>'sheet/rep/item/'+id+'[0]';const ck=checked=>({action:'expect',target:a('ck'),expect:{checked}});const lbl=text=>({action:'expect',target:a('rowID'),expect:{text}});const click=target=>({action:'click',target});
const steps=[{action:'expect',target:'page_ck',expect:{checked:false,hitTarget:true}},{action:'click',target:'page_ck'},{action:'expect',target:'page_ck',expect:{checked:true} },lbl('Row 1'),ck(true),click('next'),lbl('Row 2'),ck(false),click(a('ck')),ck(true),click('prev'),lbl('Row 1'),ck(true),click('sort'),lbl('Row 3'),ck(false),click('next'),lbl('Row 2'),ck(true),click('filter'),lbl('Row 2'),ck(true),click(a('ck')),lbl('Row 1'),ck(true),click('restore'),lbl('Row 1'),ck(true),click('next'),lbl('Row 2'),ck(false)];
for(const engine of ['studio-html',...(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'?['official']:[])]){const r=await verifyOfficialPreview({source,rp,cwd:dir,engine,page:'Rows',fast:true,noCache:true,proofDirectory:false,timeoutMs:2000,viewport:{width:1280,height:600},steps});assert.equal(r.status,'completed',JSON.stringify((r.steps??[]).filter(s=>s.status!=='passed')));assert.equal(r.passed,steps.length);if(engine==='official'){
   const pageCheck=r.steps[0].observedWidget;
   const rowCheck=r.steps[4].observedWidget;
   assert.equal(pageCheck.hitProbe,'glyph-center');
   assert.deepEqual(pageCheck.nativeGeometry,{width:22,height:22});
   assert.deepEqual(pageCheck.renderedGlyph,{width:12,height:12});
   assert.deepEqual(rowCheck.nativeGeometry,{width:103,height:31});
   assert.deepEqual(rowCheck.renderedGlyph,{width:12,height:12});
   assert.equal(rowCheck.hitProbe,'glyph-center');
   assert(rowCheck.domHeight>0&&rowCheck.domWidth>0);
   assert.notEqual(rowCheck.domHeight,rowCheck.nativeGeometry.height,'the native authored height must not overwrite the measured official DOM height');
   assert(r.steps.some(step=>step.observedWidget?.checkedVisual===true), 'official visual check must be independently observed');
 }}
});


test("mixed native condition groups execute direct unconditional cases once, without a case chooser",async t=>{
const cwd=mkdtempSync(join(tmpdir(),'zee-case-groups-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
const source=join(cwd,'cases.json'),rp=join(cwd,'cases.rp');
const trace=letter=>[{type:'set-variable',variable:'trace',value:'=concat($trace, "'+letter+'")'}];
const unconditional=(letter)=>({label:'Always '+letter,actions:trace(letter)});
const conditional=(letter,when)=>({label:'When '+letter,when,actions:trace(letter)});
const fallback=(letter)=>({label:'Otherwise '+letter,else:true,actions:trace(letter)});
const cases=label=>[{label:'Reset '+label,actions:[{type:'set-variable',variable:'trace',value:''}]}];
const group=(...cases)=>({cases});
const defs={
 front:[group(...cases('front')),group(unconditional('A')),group(conditional('B','=$gate === true'),conditional('C','=$gate === false'),fallback('D'))],
 middle:[group(...cases('middle')),group(conditional('A','=$gate === true')),group(unconditional('B')),group(conditional('C','=$gate === false'))],
 after:[group(conditional('A','=$gate === false')),group(unconditional('B'))],
 only:[group(...cases('only')),group(unconditional('A')),group(unconditional('B')),group(unconditional('C'))],
 independent:[group(...cases('independent')),group(conditional('A','=$gate === true'),fallback('X')),group(conditional('B','=$gate === true'),fallback('Y'))],
};
const nodes=Object.entries(defs).map(([id,items],i)=>({id,name:'Case '+id,type:'button',x:20+i*120,y:20,w:112,h:40,text:id,on:{click:items}}));
nodes.push({id:'gate',name:'Toggle gate',type:'button',x:20,y:80,w:150,h:40,text:'Toggle gate',onClick:[{type:'set-variable',variable:'gate',value:'=!$gate'}]},{id:'clear',name:'Clear trace',type:'button',x:200,y:80,w:150,h:40,text:'Clear trace',onClick:[{type:'set-variable',variable:'trace',value:''}]});
const spec={language:'rp/1',target:9,name:'Case groups',domain:'web',theme:'enterprise-light',variables:{trace:{type:'text',value:''},gate:{type:'boolean',value:true}},pages:[{id:'cases',name:'Cases',canvas:[720,200],root:{id:'root',type:'box',layout:'stack',w:720,h:200,fill:'#FFFFFF',children:nodes}}]};
writeFileSync(source,JSON.stringify(spec));const r=generatePrototype({cwd,source,output:rp,compact:false,nativeHandoff:'strict'});assert.equal(r.status,'completed',JSON.stringify(r.diagnostics??r));
const widgets=readRp(readFileSync(rp),{full:true}).pages[0].widgets;
for(const w of widgets.filter(w=>w.name?.startsWith('Case '))){
  const event=w.interactions.find(e=>e.event==='OnClick');
  for(const c of event.cases.filter(c=>c.description.startsWith('Always ')||c.description.startsWith('Reset '))){
    assert.equal(c.hasCondition,w.name==='Case only');
    assert.equal(c.isNewIfGroup,true);
  }
}

const click=target=>({action:'click',target}), expectedTrace=equals=>({action:'expect',expect:{variable:'trace',equals}});
const steps=[click('Case front'),expectedTrace('AB'),click('Case middle'),expectedTrace('AB'),click('Clear trace'),click('Case after'),expectedTrace('B'),click('Case only'),expectedTrace('ABC'),click('Case independent'),expectedTrace('AB'),click('Toggle gate'),click('Case front'),expectedTrace('AC'),click('Case middle'),expectedTrace('BC'),click('Clear trace'),click('Case after'),expectedTrace('AB'),click('Case only'),expectedTrace('ABC'),click('Case independent'),expectedTrace('XY')];
for(const engine of ['studio-html',...(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'?['official']:[])]){const r=await verifyOfficialPreview({cwd,source,rp,engine,page:'Cases',fast:true,noCache:true,proofDirectory:false,viewport:{width:900,height:300},timeoutMs:2000,steps});assert.equal(r.status,'completed',JSON.stringify(r.steps.filter(s=>s.status!=='passed')));assert.equal(r.passed,steps.length);}
});
