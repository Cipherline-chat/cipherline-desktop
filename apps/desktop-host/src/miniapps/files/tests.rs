//! Electron's `files/ipc.test.ts`, `saveMany.test.ts` and `transfer.test.ts`, on the Rust side. Not repeated here: the
//! 2 GB memory runs (both directions stream in fixed pieces), and "a disk without hard links" / "a full disk", which need
//! an injected file system.
use super::transfer::{Deps, Owner, Target, Transfers, UploadSpec, View};
use super::*;
use crate::miniapps::release::Release;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn tmp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("cl-files-{name}-{}-{}", std::process::id(), random_hex(4)));
    std::fs::create_dir_all(&d).unwrap();
    std::fs::canonicalize(d).unwrap()
}

// ── a site that can misbehave ───────────────────────────────────────────────

#[derive(Clone, Debug)]
struct Seen {
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}
impl Seen {
    fn header(&self, k: &str) -> Option<&str> {
        self.headers.iter().find(|h| h.0 == k).map(|h| h.1.as_str())
    }
}
type Route = Arc<dyn Fn(&Seen, &mut TcpStream) + Send + Sync>;

struct Site {
    port: u16,
    seen: Arc<Mutex<Vec<Seen>>>,
}

fn site(route: impl Fn(&Seen, &mut TcpStream) + Send + Sync + 'static) -> Site {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let seen: Arc<Mutex<Vec<Seen>>> = Arc::default();
    let (s2, route): (_, Route) = (seen.clone(), Arc::new(route));
    std::thread::spawn(move || {
        for c in l.incoming().flatten() {
            let (seen, route) = (s2.clone(), route.clone());
            std::thread::spawn(move || {
                let mut r = BufReader::new(c.try_clone().unwrap());
                let mut line = String::new();
                if r.read_line(&mut line).is_err() {
                    return;
                }
                let mut words = line.split_whitespace();
                let (method, path) = (words.next().unwrap_or("").to_owned(), words.next().unwrap_or("").to_owned());
                let mut headers = Vec::new();
                loop {
                    let mut h = String::new();
                    if r.read_line(&mut h).is_err() || h.trim().is_empty() {
                        break;
                    }
                    if let Some((k, v)) = h.trim().split_once(':') {
                        headers.push((k.to_ascii_lowercase(), v.trim().to_owned()));
                    }
                }
                let len: usize = headers.iter().find(|h| h.0 == "content-length").and_then(|h| h.1.parse().ok()).unwrap_or(0);
                let mut body = vec![0; len];
                let _ = r.read_exact(&mut body);
                // The test hands the real name over as a `x-test-url` prefix of the path: `/<host>/<path>`.
                let url = format!("https://{}", path.trim_start_matches('/'));
                let s = Seen { method, url, headers, body };
                seen.lock().unwrap().push(s.clone());
                let mut c = c;
                route(&s, &mut c);
            });
        }
    });
    Site { port, seen }
}

fn answer(c: &mut TcpStream, status: u16, headers: &[(&str, &str)], body: &[u8]) {
    let mut head = format!("HTTP/1.1 {status} X\r\nConnection: close\r\n");
    for (k, v) in headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    if !headers.iter().any(|h| h.0 == "content-length") {
        head.push_str(&format!("content-length: {}\r\n", body.len()));
    }
    let _ = c.write_all(format!("{head}\r\n").as_bytes());
    let _ = c.write_all(body);
    let _ = c.flush();
}

const HOST: &str = "files.cl-fixture.org";
const OTHER: &str = "cdn.cl-fixture.org";
const PRIVATE: &str = "inside.cl-fixture.org";

fn url(p: &str) -> String {
    format!("https://{HOST}{p}")
}

/// The real engine against the local site: every approved name "resolves" to it, the private one is refused as the real
/// guard would (`net::resolve_public` has its own tests).
fn engine(port: u16, stall: u64, max: u64) -> (Transfers, Arc<Mutex<Vec<View>>>) {
    let t = Transfers::new(Deps {
        guard: Box::new(move |u| {
            let host = u.host_str().ok_or(())?;
            if host == PRIVATE || host.parse::<std::net::IpAddr>().is_ok() {
                return Err(());
            }
            let query = u.query().map(|q| format!("?{q}")).unwrap_or_default();
            Ok(Target { url: format!("http://127.0.0.1:{port}/{host}{}{query}", u.path()), pin: None })
        }),
        free_bytes: Box::new(|_| None),
        stall: Duration::from_millis(stall),
        reply: Duration::from_millis(stall),
        max_bytes: max,
    });
    let views: Arc<Mutex<Vec<View>>> = Arc::default();
    let v = views.clone();
    t.on_change(move |view, _| v.lock().unwrap().push(view.clone()));
    (t, views)
}

fn owner() -> Owner {
    Owner { install_id: "i1".into(), app_name: "Test".into(), release_id: "r1".into(), domains: vec![HOST.into(), OTHER.into(), PRIVATE.into()] }
}

