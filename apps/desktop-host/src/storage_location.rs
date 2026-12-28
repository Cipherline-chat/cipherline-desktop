//! Where this device's local data lives: the pointer, the move journal, the store
//! marker, the boot decision and the rules for a chosen folder. Port of Electron's
//! `electron/storage-location.ts`, `storage-probe.ts`, `storage-network.ts` and the pure
//! half of `storage-location-ipc.ts` (design: docs/plans/desktop-storage-location.md).
//!
//! Next's whole profile folder is what moves (the vault `secure-store.json`, `store.key`,
//! and `WebView2\`, which holds the page's IndexedDB history). The DEFAULT folder
//! (`%APPDATA%\Cipherline-Next`) is the "bootstrap" folder: it never moves, always holds
//! the pointer that says where the data went, and keeps this machine's own files (host
//! log, crash records, the storage shell's throw-away WebView2 profile).
//!
//! The on-disk formats are Electron's (same field names, same marker file), so the
//! Electron → Next hand-over can follow Electron's pointer (`electron_profile_dir`).
//!
//! Path rules take the platform as an argument so the Windows rules are tested on Linux.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// In the bootstrap folder. Absent = the data is in the bootstrap (default) folder.
pub const POINTER_FILE: &str = "storage-location.json";
/// In the bootstrap folder while a move is in flight.
pub const JOURNAL_FILE: &str = "storage-move.json";
/// The storage shell's own throw-away WebView2 profile (never the user's).
pub const SHELL_PROFILE_DIR: &str = "storage-shell";
/// Local HTTP disk cache while the data lives elsewhere.
pub const LOCAL_CACHE_DIR: &str = "storage-cache";
/// Prefix of folders that hold things moved out of the way instead of deleted.
pub const SET_ASIDE_PREFIX: &str = "storage-set-aside-";
/// In a chosen location's store folder; written only after a verified copy.
pub const MARKER_FILE: &str = "cipherline-store.json";
/// A chosen folder X holds Next's store in X\Cipherline-Next, never loose in X. (Electron's is
/// X\Cipherline; a different name lets both apps keep their data in the same chosen folder,
/// and Electron's copy stays the rollback after the hand-over.)
pub const STORE_SUBDIR: &str = "Cipherline-Next";
/// Electron's store folder name inside a chosen folder.
pub const ELECTRON_STORE_SUBDIR: &str = "Cipherline";

/// This machine's own files in the bootstrap folder: they never move with the data (a log
/// or crash record written while the data folder is unreachable must still land somewhere).
const MACHINE_LOCAL: &[&str] = &[
    "host.log",
    "host.log.1",
    "panic-crashes.jsonl",
    "diag-session.json",
    "camera-hw-crash-strike.json",
    "smoke-report.json",
    "smoke-report.json.tmp",
    "webview-tuning.txt",
];

/// Bootstrap-folder entries that belong to this feature or to this machine: never copied,
/// never deleted or set aside by a cleanup.
pub fn is_bootstrap_entry(name: &str) -> bool {
    name == POINTER_FILE
        || name == format!("{POINTER_FILE}.tmp")
        || name == JOURNAL_FILE
        || name == format!("{JOURNAL_FILE}.tmp")
        || name == SHELL_PROFILE_DIR
        || name == LOCAL_CACHE_DIR
        || name.starts_with(SET_ASIDE_PREFIX)
        || MACHINE_LOCAL.contains(&name)
}

/// Chromium rebuilds the caches; the lock files are live locks of a running browser;
/// crash dumps are not history; `backup-staging` is a spool. Electron skips these at the
/// top of its profile; WebView2 keeps the same names under `WebView2\EBWebView\…`.
const SKIP_NAMES: &[&str] = &[
    "Cache", "Code Cache", "GPUCache", "DawnCache", "DawnGraphiteCache", "DawnWebGPUCache",
    "GrShaderCache", "GraphiteDawnCache", "ShaderCache", "Crashpad", "blob_storage",
    "SingletonLock", "SingletonCookie", "SingletonSocket", "lockfile", "DevToolsActivePort",
];

