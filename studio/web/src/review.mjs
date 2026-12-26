import { state } from './state.mjs';
import { escapeHtml as esc, isInputFocused, showToast } from './ui.mjs';
import { getActivePageScene, layerDisplayName, updateWorkspaceChrome, workspaceBounds } from './view.mjs';
import { renderPageNodes, tokenCss } from './render.mjs';

const $ = (id) => document.getElementById(id);
const labels = {
  pending: '待处理',
  queued: '排队中',
  claimed: '已认领',
  running: '处理中',
  answered: '已回复',
  review: '待采纳',
  accepted: '已采纳',
  failed: '需重试',
  discarded: '已放弃',
  resolved: '已解决',
};
const closed = (n) => ['accepted', 'resolved', 'discarded'].includes(n.status);
const disabled = (n) => ['running', 'queued', 'claimed'].includes(n.status);
const option = (id, label, chosen) =>
  '<option value="' + esc(id) + '" ' + (id === chosen ? 'selected' : '') + '>' + esc(label) + '</option>';
const btn = (action, label, cls = '') => '<button data-note="' + action + '" class="' + cls + '">' + label + '</button>';
const row = (html) => '<div class="review-row review-actions">' + html + '</div>';
const version = () => ({ baseRevision: state.appliedRevision, contentHash: state.doc.contentHash });
const textValue = (v) =>
  v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v).slice(0, 100) : String(v).slice(0, 100);
