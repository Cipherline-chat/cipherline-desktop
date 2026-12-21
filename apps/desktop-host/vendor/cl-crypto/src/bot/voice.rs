//! Speak-only voice bots (spec section 20): the Rust twin of `packages/bot-protocol/src/voice.ts` and of
//! `apps/desktop/electron/app-crypto.ts` (voice send key section). Members derive the bot's send key B one-way from the
//! Calls-channel room key G, so B opens only that bot's own outgoing audio; G never leaves the device. Added locally on
//! top of the vendored crate (2026-12-11, task V4); proven against the frozen `voice.json` vectors by the host's tests.
use super::*;

pub const VOICE_KEY_INFO_PREFIX: &str = "cipherline/voice-key/v1/";
pub const VOICE_BOT_SEND_INFO_PREFIX: &str = "cipherline/voice-bot-send/v1/";
pub const VOICE_KEY_CHECK_LABEL: &str = "cipherline/voice-bot-send/v1/check";
pub const VOICE_SEND_KEY_TYPE: &str = "voice_send_key";

fn voice_epoch(epoch: u64) -> BotResult<u64> {
    if epoch < 1 || epoch > MAX_SAFE {
        return fail(Code::Malformed, "voice epoch must be a positive integer");
    }
    Ok(epoch)
}

/// G for a Calls channel: HKDF(channel sender key K, empty salt, "cipherline/voice-key/v1/<channel>/<epoch>").
pub fn derive_calls_room_key(channel_key: &[u8], channel_id: &str, epoch: u64) -> BotResult<[u8; 32]> {
    if channel_key.len() != 32 {
        return fail(Code::Malformed, "channel key must be 32 bytes");
    }
    let info = format!("{VOICE_KEY_INFO_PREFIX}{}/{}", norm_id_str(channel_id, "channel_id")?, voice_epoch(epoch)?);
    Ok(hkdf32(channel_key, &[], info.as_bytes()))
}

pub fn voice_bot_send_info(channel_id: &str, epoch: u64, bot_user_id: &str) -> BotResult<String> {
    Ok(format!(
        "{VOICE_BOT_SEND_INFO_PREFIX}ch:{}/{}/{}",
        norm_id_str(channel_id, "channel_id")?,
        voice_epoch(epoch)?,
        norm_id_str(bot_user_id, "bot_user_id")?
    ))
}

/// B = HKDF-SHA256(G, salt = empty, info = [`voice_bot_send_info`]).
pub fn derive_bot_send_key(room_key: &[u8], channel_id: &str, epoch: u64, bot_user_id: &str) -> BotResult<[u8; 32]> {
    if room_key.len() != 32 {
        return fail(Code::Malformed, "room key must be 32 bytes");
    }
    Ok(hkdf32(room_key, &[], voice_bot_send_info(channel_id, epoch, bot_user_id)?.as_bytes()))
}

/// base64(SHA-256(label || B)): public; what the bot acknowledges.
pub fn voice_key_check(send_key: &[u8]) -> BotResult<String> {
    if send_key.len() != 32 {
        return fail(Code::Malformed, "send key must be 32 bytes");
    }
    Ok(b64encode(&sha256(&cat(&[VOICE_KEY_CHECK_LABEL.as_bytes(), send_key]))))
}

pub struct SealedVoiceKey {
    pub sealed: Vec<Value>,
    pub skipped: Vec<Value>,
    pub key_check_b64: String,
}

/// Seal B for (channel, epoch, bot) to every certified device of the bot, invocation kind `voice_key`. The ONLY path
/// that puts key material into a SealedToBot: the plaintext is built here from a key derived here.
#[allow(clippy::too_many_arguments)]
pub fn seal_voice_send_key(room_key: &[u8], channel_id: &str, epoch: u64, bot_user_id: &str, ctx: &Value, devices: &[Value], app_root_pub_b64: &str, sender: &SenderIdentity) -> BotResult<SealedVoiceKey> {
    let channel = norm_id_str(channel_id, "channel_id")?;
    if norm_id(get(ctx, "channel_id"), "ctx.channel_id")? != channel {
        return fail(Code::ContextMismatch, "channel scope must match the envelope channel");
    }
    let mut key = derive_bot_send_key(room_key, &channel, epoch, bot_user_id)?;
    let result = (|| {
        let plain = json!({
            "v": 1, "type": VOICE_SEND_KEY_TYPE, "scope": format!("ch:{channel}"), "epoch": epoch,
            "bot_user_id": norm_id_str(bot_user_id, "bot_user_id")?, "key_b64": b64encode(&key),
        });
        let ctx = json!({
            "application_id": get(ctx, "application_id").cloned().unwrap_or(Value::Null),
            "guild_id": get(ctx, "guild_id").cloned().unwrap_or(Value::Null),
            "channel_id": get(ctx, "channel_id").cloned().unwrap_or(Value::Null),
            "kind": "voice_key",
        });
        let (sealed, skipped, _) = seal_to_bot_devices(&plain, &ctx, devices, app_root_pub_b64, sender)?;
        Ok(SealedVoiceKey { sealed, skipped, key_check_b64: voice_key_check(&key)? })
    })();
    key.zeroize();
    result
}

