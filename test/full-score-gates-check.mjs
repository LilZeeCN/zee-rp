import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { exportPrototype, runWorkflow, verifyOfficialPreview } from '../scripts/authoring-workflow.mjs';
import { generatePrototype, sessionTools } from '../scripts/mcp-tools.mjs';

const services = { runWorkflow, exportHtml: exportPrototype };
const syncPrototype = sessionTools.find(tool => tool.name === 'sync_prototype').handler;
const output = process.env.ZEE_GATE_EVIDENCE;
const click = (target, rowIndex) => ({ action: 'click', target, rowIndex });
const expect = (target, fields, rowIndex) => ({ action: 'expect', target, rowIndex, expect: fields });
const text = (target, value, rowIndex) => expect(target, { text: value }, rowIndex);
const save = (dir, name, value) => writeFileSync(join(dir, name), JSON.stringify(value, null, 2) + '\n');
async function inWorkspace(name, fn) {
  const dir = output ? join(output, name) : mkdtempSync(join(tmpdir(), 'zee-gate-'));
  mkdirSync(dir, { recursive: true });
  try { await fn(dir); }
  finally { if (!output) rmSync(dir, { recursive: true, force: true }); }
}

test('Gate R: add, row update, delete, composite filter, sort, pagination and an automatic enum search in both browsers', { timeout: 180_000 }, () => inWorkspace('gate-r-full', async cwd => {
  const source = join(cwd, 'gate-r-full.rp1');
  copyFileSync(new URL('./fixtures/full-score-repeater.rp1', import.meta.url), source);
  const rp = join(cwd, 'gate-r-full.rp');
  const built = generatePrototype({ source, output: rp, cwd, overwrite: true, compact: false });
  save(cwd, 'generation.json', built);
  assert.equal(built.status, 'completed', JSON.stringify(built.diagnostics));
  const steps = [
    text('title', 'Alpha', 0), text('count', '8'), expect('high', { visible: false }, 0),
    click('add'), text('count', '9'), click('last'), text('title', 'Iota', 2), text('high', '高', 2),
    click('first'), text('title', 'Alpha', 0), click('pick', 0), text('score', '85', 0),
    text('high', '高', 0), text('selection', '选中 a'),
    click('remove'), text('title', 'Beta', 0), text('count', '8'), click('empty'),
    expect('title', { visible: false }, 0), click('clear'), text('title', 'Beta', 0),
    click('filter'), text('title', 'Gamma', 0), text('title', 'Epsilon', 1), text('title', 'Iota', 2),
    click('clear'), text('title', 'Beta', 0), click('desc'), text('title', 'Iota', 0),
    text('title', 'Epsilon', 1), text('score', '95', 0), click('asc'), text('title', 'Zeta', 0),
    text('title', 'Delta', 1), text('score', '20', 1), click('next'), text('title', 'Eta', 0),
    click('last'), text('title', 'Epsilon', 0), click('first'), text('title', 'Zeta', 0),
    click('go'), text('result', 'Alpha', 0), click('quick_filter_1'), text('result', 'Gamma', 0),
    { action: 'fill', target: 'quick_search', value: 'epsilon' }, text('result', 'Epsilon', 0),
  ];
  save(cwd, 'steps.json', steps);
  const outcomes = [];
  for (const engine of ['official', 'studio-html']) {
    const result = await verifyOfficialPreview({ source, rp, cwd, engine, steps, timeoutMs: 1800,
      proofDirectory: join(cwd, engine + '.assets'), proofStoryboard: true }, services);
    save(cwd, engine + '.json', result);
    outcomes.push([engine, result.passed, result.total, result.failedSteps]);
  }
  for (const [engine, passed, total, failed] of outcomes) {
    assert.equal(passed, total ?? steps.length, JSON.stringify({ engine, failed }));
  }
}));