fn end(t: &Transfers, id: &str) -> View {
    let started = Instant::now();
    loop {
        let v = t.view(id).expect("listed");
        if v.state != "running" {
            std::thread::sleep(Duration::from_millis(20));
            return v;
        }
        assert!(started.elapsed() < Duration::from_secs(30), "still running: {v:?}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn listing(d: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(d).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    v.sort();
    v
}

fn body() -> Vec<u8> {
    (0..200_000).map(|i| (i % 251) as u8).collect()
}

// ── download ────────────────────────────────────────────────────────────────

#[test]
fn download_writes_beside_then_takes_the_name_and_sends_nothing_of_cipherline() {
    let s = site(|_, c| answer(c, 200, &[("set-cookie", "a=1")], &body()));
    let (t, _) = engine(s.port, 2000, HANDLE_MAX);
    let d = tmp("dl");
    let id = t.start_download(owner(), &url("/a"), vec![("authorization".into(), "Bearer t".into())], d.join("out.bin")).unwrap();
    let v = end(&t, &id);
    assert_eq!((v.state, v.done, v.total, v.status, v.site.as_str(), v.up), ("done", 200_000, Some(200_000), Some(200), HOST, false));
    assert_eq!(std::fs::read(d.join("out.bin")).unwrap(), body());
    assert_eq!(listing(&d), ["out.bin"]);
    let seen = s.seen.lock().unwrap()[0].clone();
    for (k, _) in &seen.headers {
        assert!(["host", "accept", "user-agent", "accept-encoding", "authorization", "connection"].contains(&k.as_str()), "{k}");
    }
    assert!(!seen.header("user-agent").unwrap_or("").to_lowercase().contains("cipherline"));
    assert_eq!(seen.header("cookie"), None);
}

const HANDLE_MAX: u64 = names::HANDLE_BYTES_MAX;

#[test]
fn cut_off_without_a_validator_fails_and_leaves_nothing() {
    let s = site(|_, c| {
        let _ = c.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 200000\r\n\r\n");
        let _ = c.write_all(&body()[..5000]);
    });
    let (t, _) = engine(s.port, 2000, HANDLE_MAX);
    let d = tmp("cut");
    let id = t.start_download(owner(), &url("/cut"), vec![], d.join("out")).unwrap();
    let v = end(&t, &id);
    assert_eq!((v.state, v.resumable), ("failed", false));
    assert!(listing(&d).is_empty());
    assert_eq!(t.resume(&id).unwrap_err().message, "this transfer cannot go on");
}

fn ranged(version: Arc<std::sync::atomic::AtomicUsize>) -> Site {
    let first = std::sync::atomic::AtomicBool::new(true);
    site(move |q, c| {
        let v = version.load(std::sync::atomic::Ordering::SeqCst);
        let all = if v == 1 { body() } else { vec![9; 1234] };
        let tag = format!("\"v{v}\"");
        let at: usize = match (q.header("range"), q.header("if-range")) {
            (Some(r), Some(i)) if i == tag => r.trim_start_matches("bytes=").trim_end_matches('-').parse().unwrap(),
            _ => 0,
        };
        let len = (all.len() - at).to_string();
        let range = format!("bytes {at}-{}/{}", all.len() - 1, all.len());
        let mut h = vec![("etag", tag.as_str()), ("accept-ranges", "bytes"), ("content-length", len.as_str())];
        if at > 0 {
            h.push(("content-range", range.as_str()));
        }
        if first.swap(false, std::sync::atomic::Ordering::SeqCst) {
            answer(c, if at > 0 { 206 } else { 200 }, &h, &all[at..at + 70_000]);
        } else {
            answer(c, if at > 0 { 206 } else { 200 }, &h, &all[at..]);
        }
    })
}

#[test]
fn cut_off_with_a_strong_validator_goes_on_with_a_range() {
    let s = ranged(Arc::new(1.into()));
    let (t, _) = engine(s.port, 2000, HANDLE_MAX);
    let d = tmp("res");
    let id = t.start_download(owner(), &url("/r"), vec![], d.join("out")).unwrap();
    let failed = end(&t, &id);
    assert_eq!((failed.state, failed.resumable, failed.total), ("failed", true, Some(200_000)));
    assert!(failed.done > 0);
    t.resume(&id).unwrap();
    assert_eq!(end(&t, &id).state, "done");
    let seen = s.seen.lock().unwrap();
    assert_eq!(seen[1].header("range"), Some(format!("bytes={}-", failed.done).as_str()));
    assert_eq!(seen[1].header("if-range"), Some("\"v1\""));
    assert_eq!(std::fs::read(d.join("out")).unwrap(), body());
}

#[test]
fn the_file_changed_on_the_site_starts_over_never_a_mix() {
    let version = Arc::new(std::sync::atomic::AtomicUsize::new(1));
    let s = ranged(version.clone());
    let (t, _) = engine(s.port, 2000, HANDLE_MAX);
    let d = tmp("changed");
    let id = t.start_download(owner(), &url("/r"), vec![], d.join("out")).unwrap();
    end(&t, &id);
    version.store(2, std::sync::atomic::Ordering::SeqCst);
    t.resume(&id).unwrap();
    end(&t, &id);
    assert_eq!(std::fs::read(d.join("out")).unwrap(), vec![9; 1234]);
}

#[test]
fn a_body_that_never_ends_stops_at_the_limit() {
    let s = site(|_, c| {
        let _ = c.write_all(b"HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n");
        while c.write_all(&[0; 65536]).is_ok() {}
    });
    let (t, _) = engine(s.port, 2000, 1024 * 1024);
    let d = tmp("endless");
    let id = t.start_download(owner(), &url("/e"), vec![], d.join("out")).unwrap();
    assert_eq!(end(&t, &id).fail, Some("too_large"));
    assert!(listing(&d).is_empty());
}

#[test]
fn nothing_moving_ends_as_stalled() {
    let s = site(|_, c| {
        let _ = c.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 10\r\n\r\nabc");
        std::thread::sleep(Duration::from_secs(2));
    });
    let (t, _) = engine(s.port, 150, HANDLE_MAX);
    let id = t.start_download(owner(), &url("/s"), vec![], tmp("stall").join("out")).unwrap();
    assert_eq!(end(&t, &id).fail, Some("stalled"));
}

#[test]
fn a_redirect_is_only_followed_to_an_approved_public_https_site() {
    for location in [
        "https://elsewhere.cl-fixture.org/x".to_owned(),
        format!("http://{HOST}/x"),
        format!("https://{HOST}:8443/x"),
        "https://127.0.0.1/x".to_owned(),
        format!("https://{PRIVATE}/x"),
    ] {
        let to = location.clone();
        let s = site(move |_, c| answer(c, 302, &[("location", &to)], b""));
        let (t, _) = engine(s.port, 2000, HANDLE_MAX);
        let id = t.start_download(owner(), &url("/go"), vec![], tmp("redir").join("out")).unwrap();
        assert_eq!(end(&t, &id).fail, Some("not_approved"), "{location}");
        assert_eq!(s.seen.lock().unwrap().len(), 1, "nothing was sent to the second place");
    }
}

#[test]
fn a_redirect_elsewhere_drops_the_apps_headers_and_a_loop_ends() {
    let s = site(|q, c| {
        if q.url.ends_with("/go") {
            answer(c, 302, &[("location", &format!("https://{OTHER}/there"))], b"")
        } else if q.url.ends_with("/loop") {
            answer(c, 302, &[("location", &url("/loop"))], b"")
        } else {
            answer(c, 200, &[], b"ok")
        }
    });
    let (t, _) = engine(s.port, 2000, HANDLE_MAX);
    let d = tmp("redir2");
    let auth = vec![("authorization".to_owned(), "Bearer t".to_owned())];
    end(&t, &t.start_download(owner(), &url("/go"), auth, d.join("a")).unwrap());
    let got: Vec<(String, bool)> = s.seen.lock().unwrap().iter().map(|q| (q.url.clone(), q.header("authorization").is_some())).collect();
    assert_eq!(got, [(url("/go"), true), (format!("https://{OTHER}/there"), false)]);
    s.seen.lock().unwrap().clear();
    assert_eq!(end(&t, &t.start_download(owner(), &url("/loop"), vec![], d.join("b")).unwrap()).fail, Some("redirect"));
    assert_eq!(s.seen.lock().unwrap().len(), 6);
}

#[test]
fn a_bad_first_address_or_header_is_refused_at_once() {
    let (t, _) = engine(1, 100, HANDLE_MAX);
    let e = t.start_download(owner(), "https://nope.cl-fixture.org/x", vec![], tmp("no").join("out")).unwrap_err();
    assert_eq!(e.code, "MINIAPP_SITE_NOT_APPROVED");
    for h in ["Cookie", "Host", "Origin", "Range", "X-Cipherline-Device", "x-forwarded-for", "referer", "user-agent", "proxy-authorization"] {
        assert!(transfer::clean_headers(json!({ h: "x" }).as_object()).is_err(), "{h}");
    }
    assert!(transfer::clean_headers(json!({ "accept": "a\r\nhost: b" }).as_object()).is_err());
    assert!(transfer::clean_headers(json!({ "accept": 4 }).as_object()).is_err());
    assert_eq!(transfer::clean_headers(json!({ "X-Folder": "mods", "Accept": "*/*" }).as_object()).unwrap(), [("x-folder".to_owned(), "mods".to_owned()), ("accept".to_owned(), "*/*".to_owned())]);
}

#[test]
fn a_squeezed_body_is_refused_unless_it_is_the_gz_that_was_asked_for() {
    let s = site(|_, c| answer(c, 200, &[("content-encoding", "gzip")], b"abc"));
    let (t, _) = engine(s.port, 2000, HANDLE_MAX);
    let d = tmp("gz");
    assert_eq!(end(&t, &t.start_download(owner(), &url("/z"), vec![], d.join("a.txt")).unwrap()).fail, Some("encoding"));
    assert_eq!(end(&t, &t.start_download(owner(), &url("/z"), vec![], d.join("a.tar.gz")).unwrap()).state, "done");
}

#[test]
fn cancel_takes_the_part_file_and_a_fourth_at_once_is_refused() {
    let s = site(|_, c| {
        let _ = c.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 10\r\n\r\nabc");
        std::thread::sleep(Duration::from_secs(1));
    });
    let (t, _) = engine(s.port, 300, HANDLE_MAX);
    let d = tmp("cancel");
    let ids: Vec<String> = (1..=3).map(|n| t.start_download(owner(), &url("/h"), vec![], d.join(n.to_string())).unwrap()).collect();
    assert_eq!(t.start_download(owner(), &url("/h"), vec![], d.join("4")).unwrap_err().code, "MINIAPP_RATE_LIMITED");
    t.start_download(Owner { install_id: "i2".into(), ..owner() }, &url("/h"), vec![], d.join("5")).unwrap();
    std::thread::sleep(Duration::from_millis(100));
    t.cancel_where(|_| true);
    for id in &ids {
        assert_eq!(t.view(id).unwrap().state, "canceled");
    }
    std::thread::sleep(Duration::from_millis(600));
    assert!(listing(&d).is_empty(), "{:?}", listing(&d));
}

// ── upload ──────────────────────────────────────────────────────────────────

fn rec(d: &Path, name: &str, bytes: &[u8]) -> handles::FileRec {
    let p = d.join("in.bin");
    std::fs::write(&p, bytes).unwrap();
    let m = std::fs::metadata(&p).unwrap();
    handles::FileRec { h: "f-aaaaaaaa".into(), path: p, name: name.into(), size: m.len(), mtime: m.modified().ok(), mime: "application/octet-stream" }
}
fn spec(file: handles::FileRec, method: &'static str) -> UploadSpec {
    UploadSpec { file, url: url("/u"), method, headers: vec![], form: None }
}

#[test]
fn put_sends_exactly_the_file_and_brings_the_answer_back() {
    let s = site(|_, c| answer(c, 201, &[], b"stored"));
    let (t, _) = engine(s.port, 2000, HANDLE_MAX);
    let d = tmp("up");
    let v = end(&t, &t.start_upload(owner(), spec(rec(&d, "in.bin", &body()), "PUT")).unwrap());
    assert_eq!((v.state, v.status, v.body.as_deref(), v.done, v.up), ("done", Some(201), Some("stored"), 200_000, true));
    let q = s.seen.lock().unwrap()[0].clone();
    assert_eq!((q.method.as_str(), q.body == body(), q.header("content-length"), q.header("cookie")), ("PUT", true, Some("200000"), None));
}

#[test]
fn post_as_a_form_with_the_apps_fields() {
    let s = site(|_, c| answer(c, 200, &[], b""));
    let (t, _) = engine(s.port, 2000, HANDLE_MAX);
    let d = tmp("form");
    let mut sp = spec(rec(&d, "a\".bin", b"DATA"), "POST");
    sp.form = Some(("file".into(), vec![("folder".into(), "mods".into())]));
    assert_eq!(end(&t, &t.start_upload(owner(), sp).unwrap()).state, "done");
    let text = String::from_utf8(s.seen.lock().unwrap()[0].body.clone()).unwrap();
    assert!(text.contains("name=\"folder\"\r\n\r\nmods"), "{text}");
    assert!(text.contains("name=\"file\"; filename=\"a%22.bin\""), "{text}");
    assert!(text.contains("DATA\r\n--cl"), "{text}");
    let mut put_form = spec(rec(&d, "x", b"y"), "PUT");
    put_form.form = Some(("file".into(), vec![]));
    assert_eq!(t.start_upload(owner(), put_form).unwrap_err().code, "MINIAPP_BAD_INPUT");
}

#[test]
fn a_refusal_by_the_site_and_a_redirect_after_a_form() {
    for (status, state, fail) in [(413u16, "failed", Some("status")), (303, "done", None), (302, "failed", Some("redirect"))] {
        let s = site(move |_, c| answer(c, status, &[], b"too big for us"));
        let (t, _) = engine(s.port, 2000, HANDLE_MAX);
        let v = end(&t, &t.start_upload(owner(), spec(rec(&tmp("no-up"), "in", &body()), "PUT")).unwrap());
        assert_eq!((v.state, v.fail, v.status), (state, fail, Some(status)));
    }
}

#[test]
fn a_307_to_a_private_name_sends_the_file_nowhere_else() {
    let s = site(|_, c| answer(c, 307, &[("location", &format!("https://{PRIVATE}/x"))], b""));
    let (t, _) = engine(s.port, 2000, HANDLE_MAX);
    let v = end(&t, &t.start_upload(owner(), spec(rec(&tmp("307"), "in", &body()), "PUT")).unwrap());
    assert_eq!(v.fail, Some("not_approved"));
    assert_eq!(s.seen.lock().unwrap().len(), 1);
}

#[test]
fn a_file_that_changed_since_it_was_picked_is_not_sent() {
    let s = site(|_, c| answer(c, 200, &[], b""));
    let (t, _) = engine(s.port, 2000, HANDLE_MAX);
    let r = rec(&tmp("chg"), "in", &body());
    std::fs::write(&r.path, "something else").unwrap();
    assert_eq!(end(&t, &t.start_upload(owner(), spec(r, "PUT")).unwrap()).fail, Some("changed"));
    assert!(s.seen.lock().unwrap().is_empty());
}

#[test]
fn a_site_that_reads_nothing_stalls_out() {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    std::thread::spawn(move || {
        let held: Vec<_> = l.incoming().take(1).collect();
        std::thread::sleep(Duration::from_secs(5));
        drop(held);
    });
    let (t, _) = engine(port, 300, HANDLE_MAX);
    let v = end(&t, &t.start_upload(owner(), spec(rec(&tmp("mute"), "in", &vec![0; 16 * 1024 * 1024]), "PUT")).unwrap());
    assert_eq!(v.fail, Some("stalled"));
}

// ── the boundary: who may ask ───────────────────────────────────────────────

fn release(caps: &[&str]) -> Release {
    Release {
        release_id: "rel-1".into(),
        app_id: "cl.t".into(),
        version: "1".into(),
        bundle_hash: "a".repeat(64),
        entry: "i".into(),
        files: Vec::new(),
        raw: Value::Null,
        manifest: json!({ "id": "cl.t", "version": "1", "entry": "i", "capabilities": caps, "kind": "connected", "domains": ["files.clfixture.org"] }),
    }
}

struct Picks {
    open: Vec<PathBuf>,
    save: Option<PathBuf>,
    folder: Option<PathBuf>,
    asked: Mutex<Vec<String>>,
}
impl Pickers for Picks {
    fn open(&self, _: bool, _: &[String]) -> Vec<PathBuf> {
        self.asked.lock().unwrap().push("open".into());
        self.open.clone()
    }
    fn save(&self, name: &str, _: &str) -> Option<PathBuf> {
        self.asked.lock().unwrap().push(format!("save {name}"));
        self.save.clone()
    }
    fn folder(&self) -> Option<PathBuf> {
        self.asked.lock().unwrap().push("folder".into());
        self.folder.clone()
    }
}

struct Host {
    dir: PathBuf,
    files: Files,
    picks: Picks,
    rel: Option<Release>,
}

fn host(caps: &[&str]) -> Host {
    let dir = tmp("ipc");
    let (t, _) = engine(1, 100, HANDLE_MAX);
    Host {
        files: Files::new(Some(dir.join("half.json")), t),
        picks: Picks { open: Vec::new(), save: Some(dir.join("saved.bin")), folder: Some(dir.clone()), asked: Mutex::default() },
        rel: Some(release(caps)),
        dir,
    }
}
const BOTH: &[&str] = &["files.pick", "net.transfer"];

fn frame() -> Value {
    json!({ "owner": "own-1", "release_id": "rel-1", "install_id": "inst-1" })
}
fn other_frame() -> Value {
    json!({ "owner": "own-2", "release_id": "rel-1", "install_id": "inst-1" })
}

impl Host {
    fn put(&self, name: &str, data: &[u8]) -> PathBuf {
        let p = self.dir.join(name);
        std::fs::write(&p, data).unwrap();
        p
    }
    fn release_for(&self) -> impl Fn(&str) -> Option<Release> + '_ {
        |id| self.rel.clone().filter(|_| id == "rel-1")
    }
    fn call(&self, op: &str, args: Value) -> Value {
        self.files.files(op, &args, None, &self.release_for(), &self.picks)
    }
    fn bytes(&self, op: &str, args: Value, data: &[u8]) -> Value {
        self.files.files(op, &args, Some(data), &self.release_for(), &self.picks)
    }
    fn drop_files(&self, paths: Vec<PathBuf>) -> Value {
        self.files.note_drop(paths);
        self.files.take_drop(&frame(), &self.release_for())
    }
    fn read(&self, h: &Value, at: u64, len: u64) -> Value {
        self.call("read", json!({ "frame": frame(), "h": h, "at": at, "len": len }))
    }
}

#[test]
fn only_an_open_frame_with_the_capability_in_its_signed_release() {
    let mut x = host(&["files.pick"]);
    x.picks.open = vec![x.put("a.txt", b"a")];
    let r = x.call("download", json!({ "frame": frame(), "app_name": "T", "url": "https://files.clfixture.org/a" }));
    assert_eq!(r["code"], "MINIAPP_NOT_ALLOWED");
    assert_eq!(x.call("pick", json!({ "frame": { "owner": "o", "release_id": "rel-9", "install_id": "i" } }))["code"], "MINIAPP_NOT_ALLOWED");
    x.rel = None;
    assert_eq!(x.call("pick", json!({ "frame": frame() }))["code"], "MINIAPP_NOT_ALLOWED");
    assert!(x.picks.asked.lock().unwrap().is_empty());
}

#[test]
fn malformed_input_is_refused() {
    let x = host(BOTH);
    for (op, args) in [
        ("pick", json!("x")),
        ("pick", json!({})),
        ("pick", json!({ "frame": { "owner": "", "release_id": "rel-1", "install_id": "i" } })),
        ("pick", json!({ "frame": frame(), "accept": "zip" })),
        ("pick", json!({ "frame": frame(), "accept": [1] })),
        ("release", json!({ "owner": 4 })),
        ("save-drop", json!({})),
        ("cancel", json!({ "id": "t-none" })),
        ("upload", json!({ "frame": frame(), "form": 1 })),
        ("nope", json!({})),
    ] {
        let r = x.call(op, args.clone());
        assert_eq!((r["ok"] == false, r["code"].as_str()), (true, Some("MINIAPP_BAD_INPUT")), "{op} {args} {r}");
    }
    assert_eq!(x.call("save-bytes", json!({ "frame": frame(), "ticket": "t" }))["message"], "bytes");
}

#[test]
fn answers_never_carry_a_path() {
    let mut x = host(BOTH);
    x.picks.open = vec![x.put("notes.txt", b"hello")];
    let r = x.call("pick", json!({ "frame": frame(), "multiple": true }));
    assert_eq!((r["value"]["files"][0]["name"].as_str(), r["value"]["files"][0]["mime"].as_str()), (Some("notes.txt"), Some("text/plain")));
    assert!(!r.to_string().contains(x.dir.to_str().unwrap()));
    let bad = x.read(&json!("f-nothing-here"), 0, 1);
    assert_eq!(bad, json!({ "ok": false, "code": "MINIAPP_BAD_HANDLE", "message": "that file is no longer open" }));
}

#[test]
fn handles_read_in_pieces_stay_with_their_frame_and_die() {
    let mut x = host(BOTH);
    x.picks.open = vec![x.put("d.bin", b"abcdefghij")];
    let h = x.call("pick", json!({ "frame": frame() }))["value"]["files"][0]["h"].clone();
    let piece = x.read(&h, 4, 4);
    assert_eq!(B64.decode(piece["value"]["bytes"].as_str().unwrap()).unwrap(), b"efgh");
    assert_eq!(x.read(&h, 8, 100)["value"]["eof"], true);
    assert_eq!(x.read(&h, 0, 5 * 1024 * 1024)["ok"], false);
    assert_eq!(x.call("read", json!({ "frame": other_frame(), "h": h, "at": 0, "len": 1 }))["code"], "MINIAPP_BAD_HANDLE");
    x.call("release", json!({ "owner": "own-1" }));
    assert_eq!(x.read(&h, 0, 1)["code"], "MINIAPP_BAD_HANDLE");
    let again = x.call("pick", json!({ "frame": frame() }))["value"]["files"][0]["h"].clone();
    x.files.page_gone(false);
    assert_eq!(x.read(&again, 0, 1)["code"], "MINIAPP_BAD_HANDLE");
}

#[test]
fn too_large_folders_and_missing_files_are_not_handed_over() {
    let mut x = host(BOTH);
    let folder = x.dir.join("folder");
    std::fs::create_dir(&folder).unwrap();
    let big = x.put("big.bin", &[0; 100]);
    x.picks.open = vec![big.clone()];
    assert_eq!(x.call("pick", json!({ "frame": frame(), "max_bytes": 10 }))["code"], "MINIAPP_TOO_LARGE");
    let r = x.drop_files(vec![folder, x.dir.join("gone"), "relative.txt".into(), big]);
    assert_eq!((r["value"]["skipped"].as_u64(), r["value"]["files"].as_array().unwrap().len()), (Some(3), 1));
    // Taken once.
    assert_eq!(x.files.take_drop(&frame(), &x.release_for())["value"]["files"].as_array().unwrap().len(), 0);
}

#[test]
fn a_drop_needs_the_capability() {
    let x = host(&["net.transfer"]);
    let p = x.put("a.txt", b"a");
    assert_eq!(x.drop_files(vec![p])["code"], "MINIAPP_NOT_ALLOWED");
}

#[test]
fn saving_cleans_the_name_and_a_ticket_works_once_for_its_frame() {
    let x = host(BOTH);
    let t = x.call("save-pick", json!({ "frame": frame(), "name": "../../.bashrc\u{202e}txt.exe" }))["value"].clone();
    assert_eq!(t["name"], "saved.bin");
    assert_eq!(x.picks.asked.lock().unwrap()[0], "save bashrctxt.exe");
    assert_eq!(x.bytes("save-bytes", json!({ "frame": other_frame(), "ticket": t["ticket"] }), b"no")["ok"], false);
    assert_eq!(x.bytes("save-bytes", json!({ "frame": frame(), "ticket": t["ticket"] }), b"hi")["ok"], true);
    assert_eq!(std::fs::read(x.dir.join("saved.bin")).unwrap(), b"hi");
    assert_eq!(x.bytes("save-bytes", json!({ "frame": frame(), "ticket": t["ticket"] }), b"no")["ok"], false);
}

#[test]
fn a_large_file_is_written_in_pieces_under_a_temporary_name() {
    let x = host(BOTH);
    let t = x.call("save-pick", json!({ "frame": frame(), "name": "big.bin" }))["value"]["ticket"].clone();
    let part = |at: u64, data: &[u8], last: bool, f: Value| x.bytes("save-part", json!({ "frame": f, "ticket": t, "at": at, "last": last }), data);
    assert_eq!(part(0, b"ab", false, frame())["ok"], true);
    assert!(!x.dir.join("saved.bin").exists());
    assert_eq!(part(2, b"zz", false, other_frame())["ok"], false);
    assert_eq!(part(9, b"zz", false, frame())["ok"], false);
    assert_eq!(part(2, b"cd", true, frame())["ok"], true);
    assert_eq!(std::fs::read(x.dir.join("saved.bin")).unwrap(), b"abcd");
    assert!(!listing(&x.dir).iter().any(|n| n.ends_with(".clpart")));
    assert_eq!(part(4, b"e", true, frame())["ok"], false);
}

#[test]
fn a_download_from_a_site_that_was_not_approved_asks_nothing() {
    let x = host(BOTH);
    let r = x.call("save-pick", json!({ "frame": frame(), "name": "a", "for": "download", "url": "https://evil.clfixture.org/a" }));
    assert_eq!(r["code"], "MINIAPP_SITE_NOT_APPROVED");
    assert!(x.picks.asked.lock().unwrap().is_empty());
}

#[test]
fn an_apps_cancel_reaches_only_its_own_transfers() {
    let mut x = host(BOTH);
    x.picks.open = vec![x.put("u.bin", b"u")];
    let h = x.call("pick", json!({ "frame": frame() }))["value"]["files"][0]["h"].clone();
    let r = x.call("upload", json!({ "frame": frame(), "app_name": "T", "h": h, "url": "https://files.clfixture.org/u", "method": "PUT" }));
    let id = r["value"]["transfer"].as_str().unwrap_or_else(|| panic!("{r}")).to_owned();
    assert_eq!(end(&x.files.transfers, &id).state, "failed");
    assert_eq!(x.call("cancel", json!({ "id": id, "install_id": "inst-2" }))["ok"], false);
    assert_eq!(x.call("list", json!({}))["value"][0]["direction"], "up");
    assert_eq!(x.call("cancel", json!({ "id": id, "install_id": "inst-1" }))["ok"], true);
    assert_eq!(x.call("cancel-all", json!({}))["ok"], true);
    assert_eq!(x.call("list", json!({}))["value"], json!([]));
}

// ── several files into one folder ───────────────────────────────────────────

impl Host {
    fn many(&self, op: &str, mut args: Value, data: Option<&[u8]>) -> Value {
        if args.get("frame").is_none() {
            args["frame"] = frame();
        }
        self.files.many_op(op, &args, data, &self.release_for(), &self.picks)
    }
    fn start(&self, files: &[(&str, u64)]) -> String {
        let files: Vec<Value> = files.iter().map(|(n, s)| json!({ "name": n, "size": s })).collect();
        let plan = self.many("plan", json!({ "files": files }), None);
        let job = plan["value"]["job"].as_str().unwrap_or_else(|| panic!("{plan}")).to_owned();
        assert_eq!(self.many("folder", json!({ "job": job }), None)["value"], true);
        job
    }
    fn piece(&self, job: &str, file: u64, at: u64, data: &[u8]) -> Value {
        self.many("piece", json!({ "job": job, "file": file, "at": at }), Some(data))
    }
}

fn many_host() -> Host {
    let mut x = host(&[]);
    let chosen = x.dir.join("chosen");
    std::fs::create_dir(&chosen).unwrap();
    x.picks.folder = Some(chosen);
    x
}

#[test]
fn many_files_are_written_whole_and_no_answer_has_a_path() {
    let x = many_host();
    let chosen = x.picks.folder.clone().unwrap();
    let job = x.start(&[("a.txt", 6), ("empty.bin", 0), ("../b.txt", 2)]);
    assert_eq!(x.piece(&job, 0, 0, b"abc")["value"], json!({ "state": "more" }));
    assert!(listing(&chosen).len() == 1 && listing(&chosen)[0].starts_with(".cl-save-"));
    assert_eq!(x.piece(&job, 0, 3, b"def")["value"], json!({ "state": "saved", "name": "a.txt" }));
    assert_eq!(x.piece(&job, 1, 0, b"")["value"], json!({ "state": "saved", "name": "empty.bin" }));
    let last = x.piece(&job, 2, 0, b"hi");
    assert_eq!(last["value"], json!({ "state": "saved", "name": "b.txt" }));
    let end = x.many("end", json!({ "job": job }), None);
    assert_eq!(end["value"].as_array().unwrap().len(), 3);
    assert_eq!(listing(&chosen), ["a.txt", "b.txt", "empty.bin"]);
    assert_eq!(std::fs::read(chosen.join("a.txt")).unwrap(), b"abcdef");
    assert!(!format!("{last}{end}").contains(x.dir.to_str().unwrap()));
    assert_eq!(std::fs::read_to_string(x.dir.join("half.json")).unwrap(), "[]");
}

#[test]
fn nothing_before_the_folder_and_a_closed_window_ends_the_job() {
    let mut x = many_host();
    x.picks.folder = None;
    let plan = x.many("plan", json!({ "files": [{ "name": "a", "size": 1 }] }), None);
    let job = plan["value"]["job"].clone();
    assert_eq!(x.piece(job.as_str().unwrap(), 0, 0, b"a")["message"], "no folder was chosen");
    assert_eq!(x.many("folder", json!({ "job": job }), None)["value"], false);
    assert_eq!(x.many("end", json!({ "job": job }), None)["code"], "MINIAPP_BAD_HANDLE");
}

/// A folder that takes no new file (as a full or read-only disk does): that file fails, nothing of it stays, and the
/// next one is saved once the disk takes it.
#[cfg(unix)]
#[test]
fn a_disk_that_refuses_a_file_fails_that_one_and_the_next_is_saved() {
    use std::os::unix::fs::PermissionsExt;
    let x = many_host();
    let chosen = x.picks.folder.clone().unwrap();
    let job = x.start(&[("a.txt", 1), ("b.txt", 1)]);
    let mode = |m| std::fs::set_permissions(&chosen, std::fs::Permissions::from_mode(m)).unwrap();
    mode(0o500);
    let first = x.piece(&job, 0, 0, b"a");
    mode(0o700);
    assert_eq!(first["value"]["state"], "failed", "{first}");
    assert_eq!(x.piece(&job, 1, 0, b"b")["value"], json!({ "state": "saved", "name": "b.txt" }));
    assert_eq!(listing(&chosen), ["b.txt"]);
}

/// Electron "a disk that keeps no mark does not lose the file": marking is best effort, whatever the path is.
#[cfg(unix)]
#[test]
fn marking_a_file_never_loses_it() {
    let f = tmp("mark").join("x.bin");
    std::fs::write(&f, "data").unwrap();
    super::mark::mark_from_internet(&f);
    super::mark::mark_from_internet(&f.with_file_name("gone"));
    assert_eq!(std::fs::read(&f).unwrap(), b"data");
    assert!(!f.with_file_name("gone").exists());
}

#[test]
fn many_never_replaces_what_is_there_or_follows_a_link() {
    let x = many_host();
    let chosen = x.picks.folder.clone().unwrap();
    std::fs::write(chosen.join("a.txt"), "mine").unwrap();
    let outside = x.put("outside", b"keep");
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&outside, chosen.join("b.txt")).unwrap();
        std::os::unix::fs::symlink(x.dir.join("nowhere"), chosen.join("c.txt")).unwrap();
    }
    let job = x.start(&[("a.txt", 1), ("b.txt", 1), ("c.txt", 1)]);
    assert_eq!(x.piece(&job, 0, 0, b"x")["value"]["name"], "a (2).txt");
    #[cfg(unix)]
    {
        assert_eq!(x.piece(&job, 1, 0, b"y")["value"]["name"], "b (2).txt");
        assert_eq!(x.piece(&job, 2, 0, b"z")["value"]["name"], "c (2).txt");
        assert_eq!(std::fs::read(&outside).unwrap(), b"keep");
        assert!(!x.dir.join("nowhere").exists());
    }
    assert_eq!(std::fs::read(chosen.join("a.txt")).unwrap(), b"mine");
}

