// Workspace coordinates belong to this browser, never to Axure page geometry.
import { state } from './state.mjs';
import { workspaceBounds, getActivePageScene, selectedRootNodes } from './view.mjs';
import { isInputFocused, showToast } from './ui.mjs';

const managed = new URLSearchParams(location.search).get('clientId') === 'managed_renderer';
let projectKey,
  positions = new Map(),
  saveTimer,
  moving;
function key() {
  return 'zee-rp:workspace:' + JSON.stringify([state.projectDir, state.doc.documentId]);
}
function save() {
  if (managed || !projectKey || projectKey !== key() || state.mode !== 'design' || moving) return;
  const { panX, panY, zoom, activePageId } = state;
  try {
    localStorage.setItem(
      projectKey,
      JSON.stringify({
        panX,
        panY,
        zoom,
        activePageId,
        focus: document.body.classList.contains('focus-canvas'),
        positions: [...positions],
      }),
    );
  } catch {}
}
export function cameraChanged() {
  if (managed || !projectKey) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 180);
}

function arrange(pages) {
  const { width, height } = workspaceBounds();
  const w = Math.max(...pages.map((p) => p.board.totalW)),
    h = Math.max(...pages.map((p) => p.board.totalH));
  let columns = 1,
    best = 0;
  for (let c = 1; c <= pages.length; c++) {
    const rows = Math.ceil(pages.length / c);
    const zoom = Math.min(width / (w * c + 80 * (c - 1)), height / (h * rows + 110 * (rows - 1)));
    if (zoom > best) {
      columns = c;
      best = zoom;
    }
  }
  // Leave room for screen-sized captions in overview.
  return new Map(
    pages.map((pg, i) => [pg.id, { x: 60 + (i % columns) * (w + 80), y: 40 + Math.floor(i / columns) * (h + 110) }]),
  );
}
export function workspaceLayout(pages) {
  if (managed || !pages.length) return null;
  if (projectKey !== key()) {
    clearTimeout(saveTimer);
    moving = null;
    positions = new Map();
    projectKey = key();
    try {
      const saved = JSON.parse(localStorage.getItem(projectKey));
      for (const [id, p] of saved?.positions || []) if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) positions.set(id, p);
      if (
        saved &&
        !state.workspaceReady &&
        [saved.panX, saved.panY, saved.zoom].every(Number.isFinite) &&
        saved.zoom >= 0.01 &&
        saved.zoom <= 4 &&
        pages.some((pg) => pg.id === saved.activePageId)
      ) {
        document.body.classList.toggle('focus-canvas', saved.focus === true);
        Object.assign(state, {
          panX: saved.panX,
          panY: saved.panY,
          zoom: saved.zoom,
          activePageId: saved.activePageId,
          restoredView: true,
        });
      }
    } catch {}
  }
  if (!positions.size) positions = arrange(pages);
  let right = Math.max(...pages.map((pg) => (positions.get(pg.id)?.x || 0) + pg.board.totalW));
  for (const pg of pages)
    if (!positions.has(pg.id)) {
      positions.set(pg.id, { x: right + 80, y: 40 });
      right += pg.board.totalW + 80;
    }
  return positions;
}

export function setupWorkspace({ renderAll, fitWorkspace, updateCanvasTransform }) {
  state.workspaceReady = true;
  if (managed) return;
  window.addEventListener('pagehide', save);
  const viewport = document.getElementById('canvas-viewport');
  const tidy = () => {
    positions = arrange(state.scene.pages);
    renderAll();
    fitWorkspace(true);
    save();
    showToast('画板已整理，原型坐标保持不变');
  };
  document.getElementById('tidy-boards').addEventListener('click', tidy);
  let lastClick;
  function stop(cancel = false) {
    if (!moving) return;
    const { pg, start, changed, double, sessionId } = moving;
    moving = null;
    if (state.sessionId !== sessionId || !state.scene.pages.includes(pg)) return;
    if (cancel) {
      positions.set(pg.id, start);
      renderAll();
      return;
    }
    state.activePageId = pg.id;
    state.selectedIds = [];
    renderAll();
    if (!changed && double) fitWorkspace();
    lastClick = changed || double ? null : { id: pg.id, at: performance.now() };
    save();
  }
  viewport.addEventListener(
    'mousedown',
    (e) => {
      const bar = e.target.closest('[data-select-page]');
      if (
        !bar ||
        state.mode !== 'design' ||
        state.tool !== 'select' ||
        state.spacePressed ||
        e.button !== 0 ||
        state.editingNodeId
      )
        return;
      const pg = state.scene.pages.find((p) => p.id === bar.dataset.selectPage);
      if (!pg) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      moving = {
        pg,
        start: positions.get(pg.id),
        x: e.clientX,
        y: e.clientY,
        el: bar.parentNode,
        sessionId: state.sessionId,
        double: e.detail === 2 || (lastClick?.id === pg.id && performance.now() - lastClick.at < 400),
      };
    },
    true,
  );
  window.addEventListener('mousemove', (e) => {
    if (!moving) return;
    const { pg, start, x, y, el } = moving;
    if (!el.isConnected) {
      stop(true);
      return;
    }
    if (!moving.changed && Math.hypot(e.clientX - x, e.clientY - y) < 3) return;
    moving.changed = true;
    pg._stageX = Math.round(start.x + (e.clientX - x) / state.zoom);
    pg._stageY = Math.round(start.y + (e.clientY - y) / state.zoom);
    positions.set(pg.id, { x: pg._stageX, y: pg._stageY });
    el.style.left = pg._stageX + 'px';
    el.style.top = pg._stageY + 'px';
    updateCanvasTransform();
  });
  window.addEventListener('mouseup', () => stop());
  window.addEventListener('blur', () => stop(true));
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && moving) {
      stop(true);
      return;
    }
    if (e.altKey || e.metaKey || e.ctrlKey || isInputFocused() || e.isComposing || state.mode !== 'design') return;
    if (
      e.code === 'Tab' &&
      !e.shiftKey &&
      (document.activeElement === document.body ||
        document.activeElement === viewport ||
        document.body.classList.contains('focus-canvas'))
    ) {
      e.preventDefault();
      document.body.classList.toggle('focus-canvas');
      updateCanvasTransform();
    }
    if (!e.shiftKey) return;
    if (e.code === 'Digit1') {
      e.preventDefault();
      fitWorkspace(true);
    }
    if (e.code === 'Digit2') {
      e.preventDefault();
      const nodes = selectedRootNodes(),
        pg = getActivePageScene(),
        b = workspaceBounds();
      if (!nodes.length) {
        fitWorkspace();
        return;
      }
      const x = Math.min(...nodes.map((n) => n.x)),
        y = Math.min(...nodes.map((n) => n.y));
      const w = Math.max(...nodes.map((n) => n.x + n.w)) - x,
        h = Math.max(...nodes.map((n) => n.y + n.h)) - y;
      state.zoom = Math.max(0.01, Math.min(4, b.width / (w + 80), b.height / (h + 80)));
      state.panX = b.left + b.width / 2 - (pg._stageX + pg.board.shellPad + x + w / 2) * state.zoom;
      state.panY = b.top + b.height / 2 - (pg._stageY + pg.board.shellPad + y + h / 2) * state.zoom;
      updateCanvasTransform();
    }
  });
}
