use std::cell::RefCell;
use std::slice;
use zee_canvas_core::{
    audit_page, compute_auto_layout, AnnotationOverlay, Engine, LayoutInput, NodePatch, Scene,
};

struct WasmState {
    engine: Engine,
    result_buf: Vec<u8>,
    strings_buf: Vec<u8>,
    strings_version: u32,
    last_frame_strings: Vec<String>,
    board_strings_buf: Vec<u8>,
}

thread_local! {
    static STATE: RefCell<WasmState> = RefCell::new(WasmState {
        engine: Engine::new(),
        result_buf: Vec::new(),
        strings_buf: Vec::new(),
        strings_version: 0,
        last_frame_strings: Vec::new(),
        board_strings_buf: Vec::new(),
    });
}

fn read_str(ptr: *const u8, len: usize) -> &'static str {
    if ptr.is_null() || len == 0 {
        return "";
    }
    let bytes = unsafe { slice::from_raw_parts(ptr, len) };
    std::str::from_utf8(bytes).unwrap_or("")
}

fn write_result<T: serde::Serialize>(st: &mut WasmState, value: &T) -> i32 {
    st.result_buf = serde_json::to_vec(value).unwrap_or_default();
    st.result_buf.len() as i32
}

#[no_mangle]
pub extern "C" fn wasm_alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[no_mangle]
pub extern "C" fn wasm_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    unsafe {
        let _ = Vec::from_raw_parts(ptr, 0, len);
    }
}

#[no_mangle]
pub extern "C" fn engine_result_ptr() -> *const u8 {
    STATE.with(|s| s.borrow().result_buf.as_ptr())
}

#[no_mangle]
pub extern "C" fn engine_result_len() -> usize {
    STATE.with(|s| s.borrow().result_buf.len())
}

#[no_mangle]
pub extern "C" fn engine_load_scene(ptr: *const u8, len: usize) -> i32 {
    let raw = read_str(ptr, len);
    let parsed: Result<Scene, _> = serde_json::from_str(raw);
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        match parsed {
            Ok(scene) => {
                let page_count = scene.pages.len() as i32;
                st.engine.load_scene(scene);
                page_count
            }
            Err(e) => {
                st.result_buf = e.to_string().into_bytes();
                -1
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn engine_set_viewport(w: f32, h: f32, dpr: f32) {
    STATE.with(|s| s.borrow_mut().engine.set_viewport(w, h, dpr));
}

#[no_mangle]
pub extern "C" fn engine_set_camera(pan_x: f32, pan_y: f32, zoom: f32) {
    STATE.with(|s| s.borrow_mut().engine.camera.set(pan_x, pan_y, zoom));
}

#[no_mangle]
pub extern "C" fn engine_get_camera(out_ptr: *mut f32) {
    if out_ptr.is_null() {
        return;
    }
    STATE.with(|s| {
        let c = s.borrow().engine.camera;
        unsafe {
            *out_ptr = c.pan_x;
            *out_ptr.add(1) = c.pan_y;
            *out_ptr.add(2) = c.zoom;
        }
    });
}

#[no_mangle]
pub extern "C" fn engine_zoom_at(sx: f32, sy: f32, factor: f32) {
    STATE.with(|s| s.borrow_mut().engine.camera.zoom_at(sx, sy, factor));
}

#[no_mangle]
pub extern "C" fn engine_pan_by(dx: f32, dy: f32) {
    STATE.with(|s| s.borrow_mut().engine.camera.pan_by(dx, dy));
}

#[no_mangle]
pub extern "C" fn engine_arrange_grid(pad_l: f32, pad_t: f32, pad_r: f32, pad_b: f32) {
    STATE.with(|s| s.borrow_mut().engine.arrange_grid(pad_l, pad_t, pad_r, pad_b));
}

#[no_mangle]
pub extern "C" fn engine_arrange_flow() {
    STATE.with(|s| s.borrow_mut().engine.arrange_flow());
}

#[no_mangle]
pub extern "C" fn engine_fit_all(pad_l: f32, pad_t: f32, pad_r: f32, pad_b: f32) {
    STATE.with(|s| s.borrow_mut().engine.fit_all(pad_l, pad_t, pad_r, pad_b));
}

#[no_mangle]
pub extern "C" fn engine_fit_page(page_idx: u32, pad_l: f32, pad_t: f32, pad_r: f32, pad_b: f32) {
    STATE.with(|s| {
        s.borrow_mut()
            .engine
            .fit_page(page_idx as usize, pad_l, pad_t, pad_r, pad_b)
    });
}

#[no_mangle]
pub extern "C" fn engine_fit_selection(pad_l: f32, pad_t: f32, pad_r: f32, pad_b: f32) {
    STATE.with(|s| {
        s.borrow_mut()
            .engine
            .fit_selection(pad_l, pad_t, pad_r, pad_b)
    });
}

#[no_mangle]
pub extern "C" fn engine_set_artboard_pos(page_idx: u32, x: f32, y: f32) {
    STATE.with(|s| s.borrow_mut().engine.set_artboard_pos(page_idx as usize, x, y));
}

#[no_mangle]
pub extern "C" fn engine_patch_node(
    page_idx: u32,
    id_ptr: *const u8,
    id_len: usize,
    patch_ptr: *const u8,
    patch_len: usize,
) -> i32 {
    let node_id = read_str(id_ptr, id_len);
    let raw = read_str(patch_ptr, patch_len);
    let Ok(patch) = serde_json::from_str::<NodePatch>(raw) else {
        return -1;
    };
    STATE.with(|s| {
        if s.borrow_mut().engine.patch_node(page_idx as usize, node_id, &patch) {
            1
        } else {
            0
        }
    })
}

#[no_mangle]
pub extern "C" fn engine_prototype_links() -> i32 {
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        st.result_buf = serde_json::to_vec(st.engine.prototype_links()).unwrap_or_default();
        st.result_buf.len() as i32
    })
}

#[no_mangle]
pub extern "C" fn engine_get_artboards() -> i32 {
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        let list: Vec<(usize, f32, f32, f32, f32)> = st
            .engine
            .artboards
            .iter()
            .map(|a| (a.page_idx, a.x, a.y, a.w, a.h))
            .collect();
        write_result(&mut st, &list)
    })
}

