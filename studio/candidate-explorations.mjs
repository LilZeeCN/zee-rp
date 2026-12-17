import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pythonInvocation } from '../scripts/python.mjs';
import { StudioDocumentStore } from './commands.mjs';
import { buildNodeIndex, canonicalJson, nodeEvents, sha256 } from './document.mjs';
import { StudioRuntimeSession } from './runtime.mjs';
import { resolveDocumentScene } from './scene-resolver.mjs';
import { runInteractionSteps, countScenarioAssertions } from './scenario-executors.mjs';
import { reviewDesign } from './design-review.mjs';
import { DESIGN_AXES } from './design-craft.mjs';
import { checkRenderRelations, checkRelationDeclarations } from './render-relations.mjs';
import { readingDirections } from './reading-directions.mjs';

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
function copyDirectory(source, target) {
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    if (entry.isDirectory()) copyDirectory(from, to);
    else if (entry.isFile()) copyFileSync(from, to);
  }
}
function semanticContract(doc, pageId) {
  const entries = [...new Set(buildNodeIndex(doc).byScopedId.values())].filter(e => e.pageId === pageId);
  const visible = new Map(resolveDocumentScene(doc).pages.find(p => p.id === pageId).nodes.map(n => [n.scopedId, n.visible]));
  const immutable=['text','title','body','label','src','value','placeholder','content','spans','options','rows','data','checked','selected','selectedIndex','selectedIndices','multiline','readOnly','disabled','props','overrides'];
  return new Map(entries.filter(e=>immutable.some(k=>e.node[k]!==undefined)||nodeEvents(e.node)||e.node.type==='dynamic-panel')
    .map(({ scopedId, node }) => [scopedId, {
      content: Object.fromEntries(immutable.filter(k=>node[k]!==undefined).map(k=>[k,node[k]])),
      events: nodeEvents(node), visible: visible.get(scopedId) ?? (node.visible !== false && node.hidden !== true),
      states: node.states?.map(s => s.id) || null, activeState: node.activeState || null,
    }]));
}
function verifyPreserved(before, after, { content = true, interactions = true } = {}) {
  const errors = [];
  for (const [id, previous] of before) {
    const next = after.get(id);
    if (!next) { errors.push({ nodeId: id, issue: 'required-node-removed' }); continue; }
    if (content && canonicalJson(previous.content) !== canonicalJson(next.content)) errors.push({ nodeId: id, issue: 'content-changed' });
    if (interactions && canonicalJson([previous.events, previous.visible, previous.states, previous.activeState]) !== canonicalJson([next.events, next.visible, next.states, next.activeState])) errors.push({ nodeId: id, issue: 'behavior-changed' });
  }
  return errors;
}
async function runtimeScreenshot(page, targetPath) {
  await page.evaluate(`(async () => {
    const a=window.__STUDIO_APP__; a.setPanZoom(-20,0,1);
    await document.fonts.ready;
    await Promise.all([...document.querySelectorAll('#screen-root img')].map(img => img.decode()));
    await new Promise(r=>requestAnimationFrame(r));
    document.body.classList.add('studio-capture');
  })()`);
  try {
    const rect = await page.evaluate(`(() => {const r=document.querySelector('#screen-root').closest('.artboard-wrapper').querySelector('.artboard-outer').getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};})()`);
    const png = await page.screenshot({ clip: { ...rect, scale: 1 } });
    writeFileSync(targetPath, png);
    return { path: targetPath, sha256: sha256(png) };
  } finally { await page.evaluate(`document.body.classList.remove('studio-capture')`); }
}

