pub mod audit;
pub mod camera;
pub mod color;
pub mod display_list;
pub mod flow_layout;
pub mod layout;
pub mod scene;
pub mod spatial;

use std::collections::{HashMap, HashSet};

pub use audit::{audit_page, AuditIssue, AuditReport, AuditSeverity};
pub use camera::Camera;
pub use color::{parse_color, rgba_to_hex, Rgba};
pub use display_list::{
    build_board_ops, build_frame, AnnotationOverlay, FrameBuildInput, FrameStats, ProposalOverlay,
    OP_ANNOTATION_ARROW, OP_ANNOTATION_PIN, OP_ANNOTATION_REGION, OP_ARTBOARD_SHELL,
    OP_HANDLE, OP_HOME_INDICATOR, OP_IMAGE, OP_ISLAND, OP_LINE, OP_PATH, OP_PIXEL_GRID,
    OP_PROTOTYPE_NOODLE, OP_RECT, OP_RECT_FX, OP_REDLINE_DISTANCE, OP_SELECTION_BOX,
    OP_SNAP_GUIDE, OP_TEXT,
};
pub use flow_layout::{layout_prototype_flow, PrototypeLink};
pub use layout::{compute_auto_layout, LayoutInput, LayoutItem, LayoutResult, LayoutResultItem};
pub use scene::{
    Board, Island, PageScene, Scene, SceneNode, TextSpan,
};
pub use spatial::{
    AltMeasureResult, DistanceSegment, HitResult, PageSpatialIndex, SmartSelection, SnapGuide,
    SnapResult,
};

#[derive(Debug, Clone, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NodePatch {
    pub x: Option<f32>,
    pub y: Option<f32>,
    pub w: Option<f32>,
    pub h: Option<f32>,
    pub radius: Option<f32>,
    pub opacity: Option<f32>,
    pub rotation: Option<f32>,
    pub stroke_width: Option<f32>,
    pub font_size: Option<f32>,
    pub line_height: Option<f32>,
    pub letter_spacing: Option<f32>,
    pub fill: Option<String>,
    pub stroke: Option<String>,
    pub color: Option<String>,
    pub font_family: Option<String>,
    pub text_align: Option<String>,
    pub text: Option<String>,
    pub name: Option<String>,
    pub italic: Option<bool>,
    pub underline: Option<bool>,
    pub strikethrough: Option<bool>,
    pub visible: Option<bool>,
    pub locked: Option<bool>,
    pub font_weight: Option<serde_json::Value>,
}

#[derive(Debug, Clone)]
pub struct ArtboardRect {
    pub page_idx: usize,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Debug, Default)]
pub struct Engine {
    pub scene: Option<Scene>,
    pub links: std::cell::OnceCell<Vec<PrototypeLink>>,
    pub artboards: Vec<ArtboardRect>,
    pub spatial: Vec<PageSpatialIndex>,
    pub camera: Camera,
    pub viewport_w: f32,
    pub viewport_h: f32,
    pub dpr: f32,
    pub selected_page_idx: Option<usize>,
    pub selected_node_ids: Vec<String>,
    pub hover_page_idx: Option<usize>,
    pub hover_node_idx: Option<usize>,
    pub alt_mode: bool,
    pub show_noodles: bool,
    pub show_pixel_grid: bool,
    pub live_page_idx: Option<usize>,
    pub spread_panel_id: Option<String>,
    pub annotations: Vec<AnnotationOverlay>,
    pub proposal: Option<ProposalOverlay>,
    pub active_snap_guides: Vec<SnapGuide>,
    pub active_distances: Vec<DistanceSegment>,
    pub frame_data: Vec<f32>,
    pub frame_strings: Vec<String>,
    pub frame_stats: FrameStats,
    pub string_lookup: HashMap<String, u32>,
    pub board_frame_data: Vec<f32>,
    pub board_frame_strings: Vec<String>,
    pub board_string_lookup: HashMap<String, u32>,
}

