//! `miniapps:seal` / `miniapps:open` as the renderer calls them: Electron's `sealRecord` / `openRecord`
//! (`electron/miniapps/crypto.ts`) on top of [`super::crypto`], with the same input checks, the same limits and the same
//! error codes. The channel key and the device identity key are looked up by the caller (the bridge, from the vault) and
//! never leave the host: the renderer gets sealed bytes or the opened `{type, body}`.
use super::crypto::{self, Aad, CryptoError, Kind, Sealed, MAX_RECORD_PLAINTEXT};
use super::errors::{err, HostResult, BAD_INPUT, BAD_RECORD, NO_KEY, TOO_LARGE};
use super::release::import_pubkey;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::SigningKey;
use serde_json::{json, Value};
use std::sync::LazyLock;
use zeroize::Zeroizing;

static ID_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^[A-Za-z0-9_.:-]{1,128}$").unwrap());

/// Owned record context (contract 7.3), checked like Electron's `checkCtx`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ctx {
    pub channel_id: String,
    pub epoch: i64,
    pub install_id: String,
    pub session_id: String,
    pub kind: Kind,
    pub author_user_id: String,
    pub author_device_id: String,
    pub client_event_id: String,
}

impl Ctx {
    pub fn aad(&self) -> Aad<'_> {
        Aad {
            channel_id: &self.channel_id,
            epoch: self.epoch,
            install_id: &self.install_id,
            session_id: &self.session_id,
            kind: self.kind,
            author_user_id: &self.author_user_id,
            author_device_id: &self.author_device_id,
            client_event_id: &self.client_event_id,
        }
    }
}

pub fn ctx_from(v: &Value) -> HostResult<Ctx> {
    let o = v.as_object().ok_or_else(|| err(BAD_INPUT, "expected an object"))?;
    let id = |k: &'static str| -> HostResult<String> {
        o.get(k).and_then(Value::as_str).filter(|s| ID_RE.is_match(s)).map(str::to_owned).ok_or_else(|| err(BAD_INPUT, k))
    };
    // Number.isInteger(epoch) && 0 <= epoch <= 1_000_000 (a float like 3.0 is an integer in JavaScript too).
    let epoch = o
        .get("epoch")
        .and_then(|e| e.as_i64().or_else(|| e.as_f64().filter(|f| f.fract() == 0.0 && f.abs() < 1e15).map(|f| f as i64)))
        .filter(|e| (0..=1_000_000).contains(e))
        .ok_or_else(|| err(BAD_INPUT, "epoch"))?;
    let kind = match o.get("kind").and_then(Value::as_str) {
        Some("event") => Kind::Event,
        Some("snapshot") => Kind::Snapshot,
        Some("file_meta") => Kind::FileMeta,
        Some("notice") => Kind::Notice,
        _ => return Err(err(BAD_INPUT, "kind")),
    };
    Ok(Ctx {
        channel_id: id("channel_id")?,
        epoch,
        install_id: id("install_id")?,
        session_id: id("session_id")?,
        kind,
        author_user_id: id("author_user_id")?,
        author_device_id: id("author_device_id")?,
        client_event_id: id("client_event_id")?,
    })
}

/// Seal `{type, body}` (and the host's own `h`) for `ctx` with the channel key the caller found and this device's identity key.
pub fn seal_record(ctx: &Ctx, record_type: &str, body: &Value, h: Option<&Value>, channel_key: Option<Zeroizing<[u8; 32]>>, signer: Option<SigningKey>) -> HostResult<Value> {
    if record_type.is_empty() || record_type.chars().count() > 64 {
        return Err(err(BAD_INPUT, "type"));
    }
    let h = crypto::host_facts(h).map_err(|_| err(BAD_INPUT, "h"))?;
    let ch = channel_key.ok_or_else(|| err(NO_KEY, format!("no key for channel {} epoch {}", ctx.channel_id, ctx.epoch)))?;
    let k = crypto::derive_k_app(&*ch, &ctx.channel_id, &ctx.install_id);
    let signer = signer.ok_or_else(|| err(NO_KEY, "no device identity to sign with"))?;
    let s = crypto::seal(&k, &ctx.aad(), record_type, body, h.as_ref(), &signer, None).map_err(|e| match e {
        CryptoError::TooLarge => err(TOO_LARGE, "record"),
        _ => err(BAD_RECORD, "seal failed"),
    })?;
    Ok(json!({ "nonce_b64": B64.encode(s.nonce), "ciphertext_b64": B64.encode(&s.ct), "signature_b64": B64.encode(s.sig) }))
}

