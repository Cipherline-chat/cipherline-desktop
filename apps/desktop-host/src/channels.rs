//! Channel (server) message crypto: port of `electron/channel-keys.ts` and
//! the channel half of `e2ee-engine.ts`, on `cl_crypto::channel`.
//!
//! Keys live in the vault under Electron's names: `channel_keys:<id>` =
//! JSON `{ "<epoch>": { keyHex, rotatesAt } }`, `protected_epochs:<id>` =
//! JSON array. Validation rules (UUID channel ids, epoch 1..=1_000_000,
//! 32-byte keys), the stored/duplicate/conflict arbitration and the 7-day
//! rotation stamp are copied.
//!
//! Replay: `cl_crypto`'s ledger (one message id per (channel, nonce)) is
//! persisted as `__channel_replay__`. Since 2026-12-12 it is digest-aware like
//! desktop's (`channel-replay.ts`, v2 key over channel, nonce and ciphertext
//! digest): a copied nonce under different content no longer makes the genuine
//! row read as a replay. Older nonce-only entries keep their meaning.

use crate::identity;
use crate::vault::Vault;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use cl_crypto::channel::{self, ChannelArrival, ChannelError, ChannelSender, ReplayLedger};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use zeroize::Zeroizing;

use crate::replay_segments;

pub const MAX_CHANNEL_EPOCH: i64 = 1_000_000;
pub const CHANNEL_REPLAY_KEY: &str = "__channel_replay__";
pub const CHANNEL_REPLAY_MAX: usize = 30_000;
const ROTATE_EVERY_MS: i64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    key_hex: String,
    rotates_at: String,
}

pub fn is_valid_channel_id(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { *c == b'-' } else { c.is_ascii_hexdigit() })
}
pub fn is_valid_epoch(e: i64) -> bool {
    (1..=MAX_CHANNEL_EPOCH).contains(&e)
}
fn parse_key_b64(s: &str) -> Option<[u8; 32]> {
    // /^[A-Za-z0-9+/]{43}=?$/ and decodes to 32 bytes.
    let body = s.strip_suffix('=').unwrap_or(s);
    if body.len() != 43 || !body.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'+' || c == b'/') {
        return None;
    }
    let padded = format!("{body}=");
    B64.decode(padded).ok()?.try_into().ok()
}
fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
fn unhex(s: &str) -> Option<Zeroizing<[u8; 32]>> {
    if s.len() != 64 {
        return None;
    }
    let mut o = Zeroizing::new([0u8; 32]);
    for i in 0..32 {
        o[i] = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(o)
}

fn load(v: &Vault, channel_id: &str) -> BTreeMap<i64, Entry> {
    let Some(raw) = v.get(&format!("channel_keys:{channel_id}")) else { return BTreeMap::new() };
    let Ok(map) = serde_json::from_str::<HashMap<String, Entry>>(raw) else { return BTreeMap::new() };
    map.into_iter()
        .filter_map(|(e, entry)| {
            let e: i64 = e.parse().ok()?;
            (is_valid_epoch(e) && unhex(&entry.key_hex.to_ascii_lowercase()).is_some()).then_some((e, entry))
        })
        .collect()
}
fn save(v: &mut Vault, channel_id: &str, m: &BTreeMap<i64, Entry>) -> Result<(), String> {
    let obj: BTreeMap<String, &Entry> = m.iter().map(|(e, x)| (e.to_string(), x)).collect();
    v.set(&format!("channel_keys:{channel_id}"), &serde_json::to_string(&obj).unwrap()).map_err(|e| e.to_string())
}
fn fingerprint(key_hex: &str) -> String {
    let k = unhex(&key_hex.to_ascii_lowercase()).expect("validated on load");
    B64.encode(Sha256::digest(k.as_ref()))
}
fn assert_install(channel_id: &str, epoch: i64) -> Result<(), String> {
    if !is_valid_channel_id(channel_id) {
        return Err("[ChannelKeys] invalid channel id".into());
    }
    if !is_valid_epoch(epoch) {
        return Err(format!("[ChannelKeys] invalid epoch for channel {channel_id}"));
    }
    Ok(())
}

/// Returns "stored" | "duplicate" | "conflict".
pub fn set_key(v: &mut Vault, channel_id: &str, epoch: i64, key_b64: &str, rotates_at: &str, replace_if_fp: Option<&str>) -> Result<&'static str, String> {
    assert_install(channel_id, epoch)?;
    let key = parse_key_b64(key_b64).ok_or_else(|| format!("[ChannelKeys] channel key for {channel_id} epoch {epoch} is not a 32-byte key"))?;
    let rotates_ms = identity::parse_iso_ms(rotates_at).or_else(|| parse_loose_date(rotates_at)).ok_or_else(|| format!("[ChannelKeys] invalid rotatesAt for channel {channel_id}"))?;
    let incoming = hex(&key);
    let mut m = load(v, channel_id);
    let entry = Entry { key_hex: incoming.clone(), rotates_at: identity::chrono_iso(rotates_ms) };
    if let Some(existing) = m.get(&epoch) {
        if existing.key_hex.to_ascii_lowercase() == incoming {
            return Ok("duplicate");
        }
        if replace_if_fp.is_some_and(|fp| fp == fingerprint(&incoming)) {
            m.insert(epoch, entry);
            save(v, channel_id, &m)?;
            return Ok("stored");
        }
        return Ok("conflict");
    }
    m.insert(epoch, entry);
    save(v, channel_id, &m)?;
    Ok("stored")
}

pub fn parse_loose_date(s: &str) -> Option<i64> {
    // `new Date(rotatesAt)` also accepts ISO without millis: "2026-11-25T10:00:00Z".
    let s = s.trim();
    if s.len() == 20 && s.ends_with('Z') {
        return identity::parse_iso_ms(&format!("{}.000Z", &s[..19]));
    }
    None
}