#[test]
fn many_cancel_and_a_gone_frame_keep_whole_files_and_no_half_one() {
    for gone in ["cancel", "release", "reload", "quit"] {
        let x = many_host();
        let chosen = x.picks.folder.clone().unwrap();
        let job = x.start(&[("a", 1), ("b", 4)]);
        x.piece(&job, 0, 0, b"a");
        x.piece(&job, 1, 0, b"bb");
        match gone {
            "cancel" => assert_eq!(x.many("cancel", json!({ "job": job }), None)["value"][1]["state"], "canceled"),
            "release" => {
                x.call("release", json!({ "owner": "own-1" }));
            }
            "reload" => x.files.page_gone(false),
            _ => x.files.page_gone(true),
        }
        assert_eq!(listing(&chosen), ["a"], "{gone}");
    }
}

#[test]
fn after_a_crash_only_our_half_files_are_removed() {
    let d = tmp("sweep");
    let half = d.join(save_many::temp_name());
    let other = d.join("notes.clpart");
    std::fs::write(&half, "x").unwrap();
    std::fs::write(&other, "x").unwrap();
    std::fs::write(d.join("half.json"), json!([half, other, "relative"]).to_string()).unwrap();
    let _ = SaveMany::new(Some(d.join("half.json")));
    assert_eq!(listing(&d), ["half.json", "notes.clpart"]);
}

