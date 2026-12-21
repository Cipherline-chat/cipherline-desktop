//! Desktop annotation overlay — Electron's `annotation-overlay.ts` (Windows half).
//!
//! While the user shares a screen, a transparent, click-through, always-on-top
//! window the size of that display draws the call's laser strokes; for a
//! window share it covers that window's frame and sits directly above it in
//! the z-order, following it (16 ms poll) and hiding while it is minimised.
//! It is excluded from capture (`content_protected` = WDA_EXCLUDEFROMCAPTURE),
//! so it never appears in the share itself — `captured: false`, as on Electron.
//!
//! The page is Electron's own overlay preload, bundled unchanged
//! (`poc-dist/annot/`, `tools/build-annot.mjs`). It can only listen: the host
//! pushes geometry and stroke deltas to that window alone, and replays them
//! when the page says it is ready (`cl:annot-ready`).

use serde_json::{json, Value};
use tauri::AppHandle;

#[cfg(windows)]
pub use imp::action;

#[cfg(not(windows))]
pub fn action(_app: &AppHandle, action: &str, _args: &[Value]) -> Option<Result<Value, String>> {
    Some(match action {
        "annotShow" => Ok(json!({ "ok": false, "reason": "platform" })),
        "annotHide" | "annotPush" => Ok(Value::Null),
        "annotToggleCapturable" => Ok(json!(false)),
        _ => return None,
    })
}

#[cfg(windows)]
mod imp {
    use super::*;
    use cl_host::share::{self, SourceRef};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    use tauri::{Emitter, Listener, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
    use windows::Win32::UI::WindowsAndMessaging::*;

    const LABEL: &str = "annot";
    const MAX_QUEUE: usize = 4000;

    #[derive(Clone, Copy, PartialEq, Eq, Debug)]
    enum Target {
        Screen(u32),
        Window(u64),
    }

    struct State {
        target: Target,
        queue: Vec<Value>,
        ready: bool,
        stop: Arc<AtomicBool>,
        rect: Option<(i32, i32, i32, i32)>,
        pushed: u64,
    }

    static STATE: Mutex<Option<State>> = Mutex::new(None);
    static LISTENING: AtomicBool = AtomicBool::new(false);
    /// Test aid (Ctrl+Alt+Shift+F10): let the overlay be captured, so a remote
    /// session or a screenshot can see it. Off by default and never persisted.
    static CAPTURABLE: AtomicBool = AtomicBool::new(false);

    /// Show without activating: the overlay must never take focus from the app
    /// (a focused-away main window pauses its own share preview).
    fn show_no_activate(w: &tauri::WebviewWindow) {
        match w.hwnd() {
            Ok(h) => unsafe {
                let _ = ShowWindow(HWND(h.0 as *mut _), SW_SHOWNOACTIVATE);
            },
            Err(_) => {
                let _ = w.show();
            }
        }
    }

    fn hwnd(h: u64) -> HWND {
        HWND(h as usize as *mut _)
    }

    /// The window's visible frame in physical px (no invisible resize borders).
    fn frame_of(h: HWND) -> Option<(i32, i32, i32, i32)> {
        let mut r = RECT::default();
        unsafe {
            if DwmGetWindowAttribute(h, DWMWA_EXTENDED_FRAME_BOUNDS, &mut r as *mut _ as *mut _, std::mem::size_of::<RECT>() as u32).is_err() {
                GetWindowRect(h, &mut r).ok()?;
            }
        }
        (r.right > r.left && r.bottom > r.top).then_some((r.left, r.top, r.right - r.left, r.bottom - r.top))
    }

    fn send_geometry(app: &AppHandle, rect: (i32, i32, i32, i32)) {
        let Some(w) = app.get_webview_window(LABEL) else { return };
        let scale = w.scale_factor().unwrap_or(1.0).max(0.1);
        let _ = app.emit_to(LABEL, "cl:annot-geometry", json!({ "cssLeft": 0, "cssTop": 0, "cssWidth": rect.2 as f64 / scale, "cssHeight": rect.3 as f64 / scale }));
    }

    fn place(app: &AppHandle, rect: (i32, i32, i32, i32)) {
        if let Some(w) = app.get_webview_window(LABEL) {
            let _ = w.set_position(PhysicalPosition::new(rect.0, rect.1));
            let _ = w.set_size(PhysicalSize::new(rect.2.max(1) as u32, rect.3.max(1) as u32));
        }
    }

    fn close(app: &AppHandle) {
        if let Some(s) = STATE.lock().unwrap().take() {
            s.stop.store(true, Ordering::SeqCst);
        }
        if let Some(w) = app.get_webview_window(LABEL) {
            let _ = w.destroy();
        }
    }

    fn ensure_ready_listener(app: &AppHandle) {
        if LISTENING.swap(true, Ordering::SeqCst) {
            return;
        }
        app.listen_any("cl:annot-log", |e| {
            cl_host::hlog!("annot page: {}", e.payload().chars().take(300).collect::<String>());
        });
        let a = app.clone();
        app.listen_any("cl:annot-ready", move |_| {
            let (rect, queue) = {
                let mut g = STATE.lock().unwrap();
                let Some(s) = g.as_mut() else { return };
                s.ready = true;
                (s.rect, s.queue.clone())
            };
            cl_host::hlog!("annot: overlay page ready; replaying {} deltas, rect {:?}", queue.len(), rect);
            if let Some(r) = rect {
                send_geometry(&a, r);
            }
            for d in queue {
                let _ = a.emit_to(LABEL, "cl:annot-delta", d);
            }
        });
    }

    fn create(app: &AppHandle, rect: (i32, i32, i32, i32), topmost: bool) -> Result<(), String> {
        let mut b = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("annot/index.html".into()));
        if let Some((dir, args)) = crate::WEBVIEW_CFG.get() {
            b = b.data_directory(dir.clone()).additional_browser_args(args);
        }
        let w = b
            .title(cl_host::host_i18n::tr("Cipherline annotations"))
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(topmost)
            .skip_taskbar(true)
            .focused(false)
            .focusable(false)
            .resizable(false)
            .visible(false)
            .content_protected(!CAPTURABLE.load(Ordering::SeqCst)) // WDA_EXCLUDEFROMCAPTURE: never in the share
            .build()
            .map_err(|e| e.to_string())?;
        cl_host::hlog!("annot: overlay window built");
        let _ = w.set_ignore_cursor_events(true);
        place(app, rect);
        show_no_activate(&w);
        Ok(())
    }

