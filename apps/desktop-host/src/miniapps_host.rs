//! In-chat apps ("miniapps") in the Next shell: Electron's `electron/miniapps/register.ts` + `frame-guards.ts` for
//! Tauri/WebView2. The rules live in the library (`cl_host::miniapps`); this file wires them to the window:
//!  - the `clapp` scheme (WebView2 serves it as `http://clapp.localhost/<host>/…`), answered by `Service::serve`;
//!  - `cl_call` methods named `miniapps*` (except seal/open, which need the vault and run in the engine);
//!  - frame guards: a frame that loads a second document (any navigation after its first) is destroyed and every frame
//!    of its bundle stopped (contract 4.3); permissions are already denied for every iframe (`deny_frame_permissions`);
//!  - the 5 s monitor: CPU / memory limits and the M2 check (the frame's process must not be the renderer's), from
//!    `GetProcessExtendedInfos`, which says which frames each WebView2 renderer process draws;
//!  - pointer presses in the window while an app is open (`cl:miniapps-pointer-down`), Electron's `input-event` signal;
//!  - the 30-day / budget cache sweep at start and daily.
//!
//! The isolation itself (the frame is its own renderer process, has no `chrome.webview` line, no WebRTC, no cookies or
//! storage) was measured on the Windows test PC in the P4 spike (2026-12-12) and is re-checked live by the monitor.
use cl_host::miniapps::host::HostEnv;
use cl_host::miniapps::keys::{Button, Held, KeyWatch, TYPING_KEYS};
use cl_host::miniapps::links::{LinkSystem, Opener};
use cl_host::miniapps::files::{transfer::Transfers, Pickers};
use cl_host::miniapps::service::{Service, Shell, METHODS};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

static SVC: OnceLock<Service> = OnceLock::new();
static APP: OnceLock<AppHandle> = OnceLock::new();
/// The renderer's own origins: the only pages that may frame an app (`frame-ancestors`).
static ANCESTORS: OnceLock<Vec<String>> = OnceLock::new();

fn notify(frame_id: &str, reason: &str) {
    if let Some(app) = APP.get() {
        let _ = app.emit_to("main", "cl:miniapps-frame-stopped", json!({ "frame_id": frame_id, "reason": reason }));
    }
}

/// Once, in `setup`, before the window is built. `profile` is the profile folder (Electron's userData).
pub fn init(app: &AppHandle, profile: &Path, renderer_origins: Vec<String>) {
    let _ = APP.set(app.clone());
    let _ = ANCESTORS.set(renderer_origins);
    let _ = SVC.set(Service::with_shell(profile.join("miniapps"), Arc::new(SystemShell), Transfers::new(Default::default())));
    std::thread::Builder::new()
        .name("miniapps-monitor".into())
        .spawn(|| {
            let mut env = Env::default();
            let mut since_sweep = Duration::from_secs(24 * 3600); // sweep at start
            loop {
                if let Some(s) = SVC.get() {
                    if since_sweep >= Duration::from_secs(24 * 3600) {
                        s.sweep();
                        since_sweep = Duration::ZERO;
                    }
                    if s.frame_count() > 0 {
                        env.refresh();
                        s.tick(&mut env, &notify);
                    }
                }
                std::thread::sleep(Duration::from_secs(5));
                since_sweep += Duration::from_secs(5);
            }
        })
        .ok();
    #[cfg(windows)]
    {
        web::init();
        spawn_pointer_watch();
    }
}

/// The main page started a (re)load: its app frames are gone, so their slots are freed (Electron: did-start-navigation
/// → `host.closeFramesOf`).
pub fn on_page_load() {
    if let Some(s) = SVC.get() {
        let n = s.close_all();
        if n > 0 {
            cl_host::hlog!("miniapps: page reloaded, closed {n} app frame(s)");
        }
    }
}

