import { createResidentCompiler } from '../scripts/compiler-resident.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, rmSync, symlinkSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JobManager } from '../scripts/jobs.mjs';
import { resolveBlankTemplate } from '../scripts/blank-template.mjs';
import { createBlankPage } from '../scripts/create-blank-page.mjs';

const work = mkdtempSync(join(tmpdir(), 'axure-jobs-check-'));
const source = resolveBlankTemplate();
const original = readFileSync(source);
const previousRoot = process.env.AXURE_WRITE_ROOT;
process.env.AXURE_WRITE_ROOT = work;
let running = 0, maximum = 0;
const mockRunner = ([output]) => {
  running++; maximum = Math.max(maximum, running);
  const child = spawn(process.execPath, ['--input-type=module', '-e', 'import{readFileSync,writeFileSync}from"node:fs";setTimeout(()=>{const p=process.argv[1];writeFileSync(p,readFileSync(p));console.log("saved-closed-reopened")},200)', output]);
  child.once('close', () => { running--; });
  return child;
};
const mockClose = () => spawn(process.execPath, ['-e', 'console.log("closed")']);
const manager = new JobManager({ runner: mockRunner });
test('JobManager lifecycle, concurrency and write-root guards (mock runner)', async t => {
const check = (name, action) => t.test(name, action);
const until = async (id, status) => {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) { if (manager.get(id).status === status) return; await new Promise(r => setTimeout(r, 10)); }
  throw new Error(`job 未进入 ${status}`);
};
try {
  await check('wait:false 立即返回排队句柄，队列串行', async () => {
    const a = await manager.startRoundtrip({ source, output: join(work, 'a.rp') });
    const b = await manager.startRoundtrip({ source, output: join(work, 'b.rp') });
    assert.equal(a.status, 'queued'); assert.equal(b.status, 'queued');
    await until(a.id, 'completed'); await until(b.id, 'completed'); assert.equal(maximum, 1);
    assert.equal(manager.get(a.id).validation.preview, false);
  });
  await check('wait:true 等待结果，读取句柄不会修改内部状态', async () => {
    const job = await manager.startRoundtrip({ source, output: join(work, 'wait.rp'), wait: true });
    assert.equal(job.status, 'completed'); job.status = 'wrong'; assert.equal(manager.get(job.id).status, 'completed');
  });
  await check('排队任务取消不会执行', async () => {
    const active = await manager.startRoundtrip({ source, output: join(work, 'active.rp') });
    await until(active.id, 'running');
    const queued = await manager.startRoundtrip({ source, output: join(work, 'cancel-queued.rp') });
    assert.equal(manager.cancel(queued.id).status, 'cancelled');
    assert.equal(existsSync(queued.output), false);
    await until(active.id, 'completed'); assert.equal(manager.get(queued.id).status, 'cancelled');
  });
  await check('运行任务取消终止子进程', async () => {
    const job = await manager.startRoundtrip({ source, output: join(work, 'cancel-running.rp') });
    await until(job.id, 'running'); assert.equal(manager.cancel(job.id).status, 'cancelled');
    await manager.close(); assert.equal(manager.active, null);
    assert.equal(existsSync(job.output), true, '运行中取消可能已有待处理的原生打开请求，应保留副本');
    assert.deepEqual(manager.get(job.id).outputCleanup, { removed: false, reason: 'native-document-may-open' });
  });
  await check('同名输出拒绝且已有内容原样保留', async () => {
    const file = join(work, 'a.rp'), before = readFileSync(file);
    await assert.rejects(manager.startRoundtrip({ source, output: file }), error => error.code === 'EEXIST' && error.message.includes(file) && error.message.includes('未覆盖'));
    assert.ok(before.equals(readFileSync(file)));
  });
  await check('默认本地目录可写，严格沙箱、技能目录与非法扩展拒绝', async () => {
    const outside = join(work, '..', `axure-job-outside-${process.pid}.rp`);
    delete process.env.AXURE_STRICT_WRITE_ROOT;
    try {
      const freeJob = await manager.startRoundtrip({ source, output: outside, wait: true });
      assert.equal(freeJob.status, 'completed');
    } finally {
      rmSync(outside, { force: true });
    }
    process.env.AXURE_STRICT_WRITE_ROOT = '1';
    try {
      await assert.rejects(manager.startRoundtrip({ source, output: outside }));
      assert.ok(!existsSync(outside));
    } finally {
      delete process.env.AXURE_STRICT_WRITE_ROOT;
    }
    await assert.rejects(manager.startRoundtrip({ source, output: join(work, 'bad.txt') }));
  });
  await check('受保护路径及链接在读取前拒绝', async () => {
    // 经 AXURE_PROTECTED_PATHS 注入假路径；引擎惰性读取环境，调用前设置即生效。
    const protectedPath = '/zee-rp-test-protected/final.rp';
    process.env.AXURE_PROTECTED_PATHS = protectedPath;
    await assert.rejects(manager.startRoundtrip({ source: protectedPath, output: join(work, 'never.rp') }), /受保护/);
    const link = join(work, 'link.rp'); symlinkSync(protectedPath, link);
    await assert.rejects(manager.startRoundtrip({ source: link, output: join(work, 'never-link.rp') }), /受保护/);
  });
  await check('未知句柄拒绝；输入源从未改写', async () => {
    assert.throws(() => manager.get('missing')); assert.throws(() => manager.cancel('missing'));
    assert.ok(original.equals(readFileSync(source)));
  });
  await check('子进程失败不会声称 GUI 通过', async () => {
    const failed = new JobManager({ runner: () => spawn(process.execPath, ['-e', 'process.exit(1)']) });
    const job = await failed.startRoundtrip({ source, output: join(work, 'failed.rp'), wait: true });
    assert.equal(job.status, 'failed'); assert.equal(job.validation.guiSaved, false); await failed.close();
  });
  await check('升级模态框优先于保存成功标记，保留可见文案', async () => {
    const blocked = new JobManager({ runner: ([output]) => output === '--close' ? mockClose()
      : spawn(process.execPath, ['-e', [
        'const f=require("fs"),p=process.argv[1]; f.writeFileSync(p,f.readFileSync(p));',
        'console.error("AXURE_GUI_PHASE opened (400ms)");',
        'console.error("AXURE_GUI_SAVE_DISK_MS 214");',
        'console.error("AXURE_GUI_MODAL Save your project to a new file");',
        'console.log("saved-closed-reopened");',
      ].join(''), output]) });
    const job = await blocked.startRoundtrip({ source, output: join(work, 'upgrade-blocked.rp'), wait: true });
    assert.equal(job.status, 'failed');
    assert.equal(job.validation.guiSaved, false);
    assert.match(job.validation.blockingDialog, /save your project/i);
    assert.deepEqual(job.validation.save, { diskMs: 214, phaseMs: null, retries: 0, sourceBytes: original.length, outputBytes: original.length });
    await blocked.close();
  });
  await check('首次未打开文档的失败清理本次副本，相同参数可直接重试', async () => {
    let attempts = 0;
    const retry = new JobManager({ runner: args => ++attempts === 1
      ? spawn(process.execPath, ['-e', 'console.error(\'message("Owned job document is unavailable")\');process.exit(1)'])
      : mockRunner(args) });
    const output = join(work, 'first-open-failure.rp');
    try {
      const first = await retry.startRoundtrip({ source, output, wait: true });
      assert.equal(first.status, 'failed');
      assert.match(first.stderr, /Owned job document is unavailable/);
      assert.equal(existsSync(output), false, '未进入 GUI 阶段的失败不应留下原样副本');
      const second = await retry.startRoundtrip({ source, output, wait: true });
      assert.equal(second.status, 'completed');
      assert.ok(original.equals(readFileSync(source)));
    } finally { await retry.close(); }
  });
  await check('已打开文档或已变化的输出不会被失败清理删除', async () => {
    for (const [kind, script] of [
      ['opened', 'console.error("AXURE_GUI_PHASE opened");process.exit(1)'],
      ['observed', 'console.error("AXURE_GUI_DOCUMENT_OPENED");process.exit(1)'],
      ['opening', 'console.error("AXURE_GUI_DOCUMENT_OPENING");process.exit(1)'],
      ['changed', 'require("fs").appendFileSync(process.argv[1],"changed");process.exit(1)'],
      ['replaced', 'const f=require("fs"),p=process.argv[1];f.copyFileSync(p,p+".external");f.renameSync(p+".external",p);process.exit(1)'],
    ]) {
      const output = join(work, `preserve-${kind}.rp`);
      const closeCalls = [];
      const preserve = new JobManager({ runner: args => {
        if (args[0] !== '--close') return spawn(process.execPath, ['-e', script, args[0]]);
        closeCalls.push(args);
        return mockClose();
      } });
      try {
        const job = await preserve.startRoundtrip({ source, output, wait: true });
        assert.equal(job.status, 'failed');
        assert.equal(existsSync(output), true, kind);
        if (kind === 'opened' || kind === 'observed') {
          assert.deepEqual(closeCalls, [['--close', job.output, String(job.host.version)]]);
          assert.equal(job.outputCleanup.documentClosed, true);
        } else assert.deepEqual(closeCalls, []);
        if (kind === 'changed') assert(readFileSync(output).toString().endsWith('changed'));
      } finally { await preserve.close(); }
    }
  });
  await check('已打开的运行任务取消后先关自己的窗口，再启动下一份作业', async () => {
    const output = join(realpathSync(work), 'cancel-opened.rp');
    const nextOrder = [];
    const cancelOpened = new JobManager({ runner(args) {
      if (args[0] === '--close') {
        nextOrder.push('close');
        assert.equal(args[1], output);
        const child = spawn(process.execPath, ['-e', 'setTimeout(() => console.log("closed"), 100)']);
        child.once('close', () => nextOrder.push('closed'));
        return child;
      }
      if (args[0] === output) {
        return spawn(process.execPath, ['-e', 'console.error("AXURE_GUI_DOCUMENT_OPENED");setInterval(() => {}, 1000)']);
      }
      nextOrder.push('next');
      return mockRunner(args);
    } });
    try {
      const job = await cancelOpened.startRoundtrip({ source, output });
      const next = cancelOpened.startRoundtrip({ source, output: join(work, 'after-close.rp'), wait: true });
      const deadline = Date.now() + 5000;
      while (!cancelOpened.get(job.id).stderr.includes('AXURE_GUI_DOCUMENT_OPENED') && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.match(cancelOpened.get(job.id).stderr, /AXURE_GUI_DOCUMENT_OPENED/);
      assert.equal(cancelOpened.cancel(job.id).status, 'cancelled');
      assert.equal((await next).status, 'completed');
      assert.deepEqual(nextOrder, ['close', 'closed', 'next']);
      assert.equal(cancelOpened.get(job.id).outputCleanup.documentClosed, true);
      assert.ok(existsSync(output));
    } finally { await cancelOpened.close(); }
  });
  await check('符号链接加 .. 保留真实输入与输出位置', async () => {
    const a = join(work, 'a'), b = join(work, 'b');
    mkdirSync(a); mkdirSync(join(b, 'nested'), { recursive: true });
    writeFileSync(join(a, 'source.rp'), original);
    const other = createBlankPage(original, 'Physical page').file;
    writeFileSync(join(b, 'source.rp'), other);
    symlinkSync(join(b, 'nested'), join(a, 'link'));
    const rawBase = `${a}/link/..`;
    const job = await manager.startRoundtrip({ source: `${rawBase}/source.rp`, output: `${rawBase}/physical.rp`, wait: true });
    assert.equal(job.status, 'completed');
    assert.ok(other.equals(readFileSync(join(b, 'physical.rp'))));
    assert.equal(job.source, realpathSync(join(b, 'source.rp')));
    assert.equal(job.output, join(realpathSync(b), 'physical.rp'));
    assert.ok(!existsSync(join(a, 'physical.rp')));
  });
  await check('只保存但未关闭重开不能完成往返任务', async () => {
    const partial = new JobManager({ runner: ([output]) => output === '--close' ? mockClose()
      : spawn(process.execPath, ['--input-type=module', '-e', 'import{readFileSync,writeFileSync}from"node:fs";setTimeout(()=>{const p=process.argv[1];writeFileSync(p,readFileSync(p));console.error("AXURE_GUI_PHASE saved")},20)', output]) });
    const job = await partial.startRoundtrip({ source, output: join(work, 'partial.rp'), wait: true });
    assert.equal(job.validation.guiSaved, true); assert.equal(job.validation.closed, false);
    assert.equal(job.validation.reopened, false); assert.equal(job.status, 'failed'); await partial.close();
  });
} finally {
  await manager.close();
  if (previousRoot === undefined) delete process.env.AXURE_WRITE_ROOT; else process.env.AXURE_WRITE_ROOT = previousRoot;
  rmSync(work, { recursive: true, force: true });
}
});

