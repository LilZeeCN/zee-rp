use crate::camera::Camera;
use crate::color::{parse_color, Rgba};
use crate::scene::{PageScene, Scene, SceneNode};
use crate::spatial::{DistanceSegment, PageSpatialIndex, SnapGuide};
use crate::ArtboardRect;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

// Display-list op codes emitted into flat Float32Array for zero-copy JS/WebGPU/Canvas2D playback.
pub const OP_ARTBOARD_SHELL: f32 = 1.0;
pub const OP_RECT: f32 = 2.0;
pub const OP_IMAGE: f32 = 3.0;
pub const OP_TEXT: f32 = 4.0;
pub const OP_PATH: f32 = 5.0;
pub const OP_SELECTION_BOX: f32 = 6.0;
pub const OP_HANDLE: f32 = 7.0;
pub const OP_SNAP_GUIDE: f32 = 8.0;
pub const OP_REDLINE_DISTANCE: f32 = 9.0;
pub const OP_PROTOTYPE_NOODLE: f32 = 10.0;
pub const OP_ANNOTATION_PIN: f32 = 11.0;
pub const OP_ANNOTATION_REGION: f32 = 12.0;
pub const OP_ANNOTATION_ARROW: f32 = 13.0;
pub const OP_PIXEL_GRID: f32 = 14.0;
pub const OP_ISLAND: f32 = 15.0;
pub const OP_HOME_INDICATOR: f32 = 16.0;
pub const OP_LINE: f32 = 17.0;
pub const OP_RECT_FX: f32 = 18.0;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationAnchorPoint {
    pub u: f32,
    pub v: f32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationOverlay {
    pub id: String,
    pub number: u32,
    pub page_id: String,
    pub node_ids: Vec<String>,
    pub kind: String, // "pin" | "region" | "arrow" | "chat"
    pub status: String,
    #[serde(default)]
    pub from: Option<AnnotationAnchorPoint>,
    #[serde(default)]
    pub to: Option<AnnotationAnchorPoint>,
    #[serde(default)]
    pub selected: bool,
    #[serde(default)]
    pub busy: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProposalOverlay {
    pub page_id: String,
    pub page: PageScene,
    /// "before" | "after" | "curtain" | "ghost"
    pub mode: String,
    /// 0.0..1.0 split ratio for curtain wipe
    pub split: f32,
}

#[derive(Debug, Clone, Copy, Default, Serialize)]
#[repr(C)]
pub struct FrameStats {
    pub total_nodes: u32,
    pub visible_nodes: u32,
    pub culled_nodes: u32,
    pub draw_ops: u32,
    pub visible_boards: u32,
}

pub struct FrameBuildInput<'a> {
    pub scene: Option<&'a Scene>,
    pub artboards: &'a [ArtboardRect],
    pub spatial: &'a [PageSpatialIndex],
    pub camera: &'a Camera,
    pub viewport_w: f32,
    pub viewport_h: f32,
    pub dpr: f32,
    pub selected_page_idx: Option<usize>,
    pub selected_node_ids: &'a [String],
    pub hover_page_idx: Option<usize>,
    pub hover_node_idx: Option<usize>,
    pub alt_mode: bool,
    pub show_noodles: bool,
    pub show_pixel_grid: bool,
    pub shells_only: bool,
    pub live_page_idx: Option<usize>,
    pub spread_panel_id: Option<&'a str>,
    pub annotations: &'a [AnnotationOverlay],
    pub proposal: Option<&'a ProposalOverlay>,
    pub snap_guides: &'a [SnapGuide],
    pub distances: &'a [DistanceSegment],
}

fn intern_string(strings: &mut Vec<String>, lookup: &mut HashMap<String, u32>, s: &str) -> f32 {
    if let Some(&idx) = lookup.get(s) {
        return idx as f32;
    }
    let idx = strings.len() as u32;
    strings.push(s.to_string());
    lookup.insert(s.to_string(), idx);
    idx as f32
}

fn push_rgba(out: &mut Vec<f32>, c: Rgba) {
    out.push(c.r);
    out.push(c.g);
    out.push(c.b);
    out.push(c.a);
}

fn parse_border_side(v: &serde_json::Value) -> Option<(f32, Rgba)> {
    if let Some(s) = v.as_str() {
        let parts: Vec<&str> = s.split_whitespace().collect();
        let mut width = 1.0f32;
        let mut color = None;
        for p in parts {
            if let Some(num) = p.strip_suffix("px").and_then(|x| x.parse::<f32>().ok()) {
                width = num;
            } else if let Ok(num) = p.parse::<f32>() {
                width = num;
            } else if p.eq_ignore_ascii_case("solid") || p.eq_ignore_ascii_case("dashed") {
                continue;
            } else if let Some(c) = parse_color(p) {
                color = Some(c);
            }
        }
        let c = color?;
        if width > 0.0 && !c.is_transparent() {
            return Some((width, c));
        }
        return None;
    }
    if let Some(obj) = v.as_object() {
        let width = obj
            .get("width")
            .or_else(|| obj.get("strokeWidth"))
            .and_then(|x| x.as_f64())
            .unwrap_or(1.0) as f32;
        let color = obj
            .get("color")
            .and_then(|x| x.as_str())
            .and_then(parse_color)?;
        if width > 0.0 && !color.is_transparent() {
            return Some((width, color));
        }
    }
    None
}

fn parse_shadow(v: &serde_json::Value) -> Option<(f32, f32, f32, Rgba)> {
    if let Some(obj) = v.as_object() {
        let dx = obj.get("x").or_else(|| obj.get("offsetX")).and_then(|x| x.as_f64()).unwrap_or(0.0) as f32;
        let dy = obj.get("y").or_else(|| obj.get("offsetY")).and_then(|x| x.as_f64()).unwrap_or(4.0) as f32;
        let blur = obj.get("blur").or_else(|| obj.get("radius")).and_then(|x| x.as_f64()).unwrap_or(12.0) as f32;
        let color = obj.get("color").and_then(|x| x.as_str()).and_then(parse_color)?;
        if !color.is_transparent() {
            return Some((dx, dy, blur.max(0.0), color));
        }
        return None;
    }
    if let Some(s) = v.as_str() {
        let s = s.trim();
        if s.is_empty() || s.eq_ignore_ascii_case("none") {
            return None;
        }
        // Extract rgba(...)/rgb(...)/#hex token and leading numeric px tokens
        let color_str = if let Some(start) = s.find("rgba(").or_else(|| s.find("rgb(")) {
            let end = s[start..].find(')').map(|i| start + i + 1)?;
            &s[start..end]
        } else {
            s.split_whitespace().find(|t| t.starts_with('#'))?
        };
        let color = parse_color(color_str)?;
        if color.is_transparent() {
            return None;
        }
        let nums: Vec<f32> = s
            .replace(color_str, " ")
            .split_whitespace()
            .filter_map(|t| t.strip_suffix("px").unwrap_or(t).parse::<f32>().ok())
            .collect();
        let dx = nums.first().copied().unwrap_or(0.0);
        let dy = nums.get(1).copied().unwrap_or(4.0);
        let blur = nums.get(2).copied().unwrap_or(12.0).max(0.0);
        return Some((dx, dy, blur, color));
    }
    None
}

fn parse_gradient(v: &serde_json::Value) -> Option<(f32, Rgba, Rgba)> {
    let obj = v.as_object()?;
    let angle = obj
        .get("angle")
        .or_else(|| obj.get("deg"))
        .and_then(|x| x.as_f64())
        .unwrap_or(180.0) as f32;
    if let (Some(f), Some(t)) = (
        obj.get("from").or_else(|| obj.get("start")).and_then(|x| x.as_str()).and_then(parse_color),
        obj.get("to").or_else(|| obj.get("end")).and_then(|x| x.as_str()).and_then(parse_color),
    ) {
        return Some((angle, f, t));
    }
    if let Some(stops) = obj.get("stops").and_then(|x| x.as_array()) {
        if stops.len() >= 2 {
            let c1 = stops[0].get("color").and_then(|x| x.as_str()).or_else(|| stops[0].as_str()).and_then(parse_color)?;
            let c2 = stops.last()?.get("color").and_then(|x| x.as_str()).or_else(|| stops.last()?.as_str()).and_then(parse_color)?;
            return Some((angle, c1, c2));
        }
    }
    None
}

fn emit_line(out: &mut Vec<f32>, x1: f32, y1: f32, x2: f32, y2: f32, width: f32, opacity: f32, color: Rgba) {
    // OP_LINE: [op, x1, y1, x2, y2, width, opacity, r, g, b, a]
    out.push(OP_LINE);
    out.extend_from_slice(&[x1, y1, x2, y2, width, opacity]);
    push_rgba(out, color);
}

#[allow(clippy::too_many_arguments)]
fn emit_node(
    out: &mut Vec<f32>,
    strings: &mut Vec<String>,
    lookup: &mut HashMap<String, u32>,
    n: &SceneNode,
    ox: f32,
    oy: f32,
    stats: &mut FrameStats,
) {
    if !n.visible {
        return;
    }
    let x = ox + n.x;
    let y = oy + n.y;
    let w = n.w;
    let h = n.h;
    let radius = n.radius.unwrap_or(0.0);
    let opacity = n.opacity.clamp(0.0, 1.0);
    let fill = n.fill.as_deref().and_then(parse_color).unwrap_or(Rgba::TRANSPARENT);
    let stroke = n.stroke.as_deref().and_then(parse_color).unwrap_or(Rgba::TRANSPARENT);
    let stroke_w = n.stroke_width.unwrap_or(0.0);
    let rotation = n.rotation.unwrap_or(0.0);

    // Optional shadow / gradient FX emitted strictly for nodes that declare them
    let shadow_fx = n
        .shadow
        .as_ref()
        .and_then(parse_shadow)
        .or_else(|| n.css.as_ref().and_then(|c| c.get("boxShadow")).and_then(parse_shadow));
    let grad_fx = n.gradient.as_ref().and_then(parse_gradient);
    let has_fx = shadow_fx.is_some() || grad_fx.is_some();

    let emit_fx_if_needed = |out: &mut Vec<f32>, stats: &mut FrameStats| {
        if has_fx && !matches!(n.node_type.as_str(), "image" | "path") {
            let (has_s, sdx, sdy, sblur, sc) = match shadow_fx {
                Some((dx, dy, blur, c)) => (1.0, dx, dy, blur, c),
                None => (0.0, 0.0, 0.0, 0.0, Rgba::TRANSPARENT),
            };
            let (has_g, ga, gc1, gc2) = match grad_fx {
                Some((a, c1, c2)) => (1.0, a, c1, c2),
                None => (0.0, 0.0, Rgba::TRANSPARENT, Rgba::TRANSPARENT),
            };
            // OP_RECT_FX (25 floats):
            // [op, x, y, w, h, radius, opacity, has_s, sdx, sdy, sblur, sc(4), has_g, ga, gc1(4), gc2(4)]
            out.push(OP_RECT_FX);
            out.extend_from_slice(&[x, y, w, h, radius, opacity, has_s, sdx, sdy, sblur]);
            push_rgba(out, sc);
            out.push(has_g);
            out.push(ga);
            push_rgba(out, gc1);
            push_rgba(out, gc2);
            stats.draw_ops += 1;
        }
    };

    match n.node_type.as_str() {
        "image" => {
            // OP_IMAGE: [op, x, y, w, h, radius, opacity, src_idx, missing_flag, name_idx]
            let src_idx = intern_string(strings, lookup, n.src.as_deref().unwrap_or(""));
            let name_idx = intern_string(strings, lookup, n.name.as_deref().unwrap_or(&n.id));
            out.extend_from_slice(&[
                OP_IMAGE,
                x,
                y,
                w,
                h,
                radius,
                opacity,
                src_idx,
                if n.asset_missing.unwrap_or(false) { 1.0 } else { 0.0 },
                name_idx,
            ]);
            stats.draw_ops += 1;
        }
        "path" => {
            // OP_PATH: [op, x, y, w, h, vb_x, vb_y, vb_w, vb_h, opacity, fill(4), stroke(4), stroke_w, d_idx]
            let vb = n.view_box.as_ref();
            let d_idx = intern_string(strings, lookup, n.svg_d.as_deref().unwrap_or(""));
            out.push(OP_PATH);
            out.extend_from_slice(&[
                x,
                y,
                w,
                h,
                vb.map(|v| v.x).unwrap_or(0.0),
                vb.map(|v| v.y).unwrap_or(0.0),
                vb.map(|v| v.w).unwrap_or(w.max(1.0)),
                vb.map(|v| v.h).unwrap_or(h.max(1.0)),
                opacity,
            ]);
            push_rgba(out, fill);
            push_rgba(out, stroke);
            out.push(stroke_w);
            out.push(d_idx);
            stats.draw_ops += 1;
        }
        "label" | "paragraph" | "button" | "badge" | "input" | "checkbox" | "radio" | "combobox" => {
            emit_fx_if_needed(out, stats);
            // Emit box background if visible (or if no gradient already filled it)
            if (!fill.is_transparent() && grad_fx.is_none()) || (!stroke.is_transparent() && stroke_w > 0.0) {
                emit_rect(out, x, y, w, h, radius, opacity, if grad_fx.is_some() { Rgba::TRANSPARENT } else { fill }, stroke, stroke_w, rotation);
                stats.draw_ops += 1;
            }
            // Control affordances for checkbox / radio / combobox
            if n.node_type == "checkbox" {
                let sz = (h.min(18.0)).max(12.0);
                let cy = y + (h - sz) * 0.5;
                let checked = n.checked.unwrap_or(false);
                let box_fill = if checked { parse_color("#0D99FF").unwrap() } else { Rgba::WHITE };
                let box_stroke = if checked { parse_color("#0D99FF").unwrap() } else { parse_color("#9CA3AF").unwrap() };
                emit_rect(out, x, cy, sz, sz, 3.0, opacity, box_fill, box_stroke, 1.5, 0.0);
                stats.draw_ops += 1;
                if checked {
                    emit_line(out, x + sz * 0.24, cy + sz * 0.52, x + sz * 0.44, cy + sz * 0.72, 1.8, opacity, Rgba::WHITE);
                    emit_line(out, x + sz * 0.44, cy + sz * 0.72, x + sz * 0.78, cy + sz * 0.30, 1.8, opacity, Rgba::WHITE);
                    stats.draw_ops += 2;
                }
            } else if n.node_type == "radio" {
                let sz = (h.min(18.0)).max(12.0);
                let cy = y + (h - sz) * 0.5;
                let checked = n.checked.unwrap_or(false);
                let ring = if checked { parse_color("#0D99FF").unwrap() } else { parse_color("#9CA3AF").unwrap() };
                emit_rect(out, x, cy, sz, sz, sz * 0.5, opacity, Rgba::WHITE, ring, 1.5, 0.0);
                stats.draw_ops += 1;
                if checked {
                    let inner = sz * 0.48;
                    emit_rect(out, x + (sz - inner) * 0.5, cy + (sz - inner) * 0.5, inner, inner, inner * 0.5, opacity, ring, Rgba::TRANSPARENT, 0.0, 0.0);
                    stats.draw_ops += 1;
                }
            } else if n.node_type == "combobox" {
                let cx = x + w - 14.0;
                let cy = y + h * 0.5;
                let chev = parse_color("#6B7280").unwrap();
                emit_line(out, cx - 4.0, cy - 2.0, cx, cy + 2.5, 1.5, opacity, chev);
                emit_line(out, cx, cy + 2.5, cx + 4.0, cy - 2.0, 1.5, opacity, chev);
                stats.draw_ops += 2;
            }

            let merged_spans: Option<String> = n.spans.as_ref().and_then(|sp| {
                if sp.is_empty() { None } else { Some(sp.iter().map(|s| s.text.as_str()).collect::<String>()) }
            });
            let text = merged_spans.as_deref().filter(|s| !s.is_empty()).unwrap_or_else(|| n.display_text());
            if !text.is_empty() {
                let text_idx = intern_string(strings, lookup, text);
                let font_idx = intern_string(
                    strings,
                    lookup,
                    n.font_family.as_deref().unwrap_or("PingFang SC"),
                );
                let color = n
                    .color
                    .as_deref()
                    .and_then(parse_color)
                    .unwrap_or_else(|| Rgba::new(0.12, 0.16, 0.14, 1.0));
                let font_size = n.font_size.unwrap_or(14.0);
                let font_weight = n.effective_font_weight() as f32;
                let line_height = n.line_height.unwrap_or((font_size * 1.4).round());
                let letter_spacing = n.letter_spacing.unwrap_or(0.0);
                let align_code = match n.text_align.as_deref() {
                    Some("center") => 1.0,
                    Some("right") => 2.0,
                    _ => {
                        if n.node_type == "button" || n.node_type == "badge" {
                            1.0
                        } else {
                            0.0
                        }
                    }
                };
                let valign_code = if n.node_type == "combobox" || (n.node_type == "input" && !n.multiline.unwrap_or(false)) {
                    1.0
                } else {
                    match n.text_vertical_align.as_deref() {
                        Some("middle") | Some("center") => 1.0,
                        Some("bottom") => 2.0,
                        Some("top") => 0.0,
                        _ => {
                            if matches!(n.node_type.as_str(), "button" | "badge" | "input" | "checkbox" | "radio" | "combobox") {
                                1.0
                            } else {
                                0.0
                            }
                        }
                    }
                };
                let wrap_flag = if n.wrap.unwrap_or(n.node_type == "paragraph") {
                    1.0
                } else {
                    0.0
                };
                let mut style_flags = 0u32;
                if n.italic.unwrap_or(false) { style_flags |= 1; }
                if n.underline.unwrap_or(false) { style_flags |= 2; }
                if n.strikethrough.unwrap_or(false) { style_flags |= 4; }
                if n.clip.unwrap_or(false)
                    || n.overflow.as_deref() == Some("hidden")
                    || n.truncated.unwrap_or(false)
                    || matches!(n.node_type.as_str(), "button" | "badge" | "input" | "combobox")
                {
                    style_flags |= 8;
                }
                let pad_x = n.pad_x.or(n.text_padding_x).unwrap_or(match n.node_type.as_str() {
                    "input" | "combobox" => 10.0,
                    "checkbox" | "radio" => (h.min(18.0)).max(12.0) + 8.0,
                    _ => 0.0,
                });
                let pad_y = n.pad_y.or(n.text_padding_y).unwrap_or(0.0);

                // OP_TEXT (22 floats):
                // [op, x, y, w, h, opacity, color(4), font_size, font_weight, line_height, letter_spacing,
                //  align, valign, wrap, font_idx, text_idx, style_flags, pad_x, pad_y]
                out.push(OP_TEXT);
                out.extend_from_slice(&[x, y, w, h, opacity]);
                push_rgba(out, color);
                out.extend_from_slice(&[
                    font_size,
                    font_weight,
                    line_height,
                    letter_spacing,
                    align_code,
                    valign_code,
                    wrap_flag,
                    font_idx,
                    text_idx,
                    style_flags as f32,
                    pad_x,
                    pad_y,
                ]);
                stats.draw_ops += 1;
            }
        }
        _ => {
            emit_fx_if_needed(out, stats);
            if (!fill.is_transparent() && grad_fx.is_none()) || (!stroke.is_transparent() && stroke_w > 0.0) {
                emit_rect(out, x, y, w, h, radius, opacity, if grad_fx.is_some() { Rgba::TRANSPARENT } else { fill }, stroke, stroke_w, rotation);
                stats.draw_ops += 1;
            }
        }
    }

    // Per-side borders (top / right / bottom / left) from individual fields or borderSides map
    let mut emit_side = |side: &str, v: &serde_json::Value| {
        if let Some((bw, bc)) = parse_border_side(v) {
            let half = bw * 0.5;
            match side {
                "top" => emit_line(out, x, y + half, x + w, y + half, bw, opacity, bc),
                "bottom" => emit_line(out, x, y + h - half, x + w, y + h - half, bw, opacity, bc),
                "left" => emit_line(out, x + half, y, x + half, y + h, bw, opacity, bc),
                "right" => emit_line(out, x + w - half, y, x + w - half, y + h, bw, opacity, bc),
                _ => return,
            }
            stats.draw_ops += 1;
        }
    };
    if let Some(v) = &n.border_top { emit_side("top", v); }
    if let Some(v) = &n.border_right { emit_side("right", v); }
    if let Some(v) = &n.border_bottom { emit_side("bottom", v); }
    if let Some(v) = &n.border_left { emit_side("left", v); }
    if let Some(serde_json::Value::Object(map)) = &n.border_sides {
        for (k, v) in map {
            match k.to_ascii_lowercase().as_str() {
                "top" if n.border_top.is_none() => emit_side("top", v),
                "right" if n.border_right.is_none() => emit_side("right", v),
                "bottom" if n.border_bottom.is_none() => emit_side("bottom", v),
                "left" if n.border_left.is_none() => emit_side("left", v),
                _ => {}
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn emit_rect(
    out: &mut Vec<f32>,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    radius: f32,
    opacity: f32,
    fill: Rgba,
    stroke: Rgba,
    stroke_w: f32,
    rotation: f32,
) {
    // OP_RECT: [op, x, y, w, h, radius, opacity, fill(4), stroke(4), stroke_w, rotation]
    out.push(OP_RECT);
    out.extend_from_slice(&[x, y, w, h, radius, opacity]);
    push_rgba(out, fill);
    push_rgba(out, stroke);
    out.push(stroke_w);
    out.push(rotation);
}

pub fn build_board_ops(
    page: &PageScene,
    out: &mut Vec<f32>,
    strings: &mut Vec<String>,
    lookup: &mut HashMap<String, u32>,
) -> u32 {
    let mut stats = FrameStats::default();
    let b = &page.board;
    let ox = b.shell_pad;
    let oy = b.shell_pad;
    for n in &page.nodes {
        if !n.visible
            || n.node_type == "phone-shell"
            || n.repeater_template_owner.is_some()
            || n.row_instance_scope.is_some()
        {
            continue;
        }
        emit_node(out, strings, lookup, n, ox, oy, &mut stats);
    }
    if let Some(island) = &b.island {
        if b.dark_island {
            out.extend_from_slice(&[
                OP_ISLAND,
                ox + (b.screen_w - island.w) * 0.5,
                oy + island.y,
                island.w,
                island.h,
                island.r.unwrap_or(island.h * 0.5),
            ]);
            stats.draw_ops += 1;
        }
    }
    if b.show_home_indicator {
        out.extend_from_slice(&[
            OP_HOME_INDICATOR,
            ox + (b.screen_w - 134.0) * 0.5,
            oy + b.screen_h - 14.0,
            134.0,
            5.0,
        ]);
        stats.draw_ops += 1;
    }
    stats.draw_ops
}

pub fn build_frame(
    input: &FrameBuildInput<'_>,
    out: &mut Vec<f32>,
    strings: &mut Vec<String>,
    lookup: &mut HashMap<String, u32>,
) -> FrameStats {
    let links = input.scene.filter(|_| input.show_noodles)
        .map(|s| crate::flow_layout::prototype_links(&s.pages)).unwrap_or_default();
    build_indexed_frame(input, &links, out, strings, lookup)
}

pub(crate) fn build_indexed_frame(
    input: &FrameBuildInput<'_>,
    links: &[crate::PrototypeLink],
    out: &mut Vec<f32>,
    strings: &mut Vec<String>,
    lookup: &mut HashMap<String, u32>,
) -> FrameStats {
    let mut stats = FrameStats::default();
    let Some(scene) = input.scene else {
        return stats;
    };

    let (vx1, vy1) = input.camera.screen_to_world(-120.0, -120.0);
    let (vx2, vy2) = input
        .camera
        .screen_to_world(input.viewport_w + 120.0, input.viewport_h + 120.0);
    let zoom = input.camera.zoom;

    let selected_set: HashSet<&str> = input.selected_node_ids.iter().map(String::as_str).collect();
    let mut page_idx_by_id: HashMap<&str, usize> = HashMap::new();
    for (i, p) in scene.pages.iter().enumerate() {
        page_idx_by_id.insert(p.id.as_str(), i);
    }

    // 1. Pixel grid above 800% zoom (Figma feature)
    if input.show_pixel_grid && zoom >= 8.0 {
        out.extend_from_slice(&[OP_PIXEL_GRID, vx1.floor(), vy1.floor(), vx2.ceil(), vy2.ceil()]);
        stats.draw_ops += 1;
    }

    // 2. Artboards + R-Tree frustum-culled nodes
    for ab in input.artboards {
        let page = &scene.pages[ab.page_idx];
        stats.total_nodes += page.nodes.len() as u32;

        if ab.x + ab.w < vx1 || ab.x > vx2 || ab.y + ab.h < vy1 || ab.y > vy2 {
            stats.culled_nodes += page.nodes.len() as u32;
            continue;
        }
        stats.visible_boards += 1;

        let b = &page.board;
        let active = input.selected_page_idx == Some(ab.page_idx);
        let name_idx = intern_string(strings, lookup, &page.name);
        // OP_ARTBOARD_SHELL: [op, page_idx, x, y, total_w, total_h, shell_pad, screen_w, screen_h, outer_r, screen_r, active_flag, name_idx]
        out.extend_from_slice(&[
            OP_ARTBOARD_SHELL,
            ab.page_idx as f32,
            ab.x,
            ab.y,
            b.total_w,
            b.total_h,
            b.shell_pad,
            b.screen_w,
            b.screen_h,
            b.outer_radius,
            b.screen_radius,
            if active { 1.0 } else { 0.0 },
            name_idx,
        ]);
        stats.draw_ops += 1;

        let ox = ab.x + b.shell_pad;
        let oy = ab.y + b.shell_pad;

        // Fast cached-tile mode: skip internal nodes & overlays for cached boards.
        if input.shells_only && input.live_page_idx != Some(ab.page_idx) {
            stats.visible_nodes += page.nodes.len() as u32;
            continue;
        }

        // Skip internal nodes when zoomed out extremely far (< 4%) — artboard shell acts as fast LOD
        if zoom >= 0.04 {
            let visible_indices = input.spatial[ab.page_idx].query_rect(
                vx1 - ox,
                vy1 - oy,
                vx2 - ox,
                vy2 - oy,
            );
            stats.visible_nodes += visible_indices.len() as u32;
            stats.culled_nodes += page.nodes.len().saturating_sub(visible_indices.len()) as u32;

            for ni in visible_indices {
                let n = &page.nodes[ni];
                emit_node(out, strings, lookup, n, ox, oy, &mut stats);
            }
        } else {
            stats.culled_nodes += page.nodes.len() as u32;
        }

        // Dynamic Island + Home Indicator overlays for phone frames
        if let Some(island) = &b.island {
            if b.dark_island {
                out.extend_from_slice(&[
                    OP_ISLAND,
                    ox + (b.screen_w - island.w) * 0.5,
                    oy + island.y,
                    island.w,
                    island.h,
                    island.r.unwrap_or(island.h * 0.5),
                ]);
                stats.draw_ops += 1;
            }
        }
        if b.show_home_indicator {
            out.extend_from_slice(&[
                OP_HOME_INDICATOR,
                ox + (b.screen_w - 134.0) * 0.5,
                oy + b.screen_h - 14.0,
                134.0,
                5.0,
            ]);
            stats.draw_ops += 1;
        }
    }

    // 3. Overview draws only unambiguous corridors. The trace view indexes every action.
    if input.show_noodles {
        // Build ancestor/descendant family set for selected nodes on selected_page_idx
        let mut family_selected: HashSet<&str> = HashSet::new();
        if let Some(sel_pidx) = input.selected_page_idx.filter(|_| !selected_set.is_empty()) {
            if let Some(sel_page) = scene.pages.get(sel_pidx) {
                let mut parent_by_id: HashMap<&str, &str> = HashMap::new();
                let mut children_by_id: HashMap<&str, Vec<&str>> = HashMap::new();
                for node in &sel_page.nodes {
                    if let Some(pid) = node.parent_id.as_deref() {
                        parent_by_id.insert(node.id.as_str(), pid);
                        children_by_id
                            .entry(pid)
                            .or_default()
                            .push(node.id.as_str());
                    }
                }
                for &sid in &selected_set {
                    family_selected.insert(sid);
                    // Walk ancestors up
                    let mut cur = sid;
                    while let Some(&pid) = parent_by_id.get(cur) {
                        if !family_selected.insert(pid) {
                            break;
                        }
                        cur = pid;
                    }
                    // Walk descendants down
                    let mut stack = vec![sid];
                    while let Some(cid) = stack.pop() {
                        if let Some(kids) = children_by_id.get(cid) {
                            for &kid in kids {
                                if family_selected.insert(kid) {
                                    stack.push(kid);
                                }
                            }
                        }
                    }
                }
            }
        }

        let mut candidates = Vec::new();
        let mut seen = HashSet::new();
        for link in links {
            let (u, v) = (link.from, link.to);
            let n = &scene.pages[u].nodes[link.node];
            let outgoing = input.selected_page_idx == Some(u)
                && (selected_set.is_empty() || family_selected.contains(n.id.as_str()));
            let incoming = input.selected_page_idx == Some(v);
            if !outgoing && !incoming && (link.kind != "flow" || !selected_set.is_empty()) {
                continue;
            }
            if !outgoing && !seen.insert((u, v)) { continue; }
            let flag = if outgoing { 1 } else if incoming { 2 } else { 0 };
            let a = &input.artboards[u];
            let b = &input.artboards[v];
            let distance = (a.x - b.x).abs() + (a.y - b.y).abs();
            candidates.push((flag, distance, link));
        }
        candidates.sort_by_key(|&(flag, distance, l)| (flag == 0, l.kind != "flow", distance as i32));
        let mut occupied: Vec<[f32; 4]> = Vec::new();
        // A straight segment between facing board edges stays inside the open
        // gutter. Reserve a padded screen-space envelope before accepting it.
        let pad = (4.0 / zoom).max(2.0);
        let mut ports = HashMap::<(usize, usize), usize>::new();
        for (flag, _, link) in candidates {
            let (u, v) = (link.from, link.to);
            let a = &input.artboards[u];
            let b = &input.artboards[v];
            let slot = ports.entry((u.min(v), u.max(v))).or_default();
            let fractions = [0.5, 0.32, 0.68, 0.16, 0.84];
            let Some(&frac) = fractions.get(*slot) else { continue };
            let left = a.x.max(b.x);
            let right = (a.x + a.w).min(b.x + b.w);
            let top = a.y.max(b.y);
            let bottom = (a.y + a.h).min(b.y + b.h);
            let (sx, sy, tx, ty) = if right < left && bottom - top > pad * 2.0 {
                let y = top + (bottom - top) * frac;
                if a.x < b.x { (right, y, left, y) } else { (left, y, right, y) }
            } else if bottom < top && right - left > pad * 2.0 {
                let x = left + (right - left) * frac;
                if a.y < b.y { (x, bottom, x, top) } else { (x, top, x, bottom) }
            } else {
                continue;
            };
            *slot += 1;
            let (x1, x2, y1, y2) = (sx.min(tx)-pad, sx.max(tx)+pad, sy.min(ty)-pad, sy.max(ty)+pad);
            if x2-x1 + y2-y1 < 6.0*pad || x2 < vx1 || x1 > vx2 || y2 < vy1 || y1 > vy2 { continue; }
            if input.artboards.iter().any(|r| {
                r.page_idx != u && r.page_idx != v &&
                    r.x < x2 && r.x+r.w > x1 && r.y < y2 && r.y+r.h > y1
            }) || occupied.iter().any(|&[l,t,r,b]| l < x2 && r > x1 && t < y2 && b > y1) {
                continue;
            }
            occupied.push([x1,y1,x2,y2]);
            let label = match link.event.as_str() {
                "click" => "点击", "drag" => "拖拽", "swipe" => "滑动",
                "change" | "input" => "输入", other => other,
            };
            out.extend_from_slice(&[
                OP_PROTOTYPE_NOODLE, sx, sy,
                sx + (tx-sx)*0.35, sy + (ty-sy)*0.35,
                tx + (sx-tx)*0.35, ty + (sy-ty)*0.35,
                tx, ty, flag as f32, intern_string(strings, lookup, label),
            ]);
            stats.draw_ops += 1;
        }
    }

    // 4. Hover highlight box (non-selected)
    if let (Some(hp), Some(hn)) = (input.hover_page_idx, input.hover_node_idx) {
        if let (Some(ab), Some(page)) = (input.artboards.get(hp), scene.pages.get(hp)) {
            if let Some(n) = page.nodes.get(hn) {
                if !selected_set.contains(n.id.as_str()) {
                    let ox = ab.x + page.board.shell_pad;
                    let oy = ab.y + page.board.shell_pad;
                    let label_idx = intern_string(strings, lookup, "");
                    // kind=0 hover
                    out.extend_from_slice(&[
                        OP_SELECTION_BOX,
                        ox + n.x,
                        oy + n.y,
                        n.w,
                        n.h,
                        0.0,
                        label_idx,
                    ]);
                    stats.draw_ops += 1;
                }
            }
        }
    }

    // 5. Selection boxes + resize/radius handles + Smart Selection pink dots
    if let Some(sp) = input.selected_page_idx {
        if let (Some(ab), Some(page)) = (input.artboards.get(sp), scene.pages.get(sp)) {
            let ox = ab.x + page.board.shell_pad;
            let oy = ab.y + page.board.shell_pad;
            for id in input.selected_node_ids {
                if let Some(ni) = input.spatial[sp].node_idx_of(id) {
                    let n = &page.nodes[ni];
                    let dim_label = format!("{} × {}", n.w.round() as i32, n.h.round() as i32);
                    let label_idx = intern_string(strings, lookup, &dim_label);
                    let x = ox + n.x;
                    let y = oy + n.y;
                    // kind=1 selected
                    out.extend_from_slice(&[OP_SELECTION_BOX, x, y, n.w, n.h, 1.0, label_idx]);
                    stats.draw_ops += 1;

                    // 8 resize handles (kind 0..7) only for single selection
                    if input.selected_node_ids.len() == 1 && !n.locked {
                        let pts = [
                            (x, y),
                            (x + n.w * 0.5, y),
                            (x + n.w, y),
                            (x + n.w, y + n.h * 0.5),
                            (x + n.w, y + n.h),
                            (x + n.w * 0.5, y + n.h),
                            (x, y + n.h),
                            (x, y + n.h * 0.5),
                        ];
                        for (kind, (hx, hy)) in pts.iter().enumerate() {
                            out.extend_from_slice(&[OP_HANDLE, *hx, *hy, kind as f32, 0.0]);
                            stats.draw_ops += 1;
                        }
                        // Corner radius handle inside top-left if wide enough
                        if n.w >= 48.0 && n.h >= 48.0 {
                            let r = n.radius.unwrap_or(0.0).min(n.w.min(n.h) * 0.5);
                            let inset = (r + 12.0).min(n.w.min(n.h) * 0.45);
                            out.extend_from_slice(&[OP_HANDLE, x + inset, y + inset, 8.0, r]);
                            stats.draw_ops += 1;
                        }
                    }
                }
            }

            // Smart Selection handles (pink gap drag / reorder dots)
            if let Some(smart) = input.spatial[sp].compute_smart_selection(page, input.selected_node_ids) {
                for h in &smart.reorder_dots {
                    out.extend_from_slice(&[OP_HANDLE, ox + h.x, oy + h.y, 9.0, smart.gap]);
                    stats.draw_ops += 1;
                }
            }

            // Snap alignment guides
            for g in input.snap_guides {
                let is_v = g.axis == "v";
                let (x1, y1, x2, y2) = if is_v {
                    (ox + g.pos, oy + g.start, ox + g.pos, oy + g.end)
                } else {
                    (ox + g.start, oy + g.pos, ox + g.end, oy + g.pos)
                };
                out.extend_from_slice(&[
                    OP_SNAP_GUIDE,
                    x1,
                    y1,
                    x2,
                    y2,
                    g.gap_value.unwrap_or(-1.0),
                ]);
                stats.draw_ops += 1;
            }

            // Alt 4-way distance redlines
            if input.alt_mode {
                for seg in input.distances {
                    out.extend_from_slice(&[
                        OP_REDLINE_DISTANCE,
                        ox + seg.x1,
                        oy + seg.y1,
                        ox + seg.x2,
                        oy + seg.y2,
                        seg.distance,
                    ]);
                    stats.draw_ops += 1;
                }
            }
        }
    }

    // 6. Annotation pins, regions, arrows
    for ann in input.annotations {
        if ann.kind == "chat" {
            continue;
        }
        let Some(&pidx) = page_idx_by_id.get(ann.page_id.as_str()) else {
            continue;
        };
        let (Some(ab), Some(page)) = (input.artboards.get(pidx), scene.pages.get(pidx)) else {
            continue;
        };
        let ox = ab.x + page.board.shell_pad;
        let oy = ab.y + page.board.shell_pad;
        let mut min_x = f32::INFINITY;
        let mut min_y = f32::INFINITY;
        let mut max_x = f32::NEG_INFINITY;
        let mut max_y = f32::NEG_INFINITY;
        for id in &ann.node_ids {
            if let Some(ni) = input.spatial[pidx].node_idx_of(id) {
                let n = &page.nodes[ni];
                min_x = min_x.min(ox + n.x);
                min_y = min_y.min(oy + n.y);
                max_x = max_x.max(ox + n.x + n.w);
                max_y = max_y.max(oy + n.y + n.h);
            }
        }
        if !min_x.is_finite() {
            continue;
        }
        let rw = (max_x - min_x).max(1.0);
        let rh = (max_y - min_y).max(1.0);
        let flags = (if ann.selected { 1.0 } else { 0.0 }) + (if ann.busy { 2.0 } else { 0.0 });
        if ann.selected || ann.kind == "region" || ann.busy {
            out.extend_from_slice(&[OP_ANNOTATION_REGION, min_x, min_y, rw, rh, flags]);
            stats.draw_ops += 1;
        }
        let u = ann.from.as_ref().map(|p| p.u).unwrap_or(1.0);
        let v = ann.from.as_ref().map(|p| p.v).unwrap_or(0.0);
        let px = min_x + rw * u;
        let py = if ann.kind == "pin" { min_y } else { min_y + rh * v };
        if ann.kind == "arrow" {
            if let Some(to) = &ann.to {
                let tx = min_x + rw * to.u;
                let ty = min_y + rh * to.v;
                out.extend_from_slice(&[OP_ANNOTATION_ARROW, px, py, tx, ty, flags]);
                stats.draw_ops += 1;
            }
        }
        let id_idx = intern_string(strings, lookup, &ann.id);
        out.extend_from_slice(&[OP_ANNOTATION_PIN, px, py, ann.number as f32, flags, id_idx]);
        stats.draw_ops += 1;
    }

    stats
}
