//! A safe copy of the message store, and what to do when the store is lost. Port of Electron's
//! `electron/store-safety.ts`: the same rules, the same files on disk, and the same tests are run against both
//! (`examples/store_safety_rig.rs`). The reasons for every rule are in that file; in short:
//!
//!  1. Before WebView2 opens the page's IndexedDB, [`StoreSafety::prepare`] reads it the way the engine will
//!     (leveldb_files.rs). One wrong byte there makes Chromium delete ALL of a member's history and hand the page an
//!     empty store. What does not read is put right from a copy first; an unfinished last write is cut off.
//!  2. Then it takes a copy (`start`), which only becomes `good` when the page says the store loaded.
//!  3. A store that was there and came back empty is a LOSS. It is written down in state.json, no copy is taken or
//!     replaced until it is settled, and the newest copy that reads is put back, each one tried once. When none is
//!     left the page shows StoreLostScreen instead of the sign-in screen.
//!
//! ON DISK, in <profile>\store-safety\<origin>\: state.json; g<n>\blob\ (the message files, HARD LINKS to the live
//! ones); g<n>\good|recent|start|damaged\ (the small files, real copies, plus copy.json); put\ (a copy on its way back).
//! Folders ending in .part are unfinished and are removed at the next start.
//!
//! Nothing here knows a key or reads a message, and nothing logs a file's contents or name. Everything is best effort
//! except the loss itself: a copy that cannot be made never stops the app from starting.
//!
//! Threads: `st` is held for moments only, never during file work; `work` keeps file work to one job at a time.

use crate::leveldb_files::{heal_store, is_index, is_log, is_table, list_store, number_of, Healed, LogMark, Source};
use crate::storage_move::rm_rf as rm;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

const DAY: i64 = 24 * 60 * 60_000;
pub const REFRESH_MS: i64 = 15 * 60_000;
pub const MARK_MS: u64 = 60_000;
const GOOD_MAX_AGE: i64 = DAY;
const KEEP_DAMAGED: i64 = 14 * DAY;
const PINNED_MAX: u64 = 300 * 1024 * 1024;
const PINNED_MAX_LOW: u64 = 20 * 1024 * 1024;
const LOW_SPACE: u64 = 2 * 1024 * 1024 * 1024;
/// A store with less in it than this, and never seen loading, is a first run that did not finish.
const SUBSTANCE: u64 = 16 * 1024;
/// A kept lost store: <profile>\store-kept-20261228-1000.
const KEPT_PREFIX: &str = "store-kept-";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Ok,
    Restart,
    Lost,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoadStatus {
    Ok,
    Partial,
    Locked,
    Unread,
    AccountUnread,
}

