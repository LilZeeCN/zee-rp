#!/usr/bin/env node
// Verifies package.json "files" entries exist and relative markdown links in active docs resolve on disk.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, lstatSync } from 'node:fs';
import { dirname, join, posix, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const violations = [];

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
for (const entry of pkg.files || []) {
  if (!existsSync(join(ROOT, entry))) {
    violations.push(`package.json "files" entry missing on disk: ${entry}`);
  }
}

function listMarkdownFiles() {
  if (existsSync(join(ROOT, '.git'))) {
    const out = execFileSync('git', ['-C', ROOT, 'ls-files', '-z', '*.md'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    return out.split('\0').filter(Boolean);
  }
  const files = [];
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      if (name === '.git' || name === 'node_modules') continue;
      const abs = join(dir, name);
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(abs);
      else if (name.endsWith('.md')) files.push(abs.slice(ROOT.length + 1).split(sep).join('/'));
    }
  };
  walk(ROOT);
  return files.sort();
}

const BACKTICK_PATH_RE = /`((?:docs|references|scripts|studio|test|tools|examples|benchmarks|bin)\/[A-Za-z0-9._/-]+\.(?:md|mjs|py|json|rp1|html|swift))(?:#[^`]*)?`/g;

const mdFiles = listMarkdownFiles();
for (const rel of mdFiles) {
  const lines = readFileSync(join(ROOT, rel), 'utf8').split(/\r?\n/);
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    for (const match of lines[i].matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = match[1].replace(/^<|>$/g, '').split('#')[0];
      if (!target || /^[a-zA-Z]+:/.test(target) || target.startsWith('//')) continue;
      const dest = target.startsWith('/')
        ? target.slice(1)
        : posix.normalize(posix.join(posix.dirname(rel), target));
      if (!existsSync(join(ROOT, dest))) {
        violations.push(`${rel}:${i + 1} broken relative link -> ${match[1]} (resolved: ${dest})`);
      }
    }
    for (const match of lines[i].matchAll(BACKTICK_PATH_RE)) {
      const candidate = match[1];
      if (candidate.includes('*') || candidate.includes('<') || candidate.includes('..')) continue;
      if (!existsSync(join(ROOT, candidate))) {
        violations.push(`${rel}:${i + 1} broken backticked repo path -> ${candidate}`);
      }
    }
  }
}

if (violations.length) {
  console.error(`test:doc-integrity — ${violations.length} violation(s):`);
  for (const v of violations) console.error('  ' + v);
  process.exit(1);
}
console.log(`test:doc-integrity — OK (${(pkg.files || []).length} package files, ${mdFiles.length} markdown files verified)`);