/// Decode base64 the way Electron accepts it: anything `Buffer.from(_, 'base64')` reads, then refused unless it
/// re-encodes to the same text (canonical only, so one record has one spelling).
fn canonical_b64(s: &str) -> Option<Vec<u8>> {
    let b = B64.decode(s).ok()?;
    (B64.encode(&b) == s).then_some(b)
}

/// Open a sealed record. `ctx` is the SERVER row; the signature (checked FIRST, against the declared author device's
/// identity key) proves the author signed exactly those fields (M5). `channel_key` is looked up only after it passes.
pub fn open_record(ctx: &Ctx, sealed: &Value, author_identity_pub_b64: &str, channel_key: impl FnOnce() -> Option<Zeroizing<[u8; 32]>>) -> HostResult<Value> {
    let o = sealed.as_object().ok_or_else(|| err(BAD_INPUT, "expected an object"))?;
    let field = |k: &str, max: usize, what: &'static str| o.get(k).and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= max).ok_or_else(|| err(BAD_INPUT, what));
    let (n, c, s) = (field("nonce_b64", 64, "nonce")?, field("ciphertext_b64", 2_000_000, "ciphertext")?, field("signature_b64", 128, "signature")?);
    if author_identity_pub_b64.is_empty() || author_identity_pub_b64.len() > 64 {
        return Err(err(BAD_INPUT, "author key"));
    }
    let nonce = B64.decode(n).ok().filter(|b| b.len() == 12).ok_or_else(|| err(BAD_RECORD, "nonce must be 12 bytes"))?;
    let ct = B64.decode(c).map_err(|_| err(BAD_RECORD, "ciphertext size"))?;
    if ct.len() < 16 || ct.len() > MAX_RECORD_PLAINTEXT + 16 {
        return Err(err(BAD_RECORD, "ciphertext size"));
    }
    let sig = B64.decode(s).ok().filter(|b| b.len() == 64).ok_or_else(|| err(BAD_RECORD, "signature size"))?;
    if canonical_b64(n).is_none() || canonical_b64(c).is_none() {
        return Err(err(BAD_RECORD, "non-canonical base64"));
    }
    let author = import_pubkey(author_identity_pub_b64).ok_or_else(|| err(BAD_RECORD, "signature does not match the declared author and fields"))?;
    let sealed = Sealed { nonce: nonce.try_into().expect("12"), ct, sig: sig.try_into().expect("64") };
    // Signature first, without any key: a forged row costs no key lookup.
    crypto::verify_only(&ctx.aad(), &sealed, &author).map_err(|_| err(BAD_RECORD, "signature does not match the declared author and fields"))?;
    let ch = channel_key().ok_or_else(|| err(NO_KEY, format!("no key for channel {} epoch {}", ctx.channel_id, ctx.epoch)))?;
    let k = crypto::derive_k_app(&*ch, &ctx.channel_id, &ctx.install_id);
    match crypto::open(&k, &ctx.aad(), &sealed, &author) {
        Ok((t, b, None)) => Ok(json!({ "type": t, "body": b })),
        Ok((t, b, Some(h))) => Ok(json!({ "type": t, "body": b, "h": h })),
        Err(CryptoError::BadPlaintext) => Err(err(BAD_RECORD, "no type")),
        Err(_) => Err(err(BAD_RECORD, "authentication failed")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx() -> Value {
        json!({"channel_id":"c1","epoch":3,"install_id":"inst1","session_id":"s1","kind":"event","author_user_id":"u1","author_device_id":"d1","client_event_id":"x1"})
    }
    fn key() -> Option<Zeroizing<[u8; 32]>> {
        Some(Zeroizing::new([7u8; 32]))
    }
    fn sk() -> SigningKey {
        SigningKey::from_bytes(&[1; 32])
    }
    fn pub_b64() -> String {
        B64.encode(sk().verifying_key().to_bytes())
    }

    #[test]
    fn round_trip_through_the_bridge_shapes() {
        let c = ctx_from(&ctx()).unwrap();
        let s = seal_record(&c, "move", &json!({"x": 1}), None, key(), Some(sk())).unwrap();
        let o = open_record(&c, &s, &pub_b64(), key).unwrap();
        assert_eq!(o, json!({"type": "move", "body": {"x": 1}}));
        let h = json!({"a": "b".repeat(26)});
        let s = seal_record(&c, "move", &json!({"x": 1}), Some(&h), key(), Some(sk())).unwrap();
        assert_eq!(open_record(&c, &s, &pub_b64(), key).unwrap(), json!({"type": "move", "body": {"x": 1}, "h": h}));
        assert_eq!(seal_record(&c, "move", &json!({}), Some(&json!({"a": "me"})), key(), Some(sk())).unwrap_err().code, BAD_INPUT);
    }

    #[test]
    fn checks_and_codes_match_electron() {
        for (k, v) in [("channel_id", json!("bad id!")), ("epoch", json!(-1)), ("epoch", json!(1.5)), ("epoch", json!(1_000_001)), ("kind", json!("message")), ("session_id", json!(""))] {
            let mut x = ctx();
            x[k] = v;
            assert_eq!(ctx_from(&x).unwrap_err().code, BAD_INPUT, "{k}");
        }
        assert!(ctx_from(&json!({"epoch": 3.0, "channel_id":"c1","install_id":"i","session_id":"s","kind":"snapshot","author_user_id":"u","author_device_id":"d","client_event_id":"x"})).is_ok());
        let c = ctx_from(&ctx()).unwrap();
        assert_eq!(seal_record(&c, "", &json!({}), None, key(), Some(sk())).unwrap_err().code, BAD_INPUT);
        assert_eq!(seal_record(&c, "t", &json!({}), None, None, Some(sk())).unwrap_err().code, NO_KEY);
        assert_eq!(seal_record(&c, "t", &json!({}), None, key(), None).unwrap_err().code, NO_KEY);
        assert_eq!(seal_record(&c, "t", &json!({"s": "x".repeat(MAX_RECORD_PLAINTEXT)}), None, key(), Some(sk())).unwrap_err().code, TOO_LARGE);

        let s = seal_record(&c, "t", &json!({}), None, key(), Some(sk())).unwrap();
        // wrong author: refused before any key lookup
        let other = B64.encode(SigningKey::from_bytes(&[2; 32]).verifying_key().to_bytes());
        assert_eq!(open_record(&c, &s, &other, || panic!("no key lookup for a forged row")).unwrap_err().code, BAD_RECORD);
        // a changed server field
        let mut x = ctx();
        x["session_id"] = "s2".into();
        assert_eq!(open_record(&ctx_from(&x).unwrap(), &s, &pub_b64(), key).unwrap_err().code, BAD_RECORD);
        // non-canonical base64 (same bytes, other spelling)
        let mut nc = s.clone();
        let n = nc["nonce_b64"].as_str().unwrap().to_string();
        nc["nonce_b64"] = format!("{n}\n").into();
        assert!(open_record(&c, &nc, &pub_b64(), key).is_err());
        // no key for a valid record
        assert_eq!(open_record(&c, &s, &pub_b64(), || None).unwrap_err().code, NO_KEY);
        // short nonce
        let mut sn = s.clone();
        sn["nonce_b64"] = B64.encode([0u8; 8]).into();
        assert_eq!(open_record(&c, &sn, &pub_b64(), key).unwrap_err().code, BAD_RECORD);
    }
}
