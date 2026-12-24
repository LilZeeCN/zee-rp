import { resolveDocumentScene } from './scene-resolver.mjs';
import { dispatchRowFormChange, evaluatePrototypeExpression, executePrototypeInteraction, isDynamicValueExpr, refreshRp1Bindings } from './prototype-runtime.mjs';
import { repeaterDatasetName, repeaterInlineRows, repeaterRowScope, resolveRepeaterRowTarget, applyRepeaterView as applyStaticRepeaterView } from './repeater-view.mjs';
import { lintDocumentInteractions } from './interaction-lint.mjs';

import { SCENARIO_STEP_SCHEMA } from './scenario-contract.mjs';
export { SCENARIO_STEP_SCHEMA };

export function liveRowSelector(target) {
  const raw = String(target?.ref ?? target).replace(/^@/, '').replace(/:/g, '/');
  const indexed = raw.match(/^(.+?)\[(?:rowIndex\s*=\s*)?(\d+)\](?:[/.](.+))?$/);
  if (!indexed) return { raw, path: raw, index: null };
  const [, path, index, child] = indexed;
  return {
    raw,
    path: child ? path.replace(/\/(?:item|template)$/, '') + '/item/' + child : path,
    index: Number(index),
  };
}

function sameLiveTemplate(entry, path, full) {
  const template = entry.templateScopedId;
  const item = template?.replace('/template/', '/item/');
  return entry.id === path || entry.name === path || template === full || item === full;
}

// Model and live browser assertions agree on canonical instance IDs and the
// visible-index shorthand at the edge. An ambiguous bare label is not row 0.
export function matchLiveSceneTargets(nodes, target, pageId) {
  const { path, index } = liveRowSelector(target);
  const prefix = pageId + '/';
  const full = path.startsWith(prefix) ? path : prefix + path;
  const list = (nodes ?? []).filter(n => !n.repeaterTemplateOwner);
  const exact = index === null ? list.filter(n => n.scopedId === full) : [];
  if (exact.length || path.includes('/@row/')) return exact;
  const ordinary = index === null ? list.filter(n => !n.rowInstanceScope &&
    (n.scopedId.endsWith('/'+path) || n.id === path || n.name === path)) : [];
  if (ordinary.length) return ordinary.length > 1 && ordinary.some(n=>n.visible) ? ordinary.filter(n=>n.visible) : ordinary;
  return list.filter(n => n.rowInstanceScope && (index === null || n.rowIndex === index) && sameLiveTemplate(n,path,full));
}

function initialOptionValue(node) {
  const options = Array.isArray(node.options) ? node.options : [];
  if (node.type === 'listbox' && node.multiple) {
    if (Array.isArray(node.selectedIndices)) return node.selectedIndices.map(i=>options[i]).filter(v=>v!==undefined);
    const chosen = options[node.selectedIndex] ?? node.selected;
    return typeof chosen === 'string' ? [chosen] : [];
  }
  return options[node.selectedIndex ?? 0] ?? node.selected ?? '';
}
const changeEvent = node => node.on?.change || node.on?.input || node.interactions?.change || node.interactions?.input || node.onChange;
const itemLoadEvent = node => {
  const events=node?.on || node?.interactions || {};
  return events.itemload || events.itemLoad || events['item-load'] || events.OnItemLoad || node?.onItemLoad;
};

export class StudioRuntimeSession {
  constructor(doc, { sessionId = `rt_${Date.now()}`, projectDir = null } = {}) {
    this.sessionId = sessionId;
    this.projectDir = projectDir;
    this.docSnapshot = structuredClone(doc);
    this.reset();
  }

  reset(startPageId = null) {
    const pages = this.docSnapshot.pages || [];
    this.currentPageId = startPageId || pages[0]?.id || 'home';
    this.interactionScope = null;
    this.variables = {};
    for (const [k, v] of Object.entries(this.docSnapshot.variables || {})) {
      this.variables[k] = v && typeof v === 'object' && 'value' in v ? v.value : v;
    }

    this.inputs = {};
    this.checked = {};
    this.selectedOptions = {};
    this.selectedNodes = {};
    this.disabledOverrides = {}; this.focusRequest=null;
    this.visibility = {};
    this.textOverrides = {};
    this.textFormulas = {};
    this.panelStates = {};
    this.panelTimers = {};
    this.widgetPositions = {};
    this.dragStartPositions = {};
    this.datasets = {};
    this._rowIdentities = new WeakMap();
    this._repeaterViewSpecs = {};
    this._loadedRepeaterRows = new Set();
    this._canLoadRepeaterItems = false;
    this._rowGenerations = new Map();
    this._datasetIdentityFields = new Map();
    const collectKeys = node => {
      if (!node) return;
      if (node.type === 'repeater') {
        const name = repeaterDatasetName(node);
        if (node.key && !this._datasetIdentityFields.has(name)) this._datasetIdentityFields.set(name, node.key);
        if (itemLoadEvent(node)) this._canLoadRepeaterItems = true;
      }
      for (const child of node.children || []) collectKeys(child);
      for (const state of node.states || []) collectKeys(state.root);
      if (node.template) collectKeys(node.template);
    };
    for (const pg of pages) collectKeys(pg.root);
    this.datasetFilters = {};
    this.datasetSorts = {};
    this.datasetPages = {};
    this.datasetPageSizes = {};
    this.selectedRows = {};
    this.cardFlipped = {};
    this.trace = [];

    for (const [dsName, ds] of Object.entries(this.docSnapshot.datasets || {})) {
      const rows = Array.isArray(ds?.rows) ? structuredClone(ds.rows) : Array.isArray(ds) ? structuredClone(ds) : [];
      const key = ds?.key ?? this._datasetIdentityFields.get(dsName) ?? 'id';
      if (ds?.key) this._datasetIdentityFields.set(dsName, ds.key);
      this.datasets[dsName] = rows.map((r, idx) => ({
        ...r,
        _rowId: r._rowId ?? r[key] ?? r.id ?? `row_${idx + 1}`,
      }));
      this.datasetFilters[dsName] = null;
      this.datasetSorts[dsName] = null;
      this.datasetPages[dsName] = 1;
      this.datasetPageSizes[dsName] = null;
      this.selectedRows[dsName] = new Set();
    }

    // Initialize inputs, visibility, and panelStates from document tree
    for (const pg of pages) {
      this._initTreeState(pg.root, pg.id);
    }
    this._refreshRp1Bindings();
    this._triggerPageLoadEvents(this.currentPageId);

    return this.getState();
  }

  _triggerPageLoadEvents(pageId) {
    const pg = this.docSnapshot.pages.find(p => p.id === pageId);
    if (!pg) return;
    const walkLoad = (node, scopePrefix) => {
      if (!node || typeof node !== 'object') return;
      const spec = node.on?.load || node.interactions?.load;
      if (spec) {
        const before = this.interactionScope;
        this.interactionScope = scopePrefix;
        try {
          executePrototypeInteraction(this, spec, [], { declaredVariables: this.docSnapshot.variables });
        } finally {
          this.interactionScope = before;
        }
      }
      for (const ch of node.children || []) walkLoad(ch, scopePrefix);
    };
    const pageSpec = pg.on?.load || pg.interactions?.load;
    if (pageSpec) {
      const before = this.interactionScope;
      this.interactionScope = pg.id;
      try {
        executePrototypeInteraction(this, pageSpec, [], { declaredVariables: this.docSnapshot.variables });
      } finally {
        this.interactionScope = before;
      }
    }
    if (pg.root) walkLoad(pg.root, pg.id);
  }

  _initTreeState(node, pageId, scopePrefix = pageId) {
    if (!node || typeof node !== 'object') return;
    const scopedId = `${scopePrefix}/${node.id}`;
    if (node.visible === false || node.hidden === true) {
      this.visibility[scopedId] = false;
    }
    if (node.type === 'input') {
      const raw = node.value !== undefined ? node.value : '';
      if (!isDynamicValueExpr(raw)) {
        const str = String(raw);
        const val = Number.isInteger(node.maxLength) && node.maxLength >= 0 ? str.slice(0, node.maxLength) : str;
        this.inputs[scopedId] = val;
      }
    }
    if (node.type === 'checkbox' || node.type === 'radio') {
      this.checked[scopedId] = Boolean(node.checked ?? node.selected);
    } else if (node.type === 'combobox' || node.type === 'listbox') {
      const opts = Array.isArray(node.options) ? node.options : [];
      if (Array.isArray(node.selectedIndices) && node.selectedIndices.length) {
        this.selectedOptions[scopedId] = node.selectedIndices.map(i => opts[i]).filter(v => v !== undefined);
      } else {
        const idx = typeof node.selectedIndex === 'number'
          ? node.selectedIndex
          : typeof node.selected === 'string'
            ? opts.indexOf(node.selected)
            : node.type === 'combobox'
              ? 0
              : -1;
        if (idx >= 0 && opts[idx] !== undefined) this.selectedOptions[scopedId] = opts[idx];
      }
    } else if (typeof node.selected === 'boolean') {
      this.selectedNodes[scopedId] = node.selected;
    }
    if (node.type === 'dynamic-panel' && Array.isArray(node.states) && node.states.length > 0) {
      const active = node.activeState || node.states[0].id;
      this.panelStates[scopedId] = active;
      for (const st of node.states) {
        if (st.root) this._initTreeState(st.root, pageId, `${scopedId}/${st.id}`);
      }
    }
    if (node.type === 'repeater') {
      const key = repeaterDatasetName(node);
      const inlineRows = repeaterInlineRows(node);
      if (!this.datasets[key] && (inlineRows.length || Array.isArray(node.rows))) {
        const seedRows = inlineRows.length ? inlineRows : node.rows;
        this.datasets[key] = structuredClone(seedRows).map((r, idx) => ({
          ...r,
          _rowId: r._rowId ?? r[node.key || 'id'] ?? r.id ?? `row_${idx + 1}`,
        }));
        this.datasetFilters[key] = null;
        this.datasetSorts[key] = null;
        this.selectedRows[key] = new Set();
      }
      if (Number.isInteger(node.pageSize) && node.pageSize > 0) {
        this.datasetPageSizes[key] = node.pageSize;
      }
      if (this.datasetPages[key] === undefined || (Number.isInteger(node.page) && node.page >= 1)) {
        this.datasetPages[key] = Number.isInteger(node.page) && node.page >= 1 ? node.page : 1;
      }
    }
    const collectFormulas = spec => {
      if (!spec || typeof spec !== 'object') return;
      if (Array.isArray(spec)) { spec.forEach(collectFormulas); return; }
      if (spec.type === 'set-text' && spec.target) {
        const expr = spec.text ?? spec.value;
        if (typeof expr === 'string' && expr.includes('dataset.')) {
          const target = this.findNodeEntry(pageId, spec.target, { scopePrefix });
          if (target && !this.textFormulas[target.scopedId]) this.textFormulas[target.scopedId] = { pageId, scopePrefix, expr };
        }
      }
      for (const k of ['actions', 'then', 'else', 'cases']) if (spec[k]) collectFormulas(spec[k]);
    };
    if (node.on?.click) collectFormulas(node.on.click);
    if (Array.isArray(node.children)) {
      for (const ch of node.children) this._initTreeState(ch, pageId, scopePrefix);
    }
  }