#[test]
fn a_renderer_that_lies_about_many_is_refused() {
    let x = many_host();
    let many: Vec<Value> = (0..51).map(|i| json!({ "name": format!("{i}"), "size": 1 })).collect();
    for files in [json!([]), json!(many), json!([{ "name": "", "size": 1 }]), json!([{ "name": "a", "size": -1 }]), json!([{ "name": "a", "size": 1.5 }]), json!("a")] {
        assert_eq!(x.many("plan", json!({ "files": files }), None)["ok"], false, "{files}");
    }
    assert_eq!(x.many("plan", json!({ "files": [{ "name": "a", "size": 101 * 1024 * 1024 }] }), None)["code"], "MINIAPP_TOO_LARGE");
    let six: Vec<Value> = (0..6).map(|i| json!({ "name": format!("{i}"), "size": 90 * 1024 * 1024 })).collect();
    assert_eq!(x.many("plan", json!({ "files": six }), None)["message"], "at most 500 MB together");
    assert!(x.picks.asked.lock().unwrap().is_empty());

    let job = x.start(&[("a", 2), ("b", 2)]);
    assert_eq!(x.many("folder", json!({ "job": job, "path": "/etc" }), None)["message"], "the folder is already chosen");
    assert_eq!(x.piece(&job, 1, 0, b"b")["message"], "pieces come in order");
    assert_eq!(x.piece(&job, 0, 1, b"a")["message"], "pieces come in order");
    assert_eq!(x.piece(&job, 7, 0, b"a")["message"], "file");
    assert_eq!(x.piece(&job, 0, 0, &vec![0; 5 * 1024 * 1024])["code"], "MINIAPP_TOO_LARGE");
    assert_eq!(x.piece(&job, 0, 0, b"abc")["code"], "MINIAPP_TOO_LARGE");
    assert_eq!(x.piece(&job, 1, 0, b"bb")["value"]["state"], "saved");
}

