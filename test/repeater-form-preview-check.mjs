import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {readRp} from '../scripts/rp-read.mjs';
import {findChromeExecutable} from '../studio/cdp.mjs';

const repo=fileURLToPath(new URL('../',import.meta.url));
const source=new URL('./fixtures/rp-row-forms.json',import.meta.url);
const hash=rp=>createHash('sha256').update(readFileSync(rp)).digest('hex');
const observe=(target,expect)=>({action:'expect',target,expect});
const label=(target,text)=>observe(target,{text});
const check=(target,checked)=>observe(target,{checked});
const choices=(target,selectedOptions)=>observe(target,{selectedOptions});
const fill=(target,value)=>({action:'fill',target,value});
const click=target=>({action:'click',target,expect:{hitTarget:true}});
const variable=(variable,equals)=>({action:'expect',expect:{variable,equals}});

function acceptanceSource() {
 const doc=JSON.parse(readFileSync(source,'utf8'));
 doc.datasets.records.shared=true;
 doc.variables={lastCheckbox:{type:'text',value:'none'},lastText:{type:'text',value:'none'}};
 doc.computed={
   leftCount:{repeater:'rep',dataset:'records',scope:'visible',op:'count'},
   mirrorCount:{repeater:'mirror',dataset:'records',scope:'visible',op:'count'},
 };
 const page=doc.pages[0];
 page.canvas[1]=680;
 page.root.h=680;
 page.root.children[0].w=595;
 const button=(id,x,text,onClick)=>({type:'button',id,x,y:27,w:163,h:39,text,onClick});
 const rep=page.root.children[1];
 const change=rep.template.children.find(n=>n.id==='change');
 change.onClick.push({type:'set-text',target:'area',text:'Prepared by action'},{type:'set-option',target:'multi',value:'Two'});
 rep.template.children.find(n=>n.id==='ck').onChange=[{type:'set-variable',variable:'lastCheckbox',value:'=item.id'}];
 rep.template.children.find(n=>n.id==='area').onChange=[{type:'set-variable',variable:'lastText',value:'=@area.value'}];
 page.root.children.push(
   button('reverse',680,'Reverse queue',[{type:'data-sort',target:'rep',column:'id',direction:'descending'}]),
   button('filter',855,'Show ready',[{type:'data-filter',target:'rep',name:'ready',where:'=item.ready'}]),
   button('restore',1030,'Restore queue',[{type:'data-clear-filter',target:'rep',name:'ready'},{type:'data-clear-sort',target:'rep'}]),
   {id:'mirror',name:'Unfiltered mirror',type:'repeater',key:'id',dataset:'records',x:20,y:432,w:610,h:106,rowHeight:48,rowGap:5,template:{
     id:'mirror_row',type:'box',layout:'stack',w:610,h:48,children:[
       {id:'rowID',name:'Mirror row key',type:'label',x:4,y:3,w:103,h:39,text:'=item.id'},
       {id:'mirror_note',type:'label',x:118,y:3,w:275,h:39,text:'=item.note'},
     ],
   }},
   {id:'left_count',type:'label',x:25,y:568,w:180,h:40,text:'=text($leftCount)'},
   {id:'mirror_count',type:'label',x:228,y:568,w:180,h:40,text:'=text($mirrorCount)'},
 );
 return doc;
}

const a=(id,row)=>'sheet/rep/item/'+id+'['+row+']';
const b=(id,row)=>'sheet/mirror/item/'+id+'['+row+']';
const steps=[
 label(a('rowID',0),'Row 1'),label(a('rowID',1),'Row 2'),label(b('rowID',0),'Row 1'),
 label(a('entry',0),'Original A'),label(a('entry',1),'Original B'),
 label(a('area',0),'Original A'),label(a('area',1),'Original B'),
 check(a('ck',0),true),check(a('ck',1),false),variable('lastCheckbox','Row 1'),label(a('drop',0),'Warm'),label(a('drop',1),'Cold'),
 check(a('ra',0),true),check(a('rb',1),false),click(a('rb',1)),check(a('rb',1),true),check(a('ra',1),false),
 check(a('ra',0),true),check(a('rb',0),false),label(a('feedback',1),'radio B changed'),
 choices(a('list',0),['Left']),fill(a('list',1),'Center'),choices(a('list',1),['Center']),
 choices(a('list',0),['Left']),label(a('feedback',1),'list changed'),
 choices(a('multi',0),['One','Three']),choices(a('multi',1),['One','Three']),fill(a('multi',0),['Two','Three']),
 choices(a('multi',0),['Two','Three']),choices(a('multi',1),['One','Three']),label(a('feedback',0),'multiple changed'),
 fill(a('area',0),'Unsaved row scratch'),label(a('area',0),'Unsaved row scratch'),click(a('change',0)),
 check(a('ck',0),false),check(a('ck',1),false),label(a('drop',0),'Hot'),
 label(a('drop',1),'Cold'),label(a('area',0),'Prepared by action'),label(a('area',1),'Original B'),
 variable('lastText','Prepared by action'),choices(a('multi',0),['Two']),choices(a('multi',1),['One','Three']),
 fill(a('entry',1),'B confirmed'),label(a('entry',1),'B confirmed'),label(a('entry',0),'Original A'),
 click(a('save',1)),label(a('entry',1),'B confirmed'),label(a('entry',0),'Original A'),
 label(a('area',1),'B confirmed'),label(a('area',0),'Original A'),
 label(b('mirror_note',1),'B confirmed'),label(b('mirror_note',0),'Original A'),
 check(a('ck',0),true),check(a('ck',1),false),choices(a('multi',0),['One','Three']),
 click('reverse'),label(a('rowID',0),'Row 2'),label(a('entry',0),'B confirmed'),label(b('rowID',0),'Row 1'),
 click('filter'),label(a('rowID',0),'Row 1'),check(a('ck',0),true),label(b('rowID',1),'Row 2'),
 label('left_count','1'),label('mirror_count','2'),
 click('restore'),label(a('rowID',0),'Row 1'),label(a('entry',1),'B confirmed'),label(b('mirror_note',1),'B confirmed'),
 label('left_count','2'),label('mirror_count','2'),
];
function browserPresent(){try{return existsSync(findChromeExecutable());}catch{return false;}}

