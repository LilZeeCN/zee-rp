import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyOfficialPreview } from './authoring-workflow.mjs';
import { assertNotProtected, assertWritable } from './engine.mjs';
import { replayInput } from './preview-issue.mjs';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const esc = text => String(text ?? '').replace(/[&<>"']/g, ch =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

function pngSize(path) {
  try {
    const b = readFileSync(path);
    if (b.length >= 24 && b.subarray(0, 8).equals(PNG_SIGNATURE) && b.toString('ascii', 12, 16) === 'IHDR') {
      const width = b.readUInt32BE(16), height = b.readUInt32BE(20);
      if (width > 0 && height > 0) return { width, height };
    }
  } catch { /* The browser might not have started; do not advertise an image. */ }
  return null;
}

function readRecording(path) {
  const recordPath = realpathSync(resolve(path));
  assertNotProtected(recordPath);
  const info = statSync(recordPath);
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error('录制记录需要是 1 MB 以内的 JSON 文件。');
  return JSON.parse(readFileSync(recordPath, 'utf8'));
}

function stage(result, imagePath) {
  const screenshotSize = pngSize(imagePath);
  return {
    status: result.status ?? 'failed',
    engine: result.engine ?? null,
    replayedSteps: Number.isInteger(result.passed) ? result.passed : 0,
    totalSteps: Number.isInteger(result.total) ? result.total : null,
    finalPage: result.final?.page || null,
    screenshot: screenshotSize ? basename(imagePath) : null,
    screenshotSize,
    diagnostics: (result.diagnostics ?? (result.screenshotError || result.message
      ? [{code:result.code, message:result.screenshotError ?? result.message}] : [])).slice(0, 8).map(d => ({
      code: d.code ?? null, message: String(d.message ?? '').slice(0, 700),
    })),
  };
}

function viewer(report) {
  function pane(label, side) {
    const page = side.finalPage ? esc(side.finalPage) : '未确认';
    const image = side.screenshot
      ? '<a href="' + esc(side.screenshot) + '" target="_blank" rel="noopener"><img src="' + esc(side.screenshot)
        + '" alt="' + label + '，回放结束时的官方 Axure 预览"></a>'
      : '<div class="empty">没有可用的浏览器截图。</div>';
    const d = side.diagnostics.map(v => '<li>' + esc(v.message || v.code) + '</li>').join('');
    return '<section><h2>' + label + '</h2><p class="meta"><code>' + esc(side.file) + '</code> · 最终页 '
      + page + ' · 步骤 ' + side.replayedSteps + '/' + esc(side.totalSteps ?? '—') + '</p>' + image
      + (d ? '<ul class="meta">' + d + '</ul>' : '') + '</section>';
  }
  const state = report.status === 'verified' ? '改前复现，改后通过指定断言' : report.sameReplayPoint ? '已到达同一复现点' : '未确认到达同一复现点，请先看各自的回放状态';
  const size = report.viewport;
  const review = report.reviewChecks?.map(c =>
    '<li>' + esc(c.label ?? c.target ?? JSON.stringify(c.expect)) + (c.rowIndex===undefined?'':'（第 '+(c.rowIndex+1)+' 行）') + '：改前 ' + esc(c.before) + '；改后 ' + esc(c.after) + '</li>').join('');
  return '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src \'self\' file:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'
    + '<title>zee-rp · 同一操作前后对照</title><style>'
    + '*{box-sizing:border-box}body{margin:0;background:#f5f7fb;color:#18243c;font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}'
    + 'main{width:min(1800px,100%);margin:auto;padding:clamp(16px,4vw,52px)}header{max-width:1000px;margin-bottom:24px}'
    + 'h1,h2,p{margin:0 0 .6em}h1{font-size:clamp(25px,4vw,42px)}h2{font-size:1.25rem}.tag{display:inline-block;background:#e7edfc;color:#224473;border-radius:999px;padding:4px 12px;font-weight:600}'
    + '.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}section{min-width:0;background:white;border:1px solid #dae1ec;border-radius:12px;padding:16px}'
    + 'img{display:block;width:100%;height:auto;border:1px solid #dae1ec;border-radius:6px}a:focus-visible{outline:3px solid #3365bf}.meta,footer{color:#475875;font-size:.88rem;overflow-wrap:anywhere}'
    + '.empty{border:1px dashed #dae1ec;padding:40px 12px;text-align:center}footer{margin-top:18px}blockquote{margin:0 0 .8em;padding:6px 12px;border-left:3px solid #9eb4df;white-space:pre-wrap;overflow-wrap:anywhere}'
    + '@media(max-width:740px){.grid{grid-template-columns:1fr}}'
    + '</style></head><body><main><header><h1>同一操作，改前和改后</h1><p class="tag">' + state + '</p>'
    + (report.note ? '<blockquote>' + esc(report.note) + '</blockquote>' : '')
    + '<p>起始页：<strong>' + esc(report.startPage) + '</strong>　｜　相同记录 · ' + size.width + ' × ' + size.height
    + '</p><p class="meta">截取各自回放结束的画面。回放完成不等于问题已修复；点击图片可查原尺寸。</p>'
    + '</header><div class="grid">' + pane('改前', report.before) + pane('改后', report.after)
    + '</div>' + (review ? '<h2>复检断言</h2><ul>' + review + '</ul>' : '') + '<footer>这份报告由 Axure 官方浏览器预览生成。原始工程未被改写。</footer></main></body></html>\n';
}

const REVIEW_EXPECT = new Set(['text','value','visible','enabled','checked','hitTarget','panelState','width','height','x','y','left','right','top','bottom','page','variables']);
function reviewChecks(value) {
  if (value === undefined) return null;
  const valid = c => c && typeof c === 'object' && !Array.isArray(c) && c.action === 'expect'
    && Object.keys(c).every(key => ['action','target','rowIndex','expect'].includes(key))
    && (c.target === undefined || (typeof c.target === 'string' && !!c.target.trim()))
    && (c.rowIndex === undefined || (Number.isInteger(c.rowIndex) && c.rowIndex >= 0 && c.target))
    && c.expect && typeof c.expect === 'object' && !Array.isArray(c.expect)
    && Object.keys(c.expect).length && Object.keys(c.expect).every(key => REVIEW_EXPECT.has(key))
    && (c.target || Object.keys(c.expect).every(key => key === 'page' || key === 'variables'));
  if (!Array.isArray(value) || value.length < 1 || value.length > 20 || !value.every(valid)) {
    throw new Error('复检需要 1–20 条只读取证的 expect 断言；不得包括操作或写入视觉基线。');
  }
  return value;
}

export async function compareIssuePreview({rp, recording, against, output, live = false, checks} = {}, services = {}) {
  if (!rp || typeof recording !== 'string' || !against) throw new Error('需要原始工程、录制 JSON 和改稿副本。');
  const review = reviewChecks(checks);
  const capture = readRecording(recording);
  // Validate both before touching the output location or opening a browser.
  const beforeInput = replayInput(capture, rp);
  const afterInput = replayInput(capture, rp, {against});
  if (beforeInput.rp === afterInput.rp) throw new Error('改稿副本需要是不同于原件的文件。');
  const inputHashes = [beforeInput.rp, afterInput.rp].map(sha256);
  if (inputHashes[0] !== capture.sourceHash) throw new Error('录制校验后原始文件发生变化，已停止。');
  let directory;
  if (output) {
    directory = resolve(output);
    assertWritable(directory);
    mkdirSync(directory, {mode: 0o700});
    directory = realpathSync(directory);
  } else {
    directory = mkdtempSync(join(tmpdir(), 'zee-preview-compare-'));
    assertWritable(directory);
  }
  const viewport = {...(beforeInput.viewport ?? {width:1280, height:900}), dpr:1};
  const verify = services.verify ?? verifyOfficialPreview;
  const leases = [];
  async function run(side, input) {
    const screenshot = join(directory, side + '.png');
    let result;
    try {
      const replay = {...input, viewport, frame:'viewport', failFast:!review, cwd:directory,
        ...(review ? {steps:[...input.steps,...review], compact:false, stepDetail:'full', noCache:true} : {}),
        proofDirectory:join(directory, side + '-proof'), screenshot};
      result = live
        ? await verify({...replay, retainPreview:handle => leases.push(handle)})
        : await verify(replay);
    } catch (e) {
      result = {status:'failed', total:input.steps.length,
        diagnostics:[{code:e.code ?? 'E_COMPARE_REPLAY', message:e.message}]};
    }
    return { result, summary: {...stage(result, screenshot), file:basename(input.rp)} };
  }
  const closeLive = async () => { await Promise.allSettled(leases.splice(0).map(lease => lease.close())); };
  try {
    const {result: beforeResult, summary:before} = await run('before', beforeInput);
    const {result: afterResult, summary:after} = await run('after', afterInput);
    if ([beforeInput.rp, afterInput.rp].some((path,i) => sha256(path) !== inputHashes[i])) {
      throw new Error('回放期间输入文件发生变化，不能将这些结果视为同一对照。');
    }
    const n = beforeInput.steps.length;
    const results = [beforeResult, afterResult];
    const all = review
      ? results.every(r => r.engine==='official' && r.verification?.officialHtmlExported && r.verification?.browserLoaded
        && !r.errors?.length && beforeInput.steps.every((_, i)=>r.steps?.[i]?.status==='passed'))
      : [before,after].every(s => s.status==='completed' && s.engine==='official' && s.replayedSteps===n);
    const sameReplayPoint = Boolean(all && before.finalPage && before.finalPage===after.finalPage
      && [before,after].every(s => s.screenshotSize?.width===viewport.width && s.screenshotSize?.height===viewport.height));
    // An unavailable widget/browser is not evidence of a reproduced assertion.
    const checked = review?.map(({target,rowIndex,expect},i) => {
      const [a,b] = results.map(r=>r.steps?.[n+i]);
      const beforeStatus = a?.status ?? 'not-run';
      return {target,rowIndex,expect,before:beforeStatus,after:b?.status ?? 'not-run',
        reproduced:beforeStatus==='failed' && a.failures?.some(f=>!['runtime','resolve'].includes(f.field))===true};
    });
    const repairVerified = review && sameReplayPoint && after.status==='completed' && afterResult.verification?.behaviorVerified
      && checked.every(c=>c.after==='passed' && (c.before==='passed' || c.reproduced))
      && checked.some(c=>c.reproduced);
    const status = review ? repairVerified ? 'verified' : 'needs-review' : sameReplayPoint ? 'completed' : 'needs-review';
    const report = {status,sameReplayPoint,
      startPage:beforeInput.page, viewport, note:typeof capture.note==='string'?capture.note.slice(0,1600):null,
      before,after,sourceSha256:{before:inputHashes[0],after:inputHashes[1]},
      ...(review?{reviewChecks:checked}:{}),
      scope:review?'只证明同一录制终点的指定断言；视觉优劣仍须看图。':'这是同一录制的回放证据，不会自动判定问题是否修复。'};
    const outputHtml = join(directory, 'index.html');
    writeFileSync(join(directory, 'comparison.json'), JSON.stringify(report,null,2)+'\n', {flag:'wx',mode:0o600});
    writeFileSync(outputHtml, viewer(report), {flag:'wx',mode:0o600});
    return {...report, directory, outputHtml, ...(live?{liveWindows:leases.length,closeLive}:{})};
  } catch (e) {
    await closeLive();
    throw e;
  }
}

// The scene reaches a specific moment before independent acceptance checks run.
export async function reviewOfficialPreview({ before, after, scene, output }, verify = verifyOfficialPreview) {
  const paths = [before, after].map(value => realpathSync(resolve(value)));
  for (const path of paths) assertNotProtected(path);
  if (paths[0] === paths[1]) throw new Error('初稿和改稿需要不同的官方 HTML 目录。');
  const { page, viewport, steps = [], checks, note } = scene;
  if (typeof page !== 'string' || !Number.isInteger(viewport?.width) || !Number.isInteger(viewport?.height)
      || viewport.width < 1 || viewport.height < 1 || !Array.isArray(steps) || !Array.isArray(checks) || !checks.length
      || checks.some(check => check.action !== 'expect' || !check.expect || Object.keys(check.expect).length === 0)) {
    throw new Error('提供起始页、视口、回放步骤及至少一条 expect 复检断言。');
  }
  const directory = resolve(output);
  assertWritable(directory);
  mkdirSync(directory, { mode: 0o700 });
  const readouts = [];
  const sides = [];
  for (const [index, side] of ['before','after'].entries()) {
    const screenshot = join(directory, side + '.png');
    let result;
    try {
      result = await verify({ html: paths[index], page, viewport: {...viewport, dpr:1}, engine:'official',
        steps:[...steps,...checks], frame:'viewport', failFast:false, screenshot, proofDirectory:false, cwd:directory });
    } catch (error) {
      result = { status:'failed', diagnostics:[{code:error.code ?? 'E_REVIEW_REPLAY',message:error.message}] };
    }
    writeFileSync(join(directory, side + '-replay.json'), JSON.stringify(result,null,2)+'\n', {flag:'wx'});
    readouts.push(result);
    sides.push({...stage(result,screenshot),file:basename(paths[index])});
  }
  const [initial, repaired] = sides;
  const sameReplayPoint = Boolean(initial.finalPage && initial.finalPage === repaired.finalPage
    && sides.every(side => side.engine === 'official' && side.screenshotSize?.width === viewport.width && side.screenshotSize?.height === viewport.height)
    && readouts.every(result => result.verification?.browserLoaded &&
      steps.every((_, i) => result.steps?.[i]?.status === 'passed')));
  const reviewChecks = checks.map((check,i) => {
    const [before,after] = readouts.map(result => result.steps?.[steps.length+i]?.status ?? 'not-run');
    return {label:check.target ?? JSON.stringify(check.expect), expect:check.expect, before, after};
  });
  const reproduced = reviewChecks.some(check => check.before === 'failed');
  const verified = sameReplayPoint && reproduced && repaired.status === 'completed' && reviewChecks.every(check => check.after === 'passed');
  const report = {
    status:verified ? 'verified' : 'needs-review',
    sameReplayPoint,startPage:page,viewport,note,
    before:initial,after:repaired,reviewChecks,
    scope:'只验证这些断言。视觉质量仍由审查者根据同一复现点的截图判断。',
  };
  const outputHtml = join(directory,'index.html');
  writeFileSync(join(directory,'comparison.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  writeFileSync(outputHtml,viewer(report),{flag:'wx'});
  return {...report,outputHtml};
}

export async function runPreviewReviewCli(argv) {
  const usage='zee-rp preview-review <初稿 HTML 目录> <改稿 HTML 目录> <复检场景.json> <新证据目录>';
  if (!argv.length || argv[0] === '--help') { console.log(usage); return; }
  if (argv.length !== 4) throw new Error(usage);
  const [before,after,scenePath,output] = argv;
  const report = await reviewOfficialPreview({before,after,scene:readRecording(scenePath),output});
  console.log(JSON.stringify(report,null,2));
  if (report.status !== 'verified') process.exitCode=1;
}

export async function runPreviewCompareCli(argv) {
  const usage = 'zee-rp preview-compare <原始.rp> <录制.json> <改稿.rp> [--out <新目录>] [--checks <只读断言.json>] [--live]';
  if (!argv.length || ['--help','-h'].includes(argv[0])) { console.log(usage); return; }
  if (argv.length < 3 || argv.slice(0,3).some(x=>x.startsWith('--'))) throw new Error(usage);
  const [rp, recording, against, ...flags] = argv;
  let output, checks, live = false;
  for (let i=0;i<flags.length;i++) {
    if (flags[i]==='--out' && !output && flags[i+1] && !flags[i+1].startsWith('--')) output=flags[++i];
    else if (flags[i]==='--checks' && checks===undefined && flags[i+1] && !flags[i+1].startsWith('--')) checks=readRecording(flags[++i]);
    else if (flags[i]==='--live'&&!live) live=true;
    else throw new Error(usage);
  }
  const {closeLive,...report} = await compareIssuePreview({rp,recording,against,output,checks,live});
  console.log('对照页：'+report.outputHtml);
  console.log(JSON.stringify(report,null,2));
  if (report.status!=='completed' && report.status!=='verified') process.exitCode=1;
  if (closeLive && report.liveWindows) {
    console.log(report.liveWindows + ' 个官方预览窗口已停在回放结束位置，可继续操作；按 Ctrl+C 关闭。');
    await new Promise(ok=>{
      const stop=()=>{process.off('SIGINT',stop);process.off('SIGTERM',stop);closeLive().then(ok);};
      process.once('SIGINT',stop);process.once('SIGTERM',stop);
    });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runPreviewCompareCli(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1;});
}
