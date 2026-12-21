//! DM envelope v:3 — port of the `crypto:encrypt-message-v2` /
//! `crypto:decrypt-message` half of `apps/desktop/electron/e2ee-engine.ts`,
//! on `cl_crypto::envelope` (byte-exact with desktop, vector-tested upstream).
//!
//! Kept from desktop:
//! - recipient eligibility (no SPK → not eligible; no sig/identity → skipped),
//!   `[E2EE:NO_ELIGIBLE_DEVICES]` / `[E2EE:WRAP_NONE]`;
//! - decrypt walks every retained SPK, trying the next one only on
//!   `[E2EE:WRAP_AUTH_FAILED]`;
//! - replay set of ephemeral keys, persisted in the vault as `__eph_replay__`
//!   (JSON array, newest last, capped at 50 000) — a hit is `[E2EE:REPLAY]`;
//! - the one-time prekey an envelope used is deleted once it opens (forward
//!   secrecy: it can never open anything again);
//! - error text carries the same `[E2EE:*]` codes the renderer matches on.

use crate::identity;
use crate::vault::Vault;
use cl_crypto::envelope::{self, EnvelopeError, RecipientDevice, SenderIdentity};
use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};

pub const REPLAY_CACHE_MAX: usize = 50_000;
pub const REPLAY_PERSIST_KEY: &str = "__eph_replay__";

