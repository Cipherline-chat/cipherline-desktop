//! The web slot's window half for Cipherline Next (contract 9.7; the rules are in `web_slot.rs`, shared with the phones).
//!
//! One open website = one WebView2 of its own, made without Tauri or wry, so there is no bridge, no init script and no IPC in
//! it to find. It runs in its own browser process with its own throw-away in-private profile folder (deleted afterwards) and
//! its own command line: every byte goes through a loopback proxy that looks the name up itself, refuses private addresses and
//! connects to exactly the address it checked (`embeds::snapshot_proxy`). It sits in a child window of ours above the app.
//!
//! Every document request is stopped twice: by WebView2's navigation events and, before it leaves, by `Fetch` interception
//! (which also sets the document's headers). "Look only" is a disabled window, so neither mouse nor keyboard can reach it.
//!
//! Everything here runs on the UI thread; `call` may come from any other thread. Nothing logs an address or host.
use super::web_policy::{host_ok, strict_search_host, Input, CONNECTIONS};
use super::web_slot::{change_arg, document_headers, go_arg, nearly_blank, open_arg, page_text, rect_arg, shortcut_allowed, slot_arg, snapshot_open, user_agent, BANNER_SCRIPT, PICTURE_MAX_BYTES, Change, Go, Key, Open, Rect, Seen, Slot, State, Verdict};
use crate::embeds::snapshot_proxy::{default_resolve, ProxyOptions, ProxyResolve, SlotRules, SnapshotProxy};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use rand_core::{OsRng, RngCore};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{take_pwstr, CoreWebView2EnvironmentOptions};
use windows::core::{w, Interface, BOOL, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{CreateRoundRectRgn, FillRect, GetStockObject, SetDCBrushColor, SetWindowRgn, DC_BRUSH, HBRUSH, HDC};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{EnableWindow, GetKeyState, VK_CONTROL, VK_ESCAPE, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT};
use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, PostMessageW, RegisterClassW, SetTimer, SetWindowPos, ShowWindow, HWND_BOTTOM, HWND_TOP, SWP_NOACTIVATE, SW_HIDE, SW_SHOWNA, WINDOW_EX_STYLE, WM_APP, WM_ERASEBKGND, WM_TIMER, WNDCLASSW, WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS};

/// What the app around it provides. `post` runs a job on the UI thread; the others are called on it.
pub struct Deps {
    pub post: Box<dyn Fn(Box<dyn FnOnce() + Send>) + Send + Sync>,
    pub emit: Box<dyn Fn(Value) + Send + Sync>,
    /// Our window and how many real pixels one pixel of our page is (screen scale times interface size).
    pub window: Box<dyn Fn() -> Option<(isize, f64)> + Send + Sync>,
    /// The keyboard goes back to our own page.
    pub focus_owner: Box<dyn Fn() + Send + Sync>,
    /// Holds one folder per open website; emptied at start.
    pub folder: PathBuf,
    pub test: Option<Test>,
}
/// Tests only: a made-up name service, and one port on this computer that stands in for every website, with its own certificate.
pub struct Test {
    pub resolve: ProxyResolve,
    pub port: u16,
}

static DEPS: OnceLock<Deps> = OnceLock::new();
static SERIAL: AtomicU64 = AtomicU64::new(1);
const GUARD_WORLD: &str = "cl-web-guard";
const SAY: &str = "__clSay";
const WM_TEARDOWN: u32 = WM_APP + 1;
const WM_NAVIGATE: u32 = WM_APP + 2;
const CLASS: PCWSTR = w!("CipherlineWebSlot");

thread_local! { static PAGE: RefCell<Option<Rc<Page>>> = const { RefCell::new(None) }; }
// The throw-away view a card's picture is being taken of (one at a time). Never `current`: nothing a member does reaches it.
thread_local! { static SHOT: RefCell<Option<Rc<Page>>> = const { RefCell::new(None) }; }

fn deps() -> Option<&'static Deps> {
    DEPS.get()
}
fn now() -> u64 {
    static T: OnceLock<Instant> = OnceLock::new();
    T.get_or_init(Instant::now).elapsed().as_millis() as u64
}
fn current() -> Option<Rc<Page>> {
    PAGE.with(|p| p.borrow().clone())
}

/// Once, before the first `call`. Profile folders of a run that ended badly are removed.
pub fn init(d: Deps) {
    let folder = d.folder.clone();
    let _ = now();
    if DEPS.set(d).is_ok() {
        let _ = std::thread::Builder::new().name("cl-web-sweep".into()).spawn(move || {
            for e in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
                // A folder that is in use cannot be renamed, so another running Cipherline keeps its own.
                let gone = folder.join(format!("x-{}", e.file_name().to_string_lossy()));
                if std::fs::rename(e.path(), &gone).is_ok() {
                    let _ = std::fs::remove_dir_all(&gone);
                }
            }
        });
    }
}

/// Is a website open? (The key watcher only looks then.)
pub fn active() -> bool {
    ACTIVE.load(Ordering::SeqCst) != 0
}
static ACTIVE: AtomicU64 = AtomicU64::new(0);

/// `miniapps.web.*` from the renderer. Never called on the UI thread.
pub fn call(name: &str, arg: &Value) -> Result<Value, String> {
    let d = deps().ok_or("web slot: not started")?;
    let (tx, rx) = channel::<Result<Value, String>>();
    let bad = |e: &str| e.to_owned();
    match name {
        "open" => {
            let o = open_arg(arg).map_err(bad)?;
            (d.post)(Box::new(move || { let _ = tx.send(open(o)); }));
        }
        "set" => {
            let (s, c) = (slot_arg(arg).map_err(bad)?, change_arg(arg).map_err(bad)?);
            (d.post)(Box::new(move || { if let Some(p) = find(&s) { p.change(c); } let _ = tx.send(Ok(json!(true))); }));
        }
        "place" => {
            let (s, r) = (slot_arg(arg).map_err(bad)?, rect_arg(&arg["rect"]).map_err(bad)?);
            (d.post)(Box::new(move || { if let Some(p) = find(&s) { p.place(r); } let _ = tx.send(Ok(json!(true))); }));
        }
        "go" => {
            let (s, g) = (slot_arg(arg).map_err(bad)?, go_arg(arg).map_err(bad)?);
            (d.post)(Box::new(move || { if let Some(p) = find(&s) { p.go(g); } let _ = tx.send(Ok(json!(true))); }));
        }
        "close" => {
            let s = slot_arg(arg).map_err(bad)?;
            (d.post)(Box::new(move || { if let Some(p) = find(&s) { p.slot.borrow_mut().close(); p.flush(); p.teardown(); PAGE.with(|x| x.borrow_mut().take()); } let _ = tx.send(Ok(json!(true))); }));
        }
        "still" => {
            let s = slot_arg(arg).map_err(bad)?;
            (d.post)(Box::new(move || match find(&s) { Some(p) => p.still(tx), None => { let _ = tx.send(Ok(Value::Null)); } }));
        }
        "address" => {
            let s = slot_arg(arg).map_err(bad)?;
            (d.post)(Box::new(move || { let a = find(&s).and_then(|p| { p.look(); let a = p.slot.borrow().address(); a }); let _ = tx.send(Ok(json!(a))); }));
        }
        "picked" => {
            let s = slot_arg(arg).map_err(bad)?;
            (d.post)(Box::new(move || { let a = find(&s).and_then(|p| { p.look(); let a = p.slot.borrow().picked(); a }); let _ = tx.send(Ok(json!(a))); }));
        }
        "snapshot" => return snapshot(d, snapshot_open(arg, &hex(16)).map_err(bad)?),
        "focus" => {
            let s = slot_arg(arg).map_err(bad)?;
            (d.post)(Box::new(move || { if let Some(p) = find(&s) { p.focus(); } let _ = tx.send(Ok(json!(true))); }));
        }
        _ => return Err("web slot: unknown call".into()),
    }
    rx.recv_timeout(Duration::from_secs(8)).map_err(|_| "web slot: no answer".to_owned())?
}

