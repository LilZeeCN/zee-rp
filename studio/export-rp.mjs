import { conflict, overlappingOutputs, withPublication } from './publication.mjs';
import { isDeepStrictEqual } from 'node:util';
import { copyDesignProvenance } from '../scripts/html-native-design.mjs';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNotProtected, EXPORTER_VERSION, nodeEvents, sha256,canonicalJson } from './document.mjs';
import { exportCssPlan, parseCssBorderShorthand, resolveShadowCss, textLayout } from './visual-style.mjs';
import { rasterizeStudioPaint } from './css-raster.mjs';
import { resolveColorValue, resolveDocumentScene } from './scene-resolver.mjs';
import { repeaterDatasetName, repeaterInlineRows } from './repeater-view.mjs';
import {nodePropertyCapability,STUDIO_SOURCE_ONLY_MACROS} from './node-capabilities.mjs';
import { normalizeVectorNodeSpec, nativePathControls } from './vector-paths.mjs';
import { buildInteractiveRp, compilePrototype } from '../scripts/proto.mjs';
import { pythonInvocation, spawnPythonSync } from '../scripts/python.mjs';
import { setWidgetRichText } from '../scripts/set-widget-richtext.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { applyNativeStatePass } from './native-state-pass.mjs';
import { readRecords, encodeRecord, replaceRecords } from '../scripts/rp-records.mjs';
import { parsePayload, encodePayload, field } from '../scripts/parse-payload.mjs';
import { resolveFontDescriptor } from './typography.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

// 让导出的 interactions/actions 计数可自证：列出 .rp 内被统计的每个交互来源，
// 并区分「Studio 源稿作者交互」与「导出器为初始隐藏生成的页面 OnLoad hide」。
export function summarizeInteractionSources(rpSummary = {}, { crossPageTextState = [], pageWidgetState = [] } = {}) {
  const rows = [];
  const actionTypesOf = ix => {
    const out = [];
    const scan = value => {
      if (Array.isArray(value)) { for (const item of value) scan(item); return; }
      if (!value || typeof value !== 'object') return;
      if (typeof value.type === 'string') out.push(value.type);
      else if (typeof value.human === 'string') out.push(value.human);
      for (const key of ['cases', 'actions', 'then', 'else']) if (value[key]) scan(value[key]);
    };
    scan(ix.cases);
    return out;
  };
  const add = (page, owner, ownerId, ix) => {
    const actionTypes = actionTypesOf(ix);
    rows.push({
      page: page.name || page.id || null,
      owner,
      ownerId,
      event: ix.event,
      actionCount: actionTypes.length,
      actionTypes,
      origin: owner === 'widget' && ix.event === 'OnLoad' && actionTypes.length > 0 && actionTypes.every(type => type === 'rotate')
        ? 'export-input-rotation'
        : owner === 'page' && ix.event === 'OnLoad' && actionTypes.length > 0 && actionTypes.every(type => type === 'hide')
        ? 'export-initial-hidden'
        : owner === 'page' && ix.event === 'OnLoad' && (crossPageTextState.length || pageWidgetState.length) && actionTypes.length > 0 && actionTypes.every(type => ['hide', 'show', 'set-text', 'set-rich-text-from-variable'].includes(type))
          ? 'export-page-state' : 'authored',
    });
  };
  for (const page of rpSummary.pages || []) {
    for (const ix of page.interactions || []) add(page, 'page', null, ix);
    (function walk(widgets) {
      for (const widget of widgets || []) {
        for (const ix of widget.interactions || []) add(page, 'widget', widget.name || widget.id || null, ix);
        walk(widget.children);
      }
    })(page.widgets);
  }
  for (const cw of rpSummary.containedWidgets || []) {
    const pageName = typeof cw.container === 'string' ? cw.container.split(' / ')[0] : null;
    for (const ix of cw.interactions || []) {
      add({ name: pageName }, 'contained-widget', cw.name || cw.id || null, ix);
    }
  }
  const summaryOf = list => ({ interactions: list.length, actions: list.reduce((n, row) => n + row.actionCount, 0) });
  const pageLevelRows = rows.filter(row => row.owner !== 'contained-widget');
  const containedRows = rows.filter(row => row.owner === 'contained-widget');
  return {
    sources: rows,
    counts: {
      total: summaryOf(rows),
      pageLevel: summaryOf(pageLevelRows),
      ...(containedRows.length ? { contained: summaryOf(containedRows) } : {}),
      authored: summaryOf(rows.filter(row => row.origin === 'authored')),
      exportGenerated: {
        ...summaryOf(rows.filter(row => row.origin.startsWith('export-'))),
        reason: '导出器生成 OnLoad 动作，保持初始隐藏、跨页文字/显隐和原生输入框旋转；作者事件中的原生状态更新另见 crossPageTextState / pageWidgetState',
      },
    },
  };
}

function toRp1RuntimeValue(val) {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    const wMatch = trimmed.match(/^=@([A-Za-z_][A-Za-z0-9_-]*)(?:\.(text|checked|selected|value))?$/);
    if (wMatch) {
      return { widget: wMatch[1] };
    }
    if (trimmed.startsWith('=$') && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(trimmed.slice(2).trim())) {
      return { variable: trimmed.slice(2).trim() };
    }
  }
  return val;
}

function normalizeSingleExportAction(act, exportCtx = null) {
  if (!act || typeof act !== 'object') return act;
  const c = structuredClone(act);
  if (c.type === 'set-var') c.type = 'set-variable';
  if (c.type === 'set-variable') {
    if (c.name && !c.variable) {
      c.variable = c.name;
      delete c.name;
    }
    if (c.target && !c.variable) {
      c.variable = c.target;
      delete c.target;
    }
    if (c.expr !== undefined && c.value === undefined) {
      c.value = c.expr;
      delete c.expr;
    }
    c.value = toRp1RuntimeValue(c.value);
    return c;
  }
  if (c.type === 'set-text') {
    if (c.value !== undefined && c.text === undefined) {
      c.text = c.value;
      delete c.value;
    }
    c.text = toRp1RuntimeValue(c.text);
    if (typeof c.text === 'string' && c.text.trim().startsWith('=') || c.text && typeof c.text === 'object') c.text = { fn: 'text', args: [c.text] };
    return c;
  }
  if (c.type === 'move') {
    if (c.x !== undefined) c.x = toRp1RuntimeValue(c.x);
    if (c.y !== undefined) c.y = toRp1RuntimeValue(c.y);
    return c;
  }
  if (c.type === 'set-check') {
    const rawChk = c.checked !== undefined ? c.checked : c.value;
    delete c.value;
    c.checked = rawChk === 'toggle'
      ? { fn: 'not', args: [{ widget: c.target }] }
      : toRp1RuntimeValue(rawChk);
    return c;
  }
  if (c.type === 'set-selected') {
    const rawSel = c.selected !== undefined ? c.selected : c.value;
    delete c.value;
    c.selected = rawSel === 'toggle' ? true : toRp1RuntimeValue(rawSel);
    return c;
  }
  if (c.type === 'set-option') {
    if (c.option !== undefined && c.value === undefined) {
      c.value = c.option;
      delete c.option;
    }
    if (c.selected !== undefined && c.value === undefined) {
      c.value = c.selected;
      delete c.selected;
    }
    c.value = toRp1RuntimeValue(c.value);
    return c;
  }
  if (c.type === 'set-panel-state') {
    if (c.panel && !c.target) {
      c.target = c.panel;
      delete c.panel;
    }
    if (c.duration !== undefined) {
      if (c.enterAnimation) c.enterDuration ??= c.duration;
      if (c.exitAnimation) c.exitDuration ??= c.duration;
      delete c.duration;
    }
    delete c.openIn;
    if (['next', 'previous', 'current'].includes(c.state) && !c.mode) {
      c.mode = c.state;
      delete c.state;
    }
    if (typeof c.state === 'string' && /[:/]/.test(c.state)) {
      c.state = c.state.split(/[:/]/).pop();
    }
    return c;
  }
  if (c.type === 'navigate' || c.type === 'link') {
    c.type = 'link';
    if (c.to && !c.page) {
      c.page = c.to;
    }
    if (c.target && !c.page && !c.url) {
      c.page = c.target;
    }
    delete c.to;
    delete c.target;
    return c;
  }
  if (typeof c.type === 'string' && c.type.startsWith('data-')) {
    return { ...c, target: { ref: typeof c.target === 'string' ? c.target : c.target.ref } };
  }
  if (typeof c.type === 'string' && (c.type.startsWith('dataset-') || c.type.startsWith('repeater-'))) {
    const op = c.type.replace(/^(?:dataset|repeater)-/, '');
    const targetRepeater =
      c.repeater ||
      exportCtx?.datasetToRepeaterId?.get(c.dataset) ||
      exportCtx?.defaultRepeaterId ||
      null;
    if (!targetRepeater) return null;
    const keyField = exportCtx?.repeaterKeyById?.get(targetRepeater) || 'id';
    if (op === 'filter') {
      const rawVal = c.query !== undefined ? c.query : c.value;
      if (rawVal === '' || rawVal === null || rawVal === undefined) {
        return { type: 'data-clear-filter', target: targetRepeater };
      }
      const fieldName = c.field || 'title';
      const valExpr = toRp1RuntimeValue(rawVal);
      const where =
        c.operator === 'includes' || c.operator === 'contains'
          ? { fn: 'contains', args: [{ item: fieldName }, valExpr] }
          : { op: '==', left: { item: fieldName }, right: valExpr };
      const safeName = `filter_${String(fieldName).replace(/[^A-Za-z0-9_-]/g, '_')}`;
      return { type: 'data-filter', target: targetRepeater, name: safeName, where };
    }
    if (op === 'sort') {
      if (!c.field) {
        return { type: 'data-clear-sort', target: targetRepeater };
      }
      const dir =
        c.order === 'desc' || c.direction === 'desc' || c.direction === 'descending'
          ? 'descending'
          : 'ascending';
      return { type: 'data-sort', target: targetRepeater, column: c.field, direction: dir };
    }
    if (op === 'add') {
      const rows = Array.isArray(c.rows) ? c.rows : c.row ? [c.row] : [];
      if (rows.length > 0) {
        return { type: 'data-add', target: targetRepeater, rows };
      }
      return null;
    }
    if (op === 'update' && c.rowId && c.patch && typeof c.patch === 'object') {
      return {
        type: 'data-update',
        target: targetRepeater,
        where: { op: '==', left: { item: keyField }, right: c.rowId },
        set: c.patch,
      };
    }
    if (op === 'delete' && c.rowId) {
      return {
        type: 'data-delete',
        target: targetRepeater,
        where: { op: '==', left: { item: keyField }, right: c.rowId },
      };
    }
    if (op === 'page' && c.page !== undefined) {
      const pVal = c.page === 'prev' ? 'previous' : c.page;
      if (['next', 'previous', 'first', 'last'].includes(pVal) || (Number.isInteger(pVal) && pVal >= 1)) {
        return { type: 'data-page', target: targetRepeater, page: pVal };
      }
      return null;
    }
    return null;
  }
  return c;
}

