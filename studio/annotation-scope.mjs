import { createHash } from 'node:crypto';
import { buildNodeIndex, canonicalJson } from './document.mjs';
import { diffDocuments } from './document-diff.mjs';
import { StudioDocumentStore } from './commands.mjs';
import { isRustRendererAvailable, renderPageOrCropWithRust } from './rust-renderer.mjs';

export function requireNote(ok, message, code = 'E_ANNOTATION') {
  if (!ok) throw Object.assign(new Error(message), { code });
}
export function textOf(value, max = 4000) {
  requireNote(typeof value === 'string' && value.trim() && value.length <= max, '内容不能为空或超过 ' + max + ' 字');
  return value.trim();
}

export function scopeOf(studio, { pageId, nodeIds }) {
  const page = studio.scene.pages.find((p) => p.id === pageId);
  requireNote(page && Array.isArray(nodeIds) && nodeIds.length && nodeIds.length <= 200, '请选择同一画板内的 1–200 个图层');
  const index = buildNodeIndex(studio.store.doc);
  const source = studio.store.doc.pages.find((p) => p.id === pageId);
  const entries = [...new Set(nodeIds)].map((id) => {
    const entry = typeof id === 'string' && (index.byScopedId.get(id) || index.byScopedId.get(pageId + '/' + id));
    requireNote(
      entry && entry.pageId === pageId && entry.activeInPanel,
      '目标已失效或为受控实例，请选择其源图层',
      'E_ANNOTATION_TARGET',
    );
    return entry;
  });
  const wanted = new Set(entries.map((e) => e.node)),
    paths = [];
  function visit(node, path, locked = false) {
    if (wanted.has(node)) {
      requireNote(!locked && !node.locked, '所选图层已锁定');
      paths.push(path);
    }
    for (const child of node.children || []) visit(child, [...path, 'children', child.id], locked || node.locked);
    for (const state of node.states || [])
      if (state.root) visit(state.root, [...path, 'states', state.id, 'root'], locked || node.locked);
    if (node.template) visit(node.template, [...path, 'template'], locked || node.locked);
  }
  visit(source.root, ['pages', pageId, 'root']);
  requireNote(paths.length === entries.length, '无法定位全部源图层');
  const byId = new Map(page.nodes.map((n) => [n.scopedId, n]));
  const nodes = entries.map((e) => byId.get(e.scopedId));
  requireNote(nodes.every(Boolean), '目标已离开当前画板或面板状态');
  const signature = createHash('sha256')
    .update(canonicalJson(entries.map((e) => [e.scopedId, e.parentId, e.node])))
    .digest('hex');
  return { entries, nodes, page, selectionGuard: { paths }, signature, index };
}

function bounds(nodes) {
  const x = Math.min(...nodes.map((n) => n.x)),
    y = Math.min(...nodes.map((n) => n.y));
  return { x, y, w: Math.max(1, ...nodes.map((n) => n.x + n.w - x)), h: Math.max(1, ...nodes.map((n) => n.y + n.h - y)) };
}
export function makeAnchor(scope, body) {
  const rect = bounds(scope.nodes);
  const kind = body.kind || 'pin';
  requireNote(['pin', 'region', 'arrow', 'chat'].includes(kind), '批注类型无效');
  const point = (p, def) => {
    if (!p) return def;
    requireNote(
      [p.x, p.y].every((n) => Number.isFinite(n) && Math.abs(n) < 1e6),
      '批注位置无效',
    );
    return { u: (p.x - rect.x) / rect.w, v: (p.y - rect.y) / rect.h };
  };
  return { kind, from: point(body.from, { u: 1, v: 0 }), to: point(body.to, null) };
}

function describe(entry) {
  if (!entry) return null;
  const { children, states, template, ...properties } = entry;
  return {
    ...properties,
    children: children?.slice(0, 40).map((c) => ({ id: c.id, type: c.type, text: c.text, x: c.x, y: c.y, w: c.w, h: c.h })),
  };
}

function collectPageLinks(root, pageId, pageIds) {
  const targets = new Set();
  let nodeCount = 0;
  const visitActions = (value) => {
    if (!value) return;
    if (Array.isArray(value)) {
      for (const act of value) {
        const kind = act?.type || act?.action;
        if (['link', 'openPage', 'navigate', 'open-link', 'goto'].includes(kind)) {
          const to = act.page || act.pageId || act.target || act.to;
          if (typeof to === 'string' && to !== pageId && pageIds.has(to)) targets.add(to);
        }
      }
    } else if (Array.isArray(value?.cases)) {
      for (const c of value.cases) visitActions(c?.actions);
    }
  };
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    nodeCount++;
    if (n.on && typeof n.on === 'object') {
      for (const spec of Object.values(n.on)) visitActions(spec);
    }
    for (const c of n.children || []) walk(c);
    for (const st of n.states || []) if (st?.root) walk(st.root);
    if (n.template) walk(n.template);
  };
  walk(root);
  return { nodeCount, linksTo: [...targets] };
}

