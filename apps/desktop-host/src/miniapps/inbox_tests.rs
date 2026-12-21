//! Electron's `inbox.test.ts`, case for case, against the SHARED vectors (packages/shared/miniapps/vectors/inbox-v1.json,
//! written by a reference implementation apart from every host), then the hostile cases of contract §16.3 to §16.5.
use super::*;
use crate::miniapps::inbox_core::{check_step, key_code, parse_cert, share_aad, unwrap_secret, verify_chain, ShareContext, SHARE_INFO};

fn v() -> Value {
    serde_json::from_str(include_str!("../../../../packages/shared/miniapps/vectors/inbox-v1.json")).unwrap()
}
fn s(v: &Value) -> &str {
    v.as_str().expect("string")
}
fn unhex(v: &Value) -> Vec<u8> {
    let h = s(v);
    (0..h.len() / 2).map(|i| u8::from_str_radix(&h[i * 2..i * 2 + 2], 16).unwrap()).collect()
}
fn b64hex(v: &Value) -> String {
    B64.encode(unhex(v))
}
fn channel() -> String {
    s(&v()["channel_id"]).into()
}
fn install() -> String {
    s(&v()["install_id"]).into()
}
fn good_chain(n: usize) -> Value {
    Value::Array(v()["good_chain"].as_array().unwrap()[..n].to_vec())
}
fn signed(chain: &Value) -> Vec<SignedCert> {
    chain.as_array().unwrap().iter().map(|c| SignedCert { cert: s(&c["cert"]).into(), sig: s(&c["sig"]).into() }).collect()
}

/// Random bytes handed out in order when queued (asking past the end, or for another size, fails the test).
fn source(queue: &mut Option<VecDeque<Vec<u8>>>) -> impl FnMut(&mut [u8]) + '_ {
    move |out| match queue {
        Some(q) => out.copy_from_slice(&q.pop_front().expect("more randomness asked for than the vector has")),
        None => {
            use rand_core::RngCore;
            rand_core::OsRng.fill_bytes(out)
        }
    }
}

/// One member's device `n` of the vectors, with its own vault.
struct Dev {
    n: usize,
    vault: Vault,
    state: InboxState,
    now: i64,
    random: Option<VecDeque<Vec<u8>>>,
    wrap: Option<VecDeque<Vec<u8>>>,
    user: String,
    device: String,
    ik: String,
}
fn key_of(n: usize) -> SigningKey {
    SigningKey::from_bytes(&unhex(&v()["identities"][n]["seed_hex"]).try_into().unwrap())
}
impl Dev {
    fn new(n: usize) -> Dev {
        let me = v()["identities"][n].clone();
        Dev {
            n, vault: Vault::in_memory([9; 32]), state: InboxState::default(), now: 1_800_000_000_000, random: None, wrap: None,
            user: s(&me["user_id"]).into(), device: s(&me["device_id"]).into(), ik: s(&me["pub_b64"]).into(),
        }
    }
    fn prekey(&self) -> [u8; 32] {
        unhex(&v()["signed_prekeys"][self.n]["seed_hex"]).try_into().unwrap()
    }
    fn spk(&self) -> Value {
        let public = B64.decode(s(&v()["signed_prekeys"][self.n]["pub_b64"])).unwrap();
        json!({ "public": B64.encode(&public), "signature": B64.encode(key_of(self.n).sign(&public).to_bytes()) })
    }
    fn reader(&self, with_spk: bool) -> Value {
        let mut d = json!({ "id": self.device, "ik": self.ik });
        if with_spk {
            d["spk"] = self.spk();
        }
        json!({ "u": self.user, "d": [d] })
    }
    fn give_form_key(&mut self, generation: usize) {
        let k = v()["form_keys"][generation - 1].clone();
        let name = format!("miniapp_inbox_key:{}:{}:{}", self.user, install(), s(&k["pub_hash"]));
        self.vault.set(&name, &json!({ "g": generation, "k": k["seed_hex"] }).to_string()).unwrap();
    }
    fn who(&self) -> Value {
        json!({ "channel_id": channel(), "install_id": install(), "me": { "user_id": self.user, "device_id": self.device } })
    }
    /// `who` plus `extra`, run as the engine would.
    fn call(&mut self, op: &str, extra: Value) -> HostResult<Value> {
        let mut args = self.who();
        for (k, value) in extra.as_object().unwrap() {
            args[k] = value.clone();
        }
        let prekeys = vec![Zeroizing::new(self.prekey())];
        let mut random = source(&mut self.random);
        let mut wrap_random = source(&mut self.wrap);
        let mut deps = Deps { vault: &mut self.vault, signer: Some(key_of(self.n)), prekeys, now: self.now, random: &mut random, wrap_random: &mut wrap_random };
        run(&mut self.state, &mut deps, op, Some(&args))
    }
    fn ok(&mut self, op: &str, extra: Value) -> Value {
        self.call(op, extra).unwrap_or_else(|e| panic!("{op}: {e}"))
    }
}