function normalizeExportEventSpec(evSpec, exportCtx = null) {
  // Studio normalizes an event's conditional block into a one-item array;
  // RP/1 expects cases at the event level, outside the action list.
  if (Array.isArray(evSpec) && evSpec.length === 1 && (Array.isArray(evSpec[0]?.cases) || evSpec[0]?.when !== undefined || evSpec[0]?.if !== undefined)) {
    return normalizeExportEventSpec(evSpec[0], exportCtx);
  }
  if (Array.isArray(evSpec)) {
    const mapped = evSpec.map(item => {
      if (item && typeof item === 'object' && (Array.isArray(item.cases) || item.when !== undefined || item.if !== undefined)) {
        return normalizeExportEventSpec(item, exportCtx);
      }
      return normalizeSingleExportAction(item, exportCtx);
    }).filter(Boolean);
    return mapped.length > 0 ? mapped : null;
  }
  if (!evSpec || typeof evSpec !== 'object') return evSpec;
  if (evSpec.when !== undefined || evSpec.if !== undefined) {
    const action = { ...evSpec };
    for (const key of ['when', 'if', 'then', 'else']) delete action[key];
    const primary = normalizeExportEventSpec(evSpec.then ?? evSpec.actions ?? (evSpec.type ? [action] : []), exportCtx);
    const fallback = evSpec.else && evSpec.else !== true ? normalizeExportEventSpec(evSpec.else, exportCtx) : null;
    return { cases: [
      { when: evSpec.when ?? evSpec.if, actions: primary },
      ...(fallback ? [{ else: true, actions: fallback }] : []),
    ] };
  }
  if (Array.isArray(evSpec.cases)) {
    const cases = evSpec.cases
      .map(cs => {
        const mappedActions = Array.isArray(cs.actions)
          ? normalizeExportEventSpec(cs.actions, exportCtx) || []
          : [];
        if (mappedActions.length === 0) return null;
        return {
          ...structuredClone(cs),
          actions: mappedActions,
        };
      })
      .filter(Boolean);
    if (!cases.length) return null;
    if (cases.length === 1 && !cases[0].label && (cases[0].else === true || (!cases[0].when && !cases[0].if))) {
      return cases[0].actions;
    }
    return { ...structuredClone(evSpec), cases };
  }
  if (evSpec.type) {
    const single = normalizeSingleExportAction(evSpec, exportCtx);
    return single ? [single] : null;
  }
  const actions = [];
  if (evSpec.setPanelState && typeof evSpec.setPanelState === 'object') {
    const st = evSpec.setPanelState.state === 'flip' ? 'back' : evSpec.setPanelState.state;
    actions.push({ type: 'set-panel-state', target: evSpec.setPanelState.target, state: st });
  }
  if (evSpec.setVar && typeof evSpec.setVar === 'object') {
    for (const [k, v] of Object.entries(evSpec.setVar)) {
      actions.push({ type: 'set-variable', variable: k, value: v });
    }
  }
  if (evSpec.navigate) {
    actions.push({ type: 'link', page: evSpec.navigate });
  }
  return actions.length > 0 ? actions : structuredClone(evSpec);
}

const RP1_EVENT_KEY_MAP = {
  dragStart: 'dragstart',
  dragDrop: 'dragdrop',
  swipeLeft: 'swipeleft',
  swipeRight: 'swiperight',
  swipeUp: 'swipeup',
  swipeDown: 'swipedown',
  stateChange: 'statechange',
  mouseOver: 'mouseover',
  mouseOut: 'mouseout',
};

