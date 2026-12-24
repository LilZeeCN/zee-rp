import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,mkdirSync,readdirSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generateCreativeDesign} from '../studio/creative-delivery.mjs';
import {authoringTools,verifyOfficialPreview} from '../scripts/authoring-workflow.mjs';
import {readRp} from '../scripts/rp-read.mjs';
const html=`<meta charset="utf-8"><title>仓位复核</title><style>*{box-sizing:border-box}body{margin:0;font:16px Arial}#shelf{position:absolute;left:20px;top:100px;width:350px;height:140px}.row{position:absolute;left:0;width:320px;height:50px;background:#eee}.row input{position:absolute;left:20px;top:8px;width:16px;height:16px;margin:0}.row select{position:absolute;left:160px;top:5px;width:110px;height:35px}.row span{position:absolute;left:70px;top:5px;width:80px;height:35px}#stock,#check,#lock,#unlock,#message{position:absolute;top:20px;height:35px}#stock{left:10px;width:100px}#check{left:122px;width:72px}#lock{left:198px;width:72px}#unlock{left:274px;width:72px}#message{top:63px;left:20px;width:270px;background:white} </style>
<input id="stock" placeholder="库存"><button id="check">读取</button><button id="lock">锁定</button><button id="unlock">解锁</button><div id="message"> </div><div id="shelf"><div class="row" id="ra" style="top:0"><input id="ca" type="checkbox" checked><span id="qa">35</span><select id="sa"><option selected>入库</option><option>待验</option></select></div><div class="row" id="rb" style="top:66px"><input type="checkbox" id="cb"><span id="qb">0</span><select id="sb"><option>入库</option><option selected>待验</option></select></div></div>`;
test('native HTML handoff composes measured rows, blank message, real numeric errors, widget actions and safe overwrite',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'zee-stock-holdout-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const output=join(dir,'holdout.rp'); const gen=opts=>generateCreativeDesign({cwd:dir,output,...opts});
 const frozen=await gen({design:{html,viewport:{width:640,height:360},requiredNative:[{type:'repeater',target:'inventory'},{type:'checkbox',target:'ca'},{type:'input',target:'stock'}]}});
 assert.equal(frozen.status,'awaiting-mapping',JSON.stringify(frozen).slice(0,300));
 const mapping={native:{datasets:{bins:[{id:'a',qty:35,done:true,stage:'入库'},{id:'b',qty:0,done:false,stage:'待验'}]},variables:{visits:{type:'number',value:0}}},pages:{page_1:{
 repeaters:{shelf:{id:'inventory',name:'实物库存',reason:'逐条核对库存',dataset:'bins',key:'id',rows:['ra','rb'],fields:{qa:'qty',ca:{column:'done',property:'checked'},sa:{column:'stage',property:'selected'}}}},
 initial:{check:{disabled:true}},
 on:{inventory:{itemload:{cases:[{label:'计入本次仓位复核',actions:[{type:'set-variable',variable:'visits',value:'=$visits+1'}]}]}}},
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
 const steps=[...rowSteps,{action:'expect',target:'check',expect:{enabled:false}},{action:'click',target:'lock'},{action:'expect',target:'stock',expect:{enabled:false}},{action:'click',target:'unlock'},{action:'expect',target:'check',expect:{enabled:true}},{action:'expect',target:'stock',expect:{enabled:true,focused:true}}];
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