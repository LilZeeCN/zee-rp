#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNotProtected, assertWritable } from '../../scripts/engine.mjs';
import { parsePayload } from '../../scripts/parse-payload.mjs';
import { readRp } from '../../scripts/rp-read.mjs';
import { readRecords } from '../../scripts/rp-records.mjs';
import { detectFileVersion, versionSpec } from '../../scripts/version.mjs';

const profiles = {
  9: {
    build: '9.0.0.3754', mvid: '2d412208-b31e-413e-9b68-fb5ea6830f64',
    sha256: '0f40edf1b8f5e4db8f999abd76e186157a457056b14a161cf53f514b2646abe1',
    workerArch: 'X64',
  },
  11: {
    build: '11.0.0.4137', mvid: '2743c1df-a331-4cd0-9018-a9ef9e36c143',
    sha256: 'e50b2ce406eee5e5666ae02c74694ec1be99310ae4a4e19de9d4aba1c37ed8a8',
    workerArch: 'Arm64',
  },
};
// Windows support is intentionally build-qualified. The values below were measured from the
// Windows 11 x64 installation whose native files and managed metadata were independently collected.
const windowsProfiles = {
  9: {
    build: '9.0.0.3665',
    mvid: 'fcc67c86-ffeb-409e-9387-ed69cce22069',
    sha256: '46cbb31094168e1b2e822f70e04ca7b51581de4a5bd8f5d71e9d7f368379ab1f',
    launcherSha256: '597bc4dc9aa4309f4728568d9818b4d27efa4de78adbbd87d17448ffc96c3d10',
    workerArch: 'X86',
  },
};
const code = (name, message) => Object.assign(new Error(message), { code: name });
const dotnet = process.env.ZEE_DOTNET || (process.platform === 'darwin' && [
  ...(process.env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => join(dir, 'dotnet')),
  '/opt/homebrew/bin/dotnet', '/usr/local/share/dotnet/dotnet', join(homedir(), '.dotnet/dotnet'),
].find(existsSync)) || 'dotnet';
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');

export function locateInstallation(version, app = versionSpec(version).appPath, platform = process.platform) {
  const root = resolve(app);
  if (platform === 'darwin') {
    const resources = join(root, 'Contents', 'Resources');
    const managed = version === 9 ? resources : join(root, 'Contents', 'MacOS');
    return {
      root, resources, managed, platform,
      entry: join(managed, version === 9 ? 'Client.Mac.exe' : 'Client.Mac.dll'),
      mono: version === 9 ? join(resources, 'mono-6.8.0.105-s1') : null,
    };
  }
  if (platform === 'win32') {
    const folder = extname(root).toLowerCase() === '.exe' ? dirname(root) : root;
    const candidates = [
      extname(root).toLowerCase() === '.exe' ? root : join(folder, `AxureRP${version}.exe`),
      join(folder, `Axure RP ${version}.exe`),
    ];
    return {
      root: folder, managed: folder, platform, resources: folder,
      entry: candidates.find(existsSync) ?? candidates[0],
      managedEntry: join(folder, 'Client.dll'), fonts: join(folder, 'Fonts'),
    };
  }
  throw code('E_ASSEMBLY_PLATFORM', `Unsupported host: ${platform}`);
}

function identify(version, installation) {
  if (!existsSync(installation.entry)) {
    throw code('E_ASSEMBLY_INSTALL', `Axure RP${version} assembly or executable missing: ${installation.entry}`);
  }
  if (installation.platform === 'win32') {
    if (!existsSync(installation.managedEntry)) {
      throw code('E_ASSEMBLY_INSTALL', `Axure RP${version} managed entry missing: ${installation.managedEntry}`);
    }
    return {
      ...installation, version,
      sha256: sha256(installation.managedEntry),
      launcherSha256: sha256(installation.entry),
    };
  }
  return { ...installation, version, sha256: sha256(installation.entry) };
}

function requireProfile(installation) {
  const profile = profiles[installation.version];
  if (installation.platform === 'win32') {
    const verified = windowsProfiles[installation.version];
    if (!verified) {
      throw code('E_ASSEMBLY_PROFILE', `Windows installation discovered. No verified invocation profile exists for RP${installation.version}.`);
    }
    if (process.arch !== 'x64') {
      throw code('E_ASSEMBLY_ARCH', 'The Windows RP9 bridge profile was verified on an x64 host.');
    }
    if (verified.sha256 !== installation.sha256 || verified.launcherSha256 !== installation.launcherSha256) {
      throw code('E_ASSEMBLY_PROFILE', [
        `Unknown Windows RP${installation.version} build. Verified build is ${verified.build}.`,
        `Client.dll SHA-256: ${installation.sha256}`,
        `AxureRP9.exe SHA-256: ${installation.launcherSha256}`,
      ].join('\n'));
    }
    return verified;
  }
  if (profile.sha256 !== installation.sha256) {
    throw code('E_ASSEMBLY_PROFILE', `Unknown RP${installation.version} binary SHA-256: ${installation.sha256}`);
  }
  if (process.arch !== 'arm64') {
    throw code('E_ASSEMBLY_ARCH', 'This macOS bridge profile was validated on Apple Silicon.');
  }
  return profile;
}

