#!/usr/bin/env node
// git 合并驱动（.gitattributes 里的 merge=zee-derived，由 scripts/sync-derived.mjs --install 写入本地配置）。
// 派生清单不做内容合并。驱动只负责让这个路径可合并：package.json 做真正的三方合并，其余派生物先保留当前版本。
// 真正的再生发生在 pre-merge-commit / pre-commit：那时 git 已经把全部合并结果写回工作树。
// 驱动运行期间其它路径可能还没落盘，所以这里绝不按工作树重新生成内容。
// 参数依次为 git 交来的 %O（共同祖先）%A（当前版本，也就是工作树里的文件）%B（对方版本）%P（路径）。
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { DERIVED } from './sync-derived.mjs';

const [, , ancestor, ours, theirs, path] = process.argv;
const fail = text => { console.error(text); process.exit(1); };
if (!DERIVED.includes(path)) fail(`${path} 不是派生清单，不能交给这个合并驱动。`);
if (path !== 'package.json') process.exit(0);

const merged = spawnSync('git', ['merge-file', '-p', ours, ancestor, theirs], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (merged.status === 0) { writeFileSync(ours, merged.stdout); process.exit(0); }
// 文本合并有冲突：两侧除 files[] 之外至多一方改动时，files[] 取并集；否则是真冲突，留给人工。
const side = file => {
  try { const { files, ...rest } = JSON.parse(readFileSync(file, 'utf8')); return { files: files ?? [], rest: JSON.stringify(rest) }; }
  catch { return null; }
};
const b = side(ancestor), o = side(ours), t = side(theirs);
const rest = b && o && t ? (o.rest === t.rest ? o.rest : b.rest === o.rest ? t.rest : b.rest === t.rest ? o.rest : null) : null;
if (rest === null) fail(`${path} 在 files[] 之外有冲突。解决后运行 npm run derived:sync。`);
writeFileSync(ours, JSON.stringify({ ...JSON.parse(rest), files: [...new Set([...o.files, ...t.files])].sort() }, null, 2) + '\n');
