//! The files a member handed to an open app (contract 32), Electron's `files/handles.ts`. The app and the renderer only
//! ever hold the handle; the path stays here. A handle belongs to one frame and dies with it.
use super::names::{HANDLES_MAX, HANDLE_BYTES_MAX, PICK_MAX, PICK_NAME_MAX, READ_BYTES};
use crate::miniapps::errors::{err, HostResult, BAD_HANDLE, BAD_INPUT, TOO_LARGE};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

#[derive(Clone, Debug)]
pub struct FileRec {
    pub h: String,
    pub path: PathBuf,
    pub name: String,
    pub size: u64,
    pub mtime: Option<SystemTime>,
    pub mime: &'static str,
}

impl FileRec {
    pub fn info(&self) -> Value {
        json!({ "h": self.h, "name": self.name, "size": self.size, "mime": self.mime })
    }
}

const MIMES: &[(&str, &str)] = &[
    ("7z", "application/x-7z-compressed"), ("aac", "audio/aac"), ("avi", "video/x-msvideo"), ("bmp", "image/bmp"), ("csv", "text/csv"), ("doc", "application/msword"),
    ("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), ("flac", "audio/flac"), ("gif", "image/gif"), ("gz", "application/gzip"),
    ("ics", "text/calendar"), ("ini", "text/plain"), ("jpeg", "image/jpeg"), ("jpg", "image/jpeg"), ("json", "application/json"), ("log", "text/plain"), ("m4a", "audio/mp4"),
    ("md", "text/markdown"), ("mkv", "video/x-matroska"), ("mov", "video/quicktime"), ("mp3", "audio/mpeg"), ("mp4", "video/mp4"), ("ogg", "audio/ogg"), ("pdf", "application/pdf"),
    ("png", "image/png"), ("pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"), ("rar", "application/vnd.rar"),
    ("svg", "image/svg+xml"), ("tar", "application/x-tar"), ("txt", "text/plain"), ("wav", "audio/wav"), ("webm", "video/webm"), ("webp", "image/webp"),
    ("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"), ("xml", "application/xml"), ("yaml", "text/yaml"), ("yml", "text/yaml"), ("zip", "application/zip"),
];

/// By the ending only: the host never reads a file to guess.
pub fn mime_of(name: &str) -> &'static str {
    let ext = Path::new(name).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    MIMES.iter().find(|(e, _)| *e == ext).map_or("application/octet-stream", |(_, m)| m)
}

/// `accept`: endings (`.zip`) and kinds (`image/png`, `image/*`). Empty = everything.
pub fn accepts(accept: &[String], name: &str) -> bool {
    if accept.is_empty() {
        return true;
    }
    let mime = mime_of(name);
    accept.iter().any(|a| {
        if a.starts_with('.') {
            name.to_lowercase().ends_with(&a.to_lowercase())
        } else if let Some(kind) = a.strip_suffix('*').filter(|k| k.ends_with('/')) {
            mime.starts_with(kind)
        } else {
            mime == a
        }
    })
}

/// The endings to offer in the system's picker; empty = no filter.
pub fn dialog_extensions(accept: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for a in accept {
        let found: Vec<String> = match a.strip_prefix('.') {
            Some(e) => vec![e.to_lowercase()],
            None => MIMES
                .iter()
                .filter(|(_, m)| match a.strip_suffix('*').filter(|k| k.ends_with('/')) {
                    Some(kind) => m.starts_with(kind),
                    None => m == a,
                })
                .map(|(e, _)| (*e).to_owned())
                .collect(),
        };
        if found.is_empty() {
            return Vec::new();
        }
        for e in found {
            if !out.contains(&e) {
                out.push(e);
            }
        }
    }
    out
}

pub(crate) fn random_hex(n: usize) -> String {
    use rand_core::RngCore;
    let mut b = vec![0u8; n];
    rand_core::OsRng.fill_bytes(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[derive(Default)]
pub struct HandleStore {
    by_owner: HashMap<String, HashMap<String, FileRec>>,
}

pub struct Added {
    pub files: Vec<Value>,
    pub too_large: bool,
}

impl HandleStore {
    /// Takes real, ordinary files only (no folders, no devices).
    pub fn add(&mut self, owner: &str, paths: &[PathBuf], accept: &[String], max_bytes: Option<u64>, multiple: bool) -> HostResult<Added> {
        let max = max_bytes.unwrap_or(HANDLE_BYTES_MAX).min(HANDLE_BYTES_MAX);
        let mut out = Added { files: Vec::new(), too_large: false };
        for p in paths.iter().take(if multiple { PICK_MAX } else { 1 }) {
            if !p.is_absolute() {
                continue;
            }
            let Some(name) = p.file_name() else { continue };
            let name: String = name.to_string_lossy().chars().take(PICK_NAME_MAX).collect();
            if !accepts(accept, &name) {
                continue;
            }
            let Ok(st) = std::fs::metadata(p) else { continue };
            if !st.is_file() {
                continue;
            }
            if st.len() > max {
                out.too_large = true;
                continue;
            }
            let map = self.by_owner.entry(owner.to_owned()).or_default();
            if map.len() >= HANDLES_MAX {
                return Err(err(TOO_LARGE, "too many files are open in this app"));
            }
            let rec = FileRec { h: format!("f-{}", random_hex(12)), path: p.clone(), mime: mime_of(&name), name, size: st.len(), mtime: st.modified().ok() };
            out.files.push(rec.info());
            map.insert(rec.h.clone(), rec);
        }
        Ok(out)
    }

    pub fn get(&self, owner: &str, h: &str) -> HostResult<&FileRec> {
        self.by_owner.get(owner).and_then(|m| m.get(h)).ok_or_else(|| err(BAD_HANDLE, "that file is no longer open"))
    }

    pub fn release(&mut self, owner: &str) {
        self.by_owner.remove(owner);
    }
    pub fn clear(&mut self) {
        self.by_owner.clear();
    }
    pub fn count(&self, owner: &str) -> usize {
        self.by_owner.get(owner).map_or(0, HashMap::len)
    }
}

/// A piece of a picked file and whether that was the end. `at` and `len` as the renderer sent them.
pub fn read_piece(rec: &FileRec, at: &Value, len: &Value) -> HostResult<(Vec<u8>, bool)> {
    let bad = || err(BAD_INPUT, "at or len");
    let at = at.as_u64().ok_or_else(bad)?;
    let len = len.as_u64().filter(|n| *n >= 1 && *n <= READ_BYTES).ok_or_else(bad)?;
    let want = len.min(rec.size.saturating_sub(at));
    let mut buf = Vec::with_capacity(want as usize);
    if want > 0 {
        let gone = |_| err(BAD_HANDLE, "that file can no longer be read");
        let mut f = std::fs::File::open(&rec.path).map_err(gone)?;
        f.seek(SeekFrom::Start(at)).map_err(gone)?;
        f.take(want).read_to_end(&mut buf).map_err(gone)?;
    }
    let got = buf.len() as u64;
    Ok((buf, at.saturating_add(got) >= rec.size || got < want))
}
