// Public stdio generation benchmark. Start at delivery of the frozen plan.
// The worker may remain loaded, but outputs and per-plan caches never carry over.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { catalogIntentToSpec } from '../../scripts/catalog-intent.mjs';

const dir = resolve(process.argv[2]);
const report = resolve(process.argv[3]);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const client = new Client({ name:'frozen-native-handoff-benchmark', version:'1.0.0' });
const transport = new StdioClientTransport({
  command: process.execPath, args:[join(root,'bin/mcp.mjs')], cwd:dir,
  env:{...process.env, AXURE_WRITE_ROOT:dir}, stderr:'pipe',
});
const rows = [];
const heldOutFirst = process.argv.includes('--cold-holdout');
const samples = [
  heldOutFirst ? ['cold-holdout','frozen-night-school-design.json'] : ['cold-earlier','frozen-catalog-plan.json'],
  ...Array.from({length:5}, () => [
    ['warm-holdout','frozen-night-school-design.json'],
    ['warm-earlier','frozen-catalog-plan.json'],
  ]).flat(),
];
try {
  let startedBeforeConnect = performance.now();
  await client.connect(transport);
  for (const [label, file] of samples) {
    const start = performance.now();
    const spec = catalogIntentToSpec(JSON.parse(readFileSync(join(root,'benchmarks/native-handoff',file),'utf8')));
    const output = join(dir,`${label}-${rows.length}.rp`);
    const { isError, structuredContent: result } = await client.callTool({ name:'generate_prototype',
      arguments:{spec,output,cwd:dir,verifyMode:'fast',nativeHandoff:'strict',noCache:true} });
    const clock = performance.now();
    if (isError || result.status !== 'completed' || result.editorHandoff?.status !== 'passed') {
      throw new Error(JSON.stringify(result));
    }
    rows.push({label, ms:Math.round((clock-start)*100)/100,
      ...(rows.length ? {} : { coldWithConnectMs:Math.round((clock-startedBeforeConnect)*100)/100 }),
      ...result.timings, output });
  }
} finally { await client.close(); }
const medians = Object.fromEntries(['warm-earlier','warm-holdout'].map(label => [
  label, rows.filter(r=>r.label===label).map(r=>r.ms).sort((a,b)=>a-b)[2],
]));
writeFileSync(report,JSON.stringify({medians,rows},null,2)+'\n');
console.log(JSON.stringify({medians,rows}));