/// Group mixed-size artboards (e.g. 390px mobile screens + 1280px desktop dashboards)
/// into compact homogeneous sections so narrow boards never inherit a 1280px column gap.
pub fn layout_artboards(pages: &[PageScene], avail_w: f32, _avail_h: f32) -> Vec<(f32, f32)> {
    if pages.is_empty() {
        return Vec::new();
    }
    let gap_x = 64.0f32;
    let gap_y = 96.0f32;
    let section_gap = 160.0f32;
    let mut positions = vec![(0.0f32, 0.0f32); pages.len()];

    // Preserve document order inside mobile (<=640) and web/desktop (>640) buckets.
    let mut mobile_idx = Vec::new();
    let mut wide_idx = Vec::new();
    for (i, p) in pages.iter().enumerate() {
        if p.board.total_w > 640.0 {
            wide_idx.push(i);
        } else {
            mobile_idx.push(i);
        }
    }

    let mut cur_y = 40.0f32;
    let mut place_section = |indices: &[usize]| {
        if indices.is_empty() {
            return;
        }
        let max_w = indices
            .iter()
            .map(|&i| pages[i].board.total_w.max(100.0))
            .fold(100.0f32, f32::max);
        let max_h = indices
            .iter()
            .map(|&i| pages[i].board.total_h.max(100.0))
            .fold(100.0f32, f32::max);
        let n = indices.len();
        let cols = if n <= 1 {
            1
        } else if max_w > 640.0 {
            n.min(if n <= 4 { n } else { 3 })
        } else if n <= 6 {
            let target = ((avail_w / (max_w + gap_x)).round() as usize).clamp(2, 4);
            target.min(n)
        } else {
            // Aim for a pleasant ~16:10 grid wall for large mobile flows (e.g. 52 boards -> 9-10 cols).
            let est = ((n as f32 * (max_h + gap_y) * 1.45 / (max_w + gap_x)).sqrt().round() as usize).clamp(4, 10);
            est.min(n)
        };
        let rows = (n + cols - 1) / cols;
        for (slot, &pi) in indices.iter().enumerate() {
            let col = slot % cols;
            let row = slot / cols;
            positions[pi] = (
                60.0 + col as f32 * (max_w + gap_x),
                cur_y + row as f32 * (max_h + gap_y),
            );
        }
        cur_y += rows as f32 * max_h + (rows.saturating_sub(1)) as f32 * gap_y + section_gap;
    };

    place_section(&mobile_idx);
    place_section(&wide_idx);
    positions
}

impl Engine {
    pub fn new() -> Self {
        Self {
            viewport_w: 1440.0,
            viewport_h: 900.0,
            dpr: 1.0,
            show_pixel_grid: true,
            ..Self::default()
        }
    }

    pub fn load_scene(&mut self, scene: Scene) {
        let mut spatial = Vec::with_capacity(scene.pages.len());
        let mut artboards = Vec::with_capacity(scene.pages.len());

        // Auto-grid layout: preserves previous positions if same page ids exist
        let prev_positions: HashMap<String, (f32, f32)> = self
            .scene
            .as_ref()
            .map(|old| {
                old.pages
                    .iter()
                    .enumerate()
                    .filter_map(|(i, p)| self.artboards.get(i).map(|a| (p.id.clone(), (a.x, a.y))))
                    .collect()
            })
            .unwrap_or_default();

        let auto_positions = layout_artboards(
            &scene.pages,
            (self.viewport_w - 540.0).max(320.0),
            (self.viewport_h - 140.0).max(240.0),
        );

        for (i, page) in scene.pages.iter().enumerate() {
            spatial.push(PageSpatialIndex::build(page));
            let (x, y) = if let Some(&pos) = prev_positions.get(&page.id) {
                pos
            } else {
                auto_positions[i]
            };
            artboards.push(ArtboardRect {
                page_idx: i,
                x,
                y,
                w: page.board.total_w,
                h: page.board.total_h,
            });
        }

        if self.selected_page_idx.map(|i| i >= scene.pages.len()).unwrap_or(true) {
            self.selected_page_idx = if scene.pages.is_empty() { None } else { Some(0) };
        }
        self.spatial = spatial;
        self.artboards = artboards;
        self.links.take();
        self.scene = Some(scene);
    }

