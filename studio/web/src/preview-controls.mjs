// True interactive form controls overlay for Preview Mode.
// Mounts pixel-aligned dropdown menus (combobox/listbox) and inline inputs directly over the canvas artboard.

function optionText(opt) {
  if (opt && typeof opt === 'object') return String(opt.text ?? opt.label ?? opt.value ?? '');
  return String(opt ?? '');
}

function mapFontStack(family) {
  const fam = family || 'PingFang SC';
  return fam === 'Songti SC'
    ? '"Songti SC", "STSong", Georgia, serif'
    : fam === 'Kaiti SC'
      ? '"Kaiti SC", "STKaiti", serif'
      : fam === 'Georgia'
        ? 'Georgia, "Songti SC", serif'
        : `"${fam}", "Inter", -apple-system, "PingFang SC", sans-serif`;
}

// Repeater instances sharing IDs are distinct runtime controls.
export const resolvePreviewHit = (page, hit) => hit?.scopedId ? page?.nodes?.find(n=>n.scopedId===hit.scopedId) : undefined;
export function createPreviewRequestQueue() {
  let tail = Promise.resolve();
  return (run, current) => {
    const next = tail.then(()=>current()?run():undefined);
    tail = next.catch(()=>{});
    return next;
  };
}

export function createPreviewControls({
  layerEl,
  getCanvasRect,
  getArtboard,
  getCamera,
  onSelectOption,
  onCommitInput,
}) {
  let active = null; // { kind: 'dropdown'|'input', scopedId, el, cleanup }

  function widgetScreenRect(node, page) {
    const ab = getArtboard();
    const cam = getCamera();
    const rect = getCanvasRect();
    if (!ab || !cam || !rect || !page) return null;
    const pad = page.board?.shellPad || 0;
    return {
      left: rect.left + (ab.x + pad + node.x) * cam.zoom + cam.panX,
      top: rect.top + (ab.y + pad + node.y) * cam.zoom + cam.panY,
      width: Math.max(24, node.w * cam.zoom),
      height: Math.max(20, node.h * cam.zoom),
      zoom: cam.zoom,
    };
  }

  function close() {
    if (!active) {
      if (layerEl) {
        layerEl.innerHTML = '';
        layerEl.hidden = true;
      }
      return;
    }
    const prev = active;
    active = null;
    prev.cleanup?.();
    if (layerEl) {
      layerEl.innerHTML = '';
      layerEl.hidden = true;
    }
  }

  function isOpen() {
    return Boolean(active);
  }

  function openDropdown(node, page, generation) {
    if (!layerEl || !node) return;
    // Toggle closed if clicking the same dropdown
    if (active?.kind === 'dropdown' && active.scopedId === node.scopedId) {
      close();
      return;
    }
    close();

    const r = widgetScreenRect(node, page);
    if (!r) return;
    const rawOpts = Array.isArray(node.options) ? node.options : [];
    const options = rawOpts.map(optionText);
    if (!options.length) return;

    const isMultiple = node.type === 'listbox' && Boolean(node.multiple);
    const selectedSet = new Set();
    if (isMultiple && Array.isArray(node.selectedIndices)) {
      for (const idx of node.selectedIndices) {
        if (options[idx] !== undefined) selectedSet.add(options[idx]);
      }
    } else {
      const cur = node.text || node.selected || (typeof node.selectedIndex === 'number' ? options[node.selectedIndex] : '') || options[0];
      if (cur !== undefined && cur !== '') selectedSet.add(String(cur));
    }

    const menu = document.createElement('div');
    menu.className = 'pv-dropdown';
    menu.setAttribute('role', 'listbox');
    menu.tabIndex = -1;
    menu.style.minWidth = `${Math.max(r.width, 112)}px`;
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - Math.max(r.width, 132) - 8, r.left))}px`;

    const estH = Math.min(240, options.length * 32 + 10);
    const openAbove = r.top + r.height + 4 + estH > window.innerHeight - 12 && r.top - estH - 4 > 12;
    if (openAbove) {
      menu.style.top = `${Math.max(12, r.top - estH - 4)}px`;
    } else {
      menu.style.top = `${Math.max(12, r.top + r.height + 4)}px`;
    }

    let focusedIdx = Math.max(0, options.findIndex((o) => selectedSet.has(o)));
    const buttons = [];

    const syncFocus = () => {
      buttons.forEach((b, idx) => b.classList.toggle('focused', idx === focusedIdx));
      buttons[focusedIdx]?.scrollIntoView({ block: 'nearest' });
    };

    const pickOption = async (val, btnEl) => {
      if (isMultiple) {
        if (selectedSet.has(val)) selectedSet.delete(val);
        else selectedSet.add(val);
        btnEl.classList.toggle('selected', selectedSet.has(val));
        const mark = btnEl.querySelector('.pv-check');
        if (mark) mark.textContent = selectedSet.has(val) ? '✓' : '';
        await onSelectOption?.(node, val, generation);
      } else {
        close();
        await onSelectOption?.(node, val, generation);
      }
    };

    options.forEach((optLabel, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pv-dropdown-item';
      btn.setAttribute('role', 'option');
      btn.dataset.optionIndex = String(idx);
      btn.dataset.optionValue = optLabel;
      const isSel = selectedSet.has(optLabel);
      if (isSel) btn.classList.add('selected');
      btn.setAttribute('aria-selected', isSel ? 'true' : 'false');

      const txt = document.createElement('span');
      txt.className = 'pv-opt-label';
      txt.textContent = optLabel;
      const chk = document.createElement('span');
      chk.className = 'pv-check';
      chk.textContent = isSel ? '✓' : '';

      btn.append(txt, chk);
      btn.addEventListener('mouseenter', () => {
        focusedIdx = idx;
        syncFocus();
      });
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        pickOption(optLabel, btn);
      });
      menu.appendChild(btn);
      buttons.push(btn);
    });

    const onDocDown = (e) => {
      if (!menu.contains(e.target)) close();
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        focusedIdx = (focusedIdx + 1) % options.length;
        syncFocus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        focusedIdx = (focusedIdx - 1 + options.length) % options.length;
        syncFocus();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        pickOption(options[focusedIdx], buttons[focusedIdx]);
      }
    };

    layerEl.innerHTML = '';
    layerEl.appendChild(menu);
    layerEl.hidden = false;
    syncFocus();
    menu.focus({ preventScroll: true });

    // Defer outside click listener by a tick so the opening mousedown doesn't close it immediately
    const timer = setTimeout(() => {
      window.addEventListener('mousedown', onDocDown, true);
    }, 0);
    window.addEventListener('keydown', onKeyDown, true);

    active = {
      kind: 'dropdown',
      scopedId: node.scopedId,
      el: menu,
      cleanup() {
        clearTimeout(timer);
        window.removeEventListener('mousedown', onDocDown, true);
        window.removeEventListener('keydown', onKeyDown, true);
      },
    };
  }

  function openInlineInput(node, page, generation) {
    if (!layerEl || !node) return;
    if (active?.kind === 'input' && active.scopedId === node.scopedId) {
      active.el?.focus();
      return;
    }
    close();

    const r = widgetScreenRect(node, page);
    if (!r) return;
    const el = document.createElement(node.multiline ? 'textarea' : 'input');
    if (!node.multiline) el.type = 'text';
    el.className = 'pv-inline-input';
    el.dataset.targetId = node.scopedId;
    el.value = String(node.text ?? node.value ?? '');
    if (node.placeholder) el.placeholder = String(node.placeholder);
    if (Number.isInteger(node.maxLength) && node.maxLength >= 0) el.maxLength = node.maxLength;
    if (node.readOnly) el.readOnly = true;

    const rawFill = String(node.fill || '').trim().toLowerCase();
    const isClearFill = !rawFill || rawFill === 'transparent' || rawFill === '#ffffff00' || rawFill.endsWith('00');
    const padX = Math.max(8, (node.textPaddingX ?? node.padX ?? 10) * r.zoom);
    el.style.left = `${r.left}px`;
    el.style.top = `${r.top}px`;
    el.style.width = `${r.width}px`;
    el.style.height = `${r.height}px`;
    el.style.fontSize = `${Math.max(11, (node.fontSize || 14) * r.zoom)}px`;
    el.style.fontFamily = mapFontStack(node.fontFamily);
    el.style.fontWeight = String(node.fontWeight || 400);
    el.style.color = node.color || '#181929';
    el.style.background = isClearFill ? '#FFFFFF' : node.fill;
    el.style.borderRadius = `${Math.max(4, (node.radius || 8) * r.zoom)}px`;
    el.style.padding = node.multiline ? `${Math.max(6, 8 * r.zoom)}px ${padX}px` : `0 ${padX}px`;
    el.style.textAlign = node.textAlign || 'left';

    const origValue = el.value;
    let composing = false;
    let settled = false;

    const commit = async () => {
      if (settled) return;
      settled = true;
      const nextVal = el.value;
      close();
      if (nextVal !== origValue) await onCommitInput?.(node, nextVal, generation);
    };

    const cancel = () => {
      if (settled) return;
      settled = true;
      close();
    };

    el.addEventListener('compositionstart', () => { composing = true; });
    el.addEventListener('compositionend', () => { composing = false; });
    el.addEventListener('mousedown', (e) => e.stopPropagation());
    el.addEventListener('keydown', (e) => {
      if (composing || e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      } else if (e.key === 'Enter' && !node.multiline) {
        e.preventDefault();
        e.stopPropagation();
        commit();
      }
    });
    el.addEventListener('blur', () => {
      if (!settled) commit();
    });

    layerEl.innerHTML = '';
    layerEl.appendChild(el);
    layerEl.hidden = false;
    el.focus({ preventScroll: true });
    const end = el.value.length;
    try { el.setSelectionRange(end, end); } catch {}

    active = {
      kind: 'input',
      scopedId: node.scopedId,
      el,
      cleanup() { settled = true; },
    };
  }

  return {
    openDropdown,
    openInlineInput,
    close,
    isOpen,
  };
}
