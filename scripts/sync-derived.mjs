#!/usr/bin/env node
// 派生清单的唯一来源。下面四个文件都是源码树的纯函数，只能由本脚本再生，禁止手改或手工合并：
//   test/baseline-shas.json                scripts/*.mjs 的 SHA-256（按 LF 计算）
//   references/rp-language.schema.json     rp_schema.dump_language_schema()
//   package.json 的 files[]                发布路径 − 显式排除项 + 已声明公开的测试
//   release-manifest.json                  发布文件清单与 SHA-256
// 真相源是 git 索引，也就是“将要被提交的内容”，不是工作目录：合并驱动运行时索引已是完整的合并结果而
// 工作目录还是旧的，工作目录里的临时文件也不该进入清单。不在版本库里（npm 包）时退回按目录遍历。
// 用法：node scripts/sync-derived.mjs                      再生并写回
//       node scripts/sync-derived.mjs --check              只核对，过期则退出 1
//       node scripts/sync-derived.mjs --stage              再生，并暂存本次改动且此前无未暂存修改的派生物（提交钩子用）
//       node scripts/sync-derived.mjs --install            把“提交时自动再生、合并后自动补进合并提交”写入本仓库的本地 git 配置
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnPythonSync } from './python.mjs';
import { releaseCandidate, releaseManifestOf, selectReleasePaths, walkReleaseTree } from './pack-release.mjs';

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
const git = args => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

// 已暂存的内容：候选发布路径、按路径取字节、尚未解决的冲突路径。
function staged() {
  const listed = git(['ls-files', '-s', '-z']);
  if (listed.status !== 0) return null;   // npm 包里没有版本库
  const oids = new Map(), unmerged = [];
  for (const row of listed.stdout.split('\0').filter(Boolean)) {
    const tab = row.indexOf('\t');
    const [mode, oid, stage] = row.slice(0, tab).split(' ');
    if (stage !== '0') unmerged.push(row.slice(tab + 1));
    else if (mode === '100644' || mode === '100755') oids.set(row.slice(tab + 1), oid);   // 符号链接不进发布
  }
  const cache = new Map();
  const paths = [...oids.keys()].filter(releaseCandidate);
  const wanted = [...new Set(paths.map(path => oids.get(path)))].filter(oid => !cache.has(oid));
  const out = spawnSync('git', ['cat-file', '--batch'], { cwd: ROOT, input: `${wanted.join('\n')}\n`, maxBuffer: 1024 * 1024 * 1024 });
  if (out.status !== 0) throw new Error(`读取暂存内容失败：${out.stderr.toString().trim()}`);
  let at = 0;
  for (const oid of wanted) {
    const eol = out.stdout.indexOf(0x0a, at);
    const size = Number(out.stdout.subarray(at, eol).toString().split(' ')[2]);
    cache.set(oid, out.stdout.subarray(eol + 1, eol + 1 + size));
    at = eol + 1 + size + 1;
  }
  return { unmerged, candidates: () => paths, read: path => cache.get(oids.get(path)) ?? null };
}

function workingTree(root) {
  const paths = walkReleaseTree(root).filter(releaseCandidate);
  return { unmerged: [], candidates: () => paths, read: path => readFileSync(join(root, path)) };
}

// -B + 独立的空字节码前缀：不读也不写 __pycache__。集合字面量的迭代序会随编译进程的哈希种子
// 变化并烤进 .pyc，读别人的缓存就会得到另一种键序。这里固定种子并永远从源码编译。
function schema(source) {
  const cache = mkdtempSync(join(tmpdir(), 'zee-schema-'));
  try {
    const run = spawnPythonSync(['-B', '-c', "import sys; sys.path.insert(0, 'scripts'); from rp_schema import dump_language_schema; sys.stdout.write(dump_language_schema())"],
      { cwd: source, encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONHASHSEED: '0', PYTHONPYCACHEPREFIX: cache } });
    if (run.status !== 0) throw new Error(`rp-language.schema.json 生成失败：${(run.stderr || run.error?.message || '').trim()}`);
    // Windows 的 Python 文本模式会把 stdout 写成 CRLF；入库文件统一 LF。
    return run.stdout.replace(/\r\n/g, '\n');
  } finally { rmSync(cache, { recursive: true, force: true }); }
}

