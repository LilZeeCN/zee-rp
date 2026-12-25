import assert from 'node:assert/strict';
import {test} from 'node:test';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generateCreativeDesign} from '../studio/creative-delivery.mjs';
import {generatePrototype} from '../scripts/mcp-tools.mjs';
import {importToStudioDocument} from '../studio/document.mjs';
import {exportStudioDocumentToRp} from '../studio/export-rp.mjs';
import {verifyOfficialPreview} from '../scripts/authoring-workflow.mjs';
import {readRp} from '../scripts/rp-read.mjs';
import {readRecords,replaceRecord,encodeRecord} from '../scripts/rp-records.mjs';
import {parsePayload,encodePayload,field} from '../scripts/parse-payload.mjs';
import {syncNativeRpToStudio} from '../studio/sync-native.mjs';
import {writeNativeViewerDimensions} from '../scripts/native-scene.mjs';
const read=rp=>readRp(readFileSync(rp),{full:true,includeLayout:true});
const map=rp=>JSON.parse(readFileSync(rp+'.baseline.json','utf8')).sourceMap;
const widget=(page,refs)=>refs?.native?.length?page.widgets.find(w=>w.id===refs.native[0].id):null;
const steps=[{action:'expect',target:'input',expect:{visible:false}},
 {action:'expect',target:'go',expect:{x:386,y:44,width:94,height:36,hitTarget:true}},
 {action:'click',target:'go'},{action:'expect',target:'input',expect:{visible:true,hitTarget:true}},
 {action:'fill',target:'input',value:'proof'},{action:'expect',target:'input',expect:{text:'proof'}},
 {action:'click',target:'close'},{action:'expect',target:'input',expect:{visible:false}}];
