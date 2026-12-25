//! The member side of the helper connection (contract 37.1), Electron's `electron/miniapps/helper-core.ts`: what a member
//! device does of `packages/bot-protocol/src/helper.ts`, checked against its vectors. The renderer never sees a channel
//! key, this device's identity key, a helper's `hk` or the reply key of a call: it hands over envelopes and gets back
//! plain values or envelopes to send.
use super::errors::{err, wrap, HostError, HostResult, BAD_INPUT, BAD_RECORD, NO_KEY};
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::Aes256Gcm;
use cl_crypto::bot::{self, b64decode_str, b64encode, canonical_json, parse_json_strict};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use hmac::{Hmac, Mac};
use rand_core::RngCore;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use zeroize::Zeroizing;

const LABEL: &str = "cipherline/helper/v1/";
const CODE_ALPHABET: &[u8] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const REPLIES_KEPT: usize = 500;

/// What the engine lends for one call.
pub struct Deps<'a> {
    pub channel_key: &'a dyn Fn(&str, i64) -> Option<Zeroizing<[u8; 32]>>,
    pub signer: Option<SigningKey>,
    /// Where the helpers' pinned keys are remembered (the vault).
    pub pins: &'a mut dyn PinStore,
    pub now: i64,
}

pub trait PinStore {
    fn get(&self, k: &str) -> Option<String>;
    #[allow(clippy::result_unit_err)]
    fn set(&mut self, k: &str, v: &str) -> Result<(), ()>;
}

#[derive(Clone)]
struct Record {
    name: String,
    sign_pub: String,
    box_pub: String,
    hk: String,
    inbox_epoch: i64,
    install_id: String,
}

impl Record {
    fn to_value(&self) -> Value {
        json!({ "name": self.name, "sign_pub": self.sign_pub, "box_pub": self.box_pub, "hk": self.hk, "inbox_epoch": self.inbox_epoch })
    }
}

struct Reply {
    key: Zeroizing<Vec<u8>>,
    helper_id: String,
    install_id: String,
}

#[derive(Default)]
pub struct HelperState {
    /// Helper id → what its record says. Only records that verified get here.
    records: HashMap<String, Record>,
    /// jti → the reply key of a call this device made, and the order they came in.
    replies: HashMap<String, Reply>,
    order: VecDeque<String>,
}

fn bad(what: &str) -> HostError {
    err(BAD_INPUT, what)
}
/// Any failure of the shared primitives is Electron's "request failed".
fn failed<E>(_: E) -> HostError {
    bad("request failed")
}
fn text<'a>(v: &'a Value, k: &str) -> HostResult<&'a str> {
    v.get(k).and_then(Value::as_str).filter(|s| s.len() <= 64 * 1024).ok_or_else(|| bad("request failed"))
}
fn int(v: &Value, k: &str) -> HostResult<i64> {
    v.get(k).and_then(Value::as_i64).filter(|n| (0..=(1 << 53)).contains(n)).ok_or_else(|| bad("request failed"))
}
fn bytes(v: &Value, k: &str, len: Option<usize>) -> HostResult<Vec<u8>> {
    b64decode_str(text(v, k)?, len, k).map_err(failed)
}