test('MCP native contained controls, data writes and owner-specific view refresh match a real browser', {
 skip:!browserPresent()&&'Chrome/Chromium not installed',
}, async t=>{
 const base=process.env.ZEE_TEST_REPEATER_EVIDENCE;
 const cwd=base?resolve(base):mkdtempSync(join(tmpdir(),'zee-row-forms-'));
 mkdirSync(cwd,{recursive:true});
 const client=new Client({name:'repeater-form-matrix',version:'1.0.0'});
 await client.connect(new StdioClientTransport({command:process.execPath,args:[join(repo,'bin/mcp.mjs')],cwd,
   env:{...process.env},stderr:'pipe'}));
 t.after(async()=>{await client.close();if(!base)rmSync(cwd,{recursive:true,force:true});});
 const call=async(name,args)=>{
   const r=await client.callTool({name,arguments:args},undefined,{timeout:180000});
   return r.structuredContent??JSON.parse(r.content.find(x=>x.type==='text').text);
 };
 const input=acceptanceSource();
 const rp=join(cwd,'queue.rp');
 const built=await call('generate_prototype',{spec:input,output:rp,overwrite:true,noCache:true,includeImage:false});
 assert.equal(built.status,'completed',JSON.stringify(built.diagnostics??built).slice(0,6000));
 const initial=hash(rp);
 const independent=structuredClone(input);
 delete independent.datasets.records.shared;
 const isolatedRp=join(cwd,'private-rows.rp');
 const isolated=await call('generate_prototype',{spec:independent,output:isolatedRp,overwrite:true,noCache:true,includeImage:false});
 assert.equal(isolated.status,'completed',JSON.stringify(isolated.diagnostics??isolated));
 const privateSteps=[label(a('entry',0),'Original A'),label(b('mirror_note',1),'Original B'),
   fill(a('entry',1),'Only the left Repeater'),click(a('save',1)),label(a('entry',1),'Only the left Repeater'),
   label(a('entry',0),'Original A'),label(b('mirror_note',1),'Original B')];
 const native=readRp(readFileSync(rp),{includeLayout:true,includeUsage:true});
 assert.deepEqual([native.records.unparseable,native.counts.danglingRefs,native.counts.problems],[0,0,0]);
 const widgets=native.containedWidgets.filter(w=>w.container?.some(scope=>String(scope).startsWith('Probe repeater')));
 for(const type of ['Checkbox','RadioButton','TextBox','TextArea','ComboBox','ListBox'])
   assert(widgets.some(w=>w.type===type),type+' absent from true RepeatableDiagram: '+JSON.stringify(widgets.map(w=>w.type)));
 // Mandatory portable browser path; on Mac/Windows with an installed, explicitly
 // enabled Axure exporter the same freshly built .rp and exact replay run again.
 for(const engine of ['studio-html',...(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'?['official']:[])]){
   const result=await call('verify_prototype',{rp,engine,page:'Rows',noCache:true,compact:false,
     ...(base?{screenshot:join(cwd,engine+'-final.png')}:{}),
     viewport:{width:1360,height:770},timeoutMs:2200,steps});
   if(base)writeFileSync(join(cwd,engine+'.json'),JSON.stringify({steps,result},null,2)+'\n');
   assert.equal(result.engine,engine,JSON.stringify(result.errors??result));
   assert.equal(result.verification.browserLoaded,true);
   assert.equal(result.total,steps.length);
   assert.equal(result.verification.behaviorVerified,true,JSON.stringify(result.steps.filter(s=>s.status!=='passed')).slice(0,6000));
   assert.equal(result.passed,steps.length);
   const ambiguous=await call('verify_prototype',{rp,engine,page:'Rows',noCache:true,compact:false,timeoutMs:4800,
     steps:[{action:'expect',target:'rowID',rowIndex:0,expect:{text:'Row 1'}}]});
   if(base)writeFileSync(join(cwd,'ambiguous-'+engine+'.json'),JSON.stringify(ambiguous,null,2)+'\n');
   assert.equal(ambiguous.verification.behaviorVerified,false);
   assert.equal(ambiguous.steps[0].code,'E_PREVIEW_AMBIGUOUS',JSON.stringify({step:ambiguous.steps[0],errors:ambiguous.errors}).slice(0,2100));
   const conflict=await call('verify_prototype',{rp,engine,page:'Rows',noCache:true,compact:false,
     steps:[{action:'click',target:a('ck',1),rowIndex:0}]});
   assert.equal(conflict.code??conflict.error?.code??conflict.diagnostics?.[0]?.code,'E_PREVIEW_ROW_INDEX',JSON.stringify(conflict).slice(0,2500));
   const privateResult=await call('verify_prototype',{rp:isolatedRp,engine,page:'Rows',noCache:true,compact:false,
     viewport:{width:1360,height:770},timeoutMs:1100,steps:privateSteps});
   if(base)writeFileSync(join(cwd,'private-'+engine+'.json'),JSON.stringify(privateResult,null,2)+'\n');
   assert.equal(privateResult.verification.behaviorVerified,true,JSON.stringify(privateResult.steps.filter(s=>s.status!=='passed')));
   assert.equal(privateResult.passed,privateSteps.length);
   assert.equal(hash(rp),initial,'preview must not modify the original project');
 }
});