test('measured HTML body is native page paint, static boxes lose only layout layers, and width-only viewer events stay accurate',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-page-canvas-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const output=join(cwd,'canvas.rp');
 const html='<meta charset=utf-8><title>物资登记</title><style>*{box-sizing:border-box}body{margin:0;background:#DCE9F1;font:16px Arial}.flow{position:absolute;left:16px;top:42px;width:300px;height:100px}.paint{position:absolute;left:4px;top:7px;width:220px;height:75px;border:1px solid #48687F;border-radius:5px;background:#F5F8F9}.text{position:absolute;left:12px;top:9px;width:150px;height:32px;font-size:15px;color:#152331}.named{position:absolute;left:20px;top:175px;width:130px;height:50px;background:#C7DDCF}.named span{position:absolute;left:4px;top:4px;width:120px;height:32px}#go{position:absolute;left:386px;top:44px;width:94px;height:36px}#modal{position:absolute;left:260px;top:110px;width:240px;height:110px;background:#FFFFFF;border:1px solid #456}#input{position:absolute;left:12px;top:12px;width:180px;height:32px}#close{position:absolute;left:12px;top:62px;width:100px;height:32px}</style><div id="flow" class="flow"><div id="paint" class="paint"><span id="ink" class="text">登记记录</span></div></div><div id="named" class="named" data-rp-name="保留业务组"><span id="namedText">业务关系</span></div><button id="go">打开</button><div id="modal"><input id="input" placeholder="输入"><button id="close">关闭</button></div>';
 const frozen=await generateCreativeDesign({cwd,output,design:{html,viewport:{width:520,height:360}}});assert.equal(frozen.status,'awaiting-mapping',JSON.stringify(frozen));
 const mapping={pages:{page_1:{initial:{modal:{visible:false}},click:{go:[{type:'show',target:'modal'}],close:[{type:'hide',target:'modal'}]}}}};
 const built=await generateCreativeDesign({cwd,output,design:{draft:frozen.draft,mapping}});assert.equal(built.status,'completed',JSON.stringify(built).slice(0,3500));
 const p=read(output).pages[0],by=id=>map(output).find(s=>s.id==='page_1/'+id);
 assert.equal(p.nativePageStyle.background,'#DCE9F1');assert.deepEqual(p.nativePageStyle.viewerDimensions,{w:520,h:0});assert.deepEqual(by('root').nativePage.layoutCanvas,{w:520,h:360});assert.equal(p.nativePageStyle.alignment,'center');
 assert.equal(by('root').nativeRole,'page-canvas');assert.equal(by('root').native.length,0);assert(!p.widgets.some(w=>/bg-frame-grp-root|^grp-root$|^bg-grp-root$/.test(w.name)));
 assert.equal(by('flow').nativeRole,'layout-box');assert.equal(by('flow').native.length,0);assert.equal(by('flow').display,null);assert(by('flow').name);assert(by('root').nativePage.guid);assert.equal(by('root').display,null);
 assert.equal(by('paint').display,'');assert(by('paint').native[0].guid);assert.equal(by('named').display,'保留业务组');
 const paint=widget(p,by('paint')),ink=widget(p,by('ink')),named=widget(p,by('named')),modal=widget(p,by('modal')),input=widget(p,by('input'));
 assert.equal(paint.type,'VectorShape');assert.equal(paint.nativeLayout.fill,'#F5F8F9');assert.deepEqual([paint.x,paint.y,paint.w,paint.h],[20,49,220,75]);assert.equal(ink.x,33);assert.equal(ink.y,59);
 assert.equal(named.type,'Layer');assert(named.nativeLayout.childIds.includes(widget(p,by('namedText')).id));
 assert.equal(modal.type,'Layer');assert.equal(modal.raw.VisibleFromSettings,false);assert(modal.nativeLayout.childIds.includes(input.id));
 const order=p.diagramObjects;assert(order.indexOf(paint.id)<order.indexOf(ink.id));
 const source=join(output+'.source','source.json');
 for(const engine of ['studio-html',...(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'?['official']:[])]){
  const r=await verifyOfficialPreview({cwd,rp:output,source,engine,steps,noCache:true,fast:true,proofDirectory:false});assert.equal(r.status,'completed',JSON.stringify(r).slice(-6000));assert.equal(r.passed,steps.length);
 }
 // A human can edit page paint independently from a source layout's
 // derived paint primitive. Do not sync its movement to the logical owner.
 const buf=readFileSync(output),record=readRecords(buf).find(r=>r.index===p.record),graph=parsePayload(record);
 const pageObject=[...graph.objects.values()].find(o=>o.className==='Axure:Page');
 const prop=(style,id)=>field(field(style.body,'PropList').items.find(item=>(field(item,'DOAName').value&0x3fffffff)===id),'Value');
 const pageStyle=graph.objects.get(field(pageObject.body,'page-style').value);
 field(prop(pageStyle,7),'fill-color').value=0xffaabbcc;
 const paintObject=graph.objects.get(paint.id),paintStyle=graph.objects.get(field(paintObject.body,'MyStyle').value);
 field(prop(paintStyle,101),'X').value=42;field(prop(paintStyle,7),'fill-color').value=0xffd0e0f0;
 const nativeEdit=join(cwd,'native-edit.rp');
 writeFileSync(nativeEdit,replaceRecord(buf,record,encodeRecord(record,record.strings,encodePayload(graph.roots))));
 const sourceDoc=JSON.parse(readFileSync(join(output+'.source','studio-document.json'),'utf8'));
 const sync=await syncNativeRpToStudio({doc:sourceDoc,rpPath:nativeEdit,baselinePath:output+'.baseline.json',mode:'preview'});
 assert(sync.ok);assert(sync.commands.some(c=>c.nodeId==='page_1/root'&&c.properties?.fill==='#AABBCC'),JSON.stringify(sync.commands));
 assert(sync.commands.some(c=>c.nodeId==='page_1/paint'&&c.properties?.fill==='#D0E0F0'));
 assert(sync.unsupportedNativeChanges.some(c=>c.scopedId==='page_1/paint'&&c.field==='x'));
 assert(!sync.commands.some(c=>c.nodeId==='page_1/paint'&&['moveNode','removeNode','resizeNode'].includes(c.type)));
 assert(!sync.commands.some(c=>c.nodeId==='page_1/ink'),JSON.stringify(sync.commands));

 // A bare RP retains its background and width, estimates height from content,
 // and re-export does not recreate the three discarded canvas objects.
 const bare=join(cwd,'bare.rp'),studioDir=join(cwd,'studio');copyFileSync(output,bare);mkdirSync(studioDir);
 const original=readFileSync(bare),doc=importToStudioDocument(bare,{projectDir:studioDir});
 assert.equal(doc.pages[0].root.fill,'#DCE9F1');assert.equal(doc.pages[0].canvasRoot,true);assert.deepEqual([doc.pages[0].canvas.w,doc.pages[0].canvas.h],[520,225]);
 const leaf=doc.pages[0].root.children.find(n=>n.text==='登记记录');assert(leaf);leaf.text='复核记录';
 const out=await exportStudioDocumentToRp(doc,{projectDir:studioDir,outRpPath:join(cwd,'edited.rp')});
 assert(out.threeZerosPassed);const edited=read(out.outRpPath).pages[0];
 assert.equal(edited.nativePageStyle.background,'#DCE9F1');assert.deepEqual(edited.nativePageStyle.viewerDimensions,{w:520,h:0});assert(edited.widgets.some(w=>w.text==='复核记录'));assert(!edited.widgets.some(w=>/bg-frame-grp-native_root|^grp-native_root$|^bg-grp-native_root$/.test(w.name)));assert.deepEqual(readFileSync(bare),original);
});
test('ordinary RP/1 root, referenced ownership and native dynamic panel scopes are not blindly flattened',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-page-role-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const box=(id,rest)=>({type:'box',id,layout:'stack',...rest});
 const label=(id,text)=>({type:'label',id,x:4,y:4,w:92,h:24,text});
 const state={id:'s',root:box('sroot',{w:120,h:60,fill:'#F2EDE2',children:[label('inner','状态内文')]})};
 const page={id:'home',name:'展台',canvas:{w:480,h:320},root:box('root',{w:480,h:320,fill:'#E9E1D2',children:[
  box('layout',{x:16,y:16,w:140,h:50,children:[label('copy','展台文案')]}),
  box('target',{x:16,y:80,w:140,h:50,fill:'#FFFFFF',visible:false,children:[label('targetTitle','动作目标')]}),
  {type:'dynamic-panel',id:'panel',x:160,y:80,w:120,h:60,visible:false,states:[state]},
  {type:'button',id:'toggle',x:320,y:30,w:100,h:38,text:'打开',onClick:[{type:'show',target:'target'},{type:'show',target:'panel'}]}
 ]})};
 for(const [id,role] of [['legacy',false],['canvas',true]]){
  const rp=join(cwd,id+'.rp'),source=join(cwd,id+'.json');writeFileSync(source,JSON.stringify({language:'rp/1',target:9,pages:[{...page,...(role?{canvasRoot:true}:{})}]}));
  const g=generatePrototype({cwd,rp,source,output:rp,compact:false});assert.equal(g.status,'completed',JSON.stringify(g).slice(0,3000));
  const p=read(rp).pages[0],by=id=>map(rp).find(s=>s.id==='home/'+id);
  assert.deepEqual(p.nativePageStyle.viewerDimensions,{w:480,h:0});
  if(role){assert.equal(p.nativePageStyle.background,'#E9E1D2');assert.equal(by('root').native.length,0);assert.equal(by('layout').native.length,0);}
  else {assert(widget(p,by('root')));assert(widget(p,by('layout')));}
  assert.equal(widget(p,by('target')).type,'Layer');assert.equal(widget(p,by('panel')).type,'DynamicPanel');
  const steps=[{action:'expect',target:'targetTitle',expect:{visible:false}},{action:'expect',target:'panel',expect:{visible:false}},{action:'click',target:'toggle'},{action:'expect',target:'targetTitle',expect:{visible:true}},{action:'expect',target:'panel',expect:{visible:true}}];
  if(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'){const r=await verifyOfficialPreview({cwd,rp,source,engine:'official',steps,noCache:true,fast:true,proofDirectory:false});assert.equal(r.status,'completed',JSON.stringify(r).slice(-5000));}
 }
 const spec={language:'rp/1',target:9,pages:[{...page,canvasRoot:true,root:{...page.root,children:[...page.root.children,{type:'button',id:'hideAll',text:'隐藏界面',x:320,y:100,w:110,h:36,onClick:[{type:'hide',target:'root'}]}]}}]};
 const rp=join(cwd,'keep.rp'),source=join(cwd,'keep.json');writeFileSync(source,JSON.stringify(spec));const g=generatePrototype({cwd,source,output:rp,compact:false});assert.equal(g.status,'completed',JSON.stringify(g).slice(0,2000));assert(widget(read(rp).pages[0],map(rp).find(s=>s.id==='home/root')));
});

test('canvas-only and fill-free root preserve distinct native page backgrounds and dimensions',t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-page-empty-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const rp=join(cwd,'pages.rp'),source=join(cwd,'pages.json');
 const pages=[
  {id:'blank',name:'空白色卡',canvas:{w:510,h:330},canvasRoot:true,root:{type:'box',id:'root',w:510,h:330,fill:'#233347',children:[]}},
  {id:'filled',name:'文字页',canvas:{w:480,h:320},canvasRoot:true,root:{type:'box',id:'root',w:480,h:320,layout:'stack',children:[{id:'label',type:'label',x:14,y:18,w:160,h:32,text:'内容'}]}}
 ];
 writeFileSync(source,JSON.stringify({language:'rp/1',target:9,domain:'web',palette:{bg:'#EEF4F7'},pages}));
 const r=generatePrototype({cwd,source,output:rp,compact:false});
 assert.equal(r.status,'completed',JSON.stringify(r).slice(0,2600));const p=read(rp).pages;
 assert.deepEqual(p.map(x=>[x.nativePageStyle.background,x.nativePageStyle.viewerDimensions]),[['#233347',{w:510,h:0}],['#EEF4F7',{w:480,h:0}]]);
 assert.deepEqual(map(rp).filter(s=>s.nativeRole==='page-canvas').map(s=>s.nativePage.layoutCanvas),pages.map(p=>p.canvas));assert(p.every(x=>x.nativePageStyle.alignment==='left'));
 assert.equal(p[0].widgets.length,0);assert.equal(p[1].widgets.length,1);
 assert(map(rp).filter(s=>s.nativeRole==='page-canvas').every(s=>s.native.length===0&&s.nativePage.guid));
});

