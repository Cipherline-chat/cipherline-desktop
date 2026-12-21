//! Electron → Next same-device hand-over (Windows).
//!
//! The last Electron build writes `<Electron userData>/next-handover.json` as
//! the very last thing it does before quitting:
//!
//! ```text
//! { "v": 1, "createdAt": <ms>, "vaultSha256": "<hex of secure-store.json>" | null,
//!   "rows": [ { "k": "<kv key>", "o": "<userId>" | null, "b": "<base64 record>" } ] }
//! ```
//!
//! `rows` are the page's `kv_enc` IndexedDB records verbatim. They are already
//! AES-256-GCM ciphertext under the device master key (HKDF per account), and
//! nothing in them is bound to the page origin, so they are moved as-is:
//! nothing is decrypted or re-encrypted here.
//!
//! On its first run, Next adopts that export when its own profile is FRESH (no
//! `store.key`): it copies `secure-store.json` (hash checked against the export,
//! so a vault Electron was still writing is never taken), checks every entry
//! opens with Electron's master key, writes the page rows for the renderer to
//! restore, and only then writes its own `store.key`. That key write is the
//! commit point. A crash before it leaves the profile "fresh", and the next
//! launch simply adopts again. Electron's profile is never modified, except
//! that the export is renamed once it has been adopted, so it stays a full
//! rollback.

use crate::vault::{atomic_write, Vault};
use base64::Engine as _;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;

pub const EXPORT_FILE: &str = "next-handover.json";
/// In Next's profile: the page rows waiting for the renderer to restore them.
pub const PENDING_FILE: &str = "handover-kv.json";
/// In Next's profile: `{ state, at, rows, entries }`, for the host log / support.
pub const STATE_FILE: &str = "handover-state.json";
/// An export older than this is stale: Electron ran on after writing it (or it
/// was left behind by a failed attempt), so its vault hash will not match anyway.
pub const MAX_EXPORT_AGE_MS: u64 = 7 * 24 * 3600 * 1000;
const MAX_ROWS: usize = 20_000;
const MAX_KEY_LEN: usize = 512;
const MAX_RECORD_LEN: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub k: String,
    pub o: Option<String>,
    pub b: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Export {
    pub created_at: u64,
    pub vault_sha256: Option<[u8; 32]>,
    pub rows: Vec<Row>,
}

fn hex32(s: &str) -> Option<[u8; 32]> {
    if s.len() != 64 { return None; }
    let mut out = [0u8; 32];
    for (i, o) in out.iter_mut().enumerate() {
        *o = u8::from_str_radix(s.get(i * 2..i * 2 + 2)?, 16).ok()?;
    }
    Some(out)
}

/// Strict parse: anything malformed rejects the whole export (never a partial adopt).
pub fn parse_export(bytes: &[u8]) -> Result<Export, &'static str> {
    let v: Value = serde_json::from_slice(bytes).map_err(|_| "not_json")?;
    if v["v"].as_u64() != Some(1) { return Err("bad_version"); }
    let created_at = v["createdAt"].as_u64().ok_or("bad_created_at")?;
    let vault_sha256 = match &v["vaultSha256"] {
        Value::Null => None,
        Value::String(s) => Some(hex32(s).ok_or("bad_vault_hash")?),
        _ => return Err("bad_vault_hash"),
    };
    let rows_v = v["rows"].as_array().ok_or("bad_rows")?;
    if rows_v.len() > MAX_ROWS { return Err("too_many_rows"); }
    let mut rows = Vec::with_capacity(rows_v.len());
    let mut seen = std::collections::HashSet::new();
    for r in rows_v {
        let k = r["k"].as_str().filter(|k| !k.is_empty() && k.len() <= MAX_KEY_LEN).ok_or("bad_row_key")?;
        if !seen.insert(k.to_string()) { return Err("duplicate_row_key"); }
        let o = match &r["o"] {
            Value::Null => None,
            Value::String(s) if !s.is_empty() && s.len() <= 128 => Some(s.clone()),
            _ => return Err("bad_row_owner"),
        };
        let b64 = r["b"].as_str().ok_or("bad_row_record")?;
        if b64.len() > MAX_RECORD_LEN * 4 / 3 + 4 { return Err("row_too_large"); }
        let b = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|_| "bad_row_record")?;
        if b.is_empty() { return Err("bad_row_record"); }
        rows.push(Row { k: k.to_string(), o, b });
    }
    Ok(Export { created_at, vault_sha256, rows })
}