/// Esc went down in our window while the app's own frame has the keyboard (the page's own Esc comes from its view). Any thread.
pub fn escape_pressed() {
    if let Some(d) = deps() {
        (d.post)(Box::new(|| {
            if let Some(p) = current().filter(|p| !p.focused.get()) {
                p.slot.borrow_mut().escape();
                p.flush();
            }
        }));
    }
}

/// Our own page was loaded again or went away: whatever it had open goes too. UI thread.
pub fn drop_all() {
    if let Some(p) = SHOT.with(|x| x.borrow_mut().take()) {
        p.teardown();
    }
    if let Some(p) = PAGE.with(|x| x.borrow_mut().take()) {
        p.teardown();
    }
}
/// Our window moved (pop-ups of the page, like an open list, are placed by where it is). UI thread.
pub fn window_moved() {
    if let Some(c) = current().and_then(|p| p.view.borrow().as_ref().map(|v| v.controller.clone())) {
        let _ = unsafe { c.NotifyParentWindowPositionChanged() };
    }
}

fn find(slot: &str) -> Option<Rc<Page>> {
    current().filter(|p| p.slot.borrow().opt.slot == slot)
}

fn open(o: Open) -> Result<Value, String> {
    if let Some(p) = find(&o.slot) {
        // The same view, another page of the app (a tab, the next one in a rotation). The profile stays until the app starts again.
        if !o.fresh && p.view.borrow().is_some() && !p.gone.get() {
            p.navigate(o);
            return Ok(json!(true));
        }
    }
    drop_all();
    let p = Page::start(o, false)?;
    PAGE.with(|x| *x.borrow_mut() = Some(p.clone()));
    if p.slot.borrow_mut().begin(now()) {
        p.create();
    }
    p.flush();
    Ok(json!(true))
}

struct View {
    env: ICoreWebView2Environment,
    controller: ICoreWebView2Controller,
    core: ICoreWebView2,
    /// Kept as long as the view: the events stop when their receiver goes.
    _receivers: Vec<ICoreWebView2DevToolsProtocolEventReceiver>,
}

struct Page {
    serial: u64,
    /// A card's picture is taken of it: under our own page, at a fixed size, telling the renderer nothing.
    shot: bool,
    slot: RefCell<Slot>,
    proxy: RefCell<Option<SnapshotProxy>>,
    port: u16,
    user: String,
    pass: String,
    realm: String,
    dir: PathBuf,
    frame: HWND,
    view: RefCell<Option<View>>,
    /// Frames of other sites run in their own process and are their own debugging target: the page itself is "".
    sessions: RefCell<HashSet<String>>,
    guards: RefCell<HashMap<String, String>>,
    main_frame: RefCell<String>,
    rect: Cell<Option<Rect>>,
    chrome: Cell<u32>,
    focused: Cell<bool>,
    committed_once: Cell<bool>,
    scroll_to: Cell<Option<f64>>,
    next: RefCell<Option<String>>,
    ticks: Cell<u32>,
    gone: Cell<bool>,
}

unsafe extern "system" fn frame_proc(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    let mine = || current().filter(|p| p.frame == h).or_else(|| SHOT.with(|s| s.borrow().clone()).filter(|p| p.frame == h));
    match msg {
        WM_TIMER => {
            if let Some(p) = mine() {
                p.tick();
            }
            LRESULT(0)
        }
        WM_TEARDOWN => {
            if let Some(p) = mine().filter(|p| p.serial == wp.0 as u64) {
                p.teardown();
            }
            LRESULT(0)
        }
        WM_NAVIGATE => {
            if let Some(p) = mine() {
                let u = p.next.borrow_mut().take();
                if let Some(u) = u {
                    p.load(&u);
                }
            }
            LRESULT(0)
        }
        // Until the page has drawn, its place has the page's background and not whatever was behind the window.
        WM_ERASEBKGND => {
            let dark = mine().is_some_and(|p| p.slot.try_borrow().is_ok_and(|s| s.opt.dark));
            unsafe {
                let (dc, mut r) = (HDC(wp.0 as *mut _), RECT::default());
                let _ = GetClientRect(h, &mut r);
                SetDCBrushColor(dc, COLORREF(if dark { 0x111111 } else { 0xFFFFFF }));
                FillRect(dc, &r, HBRUSH(GetStockObject(DC_BRUSH).0));
            }
            LRESULT(1)
        }
        _ => unsafe { DefWindowProcW(h, msg, wp, lp) },
    }
}

/// WebView2 leaves its (switched off, empty) bridge object in every page. It does nothing, but it tells a website what it is shown in.
const NO_BRIDGE: &str = "try { if (globalThis.chrome) { delete chrome.webview; if ('webview' in chrome) Object.defineProperty(chrome, 'webview', { value: undefined }); } } catch {}";

