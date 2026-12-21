//! Bot protocol v1 (Cipherline apps / bots), member side plus the bot-side seals the golden vectors need.
//!
//! Byte-exact port of the frozen reference library `packages/bot-protocol` (Cipherline repo, spec
//! `docs/specs/bot-protocol-v1.md` revision 2) and of the desktop's Node port `apps/desktop/electron/app-crypto.ts`.
//! No new construction: ECIES-1 is X25519 + HKDF-SHA256 (empty salt) + AES-256-GCM, signed with Ed25519; every
//! transcript, check and error code follows the library. `tests.rs` proves it against all 13 frozen vector files in
//! `test-vectors/bot-protocol/` (every positive vector, all 51 negative cases; the 3 dm-v3 ones through
//! [`crate::envelope::decrypt_v3`]). Any change that alters a byte is protocol v2, never a silent edit.
//!
//! Inputs that arrive from the network or the renderer (envelopes, contexts, device bundles, `Declared`, signers)
//! are taken as `serde_json::Value`, so a field of the wrong type fails exactly where the TypeScript does: the
//! negative vectors feed such inputs. Errors carry the library's code; `Display` is `[BOTP:<CODE>] <detail>`.
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use ed25519_dalek::{Signature, Signer as _, SigningKey, Verifier as _, VerifyingKey};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use rand_core::{OsRng, RngCore};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use x25519_dalek::{PublicKey as XPublic, StaticSecret};
use zeroize::Zeroize;

use crate::js_json;

mod voice;
pub use voice::*;

#[cfg(test)]
mod tests;

// ── Errors ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    Malformed,
    Unsupported,
    LowOrder,
    AuthFailed,
    BadSignature,
    ContextMismatch,
    Stale,
    TooLarge,
    InboxMismatch,
}

impl Code {
    pub fn as_str(self) -> &'static str {
        match self {
            Code::Malformed => "MALFORMED",
            Code::Unsupported => "UNSUPPORTED",
            Code::LowOrder => "LOW_ORDER",
            Code::AuthFailed => "AUTH_FAILED",
            Code::BadSignature => "BAD_SIGNATURE",
            Code::ContextMismatch => "CONTEXT_MISMATCH",
            Code::Stale => "STALE",
            Code::TooLarge => "TOO_LARGE",
            Code::InboxMismatch => "INBOX_MISMATCH",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("[BOTP:{}] {msg}", code.as_str())]
pub struct BotError {
    pub code: Code,
    pub msg: String,
}

pub type BotResult<T> = Result<T, BotError>;

fn fail<T>(code: Code, msg: impl Into<String>) -> BotResult<T> {
    Err(BotError { code, msg: msg.into() })
}

// ── Constants ────────────────────────────────────────────────────────────

pub const ALG_TO_BOT: &str = "x25519-hkdf-sha256-aes256gcm";
pub const ALG_TO_SELF: &str = "x25519-hkdf-sha256-aes256gcm-self";
pub const ALG_REPLY: &str = "aes256gcm-replykey";
pub const ALG_POST: &str = "x25519-hkdf-sha256-aes256gcm-inbox";

pub const LIMIT_POST_BYTES: usize = 64 * 1024;
pub const LIMIT_TO_BOT_BYTES: usize = 16 * 1024;
pub const MAX_BOT_DEVICES: usize = 8;
pub const DEFAULT_MAX_AGE_MS: u64 = 15 * 60 * 1000;
pub const DEFAULT_MAX_SKEW_MS: u64 = 5 * 60 * 1000;
pub const INVOCATION_LEDGER_TTL_MS: u64 = 20 * 60 * 1000;
pub const BOT_DEVICE_PROOF_PREFIX: &str = "cipherline-bot-device-register:v1";
const BOT_DEVICE_PROOF_WINDOW_S: i128 = 300;
pub const INBOX_INFO_PREFIX: &str = "cipherline/channel-inbox/v1/";
pub const REQUEST_SIGNATURE_WINDOW_S: u64 = 300;
const LABEL_PREFIX: &str = "cipherline/bot-protocol/v1/";
const MAX_SAFE: u64 = (1u64 << 53) - 1;

// ── Test-only fixed randomness (never compiled into a build) ─────────────

#[derive(Clone, Default)]
pub(crate) struct Fixed {
    pub eph: Option<Vec<u8>>,
    pub nonce: Option<Vec<u8>>,
    pub jti: Option<Vec<u8>>,
    pub iat_ms: Option<u64>,
    pub kf: Option<Vec<u8>>,
}

#[cfg(test)]
thread_local! {
    static FIXED: std::cell::RefCell<Option<Fixed>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(crate) fn with_fixed<T>(f: Fixed, body: impl FnOnce() -> T) -> T {
    FIXED.with(|c| *c.borrow_mut() = Some(f));
    let out = body();
    FIXED.with(|c| *c.borrow_mut() = None);
    out
}

fn fixed() -> Option<Fixed> {
    #[cfg(test)]
    {
        FIXED.with(|c| c.borrow().clone())
    }
    #[cfg(not(test))]
    {
        None
    }
}

fn random(n: usize) -> Vec<u8> {
    let mut v = vec![0u8; n];
    OsRng.fill_bytes(&mut v);
    v
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

// ── Encoding (spec section 2) ────────────────────────────────────────────

pub fn b64encode(b: &[u8]) -> String {
    STANDARD.encode(b)
}

/// Strict base64: the one canonical padded spelling only (Node's decode-then-re-encode check).
pub fn b64decode(v: Option<&Value>, len: Option<usize>, what: &str) -> BotResult<Vec<u8>> {
    let Some(s) = v.and_then(Value::as_str) else { return fail(Code::Malformed, format!("{what}: not a string")) };
    b64decode_str(s, len, what)
}

pub fn b64decode_str(s: &str, len: Option<usize>, what: &str) -> BotResult<Vec<u8>> {
    let out = match STANDARD.decode(s) {
        Ok(o) if STANDARD.encode(&o) == s => o,
        _ => return fail(Code::Malformed, format!("{what}: non-canonical base64")),
    };
    if let Some(l) = len {
        if out.len() != l {
            return fail(Code::Malformed, format!("{what}: expected {l} bytes, got {}", out.len()));
        }
    }
    Ok(out)
}

pub fn b64url_encode(b: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(b)
}

fn b64url_decode(s: &str, len: usize, what: &str) -> BotResult<Vec<u8>> {
    match URL_SAFE_NO_PAD.decode(s) {
        Ok(o) if URL_SAFE_NO_PAD.encode(&o) == s && o.len() == len => Ok(o),
        _ => fail(Code::Malformed, format!("{what}: non-canonical base64url")),
    }
}

fn hex_decode_strict(s: &str, len: usize) -> BotResult<Vec<u8>> {
    if s.len() & 1 == 1 || !s.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) {
        return fail(Code::Malformed, "hex: not lower-case hex");
    }
    let out: Vec<u8> = (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap_or(0)).collect();
    if out.len() != len {
        return fail(Code::Malformed, format!("hex: expected {len} bytes"));
    }
    Ok(out)
}

/// lp(x) = u32be(len(x)) || x.
fn lp(x: &[u8]) -> Vec<u8> {
    let mut o = (x.len() as u32).to_be_bytes().to_vec();
    o.extend_from_slice(x);
    o
}

fn lps(x: &str) -> Vec<u8> {
    lp(x.as_bytes())
}

fn cat(parts: &[&[u8]]) -> Vec<u8> {
    parts.concat()
}

pub fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36 && b.iter().enumerate().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { *c == b'-' } else { c.is_ascii_hexdigit() })
}

/// `normId`: a UUID string, lower-cased; anything else (including a non-string) is MALFORMED.
pub fn norm_id(v: Option<&Value>, what: &str) -> BotResult<String> {
    match v.and_then(Value::as_str) {
        Some(s) if is_uuid(s) => Ok(s.to_ascii_lowercase()),
        _ => fail(Code::Malformed, format!("{what} is not a UUID")),
    }
}

pub fn norm_id_str(s: &str, what: &str) -> BotResult<String> {
    if is_uuid(s) {
        Ok(s.to_ascii_lowercase())
    } else {
        fail(Code::Malformed, format!("{what} is not a UUID"))
    }
}

fn norm_opt_id(v: Option<&Value>, what: &str) -> BotResult<String> {
    match v {
        None | Some(Value::Null) => Ok(String::new()),
        Some(Value::String(s)) if s.is_empty() => Ok(String::new()),
        other => norm_id(other, what),
    }
}

fn get<'a>(v: &'a Value, k: &str) -> Option<&'a Value> {
    v.as_object().and_then(|o| o.get(k))
}

/// JavaScript truthiness of a JSON value (`undefined` = None).
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|f| f != 0.0 && !f.is_nan()).unwrap_or(true),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// `Number.isSafeInteger(x) && x >= 0`, giving the integer.
fn safe_uint(v: Option<&Value>) -> Option<u64> {
    let n = match v? {
        Value::Number(n) => n,
        _ => return None,
    };
    if let Some(u) = n.as_u64() {
        return (u <= MAX_SAFE).then_some(u);
    }
    if n.as_i64().is_some() {
        return None;
    }
    let f = n.as_f64()?;
    (f.is_finite() && f.trunc() == f && f >= 0.0 && f <= MAX_SAFE as f64).then_some(f as u64)
}