const value = (v) => (/^#[a-f0-9]{6,8}$/i.test(v) ? '<i style="background:' + v + '"></i>' : '') + esc(textValue(v));
const number = (n) => '<span class="note-number">' + esc(String(n.number)) + '</span>';
const badge = (n) =>
  '<span class="review-status ' + esc(n.status) + '">' + esc(n.stale ? '原稿已变' : labels[n.status]) + '</span>';
const tip = (html) => '<div class="review-tip">' + html + '</div>';
const findPage = (id) => state.scene.pages.find((p) => p.id === id);
const targetFor = () => {
  const pg = getActivePageScene();
  const ids = state.selectedIds.map((id) => pg.nodes.find((n) => n.id === id)?.scopedId || pg.id + '/' + id);
  return {
    pageId: pg.id,
    nodeIds: ids.length ? ids : [pg.id + '/' + state.doc.pages.find((p) => p.id === pg.id).root.id],
    kind: ids.length ? 'pin' : 'chat',
    ...version(),
  };
};
const selectionLabel = (t) => {
  const pg = findPage(t.pageId);
  if (!pg) return '画板已移除';
  if (t.kind === 'chat' || t.anchor?.kind === 'chat') return pg.name + ' · 整个画板';
  const node = pg._nodeMap?.get(t.nodeIds[0]);
  return (
    pg.name +
    ' · ' +
    (t.nodeIds.length === 1 ? (node ? layerDisplayName(node, pg) : t.nodeIds[0]) : t.nodeIds.length + ' 个图层')
  );
};

export function setupReview({ selectPage, refreshSnapshot, fitWorkspace, updateCanvasTransform }) {
  const panel = $('review-panel'),
    body = $('review-body'),
    input = $('note-input'),
    pins = $('annotation-pins');
  const layer = $('proposal-layer'),
    viewport = $('canvas-viewport'),
    dragBox = $('annotation-drag');
  let store = { notes: [], binding: {} },
    draft,
    detail,
    currentId,
    drag,
    mode = 'inbox',
    view = 'before';
  const checked = new Set();
  let filter = 'open',
    pageFilter = '',
    session = state.sessionId,
    serial = 0,
    sending = false;
  let connection,
    connectionError = '',
    previewKey = '',
    lastAnchor = '',
    lastDetail = '',
    scheduled;
  const managed = new URLSearchParams(location.search).get('clientId') === 'managed_renderer';
  const agent=()=>store.providers?.find(a=>a.id===store.provider)||{name:'AI',id:'',installed:false};
  let connectSerial=0, switching=false;
  const current = () => store.notes.find((n) => n.id === currentId);
  const call = async (action, params = {}) => {
    const sid = state.sessionId;
    const response = await fetch('/api/annotations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Review': 'browser' },
      body: JSON.stringify({ sessionId: sid, action, provider:store.provider, ...params }),
    });
    const data = await response.json();
    if (!data.ok || sid !== state.sessionId) throw new Error(data.message || '工程已切换');
    return data;
  };
  const warn = (e) => showToast(e.message, 'error', 5000);
  const act = (fn) => (event) =>
    Promise.resolve()
      .then(() => fn(event))
      .catch(warn);
  function reset() {
    draft = null;
    detail = null;
    currentId = null;
    view = 'before';
    lastDetail = '';
    input.value = '';
  }
  function display(open) {
    if (open) document.body.classList.remove('focus-canvas');
    panel.hidden = !open;
    document.body.classList.toggle('review-open', open);
    $('btn-notes').setAttribute('aria-expanded', String(open));
    if (!open) {
      if (state.tool === 'comment') state.tool = 'select';
      updateWorkspaceChrome();
      view = 'before';
      drag = null;
      dragBox.hidden = true;
    }
    render();
    draw();
  }
  function setMode(next) {
    if (state.tool === 'comment') {
      state.tool = 'select';
      updateWorkspaceChrome();
    }
    reset();
    mode = next;
    display(true);
    if (next === 'chat') input.focus();
    if (next === 'settings') connect();
  }
  async function selectNote(id, focus = true) {
    reset();
    currentId = id;
    mode = 'detail';
    display(true);
    const n = current();
    if (focus && n && findPage(n.pageId)) {
      if (state.activePageId !== n.pageId) await selectPage(n.pageId);
      const r = geometry(n);
      if (r) {
        const b = workspaceBounds();
        if (
          r.x < b.left + 16 ||
          r.y < b.top + 16 ||
          r.x + r.w > b.left + b.width - 16 ||
          r.y + r.h > b.top + b.height - 16
        ) {
          if (r.w > b.width || r.h > b.height) fitWorkspace();
          else {
            state.panX += b.left + (b.width - r.w) / 2 - r.x;
            state.panY += b.top + (b.height - r.h) / 2 - r.y;
            updateCanvasTransform();
          }
        }
      }
    }
    await sync();
  }
  async function sync() {
    const key = ++serial;
    if (session !== state.sessionId) {
      checked.clear();
      session = state.sessionId;
      store = { notes: [], binding: {} };
      connection = null;
      pageFilter = '';
      mode = 'inbox';
      reset();
      display(false);
    }
    const next = await call('list');
    if (key !== serial) return;
    const providerChanged=store.provider!==next.provider;
    if(providerChanged){connection=null;connectionError='';connectSerial++;}
    store = next;
    if (currentId && current()) {
      const n = current(),
        signature = JSON.stringify([n.id, n.status, n.replies, n.proposalId, n.stale, n.error, state.appliedRevision]);
      if (lastDetail !== signature) {
        const result = await call('detail', { id: n.id });
        if (key !== serial) return;
        if (result.page && result.note.proposalId !== detail?.note?.proposalId) view = 'after';
        lastDetail = signature;
        detail = result;
      }
    }
    const count = store.notes.filter((n) => !closed(n)).length;
    $('note-count').hidden = !count;
    $('note-count').textContent = count;
    if (mode !== 'settings'||providerChanged) render();
    if(providerChanged && mode==='settings'&&!panel.hidden) void connect();
    draw();
  }
  state.syncReview = () => {
    if (managed && panel.hidden) return;
    clearTimeout(scheduled);
    scheduled = setTimeout(() => sync().catch(warn), 50);
  };
  const header = () =>
    '<div class="review-row" id="annotate-selected" hidden>' + btn('new', '＋ 批注所选图层', 'soft') + '</div>';
  function inbox() {
    const notes = store.notes.filter(
      (n) =>
        (!pageFilter || n.pageId === pageFilter) &&
        (filter === 'open' ? !closed(n) : filter === 'done' ? closed(n) : filter === 'all' || filter === n.status),
    );
    const options = [
      ['open', '未解决'],
      ['review', '待采纳'],
      ['pending', '待处理'],
      ['done', '已完成'],
      ['all', '全部状态'],
    ];
    const toolbar =
      '<div class="review-row review-filter"><select id="note-filter" aria-label="状态筛选">' +
      options.map(([v, k]) => option(v, k, filter)).join('') +
      '</select><select id="note-page" aria-label="画板筛选">' +
      option('', '全部画板', pageFilter) +
      state.scene.pages.map((p) => option(p.id, p.name, pageFilter)).join('') +
      '</select></div>';
    const empty =
      '<div class="review-empty"><svg class="art" viewBox="0 0 120 88" fill="none" aria-hidden="true"><rect x="14" y="15" width="77" height="56" rx="7" fill="#30343c" stroke="#515765"/><path d="M25 31h37m-37 9h25m-25 9h44" stroke="#757d89" stroke-width="3" stroke-linecap="round"/><circle cx="88" cy="24" r="21" fill="#d9ff72"/><path d="M68 24v22l19-10" fill="#d9ff72"/><path d="M88 15v18m-9-9h18" stroke="#263011" stroke-linecap="round" stroke-width="2"/><path d="M64 53l5 25 5-10 11-2z" fill="white" stroke="#22252b" stroke-width="2"/></svg><h3>' +
      (store.notes.length ? '没有匹配的批注' : '在画布上留下第一条批注') +
      '</h3>' +
      tip('按 <kbd>C</kbd> 点选图层，拖动框选多个图层。<br>按住 Shift 拖动可标出移动方向。') +
      btn('mark', '在画布上标记') +
      '</div>';
    const batch = notes.filter((n) => !n.stale && n.status === 'pending');
    const items = notes
      .map(
        (n) =>
          '<div class="review-row">' +
          (batch.length > 1 && n.status === 'pending' && !n.stale
            ? '<input type="checkbox" aria-label="选中批注 ' +
              esc(n.number) +
              '" data-check="' +
              esc(n.id) +
              '" ' +
              (checked.has(n.id) ? 'checked' : '') +
              '>'
            : '') +
          '<button class="note-item" data-open="' +
          esc(n.id) +
          '"><div class="review-row">' +
          number(n) +
          '<small>' +
          esc(findPage(n.pageId)?.name || n.pageId) +
          '</small><span class="review-spacer"></span>' +
          badge(n) +
          '</div><p>' +
          esc(n.text) +
          '</p></button></div>',
      )
      .join('');
    const count = batch.filter((n) => checked.has(n.id)).length;
    return (
      toolbar +
      header() +
      (items || empty) +
      (items
        ? row(
            btn('mark', '＋ 标记', 'soft') +
              (batch.length && agent().installed
                ? btn('batch', (count ? '处理所选 · ' : '处理待办 · ') + Math.min(30, count || batch.length), 'primary')
                : ''),
          )
        : '') +
      (batch.length ? row(btn('copy', '复制给已有对话', 'soft')) : '') +
      tip('选择工具可直接发送。想接着已有对话处理时，保存批注后复制给它。')
    );
  }
  function settings() {
    const a=agent(),b=store.binding, models=connection?.models||[];
    const chosen=models.find(m=>m.model===b.model);
    const status=connectionError?esc(connectionError):connection?
      '<span class="review-live">● '+(a.id==='codex'?'已连接':'已检测到')+'</span> · '+esc(connection.auth):
      a.manual?'保存批注后复制到任意支持 MCP 或本机 HTTP 的 AI 对话。':a.installed?'正在检查本机工具…':'未找到命令行。可复制给已有对话，安装后点重新检测。';
    let form='<h3>'+esc(a.name)+' · 工程对话</h3>'+tip(status);
    if(a.installed) {
      form+='<label for="bind-thread">对话来源</label><select id="bind-thread">'+
        option('',b.threadId?'继续本工程对话 · '+b.threadId.slice(-8):b.forkFrom?'已关联，发送时创建分支':'首次发送时新建','')+
        option('new','新建独立工程对话')+(a.fork?option('fork','关联已有对话（创建分支）'):'')+'</select>';
      if(a.fork)form+='<div id="fork-controls" hidden><label for="find-thread">按对话内容查找</label><div class="review-row"><input id="find-thread" placeholder="搜索本机对话">'+
        btn('lookup','搜索','soft')+'</div><select id="fork-thread" aria-label="选择来源对话"></select>'+
        tip('首次发送时复制上下文，后续只写入工程分支，不打断原对话。')+'</div>';
      if(a.models)form+='<label for="note-model">模型</label>'+(a.models==='custom'?
        '<input id="note-model" maxlength="150" placeholder="留空跟随本机配置" value="'+esc(b.model)+'">':
        '<select id="note-model">'+option('','跟随 '+a.name+(connection?.model?' · '+connection.model:''),b.model)+
        (b.model&&!chosen?option(b.model,b.model,b.model):'')+
        models.map(m=>option(m.model,m.name,b.model)).join('')+'</select>');
      if(a.efforts)form+='<label for="note-effort">推理强度</label><select id="note-effort">'+efforts(chosen,b.effort)+'</select>';
      if(!a.models)form+=tip('模型及推理参数沿用本机 '+esc(a.name)+' 设置。');
    }
    return form+'<label for="note-rules">工程设计约束 · 所有工具共用</label><textarea id="note-rules" maxlength="4000" rows="3" placeholder="如保留所有文案，使用项目中的品牌色">'+esc(store.constraints)+'</textarea>'+
      tip('各工具独立保存工程对话。发送时会附上这条批注的讨论、候选和所选图层'+(a.image?'及局部截图':'')+'。采纳后才会写入原稿。')+
      row((a.manual?'':btn('connect','重新检测','soft'))+btn('configure','保存设置','primary'));
  }
  function efforts(model, effort) {
    return option('','跟随 '+agent().name,effort)+(model?.efforts||agent().efforts||[]).map(v=>option(v,v,effort)).join('');
  }
  async function connect() {
    const request=++connectSerial,id=store.provider;
    if(!id||agent().manual) return;
    connectionError='';
    try{
      const status=await call('connect');
      if(request!==connectSerial||store.provider!==id)return;
      connection=status;
      if(!agent().installed)await sync();
    }catch(e){
      if(request!==connectSerial||store.provider!==id)return;
      connectionError=e.message;
    }
    if(mode==='settings'&&!panel.hidden&&request===connectSerial){
      const typed=$('note-rules')?.value;
      render();
      if(typed!=null)$('note-rules').value=typed;
    }
  }
  function renderProvider(){
    const a=agent(),field=$('note-provider');
    if(store.providers)field.innerHTML=store.providers.map(item=>option(item.id,item.name+(item.installed?'':' · 复制'),a.id)).join('');
    field.disabled=!store.providers||switching||!!store.running||!!store.queue?.length;
    const capability=$('note-capability');
    capability.textContent=a.installed?(a.image?'图层 + 截图':'仅图层'):'复制交接';
    capability.title=a.installed?'本机调用 '+a.name+'，发送批注、讨论、约束、图层和布局'+(a.image?'与局部截图':'，不发送截图'):a.manual?'复制到支持 MCP 或本机 HTTP 的对话':'未检测到该工具的命令行，保存后复制给已有对话';
    $('note-send-label').textContent=a.installed?'发送':'保存并复制';
    const send=panel.querySelector('[data-note=send]');
    send.title=capability.title;
    send.disabled=!store.providers||switching;
  }
  function conversation() {
    const n = current();
    if (!n) return '';
    const replies = (detail?.messages || [])
      .map(
        (m) =>
          '<div class="review-thread ' +
          (m.author === '我' ? 'self' : '') +
          '"><small>' +
          esc(m.author) +
          '</small><p>' +
          esc(m.text) +
          '</p></div>',
      )
      .join('');
    const title =
      '<div class="review-row">' +
      btn('inbox', '‹ 返回') +
      number(n) +
      '<span class="review-spacer"></span>' +
      badge(n) +
      '</div>';
    let status = n.error ? '<div class="review-error">' + esc(n.error) + '</div>' : '';
    if (n.stale && !disabled(n))
      status +=
        tip('原稿已更新。目标没变时可以在最新稿上重新预览，也可重置候选后重新提问。') +
        row(
          btn('refresh', '重置候选', 'soft') +
            (n.status === 'review' ? btn('rebase', '在新稿上预览', 'primary') : '') +
            btn('discard', '放弃', 'danger'),
        );
    if (n.status === 'pending' && !n.stale) status += row(btn('copy', '复制给已有对话', 'soft'));
    if (disabled(n))
      status += row(
        '<span class="review-live">' +
          esc(n.agent || (store.running === n.id ? store.progress : labels[n.status])) +
          '</span><span class="review-spacer"></span>' +
          btn('cancel', '停止', 'soft'),
      );
    let compare = '';
    if (detail?.page && !n.stale && n.proposalId === detail.note.proposalId) {
      const modes = [
        ['before', '原稿'],
        ['after', '修改后'],
        ['ghost', '叠加'],
      ];
      const diff = detail.diff.changes
        .slice(0, 16)
        .map(
          (c) =>
            '<div class="diff-line"><span title="' +
            esc(c.path.join('/')) +
            '">' +
            esc(c.path.at(-1)) +
            '</span><b>' +
            value(c.before) +
            ' → ' +
            value(c.after) +
            '</b></div>',
        )
        .join('');
      compare =
        '<div class="review-row compare-tools">' +
        modes.map(([v, t]) => btn(v, t, v === view ? 'active' : '')).join('') +
        '</div>' +
        '<small>' +
        detail.diff.total +
        ' 项变化 · 影响 ' +
        detail.affected.length +
        ' 个图层</small>' +
        diff +
        (detail.shifted?.length ? tip('关联布局变化 · ' + esc(detail.shifted.slice(0, 8).join('、'))) : '') +
        (detail.diagnostics?.length ? tip('布局提示 · ' + esc(detail.diagnostics[0].message)) : '');
      if (n.status === 'review')
        compare += row(
          btn('discard', '放弃', 'danger') + btn('continue', '继续改', 'soft') + btn('accept', '采纳修改', 'primary'),
        );
    }
    return (
      title +
      '<div class="review-thread self"><p>' +
      esc(n.text) +
      '</p></div>' +
      replies +
      status +
      compare +
      (closed(n)
        ? tip(n.status === 'accepted' ? '已写入 r' + n.acceptedRevision + '，可从工具栏撤销。' : '此批注已结束。')
        : !disabled(n) && n.status !== 'review'
          ? row(btn('resolve', '标为解决', 'soft') + (!n.stale && agent().installed ? btn('retry', '交给 '+esc(agent().name), 'primary') : ''))
          : '')
    );
  }
  function render() {
    if (panel.hidden) return;
    renderProvider();
    const n = current();
    panel
      .querySelectorAll('.review-head button')
      .forEach((el) =>
        el.classList.toggle('active', el.dataset.note === (mode === 'detail' || mode === 'draft' ? 'inbox' : mode)),
      );
    const scroll = body.scrollTop;
    body.innerHTML =
      mode === 'settings'
        ? settings()
        : mode === 'inbox'
          ? inbox()
          : mode === 'detail'
            ? conversation()
            : mode === 'chat'
              ? '<h3>与 '+esc(agent().name)+' 讨论设计</h3>' +
                tip('每次发送都会保留在本工程。选中图层后可以局部修改，未选择时将使用当前画板。') +
                store.notes
                  .filter((n) => n.anchor.kind === 'chat' || n.replies)
                  .slice(0, 30)
                  .map(
                    (n) =>
                      '<button class="note-item" data-open="' +
                      esc(n.id) +
                      '"><div class="review-row">' +
                      number(n) +
                      badge(n) +
                      '</div><p>' +
                      esc(n.text) +
                      '</p></button>',
                  )
                  .join('')
              : '<h3>新批注</h3><div class="review-thread">' +
                esc(selectionLabel(draft)) +
                '</div>' +
                tip('标记会跟随图层。仅保存后可交给原对话处理，或直接在这里发送。') +
                row(btn('mark', '重新标记', 'soft') + btn('inbox', '取消'));
    body.scrollTop = scroll;
    $('note-composer').hidden = mode === 'settings' || mode === 'inbox' || (n && (closed(n) || disabled(n) || n.stale));
    input.placeholder = n ? '继续修改或回复…' : '写下修改意见或提问…';
    panel.querySelector('[data-note=save]').textContent = n ? '仅回复' : '仅保存';
    lastAnchor = '';
    updateTarget();
  }
  function updateTarget() {
    if (panel.hidden) return;
    if (mode === 'inbox' && $('annotate-selected')) $('annotate-selected').hidden = !state.selectedIds.length;
    if ($('note-composer').hidden) return;
    const label = selectionLabel(draft || current() || targetFor());
    if (lastAnchor !== label) $('note-target').textContent = lastAnchor = label;
  }
  function geometry(n) {
    const pg = findPage(n.pageId);
    if (!pg) return null;
    const nodes = n.nodeIds.map((id) => pg._nodeMap?.get(id));
    if (!nodes.every(Boolean)) return null;
    const x = Math.min(...nodes.map((t) => t.x)),
      y = Math.min(...nodes.map((t) => t.y));
    return {
      x: state.panX + (pg._stageX + pg.board.shellPad + x) * state.zoom,
      y: state.panY + (pg._stageY + pg.board.shellPad + y) * state.zoom,
      w: Math.max(...nodes.map((t) => t.x + t.w - x)) * state.zoom,
      h: Math.max(...nodes.map((t) => t.y + t.h - y)) * state.zoom,
    };
  }
  function draw() {
    if (state.mode !== 'design') {
      if (!panel.hidden) display(false);
      pins.innerHTML = '';
      layer.hidden = true;
      return;
    }
    updateTarget();
    const n = current();
    const preview =
      !document.body.classList.contains('focus-canvas') &&
      !panel.hidden &&
      n?.proposalId &&
      detail?.page &&
      n.proposalId === detail.note.proposalId &&
      state.appliedRevision === n.baseRevision &&
      state.activePageId === n.pageId &&
      view !== 'before';
    layer.hidden = !preview;
    if (preview) {
      const pg = findPage(n.pageId),
        b = pg.board,
        z = state.zoom;
      if (previewKey !== n.proposalId) {
        const screen = document.querySelector('#screen-root');
        const trim = [...(screen?.querySelectorAll(':scope > .artboard-island') || [])].map((el) => el.outerHTML).join('');
        layer.innerHTML =
          '<div class="artboard-screen" style="width:100%;height:100%;' +
          tokenCss() +
          '">' +
          trim +
          renderPageNodes(detail.page) +
          '</div>';
        const changed = new Set(detail.affected);
        for (const el of layer.querySelectorAll('.studio-node')) {
          if (changed.has(el.dataset.scopedId) || changed.has(el.dataset.nodeId)) el.classList.add('changed');
          el.removeAttribute('data-node-id');
          el.removeAttribute('data-scoped-id');
        }
        previewKey = n.proposalId;
      }
      Object.assign(layer.style, {
        left: state.panX + (pg._stageX + b.shellPad) * z + 'px',
        top: state.panY + (pg._stageY + b.shellPad) * z + 'px',
        width: b.screenW + 'px',
        height: b.screenH + 'px',
        transform: 'scale(' + z + ')',
        opacity: view === 'ghost' ? '0.52' : '1',
        borderRadius: b.screenRadius + 'px',
      });
      layer.style.setProperty('--review-z', z);
    } else if (previewKey) {
      layer.replaceChildren();
      previewKey = '';
    }
    if (managed && panel.hidden) return;
    const markers = store.notes.filter((v) => !closed(v) && v.anchor.kind !== 'chat');
    if (draft) markers.push({ ...draft, number: '+', anchor: draft.anchor });
    pins.innerHTML = markers
      .map((v) => {
        const r = geometry(v);
        if (!r) return '';
        const chosen = v.id === currentId && !panel.hidden;
        const a = v.anchor;
        const x = r.x + r.w * (a?.from?.u ?? 1),
          y = (a?.kind || v.kind) === 'pin' ? r.y - 3 : r.y + r.h * (a?.from?.v ?? 0);
        let outline = '';
        if (chosen || v.kind || a.kind === 'region')
          outline =
            '<div class="note-outline" style="left:' +
            r.x +
            'px;top:' +
            r.y +
            'px;width:' +
            r.w +
            'px;height:' +
            r.h +
            'px"></div>';
        if (a?.kind === 'arrow' && a.to) {
          const dx = r.x + r.w * a.to.u - x,
            dy = r.y + r.h * a.to.v - y;
          outline +=
            '<svg class="leader" style="left:' +
            x +
            'px;top:' +
            y +
            'px"><path d="M0 0L' +
            dx +
            ' ' +
            dy +
            '" stroke="#d9ff72" stroke-width="2"/><path d="M0 0l-10 -4v8Z" fill="#d9ff72" transform="translate(' +
            dx +
            ' ' +
            dy +
            ') rotate(' +
            (Math.atan2(dy, dx) * 180) / Math.PI +
            ')"/></svg>';
        }
        return (
          outline +
          '<button class="pin ' +
          (chosen ? 'chosen ' : '') +
          (disabled(v) ? 'busy' : '') +
          '" style="left:' +
          x +
          'px;top:' +
          y +
          'px" data-open="' +
          esc(v.id) +
          '" title="' +
          esc(v.text || '新批注') +
          '">' +
          esc(String(v.number)) +
          '</button>'
        );
      })
      .join('');
  }
  state.refreshReview = draw;
  function compose(target) {
    reset();
    mode = 'draft';
    draft = target;
    const r = geometry(draft);
    if (r && target.from) {
      const pg = findPage(target.pageId),
        z = state.zoom;
      const point = (p) => ({
        u: (state.panX + (pg._stageX + pg.board.shellPad + p.x) * z - r.x) / Math.max(1, r.w),
        v: (state.panY + (pg._stageY + pg.board.shellPad + p.y) * z - r.y) / Math.max(1, r.h),
      });
      target.anchor = { kind: target.kind, from: point(target.from), to: target.to ? point(target.to) : null };
    }
    state.tool = 'select';
    updateWorkspaceChrome();
    display(true);
    input.focus();
  }
  function mark() {
    if (state.mode !== 'design') return;
    reset();
    mode = 'inbox';
    state.tool = 'comment';
    updateWorkspaceChrome();
    display(true);
    viewport.focus({ preventScroll: true });
  }
  viewport.addEventListener(
    'mousedown',
    (e) => {
      if (e.target.closest('[data-workspace-chrome]') || state.mode !== 'design' || state.spacePressed || e.button !== 0)
        return;
      if (!layer.hidden && state.tool !== 'pan') {
        e.stopImmediatePropagation();
        showToast('正在对比候选稿，切回原稿即可编辑');
        return;
      }
      if (state.tool !== 'comment') return;
      e.stopImmediatePropagation();
      e.preventDefault();
      const screen = e.target.closest('.artboard-screen');
      if (!screen) {
        showToast('请从画板内开始标记', 'warn');
        return;
      }
      const pg = findPage(screen.dataset.pageId);
      const rect = screen.getBoundingClientRect(),
        z = state.zoom;
      const world = (x, y) => ({ x: (x - rect.x) / z, y: (y - rect.y) / z });
      drag = {
        pg,
        world,
        x: e.clientX,
        y: e.clientY,
        id: e.target.closest('[data-scoped-id]')?.dataset.scopedId,
        arrow: e.shiftKey,
        ...version(),
      };
    },
    true,
  );
  window.addEventListener('mousemove', (e) => {
    if (!drag) return;
    const { x, y } = drag;
    dragBox.hidden = false;
    Object.assign(dragBox.style, {
      left: Math.min(x, e.clientX) + 'px',
      top: Math.min(y, e.clientY) + 'px',
      width: Math.abs(x - e.clientX) + 'px',
      height: Math.abs(y - e.clientY) + 'px',
    });
  });
  window.addEventListener('mouseup', (e) => {
    if (!drag) return;
    const { pg, x, y, id, arrow, world, baseRevision } = drag;
    drag = null;
    dragBox.hidden = true;
    if (baseRevision !== state.appliedRevision || findPage(pg.id) !== pg) {
      showToast('画板已刷新，请重新标记', 'warn');
      return;
    }
    const from = world(x, y),
      to = world(e.clientX, e.clientY);
    const kind = Math.hypot(x - e.clientX, y - e.clientY) < 5 ? 'pin' : arrow ? 'arrow' : 'region';
    let nodeIds = id ? [id] : [];
    if (kind === 'region') {
      const l = Math.min(from.x, to.x),
        r = Math.max(from.x, to.x),
        t = Math.min(from.y, to.y),
        b = Math.max(from.y, to.y);
      const nodes = pg.nodes.filter(
        (n) =>
          n.visible &&
          !n.locked &&
          n.type !== 'phone-shell' &&
          !n.rowInstanceScope &&
          n.x < r &&
          n.y < b &&
          n.x + n.w > l &&
          n.y + n.h > t,
      );
      // Intersect leaf nodes, never silently grant write access to a covering background.
      nodeIds = nodes
        .filter(
          (n) =>
            !(n.x <= l && n.x + n.w >= r && n.y <= t && n.y + n.h >= b) &&
            !nodes.some((child) => child.parentScopedId === n.scopedId),
        )
        .map((n) => n.scopedId);
      if (!nodeIds.length && id && pg._nodeMap.get(id)?.depth > 1) nodeIds = [id];
    }
    if (!nodeIds.length || nodeIds.length > 200) {
      showToast('请标记 1–200 个具体图层', 'warn');
      return;
    }
    if (state.activePageId !== pg.id) void selectPage(pg.id);
    compose({ kind, pageId: pg.id, nodeIds, from, to: kind === 'pin' ? null : to, ...version() });
  });
  window.addEventListener('blur', () => {
    drag = null;
    dragBox.hidden = true;
  });
  window.addEventListener(
    'keydown',
    (e) => {
      if (isInputFocused() || e.isComposing || state.mode !== 'design' || e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.key.toLowerCase() === 'c') {
        e.preventDefault();
        mark();
      }
      if (e.key === 'Escape' && (drag || state.tool === 'comment' || !panel.hidden)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        display(false);
      }
    },
    true,
  );
  $('tool-comment').addEventListener('click', mark);
  $('btn-notes').addEventListener('click', () => {
    if (state.mode !== 'design') {
      showToast('请先切回设计模式');
      return;
    }
    if (!panel.hidden) display(false);
    else {
      display(true);
      state.syncReview();
    }
  });
  pins.addEventListener(
    'click',
    act((e) => {
      const id = e.target.closest('[data-open]')?.dataset.open;
      if (id) return selectNote(id);
    }),
  );
  async function copyNotes(ids){
          const url = location.origin;
          const text =
            '请处理 ' +
            url +
            ' 的画布批注 ' +
            ids.join('、') +
            '。调用 studio_operations({url:"' +
            url +
            '",action:"annotations",note:{action:"read",id}}) 查看选区与截图。用 note.action=propose 提交 id、baseRevision、commands、message，或用 reply 提问。只提交候选，留给我在 Chrome 采纳。若当前连接还不支持 annotations，可向 ' +
            url +
            '/api/annotations 发送 POST，带 X-Studio-Review: mcp，JSON 请求体直接使用上述 note 对象。';
          await navigator.clipboard.writeText(text);
          showToast('已复制，粘贴到已有 AI 对话即可');
  }
  async function save(send) {
    if(switching||!store.provider)return;
    const provider=store.provider,manual=!agent().installed;
    if (sending || !input.value.trim()) {
      if (!sending) input.focus();
      return;
    }
    sending = true;
    try {
      let id = currentId;
      if (mode === 'detail' && id) await call('reply', { id, message: input.value });
      else {
        const res = await call('create', { ...(draft || targetFor()), text: input.value });
        id = res.note.id;
      }
      input.value = '';
      await sync();
      await selectNote(id, false);
      if (send) { if(manual) await copyNotes([id]);else await call('submit', { id,provider }); }
      await sync();
    } finally {
      sending = false;
    }
  }
  input.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      save(true).catch(warn);
    }
  });
  const lookup = async () => {
    const field = $('fork-thread');
    field.innerHTML = option('', '正在读取…');
    const { threads } = await call('threads', { search: $('find-thread').value });
    field.innerHTML =
      option('', '选择来源对话') +
      threads
        .filter((t) => !t.busy)
        .map((t) => option(t.id, t.name + ' · ' + t.id.slice(-6)))
        .join('');
  };
  panel.addEventListener(
    'change',
    act(async (e) => {
      const el = e.target;
      if (el.dataset.check) {
        if (el.checked) checked.add(el.dataset.check);
        else checked.delete(el.dataset.check);
        render();
      }
      if(el.id==='note-provider'){
        const next=el.value;
        if(!next||switching||next===store.provider)return;
        switching=true;el.disabled=true;
        const rules=$('note-rules')?.value;
        try{
          await call('provider',{provider:next});
          await sync();
        }finally{
          switching=false;
          render();
          if(rules!=null&&$('note-rules'))$('note-rules').value=rules;
        }
        return;
      }
      if (el.id === 'note-filter') {
        filter = el.value;
        render();
      }
      if (el.id === 'note-page') {
        pageFilter = el.value;
        render();
      }
      if (el.id === 'bind-thread') {
        if($('fork-controls')) $('fork-controls').hidden = el.value !== 'fork';
        if (el.value === 'fork') await lookup();
      }
      if (el.id === 'note-model' && $('note-effort') && agent().models==='list') $('note-effort').innerHTML = efforts(connection?.models?.find((m) => m.model === el.value));
    }),
  );
  panel.addEventListener(
    'click',
    act(async (e) => {
      const button = e.target.closest('button');
      if (!button) return;
      if (button.dataset.open) return selectNote(button.dataset.open);
      const action = button.dataset.note,
        id = currentId;
      if (['inbox', 'settings', 'chat'].includes(action)) return setMode(action);
      if (action === 'close') return display(false);
      if (action === 'mark') return mark();
      if (action === 'new') return compose(targetFor());
      if (action === 'save' || action === 'send') return save(action === 'send');
      if (action === 'connect') return connect();
      if (action === 'lookup') return lookup();
      if (action === 'configure') {
        const choice = $('bind-thread')?.value;
        if (choice === 'fork' && !$('fork-thread').value) throw new Error('请先选择要关联的对话');
        await call('settings', {
          newThread: choice === 'new',
          forkFrom: choice === 'fork' ? $('fork-thread').value : null,
          model: $('note-model')?.value.trim()||'',
          effort: $('note-effort')?.value||'',
          constraints: $('note-rules').value,
        });
        await sync();
        setMode('chat');
        showToast('工程对话设置已保存');
        return;
      }
      if (['before', 'after', 'ghost'].includes(action)) {
        view = action;
        render();
        draw();
        return;
      }
      if (action === 'continue') {
        input.focus();
        return;
      }
      if (action === 'batch' || action === 'copy') {
        const pending = store.notes.filter(
          (n) => n.status === 'pending' && !n.stale && (!pageFilter || n.pageId === pageFilter),
        );
        const selected = pending.filter((n) => checked.has(n.id));
        const ids = id ? [id] : (selected.length ? selected : pending).slice(0, 30).map((n) => n.id);
        if (action === 'copy') {
          await copyNotes(ids);
          return;
        }
        await call('submit', { ids });
        ids.forEach((id) => checked.delete(id));
      } else if (action === 'retry') await call('submit', { id });
      else if (action === 'accept') {
        await call('accept', { id, proposalId: detail.note.proposalId });
        await refreshSnapshot();
        showToast('已采纳，⌘ Z 可一次撤销');
      } else if (action === 'rebase') await call(action, { id, ...version(), proposalId: current().proposalId });
      else if (['resolve', 'cancel', 'discard', 'refresh'].includes(action)) await call(action, { id, ...version() });
      await sync();
    }),
  );
  if (!managed) state.syncReview();
}
