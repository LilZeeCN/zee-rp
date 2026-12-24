// Edge-triggered MCP event hub for async jobs and durable Studio operations.
// Pure Node built-ins only; zero static dependency on studio/*.
import { randomUUID } from 'node:crypto';
import { existsSync, watch } from 'node:fs';
import { DEFAULT_MCP_PROFILE, recommendProfileForTool } from './mcp-profile.mjs';

export const LOG_SEVERITY_RANK = Object.freeze({
  debug: 0,
  info: 1,
  notice: 2,
  warning: 3,
  error: 4,
  critical: 5,
  alert: 6,
  emergency: 7,
});

export const TERMINAL_JOB_STATUSES = new Set(['completed', 'failed', 'cancelled']);
export const TERMINAL_OP_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);

const MAX_WAIT_MS = 30000;
const FALLBACK_POLL_MS = 350;

function computeDurationMs(startIso, endIso) {
  const start = Date.parse(startIso || '');
  const end = Date.parse(endIso || '');
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

function cleanErrorExcerpt(raw, maxLen = 400) {
  const text = String(raw ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^at\s+/.test(line) && !line.includes('file://') && !/^Node\.js\s+v/i.test(line))
    .join(' ')
    .trim();
  if (!text) return null;
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

function compactObject(obj) {
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined && value !== null) out[key] = value;
  }
  return out;
}

function summarizeJobResult(job) {
  const result = job.result && typeof job.result === 'object' ? job.result : null;
  return compactObject({
    output: job.output ?? result?.output ?? null,
    outputSha256: job.outputSha256 ?? result?.sha256 ?? null,
    structure: result?.structure ?? job.validation?.structure ?? null,
    pageCount: Array.isArray(result?.pages) ? result.pages.length : null,
    resultStatus: result?.status ?? null,
    contactSheet: result?.contactSheet ?? null,
    source: result?.source ?? job.source ?? null,
    baseline: result?.baseline ?? null,
  });
}

function extractJobError(job) {
  const diag = Array.isArray(job.result?.diagnostics) ? job.result.diagnostics[0] : null;
  if (diag && typeof diag === 'object') {
    return compactObject({
      code: diag.code ?? 'E_JOB_FAILED',
      message: cleanErrorExcerpt(diag.message) ?? '任务失败',
      pointer: diag.pointer,
      pageId: diag.pageId,
      widgetId: diag.widgetId,
      line: diag.line ?? diag.sourceSpan?.line,
    });
  }
  if (job.validation?.blockingDialog) {
    return {
      code: 'E_GUI_MODAL_BLOCKED',
      message: cleanErrorExcerpt(job.validation.blockingDialog) ?? 'GUI 模态框阻塞',
    };
  }
  return {
    code: 'E_JOB_FAILED',
    message: cleanErrorExcerpt(job.stderr) ?? '任务未返回成功状态',
  };
}

function jobNextAction(job, status, summary, diag) {
  if (status === 'cancelled') return '任务已取消；如需重跑请重新提交。';
  if (status === 'failed') {
    return diag?.nextAction
      ?? `调用 jobs({action:"get",id:"${job.id}"}) 查看诊断与 stderr，修正输入后重试；原文件保留。`;
  }
  if (job.type === 'gui-roundtrip') {
    return job.validation?.preview
      ? `GUI 保存/关闭/重开及预览均已触发，可用 jobs({action:"get",id:"${job.id}"}) 查看完整校验细节。`
      : `GUI 保存/关闭/重开已完成，可用 export_prototype 或 verify_prototype 验证导出与行为。`;
  }
  if (summary.resultStatus === 'awaiting-mapping') {
    return 'HTML 构图已冻结；请用 studio_describe({topic:"html-design"}) 检查能力并再次调用 generate_prototype({output,design:{draft,mapping}})。';
  }
  if (summary.resultStatus === 'planned') {
    return 'dryRun 修订预演已完成；确认影响范围后去掉 dryRun 重新执行 revise_prototype。';
  }
  if (summary.output) {
    return `异步任务已完成；如需验证浏览器行为请调用 verify_prototype({rp:"${summary.output}"})，或用 jobs({action:"get",id:"${job.id}"}) 读取完整结果。`;
  }
  return `异步任务已完成；可用 jobs({action:"get",id:"${job.id}"}) 读取完整结果。`;
}