fn num_eq(v: Option<&Value>, x: f64) -> bool {
    v.and_then(Value::as_f64) == Some(x)
}

/// Keys sorted by UTF-16 code units, no whitespace, numbers and strings as `JSON.stringify`.
pub fn canonical_json(v: &Value) -> String {
    let mut out = String::new();
    write_canonical(&mut out, v);
    out
}

fn write_canonical(out: &mut String, v: &Value) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => js_json::write_number(out, n),
        Value::String(s) => js_json::write_string(out, s),
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_canonical(out, x);
            }
            out.push(']');
        }
        Value::Object(o) => {
            let mut keys: Vec<&String> = o.keys().collect();
            keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            out.push('{');
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                js_json::write_string(out, k);
                out.push(':');
                write_canonical(out, &o[*k]);
            }
            out.push('}');
        }
    }
}

/// `JSON.parse` of UTF-8 bytes that refuses invalid UTF-8 and duplicate object keys at any depth (review L3).
pub fn parse_json_strict(bytes: &[u8]) -> BotResult<Value> {
    let Ok(text) = std::str::from_utf8(bytes) else { return fail(Code::Malformed, "utf8: invalid") };
    let Ok(value) = serde_json::from_str::<Value>(text) else { return fail(Code::Malformed, "plaintext is not JSON") };
    struct Frame {
        obj: bool,
        keys: std::collections::HashSet<String>,
        expect_key: bool,
    }
    let mut stack: Vec<Frame> = Vec::new();
    let b = text.as_bytes();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'"' => {
                let mut j = i + 1;
                while b[j] != b'"' {
                    j += if b[j] == b'\\' { 2 } else { 1 };
                }
                if let Some(top) = stack.last_mut() {
                    if top.obj && top.expect_key {
                        let key: String = serde_json::from_str(&text[i..=j]).unwrap_or_default();
                        if !top.keys.insert(key.clone()) {
                            return fail(Code::Malformed, format!("duplicate JSON key \"{key}\""));
                        }
                        top.expect_key = false;
                    }
                }
                i = j;
            }
            b'{' => stack.push(Frame { obj: true, keys: Default::default(), expect_key: true }),
            b'[' => stack.push(Frame { obj: false, keys: Default::default(), expect_key: false }),
            b'}' | b']' => {
                stack.pop();
            }
            b',' => {
                if let Some(top) = stack.last_mut() {
                    if top.obj {
                        top.expect_key = true;
                    }
                }
            }
            _ => {}
        }
        i += 1;
    }
    Ok(value)
}

// ── Primitives (X25519, Ed25519, HKDF-SHA256, HMAC-SHA256, SHA-256, AES-256-GCM) ──

fn arr32(b: &[u8], what: &str) -> BotResult<[u8; 32]> {
    b.try_into().or_else(|_| fail(Code::Malformed, format!("{what} must be 32 bytes")))
}

fn sha256(b: &[u8]) -> [u8; 32] {
    Sha256::digest(b).into()
}

fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut m = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC takes any key length");
    m.update(msg);
    m.finalize().into_bytes().into()
}

/// Empty salt = RFC 5869 "not provided", as the desktop's `hkdfSync(…, '', …)`.
pub fn hkdf32(ikm: &[u8], salt: &[u8], info: &[u8]) -> [u8; 32] {
    let mut out = [0u8; 32];
    Hkdf::<Sha256>::new(Some(salt), ikm).expand(info, &mut out).expect("32 bytes is a valid HKDF length");
    out
}

pub fn x25519_public(secret: &[u8]) -> BotResult<[u8; 32]> {
    let s = StaticSecret::from(arr32(secret, "X25519 secret")?);
    Ok(XPublic::from(&s).to_bytes())
}

/// X25519 with the all-zero check (engine MED-11).
pub fn x25519_shared(secret: &[u8], public: &[u8]) -> BotResult<[u8; 32]> {
    let s = StaticSecret::from(arr32(secret, "X25519 secret")?);
    let p = XPublic::from(arr32(public, "X25519 public key")?);
    let ss = s.diffie_hellman(&p).to_bytes();
    if ss.ct_eq(&[0u8; 32]).into() {
        return fail(Code::LowOrder, "all-zero X25519 shared secret");
    }
    Ok(ss)
}

pub fn ed25519_public(seed: &[u8]) -> BotResult<[u8; 32]> {
    Ok(SigningKey::from_bytes(&arr32(seed, "Ed25519 seed")?).verifying_key().to_bytes())
}

fn ed25519_sign(seed: &[u8], msg: &[u8]) -> BotResult<[u8; 64]> {
    Ok(SigningKey::from_bytes(&arr32(seed, "Ed25519 seed")?).sign(msg).to_bytes())
}

/// RFC 8032 verification (canonical S), as OpenSSL does on the desktop.
fn ed25519_verify(public: &[u8], msg: &[u8], sig: &[u8]) -> bool {
    let (Ok(p), Ok(s)) = (<[u8; 32]>::try_from(public), <[u8; 64]>::try_from(sig)) else { return false };
    let Ok(vk) = VerifyingKey::from_bytes(&p) else { return false };
    vk.verify(msg, &Signature::from_bytes(&s)).is_ok()
}

fn aes_gcm_seal(key: &[u8], nonce: &[u8], aad: &[u8], pt: &[u8]) -> BotResult<Vec<u8>> {
    if key.len() != 32 || nonce.len() != 12 {
        return fail(Code::Malformed, "AES-GCM key/nonce length");
    }
    let c = Aes256Gcm::new_from_slice(key).expect("32-byte key");
    c.encrypt(Nonce::from_slice(nonce), Payload { msg: pt, aad }).or_else(|_| fail(Code::Malformed, "AES-GCM seal"))
}

fn aes_gcm_open(key: &[u8], nonce: &[u8], aad: &[u8], ct: &[u8]) -> BotResult<Vec<u8>> {
    if key.len() != 32 || nonce.len() != 12 {
        return fail(Code::Malformed, "AES-GCM key/nonce length");
    }
    if ct.len() < 16 {
        return fail(Code::Malformed, "ciphertext shorter than the GCM tag");
    }
    let c = Aes256Gcm::new_from_slice(key).expect("32-byte key");
    c.decrypt(Nonce::from_slice(nonce), Payload { msg: ct, aad }).or_else(|_| fail(Code::AuthFailed, "AES-GCM authentication failed"))
}

// ── Transcripts (spec section 3) ─────────────────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq)]
enum Purpose {
    ToBot,
    ToSelf,
    Reply,
    Post,
}

impl Purpose {
    fn as_str(self) -> &'static str {
        match self {
            Purpose::ToBot => "to-bot",
            Purpose::ToSelf => "to-self",
            Purpose::Reply => "reply",
            Purpose::Post => "post",
        }
    }
}

fn label(kind: &str, purpose: Option<Purpose>) -> Vec<u8> {
    let mut s = format!("{LABEL_PREFIX}{kind}");
    if let Some(p) = purpose {
        s.push('/');
        s.push_str(p.as_str());
    }
    lps(&s)
}

fn ecies_info(purpose: Purpose, epk: &[u8], recipient_pub: &[u8]) -> Vec<u8> {
    cat(&[&label("key", Some(purpose)), &lp(epk), &lp(recipient_pub)])
}

enum F<'a> {
    S(&'a str),
    B(&'a [u8]),
}

fn aad(purpose: Purpose, fields: &[F]) -> Vec<u8> {
    let mut o = label("aad", Some(purpose));
    for f in fields {
        o.extend(match f {
            F::S(s) => lps(s),
            F::B(b) => lp(b),
        });
    }
    o
}

fn sig_message(aad_bytes: &[u8], nonce: &[u8], ct: &[u8]) -> Vec<u8> {
    cat(&[&label("sig", None), aad_bytes, &lp(nonce), &lp(ct)])
}

// ── Binding block _bp (spec 2.1) ─────────────────────────────────────────

/// The `_bp` block, decoded and checked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Binding {
    pub iat: u64,
    pub jti: String,
    pub sp: Option<String>,
    pub edit_of: Option<String>,
    /// (kf_b64, ts)
    pub fk: Option<(String, u64)>,
}

impl Binding {
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("iat".into(), json!(self.iat));
        m.insert("jti".into(), json!(self.jti));
        if let Some(sp) = &self.sp {
            m.insert("sp".into(), json!(sp));
        }
        if let Some(e) = &self.edit_of {
            m.insert("edit_of".into(), json!(e));
        }
        if let Some((kf, ts)) = &self.fk {
            m.insert("fk".into(), json!({ "kf_b64": kf, "ts": ts }));
        }
        Value::Object(m)
    }
}

fn new_binding(sp: Option<String>, edit_of: Option<String>) -> Binding {
    let f = fixed();
    let iat = f.as_ref().and_then(|f| f.iat_ms).unwrap_or_else(now_ms);
    let jti = f.as_ref().and_then(|f| f.jti.clone()).unwrap_or_else(|| random(16));
    Binding { iat, jti: b64encode(&jti), sp, edit_of, fk: None }
}

fn normalise_payload(payload: &Value) -> BotResult<Map<String, Value>> {
    let Some(o) = payload.as_object() else { return fail(Code::Malformed, "sealed payload must be a JSON object") };
    let mut o = o.clone();
    o.shift_remove("_bp");
    Ok(o)
}

fn encode_plain(payload: &Map<String, Value>, binding: &Binding) -> Vec<u8> {
    let mut o = payload.clone();
    o.insert("_bp".into(), binding.to_value());
    js_json::stringify(&Value::Object(o)).into_bytes()
}

