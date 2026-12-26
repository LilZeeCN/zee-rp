// Disposable projections of a document. No preview session, undo history or store is mutated.
import { StudioRuntimeSession } from './runtime.mjs';

const list = value => Array.isArray(value) ? value : value ? [value] : [];
const click = n => n?.on?.click ?? n?.interactions?.click ?? n?.onClick;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const name = n => (n.name !== n.id && n.name) || n.text || n.id;
function invalid(message) {
  throw Object.assign(new Error(message), { code: 'E_OUTCOME_INPUT', statusCode: 400 });
}
function destination(node) {
  return list(click(node)).find(a => ['link','navigate','openPage'].includes(a?.type))?.page;
}

// Only infer witnesses for simple comparisons. The runtime, never this parser, decides
// which branch fired. Complex predicates stay visible as unverified coverage.
function dimensions(page, spec, doc) {
  const fields = new Map();
  const cases = list(spec).flatMap(a => a?.cases || (a?.when || a?.if ? [a] : []));
  const expression = /(@|var\.)([\p{L}\w-]+)\s*(===?|!==?|>=?|<=?)\s*(?:'([^']*)'|"([^"]*)"|(-?\d+(?:\.\d+)?)|(true|false))/gu;
  for (const branch of cases) {
    const when = branch.when ?? branch.if ?? branch.condition;
    if (typeof when !== 'string') continue;
    for (const [,prefix,id,,sq,dq,num,flag] of when.matchAll(expression)) {
      const variable = prefix !== '@';
      const node = variable ? null : page.nodes.find(n => n.id === id && n.type === 'input');
      if (variable ? !Object.hasOwn(doc.variables || {},id) : !node) continue;
      const key = prefix + id;
      const initial = variable ? doc.variables[id]?.value ?? doc.variables[id] : node.text;
      const caption = node && page.nodes.filter(n=>n.visible && n.text && n.type==='label' && n.y+n.h<=node.y+1 && node.y-n.y-n.h<28 && n.x<node.x+node.w && n.x+n.w>node.x).sort((a,b)=>b.y-a.y)[0];
      const field = fields.get(key) || {key,id,variable,label: variable ? id : (node.name !== id && node.name) || caption?.text || node.placeholder || '输入框 '+(fields.size+1),values:[]};
      let values;
      if (num != null) values = [+num,+num+1,+num-1];
      else if (flag) values = [false,true];
      else {
        const value = sq ?? dq;
        values = [value, value === '' ? initial || '示例' : ''];
      }
      field.values = [...new Set([...field.values,...values.map(v=>variable?v:String(v))])];
      fields.set(key,field);
    }
  }
  return {fields:[...fields.values()],cases};
}

const clickEntries = page => page.nodes.filter(n => n.visible !== false && click(n));

// Execute at most one chunk per request so that a scan can be stopped between
// chunks. Separate entry points never inherit changes from earlier clicks.
export function checkEntries({doc,page,projectDir,offset=0}) {
  const entries=clickEntries(page);
  if (!Number.isInteger(offset) || offset<0 || offset>entries.length)invalid('入口位置无效');
  const runtime=new StudioRuntimeSession(doc,{projectDir});
  const rows=[];
  for(const node of entries.slice(offset,offset+16)){
    const identity={id:node.id,target:node.scopedId,label:name(node)};
    try {
      runtime.reset(page.id);
      const s=runtime.click(node.scopedId);
      rows.push({...identity,destination:s.activePageScene.name,executed:s.trace.at(-1)?.executed?.length||0});
    } catch(error) {
      rows.push({...identity,error:error.message,code:error.code||'E_RUNTIME'});
    }
  }
  return {rows,total:entries.length};
}

