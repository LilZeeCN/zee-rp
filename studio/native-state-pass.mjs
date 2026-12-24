// Native state projection pass for Studio -> RP/1 -> Axure RP9.
//
// Studio keeps local widget text and visibility while a page instance lives in
// memory. Axure reloads the DOM for a page on every return, so widget state is
// ephemeral unless it is backed by a document-scoped variable. This module is
// the single authority for that projection:
//   1. index every widget and action owner once;
//   2. infer a deterministic state contract (stable variables, initial values);
//   3. rewrite writer actions and prepend one restore action per page.
// Native export and serialized RP/1 export both call applyNativeStatePass, so
// they cannot drift into two different persistence dialects.

import { createHash } from 'node:crypto';

const TEXT_TYPES = new Set(['label', 'paragraph', 'button', 'badge']);
const VISIBILITY_ACTIONS = new Set(['show', 'hide', 'toggle']);
const ACTION_CONTAINERS = ['actions', 'then', 'else', 'cases'];

function stableSuffix(key) {
  return createHash('sha256').update(key).digest('hex').slice(0, 12);
}

function allocateVariable(spec, prefix, target) {
  spec.variables ||= {};
  let variable = `${prefix}_${stableSuffix(target)}`;
  while (Object.hasOwn(spec.variables, variable)) variable += '_';
  return variable;
}

/** Visit action objects recursively through every conditional wrapper. */
export function mapActionTree(value, fn) {
  if (Array.isArray(value)) return value.flatMap(item => mapActionTree(item, fn));
  if (!value || typeof value !== 'object') return value;
  const out = { ...value };
  for (const key of ACTION_CONTAINERS) {
    if (out[key] && typeof out[key] === 'object') out[key] = mapActionTree(out[key], fn);
  }
  return fn(out);
}

/** Index pages, widget scopes, and action owners consistently for both bridges. */
export function indexRp1Widgets(spec) {
  const nodes = new Map();
  const owners = [];
  const walk = (node, page, scope = page.id, inRow = false) => {
    if (!node) return;
    const ref = `${scope}/${node.id}`;
    nodes.set(ref, { node, page, inRow });
    owners.push({ node, page, scope });
    for (const child of node.children || []) walk(child, page, scope, inRow);
    for (const state of node.states || []) walk(state.root, page, `${ref}/${state.id}`, inRow);
    if (node.template) walk(node.template, page, `${ref}/item`, true);
  };
  for (const page of spec.pages || []) walk(page.root, page);
  return { nodes, owners };
}

export function resolveScopedTarget(index, target, owner) {
  if (typeof target !== 'string') return null;
  if (index.nodes.has(target)) return target;
  const local = `${owner.scope}/${target}`;
  return index.nodes.has(local) ? local : null;
}

function collectTextContract(spec, index) {
  const tracked = new Map();
  for (const owner of index.owners) {
    for (const event of Object.values(owner.node.on || {})) {
      mapActionTree(event, action => {
        if (action.type !== 'set-text') return action;
        const target = resolveScopedTarget(index, action.target, owner);
        const entry = index.nodes.get(target);
        if (!entry) return action;
        const crossPage = entry.page !== owner.page;
        const plain = !entry.inRow && TEXT_TYPES.has(entry.node.type)
          && typeof entry.node.text === 'string' && !entry.node.text.startsWith('=') && !entry.node.spans?.length;
        if (!plain) {
          if (crossPage) {
            throw Object.assign(new Error(`跨页改字目标 ${target} 需要普通文字元件；动态绑定、富文本、输入控件和行模板请用显式变量与目标页加载事件`), {
              code: 'E_EXPORT_CROSS_PAGE_TEXT', nodeId: target,
            });
          }
          return action;
        }
        tracked.set(target, entry);
        return action;
      });
    }
  }
  return tracked;
}

function collectVisibilityContract(spec, index) {
  const tracked = new Map();
  for (const owner of index.owners) {
    for (const event of Object.values(owner.node.on || {})) {
      mapActionTree(event, action => {
        if (!VISIBILITY_ACTIONS.has(action.type)) return action;
        const target = resolveScopedTarget(index, action.target, owner);
        const entry = index.nodes.get(target);
        if (entry && !entry.inRow) tracked.set(target, entry);
        return action;
      });
    }
  }
  return tracked;
}

function prependPageLoad(page, action) {
  page.on ||= {};
  const existing = page.on.load;
  if (existing === undefined) page.on.load = [action];
  else if (Array.isArray(existing)) existing.unshift(action);
  else if (existing && Array.isArray(existing.cases)) {
    for (const branch of existing.cases) {
      branch.actions ||= [];
      branch.actions.unshift(structuredClone(action));
    }
  } else page.on.load = [action, existing];
}

function allocateTextVariables(spec, tracked) {
  for (const [target, entry] of tracked) {
    const variable = allocateVariable(spec, 'studio_text', target);
    spec.variables[variable] = entry.node.text ?? '';
    entry.textVariable = variable;
  }
}

