//! "Listening to / Watching": the host side of `electron/media-session.ts`
//! (`MediaSessionReader`, Windows), `media-watch.ts` (`MediaWatcher`) and
//! `music-detect.ts` (`MusicPresenceProbe`), behind the same five preload
//! members: getNowPlaying, isMusicPlaying, watchNowPlaying,
//! onNowPlayingChanged, mediaStop.
//!
//! Electron reads the sessions through a long-lived PowerShell 5.1 child. Here
//! one worker thread calls the same WinRT API directly
//! (`GlobalSystemMediaTransportControlsSessionManager`) and builds the same JSON
//! line the helper printed: every session, the "current" one, a cover only when
//! a session's track changed (up to 6 tries; covers come late from browsers),
//! and the playing browser's window titles. `cl_host::media` turns that line into
//! the answer by Electron's rules. Window titles are used there and dropped.
//!
//! Electron's privacy rules apply. Titles are read only while the user shares
//! (the watcher) or has Settings open (getNowPlaying). `isMusicPlaying` reads
//! playback state only, never a title, and at most once a minute. Nothing here
//! logs a title, an artist or a player.

use cl_host::media::{self, ChangeGate, MediaIssue, PickOpts, ReadResult};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

/// Answers are reused for this long (Settings' probe and the watcher share them).
const CACHE: Duration = Duration::from_secs(3);
/// Covers (and their diagnosis) kept for tracks already sent.
const ART_CACHE_MAX: usize = 6;
/// `isMusicPlaying` reads at most this often.
const MUSIC_PROBE_MIN_GAP: Duration = Duration::from_secs(60);
/// The reader thread lets go of WinRT after this long without a request.
const IDLE: Duration = Duration::from_secs(120);

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

// ── the reader (one worker thread owns every WinRT object) ───────────────

/// Playing sessions: (app id, playback type).
type PlayingState = Vec<(String, Option<f64>)>;

enum Req {
    /// A full read; `true` = send every cover again (the cache was lost).
    Line(bool, mpsc::Sender<Option<String>>),
    /// Playing sessions' app ids and playback types only (music-detect).
    State(mpsc::Sender<Option<PlayingState>>),
    Stop,
}

/// The running reader thread: (its id, its queue).
static READER: Mutex<Option<(u64, mpsc::Sender<Req>)>> = Mutex::new(None);
static READER_IDS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn reader() -> Option<mpsc::Sender<Req>> {
    let mut g = READER.lock().unwrap_or_else(|p| p.into_inner());
    if let Some((_, tx)) = g.as_ref() {
        return Some(tx.clone());
    }
    let (tx, rx) = mpsc::channel();
    let id = READER_IDS.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    std::thread::Builder::new().name("cl-media".into()).spawn(move || imp::run(id, rx)).ok()?;
    *g = Some((id, tx.clone()));
    Some(tx)
}

/// A reader thread that ends (idle or told to stop) clears its own slot.
fn reader_ended(id: u64) {
    let mut g = READER.lock().unwrap_or_else(|p| p.into_inner());
    if g.as_ref().is_some_and(|(i, _)| *i == id) {
        *g = None;
    }
}

fn ask_line(resend_all: bool) -> Option<String> {
    let tx = reader()?;
    let (rtx, rrx) = mpsc::channel();
    tx.send(Req::Line(resend_all, rtx)).ok()?;
    rrx.recv_timeout(Duration::from_secs(8)).ok().flatten()
}

// ── MediaSessionReader state ─────────────────────────────────────────────

#[derive(Default)]
struct State {
    /// Covers by track key, oldest first.
    arts: Vec<(String, Option<String>)>,
    diags: Vec<(String, media::CoverDiag)>,
    /// Browser tracks whose site is known, by track key (Electron `sites`).
    sites: Vec<(String, media::PageSite)>,
    cache: Option<(Instant, (bool, bool), ReadResult)>,
    helper_fails: u32,
}
static STATE: Mutex<Option<State>> = Mutex::new(None);
/// Reads are serialised (Electron's `inflight`).
static READ_LOCK: Mutex<()> = Mutex::new(());

