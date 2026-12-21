//! Proof of the Rust bot protocol against the FROZEN golden vectors (`test-vectors/bot-protocol/`, revision 2,
//! copied byte for byte from the Cipherline repo's `packages/bot-protocol/vectors`). Mirrors the desktop's
//! `apps/desktop/electron/app-crypto.vectors.test.ts`:
//!
//!  1. the set of files is pinned (13), so a new file cannot be skipped;
//!  2. member-side and bot-side seals REPRODUCE the vector bytes exactly under the vectors' fixed randomness;
//!  3. every positive vector opens / verifies;
//!  4. every one of the 51 negative cases gives exactly its expected result;
//!  5. the dm-v3 vectors open (and the 3 dm-v3 negatives fail) through this crate's real DM engine.
//!
//! The vectors are read from disk, never rebuilt, so these tests cannot move with the code they check.
use super::*;
use crate::envelope::{decrypt_v3, EnvelopeError};
use serde_json::Value;
use zeroize::Zeroizing;

const DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../test-vectors/bot-protocol");
const IAT: u64 = 1765411200000 + 365 * 86400000;
const NOW: u64 = IAT + 1000;

fn load(name: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(format!("{DIR}/{name}.json")).expect("vector file")).expect("vector JSON")
}

fn unhex(v: &Value) -> Vec<u8> {
    crate::encoding::from_hex(v.as_str().expect("hex string")).expect("hex")
}

fn hexs(b: &[u8]) -> String {
    crate::encoding::hex(b)
}

fn s(v: &Value) -> &str {
    v.as_str().expect("string")
}

fn fixed_of(f: &Value) -> Fixed {
    let h = |k: &str| f.get(k).filter(|v| v.is_string()).map(unhex);
    Fixed { eph: h("ephemeral_secret_hex"), nonce: h("nonce_hex"), jti: h("jti_hex"), iat_ms: f.get("iat_ms").and_then(Value::as_u64), kf: h("kf_hex") }
}

/// Byte-exact JSON comparison: what `JSON.stringify` gives for both.
fn same_json(a: &Value, b: &Value) {
    assert_eq!(js_json::stringify(a), js_json::stringify(b));
}

#[test]
fn vector_set_is_the_13_frozen_revision_2_files() {
    let mut files: Vec<String> = std::fs::read_dir(DIR)
        .unwrap()
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .filter(|f| f.ends_with(".json"))
        .map(|f| f.trim_end_matches(".json").to_string())
        .collect();
    files.sort();
    let want = ["device", "dm-v3", "franking-app", "inbox", "negative", "post", "primitives", "reply", "request-signature", "strip-k", "to-bot", "to-self", "webhook-url"];
    assert_eq!(files, want);
    for f in &files {
        let v = load(f);
        assert_eq!(v["revision"], 2, "{f}");
        assert_eq!(v["frozen"], true, "{f}");
    }
}

#[test]
fn primitives_match() {
    let p = load("primitives");
    let x = &p["x25519"];
    assert_eq!(hexs(&x25519_public(&unhex(&x["a_secret_hex"])).unwrap()), s(&x["a_pub_hex"]));
    assert_eq!(hexs(&x25519_public(&unhex(&x["b_secret_hex"])).unwrap()), s(&x["b_pub_hex"]));
    assert_eq!(hexs(&x25519_shared(&unhex(&x["a_secret_hex"]), &unhex(&x["b_pub_hex"])).unwrap()), s(&x["shared_hex"]));
    assert_eq!(hexs(&x25519_shared(&unhex(&x["b_secret_hex"]), &unhex(&x["a_pub_hex"])).unwrap()), s(&x["shared_hex"]));
    let h = &p["hkdf_sha256_empty_salt"];
    assert_eq!(hexs(&hkdf32(&unhex(&h["ikm_hex"]), &[], s(&h["info_utf8"]).as_bytes())), s(&h["okm_hex"]));
    assert_eq!(hexs(&ed25519_public(&unhex(&p["ed25519"]["seed_hex"])).unwrap()), s(&p["ed25519"]["pub_hex"]));
    // The all-zero shared secret is refused.
    assert_eq!(x25519_shared(&unhex(&x["a_secret_hex"]), &[0u8; 32]).unwrap_err().code, Code::LowOrder);
}

