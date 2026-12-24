import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generatePrototype} from '../scripts/mcp-tools.mjs';
import {readRp} from '../scripts/rp-read.mjs';
import {verifyOfficialPreview} from '../scripts/authoring-workflow.mjs';
test('sibling modals keep native field ownership, initial visibility and hit testing',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-native-modal-')), rp=join(cwd,'dialogs.rp'), source=join(cwd,'dialogs.json');
 t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const box=(id,x,y,w,h,rest={})=>({type:'box',layout:'stack',id,x,y,w,h,...rest});
 const btn=(id,text,x,y,onClick)=>({id,name:text,type:'button',x,y,w:100,h:32,text,onClick});
 const show=t=>({type:'show',target:t}), hide=t=>({type:'hide',target:t});
 const spec={language:'rp/1',target:9,pages:[{id:'home',name:'首页',canvas:[520,360],root:box('root',0,0,520,360,{children:[
 btn('open','打开表单',10,12,[show('form')]),btn('remove','打开确认',132,12,[show('confirm')]),
 box('form',20,78,370,180,{name:'编辑表单',visible:false,fill:'#FFFFFF',children:[
 {id:'stock',type:'input',name:'库存',placeholder:'请输入库存',fill:'#FFFFFF',stroke:'#CBD5E1',strokeWidth:1,x:24,y:22,w:174,h:36},
 btn('cancel','取消',24,82,[hide('form')])] }),
 box('confirm',20,78,370,180,{name:'删除确认',visible:false,fill:'#FFFFFF',children:[
 btn('accept','确认删除',24,22,[hide('confirm')])]})]})}]};
 writeFileSync(source,JSON.stringify(spec));
 const built=generatePrototype({source,output:rp,cwd,compact:false});assert.equal(built.status,'completed',JSON.stringify(built.diagnostics));
 const page=readRp(readFileSync(rp),{full:true,includeLayout:true}).pages[0], field=page.widgets.find(w=>w.name==='库存'), form=page.widgets.find(w=>w.name==='编辑表单');
 assert.equal(field?.type,'TextBox'); assert.equal(form?.raw.VisibleFromSettings,false);
 assert.equal(page.widgets.filter(w=>w.name==='库存_外框').length,0);
 assert(!(page.interactions??[]).some(e=>e.cases.some(c=>c.description==='初始隐藏')),'should have no synthetic OnLoad initial-hide');
 const steps=[{action:'expect',target:'stock',expect:{visible:false}},{action:'click',target:'remove'},{action:'expect',target:'accept',expect:{hitTarget:true}},{action:'click',target:'accept'},{action:'expect',target:'confirm',expect:{visible:false}},{action:'click',target:'open'},{action:'fill',target:'stock',value:'35',expect:{text:'35'}},{action:'click',target:'cancel'},{action:'expect',target:'stock',expect:{visible:false}}];
 if(process.env.ZEE_TEST_OFFICIAL_NATIVE!=='1')return;
 const report=await verifyOfficialPreview({rp,source,cwd,engine:'official',steps,noCache:true,fast:true,proofDirectory:false});
 assert.equal(report.status,'completed',JSON.stringify(report).slice(-15000));assert.equal(report.passed,steps.length);
});