#[derive(Debug, PartialEq)]
pub enum Plan {
    /// Nothing to do; the reason goes to the host log.
    Skip(&'static str),
    Adopt(Export),
}

/// Pure decision. `next_has_key`: Next's profile already has a `store.key`.
pub fn plan(next_has_key: bool, export_bytes: Option<&[u8]>, now_ms: u64) -> Plan {
    if next_has_key { return Plan::Skip("next_profile_in_use"); }
    let Some(bytes) = export_bytes else { return Plan::Skip("no_export") };
    let ex = match parse_export(bytes) { Ok(e) => e, Err(r) => return Plan::Skip(r) };
    if ex.created_at > now_ms + 5 * 60_000 { return Plan::Skip("export_from_future"); }
    if now_ms.saturating_sub(ex.created_at) > MAX_EXPORT_AGE_MS { return Plan::Skip("export_stale"); }
    Plan::Adopt(ex)
}

#[derive(Debug, PartialEq)]
pub struct Adopted {
    pub vault_entries: usize,
    pub rows: usize,
    pub files: Carried,
}

/// Electron's own files beside the vault that the page names by file name, not by path:
/// the GIF library, My Emojis and custom entrance sounds (`cipherline-gifs/`, encrypted
/// blobs under the same device key), custom notification sounds (`custom-sounds/`), and
/// the window position. Copied, never moved: Electron's profile stays the rollback.
pub const CARRIED_DIRS: [&str; 2] = ["cipherline-gifs", "custom-sounds"];
pub const CARRIED_FILES: [&str; 1] = ["window-state.json"];
const MAX_CARRIED_FILES: usize = 50_000;
const MAX_CARRIED_DEPTH: usize = 4;

#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Carried {
    pub files: usize,
    pub bytes: u64,
    pub failed: usize,
}

fn copy_tree(src: &Path, dst: &Path, depth: usize, out: &mut Carried) {
    let Ok(rd) = std::fs::read_dir(src) else { return };
    if std::fs::create_dir_all(dst).is_err() {
        out.failed += 1;
        return;
    }
    for e in rd.flatten() {
        if out.files + out.failed >= MAX_CARRIED_FILES { return; }
        // symlink_metadata: a link or junction is never followed out of the profile.
        let Ok(md) = std::fs::symlink_metadata(e.path()) else { out.failed += 1; continue };
        let to = dst.join(e.file_name());
        if md.is_dir() {
            if depth < MAX_CARRIED_DEPTH { copy_tree(&e.path(), &to, depth + 1, out); }
        } else if md.is_file() {
            match std::fs::copy(e.path(), &to) {
                Ok(n) => { out.files += 1; out.bytes += n; }
                Err(_) => out.failed += 1,
            }
        }
    }
}

/// Copies [`CARRIED_DIRS`] and [`CARRIED_FILES`] from Electron's profile into Next's.
/// Best effort, and safe to repeat (a retry after a crash overwrites the same files).
pub fn carry_files(electron_profile: &Path, next_profile: &Path) -> Carried {
    let mut out = Carried::default();
    for d in CARRIED_DIRS {
        let src = electron_profile.join(d);
        if std::fs::symlink_metadata(&src).is_ok_and(|m| m.is_dir()) {
            copy_tree(&src, &next_profile.join(d), 0, &mut out);
        }
    }
    for f in CARRIED_FILES {
        let src = electron_profile.join(f);
        if std::fs::symlink_metadata(&src).is_ok_and(|m| m.is_file() && m.len() <= 64 * 1024) {
            match std::fs::copy(&src, next_profile.join(f)) {
                Ok(n) => { out.files += 1; out.bytes += n; }
                Err(_) => out.failed += 1,
            }
        }
    }
    out
}

