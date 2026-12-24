// Thin adapter isolating experimental @modelcontextprotocol/server v2.6.0
// extensions (SEP-3415 Events & SEP-2663 Tasks). Zero static dependency on studio/*.
import { fromJsonSchema } from '@modelcontextprotocol/server';
import { EventsExtension } from '@modelcontextprotocol/server/ext/events';
import { InMemoryTaskStore, TasksExtension, declaresTasksExtension } from '@modelcontextprotocol/server/ext/tasks';
import { TERMINAL_JOB_STATUSES, TERMINAL_OP_STATUSES } from './mcp-events.mjs';

const JOB_EVENT_INPUT_SCHEMA = fromJsonSchema({
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Filter by async job id' },
    kind: { type: 'string', description: 'Filter by job kind (generate/revise/gui-roundtrip)' },
    status: { type: 'string', description: 'Filter by status (completed/failed/cancelled/anomaly)' },
  },
  additionalProperties: false,
});

const JOB_EVENT_PAYLOAD_SCHEMA = fromJsonSchema({
  type: 'object',
  properties: {
    id: { type: 'string' },
    kind: { type: 'string' },
    from: { type: ['string', 'null'] },
    to: { type: 'string' },
    phase: { type: ['string', 'null'] },
    durationMs: { type: ['number', 'null'] },
    summary: { type: 'object' },
    error: { type: 'object' },
    anomaly: { type: 'object' },
    nextAction: { type: 'string' },
    resourceUri: { type: 'string' },
    level: { type: 'string' },
    cursor: { type: 'string' },
  },
  required: ['id', 'to', 'nextAction', 'resourceUri'],
});

const OP_EVENT_INPUT_SCHEMA = fromJsonSchema({
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Filter by Studio operation id (op_*)' },
    kind: { type: 'string', description: 'Filter by operation kind' },
    projectDir: { type: 'string', description: 'Filter by Studio project directory' },
    status: { type: 'string', description: 'Filter by terminal status (succeeded/failed/cancelled/interrupted)' },
  },
  additionalProperties: false,
});

const OP_EVENT_PAYLOAD_SCHEMA = fromJsonSchema({
  type: 'object',
  properties: {
    id: { type: 'string' },
    kind: { type: 'string' },
    requestKey: { type: 'string' },
    projectDir: { type: ['string', 'null'] },
    from: { type: ['string', 'null'] },
    to: { type: 'string' },
    phase: { type: ['string', 'null'] },
    durationMs: { type: ['number', 'null'] },
    summary: { type: 'object' },
    error: { type: 'object' },
    nextAction: { type: 'string' },
    resourceUri: { type: 'string' },
    level: { type: 'string' },
    cursor: { type: 'string' },
  },
  required: ['id', 'to', 'nextAction', 'resourceUri'],
});

export function formatJobFinalToolResult(job) {
  const payload = job?.result && typeof job.result === 'object' ? job.result : job;
  const isError = job?.status === 'failed' || payload?.status === 'failed';
  return {
    isError,
    structuredContent: payload,
    content: [{ type: 'text', text: JSON.stringify(payload) }, ...(job?.images ?? [])],
  };
}

export function formatOperationFinalToolResult(op) {
  const isError = op?.status === 'failed' || op?.status === 'interrupted';
  return {
    isError,
    structuredContent: op,
    content: [{ type: 'text', text: JSON.stringify(op) }],
  };
}

function sourceKeyOf(source) {
  if (source === 'jobs' || source === 'job') return 'job';
  if (source === 'studio-operations' || source === 'operation') return 'operation';
  return null;
}