test('Resident jobs gate publication on cancellation and input integrity and bound terminal history',async t=>{
  const cwd=mkdtempSync(join(tmpdir(),'resident-job-'));
  const resident=createResidentCompiler(), jobs=new JobManager({historyLimit:2});
  t.after(async()=>{await jobs.close();resident.close();rmSync(cwd,{recursive:true,force:true});});
  const spec={language:'rp/1',target:9,pages:[{id:'home',name:'Home',canvas:{w:320,h:220},
    root:{id:'root',type:'box',layout:'stack',children:[{id:'name',type:'label',w:100,h:40,text:'Quantity'}]}}]};
  const start=(id,compiler=resident)=>jobs.startGeneration({spec,cwd,output:join(cwd,id+'.rp'),
    includeImage:false,verifyMode:'fast',noCache:true},{compiler});
  const wait=job=>new Promise(resolve=>{
    const unsubscribe=jobs.subscribe(event=>{
      if (event.type==='terminal' && event.job.id===job.id) { unsubscribe();resolve(event.job); }
    });
  });
  let release,entered;
  const ready=new Promise(resolve=>{entered=resolve;});
  const barrier=new Promise(resolve=>{release=resolve;});
  const cancel=start('cancel',{async compile(...args){entered();await barrier;return resident.compile(...args);}});
  const cancelled=wait(cancel);
  await ready;
  const source=join(cwd,'input.json');
  writeFileSync(source,JSON.stringify(spec));
  const stale=jobs.startGeneration({source,cwd,output:join(cwd,'stale.rp'),verifyMode:'fast'},{compiler:resident});
  const failed=wait(stale);
  writeFileSync(source,JSON.stringify(spec,null,2));
  const final=start('last'), finished=wait(final);
  assert.equal(jobs.activeJobs().length,3);
  assert(jobs.cancel(cancel.id).cancelled);
  release();
  assert.equal((await cancelled).status,'cancelled');
  assert(!existsSync(cancel.output));
  assert.equal((await failed).result.diagnostics[0].code,'E_STALE_JOB_INPUT');
  assert(!existsSync(stale.output));
  assert.equal((await finished).status,'completed');
  assert(existsSync(final.output));
  assert.equal(jobs.size,2);
  assert.deepEqual(jobs.activeJobs(),[]);
  assert.deepEqual(jobs.list().map(j=>j.id),[stale.id,final.id]);
});
