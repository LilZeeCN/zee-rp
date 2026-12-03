import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const npmCli = process.env.npm_execpath;
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', GIT_OPTIONAL_LOCKS: '0' };
function run(bin, args, cwd) {
  const r = spawnSync(bin, args, { cwd, env, encoding: 'utf8', timeout: 240_000, maxBuffer: 8 * 1024 * 1024 });
  if (r.error || r.status !== 0) {
    throw new Error([args.slice(-4).join(' '), r.error?.message, r.stdout, r.stderr].filter(Boolean).join('\n'));
  }
  return r.stdout.trim();
}
const git = (args) => run('git', args, root);
const npm = (cwd, args) => run(process.execPath, [npmCli, ...args], cwd);

function candidate(output) {
  if (!npmCli) throw new Error('Use npm run release:candidate -- --out <new-directory>');
  if (existsSync(output)) throw new Error('Candidate destination must not already exist.');
  const revision = git(['rev-parse', '--verify', 'HEAD^{commit}']);
  if (git(['status', '--porcelain=v1', '--untracked-files=normal'])) {
    throw new Error('Release requires a clean checkout. Commit the intended source on a release branch; do not stash or copy installed files into it.');
  }
  const work = mkdtempSync(join(tmpdir(), 'zee-release-source-'));
  let delivery;
  try {
    const source = join(work, 'source.tar');
    // Only the selected commit can enter the artifact, including when ignored files exist.
    git(['archive', '--format=tar', '--output=' + source, revision]);
    run('tar', ['-xf', source], work);
    const gates = [];
    for (const gate of ['test:source-contract', 'test:native-idiomatic']) {
      process.stderr.write('Checking ' + gate + ' in the release snapshot\n');
      npm(work, ['run', gate]);
      gates.push(gate);
    }
    delivery = mkdtempSync(join(dirname(output), '.zee-candidate-'));
    const packed = JSON.parse(npm(work, ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', delivery]));
    const entry = packed[0];
    if (packed.length !== 1 || !entry?.filename || basename(entry.filename) !== entry.filename) {
      throw new Error('Expected exactly one npm artifact.');
    }
    const forbidden = entry.files.filter(({ path }) =>
      /(^|\/)(?:\.git|\.env(?:\.[^/]+)?|node_modules|capability-probes|outputs|__pycache__)(\/|$)|\.(?:rp|rplib)$/i.test(path));
    if (forbidden.length) throw new Error('Research or local material in package: ' + forbidden.map(x => x.path).join(', '));
    const artifact = join(delivery, entry.filename);
    const consumer = join(work, 'consumer');
    process.stderr.write('Installing the exact archive into an isolated consumer\n');
    npm(work, ['install', '--prefix', consumer, '--ignore-scripts', '--no-audit',
      '--no-fund', '--prefer-offline', '--package-lock=false', artifact]);
    process.stderr.write('Checking CLI and MCP from the installed artifact\n');
    npm(join(consumer, 'node_modules', 'zee-rp'), ['run', 'test:bin']);
    gates.push('packed:test:bin');
    const receipt = {
      sourceCommit: revision,
      version: entry.version,
      artifact: entry.filename,
      sha256: createHash('sha256').update(readFileSync(artifact)).digest('hex'),
      npmIntegrity: entry.integrity,
      passed: gates,
      notCertified: ['Axure editor save/reopen', 'RP11 creation', 'other platforms', 'external publication'],
    };
    writeFileSync(join(delivery, 'release-receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
    if (existsSync(output)) throw new Error('Candidate destination appeared during verification.');
    renameSync(delivery, output);
    delivery = undefined;
    console.log(JSON.stringify({ ...receipt, directory: output }, null, 2));
  } finally {
    rmSync(work, { force: true, recursive: true });
    if (delivery) rmSync(delivery, { force: true, recursive: true });
  }
}

try {
  if (process.argv.length !== 4 || process.argv[2] !== '--out') {
    throw new Error('Usage: npm run release:candidate -- --out <new-directory>');
  }
  candidate(resolve(process.argv[3]));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
