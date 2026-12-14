// One target/engine contract shared by official Axure HTML verification and
// the Studio-html projection. Verifiers must not grow separate alias tables:
// both consume the same canonical RP/1 symbol metadata, with the raw caller
// target retained as the first lookup key for human-readable widgets.

/** Derive RP/1 component-instance names from native logical widget paths. */
export function componentAliases(symbol) {
  const logical = String(symbol?.logicalId ?? symbol?.id ?? '');
  const parts = logical.split('/');
  const item = parts.lastIndexOf('item');
  if (item < 0 || parts.length <= item + 2) return [];
  // Native map: .../item/entry/open. RP/1 instance: entry__open.
  return [parts.slice(item + 1).join('__')];
}

/** Canonical metadata keys of a preview symbol, in deterministic lookup order. */
export function previewSymbolKeys(symbol) {
  return [
    symbol?.id, symbol?.logicalId, symbol?.name, symbol?.display, symbol?.label, symbol?.pointer,
    ...(Array.isArray(symbol?.aliases) ? symbol.aliases : []),
    ...componentAliases(symbol),
  ].filter(Boolean);
}

/** Candidate names for matching a symbol against observed DOM/runtime widgets. */
export function previewCandidateNames(symbol, target) {
  if (!symbol) return [target].filter(Boolean);
  return [...new Set([target, ...previewSymbolKeys(symbol)].filter(Boolean))];
}

export function resolvePreviewSymbol(map, target, { activePageName, activePageId } = {}) {
  let found = (map.symbols ?? []).filter(s =>
    previewSymbolKeys(s).includes(target)
    || (typeof s.id === 'string' && s.id.endsWith('/' + target)),
  );
  if (found.length > 1 && !target.includes('/') && (activePageId || activePageName)) {
    const local = found.filter(symbol => {
      const pageId = symbol.pageId ?? symbol.id?.split('/')[0];
      const pageName = symbol.pageName ?? symbol.page;
      return activePageId
        ? pageId === activePageId
        : pageName === activePageName || (map.pages || []).some(p => p.id === pageId && p.name === activePageName);
    });
    if (local.length) found = local;
  }
  if (found.length !== 1) {
    const message = found.length > 1
      ? `当前页目标「${target}」重名或存在多个匹配项（${found.map(s => s.id).join('、')}）。请用页面ID/元件ID（如 home/save_btn）或候选项定位。`
      : `当前页未找到唯一目标「${target}」。请用页面ID/元件ID（如 home/save_btn）或候选项定位。外部 HTML 可使用 Axure 元件名（DOM 中的 data-label）。`;
    throw Object.assign(new Error(message), { code: 'E_PREVIEW_TARGET', candidates: found.map(s => s.id) });
  }
  return found[0];
}

/** fast only tunes polling; an explicit evidence engine always wins. */
export function selectVerifyEngine({ engine, fast } = {}) {
  return engine && engine !== 'auto' ? engine : (fast ? 'studio-html' : 'auto');
}