test('Purchase orders: filtering and paging retain row identity through cancel and confirmation', { timeout: 90_000 }, () => inWorkspace('purchase-orders', async cwd => {
  const source = join(cwd, 'orders.json'), rp = join(cwd, 'orders.rp');
  const label = (id, text, x, y, w = 135) => ({ type:'label', id, text, x, y, w, h:38 });
  const button = (id, text, x, y, onClick) => ({ type:'button', id, text, x, y, w:115, h:38, onClick });
  const set = (variable, value) => ({ type:'set-variable', variable, value });
  const hide = { type:'hide', target:'detail' };
  const rows = ['189.00','227.00','199.00','280.50','628.50','766.90'].map((amount, i) => ({
    id:'PO-100' + (i + 1), state:i % 3 === 0 ? '已入库' : '待入库', amount,
  }));
  const string = value => ({ type:'text', value });
  save(cwd, 'orders.json', {
    language:'rp/1', target:9, name:'采购验收', domain:'web', theme:'enterprise-light',
    models:{ Order:{ id:'text', state:'text', amount:'text' } }, datasets:{ orders:{ model:'Order', rows } },
    variables:{ chosen:string(''), amount:string(''), receipt:string('尚未确认'), status:string('全部') },
    pages:[{ id:'home', name:'采购订单', canvas:[680,450], root:{
      id:'root', type:'box', w:'fill', h:'fill', layout:'stack', fill:'#ffffff', children:[
        label('title', '采购订单 · 到货核对', 24, 16, 300),
        { type:'combobox', id:'picker', x:24, y:72, w:180, h:38, options:['全部','待入库','已入库'], selectedIndex:0 },
        button('filter', '筛选', 232, 72, [set('status','=@picker.value'),
          { type:'data-filter', target:'list', name:'byStatus', where:'=item.state == var.status || var.status == "全部"' }]),
        { type:'repeater', id:'list', key:'id', dataset:'orders', x:24, y:130, w:620, h:126, rowHeight:56, pageSize:2,
          template:{ id:'row', type:'box', layout:'stack', w:620, h:56, children:[
            label('number', '=item.id', 0, 6), label('state', '=item.state', 155, 6), label('price', '=item.amount', 305, 6),
            button('open', '订单详情', 465, 6, [set('chosen','=item.id'), set('amount','=item.amount'), {type:'show',target:'detail'}]),
          ] } },
        button('first', '首页', 24, 276, [{type:'data-page',target:'list',page:'first'}]),
        button('next', '下一页', 160, 276, [{type:'data-page',target:'list',page:'next'}]),
        label('receiptText', '=var.receipt', 24, 344, 340),
        { type:'box', id:'detail', layout:'stack', visible:false, fill:'#e8eef9', x:130, y:95, w:390, h:220, children:[
          label('orderTitle', '=concat("订单详情 ", var.chosen)', 24, 20, 320),
          label('cost', '=concat("应付金额 ", var.amount)', 24, 72, 300),
          button('cancel', '取消', 24, 146, [hide]),
          button('accept', '确认核对', 220, 146, [set('receipt','=concat("已确认 ", var.chosen)'), hide]),
        ] },
      ],
    } }],
  });
  const built = generatePrototype({ source, output:rp, cwd, compact:false });
  assert.equal(built.status, 'completed', JSON.stringify(built.diagnostics));
  // Check hit targets before the click, since both dialog buttons close the dialog.
  const press = (target, index) => [expect(target, {hitTarget:true}, index), click(target, index)];
  const hidden = expect('cancel', {visible:false});
  const steps = [
    text('number','PO-1001',0), hidden, {action:'fill',target:'picker',value:'待入库'}, text('picker','待入库'),
    ...press('filter'), text('number','PO-1002',0), text('number','PO-1003',1),
    ...press('next'), text('number','PO-1005',0), text('number','PO-1006',1),
    ...press('open',0), text('orderTitle','订单详情 PO-1005'), text('cost','应付金额 628.50'),
    ...press('cancel'), hidden, text('receiptText','尚未确认'), text('number','PO-1005',0),
    ...press('open',1), text('orderTitle','订单详情 PO-1006'), text('cost','应付金额 766.90'),
    ...press('accept'), hidden, text('receiptText','已确认 PO-1006'), ...press('first'), text('number','PO-1002',0),
  ];
  save(cwd, 'steps.json', steps);
  const result = await verifyOfficialPreview({ source, rp, cwd, engine:'official', steps, noCache:true,
    timeoutMs:6500, proofDirectory:join(cwd, 'official.assets'), proofStoryboard:true }, services);
  save(cwd, 'official.json', result);
  assert.equal(result.passed, steps.length, JSON.stringify(result.failedStep ?? result.diagnostics));
}));

