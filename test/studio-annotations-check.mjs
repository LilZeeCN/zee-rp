import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { startStudioServer } from '../studio/server.mjs';
import { launchChrome } from '../studio/cdp.mjs';
import { requestFor, parseStreamEvent } from '../studio/review-agents.mjs';
import { CodexSession } from '../studio/codex-session.mjs';

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-review-'));
  const options = {
    projectDir: join(dir, 'project'),
    sourcePath: resolve('examples/studio/qiyu-field-notes/source.json'),
    port: 0,
  };
  const { studio } = await startStudioServer(options);
  t.after(async () => {
    await studio.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const version = () => ({ baseRevision: studio.store.appliedRevision, contentHash: studio.store.doc.contentHash });
  const api = (action, fields = {}) => studio.annotations.handle({ action, ...fields }, { browser: true });
  const add = async () =>
    (await api('create', { ...version(), pageId: 'home', nodeIds: ['home_title'], text: '标题改成「遇见翠鸟」' })).note.id;
  return { studio, version, api, add, options };
}
const commands = [{ type: 'setText', nodeId: 'home/home_title', text: '遇见翠鸟' }];
test('persisted proposals are scoped and invalidated if the source changes', async (t) => {
  const { studio, version, api, add, options } = await setup(t);
  const id = await add(),
    initial = version();
  const request = { id, ...initial, commands };
  await assert.rejects(
    api('propose', { ...request, commands: [...commands, { ...commands[0], nodeId: 'home/home_sub' }] }),
    { code: 'E_SELECTION_SCOPE' },
  );
  await assert.rejects(api('propose', { ...request, commands: [{ type: 'setToken' }] }), { code: 'E_ANNOTATION_COMMAND' });
  const p = await api('propose', request);
  assert.deepEqual(version(), initial);
  await studio.close();
  const { studio: s } = await startStudioServer({ ...options, sourcePath: null });
  try {
    const call = (action, fields) => s.annotations.handle({ action, id, ...fields }, { browser: true });
    assert.equal((await call('detail')).note.proposalId, p.note.proposalId);
    await assert.rejects(call('accept', { proposalId: 'replaced' }), { code: 'E_PROPOSAL_CHANGED' });
    const res = await fetch(s.url + '/api/commands', {
      method: 'POST',
      body: JSON.stringify({ ...initial, commands: [{ ...commands[0], text: '人工新稿' }] }),
    });
    assert((await res.json()).ok);
    await assert.rejects(call('accept', { proposalId: p.note.proposalId }), { code: 'E_STALE_REVISION' });
    assert.equal(s.store.appliedRevision, 2);
    await assert.rejects(
      call('rebase', { proposalId: p.note.proposalId, baseRevision: 2, contentHash: s.store.doc.contentHash }),
      { code: 'E_PROPOSAL_CHANGED' },
    );
    await call('refresh', { baseRevision: 2, contentHash: s.store.doc.contentHash });
    assert.equal((await call('detail')).page, undefined);
    await call('discard');
    assert.equal(s.store.appliedRevision, 2);
  } finally {
    await s.close();
  }
});
test('annotation API only allows same-origin UI approval and project-bound replies', async (t) => {
  const { studio, api, add } = await setup(t);
  const id = await add();
  const post = (origin, role, action) =>
    fetch(studio.url + '/api/annotations', {
      method: 'POST',
      headers: { ...(origin ? { origin } : {}), 'x-studio-review': role },
      body: JSON.stringify({ id, action }),
    });
  assert.equal((await post('https://example.org', 'browser', 'list')).status, 403);
  assert.equal((await post(null, 'browser', 'submit')).status, 403);
  assert.equal((await post(null, 'mcp', 'accept')).status, 400);
  assert.equal((await post(null, 'mcp', 'submit')).status, 400);
  assert.equal((await post(studio.url, 'browser', 'list')).status, 400);
  await api('claim', { id, agent: 'Agent A' });
  await assert.rejects(studio.annotations.handle({ action: 'reply', id, message: 'not mine', agent: 'Agent B' }), {
    code: 'E_ANNOTATION_BUSY',
  });
  await api('cancel', { id });
  await api('reply', { id, message: '改成绿色' });
  assert.equal((await api('detail', { id })).messages[0].text, '改成绿色');
});
test('real Chrome pin → fresh stdio MCP proposal → compare, accept and undo', async (t) => {
  const { studio, version } = await setup(t);
  const chrome = await launchChrome({ headless: true, width: 1440, height: 1050, dpr: 1 });
  const client = new Client({ name: 'review-smoke', version: '1.0.0' });
  t.after(async () => {
    await client.close();
    await chrome.close();
  });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [resolve('bin/mcp.mjs')], stderr: 'pipe' }),
  );
  const call = async (note) => {
    const response = await client.callTool({
      name: 'studio_operations',
      arguments: { url: studio.url, action: 'annotations', note },
    });
    const data = JSON.parse(response.content[0].text);
    assert.equal(data.ok, true, JSON.stringify(data).slice(0, 400));
    if (note.action === 'read') {
      const shot = response.content.find((c) => c.type === 'image');
      assert(shot);
      if (process.env.STUDIO_REVIEW_SHOTS)
        writeFileSync(join(process.env.STUDIO_REVIEW_SHOTS, 'selection.png'), Buffer.from(shot.data, 'base64'));
    }
    return data;
  };
  const p = await chrome.openPage(studio.url + '?renderer=dom');
  const wait = (expr) => p.waitForFunction(expr, { timeoutMs: 7000 });
  const point = (sel) =>
    p.evaluate(
      '(()=>{const el=document.querySelector(' +
        JSON.stringify(sel) +
        ');if(!el) throw Error("missing "+' +
        JSON.stringify(sel) +
        '); el.scrollIntoView({block:"nearest"});const r=el.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()',
    );
  const click = async (sel) => p.mouseClick(...(await point(sel)));
  const snap = async (name) => {
    if (process.env.STUDIO_REVIEW_SHOTS)
      writeFileSync(join(process.env.STUDIO_REVIEW_SHOTS, name + '.png'), await p.screenshot());
  };
  const key = (key, code, modifiers = 0) => p.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers });
  try {
    await wait('!!window.__STUDIO_STATE__?.refreshReview && !!document.getElementById("note-provider")');
    await click('#btn-zoom-fit');
    await key('c', 'KeyC');
    await wait('window.__STUDIO_STATE__.tool==="comment"');
    await click('#screen-root [data-node-id=home_title]');
    await wait('document.activeElement.id==="note-input"');
    await p.send('Input.insertText', { text: '改成「遇见翠鸟」，用深绿色，保留原来的字号。' });
    await snap('compose');
    await wait('!document.getElementById("note-provider").disabled');
    await click('[data-note=save]');
    await wait('document.querySelector(".pin") && document.querySelector("[data-note=resolve]")');
    const [note] = (await call({ action: 'list' })).notes;
    const { id } = note;
    const packet = (await call({ action: 'read', id })).packet;
    assert.equal(packet.writable[0].nodeId, 'home/home_title');
    await call({ action: 'claim', id, agent: 'MCP' });
    await call({
      action: 'propose',
      id,
      baseRevision: version().baseRevision,
      agent: 'MCP',
      commands: [...commands, { type: 'setProperties', nodeId: 'home/home_title', properties: { color: '#166534' } }],
      message: '标题改为「遇见翠鸟」，保留字号。',
    });
    await wait('!!document.querySelector("[data-note=accept]") && !document.getElementById("proposal-layer").hidden');
    assert.equal(studio.store.appliedRevision, 1);
    assert.match(await p.evaluate('document.getElementById("proposal-layer").innerText'), /遇见翠鸟/);
    await snap('proposal');
    await click('[data-note=before]');
    await wait('document.getElementById("proposal-layer").hidden');
    await click('[data-note=ghost]');
    await wait('document.getElementById("proposal-layer").style.opacity==="0.52"');
    await click('[data-note=after]');
    await click('[data-note=accept]');
    await wait('window.__STUDIO_RENDERED_REVISION__===2');
    const title = 'document.querySelector("#screen-root [data-node-id=home_title]").textContent.trim()';
    assert.equal(await p.evaluate(title), '遇见翠鸟');
    await key('z', 'KeyZ', 4);
    await wait('window.__STUDIO_RENDERED_REVISION__===3');
    assert.equal(await p.evaluate(title), '水边那一道蓝光');
    await click('[data-note=inbox]');
    await click('[data-note=mark]');
    const [x, y] = await point('#screen-root [data-node-id=home_title]');
    await p.mouseDrag(x - 130, y - 45, x + 125, y + 50);
    await wait('document.activeElement.id==="note-input"');
    await p.send('Input.insertText', { text: '调整间距' });
    await click('[data-note=save]');
    await wait('document.querySelector("[data-note=resolve]")');
    const [region] = (await call({ action: 'list' })).notes;
    assert.equal(region.anchor.kind, 'region');
    assert(region.nodeIds.includes('home/home_title'));
    await call({ action: 'reply', id: region.id, message: '稍后处理' });
    await call({ action: 'resolve', id: region.id });
    assert.equal((await call({ action: 'list' })).notes.length, 0);
    await click('[data-note=inbox]');
    await click('[data-note=mark]');
    // The prior region and inbox changes can alter the mounted canvas view.
    await wait('window.__STUDIO_STATE__.tool==="comment"');
    const [arrowX, arrowY] = await point('#screen-root [data-node-id=home_title]');
    const send = (type, x, y) =>
      p.send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: 'left',
        buttons: type === 'mouseReleased' ? 0 : 1,
        modifiers: 8,
        clickCount: 1,
      });
    await send('mousePressed', arrowX, arrowY);
    await send('mouseMoved', arrowX + 100, arrowY - 120);
    await send('mouseReleased', arrowX + 100, arrowY - 120);
    await wait('document.activeElement.id==="note-input"');
    await p.send('Input.insertText', { text: '移动到箭头所指位置' });
    await click('[data-note=save]');
    await wait('document.querySelector("[data-note=resolve]")');
    const [arrow] = (await call({ action: 'list' })).notes;
    assert.equal(arrow.anchor.kind, 'arrow');
    const position = (await studio.annotations.handle({ action: 'read', id: arrow.id, includeImage: false })).packet;
    assert(position.to.x > position.from.x && position.to.y < position.from.y);
    await click('[data-note=chat]');
    await click('#note-input');
    await p.send('Input.insertText', { text: '整个页面主标题是什么？' });
    await click('[data-note=save]');
    await wait('document.querySelector("[data-note=resolve]")');
    const [chat] = (await call({ action: 'list' })).notes;
    assert.equal(chat.anchor.kind, 'chat');
    const context = (await studio.annotations.handle({ action: 'read', id: chat.id, includeImage: false })).packet;
    assert(context.descendants.some((d) => d.nodeId === 'home/home_title'));
    await click('[data-note=inbox]');
    await wait('document.querySelectorAll("[data-check]").length===2');
    await click('[data-check]');
    const controls = await p.evaluate(`({
      checked: document.querySelectorAll('[data-check]:checked').length,
      selectedProvider: document.getElementById('note-provider').value,
      batch: document.querySelector('[data-note=batch]')?.innerText ?? null,
      copy: document.querySelector('[data-note=copy]')?.innerText ?? null
    })`);
    assert.equal(controls.checked, 1, 'selected pending note must remain selected');
    assert.match(controls.copy, /复制给已有对话/);
    const provider = studio.annotations.agents.list().find(a => a.id === controls.selectedProvider);
    if (provider?.installed) assert.match(controls.batch, /处理所选 · 1/);
    else assert.equal(controls.batch, null, 'unavailable providers only expose the manual handoff');

    assert.equal(studio.store.appliedRevision, 3);
    assert.deepEqual(p.scriptErrors, []);
  } catch (e) {
    await snap('failure');
    console.log(
      p.scriptErrors,
      await p.evaluate(
        '({toast:window.__STUDIO_LAST_TOAST__,html:document.getElementById("review-panel").innerText.slice(-300)})',
      ),
    );
    throw e;
  }
});

