//! Main-window geometry across launches — Electron's loadWindowState /
//! saveWindowState (main.ts): `<profile>/window-state.json` `{x, y, width,
//! height, isMaximized}` in logical px. First launch is 1280x720 centred
//! (Discord's first-launch size); a saved position is used only while at least
//! 100x100 of the window is still on a connected display's work area, else the
//! window is centred. Saved 600 ms after the last move/resize and at once on
//! close; the size remembered is the RESTORED one, so closing maximised keeps
//! a sensible un-maximised size.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Monitor, WebviewWindow};

use cl_host::window_geom::{centred_in, parse_state, physical_position, title_bar_reachable, WindowState, DEFAULT};

static FILE: Mutex<Option<PathBuf>> = Mutex::new(None);
/// The last restored (not maximised / minimised) bounds seen, logical px.
static NORMAL: Mutex<Option<(f64, f64, f64, f64)>> = Mutex::new(None);
/// The same bounds in physical px (outer position + inner size), for mixed-DPI desks (window_geom `phys`).
static NORMAL_PHYS: Mutex<Option<[i32; 4]>> = Mutex::new(None);
static GEN: AtomicU64 = AtomicU64::new(0);
static PENDING: AtomicBool = AtomicBool::new(false);

fn file(profile: &Path) -> PathBuf {
    profile.join("window-state.json")
}

/// Work areas as (x, y, w, h) in logical px.
fn work_areas(monitors: &[Monitor]) -> Vec<(f64, f64, f64, f64)> {
    monitors
        .iter()
        .map(|m| {
            let s = m.scale_factor().max(0.1);
            let wa = m.work_area();
            (wa.position.x as f64 / s, wa.position.y as f64 / s, wa.size.width as f64 / s, wa.size.height as f64 / s)
        })
        .collect()
}

/// Work areas as (x, y, w, h) in physical px (Windows virtual-desktop coordinates).
fn phys_work_areas(monitors: &[Monitor]) -> Vec<(f64, f64, f64, f64)> {
    monitors
        .iter()
        .map(|m| {
            let wa = m.work_area();
            (wa.position.x as f64, wa.position.y as f64, wa.size.width as f64, wa.size.height as f64)
        })
        .collect()
}

/// The saved state, validated exactly like main.ts loadWindowState, plus where to put the window in
/// physical px when the file has a physical rectangle that is still on a screen (see window_geom `phys`).
pub fn load(profile: &Path, monitors: &[Monitor]) -> (WindowState, Option<(i32, i32)>) {
    *FILE.lock().unwrap() = Some(file(profile));
    match std::fs::read_to_string(file(profile)) {
        Ok(raw) => (parse_state(&raw, &work_areas(monitors)), physical_position(&raw, &phys_work_areas(monitors))),
        Err(_) => (DEFAULT, None),
    }
}

fn note_normal(w: &WebviewWindow) {
    if w.is_maximized().unwrap_or(false) || w.is_minimized().unwrap_or(false) || w.is_fullscreen().unwrap_or(false) {
        return;
    }
    let s = w.scale_factor().unwrap_or(1.0).max(0.1);
    if let (Ok(p), Ok(z)) = (w.outer_position(), w.inner_size()) {
        *NORMAL.lock().unwrap() = Some((p.x as f64 / s, p.y as f64 / s, z.width as f64 / s, z.height as f64 / s));
        *NORMAL_PHYS.lock().unwrap() = Some([p.x, p.y, z.width as i32, z.height as i32]);
    }
}

/// Never persist the fullscreen size as the window's own: skip while a page's fullscreen request is
/// active (until the exact restore has run) and while the window is fullscreen for any reason.
fn blocked(w: &WebviewWindow) -> bool {
    !cl_host::html_fullscreen::may_persist_window_state(cl_host::html_fullscreen::active(), w.is_fullscreen().unwrap_or(false))
}

