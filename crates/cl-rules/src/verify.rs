//! Signed rule-set verification: signature, signer permission, anti-rollback, hash chain.
//!
//! No custom crypto: Ed25519 is `ed25519-dalek` (`verify_strict`), the hash is SHA-256 (`sha2`). The engine does NOT
//! decide who may sign: the caller resolves "which devices belong to members who currently hold MANAGE_SAFETY /
//! MANAGE_AUTOMATIONS" and hands the engine that set (`signers`). Signatures are over canonical JSON (see `canon`).

use crate::canon::{canonicalize, CanonError};
use crate::schema::*;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Deserialize)]
pub struct TrustedSigner {
    pub user_id: String,
    pub device_id: String,
    pub public_key_b64: String,
    #[serde(default)]
    pub can_manage_safety: bool,
    #[serde(default)]
    pub can_manage_automations: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ChainPolicy {
    /// version must be cached.version + 1 and prev_hash must equal cached.hash.
    #[default]
    Strict,
    /// A client that was offline for several versions: version must still be greater; a gap skips the link check
    /// (the caller may walk the server's retained versions with `verify_chain_link` first).
    AllowForwardGap,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Cached {
    pub version: u64,
    pub hash: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct VerifyInput {
    pub expected_server_id: String,
    #[serde(default)]
    pub signers: Vec<TrustedSigner>,
    #[serde(default)]
    pub cached: Option<Cached>,
    #[serde(default)]
    pub chain: ChainPolicy,
    /// Unix seconds; when present a document dated more than 5 minutes ahead is refused.
    #[serde(default)]
    pub now: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct Verified {
    pub body: RuleSetBody,
    /// Chain hash of this version (what the next version's `prev_hash` must equal).
    pub hash: String,
    /// `min_engine` exceeds this engine: it still loads, and fails closed per rule it cannot run.
    pub engine_too_old: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VerifyError {
    TooLarge,
    Malformed(String),
    BadSchema,
    WrongServer,
    NonCanonical,
    FutureDated,
    UnknownSigner,
    BadKey,
    BadSignature,
    /// signer lacks the permission for a category present in the rules
    SignerLacksPermission(String),
    /// version not greater than the cached one
    Rollback,
    ChainBroken,
}

impl VerifyError {
    pub fn code(&self) -> &'static str {
        match self {
            VerifyError::TooLarge => "too_large",
            VerifyError::Malformed(_) => "malformed",
            VerifyError::BadSchema => "bad_schema",
            VerifyError::WrongServer => "wrong_server",
            VerifyError::NonCanonical => "non_canonical",
            VerifyError::FutureDated => "future_dated",
            VerifyError::UnknownSigner => "unknown_signer",
            VerifyError::BadKey => "bad_key",
            VerifyError::BadSignature => "bad_signature",
            VerifyError::SignerLacksPermission(_) => "signer_lacks_permission",
            VerifyError::Rollback => "rollback",
            VerifyError::ChainBroken => "chain_broken",
        }
    }
    pub fn message(&self) -> String {
        match self {
            VerifyError::Malformed(m) => format!("malformed rule set: {m}"),
            VerifyError::SignerLacksPermission(p) => format!("signer lacks {p}"),
            other => other.code().replace('_', " "),
        }
    }
}

impl From<CanonError> for VerifyError {
    fn from(_: CanonError) -> Self {
        VerifyError::NonCanonical
    }
}

fn sha256_hex(domain: &[u8], data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(domain);
    h.update(data);
    hex(&h.finalize())
}

pub fn hex(b: &[u8]) -> String {
    const D: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(b.len() * 2);
    for x in b {
        s.push(D[(x >> 4) as usize] as char);
        s.push(D[(x & 15) as usize] as char);
    }
    s
}

/// Bytes that are signed: domain prefix + canonical JSON of the document WITHOUT `sig_b64`.
pub fn signing_bytes(unsigned: &Value) -> Result<Vec<u8>, VerifyError> {
    let mut v = SIGN_DOMAIN.to_vec();
    v.extend_from_slice(canonicalize(unsigned)?.as_bytes());
    Ok(v)
}

/// Chain hash of a document (signature excluded, so it never depends on signature encoding).
pub fn content_hash(unsigned: &Value) -> Result<String, VerifyError> {
    Ok(sha256_hex(HASH_DOMAIN, canonicalize(unsigned)?.as_bytes()))
}

/// sha256 (hex) of the canonical entries array: what `ListDecl.content_hash` and `ClientPartRef.hash` bind.
pub fn list_content_hash(entries: &[String]) -> String {
    let v = Value::Array(entries.iter().map(|s| Value::String(s.clone())).collect());
    sha256_hex(LIST_HASH_DOMAIN, canonicalize(&v).expect("strings always canonicalise").as_bytes())
}

/// Sign an unsigned document (adds `sig_b64`). Used by tooling, the phone and tests; the desktop signs in the Electron
/// main process with its identity key over `signing_bytes`.
pub fn sign_rule_set(unsigned: &Value, key: &SigningKey) -> Result<Value, VerifyError> {
    let bytes = signing_bytes(unsigned)?;
    let sig = key.sign(&bytes);
    let mut out = unsigned.clone();
    out.as_object_mut()
        .ok_or_else(|| VerifyError::Malformed("document is not an object".into()))?
        .insert("sig_b64".into(), Value::String(B64.encode(sig.to_bytes())));
    Ok(out)
}

pub fn verify_rule_set(doc_json: &str, input: &VerifyInput) -> Result<Verified, VerifyError> {
    if doc_json.len() > limits::MAX_DOC_BYTES {
        return Err(VerifyError::TooLarge);
    }
    let doc: Value = serde_json::from_str(doc_json).map_err(|e| VerifyError::Malformed(e.to_string()))?;
    verify_value(doc, input)
}

pub fn verify_value(mut doc: Value, input: &VerifyInput) -> Result<Verified, VerifyError> {
    let obj = doc.as_object_mut().ok_or_else(|| VerifyError::Malformed("document is not an object".into()))?;
    let sig_b64 = match obj.remove("sig_b64") {
        Some(Value::String(s)) => s,
        _ => return Err(VerifyError::Malformed("missing sig_b64".into())),
    };
    let unsigned = doc;
    let body: RuleSetBody =
        serde_json::from_value(unsigned.clone()).map_err(|e| VerifyError::Malformed(e.to_string()))?;
    if body.schema != SCHEMA {
        return Err(VerifyError::BadSchema);
    }
    if body.server_id != input.expected_server_id {
        return Err(VerifyError::WrongServer);
    }
    if body.version == 0 {
        return Err(VerifyError::Malformed("version must be >= 1".into()));
    }
    if body.rules.len() > limits::MAX_RULES || body.lists.len() > limits::MAX_LISTS {
        return Err(VerifyError::Malformed("too many rules or lists".into()));
    }
    let bytes = signing_bytes(&unsigned)?;
    let hash = content_hash(&unsigned)?;

    // Signer + signature. Unknown signer is reported before touching the signature bytes.
    let signer = input
        .signers
        .iter()
        .find(|s| s.user_id == body.signer.user_id && s.device_id == body.signer.device_id)
        .ok_or(VerifyError::UnknownSigner)?;
    let key_bytes = B64.decode(&signer.public_key_b64).map_err(|_| VerifyError::BadKey)?;
    let key_arr: [u8; 32] = key_bytes.as_slice().try_into().map_err(|_| VerifyError::BadKey)?;
    let vk = VerifyingKey::from_bytes(&key_arr).map_err(|_| VerifyError::BadKey)?;
    let sig_bytes = B64.decode(sig_b64.trim()).map_err(|_| VerifyError::BadSignature)?;
    let sig = Signature::from_slice(&sig_bytes).map_err(|_| VerifyError::BadSignature)?;
    vk.verify_strict(&bytes, &sig).map_err(|_| VerifyError::BadSignature)?;

    // Permission: every category present needs its bit; unknown category needs both; empty set needs either.
    let (mut need_safety, mut need_auto) = (false, false);
    for r in &body.rules {
        match r.category.as_str() {
            "protect" => need_safety = true,
            "automation" => need_auto = true,
            _ => {
                need_safety = true;
                need_auto = true;
            }
        }
    }
    if body.rules.is_empty() && !(signer.can_manage_safety || signer.can_manage_automations) {
        return Err(VerifyError::SignerLacksPermission("MANAGE_SAFETY or MANAGE_AUTOMATIONS".into()));
    }
    if need_safety && !signer.can_manage_safety {
        return Err(VerifyError::SignerLacksPermission("MANAGE_SAFETY".into()));
    }
    if need_auto && !signer.can_manage_automations {
        return Err(VerifyError::SignerLacksPermission("MANAGE_AUTOMATIONS".into()));
    }

    if let Some(now) = input.now {
        if body.created_at > now + 300 {
            return Err(VerifyError::FutureDated);
        }
    }

    // Anti-rollback and chain.
    if let Some(c) = &input.cached {
        if body.version <= c.version {
            return Err(VerifyError::Rollback);
        }
        let adjacent = body.version == c.version + 1;
        let linked = body.prev_hash.as_deref() == Some(c.hash.as_str());
        match input.chain {
            ChainPolicy::Strict if !(adjacent && linked) => return Err(VerifyError::ChainBroken),
            ChainPolicy::AllowForwardGap if adjacent && !linked => return Err(VerifyError::ChainBroken),
            _ => {}
        }
    }

    Ok(Verified { engine_too_old: body.min_engine > ENGINE_LEVEL, body, hash })
}

/// Walk helper: does `next` link directly after `prev` (both already verified)?
pub fn verify_chain_link(prev: &Verified, next: &Verified) -> bool {
    next.body.version == prev.body.version + 1 && next.body.prev_hash.as_deref() == Some(prev.hash.as_str())
}