    pub fn prototype_links(&self) -> &[PrototypeLink] {
        self.links.get_or_init(|| self.scene.as_ref()
            .map(|s| flow_layout::prototype_links(&s.pages)).unwrap_or_default())
    }

    pub fn set_viewport(&mut self, w: f32, h: f32, dpr: f32) {
        self.viewport_w = w.max(1.0);
        self.viewport_h = h.max(1.0);
        self.dpr = dpr.clamp(0.5, 4.0);
    }

    pub fn set_artboard_pos(&mut self, page_idx: usize, x: f32, y: f32) {
        if let Some(ab) = self.artboards.get_mut(page_idx) {
            ab.x = x;
            ab.y = y;
        }
    }

    /// O(1) in-place live mutation for 120fps color picking, scrubbing, text typing & dragging.
    /// Rebuilds the single page's R-Tree ONLY when geometry (`x/y/w/h`) or `visible` changes.
    pub fn patch_node(&mut self, page_idx: usize, node_id: &str, patch: &NodePatch) -> bool {
        let Some(scene) = self.scene.as_mut() else { return false };
        let Some(page) = scene.pages.get_mut(page_idx) else { return false };
        let Some(idx) = self.spatial.get(page_idx) else { return false };
        let Some(ni) = idx.node_idx_of(node_id) else { return false };
        let Some(node) = page.nodes.get_mut(ni) else { return false };

        let mut spatial_dirty = false;
        if let Some(v) = patch.x { node.x = v; spatial_dirty = true; }
        if let Some(v) = patch.y { node.y = v; spatial_dirty = true; }
        if let Some(v) = patch.w { node.w = v.max(1.0); spatial_dirty = true; }
        if let Some(v) = patch.h { node.h = v.max(1.0); spatial_dirty = true; }
        if let Some(v) = patch.visible { node.visible = v; spatial_dirty = true; }

        if let Some(v) = patch.radius { node.radius = Some(v.max(0.0)); }
        if let Some(v) = patch.opacity { node.opacity = v.clamp(0.0, 1.0); }
        if let Some(v) = patch.rotation { node.rotation = Some(v); }
        if let Some(v) = patch.stroke_width { node.stroke_width = Some(v.max(0.0)); }
        if let Some(v) = patch.font_size { node.font_size = Some(v.max(1.0)); }
        if let Some(v) = patch.line_height { node.line_height = Some(v.max(1.0)); }
        if let Some(v) = patch.letter_spacing { node.letter_spacing = Some(v); }

        fn normalize_color_patch(raw: &str) -> String {
            let s = raw.trim();
            if s.is_empty() || s.eq_ignore_ascii_case("transparent") || s.eq_ignore_ascii_case("none") {
                "#FFFFFF00".to_string()
            } else {
                s.to_string()
            }
        }
        if let Some(v) = &patch.fill { node.fill = Some(normalize_color_patch(v)); }
        if let Some(v) = &patch.stroke { node.stroke = Some(normalize_color_patch(v)); }
        if let Some(v) = &patch.color { node.color = Some(normalize_color_patch(v)); }
        if let Some(v) = &patch.font_family { node.font_family = Some(v.clone()); }
        if let Some(v) = &patch.text_align { node.text_align = Some(v.clone()); }
        if let Some(v) = &patch.text { node.text = Some(v.clone()); }
        if let Some(v) = &patch.name { node.name = Some(v.clone()); }
        if let Some(v) = patch.italic { node.italic = Some(v); }
        if let Some(v) = patch.underline { node.underline = Some(v); }
        if let Some(v) = patch.strikethrough { node.strikethrough = Some(v); }
        if let Some(v) = patch.locked { node.locked = v; }
        if let Some(v) = &patch.font_weight { node.font_weight = Some(v.clone()); }

        if node.on.is_some() && (spatial_dirty || patch.text.is_some() || patch.name.is_some()) {
            self.links.take();
        }
        if spatial_dirty {
            self.spatial[page_idx] = PageSpatialIndex::build(page);
        }
        true
    }