/// `cl_call` for `miniapps*` methods (None = not ours). Runs on a blocking worker; a release download never holds the
/// engine lock.
pub fn call(method: &str, args: &[Value]) -> Option<Result<Value, String>> {
    if let Some(name) = method.strip_prefix("miniappsWeb") {
        return Some(Ok(web::call(name, args.first().unwrap_or(&Value::Null))));
    }
    if method == "miniappsOpenLink" {
        return Some(Ok(open_link(args.first().unwrap_or(&Value::Null))));
    }
    if !METHODS.contains(&method) {
        return None;
    }
    let Some(svc) = SVC.get() else {
        cl_host::hlog!("miniapps: {method} before the host started");
        return Some(Err("MINIAPP_INTERNAL: apps host not started".into()));
    };
    let r = svc.call(method, args, &notify)?;
    // Failures only, by code: never arguments (tokens, sealed bytes) or values.
    if r.get("ok") == Some(&Value::Bool(false)) {
        let code = r.get("code").and_then(Value::as_str).unwrap_or("?");
        let msg: String = r.get("message").and_then(Value::as_str).unwrap_or("").chars().take(160).collect();
        cl_host::hlog!("miniapps: {method} failed: {code} {msg}");
    }
    Some(Ok(r))
}

/// Electron's `files/register.ts`: the system's file windows (each on a thread of its own, see
/// `dialog_on_fresh_thread`) and events to the page.
struct SystemShell;

impl SystemShell {
    fn dialog<T: Send + Default + 'static>(&self, opts: Value, f: impl FnOnce(rfd::FileDialog) -> T + Send + 'static) -> T {
        APP.get().and_then(|a| crate::dialog_on_fresh_thread(a, opts, f).ok()).unwrap_or_default()
    }
}

impl Pickers for SystemShell {
    fn open(&self, multiple: bool, extensions: &[String]) -> Vec<PathBuf> {
        let opts = if extensions.is_empty() { json!({}) } else { json!({ "filters": [{ "name": extensions.join(", "), "extensions": extensions }] }) };
        self.dialog(opts, move |d| if multiple { d.pick_files().unwrap_or_default() } else { d.pick_file().into_iter().collect() })
    }
    fn save(&self, name: &str, extension: &str) -> Option<PathBuf> {
        let mut opts = json!({ "defaultPath": name });
        if !extension.is_empty() {
            opts["filters"] = json!([{ "name": extension.to_uppercase(), "extensions": [extension] }]);
        }
        self.dialog(opts, |d| d.save_file())
    }
    fn folder(&self) -> Option<PathBuf> {
        self.dialog(json!({}), |d| d.pick_folder())
    }
}

impl Shell for SystemShell {
    fn emit(&self, event: &str, payload: Value) {
        if let Some(app) = APP.get() {
            let _ = app.emit_to("main", event, payload);
        }
    }
}

/// `cl_put` for an app's file: `args` = `[{ op, args }, null]`, `bytes` the raw body.
pub fn put(method: &str, args: &[Value], bytes: &[u8]) -> Value {
    match SVC.get() {
        Some(s) => s.ability(method, args, Some(bytes)),
        None => json!({ "ok": false, "code": "MINIAPP_INTERNAL", "message": "apps host not started" }),
    }
}

/// Quitting: stop every transfer and take the half files.
pub fn shutdown() {
    if let Some(s) = SVC.get() {
        s.files.page_gone(true);
    }
}

struct SystemLinks;

impl LinkSystem for SystemLinks {
    fn handler_name(&self, url: &str) -> Option<String> {
        crate::link_handler_name(url)
    }
    fn open(&self, url: &str) -> Result<(), ()> {
        crate::open_in_browser(url).map_err(|_| ())
    }
}

fn open_link(url: &Value) -> Value {
    static OPENER: LazyLock<Mutex<Opener>> = LazyLock::new(Default::default);
    let now = cl_host::bridge::now_ms().max(0) as u64;
    OPENER.lock().unwrap_or_else(|p| p.into_inner()).open(url, now, &SystemLinks)
}

/// The `clapp` scheme. Anything before `init` (or for a bundle no frame has open) is a 404.
pub fn respond(req: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let range = req.headers().get("range").and_then(|v| v.to_str().ok());
    let anc: Vec<&str> = ANCESTORS.get().map(|v| v.iter().map(String::as_str).collect()).unwrap_or_default();
    let served = match SVC.get() {
        Some(s) => s.serve(req.method().as_str(), req.uri().path(), range, &anc),
        None => cl_host::miniapps::scheme::serve("GET", "", None, |_| None, |_, _| None, &[]),
    };
    let mut b = tauri::http::Response::builder().status(served.status);
    for (k, v) in served.headers {
        b = b.header(k, v);
    }
    if served.status >= 400 {
        cl_host::hlog!("miniapps: frame request answered {}", served.status);
    }
    b.body(served.body).unwrap_or_else(|_| tauri::http::Response::builder().status(500).body(Vec::new()).expect("static response"))
}

