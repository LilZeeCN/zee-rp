import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { generatePrototype } from '../scripts/mcp-tools.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { verifyOfficialPreview } from '../scripts/authoring-workflow.mjs';
import { nativeCheck } from '../scripts/native-check.mjs';
import { auditNativeHandoff } from '../scripts/interaction-lint.mjs';

const load=()=>JSON.parse(readFileSync(new URL('../examples/composition/podcast-quality-desk.json',import.meta.url)));
const click=target=>({action:'click',target}), page=page=>({action:'expect',expect:{page}});
const text=(target,text)=>({action:'expect',target,expect:{text}});
const fill=(target,value)=>({action:'fill',target,value});
const hold='尚缺片头音乐授权；授权补齐前不得送审。';
const enter=click('home/episodes_record_watch_action');
const steps=[
  page('待上线节目'),text('home/episodes_record_city_detail',hold),
  text('home/episodes_record_watch_deadline','今天 18:00 前完成'),
  text('home/episodes_record_watch_fact_runtime','成片时长 · 28:40'),
  click('home/episodes_record_coffee_action'),page('咖啡站复核说明'),click('coffee/back'),enter,page('深夜修表质检'),
  text('review/decision_audio_description','填写问题时间点，交给音频编辑检查。'),
  text('review/context_fact_runtime','28:40'),
  click('review/decision_pass'),page('质检通过'),click('passDone/back'),enter,
  click('review/decision_audio'),page('记录声音问题'),click('audioForm/submit'),
  text('audioForm/outcomeContext_fact_runtime','28:40'),
  text('audioForm/validation','请填写问题时间点。'),click('audioForm/cancel'),page('深夜修表质检'),
  click('review/decision_captions'),page('记录字幕问题'),click('captionsForm/submit'),
  text('captionsForm/validation','请填写需要改的字幕。'),fill('captionsForm/requirement','开场第一句话\n主持人自我介绍'),
  {action:'expect',target:'captionsForm/requirement',expect:{value:'开场第一句话\n主持人自我介绍'}},
  click('captionsForm/submit'),page('已记录字幕问题'),click('captionsDone/back'),enter,
  click('review/decision_audio'),fill('audioForm/requirement','12:40'),click('audioForm/submit'),
  page('已记录声音问题'),click('audioDone/back'),click('home/shift'),page('交班概况'),
  text('shift/episodes_group_ready_empty','本班没有待质检节目。'),
  text('shift/episodes_group_ready_handoff','两档节目等凭据，留给下一班跟进。'),
  text('shift/episodes_record_city_detail',hold),click('shift/back'),page('待上线节目'),
];
const proof=process.env.ZEE_PODCAST_PROOF;
const base=proof||mkdtempSync(join(tmpdir(),'zee-podcast-'));
test.after(()=>{if(!proof)rmSync(base,{recursive:true,force:true})});
for(const width of [390,1100]){
  test('podcast holdout: '+width+'px',{timeout:180000},async t => {
    const work=join(base,String(width));mkdirSync(work,{recursive:true});
    const spec=load();
    for (const p of spec.pages) p.canvas[0]=width;
    const timed = width === 1100 ? process.env.ZEE_PODCAST_TIMED_RP : null;
    const rp=timed||join(work,'design.rp');
    if(!timed) {
      const built=generatePrototype({spec,cwd:work,output:rp,overwrite:true});
      assert.equal(built.status,'completed',JSON.stringify(built.diagnostics??built));
      assert.equal(built.editorHandoff.status,'passed');
    }
    const doc=readRp(readFileSync(rp),{includeUsage:true});
    assert.equal(auditNativeHandoff(doc).status,'passed');
    const get=name=>doc.pages.find(p=>p.name===name).widgets;
    for(const [name,field,type] of [['深夜修表质检',null],['记录声音问题','问题时间点','TextBox'],['记录字幕问题','问题字幕','TextArea']])
      assert.deepEqual(get(name).filter(w=>['TextBox','TextArea'].includes(w.type)).map(w=>[w.name,w.type]),field?[[field,type]]:[]);
    const home=get('待上线节目'), shift=get('交班概况');
    assert.deepEqual(shift.filter(w=>w.interactions?.length).map(w=>w.name),['返回待上线节目']);
    for(const name of ['城市与风 S02E07说明','雨夜读稿 EP09说明','路灯来信 EP04说明']){
      const a=home.find(w=>w.name===name), b=shift.find(w=>w.name===name);
      assert.equal(a.text,b.text);
      assert.equal(a.x,b.x);
      assert.equal(a.width,b.width);
    }
    if(width===1100){
      const bounds=page=>{const p=get(page).find(w=>w.name==='答复时限');return [p.x,p.y,p.width,p.height]};
      assert.deepEqual(bounds('深夜修表质检'),bounds('记录声音问题'));
      assert.deepEqual(bounds('深夜修表质检'),bounds('记录字幕问题'));
    }
    if(process.env.ZEE_VERIFY_PODCAST_OFFICIAL==='1'){
      assert.equal((await nativeCheck(rp,{compile:true})).status,'accepted');
      const r=await verifyOfficialPreview({rp,cwd:work,engine:'official',steps,viewport:{width,height:900,dpr:1},timeoutMs:16000,
        proofDirectory:proof?join(work,'proof'):false});
      if(proof)writeFileSync(join(work,'replay.json'),JSON.stringify(r,null,2)+'\n');
      assert.equal(r.status,'completed',JSON.stringify(r.failedSteps?.length?r.failedSteps:r.diagnostics));
      assert.equal(r.passed,steps.length);
      t.diagnostic(r.passed+' official Axure checks');
    }
  });
}
test('handoff reads the canonical record, rejects an unresolved queue and filters actionable records',()=>{
  const spec=load(), source=spec.pages[0].composition.blocks[1];
  source.items[0].detail='更新后的授权跟进信息';
  source.items.find(r=>r.id==='watch').facts.find(f=>f.id==='runtime').text='33:10';
  const shift=spec.pages.find(p=>p.id==='shift');
  spec.pages.splice(spec.pages.indexOf(shift),1); spec.pages.unshift(shift);
  const rp=join(base,'shared.rp');
  assert.equal(generatePrototype({spec,cwd:base,output:rp,overwrite:true}).status,'completed');
  const doc=readRp(readFileSync(rp));
  for(const title of ['待上线节目','交班概况'])
    assert.equal(doc.pages.find(p=>p.name===title).widgets.find(w=>w.name==='城市与风 S02E07说明').text,'更新后的授权跟进信息');
  for(const title of ['深夜修表质检','记录声音问题','记录字幕问题'])
    assert.equal(doc.pages.find(p=>p.name===title).widgets.find(w=>w.name==='成片时长内容').text,'33:10');
  assert.ok(!doc.pages.find(p=>p.name==='交班概况').widgets.some(w=>w.name.includes('深夜修表')));
  shift.composition.blocks[0].queue='typo';
  assert.equal(generatePrototype({spec,cwd:base,output:join(base,'broken.rp'),overwrite:true}).status,'failed');
});

