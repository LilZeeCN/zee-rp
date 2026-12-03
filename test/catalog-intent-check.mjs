import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {catalogIntentToSpec} from '../scripts/catalog-intent.mjs';
import {generatePrototype} from '../scripts/mcp-tools.mjs';
import {readRp} from '../scripts/rp-read.mjs';
import {readRecords} from '../scripts/rp-records.mjs';
import {field,parsePayload} from '../scripts/parse-payload.mjs';

const load=()=>JSON.parse(readFileSync(new URL('../benchmarks/native-handoff/frozen-catalog-plan.json',import.meta.url)));
const temp=mkdtempSync(join(tmpdir(),'zee-catalog-contract-'));
test.after(()=>rmSync(temp,{recursive:true,force:true}));

test('a frozen multi-item plan materializes every device, route, condition, and native code field',()=>{
  const plan=load(), clone=structuredClone(plan);
  const built=generatePrototype({spec:catalogIntentToSpec(plan),output:join(temp,'catalog.rp'),cwd:temp,
    nativeHandoff:'strict',verifyMode:'fast',compact:false});
  assert.deepEqual(plan,clone,'compiler must not change the frozen plan');
  assert.equal(built.status,'completed',JSON.stringify(built.diagnostics ?? built));
  assert.equal(built.pages.length,13);
  assert.equal(built.editorHandoff.status,'passed');
  assert.equal(built.editorHandoff.events,24);
  assert.equal(built.editorHandoff.cases,36);
  const parsed=readRp(readFileSync(built.output),{includeUsage:true});
  for(const d of plan.devices){
    const trigger=parsed.pages[0].widgets.find(w=>w.name==='选择设备 · '+d.name);
    const target=plan.screens.request.titlePrefix+d.name;
    assert.ok(trigger,JSON.stringify({missing:d.name}));
    assert.ok(trigger.interactions[0].cases[0].actions[0].human.includes(target));
    const request=parsed.pages.find(p=>p.name===target);
    assert.equal(request.widgets.find(w=>w.type==='TextBox').name,plan.copy.codeLabel);
    const button=request.widgets.find(w=>w.name===plan.copy.submitText);
    assert.deepEqual(button.interactions[0].cases.map(c=>c.description),plan.screens.request.labels);
    assert.ok(parsed.pages.find(p=>p.name===plan.screens.receipt.titlePrefix+d.name).widgets.some(w=>w.text?.includes(d.place)));
  }
});

test('a different inventory at phone width needs no coordinates and preserves content and IDs when reordered',()=>{
  const p=load();
  p.title='邻里会议室';
  p.canvas=[390,900];
  p.devices=[
    {id:'cedar',name:'杉木讨论室',place:'市民中心二号门',time:'10:00–11:00',care:'离开时归还门卡。',code:'MT105'},
    {id:'pine',name:'松林活动室',place:'东侧电梯上三楼',time:'14:00–16:00',care:'桌椅移回原位。',code:'MT304'},
  ];
  const preserve=catalogIntentToSpec(p).pages.map(x=>x.id).sort();
  p.devices.reverse();
  const spec=catalogIntentToSpec(p);
  assert.deepEqual(spec.pages.map(x=>x.id).sort(),preserve);
  const built=generatePrototype({spec,output:join(temp,'different.rp'),cwd:temp,
    nativeHandoff:'strict',verifyMode:'fast',compact:false});
  assert.equal(built.status,'completed',JSON.stringify(built.diagnostics ?? built));
  const rp=readRp(readFileSync(built.output));
  assert.ok(rp.pages[0].widgets.some(w=>w.name==='预约 松林活动室' && w.w>=44 && w.h>=44));
  assert.equal(rp.counts.pages,5);
  assert.ok(!rp.pages.some(p=>p.name.includes('便携投影仪')));
});

test('route conflicts, missing copy, unsupported semantics and ambiguous identifiers fail closed',()=>{
  for (const mutate of [
    p=>{p.devices[1].id=p.devices[0].id;},
    p=>{p.navigation.receipt='receipt';},
    p=>{p.navigation.codeMatch='contains';},
    p=>{delete p.copy.feedbackName;},
    p=>{p.screens.request.labels[0]=p.screens.request.labels[1];},
  ]) {
    const p=load(); mutate(p);
    assert.throws(()=>catalogIntentToSpec(p),e=>e.code==='E_CATALOG_INTENT' && Boolean(e.path));
  }
});