fn item() -> Value {
    let x = v()["submission"].clone();
    let c = x["ctx"].clone();
    json!({
        "id": c["submission_id"], "box": c["box"], "author_user_id": c["author_user_id"], "author_device_id": c["author_device_id"],
        "g": c["generation"], "cert_hash": c["cert_hash"], "t": c["sent_at"], "nonce": b64hex(&x["nonce_hex"]), "ct": b64hex(&x["ct_hex"]),
        "wrapped": b64hex(&x["w_hex"]), "sig": b64hex(&x["sig_hex"]), "author_ik": v()["identities"][4]["pub_b64"],
    })
}
fn open_one(d: &mut Dev, item: Value) -> Value {
    d.ok("open", json!({ "items": [item] }))["items"][0].clone()
}

#[test]
fn certificate_chains_of_the_shared_vectors() {
    for case in v()["chain_cases"].as_array().unwrap() {
        let pin = case.get("pin").filter(|p| p.is_object()).map(|p| (p["n"].as_i64().unwrap(), s(&p["hash"]).to_owned()));
        let got = verify_chain(&signed(&case["chain"]), &channel(), &install(), pin.as_ref().map(|(n, h)| (*n, h.as_str())));
        let expect = s(&case["expect"]);
        match got {
            Ok(out) => {
                assert_eq!(expect, "ok", "{}", case["name"]);
                if let Some(resets) = case.get("resets") {
                    assert_eq!(json!(out.resets), *resets, "{}", case["name"]);
                }
            }
            Err(e) => assert_eq!(e.reason, expect, "{}", case["name"]),
        }
    }
    // An empty answer after a pin is a rollback, and a second genesis never follows.
    assert_eq!(verify_chain(&[], &channel(), &install(), Some((1, "x"))).unwrap_err().reason, "rollback");
    let first = parse_cert(s(&v()["good_chain"][0]["cert"])).unwrap();
    assert!(check_step(Some((&first, "x")), &first).is_err());
    assert_eq!(key_code(&"0".repeat(64)), "0000 0000 0000 0000 0000");
}

#[test]
fn setting_up_and_letting_a_second_reader_in_equals_the_vector() {
    let x = v();
    let c1 = parse_cert(s(&x["good_chain"][0]["cert"])).unwrap();
    let mut a = Dev::new(0);
    a.now = c1.t;
    a.random = Some([unhex(&x["form_keys"][0]["seed_hex"])].into());
    let (reader_a, reader_a_spk) = (a.reader(false), a.reader(true));
    let made = a.ok("makeCert", json!({ "certs": [], "kind": "genesis", "readers": [reader_a] }));
    assert_eq!(json!({ "cert": made["cert"], "sig": made["sig"] }), x["good_chain"][0]);
    assert_eq!(made["shares"], json!([]));

    let c2 = parse_cert(s(&x["good_chain"][1]["cert"])).unwrap();
    let mut b = Dev::new(1);
    let mut a2 = Dev::new(0);
    a2.now = c2.t;
    a2.wrap = Some([unhex(&x["share"]["eph_seed_hex"]), unhex(&x["share"]["nonce_hex"])].into());
    a2.give_form_key(1);
    let added = a2.ok("makeCert", json!({ "certs": good_chain(1), "kind": "change", "readers": [reader_a_spk, b.reader(true)] }));
    assert_eq!(json!({ "cert": added["cert"], "sig": added["sig"] }), x["good_chain"][1]);
    assert_eq!(added["shares"], json!([{ "g": 1, "to_user_id": b.user, "to_device_id": b.device, "wrapped": b64hex(&x["share"]["out_hex"]) }]));
    let share = json!({ "g": 1, "by_user_id": a2.user, "by_device_id": a2.device, "wrapped": added["shares"][0]["wrapped"] });
    assert_eq!(b.ok("takeShares", json!({ "certs": good_chain(2), "shares": [share] })), json!({ "have": [1] }));

    let secret = unwrap_secret(&b.prekey(), SHARE_INFO, &unhex(&x["share"]["aad_hex"]), &unhex(&x["share"]["out_hex"])).unwrap();
    assert_eq!(*secret, unhex(&x["share"]["secret_hex"]));
    let c = &x["share"]["ctx"];
    let aad = share_aad(&ShareContext {
        install_id: s(&c["install_id"]), generation: 1, pub_hash: s(&c["pub_hash"]), to_user_id: s(&c["to_user_id"]),
        to_device_id: s(&c["to_device_id"]), by_user_id: s(&c["by_user_id"]), by_device_id: s(&c["by_device_id"]),
    });
    assert_eq!(aad, unhex(&x["share"]["aad_hex"]));
}

