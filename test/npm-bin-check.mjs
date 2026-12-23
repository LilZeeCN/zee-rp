// npm 包的命令行入口必须能被操作系统直接执行。
//
// 背景：package.json 的 bin 把 `.bin/zee-rp` 链接到 bin/*.mjs。目标文件没有 shebang 时，npm 照样安装成功，
// 但执行会以 ENOEXEC 失败并被 shell 当成脚本解释——`npx zee-rp` 在用户第一面就报错（0.2.0 起存在，
// 首次准备发布 npm 时由隔离安装冒烟发现）。这里同时守住 shebang 与“直接执行可用”两件事。
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readRp } from '../scripts/rp-read.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const bins = Object.values(pkg.bin);

test('MCP and browser dependencies accept compatible updates without an exact override', () => {
  const serverPkg = '@modelcontextprotocol/server';
  const clientPkg = '@modelcontextprotocol/client';
  assert.match(pkg.dependencies[serverPkg], /^\^\d+\.\d+\.\d+$/);
  assert.match(pkg.devDependencies[clientPkg], /^\^\d+\.\d+\.\d+$/);
  assert.equal(pkg.dependencies['@modelcontextprotocol/sdk'], undefined);
  assert.equal(pkg.dependencies['@hono/node-server'], undefined);
  assert.match(pkg.optionalDependencies.ws, /^\^\d+\.\d+\.\d+$/);
  assert.equal(pkg.overrides?.[serverPkg], undefined);
  assert.equal(pkg.overrides?.['@hono/node-server'], undefined);
  assert.equal(pkg.engines.node, '>=20');
});

test('package.json 声明了命令行入口', () => {
  assert.ok(bins.length >= 2, 'bin 里应当至少有 zee-rp 与 zee-rp-mcp');
  assert.deepEqual(Object.keys(pkg.bin).sort(), ['zee-rp', 'zee-rp-mcp']);
});

test('每个 bin 目标都以 node shebang 开头', () => {
  for (const target of bins) {
    const first = readFileSync(join(root, target), 'utf8').split('\n')[0];
    assert.equal(first, '#!/usr/bin/env node', `${target} 的首行必须是 shebang，否则 npx <bin> 无法执行`);
  }
});

test('bin 目标可以直接执行，不需要显式写在命令里的 node', { skip: process.platform === 'win32' }, () => {
  // CLI：直接跑 doctor，应有输出
  const cli = spawnSync(join(root, pkg.bin['zee-rp']), ['doctor'], { encoding: 'utf8', timeout: 60_000 });
  assert.notEqual(cli.error?.code, 'ENOEXEC', `${pkg.bin['zee-rp']} 无法作为程序执行：${cli.error?.message}`);
  assert.match(cli.stdout + cli.stderr, /zee-rp|Node\.js/, 'CLI 没有输出自检结果');
  // MCP：stdio 服务不响应 --help，用一次 initialize 握手验证入口能启动并报出自身版本
  const hello = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'npm-bin-check', version: '0' } } }) + '\n';
  const mcp = spawnSync(join(root, pkg.bin['zee-rp-mcp']), [], { input: hello, encoding: 'utf8', timeout: 60_000 });
  assert.notEqual(mcp.error?.code, 'ENOEXEC', `${pkg.bin['zee-rp-mcp']} 无法作为程序执行：${mcp.error?.message}`);
  const reply = mcp.stdout.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).find(message => message?.id === 1);
  assert.equal(reply?.result?.serverInfo?.name, 'zee-rp', `MCP 入口没有完成 initialize 握手：${(mcp.stderr || '').slice(0, 200)}`);
  assert.equal(reply?.result?.serverInfo?.version, pkg.version, 'MCP 服务报出的版本应当等于 package.json 的版本');
});

test('proto generate 的 --native-program 与 --nativeProgram 都绑定原生交互', () => {
  const work = mkdtempSync(join(tmpdir(), 'zee-cli-native-program-'));
  try {
    const spec = join(work, 'screen.rp1');
    const program = join(work, 'screen.interactions.json');
    writeFileSync(spec, [
      'rp/1 target=9 name="Native flag" domain=web theme=enterprise-light',
      'var $digit = ""',
      'page #calc name="计算器" canvas=[368,440]',
      '  box #root [368x440] layout=stack',
      '    input #screen [320x64] x=24 y=20 value="0" readOnly=true',
      '    button #d9 "9" [66x52] x=24 y=104',
      '',
    ].join('\n'));
    writeFileSync(program, JSON.stringify({
      program: { page: 'calc', on: { d9: { click: [{ set: { $digit: '9', '@screen': '=$digit' } }] } } },
      steps: [],
    }));
    for (const spelling of ['--native-program', '--nativeProgram']) {
      const out = join(work, spelling.slice(2));
      const result = spawnSync(process.execPath, [
        join(root, 'scripts/proto.mjs'), 'generate', '--spec', spec,
        spelling, program, '--out-dir', join(out, 'build'), '--out-rp', join(out, 'result.rp'), '--backend', 'native',
      ], { encoding: 'utf8', timeout: 120_000 });
      assert.equal(result.status, 0, `${spelling}: ${result.stderr || result.stdout.slice(-600)}`);
      const summary = readRp(readFileSync(join(out, 'result.rp')), { includeUsage: true });
      const actions = summary.pages[0].widgets.flatMap(widget => (widget.interactions ?? [])
        .flatMap(interaction => interaction.cases.flatMap(kase => kase.actions ?? [])));
      assert.ok(actions.some(action => action.type === 'set-variable'),
        `${spelling} 应把数字键的 $digit 赋值写入原生交互；实际动作：${actions.map(action => action.type).join(', ') || '（空）'}`);
      assert.ok(actions.some(action => action.type === 'set-text'),
        `${spelling} 应把 @screen 的文本更新写入原生交互；实际动作：${actions.map(action => action.type).join(', ') || '（空）'}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