#[test]
fn seal_to_bot_reproduces_5_vectors() {
    let vs = load("to-bot")["vectors"].as_array().unwrap().clone();
    assert_eq!(vs.len(), 5);
    for v in &vs {
        let seed = unhex(&v["sender"]["identity_seed_hex"]);
        let sender = SenderIdentity { user_id: s(&v["sender"]["user_id"]), device_id: s(&v["sender"]["device_id"]), identity_seed: &seed };
        let got = with_fixed(fixed_of(&v["fixed"]), || seal_to_bot(&v["plaintext"], &v["ctx"], &v["recipient"]["bundle"], s(&v["app_root_pub_b64"]), &sender, None)).unwrap();
        same_json(&got, &v["expected"]);
    }
}

#[test]
fn seal_to_self_reproduces() {
    for v in load("to-self")["vectors"].as_array().unwrap() {
        let seed = unhex(&v["sender"]["identity_seed_hex"]);
        let sender = SenderIdentity { user_id: s(&v["user_id"]), device_id: s(&v["sender"]["device_id"]), identity_seed: &seed };
        let got = with_fixed(fixed_of(&v["fixed"]), || seal_to_self(&v["plaintext"], &v["ctx"], &v["recipient"]["bundle"], &sender, None)).unwrap();
        same_json(&got, &v["expected"]);
    }
}

#[test]
fn seal_reply_reproduces_3_vectors() {
    let vs = load("reply")["vectors"].as_array().unwrap().clone();
    assert_eq!(vs.len(), 3);
    for v in &vs {
        let seed = unhex(&v["bot"]["identity_seed_hex"]);
        let got = with_fixed(fixed_of(&v["fixed"]), || seal_reply(&v["body"], s(&v["interaction_id"]), s(&v["kind"]), s(&v["reply_key_b64"]), s(&v["bot"]["device_id"]), &seed)).unwrap();
        same_json(&got, &v["expected"]);
    }
}

#[test]
fn seal_post_reproduces_5_vectors_with_franking() {
    let vs = load("post")["vectors"].as_array().unwrap().clone();
    assert_eq!(vs.len(), 5);
    for v in &vs {
        let seed = unhex(&v["signer_seed_hex"]);
        let o = &v["options"];
        let got = with_fixed(fixed_of(&v["fixed"]), || {
            seal_post(&v["body"], s(&v["channel_id"]), &v["inbox"], Some(&v["declared"]), &v["signer"], &seed, o.get("edit_of").and_then(Value::as_str), o.get("frank") != Some(&Value::Bool(false)))
        })
        .unwrap();
        same_json(&got, &v["expected"]);
    }
}

#[test]
fn inbox_keys_6_vectors() {
    let vs = load("inbox")["vectors"].as_array().unwrap().clone();
    assert_eq!(vs.len(), 6);
    for v in &vs {
        let k = unhex(&v["channel_key_hex"]);
        let (secret, public) = derive_inbox(&k, s(&v["channel_id"]), s(&v["scope"]), Some(&v["epoch"])).unwrap();
        assert_eq!(hexs(&secret), s(&v["inbox_secret_hex"]));
        assert_eq!(b64encode(&public), s(&v["inbox_pub_b64"]));
        assert_eq!(key_hash(&k), s(&v["key_hash"]));
        let made = make_inbox_key(&k, s(&v["channel_id"]), s(&v["scope"]), Some(&v["epoch"])).unwrap();
        assert_eq!(made, json!({ "channel_id": s(&v["channel_id"]).to_lowercase(), "scope": v["scope"], "epoch": v["epoch"], "inbox_pub_b64": v["inbox_pub_b64"], "key_hash": v["key_hash"] }));
        let published = json!({ "channel_id": v["channel_id"], "scope": v["scope"], "epoch": v["epoch"], "inbox_pub_b64": v["inbox_pub_b64"], "key_hash": v["key_hash"] });
        assert!(verify_inbox_key(&k, &published));
    }
}