fn decode_plain(pt: &[u8]) -> BotResult<(Map<String, Value>, Binding)> {
    let parsed = parse_json_strict(pt)?;
    let Value::Object(mut payload) = parsed else { return fail(Code::Malformed, "plaintext is not a JSON object") };
    let bp = payload.shift_remove("_bp");
    let Some(b) = bp.as_ref().filter(|b| b.is_object()) else { return fail(Code::Malformed, "missing _bp binding") };
    let Some(iat) = safe_uint(get(b, "iat")) else { return fail(Code::Malformed, "_bp.iat") };
    let Some(jti) = get(b, "jti").and_then(Value::as_str) else { return fail(Code::Malformed, "_bp.jti") };
    b64decode_str(jti, Some(16), "_bp.jti")?;
    let mut binding = Binding { iat, jti: jti.to_string(), sp: None, edit_of: None, fk: None };
    if let Some(sp) = get(b, "sp") {
        let Some(sp) = sp.as_str() else { return fail(Code::Malformed, "_bp.sp") };
        b64decode_str(sp, Some(32), "_bp.sp")?;
        binding.sp = Some(sp.to_string());
    }
    if let Some(e) = get(b, "edit_of") {
        if !e.is_string() {
            return fail(Code::Malformed, "_bp.edit_of");
        }
        binding.edit_of = Some(norm_id(Some(e), "_bp.edit_of")?);
    }
    if let Some(fk) = get(b, "fk") {
        let kf = get(fk, "kf_b64").and_then(Value::as_str);
        let ts = safe_uint(get(fk, "ts"));
        let (Some(kf), Some(ts)) = (kf.filter(|_| fk.is_object()), ts) else { return fail(Code::Malformed, "_bp.fk") };
        b64decode_str(kf, Some(32), "_bp.fk.kf_b64")?;
        binding.fk = Some((kf.to_string(), ts));
    }
    Ok((payload, binding))
}

pub fn check_fresh(binding: &Binding, now: u64, max_age_ms: u64, max_skew_ms: u64) -> BotResult<()> {
    let (iat, now) = (binding.iat as i128, now as i128);
    if iat < now - max_age_ms as i128 {
        return fail(Code::Stale, "iat too old");
    }
    if iat > now + max_skew_ms as i128 {
        return fail(Code::Stale, "iat in the future");
    }
    Ok(())
}

// ── ECIES-1 (spec section 4) ─────────────────────────────────────────────

struct Sealed {
    epk: [u8; 32],
    nonce: Vec<u8>,
    ct: Vec<u8>,
    sig: [u8; 64],
}

fn ecies_seal(purpose: Purpose, recipient_pub: &[u8], aad_of: impl FnOnce(&[u8]) -> BotResult<Vec<u8>>, plaintext: &[u8], signer_seed: &[u8]) -> BotResult<Sealed> {
    let f = fixed();
    let mut e = f.as_ref().and_then(|f| f.eph.clone()).unwrap_or_else(|| random(32));
    let epk = x25519_public(&e)?;
    let mut ss = x25519_shared(&e, recipient_pub)?;
    let mut key = hkdf32(&ss, &[], &ecies_info(purpose, &epk, recipient_pub));
    let nonce = f.as_ref().and_then(|f| f.nonce.clone()).unwrap_or_else(|| random(12));
    let r = (|| {
        let aad_bytes = aad_of(&epk)?;
        let ct = aes_gcm_seal(&key, &nonce, &aad_bytes, plaintext)?;
        let sig = ed25519_sign(signer_seed, &sig_message(&aad_bytes, &nonce, &ct))?;
        Ok(Sealed { epk, nonce: nonce.clone(), ct, sig })
    })();
    e.zeroize();
    ss.zeroize();
    key.zeroize();
    r
}

fn ecies_open(purpose: Purpose, recipient_secret: &[u8], recipient_pub: &[u8], epk: &[u8], nonce: &[u8], ct: &[u8], aad_bytes: &[u8]) -> BotResult<Vec<u8>> {
    let mut ss = x25519_shared(recipient_secret, epk)?;
    let mut key = hkdf32(&ss, &[], &ecies_info(purpose, epk, recipient_pub));
    let r = aes_gcm_open(&key, nonce, aad_bytes, ct);
    ss.zeroize();
    key.zeroize();
    r
}

fn verify_sig(signer_pub: &[u8], aad_bytes: &[u8], nonce: &[u8], ct: &[u8], sig: &[u8]) -> BotResult<()> {
    if !ed25519_verify(signer_pub, &sig_message(aad_bytes, nonce, ct), sig) {
        return fail(Code::BadSignature, "envelope signature does not verify");
    }
    Ok(())
}

// ── Device certificates and registration (spec section 14) ───────────────

/// First 32 hex digits of SHA-256(root_pub), in groups of 4 (what the Apps page shows).
pub fn app_root_fingerprint(root_pub_b64: &str) -> BotResult<String> {
    let h = crate::encoding::hex(&sha256(&b64decode_str(root_pub_b64, Some(32), "root_pub_b64")?));
    Ok(h.as_bytes()[..32].chunks(4).map(|c| std::str::from_utf8(c).unwrap_or_default()).collect::<Vec<_>>().join(" "))
}

fn device_cert_message(app_id: &str, d: &Value, created_at: Option<&Value>) -> BotResult<Vec<u8>> {
    let Some(created_at) = safe_uint(created_at) else { return fail(Code::Malformed, "cert_created_at") };
    Ok(cat(&[
        &lps(&format!("{LABEL_PREFIX}cert/device")),
        &lps(&norm_id_str(app_id, "app_id")?),
        &lps(&norm_id(get(d, "device_id"), "device_id")?),
        &lp(&b64decode(get(d, "identity_pub_b64"), Some(32), "identity_pub_b64")?),
        &lp(&b64decode(get(d, "prekey_pub_b64"), Some(32), "prekey_pub_b64")?),
        &lps(&created_at.to_string()),
    ]))
}

fn device_label(d: &Value) -> String {
    get(d, "device_id").map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).unwrap_or_else(|| "undefined".into())
}

/// Usable only if the PINNED app root key certified it and its prekey carries a valid identity signature.
/// Returns (identity_pub, prekey_pub).
pub fn verify_bot_device(app_id: &str, root_pub_b64: &str, d: &Value) -> BotResult<([u8; 32], [u8; 32])> {
    let root = b64decode_str(root_pub_b64, Some(32), "root_pub_b64")?;
    let Some(cert_b64) = get(d, "cert_b64").filter(|v| v.is_string()) else {
        return fail(Code::BadSignature, format!("device {} has no certificate", device_label(d)));
    };
    let cert = b64decode(Some(cert_b64), Some(64), "cert_b64")?;
    if !ed25519_verify(&root, &device_cert_message(app_id, d, get(d, "cert_created_at"))?, &cert) {
        return fail(Code::BadSignature, format!("device {} is not certified by the app root key", device_label(d)));
    }
    let identity = arr32(&b64decode(get(d, "identity_pub_b64"), Some(32), "identity_pub_b64")?, "identity")?;
    let prekey = arr32(&b64decode(get(d, "prekey_pub_b64"), Some(32), "prekey_pub_b64")?, "prekey")?;
    if !ed25519_verify(&identity, &prekey, &b64decode(get(d, "prekey_sig_b64"), Some(64), "prekey_sig_b64")?) {
        return fail(Code::BadSignature, format!("prekey signature invalid for device {}", device_label(d)));
    }
    Ok((identity, prekey))
}

/// App-owner side (spec 14): the app root key certifies one device bundle. Ported for tests and tools; members
/// never hold a root key.
pub fn certify_bot_device(root_seed: &[u8], app_id: &str, bundle: &Value, created_at: u64) -> BotResult<Value> {
    let cert = ed25519_sign(root_seed, &device_cert_message(app_id, bundle, Some(&json!(created_at)))?)?;
    let mut b = bundle.as_object().cloned().unwrap_or_default();
    b.insert("device_id".into(), json!(norm_id(get(bundle, "device_id"), "device_id")?));
    b.insert("cert_created_at".into(), json!(created_at));
    b.insert("cert_b64".into(), json!(b64encode(&cert)));
    Ok(Value::Object(b))
}

/// Identity keys of an app's CERTIFIED devices: `{ keys: {device_id: identity_pub_b64}, rejected: [device_id] }`.
pub fn certified_device_keys(app_id: &str, root_pub_b64: &str, devices: &[Value]) -> Value {
    let mut keys = Map::new();
    let mut rejected = Vec::new();
    for d in devices {
        let ok = verify_bot_device(app_id, root_pub_b64, d).and_then(|_| norm_id(get(d, "device_id"), "device_id"));
        match ok {
            Ok(id) => {
                keys.insert(id, get(d, "identity_pub_b64").cloned().unwrap_or(Value::Null));
            }
            Err(_) => rejected.push(get(d, "device_id").cloned().unwrap_or(Value::Null)),
        }
    }
    json!({ "keys": keys, "rejected": rejected })
}