/// The bundle host of an app frame address (`http://clapp.localhost/<host>/…`), or None.
fn app_host_of(url: &str) -> Option<String> {
    let rest = url.strip_prefix(cl_host::miniapps::frame::WINDOWS_ORIGIN)?.strip_prefix('/')?;
    let host = rest.split(['/', '?', '#']).next()?;
    cl_host::miniapps::frame::valid_host(host).then(|| host.to_string())
}

// ── process facts for the monitor ────────────────────────────────────────────────────────────────────────────────
#[derive(Default)]
struct Env {
    /// (pid, frame sources) per WebView2 renderer process, refreshed each tick.
    procs: Vec<(u32, Vec<String>)>,
    prev_cpu: std::collections::HashMap<u32, (std::time::Instant, f64)>,
}

impl Env {
    fn refresh(&mut self) {
        self.procs = renderer_frames();
        let live: Vec<u32> = self.procs.iter().map(|(p, _)| *p).collect();
        self.prev_cpu.retain(|p, _| live.contains(p));
    }
}

impl HostEnv for Env {
    fn frame_process_id(&self, host: &str) -> Option<u32> {
        self.procs.iter().find(|(_, fr)| fr.iter().any(|s| app_host_of(s).as_deref() == Some(host))).map(|(p, _)| *p)
    }
    fn renderer_process_id(&self) -> Option<u32> {
        let origins = ANCESTORS.get()?;
        self.procs.iter().find(|(_, fr)| fr.iter().any(|s| origins.iter().any(|o| s.starts_with(&format!("{o}/"))))).map(|(p, _)| *p)
    }
    fn process_metrics(&mut self, pid: u32) -> Option<(f64, u64)> {
        let (cpu_ms, mem) = proc_times(pid)?;
        let now = std::time::Instant::now();
        let pct = match self.prev_cpu.insert(pid, (now, cpu_ms)) {
            Some((t, c)) if now > t => ((cpu_ms - c) / now.duration_since(t).as_secs_f64() / 1000.0 * 100.0).max(0.0),
            _ => 0.0,
        };
        Some((pct, mem))
    }
    fn now(&self) -> i64 {
        cl_host::bridge::now_ms()
    }
}

#[cfg(windows)]
fn proc_times(pid: u32) -> Option<(f64, u64)> {
    use windows::Win32::Foundation::{CloseHandle, FILETIME};
    use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let (mut c, mut e, mut k, mut u) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
    let ft = |f: FILETIME| ((f.dwHighDateTime as u64) << 32 | f.dwLowDateTime as u64) as f64 / 10_000.0;
    let times = unsafe { GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u) }.is_ok();
    let mut mc = PROCESS_MEMORY_COUNTERS { cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32, ..Default::default() };
    let mem = unsafe { GetProcessMemoryInfo(h, &mut mc, mc.cb) }.is_ok();
    let _ = unsafe { CloseHandle(h) };
    (times && mem).then(|| (ft(k) + ft(u), mc.WorkingSetSize as u64))
}
#[cfg(not(windows))]
fn proc_times(_pid: u32) -> Option<(f64, u64)> {
    None
}

