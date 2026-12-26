import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createEmptyStudioDocument } from '../studio/document.mjs';
import { startStudioServer } from '../studio/server.mjs';
import { launchChrome } from '../studio/cdp.mjs';

const SHOT_DIR = process.env.RUST_CANVAS_SHOTS || '';
if (SHOT_DIR) mkdirSync(SHOT_DIR, { recursive: true });

async function setup(t, sourcePath = resolve('examples/studio/qiyu-field-notes/source.json')) {
  const dir = mkdtempSync(join(tmpdir(), 'rust-canvas-v2-'));
  const projectDir = join(dir, 'project');
  const { studio } = await startStudioServer({ projectDir, sourcePath, port: 0 });
  t.after(async () => {
    await studio.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { studio, dir, projectDir };
}

test('default Studio remains classic and both editors expose the other renderer for the same project', async t => {
  const { studio } = await setup(t);
  const chrome = await launchChrome({ headless: true, width: 1200, height: 1000, dpr: 1 });
  t.after(async () => chrome.close());
  const classic = await chrome.openPage(studio.url);
  await classic.waitForFunction('window.__STUDIO_RENDERED_REVISION__ > 0 && document.querySelectorAll("#canvas-stage .studio-node").length > 0', {timeoutMs: 20000});
  const route = await classic.evaluate(`({revision:window.__STUDIO_RENDERED_REVISION__,hasCanvas:!!document.querySelector('#gpu-canvas'),href:document.querySelector('#renderer-switch').href, label:document.querySelector('#renderer-switch').textContent})`);
  assert.equal(route.hasCanvas,false);
  assert.match(route.label,/Rust V2/);
  const linkVisible = `(()=>{const e=document.querySelector('#renderer-switch'),r=e.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return r.width>0&&r.height>0&&(hit===e||e.contains(hit))})()`;
  assert.equal(await classic.evaluate(linkVisible),true,'classic switch must be visible and clickable');
  assert.equal(new URL(route.href).searchParams.get('renderer'),'rust');
  await classic.close();
  const rust = await chrome.openPage(route.href);
  await rust.waitForFunction('window.__STUDIO_APP__?.engine && window.__STUDIO_PERF__?.stats.totalNodes > 0 && window.__STUDIO_RENDERED_REVISION__ > 0', {timeoutMs:20000});
  const back = await rust.evaluate(`({revision:window.__STUDIO_RENDERED_REVISION__,href:document.querySelector('#renderer-switch').href,label:document.querySelector('#renderer-switch').textContent})`);
  assert.equal(back.revision,route.revision);
  assert.match(back.label,/经典画布/);
  assert.equal(await rust.evaluate(linkVisible),true,'Rust switch must be visible and clickable');
  assert.equal(new URL(back.href).searchParams.get('renderer'),'dom');
  await rust.close();
  const reopened = await chrome.openPage(back.href);
  await reopened.waitForFunction('window.__STUDIO_RENDERED_REVISION__ > 0 && document.querySelectorAll("#canvas-stage .studio-node").length > 0', {timeoutMs:20000});
  assert.equal(await reopened.evaluate('window.__STUDIO_RENDERED_REVISION__'),route.revision);
  const managed = await fetch(new URL('/?renderer=rust&clientId=managed_renderer', studio.url));
  assert.ok((await managed.text()).includes('id="canvas-stage"'),'managed renderer must retain the classic DOM');
});

test('Rust WASM canvas loads cleanly with zero DOM shape nodes, supports zoom/alt-redline/Cmd+K/floating annotations/curtain diff/accept/undo/.rp export', async (t) => {
  const { studio, dir } = await setup(t);
  const chrome = await launchChrome({ headless: true, width: 1440, height: 1050, dpr: 2 });
  const client = new Client({ name: 'rust-v2-relay', version: '1.0.0' });
  t.after(async () => {
    await client.close();
    await chrome.close();
  });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [resolve('bin/mcp.mjs')], stderr: 'pipe' }),
  );

  const page = await chrome.openPage(new URL("/?renderer=rust", studio.url).href);
  const wait = (expr, ms = 8000) => page.waitForFunction(expr, { timeoutMs: ms });
  const snap = async (name) => {
    if (SHOT_DIR) {
      await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
      writeFileSync(join(SHOT_DIR, `${name}.png`), await page.screenshot());
    }
  };

  // 1. Verify WASM loaded + ZERO DOM shape nodes inside #canvas-wrap
  // WASM boot publishes an engine and an empty first frame before the async
  // project snapshot is loaded. Wait for the actual rendered design revision.
  await wait('!!window.__STUDIO_APP__?.engine && window.__STUDIO_APP__.state.scene?.pages?.length > 0 && window.__STUDIO_APP__.state.appliedRevision > 0 && window.__STUDIO_RENDERED_REVISION__ === window.__STUDIO_APP__.state.appliedRevision && window.__STUDIO_PERF__?.stats.totalNodes > 0', 20000);
  const domAudit = await page.evaluate(`({
    canvasExists: !!document.getElementById('gpu-canvas'),
    domShapesInsideCanvas: document.querySelectorAll('#canvas-wrap .studio-node, #canvas-wrap .artboard-screen').length,
    totalNodes: window.__STUDIO_PERF__.stats.totalNodes,
    appliedRevision: window.__STUDIO_APP__.state.appliedRevision,
    renderedRevision: window.__STUDIO_RENDERED_REVISION__,
    visibleNodes: window.__STUDIO_PERF__.stats.visibleNodes,
    wasmMs: window.__STUDIO_PERF__.wasmMs,
    scriptErrors: [],
  })`);
  assert.equal(domAudit.canvasExists, true);
  assert.equal(domAudit.domShapesInsideCanvas, 0, 'Must have ZERO DOM shape nodes inside #canvas-wrap');
  assert(domAudit.totalNodes > 100, `Expected >100 scene nodes, got ${domAudit.totalNodes}`);
  assert(domAudit.appliedRevision > 0);
  assert.equal(domAudit.renderedRevision, domAudit.appliedRevision);
  await snap('01_overview_6boards');

  // 2. Focus page 0, select title, verify Alt 4-way redlines actually render (>0 OP_REDLINE_DISTANCE)
  await page.evaluate('window.__STUDIO_APP__.fitPage(0); window.__STUDIO_APP__.selectNodes(["home_title"], "home");');
  const titleCenter = await page.evaluate(`(() => {
    const ab = window.__STUDIO_APP__.engine.getArtboards()[0];
    const pg = window.__STUDIO_APP__.state.scene.pages[0];
    const n = pg.nodes.find(x => x.id === 'home_title');
    const c = window.__STUDIO_APP__.engine.getCamera();
    return { x: (ab.x + pg.board.shellPad + n.x + n.w/2)*c.zoom + c.panX, y: (ab.y + pg.board.shellPad + n.y + n.h + 90)*c.zoom + c.panY };
  })()`);
  const altRes = await page.evaluate(`window.__STUDIO_APP__.setAltMeasure(0, ${titleCenter.x}, ${titleCenter.y})`);
  await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  assert(altRes.segments.length > 0, `Expected Alt redline segments, got ${JSON.stringify(altRes)}`);
  const altPerf = await page.evaluate('window.__STUDIO_PERF__.stats');
  assert(altPerf.redlineCount > 0, `Expected redlineCount > 0, got ${JSON.stringify(altPerf)}`);
  await snap('02_focused_alt_redline');
  await page.evaluate('window.__STUDIO_APP__.clearAltMeasure()');

  // 2.5 Real-time color picker check (input MUST repaint canvas BEFORE change commit!)
  await page.evaluate('window.__STUDIO_APP__.selectNodes(["home_cta"], "home");');
  await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  const revBeforeColor = await page.evaluate('window.__STUDIO_APP__.state.appliedRevision');
  const sampleBtnPixel = `(() => {
    const cv = document.getElementById('gpu-canvas');
    const dpr = window.__STUDIO_APP__.renderer.dpr;
    const ab = window.__STUDIO_APP__.engine.getArtboards()[0];
    const pg = window.__STUDIO_APP__.state.scene.pages[0];
    const n = pg.nodes.find(x => x.id === 'home_cta');
    const c = window.__STUDIO_APP__.engine.getCamera();
    const sx = Math.round(((ab.x + pg.board.shellPad + n.x + 14) * c.zoom + c.panX) * dpr);
    const sy = Math.round(((ab.y + pg.board.shellPad + n.y + 10) * c.zoom + c.panY) * dpr);
    const px = cv.getContext('2d').getImageData(sx, sy, 1, 1).data;
    return [px[0], px[1], px[2]];
  })()`;
  const pxBefore = await page.evaluate(sampleBtnPixel);
  await page.evaluate(`(() => {
    const inp = document.querySelector('input[data-color="fill"]');
    inp.value = '#ff375f';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  const pxLive = await page.evaluate(sampleBtnPixel);
  const revDuringInput = await page.evaluate('window.__STUDIO_APP__.state.appliedRevision');
  assert.equal(revDuringInput, revBeforeColor, 'input event must NOT bump server revision before change commit');
  assert(pxLive[0] > pxBefore[0] + 60, `Canvas pixels MUST update live on color input before change! before=${JSON.stringify(pxBefore)} live=${JSON.stringify(pxLive)}`);
  await snap('07_realtime_color_live');
  await page.evaluate(`(() => {
    const inp = document.querySelector('input[data-color="fill"]');
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait(`window.__STUDIO_RENDERED_REVISION__ === ${revBeforeColor + 1}`);
  await page.evaluate('document.getElementById("btn-undo").click()');
  await wait(`window.__STUDIO_RENDERED_REVISION__ === ${revBeforeColor + 2}`);
  await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  const pxAfterUndo = await page.evaluate(sampleBtnPixel);
  assert(Math.abs(pxAfterUndo[0] - pxBefore[0]) < 15, `Undo must restore button fill color! before=${JSON.stringify(pxBefore)} afterUndo=${JSON.stringify(pxAfterUndo)}`);

  // 2.6 Real-time label scrubbing check (live preview before mouseup, 1 commit on mouseup)
  const revBeforeScrub = await page.evaluate('window.__STUDIO_APP__.state.appliedRevision');
  const xBeforeScrub = await page.evaluate('window.__STUDIO_APP__.state.scene.pages[0].nodes.find(n=>n.id==="home_cta").x');
  const lblPos = await page.evaluate('(()=>{const r=document.querySelector("label[data-scrub=\\"x\\"]").getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()');
  await page.evaluate(`(() => {
    const lbl = document.querySelector('label[data-scrub="x"]');
    lbl.dispatchEvent(new MouseEvent('mousedown', { clientX: ${lblPos.x}, clientY: ${lblPos.y}, bubbles: true }));
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: ${lblPos.x + 20}, clientY: ${lblPos.y}, bubbles: true }));
  })()`);
  const xMidScrub = await page.evaluate('window.__STUDIO_APP__.state.scene.pages[0].nodes.find(n=>n.id==="home_cta").x');
  const revMidScrub = await page.evaluate('window.__STUDIO_APP__.state.appliedRevision');
  assert(xMidScrub > xBeforeScrub, `Scrubbing must move node live before mouseup (${xBeforeScrub} -> ${xMidScrub})`);
  assert.equal(revMidScrub, revBeforeScrub, 'Scrubbing must not commit mid-drag');
  await page.evaluate(`window.dispatchEvent(new MouseEvent('mouseup', { clientX: ${lblPos.x + 20}, clientY: ${lblPos.y}, bubbles: true }))`);
  await wait(`window.__STUDIO_RENDERED_REVISION__ === ${revBeforeScrub + 1}`);
  await page.evaluate('document.getElementById("btn-undo").click()');
  await wait(`window.__STUDIO_RENDERED_REVISION__ === ${revBeforeScrub + 2}`);

  // 2.7 Light theme screenshot check
  await page.evaluate('window.__STUDIO_APP__.fitAll(); window.__STUDIO_APP__.selectNodes([], "home"); document.getElementById("btn-theme").click();');
  await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  assert.equal(await page.evaluate('document.documentElement.dataset.theme'), 'light');
  await snap('09_light_theme_overview');
  await page.evaluate('document.getElementById("btn-theme").click();');
  assert.equal(await page.evaluate('document.documentElement.dataset.theme'), 'dark');

  // 3. Verify 25,600% max zoom + pixel grid
  const maxZoom = await page.evaluate('window.__STUDIO_APP__.engine.zoomAt(720, 500, 1000).zoom');
  assert.equal(maxZoom, 256, 'Zoom must reach 25600%');
  await page.evaluate('window.__STUDIO_APP__.fitPage(0); window.__STUDIO_APP__.scheduleRender();');

  // 4. Open Cmd+K Command Palette & capture
  await page.evaluate('window.__STUDIO_APP__.openCommandPalette()');
  await wait('!document.getElementById("cmdk-backdrop").hidden');
  await snap('03_command_palette');
  await page.evaluate('document.getElementById("cmdk-backdrop").hidden = true');

  // 5. Focused Neighborhood Prototype Flow view — defaults to home, shows home + direct neighbors,
  //    clicking a control selects & filters (never jumps), clicking a neighbor board shifts focus.
  await page.evaluate('window.__STUDIO_APP__.selectNodes([], "species"); document.getElementById("mode-prototype").click()');
  await wait('window.__STUDIO_APP__.state.mode === "prototype" && window.__STUDIO_APP__.state.activePageId === "home" && window.__STUDIO_PERF__.stats.visibleBoards > 1');
  await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  const noodleStats = await page.evaluate('window.__STUDIO_PERF__.stats');
  const totalPages = studio.scene.pages.length;
  assert(noodleStats.visibleBoards > 1 && noodleStats.visibleBoards < totalPages, `Expected focused neighborhood (1 < visibleBoards < ${totalPages}), got ${JSON.stringify(noodleStats)}`);
  assert(noodleStats.noodleCount > 0, `Expected real Prototype wires (>0), got ${JSON.stringify(noodleStats)}`);
  assert(noodleStats.focusedNoodleCount > 0, `Expected focused Prototype wires (>0), got ${JSON.stringify(noodleStats)}`);
  await snap('04_prototype_noodles');

  // Clicking home_cta on the centered board selects it and filters wires without navigating!
  const ctaTracePt = await page.evaluate(`(() => {
    const t = window.__STUDIO_APP__.trace;
    const c = t.getCamera();
    const C = t.getLayout().center;
    const pg = window.__STUDIO_APP__.state.scene.pages[C.pageIdx];
    const n = pg.nodes.find(x => x.id === 'home_cta');
    const r = document.getElementById('gpu-canvas').getBoundingClientRect();
    return {
      x: r.left + (C.x + (pg.board.shellPad + n.x + n.w / 2) * C.scale) * c.zoom + c.panX,
      y: r.top + (C.y + (pg.board.shellPad + n.y + n.h / 2) * C.scale) * c.zoom + c.panY,
    };
  })()`);
  await page.mouseClick(ctaTracePt.x, ctaTracePt.y);
  await wait('window.__STUDIO_APP__.state.selectedIds.includes("home_cta")');
  assert.equal(await page.evaluate('window.__STUDIO_APP__.state.activePageId'), 'home', 'Clicking a control in prototype wiring mode must NOT jump pages');

  // Clicking the neighbor board for "species" shifts focus to "species"
  const speciesBoardPt = await page.evaluate(`(() => {
    const t = window.__STUDIO_APP__.trace;
    const c = t.getCamera();
    const pages = window.__STUDIO_APP__.state.scene.pages;
    const spIdx = pages.findIndex(p => p.id === 'species');
    const b = t.getLayout().boards.find(x => x.pageIdx === spIdx);
    const r = document.getElementById('gpu-canvas').getBoundingClientRect();
    return b ? { x: r.left + (b.x + b.w / 2) * c.zoom + c.panX, y: r.top + (b.y + b.h / 2) * c.zoom + c.panY } : null;
  })()`);
  assert(speciesBoardPt, 'Expected species board to be visible as direct neighbor of home');
  await page.mouseClick(speciesBoardPt.x, speciesBoardPt.y);
  await wait('window.__STUDIO_APP__.state.activePageId === "species"');
  await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  await snap('04b_prototype_species');

  // Click Home button in prototype bar to return to home
  await page.evaluate('document.getElementById("btn-trace-home").click()');
  await wait('window.__STUDIO_APP__.state.activePageId === "home"');

  // 5.5 Live Runtime Preview mode — click home_cta navigates to species page!
  await page.evaluate('document.getElementById("mode-preview").click()');
  await wait('window.__STUDIO_APP__.state.mode === "preview" && !!window.__STUDIO_APP__.state.runtimeState && !document.getElementById("preview-bar").hidden');
  await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  const ctaScreenPos = await page.evaluate(`(() => {
    const ab = window.__STUDIO_APP__.engine.getArtboards()[0];
    const pg = window.__STUDIO_APP__.state.runtimeState.activePageScene;
    const n = pg.nodes.find(x => x.id === 'home_cta');
    const c = window.__STUDIO_APP__.engine.getCamera();
    return { x: (ab.x + pg.board.shellPad + n.x + n.w/2)*c.zoom + c.panX, y: (ab.y + pg.board.shellPad + n.y + n.h/2)*c.zoom + c.panY };
  })()`);
  await page.mouseClick(ctaScreenPos.x, ctaScreenPos.y);
  await wait('window.__STUDIO_APP__.state.runtimeState?.activePageScene?.id === "species"');
  await snap('08_preview_mode');
  await page.evaluate('document.getElementById("btn-pv-exit").click()');
  await wait('window.__STUDIO_APP__.state.mode === "design" && document.getElementById("preview-bar").hidden');
  await page.evaluate('window.__STUDIO_APP__.fitPage(0); window.__STUDIO_APP__.scheduleRender();');

  // 6. Tier 1 Live MCP Same-Session Review Relay:
  //    Start `await` waiter in parallel -> user creates floating annotation in browser & clicks Send ->
  //    waiter wakes up IMMEDIATELY in the same session with Rust <15ms PNG crop!
  const waitPromise = client.callTool({
    name: 'studio_operations',
    arguments: {
      url: studio.url,
      action: 'annotations',
      note: { action: 'await', agent: 'Codex-Live', timeoutMs: 15000, includeImage: true },
    },
  });
  await wait('window.__STUDIO_APP__.annotations.getStore().liveHostConnected === true');
  await page.evaluate(`
    window.__STUDIO_APP__.annotations.openDraft({
      kind: 'pin',
      pageId: 'home',
      nodeIds: ['home/home_title'],
      label: '水边那一道蓝光',
      anchor: { kind: 'pin', from: { u: 1, v: 0 }, to: null },
    });
  `);
  await wait('!document.getElementById("floating-bubble").hidden');
  await page.evaluate('document.getElementById("fb-input").value = "改成「溪边遇见翠鸟」，文字深绿 #166534";');
  await snap('05_floating_compose');
  await page.evaluate('document.querySelector("[data-fb=send]").click()');

  const relayRes = await waitPromise;
  const relayJson = JSON.parse(relayRes.content[0].text);
  assert.equal(relayJson.ok, true);
  assert.equal(relayJson.event, 'annotations_submitted');
  assert.equal(relayJson.delivery, 'live-relay');
  assert.equal(relayJson.notes[0].writable[0].nodeId, 'home/home_title');
  const relayImg = relayRes.content.find((c) => c.type === 'image');
  assert(relayImg && relayImg.data.length > 1000, 'Expected Rust-rendered PNG crop attached to live relay!');

  // 7. Subtree-lock freshness check: editing ANOTHER page does NOT break this annotation!
  const otherPageId = studio.scene.pages[1].id;
  const otherNode = studio.scene.pages[1].nodes.find((n) => n.type === 'label' && n.text);
  const unrelatedRes = await fetch(`${studio.url}/api/commands`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      baseRevision: studio.store.appliedRevision,
      idempotencyKey: 'unrelated-edit',
      pageId: otherPageId,
      commands: [{ type: 'setText', nodeId: otherNode.id, text: otherNode.text + ' ' }],
    }),
  });
  assert((await unrelatedRes.json()).ok);
  const noteId = relayJson.notes[0].id;
  const summaryAfter = (await studio.annotations.handle({ action: 'list' }, { browser: true })).notes.find((n) => n.id === noteId);
  assert.equal(summaryAfter.stale, false, 'Unrelated edit on another page must NOT mark target annotation stale!');
  assert.equal(summaryAfter.autoRebaseable, true);

  // Auto-rebase and submit proposal from MCP host session
  studio.annotations.autoRebaseIfUnchanged(studio.annotations.find(noteId));
  const propRes = await client.callTool({
    name: 'studio_operations',
    arguments: {
      url: studio.url,
      action: 'annotations',
      note: {
        action: 'propose',
        id: noteId,
        agent: 'Codex-Live',
        baseRevision: studio.store.appliedRevision,
        commands: [
          { type: 'setText', nodeId: 'home/home_title', text: '溪边遇见翠鸟' },
          { type: 'setProperties', nodeId: 'home/home_title', properties: { color: '#166534' } },
        ],
        message: '已修改为「溪边遇见翠鸟」并切换为深绿色 #166534。',
      },
    },
  });
  assert.equal(JSON.parse(propRes.content[0].text).ok, true);

  // Verify pin click-to-open directly on <canvas>
  await page.evaluate('document.querySelector("[data-fb=close]")?.click()');
  await wait('document.getElementById("floating-bubble").hidden');
  await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  const pinPos = await page.evaluate('(()=>{const p=window.__STUDIO_APP__.renderer.lastPins[0];const r=document.getElementById("gpu-canvas").getBoundingClientRect();return p?{x:r.left+p.x,y:r.top+p.y}:null})()');
  assert(pinPos, 'Expected rendered annotation pin coordinate on canvas');
  await page.mouseClick(pinPos.x, pinPos.y);
  await wait('!document.getElementById("floating-bubble").hidden && !!document.querySelector("[data-fb=accept]")');
  await page.evaluate('window.__STUDIO_APP__.annotations.setCurtainSplit(0.45);');
  await snap('06_curtain_diff_review');

  // Reviewing a proposed interaction must never accept it or occupy the preview session.
  const reviewRevision = studio.store.appliedRevision;
  await page.evaluate('document.querySelector("[data-fb=impact]").click()');
  await wait('document.querySelector("#outcomes[open] [data-op=hold]") && document.querySelector("#outcomes [data-slot-canvas]")');
  assert.equal(studio.store.appliedRevision, reviewRevision);
  assert(!studio.runtimeSession?.preview);
  await snap('06b_proposal_outcomes');
  await page.evaluate('document.querySelector("#outcomes [data-op=exit]").click()');

  // Accept modification -> verify doc updated -> export .rp -> verify accepted title inside .rp -> resize handle drag -> undo!
  const revBeforeAccept = studio.store.appliedRevision;
  await page.evaluate('document.querySelector("[data-fb=accept]").click()');
  await wait(`window.__STUDIO_RENDERED_REVISION__ === ${revBeforeAccept + 1}`);
  const titleAfter = studio.scene.pages[0].nodes.find((n) => n.id === 'home_title');
  assert.equal(titleAfter.text, '溪边遇见翠鸟');
  assert.equal(titleAfter.color, '#166534');

  const outRp = join(dir, 'verified.rp');
  const expRes = await fetch(`${studio.url}/api/export-rp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ outRpPath: outRp }),
  });
  const expData = await expRes.json();
  assert.equal(expData.ok, true, JSON.stringify(expData));
  assert(readFileSync(outRp).length > 5000, 'Exported .rp should be a valid non-empty file');
  // Parse exported .rp bytes to confirm accepted title actually landed inside the prototype structure!
  const { execFileSync } = await import('node:child_process');
  const rpReadOut = execFileSync(process.execPath, [resolve('scripts/rp-read.mjs'), outRp], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  assert.match(rpReadOut, /溪边遇见翠鸟/, 'Exported .rp must contain the accepted title "溪边遇见翠鸟"');

  // Verify Escape cancels an active drag cleanly without committing
  await wait('!window.__STUDIO_APP__.renderer.proposalOverlay');
  await page.evaluate('window.__STUDIO_APP__.selectNodes(["home_title"], "home");');
  await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  const revBeforeEsc = studio.store.appliedRevision;
  const origTitleX = studio.scene.pages[0].nodes.find((n) => n.id === 'home_title').x;
  const dragPt = await page.evaluate(`(() => {
    const ab = window.__STUDIO_APP__.engine.getArtboards()[0];
    const pg = window.__STUDIO_APP__.state.scene.pages[0];
    const n = pg.nodes.find(x => x.id === 'home_title');
    const c = window.__STUDIO_APP__.engine.getCamera();
    return { x: (ab.x + pg.board.shellPad + n.x + 20)*c.zoom + c.panX, y: (ab.y + pg.board.shellPad + n.y + 12)*c.zoom + c.panY };
  })()`);
  await page.evaluate(`(() => {
    const cv = document.getElementById('gpu-canvas');
    cv.dispatchEvent(new MouseEvent('mousedown', { clientX: ${dragPt.x}, clientY: ${dragPt.y}, bubbles: true }));
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: ${dragPt.x + 40}, clientY: ${dragPt.y}, bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    window.dispatchEvent(new MouseEvent('mouseup', { clientX: ${dragPt.x + 40}, clientY: ${dragPt.y}, bubbles: true }));
  })()`);
  await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  assert.equal(studio.store.appliedRevision, revBeforeEsc, 'Escape cancel must not commit drag');
  assert.equal(await page.evaluate('window.__STUDIO_APP__.state.scene.pages[0].nodes.find(n=>n.id==="home_title").x'), origTitleX, 'Escape cancel must restore original x');

  // Verify dragging right-middle resize handle (kind=3) resizes home_title and commits resizeNode
  const wBefore = studio.scene.pages[0].nodes.find((n) => n.id === 'home_title').w;
  const hPos = await page.evaluate('(()=>{const h=window.__STUDIO_APP__.renderer.lastHandles.find(x=>x.kind===3);const r=document.getElementById("gpu-canvas").getBoundingClientRect();return h?{x:r.left+h.x,y:r.top+h.y}:null})()');
  assert(hPos, 'Expected right-middle resize handle');
  await page.mouseDrag(hPos.x, hPos.y, hPos.x - 24, hPos.y);
  await wait(`window.__STUDIO_RENDERED_REVISION__ >= ${revBeforeEsc + 1}`);
  const wAfter = studio.scene.pages[0].nodes.find((n) => n.id === 'home_title').w;
  assert(wAfter < wBefore, `Expected width to decrease after dragging resize handle inward (${wBefore} -> ${wAfter})`);

  // Undo twice -> restores width then original title
  const revAfterResize = studio.store.appliedRevision;
  await page.evaluate('document.getElementById("btn-undo").click()');
  await wait(`window.__STUDIO_RENDERED_REVISION__ >= ${revAfterResize + 1}`);
  await page.evaluate('document.getElementById("btn-undo").click()');
  await wait(`window.__STUDIO_RENDERED_REVISION__ >= ${revAfterResize + 2}`);
  assert.equal(studio.scene.pages[0].nodes.find((n) => n.id === 'home_title').text, '水边那一道蓝光');

  // Verify Cmd+D duplicate node works cleanly
  const countBeforeDup = studio.scene.pages[0].nodes.length;
  const revBeforeDup = studio.store.appliedRevision;
  await page.evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "d", metaKey: true, bubbles: true }))');
  await wait(`window.__STUDIO_RENDERED_REVISION__ >= ${revBeforeDup + 1}`);
  assert.equal(studio.scene.pages[0].nodes.length, countBeforeDup + 1, 'Cmd+D must duplicate selected node');

  assert.deepEqual(page.scriptErrors, [], `Unexpected browser script errors: ${page.scriptErrors.join('; ')}`);
});

test('5,000-node / 10-artboard Rust WASM stress benchmark in real Chrome (pan + reversible zoom)', {skip:process.env.ZEE_CI_CORRECTNESS_ONLY==='1' ? 'machine-dependent timed benchmark runs locally' : false}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rust-bench-'));
  const doc = createEmptyStudioDocument({ domain: 'web' });
  doc.pages = Array.from({ length: 10 }, (_, p) => ({
    id: p ? `p${p}` : 'home',
    name: `Board ${p}`,
    domain: 'web',
    canvas: { w: 1200, h: 900 },
    root: {
      type: 'box',
      id: `root_${p}`,
      layout: 'stack',
      w: 1200,
      h: 900,
      fill: '#F8FAFC',
      children: Array.from({ length: 500 }, (_, i) => ({
        type: i % 3 === 0 ? 'label' : 'box',
        id: `n_${p}_${i}`,
        text: i % 3 === 0 ? `Item ${i}` : undefined,
        x: 20 + (i % 25) * 46,
        y: 20 + Math.floor(i / 25) * 42,
        w: 40,
        h: 32,
        fill: i % 2 === 0 ? '#E2E8F0' : '#FFFFFF',
        color: '#0F172A',
        fontSize: 11,
        radius: 4,
      })),
    },
  }));
  const source = join(dir, 'stress.json');
  writeFileSync(source, JSON.stringify(doc));
  const { studio } = await startStudioServer({ projectDir: join(dir, 'proj'), sourcePath: source, port: 0 });
  const chrome = await launchChrome({ headless: true, width: 1440, height: 1050, dpr: 1 });
  t.after(async () => {
    await chrome.close();
    await studio.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const page = await chrome.openPage(new URL("/?renderer=rust", studio.url).href);
  await page.waitForFunction('!!window.__STUDIO_PERF__ && window.__STUDIO_PERF__.stats.totalNodes >= 5000', { timeoutMs: 10000 });

  // Reversible zoom drift check (10 pairs)
  await page.evaluate('window.__STUDIO_APP__.engine.setCamera(300, 100, 1.0);');
  const z0 = await page.evaluate('window.__STUDIO_APP__.engine.getCamera().zoom');
  for (let i = 0; i < 10; i++) {
    await page.evaluate('window.__STUDIO_APP__.engine.zoomAt(650, 425, 1.1); window.__STUDIO_APP__.engine.zoomAt(650, 425, 1/1.1);');
  }
  const z1 = await page.evaluate('window.__STUDIO_APP__.engine.getCamera().zoom');
  assert(Math.abs(z1 - z0) < 1e-4, `Zoom drifted from ${z0} to ${z1}`);

  // 220-step pan benchmark measuring real WASM + Canvas paint time per frame
  const stats = await page.evaluate(`
    (() => {
      const e = window.__STUDIO_APP__.engine;
      const r = window.__STUDIO_APP__.renderer;
      const durs = [];
      const wasm = [];
      for (let i = 0; i < 220; i++) {
        e.panBy(i % 2 === 0 ? -18 : 14, i % 3 === 0 ? -10 : 8);
        const res = r.render(0);
        durs.push(res.totalMs);
        wasm.push(res.wasmMs);
      }
      durs.sort((a, b) => a - b);
      wasm.sort((a, b) => a - b);
      const q = (arr, p) => Number(arr[Math.min(arr.length - 1, Math.floor(arr.length * p))].toFixed(2));
      return {
        n: durs.length,
        totalMedianMs: q(durs, 0.5),
        totalP95Ms: q(durs, 0.95),
        totalMaxMs: q(durs, 1.0),
        wasmMedianMs: q(wasm, 0.5),
        wasmP95Ms: q(wasm, 0.95),
        domShapes: document.querySelectorAll('#canvas-wrap .studio-node').length,
      };
    })()
  `);
  console.log('[5,000-node Chrome WASM Stress]', JSON.stringify(stats));
  assert.equal(stats.domShapes, 0);
  assert(stats.wasmMedianMs < 8.3, `WASM frame build must be <8.3ms (120fps budget), got ${stats.wasmMedianMs}ms`);
});

test('prototype trace preserves action identity and strict port ordering under heavy fan-out', async () => {
  const { indexLinks, pathsFrom, traceLayout, groupLinks, spread } = await import('../studio/web/src/flow-trace.mjs');
  assert.deepEqual(spread([90, 10, 50], 0, 100, 10), [40, 50, 60]);
  assert.throws(() => spread([10, 30], 1, 5, 6), RangeError);
  const pages = Array.from({ length: 6 }, () => ({
    board: { totalW: 390, totalH: 834, shellPad: 0 },
    nodes: Array.from({ length: 256 }, (_, i) => ({ x: i, y: 754, w: 45, h: 50, id: 'n' + i })),
  }));
  const links = pages[0].nodes.map((n, i) => ({
    from: 0, to: 1 + i % 3, node: i, event: 'click', action: i, branch: i < 2 ? i : null,
  }));
  const graph = indexLinks(pages, [...links, { from: 1, node: 0, to: 0 }, { from: 3, node: 0, to: 4 }]);
  const path = pathsFrom(graph, 0);
  assert.deepEqual(path(4).map(e => e.to), [3, 4]);
  assert.deepEqual(path(0), []);
  assert.equal(path(5), null);
  const grouped = groupLinks(pages, graph[0].outgoing, true);
  assert.equal(grouped.length, 5);
  assert.deepEqual(grouped.flatMap(l => l.members || [l]).sort((a, b) => a.node - b.node), links);
  for (const [width, height] of [[1512, 982], [1280, 720], [900, 520]]) {
    const found = [];
    for (let offset = 0; ; offset++) {
      const { sides, board } = traceLayout(width, height, width > 1100 ? 260 : 0, pages[0], [], links, [0, offset]);
      const { rows, count } = sides[1];
      for (const [i, row] of rows.entries()) {
        assert(row.x2 > row.x1 && row.x1 > board.x + board.w);
        assert(row.y >= 188 && row.y <= height - 102);
        if (i) assert(row.port > rows[i-1].port && row.y - rows[i-1].y >= 72);
        found.push(row.link);
      }
      if (offset + 1 === count) break;
    }
    assert.deepEqual(found, links);
  }
});

test('classifyNeighbors deduplicates bidirectional pages, filters back-only sources, and neighborhoodLayout avoids overlaps', async () => {
  const { indexLinks, classifyNeighbors, neighborhoodLayout } = await import('../studio/web/src/flow-trace.mjs');
  const mkPage = (i, w = 390, h = 844) => ({
    id: `p${i}`,
    name: `Page ${i}`,
    board: { totalW: w, totalH: h, shellPad: 0, screenW: w, screenH: h },
    nodes: Array.from({ length: 24 }, (_, k) => ({ id: `n_${i}_${k}`, x: 20 + (k % 4) * 80, y: 80 + Math.floor(k / 4) * 90, w: 60, h: 40 })),
  });
  // Page 0 center + 9 flow out + 4 tab out + 5 flow in + 3 pure back sources + 1 wide admin neighbor
  const pages = [
    mkPage(0, 390, 844),
    ...Array.from({ length: 9 }, (_, i) => mkPage(1 + i, 390, 844)),
    ...Array.from({ length: 4 }, (_, i) => mkPage(10 + i, 390, 844)),
    ...Array.from({ length: 5 }, (_, i) => mkPage(14 + i, i === 4 ? 1280 : 390, i === 4 ? 832 : 844)),
    ...Array.from({ length: 3 }, (_, i) => mkPage(19 + i, 390, 844)),
  ];
  const links = [
    // 9 outgoing flow (pages 1..9), with pages 1 & 2 also pointing back (bidirectional!)
    ...Array.from({ length: 9 }, (_, i) => ({ from: 0, to: 1 + i, node: i, event: 'click', action: 0, branch: null, kind: 'flow' })),
    { from: 1, to: 0, node: 0, event: 'click', action: 0, branch: null, kind: 'back' },
    { from: 2, to: 0, node: 0, event: 'click', action: 0, branch: null, kind: 'flow' },
    // 4 outgoing tab (pages 10..13), with page 10 bidirectional
    ...Array.from({ length: 4 }, (_, i) => ({ from: 0, to: 10 + i, node: 10 + i, event: 'click', action: 0, branch: null, kind: 'tab' })),
    { from: 10, to: 0, node: 0, event: 'click', action: 0, branch: null, kind: 'tab' },
    // 5 incoming flow (pages 14..18)
    ...Array.from({ length: 5 }, (_, i) => ({ from: 14 + i, to: 0, node: 0, event: 'click', action: 0, branch: null, kind: 'flow' })),
    // 3 pure back-only sources (pages 19..21)
    ...Array.from({ length: 3 }, (_, i) => ({ from: 19 + i, to: 0, node: 0, event: 'click', action: 0, branch: null, kind: 'back' })),
  ];
  const graph = indexLinks(pages, links);

  const def = classifyNeighbors(pages, graph, 0, { includeBackSources: false });
  assert.equal(def.hiddenBackCount, 3);
  assert.equal(def.right.length, 9);
  assert.equal(def.bottom.length, 4);
  assert.equal(def.left.length, 5);
  const defIds = [...def.left, ...def.right, ...def.bottom].map(x => x.pageIdx);
  assert.equal(new Set(defIds).size, defIds.length, 'Every neighbor page must appear exactly once');
  assert.equal(def.right.find(x => x.pageIdx === 1).bidirectional, true);
  assert.equal(def.bottom.find(x => x.pageIdx === 10).bidirectional, true);

  const withBacks = classifyNeighbors(pages, graph, 0, { includeBackSources: true });
  assert.equal(withBacks.hiddenBackCount, 0);
  assert.equal(withBacks.left.length, 8);
  const layout = neighborhoodLayout(pages, 0, withBacks);
  // Zero pairwise AABB overlap across all boards
  for (let i = 0; i < layout.boards.length; i++) {
    for (let j = i + 1; j < layout.boards.length; j++) {
      const a = layout.boards[i], b = layout.boards[j];
      const overlaps = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(overlaps, false, `Boards ${a.pageIdx} (${a.role}) and ${b.pageIdx} (${b.role}) overlap!`);
    }
  }
  // Every col >= 1 board on left/right has a finite channelY outside col-0 board intervals
  for (const side of ['left', 'right']) {
    const col0 = layout.groups[side].filter(b => b.col === 0);
    for (const b of layout.groups[side].filter(x => x.col >= 1)) {
      assert(Number.isFinite(b.channelY), `Board ${b.pageIdx} in ${side} col ${b.col} must have finite channelY`);
      for (const c0 of col0) {
        assert(b.channelY <= c0.y || b.channelY >= c0.y + c0.h,
          `Corridor channelY=${b.channelY} for board ${b.pageIdx} passes through col-0 board ${c0.pageIdx} [${c0.y}, ${c0.y + c0.h}]`);
      }
    }
  }
});

test('transaction thresholds, multiple entry points, isolated replay and project index on an unrelated web document', async t => {
  const { indexProject } = await import('../studio/web/src/project-index.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'outcome-web-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const doc = createEmptyStudioDocument({ domain: 'web' });
  doc.variables = { amount: { type: 'number', value: 36 }, channel: { type: 'text', value: '' } };
  const btn = (id, y, click) => ({ id, type: 'button', text: id, x: 8, y, w: 160, h: 36, on: { click } });
  const page = (id, children) => ({
    id, name: id, domain: 'web', canvas: { w: 980, h: 600 },
    root: { type: 'box', id: id + '_root', layout: 'stack', w: 980, h: 600, children },
  });
  doc.pages = [
    page('review', [
      btn('submit', 50, { cases: [
        { when: '=var.amount >= 100', actions: [{ type: 'link', page: 'supervisor' }] },
        { else: true, actions: [{ type: 'link', page: 'cashier' }] },
      ] }),
      ...['pickup', 'delivery'].map((name, i) => btn(name, 100 + i * 50, [
        { type: 'set-variable', variable: 'channel', value: name }, { type: 'link', page: 'cashier' },
      ])),
    ]),
    page('cashier', [btn('retry', 45, [{ type: 'link', page: 'review' }])]),
    page('supervisor', [btn('approve', 60, [{ type: 'link', page: 'cashier' }])]),
  ];
  const source = join(dir, 'order.json');
  writeFileSync(source, JSON.stringify(doc));
  const { studio } = await setup(t, source);
  const original = JSON.stringify(studio.store.doc);
  const baseRevision = studio.store.appliedRevision;
  const project = indexProject(studio.scene, [{from: 0, to: 1}, {from: 0, to: 1}, {from: 0, to: 2}], n => n.text || n.id);
  assert.equal(project.pages[0].outgoing.size, 2);
  assert.equal(project.pages[1].incoming.size, 1);
  assert.equal(project.search('APPROVE').nodeHits[0].owner.index, 2);
  assert.equal(studio.scene.pages[0].board.showHomeIndicator, false);
  const request = (body, sub='outcomes') => fetch(studio.url+'/api/runtime/'+sub, {
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({pageId:'review',baseRevision,...body}),
  });
  const run = async body => {
    const res=await request(body);
    const data=await res.json();
    assert.equal(res.status, 200, data.message);
    return data;
  };
  const threshold = await run({targetId:'submit'});
  assert.deepEqual(threshold.results.map(r=>r.page.id), ['supervisor', 'supervisor', 'cashier']);
  assert.deepEqual(threshold.results.map(r=>r.branches), [[0],[0],[1]]);
  assert.equal(threshold.optional.length, 0);
  assert(!studio.runtimeSession?.preview);
  await request({startPageId:'supervisor'}, 'reset');
  const live=studio.runtimeSession;
  assert.equal(live.currentPageId, 'supervisor');
  const comparison=await run({targetId:'delivery',slots:[{index:0,steps:[{type:'click',id:'retry'}]},{index:1}]});
  assert.deepEqual(comparison.results.map(r=>r.page.id), ['review','cashier']);
  assert.deepEqual(comparison.results.map(r=>r.vars), [[['channel','delivery']],[['channel','pickup']]]);
  const report=await run({checkPage:true});
  assert.equal(report.total, 3);
  assert.deepEqual(report.rows.map(r=>r.destination), ['cashier','cashier','cashier']);
  assert.equal((await request({baseRevision:baseRevision-1,checkPage:true})).status,409);
  assert.equal((await request({targetId:'submit',slots:[{index:0,target:'stale'}]})).status,400);
  assert.equal(studio.runtimeSession,live);
  assert.equal(live.currentPageId,'supervisor');
  assert.equal(live.variables.channel,'');
  assert.equal(JSON.stringify(studio.store.doc),original);
  assert.equal(studio.store.appliedRevision,baseRevision);
});

test('trial removal of a local empty-field guard never writes the source and does not erase unrelated guards', async t => {
  const { studio } = await setup(t);
  const { evaluateOutcomes } = await import('../studio/interaction-outcomes.mjs');
  const page=studio.scene.pages.find(p=>p.nodes.some(n=>n.id==='rec_save'));
  const before=JSON.stringify(studio.store.doc);
  const project=optional=>evaluateOutcomes({doc:studio.store.doc,page,projectDir:studio.projectDir,body:{targetId:'rec_save',optional}});
  const initial=project();
  assert.equal(initial.samples.length,4);
  assert.deepEqual(initial.results.map(r=>r.branches),[[0],[1],[2],[3]]);
  const changed=project('@rec_note');
  assert.deepEqual(changed.results.map(r=>r.changed),[true,false,true,false]);
  assert.equal(changed.results[2].original.page.id,page.id);
  assert.notEqual(changed.results[2].page.id,page.id);
  assert.equal(changed.results[1].page.id,page.id);
  assert.equal(before,JSON.stringify(studio.store.doc));
  assert.throws(()=>project('@not_a_field'),{code:'E_OUTCOME_INPUT'});
});

test('changing one conditional destination preserves the other cases, effects, and source object', async () => {
  const { linkChoices } = await import('../studio/web/src/project-index.mjs');
  const write = {type:'set-variable',variable:'new',value:true};
  const cases = [{when:'=var.new == false',actions:[write,{type:'link',page:'setup'}]},
    {else:true,actions:[{type:'link',page:'home'}]}];
  const routes=linkChoices({cases});
  assert.deepEqual(routes.map(r=>r.to),['setup','home']);
  const [updated]=routes[0].retarget('verify');
  assert.equal(cases[0].actions[1].page,'setup');
  assert.deepEqual(updated.cases[0].actions,[write,{type:'link',page:'verify'}]);
  assert.deepEqual(updated.cases[1],cases[1]);
  assert.deepEqual(linkChoices([write]),[]);
  assert.deepEqual(linkChoices(null)[0].retarget('home'),[{type:'link',page:'home'}]);
});

test('bounded sampling still covers the last field and avoids rewriting joint-only guards', async () => {
  const { outcomePlan } = await import('../studio/interaction-outcomes.mjs');
  const inputs=Array.from({length:9},(_,i)=>({id:'f'+i,type:'input',text:''}));
  const when='='+inputs.map(n=>'@'+n.id+" == ''").join(' && ');
  const submit={id:'send',scopedId:'screen/send',on:{click:{cases:[
    {when,actions:[{type:'show',target:'incomplete'}]},
    {else:true,actions:[{type:'link',page:'done'}]},
  ]}}};
  const plan=outcomePlan({}, {nodes:[...inputs,submit]}, 'send');
  assert.equal(plan.truncated,true);
  assert.equal(plan.optional.length,0);
  assert.equal(plan.samples.length,16);
  assert(plan.samples.every(s=>Object.keys(s.values).length===inputs.length));
  assert(Object.values(plan.samples[0].values).every(v=>v===''));
  assert(Object.values(plan.samples.at(-1).values).every(v=>v!==''));
});

test('multi-agent selector switches between Codex/AGY/DSH/Claude/ZCode and Antigravity live relay wakes up immediately with PNG', async (t) => {
  const { studio } = await setup(t);
  const chrome = await launchChrome({ headless: true, width: 1440, height: 960, dpr: 2 });
  t.after(async () => { await chrome.close(); });

  const page = await chrome.openPage(new URL("/?renderer=rust", studio.url).href);
  const wait = (expr, ms = 10000) => page.waitForFunction(expr, { timeoutMs: ms });
  await wait('window.__STUDIO_APP__?.state?.scene?.pages?.length > 0 && !!window.__STUDIO_PERF__ && window.__STUDIO_APP__.annotations.getStore().providers?.length >= 5');

  // 1. Open session popover & verify all 5 local agents exist in .agent-grid
  await page.evaluate('document.getElementById("btn-session-pill").click()');
  await wait('!document.getElementById("studio-popover").hidden && document.querySelectorAll(".agent-grid [data-agent-id]").length >= 5');
  const agentIds = await page.evaluate('Array.from(document.querySelectorAll(".agent-grid [data-agent-id]")).map(el => el.dataset.agentId)');
  for (const id of ['codex', 'agy', 'dsh', 'claude', 'zcode']) {
    assert(agentIds.includes(id), `Expected agent chip ${id} in .agent-grid, got ${JSON.stringify(agentIds)}`);
  }

  // 2. Switch across all 5 tools and verify backend provider + pill text stay in sync
  const expectedNames = { agy: 'AGY', dsh: 'DSH', claude: 'Claude Code', zcode: 'ZCode', codex: 'Codex' };
  for (const id of ['agy', 'dsh', 'claude', 'zcode', 'codex']) {
    await page.evaluate(`document.querySelector('.agent-grid [data-agent-id="${id}"]').click()`);
    await wait(`window.__STUDIO_APP__.annotations.getStore().provider === "${id}"`);
    assert.equal(studio.annotations.provider, id, `Backend provider must switch to ${id}`);
    const pillText = await page.evaluate('document.getElementById("session-pill-text").textContent');
    assert(pillText.includes(expectedNames[id]), `Pill text "${pillText}" should include "${expectedNames[id]}"`);
  }
  if (SHOT_DIR) {
    await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    writeFileSync(join(SHOT_DIR, '09_multi_agent_popover.png'), await page.screenshot());
  }
  await page.evaluate('document.getElementById("pop-close").click()');

  // 3. Antigravity live relay via /api/annotations (same path used by `studio/cli.mjs annotations`)
  const waitPromise = fetch(`${studio.url}/api/annotations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Studio-Review': 'mcp' },
    body: JSON.stringify({ action: 'await', agent: 'Antigravity', timeoutMs: 15000, includeImage: true }),
  }).then((r) => r.json());

  await wait('window.__STUDIO_APP__.annotations.getStore().liveHostConnected === true && document.getElementById("session-pill-text").textContent.includes("Antigravity")');
  const livePill = await page.evaluate('document.getElementById("session-pill-text").textContent');
  assert(livePill.includes('Antigravity'), `Expected pill to show Antigravity, got "${livePill}"`);

  // Submit a draft annotation from the canvas
  await page.evaluate(`
    window.__STUDIO_APP__.annotations.openDraft({
      kind: 'pin',
      pageId: 'home',
      nodeIds: ['home/home_title'],
      label: '水边那一道蓝光',
      anchor: { kind: 'pin', from: { u: 1, v: 0 }, to: null },
    });
  `);
  await wait('!document.getElementById("floating-bubble").hidden');
  const sendText = await page.evaluate('document.querySelector("[data-fb=send]").textContent');
  assert(sendText.includes('Antigravity'), `Expected send button to target Antigravity, got "${sendText}"`);
  await page.evaluate('document.getElementById("fb-input").value = "Antigravity 实时接力测试"; document.querySelector("[data-fb=send]").click();');

  const relayRes = await waitPromise;
  assert.equal(relayRes.ok, true);
  assert.equal(relayRes.event, 'annotations_submitted');
  assert.equal(relayRes.delivery, 'live-relay');
  assert.equal(relayRes.notes[0].writable[0].nodeId, 'home/home_title');
  assert(relayRes.mcpImages?.length > 0 && relayRes.mcpImages[0].data.length > 1000, 'Expected PNG crop in live relay payload');
  assert.deepEqual(page.scriptErrors, [], `Unexpected browser script errors: ${page.scriptErrors.join('; ')}`);
});

