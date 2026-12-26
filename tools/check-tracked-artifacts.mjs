#!/usr/bin/env node
// Rejects tracked native binaries, Axure project/library files, unapproved fonts, and secret/cache files.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, lstatSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWED_FONTS = new Set(['test/fixtures/fonts/studio-test-sans.ttf']);
const BINARY_RE = /\.(?:rp|rplib|dll|exe|dylib|so|node|wasm)$/i;
// One intentional browser implementation, verified by the locked Rust build and release gates.
const ALLOWED_WASM = 'studio/web/wasm/zee_canvas_wasm.wasm';
const FONT_RE = /\.(?:ttf|otf|woff2?)$/i;
const SECRET_OR_CACHE_RE = /(?:^|\/)(?:\.env(?:\.[^/]+)?|__pycache__\/|node_modules\/|\.DS_Store)$|\.(?:pem|key|p12|sqlite|db)$/i;
const TEMP_BUILD_RE = /(?:^|\/)\.tmp-[^/]+(?:\/|$)|(?:^|\/)(?:compile-plan|audit-report|language-ir)\.json$|\.axvg\.json$/i;
const ALLOWED_AXVG_PREFIXES = ['assets/', 'examples/', 'test/fixtures/'];

function listRepoFiles() {
  if (existsSync(join(ROOT, '.git'))) {
    const out = execFileSync('git', ['-C', ROOT, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    return out.split('\0').filter(Boolean);
  }
  const files = [];
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      if (name === '.git' || name === 'node_modules' || name === 'outputs' || name === 'specs') continue;
      const abs = join(dir, name);
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(abs);
      else files.push(abs.slice(ROOT.length + 1).split(sep).join('/'));
    }
  };
  walk(ROOT);
  return files.sort();
}

const files = listRepoFiles();
const violations = [];
for (const rel of files) {
  if (rel.includes('.app/')) violations.push(`Forbidden app bundle artifact: ${rel}`);
  else if (rel.startsWith('studio-rs/target/')) violations.push(`Forbidden Cargo build artifact: ${rel}`);
  else if (BINARY_RE.test(rel) && rel !== ALLOWED_WASM) violations.push(`Forbidden native/Axure binary artifact: ${rel}`);
  else if (FONT_RE.test(rel) && !ALLOWED_FONTS.has(rel)) violations.push(`Unapproved font file: ${rel}`);
  else if (SECRET_OR_CACHE_RE.test(rel)) violations.push(`Forbidden secret/cache file: ${rel}`);
  else if (TEMP_BUILD_RE.test(rel) && !ALLOWED_AXVG_PREFIXES.some(p => rel.startsWith(p))) {
    violations.push(`Forbidden temporary compile/build artifact: ${rel}`);
  }
}

if (violations.length) {
  console.error(`test:artifacts — ${violations.length} violation(s):`);
  for (const v of violations) console.error('  ' + v);
  process.exit(1);
}
console.log(`test:artifacts — OK (${files.length} tracked files checked)`);