/// Every WebView2 renderer process of the main window and the frames it draws (sources).
#[cfg(windows)]
fn renderer_frames() -> Vec<(u32, Vec<String>)> {
    use tauri::Manager;
    let Some(w) = APP.get().and_then(|a| a.get_webview_window("main")) else { return Vec::new() };
    let (tx, rx) = std::sync::mpsc::channel();
    let _ = w.with_webview(move |wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        let Ok(env) = windows::core::Interface::cast::<ICoreWebView2Environment13>(&wv.environment()) else {
            let _ = tx.send(Vec::new());
            return;
        };
        // NOT `wait_for_async_operation`: it spins a nested GetMessage/DispatchMessage loop on the UI thread, and the
        // 5 s monitor tick ran it while app iframes were being drawn: the access violation in EmbeddedBrowserWebView.dll
        // seen on the owner's PC (0x11049d, ~35 s after an app opened). The completion handler is called by WebView2 on
        // the UI thread by itself; it sends the result to the monitor thread over `tx`, which waits below.
        let tx2 = tx.clone();
        let handler = webview2_com::GetProcessExtendedInfosCompletedHandler::create(
            Box::new(move |e, list| {
                e?;
                let mut out = Vec::new();
                if let Some(list) = list {
                    let mut n = 0u32;
                    list.Count(&mut n)?;
                    for i in 0..n.min(64) {
                        let Ok(x) = list.GetValueAtIndex(i) else { continue };
                        let Ok(p) = x.ProcessInfo() else { continue };
                        let (mut pid, mut kind) = (0i32, COREWEBVIEW2_PROCESS_KIND::default());
                        if p.ProcessId(&mut pid).is_err() || p.Kind(&mut kind).is_err() || kind != COREWEBVIEW2_PROCESS_KIND_RENDERER {
                            continue;
                        }
                        let mut sources = Vec::new();
                        if let Ok(it) = x.AssociatedFrameInfos().and_then(|c| c.GetIterator()) {
                            for _ in 0..256 {
                                let mut has = windows::core::BOOL(0);
                                if it.HasCurrent(&mut has).is_err() || !has.as_bool() {
                                    break;
                                }
                                // GetCurrent dereferences the slot's frame-info pointer without a null check: an empty slot
                                // is an access violation inside EmbeddedBrowserWebView.dll (0x11049d, the owner's PC crash with
                                // an app open). Look at the slot first; skip it when empty.
                                if iterator_slot_is_safe(&it) {
                                    if let Ok(fi) = it.GetCurrent() {
                                        let mut src = windows::core::PWSTR::null();
                                        if fi.Source(&mut src).is_ok() {
                                            sources.push(webview2_com::take_pwstr(src));
                                        }
                                    }
                                } else {
                                    note_empty_slot();
                                }
                                let mut more = windows::core::BOOL(0);
                                if it.MoveNext(&mut more).is_err() || !more.as_bool() {
                                    break;
                                }
                            }
                        }
                        out.push((pid as u32, sources));
                    }
                }
                let _ = tx2.send(out);
                Ok(())
            }),
        );
        if env.GetProcessExtendedInfos(&handler).is_err() {
            let _ = tx.send(Vec::new());
        }
    });
    rx.recv_timeout(Duration::from_secs(3)).unwrap_or_default()
}
/// Reads one pointer-sized value from this process without ever faulting (`ReadProcessMemory` on ourselves answers
/// with an error for an unmapped address instead of raising an access violation).
#[cfg(windows)]
fn safe_read_usize(addr: usize) -> Option<usize> {
    use windows::Win32::System::Diagnostics::Debug::ReadProcessMemory;
    use windows::Win32::System::Threading::GetCurrentProcess;
    if addr == 0 {
        return None;
    }
    let mut v = 0usize;
    let mut got = 0usize;
    let ok = unsafe { ReadProcessMemory(GetCurrentProcess(), addr as *const _, (&mut v as *mut usize).cast(), std::mem::size_of::<usize>(), Some(&mut got)) };
    (ok.is_ok() && got == std::mem::size_of::<usize>()).then_some(v)
}

/// Whether `GetCurrent()` on this frame-info iterator can be called without crashing. WebView2 (runtime 158) keeps the
/// iterator as { vptr, ..., +0x18 current, +0x20 end } over an array of frame-info pointers, and `GetCurrent` reads
/// `(*current)->[+8]` with no null check (disassembled from EmbeddedBrowserWebView.dll 158.0.4370.61: the fault is
/// `mov rsi,[rax+8]` with rax = *current = 0). Every read here is fault-free; a layout that does not look like that
/// answers "not safe", never a crash, so this can only skip a frame, never make things worse.
#[cfg(windows)]
unsafe fn iterator_slot_is_safe(it: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2FrameInfoCollectionIterator) -> bool {
    let base = windows::core::Interface::as_raw(it) as usize;
    let Some(cur) = safe_read_usize(base + 0x18) else { return false };
    let Some(end) = safe_read_usize(base + 0x20) else { return false };
    if cur == end {
        return false;
    }
    // The frame-info pointer in the slot, then the field GetCurrent reads from it.
    let Some(info) = safe_read_usize(cur) else { return false };
    if info == 0 {
        return false;
    }
    let Some(inner) = safe_read_usize(info + 8) else { return false };
    // GetCurrent turns a null inner into "no current" itself; a non-null one is dereferenced (vptr at inner-0x20).
    inner == 0 || safe_read_usize(inner.wrapping_sub(0x20)).is_some()
}

