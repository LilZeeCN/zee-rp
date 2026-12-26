#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rgba {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

impl Rgba {
    pub const TRANSPARENT: Self = Self { r: 0.0, g: 0.0, b: 0.0, a: 0.0 };
    pub const BLACK: Self = Self { r: 0.0, g: 0.0, b: 0.0, a: 1.0 };
    pub const WHITE: Self = Self { r: 1.0, g: 1.0, b: 1.0, a: 1.0 };

    pub const fn new(r: f32, g: f32, b: f32, a: f32) -> Self {
        Self { r, g, b, a }
    }

    pub fn to_u8(self) -> [u8; 4] {
        [
            (self.r.clamp(0.0, 1.0) * 255.0).round() as u8,
            (self.g.clamp(0.0, 1.0) * 255.0).round() as u8,
            (self.b.clamp(0.0, 1.0) * 255.0).round() as u8,
            (self.a.clamp(0.0, 1.0) * 255.0).round() as u8,
        ]
    }

    pub fn is_transparent(self) -> bool {
        self.a <= 0.001
    }

    pub fn relative_luminance(self) -> f32 {
        fn lin(c: f32) -> f32 {
            let c = c.clamp(0.0, 1.0);
            if c <= 0.03928 {
                c / 12.92
            } else {
                ((c + 0.055) / 1.055).powf(2.4)
            }
        }
        0.2126 * lin(self.r) + 0.7152 * lin(self.g) + 0.0722 * lin(self.b)
    }

    pub fn contrast_ratio(self, other: Self) -> f32 {
        let l1 = self.relative_luminance();
        let l2 = other.relative_luminance();
        let (hi, lo) = if l1 >= l2 { (l1, l2) } else { (l2, l1) };
        (hi + 0.05) / (lo + 0.05)
    }

    pub fn composite_over(self, bg: Self) -> Self {
        let a = self.a + bg.a * (1.0 - self.a);
        if a <= 1e-6 {
            return Self::TRANSPARENT;
        }
        Self {
            r: (self.r * self.a + bg.r * bg.a * (1.0 - self.a)) / a,
            g: (self.g * self.a + bg.g * bg.a * (1.0 - self.a)) / a,
            b: (self.b * self.a + bg.b * bg.a * (1.0 - self.a)) / a,
            a,
        }
    }
}

pub fn rgba_to_hex(c: Rgba) -> String {
    let [r, g, b, a] = c.to_u8();
    if a == 255 {
        format!("#{:02X}{:02X}{:02X}", r, g, b)
    } else {
        format!("#{:02X}{:02X}{:02X}{:02X}", r, g, b, a)
    }
}

pub fn parse_color(input: &str) -> Option<Rgba> {
    let s = input.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("none") || s.eq_ignore_ascii_case("transparent") {
        return Some(Rgba::TRANSPARENT);
    }
    if s.eq_ignore_ascii_case("white") {
        return Some(Rgba::WHITE);
    }
    if s.eq_ignore_ascii_case("black") {
        return Some(Rgba::BLACK);
    }
    if let Some(hex) = s.strip_prefix('#') {
        let bytes = hex.as_bytes();
        let parse_nib = |b: u8| -> Option<u8> {
            match b {
                b'0'..=b'9' => Some(b - b'0'),
                b'a'..=b'f' => Some(b - b'a' + 10),
                b'A'..=b'F' => Some(b - b'A' + 10),
                _ => None,
            }
        };
        let parse_pair = |a: u8, b: u8| -> Option<f32> {
            Some(((parse_nib(a)? << 4) | parse_nib(b)?) as f32 / 255.0)
        };
        return match bytes.len() {
            3 => {
                let r = parse_pair(bytes[0], bytes[0])?;
                let g = parse_pair(bytes[1], bytes[1])?;
                let b = parse_pair(bytes[2], bytes[2])?;
                Some(Rgba::new(r, g, b, 1.0))
            }
            4 => {
                let r = parse_pair(bytes[0], bytes[0])?;
                let g = parse_pair(bytes[1], bytes[1])?;
                let b = parse_pair(bytes[2], bytes[2])?;
                let a = parse_pair(bytes[3], bytes[3])?;
                Some(Rgba::new(r, g, b, a))
            }
            6 => {
                let r = parse_pair(bytes[0], bytes[1])?;
                let g = parse_pair(bytes[2], bytes[3])?;
                let b = parse_pair(bytes[4], bytes[5])?;
                Some(Rgba::new(r, g, b, 1.0))
            }
            8 => {
                let r = parse_pair(bytes[0], bytes[1])?;
                let g = parse_pair(bytes[2], bytes[3])?;
                let b = parse_pair(bytes[4], bytes[5])?;
                let a = parse_pair(bytes[6], bytes[7])?;
                Some(Rgba::new(r, g, b, a))
            }
            _ => None,
        };
    }
    let lower = s.to_ascii_lowercase();
    if let Some(inner) = lower
        .strip_prefix("rgba(")
        .or_else(|| lower.strip_prefix("rgb("))
        .and_then(|t| t.strip_suffix(')'))
    {
        let parts: Vec<&str> = inner
            .split(|c| c == ',' || c == '/' || c == ' ')
            .filter(|t| !t.is_empty())
            .collect();
        if parts.len() >= 3 {
            let ch = |t: &str| -> Option<f32> {
                if let Some(p) = t.strip_suffix('%') {
                    p.parse::<f32>().ok().map(|v| (v / 100.0).clamp(0.0, 1.0))
                } else {
                    t.parse::<f32>().ok().map(|v| (v / 255.0).clamp(0.0, 1.0))
                }
            };
            let r = ch(parts[0])?;
            let g = ch(parts[1])?;
            let b = ch(parts[2])?;
            let a = if parts.len() >= 4 {
                if let Some(p) = parts[3].strip_suffix('%') {
                    p.parse::<f32>().ok()?.clamp(0.0, 100.0) / 100.0
                } else {
                    parts[3].parse::<f32>().ok()?.clamp(0.0, 1.0)
                }
            } else {
                1.0
            };
            return Some(Rgba::new(r, g, b, a));
        }
    }
    None
}
