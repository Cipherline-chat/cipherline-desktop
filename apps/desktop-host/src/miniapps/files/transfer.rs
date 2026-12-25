//! `net.upload` and `net.download` (contract 32), Electron's `files/transfer.ts`: bytes go straight between the member's
//! disk and a site the app's release declares and the admin approved. Nothing passes through Cipherline, no cookie and no
//! Cipherline header is sent.
//!
//! Every hop (the first address and every redirect) must be https on the default port, on an approved host, and resolve to
//! public addresses only; the connection is pinned to the address that was checked. A download is written beside the place
//! the member chose and only takes that name when every byte is there. One thread per running transfer; a cancel is seen
//! between pieces (a connection that stopped moving ends after `stall`).
use super::handles::{random_hex, FileRec};
use super::names::*;
use crate::miniapps::domains::app_url_allowed;
use crate::miniapps::errors::{err, HostResult, BAD_INPUT, RATE_LIMITED, SITE_NOT_APPROVED, TRANSFER_FAILED};
use serde_json::{json, Map, Value};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use url::Url;

/// Room left on the disk after a download.
const DISK_SPARE: u64 = 200 * 1024 * 1024;
const DISK_LOOK_EVERY: u64 = 64 * 1024 * 1024;
const FINISHED_KEPT: usize = 30;

/// Where one request really goes. Production: the address as it is, pinned to what the guard resolved.
pub struct Target {
    pub url: String,
    pub pin: Option<SocketAddr>,
}

pub struct Deps {
    /// The SSRF guard: fails unless every address of the host is public.
    #[allow(clippy::type_complexity)]
    pub guard: Box<dyn Fn(&Url) -> Result<Target, ()> + Send + Sync>,
    pub free_bytes: Box<dyn Fn(&Path) -> Option<u64> + Send + Sync>,
    pub stall: Duration,
    pub reply: Duration,
    pub max_bytes: u64,
}

impl Default for Deps {
    fn default() -> Self {
        Deps {
            guard: Box::new(|u| crate::net::resolve_public(u).map(|pin| Target { url: u.to_string(), pin: Some(pin) }).map_err(|_| ())),
            free_bytes: Box::new(free_bytes),
            stall: Duration::from_millis(STALL_MS),
            reply: Duration::from_millis(REPLY_MS),
            max_bytes: HANDLE_BYTES_MAX,
        }
    }
}

#[cfg(windows)]
fn free_bytes(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0u64;
    unsafe { windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(windows::core::PCWSTR(wide.as_ptr()), Some(&mut free), None, None) }.ok()?;
    Some(free)
}
#[cfg(unix)]
fn free_bytes(dir: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
    (unsafe { libc::statvfs(c.as_ptr(), &mut s) } == 0).then(|| (s.f_bavail as u64).saturating_mul(s.f_frsize as u64))
}

/// What the window is told about a transfer (Electron's `TransferView`).
#[derive(Clone, Debug, PartialEq)]
pub struct View {
    pub id: String,
    pub install_id: String,
    pub app_name: String,
    pub name: String,
    pub up: bool,
    pub site: String,
    pub state: &'static str,
    pub waiting: bool,
    pub done: u64,
    pub total: Option<u64>,
    pub status: Option<u16>,
    pub body: Option<String>,
    pub fail: Option<&'static str>,
    pub resumable: bool,
    pub keep: bool,
}

impl View {
    pub fn json(&self) -> Value {
        let mut v = json!({
            "id": self.id, "installId": self.install_id, "appName": self.app_name, "name": self.name,
            "direction": if self.up { "up" } else { "down" }, "site": self.site, "state": self.state,
            "waiting": self.waiting, "done": self.done, "total": self.total, "resumable": self.resumable, "keep": self.keep,
        });
        let o = v.as_object_mut().expect("object");
        if let Some(s) = self.status {
            o.insert("status".into(), json!(s));
        }
        if let Some(b) = &self.body {
            o.insert("body".into(), json!(b));
        }
        if let Some(f) = self.fail {
            o.insert("fail".into(), json!(f));
        }
        v
    }
}

