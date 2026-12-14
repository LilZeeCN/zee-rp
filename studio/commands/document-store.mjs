// StudioDocumentStore:事务、快照/历史、幂等、undo/redo。从 commands.mjs 原样迁移。
import {
  normalizeNodeInteractions,
  currentDocumentDiagnostics,
  computeContentHash,
  inheritCleanCanonicalCache,
  canonicalJson,
  sha256,
  buildNodeIndex,
} from '../document.mjs';
import { getLastResolvedScene, resolveDocumentScene } from '../scene-resolver.mjs';
import { diffDocuments } from '../document-diff.mjs';
import { computeCommandImpactAndDiff } from '../impact-diff.mjs';
import { finalizeDesignDecisions } from '../design-decisions.mjs';
import { SAFE_NODE_CACHE_COMMANDS, INTERACTION_MUTATING_COMMANDS, NON_STRUCTURAL_COMMANDS } from './taxonomy.mjs';
import { cmdError, defineRecordEntry, stackUnplacedChildDiagnostics, validateInteractionAssignments, validateInteractionScopes } from './helpers.mjs';
import { applySingleCommand } from './apply.mjs';

function boardOverflowDiagnostics(resolvedScene, affectedPageIds = null) {
  const out = [];
  if (!resolvedScene?.pages?.length) return out;
  const pageFilter = Array.isArray(affectedPageIds) && affectedPageIds.length > 0 ? new Set(affectedPageIds) : null;
  for (const page of resolvedScene.pages) {
    if (pageFilter && !pageFilter.has(page.id)) continue;
    const boardW = Number(page.board?.screenW || 0);
    const boardH = Number(page.board?.screenH || 0);
    if (boardW <= 0 || boardH <= 0) continue;
    const scrollableScopedIds = new Set();
    for (const n of page.nodes || []) {
      const parentScroll = n.parentScopedId && scrollableScopedIds.has(n.parentScopedId);
      const selfScroll = Boolean(n.scroll && n.scroll !== 'none') || n.overflow === 'scroll' || n.overflow === 'auto';
      if (parentScroll || selfScroll) scrollableScopedIds.add(n.scopedId);
      if (parentScroll) continue;
      if (!n.visible || n.depth === 0 || n.type === 'phone-shell' || n.repeaterTemplateOwner) continue;
      const sx = Number(n.x || 0);
      const sy = Number(n.y || 0);
      const sw = Number(n.w || 0);
      const sh = Number(n.h || 0);
      if (sw <= 0 || sh <= 0) continue;
      const overLeft = sx < -0.5 ? Math.abs(sx) : 0;
      const overTop = sy < -0.5 ? Math.abs(sy) : 0;
      const overRight = sx + sw > boardW + 0.5 ? sx + sw - boardW : 0;
      const overBottom = sy + sh > boardH + 0.5 ? sy + sh - boardH : 0;
      const maxOver = Math.max(overLeft, overTop, overRight, overBottom);
      if (maxOver <= 0) continue;
      const sides = [];
      if (overLeft > 0) sides.push(`left+${Math.round(overLeft)}`);
      if (overTop > 0) sides.push(`top+${Math.round(overTop)}`);
      if (overRight > 0) sides.push(`right+${Math.round(overRight)}`);
      if (overBottom > 0) sides.push(`bottom+${Math.round(overBottom)}`);
      out.push({
        code: 'W_BOARD_OVERFLOW',
        severity: 'warning',
        pageId: page.id,
        nodeId: n.id,
        scopedId: n.scopedId || `${page.id}/${n.id}`,
        overflowPx: Math.round(maxOver),
        bounds: { x: Math.round(sx), y: Math.round(sy), w: Math.round(sw), h: Math.round(sh) },
        board: { w: boardW, h: boardH },
        message: `可见节点 "${n.id}" 超出画板边界 (${sides.join('/')}px)`,
      });
    }
  }
  return out;
}