pub fn get_key_b64(v: &Vault, channel_id: &str, epoch: i64) -> Option<String> {
    load(v, channel_id).get(&epoch).and_then(|e| unhex(&e.key_hex.to_ascii_lowercase())).map(|k| B64.encode(k.as_ref()))
}
pub fn fingerprint_of(v: &Vault, channel_id: &str, epoch: i64) -> Option<String> {
    load(v, channel_id).get(&epoch).map(|e| fingerprint(&e.key_hex))
}
pub fn list_fingerprints(v: &Vault, channel_id: &str) -> BTreeMap<String, String> {
    load(v, channel_id).iter().map(|(e, x)| (e.to_string(), fingerprint(&x.key_hex))).collect()
}
pub fn latest_epoch(v: &Vault, channel_id: &str) -> Option<i64> {
    load(v, channel_id).keys().next_back().copied()
}
pub fn latest_rotates_at(v: &Vault, channel_id: &str) -> Option<String> {
    load(v, channel_id).values().next_back().map(|e| e.rotates_at.clone())
}
pub fn list_epochs(v: &Vault, channel_id: &str) -> Vec<i64> {
    load(v, channel_id).keys().copied().collect()
}
/// Own-device transfer, holder side: every channel key this device holds, in the stored form (`keys:v1`'s `channels`).
pub fn export_all(v: &Vault) -> serde_json::Value {
    let ids: Vec<String> = v.keys_with_prefix("channel_keys:").filter_map(|k| k.strip_prefix("channel_keys:")).filter(|c| is_valid_channel_id(c)).map(str::to_owned).collect();
    let mut out = serde_json::Map::new();
    for id in ids {
        let m = load(v, &id);
        if m.is_empty() {
            continue;
        }
        let by_epoch: serde_json::Map<String, serde_json::Value> = m.iter().map(|(e, x)| (e.to_string(), serde_json::json!({ "keyHex": x.key_hex, "rotatesAt": x.rotates_at }))).collect();
        out.insert(id, serde_json::Value::Object(by_epoch));
    }
    serde_json::Value::Object(out)
}

/// Own-device transfer, receiver side: install the epochs of a received `keys:v1` record this device lacks, in ONE vault write.
/// An epoch already held (same or different key) is left alone: the registry's arbitration decides a conflict, not a transfer.
/// Returns `{ installed, channels }` (the channels that gained at least one epoch).
pub fn install_transferred(v: &mut Vault, channels: &serde_json::Value) -> Result<serde_json::Value, String> {
    let Some(obj) = channels.as_object() else { return Ok(serde_json::json!({ "installed": 0, "channels": [] })) };
    let mut installed = 0u32;
    let mut gained: Vec<String> = Vec::new();
    v.batch(|v| {
        for (cid, epochs) in obj.iter().take(20_000) {
            if !is_valid_channel_id(cid) {
                continue;
            }
            let Some(epochs) = epochs.as_object() else { continue };
            let mut m = load(v, cid);
            let mut n = 0u32;
            for (e, entry) in epochs.iter().take(1_000) {
                let Ok(epoch) = e.parse::<i64>() else { continue };
                if !is_valid_epoch(epoch) || m.contains_key(&epoch) {
                    continue;
                }
                let (Some(hex_s), Some(rot)) = (entry.get("keyHex").and_then(|x| x.as_str()), entry.get("rotatesAt").and_then(|x| x.as_str())) else { continue };
                let hex_l = hex_s.to_ascii_lowercase();
                if unhex(&hex_l).is_none() {
                    continue;
                }
                let Some(rot_ms) = identity::parse_iso_ms(rot).or_else(|| parse_loose_date(rot)) else { continue };
                m.insert(epoch, Entry { key_hex: hex_l, rotates_at: identity::chrono_iso(rot_ms) });
                n += 1;
            }
            if n > 0 && save(v, cid, &m).is_ok() {
                installed += n;
                gained.push(cid.clone());
            }
        }
    })
    .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "installed": installed, "channels": gained }))
}
pub fn discard(v: &mut Vault, channel_id: &str, epoch: i64) -> Result<(), String> {
    let mut m = load(v, channel_id);
    if m.remove(&epoch).is_some() {
        save(v, channel_id, &m)?;
    }
    Ok(())
}
/// `discardChannelKeyIfFingerprint` (electron/channel-keys.ts): drop `epoch` only while it is still the key whose
/// fingerprint the caller saw (a rotation loser discarding ITS OWN key; a key installed since is kept). true = dropped.
pub fn discard_if_fingerprint(v: &mut Vault, channel_id: &str, epoch: i64, fingerprint_b64: &str) -> Result<bool, String> {
    let mut m = load(v, channel_id);
    match m.get(&epoch) {
        Some(e) if fingerprint(&e.key_hex) == fingerprint_b64 => {
            m.remove(&epoch);
            save(v, channel_id, &m)?;
            Ok(true)
        }
        _ => Ok(false),
    }
}
pub fn set_protected_epochs(v: &mut Vault, channel_id: &str, epochs: &[i64]) -> Result<(), String> {
    let mut clean: Vec<i64> = epochs.to_vec();
    clean.sort_unstable();
    clean.dedup();
    v.set(&format!("protected_epochs:{channel_id}"), &serde_json::to_string(&clean).unwrap()).map_err(|e| e.to_string())
}

#[derive(Debug, Serialize)]
pub struct Rotated {
    pub epoch: i64,
    #[serde(rename = "keyB64")]
    pub key_b64: String,
    #[serde(rename = "rotatesAt")]
    pub rotates_at: String,
}

pub fn rotate(v: &mut Vault, channel_id: &str, at_epoch: Option<i64>, now_ms: i64) -> Result<Rotated, String> {
    rotate_with(v, channel_id, at_epoch, now_ms, |_| {
        let mut key = Zeroizing::new([0u8; 32]);
        rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, key.as_mut());
        Ok(key)
    })
}

/// `rotate` with the key supplied by the caller (server key: derived from the anchor channel key; main.ts passes
/// `makeKey` to rotateChannelKey). The epoch rules are the same as for a random key.
pub fn rotate_with(v: &mut Vault, channel_id: &str, at_epoch: Option<i64>, now_ms: i64, make_key: impl FnOnce(i64) -> Result<Zeroizing<[u8; 32]>, String>) -> Result<Rotated, String> {
    let epoch = at_epoch.unwrap_or(latest_epoch(v, channel_id).unwrap_or(0) + 1);
    assert_install(channel_id, epoch)?;
    let key = make_key(epoch)?;
    let key_b64 = B64.encode(key.as_ref());
    let rotates_at = identity::chrono_iso(now_ms + ROTATE_EVERY_MS);
    if set_key(v, channel_id, epoch, &key_b64, &rotates_at, None)? == "conflict" {
        let m = load(v, channel_id);
        let e = &m[&epoch];
        return Ok(Rotated { epoch, key_b64: B64.encode(unhex(&e.key_hex.to_ascii_lowercase()).unwrap().as_ref()), rotates_at: e.rotates_at.clone() });
    }
    Ok(Rotated { epoch, key_b64, rotates_at })
}

