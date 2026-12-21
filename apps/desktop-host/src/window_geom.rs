//! Main-window geometry rules — Electron's loadWindowState (main.ts), pure.
//! The Tauri glue (read/write, events) is in the shell's window_state.rs.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    pub width: f64,
    pub height: f64,
    pub is_maximized: bool,
    /// The restored window's OUTER rectangle `[x, y, w, h]` in PHYSICAL px (Windows virtual-desktop
    /// coordinates). Logical x/y alone cannot place a window on a desk whose monitors have different
    /// scales (a 150 % laptop next to a 100 % monitor): each monitor's logical origin is divided by its own
    /// scale, but the window is created on the primary and converts with the primary's, so it opened in
    /// the wrong place or off every screen. Electron's DIP screen coordinates never had this. Optional:
    /// files written before it still restore with x/y.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phys: Option<[i32; 4]>,
}

/// First launch: 1280x720 (Discord's first-launch size), centred.
pub const DEFAULT: WindowState = WindowState { x: None, y: None, width: 1280.0, height: 720.0, is_maximized: false, phys: None };

/// Validate a saved `window-state.json` against the connected displays' work
/// areas `(x, y, w, h)`, logical px: a size under 800x560 falls back to the
/// default, and a position is kept only while at least 100x100 of the window
/// is on some work area (else centred). Anything unreadable = DEFAULT.
pub fn parse_state(raw: &str, work_areas: &[(f64, f64, f64, f64)]) -> WindowState {
    let Ok(saved) = serde_json::from_str::<serde_json::Value>(raw) else { return DEFAULT };
    let num = |k: &str| saved.get(k).and_then(serde_json::Value::as_f64).filter(|v| v.is_finite());
    let width = num("width").filter(|w| *w >= 800.0).unwrap_or(DEFAULT.width);
    let height = num("height").filter(|h| *h >= 560.0).unwrap_or(DEFAULT.height);
    let is_maximized = saved.get("isMaximized").and_then(serde_json::Value::as_bool).unwrap_or(false);
    // Carried through as saved (validated against the screens by `physical_position`), so the caller knows a
    // physical rectangle exists and never falls back to the logical x/y for a file that has one.
    let phys = saved.get("phys").and_then(|v| serde_json::from_value::<[i32; 4]>(v.clone()).ok());
    if let (Some(x), Some(y)) = (num("x"), num("y")) {
        let on_screen = work_areas.iter().any(|&(dx, dy, dw, dh)| x + width > dx + 100.0 && x < dx + dw - 100.0 && y + height > dy + 100.0 && y < dy + dh - 100.0);
        if on_screen {
            return WindowState { x: Some(x), y: Some(y), width, height, is_maximized, phys };
        }
    }
    WindowState { x: None, y: None, width, height, is_maximized, phys }
}

/// Where to put the window, in physical px, from the saved `phys` rectangle: kept only while at least
/// 100x100 physical px of it is on a connected display's work area (physical `(x, y, w, h)`), the same rule
/// as `parse_state`. None = no physical rectangle saved, or it is off every screen now.
pub fn physical_position(raw: &str, phys_work_areas: &[(f64, f64, f64, f64)]) -> Option<(i32, i32)> {
    let saved: serde_json::Value = serde_json::from_str(raw).ok()?;
    let a = saved.get("phys")?.as_array()?;
    if a.len() != 4 {
        return None;
    }
    let v: Vec<f64> = a.iter().filter_map(|n| n.as_i64()).map(|n| n as f64).collect();
    if v.len() != 4 || v[2] < 100.0 || v[3] < 100.0 || v.iter().any(|n| n.abs() > 1_000_000.0) {
        return None;
    }
    let (x, y, w, h) = (v[0], v[1], v[2], v[3]);
    let on_screen = phys_work_areas.iter().any(|&(dx, dy, dw, dh)| x + w > dx + 100.0 && x < dx + dw - 100.0 && y + h > dy + 100.0 && y < dy + dh - 100.0);
    on_screen.then_some((x as i32, y as i32))
}

/// Physical-pixel check of where the window really landed: true when its top bar (the drag
/// area, `bar` px tall) shows at least 120 x `bar/2` px on some work area `(x, y, w, h)`, so the
/// user can always grab it. The saved position is checked in logical px before placing, but
/// logical px are per-display on Windows (mixed DPI, an unplugged or re-arranged display), so
/// the result is checked again here in one coordinate space.
pub fn title_bar_reachable(win: (i32, i32, i32, i32), bar: i32, work_areas: &[(i32, i32, i32, i32)]) -> bool {
    let (x, y, w, _) = win;
    let bar = bar.max(2);
    work_areas.iter().any(|&(ax, ay, aw, ah)| {
        let ox = (x + w).min(ax + aw) - x.max(ax);
        let oy = (y + bar).min(ay + ah) - y.max(ay);
        ox >= 120 && oy >= bar / 2
    })
}

