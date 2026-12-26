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

import { readFileSync } from 'node:fs';
import { releaseCandidate, walkReleaseTree } from '../scripts/pack-release.mjs';
test('packaging preserves the default Studio WASM and locked Rust build sources, never build output', () => {
  const paths = new Set(walkReleaseTree());
  for (const path of [
    'studio/web/wasm/zee_canvas_wasm.wasm', 'studio-rs/Cargo.toml', 'studio-rs/Cargo.lock',
    'studio-rs/crates/zee-canvas-core/src/lib.rs', 'studio-rs/crates/zee-canvas-core/tests/core_tests.rs',
    'studio-rs/crates/zee-canvas-wasm/src/lib.rs', 'studio-rs/crates/zee-canvas-headless/src/main.rs',
    'studio-rs/THIRD_PARTY_NOTICES.md', 'studio-rs/rust-toolchain-COPYRIGHT-library.html'
  ]) { assert(releaseCandidate(path), path); assert(paths.has(path), path); }
  const wasm = readFileSync(new URL('../studio/web/wasm/zee_canvas_wasm.wasm', import.meta.url));
  assert(WebAssembly.validate(wasm), 'bundled browser module must be valid WebAssembly');
  assert(!/\/Users\/[^/\x00]+\/\.cargo\/registry|\/home\/[^/\x00]+\/\.cargo\/registry|[A-Za-z]:[\\/]Users[\\/][^\\/\x00]+[\\/]\.cargo[\\/]/.test(wasm.toString('latin1')), 'no local cargo home in browser module');
  for (const path of ['studio-rs/target/release/private.rs','studio-rs/target/release/zee-canvas-headless',
    'studio-rs/crates/zee-canvas-core/secret.txt','studio/web/wasm/unrelated.wasm']) assert(!releaseCandidate(path), path);
});
