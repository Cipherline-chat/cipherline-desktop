//! Contract 7.3: sealing and opening of app records (events, snapshots, file metadata). Keys never leave this module's
//! callers: the renderer and the frame only ever see plaintext `{type, body}` and the verdict.
//!
//! ```text
//! K_app = HKDF-SHA256(ikm = channel epoch key, salt = UTF-8(channel_id), info = "cipherline/miniapp/v1|" + install_id)
//! AAD   = canonical JSON {d:"miniapp-event/v1", c, e, i, s, k, u, dv, x}
//! ct    = AES-256-GCM(K_app, 12-byte random nonce, canonical JSON {type, body}, AAD)
//! sig   = Ed25519(device identity key, SHA-256(AAD || nonce || ct))
//! ```
//! `canonical JSON` is P1's rule (packages/shared/miniapps/canonical.ts): keys sorted by UTF-16 code unit, no
//! whitespace, JSON.stringify string forms. `vectors_test` below runs every case of crypto-v1.json.
use aes_gcm::{aead::{Aead, KeyInit, Payload}, Aes256Gcm, Nonce};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use hkdf::Hkdf;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub const DOMAIN: &str = "miniapp-event/v1";
const HKDF_INFO_PREFIX: &str = "cipherline/miniapp/v1|";
/// Contract 7.5: a state event is at most 16 KB of plaintext. The RENDERER enforces that (bridge limits); the host
/// itself takes any record kind up to [`MAX_RECORD_PLAINTEXT`], exactly as Electron's `crypto.ts` does, so a record
/// either opens on both desktops or on neither.
pub const MAX_PLAINTEXT: usize = 16 * 1024;
/// Electron's `MAX_PLAINTEXT_BYTES` (snapshots, 7.4, are the largest record).
pub const MAX_RECORD_PLAINTEXT: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Event,
    Snapshot,
    FileMeta,
    /// §17.1: one app notification; `session_id` is the install id.
    Notice,
}
impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Event => "event",
            Kind::Snapshot => "snapshot",
            Kind::FileMeta => "file_meta",
            Kind::Notice => "notice",
        }
    }
}

/// Everything the server declares about a record. All of it is bound into the AAD, so a record replayed under another
/// channel, epoch, install, session, kind, author, device or client event id fails to open (M3, M5).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Aad<'a> {
    pub channel_id: &'a str,
    pub epoch: i64,
    pub install_id: &'a str,
    pub session_id: &'a str,
    pub kind: Kind,
    pub author_user_id: &'a str,
    pub author_device_id: &'a str,
    pub client_event_id: &'a str,
}

#[derive(Debug, PartialEq, Eq)]
pub enum CryptoError {
    TooLarge,
    BadNonce,
    BadSignature,
    BadCiphertext,
    BadPlaintext,
}
impl std::fmt::Display for CryptoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            CryptoError::TooLarge => "record too large",
            CryptoError::BadNonce => "bad nonce",
            CryptoError::BadSignature => "signature does not verify",
            CryptoError::BadCiphertext => "ciphertext does not open",
            CryptoError::BadPlaintext => "plaintext is not {type, body}",
        })
    }
}
impl std::error::Error for CryptoError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sealed {
    pub nonce: [u8; 12],
    pub ct: Vec<u8>,
    pub sig: [u8; 64],
}

/// Canonical JSON: sorted keys at every level, no whitespace.
pub fn canonical_json(v: &Value) -> String {
    fn sort(v: &Value) -> Value {
        match v {
            Value::Object(m) => {
                // UTF-16 code unit order, as JavaScript's default sort (packages/shared/miniapps/canonical.ts).
                let mut keys: Vec<&String> = m.keys().collect();
                keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
                let mut out = Map::new();
                for k in keys {
                    out.insert(k.clone(), sort(&m[k]));
                }
                Value::Object(out)
            }
            Value::Array(a) => Value::Array(a.iter().map(sort).collect()),
            o => o.clone(),
        }
    }
    // serde_json keeps insertion order only with preserve_order (on in this crate); either way keys were inserted sorted.
    serde_json::to_string(&sort(v)).expect("json value serializes")
}

pub fn derive_k_app(channel_epoch_key: &[u8], channel_id: &str, install_id: &str) -> Zeroizing<[u8; 32]> {
    let hk = Hkdf::<Sha256>::new(Some(channel_id.as_bytes()), channel_epoch_key);
    let mut k = Zeroizing::new([0u8; 32]);
    hk.expand(format!("{HKDF_INFO_PREFIX}{install_id}").as_bytes(), &mut *k).expect("32 bytes is a valid HKDF-SHA256 length");
    k
}