fn lp(x: &[u8]) -> Vec<u8> {
    let mut o = (x.len() as u32).to_be_bytes().to_vec();
    o.extend_from_slice(x);
    o
}
fn join(label: &str, fields: &[&[u8]]) -> Vec<u8> {
    let mut o = lp(format!("{LABEL}{label}").as_bytes());
    for f in fields {
        o.extend(lp(f));
    }
    o
}
fn sha256(b: &[u8]) -> [u8; 32] {
    Sha256::digest(b).into()
}
fn hmac(k: &[u8], m: &[u8]) -> Vec<u8> {
    let mut h = <Hmac<Sha256> as Mac>::new_from_slice(k).expect("any length");
    h.update(m);
    h.finalize().into_bytes().to_vec()
}
fn signed_bytes(aad: &[u8], nonce: &[u8], ct: &[u8]) -> Vec<u8> {
    [join("sig", &[]), aad.to_vec(), lp(nonce), lp(ct)].concat()
}
fn mac_bytes(label: &str, aad: &[u8], nonce: &[u8], ct: &[u8]) -> Vec<u8> {
    [join(&format!("mac/{label}"), &[]), aad.to_vec(), lp(nonce), lp(ct)].concat()
}
fn verify(pub_b64: &str, msg: &[u8], sig: &[u8]) -> bool {
    let Ok(pk) = b64decode_str(pub_b64, Some(32), "key") else { return false };
    let Ok(pk) = <[u8; 32]>::try_from(pk) else { return false };
    let (Ok(vk), Ok(sig)) = (VerifyingKey::from_bytes(&pk), Signature::from_slice(sig)) else { return false };
    vk.verify(msg, &sig).is_ok()
}
fn gcm_seal(key: &[u8], nonce: &[u8], aad: &[u8], pt: &[u8]) -> HostResult<Vec<u8>> {
    Aes256Gcm::new_from_slice(key).map_err(failed)?.encrypt(nonce.into(), Payload { msg: pt, aad }).map_err(failed)
}
fn gcm_open(key: &[u8], nonce: &[u8], aad: &[u8], sealed: &[u8]) -> HostResult<Vec<u8>> {
    if nonce.len() != 12 || sealed.len() < 16 {
        return Err(bad("sealed"));
    }
    Aes256Gcm::new_from_slice(key).map_err(failed)?.decrypt(nonce.into(), Payload { msg: sealed, aad }).map_err(|_| bad("does not open"))
}
fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    rand_core::OsRng.fill_bytes(&mut b);
    b
}

// ── the code and the words ──────────────────────────────────────────────────

pub struct PairCode {
    pub pairing: String,
    pub pass: String,
    pub secret: String,
}

pub fn parse_pair_code(t: &str) -> Option<PairCode> {
    if t.len() > 256 {
        return None;
    }
    let clean: String = t
        .to_uppercase()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| match c {
            'O' => '0',
            'I' | 'L' => '1',
            c => c,
        })
        .collect();
    (clean.len() == 32 && clean.bytes().all(|b| CODE_ALPHABET.contains(&b)))
        .then(|| PairCode { pairing: clean[..8].into(), pass: clean[8..16].into(), secret: clean[16..].into() })
}
fn format_pair_code(c: &PairCode) -> String {
    format!("{}-{}-{}-{}", c.pairing, c.pass, &c.secret[..8], &c.secret[8..])
}
pub fn pass_hash(pairing: &str, pass: &str) -> String {
    b64encode(&sha256(&join("pass", &[pairing.as_bytes(), pass.as_bytes()])))
}
fn pair_mac(c: &PairCode, sign_pub: &[u8], box_pub: &[u8], plugins: &[String]) -> Vec<u8> {
    hmac(c.secret.as_bytes(), &join("mac/pair", &[c.pairing.as_bytes(), sign_pub, box_pub, plugins.join(",").as_bytes()]))
}
pub fn check_words(c: &PairCode, sign_pub: &str, box_pub: &str) -> HostResult<Vec<&'static str>> {
    let s = b64decode_str(sign_pub, Some(32), "sign_pub").map_err(failed)?;
    let b = b64decode_str(box_pub, Some(32), "box_pub").map_err(failed)?;
    let h = sha256(&join("words", &[c.pairing.as_bytes(), c.pass.as_bytes(), c.secret.as_bytes(), &s, &b]));
    Ok((0..5).map(|i| WORDS[h[i] as usize]).collect())
}

fn pairing_of(a: &Value) -> HostResult<(PairCode, bool, Vec<&'static str>)> {
    let c = parse_pair_code(text(a, "code")?).ok_or_else(|| bad("code"))?;
    let plugins: Vec<String> = a
        .get("plugins")
        .and_then(Value::as_array)
        .filter(|p| p.len() <= 64)
        .and_then(|p| p.iter().map(|x| x.as_str().map(str::to_owned)).collect())
        .ok_or_else(|| bad("request failed"))?;
    let want = pair_mac(&c, &bytes(a, "sign_pub", Some(32))?, &bytes(a, "box_pub", Some(32))?, &plugins);
    let got = bytes(a, "mac", Some(32))?;
    // Same length always; compared without leaking where they differ.
    let ok = want.iter().zip(&got).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0;
    let words = if ok { check_words(&c, text(a, "sign_pub")?, text(a, "box_pub")?)? } else { Vec::new() };
    Ok((c, ok, words))
}

