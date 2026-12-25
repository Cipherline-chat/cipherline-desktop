//! Bot protocol v1, member side, in the host (task T9): the Next twin of Electron's
//! `apps/desktop/electron/app-crypto-service.ts`, on `cl_crypto::bot` (the Rust port proven against all 13 frozen
//! vector files upstream, see vendor/cl-crypto/src/bot/tests.rs). Same behaviour, same `[BOTP:<CODE>]` error text,
//! same renderer contract (`window.electronAPI.apps.*`; the shim forwards each member to `apps<Name>` here).
//!
//! What stays in the host and never crosses the bridge:
//!  - this device's identity seed and signed-prekey secrets (read from the vault per call);
//!  - every reply key (made here, put into the invocation here, kept here, used here);
//!  - the app ROOT KEY PINS (review H1): sealing and reply/post checks use the root this device pinned, never one the
//!    renderer or the server hands in. A changed root is refused until the user accepts the change;
//!  - the channel keys used for the drop box (read from the existing channel-key store).
//!
//! Invariants enforced here rather than trusted to callers: I9 (`#k=` / `#sk=` stripped from everything sealed to a
//! bot), I1(c) (`refuse_key_wrap`, called by the DM encrypt methods in bridge.rs), replay (reply
//! (interaction, jti) and `update` ordering, post (channel, jti) bound to one row id, self fan-out jti), and
//! everything is off until the renderer turns it on (`appsSetEnabled`), mirroring the server's BOTS_ENABLED.
use crate::channels;
use crate::identity;
use crate::vault::Vault;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use cl_crypto::bot::{self, BotError, BotResult, Code, MemoryReplayLedger, OpenPostArgs, SenderIdentity};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use zeroize::{Zeroize, Zeroizing};

const ROOT_PIN_PREFIX: &str = "bot_app_root_pin_";
const REPLY_KEY_TTL_MS: i64 = bot::INVOCATION_LEDGER_TTL_MS as i64;
const MAX_REPLY_KEYS: usize = 2000;
const MAX_APP_DEVICES: usize = 20_000;
const MAX_POST_JTIS: usize = 50_000;
/// Key-carrying DM contents that must never be wrapped for an app device (I1(c)).
const KEY_CONTENT_TYPES: [&str; 3] = ["channel_key", "call_key", "call_guest_key"];

/// Every bridge method this module answers (the shim's `apps` object, one to one).
pub const METHODS: &[&str] = &[
    "appsSetEnabled",
    "appsIsEnabled",
    "appsPinRoot",
    "appsAcceptRootChange",
    "appsCertifiedDeviceKeys",
    "appsNoteAppDevices",
    "appsSealInvocation",
    "appsBindInteraction",
    "appsDiscardPending",
    "appsOpenSelfFanout",
    "appsOpenReply",
    "appsMakeInboxKey",
    "appsVerifyInboxKey",
    "appsOpenPost",
    "appsRootFingerprint",
    "appsCreateSealedWebhookKey",
    "appsStripKeyFragments",
    "appsSealVoiceKey",
];

fn err(code: Code, msg: &str) -> BotError {
    BotError { code, msg: msg.to_string() }
}

struct ReplyKey {
    app_id: String,
    key: Zeroizing<String>,
    until: i64,
    last_update_iat: i64,
}

#[derive(Default)]
pub struct AppCrypto {
    enabled: bool,
    pending: HashMap<String, ReplyKey>,
    pending_order: VecDeque<String>,
    reply_keys: HashMap<String, ReplyKey>,
    reply_order: VecDeque<String>,
    reply_ledger: MemoryReplayLedger,
    self_ledger: MemoryReplayLedger,
    post_jtis: HashMap<String, String>,
    post_order: VecDeque<String>,
    app_devices: HashSet<String>,
    app_device_order: VecDeque<String>,
}

fn obj<'a>(v: &'a Value, what: &str) -> BotResult<&'a Map<String, Value>> {
    v.as_object().ok_or_else(|| err(Code::Malformed, &format!("{what} must be an object")))
}

fn str_of(v: Option<&Value>) -> &str {
    v.and_then(Value::as_str).unwrap_or_default()
}

fn ms(now: i64) -> u64 {
    now.max(0) as u64
}

fn channel_key(vault: &Vault, channel_id: &str, epoch: i64) -> Option<Zeroizing<Vec<u8>>> {
    if !bot::is_uuid(channel_id) {
        return None;
    }
    let b64 = channels::get_key_b64(vault, channel_id, epoch).or_else(|| channels::get_key_b64(vault, &channel_id.to_ascii_lowercase(), epoch))?;
    let b64 = Zeroizing::new(b64);
    B64.decode(b64.as_bytes()).ok().map(Zeroizing::new)
}

/// `Number.isSafeInteger(e) && e >= 0`
fn safe_epoch(v: Option<&Value>) -> Option<i64> {
    v.and_then(Value::as_u64).filter(|e| *e < (1u64 << 53)).map(|e| e as i64)
}

impl AppCrypto {
    pub fn is_enabled(&self) -> bool {
        self.enabled
    }

    pub fn set_enabled(&mut self, on: bool) {
        self.enabled = on;
        if !on {
            self.pending.clear();
            self.pending_order.clear();
            self.reply_keys.clear();
            self.reply_order.clear();
        }
    }

    fn gate(&self) -> BotResult<()> {
        if self.enabled {
            Ok(())
        } else {
            Err(err(Code::Unsupported, "apps are not enabled on this device"))
        }
    }

    // ── App root key pins (review H1) ────────────────────────────────────

    /// First use pins; the same key is "same"; a different key is "changed" and NOT pinned (loud warning).
    pub fn pin_root(&mut self, vault: &mut Vault, app_id: &str, root_pub_b64: &str) -> BotResult<Value> {
        self.gate()?;
        let id = bot::norm_id_str(app_id, "application_id")?;
        bot::b64decode_str(root_pub_b64, Some(32), "root_pub_b64")?;
        let offered = bot::app_root_fingerprint(root_pub_b64)?;
        let key = format!("{ROOT_PIN_PREFIX}{id}");
        match vault.get(&key).map(str::to_owned) {
            None => {
                vault.set(&key, root_pub_b64).map_err(|e| err(Code::Malformed, &e.to_string()))?;
                Ok(json!({ "status": "new", "pinned_root_b64": root_pub_b64, "fingerprint": offered, "offered_fingerprint": offered }))
            }
            Some(pinned) => Ok(json!({
                "status": if pinned == root_pub_b64 { "same" } else { "changed" },
                "fingerprint": bot::app_root_fingerprint(&pinned)?, "pinned_root_b64": pinned, "offered_fingerprint": offered,
            })),
        }
    }

