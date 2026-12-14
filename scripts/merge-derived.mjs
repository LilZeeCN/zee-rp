#!/usr/bin/env node
// 只针对派生清单（见 scripts/sync-derived.mjs），有两个职责。
//
// 1) git 合并驱动（.gitattributes 里的 merge=zee-derived，由 sync-derived --install 写入本地配置）。
//    驱动运行时 git 按路径顺序处理合并，排在前面的派生物看不到排在后面的源码的合并结果，所以这里绝不重新
//    生成内容：package.json 做真正的三方合并（files[] 取两侧并集），其余派生物先保留当前版本，让合并走完。
//    参数依次是 git 交来的 %O（共同祖先）%A（当前版本，即工作目录里的文件）%B（对方版本）%P（路径）。
//
// 2) post-merge 钩子调用 --finish。合并提交的内容在任何钩子运行之前就已确定，所以等合并完成后，这里按
//    完整的合并结果再生派生清单，并补进刚刚生成的本地合并提交。
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DERIVED } from './sync-derived.mjs';

const scripts = dirname(fileURLToPath(import.meta.url));
const git = args => spawnSync('git', args, { cwd: join(scripts, '..'), encoding: 'utf8' });
const fail = text => { console.error(text); process.exit(1); };

// `git rev-list --parents -n 1 HEAD` prints the commit followed by its parents:
// three fields for a merge commit, two for an ordinary one.
export const isMergeCommit = fields => fields.length === 3;

// git 在 post-merge 钩子返回之后才清理合并状态，在那之前既不能改写提交，索引也还不算定稿。
function merging() {
  return git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0;
}
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function finish() {
  for (let waited = 0; merging() && waited < 15000; waited += 100) sleep(100);
  if (merging()) fail('合并状态迟迟没有结束，派生清单未补写；稍后运行 npm run derived:sync。');
  // 只补进“刚刚由本次合并生成”的本地合并提交。快进合并的 HEAD 是上游提交，不能改写。
  const head = git(['rev-list', '--parents', '-n', '1', 'HEAD']).stdout.trim().split(' ');
  const regenerated = spawnSync(process.execPath, [join(scripts, 'sync-derived.mjs'), '--stage'], { stdio: 'inherit' });
  if (regenerated.status !== 0) return regenerated.status ?? 1;
  if (git(['diff', '--cached', '--quiet']).status === 0) return 0;
  if (!isMergeCommit(head)) {
    console.error('派生清单已再生并暂存；这次是快进合并，没有改写上游提交，请把它们单独提交。');
    return 0;
  }
  const amended = spawnSync('git', ['commit', '--amend', '--no-edit'], { stdio: 'inherit' });
  if (amended.status !== 0) fail('合并提交补写失败；派生清单已暂存，请手动执行 git commit --amend --no-edit。');
  console.error('已把再生后的派生清单补进合并提交。');
  return 0;
}

// git 合并驱动：%O %A %B %P。
export function drive([ancestor, ours, theirs, path]) {
  if (!DERIVED.includes(path)) fail(`${path} 不是派生清单，不能交给这个合并驱动。`);
  if (path !== 'package.json') return 0;
  const merged = spawnSync('git', ['merge-file', '-p', ours, ancestor, theirs], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (merged.status === 0) { writeFileSync(ours, merged.stdout); return 0; }
  // 文本合并有冲突：两侧除 files[] 之外至多一方改动时，files[] 取并集；否则是真冲突，留给人工。
  const side = file => {
    try { const { files, ...rest } = JSON.parse(readFileSync(file, 'utf8')); return { files: files ?? [], rest: JSON.stringify(rest) }; }
    catch { return null; }
  };
  const b = side(ancestor), o = side(ours), t = side(theirs);
  const rest = b && o && t ? (o.rest === t.rest ? o.rest : b.rest === o.rest ? t.rest : b.rest === t.rest ? o.rest : null) : null;
  if (rest === null) fail(`${path} 在 files[] 之外有冲突。解决后运行 npm run derived:sync。`);
  writeFileSync(ours, JSON.stringify({ ...JSON.parse(rest), files: [...new Set([...o.files, ...t.files])].sort() }, null, 2) + '\n');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  process.exit(process.argv[2] === '--finish' ? finish() : drive(process.argv.slice(2)));
}