test('mobile centering and explicit alignment keep page paint native without an extra root',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-center-root-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const rp=join(cwd,'center.rp'),source=join(cwd,'center.json');
 const page=(id,options={})=>({id,name:id,canvasRoot:true,canvas:{w:390,h:844},...options,
   root:{type:'box',id:'root',w:390,h:844,layout:'stack',fill:'#DCE9F1',children:[
     {type:'button',id:'go',name:'查看活动',x:32,y:44,w:120,h:36,text:'查看'}]}});
 const pages=[page('mobile'),page('left',{alignment:'left'}),page('web',{domain:'web'}),
   page('center',{domain:'web',alignment:'center'}),page('legacy',{canvasRoot:false,alignment:'left'})];
 writeFileSync(source,JSON.stringify({language:'rp/1',target:9,domain:'mobile',pages}));
 const r=generatePrototype({cwd,source,output:rp,compact:false});assert.equal(r.status,'completed',JSON.stringify(r).slice(0,2600));
 const native=read(rp).pages,symbols=map(rp);
 assert.deepEqual(native.map(p=>p.nativePageStyle.alignment),['center','left','left','center','left']);
 for(const p of native.slice(0,4)){
  const root=symbols.find(s=>s.id===p.name+'/root');
  assert.equal(root.nativeRole,'page-canvas');assert.equal(root.native.length,0);
  assert.equal(p.nativePageStyle.background,'#DCE9F1');
  assert.deepEqual(p.nativePageStyle.viewerDimensions,{w:390,h:0});
  assert.deepEqual(p.widgets.map(w=>[w.text,w.x,w.y]),[['查看',32,44]]);
 }
 assert(widget(native[4],symbols.find(s=>s.id==='legacy/root')));
 if(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'){
  for(const [id,offset] of [['mobile',536],['left',0]]){
   const result=await verifyOfficialPreview({cwd,rp,source,page:id,engine:'official',
     viewport:{width:1462,height:900,dpr:1},compact:false,fast:true,proofDirectory:false,noCache:true,
     steps:[{action:'expect',target:id+'/go',expect:{hitTarget:true}}]});
   assert.equal(result.status,'completed',JSON.stringify(result.failedSteps));
   const go=result.initial.widgets.find(w=>w.name==='查看活动');
   assert.equal(go.centerX,offset+32+60,id+' browser hit position');
  }
 }
});

