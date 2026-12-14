import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { generatePrototype } from '../../scripts/mcp-tools.mjs';
import { exportPrototype, verifyOfficialPreview } from '../../scripts/authoring-workflow.mjs';
import { JobManager } from '../../scripts/jobs.mjs';
import { inventory, inventoryAudit, inventoryFlows, inventoryViewport } from './inventory.mjs';
import { campus, campusFlows } from './campus.mjs';
import { showcase, showcaseChecks, showcaseFlow } from './showcase.mjs';
import { inventoryDesign, campusDesign, showcaseDesign } from './decisions.mjs';
import { click, expect, fill, key, text } from './authoring.mjs';

const [id, directory, phase = 'build', revision = 'v1', selected, run = ''] = process.argv.slice(2);
if (!id || !directory || !/^[a-z][a-z0-9-]*$/.test(revision)) {
  throw new Error('Usage: node examples/real-cases/build.mjs inventory|campus|showcase <output> build|gui|trial|final|replay|plan [revision] [flow]');
}
const cwd = resolve(directory);
mkdirSync(cwd, { recursive: true });
const screen = (page, viewport, steps) => ({ page, viewport, steps });
const fit = target => expect(target, { visible: true, textFits: true, inViewport: true });
const reach = target => expect(target, { visible: true, hitTarget: true, inViewport: true });
const center = (target,relative) => expect(target,{verticalCenter:{relative,tolerance:3}});

const cases = {
  inventory: {
    input:{spec:inventory(),design:inventoryDesign},
    flows:{
      ...Object.fromEntries(Object.entries(inventoryFlows).map(([name,steps]) => [name,screen('inventory',inventoryViewport,steps)])),
      confirm:inventoryAudit,
      droplist:screen('inventory',inventoryViewport,[
        expect('productCategory',{visible:false,enabled:false}),click('create'),
        expect('productCategory',{value:'电子产品',enabled:true,hitTarget:true,focused:false}),
        key('Tab'),expect('productCategory',{focused:true}),key('家'),
        expect('productCategory',{value:'家居用品',focused:true}),key('Tab'),expect('productCategory',{focused:false}),
        click('cancel'),expect('productCategory',{visible:false,enabled:false}),
      ]),
      edit:screen('inventory',inventoryViewport,[
        click('edit',1),expect('productName',{value:'便携蓝牙音箱',visible:true}),expect('stockQty',{value:'0',visible:true}),
      ]),
      filtered:screen('inventory',inventoryViewport,[
        fill('search','无线'),click('query'),text('product','无线静音鼠标',0),text('counts','显示 1 件  ·  已选 0 件'),
      ]),
      shade:screen('inventory',inventoryViewport,[
        click('create'),expect('dialogTitle',{visible:true}),{action:'click',target:'shade',dx:-430},
        expect('dialogTitle',{visible:false}),
      ]),
      longName:screen('inventory',inventoryViewport,[
        click('edit',4),fill('productName','再生纸方格线圈笔记本'.repeat(5).slice(0,48)),click('save'),
        expect('product',{textFits:true,inViewport:true},4),expect('sku',{inkGap:{after:'product',minimum:4}},4),
      ]),
      overview:screen('inventory',inventoryViewport,[
        fit('title'),fit('desc'),center('brand','mastheadSurface'),center('crumb','mastheadSurface'),center('account','mastheadSurface'),
        ...['nameHeader','categoryHeader','qtyHeader','actionHeader'].map(id=>center(id,'header')),
        reach('create'),reach('query'),expect('create',{vectorRendered:true}),expect('inventorySearchIcon',{vectorRendered:true,minWidth:14,minHeight:14}),
        expect('edit',{visible:true,hitTarget:true,inViewport:true},0),
        expect('product',{textFits:true,inViewport:true},4),expect('sku',{inkGap:{after:'product',minimum:4}},4),
      ]),
    },
  },
  campus:{
    input:{spec:campus(),design:campusDesign},
    flows:campusFlows,
  },
  showcase:{
    input:{director:showcase,design:showcaseDesign},
    flows:{cover:showcaseChecks,wide:{...showcaseChecks,viewport:{width:1440,height:900,dpr:1}},navigation:showcaseFlow},
  },
};
const cfg = cases[id];
if (!cfg) throw new Error('Unknown benchmark: ' + id);
const file = name => join(cwd, name);
const save = (name, data) => writeFileSync(file(name), JSON.stringify(data,null,2)+'\n');
const rp = file('authored-' + revision + '.rp');
const finalRp = file((id === 'inventory' ? 'final' : id) + '-' + revision + '.rp');
const guiPath = file('gui-' + revision + '.json');
const trialHtml = file('trial-' + revision + '-html');
const finalHtml = file('official-' + revision);
const baseline = rp + '.baseline.json';

