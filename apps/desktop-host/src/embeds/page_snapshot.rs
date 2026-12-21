//! Page snapshots for link previews (unfurl/page-snapshot.ts). Owner, 2026-11-23: "I want all pages to have
//! a preview"; decision (a): when a page publishes no preview picture, the SENDER's app takes a screenshot
//! of the page.
//!
//! Only ever for a URL the unfurler just read as a real page without a picture (`snapshot: true`; the IPC
//! layer refuses any other URL), only while "Generate link previews" is on, and on the SENDER's device: the
//! picture then travels inside the end-to-end encrypted message like any thumbnail (re-encoded to WebP by
//! the renderer). Receivers never load the page.
//!
//! This file is everything about a snapshot that needs no window, so it is unit-tested on any host:
//!
//! - [`SnapshotQueue`]: one snapshot at a time, queued (at most [`MAX_QUEUED`] waiting), each cancellable
//!   by its token (the renderer cancels when the link leaves the draft), each under a watchdog;
//! - [`request_decision`] / [`site_of`]: the window's navigation / request policy;
//! - [`run_snapshot`]: the timeline (load + settle within the hard cap, then judge the page and scale the
//!   picture to 1200x675) over an abstract [`SnapshotPage`];
//! - [`box_resize`]: the scaler.
//!
//! The window itself is `src/snapshot_host.rs` (Windows: a hidden WebView2 window in a fresh temporary
//! profile whose every request goes through `snapshot_proxy`). Where there is no such window the answer is
//! the renderer's documented failure shape `{ ok: false, reason: 'failed' }`.
//!
//! What the window locks down (Electron's list, and what Next matches): its own temporary profile folder
//! (so its own browser process and no cookies / cache / storage / service workers shared with the app or
//! with any other snapshot; deleted afterwards), in-private, no Cipherline init script or IPC capability,
//! JavaScript ON (most pages draw nothing without it), every permission denied, every popup denied, every
//! download cancelled, HTTP auth prompts cancelled, script dialogs off, devtools off, audio muted, no
//! navigation after the first load (and none to another site or a sign-in page during it), WebRTC may not
//! use UDP outside the proxy, a normal desktop Chrome UA; every request through the guarded loopback proxy.

use super::snapshot_verdict::{clean_facts, is_login_url, judge_page, pixel_uniformity, PageFacts, Verdict, VerdictInput, PAGE_FACTS_SCRIPT};
use serde_json::Value;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

pub const VIEWPORT: (u32, u32) = (1280, 720);
pub const OUTPUT: (u32, u32) = (1200, 675);
/// From load start to capture, whatever the page does.
pub const HARD_CAP: Duration = Duration::from_millis(4000);
/// After the load finished, for late layout / fonts / hero images.
pub const SETTLE: Duration = Duration::from_millis(700);
/// The whole job (capture + judging included) before the window is killed.
pub const WATCHDOG: Duration = Duration::from_millis(7000);
/// Tunnels (a stand-in for Electron's request count: one HTTP/2 tunnel carries many requests).
pub const MAX_TUNNELS: u64 = 300;
pub const MAX_BYTES: u64 = 20 * 1024 * 1024;
pub const MAX_REDIRECTS: u32 = 5;
/// Snapshots waiting behind the running one.
pub const MAX_QUEUED: usize = 6;
const POLL: Duration = Duration::from_millis(25);