/// Where to put a window of `size` that is not reachable: centred on `work` (physical px), shrunk
/// to fit it when it is larger.
pub fn centred_in(size: (i32, i32), work: (i32, i32, i32, i32)) -> (i32, i32, i32, i32) {
    let (ax, ay, aw, ah) = work;
    let w = size.0.min(aw).max(1);
    let h = size.1.min(ah).max(1);
    (ax + (aw - w) / 2, ay + (ah - h) / 2, w, h)
}

/// When a new minimum window size (logical px) may be handed to the window.
///
/// tao's `set_min_inner_size` (Tauri `set_min_size`) re-applies the window's current size so
/// Windows re-checks the bounds, and that resize clears the maximized state (ShowWindow
/// SW_RESTORE). So a minimum set while the window is maximized, fullscreen or minimized un-maximizes
/// it: maximize, Win+Up, a title-bar double-click or snap-to-top all bounced straight back
/// (owner report 2026-12-11). A new minimum is therefore held while the window is in one of those
/// states and applied once it is a normal window again (Electron's setMinimumSize never touches
/// a maximized window; the minimum only matters for a window the user can resize).
#[derive(Default, Debug, PartialEq)]
pub struct MinSizeGate {
    pending: Option<(u32, u32)>,
}

impl MinSizeGate {
    pub const EMPTY: Self = Self { pending: None };

    /// A new minimum. `normal` = not maximized, fullscreen or minimized. Returns the size to apply
    /// now, or None when it is held for later.
    pub fn request(&mut self, size: (u32, u32), normal: bool) -> Option<(u32, u32)> {
        if normal {
            self.pending = None;
            Some(size)
        } else {
            self.pending = Some(size);
            None
        }
    }