// ── sealing ─────────────────────────────────────────────────────────────────

struct Sealed {
    epk: [u8; 32],
    nonce: [u8; 12],
    ct: Vec<u8>,
    aad: Vec<u8>,
}

fn seal_to(purpose: &str, recipient: &[u8], aad_of: impl FnOnce(&[u8]) -> Vec<u8>, plaintext: &[u8]) -> HostResult<Sealed> {
    let e = Zeroizing::new(random::<32>());
    let epk = bot::x25519_public(&e[..]).map_err(failed)?;
    let shared = Zeroizing::new(bot::x25519_shared(&e[..], recipient).map_err(failed)?);
    let key = Zeroizing::new(bot::hkdf32(&shared[..], &[], &join(&format!("key/{purpose}"), &[&epk, recipient])));
    let nonce = random::<12>();
    let aad = aad_of(&epk);
    let ct = gcm_seal(&key[..], &nonce, &aad, plaintext)?;
    Ok(Sealed { epk, nonce, ct, aad })
}

fn plain(payload: Value, binding: &Value) -> Vec<u8> {
    let mut o = payload.as_object().cloned().unwrap_or_default();
    o.insert("_bp".into(), binding.clone());
    Value::Object(o).to_string().into_bytes()
}
fn unplain(b: &[u8]) -> HostResult<(Map<String, Value>, i64)> {
    let Value::Object(mut o) = parse_json_strict(b).map_err(failed)? else { return Err(bad("binding")) };
    let iat = o.remove("_bp").and_then(|bp| bp.get("iat").and_then(Value::as_i64)).ok_or_else(|| bad("binding"))?;
    Ok((o, iat))
}

/// The channel's drop-box secret for an epoch.
fn inbox_secret(k: &[u8; 32], channel: &str, epoch: i64) -> Zeroizing<[u8; 32]> {
    Zeroizing::new(bot::hkdf32(k, channel.as_bytes(), format!("cipherline/channel-inbox/v1/channel/{epoch}").as_bytes()))
}

struct Ctx<'a> {
    channel_id: &'a str,
    install_id: &'a str,
    helper_id: &'a str,
    epoch: i64,
    user_id: &'a str,
    device_id: &'a str,
}
fn ctx_of<'a>(a: &'a Value, k: &str) -> HostResult<Ctx<'a>> {
    let c = a.get(k).ok_or_else(|| bad("request failed"))?;
    Ok(Ctx {
        channel_id: text(c, "channel_id")?,
        install_id: text(c, "install_id")?,
        helper_id: text(c, "helper_id")?,
        epoch: int(c, "epoch")?,
        user_id: text(c, "user_id")?,
        device_id: text(c, "device_id")?,
    })
}

struct Core<'a, 'd> {
    s: &'a mut HelperState,
    d: Deps<'d>,
}

impl Core<'_, '_> {
    fn signer(&self) -> HostResult<&SigningKey> {
        self.d.signer.as_ref().ok_or_else(|| bad("no device identity"))
    }
    fn sign(&self, b: &[u8]) -> HostResult<String> {
        Ok(b64encode(&self.signer()?.sign(b).to_bytes()))
    }
    fn envelope(&self, s: &Sealed) -> HostResult<Value> {
        Ok(json!({ "v": 1, "epk": b64encode(&s.epk), "nonce": b64encode(&s.nonce), "ct": b64encode(&s.ct), "sig": self.sign(&signed_bytes(&s.aad, &s.nonce, &s.ct))? }))
    }
    fn binding(&self) -> HostResult<Value> {
        Ok(json!({ "iat": self.d.now, "jti": b64encode(&random::<16>()), "sp": b64encode(self.signer()?.verifying_key().as_bytes()) }))
    }
    fn channel_key(&self, channel: &str, epoch: i64) -> HostResult<Zeroizing<[u8; 32]>> {
        (self.d.channel_key)(channel, epoch).ok_or_else(|| err(NO_KEY, "no key for that channel"))
    }
    fn record(&self, helper: &str) -> HostResult<Record> {
        self.s.records.get(helper).cloned().ok_or_else(|| bad("this helper is not checked yet"))
    }
    fn pin(&mut self, helper: &str, r: &Record) -> HostResult<()> {
        let key = format!("helper_pin_{helper}");
        let keys = format!("{}|{}", r.sign_pub, r.box_pub);
        match self.d.pins.get(&key).filter(|s| !s.is_empty()) {
            Some(seen) if seen != keys => Err(err(BAD_RECORD, "this helper\u{2019}s keys changed")),
            Some(_) => Ok(()),
            None => self.d.pins.set(&key, &keys).map_err(failed),
        }
    }