#[test]
fn franking_app_canon_and_commitment() {
    for v in load("franking-app")["vectors"].as_array().unwrap() {
        let ts = &v["client_ts_ms"];
        assert_eq!(hexs(&app_canon_message(&v["body"], &v["signer"], s(&v["channel_id"]), Some(ts)).unwrap()), s(&v["canon_message_hex"]));
        assert_eq!(b64encode(&app_frank_commit(&unhex(&v["kf_hex"]), &v["body"], &v["signer"], s(&v["channel_id"]), Some(ts)).unwrap()), s(&v["commitment_b64"]));
    }
}

#[test]
fn webhook_key_url_and_invalid_urls() {
    let f = load("webhook-url");
    for v in f["vectors"].as_array().unwrap() {
        let seed = unhex(&v["seed_hex"]);
        assert_eq!(b64encode(&ed25519_public(&seed).unwrap()), s(&v["signing_pub_b64"]));
        assert_eq!(format!("#sk={}", b64url_encode(&seed)), s(&v["fragment"]));
        let p = parse_sealed_webhook_url(s(&v["url"])).unwrap();
        assert_eq!(
            json!({ "webhook_id": p.webhook_id, "token": p.token, "execute_url": p.execute_url, "signing_pub_b64": p.signing_pub_b64 }),
            v["expected"]
        );
        assert_eq!(hexs(&p.seed), s(&v["seed_hex"]));
    }
    let invalid = f["invalid"].as_array().unwrap();
    assert!(!invalid.is_empty());
    for bad in invalid {
        assert_eq!(parse_sealed_webhook_url(s(bad)).err().map(|e| e.code), Some(Code::Malformed), "{bad}");
    }
    let (seed, p, frag) = create_sealed_webhook_key().unwrap();
    assert_eq!(p, b64encode(&ed25519_public(&seed).unwrap()));
    assert_eq!(frag, format!("#sk={}", b64url_encode(&seed)));
}

#[test]
fn devices_and_registration() {
    let d = load("device");
    let app = s(&d["app_id"]);
    let root = s(&d["app_root_pub_b64"]);
    let bundles: Vec<Value> = d["certified_devices"].as_array().unwrap().iter().map(|x| x["bundle"].clone()).collect();
    for b in &bundles {
        verify_bot_device(app, root, b).unwrap();
    }
    assert_eq!(certified_device_keys(app, root, &bundles)["keys"].as_object().unwrap().len(), 2);
    let r = &d["registration"];
    assert!(verify_bot_device_registration(app, root, &r["expected"], r["now_sec"].as_i64().unwrap()));
    assert!(s(&r["proof_message_utf8"]).contains(&format!("{BOT_DEVICE_PROOF_PREFIX}:")));
    // Same rule as the library: first 32 hex digits of SHA-256(root_pub) in groups of 4.
    let fp = app_root_fingerprint(root).unwrap();
    assert_eq!(fp.len(), 39);
    assert_eq!(fp.replace(' ', ""), hexs(&sha256(&b64decode_str(root, Some(32), "root").unwrap()))[..32]);
}