fn hex(n: usize) -> String {
    let mut b = vec![0u8; n];
    OsRng.fill_bytes(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn text(f: impl FnOnce(*mut PWSTR) -> windows::core::Result<()>) -> String {
    let mut p = PWSTR::null();
    match f(&mut p) {
        Ok(()) => take_pwstr(p),
        Err(_) => String::new(),
    }
}

impl Page {
    fn start(o: Open, shot: bool) -> Result<Rc<Page>, String> {
        let d = deps().ok_or("not started")?;
        let (owner, _) = (d.window)().ok_or("no window")?;
        let (user, pass, realm) = (hex(12), hex(24), hex(16));
        let test = d.test.as_ref().map(|t| t.resolve.clone());
        // The proxy first: nothing the page does can leave without it.
        let proxy = SnapshotProxy::start(ProxyOptions {
            resolve: Arc::new(move |h: &str| {
                if !host_ok(h) {
                    return Err("private".into());
                }
                let to = strict_search_host(h);
                match &test {
                    Some(t) => t(&to),
                    // The final dot keeps the computer's own search suffixes out of it.
                    None => default_resolve(&format!("{to}.")),
                }
            }),
            connect_timeout: Duration::from_secs(8),
            max_tunnels: u64::MAX,
            slot: Some(SlotRules { user: user.clone(), pass: pass.clone(), realm: realm.clone(), max_open: CONNECTIONS, idle: Duration::from_secs(120), connect_port: d.test.as_ref().map(|t| t.port) }),
            ..ProxyOptions::guarded(u64::MAX)
        })
        .map_err(|_| "proxy")?;
        let serial = SERIAL.fetch_add(1, Ordering::SeqCst);
        let dir = d.folder.join(format!("{}-{serial}-{}", std::process::id(), hex(4)));
        std::fs::create_dir_all(&dir).map_err(|_| "folder")?;
        let frame = unsafe { make_frame(HWND(owner as _)) }.map_err(|_| "window")?;
        if !shot {
            ACTIVE.store(serial, Ordering::SeqCst);
        }
        Ok(Rc::new(Page {
            serial,
            shot,
            port: proxy.port,
            slot: RefCell::new(Slot::new(o, now())),
            proxy: RefCell::new(Some(proxy)),
            user,
            pass,
            realm,
            dir,
            frame,
            view: RefCell::new(None),
            sessions: RefCell::new(HashSet::from([String::new()])),
            guards: RefCell::default(),
            main_frame: RefCell::default(),
            rect: Cell::new(None),
            chrome: Cell::new(140),
            focused: Cell::new(false),
            committed_once: Cell::new(false),
            scroll_to: Cell::new(None),
            next: RefCell::new(None),
            ticks: Cell::new(0),
            gone: Cell::new(false),
        }))
    }

    /// Tells the renderer what happened, and takes the page away when that was its end (a step later: never inside one of the
    /// view's own events).
    fn flush(&self) {
        let (events, end) = {
            let mut s = self.slot.borrow_mut();
            (s.take(), matches!(s.state(), State::Stopped | State::Closed))
        };
        if let Some(d) = deps().filter(|_| !self.shot) {
            for e in events {
                (d.emit)(e);
            }
        }
        if end && !self.gone.get() {
            unsafe {
                let _ = ShowWindow(self.frame, SW_HIDE);
                let _ = PostMessageW(Some(self.frame), WM_TEARDOWN, WPARAM(self.serial as usize), LPARAM(0));
            }
        }
    }
    fn broken(&self) {
        self.slot.borrow_mut().stop("broken");
        self.flush();
    }

    // ── making the view ──

    fn browser_args(&self) -> String {
        let t = page_text();
        // SmartScreen would tell Microsoft which pages a member sees; our server checks the sites instead (contract 9.7).
        format!(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,BackForwardCache,Prerender2,SpeculationRulesPrefetchFuture,BrowsingTopics,InterestGroupStorage,SharedStorageAPI,AttributionReportingCrossAppWeb --proxy-server=http://127.0.0.1:{} --proxy-bypass-list=<-loopback> --force-webrtc-ip-handling-policy=disable_non_proxied_udp --disable-quic --no-pings --disable-sync --disable-component-update --disable-background-networking --disable-blink-features={} --autoplay-policy={}",
            self.port,
            t.blink_off,
            if self.slot.borrow().opt.sound { "no-user-gesture-required" } else { "document-user-activation-required" }
        )
    }

    fn create(self: &Rc<Self>) {
        let opts = CoreWebView2EnvironmentOptions::default();
        unsafe {
            opts.set_additional_browser_arguments(self.browser_args());
            opts.set_language("en-US".into());
            opts.set_are_browser_extensions_enabled(false);
        }
        let me = self.clone();
        let r = unsafe {
            CreateCoreWebView2EnvironmentWithOptions(
                PCWSTR::null(),
                &HSTRING::from(self.dir.as_os_str()),
                &ICoreWebView2EnvironmentOptions::from(opts),
                &webview2_com::CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |r, env| {
                    if me.gone.get() {
                        return Ok(());
                    }
                    match (r, env) {
                        (Ok(()), Some(env)) if me.controller(&env).is_ok() => {}
                        _ => {
                            crate::hlog!("web slot: no browser");
                            me.broken();
                        }
                    }
                    Ok(())
                })),
            )
        };
        if r.is_err() {
            self.broken();
        }
    }

    unsafe fn controller(self: &Rc<Self>, env: &ICoreWebView2Environment) -> windows::core::Result<()> {
        let env10: ICoreWebView2Environment10 = env.cast()?;
        let o = env10.CreateCoreWebView2ControllerOptions()?;
        o.SetIsInPrivateModeEnabled(true)?;
        if let Ok(o2) = o.cast::<ICoreWebView2ControllerOptions2>() {
            let _ = o2.SetScriptLocale(w!("en-US"));
        }
        let version = text(|p| env.BrowserVersionString(p));
        self.chrome.set(version.split('.').next().and_then(|v| v.parse().ok()).unwrap_or(140));
        let (me, env2) = (self.clone(), env.clone());
        env10.CreateCoreWebView2ControllerWithOptions(
            self.frame,
            &o,
            &webview2_com::CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |r, c| {
                let ok = match (&r, c) {
                    (Ok(()), Some(c)) if !me.gone.get() => me.furnish(&env2, &c).is_ok(),
                    (Ok(()), Some(c)) => {
                        let _ = c.Close();
                        true
                    }
                    _ => false,
                };
                if !ok {
                    crate::hlog!("web slot: the view could not be made");
                    me.broken();
                }
                Ok(())
            })),
        )
    }

    /// Settings, events, and the debugging session that enforces the rest. Nothing is loaded before all of it stands.
    unsafe fn furnish(self: &Rc<Self>, env: &ICoreWebView2Environment, controller: &ICoreWebView2Controller) -> windows::core::Result<()> {
        let core = controller.CoreWebView2()?;
        let s = core.Settings()?;
        s.SetIsScriptEnabled(true)?;
        s.SetIsWebMessageEnabled(false)?;
        s.SetAreHostObjectsAllowed(false)?;
        s.SetAreDefaultScriptDialogsEnabled(false)?;
        s.SetAreDevToolsEnabled(false)?;
        s.SetAreDefaultContextMenusEnabled(false)?;
        s.SetIsStatusBarEnabled(false)?;
        s.SetIsZoomControlEnabled(false)?;
        s.SetIsBuiltInErrorPageEnabled(false)?;
        s.cast::<ICoreWebView2Settings2>()?.SetUserAgent(&HSTRING::from(self.ua()))?;
        s.cast::<ICoreWebView2Settings3>()?.SetAreBrowserAcceleratorKeysEnabled(false)?;
        let s4: ICoreWebView2Settings4 = s.cast()?;
        s4.SetIsGeneralAutofillEnabled(false)?;
        s4.SetIsPasswordAutosaveEnabled(false)?;
        s.cast::<ICoreWebView2Settings5>()?.SetIsPinchZoomEnabled(false)?;
        s.cast::<ICoreWebView2Settings6>()?.SetIsSwipeNavigationEnabled(false)?;
        if let Ok(s8) = s.cast::<ICoreWebView2Settings8>() {
            let _ = s8.SetIsReputationCheckingRequired(false);
        }
        controller.cast::<ICoreWebView2Controller4>()?.SetAllowExternalDrop(false)?;
        self.guard_events(&core, controller)?;
        let receivers = self.listen(&core)?;
        *self.view.borrow_mut() = Some(View { env: env.clone(), controller: controller.clone(), core: core.clone(), _receivers: receivers });
        self.look_and_sound();
        self.place(self.rect.get());
        let me = self.clone();
        self.cdp("", "Target.getTargetInfo", json!({}), move |r| {
            let id = r.as_ref().and_then(|r| r["targetInfo"]["targetId"].as_str()).unwrap_or("").to_owned();
            if id.is_empty() {
                return me.broken();
            }
            *me.main_frame.borrow_mut() = id;
            let me2 = me.clone();
            me.dress(String::new(), move |ok| {
                if !ok {
                    crate::hlog!("web slot: the page could not be locked down");
                    return me2.broken();
                }
                let url = me2.slot.borrow().opt.url.clone();
                me2.load(&url);
            });
        });
        Ok(())
    }

    fn ua(&self) -> String {
        user_agent(self.chrome.get(), self.slot.borrow().opt.mobile)
    }

    /// Everything that could leave the page or reach this computer is answered with no.
    unsafe fn guard_events(self: &Rc<Self>, core: &ICoreWebView2, controller: &ICoreWebView2Controller) -> windows::core::Result<()> {
        let mut t = 0i64;
        let nav = |main: bool| {
            let me = self.clone();
            webview2_com::NavigationStartingEventHandler::create(Box::new(move |_, a| {
                let Some(a) = a else { return Ok(()) };
                let url = text(|p| a.Uri(p));
                if main && url == "about:blank" && !me.committed_once.get() {
                    return Ok(()); // the view's own empty page
                }
                let mut red = BOOL::default();
                let _ = a.IsRedirected(&mut red);
                let v = me.slot.borrow_mut().navigating(&url, main, red.as_bool(), true, now());
                if v == Verdict::Refuse {
                    a.SetCancel(true)?;
                }
                me.flush();
                Ok(())
            }))
        };
        core.add_NavigationStarting(&nav(true), &mut t)?;
        core.add_FrameNavigationStarting(&nav(false), &mut t)?;
        let me = self.clone();
        core.add_HistoryChanged(
            &webview2_com::HistoryChangedEventHandler::create(Box::new(move |_, _| {
                if me.slot.try_borrow_mut().is_ok() {
                    me.look();
                    me.flush();
                }
                Ok(())
            })),
            &mut t,
        )?;
        let me = self.clone();
        core.add_NavigationCompleted(
            &webview2_com::NavigationCompletedEventHandler::create(Box::new(move |_, a| {
                let Some(a) = a else { return Ok(()) };
                let mut ok = BOOL::default();
                let _ = a.IsSuccess(&mut ok);
                let mut why = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                let _ = a.WebErrorStatus(&mut why);
                if ok.as_bool() || why == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED || !me.committed_once.get() && me.slot.borrow().state() != State::Loading {
                    return Ok(());
                }
                // A status of the website (404) is a page of its own for a link; our own loads were judged by `answered`.
                let mut code = 0i32;
                if let Ok(a2) = a.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
                    let _ = a2.HttpStatusCode(&mut code);
                }
                if code < 400 {
                    me.slot.borrow_mut().failed(why == COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED);
                    me.flush();
                }
                Ok(())
            })),
            &mut t,
        )?;
        // Never a window. A link that wanted one loads here, under the same rules.
        let me = self.clone();
        core.add_NewWindowRequested(
            &webview2_com::NewWindowRequestedEventHandler::create(Box::new(move |_, a| {
                let Some(a) = a else { return Ok(()) };
                a.SetHandled(true)?;
                let url = text(|p| a.Uri(p));
                if me.slot.borrow_mut().window_wanted(&url, now()) {
                    *me.next.borrow_mut() = Some(url);
                    let _ = PostMessageW(Some(me.frame), WM_NAVIGATE, WPARAM(0), LPARAM(0));
                }
                me.flush();
                Ok(())
            })),
            &mut t,
        )?;
        core.add_PermissionRequested(&webview2_com::PermissionRequestedEventHandler::create(Box::new(|_, a| a.map_or(Ok(()), |a| a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)))), &mut t)?;
        let me = self.clone();
        core.add_ProcessFailed(
            &webview2_com::ProcessFailedEventHandler::create(Box::new(move |_, a| {
                let mut k = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                if let Some(a) = a {
                    let _ = a.ProcessFailedKind(&mut k);
                }
                match k {
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => me.slot.borrow_mut().hung(true, now()),
                    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => me.broken(),
                    _ => {} // a frame, the graphics or a helper process: the browser starts those again
                }
                Ok(())
            })),
            &mut t,
        )?;
        let me = self.clone();
        core.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
            &webview2_com::DownloadStartingEventHandler::create(Box::new(move |_, a| {
                if let Some(a) = a {
                    a.SetCancel(true)?;
                    a.SetHandled(true)?;
                    me.slot.borrow_mut().download();
                    me.flush();
                }
                Ok(())
            })),
            &mut t,
        )?;
        core.cast::<ICoreWebView2_5>()?.add_ClientCertificateRequested(
            &webview2_com::ClientCertificateRequestedEventHandler::create(Box::new(|_, a| {
                if let Some(a) = a {
                    a.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut t,
        )?;
        // Requests the debugging session does not see (it answers the others, `Fetch.authRequired`): our own proxy gets its password, a website's sign-in
        // box is never shown. The address given here is the page's in both cases, so ours is known by the name in the question, which only our proxy has.
        let me = self.clone();
        core.cast::<ICoreWebView2_10>()?.add_BasicAuthenticationRequested(
            &webview2_com::BasicAuthenticationRequestedEventHandler::create(Box::new(move |_, a| {
                let Some(a) = a else { return Ok(()) };
                if !text(|p| a.Challenge(p)).contains(&me.realm) {
                    return a.SetCancel(true);
                }
                let r = a.Response()?;
                r.SetUserName(&HSTRING::from(me.user.as_str()))?;
                r.SetPassword(&HSTRING::from(me.pass.as_str()))
            })),
            &mut t,
        )?;
        // A certificate that does not hold is the end, never a page with "continue anyway".
        let test = deps().is_some_and(|d| d.test.is_some());
        core.cast::<ICoreWebView2_14>()?.add_ServerCertificateErrorDetected(
            &webview2_com::ServerCertificateErrorDetectedEventHandler::create(Box::new(move |_, a| a.map_or(Ok(()), |a| a.SetAction(if test { COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_ALWAYS_ALLOW } else { COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_CANCEL })))),
            &mut t,
        )?;
        // mailto:, tel:, ms-settings:, a game's own scheme: no other program is ever started.
        core.cast::<ICoreWebView2_18>()?.add_LaunchingExternalUriScheme(&webview2_com::LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, a| a.map_or(Ok(()), |a| a.SetCancel(true)))), &mut t)?;
        if let Ok(c) = core.cast::<ICoreWebView2_25>() {
            c.add_SaveAsUIShowing(&webview2_com::SaveAsUIShowingEventHandler::create(Box::new(|_, a| a.map_or(Ok(()), |a| a.SetCancel(true)))), &mut t)?;
        }
        if let Ok(c) = core.cast::<ICoreWebView2_27>() {
            c.add_ScreenCaptureStarting(
                &webview2_com::ScreenCaptureStartingEventHandler::create(Box::new(|_, a| {
                    a.map_or(Ok(()), |a| {
                        a.SetHandled(true)?;
                        a.SetCancel(true)
                    })
                })),
                &mut t,
            )?;
        }

        // Keys that are shortcuts, and Esc, which always gives the keyboard back to Cipherline.
        let me = self.clone();
        controller.add_AcceleratorKeyPressed(
            &webview2_com::AcceleratorKeyPressedEventHandler::create(Box::new(move |_, a| {
                let Some(a) = a else { return Ok(()) };
                let (mut vk, mut kind) = (0u32, COREWEBVIEW2_KEY_EVENT_KIND::default());
                a.VirtualKey(&mut vk)?;
                a.KeyEventKind(&mut kind)?;
                let down = kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN || kind == COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN;
                let held = |k: u16| GetKeyState(i32::from(k)) < 0;
                let mode = me.slot.borrow().opt.input;
                if vk == u32::from(VK_ESCAPE.0) {
                    if down {
                        me.slot.borrow_mut().escape();
                        me.flush();
                        if let Some(d) = deps() {
                            (d.focus_owner)();
                        }
                    }
                    if mode != Input::Full {
                        a.SetHandled(true)?;
                    }
                    return Ok(());
                }
                let k = Key { vk, control: held(VK_CONTROL.0), alt: held(VK_MENU.0), shift: held(VK_SHIFT.0), meta: held(VK_LWIN.0) || held(VK_RWIN.0) };
                if !shortcut_allowed(mode, k) {
                    a.SetHandled(true)?;
                }
                Ok(())
            })),
            &mut t,
        )?;
        for on in [true, false] {
            let me = self.clone();
            let h = webview2_com::FocusChangedEventHandler::create(Box::new(move |_, _| {
                me.focused.set(on);
                Ok(())
            }));
            if on {
                controller.add_GotFocus(&h, &mut t)?;
            } else {
                controller.add_LostFocus(&h, &mut t)?;
            }
        }
        Ok(())
    }

    // ── the debugging session ──

    fn cdp(&self, session: &str, method: &str, params: Value, then: impl FnOnce(Option<Value>) + 'static) {
        let core = self.view.borrow().as_ref().map(|v| v.core.clone());
        let Some(c) = core.and_then(|c| c.cast::<ICoreWebView2_11>().ok()) else { return then(None) };
        let h = webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |r, json: String| {
            then(r.ok().and_then(|()| serde_json::from_str(&json).ok()));
            Ok(())
        }));
        let _ = unsafe { c.CallDevToolsProtocolMethodForSession(&HSTRING::from(session), &HSTRING::from(method), &HSTRING::from(params.to_string()), &h) };
    }
    fn tell(&self, session: &str, method: &str, params: Value) {
        self.cdp(session, method, params, |_| {});
    }

    unsafe fn listen(self: &Rc<Self>, core: &ICoreWebView2) -> windows::core::Result<Vec<ICoreWebView2DevToolsProtocolEventReceiver>> {
        let mut all = Vec::new();
        for name in ["Fetch.requestPaused", "Fetch.authRequired", "Page.frameNavigated", "Page.navigatedWithinDocument", "Page.frameRequestedNavigation", "Page.domContentEventFired", "Page.loadEventFired", "Target.attachedToTarget", "Target.detachedFromTarget", "Runtime.bindingCalled"] {
            let r = core.GetDevToolsProtocolEventReceiver(&HSTRING::from(name))?;
            let me = self.clone();
            let mut t = 0i64;
            r.add_DevToolsProtocolEventReceived(
                &webview2_com::DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, a| {
                    let Some(a) = a else { return Ok(()) };
                    let p: Value = serde_json::from_str(&text(|p| a.ParameterObjectAsJson(p))).unwrap_or(Value::Null);
                    let session = a.cast::<ICoreWebView2DevToolsProtocolEventReceivedEventArgs2>().map(|a| text(|p| a.SessionId(p))).unwrap_or_default();
                    if !me.gone.get() {
                        me.event(name, &p, &session);
                    }
                    Ok(())
                })),
                &mut t,
            )?;
            all.push(r);
        }
        Ok(all)
    }

    fn event(self: &Rc<Self>, name: &str, p: &Value, session: &str) {
        let main = |id: &Value| session.is_empty() && id.as_str().is_some_and(|f| f == *self.main_frame.borrow());
        match name {
            "Fetch.requestPaused" => self.paused(p, session, main(&p["frameId"])),
            // Our own proxy wants its password; a website that asks for one is told no, and its 401 ends the page like any refusal.
            // Answered here and not in BasicAuthenticationRequested: that event comes only after the 407 was taken for the page's own answer.
            "Fetch.authRequired" => {
                let c = &p["authChallenge"];
                let answer = if c["source"] == "Proxy" && c["realm"] == self.realm.as_str() {
                    json!({ "response": "ProvideCredentials", "username": self.user, "password": self.pass })
                } else {
                    json!({ "response": "CancelAuth" })
                };
                self.tell(session, "Fetch.continueWithAuth", json!({ "requestId": p["requestId"], "authChallengeResponse": answer }));
            }
            "Page.frameNavigated" => {
                let f = &p["frame"];
                if main(&f["id"]) && f["unreachableUrl"].is_null() && f["url"] != "about:blank" {
                    if !self.committed_once.replace(true) {
                        self.tell("", "Page.resetNavigationHistory", json!({})); // the view's empty first page is not a place to go back to
                    }
                    let seen = self.seen(f["url"].as_str().unwrap_or(""));
                    let scroll = self.slot.borrow_mut().committed(seen);
                    self.scroll_to.set(if scroll { self.slot.borrow().opt.start } else { None });
                    self.flush();
                }
            }
            "Page.navigatedWithinDocument" => {
                if main(&p["frameId"]) {
                    let seen = self.seen(p["url"].as_str().unwrap_or(""));
                    self.slot.borrow_mut().in_page(seen, now());
                    self.flush();
                }
            }
            "Page.frameRequestedNavigation" => {
                if main(&p["frameId"]) {
                    self.slot.borrow_mut().reason(p["reason"].as_str().unwrap_or(""));
                }
            }
            "Page.domContentEventFired" if session.is_empty() && self.committed_once.get() => {
                let me = self.clone();
                self.ask_page(&page_text().facts, move |v| {
                    if v["adult"] == true {
                        me.slot.borrow_mut().stop("adult");
                        me.flush();
                    }
                });
            }
            "Page.loadEventFired" if session.is_empty() && self.committed_once.get() => {
                if let Some(y) = self.scroll_to.take() {
                    self.ask_page(&format!("scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * {})", y / 100.0), |_| {});
                }
                self.look();
                self.slot.borrow_mut().loaded();
                self.flush();
            }
            "Target.attachedToTarget" => {
                let s = p["sessionId"].as_str().unwrap_or("").to_owned();
                match p["targetInfo"]["type"].as_str().unwrap_or("") {
                    "iframe" => {
                        self.sessions.borrow_mut().insert(s.clone());
                        let me = self.clone();
                        // A frame that cannot be locked down stays stopped.
                        self.dress(s.clone(), move |ok| {
                            if ok {
                                me.tell(&s, "Runtime.runIfWaitingForDebugger", json!({}));
                            }
                        });
                    }
                    "service_worker" | "shared_worker" | "page" | "tab" => self.tell("", "Target.closeTarget", json!({ "targetId": p["targetInfo"]["targetId"] })),
                    _ => self.tell(&s, "Runtime.runIfWaitingForDebugger", json!({})),
                }
            }
            "Target.detachedFromTarget" => {
                let s = p["sessionId"].as_str().unwrap_or("");
                self.sessions.borrow_mut().remove(s);
                self.guards.borrow_mut().remove(s);
            }
            "Runtime.bindingCalled" if p["name"] == SAY => {
                self.slot.borrow_mut().said(p["payload"].as_str().unwrap_or(""), now());
                self.flush();
            }
            _ => {}
        }
    }

    /// A document (the page or a frame) is about to be asked for, or its answer is here.
    fn paused(self: &Rc<Self>, p: &Value, session: &str, main: bool) {
        let id = p["requestId"].clone();
        let refuse = || self.tell(session, "Fetch.failRequest", json!({ "requestId": id, "errorReason": "BlockedByClient" }));
        let Some(status) = p["responseStatusCode"].as_u64() else {
            if !p["responseErrorReason"].is_null() {
                return self.tell(session, "Fetch.continueRequest", json!({ "requestId": id }));
            }
            let url = p["request"]["url"].as_str().unwrap_or("");
            let v = self.slot.borrow_mut().navigating(url, main, true, false, now());
            return match v {
                Verdict::Allow => self.tell(session, "Fetch.continueRequest", json!({ "requestId": id })),
                Verdict::Upgrade(to) => self.tell(session, "Fetch.fulfillRequest", json!({ "requestId": id, "responseCode": 307, "responseHeaders": [{ "name": "Location", "value": to }] })),
                Verdict::Refuse => refuse(),
            };
        };
        if (300..400).contains(&status) && status != 304 {
            return self.tell(session, "Fetch.continueRequest", json!({ "requestId": id })); // the next address is asked about again
        }
        let list: Vec<(String, String)> = p["responseHeaders"].as_array().into_iter().flatten().filter_map(|h| Some((h["name"].as_str()?.to_owned(), h["value"].as_str()?.to_owned()))).collect();
        let Some(list) = document_headers(&list) else {
            refuse();
            if main {
                self.slot.borrow_mut().stop("adult");
                self.flush();
            }
            return;
        };
        if main && !self.slot.borrow_mut().answered(status as u16) {
            refuse();
            return self.flush();
        }
        let headers: Vec<Value> = list.iter().map(|(n, v)| json!({ "name": n, "value": v })).collect();
        let mut a = json!({ "requestId": id, "responseCode": status, "responseHeaders": headers });
        if let Some(t) = p["responseStatusText"].as_str().filter(|t| !t.is_empty()) {
            a["responsePhrase"] = json!(t);
        }
        self.tell(session, "Fetch.continueResponse", a);
    }

    /// One page or frame of another site: our scripts, the stop before every document, no file picker, and the same for what is below it.
    fn dress(self: &Rc<Self>, s: String, done: impl FnOnce(bool) + 'static) {
        let t = page_text();
        let (dark, input) = { let o = &self.slot.borrow().opt; (o.dark, o.input) };
        let world = json!({ "source": t.guard(input), "worldName": GUARD_WORLD, "runImmediately": true });
        let any = |stage: &str| json!({ "urlPattern": "*", "resourceType": "Document", "requestStage": stage });
        // (method, parameters, must work)
        let mut steps = vec![
            ("Page.enable", json!({}), true),
            ("Runtime.enable", json!({}), true), // without it the guard script's words (below) never arrive
            ("Runtime.addBinding", json!({ "name": SAY, "executionContextName": GUARD_WORLD }), false),
            ("Page.addScriptToEvaluateOnNewDocument", json!({ "source": format!("{}\n{NO_BRIDGE}", t.harden), "runImmediately": true }), true),
            ("Page.addScriptToEvaluateOnNewDocument", world, true),
            ("Page.setInterceptFileChooserDialog", json!({ "enabled": true }), false),
            ("Emulation.setEmulatedMedia", scheme(dark), false),
            ("Emulation.setUserAgentOverride", self.ua_override(), false),
            ("Fetch.enable", json!({ "patterns": [any("Request"), any("Response")], "handleAuthRequests": true }), true),
            ("Target.setAutoAttach", json!({ "autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true }), true),
        ];
        if s.is_empty() {
            steps.push(("Input.setIgnoreInputEvents", json!({ "ignore": input == Input::View }), true));
        }
        struct Count {
            left: usize,
            ok: bool,
            done: Option<Box<dyn FnOnce(bool)>>,
        }
        let c = Rc::new(RefCell::new(Count { left: steps.len(), ok: true, done: Some(Box::new(done)) }));
        for (i, (method, params, must)) in steps.into_iter().enumerate() {
            let (c, me, s2) = (c.clone(), self.clone(), s.clone());
            self.cdp(&s, method, params, move |r| {
                if must && r.is_none() {
                    crate::hlog!("web slot: {method} failed");
                }
                if let (3, Some(id)) = (i, r.as_ref().and_then(|r| r["identifier"].as_str())) {
                    me.guards.borrow_mut().insert(s2, id.to_owned());
                }
                let end = {
                    let mut c = c.borrow_mut();
                    c.left -= 1;
                    c.ok &= !must || r.is_some();
                    if c.left == 0 { c.done.take().map(|d| (d, c.ok)) } else { None }
                };
                if let Some((d, ok)) = end {
                    d(ok);
                }
            });
        }
    }

    /// A plain Chrome also in the newer headers, which would say "WebView2" by themselves.
    fn ua_override(&self) -> Value {
        let (v, mobile) = (self.chrome.get().to_string(), self.slot.borrow().opt.mobile);
        let b = |full: bool| json!([{ "brand": "Chromium", "version": if full { format!("{v}.0.0.0") } else { v.clone() } }, { "brand": "Not_A Brand", "version": if full { "24.0.0.0" } else { "24" } }]);
        json!({ "userAgent": self.ua(), "acceptLanguage": "en-US,en", "platform": if mobile { "Linux armv81" } else { "Win32" }, "userAgentMetadata": { "brands": b(false), "fullVersionList": b(true), "platform": if mobile { "Android" } else { "Windows" }, "platformVersion": if mobile { "10.0.0" } else { "15.0.0" }, "architecture": if mobile { "" } else { "x86" }, "model": "", "mobile": mobile, "bitness": if mobile { "" } else { "64" }, "wow64": false } })
    }

    fn ask_page(self: &Rc<Self>, code: &str, then: impl FnOnce(Value) + 'static) {
        let (me, code) = (self.clone(), code.to_owned());
        let frame = self.main_frame.borrow().clone();
        self.cdp("", "Page.createIsolatedWorld", json!({ "frameId": frame, "worldName": "cl-web-facts" }), move |r| {
            let Some(w) = r.and_then(|r| r["executionContextId"].as_i64()) else { return };
            me.cdp("", "Runtime.evaluate", json!({ "expression": code, "contextId": w, "returnByValue": true }), move |r| then(r.map(|r| r["result"]["value"].clone()).unwrap_or(Value::Null)));
        });
    }

    // ── what the app may change ──

    fn seen(&self, url: &str) -> Seen {
        let (mut b, mut f) = (BOOL::default(), BOOL::default());
        if let Some(v) = &*self.view.borrow() {
            unsafe {
                let _ = v.core.CanGoBack(&mut b);
                let _ = v.core.CanGoForward(&mut f);
            }
        }
        Seen { url: url.to_owned(), can_back: b.as_bool(), can_forward: f.as_bool() }
    }
    /// Back and forward change a little after the page does.
    fn look(&self) {
        let url = self.slot.borrow().seen.url.clone();
        let s = self.seen(&url);
        self.slot.borrow_mut().see(s);
    }

    fn load(&self, url: &str) {
        let core = self.view.borrow().as_ref().map(|v| v.core.clone());
        if core.is_none_or(|c| unsafe { c.Navigate(&HSTRING::from(url)) }.is_err()) {
            self.broken();
        }
    }

    fn navigate(self: &Rc<Self>, o: Open) {
        let (url, layout) = (o.url.clone(), self.slot.borrow().opt.mobile != o.mobile);
        let before = self.slot.borrow().opt.clone();
        self.slot.borrow_mut().opt = o;
        if layout {
            let core = self.view.borrow().as_ref().map(|v| v.core.clone());
            let s = core.and_then(|c| unsafe { c.Settings() }.ok()).and_then(|s| s.cast::<ICoreWebView2Settings2>().ok());
            if let Some(s) = s {
                let _ = unsafe { s.SetUserAgent(&HSTRING::from(self.ua())) };
            }
            for s in self.all_sessions() {
                self.tell(&s, "Emulation.setUserAgentOverride", self.ua_override());
            }
        }
        self.apply(&before);
        let go = self.slot.borrow_mut().begin(now());
        self.flush();
        if go {
            self.load(&url);
        }
    }

    fn change(self: &Rc<Self>, c: Change) {
        let before = self.slot.borrow().opt.clone();
        self.look();
        self.slot.borrow_mut().change(c);
        self.apply(&before);
        self.flush();
    }

    fn all_sessions(&self) -> Vec<String> {
        self.sessions.borrow().iter().cloned().collect()
    }

    fn apply(self: &Rc<Self>, before: &Open) {
        let o = self.slot.borrow().opt.clone();
        self.look_and_sound();
        if before.input != o.input {
            self.tell("", "Input.setIgnoreInputEvents", json!({ "ignore": o.input == Input::View }));
            if o.input != Input::Full && self.focused.get() {
                if let Some(d) = deps() {
                    (d.focus_owner)();
                }
            }
            for s in self.all_sessions() {
                let (me, s2) = (self.clone(), s.clone());
                self.cdp(&s, "Page.addScriptToEvaluateOnNewDocument", json!({ "source": page_text().guard(o.input), "worldName": GUARD_WORLD, "runImmediately": true }), move |r| {
                    let Some(id) = r.and_then(|r| r["identifier"].as_str().map(str::to_owned)) else { return me.broken() };
                    if let Some(old) = me.guards.borrow_mut().insert(s2.clone(), id) {
                        me.tell(&s2, "Page.removeScriptToEvaluateOnNewDocument", json!({ "identifier": old }));
                    }
                });
            }
        }
        if before.dark != o.dark {
            for s in self.all_sessions() {
                self.tell(&s, "Emulation.setEmulatedMedia", scheme(o.dark));
            }
        }
    }

    fn look_and_sound(&self) {
        let o = self.slot.borrow().opt.clone();
        // "Look only" is a window that takes no input at all, whatever the browser in it thinks.
        let _ = unsafe { EnableWindow(self.frame, o.input != Input::View) };
        let Some((c, core)) = self.view.borrow().as_ref().map(|v| (v.controller.clone(), v.core.clone())) else { return };
        unsafe {
            if let Ok(c2) = c.cast::<ICoreWebView2Controller2>() {
                let g = if o.dark { 0x11 } else { 0xFF };
                let _ = c2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 255, R: g, G: g, B: g });
            }
            let _ = c.SetZoomFactor(o.zoom);
            if let Ok(c8) = core.cast::<ICoreWebView2_8>() {
                let _ = c8.SetIsMuted(!o.sound);
            }
        }
    }

    /// None hides the page (a dialog of Cipherline is over it, or the app wants the space).
    fn place(&self, r: Option<Rect>) {
        self.rect.set(r);
        if self.gone.get() {
            return;
        }
        let c = self.view.borrow().as_ref().map(|v| v.controller.clone());
        let scale = deps().and_then(|d| (d.window)()).map(|(_, s)| s);
        unsafe {
            if self.shot {
                let _ = SetWindowPos(self.frame, Some(HWND_BOTTOM), 0, 0, SHOT_WIDTH, SHOT_HEIGHT, SWP_NOACTIVATE);
                let _ = ShowWindow(self.frame, SW_SHOWNA);
                if let Some(c) = &c {
                    let _ = c.SetBounds(RECT { left: 0, top: 0, right: SHOT_WIDTH, bottom: SHOT_HEIGHT });
                    let _ = c.SetIsVisible(true);
                }
                self.slot.borrow_mut().placed(true, now());
                return;
            }
            let (Some(r), Some(z)) = (r, scale) else {
                let _ = ShowWindow(self.frame, SW_HIDE);
                if let Some(c) = &c {
                    let _ = c.SetIsVisible(false);
                }
                self.slot.borrow_mut().placed(false, now());
                if self.focused.get() {
                    if let Some(d) = deps() {
                        (d.focus_owner)();
                    }
                }
                return;
            };
            let px = |v: f64| (v * z).round() as i32;
            let (w, h, rad) = (px(r.width), px(r.height), px(r.radius));
            let _ = SetWindowPos(self.frame, Some(HWND_TOP), px(r.x), px(r.y), w, h, SWP_NOACTIVATE);
            let rgn = if rad > 0 { Some(CreateRoundRectRgn(0, 0, w + 1, h + 1, rad * 2, rad * 2)) } else { None };
            let _ = SetWindowRgn(self.frame, rgn, true);
            let _ = ShowWindow(self.frame, SW_SHOWNA);
            if let Some(c) = &c {
                let _ = c.SetBounds(RECT { left: 0, top: 0, right: w, bottom: h });
                let _ = c.SetIsVisible(true);
            }
            self.slot.borrow_mut().placed(true, now());
        }
    }

    fn go(self: &Rc<Self>, to: Go) {
        match to {
            Go::Start => {
                let u = self.slot.borrow().opt.url.clone();
                self.slot.borrow_mut().loading(now());
                self.flush();
                self.load(&u);
            }
            Go::Reload => {
                self.slot.borrow_mut().loading(now());
                self.flush();
                if let Some(c) = self.view.borrow().as_ref().map(|v| v.core.clone()) {
                    let _ = unsafe { c.Reload() };
                }
            }
            Go::Back | Go::Forward => {
                let me = self.clone();
                self.cdp("", "Page.getNavigationHistory", json!({}), move |r| {
                    let Some(r) = r else { return };
                    let i = r["currentIndex"].as_i64().unwrap_or(0) + if to == Go::Back { -1 } else { 1 };
                    let Some(e) = usize::try_from(i).ok().and_then(|i| r["entries"].get(i).cloned()) else { return };
                    // The list may have changed since.
                    if !me.slot.borrow().may_return_to(e["url"].as_str().unwrap_or("")) {
                        return;
                    }
                    me.slot.borrow_mut().loading(now());
                    me.flush();
                    me.tell("", "Page.navigateToHistoryEntry", json!({ "entryId": e["id"] }));
                });
            }
        }
    }

    /// A picture of the page for the moment something of Cipherline has to be drawn over it (JPEG, base64).
    fn still(&self, tx: Sender<Result<Value, String>>) {
        self.cdp("", "Page.captureScreenshot", json!({ "format": "jpeg", "quality": 82, "optimizeForSpeed": true }), move |r| {
            let _ = tx.send(Ok(r.map(|r| r["data"].clone()).unwrap_or(Value::Null)));
        });
    }

    /// The keyboard into the page, asked for by the member in our own window. Esc brings it back.
    fn focus(&self) {
        if self.slot.borrow().opt.input != Input::View && self.slot.borrow().visible() {
            if let Some(v) = &*self.view.borrow() {
                let _ = unsafe { v.controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) };
            }
        }
    }

    fn tick(&self) {
        let n = self.ticks.get().wrapping_add(1);
        self.ticks.set(n);
        let memory = if n % 5 == 0 { self.memory() } else { None };
        self.slot.borrow_mut().tick(now(), memory);
        self.flush();
    }
    /// Bytes of every page process of this website's own browser.
    fn memory(&self) -> Option<u64> {
        let env: ICoreWebView2Environment8 = self.view.borrow().as_ref()?.env.cast().ok()?;
        unsafe {
            let list = env.GetProcessInfos().ok()?;
            let mut n = 0u32;
            list.Count(&mut n).ok()?;
            let mut sum = 0;
            for i in 0..n {
                let p = list.GetValueAtIndex(i).ok()?;
                let (mut kind, mut pid) = (COREWEBVIEW2_PROCESS_KIND::default(), 0i32);
                let _ = p.Kind(&mut kind);
                let _ = p.ProcessId(&mut pid);
                if kind == COREWEBVIEW2_PROCESS_KIND_RENDERER {
                    sum += working_set(pid as u32).unwrap_or(0);
                }
            }
            Some(sum)
        }
    }

    /// The view, its browser, the proxy and the profile folder all go.
    fn teardown(&self) {
        if self.gone.replace(true) {
            return;
        }
        let _ = ACTIVE.compare_exchange(self.serial, 0, Ordering::SeqCst, Ordering::SeqCst);
        if self.focused.get() {
            if let Some(d) = deps() {
                (d.focus_owner)();
            }
        }
        let v = self.view.borrow_mut().take();
        unsafe {
            let _ = ShowWindow(self.frame, SW_HIDE);
            if let Some(v) = v {
                let _ = v.controller.Close();
            }
            let _ = DestroyWindow(self.frame);
        }
        let (proxy, dir) = (self.proxy.borrow_mut().take(), self.dir.clone());
        let _ = std::thread::Builder::new().name("cl-web-clean".into()).spawn(move || {
            drop(proxy); // closes every connection
            // The browser process holds its folder for a moment after the view is gone.
            for _ in 0..60 {
                if std::fs::remove_dir_all(&dir).is_ok() || !dir.exists() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(500));
            }
        });
    }
}

