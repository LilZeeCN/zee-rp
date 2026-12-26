import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, constants } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertWritable } from './engine.mjs';
import { listCommands } from './registry.mjs';
import { listMcpTools, jobTools } from './mcp-tools.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TOP = ['README.md', 'README.en.md', 'README.zh-CN.md', 'CONTRIBUTING.md', 'CHANGELOG.md', 'LICENSE', 'SKILL.md', 'ATTRIBUTION.md', '.gitattributes', '.gitignore', '.npmignore', 'package.json', 'package-lock.json', 'requirements.txt'];
const DIRS = ['bin', 'scripts', 'studio', 'studio-rs', 'test', 'references', 'examples', 'docs', 'assets', 'tools', 'benchmarks', '.github'];
const EXTENSIONS = /\.(m?js|html|css|py|swift|md|json|rp1|svg|png|jpe?g|webp|gif|ya?ml|ttf|txt)$/;

// Copy the public source without pruning implementations, tests, or rewriting their contents.
const SKIPPED_DIRS = ['node_modules', '__pycache__', '.venv', '.git', 'outputs', '.proto-axvg-cache', 'target'];
const WORKER_SOURCES = new Set(['tools/native-assembly/Worker.cs', 'studio/text-shaping.cs', 'studio/web/wasm/zee_canvas_wasm.wasm']);
// Deliberately narrow: source/manifests, lock and license notices only; no Cargo target artifacts.
const RUST_RELEASE = /^studio-rs\/(?:Cargo\.toml|Cargo\.lock|README\.md|THIRD_PARTY_NOTICES\.md|rust-toolchain-COPYRIGHT-library\.html|rust-toolchain-licenses\/[A-Za-z0-9.-]+\.txt|crates\/zee-canvas-(?:core|headless|wasm)\/(?:Cargo\.toml|(?:src|tests)\/[A-Za-z0-9_/-]+\.rs))$/;
// Test fixtures that ship even when the public-test selection is explicit.
const PUBLIC_FIXTURES = ['rp-aggregate-cases.json', 'rp-aggregate-matrix.json', 'rp-aggregate-panel.json', 'rp-aggregate-startup.json',
  'rp-native-visual.json', 'rp1-master-adaptive.json', 'round3-runtime-rows.json', 'round3-master-slot.json'];

// Whether one path may appear in a release at all, regardless of how the tree is enumerated.
export function releaseCandidate(path) {
  const parts = path.split('/');
  if (parts.slice(0, -1).some(part => SKIPPED_DIRS.includes(part))) return false;
  if (TOP.includes(path)) return true;
  if (path.startsWith('studio-rs/')) return RUST_RELEASE.test(path);
  return DIRS.some(dir => path.startsWith(`${dir}/`))
    && (EXTENSIONS.test(basename(path)) || WORKER_SOURCES.has(path));
}

// Every file under the release directories, before the public-test selection is applied.
export function walkReleaseTree(root = ROOT) {
  const paths = TOP.filter(path => existsSync(join(root, path)));
  const walk = dir => {
    if (!existsSync(join(root, dir))) return;
    for (const item of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (SKIPPED_DIRS.includes(item.name)) continue;
      const path = `${dir}/${item.name}`;
      if (item.isDirectory()) walk(path);
      else if (item.isFile() && releaseCandidate(path)) paths.push(path);
    }
  };
  for (const dir of DIRS) walk(dir);
  return paths;
}

// Workspace-specific research harnesses are not public regression sources: under test/ only the
// declared public tests ship, plus a few top-level fixtures that other tests read.
export function selectReleasePaths(candidates, declaredTests = null) {
  const publicTests = Array.isArray(declaredTests) ? new Set(declaredTests.filter(path => path.startsWith('test/'))) : null;
  return candidates.filter(path => !path.startsWith('test/')
    || (dirname(path) === 'test/fixtures' && PUBLIC_FIXTURES.includes(basename(path)))
    || (publicTests ? publicTests.has(path) : dirname(path) !== 'test/fixtures')).sort();
}

export function releasePaths(root = ROOT, declaredTests = null) {
  const packagePath = join(root, 'package.json');
  const declared = declaredTests ?? (existsSync(packagePath) ? JSON.parse(readFileSync(packagePath, 'utf8')).files : null);
  return selectReleasePaths(walkReleaseTree(root), declared);
}

// The manifest is a pure function of the release tree; scripts/sync-derived.mjs writes the same bytes
// into the repository. `contents` substitutes in-memory bytes for files that are being regenerated.
export function releaseManifestOf(paths, bytesOf, version) {
  const files = {};
  for (const path of paths) files[path] = createHash('sha256').update(bytesOf(path)).digest('hex');
  return { version, commands: listCommands().length, mcpTools: listMcpTools({ profile: 'full' }).length + jobTools.length, files };
}

export function releaseManifest(root = ROOT, contents = {}) {
  return releaseManifestOf(releasePaths(root), path => contents[path] ?? readFileSync(join(root, path)),
    JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version);
}

export function packRelease(destination) {
  const output = resolve(destination);
  assertWritable(output);
  if (existsSync(output)) throw new Error('Release directory must be a new directory');
  const paths = releasePaths();
  mkdirSync(output);
  for (const path of paths) {
    const target = join(output, path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(ROOT, path), target, constants.COPYFILE_EXCL);
  }
  const manifest = releaseManifest();
  writeFileSync(join(output, 'release-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return { output, files: paths.length, commands: manifest.commands, mcpTools: manifest.mcpTools };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  if (process.argv.length !== 4 || process.argv[2] !== '-o') throw new Error('Usage: node scripts/pack-release.mjs -o <new-directory>');
  console.log(JSON.stringify(packRelease(process.argv[3]), null, 2));
}