    fn channel_parts(&self, kind: &str, c: &Ctx, epoch: i64) -> HostResult<(Zeroizing<[u8; 32]>, Vec<u8>)> {
        let k = self.channel_key(c.channel_id, epoch)?;
        let key = Zeroizing::new(bot::hkdf32(&k[..], c.channel_id.as_bytes(), format!("{LABEL}{kind}|{}", c.install_id).as_bytes()));
        let e = epoch.to_string();
        let aad = join(&format!("aad/{kind}"), &[c.channel_id.as_bytes(), c.install_id.as_bytes(), c.helper_id.as_bytes(), e.as_bytes(), c.user_id.as_bytes(), c.device_id.as_bytes()]);
        Ok((key, aad))
    }
    fn seal_for_channel(&self, kind: &str, value: &Value, c: &Ctx) -> HostResult<Value> {
        let (key, aad) = self.channel_parts(kind, c, c.epoch)?;
        let nonce = random::<12>();
        let ct = gcm_seal(&key[..], &nonce, &aad, canonical_json(value).as_bytes())?;
        Ok(json!({ "epoch": c.epoch, "nonce": b64encode(&nonce), "ct": b64encode(&ct), "sig": self.sign(&signed_bytes(&aad, &nonce, &ct))? }))
    }
    fn open_from_channel(&self, kind: &str, e: &Value, c: &Ctx, author_pub: &str) -> HostResult<Value> {
        let (key, aad) = self.channel_parts(kind, c, int(e, "epoch")?)?;
        let nonce = bytes(e, "nonce", Some(12))?;
        let ct = bytes(e, "ct", None)?;
        if !verify(author_pub, &signed_bytes(&aad, &nonce, &ct), &bytes(e, "sig", Some(64))?) {
            return Err(bad("signature"));
        }
        parse_json_strict(&gcm_open(&key[..], &nonce, &aad, &ct)?).map_err(failed)
    }

    fn inbox_of(&self, channel: &str, epoch: i64) -> HostResult<Value> {
        let k = self.channel_key(channel, epoch)?;
        let secret = inbox_secret(&k, channel, epoch);
        Ok(json!({ "epoch": epoch, "pub": b64encode(&bot::x25519_public(&secret[..]).map_err(failed)?) }))
    }

