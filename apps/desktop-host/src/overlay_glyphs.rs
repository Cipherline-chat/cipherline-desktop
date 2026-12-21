//! The Windows taskbar overlay: which glyph, and its pixels — a line-for-line
//! port of `apps/desktop/electron/overlay-glyphs.ts` (pure; tested against the
//! TypeScript output byte for byte, `tests/fixtures/overlay-glyphs.json`).
//!
//! ONE glyph at a time: mention > deafened > muted > unread > none. The shapes
//! are lucide `AtSign` / `HeadphoneOff` / `MicOff` (ISC), flattened to
//! polylines and drawn as round-capped strokes with 4x4 supersampling.
use crate::host_i18n::{tr, trf};

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash)]
pub enum OverlayKind {
    Mention,
    Deafened,
    Muted,
    Unread,
    None,
}

pub struct OverlayInputs {
    pub in_call: bool,
    pub is_deafened: bool,
    pub is_muted: bool,
    pub has_mention: bool,
    pub unread_count: u64,
}

/// The glyph, and the accessible description Electron hands setOverlayIcon.
pub fn resolve_overlay(s: &OverlayInputs) -> (OverlayKind, String) {
    if s.has_mention {
        return (OverlayKind::Mention, tr("You were mentioned"));
    }
    if s.in_call && s.is_deafened {
        return (OverlayKind::Deafened, tr("Deafened"));
    }
    if s.in_call && s.is_muted {
        return (OverlayKind::Muted, tr("Muted"));
    }
    if s.unread_count > 0 {
        return (OverlayKind::Unread, trf("{count} unread", &[("count", &s.unread_count.to_string())]));
    }
    (OverlayKind::None, String::new())
}

type Rgb = [u8; 3];
struct Look {
    bg: Rgb,
    rim: Rgb,
    ink: Rgb,
}
fn look(kind: OverlayKind) -> Look {
    match kind {
        OverlayKind::Mention => Look { bg: [0xFF, 0x6B, 0x5E], rim: [0xB2, 0x3A, 0x30], ink: [0x3A, 0x0E, 0x0A] },
        _ => Look { bg: [0xDC, 0x26, 0x26], rim: [0x99, 0x1B, 0x1B], ink: [0xFF, 0xFF, 0xFF] },
    }
}
const UNREAD_FILL: Rgb = [240, 71, 71];

fn glyph_paths(kind: OverlayKind) -> &'static [&'static str] {
    match kind {
        OverlayKind::Mention => &["M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8Z", "M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"],
        OverlayKind::Deafened => &[
            "M21 14h-1.343",
            "M9.128 3.47A9 9 0 0 1 21 12v3.343",
            "m2 2 20 20",
            "M20.414 20.414A2 2 0 0 1 19 21h-1a2 2 0 0 1-2-2v-3",
            "M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 2.636-6.364",
        ],
        OverlayKind::Muted => &[
            "M12 19v3",
            "M15 9.34V5a3 3 0 0 0-5.68-1.33",
            "M16.95 16.95A7 7 0 0 1 5 12v-2",
            "M18.89 13.23A7 7 0 0 0 19 12v-2",
            "m2 2 20 20",
            "M9 9v3a3 3 0 0 0 5.12 2.12",
        ],
        _ => &[],
    }
}

type Pt = (f64, f64);

/// The JS tokenizer: `[a-zA-Z]|-?\d*\.?\d+(?:e-?\d+)?`.
fn tokenize(d: &str) -> Vec<String> {
    let re = regex::Regex::new(r"[a-zA-Z]|-?\d*\.?\d+(?:e-?\d+)?").unwrap();
    re.find_iter(d).map(|m| m.as_str().to_string()).collect()
}