// Shared by doctor and runtime_info so both report the same verified-host readiness.
export function nativeHostReadiness(version = 9) {
  let installation;
  try {
    installation = identify(version, locateInstallation(version));
  } catch (error) {
    return { ready: false, installed: false, code: error.code ?? 'E_ASSEMBLY_INSTALL', reason: error.message };
  }
  try {
    const profile = requireProfile(installation);
    return {
      ready: true, installed: true, platform: installation.platform, build: profile.build,
      workerArch: profile.workerArch, managedEntry: installation.managedEntry ?? installation.entry,
      root: installation.root, clr: installation.platform === 'win32' ? '.NETFramework,Version=v4.5.2' : null,
      reason: null,
    };
  } catch (error) {
    return {
      ready: false, installed: true, platform: installation.platform,
      code: error.code ?? 'E_ASSEMBLY_PROFILE', reason: error.message, root: installation.root,
    };
  }
}

function inventory(installation) {
  const base = realpathSync(installation.root);
  const visit = (dir, prefix = '') => readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, 'en')).flatMap(entry => {
    const path = join(prefix, entry.name);
    const ext = extname(entry.name).toLowerCase();
    if (entry.isDirectory() && !/\.(?:app|framework)$/.test(entry.name)) {
      return visit(join(dir, entry.name), path);
    }
    if (entry.isSymbolicLink() || /\.(?:app|framework)$/.test(entry.name) ||
        /\.(?:dll|exe|dylib|a|so|rppkg|config|plist|nib|deps\.json)$/.test(ext) ||
        entry.name.endsWith('.deps.json') || /^(?:MacOS|bin)$/.test(basename(dir))) {
      return [{ path, kind: entry.isSymbolicLink() ? 'symlink' : entry.isDirectory() ? 'bundle' : ext || 'executable' }];
    }
    return [];
  });
  return { installation, files: visit(base) };
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 120_000, killSignal: 'SIGKILL', ...options,
  });
  if (result.error || result.status !== 0) {
    throw code('E_ASSEMBLY_PROCESS', [
      `${basename(command)} failed (${result.error?.code ?? result.signal ?? result.status})`,
      result.stderr?.trim(), result.stdout?.trim(),
    ].filter(Boolean).join('\n'));
  }
  return result.stdout;
}

const WINDOWS_MANAGED_REFERENCES = [
  'Core', 'Platform', 'Platform.Win32', 'Model', 'AxDoc', 'Generators', 'Component',
  'Client', 'Client.Win32', 'System.ValueTuple', 'StringFunctionsParser', 'StringFunctions',
];
const WINDOWS_FRAMEWORK_REFERENCES = ['System.dll', 'System.Core.dll', 'System.Windows.Forms.dll', 'System.Web.Extensions.dll', 'System.Drawing.dll'];

