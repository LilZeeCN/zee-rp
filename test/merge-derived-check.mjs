// 派生清单的合并后补全只能改写 git 刚刚生成的合并提交：普通提交和快进来的上游提交都不行。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { isMergeCommit } from '../scripts/merge-derived.mjs';

const fieldsOf = cwd => spawnSync('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], { cwd, encoding: 'utf8' }).stdout.trim().split(' ');

test('only a merge commit is amended', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'zee-merge-probe-'));
  const git = args => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }); assert.equal(r.status, 0, r.stderr); };
  for (const [key, value] of [['user.email', 'probe@test'], ['user.name', 'probe'], ['commit.gpgsign', 'false'], ['init.defaultBranch', 'main']]) git(['config', key, value]);
  git(['init', '-q']);
  writeFileSync(join(cwd, 'a'), 'a'); git(['add', 'a']); git(['commit', '-q', '-m', 'base']);
  const base = fieldsOf(cwd);
  git(['checkout', '-q', '-b', 'side']);
  writeFileSync(join(cwd, 'b'), 'b'); git(['add', 'b']); git(['commit', '-q', '-m', 'side']);
  git(['checkout', '-q', 'main']); git(['checkout', '-q', '-b', 'other', 'HEAD']);
  writeFileSync(join(cwd, 'c'), 'c'); git(['add', 'c']); git(['commit', '-q', '-m', 'other']);
  assert.equal(isMergeCommit(fieldsOf(cwd)), false, 'an ordinary commit must never be amended');
  git(['merge', '-q', '--no-edit', 'side']);
  assert.equal(isMergeCommit(fieldsOf(cwd)), true, 'the merge commit git just created is the one to amend');
  git(['checkout', '-q', 'main']); git(['merge', '-q', '--ff-only', 'side']);
  assert.equal(isMergeCommit(fieldsOf(cwd)), false, 'a fast-forward leaves an upstream commit at HEAD');
  assert.deepEqual(fieldsOf(cwd).slice(1), base.slice(0, 1), 'and that upstream commit keeps its parent');
});
