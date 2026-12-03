// Replay one captured draft/arm using actual official Axure browser events.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readRp } from '../../../scripts/rp-read.mjs';
import { auditNativeHandoff } from '../../../scripts/interaction-lint.mjs';
import { nativeCheck } from '../../../scripts/native-check.mjs';
import { verifyOfficialPreview } from '../../../scripts/authoring-workflow.mjs';

const [file, folder] = process.argv.slice(2).map(p => resolve(p));
mkdirSync(folder, { recursive: true });
const project = readRp(readFileSync(file), { includeUsage: true });
const handoff = auditNativeHandoff(project);
const loaded = await nativeCheck(file, { compile: true });
const expect = (target, text) => ({ action: 'expect', target, expect: { text } });
const page = name => ({ action: 'expect', expect: { page: name } });
const click = target => ({ action: 'click', target });
const fill = value => ({ action: 'fill', target: 'intake/reference', value });
const warmup = [page('报修登记')];
const recover = [
  click('intake/send'), expect('intake/feedback','请先填写取件号'),
  fill('fix72'), click('intake/send'), expect('intake/feedback','取件号不符，请核对纸质单'),
  { action:'expect',target:'intake/reference',expect:{value:'fix72'} },
];
const submit = [
  fill('Fix72'),click('intake/send'),page('登记结果'),
  expect('ticket/next','保留纸质单。请到一楼维修台交接器具。'),
];
async function run(width, steps, screenshot) {
  const {status,passed,failedSteps} = await verifyOfficialPreview({ rp:file,cwd:dirname(file),engine:'official',noCache:true,
    viewport:{width,height:840},proofDirectory:false,steps,...(screenshot ? {screenshot} : {})});
  return {status,passed,total:steps.length,failedSteps};
}
const widths = [];
for (const width of [390,880]) {
  const all = await run(width,[...warmup,...recover,...submit,click('ticket/back'),page('报修登记')]);
  let frames;
  if (process.env.ZEE_REFLOW_CAPTURE==='1' && all.status==='completed') {
    frames = {};
    for (const [state, steps] of [['form', warmup], ['wrong',[...warmup,...recover]], ['success',[...warmup,...recover,...submit]]]) {
      frames[state] = await run(width,steps,join(folder,`${width}-${state}.png`));
    }
  }
  widths.push({width,...all,...(frames ? {frames} : {})});
}
const proof = { native:loaded.status, handoff, widths };
writeFileSync(join(folder,'proof.json'), JSON.stringify(proof,null,2)+'\n');
console.log(JSON.stringify(proof));
if (loaded.status!=='accepted'||handoff.status!=='passed'||widths.some(r=>r.status!=='completed')) process.exitCode=1;
