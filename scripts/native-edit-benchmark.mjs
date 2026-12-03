import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { verifyOfficialPreview } from './authoring-workflow.mjs';
import { diffRp } from './diff-rp.mjs';
import { assertNotProtected, assertWritable } from './engine.mjs';
import { readRp } from './rp-read.mjs';
import { readRecords } from './rp-records.mjs';

const digest=x=>createHash('sha256').update(x).digest('hex');
const ms=t=>Math.round(performance.now()-t);

export function planNativeBenchmark(proto,spec) {
  const {widget,pages,oldText,newText,destination}=spec??{};
  if (![widget,oldText,newText,destination].every(x=>typeof x==='string'&&x.length>0&&x.length<=300) ||
      oldText===newText||!Array.isArray(pages)||!pages.length||pages.length>15||
      new Set(pages).size!==pages.length||pages.some(x=>typeof x!=='string'||!x)) throw new Error('需要 widget、pages、oldText、newText 与 destination；目标页不得重复。');
  if(proto.pages.filter(p=>p.name===destination).length!==1)throw new Error('跳转目标页必须唯一。');
  const inventory=proto.pages.flatMap(p=>p.widgets.filter(w=>w.name===widget).map(w=>({page:p.name,record:p.record,guid:w.guid,text:w.text})));
  const selected=pages.map(page=>{
    if(proto.pages.filter(p=>p.name===page).length!==1)throw new Error('目标页不唯一：'+page);
    const hits=inventory.filter(w=>w.page===page);
    if(hits.length!==1||hits[0].text!==oldText||!(/^[\da-f]{32}$/i).test(hits[0].guid??'')) throw new Error('目标必须唯一且现有文字符合预期：'+page);
    return hits[0];
  });
  const selectedGuids=new Set(selected.map(w=>w.guid));
  if(selectedGuids.size!==selected.length||inventory.filter(w=>selectedGuids.has(w.guid)).length!==selected.length)throw new Error('目标 GUID 不唯一。');
  const controls=inventory.filter(w=>!selectedGuids.has(w.guid));
  if(inventory.length>25)throw new Error('同名控件超过 25 个；请缩小基准范围。');
  if(controls.some(w=>!(/^[\da-f]{32}$/i).test(w.guid??'')))throw new Error('有待保持的同名控件没有可靠原生标识。');
  return {selected,controls,inventory,newText,destination};
}

function confirmNativeScope(source,edited,plan) {
  const a=readRecords(source),b=readRecords(edited);
  assert.equal(a.length,b.length,'record count changed');
  const changed=a.flatMap((x,i)=>{
    const y=b[i]; assert.equal(x.className,y.className);
    return source.subarray(x.offset,x.offset+x.compressedSize).equals(edited.subarray(y.offset,y.offset+y.compressedSize))?[]:[x.index];
  });
  assert.deepEqual(changed,[...new Set(plan.selected.map(w=>w.record))].sort((a,b)=>a-b),'unrelated native records changed');
  const strict=diffRp(source,edited),summary=strict.summary;
  assert.equal(summary.totalChanges,plan.selected.length,'unexpected semantic changes');
  assert.equal(summary.interactionsChanged,0,'existing native actions changed');
  for(const w of plan.selected){
    const change=strict.changes.widgets.find(x=>x.guid===w.guid&&x.page===w.page);
    assert.ok(change,'expected widget change not found: '+w.page);
    assert.deepEqual(change.changes,{text:{before:w.text,after:plan.newText}});
  }
  const after=readRp(edited);
  for(const w of plan.controls) {
    const control=after.pages.filter(p=>p.name===w.page).flatMap(p=>p.widgets).filter(x=>x.guid===w.guid);
    assert.equal(control.length,1);assert.equal(control[0].text,w.text);
  }
  return {changedRecords:changed,unrelatedCompressedRecordsUnchanged:a.length-changed.length,diff:summary};
}