const SHOT_WIDTH: i32 = 1280;
const SHOT_HEIGHT: i32 = 720;
const SNAPSHOT_MS: u64 = 8000;
/// A page that never finishes loading is pictured as it is at this point.
const LOAD_MS: u64 = 6000;
const SETTLE_MS: u64 = 1200;

/// The picture of a page on a card (Electron web/snapshot.ts): a second, throw-away view loads the page's saved starting
/// address with the same proxy, rules, adult label and refusals, is pictured, and goes. No picture is an ordinary answer
/// (null). Runs off the UI thread.
fn snapshot(d: &'static Deps, o: Open) -> Result<Value, String> {
    static BUSY: AtomicBool = AtomicBool::new(false);
    if BUSY.swap(true, Ordering::SeqCst) {
        return Ok(Value::Null);
    }
    let out = take_picture(d, o);
    (d.post)(Box::new(|| {
        if let Some(p) = SHOT.with(|s| s.borrow_mut().take()) {
            p.teardown();
        }
    }));
    BUSY.store(false, Ordering::SeqCst);
    Ok(out.unwrap_or(Value::Null))
}

/// One question to the view being pictured, on the UI thread, answered here.
fn ask_shot<T: Send + 'static>(d: &Deps, until: Instant, f: impl FnOnce(&Rc<Page>, Sender<T>) + Send + 'static) -> Option<T> {
    let (tx, rx) = channel::<T>();
    (d.post)(Box::new(move || {
        if let Some(p) = SHOT.with(|s| s.borrow().clone()).filter(|p| !p.gone.get()) {
            f(&p, tx);
        }
    }));
    rx.recv_timeout(until.saturating_duration_since(Instant::now())).ok()
}

