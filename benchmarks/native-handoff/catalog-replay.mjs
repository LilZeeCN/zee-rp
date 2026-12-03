import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readRp } from '../../scripts/rp-read.mjs';
import { auditNativeHandoff } from '../../scripts/interaction-lint.mjs';
import { verifyOfficialPreview } from '../../scripts/authoring-workflow.mjs';
import { nativeCheck } from '../../scripts/native-check.mjs';

const [planPath, rpPath, log] = process.argv.slice(2);
const p=JSON.parse(readFileSync(planPath,'utf8'));
const rp=resolve(rpPath);
const to=(fmt,id)=>fmt.replace('{id}',id);
const home=p.screens.catalog.title;
const req=p.screens.request, receipt=p.screens.receipt;
const click=target=>({action:'click',target});
const fill=(target,value)=>({action:'fill',target,value});
const page=page=>({action:'expect',expect:{page}});
const msg=(target,text)=>({action:'expect',target,expect:{text}});
const steps=[];
for (const row of p.devices) {
  const open=p.navigation.initial+'/'+to(p.navigation.catalogOpener,row.id);
  const request=to(p.navigation.request,row.id);
  const done=to(p.navigation.receipt,row.id);
  steps.push(page(home),click(open),page(req.titlePrefix+row.name),
    click(request+'/'+req.backId),page(home),click(open),page(req.titlePrefix+row.name),
    click(request+'/'+req.submitId),msg(request+'/'+req.feedbackId,req.empty),
    fill(request+'/'+req.codeId,row.code.toLowerCase()),click(request+'/'+req.submitId),
    msg(request+'/'+req.feedbackId,req.wrong),fill(request+'/'+req.codeId,row.code),
    click(request+'/'+req.submitId),page(receipt.titlePrefix+row.name),
    click(done+'/'+receipt.resetId),page(home));
}
const structure=readRp(readFileSync(rp),{includeUsage:true,includeMasterWidgets:true});
const handoff=auditNativeHandoff(structure);
const counts={pages:structure.counts.pages,widgets:structure.counts.widgets,
  interactions:structure.counts.interactions,issues:structure.counts.problems+structure.counts.danglingRefs};
const official=await nativeCheck(rp,{compile:true});
const proof=await verifyOfficialPreview({rp,cwd:dirname(rp),engine:'official',steps,viewport:{width:p.canvas[0],height:p.canvas[1]},proofDirectory:false});
const reviewed={
  native:official.status, counts, handoff, officialBrowser:{ status:proof.status, passed:proof.passed, total:steps.length, failedSteps:proof.failedSteps, diagnostics:proof.diagnostics },
};
writeFileSync(log,JSON.stringify(reviewed,null,2)+'\n');
console.log(JSON.stringify(reviewed));
if (proof.status!=='completed' || official.status!=='accepted' || counts.issues!==0 || handoff.status!=='passed') process.exitCode=1;
