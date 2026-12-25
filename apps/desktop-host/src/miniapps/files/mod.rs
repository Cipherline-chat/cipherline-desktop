//! Files and transfers in apps (contract 32), Electron's `electron/miniapps/files/` (`ipc.ts` is this file). The renderer
//! names the frame it speaks for; this side checks that such a frame is open and reads the capability and the approved
//! sites from the SIGNED release itself, never from the renderer. Paths never leave this side: files come in through the
//! system's own picker, a real drop (the window hands the host the dropped files) or the save window.
pub mod handles;
pub mod mark;
pub mod names;
pub mod save_many;
pub mod transfer;

use crate::miniapps::domains::release_domains;
use crate::miniapps::errors::{err, wrap, HostResult, BAD_INPUT, NOT_ALLOWED, TOO_LARGE};
use crate::miniapps::release::Release;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use handles::{dialog_extensions, random_hex, read_piece, HandleStore};
use save_many::SaveMany;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use transfer::{clean_headers, Owner, Transfers, UploadSpec};

/// The most `save-part` writes into one file: above any file a helper can offer.
const SAVE_PARTS_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const TICKETS_KEPT: usize = 50;

/// The system's windows. A closed window is `None` / an empty list.
pub trait Pickers: Send + Sync {
    fn open(&self, multiple: bool, extensions: &[String]) -> Vec<PathBuf>;
    fn save(&self, name: &str, extension: &str) -> Option<PathBuf>;
    fn folder(&self) -> Option<PathBuf>;
}

pub type ReleaseFor<'a> = dyn Fn(&str) -> Option<Release> + 'a;

struct Frame {
    owner: String,
    install_id: String,
    rec: Release,
}

struct Part {
    owner: String,
    dest: PathBuf,
    temp: PathBuf,
    written: u64,
}

pub struct Files {
    handles: Mutex<HandleStore>,
    pub many: SaveMany,
    pub transfers: Transfers,
    /// Save places chosen but not used yet: `(ticket, owner, dest)`, oldest first.
    tickets: Mutex<VecDeque<(String, String, PathBuf)>>,
    /// `save-part`: a file too large for one message, under a temporary name until its last piece is there.
    parts: Mutex<HashMap<String, Part>>,
    /// What the window saw dropped on an app's drop zone, not yet taken.
    dropped: Mutex<Vec<PathBuf>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

fn obj(v: &Value) -> HostResult<&Map<String, Value>> {
    v.as_object().ok_or_else(|| err(BAD_INPUT, "expected an object"))
}
fn st<'a>(o: &'a Map<String, Value>, k: &str, max: usize) -> HostResult<&'a str> {
    o.get(k).and_then(Value::as_str).filter(|s| !s.is_empty() && s.chars().count() <= max).ok_or_else(|| err(BAD_INPUT, k.to_owned()))
}
fn strings(v: Option<&Value>) -> HostResult<Vec<String>> {
    match v {
        None => Ok(Vec::new()),
        Some(Value::Array(a)) if a.len() <= 32 => a.iter().map(|x| x.as_str().filter(|s| s.len() <= 100).map(str::to_owned)).collect::<Option<_>>().ok_or_else(|| err(BAD_INPUT, "accept")),
        Some(_) => Err(err(BAD_INPUT, "accept")),
    }
}
/// A small string-to-string map (headers, form fields).
fn record<'a>(v: Option<&'a Value>, what: &str) -> HostResult<Option<&'a Map<String, Value>>> {
    let Some(v) = v else { return Ok(None) };
    let o = obj(v)?;
    let ok = o.len() <= 20 && o.iter().all(|(k, x)| k.len() <= 64 && x.as_str().is_some_and(|x| x.len() <= 2048));
    ok.then_some(Some(o)).ok_or_else(|| err(BAD_INPUT, what.to_owned()))
}

impl Files {
    pub fn new(journal: Option<PathBuf>, transfers: Transfers) -> Self {
        Files { handles: Mutex::default(), many: SaveMany::new(journal), transfers, tickets: Mutex::default(), parts: Mutex::default(), dropped: Mutex::default() }
    }

    fn frame(&self, v: Option<&Value>, capability: Option<&str>, release_for: &ReleaseFor) -> HostResult<Frame> {
        let o = obj(v.unwrap_or(&Value::Null))?;
        let owner = st(o, "owner", 64)?.to_owned();
        let rec = release_for(st(o, "release_id", 64)?).ok_or_else(|| err(NOT_ALLOWED, "the app is not open"))?;
        if let Some(c) = capability {
            let has = rec.manifest.get("capabilities").and_then(Value::as_array).is_some_and(|a| a.iter().any(|x| x == c));
            if !has {
                return Err(err(NOT_ALLOWED, "capability not granted"));
            }
        }
        Ok(Frame { owner, install_id: st(o, "install_id", 64)?.to_owned(), rec })
    }