    fn run(&mut self, op: &str, a: &Value) -> HostResult<Value> {
        match op {
            "newCode" => {
                let s: String = random::<32>().iter().map(|b| CODE_ALPHABET[(b & 31) as usize] as char).collect();
                let c = PairCode { pairing: s[..8].into(), pass: s[8..16].into(), secret: s[16..].into() };
                Ok(json!({ "code": format_pair_code(&c), "pairing": c.pairing, "pass_hash": pass_hash(&c.pairing, &c.pass) }))
            }
            "checkPairing" => {
                let (_, ok, words) = pairing_of(a)?;
                Ok(json!({ "ok": ok, "words": words }))
            }
            // The record every member's device reads, and the welcome only the helper opens.
            "confirm" => {
                let (code, ok, _) = pairing_of(a)?;
                if !ok {
                    return Err(bad("these keys did not come from the helper"));
                }
                let ctx = ctx_of(a, "ctx")?;
                let inbox = self.inbox_of(ctx.channel_id, ctx.epoch)?;
                let hk = Zeroizing::new(random::<32>());
                let rec = Record {
                    name: text(a, "name")?.to_owned(),
                    sign_pub: text(a, "sign_pub")?.to_owned(),
                    box_pub: text(a, "box_pub")?.to_owned(),
                    hk: b64encode(&hk[..]),
                    inbox_epoch: ctx.epoch,
                    install_id: ctx.install_id.to_owned(),
                };
                let record = self.seal_for_channel("record", &rec.to_value(), &ctx)?;
                let welcome = json!({ "helper_id": ctx.helper_id, "install_id": ctx.install_id, "channel_id": ctx.channel_id, "name": rec.name, "tier": text(a, "tier")?, "hk": rec.hk, "inbox": inbox });
                let s = seal_to("welcome", &bytes(a, "box_pub", Some(32))?, |epk| join("aad/welcome", &[code.pairing.as_bytes(), epk]), &plain(welcome, &self.binding()?))?;
                let mac = hmac(code.secret.as_bytes(), &mac_bytes("welcome", &s.aad, &s.nonce, &s.ct));
                self.s.records.insert(ctx.helper_id.to_owned(), rec.clone());
                self.pin(ctx.helper_id, &rec)?;
                let mut welcome = self.envelope(&s)?;
                welcome["mac"] = json!(b64encode(&mac));
                Ok(json!({ "record": record, "welcome": welcome }))
            }
            "openRecord" => {
                let ctx = ctx_of(a, "ctx")?;
                let sealed = a.get("record").ok_or_else(|| bad("request failed"))?;
                let r = self.open_from_channel("record", sealed, &ctx, text(a, "author_pub")?)?;
                let field = |k: &str| r.get(k).and_then(Value::as_str).map(str::to_owned).ok_or_else(|| bad("record"));
                let rec = Record {
                    name: field("name")?,
                    sign_pub: field("sign_pub")?,
                    box_pub: field("box_pub")?,
                    hk: field("hk")?,
                    inbox_epoch: r.get("inbox_epoch").and_then(Value::as_i64).unwrap_or(0),
                    install_id: ctx.install_id.to_owned(),
                };
                self.pin(ctx.helper_id, &rec)?;
                let out = json!({ "name": rec.name.chars().take(64).collect::<String>(), "sign_pub": rec.sign_pub, "inbox_epoch": int(sealed, "epoch")? });
                self.s.records.insert(ctx.helper_id.to_owned(), rec);
                Ok(out)
            }
            // A manager's device after a key change, or to rename: the same keys under the current channel key.
            "reseal" => {
                let ctx = ctx_of(a, "ctx")?;
                let r = self.record(ctx.helper_id)?;
                if r.install_id != ctx.install_id {
                    return Err(bad("install"));
                }
                let name = a.get("name").and_then(Value::as_str).map_or_else(|| r.name.clone(), str::to_owned);
                let next = Record { name, inbox_epoch: ctx.epoch, ..r.clone() };
                let record = self.seal_for_channel("record", &next.to_value(), &ctx)?;
                let inbox = self.inbox_of(ctx.channel_id, ctx.epoch)?;
                let e = ctx.epoch.to_string();
                let s = seal_to(
                    "rekey",
                    &b64decode_str(&r.box_pub, Some(32), "box_pub").map_err(failed)?,
                    |epk| join("aad/rekey", &[ctx.install_id.as_bytes(), ctx.helper_id.as_bytes(), e.as_bytes(), epk]),
                    &plain(json!({ "inbox": inbox }), &self.binding()?),
                )?;
                let mac = hmac(&b64decode_str(&r.hk, Some(32), "hk").map_err(failed)?, &mac_bytes("rekey", &s.aad, &s.nonce, &s.ct));
                self.s.records.insert(ctx.helper_id.to_owned(), next);
                let mut rekey = self.envelope(&s)?;
                rekey["mac"] = json!(b64encode(&mac));
                rekey["epoch"] = json!(ctx.epoch);
                Ok(json!({ "record": record, "rekey": rekey }))
            }
            "sealCall" => {
                let x = a.get("route").ok_or_else(|| bad("request failed"))?;
                let r = self.record(text(x, "helper_id")?)?;
                if r.install_id != text(x, "install_id")? {
                    return Err(bad("install"));
                }
                let reply_key = Zeroizing::new(random::<32>());
                let binding = self.binding()?;
                let fields: Vec<&[u8]> = ["install_id", "helper_id", "member", "device_id", "name", "idem"].iter().map(|k| text(x, k).map(str::as_bytes)).collect::<HostResult<_>>()?;
                let s = seal_to(
                    "call",
                    &b64decode_str(&r.box_pub, Some(32), "box_pub").map_err(failed)?,
                    |epk| {
                        let mut all = fields.clone();
                        all.push(epk);
                        join("aad/call", &all)
                    },
                    &plain(json!({ "args": a.get("args").cloned().unwrap_or(Value::Null), "reply_key": b64encode(&reply_key[..]) }), &binding),
                )?;
                let mac = hmac(&b64decode_str(&r.hk, Some(32), "hk").map_err(failed)?, &mac_bytes("call", &s.aad, &s.nonce, &s.ct));
                let jti = binding["jti"].as_str().expect("made here").to_owned();
                let reply = Reply { key: Zeroizing::new(reply_key.to_vec()), helper_id: text(x, "helper_id")?.into(), install_id: text(x, "install_id")?.into() };
                self.s.replies.insert(jti.clone(), reply);
                self.s.order.push_back(jti.clone());
                while self.s.order.len() > REPLIES_KEPT {
                    if let Some(old) = self.s.order.pop_front() {
                        self.s.replies.remove(&old);
                    }
                }
                let mut sealed = self.envelope(&s)?;
                sealed["mac"] = json!(b64encode(&mac));
                sealed["device_id"] = json!(text(x, "device_id")?);
                Ok(json!({ "sealed": sealed, "jti": jti }))
            }
            "openReply" => {
                let jti = text(a, "jti")?;
                let call = self.s.replies.get(jti).ok_or_else(|| bad("not a call of this device"))?;
                let r = self.record(&call.helper_id)?;
                let reply = a.get("reply").ok_or_else(|| bad("request failed"))?;
                let purpose = if a.get("use").and_then(Value::as_str) == Some("job") { "job" } else { "reply" };
                let nonce = bytes(reply, "nonce", Some(12))?;
                let ct = bytes(reply, "ct", None)?;
                let aad = join(&format!("aad/{purpose}"), &[call.install_id.as_bytes(), call.helper_id.as_bytes(), jti.as_bytes()]);
                if reply.get("v").and_then(Value::as_i64) != Some(1) || !verify(&r.sign_pub, &signed_bytes(&aad, &nonce, &ct), &bytes(reply, "sig", Some(64))?) {
                    return Err(bad("not signed by this helper"));
                }
                let key = Zeroizing::new(bot::hkdf32(&call.key, &[], &join(&format!("key/{purpose}"), &[jti.as_bytes()])));
                Ok(Value::Object(unplain(&gcm_open(&key[..], &nonce, &aad, &ct)?)?.0))
            }
            // What the helper says to everybody with the app open.
            "openPost" => {
                let x = a.get("route").ok_or_else(|| bad("request failed"))?;
                let post = a.get("post").ok_or_else(|| bad("request failed"))?;
                let r = self.record(text(x, "helper_id")?)?;
                if r.install_id != text(x, "install_id")? {
                    return Err(bad("install"));
                }
                let (channel, epoch) = (text(x, "channel_id")?, int(x, "epoch")?);
                let epk = bytes(post, "epk", Some(32))?;
                let nonce = bytes(post, "nonce", Some(12))?;
                let ct = bytes(post, "ct", None)?;
                let e = epoch.to_string();
                let aad = join("aad/post", &[text(x, "install_id")?.as_bytes(), text(x, "helper_id")?.as_bytes(), channel.as_bytes(), e.as_bytes(), text(x, "kind")?.as_bytes(), text(x, "name")?.as_bytes(), &epk]);
                if post.get("v").and_then(Value::as_i64) != Some(1) || !verify(&r.sign_pub, &signed_bytes(&aad, &nonce, &ct), &bytes(post, "sig", Some(64))?) {
                    return Err(bad("not signed by this helper"));
                }
                let k = self.channel_key(channel, epoch)?;
                let secret = inbox_secret(&k, channel, epoch);
                let public = bot::x25519_public(&secret[..]).map_err(failed)?;
                let shared = Zeroizing::new(bot::x25519_shared(&secret[..], &epk).map_err(failed)?);
                let key = Zeroizing::new(bot::hkdf32(&shared[..], &[], &join("key/post", &[&epk, &public])));
                let (payload, iat) = unplain(&gcm_open(&key[..], &nonce, &aad, &ct)?)?;
                let n = payload.get("n").and_then(Value::as_i64).ok_or_else(|| bad("n"))?;
                Ok(json!({ "value": payload.get("v").cloned().unwrap_or(Value::Null), "n": n, "at": iat }))
            }
            // Members to members: the list of what was done.
            "sealNote" => self.seal_for_channel("note", a.get("value").unwrap_or(&Value::Null), &ctx_of(a, "ctx")?),
            "openNote" => self.open_from_channel("note", a.get("note").unwrap_or(&Value::Null), &ctx_of(a, "ctx")?, text(a, "author_pub")?),
            _ => Err(bad("op")),
        }
    }
}