function buildWindowsWorker(installation, temp, env, cwd) {
  const windowsDirectory = process.env.windir || process.env.SystemRoot || 'C:\\Windows';
  const csc = join(windowsDirectory, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe');
  if (!existsSync(csc)) {
    throw code('E_ASSEMBLY_RUNTIME', `The Windows bridge needs the .NET Framework x86 compiler: ${csc}`);
  }
  const workerPath = fileURLToPath(new URL('Worker.Win.cs', import.meta.url));
  const workerSource = readFileSync(workerPath, 'utf8');
  const managedReferences = WINDOWS_MANAGED_REFERENCES.map(name => join(installation.managed, `${name}.dll`));
  for (const reference of managedReferences) {
    if (!existsSync(reference)) throw code('E_ASSEMBLY_INSTALL', `Axure RP9 dependency missing: ${reference}`);
  }
  const references = [...WINDOWS_FRAMEWORK_REFERENCES, ...managedReferences];
  const cacheRoot = join(tmpdir(), 'zee-rp-assembly-cache');
  const cacheKey = createHash('sha256')
    .update(`${workerSource}|win32-x86|${installation.version}|${installation.sha256}|${installation.launcherSha256}|${csc}`)
    .digest('hex').slice(0, 24);
  const cacheDir = join(cacheRoot, cacheKey);
  const cachedExe = join(cacheDir, 'Worker.exe');
  if (existsSync(cachedExe)) return cachedExe;
  mkdirSync(cacheRoot, { recursive: true });
  const stageDir = mkdtempSync(join(cacheRoot, `.stage-${cacheKey}-`));
  try {
    const stagedExe = join(stageDir, 'Worker.exe');
    run(csc, ['/nologo', '/codepage:65001', '/platform:x86', `/out:${stagedExe}`,
      ...references.map(path => `/r:${path}`), workerPath], { env, cwd });
    try {
      renameSync(stageDir, cacheDir);
      return cachedExe;
    } catch {
      if (existsSync(cachedExe)) {
        rmSync(stageDir, { force: true, recursive: true });
        return cachedExe;
      }
      copyFileSync(stagedExe, join(temp, 'Worker.exe'));
      rmSync(stageDir, { force: true, recursive: true });
      return join(temp, 'Worker.exe');
    }
  } catch (err) {
    rmSync(stageDir, { force: true, recursive: true });
    throw err;
  }
}

function buildWorker(installation, temp, env, cwd) {
  if (installation.platform === 'win32') return buildWindowsWorker(installation, temp, env, cwd);
  const sdk = run(dotnet, ['--list-sdks'], { env, cwd }).trim().split(/\r?\n/)
    .map(line => /^(\d+(?:\.\d+){2}[^ ]*) \[(.+)\]$/.exec(line)).filter(Boolean).at(-1);
  if (!sdk) throw code('E_ASSEMBLY_RUNTIME', 'The bridge requires a local .NET SDK to compile its worker.');
  const csc = join(sdk[2], sdk[1], 'Roslyn', 'bincore', 'csc.dll');
  const workerCsPath = fileURLToPath(new URL('Worker.cs', import.meta.url));
  const workerSource = readFileSync(workerCsPath, 'utf8');
  let runtimeVer = null;
  let references;
  if (installation.mono) {
    const monoLib = join(installation.mono, 'lib', 'mono');
    const gac = name => join(monoLib, 'gac', name, '4.0.0.0__b77a5c561934e089', `${name}.dll`);
    references = [join(monoLib, '4.5', 'mscorlib.dll'), gac('System'), gac('System.Core')];
  } else {
    // Use only the target's framework contract as references. The worker does not reference Axure.
    references = ['System.Private.CoreLib', 'System.Runtime', 'System.Console', 'System.Linq',
      'System.Collections', 'System.Runtime.InteropServices', 'System.IO.FileSystem', 'System.Runtime.Extensions']
      .map(name => join(installation.managed, `${name}.dll`));
    runtimeVer = run(dotnet, ['--list-runtimes'], { env, cwd })
      .trim().split(/\r?\n/).map(line => /^Microsoft\.AspNetCore\.App (\d+\.\d+\.\d+) /.exec(line))
      .filter(match => match && Number(match[1].split('.')[0]) >= 8).at(-1)?.[1];
    if (!runtimeVer) {
      throw code('E_ASSEMBLY_RUNTIME', 'RP11 needs an arm64 Microsoft.AspNetCore.App runtime, version 8 or newer.');
    }
  }
  const cacheRoot = join(tmpdir(), 'zee-rp-assembly-cache');
  const cacheKey = createHash('sha256')
    .update(`${workerSource}|${installation.version}|${installation.sha256}|${sdk[1]}|${runtimeVer ?? 'mono'}`)
    .digest('hex').slice(0, 24);
  const cacheDir = join(cacheRoot, cacheKey);
  const cachedExe = join(cacheDir, 'Worker.exe');
  const cachedCfg = join(cacheDir, 'Worker.runtimeconfig.json');
  if (existsSync(cachedExe) && (installation.mono || existsSync(cachedCfg))) {
    return cachedExe;
  }
  mkdirSync(cacheRoot, { recursive: true });
  const stageDir = mkdtempSync(join(cacheRoot, `.stage-${cacheKey}-`));
  try {
    const stagedExe = join(stageDir, 'Worker.exe');
    if (!installation.mono) {
      writeFileSync(join(stageDir, 'Worker.runtimeconfig.json'), JSON.stringify({ runtimeOptions: {
        tfm: `net${runtimeVer.split('.').slice(0, 2).join('.')}`,
        framework: { name: 'Microsoft.AspNetCore.App', version: runtimeVer },
      } }));
    }
    run(dotnet, [csc, '-nologo', '-noconfig', '-nostdlib',
      ...references.map(path => `-r:${path}`), `-out:${stagedExe}`, workerCsPath,
    ], { env, cwd });
    try {
      renameSync(stageDir, cacheDir);
      return cachedExe;
    } catch {
      if (existsSync(cachedExe) && (installation.mono || existsSync(cachedCfg))) {
        rmSync(stageDir, { recursive: true, force: true });
        return cachedExe;
      }
      copyFileSync(stagedExe, join(temp, 'Worker.exe'));
      if (!installation.mono) {
        copyFileSync(join(stageDir, 'Worker.runtimeconfig.json'), join(temp, 'Worker.runtimeconfig.json'));
      }
      rmSync(stageDir, { recursive: true, force: true });
      return join(temp, 'Worker.exe');
    }
  } catch (err) {
    rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }
}

function workerEnvAndRuntime(installation, temp) {
  const home = join(temp, 'home');
  const scratch = join(temp, 'scratch');
  mkdirSync(home, { recursive: true });
  mkdirSync(scratch, { recursive: true });
  if (installation.platform === 'win32') {
    const work = join(temp, 'work');
    mkdirSync(work, { recursive: true });
    if (!existsSync(installation.fonts)) {
      throw code('E_ASSEMBLY_INSTALL', `Axure Fonts directory missing: ${installation.fonts}`);
    }
    // The Windows RP9 runtime resolves theme fonts relative to its working directory.
    symlinkSync(installation.fonts, join(work, 'Fonts'), 'junction');
    const env = {
      ...process.env,
      PATH: [installation.managed, process.env.PATH].filter(Boolean).join(delimiter),
    };
    return { home: work, scratch, runtime: null, env };
  }
  const mono = installation.mono;
  const runtime = mono ? join(mono, 'bin', 'mono-sgen') : dotnet;
  const env = {
    ...process.env,
    HOME: home, CFFIXED_USER_HOME: home, XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'), TMPDIR: scratch, DOTNET_CLI_HOME: home,
    DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DYLD_LIBRARY_PATH: [installation.managed, mono && join(mono, 'lib')].filter(Boolean).join(delimiter),
    ...(mono ? { MONO_PATH: installation.managed, MONO_CFG_DIR: join(mono, 'etc') } : {}),
  };
  return { home, scratch, runtime, env };
}

function parseAssemblyRows(stdout, profile) {
  const rows = stdout.split(/\r?\n/).filter(line => line.startsWith('zee-assembly:')).map(line => {
    const [kind, ...values] = line.slice('zee-assembly:'.length).split('\t');
    return { kind, values: values.map(value => Buffer.from(value, 'base64').toString('utf8')) };
  });
  const [build, mvid, architecture, clr] = rows.find(row => row.kind === 'identity')?.values ?? [];
  if (build !== profile.build || mvid !== profile.mvid || architecture !== profile.workerArch) {
    throw code('E_ASSEMBLY_IDENTITY', 'The native worker did not confirm the selected build and process architecture.');
  }
  return { identity: { build, mvid, architecture, clr, sha256: profile.sha256 }, rows: rows.slice(1) };
}

function worker(installation, profile, temp, command, args) {
  const { home, scratch, runtime, env } = workerEnvAndRuntime(installation, temp);
  let executable = buildWorker(installation, temp, env, home);
  const entry = installation.platform === 'win32' ? installation.managedEntry : installation.entry;
  if (installation.platform === 'win32') {
    // The Windows Axure runtime finds Fonts relative to the executable's AppDomain base directory,
    // not merely the process cwd. Run a private copy beside the temporary Fonts junction.
    const stagedExe = join(home, 'Worker.exe');
    copyFileSync(executable, stagedExe);
    executable = stagedExe;
  }
  const invocation = [executable, entry, profile.mvid, command, installation.resources, scratch, ...args];
  // Windows runs the managed Framework executable directly. macOS RP9 runs IL under bundled Mono;
  // macOS RP11 runs the managed executable under the arm64 dotnet host.
  const stdout = runtime
    ? run(runtime, [executable, ...invocation.slice(1)], { env, cwd: home })
    : run(executable, invocation.slice(1), { env, cwd: home });
  return parseAssemblyRows(stdout, profile);
}

const DAEMON_IDLE_MS = Number(process.env.ZEE_ASSEMBLY_DAEMON_IDLE_MS || 90_000);
const daemons = new Map();
let exitHookRegistered = false;

function stopDaemonEntry(key, entry) {
  if (!entry) return Promise.resolve();
  daemons.delete(key);
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  const { child, temp } = entry;
  return new Promise(resolveStop => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      try { rmSync(temp, { force: true, recursive: true }); } catch {}
      resolveStop();
    };
    if (!child || child.exitCode !== null || child.killed) {
      finish();
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      finish();
    }, 1500);
    child.once('exit', () => { clearTimeout(timer); finish(); });
    try {
      child.stdin.write('quit\n');
      child.stdin.end();
    } catch {
      try { child.kill('SIGTERM'); } catch {}
    }
  });
}

