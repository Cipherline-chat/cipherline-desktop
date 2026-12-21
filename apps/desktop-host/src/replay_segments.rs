//! On-disk layout of the channel replay ledger: append-only SEGMENT files next to the vault, so a new message
//! rewrites one small file instead of the whole ledger inside the whole vault. The layout is shared with Electron
//! (`electron/replay-segments.ts`); the spec is `docs/specs/channel-replay-segments.md`. Change both together.
//!
//! * Directory `<profile>/<dir>/`, one file per segment `seg-<s, 10 digits>.json`. `dir` is per host
//!   (`channel-replay-next` here, `channel-replay-electron` there) because the two hosts key their ledgers differently.
//! * Entry number `g` lives in segment `g / SEG_SIZE`; every segment but the newest holds exactly `SEG_SIZE` entries.
//! * A file is one vault-format sealed entry (AES-256-GCM, master key, AAD bound to `<dir>/<ledger id>/<s>`), whose
//!   plaintext is the JSON array `[[key, value], ...]` in arrival order. The ledger id is a random value kept in the
//!   vault (the anchor, `__chan_replay_seg__`): files from an earlier master key / ledger never open, and a missing
//!   anchor tells the loader the whole folder is stale, so it is moved aside instead of blocking the ledger for good.
//! * The oldest whole segments are deleted once the ledger holds `cap` entries without them, so the disk keeps
//!   between `cap` and `cap + SEG_SIZE - 1` entries.

use crate::vault::{atomic_write, Vault};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

pub const SEG_SIZE: usize = 1000;

pub fn seg_file(s: u64) -> String {
    format!("seg-{s:010}.json")
}
pub fn seg_name(dir_name: &str, s: u64) -> String {
    format!("{dir_name}/{s}")
}
fn parse_seg_file(n: &str) -> Option<u64> {
    let d = n.strip_prefix("seg-")?.strip_suffix(".json")?;
    (d.len() == 10 && d.bytes().all(|c| c.is_ascii_digit())).then(|| d.parse().ok()).flatten()
}

/// What a directory held.
pub struct Loaded {
    /// Entries in arrival order, oldest first.
    pub entries: Vec<(String, String)>,
    /// Entry number of `entries[0]` (a multiple of SEG_SIZE).
    pub base_g: u64,
    /// The files were not a clean contiguous run of full segments (gap, short middle file, duplicate key): the next
    /// write must renumber and rewrite everything.
    pub messy: bool,
    /// A file could not be READ (I/O error, may be transient). Nothing may be written over the directory.
    pub failed: bool,
    pub any_file: bool,
    /// Files that were read but do not open under this key / ledger id, or are malformed: the caller sets them aside
    /// ([`quarantine`]) and the ledger is rewritten from the rest.
    pub bad: Vec<String>,
}

/// Renames unreadable segment files out of the way (`<file>.unreadable-<ts>`). False if any rename failed.
pub fn quarantine(dir: &Path, names: &[String], ts: u64) -> bool {
    let mut ok = true;
    for n in names {
        if std::fs::rename(dir.join(n), dir.join(format!("{n}.unreadable-{ts}"))).is_err() {
            ok = false;
        }
    }
    ok
}

/// Moves a whole ledger folder written under an earlier key / ledger id aside (`<dir>.stale-<ts>`).
pub fn move_aside(dir: &Path, ts: u64) -> bool {
    let mut name = dir.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(format!(".stale-{ts}"));
    std::fs::rename(dir, dir.with_file_name(name)).is_ok()
}

/// Does the folder hold any segment file?
pub fn has_segments(dir: &Path) -> bool {
    std::fs::read_dir(dir).map(|rd| rd.filter_map(|e| e.ok()).any(|e| parse_seg_file(&e.file_name().to_string_lossy()).is_some())).unwrap_or(false)
}

/// fsync a folder so renames inside it survive power loss (POSIX; Windows cannot open a folder, so it is a no-op there).
pub fn fsync_dir(dir: &Path) {
    if let Ok(f) = std::fs::File::open(dir) {
        let _ = f.sync_all();
    }
}

