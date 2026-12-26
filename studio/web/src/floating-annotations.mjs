// Floating In-Canvas Annotation Bubble + Unified Left AI Workspace + Live Streaming Trace + Multi-Agent Popover.

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const STATUS_LABEL = {
  pending: '待处理',
  queued: '排队中',
  claimed: '会话处理中',
  running: '执行中',
  answered: '已回复',
  review: '待采纳',
  accepted: '已采纳',
  failed: '需重试',
  discarded: '已放弃',
  resolved: '已解决',
};

const SCOPE_LABEL = {
  selection: '选区',
  page: '整页',
  project: '全站',
};

function renderTraceHtml(trace, progress) {
  const items = (trace || []).filter(ev=>ev?.kind==='tool').slice(-8);
  if (!items.length && !progress) return '';
  return items.map(()=>'<div class="fb-trace-item tool"><i>⚙</i><span>处理候选</span></div>').join('') ||
    '<div class="fb-trace-item thinking"><i>◌</i><span>'+esc(progress)+'</span></div>';
}

export function createFloatingAnnotations({
  bubbleEl,
  popoverEl,
  pillEl,
  pillTextEl,
  badgeEl,
  getState,
  getAnchorScreenPos,
  setProposalOverlay,
  onCompare,
  onFocusPage,
  onRefreshDoc,
  onAnnotationsChanged,
  onToast,
}) {
  let store = { notes: [], hostSession: {}, providers: [], provider: 'codex', liveHostConnected: false, liveHostAgent: null, daemonConnected: false, runningTrace: [] };
  let activeId = null;
  let draft = null; // { pageId, nodeIds, kind, from, to, anchor, scopeMode }
  let detail = null;
  let viewMode = 'curtain'; // 'after' | 'before' | 'curtain' | 'ghost'
  let curtainSplit = 0.5;
  let previewPageId = null;
  let busySending = false;
  let manualPos = null; // { left, top } while user dragged the bubble
  let connStatus = { provider: null, loading: false, auth: '', model: null, models: [], error: '' };
  let connectSeq = 0;
  let switchingProvider = false;
  let inboxEl = null;
  let composerDraft = '';
  let composerScope = 'page';

  const isClosed = (n) => ['accepted', 'resolved', 'discarded'].includes(n.status);
  const activeProvider = () => (store.providers || []).find((a) => a.id === store.provider)
    || { id: store.provider || 'codex', name: store.provider || 'AI', installed: false };

  async function api(action, params = {}) {
    const { sessionId } = getState();
    if (action==='submit') {
      const hs=store.hostSession||{};
      params={...params,delivery:store.liveHostConnected?'live-relay':store.provider==='codex'&&hs.threadId&&hs.mode==='same-session'?'same-session':'runner'};
    }
    const res = await fetch('/api/annotations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Studio-Review': 'browser' },
      body: JSON.stringify({ sessionId, action, provider: store.provider, ...params }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.message || '批注操作失败');
    return data;
  }

  function updateSessionPill() {
    const hs = store.hostSession || {};
    const ap = activeProvider();
    const live = Boolean(store.liveHostConnected);
    const claimedRelay = (store.notes || []).find((n) => n.status === 'claimed' && n.delivery === 'live-relay');
    const isCodexSame = store.provider === 'codex' && Boolean(hs.threadId) && hs.mode === 'same-session';
    const isCodexFork = store.provider === 'codex' && Boolean(hs.threadId) && hs.mode === 'fork';
    pillEl.classList.toggle('live', live || Boolean(claimedRelay) || isCodexSame);
    pillEl.classList.toggle('ready', !live && !claimedRelay && !isCodexSame && Boolean(ap.installed));
    if (live) {
      pillTextEl.textContent = `${store.liveHostAgent || hs.title || '实时会话'} · 实时待命`;
    } else if (claimedRelay) {
      pillTextEl.textContent = `${claimedRelay.agent || store.liveHostAgent || '实时会话'} · 处理中`;
    } else if (isCodexSame) {
      pillTextEl.textContent = `Codex · 同会话 ${hs.threadId.slice(-6)}`;
    } else if (isCodexFork) {
      pillTextEl.textContent = `Codex · 分支 ${hs.threadId.slice(-6)}`;
    } else {
      pillTextEl.textContent = `${ap.name}${ap.installed ? ' · 已就绪' : ap.manual ? ' · 手动复制' : ' · 未安装'}`;
    }

    const openCount = (store.notes || []).filter((n) => !isClosed(n)).length;
    badgeEl.hidden = openCount === 0;
    badgeEl.textContent = String(openCount);
  }

  function buildCanvasOverlays() {
    return (store.notes || [])
      .filter((n) => !isClosed(n))
      .map((n) => ({
        id: n.id,
        number: n.number,
        pageId: n.pageId,
        nodeIds: n.nodeIds,
        kind: n.anchor?.kind || 'pin',
        status: n.status,
        from: n.anchor?.from || { u: 1, v: 0 },
        to: n.anchor?.to || null,
        selected: n.id === activeId,
        busy: ['queued', 'running', 'claimed'].includes(n.status),
      }))
      .concat(
        draft
          ? [{
              id: '__draft__',
              number: 0,
              pageId: draft.pageId,
              nodeIds: draft.nodeIds,
              kind: draft.kind,
              status: 'draft',
              from: draft.anchor?.from || { u: 1, v: 0 },
              to: draft.anchor?.to || null,
              selected: true,
              busy: false,
            }]
          : [],
      );
  }

  function syncProposalOverlay() {
    const { scene } = getState();
    if (!detail?.page || !activeId) {
      setProposalOverlay(null);
      return;
    }
    const targetPageId = detail.previewPageId || detail.note.pageId;
    const pageIdx = scene.pages.findIndex((p) => p.id === targetPageId);
    if (pageIdx < 0) {
      setProposalOverlay(null);
      return;
    }
    setProposalOverlay({
      pageIdx,
      pageId: targetPageId,
      page: detail.page,
      mode: viewMode,
      split: curtainSplit,
    });
  }

  async function sync() {
    try {
      const next = await api('list');
      store = next;
      updateSessionPill();
      if (activeId) {
        const note = store.notes.find((n) => n.id === activeId);
        if (note) {
          const d = await api('detail', { id: activeId, ...(previewPageId ? { previewPageId } : {}) });
          detail = d;
          syncProposalOverlay();
        } else {
          activeId = null;
          detail = null;
          previewPageId = null;
          setProposalOverlay(null);
        }
      } else {
        setProposalOverlay(null);
      }
      renderBubble();
      onAnnotationsChanged?.(buildCanvasOverlays(), store.notes);
    } catch {
      // Ignore transient load error during boot
    }
  }

  function onStream(msg) {
    if (!msg || msg.sessionId !== getState().sessionId) return;
    store.running = msg.noteId;
    store.progress = msg.progress || store.progress;
    store.runningTrace = Array.isArray(msg.trace) ? msg.trace : [];

    // Update running trace in-place inside bubble & left AI panel (no full re-render / focus loss)
    if (activeId === msg.noteId && !bubbleEl.hidden) {
      const prog = bubbleEl.querySelector('.fb-progress-text');
      if (prog) prog.textContent = `● ${store.progress || 'AI 正在处理…'}`;
      const tr = bubbleEl.querySelector('.fb-trace');
      if (tr) {
        tr.innerHTML = renderTraceHtml(store.runningTrace, store.progress);
        tr.scrollTop = tr.scrollHeight;
      }
    }
    if (inboxEl?.isConnected) {
      const card = inboxEl.querySelector(`[data-ann-id="${msg.noteId}"]`);
      if (card) {
        const prog = card.querySelector('.ai-card-progress');
        if (prog) prog.textContent = `● ${store.progress || '处理中…'}`;
        let tr = card.querySelector('.fb-trace');
        if (!tr) {
          tr = document.createElement('div');
          tr.className = 'fb-trace compact';
          card.appendChild(tr);
        }
        tr.innerHTML = renderTraceHtml(store.runningTrace, store.progress);
      }
    }
  }

  function positionBubble() {
    if (bubbleEl.hidden) return;
    const target = draft || store.notes.find((n) => n.id === activeId);
    if (!target) {
      bubbleEl.hidden = true;
      return;
    }
    const bw = 308;
    const bh = bubbleEl.offsetHeight || 220;
    if (manualPos) {
      const left = Math.max(12, Math.min(window.innerWidth - bw - 12, manualPos.left));
      const top = Math.max(48, Math.min(window.innerHeight - bh - 12, manualPos.top));
      bubbleEl.style.left = `${Math.round(left)}px`;
      bubbleEl.style.top = `${Math.round(top)}px`;
      return;
    }
    const pos = getAnchorScreenPos(target);
    if (!pos) return;
    const left = Math.max(268, Math.min(window.innerWidth - 292 - bw, pos.x + 22));
    const top = Math.max(62, Math.min(window.innerHeight - bh - 16, pos.y - 24));
    bubbleEl.style.left = `${Math.round(left)}px`;
    bubbleEl.style.top = `${Math.round(top)}px`;
  }

  function renderBubble() {
    if (draft) {
      const hs = store.hostSession || {};
      const ap = activeProvider();
      const canSend = Boolean(store.liveHostConnected || ap.installed);
      const sendLabel = store.liveHostConnected
        ? `发送至 ${store.liveHostAgent || '实时会话'}`
        : store.provider === 'codex' && hs.threadId && hs.mode === 'same-session'
          ? '发送至 Codex 同会话'
          : ap.installed
            ? `发送给 ${ap.name}`
            : '请先选择已安装工具';
      const scopeMode = draft.scopeMode || 'selection';
      bubbleEl.hidden = false;
      bubbleEl.innerHTML = `
        <div class="fb-head">
          <span class="fb-target">${esc(draft.label || draft.nodeIds[0])}</span>
          <span class="fb-scope">${draft.kind === 'region' ? '框选围栏' : draft.kind === 'arrow' ? '箭头指向' : '锚点'}</span>
        </div>
        <div class="ai-scope-seg" role="group" aria-label="修改范围">
          ${[['selection', '仅选区'], ['page', '当前整页'], ['project', '全站联动']].map(([k, l]) =>
            `<button type="button" data-fb-scope="${k}" class="${scopeMode === k ? 'active' : ''}">${l}</button>`).join('')}
        </div>
        <textarea class="fb-textarea" id="fb-input" placeholder="描述希望如何修改… (⌘↵ 直接发送)"></textarea>
        <div class="fb-context-hint">已附：整页全貌 + ${scopeMode === 'selection' ? '高清特写 + ' : ''}全局规范 / 页面结构</div>
        <div class="fb-actions">
          <div style="display:flex;gap:4px;">
            <button data-fb="close" style="height:24px;font-size:11px;">取消</button>
            <button data-fb="save" class="ghost-border" style="height:24px;font-size:11px;">仅保存</button>
          </div>
          <button data-fb="send" class="primary" style="height:24px;font-size:11px;" ${canSend ? '' : 'disabled'}>${esc(sendLabel)}${canSend ? ' ⌘↵' : ''}</button>
        </div>
      `;
      positionBubble();
      const inp = bubbleEl.querySelector('#fb-input');
      inp?.focus();
      bindBubbleEvents();
      return;
    }

    const note = store.notes.find((n) => n.id === activeId);
    if (!note) {
      bubbleEl.hidden = true;
      return;
    }
    bubbleEl.hidden = false;
    const isBusy = ['queued', 'running', 'claimed'].includes(note.status);
    const hasProposal = Boolean(detail?.page && note.proposalId);
    const audit = detail?.visualAudit;
    const diffItems = detail?.diff?.changes || [];
    const lastMsg = detail?.messages?.at(-1);
    const affectedPages = detail?.affectedPages || [];
    const activePreviewPage = detail?.previewPageId || note.pageId;
    const scopeTag = SCOPE_LABEL[note.scopeMode || detail?.scopeMode || 'selection'] || '选区';
    const traceHtml = isBusy && store.running === note.id
      ? `<div class="fb-trace">${renderTraceHtml(store.runningTrace, store.progress)}</div>`
      : '';

    bubbleEl.innerHTML = `
      <div class="fb-head">
        <span class="fb-target">#${note.number} · ${esc(scopeTag)} · ${esc(STATUS_LABEL[note.status] || note.status)}</span>
        <button data-fb="close" style="height:20px;width:20px;padding:0;">×</button>
      </div>
      <div class="fb-msg">${esc(note.text)}</div>
      ${lastMsg ? `<div class="fb-msg" style="border-left:2px solid var(--accent);">${esc(lastMsg.author)}: ${esc(lastMsg.text)}</div>` : ''}
      ${isBusy ? `<div style="font-size:11px;color:#6ee7b7;display:flex;justify-content:space-between;align-items:center;">
        <span class="fb-progress-text">● ${esc(store.running === note.id ? (store.progress || 'AI 正在处理…') : (note.agent || '排队处理中…'))}</span>
        <button data-fb="cancel" class="danger" style="height:22px;font-size:10px;">停止</button>
      </div>${traceHtml}` : ''}
      ${hasProposal ? `
        ${affectedPages.length > 1 ? `<div class="fb-pages-bar">
          <span>影响 ${affectedPages.length} 页</span>
          ${affectedPages.map((p) => `<button type="button" data-fb-page="${esc(p.pageId)}" class="${p.pageId === activePreviewPage ? 'active' : ''}">${esc(p.name)}</button>`).join('')}
        </div>` : ''}
        <div class="fb-seg">
          ${[['after', '修改后'], ['before', '原稿'], ['curtain', '卷帘'], ['ghost', '叠加']].map(([k, l]) =>
            `<button data-fb-view="${k}" class="${viewMode === k ? 'active' : ''}">${l}</button>`).join('')}
        </div>
        ${audit ? `<div class="fb-audit ${audit.errorCount ? 'err' : audit.warnCount ? 'warn' : ''}">
          <span>${audit.errorCount ? `⚠ ${audit.errorCount} 严重问题` : audit.warnCount ? `✓ 无严重溢出 (${audit.warnCount} 提示)` : '✓ Rust 视觉自检通过'}</span>
          <span class="mono">${audit.renderMs?.toFixed?.(1) ?? ''}ms</span>
        </div>` : ''}
        <div class="fb-diff-list">
          ${diffItems.slice(0, 6).map((c) => `<div class="fb-diff-item">
            <span style="color:var(--ink-3)">${esc(Array.isArray(c.path) ? c.path.slice(-1)[0] : c.path)}</span>
            <span style="color:#6ee7b7;max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(String(c.before ?? '').slice(0, 14))} → ${esc(String(c.after ?? '').slice(0, 14))}</span>
          </div>`).join('')}
        </div>
        <div class="fb-actions">
          <div style="display:flex;gap:4px;">
            <button data-fb="discard" class="danger" style="height:24px;font-size:11px;">放弃</button>
            <button data-fb="retry" class="ghost-border" style="height:24px;font-size:11px;">重跑</button>
          </div>
          <button data-fb="impact" title="对照候选稿的交互结果">看影响</button>
          <button data-fb="accept" class="primary" style="height:24px;font-size:11px;">采纳修改</button>
        </div>
      ` : !isBusy ? `
        <textarea class="fb-textarea" id="fb-reply" placeholder="追问或补充要求…"></textarea>
        <div class="fb-actions">
          <button data-fb="copy" class="ghost-border" style="height:24px;font-size:11px;">复制给对话</button>
          <div style="display:flex;gap:4px;">
            <button data-fb="resolve" style="height:24px;font-size:11px;">解决</button>
            <button data-fb="send-existing" class="primary" style="height:24px;font-size:11px;">发送</button>
          </div>
        </div>
      ` : ''}
      ${note.error ? `<div style="font-size:10px;color:#fca5a5;">${esc(note.error)}</div>` : ''}
    `;
    positionBubble();
    bindBubbleEvents();
  }

  function bindBubbleEvents() {
    const head = bubbleEl.querySelector('.fb-head');
    if (head) {
      head.addEventListener('mousedown', (e) => {
        if (e.target.closest('button')) return;
        e.preventDefault();
        const rect = bubbleEl.getBoundingClientRect();
        const ox = e.clientX - rect.left;
        const oy = e.clientY - rect.top;
        const onMove = (ev) => {
          manualPos = { left: ev.clientX - ox, top: ev.clientY - oy };
          positionBubble();
        };
        const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
    }

    bubbleEl.querySelectorAll('[data-fb-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!draft) return;
        const txt = bubbleEl.querySelector('#fb-input')?.value || '';
        draft.scopeMode = btn.dataset.fbScope;
        renderBubble();
        const inp = bubbleEl.querySelector('#fb-input');
        if (inp) { inp.value = txt; inp.focus(); }
      });
    });

    bubbleEl.querySelectorAll('[data-fb-page]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextPageId = btn.dataset.fbPage;
        previewPageId = nextPageId;
        onFocusPage?.(nextPageId);
        await sync();
      });
    });

    bubbleEl.querySelectorAll('[data-fb-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        viewMode = btn.dataset.fbView;
        syncProposalOverlay();
        renderBubble();
      });
    });

    bubbleEl.querySelector('[data-fb="close"]')?.addEventListener('click', () => {
      draft = null;
      activeId = null;
      detail = null;
      previewPageId = null;
      manualPos = null;
      setProposalOverlay(null);
      bubbleEl.hidden = true;
      onAnnotationsChanged?.(buildCanvasOverlays(), store.notes);
    });

    const handleCreate = async (andSend) => {
      if (busySending) return;
      const ap = activeProvider();
      if (andSend && !store.liveHostConnected && !ap.installed) {
        onToast?.('当前工具未安装，可先点击「仅保存」后复制，或切换右上角 AI 工具', 'warn');
        return;
      }
      const text = bubbleEl.querySelector('#fb-input')?.value?.trim();
      if (!text) return;
      busySending = true;
      try {
        const { doc } = getState();
        const created = await api('create', {
          pageId: draft.pageId,
          nodeIds: draft.nodeIds,
          scopeMode: draft.scopeMode || 'selection',
          kind: draft.kind,
          from: draft.from,
          to: draft.to,
          text,
          baseRevision: doc.revision,
          contentHash: doc.contentHash,
        });
        draft = null;
        activeId = created.note.id;
        previewPageId = null;
        if (andSend) {
          const liveTarget = store.liveHostConnected ? (store.liveHostAgent || '当前实时会话') : ap.name;
          await api('submit', { id: activeId });
          onToast?.(store.liveHostConnected ? `已实时投递到 ${liveTarget}` : `已发送至 ${liveTarget} 处理`, 'info');
        } else {
          onToast?.('批注已保存', 'info');
        }
        await sync();
      } catch (err) {
        onToast?.(err.message, 'error');
      } finally {
        busySending = false;
      }
    };

    bubbleEl.querySelector('[data-fb="save"]')?.addEventListener('click', () => handleCreate(false));
    bubbleEl.querySelector('[data-fb="send"]')?.addEventListener('click', () => handleCreate(true));
    bubbleEl.querySelector('#fb-input')?.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        handleCreate(true);
      }
      if (e.key === 'Escape') {
        draft = null;
        bubbleEl.hidden = true;
        onAnnotationsChanged?.(buildCanvasOverlays(), store.notes);
      }
    });

    bubbleEl.querySelector('[data-fb="send-existing"]')?.addEventListener('click', async () => {
      const reply = bubbleEl.querySelector('#fb-reply')?.value?.trim();
      try {
        if (reply) await api('reply', { id: activeId, message: reply });
        await api('submit', { id: activeId });
        await sync();
      } catch (err) { onToast?.(err.message, 'error'); }
    });
    bubbleEl.querySelector('[data-fb="retry"]')?.addEventListener('click', async () => {
      try { await api('submit', { id: activeId }); await sync(); } catch (err) { onToast?.(err.message, 'error'); }
    });
    bubbleEl.querySelector('[data-fb="cancel"]')?.addEventListener('click', async () => {
      try { await api('cancel', { id: activeId }); await sync(); } catch (err) { onToast?.(err.message, 'error'); }
    });
    bubbleEl.querySelector('[data-fb="discard"]')?.addEventListener('click', async () => {
      try { await api('discard', { id: activeId }); activeId = null; detail = null; previewPageId = null; bubbleEl.hidden = true; setProposalOverlay(null); await sync(); } catch (err) { onToast?.(err.message, 'error'); }
    });
    bubbleEl.querySelector('[data-fb="resolve"]')?.addEventListener('click', async () => {
      try { await api('resolve', { id: activeId }); activeId = null; detail = null; previewPageId = null; bubbleEl.hidden = true; await sync(); } catch (err) { onToast?.(err.message, 'error'); }
    });
    bubbleEl.querySelector('[data-fb="impact"]')?.addEventListener('click', () => onCompare?.(detail.note));
    bubbleEl.querySelector('[data-fb="accept"]')?.addEventListener('click', async () => {
      try {
        await api('accept', { id: activeId, proposalId: detail.note.proposalId });
        activeId = null;
        detail = null;
        previewPageId = null;
        bubbleEl.hidden = true;
        setProposalOverlay(null);
        await onRefreshDoc?.();
        await sync();
        onToast?.('已采纳修改，⌘Z 可一次撤销', 'info');
      } catch (err) { onToast?.(err.message, 'error'); }
    });
    bubbleEl.querySelector('[data-fb="copy"]')?.addEventListener('click', async () => {
      const url = location.origin;
      const text = `请处理 ${url} 的画布批注 ${activeId}。调用 studio_operations({url:"${url}",action:"annotations",note:{action:"read",id:"${activeId}"}}) 查看全局上下文、整页全貌与局部截图，再用 note.action="propose" 提交候选修改供我在画布采纳。`;
      await navigator.clipboard.writeText(text);
      onToast?.('已复制给当前 AI 对话', 'info');
    });
  }

  function renderInbox(container) {
    inboxEl = container;
    const st = getState();
    const ap = activeProvider();
    const notes = store.notes || [];
    const pending = notes.filter((n) => !isClosed(n) && n.status === 'pending' && !n.stale);
    const activePage = st.scene?.pages?.find((p) => p.id === st.activePageId) || st.scene?.pages?.[0];
    const hasSelection = (st.selectedIds || []).length > 0;
    const effectiveScope = !hasSelection && composerScope === 'selection' ? 'page' : composerScope;
    const anchorLabel = !activePage
      ? '无画板'
      : effectiveScope === 'project'
        ? `全站 · ${st.scene.pages.length} 页`
        : effectiveScope === 'page' || !hasSelection
          ? `${activePage.name || activePage.id} · 整页`
          : st.selectedIds.length === 1
            ? st.selectedIds[0]
            : `${st.selectedIds.length} 个图层`;
    const canSend = Boolean(store.liveHostConnected || ap.installed);
    const pillLabel = store.liveHostConnected
      ? `${store.liveHostAgent || '实时会话'} · 实时待命`
      : `${ap.name}${ap.installed ? ' · 已就绪' : ' · 未安装'}`;

    const prevInput = container.querySelector('#ai-composer-input');
    if (prevInput) composerDraft = prevInput.value;

    container.innerHTML = `<div class="ai-panel">
      <div class="ai-panel-head">
        <button type="button" class="ai-agent-btn ${store.liveHostConnected ? 'live' : ap.installed ? 'ready' : ''}" id="ai-open-agents" title="切换或配置 AI 工具">
          <span class="agent-dot ${store.liveHostConnected || ap.installed ? 'on' : ''}"></span>
          <span>${esc(pillLabel)}</span>
        </button>
        <span class="ai-panel-count">${notes.filter((n) => !isClosed(n)).length} 未解决</span>
        ${pending.length ? `<button id="ann-batch-send" class="primary" style="height:22px;font-size:10px;padding:0 8px;">全发 (${pending.length})</button>` : ''}
      </div>
      <div class="ai-feed">
        ${notes.length ? notes.map((n) => {
          const isBusy = ['queued', 'running', 'claimed'].includes(n.status);
          const sc = SCOPE_LABEL[n.scopeMode || 'selection'] || '选区';
          const isStreaming = isBusy && store.running === n.id;
          return `<div class="ann-card ${n.id === activeId ? 'active' : ''}" data-ann-id="${esc(n.id)}">
            <div class="ann-card-top">
              <span class="ann-num ${isBusy ? 'busy' : ''}">${n.number}</span>
              <span class="ann-scope-chip">${esc(sc)}</span>
              <span style="color:var(--ink-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(n.pageId)}</span>
              <span class="ann-status ${esc(n.stale ? 'stale' : n.status)}">${esc(n.stale ? '目标已变' : STATUS_LABEL[n.status] || n.status)}</span>
            </div>
            <div class="ann-card-text">${esc(n.text)}</div>
            ${isBusy ? `<div class="ai-card-progress">● ${esc(isStreaming ? (store.progress || '执行中…') : (n.agent || '等待处理…'))}</div>` : ''}
            ${isStreaming ? `<div class="fb-trace compact">${renderTraceHtml(store.runningTrace, store.progress)}</div>` : ''}
          </div>`;
        }).join('') : `<div class="ai-empty">直接向 AI 描述整页或全站修改，或按 <kbd>C</kbd> 在画布上点选图层发起局部批注。已自动附带全站页面结构、设计 Token 与整页截图。</div>`}
      </div>
      <div class="ai-composer">
        <div class="ai-composer-meta">
          <span class="ai-anchor-chip" title="当前上下文锚点">${esc(anchorLabel)}</span>
          <div class="ai-scope-seg" role="group" aria-label="对话修改范围">
            <button type="button" data-ai-scope="selection" class="${effectiveScope === 'selection' ? 'active' : ''}" ${hasSelection ? '' : 'disabled'}>选区</button>
            <button type="button" data-ai-scope="page" class="${effectiveScope === 'page' ? 'active' : ''}">整页</button>
            <button type="button" data-ai-scope="project" class="${effectiveScope === 'project' ? 'active' : ''}">全站</button>
          </div>
        </div>
        <textarea id="ai-composer-input" rows="2" placeholder="输入设计修改指令…（⌘↵ 发送）">${esc(composerDraft)}</textarea>
        <div class="ai-composer-foot">
          <span>${ap.image ? '双图+全局规范' : '结构+全局规范'}</span>
          <button type="button" id="ai-composer-send" class="primary" style="height:24px;font-size:11px;padding:0 10px;" ${canSend ? '' : 'disabled'}>发送 ⌘↵</button>
        </div>
      </div>
    </div>`;

    container.querySelector('#ai-open-agents')?.addEventListener('click', () => openSessionPopover());
    container.querySelectorAll('[data-ann-id]').forEach((el) => {
      el.addEventListener('click', () => openNote(el.dataset.annId));
    });
    container.querySelector('#ann-batch-send')?.addEventListener('click', async () => {
      try {
        await api('submit', { ids: pending.map((n) => n.id) });
        await sync();
        onToast?.(`已批量发送 ${pending.length} 条批注`, 'info');
      } catch (err) { onToast?.(err.message, 'error'); }
    });
    container.querySelectorAll('[data-ai-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        composerScope = btn.dataset.aiScope;
        renderInbox(container);
      });
    });

    const inputEl = container.querySelector('#ai-composer-input');
    inputEl?.addEventListener('input', () => { composerDraft = inputEl.value; });
    const sendFromComposer = async () => {
      const text = inputEl?.value?.trim();
      if (!text || !activePage || busySending) return;
      if (!canSend) {
        onToast?.('请先点击上方工具按钮选择已安装的本地 AI 工具', 'warn');
        return;
      }
      busySending = true;
      try {
        const useSelection = effectiveScope === 'selection' && hasSelection;
        const created = await api('create', {
          pageId: activePage.id,
          nodeIds: useSelection ? st.selectedIds.map((id) => `${activePage.id}/${id}`) : [],
          scopeMode: effectiveScope,
          kind: useSelection ? 'pin' : 'chat',
          text,
          baseRevision: st.doc.revision,
          contentHash: st.doc.contentHash,
        });
        composerDraft = '';
        if (inputEl) inputEl.value = '';
        activeId = created.note.id;
        previewPageId = null;
        await api('submit', { id: activeId });
        const targetName = store.liveHostConnected ? (store.liveHostAgent || '实时会话') : ap.name;
        onToast?.(`已发送（${SCOPE_LABEL[effectiveScope]}）至 ${targetName}`, 'info');
        await sync();
      } catch (err) {
        onToast?.(err.message, 'error');
      } finally {
        busySending = false;
      }
    };
    container.querySelector('#ai-composer-send')?.addEventListener('click', sendFromComposer);
    inputEl?.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        sendFromComposer();
      }
    });
  }

  function openDraft(nextDraft) {
    draft = { scopeMode: 'selection', ...nextDraft };
    activeId = null;
    detail = null;
    previewPageId = null;
    manualPos = null;
    setProposalOverlay(null);
    renderBubble();
    onAnnotationsChanged?.(buildCanvasOverlays(), store.notes);
  }

  async function openNote(id) {
    draft = null;
    activeId = id;
    previewPageId = null;
    manualPos = null;
    viewMode = 'curtain';
    await sync();
  }

  async function probeProvider(targetId) {
    const req = ++connectSeq;
    const ap = (store.providers || []).find((a) => a.id === targetId);
    if (!ap || ap.manual || !ap.installed) {
      connStatus = { provider: targetId, loading: false, auth: '', model: null, models: [], error: '' };
      if (!popoverEl.hidden && popoverEl.dataset.kind === 'session') renderSessionPopover();
      return;
    }
    connStatus = { provider: targetId, loading: true, auth: '', model: null, models: [], error: '' };
    if (!popoverEl.hidden && popoverEl.dataset.kind === 'session') renderSessionPopover();
    try {
      const res = await api('connect', { provider: targetId });
      if (req !== connectSeq || store.provider !== targetId) return;
      connStatus = {
        provider: targetId,
        loading: false,
        auth: res.auth || '已就绪',
        model: res.model || null,
        models: res.models || [],
        error: '',
      };
    } catch (err) {
      if (req !== connectSeq || store.provider !== targetId) return;
      connStatus = { provider: targetId, loading: false, auth: '', model: null, models: [], error: err.message };
    }
    if (!popoverEl.hidden && popoverEl.dataset.kind === 'session') renderSessionPopover();
  }

  function renderSessionPopover() {
    if (popoverEl.hidden || popoverEl.dataset.kind !== 'session') return;
    const ap = activeProvider();
    const binding = store.binding || {};
    const hs = store.hostSession || {};
    const providers = store.providers || [];
    const status = connStatus.provider === ap.id ? connStatus : { loading: false, auth: '', models: [], error: '' };
    const models = status.models || [];
    const chosenModel = models.find((m) => m.model === binding.model);
    const efforts = chosenModel?.efforts || ap.efforts || [];

    const relayBanner = store.liveHostConnected
      ? `<div class="pop-status live">● 实时同会话已连接（${esc(store.liveHostAgent || 'Agent')}）：发送批注将直接唤醒当前会话。</div>`
      : '';

    const gridHtml = providers.length ? `
      <div class="agent-grid" role="group" aria-label="选择本地 AI 工具">
        ${providers.map((p) => `
          <button type="button" class="agent-chip ${p.id === ap.id ? 'active' : ''}" data-agent-id="${esc(p.id)}"
            title="${esc(p.name)}${p.installed ? '（已检测到本机 CLI）' : p.manual ? '（手动复制到任意会话）' : '（未检测到本机 CLI）'}">
            <span class="agent-dot ${p.installed ? 'on' : p.manual ? 'manual' : ''}"></span>
            <span>${esc(p.name)}</span>
          </button>`).join('')}
      </div>
    ` : '';

    const connLine = ap.manual
      ? '<div class="pop-status">保存批注后复制到任意支持 MCP 或本机 HTTP 的 AI 对话。</div>'
      : !ap.installed
        ? `<div class="pop-status warn">未检测到本机 ${esc(ap.name)} 命令行。可切换其他已就绪工具，或保存后手动复制。</div>`
        : status.loading
          ? `<div class="pop-status">正在检测 ${esc(ap.name)} 本机连接…</div>`
          : status.error
            ? `<div class="pop-status warn">${esc(status.error)}</div>`
            : `<div class="pop-status ok">● 已就绪${status.auth ? ` · ${esc(status.auth)}` : ''} · 已开启全局上下文（全站页面结构 + 设计 Token + ${ap.image ? '双视角截图' : '结构摘要'}）</div>`;

    const modelControl = ap.installed && ap.models ? `
      <div>
        <label for="hs-model">模型</label>
        ${ap.models === 'custom'
          ? `<input id="hs-model" maxlength="150" placeholder="留空跟随本机默认" value="${esc(binding.model || '')}" />`
          : `<select id="hs-model">
              <option value="">跟随 ${esc(ap.name)}${status.model ? ` · ${esc(status.model)}` : ''}</option>
              ${binding.model && !chosenModel ? `<option value="${esc(binding.model)}" selected>${esc(binding.model)}</option>` : ''}
              ${models.map((m) => `<option value="${esc(m.model)}" ${m.model === binding.model ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
            </select>`}
      </div>
    ` : '';

    const effortControl = ap.installed && efforts.length ? `
      <div>
        <label for="hs-effort">推理强度</label>
        <select id="hs-effort">
          <option value="">跟随 ${esc(ap.name)}</option>
          ${efforts.map((v) => `<option value="${esc(v)}" ${v === binding.effort ? 'selected' : ''}>${esc(v)}</option>`).join('')}
        </select>
      </div>
    ` : '';

    const codexControls = ap.id === 'codex' ? `
      <div style="border-top:1px solid var(--divider);padding-top:8px;display:flex;flex-direction:column;gap:8px;">
        <div>
          <label for="hs-mode">Codex 投递模式</label>
          <select id="hs-mode">
            <option value="runner" ${!['same-session','fork'].includes(hs.mode) ? 'selected' : ''}>隔离候选（默认）</option>
            <option value="same-session" ${hs.mode === 'same-session' ? 'selected' : ''}>同一会话（沿用原会话权限）</option>
            <option value="fork" ${hs.mode === 'fork' ? 'selected' : ''}>独立分支 (Fork)</option>
          </select>
        </div>
        <div>
          <label for="hs-thread">Codex Thread ID（可选手动绑定）</label>
          <input id="hs-thread" placeholder="自动检测或粘贴会话 UUID" value="${esc(hs.threadId || '')}" />
        </div>
        <button type="button" id="hs-autobind" class="ghost-border">自动绑定同目录 Codex 会话</button>
      </div>
    ` : '';

    const threadInfo = ap.installed ? `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;color:var(--ink-2);">
        <span>${binding.threadId ? `当前工程会话 · ${esc(binding.threadId.slice(-8))}` : '首次发送时新建工程对话'}</span>
        ${binding.threadId ? '<label style="display:flex;align-items:center;gap:4px;margin:0;cursor:pointer;"><input type="checkbox" id="hs-new-thread" style="width:auto;" />新建</label>' : ''}
      </div>
    ` : '';

    popoverEl.innerHTML = `
      <h4><span>AI 工具与会话连接</span><button id="pop-close" style="height:20px;width:20px;padding:0;">×</button></h4>
      ${relayBanner}
      ${gridHtml}
      ${connLine}
      ${threadInfo}
      ${modelControl}
      ${effortControl}
      ${codexControls}
      <div>
        <label for="hs-constraints">工程设计约束（所有工具共用）</label>
        <textarea id="hs-constraints" rows="2" maxlength="4000" placeholder="如：保留现有文案，沿用主题色">${esc(store.constraints || '')}</textarea>
      </div>
      <div style="display:flex;gap:6px;">
        ${ap.manual ? '' : '<button type="button" id="hs-recheck" class="ghost-border" style="flex:1;">重新检测</button>'}
        <button type="button" id="hs-save" class="primary" style="flex:1;">保存设置</button>
      </div>
    `;

    popoverEl.querySelector('#pop-close').onclick = () => { popoverEl.hidden = true; };
    popoverEl.querySelectorAll('[data-agent-id]').forEach((btn) => {
      btn.onclick = async () => {
        const nextId = btn.dataset.agentId;
        if (switchingProvider || nextId === store.provider) return;
        switchingProvider = true;
        connectSeq++;
        try {
          store = await api('provider', { provider: nextId });
          connStatus = { provider: nextId, loading: false, auth: '', model: null, models: [], error: '' };
          updateSessionPill();
          renderBubble();
          if (inboxEl?.isConnected) renderInbox(inboxEl);
          renderSessionPopover();
          onToast?.(`已切换批注工具：${activeProvider().name}`, 'info');
          const apNext = activeProvider();
          if (!apNext.manual && apNext.installed) void probeProvider(nextId);
        } catch (err) {
          onToast?.(err.message, 'error');
        } finally {
          switchingProvider = false;
        }
      };
    });
    popoverEl.querySelector('#hs-recheck')?.addEventListener('click', () => void probeProvider(store.provider));
    popoverEl.querySelector('#hs-autobind')?.addEventListener('click', async () => {
      try {
        const res = await api('autoBind');
        if (res.bound) {
          onToast?.(`已自动绑定：${res.hostSession.title || res.hostSession.threadId}`, 'info');
          await sync();
          renderSessionPopover();
        } else {
          onToast?.('未找到同目录活跃 Codex 会话', 'warn');
        }
      } catch (err) { onToast?.(err.message, 'error'); }
    });
    popoverEl.querySelector('#hs-save').onclick = async () => {
      try {
        const modelEl = popoverEl.querySelector('#hs-model');
        const effortEl = popoverEl.querySelector('#hs-effort');
        const newThreadEl = popoverEl.querySelector('#hs-new-thread');
        const constraintsEl = popoverEl.querySelector('#hs-constraints');
        store = await api('settings', {
          provider: ap.id,
          model: modelEl ? modelEl.value.trim() || null : (binding.model || null),
          effort: effortEl ? effortEl.value || null : (binding.effort || null),
          newThread: Boolean(newThreadEl?.checked),
          constraints: constraintsEl ? constraintsEl.value : (store.constraints || ''),
        });
        if (ap.id === 'codex') {
          const modeVal = newThreadEl?.checked ? 'runner' : popoverEl.querySelector('#hs-mode')?.value || 'runner';
          const threadVal = newThreadEl?.checked ? '' : popoverEl.querySelector('#hs-thread')?.value.trim() || '';
          store = await api('hostSession', { mode: modeVal, threadId: threadVal });
        }
        popoverEl.hidden = true;
        updateSessionPill();
        renderBubble();
        if (inboxEl?.isConnected) renderInbox(inboxEl);
        onToast?.('连接与会话设置已保存', 'info');
      } catch (err) { onToast?.(err.message, 'error'); }
    };
  }

  async function openSessionPopover() {
    if (!popoverEl.hidden && popoverEl.dataset.kind === 'session') {
      popoverEl.hidden = true;
      return;
    }
    if (!store.providers?.length) await sync();
    const r = pillEl.getBoundingClientRect();
    popoverEl.dataset.kind = 'session';
    popoverEl.hidden = false;
    popoverEl.style.top = `${r.bottom + 6}px`;
    popoverEl.style.right = `${Math.max(12, window.innerWidth - r.right)}px`;
    popoverEl.style.left = 'auto';
    renderSessionPopover();
    if (connStatus.provider !== store.provider && activeProvider().installed && !activeProvider().manual) {
      void probeProvider(store.provider);
    }
  }

  return {
    sync,
    onStream,
    openDraft,
    openNote,
    openSessionPopover,
    renderInbox,
    positionBubble,
    getStore: () => store,
    getOverlays: buildCanvasOverlays,
    getViewMode: () => viewMode,
    setCurtainSplit: (s) => {
      curtainSplit = Math.max(0.02, Math.min(0.98, s));
      syncProposalOverlay();
    },
    isOpen: () => !bubbleEl.hidden,
    close: () => {
      draft = null;
      activeId = null;
      detail = null;
      previewPageId = null;
      manualPos = null;
      bubbleEl.hidden = true;
      setProposalOverlay(null);
      onAnnotationsChanged?.(buildCanvasOverlays(), store.notes);
    },
  };
}
