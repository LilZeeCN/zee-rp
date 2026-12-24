import { runPrototypeJob } from './prototype-job.mjs';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync, lstatSync, unlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, basename, join, extname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNotProtected, assertWritable, resolveWorkDir } from './engine.mjs';
import { PROTOTYPE_SUCCESS_STATUSES } from './prototype-status.mjs';
import { readRp, readRpForEdit } from './rp-read.mjs';
import { readManifest } from './rp-records.mjs';
import { resolvePasteTarget } from './version.mjs';

const HELPER = fileURLToPath(new URL('./gui-roundtrip.swift', import.meta.url));
const GENERATOR = fileURLToPath(new URL('./prototype-worker.mjs', import.meta.url));

export class JobManager {
  constructor({ runner = (args, { signal } = {}) => spawn('/usr/bin/swift', [HELPER, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL',
  }), onEvent = null, historyLimit = 100 } = {}) {
    this.runner = runner;
    this.jobs = new Map();
    this.queue = new Set();
    this.history = new Set();
    this.historyLimit = Math.max(1,Math.floor(historyLimit) || 100);
    this.active = null;
    this.listeners = new Set();
    if (typeof onEvent === 'function') this.listeners.add(onEvent);
  }

  subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  emit(event) {
    for (const listener of this.listeners) {
      try { listener(event); } catch {}
    }
  }

  list() { return [...this.jobs.values()].map(job => this.get(job.id)); }
  get size() { return this.jobs.size; }

  activeJobs() {
    return [this.active,...this.queue].filter(Boolean).map(id=>{
      const {type,status,phase,createdAt}=this.jobs.get(id);
      return {id,type,status,phase,createdAt};
    });
  }

  retain(job) {
    delete job.input;
    delete job.inputHashes;
    delete job.child;
    delete job.compiler;
    delete job.finish;
    this.history.add(job.id);
    if (this.history.size > this.historyLimit) {
      const oldest = this.history.values().next().value;
      this.jobs.delete(oldest);
      this.history.delete(oldest);
    }
  }

