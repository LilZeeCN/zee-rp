import assert from 'node:assert/strict';
import { readFileSync,writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { verifyOfficialPreview } from '../../../scripts/authoring-workflow.mjs';
import { nativeCheck } from '../../../scripts/native-check.mjs';
import { readRp } from '../../../scripts/rp-read.mjs';
import { auditNativeHandoff } from '../../../scripts/interaction-lint.mjs';

const [rp,source,out]=process.argv.slice(2).map(x=>resolve(x));
const click=target=>({action:'click',target}), page=page=>({action:'expect',expect:{page}});
const text=(target,text)=>({action:'expect',target,expect:{text}});
const fill=(target,value)=>({action:'fill',target,value});
const native = readRp(readFileSync(rp),{includeUsage:true});
const formId = (title, type, name) => {
  const matches=native.pages.find(p=>p.name===title).widgets.filter(w=>w.type===type&&w.name===name);
  assert.equal(matches.length,1);
  return {guid:matches[0].guid}; // A visual label and the actual field can share a name.
};
const captionField=formId('登记字幕问题','TextArea','问题字幕');
const audioField=formId('登记声音问题','TextBox','问题时间点');
const enter=click('queue/watch_entry'), note='尚缺片头音乐授权；授权补齐前不得送审。';
const steps=[
 page('待上线节目'),text('queue/city_note',note),click('queue/coffee_entry'),page('咖啡站复核说明'),click('coffee/back'),
 enter,page('深夜修表质检'),click('review/pass_action'),page('质检通过'),click('passed/queue_return'),enter,
 click('review/audio_action'),page('登记声音问题'),click('audio_form/submit'),
 text('audio_form/validation','请填写问题时间点。'),click('audio_form/cancel'),page('深夜修表质检'),
 click('review/captions_action'),page('登记字幕问题'),click('caption_form/submit'),
 text('caption_form/validation','请填写需要改的字幕。'),fill(captionField,'开场第一句话\n主持人自我介绍'),
 {action:'expect',target:captionField,expect:{value:'开场第一句话\n主持人自我介绍'}},
 click('caption_form/submit'),page('已记录字幕问题'),click('caption_result/queue_return'),
 enter,click('review/audio_action'),fill(audioField,'12:40'),click('audio_form/submit'),page('已记录声音问题'),
 click('audio_result/queue_return'),click('queue/handoff_nav'),page('交班概况'),
 text('handoff/empty_heading','本班没有待质检节目。'),text('handoff/empty_intro','两档节目等凭据，留给下一班跟进。'),
 text('handoff/city_note',note),click('handoff/back'),page('待上线节目'),
];
const accepted=await nativeCheck(rp,{compile:true});
const handoff=auditNativeHandoff(native);
const r=await verifyOfficialPreview({rp,source,cwd:dirname(rp),engine:'official',steps,viewport:{width:1100,height:900,dpr:1},noCache:true,timeoutMs:8000});
writeFileSync(out,JSON.stringify({accepted:accepted.status,handoff,r},null,2)+'\n');
console.log(JSON.stringify({native:accepted.status,handoff:handoff.status,official:r.status,passed:r.passed,total:steps.length,failed:r.failedSteps}));
assert.equal(accepted.status,'accepted');
assert.equal(handoff.status,'passed');
assert.equal(r.status,'completed');
