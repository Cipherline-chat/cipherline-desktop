//! The private inbox on this device (contract §16.4, §16.5): Electron's `electron/miniapps/inbox.ts`, the same ops,
//! the same arguments, the same vault keys and the same codes. Everything secret stays here: the form private keys,
//! the key of each answer this device sent, file keys. The page passes in what the server answered and what the member
//! confirmed on a host sheet, and gets back certificates, shares, sealed bytes and opened answers, never a key.
//! File bytes cross the bridge as base64 (the shim converts).
//!
//! Vault entries, per account and install, never backed up and not on `RENDERER_SECURE_KEYS`:
//!   miniapp_inbox_pin:<user>:<install>             newest reader certificate this device verified {n, hash}
//!   miniapp_inbox_seen:<user>:<install>            what this member last confirmed on a send sheet
//!   miniapp_inbox_key:<user>:<install>:<pubhash>   one form private key {g, k}
//!   miniapp_inbox_own:<user>:<install>:<answer>    the key of an answer sent from this device {k, p}
use super::crypto::canonical_json;
use super::errors::{err, HostResult, BAD_INPUT, BAD_RECORD, INBOX_CHAIN, INBOX_KEY_CHANGED, INBOX_NOT_READY, INTERNAL, NO_KEY, TOO_LARGE};
use super::inbox_core::{self as core, sha256, sha256_hex, CertKind, Device, Reader, SignedCert, Verified};
use crate::vault::Vault;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signer, SigningKey};
use serde_json::{json, Map, Value};
use std::collections::{BTreeSet, VecDeque};
use std::sync::LazyLock;
use zeroize::Zeroizing;

const BODY_BYTES: usize = 64 * 1024;
const FILE_BYTES: usize = 10 * 1024 * 1024;
const MAX_FILES: usize = 5;
const MAX_CERTS: usize = 2000;
const MAX_ITEMS: usize = 100;
const MAX_SHARES: usize = 1000;
const KEPT_FILE_KEYS: usize = 2000;
const KEPT_PENDING: usize = 100;

static ID_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^[A-Za-z0-9_-]{1,64}$").unwrap());
static APP_USER_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^[a-z2-7]{26}$").unwrap());

/// What one call needs from the engine. The two random sources are separate only so the vectors can fix them.
pub struct Deps<'a> {
    pub vault: &'a mut Vault,
    /// This device's Ed25519 identity key.
    pub signer: Option<SigningKey>,
    /// Every retained signed-prekey private key.
    pub prekeys: Vec<Zeroizing<[u8; 32]>>,
    pub now: i64,
    pub random: &'a mut dyn FnMut(&mut [u8]),
    pub wrap_random: &'a mut dyn FnMut(&mut [u8]),
}

#[derive(Clone)]
struct FileKey {
    box_name: String,
    name: String,
    mime: String,
    size: usize,
    key: Zeroizing<Vec<u8>>,
    nonce: Vec<u8>,
    sha256: String,
    author: String,
    device: String,
}

/// Oldest first out, so a long-running app can not grow these without end.
#[derive(Default)]
struct Kept(VecDeque<(String, FileKey)>);
impl Kept {
    fn remember(&mut self, key: String, value: FileKey, max: usize) {
        self.0.retain(|(k, _)| *k != key);
        self.0.push_back((key, value));
        while self.0.len() > max {
            self.0.pop_front();
        }
    }
    fn get(&self, key: &str) -> Option<&FileKey> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }
}

/// File keys held in memory only: of attachments sealed but not yet sent, and of opened answers.
#[derive(Default)]
pub struct InboxState {
    pending: Kept,
    opened: Kept,
}