function prepareLocalEdit(doc, commands, pageId) {
  if (commands.length !== 1) return null;
  const command = commands[0];
  if (!['setText', 'moveNode'].includes(command?.type) || typeof command.nodeId !== 'string' ||
      command.nodeId.includes('__') || commandHasStepRef(command)) return null;
  const entry = buildNodeIndex(doc).resolve(command.nodeId, command.pageId || pageId);
  const path = entry?.path.match(/^\/pages\/(\d+)\/root((?:\/children\/\d+)+)$/);
  if (!path) return null;
  if (command.type === 'moveNode' && (
    !['stack', 'free'].includes(entry.parent?.layout || 'stack') ||
    typeof entry.node.right === 'number' || typeof entry.node.bottom === 'number'
  )) return null;

  // These handlers write only their target. Copy its ancestry so clean pages
  // and root children keep their cached canonical and resolved identities.
  const pageIndex = Number(path[1]);
  const childIndices = [...path[2].matchAll(/\/children\/(\d+)/g)].map(match => Number(match[1]));
  const workingDoc = structuredClone({ ...doc, pages: [] });
  workingDoc.pages = [...doc.pages];
  const page = doc.pages[pageIndex];
  let node = { ...page.root };
  workingDoc.pages[pageIndex] = { ...page, root: node };
  let parent;
  for (const index of childIndices) {
    parent = node;
    parent.children = [...parent.children];
    node = parent.children[index] = { ...parent.children[index] };
  }
  // Instance text overrides mutate the nested overrides object.
  node = parent.children[childIndices.at(-1)] = structuredClone(entry.node);
  const index = { resolve: () => ({ ...entry, node, parent }) };
  return { workingDoc, index, previous: entry.node, node, pageId: page.id, childIndices };
}

// ---- 批处理步引用($ref,figcraft batch 语义) ----
// 命令可携带顶层 `as: "name"` 命名本步产出(scoped id 数组);同事务中后续步骤的
// 任意字段可写 {"$ref":"name"} 引用该 id(单产出解析为字符串)。解析发生在
// validateCommandFields 之前,契约层零豁免;事务/undo 语义不变(整批仍是一步)。
// WAL 重放消费 txRecord.commands 里的"解析后命令"(不含 as/$ref),重放路径零改动。
function commandHasStepRef(value) {
  if (Array.isArray(value)) return value.some(item => commandHasStepRef(item));
  if (value === null || typeof value !== 'object') return false;
  for (const key of Object.keys(value)) {
    if (key === '$ref' || key === 'as') return true;
    if (commandHasStepRef(value[key])) return true;
  }
  return false;
}

function resolveStepRefs(value, stepRefs, cmdIdx, isRoot) {
  if (Array.isArray(value)) return value.map(item => resolveStepRefs(item, stepRefs, cmdIdx, false));
  if (value === null || typeof value !== 'object') return value;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === '$ref' && typeof value.$ref === 'string') {
    const produced = stepRefs.get(value.$ref);
    if (!produced || produced.length === 0) {
      throw cmdError('E_REF_NOT_FOUND', `步引用 $ref:"${value.$ref}" 未命中:该名字不存在,或对应步骤没有产出节点`, {
        commandIndex: cmdIdx, field: '$ref',
        suggestion: 'as 名必须来自本事务中更早的步骤,且该步骤产出了节点(如 addNode);同一事务内先命名后引用',
      });
    }
    if (produced.length > 1) {
      throw cmdError('E_REF_AMBIGUOUS', `步引用 $ref:"${value.$ref}" 命中 ${produced.length} 个产出(${produced.join(', ')}),无法唯一解析`, {
        commandIndex: cmdIdx, field: '$ref', extra: { candidates: produced },
        suggestion: '让被命名的步骤只产出一个节点,或直接写明确的 nodeId',
      });
    }
    return produced[0];
  }
  const out = {};
  for (const key of keys) {
    if (isRoot && key === 'as') continue; // as 是事务层元数据,不进入命令校验与 WAL
    defineRecordEntry(out, key, resolveStepRefs(value[key], stepRefs, cmdIdx, false));
  }
  return out;
}