#[derive(Debug, Serialize)]
pub struct ChannelWireOut {
    pub epoch: i64,
    pub nonce_b64: String,
    pub ciphertext_b64: String,
    pub signature_b64: String,
}

pub fn encrypt(v: &Vault, content_json: &str, channel_id: &str, user_id: Option<&str>, device_id: Option<&str>) -> Result<ChannelWireOut, String> {
    let epoch = latest_epoch(v, channel_id)
        .ok_or_else(|| format!("[E2EE] No channel key found for channel {channel_id}. Await key distribution before sending."))?;
    let m = load(v, channel_id);
    let key = unhex(&m[&epoch].key_hex.to_ascii_lowercase()).ok_or("[E2EE] Channel key missing")?;
    let ident = identity::identity_signing_key(v).map_err(|e| e.to_string())?;
    let w = channel::encrypt_channel_message(&key, channel_id, epoch as u32, content_json, ChannelSender { user_id, device_id }, &ident)
        .map_err(|e| e.to_string())?;
    Ok(ChannelWireOut { epoch, nonce_b64: w.nonce_b64, ciphertext_b64: w.ciphertext_b64, signature_b64: w.signature_b64 })
}

#[derive(Debug, Deserialize)]
pub struct DecryptParams {
    pub channel_id: String,
    pub epoch: i64,
    pub nonce_b64: String,
    pub ciphertext_b64: String,
    pub signature_b64: String,
    pub sender_identity_pub_b64: String,
    #[serde(default)]
    pub message_id: Option<String>,
    #[serde(default)]
    pub sender_user_id: Option<String>,
    #[serde(default)]
    pub sender_device_id: Option<String>,
}

/// Where the segmented ledger lives next to the vault (see `replay_segments.rs`).
pub const REPLAY_DIR: &str = "channel-replay-next";
/// Vault entry holding this ledger's random id (the anchor). The id is part of every segment's sealed name; a folder
/// with no anchor in the vault was written under an earlier key / ledger and is moved aside (security review R2).
const LEDGER_ANCHOR_KEY: &str = "__chan_replay_seg__";

/// Deletes the segment folder (factory reset: its files were sealed under the old key).
pub fn delete_replay_dir(v: &Vault) {
    if let Some(d) = v.path().and_then(|p| p.parent()).map(|d| d.join(REPLAY_DIR)) {
        let _ = std::fs::remove_dir_all(d);
    }
}

struct Seg {
    dir: PathBuf,
    /// `<REPLAY_DIR>/<ledger id>`: the name segment files are sealed under.
    dir_name: String,
    /// The ledger id; `anchor_new` = not in the vault yet (written before the first segment, in `take_job`).
    id: String,
    anchor_new: bool,
    /// Entry number of `order[0]`.
    base_g: u64,
    /// Entries below this number are on disk. A job lands it; a failed job leaves it, so the next save redoes the work.
    confirmed: Arc<AtomicU64>,
    failed: Arc<AtomicBool>,
    io: Arc<Mutex<u64>>,
    gen: u64,
    /// A vault entry from before the segments still exists; it is dropped once every entry is safe on disk.
    legacy_present: bool,
}

pub struct ChannelReplay {
    ledger: ReplayLedger,
    order: Vec<String>,
    /// The keys of `order`, for the per-message "already seen?" check: a scan of `order` cost ~0.3 ms per message at
    /// the 30k cap, and every launch re-opens the visible history (examples/boot_bench.rs: 2,000 messages 657 ms).
    seen: HashSet<String>,
    pub dirty: bool,
    /// Not read from the vault yet ([`Self::deferred`]); [`decrypt`] loads it first, and it never persists meanwhile.
    pending: bool,
    /// Segment files on disk (None: a vault without a file, i.e. tests, keeps the ledger inside the vault).
    seg: Option<Seg>,
    /// A segment file could not be read: leave the directory exactly as it is (like a ledger entry that will not decrypt).
    blocked: bool,
    /// Parsed channel keys by channel, so a history load does not re-parse and re-hex-check the record per message.
    keys: KeyCache,
}

/// `channel_keys:<id>` parsed once. Valid while the raw record in the vault is byte-for-byte the one it was parsed
/// from, so any writer (install, discard, restore, vault swap) invalidates it with no hook to forget.
#[derive(Default)]
struct KeyCache(HashMap<String, (String, BTreeMap<i64, Zeroizing<[u8; 32]>>)>);
const KEY_CACHE_MAX: usize = 64;
impl KeyCache {
    fn get(&mut self, v: &Vault, channel_id: &str) -> &BTreeMap<i64, Zeroizing<[u8; 32]>> {
        let raw = v.get(&format!("channel_keys:{channel_id}")).unwrap_or("");
        let fresh = matches!(self.0.get(channel_id), Some((r, _)) if r == raw);
        if !fresh {
            if self.0.len() >= KEY_CACHE_MAX {
                self.0.clear();
            }
            let parsed = load(v, channel_id).into_iter().filter_map(|(e, x)| Some((e, unhex(&x.key_hex.to_ascii_lowercase())?))).collect();
            self.0.insert(channel_id.to_owned(), (raw.to_owned(), parsed));
        }
        &self.0[channel_id].1
    }
}

