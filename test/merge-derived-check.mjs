// The post-merge step must amend exactly the commits git just created by merging: never a
// fast-forwarded upstream commit, never an ordinary commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const source = readFileSync(new URL('../scripts/merge-derived.mjs', import.meta.url), 'utf8');
const parentsOf = commit => spawnSync('git', ['rev-list', '--parents', '-n', '1', commit], { encoding: 'utf8' }).stdout.trim().split(' ');

function repository() {
  const dir = mkdtempSync(join(tmpdir(), 'zee-merge-probe-'));
  const git = args => spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
  for (const [key, value] of [['user.email', 'probe@test'], ['user.name', 'probe'], ['commit.gpgsign', 'false']]) git(['config', key, value]);
  git(['init', '-q']);
  writeFileSync(join(dir, 'a'), 'a'); git(['add', 'a']); git(['commit', '-q', '-m', 'base']);
  return { dir, git, head: () => git(['rev-parse', 'HEAD']).stdout.trim() };
}

test('a merge commit has three rev-list fields and an ordinary commit two', () => {
  const r = repository();
  const base = r.head();
  r.git(['checkout', '-q', '-b', 'side']);
  writeFileSync(join(r.dir, 'b'), 'b'); r.git(['add', 'b']); r.git(['commit', '-q', '-m', 'side']);
  r.git(['checkout', '-q', 'master']); r.git(['checkout', '-q', '-b', 'other', base]);
  writeFileSync(join(r.dir, 'c'), 'c'); r.git(['add', 'c']); r.git(['commit', '-q', '-m', 'other']);
  assert.equal(parentsOf(r.head()).length, 2);
  r.git(['merge', '-q', '--no-edit', 'side']);
  assert.equal(parentsOf(r.head()).length, 3);
  // A fast-forward leaves the upstream commit as HEAD with a single parent.
  r.git(['checkout', '-q', 'master']); r.git(['merge', '-q', '--ff-only', 'side']);
  assert.equal(parentsOf(r.head()).length, 2);
});

test('the finish step treats only three fields as a merge commit', () => {
  assert.match(source, /head\.length !== 3/);
  assert.doesNotMatch(source, /head\.length !== 2|head\.length === 2/);
});