test('desktop layout canvas and Axure player dimensions are independent; mixed modes survive bare native import',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-viewer-size-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const specs=[['desktop','web',{w:1040,h:760},undefined],['mobile','mobile',{w:390,h:844},undefined],['device','mobile',{w:390,h:844},{w:390,h:844}],['doc','doc',{w:880,h:1140},undefined],['auto','web',{w:800,h:620},{w:0,h:0}],['single','web',{w:900,h:700},{w:0,h:530}],['narrow','web',{w:480,h:960},undefined]];
 const pages=specs.map(([id,domain,canvas,nativeViewer])=>({id,name:id,domain,canvas,canvasRoot:true,...(nativeViewer?{nativeViewer}:{}),root:{type:'box',id:'root',w:canvas.w,h:canvas.h,layout:'stack',fill:'#F4F6F8',children:[{type:'label',id:'content',x:20,y:30,w:140,h:40,text:'实际页面内容'}]}}));
 pages[0].folder=['运营','工作台'];pages[1].folder='学生端';
 const rp=join(cwd,'mix.rp'),source=join(cwd,'source.json');writeFileSync(source,JSON.stringify({language:'rp/1',target:9,domain:'web',pages}));
 const g=generatePrototype({cwd,source,output:rp,compact:false});assert.equal(g.status,'completed',JSON.stringify(g).slice(-5000));
 const native=read(rp).pages;
 assert.deepEqual(native.map(p=>p.folder),[['运营','工作台'],['学生端'],[],[],[],[],[]]);
 const expected=[{w:1040,h:0},{w:390,h:0},{w:390,h:844},{w:880,h:0},{w:0,h:0},{w:0,h:530},{w:480,h:0}];
 assert.deepEqual(native.map(p=>p.nativePageStyle.viewerDimensions),expected);
 const alignments=['left','center','center','left','left','left','left'];
 assert.deepEqual(native.map(p=>p.nativePageStyle.alignment),alignments);
 const modes=['web','web','device','web','auto','device','web'];
 // The raw page-style writer used after GUI assembly leaves widget records
 // and other pages untouched; it shares the exact native generation encoding.
 const changed=writeNativeViewerDimensions(readFileSync(rp),{w:1040,h:760},{pageRecord:native[0].record});
 const changedPages=readRp(changed,{full:true,includeLayout:true}).pages;
 assert.deepEqual(changedPages[0].nativePageStyle.viewerDimensions,{w:1040,h:760});
 assert.deepEqual(changedPages.slice(1).map(p=>p.nativePageStyle.viewerDimensions),expected.slice(1));
 assert.deepEqual(changedPages.map(p=>p.widgets.map(w=>[w.id,w.guid,w.type,w.x,w.y,w.w,w.h])),native.map(p=>p.widgets.map(w=>[w.id,w.guid,w.type,w.x,w.y,w.w,w.h])));
 assert.deepEqual(native.map(p=>p.nativePageStyle.viewerMode),modes);
 if(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'){
   for(let i=0;i<specs.length;i++){
     const [id]=specs[i],mode=modes[i],size=expected[i];
     const proof=await verifyOfficialPreview({cwd,rp,source,page:id,engine:'official',
       steps:[{action:'expect',target:id+'/content',expect:{text:'实际页面内容',hitTarget:true}}],
       compact:true,fast:true,noCache:true,proofDirectory:false,viewport:{width:1366,height:900,dpr:1}});
     assert.equal(proof.status,'completed',JSON.stringify(proof).slice(-4500));
     const viewer=proof.initial.viewer;
     assert.equal(viewer.mode,mode,id);
     assert.equal(viewer.dimensions,size.w+'x'+size.h,id);
     assert.equal(viewer.touchCursor,mode==='device',id);
     if(mode!=='device')assert.deepEqual(viewer.frame,viewer.panel,id+' web fills entire player viewport');
   }
 }
 const rootMap=map(rp).filter(s=>s.nativeRole==='page-canvas');
 for(const [id,,canvas] of specs)assert.deepEqual(rootMap.find(s=>s.id===id+'/root').nativePage.layoutCanvas,canvas);
 assert.equal(native[0].nativePageStyle.h,undefined);assert.equal(native[0].nativePageStyle.w,1040);
 const authoredDir=join(cwd,'authored');mkdirSync(authoredDir);
 const authoring=importToStudioDocument(source,{projectDir:authoredDir});
 assert.deepEqual(authoring.pages.map(p=>[p.domain,p.canvas.w,p.canvas.h]),specs.map(([,domain,canvas])=>[domain,canvas.w,canvas.h]));
 const preserved=await exportStudioDocumentToRp(authoring,{projectDir:authoredDir,outRpPath:join(cwd,'authoring.rp')});
 assert(preserved.ok&&preserved.threeZerosPassed,JSON.stringify(preserved).slice(-4500));
 assert.deepEqual(read(preserved.outRpPath).pages.map(p=>p.nativePageStyle.viewerDimensions),expected);
 assert.deepEqual(map(preserved.outRpPath).find(s=>s.id==='desktop/root').nativePage.layoutCanvas,{w:1040,h:760});
 const bare=join(cwd,'bare.rp'),projectDir=join(cwd,'studio');copyFileSync(rp,bare);mkdirSync(projectDir);
 const doc=importToStudioDocument(bare,{projectDir});
 assert.deepEqual(doc.pages.map(p=>p.nativeViewer),expected);
 assert.deepEqual(doc.pages.map(p=>p.alignment),alignments);
 assert(doc.pages.every(p=>p.canvasRoot));
 assert.deepEqual(doc.pages.map(p=>p.folder),pages.map(p=>p.folder));
 assert.deepEqual(doc.pages.map(p=>p.domain),['web','web','mobile','web','mobile','mobile','web']); // bare width-only pages carry no mobile domain
 assert.equal(doc.pages[0].canvas.w,1040);assert.equal(doc.pages[0].canvas.h,70); // bare width-only has no finite native height
 assert.deepEqual([doc.pages[1].canvas.w,doc.pages[1].canvas.h],[390,70]);
 assert.deepEqual([doc.pages[2].canvas.w,doc.pages[2].canvas.h],[390,844]);
 const rebuilt=await exportStudioDocumentToRp(doc,{projectDir,outRpPath:join(cwd,'roundtrip.rp')});
 assert(rebuilt.ok&&rebuilt.threeZerosPassed,JSON.stringify(rebuilt).slice(-4500));
 assert.deepEqual(read(rebuilt.outRpPath).pages.map(p=>p.nativePageStyle.viewerDimensions),expected);
 assert.deepEqual(read(rebuilt.outRpPath).pages.map(p=>p.nativePageStyle.alignment),alignments);
 assert.deepEqual(read(rebuilt.outRpPath).pages.map(p=>p.widgets.length),native.map(p=>p.widgets.length));
 assert(read(rebuilt.outRpPath).pages.every(p=>p.nativePageStyle.background==='#F4F6F8'));
 assert.deepEqual(read(rebuilt.outRpPath).pages.map(p=>p.folder),native.map(p=>p.folder));
});

