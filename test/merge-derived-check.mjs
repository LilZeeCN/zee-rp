// 派生清单的合并后补全只能改写 git 刚刚生成的合并提交：普通提交和快进来的上游提交都不行。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { isMergeCommit } from '../scripts/merge-derived.mjs';

const git = args => spawnSync('git', args, { encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname }).stdout.trim();
const fieldsOf = revision => git(['rev-list', '--parents', '-n', '1', revision]).split(' ');

test('only a merge commit counts as one, measured on this repository', () => {
  const merge = git(['rev-list', '--merges', '-n', '1', 'HEAD']);
  const plain = git(['rev-list', '--no-merges', '-n', '1', 'HEAD']);
  assert.ok(merge && plain, 'the repository needs one merge and one ordinary commit in history');
  assert.equal(fieldsOf(merge).length, 3, 'rev-list prints the commit followed by both parents');
  assert.equal(isMergeCommit(fieldsOf(merge)), true);
  assert.equal(fieldsOf(plain).length, 2, 'an ordinary commit has a single parent line entry');
  assert.equal(isMergeCommit(fieldsOf(plain)), false, 'an ordinary or fast-forwarded commit must never be amended');
});