export function buildGlobalContext(studio, note, scope) {
  const doc = studio.store.doc;
  const scopeMode = note.scopeMode || 'selection';
  const pageIds = new Set((doc.pages || []).map((p) => p.id));
  const siteMap = (doc.pages || []).slice(0, 80).map((p) => {
    const { nodeCount, linksTo } = collectPageLinks(p.root, p.id, pageIds);
    return {
      id: p.id,
      name: p.name || p.id,
      domain: p.domain || doc.domain || 'mobile',
      w: p.canvas?.w ?? p.root?.w ?? null,
      h: p.canvas?.h ?? p.root?.h ?? null,
      nodeCount,
      linksTo,
    };
  });

  const fills = new Map();
  const textColors = new Map();
  const currentPageOutline = [];
  for (const node of scope.page.nodes || []) {
    if (node.visible === false || node.type === 'phone-shell') continue;
    if (typeof node.fill === 'string' && /^#[0-9a-f]{3,8}$/i.test(node.fill) && node.fill.toLowerCase() !== '#ffffff00') {
      const k = node.fill.toUpperCase();
      fills.set(k, (fills.get(k) || 0) + 1);
    }
    if (typeof node.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(node.color)) {
      const k = node.color.toUpperCase();
      textColors.set(k, (textColors.get(k) || 0) + 1);
    }
    if (currentPageOutline.length < 120) {
      currentPageOutline.push({
        scopedId: node.scopedId,
        type: node.type,
        ...(node.name && node.name !== node.id ? { name: node.name } : {}),
        ...(node.text ? { text: String(node.text).slice(0, 48) } : {}),
        ...(node.fill ? { fill: node.fill } : {}),
        ...(node.color ? { color: node.color } : {}),
        ...(node.fontSize ? { fontSize: node.fontSize } : {}),
        x: Math.round(node.x),
        y: Math.round(node.y),
        w: Math.round(node.w),
        h: Math.round(node.h),
        ...(node.on?.click ? { hasClick: true } : {}),
      });
    }
  }
  const topEntries = (map, limit) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([color, count]) => ({ color, count }));

  const commandGuide = {
    setText: '{type:"setText", pageId?, nodeId:"page/id", text:"新文案"}',
    setProperties: '{type:"setProperties", pageId?, nodeId:"page/id", properties:{fill:"背景色", color:"文字色", stroke:"描边色", strokeWidth, radius, fontSize, fontWeight, opacity, padding, gap}}',
    moveNode: '{type:"moveNode", pageId?, nodeId:"page/id", x, y}',
    resizeNode: '{type:"resizeNode", pageId?, nodeId:"page/id", w, h}',
    addNode: '{type:"addNode", pageId?, parentId:"page/parent", node:{id, type, ...}}',
    deleteNode: '{type:"deleteNode", pageId?, nodeId:"page/id"}',
    setLayout: '{type:"setLayout", pageId?, nodeId:"page/id", layout:{...}}',
    setInteraction: '{type:"setInteraction", pageId?, nodeId:"page/id", event:"click", actions:[...]}',
    ...(scopeMode === 'project'
      ? {
          crossPage: '可在单条命令传 pageId 指定任意页面同时修改多页，一次事务原子提交。',
          setToken: '{type:"setToken", name:"primary", value:"#0E7490"}',
          setTokens: '{type:"setTokens", tokens:{colors:{...}}}',
          bindToken: '{type:"bindToken", pageId?, nodeId:"page/id", prop:"fill", token:"primary"}',
          setVariable: '{type:"setVariable", name:"varName", value:...}',
        }
      : {}),
  };

  return {
    project: {
      name: doc.name || doc.documentId,
      documentId: doc.documentId,
      pageCount: (doc.pages || []).length,
      currentPageId: note.pageId,
      currentPageName: scope.page.name || note.pageId,
      studioUrl: studio.url || null,
    },
    designSystem: {
      tokens: doc.tokens || null,
      palette: doc.palette || null,
      variables: doc.variables || null,
    },
    siteMap,
    currentPageOutline,
    paletteInUse: {
      fills: topEntries(fills, 12),
      textColors: topEntries(textColors, 10),
    },
    commandGuide,
  };
}

