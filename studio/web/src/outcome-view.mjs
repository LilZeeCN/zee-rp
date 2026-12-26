import { RustCanvasEngine } from './wasm-bridge.mjs';
import { GpuCanvasRenderer } from './gpu-canvas.mjs';

export function clickTargets(page,ids=[]){
  if(!page)return [];
  const owners=new Set(ids);
  for(const node of page.nodes.slice().reverse())if(owners.has(node.id)&&node.parentId)owners.add(node.parentId);
  const targets=page.nodes.filter(n=>n.visible!==false&&n.on?.click);
  // Prefer the selected object. Otherwise surface multi-outcome interactions first.
  const score=n=>owners.has(n.id)?4:JSON.stringify(n.on.click).includes('"cases"')?3:
    [].concat(n.on.click).some(a=>a?.type==='set-variable')?2:1;
  return targets.map(node=>({node,selected:owners.has(node.id),rank:score(node)})).sort((a,b)=>b.rank-a.rank);
}

export function createOutcomeView({state,esc,label,dispatchCommands,toast}){
  const root=document.getElementById('outcomes'), $=s=>root.querySelector(s);
  let page,targets,target,plan,slots,optional,note,revision,controller,canvasEngine,painter,redraw;
  let view,holding=false,busy=false,zoom=1,saving=false;
  const button=(a,t,cls='')=>`<button type="button" data-op="${a}" class="${cls}">${esc(t)}</button>`;
  const option=(key,txt,on)=>`<option value="${esc(key)}" ${on?'selected':''}>${esc(txt)}</option>`;
  const fieldName=n=>{
    const title=label(n,page);
    if(n.name && n.name!==n.id || n.text)return title;
    const children=page.nodes.filter(c=>c.visible && c.text && c.x+c.w/2>=n.x && c.x+c.w/2<=n.x+n.w && c.y+c.h/2>=n.y && c.y+c.h/2<=n.y+n.h);
    return children[0]?.text||title;
  };
  const pinKey=()=>'zee-rp:outcomes:'+state.projectDir+':'+page.id;
  const readPin=()=>{try{return JSON.parse(localStorage.getItem(pinKey()))}catch{return null}};
  const samePage=()=>state.scene.pages.find(p=>p.id===page.id);
  const slot=index=>({index,steps:[],overrides:{}});
  const projected=result=>holding&&result.original?result.original:result;

  function bar(){
    const focused=targets.findIndex(t=>t.node.scopedId===target?.scopedId);
    return `<div class="oc-head">
      ${button('exit','‹　返回画布')}
      <span class="oc-page">${esc(page.name||page.id)}</span><span class="tb-sep"></span>
      <strong>${note?'候选稿影响':'结果对照'}</strong>
      <select aria-label="触发控件" id="oc-action">${targets.map(({node},i)=>option(i,fieldName(node),i===focused)).join('')}</select>
      <div class="oc-end">
        ${!note && readPin()?button('restore','恢复固定'):''}${!note?button('pin','固定到本机'):''}
        ${button('replay','↻　重演','primary')}
      </div>
    </div>`;
  }
  let dismiss;
  function message(text){
    const msg=$('.oc-msg');if(!msg)return;
    clearTimeout(dismiss);
    msg.hidden=false;msg.textContent=text;
    if(plan)dismiss=setTimeout(()=>msg.hidden=true,4200);
  }
  function open(proposal=null){
    if(state.mode==='preview'||!state.scene)return;
    note=proposal;
    page=state.scene.pages.find(p=>p.id===(note?.pageId||state.activePageId));
    if(!page)return;
    targets=clickTargets(page,state.selectedIds);
    if(!targets.length){
      toast('本页没有可展开的点击动作。可从其他页面选择带交互的控件。','warn');
      return;
    }
    target=targets[0].node;
    revision=state.appliedRevision;
    root.showModal();
    restart();
  }
  function restart(){
    view='pair';holding=false;zoom=1;optional='';plan=null;slots=null;
    root.innerHTML=bar()+'<p class="oc-msg">正在运行交互…</p>';
    load();
  }
  async function load(){
    controller?.abort();
    const req=controller=new AbortController();
    const body={pageId:page.id,targetId:target.scopedId,baseRevision:revision,optional,slots,proposalId:note?.proposalId,noteId:note?.id};
    busy=true;root.setAttribute('aria-busy','true');
    try{
      const [response,engine]=await Promise.all([
        fetch('/api/runtime/outcomes',{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'},signal:req.signal}),
        canvasEngine||RustCanvasEngine.load()
      ]);
      const data=await response.json();
      if(req!==controller||!root.open)return;
      if(!data.ok)throw Error(data.message||'无法运行该交互');
      if(!painter){
        canvasEngine=engine;
        painter=new GpuCanvasRenderer(document.createElement('canvas'),engine,queueDraw);
      }
      plan=data;
      if(!slots)slots=data.results.map(r=>slot(r.index));
      for (const [i,s] of slots.entries())s.target=data.samples[s.index].target;
      holding=false;
      render();
    }catch(e){
      if(req===controller&&!req.signal.aborted){
        if(plan){plan=null;slots=null;root.innerHTML=bar()+'<p class="oc-msg"></p>'}
        message(e.message);
      }
    }finally{
      if(req===controller){busy=false;root.removeAttribute('aria-busy')}
    }
  }
  function displaySlots(){
    const all=slots.map((_,i)=>i);
    if(view==='all')return all;
    // The two ends of a boolean product usually contrast empty and complete data.
    if(all.length<2)return [-1,...all];
    return [0,-1,all.length-1];
  }
  function sourceNode(i){
    const sample=plan.samples[slots[i].index];
    return page.nodes.find(n=>n.scopedId===sample.target)||target;
  }
  function shownSources(){
    return [...new Set(displaySlots().filter(i=>i>=0).map(sourceNode))];
  }
  function resultText(r){
    if(!r.page)return r.error||'无法执行';
    const vars=r.vars.map(([k,v])=>k+' = '+String(v)).join(' · ');
    const changed=r.changes.find(c=>c.visible&&c.label);
    const delta=changed?.label|| (r.changes.length?r.changes.length+' 项变化':'');
    return [r.page.name,delta,vars].filter(Boolean).join('  ·  ');
  }
  function sheet(i){
    const source=i===-1,r=source?null:projected(plan.results[i]);
    const p=source?page:r.page;
    const s=slots[i];
    const altered=!source&&!holding&&plan.results[i].changed;
    const sources=source?shownSources():[];
    const title=source?`<b><em>✎</em>${esc(sources.length>1?sources.length+' 个触发入口':fieldName(sources[0]))}</b><small>原稿</small>`:
      `<select data-slot="${i}" aria-label="更换输入或入口">${plan.samples.map((sample,k)=>option(k,sample.title,s.index===k)).join('')}</select>${button('reset:'+i,'↻')}`;
    if(!p)return `<section class="oc-sheet oc-failed" data-sheet="${i}"><header>${title}</header><p>${esc(r.error||'无法执行')}</p>${button('edit:'+i,'检查输入')}</section>`;
    const hint=source?(note?'当前设计':'点文字修改原稿'):resultText(r);
    const edit=source?'':button('edit:'+i,'详情 ↗');
    return `<section class="oc-sheet ${source?'oc-source':''} ${altered?'oc-changed':''}" data-sheet="${i}">
      <header title="${esc(source?page.name:plan.samples[s.index].title)}">${title}</header>
      <canvas data-slot-canvas="${i}" aria-label="${esc(p.name)}"></canvas>
      <footer><span title="${esc(hint)}">${altered?'<b>已改变 · </b>':''}${esc(hint)}</span>${edit}</footer></section>`;
  }
  function render(){
    const all=view==='all', more=plan.samples.length>4;
    const start=slots[0]?.index||0;
    const groups=Math.ceil(plan.samples.length/4);
    const seen=new Set(plan.results.flatMap(r=>r.branches||[]));
    const count=plan.results.filter(r=>r.changed).length;
    const type=plan.fields.length?'组输入':plan.samples.length>1?'个同去向入口':'个入口';
    root.innerHTML=bar()+`<div class="oc-controls">
      <span>${plan.samples.length} ${type}${plan.truncated?' · 已限量取样':''}${plan.branches?' · 本组命中 '+seen.size+'/'+(optional?plan.optional.find(x=>x.key===optional).spec.cases.length:plan.branches)+' 条分支':''}</span>
      ${note||optional?`<b>本组 ${count} 项改变</b>`:''}
      ${more?`<select id="oc-group" aria-label="结果分组">${Array.from({length:groups},(_,i)=>option(i,'第 '+(i+1)+' / '+groups+' 组',i===Math.floor(start/4))).join('')}</select>`:''}
      <div class="oc-end">${button('pair','原稿对照',all?'':'active')}${button('all',more?'本组结果':'全部结果',all?'active':'')}</div>
    </div><div class="oc-msg" role="status" hidden></div>
    <div class="oc-field"><div class="oc-stage"><svg class="oc-lines"></svg>${displaySlots().map(sheet).join('')}</div></div>
    <div class="oc-tools">
      ${!note && plan.optional.length?`<select id="oc-rule" aria-label="试改校验规则">${option('','原校验规则',!optional)}${plan.optional.map(o=>option(o.key,'试改为选填 · '+o.label,optional===o.key)).join('')}</select>`:''}
      ${note||optional?button('hold','按住看原结果　空格'):''}
      ${optional?button('apply','应用规则','primary'):''}
      ${button('minus','−')}${button('fit','适应')}${button('plus','＋')}
      <small>${note?'候选结果仅供审阅':optional?'试改尚未写入':'结果可继续操作 · 仅修改原稿时写入文档'}</small>
    </div>`;
    size();queueDraw();
  }
  function size(){
    const field=$('.oc-field');if(!field)return;
    const visible=displaySlots();
    const gap=Math.min(126,Math.max(32,field.clientWidth*(view==='all'?.024:.072)));
    const maxW=Math.max(212,(field.clientWidth-88-(visible.length-1)*gap)/visible.length);
    const maxH=Math.max(260,field.clientHeight-(innerHeight<=720?90:122));
    const stage=$('.oc-stage');stage.style.gap=gap+'px';
    for(const i of visible){
      const c=$('[data-slot-canvas="'+i+'"]');if(!c)continue;
      const b=i<0?page.board:projected(plan.results[i]).page.board;
      const z=Math.min(maxH/b.screenH,maxW/b.screenW)*zoom;
      c.style.width=z*b.screenW+'px';c.style.height=z*b.screenH+'px';
      c.parentElement.style.width=Math.max(Math.min(208,maxW),z*b.screenW)+'px';
      c.style.borderRadius=Math.min(24,(b.screenRadius||12)*z)+'px';
    }
    if(stage.scrollWidth>field.clientWidth)field.scrollLeft=(stage.scrollWidth-field.clientWidth)/2;
  }
  function queueDraw(){cancelAnimationFrame(redraw);redraw=requestAnimationFrame(paint)}
  function loadPage(p){
    canvasEngine.loadScene({pages:[p],revision,documentId:state.doc.documentId});
    canvasEngine.setArtboardPos(0,0,0);canvasEngine.setCamera(0,0,1);
    canvasEngine.setViewport(p.board.totalW,p.board.totalH,1);
  }
  function paint(){
    if(!root.open||!plan||!$('.oc-stage'))return;
    const stage=$('.oc-stage').getBoundingClientRect(),boxes=[];
    painter.theme=document.documentElement.dataset.theme;
    for(const i of displaySlots()){
      const c=$('[data-slot-canvas="'+i+'"]');if(!c)continue;
      const r=i<0?null:projected(plan.results[i]),p=r?r.page:page;
      loadPage(p);painter.drawThumbnail(0,p.board,c);
      const rect=c.getBoundingClientRect(),ctx=c.getContext('2d'),scale=c.width/p.board.screenW;
      const nodes=i<0?shownSources():p.nodes.filter(n=>n.visible&&r.changes.some(x=>x.id===n.id&&x.visible));
      ctx.scale(scale,scale);
      ctx.strokeStyle=i<0?'#2272ef':'#df722a';ctx.lineWidth=2/(rect.width/p.board.screenW);
      for(const n of nodes.slice(0,12))ctx.strokeRect(n.x-2,n.y-2,n.w+4,n.h+4);
      boxes.push({i,top:rect.top-stage.top,h:rect.height,x:rect.left-stage.left,end:rect.right-stage.left,y:rect.top-stage.top+(nodes[0]?(nodes[0].y+nodes[0].h/2)/p.board.screenH:.48)*rect.height});
    }
    const src=boxes.find(b=>b.i<0);
    $('.oc-lines').innerHTML=src?boxes.filter(b=>b!==src).map(b=>{
      const right=b.x>src.x, x=right?src.end:src.x,tx=right?b.x:b.end,m=(x+tx)/2;
      const trigger=sourceNode(b.i), y=src.top+(trigger.y+trigger.h/2)*src.h/page.board.screenH;
      return `<path d="M${x} ${y} C${m} ${y},${m} ${b.y},${tx} ${b.y} m${right?-7:7} -4 L${tx} ${b.y} l${right?-7:7} 4"/>`;
    }).join(''):'';
  }
  function form(title,body,submit){
    $('.oc-editor')?.remove();
    root.insertAdjacentHTML('beforeend',`<div class="oc-editor"><form><h3>${esc(title)}</h3>${body}<footer>${button('cancel','取消')}<button class="primary">确定</button></footer></form></div>`);
    const f=$('.oc-editor form');
    f.onsubmit=e=>{e.preventDefault();const data=new FormData(f);f.parentElement.remove();submit(data)};
    f.querySelector('input,textarea,select')?.focus();
  }
  function details(i){
    const s=slots[i],r=projected(plan.results[i]),sample=plan.samples[s.index];
    const values={...sample.values,...s.overrides};
    const inputs=plan.fields.map((f,k)=>`<label>${esc(f.label)}<input name="f${k}" value="${esc(values[f.key])}"></label>`).join('');
    form('输入与执行记录',`<p>${esc(sample.title)}</p>${inputs}<p>${esc(r.error||r.trail.join(' → '))}</p>
      <p>${esc(r.vars?.map(([key,v])=>key+' = '+v).join(' · '))}</p>
      <p>${esc(r.changes?.map(c=>(c.visible?'显示或更新 ':'隐藏 ')+c.label).join(' · '))}</p>
      ${plan.results[i].original?`<p>原结果　${esc(resultText(plan.results[i].original))}</p>`:''}
      ${inputs?'<small>更改输入后从触发控件重新执行。</small>':''}`,data=>{
      const next={};
      for(const [k,f] of plan.fields.entries()){
        const v=data.get('f'+k);
        next[f.key]=typeof values[f.key]==='number'?Number(v):typeof values[f.key]==='boolean'?v==='true':v;
      }
      if(inputs){s.overrides=next;s.steps=[];load()}
    });
  }
  async function write(command,title){
    if(saving||revision!==state.appliedRevision)return;
    saving=true;
    try{
      const response=await dispatchCommands([command],title);
      if(!response?.ok){message(response?.message||'修改失败');return}
      revision=state.appliedRevision;page=samePage();
      targets=clickTargets(page,state.selectedIds);
      target=targets.find(t=>t.node.id===target.id)?.node;
      if(!target){root.close();return;}
      if(command.type==='setInteraction')restart();else await load();
    }finally{saving=false}
  }
  function interact(c,e){
    const i=+c.dataset.slotCanvas,r=i<0?null:projected(plan.results[i]),p=r?r.page:page;
    const b=c.getBoundingClientRect(),x=(e.clientX-b.left)*p.board.screenW/b.width,y=(e.clientY-b.top)*p.board.screenH/b.height;
    loadPage(p);
    const hit=canvasEngine.hitTest(x+p.board.shellPad,y+p.board.shellPad,false,i>=0);
    const n=p.nodes.find(n=>n.scopedId===hit?.scopedId);
    if(!n)return;
    const advance=step=>{if(slots[i].steps.length>=32)return message('已达 32 步，请重演后继续');slots[i].steps.push(step);load()};
    if(i>=0){
      if(['input','combobox','listbox'].includes(n.type)){
        const options=n.options?.map(v=>typeof v==='object'?v.text??v.label??v.value:v);
        form(label(n,p),options?.length?`<select name="value">${options.map(v=>option(v,v,v===n.text)).join('')}</select>`:`<input name="value" value="${esc(n.text)}">`,d=>advance({type:'input',id:n.scopedId,value:d.get('value')}));
        return;
      }
      if(n.on?.click||['checkbox','radio'].includes(n.type))return advance({type:'click',id:n.scopedId});
    }
    if(note)return message('请回到批注面板审阅候选稿');
    const source=state.scene.pages.find(pg=>pg.id===p.id)?.nodes.find(l=>l.scopedId===n.scopedId);
    if(!source||source.locked||source.rowInstanceScope||!['button','label','paragraph','badge'].includes(source.type)||String(source.rawText||source.text).startsWith('=') || (i>=0 && source.text!==n.text)){
      message('请选中原稿中的静态文字。公式、实例值与运行时数据需在来源处修改。');return;
    }
    form('编辑原稿 · '+p.name,`<textarea rows="3" name="text">${esc(n.text)}</textarea><p>修改将写入原稿并重演当前结果，可在画布撤销。</p>`,
      d=>write({type:'setText',pageId:p.id,nodeId:source.scopedId,text:d.get('text'),autoSize:false},'从结果对照修改文字'));
  }
  function hold(value){
    if(holding===value||busy||saving||!root.open||!plan||(!optional&&!note))return;
    holding=value;
    for(const i of displaySlots())if(i>=0){
      const section=$('[data-sheet="'+i+'"]');
      if(section)section.outerHTML=sheet(i);
    }
    root.classList.toggle('before',holding);
    size();queueDraw();
  }
  root.addEventListener('change',e=>{
    if(busy||saving||holding)return;
    const el=e.target;
    if(el.id==='oc-action'){target=targets[+el.value].node;restart()}
    if(el.id==='oc-rule'){optional=el.value;slots.forEach(s=>s.steps=[]);load()}
    if(el.id==='oc-group'){slots=plan.samples.slice(+el.value*4,+el.value*4+4).map((_,i)=>slot(+el.value*4+i));load()}
    if(el.hasAttribute('data-slot')){slots[+el.dataset.slot]=slot(+el.value);load()}
  });
  root.addEventListener('click',e=>{
    const c=e.target.closest('canvas');
    const [op,k]=(e.target.closest('[data-op]')?.dataset.op||'').split(':');
    if(op==='exit'){root.close();return}
    if(op==='cancel'){$('.oc-editor')?.remove();return}
    if(busy||saving||holding)return;
    if(c)return interact(c,e);
    if(op==='restore'){
      const pin=readPin(),item=targets.find(x=>x.node.scopedId===pin?.target);
      if(!item||!Array.isArray(pin.slots)||!pin.slots.every(s=>s && Array.isArray(s.steps) && s.overrides))return message('固定的控件已失效');
      target=item.node;slots=pin.slots;view=pin.view;optional='';load();
    }
    if(!plan)return;
    if(op==='pin'){
      try{localStorage.setItem(pinKey(),JSON.stringify({target:target.scopedId,slots,view}));message('已固定当前输入和操作步骤。恢复时使用最新原稿。')}catch{message('浏览器禁止本机存储')}
    }
    if(op==='apply'){
      const trial=plan.optional.find(o=>o.key===optional);
      form('应用到原稿',`<p>${esc(trial.label)} 将改为选填。修改的是当前控件的点击校验，其他交互保持不变。</p>`,
        ()=>write({type:'setInteraction',nodeId:target.scopedId,pageId:page.id,event:'click',actions:trial.spec},'更新点击校验'));
    }
    if(op==='pair'||op==='all'){view=op;zoom=1;render()}
    if(op==='replay'||op==='reset'){slots?.forEach((s,i)=>{if(op==='replay'||i===+k)s.steps=[]});load()}
    if(op==='edit')details(+k);
    if(['plus','minus','fit'].includes(op)){zoom=op==='fit'?1:Math.max(.5,Math.min(4,zoom*(op==='plus'?1.2:1/1.2)));size();queueDraw()}
  });
  root.addEventListener('pointerdown',e=>{
    if(e.target.dataset.op==='hold'){e.target.setPointerCapture(e.pointerId);hold(true)}
  });
  root.addEventListener('lostpointercapture',()=>hold(false));
  window.addEventListener('keydown',e=>{
    if(root.open && (optional||note) && !$('.oc-editor') && e.code==='Space'&&!e.target.matches('input,textarea,select')){e.preventDefault();hold(true)}
  });
  window.addEventListener('keyup',e=>{if(e.code==='Space')hold(false)});
  window.addEventListener('blur',()=>hold(false));
  window.addEventListener('resize',()=>{if(root.open){size();queueDraw()}});
  root.addEventListener('cancel',e=>{if($('.oc-editor')){e.preventDefault();$('.oc-editor').remove()}});
  root.addEventListener('close',()=>{
    controller?.abort();controller=null;cancelAnimationFrame(redraw);holding=busy=false;root.classList.remove('before');root.innerHTML='';plan=null;
  });
  return {open,onRevision(){
    if(root.open&&!saving&&revision!==state.appliedRevision){root.close();toast('原稿已更新，请重新展开交互结果','warn')}
  }};
}
