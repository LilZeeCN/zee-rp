// Hardware-accelerated canvas playback for Rust WASM Display List.
// Zero HTML/DOM nodes are ever created for canvas shapes.

import { OP } from './wasm-bridge.mjs';

function rgbaCss(r, g, b, a) {
  return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a})`;
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r || 0, w / 2, h / 2));
  ctx.beginPath();
  if (rad <= 0.2) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function mapCanvasFont(family, size, weight, italic = false) {
  const w = Math.round((weight || 400) / 100) * 100;
  const fam = family || 'PingFang SC';
  const stack = fam === 'Songti SC'
    ? `"Songti SC", "STSong", Georgia, serif`
    : fam === 'Kaiti SC'
      ? `"Kaiti SC", "STKaiti", serif`
      : fam === 'Georgia'
        ? `Georgia, "Songti SC", serif`
        : `"${fam}", "Inter", -apple-system, "PingFang SC", sans-serif`;
  return `${italic ? 'italic ' : ''}${w} ${size}px ${stack}`;
}

export class GpuCanvasRenderer {
  constructor(canvas, engine, onRedrawRequested) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    this.engine = engine;
    this.onRedrawRequested = onRedrawRequested;
    this.images = new Map(); // src -> Image | 'loading' | 'error'
    this.paths = new Map(); // svgD -> Path2D
    this.lastPaintMs = 0;
    this.lastTotalMs = 0;
    this.dpr = window.devicePixelRatio || 1;
    this.width = 1440;
    this.height = 900;
    this.marquee = null; // { x1, y1, x2, y2 }
    this.annotationDrag = null; // { x1, y1, x2, y2, arrow }
    this.proposalOverlay = null; // { pageId, page, mode: 'before'|'after'|'curtain'|'ghost', split: 0.5 }
    this.pulsePhase = 0;
    this.dragPreview = null; // { nodeIds: Set, dx, dy }
    this.spreadPanel = null; // { pageId, node, states }
    this.previewMode = false;
    this.previewHoverRect = null; // { x, y, w, h } in world coords
    this.lastCurtainX = null;
    this.theme = 'dark';

    // Per-artboard multi-LOD offscreen tile cache (Figma / Skia tile-cache architecture)
    this.boardCache = new Map(); // pageIdx -> { canvas, tileScale, padL, padT, padR, padB, rev, theme, tw, th, lastUsedFrame, pixels }
    this.boardRevs = new Map(); // pageIdx -> number
    this.imageUsers = new Map(); // imageKey -> Set<pageIdx>
    this.livePageIdx = null;
    this._liveTimer = null;
    this._bakingPageIdx = -1;
    this._frameCounter = 0;
    this._pageFingerprints = [];
    this._maxCachePixels = 48_000_000;
    this._lastTileHitCount = 0;
    this._lastBakeCount = 0;
    this._boardOpsMs = 0;
    this._lastRenderZoom = -1;
    this._lastZoomChangeAt = 0;
    this._zoomSettleTimer = null;

    // Hot-path caches (zero per-frame gradient/pattern/measureText churn)
    this._bgGlow = null;
    this._bgGlowKey = '';
    this._dotPatternCache = new Map();
    this._titleCache = new Map();
    this._textWrapCache = new Map();

    this.resize();
  }

  _bumpBoardRev(pageIdx) {
    this.boardRevs.set(pageIdx, (this.boardRevs.get(pageIdx) || 0) + 1);
  }

  invalidateBoard(pageIdx) {
    if (pageIdx == null || pageIdx < 0) return;
    this._bumpBoardRev(pageIdx);
    this.boardCache.delete(pageIdx);
  }

  invalidateAllBoards() {
    this.boardCache.clear();
    this._titleCache.clear();
    for (const k of this.boardRevs.keys()) {
      this._bumpBoardRev(k);
    }
  }

  markBoardLive(pageIdx) {
    if (pageIdx == null || pageIdx < 0) return;
    if (this.livePageIdx !== null && this.livePageIdx !== pageIdx) {
      this.invalidateBoard(this.livePageIdx);
    }
    this.livePageIdx = pageIdx;
    this.engine.setLivePage?.(pageIdx);
    this.invalidateBoard(pageIdx);
    clearTimeout(this._liveTimer);
    this._liveTimer = setTimeout(() => {
      const prev = this.livePageIdx;
      this.livePageIdx = null;
      this.engine.setLivePage?.(-1);
      if (prev != null && prev >= 0) {
        this.invalidateBoard(prev);
      }
      this.onRedrawRequested?.();
    }, 240);
  }

  syncScene(scene) {
    const pages = scene?.pages || [];
    const nextFps = new Array(pages.length);
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const fp = JSON.stringify([p.id, p.name, p.board, p.nodes]);
      nextFps[i] = fp;
      if (this._pageFingerprints[i] !== fp) {
        this.invalidateBoard(i);
      }
    }
    for (let i = pages.length; i < this._pageFingerprints.length; i++) {
      this.boardCache.delete(i);
    }
    for (const k of this.boardCache.keys()) {
      if (k >= pages.length) this.boardCache.delete(k);
    }
    this._pageFingerprints = nextFps;
    if (this.livePageIdx != null && this.livePageIdx >= pages.length) {
      this.livePageIdx = null;
      this.engine.setLivePage?.(-1);
    }
  }

  _evictCacheIfNeeded() {
    let totalPixels = 0;
    for (const entry of this.boardCache.values()) {
      totalPixels += entry.pixels;
    }
    if (totalPixels <= this._maxCachePixels) return;
    const entries = [...this.boardCache.entries()].sort((a, b) => a[1].lastUsedFrame - b[1].lastUsedFrame);
    for (const [k, entry] of entries) {
      if (totalPixels <= this._maxCachePixels * 0.8) break;
      this.boardCache.delete(k);
      totalPixels -= entry.pixels;
    }
  }

  _getDotPattern(ctx, stepPx, isLight) {
    const qStep = Math.max(8, Math.round(stepPx * 2) / 2);
    const key = `${isLight ? 'L' : 'D'}|${qStep}`;
    let entry = this._dotPatternCache.get(key);
    if (!entry) {
      if (this._dotPatternCache.size >= 24) {
        this._dotPatternCache.delete(this._dotPatternCache.keys().next().value);
      }
      const scale = 2; // crisp dots on Retina
      const tile = document.createElement('canvas');
      tile.width = Math.max(1, Math.round(qStep * scale));
      tile.height = Math.max(1, Math.round(qStep * scale));
      const tctx = tile.getContext('2d');
      tctx.fillStyle = isLight ? 'rgba(0,0,0,0.09)' : 'rgba(255,255,255,0.07)';
      tctx.fillRect(0, 0, Math.max(1, Math.round(1.1 * scale)), Math.max(1, Math.round(1.1 * scale)));
      const pattern = ctx.createPattern(tile, 'repeat');
      if (pattern && typeof DOMMatrix !== 'undefined' && pattern.setTransform) {
        pattern.setTransform(new DOMMatrix().scale(1 / scale, 1 / scale));
      }
      entry = { tile, pattern, qStep };
      this._dotPatternCache.set(key, entry);
    }
    return entry;
  }

  _computeArtboardTitle(ctx, cam, x, y, tw, sw, sh, active, name) {
    const boardPxW = tw * cam.zoom;
    if (boardPxW < 76 && !active) return null;

    const sx = x * cam.zoom + cam.panX;
    const sy = y * cam.zoom + cam.panY;
    const showDim = boardPxW >= 115;
    const bucketW = Math.round(boardPxW / 8);
    const key = `${name}|${bucketW}|${active ? 1 : 0}|${Math.round(sw)}x${Math.round(sh)}|${showDim ? 1 : 0}`;
    let info = this._titleCache.get(key);
    if (!info) {
      if (this._titleCache.size >= 512) {
        this._titleCache.delete(this._titleCache.keys().next().value);
      }
      const dimText = `${Math.round(sw)}×${Math.round(sh)}`;
      const dimReserve = showDim ? 68 : 0;
      const maxTitleW = Math.max(12, boardPxW - dimReserve - 6);
      ctx.font = `${active ? '600' : '500'} 12px -apple-system, "SF Pro Display", "PingFang SC", sans-serif`;
      let drawName = name;
      let nameW = ctx.measureText(drawName).width;
      if (nameW > maxTitleW) {
        while (drawName.length > 1 && ctx.measureText(`${drawName}…`).width > maxTitleW) {
          drawName = drawName.slice(0, -1);
        }
        drawName = `${drawName}…`;
        nameW = ctx.measureText(drawName).width;
      }
      let dimW = 0;
      if (showDim) {
        ctx.font = '400 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        dimW = ctx.measureText(dimText).width;
      }
      info = { drawName, nameW, dimText, dimW, showDim: showDim && nameW + dimW + 14 <= boardPxW };
      this._titleCache.set(key, info);
    }
    return { sx, sy: sy - 8, active, info };
  }

  _drawArtboardTitlesBatch(ctx, titles, isLight) {
    if (!titles.length) return;
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'left';

    // Pass 1: inactive titles (single font + single fillStyle state)
    ctx.font = '500 12px -apple-system, "SF Pro Display", "PingFang SC", sans-serif';
    ctx.fillStyle = isLight ? 'rgba(29,29,31,0.52)' : 'rgba(245,245,247,0.48)';
    for (let k = 0; k < titles.length; k++) {
      const t = titles[k];
      if (!t.active) ctx.fillText(t.info.drawName, t.sx + 2, t.sy);
    }

    // Pass 2: active title(s)
    let hasActive = false;
    for (let k = 0; k < titles.length; k++) {
      if (titles[k].active) { hasActive = true; break; }
    }
    if (hasActive) {
      ctx.font = '600 12px -apple-system, "SF Pro Display", "PingFang SC", sans-serif';
      ctx.fillStyle = isLight ? '#007AFF' : '#409CFF';
      for (let k = 0; k < titles.length; k++) {
        const t = titles[k];
        if (t.active) ctx.fillText(t.info.drawName, t.sx + 2, t.sy);
      }
    }

    // Pass 3: dimension labels (only when zoomed in enough)
    let hasDim = false;
    for (let k = 0; k < titles.length; k++) {
      if (titles[k].info.showDim) { hasDim = true; break; }
    }
    if (hasDim) {
      ctx.font = '400 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = isLight ? 'rgba(29,29,31,0.32)' : 'rgba(245,245,247,0.28)';
      for (let k = 0; k < titles.length; k++) {
        const t = titles[k];
        if (t.info.showDim) ctx.fillText(t.info.dimText, t.sx + t.info.nameW + 10, t.sy - 0.5);
      }
    }
  }

  _drawShellBezel(ctx, x, y, tw, th, pad, outerR, active, isLight, withShadow, shadowScale = 1, activeLineWidth = 1.5) {
    ctx.save();
    if (withShadow) {
      ctx.shadowColor = isLight ? 'rgba(0,0,0,0.16)' : 'rgba(0,0,0,0.58)';
      ctx.shadowBlur = Math.max(1, (isLight ? 18 : 24) * shadowScale);
      ctx.shadowOffsetY = (isLight ? 8 : 11) * shadowScale;
    }
    if (pad > 0) {
      const bezelGrad = ctx.createLinearGradient(x, y, x, y + th);
      bezelGrad.addColorStop(0, '#32353C');
      bezelGrad.addColorStop(0.5, '#15161A');
      bezelGrad.addColorStop(1, '#24262C');
      ctx.fillStyle = bezelGrad;
    } else {
      ctx.fillStyle = '#FFFFFF';
    }
    roundRectPath(ctx, x, y, tw, th, outerR);
    ctx.fill();
    ctx.restore();

    // Contact rim stroke (never blurred)
    ctx.save();
    ctx.strokeStyle = active
      ? (isLight ? '#007AFF' : '#0A84FF')
      : (pad > 0 ? 'rgba(255,255,255,0.15)' : (isLight ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.10)'));
    ctx.lineWidth = activeLineWidth;
    roundRectPath(ctx, x, y, tw, th, outerR);
    ctx.stroke();
    ctx.restore();

    // Specular inner chamfer on phone shells
    if (pad > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.10)';
      ctx.lineWidth = Math.max(0.75, 1 / Math.max(0.2, shadowScale));
      roundRectPath(ctx, x + 2, y + 2, tw - 4, th - 4, Math.max(0, outerR - 2));
      ctx.stroke();
      ctx.restore();
    }
  }

  _bakeBoardTile(pageIdx, shell, tileScale, cache = true) {
    const { tw, th, pad, sw, sh, outerR, screenR } = shell;
    const isLight = this.theme === 'light';
    const padL = 32, padT = 18, padR = 32, padB = 48;
    const cw = Math.max(1, Math.ceil((tw + padL + padR) * tileScale));
    const ch = Math.max(1, Math.ceil((th + padT + padB) * tileScale));
    const tile = document.createElement('canvas');
    tile.width = cw;
    tile.height = ch;
    const bctx = tile.getContext('2d');
    bctx.setTransform(tileScale, 0, 0, tileScale, padL * tileScale, padT * tileScale);

    // Pre-bake physical shadow + CNC titanium bezel ONCE (do NOT bake active blue ring!)
    this._drawShellBezel(bctx, 0, 0, tw, th, pad, outerR, false, isLight, true, tileScale, Math.max(0.75, 1 / tileScale));

    bctx.save();
    roundRectPath(bctx, pad, pad, sw, sh, screenR);
    bctx.clip();
    bctx.fillStyle = '#FFFFFF';
    bctx.fillRect(pad, pad, sw, sh);

    const start = performance.now();
    const { ops, strings } = this.engine.buildBoardOps(pageIdx);
    this._boardOpsMs += performance.now() - start;
    this._bakingPageIdx = pageIdx;
    try {
      this._drawSceneOps(bctx, ops, strings, tileScale);
    } finally {
      this._bakingPageIdx = -1;
    }
    bctx.restore();

    const entry = {
      canvas: tile,
      tileScale,
      padL,
      padT,
      padR,
      padB,
      rev: this.boardRevs.get(pageIdx) || 0,
      theme: this.theme,
      tw,
      th,
      lastUsedFrame: this._frameCounter,
      pixels: cw * ch,
    };
    if (!cache) return entry;
    this.boardCache.set(pageIdx, entry);
    this._lastBakeCount++;
    this._evictCacheIfNeeded();
    return entry;
  }

  _drawSceneOps(ctx, ops, strings, renderScale = 1) {
    let i = 0;
    const len = ops.length;
    while (i < len) {
      i = this._drawSingleSceneOp(ctx, ops, i, strings, renderScale);
    }
  }

  _drawSingleSceneOp(ctx, ops, i, strings, renderScale = 1) {
    const op = ops[i];
    if (op === OP.RECT) {
      const x = ops[i + 1], y = ops[i + 2], w = ops[i + 3], h = ops[i + 4];
      const r = ops[i + 5], opacity = ops[i + 6];
      const fillA = ops[i + 10], strokeA = ops[i + 14];
      const sw = ops[i + 15], rot = ops[i + 16];

      ctx.save();
      ctx.globalAlpha = opacity;
      if (rot) {
        ctx.translate(x + w / 2, y + h / 2);
        ctx.rotate((rot * Math.PI) / 180);
        ctx.translate(-(x + w / 2), -(y + h / 2));
      }
      if (fillA > 0.002) {
        ctx.fillStyle = rgbaCss(ops[i + 7], ops[i + 8], ops[i + 9], fillA);
        roundRectPath(ctx, x, y, w, h, r);
        ctx.fill();
      }
      if (sw > 0 && strokeA > 0.002) {
        ctx.strokeStyle = rgbaCss(ops[i + 11], ops[i + 12], ops[i + 13], strokeA);
        ctx.lineWidth = sw;
        roundRectPath(ctx, x + sw / 2, y + sw / 2, Math.max(0.5, w - sw), Math.max(0.5, h - sw), Math.max(0, r - sw / 2));
        ctx.stroke();
      }
      ctx.restore();
      return i + 17;
    }
    if (op === OP.IMAGE) {
      const x = ops[i + 1], y = ops[i + 2], w = ops[i + 3], h = ops[i + 4];
      const r = ops[i + 5], opacity = ops[i + 6];
      const src = strings[ops[i + 7]] || '';
      const missing = ops[i + 8] > 0.5;

      ctx.save();
      ctx.globalAlpha = opacity;
      roundRectPath(ctx, x, y, w, h, r);
      ctx.clip();
      const img = !missing ? this._getImage(src) : null;
      if (img && img.naturalWidth > 0) {
        const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
        const dw = img.naturalWidth * scale;
        const dh = img.naturalHeight * scale;
        ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
      } else {
        ctx.fillStyle = '#2A2F35';
        ctx.fillRect(x, y, w, h);
        if (missing) {
          ctx.strokeStyle = '#E5A93C';
          ctx.setLineDash([4, 4]);
          ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
        }
      }
      ctx.restore();
      return i + 10;
    }
    if (op === OP.RECT_FX) {
      const x = ops[i + 1], y = ops[i + 2], w = ops[i + 3], h = ops[i + 4];
      const r = ops[i + 5], opacity = ops[i + 6];
      const hasShadow = ops[i + 7] > 0.5;
      const sdx = ops[i + 8], sdy = ops[i + 9], sblur = ops[i + 10];
      const sc = rgbaCss(ops[i + 11], ops[i + 12], ops[i + 13], ops[i + 14]);
      const hasGrad = ops[i + 15] > 0.5;
      const gAngle = ops[i + 16];
      const gc1 = rgbaCss(ops[i + 17], ops[i + 18], ops[i + 19], ops[i + 20]);
      const gc2 = rgbaCss(ops[i + 21], ops[i + 22], ops[i + 23], ops[i + 24]);
      ctx.save();
      ctx.globalAlpha = opacity;
      if (hasShadow && renderScale >= 0.45) {
        ctx.shadowColor = sc;
        ctx.shadowOffsetX = sdx * renderScale;
        ctx.shadowOffsetY = sdy * renderScale;
        ctx.shadowBlur = sblur * renderScale;
      }
      if (hasGrad) {
        const rad = ((gAngle - 90) * Math.PI) / 180;
        const cx = x + w / 2, cy = y + h / 2;
        const dx = Math.cos(rad) * (w / 2), dy = Math.sin(rad) * (h / 2);
        const grad = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
        grad.addColorStop(0, gc1);
        grad.addColorStop(1, gc2);
        ctx.fillStyle = grad;
      } else {
        ctx.fillStyle = 'rgba(0,0,0,0.01)';
      }
      roundRectPath(ctx, x, y, w, h, r);
      ctx.fill();
      ctx.restore();
      return i + 25;
    }
    if (op === OP.LINE) {
      const x1 = ops[i + 1], y1 = ops[i + 2], x2 = ops[i + 3], y2 = ops[i + 4];
      const lw = ops[i + 5], opacity = ops[i + 6];
      const col = rgbaCss(ops[i + 7], ops[i + 8], ops[i + 9], ops[i + 10]);
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.strokeStyle = col;
      ctx.lineWidth = lw;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();
      return i + 11;
    }
    if (op === OP.TEXT) {
      const x = ops[i + 1], y = ops[i + 2], w = ops[i + 3], h = ops[i + 4], opacity = ops[i + 5];
      const color = rgbaCss(ops[i + 6], ops[i + 7], ops[i + 8], ops[i + 9]);
      const fontSize = ops[i + 10], fontWeight = ops[i + 11], lineHeight = ops[i + 12];
      const letterSpacing = ops[i + 13], align = ops[i + 14], valign = ops[i + 15], wrap = ops[i + 16] > 0.5;
      const font = strings[ops[i + 17]] || 'PingFang SC';
      const text = strings[ops[i + 18]] || '';
      const styleFlags = Math.round(ops[i + 19] || 0);
      const padX = ops[i + 20] || 0;
      const padY = ops[i + 21] || 0;

      const pxFontSize = fontSize * renderScale;
      // At very low LOD, replace unreadable sub-pixel text (< 1.8px) with clean greeking bar
      if (renderScale <= 0.45 && pxFontSize < 1.8) {
        if (text) {
          ctx.save();
          ctx.globalAlpha = opacity * 0.35;
          ctx.fillStyle = color;
          const barH = Math.max(1.2 / renderScale, fontSize * 0.55);
          const by = valign === 1 ? y + (h - barH) * 0.5 : valign === 2 ? y + h - barH : y + padY + barH * 0.3;
          ctx.fillRect(x + padX, by, Math.max(4, Math.min(w - padX * 2, text.length * fontSize * 0.65)), barH);
          ctx.restore();
        }
        return i + 22;
      }

      const italic = (styleFlags & 1) !== 0;
      const skipDecor = renderScale <= 0.45 && pxFontSize < 2.2;
      const underline = !skipDecor && (styleFlags & 2) !== 0;
      const strikethrough = !skipDecor && (styleFlags & 4) !== 0;
      const clipOverflow = (styleFlags & 8) !== 0;

      ctx.save();
      ctx.globalAlpha = opacity;
      if (clipOverflow) {
        ctx.beginPath();
        ctx.rect(x, y, Math.max(1, w), Math.max(1, h));
        ctx.clip();
      }
      ctx.fillStyle = color;
      ctx.font = mapCanvasFont(font, fontSize, fontWeight, italic);
      if ('letterSpacing' in ctx && letterSpacing) {
        ctx.letterSpacing = `${letterSpacing}px`;
      }
      this._drawWrappedText(
        ctx,
        text,
        x + padX,
        y + padY,
        Math.max(4, w - padX * 2),
        Math.max(4, h - padY * 2),
        fontSize,
        lineHeight,
        align,
        valign,
        wrap,
        underline,
        strikethrough,
      );
      ctx.restore();
      return i + 22;
    }
    if (op === OP.PATH) {
      const x = ops[i + 1], y = ops[i + 2], w = ops[i + 3], h = ops[i + 4];
      const vbx = ops[i + 5], vby = ops[i + 6], vbw = ops[i + 7], vbh = ops[i + 8];
      const opacity = ops[i + 9];
      const fillA = ops[i + 13], strokeA = ops[i + 17];
      const fill = rgbaCss(ops[i + 10], ops[i + 11], ops[i + 12], fillA);
      const stroke = rgbaCss(ops[i + 14], ops[i + 15], ops[i + 16], strokeA);
      const sw = ops[i + 18];
      const d = strings[ops[i + 19]] || '';

      const path2d = this._getPath(d);
      if (path2d) {
        ctx.save();
        ctx.globalAlpha = opacity;
        ctx.translate(x, y);
        ctx.scale(w / Math.max(1, vbw), h / Math.max(1, vbh));
        ctx.translate(-vbx, -vby);
        if (fillA > 0.002) { ctx.fillStyle = fill; ctx.fill(path2d); }
        if (strokeA > 0.002 && sw > 0) {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = sw;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.stroke(path2d);
        }
        ctx.restore();
      }
      return i + 20;
    }
    if (op === OP.ISLAND) {
      const x = ops[i + 1], y = ops[i + 2], w = ops[i + 3], h = ops[i + 4], r = ops[i + 5];
      ctx.fillStyle = '#0E0E10';
      roundRectPath(ctx, x, y, w, h, r);
      ctx.fill();
      ctx.fillStyle = '#1E2430';
      ctx.beginPath();
      ctx.arc(x + w - 18, y + h / 2, 5, 0, Math.PI * 2);
      ctx.fill();
      return i + 6;
    }
    if (op === OP.HOME_INDICATOR) {
      const x = ops[i + 1], y = ops[i + 2], w = ops[i + 3], h = ops[i + 4];
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      roundRectPath(ctx, x, y, w, h, h / 2);
      ctx.fill();
      return i + 5;
    }
    return i + 1;
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.max(1, rect.width || window.innerWidth);
    this.height = Math.max(1, rect.height || window.innerHeight);
    const pw = Math.round(this.width * this.dpr);
    const ph = Math.round(this.height * this.dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    this.engine.setViewport(this.width, this.height, this.dpr);
  }

  _getImage(src) {
    if (!src) return null;
    const clean = src.replace(/^assets\//, '');
    const key = `/assets/${encodeURIComponent(clean)}`;
    if (this._bakingPageIdx >= 0) {
      let users = this.imageUsers.get(key);
      if (!users) {
        users = new Set();
        this.imageUsers.set(key, users);
      }
      users.add(this._bakingPageIdx);
    }
    const cached = this.images.get(key);
    if (cached === 'loading' || cached === 'error') return null;
    if (cached) return cached;
    this.images.set(key, 'loading');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      this.images.set(key, img);
      const users = this.imageUsers.get(key);
      if (users && users.size) {
        for (const pageIdx of users) {
          this.invalidateBoard(pageIdx);
        }
      }
      this.onRedrawRequested?.();
    };
    img.onerror = () => {
      this.images.set(key, 'error');
    };
    img.src = key;
    return null;
  }

  _getPath(d) {
    if (!d) return null;
    let p = this.paths.get(d);
    if (!p) {
      try {
        p = new Path2D(d);
        this.paths.set(d, p);
      } catch {
        return null;
      }
    }
    return p;
  }

  _drawWrappedText(ctx, text, x, y, w, h, fontSize, lineHeight, align, valign, wrap, underline = false, strikethrough = false) {
    ctx.textBaseline = 'middle';
    ctx.textAlign = align === 1 ? 'center' : align === 2 ? 'right' : 'left';
    const tx = align === 1 ? x + w / 2 : align === 2 ? x + w : x;
    const rawStr = String(text);
    const cacheKey = `${ctx.font}|${Math.round(w)}|${wrap ? 1 : 0}|${rawStr}`;
    let lines = this._textWrapCache.get(cacheKey);
    if (!lines) {
      if (this._textWrapCache.size >= 4096) {
        this._textWrapCache.delete(this._textWrapCache.keys().next().value);
      }
      const paragraphs = rawStr.split('\n');
      lines = [];
      if (!wrap) {
        lines.push(...paragraphs);
      } else {
        for (const para of paragraphs) {
          if (!para) { lines.push(''); continue; }
          let line = '';
          for (const ch of para) {
            const test = line + ch;
            if (line && ctx.measureText(test).width > w + 1) {
              lines.push(line);
              line = ch;
            } else {
              line = test;
            }
          }
          if (line) lines.push(line);
        }
      }
      this._textWrapCache.set(cacheKey, lines);
    }
    const contentH = lines.length * lineHeight;
    const boxTop = valign === 1
      ? y + (h - contentH) / 2
      : valign === 2
        ? y + (h - contentH)
        : y;
    for (let i = 0; i < lines.length; i++) {
      const cy = boxTop + i * lineHeight + lineHeight * 0.5;
      ctx.fillText(lines[i], tx, cy);
      if ((underline || strikethrough) && lines[i]) {
        const lw = ctx.measureText(lines[i]).width;
        const lx = align === 1 ? tx - lw / 2 : align === 2 ? tx - lw : tx;
        ctx.save();
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = Math.max(1, fontSize * 0.07);
        if (underline) {
          const uy = cy + fontSize * 0.52;
          ctx.beginPath(); ctx.moveTo(lx, uy); ctx.lineTo(lx + lw, uy); ctx.stroke();
        }
        if (strikethrough) {
          ctx.beginPath(); ctx.moveTo(lx, cy); ctx.lineTo(lx + lw, cy); ctx.stroke();
        }
        ctx.restore();
      }
    }
  }

  _drawProposalPage(ctx, prop, artboard, cam) {
    if (!prop || !prop.page || prop.mode === 'before') return;
    const b = prop.page.board;
    const ox = artboard.x + b.shellPad;
    const oy = artboard.y + b.shellPad;
    const sx = ox * cam.zoom + cam.panX;
    const sy = oy * cam.zoom + cam.panY;
    const sw = b.screenW * cam.zoom;
    const sh = b.screenH * cam.zoom;

    ctx.save();
    if (prop.mode === 'ghost') {
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.rect(sx, sy, sw, sh);
      ctx.clip();
    } else if (prop.mode === 'curtain') {
      const splitX = sx + sw * Math.max(0.02, Math.min(0.98, prop.split ?? 0.5));
      ctx.beginPath();
      ctx.rect(splitX, sy - 4, sw - (splitX - sx) + 4, sh + 8);
      ctx.clip();
    } else {
      roundRectPath(ctx, sx, sy, sw, sh, (b.screenRadius || 0) * cam.zoom);
      ctx.clip();
    }

    ctx.translate(cam.panX, cam.panY);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(ox, oy, b.screenW, b.screenH);

    const nodes = [...(prop.page.nodes || [])].sort((a, c) => (a.z ?? a.renderOrder ?? 0) - (c.z ?? c.renderOrder ?? 0));
    for (const n of nodes) {
      if (!n.visible || n.type === 'phone-shell' || n.rowInstanceScope) continue;
      ctx.save();
      ctx.globalAlpha = (prop.mode === 'ghost' ? 0.55 : 1) * (n.opacity ?? 1);
      const nx = ox + n.x;
      const ny = oy + n.y;
      if (n.type === 'image' && n.src) {
        const img = this._getImage(n.src);
        if (img) {
          roundRectPath(ctx, nx, ny, n.w, n.h, n.radius || 0);
          ctx.clip();
          const scale = Math.max(n.w / img.naturalWidth, n.h / img.naturalHeight);
          const dw = img.naturalWidth * scale;
          const dh = img.naturalHeight * scale;
          ctx.drawImage(img, nx + (n.w - dw) / 2, ny + (n.h - dh) / 2, dw, dh);
        }
      } else {
        if (n.fill && n.fill !== '#FFFFFF00' && n.fill !== 'transparent') {
          ctx.fillStyle = n.fill;
          roundRectPath(ctx, nx, ny, n.w, n.h, n.radius || 0);
          ctx.fill();
        }
        if (n.stroke && n.stroke !== '#FFFFFF00' && (n.strokeWidth || 0) > 0) {
          ctx.strokeStyle = n.stroke;
          ctx.lineWidth = n.strokeWidth;
          roundRectPath(ctx, nx, ny, n.w, n.h, n.radius || 0);
          ctx.stroke();
        }
        const txt = n.text || n.placeholder || '';
        if (txt && ['label', 'paragraph', 'button', 'badge', 'input'].includes(n.type)) {
          const fs = n.fontSize || 14;
          const lh = n.lineHeight || Math.round(fs * 1.4);
          ctx.font = mapCanvasFont(n.fontFamily, fs, n.fontWeight);
          ctx.fillStyle = n.color || '#1E2A24';
          const align = n.textAlign === 'center' || n.type === 'button' || n.type === 'badge' ? 1 : n.textAlign === 'right' ? 2 : 0;
          const valign = ['button', 'badge', 'input'].includes(n.type) ? 1 : 0;
          this._drawWrappedText(ctx, txt, nx, ny, n.w, n.h, fs, lh, align, valign, n.wrap ?? n.type === 'paragraph');
        }
      }
      ctx.restore();
    }
    // Keep Dynamic Island and Home Indicator crisp across the split line
    if (b.island && b.darkIsland) {
      const ix = ox + (b.screenW - b.island.w) * 0.5;
      const iy = oy + b.island.y;
      ctx.fillStyle = '#0E0E10';
      roundRectPath(ctx, ix, iy, b.island.w, b.island.h, b.island.r ?? b.island.h * 0.5);
      ctx.fill();
      ctx.fillStyle = '#1E2430';
      ctx.beginPath();
      ctx.arc(ix + b.island.w - 18, iy + b.island.h / 2, 5, 0, Math.PI * 2);
      ctx.fill();
    }
    if (b.showHomeIndicator) {
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      roundRectPath(ctx, ox + (b.screenW - 134) * 0.5, oy + b.screenH - 14, 134, 5, 2.5);
      ctx.fill();
    }
    ctx.restore();

    // Draw crisp vertical curtain handle line
    if (prop.mode === 'curtain') {
      const splitX = sx + sw * Math.max(0.02, Math.min(0.98, prop.split ?? 0.5));
      ctx.save();
      ctx.strokeStyle = '#0D99FF';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(splitX, sy - 8);
      ctx.lineTo(splitX, sy + sh + 8);
      ctx.stroke();
      // Pill labels
      ctx.font = '600 10px -apple-system, "PingFang SC", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(20,20,22,0.88)';
      roundRectPath(ctx, splitX - 46, sy + 12, 40, 18, 9); ctx.fill();
      roundRectPath(ctx, splitX + 6, sy + 12, 40, 18, 9); ctx.fill();
      ctx.fillStyle = '#E5E7EB';
      ctx.fillText('原稿', splitX - 26, sy + 21);
      ctx.fillStyle = '#38BDF8';
      ctx.fillText('候选', splitX + 26, sy + 21);
      // Center drag knob
      const ky = sy + sh * 0.5;
      ctx.fillStyle = '#0D99FF';
      ctx.beginPath();
      ctx.arc(splitX, ky, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText('↔', splitX, ky + 0.5);
      ctx.restore();
    }
  }

  // Atlas and simulation use the same Rust display list as the editor. Small
  // previews must never evict or downgrade a full resolution design tile.
  drawThumbnail(index, board, canvas, crop = true) {
    const {totalW:tw,totalH:th,shellPad:pad,screenW:sw,screenH:sh,outerRadius:outerR,screenRadius:screenR}=board;
    const width=crop?sw:tw, height=crop?sh:th;
    const scale=Math.min(2400/Math.max(tw+64,th+66),Math.max(.1,canvas.clientWidth*2/width));
    const tile=this._bakeBoardTile(index,{tw,th,pad,sw,sh,outerR,screenR},scale,false);
    canvas.width=Math.max(1,Math.round(width*scale));
    canvas.height=Math.max(1,Math.round(height*scale));
    const offset=crop?pad:0;
    canvas.getContext('2d').drawImage(tile.canvas,-(tile.padL+offset)*scale,-(tile.padT+offset)*scale);
  }

  drawTraceBoard(pageIdx, board, dest) {
    const { totalW: tw, totalH: th, shellPad: pad, screenW: sw, screenH: sh,
      outerRadius: outerR, screenRadius: screenR } = board;
    const effective = dest.scale * this.dpr;
    const targetScale = effective <= 0.65 ? 0.65 : effective <= 1.25 ? 1.25 : 2.0;
    const scale = Math.min(3072 / Math.max(tw + 64, th + 66), targetScale);
    let tile = this.boardCache.get(pageIdx);
    if (!tile || tile.theme !== this.theme || tile.tileScale < scale - 0.01) {
      tile = this._bakeBoardTile(pageIdx, { tw, th, pad, sw, sh, outerR, screenR }, scale);
    }
    tile.lastUsedFrame = this._frameCounter;
    this.ctx.drawImage(tile.canvas, dest.x - tile.padL * dest.scale, dest.y - tile.padT * dest.scale,
      tile.canvas.width * dest.scale / tile.tileScale, tile.canvas.height * dest.scale / tile.tileScale);
  }

  render(flags = 0) {
    const tTotal = performance.now();
    this._frameCounter++;
    this._lastTileHitCount = 0;
    this._lastBakeCount = 0;
    this._boardOpsMs = 0;

    const cam = this.traceView?.getCamera ? this.traceView.getCamera() : this.engine.getCamera();
    const effectiveScale = cam.zoom * this.dpr;
    const isFirstZoom = this._lastRenderZoom < 0;
    const zoomChanged = !isFirstZoom && Math.abs(cam.zoom - this._lastRenderZoom) > 1e-4;
    if (zoomChanged) {
      this._lastZoomChangeAt = tTotal;
      clearTimeout(this._zoomSettleTimer);
      this._zoomSettleTimer = setTimeout(() => {
        this._zoomSettleTimer = null;
        this.onRedrawRequested?.();
      }, 95);
    }
    this._lastRenderZoom = cam.zoom;
    const isActivelyZooming = !isFirstZoom && (tTotal - this._lastZoomChangeAt) < 85;
    const useTileCache = effectiveScale <= 2.25;
    let targetScale = 2.0;
    if (effectiveScale <= 0.30) targetScale = 0.35;
    else if (effectiveScale <= 0.65) targetScale = 0.70;
    else if (effectiveScale <= 1.25) targetScale = 1.25;

    const buildFlags = useTileCache ? (flags | 2) : (flags & ~2);
    const frame = this.traceView ? null : this.engine.buildFrame(buildFlags);
    const ctx = this.ctx;
    const tPaint = performance.now();

    const isLight = this.theme === 'light';
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = isLight ? '#F3F4F2' : '#181a1c';
    ctx.fillRect(0, 0, this.width, this.height);

    const stepWorld = cam.zoom < 0.2 ? 120 : cam.zoom < 0.6 ? 44 : 22;
    const stepPx = stepWorld * cam.zoom;
    if (stepPx >= 11) {
      const patEntry = this._getDotPattern(ctx, stepPx, isLight);
      if (patEntry?.pattern) {
        const startX = ((cam.panX % patEntry.qStep) + patEntry.qStep) % patEntry.qStep;
        const startY = ((cam.panY % patEntry.qStep) + patEntry.qStep) % patEntry.qStep;
        ctx.save();
        ctx.translate(startX - 0.5, startY - 0.5);
        ctx.fillStyle = patEntry.pattern;
        ctx.fillRect(-startX, -startY, this.width + patEntry.qStep, this.height + patEntry.qStep);
        ctx.restore();
      }
    }

    if (this.traceView) {
      const stats = this.traceView.paint(ctx, isLight);
      this.lastNoodleTargets = [];
      this.lastHandles = [];
      this.lastPins = [];
      this.lastCurtainX = null;
      this.lastPaintMs = performance.now() - tPaint;
      this.lastTotalMs = performance.now() - tTotal;
      return { wasmMs: this._boardOpsMs, paintMs: this.lastPaintMs - this._boardOpsMs, totalMs: this.lastTotalMs, stats, cam };
    }
    const { ops, strings, stats, wasmMs } = frame;

    // Separate world-space clip stack for each artboard
    let screenClipActive = false;
    const endClip = () => {
      if (screenClipActive) {
        ctx.restore();
        screenClipActive = false;
      }
    };

    const overlayOps = []; // defer overlays until after artboard & proposal layers
    const titleBatch = [];
    let i = 0;
    let bakeSpentMs = 0;
    let bakesThisFrame = 0;
    let upgradeBakesThisFrame = 0;
    let needsMoreBake = false;
    const artboards = this.engine.getArtboards();

    // Begin world transform for scene items
    ctx.save();
    ctx.translate(cam.panX, cam.panY);
    ctx.scale(cam.zoom, cam.zoom);

    while (i < ops.length) {
      const op = ops[i];
      if (op === OP.PIXEL_GRID) {
        const vx1 = ops[i + 1], vy1 = ops[i + 2], vx2 = ops[i + 3], vy2 = ops[i + 4];
        i += 5;
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.lineWidth = 1 / cam.zoom;
        ctx.beginPath();
        for (let x = vx1; x <= vx2; x += 1) {
          ctx.moveTo(x, vy1); ctx.lineTo(x, vy2);
        }
        for (let y = vy1; y <= vy2; y += 1) {
          ctx.moveTo(vx1, y); ctx.lineTo(vx2, y);
        }
        ctx.stroke();
        ctx.restore();
      } else if (op === OP.ARTBOARD_SHELL) {
        endClip();
        const pageIdx = ops[i + 1];
        const x = ops[i + 2], y = ops[i + 3], tw = ops[i + 4], th = ops[i + 5];
        const pad = ops[i + 6], sw = ops[i + 7], sh = ops[i + 8];
        const outerR = ops[i + 9], screenR = ops[i + 10], active = ops[i + 11] > 0.5;
        const name = strings[ops[i + 12]] || '';
        i += 13;

        // Defer title into a single screen-space batch pass (0 save/restore/setTransform per board)
        const titleItem = this._computeArtboardTitle(ctx, cam, x, y, tw, sw, sh, active, name);
        if (titleItem && (!(flags & 1) || (cam.zoom >= 0.17 && tw * cam.zoom > 70))) titleBatch.push(titleItem);

        if (useTileCache && pageIdx !== this.livePageIdx) {
          const padL = 32, padT = 18, padR = 32, padB = 48;
          const maxDim = Math.max(tw + padL + padR, th + padT + padB);
          const boardTargetScale = Math.min(targetScale, 2048 / Math.max(1, maxDim));
          let cached = this.boardCache.get(pageIdx);
          const rev = this.boardRevs.get(pageIdx) || 0;
          const isSameContent = cached
            && cached.rev === rev
            && cached.theme === this.theme
            && Math.abs(cached.tw - tw) < 0.5
            && Math.abs(cached.th - th) < 0.5;

          if (isSameContent && Math.abs(cached.tileScale - boardTargetScale) < 0.01) {
            cached.lastUsedFrame = this._frameCounter;
            this._lastTileHitCount++;
            ctx.drawImage(
              cached.canvas,
              x - cached.padL,
              y - cached.padT,
              tw + cached.padL + cached.padR,
              th + cached.padT + cached.padB,
            );
          } else if (isSameContent) {
            // During active pinch/wheel zoom, never stall to re-bake existing tiles — GPU scales smoothly!
            if (!isActivelyZooming && upgradeBakesThisFrame < 4 && bakeSpentMs < 2.0) {
              const tb = performance.now();
              cached = this._bakeBoardTile(pageIdx, { tw, th, pad, sw, sh, outerR, screenR }, boardTargetScale);
              bakeSpentMs += performance.now() - tb;
              bakesThisFrame++;
              upgradeBakesThisFrame++;
            } else if (!isActivelyZooming) {
              needsMoreBake = true;
            }
            cached.lastUsedFrame = this._frameCounter;
            this._lastTileHitCount++;
            ctx.drawImage(
              cached.canvas,
              x - cached.padL,
              y - cached.padT,
              tw + cached.padL + cached.padR,
              th + cached.padT + cached.padB,
            );
          } else if (bakesThisFrame === 0 || bakeSpentMs < 6.0) {
            const tb = performance.now();
            cached = this._bakeBoardTile(pageIdx, { tw, th, pad, sw, sh, outerR, screenR }, boardTargetScale);
            bakeSpentMs += performance.now() - tb;
            bakesThisFrame++;
            ctx.drawImage(
              cached.canvas,
              x - cached.padL,
              y - cached.padT,
              tw + cached.padL + cached.padR,
              th + cached.padT + cached.padB,
            );
          } else {
            // Lightweight placeholder during multi-frame initial cold load
            this._drawShellBezel(ctx, x, y, tw, th, pad, outerR, false, isLight, false, 1, Math.max(1 / cam.zoom, 0.75));
            ctx.save();
            ctx.fillStyle = '#FFFFFF';
            roundRectPath(ctx, x + pad, y + pad, sw, sh, screenR);
            ctx.fill();
            ctx.restore();
            needsMoreBake = true;
          }

          if (active) {
            ctx.save();
            ctx.strokeStyle = isLight ? '#007AFF' : '#0A84FF';
            ctx.lineWidth = Math.max(2 / cam.zoom, 1.5);
            roundRectPath(ctx, x, y, tw, th, outerR);
            ctx.stroke();
            ctx.restore();
          }
          continue;
        }

        // Live vector path (high zoom > 225% or the single actively-edited livePageIdx board)
        const allowLiveShadow = !useTileCache && cam.zoom >= 0.4;
        const bezelLineW = active ? Math.max(2 / cam.zoom, 1.5) : Math.max(1 / cam.zoom, 0.75);
        this._drawShellBezel(ctx, x, y, tw, th, pad, outerR, active, isLight, allowLiveShadow, this.dpr, bezelLineW);

        // Clip inside artboard screen
        ctx.save();
        roundRectPath(ctx, x + pad, y + pad, sw, sh, screenR);
        ctx.clip();
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(x + pad, y + pad, sw, sh);
        screenClipActive = true;
      } else if (
        op === OP.RECT ||
        op === OP.IMAGE ||
        op === OP.RECT_FX ||
        op === OP.LINE ||
        op === OP.TEXT ||
        op === OP.PATH ||
        op === OP.ISLAND ||
        op === OP.HOME_INDICATOR
      ) {
        i = this._drawSingleSceneOp(ctx, ops, i, strings, effectiveScale);
      } else {
        // Defer screen-space overlays
        let size = 1;
        if (op === OP.SELECTION_BOX) size = 7;
        else if (op === OP.HANDLE) size = 5;
        else if (op === OP.SNAP_GUIDE) size = 6;
        else if (op === OP.REDLINE_DISTANCE) size = 6;
        else if (op === OP.PROTOTYPE_NOODLE) size = 11;
        else if (op === OP.ANNOTATION_PIN) size = 6;
        else if (op === OP.ANNOTATION_REGION) size = 6;
        else if (op === OP.ANNOTATION_ARROW) size = 6;
        overlayOps.push(ops.subarray(i, i + size));
        i += size;
      }
    }

    if (needsMoreBake) {
      this.onRedrawRequested?.();
    }

    endClip();

    // Dynamic Panel Spread (Axure superpower: expanded panel states beside active artboard)
    if (this.spreadPanel && this.spreadPanel.states?.length) {
      const ab = artboards.find((a) => a.pageIdx === this.spreadPanel.pageIdx);
      if (ab) {
        const baseX = ab.x + ab.w + 48;
        let curY = ab.y;
        this.spreadPanel.states.forEach((st, idx) => {
          const sw = Math.max(200, this.spreadPanel.w || 320);
          const sh = Math.max(120, this.spreadPanel.h || 200);
          ctx.save();
          ctx.fillStyle = '#262930';
          ctx.strokeStyle = st.active ? '#0D99FF' : '#4A4F5A';
          ctx.lineWidth = st.active ? 2 / cam.zoom : 1 / cam.zoom;
          roundRectPath(ctx, baseX, curY, sw, sh, 12);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = st.active ? '#4EA8FF' : '#B4B9C4';
          ctx.font = `600 ${Math.min(12 / cam.zoom, 36)}px -apple-system, "PingFang SC", sans-serif`;
          ctx.textBaseline = 'bottom';
          ctx.fillText(`State ${idx + 1}: ${st.name || st.id}`, baseX, curY - 6 / cam.zoom);
          // Connect with dashed purple noodle
          ctx.strokeStyle = '#A855F7';
          ctx.setLineDash([4 / cam.zoom, 4 / cam.zoom]);
          ctx.beginPath();
          ctx.moveTo(ab.x + ab.w, ab.y + 120);
          ctx.bezierCurveTo(ab.x + ab.w + 24, ab.y + 120, baseX - 24, curY + sh / 2, baseX, curY + sh / 2);
          ctx.stroke();
          ctx.restore();
          curY += sh + 36;
        });
      }
    }
    ctx.restore(); // end world transform

    // Single batched screen-space artboard title pass
    this._drawArtboardTitlesBatch(ctx, titleBatch, isLight);

    // Proposal Branch Curtain / Ghost / After overlay
    this.lastCurtainX = null;
    if (this.proposalOverlay && this.proposalOverlay.page) {
      const targetAb = artboards.find((a) => a.pageIdx === this.proposalOverlay.pageIdx);
      if (targetAb) {
        if (this.proposalOverlay.mode === 'curtain') {
          const b = this.proposalOverlay.page.board;
          const sx = (targetAb.x + b.shellPad) * cam.zoom + cam.panX;
          const sw = b.screenW * cam.zoom;
          this.lastCurtainX = sx + sw * Math.max(0.02, Math.min(0.98, this.proposalOverlay.split ?? 0.5));
        }
        this._drawProposalPage(ctx, this.proposalOverlay, targetAb, cam);
      }
    }

    // Screen-space crisp overlays (handles, snap guides, redlines, noodles, annotations)
    const toSx = (wx) => wx * cam.zoom + cam.panX;
    const toSy = (wy) => wy * cam.zoom + cam.panY;
    const suppressSelectionForCurtain = this.proposalOverlay && this.proposalOverlay.mode === 'curtain';
    let noodleCount = 0;
    let focusedNoodleCount = 0;
    let redlineCount = 0;
    this.lastPins = [];
    this.lastHandles = [];
    this.lastNoodleTargets = [];

    if (this.previewMode) {
      // Clean runtime preview: only show a soft blue ring when hovering an interactive control
      if (this.previewHoverRect) {
        const r = this.previewHoverRect;
        ctx.save();
        ctx.strokeStyle = 'rgba(13,153,255,0.48)';
        ctx.fillStyle = 'rgba(13,153,255,0.06)';
        ctx.lineWidth = 1.5;
        roundRectPath(ctx, toSx(r.x), toSy(r.y), r.w * cam.zoom, r.h * cam.zoom, 6);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      this.pulsePhase += 1;
      this.lastPaintMs = performance.now() - tPaint;
      this.lastTotalMs = performance.now() - tTotal;
      return {
        wasmMs,
        paintMs: this.lastPaintMs,
        totalMs: this.lastTotalMs,
        stats: { ...stats, noodleCount: 0, focusedNoodleCount: 0, redlineCount: 0 },
        cam,
      };
    }

    for (const seg of overlayOps) {
      const op = seg[0];
      if (op === OP.PROTOTYPE_NOODLE) {
        noodleCount++;
        const sx = toSx(seg[1]), sy = toSy(seg[2]);
        const c1x = toSx(seg[3]), c1y = toSy(seg[4]);
        const c2x = toSx(seg[5]), c2y = toSy(seg[6]);
        const tx = toSx(seg[7]), ty = toSy(seg[8]);
        const nFlags = Math.round(seg[9] || 0);
        const isOutgoing = (nFlags & 1) !== 0;
        const isIncoming = !isOutgoing && (nFlags & 2) !== 0;
        const focused = isOutgoing || isIncoming;
        const label = strings[seg[10]] || '';
        if (focused) focusedNoodleCount++;

        const strokeColor = isOutgoing
          ? (isLight ? '#007AFF' : '#0A84FF')
          : isIncoming
            ? (isLight ? '#16A34A' : '#30D158')
            : (isLight ? 'rgba(0,110,205,0.52)' : 'rgba(94,170,237,0.58)');

        ctx.save();
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = isOutgoing ? 2.2 : isIncoming ? 1.7 : 1.2;
        ctx.lineCap = 'round';
        if (isIncoming) {
          ctx.setLineDash([5, 4]);
        }
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.bezierCurveTo(c1x, c1y, c2x, c2y, tx, ty);
        ctx.stroke();
        if (isIncoming) ctx.setLineDash([]);

        // Start dot
        ctx.fillStyle = isOutgoing ? strokeColor : isIncoming ? strokeColor : 'rgba(10,132,255,0.26)';
        ctx.beginPath();
        ctx.arc(sx, sy, isOutgoing ? 4.5 : isIncoming ? 3.2 : 2.3, 0, Math.PI * 2);
        ctx.fill();
        if (isOutgoing) {
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }

        // End arrowhead aligned with bezier end tangent (from c2 -> t)
        const ang = Math.atan2(ty - c2y, tx - c2x);
        const aLen = Math.min(Math.hypot(tx - sx, ty - sy) * 0.55, isOutgoing ? 9.5 : isIncoming ? 8 : 5.5);
        ctx.fillStyle = strokeColor;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(tx - aLen * Math.cos(ang - 0.44), ty - aLen * Math.sin(ang - 0.44));
        ctx.lineTo(tx - aLen * Math.cos(ang + 0.44), ty - aLen * Math.sin(ang + 0.44));
        ctx.closePath();
        ctx.fill();

        // Clickable trigger pill & endpoint jump target for focused outgoing noodles
        if (isOutgoing) {
          const mx = 0.125 * sx + 0.375 * c1x + 0.375 * c2x + 0.125 * tx;
          const my = 0.125 * sy + 0.375 * c1y + 0.375 * c2y + 0.125 * ty;
          this.lastNoodleTargets.push({ mx, my, tx, ty, radius: Math.min(13, Math.hypot(tx-sx,ty-sy)*0.35), worldTx: seg[7], worldTy: seg[8] });
          if (label && Math.abs(tx - sx) > 90 && cam.zoom > 0.28) {
            ctx.font = '600 9.5px -apple-system, "PingFang SC", sans-serif';
            const tw = ctx.measureText(label).width + 12;
            ctx.shadowColor = isLight ? 'rgba(0,0,0,0.12)' : 'rgba(0,0,0,0.4)';
            ctx.shadowBlur = 8;
            ctx.fillStyle = isLight ? 'rgba(255,255,255,0.95)' : 'rgba(24,26,32,0.92)';
            ctx.strokeStyle = isLight ? 'rgba(0,122,255,0.45)' : 'rgba(10,132,255,0.6)';
            ctx.lineWidth = 1;
            roundRectPath(ctx, mx - tw / 2, my - 9, tw, 18, 9);
            ctx.fill();
            ctx.stroke();
            ctx.shadowBlur = 0;
            ctx.fillStyle = isLight ? '#007AFF' : '#64B5FF';
            ctx.textBaseline = 'middle';
            ctx.textAlign = 'center';
            ctx.fillText(label, mx, my + 0.5);
          }
        }
        ctx.restore();
      } else if (op === OP.SELECTION_BOX) {
        if (suppressSelectionForCurtain) continue;
        const x = toSx(seg[1]), y = toSy(seg[2]), w = seg[3] * cam.zoom, h = seg[4] * cam.zoom;
        const selected = seg[5] > 0.5;
        const label = strings[seg[6]] || '';
        ctx.save();
        ctx.strokeStyle = isLight ? '#007AFF' : '#0A84FF';
        ctx.lineWidth = selected ? 1.5 : 1;
        ctx.strokeRect(x, y, w, h);
        if (selected && label) {
          ctx.font = '560 10px -apple-system, ui-monospace, sans-serif';
          const tw = ctx.measureText(label).width + 12;
          const bx = x + w / 2 - tw / 2;
          const by = y + h + 7;
          ctx.shadowColor = 'rgba(0,0,0,0.28)';
          ctx.shadowBlur = 6;
          ctx.fillStyle = isLight ? '#007AFF' : '#0A84FF';
          roundRectPath(ctx, bx, by, tw, 18, 9);
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.fillStyle = '#FFFFFF';
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'center';
          ctx.fillText(label, bx + tw / 2, by + 9);
        }
        ctx.restore();
      } else if (op === OP.HANDLE) {
        if (suppressSelectionForCurtain) continue;
        const hx = toSx(seg[1]), hy = toSy(seg[2]), kind = seg[3];
        this.lastHandles.push({ x: hx, y: hy, kind: Math.round(kind), extra: seg[4] });
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.3)';
        ctx.shadowBlur = 4;
        ctx.shadowOffsetY = 1;
        if (kind === 8) {
          ctx.fillStyle = '#FFFFFF';
          ctx.strokeStyle = isLight ? '#007AFF' : '#0A84FF';
          ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.arc(hx, hy, 4.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        } else if (kind === 9) {
          ctx.fillStyle = '#FF375F';
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.arc(hx, hy, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        } else {
          ctx.fillStyle = '#FFFFFF';
          ctx.strokeStyle = isLight ? '#007AFF' : '#0A84FF';
          ctx.lineWidth = 1.5;
          roundRectPath(ctx, hx - 3.75, hy - 3.75, 7.5, 7.5, 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      } else if (op === OP.SNAP_GUIDE) {
        ctx.save();
        ctx.strokeStyle = '#FF3366';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(toSx(seg[1]), toSy(seg[2]));
        ctx.lineTo(toSx(seg[3]), toSy(seg[4]));
        ctx.stroke();
        ctx.restore();
      } else if (op === OP.REDLINE_DISTANCE) {
        const x1 = toSx(seg[1]), y1 = toSy(seg[2]), x2 = toSx(seg[3]), y2 = toSy(seg[4]);
        const dist = Math.round(seg[5]);
        if (dist > 0) {
          redlineCount++;
          ctx.save();
          ctx.strokeStyle = '#FF3366';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          // Pill label
          const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
          const label = String(dist);
          ctx.font = '600 10px -apple-system, ui-monospace, sans-serif';
          const tw = ctx.measureText(label).width + 8;
          ctx.fillStyle = '#FF3366';
          roundRectPath(ctx, mx - tw / 2, my - 8, tw, 16, 3);
          ctx.fill();
          ctx.fillStyle = '#FFFFFF';
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'center';
          ctx.fillText(label, mx, my + 0.5);
          ctx.restore();
        }
      } else if (op === OP.ANNOTATION_REGION) {
        const x = toSx(seg[1]), y = toSy(seg[2]), w = seg[3] * cam.zoom, h = seg[4] * cam.zoom;
        const flags = seg[5];
        const selected = (flags & 1) !== 0;
        const busy = (flags & 2) !== 0;
        ctx.save();
        if (busy) {
          const glow = 0.5 + 0.5 * Math.sin(this.pulsePhase * 0.08);
          ctx.strokeStyle = `rgba(16,185,129,${0.45 + glow * 0.5})`;
          ctx.lineWidth = 2.5 + glow * 2;
          roundRectPath(ctx, x - 2, y - 2, w + 4, h + 4, 4);
          ctx.stroke();
        } else {
          ctx.strokeStyle = selected ? '#FF3366' : 'rgba(255,51,102,0.55)';
          ctx.fillStyle = selected ? 'rgba(255,51,102,0.08)' : 'rgba(255,51,102,0.03)';
          ctx.lineWidth = selected ? 2 : 1.5;
          roundRectPath(ctx, x, y, w, h, 3);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      } else if (op === OP.ANNOTATION_ARROW) {
        const x1 = toSx(seg[1]), y1 = toSy(seg[2]), x2 = toSx(seg[3]), y2 = toSy(seg[4]);
        const ang = Math.atan2(y2 - y1, x2 - x1);
        ctx.save();
        ctx.strokeStyle = '#FF3366';
        ctx.fillStyle = '#FF3366';
        ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - 11 * Math.cos(ang - 0.45), y2 - 11 * Math.sin(ang - 0.45));
        ctx.lineTo(x2 - 11 * Math.cos(ang + 0.45), y2 - 11 * Math.sin(ang + 0.45));
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      } else if (op === OP.ANNOTATION_PIN) {
        const px = toSx(seg[1]), py = toSy(seg[2]), num = Math.round(seg[3]), flags = seg[4];
        const pinId = strings[seg[5]] || '';
        const selected = (flags & 1) !== 0;
        const busy = (flags & 2) !== 0;
        if (pinId && pinId !== '__draft__') {
          this.lastPins.push({ id: pinId, x: px, y: py - 12 });
        }
        ctx.save();
        if (busy) {
          const glow = 0.5 + 0.5 * Math.sin(this.pulsePhase * 0.08);
          ctx.fillStyle = `rgba(16,185,129,${0.2 + glow * 0.25})`;
          ctx.beginPath(); ctx.arc(px, py - 12, 18 + glow * 6, 0, Math.PI * 2); ctx.fill();
        }
        // Figma-style comment teardrop pin
        ctx.fillStyle = busy ? '#10B981' : selected ? '#FF3366' : '#0D99FF';
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(px, py - 12, 11.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 11px -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(num === 0 ? '+' : String(num), px, py - 11.5);
        ctx.restore();
      }
    }

    // Marquee selection box
    if (this.marquee) {
      const x = Math.min(this.marquee.x1, this.marquee.x2);
      const y = Math.min(this.marquee.y1, this.marquee.y2);
      const w = Math.abs(this.marquee.x2 - this.marquee.x1);
      const h = Math.abs(this.marquee.y2 - this.marquee.y1);
      ctx.save();
      ctx.fillStyle = 'rgba(13,153,255,0.12)';
      ctx.strokeStyle = '#0D99FF';
      ctx.lineWidth = 1;
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    }

    // Annotation drag box / arrow preview
    if (this.annotationDrag) {
      const d = this.annotationDrag;
      ctx.save();
      if (d.arrow) {
        const ang = Math.atan2(d.y2 - d.y1, d.x2 - d.x1);
        ctx.strokeStyle = '#FF3366';
        ctx.fillStyle = '#FF3366';
        ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(d.x1, d.y1); ctx.lineTo(d.x2, d.y2); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(d.x2, d.y2);
        ctx.lineTo(d.x2 - 11 * Math.cos(ang - 0.45), d.y2 - 11 * Math.sin(ang - 0.45));
        ctx.lineTo(d.x2 - 11 * Math.cos(ang + 0.45), d.y2 - 11 * Math.sin(ang + 0.45));
        ctx.closePath(); ctx.fill();
      } else {
        const x = Math.min(d.x1, d.x2), y = Math.min(d.y1, d.y2);
        const w = Math.abs(d.x2 - d.x1), h = Math.abs(d.y2 - d.y1);
        ctx.fillStyle = 'rgba(255,51,102,0.10)';
        ctx.strokeStyle = '#FF3366';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
      }
      ctx.restore();
    }

    this.pulsePhase += 1;
    this.lastPaintMs = performance.now() - tPaint;
    this.lastTotalMs = performance.now() - tTotal;
    return {
      wasmMs,
      paintMs: this.lastPaintMs,
      totalMs: this.lastTotalMs,
      stats: { ...stats, noodleCount, focusedNoodleCount, redlineCount },
      cam,
    };
  }
}