test('F2: manually renamed RP files are rediscovered and relocated with their companions', { timeout: 30_000 }, () => inWorkspace('f2-relocate', async directory => {
  const cwd = mkdtempSync(join(directory, 'run-'));
  const source = join(cwd, 'app.rp1'), rp = join(cwd, 'app.rp'), moved = join(cwd, 'renamed.rp');
  writeFileSync(source, 'rp/1 target=9 name="测试"\npage #home [400x220] name="首页"\n  column #root [fillxfill] padding=16\n    label #title [120x40] "原来的标题"\n');
  const built = generatePrototype({ source, output: rp, cwd, overwrite: true });
  assert.equal(built.status, 'completed', JSON.stringify(built.diagnostics));
  renameSync(rp, moved);
  const found = syncPrototype({ mode: 'status', rp: moved, cwd });
  assert.equal(found.code, 'E_COMPANION_RENAMED');
  assert.equal((await verifyOfficialPreview({ rp: moved, cwd }, services)).code, 'E_COMPANION_RENAMED');
  const relocated = syncPrototype({ mode: 'relocate', from: rp, to: moved, cwd });
  save(cwd, 'relocate.json', relocated);
  assert.equal(relocated.status, 'completed', JSON.stringify(relocated));
  const metadata = JSON.parse(readFileSync(relocated.baseline));
  assert.equal(metadata.rpSha256, built.sha256);
  assert.equal(metadata.sourcePath, join(cwd, 'renamed.rp1'));
  assert.equal(existsSync(join(cwd, 'renamed.assets/build-report.json')), true);
  assert.equal(syncPrototype({ mode: 'status', rp: moved, source: metadata.sourcePath, cwd }).nativeChanged, false);
  const edited = await sessionTools.find(tool => tool.name === 'revise_prototype').handler({
    source: metadata.sourcePath, rp: moved, cwd, operations: [{ target: 'home/title', property: 'text', value: '迁移后继续编辑' }],
  });
  save(cwd, 'revision.json', edited);
  assert.equal(edited.status, 'completed', JSON.stringify(edited.diagnostics));
  assert.match(readFileSync(edited.source, 'utf8'), /迁移后继续编辑/);
}));