    /// Window shares: follow the shared window's frame and z-order.
    fn track(app: AppHandle, target: u64, stop: Arc<AtomicBool>) {
        std::thread::Builder::new()
            .name("cl-annot-track".into())
            .spawn(move || {
                let mut last: Option<(i32, i32, i32, i32)> = None;
                let mut hidden = false;
                let mut last_raise = Instant::now() - Duration::from_secs(1);
                while !stop.load(Ordering::SeqCst) {
                    let h = hwnd(target);
                    let gone = unsafe { !IsWindow(Some(h)).as_bool() };
                    if gone {
                        let a = app.clone();
                        let _ = app.run_on_main_thread(move || {
                            close(&a);
                            let _ = a.emit("cl:annot-ended", ());
                        });
                        return;
                    }
                    let invisible = unsafe { IsIconic(h).as_bool() || !IsWindowVisible(h).as_bool() };
                    let Some(w) = app.get_webview_window(LABEL) else { return };
                    if invisible != hidden {
                        hidden = invisible;
                        if hidden {
                            let _ = w.hide();
                        } else {
                            show_no_activate(&w);
                        }
                    }
                    if !hidden {
                        if let Some(r) = frame_of(h) {
                            if Some(r) != last {
                                last = Some(r);
                                if let Some(s) = STATE.lock().unwrap().as_mut() {
                                    s.rect = Some(r);
                                }
                                place(&app, r);
                                send_geometry(&app, r);
                            }
                            // Directly above the shared window: behind whatever is above it.
                            if last_raise.elapsed() >= Duration::from_millis(500) {
                                last_raise = Instant::now();
                                if let Ok(ours) = w.hwnd() {
                                    let ours = HWND(ours.0 as *mut _);
                                    unsafe {
                                        let above = GetWindow(h, GW_HWNDPREV).ok().filter(|p| *p != ours);
                                        let _ = SetWindowPos(ours, above.or(Some(HWND_TOP)), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
                                    }
                                }
                            }
                        }
                    }
                    std::thread::sleep(Duration::from_millis(16));
                }
            })
            .ok();
    }

    fn show(app: &AppHandle, args: &[Value]) -> Value {
        let source = args.first().and_then(Value::as_str).unwrap_or("");
        cl_host::hlog!("annot: show requested for {}", source.split(':').next().unwrap_or(""));
        let target = match share::parse_source_id(source) {
            Some(SourceRef::Screen(i)) => Target::Screen(i),
            Some(SourceRef::Window(h)) => Target::Window(h),
            None => return json!({ "ok": false, "reason": "bad_source" }),
        };
        let rect = match target {
            Target::Screen(i) => match share::monitors().get(i as usize) {
                Some((_, r, _)) => (r.left, r.top, r.right - r.left, r.bottom - r.top),
                None => return json!({ "ok": false, "reason": "no_display_match", "displays": share::monitors().len() }),
            },
            Target::Window(h) => {
                if unsafe { !IsWindow(Some(hwnd(h))).as_bool() } {
                    return json!({ "ok": false, "reason": "window_gone" });
                }
                frame_of(hwnd(h)).unwrap_or((0, 0, 320, 240))
            }
        };
        let how = if matches!(target, Target::Screen(_)) { "display-id" } else { "window" };
        ensure_ready_listener(app);
        let same = STATE.lock().unwrap().as_ref().map(|s| s.target) == Some(target) && app.get_webview_window(LABEL).is_some();
        if same {
            if let Some(s) = STATE.lock().unwrap().as_mut() {
                s.rect = Some(rect);
            }
            place(app, rect);
            send_geometry(app, rect);
            return json!({ "ok": true, "how": how, "captured": false });
        }
        close(app);
        let stop = Arc::new(AtomicBool::new(false));
        *STATE.lock().unwrap() = Some(State { target, queue: Vec::new(), ready: false, stop: stop.clone(), rect: Some(rect), pushed: 0 });
        // Window creation must run on the main thread.
        let (tx, rx) = std::sync::mpsc::channel();
        let a = app.clone();
        let _ = app.run_on_main_thread(move || {
            let _ = tx.send(create(&a, rect, matches!(target, Target::Screen(_))));
        });
        match rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(())) => {
                cl_host::hlog!("annot: overlay shown over {how} {}x{}", rect.2, rect.3);
                if let Target::Window(h) = target {
                    track(app.clone(), h, stop);
                }
                json!({ "ok": true, "how": how, "captured": false })
            }
            Ok(Err(e)) => {
                cl_host::hlog!("annotation overlay: {e}");
                close(app);
                json!({ "ok": false, "reason": "create_failed" })
            }
            Err(_) => {
                cl_host::hlog!("annot: overlay window creation timed out");
                json!({ "ok": false, "reason": "create_failed" })
            }
        }
    }

    pub fn action(app: &AppHandle, action: &str, args: &[Value]) -> Option<Result<Value, String>> {
        Some(match action {
            "annotShow" => Ok(show(app, args)),
            "annotToggleCapturable" => {
                let on = !CAPTURABLE.fetch_xor(true, Ordering::SeqCst);
                cl_host::hlog!("annot: test aid, overlay capturable = {on}");
                if let Some(w) = app.get_webview_window(LABEL) {
                    let _ = w.set_content_protected(!on);
                }
                Ok(json!(on))
            }
            "annotHide" => {
                cl_host::hlog!("annot: hide");
                let a = app.clone();
                let _ = app.run_on_main_thread(move || close(&a));
                Ok(Value::Null)
            }
            "annotPush" => {
                let Some(delta) = args.first().cloned().filter(Value::is_object) else { return Some(Ok(Value::Null)) };
                let ready = {
                    let mut g = STATE.lock().unwrap();
                    let Some(s) = g.as_mut() else { return Some(Ok(Value::Null)) };
                    if delta.get("reset").and_then(Value::as_bool) == Some(true) {
                        s.queue.clear();
                    }
                    if s.queue.len() >= MAX_QUEUE {
                        s.queue.drain(..MAX_QUEUE / 4);
                    }
                    s.queue.push(delta.clone());
                    s.pushed += 1;
                    if s.pushed == 1 || s.pushed % 100 == 0 {
                        cl_host::hlog!("annot: {} deltas pushed (ready {})", s.pushed, s.ready);
                    }
                    s.ready
                };
                if ready {
                    let _ = app.emit_to(LABEL, "cl:annot-delta", delta);
                }
                Ok(Value::Null)
            }
            _ => return None,
        })
    }
}