/// `miniapps:helper`: `{ op, args }` as the renderer sent it, answered `{ ok, ... }`.
pub fn helper_call(state: &mut HelperState, deps: Deps, arg: &Value) -> Value {
    wrap((|| {
        let a = arg.as_object().ok_or_else(|| bad("expected an object"))?;
        let op = a.get("op").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 32).ok_or_else(|| bad("op"))?;
        Core { s: state, d: deps }.run(op, a.get("args").unwrap_or(&Value::Null))
    })())
}

/// The 256 words of the check phrase, in the order packages/bot-protocol/src/helper.ts has them.
const WORDS: [&str; 256] = [
    "able", "acid", "acorn", "actor", "agent", "album", "alley", "amber", "angle", "apple", "apron", "arrow",
    "atlas", "attic", "autumn", "avocado", "axis", "badge", "bagel", "baker", "bamboo", "banjo", "barn", "basil",
    "basket", "beach", "beacon", "beaver", "bench", "berry", "bicycle", "birch", "bison", "blanket", "blossom", "boat",
    "bonus", "book", "boot", "bottle", "boulder", "bowl", "branch", "brass", "bread", "brick", "bridge", "broom",
    "brush", "bubble", "bucket", "buffalo", "bugle", "bulb", "bundle", "butter", "button", "cabin", "cactus", "cake",
    "camel", "camera", "canal", "candle", "canoe", "canyon", "carbon", "cargo", "carpet", "carrot", "castle", "cedar",
    "cello", "chair", "chalk", "cherry", "chess", "chimney", "circle", "citrus", "clam", "cliff", "clock", "cloud",
    "clover", "cobalt", "cocoa", "coconut", "coffee", "comet", "compass", "copper", "coral", "corner", "cotton", "cougar",
    "cradle", "crane", "crater", "crayon", "cricket", "crown", "crystal", "cube", "cupboard", "curtain", "cushion", "cycle",
    "dahlia", "daisy", "dancer", "delta", "denim", "desert", "diamond", "diesel", "dinner", "dolphin", "domino", "donkey",
    "donut", "dragon", "drawer", "drum", "duck", "dune", "eagle", "easel", "echo", "eclipse", "elbow", "ember",
    "emerald", "engine", "envelope", "falcon", "fabric", "feather", "fender", "fennel", "fern", "ferry", "fiddle", "figure",
    "filter", "finch", "fiddler", "flag", "flame", "flask", "flint", "flower", "flute", "forest", "fossil", "fountain",
    "fox", "frame", "freckle", "frost", "fruit", "funnel", "galaxy", "gallery", "garden", "garlic", "garnet", "gazebo",
    "gecko", "geyser", "ginger", "giraffe", "glacier", "glider", "globe", "glove", "goat", "goblet", "gold", "gondola",
    "goose", "gopher", "grape", "gravel", "guitar", "gull", "hammer", "hammock", "harbor", "harp", "harvest", "hatch",
    "hazel", "heron", "hickory", "hill", "hinge", "hollow", "honey", "hood", "hoof", "hornet", "igloo", "island",
    "ivory", "jacket", "jaguar", "jasmine", "jelly", "jigsaw", "jungle", "kayak", "kettle", "kitten", "kiwi", "koala",
    "ladder", "lagoon", "lantern", "lemon", "lentil", "lily", "lime", "lizard", "lobster", "locket", "lotus", "magnet",
    "mango", "maple", "marble", "meadow", "melon", "meteor", "mitten", "monkey", "mosaic", "moss", "mountain", "muffin",
    "museum", "mustard", "napkin", "nectar", "needle", "nickel", "nutmeg", "oasis", "ocean", "olive", "onion", "orbit",
    "orchid", "otter", "owl", "oyster",
];

#[cfg(test)]
mod tests;