  get(id, {attachments=false}={}) {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`未知 job ${id}`);
    const { child, done, finish, compiler, images, input, inputHashes, outputCopy, _modalNotified, _terminalEmitted, ...data } = job;
    if (['generate-prototype', 'revise-prototype'].includes(job.type)) delete data.stdout;
    if (attachments && images?.length) data.images = images;
    return structuredClone(data);
  }

  startGeneration(input, {compiler}={}) {
    return this.startPrototype(input, 'generate-prototype',compiler);
  }

  startRevision(input) {
    return this.startPrototype(input, 'revise-prototype');
  }

  startPrototype(input, type, compiler) {
    const workDir = resolveWorkDir(input.cwd ?? input.projectDir);
    const resolveInWork = p => (typeof p === 'string' && p.length > 0 ? (isAbsolute(p) ? p : resolve(workDir, p)) : p);
    const sourcePath = value => /^(https?|file):\/\//i.test(value) ? value : resolveInWork(value);
    const output = input.output && input.output !== 'auto' ? resolveInWork(input.output) : null;
    if (output) assertWritable(output);
    const args = structuredClone({
      ...input,
      cwd: workDir,
      ...(input.source ? { source: sourcePath(input.source) } : {}),
      ...(input.sourcePath ? { sourcePath: sourcePath(input.sourcePath) } : {}),
      ...(typeof input.spec === 'string' && !input.spec.trimStart().startsWith('{') ? { spec: resolveInWork(input.spec) } : {}),
      ...(typeof input.director === 'string' ? { director: resolveInWork(input.director) } : {}),
      ...(input.rp ? { rp: resolveInWork(input.rp) } : {}),
      ...(input.baseRp ? { baseRp: resolveInWork(input.baseRp) } : {}),
      ...(input.template ? { template: resolveInWork(input.template) } : {}),
      ...(input.outSource ? { outSource: resolveInWork(input.outSource) } : {}),
      ...(output ? { output } : {}),
    });
    // Explicit background jobs refer to preview paths. Automatic promotion
    // preserves the same image policy as the synchronous request.
    if (args.async===true && type==='generate-prototype') args.includeImage=false;
    delete args.async;
    const inputHashes = {};
    const designSources=Array.isArray(args.design?.pages)?args.design.pages.map(p=>p?.source):[args.design?.source];
    for (const file of [...designSources.map(sourcePath),resolveInWork(args.design?.draft?.path),args.source, args.sourcePath, typeof args.director === 'string' ? args.director : null,
      typeof args.spec === 'string' && !args.spec.trimStart().startsWith('{') ? args.spec : null,
      args.baseRp, args.template, ...(type === 'revise-prototype' ? [args.rp, `${args.rp}.baseline.json`] : [])].filter(Boolean)) {
      if (/^https?:\/\//i.test(file)) continue;
      const path = /^file:\/\//i.test(file) ? fileURLToPath(file) : resolve(file);
      assertNotProtected(path);
      inputHashes[path] = createHash('sha256').update(readFileSync(path)).digest('hex');
    }
    const id = randomUUID();
    const job = { id, type, compiler, input: args, inputHashes, output, status: 'queued', phase: 'queued',
      createdAt: new Date().toISOString(), stdout: '', stderr: '', result: null };
    job.done = new Promise(resolveDone => { job.finish = resolveDone; });
    this.jobs.set(id, job);
    this.queue.add(id);
    setImmediate(() => this.pump());
    return this.get(id);
  }

  pumpGeneration(job) {
    job.phase = job.type === 'revise-prototype' ? 'revise' : 'generate'; job.startedAt = job.startedAt ?? new Date().toISOString();
    const request = {type:job.type, arguments:job.input, inputHashes:job.inputHashes};
    const finish = ({result,images},code) => {
      if (job.finished) return;
      job.result = result;
      job.images = images;
      job.phase = result.stage ?? (code === 0 ? 'completed' : 'failed');
      job.outputSha256 = result.sha256 ?? null;
      job.output = result.output ?? job.output;
      job.validation = result.verification ?? null;
      job.stdout = '';
      this.complete(job, code, code===0 && !PROTOTYPE_SUCCESS_STATUSES.includes(result.status) ? '工作进程未返回成功状态' : '');
    };
    if (job.compiler) {
      runPrototypeJob(request,job.compiler,()=>job.status==='cancelled').then(output=>
        finish(output, PROTOTYPE_SUCCESS_STATUSES.includes(output.result.status) ? 0 : 1)
      ).catch(error=>finish({result:{status:'failed',diagnostics:[{code:error.code ?? 'E_GENERATION_WORKER',message:error.message}]}},1));
      return;
    }
    try {
      const child = job.child = spawn(process.execPath, [GENERATOR], { detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
      child.on('message', message => {
        if (message?.type !== 'zee-rp-progress') return;
        job.phase = message.phase;
        job.progress = { phase: message.phase, completed: message.completed, total: message.total, updatedAt: new Date().toISOString() };
      });
      child.stdout.on('data', c => { job.stdout += c; });
      child.stderr.on('data', c => { job.stderr += c; });
      child.stdin.on('error', error => { job.stderr += error.message; });
      child.once('error', error => this.complete(job, 1, error.message));
      child.once('close', code => {
        try {
          finish(JSON.parse(job.stdout),code);
        } catch { this.complete(job, code ?? 1, '生成子进程未返回完整结果；请查看 stderr 和保留的构建现场。'); }
      });
      child.stdin.end(JSON.stringify(request));
    } catch (error) { this.complete(job, 1, error.message); }
  }

  async startRoundtrip({ source, output, cwd, projectDir, wait = false, version, preview = false }) {
    if (process.platform !== 'darwin') throw new Error('GUI roundtrip 当前仅支持 macOS');
    const workDir = resolveWorkDir(cwd ?? projectDir);
    if (typeof source === 'string' && !isAbsolute(source)) source = join(workDir, source);
    if (typeof output === 'string' && output !== 'auto' && !isAbsolute(output)) output = join(workDir, output);
    assertNotProtected(source);
    source = realpathSync.native(source);
    if (!output || output === 'auto') {
      const stem = source.replace(/\.rp$/i, '').replace(/-gui(-\d+)?$/, '');
      output = !existsSync(`${stem}-gui.rp`) ? `${stem}-gui.rp` : (() => {
        for (let n = 2; ; n++) if (!existsSync(`${stem}-gui-${n}.rp`)) return `${stem}-gui-${n}.rp`;
      })();
    }
    assertWritable(output);
    // 不先做词法归一化；link/.. 必须按操作系统的真实路径顺序解析。
    output = join(realpathSync.native(dirname(output)), basename(output));
    assertNotProtected(source); assertWritable(output);
    if (extname(source).toLowerCase() !== '.rp' || extname(output).toLowerCase() !== '.rp') throw new Error('source/output 必须是 .rp');
    const { bytes, rp: before, repairedPreviewDefaults } = readRpForEdit(readFileSync(source));
    if (before.records.unparseable || before.counts.danglingRefs || before.counts.problems) throw new Error('源文件结构检查失败，拒绝 GUI job');
    // 宿主版本：显式参数 > 源文件版本。双版本并行时不能靠「第一个 Axure 进程」。
    const host = resolvePasteTarget({ version: version ?? before.version });
    try { writeFileSync(output, bytes, { flag: 'wx' }); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      throw Object.assign(new Error(`输出文件已存在，未覆盖：${output}。请换用新路径；若这是上次失败留下的文件，先核对失败记录与内容再删除重试。`), { code: 'EEXIST', path: output });
    }
    const copied = statSync(output);
    const id = randomUUID();
    const job = { id, type: 'gui-roundtrip', source, output, preview: Boolean(preview), host: { version: host.version, label: host.label, bundleId: host.bundleId },
      status: 'queued', createdAt: new Date().toISOString(), stdout: '', stderr: '', phase: 'queued', validation: null,
      ...(repairedPreviewDefaults && { repairedPreviewDefaults }),
      outputCopy: { dev: copied.dev, ino: copied.ino, mtimeMs: copied.mtimeMs, bytes: copied.size,
        sha256: createHash('sha256').update(bytes).digest('hex') } };
    job.done = new Promise(resolveDone => { job.finish = resolveDone; });
    this.jobs.set(id, job);
    this.queue.add(id);
    setImmediate(() => this.pump());
    if (wait) { await job.done; return this.get(id); }
    return this.get(id);
  }

  pump() {
    if (this.active) return;
    const job = this.jobs.get(this.queue.values().next().value);
    if (!job) return;
    this.queue.delete(job.id);
    this.active = job.id;
    job.status = 'running';
    job.startedAt = job.startedAt ?? new Date().toISOString();
    this.emit({ type: 'state', from: 'queued', to: 'running', job: this.get(job.id) });
    if (['generate-prototype', 'revise-prototype'].includes(job.type)) { this.pumpGeneration(job); return; }
    let originalMtime;
    try {
      assertNotProtected(job.output); assertWritable(job.output);
      originalMtime = statSync(job.output).mtimeMs;
      const runnerArgs = job.preview ? [job.output, String(job.host.version), 'preview'] : [job.output, String(job.host.version)];
      job.child = this.runner(runnerArgs);
      job.child.stdout.on('data', chunk => { job.stdout += chunk.toString(); });
      job.child.stderr.on('data', chunk => {
        job.stderr += chunk.toString();
        const phases = [...job.stderr.matchAll(/^AXURE_GUI_PHASE (opened|saved|closed|reopened|preview)/gm)];
        if (phases.length) job.phase = phases.at(-1)[1];
        const modalMatch = job.stderr.match(/^AXURE_GUI_MODAL (.+)$/m);
        if (modalMatch && !job._modalNotified) {
          job._modalNotified = true;
          this.emit({ type: 'anomaly', code: 'E_GUI_MODAL_BLOCKED', message: modalMatch[1], job: this.get(job.id) });
        }
      });
      job.child.once('error', error => this.complete(job, 1, error.message));
      job.child.once('close', code => {
        if (job.status === 'cancelled') { this.complete(job, code); return; }
        try {
          assertNotProtected(job.output);
          const outBytes = readFileSync(job.output);
          const rp = readRp(outBytes);
          const gui = job.stdout.trim() === 'saved-closed-reopened';
          job.outputSha256 = createHash('sha256').update(outBytes).digest('hex');
          const blockingDialog = job.stderr.match(/^AXURE_GUI_MODAL (.+)$/m)?.[1] ?? null;
          const blockedScreenshot = job.stderr.match(/^AXURE_GUI_BLOCKED_SCREENSHOT (.+)$/m)?.[1] ?? null;
          const blockedWindows = job.stderr.match(/^AXURE_GUI_BLOCKED_WINDOWS (.+)$/m)?.[1] ?? null;
          const guiSaved = !blockingDialog && (gui || job.stderr.includes('AXURE_GUI_PHASE saved'))
            && statSync(job.output).mtimeMs > originalMtime;
          // The editor can consume an upgrade notice without exposing its text to AX.
          // Keep the missing parts as evidence, without reporting an unseen dialog.
          const missingVersionParts = [];
          if (!guiSaved && (blockingDialog || job.stderr.includes('AXURE_GUI_RETRY save'))) {
            const parts = readManifest(outBytes).value.root.parts ?? {};
            if (!Object.hasOwn(parts, 'DocumentSettings')) missingVersionParts.push('DocumentSettings');
            if (!Object.keys(parts).some(key => key.startsWith(`${job.host.version}.`) && key.endsWith('.version'))) {
              missingVersionParts.push(`RP${job.host.version} .version`);
            }
          }
          const millis = marker => {
            const match = marker.exec(job.stderr);
            return match ? Number(match[1]) : null;
          };
          job.validation = {
            blockingDialog,
            ...(blockedScreenshot && { blockedScreenshot }),
            ...(blockedWindows && { blockedWindows }),
            ...(missingVersionParts.length && { missingVersionParts }),
            save: {
              diskMs: millis(/^AXURE_GUI_SAVE_DISK_MS (\d+)$/m),
              phaseMs: millis(/^AXURE_GUI_PHASE saved \((\d+)ms\)$/m),
              retries: [...job.stderr.matchAll(/^AXURE_GUI_RETRY save /gm)].length,
              sourceBytes: job.outputCopy.bytes,
              outputBytes: outBytes.length,
            },
            structure: rp.records.unparseable === 0 && rp.counts.danglingRefs === 0 && rp.counts.problems === 0,
            guiSaved,
            closed: gui || job.stderr.includes('AXURE_GUI_PHASE closed'),
            reopened: gui || job.stderr.includes('AXURE_GUI_PHASE reopened'),
            preview: Boolean(job.preview && job.stderr.includes('AXURE_GUI_PHASE preview')),
            guiEdited: false,
            counts: rp.counts
          };
          const passed = job.validation.structure && job.validation.guiSaved && job.validation.closed && job.validation.reopened;
          this.complete(job, code, code === 0 && !passed
            ? (blockingDialog ?? '没有确认结构健康及 GUI 保存、关闭、重开全部完成') : '');
        } catch (error) { this.complete(job, 1, error.message); }
      });
    } catch (error) { this.complete(job, 1, error.message); }
  }

  async complete(job, code, error = '') {
    if (job.finished) return;
    job.finished = true;
    const cancelled = job.status === 'cancelled';
    const prevStatus = cancelled ? 'running' : job.status;
    const status = cancelled ? 'cancelled' : code === 0 && !error ? 'completed' : 'failed';
    if (error) job.stderr += error;
    if (status !== 'completed') await this.cleanupRoundtrip(job, cancelled);
    job.status = status;
    job.exitCode = code;
    job.completedAt = job.completedAt ?? new Date().toISOString();
    this.active = null;
    job.finish();
    if (!job._terminalEmitted) {
      job._terminalEmitted = true;
      this.emit({ type: 'terminal', from: prevStatus, to: status, job: this.get(job.id,{attachments:true}) });
    }
    this.retain(job);
    setImmediate(() => this.pump());
  }

  cleanupRoundtrip(job, cancelledWhileRunning = false) {
    if (job.type !== 'gui-roundtrip' || !job.outputCopy) return;
    if (job.phase !== 'queued' || /^AXURE_GUI_DOCUMENT_OPENED$/m.test(job.stderr)) {
      return this.closeOwnedDocument(job).then(result => {
        job.outputCleanup = { removed: false, reason: 'native-document-observed', ...result };
      });
    }
    if (cancelledWhileRunning || /^AXURE_GUI_DOCUMENT_OPENING$/m.test(job.stderr)) {
      // 打开请求可能已投递，窗口事件还没到达。保留副本，避免删除正在打开的文件。
      job.outputCleanup = { removed: false, reason: 'native-document-may-open' };
      return;
    }
    try {
      const current = lstatSync(job.output), copied = job.outputCopy;
      const unchanged = current.isFile() && current.dev === copied.dev && current.ino === copied.ino
        && current.mtimeMs === copied.mtimeMs
        && createHash('sha256').update(readFileSync(job.output)).digest('hex') === copied.sha256;
      if (unchanged) unlinkSync(job.output);
      job.outputCleanup = { removed: unchanged, reason: unchanged ? 'unopened-copy-removed' : 'output-changed' };
    } catch (error) {
      job.outputCleanup = { removed: false, reason: error.code === 'ENOENT' ? 'already-absent' : 'cleanup-failed', ...(error.code === 'ENOENT' ? {} : { message: error.message }) };
    }
  }

  async closeOwnedDocument(job) {
    try {
      const child = this.runner(['--close', job.output, String(job.host.version)], {
        signal: AbortSignal.timeout(30000),
      });
      return await new Promise(resolve => {
        let stdout = '', stderr = '', failure;
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.once('error', error => { failure = error.message; });
        child.once('close', code => {
          const word = stdout.trim();
          const documentClosed = code === 0 && !failure && (word === 'closed' || word === 'not-open');
          resolve({ documentClosed, document: failure || word || stderr.trim() || 'unknown' });
        });
      });
    } catch (error) {
      return { documentClosed: false, document: error.message };
    }
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`未知 job ${id}`);
    if (!['queued', 'running'].includes(job.status)) return { ...this.get(id), cancelled: false, reason: `already_${job.status}` };
    if (job.finished) return { ...this.get(id), cancelled: false, reason: 'cleanup_pending' };
    const running = job.status === 'running';
    job.status = 'cancelled';
    if (!running) {
      this.queue.delete(id);
      job.completedAt = new Date().toISOString();
      this.cleanupRoundtrip(job);
      job.finished = true;
      job.finish();
      if (!job._terminalEmitted) {
        job._terminalEmitted = true;
        this.emit({ type: 'terminal', from: 'queued', to: 'cancelled', job: this.get(job.id) });
      }
      this.retain(job);
    } else if (job.child) {
      if (['generate-prototype', 'revise-prototype'].includes(job.type) && process.platform !== 'win32') {
        try { process.kill(-job.child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      } else job.child.kill('SIGTERM');
    }
    // Resident jobs observe cancellation at the publication gate and release
    // their queue slot on completion without closing the shared compiler.
    return { ...this.get(id), cancelled: true, reason: running ? 'termination_requested' : 'cancelled_queued' };
  }

  async close() {
    for (const job of this.jobs.values()) if (['queued', 'running'].includes(job.status)) this.cancel(job.id);
    await Promise.all([...this.jobs.values()].map(job => job.done));
  }
}