test('re-preview requires both an unchanged target and a fresh human decision', async (t) => {
  const { studio, version, api, add } = await setup(t);
  const id = await add();
  const other = (await api('create', { ...version(), pageId: 'home', nodeIds: ['home_sub'], text: '更新说明' })).note.id;
  const first = await api('propose', { ...version(), id, commands });
  const stale = await api('propose', {
    ...version(),
    id: other,
    commands: [{ ...commands[0], nodeId: 'home/home_sub', text: '冬日湿地' }],
  });
  await api('accept', { id, proposalId: first.note.proposalId });
  const recheck = await api('rebase', { ...version(), id: other, proposalId: stale.note.proposalId });
  assert.notEqual(recheck.note.proposalId, stale.note.proposalId);
  assert.equal(studio.store.appliedRevision, 2);
  await assert.rejects(api('accept', { id: other, proposalId: stale.note.proposalId }), { code: 'E_PROPOSAL_CHANGED' });
  await api('accept', { id: other, proposalId: recheck.note.proposalId });
  assert.equal(studio.store.appliedRevision, 3);
  assert.match(JSON.stringify(studio.store.doc), /冬日湿地/);
});
test('queued, cancelled and late model turns cannot write to another project (simulated runner)', async (t) => {
  const { studio, api, add, version, options } = await setup(t);
  const review = studio.annotations,
    ids = [await add(), await add(), await add()];
  const jobs = [];
  review.agents.ready=(id)=>review.agents.describe(id);
  review.agents.run=(_id,args)=>new Promise((resolve) => jobs.push({ ...args, resolve }));
  const wait = async (fn) => {
    const end = Date.now() + 15000;
    while (!fn()) {
      assert(Date.now() < end, 'wait for model queue');
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  await api('submit', { ids });
  await wait(() => jobs.length === 1);
  assert.deepEqual(review.queue, ids.slice(1));
  await api('cancel', { id: ids[1] });
  await api('cancel', { id: ids[0] });
  assert(jobs[0].signal.aborted);
  jobs[0].resolve({ reply: 'late', commands });
  await wait(() => jobs.length === 2);
  assert.equal(jobs[1].packet.id, ids[2]);
  assert.equal(review.find(ids[0]).status, 'pending');
  assert.equal(review.find(ids[1]).status, 'pending');
  assert(!review.find(ids[0]).proposal);
  jobs[1].resolve({ reply: 'ok', commands });
  await wait(() => !review.current);
  assert.equal(review.find(ids[2]).status, 'review');
  assert.equal(version().baseRevision, 1);
  await api('submit', { id: ids[1] });
  await wait(() => jobs.length === 3);
  studio.openProject({ ...options, projectDir: options.projectDir + '-2' });
  assert(jobs[2].signal.aborted);
  jobs[2].resolve({ reply: 'late', commands });
  await wait(() => !review.current);
  assert.equal(studio.annotations.data.notes.length, 0);
  await assert.rejects(review.handle({ action: 'list' }), { code: 'E_PROJECT_SWITCHED' });
  studio.openProject(options);
  assert.equal(studio.annotations.find(ids[1]).status, 'pending');
  assert.equal(studio.store.appliedRevision, 1);
});
test('Chrome overview, board placement, camera persistence and reversible wheel zoom', async (t) => {
  const { studio, version } = await setup(t);
  const initial = version();
  const chrome = await launchChrome({ headless: true, width: 1440, height: 1050, dpr: 1 });
  t.after(() => chrome.close());
  const p = await chrome.openPage(studio.url + '?renderer=dom');
  const wait = (expr) => p.waitForFunction(expr, { timeoutMs: 7000, pollMs: 15 });
  const ready = '!!window.__STUDIO_STATE__?.refreshReview';
  await wait(ready);
  const view =
    '(()=>{const s=window.__STUDIO_STATE__;return [s.panX,s.panY,s.zoom,s.activePageId,s.scene.pages.map(p=>[p._stageX,p._stageY])]})()';
  const before = await p.evaluate(view);
  assert.equal(before[4].length, 6);
  assert.equal(new Set(before[4].map((x) => x[1])).size, 2);
  const point = () =>
    p.evaluate(
      '(()=>{const r=document.querySelectorAll("[data-select-page]")[1].getBoundingClientRect();return [r.left+12,r.top+r.height/2]})()',
    );
  const [x, y] = await point();
  await p.mouseDrag(x, y, x + 18, y + 10);
  const moved = await p.evaluate(view);
  assert.notDeepEqual(before[4][1], moved[4][1]);
  assert.notEqual(moved[3], before[3]);
  await p.mouseClick(...(await point()));
  await p.mouseClick(...(await point()));
  const focused = await p.evaluate(view);
  assert(focused[2] > moved[2]);
  await p.evaluate(
    'window.originalScreen=document.getElementById("screen-root");window.wheels=0;window.addEventListener("wheel",()=>window.wheels++)',
  );
  for (let i = 0; i < 20; i++) {
    await p.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: 650,
      y: 425,
      deltaX: 0,
      deltaY: i % 2 ? -12 : 12,
      modifiers: 2,
    });
    await wait('window.wheels===' + (i + 1));
  }
  const after = await p.evaluate(view);
  for (const i of [0, 1, 2]) assert(Math.abs(after[i] - focused[i]) < 1e-6);
  await p.evaluate(
    'new Promise(resolve=>{const a=window.__STUDIO_APP__,s=window.__STUDIO_STATE__,x=s.panX;a.setPanZoom(-5000,s.panY,s.zoom);requestAnimationFrame(()=>{a.setPanZoom(x,s.panY,s.zoom);requestAnimationFrame(()=>resolve(1))})})',
  );
  assert(await p.evaluate('window.originalScreen.isConnected'));
  await p.evaluate('new Promise(r=>setTimeout(r,260))');
  const again = await chrome.openPage(studio.url + '?renderer=dom&reload=1');
  await again.waitForFunction(ready, { timeoutMs: 7000 });
  assert.deepEqual(await again.evaluate(view), after);
  assert.deepEqual(version(), initial);
  assert.deepEqual([...p.scriptErrors, ...again.scriptErrors], []);
});

