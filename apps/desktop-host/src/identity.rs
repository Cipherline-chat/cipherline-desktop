//! Port of `apps/desktop/electron/signal-identity.ts`: this device's Ed25519
//! identity, signed prekeys (SPK) and one-time prekeys (OTP), stored in the
//! vault under the SAME key names Electron uses, so a later profile migration
//! is a straight copy.
//!
//! Formats: private keys are hex of the raw 32 bytes (Ed25519 = seed),
//! public keys are base64 of the raw 32 bytes, SPK signatures are Ed25519 over
//! the raw SPK public key bytes. Crypto primitives come from `cl-crypto`.
//!
//! Policy constants and the rotation/retirement rules are copied verbatim.

use crate::vault::{Vault, VaultError};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use cl_crypto::keys;
use rand_core::{OsRng, RngCore};
use serde::Serialize;
use std::collections::HashSet;
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroizing;

pub const DAY_MS: i64 = 24 * 60 * 60 * 1000;
pub const SPK_RETENTION_MS: i64 = 35 * DAY_MS;
pub const SERVER_ENVELOPE_RETENTION_MS: i64 = 30 * DAY_MS;
pub const SPK_ROTATE_AFTER_MS: i64 = 25 * DAY_MS;
pub const OTP_UPLOAD_CAP: usize = 200;
pub const OTP_BATCH: u32 = 100;
const OTP_PRIV_PREFIX: &str = "otp_priv_";
const OTP_MINT_PREFIX: &str = "otp_mint_";
const SPK_CREATED_PREFIX: &str = "signed_prekey_created_";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SignedPrekeyOut {
    pub id: u32,
    pub pub_b64: String,
    pub sig_b64: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct OtpOut {
    pub prekey_id: u32,
    pub prekey_pub_b64: String,
}

/// `IdentityBundle` in signal-identity.ts.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct IdentityBundle {
    pub identity_key_pub_b64: String,
    pub registration_id: u32,
    pub signed_prekey: SignedPrekeyOut,
    pub one_time_prekeys: Vec<OtpOut>,
}