#[test]
fn certify_bot_device_reproduces_the_vector_certificates() {
    let d = load("device");
    let root_seed = sha256(b"cipherline-bot-protocol-v1-vector:app-root-key");
    assert_eq!(b64encode(&ed25519_public(&root_seed).unwrap()), s(&d["app_root_pub_b64"]));
    for dev in d["certified_devices"].as_array().unwrap() {
        let b = &dev["bundle"];
        let mut plain = b.clone();
        let o = plain.as_object_mut().unwrap();
        o.remove("cert_b64");
        o.remove("cert_created_at");
        let got = certify_bot_device(&root_seed, s(&d["app_id"]), &plain, b["cert_created_at"].as_u64().unwrap()).unwrap();
        same_json(&got, b);
    }
}

#[test]
fn to_bot_and_to_self_open() {
    for v in load("to-bot")["vectors"].as_array().unwrap() {
        let r = open_to_bot(&v["expected"], &v["ctx"], s(&v["recipient"]["device_id"]), &unhex(&v["recipient"]["prekey_secret_hex"]), NOW, None).unwrap();
        assert_eq!(Value::Object(r.payload), v["plaintext"]);
        assert_eq!(r.sender_identity_pub_b64, s(&v["sender"]["bundle"]["identity_pub_b64"]));
        assert_eq!(r.sender_user_id, s(&v["sender"]["user_id"]));
        assert_eq!(r.binding.iat, v["fixed"]["iat_ms"].as_u64().unwrap());
    }
    for v in load("to-self")["vectors"].as_array().unwrap() {
        let r = open_from_self(
            &v["expected"],
            s(&v["user_id"]),
            &v["ctx"],
            s(&v["recipient"]["device_id"]),
            &unhex(&v["recipient"]["prekey_secret_hex"]),
            s(&v["sender"]["bundle"]["identity_pub_b64"]),
            NOW,
            None,
        )
        .unwrap();
        assert_eq!(Value::Object(r.payload), v["plaintext"]);
    }
}

#[test]
fn replies_open() {
    for v in load("reply")["vectors"].as_array().unwrap() {
        let keys = json!({ s(&v["bot"]["device_id"]): v["bot"]["bundle"]["identity_pub_b64"] });
        let (body, _) = open_reply(&v["expected"], s(&v["interaction_id"]), s(&v["kind"]), s(&v["reply_key_b64"]), &keys, NOW, None).unwrap();
        assert_eq!(Value::Object(body), v["body"]);
    }
}

#[test]
fn posts_open_with_declared_hash_and_reconcile() {
    for v in load("post")["vectors"].as_array().unwrap() {
        assert_eq!(hexs(&declared_hash(Some(&v["declared"])).unwrap()), s(&v["declared_hash_hex"]));
        let o = &v["open"];
        let k = unhex(&v["channel_key_hex"]);
        let r = open_post(&OpenPostArgs {
            envelope: &v["expected"]["sealed_post"],
            channel_id: s(&v["channel_id"]),
            expected_scope: s(&o["expected_scope"]),
            min_epoch: o["min_epoch"].as_u64().unwrap(),
            channel_key: &k,
            signer_pub_b64: s(&v["signer_pub_b64"]),
            declared: Some(&v["declared"]),
            edit_of: o["edit_of"].as_str(),
            delivered_commitment_b64: o["delivered_commitment_b64"].as_str(),
        })
        .unwrap();
        assert_eq!(Value::Object(r.body.clone()), v["body"]);
        assert_eq!(r.franking, s(&o["expected_franking"]));
        reconcile_declared(&r.body, Some(&v["declared"])).unwrap();
    }
}

#[test]
fn reconcile_declared_acts_only_on_the_intersection() {
    let u1 = "0e3b0000-0000-4000-8000-0000000000e1";
    let u2 = "0e3b0000-0000-4000-8000-0000000000e2";
    let body = json!({ "content": format!("hi <@{}> and <@!{u2}> @everyone", u1.to_uppercase()), "flags": 4096 })
        .as_object()
        .unwrap()
        .clone();
    let r = reconcile_declared(&body, Some(&json!({ "mention_user_ids": [u1], "suppress_notifications": true }))).unwrap();
    assert_eq!(
        r,
        json!({ "notify_user_ids": [u1], "notify_role_ids": [], "mentions_everyone": false, "render_card_style": false,
                "suppress_notifications": true, "mismatches": ["mention_user_ids", "mentions_everyone"] })
    );
}