export function packetFor(studio, note, scope) {
  const doc = studio.store.doc,
    rect = bounds(scope.nodes);
  const scopeMode = note.scopeMode || 'selection';
  // A page or section needs the child IDs too. Cap context even on very large boards.
  const children = [],
    roots = new Set(scope.entries.map((e) => e.scopedId));
  const paths = scope.entries.map((e) => e.path + '/');
  for (const node of scope.page.nodes) {
    const e = scope.index.byScopedId.get(node.scopedId);
    if (!e || roots.has(e.scopedId) || !e.activeInPanel || !paths.some((path) => e.path.startsWith(path))) continue;
    children.push({
      nodeId: e.scopedId,
      parentId: e.parentId,
      type: e.node.type,
      text: e.node.text?.slice?.(0, 140),
      x: node.x,
      y: node.y,
      w: node.w,
      h: node.h,
      locked: !!e.node.locked,
    });
    if (children.length >= 160) break;
  }
  const position = (p) => p && { x: rect.x + p.u * rect.w, y: rect.y + p.v * rect.h };
  const scopeHint =
    scopeMode === 'project'
      ? '当前允许跨页/全站修改（可使用命令中的 pageId 修改任意未锁定页面，或使用 setToken/setTokens/bindToken/setVariable）。'
      : scopeMode === 'page'
        ? '当前允许修改当前画板内任意未锁定图层（参考 globalContext.currentPageOutline）。'
        : '仅可修改 writable 中的源节点与子树。需要扩大到整页或跨页请回复说明并提醒用户切换范围。';
  const imageHint =
    scopeMode === 'selection' && note.anchor?.kind !== 'chat'
      ? '附图说明：第 1 张为整页全貌（红框标出当前选区位置），第 2 张为选区高清特写。'
      : '附图说明：第 1 张为当前画板整页全貌。';

  return {
    scopeMode,
    globalContext: buildGlobalContext(studio, note, scope),
    descendants: children,
    from: position(note.anchor.from),
    to: position(note.anchor.to),
    id: note.id,
    documentId: doc.documentId,
    pageId: note.pageId,
    baseRevision: note.baseRevision,
    contentHash: note.contentHash,
    instruction: note.text,
    discussion: note.messages.slice(-12),
    anchor: note.anchor,
    rect,
    previousProposal: note.proposal?.commands,
    writable: scope.entries.map((e) => ({ nodeId: e.scopedId, source: describe(e.node), parent: describe(e.parent) })),
    tokens: doc.tokens?.colors || doc.palette,
    instructions: [
      scopeHint,
      imageHint,
      '背景色用 fill，文字色用 color。请提交相对原稿的完整 commands，禁止直接写入主稿；实时接力/MCP 模式下用 studio_operations(action="annotations",note={action:"propose",id,baseRevision,commands,message}) 提交。',
    ].join('\n'),
  };
}

export function isSubtreeFresh(studio, note) {
  if (!note?.targetHash) return false;
  try {
    return scopeOf(studio, note).signature === note.targetHash;
  } catch {
    return false;
  }
}

// Classic screenshots are the fidelity baseline. The optional native renderer
// is experimental and must not silently change the images or repair decisions
// in ordinary annotation workflows simply because its executable is installed.
function experimentalRustCaptureEnabled() {
  return process.env.ZEE_STUDIO_EXPERIMENTAL_RUST_CAPTURE === '1' && isRustRendererAvailable();
}

export async function auditProposalWithRust(studio, page, focusNodeIds = null, region = null) {
  if (!experimentalRustCaptureEnabled() || !page) return null;
  try {
    const res = await renderPageOrCropWithRust({
      page,
      projectDir: studio.projectDir,
      dpr: 1,
      region,
      focusNodeIds,
      includeBase64: Boolean(region),
    });
    return {
      engine: res.engine,
      renderMs: res.renderMs,
      errorCount: res.audit?.errorCount ?? 0,
      warnCount: res.audit?.warnCount ?? 0,
      issues: res.audit?.issues ?? [],
      afterCropBase64: region ? res.base64 : null,
    };
  } catch {
    return null;
  }
}