#[derive(Debug, thiserror::Error)]
pub enum IdentityError {
    #[error("[E2EE] Identity not initialized — cannot generate rotation bundle")]
    NotInitialized,
    #[error("stored key is malformed: {0}")]
    BadKey(&'static str),
    #[error(transparent)]
    Vault(#[from] VaultError),
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
fn unhex32(s: &str) -> Option<Zeroizing<[u8; 32]>> {
    if s.len() != 64 {
        return None;
    }
    let mut out = Zeroizing::new([0u8; 32]);
    for i in 0..32 {
        out[i] = u8::from_str_radix(s.get(i * 2..i * 2 + 2)?, 16).ok()?;
    }
    Some(out)
}

struct Pair {
    priv_hex: String,
    pub_b64: String,
}
fn x25519_pair() -> Pair {
    let (sk, pk) = keys::generate_x25519();
    Pair { priv_hex: hex(sk.as_ref()), pub_b64: pk }
}
fn x25519_pub_from_priv_hex(priv_hex: &str) -> Option<String> {
    let sk = StaticSecret::from(*unhex32(priv_hex)?);
    Some(B64.encode(PublicKey::from(&sk).as_bytes()))
}
fn signing_key(v: &Vault) -> Result<ed25519_dalek::SigningKey, IdentityError> {
    let seed = unhex32(v.get("identity_priv").ok_or(IdentityError::NotInitialized)?)
        .ok_or(IdentityError::BadKey("identity_priv"))?;
    keys::ed25519_signing_key(seed.as_ref()).map_err(|_| IdentityError::BadKey("identity_priv"))
}
fn sign_b64(v: &Vault, data: &[u8]) -> Result<String, IdentityError> {
    Ok(B64.encode(keys::sign(&signing_key(v)?, data)))
}

fn parse_id(s: &str) -> Option<u32> {
    // Mirrors `Number.isSafeInteger(id) && id > 0 && String(id) === digits`.
    let id: u32 = s.parse().ok()?;
    (id > 0 && id.to_string() == s).then_some(id)
}

pub fn held_otp_ids(v: &Vault) -> Vec<u32> {
    v.keys_with_prefix(OTP_PRIV_PREFIX).filter_map(|k| parse_id(&k[OTP_PRIV_PREFIX.len()..])).collect()
}

pub fn lowest_held_otp_id(v: &Vault) -> Option<u32> {
    held_otp_ids(v).into_iter().min()
}

fn spk_ids(v: &Vault) -> Vec<u32> {
    v.keys_with_prefix("signed_prekey_priv_").filter_map(|k| k["signed_prekey_priv_".len()..].parse().ok()).collect()
}

fn active_spk_id(v: &Vault) -> Option<u32> {
    v.get("signed_prekey_active_id")?.parse().ok()
}

pub fn local_identity_pub(v: &Vault) -> Option<String> {
    v.get("identity_pub").map(str::to_owned)
}

/// `signIdentityMessage`: Ed25519 over the UTF-8 message, base64.
pub fn sign_identity_message(v: &Vault, message: &str) -> Option<String> {
    sign_b64(v, message.as_bytes()).ok()
}

/// electron/ruleset-sign.ts: the domain prefix every rule-set signature covers, and the byte cap.
pub const RULESET_SIGN_PREFIX: &str = "cipherline.ruleset.sig.v1\0";
pub const RULESET_SIGN_MAX_BYTES: usize = 1024 * 1024 + 256;

/// `signRuleSet` (electron/ruleset-sign.ts `signRuleSetBytes`): Ed25519 over bytes that carry the rule-set domain prefix
/// followed by a JSON object, and nothing else, so this can never sign a device / recovery / approval message.
/// Some((identityPub, sig)) or None (bad input or no identity).
pub fn sign_rule_set(v: &Vault, bytes_b64: &str) -> Option<(String, String)> {
    if bytes_b64.is_empty() || bytes_b64.len() > RULESET_SIGN_MAX_BYTES.div_ceil(3) * 4 + 8 {
        return None;
    }
    let body = bytes_b64.trim_end_matches('=');
    if bytes_b64.len() - body.len() > 2 || !body.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'+' || c == b'/') {
        return None;
    }
    let bytes = B64.decode(bytes_b64).ok()?;
    if bytes.is_empty() || bytes.len() > RULESET_SIGN_MAX_BYTES {
        return None;
    }
    let text = std::str::from_utf8(&bytes).ok()?;
    let doc = text.strip_prefix(RULESET_SIGN_PREFIX)?;
    if !doc.starts_with('{') || !doc.ends_with('}') {
        return None;
    }
    let pub_b64 = local_identity_pub(v)?;
    let sig = sign_identity_message(v, text)?;
    Some((pub_b64, sig))
}

fn sanitize(ids: Option<&[i64]>) -> Option<HashSet<u32>> {
    ids.map(|ids| ids.iter().filter(|&&n| n > 0 && n <= u32::MAX as i64).map(|&n| n as u32).collect())
}

/// `ensureSignalIdentity`: generate on first run, else rebuild the bundle.
pub fn ensure_identity(v: &mut Vault, unclaimed: Option<&[i64]>, now_ms: i64) -> Result<(bool, IdentityBundle), IdentityError> {
    let gate = sanitize(unclaimed);
    v.batch(|v| {
        if v.get("identity_priv").is_none() || v.get("registration_id").is_none() {
            return generate(v, now_ms).map(|b| (true, b));
        }
        build_bundle(v, gate.as_ref()).map(|b| (false, b))
    })?
}

fn generate(v: &mut Vault, now_ms: i64) -> Result<IdentityBundle, IdentityError> {
    let ident = keys::generate_ed25519();
    let ident_pub = B64.encode(ident.verifying_key().as_bytes());
    // crypto.randomInt(1, 16380): uniform in [1, 16380).
    let registration_id = 1 + (OsRng.next_u32() % 16379);
    let spk = x25519_pair();
    let spk_sig = B64.encode(keys::sign(&ident, &B64.decode(&spk.pub_b64).expect("b64")));
    v.set("identity_priv", &hex(ident.as_bytes()))?;
    v.set("identity_pub", &ident_pub)?;
    v.set("registration_id", &registration_id.to_string())?;
    v.set("signed_prekey_priv_1", &spk.priv_hex)?;
    v.set("signed_prekey_pub_1", &spk.pub_b64)?;
    v.set("signed_prekey_sig_1", &spk_sig)?;
    v.set(&format!("{SPK_CREATED_PREFIX}1"), &now_ms.to_string())?;
    v.set("signed_prekey_active_id", "1")?;
    let mut otps = Vec::with_capacity(OTP_BATCH as usize);
    for i in 1..=OTP_BATCH {
        let p = x25519_pair();
        v.set(&format!("otp_priv_{i}"), &p.priv_hex)?;
        v.set(&format!("otp_pub_{i}"), &p.pub_b64)?;
        otps.push(OtpOut { prekey_id: i, prekey_pub_b64: p.pub_b64 });
    }
    v.set("otp_max_id", &OTP_BATCH.to_string())?;
    v.set(&format!("{OTP_MINT_PREFIX}1"), &now_ms.to_string())?;
    Ok(IdentityBundle {
        identity_key_pub_b64: ident_pub,
        registration_id,
        signed_prekey: SignedPrekeyOut { id: 1, pub_b64: spk.pub_b64, sig_b64: spk_sig },
        one_time_prekeys: otps,
    })
}

fn current_spk(v: &mut Vault, spk_id: u32) -> Result<SignedPrekeyOut, IdentityError> {
    let pub_b64 = match v.get(&format!("signed_prekey_pub_{spk_id}")) {
        Some(p) => p.to_owned(),
        None => x25519_pub_from_priv_hex(v.get(&format!("signed_prekey_priv_{spk_id}")).ok_or(IdentityError::BadKey("spk"))?)
            .ok_or(IdentityError::BadKey("spk"))?,
    };
    let sig_b64 = match v.get(&format!("signed_prekey_sig_{spk_id}")) {
        Some(s) => s.to_owned(),
        None => {
            let s = sign_b64(v, &B64.decode(&pub_b64).map_err(|_| IdentityError::BadKey("spk pub"))?)?;
            v.set(&format!("signed_prekey_sig_{spk_id}"), &s)?;
            s
        }
    };
    Ok(SignedPrekeyOut { id: spk_id, pub_b64, sig_b64 })
}

/// Held OTPs ≤ `max_id` (and in the unclaimed gate, when given), newest first, capped.
fn carried_otps(v: &mut Vault, max_id: u32, gate: Option<&HashSet<u32>>, persist_derived: bool) -> Vec<OtpOut> {
    let mut ids: Vec<u32> = held_otp_ids(v).into_iter().filter(|id| *id <= max_id && gate.is_none_or(|g| g.contains(id))).collect();
    ids.sort_unstable_by(|a, b| b.cmp(a));
    let mut out = Vec::new();
    for id in ids {
        if out.len() >= OTP_UPLOAD_CAP {
            break;
        }
        let pub_b64 = match v.get(&format!("otp_pub_{id}")) {
            Some(p) => p.to_owned(),
            None => {
                let Some(p) = v.get(&format!("otp_priv_{id}")).and_then(x25519_pub_from_priv_hex) else { continue };
                if persist_derived {
                    let _ = v.set(&format!("otp_pub_{id}"), &p);
                }
                p
            }
        };
        out.push(OtpOut { prekey_id: id, prekey_pub_b64: pub_b64 });
    }
    out
}

fn build_bundle(v: &mut Vault, gate: Option<&HashSet<u32>>) -> Result<IdentityBundle, IdentityError> {
    let identity_key_pub_b64 = v.get("identity_pub").ok_or(IdentityError::NotInitialized)?.to_owned();
    let registration_id = v.get("registration_id").and_then(|s| s.parse().ok()).ok_or(IdentityError::BadKey("registration_id"))?;
    let spk_id = active_spk_id(v).ok_or(IdentityError::BadKey("signed_prekey_active_id"))?;
    let signed_prekey = current_spk(v, spk_id)?;
    let one_time_prekeys = match v.get("otp_max_id").and_then(|s| s.parse::<u32>().ok()) {
        Some(max) => carried_otps(v, max, gate, true),
        None => Vec::new(),
    };
    Ok(IdentityBundle { identity_key_pub_b64, registration_id, signed_prekey, one_time_prekeys })
}

#[derive(Debug, Default, Clone)]
pub struct RotationOptions {
    pub rotate_spk: Option<bool>,
    pub unclaimed_prekey_ids: Option<Vec<i64>>,
    pub retired_prekey_ids: Option<Vec<i64>>,
    /// Present = status-aware mode (`StatusAwareRotationOptions`).
    pub otp_pool_low: Option<bool>,
}

fn spk_rotation_due(v: &mut Vault, spk_id: u32, now_ms: i64) -> Result<bool, IdentityError> {
    let key = format!("{SPK_CREATED_PREFIX}{spk_id}");
    match v.get(&key).and_then(|s| s.parse::<f64>().ok()).filter(|c| c.is_finite() && *c <= now_ms as f64) {
        Some(created) => Ok(now_ms as f64 - created >= SPK_ROTATE_AFTER_MS as f64),
        None => {
            v.set(&key, &now_ms.to_string())?;
            Ok(false)
        }
    }
}

fn mint_table(v: &Vault) -> Vec<(u32, f64)> {
    let mut rows: Vec<(u32, f64)> = v
        .keys_with_prefix(OTP_MINT_PREFIX)
        .filter_map(|k| Some((k[OTP_MINT_PREFIX.len()..].parse().ok()?, v.get(k)?.parse::<f64>().ok().filter(|t| t.is_finite())?)))
        .collect();
    rows.sort_by_key(|r| r.0);
    rows
}

fn may_retire(id: u32, table: &[(u32, f64)], now_ms: i64) -> bool {
    // Mint time = the latest batch start ≤ id. Unknown = keep (never retire on doubt).
    match table.iter().rev().find(|(start, _)| *start <= id) {
        Some((_, minted)) => now_ms as f64 - minted > SERVER_ENVELOPE_RETENTION_MS as f64,
        None => false,
    }
}

fn prune_mint_stamps(v: &mut Vault) -> Result<(), IdentityError> {
    let mut starts: Vec<u32> = v.keys_with_prefix(OTP_MINT_PREFIX).filter_map(|k| k[OTP_MINT_PREFIX.len()..].parse().ok()).collect();
    starts.sort_unstable();
    let mut held = held_otp_ids(v);
    held.sort_unstable();
    for (i, from) in starts.iter().enumerate() {
        let to = starts.get(i + 1).map(|n| n - 1).unwrap_or(u32::MAX);
        let lo = held.partition_point(|h| h < from);
        if !(lo < held.len() && held[lo] <= to) {
            v.delete(&format!("{OTP_MINT_PREFIX}{from}"))?;
        }
    }
    Ok(())
}

/// `pruneSupersededSignedPrekeys`: drop SPKs superseded > SPK_RETENTION_MS ago.
pub fn prune_superseded_spks(v: &mut Vault, now_ms: i64) -> Result<Vec<u32>, IdentityError> {
    let Some(active) = active_spk_id(v) else { return Ok(vec![]) };
    let iso = |ms: i64| chrono_iso(ms);
    let mut deleted = Vec::new();
    for id in spk_ids(v) {
        let sup = format!("signed_prekey_superseded_{id}");
        if id == active {
            v.delete(&sup)?;
            continue;
        }
        match v.get(&sup).and_then(parse_iso_ms) {
            Some(stamp) if stamp <= now_ms => {
                if now_ms - stamp > SPK_RETENTION_MS {
                    for k in ["signed_prekey_priv_", "signed_prekey_pub_", "signed_prekey_sig_", "signed_prekey_superseded_", SPK_CREATED_PREFIX] {
                        v.delete(&format!("{k}{id}"))?;
                    }
                    deleted.push(id);
                }
            }
            _ => v.set(&sup, &iso(now_ms))?,
        }
    }
    Ok(deleted)
}

/// `generateRotationBundle`. Returns `None` only in status-aware mode when
/// nothing is due (pool not low, SPK not due).
pub fn rotation_bundle(v: &mut Vault, opts: &RotationOptions, now_ms: i64) -> Result<Option<IdentityBundle>, IdentityError> {
    let rotate_spk = opts.rotate_spk != Some(false);
    let status_aware = opts.otp_pool_low.is_some();
    let otp_pool_low = opts.otp_pool_low == Some(true);
    let unclaimed = sanitize(opts.unclaimed_prekey_ids.as_deref());
    let retired = sanitize(opts.retired_prekey_ids.as_deref());
    v.batch(|v| {
        if v.get("identity_priv").is_none() || v.get("identity_pub").is_none() || v.get("registration_id").is_none() {
            return Err(IdentityError::NotInitialized);
        }
        let cur_spk: u32 = active_spk_id(v).unwrap_or(1);
        let spk_due = if status_aware { rotate_spk && spk_rotation_due(v, cur_spk, now_ms)? } else { rotate_spk };
        if status_aware && !otp_pool_low && !spk_due {
            return Ok(None);
        }
        let mint_otps = !status_aware || otp_pool_low;
        let cur_max: u32 = v.get("otp_max_id").and_then(|s| s.parse().ok()).unwrap_or(OTP_BATCH);

        let mut new_otps = Vec::new();
        let mint_batch = |v: &mut Vault, new_otps: &mut Vec<OtpOut>| -> Result<(), IdentityError> {
            for n in 0..OTP_BATCH {
                let i = cur_max + 1 + n;
                let p = x25519_pair();
                v.set(&format!("otp_priv_{i}"), &p.priv_hex)?;
                v.set(&format!("otp_pub_{i}"), &p.pub_b64)?;
                new_otps.push(OtpOut { prekey_id: i, prekey_pub_b64: p.pub_b64 });
            }
            v.set(&format!("{OTP_MINT_PREFIX}{}", cur_max + 1), &now_ms.to_string())?;
            v.set("otp_max_id", &(cur_max + OTP_BATCH).to_string())?;
            Ok(())
        };
        if mint_otps {
            mint_batch(v, &mut new_otps)?;
        }
        if let Some(retired) = retired.as_ref().filter(|r| !r.is_empty()) {
            let table = mint_table(v);
            let mut ids: Vec<_> = retired.iter().copied().collect();
            ids.sort_unstable();
            for id in ids {
                if unclaimed.as_ref().is_some_and(|u| u.contains(&id)) || !may_retire(id, &table, now_ms) {
                    continue;
                }
                v.delete(&format!("otp_priv_{id}"))?;
                v.delete(&format!("otp_pub_{id}"))?;
            }
        }
        prune_mint_stamps(v)?;
        let carried = carried_otps(v, cur_max, unclaimed.as_ref(), false);
        if !mint_otps && carried.is_empty() {
            mint_batch(v, &mut new_otps)?;
        }
        let mut all: Vec<OtpOut> = new_otps.into_iter().chain(carried).collect();
        all.truncate(OTP_UPLOAD_CAP);

        let identity_key_pub_b64 = v.get("identity_pub").unwrap().to_owned();
        let registration_id = v.get("registration_id").and_then(|s| s.parse().ok()).ok_or(IdentityError::BadKey("registration_id"))?;
        let signed_prekey = if spk_due {
            let new_id = cur_spk + 1;
            let spk = x25519_pair();
            let sig = sign_b64(v, &B64.decode(&spk.pub_b64).expect("b64"))?;
            v.set(&format!("signed_prekey_superseded_{cur_spk}"), &chrono_iso(now_ms))?;
            v.set(&format!("signed_prekey_priv_{new_id}"), &spk.priv_hex)?;
            v.set(&format!("signed_prekey_pub_{new_id}"), &spk.pub_b64)?;
            v.set(&format!("signed_prekey_sig_{new_id}"), &sig)?;
            v.set(&format!("{SPK_CREATED_PREFIX}{new_id}"), &now_ms.to_string())?;
            v.set("signed_prekey_active_id", &new_id.to_string())?;
            prune_superseded_spks(v, now_ms)?;
            SignedPrekeyOut { id: new_id, pub_b64: spk.pub_b64, sig_b64: sig }
        } else {
            current_spk(v, cur_spk)?
        };
        Ok(Some(IdentityBundle { identity_key_pub_b64, registration_id, signed_prekey, one_time_prekeys: all }))
    })?
}

/// Every retained SPK as (id, private bytes), active first then newest first
/// (desktop's `SpkCandidateOrder` default before it learns a success order).
pub fn spk_candidates(v: &Vault) -> Vec<(u32, Zeroizing<[u8; 32]>)> {
    let active = active_spk_id(v);
    let mut ids = spk_ids(v);
    ids.sort_unstable_by(|a, b| (Some(*b) == active).cmp(&(Some(*a) == active)).then(b.cmp(a)));
    ids.into_iter()
        .filter_map(|id| Some((id, unhex32(v.get(&format!("signed_prekey_priv_{id}"))?)?)))
        .collect()
}

pub fn otp_private(v: &Vault, id: u32) -> Option<Zeroizing<[u8; 32]>> {
    unhex32(v.get(&format!("otp_priv_{id}"))?)
}

pub fn identity_signing_key(v: &Vault) -> Result<ed25519_dalek::SigningKey, IdentityError> {
    signing_key(v)
}

// ── ISO-8601 (`new Date(ms).toISOString()`) without a date crate ───────────
pub fn chrono_iso(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let milli = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let sod = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{milli:03}Z", sod / 3600, (sod / 60) % 60, sod % 60)
}
pub fn parse_iso_ms(s: &str) -> Option<i64> {
    // Accepts the toISOString shape only (what we and Electron write).
    let b = s.as_bytes();
    if b.len() != 24 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' || b[19] != b'.' || b[23] != b'Z' {
        return None;
    }
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let days = days_from_civil(n(0..4)?, n(5..7)?, n(8..10)?);
    Some(((days * 86_400 + n(11..13)? * 3600 + n(14..16)? * 60 + n(17..19)?) * 1000) + n(20..23)?)
}
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;
    const T0: i64 = 1_763_000_000_000;