#[test]
fn strip_k_12_vectors() {
    let vs = load("strip-k")["vectors"].as_array().unwrap().clone();
    assert_eq!(vs.len(), 12);
    for v in &vs {
        let (value, removed) = strip_key_fragments(&v["input"]);
        assert_eq!(json!({ "value": value, "removed": removed }), v["expected"], "{}", v["name"]);
    }
}

#[test]
fn request_signatures_verify() {
    for v in load("request-signature")["vectors"].as_array().unwrap() {
        let now = v["now_sec"].as_u64().unwrap();
        let body = s(&v["body"]).as_bytes();
        assert!(verify_request(s(&v["verify_key_hex"]), s(&v["signature_hex"]), s(&v["timestamp"]), body, now, REQUEST_SIGNATURE_WINDOW_S));
        assert!(verify_request(s(&v["verify_key_hex"]), &s(&v["signature_hex"]).to_uppercase(), s(&v["timestamp"]), body, now, REQUEST_SIGNATURE_WINDOW_S));
    }
}

/// The library's reference dispatcher (`runNegative`), on this module.
fn run_negative(n: &Value) -> Result<Value, BotError> {
    let i = &n["input"];
    let now_ms = || i["now_ms"].as_u64().unwrap();
    Ok(match s(&n["construction"]) {
        "to-bot" => {
            open_to_bot(&i["envelope"], &i["ctx"], s(&i["recipient_device_id"]), &unhex(&i["prekey_secret_hex"]), now_ms(), None)?;
            json!("opened")
        }
        "to-self" => {
            open_from_self(&i["envelope"], s(&i["user_id"]), &i["ctx"], s(&i["recipient_device_id"]), &unhex(&i["prekey_secret_hex"]), s(&i["expected_sender_identity_pub_b64"]), now_ms(), None)?;
            json!("opened")
        }
        "seal-to-bot" => {
            // The library seals its fixture invocation as its fixture member; any member works for a refusal.
            let seed = [7u8; 32];
            let sender = SenderIdentity { user_id: "0e3b0000-0000-4000-8000-0000000000e1", device_id: "de510000-0000-4000-8000-0000000000d1", identity_seed: &seed };
            seal_to_bot(&json!({ "v": 1, "type": 2 }), &i["ctx"], &i["device"], s(&i["app_root_pub_b64"]), &sender, None)?;
            json!("sealed")
        }
        "reply" => {
            open_reply(&i["envelope"], s(&i["interaction_id"]), s(&i["kind"]), s(&i["reply_key_b64"]), &i["bot_device_keys"], now_ms(), None)?;
            json!("opened")
        }
        "post" => {
            let k = unhex(&i["channel_key_hex"]);
            let r = open_post(&OpenPostArgs {
                envelope: &i["envelope"],
                channel_id: s(&i["channel_id"]),
                expected_scope: s(&i["expected_scope"]),
                min_epoch: i["min_epoch"].as_u64().unwrap(),
                channel_key: &k,
                signer_pub_b64: s(&i["signer_pub_b64"]),
                declared: Some(&i["declared"]),
                edit_of: i["edit_of"].as_str(),
                delivered_commitment_b64: i["delivered_commitment_b64"].as_str(),
            })?;
            json!({ "franking": r.franking })
        }
        "verify-inbox-key" => json!({ "valid": verify_inbox_key(&unhex(&i["channel_key_hex"]), &i["published"]) }),
        "verify-device-registration" => json!({ "valid": verify_bot_device_registration(s(&i["app_id"]), s(&i["app_root_pub_b64"]), &i["registration"], i["now_sec"].as_i64().unwrap()) }),
        "verify-request" => json!({
            "valid": verify_request(s(&i["verify_key_hex"]), s(&i["signature_hex"]), s(&i["timestamp"]), s(&i["body"]).as_bytes(), i["now_sec"].as_u64().unwrap(), REQUEST_SIGNATURE_WINDOW_S)
        }),
        other => panic!("unknown construction {other}"),
    })
}

