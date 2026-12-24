import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generateCreativeDesign} from '../studio/creative-delivery.mjs';
import {verifyOfficialPreview} from '../scripts/authoring-workflow.mjs';

test('frozen CSS state paint and explicit author state mapping survive Studio and native handoff',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'state-style-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const output=join(cwd,'styles.rp');
 const html='<style>body{margin:0}button{position:absolute;width:100px;height:40px;background:#125634;color:white;border:1px solid #123456;}button:disabled{background:#aaaaaa;color:#111111;}button:hover{background:#234567}button:focus{border-color:#ff7700;} #enable{left:120px} #note{position:absolute;top:72px;left:12px;font-size:16px;color:#222222} #field{position:absolute;top:120px;left:12px;width:120px;height:32px;background:#eeeeee;color:#222222;border:1px solid #aaaaaa} #field:focus{background:#ffcc00}</style><button id="action" disabled>Submit</button><button id="enable">Enable</button><span id="note">Out of stock</span><input id="field" placeholder="Enter">';
 const frozen=await generateCreativeDesign({cwd,output,design:{html,viewport:{width:320,height:320}}});assert.equal(frozen.status,'awaiting-mapping',JSON.stringify(frozen));
 const mapping={pages:{page_1:{click:{enable:[{type:'enable',target:'action'},{type:'set-selected',target:'note',selected:true},{type:'focus',target:'field'}]},styles:{action:{hover:{fill:'#456789'}},note:{selected:{color:'#FF0000'}}}}}};
 const out=await generateCreativeDesign({cwd,output,design:{draft:frozen.draft,mapping}});assert.equal(out.status,'completed',JSON.stringify(out).slice(0,3000));
 const source=output+'.source/source.json',sourceDoc=JSON.parse(readFileSync(source,'utf8'));const action=sourceDoc.pages[0].root.children.find(n=>n.id==='action');
 assert.equal(action.fill.toUpperCase(),'#125634');assert.equal(action.styles.disabled.fill.toUpperCase(),'#AAAAAA');assert.equal(action.styles.hover.fill,'#456789');assert.equal(action.styles.focused.stroke.toUpperCase(),'#FF7700');
 const steps=[{action:'expect',target:'action',expect:{enabled:false,fill:'#AAAAAA',color:'#111111'}},{action:'expect',target:'note',expect:{color:'#222222'}},{action:'click',target:'enable'},{action:'expect',target:'action',expect:{enabled:true,fill:'#125634',color:'#FFFFFF'}},{action:'expect',target:'note',expect:{color:'#FF0000'}},{action:'expect',target:'field',expect:{focused:true,fill:'#FFCC00'}},{action:'click',target:'action'},{action:'expect',target:'action',expect:{fill:'#456789'}}];
 for(const engine of ['studio-html',...(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'?['official']:[])]){
  const r=await verifyOfficialPreview({rp:output,source,cwd,engine,steps,noCache:true,fast:true,proofDirectory:false});assert.equal(r.status,'completed',JSON.stringify(r).slice(-5000));assert.equal(r.passed,steps.length);
 }
 const bad=await generateCreativeDesign({cwd,output:join(cwd,'bad.rp'),design:{draft:frozen.draft,mapping:{pages:{page_1:{styles:{note:{selected:{width:42}}}}}}}});assert.equal(bad.code,'E_DESIGN_STATE_STYLE');
});

test('explicit selected paint binds to a promoted row template rather than a page-global copy',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'row-state-style-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const output=join(cwd,'row.rp');
 const html='<style>body{margin:0}#list{position:absolute;left:12px;top:12px;width:240px;height:110px}.row{position:absolute;left:0;width:240px;height:50px;display:block}.row span{position:absolute;left:10px;top:10px;font:16px Arial;color:#222222}</style><div id="list"><div class="row" id="ra" style="top:0"><span id="stockA">0</span></div><div class="row" id="rb" style="top:60px"><span id="stockB">5</span></div></div>';
 const frozen=await generateCreativeDesign({cwd,output,design:{html,viewport:{width:320,height:320}}});assert.equal(frozen.status,'awaiting-mapping',JSON.stringify(frozen));
 const out=await generateCreativeDesign({cwd,output,design:{draft:frozen.draft,mapping:{native:{datasets:{inventory:[{id:'a',stock:0},{id:'b',stock:5}]}},pages:{page_1:{repeaters:{list:{id:'inventory',name:'Stock',reason:'Inspect inventory',dataset:'inventory',key:'id',rows:['ra','rb'],fields:{stockA:'stock'}}},styles:{stockA:{selected:{color:'#FF0000'}}},on:{inventory:{itemload:{cases:[{label:'Zero stock',when:'=item.stock === 0',actions:[{type:'set-selected',target:'stockA',selected:true}]},{label:'Available',else:true,actions:[{type:'set-selected',target:'stockA',selected:false}]}]}}}}}}}});
 assert.equal(out.status,'completed',JSON.stringify(out).slice(0,3000));const source=output+'.source/source.json';
 const steps=[{action:'expect',target:'page_1/inventory/item/stockA[0]',expect:{text:'0',color:'#FF0000'}},{action:'expect',target:'page_1/inventory/item/stockA[1]',expect:{text:'5',color:'#222222'}}];
 for(const engine of ['studio-html',...(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'?['official']:[])]){
  const r=await verifyOfficialPreview({rp:output,source,cwd,engine,steps,noCache:true,fast:true,proofDirectory:false});assert.equal(r.status,'completed',JSON.stringify(r).slice(-5000));assert.equal(r.passed,steps.length);
 }
});

test('itemload settles page-level controls before painting regardless of repeater draw order',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'row-page-state-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const output=join(cwd,'rows.rp');
 const html='<style>body{margin:0} #go{position:absolute;left:12px;top:10px;width:100px;height:34px;background:#CC0000;color:#FFFFFF;border:0} #go:disabled{background:#AAAAAA;color:#222222} #status{position:absolute;left:120px;top:15px;width:130px;height:25px;font:16px Arial} #only{position:absolute;left:12px;top:185px;width:90px;height:35px} #restore{position:absolute;left:110px;top:185px;width:90px;height:35px} #list{position:absolute;left:12px;top:60px;width:240px;height:110px}.row{position:absolute;left:0;width:240px;height:50px}.row input{position:absolute;left:10px;top:10px;width:16px;height:16px}</style><button id="go" disabled>Continue</button><span id="status">Waiting</span><div id="list"><div class="row" id="ra" style="top:0"><input type="checkbox" id="checkA"></div><div class="row" id="rb" style="top:60px"><input type="checkbox" id="checkB"></div></div><button id="only">Selected</button><button id="restore">Restore</button>';
 const frozen=await generateCreativeDesign({cwd,output,design:{html,viewport:{width:320,height:320}}});assert.equal(frozen.status,'awaiting-mapping',JSON.stringify(frozen));
 const mapping={native:{variables:{loads:{type:'number',value:0}},datasets:{items:[{id:'a',selected:false},{id:'b',selected:false}]}},pages:{page_1:{repeaters:{list:{id:'items',name:'Items',reason:'Track selected records',dataset:'items',key:'id',rows:['ra','rb'],fields:{checkA:{column:'selected',property:'checked'}}}},on:{items:{itemload:[{type:'set-variable',variable:'loads',value:'=$loads + 1'},{cases:[{label:'Enable selected item',when:'=item.selected === true',actions:[{type:'enable',target:'go'},{type:'set-text',target:'status',text:'Available'}]}]}]},checkA:{click:[{type:'disable',target:'go'},{type:'set-text',target:'status',text:'Waiting'},{type:'data-update',target:{ref:'items'},where:'=item.id === caller.id',set:{selected:true}}]}},click:{go:[{type:'set-text',target:'status',text:'Accepted'}],only:[{type:'data-filter',target:{ref:'items'},name:'selected',where:'=item.selected'}],restore:[{type:'data-clear-filter',target:{ref:'items'},name:'selected'}]}}}};
 const out=await generateCreativeDesign({cwd,output,design:{draft:frozen.draft,mapping}});assert.equal(out.status,'completed',JSON.stringify(out).slice(0,3000));const source=output+'.source/source.json';
 const count=equals=>({action:'expect',expect:{variable:'loads',equals}});
 const steps=[count(2),{action:'expect',target:'go',expect:{enabled:false,fill:'#AAAAAA'}},{action:'click',target:'page_1/items/item/checkA[0]'},{action:'expect',target:'go',expect:{enabled:true,fill:'#CC0000'}},{action:'expect',target:'status',expect:{text:'Available'}},{action:'click',target:'go'},{action:'expect',target:'status',expect:{text:'Accepted'}},count(4),{action:'click',target:'only'},count(5),{action:'click',target:'restore'},count(7)];
 for(const engine of ['studio-html',...(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'?['official']:[])]){
  const r=await verifyOfficialPreview({rp:output,source,cwd,engine,steps,noCache:true,fast:true,proofDirectory:false});assert.equal(r.status,'completed',JSON.stringify(r).slice(-5000));assert.equal(r.passed,steps.length);
 }
});