test('isolated provider contract excludes broad tools and private reasoning', () => {
  const plan=requestFor('claude',{}, {}, [], tmpdir());
  assert.equal(plan.args[plan.args.indexOf('--tools')+1], '');
  assert.equal(plan.args[plan.args.indexOf('--permission-mode')+1], 'plan');
  assert.deepEqual(JSON.parse(plan.args[plan.args.indexOf('--mcp-config')+1]),{mcpServers:{}});
  assert(plan.args.includes('--strict-mcp-config'));
  assert(!plan.args.includes('bypassPermissions'));
  assert.throws(()=>requestFor('dsh',{}, {}, [], tmpdir()),{code:'E_REVIEW_ISOLATION'});
  for(const [id,event] of [['claude',{type:'stream_event',event:{type:'content_block_delta',delta:{type:'thinking_delta',thinking:'private'}}}],['dsh',{type:'reasoning',text:'private'}],['agy',{event:'step_update',step_update:{thought:'private'}}]]) {
    assert.equal(parseStreamEvent(id,JSON.stringify(event)),null);
  }
});
test('same-session daemon failure after dispatch is never retried', async () => {
  const codex=new CodexSession('/not-a-real-provider'); let calls=0;
  codex.hasDaemon=()=>true;
  codex.withRpc=async fn=>fn({call:async(method)=>{
    if(method==='thread/resume')return {thread:{status:{type:'active'},activeTurnId:'active'}};
    assert.equal(method,'turn/steer'); calls++; throw Error('connection interrupted');
  }});
  await assert.rejects(codex.sameSessionDispatch({threadId:'test-thread',message:'candidate only'}),{code:'E_REVIEW_DISPATCH_UNKNOWN'});
  assert.equal(calls,1);
});
test('host choice is separate from isolated runner and unknown delivery stays claimed', async t=>{
  const {studio,api,add}=await setup(t);
  const initial=studio.store.appliedRevision;
  await api('hostSession',{mode:'same-session',threadId:'test-thread'});
  assert.equal(studio.annotations.binding.threadId,undefined);
  const id=await add();
  let dispatched=0,runner=0;
  studio.annotations.agents.codex.sameSessionDispatch=async({message})=>{dispatched++;assert(message.includes(id));assert(!message.includes('标题改成'));throw Object.assign(new Error('unknown'),{code:'E_REVIEW_DISPATCH_UNKNOWN'});};
  studio.annotations.agents.ready=()=>{runner++;throw Error('runner refused');};
  await assert.rejects(api('submit',{id,delivery:'same-session'}),{code:'E_REVIEW_DISPATCH_UNKNOWN'});
  assert.equal(dispatched,1); assert.equal(runner,0);
  assert.equal((await api('detail',{id})).note.delivery,'same-session-unknown');
  assert.equal(studio.store.appliedRevision,initial);
  await assert.rejects(api('submit',{id,delivery:'same-session'}));assert.equal(dispatched,1);
  await api('hostSession',{threadId:'',mode:'runner'});
  assert.equal(studio.annotations.hostSession.threadId,null);
  assert.equal(studio.annotations.binding.threadId,undefined);
  await api('hostSession',{threadId:'test-fork',mode:'fork'});
  assert.equal(studio.annotations.binding.forkFrom,'test-fork');
  assert.equal(studio.annotations.binding.threadId,undefined);
});

