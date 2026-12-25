//! Electron's `helper-core.test.ts`, against the vectors of packages/bot-protocol: what that code seals, this port opens,
//! the words match; and what this port seals, the helper's secrets open.
use super::*;

const VECTORS: &str = include_str!("../../../../../packages/bot-protocol/helper-vectors/v1.json");

fn v() -> Value {
    serde_json::from_str(VECTORS).unwrap()
}
fn key32(b64: &Value) -> [u8; 32] {
    b64decode_str(b64.as_str().unwrap(), Some(32), "k").unwrap().try_into().unwrap()
}
fn device(v: &Value) -> SigningKey {
    SigningKey::from_bytes(&key32(&v["keys"]["device_seed"]))
}
fn public_of(sk: &SigningKey) -> String {
    b64encode(sk.verifying_key().as_bytes())
}

#[derive(Default)]
struct Pins(HashMap<String, String>);
impl PinStore for Pins {
    fn get(&self, k: &str) -> Option<String> {
        self.0.get(k).cloned()
    }
    fn set(&mut self, k: &str, v: &str) -> Result<(), ()> {
        self.0.insert(k.into(), v.into());
        Ok(())
    }
}

struct Member {
    v: Value,
    state: HelperState,
    pins: Pins,
}
impl Member {
    fn new() -> Member {
        Member { v: v(), state: HelperState::default(), pins: Pins::default() }
    }
    fn run(&mut self, op: &str, args: Value) -> Value {
        let channel = key32(&self.v["keys"]["channel_key"]);
        let deps = Deps { channel_key: &move |_, _| Some(Zeroizing::new(channel)), signer: Some(device(&self.v)), pins: &mut self.pins, now: self.v["now_ms"].as_i64().unwrap() };
        helper_call(&mut self.state, deps, &json!({ "op": op, "args": args }))
    }
    fn open_record(&mut self) -> Value {
        let a = json!({ "ctx": self.v["channel_ctx"], "record": self.v["record"], "author_pub": public_of(&device(&self.v)) });
        self.run("openRecord", a)
    }
}

#[test]
fn reads_the_code_and_the_pass_hash() {
    let v = v();
    let c = parse_pair_code(v["pairing"]["text"].as_str().unwrap()).unwrap();
    assert_eq!((c.pairing.as_str(), c.pass.as_str(), c.secret.as_str()), ("WMZDCFM1", "J2YBRKNB", "RCNJYS2DXXCWHPXT"));
    assert_eq!(pass_hash(&c.pairing, &c.pass), v["pairing"]["passHash"].as_str().unwrap());
    for no in ["", "short", "WMZDCFM1-J2YBRKNB-RCNJYS2D-XXCWHPX!", "U"] {
        assert!(parse_pair_code(no).is_none(), "{no}");
    }
}

#[test]
fn opens_the_record_the_post_and_checks_the_words() {
    let mut m = Member::new();
    let rec = m.open_record();
    assert_eq!(rec["value"]["name"], "Race box", "{rec}");
    let helper_sign = public_of(&SigningKey::from_bytes(&key32(&m.v["keys"]["helper_sign_seed"])));
    assert_eq!(rec["value"]["sign_pub"], helper_sign.as_str());
    let post = m.run("openPost", json!({ "route": m.v["post_route"], "post": m.v["post"] }));
    assert_eq!(post["value"]["value"], json!({ "answering": true }), "{post}");
    let mut other = m.v["post_route"].clone();
    other["name"] = json!("other");
    assert_eq!(m.run("openPost", json!({ "route": other, "post": m.v["post"] }))["ok"], false);
    let box_pub = b64encode(&bot::x25519_public(&key32(&m.v["keys"]["helper_box_secret"])).unwrap());
    let a = json!({ "code": m.v["pairing"]["text"], "sign_pub": helper_sign, "box_pub": box_pub, "plugins": ["assetto-corsa"], "mac": m.v["pairing"]["mac"] });
    assert_eq!(m.run("checkPairing", a.clone())["value"], json!({ "ok": true, "words": m.v["pairing"]["words"] }));
    let mut wrong = a;
    wrong["plugins"] = json!(["files"]);
    assert_eq!(m.run("checkPairing", wrong)["value"]["ok"], false);
}

