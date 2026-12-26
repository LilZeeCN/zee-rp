// Figma-grade compact 260px Inspector with TRUE real-time color picking, live Scrubbing,
// inline math evaluator, Mixed multi-select, Token swatches, Auto-Layout padding/align/justify,
// typography controls, layer rename, Dynamic Panel State Spread, and Repeater Data Sheet.

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function evalMathExpr(raw, currentVal = 0) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const expr = /^[+\-*/]/.test(s) ? `${currentVal}${s}` : s;
  if (!/^[0-9+\-*/().\s]+$/.test(expr)) return null;
  try {
    const fn = new Function(`"use strict"; return (${expr});`);
    const out = Number(fn());
    return Number.isFinite(out) ? Math.round(out * 100) / 100 : null;
  } catch {
    return null;
  }
}

function normalizeColor(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s.toLowerCase() === 'transparent' || s.toLowerCase() === 'none') return '#FFFFFF00';
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toUpperCase();
  }
  if (/^#[0-9a-f]{6}$/i.test(s) || /^#[0-9a-f]{8}$/i.test(s)) return s.toUpperCase();
  return null;
}

function isTransparent(raw) {
  if (!raw) return true;
  const s = String(raw).trim().toLowerCase();
  return !s || s === 'transparent' || s === 'none' || s === '#ffffff00' || (/^#[0-9a-f]{6}00$/i.test(s));
}

function pickerHex(raw, fallback = '#1c3328') {
  if (isTransparent(raw)) return fallback;
  const s = String(raw).trim();
  if (/^#[0-9a-f]{6}/i.test(s)) return s.slice(0, 7);
  if (/^#[0-9a-f]{3}$/i.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return fallback;
}

function parsePaddingSingle(p) {
  if (typeof p === 'number') return p;
  if (Array.isArray(p) && p.length) return Number(p[0]) || 0;
  return 0;
}

function extractColorTokens(doc) {
  const pal = doc?.tokens?.colors || doc?.palette || {};
  return Object.entries(pal)
    .filter(([, v]) => typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v.trim()))
    .slice(0, 10);
}

const FONT_OPTIONS = ['PingFang SC', 'Songti SC', 'Kaiti SC', 'Inter', 'Georgia'];

export function createInspectorV2({
  container,
  titleEl,
  metaEl,
  getContext,
  dispatchCommands,
  onLivePatch,
  onRevertLive,
  onToggleSpread,
  onOpenRepeater,
  onRunAudit,
  onCreateAnnotation,
  layerDisplayName,
}) {
  function mixedValue(nodes, getter) {
    if (!nodes.length) return '';
    const first = getter(nodes[0]);
    for (let i = 1; i < nodes.length; i++) {
      if (getter(nodes[i]) !== first) return 'Mixed';
    }
    return first;
  }

  function renderColorRow(prop, label, rawVal, defaultEnableHex, isMixed) {
    const clear = isMixed ? false : isTransparent(rawVal);
    const hexDisplay = isMixed ? 'Mixed' : (clear ? '' : String(rawVal || '').trim());
    const swatchVal = pickerHex(isMixed ? '' : rawVal, defaultEnableHex);
    return `
      <div class="insp-color-row">
        <span class="insp-color-lbl">${label}</span>
        <div class="insp-color-ctrl ${clear ? 'is-clear' : ''}">
          <span class="color-swatch-wrap">
            <input type="color" data-color="${prop}" value="${swatchVal}" title="拖动实时调色 (${label})" />
          </span>
          <input class="color-hex mono" data-color-hex="${prop}" placeholder="${clear ? '透明' : '#RRGGBB'}" value="${esc(hexDisplay)}" />
          <button type="button" class="color-clear-btn" data-color-clear="${prop}" data-default-hex="${defaultEnableHex}" title="${clear ? '启用默认颜色' : '清除为透明'}">${clear ? '+' : '×'}</button>
        </div>
      </div>
    `;
  }

  function render() {
    const { doc, scene, activePageId, selectedIds, auditReport } = getContext();
    const page = scene?.pages?.find((p) => p.id === activePageId);
    if (!doc || !page) {
      titleEl.textContent = '未加载工程';
      metaEl.textContent = '';
      container.innerHTML = '';
      return;
    }

    const selNodes = selectedIds
      .map((id) => page.nodes.find((n) => n.id === id || n.scopedId === id))
      .filter(Boolean);

    if (!selNodes.length) {
      titleEl.textContent = page.name || page.id;
      metaEl.textContent = `${page.nodes.length} 节点`;
      const issues = auditReport?.issues || [];
      container.innerHTML = `
        <div class="insp-sec">
          <div class="insp-sec-title">画板尺寸</div>
          <div class="insp-grid-2">
            <div class="insp-field"><label class="static-lbl">W</label><input data-board="w" value="${Math.round(page.board.screenW)}" /></div>
            <div class="insp-field"><label class="static-lbl">H</label><input data-board="h" value="${Math.round(page.board.screenH)}" /></div>
          </div>
          <div class="insp-row" style="margin-top:8px;">
            <span style="color:var(--ink-2)">页面名</span>
            <input data-page-rename value="${esc(page.name || page.id)}" style="width:146px;height:22px;padding:0 6px;font-size:11px;" />
          </div>
          <div class="insp-row">
            <span style="color:var(--ink-2)">画板总数</span>
            <span class="mono">${scene.pages.length}</span>
          </div>
        </div>
        <div class="insp-sec">
          <div class="insp-sec-title">
            <span>视觉检查</span>
            <button data-action="run-audit" style="height:20px;font-size:10px;padding:0 6px;border:1px solid var(--border);">检测</button>
          </div>
          ${auditReport
            ? `<div class="fb-audit ${auditReport.errorCount ? 'err' : auditReport.warnCount ? 'warn' : ''}">
                <span>${auditReport.errorCount ? `${auditReport.errorCount} 严重 / ${auditReport.warnCount} 提示` : auditReport.warnCount ? `${auditReport.warnCount} 条优化提示` : '✓ 对比度与边界全部通过'}</span>
              </div>
              <div style="margin-top:6px;display:flex;flex-direction:column;gap:4px;max-height:240px;overflow-y:auto;">
                ${issues.slice(0, 12).map((it) => `<div style="font-size:10px;color:${it.severity === 'error' ? '#fca5a5' : '#fcd34d'};background:var(--input-bg);padding:4px 6px;border-radius:4px;">${esc(it.message)}</div>`).join('')}
              </div>`
            : `<div style="font-size:10px;color:var(--ink-3)">检查文字对比度和超出画板的内容。</div>`}
        </div>
      `;
      bindEvents(page, []);
      return;
    }

    const first = selNodes[0];
    const multi = selNodes.length > 1;
    const displayName = layerDisplayName ? layerDisplayName(first, page) : (first.name || first.text || first.id);
    titleEl.textContent = multi ? `已选 ${selNodes.length} 个图层` : displayName;
    metaEl.textContent = multi ? '多选' : first.type;

    const val = (k, fn = (n) => n[k] ?? '') => esc(mixedValue(selNodes, fn));
    const fillVal = mixedValue(selNodes, (n) => (isTransparent(n.fill) ? '' : n.fill));
    const strokeVal = mixedValue(selNodes, (n) => (isTransparent(n.stroke) ? '' : n.stroke));
    const colorVal = mixedValue(selNodes, (n) => (isTransparent(n.color) ? '' : n.color));
    const tokens = extractColorTokens(doc);
    const isText = ['label', 'paragraph', 'button', 'badge', 'input', 'checkbox', 'radio', 'combobox'].includes(first.type);
    const isContainer = ['box', 'card', 'phone-shell'].includes(first.type);
    const alignCur = first.textAlign || ((first.type === 'button' || first.type === 'badge') ? 'center' : 'left');
    const fontCur = first.fontFamily || 'PingFang SC';

    container.innerHTML = `
      ${!multi ? `
      <div class="insp-sec insp-name-sec">
        <input class="insp-name-input" data-rename-node value="${esc(first.name && first.name !== first.id ? first.name : displayName)}" title="重命名图层" />
        <button class="insp-icon-btn ${!first.visible ? 'is-off' : ''}" data-action="toggle-vis" title="${first.visible ? '隐藏图层' : '显示图层'}">
          <svg class="ui-icon"><use href="#i-eye"/></svg>
        </button>
        <button class="insp-icon-btn ${first.locked ? 'is-locked' : ''}" data-action="toggle-lock" title="${first.locked ? '解锁图层' : '锁定图层'}">
          <svg class="ui-icon"><use href="#i-lock"/></svg>
        </button>
      </div>` : ''}

      <div class="insp-sec">
        <div class="insp-sec-title">位置与尺寸 <span class="insp-hint">拖标签实时微调</span></div>
        <div class="insp-grid-2">
          <div class="insp-field"><label data-scrub="x" title="左右拖动实时修改 X">X</label><input data-prop="x" value="${val('x', (n) => Math.round(n.x))}" /></div>
          <div class="insp-field"><label data-scrub="y" title="左右拖动实时修改 Y">Y</label><input data-prop="y" value="${val('y', (n) => Math.round(n.y))}" /></div>
          <div class="insp-field"><label data-scrub="w" title="左右拖动实时修改宽度">W</label><input data-prop="w" value="${val('w', (n) => Math.round(n.w))}" /></div>
          <div class="insp-field"><label data-scrub="h" title="左右拖动实时修改高度">H</label><input data-prop="h" value="${val('h', (n) => Math.round(n.h))}" /></div>
          <div class="insp-field"><label data-scrub="radius" title="左右拖动实时修改圆角">R</label><input data-prop="radius" value="${val('radius', (n) => n.radius ?? 0)}" /></div>
          <div class="insp-field"><label data-scrub="opacity" title="左右拖动实时修改不透明度">%</label><input data-prop="opacity" value="${val('opacity', (n) => Math.round((n.opacity ?? 1) * 100))}" /></div>
        </div>
      </div>

      ${isContainer && !multi ? `
      <div class="insp-sec">
        <div class="insp-sec-title">Auto Layout</div>
        <div class="insp-grid-2">
          <div class="insp-field"><label class="static-lbl">流</label>
            <select data-layout="layout">
              ${['stack', 'free', 'row', 'column', 'grid'].map((l) => `<option value="${l}" ${first.layout === l ? 'selected' : ''}>${l}</option>`).join('')}
            </select>
          </div>
          <div class="insp-field"><label data-scrub-layout="gap" title="间距">G</label><input data-layout="gap" value="${first.gap ?? 0}" /></div>
          <div class="insp-field"><label class="static-lbl" title="内边距">P</label><input data-layout="padding" value="${parsePaddingSingle(first.padding)}" /></div>
          <div class="insp-field"><label class="static-lbl" title="交叉轴对齐">A</label>
            <select data-layout="align">
              ${['', 'start', 'center', 'end', 'stretch'].map((a) => `<option value="${a}" ${(first.align || '') === a ? 'selected' : ''}>${a || '默认'}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="insp-row" style="margin-top:5px;margin-bottom:0;">
          <span style="color:var(--ink-3);font-size:10px;">主轴分布</span>
          <select data-layout="justify" style="width:146px;height:22px;padding:0 5px;font-size:11px;">
            ${['', 'start', 'center', 'end', 'between'].map((j) => `<option value="${j}" ${(first.justify || '') === j ? 'selected' : ''}>${j || '默认'}</option>`).join('')}
          </select>
        </div>
      </div>` : ''}

      <div class="insp-sec">
        <div class="insp-sec-title">外观 <span class="insp-hint">实时渲染</span></div>
        ${renderColorRow('fill', '填充', fillVal, '#1C3328', fillVal === 'Mixed')}
        ${renderColorRow('stroke', '描边', strokeVal, '#0D99FF', strokeVal === 'Mixed')}
        <div class="insp-grid-2" style="margin-top:5px;">
          <div class="insp-field"><label data-scrub="strokeWidth" title="描边粗细">SW</label><input data-prop="strokeWidth" value="${val('strokeWidth', (n) => n.strokeWidth ?? 0)}" /></div>
          <div class="insp-field"><label data-scrub="rotation" title="旋转角度">°</label><input data-prop="rotation" value="${val('rotation', (n) => n.rotation ?? 0)}" /></div>
        </div>
        ${tokens.length ? `
        <div class="token-swatch-bar" title="点击应用填充 · Shift 改文字色 · Alt 改描边">
          ${tokens.map(([k, v]) => `<button type="button" class="token-dot" data-token-color="${esc(v)}" title="${esc(k)}: ${esc(v)}" style="background:${esc(v)};"></button>`).join('')}
        </div>` : ''}
      </div>

      ${isText ? `
      <div class="insp-sec">
        <div class="insp-sec-title">文字与排版</div>
        ${!multi ? `<textarea data-prop="text" rows="2" class="insp-textarea" placeholder="输入文字实时预览…">${esc(first.text || '')}</textarea>` : ''}
        <div class="insp-field" style="margin-bottom:5px;">
          <label class="static-lbl">字</label>
          <select data-prop="fontFamily">
            ${(FONT_OPTIONS.includes(fontCur) ? FONT_OPTIONS : [fontCur, ...FONT_OPTIONS]).map((f) => `<option value="${esc(f)}" ${fontCur === f ? 'selected' : ''}>${esc(f)}</option>`).join('')}
          </select>
        </div>
        <div class="insp-grid-2">
          <div class="insp-field"><label data-scrub="fontSize" title="字号">T</label><input data-prop="fontSize" value="${val('fontSize', (n) => n.fontSize ?? 14)}" /></div>
          <div class="insp-field"><label data-scrub="lineHeight" title="行高">LH</label><input data-prop="lineHeight" value="${val('lineHeight', (n) => n.lineHeight ?? 20)}" /></div>
          <div class="insp-field"><label class="static-lbl">重</label>
            <select data-prop="fontWeight">
              ${[400, 500, 600, 700].map((w) => `<option value="${w}" ${Number(first.fontWeight || 400) === w ? 'selected' : ''}>${w}</option>`).join('')}
            </select>
          </div>
          <div class="insp-field"><label data-scrub="letterSpacing" title="字距">LS</label><input data-prop="letterSpacing" value="${val('letterSpacing', (n) => n.letterSpacing ?? 0)}" /></div>
        </div>
        <div style="margin-top:5px;">
          ${renderColorRow('color', '文字', colorVal, '#1E2A24', colorVal === 'Mixed')}
        </div>
        <div class="insp-style-bar">
          <div class="seg-mini">
            <button type="button" data-align-val="left" class="${alignCur === 'left' ? 'active' : ''}" title="左对齐">左</button>
            <button type="button" data-align-val="center" class="${alignCur === 'center' ? 'active' : ''}" title="居中">中</button>
            <button type="button" data-align-val="right" class="${alignCur === 'right' ? 'active' : ''}" title="右对齐">右</button>
          </div>
          <button type="button" class="toggle-mini ${first.italic ? 'active' : ''}" data-toggle-style="italic" title="斜体"><i>I</i></button>
          <button type="button" class="toggle-mini ${first.underline ? 'active' : ''}" data-toggle-style="underline" title="下划线"><u>U</u></button>
        </div>
      </div>` : ''}

      ${!multi && first.type === 'dynamic-panel' ? `
      <div class="insp-sec">
        <div class="insp-sec-title">Axure 动态面板</div>
        <button data-action="spread-panel" class="ghost-border" style="width:100%;">画布旁平铺展开全部状态</button>
      </div>` : ''}

      ${!multi && first.type === 'repeater' ? `
      <div class="insp-sec">
        <div class="insp-sec-title">Axure 数据列表</div>
        <button data-action="open-repeater" class="ghost-border" style="width:100%;">打开数据表联调浮层</button>
      </div>` : ''}

      <div class="insp-sec">
        <div style="display:flex;gap:5px;">
          <button data-action="annotate-sel" class="ghost-border" style="flex:1;font-size:11px;color:#7dd3fc;">批注所选</button>
          <button data-action="delete" class="ghost-border danger" style="flex:0 0 68px;font-size:11px;">删除</button>
        </div>
      </div>
    `;

    bindEvents(page, selNodes);
  }

  function applyNumericProp(page, nodes, prop, rawVal) {
    const first = nodes[0];
    const base = prop === 'opacity' ? Math.round((first.opacity ?? 1) * 100) : Number(first[prop] ?? 0);
    const num = evalMathExpr(rawVal, base);
    if (num === null) return;
    const cmds = nodes.map((n) => {
      if (prop === 'x' || prop === 'y') {
        return { type: 'moveNode', pageId: page.id, nodeId: n.id, [prop]: num };
      }
      if (prop === 'w' || prop === 'h') {
        return { type: 'resizeNode', pageId: page.id, nodeId: n.id, [prop]: Math.max(1, num) };
      }
      if (prop === 'opacity') {
        return { type: 'setProperties', pageId: page.id, nodeId: n.id, properties: { opacity: Math.max(0, Math.min(1, num / 100)) } };
      }
      return { type: 'setProperties', pageId: page.id, nodeId: n.id, properties: { [prop]: num } };
    });
    dispatchCommands(cmds, `修改 ${prop}`);
  }

  function buildLivePatch(prop, num) {
    if (prop === 'opacity') return { opacity: Math.max(0, Math.min(1, num / 100)) };
    if (prop === 'w' || prop === 'h') return { [prop]: Math.max(1, num) };
    if (prop === 'radius' || prop === 'strokeWidth') return { [prop]: Math.max(0, num) };
    return { [prop]: num };
  }

  function bindEvents(page, selNodes) {
    container.querySelector('[data-action="run-audit"]')?.addEventListener('click', () => onRunAudit?.());
    container.querySelector('[data-action="spread-panel"]')?.addEventListener('click', () => onToggleSpread?.(page, selNodes[0]));
    container.querySelector('[data-action="open-repeater"]')?.addEventListener('click', () => onOpenRepeater?.(page, selNodes[0]));
    container.querySelector('[data-action="annotate-sel"]')?.addEventListener('click', () => onCreateAnnotation?.(page, selNodes));
    container.querySelector('[data-action="toggle-lock"]')?.addEventListener('click', () => {
      const n = selNodes[0];
      dispatchCommands([{ type: 'setProperties', pageId: page.id, nodeId: n.id, properties: { locked: !n.locked } }], n.locked ? '解锁图层' : '锁定图层');
    });
    container.querySelector('[data-action="toggle-vis"]')?.addEventListener('click', () => {
      const n = selNodes[0];
      dispatchCommands([{ type: 'setProperties', pageId: page.id, nodeId: n.id, properties: { visible: !n.visible } }], n.visible ? '隐藏图层' : '显示图层');
    });
    container.querySelector('[data-action="delete"]')?.addEventListener('click', () => {
      dispatchCommands(selNodes.map((n) => ({ type: 'deleteNode', pageId: page.id, nodeId: n.id })), '删除图层');
    });

    container.querySelector('[data-rename-node]')?.addEventListener('change', (e) => {
      const n = selNodes[0];
      const next = e.target.value.trim();
      if (n && next && next !== n.name) {
        dispatchCommands([{ type: 'renameNode', pageId: page.id, nodeId: n.id, name: next }], '重命名图层');
      }
    });
    container.querySelector('[data-page-rename]')?.addEventListener('change', (e) => {
      const next = e.target.value.trim();
      if (next && next !== page.name) {
        dispatchCommands([{ type: 'renamePage', pageId: page.id, name: next }], '重命名页面');
      }
    });

    container.querySelectorAll('[data-board]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const key = inp.dataset.board;
        const val = evalMathExpr(inp.value, key === 'w' ? page.board.screenW : page.board.screenH);
        if (val && val >= 50) {
          dispatchCommands([{ type: 'resizeArtboard', pageId: page.id, [key]: Math.round(val) }], '调整画板尺寸');
        }
      });
    });

    // Real-time Color Pickers (input = live Rust WASM patch at 120fps; change = 1 atomic undo commit!)
    container.querySelectorAll('input[data-color]').forEach((el) => {
      const prop = el.dataset.color;
      const hexInp = container.querySelector(`input[data-color-hex="${prop}"]`);
      const origById = new Map(selNodes.map((n) => [n.id, n[prop] ?? null]));
      let dirty = false;

      el.addEventListener('input', () => {
        const val = el.value.toUpperCase();
        dirty = true;
        if (hexInp) hexInp.value = val;
        el.closest('.insp-color-ctrl')?.classList.remove('is-clear');
        for (const n of selNodes) {
          onLivePatch?.(page.id, n.id, { [prop]: val });
        }
      });

      el.addEventListener('change', () => {
        const val = el.value.toUpperCase();
        const changed = dirty || selNodes.some((n) => (origById.get(n.id) || '').toUpperCase() !== val);
        dirty = false;
        if (changed) {
          dispatchCommands(
            selNodes.map((n) => ({ type: 'setProperties', pageId: page.id, nodeId: n.id, properties: { [prop]: val } })),
            `修改${prop === 'fill' ? '填充色' : prop === 'stroke' ? '描边色' : '文字色'}`,
          );
        }
      });
    });

    // Live Hex Text Inputs
    container.querySelectorAll('input[data-color-hex]').forEach((inp) => {
      const prop = inp.dataset.colorHex;
      const picker = container.querySelector(`input[data-color="${prop}"]`);
      const origById = new Map(selNodes.map((n) => [n.id, n[prop] ?? null]));

      inp.addEventListener('input', () => {
        const norm = normalizeColor(inp.value);
        if (!norm) return;
        if (picker && !isTransparent(norm)) picker.value = pickerHex(norm);
        inp.closest('.insp-color-ctrl')?.classList.toggle('is-clear', isTransparent(norm));
        for (const n of selNodes) {
          onLivePatch?.(page.id, n.id, { [prop]: norm });
        }
      });

      inp.addEventListener('change', () => {
        const norm = normalizeColor(inp.value);
        if (!norm) {
          for (const n of selNodes) onRevertLive?.(page.id, n.id, { [prop]: origById.get(n.id) });
          return;
        }
        const commitVal = isTransparent(norm) ? '#FFFFFF00' : norm;
        dispatchCommands(
          selNodes.map((n) => ({ type: 'setProperties', pageId: page.id, nodeId: n.id, properties: { [prop]: commitVal } })),
          `修改${prop === 'fill' ? '填充色' : prop === 'stroke' ? '描边色' : '文字色'}`,
        );
      });

      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          for (const n of selNodes) onRevertLive?.(page.id, n.id, { [prop]: origById.get(n.id) });
          render();
        } else if (e.key === 'Enter') {
          inp.blur();
        }
      });
    });

    // One-click Transparent / Enable toggle
    container.querySelectorAll('[data-color-clear]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prop = btn.dataset.colorClear;
        const first = selNodes[0];
        const nextVal = isTransparent(first[prop]) ? btn.dataset.defaultHex : '#FFFFFF00';
        for (const n of selNodes) onLivePatch?.(page.id, n.id, { [prop]: nextVal });
        dispatchCommands(
          selNodes.map((n) => ({ type: 'setProperties', pageId: page.id, nodeId: n.id, properties: { [prop]: nextVal } })),
          isTransparent(nextVal) ? '清除颜色' : '启用颜色',
        );
      });
    });

    // Quick Design Token Swatches
    container.querySelectorAll('[data-token-color]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const hex = btn.dataset.tokenColor;
        const prop = e.shiftKey ? 'color' : e.altKey ? 'stroke' : 'fill';
        for (const n of selNodes) onLivePatch?.(page.id, n.id, { [prop]: hex });
        dispatchCommands(
          selNodes.map((n) => ({ type: 'setProperties', pageId: page.id, nodeId: n.id, properties: { [prop]: hex } })),
          `应用样式色 ${hex}`,
        );
      });
    });

    // Typography Align / Style toggles
    container.querySelectorAll('[data-align-val]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const textAlign = btn.dataset.alignVal;
        for (const n of selNodes) onLivePatch?.(page.id, n.id, { textAlign });
        dispatchCommands(
          selNodes.map((n) => ({ type: 'setProperties', pageId: page.id, nodeId: n.id, properties: { textAlign } })),
          '修改文字对齐',
        );
      });
    });
    container.querySelectorAll('[data-toggle-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.toggleStyle;
        const next = !selNodes[0][k];
        for (const n of selNodes) onLivePatch?.(page.id, n.id, { [k]: next });
        dispatchCommands(
          selNodes.map((n) => ({ type: 'setProperties', pageId: page.id, nodeId: n.id, properties: { [k]: next } })),
          k === 'italic' ? '切换斜体' : '切换下划线',
        );
      });
    });

    // Live Text / Numeric / Select properties
    container.querySelectorAll('[data-prop]').forEach((el) => {
      const prop = el.dataset.prop;
      const numericProps = ['x', 'y', 'w', 'h', 'radius', 'opacity', 'strokeWidth', 'rotation', 'fontSize', 'lineHeight', 'letterSpacing', 'fontWeight'];

      if (prop === 'text') {
        el.addEventListener('input', () => {
          onLivePatch?.(page.id, selNodes[0].id, { text: el.value });
        });
      } else if (numericProps.includes(prop) && el.tagName === 'INPUT') {
        el.addEventListener('input', () => {
          const base = prop === 'opacity' ? Math.round((selNodes[0].opacity ?? 1) * 100) : Number(selNodes[0][prop] ?? 0);
          const num = evalMathExpr(el.value, base);
          if (num !== null) {
            for (const n of selNodes) onLivePatch?.(page.id, n.id, buildLivePatch(prop, num));
          }
        });
      }

      el.addEventListener('change', () => {
        if (!selNodes.length) return;
        if (numericProps.includes(prop)) {
          applyNumericProp(page, selNodes, prop, el.value);
        } else if (prop === 'text') {
          dispatchCommands([{ type: 'setText', pageId: page.id, nodeId: selNodes[0].id, text: el.value, autoSize: false }], '修改文字');
        } else if (prop === 'fontFamily') {
          for (const n of selNodes) onLivePatch?.(page.id, n.id, { fontFamily: el.value });
          dispatchCommands(selNodes.map((n) => ({ type: 'setProperties', pageId: page.id, nodeId: n.id, properties: { fontFamily: el.value } })), '修改字体');
        } else {
          dispatchCommands(selNodes.map((n) => ({ type: 'setProperties', pageId: page.id, nodeId: n.id, properties: { [prop]: el.value || null } })), `修改 ${prop}`);
        }
      });
      if (el.tagName === 'INPUT') {
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') el.blur();
        });
      }
    });

    // Auto-Layout controls
    container.querySelectorAll('[data-layout]').forEach((el) => {
      el.addEventListener('change', () => {
        if (!selNodes.length) return;
        const n = selNodes[0];
        const key = el.dataset.layout;
        const cmd = { type: 'setLayout', pageId: page.id, nodeId: n.id, layout: n.layout || 'column' };
        if (key === 'layout') cmd.layout = el.value;
        else if (key === 'gap') {
          const g = evalMathExpr(el.value, n.gap ?? 0);
          if (g === null) return;
          cmd.gap = Math.max(0, g);
        } else if (key === 'padding') {
          const p = evalMathExpr(el.value, parsePaddingSingle(n.padding));
          if (p === null) return;
          cmd.padding = Math.max(0, p);
        } else if (key === 'align' && el.value) cmd.align = el.value;
        else if (key === 'justify' && el.value) cmd.justify = el.value;
        dispatchCommands([cmd], '调整自动布局');
      });
    });

    // Live Label-drag Scrubbing (120fps Rust WASM patch + Escape cancel + 1 undo commit!)
    container.querySelectorAll('label[data-scrub]').forEach((lbl) => {
      const prop = lbl.dataset.scrub;
      lbl.addEventListener('mousedown', (e) => {
        if (!selNodes.length) return;
        e.preventDefault();
        const startX = e.clientX;
        const origById = new Map(selNodes.map((n) => [
          n.id,
          prop === 'opacity' ? (n.opacity ?? 1) : (n[prop] ?? 0),
        ]));
        const first = selNodes[0];
        const base = prop === 'opacity' ? Math.round((first.opacity ?? 1) * 100) : Number(first[prop] ?? 0);
        let curVal = base;
        let cancelled = false;
        const inp = lbl.parentElement.querySelector('input');
        document.body.style.cursor = 'ew-resize';

        const onKey = (ke) => {
          if (ke.key === 'Escape') {
            cancelled = true;
            for (const n of selNodes) {
              const orig = origById.get(n.id);
              onRevertLive?.(page.id, n.id, { [prop]: orig });
            }
            if (inp) inp.value = String(base);
            cleanup();
          }
        };
        const onMove = (ev) => {
          const step = ev.shiftKey ? 10 : 1;
          const delta = Math.round((ev.clientX - startX) / 2) * step;
          curVal = base + delta;
          if (prop === 'opacity') curVal = Math.max(0, Math.min(100, curVal));
          if (prop === 'w' || prop === 'h') curVal = Math.max(1, curVal);
          if (prop === 'radius' || prop === 'strokeWidth') curVal = Math.max(0, curVal);
          if (inp) inp.value = String(curVal);
          for (const n of selNodes) {
            onLivePatch?.(page.id, n.id, buildLivePatch(prop, curVal));
          }
        };
        const cleanup = () => {
          document.body.style.cursor = '';
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          window.removeEventListener('keydown', onKey);
        };
        const onUp = () => {
          cleanup();
          if (!cancelled && curVal !== base) {
            applyNumericProp(page, selNodes, prop, String(curVal));
          }
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        window.addEventListener('keydown', onKey);
      });
    });
  }

  return { render };
}