/// What Next does when Electron left an export it could not adopt.
#[derive(Debug, PartialEq, Eq)]
pub enum OnFailure {
    /// Leave Next's profile untouched (no `store.key`), mark the export failed, start
    /// Electron again and quit. Electron's updater retries later (at most `MAX_ATTEMPTS`
    /// in electron/next-handover.ts), so the user keeps working on the data they have.
    BackToElectron,
    /// Nothing to go back to: open Next on a fresh profile (Electron's profile is kept).
    StartFresh,
}

/// The decision behind [`OnFailure`]. `electron_launchable`: Electron's exe is in its own
/// install folder and passed the signature check.
pub fn on_failure(electron_launchable: bool) -> OnFailure {
    if electron_launchable { OnFailure::BackToElectron } else { OnFailure::StartFresh }
}

/// Renames an export that could not be adopted, so neither app takes it again
/// (Electron writes a fresh one on its next attempt).
pub fn mark_export_failed(electron_profile: &Path, now_ms: u64) {
    let _ = std::fs::rename(electron_profile.join(EXPORT_FILE), electron_profile.join(format!("next-handover.failed-{now_ms}.json")));
}

/// Carries out an [`Plan::Adopt`]. `master` is Electron's device key (already
/// resolved from its `store.key`). `store_key` writes Next's own wrapped key;
/// it runs LAST and is the commit point.
pub fn adopt(
    ex: &Export,
    electron_profile: &Path,
    next_profile: &Path,
    master: &[u8; 32],
    now_ms: u64,
    store_key: impl FnOnce(&[u8; 32]) -> Result<(), String>,
) -> Result<Adopted, String> {
    // 1. The vault, exactly as the export saw it.
    let src = electron_profile.join("secure-store.json");
    let vault_bytes = match std::fs::read(&src) {
        Ok(b) => Some(b),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("vault_read: {e}")),
    };
    match (&vault_bytes, &ex.vault_sha256) {
        (Some(b), Some(want)) => {
            let got: [u8; 32] = Sha256::digest(b).into();
            if &got != want { return Err("vault_changed_since_export".into()); }
        }
        (None, None) => {}
        (Some(_), None) => return Err("vault_appeared_since_export".into()),
        (None, Some(_)) => return Err("vault_missing".into()),
    }
    std::fs::create_dir_all(next_profile).map_err(|e| format!("profile_dir: {e}"))?;
    let dst = next_profile.join("secure-store.json");
    let mut vault_entries = 0;
    if let Some(b) = &vault_bytes {
        // Every entry must open with this key, or the key is not the one that
        // wrote this vault: adopting would strand the identity.
        let probe_path = next_profile.join("secure-store.handover-probe.json");
        atomic_write(&probe_path, b).map_err(|e| format!("vault_write: {e}"))?;
        let probe = Vault::open(Some(probe_path.clone()), Some(*master)).map_err(|_| "vault_unparseable".to_string());
        let probe = match probe { Ok(p) => p, Err(e) => { let _ = std::fs::remove_file(&probe_path); return Err(e); } };
        if probe.opened_count() != probe.sealed_count() {
            let _ = std::fs::remove_file(&probe_path);
            return Err(format!("vault_key_mismatch: {}/{} entries open", probe.opened_count(), probe.sealed_count()));
        }
        vault_entries = probe.sealed_count();
        drop(probe);
        std::fs::rename(&probe_path, &dst).map_err(|e| format!("vault_place: {e}"))?;
    } else {
        let _ = std::fs::remove_file(&dst);
    }
    // 2. Electron's files the page names (GIFs, emojis, sounds, window position).
    let files = carry_files(electron_profile, next_profile);
    // 3. The page rows, for the renderer's first boot.
    let rows: Vec<Value> = ex.rows.iter()
        .map(|r| json!({ "k": r.k, "o": r.o, "b": base64::engine::general_purpose::STANDARD.encode(&r.b) }))
        .collect();
    atomic_write(&next_profile.join(PENDING_FILE), &serde_json::to_vec(&json!({ "v": 1, "rows": rows })).unwrap())
        .map_err(|e| format!("rows_write: {e}"))?;
    write_state(next_profile, "pending", now_ms, ex.rows.len(), vault_entries);
    // 4. Commit.
    store_key(master).map_err(|e| format!("key_write: {e}"))?;
    // Electron's export is spent: rename it so a later launch cannot adopt again.
    let _ = std::fs::rename(electron_profile.join(EXPORT_FILE), electron_profile.join(format!("next-handover.adopted-{now_ms}.json")));
    Ok(Adopted { vault_entries, rows: ex.rows.len(), files })
}

