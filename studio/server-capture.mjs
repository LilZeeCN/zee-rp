// CDP 截图与像素测量簇:从 server.mjs 原样搬移(this→server 参数化)。
// 全部截图共享同一个受管浏览器实例;临时涂装互斥由 withCapture 的串行队列保证。
// 公开入口经 StudioServer 上的同名一行委托调用,外部调用面不变。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildNodeIndex, sha256 } from './document.mjs';
import { RENDERER_VERSION, resolveDocumentScene } from './scene-resolver.mjs';
import { launchChrome } from './cdp.mjs';
import { collectRenderedText, contrastTextNodes, measurePixelContrast } from './pixel-truth.mjs';
import { decodePng } from './png-decode.mjs';

export async function ensureManagedBrowserPage(server) {
    if (server.managedChrome && server.managedPage) {
      const procDead = Boolean(
        server.managedChrome.proc &&
        (server.managedChrome.proc.exitCode !== null || server.managedChrome.proc.signalCode !== null)
      );
      if (!procDead && !server.managedPage.closed) {
        try {
          const currentHref = await server.managedPage.evaluate('location.href').catch(() => '');
          if (currentHref.startsWith(server.url)) {
            return server.managedPage;
          }
          await server.managedPage.navigate(`${server.url}/?clientId=managed_renderer`);
          await server.managedPage.waitForFunction('Boolean(window.__STUDIO_APP__ && window.__STUDIO_RENDERED_REVISION__ >= 1)', 10000);
          return server.managedPage;
        } catch (err) {
          if (!server.ownsManagedChrome) throw err;
        }
      } else if (!server.ownsManagedChrome) {
        throw Object.assign(new Error('共享浏览器连接已关闭，无法执行截图渲染'), { code: 'E_RENDERER_CLOSED' });
      }
      if (server.ownsManagedChrome) {
        try { await server.managedChrome.close(); } catch {}
        server.managedChrome = null;
        server.managedPage = null;
      }
    }
    const chrome = await launchChrome({ headless: true, width: 1440, height: 1050, dpr: 2 });
    let page = null;
    try {
      page = await chrome.openPage(`${server.url}/?clientId=managed_renderer`);
      await page.waitForFunction('Boolean(window.__STUDIO_APP__ && window.__STUDIO_RENDERED_REVISION__ >= 1)', 10000);
    } catch (error) {
      const state = page
        ? await page.evaluate('({url:location.href,ready:document.readyState,app:!!window.__STUDIO_APP__,revision:window.__STUDIO_RENDERED_REVISION__})').catch(() => null)
        : null;
      const scriptErrors = page?.scriptErrors || [];
      try { await chrome.close(); } catch {}
      server.managedChrome = null;
      server.managedPage = null;
      throw Object.assign(new Error(`画布初始化未完成：${JSON.stringify({ state, errors: scriptErrors })}`), { code: 'E_RENDERER_STARTUP', stage: 'browser-initialization', cause: error });
    }
    server.managedChrome = chrome;
    server.managedPage = page;
    return server.managedPage;
  }