  _rowIdentity(dataset, row, index) {
    if (this._rowIdentities.has(row)) return this._rowIdentities.get(row);
    const id = row._rowId ?? row[this._datasetIdentityFields.get(dataset) ?? 'id'] ?? row.id ?? `row_${index + 1}`;
    const key = String(id);
    if (!this._rowGenerations.has(dataset)) this._rowGenerations.set(dataset, new Map());
    const history = this._rowGenerations.get(dataset);
    const incarnation = (history.get(key) ?? -1) + 1;
    history.set(key, incarnation);
    const identity = { id, incarnation: incarnation || null };
    this._rowIdentities.set(row, identity);
    return identity;
  }

  findAggregateRepeater(target,dataset) {
    if(target) {
      const owner=this.findNodeEntry(this.currentPageId,target);
      return owner?.node.type==='repeater'?{...owner.node,scopedId:owner.scopedId}:null;
    }
    const page=this.docSnapshot.pages.find(p=>p.id===this.currentPageId);
    if(!page)return null;
    const owners=this._pageEntries(page).filter(entry=>entry.active&&entry.node.type==='repeater'
      &&repeaterDatasetName(entry.node)===dataset);
    return owners.length===1?{...owners[0].node,scopedId:owners[0].scopedId}:null;
  }

  getRepeaterRows(repeater) {
    return this._ownerRepeaterView(repeater,repeater.scopedId).rows;
  }

  _ownerRepeaterView(node, scopedId, rows = null, datasetPage = null) {
    const dataset = repeaterDatasetName(node);
    const spec = this._repeaterViewSpecs[scopedId];
    const allRows = rows ?? this.getVisibleDatasetRows(dataset);
    const context = { pageId: scopedId.split('/')[0], scopePrefix: scopedId.slice(0,scopedId.lastIndexOf('/')) };
    const filtered = spec?.filters?.length
      ? allRows.filter(row=>spec.filters.every(filter=>{
        const result=this.evaluateExpression(filter.where,row,{...context,...filter.expressionContext});
        if(filter.expressionContext?.strict&&typeof result!=='boolean')
          throw Object.assign(new Error('Repeater predicate must return a boolean'),{code:'E_REPEATER_EXPRESSION'});
        return Boolean(result);
      })) : allRows;
    const unpaged = applyStaticRepeaterView(filtered, { ...node, pageSize:null,
      sort: spec?.sort !== undefined ? spec.sort : node.sort });
    const size = Number.isInteger(node.pageSize) && node.pageSize>0 ? node.pageSize : null;
    const totalPages = size ? Math.max(1,Math.ceil(unpaged.length/size)) : 1;
    const actualPage = datasetPage ?? this.getDatasetPage(dataset);
    const page = Math.max(1,Math.min(totalPages, spec?.page ?? actualPage ?? 1));
    return { allRows, rows:size ? unpaged.slice((page-1)*size,page*size) : unpaged, page, totalPages };
  }

  // Native RP/1 data view actions address one Repeater, even when multiple
  // Repeaters reference the same data source. Legacy dataset actions are not
  // silently reinterpreted as owner-specific actions.
  applyRepeaterView(repeater, dataset, action, expressionContext) {
    if (!['data-filter','data-clear-filter','data-sort','data-clear-sort','data-page'].includes(action.type)) return undefined;
    const owner = this.findNodeEntry(this.currentPageId,action.target);
    if (!owner || owner.node.type !== 'repeater' || repeaterDatasetName(owner.node) !== dataset) return undefined;
    const view = this._repeaterViewSpecs[owner.scopedId] ??= {};
    if (action.type === 'data-filter') {
      view.filters = [...(view.filters??[]).filter(filter=>filter.name!==action.name), {name:action.name,where:action.where,expressionContext}];
      view.page = 1;
    } else if (action.type === 'data-clear-filter') {
      view.filters = action.name ? (view.filters??[]).filter(filter=>filter.name!==action.name) : [];
      view.page = 1;
    } else if (action.type === 'data-sort') {
      view.sort = { field:action.column, order:action.direction === 'descending' ? 'desc' : 'asc' };
    } else if (action.type === 'data-clear-sort') {
      view.sort = null;
    } else {
      const current = this._ownerRepeaterView(repeater,owner.scopedId);
      const requested = action.page;
      view.page = requested==='next' ? current.page+1 : requested==='previous' ? current.page-1
        : requested==='first' ? 1 : requested==='last' ? current.totalPages : Number(requested) || current.page;
      view.page = Math.max(1,Math.min(current.totalPages,view.page));
    }
    return true;
  }

  invalidateRepeaterRows(dataset, action, repeater) {
    let ownerScopes;
    if (action.type === 'data-add' || action.type === 'data-update' || action.type === 'data-delete') {
      ownerScopes = this.docSnapshot.pages.flatMap(pg=>this._pageEntries(pg)
        .filter(e=>e.node.type==='repeater'&&repeaterDatasetName(e.node)===dataset).map(e=>e.scopedId));
      // Included on the active page for a nested or generated dataset owner.
      const pg=this.docSnapshot.pages.find(page=>page.id===this.currentPageId);
      if (pg) ownerScopes.push(...this._pageEntries(pg,{repeat:true})
        .filter(e=>e.rowInstanceScope&&e.node.type==='repeater'&&repeaterDatasetName(e.node)===dataset).map(e=>e.scopedId));
    } else {
      const entry = this.findNodeEntry(this.currentPageId, action.target);
      ownerScopes = entry?.node.type==='repeater' ? [entry.scopedId] : [];
    }
    const prefixes = [...new Set(ownerScopes)].map(s=>s+'/@row/');
    const stale = key => prefixes.some(prefix=>key.startsWith(prefix));
    for (const state of [this.inputs,this.checked,this.selectedOptions,this.selectedNodes,this.disabledOverrides,this.visibility,
      this.textOverrides,this.textFormulas,this.panelStates,this.panelTimers,this.widgetPositions,this.dragStartPositions]) {
      for (const key of Object.keys(state)) if (stale(key)) delete state[key];
    }
    for (const key of this._loadedRepeaterRows) if (stale(key)) this._loadedRepeaterRows.delete(key);
    if (!this._resolvingLiveRows) this._loadRepeaterItems();
  }

  _loadRepeaterItems() {
    if (!this._canLoadRepeaterItems || this._loadingRepeaterItems) return;
    const pg = this.docSnapshot.pages.find(p=>p.id===this.currentPageId);
    if (!pg) return;
    this._loadingRepeaterItems = true;
    try {
      const entries = this._pageEntries(pg,{repeat:true});
      const owners = new Map(entries.filter(e=>e.node.type==='repeater').map(e=>[e.scopedId,e.node]));
      for (const entry of entries) {
        if (!entry.active || !entry.rowInstanceScope || this._loadedRepeaterRows.has(entry.rowInstanceScope)) continue;
        this._loadedRepeaterRows.add(entry.rowInstanceScope);
        const action = itemLoadEvent(owners.get(entry.rowOwnerScopedId));
        if (action) this._runEntryEvent({ ...entry, scopePrefix:entry.rowInstanceScope },action,[]);
      }
    } finally { this._loadingRepeaterItems = false; }
  }

  _pageEntries(pg, { repeat = false } = {}) {
    const entries = [];
    const views = new Map();
    const getRows = (node, scopedId) => {
      const name = repeaterDatasetName(node);
      if (!views.has(name)) views.set(name, { rows: this.getVisibleDatasetRows(name), page: this.getDatasetPage(name) });
      const view = views.get(name);
      return this._ownerRepeaterView(node,scopedId,view.rows,view.page).rows;
    };
    const walk = (node, prefix, active = true, instance = null) => {
      if (!node) return;
      const scopedId = `${prefix}/${node.id}`;
      entries.push({ node, id: node.id, name: node.name ?? node.id, scopedId, scopePrefix: prefix, pageId: pg.id, active,
        ...(instance ? { rowInstanceScope: instance.scope, rowData: instance.data, rowIndex: instance.index,
          templateScopedId: instance.template + scopedId.slice(instance.scope.length), rowOwnerScopedId: instance.owner } : {}) });
      for (const child of node.children || []) walk(child, prefix, active, instance);
      for (const state of node.states || []) {
        const selected = this.panelStates[scopedId] || node.activeState || node.states[0]?.id;
        walk(state.root, `${scopedId}/${state.id}`, active && state.id === selected, instance);
      }
      if (repeat && node.type === 'repeater' && node.template) {
        for (const [index, row] of getRows(node,scopedId).entries()) {
          const id = row._rowId ?? row[node.key || 'id'] ?? `row_${index + 1}`;
          const scope = repeaterRowScope(scopedId, id, row._rowInstanceVersion);
          walk(node.template, scope, active, { scope, data: row, index, template: scopedId + '/template', owner: scopedId });
        }
      }
    };
    walk(pg.root, pg.id);
    return entries;
  }

  findNodeEntry(pageId,targetId,options={}) {
    const entry=this._findNodeEntry(pageId,targetId,options);
    if(!entry||!Object.hasOwn(this.disabledOverrides,entry.scopedId))return entry;
    const disabled=this.disabledOverrides[entry.scopedId];
    return {...entry,node:{...entry.node,disabled,state:!disabled&&entry.node.state==='disabled'?'default':entry.node.state}};
  }

