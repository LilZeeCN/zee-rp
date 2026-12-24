import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {generatePrototype} from '../scripts/mcp-tools.mjs';
import {readRp} from '../scripts/rp-read.mjs';
import {auditNativeHandoff} from '../scripts/interaction-lint.mjs';
import {parsePayload,encodePayload,field} from '../scripts/parse-payload.mjs';
import {readRecords,encodeRecord,replaceRecord} from '../scripts/rp-records.mjs';
import {verifyOfficialPreview} from '../scripts/authoring-workflow.mjs';
test('strict mode admits independently bound scalar operands, never opaque predicates or dangling widget aliases',async t=>{
 const cwd=mkdtempSync(join(tmpdir(),'zee-bound-scalars-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const source=join(cwd,'case.json'),rp=join(cwd,'case.rp');
 const set=text=>[{type:'set-text',target:'result',text}];
 const when='=trim(@qty) === "" || text(number(trim(@qty))) !== trim(@qty) || number(trim(@qty)) < 0 || floor(number(trim(@qty))) !== number(trim(@qty))';
 const cases=[{when,label:'数量格式无效',actions:set('拒绝')},{else:true,label:'登记数量',actions:set('通过')}];
 const spec={language:'rp/1',target:9,pages:[{id:'page',name:'复核',canvas:[530,280],root:{type:'box',layout:'stack',id:'root',children:[
  {id:'qty',type:'input',name:'待核对数量',x:12,y:12,w:152,h:40},
  {id:'go',type:'button',name:'验收',text:'验收',x:178,y:12,w:120,h:40,onClick:{cases}},
  {id:'result',type:'label',name:'验收结果',text:'待验收',x:12,y:72,w:260,h:42}]}}]};
 writeFileSync(source,JSON.stringify(spec));const result=generatePrototype({cwd,source,output:rp,nativeHandoff:'strict'});assert.equal(result.status,'completed',JSON.stringify(result.diagnostics));
 const buf=readFileSync(rp),opts={full:true,includeUsage:true};
 const read=readRp(buf,opts),button=read.pages[0].widgets.find(w=>w.name==='验收');
 const usage=button.interactions[0].cases[0].usage;assert(usage.expressions.length>=4);
 assert(usage.expressions.every(e=>e.editableScalar?.target==='待核对数量'));assert(usage.expressions.some(e=>e.editableScalar.transforms.includes('floor')));
 // Remove the scope from one real scalar literal inside a copy of the serialized
 // page. The spelling and its comparison do not change; only the reference is lost.
 const page=readRecords(buf).find(r=>r.className==='Axure:Page'),graph=parsePayload(page);
 const scalar=[...graph.objects.values()].find(o=>o.className==='Axure:Expr:StringLiteral'&&field(o.body,'value')?.text?.includes('.trim()')&&field(o.body,'scope')?.entries?.length);
 assert(scalar);field(scalar.body,'scope').entries.length=0;
 const broken=replaceRecord(buf,page,encodeRecord(page,page.strings,encodePayload(graph.roots)));
 assert(auditNativeHandoff(readRp(broken,opts)).findings.some(f=>f.code==='E_HANDOFF_FORMULA_CONDITION'));
 const steps=[];for(const [v,out]of[['','拒绝'],['abc','拒绝'],['-1','拒绝'],['02','拒绝'],['2.5','拒绝'],['1e1','拒绝'],['0','通过'],[' 12 ','通过']]){
  steps.push({action:'fill',target:'qty',value:v},{action:'click',target:'go'},{action:'expect',target:'result',expect:{text:out}});
 }
 if(process.env.ZEE_TEST_OFFICIAL_NATIVE==='1'){const actual=await verifyOfficialPreview({rp,source,cwd,engine:'official',steps,noCache:true,fast:true,proofDirectory:false});assert.equal(actual.status,'completed',JSON.stringify(actual).slice(-3200));}
 cases[0].when='=length(trim(@qty)) == 0';writeFileSync(source,JSON.stringify(spec));const opaque=generatePrototype({cwd,source,output:join(cwd,'opaque.rp'),nativeHandoff:'strict'});
 assert.equal(opaque.status,'failed');assert(opaque.diagnostics.some(d=>d.code==='E_HANDOFF_FORMULA_CONDITION'));
});