fn write_state(next_profile: &Path, state: &str, now_ms: u64, rows: usize, entries: usize) {
    let _ = atomic_write(&next_profile.join(STATE_FILE), &serde_json::to_vec(&json!({ "state": state, "at": now_ms, "rows": rows, "entries": entries })).unwrap());
}

/// The rows for the renderer (`handoverTake`), or null when none are pending.
pub fn take_pending(next_profile: &Path) -> Value {
    std::fs::read(next_profile.join(PENDING_FILE)).ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v.get("rows").cloned())
        .filter(Value::is_array)
        .unwrap_or(Value::Null)
}

/// The renderer reports the restore (`handoverDone`). On success the pending
/// rows are deleted; on failure they are kept so the next launch retries.
pub fn finish(next_profile: &Path, ok: bool, now_ms: u64) -> &'static str {
    let prev: Value = std::fs::read(next_profile.join(STATE_FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    let n = |k: &str| prev[k].as_u64().unwrap_or(0) as usize;
    if ok {
        let _ = std::fs::remove_file(next_profile.join(PENDING_FILE));
        write_state(next_profile, "done", now_ms, n("rows"), n("entries"));
        "done"
    } else {
        write_state(next_profile, "restore_failed", now_ms, n("rows"), n("entries"));
        "restore_failed"
    }
}

/// The hand-over state (`pending` / `done` / `restore_failed`), or None if this profile never adopted.
pub fn state(next_profile: &Path) -> Option<String> {
    std::fs::read(next_profile.join(STATE_FILE)).ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v["state"].as_str().map(str::to_string))
}

/// The folder names electron-builder's per-user one-click NSIS installs into under
/// `%LOCALAPPDATA%\Programs\`: the package name (`apps/desktop/package.json` `name`),
/// or the product name on installs that took that.
pub const ELECTRON_INSTALL_DIRS: [&str; 2] = ["desktop", "cipherline"];
const ELECTRON_UNINSTALLER: &str = "Uninstall Cipherline.exe";
const ELECTRON_EXE: &str = "Cipherline.exe";

/// The uninstaller an HKCU `…\Uninstall\*` entry `(DisplayName, UninstallString)`
/// names, when the entry is Electron's: `DisplayName = "Cipherline <version>"` and a
/// path ending in `Uninstall Cipherline.exe`. Says nothing about where it is.
fn electron_entry_exe<'a>(name: &str, cmd: &'a str) -> Option<&'a str> {
    let name_ok = name == "Cipherline" || name.strip_prefix("Cipherline ").is_some_and(|v| v.chars().next().is_some_and(|c| c.is_ascii_digit()));
    if !name_ok { return None; }
    let cmd = cmd.trim();
    let exe = if let Some(rest) = cmd.strip_prefix('"') { rest.split('"').next()? } else { cmd.split(" /").next()? };
    // By hand: a Windows path, checked the same way on every build host.
    let file = exe.rsplit(['\\', '/']).next()?;
    (file.eq_ignore_ascii_case(ELECTRON_UNINSTALLER) && exe.len() > file.len()).then_some(exe)
}

