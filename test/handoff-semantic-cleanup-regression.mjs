import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generateCreativeDesign} from '../studio/creative-delivery.mjs';
import {callCommandTool,generatePrototype} from '../scripts/mcp-tools.mjs';
import {exportStudioDocumentToRp} from '../studio/export-rp.mjs';
import {StudioDocumentStore} from '../studio/commands.mjs';
import {verifyOfficialPreview} from '../scripts/authoring-workflow.mjs';
import {readRp} from '../scripts/rp-read.mjs';
import {readRecords,replaceRecord,encodeRecord} from '../scripts/rp-records.mjs';
import {parsePayload,encodePayload,field} from '../scripts/parse-payload.mjs';
import {syncNativeRpToStudio} from '../studio/sync-native.mjs';
import {bindNativeSymbols,isVirtualNativeSymbol,readNativeWidgetMap} from '../scripts/native-widget-identity.mjs';

const read=rp=>readRp(readFileSync(rp),{full:true,includeLayout:true});
const symbols=rp=>JSON.parse(readFileSync(rp+'.baseline.json','utf8')).sourceMap;
const allWidgets=rp=>[...rp.pages.flatMap(p=>p.widgets.map(w=>({...w,record:p.record}))),...(rp.containedWidgets??[])];
const findNative=(rp,symbol)=>allWidgets(rp).find(w=>symbol.native.some(loc=>loc.id===w.id&&loc.record===w.record));
const bottomOnly=w=>assert.deepEqual([w.nativeLayout.borderLeft,w.nativeLayout.borderTop,w.nativeLayout.borderRight,w.nativeLayout.borderBottom],[false,false,false,true]);