export async function closeAssemblyDaemons() {
  const entries = [...daemons.entries()];
  await Promise.all(entries.map(([k, entry]) => stopDaemonEntry(k, entry)));
}

function setDaemonRef(child, active) {
  if (!child) return;
  const method = active ? 'ref' : 'unref';
  try { child[method]?.(); } catch {}
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    if (!stream) continue;
    try {
      if (typeof stream[method] === 'function') stream[method]();
      else stream._handle?.[method]?.();
    } catch {}
  }
}

async function getDaemon(installation, profile) {
  if (!exitHookRegistered) {
    exitHookRegistered = true;
    process.once('exit', () => {
      for (const [, entry] of daemons) {
        try { if (entry.child.exitCode === null) entry.child.kill('SIGTERM'); } catch {}
        try { rmSync(entry.temp, { force: true, recursive: true }); } catch {}
      }
      daemons.clear();
    });
  }
  const key = `${installation.version}:${installation.entry}:${profile.sha256}`;
  const existing = daemons.get(key);
  if (existing && !existing.closed && existing.child.exitCode === null) {
    await existing.ready;
    return existing;
  }
  const temp = mkdtempSync(join(tmpdir(), 'zee-rp-daemon-'));
  const { home, scratch, runtime, env } = workerEnvAndRuntime(installation, temp);
  const executable = buildWorker(installation, temp, env, home);
  const child = spawn(runtime, [
    executable, installation.entry, profile.mvid, 'daemon', installation.resources, scratch,
  ], { env, cwd: home, stdio: ['pipe', 'pipe', 'pipe'] });
  setDaemonRef(child, true);

  let buffer = '';
  let stderr = '';
  let waiter = null;
  let collected = [];
  let identity = null;
  const entry = {
    key, temp, child, closed: false, idleTimer: null,
    queue: Promise.resolve(),
    refreshIdle() {
      if (entry.idleTimer) clearTimeout(entry.idleTimer);
      entry.idleTimer = setTimeout(() => { void stopDaemonEntry(key, entry); }, DAEMON_IDLE_MS);
      entry.idleTimer.unref?.();
    },
    call(op, args) {
      const request = entry.queue.then(() => new Promise((resolveCall, rejectCall) => {
        if (entry.closed || child.exitCode !== null) {
          rejectCall(code('E_ASSEMBLY_PROCESS', 'Assembly daemon exited unexpectedly.'));
          return;
        }
        entry.refreshIdle();
        setDaemonRef(child, true);
        collected = [];
        const timer = setTimeout(() => {
          waiter = null;
          setDaemonRef(child, false);
          void stopDaemonEntry(key, entry);
          rejectCall(code('E_ASSEMBLY_PROCESS', `Assembly daemon timeout in ${op}`));
        }, 120_000);
        timer.unref?.();
        waiter = {
          onRow(row) {
            if (row.kind === 'done') {
              clearTimeout(timer);
              waiter = null;
              setDaemonRef(child, false);
              if (row.values[0] !== 'ok') {
                rejectCall(code('E_ASSEMBLY_PROCESS', row.values[1] || `Daemon ${op} failed`));
              } else {
                resolveCall({ identity, rows: collected });
              }
            } else {
              collected.push(row);
            }
          },
          onError(err) {
            clearTimeout(timer);
            waiter = null;
            setDaemonRef(child, false);
            rejectCall(err);
          },
        };
        const line = [op, ...args.map(a => Buffer.from(String(a), 'utf8').toString('base64'))].join('\t') + '\n';
        child.stdin.write(line);
      }));
      // Report this request's error to its caller without rejecting the next request.
      entry.queue = request.catch(() => {});
      return request;
    },
  };

  entry.ready = new Promise((resolveReady, rejectReady) => {
    const bootTimer = setTimeout(() => {
      setDaemonRef(child, false);
      void stopDaemonEntry(key, entry);
      rejectReady(code('E_ASSEMBLY_PROCESS', `Assembly daemon boot timed out: ${stderr.trim()}`));
    }, 120_000);
    bootTimer.unref?.();
    let bootIdentity = null;
    waiter = {
      onRow(row) {
        if (row.kind === 'identity') {
          const [build, mvid, architecture, clr] = row.values;
          if (build !== profile.build || mvid !== profile.mvid || architecture !== profile.workerArch) {
            clearTimeout(bootTimer);
            waiter = null;
            setDaemonRef(child, false);
            rejectReady(code('E_ASSEMBLY_IDENTITY', 'The native worker did not confirm the selected build and process architecture.'));
            return;
          }
          bootIdentity = { build, mvid, architecture, clr, sha256: profile.sha256 };
        } else if (row.kind === 'ready') {
          clearTimeout(bootTimer);
          waiter = null;
          if (!bootIdentity) {
            setDaemonRef(child, false);
            rejectReady(code('E_ASSEMBLY_IDENTITY', 'Missing daemon identity banner.'));
            return;
          }
          identity = bootIdentity;
          entry.refreshIdle();
          setDaemonRef(child, false);
          resolveReady(entry);
        }
      },
      onError(err) {
        clearTimeout(bootTimer);
        waiter = null;
        setDaemonRef(child, false);
        rejectReady(err);
      },
    };
  });

  child.stderr.on('data', chunk => { stderr += String(chunk); });
  child.stdout.on('data', chunk => {
    buffer += String(chunk);
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, '');
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith('zee-assembly:')) continue;
      const [kind, ...rawVals] = line.slice('zee-assembly:'.length).split('\t');
      const row = { kind, values: rawVals.map(v => Buffer.from(v, 'base64').toString('utf8')) };
      waiter?.onRow(row);
    }
  });
  child.on('exit', (exitCode, signal) => {
    entry.closed = true;
    setDaemonRef(child, false);
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    if (daemons.get(key) === entry) daemons.delete(key);
    try { rmSync(temp, { force: true, recursive: true }); } catch {}
    waiter?.onError(code('E_ASSEMBLY_PROCESS', `Assembly daemon exited (${signal ?? exitCode}): ${stderr.trim()}`));
  });
  child.on('error', err => {
    entry.closed = true;
    waiter?.onError(code('E_ASSEMBLY_PROCESS', err.message));
  });

  daemons.set(key, entry);
  try {
    await entry.ready;
    return entry;
  } catch (err) {
    await stopDaemonEntry(key, entry);
    throw err;
  }
}

