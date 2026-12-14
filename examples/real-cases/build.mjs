import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { generatePrototype } from '../../scripts/mcp-tools.mjs';
import { exportPrototype, verifyOfficialPreview } from '../../scripts/authoring-workflow.mjs';
import { JobManager } from '../../scripts/jobs.mjs';
import { inventory, inventoryAudit, inventoryFlows, inventoryViewport } from './inventory.mjs';

import { campus, campusAudit, campusFlows } from './campus.mjs';

const [caseId, directory, mode = 'build', stage = 'final', selectedFlow] = process.argv.slice(2);
if (!caseId || !directory) throw new Error('Usage: node examples/real-cases/build.mjs inventory <output> <build|verify|gui> <draft|final> [flow]');
const cwd = resolve(directory);
mkdirSync(cwd, {recursive:true});
const wrapFlows = (flows, viewport, page) => Object.fromEntries(Object.entries(flows).map(([name,steps])=>[name,{page,viewport,steps}]));
const cases = {campus:{spec:campus,flows:campusFlows,review:campusAudit},inventory:{spec:inventory,flows:wrapFlows(inventoryFlows,inventoryViewport,'inventory'),review:inventoryAudit}};
const cfg = cases[caseId];
if (!cfg) throw new Error('Unknown case: ' + caseId);
const file = name => join(cwd,name);
const save = (name, data) => writeFileSync(file(name), JSON.stringify(data,null,2)+'\n');
const rp = file(stage+'.rp'), html = file(stage+'-html'), source = file(stage+'.json');
if (mode === 'build') {
  save(stage+'.json', cfg.spec({draft:stage==='draft'}));
  const build = generatePrototype({source,output:rp,cwd,overwrite:true});
  save(stage+'-build.json',build);
  if (build.status !== 'completed') throw new Error(JSON.stringify(build.diagnostics));
  const result = await exportPrototype({rp,cwd,output:html});
  save(stage+'-export.json',result);
  if (result.status !== 'completed') throw new Error(JSON.stringify(result));
  console.log(stage,build.status,result.status,result.pageCount ?? '');
} else if (mode === 'verify') {
  for (const [id,scene] of Object.entries({...cfg.flows,review:cfg.review})) {
    if (selectedFlow && id!==selectedFlow) continue;
    const {steps,checks=[],...input}=scene;
    const report = await verifyOfficialPreview({html,...input,steps:[...steps,...checks],engine:'official',cwd,
      screenshot:file(stage+'-'+id+'.png'),failFast:true});
    save(stage+'-'+id+'-chrome.json',report);
    console.log(id,report.status,report.passed+'/'+report.total,JSON.stringify(report.failedStep ?? report.diagnostics));
    if (report.status!=='completed') process.exitCode=1;
  }
} else if (mode === 'gui') {
  const jobs = new JobManager();
  const report = await jobs.startRoundtrip({source:rp,output:file(caseId+'-RP9.rp'),cwd,version:9,wait:true});
  save('gui-roundtrip.json',report);
  console.log(report.status,JSON.stringify(report.validation));
  if (report.status!=='completed') process.exitCode=1;
} else throw new Error('Unknown mode: ' + mode);