  _findNodeEntry(pageId, targetId, { scopePrefix = this.interactionScope } = {}) {
    const { raw, path, index } = liveRowSelector(targetId);
    const explicitPage = this.docSnapshot.pages.find(pg => path.startsWith(`${pg.id}/`));
    const pg = explicitPage || this.docSnapshot.pages.find(p => p.id === pageId);
    if (!pg) return null;
    const full = explicitPage ? path : `${pg.id}/${path}`;
    const explicitRow = path.includes('/@row/');
    const templateAlias = /\/(?:template|item)\//.test(path);
    const localRow = scopePrefix?.includes('/@row/') && (!explicitPage || explicitPage.id === pageId && templateAlias);
    const finish = (entries, code='E_RUNTIME_TARGET_AMBIGUOUS') => {
      if (entries.length > 1) throw Object.assign(new Error(`运行态目标 ${raw} 不唯一，请使用完整作用域路径或具体行`),
        { code, targetId: raw, candidates: entries.map(e => e.scopedId) });
      return entries[0] || null;
    };
    const filterMatches = entries => {
      let matches = entries.filter(e => e.scopedId === full);
      if (!matches.length && path.includes('/')) {
        const suffix = explicitPage ? path.slice(explicitPage.id.length + 1) : path;
        matches = entries.filter(e => e.node.id === suffix || e.scopedId.endsWith('/' + suffix));
        if (matches.length > 1 && matches.some(e => e.active)) matches = matches.filter(e => e.active);
      }
      if (!path.includes('/') && scopePrefix && scopePrefix !== pg.id) {
        const local = entries.filter(e => e.scopePrefix === scopePrefix && (e.node.id === path || e.node.name === path));
        if (local.length) matches = local;
      }
      if (!matches.length && !path.includes('/')) {
        matches = entries.filter(e => e.node.id === path || e.node.name === path);
        const local = matches.filter(e => e.scopePrefix === scopePrefix);
        if (local.length) matches = local;
        else if (matches.some(e => e.active)) matches = matches.filter(e => e.active);
      }
      return matches;
    };
    // Page/static controls keep their existing semantics. In particular, a
    // filter expression which reads a global widget must not recurse into rows.
    const staticEntries = this._pageEntries(pg);
    const staticMatches = !explicitRow && !templateAlias && index === null ? filterMatches(staticEntries) : [];
    if (!localRow && staticMatches.length) return finish(staticMatches);
    if (!this._resolvingLiveRows) {
      let live;
      try {
        this._resolvingLiveRows = true;
        live = this._pageEntries(pg, { repeat: true }).filter(e => e.rowInstanceScope);
      } finally {
        this._resolvingLiveRows = false;
      }
      if (explicitRow) return resolveRepeaterRowTarget(live, full, null);
      if (localRow && index === null) {
        const rowScope = live.filter(e => scopePrefix === e.rowInstanceScope || scopePrefix.startsWith(e.rowInstanceScope + '/'))
          .reduce((best, e) => !best || e.rowInstanceScope.length > best.length ? e.rowInstanceScope : best, null);
        const exactLocal = live.filter(e => e.rowInstanceScope === rowScope && e.scopePrefix === scopePrefix
          && (e.id === path || e.name === path));
        if (exactLocal.length) return finish(exactLocal, 'E_REPEATER_TARGET_AMBIGUOUS');
        const sameRow = live.filter(e => e.rowInstanceScope === rowScope);
        const activeSameRow = sameRow.filter(e => e.active && (sameLiveTemplate(e, path, full) || !explicitPage && path.includes('/') && e.templateScopedId.endsWith('/'+path)));
        if (activeSameRow.length === 1) return activeSameRow[0];
        const match = resolveRepeaterRowTarget(sameRow, !path.includes('/') ? path : full, rowScope);
        if (match) return match;
      }
      if (!localRow || index !== null) {
        let matches = live.filter(e => (index === null || e.rowIndex === index) && sameLiveTemplate(e, path, full));
        if (matches.length > 1 && matches.some(e => e.active)) matches = matches.filter(e => e.active);
        if (matches.length) return finish(matches, 'E_REPEATER_TARGET_AMBIGUOUS');
      }
      if (explicitRow || templateAlias || index !== null) return null;
    }
    if (staticMatches.length) return finish(staticMatches);
    if (explicitRow || templateAlias || index !== null) return null;
    // Generated component/macro nodes still resolve by their established IDs.
    const scene = resolveDocumentScene(this.docSnapshot, { projectDir: this.projectDir, activePanelStates: this.panelStates, pageIds:[pg.id] });
    const nodes = scene.pages.find(p => p.id === pg.id)?.nodes || [];
    const suffix = explicitPage ? path.slice(explicitPage.id.length + 1) : path;
    const candidates = nodes.filter(n => !n.repeaterTemplateOwner && (path.includes('/')
      ? (n.scopedId === full || n.id === suffix || n.scopedId.endsWith('/' + suffix))
      : (n.id === path || n.name === path)));
    return finish(candidates.map(n => ({ node: { ...n, text: n.rawText ?? n.text }, scopedId: n.scopedId,
      scopePrefix: n.scopedId.slice(0, -n.id.length - 1), pageId: pg.id, active: true })));
  }

  _runEntryEvent(entry, spec, executed, extra = null) {
    if (!spec) return;
    const previousScope = this.interactionScope;
    this.interactionScope = entry.scopePrefix;
    const rowContext = entry.rowData ? { ...entry.rowData, ...extra } : extra;
    try {
      executePrototypeInteraction(this, spec, executed, { declaredVariables: this.docSnapshot.variables, rowContext });
    } finally { this.interactionScope = previousScope; }
  }

  findNodeInPage(pageId, targetId) {
    return this.findNodeEntry(pageId, targetId)?.node || null;
  }