export async function runAssemblyBridgeAsync({ version, app, command, args = [], webFonts = [] }) {
  // Windows has a one-shot verified RP9 path. Keep the interactive daemon exclusively for macOS.
  if (process.platform === 'win32') return runAssemblyBridge({ version, app, command, args, webFonts });
  if (!['export', 'inspect', 'create'].includes(command)) {
    return runAssemblyBridge({ version, app, command, args, webFonts });
  }
  const arity = operations[command];
  if (!Object.hasOwn(operations, command) || ![arity].flat().includes(args.length)) {
    throw code('E_ASSEMBLY_ARGUMENT', `Unsupported operation or arguments: ${command}`);
  }
  const installation = identify(version, locateInstallation(version, app));
  const profile = requireProfile(installation);
  const runOp = async (opName, opArgs) => {
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const d = await getDaemon(installation, profile);
        return await d.call(opName, opArgs);
      } catch (err) {
        lastErr = err;
        if (attempt === 0 && err.code === 'E_ASSEMBLY_PROCESS') continue;
        throw err;
      }
    }
    throw lastErr;
  };
  const temp = mkdtempSync(join(tmpdir(), 'zee-rp-assembly-stage-'));
  try {
    if (command === 'create') {
      const [output, length] = args;
      const target = targetPath(output, installation);
      if (extname(target).toLowerCase() !== '.rp') throw code('E_ASSEMBLY_OUTPUT', 'Use an .rp output filename.');
      const staged = join(temp, 'created.rp');
      const result = await runOp('create', length === undefined ? [staged] : [staged, maxLength(length)]);
      const counts = checkRp(staged, version);
      copyFileSync(staged, target, constants.COPYFILE_EXCL);
      return { ...result, output: target, counts };
    }
    assertNotProtected(args[0]);
    const input = realpathSync(args[0]);
    const inputVersion = detectFileVersion(readFileSync(input));
    if (inputVersion !== version) {
      throw code('E_ASSEMBLY_INPUT_VERSION', `Use RP${inputVersion} for this input, selected RP${version}.`);
    }
    if (command === 'inspect') {
      return await runOp('inspect', [input]);
    }
    const target = targetPath(args[1], installation);
    const staged = join(temp, 'html');
    const result = await runOp('export', [input, staged, ...webFonts.map(font => font.css)]);
    copyWebFonts(staged, webFonts);
    for (const file of ['start.html', 'data/document.js']) {
      if (!lstatSync(join(staged, file)).isFile()) {
        throw code('E_ASSEMBLY_EXPORT', `Missing Axure HTML output: ${file}`);
      }
    }
    publishDirectory(staged, target);
    return { ...result, output: target, entry: join(target, 'start.html'), generatorSettings: webFonts.length ? 'web-fonts' : 'fresh-defaults' };
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
}