#[no_mangle]
pub extern "C" fn engine_set_selection(page_idx: i32, json_ptr: *const u8, len: usize) -> i32 {
    let raw = read_str(json_ptr, len);
    let ids: Vec<String> = serde_json::from_str(raw).unwrap_or_default();
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        st.engine.selected_page_idx = if page_idx >= 0 {
            Some(page_idx as usize)
        } else {
            None
        };
        st.engine.selected_node_ids = ids;
        st.engine.selected_node_ids.len() as i32
    })
}

#[no_mangle]
pub extern "C" fn engine_set_hover(page_idx: i32, node_idx: i32) {
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        st.engine.hover_page_idx = if page_idx >= 0 { Some(page_idx as usize) } else { None };
        st.engine.hover_node_idx = if node_idx >= 0 { Some(node_idx as usize) } else { None };
    });
}

#[no_mangle]
pub extern "C" fn engine_set_alt_mode(active: u32) {
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        st.engine.alt_mode = active != 0;
        if active == 0 {
            st.engine.active_distances.clear();
        }
    });
}

#[no_mangle]
pub extern "C" fn engine_set_show_noodles(active: u32) {
    STATE.with(|s| s.borrow_mut().engine.show_noodles = active != 0);
}

#[no_mangle]
pub extern "C" fn engine_set_show_pixel_grid(active: u32) {
    STATE.with(|s| s.borrow_mut().engine.show_pixel_grid = active != 0);
}

#[no_mangle]
pub extern "C" fn engine_set_annotations(json_ptr: *const u8, len: usize) -> i32 {
    let raw = read_str(json_ptr, len);
    let anns: Vec<AnnotationOverlay> = serde_json::from_str(raw).unwrap_or_default();
    let count = anns.len() as i32;
    STATE.with(|s| s.borrow_mut().engine.annotations = anns);
    count
}

#[no_mangle]
pub extern "C" fn engine_clear_guides() {
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        st.engine.active_snap_guides.clear();
        st.engine.active_distances.clear();
    });
}

#[no_mangle]
pub extern "C" fn engine_hit_test(sx: f32, sy: f32, deep: u32) -> i32 {
    engine_hit_test_mode(sx, sy, deep, 0)
}