    fn drop_part(&self, ticket: &str) {
        if let Some(p) = lock(&self.parts).remove(ticket) {
            let _ = std::fs::remove_file(p.temp);
        }
    }

    /// A frame is gone: its handles and unused save places with it.
    fn gone(&self, owner: &str) {
        lock(&self.handles).release(owner);
        let prefix = format!("{owner}\n");
        self.many.drop_where(|k| k.starts_with(&prefix));
        lock(&self.tickets).retain(|t| t.1 != owner);
        let parts: Vec<String> = lock(&self.parts).iter().filter(|p| p.1.owner == owner).map(|p| p.0.clone()).collect();
        for t in parts {
            self.drop_part(&t);
        }
    }

    /// The app is closed: what the member did not say may go on, stops.
    fn closed(&self, install_id: Option<&str>) {
        self.transfers.cancel_where(|v| install_id.is_none_or(|i| v.install_id == i) && !v.keep);
    }

    /// The window loaded its page again (every frame is gone), or the app quits (`all`: kept transfers stop too).
    pub fn page_gone(&self, all: bool) {
        lock(&self.handles).clear();
        self.many.drop_where(|_| true);
        lock(&self.tickets).clear();
        let parts: Vec<String> = lock(&self.parts).keys().cloned().collect();
        for t in parts {
            self.drop_part(&t);
        }
        lock(&self.dropped).clear();
        if all {
            for t in self.transfers.list() {
                self.transfers.remove(&t.id);
            }
        } else {
            self.closed(None);
        }
    }

    /// The window saw these files dropped on an app's drop zone. They wait here for `take_drop`; no path goes back.
    pub fn note_drop(&self, paths: Vec<PathBuf>) {
        *lock(&self.dropped) = paths;
    }

    /// `miniapps:files-drop`.
    pub fn take_drop(&self, frame: &Value, release_for: &ReleaseFor) -> Value {
        wrap((|| {
            let f = self.frame(Some(frame), Some("files.pick"), release_for)?;
            let paths = std::mem::take(&mut *lock(&self.dropped));
            let r = lock(&self.handles).add(&f.owner, &paths, &[], None, true)?;
            let skipped = paths.len() - r.files.len();
            Ok(json!({ "files": r.files, "skipped": skipped }))
        })())
    }

    /// `miniapps:files`. `bytes` carries `save-bytes` and `save-part`.
    pub fn files(&self, op: &str, args: &Value, bytes: Option<&[u8]>, release_for: &ReleaseFor, pick: &dyn Pickers) -> Value {
        wrap(self.files_op(op, args, bytes, release_for, pick))
    }