    #[test]
    fn rule_sets_are_the_only_thing_sign_rule_set_signs() {
        let mut v = Vault::in_memory([1; 32]);
        assert_eq!(sign_rule_set(&v, &B64.encode(format!("{RULESET_SIGN_PREFIX}{{}}"))), None, "no identity yet");
        ensure_identity(&mut v, None, T0).unwrap();
        let msg = format!("{RULESET_SIGN_PREFIX}{{\"rules\":[]}}");
        let (pubk, sig) = sign_rule_set(&v, &B64.encode(&msg)).unwrap();
        assert_eq!(Some(pubk.clone()), local_identity_pub(&v));
        assert!(cl_crypto::keys::verify(&pubk, msg.as_bytes(), &B64.decode(sig).unwrap()));
        for bad in [
            B64.encode("cipherline-device-register:v1:u:p:1"),          // another protocol's message
            B64.encode("{\"rules\":[]}"),                                 // no prefix
            B64.encode(format!("{RULESET_SIGN_PREFIX}[1]")),             // not an object
            B64.encode([0xffu8, 0xfe]),                                  // not UTF-8
            "not base64!".to_owned(),
            String::new(),
            B64.encode(format!("{RULESET_SIGN_PREFIX}{{{}}}", "a".repeat(RULESET_SIGN_MAX_BYTES))), // too big
        ] {
            assert_eq!(sign_rule_set(&v, &bad), None, "{}", &bad[..bad.len().min(40)]);
        }
    }