export function createZeeRpEventsExtension() {
  const extension = new EventsExtension();
  const pushSubscribers = {
    job: new Map(),
    operation: new Map(),
  };

  const trackSubscribe = key => (ctx, args) => {
    if (ctx.mode === 'push') pushSubscribers[key].set(ctx.subscriptionId, args);
  };
  const matchesJob = (event, args) => {
    const data = event.data ?? {};
    if (args?.id && data.id !== args.id) return false;
    if (args?.kind && data.kind !== args.kind) return false;
    if (args?.status === 'anomaly') return Boolean(data.anomaly);
    return !args?.status || data.to === args.status;
  };
  const matchesOperation = (event, args) => {
    const data = event.data ?? {};
    if (args?.id && data.id !== args.id) return false;
    if (args?.kind && data.kind !== args.kind) return false;
    if (args?.projectDir && data.projectDir !== args.projectDir) return false;
    return !args?.status || data.to === args.status;
  };
  const trackUnsubscribe = key => ctx => {
    pushSubscribers[key].delete(ctx.subscriptionId);
  };

  const jobHandle = extension.registerEvent('job.changed', {
    emitOnly: true,
    description: 'Edge-triggered async job state transitions (completed/failed/cancelled) and blocking anomalies.',
    inputSchema: JOB_EVENT_INPUT_SCHEMA,
    payloadSchema: JOB_EVENT_PAYLOAD_SCHEMA,
    match: (_ctx, event, args) => matchesJob(event, args),
    onSubscribe: trackSubscribe('job'),
    onUnsubscribe: trackUnsubscribe('job'),
  });

  const opHandle = extension.registerEvent('operation.changed', {
    emitOnly: true,
    description: 'Edge-triggered durable Studio operation terminal transitions (succeeded/failed/cancelled/interrupted).',
    inputSchema: OP_EVENT_INPUT_SCHEMA,
    payloadSchema: OP_EVENT_PAYLOAD_SCHEMA,
    match: (_ctx, event, args) => matchesOperation(event, args),
    onSubscribe: trackSubscribe('operation'),
    onUnsubscribe: trackUnsubscribe('operation'),
  });

  return {
    extension,
    publishEnvelope(envelope) {
      if (!envelope?.data?.id) return;
      const key = sourceKeyOf(envelope.source);
      const data = {
        ...envelope.data,
        resourceUri: envelope.resourceUri,
        level: envelope.level,
        cursor: envelope.cursor,
      };
      const event = { eventId: envelope.eventId, timestamp: envelope.timestamp, data };
      if (key === 'job') {
        void Promise.resolve(jobHandle.emit(event)).catch(() => {});
      } else if (key === 'operation') {
        void Promise.resolve(opHandle.emit(event)).catch(() => {});
      }
    },
    hasMatchingPushSubscriber(envelope) {
      const key = sourceKeyOf(envelope?.source);
      if (!key || !envelope.data?.id) return false;
      const matches = key === 'job' ? matchesJob : matchesOperation;
      for (const args of pushSubscribers[key].values()) {
        if (matches(envelope, args)) return true;
      }
      return false;
    },
    getSubscriberCounts() {
      return {
        job: pushSubscribers.job.size,
        operation: pushSubscribers.operation.size,
      };
    },
    close() {
      pushSubscribers.job.clear();
      pushSubscribers.operation.clear();
      try { jobHandle.remove?.(); } catch {}
      try { opHandle.remove?.(); } catch {}
    },
  };
}