/// Logs the first empty slot of a run, then at most once a minute (the monitor ticks every 5 s).
#[cfg(windows)]
fn note_empty_slot() {
    static LAST: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);
    let now = cl_host::bridge::now_ms();
    let last = LAST.load(std::sync::atomic::Ordering::Relaxed);
    if now - last > 60_000 {
        LAST.store(now, std::sync::atomic::Ordering::Relaxed);
        cl_host::hlog!("miniapps: monitor skipped an empty frame slot (WebView2 would have crashed reading it)");
    }
}

#[cfg(not(windows))]
fn renderer_frames() -> Vec<(u32, Vec<String>)> {
    Vec::new()
}

// ── frame guards ─────────────────────────────────────────────────────────────────────────────────────────────────
/// Navigation guard on every iframe of the main window (contract 4.3, Electron `installFrameNavigationGuards`): the ONE
/// navigation allowed is an app frame's first load. Any later navigation of that frame (to anything, its own bundle
/// included) is cancelled and every frame of the bundle is stopped (`left_page`). A frame whose first document is not an
/// app is none of this guard's business. (window.open and downloads: the sandbox has no allow-popups / allow-downloads
/// and the window denies every new window.)
#[cfg(windows)]
pub fn watch(w: &tauri::WebviewWindow) {
    let _ = w.with_webview(|wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let Ok(core4) = windows::core::Interface::cast::<ICoreWebView2_4>(&core) else {
            cl_host::hlog!("miniapps: no frame events from this WebView2 runtime; app frames are not guarded");
            return;
        };
        let mut token = Default::default();
        let _ = core4.add_FrameCreated(
            &webview2_com::FrameCreatedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    guard_frame(args.Frame()?);
                }
                Ok(())
            })),
            &mut token,
        );
    });
}
#[cfg(not(windows))]
pub fn watch(_w: &tauri::WebviewWindow) {}

#[cfg(windows)]
unsafe fn guard_frame(frame: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Frame) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    let Ok(f2) = windows::core::Interface::cast::<ICoreWebView2Frame2>(&frame) else { return };
    // None: no document yet; Some(None): first document is not an app; Some(Some(host)): an app frame.
    let state: std::sync::Arc<Mutex<Option<Option<String>>>> = Default::default();
    let mut token = Default::default();
    let _ = f2.add_NavigationStarting(
        &webview2_com::FrameNavigationStartingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut uri = windows::core::PWSTR::null();
            args.Uri(&mut uri)?;
            let uri = webview2_com::take_pwstr(uri);
            let mut st = state.lock().unwrap_or_else(|p| p.into_inner());
            match st.as_ref() {
                // A new frame's initial empty document is not its first real one.
                None if uri == "about:blank" => {}
                None => *st = Some(app_host_of(&uri)),
                Some(Some(host)) => {
                    args.SetCancel(true)?;
                    let host = host.clone();
                    drop(st);
                    cl_host::hlog!("miniapps: an app frame tried to leave its page; stopped");
                    std::thread::spawn(move || {
                        if let Some(s) = SVC.get() {
                            s.stop_host(&host, &notify);
                        }
                    });
                }
                Some(None) => {
                    // Not an app frame. An app document can still never be loaded into it later: an app address only
                    // ever loads as a frame's FIRST document (the renderer makes a new iframe per app frame).
                    if app_host_of(&uri).is_some() {
                        args.SetCancel(true)?;
                        cl_host::hlog!("miniapps: an app address was refused in a frame that already had another page");
                    }
                }
            }
            Ok(())
        })),
        &mut token,
    );
    // Nested frames (an app has none: frame-src 'none'): the same rule.
    if let Ok(f7) = windows::core::Interface::cast::<ICoreWebView2Frame7>(&frame) {
        let mut t = Default::default();
        let _ = f7.add_FrameCreated(
            &webview2_com::FrameChildFrameCreatedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    guard_frame(args.Frame()?);
                }
                Ok(())
            })),
            &mut t,
        );
    }
}