/// What the page reports about its load. Anything that is not exactly this is refused by serde.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct LoadReport {
    pub status: LoadStatus,
    pub records: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NoticeKind {
    /// An earlier copy was put back.
    Restored,
    /// The last part could not be read.
    Cut,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Notice {
    pub kind: NoticeKind,
    /// Everything up to here is in the store that is in place now, if known.
    pub at: Option<i64>,
}

/// A backup written between `copy_at` (None: at any time) and `at` may hold what this store lost, so it must not be
/// replaced without asking.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupHold {
    pub at: i64,
    pub copy_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Info {
    pub lost: bool,
    /// Lost, and putting a copy back failed because the disk is full.
    pub space: bool,
    pub notice: Option<Notice>,
    pub hold: Option<BackupHold>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CopyInfo {
    at: i64,
    blobs: Vec<String>,
    last_seq: u64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    weak: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Loss {
    at: i64,
    why: String,
    /// Copies that were put back and did not hold.
    #[serde(default)]
    tried: Vec<String>,
    /// The one in place now, until the page has loaded it.
    trial: Option<String>,
    #[serde(default)]
    up_to: Option<i64>,
    /// The files in place are still the ones that were found, not a copy or an emptied store.
    #[serde(default)]
    as_found: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Old {
    gen: u64,
    until: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct State {
    v: u32,
    gen: u64,
    /// Records in the store when it last loaded; None until it ever did.
    #[serde(default)]
    seen: Option<u64>,
    /// How far the newest log got: a shorter one next time lost its end.
    #[serde(default)]
    mark: Option<LogMark>,
    #[serde(default)]
    loss: Option<Loss>,
    #[serde(default)]
    notice: Option<Notice>,
    #[serde(default)]
    hold: Option<BackupHold>,
    /// The generation of a settled loss, kept for a while as evidence.
    #[serde(default)]
    old: Option<Old>,
    /// The member chose to go on without the lost store; done at the next start.
    #[serde(default)]
    accept: bool,
}

impl State {
    fn fresh(gen: u64) -> State {
        State { v: 1, gen, seen: None, mark: None, loss: None, notice: None, hold: None, old: None, accept: false }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mode {
    Idle,
    /// Not for us (a layout this code does not know).
    Off,
    /// Nothing was there.
    New,
    /// A store is in place.
    Ready,
    /// Nothing readable is left to put in place.
    Lost,
}

struct Live {
    state: State,
    mode: Mode,
    space: bool,
    /// The store was emptied in this run: the answer stays the same until a restart.
    gone: Option<Verdict>,
    /// Message files the store had before the engine opened it.
    blobs_before: usize,
    /// The store in place is an older or other one than the copies are of.
    other_store: bool,
    /// `start` is what this run opened (and not a leftover of an earlier one).
    took_start: bool,
    /// The page has the store loaded: copies may be taken while it runs.
    loaded_ok: bool,
    last_refresh: i64,
    refreshed_mark: Option<LogMark>,
}

struct Candidate {
    name: String,
    gen: u64,
    healed: Healed,
    info: CopyInfo,
    up_to: Option<i64>,
}

/// File work the page does not have to wait for: hand it to [`StoreSafety::run`].
#[must_use]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Job {
    NewGeneration,
    /// `whole`: everything in the store could be read.
    Promote { whole: bool },
}

pub type Fault = Box<dyn Fn(&str) -> io::Result<()> + Send + Sync>;

pub struct Options {
    pub profile: PathBuf,
    /// The folder the engine keeps IndexedDB in.
    pub idb: PathBuf,
    /// The page's origin, e.g. http://127.0.0.1:42937
    pub origin: String,
    pub now: Box<dyn Fn() -> i64 + Send + Sync>,
    pub log: Box<dyn Fn(&str) + Send + Sync>,
    /// Tests: stop dead at a named point, as a kill or a full disk would.
    pub fault: Fault,
}

pub struct StoreSafety {
    profile: PathBuf,
    folder: String,
    root: PathBuf,
    idb: PathBuf,
    db: PathBuf,
    blob: PathBuf,
    now: Box<dyn Fn() -> i64 + Send + Sync>,
    log: Box<dyn Fn(&str) + Send + Sync>,
    fault: Fault,
    st: Mutex<Live>,
    work: Mutex<()>,
    disk: Mutex<()>,
    prepared: OnceLock<()>,
    links: AtomicBool,
    /// Something urgent waits for `work`: a copy being taken gives up.
    stop: AtomicBool,
}

/// Chromium's folder name for an origin: http://127.0.0.1:42937 → http_127.0.0.1_42937
pub fn origin_folder(origin: &str) -> Option<String> {
    let u = url::Url::parse(origin).ok()?;
    Some(format!("{}_{}_{}", u.scheme(), u.host_str()?.replace(':', "_").replace(['[', ']'], ""), u.port().unwrap_or(0)))
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Out of room, whichever way the system says it (39 = ERROR_HANDLE_DISK_FULL).
fn is_full(e: &io::Error) -> bool {
    matches!(e.kind(), ErrorKind::StorageFull | ErrorKind::QuotaExceeded) || (cfg!(windows) && e.raw_os_error() == Some(39))
}

/// A live file that went away while we looked is not an error: the store dropped it.
fn if_there(r: io::Result<()>) -> io::Result<()> {
    r.or_else(|e| if e.kind() == ErrorKind::NotFound { Ok(()) } else { Err(e) })
}

/// Rename, with a few tries: on Windows a scanner can hold a file for a moment.
fn mv(from: &Path, to: &Path) -> io::Result<()> {
    for i in 1.. {
        match std::fs::rename(from, to) {
            Err(e) if i < 8 && (matches!(e.kind(), ErrorKind::PermissionDenied | ErrorKind::ResourceBusy | ErrorKind::DirectoryNotEmpty) || (cfg!(windows) && matches!(e.raw_os_error(), Some(32 | 33)))) => {
                std::thread::sleep(Duration::from_millis(40 * i));
            }
            r => return r,
        }
    }
    unreachable!()
}

/// `name` is relative, with forward slashes.
fn under(dir: &Path, name: &str) -> PathBuf {
    let mut p = dir.to_path_buf();
    p.extend(name.split('/'));
    p
}

fn sync(file: &Path) -> io::Result<()> {
    std::fs::OpenOptions::new().write(true).open(file)?.sync_all()
}

fn size_of(file: &Path) -> Option<u64> {
    // By opening it: a folder listing on NTFS shows an old size for a file that is being written.
    std::fs::metadata(file).ok().map(|m| m.len())
}

/// Run `f` over `items`, a few at a time.
fn each<T: Sync>(items: &[T], f: impl Fn(&T) -> io::Result<()> + Sync) -> io::Result<()> {
    if items.len() < 4 {
        return items.iter().try_for_each(f);
    }
    let next = AtomicUsize::new(0);
    let failed = Mutex::new(None);
    let work = || {
        while let Some(item) = items.get(next.fetch_add(1, Ordering::Relaxed)) {
            if let Err(e) = f(item) {
                next.store(items.len(), Ordering::Relaxed);
                lock(&failed).get_or_insert(e);
            }
        }
    };
    std::thread::scope(|s| {
        for _ in 1..items.len().min(8) {
            // No thread to be had: this one does the work (`scope.spawn` would panic, and a panic ends the app).
            let _ = std::thread::Builder::new().spawn_scoped(s, work);
        }
        work();
    });
    failed.into_inner().unwrap_or_else(PoisonError::into_inner).map_or(Ok(()), Err)
}

/// Every file under `dir`, as names relative to it with forward slashes.
fn tree(dir: &Path) -> Vec<String> {
    fn walk(dir: &Path, prefix: &str, out: &mut Vec<String>) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for d in rd.flatten() {
            let Ok(name) = d.file_name().into_string() else { continue };
            match d.file_type() {
                Ok(t) if t.is_dir() => walk(&d.path(), &format!("{prefix}{name}/"), out),
                Ok(t) if t.is_file() => out.push(format!("{prefix}{name}")),
                _ => {}
            }
        }
    }
    let mut out = Vec::new();
    walk(dir, "", &mut out);
    out
}

/// Make the folders these files go into.
fn folders_for(root: &Path, names: &[&String]) -> io::Result<()> {
    let dirs: HashSet<&str> = names.iter().map(|n| n.rsplit_once('/').map_or("", |(d, _)| d)).collect();
    dirs.into_iter().try_for_each(|d| std::fs::create_dir_all(under(root, d)))
}

#[cfg(unix)]
fn same_file(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    matches!((std::fs::metadata(a), std::fs::metadata(b)), (Ok(a), Ok(b)) if (a.dev(), a.ino()) == (b.dev(), b.ino()))
}
/// "No" only costs making the link again.
#[cfg(not(unix))]
fn same_file(_: &Path, _: &Path) -> bool {
    false
}

fn read_json<T: serde::de::DeserializeOwned>(file: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(file).ok()?).ok()
}

impl StoreSafety {
    /// None when `origin` is not an address.
    pub fn new(o: Options) -> Option<StoreSafety> {
        let folder = origin_folder(&o.origin)?;
        Some(StoreSafety {
            root: o.profile.join("store-safety").join(&folder),
            db: o.idb.join(format!("{folder}.indexeddb.leveldb")),
            blob: o.idb.join(format!("{folder}.indexeddb.blob")),
            profile: o.profile,
            folder,
            idb: o.idb,
            now: o.now,
            log: o.log,
            fault: o.fault,
            st: Mutex::new(Live {
                state: State::fresh(1),
                mode: Mode::Idle,
                space: false,
                gone: None,
                blobs_before: 0,
                other_store: false,
                took_start: false,
                loaded_ok: false,
                last_refresh: 0,
                refreshed_mark: None,
            }),
            work: Mutex::new(()),
            disk: Mutex::new(()),
            prepared: OnceLock::new(),
            links: AtomicBool::new(true),
            stop: AtomicBool::new(false),
        })
    }

    /// Look at or change what is known. Never do file work in here.
    fn st<R>(&self, f: impl FnOnce(&mut Live) -> R) -> R {
        f(&mut lock(&self.st))
    }
    fn say(&self, line: &str) {
        (self.log)(line);
    }
    fn failed(&self, what: &str, e: &io::Error) {
        self.say(&format!("{what} ({})", e.kind()));
    }
    fn now(&self) -> i64 {
        (self.now)()
    }
    fn gen(&self, n: u64) -> PathBuf {
        self.root.join(format!("g{n}"))
    }
    fn slot(&self, name: &str) -> PathBuf {
        self.gen(self.st(|s| s.state.gen)).join(name)
    }
    fn copy_info(dir: &Path) -> Option<CopyInfo> {
        read_json(&dir.join("copy.json"))
    }

    // ── State ───────────────────────────────────────────────────────────────

    fn load(&self) {
        let state = read_json::<State>(&self.root.join("state.json")).filter(|s| s.v == 1).unwrap_or_else(|| {
            // No state, but copies: use the newest generation there is.
            State::fresh(self.generations().into_iter().max().unwrap_or(1).max(1))
        });
        self.st(|s| s.state = state);
    }

    fn generations(&self) -> Vec<u64> {
        let Ok(rd) = std::fs::read_dir(&self.root) else { return Vec::new() };
        rd.flatten().filter_map(|d| d.file_name().to_str()?.strip_prefix('g')?.parse().ok()).collect()
    }

    /// True when it reached the disk.
    fn save(&self) -> bool {
        let file = self.root.join("state.json");
        let part = self.root.join("state.json.part");
        let _one = lock(&self.disk);
        let r = (|| {
            (self.fault)("state")?;
            std::fs::create_dir_all(&self.root)?;
            let bytes = serde_json::to_vec(&self.st(|s| s.state.clone()))?;
            let mut f = std::fs::File::create(&part)?;
            f.write_all(&bytes)?;
            f.sync_all()?;
            drop(f);
            mv(&part, &file)
        })();
        if let Err(e) = &r {
            self.failed("state not saved", e);
        }
        r.is_ok()
    }

    // ── Making a copy ───────────────────────────────────────────────────────

    /// One file, as its own bytes. On a full disk a link is better than nothing: then the answer is false.
    fn copy_file(&self, from: &Path, to: &Path) -> io::Result<bool> {
        match (self.fault)("copy").and_then(|()| std::fs::copy(from, to)) {
            Ok(_) => Ok(true),
            Err(e) if is_full(&e) => {
                rm(to)?;
                std::fs::hard_link(from, to).map(|()| false)
            }
            Err(e) => Err(e),
        }
    }

    fn link_file(&self, from: &Path, to: &Path) -> io::Result<()> {
        if self.links.load(Ordering::Relaxed) {
            match (self.fault)("link").and_then(|()| std::fs::hard_link(from, to)) {
                Ok(()) => return Ok(()),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => return Ok(()),
                Err(e) if e.kind() == ErrorKind::NotFound || is_full(&e) => return Err(e),
                // One file that cannot be linked now (too many links, held by a scanner) says nothing about the disk.
                Err(e) if e.kind() == ErrorKind::TooManyLinks || (cfg!(windows) && matches!(e.raw_os_error(), Some(32 | 33))) => {}
                Err(_) => self.links.store(false, Ordering::Relaxed),
            }
        }
        let mut part = to.as_os_str().to_owned();
        part.push(".part");
        std::fs::copy(from, &part)?;
        mv(Path::new(&part), to)
    }

    /// Put the live message files that the pool does not have yet into it.
    fn fill_pool(&self, names: &[String], before_opening: bool) -> io::Result<()> {
        let pool = self.slot("blob");
        let mut have: HashSet<String> = tree(&pool).into_iter().collect();
        // After a loss the engine goes on from an earlier state and uses numbers again, so the live file of that name
        // can be a newer one. No copy that needs the old one is in this generation.
        let last = ["good", "recent"].iter().filter_map(|s| Self::copy_info(&self.slot(s))).map(|i| i.at).max();
        if let Some(last) = last {
            let again = Mutex::new(Vec::new());
            let known: Vec<&String> = names.iter().filter(|n| have.contains(*n)).collect();
            each(&known, |n| {
                let (live, ours) = (under(&self.blob, n), under(&pool, n));
                let Ok(at) = std::fs::metadata(&live).and_then(|m| m.modified()) else { return Ok(()) };
                let at = at.duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
                if at > last && !(self.links.load(Ordering::Relaxed) && same_file(&live, &ours)) {
                    rm(&ours)?;
                    lock(&again).push(n.to_string());
                }
                Ok(())
            })?;
            for n in lock(&again).iter() {
                have.remove(n);
            }
        }
        let missing: Vec<&String> = names.iter().filter(|n| !have.contains(*n)).collect();
        folders_for(&pool, &missing)?;
        let one = |n: &&String| {
            if self.stop.load(Ordering::Relaxed) {
                return Err(io::Error::new(ErrorKind::Interrupted, "stopped"));
            }
            if_there(self.link_file(&under(&self.blob, n), &under(&pool, n)))
        };
        // The first one tells whether this disk can link. If it cannot, copying hundreds of megabytes waits until the
        // app is open.
        for (i, n) in missing.iter().enumerate() {
            let links = self.links.load(Ordering::Relaxed);
            if links && i == 1 {
                return each(&missing[1..], one);
            }
            if !links && (before_opening || self.free_space() < LOW_SPACE) {
                return Ok(());
            }
            one(n)?;
        }
        Ok(())
    }

    fn free_space(&self) -> u64 {
        crate::storage_location::free_bytes(&self.root).unwrap_or(u64::MAX)
    }

    /// Copy the store into `slot`. `same` names tables that are equal to one in an earlier copy: those are linked from
    /// there. While the store is in use (`live`), the copy is only kept when nothing was moved around during it and it
    /// reads.
    fn copy_to(&self, slot: &str, same: &HashMap<String, PathBuf>, last_seq: u64, live: bool) -> bool {
        let part = self.slot(&format!("{slot}.part"));
        let made = self.copy_into(&part, slot, same, last_seq, live);
        if let Err(e) = &made {
            self.failed(&format!("copy not made ({slot})"), e);
        }
        if !matches!(made, Ok(true)) {
            let _ = rm(&part);
        }
        made.unwrap_or(false)
    }

    fn copy_into(&self, part: &Path, slot: &str, same: &HashMap<String, PathBuf>, mut last_seq: u64, live: bool) -> io::Result<bool> {
        rm(part)?;
        std::fs::create_dir_all(part)?;
        let mut blobs = tree(&self.blob);
        self.fill_pool(&blobs, !live)?;
        (self.fault)("pool")?;
        let names = list_store(&self.db);
        let mut weak = false;
        for n in &names {
            let linked = same.get(n).is_some_and(|twin| std::fs::hard_link(twin, part.join(n)).is_ok());
            if !linked && !self.copy_file(&self.db.join(n), &part.join(n))? {
                weak = true;
            }
            (self.fault)("file")?;
        }
        if live {
            // A link to a file in use must not be written to below.
            if weak {
                return Ok(false);
            }
            // A move of tables or a new log during the copy: the pieces may not fit.
            let index = names.iter().find(|n| is_index(n));
            let size = |dir: &Path| index.and_then(|n| size_of(&dir.join(n)));
            if list_store(&self.db) != names || size(&self.db) != size(part) {
                return Ok(false);
            }
            let good = self.slot("good");
            let Ok(h) = heal_store(part, &[&good], None) else { return Ok(false) };
            let behind = !self.st(|s| s.other_store) && Self::copy_info(&good).is_some_and(|g| h.last_seq < g.last_seq);
            if h.lost || behind {
                return Ok(false);
            }
            for (n, f) in &h.files {
                if let Source::Bytes(b) = f {
                    std::fs::write(part.join(n), b)?;
                }
            }
            last_seq = h.last_seq;
            let after = tree(&self.blob);
            self.fill_pool(&after, false)?;
            let before: HashSet<String> = blobs.iter().cloned().collect();
            blobs.extend(after.into_iter().filter(|n| !before.contains(n)));
        }
        let info = CopyInfo { at: self.now(), blobs, last_seq, weak };
        std::fs::write(part.join("copy.json"), serde_json::to_vec(&info)?)?;
        (self.fault)("rename")?;
        self.replace(part, &self.slot(slot))?;
        Ok(true)
    }

    /// `from` takes the place of `to`; stopping halfway leaves one of them (see tidy).
    fn replace(&self, from: &Path, to: &Path) -> io::Result<()> {
        let mut old = to.as_os_str().to_owned();
        old.push(".old");
        let old = PathBuf::from(old);
        rm(&old)?;
        if to.exists() {
            mv(to, &old)?;
        }
        mv(from, to)?;
        rm(&old)
    }

    /// Leftovers of a start or a copy that was cut short.
    fn tidy(&self) -> io::Result<()> {
        let names = |dir: &Path| -> Vec<String> {
            std::fs::read_dir(dir).map(|rd| rd.flatten().filter_map(|d| d.file_name().into_string().ok()).collect()).unwrap_or_default()
        };
        for n in names(&self.root).iter().filter(|n| n.ends_with(".part")) {
            rm(&self.root.join(n))?;
        }
        for g in self.generations() {
            let dir = self.gen(g);
            for n in names(&dir) {
                let p = dir.join(&n);
                if n.ends_with(".part") {
                    rm(&p)?;
                } else if let Some(name) = n.strip_suffix(".old") {
                    let whole = dir.join(name);
                    if whole.exists() { rm(&p)? } else { mv(&p, &whole)? }
                }
            }
        }
        Ok(())
    }

    // ── Before the store is opened ──────────────────────────────────────────

    /// Once per run, before the page can open the store. `in_use`: another process still has it open, so nothing may be
    /// touched or trusted.
    pub fn prepare(&self, in_use: bool) {
        self.prepared.get_or_init(|| {
            let _one = lock(&self.work);
            let r = if in_use {
                self.load();
                self.say("the store is in use, not looked at");
                Ok(())
            } else {
                self.prepare_now()
            };
            if let Err(e) = &r {
                self.failed("prepare failed", e);
            }
            self.st(|s| {
                if s.mode == Mode::Idle {
                    s.mode = if s.state.loss.is_some() { Mode::Lost } else { Mode::Ready };
                }
            });
        });
    }

    fn prepare_now(&self) -> io::Result<()> {
        std::fs::create_dir_all(&self.root)?;
        self.load();
        // Another file format for this origin: a newer engine moved the store. These copies are of the old one, so
        // leave everything alone.
        let prefix = format!("{}.", self.folder);
        let known = [self.db.file_name(), self.blob.file_name()];
        let other = std::fs::read_dir(&self.idb).is_ok_and(|rd| {
            rd.flatten().any(|d| d.file_name().to_string_lossy().starts_with(&prefix) && !known.contains(&Some(&d.file_name())))
        });
        if other {
            self.st(|s| s.mode = Mode::Off);
            self.say("unknown store layout, no safe copy");
            return Ok(());
        }
        self.tidy()?;
        self.finish_put()?;
        if self.st(|s| s.state.accept) {
            self.finish_accept()?;
        }
        if let Some(old) = self.st(|s| s.state.old.clone()).filter(|o| o.until < self.now()) {
            rm(&self.gen(old.gen))?;
            self.st(|s| s.state.old = None);
            self.save();
        }

        let names = list_store(&self.db);
        let blobs = tree(&self.blob);
        self.st(|s| s.blobs_before = blobs.len());
        let mark = self.st(|s| s.state.mark.clone());
        let (recent, good) = (self.slot("recent"), self.slot("good"));
        let copies: [&Path; 2] = [&recent, &good];
        if self.st(|s| s.state.loss.as_ref().is_some_and(|l| l.as_found)) {
            // What was missing may be there again: a scanner gave the file back, or there is room now.
            if heal_store(&self.db, &copies, mark.as_ref()).is_ok_and(|h| !h.lost) {
                self.say("the store reads again");
                self.st(|s| s.state.loss = None);
                self.save();
            }
        }
        if let Some(loss) = self.st(|s| s.state.loss.clone()) {
            // Put back last time, and the app stopped before the page could say whether it loaded: look at it again
            // before trying the next one.
            if loss.trial.is_some() && heal_store(&self.db, &[], None).is_ok() {
                self.st(|s| s.mode = Mode::Ready);
                return Ok(());
            }
            self.try_next();
            return Ok(());
        }
        if names.is_empty() && blobs.is_empty() {
            if !copies.iter().any(|c| c.exists()) || self.st(|s| s.state.seen.unwrap_or(0) == 0) {
                self.st(|s| s.mode = Mode::New);
            } else {
                self.lose("gone");
            }
            return Ok(());
        }

        let healed = heal_store(&self.db, &copies, mark.as_ref());
        let why = match healed {
            Ok(h) if !h.lost => {
                if let Err(e) = self.mend(&h, &blobs) {
                    // Opening it as it is would delete it, so do not.
                    self.failed("could not put it right", &e);
                    let at = self.now();
                    self.st(|s| {
                        s.space = is_full(&e);
                        s.state.loss = Some(Loss { at, why: "not-mended".into(), tried: vec![], trial: None, up_to: None, as_found: true });
                        s.mode = Mode::Lost;
                    });
                    self.save();
                    return Ok(());
                }
                // Fewer writes than the copy has: not the store the copy was made of. If it turns out empty, `start` is
                // still from before that happened.
                let other = Self::copy_info(&good).is_some_and(|g| h.last_seq < g.last_seq);
                self.st(|s| s.other_store = other);
                if !other {
                    rm(&self.slot("start"))?;
                    let took = self.copy_to("start", &h.same, h.last_seq, false);
                    self.st(|s| s.took_start = took);
                }
                self.st(|s| s.mode = Mode::Ready);
                return Ok(());
            }
            Ok(_) => "cut",
            Err(why) => {
                let size: u64 = names.iter().filter_map(|n| size_of(&self.db.join(n))).sum();
                if self.st(|s| s.state.seen.unwrap_or(0) == 0) && blobs.is_empty() && size < SUBSTANCE {
                    self.st(|s| s.mode = Mode::New);
                    return Ok(());
                }
                why
            }
        };
        // Keep it exactly as it is before anything touches it.
        self.copy_to("damaged", &HashMap::new(), 0, false);
        self.lose(why);
        Ok(())
    }

    /// The same writes, all of them, put right before the engine sees it.
    fn mend(&self, h: &Healed, blobs: &[String]) -> io::Result<()> {
        if let Some(trims) = &h.trims {
            self.say("cut off an unfinished last write");
            for (n, size) in trims {
                std::fs::OpenOptions::new().write(true).open(self.db.join(n))?.set_len(*size)?;
            }
        } else if h.changed {
            self.say("store files put right before opening");
            self.copy_to("damaged", &h.same, h.last_seq, false);
            self.put(&h.files, blobs, self.st(|s| s.state.gen))?;
        }
        Ok(())
    }

    fn lose(&self, why: &str) {
        self.say(&format!("store lost ({why})"));
        let at = self.now();
        self.st(|s| s.state.loss = Some(Loss { at, why: why.into(), tried: vec![], trial: None, up_to: None, as_found: true }));
        self.save();
        self.try_next();
    }

    /// The copies that could still be put back, the one with the newest writes first.
    fn candidates(&self) -> Vec<Candidate> {
        let (state, mut out) = (self.st(|s| s.state.clone()), Vec::new());
        let tried = state.loss.map(|l| l.tried).unwrap_or_default();
        for gen in std::iter::once(state.gen).chain(state.old.map(|o| o.gen)) {
            let dir = self.gen(gen);
            let (recent, good) = (dir.join("recent"), dir.join("good"));
            let dated: Vec<CopyInfo> = [&recent, &good].into_iter().filter_map(|d| Self::copy_info(d)).collect();
            for slot in ["damaged", "recent", "good"] {
                let (name, from) = (format!("g{gen}/{slot}"), dir.join(slot));
                if tried.contains(&name) {
                    continue;
                }
                let Some(info) = Self::copy_info(&from) else { continue };
                let others: Vec<&Path> = [&recent, &good].into_iter().filter(|d| **d != from).map(PathBuf::as_path).collect();
                let Ok(healed) = heal_store(&from, &others, state.mark.as_ref()) else { continue };
                // Writes are counted, so a state with as many as a copy has everything there was when it was made.
                let up_to = dated.iter().filter(|d| d.last_seq <= healed.last_seq).map(|d| d.at).max();
                out.push(Candidate { name, gen, healed, info, up_to });
            }
            // The generation before is only for when this one has nothing.
            if !out.is_empty() {
                break;
            }
        }
        out.sort_by_key(|c| std::cmp::Reverse(c.healed.last_seq));
        out
    }

    fn try_next(&self) {
        for c in self.candidates() {
            // A state put together from the damaged files may still need a message file only an older copy kept: every
            // file of this generation is offered.
            let blobs = if c.name.ends_with("/damaged") { tree(&self.gen(c.gen).join("blob")) } else { c.info.blobs };
            let done = self.put(&c.healed.files, &blobs, c.gen);
            if let Err(e) = &done {
                self.failed("could not put a copy back", e);
                let _ = rm(&self.root.join("put.part"));
                if is_full(e) {
                    self.st(|s| s.space = true);
                    break;
                }
            }
            self.st(|s| {
                let Some(loss) = &mut s.state.loss else { return };
                loss.tried.push(c.name.clone());
                if done.is_ok() {
                    loss.trial = Some(c.name.clone());
                    loss.up_to = c.up_to;
                    s.blobs_before = 0;
                    s.mode = Mode::Ready;
                }
            });
            if done.is_ok() {
                self.save();
                self.say(&format!("put {} in place", c.name));
                return;
            }
        }
        self.st(|s| {
            if let Some(loss) = &mut s.state.loss {
                loss.trial = None;
            }
            s.mode = Mode::Lost;
        });
        self.save();
    }

    /// Put these files in place of the live store. Finished at the next start if cut short.
    fn put(&self, files: &[(String, Source)], blobs: &[String], gen: u64) -> io::Result<()> {
        let part = self.root.join("put.part");
        rm(&part)?;
        rm(&self.root.join("put"))?;
        std::fs::create_dir_all(part.join("db"))?;
        for (name, from) in files {
            let to = part.join("db").join(name);
            (self.fault)("put")?;
            // Never a link: the engine writes to these, and the copy must not change.
            match from {
                Source::File(p) => std::fs::copy(p, &to).map(|_| ())?,
                Source::Bytes(b) => std::fs::write(&to, b)?,
            }
            sync(&to)?;
        }
        std::fs::write(part.join("blobs.json"), serde_json::to_vec(&Put { gen, blobs: blobs.to_vec() })?)?;
        self.st(|s| {
            if let Some(loss) = &mut s.state.loss {
                loss.as_found = false;
            }
        });
        mv(&part, &self.root.join("put"))?;
        self.finish_put()
    }

    fn finish_put(&self) -> io::Result<()> {
        let put = self.root.join("put");
        let Some(Put { gen, blobs }) = read_json(&put.join("blobs.json")) else { return Ok(()) };
        std::fs::create_dir_all(&self.idb)?;
        if put.join("db").exists() {
            rm(&self.db)?;
            (self.fault)("swap")?;
            mv(&put.join("db"), &self.db)?;
        }
        (self.fault)("swapped")?;
        // Message files: add what this state needs, take away what it does not know. (The engine numbers new ones from
        // this state, and writing over a leftover would write into the copy it is linked to.)
        let want: HashSet<&String> = blobs.iter().collect();
        let have: HashSet<String> = tree(&self.blob).into_iter().collect();
        let pool = self.gen(gen).join("blob");
        let pooled: HashSet<String> = tree(&pool).into_iter().collect();
        let extra: Vec<&String> = have.iter().filter(|n| !want.contains(n)).collect();
        folders_for(&pool, &extra)?;
        each(&extra, |n| if pooled.contains(*n) { rm(&under(&self.blob, n)) } else { mv(&under(&self.blob, n), &under(&pool, n)) })?;
        let add: Vec<&String> = blobs.iter().filter(|n| !have.contains(*n)).collect();
        folders_for(&self.blob, &add)?;
        each(&add, |n| if_there(self.link_file(&under(&pool, n), &under(&self.blob, n))))?;
        rm(&put)
    }

    // ── What the page reports ───────────────────────────────────────────────

    /// Each time the page opened the database. `created`: it did not exist yet.
    pub fn opened(&self, created: bool) -> Verdict {
        self.prepare(false);
        let answer = self.st(|s| match s.mode {
            Mode::Off => Some(Verdict::Ok),
            Mode::Lost => Some(Verdict::Lost),
            _ if s.gone.is_some() => s.gone,
            m if created && m != Mode::New => None,
            _ => {
                s.mode = Mode::Ready;
                Some(Verdict::Ok)
            }
        });
        answer.unwrap_or_else(|| self.emptied())
    }

    /// Once per start: how loading it went, and how many records there are. The page waits for the answer before it
    /// shows anything, so the file work comes after it. Cut short, the next start simply does it again.
    pub fn loaded(&self, r: LoadReport) -> (Verdict, Option<Job>) {
        enum Next {
            Say(Verdict),
            Emptied,
            Settle,
        }
        let (blobs_gone, now) = (tree(&self.blob).is_empty(), self.now());
        let next = self.st(|s| match s.mode {
            Mode::Off | Mode::Idle => Next::Say(Verdict::Ok),
            Mode::Lost => Next::Say(Verdict::Lost),
            _ if s.gone.is_some() => Next::Say(s.gone.unwrap_or(Verdict::Lost)),
            _ => {
                let loss = s.state.loss.is_some();
                match r.status {
                    LoadStatus::Ok | LoadStatus::Partial if r.records == 0 && (loss || s.state.seen.unwrap_or(0) > 0) => Next::Emptied,
                    LoadStatus::Partial if s.blobs_before > 0 && blobs_gone => Next::Emptied,
                    LoadStatus::Ok | LoadStatus::Partial => Next::Settle,
                    // Not read, not emptied either. A copy that was just put back and does not open is no good; anything
                    // else is the read-failed screen's business.
                    LoadStatus::Unread if loss => Next::Emptied,
                    _ => Next::Say(Verdict::Ok),
                }
            }
        });
        match next {
            Next::Say(v) => (v, None),
            Next::Emptied => (self.emptied(), None),
            Next::Settle => {
                let (job, trial) = self.st(|s| {
                    if r.records > 0 {
                        s.state.seen = Some(r.records);
                    }
                    s.loaded_ok = true;
                    s.last_refresh = now;
                    let Some(loss) = s.state.loss.take() else {
                        let other = s.other_store && r.records > 0;
                        return (if other { Job::NewGeneration } else { Job::Promote { whole: r.status == LoadStatus::Ok } }, None);
                    };
                    let trial = loss.trial.unwrap_or_default();
                    let kind = if trial.ends_with("/damaged") { NoticeKind::Cut } else { NoticeKind::Restored };
                    s.state.notice = Some(Notice { kind, at: loss.up_to });
                    s.state.hold = Some(BackupHold { at: now, copy_at: loss.up_to });
                    (Job::NewGeneration, Some(trial))
                });
                if let Some(trial) = trial {
                    self.say(&format!("loss settled ({trial})"));
                }
                (Verdict::Ok, Some(job))
            }
        }
    }

    pub fn run(&self, job: Job) {
        let _one = lock(&self.work);
        match job {
            Job::NewGeneration => self.new_generation(),
            Job::Promote { whole } => {
                if let Err(e) = self.promote(whole) {
                    self.failed("the copy was not kept", &e);
                }
                self.save();
            }
        }
    }

    /// The engine deleted the store, or the copy that was put back did not hold.
    fn emptied(&self) -> Verdict {
        self.st(|s| s.loaded_ok = false);
        self.stop.store(true, Ordering::Relaxed);
        let _one = lock(&self.work);
        self.stop.store(false, Ordering::Relaxed);
        // Two calls at once: the first one settled it.
        if let Some(v) = self.st(|s| s.gone) {
            return v;
        }
        if self.st(|s| s.state.loss.is_none()) {
            let mut tried = Vec::new();
            let start = self.slot("start");
            if start.exists() {
                // What was opened, byte for byte. As it is, it does not hold.
                let _ = self.replace(&start, &self.slot("damaged"));
                if self.st(|s| s.took_start) {
                    tried.push(format!("g{}/damaged", self.st(|s| s.state.gen)));
                }
            }
            let at = self.now();
            self.st(|s| s.state.loss = Some(Loss { at, why: "emptied".into(), tried, trial: None, up_to: None, as_found: false }));
        }
        self.st(|s| {
            if let Some(loss) = &mut s.state.loss {
                loss.trial = None;
                loss.as_found = false;
            }
        });
        self.say("the store came up empty");
        // Without this on disk a restart would come right back here, for ever.
        let again = self.save() && !self.candidates().is_empty();
        self.st(|s| {
            if !again {
                s.mode = Mode::Lost;
            }
            *s.gone.insert(if again { Verdict::Restart } else { Verdict::Lost })
        })
    }

    /// Start a new set of copies. The store now in place went another way than the one the old copies are of, and the
    /// engine reuses file numbers, so the two must not share a folder. The old set stays for two weeks.
    fn new_generation(&self) {
        if let Some(old) = self.st(|s| s.state.old.clone()) {
            let _ = rm(&self.gen(old.gen));
        }
        let until = self.now() + KEEP_DAMAGED;
        self.st(|s| {
            s.state.old = Some(Old { gen: s.state.gen, until });
            s.state.gen += 1;
            s.state.mark = None;
            s.other_store = false;
        });
        self.save();
        self.refresh_now();
    }

    /// The store opened and loaded, so the copy taken just before is a good one.
    fn promote(&self, whole: bool) -> io::Result<()> {
        let start = self.slot("start");
        let Some(info) = Self::copy_info(&start).filter(|i| !i.weak && self.st(|s| s.took_start)) else { return Ok(()) };
        if !self.links.load(Ordering::Relaxed) {
            self.fill_pool(&info.blobs, false)?;
        }
        for n in list_store(&start) {
            let _ = sync(&start.join(n));
        }
        // Some message files could not be read: worth having, but the last copy that was complete is worth more.
        self.replace(&start, &self.slot(if whole { "good" } else { "recent" }))?;
        if whole {
            rm(&self.slot("recent"))?;
        }
        self.prune()
    }

    // ── While the app runs ──────────────────────────────────────────────────

    /// The newest log and its size, without reading it.
    fn newest_log(&self) -> Option<LogMark> {
        let log = list_store(&self.db).into_iter().filter(|n| is_log(n)).max_by_key(|n| number_of(n))?;
        let size = size_of(&self.db.join(&log))?;
        Some(LogMark { log, size })
    }

    fn in_use_and_fine(&self) -> bool {
        self.st(|s| s.loaded_ok && s.state.loss.is_none())
    }

    /// Every [`MARK_MS`].
    pub fn tick(&self) {
        let _one = lock(&self.work);
        if !self.in_use_and_fine() {
            return;
        }
        let (mark, now) = (self.newest_log(), self.now());
        if mark.is_some() && self.st(|s| s.state.mark != mark) {
            self.st(|s| s.state.mark = mark.clone());
            self.save();
        }
        if self.st(|s| s.refreshed_mark != mark && now - s.last_refresh >= REFRESH_MS) {
            self.refresh_now();
        }
    }

    /// On the way out: how far the log got. Quitting does not wait for a copy being taken.
    pub fn note_now(&self) {
        if !self.in_use_and_fine() {
            return;
        }
        self.stop.store(true, Ordering::Relaxed);
        if let Some(mark) = self.newest_log() {
            self.st(|s| s.state.mark = Some(mark));
            self.save();
        }
    }

    /// Take a newer copy while the app runs.
    pub fn refresh(&self) {
        let _one = lock(&self.work);
        self.refresh_now();
    }

    fn refresh_now(&self) {
        if !self.in_use_and_fine() {
            return;
        }
        let mark = self.newest_log();
        if !(0..3).any(|_| self.copy_to("recent", &self.unchanged_tables(), 0, true)) {
            return;
        }
        let now = self.now();
        self.st(|s| {
            s.last_refresh = now;
            s.refreshed_mark = mark;
        });
        let good = self.slot("good");
        let low = self.free_space() < LOW_SPACE;
        let keep = Self::copy_info(&good).is_some_and(|g| now - g.at <= GOOD_MAX_AGE) && self.pinned() <= if low { PINNED_MAX_LOW } else { PINNED_MAX };
        let r = if keep { Ok(()) } else { self.replace(&self.slot("recent"), &good) };
        if low {
            if let Some(old) = self.st(|s| s.state.old.take()) {
                let _ = rm(&self.gen(old.gen));
                self.save();
            }
        }
        if let Err(e) = r.and_then(|()| self.prune()) {
            self.failed("the copy was not kept", &e);
        }
    }

    /// Tables the live store shares with a copy: same name and size (they never change).
    fn unchanged_tables(&self) -> HashMap<String, PathBuf> {
        let mut out = HashMap::new();
        for dir in [self.slot("good"), self.slot("recent")] {
            for n in list_store(&dir).into_iter().filter(|n| is_table(n)) {
                let size = size_of(&dir.join(&n));
                if size.is_some() && size == size_of(&self.db.join(&n)) {
                    out.insert(n.clone(), dir.join(n));
                }
            }
        }
        out
    }

    /// Bytes of message files that only the copies still hold.
    fn pinned(&self) -> u64 {
        let live: HashSet<String> = tree(&self.blob).into_iter().collect();
        let pool = self.slot("blob");
        tree(&pool).iter().filter(|n| !live.contains(*n)).filter_map(|n| size_of(&under(&pool, n))).sum()
    }

    /// Let go of message files no copy names any more.
    fn prune(&self) -> io::Result<()> {
        let infos: Vec<CopyInfo> = ["good", "recent", "start", "damaged"].iter().filter_map(|s| Self::copy_info(&self.slot(s))).collect();
        if infos.is_empty() {
            return Ok(());
        }
        let named: HashSet<&String> = infos.iter().flat_map(|i| &i.blobs).collect();
        let pool = self.slot("blob");
        let unnamed: Vec<String> = tree(&pool).into_iter().filter(|n| !named.contains(n)).collect();
        each(&unnamed, |n| rm(&under(&pool, n)))?;
        let damaged = self.slot("damaged");
        if Self::copy_info(&damaged).is_some_and(|d| d.at + KEEP_DAMAGED < self.now()) {
            rm(&damaged)?;
        }
        Ok(())
    }

    // ── What the member decides ─────────────────────────────────────────────

    pub fn info(&self) -> Info {
        self.st(|s| Info { lost: s.mode == Mode::Lost, space: s.space, notice: s.state.notice.clone(), hold: s.state.hold.clone() })
    }
    pub fn seen_notice(&self) {
        self.st(|s| s.state.notice = None);
        self.save();
    }
    pub fn release_hold(&self) {
        self.st(|s| s.state.hold = None);
        self.save();
    }

    /// "Try again": every copy may be tried once more. The caller restarts the app.
    pub fn retry(&self) -> bool {
        self.st(|s| match &mut s.state.loss {
            Some(loss) if s.mode == Mode::Lost => {
                loss.tried.clear();
                true
            }
            _ => false,
        }) && self.save()
    }

    /// "Continue without": the caller restarts the app, and finish_accept does it.
    pub fn accept(&self) -> bool {
        self.st(|s| {
            s.state.accept |= s.mode == Mode::Lost;
            s.mode == Mode::Lost
        }) && self.save()
    }

    /// Move everything there is of the lost store out of the way, whole.
    fn finish_accept(&self) -> io::Result<()> {
        let at = self.now();
        let stamp: String = crate::crash::iso(at.max(0) as u64).chars().take(16).filter(|c| !matches!(c, '-' | ':')).map(|c| if c == 'T' { '-' } else { c }).collect();
        let kept = (1..)
            .map(|i| self.profile.join(if i == 1 { format!("{KEPT_PREFIX}{stamp}") } else { format!("{KEPT_PREFIX}{stamp}-{i}") }))
            .find(|p| !p.exists())
            .expect("endless");
        std::fs::create_dir(&kept)?;
        let state = self.st(|s| s.state.clone());
        let mut moves = vec![(self.db.clone(), "as-found.leveldb".to_string()), (self.blob.clone(), "as-found.blob".to_string())];
        moves.extend(std::iter::once(state.gen).chain(state.old.map(|o| o.gen)).map(|g| (self.gen(g), format!("g{g}"))));
        for (from, name) in moves.iter().filter(|(from, _)| from.exists()) {
            mv(from, &kept.join(name))?;
        }
        self.st(|s| s.state = State { hold: Some(BackupHold { at, copy_at: None }), ..State::fresh(state.gen + 1) });
        self.save();
        self.say("lost store set aside");
        Ok(())
    }

    /// The member deleted their data on purpose: no copy of it may stay.
    pub fn forget(&self) {
        self.st(|s| s.loaded_ok = false);
        self.stop.store(true, Ordering::Relaxed);
        let _one = lock(&self.work);
        self.stop.store(false, Ordering::Relaxed);
        let mut r = rm(&self.root);
        for d in std::fs::read_dir(&self.profile).into_iter().flatten().flatten() {
            let name = d.file_name().to_string_lossy().into_owned();
            let ours = name.strip_prefix(KEPT_PREFIX).and_then(|s| s.split_once('-')).is_some_and(|(day, time)| {
                day.len() == 8 && time.len() >= 4 && day.bytes().chain(time.bytes().take(4)).all(|b| b.is_ascii_digit())
            });
            if ours {
                r = r.and(rm(&d.path()));
            }
        }
        if let Err(e) = r {
            self.failed("the copies could not all be removed", &e);
        }
        self.st(|s| {
            s.state = State::fresh(1);
            s.blobs_before = 0;
            s.mode = Mode::New;
        });
    }

    /// Where the lost store's files are, for "Show the kept files".
    pub fn folder_path(&self) -> &Path {
        &self.root
    }
}

/// put\blobs.json: which message files go with the store that is being put in place.
#[derive(Serialize, Deserialize)]
struct Put {
    gen: u64,
    blobs: Vec<String>,
}
