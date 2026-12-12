import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { generatePrototype } from '../scripts/mcp-tools.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { compareIssuePreview } from '../scripts/preview-compare.mjs';

const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const note = '回看筛选后的行 <script>not executable</script>';
const page = 'Steps 5-6';
const steps = [{action:'click',target:{guid:'5ad4709960bc8040bb644e45a0a9762b'}},
  {action:'wait',ms:300},{action:'expect',expect:{page}}];

function fixture(t, {before, after} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'zee-rp-compare-check-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const rp = resolve(before ?? join(root, 'stub.rp'));
  const against = resolve(after ?? join(root, 'another.rp'));
  let replaySteps = steps;
  if (!before) {
    const generated = generatePrototype({output:rp,cwd:root,rp1:[
      'rp/1 target=9 name="Preview comparison fixture"',
      'page #home name="Steps 5-6"',
      '  box #root [360x220] layout=column gap=12 padding=16',
      '    button #open [160x40] "Open results"',
    ].join('\n')});
    assert.equal(generated.status, 'completed', JSON.stringify(generated.diagnostics));
    const button = readRp(readFileSync(rp)).pages[0].widgets.find(widget => widget.text === 'Open results');
    assert.ok(button?.guid);
    replaySteps = [{action:'click',target:{guid:button.guid}}, ...steps.slice(1)];
  }
  if (!after) copyFileSync(rp, against);
  const recording = join(root, 'recording.json');
  const output = join(root, 'report');
  const save = sourceHash => writeFileSync(recording, JSON.stringify({
    format:'zee-rp-preview-issue',version:1,sourceHash,note,
    replay:{page,viewport:{width:1024,height:768},steps:replaySteps},
  }));
  return { opts: {rp, against, recording, output}, save };
}

test('preview comparison rejects a stale recording or the original as its own variant before writing', async t => {
  const {opts, save} = fixture(t);
  save('wrong');
  await assert.rejects(compareIssuePreview(opts), /不是录制时的 .rp 版本/);
  assert.equal(existsSync(opts.output), false, 'a rejected recording must not create the output folder');
  save(digest(opts.rp));
  await assert.rejects(compareIssuePreview({...opts,against:opts.rp}), /需要是不同于原件/);
  assert.equal(existsSync(opts.output), false);
});

test('failed preview comparison reports missing evidence and escapes recording notes', async t => {
  const {opts, save} = fixture(t);
  save(digest(opts.rp));
  const failure = await compareIssuePreview(opts, {
    verify: async () => ({status:'failed',engine:'official',message:'fixture export intentionally stopped'}),
  });
  assert.equal(failure.status,'needs-review');
  assert.equal(failure.sameReplayPoint,false);
  assert.equal(failure.before.screenshot,null);
  assert.equal(failure.after.screenshot,null);
  const html = readFileSync(failure.outputHtml,'utf8');
  assert.match(html,/fixture export intentionally stopped/);
  assert.match(html,/&lt;script&gt;not executable/);
  assert.doesNotMatch(html,/<script>/);
});

test('review rejects action steps and writable baseline assertions before publishing evidence', async t => {
  const {opts, save}=fixture(t);
  save(digest(opts.rp));
  for (const checks of [
    [{action:'click',target:'Open results'}],
    [{action:'expect',target:'Open results',expect:{visualBaseline:'arbitrary.png',saveBaselineIfMissing:true}}],
    [{action:'expect',expect:{hitTarget:true}}],
  ]) {
    await assert.rejects(compareIssuePreview({...opts,checks}), /只读取证的 expect 断言/);
    assert.equal(existsSync(opts.output),false);
  }
});
test('review without successful official export/replay cannot become verified', async t => {
  const {opts, save}=fixture(t);
  save(digest(opts.rp));
  const report=await compareIssuePreview({...opts,checks:[{action:'expect',target:'Open results',expect:{hitTarget:true}}]},{
    verify: async replay=>({status:'failed',engine:'official',total:replay.steps.length,verification:{browserLoaded:false},
      diagnostics:[{code:'E_TEST_HOST',message:'No official host started in this test'}]}),
  });
  assert.equal(report.status,'needs-review');
  assert.equal(report.sameReplayPoint,false);
  assert.equal(report.reviewChecks[0].reproduced,false);
  assert.equal(report.after.screenshot,null);
});
const before = process.env.ZEE_PREVIEW_COMPARE_BEFORE;
const after = process.env.ZEE_PREVIEW_COMPARE_AFTER;
test('official Axure compares matching replay points without modifying either input', {
  skip: !(before && after) && 'requires both ZEE_PREVIEW_COMPARE_BEFORE and ZEE_PREVIEW_COMPARE_AFTER',
}, async t => {
  const {opts, save} = fixture(t, {before, after});
  const beforeHash = digest(opts.rp), afterHash = digest(opts.against);
  save(beforeHash);
  const data = await compareIssuePreview(opts);
  assert.equal(data.status,'completed',JSON.stringify(data));
  assert.equal(data.sameReplayPoint,true);
  assert.equal(data.startPage,page);
  for (const side of [data.before,data.after]) {
    assert.equal(side.engine,'official');
    assert.equal(side.finalPage,page);
    assert.equal(side.replayedSteps,steps.length);
    assert.deepEqual(side.screenshotSize,{width:1024,height:768});
  }
  assert.notEqual(digest(join(opts.output,data.before.screenshot)),digest(join(opts.output,data.after.screenshot)));
  const html = readFileSync(data.outputHtml,'utf8');
  assert.match(html,/before\.png/);
  assert.match(html,/after\.png/);
  await assert.rejects(compareIssuePreview(opts), {code:'EEXIST'});
  assert.equal(digest(opts.rp),beforeHash);
  assert.equal(digest(opts.against),afterHash);
});
