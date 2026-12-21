//! The private inbox, the parts every host must agree on byte for byte (contract §16.4, §16.5): the reader certificate
//! chain, what each seal binds (AAD), padding, and the X25519 wrap. Electron's `electron/miniapps/inbox-core.ts`;
//! both run the SHARED vectors (packages/shared/miniapps/vectors/inbox-v1.json). No state, no storage.
use super::crypto::canonical_json;
use super::errors::{err, HostError, INBOX_CHAIN};
use aes_gcm::{aead::{Aead, KeyInit, Payload}, Aes256Gcm, Nonce};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signature, Verifier};
use hkdf::Hkdf;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::sync::LazyLock;
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroizing;

pub const WRAP_INFO: &str = "cipherline/miniapp-inbox/wrap/v1";
pub const SHARE_INFO: &str = "cipherline/miniapp-inbox/keyshare/v1";
pub const WRAP_BYTES: usize = 92;
pub const PAD: usize = 4096;
pub const REASON_PAD: usize = 1024;
pub const MAX_PEOPLE: usize = 50;
pub const MAX_DEVICES: usize = 200;
const CERT_DOMAIN: &str = "miniapp-inbox-keys/v1";
const MAX_SAFE_INT: i64 = 9_007_199_254_740_991;

pub fn bytes_of(v: &Value) -> Vec<u8> {
    canonical_json(v).into_bytes()
}
pub fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}
pub fn sha256_hex(parts: &[&[u8]]) -> String {
    sha256(parts).iter().map(|b| format!("{b:02x}")).collect()
}

