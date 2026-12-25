//! The `window.electronAPI` bridge, host side.
//!
//! One entry point, [`Engine::call`]: `(method, args[])` → JSON. The method
//! names ARE the electronAPI member names, so `shim/electron-api.js` is a thin
//! forwarder. Anything not matched below is an error ("not ported"), never a
//! silent no-op — the allow-list is this match statement.
//!
//! Every input is validated here (the renderer is not trusted — same rule as
//! the Electron main process): wrong types are rejected, never coerced.

use crate::account;
use crate::channels::{self, ChannelReplay, DecryptParams};
use crate::files::FsState;
use crate::winnative;
use crate::e2ee::{self, DevicePub, ReplaySet};
use crate::identity::{self, RotationOptions};
use crate::key_links;
use crate::server_key;
use crate::kv_crypto::{CipherRecord, KeyStatus, KvCrypto, PlainRecord};
use crate::vault::{Vault, VaultError};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use rand_core::{OsRng, RngCore};
use serde_json::{json, Value};
use zeroize::Zeroizing;
use std::path::PathBuf;

/// Keys the renderer may read/write directly (`electron/secure-store-policy.ts`).
pub const RENDERER_SECURE_KEYS: &[&str] = &["minimizeToTray", "startMinimized", "gameCustomGames", "gameIgnoredProcesses", "drive_backup_password"];
pub const AVATAR_KEY_PREFIX: &str = "avatar_key:";
pub const AVATAR_KEY_MAX_ENTRIES: usize = 5_000;

/// The file store, shared with the shell so file I/O runs outside the engine lock.
pub type SharedFs = std::sync::Arc<std::sync::Mutex<FsState>>;

pub fn shared_fs(fs: FsState) -> SharedFs {
    std::sync::Arc::new(std::sync::Mutex::new(fs))
}

/// The local-store sealing layer, shared with the shell so `secureKvSeal` runs under its own lock, not the engine's:
/// sealing a batch of records no longer holds up decrypts and key lookups. Lock order: engine, then kv (never back).
pub type SharedKv = std::sync::Arc<std::sync::Mutex<KvCrypto>>;

pub fn shared_kv(kv: KvCrypto) -> SharedKv {
    std::sync::Arc::new(std::sync::Mutex::new(kv))
}

/// `secureKvSeal` over its own lock; the engine's arm calls the same function, so the two cannot drift.
pub fn kv_seal_call(kv: &SharedKv, args: &[Value]) -> Value {
    let recs: Vec<PlainRecord> = arg(args, 0)
        .as_array()
        .map(|a| a.iter().filter_map(|r| serde_json::from_value(r.clone()).ok()).collect())
        .unwrap_or_default();
    let sealed = kv.lock().unwrap_or_else(|p| p.into_inner()).seal(&recs);
    let out: Vec<Value> = sealed.into_iter().map(|r| json!({ "k": r.k, "b": r.b.map(|b| B64.encode(b)) })).collect();
    json!(out)
}

pub struct Engine {
    pub vault: Vault,
    pub kv: SharedKv,
    pub replay: ReplaySet,
    pub channel_replay: ChannelReplay,
    pub profile: PathBuf,
    pub corruption_backup: Option<String>,
    pub device_name: String,
    pub app_version: String,
    pub now: fn() -> i64,
    /// Renderer file access state (confinement + chunk/backup sessions).
    pub fs: SharedFs,
    /// The device master key (recovery commitment). None = locked / keyless.
    pub master: Option<Zeroizing<[u8; 32]>>,
    /// The one in-flight QR link session (link-grant.ts `active`).
    pub link: Option<LinkSession>,
    /// Bot protocol v1, member side (src/app_crypto.rs): off until the renderer turns it on.
    pub apps: crate::app_crypto::AppCrypto,
}

pub struct LinkSession {
    pub link_id: String,
    pub ek_priv: Zeroizing<[u8; 32]>,
    pub ek_pub_b64: String,
}

/// `LINK_ID_PATTERN`.
pub fn is_link_id(s: &str) -> bool {
    s.len() == 22 && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn arg(args: &[Value], i: usize) -> &Value {
    args.get(i).unwrap_or(&Value::Null)
}
fn s<'a>(args: &'a [Value], i: usize, what: &str) -> Result<&'a str, String> {
    arg(args, i).as_str().ok_or_else(|| format!("{what} must be a string"))
}
fn opt_s(args: &[Value], i: usize) -> Option<&str> {
    arg(args, i).as_str()
}
fn int(args: &[Value], i: usize, what: &str) -> Result<i64, String> {
    arg(args, i).as_i64().ok_or_else(|| format!("{what} must be an integer"))
}
fn int_list(v: &Value) -> Option<Vec<i64>> {
    v.as_array().map(|a| a.iter().filter_map(Value::as_i64).collect())
}
fn is_uuid(s: &str) -> bool {
    channels::is_valid_channel_id(s)
}
fn re_key_b64(s: &str) -> bool {
    let body = s.strip_suffix('=').unwrap_or(s);
    body.len() == 43 && body.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'+' || c == b'/')
}
fn re_nonce_b64(s: &str) -> bool {
    s.len() == 16 && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'+' || c == b'/')
}
fn bytes(args: &[Value], i: usize, what: &str) -> Result<Vec<u8>, String> {
    B64.decode(arg(args, i).as_str().ok_or_else(|| format!("{what} must be bytes"))?).map_err(|_| format!("{what} must be bytes"))
}
fn b64v(b: &[u8]) -> Value {
    json!(B64.encode(b))
}
/// "Minimize to tray" and "Start minimized", as Electron's login-item.ts `resolveBoolPref`:
/// an explicit "true"/"false" wins; never chosen means ON (DEFAULT_MINIMIZE_TO_TRAY,
/// DEFAULT_START_MINIMIZED). A user moved over from Electron who never touched these keeps
/// closing to the tray instead of quitting (and missing messages).
pub fn pref(v: &Vault, k: &str) -> bool {
    v.get(k) != Some("false")
}
fn vault_err(e: VaultError) -> String {
    e.to_string()
}

/// Bridge methods that return raw bytes. Over `cl_bytes` they cross as an ArrayBuffer; over `cl_call` (older shim,
/// harness) as base64. Only the file store: no vault or key access here.
pub const FS_BYTE_METHODS: &[&str] = &["readFile", "backupReadRange", "readGifFile", "readCustomSound"];

pub fn fs_bytes(fs: &mut FsState, method: &str, args: &[Value]) -> Option<Result<Vec<u8>, String>> {
    let s = |i: usize, what: &str| s(args, i, what);
    Some(match method {
        "readFile" => s(0, "filePath").and_then(|p| fs.read_file(p)),
        "backupReadRange" => {
            let (off, len) = (arg(args, 1).as_u64(), arg(args, 2).as_u64());
            let (Some(off), Some(len)) = (off, len) else { return Some(Err("Invalid read range".into())) };
            s(0, "filePath").and_then(|p| fs.backup_read_range(p, off, len))
        }
        "readGifFile" => s(0, "id").and_then(|id| fs.read_gif(id)),
        "readCustomSound" => s(0, "file").and_then(|f| fs.read_sound(f)),
        _ => return None,
    })
}

/// Bridge methods that take one bytes argument, and its index. Over `cl_put` the bytes are the raw request body;
/// over `cl_call` they are base64 at that index.
pub const FS_PUT_METHODS: &[(&str, usize)] = &[
    ("writeFile", 1),
    ("writeBackupFile", 2),
    ("backupAppend", 1),
    ("backupWriteAt", 2),
    ("writeGifFile", 1),
    ("uploadCustomSound", 1),
    ("chunkEncryptWrite", 1),
];

/// The confined file store's methods (`files.rs`). They never touch the vault or keys, so the shell runs them under
/// the file store's own lock, NOT the engine lock: a big file read or backup write no longer holds up message
/// decrypts and key lookups (audit P1, 2026-12-10). `raw` = the bytes argument already decoded (`cl_put`).
/// `None` = not a file-store method.
pub fn fs_call(fs: &mut FsState, method: &str, args: &[Value], raw: Option<&[u8]>) -> Option<Result<Value, String>> {
    if let Some(r) = fs_bytes(fs, method, args) {
        return Some(r.map(|b| b64v(&b)));
    }
    let data = |args: &[Value], i: usize, what: &str| -> Result<Vec<u8>, String> {
        match raw {
            Some(b) => Ok(b.to_vec()),
            None => bytes(args, i, what),
        }
    };
    let r = (|| -> Result<Option<Value>, String> {
        Ok(Some(match method {
            "writeFile" => json!({ "ok": true, "size": fs.write_file(s(args, 0, "filePath")?, &data(args, 1, "data")?)? }),
            "readDir" => json!(fs.read_dir(s(args, 0, "dirPath")?)?),
            "deleteFile" => {
                fs.unlink(s(args, 0, "filePath")?)?;
                json!({ "ok": true })
            }
            "registerDir" => {
                let d = crate::files::normalize(std::path::Path::new(s(args, 0, "dirPath")?));
                json!({ "ok": fs.picked_dirs.iter().any(|p| crate::files::inside(p, &d) && crate::files::inside(&d, p)) })
            }
            "writeBackupFile" => {
                let (p, size) = fs.write_backup_file(s(args, 0, "dir")?, s(args, 1, "filename")?, &data(args, 2, "data")?)?;
                json!({ "ok": true, "path": p.display().to_string(), "size": size })
            }
            "backupStagingDir" => json!(fs.backup_staging_dir()?.display().to_string()),
            "backupBeginWrite" => {
                let mode = opt_s(args, 2).unwrap_or("fresh");
                let (id, size) = fs.backup_begin(s(args, 0, "dir")?, s(args, 1, "filename")?, mode)?;
                json!({ "sessionId": id, "size": size })
            }
            "backupAppend" => {
                fs.backup_append(s(args, 0, "sessionId")?, &data(args, 1, "data")?)?;
                Value::Null
            }
            "backupWriteAt" => {
                let off = arg(args, 1).as_u64().ok_or("write-at outside written range")?;
                fs.backup_write_at(s(args, 0, "sessionId")?, off, &data(args, 2, "data")?)?;
                Value::Null
            }
            "backupCommit" => {
                let (p, size) = fs.backup_commit(s(args, 0, "sessionId")?)?;
                json!({ "path": p.display().to_string(), "size": size })
            }
            "backupAbort" => {
                if let Some(id) = opt_s(args, 0) {
                    fs.backup_abort(id);
                }
                Value::Null
            }
            "backupStat" => match fs.backup_stat(s(args, 0, "filePath")?)? {
                Some((size, mtime)) => json!({ "size": size, "mtimeMs": mtime }),
                None => Value::Null,
            },
            "listGifFiles" => json!(fs.list_gifs()),
            "writeGifFile" => {
                fs.write_gif(s(args, 0, "id")?, &data(args, 1, "data")?)?;
                Value::Null
            }
            "listCustomSounds" => json!(fs.list_sounds()),
            "uploadCustomSound" => {
                let name = s(args, 0, "filename")?;
                let file = fs.upload_sound(name, &data(args, 1, "data")?)?;
                json!({ "name": std::path::Path::new(name).file_name().map(|n| n.to_string_lossy().to_string()), "file": file })
            }
            "deleteCustomSound" => json!({ "ok": fs.delete_sound(s(args, 0, "file")?) }),
            "chunkEncryptBegin" => json!({ "sessionId": fs.chunk_begin()? }),
            "chunkEncryptWrite" => {
                fs.chunk_write(s(args, 0, "sessionId")?, &data(args, 1, "chunk")?)?;
                Value::Null
            }
            "chunkEncryptEnd" => fs.chunk_end(s(args, 0, "sessionId")?)?,
            "chunkEncryptAbort" => {
                if let Some(id) = opt_s(args, 0) {
                    fs.chunk_abort(id);
                }
                Value::Null
            }
            _ => return Ok(None),
        }))
    })();
    r.transpose()
}