    /// The window changed size or state: the held minimum, once it is a normal window again.
    pub fn on_state_change(&mut self, normal: bool) -> Option<(u32, u32)> {
        if normal {
            self.pending.take()
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn min_size_applies_at_once_on_a_normal_window() {
        let mut g = MinSizeGate::default();
        assert_eq!(g.request((1000, 720), true), Some((1000, 720)));
        assert_eq!(g.on_state_change(true), None);
    }

    #[test]
    fn min_size_waits_while_maximized_then_applies_once_on_restore() {
        let mut g = MinSizeGate::default();
        // maximized: never touch the window (that is what un-maximized it)
        assert_eq!(g.request((1250, 900), false), None);
        // still maximized after another resize event: still held
        assert_eq!(g.on_state_change(false), None);
        // a newer value replaces the held one
        assert_eq!(g.request((1100, 800), false), None);
        // restored: the latest minimum, once
        assert_eq!(g.on_state_change(true), Some((1100, 800)));
        assert_eq!(g.on_state_change(true), None);
    }

    #[test]
    fn a_minimum_applied_on_a_normal_window_drops_a_held_one() {
        let mut g = MinSizeGate::default();
        assert_eq!(g.request((1250, 900), false), None);
        assert_eq!(g.request((1000, 720), true), Some((1000, 720)));
        assert_eq!(g.on_state_change(true), None);
    }

    const WA: (i32, i32, i32, i32) = (0, 0, 1920, 1040);
    const WB: (i32, i32, i32, i32) = (1920, 0, 2560, 1400);

    #[test]
    fn title_bar_on_a_display_is_reachable() {
        assert!(title_bar_reachable((100, 100, 1280, 720), 48, &[WA]));
        assert!(title_bar_reachable((2000, 50, 1280, 720), 48, &[WA, WB]));
        // mostly off the right edge but 200 px of the bar still on screen
        assert!(title_bar_reachable((1720, 0, 1280, 720), 48, &[WA]));
    }

    #[test]
    fn window_on_an_unplugged_display_is_not_reachable() {
        // was on the second display, which is gone
        assert!(!title_bar_reachable((2000, 50, 1280, 720), 48, &[WA]));
        // only 100 px of the bar showing: not enough to grab
        assert!(!title_bar_reachable((1820, 0, 1280, 720), 48, &[WA]));
        // body on screen but the bar above the top edge: cannot be dragged back
        assert!(!title_bar_reachable((100, -40, 1280, 720), 48, &[WA]));
        // nothing connected
        assert!(!title_bar_reachable((0, 0, 1280, 720), 48, &[]));
    }

    #[test]
    fn centred_and_shrunk_to_fit() {
        assert_eq!(centred_in((1280, 720), WA), (320, 160, 1280, 720));
        assert_eq!(centred_in((3000, 2000), WA), (0, 0, 1920, 1040));
        assert_eq!(centred_in((1280, 720), WB), (1920 + 640, 340, 1280, 720));
    }
    const SCREEN: (f64, f64, f64, f64) = (0.0, 0.0, 1280.0, 752.0);

    #[test]
    fn unreadable_is_default() {
        assert_eq!(parse_state("not json", &[SCREEN]), DEFAULT);
        assert_eq!(parse_state("{}", &[SCREEN]), DEFAULT);
    }

    #[test]
    fn on_screen_position_kept_with_size_and_maximised() {
        let s = parse_state(r#"{"x":100,"y":50,"width":1100,"height":700,"isMaximized":true}"#, &[SCREEN]);
        assert_eq!(s, WindowState { x: Some(100.0), y: Some(50.0), width: 1100.0, height: 700.0, is_maximized: true, phys: None });
    }

    #[test]
    fn mixed_dpi_desk_restores_by_physical_rectangle() {
        // 4K laptop at 150 % (primary, physical 0..3840) + a 1080p monitor at 100 % to its right (3840..5760).
        let phys = [(0.0, 0.0, 3840.0, 2100.0), (3840.0, 0.0, 1920.0, 1040.0)];
        // A window on the right monitor.
        let raw = r#"{"x":4000,"y":50,"width":1100,"height":700,"isMaximized":false,"phys":[4000,50,1100,700]}"#;
        assert_eq!(physical_position(raw, &phys), Some((4000, 50)));
        // The monitor is unplugged: off every screen, so the window is centred instead.
        assert_eq!(physical_position(raw, &phys[..1]), None);
        // An older file without the rectangle: None, the logical x/y path decides as before.
        assert_eq!(physical_position(r#"{"x":10,"y":10,"width":1100,"height":700}"#, &phys), None);
        // Junk is refused, never coerced.
        assert_eq!(physical_position(r#"{"phys":[1,2,3]}"#, &phys), None);
        assert_eq!(physical_position(r#"{"phys":[10,10,"a",700]}"#, &phys), None);
        assert_eq!(physical_position(r#"{"phys":[10,10,50,700]}"#, &phys), None);
        assert_eq!(physical_position("nope", &phys), None);
    }

    #[test]
    fn phys_round_trips_and_old_files_still_parse() {
        let st = WindowState { x: Some(1.0), y: Some(2.0), width: 1100.0, height: 700.0, is_maximized: false, phys: Some([-1920, 0, 1650, 1050]) };
        let j = serde_json::to_string(&st).unwrap();
        assert!(j.contains(r#""phys":[-1920,0,1650,1050]"#));
        assert_eq!(physical_position(&j, &[(-1920.0, 0.0, 1920.0, 1040.0)]), Some((-1920, 0)));
        let old = WindowState { phys: None, ..st };
        assert!(!serde_json::to_string(&old).unwrap().contains("phys"));
    }

    #[test]
    fn too_small_size_falls_back() {
        let s = parse_state(r#"{"x":0,"y":0,"width":799,"height":559}"#, &[SCREEN]);
        assert_eq!((s.width, s.height), (1280.0, 720.0));
    }

    #[test]
    fn off_screen_is_centred_boundaries() {
        // Exactly 100 px visible on the right edge: NOT enough (strict >), centred.
        let s = parse_state(r#"{"x":1180,"y":0,"width":1000,"height":720}"#, &[SCREEN]);
        assert_eq!((s.x, s.y), (None, None));
        // 101 px visible: kept.
        let s = parse_state(r#"{"x":1179,"y":0,"width":1000,"height":720}"#, &[SCREEN]);
        assert_eq!(s.x, Some(1179.0));
        // A monitor that was unplugged: no work area -> centred.
        let s = parse_state(r#"{"x":-1500,"y":0,"width":1000,"height":720}"#, &[SCREEN]);
        assert_eq!(s.x, None);
        // ...but on a second display to the left it is kept.
        let s = parse_state(r#"{"x":-1500,"y":0,"width":1000,"height":720}"#, &[SCREEN, (-1920.0, 0.0, 1920.0, 1040.0)]);
        assert_eq!(s.x, Some(-1500.0));
    }
}
