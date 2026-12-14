#!/usr/bin/env node
// 派生清单的唯一来源。下面四个文件都是源码树的纯函数，只能由本脚本再生，禁止手改或手工合并：
//   test/baseline-shas.json                scripts/*.mjs 的 SHA-256（按 LF 计算）
//   references/rp-language.schema.json     rp_schema.dump_language_schema()
//   package.json 的 files[]                发布路径 − 显式排除项 + 已声明公开的测试
//   release-manifest.json                  发布文件清单与 SHA-256
// 每一层只读源码、不读其它派生物，所以合并时任何一个都能单独再生。
// 用法：node scripts/sync-derived.mjs                      再生并写回
//       node scripts/sync-derived.mjs --check              只核对，过期则退出 1
//       node scripts/sync-derived.mjs --only <path>        只写回一个派生物（合并驱动用）
//       node scripts/sync-derived.mjs --stage              再生，并暂存本次改动且此前无未暂存修改的派生物（pre-commit 用）
//       node scripts/sync-derived.mjs --install            把“提交时自动再生、合并冲突时自动再生”写入本仓库的本地 git 配置
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnPythonSync } from './python.mjs';
import { releaseManifest, releasePaths } from './pack-release.mjs';

export const DERIVED = Object.freeze(['package.json', 'references/rp-language.schema.json', 'release-manifest.json', 'test/baseline-shas.json']);
// 在发布树里、但不进 npm 包的文件。
const NOT_PACKED = new Set([
  '.gitattributes', '.gitignore', '.npmignore',                         // 版本库元数据
  '.github/workflows/pages.yml', '.github/workflows/test-desktop.yml',  // 只在 GitHub 主机上运行
  'package-lock.json',                                                  // npm 自行生成
  'benchmarks/native-handoff/frozen-night-school-design.json',          // 留出评测输入
  'benchmarks/native-handoff/held-out-night-school.json',
  'benchmarks/native-handoff/reflow/service-intake.rp1.json',
]);
const [PACKAGE_PATH, SCHEMA_PATH, MANIFEST_PATH, BASELINE_PATH] = DERIVED;
const CONFLICT = /^(<<<<<<< |>>>>>>> )/m;
const ROOT = fileURLToPath(new URL('..', import.meta.url));

const json = value => JSON.stringify(value, null, 2) + '\n';
const git = args => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });

function baseline(root) {
  const dir = join(root, 'scripts');
  const rows = readdirSync(dir).filter(name => name.endsWith('.mjs')).sort()
    .map(name => [name, createHash('sha256').update(readFileSync(join(dir, name), 'utf8').replace(/\r\n/g, '\n'), 'utf8').digest('hex')]);
  return json(Object.fromEntries(rows));
}

function schema(root) {
  // -B：不往 scripts/ 写 __pycache__。PYTHONHASHSEED=0：schema 的键序来自 set 迭代，
  // 不固定种子则每次进程的字节都不同，字节级核对永远无法稳定。
  const run = spawnPythonSync(['-B', '-c', "import sys; sys.path.insert(0, 'scripts'); from rp_schema import dump_language_schema; sys.stdout.write(dump_language_schema())"],
    { cwd: root, encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONHASHSEED: '0' } });
  if (run.status !== 0) throw new Error(`rp-language.schema.json 生成失败：${(run.stderr || run.error?.message || '').trim()}`);
  return run.stdout;
}

// git 合并驱动交来的三个临时文件（base、ours、theirs）。只有当两侧除 files[] 之外至多一方改动时才自动解决。
function mergePackageSides([base, ours, theirs]) {
  const side = file => {
    try { const { files, ...rest } = JSON.parse(readFileSync(file, 'utf8')); return { files: files ?? [], rest: JSON.stringify(rest) }; }
    catch { return null; }
  };
  const b = side(base), o = side(ours), t = side(theirs);
  if (!b || !o || !t) return null;
  const rest = o.rest === t.rest ? o.rest : b.rest === o.rest ? t.rest : b.rest === t.rest ? o.rest : null;
  return rest === null ? null : JSON.stringify({ ...JSON.parse(rest), files: [...new Set([...o.files, ...t.files])].sort() });
}