#[test]
fn sending_an_answer_with_a_file_equals_the_vector() {
    let x = v();
    let (sub, file) = (x["submission"].clone(), x["file"].clone());
    let mut author = Dev::new(4);
    author.now = sub["ctx"]["sent_at"].as_i64().unwrap();
    author.random = Some([unhex(&file["key_hex"]), unhex(&file["nonce_hex"]), unhex(&sub["key_hex"]), unhex(&sub["nonce_hex"])].into());
    author.wrap = Some([unhex(&sub["w_eph_seed_hex"]), unhex(&sub["w_nonce_hex"])].into());
    let sealed = author.ok("sealFile", json!({ "box": sub["ctx"]["box"], "file_id": file["file_id"], "bytes": b64hex(&file["plaintext_hex"]), "name": sub["files"][0]["name"], "mime": sub["files"][0]["mime"] }));
    assert_eq!(sealed["sealed"], json!(b64hex(&file["ct_hex"])));
    let out = author.ok("seal", json!({
        "certs": good_chain(2), "cert_hash": sub["ctx"]["cert_hash"], "box": sub["ctx"]["box"], "submission_id": sub["ctx"]["submission_id"],
        "body": sub["body"], "file_ids": [file["file_id"]], "a": sub["h"]["a"],
    }));
    assert_eq!(out["ct"], json!(b64hex(&sub["ct_hex"])));
    assert_eq!(out["wrapped"], json!(b64hex(&sub["w_hex"])));
    assert_eq!(out["sig"], json!(b64hex(&sub["sig_hex"])));
    assert_eq!((out["g"].clone(), out["cert_hash"].clone(), out["t"].clone()), (json!(1), sub["ctx"]["cert_hash"].clone(), sub["ctx"]["sent_at"].clone()));
    // The sending device reads its own answer back without holding the form key.
    let mine = open_one(&mut author, item());
    assert_eq!((mine["body"].clone(), mine["a"].clone(), mine["signed"].clone()), (sub["body"].clone(), sub["h"]["a"].clone(), json!(true)));
}

#[test]
fn a_reader_opens_it_the_file_and_writes_a_reason_equal_to_the_vector() {
    let x = v();
    let (sub, file, reason) = (x["submission"].clone(), x["file"].clone(), x["reason"].clone());
    let mut r = Dev::new(0);
    r.give_form_key(1);
    r.random = Some([unhex(&reason["nonce_hex"])].into());
    let got = open_one(&mut r, item());
    assert_eq!(got, json!({
        "id": sub["ctx"]["submission_id"], "body": sub["body"], "a": sub["h"]["a"], "signed": true,
        "files": [{ "id": file["file_id"], "name": "proof.webp", "mime": "image/webp", "size": sub["files"][0]["size"] }],
    }));
    let ask = json!({ "submission_id": sub["ctx"]["submission_id"], "file_id": file["file_id"], "sealed": b64hex(&file["ct_hex"]) });
    let opened = r.ok("openFile", ask.clone());
    assert_eq!(opened["bytes"], json!(b64hex(&file["plaintext_hex"])));
    let mut swapped = unhex(&file["ct_hex"]);
    swapped[0] ^= 1;
    let mut bad_ask = ask;
    bad_ask["sealed"] = json!(B64.encode(swapped));
    assert!(r.call("openFile", bad_ask).unwrap_err().message.contains("not the file"));

    let rev = reason["ctx"]["rev"].clone();
    let sealed = r.ok("sealReason", json!({ "item": item(), "rev": rev, "reason": reason["text"] }));
    assert_eq!(sealed["ct"], json!(b64hex(&reason["ct_hex"])));
    assert_eq!(sealed["sig"], json!(b64hex(&reason["sig_hex"])));
    let mut stored = sealed.clone();
    stored["by_user_id"] = json!(r.user);
    stored["by_device_id"] = json!(r.device);
    let ik = r.ik.clone();
    assert_eq!(r.ok("openReason", json!({ "item": item(), "rev": 1, "reason": stored, "by_ik": ik })), json!({ "reason": reason["text"] }));
    // Replayed against another revision, or signed by somebody else: nothing.
    assert_eq!(r.ok("openReason", json!({ "item": item(), "rev": 2, "reason": stored, "by_ik": ik })), json!({ "reason": null }));
    assert_eq!(r.ok("openReason", json!({ "item": item(), "rev": 1, "reason": stored, "by_ik": v()["identities"][3]["pub_b64"] })), json!({ "reason": null }));
}

