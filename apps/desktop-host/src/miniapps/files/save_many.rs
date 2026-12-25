//! Several files an app made itself, into one folder the member chose (contract 32.7), Electron's `files/saveMany.ts`.
//! This side decides everything that matters: the names, the sizes, and the folder, which never leaves it. A file is
//! written under a temporary name and only gets its own name when it is whole, without ever replacing what is there.
use super::handles::random_hex;
use super::names::{fold_save_name, numbered_save_name, plan_save_names, PICK_NAME_MAX, READ_BYTES, SAVE_BYTES, SAVE_MANY_BYTES, SAVE_MANY_MAX};
use crate::miniapps::errors::{err, HostResult, BAD_HANDLE, BAD_INPUT, RATE_LIMITED, TOO_LARGE};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

const TRIES: usize = 1000;

fn is_temp_name(p: &Path) -> bool {
    p.file_name()
        .and_then(|n| n.to_str())
        .and_then(|n| n.strip_prefix(".cl-save-"))
        .and_then(|n| n.strip_suffix(".clpart"))
        .is_some_and(|h| h.len() == 32 && h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

pub fn temp_name() -> String {
    format!(".cl-save-{}.clpart", random_hex(16))
}

fn reason_of(e: &std::io::Error) -> &'static str {
    match e.kind() {
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded | ErrorKind::FileTooLarge | ErrorKind::WriteZero => "disk_full",
        ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem => "no_permission",
        _ => "write",
    }
}

struct Entry {
    name: String,
    size: u64,
    result: Option<Value>,
}

struct Job {
    key: String,
    files: Vec<Entry>,
    /// None before the member chose it, and again as soon as nothing more is written.
    dir: Option<PathBuf>,
    next: usize,
    written: u64,
    part: Option<(PathBuf, std::fs::File)>,
    choosing: bool,
}

#[derive(Default)]
struct State {
    jobs: HashMap<String, Job>,
    temps: HashSet<PathBuf>,
    journal: Option<PathBuf>,
}

impl State {
    fn note(&self) {
        let Some(j) = &self.journal else { return };
        let list: Vec<&str> = self.temps.iter().filter_map(|p| p.to_str()).collect();
        let _ = std::fs::write(j, serde_json::to_vec(&list).unwrap_or_default()); // the save still works
    }
    fn forget(&mut self, p: &Path) {
        self.temps.remove(p);
        self.note();
    }
    fn clear_part(&mut self, id: &str) {
        let Some((path, file)) = self.jobs.get_mut(id).and_then(|j| j.part.take()) else { return };
        drop(file);
        match std::fs::remove_file(&path) {
            Err(e) if e.kind() != ErrorKind::NotFound => {}
            _ => self.forget(&path),
        }
    }
    /// One file is over, however it went: its temporary name goes, and after the last one the folder is forgotten.
    fn finish(&mut self, id: &str, result: Value) -> Value {
        self.clear_part(id);
        if let Some(j) = self.jobs.get_mut(id) {
            j.files[j.next].result = Some(result.clone());
            j.next += 1;
            j.written = 0;
            if j.next >= j.files.len() {
                j.dir = None;
            }
        }
        result
    }
    /// No more is written: the half file goes and the folder is forgotten. The results stay until `end`.
    fn stop(&mut self, id: &str) -> Vec<Value> {
        self.clear_part(id);
        let Some(j) = self.jobs.get_mut(id) else { return Vec::new() };
        j.dir = None;
        j.next = j.files.len();
        j.files.iter_mut().map(|f| f.result.get_or_insert_with(|| json!({ "state": "canceled" })).clone()).collect()
    }
    /// A job is used by the frame that made it and nobody else.
    fn job(&self, key: &str, id: &Value) -> HostResult<String> {
        id.as_str()
            .filter(|i| self.jobs.get(*i).is_some_and(|j| j.key == key))
            .map(str::to_owned)
            .ok_or_else(|| err(BAD_HANDLE, "there is no such save"))
    }
}

/// Gives the whole file its name. Nothing that is there is replaced, and a link in the way is just a taken name.
fn commit(dir: &Path, planned: &str, others: &HashSet<String>, temp: &Path) -> std::io::Result<String> {
    commit_with(dir, planned, others, temp, |from, to| std::fs::hard_link(from, to))
}

fn commit_with(dir: &Path, planned: &str, others: &HashSet<String>, temp: &Path, link: impl Fn(&Path, &Path) -> std::io::Result<()>) -> std::io::Result<String> {
    for n in 1..=TRIES {
        let name = numbered_save_name(planned, n);
        if n > 1 && others.contains(&fold_save_name(&name)) {
            continue;
        }
        let dest = dir.join(&name);
        if std::fs::symlink_metadata(&dest).is_ok() {
            continue;
        }
        match link(temp, &dest) {
            // fails when the name is taken, unlike a rename
            Ok(()) => return Ok(name),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(_) => {}
        }
        // A disk without hard links (FAT, some shares): take the name with an empty file first, then move onto it.
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&dest) {
            Ok(_) => {}
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
        if let Err(e) = std::fs::rename(temp, &dest) {
            let _ = std::fs::remove_file(&dest);
            return Err(e);
        }
        return Ok(name);
    }
    Err(std::io::Error::other("no free name"))
}

pub struct SaveMany {
    state: Mutex<State>,
}

impl SaveMany {
    /// `journal` = where half-written files are noted, so a crash leaves none behind (swept here).
    pub fn new(journal: Option<PathBuf>) -> Self {
        let mut s = State { journal, ..State::default() };
        if let Some(list) = s.journal.as_ref().and_then(|j| std::fs::read(j).ok()).and_then(|b| serde_json::from_slice::<Vec<Value>>(&b).ok()) {
            // Only names of our own making.
            let paths: Vec<PathBuf> = list.iter().filter_map(Value::as_str).map(PathBuf::from).filter(|p| p.is_absolute() && is_temp_name(p)).collect();
            s.temps.extend(paths.iter().cloned());
            for p in paths {
                match std::fs::remove_file(&p) {
                    Err(e) if e.kind() != ErrorKind::NotFound => continue, // a drive that is away: next start
                    _ => s.forget(&p),
                }
            }
        }
        SaveMany { state: Mutex::new(s) }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Names and sizes only. One job per frame: a new one replaces what was finished.
    pub fn plan(&self, key: &str, files: &Value) -> HostResult<Value> {
        let files = files.as_array().filter(|a| !a.is_empty() && a.len() <= SAVE_MANY_MAX).ok_or_else(|| err(BAD_INPUT, "files"))?;
        let mut total = 0u64;
        let mut wishes = Vec::new();
        for f in files {
            let name = f.get("name").and_then(Value::as_str).filter(|n| !n.is_empty() && n.chars().count() <= PICK_NAME_MAX).ok_or_else(|| err(BAD_INPUT, "name"))?;
            let size = f.get("size").and_then(Value::as_u64).ok_or_else(|| err(BAD_INPUT, "size"))?;
            if size > SAVE_BYTES {
                return Err(err(TOO_LARGE, "at most 100 MB a file"));
            }
            total += size;
            wishes.push((name, size));
        }
        if total > SAVE_MANY_BYTES {
            return Err(err(TOO_LARGE, "at most 500 MB together"));
        }
        let mut s = self.lock();
        if s.jobs.values().any(|j| j.key == key && (j.choosing || (j.dir.is_some() && j.next < j.files.len()))) {
            return Err(err(RATE_LIMITED, "files are still being saved"));
        }
        s.jobs.retain(|_, j| j.key != key);
        let names = plan_save_names(&wishes.iter().map(|w| w.0).collect::<Vec<_>>());
        let id = format!("m-{}", random_hex(16));
        let list = names.iter().zip(&wishes).map(|(n, w)| Entry { name: n.clone(), size: w.1, result: None }).collect();
        s.jobs.insert(id.clone(), Job { key: key.to_owned(), files: list, dir: None, next: 0, written: 0, part: None, choosing: false });
        Ok(json!({ "job": id, "names": names }))
    }

    /// `ask` opens the system's folder window (no lock is held meanwhile). False = closed: the job is gone.
    pub fn choose(&self, key: &str, id: &Value, ask: impl FnOnce() -> Option<PathBuf>) -> HostResult<Value> {
        let id = {
            let mut s = self.lock();
            let id = s.job(key, id)?;
            let j = s.jobs.get_mut(&id).expect("checked");
            if j.dir.is_some() || j.choosing || j.next > 0 {
                return Err(err(BAD_INPUT, "the folder is already chosen"));
            }
            j.choosing = true;
            id
        };
        let real = ask().and_then(|p| std::fs::canonicalize(p).ok()).filter(|p| p.is_dir());
        let mut s = self.lock();
        // The frame may have closed while the window was open.
        let Some(j) = s.jobs.get_mut(&id) else { return Ok(json!(false)) };
        j.choosing = false;
        match real {
            Some(dir) => {
                j.dir = Some(dir);
                Ok(json!(true))
            }
            None => {
                s.jobs.remove(&id);
                Ok(json!(false))
            }
        }
    }

    pub fn piece(&self, key: &str, id: &Value, file: &Value, at: &Value, data: &[u8]) -> HostResult<Value> {
        let mut s = self.lock();
        let id = s.job(key, id)?;
        let j = s.jobs.get(&id).expect("checked");
        let file = file.as_u64().map(|n| n as usize).filter(|n| *n < j.files.len()).ok_or_else(|| err(BAD_INPUT, "file"))?;
        if let Some(done) = &j.files[file].result {
            return Ok(done.clone());
        }
        let Some(dir) = j.dir.clone() else { return Err(err(BAD_INPUT, "no folder was chosen")) };
        if file != j.next || at.as_u64() != Some(j.written) {
            return Err(err(BAD_INPUT, "pieces come in order"));
        }
        if data.len() as u64 > READ_BYTES {
            return Err(err(TOO_LARGE, "a piece is at most 4 MB"));
        }
        let size = j.files[file].size;
        if j.written + data.len() as u64 > size {
            s.finish(&id, json!({ "state": "failed", "reason": "write" }));
            return Err(err(TOO_LARGE, "more bytes than the file was said to have"));
        }
        if data.is_empty() && size > 0 {
            return Ok(json!({ "state": "more" }));
        }
        match write_piece(&mut s, &id, &dir, file, data) {
            Ok(None) => Ok(json!({ "state": "more" })),
            Ok(Some(name)) => Ok(s.finish(&id, json!({ "state": "saved", "name": name }))),
            Err(e) => Ok(s.finish(&id, json!({ "state": "failed", "reason": reason_of(&e) }))),
        }
    }

    pub fn cancel(&self, key: &str, id: &Value) -> HostResult<Value> {
        let mut s = self.lock();
        let id = s.job(key, id)?;
        Ok(Value::Array(s.stop(&id)))
    }

    pub fn end(&self, key: &str, id: &Value) -> HostResult<Value> {
        let mut s = self.lock();
        let id = s.job(key, id)?;
        let out = s.stop(&id);
        s.jobs.remove(&id);
        Ok(Value::Array(out))
    }

    /// The frame or the page is gone, or the app quits: the half files go.
    pub fn drop_where(&self, matches: impl Fn(&str) -> bool) {
        let mut s = self.lock();
        let gone: Vec<String> = s.jobs.iter().filter(|(_, j)| matches(&j.key)).map(|(id, _)| id.clone()).collect();
        for id in gone {
            s.stop(&id);
            s.jobs.remove(&id);
        }
    }
}

/// Writes one piece; `Some(name)` when the file is whole and has its name.
fn write_piece(s: &mut State, id: &str, dir: &Path, file: usize, data: &[u8]) -> std::io::Result<Option<String>> {
    if s.jobs.get(id).is_some_and(|j| j.part.is_none()) {
        let temp = dir.join(temp_name());
        s.temps.insert(temp.clone());
        s.note();
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&temp) {
            Ok(f) => s.jobs.get_mut(id).expect("checked").part = Some((temp, f)),
            Err(e) => {
                s.forget(&temp);
                return Err(e);
            }
        }
    }
    let j = s.jobs.get_mut(id).expect("checked");
    let (path, out) = j.part.as_mut().expect("just opened");
    out.write_all(data)?;
    j.written += data.len() as u64;
    if j.written < j.files[file].size {
        return Ok(None);
    }
    out.sync_all()?;
    let path = path.clone();
    // Closed before it is renamed (Windows).
    let part = j.part.take();
    drop(part);
    super::mark::mark_from_internet(&path);
    let planned = j.files[file].name.clone();
    let others = j.files.iter().enumerate().filter(|(i, _)| *i != file).map(|(_, f)| fold_save_name(&f.name)).collect();
    let name = commit(dir, &planned, &others, &path);
    // The temporary name goes either way (after a hard link it is the second name of the same file).
    match std::fs::remove_file(&path) {
        Err(e) if e.kind() != ErrorKind::NotFound => {}
        _ => s.forget(&path),
    }
    name.map(Some)
}

#[cfg(test)]
mod no_hard_links {
    use super::*;

    #[test]
    fn a_disk_without_them_still_replaces_nothing() {
        let dir = std::env::temp_dir().join(format!("cl-nolink-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.txt"), "mine").unwrap();
        let temp = dir.join(".part");
        std::fs::write(&temp, "new").unwrap();
        let name = commit_with(&dir, "a.txt", &HashSet::new(), &temp, |_, _| Err(std::io::Error::other("no links here"))).unwrap();
        assert_ne!(name, "a.txt");
        assert_eq!((std::fs::read(dir.join("a.txt")).unwrap(), std::fs::read(dir.join(&name)).unwrap()), (b"mine".to_vec(), b"new".to_vec()));
        assert!(!temp.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