#[derive(Debug, Clone, PartialEq)]
pub enum SnapshotResult {
    Ok { png: Vec<u8>, width: u32, height: u32, ms: u64 },
    /// The renderer's failure words: login | bot-wall | error | blank | failed | timeout | cancelled | busy | invalid | not-eligible.
    Fail(&'static str),
}

/// A cancellation flag shared with the running job.
#[derive(Clone, Default)]
pub struct Cancel(Arc<AtomicBool>);

impl Cancel {
    pub fn new() -> Self {
        Cancel::default()
    }
    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

// ── The queue ──────────────────────────────────────────────────────────────

/// Runs one snapshot (blocking). Must return soon after `cancel` is set and destroy whatever it opened.
pub trait Runner: Send + Sync + 'static {
    fn run(&self, url: &str, cancel: &Cancel) -> SnapshotResult;
}

struct Job {
    url: String,
    token: String,
    cancel: Cancel,
    waiters: Vec<Sender<SnapshotResult>>,
}

struct QState {
    queued: VecDeque<Job>,
    running: Option<(String, String, Cancel, Vec<Sender<SnapshotResult>>)>,
}

pub struct SnapshotQueue {
    state: Arc<(Mutex<QState>, Condvar)>,
    max_queued: usize,
}

impl SnapshotQueue {
    pub fn new(runner: Arc<dyn Runner>) -> Self {
        Self::with(runner, MAX_QUEUED, WATCHDOG + Duration::from_secs(1))
    }

    pub fn with(runner: Arc<dyn Runner>, max_queued: usize, watchdog: Duration) -> Self {
        let state = Arc::new((Mutex::new(QState { queued: VecDeque::new(), running: None }), Condvar::new()));
        let st = state.clone();
        let _ = std::thread::Builder::new().name("cl-snapshots".into()).spawn(move || loop {
            let job = {
                let (m, cv) = &*st;
                let mut g = m.lock().unwrap();
                loop {
                    if let Some(j) = g.queued.pop_front() {
                        g.running = Some((j.url.clone(), j.token.clone(), j.cancel.clone(), j.waiters));
                        break (j.url, j.cancel);
                    }
                    g = cv.wait(g).unwrap();
                }
            };
            let (url, cancel) = job;
            // The watchdog: a page that hangs its renderer cannot hold the queue; the cancel flag makes the
            // runner destroy its window, and the queue moves on without waiting for a runner that is stuck.
            let (tx, rx) = channel();
            let (r, c2, u2) = (runner.clone(), cancel.clone(), url.clone());
            let _ = std::thread::Builder::new().name("cl-snapshot-run".into()).spawn(move || {
                let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| r.run(&u2, &c2))).unwrap_or(SnapshotResult::Fail("failed"));
                let _ = tx.send(res);
            });
            let mut result = match rx.recv_timeout(watchdog) {
                Ok(r) => r,
                Err(_) => {
                    cancel.cancel();
                    SnapshotResult::Fail("timeout")
                }
            };
            if cancel.is_cancelled() && matches!(result, SnapshotResult::Ok { .. }) {
                result = SnapshotResult::Fail("cancelled");
            }
            let waiters = {
                let mut g = st.0.lock().unwrap();
                g.running.take().map(|r| r.3).unwrap_or_default()
            };
            for w in waiters {
                let _ = w.send(result.clone());
            }
        });
        SnapshotQueue { state, max_queued }
    }

    /// Queue (or join) the snapshot for `token` and wait for its result.
    pub fn request(&self, url: &str, token: &str) -> SnapshotResult {
        let rx: Receiver<SnapshotResult> = {
            let (m, cv) = &*self.state;
            let mut g = m.lock().unwrap();
            let (tx, rx) = channel();
            if let Some(r) = g.running.as_mut().filter(|r| r.1 == token) {
                r.3.push(tx);
            } else if let Some(j) = g.queued.iter_mut().find(|j| j.token == token) {
                j.waiters.push(tx);
            } else if g.queued.len() >= self.max_queued {
                return SnapshotResult::Fail("busy");
            } else {
                g.queued.push_back(Job { url: url.to_owned(), token: token.to_owned(), cancel: Cancel::new(), waiters: vec![tx] });
                cv.notify_one();
            }
            rx
        };
        rx.recv().unwrap_or(SnapshotResult::Fail("failed"))
    }

    /// Cancel a queued or running snapshot. True when there was one.
    pub fn cancel(&self, token: &str) -> bool {
        let mut g = self.state.0.lock().unwrap();
        if let Some(i) = g.queued.iter().position(|j| j.token == token) {
            let j = g.queued.remove(i).unwrap();
            for w in j.waiters {
                let _ = w.send(SnapshotResult::Fail("cancelled"));
            }
            return true;
        }
        if let Some(r) = g.running.as_ref().filter(|r| r.1 == token) {
            r.2.cancel();
            return true;
        }
        false
    }

    /// Test / dev: (running url, queued urls).
    pub fn state(&self) -> (Option<String>, Vec<String>) {
        let g = self.state.0.lock().unwrap();
        (g.running.as_ref().map(|r| r.0.clone()), g.queued.iter().map(|j| j.url.clone()).collect())
    }
}