  _missingTargetHint(targetId, pageId = this.currentPageId) {
    const pg = (this.docSnapshot.pages || []).find(p => p.id === pageId);
    const allIds = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (n.id) allIds.push(n.id);
      for (const ch of n.children || []) walk(ch);
      for (const st of n.states || []) if (st?.root) walk(st.root);
    };
    if (pg?.root) walk(pg.root);
    const needle = String(targetId || '').toLowerCase();
    const parts = needle.split(/[-_/:\s]+/).filter(Boolean);
    const suggestions = allIds
      .filter(id => id !== targetId)
      .map(id => {
        const lower = id.toLowerCase();
        let score = 0;
        if (lower.includes(needle) || needle.includes(lower)) score += 3;
        if (lower.startsWith(needle.slice(0, 3)) || needle.startsWith(lower.slice(0, 3))) score += 1;
        for (const part of parts) if (part.length >= 2 && lower.includes(part)) score += 2;
        return { id, score };
      })
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map(item => item.id);
    return `当前页面 "${pageId}" 中不存在节点 "${targetId}"${suggestions.length ? `；相近 ID：${suggestions.join(', ')}` : '；请用 studio_inspect(view:"nodes") 确认节点 ID'}`;
  }

  targetKey(targetId, pageId = this.currentPageId) {
    const entry = this.findNodeEntry(pageId, targetId);
    if (!entry) throw Object.assign(new Error(`页面 ${pageId} 中未找到目标 ${targetId}`), { code: 'E_RUNTIME_NODE_NOT_FOUND', pageId, targetId });
    return entry.scopedId;
  }

  getWidgetText(widgetId, { pageId = this.currentPageId, scopePrefix = this.interactionScope } = {}) {
    const entry = this.findNodeEntry(pageId, widgetId, { scopePrefix });
    if (!entry) return '';
    const scoped = entry.scopedId;
    if (scoped in this.inputs) return String(this.inputs[scoped] ?? '');
    if (scoped in this.selectedOptions) {
      const sel = this.selectedOptions[scoped];
      return Array.isArray(sel) ? sel.join(', ') : String(sel ?? '');
    }
    if (scoped in this.textOverrides) return String(this.textOverrides[scoped] ?? '');
    const node = entry.node;
    if (node.type === 'combobox' || node.type === 'listbox') {
      const value = initialOptionValue(node);
      return Array.isArray(value) ? value.join(', ') : String(value);
    }
    const raw = node.type === 'input'
      ? (isDynamicValueExpr(node.rawText) ? node.rawText : (node.value !== undefined && node.value !== '' ? node.value : (node.rawText ?? node.text ?? '')))
      : (node.text ?? node.value ?? '');
    let out = isDynamicValueExpr(raw)
      ? String(this.evaluateExpression(raw, entry.rowData ?? null, { pageId: entry.pageId, scopePrefix: entry.scopePrefix }) ?? '')
      : String(raw);
    if (node.type === 'input' && Number.isInteger(node.maxLength) && node.maxLength >= 0) {
      out = out.slice(0, node.maxLength);
    }
    return out;
  }

  getWidgetState(widgetId, prop, { pageId = this.currentPageId, scopePrefix = this.interactionScope } = {}) {
    const entry = this.findNodeEntry(pageId, widgetId, { scopePrefix });
    if (!entry) return false;
    const scoped = entry.scopedId;
    if (prop === 'state') {
      return this.panelStates[scoped] || entry.node.activeState || entry.node.activeStateId || entry.node.states?.[0]?.id || '';
    }
    if (prop === 'checked') {
      return scoped in this.checked ? Boolean(this.checked[scoped]) : Boolean(entry.node.checked ?? entry.node.selected);
    }
    if (prop === 'selected') {
      if (entry.node.type === 'checkbox' || entry.node.type === 'radio') {
        return scoped in this.checked ? Boolean(this.checked[scoped]) : Boolean(entry.node.checked ?? entry.node.selected);
      }
      if (entry.node.type === 'combobox' || entry.node.type === 'listbox') {
        if (scoped in this.selectedOptions) return this.selectedOptions[scoped];
        return initialOptionValue(entry.node);
      }
      return scoped in this.selectedNodes ? Boolean(this.selectedNodes[scoped]) : Boolean(entry.node.selected);
    }
    return false;
  }

  getWidgetRect(widgetId, { pageId = this.currentPageId, scopePrefix = this.interactionScope } = {}) {
    const entry = this.findNodeEntry(pageId, widgetId, { scopePrefix });
    if (!entry) return null;
    const scoped = entry.scopedId;
    const baseNode = this._resolveRuntimePage(entry.pageId, { evaluateText: false, move: false })?.nodes
      .find(n => n.scopedId === scoped);
    const baseX = baseNode ? Number(baseNode.x ?? 0) : Number(entry.node.x ?? 0);
    const baseY = baseNode ? Number(baseNode.y ?? 0) : Number(entry.node.y ?? 0);
    const w = baseNode ? Number(baseNode.w ?? 0) : Number(entry.node.w ?? 0);
    const h = baseNode ? Number(baseNode.h ?? 0) : Number(entry.node.h ?? 0);
    const pos = this.widgetPositions?.[scoped];
    const x = pos ? Number(pos.x) : baseX;
    const y = pos ? Number(pos.y) : baseY;
    return { x, y, left: x, top: y, right: x + w, bottom: y + h, width: w, height: h, scopedId: scoped, pageId: entry.pageId };
  }

  isNodeVisible(nodeId, pageId = this.currentPageId) {
    const entry = this.findNodeEntry(pageId, nodeId);
    if (!entry) return false;
    return Boolean(this._resolveRuntimePage(entry.pageId, { evaluateText:false })?.nodes
      .some(n => n.scopedId === entry.scopedId && n.visible && !n.repeaterTemplateOwner));
  }

  _findHiddenAncestor(targetScopedId, pageId = this.currentPageId) {
    const pg = (this.docSnapshot.pages || []).find(p => p.id === pageId);
    if (!pg?.root) return null;
    let foundAncestors = null;
    const walk = (node, prefix, ancestors) => {
      if (!node || typeof node !== 'object' || foundAncestors) return;
      const scopedId = `${prefix}/${node.id}`;
      if (scopedId === targetScopedId) {
        foundAncestors = ancestors;
        return;
      }
      const nextAnc = [...ancestors, { id: node.id, scopedId, node }];
      for (const ch of node.children || []) walk(ch, prefix, nextAnc);
      for (const st of node.states || []) {
        if (st?.root) walk(st.root, `${scopedId}/${st.id}`, nextAnc);
      }
    };
    walk(pg.root, pg.id, []);
    if (!foundAncestors) return null;
    for (const anc of foundAncestors) {
      const ownVis = anc.node.visible !== false && anc.node.hidden !== true;
      const curVis = anc.scopedId in this.visibility ? this.visibility[anc.scopedId] : ownVis;
      if (!curVis) return { id: anc.id, scopedId: anc.scopedId };
    }
    return null;
  }

  evaluateExpression(expr, itemRow = null, context = itemRow ?? {}) {
    const ctx = context && typeof context === 'object' ? context : {};
    return evaluatePrototypeExpression(expr, {
      variables: this.variables,
      getWidgetText: target => this.getWidgetText(target, ctx),
      getWidgetState: (target, prop) => this.getWidgetState(target, prop, ctx),
      getWidgetRect: target => this.getWidgetRect(target, ctx),
      resolveDatasetPath: (name, prop) => this.resolveDatasetPath(name, prop),
      itemRow,
      callerRow: Object.hasOwn(ctx,'callerRow')?ctx.callerRow:itemRow,
      strict: Boolean(ctx.strict),
    });
  }

  getDatasetPageSize(dsName) {
    return this.datasetPageSizes?.[dsName] || null;
  }

  getDatasetTotalPages(dsName) {
    const rows = this.getVisibleDatasetRows(dsName);
    const pageSize = this.getDatasetPageSize(dsName);
    if (!pageSize || pageSize <= 0) return 1;
    return Math.max(1, Math.ceil(rows.length / pageSize));
  }

  getDatasetPage(dsName) {
    const totalPages = this.getDatasetTotalPages(dsName);
    const raw = Number(this.datasetPages?.[dsName] || 1);
    return Math.min(Math.max(1, Number.isFinite(raw) ? Math.floor(raw) : 1), totalPages);
  }

  getPagedDatasetRows(dsName) {
    const rows = this.getVisibleDatasetRows(dsName);
    const pageSize = this.getDatasetPageSize(dsName);
    if (!pageSize || pageSize <= 0) return rows;
    const page = this.getDatasetPage(dsName);
    const start = (page - 1) * pageSize;
    return rows.slice(start, start + pageSize);
  }

  resolveDatasetPath(dsName, propPath) {
    const visible = this.getVisibleDatasetRows(dsName);
    const paged = this.getPagedDatasetRows(dsName);
    const page = this.getDatasetPage(dsName);
    const totalPages = this.getDatasetTotalPages(dsName);
    if (propPath === 'count') return visible.length;
    if (propPath === 'total') return (this.datasets[dsName] || []).length;
    if (propPath === 'page') return page;
    if (propPath === 'totalPages') return totalPages;
    if (propPath === 'pageStatus') return visible.length === 0 ? '第 0 / 0 页' : `第 ${page} / ${totalPages} 页`;
    if (propPath === 'countStatus') return `共 ${visible.length} 条记录`;
    if (propPath.startsWith('pageFirst.')) {
      const field = propPath.slice('pageFirst.'.length);
      return paged[0]?.[field] ?? '-';
    }
    if (propPath.startsWith('first.')) {
      const field = propPath.slice('first.'.length);
      return visible[0]?.[field] ?? '-';
    }
    if (propPath.startsWith('selected.')) {
      const field = propPath.slice('selected.'.length);
      const sel = visible.find(r => r._selected) || (this.datasets[dsName] || []).find(r => (this.selectedRows[dsName] || new Set()).has(r._rowId) || (r.id !== undefined && (this.selectedRows[dsName] || new Set()).has(r.id))) || paged[0] || visible[0];
      return sel?.[field] ?? '';
    }
    return '';
  }

  _refreshRp1Bindings() { refreshRp1Bindings(this, this.docSnapshot); }

  _refreshDatasetBoundText() {
    this._refreshRp1Bindings();
    for (const [scopedId, info] of Object.entries(this.textFormulas || {})) {
      this.textOverrides[scopedId] = String(this.evaluateExpression(info.expr, info));
    }
  }

  getVisibleDatasetRows(dsName) {
    const baseRows = this.datasets[dsName] || [];
    const filterSpec = this.datasetFilters[dsName];
    const sortSpec = this.datasetSorts[dsName];
    const selectedSet = this.selectedRows[dsName] || new Set();

    let rows = baseRows.map((r, index) => {
      const identity = this._rowIdentity(dsName, r, index);
      return { ...r, _rowId: identity.id, _rowInstanceVersion: identity.incarnation,
        _selected: selectedSet.has(identity.id) || selectedSet.has(String(identity.id)) || (r.id !== undefined && selectedSet.has(r.id)) };
    });

    if (filterSpec) {
      if (typeof filterSpec === 'object' && Object.hasOwn(filterSpec, 'where')) {
        rows = rows.filter(row => Boolean(this.evaluateExpression(filterSpec.where,row,filterSpec.expressionContext)));
      } else if (typeof filterSpec === 'function') {
        rows = rows.filter(filterSpec);
      } else if (typeof filterSpec === 'string' && filterSpec.trim() !== '') {
        const q = filterSpec.trim().toLowerCase();
        rows = rows.filter(r =>
          Object.entries(r).some(([k, v]) => !k.startsWith('_') && String(v).toLowerCase().includes(q))
        );
      } else if (typeof filterSpec === 'object') {
        const { field, value, operator = 'includes' } = filterSpec;
        if (field && value !== undefined && String(value) !== '' && String(value) !== 'all') {
          const target = String(value).toLowerCase();
          rows = rows.filter(r => {
            const cell = String(r[field] ?? '').toLowerCase();
            if (operator === 'eq' || operator === '==') return cell === target;
            return cell.includes(target);
          });
        }
      }
    }

    if (sortSpec && sortSpec.field) {
      const { field, order = 'asc' } = sortSpec;
      const dir = String(order).toLowerCase() === 'desc' ? -1 : 1;
      rows.sort((a, b) => {
        const va = a[field];
        const vb = b[field];
        const na = Number(va);
        const nb = Number(vb);
        if (!Number.isNaN(na) && !Number.isNaN(nb) && va !== '' && vb !== '') {
          return (na - nb) * dir;
        }
        return String(va ?? '').localeCompare(String(vb ?? ''), 'zh-CN') * dir;
      });
    }

    return rows;
  }

  _walkPageEntries(pageId, fn, rowScope = null) {
    if (rowScope) {
      const pg = this.docSnapshot.pages.find(p => p.id === pageId);
      for (const entry of pg ? this._pageEntries(pg,{ repeat:true }) : []) {
        if (entry.rowInstanceScope === rowScope) fn(entry.node, entry.scopedId);
      }
      return;
    }
    const pg = (this.docSnapshot.pages || []).find(p => p.id === pageId);
    if (!pg?.root) return;
    const walk = (node, prefix) => {
      if (!node || typeof node !== 'object') return;
      const scopedId = `${prefix}/${node.id}`;
      fn(node, scopedId);
      for (const ch of node.children || []) walk(ch, prefix);
      for (const st of node.states || []) if (st?.root) walk(st.root, `${scopedId}/${st.id}`);
    };
    walk(pg.root, pg.id);
  }

  notifyRowFormChange(targetId,before,next,executed=null) {
    const entry=this.findNodeEntry(this.currentPageId,targetId);
    if(!entry?.rowInstanceScope)return;
    const event=changeEvent(entry.node);
    if(event)dispatchRowFormChange(this,entry.scopedId,before,next,()=>this._runEntryEvent(entry,event,executed??[]));
  }

  setChecked(targetId, val, executed = null) {
    const entry = this.findNodeEntry(this.currentPageId, targetId);
    if (!entry) throw Object.assign(new Error(`页面 ${this.currentPageId} 中未找到目标 ${targetId}`), { code: 'E_RUNTIME_NODE_NOT_FOUND', pageId: this.currentPageId, targetId });
    const scoped = entry.scopedId;
    const cur = scoped in this.checked ? Boolean(this.checked[scoped]) : Boolean(entry.node.checked ?? entry.node.selected);
    const next = val === 'toggle' ? !cur : Boolean(val);
    if(entry.rowInstanceScope&&(entry.node.disabled||['disabled','loading'].includes(entry.node.state)))return cur;
    if (entry.node.type === 'radio' && next) {
      const grp = entry.node.group || entry.node.selectionGroup;
      if (grp) {
        this._walkPageEntries(entry.pageId, (cand, candScoped) => {
          if (cand.type === 'radio' && (cand.group || cand.selectionGroup) === grp && candScoped !== scoped) {
            if(entry.rowInstanceScope)this.setChecked(candScoped,false,executed);
            else this.checked[candScoped] = false;
          }
        }, entry.rowInstanceScope);
      }
    }
    this.checked[scoped] = next;
    this._refreshDatasetBoundText();
    if (executed) executed.push({ action: 'set-check', target: scoped, checked: next });
    this.notifyRowFormChange(scoped,cur,next,executed);
    return next;
  }

  setSelected(targetId, val, executed = null) {
    const entry = this.findNodeEntry(this.currentPageId, targetId);
    if (!entry) throw Object.assign(new Error(`页面 ${this.currentPageId} 中未找到目标 ${targetId}`), { code: 'E_RUNTIME_NODE_NOT_FOUND', pageId: this.currentPageId, targetId });
    const scoped = entry.scopedId;
    const cur = scoped in this.selectedNodes ? Boolean(this.selectedNodes[scoped]) : Boolean(entry.node.selected);
    const next = val === 'toggle' ? !cur : Boolean(val);
    if (next && entry.node.selectionGroup) {
      const grp = entry.node.selectionGroup;
      this._walkPageEntries(entry.pageId, (cand, candScoped) => {
        if (cand.selectionGroup === grp && candScoped !== scoped) {
          this.selectedNodes[candScoped] = false;
        }
      }, entry.rowInstanceScope);
    }
    this.selectedNodes[scoped] = next;
    if (executed) executed.push({ action: 'set-selected', target: scoped, selected: next });
    return next;
  }

  setOption(targetId, val, executed = null, {replace=false}={}) {
    const entry = this.findNodeEntry(this.currentPageId, targetId);
    if (!entry) throw Object.assign(new Error(`页面 ${this.currentPageId} 中未找到目标 ${targetId}`), { code: 'E_RUNTIME_NODE_NOT_FOUND', pageId: this.currentPageId, targetId });
    const scoped = entry.scopedId;
    const opts = Array.isArray(entry.node.options) ? entry.node.options : [];
    const prior=this.selectedOptions[scoped]??initialOptionValue(entry.node);
    if(replace&&entry.rowInstanceScope&&entry.node.type==='listbox'&&entry.node.multiple&&!Array.isArray(val)) val=[val];
    if (entry.node.type === 'listbox' && entry.node.multiple) {
      if (Array.isArray(val)) {
        this.selectedOptions[scoped] = val.map(v => typeof v === 'number' && opts[v] !== undefined ? opts[v] : String(v));
      } else {
        const curList = [...(this.selectedOptions[scoped] ?? initialOptionValue(entry.node))];
        const strVal = typeof val === 'number' && opts[val] !== undefined ? opts[val] : String(val ?? '');
        const pos = curList.indexOf(strVal);
        if (pos >= 0) curList.splice(pos, 1);
        else curList.push(strVal);
        this.selectedOptions[scoped] = curList;
      }
    } else {
      const nextOpt = typeof val === 'number' && opts[val] !== undefined ? opts[val] : String(val ?? '');
      this.selectedOptions[scoped] = nextOpt;
    }
    this._refreshDatasetBoundText();
    const next=this.selectedOptions[scoped];
    if (executed) executed.push({ action: 'set-option', target: scoped, value: next });
    this.notifyRowFormChange(scoped,prior,next,executed);
    return next;
  }

  setInput(targetId, value) {
    const entry = this.findNodeEntry(this.currentPageId, targetId);
    if (!entry) throw Object.assign(new Error(`页面 ${this.currentPageId} 中未找到目标 ${targetId}`), { code: 'E_RUNTIME_NODE_NOT_FOUND', pageId: this.currentPageId, targetId });
    const scoped = entry.scopedId;
    if (entry.node.disabled || entry.node.readOnly || ['disabled','loading'].includes(entry.node.state)) {
      if(entry.rowInstanceScope) return this.getState();
    }
    if (entry.node.type === 'combobox' || entry.node.type === 'listbox') {
      const executed = [];
      const selected = this.setOption(scoped, value, executed);
      this.trace.push({
        step: this.trace.length + 1,
        type: 'select-option',
        pageId: this.currentPageId,
        targetId: scoped,
        value: selected,
        executed,
      });
      return this.getState();
    }
    const rawStr = String(value);
    const nextVal = Number.isInteger(entry.node.maxLength) && entry.node.maxLength >= 0
      ? rawStr.slice(0, entry.node.maxLength)
      : rawStr;
    this.inputs[scoped] = nextVal;
    const node = entry.node;
    const changeSpec = changeEvent(node);
    const executed = [];
    const isDisabled = Boolean(node.disabled) || ['disabled', 'loading'].includes(node.state);
    if (!isDisabled) this._runEntryEvent(entry, changeSpec, executed);
    this.trace.push({
      step: this.trace.length + 1,
      type: 'input',
      pageId: this.currentPageId,
      targetId: scoped,
      value: nextVal,
      executed,
    });
    return this.getState();
  }

  navigate(pageId) {
    const targetPage = (this.docSnapshot.pages || []).find(p => p.id === pageId || p.name === pageId);
    if (!targetPage) {
      throw Object.assign(new Error(`未知页面: "${pageId}"`), { code: 'E_RUNTIME_PAGE_NOT_FOUND' });
    }
    this.currentPageId = targetPage.id;
    this.panelTimers = {};
    this._refreshRp1Bindings();
    this._triggerPageLoadEvents(this.currentPageId);
    this.trace.push({
      step: this.trace.length + 1,
      type: 'navigate',
      pageId: this.currentPageId,
    });
    return this.getState();
  }

  click(targetId) {
    const entry = this.findNodeEntry(this.currentPageId, targetId);
    const node = entry?.node;
    if (!node) {
      // 跨页目标：明确指出目标所在页与会话起始页（startPageId），避免被误读为节点不存在。
      const otherPageIds = (this.docSnapshot.pages || [])
        .filter(page => page.id !== this.currentPageId)
        .filter(page => { try { return this.findNodeEntry(page.id, targetId)?.node; } catch { return false; } })
        .map(page => page.id);
      if (otherPageIds.length) {
        throw Object.assign(
          new Error(`交互目标 "${targetId}" 不在当前页 "${this.currentPageId}"，它位于页面 ${otherPageIds.map(id => `"${id}"`).join(', ')}；会话从起始页 "${this.currentPageId}" 开始，请先 navigate 到该页，或在 startPageId 中指定它`),
          { code: 'E_RUNTIME_NODE_NOT_FOUND', pageId: this.currentPageId, targetId, availableOnPages: otherPageIds, suggestion: `navigate("${otherPageIds[0]}") 或将 startPageId 设为 "${otherPageIds[0]}" 后重跑` }
        );
      }
      throw Object.assign(
        new Error(`当前页面 "${this.currentPageId}" 中未找到交互目标 "${targetId}"`),
        { code: 'E_RUNTIME_NODE_NOT_FOUND', pageId: this.currentPageId, targetId }
      );
    }

    if (!this.isNodeVisible(targetId)) throw Object.assign(new Error(`交互目标 ${targetId} 当前不可见`), { code: 'E_RUNTIME_NODE_HIDDEN', targetId, suggestion: '目标在当前运行态不可见；若运行态已被弄脏，请重置会话恢复初始状态（重新进入预览或 POST /api/runtime/reset）' });

    const clickSpec = node.on?.click || node.onClick || node.interactions?.click;
    const executed = [];
    const isDisabled = Boolean(node.disabled) || ['disabled', 'loading'].includes(node.state);
    if (!isDisabled) {
      if (node.type === 'checkbox' || node.type === 'radio') {
        this.setChecked(entry.scopedId, node.type === 'checkbox' ? 'toggle' : true, executed);
      }
    }
    if (!isDisabled) this._runEntryEvent(entry, clickSpec, executed);

    this.trace.push({
      step: this.trace.length + 1,
      type: 'click',
      pageId: this.currentPageId,
      targetId: entry.scopedId,
      executed,
      variables: structuredClone(this.variables),
    });

    return this.getState();
  }

  moveWidget(targetId, action = {}, executed = null, { evaluate = v => this.evaluateExpression(v), rowContext = null } = {}) {
    const rect = this.getWidgetRect(targetId);
    if (!rect) throw Object.assign(new Error(`页面 ${this.currentPageId} 中未找到移动目标 ${targetId}`), { code: 'E_RUNTIME_NODE_NOT_FOUND', pageId: this.currentPageId, targetId });
    const scoped = rect.scopedId;
    if (!(scoped in this.dragStartPositions)) {
      this.dragStartPositions[scoped] = { x: rect.x, y: rect.y };
    }
    const mode = action.mode || (action.x !== undefined || action.y !== undefined ? 'location' : 'delta');
    let nextX = rect.x;
    let nextY = rect.y;
    if (mode === 'locationBeforeDrag') {
      const origin = this.dragStartPositions[scoped];
      if (origin) {
        nextX = origin.x;
        nextY = origin.y;
      }
    } else if (mode === 'location') {
      if (action.x !== undefined) nextX = Number(evaluate(action.x)) || 0;
      if (action.y !== undefined) nextY = Number(evaluate(action.y)) || 0;
    } else {
      const dx = mode === 'drag-y' ? 0 : Number(evaluate(action.x ?? rowContext?.dragDx ?? 0)) || 0;
      const dy = mode === 'drag-x' ? 0 : Number(evaluate(action.y ?? rowContext?.dragDy ?? 0)) || 0;
      nextX = rect.x + dx;
      nextY = rect.y + dy;
    }
    const clampWithSide = (side, op, lim) => {
      if (!Number.isFinite(lim)) return;
      if (side === 'left' && (op === '>=' || op === '>')) nextX = Math.max(nextX, lim);
      else if (side === 'right' && (op === '<=' || op === '<')) nextX = Math.min(nextX, lim - rect.width);
      else if (side === 'top' && (op === '>=' || op === '>')) nextY = Math.max(nextY, lim);
      else if (side === 'bottom' && (op === '<=' || op === '<')) nextY = Math.min(nextY, lim - rect.height);
    };
    const bounds = action.bounds;
    if (Array.isArray(bounds)) {
      for (const cl of bounds) {
        if (!cl || !cl.side) continue;
        clampWithSide(cl.side, cl.op || ({ left: '>=', right: '<=', top: '>=', bottom: '<=' }[cl.side]), Number(evaluate(cl.value)));
      }
    } else if (bounds && typeof bounds === 'object') {
      if (bounds.within) {
        const wRect = this.getWidgetRect(bounds.within);
        if (wRect) {
          if (mode !== 'drag-y') {
            nextX = Math.max(wRect.left, Math.min(wRect.right - rect.width, nextX));
          }
          if (mode !== 'drag-x') {
            nextY = Math.max(wRect.top, Math.min(wRect.bottom - rect.height, nextY));
          }
        }
      }
      const defOps = { left: '>=', right: '<=', top: '>=', bottom: '<=' };
      for (const side of ['left', 'right', 'top', 'bottom']) {
        if (bounds[side] === undefined) continue;
        const spec = bounds[side];
        if (spec && typeof spec === 'object' && 'value' in spec) {
          clampWithSide(side, spec.op || defOps[side], Number(evaluate(spec.value)));
        } else {
          clampWithSide(side, defOps[side], Number(evaluate(spec)));
        }
      }
    }
    this.widgetPositions[scoped] = { x: nextX, y: nextY };
    if (executed) executed.push({ action: 'move', target: scoped, mode, x: nextX, y: nextY });
    return { x: nextX, y: nextY };
  }

  drag(targetId, { dx = 0, dy = 0 } = {}) {
    const entry = this.findNodeEntry(this.currentPageId, targetId);
    const node = entry?.node;
    if (!node) {
      throw Object.assign(new Error(`当前页面 "${this.currentPageId}" 中未找到拖动目标 "${targetId}"`), { code: 'E_RUNTIME_NODE_NOT_FOUND', pageId: this.currentPageId, targetId });
    }
    if (!this.isNodeVisible(targetId)) {
      throw Object.assign(new Error(`拖动目标 ${targetId} 当前不可见`), { code: 'E_RUNTIME_NODE_HIDDEN', targetId });
    }
    const startRect = this.getWidgetRect(entry.scopedId);
    if (startRect) this.dragStartPositions[entry.scopedId] = { x: startRect.x, y: startRect.y };
    const executed = [];
    const isDisabled = Boolean(node.disabled) || ['disabled', 'loading'].includes(node.state);
    if (!isDisabled) {
      for (const [event, context] of [['dragStart', null], ['drag', { dragDx: dx, dragDy: dy }], ['dragDrop', null]]) {
        this._runEntryEvent(entry, node.on?.[event] || node.interactions?.[event], executed, context);
      }
    }
    this.trace.push({
      step: this.trace.length + 1,
      type: 'drag',
      pageId: this.currentPageId,
      targetId: entry.scopedId,
      dx,
      dy,
      executed,
      variables: structuredClone(this.variables),
    });
    return this.getState();
  }

  swipe(targetId, { direction = 'left' } = {}) {
    const entry = this.findNodeEntry(this.currentPageId, targetId);
    const node = entry?.node;
    if (!node) {
      throw Object.assign(new Error(`当前页面 "${this.currentPageId}" 中未找到滑动目标 "${targetId}"`), { code: 'E_RUNTIME_NODE_NOT_FOUND', pageId: this.currentPageId, targetId });
    }
    if (!this.isNodeVisible(targetId)) {
      throw Object.assign(new Error(`滑动目标 ${targetId} 当前不可见`), { code: 'E_RUNTIME_NODE_HIDDEN', targetId });
    }
    const dir = String(direction || 'left').toLowerCase();
    const evMap = { left: 'swipeLeft', right: 'swipeRight', up: 'swipeUp', down: 'swipeDown' };
    const evKey = evMap[dir] || 'swipeLeft';
    const executed = [];
    const isDisabled = Boolean(node.disabled) || ['disabled', 'loading'].includes(node.state);
    const spec = node.on?.[evKey] || node.interactions?.[evKey] || node.on?.[evKey.toLowerCase()];
    if (!isDisabled) this._runEntryEvent(entry, spec, executed);
    this.trace.push({
      step: this.trace.length + 1,
      type: 'swipe',
      pageId: this.currentPageId,
      targetId: entry.scopedId,
      direction: dir,
      executed,
      variables: structuredClone(this.variables),
    });
    return this.getState();
  }

  advanceTime(ms = 0) {
    const delta = Math.max(0, Number(ms) || 0);
    const executed = [];
    for (const [panelId, timer] of Object.entries(this.panelTimers || {})) {
      if (!timer?.active || !(timer.intervalMs > 0)) continue;
      timer.elapsedMs += delta;
      const ticks = Math.floor(timer.elapsedMs / timer.intervalMs);
      if (ticks <= 0) continue;
      timer.elapsedMs %= timer.intervalMs;
      const entry = this.findNodeEntry(this.currentPageId, panelId);
      const node = entry?.node;
      const states = node?.states || [];
      if (!states.length) continue;
      for (let t = 0; t < ticks; t++) {
        const cur = this.panelStates[panelId] || node.activeState || states[0].id;
        const idx = Math.max(0, states.findIndex(s => s.id === cur));
        const nextIdx = timer.direction === 'previous'
          ? (idx - 1 < 0 ? (timer.loop ? states.length - 1 : 0) : idx - 1)
          : (idx + 1 >= states.length ? (timer.loop ? 0 : idx) : idx + 1);
        const nextState = states[nextIdx].id;
        this.panelStates[panelId] = nextState;
        executed.push({ action: 'set-panel-state', panel: panelId, state: nextState, viaTimer: true });
        const sc = node.on?.panelStateChange || node.on?.stateChange || node.interactions?.panelStateChange;
        if (sc && nextState !== cur && !this._inPanelStateChange) {
          this._inPanelStateChange = true;
          try { this._runEntryEvent(entry, sc, executed); }
          finally { this._inPanelStateChange = false; }
        }
      }
    }
    this.trace.push({
      step: this.trace.length + 1,
      type: 'advanceTime',
      pageId: this.currentPageId,
      ms: delta,
      executed,
      variables: structuredClone(this.variables),
    });
    return this.getState();
  }

  _executeDatasetAction(act, executed, rowContext = null) {
    const dsName = act.dataset || act.repeater || Object.keys(this.datasets)[0];
    if (!dsName || !this.datasets[dsName]) return;
    const op = (act.op || act.type || '').replace(/^(dataset-|repeater-)/, '');
    const selected = this.selectedRows[dsName] || new Set();

    if (op === 'select' || op === 'toggle-select') {
      let rowId = act.rowId;
      if (rowId === 'first' || rowId === 'pageFirst') {
        const firstRow = (rowId === 'pageFirst' ? this.getPagedDatasetRows(dsName) : this.getPagedDatasetRows(dsName))[0] || this.getVisibleDatasetRows(dsName)[0];
        rowId = firstRow?._rowId ?? firstRow?.id ?? null;
      } else if (typeof rowId === 'string' && rowId.startsWith('=')) {
        rowId = this.evaluateExpression(rowId, rowContext);
      }
      if (act.clearOthers !== false) selected.clear();
      if (op === 'toggle-select' && selected.has(rowId)) selected.delete(rowId);
      else if (rowId !== undefined && rowId !== null && rowId !== '') selected.add(rowId);
      this._refreshDatasetBoundText();
      executed.push({ action: 'dataset-select', dataset: dsName, selectedRowIds: [...selected] });
      return;
    }

    if (op === 'page') {
      const rawTarget = act.page ?? act.value ?? act.query;
      const totalPages = this.getDatasetTotalPages(dsName);
      const curPage = this.getDatasetPage(dsName);
      let nextPage = curPage;
      if (rawTarget === 'next') nextPage = Math.min(totalPages, curPage + 1);
      else if (rawTarget === 'prev' || rawTarget === 'previous') nextPage = Math.max(1, curPage - 1);
      else if (rawTarget === 'first') nextPage = 1;
      else if (rawTarget === 'last') nextPage = totalPages;
      else {
        const evaluated = Number(this.evaluateExpression(rawTarget, rowContext));
        if (Number.isFinite(evaluated)) nextPage = Math.min(totalPages, Math.max(1, Math.floor(evaluated)));
      }
      this.datasetPages[dsName] = nextPage;
      this._refreshDatasetBoundText();
      executed.push({ action: 'dataset-page', dataset: dsName, page: nextPage, totalPages });
      return;
    }

    if (op === 'add') {
      const rawRow = act.row || {};
      const resolvedRow = Object.fromEntries(Object.entries(rawRow).map(([k,v]) => [k,this.evaluateExpression(v,rowContext)]));
      resolvedRow._rowId ??= resolvedRow[this._datasetIdentityFields.get(dsName) ?? 'id'] ?? resolvedRow.id
        ?? `row_${Date.now()}_${this.datasets[dsName].length + 1}`;
      // Guard against empty required fields if guardEmpty is enabled
      if (act.requireNonEmpty) {
        const fields = Array.isArray(act.requireNonEmpty) ? act.requireNonEmpty : [act.requireNonEmpty];
        const hasEmpty = fields.some(f => !String(resolvedRow[f] ?? '').trim());
        if (hasEmpty) {
          if (act.onEmptyShow) {
            this.visibility[this.targetKey(act.onEmptyShow)] = true;
          }
          executed.push({ action: 'dataset-add-blocked', dataset: dsName, reason: 'empty_required_field' });
          return;
        }
      }
      this.datasets[dsName].push(resolvedRow);
      executed.push({ action: 'dataset-add', dataset: dsName, row: resolvedRow });
      return;
    }

    if (op === 'update') {
      const targetIds = act.rowId ? new Set([act.rowId]) : selected;
      if (targetIds.size === 0) {
        if (act.onEmptySelectionShow) {
          this.visibility[this.targetKey(act.onEmptySelectionShow)] = true;
        }
        executed.push({ action: 'dataset-update-guarded', dataset: dsName, reason: 'empty_selection' });
        return;
      }
      const patch = act.patch || act.row || {};
      let updatedCount = 0;
      for (const r of this.datasets[dsName]) {
        if (targetIds.has(r._rowId) || targetIds.has(r.id)) {
          for (const [k, v] of Object.entries(patch)) {
            if (k !== '_rowId' && k !== '_rowInstanceVersion') r[k] = this.evaluateExpression(v, rowContext);
          }
          updatedCount++;
        }
      }
      executed.push({ action: 'dataset-update', dataset: dsName, updatedCount });
      return;
    }

    if (op === 'delete') {
      const targetIds = act.rowId ? new Set([act.rowId]) : selected;
      if (targetIds.size === 0) {
        if (act.onEmptySelectionShow) {
          this.visibility[this.targetKey(act.onEmptySelectionShow)] = true;
        }
        executed.push({ action: 'dataset-delete-guarded', dataset: dsName, reason: 'empty_selection' });
        return;
      }
      const before = this.datasets[dsName].length;
      this.datasets[dsName] = this.datasets[dsName].filter(r => !targetIds.has(r._rowId) && !targetIds.has(r.id));
      for (const id of targetIds) selected.delete(id);
      executed.push({ action: 'dataset-delete', dataset: dsName, deletedCount: before - this.datasets[dsName].length });
      return;
    }

    if (op === 'filter') {
      const query = act.query !== undefined ? this.evaluateExpression(act.query, rowContext) : null;
      this.datasetFilters[dsName] = act.field
        ? { field: act.field, value: query, operator: act.operator || 'includes' }
        : query;
      this.datasetPages[dsName] = 1;
      if (act.onEmptyShow) {
        const isEmpty = this.getVisibleDatasetRows(dsName).length === 0;
        this.visibility[this.targetKey(act.onEmptyShow)] = isEmpty;
      }
      this._refreshDatasetBoundText();
      executed.push({ action: 'dataset-filter', dataset: dsName, filter: this.datasetFilters[dsName] });
      return;
    }

    if (op === 'sort') {
      this.datasetSorts[dsName] = act.field ? { field: act.field, order: act.order || 'asc' } : null;
      this.datasetPages[dsName] = 1;
      this._refreshDatasetBoundText();
      executed.push({ action: 'dataset-sort', dataset: dsName, sort: this.datasetSorts[dsName] });
    }
  }

  runScenario(steps = []) {
    const expectKeys = new Set(Object.keys(SCENARIO_STEP_SCHEMA.properties.expect.properties));
    let assertionCount = 0;
    const invalid = (index, message) => ({ ok: false, code: 'E_SCENARIO_STEP', failedStepIndex: index + 1, message,
      example: { action: 'click', target: 'reveal', expect: { visible: { answer: true } } }, totalSteps: Array.isArray(steps) ? steps.length : 0, passedSteps: 0, stepResults: [], finalState: this.getState() });
    if (!Array.isArray(steps) || !steps.length) return invalid(-1, 'steps 必须是非空数组，且至少有一条明确断言');
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (!step || typeof step !== 'object' || Array.isArray(step)) return invalid(i, '步骤必须是对象');
      const allowed = new Set(Object.keys(SCENARIO_STEP_SCHEMA.properties));
      const unknown = Object.keys(step).find(k => !allowed.has(k));
      if (unknown) return invalid(i, `未知步骤字段 ${unknown}；动作使用 action，断言使用 expect`);
      if (step.action !== undefined && !['navigate', 'input', 'click', 'drag', 'swipe', 'advanceTime', 'dataset', 'expect', 'assert'].includes(step.action)) return invalid(i, `未知 action: ${step.action}`);
      if ((step.action === 'expect' || step.action === 'assert') && !step.expect) return invalid(i, 'expect/assert 动作需要 expect 断言');
      if (step.action === 'dataset' && !['select', 'toggle-select', 'add', 'update', 'delete', 'filter', 'sort', 'page'].includes(step.op)) return invalid(i, 'dataset 动作需要受支持的 op');
      if (step.action && ['click', 'input', 'drag', 'swipe'].includes(step.action) && !(step.target || step.id || step.fill || step.click)) return invalid(i, '动作缺少 target');
      if (step.expect !== undefined) {
        if (!step.expect || typeof step.expect !== 'object' || Array.isArray(step.expect) || !Object.keys(step.expect).length) return invalid(i, 'expect 必须含至少一条断言');
        for (const [key, value] of Object.entries(step.expect)) {
          if (!expectKeys.has(key)) return invalid(i, `未知 expect 字段 ${key}`);
          if (key === 'page') { if (typeof value !== 'string' || !value) return invalid(i, 'expect.page 需要页面 ID'); assertionCount++; continue; }
          if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) return invalid(i, `expect.${key} 必须是非空对象`);
          if (key === 'visible' && Object.values(value).some(v => typeof v !== 'boolean')) return invalid(i, 'visible 的期望值必须为 true/false');
          if (key === 'checked' && Object.values(value).some(v => typeof v !== 'boolean')) return invalid(i, 'checked 的期望值必须为 true/false');
          if (key === 'text') {
            for (const [tId, expVal] of Object.entries(value)) {
              if (expVal !== null && typeof expVal === 'object') {
                const ks = Object.keys(expVal);
                if (Array.isArray(expVal) || ks.length !== 1 || !['includes', 'contains'].includes(ks[0]) || typeof expVal[ks[0]] !== 'string') {
                  return invalid(i, `expect.text.${tId} 对象写法仅支持 { includes: "子串" } 或 { contains: "子串" }`);
                }
              }
            }
          }
          assertionCount += Object.keys(value).length;
        }
      }
      if (!step.action && !step.goto && !step.fill && !step.click && !step.expect) return invalid(i, '步骤缺少动作或断言');
    }
    if (!assertionCount) return invalid(-1, '场景没有任何断言，不能认证为通过');
    const visitedPages = new Set([this.currentPageId]);
    const triggeredInteractiveNodes = new Set();
    const visitedPanelStates = new Set(Object.entries(this.panelStates).map(([panel, st]) => `${panel}:${st}`));
    const exercisedVariables = new Set();
    const matchedBranchKeys = new Set();
    const runtimeWarnings = [];

    const stepResults = [];
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const traceStart = this.trace.length;
      if (step.action === 'navigate' || step.goto) {
        this.navigate(step.page || step.goto || step.target);
      } else if (step.action === 'input' || step.fill) {
        this.setInput(step.target || step.id || step.fill, step.value ?? step.text ?? '');
      } else if (step.action === 'click' || step.click) {
        this.click(step.target || step.click || step.id);
      } else if (step.action === 'drag') {
        this.drag(step.target || step.id, { dx: step.dx ?? 0, dy: step.dy ?? 0 });
      } else if (step.action === 'swipe') {
        this.swipe(step.target || step.id, { direction: step.direction || 'left' });
      } else if (step.action === 'advanceTime') {
        this.advanceTime(step.ms ?? 0);
      } else if (step.action === 'dataset') {
        const executed = [];
        this._executeDatasetAction(step, executed);
        this.trace.push({ step: this.trace.length + 1, type: 'dataset', pageId: this.currentPageId, executed });
      }

      visitedPages.add(this.currentPageId);
      for (const [panel, st] of Object.entries(this.panelStates)) {
        visitedPanelStates.add(`${panel}:${st}`);
      }

      const stepTraceEvents = this.trace.slice(traceStart);
      for (const ev of stepTraceEvents) {
        if (ev.targetId && (ev.type === 'click' || ev.type === 'input' || ev.type === 'select-option')) {
          triggeredInteractiveNodes.add(ev.targetId);
        }
        for (const act of ev.executed || []) {
          if (act.action === 'set-var' && act.name) exercisedVariables.add(act.name);
          if (act.action === 'condition' && act.matched && ev.targetId && Number.isInteger(act.caseIndex)) {
            matchedBranchKeys.add(`${ev.targetId}#case:${act.caseIndex}`);
          }
        }
      }
      const stepExecuted = stepTraceEvents.flatMap(event => event.executed || []);
      const stepWarnings = [];
      for (const act of stepExecuted) {
        if ((act.action === 'show' || act.action === 'toggle') && act.target && this.visibility[act.target] === true) {
          if (!this.isNodeVisible(act.target, this.currentPageId)) {
            const hiddenAnc = this._findHiddenAncestor(act.target, this.currentPageId);
            const warn = {
              code: 'W_SHOW_MASKED_BY_HIDDEN_ANCESTOR',
              severity: 'warning',
              stepIndex: i + 1,
              pageId: this.currentPageId,
              targetScopedId: act.target,
              targetNodeId: String(act.target).split('/').at(-1),
              maskedByAncestorId: hiddenAnc?.id || null,
              maskedByAncestorScopedId: hiddenAnc?.scopedId || null,
              message: hiddenAnc
                ? `第 ${i + 1} 步将 "${act.target}" 设为可见，但其祖先容器 "${hiddenAnc.id}" 当前为 visible:false，目标在画面中仍被遮蔽不可见`
                : `第 ${i + 1} 步将 "${act.target}" 设为可见，但受祖先容器或非激活面板状态限制，目标在画面中仍不可见`,
              suggestion: hiddenAnc
                ? `请改为 show 祖先容器 "${hiddenAnc.id}"（或同时 show "${hiddenAnc.id}"）`
                : '请检查祖先容器 visible 状态或所属 dynamic-panel 当前激活的 state',
            };
            stepWarnings.push(warn);
            runtimeWarnings.push(warn);
          }
        }
      }

      const assertions = [];
      if (step.expect) {
        const exp = step.expect;
        if (exp.page !== undefined) {
          const passed = this.currentPageId === exp.page;
          assertions.push({ type: 'page', expected: exp.page, actual: this.currentPageId, passed });
        }
        if (exp.panelState) {
          for (const [panelId, expectedState] of Object.entries(exp.panelState)) {
            const actual = this.getWidgetState(panelId,'state');
            const rawExp = String(expectedState ?? '').trim();
            const afterColon = rawExp.includes(':') ? rawExp.split(':').pop() : rawExp;
            const bareExp = afterColon.includes('/') ? afterColon.split('/').pop() : afterColon;
            assertions.push({ type: 'panelState', target: panelId, expected: expectedState, actual, passed: actual === rawExp || actual === bareExp });
          }
        }
        if (exp.variables) {
          for (const [varName, expectedVal] of Object.entries(exp.variables)) {
            exercisedVariables.add(varName);
            const actual = this.variables[varName];
            assertions.push({ type: 'variable', target: varName, expected: expectedVal, actual, passed: String(actual) === String(expectedVal) });
          }
        }
        if (exp.text) {
          for (const [nodeId, expectedText] of Object.entries(exp.text)) {
            const actual = this.getWidgetText(nodeId);
            const needle = expectedText && typeof expectedText === 'object' ? (expectedText.includes ?? expectedText.contains) : null;
            const passed = needle !== null && needle !== undefined
              ? actual.includes(String(needle))
              : actual === String(expectedText);
            const targetNode = passed ? null : this.findNodeInPage(this.currentPageId, nodeId);
            const hint = !passed && !targetNode
              ? this._missingTargetHint(nodeId)
              : !passed && targetNode && ['box', 'card', 'phone-shell', 'dynamic-panel'].includes(targetNode.type) && !actual
                ? '容器节点不聚合子节点文本；请改为断言内部 label/paragraph/button 的 ID'
                : undefined;
            assertions.push({ type: 'text', target: nodeId, expected: expectedText, actual, passed, ...(hint ? { hint } : {}) });
          }
        }
        if (exp.visible) {
          for (const [nodeId, expectedVis] of Object.entries(exp.visible)) {
            const targetNode = this.findNodeInPage(this.currentPageId, nodeId);
            const actual = this.isNodeVisible(nodeId);
            const passed = actual === Boolean(expectedVis);
            const hint = !targetNode && !passed ? this._missingTargetHint(nodeId) : undefined;
            if (!targetNode && passed) {
              const warn = {
                code: 'W_ASSERT_UNKNOWN_TARGET',
                severity: 'warning',
                stepIndex: i + 1,
                pageId: this.currentPageId,
                targetNodeId: nodeId,
                message: this._missingTargetHint(nodeId),
              };
              stepWarnings.push(warn);
              runtimeWarnings.push(warn);
            }
            assertions.push({ type: 'visible', target: nodeId, expected: Boolean(expectedVis), actual, passed, ...(hint ? { hint } : {}) });
          }
        }
        if (exp.checked) {
          for (const [nodeId, expectedChk] of Object.entries(exp.checked)) {
            const entry = this.findNodeEntry(this.currentPageId,nodeId);
            const actual = entry ? Boolean(this.getWidgetState(nodeId, 'checked')) : undefined;
            const passed = Boolean(entry) && actual === Boolean(expectedChk);
            const hint = !passed && !this.findNodeInPage(this.currentPageId, nodeId) ? this._missingTargetHint(nodeId) : undefined;
            assertions.push({ type: 'checked', target: nodeId, expected: Boolean(expectedChk), actual, passed, ...(hint ? { hint } : {}) });
          }
        }
        if (exp.selected) {
          for (const [nodeId, expectedSel] of Object.entries(exp.selected)) {
            const actual = this.getWidgetState(nodeId, 'selected');
            const passed = typeof expectedSel === 'boolean'
              ? Boolean(actual) === expectedSel
              : Array.isArray(expectedSel)
                ? JSON.stringify(actual) === JSON.stringify(expectedSel)
                : String(actual) === String(expectedSel);
            const hint = !passed && !this.findNodeInPage(this.currentPageId, nodeId) ? this._missingTargetHint(nodeId) : undefined;
            assertions.push({ type: 'selected', target: nodeId, expected: expectedSel, actual, passed, ...(hint ? { hint } : {}) });
          }
        }
        if (exp.datasetCount) {
          for (const [dsName, expectedCount] of Object.entries(exp.datasetCount)) {
            const actual = this.getVisibleDatasetRows(dsName).length;
            assertions.push({ type: 'datasetCount', target: dsName, expected: expectedCount, actual, passed: actual === expectedCount });
          }
        }
        if (exp.datasetFirstRow) {
          for (const [dsName, expectedFields] of Object.entries(step.expect.datasetFirstRow)) {
            const first = this.getVisibleDatasetRows(dsName)[0] || {};
            const passed = Object.entries(expectedFields).every(([k, v]) => String(first[k]) === String(v));
            assertions.push({ type: 'datasetFirstRow', target: dsName, expected: expectedFields, actual: first, passed });
          }
        }
        if (exp.position) {
          for (const [nodeId, expectedPos] of Object.entries(exp.position)) {
            const rect = this.getWidgetRect(nodeId);
            const tol = Number(expectedPos?.tolerance ?? 1);
            const axes = ['x', 'y', 'left', 'right', 'top', 'bottom'].filter(k => typeof expectedPos?.[k] === 'number');
            const passed = Boolean(rect && axes.length > 0 && axes.every(k => Math.abs(rect[k] - expectedPos[k]) <= tol));
            assertions.push({ type: 'position', target: nodeId, expected: expectedPos, actual: rect, passed });
          }
        }
      }

      stepResults.push({
        stepIndex: i + 1,
        step,
        currentPageId: this.currentPageId,
        assertions,
        executed: stepExecuted,
        ...(stepWarnings.length ? { warnings: stepWarnings } : {}),
        passed: assertions.every(a => a.passed),
      });
    }

    const allPageIds = (this.docSnapshot.pages || []).map(p => p.id);
    const allInteractiveNodes = [];
    const allPanelStates = [];
    const allCaseBranches = [];
    for (const pg of this.docSnapshot.pages || []) {
      const walkCov = (node, prefix) => {
        if (!node || typeof node !== 'object') return;
        const scopedId = `${prefix}/${node.id}`;
        const clickSpec = node.on?.click || node.onClick || node.interactions?.click;
        const isInteractiveWidget =
          ['button', 'input', 'checkbox', 'radio', 'combobox', 'listbox'].includes(node.type)
          && !node.disabled
          && node.state !== 'disabled';
        if ((Boolean(clickSpec) || isInteractiveWidget) && !prefix.includes('/template')) {
          allInteractiveNodes.push(scopedId);
        }
        if (clickSpec && typeof clickSpec === 'object' && Array.isArray(clickSpec.cases)) {
          clickSpec.cases.forEach((branch, idx) => {
            if (!branch || typeof branch !== 'object') return;
            allCaseBranches.push({
              branchKey: `${scopedId}#case:${idx}`,
              pageId: pg.id,
              nodeId: node.id,
              scopedId,
              caseIndex: idx,
              condition: String(branch.when ?? branch.if ?? branch.condition ?? 'else'),
            });
          });
        }
        if (node.type === 'dynamic-panel' && Array.isArray(node.states)) {
          for (const st of node.states) {
            if (!st?.id) continue;
            allPanelStates.push(`${scopedId}:${st.id}`);
            if (st.root) walkCov(st.root, `${scopedId}/${st.id}`);
          }
        }
        for (const ch of node.children || []) walkCov(ch, prefix);
      };
      if (pg.root) walkCov(pg.root, pg.id);
    }

    const staticLintWarnings = lintDocumentInteractions(this.docSnapshot, { includeCompleteness: true });
    const seenWarnKeys = new Set();
    const warnings = [];
    for (const w of [...runtimeWarnings, ...staticLintWarnings]) {
      const key = `${w.code}:${w.scopedId || ''}:${w.targetScopedId || ''}:${w.branchIndex ?? ''}`;
      if (!seenWarnKeys.has(key)) {
        seenWarnKeys.add(key);
        warnings.push(w);
      }
    }

    const totalItems = allPageIds.length + allInteractiveNodes.length + allPanelStates.length + allCaseBranches.length;
    const hitItems =
      visitedPages.size
      + allInteractiveNodes.filter(id => triggeredInteractiveNodes.has(id)).length
      + allPanelStates.filter(id => visitedPanelStates.has(id)).length
      + allCaseBranches.filter(b => matchedBranchKeys.has(b.branchKey)).length;
    const coverage = {
      visitedPages: [...visitedPages],
      unvisitedPages: allPageIds.filter(id => !visitedPages.has(id)),
      triggeredInteractiveNodes: [...triggeredInteractiveNodes],
      untriggeredInteractiveNodes: allInteractiveNodes.filter(id => !triggeredInteractiveNodes.has(id)),
      visitedPanelStates: [...visitedPanelStates],
      unvisitedPanelStates: allPanelStates.filter(id => !visitedPanelStates.has(id)),
      exercisedVariables: [...exercisedVariables],
      matchedCaseBranches: allCaseBranches.filter(b => matchedBranchKeys.has(b.branchKey)),
      unmatchedCaseBranches: allCaseBranches.filter(b => !matchedBranchKeys.has(b.branchKey)),
      totalCaseBranches: allCaseBranches.length,
      coverageScore: totalItems > 0 ? Number((hitItems / totalItems).toFixed(3)) : 1,
    };

    return {
      ok: stepResults.every(s => s.passed),
      assertionCount: stepResults.reduce((sum, step) => sum + step.assertions.length, 0),
      totalSteps: stepResults.length,
      passedSteps: stepResults.filter(s => s.passed).length,
      stepResults,
      coverage,
      warnings,
      finalState: this.getState(),
    };
  }

  _resolveRuntimePage(pageId, { evaluateText = true, move = true, visibleDatasets = null, datasetPages = null } = {}) {
    const names = Object.keys(this.datasets);
    const ds = visibleDatasets ?? Object.fromEntries(names.map(name => [name,{visibleRows:this.getVisibleDatasetRows(name)}]));
    const pages = datasetPages ?? Object.fromEntries(names.map(name => [name, this.getDatasetPage(name)]));
    const scene = resolveDocumentScene(this.docSnapshot, {
      projectDir: this.projectDir,
      activePanelStates: this.panelStates,
      pageIds: [pageId],
      runtimeState: {
        variables: this.variables,
        panelStates: this.panelStates,
        visibility: this.visibility,
        inputs: this.inputs,
        checked: this.checked,
        selectedOptions: this.selectedOptions,
        selectedNodes: this.selectedNodes,disabledOverrides:this.disabledOverrides,focusRequest:this.focusRequest,
        textOverrides: this.textOverrides,
        ...(evaluateText ? { evaluateText: (expression, context) => this.evaluateExpression(expression, context?.rowData ?? null, context) } : {}),
        datasets: Object.fromEntries(Object.entries(ds).map(([name,value])=>[name,{rows:value.visibleRows}])),
        datasetPages: pages,
        repeaterViewSpecs: this._repeaterViewSpecs,
        resolveRepeaterRows: (node, owner) => {
          const name=repeaterDatasetName(node);
          return this._ownerRepeaterView(node,owner,ds[name]?.visibleRows,pages[name]);
        },
      },
    });
    const page = scene.pages.find(pg => pg.id === pageId);
    if (!page) return null;
    // Row views render in a local origin; indexing uses board geometry. Both
    // representations share the exact same scopedId and resolved appearance.
    const members = [];
    const projected = (n, originX=0, originY=0) => {
      const position = move ? this.widgetPositions?.[n.scopedId] : null;
      const result = position ? { ...n, x: position.x-originX, y: position.y-originY } : { ...n };
      if (n.type === 'repeater') {
        result.rowViewResolved = true;
        if (n.rowViews) result.rowViews = n.rowViews.map((view,index) => {
          const x = originX + result.x;
          const y = originY + result.y + index*(n.rowHeight + n.rowGap);
          const nodes = view.nodes.map(child => projected(child,x,y));
          members.push(...nodes.map(child=>({ ...child, x:x+child.x, y:y+child.y })));
          return { ...view, nodes };
        });
      }
      return result;
    };
    const normal = page.nodes.map(n => n.repeaterTemplateOwner ? n : projected(n));
    return { ...page, nodes:[...normal,...members] };
  }

  getState() {
    this._loadRepeaterItems();
    const visibleDatasets = {};
    const datasetPages = {};
    for (const dsName of Object.keys(this.datasets)) {
      const page = this.getDatasetPage(dsName);
      datasetPages[dsName] = page;
      visibleDatasets[dsName] = {
        totalRows: this.datasets[dsName].length,
        visibleRows: this.getVisibleDatasetRows(dsName),
        pagedRows: this.getPagedDatasetRows(dsName),
        page,
        pageSize: this.getDatasetPageSize(dsName),
        totalPages: this.getDatasetTotalPages(dsName),
        selectedRowIds: [...(this.selectedRows[dsName] || [])],
        filter: this.datasetFilters[dsName],
        sort: this.datasetSorts[dsName],
      };
    }

    const activePageScene = this._resolveRuntimePage(this.currentPageId, { visibleDatasets, datasetPages });

    return {
      sessionId: this.sessionId,
      currentPageId: this.currentPageId,
      variables: structuredClone(this.variables),
      inputs: structuredClone(this.inputs),
      checked: structuredClone(this.checked),
      selectedOptions: structuredClone(this.selectedOptions),
      selectedNodes: structuredClone(this.selectedNodes),disabledOverrides:{...this.disabledOverrides},focusRequest:this.focusRequest,
      panelStates: structuredClone(this.panelStates),
      panelTimers: structuredClone(this.panelTimers || {}),
      widgetPositions: structuredClone(this.widgetPositions),
      visibility: structuredClone(this.visibility),
      datasets: visibleDatasets,
      activePageScene,
      traceCount: this.trace.length,
      trace: this.trace,
    };
  }
}