pub struct OpenedVoiceSendKey {
    pub scope: String,
    pub epoch: u64,
    pub key: [u8; 32],
    pub key_check_b64: String,
    pub sender_user_id: String,
    pub sender_device_id: String,
}

/// Bot side (the vectors and the tests need it; members never call it).
pub fn open_voice_send_key(env: &Value, ctx: &Value, my_device_id: &str, prekey_secret: &[u8], bot_user_id: &str, now_ms: u64, max_age_ms: Option<u64>) -> BotResult<OpenedVoiceSendKey> {
    let vctx = json!({
        "application_id": get(ctx, "application_id").cloned().unwrap_or(Value::Null),
        "guild_id": get(ctx, "guild_id").cloned().unwrap_or(Value::Null),
        "channel_id": get(ctx, "channel_id").cloned().unwrap_or(Value::Null),
        "kind": "voice_key",
    });
    let r = open_to_bot(env, &vctx, my_device_id, prekey_secret, now_ms, max_age_ms)?;
    let p = &r.payload;
    let (Some(scope), Some(epoch), Some(bot), Some(key_b64)) = (
        p.get("scope").and_then(Value::as_str),
        safe_uint(p.get("epoch")),
        p.get("bot_user_id").and_then(Value::as_str),
        p.get("key_b64").and_then(Value::as_str),
    ) else {
        return fail(Code::Malformed, "voice_send_key fields missing");
    };
    if !num_eq(p.get("v"), 1.0) || p.get("type").and_then(Value::as_str) != Some(VOICE_SEND_KEY_TYPE) {
        return fail(Code::Malformed, "not a voice_send_key");
    }
    voice_epoch(epoch)?;
    if norm_id_str(bot, "bot_user_id")? != norm_id_str(bot_user_id, "my bot_user_id")? {
        return fail(Code::ContextMismatch, "voice key is for another bot");
    }
    let ch_scope = format!("ch:{}", norm_id(get(&vctx, "channel_id"), "channel_id")?);
    if scope.starts_with("ch:") && scope != ch_scope {
        return fail(Code::ContextMismatch, "voice key scope names another channel");
    }
    if !scope.starts_with("ch:") && !scope.starts_with("call:") {
        return fail(Code::Malformed, "unknown voice scope");
    }
    let key = arr32(&b64decode_str(key_b64, Some(32), "key_b64")?, "key")?;
    Ok(OpenedVoiceSendKey { scope: scope.to_string(), epoch, key, key_check_b64: voice_key_check(&key)?, sender_user_id: r.sender_user_id, sender_device_id: r.sender_device_id })
}

#[cfg(test)]
mod tests {
    //! Proven against the FROZEN `voice.json` (spec section 20): every derive vector, the sealed vector byte for byte
    //! under its fixed randomness, and all five negatives. The file is read from disk, never rebuilt. In the Cipherline
    //! repo it is `packages/bot-protocol/vectors/voice.json`; in the native repo, `test-vectors/bot-protocol/`.
    use super::*;
    use crate::bot::{with_fixed, Fixed};

    fn load() -> Value {
        let root = env!("CARGO_MANIFEST_DIR");
        for rel in ["../../../../packages/bot-protocol/vectors/voice.json", "../../test-vectors/bot-protocol/voice.json"] {
            if let Ok(t) = std::fs::read_to_string(format!("{root}/{rel}")) {
                return serde_json::from_str(&t).expect("voice.json parses");
            }
        }
        panic!("voice.json not found");
    }
    fn unhex(v: &Value) -> Vec<u8> {
        crate::encoding::from_hex(v.as_str().expect("hex string")).expect("hex")
    }
    fn st(v: &Value) -> &str {
        v.as_str().expect("string")
    }

    #[test]
    fn derive_vectors_match_for_channel_scopes() {
        let v = load();
        let mut n = 0;
        for d in v["derive"].as_array().unwrap() {
            if d["scope"]["kind"] != "channel" {
                continue; // phase 1 is Calls channels only
            }
            let ch = st(&d["scope"]["channel_id"]);
            let epoch = d["epoch"].as_u64().unwrap();
            assert_eq!(voice_bot_send_info(ch, epoch, st(&d["bot_user_id"])).unwrap(), st(&d["info_utf8"]));
            let b = derive_bot_send_key(&unhex(&d["room_key_hex"]), ch, epoch, st(&d["bot_user_id"])).unwrap();
            assert_eq!(crate::encoding::hex(&b), st(&d["send_key_hex"]));
            assert_eq!(voice_key_check(&b).unwrap(), st(&d["key_check_b64"]));
            n += 1;
        }
        assert!(n >= 4);
    }