fn reader_of_generation_one() -> Dev {
    let mut r = Dev::new(0);
    r.give_form_key(1);
    r
}

#[test]
fn somebody_who_is_not_a_reader_opens_nothing_and_can_not_sign_the_list() {
    let mut stranger = Dev::new(5);
    let got = open_one(&mut stranger, item());
    assert_eq!((got["body"].clone(), got["files"].clone(), got["signed"].clone()), (Value::Null, json!([]), json!(false)));
    let me = stranger.reader(true);
    assert!(stranger.call("makeCert", json!({ "certs": good_chain(2), "kind": "change", "readers": [me] })).unwrap_err().message.contains("not on the reader list"));
    let share = json!({ "g": 1, "by_user_id": v()["identities"][0]["user_id"], "by_device_id": v()["identities"][0]["device_id"], "wrapped": b64hex(&v()["share"]["out_hex"]) });
    assert_eq!(stranger.ok("takeShares", json!({ "certs": good_chain(2), "shares": [share] })), json!({ "have": [] }));
}

#[test]
fn any_field_the_server_moves_makes_the_answer_unreadable() {
    let mut r = reader_of_generation_one();
    for case in v()["open_fail"].as_array().unwrap() {
        let c = &case["ctx"];
        let mut changed = item();
        for (to, from) in [("box", "box"), ("author_user_id", "author_user_id"), ("author_device_id", "author_device_id"), ("id", "submission_id"), ("g", "generation"), ("cert_hash", "cert_hash"), ("t", "sent_at")] {
            changed[to] = c[from].clone();
        }
        let mut args = r.who();
        args["channel_id"] = c["channel_id"].clone();
        args["install_id"] = c["install_id"].clone();
        args["items"] = json!([changed]);
        let got = r.ok("open", args);
        assert_eq!(got["items"][0]["body"], Value::Null, "{}", case["name"]);
    }
}

#[test]
fn a_forged_author_does_not_come_out_signed() {
    let mut r = reader_of_generation_one();
    let mut forged = item();
    forged["author_ik"] = v()["identities"][3]["pub_b64"].clone();
    assert_eq!(open_one(&mut r, forged)["signed"], json!(false));
}

#[test]
fn the_send_is_refused_when_the_list_moved_was_rolled_back_or_was_swapped() {
    let x = v();
    let sub = x["submission"].clone();
    let send = |d: &mut Dev, certs: Value| {
        d.call("seal", json!({ "certs": certs, "cert_hash": sub["ctx"]["cert_hash"], "box": "f12", "submission_id": sub["ctx"]["submission_id"], "body": {}, "a": sub["h"]["a"] }))
    };
    let mut a = Dev::new(4);
    let moved = send(&mut a, good_chain(3)).unwrap_err();
    assert_eq!(moved.code, INBOX_KEY_CHANGED);
    assert!(moved.message.contains("changed since it was shown"));
    assert!(send(&mut a, good_chain(2)).unwrap_err().message.starts_with("rollback"));

    let forked = x["chain_cases"].as_array().unwrap().iter().find(|c| c["expect"] == "fork").unwrap()["chain"].clone();
    let mut b = Dev::new(5);
    b.ok("verify", json!({ "certs": good_chain(2) }));
    assert!(b.call("verify", json!({ "certs": forked })).unwrap_err().message.starts_with("fork"));
    b.ok("forget", json!({}));
    assert_eq!(b.ok("verify", json!({ "certs": forked }))["n"], json!(2));
}

