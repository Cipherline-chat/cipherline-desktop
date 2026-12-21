//! Renderer file access, confined exactly like `electron/fs-confinement.ts`:
//! the renderer may only touch the app's own sub-folders (`cipherline-gifs`,
//! `backup-staging`), folders the USER picked in a dialog (persisted in the
//! vault as `main_picked_dirs_v1`), files the user picked, and files the user
//! chose in a Save dialog. Everything else is `Path outside allowed root`.
//!
//! Plus: chunked attachment encryption to `%TEMP%\cl-enc-*` (one AES-256-GCM
//! stream, tag appended — byte-compatible with the desktop), the chunked
//! backup writer (`backup:*`), the GIF library and custom sounds.

use crate::stream_gcm::GcmStream;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};
use std::time::Instant;
use zeroize::Zeroizing;

pub const GIFS: &str = "cipherline-gifs";
pub const BACKUP_STAGING: &str = "backup-staging";
pub const CUSTOM_SOUNDS: &str = "custom-sounds";
pub const PICKED_DIRS_STORE_KEY: &str = "main_picked_dirs_v1";
const SESSION_TTL_SECS: u64 = 30 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Op {
    Read,
    Write,
    List,
    Unlink,
    BackupDir,
    BackupRead,
    DriveUpload,
}

pub fn is_backup_file_name(name: &str) -> bool {
    !name.is_empty() && name.ends_with(".enc") && !name.contains('/') && !name.contains('\\') && !name.contains("..")
}

/// Lexical normalisation (`path.resolve` without touching the disk).
pub fn normalize(p: &Path) -> PathBuf {
    let abs = if p.is_absolute() { p.to_path_buf() } else { std::env::current_dir().unwrap_or_default().join(p) };
    let mut out = PathBuf::new();
    for c in abs.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Real path when the target exists (symlinks resolved), else the real path
/// of its parent + file name (a file about to be created).
pub fn resolve_real(p: &Path) -> PathBuf {
    let n = normalize(p);
    if let Ok(r) = dunce_canonical(&n) {
        return r;
    }
    match (n.parent(), n.file_name()) {
        (Some(parent), Some(name)) => dunce_canonical(parent).map(|r| r.join(name)).unwrap_or(n),
        _ => n,
    }
}

/// `canonicalize` without Windows' `\\?\` verbatim prefix, so comparisons with
/// user-picked paths (which never carry it) stay meaningful.
fn dunce_canonical(p: &Path) -> std::io::Result<PathBuf> {
    let c = std::fs::canonicalize(p)?;
    #[cfg(windows)]
    {
        let s = c.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            if !rest.starts_with("UNC\\") {
                return Ok(PathBuf::from(rest));
            }
        }
    }
    Ok(c)
}

fn key(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    if cfg!(windows) { s.to_lowercase() } else { s }
}

