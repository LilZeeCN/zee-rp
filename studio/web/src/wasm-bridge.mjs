// Zero-copy binary bridge to studio-rs/crates/zee-canvas-wasm.
// Always constructs fresh typed array views from memory.buffer so WASM memory growth never detaches them.

const enc = new TextEncoder();
const dec = new TextDecoder();

export const OP = Object.freeze({
  ARTBOARD_SHELL: 1,
  RECT: 2,
  IMAGE: 3,
  TEXT: 4,
  PATH: 5,
  SELECTION_BOX: 6,
  HANDLE: 7,
  SNAP_GUIDE: 8,
  REDLINE_DISTANCE: 9,
  PROTOTYPE_NOODLE: 10,
  ANNOTATION_PIN: 11,
  ANNOTATION_REGION: 12,
  ANNOTATION_ARROW: 13,
  PIXEL_GRID: 14,
  ISLAND: 15,
  HOME_INDICATOR: 16,
  LINE: 17,
  RECT_FX: 18,
});

export class RustCanvasEngine {
  constructor(instance) {
    this.instance = instance;
    this.exp = instance.exports;
    this.mem = this.exp.memory;
    this.lastStrings = [];
    this._lastStringsVersion = -1;
    this._artboardsCache = null;
    this.lastStats = {
      totalNodes: 0,
      visibleNodes: 0,
      culledNodes: 0,
      drawOps: 0,
      visibleBoards: 0,
    };
    this.lastFrameMs = 0;
  }

