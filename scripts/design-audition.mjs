// Generate anonymous visual evidence from the actual editable RP, not a mockup.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { generatePrototype } from './mcp-tools.mjs';
import { nativeCheck } from './native-check.mjs';
import { exportPrototype, verifyOfficialPreview, captureOfficialHtmlScreenshot } from './authoring-workflow.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
export async function auditionDesign({ input, cwd, visualDirectory, label, page, viewport, steps, checkpoint }){
  if(typeof label!=='string'||!/^[a-z0-9-]+$/i.test(label)) throw new Error('Use an anonymous label');
  if(typeof page!=='string'||!page.trim()) throw new Error('Need a real initial page');
  if (!Array.isArray(steps)||!steps.some(s=>['click','fill','swipe','drag'].includes(s.action))||
      steps.at(-1)?.action!=='expect'||!steps.at(-1)?.expect||!Object.keys(steps.at(-1).expect).length) {
    throw new Error('Audition requires a real action and an asserted outcome');
  }
  if (!Number.isInteger(checkpoint)||checkpoint<1||checkpoint>steps.length||
      steps[checkpoint-1].action!=='expect'||!Object.keys(steps[checkpoint-1].expect??{}).length||
      !steps.slice(0,checkpoint).some(s=>['click','fill','swipe','drag'].includes(s.action))) {
    throw new Error('Visual checkpoint must follow an action and an assertion');
  }
  const work=resolve(cwd), frames=resolve(visualDirectory);
  if(work===frames||frames.startsWith(work+sep)||work.startsWith(frames+sep)) throw new Error('Keep private sources and identity separate from anonymous review images');
  mkdirSync(work);
  const rp=join(work,'design.rp');
  const start=performance.now();
  const built=generatePrototype({...input,cwd:work,output:rp,verifyMode:'fast',noCache:true,nativeHandoff:'strict'});
  const implementationMs=Number((performance.now()-start).toFixed(2));
  const fail=(phase,data)=>{throw new Error(phase+': '+JSON.stringify(data.failedSteps?.length?data.failedSteps:data.diagnostics??data));};
  if(built.status!=='completed'||built.editorHandoff?.status!=='passed') fail('native handoff',built);
  const valid=await nativeCheck(rp,{compile:true});
  if(valid.status!=='accepted') fail('Axure open/compile',valid);
  const html=await exportPrototype({rp,cwd:work,output:join(work,'official')});
  if(html.status!=='completed') fail('Axure export',html);
  const common={html:html.output,engine:'official',frame:'artboard',viewport,cwd:work,timeoutMs:12000,proofDirectory:false};
  const replay=await verifyOfficialPreview({...common,steps});
  writeFileSync(join(work,'replay.json'),JSON.stringify(replay,null,2)+'\n',{flag:'wx'});
  if(replay.status!=='completed'||replay.passed!==steps.length) fail('official replay',replay);
  // All writes outside the work folder happen only after native and full replay acceptance.
  const initial=label+'-initial.png', alternate=label+'-alternate.png';
  const result=await verifyOfficialPreview({...common,steps:steps.slice(0,checkpoint),screenshot:join(work,alternate)});
  if(result.status!=='completed'||result.passed!==checkpoint||!result.screenshot) fail('official checkpoint',result);
  const first=await captureOfficialHtmlScreenshot({htmlDir:html.output,outPng:join(work,initial),pageName:page,requirePage:true,viewport});
  const initialBytes=readFileSync(first), alternateBytes=readFileSync(result.screenshot);
  writeFileSync(join(frames,initial),initialBytes,{flag:'wx'});
  writeFileSync(join(frames,alternate),alternateBytes,{flag:'wx'});
  return {
    implementationMs, native:valid.status, editorHandoff:built.editorHandoff.status, officialChecks:replay.passed,
    rp, rpHash:hash(readFileSync(rp)), sourceHash:hash(JSON.stringify(input)),
    visual:{initial,alternate,initialHash:hash(initialBytes),alternateHash:hash(alternateBytes)},
  };
}