test('a desktop web base retains real native adaptive view switching',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-viewer-adaptive-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const source=join(cwd,'adaptive.json'),rp=join(cwd,'adaptive.rp');
 const spec={language:'rp/1',target:9,domain:'web',adaptiveViews:[
  {id:'wide',name:'Wide web',width:800,activation:'native'},
  {id:'expanded',name:'Expanded web',width:1200,activation:'native'}],
  pages:[{id:'home',name:'Adaptive',canvas:{w:600,h:500},root:{id:'root',type:'box',layout:'stack',w:600,h:500,fill:'#EEF1F5',children:[
   {id:'title',name:'Adaptive title',type:'label',x:24,y:28,w:180,h:40,text:'Native adaptive',adaptive:{wide:{w:260},expanded:{w:340}}},
   {id:'toExpanded',name:'Expanded switch',type:'button',x:24,y:92,w:150,h:40,text:'Expanded view',onClick:[{type:'set-adaptive-view',view:'expanded'}]},
   {id:'toBase',name:'Base switch',type:'button',x:195,y:92,w:150,h:40,text:'Base web',onClick:[{type:'set-adaptive-view',view:'base'}]}
  ]}}]};
 writeFileSync(source,JSON.stringify(spec));
 const r=generatePrototype({cwd,source,output:rp,compact:false,nativeHandoff:'strict'});assert.equal(r.status,'completed',JSON.stringify(r).slice(-3500));
 assert.deepEqual(read(rp).pages[0].nativePageStyle.viewerDimensions,{w:600,h:0});
 if(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'){
  const proof=await verifyOfficialPreview({cwd,rp,source,engine:'official',steps:[
   {action:'expect',target:'title',expect:{width:180}},
   {action:'click',target:'toExpanded'},{action:'expect',target:'title',expect:{width:340}},
   {action:'click',target:'toBase'},{action:'expect',target:'title',expect:{width:180}}
  ],fast:true,noCache:true,proofDirectory:false,viewport:{width:760,height:900,dpr:1}});
  assert.equal(proof.status,'completed',JSON.stringify(proof).slice(-4500));assert.equal(proof.passed,5);
  assert.equal(proof.initial.viewer.mode,'web');assert.equal(proof.initial.viewer.touchCursor,false);
 }
});