fn take_picture(d: &'static Deps, o: Open) -> Option<Value> {
    let began = Instant::now();
    let until = began + Duration::from_millis(SNAPSHOT_MS);
    let (tx, rx) = channel::<bool>();
    (d.post)(Box::new(move || {
        let Ok(p) = Page::start(o, true) else { return };
        SHOT.with(|x| *x.borrow_mut() = Some(p.clone()));
        let go = p.slot.borrow_mut().begin(now());
        if go {
            p.create();
        }
        p.flush();
        let _ = tx.send(go);
    }));
    if !rx.recv_timeout(Duration::from_millis(SNAPSHOT_MS)).ok()? {
        return None;
    }
    let phase = || ask_shot(d, until, |p, tx| { let s = p.slot.borrow(); let _ = tx.send((s.state(), s.committed_page())); });
    loop {
        let (state, committed) = phase()?;
        match state {
            State::Ready => break,
            State::Loading if began.elapsed() < Duration::from_millis(LOAD_MS) => std::thread::sleep(Duration::from_millis(100)),
            State::Loading if committed => break,
            _ => return None,
        }
    }
    ask_shot::<()>(d, until, |p, tx| {
        p.cdp("", "Emulation.setDeviceMetricsOverride", json!({ "width": SHOT_WIDTH, "height": SHOT_HEIGHT, "deviceScaleFactor": 1, "mobile": false }), move |_| { let _ = tx.send(()); });
    })?;
    std::thread::sleep(Duration::from_millis(SETTLE_MS));
    if phase()?.0 == State::Stopped {
        return None;
    }
    let adult = ask_shot(d, until, |p, tx| p.ask_page(&page_text().facts, move |v| { let _ = tx.send(v["adult"] == true); }))?;
    let banner = ask_shot(d, until, |p, tx| p.ask_page(BANNER_SCRIPT, move |v| { let _ = tx.send(v == true); }))?;
    if adult || banner {
        return None;
    }
    let png = ask_shot(d, until, |p, tx| {
        let clip = json!({ "x": 0, "y": 0, "width": SHOT_WIDTH, "height": SHOT_HEIGHT, "scale": 0.5 });
        p.cdp("", "Page.captureScreenshot", json!({ "format": "png", "clip": clip }), move |r| { let _ = tx.send(r.and_then(|r| r["data"].as_str().map(str::to_owned))); });
    })??;
    if phase()?.0 == State::Stopped {
        return None;
    }
    card_picture(&B64.decode(png).ok()?)
}