// AI authors arbitrary command trees. The server isolates, renders and checks them.
export async function previewCandidates(studio, { pageId, baseRevision, candidates, states = [], preserve = {}, includeBaseline = false, directionBasis = null }) {
  if (baseRevision !== studio.store.appliedRevision) fail('E_STALE_EXPLORATION', '探索必须基于当前 baseRevision');
  if (!studio.scene.pages.some(p => p.id === pageId)) fail('E_PAGE_NOT_FOUND', `页面不存在：${pageId}`);
  if (!Array.isArray(candidates) || candidates.length < (includeBaseline ? 0 : 1) || candidates.length > (includeBaseline ? 3 : 4)) fail('E_CANDIDATES', 'candidates 需要1–4个由 AI 编写的候选');
  if (!Array.isArray(states) || states.length > 6) fail('E_EXPLORATION_STATES', '最多选择6个要实际验证和截图的状态');
  const stateIds = new Set();
  for (const state of states) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(state?.id || '') || stateIds.has(state.id)) fail('E_EXPLORATION_STATES', '状态需要唯一安全 id');
    stateIds.add(state.id);
    checkRelationDeclarations(state.relations ?? []);
    if(state.id==='initial' && state.steps?.some(s=>s.action!=='expect'&&s.action!=='assert')) fail('E_EXPLORATION_INITIAL','initial 状态只能是动作前的断言。');
    // 与 studio_scenario 同口径：零断言/零操作在入口拒绝，不先跑完像素审计再在帧里失败。
    if (!Array.isArray(state.steps) || !state.steps.length) fail('E_SCENARIO_ACTIONS_REQUIRED', `状态 ${state.id} 尚未提供可重放的用户操作；请补充 click/input/fill/expect 步骤`);
    if (!countScenarioAssertions(state.steps)) fail('E_SCENARIO_ASSERTIONS_REQUIRED', `状态 ${state.id} 没有任何断言，不能认证为通过；请为 expect 增加页面、变量、可见文字、面板状态或数据集断言`);
  }
  const allowEmptyCommands = states.length > 0 || includeBaseline;
  const ids = new Set();
  for (const candidate of candidates) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(candidate.id || '') || ids.has(candidate.id) || !Array.isArray(candidate.commands) || (!allowEmptyCommands && !candidate.commands.length)) fail('E_CANDIDATES', '候选需要唯一安全 id 和非空 commands');
    ids.add(candidate.id);
    if(candidate.designIntent !== undefined){
      const intent=candidate.designIntent;
      if(!intent||typeof intent!=='object'||Array.isArray(intent)||Object.keys(intent).some(key=>!['reason','tradeoff','axes'].includes(key))||['reason','tradeoff'].some(key=>typeof intent[key]!=='string'||!intent[key].trim()||intent[key].length>1000)||!Array.isArray(intent.axes)||!intent.axes.length||intent.axes.length>6||new Set(intent.axes).size!==intent.axes.length||intent.axes.some(axis=>!DESIGN_AXES.includes(axis)))fail('E_CANDIDATE_INTENT','designIntent需要reason、tradeoff和不重复的有效axes；这是调用者的设计理由，不是自动验证结论');
    }
  }
  const source = structuredClone(studio.store.doc), sourceHash = source.contentHash;
  const baseContract = semanticContract(source, pageId);
  const explorationId = randomUUID(), dir = join(studio.projectDir, 'design-explorations', explorationId);
  mkdirSync(dir, { recursive: true });
  const results = [], columns = [], seenRendered = new Map();
  const actualCandidates = includeBaseline ? [{id:'baseline',label:'当前首稿',commands:[]},...candidates] : candidates;
  const renderStates = !states.length ? [{id:'initial',steps:[{action:'expect',expect:{page:pageId}}]}]
    : includeBaseline && !states.some(s=>s.id==='initial') ? [{id:'initial',steps:[{action:'expect',expect:{page:pageId}}]},...states] : states;
  for (const candidate of actualCandidates) {
    const store = new StudioDocumentStore(source);
    await studio.operationProgress?.('rendering-candidate',{candidateId:candidate.id});
    const applied = candidate.commands.length
      ? store.applyTransaction({ baseRevision, idempotencyKey: `candidate-${candidate.id}`, pageId, commands: candidate.commands })
      : { ok: true, transitiveImpact: { affectedPageIds: [] } };
    const result = { id: candidate.id, label: candidate.label || candidate.id, ...(candidate.designIntent?{designIntent:{...structuredClone(candidate.designIntent),source:directionBasis?'authored-structure-search':'caller-provided',userAccepted:false}}:{}),status: 'rejected', frames: [] };
    results.push(result);
    if (!applied.ok) { result.error = { code: applied.code, message: applied.message }; continue; }
    const errors = verifyPreserved(baseContract, semanticContract(store.doc, pageId), preserve);
    if (canonicalJson(source.variables) !== canonicalJson(store.doc.variables) || canonicalJson(source.datasets) !== canonicalJson(store.doc.datasets)) errors.push({ issue: 'runtime-data-changed' });
    if (applied.transitiveImpact.affectedPageIds.some(id => id !== pageId)) errors.push({ issue: 'other-page-changed' });
    if (errors.length) { result.error = { code: 'E_CANDIDATE_PRESERVATION', details: errors }; continue; }
    const projectDir = join(dir, candidate.id); mkdirSync(projectDir, { recursive: true });
    for (const assetDir of ['assets', 'fonts']) if (existsSync(join(studio.projectDir, assetDir))) copyDirectory(join(studio.projectDir, assetDir), join(projectDir, assetDir));
    writeFileSync(join(projectDir, 'document.json'), JSON.stringify(store.doc));
    const { startStudioServer } = await import('./server.mjs');
    let sandbox;
    try {
      ({ studio: sandbox } = await startStudioServer({ projectDir, port: 0 }));
      const review = await reviewDesign(sandbox, { pageId, baseRevision: sandbox.store.appliedRevision });
      result.findings = { hard: review.findings.filter(f => f.severity === 'error'), advisory: review.findings.filter(f => f.severity !== 'error') };
      result.initialContrastSource = review.designMetrics.metrics.contrast.source;
      const page = await sandbox.ensureManagedBrowserPage();
      result.initialImage = { path:review.screenshot.outPath,sha256:review.screenshot.sha256 };
      result.designAssessment = review.assessment;
      let verified = true;
      for (let index = 0; index < renderStates.length; index++) {
        const state = renderStates[index];
        await studio.operationProgress?.('checking-state',{candidateId:candidate.id,stateId:state.id});
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(state.id || '')) fail('E_EXPLORATION_STATES', '状态需要安全 id');
        const runtime = new StudioRuntimeSession(sandbox.store.doc); runtime.reset(pageId);
        const semantic = runtime.runScenario(state.steps || []);
        if (!semantic.ok) { writeFileSync(join(projectDir, `state-${index}-semantic.json`), JSON.stringify(semantic)); result.frames.push({ id: state.id, status: 'failed', layer: 'semantic', code: semantic.code, detailsPath: join(projectDir, `state-${index}-semantic.json`) }); verified = false; continue; }
        const browser = await runInteractionSteps(page, sandbox.store.doc, state.steps, {
          layer:'browser',startPageId:pageId,includeGeometry:Boolean(state.relations?.length),
        });
        if (!browser.passed) {
          const detailsPath=join(projectDir,`state-${index}-browser.json`);
          writeFileSync(detailsPath,JSON.stringify(browser));
          let frame={};
          try { frame=await runtimeScreenshot(page,join(projectDir,`state-${index}-failed.png`)); } catch {}
          result.frames.push({id:state.id,status:'failed',layer:'browser',code:browser.code??'E_BROWSER_ASSERTION',detailsPath,...frame});
          verified=false;continue;
        }
        const relations=checkRenderRelations(state.relations||[],browser.history.at(-1)?.actual?.widgets);
        const relationsPassed=relations.every(r=>r.passed);
        if(!relationsPassed) verified=false;
        const shot = await runtimeScreenshot(page, join(projectDir, `state-${index}.png`));
        const layoutIssueCount = browser.runtimeLayoutAudit?.issueCount ?? 0;
        result.frames.push({
          id: state.id,
          ...(state.label ? { label: state.label } : {}),
          status: relationsPassed ? 'passed' : 'failed',
          ...(!relationsPassed ? {code:'E_SCENARIO_RENDER_RELATION'} : {}),
          ...shot,
          ...(relations.length ? {relations,basis:'Chrome DOM bounds of visible widgets; not a general visual-quality test'} : {}),
          assertionCount: browser.assertionCount,
          verification: 'real-browser-pointer',
          layoutIssueCount,
          ...(layoutIssueCount ? { layoutIssues: browser.runtimeLayoutAudit.issues } : {}),
        });
      }
      result.projectDir = projectDir;
      result.status = verified ? 'rendered' : 'failed';
      const frameKey = canonicalJson(result.frames.map(f=>[f.id,f.status,f.sha256]));
      if(verified && result.frames.every(f=>f.sha256)){
        if(seenRendered.has(frameKey)) result.samePixelsAs=seenRendered.get(frameKey);
        else seenRendered.set(frameKey,candidate.id);
      }
      const coversFirstAndAction = renderStates.some(s=>s.id==='initial'||s.steps.every(x=>['expect','assert'].includes(x.action)))
        && renderStates.some(s=>s.steps.some(x=>['click','input'].includes(x.action)));
      const missingTransition=Boolean(directionBasis?.action?.length)&&!coversFirstAndAction;
      const hasRuntimeLayoutIssue = result.frames.some(f=>(f.layoutIssueCount??0)>0);
      result.selectionEvidence={ status:!verified||result.findings.hard.length||hasRuntimeLayoutIssue?'failed':result.samePixelsAs?'duplicate'
        :missingTransition?'missing-transition-evidence':'awaiting-review',
        firstAndActionCovered:coversFirstAndAction, taskRelations:result.frames.reduce((n,f)=>n+(f.relations?.length??0),0),
        userAccepted:false };
      if (verified && !result.findings.hard.length && !result.samePixelsAs && !missingTransition && !hasRuntimeLayoutIssue && candidate.commands.length)
        result.applyWith = { baseRevision, idempotencyKey: `apply-${explorationId}-${candidate.id}`, pageId, commands: candidate.commands };
      const frames = result.frames.filter(f => f.path);
      if (frames.length) columns.push({ label: result.label, frames: result.frames });
    } catch (error) { result.error = { code: error.code || 'E_CANDIDATE_RENDER', message: error.message }; result.status = 'failed'; }
    finally { await sandbox?.stop(); }
  }
  if (studio.store.appliedRevision !== baseRevision || studio.store.doc.contentHash !== sourceHash) fail('E_STALE_EXPLORATION', '探索期间源工程已变化，候选不能作为当前版本证据');
  let contactSheet = null, mcpImages = [];
  if (columns.length) {
    await studio.operationProgress?.('building-contact-sheet');
    const manifestPath = join(dir, 'contact-sheet.json'), path = join(dir, 'contact-sheet.png');
    writeFileSync(manifestPath, JSON.stringify({ columns }));
    const invocation = pythonInvocation([join(dirname(fileURLToPath(import.meta.url)), 'contact-sheet.py'), manifestPath, path]);
    execFileSync(invocation.command, invocation.args, { timeout: 30000 });
    const bytes = readFileSync(path); contactSheet = { path, sha256: sha256(bytes) }; mcpImages = [{ mimeType: 'image/png', data: bytes.toString('base64') }];
  }
  const result = { ok: true, explorationId, pageId, baseRevision, contentHash: sourceHash, candidates: results, contactSheet,
    basis: directionBasis ? 'editable region reordering and reparenting; real browser states; no automatic aesthetic rank' : 'AI-authored arbitrary commands; initial pixel review and real browser state replays',
    ...(directionBasis ? {directionBasis} : {}),
    selection: '候选按提交顺序展示，由看图的 AI 或用户选择；不以审美分自动代选。' };
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2));
  return { ...result, mcpImages };
}

