//! Shell glue for screen share + share audio (see `cl_host::share`).
//!
//! Video frames go through a WebView2 shared buffer (one per session, posted
//! to the page once) plus a tiny `clf:<session>:<slot>` web message per frame;
//! the shim builds `VideoFrame`s from the buffer. Audio chunks go as events.

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

#[cfg(windows)]
pub use imp::{action, forget_page, note_foreground, spawn_presence_watch};

/// WebView2's browser process (set when the main window is wired, see process_host::watch).
pub static WEBVIEW_BROWSER_PID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

#[cfg(not(windows))]
pub fn note_foreground() {}
#[cfg(not(windows))]
pub fn forget_page() {}
#[cfg(not(windows))]
pub fn spawn_presence_watch(_app: AppHandle) {}

#[cfg(not(windows))]
pub fn action(_app: &AppHandle, action: &str, _args: &[Value]) -> Option<Result<Value, String>> {
    Some(match action {
        // macOS: WKWebView's getDisplayMedia cannot be told which source to capture, and WebKit has no
        // MediaStreamTrackGenerator for native frames, so macOS's own picker chooses. One entry stands for
        // "a screen or window, picked by macOS"; the shim then calls WebKit's getDisplayMedia.
        "shareListSources" if cfg!(target_os = "macos") => {
            let wants_screen = _args.first().and_then(Value::as_array).is_none_or(|t| t.is_empty() || t.iter().any(|v| v.as_str() == Some("screen")));
            Ok(if wants_screen {
                json!([{ "id": "screen:0:0", "name": "Screen or window (macOS asks which)", "thumbnailDataUrl": "", "display_id": "", "appIcon": null }])
            } else {
                json!([])
            })
        }
        "shareListSources" => Ok(json!([])),
        "isAudioCaptureSupported" => Ok(json!(false)),
        "getOwnPid" => Ok(json!(std::process::id())),
        "hdrShareProbe" => Ok(cl_host::hdr::host_probe(&_args.first().cloned().unwrap_or(Value::Null))),
        "hdrShareStart" => Ok(cl_host::hdr::host_start(&_args.first().cloned().unwrap_or(Value::Null))),
        "getDisplayRefreshRates" | "getAudioOutputFacts" => Ok(json!([])),
        "getScreenShareDiagnostics" | "getShareForegroundInfo" => Ok(Value::Null),
        "getQuickShareForegroundSource" => Ok(Value::Null),
        "getPidFromSourceId" | "getWindowShareGeometry" => Ok(Value::Null),
        "startWindowAudioCapture" | "startAppAudioCapture" => Ok(json!(false)),
        "listAudioApps" => Ok(json!([])),
        "getScreenCaptureTiming" => Ok(Value::Null),
        "stopWindowAudioCapture" | "shareVideoStop" | "shareVideoConfigure" | "setCallMediaActive" | "setShareActive" | "setCameraActive" => Ok(Value::Null),
        "shareVideoStart" => Err("native capture is Windows-only".into()),
        "nativeShareAvailable" => Ok(json!({ "helper": false })),
        "nativeShareProbe" => Ok(json!({ "mf": false, "nvenc": false, "vaapi": false })),
        "nativeShareStart" => Ok(json!({ "ok": false, "error": "native share is Windows-only" })),
        "nativeShareStop" | "nativeShareCmd" => Ok(Value::Null),
        _ => return None,
    })
}

#[allow(dead_code)]
fn emit(app: &AppHandle, ev: &str, v: Value) {
    let _ = app.emit(ev, v);
}

#[cfg(windows)]
mod imp {
    use super::*;
    use base64::Engine as _;
    use cl_host::share::{self, CaptureCfg};
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::sync::{Arc, Mutex};
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use windows::core::{Interface, HSTRING};

    struct SendBuf(ICoreWebView2SharedBuffer);
    unsafe impl Send for SendBuf {}
    impl SendBuf {
        /// Only on the UI thread (inside `with_webview`).
        fn close(self) {
            unsafe {
                let _ = self.0.Close();
            }
        }
    }
    struct SendPtr(*mut u8);
    unsafe impl Send for SendPtr {}
    unsafe impl Sync for SendPtr {}
    impl SendPtr {
        /// (A method, so a closure captures the whole Send wrapper, not the raw pointer field.)
        fn get(&self) -> *mut u8 {
            self.0
        }
    }

    struct Session {
        cap: Option<share::VideoCapture>,
        buf: Option<SendBuf>,
        /// Held while a frame is written; cleared (under the lock) before the buffer closes.
        alive: Arc<Mutex<bool>>,
        box_wh: (u32, u32),
    }

    static SESSIONS: Mutex<Option<HashMap<u32, Session>>> = Mutex::new(None);
    static NEXT_ID: AtomicU32 = AtomicU32::new(1);
    static AUDIO: Mutex<Option<share::AudioCapture>> = Mutex::new(None);
    /// call / share / camera live → keep the machine awake.
    static ACTIVE: Mutex<[bool; 3]> = Mutex::new([false; 3]);
    /// The foreground window when a global shortcut fired (Quick Screen Share), taken once.
    static QUICK_FG: Mutex<Option<(u64, std::time::Instant)>> = Mutex::new(None);