impl Engine {
    /// The file store (its own lock; taken after the engine lock, never before it).
    pub fn fs(&self) -> std::sync::MutexGuard<'_, FsState> {
        self.fs.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// The local-store sealing layer (its own lock; taken after the engine lock, never before it).
    pub fn kv(&self) -> std::sync::MutexGuard<'_, KvCrypto> {
        self.kv.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Re-key the kv layer with the vault's entry IVs (domain separation).
    fn kv_reserved(&mut self) {
        let ivs = self.vault.entry_ivs();
        let mut g = self.kv();
        let kv = std::mem::replace(&mut *g, KvCrypto::new(None, KeyStatus::Locked));
        *g = kv.with_reserved_ivs(ivs);
    }

    /// Records a folder the user picked in a dialog (persisted like Electron's `main_picked_dirs_v1`).
    pub fn admit_picked_dir(&mut self, p: &std::path::Path) {
        self.fs().admit_picked_dir(p);
        let json = self.fs().picked_dirs_json();
        let _ = self.vault.set(crate::files::PICKED_DIRS_STORE_KEY, &json);
    }

    /// First-run canary so a typed recovery key can always be checked against something.
    /// Read both replay ledgers if the launch deferred them (main.rs runs this right after the window is created, so
    /// it overlaps WebView2's own start; a decrypt that comes first loads them itself).
    pub fn warm_ledgers(&mut self) {
        self.replay.ensure_loaded(&self.vault);
        self.channel_replay.ensure_loaded(&self.vault);
    }

    pub fn ensure_canary(&mut self) {
        if self.master.is_some() && self.vault.sealed_count() == 0 {
            let _ = self.vault.set(account::VAULT_CANARY.0, account::VAULT_CANARY.1);
        }
    }

    /// SHELL ONLY (after a native confirm): the recovery key = the device master key, base64.
    pub fn reveal_recovery_key(&self) -> Option<String> {
        self.master.as_ref().map(|m| B64.encode(**m))
    }