#[test]
fn negative_vectors_give_exactly_their_expected_result() {
    let neg = load("negative")["vectors"].as_array().unwrap().clone();
    assert_eq!(neg.len(), 51);
    let mut checked = 0;
    let mut failures = Vec::new();
    for n in neg.iter().filter(|n| n["construction"] != "dm-v3") {
        let got = match run_negative(n) {
            Ok(v) => v,
            Err(e) => json!(e.code.as_str()),
        };
        if got != n["expect"] {
            failures.push(format!("{}: expected {} got {got}", s(&n["name"]), n["expect"]));
        }
        checked += 1;
    }
    assert!(failures.is_empty(), "{failures:#?}");
    assert_eq!(checked, 48);
}

// ── dm-v3 through this crate's real DM engine (`envelope::decrypt_v3`) ──

#[test]
fn dm_v3_vectors_open_on_both_devices_through_the_dm_engine() {
    for v in load("dm-v3")["vectors"].as_array().unwrap() {
        let env = s(&v["expected"]["envelope_b64"]);
        let secrets = v["recipient_secrets"].as_object().unwrap();
        assert!(!secrets.is_empty());
        for (device_id, sec) in secrets {
            let otp = sec.get("otp_secret_hex").map(unhex);
            let otp_id = sec.get("otp_id").and_then(Value::as_u64).map(|x| x as u32);
            let lookup = |id: u32| -> Option<Zeroizing<[u8; 32]>> {
                if Some(id) != otp_id {
                    return None;
                }
                Some(Zeroizing::new(otp.clone()?.try_into().ok()?))
            };
            let d = decrypt_v3(env, device_id, &unhex(&sec["spk_secret_hex"]), lookup).unwrap();
            assert_eq!(serde_json::from_str::<Value>(&d.content_json).unwrap(), v["content"]);
            assert_eq!(d.sender_user_id.as_deref(), Some(s(&v["sender"]["user_id"])));
            assert_eq!(d.sender_device_id.as_deref(), Some(s(&v["sender"]["device_id"])));
            assert_eq!(d.sender_identity_pub_b64, s(&v["sender"]["bundle"]["identity_pub_b64"]));
            assert_eq!(d.otp_consumed, otp_id.filter(|_| otp.is_some()));
        }
    }
}

#[test]
fn dm_v3_negatives_are_refused_by_the_dm_engine() {
    let neg = load("negative")["vectors"].as_array().unwrap().clone();
    let dm: Vec<&Value> = neg.iter().filter(|n| n["construction"] == "dm-v3").collect();
    assert_eq!(dm.len(), 3);
    for n in dm {
        let i = &n["input"];
        let err = decrypt_v3(s(&i["envelope_b64"]), s(&i["my_device_id"]), &unhex(&i["spk_secret_hex"]), |_| None).unwrap_err();
        let want = match s(&n["expect"]) {
            "AUTH_FAILED" => EnvelopeError::ContentAuthFailed,
            "BAD_SIGNATURE" => EnvelopeError::SigInvalid,
            "UNSUPPORTED" => EnvelopeError::Legacy,
            other => panic!("unexpected dm-v3 expectation {other}"),
        };
        assert_eq!(err, want, "{}", s(&n["name"]));
    }
}

// ── Round trips and refusals the vectors do not pin ──────────────────────