function operationNextAction(op) {
  const id = op.id;
  if (op.status === 'succeeded') {
    if (op.sourceApplicability === 'stale-or-unavailable') {
      return `长操作已完成但源稿版本已变化；可用 studio_operations({action:"get",id:"${id}",includeResult:true}) 查看只读结果，不要直接应用到当前稿。`;
    }
    return `长操作已完成；调用 studio_operations({action:"get",id:"${id}",includeResult:true}) 读取完整结果。`;
  }
  if (op.status === 'failed') {
    return op.diagnostic?.nextAction
      ?? `调用 studio_operations({action:"get",id:"${id}"}) 查看失败诊断并修正后重试。`;
  }
  if (op.status === 'interrupted') {
    return `工作进程已中断且未自动重做；保留现场并调用 studio_operations({action:"get",id:"${id}"}) 核查状态。`;
  }
  return '长操作已取消；如需重跑请使用新 requestKey。';
}

function formatEventHint(event) {
  const d = event.data ?? {};
  const label = event.source === 'studio-operations' ? 'Studio 长操作' : '后台任务';
  const stateMap = {
    'job.completed': '已完成',
    'job.failed': '已失败',
    'job.cancelled': '已取消',
    'job.blocked': '被模态框阻塞',
    'operation.succeeded': '已完成',
    'operation.failed': '已失败',
    'operation.cancelled': '已取消',
    'operation.interrupted': '已中断',
  };
  const statusText = stateMap[event.name] ?? d.to ?? event.name;
  const elapsed = Number.isFinite(d.durationMs) ? `（耗时 ${d.durationMs}ms）` : '';
  const extra = d.error?.code ? ` [${d.error.code}]` : d.anomaly?.code ? ` [${d.anomaly.code}]` : '';
  const next = d.nextAction ? `后续操作：${d.nextAction}` : '';
  return `${label} ${d.id}（${d.kind}）${statusText}${elapsed}${extra}。${next}`.trim();
}

export class McpEventHub {
  constructor({
    sendLoggingMessage = null,
    sendResourceUpdated = null,
    isModernEra = () => false,
    hasMatchingPushSubscriber = () => false,
    onEmit = null,
    maxEvents = 200,
    minLogLevel = 'notice',
    fallbackPollMs = FALLBACK_POLL_MS,
  } = {}) {
    this.sendLoggingMessage = sendLoggingMessage;
    this.sendResourceUpdated = sendResourceUpdated;
    this.isModernEra = isModernEra;
    this.hasMatchingPushSubscriber = hasMatchingPushSubscriber;
    this.onEmit = onEmit;
    this.maxEvents = Math.max(10, Number(maxEvents) || 200);
    this.minLogLevel = Object.hasOwn(LOG_SEVERITY_RANK, minLogLevel) ? minLogLevel : 'notice';
    this.fallbackPollMs = Math.max(50, Number(fallbackPollMs) || FALLBACK_POLL_MS);

    this.seq = 0;
    this.events = [];
    this.deduped = new Set();
    this.pendingHints = new Map(); // eventId -> event
    this.hintedHiddenTools = new Set();
    this.resourceSubscriptions = new Set();
    this.eventListeners = new Set();
    this.waiters = new Set();
    this.opWatchers = new Map(); // opId -> { close }
    this.trackedOperations = new Map(); // opId -> latest op snapshot
    this.closed = false;
  }