export async function exploreStudio(studio, input){
  const {candidates,axes,exploreMode}=input;
  const pageId=input.pageId||studio.store.doc.pages[0]?.id;
  const baseRevision=input.baseRevision??studio.store.appliedRevision;
  if(baseRevision!==studio.store.appliedRevision) fail('E_STALE_EXPLORATION','探索必须基于当前 baseRevision');
  if(candidates) return previewCandidates(studio,{...input,pageId,baseRevision});
  if(exploreMode==='states' && !input.states?.length) fail('E_EXPLORATION_STATES','states 模式需要要验证的状态。');
  if(exploreMode==='parameters'||axes&&Object.keys(axes).length){
    const {exploreVariants}=await import('./explore.mjs');
    return {...exploreVariants(studio.store.doc,{pageId,axes:axes??{},limit:Math.max(2,Math.min(40,Number(input.limit)||12))}),
      explorationKind:'parameter-tuning',userAccepted:false};
  }
  const directions=readingDirections(studio.store.doc,studio.scene,pageId);
  if(!directions.candidates.length && !(input.states?.length)) return {
    ok:true,ready:false,explorationKind:'reading-structure',pageId,baseRevision,candidates:[],
    code:'W_NO_DISTINCT_READING_DIRECTIONS',...directions,
  };
  return {...await previewCandidates(studio,{...input,pageId,baseRevision,
    candidates:directions.candidates.slice(0,Math.max(2,Math.min(3,Number(input.limit)||3))),includeBaseline:true,
    directionBasis:{regionId:directions.regionId??null,...(directions.basis??{}),reason:directions.reason}}),
    ready:directions.candidates.length>0,explorationKind:'reading-structure'};
}