// ── the web slot (contract 9.7): a website an admin listed, in a WebView2 of its own above this window ──────────────
#[cfg(windows)]
pub mod web {
    use super::{json, zoom_factor, Value, APP};
    use cl_host::miniapps::web_win;
    use tauri::{Emitter, Manager, WebviewWindow};

    fn main_window() -> Option<WebviewWindow> {
        APP.get()?.get_webview_window("main")
    }
    pub fn init() {
        web_win::init(web_win::Deps {
            post: Box::new(|job| {
                if let Some(a) = APP.get() {
                    let _ = a.run_on_main_thread(job);
                }
            }),
            emit: Box::new(|e| {
                if let Some(a) = APP.get() {
                    let _ = a.emit_to("main", "cl:miniapps-web-event", e);
                }
            }),
            window: Box::new(|| {
                let w = main_window()?;
                let h = w.hwnd().ok()?.0 as isize;
                Some((h, w.scale_factor().unwrap_or(1.0) * zoom_factor(&w)))
            }),
            focus_owner: Box::new(|| {
                if let Some(w) = main_window() {
                    let _ = w.with_webview(|wv| unsafe {
                        let _ = wv.controller().MoveFocus(webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                    });
                }
            }),
            folder: std::env::temp_dir().join("cipherline-next-web"),
            test: None,
        });
    }
    /// `miniappsWebOpen` and so on, answered like every other call of the apps host.
    pub fn call(name: &str, arg: &Value) -> Value {
        match web_win::call(&name.to_ascii_lowercase(), arg) {
            Ok(value) => json!({ "ok": true, "value": value }),
            Err(message) => {
                cl_host::hlog!("miniapps: web {name} refused: {message}");
                json!({ "ok": false, "code": "MINIAPP_BAD_INPUT", "message": message })
            }
        }
    }
    /// Our page was loaded again: the website it had open goes (Electron: did-start-navigation).
    pub fn page_gone() {
        web_win::drop_all();
    }
    pub fn window_moved() {
        web_win::window_moved();
    }
    /// Esc while a website is open leaves full screen, also when the app's own frame has the keyboard.
    pub fn escape_pressed() {
        web_win::escape_pressed();
    }
    pub fn active() -> bool {
        web_win::active()
    }
}
#[cfg(not(windows))]
pub mod web {
    use super::{json, Value};
    pub fn call(_name: &str, _arg: &Value) -> Value {
        json!({ "ok": false, "code": "MINIAPP_UNSUPPORTED", "message": "websites in apps need Windows here" })
    }
    pub fn page_gone() {}
    pub fn window_moved() {}
}

// ── pointer presses (contract 6.2, M6/M10) ──────────────────────────────────────────────────────────────────────────
/// Electron sends the renderer every left mouse press the main process saw in the window while an app frame is open
/// (`miniapps:pointer-down`, window coordinates), because a second click inside a frame that already has focus changes
/// neither focus nor user activation. Next: the left button's state polled every 10 ms (`GetAsyncKeyState`, as
/// `hotkeys.rs` does; nothing is intercepted) only while a frame is open and the main window is in front; a press inside
/// its client area goes to the renderer in CSS pixels. The renderer checks which element is at that point. An app cannot
/// produce one: it is the OS's real button state.
///
/// Keys are read the same way (contract 4.6, `miniapps::keys`): that Enter or Space was a press
/// (`cl:miniapps-press-key`), and that some key went down (`cl:miniapps-frame-key`). Never which key. Esc is read only
/// while a website is open (the web slot's own "leave"; contract 9.7), and while an app frame is open: the renderer is
/// then told that Esc went down (`cl:miniapps-frame-escape`, the way out of full screen from inside a frame).
#[cfg(windows)]
fn spawn_pointer_watch() {
    use tauri::Manager;
    use windows::Win32::Foundation::{HWND, POINT};
    use windows::Win32::Graphics::Gdi::ScreenToClient;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_ESCAPE, VK_LBUTTON, VK_LWIN, VK_MBUTTON, VK_MENU, VK_RBUTTON, VK_RETURN, VK_RWIN, VK_SPACE, VK_TAB};
    use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, GetCursorPos, GetForegroundWindow};
    let _ = std::thread::Builder::new().name("miniapps-pointer".into()).spawn(move || {
        let held = |k: u16| unsafe { GetAsyncKeyState(i32::from(k)) as u16 & 0x8000 != 0 };
        let mut button = Button::default();
        let mut was_esc = false;
        let mut keys = KeyWatch::default();
        loop {
            let active = SVC.get().is_some_and(|s| s.frame_count() > 0);
            if !active {
                button.away();
                was_esc = false;
                keys.away();
                std::thread::sleep(Duration::from_millis(250));
                continue;
            }
            std::thread::sleep(Duration::from_millis(10));
            let left = unsafe { GetAsyncKeyState(i32::from(VK_LBUTTON.0)) as u16 };
            let down = left & 0x8000 != 0;
            let pressed = button.look(down, left & 1 != 0);
            let esc = held(VK_ESCAPE.0);
            let esc_pressed = esc && !was_esc;
            was_esc = esc;
            let Some(w) = APP.get().and_then(|a| a.get_webview_window("main")) else { continue };
            let Ok(h) = w.hwnd() else { continue };
            let hwnd = HWND(h.0 as _);
            // Nothing is read while another program is in front.
            if unsafe { GetForegroundWindow() } != hwnd {
                keys.away();
                continue;
            }
            let seen = keys.look(Held {
                tab: held(VK_TAB.0),
                confirm: held(VK_RETURN.0) || held(VK_SPACE.0),
                typing: TYPING_KEYS.iter().any(|&k| held(k)),
                shortcut: [VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN].iter().any(|k| held(k.0)),
                mouse: down || pressed || held(VK_RBUTTON.0) || held(VK_MBUTTON.0),
            });
            if seen.key {
                let _ = w.emit_to("main", "cl:miniapps-frame-key", json!(null));
            }
            if seen.press {
                let _ = w.emit_to("main", "cl:miniapps-press-key", json!(null));
            }
            if esc_pressed {
                let _ = w.emit_to("main", "cl:miniapps-frame-escape", json!(null));
            }
            if esc_pressed && web::active() {
                web::escape_pressed();
            }
            if !pressed {
                continue;
            }
            let mut p = POINT::default();
            let mut rc = Default::default();
            unsafe {
                if GetCursorPos(&mut p).is_err() || !ScreenToClient(hwnd, &mut p).as_bool() || GetClientRect(hwnd, &mut rc).is_err() {
                    continue;
                }
            }
            if p.x < 0 || p.y < 0 || p.x >= rc.right || p.y >= rc.bottom {
                continue;
            }
            let scale = w.scale_factor().unwrap_or(1.0) * zoom_factor(&w);
            let (x, y) = (p.x as f64 / scale, p.y as f64 / scale);
            let _ = w.emit_to("main", "cl:miniapps-pointer-down", json!({ "x": x, "y": y }));
        }
    });
}

#[cfg(windows)]
fn zoom_factor(w: &tauri::WebviewWindow) -> f64 {
    let (tx, rx) = std::sync::mpsc::channel();
    let _ = w.with_webview(move |wv| unsafe {
        let mut z = 1.0f64;
        let _ = wv.controller().ZoomFactor(&mut z);
        let _ = tx.send(z);
    });
    rx.recv_timeout(Duration::from_millis(300)).ok().filter(|z| z.is_finite() && *z > 0.1).unwrap_or(1.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn app_host_of_only_reads_app_addresses() {
        let h = "0123456789abcdef0123456789abcdef";
        assert_eq!(app_host_of(&format!("http://clapp.localhost/{h}/index.html")).as_deref(), Some(h));
        assert_eq!(app_host_of(&format!("http://clapp.localhost/{h}")).as_deref(), Some(h));
        for u in ["http://127.0.0.1:42937/", "http://clapp.localhost.evil/x/y", "http://clapp.localhost/abc/x", "about:blank", ""] {
            assert!(app_host_of(u).is_none(), "{u}");
        }
    }
}
