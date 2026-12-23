// Compare real stdio → Studio HTTP lookups in two checkouts on the shipped scale fixtures.
// Run: node benchmarks/studio/inspect-performance.mjs <baseline-checkout> > results.json
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { makePerfFixture } from './perf-fixtures.mjs';

if (!process.argv[2]) throw new Error('Pass the baseline checkout containing its runtime and dependencies');
const roots = { before: resolve(process.argv[2]), after: resolve(dirname(fileURLToPath(import.meta.url)), '../..') };
const rounds = 7, batchSize = 4;
const hash = value => createHash('sha256').update(value).digest('hex');
const roundMs = value => Number(value.toFixed(3));
const stats = samples => {
  const sorted = [...samples].sort((a, b) => a - b);
  return { medianMs: roundMs(sorted[Math.floor(sorted.length / 2)]), rangeMs: [roundMs(sorted[0]), roundMs(sorted.at(-1))], samplesMs: samples.map(roundMs) };
};
const files = ['package-lock.json', 'benchmarks/studio/perf-fixtures.mjs', 'scripts/mcp-tools.mjs', 'studio/mcp-adapter.mjs', 'studio/server.mjs', 'studio/authoring-query.mjs', 'studio/commands/document-store.mjs', 'studio/scene-resolver.mjs'];
const report = {
  unit: 'milliseconds per lookup (four sequential distinct nodes per round)', rounds, batchSize,
  environment: { node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0].model, cores: cpus().length, loadAverage: loadavg() },
  sourceHashes: Object.fromEntries(Object.entries(roots).map(([side, root]) => [side, Object.fromEntries(files.map(path => [path, hash(readFileSync(join(root, path)))]))])),
  cells: [],
};

async function startSide(root, projectDir, sourcePath, work) {
  const { startStudioServer } = await import(pathToFileURL(join(root, 'studio/server.mjs')).href);
  const start = performance.now();
  const { studio } = await startStudioServer({ projectDir, sourcePath, port: 0 });
  const openMs = performance.now() - start;
  const client = new Client({ name: 'studio-inspect-benchmark', version: '1' }, { versionNegotiation: { mode: 'legacy' } });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'bin/mcp.mjs')], env: { ...process.env, AXURE_WRITE_ROOT: work }, stderr: 'pipe' }));
    return { client, studio, projectDir, openMs };
  } catch (error) {
    await client.close();
    await studio.close();
    throw error;
  }
}

async function inspect(side, route, nodeId) {
  const connection = route === 'projectDir' ? { projectDir: side.projectDir } : { url: side.studio.url };
  const reply = await side.client.callTool({ name: 'studio_inspect', arguments: {
    ...connection, view: 'nodes', pageId: 'p0', nodeId, fields: ['text', 'bounds', 'target'],
  } });
  assert.equal(reply.isError, false, reply.content[0]?.text);
  return reply.structuredContent ?? JSON.parse(reply.content[0].text);
}

function checkNode(result, id) {
  assert.ok(result.ok && result.total === 1 && result.returned === 1 && result.nodes.length === 1);
  assert.equal(result.revision, result.appliedRevision);
  const node = result.nodes[0];
  assert.equal(node.id, id);
  const [owner, part] = id.split('__');
  assert.equal(node.target.nodeId, 'p0/' + owner);
  const serial = Number(owner.slice(1));
  const x = 24 + serial % 8 * 152, y = 200 + Math.floor(serial / 8) * 54;
  if (part === 'title') {
    assert.equal(node.target.kind, 'instance-override');
    assert.equal(node.target.subNodeId, part);
    assert.equal(node.text, 'Component title');
    assert.deepEqual(node.bounds, { x: x + 4, y: y + 2, w: 136, h: 20 });
  } else if (id === 'probe') {
    assert.equal(node.text, 'Performance probe 000');
    assert.deepEqual(node.bounds, { x: 340, y: 120, w: 300, h: 32 });
  } else {
    assert.equal(node.text, `学习内容 ${serial % 16} · baseline`);
    assert.deepEqual(node.bounds, { x, y, w: 144, h: 22 });
  }
}

async function timeBatch(side, route, ids) {
  const replies = [];
  const start = performance.now();
  for (const id of ids) replies.push(await inspect(side, route, id));
  const ms = (performance.now() - start) / ids.length;
  replies.forEach((reply, i) => checkNode(reply, ids[i]));
  return { ms, replies };
}

