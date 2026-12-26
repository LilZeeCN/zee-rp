// A single page + layer index powers the outline, project overview and command palette.
const lower = s => String(s??'').trim().toLocaleLowerCase();
export function indexProject(scene,links,label){
  const pages=scene.pages.map((page,index)=>({
    index,page,title:page.name||page.id,search:lower([page.name,page.id,index+1].join(' ')),
    outgoing:new Set(),incoming:new Set(),actions:0,rows:page.nodes.filter(n=>n.type!=='phone-shell'&&!n.rowInstanceScope).map(n=>{
      const title=label(n,page);
      return {node:n,title,search:lower([title,n.name,n.id,n.text,n.placeholder,...Object.keys(n.on||{})].join(' '))};
    }),
  }));
  for(const {from,to} of links){
    if(!pages[from]||!pages[to]||from===to)continue;
    pages[from].outgoing.add(to);pages[to].incoming.add(from);pages[from].actions++;
  }
  // Rank entry points by distinct reachable neighbours, retaining the author order on ties.
  const ranked=pages.slice().sort((a,b)=>b.outgoing.size-a.outgoing.size||a.index-b.index);
  const featured=[pages[0],...ranked.filter(x=>x.index!==0)].filter(Boolean).slice(0,3);
  function search(text){
    const q=lower(text);
    const pageHits=[],nodeHits=[];
    for(const p of pages){
      if(!q||p.search.includes(q))pageHits.push(p);
      if(q)for(const row of p.rows)if(row.search.includes(q))nodeHits.push({...row,owner:p});
    }
    const score=x=>lower(x.title)===q?0:lower(x.title).startsWith(q)?1:2;
    if(q)for(const hits of [pageHits,nodeHits])hits.sort((a,b)=>score(a)-score(b));
    return {pageHits,nodeHits};
  }
  return {pages,featured,search};
}

