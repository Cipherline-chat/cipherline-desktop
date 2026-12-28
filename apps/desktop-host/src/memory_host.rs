//! Lower WebView2's memory while nobody is looking (no Electron counterpart: Chromium-in-Electron has no such switch).
//!
//! When the main window has been hidden to the tray or minimized for `HIDDEN_FOR`, and there is no share, camera or
//! own-device transfer running, WebView2's memory target goes to LOW. A call on its own does not hold it at NORMAL
//! (owner 2026-11-28): with the window out of sight a call is audio out and microphone in, both of which run in the
//! audio thread and the socket, not in anything LOW trims; video tiles already stop decoding while hidden
//! (useDocumentHidden). Our own share and camera keep NORMAL because their encoders run in the renderer
//! (`ICoreWebView2_19::MemoryUsageTargetLevel`): the browser trims caches and the renderer releases what it can.
//! Script keeps running (the socket, message polling, notifications and ringing are unaffected); only the window's
//! next paint after coming back may re-decode an image or two. It returns to NORMAL the moment the window is shown
//! or any media starts. Nothing here suspends the page (`TrySuspend` would stop its timers and its socket).
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::AppHandle;

/// 15 s, not 60 (owner 2026-12-10, docs/plans/next-ram-diet.md): long enough that a quick minimise-and-back never
/// pays a re-decode, short enough that a window sent to the tray gives its caches back almost at once.
const HIDDEN_FOR: Duration = Duration::from_secs(15);
const TICK: Duration = Duration::from_secs(5);

static IN_CALL: AtomicBool = AtomicBool::new(false);
static SHARING: AtomicBool = AtomicBool::new(false);
static CAMERA: AtomicBool = AtomicBool::new(false);
static TRANSFER: AtomicBool = AtomicBool::new(false);
/// The target currently applied.
static LOW: AtomicBool = AtomicBool::new(false);

pub fn note_call(on: bool) {
    IN_CALL.store(on, Ordering::SeqCst);
}
pub fn note_share(on: bool) {
    SHARING.store(on, Ordering::SeqCst);
}
pub fn note_camera(on: bool) {
    CAMERA.store(on, Ordering::SeqCst);
}
pub fn note_transfer(on: bool) {
    TRANSFER.store(on, Ordering::SeqCst);
}

/// What keeps the renderer at full speed even out of sight: our own share or camera (encoded in the renderer) and an
/// own-device transfer. A call alone is not on this list (see the top of this file); `IN_CALL` is kept for the log.
fn media_live() -> bool {
    SHARING.load(Ordering::SeqCst) || CAMERA.load(Ordering::SeqCst) || TRANSFER.load(Ordering::SeqCst)
        // The call window is drawn by this renderer: with the app minimized it still shows the videos.
        || crate::call_popout_host::is_open()
}

/// The decision, on its own so it is unit-tested: LOW only after the window has been out of sight for `HIDDEN_FOR` and
/// while nothing live needs the renderer at full speed.
pub fn want_low(hidden_since: Option<Instant>, now: Instant, media: bool) -> bool {
    !media && hidden_since.is_some_and(|t| now.saturating_duration_since(t) >= HIDDEN_FOR)
}

pub fn spawn(app: AppHandle) {
    let _ = std::thread::Builder::new().name("cl-memory".into()).spawn(move || {
        let mut hidden_since: Option<Instant> = None;
        loop {
            std::thread::sleep(TICK);
            let Some(w) = crate::main_window(&app) else { continue };
            let hidden = !w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false);
            let now = Instant::now();
            hidden_since = if hidden { hidden_since.or(Some(now)) } else { None };
            let want = want_low(hidden_since, now, media_live());
            if want != LOW.load(Ordering::SeqCst) && apply(&w, want) {
                LOW.store(want, Ordering::SeqCst);
                cl_host::hlog!("memory: webview target {}{}", if want { "low" } else { "normal" }, if IN_CALL.load(Ordering::SeqCst) { " (in a call)" } else { "" });
                crate::perf_host::event("memory:target", 0.0, Some(if want { "low" } else { "normal" }));
            }
        }
    });
}

/// Restores NORMAL at once (window shown, media started) without waiting for the next tick. Never blocks: it may be
/// called on the UI thread, where `with_webview` runs.
pub fn wake(app: &AppHandle) {
    if !LOW.load(Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Some(w) = crate::main_window(&app) {
            if apply(&w, false) {
                LOW.store(false, Ordering::SeqCst);
                cl_host::hlog!("memory: webview target normal");
            }
        }
    });
}

#[cfg(windows)]
fn apply(w: &tauri::WebviewWindow, low: bool) -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    let ok = w
        .with_webview(move |wv| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::*;
            let r = wv.controller().CoreWebView2().ok().and_then(|c| windows::core::Interface::cast::<ICoreWebView2_19>(&c).ok()).is_some_and(|c| {
                c.SetMemoryUsageTargetLevel(if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL }).is_ok()
            });
            let _ = tx.send(r);
        })
        .is_ok();
    ok && rx.recv_timeout(Duration::from_secs(2)).unwrap_or(false)
}

#[cfg(not(windows))]
fn apply(_w: &tauri::WebviewWindow, _low: bool) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn low_only_after_15_s_out_of_sight_and_never_with_media() {
        let t0 = Instant::now();
        assert!(!want_low(None, t0, false));
        assert!(!want_low(Some(t0), t0 + Duration::from_secs(14), false));
        assert!(want_low(Some(t0), t0 + Duration::from_secs(15), false));
        assert!(!want_low(Some(t0), t0 + Duration::from_secs(600), true));
    }
}