    #[test]
    fn first_run_generates_a_verifiable_bundle_then_is_stable() {
        let mut v = Vault::in_memory([1; 32]);
        let (is_new, b) = ensure_identity(&mut v, None, T0).unwrap();
        assert!(is_new);
        assert!((1..16380).contains(&b.registration_id));
        assert_eq!(b.signed_prekey.id, 1);
        assert_eq!(b.one_time_prekeys.len(), 100);
        assert!(cl_crypto::identity::verify_signed_prekey(&b.identity_key_pub_b64, &b.signed_prekey.pub_b64, &b.signed_prekey.sig_b64));
        let (is_new2, b2) = ensure_identity(&mut v, None, T0 + 1).unwrap();
        assert!(!is_new2);
        assert_eq!(b2.identity_key_pub_b64, b.identity_key_pub_b64);
        assert_eq!(b2.signed_prekey, b.signed_prekey);
        assert_eq!(b2.one_time_prekeys.first().unwrap().prekey_id, 100); // newest first
        // Unclaimed gate: only re-offer the ids the server still holds.
        let (_, b3) = ensure_identity(&mut v, Some(&[3, 5, 999]), T0).unwrap();
        assert_eq!(b3.one_time_prekeys.iter().map(|o| o.prekey_id).collect::<Vec<_>>(), vec![5, 3]);
    }

