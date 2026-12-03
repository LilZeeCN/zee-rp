import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { generatePrototype } from '../../../scripts/mcp-tools.mjs';
import { readRp } from '../../../scripts/rp-read.mjs';
import { readRecords, encodeRecord, replaceRecord } from '../../../scripts/rp-records.mjs';
import { parsePayload, encodePayload, field } from '../../../scripts/parse-payload.mjs';
import { auditNativeHandoff } from '../../../scripts/interaction-lint.mjs';
import { verifyOfficialPreview } from '../../../scripts/authoring-workflow.mjs';
import { nativeCheck } from '../../../scripts/native-check.mjs';

const out=resolve(process.argv[2]);mkdirSync(out,{recursive:true});
const plan=JSON.parse(readFileSync(new URL('./source.rp1.json',import.meta.url)));
const generated=join(out,'generated.rp'), edited=join(out,'native-cell-edited.rp');
const built=generatePrototype({spec:plan,cwd:out,output:generated,nativeHandoff:'strict'});
assert.equal(built.status,'completed',JSON.stringify(built.diagnostics??[]));
assert.equal(built.editorHandoff.status,'passed');
const data=readFileSync(generated), hash=b=>createHash('sha256').update(b).digest('hex');
const originalHash=hash(data);
const packageRecords=readRecords(data), page=packageRecords.find(r=>r.className==='Axure:Page');
const graph=parsePayload(page);
const find=(obj,key)=>graph.objects.get(field(obj.body,key).value);
const reps=[...graph.objects.values()].filter(o=>o.className==='Axure:DiagramObject:Repeater');
assert.equal(reps.length,1);
assert.equal(field(field(reps[0].body,'name-block'),'text').text,'资料目录');
const dataset=find(reps[0],'Data');
const columnRefs=field(dataset.body,'columns').items;
const columns=new Map(columnRefs.map(ref=>{
  const entry=graph.objects.get(ref.value);
  return [field(entry.body,'name').text,field(entry.body,'variable-id').value];
}));
const rows=field(dataset.body,'rows').items;
assert.equal(rows.length,3);
const values=rows.map(ref=>field(graph.objects.get(ref.value).body,'elements').items.map(e=>graph.objects.get(e.value)));
const cell=(row,column)=>field(row.find(o=>field(o.body,'column-id').value===columns.get(column)).body,'value');
const target=values.find(row=>cell(row,'id').text==='hours');
const beforeName='阅览室开放时间', afterName='周末阅览安排';
const name=cell(target,'name');assert.equal(name.text,beforeName);
const strings=page.strings.slice();
Object.assign(name,{value:strings.push(afterName),text:afterName});
const replaced=replaceRecord(data,page,encodeRecord(page,strings,encodePayload(graph.roots)));
writeFileSync(edited,replaced,{flag:'wx'});
assert.equal(hash(readFileSync(generated)),originalHash);
const after=readRp(replaced,{includeUsage:true});
assert.equal(after.counts.problems,0);
assert.equal(auditNativeHandoff(after).status,'passed');
assert.deepEqual(readRecords(replaced).map((r,i)=>r.raw.equals(packageRecords[i].raw)),
  packageRecords.map(r=>r.index!==page.index),'only the repeater page record may change');
const before=readRp(data,{includeUsage:true});
const sig=doc=>doc.pages.map(p=>p.widgets.map(w=>[w.guid,w.type,w.name,w.x,w.y,w.width,w.height,w.interactions]));
assert.deepEqual(sig(after),sig(before),'widgets and interactions are unchanged');
const c=target=>({action:'click',target}), t=(target,text)=>({action:'expect',target,expect:{text}});
const replay=expected=>[
  {action:'expect',expect:{page:'离线资料索引'}},
  t('home/resources/item/title[0]','海港平面图'),t('home/resources/item/title[1]',expected),
  t('home/resources/item/title[2]','旧城建筑目录'),
  c('home/resources/item/details[2]'),t('home/selection','旧城建筑目录'),t('home/notes','插画与档案页号'),
  c('home/needs_check'),t('home/resources/item/title[0]',expected),
  c('home/resources/item/details[0]'),t('home/selection',expected),t('home/notes','需要核查周日开放时间'),
  c('home/show_all'),t('home/resources/item/title[0]','海港平面图'),t('home/resources/item/title[2]','旧城建筑目录'),
];
const report={originalHash,editedHash:hash(replaced),nativeRepeaters:1,templateWidgetsAndActionsUnchanged:true,runs:[]};
for(const [rp,expected] of [[generated,beforeName],[edited,afterName]]){
  const accepted=await nativeCheck(rp,{compile:true});
  assert.equal(accepted.status,'accepted');
  const checks=await verifyOfficialPreview({rp,cwd:out,baseline:built.baseline,engine:'official',steps:replay(expected),
    viewport:{width:900,height:720,dpr:1},noCache:true,timeoutMs:15000});
  const result={expected,native:accepted.status,passed:checks.passed,total:checks.total,status:checks.status,failed:checks.failedSteps};
  console.log(JSON.stringify(result));
  report.runs.push(result);
  writeFileSync(join(out,'replay.json'),JSON.stringify(report,null,2)+'\n');
  assert.equal(checks.status,'completed',JSON.stringify(checks.failedSteps));
}