// ── The request policy ─────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Allow,
    /// A scheme the window never loads.
    Scheme,
    /// A literal private / loopback address, a local name, or an odd port.
    Private,
    /// Over the request cap.
    Cap,
}

/// What the window does with one request / navigation (before the proxy's own checks).
pub fn request_decision(raw: &str, requests_so_far: u64, max_requests: u64) -> Decision {
    if requests_so_far >= max_requests {
        return Decision::Cap;
    }
    let Ok(u) = url::Url::parse(raw) else { return Decision::Scheme };
    if !matches!(u.scheme(), "https" | "wss" | "data" | "blob" | "about") {
        return Decision::Scheme;
    }
    if matches!(u.scheme(), "https" | "wss") {
        let host = u.host_str().unwrap_or("").trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
        let h = host.trim_end_matches('.');
        let private = match host.parse::<std::net::IpAddr>() {
            Ok(ip) => crate::net::is_private_ip(ip),
            Err(_) => h == "localhost" || h.ends_with(".localhost") || h.ends_with(".local") || h.ends_with(".internal") || h.ends_with(".home.arpa") || !h.contains('.'),
        };
        if private || u.port().is_some_and(|p| p != 443) {
            return Decision::Private;
        }
    }
    Decision::Allow
}

/// The registrable-ish site of a host (last two labels; three under a two-letter public suffix like co.uk).
pub fn site_of(raw: &str) -> String {
    let Ok(u) = url::Url::parse(raw) else { return String::new() };
    let host = u.host_str().unwrap_or("").to_ascii_lowercase();
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() <= 2 {
        return host;
    }
    let two = &parts[parts.len() - 2..];
    let short = two[0].len() <= 3 && two[1].len() == 2; // co.uk, com.au, co.jp
    parts[parts.len() - if short { 3 } else { 2 }..].join(".")
}

// ── The timeline ───────────────────────────────────────────────────────────