export async function waitForRenderedRevision(server, targetRevision = server.store.appliedRevision, { timeoutMs = 4000, simulateHang = false } = {}) {
    if (simulateHang) {
      await new Promise(r => setTimeout(r, timeoutMs + 20));
      throw Object.assign(
        new Error(`等待版本 rev ${targetRevision} 浏览器渲染超时 (${timeoutMs}ms)`),
        { code: 'E_RENDER_TIMEOUT', targetRevision, renderedRevision: server.renderedRevision }
      );
    }

    if (server.renderedRevision >= targetRevision && server.lastRenderConfirm?.contentHash === server.store.doc.contentHash) {
      return server.lastRenderConfirm;
    }

    // If no external SSE browser client is connected, or to guarantee immediate render confirmation, sync managed page
    const waitPromise = new Promise((resolveWait, rejectWait) => {
      const timer = setTimeout(() => {
        server.renderWaiters = server.renderWaiters.filter(w => w.timer !== timer);
        rejectWait(
          Object.assign(
            new Error(`等待版本 rev ${targetRevision} 浏览器渲染超时 (${timeoutMs}ms)`),
            { code: 'E_RENDER_TIMEOUT', targetRevision, renderedRevision: server.renderedRevision }
          )
        );
      }, timeoutMs);
      server.renderWaiters.push({ targetRevision, timer, resolve: resolveWait, reject: rejectWait });
    });

    const syncManagedRenderer = () => {
      const expectedHash = server.store.doc.contentHash;
      server.ensureManagedBrowserPage()
        .then(async page => {
          await page.evaluate(`(async () => {
            if (window.__STUDIO_RENDERED_REVISION__ !== ${targetRevision} || window.__STUDIO_RENDERED_HASH__ !== ${JSON.stringify(expectedHash)}) {
              const res = await fetch('/api/context');
              const data = await res.json();
              if (window.__STUDIO_STATE__ && window.__STUDIO_APP__) {
                window.__STUDIO_STATE__.doc = data.doc;
                window.__STUDIO_STATE__.scene = data.scene;
                window.__STUDIO_STATE__.appliedRevision = data.appliedRevision;
                window.__STUDIO_STATE__.durableRevision = data.durableRevision;
                window.__STUDIO_APP__.selectNodes(window.__STUDIO_STATE__.selectedIds || [], window.__STUDIO_STATE__.activePageId);
                if (document.fonts && document.fonts.ready) await document.fonts.ready;
                void document.body.offsetHeight;
                await Promise.race([new Promise(r => requestAnimationFrame(r)), new Promise(r => setTimeout(r, 16))]);
                window.__STUDIO_RENDERED_REVISION__ = data.appliedRevision;
                window.__STUDIO_RENDERED_HASH__ = data.contentHash;
                await fetch('/api/render-confirm', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    clientId: 'managed_renderer',
                    sessionId: data.sessionId,
                    renderedRevision: data.appliedRevision,
                    contentHash: data.contentHash,
                  })
                });
              }
            }
          })()`);
        })
        .catch(() => {});
    };

    if (server.sseClients.size === 0) {
      syncManagedRenderer();
    } else {
      const fallbackTimer = setTimeout(() => {
        if (server.renderedRevision < targetRevision) syncManagedRenderer();
      }, 40);
      waitPromise.finally(() => clearTimeout(fallbackTimer)).catch(() => {});
    }

    return waitPromise;
  }


  // All captures share one managed browser. Temporary paint changes must not overlap.
export function withCapture(server, action) {
    const pending = (server.captureQueue || Promise.resolve()).then(action);
    server.captureQueue = pending.catch(() => {});
    return pending;
  }

export function capturePixelContrast(server, pageId, options = {}) {
    return server.withCapture(() => server._capturePixelContrast(pageId, options));
  }

