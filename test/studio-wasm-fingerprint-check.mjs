import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';

test('implementation fingerprints actual WASM and reproducible Rust sources, never Cargo build outputs', async t => {
  const root = mkdtempSync(join(tmpdir(), 'zee-wasm-fingerprint-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const write = (relative, bytes) => {
    const file = join(root, relative);
    mkdirSync(join(file, '..'), {recursive:true});
    writeFileSync(file, bytes);
  };
  write('studio/web/wasm/zee_canvas_wasm.wasm', Buffer.from([0,97,115,109,1,0,0,0]));
  write('studio/web/wasm/unrelated.wasm', 'not the implementation');
  write('studio-rs/Cargo.lock', 'lock');
  write('studio-rs/crates/core/src/lib.rs', 'pub fn draw() {}');
  write('studio-rs/target/debug/generated.rs', 'generated');
  copyFileSync(new URL('../studio/source-fingerprint.mjs', import.meta.url), join(root, 'studio/source-fingerprint.mjs'));
  const {listImplementationFiles, studioSourceFingerprint} = await import(pathToFileURL(join(root,'studio/source-fingerprint.mjs')));
  assert(listImplementationFiles('studio').includes('studio/web/wasm/zee_canvas_wasm.wasm'));
  assert(!listImplementationFiles('studio').includes('studio/web/wasm/unrelated.wasm'));
  assert.deepEqual(listImplementationFiles('studio-rs').sort(), ['studio-rs/Cargo.lock','studio-rs/crates/core/src/lib.rs']);
  const initial = studioSourceFingerprint();
  write('studio-rs/target/debug/generated.rs', 'changed build output');
  assert.equal(studioSourceFingerprint(), initial);
  write('studio/web/wasm/zee_canvas_wasm.wasm', Buffer.from([0,97,115,109,1,0,0,1]));
  const binaryChanged = studioSourceFingerprint();
  assert.notEqual(binaryChanged, initial);
  write('studio-rs/crates/core/src/lib.rs', 'pub fn paint() {}');
  assert.notEqual(studioSourceFingerprint(), binaryChanged);
});
