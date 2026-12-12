// Search over editable content regions, not token/color sweeps. Whole regions
// move together; their children, text, controls and stable IDs stay authored.
import { buildNodeIndex, canonicalJson, nodeEvents, sha256 } from './document.mjs';
import { getDesignDecisions } from './design-decisions.mjs';
export const READING_ROLES = ['context','primary-fact','visual-evidence','primary-action','supporting'];
const FIXED = new Set(['navigation','tab-bar','status-bar','device-chrome','pinned']);
const aliases = new Map([
  ...READING_ROLES.map(s=>[s,s]),
  ['brand','context'],['masthead','context'],['title','context'],['heading','context'],
  ['key-fact','primary-fact'],['status','primary-fact'],['result','primary-fact'],
  ['proof','visual-evidence'],['figure','visual-evidence'],['data','visual-evidence'],
  ['action','primary-action'],['primary','primary-action'],
]);
const locked = node => node.locked || node.visible===false || node.hidden===true || FIXED.has(node.role)
  || ['tab-bar','nav-bar','spacer','divider','phone-shell'].includes(node.type)
  || node.anchor || node.fixed || Number.isFinite(node.bottom) || Number.isFinite(node.right)
  || node.when || node.controlledByMacro || node.componentSource;
const box = n => n?.type==='box' && n.layout==='column' && Array.isArray(n.children)
  && !n.locked && !n.componentSource && !n.controlledByMacro;
const key = (page,n) => page+'/'+n.id;
const selectable = node => typeof node.id==='string' && !locked(node);
const clickable = node => nodeEvents(node)?.click != null;
const asMove = (page,n,parent,index)=>({type:'reorderNode',nodeId:key(page,n),parentId:key(page,parent),toIndex:index});

function classify(children, resolved) {
  const explicit = new Map(children.flatMap(n=>aliases.has(n.role)?[[n.id,aliases.get(n.role)]]:[]));
  // No guesses from words in labels/IDs. Signals are only visible authored role,
  // behavior, material or a clear type-size distinction in the current draft.
  const find = (kind,predicate)=>children.filter(n=>explicit.get(n.id)===kind ||
    !explicit.has(n.id) && predicate(n));
  const action = find('primary-action', n=>clickable(n) && ['button','box','label','image'].includes(n.type));
  const evidence = find('visual-evidence',n=>['image','path','sparkline','repeater'].includes(n.type) ||
    n.type==='box' && Array.isArray(n.children) && n.children.length>=2
    && n.children.some(c=>['path','sparkline','image','repeater'].includes(c.type)
      || c.type==='box' && typeof c.fill==='string' && c.fill!=='#00000000'));
  let focus = find('primary-fact',()=>false);
  if (!focus.length) {
    const titles = children.filter(n=>!explicit.has(n.id) && !clickable(n) && ['label','paragraph'].includes(n.type)
        && (resolved.get(n.id)?.fontSize ?? 0)>=24)
      .sort((a,b)=>(resolved.get(b.id)?.fontSize ?? 0) - (resolved.get(a.id)?.fontSize ?? 0));
    if (titles[0] && (!titles[1] || resolved.get(titles[0].id).fontSize >= resolved.get(titles[1].id).fontSize * 1.23))
      focus=[titles[0]];
  }
  const context = find('context',()=>false);
  return {focus,evidence,action,context,explicit};
}