impl ChannelReplay {
    fn empty() -> Self {
        ChannelReplay {
            ledger: ReplayLedger::from_entries(HashMap::new()),
            order: Vec::new(),
            seen: HashSet::new(),
            dirty: false,
            pending: false,
            seg: None,
            blocked: false,
            keys: KeyCache::default(),
        }
    }
    pub fn load(v: &Vault) -> Self {
        let mut r = Self::empty();
        if v.is_locked() {
            // Cannot read anything yet: stay "not loaded" so the first decrypt after the unlock reads it for real.
            r.pending = true;
            return r;
        }
        let legacy: Option<Vec<(String, String)>> = v.get(CHANNEL_REPLAY_KEY).and_then(|s| serde_json::from_str(s).ok());
        let legacy_present = v.get(CHANNEL_REPLAY_KEY).is_some();
        let dir = v.path().and_then(|p| p.parent()).map(|d| d.join(REPLAY_DIR));
        let mut entries: Vec<(String, String)>;
        let mut base_g = 0u64;
        let mut repair = false;
        let mut seg_ids: Option<(String, String, bool)> = None;
        match &dir {
            None => entries = legacy.unwrap_or_default(),
            Some(d) => {
                let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|t| t.as_millis() as u64).unwrap_or(0);
                // No anchor in the vault: every file in the folder was sealed under an earlier key / ledger and can
                // never open. Move the folder aside and start a fresh ledger.
                let (id, anchor_new) = match v.get(LEDGER_ANCHOR_KEY) {
                    Some(a) if !a.is_empty() => (a.to_owned(), false),
                    _ => {
                        if replay_segments::has_segments(d) {
                            if replay_segments::move_aside(d, now) {
                                crate::hlog!("channel replay: ledger files from an earlier vault key were moved aside; starting a fresh ledger");
                            } else {
                                r.blocked = true;
                                crate::hlog!("channel replay: a ledger folder from an earlier key could not be moved aside");
                            }
                        }
                        let mut b = [0u8; 16];
                        rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut b);
                        (b.iter().map(|x| format!("{x:02x}")).collect::<String>(), true)
                    }
                };
                let dir_name = format!("{REPLAY_DIR}/{id}");
                let mut l = replay_segments::load_dir(v, d, &dir_name);
                if !l.bad.is_empty() {
                    // The key is right (the anchor opened), so these files are damaged or from another ledger: they can
                    // never open. Set them aside and carry on; the rest loads and is rewritten.
                    if replay_segments::quarantine(d, &l.bad, now) {
                        crate::hlog!("channel replay: {} unreadable segment file(s) set aside; the ledger is rewritten from the rest", l.bad.len());
                    } else {
                        l.failed = true;
                    }
                }
                seg_ids = Some((dir_name, id, anchor_new));
                if l.failed {
                    r.blocked = true;
                    crate::hlog!("channel replay: a segment file could not be read; the ledger directory is left untouched");
                }
                entries = l.entries;
                base_g = l.base_g;
                repair = l.messy;
                if let Some(old) = legacy {
                    // Entries from before the segments (or from a build that kept writing the old entry): keep both.
                    let have: HashSet<&String> = entries.iter().map(|(k, _)| k).collect();
                    let extra: Vec<(String, String)> = old.into_iter().filter(|(k, _)| !have.contains(k)).collect();
                    if !extra.is_empty() {
                        entries.extend(extra);
                        repair = true;
                    }
                } else if legacy_present && !l.any_file {
                    // An entry that does not parse and no segments: do not overwrite it.
                    r.blocked = true;
                }
            }
        }
        if let Some(d) = dir {
            if repair || (entries.len() > CHANNEL_REPLAY_MAX + replay_segments::SEG_SIZE) {
                // Renumber from 0, newest CHANNEL_REPLAY_MAX only.
                let skip = entries.len().saturating_sub(CHANNEL_REPLAY_MAX);
                entries.drain(..skip);
                base_g = 0;
                repair = true;
            } else {
                // Whole segments only, so entry numbers keep matching their files.
                let mut drop_n = 0usize;
                while entries.len() - drop_n >= CHANNEL_REPLAY_MAX + replay_segments::SEG_SIZE {
                    drop_n += replay_segments::SEG_SIZE;
                }
                entries.drain(..drop_n);
                base_g += drop_n as u64;
            }
            let end_g = base_g + entries.len() as u64;
            let (dir_name, id, anchor_new) = seg_ids.take().unwrap_or_else(|| (REPLAY_DIR.to_owned(), String::new(), false));
            r.seg = Some(Seg {
                dir: d,
                dir_name,
                id,
                anchor_new,
                base_g,
                confirmed: Arc::new(AtomicU64::new(if repair { 0 } else { end_g })),
                failed: Arc::new(AtomicBool::new(false)),
                io: Arc::new(Mutex::new(0)),
                gen: 0,
                legacy_present,
            });
        } else {
            let skip = entries.len().saturating_sub(CHANNEL_REPLAY_MAX);
            entries.drain(..skip);
        }
        r.order = entries.iter().map(|(k, _)| k.clone()).collect();
        r.seen = r.order.iter().cloned().collect();
        r.ledger = ReplayLedger::from_entries(entries.into_iter().collect());
        r
    }
    /// A ledger that reads the vault later, so the launch does not parse it before the window exists.
    pub fn deferred() -> Self {
        let mut r = Self::empty();
        r.pending = true;
        r
    }
    pub fn is_pending(&self) -> bool {
        self.pending
    }
    pub fn ensure_loaded(&mut self, v: &Vault) {
        if self.pending {
            *self = Self::load(v);
        }
    }
    /// Is this ledger key already in the persisted order?
    pub fn has_seen(&self, k: &str) -> bool {
        self.seen.contains(k)
    }
    fn note(&mut self, k: String) {
        if self.seen.insert(k.clone()) {
            self.order.push(k);
            self.dirty = true;
        }
    }

    /// Saves what is new. In a real profile that is a job to run after the engine lock is released
    /// ([`take_job`](Self::take_job)); [`persist`](Self::persist) runs it at once (quit, restart).
    pub fn persist(&mut self, v: &mut Vault) {
        if let Some(job) = self.take_job(v) {
            if let Err(e) = job.run() {
                crate::hlog!("channel replay: save failed: {e}");
            }
        }
    }

    pub fn take_job(&mut self, v: &mut Vault) -> Option<replay_segments::SegJob> {
        if self.pending || self.blocked || v.is_locked() {
            return None;
        }
        let Some(seg) = self.seg.as_mut() else {
            // No profile folder: the ledger rides in the vault, as before.
            if !self.dirty {
                return None;
            }
            let start = self.order.len().saturating_sub(CHANNEL_REPLAY_MAX);
            let e = self.ledger.entries();
            let list: Vec<(&String, &String)> = self.order[start..].iter().filter_map(|k| e.get_key_value(k)).collect();
            // Deferred, like the DM ledger: one vault fsync per timer tick, not one per ledger.
            if v.set_deferred(CHANNEL_REPLAY_KEY, &serde_json::to_string(&list).unwrap()).is_ok() {
                self.dirty = false;
            }
            return None;
        };
        seg.failed.swap(false, Ordering::SeqCst);
        let n = replay_segments::SEG_SIZE as u64;
        let end_g = seg.base_g + self.order.len() as u64;
        let confirmed = seg.confirmed.load(Ordering::SeqCst);
        if seg.legacy_present && confirmed >= end_g {
            // The new files' directory entries must survive power loss BEFORE the old entry goes (security review S3).
            replay_segments::fsync_dir(&seg.dir);
            v.delete_deferred(CHANNEL_REPLAY_KEY);
            seg.legacy_present = false;
        }
        if confirmed >= end_g {
            self.dirty = false;
            return None;
        }
        if seg.anchor_new {
            // Durable (a full vault write) before the first segment is sealed under this id: a crash between would
            // leave files that look stale at the next launch.
            if v.set(LEDGER_ANCHOR_KEY, &seg.id).is_err() {
                return None;
            }
            seg.anchor_new = false;
        }
        let e = self.ledger.entries();
        let first = confirmed.max(seg.base_g) / n;
        let last = (end_g - 1) / n;
        let mut writes = Vec::new();
        for s in first..=last {
            let from = (s * n).max(seg.base_g);
            let to = ((s + 1) * n).min(end_g);
            let list: Vec<(&String, &String)> = self.order[(from - seg.base_g) as usize..(to - seg.base_g) as usize].iter().filter_map(|k| e.get_key_value(k)).collect();
            let sealed = v.seal_blob(&replay_segments::seg_name(&seg.dir_name, s), &serde_json::to_string(&list).unwrap()).ok()?;
            writes.push((s, sealed));
        }
        // Whole segments that left the window (CHANNEL_REPLAY_MAX entries newer than them) go.
        let keep_from = end_g.saturating_sub(CHANNEL_REPLAY_MAX as u64) / n;
        seg.gen += 1;
        Some(replay_segments::SegJob {
            dir: seg.dir.clone(),
            writes,
            keep: (keep_from, last),
            gen: seg.gen,
            end_g,
            io: seg.io.clone(),
            confirmed: seg.confirmed.clone(),
            failed: seg.failed.clone(),
        })
    }
}