    /// SHELL ONLY: adopt a typed recovery key if — and only if — the keystore is
    /// unusable ([`Self::needs_recovery`], `vault-reset-gate.ts`) and the key opens
    /// this device's vault. Returns the key for the shell to persist (DPAPI).
    pub fn recover_with_key(&mut self, key_b64: &str) -> Result<[u8; 32], &'static str> {
        if !self.needs_recovery() {
            return Err("healthy");
        }
        let raw = Zeroizing::new(B64.decode(key_b64.trim()).map_err(|_| "wrong-key")?);
        let key: [u8; 32] = raw.as_slice().try_into().map_err(|_| "wrong-key")?;
        let path = self.vault.path().map(|p| p.to_path_buf());
        let probe = Vault::open(path, Some(key)).map_err(|_| "unreadable")?;
        if probe.sealed_count() == 0 || probe.opened_count() < probe.sealed_count() {
            return Err("wrong-key");
        }
        *self.kv() = KvCrypto::new(Some(key), KeyStatus::Ok).with_reserved_ivs(probe.entry_ivs());
        self.replay = ReplaySet::load(&probe);
        self.channel_replay = ChannelReplay::load(&probe);
        self.vault = probe;
        self.master = Some(Zeroizing::new(key));
        self.corruption_backup = None; // resolved: the boot gate must not show the corrupt screen again
        Ok(key)
    }

    /// The keystore cannot be used: locked, or this launch's vault was corrupt and moved aside
    /// (the two boot screens that offer recovery / "start fresh").
    pub fn needs_recovery(&self) -> bool {
        self.kv().status() == KeyStatus::Locked || self.corruption_backup.is_some()
    }

    /// SHELL ONLY, through [`crate::vault_gate`] (status check + native confirm): erase the vault and
    /// re-key. `persist` stores the new master key; if it fails, nothing is destroyed. Refused while healthy.
    pub fn factory_reset(&mut self, persist: impl FnOnce(&std::path::Path, &[u8; 32]) -> Result<(), String>) -> Result<(), String> {
        if !self.needs_recovery() {
            return Err("the keystore is healthy".into());
        }
        let mut key = Zeroizing::new([0u8; 32]);
        OsRng.fill_bytes(key.as_mut());
        // No path = the vault file could not be read at start-up (boot_vault.rs): there is nothing safe to replace.
        let Some(file) = self.vault.path().map(|p| p.to_path_buf()) else { return Err("the vault file could not be read; restart and try again".into()) };
        let path = Some(file);
        // Set the old vault aside first, so it can be put back if the new key cannot be stored.
        let aside = match &path {
            Some(p) if p.exists() => {
                let a = p.with_extension("json.resetting");
                std::fs::rename(p, &a).map_err(|e| e.to_string())?;
                Some(a)
            }
            _ => None,
        };
        if let Err(e) = persist(&self.profile, &key) {
            if let (Some(a), Some(p)) = (&aside, &path) {
                let _ = std::fs::rename(a, p);
            }
            return Err(e);
        }
        if let Some(a) = aside {
            std::fs::remove_file(a).map_err(|e| e.to_string())?;
        }
        self.vault = Vault::open(path, Some(*key)).map_err(vault_err)?;
        *self.kv() = KvCrypto::new(Some(*key), KeyStatus::Ok);
        self.master = Some(key);
        self.replay = ReplaySet::default();
        // The old ledger's segment files were sealed under the old key and can never open: delete them with the
        // vault (security review R2), then start a fresh ledger.
        crate::channels::delete_replay_dir(&self.vault);
        self.channel_replay = ChannelReplay::load(&self.vault);
        self.fs().picked_dirs.clear();
        self.link = None;
        self.corruption_backup = None;
        // Never leave the new vault empty: a typed key must always have something to be checked against.
        self.ensure_canary();
        Ok(())
    }

    /// Electron's `KeyProtection` for the state this launch is really in.
    fn key_protection(&self) -> Value {
        let (platform, wrap) = if cfg!(target_os = "macos") { ("darwin", "keychain") } else if cfg!(windows) { ("win32", "dpapi") } else { ("linux", "") };
        let (level, reason, backend) = match (self.kv().status(), &self.master) {
            (KeyStatus::Ok, Some(_)) => ("os_keystore", None, Some(wrap).filter(|w| !w.is_empty())),
            // No OS keystore: records are stored unencrypted (dev runs only).
            (KeyStatus::Ok, None) => ("plaintext", Some("no_keystore"), None),
            _ => ("unknown", None, None),
        };
        // The notice cannot be acknowledged persistently here: a keyless vault refuses writes.
        json!({ "level": level, "reason": reason, "backend": backend, "platform": platform, "showNotice": level == "plaintext" })
    }

    /// Flush the replay ledgers (called on a timer and at quit).
    pub fn persist_ledgers(&mut self) {
        self.replay.persist(&mut self.vault);
        self.channel_replay.persist(&mut self.vault);
        // Anything written with `set_deferred` (avatar keys) lands here at the latest.
        if let Err(e) = self.vault.flush() {
            crate::hlog!("vault: deferred flush failed: {e}");
        }
    }

    /// The 2-second timer's version of [`persist_ledgers`](Self::persist_ledgers): everything is prepared under the
    /// engine lock, but the vault file write + fsync is handed back as a job to run AFTER the lock is released, so
    /// decrypts and sends never wait for the disk. Quit, restart and every other caller keep the synchronous version.
    pub fn persist_ledgers_take(&mut self) -> (Option<crate::replay_segments::SegJob>, Option<crate::vault::FlushJob>) {
        self.replay.persist(&mut self.vault);
        // Segment files first: the vault write that may drop the old ledger entry must not land before them.
        let seg = self.channel_replay.take_job(&mut self.vault);
        (seg, self.vault.take_flush())
    }

    /// The 32-byte channel key this device holds for (channel, epoch), or None.
    fn held_key(&self, channel: &str, epoch: i64) -> Option<Zeroizing<[u8; 32]>> {
        held_channel_key(&self.vault, channel, epoch)
    }

    /// main.ts `setChannelKey(..., kfpDate(rotatesAtIso))` for a key a link just opened. An unreadable stamp
    /// falls back to a week from now, like Electron. `set` is durable at once (the `whenDurable` wait is moot).
    fn install_opened_key(&mut self, channel: &str, epoch: i64, key: &[u8; 32], rotates_at: &Value, now: i64) -> Result<&'static str, String> {
        let ms = rotates_at.as_str().and_then(|s| identity::parse_iso_ms(s).or_else(|| channels::parse_loose_date(s))).unwrap_or(now + 7 * 86_400_000);
        channels::set_key(&mut self.vault, channel, epoch, &B64.encode(key), &identity::chrono_iso(ms), None)
    }

    pub fn call(&mut self, method: &str, args: &[Value]) -> Result<Value, String> {
        if let Some(r) = fs_call(&mut self.fs(), method, args, None) {
            return r;
        }
        let now = (self.now)();
        if let Some(r) = self.apps.call(&mut self.vault, now, method, args) {
            return r;
        }
        // In-chat apps (contract 7.3): sealing and opening need the channel key store and the identity key, so they run
        // here; every other `miniapps*` method is the shell's (src/miniapps_host.rs), off this lock.
        match method {
            "miniappsSeal" => return Ok(crate::miniapps::service::seal_call(args, |c, e| self.held_key(c, e), || identity::identity_signing_key(&self.vault).ok())),
            "miniappsOpen" => return Ok(crate::miniapps::service::open_call(args, |c, e| self.held_key(c, e))),
            "miniappsInbox" => {
                let signer = identity::identity_signing_key(&self.vault).ok();
                let prekeys = identity::spk_candidates(&self.vault).into_iter().map(|(_, k)| k).collect();
                return Ok(crate::miniapps::service::inbox_call(args, &mut self.vault, signer, prekeys, now));
            }
            "miniappsHelper" => {
                let signer = identity::identity_signing_key(&self.vault).ok();
                return Ok(crate::miniapps::service::helper_call(args, &mut self.vault, signer, &|v, c, e| held_channel_key(v, c, e), now));
            }
            _ => {}
        }
        Ok(match method {
            // ── host / app ────────────────────────────────────────────────
            "getDeviceName" => json!(self.device_name),
            "getUserDataPath" => json!(self.profile.display().to_string()),
            "getAppVersion" => json!(self.app_version),
            "getStartupFlags" => self.startup_flags(),
            "setStartupFlags" => self.set_startup_flags(arg(args, 0))?,
            "getProxySettings" => self.proxy_state(),
            "setProxySettings" => self.set_proxy(arg(args, 0))?,
            "testProxy" => self.test_proxy(),
            "getMinimizeToTray" => json!(pref(&self.vault, "minimizeToTray")),
            "getStartMinimized" => json!(pref(&self.vault, "startMinimized")),
            "setMinimizeToTray" | "setStartMinimized" => {
                let k = if method == "setMinimizeToTray" { "minimizeToTray" } else { "startMinimized" };
                let on = arg(args, 0).as_bool().ok_or("enabled must be a boolean")?;
                self.vault.set(k, if on { "true" } else { "false" }).map_err(vault_err)?;
                Value::Null
            }
            "getStartWithWindows" => json!(winnative::start_with_windows()),
            "getLoginItemState" => {
                let supported = cfg!(windows);
                json!({ "supported": supported, "enabled": winnative::start_with_windows(), "needsApproval": false })
            }
            "setStartWithWindows" => {
                let on = arg(args, 0).as_bool().ok_or("enabled must be a boolean")?;
                let exe = std::env::current_exe().map_err(|e| e.to_string())?;
                let supported = winnative::set_start_with_windows(on, &exe.display().to_string()).is_ok();
                json!({ "supported": supported, "enabled": winnative::start_with_windows(), "needsApproval": false })
            }
            "getSystemIdleTime" => json!(winnative::idle_seconds()),

            // ── QR device link (link-grant.ts) ─────────────────────────────
            "linkBegin" => {
                let link_id = opt_s(args, 0).unwrap_or("").to_owned();
                let (ek_priv, ek_pub_b64) = cl_crypto::link::new_link_keypair();
                let fingerprint = cl_crypto::link::link_fingerprint(&ek_pub_b64).map_err(|e| e.to_string())?;
                self.link = Some(LinkSession { link_id, ek_priv, ek_pub_b64: ek_pub_b64.clone() });
                json!({ "ekPubB64": ek_pub_b64, "fingerprint": fingerprint })
            }
            "linkBind" => {
                let id = s(args, 0, "linkId")?;
                let sess = self.link.as_mut().ok_or("[LinkGrant] no link session is in progress to bind")?;
                if !sess.link_id.is_empty() {
                    return Err("[LinkGrant] session already has a link id bound".into());
                }
                if !is_link_id(id) {
                    return Err("[LinkGrant] link id is not a well-formed session id".into());
                }
                sess.link_id = id.to_owned();
                Value::Null
            }
            "linkOpen" => {
                let env = s(args, 0, "envelopeB64")?;
                let id = s(args, 1, "linkId")?;
                let sess = self.link.take().ok_or("[LinkGrant] no link session is in progress")?; // discarded either way
                if sess.link_id != id {
                    return Err("[LinkGrant] link id does not match the session in progress".into());
                }
                let g = cl_crypto::link::open_link_grant(env, sess.ek_priv.as_ref(), &sess.ek_pub_b64, id).map_err(|e| format!("[LinkGrant] {e}"))?;
                let mut out = json!({ "type": "link_grant", "v": g.v, "link_id": g.link_id, "user_id": g.user_id,
                    "approved_by_device_id": g.approved_by_device_id, "approved_by_device_name": g.approved_by_device_name, "issued_at": "" });
                if let Some(c) = g.claim_secret { out["claim_secret"] = json!(c); }
                if let Some(t) = g.access_token { out["access_token"] = json!(t); }
                if let Some(t) = g.refresh_token { out["refresh_token"] = json!(t); }
                out
            }
            "linkSeal" => {
                let payload = arg(args, 0);
                let ek = s(args, 1, "ekPubB64")?;
                let id = s(args, 2, "linkId")?;
                if payload.get("type").and_then(Value::as_str) != Some("link_grant") || payload.get("v").and_then(Value::as_u64) != Some(2) || !payload.get("claim_secret").is_some_and(Value::is_string) {
                    return Err("[LinkGrant] only a v2 (claim-secret) grant may be sealed from this desktop".into());
                }
                if payload.get("link_id").and_then(Value::as_str) != Some(id) {
                    return Err("[LinkGrant] refusing to seal a grant for a different link session".into());
                }
                json!(cl_crypto::link::seal_raw(&payload.to_string(), ek, id).map_err(|e| format!("[LinkGrant] {e}"))?)
            }
            "linkEnd" => {
                self.link = None;
                Value::Null
            }

            // ── account proofs (no confirmation needed) ───────────────────
            "getRecoveryCommitment" => {
                let master = self.master.as_ref().map(|m| **m);
                account::recovery_commitment(&mut self.vault, master.as_ref(), s(args, 0, "userId")?, s(args, 1, "deviceId")?, int(args, 2, "ts")?, now).unwrap_or(Value::Null)
            }
            "proveRecoveryKey" => account::recovery_proof(s(args, 0, "typedKeyB64")?, s(args, 1, "userId")?, s(args, 2, "pendingDeviceId")?, s(args, 3, "pendingIdentityKeyB64")?, int(args, 4, "ts")?).unwrap_or(Value::Null),

            // ── secureLocalStore (kv) ─────────────────────────────────────
            "getLocalMasterKeyStatus" => json!({ "status": self.kv().status() }),
            "secureKvOpen" => {
                self.kv_reserved();
                let recs: Vec<CipherRecord> = arg(args, 0)
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(|r| {
                                Some(CipherRecord {
                                    k: r.get("k")?.as_str()?.to_owned(),
                                    o: match r.get("o") {
                                        None | Some(Value::Null) => None,
                                        Some(Value::String(o)) => Some(o.clone()),
                                        _ => return None,
                                    },
                                    b: B64.decode(r.get("b")?.as_str()?).ok()?,
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                serde_json::to_value(self.kv().open(&recs)).unwrap()
            }
            "secureKvSeal" => kv_seal_call(&self.kv, args),
            // ONE lock for both reads: a match scrutinee keeps every temporary guard alive to the end of the match, so
            // `(self.kv().status(), self.kv().derive_blob_cache_key())` locked the same std Mutex twice on one thread and
            // hung the engine (2026-12-12: the app froze at start, no avatars, the update never finished).
            "getBlobCacheKey" => {
                let (status, key) = {
                    let kv = self.kv();
                    (kv.status(), kv.derive_blob_cache_key())
                };
                match (status, key) {
                    (KeyStatus::Ok, Some(k)) => json!({ "status": "ok", "keyB64": B64.encode(*k) }),
                    (KeyStatus::Locked, _) => json!({ "status": "locked" }),
                    _ => json!({ "status": "absent" }),
                }
            }
            "getSecureStoreCorruption" => match &self.corruption_backup {
                Some(f) => json!({ "backupFileName": f }),
                None => Value::Null,
            },
            "getKeyProtection" => self.key_protection(),
            "ackKeyProtectionNotice" => json!(true),
            "getKeyringStatus" => json!({ "state": "not-applicable", "walletName": null, "firstRun": false, "degraded": false }),

            // ── SecureStore, renderer-allowed keys only ───────────────────
            "secureGetMany" => {
                let mut out = serde_json::Map::new();
                for k in arg(args, 0).as_array().into_iter().flatten().filter_map(Value::as_str) {
                    if RENDERER_SECURE_KEYS.contains(&k) {
                        out.insert(k.into(), self.vault.get(k).map(|v| json!(v)).unwrap_or(Value::Null));
                    }
                }
                Value::Object(out)
            }
            "secureReplaceMany" => {
                let Some(obj) = arg(args, 0).as_object() else { return Ok(json!(false)) };
                let vals: Vec<(String, String)> = obj
                    .iter()
                    .filter(|(k, _)| RENDERER_SECURE_KEYS.contains(&k.as_str()))
                    .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned())))
                    .collect();
                self.vault.batch(|v| vals.iter().try_for_each(|(k, x)| v.set(k, x))).map_err(vault_err)?.map_err(vault_err)?;
                json!(true)
            }
            "secureDeleteMany" => {
                let keys: Vec<String> = arg(args, 0)
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .filter(|k| RENDERER_SECURE_KEYS.contains(k))
                    .map(str::to_owned)
                    .collect();
                self.vault.batch(|v| keys.iter().try_for_each(|k| v.delete(k))).map_err(vault_err)?.map_err(vault_err)?;
                json!(true)
            }
            "getAvatarKey" => {
                let id = s(args, 0, "attachmentId")?;
                self.vault.get(&format!("{AVATAR_KEY_PREFIX}{id}")).and_then(|r| serde_json::from_str(r).ok()).unwrap_or(Value::Null)
            }
            "setAvatarKey" => json!(self.set_avatar_key(arg(args, 0), arg(args, 1), arg(args, 2))),
            "listAvatarKeys" => {
                let mut out = serde_json::Map::new();
                for k in self.vault.keys_with_prefix(AVATAR_KEY_PREFIX) {
                    if let Some(v) = self.vault.get(k).and_then(|r| serde_json::from_str::<Value>(r).ok()) {
                        out.insert(k[AVATAR_KEY_PREFIX.len()..].to_owned(), v);
                    }
                }
                Value::Object(out)
            }
            // ── identity / prekeys ────────────────────────────────────────
            "getLocalIdentity" => json!(identity::local_identity_pub(&self.vault)),
            "getIdentityPub" => {
                identity::ensure_identity(&mut self.vault, None, now).map_err(|e| e.to_string())?;
                json!(identity::local_identity_pub(&self.vault))
            }
            "ensureIdentityBundle" => {
                let device_id = s(args, 0, "deviceId")?;
                let unclaimed = int_list(arg(args, 1).get("unclaimedPrekeyIds").unwrap_or(&Value::Null));
                let (is_new, b) = identity::ensure_identity(&mut self.vault, unclaimed.as_deref(), now).map_err(|e| e.to_string())?;
                let mut out = serde_json::to_value(b).unwrap();
                out["device_id"] = json!(device_id);
                out["is_new"] = json!(is_new);
                out
            }
            "getLowestHeldOtpId" => json!(identity::lowest_held_otp_id(&self.vault)),
            "getRotationBundle" => {
                let o = arg(args, 0);
                let opts = RotationOptions {
                    rotate_spk: o.get("rotateSpk").and_then(Value::as_bool),
                    unclaimed_prekey_ids: o.get("unclaimedPrekeyIds").and_then(int_list),
                    retired_prekey_ids: o.get("retiredPrekeyIds").and_then(int_list),
                    otp_pool_low: o.get("otpPoolLow").and_then(Value::as_bool),
                };
                serde_json::to_value(identity::rotation_bundle(&mut self.vault, &opts, now).map_err(|e| e.to_string())?).unwrap()
            }
            "getDeviceRegisterProof" => {
                let user_id = s(args, 0, "userId")?;
                let ts = int(args, 1, "proofTs")?;
                if identity::ensure_identity(&mut self.vault, None, now).is_err() {
                    return Ok(Value::Null);
                }
                let Some(pub_b64) = identity::local_identity_pub(&self.vault) else { return Ok(Value::Null) };
                let msg = format!("cipherline-device-register:v1:{user_id}:{pub_b64}:{ts}");
                match identity::sign_identity_message(&self.vault, &msg) {
                    Some(sig) => json!({ "identityPub": pub_b64, "sig": sig }),
                    None => Value::Null,
                }
            }

            // ── DM envelopes ──────────────────────────────────────────────
            "encryptMessage" | "encryptMessageV2" => {
                let content = s(args, 0, "contentJson")?;
                let sender = s(args, 1, "senderUserId")?;
                let devices: Vec<DevicePub> = match arg(args, 2) {
                    Value::Array(_) => serde_json::from_value(arg(args, 2).clone()).map_err(|e| format!("crypto:encrypt-message-v2: bad device list: {e}"))?,
                    other => return Err(format!("crypto:encrypt-message-v2: devices must be an array, got {}", type_name(other))),
                };
                let cv = e2ee::validate_conversation_id(arg(args, 4))?;
                // I1(c): a channel or call key is never wrapped for an app (bot) device; the refused ids are simply
                // not in wrapped_device_ids, so callers address only the devices that really got it.
                let ids: Vec<&str> = devices.iter().map(|d| d.device_id.as_str()).collect();
                let (allowed, refused) = self.apps.refuse_key_wrap(content, &ids);
                if !refused.is_empty() && allowed.is_empty() {
                    return Err("[E2EE:APP_DEVICE_REFUSED] refusing to wrap a key for an app device".into());
                }
                let devices: Vec<DevicePub> = allowed.into_iter().map(|i| devices[i].clone()).collect();
                let r = e2ee::encrypt(&self.vault, content, sender, &devices, opt_s(args, 3), cv.as_deref())?;
                // v1 (`encryptMessage`) answers the envelope string, v2 the whole result: Electron's contract.
                if method == "encryptMessage" { json!(r.envelope_b64) } else { serde_json::to_value(r).unwrap() }
            }
            "decryptMessage" => {
                let env = s(args, 0, "ciphertextB64")?;
                let dev = s(args, 1, "myDeviceId")?;
                serde_json::to_value(e2ee::decrypt(&mut self.vault, &mut self.replay, env, dev)?).unwrap()
            }

            // ── channel keys + messages ───────────────────────────────────
            "encryptChannelMessage" => {
                let sender = arg(args, 2);
                let user = sender.get("user_id").and_then(Value::as_str).filter(|v| !v.is_empty() && v.len() <= 256);
                let device = sender.get("device_id").and_then(Value::as_str).filter(|v| !v.is_empty() && v.len() <= 256);
                serde_json::to_value(channels::encrypt(&self.vault, s(args, 0, "contentJson")?, s(args, 1, "channelId")?, user, device)?).unwrap()
            }
            "decryptChannelMessage" => {
                let p: DecryptParams = serde_json::from_value(arg(args, 0).clone()).map_err(|e| format!("[E2EE:CHANNEL_MALFORMED] {e}"))?;
                json!(channels::decrypt(&self.vault, &mut self.channel_replay, &p)?)
            }
            // A page of rows in ONE call (one IPC round trip, one lock hold), oldest first, each opened exactly as
            // `decryptChannelMessage` would. One bad row does not fail the others: `[{ok,value}|{ok:false,error}]`.
            "decryptChannelMessages" => {
                let rows = arg(args, 0).as_array().ok_or("[E2EE:CHANNEL_MALFORMED] rows must be an array")?;
                if rows.len() > 64 {
                    return Err("[E2EE:CHANNEL_MALFORMED] too many rows in one call".into());
                }
                let out: Vec<Value> = rows
                    .iter()
                    .map(|r| {
                        let res = serde_json::from_value::<DecryptParams>(r.clone())
                            .map_err(|e| format!("[E2EE:CHANNEL_MALFORMED] {e}"))
                            .and_then(|p| channels::decrypt(&self.vault, &mut self.channel_replay, &p));
                        match res {
                            Ok(v) => json!({ "ok": true, "value": v }),
                            Err(e) => json!({ "ok": false, "error": e }),
                        }
                    })
                    .collect();
                Value::Array(out)
            }
            "setChannelKey" => {
                let r = channels::set_key(&mut self.vault, s(args, 0, "channelId")?, int(args, 1, "epoch")?, s(args, 2, "keyB64")?, s(args, 3, "rotatesAt")?, opt_s(args, 4))?;
                json!(r)
            }
            "exportAllChannelKeys" => channels::export_all(&self.vault),
            "installTransferredChannelKeys" => channels::install_transferred(&mut self.vault, arg(args, 0))?,
            "getChannelKey" => json!(channels::get_key_b64(&self.vault, s(args, 0, "channelId")?, int(args, 1, "epoch")?)),
            "getLatestChannelEpoch" => json!(channels::latest_epoch(&self.vault, s(args, 0, "channelId")?)),
            "getLatestChannelEpochRotatesAt" => {
                let c = opt_s(args, 0).filter(|c| is_uuid(c));
                json!(c.and_then(|c| channels::latest_rotates_at(&self.vault, c)))
            }
            "listChannelEpochs" => json!(channels::list_epochs(&self.vault, s(args, 0, "channelId")?)),
            "getChannelKeyFingerprint" => json!(channels::fingerprint_of(&self.vault, s(args, 0, "channelId")?, int(args, 1, "epoch")?)),
            // ── key fast paths (electron/key-links.ts + the keylinks:* handlers in main.ts) ──
            // Locking and opening happen here so the page handles only locked bytes; an opened key must match
            // the server's fingerprint before it is installed, and an install never overwrites a different key.
            "makeHistoryLink" => {
                let (c, e) = (opt_s(args, 0), arg(args, 1).as_i64());
                match (c, e) {
                    (Some(c), Some(e)) if is_uuid(c) && key_links::valid_epoch(e) => {
                        match (self.held_key(c, e), self.held_key(c, e + 1)) {
                            (Some(o), Some(n)) => key_links::make_history_link(c, e, &o, &n, None).map_or(Value::Null, |l| json!(l)),
                            _ => Value::Null,
                        }
                    }
                    _ => Value::Null,
                }
            }
            "openHistoryLink" => {
                let (c, e, link, fp) = (opt_s(args, 0), arg(args, 1).as_i64(), opt_s(args, 2), opt_s(args, 3));
                match (c, e, link, fp) {
                    (Some(c), Some(e), Some(link), Some(fp)) if is_uuid(c) && key_links::valid_epoch(e) => {
                        let opened = self.held_key(c, e + 1).and_then(|n| key_links::open_history_link(c, e, &n, link, fp));
                        match opened {
                            Some(k) => json!(self.install_opened_key(c, e, &k, arg(args, 4), now)?),
                            None => json!("failed"),
                        }
                    }
                    _ => json!("failed"),
                }
            }
            "makeInviteCopy" => {
                let (secret, code, c, e) = (opt_s(args, 0), opt_s(args, 1), opt_s(args, 2), arg(args, 3).as_i64());
                match (secret, code, c, e) {
                    (Some(secret), Some(code), Some(c), Some(e)) if is_uuid(c) && key_links::valid_epoch(e) => match self.held_key(c, e) {
                        Some(k) => key_links::make_invite_copy(secret, code, c, e, &k, None).map_or(Value::Null, |l| json!(l)),
                        None => Value::Null,
                    },
                    _ => Value::Null,
                }
            }
            "openInviteCopy" => {
                let (secret, code, c, e) = (opt_s(args, 0), opt_s(args, 1), opt_s(args, 2), arg(args, 3).as_i64());
                let (copy, fp) = (opt_s(args, 4), opt_s(args, 5));
                match (secret, code, c, e, copy, fp) {
                    (Some(secret), Some(code), Some(c), Some(e), Some(copy), Some(fp)) if is_uuid(c) && key_links::valid_epoch(e) => {
                        match key_links::open_invite_copy(secret, code, c, e, copy, fp) {
                            Some(k) => json!(self.install_opened_key(c, e, &k, arg(args, 6), now)?),
                            None => json!("failed"),
                        }
                    }
                    _ => json!("failed"),
                }
            }
            "listChannelEpochFingerprints" => json!(channels::list_fingerprints(&self.vault, s(args, 0, "channelId")?)),
            "discardChannelKeyIfFingerprint" => {
                let (c, e, fp) = (opt_s(args, 0), arg(args, 1).as_i64(), opt_s(args, 2));
                match (c.filter(|c| is_uuid(c)), e.filter(|e| *e >= 1 && *e <= 9_007_199_254_740_991), fp.filter(|f| !f.is_empty() && f.len() <= 128)) {
                    (Some(c), Some(e), Some(fp)) => json!(channels::discard_if_fingerprint(&mut self.vault, c, e, fp)?),
                    _ => json!(false),
                }
            }
            "signRuleSet" => {
                if identity::ensure_identity(&mut self.vault, None, now).is_err() {
                    return Ok(Value::Null);
                }
                match opt_s(args, 0).and_then(|b| identity::sign_rule_set(&self.vault, b)) {
                    Some((identity_pub, sig)) => json!({ "identityPub": identity_pub, "sig": sig }),
                    None => Value::Null,
                }
            }
            "discardChannelKey" => {
                channels::discard(&mut self.vault, s(args, 0, "channelId")?, int(args, 1, "epoch")?)?;
                Value::Null
            }
            "rotateChannelKey" => {
                let at = arg(args, 1).as_i64();
                serde_json::to_value(channels::rotate(&mut self.vault, s(args, 0, "channelId")?, at, now)?).unwrap()
            }
            // ── server key (electron/server-key.ts; docs/plans/server-key-build.md) ──
            // The server key is the anchor channel's own key at one epoch, so these derive from keys this device holds.
            "serverKeyMint" => {
                let (sid, c, ac, ae) = (opt_s(args, 0), opt_s(args, 1), opt_s(args, 2), arg(args, 3).as_i64());
                let at = arg(args, 4);
                let at_ok = at.is_null() || at.as_i64().is_some_and(key_links::valid_epoch);
                match (sid, c, ac, ae) {
                    (Some(sid), Some(c), Some(ac), Some(ae)) if is_uuid(sid) && is_uuid(c) && is_uuid(ac) && key_links::valid_epoch(ae) && at_ok => {
                        match self.held_key(ac, ae) {
                            Some(anchor) => {
                                let r = channels::rotate_with(&mut self.vault, c, at.as_i64(), now, |e| server_key::derive_from_anchor(&anchor, sid, c, e));
                                r.ok().map_or(Value::Null, |r| serde_json::to_value(r).unwrap())
                            }
                            None => Value::Null,
                        }
                    }
                    _ => Value::Null,
                }
            }
            "serverKeyDeriveInstall" => {
                let (sid, c, e) = (opt_s(args, 0), opt_s(args, 1), arg(args, 2).as_i64());
                let (ac, ae, fp) = (opt_s(args, 3), arg(args, 4).as_i64(), opt_s(args, 5));
                match (sid, c, e, ac, ae, fp) {
                    (Some(sid), Some(c), Some(e), Some(ac), Some(ae), Some(fp))
                        if is_uuid(sid) && is_uuid(c) && is_uuid(ac) && !c.eq_ignore_ascii_case(ac) && key_links::valid_epoch(e) && key_links::valid_epoch(ae) =>
                    {
                        let derived = self.held_key(ac, ae).and_then(|a| server_key::derive_from_anchor(&a, sid, c, e).ok());
                        match derived {
                            Some(k) if key_links::fingerprint_of_key(k.as_ref()) == fp => json!(self.install_opened_key(c, e, &k, arg(args, 6), now)?),
                            _ => json!("failed"),
                        }
                    }
                    _ => json!("failed"),
                }
            }
            "newInviteSecret" => json!(server_key::new_invite_secret()),
            "makeInviteAnchor" => {
                let (secret, code, sid, ac, ae) = (opt_s(args, 0), opt_s(args, 1), opt_s(args, 2), opt_s(args, 3), arg(args, 4).as_i64());
                match (secret, code, sid, ac, ae) {
                    (Some(secret), Some(code), Some(sid), Some(ac), Some(ae)) if is_uuid(sid) && is_uuid(ac) && key_links::valid_epoch(ae) => match self.held_key(ac, ae) {
                        Some(a) => server_key::make_invite_anchor(secret, code, sid, ac, ae, &a, None).map_or(Value::Null, |l| json!(l)),
                        None => Value::Null,
                    },
                    _ => Value::Null,
                }
            }
            "openInviteAnchor" => {
                let (code, sid, ac, ae, locked) = (opt_s(args, 0), opt_s(args, 1), opt_s(args, 2), arg(args, 3).as_i64(), opt_s(args, 4));
                match (code, sid, ac, ae, locked) {
                    (Some(code), Some(sid), Some(ac), Some(ae), Some(locked)) if is_uuid(sid) && is_uuid(ac) && key_links::valid_epoch(ae) => self
                        .held_key(ac, ae)
                        .and_then(|a| server_key::open_invite_anchor(code, sid, ac, ae, &a, locked))
                        .map_or(Value::Null, |s| json!(s)),
                    _ => Value::Null,
                }
            }
            "setProtectedEpochs" => {
                let epochs = int_list(arg(args, 1)).ok_or("channel:set-protected-epochs: epochs must be an array")?;
                channels::set_protected_epochs(&mut self.vault, s(args, 0, "channelId")?, &epochs)?;
                Value::Null
            }

            _ => return Err(format!("[rust-host] electronAPI.{method} is not ported yet")),
        })
    }

    fn set_avatar_key(&mut self, id: &Value, key: &Value, nonce: &Value) -> bool {
        let (Some(id), Some(key), Some(nonce)) = (id.as_str(), key.as_str(), nonce.as_str()) else { return false };
        if !is_uuid(id) {
            return false;
        }
        let name = format!("{AVATAR_KEY_PREFIX}{id}");
        let existing = self.vault.get(&name).map(str::to_owned);
        if key.is_empty() && nonce.is_empty() {
            return existing.is_none() || self.vault.delete(&name).is_ok();
        }
        if !re_key_b64(key) || !re_nonce_b64(nonce) {
            return false;
        }
        let value = json!({ "keyB64": key, "nonceB64": nonce }).to_string();
        if existing.as_deref() == Some(value.as_str()) {
            return true;
        }
        if existing.is_none() && self.vault.keys_with_prefix(AVATAR_KEY_PREFIX).count() >= AVATAR_KEY_MAX_ENTRIES {
            return false;
        }
        // Deferred: written by the 2-second ledger flush (`persist_ledgers`) or at quit, so a restore that sets
        // thousands of these rewrites the vault file a few times, not once per avatar (audit P2, 2026-12-10).
        self.vault.set_deferred(&name, &value).is_ok()
    }

    fn proxy_password(&self) -> String {
        self.vault.get(crate::proxy::PASSWORD_KEY).unwrap_or("").to_owned()
    }
    fn proxy_state(&self) -> Value {
        crate::proxy::state_json(&crate::proxy::read_saved(&self.profile), !self.proxy_password().is_empty())
    }
    /// Validate, store the password in the vault (never the file, never returned), save the rest. Applies on the next launch.
    fn set_proxy(&mut self, patch: &Value) -> Result<Value, String> {
        let (cfg, password) = crate::proxy::validate(patch)?;
        if let Some(p) = password {
            if p.is_empty() {
                self.vault.delete(crate::proxy::PASSWORD_KEY).map_err(|e| e.to_string())?;
            } else {
                self.vault.set(crate::proxy::PASSWORD_KEY, &p).map_err(|e| e.to_string())?;
            }
            crate::proxy::note_password_changed();
        }
        if cfg.username.is_empty() && !self.proxy_password().is_empty() {
            self.vault.delete(crate::proxy::PASSWORD_KEY).map_err(|e| e.to_string())?;
        }
        crate::proxy::write_saved(&self.profile, &cfg)?;
        Ok(self.proxy_state())
    }
    /// One connection to the API host through the proxy as saved.
    fn test_proxy(&self) -> Value {
        let c = crate::proxy::read_saved(&self.profile);
        if !c.enabled {
            return json!({ "ok": false, "error": "Proxy is off" });
        }
        match crate::proxy::test(&c, &self.proxy_password(), "api.cipherline.chat") {
            Ok(()) => json!({ "ok": true }),
            Err(e) => json!({ "ok": false, "error": e }),
        }
    }

    fn startup_flags_path(&self) -> PathBuf {
        self.profile.join("startup-flags.json")
    }
    /// `readStartupFlagsFile` + `parseStartupFlags`: only known fields, defaults
    /// otherwise (gamingVideo / linuxHw* default ON).
    pub fn saved_startup_flags(&self) -> Value {
        let raw: Value = std::fs::read(self.startup_flags_path())
            .ok()
            .filter(|b| b.len() <= 4096)
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or(Value::Null);
        let b = |k: &str, d: bool| raw.get(k).and_then(Value::as_bool).unwrap_or(d);
        json!({
            "screenCapturer": raw.get("screenCapturer").and_then(Value::as_str).filter(|v| matches!(*v, "auto" | "dxgi" | "wgc")).unwrap_or("auto"),
            "captureLog": raw.get("captureLog") == Some(&json!(true)),
            "gamingVideo": b("gamingVideo", true),
            "linuxHwEncode": b("linuxHwEncode", true),
            "linuxHwDecode": b("linuxHwDecode", true),
        })
    }
    /// `startupFlagsState`: `saved` is what the next launch uses, `active` what this
    /// launch applied (the first read of this process). Nothing is env-overridden here,
    /// and the Linux hardware-video sections are absent on Windows.
    fn startup_flags(&self) -> Value {
        static ACTIVE: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
        let saved = self.saved_startup_flags();
        let active = ACTIVE.get_or_init(|| saved.clone()).clone();
        json!({
            "platform": "win32",
            "saved": saved,
            "active": active,
            "envOverride": { "screenCapturer": false, "captureLog": false, "linuxHwEncode": false, "linuxHwDecode": false },
            "linuxHwEncode": null,
            "linuxHwDecode": null,
        })
    }
    /// `validateStartupFlagsPatch`: an object of known keys with the right types, or an
    /// error (never silently dropped); then merged, written atomically, state returned.
    fn set_startup_flags(&mut self, patch: &Value) -> Result<Value, String> {
        let _ = self.startup_flags(); // pin `active` before the first write
        let p = patch.as_object().ok_or("startup flags: expected an object")?;
        let mut cur = self.saved_startup_flags();
        for (k, v) in p {
            let ok = match k.as_str() {
                "screenCapturer" => matches!(v.as_str(), Some("auto" | "dxgi" | "wgc")),
                "captureLog" | "gamingVideo" | "linuxHwEncode" | "linuxHwDecode" => v.is_boolean(),
                _ => return Err(format!("startup flags: unknown key {}", serde_json::to_string(k).unwrap_or_default().chars().take(40).collect::<String>())),
            };
            if !ok {
                return Err(format!("startup flags: bad {k}"));
            }
            cur[k] = v.clone();
        }
        crate::vault::atomic_write(&self.startup_flags_path(), format!("{}\n", serde_json::to_string_pretty(&cur).unwrap_or_default()).as_bytes()).map_err(|e| e.to_string())?;
        Ok(self.startup_flags())
    }
}

