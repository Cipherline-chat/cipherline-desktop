//! Port of `apps/desktop/electron/kv-crypto.ts` (+ the KV half of
//! `record-binding.ts`). Record layout: `[tag][iv 12][ciphertext || gcm tag 16]`.
//!
//! Kept identical: tags 0x00/0x01/0x02, HKDF-SHA256 (empty salt) subkeys
//! `cl-user-vault:<userId>` / `cl-blob-cache`, bound-record AAD
//! `JSON.stringify(["cl-kv/v2", owner, name])`, fail-soft per record, refusal
//! to seal while locked, the keystore-IV domain separation, and the TAG_RAW
//! policy (refused whenever a key exists, except during the one-shot legacy
//! migration window, and never for security-state keys).
//!
//! Not ported yet (PoC): the persisted migration flag store — the caller
//! passes `raw_migration_open` explicitly.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use hkdf::Hkdf;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::{HashMap, HashSet};
use zeroize::Zeroizing;

pub const IV_LEN: usize = 12;
pub const GCM_TAG_LEN: usize = 16;
pub const TAG_RAW: u8 = 0x00;
pub const TAG_WRAPPED: u8 = 0x01;
pub const TAG_WRAPPED_BOUND: u8 = 0x02;
pub const USER_VAULT_INFO_PREFIX: &str = "cl-user-vault:";
pub const BLOB_CACHE_INFO: &str = "cl-blob-cache";
/// Mirrors `SECURITY_STATE_KV_PREFIXES`.
pub const SECURITY_STATE_KV_PREFIXES: &[&str] = &["kv_verify_", "kv_warn_", "kv_own_devices_"];
/// Mirrors `record-binding.ts` `WRITE_BOUND_RECORDS` (phase 2 not switched on).
pub const WRITE_BOUND_RECORDS: bool = false;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum KeyStatus {
    Ok,
    Absent,
    Locked,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CipherRecord {
    pub k: String,
    pub o: Option<String>,
    pub b: Vec<u8>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PlainRecord {
    pub k: String,
    pub o: Option<String>,
    pub v: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OpenedRecord {
    pub k: String,
    pub v: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub m: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SealedRecord {
    pub k: String,
    pub b: Option<Vec<u8>>,
}

/// HKDF-SHA256 to 32 bytes, empty salt (WebCrypto `deriveKey` equivalent).
pub fn derive_subkey(master: &[u8; 32], info: &str) -> Zeroizing<[u8; 32]> {
    let hk = Hkdf::<Sha256>::new(Some(&[]), master);
    let mut out = Zeroizing::new([0u8; 32]);
    hk.expand(info.as_bytes(), out.as_mut()).expect("32 is a valid HKDF length");
    out
}

/// `JSON.stringify(['cl-kv/v2', owner, name])`.
pub fn kv_record_aad(owner: Option<&str>, name: &str) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!(["cl-kv/v2", owner, name])).expect("json")
}

fn is_security_state_key(k: &str) -> bool {
    SECURITY_STATE_KV_PREFIXES.iter().any(|p| k.starts_with(p))
}

#[derive(Debug, thiserror::Error)]
enum RecordError {
    #[error("{0}")]
    Refused(&'static str),
    #[error("decrypt failed")]
    Decrypt,
}

pub struct KvCrypto {
    master: Option<Zeroizing<[u8; 32]>>,
    status: KeyStatus,
    write_bound: bool,
    raw_migration_open: bool,
    reserved_ivs: HashSet<[u8; IV_LEN]>,
    subkeys: HashMap<String, Zeroizing<[u8; 32]>>,
}

impl KvCrypto {
    pub fn new(master: Option<[u8; 32]>, status: KeyStatus) -> Self {
        Self {
            master: master.map(Zeroizing::new),
            status,
            write_bound: WRITE_BOUND_RECORDS,
            raw_migration_open: false,
            reserved_ivs: HashSet::new(),
            subkeys: HashMap::new(),
        }
    }
    pub fn with_write_bound(mut self, on: bool) -> Self {
        self.write_bound = on;
        self
    }
    pub fn with_raw_migration_open(mut self, open: bool) -> Self {
        self.raw_migration_open = open;
        self
    }
    /// IVs of SecureStore entries: never opened here (domain separation).
    pub fn with_reserved_ivs(mut self, ivs: impl IntoIterator<Item = [u8; IV_LEN]>) -> Self {
        self.reserved_ivs = ivs.into_iter().collect();
        self
    }

    pub fn status(&self) -> KeyStatus {
        self.status
    }

    fn key_for(&mut self, owner: Option<&str>) -> Option<[u8; 32]> {
        let master = self.master.as_ref()?;
        if self.status != KeyStatus::Ok {
            return None;
        }
        match owner {
            None => Some(**master),
            Some(o) => {
                let m = **master;
                let sub = self
                    .subkeys
                    .entry(o.to_owned())
                    .or_insert_with(|| derive_subkey(&m, &format!("{USER_VAULT_INFO_PREFIX}{o}")));
                Some(**sub)
            }
        }
    }

    pub fn open(&mut self, records: &[CipherRecord]) -> Vec<OpenedRecord> {
        records
            .iter()
            .map(|rec| match self.open_one(rec) {
                Ok((v, m)) => OpenedRecord { k: rec.k.clone(), v: Some(v), m },
                Err(_) => OpenedRecord { k: rec.k.clone(), v: None, m: false },
            })
            .collect()
    }

    fn open_one(&mut self, rec: &CipherRecord) -> Result<(String, bool), RecordError> {
        let b = &rec.b;
        if b.len() > IV_LEN && (b[0] == TAG_WRAPPED || b[0] == TAG_WRAPPED_BOUND) {
            let iv: [u8; IV_LEN] = b[1..1 + IV_LEN].try_into().unwrap();
            if self.reserved_ivs.contains(&iv) {
                return Err(RecordError::Refused("ciphertext belongs to the keystore"));
            }
        }
        let key = self.key_for(rec.o.as_deref());
        if b.first() == Some(&TAG_RAW) {
            let v = self.open_raw(rec, key.is_some())?;
            return Ok((v, key.is_some()));
        }
        let plain = unwrap(b, key.as_ref(), rec.o.as_deref(), &rec.k)?;
        let legacy = b.first() == Some(&TAG_WRAPPED);
        Ok((plain, self.write_bound && legacy))
    }

    fn open_raw(&self, rec: &CipherRecord, has_key: bool) -> Result<String, RecordError> {
        let value = || String::from_utf8(rec.b[1..].to_vec()).map_err(|_| RecordError::Decrypt);
        if !has_key {
            if self.status != KeyStatus::Ok {
                return Err(RecordError::Refused("raw record refused while locked"));
            }
            return value();
        }
        if is_security_state_key(&rec.k) {
            return Err(RecordError::Refused("raw record refused for a security-state key"));
        }
        if !self.raw_migration_open {
            return Err(RecordError::Refused("raw record refused (a master key exists)"));
        }
        value()
    }

    pub fn seal(&mut self, records: &[PlainRecord]) -> Vec<SealedRecord> {
        if self.status == KeyStatus::Locked {
            return records.iter().map(|r| SealedRecord { k: r.k.clone(), b: None }).collect();
        }
        records
            .iter()
            .map(|rec| {
                let key = self.key_for(rec.o.as_deref());
                let aad = self.write_bound.then(|| kv_record_aad(rec.o.as_deref(), &rec.k));
                SealedRecord { k: rec.k.clone(), b: wrap(&rec.v, key.as_ref(), aad.as_deref()) }
            })
            .collect()
    }

    pub fn derive_blob_cache_key(&self) -> Option<Zeroizing<[u8; 32]>> {
        let m = self.master.as_ref()?;
        (self.status == KeyStatus::Ok).then(|| derive_subkey(m, BLOB_CACHE_INFO))
    }
}

fn wrap(value: &str, key: Option<&[u8; 32]>, aad: Option<&[u8]>) -> Option<Vec<u8>> {
    let pt = value.as_bytes();
    let Some(key) = key else {
        let mut out = Vec::with_capacity(1 + pt.len());
        out.push(TAG_RAW);
        out.extend_from_slice(pt);
        return Some(out);
    };
    let mut iv = [0u8; IV_LEN];
    OsRng.fill_bytes(&mut iv);
    let cipher = Aes256Gcm::new_from_slice(key).ok()?;
    let ct = cipher
        .encrypt(Nonce::from_slice(&iv), Payload { msg: pt, aad: aad.unwrap_or(&[]) })
        .ok()?;
    let mut out = Vec::with_capacity(1 + IV_LEN + ct.len());
    out.push(if aad.is_some() { TAG_WRAPPED_BOUND } else { TAG_WRAPPED });
    out.extend_from_slice(&iv);
    out.extend_from_slice(&ct); // aes-gcm already appends the tag, like WebCrypto
    Some(out)
}

fn unwrap(b: &[u8], key: Option<&[u8; 32]>, owner: Option<&str>, name: &str) -> Result<String, RecordError> {
    let tag = *b.first().ok_or(RecordError::Refused("empty record"))?;
    if tag != TAG_WRAPPED && tag != TAG_WRAPPED_BOUND {
        return Err(RecordError::Refused("unknown record tag"));
    }
    let key = key.ok_or(RecordError::Refused("wrapped but no master key"))?;
    if b.len() < 1 + IV_LEN + GCM_TAG_LEN {
        return Err(RecordError::Refused("truncated"));
    }
    let aad = if tag == TAG_WRAPPED_BOUND { kv_record_aad(owner, name) } else { Vec::new() };
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| RecordError::Decrypt)?;
    let pt = cipher
        .decrypt(Nonce::from_slice(&b[1..1 + IV_LEN]), Payload { msg: &b[1 + IV_LEN..], aad: &aad })
        .map_err(|_| RecordError::Decrypt)?;
    String::from_utf8(pt).map_err(|_| RecordError::Decrypt)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kv(master: [u8; 32]) -> KvCrypto {
        KvCrypto::new(Some(master), KeyStatus::Ok)
    }

    #[test]
    fn roundtrip_master_and_user_tiers_both_formats() {
        for bound in [false, true] {
            let mut c = kv([7; 32]).with_write_bound(bound);
            let sealed = c.seal(&[
                PlainRecord { k: "a".into(), o: None, v: "hello".into() },
                PlainRecord { k: "b".into(), o: Some("u1".into()), v: "wörld".into() },
            ]);
            let tag = if bound { TAG_WRAPPED_BOUND } else { TAG_WRAPPED };
            assert!(sealed.iter().all(|s| s.b.as_ref().unwrap()[0] == tag));
            let opened = c.open(&[
                CipherRecord { k: "a".into(), o: None, b: sealed[0].b.clone().unwrap() },
                CipherRecord { k: "b".into(), o: Some("u1".into()), b: sealed[1].b.clone().unwrap() },
            ]);
            assert_eq!(opened[0].v.as_deref(), Some("hello"));
            assert_eq!(opened[1].v.as_deref(), Some("wörld"));
        }
    }

    #[test]
    fn bound_record_does_not_open_under_another_name_or_owner() {
        let mut c = kv([7; 32]).with_write_bound(true);
        let b = c.seal(&[PlainRecord { k: "a".into(), o: Some("u1".into()), v: "x".into() }])[0].b.clone().unwrap();
        let o = c.open(&[
            CipherRecord { k: "other".into(), o: Some("u1".into()), b: b.clone() },
            CipherRecord { k: "a".into(), o: Some("u2".into()), b },
        ]);
        assert!(o.iter().all(|r| r.v.is_none()));
    }

    #[test]
    fn locked_refuses_to_seal() {
        let mut c = KvCrypto::new(None, KeyStatus::Locked);
        let s = c.seal(&[PlainRecord { k: "a".into(), o: None, v: "x".into() }]);
        assert_eq!(s[0].b, None);
    }

    #[test]
    fn raw_records_policy() {
        let raw = |k: &str| CipherRecord { k: k.into(), o: None, b: [&[TAG_RAW][..], b"v"].concat() };
        // keyless platform: readable
        assert_eq!(KvCrypto::new(None, KeyStatus::Ok).open(&[raw("a")])[0].v.as_deref(), Some("v"));
        // key exists, window closed: refused
        assert_eq!(kv([1; 32]).open(&[raw("a")])[0].v, None);
        // window open: readable + marked for migration, but never a security-state key
        let mut c = kv([1; 32]).with_raw_migration_open(true);
        let o = c.open(&[raw("a"), raw("kv_verify_x")]);
        assert_eq!(o[0], OpenedRecord { k: "a".into(), v: Some("v".into()), m: true });
        assert_eq!(o[1].v, None);
    }

    #[test]
    fn reserved_iv_is_refused() {
        let mut c = kv([2; 32]);
        let b = c.seal(&[PlainRecord { k: "a".into(), o: None, v: "x".into() }])[0].b.clone().unwrap();
        let iv: [u8; 12] = b[1..13].try_into().unwrap();
        let mut c = kv([2; 32]).with_reserved_ivs([iv]);
        assert_eq!(c.open(&[CipherRecord { k: "a".into(), o: None, b }])[0].v, None);
    }

    #[test]
    fn aad_matches_json_stringify() {
        assert_eq!(kv_record_aad(None, "k"), br#"["cl-kv/v2",null,"k"]"#.to_vec());
        assert_eq!(kv_record_aad(Some("u"), "k\"q"), br#"["cl-kv/v2","u","k\"q"]"#.to_vec());
    }
}