fn opt(s: &Option<String>) -> Option<&str> {
    s.as_deref().filter(|s| !s.is_empty() && s.len() <= 256)
}

pub fn decrypt(v: &Vault, replay: &mut ChannelReplay, p: &DecryptParams) -> Result<String, String> {
    replay.ensure_loaded(v);
    if !(0..=u32::MAX as i64).contains(&p.epoch) {
        return Err(format!("[E2EE:CHANNEL_MALFORMED] epoch out of range (channel={})", p.channel_id));
    }
    let m = replay.keys.get(v, &p.channel_id);
    let arrival = ChannelArrival {
        channel_id: &p.channel_id,
        epoch: p.epoch as u32,
        nonce_b64: &p.nonce_b64,
        ciphertext_b64: &p.ciphertext_b64,
        signature_b64: &p.signature_b64,
        sender_identity_pub_b64: &p.sender_identity_pub_b64,
        sender_user_id: opt(&p.sender_user_id),
        sender_device_id: opt(&p.sender_device_id),
    };
    let opened = channel::open_channel_message(&arrival, |e| m.get(&(e as i64)).map(|k| Zeroizing::new(**k)))
        .map_err(|e| match e {
            ChannelError::KeyMissing { channel_id, epoch } => format!("[E2EE] Channel key for channel {channel_id} epoch {epoch} not in local store"),
            other => other.to_string(),
        })?;
    if let Some(mid) = opt(&p.message_id) {
        replay.ledger.claim_ct(&p.channel_id, &opened.nonce_canon, mid, &opened.ciphertext_digest).map_err(|e| e.to_string())?;
        // The entry sits under the v2 key (new) or the v1 key (an older build's); keep whichever exists in the persisted order.
        let k2 = channel::channel_replay_key_ct(&p.channel_id, &opened.nonce_canon, &opened.ciphertext_digest);
        let k = if replay.ledger.entries().contains_key(&k2) { k2 } else { channel::channel_replay_key(&p.channel_id, &opened.nonce_canon) };
        // Dirty only when the ledger really grew (Electron's behaviour). Re-opening an already-seen message, which
        // happens for all history at every launch, changes nothing, so it must not queue a whole-vault rewrite.
        replay.note(k);
    }
    Ok(opened.content_json)
}

#[cfg(test)]
mod tests {
    use super::*;
    const CH: &str = "622108d3-0000-4000-8000-000000000001";

    fn member(seed: u8) -> Vault {
        let mut v = Vault::in_memory([seed; 32]);
        identity::ensure_identity(&mut v, None, 0).unwrap();
        v
    }

    #[test]
    fn set_key_arbitration_and_validation() {
        let mut v = member(1);
        let k1 = B64.encode([1u8; 32]);
        let k2 = B64.encode([2u8; 32]);
        assert_eq!(set_key(&mut v, CH, 1, &k1, "2026-11-25T00:00:00.000Z", None).unwrap(), "stored");
        assert_eq!(set_key(&mut v, CH, 1, &k1, "2026-11-25T00:00:00.000Z", None).unwrap(), "duplicate");
        assert_eq!(set_key(&mut v, CH, 1, &k2, "2026-11-25T00:00:00.000Z", None).unwrap(), "conflict");
        let fp2 = B64.encode(Sha256::digest([2u8; 32]));
        assert_eq!(set_key(&mut v, CH, 1, &k2, "2026-11-25T00:00:00.000Z", Some(&fp2)).unwrap(), "stored");
        assert_eq!(get_key_b64(&v, CH, 1).unwrap(), k2);
        assert!(set_key(&mut v, "not-a-uuid", 1, &k1, "2026-11-25T00:00:00.000Z", None).is_err());
        assert!(set_key(&mut v, CH, 0, &k1, "2026-11-25T00:00:00.000Z", None).is_err());
        assert!(set_key(&mut v, CH, 2, "AAAA", "2026-11-25T00:00:00.000Z", None).is_err());
        let r = rotate(&mut v, CH, None, 0).unwrap();
        assert_eq!(r.epoch, 2);
        assert_eq!(list_epochs(&v, CH), vec![1, 2]);
        assert_eq!(latest_rotates_at(&v, CH).unwrap(), "1970-01-08T00:00:00.000Z");
    }

