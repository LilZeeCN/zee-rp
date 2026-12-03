import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNotProtected, assertWritable } from './engine.mjs';
import { encodePayload, field, parsePayload, walkNodes } from './parse-payload.mjs';
import { encodeRecord, readRecords, replaceRecords } from './rp-records.mjs';
import { readRp } from './rp-read.mjs';
import { reuseNativePage } from './reuse-native-page.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const ids = graph => graph.roots.find(node=>node.tag===0x1e)?.values??[];
const packageId = graph => ids(graph)[(graph.roots.find(node=>node.tag===0x12)?.value??0)-1];
const isPageRecord = r=>['Axure:Page','Axure:PanelState'].includes(r.className);
const guid = /^[a-f0-9]{32}$/i;
const supportedSelector = new Set(['guid','name','text']);
const nameKey = x=>x.trim().replaceAll('_',' ').toLowerCase();

function only(value, allowed, label) {
  if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(k=>!allowed.includes(k)))
    throw new Error(label+' contains an unsupported field.');
}
function exact(list, predicate, label) {
  const values=list.filter(predicate);
  if(values.length!==1)throw new Error(label+' must be unique; matched '+values.length+'.');
  return values[0];
}
function pageByName(model,name) {return exact(model.pages,p=>p.name===name,'Page '+JSON.stringify(name));}
function widgetBySelector(page, selector){
  only(selector,[...supportedSelector],'Widget selector');
  const [key]=Object.keys(selector);
  if(Object.keys(selector).length!==1||typeof selector[key]!=='string'||!selector[key])throw new Error('Use one exact widget GUID, name or text.');
  return exact(page.widgets,w=>w[key]===(key==='guid'?selector[key].toLowerCase():selector[key]),
    'Widget '+JSON.stringify(selector)+' on '+page.name);
}
function verifyPlan(source,plan){
  only(plan,['pages','scenarios'],'Flow plan');
  if(!Array.isArray(plan.pages)||plan.pages.length<2||plan.pages.length>12)throw new Error('Choose 2–12 pages in a single project.');
  const from=new Set(),to=new Set();
  for(const item of plan.pages){
    only(item,['from','to','text'],'Page mapping');
    if(typeof item.from!=='string'||typeof item.to!=='string'||!item.from.trim()||!item.to.trim()||item.to.length>120)
      throw new Error('Each page needs a source name and a new unique name.');
    if(from.has(item.from)||to.has(nameKey(item.to))||source.pages.some(p=>nameKey(p.name)===nameKey(item.to)))
      throw new Error('Duplicate source or destination page: '+item.to);
    pageByName(source,item.from);from.add(item.from);to.add(nameKey(item.to));
    if(item.text!==undefined&&(!Array.isArray(item.text)||item.text.length>100))throw new Error('Invalid text overrides.');
  }
  if(plan.scenarios!==undefined&&(!Array.isArray(plan.scenarios)||plan.scenarios.length>20))throw new Error('Invalid flow scenario list.');
}
function remapDestinations(before, after, mappings) {
  const originalPackages=new Set(readRecords(before).filter(isPageRecord).map(r=>packageId(parsePayload(r))));
  if(originalPackages.has(undefined))throw new Error('Cannot establish the identity of all original page records.');
  const destinations=new Map(mappings.map(m=>[m.oldId,m]));
  const replacements=[],links=[];
  for(const record of readRecords(after).filter(isPageRecord)){
    const graph=parsePayload(record),table=ids(graph),owner=packageId(graph);
    if(!guid.test(owner??''))throw new Error('Cannot establish the native page identity.');
    if(originalPackages.has(owner))continue;
    const strings=[...record.strings];
    const counts=new Map();
    walkNodes(graph.roots,n=>{if(n.tag===3)counts.set(n.value,(counts.get(n.value)??0)+1);});
    let changed=false;
    // Only declared native page targets in cloned records. Do not rewrite
    // opaque actions, URL strings, original pages, or shared masters.
    for(const target of graph.objects.values()){
      if(target.className!=='Axure:InteractionTarget'||field(target.body,'target-type')?.value!==1)continue;
      const link=field(target.body,'target-page-id');
      if(link?.tag!==0x13||strings[link.values?.[0]-1]!=='Axure:Page')continue;
      const from=table[link.values[1]-1], map=destinations.get(from);
      if(!map)continue;
      let index=table.indexOf(map.newId);
      if(index<0){index=table.length;table.push(map.newId);}
      link.values[1]=index+1;
      const reference=field(target.body,'target-literal'),literal=graph.objects.get(reference?.value);
      const value=field(literal?.body??{},'value');
      // Axure stores a human-readable copy of the destination. Update that
      // only when the expression is a private literal for the same old page.
      if(reference?.tag===3&&counts.get(reference.value)===1&&literal?.className==='Axure:Expr:StringLiteral'&&value?.tag===8&&
          nameKey(value.text.replace(/\.html$/i,''))===nameKey(map.from)){
        let at=strings.indexOf(map.to);if(at<0){at=strings.length;strings.push(map.to);}
        value.value=at+1;value.text=map.to;
      }
      changed=true;links.push({record:record.index,from:map.from,to:map.to,targetId:target.id});
    }
    if(changed)replacements.push({record,raw:encodeRecord(record,strings,encodePayload(graph.roots))});
  }
  const bytes=replaceRecords(after,replacements);
  return {bytes,links};
}
function retainOriginal(before,after){
  const key=(b,r)=>r.className+':'+hash(b.subarray(r.offset,r.offset+r.compressedSize));
  const seen=new Map();
  for(const r of readRecords(after)){const k=key(after,r);seen.set(k,(seen.get(k)??0)+1);}
  let sum=0;
  for(const r of readRecords(before)){
    if(r.className==='Axure:DesignDocument')continue;
    const k=key(before,r);if(!seen.get(k))throw new Error('Original native record changed: '+r.index);
    seen.set(k,seen.get(k)-1);sum++;
  }
  return sum;
}
function scenariosFor(plan,before,after){
  const pages=new Map(plan.pages.map(p=>[p.from,p.to]));
  return (plan.scenarios??[]).map((s,i)=>{
    only(s,['name','start','steps','viewport'],'Scenario');
    let viewport;
    if(s.viewport!==undefined){
      only(s.viewport,['width','height'],'Scenario viewport');
      const {width,height}=s.viewport;
      if(!Number.isInteger(width)||!Number.isInteger(height)||width<320||width>2560||height<320||height>1800)
        throw new Error('Scenario viewport is out of range.');
      viewport={width,height,dpr:1};
    }
    if(!pages.has(s.start)||!Array.isArray(s.steps)||!s.steps.length||s.steps.length>100)throw new Error('Scenario must start at a selected source page and supply steps.');
    const steps=s.steps.map(step=>{
      only(step,['action','target','from','expect','ms'],'Scenario step');
      if(step.action==='wait'&&Object.keys(step).length===2&&Number.isInteger(step.ms)&&step.ms>=0&&step.ms<=30000)return {action:'wait',ms:step.ms};
      if(!['click','expect'].includes(step.action))throw new Error('Use click, expect or wait in a scenario.');
      let target;
      if(step.target!==undefined){
        const from=step.from??s.start;
        if(!pages.has(from))throw new Error('Scenario widget is not on a selected source page.');
        const source=widgetBySelector(pageByName(before,from),step.target);
        const clone=exact(pageByName(after,pages.get(from)).widgets,w=>w.id===source.id&&w.className===source.className,'Mapped widget #'+source.id);
        if(!guid.test(clone.guid??'')||clone.guid===source.guid)throw new Error('Cloned widget has no fresh native identity.');
        target={guid:clone.guid};
      }
      if(step.action==='click'&&target&&!step.expect)return {action:'click',target};
      if(step.action!=='expect')throw new Error('Click requires a widget target.');
      only(step.expect,['text','page','panelState','visible'],'Scenario expectation');
      const fields=Object.keys(step.expect);
      if(!fields.length||fields.some(k=>typeof step.expect[k]!== (k==='visible'?'boolean':'string'))||
          (!target&&(fields.length!==1||fields[0]!=='page')))throw new Error('Unsupported scenario expectation.');
      return {action:'expect',...(target?{target}:{}),expect:{...step.expect}};
    });
    if(!steps.some(x=>x.action==='expect'))throw new Error('A scenario must state an expected outcome.');
    return {name:typeof s.name==='string'?s.name.slice(0,150):'Scenario '+(i+1),page:pages.get(s.start),steps,viewport};
  });
}
function inspectStructure(before,after,flow){
  if(after.pages.length!==before.pages.length+flow.pages.length)throw new Error('Unexpected native page count.');
  for(const key of ['danglingRefs','sentinelSlotsNonZero','problems'])
    if(after.counts[key]!==0)throw new Error('Native structural check failed: '+key);
  for(const item of flow.pages){
    const a=pageByName(before,item.from),b=pageByName(after,item.to);
    for(const k of ['widgets','dynamicPanels','interactions','actions'])
      if(a.counts[k]!==b.counts[k])throw new Error('Copied page changed '+k+': '+item.to);
  }
}
const official = async input => (await import('./authoring-workflow.mjs')).verifyOfficialPreview(input);

