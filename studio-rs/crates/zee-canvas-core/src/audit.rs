use crate::color::parse_color;
use crate::scene::{PageScene, SceneNode};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AuditSeverity {
    Info,
    Warn,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditIssue {
    pub code: String,
    pub severity: AuditSeverity,
    pub node_id: String,
    pub scoped_id: String,
    pub message: String,
    pub value: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AuditReport {
    pub page_id: String,
    pub checked_nodes: usize,
    pub error_count: usize,
    pub warn_count: usize,
    pub issues: Vec<AuditIssue>,
}

/// Estimates effective background behind a node by walking enclosing visible solid boxes.
fn estimate_bg(page: &PageScene, node: &SceneNode, by_scoped: &HashMap<&str, &SceneNode>) -> crate::color::Rgba {
    let mut cur = node.parent_scoped_id.as_deref().and_then(|p| by_scoped.get(p)).copied();
    while let Some(parent) = cur {
        if let Some(fill) = parent.fill.as_deref().and_then(parse_color) {
            if fill.a >= 0.85 {
                return fill;
            }
        }
        cur = parent.parent_scoped_id.as_deref().and_then(|p| by_scoped.get(p)).copied();
    }
    // Check sibling solid box covering node center underneath it
    let cx = node.x + node.w * 0.5;
    let cy = node.y + node.h * 0.5;
    let mut bg = crate::color::Rgba::WHITE;
    for other in &page.nodes {
        if other.render_order >= node.render_order || !other.visible {
            continue;
        }
        if other.node_type == "box" || other.node_type == "phone-shell" || other.node_type == "card" {
            if cx >= other.x && cx <= other.x + other.w && cy >= other.y && cy <= other.y + other.h {
                if let Some(fill) = other.fill.as_deref().and_then(parse_color) {
                    if fill.a >= 0.5 {
                        bg = fill.composite_over(bg);
                    }
                }
            }
        }
    }
    bg
}

pub fn audit_page(page: &PageScene, focus_scoped_ids: Option<&[String]>) -> AuditReport {
    let by_scoped: HashMap<&str, &SceneNode> = page
        .nodes
        .iter()
        .map(|n| (n.scoped_id.as_str(), n))
        .collect();

    let screen_w = page.board.screen_w;
    let screen_h = page.board.screen_h;
    let mut issues = Vec::new();
    let mut checked = 0usize;

    for n in &page.nodes {
        if !n.visible || n.node_type == "phone-shell" || n.row_instance_scope.is_some() {
            continue;
        }
        if let Some(focus) = focus_scoped_ids {
            if !focus.iter().any(|id| id == &n.scoped_id || id == &n.id) {
                continue;
            }
        }
        checked += 1;

        // 1. Out-of-bounds artboard overflow check
        if !n.is_screen_background(screen_w, screen_h) && n.w > 0.0 && n.h > 0.0 {
            let right_ov = (n.x + n.w) - screen_w;
            let bottom_ov = (n.y + n.h) - screen_h;
            if right_ov > 4.0 || n.x < -4.0 {
                issues.push(AuditIssue {
                    code: "W_HORIZONTAL_OVERFLOW".into(),
                    severity: if right_ov > 16.0 || n.x < -16.0 {
                        AuditSeverity::Error
                    } else {
                        AuditSeverity::Warn
                    },
                    node_id: n.id.clone(),
                    scoped_id: n.scoped_id.clone(),
                    message: format!("元素水平超出画板边界 ({:.0}px)", right_ov.max(-n.x)),
                    value: Some(right_ov.max(-n.x)),
                });
            }
            if bottom_ov > 4.0 && n.y < screen_h {
                issues.push(AuditIssue {
                    code: "W_VERTICAL_OVERFLOW".into(),
                    severity: AuditSeverity::Warn,
                    node_id: n.id.clone(),
                    scoped_id: n.scoped_id.clone(),
                    message: format!("元素底部超出画板 ({:.0}px)", bottom_ov),
                    value: Some(bottom_ov),
                });
            }
        }

        // 2. WCAG Contrast check on text nodes
        if matches!(n.node_type.as_str(), "label" | "paragraph" | "button" | "badge") {
            let text = n.display_text();
            if !text.trim().is_empty() {
                if let Some(fg) = n.color.as_deref().and_then(parse_color) {
                    let bg = if n.node_type == "button" || n.node_type == "badge" {
                        n.fill
                            .as_deref()
                            .and_then(parse_color)
                            .filter(|c| c.a >= 0.4)
                            .unwrap_or_else(|| estimate_bg(page, n, &by_scoped))
                    } else {
                        estimate_bg(page, n, &by_scoped)
                    };
                    let fg_eff = fg.composite_over(bg);
                    let ratio = fg_eff.contrast_ratio(bg);
                    let font_size = n.font_size.unwrap_or(14.0);
                    let is_large = font_size >= 24.0 || (font_size >= 18.66 && n.effective_font_weight() >= 700);
                    let threshold = if is_large { 3.0 } else { 4.5 };
                    if ratio < threshold {
                        issues.push(AuditIssue {
                            code: "W_LOW_CONTRAST".into(),
                            severity: if ratio < 2.5 {
                                AuditSeverity::Error
                            } else {
                                AuditSeverity::Warn
                            },
                            node_id: n.id.clone(),
                            scoped_id: n.scoped_id.clone(),
                            message: format!(
                                "文字对比度 {:.2}:1 低于 WCAG {:.1}:1（“{}”）",
                                ratio,
                                threshold,
                                text.chars().take(12).collect::<String>()
                            ),
                            value: Some((ratio * 100.0).round() / 100.0),
                        });
                    }
                }
            }
        }

        // 3. Explicit truncation diagnostic
        if n.truncated.unwrap_or(false) {
            issues.push(AuditIssue {
                code: "W_TEXT_TRUNCATED".into(),
                severity: AuditSeverity::Warn,
                node_id: n.id.clone(),
                scoped_id: n.scoped_id.clone(),
                message: format!("文本可能被截断：{}", n.display_text().chars().take(16).collect::<String>()),
                value: None,
            });
        }
    }

    let error_count = issues.iter().filter(|i| i.severity == AuditSeverity::Error).count();
    let warn_count = issues.iter().filter(|i| i.severity == AuditSeverity::Warn).count();
    AuditReport {
        page_id: page.id.clone(),
        checked_nodes: checked,
        error_count,
        warn_count,
        issues,
    }
}