#[test]
fn a_removal_only_takes_devices_away_and_the_removed_reader_gets_no_new_key() {
    let x = v();
    let sub = x["submission"].clone();
    let mut a = reader_of_generation_one();
    let mut b = Dev::new(1);
    let (ra, rb, rc) = (a.reader(true), b.reader(true), Dev::new(2).reader(true));
    let remove = |a: &mut Dev, readers: Value| a.call("makeCert", json!({ "certs": good_chain(2), "kind": "change", "mode": "removal", "readers": readers, "history": true }));
    assert!(remove(&mut a, json!([ra, rb, rc])).unwrap_err().message.contains("only takes devices away"));
    assert!(remove(&mut a, json!([ra, rb])).unwrap_err().message.contains("only takes devices away"));
    let out = remove(&mut a, json!([ra])).unwrap();
    assert_eq!((out["n"].clone(), out["g"].clone(), out["shares"].clone()), (json!(3), json!(2), json!([])));
    let mut chain3 = good_chain(2);
    chain3.as_array_mut().unwrap().push(json!({ "cert": out["cert"], "sig": out["sig"] }));
    let view = a.ok("verify", json!({ "certs": chain3 }));
    assert_eq!((view["g"].clone(), view["has_key"].clone(), view["have"].clone()), (json!(2), json!(true), json!([1, 2])));
    // An answer sent after the removal is closed to the removed reader, who still holds only generation 1.
    b.give_form_key(1);
    let mut author = Dev::new(4);
    let sealed = author.ok("seal", json!({ "certs": chain3, "cert_hash": view["hash"], "box": "f12", "submission_id": sub["ctx"]["submission_id"], "body": { "q": "later" }, "a": sub["h"]["a"] }));
    let mut later = item();
    for (k, value) in sealed.as_object().unwrap() {
        later[k] = value.clone();
    }
    later["box"] = json!("f12");
    assert_eq!(open_one(&mut b, later.clone())["body"], Value::Null);
    assert_eq!(open_one(&mut a, later)["body"], json!({ "q": "later" }));
}

#[test]
fn a_device_whose_prekey_is_not_signed_by_the_listed_identity_gets_no_share() {
    let mut a = reader_of_generation_one();
    let b = Dev::new(1);
    let ra = a.reader(true);
    let lying = json!({ "u": b.user, "d": [{ "id": b.device, "ik": b.ik, "spk": Dev::new(3).spk() }] });
    let out = a.ok("makeCert", json!({ "certs": good_chain(1), "kind": "change", "readers": [ra, lying] }));
    assert_eq!(out["shares"], json!([]));
    assert_eq!(out["unshared"], json!([b.device]));
}

#[test]
fn a_share_whose_key_does_not_match_the_certificate_is_not_kept() {
    let mut b = Dev::new(1);
    let mut other = Dev::new(0);
    let (ro, rb) = (other.reader(true), b.reader(true));
    let fake = other.ok("makeCert", json!({ "certs": [], "kind": "genesis", "readers": [ro, rb] }));
    let share = json!({ "g": 1, "by_user_id": other.user, "by_device_id": other.device, "wrapped": fake["shares"][0]["wrapped"] });
    assert_eq!(b.ok("takeShares", json!({ "certs": good_chain(2), "shares": [share] })), json!({ "have": [] }));
}

#[test]
fn bad_input_is_refused_never_guessed_at() {
    let mut a = Dev::new(0);
    assert_eq!(a.call("nope", json!({})).unwrap_err().message, "op");
    assert_eq!(a.call("__proto__", json!({})).unwrap_err().message, "op");
    {
        let (mut q1, mut q2) = (None, None);
        let (mut random, mut wrap_random) = (source(&mut q1), source(&mut q2));
        let mut deps = Deps { vault: &mut a.vault, signer: None, prekeys: Vec::new(), now: 0, random: &mut random, wrap_random: &mut wrap_random };
        assert_eq!(run(&mut a.state, &mut deps, "verify", None).unwrap_err().message, "args");
    }
    assert_eq!(a.call("verify", json!({ "install_id": "a:b", "certs": [] })).unwrap_err().message, "install_id");
    assert_eq!(a.ok("verify", json!({ "certs": [] })), json!({ "n": 0 }));
    let nobody = a.call("seal", json!({ "certs": [], "cert_hash": "x", "box": "b", "submission_id": "s", "body": {}, "a": v()["submission"]["h"]["a"] }));
    assert!(nobody.unwrap_err().message.contains("set the form up"));
}
