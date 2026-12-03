import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { compareIssuePreview } from '../scripts/preview-compare.mjs';

const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const root = mkdtempSync(join(tmpdir(), 'zee-rp-compare-check-'));
const rp = resolve(process.env.ZEE_PREVIEW_COMPARE_BEFORE ?? join(root, 'stub.rp'));
const against = process.env.ZEE_PREVIEW_COMPARE_AFTER;
const recording = join(root, 'recording.json');
const out = join(root, 'report');
const opts = {rp, recording, against: against ?? join(root, 'another.rp'), output:out};
const note = '回看筛选后的行 <script>not executable</script>';
const page = 'Steps 5-6';
const details = {format:'zee-rp-preview-issue',version:1,sourceHash:'wrong',note,
  replay:{page,viewport:{width:1024,height:768},
    steps:[{action:'click',target:{guid:'5ad4709960bc8040bb644e45a0a9762b'}},
      {action:'wait',ms:300},{action:'expect',expect:{page}}]}};
const save = () => writeFileSync(recording, JSON.stringify(details));

try {
  if (!process.env.ZEE_PREVIEW_COMPARE_BEFORE) writeFileSync(rp, 'stub');
  save();
  await assert.rejects(compareIssuePreview(opts), /不是录制时的 .rp 版本/);
  assert.equal(existsSync(out), false, 'a rejected recording must not create the output folder');
  if (!against || !process.env.ZEE_PREVIEW_COMPARE_BEFORE) {
    console.log('PASS: mismatched recording rejected; set both ZEE_PREVIEW_COMPARE_BEFORE/AFTER to exercise official browser evidence');
  } else {
    const beforeHash = digest(rp), afterHash = digest(against);
    details.sourceHash = beforeHash;
    save();
    await assert.rejects(compareIssuePreview({...opts,against:rp}), /需要是不同于原件/);
    assert.equal(existsSync(out), false);
    const failure = await compareIssuePreview({...opts,output:join(root,'failed')}, {
      verify: async () => ({status:'failed',engine:'official',message:'fixture export intentionally stopped'}),
    });
    assert.equal(failure.status,'needs-review');
    assert.equal(failure.before.screenshot,null);
    assert.match(readFileSync(failure.outputHtml,'utf8'),/fixture export intentionally stopped/);

    const data = await compareIssuePreview(opts);
    assert.equal(data.status,'completed',JSON.stringify(data));
    assert.equal(data.sameReplayPoint,true);
    assert.equal(data.startPage,page);
    for (const side of [data.before,data.after]) {
      assert.equal(side.engine,'official');
      assert.equal(side.finalPage,page);
      assert.equal(side.replayedSteps,details.replay.steps.length);
      assert.deepEqual(side.screenshotSize,{width:1024,height:768});
    }
    assert.notEqual(digest(join(out,data.before.screenshot)),digest(join(out,data.after.screenshot)));
    const html = readFileSync(data.outputHtml,'utf8');
    assert.match(html,/before\.png/);
    assert.match(html,/after\.png/);
    assert.match(html,/&lt;script&gt;not executable/);
    assert.doesNotMatch(html,/<script>/);
    await assert.rejects(compareIssuePreview(opts), {code:'EEXIST'});
    assert.equal(digest(rp),beforeHash);
    assert.equal(digest(against),afterHash);
    console.log('PASS: same Axure replay reaches both final frames, captures distinct PNGs, preserves both RPs and refuses to overwrite.');
  }
} finally {
  rmSync(root,{recursive:true,force:true});
}