test('explicit device uses the physical shell bounds unless nativeViewer overrides it',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-shell-mode-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const source=join(cwd,'shell.json'),rp=join(cwd,'shell.rp');
 const pages=['shell','mouse'].map(id=>({id,name:id,domain:'mobile',device:'iphone-17',canvasRoot:true,canvas:{w:402,h:874},
   ...(id==='mouse'?{nativeViewer:{w:442,h:0}}:{}),
   root:{id:'root',type:'box',layout:'stack',w:402,h:874,children:[{id:'title',type:'label',text:'活动日历',x:32,y:88,w:168,h:32}]}}));
 writeFileSync(source,JSON.stringify({language:'rp/1',target:9,pages}));
 const g=generatePrototype({cwd,source,output:rp,compact:false,nativeHandoff:'strict'});
 assert.equal(g.status,'completed',JSON.stringify(g.diagnostics));
 assert.deepEqual(read(rp).pages.map(p=>p.nativePageStyle.viewerDimensions),[{w:442,h:914},{w:442,h:0}]);
 if(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1')for(const {id} of pages){
   const r=await verifyOfficialPreview({cwd,rp,source,page:id,engine:'official',steps:[{action:'expect',target:id+'/title',expect:{text:'活动日历'}}],
     fast:true,noCache:true,proofDirectory:false});
   assert.equal(r.status,'completed',JSON.stringify(r.failedSteps));assert.equal(r.initial.viewer.touchCursor,id==='shell');
 }
});

