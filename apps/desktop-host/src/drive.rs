//! Google Drive backup, ported from `electron/drive-api.ts`, `drive-query.ts`
//! and `driveTransfer.ts`, with no Tauri dependency so it runs under `cargo test`.
//!
//! The renderer never holds the Drive access token and never talks to
//! googleapis.com. It can ask the host for exactly these operations: find or
//! create the backup folder, look a backup up, stat one backup file, list or
//! delete backup files in the backup folder, and upload or download one backup
//! file. Each operation validates its input, the same way Electron does.
//! Drive's own `drive.file` scope is the first wall, and these checks are the
//! second: only `*.enc` files and only the app's own folder.
//!
//! The upload uses Drive's resumable protocol in 8 MiB pieces streamed from
//! disk, so one dropped connection resumes from what Drive has committed. It
//! updates an existing file in place: same file id, a new Drive revision. It
//! checks the result: the MD5 of the bytes read must equal the
//! `md5Checksum` Drive reports, or the upload fails.

use md5::{Digest, Md5};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

pub const DRIVE_FILES_URL: &str = "https://www.googleapis.com/drive/v3/files";
const UPLOAD_FILES_URL: &str = "https://www.googleapis.com/upload/drive/v3/files";
pub const FOLDER_MIME: &str = "application/vnd.google-apps.folder";
/// The folder the app creates and keeps its backups in.
pub const APP_BACKUP_FOLDER: &str = "Cipherline Backups";
/// How long a folder that passed verification is trusted without a re-check.
const FOLDER_VERIFY_TTL_MS: u64 = 60_000;
const MAX_DELETE_NAMES: usize = 1000;
const DEFAULT_FILE_BASE: &str = "cipherline-backup";
/// Largest backup file the app will move to or from Drive.
pub const MAX_DRIVE_BACKUP_BYTES: u64 = 8 * 1024 * 1024 * 1024;
/// Must be a multiple of 256 KiB.
pub const CHUNK_BYTES: u64 = 8 * 1024 * 1024;
const MAX_RETRIES: u32 = 6;
/// Cap on a JSON response body (Drive metadata is a few KiB).
const MAX_JSON_BYTES: u64 = 16 * 1024 * 1024;

// ── transport ────────────────────────────────────────────────────────────

pub struct Resp {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

pub struct StreamResp {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub reader: Box<dyn Read + Send>,
}

fn header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
}

impl Resp {
    pub fn header(&self, name: &str) -> Option<&str> {
        header(&self.headers, name)
    }
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
}

/// Every Drive request goes through this (a fake in tests). Redirects are never
/// followed by the transport: the one place that expects them (download) follows
/// them itself, after checking the host.
pub trait Http: Send + Sync {
    fn send(&self, method: &str, url: &str, headers: &[(&str, String)], body: Option<&[u8]>) -> Result<Resp, String>;
    fn open(&self, url: &str, headers: &[(&str, String)]) -> Result<StreamResp, String>;
}

/// The real transport: ureq over the platform TLS stack, no redirects.
pub struct UreqHttp(ureq::Agent);

impl UreqHttp {
    pub fn new() -> Self {
        UreqHttp(
            crate::net::agent_builder()
                .redirects(0)
                .timeout_connect(Duration::from_secs(20))
                .timeout_read(Duration::from_secs(120))
                .timeout_write(Duration::from_secs(120))
                .build(),
        )
    }
    fn exec(&self, method: &str, url: &str, headers: &[(&str, String)], body: Option<&[u8]>) -> Result<ureq::Response, String> {
        let mut r = self.0.request(method, url);
        for (k, v) in headers {
            r = r.set(k, v);
        }
        let res = match body {
            Some(b) => r.send_bytes(b),
            None => r.call(),
        };
        match res {
            Ok(res) | Err(ureq::Error::Status(_, res)) => Ok(res),
            Err(e) => Err(format!("Drive request failed: {}", e.kind())),
        }
    }
}

impl Default for UreqHttp {
    fn default() -> Self {
        Self::new()
    }
}

fn ureq_headers(res: &ureq::Response) -> Vec<(String, String)> {
    res.headers_names().into_iter().filter_map(|n| Some((n.clone(), res.header(&n)?.to_owned()))).collect()
}

impl Http for UreqHttp {
    fn send(&self, method: &str, url: &str, headers: &[(&str, String)], body: Option<&[u8]>) -> Result<Resp, String> {
        let res = self.exec(method, url, headers, body)?;
        let (status, headers) = (res.status(), ureq_headers(&res));
        let mut buf = Vec::new();
        res.into_reader().take(MAX_JSON_BYTES).read_to_end(&mut buf).map_err(|e| format!("Drive response failed: {e}"))?;
        Ok(Resp { status, headers, body: buf })
    }
    fn open(&self, url: &str, headers: &[(&str, String)]) -> Result<StreamResp, String> {
        let res = self.exec("GET", url, headers, None)?;
        Ok(StreamResp { status: res.status(), headers: ureq_headers(&res), reader: res.into_reader() })
    }
}

/// `request()`'s host check: HTTPS to Google's API hosts only (plus the content
/// host a download may be redirected to).
pub fn check_google_url(raw: &str, allow_content_host: bool) -> Result<url::Url, String> {
    let bad = || "Refusing to talk to a non-Google host".to_string();
    let u = url::Url::parse(raw).map_err(|_| bad())?;
    let host = u.host_str().unwrap_or("");
    let host_ok = host.ends_with(".googleapis.com") || (allow_content_host && host.ends_with(".googleusercontent.com"));
    if u.scheme() != "https" || !host_ok || !u.username().is_empty() || u.password().is_some() {
        return Err(bad());
    }
    Ok(u)
}

// ── validation (what a hostile renderer can send) ───────────────────────

fn forbidden_char(c: char) -> bool {
    (c as u32) < 0x20 || c == '\x7f' || c == '/' || c == '\\'
}
fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Drive ids are URL-safe tokens; nothing else is ever sent to Drive.
pub fn is_valid_drive_id(s: &str) -> bool {
    (1..=128).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
/// A plain `<name>.enc`: no separators, no control characters, no `..`.
pub fn is_valid_backup_file_name(s: &str) -> bool {
    let Some(stem) = s.strip_suffix(".enc") else { return false };
    (1..=200).contains(&utf16_len(stem)) && !s.chars().any(forbidden_char) && !s.contains("..")
}
fn is_valid_file_base(s: &str) -> bool {
    (1..=200).contains(&utf16_len(s)) && !s.chars().any(forbidden_char) && !s.contains("..")
}
fn id_arg(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| is_valid_drive_id(s))
}
fn name_arg(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| is_valid_backup_file_name(s))
}

/// `escapeDriveQueryLiteral`: `\` first, then `'`.
pub fn escape_query_literal(v: &str) -> String {
    v.replace('\\', "\\\\").replace('\'', "\\'")
}

/// JavaScript's `encodeURIComponent`.
pub fn encode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Milliseconds since the epoch for an RFC 3339 timestamp (`Date.parse`); 0 when unreadable.
pub fn parse_rfc3339_ms(s: &str) -> i64 {
    fn num(s: &str) -> Option<i64> {
        s.parse().ok()
    }
    let parse = || -> Option<i64> {
        let b = s.as_bytes();
        if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || !(b[10] == b'T' || b[10] == b't') || b[13] != b':' || b[16] != b':' {
            return None;
        }
        let (y, mo, d) = (num(&s[0..4])?, num(&s[5..7])?, num(&s[8..10])?);
        let (h, mi, se) = (num(&s[11..13])?, num(&s[14..16])?, num(&s[17..19])?);
        let mut rest = &s[19..];
        let mut ms = 0i64;
        if let Some(frac) = rest.strip_prefix('.') {
            let digits = frac.bytes().take_while(u8::is_ascii_digit).count();
            if digits == 0 {
                return None;
            }
            let f = &frac[..digits];
            ms = num(&format!("{:0<3}", &f[..f.len().min(3)]))?;
            rest = &frac[digits..];
        }
        let offset_min = match rest {
            "Z" | "z" => 0,
            r if r.len() == 6 && (r.starts_with('+') || r.starts_with('-')) && &r[3..4] == ":" => {
                let m = num(&r[1..3])? * 60 + num(&r[4..6])?;
                if r.starts_with('-') { -m } else { m }
            }
            _ => return None,
        };
        // days from civil (Howard Hinnant)
        let y2 = if mo <= 2 { y - 1 } else { y };
        let era = y2.div_euclid(400);
        let yoe = y2 - era * 400;
        let doy = (153 * (if mo > 2 { mo - 3 } else { mo + 9 }) + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        let days = era * 146_097 + doe - 719_468;
        Some(((days * 24 + h) * 60 + mi - offset_min) * 60_000 + se * 1000 + ms)
    };
    parse().unwrap_or(0)
}

// ── files ────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct DriveFile {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parents: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can_edit: Option<bool>,
}

