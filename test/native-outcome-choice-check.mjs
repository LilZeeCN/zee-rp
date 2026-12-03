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

const read = () => JSON.parse(readFileSync(new URL('../examples/composition/review-decisions.json', import.meta.url)));
const click = target => ({action:'click',target});
const fill = (target,value) => ({action:'fill',target,value});
const page = page => ({action:'expect',expect:{page}});
const text = (target,text) => ({action:'expect',target,expect:{text}});
const outcomeSteps=[
  click('home/queue_record_lights_action'),page('舞台灯借用审核'),text('review/contextCard_deadline','今天 15:00 前答复'),
  click('review/decision_approve'),page('已通过申请'),click('approved/back'),
  click('home/queue_record_lights_action'),click('review/decision_sendback'),page('补充退回原因'),
  text('returnReason/outcomeContext_deadline','今天 15:00 前答复'),
  text('returnReason/requirement_hint','必填。写给申请人，说明缺哪些材料。'),
  click('returnReason/cancel'),page('舞台灯借用审核'),
  click('review/decision_sendback'),page('补充退回原因'),click('returnReason/submit'),
  text('returnReason/validation','请先写明要补什么，再退回申请。'),
  fill('returnReason/requirement','请补交保管人姓名'),click('returnReason/submit'),page('已退回申请'),
  click('returned/back'),page('设备申请审核'),
];
const proof=process.env.ZEE_OUTCOME_PROOF;
const work=proof||mkdtempSync(join(tmpdir(),'zee-outcome-'));
test.after(()=>{ if(!proof) rmSync(work,{recursive:true,force:true}); });
for(const width of [390,1000]) {
  test('choice determines its prerequisites at '+width+'px',{timeout:180000},async t=>{
    const wd=join(work,String(width)); mkdirSync(wd,{recursive:true});
    const input=read(); for(const p of input.pages) p.canvas[0]=width;
    const timed = width === 1000 ? process.env.ZEE_OUTCOME_TIMED_RP : null;
    const rp=timed||join(wd,'design.rp');
    if (!timed) {
      const built=generatePrototype({spec:input,cwd:wd,output:rp,overwrite:true,compact:false});
      assert.equal(built.status,'completed',JSON.stringify(built.diagnostics??built));
      assert.equal(built.editorHandoff.status,'passed');
    }
    const doc=readRp(readFileSync(rp),{includeUsage:true});
    assert.equal(auditNativeHandoff(doc).status,'passed');
    assert.equal(doc.counts.pages,input.pages.length+1);
    assert.equal(doc.counts.problems,0); assert.equal(doc.counts.danglingRefs,0);
    const decision=doc.pages.find(p=>p.name==='舞台灯借用审核').widgets;
    assert.equal(decision.filter(w=>w.type==='TextBox').length,0);
    assert.ok(decision.find(w=>w.name==='返回审核队列').y < decision.find(w=>w.name==='通过申请').y);
    for(const name of ['通过申请','退回补材料']) {
      const event=decision.find(w=>w.name===name).interactions[0];
      assert.equal(event.cases.length,1);
      assert.equal(event.cases[0].hasCondition,false);
      assert.ok(event.cases[0].actions[0].className.endsWith('LinkWindowAction'));
    }
    const formPage=doc.pages.find(p=>p.name==='补充退回原因');
    const activate=formPage.interactions.find(e=>e.event==='OnLoad');
    if(width===1000){
      assert.equal(activate.cases[0].description,'进入补资料页：定位到需要补充的材料');
      assert.ok(activate.cases[0].actions[0].className.endsWith('SetFocusOnWidgetAction'));
    }else assert.equal(activate,undefined);
    const form=formPage.widgets;
    assert.equal(form.find(w=>w.name==='需要补充的材料').type,'TextBox');
    assert.equal(form.find(w=>w.name==='答复时限').text,'今天 15:00 前答复');
    assert.ok(form.find(w=>w.name==='取消，返回审核').y < form.find(w=>w.name==='需要补充的材料').y);
    const cases=form.find(w=>w.name==='确认退回申请').interactions[0].cases;
    assert.deepEqual(cases.map(c=>c.description),['需要补充的材料未填写：提示补充','需要补充的材料已填写：确认退回申请']);
    assert.ok(cases[0].hasCondition);
    assert.ok(cases.every(c=>!c.usage?.expressions?.length));
    if(process.env.ZEE_VERIFY_OUTCOME_OFFICIAL==='1'){
      assert.equal((await nativeCheck(rp,{compile:true})).status,'accepted');
      const r=await verifyOfficialPreview({rp,cwd:wd,engine:'official',steps:outcomeSteps,viewport:{width,height:900,dpr:1},
        timeoutMs:16000,proofDirectory:proof?join(wd,'proof'):false});
      if(proof) writeFileSync(join(wd,'replay.json'),JSON.stringify(r,null,2)+'\n');
      assert.equal(r.status,'completed',JSON.stringify(r.failedSteps?.length?r.failedSteps:r.diagnostics));
      assert.equal(r.passed,outcomeSteps.length);
      t.diagnostic(r.passed+' official-player checks');
    }
  });
}
test('invalid outcome targets, cycles to the decision, and duplicate primary actions are rejected',()=>{
  const edits=[
    b=>{b.options[1].requireText.page='approved';},
    b=>{b.options[1].goto='review';},
    b=>{b.options[1].goto='typo';},
    b=>{b.options[1].style='primary';},
    b=>{b.options[1].id=b.options[0].id;},
  ];
  for(const [i,edit] of edits.entries()){
    const spec=read();edit(spec.pages.find(p=>p.id==='review').composition.blocks.find(b=>b.role==='decisionOutcomes'));
    const r=generatePrototype({spec,cwd:work,output:join(work,'invalid-'+i+'.rp')});
    assert.equal(r.status,'failed');
  }
});