test('Gate P: guard rejection keeps data and variables unchanged, then commit applies all effects', { timeout: 90_000 }, () => inWorkspace('gate-p-transaction', async cwd => {
  const source = join(cwd, 'guarded.json'), rp = join(cwd, 'guarded.rp');
  const change = { type: 'data-update', target: 'items', where: '=item.id == "a"', set: { qty: '=number(@quantity)' } };
  const rule = {
    require: ['quantity'], guards: [{ assert: 'number(@quantity) >= 1 && number(@quantity) <= 10', message: '数量为 1 到 10' }],
    feedback: 'feedback', errorMessage: '请输入数量',
  };
  const spec = {
    language: 'rp/1', target: 9, name: '守卫生效前后',
    models: { Stock: { id: 'text', qty: 'number' } },
    datasets: { stock: { model: 'Stock', rows: [{ id: 'a', qty: 1 }, { id: 'b', qty: 2 }] } },
    variables: { committed: { type: 'number', value: 0 }, confirmed: { type: 'boolean', value: false } },
    computed: {
      totalQty: { op: 'sum', dataset: 'stock', field: 'qty', scope: 'dataset' },
      visibleQty: { op: 'sum', dataset: 'stock', field: 'qty', scope: 'visible' },
    },
    rules: { save_qty: { ...rule, successMessage: '数量已更新', effect: { actions: [change] } } },
    transactions: { commit_qty: { ...rule, successMessage: '事务已提交', actions: [
      { type: 'set-variable', variable: 'committed', value: '=number(@quantity)' }, change,
      { type: 'set-variable', variable: 'confirmed', value: true },
    ] } },
    pages: [{ id: 'home', name: '库存', canvas: { w: 540, h: 560 },
      root: { type: 'box', id: 'root', w: 'fill', h: 'fill', layout: 'column', gap: 8, padding: 16, children: [
        { type: 'input', id: 'quantity', w: 200, h: 40 },
        { type: 'button', id: 'rule', w: 200, h: 40, text: '更新数量', on: { click: [{ rule: 'save_qty' }] } },
        { type: 'button', id: 'commit', w: 200, h: 40, text: '提交事务', on: { click: [{ transaction: 'commit_qty' }] } },
        { type: 'button', id: 'filter', w: 200, h: 40, text: '只显示 B', on: { click: [{ type: 'data-filter', target: 'items', name: 'b', where: '=item.id == "b"' }] } },
        { type: 'label', id: 'feedback', w: 240, h: 32, text: '待输入' },
        { type: 'label', id: 'total', w: 150, h: 32, text: '=text(var.totalQty)' },
        { type: 'label', id: 'visible', w: 150, h: 32, text: '=text(var.visibleQty)' },
        { type: 'repeater', id: 'items', dataset: 'stock', key: 'id', w: 200, h: 120, rowHeight: 40,
          template: { type: 'label', id: 'qty', text: '=text(item.qty)', w: 160, h: 36 } },
      ] } }],
  };
  save(cwd, 'guarded.json', spec);
  const built = generatePrototype({ source, output: rp, cwd, overwrite: true });
  save(cwd, 'generation.json', built);
  assert.equal(built.status, 'completed', JSON.stringify(built.diagnostics));
  const quantity = value => ({ action: 'fill', target: 'quantity', value });
  const variable = (variable, equals) => ({ action: 'expect', expect: { variable, equals } });
  const steps = [
    click('rule'), text('feedback', '请输入数量'), text('qty', '1', 0), text('total', '3'),
    quantity('12'), click('commit'), text('feedback', '数量为 1 到 10'),
    variable('committed', 0), variable('confirmed', false), text('qty', '1', 0),
    quantity('4'), click('rule'), text('feedback', '数量已更新'), text('qty', '4', 0), text('total', '6'),
    quantity('7'), click('commit'), text('feedback', '事务已提交'),
    variable('committed', 7), variable('confirmed', true), text('qty', '7', 0),
    text('total', '9'), text('visible', '9'), click('filter'), text('qty', '2', 0), text('visible', '2'), text('total', '9'),
  ];
  save(cwd, 'steps.json', steps);
  const results = [];
  for (const engine of ['official', 'studio-html']) {
    const result = await verifyOfficialPreview({ source, rp, cwd, engine, steps, timeoutMs: 1600,
      proofDirectory: join(cwd, engine + '.assets') }, services);
    save(cwd, engine + '.json', result);
    results.push(result);
  }
  for (const result of results) assert.equal(result.passed, steps.length, JSON.stringify(result.failedSteps ?? result.diagnostics));
}));

