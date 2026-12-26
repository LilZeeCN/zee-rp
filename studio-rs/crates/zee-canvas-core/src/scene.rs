use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Scene {
    #[serde(default)]
    pub document_id: String,
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub content_hash: Option<String>,
    #[serde(default)]
    pub renderer_version: Option<String>,
    #[serde(default)]
    pub pages: Vec<PageScene>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PageScene {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub device: Option<String>,
    #[serde(default)]
    pub domain: Option<String>,
    #[serde(default)]
    pub board: Board,
    #[serde(default)]
    pub nodes: Vec<SceneNode>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Island {
    #[serde(default)]
    pub w: f32,
    #[serde(default)]
    pub h: f32,
    #[serde(default)]
    pub y: f32,
    #[serde(default)]
    pub r: Option<f32>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    #[serde(default)]
    pub x: f32,
    #[serde(default)]
    pub y: f32,
    #[serde(default = "default_screen_w")]
    pub screen_w: f32,
    #[serde(default = "default_screen_h")]
    pub screen_h: f32,
    #[serde(default)]
    pub shell_pad: f32,
    #[serde(default = "default_screen_w")]
    pub total_w: f32,
    #[serde(default = "default_screen_h")]
    pub total_h: f32,
    #[serde(default)]
    pub outer_radius: f32,
    #[serde(default)]
    pub inner_radius: f32,
    #[serde(default)]
    pub screen_radius: f32,
    #[serde(default)]
    pub island: Option<Island>,
    #[serde(default)]
    pub dark_island: bool,
    #[serde(default)]
    pub show_home_indicator: bool,
}

fn default_screen_w() -> f32 {
    402.0
}
fn default_screen_h() -> f32 {
    874.0
}

impl Default for Board {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            screen_w: 402.0,
            screen_h: 874.0,
            shell_pad: 0.0,
            total_w: 402.0,
            total_h: 874.0,
            outer_radius: 0.0,
            inner_radius: 0.0,
            screen_radius: 0.0,
            island: None,
            dark_island: false,
            show_home_indicator: false,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TextSpan {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub font_size: Option<f32>,
    #[serde(default)]
    pub font_weight: Option<Value>,
    #[serde(default)]
    pub font_family: Option<String>,
    #[serde(default)]
    pub italic: Option<bool>,
    #[serde(default)]
    pub underline: Option<bool>,
    #[serde(default)]
    pub strikethrough: Option<bool>,
    #[serde(default)]
    pub letter_spacing: Option<f32>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ViewBox {
    #[serde(default)]
    pub x: f32,
    #[serde(default)]
    pub y: f32,
    #[serde(default = "default_vb")]
    pub w: f32,
    #[serde(default = "default_vb")]
    pub h: f32,
}

fn default_vb() -> f32 {
    100.0
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ClipBounds {
    #[serde(default)]
    pub x: f32,
    #[serde(default)]
    pub y: f32,
    #[serde(default)]
    pub w: f32,
    #[serde(default)]
    pub h: f32,
    #[serde(default)]
    pub radius: f32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneNode {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub scoped_id: String,
    #[serde(default)]
    pub page_id: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub parent_scoped_id: Option<String>,
    #[serde(default)]
    pub parent_layout: Option<String>,
    #[serde(default)]
    pub render_order: i32,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(rename = "type", default = "default_type")]
    pub node_type: String,
    #[serde(default)]
    pub layout: Option<String>,
    #[serde(default)]
    pub x: f32,
    #[serde(default)]
    pub y: f32,
    #[serde(default)]
    pub w: f32,
    #[serde(default)]
    pub h: f32,
    #[serde(default)]
    pub padding: Option<Value>,
    #[serde(default)]
    pub gap: Option<f32>,
    #[serde(default)]
    pub column_gap: Option<f32>,
    #[serde(default)]
    pub row_gap: Option<f32>,
    #[serde(default)]
    pub columns: Option<u32>,
    #[serde(default)]
    pub align: Option<String>,
    #[serde(default)]
    pub justify: Option<String>,
    #[serde(default)]
    pub text_align: Option<String>,
    #[serde(default)]
    pub text_vertical_align: Option<String>,
    #[serde(default)]
    pub fill: Option<String>,
    #[serde(default)]
    pub stroke: Option<String>,
    #[serde(default)]
    pub stroke_width: Option<f32>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub radius: Option<f32>,
    #[serde(default = "default_one")]
    pub opacity: f32,
    #[serde(default)]
    pub font_family: Option<String>,
    #[serde(default)]
    pub font_stack_css: Option<String>,
    #[serde(default)]
    pub font_size: Option<f32>,
    #[serde(default)]
    pub font_weight: Option<Value>,
    #[serde(default)]
    pub line_height: Option<f32>,
    #[serde(default)]
    pub letter_spacing: Option<f32>,
    #[serde(default)]
    pub italic: Option<bool>,
    #[serde(default)]
    pub underline: Option<bool>,
    #[serde(default)]
    pub strikethrough: Option<bool>,
    #[serde(default)]
    pub wrap: Option<bool>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub raw_text: Option<String>,
    #[serde(default)]
    pub placeholder: Option<String>,
    #[serde(default)]
    pub truncated: Option<bool>,
    #[serde(default)]
    pub spans: Option<Vec<TextSpan>>,
    #[serde(default)]
    pub lines: Option<Vec<String>>,
    #[serde(default)]
    pub pad_x: Option<f32>,
    #[serde(default)]
    pub pad_y: Option<f32>,
    #[serde(default)]
    pub text_padding_x: Option<f32>,
    #[serde(default)]
    pub text_padding_y: Option<f32>,
    #[serde(default)]
    pub src: Option<String>,
    #[serde(default)]
    pub asset_missing: Option<bool>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub shadow: Option<Value>,
    #[serde(default)]
    pub gradient: Option<Value>,
    #[serde(default)]
    pub z: Option<i32>,
    #[serde(default)]
    pub border_sides: Option<Value>,
    #[serde(default)]
    pub border_top: Option<Value>,
    #[serde(default)]
    pub border_right: Option<Value>,
    #[serde(default)]
    pub border_bottom: Option<Value>,
    #[serde(default)]
    pub border_left: Option<Value>,
    #[serde(default)]
    pub clip: Option<bool>,
    #[serde(default)]
    pub overflow: Option<String>,
    #[serde(default)]
    pub rotation: Option<f32>,
    #[serde(default = "default_true")]
    pub visible: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub depth: i32,
    #[serde(default)]
    pub clip_bounds: Option<ClipBounds>,
    #[serde(default)]
    pub css: Option<Value>,
    #[serde(default)]
    pub on: Option<Value>,
    #[serde(default)]
    pub svg_d: Option<String>,
    #[serde(default)]
    pub view_box: Option<ViewBox>,
    #[serde(default)]
    pub fill_rule: Option<String>,
    #[serde(default)]
    pub boolean_op: Option<String>,
    #[serde(default)]
    pub boolean_operand: Option<bool>,
    #[serde(default)]
    pub checked: Option<bool>,
    #[serde(default)]
    pub options: Option<Vec<Value>>,
    #[serde(default)]
    pub selected_index: Option<i32>,
    #[serde(default)]
    pub multiline: Option<bool>,
    #[serde(default)]
    pub dataset: Option<String>,
    #[serde(default)]
    pub rows: Option<Vec<Value>>,
    #[serde(default)]
    pub row_height: Option<f32>,
    #[serde(default)]
    pub row_views: Option<Vec<Value>>,
    #[serde(default)]
    pub row_instance_scope: Option<Value>,
    #[serde(default)]
    pub repeater_template_owner: Option<Value>,
    #[serde(default)]
    pub children_ids: Vec<String>,
    #[serde(default)]
    pub active_state: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
}

fn default_type() -> String {
    "box".to_string()
}
fn default_one() -> f32 {
    1.0
}
fn default_true() -> bool {
    true
}

impl Default for SceneNode {
    fn default() -> Self {
        Self {
            id: String::new(),
            scoped_id: String::new(),
            page_id: String::new(),
            parent_id: None,
            parent_scoped_id: None,
            parent_layout: None,
            render_order: 0,
            name: None,
            node_type: default_type(),
            layout: None,
            x: 0.0,
            y: 0.0,
            w: 0.0,
            h: 0.0,
            padding: None,
            gap: None,
            column_gap: None,
            row_gap: None,
            columns: None,
            align: None,
            justify: None,
            text_align: None,
            text_vertical_align: None,
            fill: None,
            stroke: None,
            stroke_width: None,
            color: None,
            radius: None,
            opacity: 1.0,
            font_family: None,
            font_stack_css: None,
            font_size: None,
            font_weight: None,
            line_height: None,
            letter_spacing: None,
            italic: None,
            underline: None,
            strikethrough: None,
            wrap: None,
            text: None,
            raw_text: None,
            placeholder: None,
            truncated: None,
            spans: None,
            lines: None,
            pad_x: None,
            pad_y: None,
            text_padding_x: None,
            text_padding_y: None,
            src: None,
            asset_missing: None,
            icon: None,
            shadow: None,
            gradient: None,
            z: None,
            border_sides: None,
            border_top: None,
            border_right: None,
            border_bottom: None,
            border_left: None,
            clip: None,
            overflow: None,
            rotation: None,
            visible: true,
            locked: false,
            depth: 0,
            clip_bounds: None,
            css: None,
            on: None,
            svg_d: None,
            view_box: None,
            fill_rule: None,
            boolean_op: None,
            boolean_operand: None,
            checked: None,
            options: None,
            selected_index: None,
            multiline: None,
            dataset: None,
            rows: None,
            row_height: None,
            row_views: None,
            row_instance_scope: None,
            repeater_template_owner: None,
            children_ids: Vec::new(),
            active_state: None,
            state: None,
        }
    }
}

impl SceneNode {
    pub fn display_text(&self) -> &str {
        if let Some(t) = self.text.as_deref() {
            if !t.is_empty() {
                return t;
            }
        }
        if let Some(p) = self.placeholder.as_deref() {
            if !p.is_empty() {
                return p;
            }
        }
        if matches!(self.node_type.as_str(), "combobox" | "listbox") {
            if let Some(opts) = &self.options {
                let idx = self.selected_index.unwrap_or(0).max(0) as usize;
                // Prefer explicit { selected: true } object option when present
                for opt in opts {
                    if let Some(obj) = opt.as_object() {
                        if obj.get("selected").and_then(|v| v.as_bool()) == Some(true) {
                            if let Some(t) = obj.get("text").and_then(|v| v.as_str()) {
                                if !t.is_empty() {
                                    return t;
                                }
                            }
                        }
                    }
                }
                if let Some(opt) = opts.get(idx).or_else(|| opts.first()) {
                    if let Some(s) = opt.as_str() {
                        return s;
                    }
                    if let Some(t) = opt.get("text").and_then(|v| v.as_str()) {
                        return t;
                    }
                }
            }
        }
        ""
    }

    pub fn effective_font_weight(&self) -> u16 {
        match &self.font_weight {
            Some(Value::Number(n)) => n.as_u64().unwrap_or(400).clamp(100, 900) as u16,
            Some(Value::String(s)) => match s.to_ascii_lowercase().as_str() {
                "bold" => 700,
                "semibold" | "semi-bold" => 600,
                "medium" => 500,
                "light" => 300,
                "normal" => 400,
                other => other.parse::<u16>().unwrap_or(400).clamp(100, 900),
            },
            _ => 400,
        }
    }

    pub fn effective_padding(&self) -> [f32; 4] {
        match &self.padding {
            Some(Value::Number(n)) => {
                let v = n.as_f64().unwrap_or(0.0) as f32;
                [v, v, v, v]
            }
            Some(Value::Array(arr)) => {
                let get = |i: usize| arr.get(i).and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                match arr.len() {
                    1 => [get(0), get(0), get(0), get(0)],
                    2 => [get(0), get(1), get(0), get(1)],
                    4 => [get(0), get(1), get(2), get(3)],
                    _ => [0.0; 4],
                }
            }
            _ => [0.0; 4],
        }
    }

    pub fn effective_z(&self) -> i32 {
        self.z.unwrap_or_else(|| {
            if self.render_order != 0 {
                self.render_order
            } else {
                self.depth
            }
        })
    }

    pub fn is_transparent_hotspot(&self) -> bool {
        if self.node_type != "box" || !self.children_ids.is_empty() {
            return false;
        }
        if !self.display_text().is_empty() {
            return false;
        }
        let has_click = self
            .on
            .as_ref()
            .and_then(|v| v.get("click"))
            .is_some();
        if !has_click {
            return false;
        }
        let is_clear = |opt: &Option<String>| {
            opt.as_deref()
                .map(|s| {
                    let s = s.trim();
                    s.is_empty()
                        || s.eq_ignore_ascii_case("transparent")
                        || s.eq_ignore_ascii_case("#FFFFFF00")
                        || (s.len() == 9 && s.starts_with('#') && s.ends_with("00"))
                })
                .unwrap_or(true)
        };
        is_clear(&self.fill)
            && is_clear(&self.stroke)
            && self.border_sides.is_none()
            && self.border_top.is_none()
            && self.border_right.is_none()
            && self.border_bottom.is_none()
            && self.border_left.is_none()
    }

    pub fn has_interactions(&self) -> bool {
        if !self.target_pages_from_interactions().is_empty() {
            return true;
        }
        self.on
            .as_ref()
            .and_then(|v| v.as_object())
            .map(|m| !m.is_empty())
            .unwrap_or(false)
    }

    /// Classify a link source widget as `"back"`, `"tab"`, or `"flow"` for flow layout & noodle tiering.
    pub fn classify_link_edge(&self, board: &Board) -> &'static str {
        let name = self.name.as_deref().unwrap_or("");
        let text = self.display_text();
        let name_l = name.to_ascii_lowercase();
        let text_l = text.to_ascii_lowercase();
        if name.contains("返回")
            || text.contains("返回")
            || name_l.contains("back")
            || text_l.contains("back")
            || (board.screen_w <= 640.0 && self.y < 100.0 && self.x < 88.0 && self.w < 100.0)
        {
            return "back";
        }
        if name.contains("底部导航")
            || name_l.contains("tabbar")
            || name_l.contains("tab")
            || (board.screen_w <= 640.0 && self.y >= board.screen_h - 86.0 && self.w <= 115.0)
            || (board.screen_w > 640.0 && self.x < 240.0 && self.w < 240.0)
        {
            return "tab";
        }
        "flow"
    }

    pub fn is_screen_background(&self, screen_w: f32, screen_h: f32) -> bool {
        self.node_type == "phone-shell"
            || (self.depth <= 1
                && self.w >= screen_w - 4.0
                && self.h >= screen_h - 4.0
                && self.x <= 2.0
                && self.y <= 2.0)
    }

    pub fn target_pages_from_interactions(&self) -> Vec<(String, String)> {
        let mut out = Vec::new();
        self.visit_links(|ev, _, _, target| out.push((ev.to_owned(), target.to_owned())));
        out
    }

    /// Preserve the exact action address, including branches which share an endpoint.
    pub(crate) fn visit_links(&self, mut emit: impl FnMut(&str, Option<usize>, usize, &str)) {
        let Some(Value::Object(events)) = &self.on else { return };
        for (event, value) in events {
            let mut collect = |branch, actions: &Value| {
                let Some(arr) = actions.as_array() else { return };
                for (idx, act) in arr.iter().enumerate() {
                    let kind = act.get("type").or_else(|| act.get("action")).and_then(Value::as_str);
                    if matches!(kind, Some("link" | "openPage" | "navigate" | "open-link" | "goto")) {
                        if let Some(target) = act.get("page").or_else(|| act.get("pageId"))
                            .or_else(|| act.get("target")).or_else(|| act.get("to")).and_then(Value::as_str)
                        {
                            emit(event, branch, idx, target);
                        }
                    }
                }
            };
            if let Some(cases) = value.get("cases").and_then(Value::as_array) {
                for (i, case) in cases.iter().enumerate() {
                    if let Some(actions) = case.get("actions") { collect(Some(i), actions); }
                }
            } else {
                collect(None, value);
            }
        }
    }
}