test('shared mobile navigation, folder paths and local panel states retain one native owner under strict handoff',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-campus-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const source=join(cwd,'campus.json'),rp=join(cwd,'campus.rp');
 const box=(id,w,h,children,extra={})=>({type:'box',id,w,h,layout:'stack',children,...extra});
 const label=(id,text)=>({type:'label',id,x:16,y:16,w:240,h:34,text});
 const button=(id,text,x,y,onClick)=>({type:'button',id,name:text,text,x,y,w:132,h:42,onClick});
 const panel={type:'dynamic-panel',id:'tab',name:'活动列表',x:20,y:120,w:350,h:190,states:[
   {id:'all',name:'全部',root:box('allList',350,190,[label('meeting','摄影社见面会')])},
   {id:'joined',name:'已报名',root:box('joinedList',350,190,[label('show','校园摄影展')])},
   {id:'blank',name:'空白',root:box('blankList',350,190,[])}]};
 const masters={navigation:{name:'校园导航',w:390,h:70,root:box('bar',390,70,[
   button('explore','发现活动',20,10,[{goto:'events'}]),button('mine','个人中心',216,10,[{goto:'profile'}])
 ],{fill:'#FFFFFF'})}};
 const pages=[
   ['events','活动广场','学生端',[button('joinedBtn','我的报名',20,40,[{type:'set-panel-state',target:'tab',state:'joined'}]),panel]],
   ['org','发布活动',['组织者端','管理后台'],[label('form','活动信息')]],
   ['profile','我的校聚','学生端',[label('info','我的校园名片')]]
 ].map(([id,name,folder,children])=>({id,name,folder,canvasRoot:true,anonymousStatic:true,canvas:{w:390,h:844},
   master:{master:'navigation',x:0,y:id==='org'?720:774},root:box('root',390,844,children,{fill:'#F1F2F3'})}));
 writeFileSync(source,JSON.stringify({language:'rp/1',target:9,domain:'mobile',masters,pages}));
 const g=generatePrototype({cwd,source,output:rp,compact:false,nativeHandoff:'strict'});
 assert.equal(g.status,'completed',JSON.stringify(g.diagnostics));assert.equal(g.editorHandoff.status,'passed');
 const r=readRp(readFileSync(rp),{includeMasterWidgets:true,full:true,includeLayout:true});
 assert.equal(r.sitemap.masters.length,1);assert.equal(r.sitemap.folders.length,3);
 assert.deepEqual(r.sitemap.pages.map(p=>[p.name,...p.folder]),[['活动广场','学生端'],['我的校聚','学生端'],['发布活动','组织者端','管理后台']]);
 for(const page of r.pages){
   const refs=page.widgets.filter(w=>w.type==='ReferenceDiagramObject');
   assert.equal(refs.length,1);assert.equal(refs[0].y,page.name==='发布活动'?720:774);
   assert.equal(page.nativePageStyle.viewerMode,'web');assert.equal(page.nativePageStyle.alignment,'center');
 }
 assert.equal(map(rp).filter(s=>s.nativeRole==='page-canvas').length,3);
 assert.equal(r.pages[0].widgets.filter(w=>w.type==='DynamicPanel').length,1);
 const states=r.pages[0].widgets.find(w=>w.type==='DynamicPanel').panel;
 assert.deepEqual(states.map(s=>s.name),['all','joined','blank']);
 assert(states.every(s=>Number.isInteger(s.record)));
 assert.equal(r.containedWidgets.find(w=>w.text==='校园摄影展').name,'');
 const links=r.containedWidgets.filter(w=>['发现活动','个人中心'].includes(w.name));
 assert.equal(links.length,2);
 for(const w of links){assert.equal(w.y,10);assert.equal(w.interactions[0].cases[0].description,'');}
 if(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'){
   const steps=[{action:'expect',target:'events/tab/all/meeting',expect:{text:'摄影社见面会'}},{action:'click',target:'joinedBtn'},
    {action:'expect',target:'events/tab/joined/show',expect:{text:'校园摄影展',visible:true}},
    {action:'expect',target:'events/mine',expect:{y:784}},{action:'click',target:'events/mine'},{action:'expect',expect:{page:'我的校聚'}},
    {action:'click',target:'profile/explore'},{action:'expect',expect:{page:'活动广场'}}];
   const proof=await verifyOfficialPreview({cwd,rp,source,engine:'official',steps,noCache:true,fast:true,proofDirectory:false});
   assert.equal(proof.status,'completed',JSON.stringify(proof.failedSteps));assert.equal(proof.passed,steps.length);
 }
});