export function outcomePlan(doc, page, targetId) {
  const choices = clickEntries(page);
  const selected = choices.find(n => n.id === targetId || n.scopedId === targetId);
  if (!selected) invalid('当前页面找不到可用的点击动作，请重新选择控件');
  const spec = click(selected);
  const {fields,cases} = dimensions(page,spec,doc);
  // Enumerate exact products on small forms and spread samples across the full
  // product on large ones. Each row specifies every field, including the last.
  const size=fields.reduce((n,f)=>n*BigInt(f.values.length),1n);
  const truncated=size>16n;
  const samples=Array.from({length:truncated?16:Number(size)},(_,i)=>{
    let index=truncated ? BigInt(i)*(size-1n)/15n : BigInt(i);
    const values={};
    for(let j=fields.length-1;j>=0;j--){
      const f=fields[j],length=BigInt(f.values.length);
      values[f.key]=f.values[Number(index%length)];
      index/=length;
    }
    return {target:selected.scopedId,title:name(selected),values};
  });
  if (fields.length) {
    const emptyChecks = fields.length>1 && fields.every(f=>!f.variable && f.values.length===2 && f.values[0]==='');
    for (const row of samples) {
      if (emptyChecks) {
        const missing=fields.filter(f=>row.values[f.key]==='');
        row.title=missing.length===fields.length?'全部留空':missing.length?'未填 · '+missing.map(f=>f.label).join('、'):'全部已填';
        continue;
      }
      row.title = fields.filter(f=>Object.hasOwn(row.values,f.key)).map(f=>{
      const v=row.values[f.key];
      return f.label+' '+(v===''?'留空':!f.variable && f.values.length===2 && f.values[0]===''?'已填':v);
      }).join(' · ');
    }
  } else if (destination(selected)) {
    const others = choices.filter(n=>n!==selected && destination(n)===destination(selected));
    const writes = n => list(click(n)).filter(a=>a?.type==='set-variable');
    others.sort((a,b)=>Number(!writes(a).length)-Number(!writes(b).length));
    samples.push(...others.map(n=>({target:n.scopedId,title:name(n),values:{}})));
  }
  const optional = [];
  // Only offer a removable validation guard when every implicated branch is a
  // conjunction of empty-field tests with local show/hide effects and a fallback.
  const group = list(spec).length===1 && list(spec)[0]?.cases;
  if (Array.isArray(group) && group.at(-1)?.else && group.slice(0,-1).every(b=>typeof b.when==='string' &&
      b.when.replace(/^=/,'').split('&&').every(part=>/^\s*@[\p{L}\w-]+\s*==\s*(?:''|"")\s*$/u.test(part)) &&
      b.break!==false && Array.isArray(b.actions) && b.actions.every(a=>['show','hide'].includes(a.type)))) {
    for (const f of fields) {
      // Removing a joint guard alone could also make another field optional.
      if (!group.some(b=>b.when && !b.when.includes('&&') && b.when.replace(/^=/,'').split('==')[0].trim()===f.key)) continue;
      const kept = group.filter(b=>!b.when?.replace(/^=/,'').split('&&').some(part=>part.split('==')[0].trim()===f.key));
      if (kept.length!==group.length) optional.push({key:f.key,label:f.label,spec:{...list(spec)[0],cases:kept}});
    }
  }
  return {samples,fields,truncated,optional,branches:cases.length,selected};
}

function describeChange(before, after) {
  const properties = ['visible','text','checked','disabled','selected','state','x','y','w','h','fill','stroke','color','fontSize','opacity','src'];
  const changes = [];
  if (before.id === after.id) {
    const prior = new Map(before.nodes.map(n=>[n.scopedId,n]));
    for (const n of after.nodes) {
      const old = prior.get(n.scopedId);
      if (!old || properties.some(k=>n[k]!==old[k])) {
        if (n.visible || old?.visible) changes.push({id:n.id, visible:n.visible, label:n.text || name(n)});
      }
      prior.delete(n.scopedId);
    }
    for (const n of prior.values()) if(n.visible)changes.push({id:n.id,visible:false,label:name(n)});
  }
  return changes;
}