/// API-side check, ported so this crate passes every vector (members never rely on it).
pub fn verify_bot_device_registration(app_id: &str, root_pub_b64: &str, r: &Value, now_sec: i64) -> bool {
    (|| -> BotResult<bool> {
        if let Some(ts) = get(r, "proof_ts").and_then(Value::as_f64) {
            if (now_sec as f64 - ts).abs() > BOT_DEVICE_PROOF_WINDOW_S as f64 {
                return Ok(false);
            }
        }
        verify_bot_device(app_id, root_pub_b64, r)?;
        let identity = b64decode(get(r, "identity_pub_b64"), Some(32), "identity_pub_b64")?;
        let Some(ts) = safe_uint(get(r, "proof_ts")) else { return fail(Code::Malformed, "proof_ts") };
        let msg = format!(
            "{BOT_DEVICE_PROOF_PREFIX}:{}:{}:{}:{}:{ts}",
            norm_id_str(app_id, "app_id")?,
            norm_id(get(r, "device_id"), "device_id")?,
            get(r, "identity_pub_b64").and_then(Value::as_str).unwrap_or_default(),
            get(r, "prekey_pub_b64").and_then(Value::as_str).unwrap_or_default(),
        );
        Ok(ed25519_verify(&identity, msg.as_bytes(), &b64decode(get(r, "proof_b64"), Some(64), "proof_b64")?))
    })()
    .unwrap_or(false)
}

// ── SealedToBot / SealedSelf (spec sections 5, 6) ────────────────────────

/// A member device bundle: its X25519 prekey must be signed by its identity key (engine CRIT-7).
pub fn verify_device_bundle(d: &Value) -> BotResult<([u8; 32], [u8; 32])> {
    norm_id(get(d, "device_id"), "device_id")?;
    let identity = arr32(&b64decode(get(d, "identity_pub_b64"), Some(32), "identity_pub_b64")?, "identity")?;
    let prekey = arr32(&b64decode(get(d, "prekey_pub_b64"), Some(32), "prekey_pub_b64")?, "prekey")?;
    let sig = b64decode(get(d, "prekey_sig_b64"), Some(64), "prekey_sig_b64")?;
    if !ed25519_verify(&identity, &prekey, &sig) {
        return fail(Code::BadSignature, format!("prekey signature invalid for device {}", device_label(d)));
    }
    Ok((identity, prekey))
}

fn kind_string(kind: Option<&Value>) -> BotResult<String> {
    if let Some(k @ ("message" | "voice_key")) = kind.and_then(Value::as_str) {
        return Ok(k.into());
    }
    match kind.and_then(Value::as_f64) {
        Some(k) if k.trunc() == k && (1.0..=5.0).contains(&k) => Ok((k as u64).to_string()),
        _ => fail(Code::Malformed, "kind must be 1-5, \"message\" or \"voice_key\""),
    }
}

fn check_ctx(ctx: &Value) -> BotResult<()> {
    if num_eq(get(ctx, "kind"), 3.0) && !truthy(get(ctx, "message_id")) {
        return fail(Code::Malformed, "a component interaction (kind 3) needs message_id");
    }
    Ok(())
}

fn invocation_aad(alg: &str, purpose: Purpose, ctx: &Value, to_device_id: Option<&Value>, sender_user_id: Option<&Value>, sender_device_id: Option<&Value>, epk: &[u8]) -> BotResult<Vec<u8>> {
    let app = norm_id(get(ctx, "application_id"), "application_id")?;
    let guild = norm_opt_id(get(ctx, "guild_id"), "guild_id")?;
    let channel = norm_id(get(ctx, "channel_id"), "channel_id")?;
    let kind = kind_string(get(ctx, "kind"))?;
    let message = norm_opt_id(get(ctx, "message_id"), "message_id")?;
    let to = norm_id(to_device_id, "to_device_id")?;
    let su = norm_id(sender_user_id, "sender_user_id")?;
    let sd = norm_id(sender_device_id, "sender_device_id")?;
    Ok(aad(purpose, &[F::S(alg), F::S(&app), F::S(&guild), F::S(&channel), F::S(&kind), F::S(&message), F::S(&to), F::S(&su), F::S(&sd), F::B(epk)]))
}

/// The member's own signing identity.
pub struct SenderIdentity<'a> {
    pub user_id: &'a str,
    pub device_id: &'a str,
    pub identity_seed: &'a [u8],
}

fn seal_invocation(purpose: Purpose, plain: &Value, ctx: &Value, device: &Value, prekey_pub: &[u8], sender: &SenderIdentity, binding: &Binding) -> BotResult<Map<String, Value>> {
    check_ctx(ctx)?;
    let alg = if purpose == Purpose::ToBot { ALG_TO_BOT } else { ALG_TO_SELF };
    let plaintext = encode_plain(&normalise_payload(plain)?, binding);
    let su = Value::String(sender.user_id.into());
    let sd = Value::String(sender.device_id.into());
    let s = ecies_seal(purpose, prekey_pub, |epk| invocation_aad(alg, purpose, ctx, get(device, "device_id"), Some(&su), Some(&sd), epk), &plaintext, sender.identity_seed)?;
    let mut m = Map::new();
    m.insert("to_device_id".into(), json!(norm_id(get(device, "device_id"), "to_device_id")?));
    m.insert("epk_b64".into(), json!(b64encode(&s.epk)));
    m.insert("nonce_b64".into(), json!(b64encode(&s.nonce)));
    m.insert("ct_b64".into(), json!(b64encode(&s.ct)));
    m.insert("sender_device_id".into(), json!(norm_id_str(sender.device_id, "sender_device_id")?));
    m.insert("sig_b64".into(), json!(b64encode(&s.sig)));
    Ok(m)
}

fn sender_binding(sender: &SenderIdentity) -> BotResult<Binding> {
    Ok(new_binding(Some(b64encode(&ed25519_public(sender.identity_seed)?)), None))
}

fn json_len(v: &Value) -> usize {
    js_json::stringify(v).len()
}

/// Seal one invocation to one CERTIFIED bot device. `binding` shares one `_bp` across a fan-out.
pub fn seal_to_bot(plain: &Value, ctx: &Value, device: &Value, app_root_pub_b64: &str, sender: &SenderIdentity, binding: Option<&Binding>) -> BotResult<Value> {
    let app_id = get(ctx, "application_id").and_then(Value::as_str).unwrap_or_default();
    let (_, prekey) = verify_bot_device(app_id, app_root_pub_b64, device)?;
    let binding = match binding {
        Some(b) => b.clone(),
        None => sender_binding(sender)?,
    };
    let s = seal_invocation(Purpose::ToBot, plain, ctx, device, &prekey, sender, &binding)?;
    let env = json!({
        "v": 1, "alg": ALG_TO_BOT, "to_device_id": s["to_device_id"], "epk_b64": s["epk_b64"], "nonce_b64": s["nonce_b64"],
        "ct_b64": s["ct_b64"], "sender_user_id": norm_id_str(sender.user_id, "sender_user_id")?, "sender_device_id": s["sender_device_id"],
        "sig_b64": s["sig_b64"],
    });
    if json_len(&env) > LIMIT_TO_BOT_BYTES {
        return fail(Code::TooLarge, "SealedToBot over 16 KiB");
    }
    Ok(env)
}

/// Seal to every certified bot device (at most 8) with one shared binding; uncertified devices are skipped.
/// Returns (sealed envelopes, skipped device ids, binding).
pub fn seal_to_bot_devices(plain: &Value, ctx: &Value, devices: &[Value], app_root_pub_b64: &str, sender: &SenderIdentity) -> BotResult<(Vec<Value>, Vec<Value>, Binding)> {
    if devices.len() > MAX_BOT_DEVICES {
        return fail(Code::TooLarge, "more than 8 bot devices");
    }
    let binding = sender_binding(sender)?;
    let mut sealed = Vec::new();
    let mut skipped = Vec::new();
    for d in devices {
        match seal_to_bot(plain, ctx, d, app_root_pub_b64, sender, Some(&binding)) {
            Ok(e) => sealed.push(e),
            Err(e) if matches!(e.code, Code::BadSignature | Code::Malformed | Code::LowOrder) => {
                skipped.push(get(d, "device_id").cloned().unwrap_or(Value::Null));
            }
            Err(e) => return Err(e),
        }
    }
    if sealed.is_empty() {
        return fail(Code::Malformed, "no bot device could be sealed to");
    }
    Ok((sealed, skipped, binding))
}

/// An opened invocation.
#[derive(Clone, Debug)]
pub struct OpenedInvocation {
    pub payload: Map<String, Value>,
    pub binding: Binding,
    pub sender_user_id: String,
    pub sender_device_id: String,
    pub sender_identity_pub_b64: String,
}

