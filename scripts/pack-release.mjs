import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, constants } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertWritable } from './engine.mjs';
import { listCommands } from './registry.mjs';
import { listMcpTools, jobTools } from './mcp-tools.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TOP = ['README.md', 'README.en.md', 'README.zh-CN.md', 'CONTRIBUTING.md', 'CHANGELOG.md', 'LICENSE', 'SKILL.md', 'ATTRIBUTION.md', '.gitattributes', '.gitignore', '.npmignore', 'package.json', 'package-lock.json', 'requirements.txt'];
const DIRS = ['bin', 'scripts', 'studio', 'test', 'references', 'examples', 'docs', 'assets', 'tools', 'benchmarks', '.github'];
const EXTENSIONS = /\.(m?js|html|css|py|swift|md|json|rp1|svg|png|jpe?g|webp|gif|ya?ml|ttf|txt)$/;

// Copy the public source without pruning implementations, tests, or rewriting their contents.
export function releasePaths(root = ROOT, declaredTests = null) {
  const paths = TOP.filter(path => existsSync(join(root, path)));
  const packagePath = join(root, 'package.json');
  const declared = declaredTests ?? (existsSync(packagePath) ? JSON.parse(readFileSync(packagePath, 'utf8')).files : null);
  const publicTests = Array.isArray(declared) ? new Set(declared.filter(path => path.startsWith('test/'))) : null;
  const walk = dir => {
    if (!existsSync(join(root, dir))) return;
    for (const item of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (['node_modules', '__pycache__', '.venv', '.git', 'outputs', '.proto-axvg-cache'].includes(item.name)) continue;
      const path = `${dir}/${item.name}`;
      // Workspace-specific research harnesses are not public regression sources.
      if (item.isFile() && path.startsWith('test/') && publicTests && !publicTests.has(path)) continue;
      if (dir === 'test/fixtures' && item.isFile() && !publicTests?.has(path) && !['rp-aggregate-cases.json', 'rp-aggregate-matrix.json', 'rp-aggregate-panel.json', 'rp-aggregate-startup.json', 'rp-native-visual.json', 'rp1-master-adaptive.json', 'round3-runtime-rows.json', 'round3-master-slot.json'].includes(item.name)) continue;
      if (item.isDirectory()) walk(path);
      else if (item.isFile() && (EXTENSIONS.test(item.name) || path === 'tools/native-assembly/Worker.cs')) paths.push(path);
    }
  };
  for (const dir of DIRS) walk(dir);
  return paths.sort();
}

// The manifest is a pure function of the release tree; scripts/sync-derived.mjs writes the same bytes
// into the repository. `contents` substitutes in-memory bytes for files that are being regenerated.
export function releaseManifest(root = ROOT, contents = {}) {
  const files = {};
  for (const path of releasePaths(root)) {
    files[path] = createHash('sha256').update(contents[path] ?? readFileSync(join(root, path))).digest('hex');
  }
  return { version: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version,
    commands: listCommands().length, mcpTools: listMcpTools({ profile: 'full' }).length + jobTools.length, files };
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