#[test]
fn what_it_seals_the_helper_opens_and_its_reply_opens_here() {
    let mut m = Member::new();
    m.open_record();
    let mut route = m.v["call_route"].clone();
    route["helper_id"] = m.v["channel_ctx"]["helper_id"].clone();
    let sealed = m.run("sealCall", json!({ "route": route, "args": { "n": 1 } }));
    let s = &sealed["value"]["sealed"];
    let jti = sealed["value"]["jti"].as_str().unwrap_or_else(|| panic!("{sealed}")).to_owned();
    // The helper's side.
    let secret = key32(&m.v["keys"]["helper_box_secret"]);
    let box_pub = bot::x25519_public(&secret).unwrap();
    let epk = key32(&s["epk"]);
    let shared = bot::x25519_shared(&secret, &epk).unwrap();
    let key = bot::hkdf32(&shared, &[], &join("key/call", &[&epk, &box_pub]));
    let fields: Vec<&[u8]> = ["install_id", "helper_id", "member", "device_id", "name", "idem"].iter().map(|k| route[*k].as_str().unwrap().as_bytes()).chain([&epk[..]]).collect();
    let aad = join("aad/call", &fields);
    let nonce = b64decode_str(s["nonce"].as_str().unwrap(), Some(12), "n").unwrap();
    let ct = b64decode_str(s["ct"].as_str().unwrap(), None, "c").unwrap();
    let (payload, _) = unplain(&gcm_open(&key, &nonce, &aad, &ct).unwrap()).unwrap();
    assert_eq!(payload["args"], json!({ "n": 1 }));
    let hk = key32(&m.v["keys"]["hk"]);
    assert_eq!(s["mac"], b64encode(&hmac(&hk, &mac_bytes("call", &aad, &nonce, &ct))).as_str());
    assert!(verify(&public_of(&device(&m.v)), &signed_bytes(&aad, &nonce, &ct), &b64decode_str(s["sig"].as_str().unwrap(), Some(64), "s").unwrap()));
    // And the reply, sealed with the key the call carried.
    let reply_key = b64decode_str(payload["reply_key"].as_str().unwrap(), Some(32), "r").unwrap();
    let reply_aad = join("aad/reply", &[route["install_id"].as_str().unwrap().as_bytes(), route["helper_id"].as_str().unwrap().as_bytes(), jti.as_bytes()]);
    let k = bot::hkdf32(&reply_key, &[], &join("key/reply", &[jti.as_bytes()]));
    let nonce = [3u8; 12];
    let ct = gcm_seal(&k, &nonce, &reply_aad, &plain(json!({ "ok": true }), &json!({ "iat": 1 }))).unwrap();
    let sig = SigningKey::from_bytes(&key32(&m.v["keys"]["helper_sign_seed"])).sign(&signed_bytes(&reply_aad, &nonce, &ct));
    let reply = json!({ "v": 1, "nonce": b64encode(&nonce), "ct": b64encode(&ct), "sig": b64encode(&sig.to_bytes()) });
    let got = m.run("openReply", json!({ "jti": jti, "reply": reply }));
    assert_eq!(got["value"], json!({ "ok": true }), "{got}");
    assert_eq!(m.run("openReply", json!({ "jti": jti, "reply": reply, "use": "job" }))["ok"], false);
    assert_eq!(m.run("openReply", json!({ "jti": "nope", "reply": reply }))["message"], "not a call of this device");
}