impl DriveFile {
    /// `clean()`: only string fields, only valid parent ids.
    fn from_json(v: &Value) -> Option<DriveFile> {
        let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_owned);
        Some(DriveFile {
            id: s("id")?,
            name: s("name")?,
            modified_time: s("modifiedTime"),
            created_time: s("createdTime"),
            size: s("size"),
            parents: v.get("parents").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).filter(|p| is_valid_drive_id(p)).map(str::to_owned).collect()),
            can_edit: v.pointer("/capabilities/canEdit").and_then(Value::as_bool),
        })
    }
    fn backup_shaped(&self) -> bool {
        is_valid_drive_id(&self.id) && is_valid_backup_file_name(&self.name)
    }
    /// The folder-listing shape: no parents / canEdit.
    fn listing(self) -> DriveFile {
        DriveFile { parents: None, can_edit: None, ..self }
    }
    fn stamp(&self) -> i64 {
        self.modified_time.as_deref().filter(|s| !s.is_empty()).or(self.created_time.as_deref()).map(parse_rfc3339_ms).unwrap_or(0)
    }
    pub fn to_json(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }
}

/// The newest chunked-era manifest in a listing: the restore fallback when no
/// `<base>.enc` exists yet. Drive's `name contains` is a substring match, so this
/// re-filters on a real prefix and drops chunk files.
pub fn select_latest_manifest(files: &[DriveFile], base: &str) -> Option<DriveFile> {
    let mut best: Option<&DriveFile> = None;
    for f in files.iter().filter(|f| f.name.starts_with(base) && f.name.ends_with(".enc") && !f.name.starts_with("chunk-")) {
        if best.is_none_or(|b| f.stamp() > b.stamp()) {
            best = Some(f);
        }
    }
    best.cloned()
}

fn manifest_base(file_base: Option<&str>) -> String {
    let b = file_base.map(str::trim).filter(|b| !b.is_empty()).unwrap_or(DEFAULT_FILE_BASE);
    b.strip_suffix(".enc").unwrap_or(b).to_owned()
}

/// "This app no longer has access to this exact file/folder."
fn stale(status: u16) -> bool {
    status == 403 || status == 404
}

fn status_err(what: &str, status: u16) -> String {
    format!("{what}: {status}")
}

// ── the API ──────────────────────────────────────────────────────────────

pub struct DriveDeps {
    pub http: Box<dyn Http>,
    pub token: Box<dyn Fn() -> Result<String, String> + Send + Sync>,
    /// The backup-folder id this app last created or found (persisted by the host).
    pub get_trusted: Box<dyn Fn() -> Option<String> + Send + Sync>,
    pub set_trusted: Box<dyn Fn(&str) + Send + Sync>,
    pub now_ms: Box<dyn Fn() -> u64 + Send + Sync>,
    pub sleep: Box<dyn Fn(Duration) + Send + Sync>,
}

pub struct DriveApi {
    d: DriveDeps,
    verified: Mutex<HashMap<String, u64>>,
}

const LIST_FIELDS: &str = "files(id,name,modifiedTime,createdTime,size)";
const ANYWHERE_FIELDS: &str = "files(id,name,modifiedTime,createdTime,size,parents,capabilities/canEdit)";

impl DriveApi {
    pub fn new(d: DriveDeps) -> Self {
        DriveApi { d, verified: Mutex::new(HashMap::new()) }
    }

    fn auth(&self) -> Result<(&'static str, String), String> {
        Ok(("Authorization", format!("Bearer {}", (self.d.token)()?)))
    }

    fn raw(&self, method: &str, url: &str, extra: &[(&str, String)], body: Option<&[u8]>) -> Result<Resp, String> {
        check_google_url(url, false)?;
        let mut headers = vec![self.auth()?];
        headers.extend(extra.iter().cloned());
        self.d.http.send(method, url, &headers, body)
    }

    fn call(&self, method: &str, url: &str, json_body: Option<&Value>) -> Result<(u16, Value), String> {
        let body = json_body.map(|b| b.to_string().into_bytes());
        let extra: Vec<(&str, String)> = if body.is_some() { vec![("Content-Type", "application/json; charset=UTF-8".into())] } else { vec![] };
        let r = self.raw(method, url, &extra, body.as_deref())?;
        Ok((r.status, r.json()))
    }

    fn list_query(&self, q: &str, fields: &str, extra: &str) -> Result<Vec<Value>, String> {
        let url = format!("{DRIVE_FILES_URL}?q={}&fields={}&spaces=drive{extra}", encode_component(q), encode_component(fields));
        let (status, json) = self.call("GET", &url, None)?;
        if status != 200 {
            return Err(status_err("Drive query failed", status));
        }
        Ok(json.get("files").and_then(Value::as_array).cloned().unwrap_or_default())
    }

    // ── folder trust ─────────────────────────────────────────────────────

    /// Whether `id` is the app's own backup folder: a real, non-trashed folder
    /// that is EITHER the one recorded when the app created/found it (a rename
    /// in Drive is harmless) OR carries the app's folder name. 403/404 read as
    /// stale; any other failure propagates.
    fn is_app_folder(&self, id: &str) -> Result<bool, String> {
        if let Some(t) = self.verified.lock().unwrap().get(id) {
            if (self.d.now_ms)().saturating_sub(*t) < FOLDER_VERIFY_TTL_MS {
                return Ok(true);
            }
        }
        let (status, json) = self.call("GET", &format!("{DRIVE_FILES_URL}/{id}?fields={}", encode_component("id,name,mimeType,trashed")), None)?;
        if status == 200 {
            if json.is_null() || json.get("trashed") == Some(&Value::Bool(true)) || json.get("mimeType").and_then(Value::as_str) != Some(FOLDER_MIME) {
                return Ok(false);
            }
            let trusted = (self.d.get_trusted)();
            if json.get("name").and_then(Value::as_str) != Some(APP_BACKUP_FOLDER) && trusted.as_deref() != Some(id) {
                return Ok(false);
            }
            self.remember(id);
            return Ok(true);
        }
        if stale(status) {
            return Ok(false);
        }
        Err(status_err("Drive query failed", status))
    }

    fn remember(&self, id: &str) {
        self.verified.lock().unwrap().insert(id.to_owned(), (self.d.now_ms)());
        if (self.d.get_trusted)().as_deref() != Some(id) {
            (self.d.set_trusted)(id);
        }
    }

    fn assert_app_folder(&self, v: &Value) -> Result<String, String> {
        let id = id_arg(v).ok_or("Invalid Drive folder id")?;
        if !self.is_app_folder(id)? {
            return Err("Refusing to use a Drive folder that is not the Cipherline backup folder".into());
        }
        Ok(id.to_owned())
    }

    fn find_folder(&self) -> Result<Option<String>, String> {
        let files = self.list_query(
            &format!("mimeType='{FOLDER_MIME}' and name='{}' and trashed=false", escape_query_literal(APP_BACKUP_FOLDER)),
            "files(id,createdTime)",
            "&orderBy=createdTime&pageSize=10",
        )?;
        let id = files.iter().filter_map(|f| f.get("id").and_then(Value::as_str)).find(|i| is_valid_drive_id(i)).map(str::to_owned);
        if let Some(i) = &id {
            self.remember(i);
        }
        Ok(id)
    }

    fn create_folder(&self) -> Result<String, String> {
        // No `parents`: under drive.file the My Drive root is not addressable, and
        // leaving it out defaults to the root, which is always permitted.
        let (status, json) = self.call("POST", DRIVE_FILES_URL, Some(&json!({ "name": APP_BACKUP_FOLDER, "mimeType": FOLDER_MIME })))?;
        if status == 401 {
            return Err("Google Drive session expired — reconnect Drive and try again.".into());
        }
        if status != 200 && status != 201 {
            return Err(status_err("Drive folder create failed", status));
        }
        let id = json.get("id").and_then(Value::as_str).filter(|i| is_valid_drive_id(i)).ok_or("Drive folder create returned no id")?.to_owned();
        self.remember(&id);
        Ok(id)
    }

    pub fn ensure_folder(&self) -> Result<String, String> {
        match self.find_folder()? {
            Some(id) => Ok(id),
            None => self.create_folder(),
        }
    }

    /// A still-usable stored id as-is; no stored id → find (or with `create`,
    /// create) the app folder; a stored id that is gone, foreign or trashed → the
    /// app folder with `recovered: true`.
    pub fn resolve_folder(&self, stored: Option<&str>, create: bool) -> Result<Value, String> {
        let find_or_create = || if create { self.ensure_folder().map(Some) } else { self.find_folder() };
        let Some(stored) = stored.filter(|s| !s.is_empty()) else {
            return Ok(json!({ "folderId": find_or_create()?, "recovered": false }));
        };
        if is_valid_drive_id(stored) && self.is_app_folder(stored)? {
            return Ok(json!({ "folderId": stored, "recovered": false }));
        }
        Ok(json!({ "folderId": find_or_create()?, "recovered": true }))
    }

    // ── backup files ─────────────────────────────────────────────────────

    pub fn find_file(&self, folder: &Value, name: &Value) -> Result<Option<DriveFile>, String> {
        let folder = self.assert_app_folder(folder)?;
        let name = name_arg(name).ok_or("Invalid backup filename")?;
        let files = self.list_query(&format!("name='{}' and '{}' in parents and trashed=false", escape_query_literal(name), escape_query_literal(&folder)), LIST_FIELDS, "")?;
        Ok(files.iter().filter_map(DriveFile::from_json).find(DriveFile::backup_shaped).map(DriveFile::listing))
    }

