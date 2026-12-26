// zee-rp Studio v2 — Pure Rust WASM Infinite Canvas + 120fps Live Property Engine +
// Live Runtime Preview + Clean Prototype Noodles + Same-Session AI Annotations.
import { createOverview, indexProject, linkChoices } from './project-index.mjs';
import { createOutcomeView, clickTargets } from './outcome-view.mjs';
import { createFlowTrace } from './flow-trace.mjs';
import { RustCanvasEngine } from './wasm-bridge.mjs';
import { GpuCanvasRenderer } from './gpu-canvas.mjs';
import { createInspectorV2 } from './inspector-v2.mjs';
import { createFloatingAnnotations } from './floating-annotations.mjs';
import { createCommandPalette } from './command-palette.mjs';
import { createPreviewControls, resolvePreviewHit, createPreviewRequestQueue } from './preview-controls.mjs';

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  sessionId: null,
  projectDir: null,
  doc: null,
  scene: null,
  appliedRevision: 0,
  durableRevision: 0,
  renderedRevision: 0,
  activePageId: null,
  selectedIds: [],
  mode: 'design', // design | prototype | preview
  tool: 'select', // select | pan | comment
  leftTab: 'layers',
  spacePressed: false,
  altPressed: false,
  showMinimap: false,
  auditReport: null,
  pagesCollapsed: false,
  statusChromeExpanded: false,
  runtimeState: null,
  prototypeView: 'trace',
  prototypeAutoFlow: (() => {
    try { return localStorage.getItem('zee-rp:v2-proto-autoflow') !== 'false'; } catch { return true; }
  })(),
};

let engine = null;
let renderer = null;
let rafId = null;
let sse = null;
let drag = null;
let editingText = null;
let toastTimer = null;
let saveCamTimer = null;
let curtainDragging = false;
let annotationsList = [];
let clipboardNodes = null; // { pageId, nodes }
let nudgeTimer = null;
let nudgeOrigins = null; // Map nodeId -> { x, y }
let savedDesignCamera = null;
let savedLayout = null;
let trace = null;
let atlas, outcomes, projectIndex;
let inspectorPreference = 'auto';
let previewGeneration = 0;
let previewGesture = null;
let previewTimer = null;
let previewTickBusy = false;
let previewClock = null;
const enqueuePreview = createPreviewRequestQueue();
let pendingRenderConfirm = null;

function inspectorVisible(){
  return !deferInspector && state.mode!=='preview' &&
    (inspectorPreference==='open' || (inspectorPreference==='auto' && state.selectedIds.length>0));
}
function syncPanels(){
  const visible=inspectorVisible();
  document.body.classList.toggle('inspector-open',visible);
  $('btn-inspector').classList.toggle('active',visible);
  $('btn-inspector').disabled=state.mode==='preview';
  $('btn-outcomes').disabled=state.mode==='preview';
  $('project-home').disabled=state.mode==='preview';
  $('page-total').textContent=state.scene.pages.length;
}
function focusObject(idx, nodeId) {
  const page=state.scene.pages[idx];
  if(!page)return;
  if(state.mode==='preview')return enterPreview(page.id);
  state.activePageId=page.id;
  state.selectedIds=nodeId?[nodeId]:[];
  if(nodeId)inspectorPreference='auto';
  engine.setSelection(idx,state.selectedIds);
  $('layer-search').value='';
  renderAll();
  const p=canvasSafeInsets();
  if(!renderer.traceView){
    engine.fitPage(idx,p.l,p.t,p.r,p.b);
    if(nodeId && engine.getCamera().zoom<.48)engine.fitSelection(p.l+50,p.t+45,p.r+50,p.b+45);
  }
  saveCamera();
}
function revealSelection(){
  const i=activePageIndex(), ab=engine.getArtboards()[i],pg=activePage();
  if(!pg||!ab||state.mode!=='design')return;
  const n=pg.nodes.find(n=>n.id===state.selectedIds[0]);
  const p=canvasSafeInsets(),c=engine.getCamera();
  const max=renderer.width-p.r;
  const frame=ab.w*c.zoom<=max-p.l || !n;
  const x=(ab.x+(frame?0:pg.board.shellPad+n.x))*c.zoom+c.panX;
  const w=(frame?ab.w:n.w)*c.zoom;
  if(w<=max-p.l)engine.panBy(Math.min(max-w,Math.max(p.l,x))-x,0);
  scheduleRender();
}
function initialView(){
  const p=canvasSafeInsets(),boards=engine.getArtboards();
  if(!boards.length)return;
  const first=boards[0],room=renderer.width-p.l-p.r,height=renderer.height-p.t-p.b;
  let span=first.w;
  for(const b of boards.slice(1,3)){
    const width=b.x+b.w-first.x;
    if(b.y!==first.y || width<=span || b.h!==first.h || room/width*first.w<242)break;
    span=width;
  }
  const z=Math.max(.03,Math.min(height/first.h,room/span,1.15));
  engine.setCamera(p.l+Math.max(0,(room-span*z)/2)-first.x*z,p.t+(height-first.h*z)/2-first.y*z,z);
}

let lastPreviewPageId = null;
let previewControls = null;
let lastScrolledPageId = null, lastLayer = null;
let revealTimer, deferInspector=false;
let newNodeOffsetStep = 0;
let lastZoomText = '';
let lastPerfChipTs = 0;
let lastMinimapHidden = null;
let lastHoverPageIdx = -2;
let lastHoverNodeIdx = -2;
let lastCursor = '';

function toast(msg, kind = 'info', ms = 2800) {
  const el = $('studio-toast');
  el.textContent = msg;
  el.className = kind;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

function activePageIndex() {
  if (!state.scene?.pages?.length) return 0;
  const idx = state.scene.pages.findIndex((p) => p.id === state.activePageId);
  return idx >= 0 ? idx : 0;
}

function activePage() {
  return state.scene?.pages?.[activePageIndex()] || null;
}

function layerDisplayName(node, page = activePage()) {
  if (!node) return '';
  if (node.name && node.name !== node.id) return node.name;
  if (page && node.id === `${page.id}_screen`) return `${page.name || page.id} 画板`;
  if (page && node.type === 'box' && !node.childrenIds?.length && node.x === 0 && node.y === 0 && node.w >= page.board.screenW - 2 && node.h >= page.board.screenH - 2) {
    return '页面背景';
  }
  const text = String(node.rawText ?? node.text ?? '').trim();
  if (text && !text.startsWith('=') && ['label', 'paragraph', 'button', 'badge'].includes(node.type)) {
    return text.length > 22 ? `${text.slice(0, 22)}…` : text;
  }
  const roleMap = {
    box: '容器',
    card: '卡片',
    image: '图片',
    label: '文字',
    paragraph: '段落',
    button: '按钮',
    badge: '徽章',
    input: '输入框',
    checkbox: '复选框',
    radio: '单选框',
    combobox: '下拉框',
    path: '路径',
    'dynamic-panel': '动态面板',
    repeater: '数据列表',
    instance: '组件实例',
  };
  return roleMap[node.type] || node.name || node.id;
}

const glyphs = {label:'text',paragraph:'text',image:'photo',button:'btn',badge:'btn',input:'text',
  checkbox:'check',radio:'dot',combobox:'list',listbox:'list',path:'pen','dynamic-panel':'sidebar',repeater:'grid'};
function nodeTypeGlyph(type) {
  return `<svg class="ui-icon" aria-hidden="true"><use href="#i-${glyphs[type]||'frame'}"/></svg>`;
}

function isStatusChromeNode(n) {
  const id = String(n.id || '');
  if (/_(sig\d*|batt(fill|cap)?|wifi\d*|status|time)$/i.test(id) && n.y < 54 && n.h <= 28) return true;
  if (n.y < 46 && n.h <= 18 && n.w <= 42 && !n.on?.click && n.type === 'box') return true;
  return false;
}

function canvasSafeInsets() {
  const focus=document.body.classList.contains('focus-canvas');
  if(state.mode==='preview')return {l:24,t:120,r:24,b:58};
  const left=!focus && (innerWidth>980 || !inspectorVisible()) && innerWidth>630;
  return {l:left?268:24,t:98,r:!focus&&inspectorVisible()?302:24,b:86};
}

function applyTheme(next) {
  const t = next === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = t === 'light' ? '#e9ebee' : '#121316';
  const useEl = $('theme-icon')?.querySelector('use');
  if (useEl) useEl.setAttribute('href', t === 'light' ? '#i-moon' : '#i-sun');
  if (renderer) renderer.theme = t;
  try { localStorage.setItem('zee-rp:v2-theme', t); } catch {}
  scheduleRender();
}

function camKey() {
  return `zee-rp:v2-cam:${state.projectDir || ''}:${state.doc?.documentId || ''}`;
}

function saveCamera() {
  if (!engine || !state.doc || state.mode !== 'design') return;
  clearTimeout(saveCamTimer);
  saveCamTimer = setTimeout(() => {
    try {
      if(state.mode!=='design')return;
      const cam = engine.getCamera();
      localStorage.setItem(camKey(), JSON.stringify({ ...cam, activePageId: state.activePageId, artboards: engine.getArtboards().map((b,i)=>({...b,id:state.scene.pages[i]?.id})) }));
    } catch {}
  }, 180);
}

function loadCamera() {
  if (!engine || !state.doc) return false;
  try {
    const raw = JSON.parse(localStorage.getItem(camKey()) || 'null');
    if (!raw || !Number.isFinite(raw.zoom)) return false;
    if (Array.isArray(raw.artboards)) {
      const pageMap=new Map(state.scene.pages.map((p,i)=>[p.id,i]));
      for (const ab of raw.artboards) {
        if (Number.isInteger(ab.pageIdx) && Number.isFinite(ab.x) && Number.isFinite(ab.y)) {
          const index=ab.id?pageMap.get(ab.id):ab.pageIdx;
          if(index!=null && index<state.scene.pages.length)engine.setArtboardPos(index,ab.x,ab.y);
        }
      }
    }
    engine.setCamera(raw.panX, raw.panY, raw.zoom);
    if (raw.activePageId && state.scene.pages.some((p) => p.id === raw.activePageId)) {
      state.activePageId = raw.activePageId;
    }
    return true;
  } catch {
    return false;
  }
}

function scheduleRender() {
  if (rafId !== null) return;
  rafId = requestAnimationFrame(() => {
    rafId = null;
    if (!renderer || !engine) return;
    const perf = renderer.render(state.mode === 'prototype' ? 1 : 0);
    window.__STUDIO_PERF__ = perf;
    if (state.mode !== 'preview' && pendingRenderConfirm) {
      const receipt = pendingRenderConfirm;
      pendingRenderConfirm = null;
      state.renderedRevision = receipt.renderedRevision;
      window.__STUDIO_RENDERED_REVISION__ = receipt.renderedRevision;
      window.__STUDIO_RENDERED_HASH__ = receipt.contentHash;
      fetch('/api/render-confirm', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(receipt),
      }).catch(() => {});
    }
    const far=$('far-nav');
    const tiny=state.mode==='design' && state.scene?.pages.length>1 && !!projectIndex &&
      Math.min(500,activePage()?.board.totalW||400)*perf.cam.zoom < (far.hidden?104:130);
    far.hidden=!tiny;
    if(!tiny && !(state.mode==='prototype'&&state.prototypeView==='map'&&perf.cam.zoom<.25))$('overview-lens').hidden=true;
    if(tiny){
      const row=projectIndex.pages[activePageIndex()];
      const summary=row.title+'　·　'+row.incoming.size+' 来源　'+row.outgoing.size+' 去向　　浏览全部 '+projectIndex.pages.length+' 页 ↗';
      if(far.textContent!==summary)far.textContent=summary;
    }
    if($('project-atlas').open)atlas?.schedule();
    const nextZoomText = `${Math.round(perf.cam.zoom * 100)}%`;
    if (nextZoomText !== lastZoomText) {
      lastZoomText = nextZoomText;
      $('btn-zoom-label').textContent = nextZoomText;
    }
    const now = performance.now();
    if (now - lastPerfChipTs >= 120) {
      lastPerfChipTs = now;
      const chip = $('perf-chip');
      chip.textContent = `${perf.wasmMs.toFixed(1)}ms`;
      chip.title = `Rust WASM 构帧 ${perf.wasmMs.toFixed(2)}ms · 绘制 ${perf.paintMs.toFixed(2)}ms · 裁剪 ${perf.stats.visibleNodes}/${perf.stats.totalNodes} 节点`;
    }
    const minimapHidden = !state.showMinimap || state.mode === 'preview' || !!renderer.traceView;
    if (minimapHidden !== lastMinimapHidden) {
      lastMinimapHidden = minimapHidden;
      $('minimap-wrap').hidden = minimapHidden;
    }
    if (!minimapHidden) {
      renderMinimap(perf.cam);
    }
    if (!$('floating-bubble').hidden) {
      annotations?.positionBubble();
    }
    if (annotationsList.some((n) => ['running', 'queued', 'claimed'].includes(n.status))) {
      scheduleRender();
    }
  });
}

function livePatchNode(pageId, nodeId, patch) {
  if (!engine || !state.scene) return;
  const pageIdx = state.scene.pages.findIndex((p) => p.id === pageId);
  if (pageIdx < 0) return;
  const pg = state.scene.pages[pageIdx];
  const node = pg?.nodes.find((n) => n.id === nodeId || n.scopedId === nodeId);
  if (node) {
    for (const [k, v] of Object.entries(patch)) {
      node[k] = v;
    }
    engine.patchNode(pageIdx, node.id, patch);
    renderer?.markBoardLive(pageIdx);
    if (state.mode === 'prototype') trace.invalidate();
    scheduleRender();
  }
}

