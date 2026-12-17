import { BoundedCache, textWeight } from './bounded-cache.mjs';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cache = new BoundedCache({maxEntries:8192,maxWeight:8*1024*1024,weight:textWeight});
let binary;
let unavailable;
let shaperWorker;
let shaperBuffer;

if (!isMainThread && workerData?.kind === 'studio-shaping') {
  const child = spawn(workerData.binary, ['--stream'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const status = new Int32Array(workerData.buffer, 0, 2);
  const reply = new Uint8Array(workerData.buffer, 8);
  const finish = (line) => {
    if (Atomics.load(status, 0) !== 0) return;
    const bytes = line ? Buffer.from(line, 'utf8') : null;
    if (!bytes || bytes.length > reply.length) {
      Atomics.store(status, 0, 2);
    } else {
      reply.set(bytes);
      Atomics.store(status, 1, bytes.length);
      Atomics.store(status, 0, 1);
    }
    Atomics.notify(status, 0);
  };
  const reader = createInterface({ input: child.stdout });
  reader.on('line', finish);
  child.on('error', () => finish(null));
  child.on('close', () => finish(null));
  child.stdin.on('error', () => finish(null));
  parentPort.on('message', request => child.stdin.write(request + '\n'));
  parentPort.on('close', () => child.stdin.end());
}

function measureSystemText(request) {
  if (shaperWorker === false) return null;
  if (!shaperWorker) {
    shaperBuffer = new SharedArrayBuffer(4 * 1024 * 1024 + 8);
    shaperWorker = new Worker(new URL(import.meta.url), { execArgv: [], workerData: {
      kind: 'studio-shaping', binary, buffer: shaperBuffer,
    } });
    shaperWorker.on('error', () => { shaperWorker = false; });
    shaperWorker.unref();
  }
  const status = new Int32Array(shaperBuffer, 0, 2);
  Atomics.store(status, 0, 0);
  shaperWorker.postMessage(request);
  Atomics.wait(status, 0, 0, 1500);
  if (Atomics.load(status, 0) === 1) {
    const bytes = Buffer.from(shaperBuffer, 8, Atomics.load(status, 1));
    return JSON.parse(bytes.toString('utf8'));
  }
  shaperWorker.terminate().catch(() => {});
  shaperWorker = false;
  return null;
}

export function clearShapingCache() { cache.clear(); }

function ensureShaperBinary() {
  if (binary) return binary;
  const isWin = process.platform === 'win32';
  const dir = join(tmpdir(), 'zee-rp-text-shaping');
  mkdirSync(dir, { recursive: true });
  if (isWin) {
    const source = join(dirname(fileURLToPath(import.meta.url)), 'text-shaping.cs');
    const winDir = process.env.windir || process.env.SystemRoot || 'C:\\Windows';
    const fxDir = join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319');
    const csc = join(fxDir, 'csc.exe');
    const wpfDir = join(fxDir, 'WPF');
    const digest = createHash('sha256').update(readFileSync(source)).update('|win32|').update(csc).digest('hex').slice(0, 20);
    const target = join(dir, `shape-${digest}.exe`);
    if (!existsSync(target)) {
      const pending = `${target}-${process.pid}.exe`;
      execFileSync(csc, [
        '/nologo', '/codepage:65001', '/optimize+', `/out:${pending}`,
        '/r:System.dll', '/r:System.Core.dll', '/r:System.Web.Extensions.dll', '/r:System.Xaml.dll',
        `/r:${join(wpfDir, 'WindowsBase.dll')}`, `/r:${join(wpfDir, 'PresentationCore.dll')}`,
        source,
      ], { timeout: 60000, windowsHide: true });
      try { renameSync(pending, target); }
      catch (err) { if (!existsSync(target)) throw err; }
    }
    binary = target;
    return binary;
  }
  const source = join(dirname(fileURLToPath(import.meta.url)), 'text-shaping.swift');
  const digest = createHash('sha256').update(readFileSync(source)).digest('hex').slice(0, 20);
  const target = join(dir, `shape-${digest}`);
  if (!existsSync(target)) {
    const pending = `${target}-${process.pid}`;
    execFileSync('/usr/bin/xcrun', ['swiftc', '-O', source, '-o', pending], { timeout: 60000 });
    try { renameSync(pending, target); }
    catch (err) { if (!existsSync(target)) throw err; }
  }
  binary = target;
  return binary;
}

export function shapeText(text, { family, size, weight = 400, italic = false, file = null }) {
  const supported = process.platform === 'darwin' || process.platform === 'win32';
  if (!supported || unavailable) return null;
  const runKey = JSON.stringify([family, size, weight, italic, file]);
  const key = `${runKey}:${text}`;
  if (cache.has(key)) return cache.get(key);
  try {
    const exe = ensureShaperBinary();
    const request = JSON.stringify({ text, family, size, weight, italic, file });
    // A font loaded from a project stays isolated in a single-request process.
    const winFonts = (process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows').toLowerCase() + '\\fonts\\';
    const systemFont = !file || (process.platform === 'darwin'
      ? (file.startsWith('/System/Library/Fonts/') || file.startsWith('/System/Library/AssetsV2/'))
      : file.toLowerCase().startsWith(winFonts));
    const result = (systemFont ? measureSystemText(request) : null) ?? JSON.parse(
      process.platform === 'win32'
        ? execFileSync(exe, ['--stdin'], { input: request, timeout: 10000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', windowsHide: true })
        : execFileSync(exe, [request], { timeout: 10000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' })
    );
    for (const [prefix, width] of Object.entries(result.prefixes)) {
      cache.set(`${runKey}:${prefix}`, { width, ascent: result.ascent, descent: result.descent, resolvedFamily: result.resolvedFamily, fileValid: result.fileValid });
    }
    const measurement = { width: result.width, ascent: result.ascent, descent: result.descent, resolvedFamily: result.resolvedFamily, fileValid: result.fileValid };
    cache.set(key, measurement);
    return measurement;
  } catch (error) {
    unavailable = error.message;
    return null;
  }
}

export function getShapingStatus() {
  const provider = !unavailable && process.platform === 'darwin' ? 'coretext'
    : !unavailable && process.platform === 'win32' ? 'directwrite'
    : 'degraded-estimate';
  return { provider, unavailable: unavailable || null };
}