#[allow(clippy::too_many_arguments)]
fn open_invocation(purpose: Purpose, env: &Value, sender_user_id: Option<&Value>, ctx: &Value, my_device_id: &str, prekey_secret: &[u8], now: u64, max_age_ms: u64) -> BotResult<OpenedInvocation> {
    check_ctx(ctx)?;
    let alg = if purpose == Purpose::ToBot { ALG_TO_BOT } else { ALG_TO_SELF };
    if !num_eq(get(env, "v"), 1.0) {
        return fail(Code::Unsupported, "unsupported envelope version");
    }
    if get(env, "alg").and_then(Value::as_str) != Some(alg) {
        return fail(Code::Unsupported, "unexpected alg");
    }
    if norm_id(get(env, "to_device_id"), "to_device_id")? != norm_id_str(my_device_id, "my device_id")? {
        return fail(Code::ContextMismatch, "envelope is addressed to another device");
    }
    let epk = b64decode(get(env, "epk_b64"), Some(32), "epk_b64")?;
    let nonce = b64decode(get(env, "nonce_b64"), Some(12), "nonce_b64")?;
    let ct = b64decode(get(env, "ct_b64"), None, "ct_b64")?;
    let sig = b64decode(get(env, "sig_b64"), Some(64), "sig_b64")?;
    let aad_bytes = invocation_aad(alg, purpose, ctx, get(env, "to_device_id"), sender_user_id, get(env, "sender_device_id"), &epk)?;
    let my_pub = x25519_public(prekey_secret)?;
    let pt = ecies_open(purpose, prekey_secret, &my_pub, &epk, &nonce, &ct, &aad_bytes)?;
    let (payload, binding) = decode_plain(&pt)?;
    let Some(sp) = binding.sp.clone() else { return fail(Code::Malformed, "missing sender identity in _bp.sp") };
    verify_sig(&b64decode_str(&sp, Some(32), "_bp.sp")?, &aad_bytes, &nonce, &ct, &sig)?;
    check_fresh(&binding, now, max_age_ms, DEFAULT_MAX_SKEW_MS)?;
    Ok(OpenedInvocation {
        payload,
        binding,
        sender_user_id: norm_id(sender_user_id, "sender_user_id")?,
        sender_device_id: norm_id(get(env, "sender_device_id"), "sender_device_id")?,
        sender_identity_pub_b64: sp,
    })
}

/// Bot side; ported so this crate passes every vector. Members do not call it.
pub fn open_to_bot(env: &Value, ctx: &Value, my_device_id: &str, prekey_secret: &[u8], now_ms: u64, max_age_ms: Option<u64>) -> BotResult<OpenedInvocation> {
    open_invocation(Purpose::ToBot, env, get(env, "sender_user_id"), ctx, my_device_id, prekey_secret, now_ms, max_age_ms.unwrap_or(DEFAULT_MAX_AGE_MS))
}

pub fn seal_to_self(plain: &Value, ctx: &Value, device: &Value, sender: &SenderIdentity, binding: Option<&Binding>) -> BotResult<Value> {
    let (_, prekey) = verify_device_bundle(device)?;
    let binding = match binding {
        Some(b) => b.clone(),
        None => sender_binding(sender)?,
    };
    let s = seal_invocation(Purpose::ToSelf, plain, ctx, device, &prekey, sender, &binding)?;
    let mut m = Map::new();
    m.insert("v".into(), json!(1));
    m.insert("alg".into(), json!(ALG_TO_SELF));
    m.extend(s);
    Ok(Value::Object(m))
}

/// On another device of the same user; the sibling's identity key must be the one this device pinned (review L4).
#[allow(clippy::too_many_arguments)]
pub fn open_from_self(env: &Value, user_id: &str, ctx: &Value, my_device_id: &str, prekey_secret: &[u8], expected_sender_identity_pub_b64: &str, now_ms: u64, max_age_ms: Option<u64>) -> BotResult<OpenedInvocation> {
    let uid = Value::String(user_id.into());
    let r = open_invocation(Purpose::ToSelf, env, Some(&uid), ctx, my_device_id, prekey_secret, now_ms, max_age_ms.unwrap_or(DEFAULT_MAX_AGE_MS))?;
    if r.sender_identity_pub_b64 != expected_sender_identity_pub_b64 {
        return fail(Code::BadSignature, "sibling device identity key differs from the pinned one");
    }
    Ok(r)
}

// ── SealedReply (spec section 7) ─────────────────────────────────────────

const REPLY_KINDS: [&str; 4] = ["message", "update", "modal", "autocomplete"];

fn reply_key(reply_key: &[u8], interaction_id: &str) -> BotResult<[u8; 32]> {
    if reply_key.len() != 32 {
        return fail(Code::Malformed, "reply_key must be 32 bytes");
    }
    Ok(hkdf32(reply_key, &[], &cat(&[&label("key", Some(Purpose::Reply)), &lps(&norm_id_str(interaction_id, "interaction_id")?)])))
}

fn reply_aad(interaction_id: &str, bot_device_id: &str, kind: &str) -> BotResult<Vec<u8>> {
    if !REPLY_KINDS.contains(&kind) {
        return fail(Code::Malformed, "unknown reply kind");
    }
    Ok(aad(Purpose::Reply, &[F::S(ALG_REPLY), F::S(&norm_id_str(interaction_id, "interaction_id")?), F::S(&norm_id_str(bot_device_id, "bot_device_id")?), F::S(kind)]))
}

pub fn new_reply_key_b64() -> String {
    b64encode(&random(32))
}

/// Bot side; ported for the vectors.
pub fn seal_reply(body: &Value, interaction_id: &str, kind: &str, reply_key_b64: &str, bot_device_id: &str, bot_identity_seed: &[u8]) -> BotResult<Value> {
    let mut k = reply_key(&b64decode_str(reply_key_b64, Some(32), "reply_key_b64")?, interaction_id)?;
    let nonce = fixed().and_then(|f| f.nonce).unwrap_or_else(|| random(12));
    let r = (|| {
        let aad_bytes = reply_aad(interaction_id, bot_device_id, kind)?;
        let ct = aes_gcm_seal(&k, &nonce, &aad_bytes, &encode_plain(&normalise_payload(body)?, &new_binding(None, None)))?;
        let sig = ed25519_sign(bot_identity_seed, &sig_message(&aad_bytes, &nonce, &ct))?;
        Ok(json!({
            "v": 1, "alg": ALG_REPLY, "interaction_id": norm_id_str(interaction_id, "interaction_id")?, "nonce_b64": b64encode(&nonce),
            "ct_b64": b64encode(&ct), "bot_device_id": norm_id_str(bot_device_id, "bot_device_id")?, "sig_b64": b64encode(&sig),
        }))
    })();
    k.zeroize();
    r
}

/// Invoker side. `bot_device_keys` (`{device_id: identity_pub_b64}`) must come from [`certified_device_keys`]
/// under the PINNED root. Returns (body, binding).
pub fn open_reply(env: &Value, interaction_id: &str, kind: &str, reply_key_b64: &str, bot_device_keys: &Value, now_ms: u64, max_age_ms: Option<u64>) -> BotResult<(Map<String, Value>, Binding)> {
    if !num_eq(get(env, "v"), 1.0) {
        return fail(Code::Unsupported, "unsupported envelope version");
    }
    if get(env, "alg").and_then(Value::as_str) != Some(ALG_REPLY) {
        return fail(Code::Unsupported, "unexpected alg");
    }
    if norm_id(get(env, "interaction_id"), "interaction_id")? != norm_id_str(interaction_id, "expected interaction_id")? {
        return fail(Code::ContextMismatch, "reply is for another interaction");
    }
    let device_id = norm_id(get(env, "bot_device_id"), "bot_device_id")?;
    let pub_v = bot_device_keys.as_object().and_then(|m| m.iter().find(|(id, _)| id.to_lowercase() == device_id).map(|(_, v)| v));
    if !truthy(pub_v) {
        return fail(Code::BadSignature, "reply from a device that is not a pinned device of this app");
    }
    let nonce = b64decode(get(env, "nonce_b64"), Some(12), "nonce_b64")?;
    let ct = b64decode(get(env, "ct_b64"), None, "ct_b64")?;
    let sig = b64decode(get(env, "sig_b64"), Some(64), "sig_b64")?;
    let aad_bytes = reply_aad(interaction_id, &device_id, kind)?;
    verify_sig(&b64decode(pub_v, Some(32), "bot identity key")?, &aad_bytes, &nonce, &ct, &sig)?;
    let mut k = reply_key(&b64decode_str(reply_key_b64, Some(32), "reply_key_b64")?, interaction_id)?;
    let pt = aes_gcm_open(&k, &nonce, &aad_bytes, &ct);
    k.zeroize();
    let (payload, binding) = decode_plain(&pt?)?;
    check_fresh(&binding, now_ms, max_age_ms.unwrap_or(DEFAULT_MAX_AGE_MS), DEFAULT_MAX_SKEW_MS)?;
    Ok((payload, binding))
}

// ── Drop box (spec section 8) ────────────────────────────────────────────

fn scope_ok(scope: &str) -> bool {
    scope == "server" || scope == "channel"
}

/// (inbox secret, inbox public key) for one channel key epoch.
pub fn derive_inbox(channel_key: &[u8], channel_id: &str, scope: &str, epoch: Option<&Value>) -> BotResult<([u8; 32], [u8; 32])> {
    if channel_key.len() != 32 {
        return fail(Code::Malformed, "channel key must be 32 bytes");
    }
    if !scope_ok(scope) {
        return fail(Code::Malformed, "scope must be \"server\" or \"channel\"");
    }
    let Some(epoch) = safe_uint(epoch) else { return fail(Code::Malformed, "epoch must be a non-negative integer") };
    let secret = hkdf32(channel_key, norm_id_str(channel_id, "channel_id")?.as_bytes(), format!("{INBOX_INFO_PREFIX}{scope}/{epoch}").as_bytes());
    let public = x25519_public(&secret)?;
    Ok((secret, public))
}

/// base64(SHA-256(K)): the epoch's existing key_hash.
pub fn key_hash(channel_key: &[u8]) -> String {
    b64encode(&sha256(channel_key))
}