function revertLiveNode(pageId, nodeId, origProps) {
  livePatchNode(pageId, nodeId, origProps);
}

function renderMinimap(cam) {
  const wrap = $('minimap-wrap');
  wrap.hidden = !state.showMinimap || state.mode === 'preview';
  if (wrap.hidden || !engine) return;
  const mc = $('minimap-canvas');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = 140, h = 96;
  if (mc.width !== w * dpr || mc.height !== h * dpr) {
    mc.width = w * dpr; mc.height = h * dpr;
  }
  const ctx = mc.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#161618';
  ctx.fillRect(0, 0, w, h);
  const abs = engine.getArtboards();
  if (!abs.length) return;
  const minX = Math.min(...abs.map((a) => a.x));
  const minY = Math.min(...abs.map((a) => a.y));
  const maxX = Math.max(...abs.map((a) => a.x + a.w));
  const maxY = Math.max(...abs.map((a) => a.y + a.h));
  const bw = Math.max(1, maxX - minX);
  const bh = Math.max(1, maxY - minY);
  const s = Math.min((w - 16) / bw, (h - 16) / bh);
  const ox = (w - bw * s) / 2 - minX * s;
  const oy = (h - bh * s) / 2 - minY * s;
  for (const ab of abs) {
    ctx.fillStyle = ab.pageIdx === activePageIndex() ? 'rgba(13,153,255,0.45)' : 'rgba(255,255,255,0.16)';
    ctx.fillRect(ox + ab.x * s, oy + ab.y * s, Math.max(2, ab.w * s), Math.max(2, ab.h * s));
  }
  const vx = -cam.panX / cam.zoom;
  const vy = -cam.panY / cam.zoom;
  const vw = renderer.width / cam.zoom;
  const vh = renderer.height / cam.zoom;
  ctx.strokeStyle = '#0D99FF';
  ctx.lineWidth = 1;
  ctx.strokeRect(ox + vx * s, oy + vy * s, vw * s, vh * s);
}

function renderLayerRow(n, ap) {
  const sel = state.selectedIds.includes(n.id);
  const pad = Math.min(40, Math.max(8, (n.depth || 0) * 10));
  const persistentActs = !n.visible || n.locked;
  return `<div class="tree-row ${sel ? 'selected' : ''} ${!n.visible ? 'is-hidden' : ''}" style="padding-left:${pad}px" data-sel-node="${esc(n.id)}">
    <span class="tree-ico">${nodeTypeGlyph(n.type)}</span>
    <span class="tree-label" title="${esc(n.type+' · '+n.id)}">${esc(layerDisplayName(n, ap))}</span>
    <span class="tree-type" title="${esc(n.type)}">${n.on?.click?'<svg class="ui-icon"><use href="#i-branch"/></svg>':''}</span>
    <span class="tree-actions ${persistentActs ? 'always' : ''}">
      <button type="button" class="tree-act-btn ${!n.visible ? 'active' : ''}" data-layer-vis="${esc(n.id)}" title="${n.visible ? '隐藏' : '显示'}">
        <svg class="ui-icon" style="width:11px;height:11px;"><use href="#i-eye"/></svg>
      </button>
      <button type="button" class="tree-act-btn ${n.locked ? 'active' : ''}" data-layer-lock="${esc(n.id)}" title="${n.locked ? '解锁' : '锁定'}">
        <svg class="ui-icon" style="width:11px;height:11px;"><use href="#i-lock"/></svg>
      </button>
    </span>
  </div>`;
}

function renderLeftPanel() {
  const container = $('left-content');
  const searchRow = $('layer-search-row');
  const oldScroll=container.querySelector('.pages-scroll')?.scrollTop||0;
  const layerScroll=state.activePageId===lastScrolledPageId?container.querySelector('.layers-scroll')?.scrollTop||0:0;
  container.classList.remove('outline');
  container.onclick=null;
  const pageList = state.leftTab === 'routes' && !!renderer.traceView;
  $('layer-search').placeholder = pageList ? '搜索页面名称或序号' : '搜索页面或图层';
  searchRow.hidden = state.leftTab !== 'layers' && !pageList;
  document.querySelectorAll('[data-ltab]').forEach((b) => b.classList.toggle('active', b.dataset.ltab === state.leftTab));

  if (pageList) return trace.renderPages(container, $('layer-search').value.trim().toLowerCase());
  if (state.leftTab === 'annotations') {
    container.classList.add('outline');
    annotations?.renderInbox(container);
    return;
  }
  if (state.leftTab === 'tokens') {
    const pal = state.doc?.tokens?.colors || state.doc?.palette || {};
    const entries = Object.entries(pal);
    container.innerHTML = `<div class="sec-hdr"><span>Design Tokens (${entries.length})</span></div>
      <div style="padding:2px 10px 6px;font-size:10px;color:var(--ink-3);">点击应用填充 · Shift 文字色 · Alt 描边</div>`
      + entries.map(([k, v]) => `<div class="tree-row token-row" data-apply-token="${esc(v)}">
          <span style="width:14px;height:14px;border-radius:3px;background:${esc(v)};border:1px solid rgba(255,255,255,0.22);flex-shrink:0;"></span>
          <span class="tree-label">${esc(k)}</span>
          <span class="mono" style="font-size:10px;color:var(--ink-3)">${esc(v)}</span>
        </div>`).join('');
    container.querySelectorAll('[data-apply-token]').forEach((el) => {
      el.addEventListener('click', (e) => {
        const hex = el.dataset.applyToken;
        if (state.selectedIds.length && state.mode !== 'preview') {
          const prop = e.shiftKey ? 'color' : e.altKey ? 'stroke' : 'fill';
          for (const id of state.selectedIds) livePatchNode(state.activePageId, id, { [prop]: hex });
          dispatchCommands(
            state.selectedIds.map((id) => ({ type: 'setProperties', pageId: state.activePageId, nodeId: id, properties: { [prop]: hex } })),
            `应用样式色 ${hex}`,
          );
        } else {
          navigator.clipboard?.writeText(hex).catch(() => {});
          toast(`已复制色值 ${hex}`);
        }
      });
    });
    return;
  }

  const q = $('layer-search').value.trim().toLowerCase();
  const pages = state.scene?.pages || [];
  const ap = activePage();
  const allNodes = (ap?.nodes || []).filter((n) => n.type !== 'phone-shell' && !n.rowInstanceScope);
  if(q){
    const {pageHits,nodeHits}=projectIndex.search(q);
    const results=pageHits.map(p=>({idx:p.index,title:p.title,hint:'页面'})).concat(nodeHits.map(r=>({idx:r.owner.index,title:r.title,hint:r.owner.title,node:r.node.id})));
    let shown=0;
    container.innerHTML='<div class="sec-hdr">整个项目 · '+results.length+' 项匹配</div>';
    function more(){
      container.querySelector('.more-hits')?.remove();
      const slice=results.slice(shown,shown+80);
      container.insertAdjacentHTML('beforeend',slice.map((r,i)=>`<button class="search-hit" data-hit="${shown+i}"><strong>${esc(r.title)}</strong><small>${esc(r.hint)}</small></button>`).join(''));
      shown+=slice.length;
      if(shown<results.length)container.insertAdjacentHTML('beforeend','<button class="more-hits">更多结果</button>');
    }
    more();
    container.onclick=e=>{
      if(e.target.closest('.more-hits'))return more();
      const row=e.target.closest('[data-hit]');
      if(row){const hit=results[+row.dataset.hit];focusObject(hit.idx,hit.node)}
    };
    return;
  }
  container.classList.add('outline');
  const filteredNodes=allNodes;
  const chromeNodes = filteredNodes.filter(isStatusChromeNode);
  const mainNodes = filteredNodes.filter((n) => !isStatusChromeNode(n));

  container.innerHTML = `
    <div class="sec-hdr collapsible" id="hdr-pages">
      <span>${state.pagesCollapsed ? '▸' : '▾'} 页面 (${pages.length})</span>
      <button id="btn-add-page" style="height:18px;width:18px;padding:0;" title="新建页面">+</button>
    </div>
    ${state.pagesCollapsed ? '' : `<div class="pages-scroll">
      ${pages.map((p, idx) => `<div class="tree-row ${p.id === state.activePageId ? 'page-active' : ''}" data-sel-page="${idx}">
        <span class="page-number">${String(idx+1).padStart(2,'0')}</span>
        <span class="tree-label">${esc(p.name || p.id)}</span>
        <span class="tree-type mono" title="${p.nodes.length} 个节点 · ${projectIndex.pages[idx].outgoing.size} 个去向">${projectIndex.pages[idx].outgoing.size||''}</span>
      </div>`).join('')}
    </div>`}
    <div class="sec-hdr" style="margin-top:4px;"><span>图层 (${allNodes.length})</span></div>
    <div class="layers-scroll">
    ${chromeNodes.length ? `
      <div class="tree-row group-toggle" id="toggle-status-chrome">
        <span class="tree-ico">${state.statusChromeExpanded ? '▾' : '▸'}</span>
        <span class="tree-label">状态栏装饰 (${chromeNodes.length})</span>
      </div>
      ${state.statusChromeExpanded ? chromeNodes.map((n) => renderLayerRow(n, ap)).join('') : ''}
    ` : ''}
    ${mainNodes.map((n) => renderLayerRow(n, ap)).join('')}
    </div>
  `;

  container.querySelector('#hdr-pages')?.addEventListener('click', (e) => {
    if (e.target.closest('#btn-add-page')) return;
    state.pagesCollapsed = !state.pagesCollapsed;
    renderLeftPanel();
  });
  container.querySelector('#btn-add-page')?.addEventListener('click', (e) => {
    e.stopPropagation();
    dispatchCommands([{ type: 'addPage', name: `页面 ${pages.length + 1}` }], '新建页面');
  });
  container.querySelector('#toggle-status-chrome')?.addEventListener('click', () => {
    state.statusChromeExpanded = !state.statusChromeExpanded;
    renderLeftPanel();
  });
  const pageListEl=container.querySelector('.pages-scroll');
  if(pageListEl)pageListEl.scrollTop=oldScroll;
  container.querySelector('.layers-scroll').scrollTop=layerScroll;
  const nextLayer=state.selectedIds[0];
  if(nextLayer && nextLayer!==lastLayer)container.querySelector('[data-sel-node].selected')?.scrollIntoView({block:'nearest'});
  lastLayer=nextLayer;
  if (pageListEl && (!oldScroll || state.activePageId !== lastScrolledPageId)) {
    lastScrolledPageId = state.activePageId;
    container.querySelector('.tree-row.page-active')?.scrollIntoView({ block: 'nearest' });
  }
  container.querySelectorAll('[data-sel-page]').forEach((el) => {
    el.addEventListener('click', () => {
      const idx = Number(el.dataset.selPage);
      focusObject(idx);
    });
  });
  container.querySelectorAll('[data-layer-vis]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.layerVis;
      const n = ap?.nodes.find((x) => x.id === id);
      if (!n) return;
      livePatchNode(ap.id, id, { visible: !n.visible });
      dispatchCommands([{ type: 'setProperties', pageId: ap.id, nodeId: id, properties: { visible: n.visible } }], n.visible ? '显示图层' : '隐藏图层');
    });
  });
  container.querySelectorAll('[data-layer-lock]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.layerLock;
      const n = ap?.nodes.find((x) => x.id === id);
      if (!n) return;
      livePatchNode(ap.id, id, { locked: !n.locked });
      dispatchCommands([{ type: 'setProperties', pageId: ap.id, nodeId: id, properties: { locked: n.locked } }], n.locked ? '锁定图层' : '解锁图层');
    });
  });
  container.querySelectorAll('[data-sel-node]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const id = el.dataset.selNode;
      if (e.shiftKey || e.metaKey) {
        state.selectedIds = state.selectedIds.includes(id)
          ? state.selectedIds.filter((x) => x !== id)
          : [...state.selectedIds, id];
      } else {
        state.selectedIds = [id];
      }
      engine.setSelection(activePageIndex(), state.selectedIds);
      renderAll();
      revealSelection();
    });
  });
}

function renderDestinations(){
  const box=$('click-destinations'),pg=activePage();
  box.hidden=true;
  if(!inspectorVisible()||state.selectedIds.length!==1)return;
  const node=pg.nodes.find(n=>n.id===state.selectedIds[0]);
  if(!node||node.locked||node.rowInstanceScope)return;
  const choices=linkChoices(node.on?.click);
  if(!choices.length)return;
  const revision=state.appliedRevision;
  box.hidden=false;
  box.innerHTML=choices.map((entry,i)=>{
    const dest=projectIndex.pages.find(p=>p.page.id===entry.to);
    const text=dest?.title||entry.to||'添加页面跳转';
    return `<button data-link-index="${i}" title="${esc(entry.label+' · '+text)}"><span>${esc(entry.label)}</span><strong>${esc(text)}</strong><b>${entry.to?'更改':'＋'}</b></button>`;
  }).join('');
  box.onclick=e=>{
    const button=e.target.closest('button');
    if(!button)return;
    const entry=choices[Number(button.dataset.linkIndex)];
    atlas.open({title:entry.label+'去向 · '+layerDisplayName(node,pg),select:async dest=>{
      if(state.appliedRevision!==revision)return toast('原稿已更新，请重新选择去向','warn');
      if(dest.id===entry.to)return;
      const res=await dispatchCommands([{type:'setInteraction',pageId:pg.id,nodeId:node.scopedId,
        event:'click',actions:entry.retarget(dest.id)}],'设置点击去向');
      if(res?.ok)toast('点击后前往「'+dest.name+'」 · 可撤销');
    }});
  };
}

