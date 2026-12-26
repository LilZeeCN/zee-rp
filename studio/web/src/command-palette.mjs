// Instant Cmd+K Command Palette.

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function createCommandPalette({ backdropEl, inputEl, listEl, getItems, search }) {
  let items = [];
  let filtered = [];
  let activeIdx = 0;

  function renderList() {
    listEl.innerHTML = filtered.length
      ? filtered
          .slice(0, Math.max(40,activeIdx+1))
          .map((it, i) => `<div class="cmdk-item ${i === activeIdx ? 'active' : ''}" data-ci="${i}"><span>${esc(it.label)}</span><kbd>${esc(it.hint || '')}</kbd></div>`)
          .join('')
      : `<div style="padding:14px;color:var(--ink-3);font-size:12px;">没有匹配的命令或节点</div>`;
    listEl.querySelector('.active')?.scrollIntoView({block:'nearest'});
    listEl.querySelectorAll('[data-ci]').forEach((el) => {
      el.addEventListener('click', () => run(Number(el.dataset.ci)));
    });
  }

  function filter() {
    const q = inputEl.value.trim().toLowerCase();
    filtered = q
      ? items.filter((it) => !it.page && `${it.label} ${it.hint || ''} ${it.keywords || ''}`.toLowerCase().includes(q))
      : items;
    if(q && search) filtered=[...search(q),...filtered];
    activeIdx = 0;
    renderList();
  }

  function open() {
    items = getItems();
    inputEl.value = '';
    backdropEl.hidden = false;
    filter();
    inputEl.focus();
  }

  function close() {
    backdropEl.hidden = true;
  }

  function run(idx) {
    const it = filtered[idx];
    if (!it) return;
    close();
    it.run?.();
  }

  inputEl.addEventListener('input', filter);
  inputEl.addEventListener('keydown', (e) => {
    if(e.isComposing)return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); activeIdx = Math.min(filtered.length - 1, activeIdx + 1); renderList(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); activeIdx = Math.max(0, activeIdx - 1); renderList(); }
    else if (e.key === 'Enter') { e.preventDefault(); run(activeIdx); }
  });
  backdropEl.addEventListener('click', (e) => {
    if (e.target === backdropEl) close();
  });

  return { open, close, toggle: () => (backdropEl.hidden ? open() : close()) };
}