/// A decoded screenshot (4 bytes per pixel; the channel order is the page's, the code never depends on it).
pub struct Bitmap {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

/// What the window reports while it loads.
#[derive(Clone, Copy, Debug, Default)]
pub struct PageStatus {
    pub loaded: bool,
    pub dom_ready: bool,
    /// The main frame failed to load (not a cancelled navigation).
    pub failed: bool,
    /// The renderer process died.
    pub gone: bool,
    /// The page (or a redirect) tried to go to a sign-in host / path.
    pub login_seen: bool,
    pub http_status: u16,
}

/// The hidden window, as the timeline sees it.
pub trait SnapshotPage {
    /// Start loading `url` (https).
    fn navigate(&mut self, url: &str) -> Result<(), String>;
    fn status(&self) -> PageStatus;
    /// From now on nothing navigates (the first load is done).
    fn freeze(&mut self);
    /// The facts script's answer (`snapshot_verdict::PAGE_FACTS_SCRIPT`), or None.
    fn run_facts(&mut self, script: &str, timeout: Duration) -> Option<Value>;
    /// The top viewport (1280x720), or None.
    fn capture(&mut self, timeout: Duration) -> Option<Bitmap>;
    fn encode_png(&self, b: &Bitmap) -> Option<Vec<u8>>;
}

fn sleep_until(deadline: Instant, cancel: &Cancel, stop: &dyn Fn() -> bool) {
    while Instant::now() < deadline && !cancel.is_cancelled() && !stop() {
        std::thread::sleep(POLL.min(deadline.saturating_duration_since(Instant::now())));
    }
}

/// Area-average downscale of a 4-byte-per-pixel bitmap (never upscales; equal size = a copy).
pub fn box_resize(src: &Bitmap, dw: u32, dh: u32) -> Bitmap {
    let (sw, sh) = (src.width as usize, src.height as usize);
    if sw == 0 || sh == 0 || dw == 0 || dh == 0 || src.pixels.len() < sw * sh * 4 || (dw as usize >= sw && dh as usize >= sh) {
        return Bitmap { width: src.width, height: src.height, pixels: src.pixels.clone() };
    }
    let (dw, dh) = (dw as usize, dh as usize);
    let mut out = vec![0u8; dw * dh * 4];
    for dy in 0..dh {
        let (y0, y1) = (dy * sh / dh, ((dy + 1) * sh).div_ceil(dh).min(sh).max(dy * sh / dh + 1));
        for dx in 0..dw {
            let (x0, x1) = (dx * sw / dw, ((dx + 1) * sw).div_ceil(dw).min(sw).max(dx * sw / dw + 1));
            let mut acc = [0u32; 4];
            let n = ((y1 - y0) * (x1 - x0)) as u32;
            for y in y0..y1 {
                for x in x0..x1 {
                    let i = (y * sw + x) * 4;
                    for (c, a) in acc.iter_mut().enumerate() {
                        *a += src.pixels[i + c] as u32;
                    }
                }
            }
            let o = (dy * dw + dx) * 4;
            for c in 0..4 {
                out[o + c] = (acc[c] / n.max(1)) as u8;
            }
        }
    }
    Bitmap { width: dw as u32, height: dh as u32, pixels: out }
}

/// One snapshot over `page`: load + settle within the hard cap, then judge and scale. The caller owns the
/// page (and destroys it afterwards, whatever this returns).
pub fn run_snapshot(page: &mut dyn SnapshotPage, url: &str, cancel: &Cancel, counters: &dyn Fn() -> String) -> SnapshotResult {
    let t0 = Instant::now();
    if cancel.is_cancelled() {
        return SnapshotResult::Fail("cancelled");
    }
    if !url::Url::parse(url).is_ok_and(|u| u.scheme() == "https") {
        return SnapshotResult::Fail("invalid");
    }
    if page.navigate(url).is_err() {
        return SnapshotResult::Fail("failed");
    }
    // did-finish-load + settle, within the hard cap.
    let cap = t0 + HARD_CAP;
    sleep_until(cap, cancel, &|| page.status().loaded);
    if cancel.is_cancelled() {
        return SnapshotResult::Fail("cancelled");
    }
    let st = page.status();
    if st.loaded && !st.failed {
        let settle = SETTLE.min(cap.saturating_duration_since(Instant::now())).max(Duration::from_millis(150));
        sleep_until(Instant::now() + settle, cancel, &|| false);
        if cancel.is_cancelled() {
            return SnapshotResult::Fail("cancelled");
        }
    }
    page.freeze(); // from here on nothing navigates
    let st = page.status();
    if st.gone {
        return SnapshotResult::Fail("failed");
    }
    if st.login_seen {
        return SnapshotResult::Fail("login");
    }
    if st.failed {
        return SnapshotResult::Fail("error");
    }
    if !st.dom_ready && !st.loaded {
        return SnapshotResult::Fail("timeout");
    }
    let left = || (t0 + WATCHDOG).saturating_duration_since(Instant::now()).max(Duration::from_millis(200));
    let facts: Option<PageFacts> = page.run_facts(PAGE_FACTS_SCRIPT, Duration::from_millis(1500).min(left())).and_then(|v| clean_facts(&v));
    let image = page.capture(left());
    if cancel.is_cancelled() {
        return SnapshotResult::Fail("cancelled");
    }
    let Some(image) = image.filter(|b| b.width > 0 && b.height > 0 && b.pixels.len() >= (b.width * b.height * 4) as usize) else { return SnapshotResult::Fail("failed") };
    let uniformity = pixel_uniformity(&image.pixels, image.width as usize, image.height as usize, 6);
    // The page's own final URL can also be a sign-in page (a redirect the navigation guard did not see).
    let verdict = judge_page(&VerdictInput { facts: facts.as_ref(), http_status: st.http_status, login_seen: st.login_seen || facts.as_ref().is_some_and(|f| is_login_url(&f.final_url)), uniformity });
    crate::hlog!("snapshot: {} status={} uniform={:.2} {} {}ms", verdict.reason(), st.http_status, uniformity, counters(), t0.elapsed().as_millis());
    if verdict != Verdict::Ok {
        return SnapshotResult::Fail(verdict.reason());
    }
    let out = box_resize(&image, OUTPUT.0, OUTPUT.1);
    match page.encode_png(&out) {
        Some(png) => SnapshotResult::Ok { png, width: out.width, height: out.height, ms: t0.elapsed().as_millis() as u64 },
        None => SnapshotResult::Fail("failed"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::AtomicUsize;

    fn ok_result() -> SnapshotResult {
        SnapshotResult::Ok { png: vec![1], width: 1200, height: 675, ms: 1 }
    }

    /// A runner the test controls: each run blocks until `finish`ed or cancelled.
    struct Controlled {
        runs: Mutex<Vec<(String, Cancel, Sender<SnapshotResult>)>>,
        active: AtomicUsize,
        max_active: AtomicUsize,
    }
    impl Controlled {
        fn new() -> Arc<Self> {
            Arc::new(Controlled { runs: Mutex::new(vec![]), active: AtomicUsize::new(0), max_active: AtomicUsize::new(0) })
        }
        fn urls(&self) -> Vec<String> {
            self.runs.lock().unwrap().iter().map(|r| r.0.clone()).collect()
        }
        fn finish(&self, i: usize, r: SnapshotResult) {
            let _ = self.runs.lock().unwrap()[i].2.send(r);
        }
        fn cancelled(&self, i: usize) -> bool {
            self.runs.lock().unwrap()[i].1.is_cancelled()
        }
    }
    impl Runner for Controlled {
        fn run(&self, url: &str, cancel: &Cancel) -> SnapshotResult {
            let (tx, rx) = channel();
            let a = self.active.fetch_add(1, Ordering::SeqCst) + 1;
            self.max_active.fetch_max(a, Ordering::SeqCst);
            self.runs.lock().unwrap().push((url.to_owned(), cancel.clone(), tx));
            let r = loop {
                if let Ok(r) = rx.recv_timeout(Duration::from_millis(5)) {
                    break r;
                }
                if cancel.is_cancelled() {
                    break SnapshotResult::Fail("cancelled");
                }
            };
            self.active.fetch_sub(1, Ordering::SeqCst);
            r
        }
    }
    fn wait_for(f: impl Fn() -> bool) {
        for _ in 0..400 {
            if f() {
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        panic!("condition never held");
    }
    fn spawn_request(q: &Arc<SnapshotQueue>, url: &'static str, token: &'static str) -> std::thread::JoinHandle<SnapshotResult> {
        let q = q.clone();
        std::thread::spawn(move || q.request(url, token))
    }

    #[test]
    fn one_at_a_time_in_order() {
        let c = Controlled::new();
        let q = Arc::new(SnapshotQueue::new(c.clone()));
        let a = spawn_request(&q, "https://a.example/", "tokenaaaa");
        wait_for(|| c.urls().len() == 1);
        let b = spawn_request(&q, "https://b.example/", "tokenbbbb");
        wait_for(|| q.state().1.len() == 1);
        assert_eq!(q.state(), (Some("https://a.example/".into()), vec!["https://b.example/".into()]));
        c.finish(0, ok_result());
        assert!(matches!(a.join().unwrap(), SnapshotResult::Ok { .. }));
        wait_for(|| c.urls().len() == 2);
        c.finish(1, ok_result());
        assert!(matches!(b.join().unwrap(), SnapshotResult::Ok { .. }));
        assert_eq!(c.max_active.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn cancel_drops_a_queued_one_and_aborts_the_running_one() {
        let c = Controlled::new();
        let q = Arc::new(SnapshotQueue::new(c.clone()));
        let a = spawn_request(&q, "https://a.example/", "tokenaaaa");
        wait_for(|| c.urls().len() == 1);
        let b = spawn_request(&q, "https://b.example/", "tokenbbbb");
        let d = spawn_request(&q, "https://d.example/", "tokendddd");
        wait_for(|| q.state().1.len() == 2);
        assert!(q.cancel("tokenbbbb"));
        assert_eq!(b.join().unwrap(), SnapshotResult::Fail("cancelled"));
        assert!(q.cancel("tokenaaaa"));
        wait_for(|| c.cancelled(0));
        assert_eq!(a.join().unwrap(), SnapshotResult::Fail("cancelled"));
        wait_for(|| c.urls().len() == 2);
        assert_eq!(c.urls(), ["https://a.example/", "https://d.example/"]);
        c.finish(1, ok_result());
        assert!(matches!(d.join().unwrap(), SnapshotResult::Ok { .. }));
        assert!(!q.cancel("tokenzzzz"));
    }

    #[test]
    fn a_picture_that_lands_after_its_cancel_is_not_handed_out() {
        struct Ignoring(Mutex<Option<Sender<()>>>);
        impl Runner for Ignoring {
            fn run(&self, _u: &str, _c: &Cancel) -> SnapshotResult {
                let (tx, rx) = channel();
                *self.0.lock().unwrap() = Some(tx);
                let _ = rx.recv_timeout(Duration::from_millis(300));
                ok_result() // the runner ignored the abort and finished anyway
            }
        }
        let r = Arc::new(Ignoring(Mutex::new(None)));
        let q = Arc::new(SnapshotQueue::new(r.clone()));
        let a = spawn_request(&q, "https://a.example/", "tokenaaaa");
        wait_for(|| r.0.lock().unwrap().is_some());
        q.cancel("tokenaaaa");
        assert_eq!(a.join().unwrap(), SnapshotResult::Fail("cancelled"));
    }

    #[test]
    fn same_token_joins_a_full_queue_is_busy_a_panicking_runner_is_a_failure_and_a_stuck_one_times_out() {
        let c = Controlled::new();
        let q = Arc::new(SnapshotQueue::with(c.clone(), 2, Duration::from_secs(30)));
        let a1 = spawn_request(&q, "https://a.example/", "tokenaaaa");
        wait_for(|| c.urls().len() == 1);
        let a2 = spawn_request(&q, "https://a.example/", "tokenaaaa");
        let _b = spawn_request(&q, "https://b.example/", "tokenbbbb");
        let _c = spawn_request(&q, "https://c.example/", "tokencccc");
        wait_for(|| q.state().1.len() == 2);
        assert_eq!(q.request("https://d.example/", "tokendddd"), SnapshotResult::Fail("busy"));
        c.finish(0, ok_result());
        assert!(matches!(a1.join().unwrap(), SnapshotResult::Ok { .. }));
        assert!(matches!(a2.join().unwrap(), SnapshotResult::Ok { .. }), "the joiner gets the same answer");

        struct Boom;
        impl Runner for Boom {
            fn run(&self, _: &str, _: &Cancel) -> SnapshotResult {
                panic!("boom")
            }
        }
        let bad = SnapshotQueue::new(Arc::new(Boom));
        assert_eq!(bad.request("https://x.example/", "tokenxxxx"), SnapshotResult::Fail("failed"));
        assert_eq!(bad.state(), (None, vec![]));

        struct Stuck;
        impl Runner for Stuck {
            fn run(&self, _: &str, cancel: &Cancel) -> SnapshotResult {
                while !cancel.is_cancelled() {
                    std::thread::sleep(Duration::from_millis(5));
                }
                SnapshotResult::Fail("cancelled")
            }
        }
        let stuck = SnapshotQueue::with(Arc::new(Stuck), 2, Duration::from_millis(60));
        assert_eq!(stuck.request("https://x.example/", "tokenxxxx"), SnapshotResult::Fail("timeout"));
    }

    #[test]
    fn request_policy() {
        for u in ["https://www.bbc.com/news", "wss://push.example.com/socket", "data:image/png;base64,AAAA", "blob:https://x.example/1", "https://93.184.215.14/"] {
            assert_eq!(request_decision(u, 0, 300), Decision::Allow, "{u}");
        }
        for u in ["http://example.com/", "ws://example.com/", "file:///etc/passwd", "ftp://example.com/", "chrome://gpu", "javascript:alert(1)", "clmedia://media/x", "devtools://devtools/x"] {
            assert_eq!(request_decision(u, 0, 300), Decision::Scheme, "{u}");
        }
        for u in ["https://127.0.0.1/", "https://192.168.1.1/admin", "https://10.1.2.3/", "https://169.254.169.254/latest/meta-data/", "https://[::1]/", "https://[fe80::1]/", "https://localhost/", "https://router.local/", "https://intranet/", "https://example.com:8443/", "wss://127.0.0.1/"] {
            assert_eq!(request_decision(u, 0, 300), Decision::Private, "{u}");
        }
        assert_eq!(request_decision("https://example.com/a", 299, 300), Decision::Allow);
        assert_eq!(request_decision("https://example.com/a", 300, 300), Decision::Cap);
    }

    #[test]
    fn sites() {
        assert_eq!(site_of("https://www.bbc.com/news"), "bbc.com");
        assert_eq!(site_of("https://feeds.bbc.com/x"), "bbc.com");
        assert_eq!(site_of("https://www.bbc.co.uk/news"), "bbc.co.uk");
        assert_eq!(site_of("https://docs.google.com/document/d/x"), "google.com");
        assert_ne!(site_of("https://evil.example/"), site_of("https://www.bbc.com/"));
        assert_eq!(site_of("nope"), "");
    }

    #[test]
    fn box_resize_averages_and_never_upscales() {
        let src = Bitmap { width: 4, height: 2, pixels: [[0u8, 0, 0, 255], [100, 100, 100, 255], [200, 200, 200, 255], [40, 40, 40, 255]].iter().cycle().take(8).flatten().copied().collect() };
        let half = box_resize(&src, 2, 1);
        assert_eq!((half.width, half.height, half.pixels.len()), (2, 1, 8));
        // Pixels 0..4 of the cycle are 0,100,200,40 on both rows: columns average (0+100)/2 = 50 and (200+40)/2 = 120.
        assert_eq!((half.pixels[0], half.pixels[4]), (50, 120));
        let same = box_resize(&src, 8, 8);
        assert_eq!((same.width, same.height), (4, 2));
    }

    // ── the timeline, over a fake window ──

    struct Fake {
        status: PageStatus,
        facts: Option<Value>,
        bitmap: Option<Bitmap>,
        frozen: bool,
        navigations: Vec<String>,
        load_after: Option<Duration>,
        started: Option<Instant>,
    }
    impl Fake {
        fn page(facts: Value, flat: bool) -> Fake {
            let px: Vec<u8> = (0..1280 * 720).flat_map(|i| if flat { [255, 255, 255, 255] } else { [(i % 251) as u8, ((i / 7) % 251) as u8, ((i / 13) % 251) as u8, 255] }).collect();
            Fake { status: PageStatus { dom_ready: true, http_status: 200, ..Default::default() }, facts: Some(facts), bitmap: Some(Bitmap { width: 1280, height: 720, pixels: px }), frozen: false, navigations: vec![], load_after: Some(Duration::from_millis(10)), started: None }
        }
    }
    impl SnapshotPage for Fake {
        fn navigate(&mut self, url: &str) -> Result<(), String> {
            self.navigations.push(url.to_owned());
            self.started = Some(Instant::now());
            Ok(())
        }
        fn status(&self) -> PageStatus {
            let mut s = self.status;
            s.loaded = self.load_after.is_some_and(|d| self.started.is_some_and(|t| t.elapsed() >= d));
            s
        }
        fn freeze(&mut self) {
            self.frozen = true;
        }
        fn run_facts(&mut self, _s: &str, _t: Duration) -> Option<Value> {
            self.facts.clone()
        }
        fn capture(&mut self, _t: Duration) -> Option<Bitmap> {
            self.bitmap.take()
        }
        fn encode_png(&self, b: &Bitmap) -> Option<Vec<u8>> {
            Some(vec![b.width as u8, b.height as u8])
        }
    }
    fn real_page_facts() -> Value {
        json!({ "finalUrl": "https://news.example/story", "title": "A real story", "text": "Lorem ipsum", "textLength": 3600, "visiblePassword": false, "captchaFrames": 0, "challengeMarkers": false, "media": 4 })
    }
    fn run(p: &mut Fake) -> SnapshotResult {
        run_snapshot(p, "https://news.example/story", &Cancel::new(), &|| "req=0".to_string())
    }

    #[test]
    fn a_real_page_is_captured_scaled_and_frozen() {
        let mut p = Fake::page(real_page_facts(), false);
        let SnapshotResult::Ok { png, width, height, .. } = run(&mut p) else { panic!("not captured") };
        assert_eq!((png, width, height), (vec![(1200u32 & 0xff) as u8, (675u32 & 0xff) as u8], 1200, 675));
        assert!(p.frozen && p.navigations == ["https://news.example/story"]);
    }

    #[test]
    fn walls_blank_pages_and_failures_are_never_a_picture() {
        let walls = [
            (json!({ "finalUrl": "https://news.example/", "title": "Just a moment...", "text": "Verifying you are human.", "textLength": 120, "media": 0 }), "bot-wall"),
            (json!({ "finalUrl": "https://accounts.google.com/v3/signin", "title": "Sign in", "text": "x", "textLength": 3600, "media": 4 }), "login"),
        ];
        for (facts, want) in walls {
            assert_eq!(run(&mut Fake::page(facts, false)), SnapshotResult::Fail(want));
        }
        // One flat colour: blank.
        assert_eq!(run(&mut Fake::page(real_page_facts(), true)), SnapshotResult::Fail("blank"));
        // The page could not be read at all: blank.
        let mut p = Fake::page(real_page_facts(), false);
        p.facts = None;
        assert_eq!(run(&mut p), SnapshotResult::Fail("blank"));
        // An error status.
        let mut p = Fake::page(real_page_facts(), false);
        p.status.http_status = 404;
        assert_eq!(run(&mut p), SnapshotResult::Fail("error"));
        // The renderer died, the load failed, a sign-in redirect was seen, the capture came back empty.
        let mut p = Fake::page(real_page_facts(), false);
        p.status.gone = true;
        assert_eq!(run(&mut p), SnapshotResult::Fail("failed"));
        let mut p = Fake::page(real_page_facts(), false);
        p.status.failed = true;
        assert_eq!(run(&mut p), SnapshotResult::Fail("error"));
        let mut p = Fake::page(real_page_facts(), false);
        p.status.login_seen = true;
        assert_eq!(run(&mut p), SnapshotResult::Fail("login"));
        let mut p = Fake::page(real_page_facts(), false);
        p.bitmap = None;
        assert_eq!(run(&mut p), SnapshotResult::Fail("failed"));
    }

    #[test]
    fn non_https_cancelled_and_never_loading_pages() {
        let mut p = Fake::page(real_page_facts(), false);
        assert_eq!(run_snapshot(&mut p, "http://news.example/", &Cancel::new(), &|| String::new()), SnapshotResult::Fail("invalid"));
        assert_eq!(run_snapshot(&mut p, "file:///etc/passwd", &Cancel::new(), &|| String::new()), SnapshotResult::Fail("invalid"));
        assert!(p.navigations.is_empty(), "an invalid URL never reaches the window");
        let c = Cancel::new();
        c.cancel();
        assert_eq!(run_snapshot(&mut p, "https://news.example/", &c, &|| String::new()), SnapshotResult::Fail("cancelled"));
        // Never finishes loading and never reaches DOM ready within the hard cap: timeout.
        let mut p = Fake::page(real_page_facts(), false);
        p.load_after = None;
        p.status.dom_ready = false;
        let t = Instant::now();
        assert_eq!(run(&mut p), SnapshotResult::Fail("timeout"));
        assert!(t.elapsed() < HARD_CAP + Duration::from_secs(1));
    }
}
