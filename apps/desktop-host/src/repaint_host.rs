//! Makes the main window's WebView2 draw again after it was out of sight or the PC slept.
//!
//! Windows users got a blank white box when bringing the app back from the tray or minimized, often after
//! waking from sleep: the page is alive but WebView2 is not presenting it. Nothing tells us that happened, so
//! at those moments the controller is switched invisible and visible again (WebView2 rebuilds what it shows).
//! The switch is instant and the page only sees a `visibilitychange` pair.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::AppHandle;

/// Set while the window is hidden or minimized, so ordinary focus changes never touch the WebView2.
static WAS_HIDDEN: AtomicBool = AtomicBool::new(false);

pub fn hidden() {
    WAS_HIDDEN.store(true, Ordering::SeqCst);
}

/// The window has focus again: draw if it had been out of sight.
pub fn shown(app: &AppHandle) {
    if WAS_HIDDEN.swap(false, Ordering::SeqCst) {
        kick(app, "shown");
    }
}

/// The PC woke or was unlocked, or the GPU process restarted. The window may be on screen with no focus change
/// to follow, so draw now, again once the graphics driver has had time to come back, and on the next show.
pub fn woke(app: &AppHandle) {
    hidden();
    let app = app.clone();
    let _ = std::thread::Builder::new().name("cl-repaint".into()).spawn(move || {
        kick(&app, "wake");
        std::thread::sleep(std::time::Duration::from_secs(3));
        kick(&app, "wake, settled");
    });
}

/// Never blocks: it may be called on the UI thread, where `with_webview` runs.
#[cfg(windows)]
fn kick(app: &AppHandle, why: &'static str) {
    let Some(w) = crate::main_window(app) else { return };
    let _ = w.with_webview(move |wv| unsafe {
        let c = wv.controller();
        let ok = c.SetIsVisible(false).is_ok() & c.SetIsVisible(true).is_ok();
        let _ = c.NotifyParentWindowPositionChanged();
        cl_host::hlog!("repaint ({why}){}", if ok { "" } else { " failed" });
    });
}

#[cfg(not(windows))]
fn kick(_app: &AppHandle, _why: &'static str) {}
