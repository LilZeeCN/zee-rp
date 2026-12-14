#!/usr/bin/env node
// git 合并驱动（.gitattributes 里的 merge=zee-derived，由 scripts/sync-derived.mjs --install 写入本地配置）。
// 派生清单不做三方合并：按合并后的源码树再生本文件。
// 参数依次为 git 交来的 %O（共同祖先）%A（当前版本）%B（对方版本）%P（路径）。
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DERIVED } from './sync-derived.mjs';

const [, , ancestor, ours, theirs, path] = process.argv;
const fail = text => { console.error(text); process.exit(1); };
if (!DERIVED.includes(path)) fail(`${path} 不是派生清单，不能交给这个合并驱动。`);

const git = args => spawnSync('git', args, { encoding: 'utf8' });
// 源码的冲突要先解决；其余派生物各自由自己的驱动实例再生。
const unresolved = git(['diff', '--name-only', '--diff-filter=U']).stdout.split('\n').filter(name => name && !DERIVED.includes(name));
if (unresolved.length) {
  fail(`源码仍有冲突，派生清单暂不再生。先解决：${unresolved.slice(0, 8).join('、')}${unresolved.length > 8 ? '…' : ''}\n然后运行 npm run derived:sync。`);
}
const sides = path === 'package.json' ? ['--sides', ancestor, ours, theirs] : [];
process.exit(spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'sync-derived.mjs'), '--only', path, ...sides], { stdio: 'inherit' }).status ?? 1);