pub fn aad_bytes(a: &Aad) -> Vec<u8> {
    let mut m = Map::new();
    m.insert("d".into(), DOMAIN.into());
    m.insert("c".into(), a.channel_id.into());
    m.insert("e".into(), a.epoch.into());
    m.insert("i".into(), a.install_id.into());
    m.insert("s".into(), a.session_id.into());
    m.insert("k".into(), a.kind.as_str().into());
    m.insert("u".into(), a.author_user_id.into());
    m.insert("dv".into(), a.author_device_id.into());
    m.insert("x".into(), a.client_event_id.into());
    canonical_json(&Value::Object(m)).into_bytes()
}

fn sig_digest(aad: &[u8], nonce: &[u8; 12], ct: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(aad);
    h.update(nonce);
    h.update(ct);
    h.finalize().into()
}

fn limit(_kind: Kind) -> usize {
    MAX_RECORD_PLAINTEXT
}

/// What the HOST says in its own name inside the record (never the app): `a` = the author's own AppUserId, `n` = the last event number a
/// snapshot covers. Electron's `hostFacts`. `Ok(None)` = there are none (records before 2026-12-14); `Err` = not something a host writes;
/// keys a later host may add are left out.
pub fn host_facts(v: Option<&Value>) -> Result<Option<Value>, CryptoError> {
    let Some(v) = v else { return Ok(None) };
    let o = v.as_object().ok_or(CryptoError::BadPlaintext)?;
    let mut out = Map::new();
    if let Some(a) = o.get("a") {
        let s = a.as_str().filter(|s| s.len() == 26 && s.bytes().all(|b| matches!(b, b'a'..=b'z' | b'2'..=b'7'))).ok_or(CryptoError::BadPlaintext)?;
        out.insert("a".into(), s.into());
    }
    if let Some(n) = o.get("n") {
        // A number out of JavaScript may arrive as 412.0.
        let n = n.as_i64().or_else(|| n.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64)).filter(|n| (1..=9_007_199_254_740_991).contains(n)).ok_or(CryptoError::BadPlaintext)?;
        out.insert("n".into(), n.into());
    }
    Ok(Some(Value::Object(out)))
}

/// Seals `{type, body}` or `{type, body, h}` (`h` as [`host_facts`] returned it). `nonce` is `None` in production (fresh random); the vectors pass a fixed one.
pub fn seal(k_app: &[u8; 32], aad: &Aad, record_type: &str, body: &Value, h: Option<&Value>, signer: &SigningKey, nonce: Option<[u8; 12]>) -> Result<Sealed, CryptoError> {
    let mut pt = Map::new();
    pt.insert("type".into(), record_type.into());
    pt.insert("body".into(), body.clone());
    if let Some(h) = h {
        pt.insert("h".into(), h.clone());
    }
    let pt = canonical_json(&Value::Object(pt)).into_bytes();
    if pt.len() > limit(aad.kind) {
        return Err(CryptoError::TooLarge);
    }
    let nonce = nonce.unwrap_or_else(|| {
        let mut n = [0u8; 12];
        getrandom_fill(&mut n);
        n
    });
    let aad_b = aad_bytes(aad);
    let ct = Aes256Gcm::new(k_app.into()).encrypt(Nonce::from_slice(&nonce), Payload { msg: &pt, aad: &aad_b }).map_err(|_| CryptoError::BadCiphertext)?;
    let sig = signer.sign(&sig_digest(&aad_b, &nonce, &ct)).to_bytes();
    Ok(Sealed { nonce, ct, sig })
}

/// The signature check alone (the first half of [`open`]): needs no channel key, so a forged row costs no key lookup.
pub fn verify_only(aad: &Aad, sealed: &Sealed, author_device_pub: &VerifyingKey) -> Result<(), CryptoError> {
    let sig = Signature::from_bytes(&sealed.sig);
    author_device_pub.verify(&sig_digest(&aad_bytes(aad), &sealed.nonce, &sealed.ct), &sig).map_err(|_| CryptoError::BadSignature)
}