test('an unrelated library check asks only for the matching exception details',{timeout:180000},async t=>{
  const wd=join(work,'library'); mkdirSync(wd,{recursive:true});
  const outcome=(id,label,details)=>({
    id,label,goto:id+'Done',...(details?{requireText:{
      page:id+'Details',title:details[0],label:details[1],missing:details[2],submit:'保存检查结果',cancel:'返回检查选项',
    }}:{}),
  });
  const primary=[
    outcome('shelved','已正常归架'),
    outcome('label','标签损坏',['记录标签损坏','图书条码','请填写图书条码']),
    outcome('location','货位不符',['记录货位不符','实际架位','请填写实际架位']),
  ];
  const pageSpec=(id,title,blocks)=>({id,name:title,canvas:[402,874],
    composition:{title,look:'paper',brand:'图书室 / 归架盘点',blocks}});
  const plan={language:'rp/1',target:9,name:'图书归架检查',pages:[
    pageSpec('check','图书归架检查',[
      {role:'lead',id:'lead',text:'按实物情况记录。正常项不要求补资料。'},
      {role:'decisionOutcomes',id:'choice',options:primary},
    ]),
    ...primary.map((o,i)=>pageSpec(o.goto,['归架完成','已记录标签损坏','已记录货位不符'][i],[
      {role:'action',id:'back',label:'检查下一本',goto:'check',style:'quiet'},
    ])),
  ]};
  const rp=join(wd,'design.rp'), built=generatePrototype({spec:plan,cwd:wd,output:rp,overwrite:true});
  assert.equal(built.status,'completed',JSON.stringify(built.diagnostics??built));
  assert.equal(built.editorHandoff.status,'passed');
  const native=readRp(readFileSync(rp),{includeUsage:true});
  for(const [title,name] of [['图书归架检查',null],['记录标签损坏','图书条码'],['记录货位不符','实际架位']]){
    const fields=native.pages.find(p=>p.name===title).widgets.filter(w=>w.type==='TextBox').map(w=>w.name);
    assert.deepEqual(fields,name?[name]:[]);
  }
  if(process.env.ZEE_VERIFY_OUTCOME_OFFICIAL==='1'){
    assert.equal((await nativeCheck(rp,{compile:true})).status,'accepted');
    const steps=[
      page('图书归架检查'),click('check/choice_shelved'),page('归架完成'),click('shelvedDone/back'),
      click('check/choice_label'),page('记录标签损坏'),click('labelDetails/submit'),
      text('labelDetails/validation','请填写图书条码'),click('labelDetails/cancel'),
      click('check/choice_location'),page('记录货位不符'),click('locationDetails/submit'),
      text('locationDetails/validation','请填写实际架位'),fill('locationDetails/requirement','C-3'),
      click('locationDetails/submit'),page('已记录货位不符'),click('locationDone/back'),
      click('check/choice_label'),fill('labelDetails/requirement','A9081'),click('labelDetails/submit'),page('已记录标签损坏'),
    ];
    const r=await verifyOfficialPreview({rp,cwd:wd,engine:'official',steps,viewport:{width:402,height:874,dpr:1},
      timeoutMs:16000,proofDirectory:proof?join(wd,'proof'):false});
    if(proof) writeFileSync(join(wd,'replay.json'),JSON.stringify(r,null,2)+'\n');
    assert.equal(r.status,'completed',JSON.stringify(r.failedSteps?.length?r.failedSteps:r.diagnostics));
    assert.equal(r.passed,steps.length);
    t.diagnostic(r.passed+' official-player checks in an unrelated task');
  }
});