    pub fn arrange_grid(&mut self, pad_l: f32, pad_t: f32, pad_r: f32, pad_b: f32) {
        let Some(scene) = &self.scene else { return };
        if scene.pages.is_empty() {
            return;
        }
        let avail_w = (self.viewport_w - pad_l - pad_r).max(200.0);
        let avail_h = (self.viewport_h - pad_t - pad_b).max(200.0);
        let positions = layout_artboards(&scene.pages, avail_w, avail_h);
        for (i, ab) in self.artboards.iter_mut().enumerate() {
            ab.x = positions[i].0;
            ab.y = positions[i].1;
        }
    }

    pub fn arrange_flow(&mut self) {
        let Some(scene) = &self.scene else { return };
        if scene.pages.is_empty() {
            return;
        }
        let positions = flow_layout::layout_links(&scene.pages, self.prototype_links());
        for (i, ab) in self.artboards.iter_mut().enumerate() {
            if let Some(&(x, y)) = positions.get(i) {
                ab.x = x;
                ab.y = y;
            }
        }
    }

    pub fn fit_all(&mut self, pad_l: f32, pad_t: f32, pad_r: f32, pad_b: f32) {
        if self.artboards.is_empty() {
            return;
        }
        let mut min_x = f32::INFINITY;
        let mut min_y = f32::INFINITY;
        let mut max_x = f32::NEG_INFINITY;
        let mut max_y = f32::NEG_INFINITY;
        for ab in &self.artboards {
            min_x = min_x.min(ab.x);
            min_y = min_y.min(ab.y - 28.0);
            max_x = max_x.max(ab.x + ab.w);
            max_y = max_y.max(ab.y + ab.h);
        }
        self.camera.fit_rect(
            min_x,
            min_y,
            (max_x - min_x).max(1.0),
            (max_y - min_y).max(1.0),
            self.viewport_w,
            self.viewport_h,
            pad_l,
            pad_t,
            pad_r,
            pad_b,
            1.5,
        );
    }

    pub fn fit_page(&mut self, page_idx: usize, pad_l: f32, pad_t: f32, pad_r: f32, pad_b: f32) {
        let Some(ab) = self.artboards.get(page_idx) else { return };
        self.camera.fit_rect(
            ab.x,
            ab.y - 28.0,
            ab.w.max(1.0),
            (ab.h + 28.0).max(1.0),
            self.viewport_w,
            self.viewport_h,
            pad_l,
            pad_t,
            pad_r,
            pad_b,
            1.5,
        );
    }

    pub fn fit_selection(&mut self, pad_l: f32, pad_t: f32, pad_r: f32, pad_b: f32) {
        let (Some(scene), Some(page_idx)) = (&self.scene, self.selected_page_idx) else {
            return;
        };
        if self.selected_node_ids.is_empty() {
            self.fit_page(page_idx, pad_l, pad_t, pad_r, pad_b);
            return;
        }
        let (Some(page), Some(ab)) = (scene.pages.get(page_idx), self.artboards.get(page_idx)) else {
            return;
        };
        let selected: HashSet<&str> = self.selected_node_ids.iter().map(String::as_str).collect();
        let ox = ab.x + page.board.shell_pad;
        let oy = ab.y + page.board.shell_pad;
        let mut min_x = f32::INFINITY;
        let mut min_y = f32::INFINITY;
        let mut max_x = f32::NEG_INFINITY;
        let mut max_y = f32::NEG_INFINITY;
        for n in &page.nodes {
            if selected.contains(n.id.as_str()) || selected.contains(n.scoped_id.as_str()) {
                min_x = min_x.min(ox + n.x);
                min_y = min_y.min(oy + n.y);
                max_x = max_x.max(ox + n.x + n.w);
                max_y = max_y.max(oy + n.y + n.h);
            }
        }
        if min_x.is_finite() {
            self.camera.fit_rect(
                min_x - 32.0,
                min_y - 32.0,
                (max_x - min_x + 64.0).max(1.0),
                (max_y - min_y + 64.0).max(1.0),
                self.viewport_w,
                self.viewport_h,
                pad_l,
                pad_t,
                pad_r,
                pad_b,
                4.0,
            );
        } else {
            self.fit_page(page_idx, pad_l, pad_t, pad_r, pad_b);
        }
    }