/// Verifies the signature FIRST (against the author device's identity key, which the caller looked up from the
/// server-declared author device), then opens. A signer that is not the declared author therefore fails here (M5).
pub fn open(k_app: &[u8; 32], aad: &Aad, sealed: &Sealed, author_device_pub: &VerifyingKey) -> Result<(String, Value, Option<Value>), CryptoError> {
    if sealed.ct.len() > limit(aad.kind) + 16 {
        return Err(CryptoError::TooLarge);
    }
    let aad_b = aad_bytes(aad);
    let sig = Signature::from_bytes(&sealed.sig);
    author_device_pub.verify(&sig_digest(&aad_b, &sealed.nonce, &sealed.ct), &sig).map_err(|_| CryptoError::BadSignature)?;
    let pt = Aes256Gcm::new(k_app.into())
        .decrypt(Nonce::from_slice(&sealed.nonce), Payload { msg: &sealed.ct, aad: &aad_b })
        .map_err(|_| CryptoError::BadCiphertext)?;
    let v: Value = serde_json::from_slice(&pt).map_err(|_| CryptoError::BadPlaintext)?;
    let (Some(t), Some(b)) = (v.get("type").and_then(Value::as_str), v.get("body")) else { return Err(CryptoError::BadPlaintext) };
    Ok((t.to_owned(), b.clone(), host_facts(v.get("h"))?))
}