export async function _capturePixelContrast(server, pageId, { dpr = 2 } = {}) {
    if (!Number.isFinite(dpr) || dpr < 0.5 || dpr > 4) {
      throw Object.assign(new Error('dpr 必须在 0.5–4 之间'), { code: 'E_PIXEL_DPR' });
    }
    const revision = server.store.appliedRevision, contentHash = server.store.doc.contentHash;
    const target = server.scene.pages.find(p => p.id === pageId);
    if (!target) throw Object.assign(new Error(`页面不存在：${pageId}`), { code: 'E_PAGE_NOT_FOUND' });
    const candidates = contrastTextNodes(target);
    const page = await server.ensureManagedBrowserPage();
    let styleInstalled = false;
    try {
      await page.evaluate(`(() => {
        const style = document.createElement('style');
        style.id = 'studio-pixel-paint';
        style.textContent = '.studio-node, .studio-node * { animation-play-state:paused!important; transition:none!important; caret-color:transparent!important; }';
        document.head.append(style);
      })()`);
      styleInstalled = true;
      await server._captureScreenshot({ revision, pageId, dpr });
      await page.evaluate("document.body.classList.add('studio-capture')");
      const geometry = await page.evaluate(`(${collectRenderedText.toString()})(${JSON.stringify(pageId)}, ${JSON.stringify(candidates.map(n => ({ id: n.id, fontSize: n.fontSize, fontWeight: n.fontWeight })))})`);
      const { clip, boxes } = geometry;
      const missingIds = target.nodes.filter(n => n.assetMissing || (n.type === 'image' && n.src?.startsWith('assets/') && !existsSync(join(server.projectDir, n.src)))).map(n => n.id);
      // Measure visibility before the reference-mask pass forces opacity to 1.
      const missingPaint = await page.evaluate(`(() => {
        const ids = new Set(${JSON.stringify(missingIds)}), clip = ${JSON.stringify(geometry.clip)};
        const board = [...document.querySelectorAll('.artboard-wrapper')].find(el => el.dataset.artboardId === ${JSON.stringify(pageId)});
        return [...(board?.querySelectorAll('.studio-node') || [])].filter(el => ids.has(el.dataset.nodeId)).flatMap(el => {
          for (let p = el; p; p = p.parentElement) {
            const style = getComputedStyle(p);
            if (Number(style.opacity) === 0 || style.display === 'none' || style.visibility === 'hidden') return [];
          }
          const r = el.getBoundingClientRect();
          return [{ x: r.x + scrollX - clip.x, y: r.y + scrollY - clip.y, w: r.width, h: r.height }];
        });
      })()`);

      const screenshot = () => page.screenshot({ clip: { ...clip, scale: 1 }, captureBeyondViewport: true });
      const png = await screenshot();
      await page.evaluate(`(() => {
        const glyphSel = '[data-studio-hide-glyphs], [data-studio-hide-glyphs] > .studio-text-span, [data-studio-hide-glyphs] > .studio-text-content, [data-studio-hide-glyphs] > .studio-text-content > .studio-text-span';
        document.getElementById('studio-pixel-paint').textContent +=
          glyphSel + ' { -webkit-text-fill-color:transparent!important; -webkit-text-stroke-color:transparent!important; text-shadow:none!important; text-decoration-color:transparent!important; }' +
          '[data-studio-ignore-glyphs], [data-studio-ignore-glyphs] * { -webkit-text-fill-color:currentColor!important; }';
        for (const el of document.querySelectorAll(glyphSel)) {
          if (getComputedStyle(el).backgroundClip === 'text') {
            el.setAttribute('data-studio-original-paint', el.getAttribute('style') || '');
            el.style.setProperty('background-image', 'none', 'important');
          }
        }
      })()`);
      const backgroundPng = await screenshot();
      // Render the same browser glyphs without scene paint or occluders. This
      // reference mask exposes lost strokes inside a character, not just lost words.
      await page.evaluate(`(() => {
        const glyphSel = '[data-studio-hide-glyphs], [data-studio-hide-glyphs] > .studio-text-span, [data-studio-hide-glyphs] > .studio-text-content, [data-studio-hide-glyphs] > .studio-text-content > .studio-text-span';
        document.getElementById('studio-pixel-paint').textContent +=
          '.artboard-outer, .artboard-screen { background:#000!important; }' +
          '.studio-node, .studio-node * { background:none!important; border-color:transparent!important; box-shadow:none!important; text-shadow:none!important; text-decoration:none!important; color:transparent!important; -webkit-text-fill-color:transparent!important; -webkit-text-stroke:0!important; opacity:1!important; filter:none!important; backdrop-filter:none!important; mix-blend-mode:normal!important; mask:none!important; clip-path:none!important; overflow:visible!important; }' +
          '.studio-node img, .studio-node svg, .artboard-island, .artboard-home-indicator, [data-studio-ignore-glyphs], [data-studio-ignore-glyphs] * { visibility:hidden!important; }' +
          glyphSel + ' { color:#fff!important; -webkit-text-fill-color:#fff!important; }';
      })()`);
      const inkPng = await screenshot();
      if (revision !== server.store.appliedRevision || contentHash !== server.store.doc.contentHash) {
        throw Object.assign(new Error('像素测量期间文档版本已变化，请重试'), { code: 'E_PIXEL_REVISION_CHANGED' });
      }
      // Missing source images must not be certified from their placeholder paint.
      for (const box of boxes) {
        if (missingPaint.some(n => box.glyphs.some(g => n.x < g.x + g.w && n.x + n.w > g.x && n.y < g.y + g.h && n.y + n.h > g.y))) box.reason = 'missing-image-resource';
      }
      const image = decodePng(png);
      const results = measurePixelContrast(png, boxes, { backgroundPng, inkPng, scale: image.width / clip.w, scaleY: image.height / clip.h });
      return { pageId, source: 'pixel', method: 'glyph-difference', dpr: geometry.dpr, revision, contentHash,
        board: { w: target.board.screenW, h: target.board.screenH }, results };
    } finally {
      if (styleInstalled) await page.evaluate(`(() => {
        document.getElementById('studio-pixel-paint')?.remove();
        document.querySelectorAll('[data-studio-hide-glyphs]').forEach(el => el.removeAttribute('data-studio-hide-glyphs'));
        document.body.classList.remove('studio-capture');
        document.querySelectorAll('[data-studio-original-paint]').forEach(el => {
          el.setAttribute('style', el.getAttribute('data-studio-original-paint'));
          el.removeAttribute('data-studio-original-paint');
        });
      })()`);
    }
  }