  static async load(url = '/wasm/zee_canvas_wasm.wasm') {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch WASM (${res.status}): ${url}`);
    const bytes = await res.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return new RustCanvasEngine(instance);
  }

  _withBytes(str, fn) {
    const bytes = enc.encode(str);
    const len = bytes.length;
    const ptr = this.exp.wasm_alloc(len || 1);
    if (len > 0) {
      new Uint8Array(this.mem.buffer, ptr, len).set(bytes);
    }
    try {
      return fn(ptr, len);
    } finally {
      this.exp.wasm_dealloc(ptr, len || 1);
    }
  }

  _readResultJson() {
    const len = this.exp.engine_result_len();
    if (!len) return null;
    const ptr = this.exp.engine_result_ptr();
    const text = dec.decode(new Uint8Array(this.mem.buffer, ptr, len));
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  loadScene(scene) {
    const json = JSON.stringify(scene);
    const rc = this._withBytes(json, (ptr, len) => this.exp.engine_load_scene(ptr, len));
    if (rc < 0) throw new Error(`Rust engine_load_scene error: ${this._readResultJson()}`);
    this._artboardsCache = null;
    return rc;
  }

  setViewport(w, h, dpr) {
    this.exp.engine_set_viewport(w, h, dpr);
  }

  setCamera(panX, panY, zoom) {
    this.exp.engine_set_camera(panX, panY, zoom);
  }

  getCamera() {
    const ptr = this.exp.engine_camera_ptr();
    const view = new Float32Array(this.mem.buffer, ptr, 3);
    return { panX: view[0], panY: view[1], zoom: view[2] };
  }

  zoomAt(sx, sy, factor) {
    this.exp.engine_zoom_at(sx, sy, factor);
    return this.getCamera();
  }

  panBy(dx, dy) {
    this.exp.engine_pan_by(dx, dy);
    return this.getCamera();
  }

  arrangeGrid(padL, padT, padR, padB) {
    this.exp.engine_arrange_grid(padL, padT, padR, padB);
    this._artboardsCache = null;
  }

  arrangeFlow() {
    this.exp.engine_arrange_flow();
    this._artboardsCache = null;
  }

  fitAll(padL, padT, padR, padB) {
    this.exp.engine_fit_all(padL, padT, padR, padB);
    return this.getCamera();
  }

  fitPage(pageIdx, padL, padT, padR, padB) {
    this.exp.engine_fit_page(pageIdx, padL, padT, padR, padB);
    return this.getCamera();
  }

  fitSelection(padL, padT, padR, padB) {
    this.exp.engine_fit_selection(padL, padT, padR, padB);
    return this.getCamera();
  }

  setArtboardPos(pageIdx, x, y) {
    this.exp.engine_set_artboard_pos(pageIdx, x, y);
    this._artboardsCache = null;
  }

  /**
   * O(1) in-place live mutation in Rust WASM memory (<0.05ms, zero full-scene JSON reparse).
   * Used for 120fps color picking, label scrubbing, text typing, and move/resize/radius drag.
   */
  patchNode(pageIdx, nodeId, patch) {
    if (!patch || !nodeId) return false;
    const idBytes = enc.encode(String(nodeId));
    const patchBytes = enc.encode(JSON.stringify(patch));
    const idPtr = this.exp.wasm_alloc(idBytes.length || 1);
    const pPtr = this.exp.wasm_alloc(patchBytes.length || 1);
    if (idBytes.length > 0) new Uint8Array(this.mem.buffer, idPtr, idBytes.length).set(idBytes);
    if (patchBytes.length > 0) new Uint8Array(this.mem.buffer, pPtr, patchBytes.length).set(patchBytes);
    try {
      const rc = this.exp.engine_patch_node(pageIdx, idPtr, idBytes.length, pPtr, patchBytes.length);
      return rc === 1;
    } finally {
      this.exp.wasm_dealloc(idPtr, idBytes.length || 1);
      this.exp.wasm_dealloc(pPtr, patchBytes.length || 1);
    }
  }

  prototypeLinks() {
    return this.exp.engine_prototype_links() > 0 ? this._readResultJson() : [];
  }

  getArtboards() {
    if (this._artboardsCache) return this._artboardsCache;
    const n = this.exp.engine_get_artboards();
    if (n <= 0) {
      this._artboardsCache = [];
      return this._artboardsCache;
    }
    const list = this._readResultJson() || [];
    this._artboardsCache = list.map(([pageIdx, x, y, w, h]) => ({ pageIdx, x, y, w, h }));
    return this._artboardsCache;
  }

  setLivePage(pageIdx) {
    this.exp.engine_set_live_page(pageIdx == null ? -1 : pageIdx);
  }

  buildBoardOps(pageIdx) {
    const floatCount = this.exp.engine_build_board_ops(pageIdx);
    const framePtr = this.exp.engine_board_frame_ptr();
    const strPtr = this.exp.engine_board_strings_ptr();
    const strLen = this.exp.engine_board_strings_len();
    const ops = new Float32Array(this.mem.buffer, framePtr, floatCount);
    const strings = strLen > 0
      ? JSON.parse(dec.decode(new Uint8Array(this.mem.buffer, strPtr, strLen)))
      : [];
    return { ops, strings };
  }

  setSelection(pageIdx, nodeIds) {
    this._withBytes(JSON.stringify(nodeIds || []), (ptr, len) => {
      this.exp.engine_set_selection(pageIdx ?? -1, ptr, len);
    });
  }

  setHover(pageIdx, nodeIdx) {
    this.exp.engine_set_hover(pageIdx ?? -1, nodeIdx ?? -1);
  }

  setAltMode(active) {
    this.exp.engine_set_alt_mode(active ? 1 : 0);
  }

  setShowNoodles(active) {
    this.exp.engine_set_show_noodles(active ? 1 : 0);
  }

  setShowPixelGrid(active) {
    this.exp.engine_set_show_pixel_grid(active ? 1 : 0);
  }

  setAnnotations(overlays) {
    this._withBytes(JSON.stringify(overlays || []), (ptr, len) => {
      this.exp.engine_set_annotations(ptr, len);
    });
  }

  clearGuides() {
    this.exp.engine_clear_guides();
  }

  hitTest(sx, sy, deep = false, preferInteractive = false) {
    const n = this.exp.engine_hit_test_mode(sx, sy, deep ? 1 : 0, preferInteractive ? 1 : 0);
    return n > 0 ? this._readResultJson() : null;
  }

  marqueeQuery(sx1, sy1, sx2, sy2) {
    const n = this.exp.engine_marquee_query(sx1, sy1, sx2, sy2);
    return n > 0 ? this._readResultJson() : { pageIdx: null, nodeIds: [] };
  }

  snapDrag(pageIdx, nodeIds, dxWorld, dyWorld, thresholdPx = 6) {
    const n = this._withBytes(JSON.stringify(nodeIds || []), (ptr, len) =>
      this.exp.engine_snap_drag(pageIdx, ptr, len, dxWorld, dyWorld, thresholdPx),
    );
    return n > 0 ? this._readResultJson() : { dx: dxWorld, dy: dyWorld, snappedX: false, snappedY: false, guides: [] };
  }

  altMeasure(pageIdx, hoverSx, hoverSy) {
    const n = this.exp.engine_alt_measure(pageIdx, hoverSx, hoverSy);
    return n > 0 ? this._readResultJson() : { segments: [] };
  }

  layoutPreview(input) {
    const n = this._withBytes(JSON.stringify(input), (ptr, len) =>
      this.exp.engine_layout_preview(ptr, len),
    );
    return n > 0 ? this._readResultJson() : null;
  }

  auditPage(pageIdx) {
    const n = this.exp.engine_audit_page(pageIdx);
    return n > 0 ? this._readResultJson() : null;
  }

  buildFrame(flags = 0) {
    const t0 = performance.now();
    const floatCount = this.exp.engine_build_frame(flags);
    const framePtr = this.exp.engine_frame_ptr();
    const statsPtr = this.exp.engine_stats_ptr();

    const ops = new Float32Array(this.mem.buffer, framePtr, floatCount);
    const sv = this.exp.engine_strings_version();
    let strings = this.lastStrings;
    if (sv !== this._lastStringsVersion) {
      const strPtr = this.exp.engine_strings_ptr();
      const strLen = this.exp.engine_strings_len();
      strings = strLen > 0
        ? JSON.parse(dec.decode(new Uint8Array(this.mem.buffer, strPtr, strLen)))
        : [];
      this.lastStrings = strings;
      this._lastStringsVersion = sv;
    }
    const statsView = new Uint32Array(this.mem.buffer, statsPtr, 5);
    this.lastStats = {
      totalNodes: statsView[0],
      visibleNodes: statsView[1],
      culledNodes: statsView[2],
      drawOps: statsView[3],
      visibleBoards: statsView[4],
    };
    this.lastFrameMs = performance.now() - t0;
    return { ops, strings, stats: this.lastStats, wasmMs: this.lastFrameMs };
  }
}