    pub fn screen_to_world(&self, sx: f32, sy: f32) -> (f32, f32) {
        self.camera.screen_to_world(sx, sy)
    }

    pub fn hit_test_screen(&self, sx: f32, sy: f32, deep: bool) -> Option<HitResult> {
        self.hit_test_screen_mode(sx, sy, deep, false)
    }

    pub fn hit_test_screen_mode(
        &self,
        sx: f32,
        sy: f32,
        deep: bool,
        prefer_interactive: bool,
    ) -> Option<HitResult> {
        let scene = self.scene.as_ref()?;
        let (wx, wy) = self.screen_to_world(sx, sy);

        // 1. Artboard title headers sit just above each artboard (screen-scaled height).
        let header_h = (26.0 / self.camera.zoom).min(120.0);
        for ab in self.artboards.iter().rev() {
            if wx >= ab.x && wx <= ab.x + ab.w && wy >= ab.y - header_h && wy <= ab.y {
                let page = &scene.pages[ab.page_idx];
                return Some(HitResult {
                    kind: "artboard_header".to_string(),
                    page_idx: ab.page_idx,
                    page_id: page.id.clone(),
                    node_idx: None,
                    node_id: None,
                    scoped_id: None,
                    parent_id: None,
                    x: ab.x,
                    y: ab.y,
                    w: ab.w,
                    h: ab.h,
                    locked: false,
                });
            }
        }

        // 2. Hit test nodes inside each artboard from top-most board down.
        for ab in self.artboards.iter().rev() {
            if wx >= ab.x && wx <= ab.x + ab.w && wy >= ab.y && wy <= ab.y + ab.h {
                let page = &scene.pages[ab.page_idx];
                let lx = wx - (ab.x + page.board.shell_pad);
                let ly = wy - (ab.y + page.board.shell_pad);
                if let Some(hit) =
                    self.spatial[ab.page_idx].hit_test(page, lx, ly, deep, prefer_interactive)
                {
                    return Some(HitResult {
                        page_idx: ab.page_idx,
                        ..hit
                    });
                }
                return Some(HitResult {
                    kind: "artboard".to_string(),
                    page_idx: ab.page_idx,
                    page_id: page.id.clone(),
                    node_idx: None,
                    node_id: None,
                    scoped_id: None,
                    parent_id: None,
                    x: ab.x,
                    y: ab.y,
                    w: ab.w,
                    h: ab.h,
                    locked: false,
                });
            }
        }
        None
    }

    pub fn marquee_select_screen(
        &self,
        sx1: f32,
        sy1: f32,
        sx2: f32,
        sy2: f32,
    ) -> (Option<usize>, Vec<String>) {
        let Some(scene) = &self.scene else {
            return (None, Vec::new());
        };
        let (x1, y1) = self.screen_to_world(sx1.min(sx2), sy1.min(sy2));
        let (x2, y2) = self.screen_to_world(sx1.max(sx2), sy1.max(sy2));

        // Pick target page: prefer currently selected page if overlapping, else first overlapping.
        let target_idx = self
            .selected_page_idx
            .filter(|&i| {
                self.artboards
                    .get(i)
                    .map(|ab| ab.x < x2 && ab.x + ab.w > x1 && ab.y < y2 && ab.y + ab.h > y1)
                    .unwrap_or(false)
            })
            .or_else(|| {
                self.artboards
                    .iter()
                    .find(|ab| ab.x < x2 && ab.x + ab.w > x1 && ab.y < y2 && ab.y + ab.h > y1)
                    .map(|ab| ab.page_idx)
            });

        let Some(page_idx) = target_idx else {
            return (None, Vec::new());
        };
        let page = &scene.pages[page_idx];
        let ab = &self.artboards[page_idx];
        let ox = ab.x + page.board.shell_pad;
        let oy = ab.y + page.board.shell_pad;
        let ids = self.spatial[page_idx].marquee_select(page, x1 - ox, y1 - oy, x2 - ox, y2 - oy);
        (Some(page_idx), ids)
    }