fn remember_art(st: &mut State, key: &str, art: Option<String>) {
    if art.is_none() && st.arts.iter().any(|(k, a)| k == key && a.is_some()) {
        return;
    }
    st.arts.retain(|(k, _)| k != key);
    st.arts.push((key.to_owned(), art));
    while st.arts.len() > ART_CACHE_MAX {
        st.arts.remove(0);
    }
}
fn remember_diag(st: &mut State, key: &str, d: media::CoverDiag) {
    if !d.is_ok() && st.diags.iter().any(|(k, x)| k == key && x.is_ok()) {
        return;
    }
    st.diags.retain(|(k, _)| k != key);
    st.diags.push((key.to_owned(), d));
    while st.diags.len() > ART_CACHE_MAX {
        st.diags.remove(0);
    }
}

/// `MediaSessionReader.read`: what is playing now. Never fails.
fn read(include_browser: bool, include_watching: bool) -> ReadResult {
    let _one = READ_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let want = (include_browser, include_watching);
    {
        let g = STATE.lock().unwrap();
        if let Some((at, w, v)) = g.as_ref().and_then(|s| s.cache.as_ref()) {
            if *w == want && at.elapsed() < CACHE {
                return v.clone();
            }
        }
    }
    let r = read_fresh(include_browser, include_watching);
    let mut g = STATE.lock().unwrap();
    g.get_or_insert_with(State::default).cache = Some((Instant::now(), want, r.clone()));
    r
}

fn read_fresh(include_browser: bool, include_watching: bool) -> ReadResult {
    if !cfg!(windows) {
        return ReadResult::Unsupported("platform");
    }
    let resend_all = STATE.lock().unwrap().as_ref().is_none_or(|s| s.arts.is_empty());
    let Some(line) = ask_line(resend_all) else {
        let mut g = STATE.lock().unwrap();
        let st = g.get_or_insert_with(State::default);
        st.helper_fails += 1;
        // A reader that stopped answering is restarted, and its covers forgotten.
        st.arts.clear();
        st.diags.clear();
        st.sites.clear();
        let fails = st.helper_fails;
        drop(g);
        stop_reader();
        return ReadResult::Read { playing: None, issue: (fails >= 2).then_some(MediaIssue::Simple { kind: "helper_failed" }) };
    };
    let mut g = STATE.lock().unwrap();
    let st = g.get_or_insert_with(State::default);
    st.helper_fails = 0;
    let held: HashMap<String, String> = st.arts.iter().filter_map(|(k, a)| Some((k.clone(), a.clone()?))).collect();
    let known: HashMap<String, media::PageSite> = st.sites.iter().cloned().collect();
    let shrink = |b: &[u8]| imp::shrink_cover(b);
    let r = media::pick_windows_session(
        &line,
        &PickOpts { include_browser, include_watching, now: now_ms() as f64, art_for: &|k| held.get(k).cloned(), site_for: &|k| known.get(k).cloned(), shrink: Some(&shrink) },
    );
    for (k, a) in r.arts {
        remember_art(st, &k, Some(a));
    }
    for (k, d) in r.diags {
        remember_diag(st, &k, d);
    }
    for (k, site) in r.sites {
        st.sites.retain(|(x, _)| *x != k);
        st.sites.push((k, site));
    }
    while st.sites.len() > ART_CACHE_MAX {
        st.sites.remove(0);
    }
    if r.unavailable {
        return ReadResult::Read { playing: None, issue: Some(MediaIssue::Simple { kind: "win_unavailable" }) };
    }
    let (Some(mut p), Some(key)) = (r.playing, r.key) else {
        return ReadResult::Read { playing: None, issue: r.excluded.map(|e| MediaIssue::Excluded { kind: "excluded", why: e.why, player: e.player }) };
    };
    if !st.arts.iter().any(|(k, _)| *k == key) {
        remember_art(st, &key, None);
    }
    p.art = st.arts.iter().find(|(k, _)| *k == key).and_then(|(_, a)| a.clone());
    p.cover = st.diags.iter().find(|(k, _)| *k == key).map(|(_, d)| d.clone());
    ReadResult::Read { playing: Some(p), issue: None }
}

fn stop_reader() {
    if let Some((_, tx)) = READER.lock().unwrap_or_else(|p| p.into_inner()).take() {
        let _ = tx.send(Req::Stop);
    }
}

/// `MediaSessionReader.stop`: let go of the reader and forget every cover.
fn stop() {
    stop_reader();
    *STATE.lock().unwrap() = None;
}

