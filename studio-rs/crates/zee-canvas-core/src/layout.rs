use serde::{Deserialize, Serialize};
use taffy::prelude::*;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutItem {
    pub id: String,
    pub w: f32,
    pub h: f32,
    #[serde(default)]
    pub flex_grow: f32,
    #[serde(default)]
    pub fill_cross: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutInput {
    /// "row" | "column" | "grid"
    pub direction: String,
    #[serde(default)]
    pub container_w: f32,
    #[serde(default)]
    pub container_h: f32,
    #[serde(default)]
    pub gap: f32,
    #[serde(default)]
    pub row_gap: Option<f32>,
    #[serde(default)]
    pub padding: [f32; 4], // top, right, bottom, left
    #[serde(default)]
    pub align: Option<String>,
    #[serde(default)]
    pub justify: Option<String>,
    #[serde(default)]
    pub columns: Option<u16>,
    pub items: Vec<LayoutItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutResultItem {
    pub id: String,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutResult {
    pub container_w: f32,
    pub container_h: f32,
    pub items: Vec<LayoutResultItem>,
}

/// Computes live Auto-Layout / Grid positions using Taffy.
pub fn compute_auto_layout(input: &LayoutInput) -> LayoutResult {
    let mut tree: TaffyTree<()> = TaffyTree::new();
    let is_grid = input.direction == "grid";
    let is_row = input.direction == "row";

    let mut style = Style {
        padding: Rect {
            top: length(input.padding[0]),
            right: length(input.padding[1]),
            bottom: length(input.padding[2]),
            left: length(input.padding[3]),
        },
        size: Size {
            width: if input.container_w > 0.0 {
                length(input.container_w)
            } else {
                auto()
            },
            height: if input.container_h > 0.0 {
                length(input.container_h)
            } else {
                auto()
            },
        },
        gap: Size {
            width: length(input.gap),
            height: length(input.row_gap.unwrap_or(input.gap)),
        },
        ..Style::default()
    };

    if is_grid {
        let cols = input.columns.unwrap_or(2).max(1);
        style.display = Display::Grid;
        style.grid_template_columns = (0..cols).map(|_| fr(1.0)).collect();
    } else {
        style.display = Display::Flex;
        style.flex_direction = if is_row {
            FlexDirection::Row
        } else {
            FlexDirection::Column
        };
        style.align_items = Some(match input.align.as_deref() {
            Some("center") => AlignItems::Center,
            Some("end") | Some("flex-end") => AlignItems::FlexEnd,
            Some("stretch") => AlignItems::Stretch,
            _ => AlignItems::FlexStart,
        });
        style.justify_content = Some(match input.justify.as_deref() {
            Some("center") => JustifyContent::Center,
            Some("end") | Some("flex-end") => JustifyContent::FlexEnd,
            Some("space-between") => JustifyContent::SpaceBetween,
            Some("space-around") => JustifyContent::SpaceAround,
            Some("space-evenly") => JustifyContent::SpaceEvenly,
            _ => JustifyContent::FlexStart,
        });
    }

    let mut child_nodes = Vec::with_capacity(input.items.len());
    for item in &input.items {
        let child_style = Style {
            size: Size {
                width: if item.fill_cross && !is_row && !is_grid {
                    percent(1.0)
                } else if is_grid {
                    auto()
                } else {
                    length(item.w.max(1.0))
                },
                height: if item.fill_cross && is_row {
                    percent(1.0)
                } else {
                    length(item.h.max(1.0))
                },
            },
            flex_grow: item.flex_grow.max(0.0),
            ..Style::default()
        };
        let node = tree.new_leaf(child_style).expect("taffy leaf");
        child_nodes.push(node);
    }

    let root = tree
        .new_with_children(style, &child_nodes)
        .expect("taffy root");

    let avail = Size {
        width: if input.container_w > 0.0 {
            AvailableSpace::Definite(input.container_w)
        } else {
            AvailableSpace::MaxContent
        },
        height: if input.container_h > 0.0 {
            AvailableSpace::Definite(input.container_h)
        } else {
            AvailableSpace::MaxContent
        },
    };

    tree.compute_layout(root, avail).expect("taffy compute");
    let root_layout = tree.layout(root).expect("root layout");
    let items = input
        .items
        .iter()
        .zip(child_nodes.iter())
        .map(|(it, &nid)| {
            let l = tree.layout(nid).expect("child layout");
            LayoutResultItem {
                id: it.id.clone(),
                x: l.location.x,
                y: l.location.y,
                w: l.size.width,
                h: l.size.height,
            }
        })
        .collect();

    LayoutResult {
        container_w: root_layout.size.width,
        container_h: root_layout.size.height,
        items,
    }
}