export function readingDirections(doc, scene, pageId) {
  const pg=doc.pages.find(p=>p.id===pageId), sp=scene.pages.find(p=>p.id===pageId);
  if(!pg||!sp) return {candidates:[],reason:'page-not-found'};
  const decisions=getDesignDecisions(doc,{scope:{kind:'page',pageId}});
  if(decisions.conflicts.length || decisions.effective.some(d=>['direction','layout'].includes(d.subject) && d.feedback?.source==='user'))
    return {candidates:[],reason:'user-direction-or-conflict',note:'尊重已选择的方向；不会自动换构图。可提交明确范围的候选。'};
  const index=buildNodeIndex(doc).byScopedId;
  const resolved=new Map(sp.nodes.filter(n=>n.visible).map(n=>[n.id,n]));
  const search=[pg.root];
  let host, bands, chosen;
  for (let n=0;n<search.length && n<64;n++) {
    const candidate=search[n];
    if(candidate.locked||candidate.controlledByMacro&&candidate.type!=='box' || candidate.componentSource) continue;
    if(box(candidate) && candidate.children.length>=3 && candidate.children.length<=20) {
      const slices=[];let run=[];
      for(const n of candidate.children){
        if(!selectable(n) || !resolved.has(n.id)) {
          if(run.length) slices.push(run);
          run=[];
        }else run.push(n);
      }
      if(run.length) slices.push(run);
      for (const s of slices) {
        if(s.length<3) continue;
        const c=classify(s,resolved);
        if(c.focus.length===1 && c.evidence.length && c.evidence.length<=3 && c.action.length<=1) {
          host=candidate; bands=s; chosen=c; break;
        }
      }
    }
    if(host) break;
    // Never descend into a form, component instance, repeater row or panel
    // state. Automatic exploration is of one ordinary reading scope only.
    if(['phone-shell','box'].includes(candidate.type)) search.push(...(candidate.children||[]));
  }
  if(!host)return {candidates:[],reason:'no-readable-regions',note:'未发现可安全比较的内容区。先给同一流式区的重点事实和图/证据分别标 role:primary-fact、role:visual-evidence；或提交自定义 candidates。'};
  const start=host.children.indexOf(bands[0]);
  const {focus,evidence,action,context}=chosen;
  const used=new Set([...focus,...evidence,...action,...context]);
  const rest=bands.filter(n=>!used.has(n));
  const baseline=bands.map(n=>n.id).join('/');
  const ids=new Set([baseline]);
  const out=[];
  const structure=(id,label,ordered,reason,tradeoff)=>{
    const signature=ordered.map(n=>n.id).join('/');
    if(ids.has(signature))return;
    ids.add(signature);
    out.push({id,label,designIntent:{reason,tradeoff,axes:['structure','reading-order']},
      commands:ordered.map((n,i)=>asMove(pg.id,n,host,start+i))});
  };
  structure('conclusion-first','先结论，再看证据',[...context,...focus,...evidence,...rest,...action],
    '先看到核心判断，再用原始证据确认。','读者先得到结论，细节后读。');
  structure('evidence-first','先看证据，再下结论',[...context,...evidence,...focus,...rest,...action],
    '核心判断紧接实际图形/材料，让读者先看到依据。','看到结论稍晚；适合必须自己辨认差别的任务。');
  if (action.length && [...focus,...action].every(n=>!n.componentSource && !n.on?.load)) {
    const mark='reading_'+sha256(canonicalJson([pg.id,host.id,...focus.map(n=>n.id),...action.map(n=>n.id)])).slice(0,12);
    if (!index.has(key(pg.id,{id:mark}))) {
      const group={id:mark,type:'box',name:'结论和对应操作',layout:'column',w:'fill',h:'hug',gap:8,
        fill:'#00000000',stroke:'#00000000',children:[]};
      const ordered=[...context,...evidence,...rest];
      const commands=[...ordered.map((n,i)=>asMove(pg.id,n,host,start+i)),
        {type:'addNode',pageId:pg.id,parentId:key(pg.id,host),index:start+ordered.length,node:group},
        ...[...focus,...action].map((n,i)=>asMove(pg.id,n,group,i))];
      out.push({id:'evidence-to-action',label:'证据 → 决策区',commands,
        designIntent:{reason:'把可执行判断与操作并为一个可移动的编辑区，证据保留自己的阅读顺序。',
          tradeoff:'可比较内容在前；动作是否仍在可达范围需要实测。',axes:['structure','reading-order','density']}});
    }
  }
  if (evidence.length>=2 && sp.board.screenW>=740
    && evidence.every(n=>['fill','hug',undefined].includes(n.w))) {
    const mark='reading_peer_'+sha256(canonicalJson([pg.id,host.id,...evidence.map(n=>n.id)])).slice(0,12);
    if(!index.has(key(pg.id,{id:mark}))){
      const group={id:mark,type:'box',name:'并列证据',layout:'row',w:'fill',h:'hug',gap:16,fill:'#00000000',children:[]};
      const ordered=[...context,...focus];
      const commands=[...ordered.map((n,i)=>asMove(pg.id,n,host,start+i)),
        {type:'addNode',pageId:pg.id,parentId:key(pg.id,host),index:start+ordered.length,node:group},
        ...evidence.flatMap((n,i)=>[asMove(pg.id,n,group,i),{type:'setProperties',nodeId:key(pg.id,n),properties:{w:'fill'}}])];
      out.unshift({id:'evidence-side-by-side',label:'并列查证',commands,designIntent:{
        reason:'将两组独立证据放在同一扫读区域；原始材料和动作不折叠。',tradeoff:'更窄的分栏需要检验长文本和图形。',axes:['structure','reading-order']}});
    }
  }
  return {candidates:out.slice(0,3),regionId:host.id,
    basis:{focus:focus.map(n=>n.id),evidence:evidence.map(n=>n.id),action:action.map(n=>n.id),
      explicitRoles:[...chosen.explicit.keys()]},reason:out.length?null:'current-order-already-represents-only-supported-structure'};
}