/// The capture as the card's JPEG, small enough for readers to take it.
fn card_picture(png_bytes: &[u8]) -> Option<Value> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(png_bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let mut buf = vec![0; reader.output_buffer_size()?.min(16 << 20)];
    let info = reader.next_frame(&mut buf).ok()?;
    let (kind, bytes) = match info.color_type {
        png::ColorType::Rgb => (jpeg_encoder::ColorType::Rgb, 3),
        png::ColorType::Rgba => (jpeg_encoder::ColorType::Rgba, 4),
        _ => return None,
    };
    let pixels = &buf[..info.buffer_size()];
    let (w, h) = (u16::try_from(info.width).ok()?, u16::try_from(info.height).ok()?);
    if nearly_blank(pixels, bytes) {
        return None;
    }
    for quality in [82, 68, 52, 36] {
        let mut out = Vec::new();
        jpeg_encoder::Encoder::new(&mut out, quality).encode(pixels, w, h, kind).ok()?;
        if !out.is_empty() && out.len() <= PICTURE_MAX_BYTES {
            return Some(json!({ "bytes": B64.encode(out), "width": info.width, "height": info.height }));
        }
    }
    None
}

fn scheme(dark: bool) -> Value {
    json!({ "features": [{ "name": "prefers-color-scheme", "value": if dark { "dark" } else { "light" } }] })
}