pub fn make_inbox_key(channel_key: &[u8], channel_id: &str, scope: &str, epoch: Option<&Value>) -> BotResult<Value> {
    let (mut secret, public) = derive_inbox(channel_key, channel_id, scope, epoch)?;
    secret.zeroize();
    Ok(json!({
        "channel_id": norm_id_str(channel_id, "channel_id")?, "scope": scope, "epoch": safe_uint(epoch),
        "inbox_pub_b64": b64encode(&public), "key_hash": key_hash(channel_key),
    }))
}

pub fn verify_inbox_key(channel_key: &[u8], published: &Value) -> bool {
    (|| -> BotResult<bool> {
        let cid = get(published, "channel_id").and_then(Value::as_str).unwrap_or_default();
        let scope = get(published, "scope").and_then(Value::as_str).unwrap_or_default();
        let mine = make_inbox_key(channel_key, cid, scope, get(published, "epoch"))?;
        let a = b64decode(mine.get("inbox_pub_b64"), Some(32), "inbox_pub_b64")?;
        let b = b64decode(get(published, "inbox_pub_b64"), Some(32), "inbox_pub_b64")?;
        Ok(bool::from(a.ct_eq(&b)) && mine.get("key_hash") == get(published, "key_hash"))
    })()
    .unwrap_or(false)
}

// ── Declared (review M1) ─────────────────────────────────────────────────

const DECLARED_FIELDS: [&str; 7] = ["mentions_everyone", "mention_user_ids", "mention_role_ids", "styled", "suppress_notifications", "has_components", "reply_to_message_id"];

/// `String(x)` for the values that can reach it (anything not a UUID string is MALFORMED anyway).
fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        other => js_json::stringify(other),
    }
}

pub fn normalise_declared(d: Option<&Value>) -> BotResult<Map<String, Value>> {
    let mut out = Map::new();
    if !truthy(d) {
        return Ok(out);
    }
    let Some(o) = d.and_then(Value::as_object) else { return fail(Code::Malformed, "declared must be an object") };
    let ids = |k: &str| -> BotResult<Option<Value>> {
        let Some(a) = o.get(k) else { return Ok(None) };
        let Some(a) = a.as_array() else { return fail(Code::Malformed, format!("{k} must be an array")) };
        let mut s: Vec<String> = a.iter().map(|x| norm_id_str(&js_string(x), k)).collect::<BotResult<_>>()?;
        s.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        s.dedup();
        Ok((!s.is_empty()).then(|| json!(s)))
    };
    let boolean = |k: &str| -> BotResult<Option<Value>> {
        match o.get(k) {
            None => Ok(None),
            Some(Value::Bool(true)) => Ok(Some(Value::Bool(true))),
            Some(Value::Bool(false)) => Ok(None),
            Some(_) => fail(Code::Malformed, format!("{k} must be boolean")),
        }
    };
    for (k, v) in [
        ("mentions_everyone", boolean("mentions_everyone")?),
        ("mention_user_ids", ids("mention_user_ids")?),
        ("mention_role_ids", ids("mention_role_ids")?),
        ("styled", boolean("styled")?),
        ("suppress_notifications", boolean("suppress_notifications")?),
        ("has_components", boolean("has_components")?),
    ] {
        if let Some(v) = v {
            out.insert(k.into(), v);
        }
    }
    if let Some(r) = o.get("reply_to_message_id") {
        out.insert("reply_to_message_id".into(), json!(norm_id(Some(r), "reply_to_message_id")?));
    }
    for k in o.keys() {
        if !DECLARED_FIELDS.contains(&k.as_str()) {
            return fail(Code::Malformed, format!("unknown declared field {k}"));
        }
    }
    Ok(out)
}

pub fn declared_hash(d: Option<&Value>) -> BotResult<[u8; 32]> {
    Ok(sha256(canonical_json(&Value::Object(normalise_declared(d)?)).as_bytes()))
}

/// `/<@!?([0-9a-fA-F-]{36})>/g` (or `<@&…>` for roles): the captured ids, lower-cased, in order.
fn mentions(content: &str, role: bool) -> Vec<String> {
    let b = content.as_bytes();
    let id_ok = |c: u8| c.is_ascii_hexdigit() || c == b'-';
    let mut out = Vec::new();
    let mut i = 0;
    while i + 2 <= b.len() {
        if b[i] == b'<' && b[i + 1] == b'@' {
            let mut j = i + 2;
            if role {
                if b.get(j) != Some(&b'&') {
                    i += 1;
                    continue;
                }
                j += 1;
            } else if b.get(j) == Some(&b'!') {
                j += 1;
            }
            if j + 37 <= b.len() && b[j..j + 36].iter().all(|c| id_ok(*c)) && b[j + 36] == b'>' {
                out.push(content[j..j + 36].to_ascii_lowercase());
                i = j + 37;
                continue;
            }
        }
        i += 1;
    }
    out
}

/// `/@(everyone|here)\b/`
fn mentions_everyone(content: &str) -> bool {
    let b = content.as_bytes();
    let word = |c: Option<&u8>| c.is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_');
    (0..b.len()).any(|i| {
        b[i] == b'@'
            && ["everyone", "here"].iter().any(|w| {
                let end = i + 1 + w.len();
                b.get(i + 1..end) == Some(w.as_bytes()) && !word(b.get(end))
            })
    })
}

/// ECMAScript ToInt32.
fn to_int32(f: f64) -> i32 {
    if !f.is_finite() {
        return 0;
    }
    let m = f.trunc().rem_euclid(4294967296.0);
    (if m >= 2147483648.0 { m - 4294967296.0 } else { m }) as i32
}

/// Receivers act only on body ∩ Declared (review M1); only `content` mentions count (review N4).
pub fn reconcile_declared(body: &Map<String, Value>, declared: Option<&Value>) -> BotResult<Value> {
    let d = normalise_declared(declared)?;
    let content = body.get("content").and_then(Value::as_str).unwrap_or_default();
    let mut body_users: Vec<String> = Vec::new();
    for u in mentions(content, false) {
        if !body_users.contains(&u) {
            body_users.push(u);
        }
    }
    let mut body_roles: Vec<String> = Vec::new();
    for r in mentions(content, true) {
        if !body_roles.contains(&r) {
            body_roles.push(r);
        }
    }
    let body_everyone = mentions_everyone(content);
    let list = |k: &str| -> Vec<String> { d.get(k).and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default() };
    let (decl_users, decl_roles) = (list("mention_user_ids"), list("mention_role_ids"));
    let flag = |k: &str| d.get(k) == Some(&Value::Bool(true));
    let mut mismatches: Vec<&str> = Vec::new();
    if body_users.iter().any(|u| !decl_users.contains(u)) {
        mismatches.push("mention_user_ids");
    }
    if body_roles.iter().any(|r| !decl_roles.contains(r)) {
        mismatches.push("mention_role_ids");
    }
    if body_everyone && !flag("mentions_everyone") {
        mismatches.push("mentions_everyone");
    }
    let has_style = !matches!(body.get("cl_card_style"), None | Some(Value::Null));
    if has_style && !flag("styled") {
        mismatches.push("styled");
    }
    let body_reply = body.get("message_reference").and_then(|r| get(r, "message_id")).and_then(Value::as_str).map(str::to_lowercase);
    let decl_reply = d.get("reply_to_message_id").and_then(Value::as_str).map(str::to_string);
    if body_reply != decl_reply {
        mismatches.push("reply_to_message_id");
    }
    let flags = body.get("flags").and_then(|v| if v.is_number() { v.as_f64() } else { None }).map(to_int32).unwrap_or(0);
    let body_suppress = flags & (1 << 12) != 0;
    if body_suppress != flag("suppress_notifications") {
        mismatches.push("suppress_notifications");
    }
    let mut nu: Vec<String> = body_users.into_iter().filter(|u| decl_users.contains(u)).collect();
    nu.sort();
    let mut nr: Vec<String> = body_roles.into_iter().filter(|r| decl_roles.contains(r)).collect();
    nr.sort();
    let mut out = json!({
        "notify_user_ids": nu, "notify_role_ids": nr, "mentions_everyone": body_everyone && flag("mentions_everyone"),
        "render_card_style": has_style && flag("styled"), "suppress_notifications": body_suppress || flag("suppress_notifications"),
        "mismatches": mismatches,
    });
    if let Some(r) = body_reply.filter(|r| Some(r) == decl_reply.as_ref()) {
        out["reply_to_message_id"] = json!(r);
    }
    Ok(out)
}

// ── Franking for kind='app' (spec section 10) ────────────────────────────

/// A normalised post signer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PostSigner {
    pub kind: &'static str,
    pub id: String,
    pub device_id: Option<String>,
}

impl PostSigner {
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("kind".into(), json!(self.kind));
        m.insert("id".into(), json!(self.id));
        if let Some(d) = &self.device_id {
            m.insert("device_id".into(), json!(d));
        }
        Value::Object(m)
    }
}

pub fn norm_signer(s: Option<&Value>) -> BotResult<PostSigner> {
    let Some(s) = s.filter(|s| s.is_object()) else { return fail(Code::Malformed, "signer") };
    match get(s, "kind").and_then(Value::as_str) {
        Some("app") => {
            if !truthy(get(s, "device_id")) {
                return fail(Code::Malformed, "app signer needs device_id");
            }
            Ok(PostSigner { kind: "app", id: norm_id(get(s, "id"), "signer.id")?, device_id: Some(norm_id(get(s, "device_id"), "signer.device_id")?) })
        }
        Some("webhook") => {
            if get(s, "device_id").is_some() {
                return fail(Code::Malformed, "webhook signer has no device_id");
            }
            Ok(PostSigner { kind: "webhook", id: norm_id(get(s, "id"), "signer.id")?, device_id: None })
        }
        _ => fail(Code::Malformed, "signer.kind"),
    }
}