#[derive(Clone)]
pub struct Owner {
    pub install_id: String,
    pub app_name: String,
    pub release_id: String,
    pub domains: Vec<String>,
}

pub struct UploadSpec {
    pub file: FileRec,
    pub url: String,
    pub method: &'static str,
    pub headers: Vec<(String, String)>,
    /// `(file_field, fields)`.
    pub form: Option<(String, Vec<(String, String)>)>,
}

/// The app's headers, checked: names from the short list, values one plain line.
pub fn clean_headers(headers: Option<&Map<String, Value>>) -> HostResult<Vec<(String, String)>> {
    let mut out = Vec::new();
    for (k, v) in headers.into_iter().flatten() {
        let ok = app_header_allowed(k)
            && v.as_str().is_some_and(|v| v.len() <= 1024 && v.chars().all(|c| c == '\t' || (' '..='~').contains(&c) || ('\u{80}'..='\u{ff}').contains(&c)));
        if !ok {
            let short: String = k.chars().take(40).collect();
            return Err(err(BAD_INPUT, format!("the header \"{short}\" is not allowed")));
        }
        out.push((k.to_ascii_lowercase(), v.as_str().unwrap_or("").to_owned()));
    }
    Ok(out)
}

fn quoted(s: &str) -> String {
    let mut out = String::new();
    let mut in_break = false;
    for c in s.chars() {
        if c == '\r' || c == '\n' {
            if !in_break {
                out.push(' ');
            }
            in_break = true;
            continue;
        }
        in_break = false;
        if c == '"' {
            out.push_str("%22");
        } else {
            out.push(c);
        }
    }
    out
}

/// The text around the file in a `multipart/form-data` body.
pub fn multipart(field: &str, fields: &[(String, String)], file_name: &str, mime: &str, boundary: &str) -> (Vec<u8>, Vec<u8>) {
    let mut head = String::new();
    for (k, v) in fields {
        head.push_str(&format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"\r\n\r\n{v}\r\n", quoted(k)));
    }
    head.push_str(&format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"; filename=\"{}\"\r\nContent-Type: {mime}\r\n\r\n", quoted(field), quoted(file_name)));
    (head.into_bytes(), format!("\r\n--{boundary}--\r\n").into_bytes())
}

struct Down {
    url: String,
    dest: PathBuf,
    part: PathBuf,
    etag: Option<String>,
}

struct Job {
    view: View,
    from: Owner,
    up: Option<Arc<UploadSpec>>,
    down: Option<Down>,
    headers: Vec<(String, String)>,
    /// Stops the thread that is running for this job; a new run gets a new one.
    stop: Arc<AtomicBool>,
    running_thread: bool,
    last_sent: Option<Instant>,
}

struct Failed {
    why: &'static str,
    status: Option<u16>,
    body: Option<String>,
}
fn failed(why: &'static str) -> Failed {
    Failed { why, status: None, body: None }
}
fn at_status(why: &'static str, status: u16) -> Failed {
    Failed { why, status: Some(status), body: None }
}

type Emit = Box<dyn Fn(&View, &str) + Send + Sync>;

struct Inner {
    jobs: Mutex<Vec<(String, Job)>>,
    deps: Deps,
    /// Gets the view and the release it belongs to.
    emit: Mutex<Option<Emit>>,
}

#[derive(Clone)]
pub struct Transfers {
    inner: Arc<Inner>,
}

impl Transfers {
    pub fn new(deps: Deps) -> Self {
        Transfers { inner: Arc::new(Inner { jobs: Mutex::new(Vec::new()), deps, emit: Mutex::new(None) }) }
    }