    /// Only after the member saw the changed-root warning and chose to trust the new key.
    pub fn accept_root_change(&mut self, vault: &mut Vault, app_id: &str, root_pub_b64: &str) -> BotResult<Value> {
        self.gate()?;
        let id = bot::norm_id_str(app_id, "application_id")?;
        bot::b64decode_str(root_pub_b64, Some(32), "root_pub_b64")?;
        vault.set(&format!("{ROOT_PIN_PREFIX}{id}"), root_pub_b64).map_err(|e| err(Code::Malformed, &e.to_string()))?;
        Ok(json!({ "fingerprint": bot::app_root_fingerprint(root_pub_b64)? }))
    }

    fn pinned_root(vault: &Vault, app_id: &str) -> BotResult<String> {
        let id = bot::norm_id_str(app_id, "application_id")?;
        vault.get(&format!("{ROOT_PIN_PREFIX}{id}")).map(str::to_owned).ok_or_else(|| err(Code::ContextMismatch, "no pinned root key for this app: call pinRoot first"))
    }

    /// Identity keys of the app's devices certified by the PINNED root; remembers them as app devices (I1(c)).
    pub fn certified_keys(&mut self, vault: &Vault, app_id: &str, devices: &Value) -> BotResult<Value> {
        self.gate()?;
        let devices = devices.as_array().ok_or_else(|| err(Code::Malformed, "devices must be an array"))?;
        self.note_app_devices(devices.iter().map(|d| d.get("device_id")));
        Ok(bot::certified_device_keys(app_id, &Self::pinned_root(vault, app_id)?, devices))
    }

    // ── I1(c): never wrap a key for an app device ────────────────────────

