//! The storage move engine: copy → verify → marker → switch the pointer → clean up the old
//! copy. Port of Electron's `electron/storage-move.ts`. Runs only inside the storage shell
//! (src/storage_shell.rs), so the app — and WebView2's handles on the profile — are NOT
//! running while the files are copied.
//!
//! Crash safety comes from ordering, not from cleverness:
//!   - the old copy is never modified before the switch;
//!   - the switch is one atomic pointer write (or delete, when moving back to the default folder);
//!   - the old copy is deleted only after the pointer names a verified copy.

use crate::storage_location::{
    clear_journal, clear_pointer, has_room_for, is_bootstrap_entry, is_skipped_entry, read_marker, read_pointer, write_journal,
    write_marker, write_pointer, MoveJournal, MovePhase, StoragePointer, SET_ASIDE_PREFIX, STORE_SUBDIR,
};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const CHUNK: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MoveStage {
    Waiting,
    Preparing,
    Copying,
    Verifying,
    Switching,
    Cleaning,
}

impl MoveStage {
    pub fn as_str(self) -> &'static str {
        match self {
            MoveStage::Waiting => "waiting",
            MoveStage::Preparing => "preparing",
            MoveStage::Copying => "copying",
            MoveStage::Verifying => "verifying",
            MoveStage::Switching => "switching",
            MoveStage::Cleaning => "cleaning",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MoveProgress {
    pub stage: MoveStage,
    /// Bytes done in the copy + verify passes together.
    pub done: u64,
    /// 2 × the bytes to move (copy pass + verify pass); 0 before the scan.
    pub total: u64,
    pub files: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MoveError {
    pub code: &'static str,
    pub detail: String,
}

impl MoveError {
    fn new(code: &'static str, detail: impl Into<String>) -> Self {
        MoveError { code, detail: detail.into() }
    }
    fn cancelled() -> Self {
        MoveError::new("cancelled", "")
    }
}

impl std::fmt::Display for MoveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.detail.is_empty() { write!(f, "{}", self.code) } else { write!(f, "{}: {}", self.code, self.detail) }
    }
}

/// Test hook: called before each file is copied.
pub type BeforeCopyHook<'a> = &'a dyn Fn(&str) -> std::io::Result<()>;

pub struct MoveEnv<'a> {
    pub bootstrap: &'a Path,
    /// Is the app (or its WebView2 browser) still holding the profile?
    pub is_busy: &'a dyn Fn(u32) -> bool,
    pub free_bytes: &'a dyn Fn(&Path) -> Option<u64>,
    /// How long to wait for the old app process to exit.
    pub busy_wait: Duration,
    pub now_ms: &'a dyn Fn() -> u64,
    /// Test hook: called before each file is copied (an Err simulates a failure).
    pub before_copy_file: Option<BeforeCopyHook<'a>>,
    /// Test hook: after the copy pass, before the verify pass.
    pub after_copy: Option<&'a dyn Fn()>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MoveResult {
    /// Old copy we could not fully delete (the user is told; it is never used again).
    pub leftover: Option<String>,
}

struct Entry {
    rel: PathBuf,
    dir: bool,
    size: u64,
}

/// Has the pointer already been switched to the journal's target? (The pointer is the commit point.)
pub fn is_switched(j: &MoveJournal, pointer: Option<&StoragePointer>) -> bool {
    if j.to_default {
        return pointer.is_none();
    }
    pointer.is_some_and(|p| p.path == j.to && p.store_id == j.store_id)
}