    pub fn list_folder(&self, folder: &Value) -> Result<Vec<DriveFile>, String> {
        let folder = self.assert_app_folder(folder)?;
        let files = self.list_query(&format!("'{}' in parents and trashed=false", escape_query_literal(&folder)), LIST_FIELDS, "&pageSize=1000")?;
        Ok(files.iter().filter_map(DriveFile::from_json).filter(DriveFile::backup_shaped).map(DriveFile::listing).collect())
    }

    fn newest_first() -> String {
        format!("&orderBy={}", encode_component("modifiedTime desc"))
    }

    fn find_file_anywhere(&self, name: &str) -> Result<Option<DriveFile>, String> {
        if !is_valid_backup_file_name(name) {
            return Err("Invalid backup filename".into());
        }
        let files = self.list_query(
            &format!("name='{}' and mimeType!='{FOLDER_MIME}' and trashed=false", escape_query_literal(name)),
            ANYWHERE_FIELDS,
            &(Self::newest_first() + "&pageSize=10"),
        )?;
        Ok(files.iter().filter_map(DriveFile::from_json).find(|f| f.backup_shaped() && f.name == name))
    }

    fn find_backup_anywhere(&self, file_base: Option<&str>) -> Result<Option<DriveFile>, String> {
        let base = manifest_base(file_base);
        if let Some(f) = self.find_file_anywhere(&format!("{base}.enc"))? {
            return Ok(Some(f));
        }
        let files = self.list_query(
            &format!("name contains '{}' and mimeType!='{FOLDER_MIME}' and trashed=false", escape_query_literal(&base)),
            ANYWHERE_FIELDS,
            &(Self::newest_first() + "&pageSize=100"),
        )?;
        let shaped: Vec<DriveFile> = files.iter().filter_map(DriveFile::from_json).filter(DriveFile::backup_shaped).collect();
        Ok(select_latest_manifest(&shaped, &base))
    }

    fn find_backup_in_folder(&self, folder: &str, file_base: Option<&str>) -> Result<Option<DriveFile>, String> {
        let base = manifest_base(file_base);
        if let Some(f) = self.find_file(&json!(folder), &json!(format!("{base}.enc")))? {
            return Ok(Some(f));
        }
        Ok(select_latest_manifest(&self.list_folder(&json!(folder))?, &base))
    }

    /// The backup to restore or report on: in the (resolved) app folder, else
    /// anywhere the app can see.
    pub fn locate_backup(&self, stored: Option<&str>, file_base: Option<&str>) -> Result<Value, String> {
        if file_base.is_some_and(|b| !is_valid_file_base(b)) {
            return Err("Invalid backup filename".into());
        }
        let r = self.resolve_folder(stored, false)?;
        let folder = r["folderId"].as_str().map(str::to_owned);
        let in_folder = match &folder {
            Some(f) => self.find_backup_in_folder(f, file_base)?,
            None => None,
        };
        let found_in_folder = in_folder.is_some();
        let file = match in_folder {
            Some(f) => Some(f),
            None => self.find_backup_anywhere(file_base)?,
        };
        Ok(json!({ "file": file.map(|f| f.to_json()), "folderId": folder, "recovered": r["recovered"], "inFolder": found_in_folder }))
    }

    /// Where a backup run writes: the stored folder if it is still the app's;
    /// else an app-owned `<fileName>` the app may still edit in place; else the
    /// app folder (created if needed).
    pub fn resolve_backup_target(&self, stored: Option<&str>, file_name: &Value) -> Result<Value, String> {
        let name = name_arg(file_name).ok_or("Invalid backup filename")?;
        let stored = stored.filter(|s| !s.is_empty());
        if let Some(s) = stored.filter(|s| is_valid_drive_id(s)) {
            if self.is_app_folder(s)? {
                return Ok(json!({ "kind": "folder", "folderId": s, "recovered": false }));
            }
            if let Some(f) = self.find_file_anywhere(name)? {
                if f.can_edit != Some(false) {
                    return Ok(json!({ "kind": "file", "folderId": s, "file": f.to_json() }));
                }
            }
        }
        Ok(json!({ "kind": "folder", "folderId": self.ensure_folder()?, "recovered": stored.is_some() }))
    }

    /// Metadata for one file the renderer named by id, accepted only if it is a
    /// backup file. `None` = gone, not ours, or trashed.
    fn backup_file_meta(&self, file_id: &Value, expect_name: Option<&str>) -> Result<Option<(u64, Option<String>)>, String> {
        let id = id_arg(file_id).ok_or("Invalid Drive file id")?;
        let (status, json) = self.call("GET", &format!("{DRIVE_FILES_URL}/{id}?fields={}", encode_component("id,name,mimeType,trashed,size,modifiedTime")), None)?;
        if stale(status) {
            return Ok(None);
        }
        if status != 200 {
            return Err(status_err("Drive query failed", status));
        }
        if json.is_null() || json.get("trashed") == Some(&Value::Bool(true)) {
            return Ok(None);
        }
        let name = json.get("name").and_then(Value::as_str).unwrap_or("");
        if json.get("mimeType").and_then(Value::as_str) == Some(FOLDER_MIME) || !is_valid_backup_file_name(name) {
            return Err("Refusing to use a Drive file that is not a backup file".into());
        }
        if expect_name.is_some_and(|e| e != name) {
            return Err("Drive file name does not match the requested backup".into());
        }
        let size = json.get("size").and_then(Value::as_str).and_then(|s| s.parse().ok()).unwrap_or(0);
        Ok(Some((size, json.get("modifiedTime").and_then(Value::as_str).map(str::to_owned))))
    }

    pub fn stat_file(&self, file_id: &Value) -> Result<Value, String> {
        Ok(match self.backup_file_meta(file_id, None)? {
            Some((size, Some(m))) => json!({ "size": size, "modifiedTime": m }),
            Some((size, None)) => json!({ "size": size }),
            None => Value::Null,
        })
    }

    /// Delete named backup files from the app folder; `{ deleted, failed }`.
    pub fn delete_folder_files(&self, folder: &Value, names: &Value) -> Result<Value, String> {
        let names: Vec<&str> = match names.as_array() {
            Some(a) if a.len() <= MAX_DELETE_NAMES => a.iter().map(name_arg).collect::<Option<_>>().ok_or("Invalid backup filename list")?,
            _ => return Err("Invalid backup filename list".into()),
        };
        let files: Vec<DriveFile> = self.list_folder(folder)?.into_iter().filter(|f| names.contains(&f.name.as_str())).collect();
        let mut failed = 0;
        for f in &files {
            let ok = matches!(self.call("DELETE", &format!("{DRIVE_FILES_URL}/{}", f.id), None), Ok((s, _)) if (200..300).contains(&s));
            if !ok {
                failed += 1;
            }
        }
        Ok(json!({ "deleted": files.len() - failed, "failed": failed }))
    }

    /// The gate in front of a download: a real backup file with the expected name.
    pub fn check_download(&self, file_id: &Value, file_name: &Value) -> Result<u64, String> {
        let name = name_arg(file_name).ok_or("Invalid backup filename")?;
        match self.backup_file_meta(file_id, Some(name))? {
            Some((size, _)) => Ok(size),
            None => Err("Drive download failed: HTTP 404".into()),
        }
    }

    /// The gate in front of an upload: a new file needs the app folder; an
    /// in-place update needs an existing backup file (its folder is not consulted,
    /// so a legacy file in a folder the app can no longer see still works).
    pub fn check_upload(&self, folder: &Value, file_name: &Value, existing: &Value) -> Result<(), String> {
        name_arg(file_name).ok_or("Invalid backup filename")?;
        if !existing.is_null() {
            return match self.backup_file_meta(existing, None)? {
                Some(_) => Ok(()),
                None => Err("Drive upload could not start: HTTP 404".into()),
            };
        }
        self.assert_app_folder(folder).map(|_| ())
    }

    // ── transfer ─────────────────────────────────────────────────────────

    /// A non-trashed file by exact name inside `folder`.
    fn find_drive_file(&self, folder: &str, name: &str) -> Result<Option<String>, String> {
        let q = encode_component(&format!("name='{}' and '{}' in parents and trashed=false", escape_query_literal(name), escape_query_literal(folder)));
        let (status, json) = self.call("GET", &format!("{DRIVE_FILES_URL}?q={q}&fields=files(id,size,md5Checksum,modifiedTime)&spaces=drive"), None)?;
        if status != 200 {
            return Err(format!("Drive query failed: HTTP {status}"));
        }
        Ok(json.pointer("/files/0/id").and_then(Value::as_str).map(str::to_owned))
    }

    fn committed_offset(&self, session: &str, total: u64) -> Result<u64, String> {
        let r = self.raw("PUT", session, &[("Content-Range", format!("bytes */{total}"))], Some(&[]))?;
        match r.status {
            308 => Ok(parse_committed(r.header("range")).unwrap_or(0)),
            200 | 201 => Ok(total),
            404 | 410 => Err("Drive upload session expired — please run the backup again".into()),
            _ => Ok(0),
        }
    }