    pub fn note_app_devices<'a>(&mut self, ids: impl Iterator<Item = Option<&'a Value>>) {
        for id in ids.filter_map(|v| v.and_then(Value::as_str)).filter(|s| bot::is_uuid(s)) {
            let id = id.to_ascii_lowercase();
            if self.app_devices.contains(&id) {
                continue;
            }
            if self.app_devices.len() >= MAX_APP_DEVICES {
                if let Some(old) = self.app_device_order.pop_front() {
                    self.app_devices.remove(&old);
                }
            }
            self.app_device_order.push_back(id.clone());
            self.app_devices.insert(id);
        }
    }

    pub fn is_app_device(&self, id: &str) -> bool {
        self.app_devices.contains(&id.to_lowercase())
    }

    /// Called by the DM encrypt methods before wrapping: returns (indices allowed, device ids refused). A channel or
    /// call key (or anything carrying `key_b64` / `keys`) is never wrapped for a known app device. Works whether or
    /// not apps are enabled (a defence must not depend on a feature flag). Unparseable content fails closed.
    pub fn refuse_key_wrap(&self, content_json: &str, device_ids: &[&str]) -> (Vec<usize>, Vec<String>) {
        let all: Vec<usize> = (0..device_ids.len()).collect();
        if self.app_devices.is_empty() || !device_ids.iter().any(|d| self.is_app_device(d)) {
            return (all, Vec::new());
        }
        let carries_key = match serde_json::from_str::<Value>(content_json) {
            Ok(Value::Object(c)) => {
                let t = match c.get("type") {
                    Some(Value::String(s)) => s.clone(),
                    Some(v) => v.to_string(),
                    None => "undefined".into(),
                };
                KEY_CONTENT_TYPES.contains(&t.as_str()) || c.contains_key("key_b64") || c.contains_key("keys")
            }
            Ok(_) => false,
            Err(_) => true,
        };
        if !carries_key {
            return (all, Vec::new());
        }
        let allowed = all.into_iter().filter(|i| !self.is_app_device(device_ids[*i])).collect();
        let refused = device_ids.iter().filter(|d| self.is_app_device(d)).map(|d| d.to_string()).collect();
        (allowed, refused)
    }

    // ── Invocation (member -> bot, member -> own devices) ────────────────

    pub fn seal_invocation(&mut self, vault: &Vault, now: i64, req: &Value) -> BotResult<Value> {
        self.gate()?;
        let r = obj(req, "request")?;
        let app_id = bot::norm_id(r.get("application_id"), "application_id")?;
        let ctx = r.get("ctx").unwrap_or(&Value::Null);
        obj(ctx, "ctx")?;
        if bot::norm_id(ctx.get("application_id"), "ctx.application_id")? != app_id {
            return Err(err(Code::ContextMismatch, "ctx is for another app"));
        }
        // Spec 20.4: the voice-key kind is `seal_voice_key`'s alone, so renderer content can never be labelled as a key.
        if ctx.get("kind").and_then(Value::as_str) == Some("voice_key") {
            return Err(err(Code::Malformed, "voice_key is sealed only by sealVoiceKey"));
        }
        let plain_in = obj(r.get("plain").unwrap_or(&Value::Null), "plain")?;
        let (Some(bot_devices), Some(own_devices)) = (r.get("bot_devices").and_then(Value::as_array), r.get("own_devices").and_then(Value::as_array)) else {
            return Err(err(Code::Malformed, "device lists must be arrays"));
        };
        let root = Self::pinned_root(vault, &app_id)?;
        self.note_app_devices(bot_devices.iter().map(|d| d.get("device_id")));

        // I9: strip key fragments from everything the member typed or shared, before the host adds its own fields.
        let mut rest = plain_in.clone();
        rest.shift_remove("reply_key_b64");
        rest.shift_remove("channel_inbox");
        let (stripped, removed) = bot::strip_key_fragments(&Value::Object(rest));
        let reply_key = Zeroizing::new(bot::new_reply_key_b64());
        let mut plain = stripped.as_object().cloned().unwrap_or_default();
        plain.insert("reply_key_b64".into(), json!(reply_key.as_str()));
        if let Some(inbox) = r.get("inbox").filter(|v| !v.is_null()) {
            let channel_id = str_of(ctx.get("channel_id"));
            let epoch = safe_epoch(inbox.get("epoch")).ok_or_else(|| err(Code::Malformed, "epoch must be a non-negative integer"))?;
            let k = channel_key(vault, channel_id, epoch).ok_or_else(|| err(Code::ContextMismatch, "no channel key held for the invoking channel epoch"))?;
            plain.insert("channel_inbox".into(), bot::make_inbox_key(&k, channel_id, str_of(inbox.get("scope")), inbox.get("epoch"))?);
        }
        let plain = Value::Object(plain);

        let sk = identity::identity_signing_key(vault).map_err(|_| err(Code::Malformed, "device identity key not initialized"))?;
        let seed = Zeroizing::new(sk.to_bytes());
        let device_id = str_of(r.get("device_id"));
        let sender = SenderIdentity { user_id: str_of(r.get("user_id")), device_id, identity_seed: seed.as_ref() };
        let (sealed, skipped, binding) = bot::seal_to_bot_devices(&plain, ctx, bot_devices, &root, &sender)?;
        let me = bot::norm_id_str(device_id, "device_id")?;
        let mut self_fanout = Vec::new();
        let mut self_skipped = Vec::new();
        for d in own_devices {
            let Some(did) = d.get("device_id").and_then(Value::as_str) else { continue };
            if did.to_lowercase() == me {
                continue;
            }
            match bot::seal_to_self(&plain, ctx, d, &sender, Some(&binding)) {
                Ok(e) => self_fanout.push(e),
                Err(_) => self_skipped.push(json!(did)),
            }
        }
        self.prune(now);
        self.pending.insert(binding.jti.clone(), ReplyKey { app_id, key: reply_key, until: now + REPLY_KEY_TTL_MS, last_update_iat: -1 });
        self.pending_order.push_back(binding.jti.clone());
        Ok(json!({ "sealed": sealed, "skipped": skipped, "self_fanout": self_fanout, "self_skipped": self_skipped, "stripped": removed, "pending_id": binding.jti }))
    }

    // ── Voice send key (spec section 20, speak-only voice bots) ──────────

    /// Seal a bot's VOICE SEND KEY for a Calls-channel call (the narrow I1 exception, spec 20.6). The renderer names
    /// the channel, epoch and bot; it hands in NO key. The host reads its own channel key K for that epoch, derives the
    /// room key G and from it B = HKDF(G, "cipherline/voice-bot-send/v1/ch:<channel>/<epoch>/<bot>"), and seals only B,
    /// only as a `voice_send_key`, only to devices certified by the app root this device pinned. G and B never cross
    /// the bridge; only the public key check does.
    pub fn seal_voice_key(&mut self, vault: &Vault, req: &Value) -> BotResult<Value> {
        self.gate()?;
        let r = obj(req, "request")?;
        let app_id = bot::norm_id(r.get("application_id"), "application_id")?;
        let channel_id = bot::norm_id(r.get("channel_id"), "channel_id")?;
        let Some(bot_devices) = r.get("bot_devices").and_then(Value::as_array) else {
            return Err(err(Code::Malformed, "bot_devices must be an array"));
        };
        let epoch = safe_epoch(r.get("epoch")).filter(|e| *e >= 1).ok_or_else(|| err(Code::Malformed, "voice epoch must be a positive integer"))?;
        let root = Self::pinned_root(vault, &app_id)?;
        self.note_app_devices(bot_devices.iter().map(|d| d.get("device_id")));
        let k = channel_key(vault, &channel_id, epoch).ok_or_else(|| err(Code::ContextMismatch, "no channel key held for that epoch"))?;
        let g = Zeroizing::new(bot::derive_calls_room_key(&k, &channel_id, epoch as u64)?);
        let sk = identity::identity_signing_key(vault).map_err(|_| err(Code::Malformed, "device identity key not initialized"))?;
        let seed = Zeroizing::new(sk.to_bytes());
        let sender = SenderIdentity { user_id: str_of(r.get("user_id")), device_id: str_of(r.get("device_id")), identity_seed: seed.as_ref() };
        let ctx = json!({ "application_id": app_id, "guild_id": bot::norm_id(r.get("guild_id"), "guild_id")?, "channel_id": channel_id });
        let out = bot::seal_voice_send_key(g.as_ref(), &channel_id, epoch as u64, str_of(r.get("bot_user_id")), &ctx, bot_devices, &root, &sender)?;
        Ok(json!({ "sealed": out.sealed, "skipped": out.skipped, "key_check_b64": out.key_check_b64, "epoch": epoch }))
    }

    /// POST /v1/interactions answered with the interaction id: the reply key now belongs to it.
    pub fn bind_interaction(&mut self, now: i64, pending_id: &str, interaction_id: &str) -> BotResult<()> {
        self.gate()?;
        let p = self.pending.remove(pending_id).ok_or_else(|| err(Code::ContextMismatch, "unknown or expired invocation"))?;
        let id = bot::norm_id_str(interaction_id, "interaction_id")?;
        if self.reply_keys.contains_key(&id) {
            return Err(err(Code::ContextMismatch, "interaction id already bound"));
        }
        self.reply_keys.insert(id.clone(), ReplyKey { until: now + REPLY_KEY_TTL_MS, last_update_iat: -1, ..p });
        self.reply_order.push_back(id);
        Ok(())
    }

    /// The sealing failed to send: forget the reply key.
    pub fn discard_pending(&mut self, pending_id: &str) {
        self.pending.remove(pending_id);
    }

    /// Open this account's self fan-out copy of an invocation made on another of its devices, so this device can
    /// show the ephemeral replies too. Returns the invocation without its reply key (kept here).
    pub fn open_self_fanout(&mut self, vault: &Vault, now: i64, req: &Value) -> BotResult<Value> {
        self.gate()?;
        let r = obj(req, "request")?;
        let interaction_id = bot::norm_id(r.get("interaction_id"), "interaction_id")?;
        let secrets = identity::spk_candidates(vault);
        if secrets.is_empty() {
            return Err(err(Code::Malformed, "no signed prekey held"));
        }
        let ctx = r.get("ctx").unwrap_or(&Value::Null);
        let env = r.get("envelope").unwrap_or(&Value::Null);
        let mut last = err(Code::AuthFailed, "no signed prekey opens this envelope");
        for (_, secret) in &secrets {
            let opened = bot::open_from_self(env, str_of(r.get("user_id")), ctx, str_of(r.get("device_id")), secret.as_ref(), str_of(r.get("sibling_identity_pub_b64")), ms(now), None);
            match opened {
                Ok(o) => {
                    if !self.self_ledger.check_and_record(&o.binding.jti, ms(now) + bot::INVOCATION_LEDGER_TTL_MS, ms(now)) {
                        return Err(err(Code::ContextMismatch, "self fan-out replayed"));
                    }
                    let mut payload = o.payload;
                    if let Some(Value::String(rk)) = payload.shift_remove("reply_key_b64") {
                        let rk = Zeroizing::new(rk);
                        bot::b64decode_str(&rk, Some(32), "reply_key_b64")?;
                        let app_id = bot::norm_id(ctx.get("application_id"), "application_id")?;
                        if !self.reply_keys.contains_key(&interaction_id) {
                            self.prune(now);
                            self.reply_keys.insert(interaction_id.clone(), ReplyKey { app_id, key: rk, until: now + REPLY_KEY_TTL_MS, last_update_iat: -1 });
                            self.reply_order.push_back(interaction_id.clone());
                        }
                    }
                    return Ok(json!({ "payload": payload }));
                }
                // Only a wrong prekey (AEAD failure) is something another retained prekey could fix.
                Err(e) if e.code == Code::AuthFailed => last = e,
                Err(e) => return Err(e),
            }
        }
        Err(last)
    }

    // ── Replies (bot -> invoker) ─────────────────────────────────────────

    pub fn open_reply(&mut self, vault: &Vault, now: i64, req: &Value) -> BotResult<Value> {
        self.gate()?;
        let r = obj(req, "request")?;
        let interaction_id = bot::norm_id(r.get("interaction_id"), "interaction_id")?;
        let app_id = bot::norm_id(r.get("application_id"), "application_id")?;
        let key = {
            let k = self.reply_keys.get(&interaction_id).filter(|k| k.until > now && !k.key.is_empty()).ok_or_else(|| err(Code::Stale, "no reply key for this interaction on this device"))?;
            if k.app_id != app_id {
                return Err(err(Code::ContextMismatch, "reply names another app than the one invoked"));
            }
            k.key.clone()
        };
        let keys = self.certified_keys(vault, &app_id, r.get("bot_devices").unwrap_or(&Value::Null))?;
        let kind = str_of(r.get("kind"));
        let (body, binding) = bot::open_reply(r.get("envelope").unwrap_or(&Value::Null), &interaction_id, kind, &key, &keys["keys"], ms(now), Some(bot::DEFAULT_MAX_AGE_MS))?;
        if !self.reply_ledger.check_and_record(&format!("{interaction_id}|{}", binding.jti), ms(now) + bot::INVOCATION_LEDGER_TTL_MS, ms(now)) {
            return Err(err(Code::ContextMismatch, "reply replayed"));
        }
        if kind == "update" {
            if let Some(k) = self.reply_keys.get_mut(&interaction_id) {
                if binding.iat as i64 <= k.last_update_iat {
                    return Err(err(Code::Stale, "update is not newer than the last one applied"));
                }
                k.last_update_iat = binding.iat as i64;
            }
        }
        Ok(json!({ "body": body, "iat": binding.iat }))
    }

    // ── Drop box ─────────────────────────────────────────────────────────

    /// What the device that mints an epoch publishes beside key_hash (contract 8.2).
    pub fn make_inbox_key(&self, vault: &Vault, channel_id: &str, scope: &str, epoch: &Value) -> BotResult<Value> {
        self.gate()?;
        let e = safe_epoch(Some(epoch)).ok_or_else(|| err(Code::Malformed, "epoch must be a non-negative integer"))?;
        let k = channel_key(vault, channel_id, e).ok_or_else(|| err(Code::ContextMismatch, "no channel key held for this epoch"))?;
        bot::make_inbox_key(&k, channel_id, scope, Some(epoch))
    }

    /// null when this device holds no key for that epoch (nothing to compare).
    pub fn verify_inbox_key(&self, vault: &Vault, published: &Value) -> BotResult<Value> {
        self.gate()?;
        let p = obj(published, "published")?;
        let cid = str_of(p.get("channel_id"));
        let Some(epoch) = safe_epoch(p.get("epoch")).filter(|_| bot::is_uuid(cid)) else { return Ok(json!(false)) };
        Ok(match channel_key(vault, cid, epoch) {
            None => Value::Null,
            Some(k) => json!(bot::verify_inbox_key(&k, published)),
        })
    }

    // ── Posts (bot / webhook -> channel) ─────────────────────────────────

    pub fn open_post(&mut self, vault: &Vault, req: &Value) -> BotResult<Value> {
        self.gate()?;
        let r = obj(req, "request")?;
        let row_id = bot::norm_id(r.get("message_id"), "message_id")?;
        let env = r.get("envelope").unwrap_or(&Value::Null);
        obj(env, "envelope")?;
        let signer = obj(env.get("signer").unwrap_or(&Value::Null), "signer")?;
        let signer_pub: String = match signer.get("kind").and_then(Value::as_str) {
            Some("app") => {
                let keys = self.certified_keys(vault, str_of(signer.get("id")), r.get("bot_devices").unwrap_or(&json!([])))?;
                let d = signer.get("device_id").and_then(Value::as_str).map(str::to_lowercase);
                d.and_then(|d| keys["keys"].get(&d).and_then(Value::as_str).map(str::to_owned))
                    .ok_or_else(|| err(Code::BadSignature, "post from a device the pinned root key does not certify"))?
            }
            Some("webhook") => r.get("webhook_pub_b64").and_then(Value::as_str).map(str::to_owned).ok_or_else(|| err(Code::BadSignature, "no pinned webhook key"))?,
            _ => return Err(err(Code::Malformed, "signer.kind")),
        };
        let epoch = safe_epoch(env.get("epoch")).ok_or_else(|| err(Code::Malformed, "epoch"))?;
        let channel_id = str_of(r.get("channel_id"));
        let k = channel_key(vault, channel_id, epoch).ok_or_else(|| err(Code::InboxMismatch, "no channel key held for the post epoch"))?;
        let declared = r.get("declared").filter(|d| !d.is_null());
        let edit_of = match r.get("edit_of") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => Some(s.as_str()),
            Some(_) => return Err(err(Code::Malformed, "editOf is not a UUID")),
        };
        let min_epoch = r.get("min_epoch").and_then(Value::as_u64).ok_or_else(|| err(Code::Malformed, "min_epoch"))?;
        let o = bot::open_post(&OpenPostArgs {
            envelope: env,
            channel_id,
            expected_scope: str_of(r.get("expected_scope")),
            min_epoch,
            channel_key: &k,
            signer_pub_b64: &signer_pub,
            declared,
            edit_of,
            delivered_commitment_b64: r.get("delivered_commitment_b64").and_then(Value::as_str),
        })?;
        let ledger_key = format!("{}|{}", bot::norm_id_str(channel_id, "channel_id")?, o.binding.jti);
        let seen_row = self.post_jtis.get(&ledger_key).cloned();
        if seen_row.as_ref().is_some_and(|s| *s != row_id) {
            return Err(err(Code::ContextMismatch, "post replayed under another message id"));
        }
        if let (Some(_), Some(prev)) = (edit_of, r.get("previous_iat").and_then(Value::as_f64)) {
            if o.binding.iat as f64 <= prev {
                return Err(err(Code::Stale, "edit is not newer than the version it replaces"));
            }
        }
        if seen_row.is_none() {
            if self.post_jtis.len() >= MAX_POST_JTIS {
                if let Some(old) = self.post_order.pop_front() {
                    self.post_jtis.remove(&old);
                }
            }
            self.post_order.push_back(ledger_key.clone());
            self.post_jtis.insert(ledger_key, row_id);
        }
        let reconciled = bot::reconcile_declared(&o.body, declared)?;
        Ok(json!({ "body": o.body, "franking": o.franking, "signer": o.signer.to_value(), "iat": o.binding.iat, "reconciled": reconciled }))
    }

    fn prune(&mut self, now: i64) {
        self.pending.retain(|_, v| v.until > now);
        self.reply_keys.retain(|_, v| v.until > now);
        let (pending, replies) = (&self.pending, &self.reply_keys);
        self.pending_order.retain(|k| pending.contains_key(k));
        self.reply_order.retain(|k| replies.contains_key(k));
        while self.pending.len() >= MAX_REPLY_KEYS {
            let Some(k) = self.pending_order.pop_front() else { break };
            self.pending.remove(&k);
        }
        while self.reply_keys.len() >= MAX_REPLY_KEYS {
            let Some(k) = self.reply_order.pop_front() else { break };
            self.reply_keys.remove(&k);
        }
    }

    /// The bridge entry point for every `apps*` method. None = not an apps method.
    pub fn call(&mut self, vault: &mut Vault, now: i64, method: &str, args: &[Value]) -> Option<Result<Value, String>> {
        if !METHODS.contains(&method) {
            return None;
        }
        let a = |i: usize| args.get(i).unwrap_or(&Value::Null);
        let sa = |i: usize| a(i).as_str().unwrap_or_default();
        let r: BotResult<Value> = match method {
            "appsSetEnabled" => {
                self.set_enabled(a(0) == &Value::Bool(true));
                Ok(json!(self.enabled))
            }
            "appsIsEnabled" => Ok(json!(self.enabled)),
            "appsPinRoot" => self.pin_root(vault, sa(0), sa(1)),
            "appsAcceptRootChange" => self.accept_root_change(vault, sa(0), sa(1)),
            "appsCertifiedDeviceKeys" => self.certified_keys(vault, sa(0), a(1)),
            "appsNoteAppDevices" => {
                if self.enabled {
                    if let Some(ids) = a(0).as_array() {
                        self.note_app_devices(ids.iter().map(Some));
                    }
                }
                Ok(Value::Null)
            }
            "appsSealInvocation" => self.seal_invocation(vault, now, a(0)),
            "appsSealVoiceKey" => self.seal_voice_key(vault, a(0)),
            "appsBindInteraction" => self.bind_interaction(now, sa(0), sa(1)).map(|_| Value::Null),
            "appsDiscardPending" => {
                self.discard_pending(sa(0));
                Ok(Value::Null)
            }
            "appsOpenSelfFanout" => self.open_self_fanout(vault, now, a(0)),
            "appsOpenReply" => self.open_reply(vault, now, a(0)),
            "appsMakeInboxKey" => self.make_inbox_key(vault, sa(0), sa(1), a(2)),
            "appsVerifyInboxKey" => self.verify_inbox_key(vault, a(0)),
            "appsOpenPost" => self.open_post(vault, a(0)),
            "appsRootFingerprint" => self.gate().and_then(|_| bot::app_root_fingerprint(sa(0))).map(Value::String),
            "appsCreateSealedWebhookKey" => self.gate().and_then(|_| bot::create_sealed_webhook_key()).map(|(mut seed, signing_pub_b64, fragment)| {
                seed.zeroize();
                json!({ "signing_pub_b64": signing_pub_b64, "fragment": fragment })
            }),
            // Not gated (as in Electron): it only takes keys out, and every answer to a mini-app goes through it.
            "appsStripKeyFragments" => {
                let (value, removed) = bot::strip_key_fragments(a(0));
                Ok(json!({ "value": value, "removed": removed }))
            }
            _ => unreachable!("METHODS lists every arm"),
        };
        Some(r.map_err(|e| e.to_string()))
    }
}