pub fn save_now(w: &WebviewWindow) {
    if blocked(w) {
        return;
    }
    note_normal(w);
    let Some(path) = FILE.lock().unwrap().clone() else { return };
    let Some((x, y, width, height)) = *NORMAL.lock().unwrap() else { return };
    let st = WindowState { x: Some(x.round()), y: Some(y.round()), width: width.round(), height: height.round(), is_maximized: w.is_maximized().unwrap_or(false), phys: *NORMAL_PHYS.lock().unwrap() };
    if let Ok(j) = serde_json::to_string(&st) {
        let _ = std::fs::write(path, j);
    }
}

/// Move/resize: remember the restored bounds now, write 600 ms after the last one.
pub fn changed(w: &WebviewWindow) {
    if blocked(w) {
        return;
    }
    note_normal(w);
    GEN.fetch_add(1, Ordering::SeqCst);
    // One timer for a whole drag (Windows reports every step of it), not a thread per step.
    if PENDING.swap(true, Ordering::SeqCst) {
        return;
    }
    let w = w.clone();
    std::thread::spawn(move || {
        let mut seen = GEN.load(Ordering::SeqCst);
        loop {
            std::thread::sleep(Duration::from_millis(600));
            let now = GEN.load(Ordering::SeqCst);
            if now == seen {
                break;
            }
            seen = now;
        }
        PENDING.store(false, Ordering::SeqCst);
        save_now(&w);
    });
}

/// The renderer's top bar (the drag area) in logical px: what must stay on a display.
const TOP_BAR: f64 = 48.0;

/// Never leave the window where it cannot be reached (owner report 2026-12-11: it reopened off
/// his monitor). Checked in PHYSICAL px against the displays connected NOW, after the saved
/// position is applied and whenever the window is shown again: a display unplugged, re-arranged
/// or set to another resolution / scale since the position was saved. When the top bar is not on
/// any display, the window is centred on the primary display (shrunk to fit it).
pub fn ensure_on_screen(w: &WebviewWindow) {
    let monitors = w.available_monitors().unwrap_or_default();
    let areas: Vec<(i32, i32, i32, i32)> = monitors
        .iter()
        .map(|m| {
            let wa = m.work_area();
            (wa.position.x, wa.position.y, wa.size.width as i32, wa.size.height as i32)
        })
        .collect();
    if areas.is_empty() {
        return;
    }
    let (Ok(p), Ok(sz)) = (w.outer_position(), w.outer_size()) else { return };
    let bar = (TOP_BAR * w.scale_factor().unwrap_or(1.0)).round() as i32;
    let rect = (p.x, p.y, sz.width as i32, sz.height as i32);
    if title_bar_reachable(rect, bar, &areas) {
        return;
    }
    let primary = w.primary_monitor().ok().flatten().map(|m| {
        let wa = m.work_area();
        (wa.position.x, wa.position.y, wa.size.width as i32, wa.size.height as i32)
    });
    let target = primary.filter(|a| areas.contains(a)).unwrap_or(areas[0]);
    let maximized = w.is_maximized().unwrap_or(false);
    if maximized {
        let _ = w.unmaximize();
    }
    let (x, y, nw, nh) = centred_in((rect.2, rect.3), target);
    cl_host::hlog!("window: top bar was off every display at {rect:?}; moved to {:?}", (x, y, nw, nh));
    if (nw, nh) != (rect.2, rect.3) {
        // outer → inner: the frameless window's outer and inner differ only by its shadow offsets
        if let Ok(inner) = w.inner_size() {
            let iw = (inner.width as i32 - (rect.2 - nw)).max(1) as u32;
            let ih = (inner.height as i32 - (rect.3 - nh)).max(1) as u32;
            let _ = w.set_size(tauri::PhysicalSize::new(iw, ih));
        }
    }
    let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
    if maximized {
        let _ = w.maximize();
    }
    note_normal(w);
}

/// Seed the restored bounds once the window exists (a first launch that is
/// closed without ever moving still saves where it was).
pub fn seed(w: &WebviewWindow) {
    note_normal(w);
}