unsafe fn make_frame(owner: HWND) -> windows::core::Result<HWND> {
    static REGISTERED: OnceLock<()> = OnceLock::new();
    let inst = GetModuleHandleW(None)?;
    REGISTERED.get_or_init(|| {
        let c = WNDCLASSW { lpfnWndProc: Some(frame_proc), hInstance: inst.into(), lpszClassName: CLASS, ..Default::default() };
        RegisterClassW(&c);
    });
    let h = CreateWindowExW(WINDOW_EX_STYLE(0), CLASS, w!(""), WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS, 0, 0, 10, 10, Some(owner), None, Some(inst.into()), None)?;
    SetTimer(Some(h), 1, 1000, None);
    Ok(h)
}

fn working_set(pid: u32) -> Option<u64> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut m = PROCESS_MEMORY_COUNTERS::default();
        let ok = GetProcessMemoryInfo(h, &mut m, std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32).is_ok();
        let _ = CloseHandle(h);
        ok.then_some(m.WorkingSetSize as u64)
    }
}

/// The test rig asks the page things the app never may.
#[doc(hidden)]
pub mod rig {
    use super::*;
    pub fn eval(code: String, tx: Sender<Value>) {
        match current() {
            Some(p) => p.cdp("", "Runtime.evaluate", json!({ "expression": code, "awaitPromise": true, "returnByValue": true, "userGesture": true }), move |r| {
                let _ = tx.send(r.map(|r| if r["exceptionDetails"].is_null() { r["result"]["value"].clone() } else { json!("error") }).unwrap_or(json!("closed")));
            }),
            None => {
                let _ = tx.send(json!("closed"));
            }
        }
    }
    pub fn cdp(method: String, params: Value, tx: Sender<Value>) {
        match current() {
            Some(p) => p.cdp("", &method, params, move |r| { let _ = tx.send(r.unwrap_or(Value::Null)); }),
            None => { let _ = tx.send(json!("closed")); }
        }
    }
    /// Proxy port, whether the page holds the keyboard, its profile folder, and how it stands.
    pub fn facts() -> Value {
        current().map_or(Value::Null, |p| json!({ "port": p.port, "focused": p.focused.get(), "dir": p.dir.to_string_lossy(), "url": p.slot.borrow().seen.url, "gone": p.gone.get(), "memory": p.memory() }))
    }
}
