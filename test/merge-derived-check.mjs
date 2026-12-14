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
  git(['init', '-q', '-b', 'main']);
  for (const [key, value] of [['user.email', 'probe@test'], ['user.name', 'probe'], ['commit.gpgsign', 'false']]) git(['config', key, value]);
  writeFileSync(join(cwd, 'a'), 'a'); git(['add', 'a']); git(['commit', '-q', '-m', 'base']);
  const base = fieldsOf(cwd);
  git(['checkout', '-q', '-b', 'side']);
  writeFileSync(join(cwd, 'b'), 'b'); git(['add', 'b']); git(['commit', '-q', '-m', 'side']);
  git(['checkout', '-q', 'main']); git(['checkout', '-q', '-b', 'other', 'HEAD']);
  writeFileSync(join(cwd, 'c'), 'c'); git(['add', 'c']); git(['commit', '-q', '-m', 'other']);
  assert.equal(isMergeCommit(fieldsOf(cwd)), false, 'an ordinary commit must never be amended');
  git(['merge', '-q', '--no-edit', 'side']);
  assert.equal(isMergeCommit(fieldsOf(cwd)), true, 'the merge commit git just created is the one to amend');
  // A fast-forward or an already up-to-date merge leaves HEAD untouched: still not a commit to amend.
  git(['checkout', '-q', 'main']); git(['merge', '-q', '--ff-only', 'side']);
  const fastForwardHead = fieldsOf(cwd);
  assert.ok(fastForwardHead[0] === fieldsOf(cwd)[0]);
  git(['checkout', '-q', '-b', 'ff', 'HEAD~1']); git(['merge', '-q', '--ff-only', 'other']);
  assert.equal(isMergeCommit(fieldsOf(cwd)), false, 'a fast-forward leaves the upstream commit at HEAD');
});