function normalizeExportOn(onObj, exportCtx = null) {
  if (!onObj || typeof onObj !== 'object') return undefined;
  const out = {};
  for (const [ev, spec] of Object.entries(onObj)) {
    const mappedEv = RP1_EVENT_KEY_MAP[ev] || ev;
    const norm = normalizeExportEventSpec(spec, exportCtx);
    if (norm) out[mappedEv] = norm;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function findRpWidgetByNodeId(widgets, nodeId) {
  const esc = String(nodeId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const primaryRe = new RegExp(`^(?:[a-z]+-)+${esc}-[0-9a-f]{8,16}$`);
  const bgRe = new RegExp(`^bg-(?:[a-z]+-)+${esc}-[0-9a-f]{8,16}$`);
  const list = widgets || [];
  const primary =
    list.find(w => !bgRe.test(w.name) && (w.name === nodeId || primaryRe.test(w.name)) && typeof w.w === 'number' && typeof w.h === 'number') ||
    list.find(w => !bgRe.test(w.name) && (w.name === nodeId || primaryRe.test(w.name) || w.name?.endsWith(`-${nodeId}`))) ||
    null;
  const bg = list.find(w => bgRe.test(w.name) && typeof w.w === 'number' && typeof w.h === 'number') || null;
  if (primary && bg) {
    return {
      ...primary,
      x: bg.x,
      y: bg.y,
      w: bg.w,
      h: bg.h,
    };
  }
  return primary || bg || null;
}

// RP/1 scopes use "item" for the editable repeater row.
const nativeScope = node => node.repeaterTemplateOwner
  ? node.scopedId.replace(node.repeaterTemplateOwner+'/template/',node.repeaterTemplateOwner+'/item/') : node.scopedId;

export function verifyRpGeometry(scene,rpSummary,sourceMap,canvasRoots = new Set()) {
  let totalCompared = 0;
  let within1PxCount = 0;
  let maxErrorPx = 0;
  const nodeAlignmentDetails = [];

  const missing = [], scopes = new Map(sourceMap.map(s=>[s.id,s.native || []])), roles=new Map(sourceMap.map(s=>[s.id,s.nativeRole]));
  const paintAliases=new Map(sourceMap.filter(s=>['canvas-paint-alias','local-paint-alias'].includes(s.nativeRole)).map(s=>[s.id,s]));
  const opaqueColor=color=>typeof color==='string'?color.toUpperCase().replace(/^(#[0-9A-F]{6})FF$/,'$1'):null;
  const widgets = new Map();
  for (const page of rpSummary.pages)
    for (const widget of page.widgets) widgets.set(page.record+':'+widget.id,widget);
  for (const widget of rpSummary.containedWidgets || []) widgets.set(widget.record+':'+widget.id,widget);
  let visible = 0, containers = 0;
  for (const pgScene of scene.pages) {
    const nodes = new Map(pgScene.nodes.map(node=>[node.scopedId,node]));
    for (const resNode of pgScene.nodes) {
      if (!resNode.visible || resNode.type === 'phone-shell' || resNode.id === `${pgScene.id}_screen`) continue;
      visible++;
      if (canvasRoots.has(resNode.scopedId)) { containers++; continue; }
      const alias=paintAliases.get(nativeScope(resNode));
      if(alias?.nativeRole==='local-paint-alias'){
        const owner=nodes.get(alias.paintAliasOf);
        const ownerRefs=scopes.get(alias.paintAliasOf)??[];
        const native=ownerRefs.length===1?widgets.get(ownerRefs[0].record+':'+ownerRefs[0].id):null;
        const layout=native?.nativeLayout;
        const noStroke=n=>!n?.strokeWidth||!n?.stroke||n.stroke==='transparent'||/^#[0-9a-f]{6}00$/i.test(n.stroke);
        if(owner&&layout&&native.type==='VectorShape'&&!alias.native?.length&&native.guid===ownerRefs[0].guid&&
          opaqueColor(resNode.fill)===opaqueColor(layout.fill)&&opaqueColor(resNode.fill)===opaqueColor(owner.fill)&&
          /^#[0-9A-F]{6}$/.test(opaqueColor(layout.fill)??'')&&noStroke(resNode)&&noStroke(owner)&&noStroke(layout)&&
          !resNode.radius&&!owner.radius&&!layout.radius&&(resNode.opacity??1)===1&&(owner.opacity??1)===1&&
          resNode.parentScopedId===owner.scopedId&&
          resNode.pageGlobalX>=native.x&&resNode.pageGlobalY>=native.y&&
          resNode.pageGlobalX+resNode.w<=native.x+native.w&&resNode.pageGlobalY+resNode.h<=native.y+native.h){
          containers++;continue;
        }
      }
      if(alias?.nativeRole==='canvas-paint-alias'){
        const page=rpSummary.pages.find(p=>p.guid===alias.nativePage?.guid),style=page?.nativePageStyle;
        const noStroke=!resNode.strokeWidth||!resNode.stroke||resNode.stroke==='transparent'||/^#[0-9a-f]{6}00$/i.test(resNode.stroke);
        if(canvasRoots.has(alias.paintAliasOf)&&alias.paintAliasOf.startsWith(pgScene.id+'/')&&style&&
          !alias.native?.length&&opaqueColor(resNode.fill)===opaqueColor(style.background)&&
          noStroke&&!resNode.radius&&(resNode.opacity??1)===1&&
          resNode.pageGlobalX===0&&resNode.pageGlobalY===0&&resNode.w===(alias.nativePage?.layoutCanvas?.w??style.w)&&resNode.h===(alias.nativePage?.layoutCanvas?.h??style.h)){
          containers++;continue;
        }
      }
      const refs = scopes.get(nativeScope(resNode)) || [];
      const candidates = refs.flatMap(ref=>{
        const w = widgets.get(ref.record+':'+ref.id);
        return w && (!ref.guid || w.guid===ref.guid) ? [w] : [];
      });
      // A Layer has no native rectangle. Its painted children are checked independently.
      if (candidates.length && candidates.every(w=>w.type==='Layer')) {
        containers++;
        continue;
      }
      const measured = candidates.filter(w=>[w.x,w.y,w.w,w.h].every(Number.isFinite));
      const rpWidget = measured.find(w=>w.name?.startsWith('bg-')) ?? measured[0];
      if (!rpWidget) {
        const transparent=color=>!color || color==='transparent'||(/^#[0-9a-f]{8}$/i.test(color)&&color.slice(-2).toLowerCase()==='00');
        if(roles.get(nativeScope(resNode))==='layout-box'&&transparent(resNode.fill)&&(transparent(resNode.stroke)||!resNode.strokeWidth)){containers++;continue;}
        missing.push({pageId:pgScene.id,nodeId:resNode.id,scopedId:resNode.scopedId});
        continue;
      }
      const cell = rpWidget.type==='TableCell';
      const templateOwner = nodes.get(cell ? resNode.parentScopedId : resNode.repeaterTemplateOwner);
      const rect = resNode.booleanRect;
      const expectedX = resNode.pageGlobalX - (templateOwner?.pageGlobalX || 0) + (rect?.x || 0);
      const expectedY = resNode.pageGlobalY - (templateOwner?.pageGlobalY || 0) + (rect?.y || 0);
      const expectedW = rect?.w ?? resNode.w, expectedH = rect?.h ?? resNode.h;
      const dx = Math.abs(rpWidget.x - expectedX);
      const dy = Math.abs(rpWidget.y - expectedY);
      const dw = Math.abs(rpWidget.w - expectedW);
      const dh = Math.abs(rpWidget.h - expectedH);
      const err = Math.max(dx, dy, dw, dh);
      totalCompared++;
      if (err <= 1) within1PxCount++;
      if (err > maxErrorPx) maxErrorPx = err;
      if (err > 1) {
        nodeAlignmentDetails.push({
          pageId: pgScene.id,
          nodeId: resNode.id,
          resolved: { x: expectedX, y: expectedY, w: expectedW, h: expectedH },
          ...(templateOwner?{coordinateSpace:cell?'table':'repeater-template',ownerId:templateOwner.scopedId}:{}),
          exported: { x: rpWidget.x, y: rpWidget.y, w: rpWidget.w, h: rpWidget.h },
          errorPx: err,
        });
      }
    }
  }

  const eligible = totalCompared + missing.length;
  const within1PxRatio = totalCompared ? within1PxCount/totalCompared : null;
  return {
    visible, containers, eligible, totalCompared, missing,
    status: !totalCompared ? 'unverified' : missing.length ? 'partial' : 'compared',
    coverage:eligible ? totalCompared/eligible : null,
    within1PxCount, within1PxRatio:within1PxRatio===null ? null : Number(within1PxRatio.toFixed(4)),
    maxErrorPx:totalCompared ? maxErrorPx : null,
    passed99PercentWithin1Px:totalCompared>0 && !missing.length && within1PxRatio>=0.99 && maxErrorPx<=2,
    outliers:nodeAlignmentDetails,
  };
}

function patchAndVerifyRpTypography(absOutRp, scene, sourceMap, rpInitial) {
  let buf = readFileSync(absOutRp);
  const targetsByRecord = new Map();
  const symbolById = new Map(sourceMap.map(symbol => [symbol.id, symbol]));
  const addTarget = (record, id, props) => {
    if (!targetsByRecord.has(record)) targetsByRecord.set(record, new Map());
    const items = targetsByRecord.get(record);
    items.set(id, { ...items.get(id), ...props });
  };
  const collectAlignment = (node, scope) => {
    const scopedId = `${scope}/${node.id}`;
    if (['label', 'paragraph', 'button', 'badge'].includes(node.type)) {
      const verticalAlignment = { top:0,middle:1,bottom:2 }[textLayout(node).verticalAlign];
      for (const { record, id } of symbolById.get(scopedId)?.native || []) {
        addTarget(record, id, { verticalAlignment });
      }
    }
    for (const child of node.children || []) collectAlignment(child, scope);
    for (const state of node.states || []) {
      if (state.root) collectAlignment(state.root, `${scopedId}/${state.id}`);
    }
    if (node.template) collectAlignment(node.template, `${scopedId}/item`);
  };

  for (const pgScene of scene.pages) {
    collectAlignment(pgScene.rootTree, pgScene.id);
    const rpPage =
      (rpInitial.pages || []).find(p => p.name === pgScene.name || p.id === pgScene.id) ||
      rpInitial.pages[scene.pages.indexOf(pgScene)];
    if (!rpPage || rpPage.record === undefined) continue;

    for (const resNode of pgScene.nodes) {
      if (!resNode.visible || !['label', 'paragraph', 'button', 'badge'].includes(resNode.type)) continue;
      const refs = symbolById.get(nativeScope(resNode))?.native;
      const textWidget = refs?.length
        ? refs.filter(ref=>ref.record===rpPage.record).map(ref=>
            rpPage.widgets.find(w=>w.id===ref.id && (!ref.guid || !w.guid || w.guid===ref.guid)))
            .find(w=>w && w.type!=='Layer' && !w.name?.startsWith('bg-'))
        : findRpWidgetByNodeId(rpPage.widgets,resNode.id);
      if (!textWidget) continue;
      addTarget(rpPage.record, textWidget.id, { pgScene, resNode });
    }
  }

  const records = new Map(readRecords(buf).map(record => [record.index, record]));
  const replacements = [];
  for (const [recIdx, items] of targetsByRecord.entries()) {
    const record = records.get(recIdx);
    if (!record) continue;
    const graph = parsePayload(record);
    const strings = [...record.strings];
    const intern = text => {
      let idx = strings.indexOf(text);
      if (idx < 0) {
        idx = strings.length;
        strings.push(text);
      }
      return { tag: 8, value: idx + 1, text };
    };
    const mapEntry = entries => ({
      tag: 1,
      entries: Object.entries(entries).map(([k, v]) => [intern(k), v]),
    });

    let modified = false;
    for (const [widgetId, { resNode, verticalAlignment }] of items) {
      const widget = graph.objects.get(Number(widgetId));
      if (!widget?.body) continue;
      const nativeStyle = graph.objects.get(field(widget.body, 'MyStyle')?.value);
      const propList = field(nativeStyle?.body ?? {}, 'PropList');
      const putStyle = (name, value) => {
        if (!propList?.items) return;
        const entry = mapEntry({ DOAName: { tag: 5, value: 0xc0000000 + name }, Value: value });
        const oldIdx = propList.items.findIndex(pr => (field(pr, 'DOAName')?.value & 0x0fffffff) === name);
        if (oldIdx < 0) propList.items.push(entry);
        else propList.items[oldIdx] = entry;
        modified = true;
      };
      if (verticalAlignment !== undefined && field(widget.body, 'RichTextBlock')) {
        putStyle(10, { tag: 5, value: verticalAlignment });
      }
      if (!resNode) continue;
      const targetFont = resNode.fontFamily || 'PingFang SC';
      let block = field(widget.body, 'RichTextBlock');
      if (block?.tag === 3) block = graph.objects.get(block.value)?.body;
      const attributed = field(block ?? {}, 'attributed-string');
      const paragraphs = field(attributed ?? {}, 'Paragraphs');
      if (paragraphs?.items?.length) {
        for (const p of paragraphs.items) {
          const inlines = field(p, 'Inlines')?.items || [];
          for (const inl of inlines) {
            const fam = field(inl, 'Family');
            if (fam && fam.tag === 8) {
              Object.assign(fam, intern(targetFont));
              modified = true;
            }
          }
        }
      }
      putStyle(1, intern(targetFont));
    }

    if (modified) {
      replacements.push({ record, raw: encodeRecord(record, strings, encodePayload(graph.roots)) });
    }
  }

  if (replacements.length) {
    buf = replaceRecords(buf, replacements);
    writeFileSync(absOutRp, buf);
  }

  // Verify from saved .rp buffer
  const finalRecords = new Map(readRecords(buf).map(r => [r.index, r]));
  const verifiedItems = [];
  let fontPreservedCount = 0;

  for (const [recIdx, items] of targetsByRecord.entries()) {
    const record = finalRecords.get(recIdx);
    if (!record) continue;
    const graph = parsePayload(record);
    for (const [widgetId, { pgScene, resNode }] of items) {
      if (!resNode) continue;
      const widget = graph.objects.get(Number(widgetId));
      let block = field(widget?.body ?? {}, 'RichTextBlock');
      if (block?.tag === 3) block = graph.objects.get(block.value)?.body;
      const attributed = field(block ?? {}, 'attributed-string');
      const paragraphs = field(attributed ?? {}, 'Paragraphs');
      const runFamilies = [];
      for (const p of paragraphs?.items || []) {
        for (const inl of field(p, 'Inlines')?.items || []) {
          const fam = field(inl, 'Family');
          if (fam?.text) runFamilies.push(fam.text);
        }
      }
      const nativeStyle = graph.objects.get(field(widget?.body ?? {}, 'MyStyle')?.value);
      const propList = field(nativeStyle?.body ?? {}, 'PropList');
      const styleFamProp = (propList?.items || []).find(pr => (field(pr, 'DOAName')?.value & 0x0fffffff) === 1);
      const styleFamily = field(styleFamProp ?? {}, 'Value')?.text || null;
      const expectedFont = resNode.fontFamily || 'PingFang SC';
      const preserved =
        (runFamilies.length === 0 || runFamilies.every(f => f === expectedFont)) &&
        styleFamily === expectedFont;
      if (preserved) fontPreservedCount++;
      const isFallback = Boolean(resNode.isFontFallback || resNode.fontStatus === 'fallback' || resNode.fontStatus === 'delayed-loading' || (resNode.requestedFontFamily && resNode.requestedFontFamily !== expectedFont));
      const requiresHostFontInstallation = !isFallback && resolveFontDescriptor(expectedFont).isFallback;
      verifiedItems.push({
        pageId: pgScene.id,
        nodeId: resNode.id,
        requestedFont: resNode.requestedFontFamily || resNode.requestedFont || expectedFont,
        resolvedFont: expectedFont,
        rpRunFamily: runFamilies[0] || styleFamily,
        rpStyleFamily: styleFamily,
        fontPreserved: preserved,
        lineCount: resNode.lineCount ?? resNode.lines?.length ?? 1,
        firstBaselineOffset: resNode.firstBaselineOffset,
        lastBaselineOffset: resNode.lastBaselineOffset,
        isFontFallback: isFallback,
        requiresHostFontInstallation,
        hostSubstituteWarning: isFallback
          ? `字体 "${resNode.requestedFontFamily || resNode.requestedFont}" 未安装，导出及宿主预览使用替代字体 "${expectedFont}"`
          : requiresHostFontInstallation ? `工程字体 "${expectedFont}" 未嵌入 .rp；Axure 宿主需另行安装该字体。本报告只验证字体族名写入，未验证宿主字形。` : null,
      });
    }
  }

  return {
    totalTextNodes: verifiedItems.length,
    verification: 'stored-font-family-only',
    fontsEmbedded: false,
    requiresHostFontInstallationCount: verifiedItems.filter(item => item.requiresHostFontInstallation).length,
    fontPreservedCount,
    allFontsPreserved: verifiedItems.every(i => i.fontPreserved),
    missingFontSubstitutionsCount: verifiedItems.filter(i => i.isFontFallback).length,
    fallbackFontNodes: verifiedItems.filter(i => i.isFontFallback),
    items: verifiedItems,
  };
}

function nativeTextAlign(node) {
  const { textAlign } = textLayout(node);
  return ['center', 'right'].includes(textAlign) ? textAlign : 'left';
}

function buildRichTextSpecFromNode(node, paletteColors = {}) {
  const defaultStyle = {};
  const baseFont = node._resolvedFontFamily || node.fontFamily || 'PingFang SC';
  if (baseFont) defaultStyle.fontFamily = String(baseFont);
  const baseSize = Number(node.fontSize);
  if (Number.isFinite(baseSize) && baseSize > 0) defaultStyle.size = baseSize;

  const normWeight = w => {
    if (w === 'bold') return 700;
    if (w === 'normal') return 400;
    const n = Math.round(Number(w));
    return Number.isFinite(n) ? Math.min(950, Math.max(100, n)) : undefined;
  };
  const normColor = c => {
    if (typeof c !== 'string') return undefined;
    const trimmed = c.trim();
    const resolved = trimmed.startsWith('$') ? (paletteColors[trimmed.slice(1)] || trimmed) : trimmed;
    const m6 = resolved.match(/^#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$/);
    if (m6) return `#${m6[1]}`;
    const m3 = resolved.match(/^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/);
    if (m3) return `#${m3[1]}${m3[1]}${m3[2]}${m3[2]}${m3[3]}${m3[3]}`;
    return undefined;
  };

  const baseWeight = normWeight(node.fontWeight ?? 400);
  if (baseWeight !== undefined) defaultStyle.weight = baseWeight;
  defaultStyle.italic = Boolean(node.italic);
  defaultStyle.underline = Boolean(node.underline);
  defaultStyle.strikethrough = Boolean(node.strikethrough);
  const baseColor = normColor(node._resolvedColor || node.color || '#1E293B');
  if (baseColor) defaultStyle.color = baseColor;
  if (node.letterSpacing !== undefined && Number.isFinite(Number(node.letterSpacing))) {
    defaultStyle.characterSpacing = Number(node.letterSpacing);
  }

  const paragraphAlign = nativeTextAlign(node);
  const lineSpacing = Number.isFinite(Number(node.lineHeight)) && Number(node.lineHeight) > 0
    ? Number(node.lineHeight)
    : undefined;

  const paragraphs = [{ runs: [] }];
  for (const sp of node.spans || []) {
    if (!sp || typeof sp !== 'object') continue;
    const style = {};
    const spFont = sp.fontFamily || sp.font;
    if (typeof spFont === 'string' && spFont.trim()) style.fontFamily = spFont.trim();
    const spSize = sp.fontSize ?? sp.size;
    if (spSize !== undefined && Number.isFinite(Number(spSize)) && Number(spSize) > 0) {
      style.size = Number(spSize);
    }
    if (sp.fontWeight !== undefined || sp.weight !== undefined) {
      const w = normWeight(sp.fontWeight ?? sp.weight);
      if (w !== undefined) style.weight = w;
    } else if (typeof sp.bold === 'boolean') {
      style.weight = sp.bold ? 700 : 400;
    }
    if (typeof sp.italic === 'boolean') style.italic = sp.italic;
    if (typeof sp.underline === 'boolean') style.underline = sp.underline;
    if (typeof sp.strikethrough === 'boolean') style.strikethrough = sp.strikethrough;
    if (sp.color !== undefined) {
      const c = normColor(sp.color);
      if (c) style.color = c;
    }
    if (sp.letterSpacing !== undefined && Number.isFinite(Number(sp.letterSpacing))) {
      style.characterSpacing = Number(sp.letterSpacing);
    }
    const link = sp.link && typeof sp.link === 'object' && !Array.isArray(sp.link)
      && ((typeof sp.link.page === 'string' && sp.link.page) || (typeof sp.link.url === 'string' && /^https?:\/\//i.test(sp.link.url)))
      ? sp.link
      : undefined;

    const parts = String(sp.text ?? '').split(/\r?\n/);
    parts.forEach((seg, idx) => {
      if (idx > 0) paragraphs.push({ runs: [] });
      paragraphs[paragraphs.length - 1].runs.push({
        text: seg,
        ...(Object.keys(style).length ? { style } : {}),
        ...(link && seg.length > 0 ? { link } : {}),
      });
    });
  }

  for (const p of paragraphs) {
    if (p.runs.length === 0) p.runs.push({ text: '' });
    if (paragraphAlign) p.align = paragraphAlign;
    if (lineSpacing !== undefined) p.lineSpacing = lineSpacing;
  }

  return { defaults: defaultStyle, paragraphs };
}

function patchAndVerifyRpRichTextSpans(absOutRp, exportPages, buildRes, rpInitial, paletteColors = {}) {
  const sourceMap = Array.isArray(buildRes?.sourceMap) ? buildRes.sourceMap : [];
  const targets = [];

  const collectSpanNodes = (node, pgScene, scopePath) => {
    if (!node || typeof node !== 'object') return;
    if (
      ['label', 'paragraph', 'button', 'badge'].includes(node.type)
      && Array.isArray(node.spans)
      && node.spans.length > 0
      && !node._textMetrics?.truncated
    ) {
      targets.push({ pgScene, node, scopedId: `${scopePath}/${node.id}` });
    }
    for (const ch of node.children || []) collectSpanNodes(ch, pgScene, scopePath);
    for (const st of node.states || []) {
      if (st?.root) collectSpanNodes(st.root, pgScene, `${scopePath}/${node.id}/${st.id}`);
    }
    if (node.template) collectSpanNodes(node.template, pgScene, `${scopePath}/${node.id}/template`);
  };

  for (const pgScene of exportPages) {
    collectSpanNodes(pgScene.rootTree, pgScene, pgScene.id);
  }
  if (!targets.length) {
    return { totalSpanNodes: 0, patchedCount: 0, allSpansPreserved: true, items: [] };
  }
  let buf = readFileSync(absOutRp);

  const hasRichTextBlock = (records, recIdx, wId) => {
    const rec = records.find(r => r.index === Number(recIdx) && ['Axure:Page', 'Axure:PanelState'].includes(r.className));
    if (!rec) return false;
    const graph = parsePayload(rec);
    const w = graph.objects.get(Number(wId));
    if (!w?.body) return false;
    let block = field(w.body, 'RichTextBlock');
    if (block?.tag === 3) block = graph.objects.get(block.value)?.body;
    const attributed = field(block ?? {}, 'attributed-string');
    return Boolean(field(attributed ?? {}, 'Paragraphs')?.items?.length);
  };

  const items = [];
  let patchedCount = 0;
  for (const { pgScene, node, scopedId } of targets) {
    const records = readRecords(buf);
    const esc = String(node.id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const primaryRe = new RegExp(`^(?:[a-z]+-)+${esc}-[0-9a-f]{8,16}$`);
    const bgRe = new RegExp(`^bg-(?:[a-z]+-)+${esc}-[0-9a-f]{8,16}$`);

    let targetLoc = null;
    const symCandidates = sourceMap.filter(s => {
      const sid = String(s.logicalId ?? s.id ?? '');
      const samePage = !s.pageId || s.pageId === pgScene.id || s.pageName === pgScene.name;
      return samePage && (sid === node.id || sid === scopedId || sid.endsWith(`/${node.id}`));
    });
    for (const sym of symCandidates) {
      for (const loc of sym.native || []) {
        if (bgRe.test(loc.name || '')) continue;
        if (hasRichTextBlock(records, loc.record, loc.id)) {
          targetLoc = { record: Number(loc.record), widgetId: Number(loc.id) };
          break;
        }
      }
      if (targetLoc) break;
    }

    if (!targetLoc) {
      const rpPage =
        (rpInitial.pages || []).find(p => p.name === pgScene.name || p.id === pgScene.id) ||
        rpInitial.pages[exportPages.indexOf(pgScene)];
      const candidates = [
        ...(rpPage?.widgets || []).map(w => ({ ...w, record: rpPage.record })),
        ...(rpInitial.containedWidgets || []),
      ];
      const matched = candidates.find(
        w => !bgRe.test(w.name || '')
          && (w.name === node.id || primaryRe.test(w.name || '') || w.name?.endsWith(`-${node.id}`))
          && hasRichTextBlock(records, w.record, w.id)
      );
      if (matched) targetLoc = { record: Number(matched.record), widgetId: Number(matched.id) };
    }

    if (!targetLoc) {
      items.push({ pageId: pgScene.id, nodeId: node.id, scopedId, preserved: false, reason: 'native RichTextBlock widget not found' });
      continue;
    }

    const spec = buildRichTextSpecFromNode(node, paletteColors);
    const patched = setWidgetRichText(buf, {
      record: targetLoc.record,
      widgetId: targetLoc.widgetId,
      ...spec,
    });
    buf = patched.file;
    patchedCount++;
    items.push({
      pageId: pgScene.id,
      nodeId: node.id,
      scopedId,
      record: targetLoc.record,
      widgetId: targetLoc.widgetId,
      paragraphs: patched.report.paragraphs,
      runs: patched.report.runs,
      links: patched.report.links,
      preserved: true,
    });
  }

  writeFileSync(absOutRp, buf);
  return {
    totalSpanNodes: targets.length,
    patchedCount,
    allSpansPreserved: patchedCount === targets.length,
    items,
  };
}

function* scenePaths(scene) {
  for (const page of scene.pages) for (const node of page.nodes) {
    if (node.type === 'path' && !node.booleanOperand && node.subpaths?.length) yield { page, node };
  }
}

// Check the compiler's parsed geometry against the original scene, even if
// dropping a path entirely would still produce a structurally valid page.
function verifySourcePaths(scene, stage) {
  const expected = [...scenePaths(scene)];
  if (!expected.length) return { expected: 0, preserved: 0 };
  const ir = JSON.parse(readFileSync(join(stage, 'language-ir.json'), 'utf8'));
  const symbols = new Map(ir.symbols.filter(s => s.kind === 'path').map(s => [s.id, s.name]));
  const paths = new Map();
  function visit(page, node) {
    if (!node) return;
    if (node.type === 'path') paths.set(page + '/' + node.name, node);
    for (const ch of node.children || []) visit(page, ch);
    for (const state of node.states || []) visit(page, state.root);
    visit(page, node.template);
  }
  for (const page of ir.pages) visit(page.slug, page.root);
  let preserved = 0;
  for (const { page, node } of expected) {
    const found = paths.get(page.id + '/' + symbols.get(node.scopedId));
    const rect = node.booleanRect || node;
    if (found && found.w === Math.round(rect.w) && found.h === Math.round(rect.h)
        && isDeepStrictEqual(nativePathControls(found.points, found.w, found.h), nativePathControls(node, found.w, found.h))) preserved++;
  }
  return { expected: expected.length, preserved };
}

function verifyRpVectors(scene, native, sourceMap) {
  const scopes = new Map(sourceMap.map(s => [s.id, s.native || []]));
  const widgets = new Map();
  for (const page of native.pages) {
    for (const w of page.widgets) widgets.set(page.record + ':' + w.id, w);
  }
  for (const w of native.containedWidgets || []) widgets.set(w.record + ':' + w.id, w);
  const items = [];
  for (const { page, node } of scenePaths(scene)) {
    const refs = scopes.get(node.scopedId) ?? [];
    const w = refs.map(loc => widgets.get(loc.record + ':' + loc.id)).find(item => item?.shape === 300);
    const rect = node.booleanRect || node;
    const expected = nativePathControls(node, Math.round(rect.w), Math.round(rect.h));
    items.push({
      pageId: page.id, nodeId: node.id, shape: w?.shape ?? 0,
      subpathCount: w?.controlPoints?.length ?? 0, expectedSubpathCount: node.subpaths.length,
      preserved: !!w && expected.length === node.subpaths.length && isDeepStrictEqual(w.controlPoints, expected),
      fillRule: node.fillRule || 'nonzero', fallbackReasons: node.vectorFallbackReasons || [],
    });
  }
  return { totalVectorNodes: items.length, nativeShape300Count: items.filter(i => i.shape === 300).length,
    allVectorsPreserved: items.every(i => i.preserved), items };
}

export function classifyNodeCompatibility(node, pageId, entries) {
  const baseInfo = {
    pageId,
    nodeId: node.id,
    scopedId: `${pageId}/${node.id}`,
    nodeType: node.type,
    name: node.name || node.id,
  };
  const cssPlan = exportCssPlan(node);
  const hasNativeSpans = ['label', 'paragraph', 'button', 'badge'].includes(node.type) && Array.isArray(node.spans) && node.spans.length > 0;
  if (hasNativeSpans && node._textMetrics?.truncated) {
    entries.push({
      ...baseInfo,
      classification: 'unsupported',
      feature: 'text.spans',
      browserPreserved: true,
      reason: '文本触发省略截断（maxLines/ellipsis）时，原生出口按截断后的可见文本输出',
      fallback: '保留截断后文字内容和节点级样式；完整逐段 spans 保留在 Studio 权威源中',
    });
  }
  if (node.type === 'input' && node.rotation) entries.push({ ...baseInfo, classification: 'native-init-action', feature: 'input.rotation', browserPreserved: true, nativePreviewPreserved: true, reason: 'RP9 TextBox 静态旋转不参与预览；导出保留角度，并生成原生 OnLoad 绝对旋转动作，输入框仍可编辑', strategy: 'native-widget-onload-rotate', editorStaticRotationSupported: false });
  if (node.type === 'input' && node.multiline && Number.isInteger(node.maxLength) && node.maxLength >= 0) {
    entries.push({ ...baseInfo, classification: 'unsupported', feature: 'input.multiline.maxLength', browserPreserved: true, reason: '原生多行 TextArea 可编辑，但 RP9 TextArea 不支持 MaxLength；长度限制保留在浏览器/Studio 运行态', fallback: '导出为原生可编辑 TextArea，省略原生 MaxLength' });
  }

  if(node.type==='repeater')for(const key of ['filter','sort','pageSize','page','on']){
    const value=key==='on'?nodeEvents(node):node[key];
    const hasValue=value!==undefined&&value!==null&&(typeof value!=='object'||Object.keys(value).length>0);
    const native=nodePropertyCapability('repeater',key).surfaces.native;
    const unsupported=key==='on'
      ? Object.keys(value??{}).some(event=>!['itemload','itemLoad','item-load'].includes(event))
      : native.status==='unsupported';
    if(hasValue&&unsupported)entries.push({...baseInfo,classification:'unsupported',feature:`repeater.${key}`,reason:native.reason,browserPreserved:key!=='on',declarations:{[key]:structuredClone(value)},fallback:'保留可编辑列表、原始数据与画布源；严格原生交付请使用完整RP/1数据动作流程'});
  }
  let vectorSpec = null;
  if (node.type === 'path') {
    vectorSpec = normalizeVectorNodeSpec(node);
    for (const fb of vectorSpec.nativeCompatibility?.fallbackReasons || []) {
      entries.push({
        ...baseInfo,
        classification: 'unsupported',
        feature: fb.feature,
        browserPreserved: true,
        reason: fb.reason,
        fallback: '保留可编辑画布矢量源与 RP9 Shape:300 ControlPoints 曲线轮廓，仅省略宿主不支持的扩展效果，不将页面或交互容器栅格化',
      });
    }
  }
  if (cssPlan.unsupported.length) {
    entries.push({
      ...baseInfo,
      classification: 'unsupported',
      feature: `css:${cssPlan.unsupported.join(',')}`,
      browserPreserved: true,
      declarations: { ...(node.css || {}), ...(node.threeDTransform ? { transform: node.threeDTransform } : {}), ...(node.customFilter ? { filter: node.customFilter } : {}), ...(node.mixBlendMode ? { 'mix-blend-mode': node.mixBlendMode } : {}) },
      reason: '这些浏览器效果影响文字、子节点或依赖实时背景；无法在保持原生编辑能力的同时完整表达为 RP9',
      fallback: '仅在 RP9 导出中省略这些效果，保留基础几何、原生文字、子节点与交互；浏览器文档不变',
    });
  }

  // Check unsupported features first
  if (node.webglShader || node.videoStream) {
    entries.push({
      ...baseInfo,
      classification: 'unsupported',
      feature: node.webglShader ? 'webglShader' : 'videoStream',
      reason: 'Axure RP 9 原生元件模型不支持该运行时渲染特性',
      fallback: '已保留外框几何与基础文本，未导出专有渲染器特性',
    });
  }

  // Check local decorative effects that use local effect rasterization / approximation
  const effects = [];
  if (node._cssPaintAsset) effects.push(...Object.keys(cssPlan.paint));
  if (effects.length > 0) {
    entries.push({
      ...baseInfo,
      classification: 'rasterized-effect',
      feature: effects.join(','),
      reason: '用同一浏览器 CSS 渲染空白装饰面，在节点边界内导出独立 PNG；不截取文字、子节点或整个页面',
      asset: node._cssPaintAsset,
      editableTextPreserved: true,
      interactiveContainerPreserved: true,
    });
  }

  // Everything else on the node is native-editable
  entries.push({
    ...baseInfo,
    classification: 'native-editable',
    feature: node.type,
    ...(vectorSpec
      ? {
          nativeVectorMode: 'rp9-custom-shape-300',
          nativeShapeCode: 300,
          subpathCount: vectorSpec.subpaths.length,
          fillRule: vectorSpec.fillRule,
        }
      : {}),
    ...(hasNativeSpans && !node._textMetrics?.truncated
      ? {
          nativeRichTextSpans: true,
          spanCount: node.spans.length,
        }
      : {}),
    ...(node._fromComponentId
      ? {
          componentId: node._fromComponentId,
          componentExportMode: node._exportedAsMaster ? 'native-component' : 'expanded-editable-instance',
          editableStructurePreserved: true,
          rasterizedAsWholeImage: false,
        }
      : {}),
    reason: node._fromComponentId
      ? `组件实例 (${node._fromComponentId}) 展开为 Axure RP 9 原生可编辑节点树 (expanded-editable-instance)，保留全部子元件坐标、文本与交互`
      : vectorSpec
        ? `映射为 Axure RP 9 原生可编辑自定义形状 (Axure:DiagramObject:VectorShape, Shape: 300, ControlPoints 子路径数=${vectorSpec.subpaths.length})`
        : '映射为 Axure RP 9 原生可编辑元件（保留坐标、尺寸、文本、样式与交互事件）',
  });
}

function resolveExportBorderColor(rawColor, palette = {}) {
  const expandShortHex = hex => {
    const m = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/.exec(String(hex || '').trim());
    return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`.toUpperCase() : hex;
  };
  let candidate = rawColor ? String(rawColor).trim() : '';
  if (candidate.startsWith('var(')) {
    const m = /^var\(\s*--([\w-]+)(?:\s*,\s*([^)]+))?\s*\)$/i.exec(candidate);
    if (m) {
      const tokenVal = palette?.[m[1]];
      candidate = tokenVal || (m[2] ? m[2].trim() : '');
    }
  }
  const resolved = resolveColorValue(candidate, palette || {});
  const norm = expandShortHex(resolved || '');
  if (typeof norm === 'string' && (/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(norm) || /^rgba?\(/i.test(norm))) {
    return norm;
  }
  const fallback = expandShortHex(resolveColorValue(palette?.line, palette || {}) || '#CBD5E1');
  return /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(String(fallback)) ? fallback : '#CBD5E1';
}

function applyExportBorders(node, out, palette = {}) {
  const hasAny = ['borderSides', 'borderTop', 'borderRight', 'borderBottom', 'borderLeft']
    .some(k => node[k] !== undefined && node[k] !== null);
  if (!hasAny) return;

  const sidesSet = typeof node.borderSides === 'string'
    ? new Set(node.borderSides.split(/[\s,]+/).map(s => s.trim().toLowerCase()).filter(Boolean))
    : Array.isArray(node.borderSides)
      ? new Set(node.borderSides.map(s => String(s).trim().toLowerCase()).filter(Boolean))
      : typeof node.borderSides === 'number'
        ? new Set([
            ...(node.borderSides & 2 ? ['top'] : []),
            ...(node.borderSides & 4 ? ['right'] : []),
            ...(node.borderSides & 8 ? ['bottom'] : []),
            ...(node.borderSides & 1 ? ['left'] : []),
          ])
        : new Set();

  const flags = { borderTop: false, borderRight: false, borderBottom: false, borderLeft: false };
  let inferredWidth = null;
  let inferredColor = null;

  for (const [side, prop] of [['top', 'borderTop'], ['right', 'borderRight'], ['bottom', 'borderBottom'], ['left', 'borderLeft']]) {
    const rawVal = node[prop];
    if (rawVal !== undefined && rawVal !== null) {
      const parsed = parseCssBorderShorthand(rawVal);
      flags[prop] = Boolean(parsed.valid ? parsed.enabled : rawVal);
      if (parsed.valid && parsed.enabled) {
        if (inferredWidth === null && typeof parsed.width === 'number' && parsed.width > 0) inferredWidth = parsed.width;
        if (inferredColor === null && parsed.color) inferredColor = parsed.color;
      }
    } else if (sidesSet.has(side)) {
      flags[prop] = true;
    }
  }

  out.borderTop = flags.borderTop;
  out.borderRight = flags.borderRight;
  out.borderBottom = flags.borderBottom;
  out.borderLeft = flags.borderLeft;

  const anyEnabled = flags.borderTop || flags.borderRight || flags.borderBottom || flags.borderLeft;
  if (anyEnabled) {
    if (!out.stroke || out.stroke === '#FFFFFF00' || out.stroke === 'transparent') {
      out.stroke = resolveExportBorderColor(inferredColor, palette);
    }
    if (out.strokeWidth === undefined || out.strokeWidth === null || out.strokeWidth <= 0) {
      out.strokeWidth = inferredWidth ?? 1;
    }
  }
}

function decorateExportNode(out, node) {
  if (!node._cssPaintAsset) return out;
  const image = {
    id: `${node.id}__css_paint`,
    type: 'image',
    x: 0,
    y: 0,
    w: out.w,
    h: out.h,
    src: node._cssPaintAsset.src,
    ...(out.visible === false ? { visible: false } : {}),
    ...(out.rotation && (!(out.type === 'box' || out.type === 'phone-shell') || !out.children?.length) ? { rotation: out.rotation } : {}),
  };
  for (const key of ['gradient', 'shadow', 'backdropBlur', 'aurora', 'noise', 'borderSides', 'borderTop', 'borderRight', 'borderBottom', 'borderLeft']) delete out[key];
  if ('fill' in out) out.fill = '#FFFFFF00';
  if ('stroke' in out) out.stroke = '#FFFFFF00';
  if (out.type === 'box' || out.type === 'phone-shell') {
    // Empty decoration boxes acquire children here, after layout resolution.
    // Keep them in stack coordinates too; the compiler's default flow layout
    // otherwise places the paint image at the screen origin.
    out.layout = 'stack';
    out.padding = 0;
    out.gap = 0;
    out.children = [image, ...(out.children || [])];
    return out;
  }
  const { x, y, w, h } = out;
  return {
    id: `${node.id}__css_layer`,
    type: 'box',
    x: x || 0,
    y: y || 0,
    w,
    h,
    layout: 'stack',
    fill: '#FFFFFF00',
    ...(out.visible === false ? { visible: false } : {}),
    children: [image, { ...out, x: 0, y: 0 }],
  };
}

function resolvedTreeToRp1Node(node, pageId, compatEntries, { omitRootXY = false, exportCtx = null } = {}) {
  if (node._booleanResult) {
    const { rect, points, viewBox, svgD } = node._booleanResult;
    compatEntries.push({
      pageId, nodeId: node.id, classification: 'unsupported', feature: 'booleanOp.live',
      browserPreserved: true, reason: 'RP9 文件保存布尔结果轮廓，实时操作数关系由 Studio 工程保存',
      fallback: svgD ? '当前轮廓导出为原生可编辑形状' : '当前轮廓为空，省略该形状',
    });
    if (!svgD) return null;
    node = {
      ...node, type: 'path', children: undefined, points, viewBox,
      w: rect.w, h: rect.h, _w: rect.w, _h: rect.h,
      _relX: (node._relX ?? 0) + rect.x, _relY: (node._relY ?? 0) + rect.y,
    };
  }
  if(STUDIO_SOURCE_ONLY_MACROS.has(node.type)&&!node.children?.length)throw Object.assign(new Error(`尚未展开的Studio节点 ${node.type} 不能按可见画布导出；请使用完整RP/1原生入口`),{code:'E_EXPORT_UNEXPANDED_MACRO',nodeId:`${pageId}/${node.id}`,field:'type'});
  classifyNodeCompatibility(node, pageId, compatEntries);

  if (node.type === 'phone-shell') {
    return {
      id: node.id,
      type: 'phone-shell',
      device: node.device || 'iphone-17-pro',
      statusBar: node.statusBar ?? false,
      padding: node.padding ?? 0,
      gap: node.gap ?? 0,
      fill: node._resolvedFill || node.fill || '#F7F8F2',
      darkIsland: node.darkIsland !== false,
      showHomeIndicator: node.showHomeIndicator !== false,
      children: (node.children || []).map(ch =>
        resolvedTreeToRp1Node(
          {
            ...ch,
            _relX: (ch._x ?? 0) - (node._x ?? 0),
            _relY: (ch._y ?? 0) - (node._y ?? 0),
          },
          pageId,
          compatEntries,
          { exportCtx }
        )
      ).filter(Boolean),
    };
  }

  const out = {
    id: node.id,
    ...(typeof node.name==='string'&&(node.name!==node.id||node._explicitName===true) ? { name:node.name } : {}),
    // Studio already expanded these macros. Send their resolved editable tree,
    // otherwise the native compiler would reject/expand it a second time.
    type: ['instance', 'card', 'spacer', 'divider', 'stat-row', 'list-item'].includes(node.type) || STUDIO_SOURCE_ONLY_MACROS.has(node.type) ? 'box' : node.type,
    ...(omitRootXY
      ? {}
      : {
          x: Math.round(node._relX ?? node.x ?? 0),
          y: Math.round(node._relY ?? node.y ?? 0),
        }),
    ...(typeof node.z === 'number' ? { z: node.z } : {}),
    w: Math.round(node._w ?? node.w ?? 100),
    h: Math.round(node._h ?? node.h ?? 40),
  };
  if (
    out.type === 'label'
    && (node.w === 'hug' || node.w === undefined)
    && !node.wrap
    && (node._textMetrics?.lineCount ?? 1) <= 1
    && typeof node._w === 'number'
    && node._w > 0
  ) {
    const hugWidthBuffer = Math.min(12, Math.max(4, Math.ceil((Number(node.fontSize) || 14) * 0.35)));
    out.w = Math.round(node._w) + hugWidthBuffer;
    const align = nativeTextAlign(node);
    if (!omitRootXY && typeof out.x === 'number') {
      if (align === 'center') out.x = Math.max(0, out.x - Math.floor(hugWidthBuffer / 2));
      else if (align === 'right') out.x = Math.max(0, out.x - hugWidthBuffer);
    }
  }
  if (node.styles) out.styles=structuredClone(node.styles);
  // Initially hidden nodes must stay hidden in Axure; show/hide actions reveal them at runtime.
  if (node.visible === false || node.hidden === true) out.visible = false;
  if (node.type === 'path') {
    const { subpaths, fillRule, viewBox } = node._booleanResult?.spec ?? node._vectorSpec ?? normalizeVectorNodeSpec(node);
    // Store the resolved cubic geometry once. Both direct export and RP/1 use it.
    out.points = { viewBox, fillRule, subpaths: subpaths.map(ring => ({
      closed: !!ring.closed, ...(ring.hole ? { hole: true } : {}),
      points: ring.points.map(({ x, y, in: lower, out: higher }) =>
        ({ x, y, ...(lower ? { in: lower } : {}), ...(higher ? { out: higher } : {}) })),
    })) };
  }
  if (node.type === 'spacer') { out.fill = '#FFFFFF00'; out.stroke = '#FFFFFF00'; }
  if (['stat-row', 'list-item', 'path'].includes(node.type) && !node._resolvedFill && !node.fill) out.fill = '#FFFFFF00';
  if (node.type === 'path' && !node._resolvedStroke && !node.stroke && !node._resolvedFill && !node.fill && (node._resolvedColor || node.color)) {
    out.stroke = node._resolvedColor || node.color;
    if (node.strokeWidth === undefined) out.strokeWidth = 2;
  }

  // Layout is resolved to explicit stack coordinates so ResolvedScene is the single geometry authority
  if (out.type === 'box' && node.tableColumns !== undefined) out.tableColumns = node.tableColumns;
  if (out.type === 'box' && Array.isArray(node.children) && node.children.length > 0) {
    out.layout = 'stack';
    out.padding = 0;
    out.gap = 0;
  }

  if (out.type === 'image') {
    out.src = node.src || 'assets/placeholder.png';
    if (node.radius !== undefined) out.radius = node.radius;
    if (node.opacity !== undefined) out.opacity = node.opacity;
    if (node.rotation) out.rotation = node.rotation;
    const resolvedImageShadow = resolveShadowCss(node._resolvedShadow ?? node.shadow);
    if (resolvedImageShadow) out.shadow = resolvedImageShadow;
    if (nodeEvents(node)) out.on = normalizeExportOn(nodeEvents(node), exportCtx);
    return decorateExportNode(out, node);
  }

  if (out.type === 'dynamic-panel' && Array.isArray(node.states)) {
    const activeId = node.activeState || node.states[0]?.id;
    const orderedStates = [
      ...node.states.filter(s => s.id === activeId),
      ...node.states.filter(s => s.id !== activeId),
    ];
    out.states = orderedStates.map(st => ({
      id: st.id,
      name: st.name || st.id,
      root: st.root
        ? resolvedTreeToRp1Node(
            {
              ...st.root,
              _relX: 0,
              _relY: 0,
            },
            `${pageId}/${node.id}/${st.id}`,
            compatEntries,
            { omitRootXY: true, exportCtx }
          )
        : { type: 'box', id: `${st.id}_root`, layout: 'stack', w: out.w, h: out.h, children: [] },
    }));
    if (nodeEvents(node)) out.on = normalizeExportOn(nodeEvents(node), exportCtx);
    return decorateExportNode(out, node);
  }

  if (out.type === 'repeater') {
    out.dataset = repeaterDatasetName(node);
    if (node.key) out.key = node.key;
    else {
      // The native compiler requires the repeater identity column to be text,
      // nonempty and unique across rows; fall back to the first such column.
      const rows = (exportCtx?.datasetRowsByName?.get(out.dataset) || []).filter(r => r && typeof r === 'object');
      const cols = Object.keys(rows[0] || {}).filter(k => !String(k).startsWith('_'));
      const textCol = cols.find(k => {
        const vals = rows.map(r => r[k]);
        return vals.every(v => typeof v === 'string' && v !== '') && new Set(vals).size === vals.length;
      });
      if (textCol) out.key = textCol;
    }
    if (node.pageSize !== undefined) out.pageSize = node.pageSize;
    const events=nodeEvents(node);
    const loaded=events?.itemload??events?.itemLoad??events?.['item-load'];
    if(loaded)out.on=normalizeExportOn({itemload:loaded},exportCtx);
    out.rowHeight = node.rowHeight || 56;
    out.rowGap = node.rowGap ?? node.gap ?? 8;
    if (node.template) {
      out.template = resolvedTreeToRp1Node(
        {
          ...node.template,
          _relX: 0,
          _relY: 0,
        },
        `${pageId}/${node.id}/template`,
        compatEntries,
        { omitRootXY: true, exportCtx }
      );
    } else {
      out.template = {
        type: 'box',
        id: `${node.id}_tpl`,
        layout: 'stack',
        w: out.w,
        h: out.rowHeight,
        fill: '#FFFFFF',
        radius: 8,
        children: [
          { type: 'label', id: `${node.id}_lbl`, text: '观测项', x: 12, y: 10, w: Math.max(40, out.w - 24), h: 24 },
        ],
      };
    }
    return decorateExportNode(out, node);
  }

  const isFormCheck = out.type === 'checkbox' || out.type === 'radio';
  const isFormOption = out.type === 'combobox' || out.type === 'listbox';
  if (isFormCheck || isFormOption) {
    if (node._resolvedFill) out.fill = node._resolvedFill;
    else if (node.fill) out.fill = node.fill;
    if (node._resolvedStroke) out.stroke = node._resolvedStroke;
    else if (node.stroke) out.stroke = node.stroke;
    if (node.strokeWidth !== undefined) out.strokeWidth = node.strokeWidth;
    if (node.radius !== undefined) out.radius = node.radius;
    if (node._resolvedColor) out.color = node._resolvedColor;
    else if (node.color) out.color = node.color;
    if (node._resolvedFontFamily || node.fontFamily) out.fontFamily = node._resolvedFontFamily || node.fontFamily;
    if (node.fontSize !== undefined) out.fontSize = Number(node.fontSize);
    if (node.fontWeight !== undefined) out.fontWeight = Number(node.fontWeight);
    if (node.align || node._inheritedAlign) out.align = node.align || node._inheritedAlign;
    if (typeof node.textPaddingX === 'number') out.textPaddingX = Number(node.textPaddingX);
    if (node.disabled) out.disabled = true;
    if (node.selectionGroup) out.selectionGroup = node.selectionGroup;
    if (isFormCheck) {
      if (node.text !== undefined) out.text = String(node.text);
      if (node.checked !== undefined || node.selected !== undefined) out.checked = Boolean(node.checked ?? node.selected);
      if (out.type === 'radio' && node.group) out.group = node.group;
    } else {
      out.options = Array.isArray(node.options) && node.options.length ? [...node.options] : ['选项 1'];
      if (out.type === 'listbox' && node.multiple) out.multiple = true;
      if (out.type === 'listbox' && Array.isArray(node.selectedIndices)) {
        out.selectedIndices = [...node.selectedIndices];
      } else if (typeof node.selectedIndex === 'number' && node.selectedIndex >= 0 && node.selectedIndex < out.options.length) {
        out.selectedIndex = node.selectedIndex;
      } else if (typeof node.selected === 'string' && out.options.includes(node.selected)) {
        out.selectedIndex = out.options.indexOf(node.selected);
      }
    }
    if (nodeEvents(node)) out.on = normalizeExportOn(nodeEvents(node), exportCtx);
    return decorateExportNode(out, node);
  }

  const isBoxLike = ['box', 'card', 'button', 'badge', 'input', 'label', 'paragraph', 'icon', 'path'].includes(out.type);
  const isTextLike = ['label', 'paragraph', 'button', 'badge', 'input'].includes(out.type);

  if (isBoxLike) {
    if (node._resolvedFill) out.fill = node._resolvedFill;
    else if (node.fill) out.fill = node.fill;

    if (node._resolvedStroke) out.stroke = node._resolvedStroke;
    else if (node.stroke) out.stroke = node.stroke;

    if (node.strokeWidth !== undefined) out.strokeWidth = node.strokeWidth;
    if (node.radius !== undefined) out.radius = node.radius;
    if (node.opacity !== undefined) out.opacity = node.opacity;
    if (node.rotation) out.rotation = node.rotation; // 原生可编辑 2D 旋转（.rp DOA 3221225522）
    const resolvedBoxShadow = resolveShadowCss(node._resolvedShadow ?? node.shadow);
    if (resolvedBoxShadow) out.shadow = resolvedBoxShadow;
    if (node.innerGlow) out.innerGlow = node.innerGlow;
    if (node.gradient) out.gradient = node.gradient;
    if (node.backdropBlur) out.backdropBlur = node.backdropBlur;
    if (node.aurora) out.aurora = node.aurora;
    if (node.noise) out.noise = node.noise;
    applyExportBorders(node, out, exportCtx?.palette);
  }

  if (out.type === 'icon') {
    const ICON_MAP = {
      'chevron-left': 'back',
      'chevron-right': 'arrow-up-right',
      spark: 'sparkles',
      compass: 'find',
      camera: 'flash',
      info: 'alert',
      warning: 'alert',
      error: 'alert',
    };
    const VALID_PROTO_ICONS = new Set([
      'activity', 'add', 'ai', 'alert', 'arrow-left', 'arrow-up-right', 'back', 'bell',
      'bolt', 'book', 'chart', 'check', 'chip', 'clock', 'cpu', 'done', 'external',
      'filter', 'find', 'flash', 'guard', 'heart', 'home', 'layers', 'lightning',
      'magic', 'model', 'ok', 'plus', 'pulse', 'search', 'security', 'settings',
      'shield', 'sliders', 'sparkles', 'stack', 'star', 'trend', 'tune', 'wand', 'zap',
    ]);
    const rawIcon = String(node.icon || 'sparkles').trim();
    const mappedIcon = ICON_MAP[rawIcon] || rawIcon;
    out.icon = VALID_PROTO_ICONS.has(mappedIcon) ? mappedIcon : 'sparkles';
    if (node._resolvedColor) out.color = node._resolvedColor;
    else if (node.color) out.color = node.color;
  }

  if (isTextLike) {
    if (node._resolvedFontFamily || node.fontFamily) out.fontFamily = node._resolvedFontFamily || node.fontFamily;
    if (out.type === 'input') {
      if (node.placeholder !== undefined) out.placeholder = node.placeholder;
      if (node.value !== undefined) out.value = node.value;
      else if (node.text !== undefined) out.value = node.text;
      if (node.multiline) {
        // 完整 RP/1 会按 multiline 降低为原生可编辑 TextArea。
        // native=true 选择完整原生表单出口，不再叠加透明 TextBox 覆盖层。
        out.multiline = true;
        out.native = true;
      }
      if (!node.multiline && Number.isInteger(node.maxLength) && node.maxLength >= 0) out.maxLength = node.maxLength;
      if (node.readOnly) out.readOnly = true;
      if (typeof node.textPaddingX === 'number') out.textPaddingX = Number(node.textPaddingX);
    } else if (node._textMetrics?.truncated) {
      out.text = node._textMetrics.displayText;
    } else if (typeof node.text === 'string' && /^=\s*(?:dataset\.|text\()/.test(node.text)) {
      out.text = node._textMetrics?.displayText ?? node.text;
    } else if (node.text !== undefined) {
      out.text = node.text;
    } else if (Array.isArray(node.spans) && node.spans.length > 0) {
      out.text = node._textMetrics?.text || node.spans.map(s => s?.text ?? '').join('');
    }

    if (node._resolvedColor) out.color = node._resolvedColor;
    else if (node.color) out.color = node.color;

    if (node.fontSize !== undefined) out.fontSize = Number(node.fontSize);
    if (node.fontWeight !== undefined) out.fontWeight = Number(node.fontWeight);
    if (['label', 'paragraph', 'button', 'badge'].includes(out.type)) {
      out.align = nativeTextAlign(node);
      if (node.letterSpacing !== undefined) out.letterSpacing = Number(node.letterSpacing);
      if (node.italic) out.italic = true;
      if (node.underline) out.underline = true;
      if (node.strikethrough) out.strikethrough = true;
      if (typeof node.selected === 'boolean') out.selected = node.selected;
      if (node.disabled) out.disabled = true;
      if (node.selectionGroup) out.selectionGroup = node.selectionGroup;
      if (out.type === 'paragraph' && typeof node.textPaddingX === 'number' && out.padding === undefined) {
        out.padding = Number(node.textPaddingX);
      }      if (node.readOnly) out.readOnly = true;
      if (typeof node.textPaddingX === 'number') out.textPaddingX = Number(node.textPaddingX);
    } else if (node._textMetrics?.truncated) {
      out.text = node._textMetrics.displayText;
    } else if (typeof node.text === 'string' && /^=\s*(?:dataset\.|text\()/.test(node.text)) {
      out.text = node._textMetrics?.displayText ?? node.text;
    } else if (node.text !== undefined) {
      out.text = node.text;
    } else if (Array.isArray(node.spans) && node.spans.length > 0) {
      out.text = node._textMetrics?.text || node.spans.map(s => s?.text ?? '').join('');
    }

    if (node._resolvedColor) out.color = node._resolvedColor;
    else if (node.color) out.color = node.color;

    if (node.fontSize !== undefined) out.fontSize = Number(node.fontSize);
    if (node.fontWeight !== undefined) out.fontWeight = Number(node.fontWeight);
    if (['label', 'paragraph', 'button', 'badge'].includes(out.type)) {
      out.align = nativeTextAlign(node);
      if (node.letterSpacing !== undefined) out.letterSpacing = Number(node.letterSpacing);
      if (node.italic) out.italic = true;
      if (node.underline) out.underline = true;
      if (node.strikethrough) out.strikethrough = true;
      if (typeof node.selected === 'boolean') out.selected = node.selected;
      if (node.disabled) out.disabled = true;
      if (node.selectionGroup) out.selectionGroup = node.selectionGroup;
      if (out.type === 'paragraph' && typeof node.textPaddingX === 'number' && out.padding === undefined) {
        out.padding = Number(node.textPaddingX);
      }
    } else if (node.align || node._inheritedAlign) out.align = node.align || node._inheritedAlign;
    if (['label', 'paragraph'].includes(out.type) && node.lineHeight !== undefined) {
      out.lineHeight = Number(node.lineHeight);
    }
    if (out.type === 'label' && node.wrap !== undefined) {
      out.wrap = Boolean(node.wrap);
    }
  }

  if (nodeEvents(node)) {
    out.on = normalizeExportOn(nodeEvents(node), exportCtx);
  }

  if (Array.isArray(node.children) && node.children.length > 0) {
    out.children = node.children.map(ch => {
      const childCopy = {
        ...ch,
        _relX: (ch._x ?? 0) - (node._x ?? 0),
        _relY: (ch._y ?? 0) - (node._y ?? 0),
      };
      return resolvedTreeToRp1Node(childCopy, pageId, compatEntries, { exportCtx });
    }).filter(Boolean);
  }

  return decorateExportNode(out, node);
}

function prepareStudioExportPages(doc, { projectDir = null } = {}) {
  const snapshotDoc = structuredClone(doc);
  const scene = resolveDocumentScene(snapshotDoc, { projectDir });
  const exportPages = scene.pages.map(pg => ({ ...pg, rootTree: structuredClone(pg.rootTree) }));
  const inlineDatasets = {};
  const inlineOwners = {};
  const collectInline = (node, pageId) => {
    if (node.type === 'repeater') {
      const name = repeaterDatasetName(node);
      if (!snapshotDoc.datasets?.[name]) {
        const inline = repeaterInlineRows(node);
        const rows = inline.length ? inline : (node.rows || []);
        if (inlineDatasets[name] && canonicalJson(inlineDatasets[name].rows) !== canonicalJson(rows)) {
          throw Object.assign(
            new Error(`内联列表数据名称冲突：${inlineOwners[name]}与${pageId}/${node.id}。请为不同列表声明不同dataset/source名称。`),
            { code: 'E_EXPORT_DATASET_COLLISION', nodeId: `${pageId}/${node.id}`, field: 'dataset' }
          );
        }
        inlineDatasets[name] = { rows: structuredClone(rows) };
        inlineOwners[name] = `${pageId}/${node.id}`;
      }
    }
    for (const child of node.children || []) collectInline(child, pageId);
    for (const state of node.states || []) if (state.root) collectInline(state.root, pageId);
    if (node.template) collectInline(node.template, pageId);
  };
  for (const page of exportPages) collectInline(page.rootTree, page.id);
  return { snapshotDoc, scene, exportPages, inlineDatasets };
}

function assembleStudioRp1Spec(snapshotDoc, exportPages, inlineDatasets) {
  const compatEntries = [];
  const resolvedPages = exportPages.map(pgScene => {
    const datasetToRepeaterId = new Map();
    const repeaterKeyById = new Map();
    const datasetRowsByName = new Map();
    let defaultRepeaterId = null;
    const scanRepeaters = nd => {
      if (!nd || typeof nd !== 'object') return;
      if (nd.type === 'repeater') {
        const dsName = repeaterDatasetName(nd);
        if (!datasetToRepeaterId.has(dsName)) datasetToRepeaterId.set(dsName, nd.id);
        repeaterKeyById.set(nd.id, nd.key || 'id');
        if (!defaultRepeaterId) defaultRepeaterId = nd.id;
        if (!datasetRowsByName.has(dsName)) {
          const declared = snapshotDoc.datasets?.[dsName];
          const inline = repeaterInlineRows(nd);
          const rows = Array.isArray(declared) ? declared : (declared?.rows || inline);
          datasetRowsByName.set(dsName, rows);
        }
      }
      for (const ch of nd.children || []) scanRepeaters(ch);
      for (const st of nd.states || []) if (st.root) scanRepeaters(st.root);
    };
    scanRepeaters(pgScene.rootTree);
    const exportCtx = {
      datasetToRepeaterId,
      repeaterKeyById,
      defaultRepeaterId,
      datasetRowsByName,
      palette: { ...(snapshotDoc.palette || {}), ...(snapshotDoc.tokens?.colors || {}) },
    };
    const isPhoneShell = pgScene.rootTree?.type === 'phone-shell';
    const authored = snapshotDoc.pages.find(page => page.id === pgScene.id);
    const pageEvents = normalizeExportOn(authored?.on, exportCtx);
    return {
      id: pgScene.id,
      name: pgScene.name,
      ...(pgScene.device ? { device: pgScene.device } : {}),
      ...(isPhoneShell ? {} : { canvas: { w: pgScene.board.screenW, h: pgScene.board.screenH } }),
      ...(authored?.domain ? {domain:authored.domain} : {}),
      ...(authored?.folder!==undefined ? {folder:structuredClone(authored.folder)} : {}),
      ...(authored?.nativeViewer ? {nativeViewer:structuredClone(authored.nativeViewer)} : {}),
      ...(authored?.alignment ? {alignment:authored.alignment} : {}),
      ...(authored?.canvasRoot===true ? { canvasRoot:true } : {}),
      ...(authored?.anonymousStatic===true ? { anonymousStatic:true } : {}),
      ...(pageEvents ? { on: pageEvents } : {}),
      ...(authored?.bindings ? { bindings: structuredClone(authored.bindings) } : {}),
      ...(authored?.views ? { views: structuredClone(authored.views) } : {}),
      root: resolvedTreeToRp1Node(pgScene.rootTree, pgScene.id, compatEntries, { exportCtx }),
    };
  });

  const cleanPalette = {};
  for (const [k, v] of Object.entries(snapshotDoc.palette || snapshotDoc.tokens?.colors || {})) {
    if (typeof v === 'string' && /^#[0-9A-Fa-f]{6}/.test(v)) {
      cleanPalette[k] = v.slice(0, 7);
    }
  }

  const cleanDatasets = {};
  for (const [dsName, dsVal] of Object.entries({ ...inlineDatasets, ...(snapshotDoc.datasets || {}) })) {
    const rawRows = Array.isArray(dsVal) ? dsVal : (dsVal?.rows || []);
    if (!rawRows.length) continue; // compiler cannot infer a model for empty rows; emitting one fails compile
    cleanDatasets[dsName] = {
      ...(typeof dsVal?.shared==='boolean'?{shared:dsVal.shared}:{}),
      rows: rawRows.map(r => {
        const rowOut = {};
        for (const [rk, rv] of Object.entries(r || {})) {
          if (!rk.startsWith('_')) rowOut[rk] = rv;
        }
        return rowOut;
      }),
    };
  }

  const RP1_THEMES = new Set(['enterprise-light', 'modern-dark', 'cobalt-pro', 'mobile-lowfi', 'mobile-hifi', 'aurora-glass', 'editorial-warm', 'cyber-neon']);
  const exportSpec = {
    language: 'rp/1',
    target: snapshotDoc.target || 9,
    name: snapshotDoc.name,
    domain: ['mobile', 'web', 'doc', 'test'].includes(snapshotDoc.domain) ? snapshotDoc.domain : 'mobile',
    theme: RP1_THEMES.has(snapshotDoc.theme) ? snapshotDoc.theme : 'mobile-hifi',
    palette: cleanPalette,
    ...(Object.keys(snapshotDoc.variables || {}).length ? { variables: structuredClone(snapshotDoc.variables) } : {}),
    ...(Object.keys(snapshotDoc.computed || {}).length ? { computed: structuredClone(snapshotDoc.computed) } : {}),
    ...(Object.keys(snapshotDoc.views || {}).length ? { views: structuredClone(snapshotDoc.views) } : {}),
    ...(Object.keys(cleanDatasets).length ? { datasets: cleanDatasets } : {}),
    pages: resolvedPages,
  };
  return { compatEntries, cleanPalette, exportSpec };
}

function assertDesignRequirements(lineage, pages) {
  const nodesForPage = new Map(pages.map(page => {
    const nodes=[];
    const walk=node=>{
      if(!node)return;
      nodes.push(node);
      for(const child of node.children??[])walk(child);
      for(const state of node.states??[])walk(state.root);
      walk(node.template);
    };
    walk(page.root);
    return [page.id,nodes];
  }));
  for(const wanted of lineage.requiredNative??[]){
    const found=[...nodesForPage].some(([page,nodes])=>(!wanted.page||page===wanted.page)
      && nodes.some(n=>(n.type==='box'&&n.tableColumns?'table':n.type==='input'&&n.multiline?'textarea':n.type)===wanted.type
        && (!wanted.target||n.id===wanted.target)));
    if(!found) throw Object.assign(Error('A required native widget was removed: '+wanted.type
      +(wanted.target?' '+wanted.target:'')+'; export did not overwrite an existing file.'),{code:'E_DESIGN_REQUIRED_NATIVE'});
  }
}

export function buildStudioRp1Spec(doc, { projectDir = null } = {}) {
  const { snapshotDoc, scene, exportPages, inlineDatasets } = prepareStudioExportPages(doc, { projectDir });
  const lineage=snapshotDoc.sourceMeta?.designLineage;
  if(lineage?.draftSha256&&projectDir){
    assertDesignRequirements(lineage,snapshotDoc.pages);
    copyDesignProvenance(projectDir,null,lineage.draftSha256);
  }
  const { compatEntries, cleanPalette, exportSpec } = assembleStudioRp1Spec(snapshotDoc, exportPages, inlineDatasets);
  return { snapshotDoc, scene, exportPages, compatEntries, cleanPalette, exportSpec };
}

export async function exportStudioDocumentToRp1(doc, { projectDir = null, outRp1Path = null } = {}) {
  const absOutRp1 = outRp1Path ? resolve(outRp1Path) : null;
  if (absOutRp1) assertNotProtected(absOutRp1);
  const { snapshotDoc, scene, exportSpec, compatEntries } = buildStudioRp1Spec(doc, { projectDir });
  applyNativeStatePass(exportSpec);
  if (projectDir) {
    const resolveAssets = node => {
      if (!node) return;
      if (node.type === 'image' && typeof node.src === 'string' && !isAbsolute(node.src)) {
        const image = resolve(projectDir, node.src);
        if (existsSync(image)) {
          assertNotProtected(image);
          node.src = image;
        }
      }
      for (const child of node.children || []) resolveAssets(child);
      for (const state of node.states || []) resolveAssets(state.root);
      resolveAssets(node.template);
    };
    for (const page of exportSpec.pages) resolveAssets(page.root);
  }
  const proc = spawnPythonSync(['-B', '-c', `
import json, sys
sys.path.insert(0, sys.argv[1])
from rp_dsl import spec_to_dsl
spec = json.loads(sys.stdin.read())
sys.stdout.write(spec_to_dsl(spec))
`, join(ROOT, 'scripts')], {
    input: JSON.stringify(exportSpec),
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    throw Object.assign(new Error(`Studio 导出 .rp1 失败：${proc.stderr || proc.stdout || proc.error?.message}`), { code: 'E_EXPORT_RP1_FAILED' });
  }
  const rp1Text = proc.stdout;
  const stage = mkdtempSync(join(tmpdir(), 'zee-studio-source-roundtrip-'));
  let roundtrip;
  try {
    const path = join(stage, 'exported.rp1');
    writeFileSync(path, rp1Text, 'utf8');
    const audit = compilePrototype(path, stage, { strictAudit: true, skipPreviews: true });
    roundtrip = { vectors: verifySourcePaths(scene, stage), structuralOk: audit.structural_ok, aestheticOk: audit.aesthetic_ok,
      warningCount: audit.warnings?.length ?? 0, warnings: (audit.warnings ?? []).slice(0, 5) };
  } catch (error) {
    roundtrip = { structuralOk: false, aestheticOk: false, message: error.message };
  } finally { rmSync(stage, { recursive: true, force: true }); }
  const strictClean = roundtrip.structuralOk && roundtrip.aestheticOk && roundtrip.warningCount === 0
    && roundtrip.vectors.expected === roundtrip.vectors.preserved && !compatEntries.some(e => e.classification === 'unsupported');
  if (absOutRp1) {
    mkdirSync(dirname(absOutRp1), { recursive: true });
    writeFileSync(absOutRp1, rp1Text, 'utf8');
  }
  return {
    ok: true,
    format: 'rp1',
    outRp1Path: absOutRp1,
    rp1Text,
    pageCount: exportSpec.pages.length,
    revision: snapshotDoc.revision,
    contentHash: snapshotDoc.contentHash,
    compatSummary: { entriesCount: compatEntries.length },
    roundtripContract: strictClean ? 'bidirectional-strict-clean' : 'strict-audit-findings',
    roundtrip,
    nextAction: { tool: 'generate_prototype',
      arguments: { source: absOutRp1 ?? '<导出的 RP/1 文件路径>', output: 'studio-roundtrip.rp', strictAudit: true } },
  };
}

export const unsupportedNativeDesignEntries=entries=>entries.filter(e=>e.classification==='unsupported' &&
  /^(?:repeater\.|event\b|interaction|on\b|native\b|input\.multiline)/.test(e.feature??''));

export async function exportStudioDocumentToRp(doc, { projectDir = null, outRpPath, outReportPath = null, overwrite } = {}) {
  if (!outRpPath) {
    throw Object.assign(new Error('outRpPath is required'), { code: 'E_EXPORT_PATH_REQUIRED' });
  }
  const absOutRp = resolve(outRpPath);
  assertNotProtected(absOutRp);
  const dest = {
    source:absOutRp+'.source',
    baseline:absOutRp+'.baseline.json',
    effects:absOutRp+'.effects',
    report:outReportPath ? resolve(outReportPath) : join(dirname(absOutRp),basename(absOutRp,'.rp')+'.compatibility-report.json'),
    rp:absOutRp,
  };
  const importOrigin = doc.sourceMeta?.nativeImport && doc.sourceMeta.originalSourcePath;
  if (importOrigin) {
    const originalStat = statSync(importOrigin, { throwIfNoEntry:false });
    for (const output of Object.values(dest)) {
      const target = statSync(output, { throwIfNoEntry:false });
      if (overlappingOutputs(output,importOrigin) || originalStat && target
          && originalStat.dev === target.dev && originalStat.ino === target.ino)
        throw Object.assign(new Error('原始 .rp 不可被重建覆盖。请另存新的 .rp，原始文件保留完整原生功能。'),
          { code:'E_EXPORT_IMPORT_ORIGINAL' });
    }
  }
  const draft = doc.sourceMeta?.designLineage?.draftSha256;
  if (projectDir && [dest.source,dest.effects].some(dir=>overlappingOutputs(dir,join(projectDir,'document.json'))))
    throw conflict(projectDir,'导出目录与 Studio 工程重叠');
  return withPublication(dest, staged => buildStudioExport(doc,projectDir,staged,dest), () => {
    if (overwrite === false) {
      const existing = Object.values(dest).find(path => existsSync(path));
      if (existing) throw conflict(existing);
    }
    if (draft && overwrite !== true && existsSync(dest.rp) && !existsSync(dest.source))
      throw conflict(dest.rp,'无法确认旧文件的设计来源，请另存或明确允许覆盖');
    if (existsSync(dest.source)) {
      const previous = join(dest.source,'frozen-design.json');
      if (!existsSync(join(dest.source,'source.json'))) throw conflict(dest.source,'目标不是原型源码目录');
      if (overwrite !== true && (draft || existsSync(previous))) {
        if (!draft || !existsSync(previous) || JSON.parse(readFileSync(previous,'utf8')).draftSha256 !== draft)
          throw conflict(dest.source,'冻结原稿不同，请另存或明确允许覆盖');
      }
    }
  }, {optional:['effects']});
}

async function buildStudioExport(doc,projectDir,staged,dest) {
  const absOutRp = staged.rp;
  // Lock snapshot of document at current revision
  const { snapshotDoc, scene, exportPages, inlineDatasets } = prepareStudioExportPages(doc, { projectDir });
  const lineage=snapshotDoc.sourceMeta?.designLineage;
  if(lineage?.draftSha256){
    assertDesignRequirements(lineage,snapshotDoc.pages);
    copyDesignProvenance(projectDir,null,lineage.draftSha256);
  }

  const workDir = mkdtempSync(join(tmpdir(), 'zee-studio-export-'));
  try {
    const effectAssets = await rasterizeStudioPaint(exportPages, { workDir, projectDir, colors: snapshotDoc.tokens?.colors || snapshotDoc.palette || {} });
    const { compatEntries, cleanPalette, exportSpec } = assembleStudioRp1Spec(snapshotDoc, exportPages, inlineDatasets);
    if(snapshotDoc.sourceMeta?.authoringRoute==='html-native-design'){
      const findings=unsupportedNativeDesignEntries(compatEntries);
      if(findings.length)throw Object.assign(Error('混合设计不能保真导出所声明的原生功能；请调整声明或选择完整 RP/1。'),
        {code:'E_DESIGN_NATIVE_COMPATIBILITY',diagnostics:findings});
    }
    const { crossPageTextState, pageWidgetState } = applyNativeStatePass(exportSpec);

    // Copy project assets into workDir/assets so proto.py compile can package them
    const workAssetsDir = join(workDir, 'assets');
    mkdirSync(workAssetsDir, { recursive: true });
    if (projectDir && existsSync(join(projectDir, 'assets'))) {
      for (const fname of readdirSync(join(projectDir, 'assets'))) {
        const srcAsset = join(projectDir, 'assets', fname);
        const destAsset = join(workAssetsDir, fname);
        try {
          copyFileSync(srcAsset, destAsset);
        } catch {}
      }
    }
    for (const [relKey, entry] of Object.entries(snapshotDoc.assetsManifest || {})) {
      const destAsset = join(workDir, relKey);
      if (!existsSync(destAsset)) {
        const orig = entry?.originalSource || entry?.originalSrc;
        if (orig && existsSync(orig)) {
          mkdirSync(dirname(destAsset), { recursive: true });
          copyFileSync(orig, destAsset);
        }
      }
    }

    const specPath = join(workDir, 'export-spec.json');
    writeFileSync(specPath, JSON.stringify(exportSpec, null, 2), 'utf8');

    const bundleDir = join(workDir, 'bundle');
    // Studio's separately version-bound screenshot route renders the editable
    // document a user sees. Native export uses the compile plan and audits,
    // never the compiler's temporary PNGs (including the contact sheets).
    const invocation = pythonInvocation([join(ROOT, 'scripts/proto.py'), 'compile', '--spec', specPath, '--out-dir', bundleDir, '--skip-previews']);
    const compileProc = await new Promise(resolveProc => {
      const child = spawn(invocation.command, invocation.args, { stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('close', status => resolveProc({ status, stdout, stderr }));
      child.on('error', err => resolveProc({ status: 1, stdout, stderr: err.message }));
    });
    const planPath = join(bundleDir, 'compile-plan.json');
    if (compileProc.status !== 0 && !existsSync(planPath)) {
      throw Object.assign(
        new Error(`proto.py compile failed: ${compileProc.stderr || compileProc.stdout}`),
        { code: 'E_EXPORT_COMPILE_FAILED' }
      );
    }

    const sourceDir = `${absOutRp}.source`;
    const sourcePath = join(sourceDir, 'source.json');
    const studioSourcePath=join(sourceDir,'studio-document.json');
    assertNotProtected(sourcePath);
    mkdirSync(sourceDir, { recursive: true });
    const copyDirectory = (source, target) => {
      mkdirSync(target, { recursive: true });
      for (const entry of readdirSync(source, { withFileTypes: true })) {
        const from = join(source, entry.name);
        const to = join(target, entry.name);
        if (entry.isDirectory()) copyDirectory(from, to);
        else if (entry.isFile()) copyFileSync(from, to);
      }
    };
    copyDirectory(workAssetsDir, join(sourceDir, 'assets'));
    copyFileSync(specPath, sourcePath);
    if(lineage?.draftSha256)copyDesignProvenance(projectDir,sourceDir,lineage.draftSha256);
    const studioSourceBytes=JSON.stringify(snapshotDoc,null,2)+'\n';
    writeFileSync(studioSourcePath,studioSourceBytes);
    const compiledPlan = JSON.parse(readFileSync(planPath,'utf8'));
    const canvasRoots = new Set(compiledPlan.pages.flatMap(stage=>stage.canvasRootId?[stage.canvasRootId]:[]));
    if (snapshotDoc.sourceMeta?.nativeImport) {
      for (const [index,page] of exportSpec.pages.entries()) {
        const {children,...root} = page.root;
        const stage = compiledPlan.pages?.[index];
        if (!stage || stage.canvasRootId || root.id!=='native_root' || root.type!=='box' || !children?.length ||
            root.fill!=='#FFFFFF' || Object.keys(root).some(k=>!['id','type','x','y','w','h','layout','padding','gap','fill'].includes(k))) continue;
        const symbol = compiledPlan.sourceMap.find(s=>s.id===page.id+'/'+root.id);
        if (!symbol || JSON.stringify(stage.interactions ?? []).includes(symbol.name)) continue;
        stage.canvasRoot = symbol.nativeName ?? symbol.name;
        canvasRoots.add(symbol.id);
      }
    }
    let nativeIdentity;
    const buildRes = buildInteractiveRp(planPath, absOutRp, { sourcePath, compiledPlan,
      captureNativeSummary: value => { nativeIdentity = value; } });

    // Patch native AxRun.Family and multi-run RichTextBlock spans.
    // Native record/widget identities stay fixed through typography and
    // rich text writes. Carry the assembler's readback forward, and keep
    // the final independent parse below for post-patch structure and counts.
    const typographyAlignment = patchAndVerifyRpTypography(absOutRp, scene, buildRes.sourceMap, nativeIdentity);
    const richTextAlignment = patchAndVerifyRpRichTextSpans(absOutRp, exportPages, buildRes, nativeIdentity, cleanPalette);
    // Typography & rich text patching are part of generation, not a later native user edit.
    const finalBytes = readFileSync(absOutRp), baselinePath = `${absOutRp}.baseline.json`;
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
    baseline.outputRp = dest.rp;
    baseline.sourcePath = join(dest.source,'source.json');
    Object.assign(buildRes,{outputRp:dest.rp,baselinePath:dest.baseline});
    baseline.rpSha256 = sha256(finalBytes);
    baseline.baseRpBase64 = finalBytes.toString('base64');
    baseline.studioOrigin={documentId:snapshotDoc.documentId,revision:snapshotDoc.revision,contentHash:snapshotDoc.contentHash,sourceFile:`${basename(sourceDir)}/studio-document.json`,sha256:sha256(studioSourceBytes)};
    writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + '\n');
    buildRes.rpSha256 = baseline.rpSha256;

    // Read back the generated .rp and run structural & geometry alignment verification
    const rpSummary = readRp(finalBytes, { path: absOutRp, includeMasterWidgets: true, includeVectors: true,
      includeLayout: buildRes.sourceMap.some(s=>['canvas-paint-alias','local-paint-alias'].includes(s.nativeRole)) });
    const vectorAlignment = verifyRpVectors(scene, rpSummary, buildRes.sourceMap);

    const geometryAlignment = verifyRpGeometry(scene,rpSummary,buildRes.sourceMap,canvasRoots);
    const imported = snapshotDoc.sourceMeta?.nativeImport;
    const importLossCount = imported?.issueCount ?? imported?.issues?.length ?? 0;
    const importComplete = imported?.status !== 'partial' && !importLossCount && !imported?.proxyWidgets;
    const counts = {
      'native-editable': compatEntries.filter(e => e.classification === 'native-editable').length,
      'rasterized-effect': compatEntries.filter(e => e.classification === 'rasterized-effect').length,
      unsupported: compatEntries.filter(e => e.classification === 'unsupported').length,
    };

    const unparseable = rpSummary.records?.unparseable ?? 0;
    const danglingRefs = rpSummary.counts?.danglingRefs ?? 0;
    const problems = Array.isArray(rpSummary.problems) ? rpSummary.problems.length : (rpSummary.problems ?? 0);
    const threeZerosPassed = unparseable === 0 && danglingRefs === 0 && problems === 0;
    const interactionAudit = summarizeInteractionSources(rpSummary, { crossPageTextState, pageWidgetState });

    const validationPassed = threeZerosPassed && importComplete && counts.unsupported===0
      && geometryAlignment.passed99PercentWithin1Px && typographyAlignment.allFontsPreserved
      && richTextAlignment.allSpansPreserved && vectorAlignment.allVectorsPreserved;
    const report = {
      schemaVersion: 1,
      documentId: snapshotDoc.documentId,
      exportedRevision: snapshotDoc.revision,
      contentHash: snapshotDoc.contentHash,
      studioOrigin:baseline.studioOrigin,
      ...(snapshotDoc.sourceMeta?.nativeImport ? { inputNativeReconstruction:snapshotDoc.sourceMeta.nativeImport } : {}),
      exporterVersion: EXPORTER_VERSION,
      exportedAt: new Date().toISOString(),
      outRpPath: dest.rp,
      threeZerosPassed,
      summary: {
        pageCount: rpSummary.pages?.length ?? 0,
        widgetCount: rpSummary.counts?.widgets ?? 0,
        unparseable,
        danglingRefs,
        problems,
        threeZerosPassed, validationPassed, importComplete, importLossCount,
      },
      geometryAlignment,
      typographyAlignment,
      richTextAlignment,
      vectorAlignment,
      componentExportSummary: {
        totalComponentInstances: compatEntries.filter(e => Boolean(e.componentExportMode)).length,
        expandedEditableInstances: compatEntries.filter(e => e.componentExportMode === 'expanded-editable-instance').length,
        nativeComponents: compatEntries.filter(e => e.componentExportMode === 'native-component').length,
        rasterizedComponentInstances: 0,
      },
      compatibilityCounts: counts,
      interactionSources: interactionAudit.sources,
      crossPageTextState,
      pageWidgetState,
      interactionCounts: {
        ...interactionAudit.counts,
        rpSummary: { interactions: rpSummary.counts?.interactions ?? null, actions: rpSummary.counts?.actions ?? null },
        matchesRpSummary: interactionAudit.counts.pageLevel.interactions === (rpSummary.counts?.interactions ?? null)
          && interactionAudit.counts.pageLevel.actions === (rpSummary.counts?.actions ?? null),
      },
      wholePageRasterized: false,
      editableTextRasterized: false,
      interactiveContainerRasterized: false,
      entries: compatEntries,
      effectAssets,
      fontDiagnostics: scene.fontDiagnostics,
      assetDiagnostics: scene.assetDiagnostics,
    };

    if (!threeZerosPassed) throw Object.assign(new Error('原生结构校验失败，未发布'), {code:'E_EXPORT_STRUCTURE',report});
    if (effectAssets.length) {
      const effectsDir = `${absOutRp}.effects`;
      mkdirSync(effectsDir, { recursive: true });
      for (const asset of effectAssets) copyFileSync(join(workDir, asset.src), join(effectsDir, basename(asset.src)));
      report.effectAssetsDirectory = dest.effects;
    }
    writeFileSync(staged.report, JSON.stringify(report, null, 2), 'utf8');

    return {
      ok: true,
      threeZerosPassed, validationPassed,
      outRpPath: dest.rp,
      sourcePath:baseline.sourcePath,
      studioSourcePath:join(dest.source,'studio-document.json'),
      reportPath:dest.report,
      buildResult: buildRes,
      report,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
