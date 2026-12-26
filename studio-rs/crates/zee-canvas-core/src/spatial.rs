use crate::scene::{PageScene, SceneNode};
use rstar::{RTree, RTreeObject, AABB};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy)]
pub struct NodeEntry {
    pub node_idx: usize,
    pub min_x: f32,
    pub min_y: f32,
    pub max_x: f32,
    pub max_y: f32,
    pub z_order: i32,
}

impl RTreeObject for NodeEntry {
    type Envelope = AABB<[f32; 2]>;

    fn envelope(&self) -> Self::Envelope {
        AABB::from_corners([self.min_x, self.min_y], [self.max_x, self.max_y])
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HitResult {
    pub kind: String,
    pub page_idx: usize,
    pub page_id: String,
    pub node_idx: Option<usize>,
    pub node_id: Option<String>,
    pub scoped_id: Option<String>,
    pub parent_id: Option<String>,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub locked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapGuide {
    /// "v" for vertical line (fixed x), "h" for horizontal line (fixed y)
    pub axis: String,
    pub pos: f32,
    pub start: f32,
    pub end: f32,
    pub kind: String,
    pub gap_value: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SnapResult {
    pub dx: f32,
    pub dy: f32,
    pub snapped_x: bool,
    pub snapped_y: bool,
    pub guides: Vec<SnapGuide>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DistanceSegment {
    pub axis: String, // "h" or "v"
    pub x1: f32,
    pub y1: f32,
    pub x2: f32,
    pub y2: f32,
    pub distance: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AltMeasureResult {
    pub source_id: Option<String>,
    pub target_id: Option<String>,
    pub segments: Vec<DistanceSegment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartSelectionHandle {
    pub x: f32,
    pub y: f32,
    pub idx: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartSelection {
    pub axis: String, // "row" or "column"
    pub gap: f32,
    pub node_ids: Vec<String>,
    pub gap_handles: Vec<SmartSelectionHandle>,
    pub reorder_dots: Vec<SmartSelectionHandle>,
}

#[derive(Debug, Default)]
pub struct PageSpatialIndex {
    pub tree: RTree<NodeEntry>,
    // Runtime-only row clones never enter design hit/marquee/snap or rendering queries.
    pub row_tree: RTree<NodeEntry>,
    pub id_to_idx: HashMap<String, usize>,
    pub scoped_to_idx: HashMap<String, usize>,
}

impl PageSpatialIndex {
    pub fn build(page: &PageScene) -> Self {
        let mut entries = Vec::with_capacity(page.nodes.len());
        let mut row_entries = Vec::new();
        let mut id_to_idx = HashMap::with_capacity(page.nodes.len());
        let mut scoped_to_idx = HashMap::with_capacity(page.nodes.len());

        for (i, n) in page.nodes.iter().enumerate() {
            if n.row_instance_scope.is_none() {
                id_to_idx.insert(n.id.clone(), i);
            }
            if !n.scoped_id.is_empty() {
                scoped_to_idx.insert(n.scoped_id.clone(), i);
            }
            if !n.visible || n.node_type == "phone-shell" || n.repeater_template_owner.is_some() {
                continue;
            }
            let min_x = n.x;
            let min_y = n.y;
            let max_x = n.x + n.w.max(1.0);
            let max_y = n.y + n.h.max(1.0);
            let entry = NodeEntry {
                node_idx: i,
                min_x,
                min_y,
                max_x,
                max_y,
                z_order: i as i32,
            };
            if n.row_instance_scope.is_some() { row_entries.push(entry); }
            else { entries.push(entry); }
        }

        Self {
            tree: RTree::bulk_load(entries),
            row_tree: RTree::bulk_load(row_entries),
            id_to_idx,
            scoped_to_idx,
        }
    }

    pub fn node_idx_of(&self, id: &str) -> Option<usize> {
        self.scoped_to_idx
            .get(id)
            .or_else(|| self.id_to_idx.get(id))
            .copied()
    }

    pub fn query_rect(&self, min_x: f32, min_y: f32, max_x: f32, max_y: f32) -> Vec<usize> {
        let env = AABB::from_corners([min_x, min_y], [max_x, max_y]);
        let mut hits: Vec<NodeEntry> = self.tree.locate_in_envelope_intersecting(&env).copied().collect();
        hits.sort_unstable_by_key(|e| e.z_order);
        hits.into_iter().map(|e| e.node_idx).collect()
    }

    /// Hit-tests at page-local coordinates (lx, ly).
    /// When `deep` is false, ignores non-interactive full-screen backgrounds so clicking blank canvas
    /// cleanly returns `None` (which bubbles up to `kind: "artboard"`).
    /// When `prefer_interactive` is true (Prototype / Preview mode), transparent hotspots are kept
    /// and interactive ancestor cards/tabs beat non-interactive child decorations (`_底板`, labels, icons).
    pub fn hit_test(
        &self,
        page: &PageScene,
        lx: f32,
        ly: f32,
        deep: bool,
        prefer_interactive: bool,
    ) -> Option<HitResult> {
        let env = AABB::from_corners([lx, ly], [lx, ly]);
        let row_entries = self.row_tree.locate_in_envelope_intersecting(&env);
        let mut candidates: Vec<(usize, &SceneNode)> = self
            .tree
            .locate_in_envelope_intersecting(&env)
            .chain(row_entries.filter(|_| prefer_interactive))
            .map(|e| (e.node_idx, &page.nodes[e.node_idx]))
            .filter(|(_, n)| {
                n.visible
                    && (n.row_instance_scope.is_none() || n.clip_bounds.as_ref().map_or(true, |c|
                        lx >= c.x && lx <= c.x + c.w && ly >= c.y && ly <= c.y + c.h))
                    && n.node_type != "phone-shell"
                    && (prefer_interactive || !n.is_transparent_hotspot())
                    && !n.boolean_operand.unwrap_or(false)
            })
            .collect();

        if candidates.is_empty() {
            return None;
        }

        let screen_w = page.board.screen_w;
        let screen_h = page.board.screen_h;
        // Native form widgets are clickable even without authored actions.
        let is_interactive = |n: &SceneNode| n.has_interactions() ||
            matches!(n.node_type.as_str(), "button" | "input" | "textarea" | "checkbox" | "radio" | "combobox" | "listbox");
        candidates.sort_by(|(_, a), (_, b)| {
            let a_bg = a.is_screen_background(screen_w, screen_h);
            let b_bg = b.is_screen_background(screen_w, screen_h);
            if a_bg != b_bg {
                return a_bg.cmp(&b_bg); // non-bg first
            }
            if prefer_interactive && !a_bg && !b_bg {
                let a_int = is_interactive(a);
                let b_int = is_interactive(b);
                if a_int != b_int {
                    return b_int.cmp(&a_int); // interactive cards/buttons/tabs first!
                }
                if a_int && b_int {
                    return (a.w * a.h)
                        .partial_cmp(&(b.w * b.h))
                        .unwrap_or(std::cmp::Ordering::Equal)
                        .then_with(|| b.depth.cmp(&a.depth))
                        .then_with(|| b.effective_z().cmp(&a.effective_z()));
                }
            }
            if deep {
                b.depth
                    .cmp(&a.depth)
                    .then_with(|| (a.w * a.h).partial_cmp(&(b.w * b.h)).unwrap_or(std::cmp::Ordering::Equal))
                    .then_with(|| b.effective_z().cmp(&a.effective_z()))
            } else {
                b.depth
                    .cmp(&a.depth)
                    .then_with(|| b.effective_z().cmp(&a.effective_z()))
            }
        });

        let (node_idx, picked) = candidates.first()?;
        if !deep
            && picked.is_screen_background(screen_w, screen_h)
            && !(if prefer_interactive { is_interactive(picked) } else { picked.has_interactions() })
        {
            return None;
        }
        Some(HitResult {
            kind: "node".to_string(),
            page_idx: 0,
            page_id: page.id.clone(),
            node_idx: Some(*node_idx),
            node_id: Some(picked.id.clone()),
            scoped_id: Some(picked.scoped_id.clone()),
            parent_id: picked.parent_id.clone(),
            x: picked.x,
            y: picked.y,
            w: picked.w,
            h: picked.h,
            locked: picked.locked,
        })
    }

    pub fn marquee_select(
        &self,
        page: &PageScene,
        min_x: f32,
        min_y: f32,
        max_x: f32,
        max_y: f32,
    ) -> Vec<String> {
        let env = AABB::from_corners([min_x, min_y], [max_x, max_y]);
        let screen_w = page.board.screen_w;
        let screen_h = page.board.screen_h;
        let raw: Vec<&SceneNode> = self
            .tree
            .locate_in_envelope_intersecting(&env)
            .map(|e| &page.nodes[e.node_idx])
            .filter(|n| {
                n.visible
                    && !n.locked
                    && !n.is_screen_background(screen_w, screen_h)
                    && !n.is_transparent_hotspot()
                    // Skip containers that completely enclose the marquee rectangle
                    && !(n.x <= min_x && n.y <= min_y && n.x + n.w >= max_x && n.y + n.h >= max_y)
            })
            .collect();

        let scoped_set: HashSet<&str> = raw.iter().map(|n| n.scoped_id.as_str()).collect();
        raw.into_iter()
            .filter(|n| {
                n.parent_scoped_id
                    .as_deref()
                    .map(|p| !scoped_set.contains(p))
                    .unwrap_or(true)
            })
            .map(|n| n.id.clone())
            .collect()
    }

    pub fn compute_snap_guides(
        &self,
        page: &PageScene,
        moving_ids: &[String],
        dx: f32,
        dy: f32,
        threshold: f32,
    ) -> SnapResult {
        if moving_ids.is_empty() {
            return SnapResult::default();
        }
        let moving_set: HashSet<&str> = moving_ids.iter().map(String::as_str).collect();
        let mut bx1 = f32::INFINITY;
        let mut by1 = f32::INFINITY;
        let mut bx2 = f32::NEG_INFINITY;
        let mut by2 = f32::NEG_INFINITY;

        for id in moving_ids {
            if let Some(idx) = self.node_idx_of(id) {
                let n = &page.nodes[idx];
                bx1 = bx1.min(n.x + dx);
                by1 = by1.min(n.y + dy);
                bx2 = bx2.max(n.x + n.w + dx);
                by2 = by2.max(n.y + n.h + dy);
            }
        }
        if !bx1.is_finite() {
            return SnapResult::default();
        }
        let bcx = (bx1 + bx2) * 0.5;
        let bcy = (by1 + by2) * 0.5;

        // Gather candidate target lines from R-Tree neighbors + artboard bounds
        let search_pad = 360.0f32;
        let neighbors = self.query_rect(
            bx1 - search_pad,
            by1 - search_pad,
            bx2 + search_pad,
            by2 + search_pad,
        );

        let mut x_targets: Vec<(f32, f32, f32)> = vec![
            (0.0, 0.0, page.board.screen_h),
            (page.board.screen_w * 0.5, 0.0, page.board.screen_h),
            (page.board.screen_w, 0.0, page.board.screen_h),
        ];
        let mut y_targets: Vec<(f32, f32, f32)> = vec![
            (0.0, 0.0, page.board.screen_w),
            (page.board.screen_h * 0.5, 0.0, page.board.screen_w),
            (page.board.screen_h, 0.0, page.board.screen_w),
        ];

        for ni in neighbors {
            let n = &page.nodes[ni];
            if moving_set.contains(n.id.as_str()) || moving_set.contains(n.scoped_id.as_str()) {
                continue;
            }
            if n.is_screen_background(page.board.screen_w, page.board.screen_h) {
                continue;
            }
            x_targets.push((n.x, n.y, n.y + n.h));
            x_targets.push((n.x + n.w * 0.5, n.y, n.y + n.h));
            x_targets.push((n.x + n.w, n.y, n.y + n.h));
            y_targets.push((n.y, n.x, n.x + n.w));
            y_targets.push((n.y + n.h * 0.5, n.x, n.x + n.w));
            y_targets.push((n.y + n.h, n.x, n.x + n.w));
        }

        let moving_xs = [bx1, bcx, bx2];
        let moving_ys = [by1, bcy, by2];

        let mut best_dx = threshold + 1.0;
        let mut snap_x: Option<(f32, f32, f32, f32)> = None;
        for mx in moving_xs {
            for &(tx, ty1, ty2) in &x_targets {
                let diff = tx - mx;
                if diff.abs() <= threshold && diff.abs() < best_dx.abs() {
                    best_dx = diff;
                    snap_x = Some((tx, by1.min(ty1), by2.max(ty2), diff));
                }
            }
        }

        let mut best_dy = threshold + 1.0;
        let mut snap_y: Option<(f32, f32, f32, f32)> = None;
        for my in moving_ys {
            for &(ty, tx1, tx2) in &y_targets {
                let diff = ty - my;
                if diff.abs() <= threshold && diff.abs() < best_dy.abs() {
                    best_dy = diff;
                    snap_y = Some((ty, bx1.min(tx1), bx2.max(tx2), diff));
                }
            }
        }

        let mut guides = Vec::new();
        let mut out_dx = dx;
        let mut out_dy = dy;
        let mut snapped_x = false;
        let mut snapped_y = false;

        if let Some((pos, start, end, adj)) = snap_x {
            out_dx += adj;
            snapped_x = true;
            guides.push(SnapGuide {
                axis: "v".to_string(),
                pos,
                start,
                end,
                kind: "align".to_string(),
                gap_value: None,
            });
        }
        if let Some((pos, start, end, adj)) = snap_y {
            out_dy += adj;
            snapped_y = true;
            guides.push(SnapGuide {
                axis: "h".to_string(),
                pos,
                start,
                end,
                kind: "align".to_string(),
                gap_value: None,
            });
        }

        SnapResult {
            dx: out_dx,
            dy: out_dy,
            snapped_x,
            snapped_y,
            guides,
        }
    }

    pub fn compute_alt_distances(
        &self,
        page: &PageScene,
        source_id: &str,
        hover_id: Option<&str>,
    ) -> AltMeasureResult {
        let Some(src_idx) = self.node_idx_of(source_id) else {
            return AltMeasureResult::default();
        };
        let a = &page.nodes[src_idx];
        let mut segments = Vec::new();

        // Target is either hovered sibling/node or the artboard bounds
        let (tx, ty, tw, th, target_id) = match hover_id.and_then(|id| {
            if id == source_id {
                None
            } else {
                self.node_idx_of(id).map(|i| {
                    let b = &page.nodes[i];
                    (b.x, b.y, b.w, b.h, Some(b.id.clone()))
                })
            }
        }) {
            Some(t) => t,
            None => (0.0, 0.0, page.board.screen_w, page.board.screen_h, None),
        };

        let a_cx = a.x + a.w * 0.5;
        let a_cy = a.y + a.h * 0.5;

        // If target contains source (e.g. artboard or parent container)
        let contains = tx <= a.x && ty <= a.y && tx + tw >= a.x + a.w && ty + th >= a.y + a.h;
        if contains {
            let left = (a.x - tx).round();
            let right = ((tx + tw) - (a.x + a.w)).round();
            let top = (a.y - ty).round();
            let bottom = ((ty + th) - (a.y + a.h)).round();
            if left > 0.0 {
                segments.push(DistanceSegment { axis: "h".into(), x1: tx, y1: a_cy, x2: a.x, y2: a_cy, distance: left });
            }
            if right > 0.0 {
                segments.push(DistanceSegment { axis: "h".into(), x1: a.x + a.w, y1: a_cy, x2: tx + tw, y2: a_cy, distance: right });
            }
            if top > 0.0 {
                segments.push(DistanceSegment { axis: "v".into(), x1: a_cx, y1: ty, x2: a_cx, y2: a.y, distance: top });
            }
            if bottom > 0.0 {
                segments.push(DistanceSegment { axis: "v".into(), x1: a_cx, y1: a.y + a.h, x2: a_cx, y2: ty + th, distance: bottom });
            }
        } else {
            // Horizontal gap
            if a.x + a.w < tx {
                let d = (tx - (a.x + a.w)).round();
                let mid_y = a_cy.clamp(ty, ty + th);
                segments.push(DistanceSegment { axis: "h".into(), x1: a.x + a.w, y1: mid_y, x2: tx, y2: mid_y, distance: d });
            } else if tx + tw < a.x {
                let d = (a.x - (tx + tw)).round();
                let mid_y = a_cy.clamp(ty, ty + th);
                segments.push(DistanceSegment { axis: "h".into(), x1: tx + tw, y1: mid_y, x2: a.x, y2: mid_y, distance: d });
            } else {
                // Edge offset when overlapping horizontally
                let dl = (a.x - tx).abs().round();
                if dl > 0.0 {
                    let y = ty.min(a.y + a.h);
                    segments.push(DistanceSegment { axis: "h".into(), x1: a.x.min(tx), y1: y, x2: a.x.max(tx), y2: y, distance: dl });
                }
            }

            // Vertical gap
            if a.y + a.h < ty {
                let d = (ty - (a.y + a.h)).round();
                let mid_x = a_cx.clamp(tx, tx + tw);
                segments.push(DistanceSegment { axis: "v".into(), x1: mid_x, y1: a.y + a.h, x2: mid_x, y2: ty, distance: d });
            } else if ty + th < a.y {
                let d = (a.y - (ty + th)).round();
                let mid_x = a_cx.clamp(tx, tx + tw);
                segments.push(DistanceSegment { axis: "v".into(), x1: mid_x, y1: ty + th, x2: mid_x, y2: a.y, distance: d });
            } else {
                let dt = (a.y - ty).abs().round();
                if dt > 0.0 {
                    let x = tx.min(a.x + a.w);
                    segments.push(DistanceSegment { axis: "v".into(), x1: x, y1: a.y.min(ty), x2: x, y2: a.y.max(ty), distance: dt });
                }
            }
        }

        AltMeasureResult {
            source_id: Some(a.id.clone()),
            target_id,
            segments,
        }
    }

    pub fn compute_smart_selection(
        &self,
        page: &PageScene,
        selected_ids: &[String],
    ) -> Option<SmartSelection> {
        if selected_ids.len() < 2 {
            return None;
        }
        let mut nodes: Vec<&SceneNode> = selected_ids
            .iter()
            .filter_map(|id| self.node_idx_of(id).map(|i| &page.nodes[i]))
            .collect();
        if nodes.len() < 2 {
            return None;
        }

        // Check horizontal row alignment (centers within 16px)
        nodes.sort_by(|a, b| a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal));
        let avg_cy = nodes.iter().map(|n| n.y + n.h * 0.5).sum::<f32>() / nodes.len() as f32;
        let is_row = nodes.iter().all(|n| (n.y + n.h * 0.5 - avg_cy).abs() < 20.0);

        if is_row {
            let gaps: Vec<f32> = nodes
                .windows(2)
                .map(|w| w[1].x - (w[0].x + w[0].w))
                .collect();
            let first = gaps[0];
            if gaps.iter().all(|g| (*g - first).abs() <= 2.5) {
                let gap_handles = nodes
                    .windows(2)
                    .enumerate()
                    .map(|(i, w)| SmartSelectionHandle {
                        x: (w[0].x + w[0].w + w[1].x) * 0.5,
                        y: avg_cy,
                        idx: i,
                    })
                    .collect();
                let reorder_dots = nodes
                    .iter()
                    .enumerate()
                    .map(|(i, n)| SmartSelectionHandle {
                        x: n.x + n.w * 0.5,
                        y: n.y + n.h * 0.5,
                        idx: i,
                    })
                    .collect();
                return Some(SmartSelection {
                    axis: "row".into(),
                    gap: first.round(),
                    node_ids: nodes.iter().map(|n| n.id.clone()).collect(),
                    gap_handles,
                    reorder_dots,
                });
            }
        }

        // Check vertical column alignment
        nodes.sort_by(|a, b| a.y.partial_cmp(&b.y).unwrap_or(std::cmp::Ordering::Equal));
        let avg_cx = nodes.iter().map(|n| n.x + n.w * 0.5).sum::<f32>() / nodes.len() as f32;
        let is_col = nodes.iter().all(|n| (n.x + n.w * 0.5 - avg_cx).abs() < 20.0);

        if is_col {
            let gaps: Vec<f32> = nodes
                .windows(2)
                .map(|w| w[1].y - (w[0].y + w[0].h))
                .collect();
            let first = gaps[0];
            if gaps.iter().all(|g| (*g - first).abs() <= 2.5) {
                let gap_handles = nodes
                    .windows(2)
                    .enumerate()
                    .map(|(i, w)| SmartSelectionHandle {
                        x: avg_cx,
                        y: (w[0].y + w[0].h + w[1].y) * 0.5,
                        idx: i,
                    })
                    .collect();
                let reorder_dots = nodes
                    .iter()
                    .enumerate()
                    .map(|(i, n)| SmartSelectionHandle {
                        x: n.x + n.w * 0.5,
                        y: n.y + n.h * 0.5,
                        idx: i,
                    })
                    .collect();
                return Some(SmartSelection {
                    axis: "column".into(),
                    gap: first.round(),
                    node_ids: nodes.iter().map(|n| n.id.clone()).collect(),
                    gap_handles,
                    reorder_dots,
                });
            }
        }

        None
    }
}