export async function pageOverviewFor(studio, note, scope) {
  const board = scope.page.board;
  const screenW = Math.max(1, Math.round(board.screenW));
  const maxH = Math.max(1, Math.floor(4500000 / screenW));
  const screenH = Math.max(1, Math.min(Math.round(board.screenH), maxH));
  const scopeMode = note.scopeMode || 'selection';
  const showHighlight = scopeMode === 'selection' && note.anchor?.kind !== 'chat';
  const selection = bounds(scope.nodes);
  const endpoint = (p) => ({ x: selection.x + p.u * selection.w, y: selection.y + p.v * selection.h, w: 0, h: 0 });
  const arrow = showHighlight && note.anchor?.kind === 'arrow' && note.anchor?.to ? [endpoint(note.anchor.from), endpoint(note.anchor.to)] : [];
  const region = {
    x: 0,
    y: 0,
    w: screenW,
    h: screenH,
    highlight: showHighlight
      ? {
          selection,
          arrow,
          label: scope.entries.length === 1 ? scope.entries[0].scopedId : scope.entries.length + ' layers',
        }
      : null,
  };
  if (experimentalRustCaptureEnabled()) {
    try {
      const rustShot = await renderPageOrCropWithRust({
        page: scope.page,
        projectDir: studio.projectDir,
        dpr: 1,
        region,
        includeBase64: true,
      });
      if (rustShot.base64 && ((studio.store.doc.contentHash === note.contentHash && studio.store.appliedRevision === note.baseRevision) || isSubtreeFresh(studio, note))) {
        return rustShot.base64;
      }
    } catch {
      // Fall through to CDP fallback below.
    }
  }
  const shot = await studio.captureScreenshot({
    pageId: note.pageId,
    revision: note.baseRevision,
    region,
    dpr: 1,
  });
  requireNote(
    shot.contentHash === note.contentHash && shot.renderedRevision === note.baseRevision,
    '截图时原稿已改变',
    'E_STALE_REVISION',
  );
  return shot.base64;
}

export async function cropFor(studio, note, scope) {
  const board = scope.page.board;
  const selection = bounds(scope.nodes);
  const endpoint = (p) => ({ x: selection.x + p.u * selection.w, y: selection.y + p.v * selection.h, w: 0, h: 0 });
  const arrow = note.anchor.kind === 'arrow' && note.anchor.to ? [endpoint(note.anchor.from), endpoint(note.anchor.to)] : [];
  const rect = bounds([selection, ...arrow]);
  const x = Math.max(0, Math.floor(rect.x) - 48),
    y = Math.max(0, Math.floor(rect.y) - 48);
  const w = Math.min(Math.ceil(rect.x + rect.w) + 48, board.screenW) - x;
  const h = Math.min(Math.ceil(rect.y + rect.h) + 48, board.screenH) - y;
  requireNote(w > 0 && h > 0 && w * h <= 5000000, '选区超出截图范围，请缩小范围');
  const region = {
    x,
    y,
    w,
    h,
    highlight:
      note.anchor.kind === 'chat'
        ? null
        : {
            selection,
            arrow,
            label: scope.entries.length === 1 ? scope.entries[0].scopedId : scope.entries.length + ' layers',
          },
  };
  const dpr = w * h > 1200000 ? 1 : 2;
  // Explicit experimental fast path. Ordinary annotation images use the classic browser.
  if (experimentalRustCaptureEnabled()) {
    try {
      const rustShot = await renderPageOrCropWithRust({
        page: scope.page,
        projectDir: studio.projectDir,
        dpr,
        region,
        includeBase64: true,
      });
      if (rustShot.base64 && studio.store.doc.contentHash === note.contentHash && studio.store.appliedRevision === note.baseRevision) {
        return rustShot.base64;
      }
      if (rustShot.base64 && isSubtreeFresh(studio, note)) {
        return rustShot.base64;
      }
    } catch {
      // Fall through to CDP fallback below.
    }
  }
  const shot = await studio.captureScreenshot({
    pageId: note.pageId,
    revision: note.baseRevision,
    region,
    dpr,
  });
  requireNote(
    shot.contentHash === note.contentHash && shot.renderedRevision === note.baseRevision,
    '截图时原稿已改变',
    'E_STALE_REVISION',
  );
  return shot.base64;
}

export async function visualContextFor(studio, note, scope) {
  const scopeMode = note.scopeMode || (note.anchor?.kind === 'chat' ? 'page' : 'selection');
  let overviewBase64 = null;
  let cropBase64 = null;
  try {
    overviewBase64 = await pageOverviewFor(studio, note, scope);
  } catch (err) {
    if (scopeMode !== 'selection' || note.anchor?.kind === 'chat') throw err;
  }
  if (scopeMode === 'selection' && note.anchor?.kind !== 'chat') {
    cropBase64 = await cropFor(studio, note, scope);
  }
  const images = [overviewBase64, cropBase64].filter(Boolean);
  return { overviewBase64, cropBase64, images };
}