async function replay(workingRp, html, prefix, expectedRpSha256) {
  const summary = [];
  for (const [flow,scene] of Object.entries(cfg.flows)) {
    if (selected && selected !== flow) continue;
    const { steps, checks = [], ...input } = scene;
    const image = file(prefix + '-' + flow + '.png');
    const report = await verifyOfficialPreview({html,...input,steps:[...steps,...checks],engine:'official',cwd,
      ...(expectedRpSha256 ? {rp:workingRp,expectedRpSha256} : {}),
      screenshot:image,failFast:true,noCache:true});
    save(prefix + '-' + flow + '.json',report);
    const passed = report.status === 'completed' && report.verification.behaviorVerified
      && report.verification.browserLoaded && existsSync(image);
    summary.push({ flow, passed, steps:report.passed, total:report.total, finalFile:report.finalFile,
      report:prefix + '-' + flow + '.json', image:prefix + '-' + flow + '.png' });
    console.log(flow, passed, report.passed+'/'+report.total, JSON.stringify(report.failedStep ?? report.diagnostics?.[0] ?? ''));
  }
  if (selected && !summary.length) throw new Error('Unknown review flow: ' + selected);
  save(prefix + '-summary.json', { case:id, expectedRpSha256, passed:summary.length > 0 && summary.every(flow => flow.passed), summary });
  if (summary.some(flow => !flow.passed)) process.exitCode=1;
  return summary;
}

if (phase === 'plan') {
  save('replay-plan.json',cfg.flows);
} else if (phase === 'build') {
  const brief = {inventory:'桌面商品库存中继器管理',campus:'校聚校园活动 APP 与运营 Web 后台',showcase:'原创建筑摄影展展示页'}[id];
  const entry = generatePrototype({brief});
  if (entry.status !== 'needs-design-decisions') throw new Error('统一入口不可用');
  save('brief.json', entry);
  save('decision.json', cfg.input.design);
  save('authoring.json', cfg.input.director ?? cfg.input.spec);
  const build = generatePrototype({...cfg.input,output:rp,cwd,verifyMode:'fast'});
  save('build-' + revision + '.json',build);
  if (build.status !== 'completed') throw new Error(JSON.stringify(build.diagnostics));
  console.log('compiled',build.output,build.sha256,build.pages.length,JSON.stringify(build.counts));
} else if (phase === 'gui') {
  const jobs = new JobManager();
  const report = await jobs.startRoundtrip({source:rp,output:finalRp,cwd,version:9,wait:true});
  writeFileSync(guiPath,JSON.stringify(report,null,2)+'\n');
  console.log(report.status,JSON.stringify(report.validation),report.outputSha256,report.stderr);
  if (report.status !== 'completed') process.exitCode=1;
} else if (phase === 'trial') {
  if (!existsSync(trialHtml)) {
    const result = await exportPrototype({rp,baseline,cwd,output:trialHtml});
    save('trial-export-' + revision + '.json',result);
    if (result.status !== 'completed') throw new Error(JSON.stringify(result));
  }
  await replay(rp,trialHtml,'trial-' + revision + (run ? '-' + run : ''));
} else if (phase === 'final' || phase === 'replay') {
  const gui = JSON.parse(readFileSync(guiPath,'utf8'));
  if (gui.output !== finalRp || gui.host?.version !== 9 || gui.status !== 'completed' || !gui.outputSha256
      || !gui.validation?.structure || !gui.validation?.guiSaved || !gui.validation?.closed || !gui.validation?.reopened) {
    throw new Error('必须先取得这份 RP9 文件打开、保存、关闭、重开的证据。');
  }
  if (!existsSync(finalHtml)) {
    const result = await exportPrototype({rp:finalRp,baseline,cwd,output:finalHtml,expectedRpSha256:gui.outputSha256});
    save('official-export-' + revision + '.json',result);
    if (result.status !== 'completed') throw new Error(JSON.stringify(result));
  }
  const summary = await replay(finalRp,finalHtml,'official-' + revision + (run ? '-' + run : ''),gui.outputSha256);
  if (!selected && summary.every(flow => flow.passed)) {
    execFileSync('/usr/bin/zip',['-q','-r',file('official-' + revision + '.zip'),'official-' + revision],{cwd});
  }
} else throw new Error('Unknown phase: ' + phase);
