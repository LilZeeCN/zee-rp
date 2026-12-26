import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

export const RUST_HEADLESS_BIN = join(
  ROOT,
  'studio-rs',
  'target',
  'release',
  process.platform === 'win32' ? 'zee-canvas-headless.exe' : 'zee-canvas-headless',
);

export function isRustRendererAvailable() {
  return process.env.ZEE_DISABLE_RUST_RENDERER !== '1' && existsSync(RUST_HEADLESS_BIN);
}

/**
 * Persistent line-delimited JSON stdin/stdout daemon around `zee-canvas-headless serve`.
 * Keeps macOS/project fonts and decoded image assets warm so every render/crop takes < 15ms.
 */
export class RustHeadlessRenderer {
  constructor() {
    this.proc = null;
    this.pending = new Map();
    this.readyPromise = null;
    this.closed = false;
  }

  async ensureStarted() {
    if (this.closed) throw new Error('Rust headless renderer is closed');
    if (this.proc && this.proc.exitCode === null && !this.proc.killed && this.readyPromise) {
      return this.readyPromise;
    }
    if (!isRustRendererAvailable()) {
      throw Object.assign(new Error(`Rust headless renderer binary not found at ${RUST_HEADLESS_BIN}`), {
        code: 'E_RUST_RENDERER_MISSING',
      });
    }
    this.readyPromise = new Promise((resolveReady, rejectReady) => {
      const proc = spawn(RUST_HEADLESS_BIN, ['serve'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.proc = proc;
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.kill();
          rejectReady(new Error('Rust headless renderer startup timeout'));
        }
      }, 15000);

      proc.stderr.resume();
      proc.stdin.on('error', () => {});
      const rl = createInterface({ input: proc.stdout });
      rl.on('line', (line) => {
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        if (msg.ready) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolveReady();
          }
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.ok) entry.resolve(msg);
          else entry.reject(new Error(msg.error || 'Rust render failed'));
        }
      });

      const onEnd = (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          rejectReady(err || new Error('Rust headless renderer exited before ready'));
        }
        for (const entry of this.pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(err || new Error('Rust headless renderer exited'));
        }
        this.pending.clear();
        if (this.proc === proc) {
          this.proc = null;
          this.readyPromise = null;
        }
      };
      proc.on('error', onEnd);
      proc.on('exit', () => onEnd(new Error('Rust headless renderer exited')));
    });
    return this.readyPromise;
  }

  async render({
    page = null,
    scene = null,
    pageId = null,
    projectDir = null,
    dpr = 2,
    region = null,
    outPath = null,
    focusNodeIds = null,
    includeBase64 = true,
    timeoutMs = 15000,
  }) {
    await this.ensureStarted();
    const id = randomUUID();
    const payload = JSON.stringify({
      id,
      page,
      scene: page ? null : scene,
      pageId,
      projectDir,
      dpr,
      region,
      outPath,
      focusNodeIds,
      includeBase64,
    });
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectReq(new Error(`Rust headless render timeout (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolveReq, reject: rejectReq, timer });
      try {
        this.proc.stdin.write(payload + '\n');
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectReq(err);
      }
    });
  }

  kill() {
    if (this.proc) {
      try { this.proc.stdin.end(); } catch {}
      try { if (this.proc.exitCode === null) this.proc.kill(); } catch {}
      this.proc = null;
    }
    this.readyPromise = null;
  }

  close() {
    this.closed = true;
    this.kill();
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Rust headless renderer closed'));
    }
    this.pending.clear();
  }
}

let sharedRenderer = null;

export function getSharedRustRenderer() {
  if (!sharedRenderer || sharedRenderer.closed) {
    sharedRenderer = new RustHeadlessRenderer();
  }
  return sharedRenderer;
}

export function closeSharedRustRenderer() {
  if (sharedRenderer) {
    sharedRenderer.close();
    sharedRenderer = null;
  }
}

export async function renderPageOrCropWithRust(opts) {
  const renderer = opts.renderer || getSharedRustRenderer();
  const res = await renderer.render(opts);
  const pngBuffer = res.base64 ? Buffer.from(res.base64, 'base64') : null;
  return {
    pngBuffer,
    base64: res.base64 || null,
    width: res.width,
    height: res.height,
    renderMs: res.renderMs,
    outPath: res.outPath || null,
    audit: res.audit || null,
    engine: 'rust-headless',
  };
}