export async function reuseNativeFlow({source,output,plan},{verify=official}={}){
  if(typeof source!=='string'||typeof output!=='string'||[source,output].some(x=>extname(x).toLowerCase()!=='.rp'))throw new Error('Provide an original .rp and an unused .rp output.');
  source=realpathSync(resolve(source));assertNotProtected(source);
  output=resolve(output);assertWritable(output);
  output=join(realpathSync(dirname(output)),basename(output));assertWritable(output);
  if(existsSync(output))throw new Error('Output already exists.');
  const bytes=readFileSync(source),before=readRp(bytes),inputHash=hash(bytes);
  verifyPlan(before,plan);
  const dir=mkdtempSync(join(dirname(output),'.zee-native-flow-'));
  try{
    let input=source;
    const mappings=[],nativePages=[];
    for(const [i,page] of plan.pages.entries()){
      const dest=join(dir,'cloned-'+i+'.rp');
      const info=await reuseNativePage({source:input,output:dest,existingPage:page.from,newPage:page.to,plan:{text:page.text??[]}});
      const next=readFileSync(dest),model=readRp(next),oldPage=pageByName(model,page.from),newPage=pageByName(model,page.to);
      const records=readRecords(next);
      const idFor = p => packageId(parsePayload(exact(records,r=>r.index===p.record&&r.className==='Axure:Page','Page record '+p.name)));
      const oldId=idFor(oldPage),newId=idFor(newPage);
      if(!guid.test(oldId??'')||!guid.test(newId??'')||oldId===newId)throw new Error('Missing or duplicated page GUID.');
      mappings.push({from:page.from,to:page.to,oldId,newId});
      nativePages.push({source:page.from,variant:page.to,ownedPanelStates:info.ownedPanelStates,overrides:info.overrides.length});
      input=dest;
    }
    const {bytes:finalBytes,links}=remapDestinations(bytes,readFileSync(input),mappings);
    const final=readRp(finalBytes);
    inspectStructure(before,final,plan);
    const evidence={originalRecordsByteIdentical:retainOriginal(bytes,finalBytes),originalSha256:inputHash};
    const candidate=join(dir,'flow.rp');writeFileSync(candidate,finalBytes,{flag:'wx'});
    const replays=[];
    for(const s of scenariosFor(plan,before,final)){
      const r=await verify({rp:candidate,engine:'official',page:s.page,steps:s.steps,viewport:s.viewport,cwd:dir,
        proofDirectory:join(dir,'proof-'+(replays.length+1))});
      if(r.status!=='completed'||r.engine!=='official'||r.passed!==s.steps.length||r.total!==s.steps.length)
        throw new Error('Official scenario failed: '+s.name+'; '+JSON.stringify(r.diagnostics?.slice(0,2)??r.message??r.status));
      replays.push({scenario:s.name,page:s.page,finalPage:r.final?.page??null,passed:r.passed,total:r.total});
    }
    if(hash(readFileSync(source))!==inputHash)throw new Error('Original project changed during assembly.');
    linkSync(candidate,output);
    return {status:'completed',output,version:final.version,pages:nativePages,internalLinksRebound:links,
      structure:evidence,preview:replays.length?{status:'passed',scenarios:replays}:{status:'not-requested'},
      shared:'同一工程内，沿用共享组件、样式、全局变量。没选中的页面和外部链接仍照原来的走。'};
  }finally{rmSync(dir,{recursive:true,force:true});}
}

export async function runReuseFlowCli(argv){
  const usage='zee-rp reuse-flow <原始.rp> <新副本.rp> --plan <流程.json>';
  if(!argv.length||argv[0]==='--help'||argv[0]==='-h'){console.log(usage);return;}
  if(argv.length!==4||argv[2]!=='--plan')throw new Error(usage);
  const planPath=realpathSync(resolve(argv[3]));assertNotProtected(planPath);
  const plan=JSON.parse(readFileSync(planPath,'utf8'));
  console.log(JSON.stringify(await reuseNativeFlow({source:argv[0],output:argv[1],plan}),null,2));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))runReuseFlowCli(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