#[cfg(test)]
mod tests {
    //! Self-contained (the frozen vectors are proven upstream and in the vendored crate; this host's test-vectors/
    //! folder is not committed). Keys are SHA-256 of public labels, as in the vector fixtures.
    use super::*;
    use cl_crypto::bot::b64encode;
    use ed25519_dalek::{Signer, SigningKey};
    use sha2::{Digest, Sha256};

    const APP: &str = "0b0a0000-0000-4000-8000-00000000a001";
    const CHANNEL: &str = "c4a10000-0000-4000-8000-00000000c0c1";
    const ME_USER: &str = "0e3b0000-0000-4000-8000-0000000000e1";
    const ME_DEV: &str = "de510000-0000-4000-8000-0000000000d1";
    const BOT_DEV: &str = "b07d0000-0000-4000-8000-0000000000b1";
    const IID: &str = "1a7e0000-0000-4000-8000-0000000000f1";

    fn seed(label: &str) -> [u8; 32] {
        Sha256::digest(format!("cipherline-bot-protocol-v1-vector:{label}").as_bytes()).into()
    }

    fn now() -> i64 {
        crate::bridge::now_ms()
    }

    struct BotDev {
        identity: [u8; 32],
        prekey: [u8; 32],
        bundle: Value,
    }

    fn bot_device(root: &[u8; 32], label: &str) -> BotDev {
        let identity = seed(&format!("{label}/identity"));
        let prekey = seed(&format!("{label}/prekey"));
        let prekey_pub = bot::x25519_public(&prekey).unwrap();
        let sk = SigningKey::from_bytes(&identity);
        let bundle = json!({
            "device_id": BOT_DEV, "identity_pub_b64": b64encode(sk.verifying_key().as_bytes()),
            "prekey_pub_b64": b64encode(&prekey_pub), "prekey_sig_b64": b64encode(&sk.sign(&prekey_pub).to_bytes()),
        });
        let bundle = bot::certify_bot_device(root, APP, &bundle, 1_700_000_000).unwrap();
        BotDev { identity, prekey, bundle }
    }