/// Flatten an SVG path (M m L l H h V v A a Z z) to polylines.
pub fn flatten_path(d: &str) -> Vec<Vec<Pt>> {
    let tokens = tokenize(d);
    let mut out: Vec<Vec<Pt>> = Vec::new();
    let mut cur: Vec<Pt> = Vec::new();
    let (mut x, mut y, mut sx, mut sy) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
    let mut i = 0usize;
    let mut cmd = String::new();
    let is_alpha = |t: &str| t.len() == 1 && t.chars().all(|c| c.is_ascii_alphabetic());
    macro_rules! num {
        () => {{
            let v: f64 = tokens[i].parse().unwrap_or(f64::NAN);
            i += 1;
            v
        }};
    }
    let flush = |cur: &mut Vec<Pt>, out: &mut Vec<Vec<Pt>>| {
        if cur.len() > 1 {
            out.push(std::mem::take(cur));
        } else {
            cur.clear();
        }
    };
    while i < tokens.len() {
        if is_alpha(&tokens[i]) {
            cmd = tokens[i].clone();
            i += 1;
        }
        let rel = cmd == cmd.to_lowercase();
        match cmd.to_uppercase().as_str() {
            "M" => {
                flush(&mut cur, &mut out);
                let (nx, ny) = (num!(), num!());
                x = if rel { x + nx } else { nx };
                y = if rel { y + ny } else { ny };
                sx = x;
                sy = y;
                cur = vec![(x, y)];
                cmd = if rel { "l".into() } else { "L".into() };
            }
            "L" => {
                let (nx, ny) = (num!(), num!());
                x = if rel { x + nx } else { nx };
                y = if rel { y + ny } else { ny };
                cur.push((x, y));
            }
            "H" => {
                let nx = num!();
                x = if rel { x + nx } else { nx };
                cur.push((x, y));
            }
            "V" => {
                let ny = num!();
                y = if rel { y + ny } else { ny };
                cur.push((x, y));
            }
            "A" => {
                let (rx0, ry0, rot, large, sweep) = (num!(), num!(), num!(), num!(), num!());
                let (nx, ny) = (num!(), num!());
                let (ex, ey) = if rel { (x + nx, y + ny) } else { (nx, ny) };
                cur.extend(arc_points(x, y, rx0, ry0, rot, large != 0.0, sweep != 0.0, ex, ey));
                x = ex;
                y = ey;
            }
            "Z" => {
                cur.push((sx, sy));
                x = sx;
                y = sy;
                flush(&mut cur, &mut out);
            }
            _ => panic!("overlay-glyphs: unsupported path command {cmd:?}"),
        }
    }
    flush(&mut cur, &mut out);
    out
}

