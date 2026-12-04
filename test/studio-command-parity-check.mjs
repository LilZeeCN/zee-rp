import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
// 命令注册表三方 parity(figcraft xtask parity 的等价门禁):
// 分组表(COMMAND_TYPES_BY_GROUP)↔ 派生全集(VALID_COMMAND_TYPES)↔ dispatch 表(COMMAND_HANDLERS)
// ↔ 字段契约(COMMAND_CONTRACTS)必须精确一致。新增命令只改一处,其余面由本门禁强制同步。
import { COMMAND_TYPES_BY_GROUP, VALID_COMMAND_TYPES, COMMAND_HANDLERS } from '../studio/commands.mjs';
import { COMMAND_CONTRACTS, validateCommandFields } from '../studio/command-contracts.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('命令注册表三方 parity:分组表、dispatch 表与字段契约精确覆盖同一命令全集', () => {
  // 1. 分组表无重复(同一类型出现在两组会让文档口径与 MCP enum 漂移)
  const flat = Object.values(COMMAND_TYPES_BY_GROUP).flat();
  const seen = new Set();
  for (const type of flat) {
    assert.ok(!seen.has(type), `命令类型 ${type} 在 COMMAND_TYPES_BY_GROUP 中重复出现`);
    seen.add(type);
  }
  // 2. 派生全集与分组表一致
  assert.deepEqual(VALID_COMMAND_TYPES, flat);
  // 3. dispatch 表双向精确覆盖注册表(缺处理器=运行时落 default 报错;多出的键=死处理器)
  const handlerKeys = new Set(Object.keys(COMMAND_HANDLERS));
  for (const type of VALID_COMMAND_TYPES) {
    assert.ok(handlerKeys.has(type), `命令 ${type} 在 COMMAND_HANDLERS 中缺少 dispatch 处理器`);
  }
  for (const key of handlerKeys) {
    assert.ok(VALID_COMMAND_TYPES.includes(key), `COMMAND_HANDLERS 存在注册表外的键 ${key}(死处理器)`);
  }
  // 4. 字段契约覆盖所有命令(含别名),且不包含注册表外的键
  const contractKeys = new Set(Object.keys(COMMAND_CONTRACTS));
  for (const type of VALID_COMMAND_TYPES) {
    assert.ok(contractKeys.has(type), `命令 ${type} 在 COMMAND_CONTRACTS 中缺少字段契约`);
  }
  for (const key of contractKeys) {
    assert.ok(VALID_COMMAND_TYPES.includes(key), `COMMAND_CONTRACTS 存在注册表外的键 ${key}`);
  }
});

test('程序化命令处理器不得调用弹窗或抛出裸 Error（错误须走 cmdError）', () => {
  const casesDir = join(ROOT, 'studio', 'commands', 'cases');
  const commandFiles = [
    join(ROOT, 'studio', 'mcp-adapter.mjs'),
    join(ROOT, 'studio', 'commands', 'apply.mjs'),
    ...readdirSync(casesDir).filter(f => f.endsWith('.mjs')).sort().map(f => join(casesDir, f)),
  ];
  for (const filePath of commandFiles) {
    const content = readFileSync(filePath, 'utf8');
    assert.ok(!/\b(?:alert|confirm|prompt)\s*\(/.test(content), `${filePath} 不得调用浏览器弹窗`);
    if (filePath.startsWith(casesDir)) {
      assert.ok(!/\bthrow\s+new\s+Error\s*\(/.test(content), `${filePath} 存在裸 throw new Error(...)，请改用 cmdError('E_...', ...)`);
    }
  }
});

test('命令契约拒绝纯空白标识符（防止空格 ID 绕过 minLength 校验）', () => {
  const cases = [
    { type: 'moveNode', nodeId: '   ', x: 10, y: 10 },
    { type: 'deleteNode', nodeId: '\t' },
    { type: 'renameNode', nodeId: 'box1', pageId: '  ', name: 'Ok' },
    { type: 'setProperties', nodeId: ' ', properties: { text: 'x' } },
    { type: 'reorderPages', pageIds: ['home', '   '] },
    { type: 'duplicatePage', pageId: ' ', newPageId: 'p2' },
  ];
  for (const cmd of cases) {
    assert.throws(
      () => validateCommandFields(cmd, 0),
      err => typeof err?.code === 'string' && err.code.startsWith('E_'),
      `命令 ${cmd.type} 应拒绝纯空白标识符`,
    );
  }
});

test('产物卫生门禁（check-tracked-artifacts）拦截二进制、未批准字体与临时编译残余', () => {
  const probe = mkdtempSync(join(tmpdir(), 'zee-rp-artifacts-'));
  try {
    mkdirSync(join(probe, 'tools'), { recursive: true });
    mkdirSync(join(probe, '.tmp-build'), { recursive: true });
    const checker = join(probe, 'tools', 'check-tracked-artifacts.mjs');
    copyFileSync(join(ROOT, 'tools', 'check-tracked-artifacts.mjs'), checker);
    writeFileSync(join(probe, 'bad.rp'), 'dummy');
    writeFileSync(join(probe, 'bad.ttf'), 'dummy');
    writeFileSync(join(probe, '.env'), 'SECRET=1');
    writeFileSync(join(probe, '.tmp-build', 'compile-plan.json'), '{}');
    const r = spawnSync(process.execPath, [checker], { cwd: probe, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /bad\.rp/);
    assert.match(r.stderr, /bad\.ttf/);
    assert.match(r.stderr, /\.env/);
    assert.match(r.stderr, /compile-plan\.json/);
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
});
