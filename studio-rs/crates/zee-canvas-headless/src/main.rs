use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use cosmic_text::{Attrs, Buffer, Family, FontSystem, Metrics, Shaping, SwashCache, Weight, Wrap};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime};
use tiny_skia::{
    Color, FillRule, LineCap, LineJoin, Mask, Paint, Path as SkiaPath, PathBuilder, Pixmap,
    PixmapPaint, Rect, Stroke, Transform,
};
use zee_canvas_core::{audit_page, parse_color, AuditReport, PageScene, Rgba, Scene, SceneNode};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HighlightPoint {
    x: f32,
    y: f32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HighlightRect {
    x: f32,
    y: f32,
    w: f32,
    h: f32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HighlightSpec {
    selection: Option<HighlightRect>,
    #[serde(default)]
    arrow: Vec<HighlightPoint>,
    label: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegionSpec {
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    highlight: Option<HighlightSpec>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenderRequest {
    id: Option<String>,
    #[serde(default)]
    op: Option<String>,
    scene: Option<Scene>,
    page: Option<PageScene>,
    #[serde(default)]
    project_dir: Option<String>,
    #[serde(default)]
    page_id: Option<String>,
    #[serde(default = "default_dpr")]
    dpr: f32,
    #[serde(default)]
    region: Option<RegionSpec>,
    #[serde(default)]
    out_path: Option<String>,
    #[serde(default)]
    focus_node_ids: Option<Vec<String>>,
    #[serde(default = "default_true")]
    include_base64: bool,
}

fn default_dpr() -> f32 {
    2.0
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RenderResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    width: u32,
    height: u32,
    render_ms: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    out_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    audit: Option<AuditReport>,
}

struct CachedImage {
    mtime: Option<SystemTime>,
    pixmap: Pixmap,
}

struct Renderer {
    font_system: FontSystem,
    swash_cache: SwashCache,
    images: HashMap<PathBuf, CachedImage>,
    loaded_font_dirs: Vec<PathBuf>,
}

impl Renderer {
    fn new() -> Self {
        let mut font_system = FontSystem::new();
        // Load macOS Supplemental & MobileAsset CJK fonts once at startup for accurate Chinese shaping.
        for dir in [
            "/System/Library/Fonts",
            "/System/Library/Fonts/Supplemental",
            "/Library/Fonts",
        ] {
            let p = Path::new(dir);
            if p.exists() {
                font_system.db_mut().load_fonts_dir(p);
            }
        }
        Self {
            font_system,
            swash_cache: SwashCache::new(),
            images: HashMap::new(),
            loaded_font_dirs: Vec::new(),
        }
    }

    fn ensure_project_fonts(&mut self, project_dir: &Path) {
        let fonts_dir = project_dir.join("fonts");
        if fonts_dir.is_dir() && !self.loaded_font_dirs.contains(&fonts_dir) {
            self.font_system.db_mut().load_fonts_dir(&fonts_dir);
            self.loaded_font_dirs.push(fonts_dir);
        }
    }

    fn load_image(&mut self, project_dir: &Path, rel_src: &str) -> Option<&Pixmap> {
        let clean = rel_src.trim_start_matches('/');
        let path = if Path::new(clean).is_absolute() {
            PathBuf::from(clean)
        } else {
            let direct = project_dir.join(clean);
            if direct.exists() {
                direct
            } else {
                project_dir.join("assets").join(clean.trim_start_matches("assets/"))
            }
        };
        if !path.is_file() {
            return None;
        }
        let mtime = fs::metadata(&path).ok().and_then(|m| m.modified().ok());
        let needs_reload = match self.images.get(&path) {
            Some(entry) => entry.mtime != mtime,
            None => true,
        };
        if needs_reload {
            let decoded = image::open(&path).ok()?.to_rgba8();
            let (w, h) = decoded.dimensions();
            let mut pm = Pixmap::new(w, h)?;
            // tiny-skia expects premultiplied RGBA
            let dst = pm.data_mut();
            for (i, px) in decoded.pixels().enumerate() {
                let a = px[3] as u16;
                dst[i * 4] = ((px[0] as u16 * a + 127) / 255) as u8;
                dst[i * 4 + 1] = ((px[1] as u16 * a + 127) / 255) as u8;
                dst[i * 4 + 2] = ((px[2] as u16 * a + 127) / 255) as u8;
                dst[i * 4 + 3] = px[3];
            }
            self.images.insert(path.clone(), CachedImage { mtime, pixmap: pm });
        }
        self.images.get(&path).map(|c| &c.pixmap)
    }

    fn render_page(
        &mut self,
        page: &PageScene,
        project_dir: &Path,
        dpr: f32,
        region: Option<&RegionSpec>,
        focus_ids: Option<&[String]>,
    ) -> Result<(Vec<u8>, u32, u32, f64, AuditReport), String> {
        let t0 = Instant::now();
        self.ensure_project_fonts(project_dir);

        let dpr = dpr.clamp(0.5, 4.0);
        let (rx, ry, rw, rh) = match region {
            Some(r) => (
                r.x.max(0.0),
                r.y.max(0.0),
                r.w.max(1.0).min((page.board.screen_w - r.x.max(0.0)).max(1.0)),
                r.h.max(1.0).min((page.board.screen_h - r.y.max(0.0)).max(1.0)),
            ),
            None => (0.0, 0.0, page.board.screen_w.max(1.0), page.board.screen_h.max(1.0)),
        };

        let px_w = (rw * dpr).round().clamp(1.0, 8192.0) as u32;
        let px_h = (rh * dpr).round().clamp(1.0, 8192.0) as u32;
        let mut pixmap = Pixmap::new(px_w, px_h).ok_or("failed to allocate pixmap")?;
        pixmap.fill(Color::from_rgba8(243, 237, 225, 255));

        let base_tx = Transform::from_scale(dpr, dpr).post_translate(-rx * dpr, -ry * dpr);

        // Clip to screen rounded corners when rendering full board
        let screen_mask = if region.is_none() && page.board.screen_radius > 0.0 {
            let mut m = Mask::new(px_w, px_h).ok_or("mask alloc failed")?;
            if let Some(p) = rounded_rect_path(0.0, 0.0, page.board.screen_w, page.board.screen_h, page.board.screen_radius) {
                m.fill_path(&p, FillRule::Winding, true, base_tx);
                Some(m)
            } else {
                None
            }
        } else {
            None
        };

        let mut indices: Vec<usize> = (0..page.nodes.len()).collect();
        indices.sort_by_key(|&i| {
            let n = &page.nodes[i];
            (n.effective_z(), i)
        });

        for i in indices {
            let n = &page.nodes[i];
            if !n.visible || n.node_type == "phone-shell" || n.row_instance_scope.is_some() {
                continue;
            }
            if n.x + n.w < rx - 20.0 || n.x > rx + rw + 20.0 || n.y + n.h < ry - 20.0 || n.y > ry + rh + 20.0 {
                continue;
            }
            self.draw_node(&mut pixmap, n, project_dir, base_tx, dpr, screen_mask.as_ref());
        }

        // Dynamic Island for phone mockups
        if let Some(island) = &page.board.island {
            if page.board.dark_island {
                let ix = (page.board.screen_w - island.w) * 0.5;
                let iy = island.y;
                if let Some(p) = rounded_rect_path(ix, iy, island.w, island.h, island.r.unwrap_or(island.h * 0.5)) {
                    let mut paint = Paint::default();
                    paint.set_color_rgba8(17, 17, 19, 255);
                    paint.anti_alias = true;
                    pixmap.fill_path(&p, &paint, FillRule::Winding, base_tx, screen_mask.as_ref());
                }
            }
        }

        // Optional annotation highlight overlay
        if let Some(hl) = region.and_then(|r| r.highlight.as_ref()) {
            self.draw_highlight(&mut pixmap, hl, base_tx, dpr);
        }

        let png_bytes = pixmap.encode_png().map_err(|e| format!("png encode failed: {e}"))?;
        let audit = audit_page(page, focus_ids);
        let render_ms = t0.elapsed().as_secs_f64() * 1000.0;
        Ok((png_bytes, px_w, px_h, render_ms, audit))
    }

    fn draw_node(
        &mut self,
        pixmap: &mut Pixmap,
        n: &SceneNode,
        project_dir: &Path,
        tx: Transform,
        dpr: f32,
        outer_mask: Option<&Mask>,
    ) {
        let opacity = n.opacity.clamp(0.0, 1.0);
        if opacity <= 0.001 || n.w <= 0.0 || n.h <= 0.0 {
            return;
        }
        let r = n.radius.unwrap_or(0.0).min(n.w.min(n.h) * 0.5);

        // Background fill
        if n.node_type != "path" {
            if let Some(fill) = n.fill.as_deref().and_then(parse_color) {
                if !fill.is_transparent() {
                    if let Some(path) = rounded_rect_path(n.x, n.y, n.w, n.h, r) {
                        let [cr, cg, cb, ca] = apply_alpha(fill, opacity).to_u8();
                        let mut paint = Paint::default();
                        paint.set_color_rgba8(cr, cg, cb, ca);
                        paint.anti_alias = true;
                        pixmap.fill_path(&path, &paint, FillRule::Winding, tx, outer_mask);
                    }
                }
            }
        }

        // Border stroke
        if n.node_type != "path" {
            let sw = n.stroke_width.unwrap_or(0.0);
            if sw > 0.0 {
                if let Some(stroke_col) = n.stroke.as_deref().and_then(parse_color) {
                    if !stroke_col.is_transparent() {
                        if let Some(path) = rounded_rect_path(n.x + sw * 0.5, n.y + sw * 0.5, (n.w - sw).max(0.5), (n.h - sw).max(0.5), (r - sw * 0.5).max(0.0)) {
                            let [cr, cg, cb, ca] = apply_alpha(stroke_col, opacity).to_u8();
                            let mut paint = Paint::default();
                            paint.set_color_rgba8(cr, cg, cb, ca);
                            paint.anti_alias = true;
                            let stroke = Stroke {
                                width: sw,
                                line_cap: LineCap::Round,
                                line_join: LineJoin::Round,
                                ..Stroke::default()
                            };
                            pixmap.stroke_path(&path, &paint, &stroke, tx, outer_mask);
                        }
                    }
                }
            }
        }

        // Node-specific content
        match n.node_type.as_str() {
            "image" => {
                if let Some(src) = n.src.as_deref() {
                    let loaded = self.load_image(project_dir, src).map(|pm| (pm.width(), pm.height(), pm.to_owned()));
                    if let Some((iw, ih, img_pm)) = loaded {
                        // object-fit: cover
                        let scale = (n.w / iw as f32).max(n.h / ih as f32);
                        let draw_w = iw as f32 * scale;
                        let draw_h = ih as f32 * scale;
                        let dx = n.x + (n.w - draw_w) * 0.5;
                        let dy = n.y + (n.h - draw_h) * 0.5;
                        let img_tx = Transform::from_scale(scale, scale)
                            .post_translate(dx, dy)
                            .post_concat(tx);
                        let mut mask = Mask::new(pixmap.width(), pixmap.height());
                        let mask_ref = if let Some(ref mut m) = mask {
                            if let Some(clip_p) = rounded_rect_path(n.x, n.y, n.w, n.h, r) {
                                m.fill_path(&clip_p, FillRule::Winding, true, tx);
                                Some(&*m)
                            } else {
                                outer_mask
                            }
                        } else {
                            outer_mask
                        };
                        let paint = PixmapPaint {
                            opacity,
                            quality: tiny_skia::FilterQuality::Bilinear,
                            ..PixmapPaint::default()
                        };
                        pixmap.draw_pixmap(0, 0, img_pm.as_ref(), &paint, img_tx, mask_ref);
                    }
                }
            }
            "path" => {
                if let Some(d) = n.svg_d.as_deref() {
                    let vb = n.view_box.as_ref();
                    let vbx = vb.map(|v| v.x).unwrap_or(0.0);
                    let vby = vb.map(|v| v.y).unwrap_or(0.0);
                    let vbw = vb.map(|v| v.w).unwrap_or(n.w.max(1.0));
                    let vbh = vb.map(|v| v.h).unwrap_or(n.h.max(1.0));
                    let fill_hex = n.fill.as_deref().unwrap_or("none");
                    let stroke_hex = n.stroke.as_deref().unwrap_or("none");
                    let sw = n.stroke_width.unwrap_or(0.0);
                    let svg = format!(
                        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vbx} {vby} {vbw} {vbh}" width="{}" height="{}"><path d="{}" fill="{}" stroke="{}" stroke-width="{}" stroke-linecap="round" stroke-linejoin="round"/></svg>"#,
                        (n.w * dpr).round().max(1.0),
                        (n.h * dpr).round().max(1.0),
                        d.replace('"', "&quot;"),
                        fill_hex,
                        stroke_hex,
                        sw
                    );
                    if let Ok(tree) = usvg::Tree::from_str(&svg, &usvg::Options::default()) {
                        let tw = (n.w * dpr).round().max(1.0) as u32;
                        let th = (n.h * dpr).round().max(1.0) as u32;
                        if let Some(mut sub) = Pixmap::new(tw, th) {
                            resvg::render(&tree, Transform::identity(), &mut sub.as_mut());
                            let sub_tx = Transform::from_translate(n.x, n.y)
                                .post_concat(tx)
                                .pre_scale(1.0 / dpr, 1.0 / dpr);
                            let paint = PixmapPaint {
                                opacity,
                                quality: tiny_skia::FilterQuality::Bilinear,
                                ..PixmapPaint::default()
                            };
                            pixmap.draw_pixmap(0, 0, sub.as_ref(), &paint, sub_tx, outer_mask);
                        }
                    }
                }
            }
            "label" | "paragraph" | "button" | "badge" | "input" => {
                let text = n.display_text();
                if !text.is_empty() {
                    let fg = n
                        .color
                        .as_deref()
                        .and_then(parse_color)
                        .unwrap_or(Rgba::new(0.12, 0.16, 0.14, 1.0));
                    let fg = apply_alpha(fg, opacity);
                    self.draw_text(pixmap, n, text, fg, tx, dpr, outer_mask);
                }
            }
            _ => {}
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn draw_text(
        &mut self,
        pixmap: &mut Pixmap,
        n: &SceneNode,
        text: &str,
        color: Rgba,
        tx: Transform,
        dpr: f32,
        outer_mask: Option<&Mask>,
    ) {
        let font_size = n.font_size.unwrap_or(14.0).max(1.0) * dpr;
        let line_height = n.line_height.unwrap_or(n.font_size.unwrap_or(14.0) * 1.4).max(1.0) * dpr;
        let metrics = Metrics::new(font_size, line_height);
        let mut buffer = Buffer::new(&mut self.font_system, metrics);

        let pad_x = n.pad_x.unwrap_or(0.0) * 0.5;
        let box_w = (n.w - pad_x * 2.0).max(4.0) * dpr;
        let box_h = n.h.max(4.0) * dpr;
        buffer.set_size(&mut self.font_system, Some(box_w), Some(box_h));
        buffer.set_wrap(
            &mut self.font_system,
            if n.wrap.unwrap_or(n.node_type == "paragraph") {
                Wrap::WordOrGlyph
            } else {
                Wrap::None
            },
        );

        let family_name = map_font_family(n.font_family.as_deref().unwrap_or("PingFang SC"));
        let weight = Weight(n.effective_font_weight());
        let mut attrs = Attrs::new().weight(weight);
        if family_name == "__sans__" {
            attrs = attrs.family(Family::SansSerif);
        } else if family_name == "__serif__" {
            attrs = attrs.family(Family::Serif);
        } else {
            attrs = attrs.family(Family::Name(family_name));
        }

        let align = match n.text_align.as_deref() {
            Some("center") => Some(cosmic_text::Align::Center),
            Some("right") => Some(cosmic_text::Align::Right),
            _ => {
                if n.node_type == "button" || n.node_type == "badge" {
                    Some(cosmic_text::Align::Center)
                } else {
                    Some(cosmic_text::Align::Left)
                }
            }
        };

        buffer.set_text(&mut self.font_system, text, attrs, Shaping::Advanced);
        for line in buffer.lines.iter_mut() {
            line.set_align(align);
        }
        buffer.shape_until_scroll(&mut self.font_system, false);

        let total_lines = buffer.layout_runs().count().max(1);
        let content_h = total_lines as f32 * line_height;
        let y_off = if matches!(n.node_type.as_str(), "button" | "badge" | "input") {
            ((box_h - content_h) * 0.5).max(0.0)
        } else {
            0.0
        };

        let [cr, cg, cb, ca] = color.to_u8();
        let text_color = cosmic_text::Color::rgba(cr, cg, cb, ca);
        let origin_x = (n.x + pad_x) * dpr + tx.tx;
        let origin_y = n.y * dpr + tx.ty + y_off;

        let pm_w = pixmap.width() as i32;
        let pm_h = pixmap.height() as i32;
        let data = pixmap.data_mut();
        let mask_data = outer_mask.map(|m| m.data());

        buffer.draw(
            &mut self.font_system,
            &mut self.swash_cache,
            text_color,
            |gx, gy, gw, gh, c| {
                let px0 = origin_x.round() as i32 + gx;
                let py0 = origin_y.round() as i32 + gy;
                let src_a = c.a() as f32 / 255.0;
                if src_a <= 0.004 {
                    return;
                }
                let sr = c.r() as f32 / 255.0;
                let sg = c.g() as f32 / 255.0;
                let sb = c.b() as f32 / 255.0;
                for dy in 0..gh as i32 {
                    let py = py0 + dy;
                    if py < 0 || py >= pm_h {
                        continue;
                    }
                    for dx in 0..gw as i32 {
                        let px = px0 + dx;
                        if px < 0 || px >= pm_w {
                            continue;
                        }
                        let idx = py as usize * pm_w as usize + px as usize;
                        let m_a = mask_data
                            .map(|md| md[idx] as f32 / 255.0)
                            .unwrap_or(1.0);
                        let eff_a = src_a * m_a;
                        if eff_a <= 0.004 {
                            continue;
                        }
                        let off = idx * 4;
                        let inv = 1.0 - eff_a;
                        data[off] = ((sr * eff_a * 255.0) + data[off] as f32 * inv).round().clamp(0.0, 255.0) as u8;
                        data[off + 1] = ((sg * eff_a * 255.0) + data[off + 1] as f32 * inv).round().clamp(0.0, 255.0) as u8;
                        data[off + 2] = ((sb * eff_a * 255.0) + data[off + 2] as f32 * inv).round().clamp(0.0, 255.0) as u8;
                        data[off + 3] = ((eff_a * 255.0) + data[off + 3] as f32 * inv).round().clamp(0.0, 255.0) as u8;
                    }
                }
            },
        );
    }

    fn draw_highlight(&mut self, pixmap: &mut Pixmap, hl: &HighlightSpec, tx: Transform, dpr: f32) {
        let mut paint = Paint::default();
        paint.set_color_rgba8(255, 51, 102, 255);
        paint.anti_alias = true;
        if let Some(s) = &hl.selection {
            if let Some(p) = rounded_rect_path(s.x, s.y, s.w, s.h, 2.0) {
                let stroke = Stroke {
                    width: 2.0,
                    ..Stroke::default()
                };
                pixmap.stroke_path(&p, &paint, &stroke, tx, None);
            }
            if let Some(label) = &hl.label {
                let lw = (label.chars().count() as f32 * 7.2 + 12.0).max(40.0);
                let ly = (s.y - 20.0).max(0.0);
                if let Some(tag_p) = rounded_rect_path(s.x, ly, lw, 18.0, 3.0) {
                    pixmap.fill_path(&tag_p, &paint, FillRule::Winding, tx, None);
                }
                let dummy = SceneNode {
                    x: s.x,
                    y: ly + 1.0,
                    w: lw,
                    h: 16.0,
                    font_size: Some(11.0),
                    line_height: Some(14.0),
                    font_weight: Some(serde_json::json!(600)),
                    text_align: Some("center".into()),
                    node_type: "badge".into(),
                    ..SceneNode::default()
                };
                self.draw_text(pixmap, &dummy, label, Rgba::WHITE, tx, dpr, None);
            }
        }
        if hl.arrow.len() >= 2 {
            let a = &hl.arrow[0];
            let b = &hl.arrow[1];
            let mut pb = PathBuilder::new();
            pb.move_to(a.x, a.y);
            pb.line_to(b.x, b.y);
            if let Some(line) = pb.finish() {
                pixmap.stroke_path(
                    &line,
                    &paint,
                    &Stroke { width: 2.5, line_cap: LineCap::Round, ..Stroke::default() },
                    tx,
                    None,
                );
            }
            let ang = (b.y - a.y).atan2(b.x - a.x);
            let len = 10.0;
            let mut hb = PathBuilder::new();
            hb.move_to(b.x, b.y);
            hb.line_to(b.x - len * (ang - 0.45).cos(), b.y - len * (ang - 0.45).sin());
            hb.line_to(b.x - len * (ang + 0.45).cos(), b.y - len * (ang + 0.45).sin());
            hb.close();
            if let Some(head) = hb.finish() {
                pixmap.fill_path(&head, &paint, FillRule::Winding, tx, None);
            }
        }
    }
}

fn map_font_family(name: &str) -> &str {
    match name.trim() {
        "Songti SC" | "STSong" => "Songti SC",
        "Kaiti SC" | "STKaiti" => "STKaiti",
        "Georgia" => "Georgia",
        "Inter" | "Helvetica Neue" | "SF Pro" | "SF Pro Text" | "SF Pro Display" => "Helvetica Neue",
        "PingFang SC" | "" => "__sans__",
        other => other,
    }
}

fn apply_alpha(c: Rgba, alpha: f32) -> Rgba {
    Rgba::new(c.r, c.g, c.b, (c.a * alpha).clamp(0.0, 1.0))
}

fn rounded_rect_path(x: f32, y: f32, w: f32, h: f32, r: f32) -> Option<SkiaPath> {
    if w <= 0.0 || h <= 0.0 {
        return None;
    }
    let r = r.max(0.0).min(w.min(h) * 0.5);
    if r <= 0.25 {
        return Rect::from_xywh(x, y, w, h).map(PathBuilder::from_rect);
    }
    let k = 0.5522847498 * r;
    let mut pb = PathBuilder::new();
    pb.move_to(x + r, y);
    pb.line_to(x + w - r, y);
    pb.cubic_to(x + w - r + k, y, x + w, y + r - k, x + w, y + r);
    pb.line_to(x + w, y + h - r);
    pb.cubic_to(x + w, y + h - r + k, x + w - r + k, y + h, x + w - r, y + h);
    pb.line_to(x + r, y + h);
    pb.cubic_to(x + r - k, y + h, x, y + h - r + k, x, y + h - r);
    pb.line_to(x, y + r);
    pb.cubic_to(x, y + r - k, x + r - k, y, x + r, y);
    pb.close();
    pb.finish()
}

fn handle_request(renderer: &mut Renderer, req: RenderRequest) -> RenderResponse {
    if req.op.as_deref() == Some("ping") {
        return RenderResponse {
            ok: true,
            id: req.id,
            error: None,
            width: 0,
            height: 0,
            render_ms: 0.0,
            out_path: None,
            base64: None,
            audit: None,
        };
    }

    let page = if let Some(p) = req.page {
        p
    } else if let Some(scene) = req.scene {
        let target = req.page_id.as_deref();
        match target {
            Some(pid) => scene.pages.into_iter().find(|p| p.id == pid),
            None => scene.pages.into_iter().next(),
        }
        .ok_or_else(|| "page not found in scene".to_string())
        .unwrap_or_default()
    } else {
        return RenderResponse {
            ok: false,
            id: req.id,
            error: Some("missing page or scene".into()),
            width: 0,
            height: 0,
            render_ms: 0.0,
            out_path: None,
            base64: None,
            audit: None,
        };
    };

    let proj_dir = req
        .project_dir
        .as_deref()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));

    match renderer.render_page(
        &page,
        &proj_dir,
        req.dpr,
        req.region.as_ref(),
        req.focus_node_ids.as_deref(),
    ) {
        Ok((png, width, height, render_ms, audit)) => {
            if let Some(out) = &req.out_path {
                if let Some(parent) = Path::new(out).parent() {
                    let _ = fs::create_dir_all(parent);
                }
                if let Err(e) = fs::write(out, &png) {
                    return RenderResponse {
                        ok: false,
                        id: req.id,
                        error: Some(format!("write failed: {e}")),
                        width,
                        height,
                        render_ms,
                        out_path: None,
                        base64: None,
                        audit: Some(audit),
                    };
                }
            }
            RenderResponse {
                ok: true,
                id: req.id,
                error: None,
                width,
                height,
                render_ms: (render_ms * 100.0).round() / 100.0,
                out_path: req.out_path,
                base64: if req.include_base64 {
                    Some(B64.encode(&png))
                } else {
                    None
                },
                audit: Some(audit),
            }
        }
        Err(error) => RenderResponse {
            ok: false,
            id: req.id,
            error: Some(error),
            width: 0,
            height: 0,
            render_ms: 0.0,
            out_path: None,
            base64: None,
            audit: None,
        },
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let mode = args.get(1).map(String::as_str).unwrap_or("serve");
    let mut renderer = Renderer::new();

    if mode == "serve" {
        let stdin = io::stdin();
        let mut stdout = io::stdout().lock();
        // Signal ready so parent knows font database is warm
        let _ = writeln!(stdout, r#"{{"ready":true,"engine":"zee-canvas-headless"}}"#);
        let _ = stdout.flush();
        for line in stdin.lock().lines() {
            let Ok(line) = line else { break };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let resp = match serde_json::from_str::<RenderRequest>(trimmed) {
                Ok(req) => handle_request(&mut renderer, req),
                Err(e) => RenderResponse {
                    ok: false,
                    id: None,
                    error: Some(format!("invalid json: {e}")),
                    width: 0,
                    height: 0,
                    render_ms: 0.0,
                    out_path: None,
                    base64: None,
                    audit: None,
                },
            };
            if let Ok(json) = serde_json::to_string(&resp) {
                let _ = writeln!(stdout, "{json}");
                let _ = stdout.flush();
            }
        }
        return;
    }

    if mode == "render" {
        let mut scene_path = None;
        let mut project_dir = None;
        let mut page_id = None;
        let mut out_path = None;
        let mut dpr = 2.0f32;
        let mut i = 2;
        while i < args.len() {
            match args[i].as_str() {
                "--scene" => { scene_path = args.get(i + 1).cloned(); i += 2; }
                "--project-dir" => { project_dir = args.get(i + 1).cloned(); i += 2; }
                "--page" => { page_id = args.get(i + 1).cloned(); i += 2; }
                "--out" => { out_path = args.get(i + 1).cloned(); i += 2; }
                "--dpr" => { dpr = args.get(i + 1).and_then(|s| s.parse().ok()).unwrap_or(2.0); i += 2; }
                _ => { i += 1; }
            }
        }
        let Some(sp) = scene_path else {
            eprintln!("usage: zee-canvas-headless render --scene <file> --project-dir <dir> --page <id> --out <png>");
            std::process::exit(1);
        };
        let raw = fs::read_to_string(&sp).expect("read scene json");
        let scene: Scene = serde_json::from_str(&raw).expect("parse scene json");
        let resp = handle_request(
            &mut renderer,
            RenderRequest {
                id: Some("cli".into()),
                op: None,
                scene: Some(scene),
                page: None,
                project_dir,
                page_id,
                dpr,
                region: None,
                out_path,
                focus_node_ids: None,
                include_base64: false,
            },
        );
        println!("{}", serde_json::to_string_pretty(&resp).unwrap());
        if !resp.ok {
            std::process::exit(1);
        }
    }
}