function rewriteTextWriters(index, tracked) {
  for (const owner of index.owners) {
    for (const [event, value] of Object.entries(owner.node.on || {})) {
      owner.node.on[event] = mapActionTree(value, action => {
        if (action.type !== 'set-text') return action;
        const target = resolveScopedTarget(index, action.target, owner);
        const entry = tracked.get(target);
        if (!entry) return action;
        const write = { type: 'set-variable', variable: entry.textVariable, value: { fn: 'text', args: [action.text] } };
        if (entry.page !== owner.page) return [write];
        // Local literal writes remain readable and evaluate once; dynamic
        // expressions read the already-computed backup to avoid double evaluation.
        return typeof action.text === 'string'
          ? [write, action]
          : [write, { ...action, text: { variable: entry.textVariable } }];
      });
    }
  }
}

function restoreTextOnLoad(tracked) {
  for (const [target, entry] of tracked) {
    prependPageLoad(entry.page, { type: 'set-text', target, text: { variable: entry.textVariable } });
  }
}

function allocateVisibilityVariables(spec, tracked) {
  for (const [target, entry] of tracked) {
    const variable = allocateVariable(spec, 'studio_vis', target);
    const initial = entry.node.visible !== false && entry.node.hidden !== true;
    spec.variables[variable] = Boolean(initial);
    entry.visibilityVariable = variable;
  }
}

function rewriteVisibilityWriters(index, tracked) {
  for (const owner of index.owners) {
    for (const [event, value] of Object.entries(owner.node.on || {})) {
      owner.node.on[event] = mapActionTree(value, action => {
        if (!VISIBILITY_ACTIONS.has(action.type)) return action;
        const target = resolveScopedTarget(index, action.target, owner);
        const entry = tracked.get(target);
        if (!entry) return action;
        const local = entry.page === owner.page;
        const variable = entry.visibilityVariable;
        if (action.type === 'toggle') {
          return { cases: [
            { when: `=var.${variable}`, actions: [
              ...(local ? [{ type: 'hide', target }] : []),
              { type: 'set-variable', variable, value: false },
            ] },
            { else: true, actions: [
              ...(local ? [{ type: 'show', target }] : []),
              { type: 'set-variable', variable, value: true },
            ] },
          ] };
        }
        const write = { type: 'set-variable', variable, value: action.type === 'show' };
        return local ? [write, { ...action }] : [write];
      });
    }
  }
}

function restoreVisibilityOnLoad(tracked) {
  for (const [target, entry] of tracked) {
    prependPageLoad(entry.page, { cases: [
      { label: `恢复显示：${entry.node.name || target}`, when: `=var.${entry.visibilityVariable}`, actions: [{ type: 'show', target }] },
      { label: `保持隐藏：${entry.node.name || target}`, else: true, actions: [{ type: 'hide', target }] },
    ] });
  }
}

/**
 * Project Studio's widget-level persistence onto RP/1's document variables.
 * Mutates the freshly built export spec and returns auditable state rows.
 * The function is deliberately one-shot on a fresh spec (like every compiler
 * lowering pass); repeated export calls rebuild the spec first.
 */
export function applyNativeStatePass(spec) {
  const index = indexRp1Widgets(spec);
  // With a single loaded page, local widget properties already are the state.
  // A same-page navigation can remount it, so keep the original persistence
  // contract if navigation is declared anywhere (including a page handler).
  let canReload = (spec.pages || []).length > 1;
  if (!canReload) for (const {node} of [...index.owners,...(spec.pages||[]).map(node=>({node}))])
    for (const event of Object.values(node.on||{})) mapActionTree(event,a=>{
      if (['link','goto','navigate','open-link','back','reload'].includes(a.type)) canReload=true;
      return a;
    });
  const text = canReload ? collectTextContract(spec, index) : new Map();
  const visibility = canReload ? collectVisibilityContract(spec, index) : new Map();

  if (text.size) {
    allocateTextVariables(spec, text);
    rewriteTextWriters(index, text);
    restoreTextOnLoad(text);
  }
  if (visibility.size) {
    allocateVisibilityVariables(spec, visibility);
    rewriteVisibilityWriters(index, visibility);
    restoreVisibilityOnLoad(visibility);
  }

  return {
    crossPageTextState: [...text].map(([target, entry]) => ({
      target, variable: entry.textVariable, targetPageId: entry.page.id,
      strategy: 'native-global-variable-and-page-load',
    })),
    pageWidgetState: [...visibility].map(([target, entry]) => ({
      target, variable: entry.visibilityVariable, targetPageId: entry.page.id,
      strategy: 'native-global-variable-and-page-load',
    })),
    stats: {
      textTargets: text.size,
      visibilityTargets: visibility.size,
      variablesAdded: text.size + visibility.size,
      restoreActionsAdded: text.size + visibility.size * 2,
    },
  };
}