export function buildDerived({ root = ROOT } = {}) {
  const index = staged();
  const tree = index ?? workingTree(root);
  const bytes = path => {
    const value = tree.read(path);
    if (value === undefined || value === null) {
      throw new Error(`${path} 还没有暂存${tree.unmerged.includes(path) ? '，或仍有冲突' : ''}；先解决或 git add，再运行 npm run derived:sync。`);
    }
    return value;
  };
  const texts = {};
  texts[BASELINE_PATH] = json(Object.fromEntries(tree.candidates()
    .filter(path => dirname(path) === 'scripts' && path.endsWith('.mjs')).sort()
    .map(path => [basename(path), createHash('sha256').update(bytes(path).toString('utf8').replace(/\r\n/g, '\n'), 'utf8').digest('hex')])));
  // 生成器只读 scripts/ 下的 Python 与契约文件；按索引生成时把它们从暂存内容落到临时目录再运行。
  const scripts = mkdtempSync(join(tmpdir(), 'zee-scripts-'));
  try {
    if (index) for (const path of tree.candidates()) if (path.startsWith('scripts/')) {
      mkdirSync(dirname(join(scripts, path)), { recursive: true });
      writeFileSync(join(scripts, path), bytes(path));
    }
    texts[SCHEMA_PATH] = schema(index ? scripts : root);
  } finally { rmSync(scripts, { recursive: true, force: true }); }
  // files[] 里的测试部分是人工决定（哪些测试公开），原样保留；其余路径由发布树推出。
  const packageText = bytes(PACKAGE_PATH).toString('utf8');
  if (CONFLICT.test(packageText)) throw new Error(`${PACKAGE_PATH} 仍有冲突标记；先解决它，再运行 npm run derived:sync。`);
  const pkg = JSON.parse(packageText);
  const declared = (Array.isArray(pkg.files) ? pkg.files : []).filter(item => item.startsWith('test/'));
  const paths = selectReleasePaths(tree.candidates(), declared);
  pkg.files = [...new Set([...declared, ...paths.filter(item => !item.startsWith('test/') && !NOT_PACKED.has(item))])].sort();
  texts[PACKAGE_PATH] = json(pkg);
  texts[MANIFEST_PATH] = json(releaseManifestOf(paths, path => texts[path] ?? bytes(path), pkg.version));
  return texts;
}

function install() {
  if (git(['rev-parse', '--git-dir']).status !== 0) return;   // npm 包里没有版本库，无事可做
  for (const [key, value] of [
    ['core.hooksPath', '.githooks'],
    ['merge.zee-derived.name', 'zee-rp derived manifests: mergeable placeholder, regenerated after the merge'],
    ['merge.zee-derived.driver', 'node scripts/merge-derived.mjs %O %A %B %P'],
  ]) git(['config', key, value]);
  // 输出到 stderr：prepare 可能在 npm pack --json 等读取 stdout JSON 时运行，stdout 必须保持干净。
  console.error('已启用：提交时自动再生派生清单，合并完成后自动补进合并提交，派生清单冲突时保持可合并。');
}

export function main(argv) {
  const flag = argv.find(arg => arg.startsWith('--')) ?? null;
  if (flag === '--install') { install(); return 0; }
  if (flag !== null && !['--check', '--stage'].includes(flag)) throw new Error(`未知参数 ${flag}`);
  // 再生之前就没有未暂存修改的派生物，才可以在提交时直接暂存。
  const clean = new Map(DERIVED.map(path => [path, git(['diff-files', '--quiet', '--', path]).status === 0]));
  const texts = buildDerived();
  const current = path => existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), 'utf8') : null;
  const stale = DERIVED.filter(path => current(path) !== texts[path]);
  if (flag === '--check') {
    for (const path of stale) console.error(`过期：${path}`);
    if (stale.length) console.error(`派生清单与暂存内容不一致（${stale.length} 项）。运行 npm run derived:sync 再生，不要手工合并。`);
    return stale.length ? 1 : 0;
  }
  for (const path of stale) {
    writeFileSync(join(ROOT, path), texts[path]);
    if (flag === '--stage') {
      if (clean.get(path)) git(['add', '--', path]);
      else console.error(`未暂存 ${path}：再生之前它已有未暂存的修改，请确认后自行加入提交。`);
    }
  }
  if (stale.length) console.log(`已再生：${stale.join('、')}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try { process.exit(main(process.argv.slice(2))); }
  catch (error) { console.error(error.message); process.exit(1); }
}
