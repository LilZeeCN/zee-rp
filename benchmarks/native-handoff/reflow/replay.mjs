// Time implementation after a single RP/1 layout plan is ready.
// Run a fresh MCP process on each cold sample; never reuse the generated work.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const out = resolve(process.argv[2]);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const examples = process.argv[3] ? resolve(process.argv[3]) : new URL('./service-intake.rp1.json', import.meta.url);
const rows = [];
for (let trial = 0; trial < 5; trial++) {
  const dir = join(out, String(trial + 1)); mkdirSync(dir, { recursive: false });
  const client = new Client({ name: 'reflow-benchmark', version: '1.0.0' });
  const start = performance.now();
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'bin/mcp.mjs')],
    cwd: dir, env: { ...process.env, AXURE_WRITE_ROOT: dir }, stderr: 'pipe' });
  try {
    await client.connect(transport);
    for (const mode of ['cold', 'warm']) {
      const call = performance.now();
      const spec = JSON.parse(readFileSync(examples, 'utf8'));
      const output = join(dir, mode + '.rp');
      const { structuredContent: r } = await client.callTool({ name: 'generate_prototype', arguments: {
        spec, output, cwd: dir, verifyMode: 'fast', nativeHandoff: 'strict', noCache: true,
      } });
      const elapsed = performance.now() - (mode === 'cold' ? start : call);
      if (r.status !== 'completed' || r.editorHandoff?.status !== 'passed') throw new Error(JSON.stringify(r));
      rows.push({ trial:trial+1, mode, ms: Number(elapsed.toFixed(2)), ...r.timings });
    }
  } finally { await client.close(); }
}
const median = mode => rows.filter(r => r.mode === mode).map(r => r.ms).sort((a, b) => a - b)[2];
const report = { coldMs: median('cold'), warmMs: median('warm'), rows };
writeFileSync(join(out,'speed.json'), JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report));