// Local editing operations for selection/page modes. Project mode adds global tokens & variables.
const allowed = new Set([
  'setText',
  'setProperties',
  'setLayout',
  'moveNode',
  'resizeNode',
  'renameNode',
  'addNode',
  'deleteNode',
  'reorderNode',
  'setConstraints',
  'setInteraction',
  'removeInteraction',
  'setPanelActiveState',
  'setInstanceOverride',
  'setInstanceVariant',
  'editPath',
]);
const projectAllowed = new Set([...allowed, 'setToken', 'setTokens', 'bindToken', 'setVariable']);

export function evaluateProposal(studio, note, commands) {
  const scopeMode = note.scopeMode || 'selection';
  const allowSet = scopeMode === 'project' ? projectAllowed : allowed;
  requireNote(
    Array.isArray(commands) &&
      commands.length &&
      commands.length <= 150 &&
      commands.every((c) => allowSet.has(c?.type)) &&
      JSON.stringify(commands).length < 300000,
    scopeMode === 'project'
      ? '请提交 1–150 条有效编辑命令'
      : '请提交 1–150 条局部编辑命令，不能改动全局资源（如需跨页或改全局 Token 请切换为「全站跨页」范围）',
    'E_ANNOTATION_COMMAND',
  );
  const { selectionGuard, index } = scopeOf(studio, note);
  const request = {
    baseRevision: note.baseRevision,
    pageId: note.pageId,
    commands: structuredClone(commands),
    ...(scopeMode === 'selection' ? { selectionGuard } : {}),
  };
  const sandbox = new StudioDocumentStore(studio.store.doc, { projectDir: studio.projectDir });
  const result = sandbox.applyTransaction(request);
  requireNote(result.ok, result.message, result.code);
  const diff = diffDocuments(studio.store.doc, sandbox.doc, { limit: 60 });
  requireNote(diff.total > 0, '候选与原稿没有差异');

  const impact = result.transitiveImpact;
  const affectedPageIds = new Set(impact.affectedPageIds || []);
  for (const ch of diff.changes || []) {
    if (Array.isArray(ch.path) && ch.path[0] === 'pages' && typeof ch.path[1] === 'string') {
      affectedPageIds.add(ch.path[1]);
    }
  }
  if (!affectedPageIds.size) affectedPageIds.add(note.pageId);

  if (scopeMode !== 'project' && [...affectedPageIds].some((p) => p !== note.pageId)) {
    requireNote(false, '候选影响了其他页面（如需跨页修改请切换为「全站跨页」范围）', 'E_SELECTION_SCOPE');
  }

  const checkedPages = scopeMode === 'project' ? affectedPageIds : new Set([note.pageId]);
  const locked = [...index.byScopedId.values()].filter((e) => checkedPages.has(e.pageId) && e.node.locked);
  if (locked.length) {
    const after = buildNodeIndex(sandbox.doc);
    for (const e of locked) {
      const updated = after.byScopedId.get(e.scopedId);
      requireNote(
        updated && e.parentId === updated.parentId && canonicalJson(e.node) === canonicalJson(updated.node),
        '候选改动了锁定图层，请调整选区',
        'E_SELECTION_SCOPE',
      );
    }
  }

  const affected = new Set(
    [...result.affectedNodeIds, ...impact.shiftedSiblingAndDescendantIds].flatMap((id) => [id, id.split('/').at(-1)]),
  );
  const affectedPages = [...affectedPageIds]
    .map((pid) => {
      const pg = result.scene.pages.find((p) => p.id === pid);
      return pg ? { pageId: pid, name: pg.name || pid, page: pg } : null;
    })
    .filter(Boolean);

  return {
    request,
    scopeMode,
    candidateDoc: sandbox.doc,
    hash: result.contentHash,
    page: result.scene.pages.find((p) => p.id === note.pageId) || affectedPages[0]?.page || null,
    affectedPages,
    diff,
    affected: result.affectedNodeIds,
    shifted: impact.shiftedSiblingAndDescendantIds,
    diagnostics: result.diagnostics
      .filter((d) => checkedPages.has(d.pageId) && (affected.has(d.nodeId) || affected.has(d.scopedId)))
      .slice(0, 12),
  };
}