export function createOverview({state,renderer,getIndex,go,esc}){
  const dialog=document.getElementById('project-atlas');
  let filter='all',query='',observer,raf,scan,picker;
  function stop(){scan?.controller.abort();scan=null}
  function report(){
    const box=dialog.querySelector('.atlas-report');
    if(!scan){box.hidden=true;return}
    const {checked,total,errors,empty,finished,failure}=scan;
    box.hidden=false;
    box.innerHTML=`<div><strong>${failure?'检查中断':finished?'检查完成':'正在检查'}　${checked} / ${total} 个入口</strong>
      <span>${errors.length} 个报错 · ${empty} 个未执行动作</span>
      <button data-stop>${finished||failure?'收起':'停止'}</button></div>
      <progress value="${checked}" max="${total||1}"></progress>
      <small>${esc(failure||'每次从页面初始状态单独点击。只检查运行时报错，未验证遮挡、所有条件和业务正确性。')}</small>
      ${errors.map(r=>`<button data-open="${r.index}" data-node="${esc(r.id)}"><b>${esc(r.title)}　›　${esc(r.label)}</b><span>${esc(r.code)} · ${esc(r.error)}</span>定位 ↗</button>`).join('')}`;
  }
  async function check(){
    stop();
    const pages=index().pages.map(p=>({...p,count:p.page.nodes.filter(n=>n.visible!==false && n.on?.click).length})).filter(p=>p.count);
    const baseRevision=state.appliedRevision;
    const job=scan={controller:new AbortController(),errors:[],empty:0,checked:0,total:pages.reduce((a,p)=>a+p.count,0),revision:baseRevision};
    report();
    dialog.querySelector('.atlas-body').scrollTop=0;
    try{
      for(const p of pages){
        let offset=0;
        do{
          const response=await fetch('/api/runtime/outcomes',{method:'POST',headers:{'Content-Type':'application/json'},signal:job.controller.signal,
            body:JSON.stringify({pageId:p.page.id,checkPage:true,baseRevision,offset})});
          const data=await response.json();
          if(job!==scan||job.controller.signal.aborted)return;
          if(!data.ok)throw Error(data.message||'检查请求失败');
          if(!offset)job.total+=data.total-p.count;
          for(const r of data.rows){
            if(r.error)job.errors.push({...r,index:p.index,title:p.title});
            else if(!r.executed)job.empty++;
          }
          job.checked+=data.rows.length;
          offset+=data.rows.length;
          report();
          if(offset>=data.total||!data.rows.length)break;
        }while(true);
      }
      job.finished=true;
    }catch(error){
      if(job!==scan || job.controller.signal.aborted)return;
      job.failure=error.message;
    }
    report();
  }
  const index=()=>getIndex();
  function draw(){
    if(!dialog.open)return;
    for(const c of dialog.querySelectorAll('canvas[data-visible]')){
      const i=Number(c.dataset.thumb);
      if(!index().pages[i]) continue;
      renderer.drawThumbnail(i,index().pages[i].page.board,c);
    }
  }
  function schedule(){cancelAnimationFrame(raf);raf=requestAnimationFrame(draw)}
  function render(){
    const {pages,featured,search}=index(),{pageHits,nodeHits}=search(query);
    const found=new Map(pageHits.map(p=>[p.index,{...p}]));
    for(const hit of nodeHits)if(!found.has(hit.owner.index))found.set(hit.owner.index,{...hit.owner,hit});
    const current=pages.find(p=>p.page.id===state.activePageId)||pages[0];
    const selected=[...found.values()].filter(p=>filter==='all'||(filter==='links'?(current.outgoing.has(p.index)||current.incoming.has(p.index)):filter==='interactive'?p.rows.some(r=>r.node.on?.click):p.page.board.screenW>=p.page.board.screenH));
    const thumb=p=>'<canvas data-thumb="'+p.index+'" aria-hidden="true"></canvas>';
    const row=p=>`<button data-open="${p.index}" ${p.hit?'data-node="'+esc(p.hit.node.id)+'"':''} class="${p===current||p.index===current.index?'current':''}">
      ${thumb(p)}<span><strong>${esc(p.title)}</strong><small>${p.hit?'图层 · '+esc(p.hit.title):String(p.index+1).padStart(2,'0')+'　'+p.incoming.size+' 来源 · '+p.outgoing.size+' 去向'}</small></span></button>`;
    dialog.querySelector('.atlas-body').innerHTML=`
      <section class="atlas-report" aria-live="polite" hidden></section>
      ${!picker && !query?'<div class="atlas-featured">'+featured.map((p,i)=>`<button data-open="${p.index}"><span>${i?'关联入口':'起始页'}</span><strong>${esc(p.title)}</strong><small>${p.outgoing.size} 个去向　↗</small>${thumb(p)}</button>`).join('')+'</div>':''}
      <div class="atlas-nav">${[['all','全部页面'],['links','与当前页相关'],['interactive','可交互'],['wide','横向画板']].map(([key,name])=>`<button data-filter="${key}" class="${key===filter?'active':''}">${name}</button>`).join('')}<span>${selected.length} / ${pages.length}</span></div>
      <div class="atlas-grid">${selected.map(row).join('')||'<p>没有匹配的页面或图层</p>'}</div>`;
    report();
    observer?.disconnect();
    observer=new IntersectionObserver(items=>{
      for(const item of items)item.target.toggleAttribute('data-visible',item.isIntersecting);
      schedule();
    },{root:dialog.querySelector('.atlas-body')});
    for(const c of dialog.querySelectorAll('canvas'))observer.observe(c);
  }
  dialog.addEventListener('click',e=>{
    const b=e.target.closest('button');if(!b)return;
    if(b.hasAttribute('data-check'))return check();
    if(b.hasAttribute('data-stop')){stop();report();return}
    if(b.dataset.filter){filter=b.dataset.filter;render();return;}
    dialog.close();
    if(b.dataset.open==null)return;
    const idx=Number(b.dataset.open);
    if(picker)picker.select(index().pages[idx].page);
    else go(idx,b.dataset.node);
  });
  dialog.addEventListener('close',()=>{stop();observer?.disconnect();cancelAnimationFrame(raf);dialog.innerHTML=''});
  function open(options=null){
    if(!state.scene||state.mode==='preview')return;
    filter='all';query='';picker=options;
    const subtitle=picker?'选择页面即保存，可撤销。其他交互动作保持不变。':state.scene.pages.length+' 个页面 · '+state.scene.pages.reduce((n,p)=>n+p.nodes.length,0).toLocaleString()+' 个节点';
    dialog.innerHTML=`<header><div><h2>${esc(picker?.title||state.doc.name||'项目总览')}</h2><small>${subtitle}</small></div>
      <input type="search" aria-label="搜索整个项目" placeholder="搜索页面、图层和文字"><button data-check title="使用各页初始状态逐个检查点击动作">检查点击交互</button><button title="关闭总览" class="close">×</button></header><div class="atlas-body"></div>`;
    const q=dialog.querySelector('input');
    dialog.querySelector('[data-check]').hidden=!!picker;
    q.oninput=()=>{query=q.value.trim();render()};
    q.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)dialog.querySelector('.atlas-grid button')?.click()};
    dialog.showModal();render();q.focus();
  }
  return {open,refresh:()=>{
    if(!dialog.open)return;
    if(scan && scan.revision!==state.appliedRevision){
      scan.controller.abort();scan.errors=[];scan.failure='原稿已更新，请重新检查。';
    }
    render();
  },schedule:()=>{if(dialog.open)schedule()}};
}

// Keep action order, branching and any other writes intact. Offer creation on
// unbound nodes, or replace an explicit internal link at its exact position.
export function linkChoices(spec){
  if(!spec || (Array.isArray(spec)&&spec.length===0)){
    return [{label:'点击',retarget:page=>[{type:'link',page}]}];
  }
  const actions=Array.isArray(spec)?spec:[spec];
  const links=[];
  function visit(list,path,label){
    if(!Array.isArray(list))return;
    list.forEach((action,i)=>{
      if(action?.type==='link' && typeof action.page==='string'){
        links.push({to:action.page,label,retarget(page){
          const copy=structuredClone(actions);
          path.reduce((value,key)=>value[key],copy)[i].page=page;
          return copy;
        }});
      }
      if(Array.isArray(action?.cases))action.cases.forEach((branch,j)=>{
        visit(branch.actions,[...path,i,'cases',j,'actions'],branch.else?'其他情况':'条件 '+(j+1));
      });
    });
  }
  visit(actions,[],'点击');
  return links;
}