  subscribe(listener) {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function');
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  setLogLevel(level) {
    if (!Object.hasOwn(LOG_SEVERITY_RANK, level)) {
      throw Object.assign(
        new Error(`未知日志级别 "${level}"；可选：${Object.keys(LOG_SEVERITY_RANK).join(', ')}`),
        { code: 'E_LOG_LEVEL' }
      );
    }
    this.minLogLevel = level;
    return level;
  }

  subscribeResource(uri) {
    if (typeof uri !== 'string' || !uri.startsWith('zee-rp://')) {
      throw Object.assign(new Error(`不支持的资源 URI "${uri}"；仅支持 zee-rp:// 资源。`), { code: 'E_RESOURCE_URI' });
    }
    this.resourceSubscriptions.add(uri);
    return { uri, subscribed: true };
  }

  unsubscribeResource(uri) {
    return { uri, unsubscribed: this.resourceSubscriptions.delete(uri) };
  }

  emitEvent({ dedupeKey, name, level = 'notice', source, resourceUri, data, autoUnsubscribeUri = null }) {
    if (this.closed) return null;
    if (dedupeKey && this.deduped.has(dedupeKey)) return null;
    if (dedupeKey) {
      this.deduped.add(dedupeKey);
      if (this.deduped.size > this.maxEvents) this.deduped.delete(this.deduped.values().next().value);
    }

    this.seq += 1;
    const cursor = String(this.seq);
    const event = {
      eventId: `evt_${this.seq}_${randomUUID().slice(0, 8)}`,
      cursor,
      name,
      level,
      timestamp: new Date().toISOString(),
      source,
      resourceUri,
      data,
    };

    this.events.push(event);
    if (this.events.length > this.maxEvents) {
      const removed = this.events.splice(0, this.events.length - this.maxEvents);
      for (const old of removed) this.pendingHints.delete(old.eventId);
    }

    const pushActive = Boolean(this.hasMatchingPushSubscriber?.(event));
    if (!pushActive) {
      this.pendingHints.set(event.eventId, event);
    }

    // 0. Forward denoised envelope to modern extension adapter (e.g. SEP-3415 EventsExtension) and listeners
    if (this.onEmit) {
      try { this.onEmit(event); } catch {}
    }
    for (const listener of [...this.eventListeners]) {
      try { listener(event); } catch {}
    }

    const modern = Boolean(this.isModernEra?.());

    // 1. Legacy notifications/message (suppressed on modern 2026-07-28 connections where logging is deprecated/request-scoped)
    if (!modern && this.sendLoggingMessage && (LOG_SEVERITY_RANK[level] ?? 0) >= (LOG_SEVERITY_RANK[this.minLogLevel] ?? 0)) {
      Promise.resolve()
        .then(() => this.sendLoggingMessage({ level, logger: 'zee-rp.events', data: event }))
        .catch(() => {});
    }

    // 2. Resource subscription updates (modern routes via serveStdio's subscriptions/listen router; legacy filters locally)
    if (this.sendResourceUpdated) {
      const targets = new Set([resourceUri, 'zee-rp://events']);
      if (modern) targets.add('zee-rp://state');
      if (source === 'jobs') targets.add('zee-rp://jobs');
      for (const uri of targets) {
        if (modern || this.resourceSubscriptions.has(uri)) {
          Promise.resolve()
            .then(() => this.sendResourceUpdated({ uri }))
            .catch(() => {});
        }
      }
    }

    // 3. Scope-bound auto-unsubscribe on terminal transition to avoid zombie subscriptions
    if (autoUnsubscribeUri) {
      this.resourceSubscriptions.delete(autoUnsubscribeUri);
    }

    // 4. Wake any event-driven waiters immediately
    this._notifyWaiters(event);
    return event;
  }

  _notifyWaiters(event) {
    for (const waiter of [...this.waiters]) {
      if (waiter.id && waiter.id !== event.data?.id) continue;
      if (waiter.terminalOnly) {
        const isTerminal = (event.source === 'jobs' && TERMINAL_JOB_STATUSES.has(event.data?.to))
          || (event.source === 'studio-operations' && TERMINAL_OP_STATUSES.has(event.data?.to));
        if (!isTerminal) continue;
      }
      waiter.resolve(event);
    }
  }

  handleJobEvent(evt) {
    if (!evt || !evt.job) return null;
    const { type, from, to, job } = evt;
    // Routine queued -> running and progress ticks stay silent (source-side denoising).
    if (type === 'state') return null;

    const resourceUri = `zee-rp://jobs/${job.id}`;
    const durationMs = computeDurationMs(job.createdAt, job.completedAt ?? new Date().toISOString());

    if (type === 'anomaly') {
      const code = evt.code ?? 'E_JOB_ANOMALY';
      return this.emitEvent({
        dedupeKey: `job:${job.id}:anomaly:${code}`,
        name: 'job.blocked',
        level: 'warning',
        source: 'jobs',
        resourceUri,
        data: compactObject({
          id: job.id,
          kind: job.type,
          from: job.status,
          to: job.status,
          phase: job.phase,
          durationMs,
          anomaly: { code, message: cleanErrorExcerpt(evt.message) ?? code },
          nextAction: `Axure GUI 出现阻塞模态框，请检查窗口并处理，或用 jobs({action:"cancel",id:"${job.id}"}) 取消任务。`,
        }),
      });
    }

    if (type === 'terminal' && TERMINAL_JOB_STATUSES.has(to)) {
      const summary = summarizeJobResult(job);
      const diag = to === 'failed'
        ? (Array.isArray(job.result?.diagnostics) ? job.result.diagnostics[0] : null)
        : null;
      const error = to === 'failed' ? extractJobError(job) : undefined;
      const level = to === 'failed' ? 'error' : to === 'cancelled' ? 'warning' : 'notice';
      return this.emitEvent({
        dedupeKey: `job:${job.id}:terminal`,
        name: `job.${to}`,
        level,
        source: 'jobs',
        resourceUri,
        autoUnsubscribeUri: resourceUri,
        data: compactObject({
          id: job.id,
          kind: job.type,
          from: from ?? null,
          to,
          phase: job.phase,
          durationMs,
          summary: Object.keys(summary).length ? summary : undefined,
          error,
          nextAction: jobNextAction(job, to, summary, diag),
        }),
      });
    }
    return null;
  }

  handleOperationTerminal(op, projectDir = null) {
    if (!op?.id || !TERMINAL_OP_STATUSES.has(op.status)) return null;
    const resolvedDir = projectDir ?? op.projectDir ?? this.trackedOperations.get(op.id)?.projectDir ?? null;
    this.trackedOperations.set(op.id, { ...op, ...(resolvedDir ? { projectDir: resolvedDir } : {}) });

    if (this.trackedOperations.size > this.maxEvents) {
      for (const [id,previous] of this.trackedOperations) {
        if (this.trackedOperations.size <= this.maxEvents) break;
        if (id !== op.id && TERMINAL_OP_STATUSES.has(previous.status)) this.trackedOperations.delete(id);
      }
    }
    const resourceUri = `zee-rp://operations/${op.id}`;
    const endIso = op.completedAt ?? op.failedAt ?? op.stoppedAt ?? op.updatedAt ?? new Date().toISOString();
    const durationMs = computeDurationMs(op.createdAt, endIso);
    const level = op.status === 'failed' || op.status === 'interrupted'
      ? 'error'
      : op.status === 'cancelled'
        ? 'warning'
        : op.sourceApplicability === 'stale-or-unavailable'
          ? 'warning'
          : 'notice';

    const summary = compactObject({
      kind: op.kind,
      binding: op.binding,
      sourceApplicability: op.sourceApplicability,
      resultSummary: op.resultSummary,
      resultPath: op.resultPath,
    });
    const error = (op.status === 'failed' || op.status === 'interrupted') && op.diagnostic
      ? compactObject({
        code: op.diagnostic.code ?? 'E_OPERATION_FAILED',
        message: cleanErrorExcerpt(op.diagnostic.message) ?? '长操作失败',
        stage: op.diagnostic.stage,
      })
      : undefined;

    return this.emitEvent({
      dedupeKey: `op:${op.id}:terminal`,
      name: `operation.${op.status}`,
      level,
      source: 'studio-operations',
      resourceUri,
      autoUnsubscribeUri: resourceUri,
      data: compactObject({
        id: op.id,
        kind: op.kind,
        requestKey: op.requestKey,
        projectDir: resolvedDir,
        from: 'running',
        to: op.status,
        phase: op.phase,
        durationMs,
        summary: Object.keys(summary).length ? summary : undefined,
        error,
        nextAction: operationNextAction(op),
      }),
    });
  }

  watchStudioOperation(op, { projectDir = null, checkOperation = null } = {}) {
    if (this.closed || !op?.id) return;
    const resolvedDir = projectDir ?? op.projectDir ?? null;
    this.trackedOperations.set(op.id, { ...op, ...(resolvedDir ? { projectDir: resolvedDir } : {}) });
    if (TERMINAL_OP_STATUSES.has(op.status)) {
      this.handleOperationTerminal(op, resolvedDir);
      return;
    }
    if (this.opWatchers.has(op.id) || typeof checkOperation !== 'function') return;

    let stopped = false;
    let checking = false;
    let rerun = false;
    let fsWatcher = null;
    let timer = null;

    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      if (fsWatcher) {
        try { fsWatcher.close(); } catch {}
        fsWatcher = null;
      }
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      this.opWatchers.delete(op.id);
    };

    const check = async () => {
      if (stopped || this.closed) return;
      if (checking) { rerun = true; return; }
      checking = true;
      try {
        const latest = await checkOperation();
        if (latest && latest.id) {
          this.trackedOperations.set(latest.id, { ...latest, ...(resolvedDir ? { projectDir: resolvedDir } : {}) });
          if (TERMINAL_OP_STATUSES.has(latest.status)) {
            cleanup();
            this.handleOperationTerminal(latest, resolvedDir);
            return;
          }
        }
      } catch {
        // Transient read errors during atomic state.json replace or shutdown are ignored.
      } finally {
        checking = false;
        if (rerun && !stopped && !this.closed) {
          rerun = false;
          setImmediate(() => { void check(); });
        }
      }
    };

    if (op.directory && existsSync(op.directory)) {
      try {
        fsWatcher = watch(op.directory, { persistent: false }, (_eventType, filename) => {
          if (!filename || filename === 'state.json') void check();
        });
        fsWatcher.on('error', () => {});
      } catch {
        fsWatcher = null;
      }
    }

    timer = setInterval(() => { void check(); }, this.fallbackPollMs);
    timer.unref?.();

    this.opWatchers.set(op.id, { close: cleanup });
    // Handle races where the operation already reached terminal state before watcher attached.
    setImmediate(() => { void check(); });
  }