test('full-canvas aliases, split borders and row-template paint lower to actual primitives, with reversible page paint',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-semantic-cleanup-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const output=join(cwd,'reservations.rp');
 const html='<meta charset=utf-8><style>*{box-sizing:border-box}body{margin:0;background:#E6EBF2;font:16px Arial;color:#253341}#outer,#inner{position:absolute;left:0;top:0;width:480px;height:320px;background:#E6EBF2}#header{position:absolute;left:20px;top:22px;width:420px;height:44px;background:#DDE6EF;border-bottom:1px solid #AABAC9}#header input{position:absolute;left:8px;top:10px;width:20px;height:20px}#headcopy{position:absolute;left:43px;top:8px;width:150px;height:30px}#rows{position:absolute;left:20px;top:80px;width:420px;height:100px}.row{position:absolute;left:0;width:420px;height:48px;background:white;border-bottom:1px solid #CAD6E0}.row input{position:absolute;left:8px;top:12px;width:20px;height:20px}.row span{position:absolute;left:43px;top:10px;width:180px;height:28px}#named{position:absolute;left:20px;top:200px;width:160px;height:48px;background:#F0F8F2}#named span{position:absolute;left:4px;top:4px;width:140px;height:32px}</style><div id="outer"><div id="inner"><div id="header"><input type=checkbox id="selectall"><span id="headcopy">借阅登记</span></div><div id="rows"><div class=row id="ra" style="top:0"><input type=checkbox id="ca" checked><span id="ta">期刊A</span></div><div class=row id="rb" style="top:50px"><input type=checkbox id="cb"><span id="tb">期刊B</span></div></div><div id="named" data-rp-name="业务信息"><span id="copy">归档说明</span></div></div></div>';
 const frozen=await generateCreativeDesign({cwd,output,design:{html,viewport:{width:480,height:320}}});assert.equal(frozen.status,'awaiting-mapping',JSON.stringify(frozen));
 const mapping={native:{datasets:{loans:[{id:'a',title:'期刊A',picked:true},{id:'b',title:'期刊B',picked:false}]}},pages:{page_1:{repeaters:{rows:{id:'loans',name:'借阅记录',reason:'每条独立选择与记录',dataset:'loans',key:'id',rows:['ra','rb'],fields:{ta:'title',ca:{column:'picked',property:'checked'}}}}}}};
 const g=await generateCreativeDesign({cwd,output,design:{draft:frozen.draft,mapping}});assert.equal(g.status,'completed',JSON.stringify(g).slice(0,5000));assert.equal(g.editorHandoff.status,'passed');
 const r=read(output),by=id=>symbols(output).find(s=>s.id==='page_1/'+id);
 assert.equal(by('root').display,null);assert.equal(by('root').nativeRole,'page-canvas');assert(by('root').name&&by('root').nativePage.guid);
 for(const id of ['outer','inner']){const s=by(id);assert.equal(s.display,null);assert(s.name&&s.label===id);assert.equal(s.nativeRole,'canvas-paint-alias');assert.equal(s.paintAliasOf,'page_1/root');assert.equal(s.native.length,0);assert(s.nativePage.guid);}
 for(const [id,rect,fill] of [['header',[20,22,420,44],'#DDE6EF'],['loans/item/ra',[0,0,420,48],'#FFFFFF']]){
  const s=by(id),w=findNative(r,s);assert.equal(s.nativeRole,'layout-box');assert.equal(s.native.length,1);assert.equal(s.display,'');assert.equal(w.type,'VectorShape');assert.equal(w.name,'');assert.deepEqual([w.x,w.y,w.w,w.h],rect);assert.equal(w.nativeLayout.fill,fill);bottomOnly(w);
 }
 assert.equal(by('named').display,'业务信息');assert.equal(findNative(r,by('named')).type,'Layer');
 const legacy=JSON.parse(readFileSync(output+'.baseline.json','utf8'));
 for(const s of legacy.sourceMap.filter(s=>s.display===null))s.display=s.nativeRole==='page-canvas'?s.name:'';
 const oldBaseline=join(cwd,'old.baseline.json');writeFileSync(oldBaseline,JSON.stringify(legacy));
 const loaded=readNativeWidgetMap(output,oldBaseline).symbols;
 for(const id of ['root','outer','inner']){const s=loaded.find(s=>s.id==='page_1/'+id);assert.equal(s.display,null);assert(!s.officialId);assert.equal(s.native.length,0);assert.equal(s.name,by(id).name);}
 const real=loaded.find(s=>s.id==='page_1/header');assert.equal(real.display,'');assert(real.officialId);
 const [missing]=bindNativeSymbols([real],[]);assert.equal(missing.display,'');assert(missing.nativeBindingMissing);assert(!isVirtualNativeSymbol(missing));assert(!Object.hasOwn(missing,'officialId'));
 assert.equal(missing.unboundNative[0].guid,real.native[0].guid);assert(!Object.hasOwn(missing.unboundNative[0],'officialId'));
 const restored=bindNativeSymbols([missing],readNativeWidgetMap(output).widgets)[0];assert.equal(restored.officialId,real.officialId);assert(!restored.nativeBindingMissing);assert(!restored.unboundNative);
 const inspect=args=>callCommandTool('rp_inspect',{path:output,...args});
 for(const id of ['page_1/root','page_1/outer','page_1/inner']){
   assert.equal(inspect({view:'locate',query:id}).structuredContent.total,0);
   for(const target of [{logicalId:id},{query:id},{name:id}]){
     const response=inspect({view:'widget',target});assert(response.isError,JSON.stringify(response));assert(!/Cannot read properties|null.*length/.test(JSON.stringify(response)));assert.match(JSON.stringify(response),/匹配 0 个元件|没有匹配元件/);
   }
   assert.equal(inspect({view:'interactions',widget:id}).structuredContent.total,0);
 }
 const resolved=inspect({view:'widget',target:{logicalId:'page_1/selectall'}});assert(!resolved.isError,JSON.stringify(resolved));assert.equal(resolved.structuredContent.type,'Checkbox');

 assert.equal(JSON.parse(readFileSync(oldBaseline,'utf8')).sourceMap.find(s=>s.id==='page_1/root').display,by('root').name);
 assert.equal(findNative(r,by('selectall')).type,'Checkbox');
 assert.equal(findNative(r,by('loans/item/ca')).type,'Checkbox');assert.equal(findNative(r,by('loans/item/ta')).type,'VectorShape');
 assert(!r.containedWidgets.some(w=>w.type==='Layer'),'native Repeater owns the row; no extra row group');
 const at=(id,i)=>'page_1/loans/item/'+id+'['+i+']',source=join(output+'.source','source.json');
 const steps=[{action:'expect',target:'headcopy',expect:{text:'借阅登记'}},{action:'expect',target:'selectall',expect:{checked:false,hitTarget:true}},{action:'expect',target:at('ta',0),expect:{text:'期刊A'}},{action:'expect',target:at('ta',1),expect:{text:'期刊B'}},{action:'expect',target:at('ca',0),expect:{checked:true,hitTarget:true}},{action:'expect',target:at('ca',1),expect:{checked:false,hitTarget:true}}];
 for(const engine of ['studio-html',...(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'?['official']:[])]){
  const proof=await verifyOfficialPreview({cwd,rp:output,source,engine,steps,noCache:true,fast:true,proofDirectory:false});assert.equal(proof.status,'completed',JSON.stringify(proof).slice(-5000));assert.equal(proof.passed,steps.length);
 }
 // Native page recoloring must update the aliased source fills too, or
 // their old rectangles would reappear when exported again from Studio.
 const buf=readFileSync(output),record=readRecords(buf).find(x=>x.index===r.pages[0].record),graph=parsePayload(record),pageObject=[...graph.objects.values()].find(o=>o.className==='Axure:Page');
 const pageStyle=graph.objects.get(field(pageObject.body,'page-style').value),fill=field(field(pageStyle.body,'PropList').items.find(it=>(field(it,'DOAName').value&0x3fffffff)===7),'Value');
 field(fill,'fill-color').value=0xffced8e5;const edited=join(cwd,'native-edit.rp');writeFileSync(edited,replaceRecord(buf,record,encodeRecord(record,record.strings,encodePayload(graph.roots))));
 const store=new StudioDocumentStore(JSON.parse(readFileSync(join(output+'.source','studio-document.json'),'utf8')));
 const args={store,rpPath:edited,baselinePath:oldBaseline,projectDir:cwd};
 const preview=await syncNativeRpToStudio({...args,mode:'preview'});assert(preview.ok);assert.deepEqual(preview.commands.filter(c=>c.properties?.fill==='#CED8E5').map(c=>c.nodeId).sort(),['page_1/inner','page_1/outer','page_1/root']);
 const divergent=new StudioDocumentStore(structuredClone(store.doc));
 assert(divergent.applyTransaction({commands:[{type:'addNode',pageId:'page_1',index:0,node:{type:'box',id:'inserted',x:0,y:0,w:40,h:40,fill:'#123456'}}]}).ok);
 const unsafe=await syncNativeRpToStudio({...args,store:divergent,mode:'preview'});
 assert(unsafe.unsupportedNativeChanges.some(c=>c.field==='fill'&&c.scopedId==='page_1/root'));
 assert(!unsafe.commands.some(c=>c.properties?.fill==='#CED8E5'),'do not partially recolor a concurrent layout whose alias proof has changed');
 const applied=await syncNativeRpToStudio({...args,mode:'apply',previewHash:preview.previewHash,idempotencyKey:'recolor-page-aliases'});assert(applied.ok,JSON.stringify(applied).slice(0,4000));
 const dir=output+'.source';const again=await exportStudioDocumentToRp(store.doc,{projectDir:dir,outRpPath:join(cwd,'edited.rp')});assert(again.ok&&again.threeZerosPassed,JSON.stringify(again).slice(-3500));
 const p=read(again.outRpPath).pages[0];assert.equal(p.nativePageStyle.background,'#CED8E5');assert(symbols(again.outRpPath).filter(s=>s.nativeRole==='canvas-paint-alias').length===2);
});

test('later same-color cover and unpainted row bounds remain real; aliases never delete semantic ownership',t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-semantic-negative-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const rp=join(cwd,'negative.rp'),source=join(cwd,'source.json'),box=(id,p)=>({type:'box',id,layout:'stack',...p});
 const page={id:'home',name:'展览',canvasRoot:true,anonymousStatic:true,canvas:{w:480,h:300},root:box('root',{w:480,h:300,fill:'#E6EBF2',children:[
  box('prior',{x:20,y:20,w:40,h:40,fill:'#4C67A0'}),
  box('cover',{x:0,y:0,w:480,h:300,fill:'#E6EBF2',children:[{id:'caption',type:'label',x:18,y:18,w:100,h:24,text:'上层'}]}),
  {type:'repeater',id:'list',name:'展品',x:15,y:70,w:400,h:110,dataset:'items',key:'id',rowHeight:50,template:box('row',{w:400,h:50,children:[{id:'title',type:'label',x:25,y:7,w:100,h:24,text:{item:'name'}}]})},
  box('named',{name:'业务分组',x:20,y:202,w:160,h:44,children:[{id:'legend',type:'label',x:8,y:6,w:120,h:30,text:'已展出'}]})
 ]})};
 writeFileSync(source,JSON.stringify({language:'rp/1',target:9,datasets:{items:[{id:'a',name:'A'},{id:'b',name:'B'}]},pages:[page]}));
 const result=generatePrototype({cwd,source,output:rp,compact:false});assert.equal(result.status,'completed',JSON.stringify(result).slice(0,3500));
 const r=read(rp),by=id=>symbols(rp).find(s=>s.id==='home/'+id);
 const cover=findNative(r,by('cover'));assert.equal(cover.type,'VectorShape');assert.equal(cover.nativeLayout.fill,'#E6EBF2');assert.notEqual(by('cover').nativeRole,'canvas-paint-alias');
 assert.equal(findNative(r,by('list/item/row')).type,'Layer','transparent template extent must be retained');
 assert.equal(by('named').display,'业务分组');assert.equal(findNative(r,by('named')).type,'Layer');
});