    fn root_pub(root: &[u8; 32]) -> String {
        b64encode(&bot::ed25519_public(root).unwrap())
    }

    fn vault_with_identity() -> Vault {
        let mut v = Vault::in_memory([9; 32]);
        identity::ensure_identity(&mut v, None, now()).unwrap();
        v
    }

    #[test]
    fn keys_are_stripped_with_bots_off() {
        let mut off = AppCrypto::default();
        let out = off.call(&mut vault_with_identity(), now(), "appsStripKeyFragments", &[json!({ "a": "https://cipherline.chat/invite/x#k=SECRET" })]);
        let out = out.unwrap().expect("works with bots off");
        assert!(!off.is_enabled() && !out.to_string().contains("SECRET"), "{out}");
    }

    fn enabled() -> AppCrypto {
        let mut a = AppCrypto::default();
        a.set_enabled(true);
        a
    }

    #[test]
    fn the_shim_apps_object_forwards_exactly_these_methods() {
        let shim = include_str!("../shim/electron-api.js");
        for m in METHODS {
            assert!(shim.contains(&format!("call('{m}'")), "shim does not forward {m}");
        }
        assert_eq!(shim.matches("call('apps").count(), METHODS.len(), "shim forwards an apps method the host does not answer");
    }

    #[test]
    fn everything_is_off_until_enabled_and_errors_keep_the_botp_prefix() {
        let mut a = AppCrypto::default();
        let mut v = Vault::in_memory([1; 32]);
        for m in METHODS.iter().filter(|m| !matches!(**m, "appsSetEnabled" | "appsIsEnabled" | "appsNoteAppDevices" | "appsDiscardPending" | "appsStripKeyFragments")) {
            let e = a.call(&mut v, 0, m, &[]).unwrap().unwrap_err();
            assert!(e.starts_with("[BOTP:UNSUPPORTED]"), "{m}: {e}");
        }
        assert_eq!(a.call(&mut v, 0, "appsSetEnabled", &[json!(true)]).unwrap().unwrap(), json!(true));
        assert!(a.call(&mut v, 0, "appsRootFingerprint", &[json!("x")]).unwrap().unwrap_err().starts_with("[BOTP:MALFORMED]"));
        assert!(a.call(&mut v, 0, "notAnAppsMethod", &[]).is_none());
        // Turning apps off drops every reply key.
        assert_eq!(a.call(&mut v, 0, "appsSetEnabled", &[json!("yes")]).unwrap().unwrap(), json!(false));
    }