test('globalContext, dual visual context (overview+crop), cross-page project proposal, and unified AI panel streaming trace', async (t) => {
  const { scopeOf, packetFor, visualContextFor, evaluateProposal } = await import('../studio/annotation-scope.mjs');
  const { parseStreamEvent } = await import('../studio/review-agents.mjs');
  const { studio } = await setup(t);

  // 1. Stream parser sanity across claude / agy / dsh
  assert.deepEqual(parseStreamEvent('claude', JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '分析中' } } })), null);
  assert.deepEqual(parseStreamEvent('claude', JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'mcp__zee_studio__studio_inspect' } } })), { kind: 'tool', toolName: 'mcp__zee_studio__studio_inspect', text: '调用 mcp__zee_studio__studio_inspect' });
  assert.deepEqual(parseStreamEvent('agy', JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: '你好' } })), { kind: 'text', text: '你好' });
  assert.deepEqual(parseStreamEvent('dsh', JSON.stringify({ type: 'thinking', text: '推导样式' })), null);

  // 2. packetFor includes rich globalContext & visualContextFor returns 2 non-trivial PNGs
  const noteSel = studio.annotations.add({
    pageId: 'home',
    nodeIds: ['home/home_cta'],
    scopeMode: 'selection',
    kind: 'pin',
    text: '检查按钮与整体风格',
    baseRevision: studio.store.appliedRevision,
    contentHash: studio.store.doc.contentHash,
  });
  const storedSel = studio.annotations.find(noteSel.id);
  const scope = scopeOf(studio, storedSel);
  const pkt = packetFor(studio, storedSel, scope);
  assert.equal(pkt.scopeMode, 'selection');
  assert(pkt.globalContext?.project?.pageCount === studio.scene.pages.length);
  assert(pkt.globalContext?.siteMap?.length === studio.scene.pages.length);
  assert(pkt.globalContext?.currentPageOutline?.length > 5);
  assert(pkt.globalContext?.paletteInUse?.fills?.length > 0);
  assert(pkt.globalContext?.commandGuide?.setProperties?.includes('fill'));

  const visual = await visualContextFor(studio, storedSel, scope);
  assert.equal(visual.images.length, 2, 'selection mode must return [overview, crop]');
  assert(visual.overviewBase64.length > 5000, 'overview PNG must be a real full-board image');
  assert(visual.cropBase64.length > 2000, 'crop PNG must be a real closeup image');
  if (SHOT_DIR) {
    writeFileSync(join(SHOT_DIR, '10_global_overview.png'), Buffer.from(visual.overviewBase64, 'base64'));
    writeFileSync(join(SHOT_DIR, '11_closeup_crop.png'), Buffer.from(visual.cropBase64, 'base64'));
  }

  // 3. Cross-page project scope proposal modifies 2 pages atomically and single undo reverts both
  const spNode = studio.scene.pages[1].nodes.find((n) => n.type === 'button' || n.type === 'box');
  const noteProj = studio.annotations.add({
    pageId: 'home',
    nodeIds: [],
    scopeMode: 'project',
    kind: 'chat',
    text: '统一主色',
    baseRevision: studio.store.appliedRevision,
    contentHash: studio.store.doc.contentHash,
  });
  const storedProj = studio.annotations.find(noteProj.id);
  const origHomeFill = studio.scene.pages[0].nodes.find((n) => n.id === 'home_cta').fill;
  const origSpFill = spNode.fill;
  const crossCmds = [
    { type: 'setProperties', pageId: 'home', nodeId: 'home/home_cta', properties: { fill: '#0E7490' } },
    { type: 'setProperties', pageId: studio.scene.pages[1].id, nodeId: spNode.scopedId, properties: { fill: '#0E7490' } },
  ];
  const evProj = evaluateProposal(studio, storedProj, crossCmds);
  assert.equal(evProj.affectedPages.length, 2, `Expected 2 affected pages, got ${JSON.stringify(evProj.affectedPages.map((p) => p.pageId))}`);
  const propRes = studio.annotations.propose(storedProj, crossCmds, '已同步两页配色', 'Codex');
  assert.equal(propRes.ok, true);
  const accRes = studio.annotations.accept(storedProj, propRes.note.proposalId);
  assert.equal(accRes.ok, true);
  assert.equal(studio.scene.pages[0].nodes.find((n) => n.id === 'home_cta').fill, '#0E7490');
  assert.equal(studio.scene.pages[1].nodes.find((n) => n.id === spNode.id).fill, '#0E7490');

  const undoRes = await fetch(`${studio.url}/api/undo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'test' }),
  }).then((r) => r.json());
  assert.equal(undoRes.ok, true);
  assert.equal(studio.scene.pages[0].nodes.find((n) => n.id === 'home_cta').fill, origHomeFill);
  assert.equal(studio.scene.pages[1].nodes.find((n) => n.id === spNode.id).fill, origSpFill);

  // 4. Chrome E2E: unified AI panel composer scopes + floating bubble scopes + SSE annotation_stream rendering
  const chrome = await launchChrome({ headless: true, width: 1440, height: 960, dpr: 2 });
  t.after(async () => { await chrome.close(); });
  const page = await chrome.openPage(new URL("/?renderer=rust", studio.url).href);
  const wait = (expr, ms = 10000) => page.waitForFunction(expr, { timeoutMs: ms });
  await wait('window.__STUDIO_APP__?.state?.scene?.pages?.length > 0 && window.__STUDIO_APP__.annotations.getStore().providers?.length >= 5');
  await page.evaluate('document.querySelector(\'[data-ltab="annotations"]\').click()');
  await wait('!!document.querySelector(".ai-composer #ai-composer-input")');
  await page.evaluate('document.querySelector(\'[data-ai-scope="project"]\').click()');
  await wait('document.querySelector(".ai-anchor-chip").textContent.includes("全站")');

  // Broadcast synthetic annotation_stream event to verify live trace renders in-place
  await page.evaluate(`window.__STUDIO_APP__.annotations.onStream(${JSON.stringify({
    sessionId: studio.sessionId,
    noteId: noteSel.id,
    progress: 'Codex 正在调用 studio_inspect',
    trace: [
      { kind: 'thinking', text: '正在对比整页主图与按钮配色…' },
      { kind: 'tool', toolName: 'studio_inspect', text: '调用 studio_inspect 读取全站 Token' },
    ],
  })})`);
  await wait('document.querySelectorAll("#left-content .fb-trace-item").length === 1');
  assert(!String(await page.evaluate('document.querySelector("#left-content").innerText')).includes("正在对比整页主图与按钮配色"),"raw private reasoning must not render");
  if (SHOT_DIR) {
    await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    writeFileSync(join(SHOT_DIR, '12_unified_ai_panel.png'), await page.screenshot());
  }
  assert.deepEqual(page.scriptErrors, [], `Unexpected browser script errors: ${page.scriptErrors.join('; ')}`);
});
