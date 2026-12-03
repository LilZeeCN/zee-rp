import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generatePrototype } from '../scripts/mcp-tools.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { verifyOfficialPreview } from '../scripts/authoring-workflow.mjs';
import { nativeCheck } from '../scripts/native-check.mjs';
import { auditNativeHandoff } from '../scripts/interaction-lint.mjs';

const spec = () => JSON.parse(readFileSync(new URL('../examples/composition/review-desk.json', import.meta.url)));
const itemId = (id) => 'queue_record_' + id + '_action';
const click = target => ({action:'click',target});
const fill = (target,value) => ({action:'fill',target,value});
const page = page => ({action:'expect',expect:{page}});
const text = (target,text) => ({action:'expect',target,expect:{text}});
const replay = [
  page('设备申请审核'), text('home/queue_group_ready_title','可审核 · 2'),
  text('home/queue_group_blocked_title','等补材料 · 2'), text('home/queue_group_done_title','已办结 · 1'),
  text('home/queue_record_lights_deadline','今天 15:00 前答复'),
  click('home/'+itemId('route')),page('导览牌领取许可'),
  text('permit/contextCard_deadline','明天开馆前答复'),click('permit/back'),
  click('home/'+itemId('lights')),page('舞台灯借用审核'),text('review/contextCard_deadline','今天 15:00 前答复'),
  click('review/sendback'),text('review/feedback','请先写明要补什么，再退回申请。'),
  fill('review/reason','请补充保管人姓名'),click('review/sendback'),page('已退回申请'),
  click('returned/back'),click('home/'+itemId('lights')),click('review/approve'),
  page('已通过申请'),click('approved/back'),click('home/empty'),page('此班次暂无待审'),
  text('empty/queue_group_ready_empty','当前没有可审核的申请。'),
  text('empty/queue_group_ready_handoff','还有两项等补材料，交给下一班跟进。'),
  text('empty/queue_group_blocked_title','等补材料 · 2'),
];

const proof = process.env.ZEE_DECISION_PROOF;
const root = proof || mkdtempSync(join(tmpdir(),'zee-decision-test-'));
test.after(() => { if (!proof) rmSync(root,{recursive:true,force:true}); });
for (const width of [390,1000]) {
  test('decision queue at '+width+': prioritizes work without fabricating actions', {timeout:180000}, async t => {
    const wd = join(root,String(width)); mkdirSync(wd,{recursive:true});
    const timed = width === 1000 ? process.env.ZEE_DECISION_TIMED_RP : null;
    const rp = timed || join(wd,'design.rp');
    const input=spec();
    for (const p of input.pages) p.canvas[0]=width;
    if (!timed) {
      const built=generatePrototype({spec:input,cwd:wd,output:rp,overwrite:true,compact:false});
      assert.equal(built.status,'completed',JSON.stringify(built.diagnostics??built));
      assert.equal(built.editorHandoff.status,'passed');
    }
    const doc=readRp(readFileSync(rp),{includeUsage:true});
    assert.equal(auditNativeHandoff(doc).status,'passed');
    assert.equal(doc.counts.problems,0);
    assert.equal(doc.counts.danglingRefs,0);
    const home=doc.pages.find(p=>p.name==='设备申请审核').widgets;
    const names = home.filter(w=>w.interactions?.length).map(w=>w.name);
    assert.deepEqual(names, ['开始审核 · 舞台灯借用','查看领取许可 · 导览牌取用','查看本班结束状态']);
    const y=name=>home.find(w=>w.name===name).y;
    const x=name=>home.find(w=>w.name===name).x;
    assert.ok(y('舞台灯借用标题') < y('导览牌取用标题'));
    if (width === 390) {
      assert.ok(y('导览牌取用标题') < y('帐篷领用标题'));
    } else {
      assert.ok(x('舞台灯借用标题') < x('帐篷领用标题'));
      assert.ok(y('帐篷领用标题') < y('导览牌取用标题')); // See the first blocker without scrolling.
    }
    assert.ok(y('音响借用标题') < y('展位桌椅标题'));
    const flow=doc.pages.find(p=>p.name==='舞台灯借用审核').widgets.find(w=>w.name==='退回补材料');
    assert.deepEqual(flow.interactions[0].cases.map(c=>c.description),[
      '未填写退回原因：提示补充','已写明原因：查看退回结果',
    ]);
    assert.ok(flow.interactions[0].cases[0].hasCondition);
    const empty=doc.pages.find(p=>p.name==='此班次暂无待审').widgets;
    assert.deepEqual(empty.filter(w=>w.interactions?.length).map(w=>w.name),['返回审核队列']);
    if (process.env.ZEE_VERIFY_DECISION_OFFICIAL==='1') {
      assert.equal((await nativeCheck(rp,{compile:true})).status,'accepted');
      const r=await verifyOfficialPreview({rp,cwd:wd,engine:'official',steps:replay,viewport:{width,height:900,dpr:1},
        timeoutMs:16000,proofDirectory:proof ? join(wd,'proof') : false});
      if(proof) writeFileSync(join(wd,'replay.json'),JSON.stringify(r,null,2)+'\n');
      assert.equal(r.status,'completed',JSON.stringify(r.failedSteps?.length ? r.failedSteps : r.diagnostics));
      assert.equal(r.passed,replay.length);
      t.diagnostic(r.passed+' independent official-browser checks');
    }
  });
}

test('reject duplicate records, missing routes, mock actions on blocked records and ambiguous status labels',()=>{
  const edits = [
    b => {b.items[1].id=b.items[0].id;},
    b => {delete b.items[1].link;},
    b => {b.items[0].action='现在办理';b.items[0].link='review';},
    b => {b.labels.done=b.labels.blocked;},
    b => {b.items[1].link='MissingPage';},
    b => {b.handoff='有待办时不能误报交班';},
  ];
  for (const [i,edit] of edits.entries()) {
    const input=spec(); edit(input.pages[0].composition.blocks[1]);
    assert.equal(generatePrototype({spec:input,cwd:root,output:join(root,'invalid-'+i+'.rp')}).status,'failed');
  }
});

test('one source drives queue and review even when the review precedes the queue', () => {
  const input=spec();
  input.pages.reverse();
  input.pages.find(p=>p.id==='home').composition.blocks[1].items.find(r=>r.id==='lights').deadline='今日 14:15 前答复';
  const rp=join(root,'changed-context.rp');
  const built=generatePrototype({spec:input,cwd:root,output:rp,overwrite:true});
  assert.equal(built.status,'completed',JSON.stringify(built.diagnostics??built));
  const native=readRp(readFileSync(rp),{includeUsage:true});
  for (const [p,name] of [['设备申请审核','舞台灯借用答复时限'],['舞台灯借用审核','答复时限']]) {
    const field=native.pages.find(v=>v.name===p).widgets.find(v=>v.name===name);
    assert.equal(field.text,'今日 14:15 前答复');
  }
  input.pages.find(p=>p.id==='review').composition.blocks[0].item='route';
  const invalid=generatePrototype({spec:input,cwd:root,output:join(root,'crossed-context.rp')});
  assert.equal(invalid.status,'failed');
});