export async function runNativeEditBenchmark({source,spec,output,services}={}) {
  if(!source||!output)throw new Error('需要原始 .rp 和一个尚不存在的输出目录。');
  source=resolve(source);output=resolve(output);
  assertNotProtected(source);assertWritable(output);
  if(existsSync(output))throw new Error('输出目录已存在，不覆盖。');
  const before=readFileSync(source),sourceHash=digest(before),proto=readRp(before),plan=planNativeBenchmark(proto,spec);
  const edit=services?.edit??(await import('./scoped-native-edit.mjs')).scopedNativeEdit;
  const stage=mkdtempSync(join(dirname(output),'.zee-benchmark-'));
  const verify=services?.verify??verifyOfficialPreview;
  const finish=join(stage,'edited.rp'), start=performance.now(), caseName=String(spec.name||'旧工程三处受控改稿').slice(0,150);
  let current=source;
  const result={case:caseName,sourceHash,rpVersion:proto.version,sourcePages:proto.counts.pages,sourceWidgets:proto.counts.widgets,
    asked:plan.selected.length,sameNameControls:plan.controls.length,editInvocations:1,
    manualWallMs:null,manualBaseline:'未做完整、计时的人工作业，不从机器时间推算省时比例。',
    browser:[],status:'failed'};
  try {
    for(let i=0;i<plan.selected.length;i++){
      const w=plan.selected[i], next=i===plan.selected.length-1?finish:join(stage,`step-${i}.rp`);
      await edit({source:current,output:next,plan:{page:w.page,edits:[{guid:w.guid,text:plan.newText}]}});
      if(current!==source)rmSync(current,{force:true});current=next;
    }
    const edited=readFileSync(finish);
    result.structure=confirmNativeScope(before,edited,plan);
    result.editAndStructureMs=ms(start);
    // Replay independently on both revisions. Verify texts before clicking the same native control.
    const verifyStart=performance.now();
    for(const [version,rp] of [['original',source],['edited',finish]]){
      for(const [i,w] of plan.inventory.entries()){
        const selected=plan.selected.some(x=>x.guid===w.guid), expected=version==='edited'&&selected?plan.newText:w.text;
        const target={guid:w.guid}, r=await verify({rp,cwd:stage,page:w.page,engine:'official',proofDirectory:join(stage,`proof-${version}-${i+1}`),
          steps:[{action:'expect',target,expect:{text:expected}},{action:'click',target},{action:'expect',expect:{page:plan.destination}}]});
        result.browser.push({revision:version,page:w.page,selected,status:r.status,passed:r.passed,total:r.total,diagnostics:r.diagnostics});
      }
    }
    result.browserWallMs=ms(verifyStart);
    assert.ok(result.browser.every(x=>x.status==='completed'&&x.passed===x.total&&x.total===3),'浏览器回放没有全部通过。');
    assert.equal(digest(readFileSync(source)),sourceHash,'input changed during benchmark');
    result.outputHash=digest(edited);result.status='completed';
  }catch(e){
    result.error=e.message;rmSync(finish,{force:true});
    if(current!==source&&current!==finish)rmSync(current,{force:true});
    result.editAndStructureMs??=ms(start);
  }
  result.wallMs=ms(start);
  const pass=result.browser.reduce((n,r)=>n+(r.passed??0),0),total=result.browser.reduce((n,r)=>n+(r.total??0),0);
  writeFileSync(join(stage,'benchmark.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  writeFileSync(join(stage,'REPORT.md'),[
    '# 旧工程改稿实测：'+caseName,'','结果：'+result.status,
    `原型：RP${result.rpVersion}，${result.sourcePages} 页、${result.sourceWidgets} 元件。`,
    `任务：一次命令改 ${result.asked} 个目标，范围外同名对照 ${result.sameNameControls} 个。`,
    `原版与改稿共 ${pass}/${total} 项浏览器断言通过。`,
    `改稿与结构检查 ${result.editAndStructureMs} ms；运行总计 ${result.wallMs} ms。`,
    result.manualBaseline,result.error??'','',
    '原件与副本分别运行；测试只证明列明的文字与跳转行为，不等于整份原型全面正确。'
  ].join('\n')+'\n',{flag:'wx'});
  if(existsSync(output))throw new Error('验证时目标目录已出现，不覆盖。');
  renameSync(stage,output);
  return {...result,directory:output};
}

export async function runNativeEditBenchmarkCli(argv) {
  if(argv[0]==='--help'||argv[0]==='-h'||!argv.length) {
    console.log('zee-rp edit-benchmark <source.rp> <task.json> --out <new-directory>');
    return;
  }
  if(argv.length!==4||argv[2]!=='--out')throw new Error('用法：zee-rp edit-benchmark <source.rp> <task.json> --out <new-directory>');
  const plan=resolve(argv[1]);assertNotProtected(plan);
  const result=await runNativeEditBenchmark({source:argv[0],spec:JSON.parse(readFileSync(plan,'utf8')),output:argv[3]});
  console.log(JSON.stringify(result,null,2));
  if(result.status!=='completed')process.exitCode=1;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))runNativeEditBenchmarkCli(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