    fn ticket(&self, owner: &str, t: Option<&Value>) -> HostResult<PathBuf> {
        let id = t.and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 64).ok_or_else(|| err(BAD_INPUT, "ticket"))?;
        let mut all = lock(&self.tickets);
        let i = all.iter().position(|x| x.0 == id && x.1 == owner).ok_or_else(|| err(BAD_INPUT, "ticket"))?;
        all.remove(i).map(|t| t.2).ok_or_else(|| err(BAD_INPUT, "ticket"))
    }

    fn from(f: &Frame, a: &Map<String, Value>) -> HostResult<Owner> {
        Ok(Owner { install_id: f.install_id.clone(), app_name: st(a, "app_name", 80)?.to_owned(), release_id: f.rec.release_id.clone(), domains: release_domains(&f.rec.manifest) })
    }

    fn files_op(&self, op: &str, args: &Value, bytes: Option<&[u8]>, release_for: &ReleaseFor, pick: &dyn Pickers) -> HostResult<Value> {
        let empty = Map::new();
        let a = match args {
            Value::Null => &empty,
            v => obj(v)?,
        };
        let frame = |cap: Option<&str>| self.frame(a.get("frame"), cap, release_for);
        let data = || bytes.ok_or_else(|| err(BAD_INPUT, "bytes"));
        match op {
            "pick" => {
                let f = frame(Some("files.pick"))?;
                let accept = strings(a.get("accept"))?;
                let multiple = a.get("multiple") == Some(&Value::Bool(true));
                let max = a.get("max_bytes").and_then(Value::as_f64).filter(|n| *n >= 1.0).map(|n| n as u64);
                let paths = pick.open(multiple, &dialog_extensions(&accept));
                let r = lock(&self.handles).add(&f.owner, &paths, &accept, max, multiple)?;
                if r.too_large {
                    return Err(err(TOO_LARGE, "that file is larger than the app takes"));
                }
                Ok(json!({ "files": r.files }))
            }
            "info" => {
                let f = frame(Some("files.pick"))?;
                let h = st(a, "h", 64)?;
                let r = lock(&self.handles).get(&f.owner, h)?.clone();
                Ok(json!({ "name": r.name, "size": r.size, "mime": r.mime }))
            }
            "read" => {
                let f = frame(Some("files.pick"))?;
                let r = lock(&self.handles).get(&f.owner, st(a, "h", 64)?)?.clone();
                let (buf, eof) = read_piece(&r, a.get("at").unwrap_or(&Value::Null), a.get("len").unwrap_or(&Value::Null))?;
                Ok(json!({ "bytes": B64.encode(buf), "eof": eof }))
            }
            "release" => {
                self.gone(st(a, "owner", 64)?);
                Ok(json!(true))
            }
            "app-closed" => {
                self.closed(Some(st(a, "install_id", 64)?));
                Ok(json!(true))
            }
            "save-pick" => {
                let download = a.get("for").and_then(Value::as_str) == Some("download");
                let f = frame(download.then_some("net.transfer"))?;
                // Checked before the member is asked where to put it.
                if download {
                    Transfers::require_approved(st(a, "url", names::URL_MAX)?, &release_domains(&f.rec.manifest))?;
                }
                let name = names::clean_save_name(st(a, "name", names::PICK_NAME_MAX)?);
                let ext = Path::new(&name).extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_default();
                let Some(dest) = pick.save(&name, &ext).filter(|d| d.is_absolute()) else { return Ok(Value::Null) };
                let ticket = random_hex(16);
                let shown = dest.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                let mut all = lock(&self.tickets);
                all.push_back((ticket.clone(), f.owner, dest));
                if all.len() > TICKETS_KEPT {
                    all.pop_front();
                }
                Ok(json!({ "ticket": ticket, "name": shown }))
            }
            "save-drop" => {
                let id = st(a, "ticket", 64)?;
                lock(&self.tickets).retain(|t| t.0 != id);
                Ok(json!(true))
            }
            "save-bytes" => {
                let f = frame(None)?;
                let data = data()?;
                if data.len() as u64 > names::SAVE_BYTES {
                    return Err(err(TOO_LARGE, "at most 100 MB"));
                }
                let dest = self.ticket(&f.owner, a.get("ticket"))?;
                std::fs::write(&dest, data).map_err(|_| err(BAD_INPUT, "request failed"))?;
                mark::mark_from_internet(&dest);
                Ok(json!(true))
            }
            "save-part" => {
                let f = frame(None)?;
                let data = data()?;
                if data.len() as u64 > names::READ_BYTES {
                    return Err(err(TOO_LARGE, "a piece is at most 4 MB"));
                }
                self.save_part(&f.owner, a, data)
            }
            "download" => {
                let f = frame(Some("net.transfer"))?;
                let owner = Self::from(&f, a)?;
                let url = st(a, "url", names::URL_MAX)?;
                let headers = clean_headers(record(a.get("headers"), "headers")?)?;
                let dest = self.ticket(&f.owner, a.get("ticket"))?;
                Ok(json!({ "transfer": self.transfers.start_download(owner, url, headers, dest)? }))
            }
            "upload" => {
                let f = frame(Some("net.transfer"))?;
                let form = match a.get("form") {
                    None => None,
                    Some(v) => {
                        let form = obj(v)?;
                        let field = st(form, "file_field", 64)?.to_owned();
                        let fields = record(form.get("fields"), "fields")?.into_iter().flatten().map(|(k, v)| (k.clone(), v.as_str().unwrap_or("").to_owned())).collect();
                        Some((field, fields))
                    }
                };
                let file = lock(&self.handles).get(&f.owner, st(a, "h", 64)?)?.clone();
                let url = st(a, "url", names::URL_MAX)?.to_owned();
                let method = match a.get("method").and_then(Value::as_str) {
                    Some("PUT") => "PUT",
                    Some("POST") => "POST",
                    _ => return Err(err(BAD_INPUT, "method")),
                };
                let headers = clean_headers(record(a.get("headers"), "headers")?)?;
                let spec = UploadSpec { file, url, method, headers, form };
                Ok(json!({ "transfer": self.transfers.start_upload(Self::from(&f, a)?, spec)? }))
            }
            // What follows is for the window's own transfers list, and for the app's cancel and resume of ITS transfers.
            "resume" | "cancel" | "keep" | "remove" => {
                let id = st(a, "id", 64)?;
                let view = self.transfers.view(id).ok_or_else(|| err(BAD_INPUT, "no such transfer"))?;
                if a.get("install_id").is_some_and(|i| i.as_str() != Some(view.install_id.as_str())) {
                    return Err(err(BAD_INPUT, "no such transfer"));
                }
                match op {
                    "resume" => self.transfers.resume(id)?,
                    "cancel" => self.transfers.cancel(id),
                    "keep" => self.transfers.set_keep(id, a.get("keep") == Some(&Value::Bool(true))),
                    _ => self.transfers.remove(id),
                }
                Ok(json!(true))
            }
            "list" => Ok(Value::Array(self.transfers.list().iter().map(transfer::View::json).collect())),
            "cancel-all" => {
                for t in self.transfers.list() {
                    self.transfers.remove(&t.id);
                }
                Ok(json!(true))
            }
            _ => Err(err(BAD_INPUT, "op")),
        }
    }

    fn save_part(&self, owner: &str, a: &Map<String, Value>, data: &[u8]) -> HostResult<Value> {
        let id = st(a, "ticket", 64)?;
        let failed = |_| err(BAD_INPUT, "request failed");
        // One lock from the look to the write: a cancel, a finished save or a frame going away cannot take the entry in
        // between, and two first pieces cannot both spend the ticket. (The app aborts on a panic.)
        let mut parts = lock(&self.parts);
        if !parts.contains_key(id) {
            // The first piece spends the ticket.
            let dest = self.ticket(owner, a.get("ticket"))?;
            let temp = dest.parent().map(Path::to_owned).unwrap_or_default().join(save_many::temp_name());
            std::fs::OpenOptions::new().write(true).create_new(true).open(&temp).map_err(failed)?;
            parts.insert(id.to_owned(), Part { owner: owner.to_owned(), dest, temp, written: 0 });
        }
        let p = parts.get_mut(id).ok_or_else(|| err(BAD_INPUT, "ticket"))?;
        if p.owner != owner || a.get("at").and_then(Value::as_u64) != Some(p.written) {
            return Err(err(BAD_INPUT, "pieces come in order"));
        }
        if p.written + data.len() as u64 > SAVE_PARTS_BYTES {
            drop(parts);
            self.drop_part(id);
            return Err(err(TOO_LARGE, "too large"));
        }
        let last = a.get("last") == Some(&Value::Bool(true));
        let wrote = (|| -> std::io::Result<()> {
            std::fs::OpenOptions::new().append(true).open(&p.temp)?.write_all(data)?;
            p.written += data.len() as u64;
            if last {
                mark::mark_from_internet(&p.temp);
                // The member chose this name in the system's window, which asked before replacing.
                std::fs::rename(&p.temp, &p.dest)?;
            }
            Ok(())
        })();
        if wrote.is_err() {
            drop(parts);
            self.drop_part(id);
            return Err(err(BAD_INPUT, "request failed"));
        }
        if last {
            parts.remove(id);
        }
        Ok(json!(true))
    }

    /// `miniapps:files-many` (contract 32.7): plan (names and sizes), folder, pieces, end. No answer carries a path.
    pub fn many_op(&self, op: &str, args: &Value, bytes: Option<&[u8]>, release_for: &ReleaseFor, pick: &dyn Pickers) -> Value {
        wrap((|| {
            let a = obj(args)?;
            let f = self.frame(a.get("frame"), None, release_for)?;
            // Tied to the release and the install too, so a reused owner name is not enough.
            let key = format!("{}\n{}\n{}", f.owner, f.rec.release_id, f.install_id);
            let get = |k: &str| a.get(k).unwrap_or(&Value::Null);
            match op {
                "plan" => self.many.plan(&key, get("files")),
                "folder" => self.many.choose(&key, get("job"), || pick.folder()),
                "piece" => self.many.piece(&key, get("job"), get("file"), get("at"), bytes.ok_or_else(|| err(BAD_INPUT, "bytes"))?),
                "cancel" => self.many.cancel(&key, get("job")),
                "end" => self.many.end(&key, get("job")),
                _ => Err(err(BAD_INPUT, "op")),
            }
        })())
    }
}

#[cfg(test)]
mod tests;
