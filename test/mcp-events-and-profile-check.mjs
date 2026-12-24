import { readFileSync, writeFileSync } from 'node:fs';
import { readRp } from '../scripts/rp-read.mjs';
import { findChromeExecutable } from '../studio/cdp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { realpathSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { EventsClientExtension } from '@modelcontextprotocol/client/ext/events';
import { TasksClientExtension } from '@modelcontextprotocol/client/ext/tasks';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { McpEventHub } from '../scripts/mcp-events.mjs';
import { ZEE_RP_SKILL_NAMES } from '../scripts/mcp-skills.mjs';
import { resolveMcpProfile, DEFAULT_MCP_PROFILE, listExposedMcpTools } from '../scripts/mcp-tools.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const mcpEntry = join(root, 'bin/mcp.mjs');

const MINIMAL_SPEC = {
  language: 'rp/1',
  target: 9,
  pages: [
    {
      id: 'home',
      name: '首页',
      canvas: { w: 420, h: 320 },
      root: {
        type: 'box',
        id: 'root',
        layout: 'column',
        padding: 16,
        children: [{ type: 'label', id: 'title', text: 'Push Test', w: 240, h: 36 }],
      },
    },
  ],
};

const INVALID_SPEC = {
  language: 'rp/1',
  pages: [{ id: 'bad', root: { type: 'unknown-shape', id: 'bad' } }],
};

