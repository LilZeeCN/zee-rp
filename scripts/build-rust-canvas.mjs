#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = join(ROOT, 'studio-rs', 'Cargo.toml');
const TARGET = join(ROOT, 'studio-rs', 'target');
const WASM_SRC = join(TARGET, 'wasm32-unknown-unknown', 'release', 'zee_canvas_wasm.wasm');
const WASM_DST = join(ROOT, 'studio', 'web', 'wasm', 'zee_canvas_wasm.wasm');
const HEADLESS_BIN = join(TARGET, 'release', process.platform === 'win32' ? 'zee-canvas-headless.exe' : 'zee-canvas-headless');
const options = new Set(process.argv.slice(2));
for (const flag of options) if (!['--wasm-only', '--no-copy', '--offline'].includes(flag)) throw Error('Unknown option: ' + flag);

function build(crate, extra = []) {
  const args = ['+1.96.0', 'build', '--manifest-path', MANIFEST, '--target-dir', TARGET, '-p', crate, '--release', '--locked', ...extra];
  if (options.has('--offline')) args.push('--offline');
  // Remove machine paths from public debug/panic strings. Encoded flags preserve paths with spaces.
  const cargoHome = process.env.CARGO_HOME || join(homedir(), '.cargo');
  const remaps = [homedir(), cargoHome, ROOT].map((from, index) => '--remap-path-prefix=' + from + '=' + ['/build-user', '/cargo-home', '/zee-rp'][index]);
  const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: remaps.join(String.fromCharCode(31)) };
  delete env.RUSTFLAGS;
  const res = spawnSync('cargo', args, { cwd: ROOT, stdio: 'inherit', env });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

build('zee-canvas-wasm', ['--target', 'wasm32-unknown-unknown']);
if (!options.has('--wasm-only')) build('zee-canvas-headless');
const bytes = readFileSync(WASM_SRC);
for (const path of [ROOT, homedir(), process.env.CARGO_HOME || join(homedir(), '.cargo')]) {
  if (bytes.includes(Buffer.from(path)) || bytes.includes(Buffer.from(path.replaceAll('\\', '/')))) throw Error('WASM contains an unremapped local path');
}
const built = new WebAssembly.Module(bytes);
if (options.has('--no-copy')) {
  const committed = new WebAssembly.Module(readFileSync(WASM_DST));
  const signature = m => JSON.stringify(WebAssembly.Module.exports(m).map(e => e.name + ':' + e.kind).sort());
  if (signature(built) !== signature(committed)) throw Error('Committed WASM exports differ from locked source build');
} else {
  mkdirSync(dirname(WASM_DST), { recursive: true });
  copyFileSync(WASM_SRC, WASM_DST);
}
console.log('Built WASM: ' + WASM_SRC + ' (' + Math.round(statSync(WASM_SRC).size / 1024) + ' KB)');
if (existsSync(HEADLESS_BIN)) console.log('Built Headless: ' + HEADLESS_BIN);