async function editAndRead(side, revision) {
  const text = 'Edited probe ' + revision;
  const start = performance.now();
  const command = await side.client.callTool({ name: 'studio_command', arguments: {
    projectDir: side.projectDir, baseRevision: revision, idempotencyKey: 'benchmark-edit-' + revision,
    pageId: 'p0', commands: [{ type: 'setText', nodeId: 'probe', text }],
  } });
  const result = command.structuredContent ?? JSON.parse(command.content[0].text);
  assert.ok(!command.isError && result.ok, command.content[0]?.text);
  const reply = await inspect(side, 'projectDir', 'probe');
  const ms = performance.now() - start;
  assert.equal(result.appliedRevision, revision + 1);
  assert.equal(result.durableRevision, result.appliedRevision);
  assert.equal(reply.appliedRevision, result.appliedRevision);
  assert.equal(reply.durableRevision, result.appliedRevision);
  assert.equal(reply.nodes[0].text, text);
  assert.equal(reply.nodes[0].target.nodeId, 'p0/probe');
  return { ms, reply };
}

async function probeEvidence(side) {
  const requests = [];
  const record = req => requests.push({ method: req.method, path: req.url });
  side.studio.server.on('request', record);
  try { checkNode(await inspect(side, 'projectDir', 'probe'), 'probe'); }
  finally { side.studio.server.off('request', record); }
  assert.equal(requests.length, 2);
  assert.equal(requests[0].method, 'GET');
  assert.deepEqual(requests[1], { method: 'POST', path: '/api/query' });
  const response = await fetch(side.studio.url + requests[0].path);
  assert.ok(response.ok);
  return { requests, instanceResponseBytes: (await response.arrayBuffer()).byteLength };
}

async function compare(size, category) {
  const work = mkdtempSync(join(tmpdir(), 'zee-inspect-ab-'));
  const sides = {};
  try {
    const doc = makePerfFixture({ size, category });
    const source = JSON.stringify(doc);
    const children = doc.pages[0].root.children;
    const candidates = category === 'components' ? children.filter(n => n.type === 'instance').map(n => n.id + '__title')
      : children.filter(n => n.id !== 'probe').map(n => n.id);
    const path = join(work, 'source.json');
    writeFileSync(path, source);
    for (const [name, root] of Object.entries(roots)) {
      sides[name] = await startSide(root, join(work, name), path, work);
      assert.equal(sides[name].studio.scene.pages[0].nodes.length, size);
    }
    const first = {};
    const cold = {};
    for (const [name, side] of Object.entries(sides)) {
      first[name] = await timeBatch(side, 'projectDir', ['probe']);
      cold[name] = { openStudioMs: roundMs(side.openMs), firstLookupMs: roundMs(first[name].ms) };
      await timeBatch(side, 'url', ['probe']);
    }
    assert.deepEqual(first.before.replies, first.after.replies);

    const routes = {};
    for (const route of ['projectDir', 'url']) {
      const times = { before: [], after: [] };
      const digest = createHash('sha256');
      for (let i = 0; i < rounds; i++) {
        const ids = Array.from({ length: batchSize }, (_, j) => candidates[Math.floor((i * batchSize + j + 1) * candidates.length / (rounds * batchSize + 1))]);
        const outputs = {};
        for (const name of i % 2 ? ['after', 'before'] : ['before', 'after']) {
          const result = await timeBatch(sides[name], route, ids);
          times[name].push(result.ms);
          outputs[name] = result.replies;
        }
        assert.deepEqual(outputs.before, outputs.after);
        digest.update(JSON.stringify(outputs.after));
      }
      const before = stats(times.before), after = stats(times.after);
      routes[route] = { before, after, speedup: roundMs(before.medianMs / after.medianMs),
        completeReplySha256: digest.digest('hex'), checkedPerSide: rounds * batchSize, errors: 0 };
    }
    const network = { before: await probeEvidence(sides.before), after: await probeEvidence(sides.after) };
    const edits = { before: [], after: [] };
    for (let revision = 1; revision <= rounds; revision++) {
      const results = {};
      for (const name of revision % 2 ? ['before', 'after'] : ['after', 'before']) {
        const result = await editAndRead(sides[name], revision);
        edits[name].push(result.ms);
        results[name] = result.reply;
      }
      assert.deepEqual(results.before, results.after);
    }
    const before = stats(edits.before), after = stats(edits.after);
    return { size, category, fixtureSha256: hash(source), cold, routes, network,
      editAndRead: { before, after, speedup: roundMs(before.medianMs / after.medianMs), checkedPerSide: rounds, errors: 0 } };
  } finally {
    for (const side of Object.values(sides)) {
      await side.client.close();
      await side.studio.close();
    }
    rmSync(work, { recursive: true, force: true });
  }
}

for (const size of [1000, 5000, 10000]) report.cells.push(await compare(size, 'text'));
report.cells.push(await compare(10000, 'components'));
console.log(JSON.stringify(report, null, 2));
