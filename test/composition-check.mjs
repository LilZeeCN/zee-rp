import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generatePrototype } from '../scripts/mcp-tools.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { verifyOfficialPreview } from '../scripts/authoring-workflow.mjs';
import { nativeCheck } from '../scripts/native-check.mjs';

const read = name => JSON.parse(readFileSync(new URL('../examples/composition/' + name + '.json', import.meta.url)));
const click = target => ({action:'click',target});
const fill = (target,value) => ({action:'fill',target,value});
const page = page => ({action:'expect',expect:{page}});
const text = (target,text) => ({action:'expect',target,expect:{text}});
const workshop = [page('选择工作坊'),click('home/book'),text('home/feedback','请填写报名码'),
  fill('home/code','XXX'),click('home/book'),text('home/feedback','报名码不正确'),
  fill('home/code','INK24'),click('home/book'),page('预约成功'),click('receipt/back'),page('选择工作坊')];
const ride = [page('车况确认'),click('start/ok'),page('本次已处理'),click('close/reset'),page('车况确认'),
  click('start/report'),page('故障描述'),click('issue/back'),page('车况确认'),click('start/report'),click('issue/send'),
  text('issue/feedback','请描述发现的问题'),fill('issue/detail','后灯不亮'),click('issue/send'),page('本次已处理')];
const configs = [
  ['workshop', workshop, '选择工作坊', '确认预约', '报名码', ['未填写：提示输入','报名码正确：完成预约','报名码无效：提示重试']],
  ['night-ride', ride, '故障描述', '提交报修', '故障描述', ['未填写故障：提示补充','已填写故障：完成处理']],
];
const proof = process.env.ZEE_COMPOSITION_PROOF;
const work = proof || mkdtempSync(join(tmpdir(),'zee-composition-'));
test.after(() => { if (!proof) rmSync(work,{recursive:true,force:true}); });

for (const [name, steps, pageName, buttonName, inputName, caseNames] of configs) {
  test(name + ': native editable controls, named cases and independent walkthrough', {timeout:180000}, async t => {
    const wd = join(work,name); mkdirSync(wd,{recursive:true});
    const rp = join(wd,'design.rp');
    const built = generatePrototype({spec:read(name),output:rp,cwd:wd,overwrite:true,compact:false});
    assert.equal(built.status,'completed',JSON.stringify(built.diagnostics ?? built));
    assert.equal(built.editorHandoff.status,'passed');
    const native = readRp(readFileSync(rp),{includeUsage:true});
    assert.equal(native.counts.problems,0);
    assert.equal(native.counts.danglingRefs,0);
    const widgets = native.pages.find(p => p.name === pageName).widgets;
    assert.equal(widgets.find(w => w.name === inputName)?.type,'TextBox');
    const cases = widgets.find(w => w.name === buttonName).interactions.find(e => e.event === 'OnClick').cases;
    assert.deepEqual(cases.map(c => c.description),caseNames);
    assert.ok(cases[0].hasCondition);
    assert.ok(!cases.some(c => c.usage?.expressions?.length));
    assert.ok(cases.flatMap(c => c.actions).some(a => a.className.endsWith('LinkWindowAction')));
    if (process.env.ZEE_VERIFY_COMPOSITION_OFFICIAL === '1') {
      assert.equal((await nativeCheck(rp,{compile:true})).status,'accepted');
      const r = await verifyOfficialPreview({rp,cwd:wd,engine:'official',steps,proofDirectory:proof ? join(wd,'proof') : false});
      if (proof) writeFileSync(join(wd,'replay.json'),JSON.stringify(r,null,2)+'\n');
      assert.equal(r.status,'completed',JSON.stringify(r.failedSteps ?? r.diagnostics));
      assert.equal(r.passed,steps.length);
      t.diagnostic(r.passed + ' independent official-browser checks');
    }
  });
}

test('the semantic path reports malformed routes and undefined feedback before writing a file', () => {
  const variants = [
    b => b.cases.reverse(),
    b => {b.cases[0].feedback.id='missing';},
    b => {b.cases[0].goto='missing';},
    b => {b.cases[0].unknown=true;},
    b => {delete b.cases;},
  ];
  for (const [i,change] of variants.entries()) {
    const s=read('workshop');
    change(s.pages[0].composition.blocks.find(b => b.id==='book'));
    const r=generatePrototype({spec:s,output:join(work,'invalid-'+i+'.rp'),cwd:work});
    assert.equal(r.status,'failed');
  }
});