/// Is `target` equal to or inside `base` (case-insensitive on Windows)?
pub fn inside(base: &Path, target: &Path) -> bool {
    let (b, t) = (key(base), key(target));
    let sep = std::path::MAIN_SEPARATOR;
    t == b || t.starts_with(&format!("{}{sep}", b.trim_end_matches(sep)))
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct GifHeal {
    pub renamed: usize,
    /// Left alone: its `.enc` twin already exists.
    pub kept: usize,
    pub failed: usize,
}

pub struct FsState {
    pub user_data: PathBuf,
    pub picked_dirs: Vec<PathBuf>,
    pub picked_files: HashSet<String>,
    /// `resolvedFilePaths` (electron/main.ts): files WebView2 resolved from a real
    /// `File` handle this session. Only these may be read by `encrypt_file_to_temp`.
    resolved_files: HashSet<String>,
    pub save_files: HashSet<String>,
    chunk_sessions: HashMap<String, ChunkSession>,
    backup_sessions: HashMap<String, BackupSession>,
}

struct ChunkSession {
    key: Zeroizing<[u8; 32]>,
    iv: [u8; 12],
    gcm: GcmStream,
    file: std::fs::File,
    path: PathBuf,
}

struct BackupSession {
    file: std::fs::File,
    tmp: PathBuf,
    fin: PathBuf,
    fresh: bool,
    pos: u64,
    created: Instant,
}

fn rand_hex(n: usize) -> String {
    let mut b = vec![0u8; n];
    rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

impl FsState {
    pub fn new(user_data: PathBuf, picked_dirs_json: Option<&str>) -> Self {
        let picked_dirs = picked_dirs_json
            .and_then(|s| serde_json::from_str::<Vec<String>>(s).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|d| !d.is_empty())
            .map(PathBuf::from)
            .collect();
        FsState { user_data, picked_dirs, picked_files: HashSet::new(), resolved_files: HashSet::new(), save_files: HashSet::new(), chunk_sessions: HashMap::new(), backup_sessions: HashMap::new() }
    }

    pub fn picked_dirs_json(&self) -> String {
        serde_json::to_string(&self.picked_dirs.iter().map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>()).unwrap()
    }

    pub fn admit_picked_dir(&mut self, p: &Path) {
        let n = normalize(p);
        if !self.picked_dirs.iter().any(|d| key(d) == key(&n)) {
            self.picked_dirs.push(n);
        }
    }
    pub fn admit_picked_file(&mut self, p: &Path) {
        self.picked_files.insert(key(&normalize(p)));
    }
    /// `fs:register-resolved-path`: only ever called with a path the WebView2 host
    /// read from a native `File` object (never a page-supplied string).
    pub fn admit_resolved_file(&mut self, p: &Path) {
        self.resolved_files.insert(key(&resolve_real(p)));
    }
    /// `assertResolvedFilePath`: the source of `encryptFileToTemp` must be a resolved file.
    pub fn assert_resolved_file(&self, p: &str) -> Result<PathBuf, String> {
        let r = resolve_real(&normalize(Path::new(p)));
        if self.resolved_files.contains(&key(&r)) { Ok(r) } else { Err(format!("Path was not resolved from a picked or dropped file: {p}")) }
    }
    pub fn admit_save_target(&mut self, p: &Path) {
        self.save_files.insert(key(&resolve_real(p)));
    }

    pub fn app_dir(&self, sub: &str) -> PathBuf {
        self.user_data.join(sub)
    }

    /// `assertRendererPath`.
    pub fn assert_path(&self, op: Op, p: &str) -> Result<PathBuf, String> {
        if p.is_empty() || p.contains('\0') {
            return Err("Invalid path".into());
        }
        let lexical = normalize(Path::new(p));
        let resolved = resolve_real(&lexical);
        let user_data = resolve_real(&self.user_data);
        let app_root = |s: &str| user_data.join(s);
        let in_app = |subs: &[&str]| subs.iter().any(|s| inside(&app_root(s), &resolved));
        let in_user_data = inside(&user_data, &resolved);
        let in_picked_dir = !in_user_data && self.picked_dirs.iter().any(|d| inside(&resolve_real(d), &resolved));
        let base = resolved.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        let picked_file = self.picked_files.contains(&key(&lexical)) || self.picked_files.contains(&key(&resolved));
        let ok = match op {
            Op::Read => in_app(&[GIFS, BACKUP_STAGING]) || picked_file,
            Op::Write => in_app(&[GIFS, BACKUP_STAGING]) || self.save_files.contains(&key(&resolved)),
            Op::List => in_app(&[GIFS, BACKUP_STAGING]) || in_picked_dir,
            Op::Unlink => in_app(&[GIFS, BACKUP_STAGING]) || (in_picked_dir && is_backup_file_name(&base)),
            Op::BackupDir => key(&resolved) == key(&app_root(BACKUP_STAGING)) || in_picked_dir,
            Op::BackupRead => picked_file || in_app(&[BACKUP_STAGING]) || (in_picked_dir && is_backup_file_name(&base)),
            Op::DriveUpload => in_app(&[BACKUP_STAGING]) && is_backup_file_name(&base),
        };
        if ok { Ok(resolved) } else { Err(format!("Path outside allowed root: {p}")) }
    }

    // ── plain file ops ─────────────────────────────────────────────────────
    pub fn read_file(&self, p: &str) -> Result<Vec<u8>, String> {
        std::fs::read(self.assert_path(Op::Read, p)?).map_err(|e| e.to_string())
    }
    pub fn write_file(&self, p: &str, data: &[u8]) -> Result<u64, String> {
        let t = self.assert_path(Op::Write, p)?;
        if let Some(d) = t.parent() {
            std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }
        std::fs::write(&t, data).map_err(|e| e.to_string())?;
        Ok(data.len() as u64)
    }
    pub fn read_dir(&self, p: &str) -> Result<Vec<String>, String> {
        let t = self.assert_path(Op::List, p)?;
        let mut v: Vec<String> = std::fs::read_dir(t).map_err(|e| e.to_string())?.filter_map(|e| Some(e.ok()?.file_name().to_string_lossy().to_string())).collect();
        v.sort();
        Ok(v)
    }
    pub fn unlink(&self, p: &str) -> Result<(), String> {
        std::fs::remove_file(self.assert_path(Op::Unlink, p)?).map_err(|e| e.to_string())
    }
    pub fn write_backup_file(&self, dir: &str, name: &str, data: &[u8]) -> Result<(PathBuf, u64), String> {
        if !is_backup_file_name(name) {
            return Err("Invalid backup filename — must end in .enc with no path separators".into());
        }
        let d = self.assert_path(Op::BackupDir, dir)?;
        if !d.is_dir() {
            return Err(format!("Backup directory does not exist: {dir}"));
        }
        let full = d.join(name);
        std::fs::write(&full, data).map_err(|e| e.to_string())?;
        Ok((full, data.len() as u64))
    }
    pub fn backup_staging_dir(&self) -> Result<PathBuf, String> {
        let d = self.app_dir(BACKUP_STAGING);
        std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
        Ok(d)
    }

    // ── GIF library: <profile>/cipherline-gifs/<id>.enc ────────────────────
    //
    // Same naming as Electron's `safeGifPath` (electron/main.ts): the renderer
    // names a file by id and the host adds `.enc`. The renderer also reaches the
    // SAME files by full path (`readFile(<userData>/cipherline-gifs/<id>.enc)` in
    // gifStorage.loadGifFile, `deleteFile(.../<name>.enc)` in the emoji, entrance
    // sound and sync stores), so the two routes must agree on the file name.
    // Until 2026-12-11 this wrote `<id>` with no suffix: every GIF that arrived
    // by sync or backup restore was saved where the picker never looks (a blank
    // tile), backups made by Next left out every saved GIF, and deletes missed.
    // `heal_gif_names` renames the files those builds wrote.
    fn valid_gif_id(id: &str) -> bool {
        !id.is_empty() && id.len() <= 200 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_' || c == b'.') && !id.contains("..")
    }
    fn gif_path(&self, id: &str) -> Result<PathBuf, String> {
        if !Self::valid_gif_id(id) {
            return Err("Invalid GIF id".into());
        }
        Ok(self.app_dir(GIFS).join(format!("{id}.enc")))
    }
    /// `fs:list-gif-files`: the ids of the `.enc` files, suffix removed.
    pub fn list_gifs(&self) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(self.app_dir(GIFS))
            .map(|r| r.filter_map(|e| Some(e.ok()?.file_name().to_string_lossy().strip_suffix(".enc")?.to_string())).filter(|id| !id.is_empty()).collect())
            .unwrap_or_default();
        v.sort();
        v
    }
    pub fn read_gif(&self, id: &str) -> Result<Vec<u8>, String> {
        std::fs::read(self.gif_path(id)?).map_err(|e| e.to_string())
    }
    pub fn write_gif(&self, id: &str, data: &[u8]) -> Result<(), String> {
        let p = self.gif_path(id)?;
        std::fs::create_dir_all(self.app_dir(GIFS)).map_err(|e| e.to_string())?;
        std::fs::write(p, data).map_err(|e| e.to_string())
    }
    /// Renames the suffix-less `<id>` files that Next builds before 2026-12-11
    /// wrote through `writeGifFile` to `<id>.enc`, where everything reads them.
    /// Nothing else ever writes a suffix-less file here (Electron and the
    /// renderer always add `.enc`). A file whose `.enc` twin already exists is
    /// left alone (never overwritten), as is anything that is not a plain file.
    /// Safe to run on every start: after the first run there is nothing to do.
    pub fn heal_gif_names(&self) -> GifHeal {
        let mut out = GifHeal::default();
        let dir = self.app_dir(GIFS);
        let Ok(rd) = std::fs::read_dir(&dir) else { return out };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.ends_with(".enc") || !Self::valid_gif_id(&name) { continue; }
            let Ok(md) = std::fs::symlink_metadata(e.path()) else { continue };
            if !md.is_file() { continue; }
            let to = dir.join(format!("{name}.enc"));
            if std::fs::symlink_metadata(&to).is_ok() { out.kept += 1; continue; }
            match std::fs::rename(e.path(), &to) {
                Ok(()) => out.renamed += 1,
                Err(_) => out.failed += 1,
            }
        }
        out
    }

    // ── custom sounds: <profile>/custom-sounds/*.{wav,mp3,ogg} ─────────────
    fn sound_path(&self, name_or_url: &str) -> Result<PathBuf, String> {
        let raw = name_or_url.strip_prefix("file://").unwrap_or(name_or_url);
        let dir = resolve_real(&self.app_dir(CUSTOM_SOUNDS));
        let p = resolve_real(Path::new(raw));
        let p = if p.is_absolute() && inside(&dir, &p) && p != dir { p } else { dir.join(Path::new(raw).file_name().ok_or("Invalid sound path")?) };
        if !inside(&dir, &p) || p == dir {
            return Err("Invalid sound path".into());
        }
        Ok(p)
    }
    pub fn list_sounds(&self) -> Vec<serde_json::Value> {
        let dir = self.app_dir(CUSTOM_SOUNDS);
        let mut v: Vec<serde_json::Value> = std::fs::read_dir(&dir)
            .map(|r| {
                r.filter_map(|e| {
                    let name = e.ok()?.file_name().to_string_lossy().to_string();
                    let lower = name.to_ascii_lowercase();
                    (lower.ends_with(".wav") || lower.ends_with(".mp3") || lower.ends_with(".ogg"))
                        .then(|| serde_json::json!({ "name": name, "file": format!("file://{}", dir.join(&name).display()) }))
                })
                .collect()
            })
            .unwrap_or_default();
        v.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
        v
    }
    pub fn upload_sound(&self, filename: &str, data: &[u8]) -> Result<String, String> {
        let name = Path::new(filename).file_name().map(|s| s.to_string_lossy().to_string()).ok_or("Invalid sound name")?;
        let lower = name.to_ascii_lowercase();
        if !(lower.ends_with(".wav") || lower.ends_with(".mp3") || lower.ends_with(".ogg")) || data.len() > 10 * 1024 * 1024 {
            return Err("Unsupported sound file".into());
        }
        let dir = self.app_dir(CUSTOM_SOUNDS);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        std::fs::write(dir.join(&name), data).map_err(|e| e.to_string())?;
        Ok(format!("file://{}", dir.join(&name).display()))
    }
    pub fn read_sound(&self, url: &str) -> Result<Vec<u8>, String> {
        std::fs::read(self.sound_path(url)?).map_err(|e| e.to_string())
    }
    pub fn delete_sound(&self, url: &str) -> bool {
        self.sound_path(url).and_then(|p| std::fs::remove_file(p).map_err(|e| e.to_string())).is_ok()
    }

    // ── chunked attachment encryption (crypto:chunk-encrypt-*) ─────────────
    pub fn chunk_begin(&mut self) -> Result<String, String> {
        let mut key = Zeroizing::new([0u8; 32]);
        let mut iv = [0u8; 12];
        rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, key.as_mut());
        rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut iv);
        let path = std::env::temp_dir().join(format!("cl-enc-{}", rand_hex(8)));
        let file = std::fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|e| e.to_string())?;
        let id = rand_hex(16);
        self.chunk_sessions.insert(id.clone(), ChunkSession { gcm: GcmStream::new(&key, &iv), key, iv, file, path });
        Ok(id)
    }
    pub fn chunk_write(&mut self, id: &str, data: &[u8]) -> Result<u64, String> {
        let s = self.chunk_sessions.get_mut(id).ok_or_else(|| format!("No chunk-encrypt session: {id}"))?;
        let mut buf = data.to_vec();
        s.gcm.update(&mut buf);
        s.file.write_all(&buf).map_err(|e| e.to_string())?;
        Ok(data.len() as u64)
    }
    pub fn chunk_end(&mut self, id: &str) -> Result<serde_json::Value, String> {
        let mut s = self.chunk_sessions.remove(id).ok_or_else(|| format!("No chunk-encrypt session: {id}"))?;
        let tag = s.gcm.finalize();
        s.file.write_all(&tag).map_err(|e| e.to_string())?;
        s.file.sync_all().map_err(|e| e.to_string())?;
        let size = s.file.metadata().map_err(|e| e.to_string())?.len();
        Ok(serde_json::json!({ "tempPath": s.path.display().to_string(), "keyB64": B64.encode(*s.key), "ivB64": B64.encode(s.iv), "encryptedSize": size }))
    }
    pub fn chunk_abort(&mut self, id: &str) {
        if let Some(s) = self.chunk_sessions.remove(id) {
            drop(s.file);
            let _ = std::fs::remove_file(s.path);
        }
    }
    /// `fs:encrypt-to-temp`: AES-256-GCM of the whole file into `%TEMP%\cl-enc-*`
    /// (ciphertext, then the 16-byte tag), read 64 MB at a time. Same output as the
    /// chunk path. Static so the caller does not hold the engine lock for a multi-GB
    /// file; `src` must already have passed `assert_resolved_file`.
    pub fn encrypt_file_to_temp(src: &Path, mut progress: impl FnMut(u64, u64)) -> Result<serde_json::Value, String> {
        let total = std::fs::metadata(src).map_err(|e| e.to_string())?.len();
        let mut input = std::fs::File::open(src).map_err(|e| e.to_string())?;
        let mut key = Zeroizing::new([0u8; 32]);
        let mut iv = [0u8; 12];
        rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, key.as_mut());
        rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut iv);
        let path = std::env::temp_dir().join(format!("cl-enc-{}", rand_hex(8)));
        let mut out = std::fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|e| e.to_string())?;
        let mut run = |out: &mut std::fs::File| -> Result<u64, String> {
            let mut gcm = GcmStream::new(&key, &iv);
            let mut buf = vec![0u8; 64 * 1024 * 1024];
            let mut done = 0u64;
            loop {
                let n = input.read(&mut buf).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                gcm.update(&mut buf[..n]);
                out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
                done += n as u64;
                progress(done, total);
            }
            out.write_all(&gcm.finalize()).map_err(|e| e.to_string())?;
            out.sync_all().map_err(|e| e.to_string())?;
            out.metadata().map(|m| m.len()).map_err(|e| e.to_string())
        };
        match run(&mut out) {
            Ok(size) => Ok(serde_json::json!({ "tempPath": path.display().to_string(), "keyB64": B64.encode(*key), "ivB64": B64.encode(iv), "encryptedSize": size })),
            Err(e) => {
                drop(out);
                let _ = std::fs::remove_file(&path);
                Err(e)
            }
        }
    }
    /// `assertUploadableTempFile`: only our own `%TEMP%\cl-enc-*` files upload.
    pub fn assert_upload_temp(&self, p: &str) -> Result<PathBuf, String> {
        let r = dunce_canonical(&normalize(Path::new(p))).map_err(|_| "Upload source not found".to_string())?;
        let tmp = dunce_canonical(&std::env::temp_dir()).map_err(|e| e.to_string())?;
        let base = r.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        if inside(&tmp, &r) && base.starts_with("cl-enc-") { Ok(r) } else { Err("Refusing to upload a file outside the encryption temp area".into()) }
    }

    // ── chunked backup writer (backup:*) ───────────────────────────────────
    fn reap_backups(&mut self) {
        let dead: Vec<String> = self.backup_sessions.iter().filter(|(_, s)| s.created.elapsed().as_secs() > SESSION_TTL_SECS).map(|(k, _)| k.clone()).collect();
        for k in dead {
            if let Some(s) = self.backup_sessions.remove(&k) {
                if s.fresh {
                    let _ = std::fs::remove_file(&s.tmp);
                }
            }
        }
    }
    pub fn backup_begin(&mut self, dir: &str, name: &str, mode: &str) -> Result<(String, u64), String> {
        if mode != "fresh" && mode != "update" {
            return Err("Invalid backup write mode".into());
        }
        if !is_backup_file_name(name) {
            return Err("Invalid backup filename — must end in .enc with no path separators".into());
        }
        let d = self.assert_path(Op::BackupDir, dir)?;
        if !d.is_dir() {
            return Err(format!("Backup directory does not exist: {dir}"));
        }
        self.reap_backups();
        let fin = d.join(name);
        let id = rand_hex(16);
        let (file, tmp, pos, fresh) = if mode == "update" {
            let f = std::fs::OpenOptions::new().read(true).write(true).open(&fin).map_err(|e| e.to_string())?;
            let size = f.metadata().map_err(|e| e.to_string())?.len();
            (f, fin.clone(), size, false)
        } else {
            let tmp = PathBuf::from(format!("{}.partial", fin.display()));
            (std::fs::File::create(&tmp).map_err(|e| e.to_string())?, tmp, 0, true)
        };
        self.backup_sessions.insert(id.clone(), BackupSession { file, tmp, fin, fresh, pos, created: Instant::now() });
        Ok((id, pos))
    }
    pub fn backup_append(&mut self, id: &str, data: &[u8]) -> Result<(), String> {
        let s = self.backup_sessions.get_mut(id).ok_or("Unknown backup write session")?;
        s.file.seek(SeekFrom::Start(s.pos)).map_err(|e| e.to_string())?;
        s.file.write_all(data).map_err(|e| e.to_string())?;
        s.pos += data.len() as u64;
        Ok(())
    }
    pub fn backup_write_at(&mut self, id: &str, offset: u64, data: &[u8]) -> Result<(), String> {
        let s = self.backup_sessions.get_mut(id).ok_or("Unknown backup write session")?;
        if offset + data.len() as u64 > s.pos {
            return Err("write-at outside written range".into());
        }
        s.file.sync_data().map_err(|e| e.to_string())?;
        s.file.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
        s.file.write_all(data).map_err(|e| e.to_string())
    }
    pub fn backup_commit(&mut self, id: &str) -> Result<(PathBuf, u64), String> {
        let s = self.backup_sessions.remove(id).ok_or("Unknown backup write session")?;
        s.file.sync_all().map_err(|e| e.to_string())?;
        drop(s.file);
        if s.fresh {
            std::fs::rename(&s.tmp, &s.fin).map_err(|e| e.to_string())?;
        }
        let size = std::fs::metadata(&s.fin).map_err(|e| e.to_string())?.len();
        Ok((s.fin, size))
    }
    pub fn backup_abort(&mut self, id: &str) {
        if let Some(s) = self.backup_sessions.remove(id) {
            drop(s.file);
            if s.fresh {
                let _ = std::fs::remove_file(&s.tmp);
            }
        }
    }
    pub fn backup_stat(&self, p: &str) -> Result<Option<(u64, f64)>, String> {
        let r = self.assert_path(Op::BackupRead, p)?;
        Ok(std::fs::metadata(&r).ok().filter(|m| m.is_file()).map(|m| {
            let mtime = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0);
            (m.len(), mtime)
        }))
    }
    pub fn backup_read_range(&self, p: &str, offset: u64, len: u64) -> Result<Vec<u8>, String> {
        if len > 256 * 1024 * 1024 {
            return Err("Invalid read range".into());
        }
        let r = self.assert_path(Op::BackupRead, p)?;
        let mut f = std::fs::File::open(r).map_err(|e| e.to_string())?;
        f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
        let mut buf = Vec::with_capacity(len as usize);
        f.take(len).read_to_end(&mut buf).map_err(|e| e.to_string())?;
        Ok(buf)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes_gcm::aead::Aead;
    use aes_gcm::{Aes256Gcm, KeyInit, Nonce};

    fn state(tag: &str) -> (FsState, PathBuf) {
        let root = std::env::temp_dir().join(format!("cl-files-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("profile").join(GIFS)).unwrap();
        std::fs::create_dir_all(root.join("picked")).unwrap();
        std::fs::create_dir_all(root.join("elsewhere")).unwrap();
        (FsState::new(root.join("profile"), None), root)
    }

    #[test]
    fn gif_store_uses_enc_names_like_electron() {
        let (s, root) = state("gifenc");
        let dir = root.join("profile").join(GIFS);
        s.write_gif("3f2a-uuid", b"g").unwrap();
        s.write_gif("emoji-9", b"e").unwrap();
        // Same file the renderer reads by full path (gifStorage.loadGifFile).
        assert_eq!(std::fs::read(dir.join("3f2a-uuid.enc")).unwrap(), b"g");
        assert_eq!(s.read_file(&dir.join("3f2a-uuid.enc").to_string_lossy()).unwrap(), b"g");
        assert!(!dir.join("3f2a-uuid").exists());
        // A file Electron wrote (carried over) reads by id.
        std::fs::write(dir.join("from-electron.enc"), b"x").unwrap();
        assert_eq!(s.read_gif("from-electron").unwrap(), b"x");
        // Listing returns ids, `.enc` files only (Electron's fs:list-gif-files).
        std::fs::write(dir.join("stray.tmp"), b"t").unwrap();
        assert_eq!(s.list_gifs(), vec!["3f2a-uuid", "emoji-9", "from-electron"]);
        assert!(s.read_gif("../x").is_err());
        assert!(s.write_gif("a/b", b"x").is_err());
    }

    #[test]
    fn heal_renames_suffixless_gif_files_once_and_never_overwrites() {
        let (s, root) = state("gifheal");
        let dir = root.join("profile").join(GIFS);
        // What a pre-fix Next build left: synced GIF, My Emoji, entrance sound.
        std::fs::write(dir.join("gif-1"), b"one").unwrap();
        std::fs::write(dir.join("emoji-7"), b"seven").unwrap();
        std::fs::write(dir.join("esound-2"), b"two").unwrap();
        // A twin already in place is kept, the suffix-less copy untouched.
        std::fs::write(dir.join("dup"), b"old").unwrap();
        std::fs::write(dir.join("dup.enc"), b"new").unwrap();
        std::fs::create_dir_all(dir.join("subdir")).unwrap();
        let h = s.heal_gif_names();
        assert_eq!(h, GifHeal { renamed: 3, kept: 1, failed: 0 });
        assert_eq!(s.read_gif("gif-1").unwrap(), b"one");
        assert_eq!(s.read_gif("emoji-7").unwrap(), b"seven");
        assert_eq!(s.read_gif("esound-2").unwrap(), b"two");
        assert_eq!(s.read_gif("dup").unwrap(), b"new");
        assert_eq!(std::fs::read(dir.join("dup")).unwrap(), b"old");
        assert!(dir.join("subdir").is_dir());
        // Second start: nothing left to do but the kept twin.
        assert_eq!(s.heal_gif_names(), GifHeal { renamed: 0, kept: 1, failed: 0 });
        // No folder at all: no-op.
        let (s2, root2) = state("gifheal2");
        std::fs::remove_dir_all(root2.join("profile").join(GIFS)).unwrap();
        assert_eq!(s2.heal_gif_names(), GifHeal::default());
    }

    #[test]
    fn confinement_matches_fs_confinement_ts() {
        let (mut s, root) = state("conf");
        let p = |x: &str| root.join(x).to_string_lossy().to_string();
        // App sub-folder: read/write/list/unlink OK.
        s.write_file(&p("profile/cipherline-gifs/a.gif"), b"x").unwrap();
        assert_eq!(s.read_file(&p("profile/cipherline-gifs/a.gif")).unwrap(), b"x");
        // Elsewhere: refused until the user picks it.
        std::fs::write(root.join("elsewhere/secret.txt"), b"s").unwrap();
        assert!(s.read_file(&p("elsewhere/secret.txt")).unwrap_err().contains("outside allowed root"));
        s.admit_picked_file(&root.join("elsewhere/secret.txt"));
        assert!(s.read_file(&p("elsewhere/secret.txt")).is_ok());
        // Traversal out of an allowed root is refused.
        assert!(s.read_file(&p("profile/cipherline-gifs/../../elsewhere/x")).is_err());
        // The vault itself (in userData, not an app sub-folder) is never readable.
        std::fs::write(root.join("profile/secure-store.json"), b"{}").unwrap();
        assert!(s.read_file(&p("profile/secure-store.json")).is_err());
        // Picked dir: list yes; unlink only *.enc; write no (needs a save dialog).
        s.admit_picked_dir(&root.join("picked"));
        std::fs::write(root.join("picked/b.enc"), b"e").unwrap();
        std::fs::write(root.join("picked/notes.txt"), b"n").unwrap();
        assert_eq!(s.read_dir(&p("picked")).unwrap(), vec!["b.enc", "notes.txt"]);
        assert!(s.unlink(&p("picked/notes.txt")).is_err());
        assert!(s.unlink(&p("picked/b.enc")).is_ok());
        assert!(s.write_file(&p("picked/new.txt"), b"x").is_err());
        s.admit_save_target(&root.join("picked/new.txt"));
        assert!(s.write_file(&p("picked/new.txt"), b"x").is_ok());
        // Backup writes: picked dir yes, bad names no.
        assert!(s.write_backup_file(&p("picked"), "v.enc", b"1").is_ok());
        assert!(s.write_backup_file(&p("picked"), "../v.enc", b"1").is_err());
        assert!(s.write_backup_file(&p("picked"), "v.txt", b"1").is_err());
        assert!(s.write_backup_file(&p("elsewhere"), "v.enc", b"1").is_err());
        // Persisted picked dirs round-trip.
        let s2 = FsState::new(root.join("profile"), Some(&s.picked_dirs_json()));
        assert!(s2.read_dir(&p("picked")).is_ok());
    }

    #[test]
    fn chunk_encrypt_output_opens_with_one_shot_gcm() {
        let (mut s, _root) = state("chunk");
        let id = s.chunk_begin().unwrap();
        let data: Vec<u8> = (0..100_003u32).map(|i| (i % 253) as u8).collect();
        for c in data.chunks(16 * 1024 + 5) {
            s.chunk_write(&id, c).unwrap();
        }
        let out = s.chunk_end(&id).unwrap();
        let path = out["tempPath"].as_str().unwrap();
        assert!(s.assert_upload_temp(path).is_ok());
        let ct = std::fs::read(path).unwrap();
        assert_eq!(out["encryptedSize"].as_u64().unwrap(), ct.len() as u64);
        let key = B64.decode(out["keyB64"].as_str().unwrap()).unwrap();
        let iv = B64.decode(out["ivB64"].as_str().unwrap()).unwrap();
        let pt = Aes256Gcm::new_from_slice(&key).unwrap().decrypt(Nonce::from_slice(&iv), ct.as_slice()).unwrap();
        assert_eq!(pt, data);
        std::fs::remove_file(path).unwrap();
        assert!(s.assert_upload_temp(&std::env::temp_dir().join("other.bin").to_string_lossy()).is_err());
    }

    #[test]
    fn encrypt_file_to_temp_only_resolved_and_opens_with_one_shot_gcm() {
        let (mut s, root) = state("enc2temp");
        let src = root.join("big.bin");
        let data: Vec<u8> = (0..300_007u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&src, &data).unwrap();
        let sp = src.to_string_lossy().to_string();
        assert!(s.assert_resolved_file(&sp).is_err(), "not resolved yet");
        s.admit_resolved_file(&src);
        let ok = s.assert_resolved_file(&sp).unwrap();
        assert!(s.assert_resolved_file(&root.join("other.bin").to_string_lossy()).is_err());
        let mut seen = Vec::new();
        let out = FsState::encrypt_file_to_temp(&ok, |d, t| seen.push((d, t))).unwrap();
        assert_eq!(seen.last(), Some(&(data.len() as u64, data.len() as u64)));
        let path = out["tempPath"].as_str().unwrap();
        assert!(s.assert_upload_temp(path).is_ok());
        let ct = std::fs::read(path).unwrap();
        assert_eq!(ct.len(), data.len() + 16);
        let key = B64.decode(out["keyB64"].as_str().unwrap()).unwrap();
        let iv = B64.decode(out["ivB64"].as_str().unwrap()).unwrap();
        let pt = Aes256Gcm::new_from_slice(&key).unwrap().decrypt(Nonce::from_slice(&iv), ct.as_slice()).unwrap();
        assert_eq!(pt, data);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn backup_writer_fresh_update_and_bounds() {
        let (mut s, root) = state("backup");
        s.admit_picked_dir(&root.join("picked"));
        let dir = root.join("picked").to_string_lossy().to_string();
        let (id, size) = s.backup_begin(&dir, "vault.enc", "fresh").unwrap();
        assert_eq!(size, 0);
        s.backup_append(&id, b"HEADER__").unwrap();
        s.backup_append(&id, b"records").unwrap();
        s.backup_write_at(&id, 0, b"header").unwrap();
        assert!(s.backup_write_at(&id, 14, b"xx").is_err(), "past the written range");
        assert!(!root.join("picked/vault.enc").exists(), "not visible before commit");
        let (path, len) = s.backup_commit(&id).unwrap();
        assert_eq!(len, 15);
        assert_eq!(std::fs::read(&path).unwrap(), b"header__records");
        let (id2, size2) = s.backup_begin(&dir, "vault.enc", "update").unwrap();
        assert_eq!(size2, 15);
        s.backup_append(&id2, b"+more").unwrap();
        s.backup_commit(&id2).unwrap();
        assert_eq!(s.backup_read_range(&path.to_string_lossy(), 15, 100).unwrap(), b"+more");
        assert!(s.backup_begin(&dir, "x.txt", "fresh").is_err());
    }

    #[test]
    fn sounds_and_gifs_stay_in_their_folders() {
        let (s, _root) = state("media");
        let url = s.upload_sound("ding.wav", b"RIFF").unwrap();
        assert_eq!(s.list_sounds().len(), 1);
        assert_eq!(s.read_sound(&url).unwrap(), b"RIFF");
        assert!(s.read_sound("file:///etc/passwd").is_err(), "only files inside custom-sounds are readable");
        assert!(s.upload_sound("evil.exe", b"MZ").is_err());
        assert!(s.write_gif("../x", b"g").is_err());
        s.write_gif("abc-123.gif", b"GIF89a").unwrap();
        assert_eq!(s.list_gifs(), vec!["abc-123.gif"]);
    }
}