/// Whether `exe` is exactly `<local_appdata>\Programs\<Electron folder>\Uninstall
/// Cipherline.exe`. Compared part by part, so `..`, extra folders and look-alike
/// prefixes cannot pass.
pub fn is_electron_uninstall_path(exe: &str, local_appdata: &str) -> bool {
    let parts = |p: &str| p.split(['\\', '/']).map(str::to_lowercase).collect::<Vec<_>>();
    let base = parts(local_appdata.trim_end_matches(['\\', '/']));
    // A drive-letter base: an empty or relative one must never match anything.
    let drive = base.first().is_some_and(|d| d.len() == 2 && d.as_bytes()[0].is_ascii_alphabetic() && d.ends_with(':'));
    let exe = parts(exe);
    if !drive || base.len() < 2 || exe.len() != base.len() + 3 || exe[..base.len()] != base[..] { return false; }
    let rest = &exe[base.len()..];
    rest[0] == "programs" && ELECTRON_INSTALL_DIRS.contains(&rest[1].as_str()) && rest[2] == ELECTRON_UNINSTALLER.to_lowercase()
}

/// The Electron uninstaller that may be run: registered under Electron's name AND
/// sitting in its install folder under `%LOCALAPPDATA%\Programs\`. The registry is
/// writable by any program of this user, so the name alone proves nothing; the caller
/// also checks the file's signature.
pub fn pick_electron_uninstaller(entries: &[(String, String)], local_appdata: &str) -> Option<std::path::PathBuf> {
    entries.iter()
        .filter_map(|(name, cmd)| electron_entry_exe(name, cmd))
        .find(|exe| is_electron_uninstall_path(exe, local_appdata))
        .map(std::path::PathBuf::from)
}

/// Whether `exe` is exactly `<local_appdata>\Programs\<Electron folder>\Cipherline.exe`.
pub fn is_electron_exe_path(exe: &str, local_appdata: &str) -> bool {
    let base = local_appdata.trim_end_matches(['\\', '/']);
    let Some(dir) = exe.rsplit_once(['\\', '/']).filter(|(_, f)| f.eq_ignore_ascii_case(ELECTRON_EXE)).map(|(d, _)| d) else { return false };
    // Same folder rules as the uninstaller, which sits beside the exe.
    is_electron_uninstall_path(&format!("{dir}\\{ELECTRON_UNINSTALLER}"), base)
}

/// The exe a Windows `Run` value starts: the quoted first token, or everything before ` --`.
fn run_value_exe(cmd: &str) -> &str {
    let cmd = cmd.trim();
    if let Some(rest) = cmd.strip_prefix('"') { rest.split('"').next().unwrap_or("") } else { cmd.split(" --").next().unwrap_or(cmd).trim() }
}

/// Electron's "Start with Windows": the HKCU `Run` values `(name, command)` that start
/// Electron's exe from its install folder (Electron names the value after its app id, which
/// changed between builds, so it is found by target, not by name). Returns those value names
/// (for removal once Electron is uninstalled) and whether any of them is switched on.
/// `disabled`: value names that Task Manager / Settings → Startup turned off
/// (`StartupApproved\Run` data whose first byte is odd).
pub fn electron_autostart(run_values: &[(String, String)], disabled: &[String], local_appdata: &str) -> (Vec<String>, bool) {
    let names: Vec<String> = run_values.iter()
        .filter(|(_, cmd)| is_electron_exe_path(run_value_exe(cmd), local_appdata))
        .map(|(n, _)| n.clone())
        .collect();
    let on = names.iter().any(|n| !disabled.iter().any(|d| d.eq_ignore_ascii_case(n)));
    (names, on)
}

/// Whether Electron's Cipherline is still installed. Broader than
/// [`pick_electron_uninstaller`] on purpose: an install in an unusual folder still
/// counts (it is left alone, and keeps its links). `exists` answers for a file path.
pub fn electron_installed(entries: &[(String, String)], local_appdata: Option<&str>, exists: impl Fn(&str) -> bool) -> bool {
    let registered = entries.iter().filter_map(|(name, cmd)| electron_entry_exe(name, cmd)).any(&exists);
    registered || local_appdata.is_some_and(|base| {
        let base = base.trim_end_matches(['\\', '/']);
        ELECTRON_INSTALL_DIRS.iter().any(|d| exists(&format!(r"{base}\Programs\{d}\{ELECTRON_EXE}")))
    })
}

#[cfg(test)]
mod tests;