    #[test]
    fn a_transfer_carries_every_key_and_installs_only_what_is_missing() {
        let mut a = member(1);
        let mut b = member(2);
        let (k1, k2, k3) = (B64.encode([1u8; 32]), B64.encode([2u8; 32]), B64.encode([3u8; 32]));
        set_key(&mut a, CH, 1, &k1, "2026-11-25T00:00:00.000Z", None).unwrap();
        set_key(&mut a, CH, 2, &k2, "2026-12-02T00:00:00.000Z", None).unwrap();
        let rec = export_all(&a);
        // b already holds epoch 1 with a DIFFERENT key: a transfer never replaces it.
        set_key(&mut b, CH, 1, &k3, "2026-11-25T00:00:00.000Z", None).unwrap();
        let r = install_transferred(&mut b, &rec).unwrap();
        assert_eq!(r["installed"], 1);
        assert_eq!(r["channels"], serde_json::json!([CH]));
        assert_eq!(get_key_b64(&b, CH, 1).unwrap(), k3, "the held key stays");
        assert_eq!(get_key_b64(&b, CH, 2).unwrap(), k2, "the missing epoch arrives");
        // A second delivery changes nothing; junk is ignored.
        assert_eq!(install_transferred(&mut b, &rec).unwrap()["installed"], 0);
        let junk = serde_json::json!({ "not-a-uuid": { "1": { "keyHex": "00", "rotatesAt": "x" } }, CH: { "0": {}, "9": { "keyHex": "zz", "rotatesAt": "2026-11-25T00:00:00.000Z" } } });
        assert_eq!(install_transferred(&mut b, &junk).unwrap()["installed"], 0);
    }

    #[test]
    fn discard_only_while_it_is_still_the_same_key() {
        let mut v = member(1);
        let k1 = B64.encode([1u8; 32]);
        set_key(&mut v, CH, 3, &k1, "2026-11-25T00:00:00.000Z", None).unwrap();
        let fp1 = fingerprint_of(&v, CH, 3).unwrap();
        let other = B64.encode(Sha256::digest([9u8; 32]));
        assert!(!discard_if_fingerprint(&mut v, CH, 3, &other).unwrap(), "another key's fingerprint keeps it");
        assert!(!discard_if_fingerprint(&mut v, CH, 4, &fp1).unwrap(), "no such epoch");
        assert_eq!(list_epochs(&v, CH), vec![3]);
        assert!(discard_if_fingerprint(&mut v, CH, 3, &fp1).unwrap());
        assert!(list_epochs(&v, CH).is_empty());
        assert!(!discard_if_fingerprint(&mut v, CH, 3, &fp1).unwrap(), "already gone");
    }