/// Canonical franking message for a post. `signer` is the raw (or normalised) signer object.
pub fn app_canon_message(body: &Value, signer: &Value, channel_id: &str, client_ts_ms: Option<&Value>) -> BotResult<Vec<u8>> {
    let Some(ts) = safe_uint(client_ts_ms) else { return fail(Code::Malformed, "clientTsMs") };
    let user = norm_id(get(signer, "id"), "signer.id")?;
    let device = if truthy(get(signer, "device_id")) { norm_id(get(signer, "device_id"), "signer.device_id")? } else { user.clone() };
    let mut o = b"CLFRANK1".to_vec();
    for part in [lps("app"), lps(&canonical_json(body)), lps(&user), lps(&device), lps("channel"), lps(&norm_id_str(channel_id, "channel_id")?), lps(&ts.to_string())] {
        o.extend(part);
    }
    Ok(o)
}

pub fn app_frank_commit(kf: &[u8], body: &Value, signer: &Value, channel_id: &str, client_ts_ms: Option<&Value>) -> BotResult<[u8; 32]> {
    if kf.len() != 32 {
        return fail(Code::Malformed, "kf must be 32 bytes");
    }
    Ok(hmac_sha256(kf, &app_canon_message(body, signer, channel_id, client_ts_ms)?))
}

// ── SealedPost (spec section 9) ──────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
fn post_aad(channel_id: &str, scope: &str, epoch: u64, signer: &PostSigner, declared: Option<&Value>, epk: &[u8]) -> BotResult<Vec<u8>> {
    let cid = norm_id_str(channel_id, "channel_id")?;
    let dh = declared_hash(declared)?;
    Ok(aad(
        Purpose::Post,
        &[F::S(ALG_POST), F::S(&cid), F::S(scope), F::S(&epoch.to_string()), F::S(signer.kind), F::S(&signer.id), F::S(signer.device_id.as_deref().unwrap_or("")), F::B(&dh), F::B(epk)],
    ))
}

/// Bot / webhook side; ported for the vectors. Returns `{sealed_post, franking_commitment_b64?}`.
#[allow(clippy::too_many_arguments)]
pub fn seal_post(body: &Value, channel_id: &str, inbox: &Value, declared: Option<&Value>, signer: &Value, signer_seed: &[u8], edit_of: Option<&str>, frank: bool) -> BotResult<Value> {
    let signer = norm_signer(Some(signer))?;
    let cid = norm_id_str(channel_id, "channel_id")?;
    if norm_id(get(inbox, "channel_id"), "inbox.channel_id")? != cid {
        return fail(Code::ContextMismatch, "inbox key is for another channel");
    }
    let scope = get(inbox, "scope").and_then(Value::as_str).filter(|s| scope_ok(s));
    let epoch = safe_uint(get(inbox, "epoch"));
    let (Some(scope), Some(epoch)) = (scope, epoch) else { return fail(Code::Malformed, "inbox scope/epoch") };
    let edit_of = match edit_of.filter(|e| !e.is_empty()) {
        Some(e) => Some(norm_id_str(e, "edit_of")?),
        None => None,
    };
    let payload = normalise_payload(body)?;
    let mut binding = new_binding(None, edit_of);
    let mut commitment = None;
    if frank {
        let mut kf = fixed().and_then(|f| f.kf).unwrap_or_else(|| random(32));
        binding.fk = Some((b64encode(&kf), binding.iat));
        commitment = Some(app_frank_commit(&kf, &Value::Object(payload.clone()), &signer.to_value(), &cid, Some(&json!(binding.iat))));
        kf.zeroize();
    }
    let commitment = commitment.transpose()?;
    let recipient = b64decode(get(inbox, "inbox_pub_b64"), Some(32), "inbox_pub_b64")?;
    let plaintext = encode_plain(&payload, &binding);
    let s = ecies_seal(Purpose::Post, &recipient, |epk| post_aad(&cid, scope, epoch, &signer, declared, epk), &plaintext, signer_seed)?;
    let sealed_post = json!({
        "v": 1, "alg": ALG_POST, "scope": scope, "epoch": epoch, "epk_b64": b64encode(&s.epk), "nonce_b64": b64encode(&s.nonce),
        "ct_b64": b64encode(&s.ct), "signer": signer.to_value(), "sig_b64": b64encode(&s.sig),
    });
    if json_len(&sealed_post) > LIMIT_POST_BYTES {
        return fail(Code::TooLarge, "SealedPost over 64 KiB");
    }
    Ok(match commitment {
        Some(c) => json!({ "sealed_post": sealed_post, "franking_commitment_b64": b64encode(&c) }),
        None => json!({ "sealed_post": sealed_post }),
    })
}

#[derive(Clone, Debug)]
pub struct OpenedPost {
    pub body: Map<String, Value>,
    pub binding: Binding,
    pub signer: PostSigner,
    /// "ok" | "mismatch" | "absent"
    pub franking: &'static str,
}

/// Inputs to [`open_post`]. Every field is required on purpose (see the library's openPost).
pub struct OpenPostArgs<'a> {
    pub envelope: &'a Value,
    pub channel_id: &'a str,
    pub expected_scope: &'a str,
    pub min_epoch: u64,
    pub channel_key: &'a [u8],
    pub signer_pub_b64: &'a str,
    pub declared: Option<&'a Value>,
    /// The row this post claims to edit; None for a new post.
    pub edit_of: Option<&'a str>,
    pub delivered_commitment_b64: Option<&'a str>,
}

/// Member side.
pub fn open_post(a: &OpenPostArgs) -> BotResult<OpenedPost> {
    let env = a.envelope;
    if !num_eq(get(env, "v"), 1.0) {
        return fail(Code::Unsupported, "unsupported envelope version");
    }
    if get(env, "alg").and_then(Value::as_str) != Some(ALG_POST) {
        return fail(Code::Unsupported, "unexpected alg");
    }
    let Some(scope) = get(env, "scope").and_then(Value::as_str).filter(|s| *s == a.expected_scope) else {
        return fail(Code::ContextMismatch, "scope differs from the channel");
    };
    let Some(epoch) = safe_uint(get(env, "epoch")) else { return fail(Code::Malformed, "epoch") };
    if epoch < a.min_epoch {
        return fail(Code::Stale, "post sealed to an epoch older than the channel allows");
    }
    let signer = norm_signer(get(env, "signer"))?;
    let epk = b64decode(get(env, "epk_b64"), Some(32), "epk_b64")?;
    let nonce = b64decode(get(env, "nonce_b64"), Some(12), "nonce_b64")?;
    let ct = b64decode(get(env, "ct_b64"), None, "ct_b64")?;
    let sig = b64decode(get(env, "sig_b64"), Some(64), "sig_b64")?;
    let aad_bytes = post_aad(a.channel_id, scope, epoch, &signer, a.declared, &epk)?;
    verify_sig(&b64decode_str(a.signer_pub_b64, Some(32), "signer key")?, &aad_bytes, &nonce, &ct, &sig)?;
    let (mut secret, public) = derive_inbox(a.channel_key, a.channel_id, scope, get(env, "epoch"))?;
    let pt = ecies_open(Purpose::Post, &secret, &public, &epk, &nonce, &ct, &aad_bytes);
    secret.zeroize();
    let pt = match pt {
        Err(e) if e.code == Code::AuthFailed => return fail(Code::InboxMismatch, "signed by the sender but not sealed to this channel key's box"),
        other => other?,
    };
    let (payload, binding) = decode_plain(&pt)?;
    let edit_of = match a.edit_of {
        None => None,
        Some(e) => Some(norm_id_str(e, "editOf")?),
    };
    if binding.edit_of != edit_of {
        return fail(Code::ContextMismatch, if edit_of.is_some() { "edit row does not name the message it edits" } else { "non-edit row carries edit_of" });
    }
    let delivered = a.delivered_commitment_b64.filter(|s| !s.is_empty());
    let franking = if let Some((kf_b64, ts)) = &binding.fk {
        let c = app_frank_commit(&b64decode_str(kf_b64, Some(32), "kf")?, &Value::Object(payload.clone()), &signer.to_value(), a.channel_id, Some(&json!(ts)))?;
        match delivered.and_then(|d| b64decode_str(d, Some(32), "commitment").ok()) {
            Some(d) if bool::from(c.ct_eq(d.as_slice())) => "ok",
            _ => "mismatch",
        }
    } else if delivered.is_some() {
        "mismatch"
    } else {
        "absent"
    };
    Ok(OpenedPost { body: payload, binding, signer, franking })
}

// ── Sealed webhook key (spec section 12) ─────────────────────────────────

/// (seed, signing_pub_b64, "#sk=…" fragment)
pub fn create_sealed_webhook_key() -> BotResult<(Vec<u8>, String, String)> {
    let s = random(32);
    let p = b64encode(&ed25519_public(&s)?);
    let frag = format!("#sk={}", b64url_encode(&s));
    Ok((s, p, frag))
}