function renderAll() {
  if (!state.doc) return;
  $('project-title').textContent = state.doc.name || state.doc.documentId;
  $('rev-chip').textContent = `r${state.appliedRevision}`;
  document.body.classList.toggle('preview-active', state.mode === 'preview');
  $('preview-bar').hidden = state.mode !== 'preview';
  $('btn-pv-return').hidden = savedDesignCamera?.mode !== 'prototype';
  $('btn-pv-exit').textContent = savedDesignCamera?.mode==='prototype'?'回到设计':'退出预览';
  const protoBar = $('prototype-bar');
  if (protoBar) {
    protoBar.hidden = state.mode !== 'prototype';
    $('btn-proto-trace').classList.toggle('active', state.prototypeView === 'trace');
    $('btn-proto-map').classList.toggle('active', state.prototypeView === 'map');
    $('btn-proto-autoflow')?.classList.toggle('active', !!state.prototypeAutoFlow);
  }
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === state.tool));
  document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode));
  const wasTrace = !!renderer.traceView;
  trace.update();
  if (!!renderer.traceView !== wasTrace) {
    state.leftTab = renderer.traceView ? 'routes' : 'layers';
    $('layer-search').value = '';
  }
  syncPanels();
  if(state.mode!=='preview'){
    renderLeftPanel();
    inspector.render();
    renderDestinations();
    const targets=clickTargets(activePage(),state.selectedIds);
    $('inspect-outcomes').hidden=!targets.length || (state.selectedIds.length===1&&!targets[0].selected);
    $('inspect-outcomes').querySelector('span').textContent=targets[0]?.selected?'展开点击结果':'查看本页交互 · '+targets.length;
  }
  scheduleRender();
}

async function dispatchCommands(commands, label = '画布编辑') {
  if (!commands?.length || !state.doc) return;
  const res = await fetch('/api/commands', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId: 'human-v2',
      source: 'human-v2',
      baseRevision: state.appliedRevision,
      idempotencyKey: `v2_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      label,
      pageId: state.activePageId,
      commands,
    }),
  });
  const data = await res.json();
  if (!data.ok) {
    toast(data.message || '操作失败', 'error');
    return data;
  }
  await refreshSnapshot();
  return data;
}

async function dispatchHistory(kind) {
  if (state.mode === 'preview') {
    toast('预览模式下请先退出预览再撤销/重做', 'warn');
    return;
  }
  const res = await fetch(`/api/${kind}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'human-v2' }),
  });
  const data = await res.json();
  if (!data.ok) return toast(data.message || `无法${kind === 'undo' ? '撤销' : '重做'}`, 'warn');
  await refreshSnapshot();
  toast(kind === 'undo' ? '已撤销' : '已重做');
}

function applyContext(payload) {
  if (!payload?.doc || !payload?.scene) return;
  const isFirst = !state.doc;
  state.sessionId = payload.sessionId;
  state.projectDir = payload.projectDir;
  state.doc = payload.doc;
  state.scene = payload.scene;
  state.appliedRevision = payload.appliedRevision ?? payload.doc.revision;
  state.durableRevision = payload.durableRevision ?? state.appliedRevision;
  if (!state.activePageId || !state.scene.pages.some((p) => p.id === state.activePageId)) {
    state.activePageId = state.scene.pages[0]?.id || null;
  }
  if (state.mode !== 'preview') {
    engine.loadScene(state.scene);
    renderer?.syncScene(state.scene);
    projectIndex=indexProject(state.scene,engine.prototypeLinks(),layerDisplayName);
    atlas?.refresh();
    outcomes?.onRevision();
    if (isFirst) {
      renderer.resize();
      if (!loadCamera()) {
        const ins = canvasSafeInsets();
        engine.arrangeGrid(ins.l, ins.t, ins.r, ins.b);
        initialView();
      }
    }
    engine.setSelection(activePageIndex(), state.selectedIds);
  }
  if (state.mode !== 'preview') queueRenderConfirm();
  renderAll();
}

function queueRenderConfirm() {
  if (!state.doc || state.mode === 'preview') return;
  pendingRenderConfirm = { clientId:'human-v2',sessionId:state.sessionId,renderedRevision:state.appliedRevision,contentHash:state.doc.contentHash };
}