fn bad(what: &str) -> super::errors::HostError {
    err(BAD_INPUT, what)
}
fn obj<'a>(v: Option<&'a Value>, what: &str) -> HostResult<&'a Map<String, Value>> {
    v.and_then(Value::as_object).ok_or_else(|| bad(what))
}
fn list<'a>(v: Option<&'a Value>, what: &str, max: usize) -> HostResult<&'a Vec<Value>> {
    v.and_then(Value::as_array).filter(|a| a.len() <= max).ok_or_else(|| bad(what))
}
fn id(o: &Map<String, Value>, k: &str, what: &str) -> HostResult<String> {
    o.get(k).and_then(Value::as_str).filter(|s| ID_RE.is_match(s)).map(str::to_owned).ok_or_else(|| bad(what))
}
/// `max` counts UTF-16 units, as JavaScript's `length` does.
fn text<'a>(o: &'a Map<String, Value>, k: &str, what: &str, max: usize) -> HostResult<&'a str> {
    o.get(k).and_then(Value::as_str).filter(|s| s.encode_utf16().count() <= max).ok_or_else(|| bad(what))
}
/// A whole number from 0 up (a float like 3.0 is one in JavaScript too).
fn int(o: &Map<String, Value>, k: &str, what: &str) -> HostResult<i64> {
    o.get(k)
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().filter(|f| f.fract() == 0.0 && *f <= 9_007_199_254_740_991.0).map(|f| f as i64)))
        .filter(|n| (0..=9_007_199_254_740_991).contains(n))
        .ok_or_else(|| bad(what))
}
/// Canonical base64 only.
fn from_b64(o: &Map<String, Value>, k: &str, what: &str, max_chars: usize) -> HostResult<Vec<u8>> {
    let s = text(o, k, what, max_chars)?;
    B64.decode(s).ok().filter(|b| B64.encode(b) == s).ok_or_else(|| bad(what))
}
fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
fn unhex32(s: &str) -> Option<Zeroizing<[u8; 32]>> {
    if s.len() != 64 || !s.is_ascii() {
        return None;
    }
    let mut out = Zeroizing::new([0u8; 32]);
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

struct Who {
    user: String,
    device: String,
    install: String,
    channel: String,
}
impl Who {
    fn from(a: &Map<String, Value>) -> HostResult<Who> {
        let me = obj(a.get("me"), "me")?;
        Ok(Who { user: id(me, "user_id", "me.user_id")?, device: id(me, "device_id", "me.device_id")?, install: id(a, "install_id", "install_id")?, channel: id(a, "channel_id", "channel_id")? })
    }
    fn scope(&self) -> String {
        format!("{}:{}", self.user, self.install)
    }
    fn pin_key(&self) -> String {
        format!("miniapp_inbox_pin:{}", self.scope())
    }
    fn seen_key(&self) -> String {
        format!("miniapp_inbox_seen:{}", self.scope())
    }
    fn own_key(&self, submission: &str) -> String {
        format!("miniapp_inbox_own:{}:{submission}", self.scope())
    }
}

struct FormKey {
    g: i64,
    private: Zeroizing<[u8; 32]>,
    hash: String,
}

fn read_json(d: &Deps, key: &str) -> Option<Value> {
    d.vault.get(key).filter(|s| !s.is_empty()).and_then(|s| serde_json::from_str(s).ok())
}
fn store(d: &mut Deps, key: &str, value: &Value) -> HostResult<()> {
    d.vault.set(key, &value.to_string()).map_err(|_| err(INTERNAL, "could not save"))
}

/// Every form key this device holds for the install.
fn form_keys(d: &Deps, w: &Who) -> Vec<FormKey> {
    let prefix = format!("miniapp_inbox_key:{}:", w.scope());
    let names: Vec<String> = d.vault.keys_with_prefix(&prefix).map(str::to_owned).collect();
    names
        .iter()
        .filter_map(|name| {
            let v = read_json(d, name)?;
            let g = v.get("g")?.as_i64()?;
            let private = unhex32(v.get("k")?.as_str()?)?;
            let hash = sha256_hex(&[&core::x25519_public_of(&private)]);
            Some(FormKey { g, private, hash })
        })
        .collect()
}
fn keep_form_key(d: &mut Deps, w: &Who, g: i64, private: &[u8; 32]) -> HostResult<()> {
    let name = format!("miniapp_inbox_key:{}:{}", w.scope(), sha256_hex(&[&core::x25519_public_of(private)]));
    store(d, &name, &json!({ "g": g, "k": hex(private) }))
}

fn certs_of(a: &Map<String, Value>) -> HostResult<Vec<SignedCert>> {
    list(a.get("certs"), "certs", MAX_CERTS)?
        .iter()
        .map(|c| {
            let o = obj(Some(c), "cert")?;
            Ok(SignedCert { cert: text(o, "cert", "cert", 64 * 1024)?.to_owned(), sig: text(o, "sig", "sig", 100)?.to_owned() })
        })
        .collect()
}

/// Verify the whole chain from its genesis against what this device remembered, and remember the newest.
fn chain_of(d: &mut Deps, w: &Who, certs: &[SignedCert]) -> HostResult<Option<Verified>> {
    let pin = read_json(d, &w.pin_key()).and_then(|v| Some((v.get("n")?.as_i64()?, v.get("hash")?.as_str()?.to_owned())));
    if certs.is_empty() && pin.is_none() {
        return Ok(None);
    }
    let chain = core::verify_chain(certs, &w.channel, &w.install, pin.as_ref().map(|(n, h)| (*n, h.as_str())))?;
    if pin.is_none_or(|(n, _)| chain.latest.n > n) {
        store(d, &w.pin_key(), &json!({ "n": chain.latest.n, "hash": chain.hash }))?;
    }
    Ok(Some(chain))
}

fn identity_pub(d: &Deps) -> Option<String> {
    d.signer.as_ref().map(|s| B64.encode(s.verifying_key().to_bytes()))
}
fn sign(d: &Deps, data: &[u8]) -> HostResult<String> {
    let signer = d.signer.as_ref().ok_or_else(|| err(NO_KEY, "no device identity to sign with"))?;
    Ok(B64.encode(signer.sign(data).to_bytes()))
}
fn random<const N: usize>(f: &mut dyn FnMut(&mut [u8])) -> [u8; N] {
    let mut out = [0u8; N];
    f(&mut out);
    out
}

fn verify(d: &mut Deps, a: &Map<String, Value>) -> HostResult<Value> {
    let w = Who::from(a)?;
    let certs = certs_of(a)?;
    let Some(chain) = chain_of(d, &w, &certs)? else { return Ok(json!({ "n": 0 })) };
    let latest = &chain.latest;
    let held = form_keys(d, &w);
    let have: BTreeSet<i64> = held.iter().filter(|k| chain.pubs.get(&k.g) == Some(&k.hash)).map(|k| k.g).collect();
    let mine = identity_pub(d);
    Ok(json!({
        "n": latest.n, "hash": chain.hash, "g": latest.g, "code": core::key_code(&chain.hash), "kind": latest.kind.as_str(), "t": latest.t,
        "by": { "u": latest.by, "dv": latest.dv },
        "readers": core::readers_value(&latest.readers),
        "listed": mine.is_some() && latest.device(&w.user, &w.device).map(|x| &x.ik) == mine.as_ref(),
        "has_key": held.iter().any(|k| chain.pubs.get(&latest.g) == Some(&k.hash)),
        "have": have,
        "resets": chain.resets,
        "confirmed": read_json(d, &w.seen_key()),
    }))
}

struct ReaderIn {
    u: String,
    d: Vec<(Device, Option<(String, String)>)>,
}
fn readers_in(v: Option<&Value>) -> HostResult<Vec<ReaderIn>> {
    list(v, "readers", 50)?
        .iter()
        .map(|r| {
            let o = obj(Some(r), "reader")?;
            let u = id(o, "u", "u")?;
            let d = list(o.get("d"), "devices", 200)?
                .iter()
                .map(|x| {
                    let dev = obj(Some(x), "device")?;
                    let spk = match dev.get("spk") {
                        None | Some(Value::Null) => None,
                        some => {
                            let spk = obj(some, "spk")?;
                            Some((text(spk, "public", "spk", 64)?.to_owned(), text(spk, "signature", "spk sig", 100)?.to_owned()))
                        }
                    };
                    Ok((Device { id: id(dev, "id", "device id")?, ik: text(dev, "ik", "ik", 64)?.to_owned() }, spk))
                })
                .collect::<HostResult<Vec<_>>>()?;
            Ok(ReaderIn { u, d })
        })
        .collect()
}

/// Build and sign the next reader certificate, and wrap the form key for its devices (contract §16.4). `mode:
/// "removal"` is the one change made without a click: it may only take devices away, and always makes a new key.
fn make_cert(d: &mut Deps, a: &Map<String, Value>) -> HostResult<Value> {
    let w = Who::from(a)?;
    let certs = certs_of(a)?;
    let chain = chain_of(d, &w, &certs)?;
    let kind = a.get("kind").and_then(Value::as_str).and_then(CertKind::from_name).ok_or_else(|| bad("kind"))?;
    if (kind == CertKind::Genesis) != chain.is_none() {
        return Err(err(INBOX_KEY_CHANGED, "the reader list is not what this device expected"));
    }
    let removal = a.get("mode").and_then(Value::as_str) == Some("removal");
    let input = readers_in(a.get("readers"))?;
    let readers: Vec<Reader> = core::sort_readers(input.iter().map(|r| Reader { u: r.u.clone(), d: r.d.iter().map(|x| x.0.clone()).collect() }).collect());
    let mine = identity_pub(d).ok_or_else(|| bad("no device identity"))?;
    match (&chain, kind) {
        (Some(c), CertKind::Change) => {
            if c.latest.device(&w.user, &w.device).map(|x| x.ik.as_str()) != Some(mine.as_str()) {
                return Err(bad("this device is not on the reader list"));
            }
        }
        _ => {
            if core::listed(&readers, &w.user, &w.device).map(|x| x.ik.as_str()) != Some(mine.as_str()) {
                return Err(bad("the signer must be on the list"));
            }
        }
    }
    if removal {
        let count = |rs: &[Reader]| rs.iter().map(|r| r.d.len()).sum::<usize>();
        let only_takes_away = match &chain {
            Some(c) if kind == CertKind::Change => {
                let before = &c.latest.readers;
                readers.iter().all(|r| r.d.iter().all(|x| core::listed(before, &r.u, &x.id).is_some_and(|b| b.ik == x.ik))) && count(&readers) < count(before)
            }
            _ => false,
        };
        if !only_takes_away {
            return Err(bad("a removal only takes devices away"));
        }
    }
    let new_key = kind != CertKind::Change || removal || a.get("new_key") == Some(&Value::Bool(true));
    let g = chain.as_ref().map_or(1, |c| c.latest.g + i64::from(new_key));
    let held: Vec<FormKey> = form_keys(d, &w).into_iter().filter(|k| chain.as_ref().is_none_or(|c| c.pubs.get(&k.g) == Some(&k.hash))).collect();
    let private: Zeroizing<[u8; 32]> = if new_key {
        Zeroizing::new(random::<32>(d.random))
    } else {
        held.iter().find(|k| k.g == g).map(|k| k.private.clone()).ok_or_else(|| err(INBOX_NOT_READY, "this device does not hold the form key"))?
    };
    let cert = core::Cert {
        c: w.channel.clone(),
        i: w.install.clone(),
        kind,
        n: chain.as_ref().map_or(1, |c| c.latest.n + 1),
        g,
        prev: chain.as_ref().map(|c| c.hash.clone()),
        key_b64: B64.encode(core::x25519_public_of(&private)),
        readers,
        by: w.user.clone(),
        dv: w.device.clone(),
        t: d.now,
    };
    let signed = cert.text();
    core::parse_cert(&signed)?;
    let sig = sign(d, &sha256(&[signed.as_bytes()]))?;

    let mut shares: Vec<Value> = Vec::new();
    let mut unshared: Vec<String> = Vec::new();
    let history = a.get("history") == Some(&Value::Bool(true)) && !removal;
    let mut older: Vec<&FormKey> = if history { held.iter().filter(|k| k.g < g).collect() } else { Vec::new() };
    older.sort_by(|x, y| y.g.cmp(&x.g));
    for r in &input {
        for (dev, spk) in &r.d {
            if r.u == w.user && dev.id == w.device {
                continue;
            }
            // The prekey must be signed by the identity key the CERTIFICATE lists, whatever the server now says.
            let prekey = spk.as_ref().and_then(|(public, signature)| {
                let raw = B64.decode(public).ok().filter(|b| b.len() == 32)?;
                core::verify_ed(&dev.ik, &raw, signature).then_some(raw)
            });
            let Some(prekey) = prekey else {
                unshared.push(dev.id.clone());
                continue;
            };
            let is_new = chain.as_ref().is_none_or(|c| core::listed(&c.latest.readers, &r.u, &dev.id).is_none());
            let newest = (g, &private);
            let rest = older.iter().filter(|_| is_new).map(|k| (k.g, &k.private));
            for (generation, key) in std::iter::once(newest).chain(rest) {
                if shares.len() >= MAX_SHARES {
                    break;
                }
                let pub_hash = sha256_hex(&[&core::x25519_public_of(key)]);
                let aad = core::share_aad(&core::ShareContext {
                    install_id: &w.install, generation, pub_hash: &pub_hash,
                    to_user_id: &r.u, to_device_id: &dev.id, by_user_id: &w.user, by_device_id: &w.device,
                });
                let eph = Zeroizing::new(random::<32>(d.wrap_random));
                let nonce = random::<12>(d.wrap_random);
                let Some(wrapped) = core::wrap_secret(&prekey, core::SHARE_INFO, &aad, &**key, &eph, &nonce) else {
                    unshared.push(dev.id.clone());
                    break;
                };
                shares.push(json!({ "g": generation, "to_user_id": r.u, "to_device_id": dev.id, "wrapped": B64.encode(wrapped) }));
            }
        }
    }
    // Kept before the server has accepted it: a refused certificate leaves an unused key, a lost one would lose answers.
    keep_form_key(d, &w, g, &private)?;
    Ok(json!({ "cert": signed, "sig": sig, "n": cert.n, "g": g, "shares": shares, "unshared": unshared }))
}

/// Keep the form keys other readers sent to this device: only ones whose public half a verified certificate names.
fn take_shares(d: &mut Deps, a: &Map<String, Value>) -> HostResult<Value> {
    let w = Who::from(a)?;
    let certs = certs_of(a)?;
    let Some(chain) = chain_of(d, &w, &certs)? else { return Ok(json!({ "have": [] })) };
    let prekeys = std::mem::take(&mut d.prekeys);
    let mut have: BTreeSet<i64> = form_keys(d, &w).into_iter().filter(|k| chain.pubs.get(&k.g) == Some(&k.hash)).map(|k| k.g).collect();
    for s in list(a.get("shares"), "shares", MAX_SHARES)? {
        let o = obj(Some(s), "share")?;
        let g = int(o, "g", "g")?;
        let Some(pub_hash) = chain.pubs.get(&g).filter(|_| !have.contains(&g)) else { continue };
        let (by_user, by_device) = (id(o, "by_user_id", "by")?, id(o, "by_device_id", "by device")?);
        let aad = core::share_aad(&core::ShareContext {
            install_id: &w.install, generation: g, pub_hash, to_user_id: &w.user, to_device_id: &w.device, by_user_id: &by_user, by_device_id: &by_device,
        });
        let wrapped = from_b64(o, "wrapped", "wrapped", 160)?;
        for prekey in &prekeys {
            let Some(key) = core::unwrap_secret(prekey, core::SHARE_INFO, &aad, &wrapped) else { continue };
            let Ok(key) = <[u8; 32]>::try_from(key.as_slice()) else { continue };
            let key = Zeroizing::new(key);
            if sha256_hex(&[&core::x25519_public_of(&key)]) == *pub_hash {
                keep_form_key(d, &w, g, &key)?;
                have.insert(g);
                break;
            }
        }
    }
    Ok(json!({ "have": have }))
}

fn seal(state: &mut InboxState, d: &mut Deps, a: &Map<String, Value>) -> HostResult<Value> {
    let w = Who::from(a)?;
    let certs = certs_of(a)?;
    let chain = chain_of(d, &w, &certs)?.ok_or_else(|| err(INBOX_NOT_READY, "nobody has set the form up yet"))?;
    // Exactly the certificate the member was shown on the sheet, or nothing.
    if a.get("cert_hash").and_then(Value::as_str) != Some(chain.hash.as_str()) {
        return Err(err(INBOX_KEY_CHANGED, "the reader list changed since it was shown"));
    }
    let box_name = id(a, "box", "box")?;
    let submission = id(a, "submission_id", "submission_id")?;
    let app_user = a.get("a").and_then(Value::as_str).filter(|s| APP_USER_RE.is_match(s)).ok_or_else(|| bad("a"))?;
    let none = Value::Array(Vec::new());
    let file_ids = list(a.get("file_ids").filter(|v| !v.is_null()).or(Some(&none)), "file_ids", MAX_FILES)?;
    let mut files = Vec::new();
    for f in file_ids {
        let fid = f.as_str().filter(|s| ID_RE.is_match(s)).ok_or_else(|| bad("file id"))?;
        let kept = state.pending.get(&format!("{}:{fid}", w.scope())).filter(|f| f.box_name == box_name && f.device == w.device).ok_or_else(|| bad("unknown attachment"))?;
        files.push(json!({ "id": fid, "name": kept.name, "mime": kept.mime, "size": kept.size, "key": B64.encode(&*kept.key), "nonce": B64.encode(&kept.nonce), "sha256": kept.sha256 }));
    }
    let body = a.get("body").filter(|b| canonical_json(b).len() <= BODY_BYTES).ok_or_else(|| err(TOO_LARGE, "answer"))?;
    let mut inner = Map::new();
    inner.insert("body".into(), body.clone());
    inner.insert("files".into(), Value::Array(files));
    inner.insert("h".into(), json!({ "a": app_user }));
    let plain = core::padded(inner, core::PAD);
    let key_pub = B64.decode(&chain.latest.key_b64).map_err(|_| err(INBOX_CHAIN, "shape: unusable form key"))?;
    let pub_hash = sha256_hex(&[&key_pub]);
    let t = d.now;
    let aad = core::inbox_aad(&core::SubmissionContext {
        channel_id: &w.channel, install_id: &w.install, box_name: &box_name, submission_id: &submission, author_user_id: &w.user, author_device_id: &w.device,
        generation: chain.latest.g, pub_hash: &pub_hash, cert_hash: &chain.hash, sent_at: t,
    });
    let key = Zeroizing::new(random::<32>(d.random));
    let nonce = random::<12>(d.random);
    let ct = core::gcm_seal(&key, &nonce, &plain, &aad);
    let eph = Zeroizing::new(random::<32>(d.wrap_random));
    let wrap_nonce = random::<12>(d.wrap_random);
    let wrapped = core::wrap_secret(&key_pub, core::WRAP_INFO, &aad, &*key, &eph, &wrap_nonce).ok_or_else(|| err(INBOX_CHAIN, "shape: unusable form key"))?;
    let sig = sign(d, &core::signing_digest(&aad, &nonce, &ct, &wrapped))?;
    store(d, &w.own_key(&submission), &json!({ "k": hex(&*key), "p": pub_hash }))?;
    let seen: Vec<Value> = chain.latest.readers.iter().map(|r| json!({ "u": r.u, "d": r.d.iter().map(|x| x.id.clone()).collect::<Vec<_>>() })).collect();
    store(d, &w.seen_key(), &json!({ "n": chain.latest.n, "hash": chain.hash, "readers": seen }))?;
    Ok(json!({ "g": chain.latest.g, "cert_hash": chain.hash, "t": t, "nonce": B64.encode(nonce), "ct": B64.encode(ct), "wrapped": B64.encode(wrapped), "sig": sig }))
}

struct Item {
    id: String,
    box_name: String,
    author_user_id: String,
    author_device_id: String,
    g: i64,
    cert_hash: String,
    t: i64,
    nonce: String,
    ct: String,
    wrapped: String,
    sig: String,
}
impl Item {
    fn from(o: &Map<String, Value>) -> HostResult<Item> {
        Ok(Item {
            id: id(o, "id", "id")?,
            box_name: id(o, "box", "box")?,
            author_user_id: id(o, "author_user_id", "author")?,
            author_device_id: id(o, "author_device_id", "author device")?,
            g: int(o, "g", "g")?,
            cert_hash: text(o, "cert_hash", "cert_hash", 64)?.to_owned(),
            t: int(o, "t", "t")?,
            nonce: text(o, "nonce", "nonce", 32)?.to_owned(),
            ct: text(o, "ct", "ct", 100_000)?.to_owned(),
            wrapped: text(o, "wrapped", "wrapped", 160)?.to_owned(),
            sig: text(o, "sig", "sig", 100)?.to_owned(),
        })
    }
    fn aad(&self, w: &Who, pub_hash: &str) -> Vec<u8> {
        core::inbox_aad(&core::SubmissionContext {
            channel_id: &w.channel, install_id: &w.install, box_name: &self.box_name, submission_id: &self.id,
            author_user_id: &self.author_user_id, author_device_id: &self.author_device_id,
            generation: self.g, pub_hash, cert_hash: &self.cert_hash, sent_at: self.t,
        })
    }
}

/// The key of one answer and what it was sealed to, if this device sent it or holds the form key.
fn answer_key(d: &Deps, w: &Who, it: &Item) -> Option<(Zeroizing<Vec<u8>>, Vec<u8>)> {
    if it.author_device_id == w.device && it.author_user_id == w.user {
        let own = read_json(d, &w.own_key(&it.id));
        let kept = own.as_ref().and_then(|v| Some((unhex32(v.get("k")?.as_str()?)?, v.get("p")?.as_str()?)));
        if let Some((key, pub_hash)) = kept {
            return Some((Zeroizing::new(key.to_vec()), it.aad(w, pub_hash)));
        }
    }
    let wrapped = B64.decode(&it.wrapped).ok()?;
    form_keys(d, w).into_iter().filter(|k| k.g == it.g).find_map(|k| {
        let aad = it.aad(w, &k.hash);
        core::unwrap_secret(&k.private, core::WRAP_INFO, &aad, &wrapped).map(|key| (key, aad))
    })
}

fn open_one(state: &mut InboxState, d: &Deps, w: &Who, it: &Item, author_ik: Option<&str>) -> Value {
    let closed = || json!({ "id": it.id, "body": null, "files": [], "a": null, "signed": false });
    let Some((key, aad)) = answer_key(d, w, it) else { return closed() };
    let (Ok(nonce), Ok(ct)) = (B64.decode(&it.nonce), B64.decode(&it.ct)) else { return closed() };
    let Some(plain) = core::gcm_open(&key, &nonce, &ct, &aad) else { return closed() };
    let Ok(parsed) = serde_json::from_slice::<Value>(&plain) else { return closed() };
    let mut files = Vec::new();
    for f in parsed.get("files").and_then(Value::as_array).into_iter().flatten().take(MAX_FILES) {
        let s = |k: &str| f.get(k).and_then(Value::as_str);
        let (Some(fid), Some(key), Some(file_nonce), Some(sha)) = (s("id").filter(|x| ID_RE.is_match(x)), s("key"), s("nonce"), s("sha256")) else { continue };
        let cut = |x: &str, max: usize| {
            let mut units = 0;
            x.chars().take_while(|c| { units += c.len_utf16(); units <= max }).collect::<String>()
        };
        let (name, mime) = (cut(s("name").unwrap_or(""), 255), cut(s("mime").unwrap_or(""), 64));
        let size = f.get("size").and_then(Value::as_u64).unwrap_or(0) as usize;
        files.push(json!({ "id": fid, "name": name, "mime": mime, "size": size }));
        state.opened.remember(
            format!("{}:{}:{fid}", w.scope(), it.id),
            FileKey {
                box_name: it.box_name.clone(), name, mime, size,
                key: Zeroizing::new(B64.decode(key).unwrap_or_default()), nonce: B64.decode(file_nonce).unwrap_or_default(),
                sha256: sha.to_owned(), author: it.author_user_id.clone(), device: it.author_device_id.clone(),
            },
            KEPT_FILE_KEYS,
        );
    }
    let signed = match (author_ik.filter(|k| !k.is_empty()), B64.decode(&it.wrapped)) {
        (Some(ik), Ok(wrapped)) => core::verify_ed(ik, &core::signing_digest(&aad, &nonce, &ct, &wrapped), &it.sig),
        _ => false,
    };
    let author = parsed.get("h").and_then(|h| h.get("a")).and_then(Value::as_str).filter(|a| APP_USER_RE.is_match(a));
    json!({ "id": it.id, "body": parsed.get("body").cloned().unwrap_or(Value::Null), "files": files, "a": author, "signed": signed })
}

fn open(state: &mut InboxState, d: &mut Deps, a: &Map<String, Value>) -> HostResult<Value> {
    let w = Who::from(a)?;
    let mut out = Vec::new();
    for v in list(a.get("items"), "items", MAX_ITEMS)? {
        let o = obj(Some(v), "item")?;
        let it = Item::from(o)?;
        let ik = o.get("author_ik").and_then(Value::as_str).filter(|s| s.len() <= 64);
        out.push(open_one(state, d, &w, &it, ik));
    }
    Ok(json!({ "items": out }))
}

/// Bytes arrive as base64 (the shim encodes).
fn bytes(a: &Map<String, Value>, k: &str, max: usize) -> HostResult<Vec<u8>> {
    let s = a.get(k).and_then(Value::as_str).filter(|s| s.len() <= max.div_ceil(3) * 4).ok_or_else(|| bad(k))?;
    B64.decode(s).ok().filter(|b| b.len() <= max).ok_or_else(|| bad(k))
}

fn seal_file(state: &mut InboxState, d: &mut Deps, a: &Map<String, Value>) -> HostResult<Value> {
    let w = Who::from(a)?;
    let box_name = id(a, "box", "box")?;
    let file_id = id(a, "file_id", "file_id")?;
    let data = Zeroizing::new(bytes(a, "bytes", FILE_BYTES)?);
    let name = text(a, "name", "name", 255)?.to_owned();
    let mime = text(a, "mime", "mime", 64)?.to_owned();
    let key = Zeroizing::new(random::<32>(d.random));
    let nonce = random::<12>(d.random);
    let sealed = core::gcm_seal(&key, &nonce, &data, &core::file_aad(&w.install, &box_name, &file_id, &w.user, &w.device));
    let kept = FileKey {
        box_name, name, mime, size: data.len(), key: Zeroizing::new(key.to_vec()), nonce: nonce.to_vec(),
        sha256: sha256_hex(&[&sealed]), author: w.user.clone(), device: w.device.clone(),
    };
    state.pending.remember(format!("{}:{file_id}", w.scope()), kept, KEPT_PENDING);
    Ok(json!({ "sealed": B64.encode(sealed) }))
}

fn open_file(state: &mut InboxState, a: &Map<String, Value>) -> HostResult<Value> {
    let w = Who::from(a)?;
    let submission = id(a, "submission_id", "submission_id")?;
    let file_id = id(a, "file_id", "file_id")?;
    let f = state.opened.get(&format!("{}:{submission}:{file_id}", w.scope())).ok_or_else(|| err(NO_KEY, "open the answer first"))?;
    let sealed = bytes(a, "sealed", FILE_BYTES + 16)?;
    if sha256_hex(&[&sealed]) != f.sha256 {
        return Err(err(BAD_RECORD, "this is not the file that was attached"));
    }
    let aad = core::file_aad(&w.install, &f.box_name, &file_id, &f.author, &f.device);
    let plain = core::gcm_open(&f.key, &f.nonce, &sealed, &aad).ok_or_else(|| err(BAD_RECORD, "the file does not authenticate"))?;
    Ok(json!({ "bytes": B64.encode(&*plain), "name": f.name, "mime": f.mime }))
}

fn seal_reason(d: &mut Deps, a: &Map<String, Value>) -> HostResult<Value> {
    let w = Who::from(a)?;
    let it = Item::from(obj(a.get("item"), "item")?)?;
    let rev = int(a, "rev", "rev")?;
    let reason = text(a, "reason", "reason", 1000)?;
    let (key, _) = answer_key(d, &w, &it).ok_or_else(|| err(NO_KEY, "this device can not open that answer"))?;
    let key = Zeroizing::new(<[u8; 32]>::try_from(key.as_slice()).map_err(|_| err(NO_KEY, "this device can not open that answer"))?);
    let aad = core::reason_aad(&w.install, &it.id, rev, &w.user, &w.device);
    let nonce = random::<12>(d.random);
    let mut inner = Map::new();
    inner.insert("reason".into(), reason.into());
    let ct = core::gcm_seal(&key, &nonce, &core::padded(inner, core::REASON_PAD), &aad);
    let sig = sign(d, &sha256(&[&aad, &nonce, &ct]))?;
    Ok(json!({ "nonce": B64.encode(nonce), "ct": B64.encode(ct), "sig": sig }))
}

fn open_reason(d: &mut Deps, a: &Map<String, Value>) -> HostResult<Value> {
    let w = Who::from(a)?;
    let it = Item::from(obj(a.get("item"), "item")?)?;
    let r = obj(a.get("reason"), "reason")?;
    let by_ik = text(a, "by_ik", "by_ik", 64)?;
    let Some((key, _)) = answer_key(d, &w, &it) else { return Ok(json!({ "reason": null })) };
    let aad = core::reason_aad(&w.install, &it.id, int(a, "rev", "rev")?, &id(r, "by_user_id", "by")?, &id(r, "by_device_id", "by device")?);
    let nonce = B64.decode(text(r, "nonce", "nonce", 32)?).unwrap_or_default();
    let ct = B64.decode(text(r, "ct", "ct", 5600)?).unwrap_or_default();
    let signed = core::verify_ed(by_ik, &sha256(&[&aad, &nonce, &ct]), text(r, "sig", "sig", 100)?);
    let plain = if signed { core::gcm_open(&key, &nonce, &ct, &aad) } else { None };
    let reason = plain
        .and_then(|p| serde_json::from_slice::<Value>(&p).ok())
        .and_then(|v| v.get("reason").and_then(Value::as_str).map(|s| s.chars().take(1000).collect::<String>()));
    Ok(json!({ "reason": reason }))
}

/// "Forget what this device remembered" (a restored server): the next list is taken as new. Keys stay.
fn forget(d: &mut Deps, a: &Map<String, Value>) -> HostResult<Value> {
    let w = Who::from(a)?;
    for key in [w.pin_key(), w.seen_key()] {
        d.vault.delete(&key).map_err(|_| err(INTERNAL, "could not save"))?;
    }
    Ok(json!({}))
}

/// One op. The caller wraps this in `Vault::batch`, so a new key is on disk before the answer goes back.
pub fn run(state: &mut InboxState, d: &mut Deps, op: &str, args: Option<&Value>) -> HostResult<Value> {
    if !["verify", "makeCert", "takeShares", "seal", "open", "sealFile", "openFile", "sealReason", "openReason", "forget"].contains(&op) {
        return Err(bad("op"));
    }
    let a = obj(args, "args")?;
    match op {
        "verify" => verify(d, a),
        "makeCert" => make_cert(d, a),
        "takeShares" => take_shares(d, a),
        "seal" => seal(state, d, a),
        "open" => open(state, d, a),
        "sealFile" => seal_file(state, d, a),
        "openFile" => open_file(state, a),
        "sealReason" => seal_reason(d, a),
        "openReason" => open_reason(d, a),
        _ => forget(d, a),
    }
}

#[cfg(test)]
#[path = "inbox_tests.rs"]
mod tests;