    #[test]
    fn root_pins_new_same_changed_and_accept() {
        let root = seed("app-root-key");
        let other = seed("server-made-root");
        let dev = bot_device(&root, "bot-device-1");
        let mut a = enabled();
        let mut v = Vault::in_memory([1; 32]);
        assert_eq!(a.pin_root(&mut v, APP, &root_pub(&root)).unwrap()["status"], "new");
        assert_eq!(a.pin_root(&mut v, APP, &root_pub(&root)).unwrap()["status"], "same");
        let c = a.pin_root(&mut v, APP, &root_pub(&other)).unwrap();
        assert_eq!(c["status"], "changed");
        assert_eq!(c["pinned_root_b64"], root_pub(&root), "a changed root is not re-pinned");
        assert_eq!(a.certified_keys(&v, APP, &json!([dev.bundle])).unwrap()["keys"].as_object().unwrap().len(), 1);
        a.accept_root_change(&mut v, APP, &root_pub(&other)).unwrap();
        assert_eq!(a.certified_keys(&v, APP, &json!([dev.bundle])).unwrap()["keys"].as_object().unwrap().len(), 0, "the old root's devices are no longer trusted");
    }

    #[test]
    fn invocation_strips_k_seals_to_the_bot_and_the_reply_opens_once() {
        let root = seed("app-root-key");
        let dev = bot_device(&root, "bot-device-1");
        let mut a = enabled();
        let mut v = vault_with_identity();
        a.pin_root(&mut v, APP, &root_pub(&root)).unwrap();
        // A channel key so the invocation carries the drop-box key.
        channels::set_key(&mut v, CHANNEL, 3, &b64encode(&seed("channel-key")), "2099-01-01T00:00:00.000Z", None).unwrap();
        let ctx = json!({ "application_id": APP, "guild_id": null, "channel_id": CHANNEL, "kind": 2 });
        let req = json!({
            "application_id": APP, "ctx": ctx, "user_id": ME_USER, "device_id": ME_DEV, "own_devices": [],
            "plain": { "v": 1, "type": 2, "data": { "name": "echo", "options": [{ "value": "see https://x.test/f#k=SECRET" }] }, "reply_key_b64": "forged" },
            "bot_devices": [dev.bundle], "inbox": { "scope": "channel", "epoch": 3 },
        });
        let t = now();
        let out = a.call(&mut v, t, "appsSealInvocation", &[req]).unwrap().unwrap();
        assert_eq!(out["stripped"], 1);
        assert_eq!(out["sealed"].as_array().unwrap().len(), 1);
        assert!(a.is_app_device(BOT_DEV));
        // The bot opens it: the #k= is gone, the reply key is the host's, and the drop-box key matches the channel.
        let opened = bot::open_to_bot(&out["sealed"][0], &ctx, BOT_DEV, &dev.prekey, t as u64, None).unwrap();
        assert!(!bot::canonical_json(&Value::Object(opened.payload.clone())).contains("SECRET"));
        let rk = opened.payload["reply_key_b64"].as_str().unwrap().to_owned();
        assert_ne!(rk, "forged");
        assert_eq!(a.call(&mut v, t, "appsVerifyInboxKey", &[opened.payload["channel_inbox"].clone()]).unwrap().unwrap(), json!(true));
        // A reply before binding has no key; after binding it opens once and a replay is refused.
        let reply = bot::seal_reply(&json!({ "content": "hi" }), IID, "message", &rk, BOT_DEV, &dev.identity).unwrap();
        let open_req = json!({ "application_id": APP, "envelope": reply, "interaction_id": IID, "kind": "message", "bot_devices": [dev.bundle] });
        assert!(a.call(&mut v, t, "appsOpenReply", std::slice::from_ref(&open_req)).unwrap().unwrap_err().starts_with("[BOTP:STALE]"));
        a.call(&mut v, t, "appsBindInteraction", &[out["pending_id"].clone(), json!(IID)]).unwrap().unwrap();
        let got = a.call(&mut v, now(), "appsOpenReply", std::slice::from_ref(&open_req)).unwrap().unwrap();
        assert_eq!(got["body"]["content"], "hi");
        assert!(a.call(&mut v, now(), "appsOpenReply", &[open_req]).unwrap().unwrap_err().starts_with("[BOTP:CONTEXT_MISMATCH]"));
        // A reply signed by a device the pinned root never certified is refused.
        let rogue = bot_device(&seed("server-made-root"), "rogue");
        let forged = bot::seal_reply(&json!({ "content": "x" }), IID, "message", &rk, BOT_DEV, &rogue.identity).unwrap();
        let e = a.call(&mut v, now(), "appsOpenReply", &[json!({ "application_id": APP, "envelope": forged, "interaction_id": IID, "kind": "message", "bot_devices": [rogue.bundle] })]);
        assert!(e.unwrap().unwrap_err().starts_with("[BOTP:BAD_SIGNATURE]"));
    }