    fn backoff(&self, attempt: u32) {
        let mut j = [0u8; 2];
        rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut j);
        let ms = (1000u64 << attempt.min(5)).min(30_000) + u64::from(u16::from_le_bytes(j)) % 500;
        (self.d.sleep)(Duration::from_millis(ms));
    }

    /// Upload `path` as `file_name` into `folder`, replacing the content of an
    /// existing file of that name if there is one (or `existing`, by id). Returns
    /// Drive's record of the stored file once its checksum is verified.
    pub fn upload_resumable(&self, folder: &str, file_name: &str, path: &Path, existing: Option<&str>, progress: &dyn Fn(u64, u64)) -> Result<Value, String> {
        let total = std::fs::metadata(path).map_err(|e| e.to_string())?.len();
        if total == 0 {
            return Err("Refusing to upload an empty backup file".into());
        }
        if total > MAX_DRIVE_BACKUP_BYTES {
            return Err("Refusing to upload: backup file is larger than the supported maximum".into());
        }
        let existing = match existing {
            Some(id) => Some(id.to_owned()),
            None => self.find_drive_file(folder, file_name)?,
        };
        let (init_url, method, meta) = match &existing {
            Some(id) => (format!("{UPLOAD_FILES_URL}/{id}?uploadType=resumable&fields=id,size,md5Checksum"), "PATCH", json!({ "name": file_name })),
            None => (format!("{UPLOAD_FILES_URL}?uploadType=resumable&fields=id,size,md5Checksum"), "POST", json!({ "name": file_name, "parents": [folder] })),
        };
        let init = self.raw(
            method,
            &init_url,
            &[
                ("Content-Type", "application/json; charset=UTF-8".into()),
                ("X-Upload-Content-Type", "application/octet-stream".into()),
                ("X-Upload-Content-Length", total.to_string()),
            ],
            Some(meta.to_string().as_bytes()),
        )?;
        if init.status != 200 {
            return Err(format!("Drive upload could not start: HTTP {}", init.status));
        }
        let session = init.header("location").filter(|s| !s.is_empty()).ok_or("Drive upload session missing Location header")?.to_owned();
        check_google_url(&session, false)?;

        let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
        let mut md5 = Md5::new();
        let mut hashed = 0u64; // bytes already fed to md5 (never re-hashed on a resume)
        let mut fin: Option<Resp> = None;
        let mut offset = 0u64;
        let mut attempt = 0u32;
        while offset < total {
            let len = CHUNK_BYTES.min(total - offset);
            let mut chunk = vec![0u8; len as usize];
            use std::io::Seek;
            file.seek(std::io::SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
            file.read_exact(&mut chunk).map_err(|_| "Backup file changed while uploading".to_string())?;
            if offset + len > hashed {
                md5.update(&chunk[(hashed.saturating_sub(offset)) as usize..]);
                hashed = offset + len;
            }
            let res = self.raw("PUT", &session, &[("Content-Range", format!("bytes {offset}-{}/{total}", offset + len - 1))], Some(&chunk));
            let res = match res {
                Ok(r) => r,
                Err(e) => {
                    attempt += 1;
                    if attempt > MAX_RETRIES {
                        return Err(e);
                    }
                    self.backoff(attempt);
                    offset = self.committed_offset(&session, total)?;
                    continue;
                }
            };
            match res.status {
                308 => {
                    attempt = 0;
                    offset = parse_committed(res.header("range")).unwrap_or(offset + len);
                    progress(offset, total);
                }
                200 | 201 => {
                    progress(total, total);
                    fin = Some(res);
                    break;
                }
                404 | 410 => return Err("Drive upload session expired — please run the backup again".into()),
                s if s >= 500 || s == 429 => {
                    attempt += 1;
                    if attempt > MAX_RETRIES {
                        return Err(format!("Drive upload failed: HTTP {s}"));
                    }
                    self.backoff(attempt);
                    offset = self.committed_offset(&session, total)?;
                }
                s => return Err(format!("Drive upload failed: HTTP {s} {}", String::from_utf8_lossy(&res.body).chars().take(200).collect::<String>())),
            }
        }
        let fin = match fin {
            Some(r) => r,
            None => {
                // Every chunk was acknowledged with 308 but Drive never sent the final 200.
                let r = self.raw("PUT", &session, &[("Content-Range", format!("bytes */{total}"))], Some(&[]))?;
                if r.status != 200 && r.status != 201 {
                    return Err(format!("Drive upload did not complete: HTTP {}", r.status));
                }
                r
            }
        };
        let local = if hashed == total {
            hex(&md5.finalize())
        } else {
            // A resume skipped bytes never hashed here: hash the whole file again.
            let mut h = Md5::new();
            let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
            std::io::copy(&mut f, &mut h).map_err(|e| e.to_string())?;
            hex(&h.finalize())
        };
        verify_stored(&fin, total, &local)
    }

    /// Stream a Drive file's content to `dest`. A partial file is removed on failure.
    pub fn download_to_path(&self, file_id: &str, dest: &Path, max_bytes: u64, progress: &dyn Fn(u64, u64)) -> Result<u64, String> {
        let auth = self.auth()?;
        let mut url = format!("{DRIVE_FILES_URL}/{}?alt=media", encode_component(file_id));
        for _hop in 0..3 {
            let u = check_google_url(&url, true).map_err(|_| "Refusing to download from a non-Google host".to_string())?;
            let res = self.d.http.open(u.as_str(), std::slice::from_ref(&auth))?;
            if (300..400).contains(&res.status) {
                if let Some(loc) = header(&res.headers, "location") {
                    url = u.join(loc).map_err(|_| "Refusing to download from a non-Google host".to_string())?.to_string();
                    continue;
                }
            }
            if res.status != 200 {
                return Err(format!("Drive download failed: HTTP {}", res.status));
            }
            let declared: u64 = header(&res.headers, "content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
            if declared > max_bytes {
                return Err("Drive download refused: file is larger than the supported maximum".into());
            }
            let result = (|| -> Result<u64, String> {
                let mut out = std::fs::File::create(dest).map_err(|e| e.to_string())?;
                let mut reader = res.reader;
                let mut buf = vec![0u8; 256 * 1024];
                let mut done = 0u64;
                loop {
                    let n = reader.read(&mut buf).map_err(|e| format!("Drive download failed: {e}"))?;
                    if n == 0 {
                        break;
                    }
                    done += n as u64;
                    if done > max_bytes {
                        return Err("Drive download refused: file is larger than the supported maximum".into());
                    }
                    out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
                    progress(done, if declared > 0 { declared } else { done });
                }
                out.sync_all().map_err(|e| e.to_string())?;
                Ok(done)
            })();
            if result.is_err() {
                let _ = std::fs::remove_file(dest);
            }
            return result;
        }
        Err("Drive download: too many redirects".into())
    }
}

/// Bytes Drive has committed, from a 308's `Range: bytes=0-N`.
pub fn parse_committed(range: Option<&str>) -> Option<u64> {
    let r = range?;
    let i = r.find("bytes=0-")? + "bytes=0-".len();
    let digits: String = r[i..].chars().take_while(char::is_ascii_digit).collect();
    digits.parse::<u64>().ok().map(|n| n + 1)
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn verify_stored(fin: &Resp, total: u64, local_md5: &str) -> Result<Value, String> {
    let body = fin.json();
    let stored_size = match body.get("size") {
        Some(Value::String(s)) => s.parse::<i64>().unwrap_or(-1),
        Some(Value::Number(n)) => n.as_i64().unwrap_or(-1),
        _ => -1,
    };
    if stored_size != total as i64 {
        return Err(format!("Drive stored {stored_size} bytes but {total} were uploaded"));
    }
    let stored_md5 = body.get("md5Checksum").and_then(Value::as_str).unwrap_or("");
    if stored_md5.is_empty() || stored_md5.to_ascii_lowercase() != local_md5 {
        return Err("Drive reported a different checksum than the file that was uploaded".into());
    }
    let id = body.get("id").and_then(Value::as_str).unwrap_or("");
    Ok(json!({ "id": id, "size": total, "md5Checksum": stored_md5 }))
}

// ── OAuth helpers (pure) ─────────────────────────────────────────────────

pub const OAUTH_SCOPE: &str = "email https://www.googleapis.com/auth/drive.file";
const DRIVE_FILE_SCOPE: &str = "https://www.googleapis.com/auth/drive.file";

pub const DRIVE_ACCESS_NOT_GRANTED_MESSAGE: &str = "Google Drive access wasn\u{2019}t allowed. On Google\u{2019}s screen, tick the box that lets Cipherline see, edit, create and delete only the Drive files you use with it, then press Continue. Try connecting again.";

/// Google's consent screen shows each scope as an unchecked box, and Continue
/// with the Drive box unticked still returns a token (email only). Only a
/// PRESENT scope list that lacks drive.file counts as "not granted".
pub fn drive_access_was_granted(scope: &Value) -> bool {
    match scope.as_str() {
        Some(s) if !s.trim().is_empty() => s.split_whitespace().any(|x| x == DRIVE_FILE_SCOPE),
        _ => true,
    }
}

/// The page shown in the browser after the loopback redirect. `charset=utf-8`
/// is sent with it (Electron's mojibake fix).
pub fn callback_page(success: bool, heading: &str, body: &str) -> String {
    let icon = if success {
        r##"<svg width="56" height="56" viewBox="0 0 56 56" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="28" cy="28" r="27" fill="#0E8F7C" fill-opacity="0.18" stroke="#25E0C8" stroke-width="2"/><path d="M17 29L24.5 36.5L39.5 20.5" stroke="#25E0C8" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg>"##
    } else {
        r##"<svg width="56" height="56" viewBox="0 0 56 56" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="28" cy="28" r="27" fill="#B23A30" fill-opacity="0.18" stroke="#FF6B5E" stroke-width="2"/><path d="M20 20L36 36M36 20L20 36" stroke="#FF6B5E" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg>"##
    };
    format!(
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Cipherline</title><style>:root{{--abyss:#0B0F1E;--deep:#131A30;--surface:#1C2542;--border:#2A3558;--text:#F4F7FF;--muted:#A7B3D4}}*{{box-sizing:border-box}}html,body{{height:100%}}body{{margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:radial-gradient(circle at 50% 0%,var(--deep),var(--abyss));font-family:'Segoe UI',system-ui,-apple-system,'Nunito',sans-serif;color:var(--text)}}.card{{display:flex;flex-direction:column;align-items:center;text-align:center;gap:16px;padding:40px 44px;max-width:420px;background:var(--surface);border:1px solid var(--border);border-radius:16px;box-shadow:0 20px 60px rgba(0,0,0,.45)}}h1{{margin:0;font-size:20px;font-weight:700;line-height:1.35;letter-spacing:.01em}}p{{margin:0;font-size:14px;line-height:1.5;color:var(--muted)}}.brand{{margin-top:4px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);opacity:.7}}</style></head><body><div class="card">{icon}<h1>{heading}</h1><p>{body}</p><div class="brand">Cipherline</div></div></body></html>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::sync::Arc;

    const TOKEN: &str = "ya29.secret-access-token";

    #[derive(Clone, Default)]
    struct Node {
        id: String,
        name: String,
        mime: String,
        trashed: bool,
        parents: Vec<String>,
        size: Option<String>,
        created: Option<String>,
        modified: Option<String>,
        can_edit: Option<bool>,
    }

    fn folder(id: &str, name: &str) -> Node {
        Node { id: id.into(), name: name.into(), mime: FOLDER_MIME.into(), created: Some("2026-01-01T00:00:00Z".into()), ..Default::default() }
    }
    fn app_folder() -> Node {
        folder("app-folder-id", APP_BACKUP_FOLDER)
    }
    fn backup(id: &str, name: &str) -> Node {
        Node {
            id: id.into(),
            name: name.into(),
            mime: "application/octet-stream".into(),
            parents: vec!["app-folder-id".into()],
            size: Some("42".into()),
            modified: Some("2026-02-02T00:00:00Z".into()),
            created: Some("2026-02-01T00:00:00Z".into()),
            ..Default::default()
        }
    }

    /// (method, decoded url, Authorization, JSON body)
    type Call = (String, String, Option<String>, Option<Value>);

    #[derive(Default)]
    struct Inner {
        nodes: Mutex<BTreeMap<String, Node>>,
        calls: Mutex<Vec<Call>>,
        forced: Mutex<HashMap<String, u16>>,
        fail_all: Mutex<bool>,
        created: Mutex<u32>,
    }
    #[derive(Clone)]
    struct Fake(Arc<Inner>);

    fn pct_decode(s: &str) -> String {
        let b = s.as_bytes();
        let mut out = Vec::new();
        let mut i = 0;
        while i < b.len() {
            if b[i] == b'%' && i + 2 < b.len() {
                if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                    out.push(v);
                    i += 3;
                    continue;
                }
            }
            out.push(b[i]);
            i += 1;
        }
        String::from_utf8_lossy(&out).into_owned()
    }

    fn unq(s: &str) -> String {
        let mut out = String::new();
        let mut it = s.chars();
        while let Some(c) = it.next() {
            if c == '\\' {
                if let Some(n) = it.next() {
                    out.push(n);
                }
            } else {
                out.push(c);
            }
        }
        out
    }
    fn open_quote(s: &str) -> bool {
        let b = s.as_bytes();
        (0..b.len()).filter(|&i| b[i] == b'\'' && (i == 0 || b[i - 1] != b'\\')).count() % 2 == 1
    }
    fn matches(n: &Node, q: &str) -> bool {
        let mut joined: Vec<String> = vec![];
        for c in q.split(" and ") {
            if joined.last().is_some_and(|l| open_quote(l)) {
                let l = joined.last_mut().unwrap();
                l.push_str(" and ");
                l.push_str(c);
            } else {
                joined.push(c.to_owned());
            }
        }
        for c in &joined {
            let lit = |pre: &str, post: &str| c.strip_prefix(pre).and_then(|r| r.strip_suffix(post)).map(unq);
            if let Some(v) = lit("mimeType='", "'") {
                if n.mime != v { return false; }
            } else if let Some(v) = lit("mimeType!='", "'") {
                if n.mime == v { return false; }
            } else if let Some(v) = lit("name='", "'") {
                if n.name != v { return false; }
            } else if let Some(v) = lit("name contains '", "'") {
                if !n.name.contains(&v) { return false; }
            } else if let Some(v) = lit("'", "' in parents") {
                if !n.parents.contains(&v) { return false; }
            } else if c == "trashed=false" {
                if n.trashed { return false; }
            } else {
                panic!("fake drive: unsupported q clause: {c}");
            }
        }
        true
    }
    fn pick(n: &Node, fields: &str) -> Value {
        let mut o = serde_json::Map::new();
        for f in fields.split(',').map(str::trim) {
            let v = match f {
                "id" => json!(n.id),
                "name" => json!(n.name),
                "mimeType" => json!(n.mime),
                "trashed" => json!(n.trashed),
                "parents" if !n.parents.is_empty() => json!(n.parents),
                "size" => n.size.as_ref().map(|s| json!(s)).unwrap_or(Value::Null),
                "createdTime" => n.created.as_ref().map(|s| json!(s)).unwrap_or(Value::Null),
                "modifiedTime" => n.modified.as_ref().map(|s| json!(s)).unwrap_or(Value::Null),
                "capabilities/canEdit" => {
                    o.insert("capabilities".into(), json!({ "canEdit": n.can_edit.unwrap_or(true) }));
                    continue;
                }
                _ => continue,
            };
            if !v.is_null() {
                o.insert(f.into(), v);
            }
        }
        Value::Object(o)
    }
    fn reply(status: u16, body: Value) -> Resp {
        Resp { status, headers: vec![], body: body.to_string().into_bytes() }
    }

    impl Http for Fake {
        fn send(&self, method: &str, raw: &str, headers: &[(&str, String)], body: Option<&[u8]>) -> Result<Resp, String> {
            let auth = headers.iter().find(|(k, _)| *k == "Authorization").map(|(_, v)| v.clone());
            let jb: Option<Value> = body.filter(|b| !b.is_empty()).and_then(|b| serde_json::from_slice(b).ok());
            self.0.calls.lock().unwrap().push((method.into(), pct_decode(raw), auth, jb.clone()));
            if *self.0.fail_all.lock().unwrap() {
                return Err("network down".into());
            }
            let u = url::Url::parse(raw).unwrap();
            assert_eq!(u.host_str(), Some("www.googleapis.com"));
            assert!(u.path().starts_with("/drive/v3/files"), "unexpected endpoint {raw}");
            let rest = u.path()["/drive/v3/files".len()..].trim_start_matches('/').to_owned();
            let qp: HashMap<String, String> = u.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
            let mut nodes = self.0.nodes.lock().unwrap();
            if rest.is_empty() {
                if method == "GET" {
                    let q = qp.get("q").cloned().unwrap_or_default();
                    let fields = qp.get("fields").cloned().unwrap_or("files(id)".into());
                    let fields = fields.trim_start_matches("files(").trim_end_matches(')').to_owned();
                    let mut files: Vec<Node> = nodes.values().filter(|n| matches(n, &q)).cloned().collect();
                    match qp.get("orderBy").map(String::as_str) {
                        Some("createdTime") => files.sort_by(|a, b| a.created.cmp(&b.created)),
                        Some("modifiedTime desc") => files.sort_by(|a, b| b.modified.cmp(&a.modified)),
                        _ => {}
                    }
                    let page: usize = qp.get("pageSize").and_then(|p| p.parse().ok()).unwrap_or(100);
                    files.truncate(page);
                    return Ok(reply(200, json!({ "files": files.iter().map(|n| pick(n, &fields)).collect::<Vec<_>>() })));
                }
                if method == "POST" {
                    let mut c = self.0.created.lock().unwrap();
                    *c += 1;
                    let id = format!("created-folder-{c}");
                    let jb = jb.unwrap();
                    nodes.insert(id.clone(), Node { id: id.clone(), name: jb["name"].as_str().unwrap().into(), mime: jb["mimeType"].as_str().unwrap().into(), created: Some("2026-10-20T00:00:00Z".into()), ..Default::default() });
                    return Ok(reply(200, json!({ "id": id })));
                }
            }
            if let Some(s) = self.0.forced.lock().unwrap().get(&rest) {
                return Ok(reply(*s, json!({})));
            }
            let Some(n) = nodes.get(&rest).cloned() else { return Ok(reply(404, json!({}))) };
            match method {
                "GET" => Ok(reply(200, pick(&n, qp.get("fields").map(String::as_str).unwrap_or("id")))),
                "DELETE" => {
                    nodes.remove(&rest);
                    Ok(reply(204, json!({})))
                }
                m => panic!("fake drive: unsupported {m} {raw}"),
            }
        }
        fn open(&self, _url: &str, _h: &[(&str, String)]) -> Result<StreamResp, String> {
            Err("not in this fake".into())
        }
    }

    impl Fake {
        fn calls_matching(&self, needle: &str) -> Vec<Call> {
            self.0.calls.lock().unwrap().iter().filter(|c| format!("{} {}", c.0, c.1).contains(needle)).cloned().collect()
        }
        fn force(&self, id: &str, s: u16) {
            self.0.forced.lock().unwrap().insert(id.into(), s);
        }
        fn has(&self, id: &str) -> bool {
            self.0.nodes.lock().unwrap().contains_key(id)
        }
    }

    fn setup(seed: Vec<Node>, trusted: Option<&str>) -> (Fake, DriveApi, Arc<Mutex<Option<String>>>) {
        let fake = Fake(Arc::new(Inner::default()));
        for n in seed {
            fake.0.nodes.lock().unwrap().insert(n.id.clone(), n);
        }
        let t = Arc::new(Mutex::new(trusted.map(str::to_owned)));
        let (t1, t2) = (t.clone(), t.clone());
        let api = DriveApi::new(DriveDeps {
            http: Box::new(fake.clone()),
            token: Box::new(|| Ok(TOKEN.into())),
            get_trusted: Box::new(move || t1.lock().unwrap().clone()),
            set_trusted: Box::new(move |id| *t2.lock().unwrap() = Some(id.into())),
            now_ms: Box::new(|| 1_000_000),
            sleep: Box::new(|_| {}),
        });
        (fake, api, t)
    }
    fn s(v: &str) -> Value {
        json!(v)
    }

    #[test]
    fn validation_matches_electron() {
        for ok in ["abc", "A-b_9", &"x".repeat(128)] {
            assert!(is_valid_drive_id(ok), "{ok}");
        }
        for bad in ["", "../etc", "a/b", "a b", "a'b", "a?fields=x", &"x".repeat(129)] {
            assert!(!is_valid_drive_id(bad), "{bad}");
        }
        for ok in ["cipherline-backup.enc", "cipherline-backup-2026-01-02.enc", "it's mine.enc"] {
            assert!(is_valid_backup_file_name(ok), "{ok}");
        }
        let long = ".enc".repeat(80) + "x";
        for bad in ["", "a.txt", "a.enc/", "../a.enc", "a/../b.enc", "a\\b.enc", "a\nb.enc", long.as_str(), ".enc"] {
            assert!(!is_valid_backup_file_name(bad), "{bad:?}");
        }
        assert_eq!(escape_query_literal(r"a\'b"), r"a\\\'b");
        assert_eq!(encode_component("a b'(x)/é"), "a%20b'(x)%2F%C3%A9");
        assert_eq!(parse_rfc3339_ms("1970-01-01T00:00:01.5Z"), 1500);
        assert_eq!(parse_rfc3339_ms("2026-01-02T00:00:00Z") - parse_rfc3339_ms("2026-01-01T00:00:00Z"), 86_400_000);
        assert_eq!(parse_rfc3339_ms("2026-01-01T01:00:00+01:00"), parse_rfc3339_ms("2026-01-01T00:00:00Z"));
        assert_eq!(parse_committed(Some("bytes=0-8388607")), Some(8_388_608));
        assert!(check_google_url("https://www.googleapis.com/x", false).is_ok());
        assert!(check_google_url("https://evil.com/x", false).is_err());
        assert!(check_google_url("http://www.googleapis.com/x", false).is_err());
        assert!(check_google_url("https://googleapis.com.evil.com/x", false).is_err());
        assert!(check_google_url("https://doc-0.googleusercontent.com/x", false).is_err());
        assert!(check_google_url("https://doc-0.googleusercontent.com/x", true).is_ok());
    }

    #[test]
    fn resolve_folder_cases() {
        let (fake, api, _) = setup(vec![app_folder()], None);
        assert_eq!(api.resolve_folder(Some("app-folder-id"), true).unwrap(), json!({ "folderId": "app-folder-id", "recovered": false }));
        assert!(fake.calls_matching("mimeType=").is_empty() && fake.calls_matching("POST").is_empty());

        let (fake, api, t) = setup(vec![], None);
        assert_eq!(api.resolve_folder(None, true).unwrap(), json!({ "folderId": "created-folder-1", "recovered": false }));
        assert_eq!(fake.calls_matching("POST")[0].3, Some(json!({ "name": APP_BACKUP_FOLDER, "mimeType": FOLDER_MIME })));
        assert_eq!(t.lock().unwrap().as_deref(), Some("created-folder-1"));

        let (fake, api, _) = setup(vec![], None);
        assert_eq!(api.resolve_folder(None, false).unwrap(), json!({ "folderId": null, "recovered": false }));
        assert!(fake.calls_matching("POST").is_empty());

        let mut newer = app_folder();
        newer.id = "newer".into();
        newer.created = Some("2026-05-05T00:00:00Z".into());
        let mut older = app_folder();
        older.id = "older".into();
        let (fake, api, _) = setup(vec![newer, older], None);
        assert_eq!(api.resolve_folder(None, true).unwrap()["folderId"], "older");
        let search = &fake.calls_matching("mimeType=")[0].1;
        assert!(search.contains(&format!("name='{APP_BACKUP_FOLDER}'")) && search.contains("orderBy=createdTime"));

        for st in [403, 404] {
            let (fake, api, _) = setup(vec![app_folder()], None);
            fake.force("stale-folder", st);
            assert_eq!(api.resolve_folder(Some("stale-folder"), true).unwrap(), json!({ "folderId": "app-folder-id", "recovered": true }));
        }
        let (_, api, _) = setup(vec![], None);
        assert_eq!(api.resolve_folder(Some("gone"), true).unwrap(), json!({ "folderId": "created-folder-1", "recovered": true }));
        let (fake, api, _) = setup(vec![], None);
        assert_eq!(api.resolve_folder(Some("gone"), false).unwrap(), json!({ "folderId": null, "recovered": true }));
        assert!(fake.calls_matching("POST").is_empty());

        for st in [401, 500] {
            let (fake, api, _) = setup(vec![app_folder()], None);
            fake.force("app-folder-id", st);
            assert!(api.resolve_folder(Some("app-folder-id"), true).unwrap_err().contains(&st.to_string()));
        }
        let (fake, api, _) = setup(vec![app_folder()], None);
        *fake.0.fail_all.lock().unwrap() = true;
        assert_eq!(api.resolve_folder(Some("app-folder-id"), true).unwrap_err(), "network down");

        let mut binned = app_folder();
        binned.id = "binned".into();
        binned.trashed = true;
        let (_, api, _) = setup(vec![app_folder(), binned], None);
        assert_eq!(api.resolve_folder(Some("binned"), true).unwrap()["recovered"], true);

        let (_, api, _) = setup(vec![app_folder(), backup("a-file", "cipherline-backup.enc")], None);
        assert_eq!(api.resolve_folder(Some("a-file"), true).unwrap(), json!({ "folderId": "app-folder-id", "recovered": true }));
        let (_, api, _) = setup(vec![app_folder(), folder("photos", "Holiday photos")], None);
        assert_eq!(api.resolve_folder(Some("photos"), true).unwrap(), json!({ "folderId": "app-folder-id", "recovered": true }));
        let (fake, api, _) = setup(vec![folder("renamed", "My backups")], Some("renamed"));
        assert_eq!(api.resolve_folder(Some("renamed"), true).unwrap(), json!({ "folderId": "renamed", "recovered": false }));
        assert!(fake.calls_matching("mimeType=").is_empty());

        let (fake, api, _) = setup(vec![app_folder()], None);
        assert_eq!(api.resolve_folder(Some("../../drive/v3/about"), true).unwrap(), json!({ "folderId": "app-folder-id", "recovered": true }));
        assert!(fake.0.calls.lock().unwrap().iter().all(|c| !c.1.contains("about")));

        let (fake, api, _) = setup(vec![], None);
        api.resolve_folder(None, true).unwrap();
        for c in fake.0.calls.lock().unwrap().iter() {
            assert_eq!(c.2.as_deref(), Some(format!("Bearer {TOKEN}").as_str()));
            assert!(c.1.starts_with("https://www.googleapis.com/drive/v3/files"));
        }
    }

    #[test]
    fn backup_target_and_locate() {
        let mut legacy = backup("legacy-file", "cipherline-backup.enc");
        legacy.parents = vec!["users-own-folder".into()];
        let (_, api, _) = setup(vec![app_folder()], None);
        assert_eq!(api.resolve_backup_target(Some("app-folder-id"), &s("cipherline-backup.enc")).unwrap(), json!({ "kind": "folder", "folderId": "app-folder-id", "recovered": false }));

        let (fake, api, _) = setup(vec![legacy.clone()], None);
        fake.force("users-own-folder", 404);
        let t = api.resolve_backup_target(Some("users-own-folder"), &s("cipherline-backup.enc")).unwrap();
        assert_eq!((t["kind"].as_str(), t["folderId"].as_str(), t["file"]["id"].as_str()), (Some("file"), Some("users-own-folder"), Some("legacy-file")));
        assert!(fake.calls_matching("POST").is_empty());

        let mut no_edit = legacy.clone();
        no_edit.can_edit = Some(false);
        let (fake, api, _) = setup(vec![app_folder(), no_edit], None);
        fake.force("users-own-folder", 403);
        assert_eq!(api.resolve_backup_target(Some("users-own-folder"), &s("cipherline-backup.enc")).unwrap(), json!({ "kind": "folder", "folderId": "app-folder-id", "recovered": true }));

        let (_, api, _) = setup(vec![], None);
        assert_eq!(api.resolve_backup_target(None, &s("cipherline-backup.enc")).unwrap(), json!({ "kind": "folder", "folderId": "created-folder-1", "recovered": false }));
        let (_, api, _) = setup(vec![app_folder()], None);
        assert!(api.resolve_backup_target(Some("app-folder-id"), &s("../passwd")).unwrap_err().contains("filename"));
        assert!(api.resolve_backup_target(Some("app-folder-id"), &s("notes.txt")).unwrap_err().contains("filename"));

        // locate
        let (_, api, _) = setup(vec![app_folder(), backup("file-1", "cipherline-backup.enc")], None);
        let r = api.locate_backup(Some("app-folder-id"), Some("cipherline-backup")).unwrap();
        assert_eq!((r["inFolder"].as_bool(), r["file"]["id"].as_str(), r["recovered"].as_bool()), (Some(true), Some("file-1"), Some(false)));

        let mut old = backup("old", "cipherline-backup-2026-01-01.enc");
        old.modified = Some("2026-01-01T00:00:00Z".into());
        let mut new = backup("new", "cipherline-backup-2026-01-02.enc");
        new.modified = Some("2026-01-02T00:00:00Z".into());
        let mut chunk = backup("chunk", &format!("chunk-{}.enc", "a".repeat(64)));
        chunk.modified = Some("2026-09-09T00:00:00Z".into());
        let (_, api, _) = setup(vec![app_folder(), old, new, chunk], None);
        assert_eq!(api.locate_backup(Some("app-folder-id"), Some("cipherline-backup")).unwrap()["file"]["id"], "new");

        let mut lg = backup("legacy", "cipherline-backup.enc");
        lg.parents = vec!["users-own-folder".into()];
        let (fake, api, _) = setup(vec![lg], None);
        fake.force("users-own-folder", 404);
        let r = api.locate_backup(Some("users-own-folder"), Some("cipherline-backup")).unwrap();
        assert_eq!((r["folderId"].clone(), r["recovered"].clone(), r["inFolder"].clone()), (Value::Null, json!(true), json!(false)));
        assert_eq!(r["file"]["id"], "legacy");
        assert_eq!(r["file"]["parents"], json!(["users-own-folder"]));

        let (fake, api, _) = setup(vec![], None);
        assert_eq!(api.locate_backup(None, Some("cipherline-backup")).unwrap(), json!({ "file": null, "folderId": null, "recovered": false, "inFolder": false }));
        assert!(fake.calls_matching("POST").is_empty());

        let (fake, api, _) = setup(vec![app_folder()], None);
        fake.force("app-folder-id", 401);
        assert!(api.locate_backup(Some("app-folder-id"), None).unwrap_err().contains("401"));

        let (fake, api, _) = setup(vec![app_folder()], None);
        api.locate_backup(Some("app-folder-id"), Some("x' or trashed=true or name='")).unwrap();
        assert!(fake.calls_matching("name=")[0].1.contains(r"name='x\' or trashed=true or name=\'.enc'"));

        let (_, api, _) = setup(vec![app_folder()], None);
        assert!(api.locate_backup(Some("app-folder-id"), Some("../../x")).unwrap_err().contains("filename"));
        assert!(api.locate_backup(Some("app-folder-id"), Some("a/b")).unwrap_err().contains("filename"));

        let doc = Node { id: "doc".into(), name: "secrets.docx".into(), mime: "application/msword".into(), parents: vec!["app-folder-id".into()], ..Default::default() };
        let (_, api, _) = setup(vec![app_folder(), backup("ok", "cipherline-backup.enc"), doc], None);
        let names: Vec<String> = api.list_folder(&s("app-folder-id")).unwrap().into_iter().map(|f| f.name).collect();
        assert_eq!(names, vec!["cipherline-backup.enc"]);
    }

    #[test]
    fn stat_find_list_delete_and_gates() {
        let (_, api, _) = setup(vec![backup("file-1", "cipherline-backup.enc")], None);
        assert_eq!(api.stat_file(&s("file-1")).unwrap(), json!({ "size": 42, "modifiedTime": "2026-02-02T00:00:00Z" }));
        for st in [403, 404] {
            let (fake, api, _) = setup(vec![backup("file-1", "cipherline-backup.enc")], None);
            fake.force("file-1", st);
            assert_eq!(api.stat_file(&s("file-1")).unwrap(), Value::Null);
        }
        let mut tr = backup("file-1", "cipherline-backup.enc");
        tr.trashed = true;
        let (_, api, _) = setup(vec![tr], None);
        assert_eq!(api.stat_file(&s("file-1")).unwrap(), Value::Null);
        let pdf = Node { id: "doc".into(), name: "taxes.pdf".into(), mime: "application/pdf".into(), ..Default::default() };
        let (fake, api, _) = setup(vec![app_folder(), pdf], None);
        assert!(api.stat_file(&s("app-folder-id")).unwrap_err().contains("not a backup file"));
        assert!(api.stat_file(&s("doc")).unwrap_err().contains("not a backup file"));
        let before = fake.0.calls.lock().unwrap().len();
        assert!(api.stat_file(&s("../x")).unwrap_err().contains("Invalid Drive file id"));
        assert!(api.stat_file(&Value::Null).unwrap_err().contains("Invalid Drive file id"));
        assert_eq!(fake.0.calls.lock().unwrap().len(), before);

        let chunk_name = format!("chunk-{}.enc", "b".repeat(64));
        let mut foreign_file = backup("foreign-file", "important.enc");
        foreign_file.parents = vec!["foreign".into()];
        let seed = || vec![app_folder(), folder("foreign", "Taxes 2025"), backup("keep", "cipherline-backup.enc"), backup("chunk1", &chunk_name), foreign_file.clone()];
        let (_, api, _) = setup(seed(), None);
        assert_eq!(api.find_file(&s("app-folder-id"), &s("cipherline-backup.enc")).unwrap().unwrap().id, "keep");
        assert!(api.find_file(&s("app-folder-id"), &s("nope.enc")).unwrap().is_none());

        let (fake, api, _) = setup(seed(), None);
        assert!(api.find_file(&s("foreign"), &s("important.enc")).unwrap_err().contains("not the Cipherline backup folder"));
        assert!(api.list_folder(&s("foreign")).unwrap_err().contains("not the Cipherline backup folder"));
        assert!(api.delete_folder_files(&s("foreign"), &json!(["important.enc"])).unwrap_err().contains("not the Cipherline backup folder"));
        assert!(fake.calls_matching("DELETE").is_empty() && fake.calls_matching("in parents").is_empty() && fake.has("foreign-file"));
        assert!(api.list_folder(&s("keep")).unwrap_err().contains("not the Cipherline backup folder"));
        assert!(api.list_folder(&s("a/b")).unwrap_err().contains("Invalid Drive folder id"));
        assert!(api.list_folder(&Value::Null).unwrap_err().contains("Invalid Drive folder id"));

        let (fake, api, _) = setup(seed(), None);
        assert_eq!(api.delete_folder_files(&s("app-folder-id"), &json!([chunk_name, "important.enc"])).unwrap(), json!({ "deleted": 1, "failed": 0 }));
        assert!(!fake.has("chunk1") && fake.has("keep") && fake.has("foreign-file"));

        let (fake, api, _) = setup(seed(), None);
        for names in [json!(["../x.enc"]), json!(["notes.txt"]), json!("cipherline-backup.enc"), json!([5]), json!(vec!["a.enc"; 1001])] {
            assert!(api.delete_folder_files(&s("app-folder-id"), &names).unwrap_err().contains("Invalid backup filename list"));
        }
        assert!(fake.calls_matching("DELETE").is_empty());
        let (fake, api, _) = setup(seed(), None);
        fake.force("chunk1", 500);
        assert_eq!(api.delete_folder_files(&s("app-folder-id"), &json!([chunk_name])).unwrap(), json!({ "deleted": 0, "failed": 1 }));

        // download / upload gates
        let jpg = Node { id: "doc".into(), name: "photo.jpg".into(), mime: "image/jpeg".into(), ..Default::default() };
        let (_, api, _) = setup(vec![app_folder(), backup("file-1", "cipherline-backup.enc"), jpg], None);
        assert_eq!(api.check_download(&s("file-1"), &s("cipherline-backup.enc")).unwrap(), 42);
        assert!(api.check_download(&s("file-1"), &s("other.enc")).unwrap_err().contains("does not match"));
        assert!(api.check_download(&s("doc"), &s("photo.jpg")).unwrap_err().contains("Invalid backup filename"));
        assert!(api.check_download(&s("doc"), &s("cipherline-backup.enc")).unwrap_err().contains("not a backup file"));
        assert!(api.check_download(&s("app-folder-id"), &s("cipherline-backup.enc")).unwrap_err().contains("not a backup file"));
        assert!(api.check_download(&s("../x"), &s("cipherline-backup.enc")).unwrap_err().contains("Invalid Drive file id"));
        let (_, api, _) = setup(vec![], None);
        assert!(api.check_download(&s("nope"), &s("cipherline-backup.enc")).unwrap_err().contains("HTTP 404"));

        let (_, api, _) = setup(vec![app_folder(), folder("foreign", "Taxes")], None);
        assert!(api.check_upload(&s("app-folder-id"), &s("cipherline-backup.enc"), &Value::Null).is_ok());
        assert!(api.check_upload(&s("foreign"), &s("cipherline-backup.enc"), &Value::Null).unwrap_err().contains("not the Cipherline backup folder"));
        assert!(api.check_upload(&s("app-folder-id"), &s("evil.sh"), &Value::Null).unwrap_err().contains("Invalid backup filename"));
        let mut lg = backup("legacy", "cipherline-backup.enc");
        lg.parents = vec!["invisible-folder".into()];
        let cv = Node { id: "doc".into(), name: "cv.pdf".into(), mime: "application/pdf".into(), ..Default::default() };
        let (fake, api, _) = setup(vec![lg, cv], None);
        assert!(api.check_upload(&s("invisible-folder"), &s("cipherline-backup.enc"), &s("legacy")).is_ok());
        assert!(api.check_upload(&s("invisible-folder"), &s("cipherline-backup.enc"), &s("doc")).unwrap_err().contains("not a backup file"));
        fake.force("legacy", 403);
        assert!(api.check_upload(&s("invisible-folder"), &s("cipherline-backup.enc"), &s("legacy")).unwrap_err().contains("HTTP 404"));
    }

    #[test]
    fn select_latest_manifest_picks_newest_real_manifest() {
        let f = |id: &str, name: &str, m: &str| DriveFile { id: id.into(), name: name.into(), modified_time: Some(m.into()), ..Default::default() };
        let picked = select_latest_manifest(
            &[
                f("a", "cipherline-backup-2026-01-01.enc", "2026-01-01T00:00:00Z"),
                f("b", "cipherline-backup-2026-01-02.enc", "2026-01-02T00:00:00Z"),
                f("c", "chunk-abc.enc", "2026-09-01T00:00:00Z"),
                f("d", "other-2026-09-09.enc", "2026-09-09T00:00:00Z"),
            ],
            "cipherline-backup",
        );
        assert_eq!(picked.unwrap().id, "b");
        assert!(select_latest_manifest(&[], "cipherline-backup").is_none());
    }

    // ── resumable upload against a simulated session ─────────────────────

    #[derive(Default)]
    struct UpInner {
        stored: Mutex<Vec<u8>>,
        puts: Mutex<u32>,
        drop_put: Mutex<Option<u32>>, // fail this PUT number with a network error
        lie_md5: Mutex<bool>,
        existing: Mutex<Option<String>>,
        init: Mutex<Option<(String, String)>>,
    }
    #[derive(Clone)]
    struct Up(Arc<UpInner>);
    impl Http for Up {
        fn send(&self, method: &str, url: &str, headers: &[(&str, String)], body: Option<&[u8]>) -> Result<Resp, String> {
            let h = |n: &str| headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(n)).map(|(_, v)| v.clone());
            if url.starts_with(DRIVE_FILES_URL) {
                let files = match &*self.0.existing.lock().unwrap() {
                    Some(id) => json!([{ "id": id }]),
                    None => json!([]),
                };
                return Ok(reply(200, json!({ "files": files })));
            }
            if url.starts_with(UPLOAD_FILES_URL) {
                *self.0.init.lock().unwrap() = Some((method.into(), url.into()));
                return Ok(Resp { status: 200, headers: vec![("Location".into(), "https://www.googleapis.com/upload/session/xyz".into())], body: vec![] });
            }
            assert_eq!(method, "PUT");
            let range = h("Content-Range").unwrap();
            let total: u64 = range.rsplit('/').next().unwrap().parse().unwrap();
            let committed = self.0.stored.lock().unwrap().len() as u64;
            let partial = || Resp { status: 308, headers: if committed > 0 { vec![("Range".into(), format!("bytes=0-{}", committed - 1))] } else { vec![] }, body: vec![] };
            if range.starts_with("bytes */") {
                return Ok(if committed == total { done(&self.0) } else { partial() });
            }
            let n = {
                let mut p = self.0.puts.lock().unwrap();
                *p += 1;
                *p
            };
            let start: u64 = range["bytes ".len()..].split('-').next().unwrap().parse().unwrap();
            assert_eq!(start, committed, "client must resume from the committed offset");
            let body = body.unwrap();
            if *self.0.drop_put.lock().unwrap() == Some(n) {
                // Drive kept half of it, then the connection dropped.
                self.0.stored.lock().unwrap().extend_from_slice(&body[..body.len() / 2 / 262_144 * 262_144]);
                return Err("connection reset".into());
            }
            self.0.stored.lock().unwrap().extend_from_slice(body);
            let now = self.0.stored.lock().unwrap().len() as u64;
            Ok(if now == total { done(&self.0) } else { Resp { status: 308, headers: vec![("Range".into(), format!("bytes=0-{}", now - 1))], body: vec![] } })
        }
        fn open(&self, _: &str, _: &[(&str, String)]) -> Result<StreamResp, String> {
            unreachable!()
        }
    }
    fn done(i: &UpInner) -> Resp {
        let stored = i.stored.lock().unwrap();
        let mut md5 = hex(&Md5::digest(&*stored));
        if *i.lie_md5.lock().unwrap() {
            md5 = "0".repeat(32);
        }
        reply(200, json!({ "id": "file-up", "size": stored.len().to_string(), "md5Checksum": md5 }))
    }
    fn up_api(up: &Up) -> DriveApi {
        DriveApi::new(DriveDeps {
            http: Box::new(up.clone()),
            token: Box::new(|| Ok(TOKEN.into())),
            get_trusted: Box::new(|| None),
            set_trusted: Box::new(|_| {}),
            now_ms: Box::new(|| 0),
            sleep: Box::new(|_| {}),
        })
    }
    fn temp_file(len: usize) -> (std::path::PathBuf, Vec<u8>) {
        let data: Vec<u8> = (0..len).map(|i| (i * 31 % 251) as u8).collect();
        let p = std::env::temp_dir().join(format!("cl-drive-test-{}-{len}.enc", std::process::id()));
        std::fs::write(&p, &data).unwrap();
        (p, data)
    }

    #[test]
    fn resumable_upload_resumes_and_verifies() {
        let len = CHUNK_BYTES as usize * 2 + 12_345;
        let (p, data) = temp_file(len);
        let up = Up(Arc::new(UpInner::default()));
        *up.0.drop_put.lock().unwrap() = Some(2);
        let seen = Mutex::new(vec![]);
        let r = up_api(&up).upload_resumable("app-folder-id", "cipherline-backup.enc", &p, None, &|d, t| seen.lock().unwrap().push((d, t))).unwrap();
        assert_eq!(r, json!({ "id": "file-up", "size": len, "md5Checksum": hex(&Md5::digest(&data)) }));
        assert_eq!(*up.0.stored.lock().unwrap(), data, "Drive ended up with exactly the file");
        assert_eq!(up.0.init.lock().unwrap().as_ref().unwrap().0, "POST");
        let seen = seen.into_inner().unwrap();
        assert_eq!(*seen.last().unwrap(), (len as u64, len as u64));

        // An existing file of that name is updated in place (PATCH to its id).
        let up = Up(Arc::new(UpInner::default()));
        *up.0.existing.lock().unwrap() = Some("old-id".into());
        up_api(&up).upload_resumable("app-folder-id", "cipherline-backup.enc", &p, None, &|_, _| {}).unwrap();
        let (m, u) = up.0.init.lock().unwrap().clone().unwrap();
        assert_eq!(m, "PATCH");
        assert!(u.contains("/files/old-id?uploadType=resumable"));

        // A checksum Drive disagrees with is a failure, not a warning.
        let up = Up(Arc::new(UpInner::default()));
        *up.0.lie_md5.lock().unwrap() = true;
        let e = up_api(&up).upload_resumable("app-folder-id", "cipherline-backup.enc", &p, None, &|_, _| {}).unwrap_err();
        assert!(e.contains("different checksum"), "{e}");
        let _ = std::fs::remove_file(&p);

        let (empty, _) = temp_file(0);
        let up = Up(Arc::new(UpInner::default()));
        assert!(up_api(&up).upload_resumable("f", "a.enc", &empty, None, &|_, _| {}).unwrap_err().contains("empty"));
        let _ = std::fs::remove_file(&empty);
    }

    #[test]
    fn oauth_scope_check() {
        assert!(drive_access_was_granted(&json!("email https://www.googleapis.com/auth/drive.file openid")));
        assert!(!drive_access_was_granted(&json!("email openid https://www.googleapis.com/auth/userinfo.email")));
        assert!(drive_access_was_granted(&Value::Null));
        assert!(drive_access_was_granted(&json!("  ")));
        assert!(callback_page(true, "h", "b").contains("charset=\"utf-8\"") || callback_page(true, "h", "b").contains("<meta charset=\"utf-8\">"));
    }
}