/// SVG arc (endpoint form) → points along it, excluding the start point.
#[allow(clippy::too_many_arguments)]
fn arc_points(x1: f64, y1: f64, rx: f64, ry: f64, rot_deg: f64, large: bool, sweep: bool, x2: f64, y2: f64) -> Vec<Pt> {
    use std::f64::consts::PI;
    if x1 == x2 && y1 == y2 {
        return vec![];
    }
    let (mut rx, mut ry) = (rx.abs(), ry.abs());
    if rx == 0.0 || ry == 0.0 {
        return vec![(x2, y2)];
    }
    let phi = rot_deg * PI / 180.0;
    let (cp, sp) = (phi.cos(), phi.sin());
    let (dx, dy) = ((x1 - x2) / 2.0, (y1 - y2) / 2.0);
    let (x1p, y1p) = (cp * dx + sp * dy, -sp * dx + cp * dy);
    let lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if lam > 1.0 {
        let s = lam.sqrt();
        rx *= s;
        ry *= s;
    }
    let num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    let den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
    let co = (if large == sweep { -1.0 } else { 1.0 }) * (num / den).max(0.0).sqrt();
    let (cxp, cyp) = ((co * rx * y1p) / ry, (-co * ry * x1p) / rx);
    let cx = cp * cxp - sp * cyp + (x1 + x2) / 2.0;
    let cy = sp * cxp + cp * cyp + (y1 + y2) / 2.0;
    let ang = |ux: f64, uy: f64, vx: f64, vy: f64| (ux * vy - uy * vx).atan2(ux * vx + uy * vy);
    let t1 = ang(1.0, 0.0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let mut dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if !sweep && dt > 0.0 {
        dt -= 2.0 * PI;
    } else if sweep && dt < 0.0 {
        dt += 2.0 * PI;
    }
    let steps = 4usize.max((dt.abs() / (PI / 24.0)).ceil() as usize);
    let mut pts: Vec<Pt> = (1..=steps)
        .map(|k| {
            let t = t1 + (dt * k as f64) / steps as f64;
            let (ex, ey) = (rx * t.cos(), ry * t.sin());
            (cp * ex - sp * ey + cx, sp * ex + cp * ey + cy)
        })
        .collect();
    let n = pts.len();
    pts[n - 1] = (x2, y2);
    pts
}

const SS: usize = 4;

fn dist_to_segment(px: f64, py: f64, a: Pt, b: Pt) -> f64 {
    let (vx, vy) = (b.0 - a.0, b.1 - a.1);
    let (wx, wy) = (px - a.0, py - a.1);
    let len2 = vx * vx + vy * vy;
    let t = if len2 == 0.0 { 0.0 } else { ((wx * vx + wy * vy) / len2).clamp(0.0, 1.0) };
    let (dx, dy) = (px - (a.0 + t * vx), py - (a.1 + t * vy));
    (dx * dx + dy * dy).sqrt()
}

fn glyph_segments(kind: OverlayKind, size: usize) -> (Vec<(Pt, Pt)>, f64) {
    let size_f = size as f64;
    let bx = size_f * 0.8;
    let scale = bx / 24.0;
    let off = (size_f - bx) / 2.0;
    let stroke_units = if size >= 24 { 2.2 } else { 2.7 };
    let mut segs = Vec::new();
    for d in glyph_paths(kind) {
        for poly in flatten_path(d) {
            for k in 1..poly.len() {
                segs.push((
                    (off + poly[k - 1].0 * scale, off + poly[k - 1].1 * scale),
                    (off + poly[k].0 * scale, off + poly[k].1 * scale),
                ));
            }
        }
    }
    (segs, (stroke_units * scale) / 2.0)
}

/// JS `Math.round` (halves toward +inf), for byte-identical output.
fn js_round(v: f64) -> u8 {
    (v + 0.5).floor().clamp(0.0, 255.0) as u8
}

/// RGBA pixels (size*size*4) for a glyph overlay: disc + rim + glyph.
pub fn rasterize_glyph(kind: OverlayKind, size: usize) -> Vec<u8> {
    let lk = look(kind);
    let (segs, half) = glyph_segments(kind, size);
    let size_f = size as f64;
    let c = size_f / 2.0;
    let r = size_f / 2.0 - (size_f / 64.0).max(0.5);
    let rim = (size_f / 32.0).max(1.0);
    let mut px = vec![0u8; size * size * 4];
    let n = (SS * SS) as f64;
    for y in 0..size {
        for x in 0..size {
            let (mut cover, mut sr, mut sg, mut sb) = (0u32, 0u32, 0u32, 0u32);
            for sy in 0..SS {
                for sx in 0..SS {
                    let fx = x as f64 + (sx as f64 + 0.5) / SS as f64;
                    let fy = y as f64 + (sy as f64 + 0.5) / SS as f64;
                    let dist = (fx - c).hypot(fy - c);
                    if dist > r {
                        continue;
                    }
                    cover += 1;
                    let mut col = if dist > r - rim { lk.rim } else { lk.bg };
                    if dist <= r - rim * 0.5 && segs.iter().any(|(a, b)| dist_to_segment(fx, fy, *a, *b) <= half) {
                        col = lk.ink;
                    }
                    sr += col[0] as u32;
                    sg += col[1] as u32;
                    sb += col[2] as u32;
                }
            }
            let o = (y * size + x) * 4;
            if cover > 0 {
                let cf = cover as f64;
                px[o] = js_round(sr as f64 / cf);
                px[o + 1] = js_round(sg as f64 / cf);
                px[o + 2] = js_round(sb as f64 / cf);
                px[o + 3] = js_round((cf / n) * 255.0);
            }
        }
    }
    px
}

/// Anti-aliased solid disc (the unread dot).
pub fn rasterize_disc(size: usize, r: f64, fill: Rgb) -> Vec<u8> {
    let mut px = vec![0u8; size * size * 4];
    let c = size as f64 / 2.0;
    for y in 0..size {
        for x in 0..size {
            let dist = (x as f64 - c + 0.5).hypot(y as f64 - c + 0.5);
            let alpha = if dist <= r - 0.5 {
                255
            } else if dist < r + 0.5 {
                js_round((r + 0.5 - dist) * 255.0)
            } else {
                0
            };
            let o = (y * size + x) * 4;
            if alpha > 0 {
                px[o..o + 4].copy_from_slice(&[fill[0], fill[1], fill[2], alpha]);
            }
        }
    }
    px
}

pub const OVERLAY_SIZE: usize = 32;
pub const UNREAD_SIZE: usize = 20;

/// (size, RGBA) for a non-`None` kind at its production size.
pub fn overlay_rgba(kind: OverlayKind) -> Option<(usize, Vec<u8>)> {
    match kind {
        OverlayKind::None => None,
        OverlayKind::Unread => Some((UNREAD_SIZE, rasterize_disc(UNREAD_SIZE, UNREAD_SIZE as f64 * 0.475, UNREAD_FILL))),
        k => Some((OVERLAY_SIZE, rasterize_glyph(k, OVERLAY_SIZE))),
    }
}

/// Electron tray tooltip (tray.ts resolveTip), with this app's name.
pub fn tray_tip(name: &str, in_call: bool, speaking: bool, muted: bool, deafened: bool, unread: u64) -> String {
    if in_call {
        return format!(
            "{name} · {}",
            if deafened {
                tr("Deafened")
            } else if muted {
                tr("Muted")
            } else if speaking {
                tr("Speaking")
            } else {
                tr("In a call")
            }
        );
    }
    if unread > 0 {
        format!("{name} · {}", trf("{count} unread", &[("count", &unread.to_string())]))
    } else {
        name.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn priority_matches_electron() {
        let i = |m, c, d, mu, u| OverlayInputs { has_mention: m, in_call: c, is_deafened: d, is_muted: mu, unread_count: u };
        assert_eq!(resolve_overlay(&i(true, true, true, true, 3)).0, OverlayKind::Mention);
        assert_eq!(resolve_overlay(&i(false, true, true, true, 3)).0, OverlayKind::Deafened);
        assert_eq!(resolve_overlay(&i(false, true, false, true, 3)).0, OverlayKind::Muted);
        assert_eq!(resolve_overlay(&i(false, false, true, true, 3)), (OverlayKind::Unread, "3 unread".into()));
        assert_eq!(resolve_overlay(&i(false, false, false, false, 0)).0, OverlayKind::None);
    }

    /// Byte-identical to the TypeScript rasteriser (fixture written by
    /// tools/overlay-glyph-fixture.mjs from electron/overlay-glyphs.ts).
    #[test]
    fn pixels_match_electron() {
        let fx: serde_json::Value = serde_json::from_str(include_str!("../tests/fixtures/overlay-glyphs.json")).unwrap();
        for (name, kind) in [("mention", OverlayKind::Mention), ("deafened", OverlayKind::Deafened), ("muted", OverlayKind::Muted), ("unread", OverlayKind::Unread)] {
            let (size, px) = overlay_rgba(kind).unwrap();
            let want = fx[name].as_str().unwrap();
            assert_eq!(size * size * 4 * 2, want.len(), "{name} size");
            let got: String = px.iter().map(|b| format!("{b:02x}")).collect();
            assert!(got == want, "{name}: pixels differ from electron/overlay-glyphs.ts");
        }
        // 16 px (heavier stroke branch) too.
        let got: String = rasterize_glyph(OverlayKind::Muted, 16).iter().map(|b| format!("{b:02x}")).collect();
        assert!(got == fx["muted16"].as_str().unwrap(), "muted16 differs");
    }

    #[test]
    fn tooltip_matches_electron() {
        assert_eq!(tray_tip("Cipherline", true, true, true, true, 2), "Cipherline · Deafened");
        assert_eq!(tray_tip("Cipherline", true, true, false, false, 2), "Cipherline · Speaking");
        assert_eq!(tray_tip("Cipherline", true, false, false, false, 2), "Cipherline · In a call");
        assert_eq!(tray_tip("Cipherline", false, false, false, false, 2), "Cipherline · 2 unread");
        assert_eq!(tray_tip("Cipherline", false, false, false, false, 0), "Cipherline");
    }
}