    fn sealed_inputs(v: &Value) -> (Vec<u8>, Value, Vec<u8>) {
        let s = &v["sealed"];
        (unhex(&s["room_key_hex"]), s["ctx"].clone(), unhex(&s["sender"]["identity_seed_hex"]))
    }

    #[test]
    fn sealed_vector_reproduces_byte_for_byte() {
        let v = load();
        let s = &v["sealed"];
        let (room, ctx, seed) = sealed_inputs(&v);
        let f = &s["fixed"];
        let h = |k: &str| f.get(k).filter(|x| x.is_string()).map(unhex);
        let fixed = Fixed { eph: h("ephemeral_secret_hex"), nonce: h("nonce_hex"), jti: h("jti_hex"), iat_ms: f["iat_ms"].as_u64(), kf: h("kf_hex") };
        let sender = SenderIdentity { user_id: st(&s["sender"]["user_id"]), device_id: st(&s["sender"]["device_id"]), identity_seed: &seed };
        let got = with_fixed(fixed, || {
            seal_voice_send_key(&room, st(&s["scope"]["channel_id"]), s["epoch"].as_u64().unwrap(), st(&s["bot_user_id"]), &ctx, &[s["recipient"]["bundle"].clone()], st(&s["app_root_pub_b64"]), &sender)
        })
        .unwrap();
        assert_eq!(got.key_check_b64, st(&s["key_check_b64"]));
        assert_eq!(got.sealed.len(), 1);
        assert_eq!(crate::js_json::stringify(&got.sealed[0]), crate::js_json::stringify(&s["expected"]));
    }

    #[test]
    fn the_sealed_vector_opens_and_the_five_negatives_fail_as_expected() {
        let v = load();
        let s = &v["sealed"];
        let prekey = unhex(&s["recipient"]["prekey_secret_hex"]);
        let dev = st(&s["recipient"]["device_id"]);
        let now = s["fixed"]["iat_ms"].as_u64().unwrap() + 1000;
        let open = |env: &Value, ctx: &Value, bot: &str, at: u64| open_voice_send_key(env, ctx, dev, &prekey, bot, at, None);
        let o = open(&s["expected"], &s["ctx"], st(&s["bot_user_id"]), now).unwrap();
        assert_eq!(o.scope, format!("ch:{}", st(&s["scope"]["channel_id"])));
        assert_eq!(o.key_check_b64, st(&s["key_check_b64"]));
        assert_eq!(o.sender_user_id, st(&s["sender"]["user_id"]));

        for n in v["negative"].as_array().unwrap() {
            let env = n.get("envelope").unwrap_or(&s["expected"]);
            let bot = n.get("bot_user_id").and_then(Value::as_str).unwrap_or_else(|| st(&s["bot_user_id"]));
            let at = n.get("now_ms").and_then(Value::as_u64).unwrap_or(now);
            let r = if n["open_as"] == "to-bot" {
                // A voice key opened as an ordinary slash command (kind 2) must not authenticate.
                open_to_bot(env, &n["ctx"], dev, &prekey, at, None).map(|_| ())
            } else {
                open(env, &n["ctx"], bot, at).map(|_| ())
            };
            let e = r.expect_err(st(&n["name"]));
            assert_eq!(e.code.as_str(), st(&n["expect"]), "{}", st(&n["name"]));
        }
    }

    #[test]
    fn refusals() {
        let room = [7u8; 32];
        let (ch, bot, app, g) = ("c4a10000-0000-4000-8000-00000000c0c1", "b0700000-0000-4000-8000-0000000000a1", "0b0a0000-0000-4000-8000-00000000a001", "6e1d0000-0000-4000-8000-00000000c001");
        for e in [0u64, MAX_SAFE + 1] {
            assert_eq!(derive_bot_send_key(&room, ch, e, bot).unwrap_err().code, Code::Malformed);
        }
        assert_eq!(derive_bot_send_key(&room[..31], ch, 1, bot).unwrap_err().code, Code::Malformed);
        let seed = [9u8; 32];
        let sender = SenderIdentity { user_id: bot, device_id: g, identity_seed: &seed };
        let other_channel = json!({ "application_id": app, "guild_id": g, "channel_id": "c4a10000-0000-4000-8000-00000000c0c2" });
        assert_eq!(seal_voice_send_key(&room, ch, 1, bot, &other_channel, &[], "", &sender).err().unwrap().code, Code::ContextMismatch);
        // Upper-case ids are the same channel (normId), as in the vectors.
        assert_eq!(derive_calls_room_key(&room, &ch.to_uppercase(), 7).unwrap(), derive_calls_room_key(&room, ch, 7).unwrap());
    }
}