#[test]
fn another_frame_cannot_use_the_job_and_there_is_one_at_a_time() {
    let x = many_host();
    let job = x.start(&[("a", 1)]);
    for f in [other_frame(), json!({ "owner": "own-1", "release_id": "rel-1", "install_id": "inst-2" })] {
        for op in ["piece", "cancel", "end", "folder"] {
            let r = x.many(op, json!({ "frame": f, "job": job, "file": 0, "at": 0 }), Some(b"a"));
            assert_eq!(r["code"], "MINIAPP_BAD_HANDLE", "{op}");
        }
    }
    assert_eq!(x.many("plan", json!({ "files": [{ "name": "b", "size": 1 }] }), None)["code"], "MINIAPP_RATE_LIMITED");
}

// ── a large save, piece by piece, against whatever else happens meanwhile (the app aborts on a panic) ──

fn piece_args(at: u64) -> serde_json::Map<String, Value> {
    json!({ "ticket": "t", "at": at }).as_object().unwrap().clone()
}
fn temps(dir: &std::path::Path) -> usize {
    listing(dir).iter().filter(|n| n.starts_with(".cl-save-")).count()
}

#[test]
fn a_save_dropped_while_a_piece_arrives_is_an_answer_not_a_crash() {
    let x = host(BOTH);
    for i in 0..4000u32 {
        x.files.tickets.lock().unwrap().push_back(("t".into(), "own".into(), x.dir.join("out.bin")));
        x.files.save_part("own", &piece_args(0), b"ab").unwrap();
        let go = std::sync::Barrier::new(2);
        std::thread::scope(|s| {
            let piece = s.spawn(|| {
                go.wait();
                let _ = x.files.save_part("own", &piece_args(2), b"cd");
            });
            go.wait();
            for _ in 0..(i % 512) * 4 {
                std::hint::spin_loop();
            }
            x.files.drop_part("t");
            assert!(piece.join().is_ok(), "the piece crashed in round {i}");
        });
    }
    assert_eq!(temps(&x.dir), 0);
}

#[test]
fn two_first_pieces_spend_one_ticket_and_leave_one_file() {
    let x = host(BOTH);
    for _ in 0..500 {
        x.files.tickets.lock().unwrap().push_back(("t".into(), "own".into(), x.dir.join("out.bin")));
        let go = std::sync::Barrier::new(2);
        let taken = std::thread::scope(|s| {
            let first = || {
                go.wait();
                x.files.save_part("own", &piece_args(0), b"ab").is_ok()
            };
            let (a, b) = (s.spawn(first), s.spawn(first));
            u32::from(a.join().unwrap()) + u32::from(b.join().unwrap())
        });
        assert_eq!((taken, temps(&x.dir), x.files.tickets.lock().unwrap().len()), (1, 1, 0));
        x.files.drop_part("t");
    }
}