pub fn load_dir(v: &Vault, dir: &Path, dir_name: &str) -> Loaded {
    let mut out = Loaded { entries: Vec::new(), base_g: 0, messy: false, failed: false, any_file: false, bad: Vec::new() };
    let rd = match std::fs::read_dir(dir) {
        Ok(r) => r,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return out,
        Err(_) => {
            out.failed = true;
            return out;
        }
    };
    let mut files: Vec<u64> = Vec::new();
    for e in rd.filter_map(|e| e.ok()) {
        let n = e.file_name().to_string_lossy().into_owned();
        if let Some(s) = parse_seg_file(&n) {
            files.push(s);
        } else if n.strip_suffix(".json.tmp").and_then(|b| b.strip_prefix("seg-")).is_some_and(|d| d.len() == 10 && d.bytes().all(|c| c.is_ascii_digit())) {
            // Leftover temp file of an interrupted write: never read, only wastes space.
            let _ = std::fs::remove_file(e.path());
        }
    }
    files.sort_unstable();
    out.any_file = !files.is_empty();
    let mut seen = std::collections::HashSet::new();
    let mut prev: Option<(u64, usize)> = None;
    for s in files.iter() {
        let Ok(bytes) = std::fs::read(dir.join(seg_file(*s))) else {
            // Could not read it (not the same as "does not open"): hold every write, the cause may pass.
            out.failed = true;
            return out;
        };
        let list: Option<Vec<(String, String)>> = v.open_blob(&seg_name(dir_name, *s), &bytes).and_then(|p| serde_json::from_str(&p).ok());
        let Some(list) = list else {
            out.bad.push(seg_file(*s));
            out.messy = true;
            continue;
        };
        if out.entries.is_empty() && prev.is_none() {
            out.base_g = *s * SEG_SIZE as u64;
        }
        if let Some((ps, pc)) = prev {
            if *s != ps + 1 || pc != SEG_SIZE {
                out.messy = true;
            }
        }
        if list.len() > SEG_SIZE {
            out.messy = true;
        }
        prev = Some((*s, list.len()));
        for (k, val) in list {
            if seen.insert(k.clone()) {
                out.entries.push((k, val));
            } else {
                out.messy = true;
            }
        }
    }
    out
}

/// Files to write and remove for one save. Run after the engine lock is released.
pub struct SegJob {
    pub dir: PathBuf,
    pub writes: Vec<(u64, Vec<u8>)>,
    /// Delete every segment file outside `keep.0..=keep.1`.
    pub keep: (u64, u64),
    pub gen: u64,
    pub end_g: u64,
    pub io: Arc<Mutex<u64>>,
    pub confirmed: Arc<AtomicU64>,
    pub failed: Arc<AtomicBool>,
}

impl SegJob {
    /// Writes the segments (each atomically: write, fsync, rename), then removes the ones that fell out of the
    /// window. A job older than one that already landed is skipped, so a late timer thread never renames an older,
    /// shorter newest segment over a newer one.
    pub fn run(self) -> std::io::Result<()> {
        let mut last = self.io.lock().unwrap_or_else(|p| p.into_inner());
        if self.gen <= *last {
            return Ok(());
        }
        let res = (|| {
            for (s, bytes) in &self.writes {
                atomic_write(&self.dir.join(seg_file(*s)), bytes)?;
            }
            if let Ok(rd) = std::fs::read_dir(&self.dir) {
                for e in rd.filter_map(|e| e.ok()) {
                    if let Some(s) = parse_seg_file(&e.file_name().to_string_lossy()) {
                        if s < self.keep.0 || s > self.keep.1 {
                            let _ = std::fs::remove_file(e.path());
                        }
                    }
                }
            }
            Ok(())
        })();
        match res {
            Ok(()) => {
                *last = self.gen;
                self.confirmed.store(self.end_g, Ordering::SeqCst);
                Ok(())
            }
            Err(e) => {
                self.failed.store(true, Ordering::SeqCst);
                Err(e)
            }
        }
    }
}
