#!/usr/bin/env node
// 统一 CLI 入口：node bin/axure.mjs <command> [args...] → 经 AxureSession 透传执行 scripts/ 存量脚本。
// --help 列注册表全部命令与一句话用途；<command> --help 显示该命令 usage；退出码透传子进程退出码。
// 命令名解析只消费 argv[0] 一个词，但先按两词再按一词查注册表——axvg 三个子命令在注册表里各占一条
// （'axvg build' 等），子命令词 'build' 必须原样留在参数里转发给 axvg.mjs。
import { AxureSession } from '../scripts/engine.mjs';
import { getCommand, listCommands } from '../scripts/registry.mjs';

const argv = process.argv.slice(2);

if (argv[0] === 'studio') {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const cliPath = fileURLToPath(new URL('../studio/cli.mjs', import.meta.url));
  const res = spawnSync(process.execPath, [cliPath, ...argv.slice(1)], { stdio: 'inherit' });
  process.exit(res.status ?? 0);
}

const directCommands = {
  'preview-issue': {load: () => import('../scripts/preview-issue.mjs'), run:'runIssueCli', help:'录制 Axure 预览里的问题并回放'},
  'reuse-page': {load: () => import('../scripts/reuse-native-page.mjs'), run:'runReusePageCli', help:'用已有原生页面作为变体的起点'},
  'reuse-flow': {load: () => import('../scripts/reuse-native-flow.mjs'), run:'runReuseFlowCli', help:'用人工原生页面组装新流程并自动接好内部跳转'},
  'scoped-edit': {load: () => import('../scripts/scoped-native-edit.mjs'), run:'runScopedNativeEditCli', help:'只交付符合指定范围的原生改稿'},
  'preview-review': {load: () => import('../scripts/preview-compare.mjs'), run:'runPreviewReviewCli', help:'用同一官方截图和断言复检返工'},
  'preview-compare': {load: () => import('../scripts/preview-compare.mjs'), run:'runPreviewCompareCli', help:'同一路径重放原版与改稿，生成对照'},
  'edit-benchmark': {load: () => import('../scripts/native-edit-benchmark.mjs'), run:'runNativeEditBenchmarkCli', help:'在已有工程实测改稿范围、耗时和行为'},
};

if (Object.hasOwn(directCommands, argv[0])) {
  const command=directCommands[argv[0]];
  try { await (await command.load())[command.run](argv.slice(1)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
  process.exit(process.exitCode ?? 0);
}

if (argv[0] === 'doctor') {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const doctorPath = fileURLToPath(new URL('../scripts/doctor.mjs', import.meta.url));
  const res = spawnSync(process.execPath, [doctorPath, ...argv.slice(1)], { stdio: 'inherit' });
  process.exit(res.status ?? 0);
}

function commandList() {
  const studioEntry = `  ${'studio'.padEnd(24)} 启动或操作 zee-rp Studio 自由画布 (start / context / screenshot / export)`;
  const doctorEntry = `  ${'doctor'.padEnd(24)} 一键检查 Node / Python / 依赖 / Chrome / RP9 模板与可用能力矩阵 (--json / --strict)`;
  return [studioEntry, doctorEntry, ...Object.entries(directCommands).map(([name,cmd])=>`  ${name.padEnd(24)} ${cmd.help}`), ...listCommands().map(c => `  ${c.command.padEnd(24)} ${c.summary}`)].join('\n');
}

if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
  // npm 安装后命令是 zee-rp；从源码运行时等价于 node bin/axure.mjs。
  console.log(`用法: zee-rp <command> [args...]\n\n可用命令（zee-rp <command> --help 看脚本原生 usage；从源码运行时把 zee-rp 换成 node bin/axure.mjs）：\n${commandList()}`);
  process.exit(0);
}

// 两词优先：'axvg build' 命中后 'build' 仍在参数流里；一词命令退化到 argv[0]。
let resolved = null;
for (const words of [2, 1]) {
  const hit = getCommand(argv.slice(0, words).join(' '));
  if (hit) { resolved = hit; break; }
}

if (!resolved) {
  console.error(`未知命令 "${argv.slice(0, 2).join(' ')}"；可用命令：\n${commandList()}`);
  process.exit(1);
}

const args = argv.slice(1); // 只消费命令词本身，其余参数原样转发
if (args.includes('--help') || args.includes('-h')) {
  console.log(`${resolved.command} — ${resolved.summary}\n透传用法: zee-rp ${resolved.command} [脚本原参数...]\n脚本 usage: ${resolved.usage}`);
  process.exit(0);
}

try {
  const result = new AxureSession().run(resolved.command, args);
  if (result.stdout.length) process.stdout.write(result.stdout);
  if (result.stderr.length) process.stderr.write(result.stderr);
  process.exit(result.status ?? 1);
} catch (error) {
  // 引擎拒绝（红线/白名单/未知命令）只走 stderr，不污染 stdout。
  console.error(error && error.message ? error.message : String(error));
  process.exit(1);
}