    pub fn on_change(&self, f: impl Fn(&View, &str) + Send + Sync + 'static) {
        *self.inner.emit.lock().unwrap_or_else(|p| p.into_inner()) = Some(Box::new(f));
    }

    fn jobs(&self) -> MutexGuard<'_, Vec<(String, Job)>> {
        self.inner.jobs.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn with<R>(&self, id: &str, f: impl FnOnce(&mut Job) -> R) -> Option<R> {
        self.jobs().iter_mut().find(|j| j.0 == id).map(|j| f(&mut j.1))
    }

    pub fn list(&self) -> Vec<View> {
        self.jobs().iter().map(|j| j.1.view.clone()).collect()
    }
    pub fn view(&self, id: &str) -> Option<View> {
        self.with(id, |j| j.view.clone())
    }

    fn send(&self, id: &str, now: bool) {
        let Some(Some((view, release))) = self.with(id, |j| {
            let due = now || j.last_sent.is_none_or(|t| t.elapsed() >= Duration::from_millis(PROGRESS_MS));
            due.then(|| {
                j.last_sent = Some(Instant::now());
                (j.view.clone(), j.from.release_id.clone())
            })
        }) else {
            return;
        };
        if let Some(emit) = self.inner.emit.lock().unwrap_or_else(|p| p.into_inner()).as_ref() {
            emit(&view, &release);
        }
    }

    /// The address as the app gave it must already be acceptable: a refusal here is an answer, not a failed transfer.
    pub fn require_approved(url: &str, domains: &[String]) -> HostResult<Url> {
        app_url_allowed(url, domains)
            .then(|| Url::parse(url).ok())
            .flatten()
            .ok_or_else(|| err(SITE_NOT_APPROVED, "that website is not on this app's approved list"))
    }