function targetPath(path, installation) {
  assertWritable(path);
  const absolute = resolve(path);
  const parent = realpathSync(dirname(absolute));
  const root = realpathSync(installation.root).toLowerCase();
  if (parent.toLowerCase() === root || parent.toLowerCase().startsWith(root + sep) ||
      parent.split(sep).some(segment => segment.toLowerCase().endsWith('.app'))) {
    throw code('E_ASSEMBLY_OUTPUT', `Output must be outside the installed application: ${absolute}`);
  }
  const target = join(parent, basename(absolute));
  try {
    lstatSync(target);
  } catch (error) {
    if (error.code === 'ENOENT') return target;
    throw error;
  }
  throw code('E_ASSEMBLY_OUTPUT', `Output already exists: ${target}`);
}

function checkRp(path, version) {
  const rp = readRp(readFileSync(path), { full: true });
  if (rp.version !== version || rp.records.unparseable || rp.counts.danglingRefs || rp.counts.problems) {
    throw code('E_ASSEMBLY_STRUCTURE', `Generated .rp failed validation: ${JSON.stringify({
      counts: rp.counts, unparseable: rp.records.unparseable, problems: rp.problems,
    })}`);
  }
  return rp.counts;
}

function shapeOf(value) {
  if (value.entries) return Object.fromEntries(value.entries.map(([key, child]) =>
    [key.text, shapeOf(child)]));
  if (value.items) return value.items.map(shapeOf);
  if (value.body) return { className: value.className, fields: shapeOf(value.body) };
  return { tag: value.tag, value: value.text ?? value.value ?? value.values };
}