    #[test]
    fn i1c_refuses_a_channel_key_for_an_app_device_even_when_apps_are_off() {
        let mut a = enabled();
        a.note_app_devices([json!(BOT_DEV)].iter().map(Some));
        a.set_enabled(false);
        let ids = [ME_DEV, BOT_DEV];
        let (allowed, refused) = a.refuse_key_wrap(r#"{"type":"channel_key","key_b64":"x"}"#, &ids);
        assert_eq!(allowed, vec![0]);
        assert_eq!(refused, vec![BOT_DEV.to_string()]);
        assert_eq!(a.refuse_key_wrap(r#"{"type":"text","text":"hi"}"#, &ids).0, vec![0, 1]);
        assert_eq!(a.refuse_key_wrap("not json", &ids).0, vec![0], "unparseable content fails closed");
        assert_eq!(a.refuse_key_wrap(r#"{"type":"call_key"}"#, &[ME_DEV]).0, vec![0]);
    }

    #[test]
    fn webhook_posts_open_through_the_channel_key_store_and_replays_under_another_row_are_refused() {
        let mut v = Vault::in_memory([3; 32]);
        let k = seed("restricted-channel-key-epoch-3");
        channels::set_key(&mut v, CHANNEL, 3, &b64encode(&k), "2099-01-01T00:00:00.000Z", None).unwrap();
        let mut a = enabled();
        let inbox = a.make_inbox_key(&v, CHANNEL, "channel", &json!(3)).unwrap();
        let wh_seed = seed("webhook-key");
        let signer = json!({ "kind": "webhook", "id": "e6b00000-0000-4000-8000-0000000000e9" });
        let body = json!({ "content": "build passed" });
        let sealed = bot::seal_post(&body, CHANNEL, &inbox, None, &signer, &wh_seed, None, true).unwrap();
        let mut req = json!({
            "message_id": "3e550000-0000-4000-8000-000000000301", "envelope": sealed["sealed_post"], "channel_id": CHANNEL,
            "expected_scope": "channel", "min_epoch": 0, "declared": null, "edit_of": null,
            "delivered_commitment_b64": sealed["franking_commitment_b64"], "webhook_pub_b64": b64encode(&bot::ed25519_public(&wh_seed).unwrap()),
        });
        let got = a.call(&mut v, 0, "appsOpenPost", std::slice::from_ref(&req)).unwrap().unwrap();
        assert_eq!(got["body"], body);
        assert_eq!(got["franking"], "ok");
        assert!(a.call(&mut v, 0, "appsOpenPost", std::slice::from_ref(&req)).unwrap().is_ok(), "the same row again is fine");
        req["message_id"] = json!("3e550000-0000-4000-8000-000000000302");
        assert!(a.call(&mut v, 0, "appsOpenPost", std::slice::from_ref(&req)).unwrap().unwrap_err().starts_with("[BOTP:CONTEXT_MISMATCH]"));
        // Without the channel key for that epoch: INBOX_MISMATCH, never a silent open.
        let mut v2 = Vault::in_memory([4; 32]);
        assert!(a.call(&mut v2, 0, "appsOpenPost", &[req]).unwrap().unwrap_err().starts_with("[BOTP:INBOX_MISMATCH]"));
    }
    const BOT_USER: &str = "b0700000-0000-4000-8000-0000000000a1";

    #[test]
    fn voice_key_is_derived_in_the_host_sealed_only_to_the_certified_bot_and_never_returned() {
        let root = seed("app-root-key");
        let dev = bot_device(&root, "bot-device-1");
        let mut a = enabled();
        let mut v = vault_with_identity();
        a.pin_root(&mut v, APP, &root_pub(&root)).unwrap();
        let k = seed("calls-channel-key");
        channels::set_key(&mut v, CHANNEL, 5, &b64encode(&k), "2099-01-01T00:00:00.000Z", None).unwrap();
        let guild = "6e1d0000-0000-4000-8000-00000000c001";
        let req = json!({ "application_id": APP, "guild_id": guild, "channel_id": CHANNEL, "epoch": 5, "bot_user_id": BOT_USER, "bot_devices": [dev.bundle], "user_id": ME_USER, "device_id": ME_DEV });
        let t = now();
        let out = a.call(&mut v, t, "appsSealVoiceKey", std::slice::from_ref(&req)).unwrap().unwrap();
        assert_eq!(out["epoch"], 5);
        assert_eq!(out["sealed"].as_array().unwrap().len(), 1);
        assert!(a.is_app_device(BOT_DEV), "the bot device is noted so I1(c) refuses channel keys for it");

        let g = bot::derive_calls_room_key(&k, CHANNEL, 5).unwrap();
        let b = bot::derive_bot_send_key(&g, CHANNEL, 5, BOT_USER).unwrap();
        assert_eq!(out["key_check_b64"], bot::voice_key_check(&b).unwrap());
        let ctx = json!({ "application_id": APP, "guild_id": guild, "channel_id": CHANNEL });
        let opened = bot::open_voice_send_key(&out["sealed"][0], &ctx, BOT_DEV, &dev.prekey, BOT_USER, t as u64, None).unwrap();
        assert_eq!(opened.key, b);
        assert_eq!(opened.scope, format!("ch:{CHANNEL}"));
        assert_eq!(opened.sender_user_id, ME_USER);
        // Another bot user id cannot use it; as a slash command it does not authenticate.
        let e = bot::open_voice_send_key(&out["sealed"][0], &ctx, BOT_DEV, &dev.prekey, "b0700000-0000-4000-8000-0000000000a2", t as u64, None).err().unwrap();
        assert_eq!(e.code, Code::ContextMismatch);
        let as_cmd = json!({ "application_id": APP, "guild_id": guild, "channel_id": CHANNEL, "kind": 2 });
        assert_eq!(bot::open_to_bot(&out["sealed"][0], &as_cmd, BOT_DEV, &dev.prekey, t as u64, None).unwrap_err().code, Code::AuthFailed);
        // Neither G, B nor K (any encoding) appears anywhere in what crossed the bridge.
        let wire = out.to_string();
        for secret in [&g[..], &b[..], &k[..]] {
            assert!(!wire.contains(&b64encode(secret)) && !wire.contains(&cl_crypto::encoding::hex(secret)));
        }
    }

    #[test]
    fn voice_key_refusals_and_sealinvocation_cannot_make_one() {
        let root = seed("app-root-key");
        let dev = bot_device(&root, "bot-device-1");
        let mut v = vault_with_identity();
        let req = json!({ "application_id": APP, "guild_id": null, "channel_id": CHANNEL, "epoch": 5, "bot_user_id": BOT_USER, "bot_devices": [dev.bundle], "user_id": ME_USER, "device_id": ME_DEV });
        let mut off = AppCrypto::default();
        assert!(off.call(&mut v, now(), "appsSealVoiceKey", std::slice::from_ref(&req)).unwrap().unwrap_err().starts_with("[BOTP:UNSUPPORTED]"));
        let mut a = enabled();
        let mut with_guild = req.clone();
        with_guild["guild_id"] = json!("6e1d0000-0000-4000-8000-00000000c001");
        // No pin yet.
        assert!(a.call(&mut v, now(), "appsSealVoiceKey", std::slice::from_ref(&with_guild)).unwrap().is_err());
        a.pin_root(&mut v, APP, &root_pub(&root)).unwrap();
        // No channel key for that epoch.
        let e = a.call(&mut v, now(), "appsSealVoiceKey", std::slice::from_ref(&with_guild)).unwrap().unwrap_err();
        assert!(e.starts_with("[BOTP:CONTEXT_MISMATCH]"), "{e}");
        channels::set_key(&mut v, CHANNEL, 5, &b64encode(&seed("calls-channel-key")), "2099-01-01T00:00:00.000Z", None).unwrap();
        for bad in [json!(0), json!(-1), json!(1.5), json!("5")] {
            let mut r = with_guild.clone();
            r["epoch"] = bad;
            assert!(a.call(&mut v, now(), "appsSealVoiceKey", &[r]).unwrap().unwrap_err().starts_with("[BOTP:MALFORMED]"));
        }
        // A device certified by another root is skipped, and with none left nothing is sealed.
        let rogue = bot_device(&seed("server-made-root"), "rogue");
        let mut r = with_guild.clone();
        r["bot_devices"] = json!([rogue.bundle]);
        assert!(a.call(&mut v, now(), "appsSealVoiceKey", &[r]).unwrap().unwrap_err().starts_with("[BOTP:MALFORMED]"));
        // The voice_key kind belongs to appsSealVoiceKey alone.
        let ctx = json!({ "application_id": APP, "guild_id": null, "channel_id": CHANNEL, "kind": "voice_key" });
        let bad = json!({ "application_id": APP, "ctx": ctx, "user_id": ME_USER, "device_id": ME_DEV, "own_devices": [], "plain": { "type": "voice_send_key", "key_b64": "AAAA" }, "bot_devices": [dev.bundle] });
        assert!(a.call(&mut v, now(), "appsSealInvocation", &[bad]).unwrap().unwrap_err().starts_with("[BOTP:MALFORMED]"));
    }
}