export function createZeeRpTasksExtension({ jobs, eventHub }) {
  const store = new InMemoryTaskStore();
  const extension = new TasksExtension(store, {
    defaultTtlMs: 3_600_000,
    defaultPollIntervalMs: 500,
  });
  const activeUnsubs = new Set();

  const trackUnsub = fn => {
    activeUnsubs.add(fn);
    return () => {
      if (!activeUnsubs.delete(fn)) return;
      fn();
    };
  };

  const attachJobToTask = async (ctx, jobId, { toolName, initialPhase = null, formatFinalResult = formatJobFinalToolResult } = {}) => {
    const task = await extension.create(ctx, {
      pollIntervalMs: 500,
      context: { tool: toolName, jobId },
    });
    const handle = store.handle(task.taskId);

    let settled = false;
    let cleanup = () => {};
    const settleJob = job => {
      if (settled) return;
      settled = true;
      cleanup();
      eventHub.acknowledgeResource(jobId);
      void handle.complete(formatFinalResult(job)).catch(() => {});
    };

    const rawUnsub = jobs.subscribe(ev => {
      if (settled || ev?.job?.id !== jobId) return;
      if (ev.type === 'state' || ev.type === 'anomaly') {
        const msg = ev.type === 'anomaly'
          ? `blocked: ${ev.code ?? 'E_JOB_ANOMALY'}`
          : (ev.job.phase ?? ev.to ?? 'running');
        void handle.status(String(msg)).catch(() => {});
      } else if (ev.type === 'terminal' && TERMINAL_JOB_STATUSES.has(ev.to)) {
        settleJob(ev.job);
      }
    });
    cleanup = trackUnsub(rawUnsub);

    handle.signal.addEventListener('abort', () => {
      if (settled) return;
      settled = true;
      cleanup();
      try { jobs.cancel(jobId); } catch {}
    }, { once: true });

    const current = jobs.get(jobId,{attachments:true});
    if (current && TERMINAL_JOB_STATUSES.has(current.status)) {
      settleJob(current);
      return task;
    }
    if (initialPhase || current?.phase) {
      await handle.status(String(initialPhase ?? current.phase)).catch(() => {});
    }
    const afterStatus = jobs.get(jobId,{attachments:true});
    if (!settled && afterStatus && TERMINAL_JOB_STATUSES.has(afterStatus.status)) {
      settleJob(afterStatus);
    }

    return task;
  };

  const attachOperationToTask = async (ctx, op, { toolName, getFullOperation, cancelOp, formatFinalResult = formatOperationFinalToolResult } = {}) => {
    const task = await extension.create(ctx, {
      pollIntervalMs: 500,
      context: { tool: toolName, operationId: op.id, ...(op.projectDir ? { projectDir: op.projectDir } : {}) },
    });
    const handle = store.handle(task.taskId);

    let settled = false;
    let cleanup = () => {};
    const settleOp = fallbackOp => {
      if (settled) return;
      settled = true;
      cleanup();
      eventHub.acknowledgeResource(op.id);
      void (async () => {
        const full = (await getFullOperation?.().catch(() => null)) ?? eventHub.getTrackedOperation(op.id) ?? fallbackOp;
        await handle.complete(formatFinalResult(full));
      })().catch(() => {});
    };

    const rawUnsub = eventHub.subscribe(envelope => {
      if (settled || envelope?.source !== 'studio-operations' || envelope.data?.id !== op.id) return;
      if (!TERMINAL_OP_STATUSES.has(envelope.data?.to)) return;
      settleOp(op);
    });
    cleanup = trackUnsub(rawUnsub);

    handle.signal.addEventListener('abort', () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (typeof cancelOp === 'function') {
        void Promise.resolve(cancelOp()).catch(() => {});
      }
    }, { once: true });

    const tracked = eventHub.getTrackedOperation(op.id) ?? op;
    if (TERMINAL_OP_STATUSES.has(tracked.status)) {
      settleOp(tracked);
      return task;
    }
    if (tracked.phase) {
      await handle.status(String(tracked.phase)).catch(() => {});
    }
    const afterStatus = eventHub.getTrackedOperation(op.id);
    if (!settled && afterStatus && TERMINAL_OP_STATUSES.has(afterStatus.status)) {
      settleOp(afterStatus);
    }

    return task;
  };

  const raceJobOrPromoteToTask = async (ctx, { startJob, toolName, promoteAfterMs = 4000, formatFinalResult = formatJobFinalToolResult }) => {
    const started = startJob();
    const jobId = started.id;
    const immediate = jobs.get(jobId,{attachments:true});
    if (immediate && TERMINAL_JOB_STATUSES.has(immediate.status)) {
      eventHub.acknowledgeResource(jobId);
      return { promoted: false, jobId, result: formatFinalResult(immediate) };
    }
    if (promoteAfterMs <= 0) {
      const task = await attachJobToTask(ctx, jobId, { toolName, initialPhase: started.phase ?? started.status, formatFinalResult });
      return { promoted: true, jobId, task };
    }

    const finishedJob = await new Promise(resolveWait => {
      let done = false;
      const finish = job => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        unsub();
        resolveWait(job);
      };
      const unsub = jobs.subscribe(ev => {
        if (ev?.job?.id === jobId && ev.type === 'terminal' && TERMINAL_JOB_STATUSES.has(ev.to)) {
          finish(ev.job);
        }
      });
      const timer = setTimeout(() => finish(null), promoteAfterMs);
      timer.unref?.();
      // Guard against synchronous/fast completion between startJob and subscribe
      const check = jobs.get(jobId,{attachments:true});
      if (check && TERMINAL_JOB_STATUSES.has(check.status)) finish(check);
    });

    if (finishedJob) {
      eventHub.acknowledgeResource(jobId);
      return { promoted: false, jobId, result: formatFinalResult(finishedJob) };
    }
    const task = await attachJobToTask(ctx, jobId, { toolName, formatFinalResult });
    return { promoted: true, jobId, task };
  };

  return {
    extension,
    store,
    canUseTasks: ctx => declaresTasksExtension(ctx),
    attachJobToTask,
    attachOperationToTask,
    raceJobOrPromoteToTask,
    close() {
      for (const unsub of [...activeUnsubs]) {
        activeUnsubs.delete(unsub);
        try { unsub(); } catch {}
      }
      try { store.close?.(); } catch {}
    },
  };
}