fn same_dir(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

fn scan(root: &Path) -> std::io::Result<Vec<Entry>> {
    fn walk(root: &Path, rel: &Path, out: &mut Vec<Entry>) -> std::io::Result<()> {
        for de in std::fs::read_dir(root.join(rel))? {
            let de = de?;
            let r = rel.join(de.file_name());
            let parts: Vec<String> = r.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
            let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
            if is_skipped_entry(&parts) {
                continue;
            }
            let md = std::fs::symlink_metadata(root.join(&r))?;
            // Symlinks (and junctions) and sockets are live singletons: never carried over.
            if md.file_type().is_symlink() {
                continue;
            }
            if md.is_dir() {
                out.push(Entry { rel: r.clone(), dir: true, size: 0 });
                walk(root, &r, out)?;
            } else if md.is_file() {
                out.push(Entry { rel: r, dir: false, size: md.len() });
            }
        }
        Ok(())
    }
    let mut out = Vec::new();
    walk(root, Path::new(""), &mut out)?;
    Ok(out)
}

fn hash_file(file: &Path, on_bytes: &mut dyn FnMut(u64), cancel: &AtomicBool) -> Result<String, MoveError> {
    let mut f = std::fs::File::open(file).map_err(|e| MoveError::new("verify-failed", e.to_string()))?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; CHUNK];
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(MoveError::cancelled());
        }
        let n = f.read(&mut buf).map_err(|e| MoveError::new("verify-failed", e.to_string()))?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        on_bytes(n as u64);
    }
    Ok(hex(&h.finalize()))
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn copy_file_hashed(src: &Path, dst: &Path, on_bytes: &mut dyn FnMut(u64), cancel: &AtomicBool) -> Result<String, MoveError> {
    let fail = |e: std::io::Error| MoveError::new("copy-failed", format!("{}: {e}", src.display()));
    let mut input = std::fs::File::open(src).map_err(fail)?;
    let mut output = std::fs::File::create(dst).map_err(fail)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; CHUNK];
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(MoveError::cancelled());
        }
        let n = input.read(&mut buf).map_err(fail)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        output.write_all(&buf[..n]).map_err(fail)?;
        on_bytes(n as u64);
    }
    output.sync_all().map_err(fail)?;
    Ok(hex(&h.finalize()))
}

pub(crate) fn rm_rf(p: &Path) -> std::io::Result<()> {
    let md = match std::fs::symlink_metadata(p) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    let mut last = Ok(());
    for _ in 0..3 {
        last = if md.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) };
        if last.is_ok() || !p.exists() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    last
}

/// Remove the movable (non-bootstrap) entries of the bootstrap folder. Returns names that could not be removed.
fn clear_bootstrap_profile(bootstrap: &Path) -> Vec<String> {
    let mut failed = Vec::new();
    let Ok(rd) = std::fs::read_dir(bootstrap) else { return failed };
    for de in rd.flatten() {
        let name = de.file_name().to_string_lossy().into_owned();
        if is_bootstrap_entry(&name) {
            continue;
        }
        if rm_rf(&de.path()).is_err() {
            failed.push(name);
        }
    }
    failed
}