// ── MediaWatcher ─────────────────────────────────────────────────────────

struct Watch {
    gen: u64,
    opts: Option<(bool, bool)>,
}
static WATCH: Mutex<Watch> = Mutex::new(Watch { gen: 0, opts: None });

fn watch_configure(app: &AppHandle, opts: Option<(bool, bool)>) {
    let mut w = WATCH.lock().unwrap();
    w.gen += 1;
    let was_on = w.opts.is_some();
    w.opts = opts;
    let gen = w.gen;
    drop(w);
    cl_host::hlog!("media: watch {}", match opts {
        Some((b, v)) => format!("on browser={} watching={}", u8::from(b), u8::from(v)),
        None => "off".into(),
    });
    let Some((browser, watching)) = opts else {
        if was_on {
            stop();
        }
        return;
    };
    let app = app.clone();
    std::thread::Builder::new()
        .name("cl-media-watch".into())
        .spawn(move || {
            let mut gate = ChangeGate::default();
            let mut last_line = String::new();
            loop {
                if WATCH.lock().unwrap().gen != gen {
                    return;
                }
                let r = read(browser, watching);
                if WATCH.lock().unwrap().gen != gen {
                    return;
                }
                let line = media::describe_read(&r);
                if line != last_line {
                    cl_host::hlog!("media: read {line}");
                    last_line = line;
                }
                if gate.changed(&r, now_ms()) {
                    let _ = app.emit("cl:now-playing-changed", r.to_json());
                }
                let wait = if matches!(r, ReadResult::Unsupported(_)) { media::MEDIA_WATCH_UNSUPPORTED_MS } else { media::MEDIA_WATCH_POLL_MS };
                let until = Instant::now() + Duration::from_millis(wait);
                while Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(250));
                    if WATCH.lock().unwrap().gen != gen {
                        return;
                    }
                }
            }
        })
        .ok();
}

fn watch_active() -> bool {
    WATCH.lock().unwrap().opts.is_some()
}

// ── MusicPresenceProbe ───────────────────────────────────────────────────

static PROBE: Mutex<Option<(Instant, bool)>> = Mutex::new(None);

fn music_playing() -> bool {
    if !cfg!(windows) {
        return false;
    }
    let mut g = PROBE.lock().unwrap_or_else(|p| p.into_inner());
    if let Some((at, v)) = *g {
        if at.elapsed() < MUSIC_PROBE_MIN_GAP {
            return v;
        }
    }
    let v = (|| {
        let tx = reader()?;
        let (rtx, rrx) = mpsc::channel();
        tx.send(Req::State(rtx)).ok()?;
        let sessions = rrx.recv_timeout(Duration::from_secs(8)).ok().flatten()?;
        Some(sessions.iter().any(|(app, ptype)| media::is_music_app(media::slice16(app, 300), *ptype)))
    })()
    .unwrap_or(false);
    *g = Some((Instant::now(), v));
    v
}

fn opts_of(v: Option<&Value>) -> Option<(bool, bool)> {
    let o = v?.as_object()?;
    Some((o.get("includeBrowser") == Some(&Value::Bool(true)), o.get("includeWatching") == Some(&Value::Bool(true))))
}

pub fn action(app: &AppHandle, action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    Some(Ok(match action {
        "mediaNowPlaying" => {
            let (b, w) = opts_of(args.first()).unwrap_or((false, false));
            read(b, w).to_json()
        }
        "mediaMusicPlaying" => json!(!watch_active() && music_playing()),
        "mediaWatch" => {
            watch_configure(app, opts_of(args.first()));
            Value::Null
        }
        "mediaStop" => {
            stop();
            Value::Null
        }
        _ => return None,
    }))
}

/// App quitting / renderer reloaded: stop the schedule and the reader.
pub fn shutdown() {
    let mut w = WATCH.lock().unwrap();
    w.gen += 1;
    w.opts = None;
    drop(w);
    stop();
}