const previewCurrent = generation => generation === previewGeneration && state.mode === 'preview';
async function previewRequest(generation, op, body) {
  const request = () => fetch('/api/runtime/'+op,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(res=>res.json());
  return enqueuePreview(request, ()=>op==='exit' || previewCurrent(generation));
}

async function refreshSnapshot() {
  const res = await fetch('/api/context');
  if (res.ok) applyContext(await res.json());
}

// =========================================================================
// Live Runtime Preview Mode (wired directly to /api/runtime/*)
// =========================================================================
function clearPreviewClock() {
  clearTimeout(previewTimer);
  previewTimer = null;
  previewClock = null;
}
function syncPreviewClock() {
  const generation = previewGeneration;
  const timers=Object.values(state.runtimeState?.panelTimers || {}).filter(t=>t.active && t.intervalMs>0);
  if (!previewCurrent(generation) || !timers.length) {
    clearPreviewClock();
    return;
  }
  if (previewTimer !== null || previewTickBusy) return;
  if (previewClock === null) previewClock = performance.now();
  const delay=Math.max(16,Math.min(...timers.map(t=>Math.max(0,t.intervalMs-(t.elapsedMs||0)))));
  previewTimer=setTimeout(async()=>{
    previewTimer=null;
    if(!previewCurrent(generation))return;
    const now=performance.now(),ms=Math.max(0,Math.round(now-(previewClock??now)));
    previewClock=now;
    previewTickBusy=true;
    try {
      const data=await previewRequest(generation,'tick',{ms});
      if(previewCurrent(generation)&&data?.ok)applyRuntimeScene(data.state);
      else if(previewCurrent(generation)&&data&&!data.ok)toast(data.message||'定时交互失败','warn');
    } catch(e) { if(previewCurrent(generation))toast('定时交互连接失败','warn'); }
    finally {
      previewTickBusy=false;
      syncPreviewClock();
    }
  },delay);
}
function previewEvents(node){return node?.on || node?.interactions || {};}
function previewGestureTarget(page,node){
  const byScoped=new Map((page?.nodes||[]).map(n=>[n.scopedId,n]));
  const seen=new Set();
  for(let n=node;n?.scopedId&&!seen.has(n.scopedId);n=byScoped.get(n.parentScopedId)){
    seen.add(n.scopedId);
    if(n.interactive===false||n.disabled||['disabled','loading'].includes(n.state))return null;
    if(['input','combobox','listbox','checkbox','radio'].includes(n.type))return null;
    const ev=previewEvents(n);
    const hasDrag=Boolean(ev.drag||ev.dragStart||ev.dragDrop);
    const hasSwipe=Boolean(ev.swipeLeft||ev.swipeRight||ev.swipeUp||ev.swipeDown);
    if(hasDrag||hasSwipe)return {node:n,hasDrag,hasSwipe,hasClick:Boolean(ev.click)};
    if(ev.click)return null;
  }
  return null;
}
async function sendPreviewGesture(generation,op,body) {
  try {
    const data=await previewRequest(generation,op,body);
    if(!previewCurrent(generation)||!data)return;
    if(data.ok)applyRuntimeScene(data.state);
    else toast(data.message||'无法执行交互','warn');
  } catch(e) {
    if(previewCurrent(generation))toast('交互连接失败','warn');
  }
}

function applyRuntimeScene(rtState) {
  if(state.mode!=='preview')return;
  state.runtimeState = rtState;
  const pageScene = rtState?.activePageScene;
  if (!pageScene) return;
  const isNewPage = pageScene.id !== lastPreviewPageId;
  lastPreviewPageId = pageScene.id;
  const pvScene = {
    documentId: state.doc?.documentId || 'preview',
    revision: state.appliedRevision,
    pages: [pageScene],
  };
  engine.loadScene(pvScene);
  renderer?.syncScene(pvScene);
  engine.setSelection(-1, []);
  engine.setHover(-1, -1);
  if (isNewPage) {
    previewControls?.close();
    const ins = canvasSafeInsets();
    engine.fitPage(0, ins.l, ins.t, ins.r, ins.b);
  }
  $('preview-page-title').textContent = `预览 · ${pageScene.name || pageScene.id}`;
  scheduleRender();
  syncPreviewClock();
}

async function enterPreview(startPageId = state.activePageId) {
  const generation=++previewGeneration;
  previewGesture=null;
  clearPreviewClock();
  clearTimeout(saveCamTimer);
  if (state.mode !== 'preview') {
    savedDesignCamera = { ...engine.getCamera(), mode:state.mode, tab:state.leftTab, query:$('layer-search').value, artboards:engine.getArtboards().map((b,i)=>({...b,id:state.scene.pages[i].id})) };
    annotations.close();
    commitInlineText(true);
  }
  previewControls?.close();
  lastPreviewPageId = null;
  state.mode = 'preview';
  pendingRenderConfirm = null;
  state.runtimeState = null;
  renderer.previewMode = true;
  renderer.previewHoverRect = null;
  engine.setShowNoodles(false);
  engine.setSelection(-1, []);
  renderAll();
  try {
    const data = await previewRequest(generation,'reset',{startPageId});
    if(generation!==previewGeneration||state.mode!=='preview')return;
    if (!data.ok) {
      toast(data.message || '进入预览失败', 'error');
      return exitPreview();
    }
    applyRuntimeScene(data.state);
  } catch (err) {
    if(generation!==previewGeneration)return;
    toast(`预览连接失败: ${err.message}`, 'error');
    exitPreview();
  }
}

async function exitPreview() {
  if (state.mode !== 'preview') return;
  const generation = ++previewGeneration;
  previewGesture=null;
  clearPreviewClock();
  state.mode = savedDesignCamera?.mode || 'design';
  previewControls?.close();
  lastPreviewPageId = null;
  state.runtimeState = null;
  renderer.previewMode = false;
  renderer.previewHoverRect = null;
  $('gpu-canvas').style.cursor = 'default';
  const exitRequest = previewRequest(generation,'exit',{}).catch(()=>{});
  engine.loadScene(state.scene);
  renderer?.syncScene(state.scene);
  projectIndex=indexProject(state.scene,engine.prototypeLinks(),layerDisplayName);
  engine.setShowNoodles(state.mode==='prototype'&&state.prototypeView==='map');
  if (savedDesignCamera) {
    for (const ab of savedDesignCamera.artboards || []) {
      const idx=state.scene.pages.findIndex(p=>p.id===ab.id);
      if(idx>=0)engine.setArtboardPos(idx,ab.x,ab.y);
    }
    engine.setCamera(savedDesignCamera.panX, savedDesignCamera.panY, savedDesignCamera.zoom);
  }
  engine.setSelection(activePageIndex(), state.selectedIds);
  renderAll();
  if(savedDesignCamera){
    state.leftTab=savedDesignCamera.tab;
    $('layer-search').value=savedDesignCamera.query;
    renderLeftPanel();
    savedDesignCamera=null;
  }
  queueRenderConfirm();
  scheduleRender();
  await exitRequest;
}

async function handlePreviewClick(sx, sy) {
  const generation=previewGeneration;
  const hit = engine.hitTest(sx, sy, false, true);
  if (!hit || !hit.nodeId || !hit.scopedId) {
    previewControls?.close();
    return;
  }
  const pvPage = state.runtimeState?.activePageScene;
  const node = resolvePreviewHit(pvPage,hit);
  if (!node) {
    previewControls?.close();
    return;
  }
  if (node.type === 'combobox' || node.type === 'listbox') {
    previewControls?.openDropdown(node, pvPage, generation);
    return;
  }
  if (node.type === 'input') {
    previewControls?.openInlineInput(node, pvPage, generation);
    return;
  }
  previewControls?.close();
  if (node.on?.click || ['button', 'checkbox', 'radio'].includes(node.type)) {
    const data = await previewRequest(generation,'click',{targetId:node.scopedId});
    if (!previewCurrent(generation) || !data) return;
    if (data.ok) {
      applyRuntimeScene(data.state);
    } else {
      toast(data.message || '无法执行交互', 'warn');
    }
  }
}

function isPreviewInteractiveNode(node) {
  return Boolean(node && (previewEvents(node).click || previewGestureTarget(state.runtimeState?.activePageScene,node) || ['button', 'input', 'checkbox', 'radio', 'combobox', 'listbox'].includes(node.type)));
}

// =========================================================================
// Inline Text Editor (styled to match target node cleanly!)
// =========================================================================
function openInlineText(node) {
  if (!node) return;
  const ab = engine.getArtboards()[activePageIndex()];
  const pg = activePage();
  const cam = engine.getCamera();
  const wrapRect = $('canvas-wrap').getBoundingClientRect();
  const sx = wrapRect.left + (ab.x + pg.board.shellPad + node.x) * cam.zoom + cam.panX;
  const sy = wrapRect.top + (ab.y + pg.board.shellPad + node.y) * cam.zoom + cam.panY;
  const ed = $('inline-text-editor');
  const fam = node.fontFamily || 'PingFang SC';
  const fillClear = !node.fill || node.fill === '#FFFFFF00' || node.fill === 'transparent';
  editingText = { pageId: pg.id, nodeId: node.id, origText: node.text || '' };
  ed.style.display = 'block';
  ed.style.left = `${sx}px`;
  ed.style.top = `${sy}px`;
  ed.style.width = `${Math.max(80, node.w * cam.zoom)}px`;
  ed.style.height = `${Math.max(24, node.h * cam.zoom)}px`;
  ed.style.fontSize = `${Math.max(10, (node.fontSize || 14) * cam.zoom)}px`;
  ed.style.fontFamily = `"${fam}", -apple-system, "PingFang SC", sans-serif`;
  ed.style.fontWeight = String(node.fontWeight || 400);
  ed.style.textAlign = node.textAlign || (['button', 'badge'].includes(node.type) ? 'center' : 'left');
  ed.style.lineHeight = `${Math.max(12, (node.lineHeight || Math.round((node.fontSize || 14) * 1.4)) * cam.zoom)}px`;
  ed.style.color = node.color || '#1E2A24';
  ed.style.background = fillClear ? 'rgba(243,237,225,0.92)' : node.fill;
  ed.style.borderRadius = `${Math.max(2, (node.radius || 0) * cam.zoom)}px`;
  ed.value = node.text || '';
  ed.focus();
  ed.select();
}

async function commitInlineText(cancel = false) {
  if (!editingText) return;
  const target = editingText;
  editingText = null;
  const ed = $('inline-text-editor');
  const text = ed.value;
  ed.style.display = 'none';
  if (cancel) {
    revertLiveNode(target.pageId, target.nodeId, { text: target.origText });
    return;
  }
  if (text !== target.origText) {
    await dispatchCommands([{ type: 'setText', pageId: target.pageId, nodeId: target.nodeId, text, autoSize: false }], '修改文字');
  }
}

// =========================================================================
// Smart node creation (placed cleanly at active artboard center)
// =========================================================================
function placeNewNode(nodeSpec, label) {
  const pg = activePage();
  if (!pg) return;
  const off = (newNodeOffsetStep++ % 5) * 14;
  const x = Math.round((pg.board.screenW - nodeSpec.w) / 2 + off - 28);
  const y = Math.round((pg.board.screenH - nodeSpec.h) / 2 + off - 28);
  dispatchCommands([{
    type: 'addNode',
    pageId: pg.id,
    node: { ...nodeSpec, x: Math.max(12, x), y: Math.max(48, y) },
  }], label).then((res) => {
    const newId = res?.createdIds?.[0] || res?.result?.nodeId;
    if (newId) {
      state.selectedIds = [newId];
      engine.setSelection(activePageIndex(), state.selectedIds);
      renderAll();
    }
  });
}

function duplicateSelected() {
  if (!state.selectedIds.length || state.mode === 'preview') return;
  const cmds = state.selectedIds.map((id) => ({
    type: 'duplicateNode',
    pageId: state.activePageId,
    nodeId: id,
    offset: { x: 16, y: 16 },
  }));
  dispatchCommands(cmds, '复制图层').then(() => toast('已复制图层 (⌘D)'));
}

function copySelected() {
  const pg = activePage();
  if (!pg || !state.selectedIds.length) return;
  const srcPage = state.doc?.pages?.find((p) => p.id === pg.id);
  const findRaw = (root, id) => {
    if (!root) return null;
    if (root.id === id) return root;
    for (const c of root.children || []) { const h = findRaw(c, id); if (h) return h; }
    return null;
  };
  const nodes = state.selectedIds.map((id) => findRaw(srcPage?.root, id)).filter(Boolean);
  if (nodes.length) {
    clipboardNodes = { pageId: pg.id, nodes: structuredClone(nodes) };
    toast(`已复制 ${nodes.length} 个图层`);
  }
}

function pasteClipboard() {
  if (!clipboardNodes?.nodes?.length || state.mode === 'preview') return;
  dispatchCommands([{
    type: 'pasteNodes',
    pageId: state.activePageId,
    sourcePageId: clipboardNodes.pageId,
    nodes: clipboardNodes.nodes,
    offset: { x: 16, y: 16 },
  }], '粘贴图层');
}

function nudgeSelected(dx, dy) {
  const pg = activePage();
  if (!pg || !state.selectedIds.length || state.mode === 'preview') return;
  if (!nudgeOrigins) {
    nudgeOrigins = new Map();
    for (const id of state.selectedIds) {
      const n = pg.nodes.find((x) => x.id === id);
      if (n && !n.locked) nudgeOrigins.set(id, { x: n.x, y: n.y });
    }
  }
  for (const id of nudgeOrigins.keys()) {
    const n = pg.nodes.find((x) => x.id === id);
    if (n) livePatchNode(pg.id, id, { x: n.x + dx, y: n.y + dy });
  }
  clearTimeout(nudgeTimer);
  const pageId = pg.id;
  const origins = nudgeOrigins;
  nudgeTimer = setTimeout(async () => {
    nudgeOrigins = null;
    const curPg = state.scene?.pages?.find((p) => p.id === pageId);
    const cmds = [];
    for (const [id, orig] of origins.entries()) {
      const n = curPg?.nodes.find((x) => x.id === id);
      if (n && (n.x !== orig.x || n.y !== orig.y)) {
        cmds.push({ type: 'moveNode', pageId, nodeId: id, x: Math.round(n.x), y: Math.round(n.y) });
      }
    }
    if (cmds.length) await dispatchCommands(cmds, '微调位置');
  }, 180);
}

// =========================================================================
// Context Menu
// =========================================================================
function hideContextMenu() {
  const menu = $('canvas-ctx-menu');
  if (menu) menu.hidden = true;
}

function showContextMenu(clientX, clientY, hit) {
  const menu = $('canvas-ctx-menu');
  const pg = hit ? state.scene.pages[hit.pageIdx] : activePage();
  const node = hit?.nodeId ? pg?.nodes.find((n) => n.id === hit.nodeId) : null;

  const items = node ? [
    {label:'展开交互结果',run:()=>outcomes.open()},
    { label: '批注此图层', kbd: 'C', run: () => openAnnotationForNodes(pg, [node]) },
    { div: true },
    { label: '复制图层', kbd: '⌘D', run: duplicateSelected },
    { label: '拷贝', kbd: '⌘C', run: copySelected },
    { label: node.locked ? '解锁' : '锁定', run: () => dispatchCommands([{ type: 'setProperties', pageId: pg.id, nodeId: node.id, properties: { locked: !node.locked } }]) },
    { label: node.visible ? '隐藏' : '显示', run: () => dispatchCommands([{ type: 'setProperties', pageId: pg.id, nodeId: node.id, properties: { visible: !node.visible } }]) },
    { div: true },
    { label: '置于顶层', run: () => dispatchCommands([{ type: 'reorderNode', pageId: pg.id, nodeId: node.id, toIndex: Math.max(0, pg.nodes.length - 1) }]) },
    { label: '置于底层', run: () => dispatchCommands([{ type: 'reorderNode', pageId: pg.id, nodeId: node.id, toIndex: 0 }]) },
    { div: true },
    { label: '删除', kbd: '⌫', danger: true, run: () => dispatchCommands(state.selectedIds.map((id) => ({ type: 'deleteNode', pageId: pg.id, nodeId: id })), '删除图层') },
  ] : [
    { label: '适应当前画板', kbd: 'Fit', run: () => { const ins = canvasSafeInsets(); engine.fitPage(activePageIndex(), ins.l, ins.t, ins.r, ins.b); scheduleRender(); saveCamera(); } },
    { label: '适应全部画板', kbd: '⇧1', run: () => { const ins = canvasSafeInsets(); engine.fitAll(ins.l, ins.t, ins.r, ins.b); scheduleRender(); saveCamera(); } },
    { label: '整理画板网格', run: () => { const ins = canvasSafeInsets(); engine.arrangeGrid(ins.l, ins.t, ins.r, ins.b); engine.fitAll(ins.l, ins.t, ins.r, ins.b); scheduleRender(); saveCamera(); } },
    { div: true },
    { label: '切换深浅外观', run: () => applyTheme(renderer.theme === 'light' ? 'dark' : 'light') },
    { label: '运行 Rust 视觉自检', run: () => { state.auditReport = engine.auditPage(activePageIndex()); inspector.render(); toast(`自检完成：${state.auditReport.errorCount} 严重 / ${state.auditReport.warnCount} 提示`); } },
    ...(clipboardNodes?.nodes?.length ? [{ label: '粘贴图层', kbd: '⌘V', run: pasteClipboard }] : []),
  ];

  menu.innerHTML = items.map((it, idx) => it.div
    ? `<div class="ctx-div"></div>`
    : `<button type="button" data-ctx="${idx}" class="${it.danger ? 'danger' : ''}"><span>${esc(it.label)}</span>${it.kbd ? `<kbd>${esc(it.kbd)}</kbd>` : ''}</button>`
  ).join('');
  menu.hidden = false;
  const mw = 176, mh = items.length * 26;
  menu.style.left = `${Math.min(window.innerWidth - mw - 8, clientX)}px`;
  menu.style.top = `${Math.min(window.innerHeight - mh - 8, clientY)}px`;
  menu.querySelectorAll('[data-ctx]').forEach((btn) => {
    btn.onclick = () => {
      hideContextMenu();
      items[Number(btn.dataset.ctx)]?.run?.();
    };
  });
}

function openAnnotationForNodes(page, nodes) {
  if (!page || !nodes?.length) return;
  annotations.openDraft({
    kind: 'pin',
    pageId: page.id,
    nodeIds: nodes.map((n) => n.scopedId || `${page.id}/${n.id}`),
    from: { x: nodes[0].x + nodes[0].w, y: nodes[0].y },
    to: null,
    label: nodes.length === 1 ? layerDisplayName(nodes[0], page) : `${nodes.length} 个图层`,
    anchor: { kind: 'pin', from: { u: 1, v: 0 }, to: null },
  });
  renderAll();
}

const inspector = createInspectorV2({
  container: $('inspector-body'),
  titleEl: $('insp-title'),
  metaEl: $('insp-meta'),
  getContext: () => state,
  dispatchCommands,
  onLivePatch: livePatchNode,
  onRevertLive: revertLiveNode,
  layerDisplayName,
  onCreateAnnotation: openAnnotationForNodes,
  onRunAudit() {
    state.auditReport = engine.auditPage(activePageIndex());
    inspector.render();
    toast(`Rust 视觉自检完成：${state.auditReport.errorCount} 严重 / ${state.auditReport.warnCount} 提示`);
  },
  onToggleSpread(pg, node) {
    const src = state.doc.pages.find((p) => p.id === pg.id);
    const find = (r) => {
      if (!r) return null;
      if (r.id === node.id) return r;
      for (const c of r.children || []) { const h = find(c); if (h) return h; }
      return null;
    };
    const raw = find(src?.root);
    const states = (raw?.states || []).map((s, i) => ({ id: s.id, name: s.name || s.id, active: i === 0 }));
    renderer.spreadPanel = renderer.spreadPanel ? null : { pageIdx: activePageIndex(), w: node.w, h: node.h, states };
    scheduleRender();
    toast(renderer.spreadPanel ? `已平铺展开 ${states.length} 个面板状态` : '已收起状态平铺');
  },
  onOpenRepeater(pg, node) {
    const dsName = node.dataset || node.id;
    const ds = state.doc.datasets?.[dsName];
    const rows = ds?.rows || [];
    const pop = $('studio-popover');
    pop.dataset.kind = 'repeater';
    pop.hidden = false;
    pop.style.top = '120px';
    pop.style.right = '276px';
    pop.style.left = 'auto';
    pop.innerHTML = `
      <h4><span>Repeater · ${esc(dsName)} (${rows.length} 行)</span><button id="rep-close" style="height:20px;width:20px;padding:0;">×</button></h4>
      <div style="max-height:240px;overflow:auto;font-size:11px;">
        ${rows.slice(0, 12).map((r, i) => `<div style="padding:4px 6px;border-bottom:1px solid var(--border-subtle);">${i + 1}. ${esc(JSON.stringify(r).slice(0, 80))}</div>`).join('') || '<div style="color:var(--ink-3)">暂无数据行</div>'}
      </div>
    `;
    pop.querySelector('#rep-close').onclick = () => { pop.hidden = true; };
  },
});

const annotations = createFloatingAnnotations({
  bubbleEl: $('floating-bubble'),
  popoverEl: $('studio-popover'),
  pillEl: $('btn-session-pill'),
  pillTextEl: $('session-pill-text'),
  badgeEl: $('note-count'),
  getState: () => state,
  getAnchorScreenPos(target) {
    if (!engine || !state.scene) return null;
    const pIdx = state.scene.pages.findIndex((p) => p.id === target.pageId);
    if (pIdx < 0) return null;
    const pg = state.scene.pages[pIdx];
    const ab = engine.getArtboards()[pIdx];
    if (!ab) return null;
    const nodes = (target.nodeIds || []).map((id) => pg.nodes.find((n) => n.scopedId === id || n.id === id)).filter(Boolean);
    if (!nodes.length) return null;
    const minX = Math.min(...nodes.map((n) => n.x));
    const minY = Math.min(...nodes.map((n) => n.y));
    const maxX = Math.max(...nodes.map((n) => n.x + n.w));
    const maxY = Math.max(...nodes.map((n) => n.y + n.h));
    const u = target.anchor?.from?.u ?? 1;
    const v = target.anchor?.from?.v ?? 0;
    const cam = engine.getCamera();
    const wrap = $('canvas-wrap').getBoundingClientRect();
    return {
      x: wrap.left + (ab.x + pg.board.shellPad + minX + (maxX - minX) * u) * cam.zoom + cam.panX,
      y: wrap.top + (ab.y + pg.board.shellPad + minY + (maxY - minY) * v) * cam.zoom + cam.panY,
    };
  },
  setProposalOverlay(ov) {
    renderer.proposalOverlay = ov;
    scheduleRender();
  },
  onCompare: note=>outcomes.open(note),
  onFocusPage(pageId) {
    const idx = state.scene?.pages?.findIndex((p) => p.id === pageId) ?? -1;
    if (idx >= 0) {
      state.activePageId = pageId;
      const ins = canvasSafeInsets();
      engine.fitPage(idx, ins.l, ins.t, ins.r, ins.b);
      scheduleRender();
    }
  },
  onRefreshDoc: refreshSnapshot,
  onAnnotationsChanged(overlays, notes) {
    annotationsList = notes || [];
    engine?.setAnnotations(overlays);
    if (state.leftTab === 'annotations') renderLeftPanel();
    scheduleRender();
  },
  onToast: toast,
});

const cmdk = createCommandPalette({
  backdropEl: $('cmdk-backdrop'),
  inputEl: $('cmdk-input'),
  listEl: $('cmdk-list'),
  getItems() {
    const ins = canvasSafeInsets();
    const out = [
      { label:'项目总览',hint:'页面与去向',run:()=>atlas.open() },
      { label:'展开交互结果',hint:'条件对照',run:()=>outcomes.open() },
      { label:'显示或隐藏画布性能',keywords:'rust wasm perf',run:()=>$('perf-chip').classList.toggle('show') },
      { label:'显示或收起属性面板',run:()=>$('btn-inspector').click() },
      { label: '适应全部画板', hint: '⇧1', keywords: 'fit all zoom', run: () => { if (state.mode === 'preview') return; engine.fitAll(ins.l, ins.t, ins.r, ins.b); scheduleRender(); saveCamera(); } },
      { label: '适应当前画板', hint: 'Fit', keywords: 'fit page', run: () => { engine.fitPage(activePageIndex(), ins.l, ins.t, ins.r, ins.b); scheduleRender(); saveCamera(); } },
      { label: '聚焦选中图层', hint: '⇧2', keywords: 'zoom selection', run: () => { engine.fitSelection(ins.l + 16, ins.t + 16, ins.r + 16, ins.b + 16); scheduleRender(); saveCamera(); } },
      { label: '整理画板网格', hint: 'Grid', keywords: 'tidy arrange', run: () => { engine.arrangeGrid(ins.l, ins.t, ins.r, ins.b); engine.fitAll(ins.l, ins.t, ins.r, ins.b); scheduleRender(); saveCamera(); } },
      { label: '切换深浅外观（曜石黑 / 瓷白）', hint: 'Theme', keywords: 'dark light theme appearance', run: () => applyTheme(renderer.theme === 'light' ? 'dark' : 'light') },
      { label: '切换批注工具', hint: 'C', keywords: 'comment annotation', run: () => { if (state.mode === 'preview') exitPreview(); state.tool = 'comment'; renderAll(); } },
      { label: '切换原型连线视图', hint: 'Noodles', keywords: 'prototype interaction', run: () => switchWorkMode(state.mode === 'prototype' ? 'design' : 'prototype') },
      { label: '进入交互预览', hint: 'Preview', keywords: 'runtime preview play', run: () => enterPreview(state.activePageId) },
      { label: '切换小地图', hint: 'Minimap', run: () => { state.showMinimap = !state.showMinimap; scheduleRender(); } },
      { label: '切换专注模式（隐藏侧栏）', hint: 'Tab', run: () => { document.body.classList.toggle('focus-canvas'); trace.update(); scheduleRender(); } },
      { label: '运行 Rust 视觉自检（对比度/越界）', hint: 'Audit', run: () => { state.auditReport = engine.auditPage(activePageIndex()); inspector.render(); toast(`发现 ${state.auditReport.errorCount} 严重 / ${state.auditReport.warnCount} 提示`); } },
      { label: '导出 Axure .rp 原型', hint: 'Export', run: () => $('btn-export-rp').click() },
      { label: '绑定同会话 AI (Codex)', hint: 'Session', run: () => annotations.openSessionPopover() },
    ];
    return out.concat(projectIndex.pages.map(p=>({label:p.title,hint:'页面 '+(p.index+1),run:()=>focusObject(p.index),page:true})));
  },
  search(q){
    const {pageHits,nodeHits}=projectIndex.search(q);
    return pageHits.map(p=>({label:p.title,hint:'页面 '+(p.index+1),run:()=>focusObject(p.index)})).concat(nodeHits.map(({node,title,owner})=>({label:title,hint:owner.title,run:()=>focusObject(owner.index,node.id)})));
  },
});

function handleCursorForKind(kind) {
  switch (kind) {
    case 0:
    case 4: return 'nwse-resize';
    case 2:
    case 6: return 'nesw-resize';
    case 1:
    case 5: return 'ns-resize';
    case 3:
    case 7: return 'ew-resize';
    case 8: return 'pointer';
    default: return 'default';
  }
}

function setCanvasCursor(next) {
  if (next === lastCursor) return;
  lastCursor = next;
  $('gpu-canvas').style.cursor = next;
}

function findBoardIdxAtWorld(wx, wy) {
  const abs = engine.getArtboards();
  const tol = 0.05;
  for (let i = 0; i < abs.length; i++) {
    const ab = abs[i];
    if (wx >= ab.x - tol && wx <= ab.x + ab.w + tol && wy >= ab.y - tol && wy <= ab.y + ab.h + tol) {
      return ab.pageIdx;
    }
  }
  return -1;
}

function findNoodleJumpTarget(sx, sy) {
  if (state.mode !== 'prototype' || !renderer.lastNoodleTargets?.length) return -1;
  for (let i = renderer.lastNoodleTargets.length - 1; i >= 0; i--) {
    const nt = renderer.lastNoodleTargets[i];
    if (Math.hypot(sx - nt.mx, sy - nt.my) <= nt.radius || Math.hypot(sx - nt.tx, sy - nt.ty) <= nt.radius) {
      return findBoardIdxAtWorld(nt.worldTx, nt.worldTy);
    }
  }
  return -1;
}

function nodeOrAncestorHasInteractions(pg, nodeId) {
  if (!pg || !nodeId) return false;
  const byId = new Map(pg.nodes.map((n) => [n.id, n]));
  let cur = byId.get(nodeId);
  let guard = 0;
  while (cur && guard++ < 16) {
    if (cur.on && typeof cur.on === 'object' && Object.keys(cur.on).length > 0) return true;
    cur = cur.parentId ? byId.get(cur.parentId) : null;
  }
  return false;
}

function restoreLayout() {
  if (!savedLayout) return;
  state.scene.pages.forEach((page, idx) => {
    const ab = savedLayout.boards.get(page.id);
    if (ab) engine.setArtboardPos(idx, ab.x, ab.y);
  });
  const { panX, panY, zoom } = savedLayout.cam;
  engine.setCamera(panX, panY, zoom);
  savedLayout = null;
}

function setPrototypeView(view) {
  if (state.mode !== 'prototype') return;
  if (view === 'map' && state.prototypeView !== 'map') {
    if (state.prototypeAutoFlow) engine.arrangeFlow();
    const ins = canvasSafeInsets();
    engine.fitAll(ins.l, ins.t + 36, ins.r, ins.b);
  }
  state.prototypeView = view;
  engine.setShowNoodles(view === 'map');
  renderAll();
}

async function switchWorkMode(nextMode) {
  if (nextMode === 'preview') return enterPreview(state.activePageId);
  if (state.mode === 'preview') await exitPreview();
  if (nextMode === state.mode) return;
  clearTimeout(saveCamTimer);
  if (nextMode === 'prototype') {
    state.tool = 'select';
    const boards = engine.getArtboards();
    savedLayout = { cam: engine.getCamera(), boards: new Map(state.scene.pages.map((p, i) => [p.id, boards[i]])) };
    state.prototypeView = 'trace';
    state.activePageId = state.scene?.pages?.[0]?.id || state.activePageId;
    state.selectedIds = [];
    engine.setSelection(0, []);
  } else restoreLayout();
  state.mode = nextMode;
  engine.setShowNoodles(false);
  renderAll();
}

function updateHoverCursor(sx, sy, e) {
  if (state.mode === 'preview') {
    const hit = engine.hitTest(sx, sy, false, true);
    const pvPage = state.runtimeState?.activePageScene;
    const node = hit?.scopedId ? resolvePreviewHit(pvPage,hit) : null;
    if (isPreviewInteractiveNode(node)) {
      const ab = engine.getArtboards()[0];
      const ox = ab.x + pvPage.board.shellPad;
      const oy = ab.y + pvPage.board.shellPad;
      renderer.previewHoverRect = { x: ox + node.x, y: oy + node.y, w: node.w, h: node.h };
      setCanvasCursor(node.type === 'input' ? 'text' : 'pointer');
      scheduleRender();
    } else if (renderer.previewHoverRect !== null) {
      renderer.previewHoverRect = null;
      setCanvasCursor('default');
      scheduleRender();
    } else {
      setCanvasCursor('default');
    }
    return;
  }

  if (state.spacePressed || state.tool === 'pan') { setCanvasCursor('grab'); return; }
  if (state.tool === 'comment') { setCanvasCursor('crosshair'); return; }
  if (renderer.lastCurtainX != null && Math.abs(sx - renderer.lastCurtainX) <= 12) {
    setCanvasCursor('ew-resize');
    return;
  }
  if (renderer.lastPins?.some((p) => Math.hypot(sx - p.x, sy - p.y) <= 14)) {
    setCanvasCursor('pointer');
    return;
  }
  if (state.selectedIds.length === 1 && renderer.lastHandles?.length && !renderer.proposalOverlay) {
    const hh = renderer.lastHandles.find((h) => h.kind <= 8 && Math.hypot(sx - h.x, sy - h.y) <= 8);
    if (hh) { setCanvasCursor(handleCursorForKind(hh.kind)); return; }
  }
  if (state.mode === 'prototype' && findNoodleJumpTarget(sx, sy) >= 0) {
    setCanvasCursor('pointer');
    return;
  }
  const preferInt = state.mode === 'prototype' && !(e?.metaKey || e?.ctrlKey);
  const h = engine.hitTest(sx, sy, e?.metaKey || e?.ctrlKey, preferInt);
  setCanvasCursor(h?.kind === 'artboard_header' ? 'grab' : 'default');
  const nextPageIdx = h?.nodeIdx != null ? h.pageIdx : -1;
  const nextNodeIdx = h?.nodeIdx ?? -1;
  if (nextPageIdx !== lastHoverPageIdx || nextNodeIdx !== lastHoverNodeIdx) {
    lastHoverPageIdx = nextPageIdx;
    lastHoverNodeIdx = nextNodeIdx;
    engine.setHover(nextPageIdx, nextNodeIdx);
    scheduleRender();
  }
}

function cancelActiveDrag() {
  if (!drag) return false;
  const d = drag;
  drag = null;
  engine.clearGuides();
  if (d.kind === 'move' && d.origs) {
    const pg = state.scene.pages[d.pageIdx];
    for (const o of d.origs) {
      const node = pg?.nodes.find((n) => n.id === o.id);
      if (node) { node.x = o.x; node.y = o.y; }
      engine.patchNode(d.pageIdx, o.id, { x: o.x, y: o.y });
    }
    renderer?.markBoardLive(d.pageIdx);
  } else if (d.kind === 'resize' && d.orig) {
    const pg = state.scene.pages[d.pageIdx];
    const node = pg?.nodes.find((n) => n.id === d.nodeId);
    if (node) { node.x = d.orig.x; node.y = d.orig.y; node.w = d.orig.w; node.h = d.orig.h; }
    engine.patchNode(d.pageIdx, d.nodeId, { x: d.orig.x, y: d.orig.y, w: d.orig.w, h: d.orig.h });
    renderer?.markBoardLive(d.pageIdx);
  } else if (d.kind === 'radius' && d.orig) {
    const pg = state.scene.pages[d.pageIdx];
    const node = pg?.nodes.find((n) => n.id === d.nodeId);
    if (node) node.radius = d.orig.radius;
    engine.patchNode(d.pageIdx, d.nodeId, { radius: d.orig.radius });
    renderer?.markBoardLive(d.pageIdx);
  } else if (d.kind === 'artboard') {
    engine.setArtboardPos(d.pageIdx, d.origX, d.origY);
  }
  renderer.marquee = null;
  renderer.annotationDrag = null;
  $('gpu-canvas').style.cursor = 'default';
  scheduleRender();
  return true;
}

function setupEvents() {
  const canvas = $('gpu-canvas');
  const lens=$('overview-lens');
  function hideLens(){lens.hidden=true}
  // At overview scale the fixed-height title hit areas can extend over the row above.
  function overviewIndex(sx,sy){
    const c=engine.getCamera();
    return findBoardIdxAtWorld((sx-c.panX)/c.zoom,(sy-c.panY)/c.zoom);
  }
  canvas.addEventListener('mouseleave', () => {
    hideLens();
    if (renderer.traceView) trace.onMouseLeave();
  });
  canvas.addEventListener('wheel',hideLens);
  canvas.addEventListener('mousemove',e=>{
    if (renderer.traceView) return;
    const map=state.mode==='prototype' && state.prototypeView==='map' && engine.getCamera().zoom<.25;
    if(($('far-nav').hidden&&!map)||drag||state.tool!=='select'||state.spacePressed)return hideLens();
    const row=projectIndex.pages[overviewIndex(e.offsetX,e.offsetY)];
    if(!row)return hideLens();
    const b=row.page.board;
    if(lens.hidden||lens.dataset.index!==String(row.index)){
      lens.hidden=false;lens.dataset.index=String(row.index);
      lens.querySelector('strong').textContent=(row.index+1)+'　'+row.title;
      lens.querySelector('small').textContent=row.incoming.size+' 来源 · '+row.outgoing.size+' 去向　'+(map?'双击追踪':'双击定位');
      const thumb=lens.querySelector('canvas');
      thumb.style.width=Math.min(240,innerHeight*.43*b.screenW/b.screenH)+'px';
      renderer.drawThumbnail(row.index,b,thumb);
    }
    const right=e.clientX+22,limit=innerWidth-canvasSafeInsets().r;
    lens.style.left=Math.max(8,right+lens.offsetWidth<limit?right:e.clientX-22-lens.offsetWidth)+'px';
    lens.style.top=Math.max(60,Math.min(e.clientY-lens.offsetHeight*.4,innerHeight-lens.offsetHeight-16))+'px';
  });
  window.addEventListener('resize', () => {
    const old=engine.getCamera(), w=renderer.width,h=renderer.height;
    renderer.resize();
    if(!renderer.traceView && state.doc){
      engine.setCamera(old.panX+(renderer.width-w)/2,old.panY+(renderer.height-h)/2,old.zoom);
      revealSelection();
    }
    trace.update();scheduleRender();
  });
  window.addEventListener('click', (e) => {
    if (!e.target.closest?.('#canvas-ctx-menu')) hideContextMenu();
  });

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (state.mode === 'preview' || renderer.traceView) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const hit = engine.hitTest(sx, sy, true);
    if (hit?.nodeId) {
      state.activePageId = hit.pageId;
      if (!state.selectedIds.includes(hit.nodeId)) {
        state.selectedIds = [hit.nodeId];
        engine.setSelection(hit.pageIdx, state.selectedIds);
        renderAll();
      }
    }
    showContextMenu(e.clientX, e.clientY, hit);
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (renderer.traceView) { trace.onWheel(e); return; }
    if (state.mode === 'preview') previewControls?.close();
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    if (e.metaKey || e.ctrlKey) {
      engine.zoomAt(sx, sy, Math.pow(0.995, e.deltaY));
    } else if (e.shiftKey) {
      engine.panBy(-(e.deltaX || e.deltaY), 0);
    } else {
      engine.panBy(-e.deltaX, -e.deltaY);
    }
    scheduleRender();
    saveCamera();
  }, { passive: false });

  canvas.addEventListener('mousedown', (e) => {
    hideLens();
    hideContextMenu();
    if (e.button === 2) return;
    canvas.focus({ preventScroll: true });
    if (renderer.traceView) { trace.onMouseDown(e); return; }
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (state.mode === 'preview') {
      if (e.button === 1 || state.spacePressed) {
        drag = { kind: 'pan', lastX: e.clientX, lastY: e.clientY };
        canvas.style.cursor = 'grabbing';
        return;
      }
      // 阻止 canvas 默认抢焦点，否则刚挂载的 inline input 会立刻 blur 被关闭
      e.preventDefault();
      const pg=state.runtimeState?.activePageScene;
      const hit=resolvePreviewHit(pg,engine.hitTest(sx,sy,false,true));
      const gesture=previewGestureTarget(pg,hit);
      if(gesture){
        previewControls?.close();
        previewGesture={...gesture,generation:previewGeneration,pageId:pg.id,startX:e.clientX,startY:e.clientY,zoom:engine.getCamera().zoom};
        canvas.style.cursor='grabbing';
      }else handlePreviewClick(sx, sy);
      return;
    }

    if (renderer.proposalOverlay?.mode === 'curtain' && renderer.lastCurtainX != null) {
      if (Math.abs(sx - renderer.lastCurtainX) <= 18) {
        curtainDragging = true;
        return;
      }
    }

    if (e.button === 1 || state.spacePressed || state.tool === 'pan') {
      drag = { kind: 'pan', lastX: e.clientX, lastY: e.clientY };
      canvas.style.cursor = 'grabbing';
      return;
    }

    if (state.tool === 'select' && renderer.lastPins?.length) {
      for (let i = renderer.lastPins.length - 1; i >= 0; i--) {
        const pin = renderer.lastPins[i];
        if (Math.hypot(sx - pin.x, sy - pin.y) <= 14) {
          annotations.openNote(pin.id);
          return;
        }
      }
    }

    if(state.mode==='prototype'&&state.prototypeView==='map'&&e.detail===2 && engine.getCamera().zoom<.25){
      const idx=overviewIndex(sx,sy);
      if(idx>=0){
        state.activePageId=state.scene.pages[idx].id;state.selectedIds=[];engine.setSelection(idx,[]);
        setPrototypeView('trace');return;
      }
    }
    if (!$('far-nav').hidden && state.tool==='select' && !e.shiftKey && !(e.metaKey||e.ctrlKey)){
      const idx=overviewIndex(sx,sy);
      if(idx>=0){
        if(e.detail===2)focusObject(idx);
        else {state.activePageId=state.scene.pages[idx].id;state.selectedIds=[];engine.setSelection(idx,[]);renderAll()}
        return;
      }
    }
    if (state.tool === 'select' && state.selectedIds.length === 1 && renderer.lastHandles?.length && !renderer.proposalOverlay) {
      for (const h of renderer.lastHandles) {
        if (h.kind <= 8 && Math.hypot(sx - h.x, sy - h.y) <= 8) {
          const pIdx = activePageIndex();
          const pg = state.scene.pages[pIdx];
          const node = pg?.nodes.find((n) => n.id === state.selectedIds[0]);
          if (node && !node.locked) {
            drag = {
              kind: h.kind === 8 ? 'radius' : 'resize',
              handleKind: h.kind,
              pageIdx: pIdx,
              nodeId: node.id,
              startX: e.clientX,
              startY: e.clientY,
              orig: { x: node.x, y: node.y, w: node.w, h: node.h, radius: node.radius || 0 },
              moved: false,
            };
            return;
          }
        }
      }
    }

    if (state.mode === 'prototype' && state.tool === 'select') {
      const jumpIdx = findNoodleJumpTarget(sx, sy);
      if (jumpIdx >= 0) {
        const tgtPage = state.scene.pages[jumpIdx];
        if (tgtPage) {
          state.activePageId = tgtPage.id;
          state.selectedIds = [];
          engine.setSelection(jumpIdx, []);
          const ins = canvasSafeInsets();
          engine.fitPage(jumpIdx, ins.l, ins.t + 36, ins.r, ins.b);
          renderAll();
          return;
        }
      }
    }

    const preferInt = state.mode === 'prototype' && !(e.metaKey || e.ctrlKey);
    const hit = engine.hitTest(sx, sy, e.metaKey || e.ctrlKey, preferInt);
    if (hit && state.mode === 'prototype' && state.tool === 'select' && e.detail === 2) {
      state.activePageId = hit.pageId;
      state.selectedIds = [];
      engine.setSelection(hit.pageIdx, []);
      setPrototypeView('trace');
      return;
    }

    if (state.tool === 'comment') {
      const pg = hit ? state.scene.pages[hit.pageIdx] : activePage();
      const pIdx = hit ? hit.pageIdx : activePageIndex();
      const ab = engine.getArtboards()[pIdx];
      const cam = engine.getCamera();
      const worldPt = (cx, cy) => ({
        x: (cx - rect.left - cam.panX) / cam.zoom - ab.x - pg.board.shellPad,
        y: (cy - rect.top - cam.panY) / cam.zoom - ab.y - pg.board.shellPad,
      });
      drag = {
        kind: 'comment',
        startX: sx, startY: sy,
        startClientX: e.clientX, startClientY: e.clientY,
        arrow: e.shiftKey,
        hit,
        pageIdx: pIdx,
        page: pg,
        worldPt,
      };
      return;
    }

    if (!hit) {
      if (e.shiftKey) {
        drag = { kind: 'marquee', x1: sx, y1: sy };
      } else {
        state.selectedIds = [];
        engine.setSelection(activePageIndex(), []);
        renderAll();
      }
      return;
    }

    if (hit.kind === 'artboard_header') {
      state.activePageId = hit.pageId;
      state.selectedIds = [];
      engine.setSelection(hit.pageIdx, []);
      if (e.detail === 2) {
        const ins = canvasSafeInsets();
        engine.fitPage(hit.pageIdx, ins.l, ins.t + (state.mode === 'prototype' ? 36 : 0), ins.r, ins.b);
        renderAll();
        saveCamera();
        return;
      }
      const ab = engine.getArtboards()[hit.pageIdx];
      drag = { kind: 'artboard', pageIdx: hit.pageIdx, startX: e.clientX, startY: e.clientY, origX: ab.x, origY: ab.y };
      renderAll();
      return;
    }

    if (hit.kind === 'artboard') {
      state.activePageId = hit.pageId;
      state.selectedIds = [];
      engine.setSelection(hit.pageIdx, []);
      if (e.detail === 2) {
        const ins = canvasSafeInsets();
        engine.fitPage(hit.pageIdx, ins.l, ins.t + (state.mode === 'prototype' ? 36 : 0), ins.r, ins.b);
        renderAll();
        saveCamera();
        return;
      }
      if (e.shiftKey) drag = { kind: 'marquee', x1: sx, y1: sy };
      renderAll();
      return;
    }

    state.activePageId = hit.pageId;
    if (e.shiftKey && !hit.locked) {
      drag = { kind: 'marquee', x1: sx, y1: sy };
      return;
    }
    if (state.mode === 'prototype') {
      const pgHit = state.scene.pages[hit.pageIdx];
      if (!nodeOrAncestorHasInteractions(pgHit, hit.nodeId)) {
        // Clicking a non-interactive spot on a page in Prototype Mode focuses the whole page!
        state.selectedIds = [];
        engine.setSelection(hit.pageIdx, []);
        if (e.detail === 2) {
          const ins = canvasSafeInsets();
          engine.fitPage(hit.pageIdx, ins.l, ins.t + 36, ins.r, ins.b);
        }
        renderAll();
        return;
      }
    }
    if (!state.selectedIds.includes(hit.nodeId)) {
      state.selectedIds = [hit.nodeId];
    }
    engine.setSelection(hit.pageIdx, state.selectedIds);
    // Keep the second press on the same pixel when the inspector would cover it.
    clearTimeout(revealTimer);
    deferInspector=state.mode==='design' && inspectorPreference==='auto' && sx>renderer.width-304 && e.detail===1;
    if(deferInspector){
      revealTimer=setTimeout(function revealAfterClick(){
        if(drag){revealTimer=setTimeout(revealAfterClick,80);return}
        deferInspector=false;syncPanels();revealSelection();saveCamera();
      },340);
    }
    renderAll();

    if (e.detail === 2) {
      const node = state.scene.pages[hit.pageIdx].nodes.find((n) => n.id === hit.nodeId);
      if (node && ['label', 'paragraph', 'button', 'badge'].includes(node.type)) {
        e.preventDefault();
        revealSelection();
        openInlineText(node);
        return;
      }
    }

    if (!hit.locked) {
      const pg = state.scene.pages[hit.pageIdx];
      const origs = state.selectedIds.map((id) => {
        const n = pg.nodes.find((x) => x.id === id);
        return n ? { id, x: n.x, y: n.y } : null;
      }).filter(Boolean);
      drag = { kind: 'move', pageIdx: hit.pageIdx, startX: e.clientX, startY: e.clientY, origs, moved: false };
    }
  });

  window.addEventListener('mousemove', (e) => {
    if (renderer.traceView) { trace.onMouseMove(e); return; }
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (curtainDragging && renderer.proposalOverlay) {
      const ab = engine.getArtboards()[renderer.proposalOverlay.pageIdx];
      const cam = engine.getCamera();
      const b = renderer.proposalOverlay.page.board;
      const ratio = ((sx - cam.panX) / cam.zoom - (ab.x + b.shellPad)) / Math.max(1, b.screenW);
      annotations.setCurtainSplit(ratio);
      return;
    }

    if (!drag) {
      if (state.mode !== 'preview' && state.altPressed && state.selectedIds.length) {
        engine.altMeasure(activePageIndex(), sx, sy);
        scheduleRender();
      } else {
        updateHoverCursor(sx, sy, e);
      }
      return;
    }

    if (drag.kind === 'pan') {
      engine.panBy(e.clientX - drag.lastX, e.clientY - drag.lastY);
      drag.lastX = e.clientX; drag.lastY = e.clientY;
      scheduleRender();
    } else if (drag.kind === 'artboard') {
      const z = engine.getCamera().zoom;
      engine.setArtboardPos(drag.pageIdx, Math.round(drag.origX + (e.clientX - drag.startX) / z), Math.round(drag.origY + (e.clientY - drag.startY) / z));
      scheduleRender();
    } else if (drag.kind === 'marquee') {
      renderer.marquee = { x1: drag.x1, y1: drag.y1, x2: sx, y2: sy };
      scheduleRender();
    } else if (drag.kind === 'comment') {
      renderer.annotationDrag = { x1: drag.startX, y1: drag.startY, x2: sx, y2: sy, arrow: drag.arrow };
      scheduleRender();
    } else if (drag.kind === 'radius') {
      const z = engine.getCamera().zoom;
      const delta = Math.round(((e.clientX - drag.startX) + (e.clientY - drag.startY)) * 0.5 / z);
      const pg = state.scene.pages[drag.pageIdx];
      const node = pg?.nodes.find((n) => n.id === drag.nodeId);
      if (node) {
        const nextR = Math.max(0, Math.min(Math.min(drag.orig.w, drag.orig.h) / 2, drag.orig.radius + delta));
        node.radius = nextR;
        drag.finalRadius = nextR;
        drag.moved = true;
        engine.patchNode(drag.pageIdx, drag.nodeId, { radius: nextR });
        renderer?.markBoardLive(drag.pageIdx);
        scheduleRender();
      }
    } else if (drag.kind === 'resize') {
      const z = engine.getCamera().zoom;
      let dx = (e.clientX - drag.startX) / z;
      let dy = (e.clientY - drag.startY) / z;
      const k = drag.handleKind;
      let { x, y, w, h } = drag.orig;
      const isCorner = k === 0 || k === 2 || k === 4 || k === 6;
      if (k === 2 || k === 3 || k === 4) w = Math.max(8, w + dx);
      if (k === 0 || k === 6 || k === 7) { const nw = Math.max(8, w - dx); x += w - nw; w = nw; }
      if (k === 4 || k === 5 || k === 6) h = Math.max(8, h + dy);
      if (k === 0 || k === 1 || k === 2) { const nh = Math.max(8, h - dy); y += h - nh; h = nh; }
      if (e.shiftKey && isCorner && drag.orig.h > 0) {
        const aspect = drag.orig.w / drag.orig.h;
        if (Math.abs(dx) >= Math.abs(dy)) {
          const nextH = Math.max(8, w / aspect);
          if (k === 0 || k === 2) y = drag.orig.y + (drag.orig.h - nextH);
          h = nextH;
        } else {
          const nextW = Math.max(8, h * aspect);
          if (k === 0 || k === 6) x = drag.orig.x + (drag.orig.w - nextW);
          w = nextW;
        }
      }
      const pg = state.scene.pages[drag.pageIdx];
      const node = pg?.nodes.find((n) => n.id === drag.nodeId);
      if (node) {
        node.x = Math.round(x); node.y = Math.round(y);
        node.w = Math.round(w); node.h = Math.round(h);
        drag.finalRect = { x: node.x, y: node.y, w: node.w, h: node.h };
        drag.moved = true;
        engine.patchNode(drag.pageIdx, drag.nodeId, drag.finalRect);
        renderer?.markBoardLive(drag.pageIdx);
        scheduleRender();
      }
    } else if (drag.kind === 'move') {
      const z = engine.getCamera().zoom;
      let dx = (e.clientX - drag.startX) / z;
      let dy = (e.clientY - drag.startY) / z;
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 3) return;
      if (e.shiftKey) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0;
      }
      drag.moved = true;
      const snap = engine.snapDrag(drag.pageIdx, drag.origs.map((o) => o.id), dx, dy, 6);
      drag.finalDx = Math.round(snap.dx);
      drag.finalDy = Math.round(snap.dy);
      const pg = state.scene.pages[drag.pageIdx];
      for (const o of drag.origs) {
        const node = pg?.nodes.find((n) => n.id === o.id);
        if (node) {
          node.x = o.x + drag.finalDx;
          node.y = o.y + drag.finalDy;
          engine.patchNode(drag.pageIdx, o.id, { x: node.x, y: node.y });
        }
      }
      renderer?.markBoardLive(drag.pageIdx);
      scheduleRender();
    }
  });

  window.addEventListener('blur',()=>{previewGesture=null;});
  window.addEventListener('mouseup', async (e) => {
    if(previewGesture){
      const g=previewGesture;
      previewGesture=null;
      canvas.style.cursor='default';
      if(!previewCurrent(g.generation)||state.runtimeState?.activePageScene?.id!==g.pageId)return;
      const dx=e.clientX-g.startX,dy=e.clientY-g.startY,dist=Math.hypot(dx,dy);
      const targetId=g.node.scopedId;
      if(dist<6){
        if(g.hasClick)await sendPreviewGesture(g.generation,'click',{targetId});
      }else if(g.hasDrag){
        await sendPreviewGesture(g.generation,'drag',{targetId,dx:Math.round(dx/g.zoom),dy:Math.round(dy/g.zoom)});
      }else if(g.hasSwipe&&dist>=24){
        const direction=Math.abs(dx)>=Math.abs(dy)?(dx<0?'left':'right'):(dy<0?'up':'down');
        await sendPreviewGesture(g.generation,'swipe',{targetId,direction});
      }
      return;
    }
    if (renderer.traceView) { trace.onMouseUp(e); return; }
    if (curtainDragging) { curtainDragging = false; return; }
    if (!drag) return;
    const d = drag;
    drag = null;
    canvas.style.cursor = state.tool === 'pan' ? 'grab' : state.tool === 'comment' ? 'crosshair' : 'default';

    if (d.kind==='move' && !d.moved && !deferInspector && inspectorVisible()){
      revealSelection();
      saveCamera();
    }
    if (d.kind === 'pan' || d.kind === 'artboard') {
      saveCamera();
      return;
    }
    if (d.kind === 'marquee') {
      const rect = canvas.getBoundingClientRect();
      const res = engine.marqueeQuery(d.x1, d.y1, e.clientX - rect.left, e.clientY - rect.top);
      renderer.marquee = null;
      if (res.pageIdx !== null && res.nodeIds?.length) {
        state.activePageId = state.scene.pages[res.pageIdx].id;
        state.selectedIds = res.nodeIds;
        engine.setSelection(res.pageIdx, state.selectedIds);
      }
      renderAll();
      return;
    }
    if (d.kind === 'comment') {
      renderer.annotationDrag = null;
      const rect = canvas.getBoundingClientRect();
      const sx2 = e.clientX - rect.left, sy2 = e.clientY - rect.top;
      const moved = Math.hypot(sx2 - d.startX, sy2 - d.startY);
      const kind = moved < 5 ? 'pin' : d.arrow ? 'arrow' : 'region';
      const from = d.worldPt(d.startClientX, d.startClientY);
      const to = kind === 'pin' ? null : d.worldPt(e.clientX, e.clientY);
      let nodeIds = d.hit?.scopedId ? [d.hit.scopedId] : [];
      if (kind === 'region') {
        const res = engine.marqueeQuery(d.startX, d.startY, sx2, sy2);
        nodeIds = (res.nodeIds || []).map((id) => `${d.page.id}/${id}`);
      }
      if (!nodeIds.length) {
        toast('请在画板图层上标记（点选或框选）', 'warn');
        scheduleRender();
        return;
      }
      state.tool = 'select';
      state.activePageId = d.page.id;
      const firstNode = d.page.nodes.find((n) => n.scopedId === nodeIds[0]);
      annotations.openDraft({
        kind,
        pageId: d.page.id,
        nodeIds,
        from,
        to,
        label: nodeIds.length === 1 ? layerDisplayName(firstNode, d.page) : `${nodeIds.length} 个图层`,
        anchor: { kind, from: { u: 1, v: 0 }, to: null },
      });
      renderAll();
      return;
    }
    if (d.kind === 'radius' && d.moved) {
      await dispatchCommands([{ type: 'setProperties', pageId: state.scene.pages[d.pageIdx].id, nodeId: d.nodeId, properties: { radius: d.finalRadius } }], '调整圆角');
      return;
    }
    if (d.kind === 'resize' && d.moved && d.finalRect) {
      const pageId = state.scene.pages[d.pageIdx].id;
      const cmds = [{ type: 'resizeNode', pageId, nodeId: d.nodeId, w: d.finalRect.w, h: d.finalRect.h }];
      if (d.finalRect.x !== d.orig.x || d.finalRect.y !== d.orig.y) {
        cmds.unshift({ type: 'moveNode', pageId, nodeId: d.nodeId, x: d.finalRect.x, y: d.finalRect.y });
      }
      await dispatchCommands(cmds, '调整尺寸');
      return;
    }
    if (d.kind === 'move' && d.moved) {
      engine.clearGuides();
      const cmds = d.origs.map((o) => ({
        type: 'moveNode',
        pageId: state.scene.pages[d.pageIdx].id,
        nodeId: o.id,
        x: o.x + (d.finalDx || 0),
        y: o.y + (d.finalDy || 0),
      }));
      await dispatchCommands(cmds, '移动图层');
    }
  });

  window.addEventListener('keydown', (e) => {
    if(document.querySelector('dialog[open]')||e.isComposing)return;
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); cmdk.toggle(); return; }
    if (mod && e.key.toLowerCase() === 'z' && !typing) {
      e.preventDefault();
      dispatchHistory(e.shiftKey ? 'redo' : 'undo');
      return;
    }
    if (renderer.traceView && !typing) {
      if (e.key === 'Escape') {
        state.selectedIds = [];
        engine.setSelection(activePageIndex(), []);
        renderAll();
      } else if (e.shiftKey && e.code === 'Digit1') {
        e.preventDefault();
        setPrototypeView('map');
      }
      return;
    }
    if (e.key === 'Escape') {
      if (previewControls?.isOpen()) { previewControls.close(); return; }
      if (cancelActiveDrag()) return;
      hideContextMenu();
      if (state.mode === 'preview') { exitPreview(); return; }
      state.tool = 'select';
      annotations.close();
      renderAll();
      return;
    }
    if (e.key === 'Alt' && state.mode !== 'preview') { state.altPressed = true; engine.setAltMode(true); scheduleRender(); }
    if (typing || e.isComposing) return;

    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSelected(); return; }
    if (mod && e.key.toLowerCase() === 'c' && state.selectedIds.length) { copySelected(); return; }
    if (mod && e.key.toLowerCase() === 'v' && clipboardNodes?.nodes?.length) { e.preventDefault(); pasteClipboard(); return; }

    if (e.code === 'Space') { e.preventDefault(); state.spacePressed = true; canvas.style.cursor = 'grab'; }
    else if (e.key === 'Tab') { e.preventDefault(); document.body.classList.toggle('focus-canvas'); trace.update(); scheduleRender(); }
    else if (e.shiftKey && e.code === 'Digit1' && state.mode !== 'preview') { e.preventDefault(); const ins = canvasSafeInsets(); engine.fitAll(ins.l, ins.t, ins.r, ins.b); scheduleRender(); saveCamera(); }
    else if (e.shiftKey && e.code === 'Digit2' && state.mode !== 'preview') { e.preventDefault(); const ins = canvasSafeInsets(); engine.fitSelection(ins.l + 16, ins.t + 16, ins.r + 16, ins.b + 16); scheduleRender(); saveCamera(); }
    else if (state.mode !== 'preview' && e.key.toLowerCase() === 'v') { state.tool = 'select'; renderAll(); }
    else if (state.mode !== 'preview' && e.key.toLowerCase() === 'h') { state.tool = 'pan'; renderAll(); }
    else if (state.mode !== 'preview' && e.key.toLowerCase() === 'c') { state.tool = 'comment'; canvas.style.cursor = 'crosshair'; renderAll(); }
    else if (state.mode !== 'preview' && e.key.toLowerCase() === 'r' && !mod) {
      placeNewNode({ type: 'box', w: 160, h: 100, fill: '#FFFFFF', radius: 12 }, '新建容器');
    } else if (state.mode !== 'preview' && e.key.toLowerCase() === 't' && !mod) {
      placeNewNode({ type: 'label', w: 180, h: 32, text: '双击编辑文字', fontSize: 18, color: '#1E2A24' }, '新建文本');
    } else if (e.key === 'ArrowLeft') { e.preventDefault(); nudgeSelected(e.shiftKey ? -10 : -1, 0); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); nudgeSelected(e.shiftKey ? 10 : 1, 0); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); nudgeSelected(0, e.shiftKey ? -10 : -1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); nudgeSelected(0, e.shiftKey ? 10 : 1); }
    else if ((e.key === 'Backspace' || e.key === 'Delete') && state.selectedIds.length && state.mode !== 'preview') {
      dispatchCommands(state.selectedIds.map((id) => ({ type: 'deleteNode', pageId: state.activePageId, nodeId: id })), '删除图层');
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') { state.spacePressed = false; canvas.style.cursor = 'default'; }
    if (e.key === 'Alt') { state.altPressed = false; engine.setAltMode(false); scheduleRender(); }
  });

  // Inline editor events (with live Rust WASM text preview!)
  const ed = $('inline-text-editor');
  ed.addEventListener('input', () => {
    if (editingText) livePatchNode(editingText.pageId, editingText.nodeId, { text: ed.value });
  });
  ed.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if(e.isComposing)return;
    if (e.key === 'Escape') { e.preventDefault(); commitInlineText(true); }
    else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitInlineText(false); }
  });
  ed.addEventListener('blur', () => commitInlineText(false));

  // Toolbar / Buttons
  document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => { state.tool = b.dataset.tool; renderAll(); }));
  document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    switchWorkMode(b.dataset.mode);
  }));
  $('btn-proto-trace').addEventListener('click', () => setPrototypeView('trace'));
  $('btn-proto-map').addEventListener('click', () => setPrototypeView('map'));
  $('btn-proto-autoflow')?.addEventListener('click', () => {
    state.prototypeAutoFlow = !state.prototypeAutoFlow;
    try { localStorage.setItem('zee-rp:v2-proto-autoflow', state.prototypeAutoFlow ? 'true' : 'false'); } catch {}
    if (state.prototypeAutoFlow) {
      engine.arrangeFlow();
      const ins = canvasSafeInsets();
      engine.fitAll(ins.l, ins.t + 36, ins.r, ins.b);
      toast(`已开启自动流向排版（${state.scene?.pages?.length || 0} 个画板）`);
    } else if (savedLayout) {
      state.scene.pages.forEach((page, idx) => {
        const ab = savedLayout.boards.get(page.id);
        if (ab) engine.setArtboardPos(idx, ab.x, ab.y);
      });
      const ins = canvasSafeInsets();
      engine.fitAll(ins.l, ins.t + 36, ins.r, ins.b);
      toast('已恢复设计视图画板位置');
    }
    renderAll();
  });
  $('btn-proto-relayout')?.addEventListener('click', () => {
    engine.arrangeFlow();
    const ins = canvasSafeInsets();
    engine.fitAll(ins.l, ins.t + 36, ins.r, ins.b);
    renderAll();
    toast(`已按跳转流向自动整理 ${state.scene?.pages?.length || 0} 个画板`);
  });
  $('btn-inspector').onclick=()=>{
    inspectorPreference=inspectorVisible()?'closed':'open';
    if(inspectorPreference==='open')document.body.classList.remove('focus-canvas');
    renderAll();
    if(inspectorVisible())revealSelection();
  };
  $('btn-outcomes').onclick=$('inspect-outcomes').onclick=()=>outcomes.open();
  $('project-home').onclick=$('btn-atlas').onclick=$('far-nav').onclick=()=>atlas.open();
  $('btn-pv-reset').addEventListener('click', () => enterPreview(state.activePageId));
  $('btn-pv-return').addEventListener('click', () => exitPreview());
  $('btn-pv-exit').addEventListener('click', () => switchWorkMode('design'));
  document.querySelectorAll('[data-ltab]').forEach((b) => b.addEventListener('click', () => { state.leftTab = b.dataset.ltab; renderLeftPanel(); }));
  $('layer-search').addEventListener('input', renderLeftPanel);
  $('layer-search').addEventListener('keydown',e=>{
    if(e.isComposing)return;
    if(e.key==='Enter')$('left-content').querySelector('.search-hit')?.click();
    if(e.key==='Escape'){e.stopPropagation();$('layer-search').value='';renderLeftPanel()}
  });
  $('btn-session-pill').addEventListener('click', () => annotations.openSessionPopover());
  $('btn-toggle-panels').addEventListener('click', () => { document.body.classList.toggle('focus-canvas'); trace.update(); scheduleRender(); });
  $('btn-theme').addEventListener('click', () => applyTheme(renderer.theme === 'light' ? 'dark' : 'light'));
  $('btn-cmdk').addEventListener('click', () => cmdk.open());
  $('btn-undo').addEventListener('click', () => dispatchHistory('undo'));
  $('btn-redo').addEventListener('click', () => dispatchHistory('redo'));
  $('btn-minimap').addEventListener('click', () => { state.showMinimap = !state.showMinimap; $('btn-minimap').classList.toggle('active', state.showMinimap); scheduleRender(); });
  $('btn-zoom-in').addEventListener('click', () => {
    if (renderer.traceView) { trace.zoomBy(1.25); return; }
    engine.zoomAt(renderer.width / 2, renderer.height / 2, 1.25); scheduleRender(); saveCamera();
  });
  $('btn-zoom-out').addEventListener('click', () => {
    if (renderer.traceView) { trace.zoomBy(0.8); return; }
    engine.zoomAt(renderer.width / 2, renderer.height / 2, 0.8); scheduleRender(); saveCamera();
  });
  $('btn-zoom-label').addEventListener('click', () => {
    if (renderer.traceView) { trace.zoomTo(1); return; }
    const c = engine.getCamera(); engine.zoomAt(renderer.width / 2, renderer.height / 2, 1 / c.zoom); scheduleRender(); saveCamera();
  });
  $('btn-zoom-fit').addEventListener('click', () => {
    if (renderer.traceView) { trace.fitCenter(); return; }
    const ins = canvasSafeInsets(); engine.fitPage(activePageIndex(), ins.l, ins.t, ins.r, ins.b); scheduleRender(); saveCamera();
  });
  $('btn-zoom-all').addEventListener('click', () => {
    if (renderer.traceView) { trace.fitView(); return; }
    if (state.mode !== 'preview') { const ins = canvasSafeInsets(); engine.fitAll(ins.l, ins.t, ins.r, ins.b); scheduleRender(); saveCamera(); }
  });

  $('tool-add-box').addEventListener('click', () => placeNewNode({ type: 'box', w: 160, h: 100, fill: '#FFFFFF', radius: 12 }, '新建容器'));
  $('tool-add-text').addEventListener('click', () => placeNewNode({ type: 'label', w: 180, h: 32, text: '双击编辑文字', fontSize: 18, color: '#1E2A24' }, '新建文本'));
  $('tool-add-btn').addEventListener('click', () => placeNewNode({ type: 'button', w: 160, h: 44, text: '主要按钮', fill: '#1C3328', color: '#FFFFFF', radius: 22 }, '新建按钮'));

  const align = (op, extra) => {
    if (state.selectedIds.length < 1) return;
    dispatchCommands([{ type: 'editNodes', select: { pageId: state.activePageId, nodeIds: state.selectedIds }, operation: op, ...extra }], '对齐图层');
  };
  $('al-left').addEventListener('click', () => align('align', { edge: 'left' }));
  $('al-center').addEventListener('click', () => align('align', { edge: 'centerX' }));
  $('al-right').addEventListener('click', () => align('align', { edge: 'right' }));
  $('al-top').addEventListener('click', () => align('align', { edge: 'top' }));
  $('al-dist-h').addEventListener('click', () => align('distribute', { axis: 'x' }));

  const triggerBrowserDownload = (url, filename) => {
    const a = document.createElement('a');
    a.href = url;
    if (filename) a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  $('btn-export-rp').addEventListener('click', async () => {
    const btn = $('btn-export-rp');
    if (btn.disabled) return;
    btn.disabled = true;
    toast('正在生成 .rp 文件…');
    try {
      const res = await fetch('/api/export-rp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ overwrite: true, baseRevision: state.appliedRevision }),
      });
      const data = await res.json();
      if (!data.ok) {
        toast(data.message || '导出失败', 'error', 5000);
        return;
      }
      const dlUrl = data.downloadUrl; if (!dlUrl) throw new Error('缺少下载凭证');
      triggerBrowserDownload(dlUrl, data.filename || 'prototype.rp');
      toast(`已开始下载 ${data.filename || 'prototype.rp'}`, 'info', 4000);
    } catch (err) {
      toast(`导出失败：${err.message}`, 'error', 5000);
    } finally {
      btn.disabled = false;
    }
  });
  $('btn-export-code').addEventListener('click', async () => {
    const btn = $('btn-export-code');
    if (btn.disabled) return;
    btn.disabled = true;
    toast('正在打包前端代码…');
    try {
      const res = await fetch('/api/export-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({baseRevision:state.appliedRevision}),
      });
      const data = await res.json();
      if (!data.ok) {
        toast(data.message || '导出失败', 'error', 5000);
        return;
      }
      const dlUrl = data.downloadUrl; if (!dlUrl) throw new Error('缺少下载凭证');
      triggerBrowserDownload(dlUrl, data.filename || 'prototype-code.zip');
      toast(`已开始下载 ${data.filename || 'prototype-code.zip'}`, 'info', 4000);
    } catch (err) {
      toast(`导出失败：${err.message}`, 'error', 5000);
    } finally {
      btn.disabled = false;
    }
  });

  $('minimap-canvas').addEventListener('click', (e) => {
    const r = e.target.getBoundingClientRect();
    const abs = engine.getArtboards();
    if (!abs.length) return;
    const minX = Math.min(...abs.map((a) => a.x)), minY = Math.min(...abs.map((a) => a.y));
    const maxX = Math.max(...abs.map((a) => a.x + a.w)), maxY = Math.max(...abs.map((a) => a.y + a.h));
    const s = Math.min((r.width - 16) / Math.max(1, maxX - minX), (r.height - 16) / Math.max(1, maxY - minY));
    const wx = minX + (e.clientX - r.left - (r.width - (maxX - minX) * s) / 2) / s;
    const wy = minY + (e.clientY - r.top - (r.height - (maxY - minY) * s) / 2) / s;
    const z = engine.getCamera().zoom;
    engine.setCamera(renderer.width / 2 - wx * z, renderer.height / 2 - wy * z, z);
    scheduleRender();
    saveCamera();
  });
}

