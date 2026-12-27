#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describeMcpProfile, MCP_PROFILES, profileTools, resolveMcpProfile } from '../scripts/mcp-profile.mjs';
import { discoveryInstructions, discoveryTools, discoverTools, unknownTool } from '../scripts/mcp-discovery.mjs';
import { createResidentCompiler } from '../scripts/compiler-resident.mjs';

let resident, shuttingDown = false;
const compilerContext = () => {
  if (shuttingDown || process.env.ZEE_DISABLE_RESIDENT_COMPILER === '1') return undefined;
  if (!resident || resident.closed) {
    try { resident = createResidentCompiler(); } catch { return undefined; }
  }
  return { compiler: resident };
};
const shutdownDaemons = async () => {
  shuttingDown = true;
  resident?.close();
  try {
    const { closeAssemblyDaemons } = await import('../tools/native-assembly/bridge.mjs');
    await closeAssemblyDaemons();
  } catch {}
};

const parseProfileFlag = argv => {
  const inline = argv.find(a => a.startsWith('--profile='));
  if (inline !== undefined) {
    const val = inline.slice('--profile='.length);
    if (!val) throw Object.assign(new Error(`--profile 缺少参数值；可选：${Object.keys(MCP_PROFILES).join(', ')}`), { code: 'E_MCP_PROFILE' });
    return val;
  }
  const idx = argv.indexOf('--profile');
  if (idx >= 0) {
    const next = argv[idx + 1];
    if (!next || next.startsWith('-')) {
      throw Object.assign(new Error(`--profile 缺少参数值；可选：${Object.keys(MCP_PROFILES).join(', ')}`), { code: 'E_MCP_PROFILE' });
    }
    return next;
  }
  return undefined;
};

const parseTaskPromoteMs = () => {
  const raw = process.env.ZEE_MCP_TASK_PROMOTE_MS;
  if (raw === undefined || raw === '') return 4000;
  const lowered = String(raw).trim().toLowerCase();
  if (lowered === 'off' || lowered === 'false' || lowered === 'none') return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 4000;
};

const STUDIO_OP_ID_RE = /^op_[0-9a-f-]{36}$/;
const STUDIO_OP_TOOLS = new Set(['studio_export', 'studio_design', 'studio_media', 'studio_merge', 'studio_operations']);
const ACTIVE_OP_STATUSES = new Set(['queued', 'running', 'cancelling']);

const appendHintBlock = (response, lines) => {
  if (!lines?.length || response?.resultType === 'task') return response;
  const content = Array.isArray(response.content) ? [...response.content] : [];
  content.push({ type: 'text', text: `<hint>\n${lines.join('\n')}\n</hint>` });
  return { ...response, content };
};

const attachNotificationsMeta = (response, notifications) => {
  if (!response?.structuredContent || typeof response.structuredContent !== 'object') return response;
  const structuredContent = { ...response.structuredContent, notifications };
  const content = Array.isArray(response.content) ? [...response.content] : [];
  if (content[0]?.type === 'text') content[0] = { type: 'text', text: JSON.stringify(structuredContent) };
  else content.unshift({ type: 'text', text: JSON.stringify(structuredContent) });
  return { ...response, structuredContent, content };
};