/// True when an entry of a profile folder is left behind by a move. `parts` is its path
/// relative to the profile, split into components.
pub fn is_skipped_entry(parts: &[&str]) -> bool {
    let Some(first) = parts.first() else { return true };
    if parts.len() == 1 {
        return SKIP_NAMES.contains(first) || *first == "backup-staging" || is_bootstrap_entry(first) || *first == MARKER_FILE;
    }
    // The safe copies of the message store (src/store_safety.rs) stay behind: they are hard links, so a move would write
    // every message file twice, and the first start from the new folder makes a new copy. What is known about a loss goes along.
    if *first == "store-safety" {
        return parts.len() >= 3 && parts[2] != "state.json";
    }
    // Inside WebView2's user-data folder: its caches and locks at any depth.
    *first == "WebView2" && parts[1..].iter().any(|p| SKIP_NAMES.contains(p))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoragePointer {
    pub v: u32,
    /// Absolute path of the store folder (X\Cipherline-Next).
    pub path: String,
    /// Random id, equal to the marker's in that folder.
    #[serde(rename = "storeId")]
    pub store_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MovePhase {
    Pending,
    Copying,
    Verified,
    Switched,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MoveJournal {
    pub v: u32,
    pub id: String,
    /// Store folder the data is in now.
    pub from: String,
    /// Store folder the data goes to.
    pub to: String,
    /// True when `to` is the bootstrap (default) folder.
    #[serde(rename = "toDefault")]
    pub to_default: bool,
    /// Marker id the target gets (unused when to_default).
    #[serde(rename = "storeId")]
    pub store_id: String,
    /// The app process that asked for the move; the copy waits for it to exit.
    pub pid: u32,
    pub phase: MovePhase,
    #[serde(rename = "createdAt")]
    pub created_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoreMarker {
    pub store_id: String,
}

/// A pointer / journal file that is present but unusable.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Corrupt(pub String);

pub fn new_store_id() -> String {
    use rand_core::{OsRng, RngCore};
    let mut b = [0u8; 16];
    OsRng.fill_bytes(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

/// `Ok(None)` = file absent.
fn read_json(file: &Path) -> Result<Option<serde_json::Value>, Corrupt> {
    let raw = match std::fs::read(file) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(Corrupt(format!("{} is unreadable ({e})", file.display()))),
    };
    serde_json::from_slice(&raw).map(Some).map_err(|_| Corrupt(format!("{} is unreadable (json)", file.display())))
}

/// Absolute on Windows or POSIX, whichever this machine is not, too (the files are compared
/// as strings; a pointer written on Windows names a Windows path).
pub fn is_absolute_any(p: &str) -> bool {
    p.starts_with('/') || is_windows_absolute(p)
}

fn is_windows_absolute(p: &str) -> bool {
    let b = p.as_bytes();
    (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')) || p.starts_with("\\\\")
}

pub fn parse_pointer(v: &serde_json::Value) -> Option<StoragePointer> {
    let p: StoragePointer = serde_json::from_value(v.clone()).ok()?;
    (p.v == 1 && is_absolute_any(&p.path) && !p.store_id.is_empty()).then_some(p)
}

pub fn parse_journal(v: &serde_json::Value) -> Option<MoveJournal> {
    // Electron writes pid/createdAt as JSON numbers; a float or negative pid is malformed.
    if !v.get("pid").is_some_and(|p| p.is_u64()) {
        return None;
    }
    let j: MoveJournal = serde_json::from_value(v.clone()).ok()?;
    (j.v == 1).then_some(j)
}

pub fn parse_marker(v: &serde_json::Value) -> Option<StoreMarker> {
    let o = v.as_object()?;
    if o.get("v").and_then(|x| x.as_u64()) != Some(1) {
        return None;
    }
    let id = o.get("storeId")?.as_str()?;
    (!id.is_empty()).then(|| StoreMarker { store_id: id.to_owned() })
}

pub fn read_pointer(bootstrap: &Path) -> Result<Option<StoragePointer>, Corrupt> {
    let file = bootstrap.join(POINTER_FILE);
    match read_json(&file)? {
        None => Ok(None),
        Some(v) => parse_pointer(&v).map(Some).ok_or_else(|| Corrupt(format!("{} is unreadable (shape)", file.display()))),
    }
}

pub fn read_journal(bootstrap: &Path) -> Result<Option<MoveJournal>, Corrupt> {
    let file = bootstrap.join(JOURNAL_FILE);
    match read_json(&file)? {
        None => Ok(None),
        Some(v) => parse_journal(&v).map(Some).ok_or_else(|| Corrupt(format!("{} is unreadable (shape)", file.display()))),
    }
}

pub fn read_marker(store: &Path) -> Option<StoreMarker> {
    read_json(&store.join(MARKER_FILE)).ok().flatten().and_then(|v| parse_marker(&v))
}

/// Write via a fsynced temp file and a rename: a crash leaves the old or the new file, never half.
pub fn write_json_atomic(file: &Path, data: &serde_json::Value) -> std::io::Result<()> {
    let tmp = PathBuf::from(format!("{}.tmp", file.display()));
    {
        use std::io::Write;
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(data.to_string().as_bytes())?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, file)
}

pub fn write_pointer(bootstrap: &Path, path: &str, store_id: &str) -> std::io::Result<()> {
    write_json_atomic(&bootstrap.join(POINTER_FILE), &serde_json::json!({ "v": 1, "path": path, "storeId": store_id }))
}

pub fn clear_pointer(bootstrap: &Path) -> std::io::Result<()> {
    remove_if_present(&bootstrap.join(POINTER_FILE))
}

pub fn write_journal(bootstrap: &Path, j: &MoveJournal) -> std::io::Result<()> {
    write_json_atomic(&bootstrap.join(JOURNAL_FILE), &serde_json::to_value(j).map_err(std::io::Error::other)?)
}

pub fn clear_journal(bootstrap: &Path) -> std::io::Result<()> {
    remove_if_present(&bootstrap.join(JOURNAL_FILE))
}

pub fn write_marker(store: &Path, store_id: &str) -> std::io::Result<()> {
    write_json_atomic(&store.join(MARKER_FILE), &serde_json::json!({ "v": 1, "storeId": store_id }))
}

fn remove_if_present(p: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(p) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

// ── The boot decision ────────────────────────────────────────────────────────

/// Result of checking a store folder against the pointer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoreCheck {
    Ok,
    MissingDir,
    MissingMarker,
    OtherStore,
    Error,
    Timeout,
}

impl StoreCheck {
    pub fn as_str(self) -> &'static str {
        match self {
            StoreCheck::Ok => "ok",
            StoreCheck::MissingDir => "missing-dir",
            StoreCheck::MissingMarker => "missing-marker",
            StoreCheck::OtherStore => "other-store",
            StoreCheck::Error => "error",
            StoreCheck::Timeout => "timeout",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MissingReason {
    Check(StoreCheck),
    PointerCorrupt,
    JournalCorrupt,
}

impl MissingReason {
    pub fn as_str(self) -> &'static str {
        match self {
            MissingReason::Check(c) => c.as_str(),
            MissingReason::PointerCorrupt => "pointer-corrupt",
            MissingReason::JournalCorrupt => "journal-corrupt",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BootDecision {
    Default,
    Relocated { dir: String, store_id: String },
    Missing { dir: Option<String>, store_id: Option<String>, reason: MissingReason },
    Move { journal: MoveJournal },
}

pub fn decide_boot(
    read_journal: impl FnOnce() -> Result<Option<MoveJournal>, Corrupt>,
    read_pointer: impl FnOnce() -> Result<Option<StoragePointer>, Corrupt>,
    check_store: impl FnOnce(&str, &str) -> StoreCheck,
    smoke_test: bool,
) -> BootDecision {
    if smoke_test {
        return BootDecision::Default;
    }
    // A move journal we cannot read: we do not know whether the pointer was already
    // switched. The pointer itself is still the truth (it is the commit point), so fall
    // through to it — but never resume or clean anything up.
    if let Ok(Some(journal)) = read_journal() {
        return BootDecision::Move { journal };
    }
    let pointer = match read_pointer() {
        Ok(p) => p,
        Err(_) => return BootDecision::Missing { dir: None, store_id: None, reason: MissingReason::PointerCorrupt },
    };
    let Some(p) = pointer else { return BootDecision::Default };
    match check_store(&p.path, &p.store_id) {
        StoreCheck::Ok => BootDecision::Relocated { dir: p.path, store_id: p.store_id },
        c => BootDecision::Missing { dir: Some(p.path), store_id: Some(p.store_id), reason: MissingReason::Check(c) },
    }
}

/// Synchronous store check (exists + marker + matching id).
pub fn check_store_sync(dir: &Path, store_id: &str) -> StoreCheck {
    match std::fs::metadata(dir) {
        Ok(m) if m.is_dir() => {}
        Ok(_) => return StoreCheck::MissingDir,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return StoreCheck::MissingDir,
        Err(e) if e.raw_os_error() == Some(20) => return StoreCheck::MissingDir, // ENOTDIR
        Err(_) => return StoreCheck::Error,
    }
    let raw = match std::fs::read(dir.join(MARKER_FILE)) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return StoreCheck::MissingMarker,
        Err(_) => return StoreCheck::Error,
    };
    match serde_json::from_slice::<serde_json::Value>(&raw).ok().as_ref().and_then(parse_marker) {
        None => StoreCheck::MissingMarker,
        Some(m) if m.store_id == store_id => StoreCheck::Ok,
        Some(_) => StoreCheck::OtherStore,
    }
}

/// The same check, bounded: a `stat` on a dead SMB share can block for minutes. The probe
/// runs on its own thread; one that is stuck in the syscall is abandoned (detached), never
/// waited for. Electron does this with a worker thread (storage-probe.ts).
pub fn check_store_bounded(dir: &Path, store_id: &str, timeout: Duration) -> StoreCheck {
    let (tx, rx) = std::sync::mpsc::channel();
    let (d, id) = (dir.to_path_buf(), store_id.to_owned());
    let spawned = std::thread::Builder::new().name("cl-storage-probe".into()).spawn(move || {
        let _ = tx.send(check_store_sync(&d, &id));
    });
    if spawned.is_err() {
        return StoreCheck::Error;
    }
    match rx.recv_timeout(timeout) {
        Ok(c) => c,
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => StoreCheck::Timeout,
        Err(_) => StoreCheck::Error,
    }
}

/// Where Electron's data is: its pointer, if it names a store that answers; else its default
/// folder. The hand-over reads Electron's export from here (Electron writes it into its
/// `userData`, which is the chosen folder when the user moved the data).
pub fn electron_profile_dir(electron_bootstrap: &Path, timeout: Duration) -> PathBuf {
    match read_pointer(electron_bootstrap) {
        Ok(Some(p)) if check_store_bounded(Path::new(&p.path), &p.store_id, timeout) == StoreCheck::Ok => PathBuf::from(p.path),
        _ => electron_bootstrap.to_path_buf(),
    }
}

/// What `follow_electron_location` did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Follow {
    No,
    NotEmpty,
    Failed(String),
    Followed(PathBuf, String),
}

/// The hand-over of a user whose Electron data is in a chosen folder (X\Cipherline): Next
/// keeps its own data in that same chosen folder (X\Cipherline-Next) rather than quietly on
/// the system drive. Only on a fresh Next profile (no key, no pointer), only when Electron
/// really moved its data and left a hand-over export there, and only into an absent or
/// empty folder. Writes the marker, then the pointer (the commit point).
pub fn follow_electron_location(next_boot: &Path, electron_boot: &Path, export_file: &str, timeout: Duration) -> Follow {
    if next_boot.join("store.key").exists() || next_boot.join(POINTER_FILE).exists() {
        return Follow::No;
    }
    let electron = electron_profile_dir(electron_boot, timeout);
    if electron == electron_boot || !electron.join(export_file).exists() {
        return Follow::No;
    }
    let Some(target) = electron.parent().map(|p| p.join(STORE_SUBDIR)) else { return Follow::No };
    if std::fs::read_dir(&target).map(|mut r| r.next().is_some()).unwrap_or(false) {
        return Follow::NotEmpty;
    }
    let id = new_store_id();
    let r = std::fs::create_dir_all(&target)
        .and_then(|_| write_marker(&target, &id))
        .and_then(|_| std::fs::create_dir_all(next_boot))
        .and_then(|_| write_pointer(next_boot, &target.to_string_lossy(), &id));
    match r {
        Ok(()) => Follow::Followed(target, id),
        Err(e) => {
            let _ = clear_pointer(next_boot);
            Follow::Failed(e.to_string())
        }
    }
}

// ── Choosing a target ───────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    Windows,
    Mac,
    Linux,
}

impl Platform {
    pub fn current() -> Self {
        if cfg!(windows) {
            Platform::Windows
        } else if cfg!(target_os = "macos") {
            Platform::Mac
        } else {
            Platform::Linux
        }
    }
    fn sep(self) -> char {
        if self == Platform::Windows { '\\' } else { '/' }
    }
}

/// Join with the platform's separator (string paths, so Windows rules test on Linux).
pub fn join(p: &str, name: &str, platform: Platform) -> String {
    let sep = platform.sep();
    if p.ends_with('/') || p.ends_with('\\') { format!("{p}{name}") } else { format!("{p}{sep}{name}") }
}

/// Normalise for comparisons: `.`/`..` resolved, one separator, no trailing separator,
/// case-folded on Windows/macOS.
pub fn norm_for_compare(p: &str, platform: Platform) -> String {
    let win = platform == Platform::Windows;
    let s = if win { p.replace('/', "\\") } else { p.to_owned() };
    let sep = platform.sep();
    let (prefix, rest) = if win {
        if let Some(r) = s.strip_prefix("\\\\") {
            ("\\\\".to_string(), r.to_string())
        } else if s.len() >= 2 && s.as_bytes()[1] == b':' {
            (format!("{}\\", &s[..2]), s[2..].trim_start_matches('\\').to_string())
        } else {
            (String::new(), s.clone())
        }
    } else if let Some(r) = s.strip_prefix('/') {
        ("/".to_string(), r.to_string())
    } else {
        (String::new(), s.clone())
    };
    let mut parts: Vec<&str> = Vec::new();
    for c in rest.split(sep) {
        match c {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            x => parts.push(x),
        }
    }
    let r = format!("{prefix}{}", parts.join(&sep.to_string()));
    if win || platform == Platform::Mac { r.to_lowercase() } else { r }
}

pub fn is_inside_or_equal(parent: &str, child: &str, platform: Platform) -> bool {
    let a = norm_for_compare(parent, platform);
    let b = norm_for_compare(child, platform);
    if a == b {
        return true;
    }
    let sep = platform.sep();
    b.starts_with(&if a.ends_with(sep) { a.clone() } else { format!("{a}{sep}") })
}

fn platform_absolute(p: &str, platform: Platform) -> bool {
    if platform == Platform::Windows { is_windows_absolute(p) } else { p.starts_with('/') }
}

/// Path rules for a chosen folder `picked` (the store goes to picked\Cipherline-Next).
/// `current` is where the data is now (the bootstrap folder when default).
pub fn target_path_problem(picked: &str, current: &str, bootstrap: &str, platform: Platform) -> Option<&'static str> {
    if !platform_absolute(picked, platform) {
        return Some("not-absolute");
    }
    let target = join(picked, STORE_SUBDIR, platform);
    if norm_for_compare(&target, platform) == norm_for_compare(current, platform) {
        return Some("same-as-current");
    }
    if is_inside_or_equal(current, &target, platform) {
        return Some("inside-current");
    }
    if is_inside_or_equal(&target, current, platform) {
        return Some("contains-current");
    }
    if is_inside_or_equal(bootstrap, &target, platform) {
        return Some("inside-bootstrap");
    }
    None
}

const SPACE_MARGIN: u64 = 64 * 1024 * 1024;

pub fn has_room_for(free: Option<u64>, needed: u64) -> bool {
    match free {
        None => true,
        Some(f) => (f as f64) >= needed as f64 * 1.05 + SPACE_MARGIN as f64,
    }
}

pub struct PreflightInputs<'a> {
    pub path_problem: Option<&'static str>,
    pub target_non_empty: bool,
    pub write_mbps: Option<f64>,
    pub free: Option<u64>,
    pub needed: u64,
    pub kind: &'a str,
    pub key_protection: &'a str,
}

/// Folder → why it can't be used (None = fine). Electron's `decidePreflight`.
pub fn decide_preflight(i: &PreflightInputs) -> Option<&'static str> {
    if let Some(p) = i.path_problem {
        return Some(p);
    }
    if i.target_non_empty {
        return Some("not-empty");
    }
    if i.write_mbps.is_none() {
        return Some("not-writable");
    }
    if !has_room_for(i.free, i.needed) {
        return Some("no-space");
    }
    // An unprotected master key next to the data means the folder alone unlocks
    // everything: never put that on a share other people can read.
    if i.kind == "network" && (i.key_protection == "obfuscated" || i.key_protection == "plaintext") {
        return Some("weak-key-network");
    }
    None
}

// ── Network / removable classification (Electron's storage-network.ts) ─────

/// Below this a location is called slow, whatever its type says.
pub const SLOW_WRITE_MBPS: f64 = 20.0;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocationClass {
    pub kind: &'static str,
    pub fs_type: Option<String>,
}

impl LocationClass {
    fn unknown() -> Self {
        LocationClass { kind: "unknown", fs_type: None }
    }
}

const NETWORK_FS: &[&str] = &[
    "nfs", "nfs4", "cifs", "smb3", "smbfs", "smb", "afpfs", "webdav", "davfs", "ncpfs", "9p", "afs", "ceph", "glusterfs",
    "lustre", "gpfs", "beegfs", "orangefs", "fuse.sshfs", "sshfs", "fuse.rclone", "fuse.gvfsd-fuse", "fuse.glusterfs",
    "fuse.ceph", "fuse.s3fs", "fuse.davfs", "fuse.smbnetfs", "fuse.curlftpfs",
];

pub fn is_network_fs_type(t: &str) -> bool {
    let x = t.to_lowercase();
    NETWORK_FS.contains(&x.as_str()) || x.starts_with("nfs")
}

/// Windows: `\\server\share\...`, `//server/share`, `\\?\UNC\server\share`. Not `\\?\C:\` or `\\.\`.
pub fn is_unc_path(p: &str) -> bool {
    if p.len() >= 8 && p[..8].eq_ignore_ascii_case("\\\\?\\UNC\\") {
        return true;
    }
    if p.starts_with("\\\\?\\") || p.starts_with("\\\\.\\") {
        return false;
    }
    let Some(rest) = p.strip_prefix("\\\\").or_else(|| p.strip_prefix("//")) else { return false };
    let mut it = rest.splitn(2, ['\\', '/']);
    let server = it.next().unwrap_or("");
    let share = it.next().unwrap_or("");
    !server.is_empty() && !share.split(['\\', '/']).next().unwrap_or("").is_empty()
}

/// `GetDriveTypeW` / Win32_LogicalDisk.DriveType: 2 removable, 3 local, 4 network, 5 optical, 6 RAM disk.
pub fn classify_windows_drive_type(code: u32) -> LocationClass {
    match code {
        4 => LocationClass { kind: "network", fs_type: Some("network drive".into()) },
        2 => LocationClass { kind: "removable", fs_type: Some("removable drive".into()) },
        3 | 6 => LocationClass { kind: "local", fs_type: Some("local disk".into()) },
        5 => LocationClass { kind: "removable", fs_type: Some("optical drive".into()) },
        _ => LocationClass::unknown(),
    }
}

fn unescape_mount(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'\\' && i + 3 < b.len() && b[i + 1..i + 4].iter().all(|c| (b'0'..=b'7').contains(c)) {
            let v = (b[i + 1] - b'0') as u32 * 64 + (b[i + 2] - b'0') as u32 * 8 + (b[i + 3] - b'0') as u32;
            out.push(v as u8);
            i += 4;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Linux `/proc/self/mountinfo`: `id parent maj:min root MOUNTPOINT opts [optional...] - FSTYPE source superopts`.
pub fn parse_linux_mountinfo(text: &str) -> Vec<(String, String)> {
    text.lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.trim().split(' ').collect();
            let dash = parts.iter().position(|p| *p == "-")?;
            (parts.len() >= 7 && dash >= 6 && dash + 1 < parts.len()).then(|| (unescape_mount(parts[4]), parts[dash + 1].to_owned()))
        })
        .collect()
}

/// macOS `mount`: `//user@host/share on /Volumes/share (smbfs, nodev, nosuid, mounted by me)`.
pub fn parse_mac_mount(text: &str) -> Vec<(String, String)> {
    text.lines()
        .filter_map(|line| {
            let on = line.find(" on ")?;
            let rest = &line[on + 4..];
            let paren = rest.rfind(" (")?;
            let mp = &rest[..paren];
            let fs = rest[paren + 2..].split([',', ')']).next()?.trim();
            Some((mp.to_owned(), fs.to_owned()))
        })
        .collect()
}

pub fn classify_by_mounts(p: &str, mounts: &[(String, String)]) -> LocationClass {
    let mut best: Option<&(String, String)> = None;
    for m in mounts {
        let mp = &m.0;
        let inside = p == mp || mp == "/" || p.starts_with(&if mp.ends_with('/') { mp.clone() } else { format!("{mp}/") });
        if inside && best.is_none_or(|b| mp.len() > b.0.len()) {
            best = Some(m);
        }
    }
    match best {
        None => LocationClass::unknown(),
        Some((_, fs)) => LocationClass { kind: if is_network_fs_type(fs) { "network" } else { "local" }, fs_type: Some(fs.clone()) },
    }
}

/// Classify the folder at `p` on this machine. A probe that fails says "unknown" — never
/// "local" — so the generic warning still shows.
pub fn classify_location(p: &Path) -> LocationClass {
    let s = p.to_string_lossy().to_string();
    #[cfg(windows)]
    {
        if is_unc_path(&s) {
            return LocationClass { kind: "network", fs_type: Some("network share".into()) };
        }
        let b = s.as_bytes();
        if b.len() < 2 || !b[0].is_ascii_alphabetic() || b[1] != b':' {
            return LocationClass::unknown();
        }
        let root: Vec<u16> = format!("{}:\\", (b[0] as char).to_ascii_uppercase()).encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: a NUL-terminated wide string that outlives the call.
        let code = unsafe { windows::Win32::Storage::FileSystem::GetDriveTypeW(windows::core::PCWSTR(root.as_ptr())) };
        classify_windows_drive_type(code)
    }
    #[cfg(target_os = "linux")]
    {
        let real = std::fs::canonicalize(p).map(|r| r.to_string_lossy().to_string()).unwrap_or(s);
        match std::fs::read_to_string("/proc/self/mountinfo") {
            Ok(t) => classify_by_mounts(&real, &parse_linux_mountinfo(&t)),
            Err(_) => LocationClass::unknown(),
        }
    }
    #[cfg(target_os = "macos")]
    {
        let real = std::fs::canonicalize(p).map(|r| r.to_string_lossy().to_string()).unwrap_or(s);
        match std::process::Command::new("/sbin/mount").output() {
            Ok(o) => classify_by_mounts(&real, &parse_mac_mount(&String::from_utf8_lossy(&o.stdout))),
            Err(_) => LocationClass::unknown(),
        }
    }
}

/// Free bytes at a path, or None when it cannot be told (then the space check passes, as in Electron).
pub fn free_bytes(p: &Path) -> Option<u64> {
    #[cfg(windows)]
    {
        let w: Vec<u16> = p.as_os_str().to_string_lossy().encode_utf16().chain(std::iter::once(0)).collect();
        let mut avail: u64 = 0;
        // SAFETY: NUL-terminated wide string; out-pointer to a live u64.
        let ok = unsafe { windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(windows::core::PCWSTR(w.as_ptr()), Some(&mut avail), None, None) };
        ok.is_ok().then_some(avail)
    }
    #[cfg(not(windows))]
    {
        let _ = p;
        None
    }
}

/// Write 4 MiB + fsync into `dir`, read it back, delete it. Returns MB/s, or None if the
/// probe could not run. Also proves the folder is writable.
pub fn measure_write_speed(dir: &Path) -> Option<f64> {
    use std::io::Write;
    const BYTES: usize = 4 * 1024 * 1024;
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let file = dir.join(format!(".cipherline-probe-{}-{ms}", std::process::id()));
    let t0 = std::time::Instant::now();
    let r = (|| -> std::io::Result<f64> {
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&file)?;
        f.write_all(&vec![0x5a; BYTES])?;
        f.sync_all()?;
        drop(f);
        if std::fs::read(&file)?.len() != BYTES {
            return Err(std::io::Error::other("short read"));
        }
        let secs = t0.elapsed().as_secs_f64().max(0.001);
        Ok(BYTES as f64 / (1024.0 * 1024.0) / secs)
    })();
    let _ = std::fs::remove_file(&file);
    r.ok()
}

// ── Words (Electron's storage-shell-page.ts) ────────────────────────────────

pub fn format_bytes(n: u64) -> String {
    let units = ["B", "KB", "MB", "GB", "TB"];
    let mut i = 0;
    let mut v = n as f64;
    while v >= 1024.0 && i < units.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if i == 0 {
        format!("{n} B")
    } else if v >= 100.0 {
        format!("{v:.0} {}", units[i])
    } else {
        format!("{v:.1} {}", units[i])
    }
}

pub fn missing_reason_text(reason: &str) -> &'static str {
    match reason {
        "missing-dir" => "The folder isn’t there. The drive may be unplugged, or the network share isn’t connected.",
        "timeout" => "The folder didn’t answer in time. The network share or drive may be offline.",
        "missing-marker" => "The folder is there, but it doesn’t hold your Cipherline data. The drive letter may now belong to a different drive.",
        "other-store" => "The folder holds a different Cipherline data folder, not the one this computer was using.",
        "pointer-corrupt" => "Cipherline can’t read the setting that says where your data is.",
        "journal-corrupt" => "Cipherline can’t read the record of an earlier move.",
        "error" => "Cipherline couldn’t read the folder (it may be locked, or you may not have permission).",
        _ => "",
    }
}

pub fn move_error_text(code: &str) -> &'static str {
    match code {
        "app-still-running" => "Cipherline didn’t close in time, so its files couldn’t be copied safely.",
        "source-missing" => "Your current data folder couldn’t be read. Is the drive or share still connected?",
        "target-not-empty" => "The new folder already has files in it. Pick an empty folder.",
        "no-space" => "There isn’t enough free space in the new location.",
        "copy-failed" => "Copying to the new location failed. The drive or share may have disconnected, or it’s read-only.",
        "verify-failed" => "The copy didn’t match the original when it was read back, so it wasn’t used.",
        "switch-failed" => "Cipherline couldn’t save the new location setting.",
        "cancelled" => "The move was canceled.",
        _ => "Something went wrong during the move.",
    }
}

pub fn stage_text(stage: &str, done: u64, total: u64) -> String {
    let half = total / 2;
    match stage {
        "waiting" => "Waiting for Cipherline to close…".into(),
        "preparing" => "Getting ready…".into(),
        "copying" => format!("Copying… {} of {}", format_bytes(done.min(half)), format_bytes(half)),
        "verifying" => format!("Checking the copy… {} of {}", format_bytes(done.saturating_sub(half).min(half)), format_bytes(half)),
        "switching" => "Switching over…".into(),
        _ => "Removing the old copy…".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cl-storage-loc-{name}-{}-{}", std::process::id(), new_store_id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn bootstrap_and_skip_entries() {
        for n in [POINTER_FILE, "storage-location.json.tmp", JOURNAL_FILE, "storage-move.json.tmp", SHELL_PROFILE_DIR, LOCAL_CACHE_DIR, "storage-set-aside-2026", "host.log", "panic-crashes.jsonl"] {
            assert!(is_bootstrap_entry(n), "{n}");
        }
        for n in ["secure-store.json", "store.key", "WebView2", "window-state.json"] {
            assert!(!is_bootstrap_entry(n), "{n}");
            assert!(!is_skipped_entry(&[n]), "{n}");
        }
        assert!(is_skipped_entry(&["backup-staging"]));
        assert!(is_skipped_entry(&[MARKER_FILE]));
        assert!(is_skipped_entry(&["Cache"]));
        assert!(is_skipped_entry(&["WebView2", "EBWebView", "Default", "Cache"]));
        assert!(is_skipped_entry(&["WebView2", "EBWebView", "lockfile"]));
        assert!(is_skipped_entry(&["WebView2", "EBWebView", "Default", "Code Cache", "js", "x"]));
        assert!(!is_skipped_entry(&["WebView2", "EBWebView", "Default", "IndexedDB", "http_127.0.0.1_42937.indexeddb.leveldb", "000003.log"]));
        // a folder that merely holds a cache-named file elsewhere is carried over
        assert!(!is_skipped_entry(&["near-helper", "Cache"]));
    }

    #[test]
    fn files_round_trip_in_electron_shape() {
        let d = tmp("files");
        assert_eq!(read_pointer(&d), Ok(None));
        write_pointer(&d, "D:\\Data\\Cipherline-Next", "abc").unwrap();
        let raw: serde_json::Value = serde_json::from_slice(&std::fs::read(d.join(POINTER_FILE)).unwrap()).unwrap();
        assert_eq!(raw, serde_json::json!({ "v": 1, "path": "D:\\Data\\Cipherline-Next", "storeId": "abc" }));
        assert_eq!(read_pointer(&d).unwrap().unwrap().store_id, "abc");
        assert!(!d.join("storage-location.json.tmp").exists());
        clear_pointer(&d).unwrap();
        clear_pointer(&d).unwrap(); // absent is fine
        assert_eq!(read_pointer(&d), Ok(None));

        std::fs::write(d.join(POINTER_FILE), "{nope").unwrap();
        assert!(read_pointer(&d).is_err());
        std::fs::write(d.join(POINTER_FILE), r#"{"v":1,"path":"relative","storeId":"x"}"#).unwrap();
        assert!(read_pointer(&d).is_err());

        let j = MoveJournal { v: 1, id: "i".into(), from: "/a".into(), to: "/b".into(), to_default: false, store_id: "s".into(), pid: 42, phase: MovePhase::Copying, created_at: 7 };
        write_journal(&d, &j).unwrap();
        let raw: serde_json::Value = serde_json::from_slice(&std::fs::read(d.join(JOURNAL_FILE)).unwrap()).unwrap();
        assert_eq!(raw["toDefault"], false);
        assert_eq!(raw["phase"], "copying");
        assert_eq!(raw["createdAt"], 7);
        assert_eq!(read_journal(&d).unwrap(), Some(j));
        std::fs::write(d.join(JOURNAL_FILE), r#"{"v":1,"id":"i","from":"/a","to":"/b","toDefault":false,"storeId":"s","pid":1.5,"phase":"copying","createdAt":1}"#).unwrap();
        assert!(read_journal(&d).is_err());
        std::fs::write(d.join(JOURNAL_FILE), r#"{"v":1,"id":"i","from":"/a","to":"/b","toDefault":false,"storeId":"s","pid":1,"phase":"bogus","createdAt":1}"#).unwrap();
        assert!(read_journal(&d).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn store_check() {
        let d = tmp("check");
        let store = d.join("Cipherline-Next");
        assert_eq!(check_store_sync(&store, "id"), StoreCheck::MissingDir);
        std::fs::create_dir_all(&store).unwrap();
        assert_eq!(check_store_sync(&store, "id"), StoreCheck::MissingMarker);
        std::fs::write(store.join(MARKER_FILE), "garbage").unwrap();
        assert_eq!(check_store_sync(&store, "id"), StoreCheck::MissingMarker);
        write_marker(&store, "other").unwrap();
        assert_eq!(check_store_sync(&store, "id"), StoreCheck::OtherStore);
        write_marker(&store, "id").unwrap();
        assert_eq!(check_store_sync(&store, "id"), StoreCheck::Ok);
        assert_eq!(check_store_bounded(&store, "id", Duration::from_secs(5)), StoreCheck::Ok);
        std::fs::write(d.join("file"), "x").unwrap();
        assert_eq!(check_store_sync(&d.join("file"), "id"), StoreCheck::MissingDir);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn electron_profile_follows_its_pointer() {
        let boot = tmp("eboot");
        let chosen = tmp("echosen").join("Cipherline");
        assert_eq!(electron_profile_dir(&boot, Duration::from_secs(2)), boot);
        std::fs::create_dir_all(&chosen).unwrap();
        write_marker(&chosen, "sid").unwrap();
        write_pointer(&boot, &chosen.to_string_lossy(), "sid").unwrap();
        assert_eq!(electron_profile_dir(&boot, Duration::from_secs(2)), chosen);
        // unreachable or a different store: the default folder (nothing there to adopt, which is the safe answer)
        write_pointer(&boot, &chosen.to_string_lossy(), "other").unwrap();
        assert_eq!(electron_profile_dir(&boot, Duration::from_secs(2)), boot);
    }

    #[test]
    fn follows_electrons_chosen_folder_on_a_fresh_profile_only() {
        let root = tmp("follow");
        let next = root.join("Roaming").join("Cipherline-Next");
        let eboot = root.join("Roaming").join("Cipherline");
        let estore = root.join("USB").join("Cipherline");
        std::fs::create_dir_all(&eboot).unwrap();
        let t = Duration::from_secs(2);
        // Electron in its default folder: nothing to follow
        assert_eq!(follow_electron_location(&next, &eboot, "next-handover.json", t), Follow::No);
        std::fs::create_dir_all(&estore).unwrap();
        write_marker(&estore, "e").unwrap();
        write_pointer(&eboot, &estore.to_string_lossy(), "e").unwrap();
        // moved, but no hand-over export there
        assert_eq!(follow_electron_location(&next, &eboot, "next-handover.json", t), Follow::No);
        std::fs::write(estore.join("next-handover.json"), "{}").unwrap();
        // a non-empty Cipherline-Next beside it is never used
        let target = root.join("USB").join(STORE_SUBDIR);
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("x"), "y").unwrap();
        assert_eq!(follow_electron_location(&next, &eboot, "next-handover.json", t), Follow::NotEmpty);
        std::fs::remove_file(target.join("x")).unwrap();
        let Follow::Followed(dir, id) = follow_electron_location(&next, &eboot, "next-handover.json", t) else { panic!("should follow") };
        assert_eq!(dir, target);
        assert_eq!(check_store_sync(&dir, &id), StoreCheck::Ok);
        let p = read_pointer(&next).unwrap().unwrap();
        assert_eq!((PathBuf::from(&p.path), p.store_id), (target.clone(), id));
        // and only once: a profile that has a pointer (or a key) is never re-pointed
        assert_eq!(follow_electron_location(&next, &eboot, "next-handover.json", t), Follow::No);
        clear_pointer(&next).unwrap();
        std::fs::write(next.join("store.key"), "k").unwrap();
        assert_eq!(follow_electron_location(&next, &eboot, "next-handover.json", t), Follow::No);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn boot_decision() {
        let p = || Ok(Some(StoragePointer { v: 1, path: "/x/Cipherline-Next".into(), store_id: "s".into() }));
        let j = MoveJournal { v: 1, id: "i".into(), from: "/a".into(), to: "/b".into(), to_default: false, store_id: "s".into(), pid: 1, phase: MovePhase::Pending, created_at: 0 };
        assert_eq!(decide_boot(|| Ok(None), || Ok(None), |_, _| StoreCheck::Ok, false), BootDecision::Default);
        assert_eq!(decide_boot(|| Ok(Some(j.clone())), p, |_, _| StoreCheck::Ok, true), BootDecision::Default);
        assert_eq!(decide_boot(|| Ok(Some(j.clone())), p, |_, _| StoreCheck::Ok, false), BootDecision::Move { journal: j });
        assert_eq!(decide_boot(|| Ok(None), p, |_, _| StoreCheck::Ok, false), BootDecision::Relocated { dir: "/x/Cipherline-Next".into(), store_id: "s".into() });
        // a corrupt journal falls through to the pointer
        assert_eq!(decide_boot(|| Err(Corrupt("j".into())), p, |_, _| StoreCheck::Ok, false), BootDecision::Relocated { dir: "/x/Cipherline-Next".into(), store_id: "s".into() });
        assert_eq!(
            decide_boot(|| Ok(None), p, |_, _| StoreCheck::Timeout, false),
            BootDecision::Missing { dir: Some("/x/Cipherline-Next".into()), store_id: Some("s".into()), reason: MissingReason::Check(StoreCheck::Timeout) }
        );
        // a corrupt pointer is never "default": that would open a fresh store over the real one
        assert_eq!(decide_boot(|| Ok(None), || Err(Corrupt("p".into())), |_, _| StoreCheck::Ok, false), BootDecision::Missing { dir: None, store_id: None, reason: MissingReason::PointerCorrupt });
    }

    #[test]
    fn target_rules_windows() {
        let w = Platform::Windows;
        let boot = "C:\\Users\\a\\AppData\\Roaming\\Cipherline-Next";
        assert_eq!(target_path_problem("relative\\x", boot, boot, w), Some("not-absolute"));
        assert_eq!(target_path_problem("D:\\", boot, boot, w), None);
        assert_eq!(target_path_problem("D:\\Data", boot, boot, w), None);
        assert_eq!(target_path_problem("\\\\nas\\share", boot, boot, w), None);
        assert_eq!(target_path_problem("d:/data/", "D:\\Data\\Cipherline-Next", boot, w), Some("same-as-current"));
        assert_eq!(target_path_problem("D:\\Data\\Cipherline-Next\\sub", "D:\\Data\\Cipherline-Next", boot, w), Some("inside-current"));
        assert_eq!(target_path_problem("C:\\Users", boot, boot, w), None); // C:\Users\Cipherline-Next is beside, not around
        assert_eq!(target_path_problem("C:\\Users\\a\\AppData\\Roaming\\Cipherline-Next\\x", boot, boot, w), Some("inside-current"));
        assert_eq!(target_path_problem("C:\\Users\\a\\AppData\\Roaming\\Cipherline-Next\\x", "D:\\Data\\Cipherline-Next", boot, w), Some("inside-bootstrap"));
        // data in D:\Data\Cipherline-Next\Cipherline-Next? picking D:\Data\Cipherline-Next\.. collapses
        assert_eq!(target_path_problem("D:\\Data\\x\\..", "D:\\Data\\Cipherline-Next", boot, w), Some("same-as-current"));
        assert_eq!(target_path_problem("D:\\", "D:\\Cipherline-Next\\Cipherline-Next", boot, w), Some("contains-current"));
    }

    #[test]
    fn target_rules_posix() {
        let m = Platform::Mac;
        let boot = "/Users/a/Library/Application Support/Cipherline-Next";
        assert_eq!(target_path_problem("/Volumes/USB", boot, boot, m), None);
        assert_eq!(target_path_problem("/volumes/usb", "/Volumes/USB/Cipherline-Next", boot, m), Some("same-as-current"));
        let l = Platform::Linux;
        assert_eq!(target_path_problem("/mnt/a", "/mnt/A/Cipherline-Next", "/home/a/.x", l), None); // case matters on Linux
        assert_eq!(target_path_problem("C:\\x", "/a", "/b", l), Some("not-absolute"));
    }

    #[test]
    fn preflight_decision() {
        let base = PreflightInputs { path_problem: None, target_non_empty: false, write_mbps: Some(50.0), free: Some(10 << 30), needed: 1 << 30, kind: "local", key_protection: "os_keystore" };
        assert_eq!(decide_preflight(&base), None);
        assert_eq!(decide_preflight(&PreflightInputs { path_problem: Some("inside-current"), target_non_empty: true, ..base }), Some("inside-current"));
        assert_eq!(decide_preflight(&PreflightInputs { target_non_empty: true, ..base }), Some("not-empty"));
        assert_eq!(decide_preflight(&PreflightInputs { write_mbps: None, ..base }), Some("not-writable"));
        assert_eq!(decide_preflight(&PreflightInputs { free: Some(1 << 30), ..base }), Some("no-space"));
        assert_eq!(decide_preflight(&PreflightInputs { free: None, ..base }), None);
        assert_eq!(decide_preflight(&PreflightInputs { kind: "network", key_protection: "plaintext", ..base }), Some("weak-key-network"));
        assert_eq!(decide_preflight(&PreflightInputs { kind: "network", ..base }), None);
        assert!(has_room_for(Some(1_000 + (64 << 20) + 50), 1_000));
        assert!(!has_room_for(Some(1_000 + (64 << 20)), 1_000));
    }

    #[test]
    fn classification() {
        assert!(is_unc_path("\\\\nas\\share\\x"));
        assert!(is_unc_path("//nas/share"));
        assert!(is_unc_path("\\\\?\\UNC\\nas\\share"));
        assert!(!is_unc_path("\\\\?\\C:\\x"));
        assert!(!is_unc_path("\\\\.\\pipe\\x"));
        assert!(!is_unc_path("\\\\nas"));
        assert!(!is_unc_path("C:\\x"));
        assert_eq!(classify_windows_drive_type(4).kind, "network");
        assert_eq!(classify_windows_drive_type(2).kind, "removable");
        assert_eq!(classify_windows_drive_type(3).kind, "local");
        assert_eq!(classify_windows_drive_type(0).kind, "unknown");
        let mi = "36 35 98:0 / / rw - ext4 /dev/sda1 rw\n40 36 0:50 / /mnt/my\\040nas rw,relatime shared:1 - cifs //nas/s rw\n";
        let m = parse_linux_mountinfo(mi);
        assert_eq!(m, vec![("/".to_string(), "ext4".to_string()), ("/mnt/my nas".to_string(), "cifs".to_string())]);
        assert_eq!(classify_by_mounts("/mnt/my nas/data", &m).kind, "network");
        assert_eq!(classify_by_mounts("/mnt/my nasty", &m).kind, "local");
        let mac = parse_mac_mount("/dev/disk3s1 on / (apfs, local, journaled)\n//me@nas/share on /Volumes/share (smbfs, nodev, nosuid, mounted by me)\n");
        assert_eq!(classify_by_mounts("/Volumes/share/x", &mac), LocationClass { kind: "network", fs_type: Some("smbfs".into()) });
        assert!(is_network_fs_type("NFS4") && is_network_fs_type("nfsd") && !is_network_fs_type("apfs"));
    }

    #[test]
    fn write_probe_and_words() {
        let d = tmp("probe");
        assert!(measure_write_speed(&d).is_some_and(|v| v > 0.0));
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 0, "probe file removed");
        assert_eq!(measure_write_speed(&d.join("absent")), None);
        let _ = std::fs::remove_dir_all(&d);
        assert_eq!(format_bytes(512), "512 B");
        assert_eq!(format_bytes(1536), "1.5 KB");
        assert_eq!(format_bytes(200 * 1024 * 1024), "200 MB");
        assert_eq!(stage_text("copying", 3 << 20, 8 << 20), "Copying… 3.0 MB of 4.0 MB");
        assert_eq!(stage_text("verifying", 6 << 20, 8 << 20), "Checking the copy… 2.0 MB of 4.0 MB");
        assert!(missing_reason_text("timeout").contains("didn’t answer"));
        assert!(move_error_text("verify-failed").contains("read back"));
        let id = new_store_id();
        assert_eq!(id.len(), 36);
        assert_ne!(id, new_store_id());
    }
}