#[test]
fn seal_to_bot_devices_skips_uncertified_and_shares_one_binding() {
    let v = &load("to-bot")["vectors"][0];
    let seed = unhex(&v["sender"]["identity_seed_hex"]);
    let sender = SenderIdentity { user_id: s(&v["sender"]["user_id"]), device_id: s(&v["sender"]["device_id"]), identity_seed: &seed };
    let good = v["recipient"]["bundle"].clone();
    let mut rogue = good.clone();
    rogue["cert_created_at"] = json!(1);
    let (sealed, skipped, binding) = seal_to_bot_devices(&v["plaintext"], &v["ctx"], &[good, rogue.clone()], s(&v["app_root_pub_b64"]), &sender).unwrap();
    assert_eq!(sealed.len(), 1);
    assert_eq!(skipped, vec![rogue["device_id"].clone()]);
    let now = binding.iat + 1;
    let r = open_to_bot(&sealed[0], &v["ctx"], s(&v["recipient"]["device_id"]), &unhex(&v["recipient"]["prekey_secret_hex"]), now, None).unwrap();
    assert_eq!(r.binding, binding);
    // Nine devices are refused outright.
    let many = vec![v["recipient"]["bundle"].clone(); 9];
    assert_eq!(seal_to_bot_devices(&v["plaintext"], &v["ctx"], &many, s(&v["app_root_pub_b64"]), &sender).unwrap_err().code, Code::TooLarge);
}

#[test]
fn random_post_round_trip_and_replay_ledger() {
    let v = &load("post")["vectors"][0];
    let seed = unhex(&v["signer_seed_hex"]);
    let k = unhex(&v["channel_key_hex"]);
    let out = seal_post(&json!({ "content": "x #k=secret y", "n": 1 }), s(&v["channel_id"]), &v["inbox"], Some(&v["declared"]), &v["signer"], &seed, None, true).unwrap();
    let r = open_post(&OpenPostArgs {
        envelope: &out["sealed_post"],
        channel_id: s(&v["channel_id"]),
        expected_scope: s(&v["inbox"]["scope"]),
        min_epoch: 0,
        channel_key: &k,
        signer_pub_b64: s(&v["signer_pub_b64"]),
        declared: Some(&v["declared"]),
        edit_of: None,
        delivered_commitment_b64: out["franking_commitment_b64"].as_str(),
    })
    .unwrap();
    assert_eq!(r.franking, "ok");
    assert_eq!(r.body["n"], 1);
    let mut l = MemoryReplayLedger::default();
    assert!(l.check_and_record("a", 100, 0));
    assert!(!l.check_and_record("a", 100, 50));
    assert!(l.check_and_record("a", 300, 150));
}

#[test]
fn strict_json_and_base64() {
    assert_eq!(parse_json_strict(br#"{"a":1,"b":{"a":2,"a":3}}"#).unwrap_err().code, Code::Malformed);
    assert!(parse_json_strict(br#"{"a":"\"a\"","b":["a","a"]}"#).is_ok());
    assert_eq!(parse_json_strict(&[0x7b, 0xff, 0x7d]).unwrap_err().code, Code::Malformed);
    assert!(b64decode_str("AA==", Some(1), "x").is_ok());
    assert!(b64decode_str("AB==", Some(1), "x").is_err());
    assert!(b64decode_str("AA", Some(1), "x").is_err());
    assert_eq!(canonical_json(&json!({ "b": 1, "a": [true, null, 1.0, "é"], "A": {} })), r#"{"A":{},"a":[true,null,1,"é"],"b":1}"#);
}

#[test]
fn decode_uri_component_matches_js() {
    assert_eq!(decode_uri_component("%23k%3D1").as_deref(), Some("#k=1"));
    assert_eq!(decode_uri_component("%C3%A9").as_deref(), Some("é"));
    assert_eq!(decode_uri_component("%E0%A4%A").as_deref(), None);
    assert_eq!(decode_uri_component("%C3").as_deref(), None);
    assert_eq!(decode_uri_component("%ED%A0%80").as_deref(), None); // a surrogate
    assert_eq!(decode_uri_component("%zz").as_deref(), None);
}