export function applyCommandBatch(workingDoc, commands, { pageId = null, projectDir = null, index = null } = {}) {
  const allAffected = new Set();
  const contractEvolutionResults = [];
  const interactionValidationQueue = [];
  const stepRefs = new Map(); // as 名 → 本步 affectedIds(scoped id)
  const resolvedCommands = new Array(commands.length); // 实际应用的命令(as/$ref 已解析)
  let cachedIndex = index || buildNodeIndex(workingDoc);
  let needsInteractionNormalize = false;
  let canInheritNodeCache = true;
  for (let i = 0; i < commands.length; i++) {
    const raw = commands[i];
    const asName = raw && typeof raw === 'object' && typeof raw.as === 'string' && raw.as ? raw.as : null;
    const cmd = (asName !== null || commandHasStepRef(raw)) ? resolveStepRefs(raw, stepRefs, i, true) : raw;
    resolvedCommands[i] = cmd;
    if (!cachedIndex) cachedIndex = buildNodeIndex(workingDoc);
    const affected = applySingleCommand(workingDoc, cmd, i, pageId, cachedIndex, contractEvolutionResults, {
      projectDir,
      interactionValidationQueue,
      recordCommand: resolved => { resolvedCommands[i] = resolved; },
    });
    for (const id of affected) allAffected.add(id);
    if (asName !== null) stepRefs.set(asName, affected);
    const props = cmd.properties || cmd.props;
    if (
      INTERACTION_MUTATING_COMMANDS.has(cmd.type) ||
      (props && ('on' in props || 'onClick' in props || 'interactions' in props || 'goto' in props || 'children' in props || 'states' in props || 'template' in props))
    ) {
      needsInteractionNormalize = true;
    }
    if (
      !SAFE_NODE_CACHE_COMMANDS.has(cmd.type) ||
      (props && ('children' in props || 'states' in props || 'template' in props))
    ) {
      canInheritNodeCache = false;
    }
    if (!NON_STRUCTURAL_COMMANDS.has(cmd.type) || props && ['children', 'states', 'template'].some(key => key in props)) {
      cachedIndex = null;
    }
  }
  for (const {spec, cmdIdx, nodeId} of interactionValidationQueue) validateInteractionAssignments(spec, workingDoc, cmdIdx, nodeId);
  validateInteractionScopes(workingDoc, Math.max(0, commands.length - 1));
  if (needsInteractionNormalize) {
    for (const page of workingDoc.pages || []) normalizeNodeInteractions(page.root);
    for (const component of Object.values(workingDoc.components || {})) normalizeNodeInteractions(component.root);
  }
  finalizeDesignDecisions(workingDoc);
  return { allAffected, contractEvolutionResults, resolvedCommands, canInheritNodeCache };
}

export class StudioDocumentStore {
  constructor(initialDoc, { onCommit = null, maxSnapshots = 120, maxHistoryBytes = 8 * 1024 * 1024, projectDir = null } = {}) {
    this.projectDir = projectDir;
    this.doc = structuredClone(initialDoc);
    for (const page of this.doc.pages || []) normalizeNodeInteractions(page.root);
    for (const component of Object.values(this.doc.components || {})) normalizeNodeInteractions(component.root);
    this.doc.diagnostics = currentDocumentDiagnostics(this.doc);
    Object.defineProperty(this.doc, '_diagnosticsCurrent', { value: true, enumerable: false, configurable: true });
    this.doc.revision = Number(this.doc.revision || 1);
    this.doc.contentHash = computeContentHash(this.doc, { cacheNodes: true });
    this.durableRevision = this.doc.revision;
    this.lastScene = null;
    this.renderedRevisions = new Map(); // sessionId -> { revision, contentHash, updatedAt, fontsReady, assetsReady }
    this.history = []; // committed transactions
    this.transactions = this.history;
    this.redoStack = [];
    this.lastHistoryRecord = null;
    this.idempotencyMap = new Map(); // idempotencyKey -> { requestHash, result, timestamp, revision }
    this.idempotencyRecords = this.idempotencyMap;
    this.snapshots = new Map(); // revision -> docClone
    this.maxSnapshots = maxSnapshots;
    this.maxHistoryBytes = maxHistoryBytes;
    this.snapshotBytes = new Map();
    this.onCommit = onCommit;
    this._saveSnapshot(this.doc);
  }

  get appliedRevision() {
    return this.doc.revision;
  }

  markDurable(rev = this.doc.revision) {
    this.durableRevision = Number(rev);
    return this.durableRevision;
  }

  _saveSnapshot(docSnap, { alreadyCloned = false } = {}) {
    const snap = alreadyCloned ? docSnap : structuredClone(docSnap);
    const bytes = docSnap._approxBytes || Buffer.byteLength(JSON.stringify(docSnap));
    Object.defineProperty(snap, '_approxBytes', { value: bytes, enumerable: false, configurable: true });
    this.snapshots.set(docSnap.revision, snap);
    this.snapshotBytes.set(docSnap.revision, bytes);
    while (this.snapshots.size > 1 && (this.snapshots.size > this.maxSnapshots || [...this.snapshotBytes.values()].reduce((sum, n) => sum + n, 0) > this.maxHistoryBytes)) {
      const oldest = Math.min(...this.snapshots.keys());
      this.snapshots.delete(oldest);
      this.snapshotBytes.delete(oldest);
    }
  }