    pub fn snap_drag(
        &mut self,
        page_idx: usize,
        moving_ids: &[String],
        dx_world: f32,
        dy_world: f32,
        threshold_px: f32,
    ) -> SnapResult {
        let Some(scene) = &self.scene else {
            return SnapResult::default();
        };
        let (Some(page), Some(idx)) = (scene.pages.get(page_idx), self.spatial.get(page_idx)) else {
            return SnapResult::default();
        };
        let threshold_world = (threshold_px / self.camera.zoom.max(0.01)).clamp(0.5, 40.0);
        let res = idx.compute_snap_guides(page, moving_ids, dx_world, dy_world, threshold_world);
        self.active_snap_guides = res.guides.clone();
        res
    }

    pub fn alt_measure(&mut self, page_idx: usize, hover_sx: f32, hover_sy: f32) -> AltMeasureResult {
        let Some(scene) = &self.scene else {
            self.active_distances.clear();
            return AltMeasureResult::default();
        };
        let (Some(page), Some(ab), Some(idx)) = (
            scene.pages.get(page_idx),
            self.artboards.get(page_idx),
            self.spatial.get(page_idx),
        ) else {
            self.active_distances.clear();
            return AltMeasureResult::default();
        };
        let Some(source_id) = self.selected_node_ids.first() else {
            self.active_distances.clear();
            return AltMeasureResult::default();
        };
        let (wx, wy) = self.screen_to_world(hover_sx, hover_sy);
        let lx = wx - (ab.x + page.board.shell_pad);
        let ly = wy - (ab.y + page.board.shell_pad);
        let hover_id = idx.hit_test(page, lx, ly, true, false).and_then(|h| {
            let ni = h.node_idx?;
            let n = page.nodes.get(ni)?;
            if n.id == *source_id || n.is_screen_background(page.board.screen_w, page.board.screen_h) {
                None
            } else {
                Some(n.id.clone())
            }
        });
        let res = idx.compute_alt_distances(page, source_id, hover_id.as_deref());
        self.active_distances = res.segments.clone();
        res
    }

    pub fn build_board_ops(&mut self, page_idx: usize) -> usize {
        self.board_frame_data.clear();
        self.board_frame_strings.clear();
        self.board_string_lookup.clear();
        let Some(page) = self.scene.as_ref().and_then(|s| s.pages.get(page_idx)) else {
            return 0;
        };
        build_board_ops(
            page,
            &mut self.board_frame_data,
            &mut self.board_frame_strings,
            &mut self.board_string_lookup,
        );
        self.board_frame_data.len()
    }

    pub fn build_frame(&mut self, flags: u32) -> usize {
        let show_noodles = self.show_noodles || (flags & 1 != 0);
        if show_noodles { self.prototype_links(); }
        let input = FrameBuildInput {
            scene: self.scene.as_ref(),
            artboards: &self.artboards,
            spatial: &self.spatial,
            camera: &self.camera,
            viewport_w: self.viewport_w,
            viewport_h: self.viewport_h,
            dpr: self.dpr,
            selected_page_idx: self.selected_page_idx,
            selected_node_ids: &self.selected_node_ids,
            hover_page_idx: self.hover_page_idx,
            hover_node_idx: self.hover_node_idx,
            alt_mode: self.alt_mode,
            show_noodles,
            show_pixel_grid: self.show_pixel_grid,
            shells_only: (flags & 2) != 0,
            live_page_idx: self.live_page_idx,
            spread_panel_id: self.spread_panel_id.as_deref(),
            annotations: &self.annotations,
            proposal: self.proposal.as_ref(),
            snap_guides: &self.active_snap_guides,
            distances: &self.active_distances,
        };
        self.frame_data.clear();
        self.frame_strings.clear();
        self.string_lookup.clear();
        let links = self.links.get().map(Vec::as_slice).unwrap_or_default();
        self.frame_stats = display_list::build_indexed_frame(
            &input, links,
            &mut self.frame_data,
            &mut self.frame_strings,
            &mut self.string_lookup,
        );
        self.frame_data.len()
    }
}