    #[test]
    fn member_to_member_roundtrip_binding_and_replay() {
        let mut alice = member(1);
        let mut bob = member(2);
        let k = B64.encode([7u8; 32]);
        for v in [&mut alice, &mut bob] {
            set_key(v, CH, 3, &k, "2026-11-25T00:00:00.000Z", None).unwrap();
        }
        let w = encrypt(&alice, r#"{"type":"text","text":"yo","client_msg_id":"m-1"}"#, CH, Some("alice"), Some("a-dev")).unwrap();
        assert_eq!(w.epoch, 3);
        let p = DecryptParams {
            channel_id: CH.into(),
            epoch: 3,
            nonce_b64: w.nonce_b64.clone(),
            ciphertext_b64: w.ciphertext_b64.clone(),
            signature_b64: w.signature_b64.clone(),
            sender_identity_pub_b64: identity::local_identity_pub(&alice).unwrap(),
            message_id: Some("row-1".into()),
            sender_user_id: Some("alice".into()),
            sender_device_id: Some("a-dev".into()),
        };
        let mut replay = ChannelReplay::load(&bob);
        assert_eq!(decrypt(&bob, &mut replay, &p).unwrap(), r#"{"type":"text","text":"yo","client_msg_id":"m-1"}"#);
        assert!(replay.dirty, "a new message grows the ledger");
        replay.persist(&mut bob);
        assert!(!replay.dirty);
        // Same row again: fine (re-poll), and it must NOT queue another whole-vault write.
        assert!(decrypt(&bob, &mut replay, &p).is_ok());
        assert!(!replay.dirty, "re-opening a seen message leaves the ledger clean");
        // Same ciphertext under another row id: replay.
        let replayed = DecryptParams { message_id: Some("row-2".into()), ..p };
        assert!(decrypt(&bob, &mut replay, &replayed).unwrap_err().contains("[E2EE:CHANNEL_REPLAY]"));
        // Impersonation: binding says alice, server row says mallory.
        let forged = DecryptParams { message_id: Some("row-3".into()), sender_user_id: Some("mallory".into()), ..replayed };
        assert!(decrypt(&bob, &mut replay, &forged).unwrap_err().contains("[E2EE:CHANNEL_BINDING]"));
        // Persisted ledger survives restart.
        replay.persist(&mut bob);
        let mut again = ChannelReplay::load(&bob);
        let p2 = DecryptParams { message_id: Some("row-9".into()), sender_user_id: Some("alice".into()), ..forged };
        assert!(decrypt(&bob, &mut again, &p2).unwrap_err().contains("[E2EE:CHANNEL_REPLAY]"));
        // A launch defers reading the ledger: the first decrypt reads it, so the replay is still caught.
        let mut deferred = ChannelReplay::deferred();
        assert!(deferred.is_pending());
        deferred.persist(&mut bob); // nothing loaded yet: must not write an empty ledger over the real one
        assert!(decrypt(&bob, &mut deferred, &p2).unwrap_err().contains("[E2EE:CHANNEL_REPLAY]"));
        assert!(!deferred.is_pending());
    }

    #[test]
    fn a_deferred_ledger_never_overwrites_and_warms_to_the_saved_one() {
        let mut v = member(5);
        let list: Vec<(String, String)> = (0..100).map(|i| (format!("k{i}"), format!("m{i}"))).collect();
        v.set(CHANNEL_REPLAY_KEY, &serde_json::to_string(&list).unwrap()).unwrap();
        let mut r = ChannelReplay::deferred();
        r.dirty = true;
        r.persist(&mut v);
        assert_eq!(v.get(CHANNEL_REPLAY_KEY).map(|s| serde_json::from_str::<Vec<(String, String)>>(s).unwrap().len()), Some(100));
        r.ensure_loaded(&v);
        assert!(r.has_seen("k0") && r.has_seen("k99") && !r.has_seen("k100"));
        r.note("k100".into());
        r.note("k100".into());
        assert_eq!(r.order.len(), 101, "a key is recorded once");
    }

    fn seg_vault(name: &str) -> (Vault, PathBuf) {
        let d = std::env::temp_dir().join(format!("cl-seg-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join("secure-store.json");
        (Vault::open(Some(p), Some([8u8; 32])).unwrap(), d)
    }
    fn fill(r: &mut ChannelReplay, from: usize, to: usize) {
        let mut m = r.ledger.entries().clone();
        for i in from..to {
            let k = format!("k{i:06}");
            m.insert(k.clone(), format!("m{i}"));
            r.order.push(k.clone());
            r.seen.insert(k);
            r.dirty = true;
        }
        r.ledger = ReplayLedger::from_entries(m);
    }
    fn files(d: &std::path::Path) -> Vec<String> {
        let mut f: Vec<String> = std::fs::read_dir(d.join(REPLAY_DIR)).map(|r| r.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.ends_with(".json")).collect()).unwrap_or_default();
        f.sort();
        f
    }

    #[test]
    fn segments_write_only_the_newest_file_and_reload_in_order() {
        let (mut v, d) = seg_vault("append");
        let mut r = ChannelReplay::load(&v);
        fill(&mut r, 0, 2_500);
        r.persist(&mut v);
        assert_eq!(files(&d), vec!["seg-0000000000.json", "seg-0000000001.json", "seg-0000000002.json"]);
        let before: Vec<_> = (0..2).map(|s| std::fs::metadata(d.join(REPLAY_DIR).join(replay_segments::seg_file(s))).unwrap().modified().unwrap()).collect();
        std::thread::sleep(std::time::Duration::from_millis(30));
        fill(&mut r, 2_500, 2_600);
        r.persist(&mut v);
        let after: Vec<_> = (0..2).map(|s| std::fs::metadata(d.join(REPLAY_DIR).join(replay_segments::seg_file(s))).unwrap().modified().unwrap()).collect();
        assert_eq!(before, after, "full segments are not touched by a new message");
        let again = ChannelReplay::load(&v);
        assert_eq!(again.order.len(), 2_600);
        assert_eq!(again.order[0], "k000000");
        assert_eq!(again.order[2_599], "k002599");
        assert!(!again.blocked);
        assert!(v.get(CHANNEL_REPLAY_KEY).is_none(), "nothing in the vault");
    }

    #[test]
    fn segments_drop_the_oldest_whole_file_past_the_cap_and_never_shrink_below_it() {
        let (mut v, d) = seg_vault("trim");
        let mut r = ChannelReplay::load(&v);
        fill(&mut r, 0, CHANNEL_REPLAY_MAX + 2_500);
        r.persist(&mut v);
        let f = files(&d);
        // 32,500 entries: segments 0 and 1 hold 2,000 that are not needed to keep 30,000.
        assert_eq!(f.first().unwrap(), "seg-0000000002.json");
        assert_eq!(f.len(), 31);
        let again = ChannelReplay::load(&v);
        assert!(again.order.len() >= CHANNEL_REPLAY_MAX && again.order.len() < CHANNEL_REPLAY_MAX + 1000);
        assert_eq!(again.order.last().unwrap(), &format!("k{:06}", CHANNEL_REPLAY_MAX + 2_499));
    }

    #[test]
    fn a_legacy_vault_ledger_moves_into_segments_and_is_then_dropped() {
        let (mut v, d) = seg_vault("migrate");
        let list: Vec<(String, String)> = (0..1_500).map(|i| (format!("k{i:06}"), format!("m{i}"))).collect();
        v.set(CHANNEL_REPLAY_KEY, &serde_json::to_string(&list).unwrap()).unwrap();
        let mut r = ChannelReplay::load(&v);
        assert!(files(&d).is_empty(), "loading alone writes nothing");
        r.persist(&mut v); // writes the segments
        assert_eq!(files(&d).len(), 2);
        assert!(v.get(CHANNEL_REPLAY_KEY).is_some(), "still there until every entry is on disk");
        r.persist(&mut v); // next beat: safe to drop
        assert!(v.get(CHANNEL_REPLAY_KEY).is_none());
        v.flush().unwrap();
        let again = ChannelReplay::load(&v);
        assert_eq!(again.order.len(), 1_500);
        assert!(again.has_seen("k001499"));
    }

    #[test]
    fn one_unreadable_segment_is_set_aside_and_saving_carries_on() {
        let (mut v, d) = seg_vault("quarantine");
        let mut r = ChannelReplay::load(&v);
        fill(&mut r, 0, 2_500);
        r.persist(&mut v);
        let p = d.join(REPLAY_DIR).join(replay_segments::seg_file(0));
        std::fs::write(&p, b"garbage").unwrap();
        let mut again = ChannelReplay::load(&v);
        assert!(!again.blocked, "a file that proves bad under the right key does not stop saving");
        assert!(again.has_seen("k002000") && !again.has_seen("k000010"));
        assert!(std::fs::read_dir(d.join(REPLAY_DIR)).unwrap().filter_map(|e| e.ok()).any(|e| e.file_name().to_string_lossy().contains(".unreadable-")));
        fill(&mut again, 5_000, 5_010);
        again.persist(&mut v);
        let third = ChannelReplay::load(&v);
        assert!(third.has_seen("k005005") && third.has_seen("k002000"));
    }

    #[test]
    fn a_segment_that_cannot_be_read_still_blocks_writes() {
        let (mut v, d) = seg_vault("blocked");
        let mut r = ChannelReplay::load(&v);
        fill(&mut r, 0, 1_200);
        r.persist(&mut v);
        let p = d.join(REPLAY_DIR).join(replay_segments::seg_file(0));
        std::fs::remove_file(&p).unwrap();
        std::fs::create_dir(&p).unwrap(); // a folder where a file should be: read fails
        let mut again = ChannelReplay::load(&v);
        assert!(again.blocked);
        fill(&mut again, 5_000, 5_010);
        again.persist(&mut v);
        assert_eq!(files(&d).len(), 2, "nothing new was written (seg 0 is the folder, seg 1 the old file)");
    }

    #[test]
    fn files_from_an_earlier_vault_key_are_moved_aside_and_the_ledger_saves_again() {
        let (mut v, d) = seg_vault("stale");
        let mut r = ChannelReplay::load(&v);
        fill(&mut r, 0, 1_500);
        r.persist(&mut v);
        assert!(v.get(LEDGER_ANCHOR_KEY).is_some());
        // A new vault under another key, same profile folder (any re-key path except the factory-reset hook).
        let fresh = Vault::open(Some(d.join("secure-store-2.json")), Some([9u8; 32])).unwrap();
        let mut again = ChannelReplay::load(&fresh);
        assert!(!again.blocked && again.order.is_empty());
        assert!(std::fs::read_dir(&d).unwrap().filter_map(|e| e.ok()).any(|e| e.file_name().to_string_lossy().starts_with(&format!("{REPLAY_DIR}.stale-"))));
        let mut fresh = fresh;
        fill(&mut again, 0, 50);
        again.persist(&mut fresh);
        assert_eq!(files(&d), vec!["seg-0000000000.json"]);
        assert_eq!(ChannelReplay::load(&fresh).order.len(), 50);
    }

    #[test]
    fn a_factory_reset_deletes_the_segment_folder() {
        let (mut v, d) = seg_vault("reset");
        let mut r = ChannelReplay::load(&v);
        fill(&mut r, 0, 100);
        r.persist(&mut v);
        assert_eq!(files(&d).len(), 1);
        delete_replay_dir(&v);
        assert!(!d.join(REPLAY_DIR).exists());
    }

    #[test]
    fn leftover_temp_files_are_removed_at_load() {
        let (mut v, d) = seg_vault("tmp");
        let mut r = ChannelReplay::load(&v);
        fill(&mut r, 0, 10);
        r.persist(&mut v);
        let t = d.join(REPLAY_DIR).join("seg-0000000000.json.tmp");
        std::fs::write(&t, b"x").unwrap();
        let _ = ChannelReplay::load(&v);
        assert!(!t.exists());
    }

    #[test]
    fn a_gap_or_a_stale_vault_entry_is_renumbered_not_trusted() {
        let (mut v, d) = seg_vault("repair");
        let mut r = ChannelReplay::load(&v);
        fill(&mut r, 0, 3_000);
        r.persist(&mut v);
        std::fs::remove_file(d.join(REPLAY_DIR).join(replay_segments::seg_file(1))).unwrap();
        let mut again = ChannelReplay::load(&v);
        assert_eq!(again.order.len(), 2_000);
        again.persist(&mut v);
        assert_eq!(files(&d), vec!["seg-0000000000.json", "seg-0000000001.json"]);
        let third = ChannelReplay::load(&v);
        assert_eq!(third.order.len(), 2_000);
        assert!(third.has_seen("k000000") && third.has_seen("k002999") && !third.has_seen("k001500"));
    }

    #[test]
    fn a_failed_write_is_redone_and_an_older_job_never_lands_over_a_newer_one() {
        let (mut v, d) = seg_vault("jobs");
        let mut r = ChannelReplay::load(&v);
        fill(&mut r, 0, 100);
        let old = r.take_job(&mut v).unwrap();
        fill(&mut r, 100, 200);
        let newer = r.take_job(&mut v).unwrap();
        newer.run().unwrap();
        old.run().unwrap();
        assert_eq!(ChannelReplay::load(&v).order.len(), 200);
        // A job that never ran: the next take still covers it.
        fill(&mut r, 200, 250);
        let _lost = r.take_job(&mut v).unwrap();
        fill(&mut r, 250, 260);
        r.take_job(&mut v).unwrap().run().unwrap();
        assert_eq!(ChannelReplay::load(&v).order.len(), 260);
        drop(d);
    }

    #[test]
    fn the_key_cache_follows_the_vault_and_batches_match_single_calls() {
        let mut alice = member(1);
        let mut bob = member(2);
        let k = B64.encode([7u8; 32]);
        for v in [&mut alice, &mut bob] {
            set_key(v, CH, 3, &k, "2026-11-25T00:00:00.000Z", None).unwrap();
        }
        let mut replay = ChannelReplay::load(&bob);
        let mk = |i: usize| {
            let w = encrypt(&alice, &format!(r#"{{"type":"text","text":"m{i}"}}"#), CH, Some("alice"), Some("a-dev")).unwrap();
            DecryptParams {
                channel_id: CH.into(),
                epoch: 3,
                nonce_b64: w.nonce_b64,
                ciphertext_b64: w.ciphertext_b64,
                signature_b64: w.signature_b64,
                sender_identity_pub_b64: identity::local_identity_pub(&alice).unwrap(),
                message_id: Some(format!("row-{i}")),
                sender_user_id: Some("alice".into()),
                sender_device_id: Some("a-dev".into()),
            }
        };
        let p0 = mk(0);
        assert!(decrypt(&bob, &mut replay, &p0).is_ok());
        // Key replaced under the same epoch (split-brain repair): the cache must not serve the old one.
        let k2 = B64.encode([9u8; 32]);
        let fp2 = B64.encode(Sha256::digest([9u8; 32]));
        set_key(&mut bob, CH, 3, &k2, "2026-11-25T00:00:00.000Z", Some(&fp2)).unwrap();
        assert!(decrypt(&bob, &mut replay, &mk(1)).is_err(), "old key no longer opens");
        // Key discarded: missing, not served from the cache.
        discard(&mut bob, CH, 3).unwrap();
        assert!(decrypt(&bob, &mut replay, &mk(2)).unwrap_err().contains("not in local store"));
    }

    /// `cargo test --release --no-default-features --lib ledger_save_bench -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn ledger_save_bench() {
        use std::time::Instant;
        let (mut v, d) = seg_vault("bench");
        for i in 0..400 {
            v.set_deferred(&format!("chan_key_{i}"), &"k".repeat(120)).unwrap();
        }
        let mut r = ChannelReplay::load(&v);
        fill(&mut r, 0, CHANNEL_REPLAY_MAX);
        r.persist(&mut v);
        // OLD: the whole ledger as one vault entry, then the whole vault.
        let list: Vec<(String, String)> = (0..CHANNEL_REPLAY_MAX).map(|i| (format!("{:064x}", i * 7919), format!("{:016x}", i))).collect();
        for round in 0..3 {
            let t = Instant::now();
            let json = serde_json::to_string(&list).unwrap();
            v.set_deferred("__old_ledger__", &json).unwrap();
            let job = v.take_flush().unwrap();
            let under_lock = t.elapsed();
            let t = Instant::now();
            job.run().unwrap();
            eprintln!("OLD round {round}: under lock {under_lock:?}; write+fsync {:?}", t.elapsed());
        }
        // NEW: one new message.
        for round in 0..3 {
            fill(&mut r, 100_000 + round, 100_001 + round);
            let t = Instant::now();
            let job = r.take_job(&mut v).unwrap();
            let under_lock = t.elapsed();
            let t = Instant::now();
            job.run().unwrap();
            eprintln!("NEW round {round}: under lock {under_lock:?}; write+fsync {:?}", t.elapsed());
        }
        drop(d);
    }
}