fn type_name(v: &Value) -> &'static str {
    match v {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn engine(seed: u8) -> Engine {
        let profile = std::env::temp_dir().join(format!("cl-bridge-{}-{seed}", std::process::id()));
        let _ = std::fs::remove_dir_all(&profile);
        std::fs::create_dir_all(&profile).unwrap();
        let vault = Vault::in_memory([seed; 32]);
        Engine {
            channel_replay: ChannelReplay::load(&vault),
            vault,
            kv: shared_kv(KvCrypto::new(Some([seed; 32]), KeyStatus::Ok)),
            replay: ReplaySet::default(),
            profile,
            corruption_backup: None,
            device_name: "TEST-PC".into(),
            app_version: "1.0.0".into(),
            now: || 1_763_000_000_000,
            fs: shared_fs(FsState::new(std::env::temp_dir().join(format!("cl-bridge-fs-{}-{seed}", std::process::id())), None)),
            master: Some(Zeroizing::new([seed; 32])),
            link: None,
            apps: Default::default(),
        }
    }

    #[test]
    fn tray_prefs_default_on_like_electron_until_chosen() {
        let mut e = engine(32);
        // Never chosen (a fresh install, or an Electron user who never opened the toggle): on.
        assert_eq!(e.call("getMinimizeToTray", &[]).unwrap(), json!(true));
        assert_eq!(e.call("getStartMinimized", &[]).unwrap(), json!(true));
        // An explicit choice wins, both ways.
        e.call("setMinimizeToTray", &[json!(false)]).unwrap();
        e.call("setStartMinimized", &[json!(false)]).unwrap();
        assert_eq!(e.call("getMinimizeToTray", &[]).unwrap(), json!(false));
        assert_eq!(e.call("getStartMinimized", &[]).unwrap(), json!(false));
        assert!(!pref(&e.vault, "minimizeToTray"));
        e.call("setMinimizeToTray", &[json!(true)]).unwrap();
        assert!(pref(&e.vault, "minimizeToTray"));
    }

    #[test]
    fn file_store_methods_answer_the_same_raw_or_base64() {
        let mut e = engine(31);
        // GIF store: write with base64 through Engine::call, read raw; write raw, read base64.
        let gif = vec![0x47u8, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0];
        e.call("writeGifFile", &[json!("g1"), json!(B64.encode(&gif))]).unwrap();
        assert_eq!(fs_bytes(&mut e.fs(), "readGifFile", &[json!("g1")]).unwrap().unwrap(), gif);
        let other = vec![0x47u8, 0x49, 0x46, 0x38, 0x39, 0x61, 2, 0, 2, 0, 0, 0, 0];
        assert_eq!(fs_call(&mut e.fs(), "writeGifFile", &[json!("g2"), Value::Null], Some(&other)).unwrap().unwrap(), Value::Null);
        assert_eq!(e.call("readGifFile", &[json!("g2")]).unwrap(), json!(B64.encode(&other)));
        // Chunk encryption: raw chunks give the same result shape as base64 ones.
        let id = e.call("chunkEncryptBegin", &[]).unwrap()["sessionId"].as_str().unwrap().to_owned();
        fs_call(&mut e.fs(), "chunkEncryptWrite", &[json!(id), Value::Null], Some(b"hello ")).unwrap().unwrap();
        e.call("chunkEncryptWrite", &[json!(id), json!(B64.encode(b"world"))]).unwrap();
        assert!(e.call("chunkEncryptEnd", &[json!(id)]).unwrap().is_object());
    }

    #[test]
    fn every_listed_byte_method_is_a_file_store_method() {
        let e = engine(32);
        for m in FS_BYTE_METHODS {
            assert!(fs_bytes(&mut e.fs(), m, &[]).is_some(), "{m}");
            assert!(fs_call(&mut e.fs(), m, &[], None).is_some(), "{m}");
        }
        for (m, _) in FS_PUT_METHODS {
            assert!(fs_call(&mut e.fs(), m, &[], Some(b"x")).is_some(), "{m}");
        }
        // Vault, key and crypto methods never take the file-store path.
        for m in ["decryptMessage", "setAvatarKey", "secureGetMany", "getChannelKey", "linkBegin", "getAppVersion"] {
            assert!(fs_call(&mut e.fs(), m, &[], None).is_none(), "{m}");
            assert!(fs_bytes(&mut e.fs(), m, &[]).is_none(), "{m}");
        }
    }

    #[test]
    fn key_fast_paths_round_trip_and_never_install_a_wrong_key() {
        let mut e = engine(34);
        let ch = "0b4f5c1e-8d2a-4c3b-9e7f-1a2b3c4d5e6f";
        let (k1, k2) = (B64.encode([0x11u8; 32]), B64.encode([0x22u8; 32]));
        let fp1 = "AtRJox+7JnyPNS6ZaKeePl/JXBu+qlAv1kVOveWkvtw=";
        let fp2 = "n3LqDPSVNuPGbHh/cFGG35pDeAg3U66VNtZbOtf83cQ=";
        let at = "2026-12-20T00:00:00.000Z";
        // Without both keys there is nothing to lock.
        assert_eq!(e.call("makeHistoryLink", &[json!(ch), json!(1)]).unwrap(), Value::Null);
        e.call("setChannelKey", &[json!(ch), json!(1), json!(k1), json!(at)]).unwrap();
        assert_eq!(e.call("makeHistoryLink", &[json!(ch), json!(1)]).unwrap(), Value::Null, "newer key missing");
        e.call("setChannelKey", &[json!(ch), json!(2), json!(k2), json!(at)]).unwrap();
        let link = e.call("makeHistoryLink", &[json!(ch), json!(1)]).unwrap();
        let link = link.as_str().unwrap().to_owned();
        assert_eq!(link.len(), 80);
        // A second device that holds only epoch 2 opens it and gets epoch 1.
        let mut f = engine(35);
        assert_eq!(f.call("openHistoryLink", &[json!(ch), json!(1), json!(link), json!(fp1)]).unwrap(), json!("failed"), "no newer key yet");
        f.call("setChannelKey", &[json!(ch), json!(2), json!(k2), json!(at)]).unwrap();
        assert_eq!(f.call("openHistoryLink", &[json!(ch), json!(1), json!("x".repeat(80)), json!(fp1)]).unwrap(), json!("failed"));
        assert_eq!(f.call("openHistoryLink", &[json!(ch), json!(1), json!(link), json!(fp2)]).unwrap(), json!("failed"), "wrong fingerprint");
        assert_eq!(f.call("getChannelKey", &[json!(ch), json!(1)]).unwrap(), Value::Null, "nothing installed by a failure");
        assert_eq!(f.call("openHistoryLink", &[json!(ch), json!(1), json!(link), json!(fp1), json!(at)]).unwrap(), json!("stored"));
        assert_eq!(f.call("getChannelKey", &[json!(ch), json!(1)]).unwrap(), json!(k1));
        assert_eq!(f.call("openHistoryLink", &[json!(ch), json!(1), json!(link), json!(fp1)]).unwrap(), json!("duplicate"));
        // Invite copy of the newest key.
        let secret = "MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM";
        assert_eq!(e.call("makeInviteCopy", &[json!(secret), json!("zKKaUldlWXo"), json!(ch), json!(3)]).unwrap(), Value::Null, "no key for epoch 3");
        let copy = e.call("makeInviteCopy", &[json!(secret), json!("zKKaUldlWXo"), json!(ch), json!(2)]).unwrap();
        let copy = copy.as_str().unwrap().to_owned();
        let mut g = engine(36);
        assert_eq!(g.call("openInviteCopy", &[json!(secret), json!("wrongcode"), json!(ch), json!(2), json!(copy), json!(fp2)]).unwrap(), json!("failed"));
        assert_eq!(g.call("getChannelKey", &[json!(ch), json!(2)]).unwrap(), Value::Null);
        // An unreadable rotation stamp still installs (Electron: a week from now).
        assert_eq!(g.call("openInviteCopy", &[json!(secret), json!("zKKaUldlWXo"), json!(ch), json!(2), json!(copy), json!(fp2), json!("not a date")]).unwrap(), json!("stored"));
        assert_eq!(g.call("getChannelKey", &[json!(ch), json!(2)]).unwrap(), json!(k2));
        // A different key already held for that epoch is never overwritten.
        let mut h = engine(37);
        h.call("setChannelKey", &[json!(ch), json!(2), json!(B64.encode([0x99u8; 32])), json!(at)]).unwrap();
        assert_eq!(h.call("openInviteCopy", &[json!(secret), json!("zKKaUldlWXo"), json!(ch), json!(2), json!(copy), json!(fp2)]).unwrap(), json!("conflict"));
        // Bad arguments answer null / failed, never an error (Electron's handlers return, they do not throw).
        assert_eq!(e.call("makeHistoryLink", &[json!("nope"), json!(1)]).unwrap(), Value::Null);
        assert_eq!(e.call("makeHistoryLink", &[json!(ch), json!(0)]).unwrap(), Value::Null);
        assert_eq!(e.call("makeInviteCopy", &[json!(1), json!("c"), json!(ch), json!(2)]).unwrap(), Value::Null);
        assert_eq!(e.call("openInviteCopy", &[]).unwrap(), json!("failed"));
        assert_eq!(e.call("openHistoryLink", &[json!(ch), json!(1.5), json!(link), json!(fp1)]).unwrap(), json!("failed"));
    }

    #[test]
    fn server_key_methods_mirror_electron() {
        let (sid, anchor_ch, ch) = ("5c1e9a70-3b2d-4f6a-8e1c-0d9b7a6f5e43", "7a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d", "0b4f5c1e-8d2a-4c3b-9e7f-1a2b3c4d5e6f");
        let at = "2099-01-01T00:00:00.000Z";
        let mut e = engine(40);
        // The anchor key (the same 0x33 bytes as the shared vectors) at epoch 2.
        e.call("setChannelKey", &[json!(anchor_ch), json!(2), json!(B64.encode([0x33u8; 32])), json!(at)]).unwrap();
        // Mint: epoch 1 of the channel is the DERIVED key from the vector set (Electron's DERIVED_FROM_ANCHOR for epoch 3).
        let r = e.call("serverKeyMint", &[json!(sid), json!(ch), json!(anchor_ch), json!(2), json!(3)]).unwrap();
        assert_eq!(r["epoch"], json!(3));
        let fp = e.call("getChannelKeyFingerprint", &[json!(ch), json!(3)]).unwrap();
        assert_eq!(fp, json!("DMNYXCcKy9j5fNu/YkNsQ5lidebXnoxwnLZuhOo9b+M="));
        // No anchor key held, or a bad id: null, never an error.
        assert_eq!(e.call("serverKeyMint", &[json!(sid), json!(ch), json!(anchor_ch), json!(9)]).unwrap(), Value::Null);
        assert_eq!(e.call("serverKeyMint", &[json!("nope"), json!(ch), json!(anchor_ch), json!(2)]).unwrap(), Value::Null);
        // Joiner: derive-install only with a matching fingerprint; never the anchor itself.
        let mut j = engine(41);
        j.call("setChannelKey", &[json!(anchor_ch), json!(2), json!(B64.encode([0x33u8; 32])), json!(at)]).unwrap();
        let bad = "AtRJox+7JnyPNS6ZaKeePl/JXBu+qlAv1kVOveWkvtw=";
        assert_eq!(j.call("serverKeyDeriveInstall", &[json!(sid), json!(ch), json!(3), json!(anchor_ch), json!(2), json!(bad)]).unwrap(), json!("failed"));
        assert_eq!(j.call("getChannelKey", &[json!(ch), json!(3)]).unwrap(), Value::Null);
        assert_eq!(j.call("serverKeyDeriveInstall", &[json!(sid), json!(anchor_ch), json!(3), json!(anchor_ch), json!(2), json!(fp)]).unwrap(), json!("failed"));
        assert_eq!(j.call("serverKeyDeriveInstall", &[json!(sid), json!(ch), json!(3), json!(anchor_ch), json!(2), json!(fp), json!(at)]).unwrap(), json!("stored"));
        assert_eq!(j.call("getChannelKey", &[json!(ch), json!(3)]).unwrap(), e.call("getChannelKey", &[json!(ch), json!(3)]).unwrap());
        // Invite anchor: the vector from server-key.test.ts, and any holder of the anchor key opens it.
        let secret = "MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM";
        let locked = e.call("makeInviteAnchor", &[json!(secret), json!("zKKaUldlWXo"), json!(sid), json!(anchor_ch), json!(2)]).unwrap();
        let locked = locked.as_str().unwrap().to_owned();
        assert_eq!(j.call("openInviteAnchor", &[json!("zKKaUldlWXo"), json!(sid), json!(anchor_ch), json!(2), json!(locked)]).unwrap(), json!(secret));
        assert_eq!(j.call("openInviteAnchor", &[json!("otherCode"), json!(sid), json!(anchor_ch), json!(2), json!(locked)]).unwrap(), Value::Null);
        let s1 = e.call("newInviteSecret", &[]).unwrap();
        assert_eq!(s1.as_str().unwrap().len(), 43);
    }

    #[test]
    fn avatar_keys_wait_for_the_ledger_flush() {
        let dir = std::env::temp_dir().join(format!("cl-bridge-avatar-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("secure-store.json");
        let mut e = engine(33);
        e.vault = Vault::open(Some(file.clone()), Some([33; 32])).unwrap();
        let id = "123e4567-e89b-12d3-a456-426614174000";
        let (key, nonce) = (B64.encode([7u8; 32]), B64.encode([8u8; 12]));
        assert_eq!(e.call("setAvatarKey", &[json!(id), json!(key), json!(nonce)]).unwrap(), json!(true));
        // Readable at once, on disk only after the flush.
        assert_eq!(e.call("getAvatarKey", &[json!(id)]).unwrap()["keyB64"], json!(key));
        assert!(Vault::open(Some(file.clone()), Some([33; 32])).unwrap().get(&format!("{AVATAR_KEY_PREFIX}{id}")).is_none());
        e.persist_ledgers();
        assert!(Vault::open(Some(file), Some([33; 32])).unwrap().get(&format!("{AVATAR_KEY_PREFIX}{id}")).is_some());
    }

    #[test]
    fn key_protection_reports_the_real_level() {
        let mut e = engine(11);
        assert_eq!(e.call("getKeyProtection", &[]).unwrap()["level"], json!("os_keystore"));
        e.master = None;
        let p = e.call("getKeyProtection", &[]).unwrap();
        assert_eq!((&p["level"], &p["reason"], &p["showNotice"]), (&json!("plaintext"), &json!("no_keystore"), &json!(true)));
        *e.kv() = KvCrypto::new(None, KeyStatus::Locked);
        let p = e.call("getKeyProtection", &[]).unwrap();
        assert_eq!((&p["level"], &p["showNotice"]), (&json!("unknown"), &json!(false)));
    }

    /// Regression (2026-12-12): `getBlobCacheKey` took the kv lock twice in one expression and never returned.
    /// Run it on a thread so a hang fails the test instead of hanging the suite.
    #[test]
    fn get_blob_cache_key_answers_and_does_not_deadlock() {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut e = engine(31);
            let ok = e.call("getBlobCacheKey", &[]).unwrap();
            *e.kv() = KvCrypto::new(None, KeyStatus::Locked);
            let locked = e.call("getBlobCacheKey", &[]).unwrap();
            let _ = tx.send((ok, locked));
        });
        let (ok, locked) = rx.recv_timeout(std::time::Duration::from_secs(20)).expect("getBlobCacheKey hung (kv lock taken twice)");
        assert_eq!(ok["status"], json!("ok"));
        assert!(ok["keyB64"].as_str().is_some_and(|k| !k.is_empty()));
        assert_eq!(locked["status"], json!("locked"));
    }

    #[test]
    fn an_unread_vault_is_never_factory_reset() {
        let mut e = engine(12);
        e.vault = Vault::open(None, None).unwrap();
        *e.kv() = KvCrypto::new(None, KeyStatus::Locked);
        e.master = None;
        assert!(e.factory_reset(|_, _| panic!("the key must not be replaced")).is_err());
    }

    #[test]
    fn full_dm_flow_through_the_bridge() {
        let (mut alice, mut bob) = (engine(1), engine(2));
        let a = alice.call("ensureIdentityBundle", &[json!("alice-dev"), json!({})]).unwrap();
        assert_eq!(a["is_new"], json!(true));
        assert_eq!(a["device_id"], json!("alice-dev"));
        let b = bob.call("ensureIdentityBundle", &[json!("bob-dev")]).unwrap();
        let otp = &b["one_time_prekeys"][0];
        let devices = json!([{
            "device_id": "bob-dev",
            "spk_pub_b64": b["signed_prekey"]["pub_b64"],
            "sig_b64": b["signed_prekey"]["sig_b64"],
            "identity_pub_b64": b["identity_key_pub_b64"],
            "otp_pub_b64": otp["prekey_pub_b64"],
            "otp_id": otp["prekey_id"],
        }]);
        let enc = alice.call("encryptMessageV2", &[json!(r#"{"type":"text","text":"hello"}"#), json!("alice"), devices, json!("alice-dev")]).unwrap();
        let dec = bob.call("decryptMessage", &[enc["envelope_b64"].clone(), json!("bob-dev")]).unwrap();
        assert_eq!(dec["contentJson"], json!(r#"{"type":"text","text":"hello"}"#));
        assert_eq!(dec["senderUserId"], json!("alice"));
        assert_eq!(dec["usedOneTimePrekey"], json!(true));
        let err = bob.call("decryptMessage", &[enc["envelope_b64"].clone(), json!("bob-dev")]).unwrap_err();
        assert!(err.contains("[E2EE:REPLAY]"));
        // Desktop parity (ca26079f8): the conversation id is sealed as `cv` and read back on receive;
        // v1 answers the bare envelope string; a non-UUID id is refused, never dropped.
        let conv = "0b7c2f3e-1d2a-4c5b-9e8f-112233445566";
        let b2 = bob.call("ensureIdentityBundle", &[json!("bob-dev")]).unwrap();
        let spk_only = json!([{ "device_id": "bob-dev", "spk_pub_b64": b2["signed_prekey"]["pub_b64"], "sig_b64": b2["signed_prekey"]["sig_b64"], "identity_pub_b64": b2["identity_key_pub_b64"] }]);
        let v1 = alice.call("encryptMessage", &[json!(r#"{"type":"text","text":"bound"}"#), json!("alice"), spk_only.clone(), json!("alice-dev"), json!(conv)]).unwrap();
        assert!(v1.is_string(), "encryptMessage answers the envelope string, as Electron does");
        let dec = bob.call("decryptMessage", &[v1, json!("bob-dev")]).unwrap();
        assert_eq!(dec["boundConversationId"], json!(conv));
        let unbound = alice.call("encryptMessageV2", &[json!("{}"), json!("alice"), spk_only.clone(), json!("alice-dev"), Value::Null]).unwrap();
        assert!(bob.call("decryptMessage", &[unbound["envelope_b64"].clone(), json!("bob-dev")]).unwrap().get("boundConversationId").is_none());
        for bad in [json!("not-a-uuid"), json!(5), json!("")] {
            let e = alice.call("encryptMessageV2", &[json!("{}"), json!("alice"), spk_only.clone(), json!("alice-dev"), bad]).unwrap_err();
            assert!(e.contains("conversationId must be a UUID"), "{e}");
        }
        // Register proof verifies with the API's rule.
        let p = alice.call("getDeviceRegisterProof", &[json!("alice"), json!(1_763_000_000)]).unwrap();
        assert!(cl_crypto::identity::verify_register_proof("alice", p["identityPub"].as_str().unwrap(), p["sig"].as_str().unwrap(), 1_763_000_000, 1_763_000_000));
    }

    #[test]
    fn input_validation_and_allow_lists() {
        let mut e = engine(3);
        assert!(e.call("nope", &[]).unwrap_err().contains("not ported"));
        assert!(e.call("encryptMessageV2", &[json!("{}"), json!("a"), json!("x")]).unwrap_err().contains("devices must be an array"));
        // Renderer cannot reach identity keys through the generic store calls.
        e.call("ensureIdentityBundle", &[json!("d")]).unwrap();
        assert_eq!(e.call("secureGetMany", &[json!(["identity_priv", "minimizeToTray"])]).unwrap(), json!({ "minimizeToTray": null }));
        e.call("secureReplaceMany", &[json!({ "identity_priv": "evil", "minimizeToTray": "true" })]).unwrap();
        assert_ne!(e.vault.get("identity_priv"), Some("evil"));
        assert_eq!(e.vault.get("minimizeToTray"), Some("true"));
        // Avatar keys: validated + round-trip.
        let id = "11111111-2222-4333-8444-555555555555";
        assert_eq!(e.call("setAvatarKey", &[json!("not-uuid"), json!("k"), json!("n")]).unwrap(), json!(false));
        let key = B64.encode([5u8; 32]);
        assert_eq!(e.call("setAvatarKey", &[json!(id), json!(key), json!("AAAAAAAAAAAAAAAA")]).unwrap(), json!(true));
        assert_eq!(e.call("getAvatarKey", &[json!(id)]).unwrap()["nonceB64"], json!("AAAAAAAAAAAAAAAA"));
        // Startup flags: only known keys and types.
        assert!(e.call("setStartupFlags", &[json!({ "screenCapturer": "wgc", "evil": 1 })]).is_err(), "unknown key refused");
        assert!(e.call("setStartupFlags", &[json!({ "captureLog": "yes" })]).is_err(), "bad type refused");
        let f = e.call("setStartupFlags", &[json!({ "screenCapturer": "wgc", "gamingVideo": false })]).unwrap();
        assert_eq!(f["saved"], json!({ "screenCapturer": "wgc", "captureLog": false, "gamingVideo": false, "linuxHwEncode": true, "linuxHwDecode": true }));
        assert_eq!(f["active"]["gamingVideo"], json!(true), "this launch: the default (ON)");
        assert_eq!(f["platform"], "win32");
    }

    #[test]
    fn recovery_key_only_adopted_when_it_opens_the_vault() {
        let dir = std::env::temp_dir().join(format!("cl-bridge-recover-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut e = engine(6);
        e.vault = Vault::open(Some(dir.join("secure-store.json")), Some([6; 32])).unwrap();
        e.ensure_canary();
        e.call("ensureIdentityBundle", &[json!("d")]).unwrap();
        let key = e.reveal_recovery_key().unwrap();
        // A healthy keystore is never re-keyed, not even with the right key.
        assert_eq!(e.recover_with_key(&key).unwrap_err(), "healthy");
        // The locked screen: the key could not be opened at boot.
        e.vault = Vault::open(Some(dir.join("secure-store.json")), None).unwrap();
        *e.kv() = KvCrypto::new(None, KeyStatus::Locked);
        e.master = None;
        assert_eq!(e.recover_with_key(&B64.encode([5u8; 32])).unwrap_err(), "wrong-key");
        assert_eq!(e.recover_with_key("garbage").unwrap_err(), "wrong-key");
        assert!(e.recover_with_key(&key).is_ok());
        assert!(!e.needs_recovery());
        assert!(e.vault.get("identity_priv").is_some());
        assert_eq!(e.recover_with_key(&key).unwrap_err(), "healthy", "recovered: closed again");
        // The recovery commitment and a typed-key proof derive the same public key.
        let c = e.call("getRecoveryCommitment", &[json!("u"), json!("d"), json!(1)]).unwrap();
        let p = e.call("proveRecoveryKey", &[json!(key), json!("u"), json!("d2"), json!("K"), json!(2)]).unwrap();
        assert_eq!(c["recoveryPub"], p["recoveryPub"]);
        // Approvals, reveal, recovery and factory reset are NOT renderer-callable through the engine.
        for m in ["signDeviceApproval", "signLinkApproval", "revealRecoveryKey", "recoverWithKey", "factoryResetSecureStore"] {
            assert!(e.call(m, &[]).unwrap_err().contains("not ported"), "{m} must not be in the allow-list");
        }
        assert!(e.vault.get("identity_priv").is_some(), "a bare forwarded call wipes nothing");
    }

    #[test]
    fn qr_link_session_roundtrip_and_rules() {
        let (mut phone, mut desk) = (engine(7), engine(8));
        let b = phone.call("linkBegin", &[json!("")]).unwrap();
        let ek = b["ekPubB64"].as_str().unwrap().to_owned();
        assert_eq!(b["fingerprint"].as_str().unwrap().len(), 9);
        assert!(phone.call("linkBind", &[json!("short")]).is_err());
        let id = "AbCdEfGhIjKlMnOpQrStUv";
        phone.call("linkBind", &[json!(id)]).unwrap();
        assert!(phone.call("linkBind", &[json!(id)]).is_err(), "binds once");
        let grant = json!({ "type": "link_grant", "v": 2, "link_id": id, "user_id": "u1", "claim_secret": "c".repeat(43),
            "approved_by_device_id": "dev-a", "approved_by_device_name": "Desk", "issued_at": "2026-11-18T00:00:00.000Z" });
        assert!(desk.call("linkSeal", &[json!({ "type": "link_grant", "v": 1, "link_id": id }), json!(ek), json!(id)]).is_err(), "v1 never sealed here");
        assert!(desk.call("linkSeal", &[grant.clone(), json!(ek), json!("OtherOtherOtherOther12")]).is_err(), "link id must match");
        let env = desk.call("linkSeal", &[grant, json!(ek), json!(id)]).unwrap();
        let opened = phone.call("linkOpen", &[env.clone(), json!(id)]).unwrap();
        assert_eq!(opened["user_id"], json!("u1"));
        assert_eq!(opened["claim_secret"], json!("c".repeat(43)));
        assert!(phone.call("linkOpen", &[env, json!(id)]).is_err(), "session key is single-use");
    }

    #[test]
    fn kv_roundtrip_through_the_bridge() {
        let mut e = engine(4);
        let sealed = e.call("secureKvSeal", &[json!([{ "k": "theme", "o": "u1", "v": "night" }])]).unwrap();
        let b = sealed[0]["b"].clone();
        let opened = e.call("secureKvOpen", &[json!([{ "k": "theme", "o": "u1", "b": b }, { "k": "bad", "o": 5, "b": "AA==" }])]).unwrap();
        assert_eq!(opened, json!([{ "k": "theme", "v": "night" }]));
    }
}

/// A channel key this device holds, as bytes.
fn held_channel_key(vault: &Vault, channel: &str, epoch: i64) -> Option<Zeroizing<[u8; 32]>> {
    let b64 = channels::get_key_b64(vault, channel, epoch)?;
    let raw = Zeroizing::new(B64.decode(b64).ok()?);
    Some(Zeroizing::new(<[u8; 32]>::try_from(raw.as_slice()).ok()?))
}