/// ECMAScript `\s` (WhiteSpace + LineTerminator).
fn js_space(c: char) -> bool {
    matches!(c, '\u{9}'..='\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

pub struct ParsedWebhookUrl {
    pub webhook_id: String,
    pub token: String,
    pub execute_url: String,
    pub seed: Vec<u8>,
    pub signing_pub_b64: String,
}

/// `…/{id}/{token}[/sealed]#sk=…` (spec section 12; the library's WEBHOOK_URL_RE, matched by hand).
pub fn parse_sealed_webhook_url(url: &str) -> BotResult<ParsedWebhookUrl> {
    let bad = || fail(Code::Malformed, "not a Cipherline Sealed webhook URL (…/{id}/{token}#sk=…)");
    let u = url.trim_matches(js_space);
    let port = |rest: &str| -> Option<usize> {
        // (?::\d{1,5})? followed by '/'
        if let Some(r) = rest.strip_prefix(':') {
            let n = r.bytes().take_while(u8::is_ascii_digit).count();
            return ((1..=5).contains(&n)).then_some(1 + n);
        }
        Some(0)
    };
    let origin_len = if let Some(r) = u.strip_prefix("https://") {
        let host = r.find(|c: char| matches!(c, '/' | '?' | '#' | ':' | '@') || js_space(c)).unwrap_or(r.len());
        if host == 0 {
            return bad();
        }
        let Some(p) = port(&r[host..]) else { return bad() };
        8 + host + p
    } else if let Some(r) = u.strip_prefix("http://") {
        let host = if r.starts_with("localhost") || r.starts_with("127.0.0.1") { 9 } else { return bad() };
        let Some(p) = port(&r[host..]) else { return bad() };
        7 + host + p
    } else {
        return bad();
    };
    let (origin, rest) = u.split_at(origin_len);
    let (path, rest) = if let Some(r) = rest.strip_prefix("/api/webhooks/") {
        ("/api/webhooks", r)
    } else if let Some(r) = rest.strip_prefix("/v1/hooks/") {
        ("/v1/hooks", r)
    } else {
        return bad();
    };
    if rest.len() < 37 || !rest.is_char_boundary(36) || !rest[..36].bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') || rest.as_bytes()[36] != b'/' {
        return bad();
    }
    let id = &rest[..36];
    let rest = &rest[37..];
    let n = rest.bytes().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-')).count();
    if !(1..=128).contains(&n) {
        return bad();
    }
    let token = &rest[..n];
    let rest = &rest[n..];
    let rest = rest.strip_prefix("/sealed").unwrap_or(rest);
    let Some(sk) = rest.strip_prefix("#sk=") else { return bad() };
    if sk.len() != 43 || !sk.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-')) || !is_uuid(id) {
        return bad();
    }
    let seed = b64url_decode(sk, 32, "sk")?;
    let id = id.to_ascii_lowercase();
    Ok(ParsedWebhookUrl {
        execute_url: format!("{origin}{path}/{id}/{token}/sealed"),
        signing_pub_b64: b64encode(&ed25519_public(&seed)?),
        webhook_id: id,
        token: token.to_string(),
        seed,
    })
}

// ── #k= stripping (spec section 13, invariant I9) ────────────────────────

fn frag_char(c: char) -> bool {
    !js_space(c) && !matches!(c, '#' | '"' | '\'' | '<' | '>' | '(' | ')' | '[' | ']' | '{' | '}' | '`')
}

fn is_secret_fragment(frag: &str) -> bool {
    frag[1..].split(['&', ';']).any(|p| p.find('=').is_some_and(|eq| matches!(p[..eq].to_lowercase().as_str(), "k" | "sk")))
}

/// `decodeURIComponent`, or None where it throws a URIError.
fn decode_uri_component(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let hexbyte = |i: usize| -> Option<u8> {
        if b.get(i) != Some(&b'%') {
            return None;
        }
        let h = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
        if !h.bytes().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        u8::from_str_radix(h, 16).ok()
    };
    let mut out = String::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] != b'%' {
            let c = s[i..].chars().next()?;
            out.push(c);
            i += c.len_utf8();
            continue;
        }
        let first = hexbyte(i)?;
        i += 3;
        if first < 0x80 {
            out.push(first as char);
            continue;
        }
        let n = first.leading_ones() as usize;
        if !(2..=4).contains(&n) {
            return None;
        }
        let mut bytes = vec![first];
        for _ in 1..n {
            let x = hexbyte(i)?;
            if x & 0xC0 != 0x80 {
                return None;
            }
            bytes.push(x);
            i += 3;
        }
        out.push_str(std::str::from_utf8(&bytes).ok()?);
    }
    Some(out)
}

fn replace_ci(s: &str, pat: &str, with: &str) -> String {
    let lower = s.to_ascii_lowercase();
    let mut out = String::new();
    let mut i = 0;
    while let Some(p) = lower[i..].find(pat) {
        out.push_str(&s[i..i + p]);
        out.push_str(with);
        i += p + pat.len();
    }
    out.push_str(&s[i..]);
    out
}

fn safe_decode(s: &str) -> String {
    decode_uri_component(s).unwrap_or_else(|| {
        let s = replace_ci(s, "%3d", "=");
        let s = replace_ci(&s, "%26", "&");
        let s = replace_ci(&s, "%3b", ";");
        replace_ci(&s, "%23", "#")
    })
}

/// (stripped string, number of secret fragments removed)
pub fn strip_key_fragments_from_string(s: &str) -> (String, usize) {
    let mut removed = 0;
    // FRAGMENT_RE = /#[^\s#"'<>()[\]{}`]*/g
    let mut value = String::new();
    let mut it = s.char_indices().peekable();
    while let Some((i, c)) = it.next() {
        if c != '#' {
            value.push(c);
            continue;
        }
        let mut end = i + 1;
        while let Some(&(j, d)) = it.peek() {
            if !frag_char(d) {
                break;
            }
            end = j + d.len_utf8();
            it.next();
        }
        let frag = &s[i..end];
        if is_secret_fragment(frag) {
            removed += 1;
        } else {
            value.push_str(frag);
        }
    }
    // ENCODED_FRAGMENT_RE = /%23[^\s#"'<>()[\]{}`]*/gi
    let v = value;
    let mut value = String::new();
    let mut i = 0;
    while i < v.len() {
        if v[i..].starts_with("%23") {
            let tail = &v[i + 3..];
            let n = tail.char_indices().find(|(_, c)| !frag_char(*c)).map(|(j, _)| j).unwrap_or(tail.len());
            let enc = &v[i..i + 3 + n];
            let decoded = safe_decode(enc);
            let secret = decoded.starts_with('#') && {
                let first = decoded[1..].split(|c: char| js_space(c) || c == '#').next().unwrap_or("");
                is_secret_fragment(&format!("#{first}"))
            };
            if secret {
                removed += 1;
            } else {
                value.push_str(enc);
            }
            i += 3 + n;
        } else {
            let c = v[i..].chars().next().unwrap_or('\0');
            value.push(c);
            i += c.len_utf8();
        }
    }
    (value, removed)
}

/// Deep copy with secret fragments removed from every string value and object key; returns the count too.
pub fn strip_key_fragments(v: &Value) -> (Value, usize) {
    fn walk(x: &Value, removed: &mut usize) -> Value {
        match x {
            Value::String(s) => {
                let (v, r) = strip_key_fragments_from_string(s);
                *removed += r;
                Value::String(v)
            }
            Value::Array(a) => Value::Array(a.iter().map(|y| walk(y, removed)).collect()),
            Value::Object(o) => {
                let mut out = Map::new();
                for (k, val) in o {
                    let (rk, r) = strip_key_fragments_from_string(k);
                    *removed += r;
                    let w = walk(val, removed);
                    out.insert(rk, w);
                }
                Value::Object(out)
            }
            other => other.clone(),
        }
    }
    let mut removed = 0;
    let out = walk(v, &mut removed);
    (out, removed)
}

// ── Outgoing request signatures (spec section 15) ────────────────────────

/// API→bot check, ported so this crate passes every vector.
pub fn verify_request(verify_key_hex: &str, signature_hex: &str, timestamp: &str, body: &[u8], now_sec: u64, window_s: u64) -> bool {
    if timestamp.is_empty() || timestamp.len() > 12 || !timestamp.bytes().all(|c| c.is_ascii_digit()) {
        return false;
    }
    let ts: u64 = timestamp.parse().unwrap_or(u64::MAX);
    if now_sec.abs_diff(ts) > window_s {
        return false;
    }
    let (Ok(k), Ok(s)) = (hex_decode_strict(&verify_key_hex.to_lowercase(), 32), hex_decode_strict(&signature_hex.to_lowercase(), 64)) else { return false };
    ed25519_verify(&k, &cat(&[timestamp.as_bytes(), body]), &s)
}

// ── Replay ledger (review M6, L1) ────────────────────────────────────────

/// In-memory ledger with expiry; one per process.
#[derive(Default)]
pub struct MemoryReplayLedger {
    seen: std::collections::HashMap<String, u64>,
}

impl MemoryReplayLedger {
    /// Record `key`; false if it was already recorded and has not expired (a replay).
    pub fn check_and_record(&mut self, key: &str, expires_at_ms: u64, now_ms: u64) -> bool {
        if self.seen.len() > 10_000 {
            self.seen.retain(|_, exp| *exp > now_ms);
        }
        if let Some(exp) = self.seen.get(key) {
            if *exp > now_ms {
                return false;
            }
        }
        self.seen.insert(key.to_string(), expires_at_ms);
        true
    }
}