test('a fresh native graph build matches the cached package path on the unseen night school plan',()=>{
  const plan=JSON.parse(readFileSync(new URL('../benchmarks/native-handoff/held-out-night-school.json',import.meta.url)));
  const spec=catalogIntentToSpec(plan);
  const render=noCache=>{
    const built=generatePrototype({spec,output:join(temp,`night-${noCache}.rp`),cwd:temp,
      noCache,nativeHandoff:'strict',verifyMode:'fast',compact:false});
    assert.equal(built.status,'completed',JSON.stringify(built.diagnostics ?? built));
    const report=JSON.parse(readFileSync(`${temp}/night-${noCache}.assets/build-report.json`));
    assert.equal(report.nativeAssembly,noCache?'shared-graph':'package-merge');
    assert.equal(built.editorHandoff.cases,36);
    assert.ok(report.sourceMap.every(s=>s.native.length===1&&s.native[0].guid));
    const summary=readRp(readFileSync(built.output),{includeUsage:true});
    assert.equal(summary.counts.danglingRefs,0);
    assert.deepEqual(summary.problems,[]);
    return summary.pages.map(p=>({ name:p.name, widgets:p.widgets.map(w=>({
      name:w.name,type:w.type,x:w.x,y:w.y,w:w.w,h:w.h,text:w.text,
      interactions:w.interactions?.map(e=>e.cases.map(c=>[c.description,
        c.conditions?.map(c=>c.human),c.actions?.map(a=>a.human)])),
    }))}));
  };
  assert.deepEqual(render(true),render(false));
});

test('business words flow through catalog, controls and receipts and focus belongs to the input',()=>{
  const plan=JSON.parse(readFileSync(new URL('../benchmarks/native-handoff/frozen-night-school-design.json',import.meta.url)));
  const spec=catalogIntentToSpec(plan);
  const built=generatePrototype({spec,output:join(temp,'spoken.rp'),cwd:temp,
    noCache:true,nativeHandoff:'strict',verifyMode:'fast',compact:false});
  assert.equal(built.status,'completed',JSON.stringify(built.diagnostics ?? built));
  const file=readFileSync(built.output), summary=readRp(file);
  const names=summary.pages.flatMap(p=>p.widgets.map(w=>[w.name,w.text].join(' ')));
  assert.ok(names.some(name=>name.includes('去签到 · 水墨里的夜市')));
  assert.ok(names.some(name=>name.includes('教室')));
  assert.ok(names.some(name=>name.includes('开课时间')));
  assert.ok(!names.some(name=>/器材|领取点|可领取时段|预约/.test(name)));
  const namesInList=summary.pages[0].widgets.filter(w=>w.name?.startsWith('去签到 · '));
  assert.equal(namesInList.length,6);
  assert.equal(new Set(namesInList.map(w=>w.x)).size,1,'use one scannable action column on the mid-width list');
  const request=summary.pages.find(p=>p.name==='签到 · 水墨里的夜市');
  const input=request.widgets.find(w=>w.name==='签到口令');
  assert.equal(input.type,'TextBox');
  const hint=request.widgets.find(w=>w.name==='签到口令说明');
  const feedback=request.widgets.find(w=>w.name==='签到口令提示');
  assert.ok(hint.y+hint.h<=input.y && input.y+input.h<=feedback.y,'show help before typing and feedback immediately after the input');
  assert.ok(!request.widgets.some(w=>w.name==='签到口令_外框'));
  const graph=parsePayload(readRecords(file)[request.record]);
  const widget=graph.objects.get(input.id);
  const style=graph.objects.get(field(widget.body,'MyStyle').value);
  const property=(style,key)=>field(field(style.body,'PropList').items
    .find(p=>(field(p,'DOAName').value&0x3fffffff)===key),'Value');
  const focused=graph.objects.get(field(property(style,21),'Focused').value);
  assert.equal(focused.className,'Axure:Style');
  assert.equal(property(focused,15).value,2);
  assert.equal((field(property(focused,8),'fill-color').value>>>0),0xffc6fa83);
});

test('a physical handoff and a simple confirmation keep the same native logic with different visual hierarchy', () => {
  const plan = load();
  plan.canvas = [390, 780];
  plan.devices = [plan.devices[1]];
  const standard = catalogIntentToSpec(plan);
  plan.visual.receiptStyle = 'handoff';
  const handoff = catalogIntentToSpec(plan);
  const toDesign = (spec, label) => {
    const built = generatePrototype({ spec, output: join(temp, `${label}.rp`), cwd: temp,
      noCache: true, nativeHandoff: 'strict', verifyMode: 'fast' });
    assert.equal(built.status, 'completed', JSON.stringify(built.diagnostics));
    return readRp(readFileSync(built.output), { includeUsage: true });
  };
  const plain = toDesign(standard, 'plain-confirmation');
  const ticket = toDesign(handoff, 'physical-handoff');
  const pick = (page, name) => page.widgets.find(w => w.name === name);
  assert.equal(plain.counts.interactions, ticket.counts.interactions);
  assert.ok(!pick(plain.pages[2], '凭证与详情的分隔线'));
  assert.ok(pick(ticket.pages[2], '凭证与详情的分隔线'));
  const form = ticket.pages[1];
  const field = pick(form, plan.copy.codeLabel);
  const feedback = pick(form, plan.copy.feedbackName);
  const primary = pick(form, plan.copy.submitText);
  const secondary = pick(form, plan.copy.returnText);
  assert.equal(field.type, 'TextBox');
  assert.ok(field.y + field.h <= feedback.y && feedback.y + feedback.h <= primary.y);
  assert.ok(primary.y + primary.h <= secondary.y && primary.y + primary.h <= plan.canvas[1]);
  assert.deepEqual(primary.interactions[0].cases.map(c => c.description), plan.screens.request.labels);
});