  unwatchStudioOperation(id) {
    const watcher = this.opWatchers.get(id);
    if (watcher) watcher.close();
  }

  getTrackedOperation(id) {
    const op = this.trackedOperations.get(id);
    return op ? structuredClone(op) : null;
  }

  listEvents({ sinceCursor = null, id = null, limit = 50 } = {}) {
    const parsedSince = sinceCursor === null || sinceCursor === undefined || sinceCursor === ''
      ? 0
      : Number(sinceCursor);
    const minSeq = Number.isFinite(parsedSince) && parsedSince > 0 ? parsedSince : 0;
    const cap = Math.min(100, Math.max(1, Number(limit) || 50));
    const matched = this.events.filter(event => {
      if (Number(event.cursor) <= minSeq) return false;
      if (id && event.data?.id !== id) return false;
      return true;
    });
    const paged = sinceCursor != null && sinceCursor !== '';
    const events = structuredClone(paged ? matched.slice(0,cap) : matched.slice(-cap));
    const oldestCursor = this.events[0]?.cursor ?? null;
    const gap = paged && oldestCursor !== null && minSeq < Number(oldestCursor)-1;
    const hasMore = paged && matched.length > events.length;
    return {
      events,
      count: events.length,
      total: matched.length,
      cursor: paged && events.length ? events.at(-1).cursor : String(this.seq),
      latestCursor: String(this.seq), oldestCursor, gap, hasMore,
      truncated: gap || matched.length > events.length,
    };
  }