#[no_mangle]
pub extern "C" fn engine_hit_test_mode(sx: f32, sy: f32, deep: u32, prefer_interactive: u32) -> i32 {
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        match st
            .engine
            .hit_test_screen_mode(sx, sy, deep != 0, prefer_interactive != 0)
        {
            Some(hit) => write_result(&mut st, &hit),
            None => {
                st.result_buf.clear();
                0
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn engine_marquee_query(sx1: f32, sy1: f32, sx2: f32, sy2: f32) -> i32 {
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        let (page_idx, node_ids) = st.engine.marquee_select_screen(sx1, sy1, sx2, sy2);
        let payload = serde_json::json!({ "pageIdx": page_idx, "nodeIds": node_ids });
        write_result(&mut st, &payload)
    })
}

#[no_mangle]
pub extern "C" fn engine_snap_drag(
    page_idx: u32,
    json_ids_ptr: *const u8,
    json_ids_len: usize,
    dx_world: f32,
    dy_world: f32,
    threshold_px: f32,
) -> i32 {
    let raw = read_str(json_ids_ptr, json_ids_len);
    let ids: Vec<String> = serde_json::from_str(raw).unwrap_or_default();
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        let res = st
            .engine
            .snap_drag(page_idx as usize, &ids, dx_world, dy_world, threshold_px);
        write_result(&mut st, &res)
    })
}

#[no_mangle]
pub extern "C" fn engine_alt_measure(page_idx: u32, hover_sx: f32, hover_sy: f32) -> i32 {
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        let res = st.engine.alt_measure(page_idx as usize, hover_sx, hover_sy);
        write_result(&mut st, &res)
    })
}

#[no_mangle]
pub extern "C" fn engine_layout_preview(json_ptr: *const u8, len: usize) -> i32 {
    let raw = read_str(json_ptr, len);
    let Ok(input) = serde_json::from_str::<LayoutInput>(raw) else {
        return -1;
    };
    let result = compute_auto_layout(&input);
    STATE.with(|s| write_result(&mut s.borrow_mut(), &result))
}

#[no_mangle]
pub extern "C" fn engine_audit_page(page_idx: u32) -> i32 {
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        let Some(page) = st.engine.scene.as_ref().and_then(|sc| sc.pages.get(page_idx as usize)) else {
            return -1;
        };
        let report = audit_page(page, None);
        write_result(&mut st, &report)
    })
}

#[no_mangle]
pub extern "C" fn engine_build_frame(flags: u32) -> usize {
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        let n = st.engine.build_frame(flags);
        let WasmState {
            engine,
            strings_buf,
            last_frame_strings,
            strings_version,
            ..
        } = &mut *st;
        if engine.frame_strings != *last_frame_strings {
            *strings_buf = serde_json::to_vec(&engine.frame_strings).unwrap_or_default();
            last_frame_strings.clone_from(&engine.frame_strings);
            *strings_version = strings_version.wrapping_add(1);
        }
        n
    })
}

#[no_mangle]
pub extern "C" fn engine_strings_version() -> u32 {
    STATE.with(|s| s.borrow().strings_version)
}

#[no_mangle]
pub extern "C" fn engine_camera_ptr() -> *const f32 {
    STATE.with(|s| (&s.borrow().engine.camera as *const zee_canvas_core::Camera).cast::<f32>())
}

#[no_mangle]
pub extern "C" fn engine_set_live_page(page_idx: i32) {
    STATE.with(|s| {
        s.borrow_mut().engine.live_page_idx = if page_idx >= 0 {
            Some(page_idx as usize)
        } else {
            None
        };
    });
}

#[no_mangle]
pub extern "C" fn engine_build_board_ops(page_idx: u32) -> usize {
    STATE.with(|s| {
        let mut st = s.borrow_mut();
        let n = st.engine.build_board_ops(page_idx as usize);
        st.board_strings_buf = serde_json::to_vec(&st.engine.board_frame_strings).unwrap_or_default();
        n
    })
}

#[no_mangle]
pub extern "C" fn engine_board_frame_ptr() -> *const f32 {
    STATE.with(|s| s.borrow().engine.board_frame_data.as_ptr())
}

#[no_mangle]
pub extern "C" fn engine_board_strings_ptr() -> *const u8 {
    STATE.with(|s| s.borrow().board_strings_buf.as_ptr())
}

#[no_mangle]
pub extern "C" fn engine_board_strings_len() -> usize {
    STATE.with(|s| s.borrow().board_strings_buf.len())
}

#[no_mangle]
pub extern "C" fn engine_frame_ptr() -> *const f32 {
    STATE.with(|s| s.borrow().engine.frame_data.as_ptr())
}

#[no_mangle]
pub extern "C" fn engine_strings_ptr() -> *const u8 {
    STATE.with(|s| s.borrow().strings_buf.as_ptr())
}

#[no_mangle]
pub extern "C" fn engine_strings_len() -> usize {
    STATE.with(|s| s.borrow().strings_buf.len())
}

#[no_mangle]
pub extern "C" fn engine_stats_ptr() -> *const u32 {
    STATE.with(|s| (&s.borrow().engine.frame_stats as *const zee_canvas_core::FrameStats).cast::<u32>())
}