#[test]
fn pairs_reseals_and_keeps_notes() {
    let mut m = Member::new();
    let helper = SigningKey::from_bytes(&key32(&m.v["keys"]["helper_sign_seed"]));
    let box_pub = b64encode(&bot::x25519_public(&key32(&m.v["keys"]["helper_box_secret"])).unwrap());
    let code = m.run("newCode", json!({}))["value"]["code"].as_str().unwrap().to_owned();
    let c = parse_pair_code(&code).unwrap();
    let sign_pub = public_of(&helper);
    let mac = b64encode(&pair_mac(&c, helper.verifying_key().as_bytes(), &b64decode_str(&box_pub, Some(32), "b").unwrap(), &["files".into()]));
    let a = json!({ "code": code, "sign_pub": sign_pub, "box_pub": box_pub, "plugins": ["files"], "mac": mac, "ctx": m.v["channel_ctx"], "name": "Box", "tier": "first_party" });
    let done = m.run("confirm", a.clone());
    assert!(done["value"]["welcome"]["mac"].is_string() && done["value"]["record"]["epoch"] == 3, "{done}");
    let mut forged = a;
    forged["mac"] = json!(b64encode(&[0; 32]));
    assert_eq!(m.run("confirm", forged)["message"], "these keys did not come from the helper");
    let again = m.run("reseal", json!({ "ctx": m.v["channel_ctx"], "name": "Box 2" }));
    assert_eq!(again["value"]["rekey"]["epoch"], 3, "{again}");
    let note = m.run("sealNote", json!({ "value": { "b": 2, "a": 1 }, "ctx": m.v["channel_ctx"] }))["value"].clone();
    let open = m.run("openNote", json!({ "note": note, "ctx": m.v["channel_ctx"], "author_pub": public_of(&device(&m.v)) }));
    assert_eq!(open["value"], json!({ "a": 1, "b": 2 }), "{open}");
}

#[test]
fn refuses_other_keys_an_unchecked_helper_and_another_author() {
    let mut m = Member::new();
    m.pins.0.insert(format!("helper_pin_{}", m.v["channel_ctx"]["helper_id"].as_str().unwrap()), "x|y".into());
    assert_eq!(m.open_record(), json!({ "ok": false, "code": "MINIAPP_BAD_RECORD", "message": "this helper\u{2019}s keys changed" }));
    let mut m = Member::new();
    assert_eq!(m.run("sealCall", json!({ "route": m.v["call_route"], "args": {} }))["message"], "this helper is not checked yet");
    let other = public_of(&SigningKey::from_bytes(&[7; 32]));
    let r = m.run("openRecord", json!({ "ctx": m.v["channel_ctx"], "record": m.v["record"], "author_pub": other }));
    assert_eq!(r["message"], "signature");
}

#[test]
fn malformed_input_and_no_key_are_answers() {
    let mut m = Member::new();
    for (op, args) in [("checkPairing", json!("x")), ("confirm", json!({ "code": 1 })), ("openRecord", json!({})), ("sealCall", json!({ "route": {} })), ("openPost", Value::Null), ("run", json!({}))] {
        let r = m.run(op, args.clone());
        assert_eq!((r["ok"] == false, r["code"].as_str()), (true, Some("MINIAPP_BAD_INPUT")), "{op} {args} {r}");
    }
    let mut pins = Pins::default();
    let deps = Deps { channel_key: &|_, _| None, signer: Some(device(&v())), pins: &mut pins, now: 0 };
    let r = helper_call(&mut HelperState::default(), deps, &json!({ "op": "openNote", "args": { "ctx": v()["channel_ctx"], "note": { "epoch": 3 }, "author_pub": "x" } }));
    assert_eq!(r["code"], "MINIAPP_NO_KEY");
    let deps = Deps { channel_key: &|_, _| None, signer: None, pins: &mut pins, now: 0 };
    assert_eq!(helper_call(&mut HelperState::default(), deps, &json!({ "op": 1 }))["ok"], false);
}