export async function measureDesignMetrics(server, pageId, { thresholds, pixelTruth = true } = {}) {
    const { computeDesignMetrics } = await import('./design-metrics.mjs');
    let pixelContrast = null, fallbackReason = null;
    if (!server.scene.pages.some(p => p.id === pageId)) throw Object.assign(new Error(`页面不存在：${pageId}`), { code: 'E_PAGE_NOT_FOUND' });
    if (pixelTruth) {
      try { pixelContrast = (await server.capturePixelContrast(pageId)).results; }
      catch (err) { fallbackReason = `${err.code || 'E_PIXEL_CAPTURE'}: ${err.message}`; }
    }
    const result = computeDesignMetrics(server.scene.pages.find(p => p.id === pageId), {
      thresholds, doc: server.store.doc, pixelContrast,
    });
    if (fallbackReason) result.metrics.contrast.fallbackReason = fallbackReason;
    return { ...result, baseRevision: server.store.appliedRevision, contentHash: server.store.doc.contentHash };
  }

export function captureScreenshot(server, options = {}) {
    return server.withCapture(() => server._captureScreenshot(options));
  }

export async function _captureScreenshot(server, {
    revision = server.store.appliedRevision,
    region = null,
    pageId = null,
    nodeId = null,
    panelStates = null,
    outPath = null,
    timeoutMs = 5000,
    simulateHang = false,
    includeImage = false,
    dpr = 2,
  } = {}) {
    if (revision > server.store.appliedRevision) {
      throw Object.assign(
        new Error(`请求的截图版本 rev ${revision} 大于当前最新文档版本 rev ${server.store.appliedRevision}`),
        { code: 'E_FUTURE_REVISION', requestedRevision: revision, currentRevision: server.store.appliedRevision }
      );
    }

    const targetPageId = pageId || server.store.doc.pages[0]?.id || 'home';
    let tempDoc = null;
    let tempScene = null;
    let appliedPanelStates = null;
    if (panelStates !== null && panelStates !== undefined) {
      if (typeof panelStates !== 'object' || Array.isArray(panelStates)) {
        throw Object.assign(new Error('panelStates 必须是 { [panelId]: stateId } 对象'), { code: 'E_INVALID_PANEL_STATES' });
      }
      const entries = Object.entries(panelStates);
      if (entries.length > 0) {
        tempDoc = structuredClone(server.store.doc);
        const tempIdx = buildNodeIndex(tempDoc);
        appliedPanelStates = {};
        for (const [panelKey, rawStateId] of entries) {
          const panelEntry = tempIdx.resolve(panelKey, targetPageId);
          if (!panelEntry || panelEntry.node?.type !== 'dynamic-panel') {
            throw Object.assign(new Error(`未找到动态面板 "${panelKey}"`), { code: 'E_NODE_NOT_FOUND', nodeId: panelKey });
          }
          const stateIdStr = String(rawStateId ?? '').trim();
          const afterColon = stateIdStr.includes(':') ? stateIdStr.split(':').pop() : stateIdStr;
          const bareStateCandidate = afterColon.includes('/') ? afterColon.split('/').pop() : afterColon;
          const matchedState = (panelEntry.node.states || []).find(
            st => st.id === stateIdStr || st.name === stateIdStr || st.id === bareStateCandidate || st.name === bareStateCandidate
          );
          if (!matchedState) {
            throw Object.assign(
              new Error(`动态面板 "${panelKey}" 中不存在状态 "${stateIdStr}"`),
              {
                code: 'E_PANEL_STATE_NOT_FOUND',
                nodeId: panelKey,
                stateId: stateIdStr,
                availableStates: (panelEntry.node.states || []).map(st => st.id),
              }
            );
          }
          panelEntry.node.activeState = matchedState.id;
          appliedPanelStates[panelEntry.id] = matchedState.id;
        }
        tempScene = resolveDocumentScene(tempDoc, { projectDir: server.projectDir });
      }
    }

    if (!simulateHang) {
      await server.ensureManagedBrowserPage();
    }
    await server.waitForRenderedRevision(revision, { timeoutMs, simulateHang });
    const page = await server.ensureManagedBrowserPage();

    // Ensure the managed page has rendered the exact requested revision and active page
    const activeScene = tempScene || server.scene;
    const board = activeScene.pages.find(pg => pg.id === targetPageId)?.board;
    if (board) {
      // The capture renderer must fit the artboard inside the canvas viewport;
      // clipping a larger board otherwise includes the Inspector over its right edge.
      await page.send('Emulation.setDeviceMetricsOverride', {
        width: Math.max(1440, Math.ceil(board.totalW + 850)),
        height: Math.max(900, Math.ceil(board.totalH + 240)),
        deviceScaleFactor: dpr,
        mobile: false,
      });
    }

    try {
      if (tempDoc && tempScene) {
        await page.evaluate(`(async () => {
          const overrideDoc = ${JSON.stringify(tempDoc)};
          const overrideScene = ${JSON.stringify(tempScene)};
          if (window.__STUDIO_STATE__ && window.__STUDIO_APP__) {
            if (window.__STUDIO_APP__.state.mode !== 'design') document.querySelector('[data-mode="design"]')?.click();
            window.__STUDIO_STATE__.doc = overrideDoc;
            window.__STUDIO_STATE__.scene = overrideScene;
            window.__STUDIO_APP__.selectNodes([], ${JSON.stringify(targetPageId)});
            const pg = window.__STUDIO_STATE__?.scene?.pages?.find(p => p.id === ${JSON.stringify(targetPageId)});
            if (pg) window.__STUDIO_APP__.setPanZoom(40 - (pg._stageX ?? 60), 40 - (pg._stageY ?? 40), 1);
          }
          if (document.fonts && document.fonts.ready) await document.fonts.ready;
          const imgs = [...document.querySelectorAll('#canvas-stage img')];
          await Promise.all(imgs.map(img => img.complete ? Promise.resolve() : new Promise(r => { img.onload = r; img.onerror = r; setTimeout(r, 1000); })));
          await new Promise(r => requestAnimationFrame(r));
        })()`);
      } else {
        await page.evaluate(`(async () => {
          if (window.__STUDIO_APP__) {
            if (window.__STUDIO_APP__.state.mode !== 'design') document.querySelector('[data-mode="design"]')?.click();
            window.__STUDIO_APP__.selectNodes([], ${JSON.stringify(targetPageId)});
            const pg = window.__STUDIO_STATE__?.scene?.pages?.find(p => p.id === ${JSON.stringify(targetPageId)});
            if (pg) window.__STUDIO_APP__.setPanZoom(40 - (pg._stageX ?? 60), 40 - (pg._stageY ?? 40), 1);
          }
          if (window.__STUDIO_RENDERED_REVISION__ !== ${revision} || window.__STUDIO_STATE__?.activePageId !== ${JSON.stringify(targetPageId)}) {
            const res = await fetch('/api/context');
            const data = await res.json();
            if (window.__STUDIO_STATE__ && window.__STUDIO_APP__) {
              window.__STUDIO_STATE__.doc = data.doc;
              window.__STUDIO_STATE__.scene = data.scene;
              window.__STUDIO_STATE__.appliedRevision = data.appliedRevision;
              window.__STUDIO_STATE__.durableRevision = data.durableRevision;
              window.__STUDIO_APP__.selectNodes([], ${JSON.stringify(targetPageId)});
            }
            if (document.fonts && document.fonts.ready) await document.fonts.ready;
            const imgs = [...document.querySelectorAll('#canvas-stage img')];
            await Promise.all(imgs.map(img => img.complete ? Promise.resolve() : new Promise(r => { img.onload = r; img.onerror = r; setTimeout(r, 1000); })));
            await new Promise(r => requestAnimationFrame(r));
            window.__STUDIO_RENDERED_REVISION__ = data.appliedRevision;
            window.__STUDIO_RENDERED_HASH__ = data.contentHash;
          }
        })()`);
      }

      // Device viewport changes and SSE renders commit asynchronously in Chromium.
      // Wait for compositor frames even when the document revision did not change.
      // Font/image readiness and two compositor frames must complete before
      // measuring the clip; large boards on a cold managed renderer otherwise
      // can be captured before lower tiles enter the compositor.
      await page.evaluate(`(async () => {
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 16))));
      })()`);
      const renderCheck = await page.evaluate(`(() => {
        const boardWrap = document.querySelector('.artboard-wrapper[data-artboard-id=${JSON.stringify(targetPageId)}]');
        const targetEl = (() => {
          const rawId = ${JSON.stringify(nodeId)};
          if (!rawId) return boardWrap?.querySelector('.artboard-outer') || document.getElementById('screen-root');
          const norm = String(rawId).replace(/:/g, '/');
          const scopedPrefix = ${JSON.stringify(targetPageId)} + '/';
          const bare = norm.startsWith(scopedPrefix) ? norm.slice(scopedPrefix.length) : norm;
          const root = boardWrap || document;
          return root.querySelector('.studio-node[data-scoped-id=' + JSON.stringify(norm) + ']')
            || root.querySelector('.studio-node[data-scoped-id=' + JSON.stringify(scopedPrefix + bare) + ']')
            || [...root.querySelectorAll('.studio-node')].find(el => {
              const sid = el.getAttribute('data-scoped-id') || '';
              return el.getAttribute('data-node-id') === bare || sid.endsWith('/' + bare);
            })
            || document.querySelector('.studio-node[data-node-id=' + JSON.stringify(rawId) + ']');
        })();
        if (!targetEl) return null;
        const r = targetEl.getBoundingClientRect();
        return {
          pageId: targetEl.closest('.artboard-wrapper')?.getAttribute('data-artboard-id'),
          renderedRevision: window.__STUDIO_RENDERED_REVISION__,
          contentHash: window.__STUDIO_RENDERED_HASH__,
          rect: { x: Math.max(0, Math.round(r.left)), y: Math.max(0, Math.round(r.top)), w: Math.round(r.width), h: Math.round(r.height) },
        };
      })()`);

      if (nodeId && !renderCheck) {
        throw Object.assign(new Error(`页面 "${targetPageId}" 中未找到可见节点 "${nodeId}"`), { code: 'E_NODE_NOT_FOUND', pageId: targetPageId, nodeId });
      }
      if (renderCheck?.pageId !== targetPageId) throw Object.assign(new Error('实际截取画板与请求页面不一致'), { code: 'E_SCREENSHOT_PAGE_MISMATCH' });

      if (!renderCheck || renderCheck.renderedRevision < revision) {
        throw Object.assign(
          new Error(`截图失败：浏览器渲染版本 (${renderCheck?.renderedRevision}) 未达到请求版本 (${revision})`),
          { code: 'E_SCREENSHOT_REVISION_MISMATCH', requestedRevision: revision, renderedRevision: renderCheck?.renderedRevision }
        );
      }

      if (region) {
        const r = renderCheck.rect;
        renderCheck.rect = { x:r.x+board.shellPad+region.x, y:r.y+board.shellPad+region.y, w:region.w, h:region.h };
      }
      // The workspace has floating panels above the canvas. Only the dedicated
      // capture page hides them; document geometry and the human UI stay intact.
      await page.evaluate("document.body.classList.add('studio-capture')");
      let buf;
      let captureStability = { attempts: 0, stable: false };
      try {
        // Annotate the dedicated capture DOM only. Ordinary screenshots and exports stay clean.
        if (region?.highlight) {
          await page.evaluate(`(() => {
            const {selection:s,arrow,label}=${JSON.stringify(region.highlight)};
            const mark=document.createElement('div');
            mark.id='studio-capture-marker';
            Object.assign(mark.style,{position:'absolute',pointerEvents:'none',left:s.x+'px',top:s.y+'px',
              width:s.w+'px',height:s.h+'px',outline:'1.5px solid #dd3057',zIndex:'2147483647'});
            const tag=document.createElement('span');
            tag.textContent=label;
            Object.assign(tag.style,{position:'absolute',bottom:'100%',left:'0',whiteSpace:'nowrap',font:'11px/17px monospace',
              padding:'0 4px',background:'#dd3057',color:'#fff'});
            mark.appendChild(tag);
            if(arrow.length) {
              const [a,b]=arrow, leader=document.createElement('div');
              Object.assign(leader.style,{position:'absolute',left:(a.x-s.x)+'px',top:(a.y-s.y)+'px',height:'2px',
                width:Math.hypot(b.x-a.x,b.y-a.y)+'px',transformOrigin:'left center',background:'#dd3057',
                transform:'rotate('+Math.atan2(b.y-a.y,b.x-a.x)+'rad)'});
              const head=document.createElement('span');
              Object.assign(head.style,{position:'absolute',right:'-1px',top:'-4px',borderLeft:'10px solid #dd3057',
                borderTop:'5px solid transparent',borderBottom:'5px solid transparent'});
              leader.appendChild(head);mark.appendChild(leader);
            }
            document.getElementById('screen-root').appendChild(mark);
          })()`);
        }
        const clip = {
          x: renderCheck.rect.x,
          y: renderCheck.rect.y,
          w: Math.max(10, renderCheck.rect.w),
          h: Math.max(10, renderCheck.rect.h),
          scale: 1,
        };
        // Warm the tile raster once on cold/large captures; discard this frame.
        // A frame immediately after render confirmation can otherwise return
        // a partially painted board on macOS headless Chromium.
        if (!nodeId) {
          await page.screenshot({ captureBeyondViewport: true, clip });
          await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        }
        const maxAttempts = 4;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          const candidate = await page.screenshot({
            captureBeyondViewport: true,
            // DPR already supplies the 2x pixels. Multiplying clip scale as well
            // produced 4x images (with incorrect metadata) and huge effect surfaces.
            clip,
          });
          captureStability.attempts = attempt;
          if (buf && candidate.equals(buf)) {
            captureStability.stable = true;
            buf = candidate;
            break;
          }
          buf = candidate;
          await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        }
      } finally {
        await page.evaluate("document.getElementById('studio-capture-marker')?.remove(); document.body.classList.remove('studio-capture')");
      }

      const imageSha = sha256(buf);
      let savedPath = null;
      if (outPath) {
        savedPath = resolve(outPath);
        mkdirSync(dirname(savedPath), { recursive: true });
        writeFileSync(savedPath, buf);
      }

      return {
        ok: true,
        revision: server.store.appliedRevision,
        durableRevision: server.store.durableRevision,
        renderedRevision: renderCheck.renderedRevision,
        contentHash: server.store.doc.contentHash,
        rendererVersion: RENDERER_VERSION,
        pageId: targetPageId,
        nodeId: nodeId || null,
        ...(appliedPanelStates ? { panelStates: appliedPanelStates, previewOnly: true } : {}),
        width: renderCheck.rect.w * dpr,
        height: renderCheck.rect.h * dpr,
        sha256: imageSha,
        captureStability,
        outPath: savedPath,
        base64: outPath ? undefined : buf.toString('base64'),
        ...(includeImage ? { mcpImages: [{ mimeType: 'image/png', data: buf.toString('base64') }], base64: undefined } : {}),
      };
    } finally {
      if (tempDoc && tempScene) {
        await page.evaluate(`(async () => {
          const res = await fetch('/api/context');
          const data = await res.json();
          if (window.__STUDIO_STATE__ && window.__STUDIO_APP__) {
            window.__STUDIO_STATE__.doc = data.doc;
            window.__STUDIO_STATE__.scene = data.scene;
            window.__STUDIO_STATE__.appliedRevision = data.appliedRevision;
            window.__STUDIO_STATE__.durableRevision = data.durableRevision;
            window.__STUDIO_APP__.selectNodes([], ${JSON.stringify(targetPageId)});
            window.__STUDIO_RENDERED_REVISION__ = data.appliedRevision;
            window.__STUDIO_RENDERED_HASH__ = data.contentHash;
          }
        })()`).catch(() => {});
      }
    }
  }