test('strict native-handoff rejects a readable-looking source when emitted Axure uses a formula', () => {
  const spec=read('workshop');
  const action=spec.pages[0].composition.blocks.find(b=>b.id==='book');
  action.cases[0].when='=length(trim(@code)) == 0';
  const rp=join(work,'opaque.rp');
  const rejected=generatePrototype({spec,output:rp,cwd:work});
  assert.equal(rejected.stage,'native-handoff',JSON.stringify(rejected));
  assert.ok(rejected.diagnostics.some(d=>d.code==='E_HANDOFF_FORMULA_CONDITION'));
  assert.equal(existsSync(rp),false);
  const report=generatePrototype({spec,output:rp,cwd:work,nativeHandoff:'report'});
  assert.equal(report.status,'completed');
  assert.equal(report.editorHandoff.status,'needs-review');
  assert.ok(existsSync(rp));
});

test('native check state and text length stay editable, including a mixed Match All', {timeout: 180000}, async () => {
  const name='form-policy', wd=join(work,name);
  mkdirSync(wd,{recursive:true});
  const rp=join(wd,'design.rp');
  const spec=read('workshop');
  const list=spec.pages[0].composition.blocks;
  const idx=list.findIndex(x=>x.id==='book');
  list.splice(idx,0,{role:'native',id:'consent',node:{type:'checkbox',id:'consent',name:'确认参与',text:'确认参与',w:240,h:42}});
  const action=list.find(x=>x.id==='book');
  action.cases=[
    {label:'没有勾选：先确认参与',when:'=@consent == false',feedback:{id:'feedback',text:'请确认参与'}},
    {label:'已确认且报名码足够长：完成预约',when:'=@consent && 4 <= length(@code)',goto:'receipt'},
    {label:'报名码不够长：继续填写',else:true,feedback:{id:'feedback',text:'报名码至少四个字'}}
  ];
  const r=generatePrototype({spec,output:rp,cwd:wd,overwrite:true,compact:false});
  assert.equal(r.status,'completed',JSON.stringify(r.diagnostics ?? r));
  assert.equal(r.editorHandoff.status,'passed');
  if (process.env.ZEE_VERIFY_COMPOSITION_OFFICIAL==='1') {
    const steps=[fill('home/code','INK24'),click('home/book'),text('home/feedback','请确认参与'),
      click('home/consent'),fill('home/code','ING'),click('home/book'),text('home/feedback','报名码至少四个字'),
      fill('home/code','INK2'),click('home/book'),page('预约成功')];
    const result=await verifyOfficialPreview({rp,cwd:wd,engine:'official',steps,proofDirectory:proof ? join(wd,'proof') : false});
    if(proof) writeFileSync(join(wd,'replay.json'),JSON.stringify(result,null,2)+'\n');
    assert.equal(result.status,'completed',JSON.stringify(result.failedSteps ?? result.diagnostics));
    assert.equal(result.passed,steps.length);
  }
});

test('coordinate-free pages accept an independent state flow without a duplicate event', () => {
  const spec = read('night-ride');
  const flowPages={'待确认':'start','填写中':'issue','完成':'close'};
  const flowEvents={report:'start/report',normal:'start/ok',exit:'issue/back',send:'issue/send',reset:'close/reset'};
  for (const route of Object.values(flowEvents)) {
    const [page,block]=route.split('/');
    const button=spec.pages.find(p=>p.id===page).composition.blocks.find(b=>b.id===block);
    delete button.goto; delete button.cases;
  }
  spec.statecharts={ride:{initial:'待确认',states:Object.keys(flowPages),bind:{variable:'RideStage',pages:flowPages,events:flowEvents},
    transitions:[{from:'待确认',on:'report',to:'填写中',label:'开始报修'},
      {from:'待确认',on:'normal',to:'完成',label:'车辆无故障：结束检查'},
      {from:'填写中',on:'exit',to:'待确认',label:'取消上报：返回'},
      {from:'填写中',on:'send',to:'填写中',label:'没有描述：提示填写',guard:'=@detail == ""',
        actions:[{type:'set-text',target:'feedback',text:'请描述发现的问题'}]},
      {from:'填写中',on:'send',to:'完成',label:'已填写：完成处理',witness:{'issue/detail':'车灯不亮'}},
      {from:'完成',on:'reset',to:'待确认',label:'开始新一轮检查'}]}};
  const rp=join(work,'composable.rp');
  const built=generatePrototype({spec,output:rp,cwd:work});
  assert.equal(built.status,'completed',JSON.stringify(built.diagnostics ?? built));
  assert.equal(built.editorHandoff.status,'passed');
  assert.equal(built.flowVerification.ready,5);
  assert.equal(readRp(readFileSync(rp)).pages[0].widgets.find(w=>w.name==='上报故障').interactions.length,1);
});