  trimHistory() {
    const approx = doc => doc?._approxBytes || Buffer.byteLength(JSON.stringify(doc || {}));
    const size = tx => tx.snapshotBytes ??= approx(tx.beforeSnapshot) + approx(tx.afterSnapshot);
    let bytes = [...this.history, ...this.redoStack].reduce((sum, tx) => sum + size(tx), 0);
    while (this.history.length + this.redoStack.length > 1 && (this.history.length + this.redoStack.length > this.maxSnapshots || bytes > this.maxHistoryBytes)) {
      const removed = this.history.length ? this.history.shift() : this.redoStack.shift();
      bytes -= size(removed);
    }
    this.historyBytes = bytes;
  }

  getSnapshot(revision) {
    if (revision === undefined || revision === null || Number(revision) === this.doc.revision) {
      return structuredClone(this.doc);
    }
    const snap = this.snapshots.get(Number(revision));
    if (!snap) {
      throw Object.assign(
        new Error(`请求的文档历史版本 r${revision} 已不在快照保留窗口内（当前 r${this.doc.revision}）`),
        { code: 'E_REVISION_UNAVAILABLE', requestedRevision: Number(revision), currentRevision: this.doc.revision }
      );
    }
    return structuredClone(snap);
  }

  requestHash(request) {
    return sha256(canonicalJson({ documentId: this.doc.documentId,
      ...(request.selectionId ? {selectionId:request.selectionId} : {}),
      ...(request.sourceIdentity ? { sourceIdentity: request.sourceIdentity } : { commands: request.commands }) }));
  }

  getIdempotentResult(request) {
    const key = request.idempotencyKey ? String(request.idempotencyKey) : null;
    const previous = key && this.idempotencyMap.get(key);
    if (!previous) return null;
    const changedPage = !request.sourceIdentity && (previous.pageId || null) !== (request.pageId || null);
    if (changedPage || previous.requestHash !== this.requestHash(request)) return {
      ok: false, status: 'failed', code: 'E_IDEMPOTENCY_CONFLICT', idempotencyKey: key,
      originalRevision: previous.revision, message: `幂等键 "${key}" 已被用于不同内容，请使用新的幂等键`,
    };
    return { ...structuredClone(previous.result), ok: true, idempotentReplay: true };
  }

  _publishDocument(doc, scene, record, beforeCommit) {
    beforeCommit?.(record);
    this.doc = doc;
    this.lastScene = scene;
  }

  applyTransaction(request, { beforeCommit } = {}) {
    // 1. Validate request identity and basic structure
    if (!request || typeof request !== 'object') {
      return { ok: false, status: 'failed', code: 'E_INVALID_REQUEST', message: '事务请求必须是非空 JSON 对象' };
    }
    if (request.documentId && request.documentId !== this.doc.documentId) {
      return {
        ok: false,
        status: 'failed',
        code: 'E_DOCUMENT_ID_MISMATCH',
        expectedDocumentId: this.doc.documentId,
        actualDocumentId: request.documentId,
        message: `documentId 不匹配：当前工作台文档为 "${this.doc.documentId}"，请求为 "${request.documentId}"`,
      };
    }
    if (!Array.isArray(request.commands) || request.commands.length === 0) {
      return { ok: false, status: 'failed', code: 'E_EMPTY_COMMANDS', message: '事务 commands 必须是非空数组' };
    }

    const idempotencyKey = request.idempotencyKey ? String(request.idempotencyKey) : null;
    // requestHash/幂等查重在 try 之外:超深嵌套等病态输入会让 canonicalJson 栈溢出,
    // 必须在此处转成干净信封而不是让 RangeError 穿透 applyTransaction(M-SWEEP)。
    let reqHash, replay;
    try {
      reqHash = this.requestHash(request);
      // 2. Check idempotency store BEFORE baseRevision check (Section 7.2 rule!)
      replay = this.getIdempotentResult(request);
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        code: err.code || 'E_COMMAND_VALUE',
        message: `请求无法参与幂等指纹计算: ${err.message}`,
        suggestion: '命令对象疑似过深或含不可序列化结构,请简化后重新提交',
        currentRevision: this.doc.revision,
        currentContentHash: this.doc.contentHash,
      };
    }
    if (replay) return replay;