// files[] 里的测试部分是人工决定（哪些测试公开），原样保留；其余路径由发布树推出。
function packageJson(root, sides) {
  let text = readFileSync(join(root, PACKAGE_PATH), 'utf8');
  if (CONFLICT.test(text)) {
    text = sides && mergePackageSides(sides);
    if (!text) throw new Error(`${PACKAGE_PATH} 有冲突且不止 files[] 一处；先解决它的其它冲突，再运行 npm run derived:sync。`);
  }
  const pkg = JSON.parse(text);
  const declared = (Array.isArray(pkg.files) ? pkg.files : []).filter(item => item.startsWith('test/'));
  pkg.files = [...new Set([...declared, ...releasePaths(root, declared).filter(item => !item.startsWith('test/') && !NOT_PACKED.has(item))])].sort();
  return json(pkg);
}

export function buildDerived({ root = ROOT, packageSides } = {}) {
  // 派生物只依赖源码；源码里还有冲突标记时再生只会把冲突烘进清单。
  const marked = releasePaths(root, []).filter(path => !DERIVED.includes(path) && existsSync(join(root, path)) && CONFLICT.test(readFileSync(join(root, path), 'utf8')));
  if (marked.length) throw new Error(`源码仍有冲突标记，先解决再再生：${marked.slice(0, 8).join('、')}${marked.length > 8 ? '…' : ''}`);
  const texts = { [BASELINE_PATH]: baseline(root), [SCHEMA_PATH]: schema(root), [PACKAGE_PATH]: packageJson(root, packageSides) };
  texts[MANIFEST_PATH] = json(releaseManifest(root, { [BASELINE_PATH]: texts[BASELINE_PATH], [SCHEMA_PATH]: texts[SCHEMA_PATH] }));
  return texts;
}

function install() {
  if (git(['rev-parse', '--git-dir']).status !== 0) return;   // npm 包里没有版本库，无事可做
  for (const [key, value] of [
    ['core.hooksPath', '.githooks'],
    ['merge.zee-derived.name', 'zee-rp derived manifests are regenerated, never merged'],
    ['merge.zee-derived.driver', 'node scripts/merge-derived.mjs %O %A %B %P'],
  ]) git(['config', key, value]);
  console.log('已启用：提交时自动再生派生清单（.githooks/pre-commit），派生清单冲突时自动再生（merge=zee-derived）。');
}

export function main(argv) {
  const flag = argv.find(arg => arg.startsWith('--') && arg !== '--sides') ?? null;
  const value = name => { const at = argv.indexOf(name); return at < 0 ? null : argv[at + 1]; };
  const only = value('--only'), sidesAt = argv.indexOf('--sides');
  if (only && !DERIVED.includes(only)) throw new Error(`--only 只接受派生物：${DERIVED.join('、')}`);
  if (flag === '--install') { install(); return 0; }
  // 再生之前就没有未暂存修改的派生物，才可以由 pre-commit 直接暂存。
  const clean = new Map(DERIVED.map(path => [path, git(['diff-files', '--quiet', '--', path]).status === 0]));
  const texts = buildDerived({ packageSides: sidesAt < 0 ? undefined : argv.slice(sidesAt + 1, sidesAt + 4) });
  const current = path => existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), 'utf8') : null;
  const stale = DERIVED.filter(path => current(path) !== texts[path]);
  if (flag === '--check') {
    for (const path of stale) console.error(`过期：${path}`);
    if (stale.length) console.error(`派生清单与源码树不一致（${stale.length} 项）。运行 npm run derived:sync 再生，不要手工合并。`);
    return stale.length ? 1 : 0;
  }
  for (const path of only ? [only] : DERIVED) {
    if (!stale.includes(path)) continue;
    writeFileSync(join(ROOT, path), texts[path]);
    if (flag === '--stage') {
      if (clean.get(path)) git(['add', '--', path]);
      else console.error(`未暂存 ${path}：再生之前它已有未暂存的修改，请确认后自行加入提交。`);
    }
  }
  if (!only) console.log(stale.length ? `已再生：${stale.join('、')}` : '派生清单已是最新。');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try { process.exit(main(process.argv.slice(2))); }
  catch (error) { console.error(error.message); process.exit(1); }
}