fn getrandom_fill(buf: &mut [u8]) {
    use rand_core::RngCore;
    rand_core::OsRng.fill_bytes(buf);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sk(n: u8) -> SigningKey {
        SigningKey::from_bytes(&[n; 32])
    }
    fn aad<'a>() -> Aad<'a> {
        Aad { channel_id: "c1", epoch: 3, install_id: "inst1", session_id: "s1", kind: Kind::Event, author_user_id: "u1", author_device_id: "d1", client_event_id: "x1" }
    }
    fn k() -> Zeroizing<[u8; 32]> {
        derive_k_app(&[7u8; 32], "c1", "inst1")
    }

    #[test]
    fn round_trip_and_canonical_form() {
        let body = json!({"z": 1, "a": {"y": [1, 2], "b": true}});
        let s = seal(&k(), &aad(), "move", &body, None, &sk(1), Some([9; 12])).unwrap();
        let (t, b, h) = open(&k(), &aad(), &s, &sk(1).verifying_key()).unwrap();
        assert_eq!((t.as_str(), b, h), ("move", body, None));
        assert_eq!(
            String::from_utf8(aad_bytes(&aad())).unwrap(),
            r#"{"c":"c1","d":"miniapp-event/v1","dv":"d1","e":3,"i":"inst1","k":"event","s":"s1","u":"u1","x":"x1"}"#
        );
    }

    #[test]
    fn host_facts_are_sealed_signed_and_checked() {
        let a = "b".repeat(26);
        let s = seal(&k(), &aad(), "t", &json!({}), Some(&json!({"a": a, "n": 7})), &sk(1), None).unwrap();
        assert_eq!(open(&k(), &aad(), &s, &sk(1).verifying_key()).unwrap().2, Some(json!({"a": a, "n": 7})));
        assert_eq!(host_facts(None), Ok(None));
        assert_eq!(host_facts(Some(&json!({"a": a, "n": 7.0, "later": 1}))), Ok(Some(json!({"a": a, "n": 7}))));
        for bad in [json!(null), json!([]), json!("x"), json!({"a": "short"}), json!({"a": "B".repeat(26)}), json!({"a": null}), json!({"n": 0}), json!({"n": 1.5}), json!({"n": "7"}), json!({"n": 1e300})] {
            assert_eq!(host_facts(Some(&bad)), Err(CryptoError::BadPlaintext), "{bad}");
            let s = seal(&k(), &aad(), "t", &json!({}), Some(&bad), &sk(1), None).unwrap();
            assert_eq!(open(&k(), &aad(), &s, &sk(1).verifying_key()), Err(CryptoError::BadPlaintext), "{bad}");
        }
    }

    #[test]
    fn key_depends_on_install_and_channel() {
        let a = derive_k_app(&[7u8; 32], "c1", "inst1");
        assert_ne!(*a, *derive_k_app(&[7u8; 32], "c1", "inst2"));
        assert_ne!(*a, *derive_k_app(&[7u8; 32], "c2", "inst1"));
        assert_ne!(*a, [7u8; 32]);
    }

    #[test]
    fn m3_event_never_opens_as_message_and_message_never_as_event() {
        let s = seal(&k(), &aad(), "move", &json!({}), None, &sk(1), None).unwrap();
        // Message path: raw channel key, AAD of a message (anything not our AAD).
        let raw = Aes256Gcm::new((&[7u8; 32]).into());
        assert!(raw.decrypt(Nonce::from_slice(&s.nonce), Payload { msg: &s.ct, aad: b"" }).is_err());
        assert!(raw.decrypt(Nonce::from_slice(&s.nonce), Payload { msg: &s.ct, aad: &aad_bytes(&aad()) }).is_err());
        // A message sealed under the channel key does not open as an app record under K_app.
        let msg_ct = raw.encrypt(Nonce::from_slice(&s.nonce), Payload { msg: br#"{"type":"move","body":{}}"#, aad: &aad_bytes(&aad()) }).unwrap();
        let forged = Sealed { nonce: s.nonce, ct: msg_ct, sig: s.sig };
        assert!(open(&k(), &aad(), &forged, &sk(1).verifying_key()).is_err());
    }

    #[test]
    fn m5_every_aad_field_and_every_byte_is_bound() {
        let s = seal(&k(), &aad(), "t", &json!({"n": 1}), None, &sk(1), None).unwrap();
        let vk = sk(1).verifying_key();
        let mut cases: Vec<Aad> = Vec::new();
        for i in 0..8 {
            let mut a = aad();
            match i {
                0 => a.channel_id = "c2",
                1 => a.epoch = 4,
                2 => a.install_id = "inst2",
                3 => a.session_id = "s2",
                4 => a.kind = Kind::Snapshot,
                5 => a.author_user_id = "u2",
                6 => a.author_device_id = "d2",
                _ => a.client_event_id = "x2",
            }
            cases.push(a);
        }
        for a in &cases {
            assert!(open(&k(), a, &s, &vk).is_err(), "{a:?}");
        }
        let mut bad = s.clone();
        bad.ct[0] ^= 1;
        assert_eq!(open(&k(), &aad(), &bad, &vk), Err(CryptoError::BadSignature));
        let mut bad = s.clone();
        bad.nonce[0] ^= 1;
        assert!(open(&k(), &aad(), &bad, &vk).is_err());
        let mut bad = s.clone();
        bad.sig[0] ^= 1;
        assert!(open(&k(), &aad(), &bad, &vk).is_err());
    }

    #[test]
    fn m5_signer_must_be_the_declared_author_device() {
        let s = seal(&k(), &aad(), "t", &json!({}), None, &sk(2), None).unwrap();
        assert_eq!(open(&k(), &aad(), &s, &sk(1).verifying_key()), Err(CryptoError::BadSignature));
        assert!(open(&k(), &aad(), &s, &sk(2).verifying_key()).is_ok());
    }

    #[test]
    fn limits_are_electrons() {
        // Over 16 KB is the renderer's limit for events, not the host's: Electron seals it, so must Next.
        let mid = json!({"s": "x".repeat(MAX_PLAINTEXT)});
        assert!(seal(&k(), &aad(), "t", &mid, None, &sk(1), None).is_ok());
        let big = json!({"s": "x".repeat(MAX_RECORD_PLAINTEXT)});
        assert_eq!(seal(&k(), &aad(), "t", &big, None, &sk(1), None), Err(CryptoError::TooLarge));
        let mut a = aad();
        a.kind = Kind::Snapshot;
        assert_eq!(seal(&k(), &a, "t", &big, None, &sk(1), None), Err(CryptoError::TooLarge));
    }

    #[test]
    fn nonces_are_fresh() {
        let a = seal(&k(), &aad(), "t", &json!({}), None, &sk(1), None).unwrap();
        let b = seal(&k(), &aad(), "t", &json!({}), None, &sk(1), None).unwrap();
        assert_ne!(a.nonce, b.nonce);
    }
}

#[cfg(test)]
mod vectors_test {
    use super::*;
    use serde_json::Value;

    fn v() -> Value {
        serde_json::from_str(include_str!("../../../../packages/shared/miniapps/vectors/crypto-v1.json")).unwrap()
    }
    fn unhex(s: &str) -> Vec<u8> {
        (0..s.len() / 2).map(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap()).collect()
    }
    fn hx(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }
    fn st<'a>(v: &'a Value, k: &str) -> &'a str {
        v[k].as_str().unwrap()
    }
    fn kind(s: &str) -> Kind {
        match s { "event" => Kind::Event, "snapshot" => Kind::Snapshot, _ => Kind::FileMeta }
    }

    #[test]
    fn seal_cases_match_every_byte() {
        let v = v();
        let ch_key = unhex(st(&v, "channel_key_hex"));
        let seed: [u8; 32] = unhex(st(&v, "author_device_seed_hex")).try_into().unwrap();
        let sk = SigningKey::from_bytes(&seed);
        assert_eq!(hx(sk.verifying_key().as_bytes()), st(&v, "author_device_public_key_hex"));
        for c in v["seal_cases"].as_array().unwrap() {
            let x = &c["ctx"];
            let aad = Aad { channel_id: st(x, "channel_id"), epoch: x["epoch"].as_i64().unwrap(), install_id: st(x, "install_id"), session_id: st(x, "session_id"), kind: kind(st(x, "kind")), author_user_id: st(x, "author_user_id"), author_device_id: st(x, "author_device_id"), client_event_id: st(x, "client_event_id") };
            let name = st(c, "name");
            assert_eq!(hx(&aad_bytes(&aad)), st(c, "aad_hex"), "{name} aad");
            let k = derive_k_app(&ch_key, aad.channel_id, aad.install_id);
            assert_eq!(hx(&*k), st(c, "k_app_hex"), "{name} k_app");
            let nonce: [u8; 12] = unhex(st(c, "nonce_hex")).try_into().unwrap();
            let s = seal(&k, &aad, st(c, "type"), &c["body"], c.get("h"), &sk, Some(nonce)).unwrap();
            assert_eq!(hx(&s.ct), st(c, "ct_hex"), "{name} ct");
            assert_eq!(hx(&s.sig), st(c, "sig_hex"), "{name} sig");
            assert_eq!(hx(&sig_digest(&aad_bytes(&aad), &s.nonce, &s.ct)), st(c, "digest_hex"), "{name} digest");
            let (t, b, h) = open(&k, &aad, &s, &sk.verifying_key()).unwrap();
            assert_eq!((t.as_str(), &b, h.as_ref()), (st(c, "type"), &c["body"], c.get("h")));
        }
    }

    #[test]
    fn open_cases_succeed_or_fail_as_listed() {
        for c in v()["open_cases"].as_array().unwrap() {
            let key: [u8; 32] = unhex(st(c, "key_hex")).try_into().unwrap();
            let r = Aes256Gcm::new((&key).into()).decrypt(Nonce::from_slice(&unhex(st(c, "nonce_hex"))), Payload { msg: &unhex(st(c, "ct_hex")), aad: &unhex(st(c, "aad_hex")) });
            match st(c, "expect") {
                "ok" => assert_eq!(hx(&r.unwrap_or_else(|_| panic!("{}", st(c, "name")))), st(c, "plaintext_hex"), "{}", st(c, "name")),
                _ => assert!(r.is_err(), "{} must fail", st(c, "name")),
            }
        }
    }

    #[test]
    fn signature_cases() {
        for c in v()["sig_cases"].as_array().unwrap() {
            let pk: [u8; 32] = unhex(st(c, "pub_hex")).try_into().unwrap();
            let ok = VerifyingKey::from_bytes(&pk).ok().zip(<[u8; 64]>::try_from(unhex(st(c, "sig_hex"))).ok()).is_some_and(|(k, s)| k.verify(&unhex(st(c, "digest_hex")), &Signature::from_bytes(&s)).is_ok());
            assert_eq!(ok, st(c, "expect") == "ok", "{}", st(c, "name"));
        }
    }

    #[test]
    fn canonical_json_cases() {
        for c in v()["canonical_json"].as_array().unwrap() {
            assert_eq!(canonical_json(&c["input"]), st(c, "output"));
        }
    }

    #[test]
    fn bundle_hash_and_release_signature() {
        use crate::miniapps::release::{bundle_hash, sha256_hex, FileEntry};
        let v = v();
        let files: Vec<FileEntry> = v["bundle"]["files"].as_array().unwrap().iter().map(|f| {
            assert_eq!(sha256_hex(st(f, "content_utf8").as_bytes()), st(f, "sha256"));
            FileEntry { path: st(f, "path").into(), sha256: st(f, "sha256").into(), bytes: f["bytes"].as_u64().unwrap() }
        }).collect();
        assert_eq!(bundle_hash(&files), st(&v["bundle"], "bundle_hash"));
        assert_eq!(&st(&v["bundle"], "bundle_hash")[..32], st(&v["bundle"], "bundle_host"));
        let r = &v["release_signing"];
        let pk: [u8; 32] = unhex(st(r, "public_key_hex")).try_into().unwrap();
        let sig_bytes = if let Some(h) = r.get("sig_hex").and_then(Value::as_str) { unhex(h) } else { base64::Engine::decode(&base64::engine::general_purpose::STANDARD, st(r, "sig_b64")).unwrap() };
        let sig = Signature::from_slice(&sig_bytes).unwrap();
        let msg = canonical_json(&r["record_without_sig"]);
        assert!(VerifyingKey::from_bytes(&pk).unwrap().verify(msg.as_bytes(), &sig).is_ok());
        assert!(VerifyingKey::from_bytes(&pk).unwrap().verify(msg.replace("1.0.0", "2.0.0").as_bytes(), &sig).is_err());
    }
}