/// Move every non-bootstrap entry of the bootstrap folder into a fresh set-aside folder. Never deletes.
pub fn set_aside_bootstrap_profile(bootstrap: &Path, now_ms: u64) -> std::io::Result<Option<PathBuf>> {
    let names: Vec<std::ffi::OsString> = match std::fs::read_dir(bootstrap) {
        Ok(rd) => rd.flatten().map(|d| d.file_name()).filter(|n| !is_bootstrap_entry(&n.to_string_lossy())).collect(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    if names.is_empty() {
        return Ok(None);
    }
    let aside = bootstrap.join(format!("{SET_ASIDE_PREFIX}{now_ms}"));
    std::fs::create_dir_all(&aside)?;
    for n in names {
        std::fs::rename(bootstrap.join(&n), aside.join(&n))?;
    }
    Ok(Some(aside))
}

/// Delete a chosen-location store folder, but only if it is unmistakably ours: named
/// `Cipherline-Next` and holding a store marker. Anything else is left as a leftover.
fn remove_own_store_dir(dir: &Path) -> bool {
    if dir.file_name().map(|n| n.to_string_lossy() != STORE_SUBDIR).unwrap_or(true) {
        return false;
    }
    if read_marker(dir).is_none() {
        return false;
    }
    rm_rf(dir).is_ok()
}

/// Remove a partial copy in a target (no marker yet, so it is identified by its journal).
fn remove_partial_target(j: &MoveJournal, bootstrap: &Path) {
    if j.to_default {
        clear_bootstrap_profile(bootstrap);
        return;
    }
    let to = Path::new(&j.to);
    if to.file_name().map(|n| n.to_string_lossy() == STORE_SUBDIR).unwrap_or(false) {
        let _ = rm_rf(to);
    }
}

fn cleanup_old(j: &MoveJournal, bootstrap: &Path) -> Option<String> {
    let from = Path::new(&j.from);
    if same_dir(from, bootstrap) {
        let failed = clear_bootstrap_profile(bootstrap);
        return (!failed.is_empty()).then(|| bootstrap.display().to_string());
    }
    if !from.exists() {
        return None; // already gone
    }
    (!remove_own_store_dir(from)).then(|| j.from.clone())
}

/// Run (or resume) the move a journal describes. On success the journal is gone and the
/// pointer names the new location; on an error the caller offers "try again" or `rollback_move`.
pub fn run_move(journal: &MoveJournal, env: &MoveEnv, on_progress: &mut dyn FnMut(MoveProgress), cancel: &AtomicBool) -> Result<MoveResult, MoveError> {
    let boot = env.bootstrap;
    let mut j = journal.clone();
    let mut progress = MoveProgress { stage: MoveStage::Waiting, done: 0, total: 0, files: 0 };

    // Already committed (a crash after the switch): only the cleanup is left.
    if is_switched(&j, read_pointer(boot).ok().flatten().as_ref()) {
        progress.stage = MoveStage::Cleaning;
        on_progress(progress);
        let leftover = cleanup_old(&j, boot);
        let _ = clear_journal(boot);
        return Ok(MoveResult { leftover });
    }

    // 1. The old app (and its WebView2 browser) must be gone: they still have the profile open.
    on_progress(progress);
    let deadline = Instant::now() + env.busy_wait;
    while (env.is_busy)(j.pid) {
        if cancel.load(Ordering::SeqCst) {
            return Err(MoveError::cancelled());
        }
        if Instant::now() > deadline {
            return Err(MoveError::new("app-still-running", ""));
        }
        std::thread::sleep(Duration::from_millis(250));
    }

    // 2. The source must be there. (A relocated source must still hold its marker.)
    progress.stage = MoveStage::Preparing;
    on_progress(progress);
    let from = PathBuf::from(&j.from);
    let to = PathBuf::from(&j.to);
    match std::fs::metadata(&from) {
        Ok(m) if m.is_dir() => {}
        Ok(_) => return Err(MoveError::new("source-missing", "not a directory")),
        Err(e) => return Err(MoveError::new("source-missing", e.to_string())),
    }
    if !same_dir(&from, boot) && read_marker(&from).is_none() {
        return Err(MoveError::new("source-missing", "no marker"));
    }

    // 3. Prepare the target. A first run requires it empty (or sets stale default-folder
    //    leftovers aside); a resumed run removes its own partial copy.
    let resumed = j.phase != MovePhase::Pending;
    if j.to_default {
        if resumed {
            clear_bootstrap_profile(boot);
        } else {
            set_aside_bootstrap_profile(boot, (env.now_ms)()).map_err(|e| MoveError::new("copy-failed", e.to_string()))?;
        }
    } else if resumed {
        remove_partial_target(&j, boot);
    } else if std::fs::read_dir(&to).map(|mut r| r.next().is_some()).unwrap_or(false) {
        return Err(MoveError::new("target-not-empty", j.to.clone()));
    }
    std::fs::create_dir_all(&to).map_err(|e| MoveError::new("copy-failed", e.to_string()))?;

    // 4. Scan and space check.
    let entries = scan(&from).map_err(|e| MoveError::new("source-missing", e.to_string()))?;
    let bytes: u64 = entries.iter().map(|e| e.size).sum();
    if !has_room_for((env.free_bytes)(&to), bytes) {
        return Err(MoveError::new("no-space", format!("{bytes} needed")));
    }
    progress.stage = MoveStage::Copying;
    progress.total = bytes * 2;
    progress.files = entries.iter().filter(|e| !e.dir).count() as u64;
    on_progress(progress);

    j.phase = MovePhase::Copying;
    write_journal(boot, &j).map_err(|e| MoveError::new("copy-failed", e.to_string()))?;

    // 5. Copy (hashing as we go, fsync per file).
    let mut hashes = std::collections::HashMap::new();
    {
        let mut tick = |n: u64| {
            progress.done += n;
            on_progress(progress);
        };
        for e in &entries {
            let dst = to.join(&e.rel);
            if e.dir {
                std::fs::create_dir_all(&dst).map_err(|x| MoveError::new("copy-failed", x.to_string()))?;
                continue;
            }
            if let Some(hook) = env.before_copy_file {
                hook(&e.rel.to_string_lossy()).map_err(|x| MoveError::new("copy-failed", x.to_string()))?;
            }
            if let Some(parent) = dst.parent() {
                std::fs::create_dir_all(parent).map_err(|x| MoveError::new("copy-failed", x.to_string()))?;
            }
            let h = copy_file_hashed(&from.join(&e.rel), &dst, &mut tick, cancel)?;
            hashes.insert(e.rel.clone(), h);
        }
    }
    if let Some(hook) = env.after_copy {
        hook();
    }

    // 6. Verify: re-read every file from the target.
    progress.stage = MoveStage::Verifying;
    on_progress(progress);
    {
        let mut tick = |n: u64| {
            progress.done += n;
            on_progress(progress);
        };
        for e in entries.iter().filter(|e| !e.dir) {
            let h = hash_file(&to.join(&e.rel), &mut tick, cancel)?;
            if Some(&h) != hashes.get(&e.rel) {
                return Err(MoveError::new("verify-failed", e.rel.display().to_string()));
            }
        }
    }
    j.phase = MovePhase::Verified;
    write_journal(boot, &j).map_err(|e| MoveError::new("verify-failed", e.to_string()))?;

    // 7. Marker, then the switch (the commit point).
    progress.stage = MoveStage::Switching;
    on_progress(progress);
    if cancel.load(Ordering::SeqCst) {
        return Err(MoveError::cancelled());
    }
    let switched = if j.to_default {
        clear_pointer(boot)
    } else {
        write_marker(&to, &j.store_id).and_then(|_| write_pointer(boot, &j.to, &j.store_id))
    };
    switched.map_err(|e| MoveError::new("switch-failed", e.to_string()))?;
    j.phase = MovePhase::Switched;
    let _ = write_journal(boot, &j); // the pointer already says switched (is_switched)

    // 8. Delete the old copy. A failure leaves a harmless leftover; it is never used again.
    progress.stage = MoveStage::Cleaning;
    on_progress(progress);
    let leftover = cleanup_old(&j, boot);
    let _ = clear_journal(boot);
    Ok(MoveResult { leftover })
}

/// Abandon a move that has not been switched: remove the partial target and the journal.
/// The old copy was never modified, so the app boots from it as before. Refuses (false)
/// once the pointer has been switched.
pub fn rollback_move(j: &MoveJournal, bootstrap: &Path) -> bool {
    if is_switched(j, read_pointer(bootstrap).ok().flatten().as_ref()) {
        return false;
    }
    remove_partial_target(j, bootstrap);
    let _ = clear_journal(bootstrap);
    true
}

/// Find the store folder a user picked: the folder itself, or its `Cipherline-Next` subfolder, if it holds a marker.
pub fn locate_store_dir(picked: &Path) -> Option<(PathBuf, String)> {
    [picked.to_path_buf(), picked.join(STORE_SUBDIR)].into_iter().find_map(|d| read_marker(&d).map(|m| (d, m.store_id)))
}

/// Bytes and files a move of `dir` would carry (same filter as the move itself).
pub fn measure_store(dir: &Path) -> std::io::Result<(u64, u64)> {
    let entries = scan(dir)?;
    Ok(entries.iter().filter(|e| !e.dir).fold((0, 0), |(b, f), e| (b + e.size, f + 1)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage_location::{new_store_id, read_journal, MARKER_FILE};
    use std::cell::Cell;

    struct T {
        root: PathBuf,
        boot: PathBuf,
    }

    impl T {
        fn new(name: &str) -> T {
            let root = std::env::temp_dir().join(format!("cl-storage-move-{name}-{}-{}", std::process::id(), new_store_id()));
            let boot = root.join("Roaming").join("Cipherline-Next");
            std::fs::create_dir_all(&boot).unwrap();
            // a profile: vault, key, WebView2 with history + caches, machine-local files
            std::fs::write(boot.join("secure-store.json"), b"{\"vault\":1}").unwrap();
            std::fs::write(boot.join("store.key"), [7u8; 40]).unwrap();
            let idb = boot.join("WebView2/EBWebView/Default/IndexedDB/http_127.0.0.1_42937.indexeddb.leveldb");
            std::fs::create_dir_all(&idb).unwrap();
            std::fs::write(idb.join("000003.log"), vec![0xab; 3 * CHUNK + 17]).unwrap();
            std::fs::create_dir_all(boot.join("WebView2/EBWebView/Default/Cache/Cache_Data")).unwrap();
            std::fs::write(boot.join("WebView2/EBWebView/Default/Cache/Cache_Data/f_0001"), b"cache").unwrap();
            std::fs::write(boot.join("WebView2/EBWebView/lockfile"), b"").unwrap();
            std::fs::write(boot.join("host.log"), b"log").unwrap();
            std::fs::create_dir_all(boot.join("backup-staging")).unwrap();
            std::fs::write(boot.join("backup-staging/x"), b"spool").unwrap();
            let safety = boot.join("store-safety/http_127.0.0.1_42937");
            std::fs::create_dir_all(safety.join("g1/good")).unwrap();
            std::fs::write(safety.join("g1/good/CURRENT"), b"x").unwrap();
            std::fs::write(safety.join("state.json"), b"{}").unwrap();
            T { root, boot }
        }
        fn chosen(&self) -> PathBuf {
            self.root.join("USB").join(STORE_SUBDIR)
        }
        fn journal(&self, from: &Path, to: &Path, to_default: bool) -> MoveJournal {
            MoveJournal {
                v: 1,
                id: new_store_id(),
                from: from.display().to_string(),
                to: to.display().to_string(),
                to_default,
                store_id: new_store_id(),
                pid: 999_999,
                phase: MovePhase::Pending,
                created_at: 0,
            }
        }
    }

    impl Drop for T {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn env<'a>(boot: &'a Path, busy: &'a dyn Fn(u32) -> bool) -> MoveEnv<'a> {
        MoveEnv { bootstrap: boot, is_busy: busy, free_bytes: &|_| None, busy_wait: Duration::from_millis(600), now_ms: &|| 1234, before_copy_file: None, after_copy: None }
    }

    fn run(j: &MoveJournal, e: &MoveEnv) -> Result<MoveResult, MoveError> {
        let cancel = AtomicBool::new(false);
        run_move(j, e, &mut |_| {}, &cancel)
    }

    #[test]
    fn moves_out_and_back() {
        let t = T::new("outback");
        let chosen = t.chosen();
        let j = t.journal(&t.boot, &chosen, false);
        write_journal(&t.boot, &j).unwrap();
        let mut stages = Vec::new();
        let idle = |_: u32| false;
        let cancel = AtomicBool::new(false);
        let r = run_move(&j, &env(&t.boot, &idle), &mut |p| stages.push(p), &cancel).unwrap();
        assert_eq!(r.leftover, None);
        let last = *stages.last().unwrap();
        assert_eq!(last.stage, MoveStage::Cleaning);
        assert_eq!(last.done, last.total);
        // the pointer names the copy, the marker matches, the journal is gone
        let p = read_pointer(&t.boot).unwrap().unwrap();
        assert_eq!((p.path.as_str(), p.store_id.as_str()), (chosen.to_str().unwrap(), j.store_id.as_str()));
        assert_eq!(read_marker(&chosen).unwrap().store_id, j.store_id);
        assert_eq!(read_journal(&t.boot).unwrap(), None);
        // history, vault and key moved; caches, locks and spools did not
        assert_eq!(std::fs::read(chosen.join("WebView2/EBWebView/Default/IndexedDB/http_127.0.0.1_42937.indexeddb.leveldb/000003.log")).unwrap().len(), 3 * CHUNK + 17);
        assert!(chosen.join("secure-store.json").exists() && chosen.join("store.key").exists());
        assert!(!chosen.join("WebView2/EBWebView/Default/Cache").exists());
        assert!(!chosen.join("WebView2/EBWebView/lockfile").exists());
        assert!(!chosen.join("backup-staging").exists() && !chosen.join("host.log").exists());
        // of the safe copies (store_safety.rs) only what is known goes along, not the copies
        let safety = chosen.join("store-safety/http_127.0.0.1_42937");
        assert!(safety.join("state.json").exists() && !safety.join("g1").exists());
        // the default folder keeps only the pointer and this machine's own files
        let mut left: Vec<String> = std::fs::read_dir(&t.boot).unwrap().flatten().map(|d| d.file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, vec!["host.log".to_string(), "storage-location.json".to_string()]);

        // and back to the default folder
        let back = t.journal(&chosen, &t.boot, true);
        run(&back, &env(&t.boot, &idle)).unwrap();
        assert_eq!(read_pointer(&t.boot).unwrap(), None);
        assert!(t.boot.join("secure-store.json").exists());
        assert!(t.boot.join("WebView2/EBWebView/Default/IndexedDB").exists());
        assert!(!chosen.exists(), "our own old store folder is deleted");
        assert!(t.boot.join("host.log").exists());
        assert!(!t.boot.join(MARKER_FILE).exists());
    }

    #[test]
    fn waits_for_the_app_then_gives_up() {
        let t = T::new("busy");
        let j = t.journal(&t.boot, &t.chosen(), false);
        let always = |_: u32| true;
        assert_eq!(run(&j, &env(&t.boot, &always)).unwrap_err().code, "app-still-running");
        assert!(!t.chosen().exists());
        let n = Cell::new(0);
        let twice = |_: u32| {
            n.set(n.get() + 1);
            n.get() <= 2
        };
        run(&j, &env(&t.boot, &twice)).unwrap();
    }

    #[test]
    fn refuses_a_non_empty_target_and_a_missing_source() {
        let t = T::new("refuse");
        let chosen = t.chosen();
        std::fs::create_dir_all(&chosen).unwrap();
        std::fs::write(chosen.join("someone-elses.txt"), b"x").unwrap();
        let idle = |_: u32| false;
        let j = t.journal(&t.boot, &chosen, false);
        assert_eq!(run(&j, &env(&t.boot, &idle)).unwrap_err().code, "target-not-empty");
        assert!(chosen.join("someone-elses.txt").exists(), "never touched");
        // (a move back to the default folder only exists while a pointer does)
        write_pointer(&t.boot, "/elsewhere/Cipherline-Next", "s").unwrap();
        let gone = t.journal(&t.root.join("nowhere").join(STORE_SUBDIR), &t.boot, true);
        assert_eq!(run(&gone, &env(&t.boot, &idle)).unwrap_err().code, "source-missing");
        // a relocated source without its marker is not ours
        let other = t.root.join("Other").join(STORE_SUBDIR);
        std::fs::create_dir_all(&other).unwrap();
        assert_eq!(run(&t.journal(&other, &t.boot, true), &env(&t.boot, &idle)).unwrap_err().code, "source-missing");
    }

    #[test]
    fn no_space() {
        let t = T::new("space");
        let idle = |_: u32| false;
        let mut e = env(&t.boot, &idle);
        e.free_bytes = &|_| Some(1024);
        assert_eq!(run(&t.journal(&t.boot, &t.chosen(), false), &e).unwrap_err().code, "no-space");
        assert!(t.boot.join("secure-store.json").exists());
    }

    #[test]
    fn copy_failure_then_resume_and_rollback() {
        let t = T::new("fail");
        let chosen = t.chosen();
        let j = t.journal(&t.boot, &chosen, false);
        write_journal(&t.boot, &j).unwrap();
        let idle = |_: u32| false;
        let mut e = env(&t.boot, &idle);
        let fail = |rel: &str| if rel.ends_with("000003.log") { Err(std::io::Error::other("unplugged")) } else { Ok(()) };
        e.before_copy_file = Some(&fail);
        assert_eq!(run(&j, &e).unwrap_err().code, "copy-failed");
        // nothing switched, the source is intact, the journal says copying
        assert_eq!(read_pointer(&t.boot).unwrap(), None);
        assert!(t.boot.join("WebView2/EBWebView/Default/IndexedDB").exists());
        let cur = read_journal(&t.boot).unwrap().unwrap();
        assert_eq!(cur.phase, MovePhase::Copying);
        // resume ("try again") removes the partial copy and finishes
        run(&cur, &env(&t.boot, &idle)).unwrap();
        assert!(read_pointer(&t.boot).unwrap().is_some());

        // a second failed move back, then "keep the old location"
        let back = t.journal(&chosen, &t.boot, true);
        write_journal(&t.boot, &back).unwrap();
        let mut e = env(&t.boot, &idle);
        e.before_copy_file = Some(&fail);
        assert_eq!(run(&back, &e).unwrap_err().code, "copy-failed");
        let cur = read_journal(&t.boot).unwrap().unwrap();
        assert!(rollback_move(&cur, &t.boot));
        assert_eq!(read_journal(&t.boot).unwrap(), None);
        assert!(read_pointer(&t.boot).unwrap().is_some(), "still pointing at the chosen folder");
        assert!(chosen.join("secure-store.json").exists());
        assert!(!t.boot.join("secure-store.json").exists(), "partial copy in the default folder removed");
        assert!(t.boot.join("host.log").exists());
    }

    #[test]
    fn verify_catches_a_changed_copy() {
        let t = T::new("verify");
        let chosen = t.chosen();
        let idle = |_: u32| false;
        let mut e = env(&t.boot, &idle);
        let c2 = chosen.clone();
        let corrupt = move || std::fs::write(c2.join("secure-store.json"), b"tampered").unwrap();
        e.after_copy = Some(&corrupt);
        let j = t.journal(&t.boot, &chosen, false);
        assert_eq!(run(&j, &e).unwrap_err().code, "verify-failed");
        assert_eq!(read_pointer(&t.boot).unwrap(), None);
        assert!(read_marker(&chosen).is_none(), "no marker on an unverified copy");
    }

    #[test]
    fn cancel_and_crash_after_switch() {
        let t = T::new("cancel");
        let chosen = t.chosen();
        let idle = |_: u32| false;
        let j = t.journal(&t.boot, &chosen, false);
        write_journal(&t.boot, &j).unwrap();
        let cancel = AtomicBool::new(false);
        let r = run_move(&j, &env(&t.boot, &idle), &mut |p| if p.stage == MoveStage::Copying && p.done > 0 { cancel.store(true, Ordering::SeqCst) }, &cancel);
        assert_eq!(r.unwrap_err().code, "cancelled");
        assert!(rollback_move(&read_journal(&t.boot).unwrap().unwrap(), &t.boot));
        assert!(!chosen.exists());

        // a crash right after the pointer was switched: the next run only cleans up, and rollback refuses
        let j = t.journal(&t.boot, &chosen, false);
        run(&j, &env(&t.boot, &idle)).unwrap();
        let back = MoveJournal { phase: MovePhase::Switched, ..t.journal(&chosen, &t.boot, true) };
        std::fs::create_dir_all(t.boot.join("WebView2")).unwrap(); // the verified copy
        clear_pointer(&t.boot).unwrap(); // the commit point
        write_journal(&t.boot, &back).unwrap();
        assert!(!rollback_move(&back, &t.boot));
        assert_eq!(run(&back, &env(&t.boot, &idle)).unwrap().leftover, None);
        assert!(!chosen.exists());
        assert_eq!(read_journal(&t.boot).unwrap(), None);
    }

    #[test]
    fn leftover_is_reported_not_forced() {
        let t = T::new("leftover");
        let idle = |_: u32| false;
        // a source that is not named Cipherline-Next is never deleted
        let odd = t.root.join("Odd");
        std::fs::create_dir_all(&odd).unwrap();
        std::fs::write(odd.join("secure-store.json"), b"v").unwrap();
        crate::storage_location::write_marker(&odd, "x").unwrap();
        for n in ["secure-store.json", "store.key", "WebView2", "backup-staging"] {
            let _ = rm_rf(&t.boot.join(n));
        }
        write_pointer(&t.boot, &odd.display().to_string(), "x").unwrap();
        let j = t.journal(&odd, &t.boot, true);
        assert_eq!(run(&j, &env(&t.boot, &idle)).unwrap().leftover, Some(odd.display().to_string()));
        assert!(odd.exists());
    }

    #[test]
    fn set_aside_locate_measure() {
        let t = T::new("aside");
        let (bytes, files) = measure_store(&t.boot).unwrap();
        assert_eq!(files, 4); // vault, key, history log, what is known about a loss
        assert_eq!(bytes, 11 + 40 + 3 * CHUNK as u64 + 17 + 2);
        let aside = set_aside_bootstrap_profile(&t.boot, 42).unwrap().unwrap();
        assert!(aside.join("secure-store.json").exists() && t.boot.join("host.log").exists());
        assert_eq!(set_aside_bootstrap_profile(&t.boot, 43).unwrap(), None);
        let chosen = t.chosen();
        std::fs::create_dir_all(&chosen).unwrap();
        crate::storage_location::write_marker(&chosen, "abc").unwrap();
        assert_eq!(locate_store_dir(chosen.parent().unwrap()), Some((chosen.clone(), "abc".into())));
        assert_eq!(locate_store_dir(&chosen), Some((chosen.clone(), "abc".into())));
        assert_eq!(locate_store_dir(&t.root), None);
    }
}
