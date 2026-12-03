// Keep the exact Python compiler loaded for a batch. No generated pages,
// measurements for a particular plan, or .rp artifacts are precomputed.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { pythonInvocation } from './python.mjs';

const workerPath = fileURLToPath(new URL('./prototype-compiler-worker.py', import.meta.url));

export function createResidentCompiler({ timeoutMs = 60_000 } = {}) {
  const { command, args } = pythonInvocation(['-u', workerPath]);
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const input = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let id = 0, stopped = false, stderr = '';
  const pending = new Map();
  const fail = error => {
    if (stopped) return;
    stopped = true;
    input.close();
    child.kill();
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(error); }
    pending.clear();
  };
  child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-16384); });
  child.stdin.on('error', fail);
  child.on('error', fail);
  child.on('exit', code => fail(new Error(stderr || `Prototype compiler exited: ${code}`)));
  input.on('line', line => {
    if (line.length > 32 * 1024 * 1024) { fail(new Error('Compiler response exceeds 32 MiB')); return; }
    let reply;
    try { reply = JSON.parse(line); }
    catch { fail(new Error('Invalid compiler response')); return; }
    const p = pending.get(reply.id);
    if (!p) { fail(new Error('Unexpected compiler response')); return; }
    pending.delete(reply.id);
    clearTimeout(p.timer);
    p.resolve(reply);
  });
  return {
    get closed() { return stopped; },
    async compile(source, dir, options) {
      if (stopped) throw new Error('Prototype compiler is closed');
      const { compilePrototypeInvocation, parseCompileResult } = await import('./proto.mjs');
      const compileArgs = compilePrototypeInvocation(source, dir, options), requestId = ++id;
      const t0 = Date.now();
      const out = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => fail(new Error('Prototype compiler timed out')), timeoutMs);
        pending.set(requestId, { resolve, reject, timer });
        child.stdin.write(JSON.stringify({ id: requestId, args: compileArgs }) + '\n');
      });
      return parseCompileResult(out, compileArgs, Date.now() - t0, { allowAuditFailure: true });
    },
    close() { fail(new Error('Prototype compiler closed')); },
  };
}