function connectSse() {
  if (sse) try { sse.close(); } catch {}
  sse = new EventSource(`/api/events?clientId=human-v2`);
  sse.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'annotations') {
        annotations.sync();
      } else if (msg.type === 'annotation_stream') {
        annotations.onStream(msg);
      } else if (msg.type === 'revision' || msg.type === 'snapshot') {
        if (msg.doc && msg.scene) applyContext(msg);
        else refreshSnapshot();
      }
    } catch {}
  };
}

async function boot() {
  engine = await RustCanvasEngine.load('/wasm/zee_canvas_wasm.wasm');
  renderer = new GpuCanvasRenderer($('gpu-canvas'), engine, scheduleRender);
  previewControls = createPreviewControls({
    layerEl: $('preview-control-layer'),
    getCanvasRect: () => $('gpu-canvas').getBoundingClientRect(),
    getArtboard: () => engine.getArtboards()[0],
    getCamera: () => engine.getCamera(),
    async onSelectOption(node, value, generation) {
      const data = await previewRequest(generation,'input',{targetId:node.scopedId,value});
      if (!previewCurrent(generation) || !data) return;
      if (data.ok) applyRuntimeScene(data.state);
      else toast(data.message || '选择失败','warn');
    },
    async onCommitInput(node, value, generation) {
      const data = await previewRequest(generation,'input',{targetId:node.scopedId,value});
      if (!previewCurrent(generation) || !data) return;
      if (data.ok) applyRuntimeScene(data.state);
      else toast(data.message || '输入失败','warn');
    },
  });
  trace = createFlowTrace({
    state, engine, renderer, redraw: scheduleRender, esc,
    select(idx, ids) {
      state.activePageId = state.scene.pages[idx].id;
      state.selectedIds = ids;
      engine.setSelection(idx, ids);
      renderAll();
    },
  });
  atlas=createOverview({state,renderer,getIndex:()=>projectIndex,go:focusObject,esc});
  outcomes=createOutcomeView({state,esc,label:layerDisplayName,dispatchCommands,toast});
  let savedTheme = 'dark';
  try { savedTheme = localStorage.getItem('zee-rp:v2-theme') || 'dark'; } catch {}
  applyTheme(savedTheme);
  setupEvents();
  window.__STUDIO_STATE__ = state;
  window.__STUDIO_APP__ = {
    state,
    engine,
    renderer,
    trace,
    annotations,
    dispatchCommands,
    livePatchNode,
    scheduleRender,
    enterPreview,
    exitPreview,
    setTheme: applyTheme,
    openCommandPalette: () => cmdk.open(),
    setPanZoom(panX, panY, zoom) {
      engine.setCamera(panX, panY, zoom);
      scheduleRender();
    },
    setAltMeasure(pageIdx, hoverSx, hoverSy) {
      state.altPressed = true;
      engine.setAltMode(true);
      const res = engine.altMeasure(pageIdx, hoverSx, hoverSy);
      scheduleRender();
      return res;
    },
    clearAltMeasure() {
      state.altPressed = false;
      engine.setAltMode(false);
      scheduleRender();
    },
    selectNodes(ids, pageId = null) {
      if (pageId) state.activePageId = pageId;
      state.selectedIds = Array.isArray(ids) ? ids : [ids];
      engine.setSelection(activePageIndex(), state.selectedIds);
      renderAll();
    },
    fitAll() { const ins = canvasSafeInsets(); engine.fitAll(ins.l, ins.t, ins.r, ins.b); scheduleRender(); },
    fitPage(idx = activePageIndex()) { const ins = canvasSafeInsets(); engine.fitPage(idx, ins.l, ins.t, ins.r, ins.b); scheduleRender(); },
  };
  await refreshSnapshot();
  if (location.hash === '#prototype') await switchWorkMode('prototype');
  await annotations.sync();
  connectSse();
}

boot().catch((err) => {
  console.error(err);
  toast('Rust WASM 启动失败: '+err.message, 'error', 10000);
  const fallback=document.createElement('a');
  const url=new URL(location.href);
  url.pathname='/';
  url.searchParams.set('renderer','dom');
  fallback.href=url.href;
  fallback.textContent='Rust WASM 未能启动 · 使用旧版 DOM 画布';
  fallback.setAttribute('role','alert');
  Object.assign(fallback.style,{position:'fixed',top:'16px',left:'16px',padding:'12px',zIndex:'99999',background:'#fff',color:'#000'});
  document.body.appendChild(fallback);
});