/// Ed25519 over `data`, the key and signature in base64. Anything malformed is just "no".
pub fn verify_ed(pub_b64: &str, data: &[u8], sig_b64: &str) -> bool {
    let Some(key) = super::release::import_pubkey(pub_b64) else { return false };
    let Ok(sig) = B64.decode(sig_b64) else { return false };
    let Ok(sig) = <[u8; 64]>::try_from(sig.as_slice()) else { return false };
    key.verify(data, &Signature::from_bytes(&sig)).is_ok()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Device {
    pub id: String,
    pub ik: String,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reader {
    pub u: String,
    pub d: Vec<Device>,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CertKind {
    Genesis,
    Change,
    Reset,
}
impl CertKind {
    pub fn as_str(self) -> &'static str {
        match self {
            CertKind::Genesis => "genesis",
            CertKind::Change => "change",
            CertKind::Reset => "reset",
        }
    }
    pub fn from_name(s: &str) -> Option<Self> {
        match s {
            "genesis" => Some(CertKind::Genesis),
            "change" => Some(CertKind::Change),
            "reset" => Some(CertKind::Reset),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cert {
    pub c: String,
    pub i: String,
    pub kind: CertKind,
    pub n: i64,
    pub g: i64,
    pub prev: Option<String>,
    pub key_b64: String,
    pub readers: Vec<Reader>,
    pub by: String,
    pub dv: String,
    pub t: i64,
}

pub fn readers_value(readers: &[Reader]) -> Value {
    Value::Array(readers.iter().map(|r| json!({ "u": r.u, "d": r.d.iter().map(|d| json!({ "id": d.id, "ik": d.ik })).collect::<Vec<_>>() })).collect())
}

impl Cert {
    /// The signed text: canonical JSON.
    pub fn text(&self) -> String {
        canonical_json(&json!({
            "d": CERT_DOMAIN, "c": self.c, "i": self.i, "kind": self.kind.as_str(), "n": self.n, "g": self.g, "prev": self.prev,
            "pub": self.key_b64, "readers": readers_value(&self.readers), "by": self.by, "dv": self.dv, "t": self.t,
        }))
    }
    pub fn device(&self, user: &str, device: &str) -> Option<&Device> {
        listed(&self.readers, user, device)
    }
}

pub fn listed<'a>(readers: &'a [Reader], user: &str, device: &str) -> Option<&'a Device> {
    readers.iter().find(|r| r.u == user)?.d.iter().find(|d| d.id == device)
}

/// Sorted by user and, inside a user, by device (ids are ASCII, so byte order is JavaScript's order).
pub fn sort_readers(mut readers: Vec<Reader>) -> Vec<Reader> {
    readers.sort_by(|a, b| a.u.cmp(&b.u));
    for r in &mut readers {
        r.d.sort_by(|a, b| a.id.cmp(&b.id));
    }
    readers
}

/// The short code a reader can read out: 20 digits from the certificate hash.
pub fn key_code(hash: &str) -> String {
    let n = hash.get(..16).and_then(|h| u64::from_str_radix(h, 16).ok()).unwrap_or(0);
    let digits = format!("{n:020}");
    digits.as_bytes().chunks(4).map(|c| String::from_utf8_lossy(c).into_owned()).collect::<Vec<_>>().join(" ")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChainError {
    /// "shape" | "link" | "signer" | "signature" | "rollback" | "fork"
    pub reason: &'static str,
    pub message: String,
}
impl From<ChainError> for HostError {
    fn from(e: ChainError) -> Self {
        err(INBOX_CHAIN, format!("{}: {}", e.reason, e.message))
    }
}
fn bad(reason: &'static str, message: impl Into<String>) -> ChainError {
    ChainError { reason, message: message.into() }
}

static UUIDISH: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^[A-Za-z0-9-]{8,64}$").unwrap());
static B64_32: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^[A-Za-z0-9+/]{43}=$").unwrap());
static HEX_64: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^[0-9a-f]{64}$").unwrap());

fn keys_are(o: &Map<String, Value>, keys: &[&str]) -> bool {
    o.len() == keys.len() && keys.iter().all(|k| o.contains_key(*k))
}

/// Parse the signed text. It must be the canonical spelling, so nothing can hide behind a second reading of it.
pub fn parse_cert(text: &str) -> Result<Cert, ChainError> {
    let v: Value = serde_json::from_str(text).map_err(|_| bad("shape", "not JSON"))?;
    if !(v.is_object() || v.is_array()) || canonical_json(&v) != text {
        return Err(bad("shape", "not canonical"));
    }
    let o = v.as_object().filter(|o| keys_are(o, &["d", "c", "i", "kind", "n", "g", "prev", "pub", "readers", "by", "dv", "t"])).ok_or_else(|| bad("shape", "not a certificate"))?;
    if o["d"].as_str() != Some(CERT_DOMAIN) {
        return Err(bad("shape", "not a certificate"));
    }
    let s = |k: &str, re: &regex::Regex| o[k].as_str().filter(|x| re.is_match(x)).map(str::to_owned).ok_or_else(|| bad("shape", "bad field"));
    let (c, i, by, dv, key_b64) = (s("c", &UUIDISH)?, s("i", &UUIDISH)?, s("by", &UUIDISH)?, s("dv", &UUIDISH)?, s("pub", &B64_32)?);
    let kind = o["kind"].as_str().and_then(CertKind::from_name).ok_or_else(|| bad("shape", "bad kind"))?;
    let int = |k: &str, min: i64| o[k].as_i64().filter(|x| (min..=MAX_SAFE_INT).contains(x)).ok_or_else(|| bad("shape", "bad number"));
    let (n, g, t) = (int("n", 1)?, int("g", 1)?, int("t", 0)?);
    let prev = match &o["prev"] {
        Value::Null => None,
        Value::String(p) if HEX_64.is_match(p) => Some(p.clone()),
        _ => return Err(bad("shape", "bad prev")),
    };
    let list = o["readers"].as_array().filter(|a| (1..=MAX_PEOPLE).contains(&a.len())).ok_or_else(|| bad("shape", "bad reader count"))?;
    let mut readers = Vec::with_capacity(list.len());
    let mut seen = HashSet::new();
    let mut users = HashSet::new();
    let mut devices = 0usize;
    for r in list {
        let r = r.as_object().filter(|r| keys_are(r, &["u", "d"])).ok_or_else(|| bad("shape", "bad reader"))?;
        let u = r["u"].as_str().filter(|u| UUIDISH.is_match(u)).ok_or_else(|| bad("shape", "bad reader"))?;
        let ds = r["d"].as_array().filter(|d| !d.is_empty()).ok_or_else(|| bad("shape", "bad reader"))?;
        let mut d = Vec::with_capacity(ds.len());
        for x in ds {
            let x = x.as_object().filter(|x| keys_are(x, &["id", "ik"])).ok_or_else(|| bad("shape", "bad device"))?;
            let id = x["id"].as_str().filter(|v| UUIDISH.is_match(v)).ok_or_else(|| bad("shape", "bad device"))?;
            let ik = x["ik"].as_str().filter(|v| B64_32.is_match(v)).ok_or_else(|| bad("shape", "bad device"))?;
            if !seen.insert(id.to_owned()) {
                return Err(bad("shape", "device listed twice"));
            }
            devices += 1;
            d.push(Device { id: id.to_owned(), ik: ik.to_owned() });
        }
        users.insert(u.to_owned());
        readers.push(Reader { u: u.to_owned(), d });
    }
    if devices > MAX_DEVICES {
        return Err(bad("shape", "too many devices"));
    }
    if sort_readers(readers.clone()) != readers || users.len() != readers.len() {
        return Err(bad("shape", "readers not sorted or repeated"));
    }
    Ok(Cert { c, i, kind, n, g, prev, key_b64, readers, by, dv, t })
}

/// The rule linking a certificate to the one before it. Returns the identity key its signature must be checked with:
/// from the PREVIOUS certificate for a change, from its own list for a genesis or a reset. Never from the directory.
pub fn check_step<'a>(prev: Option<(&'a Cert, &str)>, next: &'a Cert) -> Result<&'a str, ChainError> {
    let own = || next.device(&next.by, &next.dv).map(|d| d.ik.as_str()).ok_or_else(|| bad("signer", "the signer is not listed"));
    let Some((p, hash)) = prev else {
        if next.kind != CertKind::Genesis || next.n != 1 || next.g != 1 || next.prev.is_some() {
            return Err(bad("link", "a chain starts with its genesis"));
        }
        return own();
    };
    if next.n != p.n + 1 || next.prev.as_deref() != Some(hash) || next.c != p.c || next.i != p.i {
        return Err(bad("link", "does not follow the previous certificate"));
    }
    match next.kind {
        CertKind::Change => {
            let same = next.key_b64 == p.key_b64;
            if !((next.g == p.g && same) || (next.g == p.g + 1 && !same)) {
                return Err(bad("link", "key and generation disagree"));
            }
            p.device(&next.by, &next.dv).map(|d| d.ik.as_str()).ok_or_else(|| bad("signer", "signed by a device that was not a reader"))
        }
        CertKind::Reset => {
            if next.g != p.g + 1 || next.key_b64 == p.key_b64 {
                return Err(bad("link", "a reset needs a new key"));
            }
            own()
        }
        CertKind::Genesis => Err(bad("link", "a second genesis")),
    }
}

#[derive(Debug, Clone)]
pub struct SignedCert {
    pub cert: String,
    pub sig: String,
}

#[derive(Debug, Clone)]
pub struct Verified {
    pub latest: Cert,
    pub hash: String,
    pub resets: Vec<i64>,
    /// Public key hash of each generation.
    pub pubs: BTreeMap<i64, String>,
}

/// From the genesis, every step, against what this device remembered (`pin` = the newest `(n, hash)` it verified).
pub fn verify_chain(chain: &[SignedCert], channel: &str, install: &str, pin: Option<(i64, &str)>) -> Result<Verified, ChainError> {
    let mut prev: Option<(Cert, String)> = None;
    let mut resets = Vec::new();
    let mut pubs = BTreeMap::new();
    for link in chain {
        let cert = parse_cert(&link.cert)?;
        if cert.c != channel || cert.i != install {
            return Err(bad("link", "a certificate of another app or channel"));
        }
        let ik = check_step(prev.as_ref().map(|(c, h)| (c, h.as_str())), &cert)?.to_owned();
        if !verify_ed(&ik, &sha256(&[link.cert.as_bytes()]), &link.sig) {
            return Err(bad("signature", format!("certificate {}", cert.n)));
        }
        let hash = sha256_hex(&[link.cert.as_bytes()]);
        if pin.is_some_and(|(n, h)| cert.n == n && hash != h) {
            return Err(bad("fork", "differs from the one this device saw"));
        }
        if cert.kind == CertKind::Reset {
            resets.push(cert.n);
        }
        pubs.insert(cert.g, sha256_hex(&[&B64.decode(&cert.key_b64).map_err(|_| bad("shape", "bad field"))?]));
        prev = Some((cert, hash));
    }
    let Some((latest, hash)) = prev else { return Err(bad(if pin.is_some() { "rollback" } else { "shape" }, "no certificate")) };
    if pin.is_some_and(|(n, _)| latest.n < n) {
        return Err(bad("rollback", "older than the one this device saw"));
    }
    Ok(Verified { latest, hash, resets, pubs })
}

// ---------------------------------------------------------------- what gets sealed

pub struct SubmissionContext<'a> {
    pub channel_id: &'a str,
    pub install_id: &'a str,
    pub box_name: &'a str,
    pub submission_id: &'a str,
    pub author_user_id: &'a str,
    pub author_device_id: &'a str,
    pub generation: i64,
    pub pub_hash: &'a str,
    pub cert_hash: &'a str,
    pub sent_at: i64,
}
pub fn inbox_aad(x: &SubmissionContext) -> Vec<u8> {
    bytes_of(&json!({
        "d": "miniapp-inbox/v1", "c": x.channel_id, "i": x.install_id, "b": x.box_name, "s": x.submission_id, "u": x.author_user_id,
        "dv": x.author_device_id, "g": x.generation, "p": x.pub_hash, "h": x.cert_hash, "t": x.sent_at,
    }))
}

pub struct ShareContext<'a> {
    pub install_id: &'a str,
    pub generation: i64,
    pub pub_hash: &'a str,
    pub to_user_id: &'a str,
    pub to_device_id: &'a str,
    pub by_user_id: &'a str,
    pub by_device_id: &'a str,
}
pub fn share_aad(x: &ShareContext) -> Vec<u8> {
    bytes_of(&json!({
        "d": "miniapp-inbox-share/v1", "i": x.install_id, "g": x.generation, "p": x.pub_hash,
        "to_u": x.to_user_id, "to_dv": x.to_device_id, "by": x.by_user_id, "dv": x.by_device_id,
    }))
}

pub fn file_aad(install_id: &str, box_name: &str, file_id: &str, author_user_id: &str, author_device_id: &str) -> Vec<u8> {
    bytes_of(&json!({ "d": "miniapp-inbox-file/v1", "i": install_id, "b": box_name, "f": file_id, "u": author_user_id, "dv": author_device_id }))
}

pub fn reason_aad(install_id: &str, submission_id: &str, rev: i64, by_user_id: &str, by_device_id: &str) -> Vec<u8> {
    bytes_of(&json!({ "d": "miniapp-inbox-reason/v1", "i": install_id, "s": submission_id, "rev": rev, "by": by_user_id, "dv": by_device_id }))
}

pub fn signing_digest(aad: &[u8], nonce: &[u8], ct: &[u8], wrapped: &[u8]) -> [u8; 32] {
    sha256(&[aad, nonce, ct, wrapped])
}

/// Canonical JSON of `value` plus a `pad` of spaces, so the whole is a multiple of `block` bytes.
pub fn padded(mut value: Map<String, Value>, block: usize) -> Zeroizing<Vec<u8>> {
    value.insert("pad".into(), "".into());
    let mut value = Value::Object(value);
    let bare = bytes_of(&value).len();
    value["pad"] = " ".repeat(bare.div_ceil(block) * block - bare).into();
    Zeroizing::new(bytes_of(&value))
}

// ---------------------------------------------------------------- primitives

pub fn x25519_public_of(private: &[u8; 32]) -> [u8; 32] {
    PublicKey::from(&StaticSecret::from(*private)).to_bytes()
}

/// AES-256-GCM, tag appended.
pub fn gcm_seal(key: &[u8; 32], nonce: &[u8; 12], plain: &[u8], aad: &[u8]) -> Vec<u8> {
    Aes256Gcm::new(key.into()).encrypt(Nonce::from_slice(nonce), Payload { msg: plain, aad }).expect("AES-GCM of at most a few megabytes")
}
/// None when it does not authenticate.
pub fn gcm_open(key: &[u8], nonce: &[u8], ct: &[u8], aad: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    if key.len() != 32 || nonce.len() != 12 || ct.len() < 16 {
        return None;
    }
    let cipher = Aes256Gcm::new_from_slice(key).ok()?;
    cipher.decrypt(Nonce::from_slice(nonce), Payload { msg: ct, aad }).ok().map(Zeroizing::new)
}

fn wrap_key(own: &[u8; 32], their: &[u8; 32], eph_public: &[u8], recipient: &[u8], info: &str) -> Option<Zeroizing<[u8; 32]>> {
    let shared = StaticSecret::from(*own).diffie_hellman(&PublicKey::from(*their));
    // A low-order point gives an all-zero secret: refused.
    if !shared.was_contributory() {
        return None;
    }
    let salt = [eph_public, recipient].concat();
    let mut key = Zeroizing::new([0u8; 32]);
    Hkdf::<Sha256>::new(Some(&salt), shared.as_bytes()).expand(info.as_bytes(), &mut *key).ok()?;
    Some(key)
}

/// `eph_pub(32) || n(12) || AES-256-GCM(HKDF(X25519(eph, R), eph_pub || R, info), n, secret, aad)`. None for a bad recipient key.
pub fn wrap_secret(recipient: &[u8], info: &str, aad: &[u8], secret: &[u8], eph: &[u8; 32], nonce: &[u8; 12]) -> Option<Vec<u8>> {
    let recipient: &[u8; 32] = recipient.try_into().ok()?;
    let eph_public = x25519_public_of(eph);
    let key = wrap_key(eph, recipient, &eph_public, recipient, info)?;
    let mut out = eph_public.to_vec();
    out.extend_from_slice(nonce);
    out.extend_from_slice(&gcm_seal(&key, nonce, secret, aad));
    Some(out)
}
pub fn unwrap_secret(recipient_private: &[u8; 32], info: &str, aad: &[u8], wrapped: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    if wrapped.len() != WRAP_BYTES {
        return None;
    }
    let eph_public: &[u8; 32] = wrapped[..32].try_into().ok()?;
    let recipient = x25519_public_of(recipient_private);
    let key = wrap_key(recipient_private, eph_public, eph_public, &recipient, info)?;
    gcm_open(&*key, &wrapped[32..44], &wrapped[44..], aad)
}