    #[test]
    fn rotation_mints_rotates_and_retires_only_old_ids() {
        let mut v = Vault::in_memory([1; 32]);
        ensure_identity(&mut v, None, T0).unwrap();
        // Status-aware, nothing due → None.
        let none = rotation_bundle(&mut v, &RotationOptions { otp_pool_low: Some(false), ..Default::default() }, T0 + DAY_MS).unwrap();
        assert!(none.is_none());
        // Pool low → 100 new OTPs (101..200) + carried, SPK unchanged.
        let b = rotation_bundle(&mut v, &RotationOptions { otp_pool_low: Some(true), ..Default::default() }, T0 + DAY_MS).unwrap().unwrap();
        assert_eq!(b.signed_prekey.id, 1);
        assert_eq!(b.one_time_prekeys[0].prekey_id, 101);
        assert_eq!(b.one_time_prekeys.len(), 200);
        assert_eq!(v.get("otp_max_id"), Some("200"));
        // Retirement: id 7 (minted at T0) is retirable only after 30 days.
        let early = RotationOptions { rotate_spk: Some(false), retired_prekey_ids: Some(vec![7]), ..Default::default() };
        rotation_bundle(&mut v, &early, T0 + 10 * DAY_MS).unwrap();
        assert!(v.get("otp_priv_7").is_some());
        rotation_bundle(&mut v, &early, T0 + 31 * DAY_MS).unwrap();
        assert!(v.get("otp_priv_7").is_none());
        // SPK due after 25 days in status-aware mode.
        let b = rotation_bundle(&mut v, &RotationOptions { otp_pool_low: Some(false), ..Default::default() }, T0 + 26 * DAY_MS).unwrap().unwrap();
        assert_eq!(b.signed_prekey.id, 2);
        assert!(v.get("signed_prekey_superseded_1").is_some());
        // Superseded SPK 1 survives 35 days, then is pruned.
        assert!(prune_superseded_spks(&mut v, T0 + 50 * DAY_MS).unwrap().is_empty());
        assert_eq!(prune_superseded_spks(&mut v, T0 + 62 * DAY_MS).unwrap(), vec![1]);
        assert!(v.get("signed_prekey_priv_1").is_none());
    }

    #[test]
    fn register_proof_matches_cl_crypto_verifier() {
        let mut v = Vault::in_memory([1; 32]);
        ensure_identity(&mut v, None, T0).unwrap();
        let pub_b64 = local_identity_pub(&v).unwrap();
        let ts = T0 / 1000;
        let msg = cl_crypto::identity::register_proof_message("user-1", &pub_b64, ts);
        let sig = sign_identity_message(&v, &msg).unwrap();
        assert!(cl_crypto::identity::verify_register_proof("user-1", &pub_b64, &sig, ts, ts));
    }

    #[test]
    fn iso_roundtrip() {
        assert_eq!(chrono_iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(chrono_iso(1_763_440_000_123), "2025-11-18T04:26:40.123Z");
        for ms in [0, 951_782_400_000, 1_763_440_000_123, 4_102_444_800_999] {
            assert_eq!(parse_iso_ms(&chrono_iso(ms)), Some(ms));
        }
    }
}