    fn require_room(&self, install: &str) -> HostResult<()> {
        if self.jobs().iter().filter(|j| j.1.view.install_id == install && j.1.view.state == "running").count() >= TRANSFERS_PER_APP {
            return Err(err(RATE_LIMITED, format!("at most {TRANSFERS_PER_APP} transfers at once")));
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn add(&self, from: Owner, url: &Url, name: String, total: Option<u64>, up: Option<Arc<UploadSpec>>, down: Option<Down>, headers: Vec<(String, String)>) -> String {
        loop {
            let old = {
                let jobs = self.jobs();
                let done: Vec<&String> = jobs.iter().filter(|j| j.1.view.state != "running").map(|j| &j.0).collect();
                (done.len() >= FINISHED_KEPT).then(|| done[0].clone())
            };
            match old {
                Some(id) => self.remove(&id),
                None => break,
            }
        }
        let id = format!("t-{}", random_hex(12));
        let view = View {
            id: id.clone(), install_id: from.install_id.clone(), app_name: from.app_name.clone(), name, up: up.is_some(),
            site: url.host_str().unwrap_or("").to_owned(), state: "running", waiting: true, done: 0, total, status: None, body: None, fail: None, resumable: false, keep: false,
        };
        self.jobs().push((id.clone(), Job { view, from, up, down, headers, stop: Arc::default(), running_thread: false, last_sent: None }));
        id
    }

    pub fn start_upload(&self, from: Owner, spec: UploadSpec) -> HostResult<String> {
        let url = Self::require_approved(&spec.url, &from.domains)?;
        if spec.form.is_some() && spec.method != "POST" {
            return Err(err(BAD_INPUT, "a form is sent with POST"));
        }
        self.require_room(&from.install_id)?;
        let (name, size, headers) = (spec.file.name.clone(), spec.file.size, spec.headers.clone());
        let id = self.add(from, &url, name, Some(size), Some(Arc::new(spec)), None, headers);
        self.run(&id);
        Ok(id)
    }

    pub fn start_download(&self, from: Owner, url: &str, headers: Vec<(String, String)>, dest: PathBuf) -> HostResult<String> {
        let parsed = Self::require_approved(url, &from.domains)?;
        self.require_room(&from.install_id)?;
        let mut part = dest.clone().into_os_string();
        part.push(format!(".{}.clpart", random_hex(3)));
        let name = dest.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let id = self.add(from, &parsed, name, None, None, Some(Down { url: url.to_owned(), dest, part: part.into(), etag: None }), headers);
        self.run(&id);
        Ok(id)
    }

    pub fn resume(&self, id: &str) -> HostResult<()> {
        let (install, ok) = self
            .with(id, |j| (j.view.install_id.clone(), j.view.state == "failed" && j.view.resumable && j.down.is_some() && !j.running_thread))
            .ok_or_else(|| err(BAD_INPUT, "no such transfer"))?;
        if !ok {
            return Err(err(TRANSFER_FAILED, "this transfer cannot go on"));
        }
        self.require_room(&install)?;
        self.with(id, |j| {
            j.view.state = "running";
            j.view.waiting = true;
            j.view.status = None;
            j.view.fail = None;
        });
        self.run(id);
        Ok(())
    }

    pub fn cancel(&self, id: &str) {
        let Some(true) = self.with(id, |j| {
            if j.view.state != "running" && j.view.state != "failed" {
                return false;
            }
            j.view.state = "canceled";
            j.view.waiting = false;
            j.view.resumable = false;
            j.view.fail = None;
            j.stop.store(true, Ordering::SeqCst);
            // A running thread removes its part file itself.
            if !j.running_thread {
                if let Some(d) = &j.down {
                    let _ = std::fs::remove_file(&d.part);
                }
            }
            true
        }) else {
            return;
        };
        self.send(id, true);
    }

    pub fn remove(&self, id: &str) {
        self.cancel(id);
        let mut jobs = self.jobs();
        if let Some(i) = jobs.iter().position(|j| j.0 == id) {
            let (_, j) = jobs.remove(i);
            if let Some(d) = j.down.as_ref().filter(|_| j.view.state != "done") {
                let _ = std::fs::remove_file(&d.part);
            }
        }
    }

    pub fn set_keep(&self, id: &str, keep: bool) {
        if self.with(id, |j| j.view.keep = keep).is_some() {
            self.send(id, true);
        }
    }

    /// What the member did not say may go on, stops.
    pub fn cancel_where(&self, pick: impl Fn(&View) -> bool) {
        let ids: Vec<String> = self.jobs().iter().filter(|j| pick(&j.1.view)).map(|j| j.0.clone()).collect();
        for id in ids {
            self.cancel(&id);
        }
    }

    fn run(&self, id: &str) {
        let Some((up, stop)) = self.with(id, |j| {
            j.stop = Arc::default();
            j.running_thread = true;
            (j.up.clone(), j.stop.clone())
        }) else {
            return;
        };
        self.send(id, true);
        let (me, id) = (self.clone(), id.to_owned());
        std::thread::spawn(move || {
            let out = match &up {
                Some(spec) => me.upload(&id, spec, &stop),
                None => me.download(&id, &stop),
            };
            me.settle(&id, out);
        });
    }

    fn settle(&self, id: &str, out: Result<(), Failed>) {
        let found = self.with(id, |j| {
            j.running_thread = false;
            if j.view.state == "running" {
                match out {
                    Ok(()) => {
                        j.view.state = "done";
                        j.view.waiting = false;
                        j.view.resumable = false;
                    }
                    Err(f) => {
                        j.view.state = "failed";
                        j.view.waiting = false;
                        j.view.fail = Some(f.why);
                        j.view.status = f.status.or(j.view.status);
                        j.view.body = f.body.or(j.view.body.take());
                        if let Some(d) = &j.down {
                            // Only a part file that can be continued is kept.
                            let have = std::fs::metadata(&d.part).map_or(0, |m| m.len());
                            j.view.resumable = matches!(f.why, "connection" | "stalled" | "length") && d.etag.is_some() && j.view.total.is_some_and(|t| have > 0 && have < t);
                            if j.view.resumable {
                                j.view.done = have;
                            } else {
                                let _ = std::fs::remove_file(&d.part);
                            }
                        }
                    }
                }
            } else if j.view.state == "canceled" {
                if let Some(d) = &j.down {
                    let _ = std::fs::remove_file(&d.part);
                }
            }
        });
        if found.is_some() {
            self.send(id, true);
        }
    }

    /// The guard, then an agent for this one request.
    fn hop(&self, url: &Url, domains: &[String], read: Duration) -> Result<(ureq::Agent, String), Failed> {
        if !app_url_allowed(url.as_str(), domains) {
            return Err(failed("not_approved"));
        }
        let t = (self.inner.deps.guard)(url).map_err(|()| failed("not_approved"))?;
        let mut b = crate::net::agent_builder();
        if let Some(pin) = t.pin {
            b = crate::net::pin(b, pin);
        }
        let agent = b.redirects(0).timeout_connect(Duration::from_secs(20)).timeout_read(read).timeout_write(self.inner.deps.stall).build();
        Ok((agent, t.url))
    }

    fn upload(&self, id: &str, up: &UploadSpec, stop: &AtomicBool) -> Result<(), Failed> {
        let st = std::fs::metadata(&up.file.path).map_err(|_| failed("changed"))?;
        if st.len() != up.file.size || st.modified().ok() != up.file.mtime {
            return Err(failed("changed"));
        }
        let (domains, mut headers) = self.with(id, |j| (j.from.domains.clone(), j.headers.clone())).ok_or_else(|| failed("connection"))?;
        let mut url = Url::parse(&up.url).map_err(|_| failed("not_approved"))?;
        let mut hops = 0;
        loop {
            let boundary = format!("cl{}", random_hex(18));
            let (head, tail) = up.form.as_ref().map_or_else(Default::default, |(field, fields)| multipart(field, fields, &up.file.name, up.file.mime, &boundary));
            let length = head.len() as u64 + up.file.size + tail.len() as u64;
            let (agent, wire) = self.hop(&url, &domains, self.inner.deps.reply)?;
            let mut req = agent.request(up.method, &wire);
            for (k, v) in &headers {
                req = req.set(k, v);
            }
            req = req.set("content-length", &length.to_string());
            if up.form.is_some() {
                req = req.set("content-type", &format!("multipart/form-data; boundary={boundary}"));
            } else if !headers.iter().any(|h| h.0 == "content-type") {
                req = req.set("content-type", up.file.mime);
            }
            self.with(id, |j| j.view.done = 0);
            let file = std::fs::File::open(&up.file.path).map_err(|_| failed("changed"))?;
            let mut source = Source { me: self, id, stop, file: file.take(up.file.size), sent: 0, size: up.file.size, short: false };
            let body = std::io::Cursor::new(head).chain(&mut source).chain(std::io::Cursor::new(tail));
            let res = req.send(body);
            let short = source.short;
            let res = match res {
                Ok(r) | Err(ureq::Error::Status(_, r)) => r,
                Err(e) => return Err(failed(if short { "connection" } else if timed_out(&e.to_string()) { "stalled" } else { "connection" })),
            };
            if stop.load(Ordering::SeqCst) {
                return Err(failed("connection"));
            }
            let status = res.status();
            let location = res.header("location").map(str::to_owned);
            let mut text = Vec::new();
            res.into_reader().take(RESPONSE_CHARS as u64 * 3).read_to_end(&mut text).map_err(|_| failed("connection"))?;
            let text: String = String::from_utf8_lossy(&text).chars().take(RESPONSE_CHARS).collect();
            self.with(id, |j| {
                j.view.waiting = false;
                j.view.status = Some(status);
            });
            if matches!(status, 307 | 308) {
                if let Some(to) = &location {
                    if hops >= REDIRECTS {
                        return Err(at_status("redirect", status));
                    }
                    let next = url.join(to).map_err(|_| at_status("redirect", status))?;
                    if next.host_str() != url.host_str() {
                        headers.clear();
                    }
                    url = next;
                    hops += 1;
                    continue;
                }
            }
            // 303 after a form is the usual "got it, now look here".
            if (200..300).contains(&status) || status == 303 {
                self.with(id, |j| {
                    j.view.done = up.file.size;
                    j.view.body = Some(text);
                });
                return Ok(());
            }
            return Err(Failed { why: if (300..400).contains(&status) { "redirect" } else { "status" }, status: Some(status), body: Some(text) });
        }
    }

    fn download(&self, id: &str, stop: &AtomicBool) -> Result<(), Failed> {
        let deps = &self.inner.deps;
        let gone = || failed("connection");
        let (domains, mut headers, first, dest, part) = self
            .with(id, |j| {
                let d = j.down.as_ref().expect("a download");
                (j.from.domains.clone(), j.headers.clone(), d.url.clone(), d.dest.clone(), d.part.clone())
            })
            .ok_or_else(gone)?;
        let mut url = Url::parse(&first).map_err(|_| failed("not_approved"))?;
        let dir = dest.parent().map(Path::to_owned).unwrap_or_default();
        let gzip_file = dest.file_name().is_some_and(|n| {
            let n = n.to_string_lossy().to_lowercase();
            n.ends_with(".gz") || n.ends_with(".tgz")
        });
        let mut hops = 0;
        loop {
            let (etag, known) = self.with(id, |j| (j.down.as_ref().and_then(|d| d.etag.clone()), j.view.total)).ok_or_else(gone)?;
            let have = if etag.is_some() && known.is_some() { std::fs::metadata(&part).map_or(0, |m| m.len()) } else { 0 };
            let (agent, wire) = self.hop(&url, &domains, deps.stall)?;
            let mut req = agent.get(&wire);
            for (k, v) in &headers {
                req = req.set(k, v);
            }
            req = req.set("accept-encoding", "identity");
            if let Some(tag) = etag.as_ref().filter(|_| have > 0) {
                req = req.set("range", &format!("bytes={have}-")).set("if-range", tag);
            }
            let res = match req.call() {
                Ok(r) | Err(ureq::Error::Status(_, r)) => r,
                Err(e) => return Err(failed(if timed_out(&e.to_string()) { "stalled" } else { "connection" })),
            };
            if stop.load(Ordering::SeqCst) {
                return Err(gone());
            }
            let status = res.status();
            self.with(id, |j| {
                j.view.waiting = false;
                j.view.status = Some(status);
            });
            if (300..400).contains(&status) {
                if let Some(to) = res.header("location") {
                    if hops >= REDIRECTS {
                        return Err(at_status("redirect", status));
                    }
                    let next = url.join(to).map_err(|_| at_status("redirect", status))?;
                    if next.host_str() != url.host_str() {
                        headers.clear();
                    }
                    url = next;
                    hops += 1;
                    continue;
                }
            }
            let length: Option<u64> = res.header("content-length").filter(|v| v.len() <= 15 && v.bytes().all(|b| b.is_ascii_digit())).and_then(|v| v.parse().ok());
            let (at, total) = if status == 206 && have > 0 {
                let range = res.header("content-range").and_then(parse_content_range);
                match range {
                    Some((from, total)) if from == have && Some(total) == known => (have, known),
                    _ => return Err(at_status("length", status)),
                }
            } else if status == 200 {
                (0, length)
            } else {
                return Err(at_status("status", status));
            };
            let coding = res.header("content-encoding").unwrap_or("identity").to_ascii_lowercase();
            if coding != "identity" && !(coding == "gzip" && gzip_file) {
                return Err(at_status("encoding", status));
            }
            if total.is_some_and(|t| t > deps.max_bytes) {
                return Err(at_status("too_large", status));
            }
            let ranges = status == 206 || res.header("accept-ranges").is_some_and(|v| v.eq_ignore_ascii_case("bytes"));
            let new_tag = res.header("etag").filter(|t| ranges && !t.starts_with("W/")).map(str::to_owned);
            self.with(id, |j| {
                j.view.total = total;
                j.view.done = at;
                j.view.resumable = new_tag.is_some() && total.is_some();
                if let Some(d) = j.down.as_mut() {
                    d.etag = new_tag;
                }
            });
            self.send(id, false);
            if (deps.free_bytes)(&dir).is_some_and(|free| total.unwrap_or(0).saturating_sub(at) + DISK_SPARE > free) {
                return Err(at_status("no_space", status));
            }
            let mut out = std::fs::OpenOptions::new().write(true).create(true).truncate(at == 0).open(&part).map_err(|_| failed("disk"))?;
            out.seek(SeekFrom::Start(at)).map_err(|_| failed("disk"))?;
            let mut body = res.into_reader();
            let mut buf = vec![0u8; 256 * 1024];
            let (mut written, mut looked) = (at, at);
            loop {
                if stop.load(Ordering::SeqCst) {
                    return Err(gone());
                }
                let n = match body.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => n,
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(e) => return Err(failed(if timed_out(&e.to_string()) || matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) { "stalled" } else { "connection" })),
                };
                written += n as u64;
                if written > deps.max_bytes {
                    return Err(at_status("too_large", status));
                }
                out.write_all(&buf[..n]).map_err(|e| failed(if e.kind() == std::io::ErrorKind::StorageFull { "no_space" } else { "disk" }))?;
                self.with(id, |j| j.view.done = written);
                self.send(id, false);
                if written - looked > DISK_LOOK_EVERY {
                    looked = written;
                    if (deps.free_bytes)(&dir).is_some_and(|free| free < DISK_SPARE) {
                        return Err(failed("no_space"));
                    }
                }
            }
            if total.is_some_and(|t| written != t) {
                return Err(at_status("length", status));
            }
            out.sync_all().map_err(|_| failed("disk"))?;
            break;
        }
        // Canceled after the last byte: nothing gets the name.
        if stop.load(Ordering::SeqCst) {
            return Err(gone());
        }
        super::mark::mark_from_internet(&part);
        std::fs::rename(&part, &dest).map_err(|_| failed("disk"))
    }
}