try {
  const argv = process.argv.slice(2);
  const activeProfile = resolveMcpProfile(parseProfileFlag(argv));
  const strictProfile = argv.includes('--strict-profile') || process.env.ZEE_MCP_STRICT_PROFILE === '1';
  const taskPromoteMs = parseTaskPromoteMs();
  process.env.ZEE_MCP_PROFILE = activeProfile;
  process.env.ZEE_MCP_STRICT_PROFILE = strictProfile ? '1' : '0';
  const profileAllow = profileTools(activeProfile, strictProfile);

  // Start the independent Python worker before loading the JS tool graph and
  // protocol. This overlaps imports on fresh processes; it never reads a plan.
  if (!profileAllow || profileAllow.has('generate_prototype')) compilerContext();
  const [
    { McpServer, ResourceTemplate, ResourceNotFoundError },
    { serveStdio },
    { listExposedMcpTools, callCommandTool, jobTools, validateInput },
    { JobManager },
    { McpEventHub },
    { createZeeRpEventsExtension, createZeeRpTasksExtension },
    { createZeeRpSkillsExtension },
    { mcpInstructions, packageVersion },
  ] = await Promise.all([
    import('@modelcontextprotocol/server'),
    import('@modelcontextprotocol/server/stdio'),
    import('../scripts/mcp-tools.mjs'),
    import('../scripts/jobs.mjs'),
    import('../scripts/mcp-events.mjs'),
    import('../scripts/mcp-v2-extensions.mjs'),
    import('../scripts/mcp-skills.mjs'),
    import('../scripts/authoring-workflow.mjs'),
  ]);

  const exposedTools = listExposedMcpTools({ profile: activeProfile, strict: strictProfile });
  const directNames = new Set(exposedTools.map(t => t.name));
  const catalog = new Map(listExposedMcpTools({ profile: 'full' }).map(tool => [tool.name, tool]));
  const profileMeta = describeMcpProfile(activeProfile, [...catalog.keys()], strictProfile);
  const gateways = new Map(discoveryTools.map(tool => [tool.name, tool]));

  // Process-wide singletons live outside the serveStdio factory because
  // probe-then-fallback may construct a throwaway probe instance first.
  const skillsExt = await createZeeRpSkillsExtension();
  const eventsAdapter = createZeeRpEventsExtension();
  let activeMcpServer = null;
  let activeEra = 'legacy';

  const eventHub = new McpEventHub({
    isModernEra: () => activeEra === 'modern',
    hasMatchingPushSubscriber: envelope => activeEra === 'modern' && eventsAdapter.hasMatchingPushSubscriber(envelope),
    onEmit: envelope => eventsAdapter.publishEnvelope(envelope),
    sendLoggingMessage: params => activeMcpServer?.server.sendLoggingMessage(params),
    sendResourceUpdated: params => activeMcpServer?.server.sendResourceUpdated(params),
  });
  const jobs = new JobManager({ onEvent: event => eventHub.handleJobEvent(event) });
  const tasksAdapter = createZeeRpTasksExtension({ jobs, eventHub });

  const createServer = ({ era }) => {
    const mcpServer = new McpServer(
      { name: 'zee-rp', version: packageVersion },
      {
        capabilities: {
          tools: { listChanged: false },
          logging: {},
          resources: { subscribe: true, listChanged: false },
        },
        instructions: profileMeta.discovery ? mcpInstructions + ' ' + discoveryInstructions : mcpInstructions,
        extensions: [eventsAdapter.extension, tasksAdapter.extension, skillsExt],
      }
    );

    activeMcpServer = mcpServer;
    activeEra = era;
    process.env.ZEE_MCP_PROTOCOL_ERA = era === 'modern' ? '2026-07-28' : '2025-11-25';

    const originalOnClose = mcpServer.server.onclose;
    mcpServer.server.onclose = () => {
      if (activeMcpServer === mcpServer) activeMcpServer = null;
      originalOnClose?.();
    };

    const jsonResource = (uriHref, payload) => ({
      contents: [{ uri: uriHref, mimeType: 'application/json', text: JSON.stringify(payload) }],
    });

    mcpServer.registerResource(
      'state',
      'zee-rp://state',
      { description: 'LOD 0 workspace snapshot (profile, era, active jobs, tracked ops, latest event cursor).', mimeType: 'application/json' },
      async uri => jsonResource(uri.href, eventHub.getWorkspaceState({
        jobsList: jobs.activeJobs(), totalJobs: jobs.size,
        activeProfile,
        protocolEra: process.env.ZEE_MCP_PROTOCOL_ERA,
        strictProfile,
        hiddenTools: profileMeta.hiddenTools,
        extensions: { events: era === 'modern', tasks: era === 'modern', skills: true },
      }))
    );

    mcpServer.registerResource(
      'events',
      'zee-rp://events',
      { description: 'Edge-triggered job and Studio operation events (cursor-ordered).', mimeType: 'application/json' },
      async uri => {
        const listed = eventHub.listEvents();
        eventHub.acknowledgeEvents(listed.events);
        return jsonResource(uri.href, listed);
      }
    );

    mcpServer.registerResource(
      'jobs',
      'zee-rp://jobs',
      { description: 'Current async jobs snapshot.', mimeType: 'application/json' },
      async uri => {
        const list = jobs.list();
        return jsonResource(uri.href, { count: list.length, jobs: list });
      }
    );

    mcpServer.registerResource(
      'job',
      new ResourceTemplate('zee-rp://jobs/{id}', { list: undefined }),
      { description: 'Single async job state and result.', mimeType: 'application/json' },
      async (uri, { id }) => {
        const jobId = String(id);
        let payload;
        try { payload = jobs.get(jobId); } catch { throw new ResourceNotFoundError(uri.href); }
        if (!payload) throw new ResourceNotFoundError(uri.href);
        eventHub.acknowledgeResource(jobId);
        return jsonResource(uri.href, payload);
      }
    );

    mcpServer.registerResource(
      'operation',
      new ResourceTemplate('zee-rp://operations/{id}', { list: undefined }),
      { description: 'Tracked Studio durable operation state.', mimeType: 'application/json' },
      async (uri, { id }) => {
        const opId = String(id);
        let op = eventHub.getTrackedOperation(opId);
        if (op?.projectDir && existsSync(op.projectDir)) {
          try {
            const { StudioOperations } = await import('../studio/operations.mjs');
            op = await new StudioOperations(op.projectDir).get({ id: opId, includeResult: true });
          } catch { /* fall back to cached snapshot */ }
        }
        if (!op) throw new ResourceNotFoundError(uri.href);
        eventHub.acknowledgeResource(opId);
        return jsonResource(uri.href, op);
      }
    );

    mcpServer.server.setRequestHandler('tools/list', async () => ({ tools: exposedTools }));

    mcpServer.server.setRequestHandler('logging/setLevel', async request => {
      eventHub.setLogLevel(request.params.level);
      return {};
    });

    mcpServer.server.setRequestHandler('resources/subscribe', async request => {
      eventHub.subscribeResource(request.params.uri);
      return {};
    });

    mcpServer.server.setRequestHandler('resources/unsubscribe', async request => {
      eventHub.unsubscribeResource(request.params.uri);
      return {};
    });

    mcpServer.server.setRequestHandler('tools/call', async (request, ctx) => {
      try {
        let name = request.params.name;
        let input = request.params.arguments ?? {};
        const gateway = gateways.get(name);
        // Resolve once, before the shared job, task, validation and event paths.
        // The catalog excludes both gateways and all unregistered commands.
        if (gateway && profileMeta.discovery) {
          validateInput(gateway.inputSchema, input);
          if (name === 'discover_tools') {
            const value = discoverTools(catalog, directNames, input);
            const response = { isError: false, structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] };
            return appendHintBlock(response, eventHub.drainPendingHints({ max: 3 }));
          }
          if (!catalog.has(input.name)) throw unknownTool(input.name);
          name = input.name;
          input = input.arguments;
        }
        const isHiddenInProfile = catalog.has(name) && !directNames.has(name);
        if ((gateway && !profileMeta.discovery) || (isHiddenInProfile && strictProfile)) {
          const value = {
            status: 'error',
            code: 'E_TOOL_NOT_IN_PROFILE',
            activeProfile,
            tool: name,
            availableTools: [...directNames],
            diagnostics: [{
              code: 'E_TOOL_NOT_IN_PROFILE',
              pointer: '/name',
              message: `工具 "${name}" 不在当前 "${activeProfile}" 档位的调用范围内。`,
              nextAction: '请从 availableTools 中选择工具直接调用。',
            }],
          };
          return { isError: true, structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] };
        }
        const excludeIds = [];
        let response;

        const isGenOrRevise = name === 'generate_prototype' || name === 'revise_prototype';
        const useResident = name === 'generate_prototype' && input.verifyMode === 'fast'
          && input.spec && typeof input.spec === 'object' && !input.verify && !input.design
          && !input.variants?.length && !input.program && !input.programs && !input.baseRp && !input.source && !input.sourcePath;
        const supportsAsyncJob = isGenOrRevise && !(name === 'generate_prototype' && (input.includeImage || input.verify));

        if (isGenOrRevise && input.async === true) {
          validateInput(catalog.get(name).inputSchema, input);
          if (name === 'generate_prototype' && input.includeImage) {
            throw Object.assign(new Error('includeImage:true 需要同步生成，请省略 async 或通过任务结果读取预览路径。'), { code: 'E_PREVIEW_IMAGE_ASYNC' });
          }
          if (name === 'generate_prototype' && input.verify) {
            throw Object.assign(new Error('verify:true 需要同步运行浏览器行为验证，请省略 async 或生成后调用 verify_prototype。'), { code: 'E_VERIFY_ASYNC' });
          }
          const started = name === 'revise_prototype' ? jobs.startRevision(input) : jobs.startGeneration(input);
          if (tasksAdapter.canUseTasks(ctx)) {
            return await tasksAdapter.attachJobToTask(ctx, started.id, { toolName: name, initialPhase: started.phase ?? started.status });
          }
          const value = {
            ...started,
            notifications: { mode: 'push', logger: 'zee-rp.events', resourceUri: `zee-rp://jobs/${started.id}` },
          };
          excludeIds.push(started.id);
          response = { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: false };
        } else if (supportsAsyncJob && tasksAdapter.canUseTasks(ctx) && taskPromoteMs !== null && input.async !== false) {
          validateInput(catalog.get(name).inputSchema, input);
          const raced = await tasksAdapter.raceJobOrPromoteToTask(ctx, {
            startJob: () => (name === 'revise_prototype' ? jobs.startRevision(input) : jobs.startGeneration(input,
              useResident && JSON.stringify(input.spec).length<=65536 ? compilerContext() : undefined)),
            toolName: name,
            promoteAfterMs: taskPromoteMs,
          });
          if (raced.promoted) return raced.task;
          excludeIds.push(raced.jobId);
          response = raced.result;
        } else {
          const tool = jobTools.find(t => t.name === name);
          if (!tool) {
            response = await callCommandTool(name, input, useResident ? compilerContext() : undefined);
            if (STUDIO_OP_TOOLS.has(name) && response && !response.isError) {
              const op = response.structuredContent;
              if (op && typeof op.id === 'string' && STUDIO_OP_ID_RE.test(op.id)) {
                const opProjectDir = op.directory ? dirname(dirname(op.directory)) : (input.projectDir ? resolve(input.projectDir) : null);
                if (name === 'studio_operations' && input.action === 'get') {
                  eventHub.acknowledgeResource(op.id);
                  excludeIds.push(op.id);
                }
                const readOperation = async (includeResult = false) => {
                  if (op.directory && existsSync(op.directory) && opProjectDir) {
                    const { StudioOperations } = await import('../studio/operations.mjs');
                    return new StudioOperations(opProjectDir).get({ id: op.id, includeResult });
                  }
                  const polled = await callCommandTool('studio_operations', {
                    action: 'get',
                    id: op.id,
                    ...(includeResult ? { includeResult: true } : {}),
                    ...(input.url ? { url: input.url } : {}),
                    ...(input.port ? { port: input.port } : {}),
                    ...(opProjectDir ? { projectDir: opProjectDir } : {}),
                  });
                  return polled?.isError ? null : polled?.structuredContent ?? null;
                };
                if (ACTIVE_OP_STATUSES.has(op.status)) {
                  eventHub.watchStudioOperation(op, { projectDir: opProjectDir, checkOperation: () => readOperation(false) });
                }
                if (input.async === true) {
                  if (ACTIVE_OP_STATUSES.has(op.status) && tasksAdapter.canUseTasks(ctx)) {
                    const cancelOp = async () => {
                      await callCommandTool('studio_operations', {
                        action: 'cancel',
                        id: op.id,
                        ...(input.url ? { url: input.url } : {}),
                        ...(input.port ? { port: input.port } : {}),
                        ...(opProjectDir ? { projectDir: opProjectDir } : {}),
                      });
                    };
                    return await tasksAdapter.attachOperationToTask(
                      ctx,
                      { ...op, projectDir: opProjectDir },
                      { toolName: name, getFullOperation: () => readOperation(true), cancelOp }
                    );
                  }
                  excludeIds.push(op.id);
                  response = attachNotificationsMeta(response, {
                    mode: 'push',
                    logger: 'zee-rp.events',
                    resourceUri: `zee-rp://operations/${op.id}`,
                  });
                }
              }
            }
          } else {
            validateInput(tool.inputSchema, input);
            let value;
            if (name === 'gui_roundtrip') {
              const started = await jobs.startRoundtrip(input);
              if (!input.wait && tasksAdapter.canUseTasks(ctx)) {
                return await tasksAdapter.attachJobToTask(ctx, started.id, { toolName: name, initialPhase: started.phase ?? started.status });
              }
              value = input.wait
                ? started
                : {
                  ...started,
                  notifications: { mode: 'push', logger: 'zee-rp.events', resourceUri: `zee-rp://jobs/${started.id}` },
                };
              excludeIds.push(started.id);
              if (input.wait) eventHub.acknowledgeResource(started.id);
            } else {
              if ((input.action === 'get' || input.action === 'cancel') && !input.id) {
                throw new Error(`jobs(${input.action}) 必须提供任务 id`);
              }
              if (input.action === 'list' && input.id !== undefined) {
                throw new Error('jobs(list) 不接受 id 参数');
              }
              if (input.action === 'list') {
                const list = jobs.list();
                value = { status: 'completed', count: list.length, jobs: list };
              } else if (input.action === 'get') {
                value = input.waitMs > 0
                  ? await eventHub.waitForJobTerminal(input.id, input.waitMs, id => jobs.get(id))
                  : jobs.get(input.id);
                eventHub.acknowledgeResource(input.id);
                excludeIds.push(input.id);
              } else if (input.action === 'cancel') {
                value = jobs.cancel(input.id);
                eventHub.acknowledgeResource(input.id);
                excludeIds.push(input.id);
              } else if (input.action === 'events') {
                const evRes = input.waitMs > 0
                  ? await eventHub.waitForEvents({ sinceCursor: input.sinceCursor, id: input.id, limit: input.limit, waitMs: input.waitMs })
                  : eventHub.listEvents({ sinceCursor: input.sinceCursor, id: input.id, limit: input.limit });
                eventHub.acknowledgeEvents(evRes.events);
                for (const ev of evRes.events) if (ev.data?.id) excludeIds.push(ev.data.id);
                value = { status: 'completed', ...evRes };
              } else {
                throw new Error(`未知 jobs action: ${input.action}`);
              }
            }
            response = { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: value?.status === 'failed' };
          }
        }

        const hiddenHint = isHiddenInProfile && !gateway ? eventHub.consumeHiddenToolHint(name, activeProfile) : null;
        const eventHints = eventHub.drainPendingHints({ excludeIds, max: 3 }) ?? [];
        const workflowHint = profileMeta.discovery && name === 'studio_describe' && input.topic === 'workflow'
          ? '工作流中的工具未直接列出时，先用 discover_tools({name}) 查询，再用 invoke_tool({name,arguments}) 调用。' : null;
        return appendHintBlock(response, [...eventHints, hiddenHint, workflowHint].filter(Boolean));
      } catch (error) {
        const value = {
          status: 'failed',
          diagnostics: [{
            code: error.code ?? 'E_TOOL_ARGUMENT',
            message: error.message,
            nextAction: '检查工具参数、输入文件与输出路径；原文件保留。',
          }],
        };
        return { isError: true, structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] };
      }
    });

    return mcpServer;
  };

  let cleanedUp = false;
  const cleanupAll = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    eventHub.close();
    eventsAdapter.close();
    tasksAdapter.close();
    void jobs.close();
    void shutdownDaemons();
  };

  const stdioHandle = serveStdio(({ era }) => createServer({ era }), {
    onerror: error => console.error('[zee-rp mcp]', error.message),
  });

  process.stdin.once('end', cleanupAll);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, async () => {
      if (cleanedUp) return;
      cleanedUp = true;
      eventHub.close();
      eventsAdapter.close();
      tasksAdapter.close();
      await Promise.all([jobs.close(), shutdownDaemons()]);
      await stdioHandle.close();
      process.exit(0);
    });
  }
} catch (error) {
  resident?.close();
  console.error(error.code === 'ERR_MODULE_NOT_FOUND' ? 'MCP 依赖缺失，请在 zee-rp 源码目录运行 npm ci --ignore-scripts。核心 CLI 无需安装依赖。' : error.message);
  process.exitCode = 1;
}