    // ── capture consent (cl_host::consent; Electron's capture-consent.ts) ──────
    /// The page is one webContents here; Electron keys consent by webContents id.
    const SENDER: i64 = 1;
    static CONSENT: std::sync::LazyLock<Mutex<cl_host::consent::Consent>> = std::sync::LazyLock::new(Default::default);
    /// Sources the picker was last offered (`cachedDesktopSources`): id -> the host's own name.
    static OFFERED: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());
    /// Pids admitted for per-process audio (`capturedApprovedPids`): only from offered windows.
    static APPROVED_PIDS: Mutex<Vec<u32>> = Mutex::new(Vec::new());
    /// Per offered window the audio was resolved for: (source id, the window's own tree root, the process captured).
    /// The capture's consent check matches against THIS, so a resolution made at pick time cannot drift by start.
    static RESOLVED: Mutex<Vec<(String, u32, u32)>> = Mutex::new(Vec::new());
    /// Bumped by every capture start and stop: a late re-check only acts on the capture it was started for.
    static AUDIO_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    /// Held across "is this still the capture I was started for?" + the restart, and by every start and stop, so a
    /// re-check can never bring audio back after the user stopped it.
    static AUDIO_SWITCH: Mutex<()> = Mutex::new(());
    /// How long, and how often, a silent window share keeps looking for its app's real player.
    const RECHECK_FOR: std::time::Duration = std::time::Duration::from_secs(45);
    const RECHECK_EVERY: std::time::Duration = std::time::Duration::from_secs(3);

    fn audio_pid_of(sid: &str) -> Option<u32> {
        RESOLVED.lock().unwrap().iter().find(|(s, _, _)| s == sid).map(|e| e.2).or_else(|| share::pid_for_source(sid))
    }

    fn approve(pid: u32) {
        let mut a = APPROVED_PIDS.lock().unwrap();
        if !a.contains(&pid) {
            a.push(pid);
        }
    }

    /// The window's own tree was silent when its audio started: for a while, look again; once the same app starts
    /// playing from outside that tree, move the capture there (the page keeps receiving chunks; nothing to re-ask).
    fn spawn_recheck(app: &AppHandle, sid: String, window_root: u32) {
        let generation = AUDIO_GEN.load(std::sync::atomic::Ordering::SeqCst);
        let app = app.clone();
        let _ = std::thread::Builder::new().name("cl-share-audio-recheck".into()).spawn(move || {
            let until = std::time::Instant::now() + RECHECK_FOR;
            while std::time::Instant::now() < until {
                std::thread::sleep(RECHECK_EVERY);
                if AUDIO_GEN.load(std::sync::atomic::Ordering::SeqCst) != generation || AUDIO.lock().unwrap().is_none() {
                    return;
                }
                if let Some(r) = share::related_audio_for(window_root, share::own_pid(), WEBVIEW_BROWSER_PID.load(std::sync::atomic::Ordering::SeqCst)) {
                    let _g = AUDIO_SWITCH.lock().unwrap();
                    if AUDIO_GEN.load(std::sync::atomic::Ordering::SeqCst) != generation || AUDIO.lock().unwrap().is_none() {
                        return;
                    }
                    approve(r);
                    if let Some(e) = RESOLVED.lock().unwrap().iter_mut().find(|(s, _, _)| *s == sid) {
                        e.2 = r;
                    }
                    let _ = begin_audio_locked(&app, r, true);
                    return;
                }
            }
        });
    }
    /// Handles issued by `listAudioApps` (electron/app-audio.ts): the page names an app only by one of these.
    static APP_HANDLES: Mutex<cl_host::app_audio::AppHandles> = Mutex::new(cl_host::app_audio::AppHandles::new());

    fn wall_ms() -> f64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
    }
    fn new_token() -> String {
        use base64::Engine;
        let mut b = [0u8; 24];
        rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut b);
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
    }

    const PRESENCE_POLL: std::time::Duration = std::time::Duration::from_millis(250);
    const PRESENCE_POLL_HIDDEN: std::time::Duration = std::time::Duration::from_secs(1);

    /// Electron marks presence from webContents 'input-event' (real input only; page
    /// script cannot produce one). Here: the session's last real input
    /// (GetLastInputInfo, which synthetic DOM events never touch), counted only while
    /// our window is in front. Polled every 250 ms, with or without a live share: the
    /// FIRST share's grant is trusted on this presence. Once a second while the window is
    /// minimised or hidden (it cannot be getting input then).
    pub fn spawn_presence_watch(app: AppHandle) {
        use windows::Win32::System::SystemInformation::GetTickCount;
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
        use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, IsIconic, IsWindow, IsWindowVisible};
        let _ = std::thread::Builder::new().name("cl-presence".into()).spawn(move || {
            let mut last_tick = 0u32;
            // Asked of Tauri once: `hwnd()` is a round trip to the UI thread.
            let mut hwnd = None;
            let mut period = PRESENCE_POLL;
            loop {
                std::thread::sleep(period);
                period = PRESENCE_POLL;
                if !hwnd.is_some_and(|h| unsafe { IsWindow(Some(h)) }.as_bool()) {
                    hwnd = crate::main_window(&app).and_then(|w| w.hwnd().ok());
                }
                let Some(ours) = hwnd else { continue };
                if unsafe { IsIconic(ours).as_bool() || !IsWindowVisible(ours).as_bool() } {
                    period = PRESENCE_POLL_HIDDEN;
                    continue;
                }
                if unsafe { GetForegroundWindow() } != ours {
                    continue;
                }
                let mut li = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
                if !unsafe { GetLastInputInfo(&mut li) }.as_bool() || li.dwTime == last_tick {
                    continue;
                }
                last_tick = li.dwTime;
                let ago = unsafe { GetTickCount() }.wrapping_sub(li.dwTime) as f64;
                CONSENT.lock().unwrap().note_presence(Some(SENDER), wall_ms() - ago);
            }
        });
    }

    /// The page reloaded or went away: forget its grants and shares.
    pub fn forget_page() {
        // A reloaded page cannot read the old native session's ring any more: stop its capture and encoder.
        if let Some(mut n) = NATIVE.lock().unwrap().take() {
            n.shared.close();
            *n.alive.lock().unwrap() = false;
            drop(n.cap.take());
        }
        CONSENT.lock().unwrap().forget_sender(SENDER);
        APPROVED_PIDS.lock().unwrap().clear();
        RESOLVED.lock().unwrap().clear();
        APP_HANDLES.lock().unwrap().clear();
    }

    /// The native "Cipherline wants to share ..." confirmation. "Don't allow" is the
    /// default button and closing the dialog denies; only "Allow" allows.
    fn consent_dialog(app: &AppHandle, p: &cl_host::consent::Prompt) -> bool {
        let (message, detail) = cl_host::consent::describe_prompt(p);
        crate::native_yes_no(app, "Cipherline", &format!("{message}\n\n{detail}"), &cl_host::host_i18n::tr("Allow"), &cl_host::host_i18n::tr("Don't allow"))
    }

    /// `desktop-capturer-resolve`'s consent step for `source_id`, presenting `token`.
    fn authorize_video(app: &AppHandle, source_id: &str, token: &Value, with_audio: bool) -> Result<(), String> {
        let offered = OFFERED.lock().unwrap().iter().find(|(id, _)| id == source_id).map(|(_, n)| n.clone());
        // Every listing replaces this list with what it listed, and pointing at the share button lists the screens only. So a window that
        // was offered and is being shared can be missing here when its share starts again (a quality change, the restart after a failed
        // hardware share): it was refused then, and the share just ended. Like Electron's resolve step, look again in
        // our own list of what is on this PC now; the name in the question comes from there too, and the consent below is the same as ever.
        let name = offered.or_else(|| {
            let screen = source_id.starts_with("screen:");
            share::list_sources(screen, !screen, false).into_iter().find(|s| s.id == source_id).map(|s| s.name)
        });
        let Some(name) = name else {
            cl_host::hlog!("capture: refused a source that is not there");
            return Err("denied_not_offered".into());
        };
        let step = CONSENT.lock().unwrap().video_begin(SENDER, token, source_id, &name, with_audio, wall_ms());
        let decision = match step {
            cl_host::consent::VideoStep::Decided(v) => v,
            cl_host::consent::VideoStep::Ask(tk) => {
                let yes = consent_dialog(app, &tk.prompt);
                CONSENT.lock().unwrap().video_finish(tk, yes, wall_ms())
            }
        };
        if decision["allowed"] == json!(true) {
            if decision["via"] == "dialog" {
                cl_host::hlog!("capture: allowed by the user (grant={})", decision["grant"].as_str().unwrap_or("?"));
            }
            Ok(())
        } else {
            let why = decision["why"].as_str().unwrap_or("denied");
            cl_host::hlog!("capture: screen capture denied ({why}, grant={})", decision["grant"].as_str().unwrap_or("?"));
            Err(format!("denied_{why}"))
        }
    }

    pub fn note_foreground() {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        let h = unsafe { GetForegroundWindow() };
        if !h.is_invalid() {
            *QUICK_FG.lock().unwrap() = Some((h.0 as usize as u64, std::time::Instant::now()));
        }
        // An OS-delivered key press (the share hotkey), not page script.
        CONSENT.lock().unwrap().note_presence(None, wall_ms());
    }

    fn sessions<R>(f: impl FnOnce(&mut HashMap<u32, Session>) -> R) -> R {
        let mut g = SESSIONS.lock().unwrap();
        f(g.get_or_insert_with(HashMap::new))
    }

    fn num(v: Option<&Value>) -> Option<f64> {
        v.and_then(Value::as_f64).filter(|n| n.is_finite() && *n > 0.0)
    }

    /// The largest monitor: the most any share can need (it never upscales).
    fn largest_monitor() -> (u32, u32) {
        share::monitors()
            .iter()
            .map(|(_, r, _)| ((r.right - r.left).max(0) as u32, (r.bottom - r.top).max(0) as u32))
            .max_by_key(|(w, h)| (*w as u64) * (*h as u64))
            .unwrap_or((1920, 1080))
    }

    fn set_active(slot: usize, on: bool) {
        let mut a = ACTIVE.lock().unwrap();
        let before = a.iter().any(|x| *x);
        a[slot] = on;
        let after = a.iter().any(|x| *x);
        if before != after {
            cl_host::sysload::set_live(after, |line| crate::perf_host::event("host:load", 0.0, Some(line)));
            cl_host::winnative::keep_awake(after);
        }
    }

    fn stop_session(app: &AppHandle, id: u32) {
        let Some(mut s) = sessions(|m| m.remove(&id)) else { return };
        *s.alive.lock().unwrap() = false;
        drop(s.cap.take());
        if let (Some(buf), Some(w)) = (s.buf.take(), crate::main_window(app)) {
            let _ = w.with_webview(move |_| buf.close());
        }
    }

    pub fn action(app: &AppHandle, action: &str, args: &[Value]) -> Option<Result<Value, String>> {
        Some(match action {
            "shareListSources" => {
                let types: Vec<String> = args.first().and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default();
                let all = types.is_empty();
                let thumbs = args.get(1).and_then(|o| o.get("thumbnails")).and_then(Value::as_bool).unwrap_or(true);
                let list = share::list_sources(all || types.iter().any(|t| t == "screen"), all || types.iter().any(|t| t == "window"), thumbs);
                *OFFERED.lock().unwrap() = list.iter().map(|s| (s.id.clone(), s.name.clone())).collect();
                Ok(serde_json::to_value(list).unwrap_or(json!([])))
            }
            "captureMintGrant" => {
                let r = CONSENT.lock().unwrap().mint(SENDER, &args.first().cloned().unwrap_or(Value::Null), &args.get(1).cloned().unwrap_or(Value::Null), wall_ms(), &mut new_token);
                if r["ok"] == json!(true) { Ok(json!({ "token": r["token"] })) } else { Err("Invalid capture request".into()) }
            }
            "captureContinueGrant" => {
                let r = CONSENT.lock().unwrap().continue_live(SENDER, &args.first().cloned().unwrap_or(Value::Null), &args.get(1).cloned().unwrap_or(Value::Null), wall_ms(), &mut new_token);
                if r["ok"] == json!(true) {
                    Ok(json!({ "token": r["token"], "audio": r["audio"] }))
                } else {
                    Err(if r["reason"] == "no_share" { "No live share to continue" } else { "Invalid capture request" }.into())
                }
            }
            "shareVideoStart" => {
                let Some(source_id) = args.first().and_then(Value::as_str).map(str::to_owned) else { return Some(Err("sourceId required".into())) };
                let token = args.get(2).cloned().unwrap_or(Value::Null);
                let with_audio = args.get(3).and_then(Value::as_bool).unwrap_or(false);
                if let Err(e) = authorize_video(app, &source_id, &token, with_audio) {
                    return Some(Err(e));
                }
                start(app, args)
            }
            "shareVideoConfigure" => {
                let id = args.first().and_then(Value::as_u64).unwrap_or(0) as u32;
                let o = args.get(1).cloned().unwrap_or(Value::Null);
                sessions(|m| {
                    if let Some(s) = m.get(&id) {
                        if let Some(cap) = &s.cap {
                            let mut c = cap.cfg.lock().unwrap();
                            if let Some(f) = num(o.get("fps")) {
                                c.fps = f.min(240.0);
                            }
                            if let Some(w) = num(o.get("maxWidth")) {
                                c.max_w = (w as u32).min(s.box_wh.0);
                            }
                            if let Some(h) = num(o.get("maxHeight")) {
                                c.max_h = (h as u32).min(s.box_wh.1);
                            }
                        }
                    }
                });
                Ok(Value::Null)
            }
            "shareVideoStop" => {
                stop_session(app, args.first().and_then(Value::as_u64).unwrap_or(0) as u32);
                set_active(1, sessions(|m| !m.is_empty()) || NATIVE.lock().unwrap().is_some());
                Ok(Value::Null)
            }
            // ── Native (host-encoded) share: cl_host::share_encode. Off unless the page's setting asks for it. ──
            "nativeShareAvailable" => Ok(json!({ "helper": true })),
            "nativeShareProbe" => Ok(match share::native_probe() {
                Some((name, vendor, gpu)) => {
                    let (mw, mh) = largest_monitor();
                    remember_share_problems();
                    // It hung or kept failing on this PC (share_memory.rs): not offered by itself for a while. A person who turned it on still gets it.
                    let avoided = share::memory().native_avoided(wall_ms() as u64);
                    // `nvDirect`: a direct NVENC session opens on this GPU (the page turns the hardware share on by default only then).
                    json!({ "mf": true, "nvenc": false, "vaapi": false, "nvDirect": avoided.is_none() && share::native_nvenc_opens(), "avoided": avoided, "mfInfo": {
                        "gpu": gpu, "driver": "", "nvencApi": "mf", "encoder": cl_host::share_encode::encoder_short_name(vendor),
                        "mft": name.chars().take(80).collect::<String>(), "capW": mw.max(1920), "capH": mh.max(1080), "bgrxInput": false,
                    }, "ladder": share::native_ladder_plan() })
                }
                None => json!({ "mf": false, "nvenc": false, "vaapi": false, "ladder": share::native_ladder_plan() }),
            }),
            // Test hook for the share rig and the tester script: inject encoder faults without restarting the app (share_ladder.rs).
            // Off unless CL_SHARE_TEST=1 is in the host's environment, so a page can never degrade a share.
            "nativeShareSetFaults" => {
                if std::env::var("CL_SHARE_TEST").as_deref() != Ok("1") {
                    return Some(Err("share fault injection is off".into()));
                }
                cl_host::share_encode::set_faults(args.first().and_then(Value::as_str).unwrap_or(""));
                Ok(json!({ "ok": true }))
            }
            "nativeShareStart" => Ok(match native_start(app, &args.first().cloned().unwrap_or(Value::Null)) {
                Ok(v) => v,
                Err(e) => json!({ "ok": false, "error": e }),
            }),
            "nativeShareStop" => {
                native_stop(app);
                set_active(1, sessions(|m| !m.is_empty()));
                Ok(Value::Null)
            }
            "nativeShareCmd" => {
                let id = args.first().and_then(Value::as_u64).unwrap_or(0) as u32;
                if let Some(c) = args.get(1).and_then(cl_host::share_encode::parse_cmd) {
                    if let Some(n) = NATIVE.lock().unwrap().as_ref().filter(|n| n.id == id) {
                        n.shared.apply(c);
                    }
                }
                Ok(Value::Null)
            }
            // Electron's quickShareForeground.take() + resolveForegroundSource: the window
            // that was in front at the shortcut, if it is still a shareable window (never ours).
            "getQuickShareForegroundSource" => {
                let fg = QUICK_FG.lock().unwrap().take();
                let id = fg
                    .filter(|(_, at)| at.elapsed() < std::time::Duration::from_secs(15))
                    .and_then(|(h, _)| share::shareable_windows().into_iter().find(|(w, _)| w.0 as usize as u64 == h))
                    .map(|(w, title)| (format!("window:{}:0", w.0 as usize as u64), title));
                // Admitted like a picker pick (Electron puts it in the offered list), so
                // getPidFromSourceId and the grant flow accept it; the capture itself
                // still needs a grant.
                if let Some((id, title)) = &id {
                    let mut o = OFFERED.lock().unwrap();
                    if !o.iter().any(|(x, _)| x == id) {
                        o.push((id.clone(), title.clone()));
                    }
                }
                Ok(id.map(|(i, _)| Value::String(i)).unwrap_or(Value::Null))
            }
            "isAudioCaptureSupported" => Ok(json!(share::audio_capture_supported())),
            "getDisplayRefreshRates" => Ok(json!(share::display_refresh_rates())),
            "getScreenShareDiagnostics" => {
                let id = args.first().and_then(Value::as_str).unwrap_or("");
                Ok(share::share_diagnostics(id, cl_host::winnative::windows_build(), &share::display_refresh_rates(), share::gpu_devices()))
            }
            "getAudioOutputFacts" => Ok(json!(share::audio_output_facts())),
            // The window-capture fallback (src/utils/windowShareFallback.ts): only for a window the
            // picker offered (Electron: cachedDesktopSources), geometry and booleans only.
            "getWindowShareGeometry" => {
                let id = args.first().and_then(Value::as_str).unwrap_or("");
                if !id.starts_with("window:") || !OFFERED.lock().unwrap().iter().any(|(o, _)| o == id) {
                    return Some(Ok(Value::Null));
                }
                Ok(share::window_geometry(id, args.get(1).and_then(Value::as_bool) == Some(true)))
            }
            "getShareForegroundInfo" => match share::validate_foreground_request(&args.first().cloned().unwrap_or(Value::Null)) {
                Ok(id) => Ok(share::foreground_info(id.as_deref())),
                Err(e) => Err(e),
            },
            "getOwnPid" => Ok(json!(share::own_pid())),
            // Test aid (Ctrl+Alt+Shift+F8): which capture method a NEW share tries first.
            "shareCycleCaptureMethod" => Ok(json!(share::cycle_forced_method())),
            "hdrShareProbe" => Ok(cl_host::hdr::host_probe(&args.first().cloned().unwrap_or(Value::Null))),
            "hdrShareStart" => Ok(cl_host::hdr::host_start(&args.first().cloned().unwrap_or(Value::Null))),
            // Only for sources the picker offered; the pid is then admitted for audio.
            "getPidFromSourceId" => {
                let id = args.first().and_then(Value::as_str).unwrap_or("");
                if !OFFERED.lock().unwrap().iter().any(|(o, _)| o == id) {
                    return Some(Ok(Value::Null));
                }
                let Some(root) = share::pid_for_source(id) else { return Some(Ok(Value::Null)) };
                // The right audio without a chooser: the window's own tree, unless that is silent while the same
                // installed app plays from a process outside it (src/app_audio.rs related_audio_root).
                let pid = share::related_audio_for(root, share::own_pid(), WEBVIEW_BROWSER_PID.load(std::sync::atomic::Ordering::SeqCst)).unwrap_or(root);
                approve(pid);
                {
                    let mut r = RESOLVED.lock().unwrap();
                    r.retain(|(s, _, _)| s != id);
                    r.push((id.to_owned(), root, pid));
                    if r.len() > 32 {
                        r.remove(0);
                    }
                }
                Ok(json!(pid))
            }
            "startWindowAudioCapture" => {
                let pid = args.first().and_then(Value::as_u64).unwrap_or(0) as u32;
                let include = args.get(1).and_then(Value::as_str) != Some("exclude");
                if pid == 0 || !share::audio_capture_supported() {
                    return Some(Ok(json!(false)));
                }
                // Shape: 'exclude' only of our own tree (system audio minus Cipherline);
                // 'include' only of a pid admitted from an offered window.
                let shape_ok = if include { APPROVED_PIDS.lock().unwrap().contains(&pid) } else { pid == share::own_pid() };
                if !shape_ok {
                    cl_host::hlog!("share audio: refusing capture of an unapproved pid ({})", if include { "include" } else { "exclude" });
                    return Some(Ok(json!(false)));
                }
                // Consent, with NO dialog: a valid, trusted grant for this very source and a live share.
                let token = args.get(2).cloned().unwrap_or(Value::Null);
                let matches = move |sid: &str| if include { audio_pid_of(sid) == Some(pid) } else { sid.starts_with("screen:") };
                let d = CONSENT.lock().unwrap().authorize_audio(SENDER, &token, &matches, wall_ms());
                if d["allowed"] != json!(true) {
                    cl_host::hlog!("capture: audio capture refused ({}, grant={})", d["why"].as_str().unwrap_or("?"), d["grant"].as_str().unwrap_or("?"));
                    return Some(Ok(json!(false)));
                }
                // "Everything but Cipherline": Cipherline's sound (call voices, chimes) is
                // played by WebView2's processes, which are NOT under this exe's
                // process tree, so excluding our own pid let remote voices into the
                // share and people heard themselves. Exclude the WebView2 browser's tree.
                let target = if include { pid } else { share::exclude_target(pid, WEBVIEW_BROWSER_PID.load(std::sync::atomic::Ordering::SeqCst)) };
                let started = begin_audio(app, target, include);
                // Started on the window's own (silent) tree: keep looking for a while in case the app's sound
                // starts later from a process outside it.
                if started && include {
                    let silent_window = RESOLVED.lock().unwrap().iter().rev().find(|(_, root, a)| *a == pid && *root == pid).map(|(s, root, _)| (s.clone(), *root));
                    if let Some((sid, root)) = silent_window {
                        spawn_recheck(app, sid, root);
                    }
                }
                Ok(json!(started))
            }
            // Per-application audio (electron: Linux Wayland window shares; here the same API over WASAPI):
            // the applications with an active audio session, as opaque handles the host issued.
            "listAudioApps" => {
                if !share::audio_capture_supported() {
                    return Some(Ok(json!([])));
                }
                let apps = share::list_audio_apps(share::own_pid(), WEBVIEW_BROWSER_PID.load(std::sync::atomic::Ordering::SeqCst));
                let now = wall_ms();
                let mut h = APP_HANDLES.lock().unwrap();
                let list: Vec<Value> = apps
                    .iter()
                    .map(|a| json!({ "handle": h.issue(a.pid, &a.exe, now, &mut new_token), "name": a.name, "binary": share::clean_exe_name(&a.exe) }))
                    .collect();
                Ok(Value::Array(list))
            }
            "startAppAudioCapture" => {
                if !share::audio_capture_supported() {
                    return Some(Ok(json!(false)));
                }
                // The page supplies a handle and a grant token, never a pid or a name: a handle the host did not
                // issue (or that expired) resolves to nothing.
                let Some(handle) = args.first().and_then(Value::as_str) else { return Some(Ok(json!(false))) };
                let Some((pid, exe)) = APP_HANDLES.lock().unwrap().resolve(handle, wall_ms()) else {
                    cl_host::hlog!("share audio: app start refused (unknown or expired handle)");
                    return Some(Ok(json!(false)));
                };
                // Same grant as every audio start (electron authorizeAppStart): sender- and source-bound, unspent,
                // minted with audio, trusted, and for a live WINDOW share. No dialog here.
                let token = args.get(1).cloned().unwrap_or(Value::Null);
                let d = CONSENT.lock().unwrap().authorize_audio(SENDER, &token, &|sid: &str| sid.starts_with("window:"), wall_ms());
                if d["allowed"] != json!(true) {
                    cl_host::hlog!("capture: app audio refused ({}, grant={})", d["why"].as_str().unwrap_or("?"), d["grant"].as_str().unwrap_or("?"));
                    return Some(Ok(json!(false)));
                }
                // Still the program the handle was issued for (pids are reused), and never ours.
                if share::exe_of_pid(pid).as_deref() != Some(exe.as_str()) {
                    let _ = app.emit("cl:audio-failed", json!({ "reason": "no-target" }));
                    return Some(Ok(json!(false)));
                }
                if pid == share::own_pid() || pid == WEBVIEW_BROWSER_PID.load(std::sync::atomic::Ordering::SeqCst) {
                    cl_host::hlog!("share audio: refusing an app capture of our own process");
                    return Some(Ok(json!(false)));
                }
                Ok(json!(begin_audio(app, pid, true)))
            }
            "getScreenCaptureTiming" => {
                // Electron validates the optional window (an integer 10..300) and answers null otherwise.
                // args = [argument given?, argument]: an absent argument is the default window, an explicit null is refused.
                let given = args.first().and_then(Value::as_bool) == Some(true);
                Ok(match cl_host::frame_path::validate_timing_window(if given { args.get(1) } else { None }) {
                    Some(n) => share::capture_timing(n).unwrap_or(Value::Null),
                    None => Value::Null,
                })
            }
            "stopWindowAudioCapture" => {
                let _g = AUDIO_SWITCH.lock().unwrap();
                AUDIO_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                *AUDIO.lock().unwrap() = None;
                Ok(Value::Null)
            }
            "setCallMediaActive" => {
                let on = args.first().and_then(Value::as_bool).unwrap_or(false);
                crate::boost_host::set_in_call(on);
                set_active(0, on);
                Ok(Value::Null)
            }
            "setShareActive" => {
                let on = args.first().and_then(Value::as_bool).unwrap_or(false);
                // Only the END is acted on; the page saying "live" grants nothing.
                if !on {
                    CONSENT.lock().unwrap().end_share(SENDER, wall_ms());
                }
                crate::boost_host::set_sharing(on);
                set_active(1, on);
                Ok(Value::Null)
            }
            "setCameraActive" => {
                let on = args.first().and_then(Value::as_bool).unwrap_or(false);
                crate::boost_host::set_camera_live(on);
                set_active(2, on);
                Ok(Value::Null)
            }
            _ => return None,
        })
    }

    /// Starts the WASAPI loopback of `target`'s process tree (`include`) or of everything but it, and wires
    /// its chunks / exit / failure to the page. One capture at a time. Consent is already settled.
    fn begin_audio(app: &AppHandle, target: u32, include: bool) -> bool {
        let _g = AUDIO_SWITCH.lock().unwrap();
        begin_audio_locked(app, target, include)
    }

    /// `begin_audio` with `AUDIO_SWITCH` already held.
    fn begin_audio_locked(app: &AppHandle, target: u32, include: bool) -> bool {
        AUDIO_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        *AUDIO.lock().unwrap() = None; // one capture at a time
        let a1 = app.clone();
        let a2 = app.clone();
        let a3 = app.clone();
        let r = share::start_audio(
            target,
            include,
            Box::new(move |pcm: &[f32]| {
                let bytes: &[u8] = unsafe { std::slice::from_raw_parts(pcm.as_ptr() as *const u8, std::mem::size_of_val(pcm)) };
                let _ = a1.emit(
                    "cl:audio-chunk",
                    json!({ "sampleRate": share::AUDIO_RATE, "channels": share::AUDIO_CHANNELS, "data": base64::engine::general_purpose::STANDARD.encode(bytes) }),
                );
            }),
            Box::new(move || {
                let _ = a2.emit("cl:audio-exited", ());
            }),
            Box::new(move |reason| {
                let _ = a3.emit("cl:audio-failed", json!({ "reason": reason }));
            }),
        );
        match r {
            Ok(c) => {
                *AUDIO.lock().unwrap() = Some(c);
                true
            }
            Err(e) => {
                cl_host::hlog!("share audio: {e}");
                false
            }
        }
    }

    // ── Native share session ────────────────────────────────────────────────
    //
    // Access units travel host -> page through ONE WebView2 shared buffer (a ring; `ring_place` never splits a
    // record) plus a `cla:<session>:<pos>:<len>` web message per record. The buffer's first 8 bytes hold the
    // writer's absolute end position, so the page can tell a record it was too slow to copy (overwritten) from a
    // good one and report the gap to the injector (which then waits for the next IDR and asks for one).
    const NATIVE_RING: usize = 16 << 20;
    const RING_HEAD: usize = 64;

    struct NativeSession {
        id: u32,
        cap: Option<share::VideoCapture>,
        shared: Arc<cl_host::share_encode::Shared>,
        buf: Option<SendBuf>,
        alive: Arc<Mutex<bool>>,
    }
    static NATIVE: Mutex<Option<NativeSession>> = Mutex::new(None);

    fn native_stop(app: &AppHandle) {
        let Some(mut n) = NATIVE.lock().unwrap().take() else { return };
        n.shared.close();
        *n.alive.lock().unwrap() = false;
        drop(n.cap.take());
        if let (Some(buf), Some(w)) = (n.buf.take(), crate::main_window(app)) {
            let _ = w.with_webview(move |_| buf.close());
        }
        cl_host::hlog!("native share: stopped session {}", n.id);
    }

    /// Where the capture code reports to, set once: the performance log (which method, which step), the page (the sharer's one sentence),
    /// and the small file that remembers what did not work on this PC.
    fn hook_share(app: &AppHandle) {
        let _ = share::CAPTURE_SWITCH_EVENT.set(|line| crate::perf_host::event("share:capture_switch", 0.0, Some(line)));
        if share::CAPTURE_NOTICE.get().is_none() {
            let app = app.clone();
            let _ = share::CAPTURE_NOTICE.set(Box::new(move |code| {
                let _ = app.emit("cl:share-notice", json!({ "code": code }));
            }));
        }
        remember_share_problems();
    }

    fn remember_share_problems() {
        share::MEMORY.get_or_init(|| {
            let file = crate::storage_host::data_dir().join(cl_host::share_memory::FILE);
            cl_host::share_memory::ShareMemory::new(Some(file), crate::APP_VERSION, cl_host::winnative::windows_build().unwrap_or(0))
        });
    }

    fn native_start(app: &AppHandle, a: &Value) -> Result<Value, String> {
        let source_id = a.get("grant").and_then(|g| g.get("sourceId")).and_then(Value::as_str).ok_or("no_grant")?.to_owned();
        let token = a.get("grant").and_then(|g| g.get("token")).cloned().unwrap_or(Value::Null);
        // The same consent step as a normal share (Electron's desktop-capturer-resolve): a source the picker offered,
        // a live grant, the dialog when needed. Video only: share audio is its own capture (WASAPI), as on the normal path.
        authorize_video(app, &source_id, &token, false)?;
        hook_share(app);
        native_stop(app); // one native share at a time
        let w = crate::main_window(app).ok_or("no window")?;
        let (mw, mh) = largest_monitor();
        let box_wh = (mw.max(1280), mh.max(720));
        let cfg = CaptureCfg {
            max_w: num(a.get("width")).map(|v| (v as u32).min(box_wh.0)).unwrap_or(box_wh.0),
            max_h: num(a.get("height")).map(|v| (v as u32).min(box_wh.1)).unwrap_or(box_wh.1),
            fps: num(a.get("fps")).unwrap_or(30.0).min(240.0),
        };
        let bps = num(a.get("bitrateBps")).and_then(cl_host::share_encode::clamp_bps).unwrap_or(8_000_000);
        let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);

        // 1. the ring, created and posted on the UI thread
        let (tx, rx) = std::sync::mpsc::channel::<Result<(SendBuf, SendPtr), String>>();
        let meta = json!({ "cl": "nshare", "session": id, "head": RING_HEAD, "size": NATIVE_RING - RING_HEAD }).to_string();
        w.with_webview(move |wv| {
            let r = (|| unsafe {
                let env: ICoreWebView2Environment12 = wv.environment().cast().map_err(|e| format!("shared buffers unsupported: {e}"))?;
                let buf = env.CreateSharedBuffer(NATIVE_RING as u64).map_err(|e| e.to_string())?;
                let mut ptr: *mut u8 = std::ptr::null_mut();
                buf.Buffer(&mut ptr).map_err(|e| e.to_string())?;
                let core: ICoreWebView2_17 = wv.controller().CoreWebView2().map_err(|e| e.to_string())?.cast().map_err(|e| e.to_string())?;
                core.PostSharedBufferToScript(&buf, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, &HSTRING::from(meta)).map_err(|e| e.to_string())?;
                Ok((SendBuf(buf), SendPtr(ptr)))
            })();
            let _ = tx.send(r);
        })
        .map_err(|e| e.to_string())?;
        let (buf, ptr) = rx.recv_timeout(std::time::Duration::from_secs(5)).map_err(|_| "webview did not answer".to_string())??;

        // 2. the sink: records into the ring + a notification each; events as host events
        let alive = Arc::new(Mutex::new(true));
        let sink: cl_host::share_encode::Sink = {
            let alive = alive.clone();
            let w = w.clone();
            let app = app.clone();
            let mut pos: u64 = 0;
            let data_size = NATIVE_RING - RING_HEAD;
            let mut verdict = cl_host::share_memory::NativeVerdict::new();
            Box::new(move |o: cl_host::share_encode::Out<'_>| match o {
                cl_host::share_encode::Out::Event(mut v) => {
                    // What this PC's hardware share did, for the next one (share_memory.rs).
                    verdict.event(&v, std::time::Instant::now(), share::memory(), wall_ms() as u64);
                    if let Some(m) = v.as_object_mut() {
                        m.insert("session".into(), json!(id));
                    }
                    let _ = app.emit("cl:native-share", v);
                }
                cl_host::share_encode::Out::Record { flags, capture_us, done_us, data } => {
                    let rec = cl_host::share_encode::AU_HEADER + data.len();
                    let guard = alive.lock().unwrap();
                    if !*guard {
                        return;
                    }
                    let Some(start) = cl_host::share_encode::ring_place(pos, rec, data_size) else {
                        cl_host::hlog!("native share: a {rec}-byte record does not fit the ring; dropped");
                        return;
                    };
                    let off = RING_HEAD + (start % data_size as u64) as usize;
                    let hdr = cl_host::share_encode::au_header(data.len() as u32, flags, capture_us, done_us);
                    unsafe {
                        let base = ptr.get();
                        std::ptr::copy_nonoverlapping(hdr.as_ptr(), base.add(off), hdr.len());
                        std::ptr::copy_nonoverlapping(data.as_ptr(), base.add(off + hdr.len()), data.len());
                        pos = start + rec as u64;
                        // the writer's end, read by the page after it copied a record (overrun check)
                        std::ptr::write_volatile(base as *mut u64, pos.to_le());
                    }
                    drop(guard);
                    let msg = HSTRING::from(format!("cla:{id}:{start}:{rec}"));
                    let _ = w.with_webview(move |wv| unsafe {
                        if let Ok(core) = wv.controller().CoreWebView2() {
                            let _ = core.PostWebMessageAsString(&msg);
                        }
                    });
                }
            })
        };
        let cap_bps = cl_host::share_encode::session_cap_bps(num(a.get("capBps")));
        let shared = Arc::new(cl_host::share_encode::Shared::with_cap(cfg.fps.round() as u32, bps, cap_bps, sink));
        let on_closed = {
            let shared = shared.clone();
            Box::new(move |why: share::EndReason| shared.source_ended(why.code()))
        };
        let cap = match share::start_native(&source_id, cfg, shared.clone(), on_closed) {
            Ok(c) => c,
            Err(e) => {
                shared.close();
                *alive.lock().unwrap() = false;
                let _ = w.with_webview(move |_| buf.close());
                return Err(format!("capture: {e}"));
            }
        };
        let src = cap.src_size;
        cl_host::hlog!("native share: session {id} {}x{} max {}x{} @{} fps {} kbps", src.0, src.1, cfg.max_w, cfg.max_h, cfg.fps, bps / 1000);
        *NATIVE.lock().unwrap() = Some(NativeSession { id, cap: Some(cap), shared, buf: Some(buf), alive });
        set_active(1, true);
        Ok(json!({ "ok": true, "session": id, "srcWidth": src.0, "srcHeight": src.1 }))
    }

    fn start(app: &AppHandle, args: &[Value]) -> Result<Value, String> {
        hook_share(app);
        let source_id = args.first().and_then(Value::as_str).ok_or("sourceId required")?.to_owned();
        let o = args.get(1).cloned().unwrap_or(Value::Null);
        let w = crate::main_window(app).ok_or("no window")?;
        let (mw, mh) = largest_monitor();
        let box_wh = (mw.max(1280), mh.max(720));
        let cfg = CaptureCfg {
            max_w: num(o.get("maxWidth")).map(|v| (v as u32).min(box_wh.0)).unwrap_or(box_wh.0),
            max_h: num(o.get("maxHeight")).map(|v| (v as u32).min(box_wh.1)).unwrap_or(box_wh.1),
            fps: num(o.get("fps")).unwrap_or(30.0).min(240.0),
        };
        let slot = share::slot_size(box_wh.0, box_wh.1);
        let total = slot * share::SLOTS;
        let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);

        // 1. the shared buffer, created and posted on the UI thread
        let (tx, rx) = std::sync::mpsc::channel::<Result<(SendBuf, SendPtr), String>>();
        let meta = json!({ "cl": "share", "session": id, "slotSize": slot, "slots": share::SLOTS }).to_string();
        w.with_webview(move |wv| {
            let r = (|| unsafe {
                let env: ICoreWebView2Environment12 = wv.environment().cast().map_err(|e| format!("shared buffers unsupported: {e}"))?;
                let buf = env.CreateSharedBuffer(total as u64).map_err(|e| e.to_string())?;
                let mut ptr: *mut u8 = std::ptr::null_mut();
                buf.Buffer(&mut ptr).map_err(|e| e.to_string())?;
                let core: ICoreWebView2_17 = wv.controller().CoreWebView2().map_err(|e| e.to_string())?.cast().map_err(|e| e.to_string())?;
                core.PostSharedBufferToScript(&buf, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, &HSTRING::from(meta)).map_err(|e| e.to_string())?;
                Ok((SendBuf(buf), SendPtr(ptr)))
            })();
            let _ = tx.send(r);
        })
        .map_err(|e| e.to_string())?;
        let (buf, ptr) = rx.recv_timeout(std::time::Duration::from_secs(5)).map_err(|_| "webview did not answer".to_string())??;
        let ptr = Arc::new(ptr);

        // 2. the capture; each frame → next slot + a notification
        let alive = Arc::new(Mutex::new(true));
        let next_slot = AtomicU32::new(0);
        let notify_pending = Arc::new(AtomicBool::new(false));
        let started = std::time::Instant::now();
        let mut meter = share::DeliveryMeter::default();
        let sink = {
            let alive = alive.clone();
            let ptr = ptr.clone();
            let w = w.clone();
            Box::new(move |f: share::Frame<'_>| {
                let guard = alive.lock().unwrap();
                if !*guard {
                    return;
                }
                let s = next_slot.fetch_add(1, Ordering::Relaxed) as usize % share::SLOTS;
                // Packed tight (the page reads `width x height` with no pitch) and thinned to fit if a fallback path sends
                // a BGRX source larger than the NV12-sized slot (share::write_frame_fit).
                let written = unsafe { share::write_frame_fit(ptr.0, slot, s, &f) };
                drop(guard);
                if written.is_none() {
                    return;
                }
                let already_pending = notify_pending.swap(true, Ordering::AcqRel);
                meter.frame(!already_pending);
                if let Some(line) = meter.report(started.elapsed(), std::time::Duration::from_secs(5), share::window_focused()) {
                    crate::perf_host::event("share:delivery", 0.0, Some(&line));
                }
                if already_pending {
                    return; // the page will read the newest slot when the pending message lands
                }
                let np = notify_pending.clone();
                let msg = HSTRING::from(format!("clf:{id}:{s}"));
                let _ = w.with_webview(move |wv| unsafe {
                    np.store(false, Ordering::Release);
                    if let Ok(core) = wv.controller().CoreWebView2() {
                        let _ = core.PostWebMessageAsString(&msg);
                    }
                });
            }) as Box<dyn FnMut(share::Frame<'_>) + Send>
        };
        let app2 = app.clone();
        let on_closed = Box::new(move |why: share::EndReason| {
            if why == share::EndReason::CaptureFailed {
                // First the reason, then the end: the page says why instead of starting the same share again.
                let _ = app2.emit("cl:share-notice", json!({ "code": why.code() }));
            }
            let _ = app2.emit("cl:share-ended", json!({ "session": id, "reason": why.code() }));
        });
        let cap = match share::start_video(&source_id, cfg, sink, on_closed) {
            Ok(c) => c,
            Err(e) => {
                *alive.lock().unwrap() = false;
                let _ = w.with_webview(move |_| buf.close());
                return Err(e);
            }
        };
        let src = cap.src_size;
        sessions(|m| m.insert(id, Session { cap: Some(cap), buf: Some(buf), alive, box_wh }));
        set_active(1, true);
        Ok(json!({ "session": id, "slotSize": slot, "slots": share::SLOTS, "srcWidth": src.0, "srcHeight": src.1, "maxWidth": box_wh.0, "maxHeight": box_wh.1 }))
    }
}
