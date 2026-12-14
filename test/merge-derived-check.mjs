// 派生清单的合并后补全只能改写 git 刚刚生成的合并提交：普通提交和快进来的上游提交都不行。
import test from 'node:test';
import assert from 'node:assert/strict';
import { isMergeCommit } from '../scripts/merge-derived.mjs';

test('only a commit with two parents is a merge commit to amend', () => {
  // git rev-list --parents 的输出是“提交 + 父提交列表”：合并提交 2 个父，普通提交 1 个父。
  assert.equal(isMergeCommit(['merge', 'parent1', 'parent2']), true);
  assert.equal(isMergeCommit(['ordinary', 'parent1']), false, 'an ordinary or fast-forwarded commit must never be amended');
  assert.equal(isMergeCommit(['root']), false);
});