test('Gate T: two clients cannot publish the same RP destination or the same Studio revision', { timeout: 90_000 }, () => inWorkspace('gate-t-concurrent', async directory => {
  const { fork } = await import('node:child_process');
  const { once } = await import('node:events');
  const { studioHandlers } = await import('../studio/mcp-adapter.mjs');
  const cwd = mkdtempSync(join(directory, 'run-'));
  const source = join(cwd, 'shared.rp1'), rp = join(cwd, 'shared.rp'), target = join(cwd, 'revision.rp');
  writeFileSync(source, 'rp/1 target=9 name="并发测试"\npage #home [400x220] name="首页"\n  column #root [fillxfill] padding=16\n    label #title [120x40] "原来的标题"\n');
  const built = generatePrototype({ source, output: rp, cwd });
  assert.equal(built.status, 'completed', JSON.stringify(built.diagnostics));
  const studioDir = join(cwd, 'studio');
  const opened = await studioHandlers.studio_open_project({ projectDir: studioDir, sourcePath: source, port: 0 });
  try {
    const wave = async (operation, input) => {
      const workers = ['甲', '乙'].map((value) => {
        const child = fork(new URL('./fixtures/concurrent-writer.mjs', import.meta.url), [],
          { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
        return { child, value, ready: once(child, 'message'), done: once(child, 'exit') };
      });
      try {
        await Promise.all(workers.map(worker => worker.ready));
        const results = Promise.all(workers.map(({ child }) => new Promise(resolve => {
          const accept = message => {
            if (!Object.hasOwn(message, 'answer')) return;
            child.off('message', accept);
            resolve(message.answer);
          };
          child.on('message', accept);
        })));
        for (const { child, value } of workers) child.send({ operation, input, value });
        return await results;
      } finally {
        for (const { child } of workers) if (child.connected) child.disconnect();
        await Promise.all(workers.map(worker => worker.done));
      }
    };
    const studioResults = await wave('studio', { url: opened.url, baseRevision: opened.appliedRevision });
    save(cwd, 'studio-writes.json', studioResults);
    assert.equal(studioResults.filter(result => result.ok).length, 1, JSON.stringify(studioResults));
    assert.ok(studioResults.some(result => result.code === 'E_STALE_REVISION'), JSON.stringify(studioResults));
    const listed = await studioHandlers.studio_open_project({ action: 'list' });
    assert.equal(listed.instances.find(instance => instance.url === opened.url)?.revision, opened.appliedRevision + 1);
    const kept = await studioHandlers.studio_open_project({ projectDir: studioDir });
    assert.equal(kept.appliedRevision, opened.appliedRevision + 1);
    await studioHandlers.studio_open_project({ action: 'close', projectDir: studioDir });
    const restarted = await studioHandlers.studio_open_project({ projectDir: studioDir, port: 0 });
    save(cwd, 'studio-restarted.json', restarted);
    assert.equal(restarted.appliedRevision, kept.appliedRevision);
    assert.equal(restarted.contentHash, kept.contentHash);
    const nativeResults = await wave('native', { source, rp, cwd, output: target });
    save(cwd, 'native-writes.json', nativeResults);
    assert.equal(nativeResults.filter(result => result.status === 'completed').length, 1, JSON.stringify(nativeResults));
    assert.ok(nativeResults.some(result => result.code === 'E_OUTPUT_LOCKED'), JSON.stringify(nativeResults));
    const verify = sessionTools.find(tool => tool.name === 'rp_inspect').handler({ path: target, view: 'verify' });
    save(cwd, 'native-structure.json', verify);
    assert.deepEqual(verify.structure, { unparseable: 0, danglingRefs: 0, problems: 0 });
    assert.equal(existsSync(target + '.lock'), false);
  } finally {
    await studioHandlers.studio_open_project({ action: 'close', projectDir: studioDir }).catch(() => {});
  }
}));

test('B1: only a non-geometric foreground color change reuses the prior browser evidence', { timeout: 90_000 }, () => inWorkspace('b1-equivalence', async directory => {
  const cwd = mkdtempSync(join(directory, 'run-'));
  const original = `rp/1 target=9 name="复验证明"
page #home [440x340] name="主页"
  column #root [fillxfill] padding=16 gap=8
    label #message [160x40] "准备"
    button #submit [140x40] "提交" fill=#FFFFFF color=#102030
      +on.click:
        set message = "已提交"
`;
  const steps = [click('submit'), text('message', '已提交')];
  const build = async (stem, authored) => {
    const source = join(cwd, stem + '.rp1'), rp = join(cwd, stem + '.rp');
    writeFileSync(source, authored);
    const generated = generatePrototype({ source, output: rp, cwd });
    assert.equal(generated.status, 'completed', JSON.stringify(generated.diagnostics));
    const checked = await verifyOfficialPreview({ engine: 'official', source, rp, cwd, steps, timeoutMs: 900 }, services);
    save(cwd, stem + '.json', checked);
    return checked;
  };
  const cold = await build('cold', original);
  assert.equal(cold.passed, steps.length);
  assert.equal(cold.cacheStats.reexecutedStepCount, steps.length);
  const changed = await build('color', original.replace('#102030', '#506070'));
  assert.equal(changed.passed, steps.length);
  assert.equal(changed.cacheStats.cachedStepCount, steps.length);
  assert.equal(changed.verification.browserLoaded, false);
  assert.ok(changed.priorBrowserEvidence.rpSha256);
  const wrong = await build('behavior', original.replace('set message = "已提交"', 'set message = "实际变化"'));
  assert.equal(wrong.cacheStats.cachedStepCount, 0);
  assert.equal(wrong.failed, 1);
}));

test('F3 & D2: default proofDirectory stays beside nested RP output and flush-right HTML spans stay within parent bounds', { timeout: 60_000 }, () => inWorkspace('proof-and-html-right-align', async directory => {
  const { importHtmlToRp1Spec } = await import('../scripts/html-import.mjs');
  const cwd = mkdtempSync(join(directory, 'run-'));
  const sub = join(cwd, 'nested');
  mkdirSync(sub, { recursive: true });
  const source = join(sub, 'demo.rp1'), rp = join(sub, 'demo.rp');
  writeFileSync(source, 'rp/1 target=9 name="归属检查"\npage #home [360x220] name="首页"\n  column #root [fillxfill] padding=16\n    label #title [120x32] "嵌套产物"\n');
  const built = generatePrototype({ source, output: rp, cwd });
  assert.equal(built.status, 'completed', JSON.stringify(built.diagnostics));
  const verified = await verifyOfficialPreview({ rp, source, cwd, fast: true, steps: [text('title', '嵌套产物')] }, services);
  assert.equal(verified.status, 'completed', JSON.stringify(verified.diagnostics));
  assert.equal(verified.proofReport, join(sub, 'demo.assets', 'PROOF.md'));
  assert.equal(existsSync(join(sub, 'demo.assets', 'PROOF.md')), true);
  assert.equal(existsSync(join(cwd, 'demo.assets')), false);

  const htmlFile = join(cwd, 'flex-right.html');
  writeFileSync(htmlFile, `<!DOCTYPE html><html lang="zh"><head><meta charset="UTF-8"><style>
    body{margin:0;background:#F1F5F9;display:flex;justify-content:center;font-family:-apple-system,sans-serif;}
    .phone{width:375px;background:#fff;padding:20px;box-sizing:border-box;}
    .card{background:#F8FAFC;border:1px solid #E2E8F0;border-radius:14px;padding:16px;}
    .row{display:flex;justify-content:space-between;align-items:center;}
    .badge{display:inline-block;background:#2563EB;color:#fff;font-size:11px;padding:2px 8px;border-radius:999px;}
    .stat b{font-size:24px;color:#2563EB;}
    .stat span{font-size:12px;color:#64748B;}
  </style></head><body><div class="phone"><div class="card"><div class="row">
    <span class="badge">实时</span><span class="stat"><b>128</b> <span>在线设备</span></span>
  </div></div></div></body></html>`);
  const imported = await importHtmlToRp1Spec(htmlFile, { cwd });
  const findStat = (node, parent = null) => {
    if (!node || typeof node !== 'object') return null;
    if (typeof node.text === 'string' && node.text.includes('128')) return { node, parent };
    for (const ch of node.children || []) {
      const hit = findStat(ch, node);
      if (hit) return hit;
    }
    return null;
  };
  const hit = findStat(imported.spec.pages[0].root);
  assert.ok(hit, 'expected imported stat node');
  assert.equal(hit.node.align, 'right');
  assert.ok(hit.node.x + hit.node.w <= hit.parent.w, `expected ${hit.node.x} + ${hit.node.w} <= ${hit.parent.w}`);
  assert.equal(hit.node.spans?.length, 2);
  const compiledRp = join(cwd, 'flex-right.rp');
  const compiled = generatePrototype({ rp1: imported.rp1Text, output: compiledRp, cwd, strictAudit: true });
  assert.equal(compiled.status, 'completed', JSON.stringify(compiled.diagnostics));
  assert.equal(compiled.audit.structuralOk, true);
  assert.equal(compiled.audit.aestheticOk, true);
}));