function run(runtime,pageId,sample,fields,steps) {
  let s = runtime.reset(pageId);
  for (const f of fields) {
    if (!Object.hasOwn(sample.values,f.key)) continue;
    const value=sample.values[f.key];
    if(f.variable)runtime.variables[f.id]=value;
    else runtime.setInput(f.id,String(value));
  }
  const initial=runtime.getState();
  const before=initial.activePageScene;
  s=runtime.click(sample.target);
  const branches=s.trace.at(-1)?.executed?.filter(a=>a.action==='condition' && a.matched && Number.isInteger(a.caseIndex)).map(a=>a.caseIndex) || [];
  const trail=[before.name,s.activePageScene.name];
  for (const step of steps) {
    if (!step || typeof step.id!=='string') invalid('回放动作缺少目标');
    if (step.type==='input') s=runtime.setInput(step.id,step.value);
    else if (step.type==='click') s=runtime.click(step.id);
    else invalid('仅支持点击与输入');
    trail.push(s.activePageScene.name);
  }
  const vars=Object.entries(s.variables).filter(([key,v])=>!same(v,initial.variables[key]) || fields.some(f=>f.variable&&f.id===key));
  const page=s.activePageScene;
  return {page,branches,trail,vars,changes:describeChange(before,page),
    // These are only used for comparing candidates, never serialized as full datasets.
    state:[s.variables,s.panelStates,s.checked,s.inputs,s.selectedOptions,s.datasets]};
}

export function evaluateOutcomes({doc,page,projectDir,body,proposalDoc}) {
  const plan=outcomePlan(doc,page,body.targetId);
  const {fields,optional,samples,selected,branches,truncated}=plan;
  let candidate=proposalDoc;
  const rt = new StudioRuntimeSession(doc,{projectDir});
  const adjustment=optional.find(o=>o.key===body.optional);
  if(body.optional && (!adjustment || candidate)) invalid('无法应用这条候选规则');
  if(adjustment){
    candidate=rt.docSnapshot;
    const entry=rt.findNodeEntry(page.id,selected.scopedId);
    if(!entry?.node?.on?.click)invalid('当前交互不能直接编辑');
    entry.node.on.click=adjustment.spec;
  }
  const other=candidate ? new StudioRuntimeSession(candidate,{projectDir}) : null;
  const base=adjustment ? new StudioRuntimeSession(doc,{projectDir}) : rt;
  const slots=body.slots || samples.slice(0,4).map((_,index)=>({index}));
  if(!Array.isArray(slots)||!slots.length||slots.length>4)invalid('一次最多同时对照四个结果');
  const results=slots.map(slot=>{
    if (!slot || typeof slot!=='object') invalid('情境无效');
    const {index,steps=[],overrides={}}=slot;
    if(!overrides || typeof overrides!=='object')invalid('输入值无效');
    if(!Number.isInteger(index)||!samples[index]||!Array.isArray(steps)||steps.length>32)invalid('情境或操作序列无效');
    if(slot.target && slot.target!==samples[index].target)invalid('触发入口已发生变化，请重新选择或固定');
    const sample={...samples[index],values:{...samples[index].values}};
    for(const f of fields)if(Object.hasOwn(overrides,f.key)){
      const v=overrides[f.key];
      if(!['number','boolean','string'].includes(typeof v)||String(v).length>2048)invalid('输入值无效');
      sample.values[f.key]=v;
    }
    const attempt=runtime=>{
      try{return run(runtime,page.id,sample,fields,steps)}
      catch(error){return {error:error.message,code:error.code||'E_RUNTIME'}}
    };
    const original=attempt(base);
    const next=other?attempt(other):original;
    const delta=other && original.page && next.page ? describeChange(original.page,next.page):[];
    const changed=!!other && (original.error!==next.error || original.page?.id!==next.page?.id ||
      delta.length>0 || !same(original.state,next.state) || !same(original.trail,next.trail));
    delete original.state;
    delete next.state;
    return {index,...next,changed,delta,original:other?original:undefined};
  });
  return {samples,fields,optional,branches,truncated,results};
}