test('official preview resolves spaced labels in source even without a sidecar',
  {skip:process.env.ZEE_VERIFY_PODCAST_OFFICIAL!=='1',timeout:90000},async()=>{
    const work=join(base,'spaced-labels'); mkdirSync(work,{recursive:true});
    const button=(id,label,y)=>({id,type:'button',name:label,text:label,x:20,y,w:220,h:52,goto:'done'});
    const source={language:'rp/1',target:9,name:'标点定位回归',pages:[
      {id:'home',name:'首页',canvas:[420,720],root:{id:'root',type:'box',w:420,h:720,children:[
        button('open','前往  →',20),button('collision1','重放  →',100),button('collision2','重放    →',180),
      ]}},
      {id:'done',name:'已抵达',canvas:[420,720],root:{id:'doneRoot',type:'box',w:420,h:720,children:[
        {id:'title',type:'label',text:'已抵达',x:20,y:20,w:200,h:60},
      ]}},
    ]};
    const original=join(work,'source.json'), output=join(work,'with-map.rp'), rp=join(work,'without-map.rp');
    writeFileSync(original,JSON.stringify(source,null,2));
    const generated=generatePrototype({spec:source,cwd:work,output,overwrite:true});
    assert.equal(generated.status,'completed',JSON.stringify(generated.diagnostics??generated));
    copyFileSync(output,rp);
    const report=await verifyOfficialPreview({rp,source:original,cwd:work,engine:'official',viewport:{width:420,height:720},
      noCache:true,steps:[click('home/collision1'),page('首页'),click('home/open'),page('已抵达')]});
    assert.equal(report.passed,3,JSON.stringify(report.failedSteps));
    assert.equal(report.failedSteps.length,1);
    assert.equal(report.failedSteps[0].code,'E_PREVIEW_AMBIGUOUS');
  });