test('isolated Codex never mounts mutable MCP or approves shell',async()=>{
  const codex=new CodexSession('/not-a-real-provider');let seen=0;
  const abort=new AbortController();
  codex.withRpc=async (fn,signal,opts)=>{
    assert.deepEqual(opts,{});
    return fn({cwd:'/isolated',disabled:{userTool:{enabled:false}},call:async(method,params)=>{
      assert.equal(method,'thread/start');seen++;
      assert.equal(params.sandbox,'read-only');
      assert.equal(params.approvalPolicy,'never');
      assert.deepEqual(params.config.mcp_servers,{userTool:{enabled:false}});
      throw new Error('stop mock before turn/start');
    }});
  };
  await assert.rejects(codex.run({binding:{},packet:{},signal:abort.signal,onBound(){},progress(){}}),/stop mock/);
  assert.equal(seen,1);
});


test('ordinary annotation evidence stays on the classic browser even with an available native renderer', async t => {
  const {studio,api,add}=await setup(t);
  const saved = process.env.ZEE_STUDIO_EXPERIMENTAL_RUST_CAPTURE;
  delete process.env.ZEE_STUDIO_EXPERIMENTAL_RUST_CAPTURE;
  t.after(()=>{if(saved===undefined) delete process.env.ZEE_STUDIO_EXPERIMENTAL_RUST_CAPTURE; else process.env.ZEE_STUDIO_EXPERIMENTAL_RUST_CAPTURE=saved;});
  const id=await add();
  const observed=[];
  const capture=studio.captureScreenshot.bind(studio);
  studio.captureScreenshot=async options=>{observed.push(options);return capture(options);};
  const result=await api('read',{id});
  assert.ok(result.packet);
  assert.ok(observed.length >= 1,'ordinary annotations must capture via the classic browser');
  assert.ok(observed.every(o=>o.revision===studio.store.appliedRevision && o.pageId==='home'));
  const {auditProposalWithRust}=await import('../studio/annotation-scope.mjs');
  assert.equal(await auditProposalWithRust(studio,studio.scene.pages[0]),null);
  const {isRustRendererAvailable}=await import('../studio/rust-renderer.mjs');
  if(isRustRendererAvailable()){
    const response=await fetch(studio.url+'/api/screenshot',{method:'POST',body:JSON.stringify({engine:'rust',pageId:'home',revision:studio.store.appliedRevision+1})});
    const receipt=await response.json();
    assert.equal(response.status,409);
    assert.equal(receipt.code,'E_FUTURE_REVISION');
  }
});