    // 3. Check baseRevision precondition
    if (request.baseRevision !== undefined && request.baseRevision !== null) {
      const baseRev = Number(request.baseRevision);
      if (baseRev !== this.doc.revision) {
        const conflictingTxs = this.history
          .filter(h => h.revision > baseRev)
          .map(h => ({
            revision: h.revision,
            txId: h.txId,
            actor: h.actor,
            label: h.label,
            affectedNodeIds: h.affectedNodeIds,
            timestamp: h.timestamp,
          }));
        return {
          ok: false,
          status: 'failed',
          code: 'E_STALE_REVISION',
          baseRevision: baseRev,
          currentRevision: this.doc.revision,
          currentContentHash: this.doc.contentHash,
          conflictingTransactions: conflictingTxs,
          message: `baseRevision 已过期（请求基于 r${baseRev}，当前文档已推进至 r${this.doc.revision}），拒绝覆盖新修改`,
        };
      }
    }

    // 4. Atomic execution on working clone
    const beforeDoc = this.doc;
    let beforeScene = (this.lastScene && this.lastScene.revision === beforeDoc.revision && this.lastScene.contentHash === beforeDoc.contentHash)
      ? this.lastScene
      : getLastResolvedScene(beforeDoc);
    if (!beforeScene) {
      try {
        beforeScene = resolveDocumentScene(beforeDoc, { projectDir: this.projectDir });
      } catch {
        beforeScene = { pages: [] };
      }
    }
    let workingDoc, resolvedScene, edit, sourceNodePatch;
    try {
      const local = prepareLocalEdit(beforeDoc, request.commands, request.pageId);
      workingDoc = local?.workingDoc || structuredClone(beforeDoc);
      edit = applyCommandBatch(workingDoc, request.commands, { pageId: request.pageId, projectDir: this.projectDir, index: local?.index });
      if (request.selectionGuard) {
        const outside = diffDocuments(this.doc, workingDoc, { limit: Infinity }).changes.filter(change => !request.selectionGuard.paths.some(path => path.every((part, index) => change.path[index] === part)));
        if (outside.length) throw cmdError('E_SELECTION_SCOPE', '修改超出绑定选区，整笔未写入', { extra: { outsidePaths: outside.slice(0, 8).map(change => change.path) } });
      }
      if (!local || !beforeDoc._diagnosticsCurrent) workingDoc.diagnostics = currentDocumentDiagnostics(workingDoc);
      Object.defineProperty(workingDoc, '_diagnosticsCurrent', { value: true, enumerable: false, configurable: true });
      if (local) {
        if (canonicalJson(local.previous) === canonicalJson(local.node)) {
          workingDoc.pages = beforeDoc.pages;
        } else {
          sourceNodePatch = { pageId: local.pageId, childIndices: local.childIndices, node: local.node };
        }
      } else if (edit.canInheritNodeCache && edit.allAffected.size > 0) {
        inheritCleanCanonicalCache(beforeDoc, workingDoc, edit.allAffected);
      }
      workingDoc.contentHash = computeContentHash(workingDoc, { cacheNodes: true });
      // Verify the entire document resolves cleanly (catches component cycles, size dependency loops, etc.)
      resolvedScene = resolveDocumentScene(workingDoc, { projectDir: this.projectDir });
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        code: err.code || 'E_COMMAND_FAILED',
        failedCommandIndex: err.commandIndex ?? 0,
        nodeId: err.nodeId ?? null,
        field: err.field ?? null,
        candidates: err.candidates ?? undefined,
        parentType: err.parentType ?? undefined,
        parentLocked: err.parentLocked ?? undefined,
        expected: err.expected ?? undefined,
        actual: err.actual ?? undefined,
        outsidePaths: err.outsidePaths ?? undefined,
        capability: err.capability ?? undefined,
        suggestion: err.suggestion ?? '请修复失败的命令后重新提交整批事务',
        message: err.message,
        currentRevision: this.doc.revision,
        currentContentHash: this.doc.contentHash,
      };
    }

    const { allAffected, contractEvolutionResults, resolvedCommands } = edit;

    // 5. Prepare the transaction record and compute the impact before publication.
    workingDoc.revision = this.doc.revision + 1;
    workingDoc.updatedAt = new Date().toISOString();
    resolvedScene.revision = workingDoc.revision;
    resolvedScene.contentHash = workingDoc.contentHash;

    // 影响计算此刻尚未写入 this.doc(workingDoc 原子性未破坏);若病态输入使其抛错,
    // 必须转成干净信封而不是让裸 RangeError/TypeError 穿透 applyTransaction(M-SWEEP 姊妹防护)。
    let stackUnplaced, layoutExtra, impactReport;
    try {
      stackUnplaced = stackUnplacedChildDiagnostics(resolvedCommands, request.pageId);
      layoutExtra = [
        ...stackUnplaced,
        ...boardOverflowDiagnostics(resolvedScene, request.pageId ? [request.pageId] : null),
        ...(resolvedScene?.layoutDiagnostics || []),
      ];
      impactReport = computeCommandImpactAndDiff({
        beforeDoc,
        afterDoc: workingDoc,
        beforeScene,
        afterScene: resolvedScene,
        commands: resolvedCommands,
        directAffectedIds: [...allAffected],
        contractEvolutionResults,
        extraDiagnostics: layoutExtra,
      });
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        code: err.code || 'E_IMPACT_FAILED',
        message: `影响计算失败(文档未写入): ${err.message}`,
        suggestion: '请附最小复现命令批上报;该错误意味着影响扩散器遇到了未设防的输入形态',
        currentRevision: this.doc.revision,
        currentContentHash: this.doc.contentHash,
      };
    }
    const fullAffectedIds = impactReport.transitiveImpact.allAffectedNodeIds.length > 0
      ? impactReport.transitiveImpact.allAffectedNodeIds
      : [...allAffected];

    // 文字截断/溢出风险来自场景级 clipDiagnostics；并入事务 diagnostics，让摘要与明细可定位（T-A-3）。
    const txDiagnostics = [
      ...structuredClone(layoutExtra),
      ...structuredClone(workingDoc.diagnostics || []),
      ...(resolvedScene?.clipDiagnostics || []).map(d => ({
        severity: d.severity || 'warning',
        code: d.code || 'E_TEXT_CLIP',
        pageId: d.pageId,
        nodeId: d.nodeId,
        scopedId: d.scopedId,
        message: d.message,
      })),
    ];

    const afterSnapshot = structuredClone(workingDoc);
    if (workingDoc._approxBytes) {
      Object.defineProperty(afterSnapshot, '_approxBytes', { value: workingDoc._approxBytes, enumerable: false, configurable: true });
    }
    const txId = `tx_r${workingDoc.revision}_${sha256(`${workingDoc.revision}:${Date.now()}:${idempotencyKey || ''}`).slice(0, 10)}`;
    const txRecord = {
      txId,
      transactionId: txId,
      revision: workingDoc.revision,
      appliedRevision: workingDoc.revision,
      baseRevision: beforeDoc.revision,
      pageId: request.pageId || null,
      idempotencyKey,
      requestHash: reqHash,
      actor: request.actor || { kind: request.source || 'unknown', id: request.clientId || 'default' },
      label: request.label || impactReport.humanReadableSummary?.whatChanged || `${resolvedCommands[0].type} (${resolvedCommands.length} 项操作)`,
      timestamp: workingDoc.updatedAt,
      commands: structuredClone(resolvedCommands),
      affectedNodeIds: fullAffectedIds,
      directAffectedNodeIds: [...allAffected],
      transitiveImpact: impactReport.transitiveImpact,
      semanticDiff: impactReport.semanticDiff,
      humanReadableSummary: impactReport.humanReadableSummary,
      diagnostics: structuredClone(txDiagnostics),
      beforeContentHash: beforeDoc.contentHash,
      afterContentHash: workingDoc.contentHash,
      contentHash: workingDoc.contentHash,
      beforeSnapshot: beforeDoc,
      afterSnapshot,
    };

    this._publishDocument(workingDoc, resolvedScene, txRecord, beforeCommit);
    this.history.push(txRecord);
    this.redoStack = []; // New forward edit invalidates redo branch
    this.trimHistory();
    this._saveSnapshot(afterSnapshot, { alreadyCloned: true });

    const result = {
      ok: true,
      status: 'completed',
      documentId: this.doc.documentId,
      txId,
      transactionId: txId,
      baseRevision: beforeDoc.revision,
      appliedRevision: this.doc.revision,
      durableRevision: this.durableRevision,
      contentHash: this.doc.contentHash,
      affectedNodeIds: fullAffectedIds,
      directAffectedNodeIds: [...allAffected],
      transitiveImpact: impactReport.transitiveImpact,
      semanticDiff: impactReport.semanticDiff,
      humanReadableSummary: impactReport.humanReadableSummary,
      diagnostics: structuredClone(txDiagnostics),
      label: txRecord.label,
      actor: txRecord.actor,
      idempotentReplay: false,
      scene: resolvedScene,
    };
    if (sourceNodePatch) Object.defineProperty(result, 'sourceNodePatch', { value: sourceNodePatch });

    if (idempotencyKey) {
      const storedRes = { ...result };
      delete storedRes.scene;
      this.idempotencyMap.set(idempotencyKey, {
        requestHash: reqHash,
        pageId: txRecord.pageId,
        revision: this.doc.revision,
        txId,
        timestamp: txRecord.timestamp,
        result: structuredClone(storedRes),
      });
    }

    if (this.onCommit) {
      this.onCommit(txRecord, result);
      result.durableRevision = this.durableRevision;
      if (idempotencyKey && this.idempotencyMap.has(idempotencyKey)) {
        this.idempotencyMap.get(idempotencyKey).result.durableRevision = this.durableRevision;
      }
    }

    return result;
  }

  undo({ expectedRevision = null, expectedHeadTxId = null, actor = { kind: 'human', id: 'default' } } = {}, { beforeCommit } = {}) {
    if (expectedRevision !== null && expectedRevision !== undefined && Number(expectedRevision) !== this.doc.revision) {
      return {
        status: 'failed',
        code: 'E_UNDO_CONFLICT',
        expectedRevision: Number(expectedRevision),
        currentRevision: this.doc.revision,
        message: `撤销冲突：文档已推进至 r${this.doc.revision}（预期 r${expectedRevision}），拒绝回退他人或后续修改`,
      };
    }
    const headTx = this.history.at(-1);
    if (!headTx) {
      return { status: 'failed', code: 'E_NOTHING_TO_UNDO', currentRevision: this.doc.revision, message: '当前没有可撤销的历史事务' };
    }
    if (expectedHeadTxId && headTx.txId !== expectedHeadTxId) {
      return {
        status: 'failed',
        code: 'E_UNDO_CONFLICT',
        expectedHeadTxId,
        actualHeadTxId: headTx.txId,
        currentRevision: this.doc.revision,
        message: `撤销目标事务 (${expectedHeadTxId}) 不是当前历史头 (${headTx.txId})，为保护其后修改拒绝直接回退`,
      };
    }

    if (!headTx.beforeSnapshot) {
      return { ok: false, status: 'failed', code: 'E_HISTORY_SNAPSHOT_UNAVAILABLE', currentRevision: this.doc.revision, message: '此历史缺少可恢复的原稿快照，未修改文档；请使用有快照的版本。' };
    }
    const beforeSnapshot = structuredClone(this.doc);
    const restored = structuredClone(headTx.beforeSnapshot);
    restored.revision = this.doc.revision + 1;
    restored.updatedAt = new Date().toISOString();
    restored.contentHash = computeContentHash(restored, { cacheNodes: true });
    const undoRecord = {
      txId: `undo_r${restored.revision}_${headTx.txId}`,
      kind: 'undo',
      baseRevision: beforeSnapshot.revision,
      restoreSnapshotRevision: headTx.beforeSnapshot.revision,
      beforeSnapshot,
      afterSnapshot: structuredClone(restored),
      undoneTxId: headTx.txId,
      revision: restored.revision,
      actor,
      label: `撤销: ${headTx.label}`,
      timestamp: restored.updatedAt,
      affectedNodeIds: headTx.affectedNodeIds,
      beforeContentHash: headTx.afterContentHash,
      afterContentHash: restored.contentHash,
    };
    const resolvedUndoScene = resolveDocumentScene(restored, { projectDir: this.projectDir });
    this._publishDocument(restored, resolvedUndoScene, undoRecord, beforeCommit);
    this.history.pop();
    this.redoStack.push(headTx);
    this._saveSnapshot(undoRecord.afterSnapshot, { alreadyCloned: true });
    this.lastHistoryRecord = undoRecord;
    const result = {
      ok: true,
      status: 'completed',
      action: 'undo',
      undoneTxId: headTx.txId,
      appliedRevision: this.doc.revision,
      durableRevision: this.durableRevision,
      contentHash: this.doc.contentHash,
      affectedNodeIds: headTx.affectedNodeIds,
      scene: resolvedUndoScene,
    };

    if (this.onCommit) {
      this.onCommit(undoRecord, result);
      result.durableRevision = this.durableRevision;
    }
    return result;
  }

  redo({ expectedRevision = null, actor = { kind: 'human', id: 'default' } } = {}, { beforeCommit } = {}) {
    if (expectedRevision !== null && expectedRevision !== undefined && Number(expectedRevision) !== this.doc.revision) {
      return {
        status: 'failed',
        code: 'E_REDO_CONFLICT',
        expectedRevision: Number(expectedRevision),
        currentRevision: this.doc.revision,
        message: `重做冲突：文档当前版本为 r${this.doc.revision}（预期 r${expectedRevision}）`,
      };
    }
    const nextTx = this.redoStack.at(-1);
    if (!nextTx) {
      return { status: 'failed', code: 'E_NOTHING_TO_REDO', currentRevision: this.doc.revision, message: '当前没有可重做的事务（或已被新分支覆盖）' };
    }

    if (!nextTx.afterSnapshot) {
      return { ok: false, status: 'failed', code: 'E_HISTORY_SNAPSHOT_UNAVAILABLE', currentRevision: this.doc.revision, message: '此历史缺少可重做的快照，未修改文档。' };
    }
    const beforeSnapshot = structuredClone(this.doc);
    const reapplied = structuredClone(nextTx.afterSnapshot);
    reapplied.revision = this.doc.revision + 1;
    reapplied.updatedAt = new Date().toISOString();
    reapplied.contentHash = computeContentHash(reapplied, { cacheNodes: true });
    const redoRecord = {
      txId: `redo_r${reapplied.revision}_${nextTx.txId}`,
      kind: 'redo',
      baseRevision: beforeSnapshot.revision,
      restoreSnapshotRevision: nextTx.afterSnapshot.revision,
      beforeSnapshot,
      afterSnapshot: structuredClone(reapplied),
      redoneTxId: nextTx.txId,
      revision: reapplied.revision,
      actor,
      label: `重做: ${nextTx.label}`,
      timestamp: reapplied.updatedAt,
      affectedNodeIds: nextTx.affectedNodeIds,
      beforeContentHash: nextTx.beforeContentHash,
      afterContentHash: reapplied.contentHash,
    };
    const resolvedRedoScene = resolveDocumentScene(reapplied, { projectDir: this.projectDir });
    this._publishDocument(reapplied, resolvedRedoScene, redoRecord, beforeCommit);
    this.redoStack.pop();
    this.history.push({
      ...nextTx,
      revision: reapplied.revision,
      baseRevision: beforeSnapshot.revision,
      beforeSnapshot,
      afterSnapshot: redoRecord.afterSnapshot,
    });
    this._saveSnapshot(redoRecord.afterSnapshot, { alreadyCloned: true });
    this.lastHistoryRecord = redoRecord;
    const result = {
      ok: true,
      status: 'completed',
      action: 'redo',
      redoneTxId: nextTx.txId,
      appliedRevision: this.doc.revision,
      durableRevision: this.durableRevision,
      contentHash: this.doc.contentHash,
      affectedNodeIds: nextTx.affectedNodeIds,
      scene: resolvedRedoScene,
    };

    if (this.onCommit) {
      this.onCommit(redoRecord, result);
      result.durableRevision = this.durableRevision;
    }
    return result;
  }
}

/**
 * 便捷纯函数：在给定文档或 Store 上应用命令事务
 */
export function applyCommandsToDocument(docOrStore, commands, options = {}) {
  const store = docOrStore instanceof StudioDocumentStore
    ? docOrStore
    : new StudioDocumentStore(docOrStore);
  const res = store.applyTransaction({
    baseRevision: options.baseRevision,
    idempotencyKey: options.idempotencyKey,
    actor: options.actor,
    label: options.label,
    pageId: options.pageId,
    commands: Array.isArray(commands) ? commands : [commands],
  });
  return {
    ...res,
    doc: store.doc,
    store,
  };
}
