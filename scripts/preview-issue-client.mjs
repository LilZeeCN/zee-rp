const cfg=JSON.parse(document.querySelector('#zee-issue-config').textContent);
const storageKey='zee-rp-issue:'+cfg.sourceHash;
const fresh=()=>({active:false,events:[],warnings:[],note:'',started:null,current:null,last:null});
const state=(()=>{try{return JSON.parse(sessionStorage.getItem(storageKey))??fresh();}catch{return fresh();}})();
function save(){try{sessionStorage.setItem(storageKey,JSON.stringify(state));}catch{if(!state.warnings.includes('浏览器未允许保留跨页记录'))state.warnings.push('浏览器未允许保留跨页记录');}}
const byOfficial=new Map(cfg.widgets.map(w=>[w.officialId,w]));
const host=document.createElement('aside');
host.id='zee-rp-preview-issue';document.body.append(host);
const shadow=host.attachShadow({mode:'open'});
shadow.innerHTML=`<style>
:host{position:fixed;right:18px;bottom:18px;z-index:2147483647;font:14px/1.5 system-ui,sans-serif;color:#17243a}
button{font:inherit;border:1px solid #acb8cd;background:#fff;border-radius:9px;padding:7px 11px;cursor:pointer;color:inherit}
button.primary{border-color:#2849c8;background:#2849c8;color:white}button:disabled{opacity:.52;cursor:default}
#box{width:min(350px,calc(100vw - 54px));background:#fff;box-shadow:0 12px 40px #24344d3f;border:1px solid #dce3ed;border-radius:14px;padding:15px}
#launcher{box-shadow:0 4px 18px #24344d39}h2{font-size:17px;margin:0}p{margin:7px 0}.muted{color:#4d5b70;font-size:12px}
.flex{display:flex;gap:7px;flex-wrap:wrap}.header{display:flex;align-items:center;justify-content:space-between}
textarea{width:100%;box-sizing:border-box;border:1px solid #acb8cd;border-radius:8px;padding:8px;resize:vertical;font:inherit}
#copyFallback{margin-top:8px;min-height:92px} [hidden]{display:none!important}
</style><button id="launcher" class="primary" type="button">指出预览问题</button>
<section id="box" hidden aria-label="记录预览问题">
<div class="header"><h2>指出预览问题</h2><button type="button" id="collapse" aria-label="收起">收起</button></div>
<p id="counts" aria-live="polite"></p><p class="muted">先记录，再按平时的方式操作。不会记录表单输入或把内容自动发给 AI。</p>
<p class="flex"><button id="start" class="primary" type="button">开始记录</button><button id="stop" type="button">结束记录</button></p>
<label for="note">哪里不对？</label><textarea id="note" maxlength="2000" rows="2" placeholder="例如：点筛选后，列表还是没有缩小"></textarea>
<p class="flex"><button id="copy" class="primary" type="button">复制给 AI</button><button id="download" type="button">下载复现记录</button></p>
<p id="status" class="muted" role="status"></p><textarea id="copyFallback" readonly hidden aria-label="可手动复制的复现上下文"></textarea>
</section>`;
const $=id=>shadow.getElementById(id);
const show=(open)=>{$('launcher').hidden=open;$('box').hidden=!open;};
const warn=(value)=>{if(!state.warnings.includes(value))state.warnings.push(value);save();refresh();};
const count=()=>state.events.filter(x=>x.kind==='click').length;
function refresh(){
  $('launcher').textContent=state.active?`● 记录中 · ${count()} 步`:'指出预览问题';
  $('counts').textContent=`${cfg.page} · ${count()} 次点击${state.active?' · 正在记录':''}`;
  $('start').disabled=state.active;$('stop').disabled=!state.active;
  for(const id of ['copy','download'])$(id).disabled=state.active||!count()||!state.note.trim();
  $('status').textContent=state.warnings.length?'有遗漏：'+state.warnings.join('；'):'';
}
function markPage(){
  if(state.events.at(-1)?.kind==='page'&&state.events.at(-1)?.page===cfg.page)return;
  push({kind:'page',page:cfg.page,pageId:cfg.pageId});
}
function push(event){
  if(state.events.length>=90){state.active=false;warn('超过 90 条，记录已停止');return;}
  state.events.push({...event,atMs:Math.max(0,Date.now()-(state.started??Date.now()))});
  save();refresh();
}
function api(){try{return window.$axure?.internal?.(x=>x);}catch{return null;}}
function visible(el){
  if(!el?.getBoundingClientRect().width||!el.getBoundingClientRect().height)return false;
  for(let n=el;n;n=n.parentElement){const s=getComputedStyle(n);if(s.visibility==='hidden'||s.display==='none'||s.opacity==='0')return false;}
  return true;
}
function resolveWidget(el){
  const ax=api();
  for(let n=el;n&&n!==document.body;n=n.parentElement){
    const m=/^(u\d+)(?:-(\d+))?$/.exec(n.id);if(!m)continue;
    let id=m[1];try{id=ax?.getObjectFromElementId?.(id)?.id??id;}catch{}
    const w=byOfficial.get(id);if(!w)continue;
    const label=String(n.getAttribute('data-label')||w.label||'').slice(0,150);
    let rowIndex;
    if(m[2]!==undefined){
      const rows=[...document.querySelectorAll('[id^="'+m[1]+'-"]')].filter(x=>new RegExp('^'+m[1]+'-\\d+$').test(x.id)&&visible(x));
      const anchor=(el)=>{for(let cur=el.parentElement;cur;cur=cur.parentElement){
        const rep=cur.parentElement;
        if(rep?.id&&cur.id===rep.id+'-'+el.id.split('-').at(-1)&&rep.querySelector(':scope > script[type="axure-repeater-template"]'))return cur.getBoundingClientRect();
      }return el.getBoundingClientRect();};
      rows.sort((a,b)=>anchor(a).top-anchor(b).top||anchor(a).left-anchor(b).left||Number(a.id.split('-').at(-1))-Number(b.id.split('-').at(-1)));
      rowIndex=rows.indexOf(n);if(rowIndex<0)return null;
    }
    return {...w,label,...(rowIndex===undefined?{}:{rowIndex})};
  }
  return null;
}
function snapshot(){
  const ax=api(), panels=[], repeaters=[];
  const panelRoots=new Set([...document.querySelectorAll('.panel_state')].map(s=>s.parentElement).filter(Boolean));
  for(const root of panelRoots) {
    if(panels.length>=25)break;
    let active;try{active=document.getElementById(ax?.visibility?.GetPanelState?.(root.id));}catch{}
    active??=[...root.children].find(n=>n.classList.contains('panel_state')&&visible(n));
    if(active&&visible(active))panels.push({panel:root.getAttribute('data-label')||root.id,state:active.getAttribute('data-label')||active.id});
  }
  for(const template of document.querySelectorAll('script[type="axure-repeater-template"]')){
    const rep=template.parentElement;if(!rep?.id||repeaters.length>=25)continue;
    const shownRows=[...rep.children].filter(n=>n.id.startsWith(rep.id+'-')&&/^\d+$/.test(n.id.slice(rep.id.length+1))&&visible(n)).length;
    repeaters.push({repeater:rep.getAttribute('data-label')||rep.id,visibleRows:shownRows});
  }
  return {page:cfg.page,panels,repeaters};
}
function fromPreview(e){return e.isTrusted&&!e.composedPath().includes(host)&&e.target instanceof Element;}
document.addEventListener('click',e=>{
  if(!state.active||!fromPreview(e)||e.button>0)return;
  if(e.target.closest('input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]),textarea,select,[contenteditable]'))return;
  if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey){warn('有带修饰键的点击');return;}
  const target=resolveWidget(e.target);
  if(!target){warn('有一次点击无法定位到原生控件');return;}
  state.last=target;push({kind:'click',target});
},true);
document.addEventListener('input',e=>{
  if(state.active&&fromPreview(e)&&e.target.closest('input:not([type=checkbox]):not([type=radio]),textarea,select,[contenteditable]'))
    warn('有输入或选择操作，为保护隐私未记录值');
},true);
let down=null;
document.addEventListener('pointerdown',e=>{down=state.active&&fromPreview(e)?[e.clientX,e.clientY]:null;},true);
document.addEventListener('pointerup',e=>{if(down&&state.active&&fromPreview(e)&&Math.hypot(e.clientX-down[0],e.clientY-down[1])>14)warn('有拖动或滑动，首版不重放');down=null;},true);
document.addEventListener('keydown',e=>{
  if(state.active&&fromPreview(e)&&['Enter',' ','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)&&
    !e.target.closest('input,textarea,[contenteditable]'))warn('有键盘交互，首版不重放');
},true);
function payload(){
  const steps=[];let prev=null;
  for(const event of state.events){
    if(event.kind==='page'){
      if(prev)steps.push({action:'expect',expect:{page:event.page}});
    }else if(event.kind==='click'){
      if(prev?.kind==='click'&&event.atMs-prev.atMs>=250)steps.push({action:'wait',ms:Math.min(1500,event.atMs-prev.atMs)});
      steps.push({action:'click',target:{guid:event.target.guid},...(event.target.rowIndex===undefined?{}:{rowIndex:event.target.rowIndex})});
    }
    prev=event;
  }
  return {format:'zee-rp-preview-issue',version:cfg.version,project:cfg.project,sourceHash:cfg.sourceHash,
    note:state.note.trim(),startPage:state.events[0]?.page,current:state.current??snapshot(),lastClicked:state.last,
    warnings:state.warnings,events:state.events,replay:{page:state.events[0]?.page,viewport:state.viewport,steps}};
}
$('launcher').addEventListener('click',()=>show(true));
$('collapse').addEventListener('click',()=>show(false));
$('start').addEventListener('click',()=>{
  Object.assign(state,fresh(),{active:true,started:Date.now(),note:$('note').value,viewport:{width:innerWidth,height:innerHeight}});
  $('copyFallback').hidden=true; markPage();show(false);
});
$('stop').addEventListener('click',()=>{state.active=false;state.current=snapshot();save();refresh();});
$('note').value=state.note??'';
$('note').addEventListener('input',()=>{state.note=$('note').value;save();refresh();});
$('download').addEventListener('click',()=>{
  const url=URL.createObjectURL(new Blob([JSON.stringify(payload(),null,2)+'\n'],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download='zee-rp-issue.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  $('status').textContent='已生成本地复现记录。';
});
$('copy').addEventListener('click',async()=>{
  const message='请用 zee-rp 查看这份原型反馈。先确认录制版本和目标，再处理用户描述。没有自动断言问题已经修复。\n可保存 JSON 后执行 zee-rp preview-issue replay <原始.rp> <记录.json>；如需重放改稿副本，可加 --against <副本.rp>。\n\n'+JSON.stringify(payload(),null,2);
  try{await navigator.clipboard.writeText(message);$('status').textContent='已复制，可以粘到 Codex 或其他 AI。';}
  catch{const f=$('copyFallback');f.hidden=false;f.value=message;f.focus();f.select();$('status').textContent='浏览器未允许自动复制，请复制已选中的内容。';}
});
if(state.active) markPage(); refresh();