function textBoxFields(path) {
  const boxes = readRecords(readFileSync(path)).filter(record => record.className === 'Axure:Page')
    .flatMap(record => [...parsePayload(record).objects.values()])
    .filter(object => object.className === 'Axure:DiagramObject:TextBox');
  if (boxes.length !== 1) throw code('E_ASSEMBLY_ORACLE', `Expected one native TextBox, found ${boxes.length}`);
  return shapeOf(boxes[0].body);
}

function changedFields(a, b) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter(key => JSON.stringify(a[key]) !== JSON.stringify(b[key]))
    .map(key => ({ key, before: a[key] ?? null, after: b[key] ?? null }));
}

function compareModels(input, rows) {
  const binary = readRp(readFileSync(input), { full: true });
  const pages = rows.filter(row => row.kind === 'page');
  const widgets = rows.filter(row => row.kind === 'widget');
  const differences = [];
  if (pages.length !== binary.pages.length) {
    differences.push({ field: 'pageCount', managed: pages.length, binary: binary.pages.length });
  }
  for (const [id, name] of pages.map(row => row.values)) {
    const matches = binary.pages.filter(page => page.name === name);
    if (matches.length !== 1) {
      differences.push({ page: name, field: 'pageMatch', managed: 1, binary: matches.length });
      continue;
    }
    const nativeWidgets = widgets.filter(row => row.values[0] === id);
    const decodedWidgets = matches[0].widgets;
    if (nativeWidgets.length !== decodedWidgets.length) {
      differences.push({ page: name, field: 'widgetCount', managed: nativeWidgets.length, binary: decodedWidgets.length });
    }
    for (const [index, row] of nativeWidgets.entries()) {
      const binaryWidget = decodedWidgets[index];
      if (!binaryWidget) continue;
      const [, , widgetName, x, y, width, height] = row.values;
      const fields = { name: widgetName, x: Number(x), y: Number(y), w: Number(width), h: Number(height) };
      for (const [field, managed] of Object.entries(fields)) {
        if (managed !== binaryWidget[field]) {
          differences.push({ page: name, widgetIndex: index, field, managed, binary: binaryWidget[field] ?? null });
        }
      }
    }
  }
  return {
    scope: 'page names and ordered top-level widget names/bounds',
    pages: pages.length, widgets: widgets.length, differences,
    structuralProblems: binary.problems, unparseableRecords: binary.records.unparseable,
  };
}

const operations = { probe: 0, catalog: 0, inventory: 0, members: 1, inspect: 1, compare: 1, export: 2, create: [1, 2], pair: 3 };
const maxLength = value => {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value) || Number(value) > 2147483647) {
    throw code('E_ASSEMBLY_ARGUMENT', `Expected an integer maxLength from 0 to 2147483647, got ${value}`);
  }
  return value;
};