/// A socket deadline passed. Unix says "temporarily unavailable" for one on a write, Windows may give only the number.
fn timed_out(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    ["timed out", "timeout", "temporarily unavailable", "os error 10060"].iter().any(|w| m.contains(w))
}

/// `bytes <from>-<to>/<total>`.
fn parse_content_range(v: &str) -> Option<(u64, u64)> {
    let (range, total) = v.strip_prefix("bytes ")?.split_once('/')?;
    let (from, to) = range.split_once('-')?;
    to.parse::<u64>().ok()?;
    Some((from.parse().ok()?, total.parse().ok()?))
}

/// The file being uploaded, counted on its way out; ends the request when the transfer is canceled.
struct Source<'a> {
    me: &'a Transfers,
    id: &'a str,
    stop: &'a AtomicBool,
    file: std::io::Take<std::fs::File>,
    sent: u64,
    size: u64,
    short: bool,
}

impl Read for Source<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.stop.load(Ordering::SeqCst) {
            return Err(std::io::Error::other("canceled"));
        }
        let n = self.file.read(buf)?;
        if n == 0 && self.sent != self.size && !buf.is_empty() {
            self.short = true;
            return Err(std::io::Error::other("the file got shorter"));
        }
        self.sent += n as u64;
        let sent = self.sent;
        self.me.with(self.id, |j| j.view.done = sent);
        self.me.send(self.id, false);
        Ok(n)
    }
}