/// `DevicePub` in e2ee-engine.ts.
#[derive(Debug, Clone, Deserialize)]
pub struct DevicePub {
    pub device_id: String,
    #[serde(default)]
    pub spk_pub_b64: Option<String>,
    #[serde(default)]
    pub sig_b64: Option<String>,
    #[serde(default)]
    pub identity_pub_b64: Option<String>,
    #[serde(default)]
    pub otp_pub_b64: Option<String>,
    #[serde(default)]
    pub otp_id: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct EncryptResult {
    pub envelope_b64: String,
    pub wrapped_device_ids: Vec<String>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DecryptResult {
    pub content_json: String,
    pub sender_pub: Option<String>,
    pub sender_user_id: Option<String>,
    pub sender_device_id: Option<String>,
    pub used_one_time_prekey: bool,
    /// C-06: the conversation id the sender sealed into the signed wrapper, if it sent one (phones do). Omitted otherwise,
    /// like the `undefined` field in e2ee-engine.ts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bound_conversation_id: Option<String>,
}

/// Replay ledger (insertion-ordered, capped).
#[derive(Default)]
pub struct ReplaySet {
    order: VecDeque<String>,
    set: HashSet<String>,
    pub dirty: bool,
    /// Set if the persisted set could not be read: never overwrite it then.
    load_failed: bool,
    /// Not read from the vault yet ([`Self::deferred`]): the launch reads it after the window exists, or at the first
    /// decrypt, whichever comes first. While pending it answers "seen" to everything (fails closed) and never persists.
    pending: bool,
}

impl ReplaySet {
    pub fn load(v: &Vault) -> Self {
        let mut r = ReplaySet::default();
        match v.get(REPLAY_PERSIST_KEY).map(serde_json::from_str::<Vec<String>>) {
            None => {}
            Some(Ok(list)) => {
                let skip = list.len().saturating_sub(REPLAY_CACHE_MAX);
                for k in list.into_iter().skip(skip) {
                    r.insert_raw(k);
                }
            }
            Some(Err(_)) => r.load_failed = true,
        }
        r
    }
    /// A ledger that reads the vault later ([`Self::ensure_loaded`]), so the launch does not parse it before the window.
    pub fn deferred() -> Self {
        ReplaySet { pending: true, ..Default::default() }
    }
    pub fn is_pending(&self) -> bool {
        self.pending
    }
    pub fn ensure_loaded(&mut self, v: &Vault) {
        if self.pending {
            *self = Self::load(v);
        }
    }
    fn insert_raw(&mut self, k: String) {
        if self.set.insert(k.clone()) {
            self.order.push_back(k);
            if self.order.len() > REPLAY_CACHE_MAX {
                if let Some(old) = self.order.pop_front() {
                    self.set.remove(&old);
                }
            }
        }
    }
    pub fn contains(&self, k: &str) -> bool {
        // Not loaded: refuse rather than accept a possible replay.
        self.pending || self.set.contains(k)
    }
    pub fn insert(&mut self, k: String) {
        if self.pending {
            return;
        }
        self.insert_raw(k);
        self.dirty = true;
    }
    pub fn persist(&mut self, v: &mut Vault) {
        if self.pending || !self.dirty || self.load_failed || v.is_locked() {
            return;
        }
        let json = serde_json::to_string(&self.order).expect("json");
        // Deferred: the 2 s ledger timer (and quit) flush the vault right after, once, instead of one fsync per ledger.
        if v.set_deferred(REPLAY_PERSIST_KEY, &json).is_ok() {
            self.dirty = false;
        }
    }
}

/// `conversationId` as it crossed the bridge: absent/null -> no `cv`; a UUID string -> sealed as `cv`;
/// anything else is refused (never coerced), exactly like Electron's `validateConversationId`.
pub fn validate_conversation_id(v: &serde_json::Value) -> Result<Option<String>, String> {
    match v {
        serde_json::Value::Null => Ok(None),
        serde_json::Value::String(s) if crate::channels::is_valid_channel_id(s) => Ok(Some(s.clone())),
        _ => Err("[E2EE] conversationId must be a UUID string or undefined".into()),
    }
}

pub fn encrypt(v: &Vault, content_json: &str, sender_user_id: &str, devices: &[DevicePub], sender_device_id: Option<&str>, conversation_id: Option<&str>) -> Result<EncryptResult, String> {
    let eligible: Vec<&DevicePub> = devices.iter().filter(|d| d.spk_pub_b64.as_deref().is_some_and(|s| !s.is_empty())).collect();
    if eligible.is_empty() {
        return Err("[E2EE:NO_ELIGIBLE_DEVICES] No eligible recipient devices (missing SPK public keys)".into());
    }
    let recipients: Vec<RecipientDevice> = eligible
        .into_iter()
        .filter_map(|d| {
            Some(RecipientDevice {
                device_id: d.device_id.clone(),
                identity_pub_b64: d.identity_pub_b64.clone().filter(|s| !s.is_empty())?,
                spk_pub_b64: d.spk_pub_b64.clone()?,
                spk_sig_b64: d.sig_b64.clone().filter(|s| !s.is_empty())?,
                otp: match (d.otp_id, d.otp_pub_b64.as_ref()) {
                    (Some(id), Some(p)) if id > 0 && id <= u32::MAX as i64 && !p.is_empty() => Some((id as u32, p.clone())),
                    _ => None,
                },
            })
        })
        .collect();
    let key = identity::identity_signing_key(v).map_err(|e| format!("[E2EE:NO_IDENTITY] {e}"))?;
    let ident_pub = identity::local_identity_pub(v).ok_or("[E2EE:NO_IDENTITY] identity_pub missing")?;
    let sender = SenderIdentity { signing_key: &key, identity_pub_b64: &ident_pub, user_id: sender_user_id, device_id: sender_device_id };
    match envelope::encrypt_for_devices_bound(content_json, &sender, &recipients, None, conversation_id) {
        Ok(e) => Ok(EncryptResult { envelope_b64: e.envelope_b64, wrapped_device_ids: e.wrapped_device_ids }),
        Err(EnvelopeError::WrapNone) => Err("[E2EE:WRAP_NONE] Failed to wrap key for any recipient device".into()),
        Err(e) => Err(format!("[E2EE:MALFORMED] {e}")),
    }
}

fn code(e: &EnvelopeError, my_device_id: &str) -> String {
    match e {
        EnvelopeError::Legacy => "LEGACY".into(),
        EnvelopeError::Malformed(m) => format!("[E2EE:MALFORMED] v:3 envelope {m}"),
        EnvelopeError::NoRecipientEntry => format!("[E2EE:NO_RECIPIENT_ENTRY] No recipient entry for device {my_device_id}"),
        EnvelopeError::LowOrderPoint => format!("[E2EE:WRAP_AUTH_FAILED] degenerate shared secret for {my_device_id}"),
        EnvelopeError::WrapAuthFailed => "[E2EE:WRAP_AUTH_FAILED] No signed prekey could unwrap this envelope".into(),
        EnvelopeError::ContentAuthFailed => "[E2EE:CONTENT_AUTH_FAILED] content authentication failed".into(),
        EnvelopeError::SigInvalid => format!("[E2EE:SIG_INVALID] v:3 envelope signature invalid for device {my_device_id}"),
        EnvelopeError::WrapNone => "[E2EE:WRAP_NONE] Failed to wrap key for any recipient device".into(),
    }
}

pub fn decrypt(v: &mut Vault, replay: &mut ReplaySet, envelope_b64: &str, my_device_id: &str) -> Result<DecryptResult, String> {
    // Desktop order: not base64/JSON, or v !== 3 → "LEGACY", before anything else.
    let is_v3 = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, envelope_b64.trim())
        .ok()
        .and_then(|raw| serde_json::from_slice::<serde_json::Value>(&raw).ok())
        .is_some_and(|env| env.get("v").and_then(serde_json::Value::as_u64) == Some(3));
    if !is_v3 {
        return Err("LEGACY".into());
    }
    replay.ensure_loaded(v);
    let eph = match envelope::peek_eph_key(envelope_b64) {
        Ok(k) => k,
        Err(e) => return Err(code(&e, my_device_id)),
    };
    if replay.contains(&eph) {
        return Err("[E2EE:REPLAY] Replay detected — duplicate ephemeral key".into());
    }
    let candidates = identity::spk_candidates(v);
    if candidates.is_empty() {
        return Err("[E2EE:NO_SPK] No signed prekeys found in secure store".into());
    }
    let mut last = EnvelopeError::WrapAuthFailed;
    for (_id, spk_priv) in &candidates {
        match envelope::decrypt_v3(envelope_b64, my_device_id, spk_priv.as_ref(), |id| identity::otp_private(v, id)) {
            Ok(d) => {
                if let Some(otp) = d.otp_consumed {
                    let _ = v.batch(|v| {
                        let _ = v.delete(&format!("otp_priv_{otp}"));
                        let _ = v.delete(&format!("otp_pub_{otp}"));
                    });
                }
                replay.insert(d.eph_key_b64.clone());
                return Ok(DecryptResult {
                    content_json: d.content_json,
                    sender_pub: Some(d.sender_identity_pub_b64),
                    sender_user_id: d.sender_user_id,
                    sender_device_id: d.sender_device_id,
                    used_one_time_prekey: d.otp_consumed.is_some(),
                    bound_conversation_id: d.bound_conversation_id,
                });
            }
            Err(e @ (EnvelopeError::WrapAuthFailed | EnvelopeError::LowOrderPoint)) => last = e,
            Err(e) => return Err(code(&e, my_device_id)),
        }
    }
    Err(code(&last, my_device_id))
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_deferred_replay_set_fails_closed_and_never_persists() {
        let mut v = crate::vault::Vault::in_memory([3; 32]);
        v.set(REPLAY_PERSIST_KEY, r#"["a","b"]"#).unwrap();
        let mut r = ReplaySet::deferred();
        assert!(r.contains("anything"), "not loaded yet: everything counts as seen");
        r.insert("c".into());
        r.persist(&mut v);
        assert_eq!(v.get(REPLAY_PERSIST_KEY), Some(r#"["a","b"]"#));
        r.ensure_loaded(&v);
        assert!(!r.is_pending() && r.contains("a") && !r.contains("c"));
    }

    use super::*;
    use crate::identity::ensure_identity;

    fn device(id: &str, v: &mut Vault, with_otp: bool) -> DevicePub {
        let (_, b) = ensure_identity(v, None, 1_763_000_000_000).unwrap();
        let otp = b.one_time_prekeys.last().unwrap();
        DevicePub {
            device_id: id.into(),
            spk_pub_b64: Some(b.signed_prekey.pub_b64),
            sig_b64: Some(b.signed_prekey.sig_b64),
            identity_pub_b64: Some(b.identity_key_pub_b64),
            otp_pub_b64: with_otp.then(|| otp.prekey_pub_b64.clone()),
            otp_id: with_otp.then_some(otp.prekey_id as i64),
        }
    }

    #[test]
    fn alice_to_bob_roundtrip_burns_otp_and_blocks_replay() {
        let mut alice = Vault::in_memory([1; 32]);
        let mut bob = Vault::in_memory([2; 32]);
        ensure_identity(&mut alice, None, 0).unwrap();
        let bob_dev = device("bob-dev", &mut bob, true);
        let otp_id = bob_dev.otp_id.unwrap();
        let enc = encrypt(&alice, r#"{"type":"text","text":"hi 🌊"}"#, "alice", &[bob_dev], Some("alice-dev"), None).unwrap();
        assert_eq!(enc.wrapped_device_ids, vec!["bob-dev"]);

        let mut replay = ReplaySet::default();
        let out = decrypt(&mut bob, &mut replay, &enc.envelope_b64, "bob-dev").unwrap();
        assert_eq!(out.content_json, r#"{"type":"text","text":"hi 🌊"}"#);
        assert_eq!(out.sender_user_id.as_deref(), Some("alice"));
        assert_eq!(out.sender_device_id.as_deref(), Some("alice-dev"));
        assert!(out.used_one_time_prekey);
        assert!(bob.get(&format!("otp_priv_{otp_id}")).is_none(), "OTP must be burned");

        let again = decrypt(&mut bob, &mut replay, &enc.envelope_b64, "bob-dev").unwrap_err();
        assert!(again.starts_with("[E2EE:REPLAY]"), "{again}");
        // Replay set survives a restart via the vault.
        replay.persist(&mut bob);
        let mut reloaded = ReplaySet::load(&bob);
        assert!(decrypt(&mut bob, &mut reloaded, &enc.envelope_b64, "bob-dev").unwrap_err().starts_with("[E2EE:REPLAY]"));
    }

    #[test]
    fn opens_after_spk_rotation_and_reports_codes() {
        let mut alice = Vault::in_memory([1; 32]);
        let mut bob = Vault::in_memory([2; 32]);
        ensure_identity(&mut alice, None, 0).unwrap();
        let bob_dev = device("bob-dev", &mut bob, false);
        let enc = encrypt(&alice, r#"{"t":1}"#, "alice", std::slice::from_ref(&bob_dev), None, None).unwrap();
        // Bob rotates his SPK before the message arrives: the old SPK is retained and tried.
        crate::identity::rotation_bundle(&mut bob, &Default::default(), 1_763_000_000_000).unwrap();
        assert_eq!(bob.get("signed_prekey_active_id"), Some("2"));
        let mut replay = ReplaySet::default();
        assert!(!decrypt(&mut bob, &mut replay, &enc.envelope_b64, "bob-dev").unwrap().used_one_time_prekey);

        let enc2 = encrypt(&alice, r#"{"t":2}"#, "alice", &[bob_dev], None, None).unwrap();
        let e = decrypt(&mut bob, &mut replay, &enc2.envelope_b64, "someone-else").unwrap_err();
        assert!(e.starts_with("[E2EE:NO_RECIPIENT_ENTRY]"), "{e}");
        assert_eq!(decrypt(&mut bob, &mut replay, "bm90IGpzb24=", "bob-dev").unwrap_err(), "LEGACY"); // "not json"
        assert_eq!(decrypt(&mut bob, &mut replay, "eyJ2IjoyfQ==", "bob-dev").unwrap_err(), "LEGACY"); // {"v":2}
    }

    /// An envelope whose sealed wrapper is edited by `edit`, re-encrypted and re-signed: what a sender that writes `cv`
    /// (the phones) puts on the wire, which this host's own `encrypt` never does.
    fn with_wrapper(bob_dev: &DevicePub, edit: impl FnOnce(&mut serde_json::Map<String, serde_json::Value>)) -> String {
        use aes_gcm::aead::{Aead, KeyInit, Payload};
        use aes_gcm::{Aes256Gcm, Nonce};
        use base64::Engine;
        use ed25519_dalek::Signer;
        use sha2::{Digest, Sha256};
        let b64 = base64::engine::general_purpose::STANDARD;

        let mut alice = Vault::in_memory([1; 32]);
        ensure_identity(&mut alice, None, 0).unwrap();
        let key = identity::identity_signing_key(&alice).unwrap();
        let ident = identity::local_identity_pub(&alice).unwrap();
        let sender = SenderIdentity { signing_key: &key, identity_pub_b64: &ident, user_id: "alice", device_id: Some("alice-dev") };
        let r = envelope::EncryptRandomness { ephemeral_priv: [7; 32], content_key: [8; 32], wrap_ivs: vec![[9; 12]], content_iv: [10; 12] };
        let to = RecipientDevice {
            device_id: bob_dev.device_id.clone(),
            identity_pub_b64: bob_dev.identity_pub_b64.clone().unwrap(),
            spk_pub_b64: bob_dev.spk_pub_b64.clone().unwrap(),
            spk_sig_b64: bob_dev.sig_b64.clone().unwrap(),
            otp: None,
        };
        let enc = envelope::encrypt_for_devices(r#"{"type":"text","text":"x"}"#, &sender, &[to], Some(&r)).unwrap();

        let mut env: serde_json::Value = serde_json::from_slice(&b64.decode(&enc.envelope_b64).unwrap()).unwrap();
        let eph = b64.decode(env["eph"].as_str().unwrap()).unwrap();
        let aad = [eph.as_slice(), bob_dev.device_id.as_bytes()].concat();
        let cipher = Aes256Gcm::new_from_slice(&r.content_key).unwrap();
        let iv = Nonce::from_slice(&r.content_iv);
        let ct = b64.decode(env["ct"].as_str().unwrap()).unwrap();
        let mut wrapper = serde_json::from_slice(&cipher.decrypt(iv, Payload { msg: &ct, aad: &aad }).unwrap()).unwrap();
        edit(&mut wrapper);
        let plain = serde_json::to_vec(&wrapper).unwrap();
        let ct = cipher.encrypt(iv, Payload { msg: &plain, aad: &aad }).unwrap();
        let mut h = Sha256::new();
        for part in [eph.as_slice(), &r.content_iv, &ct, bob_dev.device_id.as_bytes()] {
            h.update(part);
        }
        env["ct"] = b64.encode(&ct).into();
        env["sig"] = b64.encode(key.sign(&h.finalize()).to_bytes()).into();
        b64.encode(serde_json::to_vec(&env).unwrap())
    }

    fn open_with_cv(cv: Option<serde_json::Value>) -> DecryptResult {
        let mut bob = Vault::in_memory([2; 32]);
        let bob_dev = device("bob-dev", &mut bob, false);
        let env = with_wrapper(&bob_dev, |w| {
            if let Some(cv) = cv {
                w.insert("cv".into(), cv);
            }
        });
        decrypt(&mut bob, &mut ReplaySet::default(), &env, "bob-dev").unwrap()
    }

    #[test]
    fn sealed_conversation_id_is_returned() {
        let out = open_with_cv(Some("conv-1".into()));
        assert_eq!(out.bound_conversation_id.as_deref(), Some("conv-1"));
        assert_eq!(out.content_json, r#"{"type":"text","text":"x"}"#);
        assert_eq!(serde_json::to_value(&out).unwrap()["boundConversationId"], "conv-1");
    }

    #[test]
    fn absent_non_string_or_empty_cv_is_none() {
        use serde_json::json;
        for cv in [None, Some(json!("")), Some(json!(null)), Some(json!(5)), Some(json!(true)), Some(json!(["c"])), Some(json!({ "id": "c" }))] {
            let out = open_with_cv(cv.clone());
            assert_eq!(out.bound_conversation_id, None, "{cv:?}");
            assert!(serde_json::to_value(&out).unwrap().get("boundConversationId").is_none(), "{cv:?}");
        }
    }

    #[test]
    fn an_old_wrapper_still_decrypts_without_a_binding() {
        let mut alice = Vault::in_memory([1; 32]);
        let mut bob = Vault::in_memory([2; 32]);
        ensure_identity(&mut alice, None, 0).unwrap();
        let bob_dev = device("bob-dev", &mut bob, false);
        let enc = encrypt(&alice, r#"{"t":1}"#, "alice", &[bob_dev], Some("alice-dev"), None).unwrap();
        let out = decrypt(&mut bob, &mut ReplaySet::default(), &enc.envelope_b64, "bob-dev").unwrap();
        assert_eq!(out.content_json, r#"{"t":1}"#);
        assert_eq!(out.sender_device_id.as_deref(), Some("alice-dev"));
        assert_eq!(out.bound_conversation_id, None);
    }

    #[test]
    fn eligibility_errors_match_desktop() {
        let alice = {
            let mut a = Vault::in_memory([1; 32]);
            ensure_identity(&mut a, None, 0).unwrap();
            a
        };
        let none = DevicePub { device_id: "x".into(), spk_pub_b64: None, sig_b64: None, identity_pub_b64: None, otp_pub_b64: None, otp_id: None };
        assert!(encrypt(&alice, "{}", "a", &[none], None, None).unwrap_err().starts_with("[E2EE:NO_ELIGIBLE_DEVICES]"));
        let unsigned = DevicePub { device_id: "x".into(), spk_pub_b64: Some("AAAA".into()), sig_b64: None, identity_pub_b64: None, otp_pub_b64: None, otp_id: None };
        assert!(encrypt(&alice, "{}", "a", &[unsigned], None, None).unwrap_err().starts_with("[E2EE:WRAP_NONE]"));
    }
}