  async waitForEvents({ sinceCursor = null, id = null, waitMs = 0, limit = 50 } = {}) {
    const immediate = this.listEvents({ sinceCursor, id, limit });
    const clampedWait = Math.min(MAX_WAIT_MS, Math.max(0, Number(waitMs) || 0));
    if (immediate.count > 0 || immediate.gap || clampedWait === 0 || this.closed) return immediate;

    await new Promise(resolveWait => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(waiter);
        resolveWait();
      };
      const waiter = { id: id || null, terminalOnly: false, resolve: done };
      const timer = setTimeout(done, clampedWait);
      timer.unref?.();
      this.waiters.add(waiter);
    });
    return this.listEvents({ sinceCursor, id, limit });
  }

  async waitForJobTerminal(id, waitMs, getJob) {
    const current = getJob(id);
    const clampedWait = Math.min(MAX_WAIT_MS, Math.max(0, Number(waitMs) || 0));
    if (!current || TERMINAL_JOB_STATUSES.has(current.status) || clampedWait === 0 || this.closed) {
      return current;
    }
    await new Promise(resolveWait => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(waiter);
        resolveWait();
      };
      const waiter = { id, terminalOnly: true, resolve: done };
      const timer = setTimeout(done, clampedWait);
      timer.unref?.();
      this.waiters.add(waiter);
    });
    return getJob(id);
  }

  acknowledgeResource(id) {
    if (!id) return;
    for (const [eventId, event] of this.pendingHints) {
      if (event.data?.id === id) this.pendingHints.delete(eventId);
    }
  }

  acknowledgeEvents(events) {
    for (const event of events ?? []) {
      if (event?.eventId) this.pendingHints.delete(event.eventId);
    }
  }

  drainPendingHints({ excludeIds = [], max = 3 } = {}) {
    const excluded = new Set(excludeIds.filter(Boolean));
    const ready = [];
    for (const [eventId, event] of [...this.pendingHints.entries()]) {
      if (excluded.has(event.data?.id)) continue;
      this.pendingHints.delete(eventId);
      ready.push(event);
      if (ready.length >= max) break;
    }
    if (!ready.length) return null;
    return ready.map(formatEventHint);
  }

  getWorkspaceState({
    jobsList = [],
    totalJobs = jobsList.length,
    activeProfile = DEFAULT_MCP_PROFILE,
    protocolEra = null,
    strictProfile = false,
    hiddenTools = [],
    extensions = {},
  } = {}) {
    const activeJobs = jobsList
      .filter(job => job && !TERMINAL_JOB_STATUSES.has(job.status))
      .map(job => compactObject({
        id: job.id,
        kind: job.type,
        status: job.status,
        phase: job.phase,
        createdAt: job.createdAt,
        resourceUri: `zee-rp://jobs/${job.id}`,
      }));
    const trackedOperations = [...this.trackedOperations.values()].slice(-20).map(op => compactObject({
      id: op.id,
      kind: op.kind,
      status: op.status,
      phase: op.phase,
      projectDir: op.projectDir ?? null,
      resourceUri: `zee-rp://operations/${op.id}`,
    }));
    const recentEvents = this.events.slice(-5).map(event => compactObject({
      eventId: event.eventId,
      cursor: event.cursor,
      name: event.name,
      level: event.level,
      timestamp: event.timestamp,
      source: event.source,
      resourceUri: event.resourceUri,
      id: event.data?.id,
      to: event.data?.to,
    }));
    return {
      server: {
        activeProfile,
        defaultProfile: DEFAULT_MCP_PROFILE,
        strictProfile: Boolean(strictProfile),
        protocolEra,
        hiddenToolCount: hiddenTools.length,
      },
      extensions: {
        events: Boolean(extensions.events),
        tasks: Boolean(extensions.tasks),
        skills: Boolean(extensions.skills),
      },
      activeJobs,
      totalJobs,
      trackedOperations,
      recentEvents,
      latestCursor: String(this.seq),
      resources: [
        'zee-rp://state',
        'zee-rp://events',
        'zee-rp://jobs',
        'zee-rp://jobs/{id}',
        'zee-rp://operations/{id}',
      ],
    };
  }

  consumeHiddenToolHint(toolName, activeProfile) {
    const key = `${activeProfile}:${toolName}`;
    if (this.hintedHiddenTools.has(key)) return null;
    this.hintedHiddenTools.add(key);
    const recommended = recommendProfileForTool(toolName);
    const profileAdvice = recommended !== 'full' && recommended !== activeProfile
      ? `--profile=${recommended} 或 --profile=full（环境变量 ZEE_MCP_PROFILE=${recommended} / full）`
      : '--profile=full（环境变量 ZEE_MCP_PROFILE=full）';
    return `工具 "${toolName}" 不在当前 "${activeProfile}" 档位清单内，已按兼容模式放行（每会话仅提示一次）。如需显式暴露并消除该提示，请在 MCP 启动参数加 ${profileAdvice}（加 --strict-profile 可强制拒绝越档调用）。`;
  }

  close() {
    this.closed = true;
    for (const watcher of [...this.opWatchers.values()]) {
      watcher.close();
    }
    this.opWatchers.clear();
    for (const waiter of [...this.waiters]) {
      waiter.resolve(null);
    }
    this.waiters.clear();
    this.eventListeners.clear();
    this.resourceSubscriptions.clear();
  }
}