#[cfg(not(windows))]
mod imp {
    use super::Req;
    pub fn run(id: u64, rx: std::sync::mpsc::Receiver<Req>) {
        super::reader_ended(id);
        for r in rx {
            match r {
                Req::Line(_, tx) => drop(tx.send(None)),
                Req::State(tx) => drop(tx.send(None)),
                Req::Stop => return,
            }
        }
    }
    pub fn shrink_cover(_b: &[u8]) -> Option<Vec<u8>> {
        None
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use base64::engine::general_purpose::STANDARD as B64;
    use base64::Engine as _;
    use windows::core::{Interface, HSTRING};
    use windows::Media::Control::*;
    use windows::Storage::Streams::{DataReader, IRandomAccessStreamWithContentType};
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM};
    use windows::Win32::System::Diagnostics::ToolHelp::*;
    use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};
    use windows::Win32::UI::WindowsAndMessaging::*;

    /// Windows' PlaybackStatus: 4 = Playing.
    const PLAYING: i32 = 4;
    const MAX_COVER: u64 = 4 * 1024 * 1024;

    /// Wait up to `ms` for a WinRT async operation (the helper's `Await`, 3 s).
    macro_rules! await_op {
        ($op:expr, $ms:expr) => {{
            (|| {
                let op = $op.ok()?;
                let deadline = Instant::now() + Duration::from_millis($ms);
                loop {
                    match op.Status().ok()?.0 {
                        1 => return op.GetResults().ok(),
                        0 if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(4)),
                        0 => {
                            let _ = op.Cancel();
                            return None;
                        }
                        _ => return None,
                    }
                }
            })()
        }};
    }

    /// `BrowserProcName`: the browser process whose windows may be read, or None.
    fn browser_proc(app: &str) -> Option<&'static str> {
        let a = app.to_lowercase();
        if a.contains("_crx_") {
            return None;
        }
        Some(if a.contains("msedge") {
            "msedge"
        } else if a.contains("chromium") {
            "chromium"
        } else if a.contains("chrome") {
            "chrome"
        } else if a.contains("firefox") || a == "308046b0af4a39cb" {
            "firefox"
        } else if a.contains("brave") {
            "brave"
        } else if a.contains("opera") {
            "opera"
        } else if a.contains("vivaldi") {
            "vivaldi"
        } else {
            return None;
        })
    }

    /// `BrowserTitles`: the visible, titled top-level windows of that browser's processes (≤ 24).
    fn browser_titles(proc_name: &str) -> Vec<String> {
        let want = format!("{proc_name}.exe");
        let mut pids: Vec<u32> = vec![];
        unsafe {
            if let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) {
                let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
                if Process32FirstW(snap, &mut e).is_ok() {
                    loop {
                        let len = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
                        if String::from_utf16_lossy(&e.szExeFile[..len]).eq_ignore_ascii_case(&want) {
                            pids.push(e.th32ProcessID);
                        }
                        if Process32NextW(snap, &mut e).is_err() {
                            break;
                        }
                    }
                }
                let _ = CloseHandle(snap);
            }
        }
        if pids.is_empty() {
            return vec![];
        }
        struct Ctx {
            pids: Vec<u32>,
            found: Vec<String>,
        }
        unsafe extern "system" fn cb(h: HWND, lp: LPARAM) -> windows::core::BOOL {
            let c = &mut *(lp.0 as *mut Ctx);
            if c.found.len() >= 24 || !IsWindowVisible(h).as_bool() {
                return true.into();
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(h, Some(&mut pid));
            if !c.pids.contains(&pid) {
                return true.into();
            }
            let len = GetWindowTextLengthW(h);
            if len <= 0 || len > 1000 {
                return true.into();
            }
            let mut buf = vec![0u16; len as usize + 1];
            let n = GetWindowTextW(h, &mut buf);
            if n > 0 {
                c.found.push(String::from_utf16_lossy(&buf[..n as usize]));
            }
            true.into()
        }
        let mut ctx = Ctx { pids, found: vec![] };
        unsafe {
            let _ = EnumWindows(Some(cb), LPARAM(&mut ctx as *mut _ as isize));
        }
        ctx.found
    }

    struct Reader {
        mgr: Option<GlobalSystemMediaTransportControlsSessionManager>,
        /// app → track key whose cover was sent (or given up on).
        sent: HashMap<String, String>,
        tries: HashMap<String, u32>,
    }

    impl Reader {
        fn manager(&mut self) -> Option<GlobalSystemMediaTransportControlsSessionManager> {
            if self.mgr.is_none() {
                self.mgr = await_op!(GlobalSystemMediaTransportControlsSessionManager::RequestAsync(), 3000);
            }
            self.mgr.clone()
        }

        fn state(&mut self) -> Option<PlayingState> {
            let mgr = self.manager()?;
            let mut out = vec![];
            for s in mgr.GetSessions().ok()? {
                if out.len() >= 16 {
                    break;
                }
                let Ok(pi) = s.GetPlaybackInfo() else { continue };
                if pi.PlaybackStatus().map(|x| x.0) != Ok(PLAYING) {
                    continue;
                }
                let ptype = pi.PlaybackType().ok().and_then(|r| r.Value().ok()).map(|t| f64::from(t.0));
                out.push((s.SourceAppUserModelId().map(|h| h.to_string()).unwrap_or_default(), ptype));
            }
            Some(out)
        }

        fn cover(&mut self, props: &GlobalSystemMediaTransportControlsSessionMediaProperties, e: &mut serde_json::Map<String, Value>, app: &str, key: &str) {
            let Ok(thumb) = props.Thumbnail() else {
                e.insert("artErr".into(), json!("none"));
                return;
            };
            let n = self.tries.get(key).copied().unwrap_or(0);
            if n >= 6 {
                self.sent.insert(app.to_owned(), key.to_owned());
                return;
            }
            self.tries.insert(key.to_owned(), n + 1);
            let Some(stream): Option<IRandomAccessStreamWithContentType> = await_op!(thumb.OpenReadAsync(), 3000) else {
                e.insert("artErr".into(), json!("open_timeout"));
                return;
            };
            let size = stream.Size().unwrap_or(0);
            if size > MAX_COVER {
                e.insert("artErr".into(), json!("too_big"));
                self.sent.insert(app.to_owned(), key.to_owned());
                return;
            }
            if size == 0 {
                e.insert("artErr".into(), json!("empty"));
                return;
            }
            let bytes = (|| {
                let r = DataReader::CreateDataReader(&stream).ok()?;
                let got: u32 = await_op!(r.LoadAsync(size as u32), 3000)?;
                let mut buf = vec![0u8; got as usize];
                r.ReadBytes(&mut buf).ok()?;
                Some(buf)
            })();
            let _ = stream.cast::<windows::Foundation::IClosable>().map(|c| c.Close());
            match bytes {
                Some(b) if !b.is_empty() => {
                    e.insert("art".into(), json!(B64.encode(&b)));
                    self.sent.insert(app.to_owned(), key.to_owned());
                }
                Some(_) => drop(e.insert("artErr".into(), json!("empty"))),
                None => drop(e.insert("artErr".into(), json!("read_failed"))),
            }
        }

        /// The helper's one answer line.
        fn line(&mut self, resend_all: bool) -> String {
            if resend_all || self.tries.len() > 64 {
                self.sent.clear();
                self.tries.clear();
            }
            let Some(mgr) = self.manager() else { return json!({ "ok": false }).to_string() };
            let cur = mgr.GetCurrentSession().ok().and_then(|c| c.SourceAppUserModelId().ok()).map(|h| h.to_string()).unwrap_or_default();
            let Ok(sessions) = mgr.GetSessions() else {
                self.mgr = None;
                return json!({ "ok": false }).to_string();
            };
            let mut wins_cache: HashMap<&'static str, Vec<String>> = HashMap::new();
            let mut list = vec![];
            for s in sessions {
                if list.len() >= 16 {
                    break;
                }
                let mut e = serde_json::Map::new();
                let app = s.SourceAppUserModelId().map(|h: HSTRING| h.to_string()).unwrap_or_default();
                e.insert("app".into(), json!(app));
                let r = (|| -> Option<()> {
                    let pi = s.GetPlaybackInfo().ok()?;
                    let status = pi.PlaybackStatus().ok()?.0;
                    e.insert("status".into(), json!(status));
                    if let Some(t) = pi.PlaybackType().ok().and_then(|r| r.Value().ok()) {
                        e.insert("ptype".into(), json!(t.0));
                    }
                    if status != PLAYING {
                        return Some(());
                    }
                    let props: Option<GlobalSystemMediaTransportControlsSessionMediaProperties> = await_op!(s.TryGetMediaPropertiesAsync(), 3000);
                    if let Some(p) = &props {
                        let st = |r: windows::core::Result<HSTRING>| r.map(|h| h.to_string()).unwrap_or_default();
                        e.insert("title".into(), json!(st(p.Title())));
                        e.insert("artist".into(), json!(st(p.Artist())));
                        e.insert("albumArtist".into(), json!(st(p.AlbumArtist())));
                        e.insert("album".into(), json!(st(p.AlbumTitle())));
                    }
                    if let Ok(tl) = s.GetTimelineProperties() {
                        // TimeSpan / DateTime are 100 ns ticks; DateTime counts from 1601.
                        if let (Ok(st), Ok(en), Ok(pos), Ok(upd)) = (tl.StartTime(), tl.EndTime(), tl.Position(), tl.LastUpdatedTime()) {
                            e.insert("dur".into(), json!((en.Duration - st.Duration) / 10_000));
                            e.insert("pos".into(), json!((pos.Duration - st.Duration) / 10_000));
                            e.insert("upd".into(), json!(upd.UniversalTime / 10_000 - 11_644_473_600_000));
                        }
                    }
                    if let Some(bp) = browser_proc(&app) {
                        let titles = wins_cache.entry(bp).or_insert_with(|| browser_titles(bp)).clone();
                        e.insert("wins".into(), json!(titles));
                    }
                    let key = format!("{app}|{}|{}", e.get("title").and_then(Value::as_str).unwrap_or(""), e.get("artist").and_then(Value::as_str).unwrap_or(""));
                    if let Some(p) = &props {
                        if self.sent.get(&app) != Some(&key) {
                            self.cover(p, &mut e, &app, &key);
                        }
                    }
                    Some(())
                })();
                if r.is_none() {
                    e.insert("err".into(), json!(1));
                }
                list.push(Value::Object(e));
            }
            json!({ "ok": true, "cur": cur, "sessions": list }).to_string()
        }
    }

    pub fn run(id: u64, rx: mpsc::Receiver<Req>) {
        unsafe {
            let _ = RoInitialize(RO_INIT_MULTITHREADED);
        }
        let mut r = Reader { mgr: None, sent: HashMap::new(), tries: HashMap::new() };
        loop {
            match rx.recv_timeout(IDLE) {
                Ok(Req::Line(all, tx)) => {
                    let _ = tx.send(Some(r.line(all)));
                }
                Ok(Req::State(tx)) => {
                    let _ = tx.send(r.state());
                }
                Ok(Req::Stop) | Err(_) => break,
            }
        }
        // Idle or stopped: the next request starts a fresh reader.
        reader_ended(id);
        drop(r);
        unsafe { RoUninitialize() };
    }

    /// Electron's shrinker (main.ts: nativeImage, longest side 300 px, JPEG 85),
    /// through WIC. Runs on the reader's caller thread.
    pub fn shrink_cover(bytes: &[u8]) -> Option<Vec<u8>> {
        use windows::Win32::Graphics::Imaging::*;
        use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
        use windows::Win32::UI::Shell::SHCreateMemStream;
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let f: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).ok()?;
            let stream = SHCreateMemStream(Some(bytes))?;
            let dec = f.CreateDecoderFromStream(&stream, std::ptr::null(), WICDecodeMetadataCacheOnDemand).ok()?;
            let frame = dec.GetFrame(0).ok()?;
            let (mut w, mut h) = (0u32, 0u32);
            frame.GetSize(&mut w, &mut h).ok()?;
            if w == 0 || h == 0 {
                return None;
            }
            let k = (300.0 / f64::from(w.max(h))).min(1.0);
            let (tw, th) = (((f64::from(w) * k).round() as u32).max(1), ((f64::from(h) * k).round() as u32).max(1));
            let scaler = f.CreateBitmapScaler().ok()?;
            scaler.Initialize(&frame, tw, th, WICBitmapInterpolationModeFant).ok()?;
            let conv = f.CreateFormatConverter().ok()?;
            conv.Initialize(&scaler, &GUID_WICPixelFormat32bppBGRA, WICBitmapDitherTypeNone, None, 0.0, WICBitmapPaletteTypeCustom).ok()?;
            let stride = tw * 4;
            let mut buf = vec![0u8; (stride * th) as usize];
            conv.CopyPixels(std::ptr::null(), stride, &mut buf).ok()?;
            let mut out = Vec::new();
            jpeg_encoder::Encoder::new(&mut out, 85).encode(&buf, tw as u16, th as u16, jpeg_encoder::ColorType::Bgra).ok()?;
            Some(out)
        }
    }
}