export function runAssemblyBridge({ version, app, command, args = [], webFonts = [] }) {
  const arity = operations[command];
  if (!Object.hasOwn(operations, command) || ![arity].flat().includes(args.length)) {
    throw code('E_ASSEMBLY_ARGUMENT', `Unsupported operation or arguments: ${command}`);
  }
  const installation = identify(version, locateInstallation(version, app));
  if (command === 'inventory') return inventory(installation);
  const profile = requireProfile(installation);
  if (installation.platform === 'win32') {
    if (!['probe', 'inspect', 'compare', 'export'].includes(command)) {
      throw code('E_ASSEMBLY_OPERATION', `The verified Windows RP9 bridge currently supports probe, inspect, compare and export; got ${command}.`);
    }
    if (webFonts.length > 0) {
      throw code('E_ASSEMBLY_OPERATION', 'The verified Windows RP9 bridge does not yet support custom web-font export settings.');
    }
  }
  const temp = mkdtempSync(join(tmpdir(), 'zee-rp-assembly-'));
  try {
    if (command === 'create') {
      const [output, length] = args;
      const target = targetPath(output, installation);
      if (extname(target).toLowerCase() !== '.rp') throw code('E_ASSEMBLY_OUTPUT', 'Use an .rp output filename.');
      const staged = join(temp, 'created.rp');
      const result = worker(installation, profile, temp, command,
        length === undefined ? [staged] : [staged, maxLength(length)]);
      const counts = checkRp(staged, version);
      copyFileSync(staged, target, constants.COPYFILE_EXCL);
      return { ...result, output: target, counts };
    }
    if (command === 'pair') {
      const [outDir, before, after] = args;
      const target = targetPath(outDir, installation);
      if (maxLength(before) === maxLength(after)) throw code('E_ASSEMBLY_ARGUMENT', 'The values must differ.');
      const staged = join(temp, 'pair');
      mkdirSync(staged);
      const a = join(staged, 'before.rp');
      const b = join(staged, 'after.rp');
      const result = worker(installation, profile, temp, command, [a, before, b, after]);
      const counts = [checkRp(a, version), checkRp(b, version)];
      const fields = changedFields(textBoxFields(a), textBoxFields(b));
      publishDirectory(staged, target);
      return { ...result, output: target, counts, fields };
    }
    if (['export', 'inspect', 'compare'].includes(command)) {
      assertNotProtected(args[0]);
      const input = realpathSync(args[0]);
      const inputVersion = detectFileVersion(readFileSync(input));
      if (inputVersion !== version) {
        throw code('E_ASSEMBLY_INPUT_VERSION', `Use RP${inputVersion} for this input, selected RP${version}.`);
      }
      if (command === 'inspect' || command === 'compare') {
        const result = worker(installation, profile, temp, 'inspect', [input]);
        return command === 'inspect' ? result : { ...result, comparison: compareModels(input, result.rows) };
      }
      const target = targetPath(args[1], installation);
      const staged = join(temp, 'html');
      const result = worker(installation, profile, temp, command, [input, staged, ...webFonts.map(font => font.css)]);
      copyWebFonts(staged, webFonts);
      for (const file of ['start.html', 'data/document.js']) {
        if (!lstatSync(join(staged, file)).isFile()) {
          throw code('E_ASSEMBLY_EXPORT', `Missing Axure HTML output: ${file}`);
        }
      }
      publishDirectory(staged, target);
      return { ...result, output: target, entry: join(target, 'start.html'), generatorSettings: webFonts.length ? 'web-fonts' : 'fresh-defaults' };
    }
    return worker(installation, profile, temp, command, args);
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
}

function copyWebFonts(directory, webFonts) {
  for (const font of webFonts) {
    if (!font.file) continue;
    const output = join(directory, font.relative);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, font.file);
  }
}

function publishDirectory(source, target) {
  mkdirSync(target);
  try {
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      const from = join(source, entry.name);
      const to = join(target, entry.name);
      if (entry.isFile()) copyFileSync(from, to, constants.COPYFILE_EXCL);
      else if (entry.isDirectory()) publishDirectory(from, to);
      else throw code('E_ASSEMBLY_OUTPUT', `Unexpected non-regular Axure output: ${from}`);
    }
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , command, version, ...args] = process.argv;
  if (command === '--help' || !command) {
    console.log(`Usage: node tools/native-assembly/bridge.mjs <operation> <9|11> [args]
  inventory | probe | catalog
  members <managed-type>
  create <new.rp> [text-box-max-length]
  inspect | compare <source.rp>
  pair <new-directory> <before-max-length> <after-max-length>
  export <source.rp> <new-directory>
Set AXURE_APP_RP9 or AXURE_APP_RP11 for a custom installation path.`);
  } else {
    try {
      console.log(JSON.stringify(runAssemblyBridge({ command, version: Number(version), args }), null, 2));
    } catch (error) {
      console.error(JSON.stringify({ code: error.code ?? 'E_ASSEMBLY', message: error.message }));
      process.exitCode = 1;
    }
  }
}
