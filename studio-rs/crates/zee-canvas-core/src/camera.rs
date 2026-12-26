use crate::scene::PageScene;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[repr(C)]
pub struct Camera {
    pub pan_x: f32,
    pub pan_y: f32,
    pub zoom: f32,
    pub vel_x: f32,
    pub vel_y: f32,
}

impl Default for Camera {
    fn default() -> Self {
        Self {
            pan_x: 280.0,
            pan_y: 80.0,
            zoom: 0.75,
            vel_x: 0.0,
            vel_y: 0.0,
        }
    }
}

impl Camera {
    pub const MIN_ZOOM: f32 = 0.01;
    pub const MAX_ZOOM: f32 = 256.0; // 25,600% Figma-level vector zoom

    pub fn set(&mut self, pan_x: f32, pan_y: f32, zoom: f32) {
        self.pan_x = pan_x;
        self.pan_y = pan_y;
        self.zoom = zoom.clamp(Self::MIN_ZOOM, Self::MAX_ZOOM);
    }

    pub fn world_to_screen(&self, wx: f32, wy: f32) -> (f32, f32) {
        (wx * self.zoom + self.pan_x, wy * self.zoom + self.pan_y)
    }

    pub fn screen_to_world(&self, sx: f32, sy: f32) -> (f32, f32) {
        let z = self.zoom.max(Self::MIN_ZOOM);
        ((sx - self.pan_x) / z, (sy - self.pan_y) / z)
    }

    pub fn zoom_at(&mut self, sx: f32, sy: f32, factor: f32) {
        let target = (self.zoom * factor).clamp(Self::MIN_ZOOM, Self::MAX_ZOOM);
        let ratio = target / self.zoom.max(Self::MIN_ZOOM);
        self.pan_x = sx - (sx - self.pan_x) * ratio;
        self.pan_y = sy - (sy - self.pan_y) * ratio;
        self.zoom = target;
    }

    pub fn pan_by(&mut self, dx: f32, dy: f32) {
        self.pan_x += dx;
        self.pan_y += dy;
    }

    pub fn step_inertia(&mut self, damping: f32) -> bool {
        if self.vel_x.abs() < 0.05 && self.vel_y.abs() < 0.05 {
            self.vel_x = 0.0;
            self.vel_y = 0.0;
            return false;
        }
        self.pan_x += self.vel_x;
        self.pan_y += self.vel_y;
        self.vel_x *= damping;
        self.vel_y *= damping;
        true
    }

    #[allow(clippy::too_many_arguments)]
    pub fn fit_rect(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        vp_w: f32,
        vp_h: f32,
        pad_l: f32,
        pad_t: f32,
        pad_r: f32,
        pad_b: f32,
        max_zoom: f32,
    ) {
        let avail_w = (vp_w - pad_l - pad_r).max(64.0);
        let avail_h = (vp_h - pad_t - pad_b).max(64.0);
        let zoom = (avail_w / w.max(1.0))
            .min(avail_h / h.max(1.0))
            .min(max_zoom)
            .clamp(Self::MIN_ZOOM, Self::MAX_ZOOM);
        self.zoom = zoom;
        self.pan_x = pad_l + (avail_w - w * zoom) * 0.5 - x * zoom;
        self.pan_y = pad_t + (avail_h - h * zoom) * 0.5 - y * zoom;
        self.vel_x = 0.0;
        self.vel_y = 0.0;
    }
}

pub fn best_grid_columns(pages: &[PageScene], avail_w: f32, avail_h: f32) -> usize {
    if pages.len() <= 1 {
        return 1;
    }
    let max_w = pages
        .iter()
        .map(|p| p.board.total_w.max(100.0))
        .fold(100.0f32, f32::max);
    let max_h = pages
        .iter()
        .map(|p| p.board.total_h.max(100.0))
        .fold(100.0f32, f32::max);
    let mut best_c = 1usize;
    let mut best_zoom = 0.0f32;
    let n = pages.len();
    for c in 1..=n {
        let rows = (n + c - 1) / c;
        let total_w = max_w * c as f32 + 80.0 * (c - 1) as f32;
        let total_h = max_h * rows as f32 + 110.0 * (rows - 1) as f32;
        let z = (avail_w / total_w).min(avail_h / total_h);
        if z > best_zoom {
            best_zoom = z;
            best_c = c;
        }
    }
    best_c
}
