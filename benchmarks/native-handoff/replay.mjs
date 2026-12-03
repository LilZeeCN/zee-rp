import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readRp } from '../../scripts/rp-read.mjs';
import { auditNativeHandoff } from '../../scripts/interaction-lint.mjs';
import { verifyOfficialPreview } from '../../scripts/authoring-workflow.mjs';

const click = target => ({action:'click',target});
const fill = (target,value) => ({action:'fill',target,value});
const page = page => ({action:'expect',expect:{page}});
const text = (target,text) => ({action:'expect',target,expect:{text}});

// These cases are written from the briefs, not generated from either implementation.
const contracts={
  desk:[page('选择工作坊'),click('home/book'),text('home/feedback','请填写报名码'),fill('home/code','XXX'),
    click('home/book'),text('home/feedback','报名码不正确'),fill('home/code','INK24'),click('home/book'),
    page('预约成功'),click('receipt/back'),page('选择工作坊')],
  mobile:[page('车况确认'),click('start/ok'),page('本次已处理'),click('close/reset'),page('车况确认'),
    click('start/report'),page('故障描述'),click('issue/back'),page('车况确认'),click('start/report'),click('issue/send'),
    text('issue/feedback','请描述发现的问题'),fill('issue/detail','后灯不亮'),click('issue/send'),page('本次已处理')],
};
const root=resolve(process.argv[2] ?? '');
const result={note:'Time to emitted behavior-passing draft only. Not a visual blind review or timed human authoring.', runs:[]};
for (const [task,steps] of Object.entries(contracts)) {
  for (const lane of ['control','candidate']) {
    const run=join(root,`${lane}-${task}`);
    const t=JSON.parse(readFileSync(join(run,'timing.json'),'utf8'));
    const drafts=readdirSync(join(run,'drafts')).sort((a,b)=>Number(a)-Number(b));
    const trials=[];
    for (const stamp of drafts) {
      const wd=join(run,'drafts',stamp), rp=join(wd,'design.rp');
      const rpData=readRp(readFileSync(rp),{includeUsage:true,includeMasterWidgets:true});
      const project=JSON.parse(readFileSync(join(wd,'source.json'),'utf8'));
      const editor=auditNativeHandoff(rpData);
      const verification=await verifyOfficialPreview({rp,cwd:wd,steps,engine:'official',proofDirectory:false});
      writeFileSync(join(wd,'independent-review.json'),JSON.stringify({editor,verification},null,2)+'\n');
      const secs=(Number(stamp)-t.start)/1000;
      trials.push({secs, behavior: verification.status, passed:verification.passed, total:steps.length,
        editor:editor.status, editorFindings:editor.findings.map(f=>f.code),
        semanticPages: project.pages.filter(p=>p.composition).length,
        sourceBytes: Buffer.byteLength(JSON.stringify(project))});
    }
    const first=trials.find(x=>x.behavior==='completed' && x.passed===x.total);
    const firstEditable=trials.find(x=>x.behavior==='completed' && x.passed===x.total && x.editor==='passed');
    const entry={task,lane,firstBehaviorSeconds:first?.secs ?? null,firstEditorAndBehaviorSeconds:firstEditable?.secs ?? null,trials};
    console.log(JSON.stringify(entry));
    result.runs.push(entry);
  }
}
writeFileSync(join(root,'independent-summary.json'),JSON.stringify(result,null,2)+'\n');