async function waitFor(check, { timeoutMs = 30000, intervalMs = 25, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await check();
    if (val) return val;
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function withClient({ args = [], env = {}, cwd = undefined, clientOptions = {} }, fn) {
  const mergedEnv = Object.fromEntries(
    Object.entries({ ...process.env, ...env }).filter(([, v]) => typeof v === 'string')
  );
  delete mergedEnv.ZEE_MCP_PROFILE;
  delete mergedEnv.ZEE_MCP_STRICT_PROFILE;
  delete mergedEnv.ZEE_MCP_TASK_PROMOTE_MS;
  for (const key of ['ZEE_MCP_PROFILE', 'ZEE_MCP_STRICT_PROFILE', 'ZEE_MCP_TASK_PROMOTE_MS']) {
    if (Object.hasOwn(env, key) && typeof env[key] === 'string') {
      mergedEnv[key] = env[key];
    }
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [mcpEntry, ...args],
    cwd,
    env: mergedEnv,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'mcp-events-and-profile-check', version: '2.0.0' }, clientOptions);
  const logs = [];
  const resourceUpdates = [];
  client.setNotificationHandler('notifications/message', notification => {
    logs.push(notification.params);
  });
  client.setNotificationHandler('notifications/resources/updated', notification => {
    resourceUpdates.push(notification.params);
  });

  try {
    await client.connect(transport);
    return await fn({ client, logs, resourceUpdates });
  } finally {
    await client.close();
  }
}

function parseFirstJson(response) {
  assert.ok(response?.content?.[0]?.type === 'text', 'Expected text payload in content[0]');
  return JSON.parse(response.content[0].text);
}

test('default profile is author (15 tools < 16KB), full exposes 30 tools, compat hints route & throttle, strict rejects, and zee-rp://state serves LOD 0', async () => {
  const work = mkdtempSync(join(realpathSync.native(tmpdir()), 'zee-mcp-profile-'));
  try {
    assert.equal(DEFAULT_MCP_PROFILE, 'author');
    assert.equal(resolveMcpProfile(), 'author');
    const authorSchemaChars = JSON.stringify(listExposedMcpTools({ profile: 'author' })).length;
    const fullSchemaChars = JSON.stringify(listExposedMcpTools({ profile: 'full' })).length;
    assert.ok(authorSchemaChars <= 16000, `Expected author (${authorSchemaChars}) <= 16000`);
    assert.ok(authorSchemaChars < fullSchemaChars * 0.5, `Expected author (${authorSchemaChars}) < 50% of full (${fullSchemaChars})`);

    // Default startup -> author (15 tools) + compat mode with one-time throttled <hint>
    await withClient({ cwd: work, env: { AXURE_WRITE_ROOT: work } }, async ({ client }) => {
      assert.equal(client.getProtocolEra(), 'legacy');
      const { tools } = await client.listTools();
      const names = tools.map(t => t.name);
      assert.equal(names.length, 15);
      for (const hidden of [
        'rp_inspect', 'rp_patch', 'rp_command', 'preview_prototype',
        'studio_design', 'studio_scenario', 'studio_stage', 'studio_media', 'studio_merge',
        'diagnose_prototype', 'sync_prototype', 'generate_from_image', 'prototype_recipe',
        'axure_open', 'axure_save',
      ]) {
        assert.ok(!names.includes(hidden), `${hidden} should not be exposed in default author profile`);
      }

      const rt = parseFirstJson(await client.callTool({ name: 'runtime_info', arguments: {} }));
      assert.equal(rt.mcpProfile, 'author');
      assert.equal(rt.defaultProfile, 'author');
      assert.equal(rt.toolCount, 15);
      assert.equal(rt.hiddenToolCount, 15);
      assert.equal(rt.protocolEra, '2025-11-25');
      assert.ok(rt.profileGuide);
      assert.ok(rt.profileSwitchHint);

      // LOD 0 workspace state snapshot
      const stateRes = await client.readResource({ uri: 'zee-rp://state' });
      const state = JSON.parse(stateRes.contents[0].text);
      assert.equal(state.server.activeProfile, 'author');
      assert.equal(state.server.protocolEra, '2025-11-25');
      assert.equal(state.server.hiddenToolCount, 15);
      assert.deepEqual(state.extensions, { events: false, tasks: false, skills: true });
      assert.ok(state.resources.includes('zee-rp://state'));

      // Compatibility pass-through on hidden tool: recommends best profile, throttles to once per session.
      const firstCall = await client.callTool({ name: 'rp_inspect', arguments: { view: 'state' } });
      assert.equal(firstCall.content.length, 2);
      assert.ok(parseFirstJson(firstCall), 'content[0].text must remain pure JSON');
      assert.match(firstCall.content[1].text, /^<hint>\n[\s\S]*rp_inspect[\s\S]*--profile=core[\s\S]*--profile=full[\s\S]*\n<\/hint>$/);

      const secondCall = await client.callTool({ name: 'rp_inspect', arguments: { view: 'state' } });
      assert.equal(secondCall.content.length, 1, 'Hidden-tool migration hint must be throttled to once per session');
    });

    // Explicit --profile=full overrides env ZEE_MCP_PROFILE=core
    await withClient({ cwd: work, args: ['--profile=full'], env: { ZEE_MCP_PROFILE: 'core' } }, async ({ client }) => {
      const { tools } = await client.listTools();
      assert.equal(tools.length, 30);
      const rt = parseFirstJson(await client.callTool({ name: 'runtime_info', arguments: {} }));
      assert.equal(rt.mcpProfile, 'full');
      assert.equal(rt.hiddenToolCount, 0);
      assert.equal(rt.profileSwitchHint, undefined);
    });

    // Env ZEE_MCP_PROFILE=full also exposes all 30 tools
    await withClient({ cwd: work, env: { ZEE_MCP_PROFILE: 'full' } }, async ({ client }) => {
      const { tools } = await client.listTools();
      assert.equal(tools.length, 30);
    });

    // Strict mode (--strict-profile) rejects hidden tool calls cleanly
    await withClient({ cwd: work, args: ['--strict-profile'] }, async ({ client }) => {
      const rejected = await client.callTool({ name: 'rp_inspect', arguments: { view: 'state' } });
      assert.equal(rejected.isError, true);
      const body = parseFirstJson(rejected);
      assert.equal(body.code, 'E_TOOL_NOT_IN_PROFILE');
      assert.equal(body.activeProfile, 'author');
      assert.equal(body.availableTools.length, 15);
      assert.match(body.diagnostics[0].nextAction, /--profile=full/);
    });

    // Strict mode via env ZEE_MCP_STRICT_PROFILE=1
    await withClient({ cwd: work, env: { ZEE_MCP_STRICT_PROFILE: '1' } }, async ({ client }) => {
      const rejected = await client.callTool({ name: 'rp_command', arguments: { action: 'describe' } });
      assert.equal(rejected.isError, true);
      assert.equal(parseFirstJson(rejected).code, 'E_TOOL_NOT_IN_PROFILE');
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('Legacy 2025-11-25 stdio pushes edge-triggered job & Studio operation notifications with filter, cursor replay, waitMs, and passive <hint>', { timeout: 90000 }, async () => {
  const work = mkdtempSync(join(realpathSync.native(tmpdir()), 'zee-mcp-events-legacy-'));
  const projectDir = join(work, 'proj');
  try {
    await withClient({ cwd: work, env: { AXURE_WRITE_ROOT: work } }, async ({ client, logs, resourceUpdates }) => {
      await client.subscribeResource({ uri: 'zee-rp://events' });

      // 1. Successful async generation: zero polling, exactly 1 push notification.
      const outRp = join(work, 'ok.rp');
      const startOk = await client.callTool({
        name: 'generate_prototype',
        arguments: { spec: MINIMAL_SPEC, output: outRp, async: true },
      });
      assert.ok(!startOk.isError, startOk.content[0].text);
      const okJob = parseFirstJson(startOk);
      assert.equal(okJob.notifications?.mode, 'push');
      assert.equal(okJob.notifications?.resourceUri, `zee-rp://jobs/${okJob.id}`);
      await client.subscribeResource({ uri: okJob.notifications.resourceUri });

      const okEvent = await waitFor(
        () => logs.find(l => l.data?.data?.id === okJob.id),
        { timeoutMs: 30000, label: 'job.completed notification' }
      );
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(logs.filter(l => l.data?.data?.id === okJob.id).length, 1);
      assert.equal(okEvent.level, 'notice');
      assert.equal(okEvent.logger, 'zee-rp.events');
      assert.equal(okEvent.data.name, 'job.completed');
      assert.equal(okEvent.data.data.to, 'completed');
      assert.equal(okEvent.data.data.summary.output, outRp);
      assert.match(okEvent.data.data.summary.outputSha256, /^[a-f0-9]{64}$/);
      assert.ok(resourceUpdates.some(u => u.uri === 'zee-rp://events'));
      assert.ok(resourceUpdates.some(u => u.uri === okJob.notifications.resourceUri));
      assert.ok(existsSync(outRp));

      // Passive fallback: next unrelated tool call carries one-time trailing <hint>, keeping content[0] pure JSON.
      const rtWithHint = await client.callTool({ name: 'runtime_info', arguments: {} });
      assert.ok(parseFirstJson(rtWithHint));
      assert.equal(rtWithHint.content.length, 2);
      assert.match(rtWithHint.content[1].text, new RegExp(`^<hint>\\n[\\s\\S]*${okJob.id}[\\s\\S]*\\n</hint>$`));
      const rtAfterHint = await client.callTool({ name: 'runtime_info', arguments: {} });
      assert.equal(rtAfterHint.content.length, 1);

      const cursorAfterOk = okEvent.data.cursor;

      // 2. Failed async generation: pushes job.failed with structured error code.
      const badOut = join(work, 'bad.rp');
      const badJob = parseFirstJson(await client.callTool({
        name: 'generate_prototype',
        arguments: { spec: INVALID_SPEC, output: badOut, async: true },
      }));
      const badEvent = await waitFor(
        () => logs.find(l => l.data?.data?.id === badJob.id),
        { timeoutMs: 30000, label: 'job.failed notification' }
      );
      assert.equal(badEvent.level, 'error');
      assert.equal(badEvent.data.name, 'job.failed');
      assert.equal(badEvent.data.data.error.code, 'E_NODE_TYPE');
      assert.ok(!existsSync(badOut));

      // 3. Queued job cancellation emits job.cancelled (warning).
      const blocker = parseFirstJson(await client.callTool({
        name: 'generate_prototype',
        arguments: { spec: MINIMAL_SPEC, output: join(work, 'blocker.rp'), async: true },
      }));
      const toCancel = parseFirstJson(await client.callTool({
        name: 'generate_prototype',
        arguments: { spec: MINIMAL_SPEC, output: join(work, 'cancelled.rp'), async: true },
      }));
      const cancelRes = parseFirstJson(await client.callTool({
        name: 'jobs',
        arguments: { action: 'cancel', id: toCancel.id },
      }));
      assert.equal(cancelRes.status, 'cancelled');
      const cancelEvent = await waitFor(
        () => logs.find(l => l.data?.data?.id === toCancel.id),
        { timeoutMs: 5000, label: 'job.cancelled notification' }
      );
      assert.equal(cancelEvent.level, 'warning');
      assert.equal(cancelEvent.data.name, 'job.cancelled');
      await waitFor(
        () => logs.find(l => l.data?.data?.id === blocker.id),
        { timeoutMs: 30000, label: 'blocker job.completed notification' }
      );

      // 4. logging/setLevel('error') suppresses notice logs while still emitting errors and keeping cursor replay intact.
      await client.setLoggingLevel('error');
      const logCountBefore = logs.length;
      const silentOk = parseFirstJson(await client.callTool({
        name: 'generate_prototype',
        arguments: { spec: MINIMAL_SPEC, output: join(work, 'silent-ok.rp'), async: true },
      }));
      const waited = parseFirstJson(await client.callTool({
        name: 'jobs',
        arguments: { action: 'get', id: silentOk.id, waitMs: 30000 },
      }));
      assert.equal(waited.status, 'completed');
      assert.equal(logs.slice(logCountBefore).filter(l => l.data?.data?.id === silentOk.id).length, 0);

      const errAfterFilter = parseFirstJson(await client.callTool({
        name: 'generate_prototype',
        arguments: { spec: INVALID_SPEC, output: join(work, 'err-filter.rp'), async: true },
      }));
      const errLog = await waitFor(
        () => logs.find(l => l.data?.data?.id === errAfterFilter.id),
        { timeoutMs: 30000, label: 'filtered error notification' }
      );
      assert.equal(errLog.level, 'error');

      const replayed = parseFirstJson(await client.callTool({
        name: 'jobs',
        arguments: { action: 'events', sinceCursor: cursorAfterOk },
      }));
      assert.ok(replayed.events.some(e => e.data.id === silentOk.id && e.name === 'job.completed'));
      assert.ok(replayed.events.some(e => e.data.id === errAfterFilter.id && e.name === 'job.failed'));

      // waitMs event-driven wakeup returns immediately once event fires.
      const cursorNow = replayed.cursor;
      const wakeJob = parseFirstJson(await client.callTool({
        name: 'generate_prototype',
        arguments: { spec: INVALID_SPEC, output: join(work, 'wake.rp'), async: true },
      }));
      const wakeEvents = parseFirstJson(await client.callTool({
        name: 'jobs',
        arguments: { action: 'events', sinceCursor: cursorNow, id: wakeJob.id, waitMs: 15000 },
      }));
      assert.equal(wakeEvents.events.length, 1);
      assert.equal(wakeEvents.events[0].name, 'job.failed');

      // Resource listing & read verification
      const resources = await client.listResources();
      for (const uri of ['zee-rp://state', 'zee-rp://events', 'zee-rp://jobs']) {
        assert.ok(resources.resources.some(r => r.uri === uri), `Missing resource ${uri}`);
      }
      const templates = await client.listResourceTemplates();
      assert.ok(templates.resourceTemplates.some(t => t.uriTemplate === 'zee-rp://jobs/{id}'));
      assert.ok(templates.resourceTemplates.some(t => t.uriTemplate === 'zee-rp://operations/{id}'));
      const jobResource = await client.readResource({ uri: `zee-rp://jobs/${silentOk.id}` });
      assert.equal(JSON.parse(jobResource.contents[0].text).status, 'completed');

      // 5. StudioOperations async export-code push over legacy stdio (restore notice level first)
      await client.setLoggingLevel('notice');
      const opened = parseFirstJson(await client.callTool({
        name: 'studio_open_project',
        arguments: { projectDir, domain: 'mobile', port: 0 },
      }));
      try {
        const rev = opened.appliedRevision ?? opened.doc?.revision ?? 1;
        const started = parseFirstJson(await client.callTool({
          name: 'studio_export',
          arguments: {
            projectDir,
            url: opened.url,
            format: 'code',
            async: true,
            requestKey: 'push-code-export-1',
            baseRevision: rev,
          },
        }));
        assert.ok(started.id?.startsWith('op_'), JSON.stringify(started));
        assert.equal(started.notifications?.resourceUri, `zee-rp://operations/${started.id}`);

        const opEvent = await waitFor(
          () => logs.find(l => l.data?.data?.id === started.id),
          { timeoutMs: 30000, label: 'operation.succeeded notification' }
        );
        assert.equal(opEvent.data.name, 'operation.succeeded');
        assert.equal(opEvent.data.data.requestKey, 'push-code-export-1');

        const opResource = await client.readResource({ uri: `zee-rp://operations/${started.id}` });
        assert.equal(JSON.parse(opResource.contents[0].text).status, 'succeeded');
      } finally {
        await client.callTool({
          name: 'studio_open_project',
          arguments: { action: 'close', url: opened.url, projectDir },
        });
      }
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('Modern 2026-07-28 SEP-3415 EventsExtension delivers filtered push streams and suppresses redundant <hint>', { timeout: 60000 }, async () => {
  const work = mkdtempSync(join(realpathSync.native(tmpdir()), 'zee-mcp-v2-events-'));
  try {
    const eventsClient = new EventsClientExtension();
    await withClient(
      {
        cwd: work,
        env: { AXURE_WRITE_ROOT: work },
        clientOptions: {
          versionNegotiation: { mode: { pin: '2026-07-28' } },
          extensions: [eventsClient],
        },
      },
      async ({ client, logs }) => {
        assert.equal(client.getProtocolEra(), 'modern');
        const rt = parseFirstJson(await client.callTool({ name: 'runtime_info', arguments: {} }));
        assert.equal(rt.protocolEra, '2026-07-28');

        const listed = await eventsClient.list();
        const eventNames = listed.events.map(e => e.name).sort();
        assert.deepEqual(eventNames, ['job.changed', 'operation.changed']);

        // Keep one filtered subscription live for both jobs. A terminal failure
        // does not match it and must retain the tool-result fallback.
        const sub = await eventsClient.subscribe({
          name: 'job.changed',
          arguments: { kind: 'generate-prototype', status: 'completed' },
          delivery: 'push',
        });
        assert.equal(sub.deliveryMode, 'push');
        const received = [];
        const reader = (async () => {
          for await (const ev of sub) received.push(ev);
        })();

        try {
          const ignoredJob = parseFirstJson(await client.callTool({
            name: 'generate_prototype',
            arguments: { spec: INVALID_SPEC, output: join(work, 'ignored.rp'), async: true },
          }));
          await waitFor(async () => {
            const reply = await client.callTool({ name: 'runtime_info', arguments: {} });
            return reply.content.some(block => block.type === 'text' &&
              block.text.startsWith('<hint>') && block.text.includes(ignoredJob.id));
          }, { timeoutMs: 30000, label: 'fallback hint for event not matched by active push filter' });
          assert.equal(received.length, 0, 'failed job must not match the completed filter');

          const targetOut = join(work, 'target.rp');
          const targetJob = parseFirstJson(await client.callTool({
            name: 'generate_prototype',
            arguments: { spec: MINIMAL_SPEC, output: targetOut, async: true },
          }));
          await waitFor(() => received.some(e => e.data?.id === targetJob.id), {
            timeoutMs: 30000,
            label: 'matching SEP-3415 job.changed push',
          });
          assert.equal(received.length, 1);
          assert.equal(received[0].data.id, targetJob.id);
          assert.equal(received[0].data.to, 'completed');
          assert.equal(received[0].data.resourceUri, 'zee-rp://jobs/' + targetJob.id);
          assert.ok(received[0].data.cursor);
          assert.ok(received[0].data.nextAction);
          assert.ok(existsSync(targetOut));
          assert.equal(logs.length, 0, 'Modern connections must not emit deprecated notifications/message');
          const reply = await client.callTool({ name: 'runtime_info', arguments: {} });
          assert.equal(reply.content.length, 1, 'a matching push event must not also emit a fallback hint');
        } finally {
          await sub.cancel();
          await reader.catch(() => {});
        }

        // Active push subscriber suppression check: open a fresh subscription covering all job.changed,
        // run one more job, and verify next runtime_info has NO trailing <hint> block!
        const allJobSub = await eventsClient.subscribe({
          name: 'job.changed',
          arguments: {},
          delivery: 'push',
        });
        const quietJob = parseFirstJson(await client.callTool({
          name: 'generate_prototype',
          arguments: { spec: INVALID_SPEC, output: join(work, 'quiet.rp'), async: true },
        }));
        const quietReceived = [];
        const quietReader = (async () => {
          for await (const ev of allJobSub) {
            quietReceived.push(ev);
            if (ev.data?.id === quietJob.id) break;
          }
        })();
        await waitFor(() => quietReceived.some(e => e.data?.id === quietJob.id), {
          timeoutMs: 30000,
          label: 'quietJob push event',
        });
        await allJobSub.cancel();
        await quietReader.catch(() => {});

        const checkNoHint = await client.callTool({ name: 'runtime_info', arguments: {} });
        assert.equal(checkNoHint.content.length, 1, 'Redundant <hint> must be suppressed when SEP-3415 push subscriber is active');

        const stateRes = await client.readResource({ uri: 'zee-rp://state' });
        const state = JSON.parse(stateRes.contents[0].text);
        assert.equal(state.server.protocolEra, '2026-07-28');
        assert.deepEqual(state.extensions, { events: true, tasks: true, skills: true });

        // Studio operation.changed push stream filtered by projectDir
        const projectDir = join(work, 'proj-v2');
        const opened = parseFirstJson(await client.callTool({
          name: 'studio_open_project',
          arguments: { projectDir, domain: 'mobile', port: 0 },
        }));
        try {
          const opSub = await eventsClient.subscribe({
            name: 'operation.changed',
            arguments: { projectDir },
            delivery: 'push',
          });
          assert.equal(opSub.deliveryMode, 'push');
          const opReceived = [];
          const opReader = (async () => {
            for await (const ev of opSub) {
              opReceived.push(ev);
              if (ev.data?.projectDir === projectDir) break;
            }
          })();

          const rev = opened.appliedRevision ?? opened.doc?.revision ?? 1;
          const startedOp = parseFirstJson(await client.callTool({
            name: 'studio_export',
            arguments: {
              projectDir,
              url: opened.url,
              format: 'code',
              async: true,
              requestKey: 'v2-push-code-export-1',
              baseRevision: rev,
            },
          }));
          assert.ok(startedOp.id?.startsWith('op_'), JSON.stringify(startedOp));

          await waitFor(() => opReceived.some(e => e.data?.id === startedOp.id), {
            timeoutMs: 30000,
            label: 'SEP-3415 pushed operation.changed event',
          });
          await opSub.cancel();
          await opReader.catch(() => {});

          const matchedOp = opReceived.find(e => e.data?.id === startedOp.id);
          assert.equal(matchedOp.data.projectDir, projectDir);
          assert.equal(matchedOp.data.to, 'succeeded');
          assert.equal(matchedOp.data.requestKey, 'v2-push-code-export-1');
          assert.equal(matchedOp.data.resourceUri, `zee-rp://operations/${startedOp.id}`);
        } finally {
          await client.callTool({
            name: 'studio_open_project',
            arguments: { action: 'close', url: opened.url, projectDir },
          });
        }
      }
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('Modern 2026-07-28 SEP-2663 TasksExtension handles explicit async, server-directed auto-promotion, sync opt-out, and tasks/cancel', { timeout: 60000 }, async () => {
  const work = mkdtempSync(join(realpathSync.native(tmpdir()), 'zee-mcp-v2-tasks-'));
  try {
    const tasksClient = new TasksClientExtension();
    await withClient(
      {
        cwd: work,
        env: { AXURE_WRITE_ROOT: work, ZEE_MCP_TASK_PROMOTE_MS: '0' },
        clientOptions: {
          versionNegotiation: { mode: { pin: '2026-07-28' } },
          extensions: [tasksClient],
        },
      },
      async () => {
        // 1. Explicit async: true -> native Task handle -> waitFor settles final CallToolResult
        const out1 = join(work, 'task-explicit.rp');
        const outcome1 = await tasksClient.callTool({
          name: 'generate_prototype',
          arguments: { spec: MINIMAL_SPEC, output: out1, async: true },
        });
        assert.equal(outcome1.kind, 'task');
        const settled1 = await tasksClient.waitFor(outcome1.task.taskId, { pollIntervalMs: 100 });
        assert.equal(settled1.status, 'completed');
        assert.equal(settled1.result?.isError, false);
        assert.equal(parseFirstJson(settled1.result).status, 'completed');
        assert.ok(existsSync(out1));

        // 2. Server-directed auto-promotion (no async flag passed, ZEE_MCP_TASK_PROMOTE_MS=0)
        const out2 = join(work, 'task-promoted.rp');
        const outcome2 = await tasksClient.callTool({
          name: 'generate_prototype',
          arguments: { spec: MINIMAL_SPEC, output: out2 },
        });
        assert.equal(outcome2.kind, 'task', 'Server should auto-promote slow call to native Task when client declares io.modelcontextprotocol/tasks');
        const settled2 = await tasksClient.waitFor(outcome2.task.taskId, { pollIntervalMs: 100 });
        assert.equal(settled2.status, 'completed');
        assert.ok(existsSync(out2));

        // 3. Explicit async: false opts out of auto-promotion and returns ordinary result
        const out3 = join(work, 'task-sync.rp');
        const outcome3 = await tasksClient.callTool({
          name: 'generate_prototype',
          arguments: { spec: MINIMAL_SPEC, output: out3, async: false },
        });
        assert.equal(outcome3.kind, 'result');
        assert.equal(parseFirstJson(outcome3.result).status, 'completed');
        assert.ok(existsSync(out3));

        // 4. Task failure settles as status:"completed" with result.isError:true (SEP-2663 contract)
        const outcomeFail = await tasksClient.callTool({
          name: 'generate_prototype',
          arguments: { spec: INVALID_SPEC, output: join(work, 'task-fail.rp'), async: true },
        });
        assert.equal(outcomeFail.kind, 'task');
        const settledFail = await tasksClient.waitFor(outcomeFail.task.taskId, { pollIntervalMs: 100 });
        assert.equal(settledFail.status, 'completed');
        assert.equal(settledFail.result?.isError, true);
        assert.equal(parseFirstJson(settledFail.result).diagnostics[0].code, 'E_NODE_TYPE');

        // 5. Cooperative tasks/cancel propagates to underlying queued job
        const blocker = await tasksClient.callTool({
          name: 'generate_prototype',
          arguments: { spec: MINIMAL_SPEC, output: join(work, 'task-blocker.rp'), async: true },
        });
        const victim = await tasksClient.callTool({
          name: 'generate_prototype',
          arguments: { spec: MINIMAL_SPEC, output: join(work, 'task-victim.rp'), async: true },
        });
        assert.equal(blocker.kind, 'task');
        assert.equal(victim.kind, 'task');
        await tasksClient.cancel(victim.task.taskId);
        const cancelledSnap = await tasksClient.get(victim.task.taskId);
        assert.equal(cancelledSnap.status, 'cancelled');
        await tasksClient.waitFor(blocker.task.taskId, { pollIntervalMs: 100 });
      }
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('Built-in MCP Skills (SEP-2640) list and read with verified digests on both 2026-07-28 and 2025-11-25', { timeout: 60000 }, async () => {
  for (const mode of ['legacy', { pin: '2026-07-28' }]) {
    await withClient(
      { clientOptions: { versionNegotiation: { mode } } },
      async ({ client }) => {
        const expectedEra = mode === 'legacy' ? 'legacy' : 'modern';
        assert.equal(client.getProtocolEra(), expectedEra);
        const skills = new SkillsClient(client);
        assert.equal(skills.supported, true, `Skills extension must be advertised in ${expectedEra} era`);
        const listed = await skills.list();
        const names = listed.skills.map(s => s.frontmatter.name).sort();
        assert.deepEqual(names, [...ZEE_RP_SKILL_NAMES].sort());
        for (const entry of listed.skills) {
          const doc = await skills.read(entry);
          assert.ok(doc.text?.includes(`name: ${entry.frontmatter.name}`), `Skill ${entry.frontmatter.name} content mismatch`);
        }
      }
    );
  }
});

test('McpEventHub unit tests: dedupe, bounded queue, max-3 hints, modern-era suppression, LOD 0 state, and cleanup', async () => {
  const sentLogs = [];
  const sentUpdates = [];
  const emitted = [];
  let modern = false;
  let pushActive = false;

  const hub = new McpEventHub({
    isModernEra: () => modern,
    hasMatchingPushSubscriber: () => pushActive,
    onEmit: ev => { emitted.push(ev); },
    sendLoggingMessage: params => { sentLogs.push(params); },
    sendResourceUpdated: params => { sentUpdates.push(params); },
    maxEvents: 10,
  });
  try {
    hub.subscribeResource('zee-rp://jobs/j1');
    hub.subscribeResource('zee-rp://events');

    assert.equal(hub.handleJobEvent({
      type: 'state',
      from: 'queued',
      to: 'running',
      job: { id: 'j1', type: 'generate-prototype', status: 'running', phase: 'generate' },
    }), null);
    assert.equal(sentLogs.length, 0);
    assert.equal(emitted.length, 0);

    const anomaly = hub.handleJobEvent({
      type: 'anomaly',
      code: 'E_GUI_MODAL_BLOCKED',
      message: 'Save your project',
      job: { id: 'j1', type: 'gui-roundtrip', status: 'running', phase: 'opened', createdAt: new Date(Date.now() - 500).toISOString() },
    });
    assert.equal(anomaly.name, 'job.blocked');
    assert.equal(anomaly.level, 'warning');
    assert.equal(hub.handleJobEvent({
      type: 'anomaly',
      code: 'E_GUI_MODAL_BLOCKED',
      message: 'Save your project',
      job: { id: 'j1', type: 'gui-roundtrip', status: 'running', phase: 'opened' },
    }), null);

    const terminal = hub.handleJobEvent({
      type: 'terminal',
      from: 'running',
      to: 'completed',
      job: { id: 'j1', type: 'gui-roundtrip', status: 'completed', phase: 'reopened', createdAt: new Date(Date.now() - 1000).toISOString(), completedAt: new Date().toISOString() },
    });
    assert.equal(terminal.name, 'job.completed');
    assert.equal(hub.handleJobEvent({
      type: 'terminal',
      from: 'running',
      to: 'completed',
      job: { id: 'j1', type: 'gui-roundtrip', status: 'completed', phase: 'reopened' },
    }), null);
    assert.equal(hub.resourceSubscriptions.has('zee-rp://jobs/j1'), false);
    assert.equal(hub.resourceSubscriptions.has('zee-rp://events'), true);

    const interrupted = hub.handleOperationTerminal({
      id: 'op_00000000-0000-0000-0000-000000000001',
      kind: 'explore',
      requestKey: 'rk-1',
      status: 'interrupted',
      phase: 'stopped',
      createdAt: new Date(Date.now() - 2000).toISOString(),
      stoppedAt: new Date().toISOString(),
      diagnostic: { code: 'E_OPERATION_INTERRUPTED', message: 'worker stopped', stage: 'checking-state' },
    }, '/tmp/proj');
    assert.equal(interrupted.name, 'operation.interrupted');
    assert.equal(interrupted.level, 'error');

    // Modern era suppresses logging notifications, routes zee-rp://state, and suppresses hints when push is active.
    await new Promise(resolve => setImmediate(resolve));
    const logsBeforeModern = sentLogs.length;
    modern = true;
    pushActive = true;
    hub.drainPendingHints({ max: 10 });
    hub.handleJobEvent({
      type: 'terminal',
      from: 'running',
      to: 'completed',
      job: { id: 'modern-j1', type: 'generate-prototype', status: 'completed', phase: 'completed' },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sentLogs.length, logsBeforeModern, 'Modern era must not emit sendLoggingMessage');
    assert.ok(sentUpdates.some(u => u.uri === 'zee-rp://state'));
    assert.equal(hub.drainPendingHints({ max: 3 }), null, 'Active push subscriber must suppress <hint> queueing');

    // Re-enable hint queueing for bounded-queue & max-3 check.
    modern = false;
    pushActive = false;
    for (let i = 0; i < 12; i++) {
      hub.handleJobEvent({
        type: 'terminal',
        from: 'running',
        to: 'completed',
        job: { id: `job-${i}`, type: 'generate-prototype', status: 'completed', phase: 'completed' },
      });
    }
    const listed = hub.listEvents({ limit: 100 });
    assert.equal(listed.count, 10);
    const hints = hub.drainPendingHints({ max: 3 });
    assert.equal(hints.length, 3);

    const state = hub.getWorkspaceState({
      jobsList: [{ id: 'active-1', type: 'generate-prototype', status: 'running', phase: 'compile', createdAt: new Date().toISOString() }],
      activeProfile: 'author',
      protocolEra: '2026-07-28',
      hiddenTools: ['rp_inspect'],
      extensions: { events: true, tasks: true, skills: true },
    });
    assert.equal(state.activeJobs.length, 1);
    assert.equal(state.recentEvents.length, 5);
    assert.equal(state.server.hiddenToolCount, 1);

    assert.match(hub.consumeHiddenToolHint('studio_design', 'author'), /--profile=studio/);
    assert.equal(hub.consumeHiddenToolHint('studio_design', 'author'), null);
    assert.match(hub.consumeHiddenToolHint('preview_prototype', 'author'), /--profile=full/);
  } finally {
    hub.close();
  }
  assert.equal(hub.resourceSubscriptions.size, 0);
  assert.equal(hub.eventListeners.size, 0);
  assert.equal(hub.opWatchers.size, 0);
  assert.equal(hub.waiters.size, 0);
});

test('Cursor pages include the earliest failure, filtered continuation and an explicit retention gap',async t=>{
  const hub=new McpEventHub();
  t.after(()=>hub.close());
  const emit=i=>hub.emitEvent({dedupeKey:'test-'+i,name:i===1?'job.failed':'job.completed',
    source:'jobs',data:{id:i%2?'a':'b'}});
  for(let i=1;i<=5;i++)emit(i);
  const first=hub.listEvents({sinceCursor:'0',limit:2});
  assert.deepEqual(first.events.map(e=>e.name),['job.failed','job.completed']);
  assert.deepEqual([first.cursor,first.latestCursor,first.hasMore,first.gap],['2','5',true,false]);
  const filtered=hub.listEvents({sinceCursor:first.cursor,id:'a',limit:1});
  assert.equal(filtered.cursor,'3');
  assert.equal(hub.listEvents({sinceCursor:filtered.cursor,id:'a',limit:1}).cursor,'5');
  assert.deepEqual(hub.listEvents({limit:2}).events.map(e=>e.cursor),['4','5']);
  for(let i=6;i<=205;i++)emit(i);
  const gap=await hub.waitForEvents({sinceCursor:'0',limit:2,waitMs:100});
  assert.deepEqual([gap.gap,gap.oldestCursor,gap.cursor,gap.latestCursor],[true,'6','7','205']);
  assert.equal(hub.listEvents({sinceCursor:'5'}).gap,false);
  assert.equal(hub.deduped.size,200);
});

test('Strict profiles advertise only calls that can be executed in that profile',async t=>{
  const cwd=mkdtempSync(join(tmpdir(),'zee-strict-tools-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  for(const profile of ['author','core','studio','full']) {
    await withClient({cwd,args:['--profile='+profile,'--strict-profile']},async ({client})=>{
      const tools=new Set((await client.listTools()).tools.map(tool=>tool.name));
      const info=parseFirstJson(await client.callTool({name:'runtime_info',arguments:{}}));
      assert.equal(info.mcpProfile,profile);
      const {recipeRouter,capabilitiesCall,expressionProbeCall}=info.quickstart;
      const calls=[capabilitiesCall,expressionProbeCall,...Object.values(recipeRouter)].filter(Boolean);
      assert(calls.length>0);
      for (const item of calls) {
        assert(tools.has(item.tool),profile+' '+item.tool);
        const response=await client.callTool({name:item.tool,arguments:item.arguments});
        assert(!response.isError,response.content[0].text.slice(0,400));
      }
    });
  }
});

test('Task scheduling preserves local HTML parsing and default RP/1 preview attachments',async t=>{
  try {if(!existsSync(findChromeExecutable()))return t.skip('Chrome unavailable');}
  catch {return t.skip('Chrome unavailable');}
  const cwd=mkdtempSync(join(tmpdir(),'zee-task-inputs-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const tasks=new TasksClientExtension();
  writeFileSync(join(cwd,'orders.html'),'<table><tr><td>总计</td><td>555.00</td></tr></table>');
  await withClient({cwd,clientOptions:{versionNegotiation:{mode:{pin:'2026-07-28'}},extensions:[tasks]}},async()=>{
    const generate=async (name,input)=>{
      const output=join(cwd,name+'.rp');
      const started=await tasks.callTool({name:'generate_prototype',arguments:{...input,output}});
      const result=started.kind==='task'?(await tasks.waitFor(started.task.taskId,{pollIntervalMs:75})).result:started.result;
      assert.equal(parseFirstJson(result).status,'completed',result.content[0].text.slice(0,500));
      const widgets=readRp(readFileSync(output)).pages[0].widgets;
      return {images:result.content.filter(c=>c.type==='image').length,cells:widgets.filter(w=>w.type==='TableCell').map(w=>w.text)};
    };
    for(const mode of [undefined,false,true]) {
      const doc=await generate('html-'+mode,{source:'orders.html',includeImage:false,async:mode});
      assert.deepEqual(doc,{images:0,cells:['总计','555.00']});
    }
    for(const mode of [undefined,false])
      assert.equal((await generate('spec-'+mode,{spec:MINIMAL_SPEC,async:mode})).images,1);
  });
});
