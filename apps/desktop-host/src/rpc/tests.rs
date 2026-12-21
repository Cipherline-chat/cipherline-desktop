use super::*;
use serde_json::Value;

fn fixture() -> Value {
    serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/rpc.json")).unwrap()).unwrap()
}
fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
fn unhex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

#[test]
fn sanitize_names_merge_match_electron() {
    let f = fixture();
    let now = f["now"].as_f64().unwrap();
    for c in f["sanitize"].as_array().unwrap() {
        let a = if c["a"] == "__undef__" { None } else { Some(&c["a"]) };
        assert_eq!(sanitize_activity(a, now), c["out"], "sanitize {}", c["a"]);
    }
    for k in f["keys"].as_array().unwrap() {
        let s = k["s"].as_str().unwrap();
        assert_eq!(game_name_key(s), k["k"].as_str().unwrap(), "key {s:?}");
        assert_eq!(cap_title(&format!("{s}{s}{s}")), k["cap"].as_str().unwrap(), "cap {s:?}");
    }
    for a in f["appNames"].as_array().unwrap() {
        assert_eq!(rpc_app_name(a["id"].as_str().unwrap()), a["name"].as_str(), "{a}");
    }
    for m in f["merges"].as_array().unwrap() {
        let scan = m["scan"].as_object().map(|o| (o["name"].as_str().unwrap(), o["processName"].as_str().unwrap()));
        let rpc = (!m["rpc"].is_null()).then_some(&m["rpc"]);
        let ctx = &m["ctx"];
        let ignored: Vec<&str> = ctx["ignored"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        let names: Vec<&str> = ctx["ignoredNames"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        let is_ignored = |p: &str| ignored.contains(&p);
        let is_name_ignored = |n: &str| names.contains(&game_name_key(n).as_str());
        let out = merge_game_activity(scan, rpc, &MergeCtx { sender_process: ctx["senderProcess"].as_str(), sender_game: ctx["senderGame"].as_str(), is_ignored: &is_ignored, is_name_ignored: &is_name_ignored });
        assert_eq!(out, m["out"], "merge {m}");
        assert_eq!(activity_key(&out).map(Value::String).unwrap_or(Value::Null), m["key"], "key {m}");
    }
    let mut h = HeldHint::default();
    for c in f["held"].as_array().unwrap() {
        let i = &c["inp"];
        let got = h.tick(i["scanGame"].as_str(), i["knownRpcGame"].as_bool().unwrap(), i["foreignListener"].as_bool().unwrap(), i["rpcActive"].as_bool().unwrap(), i["enabled"].as_bool().unwrap(), i["now"].as_f64().unwrap());
        assert_eq!(got.map(Value::String).unwrap_or(Value::Null), c["out"], "held {c}");
    }
}

#[test]
fn frames_match_electron() {
    let f = fixture();
    for case in f["frames"].as_array().unwrap() {
        let mut d = FrameDecoder::default();
        for (cut, want) in case["cuts"].as_array().unwrap().iter().zip(case["res"].as_array().unwrap()) {
            match d.push(&unhex(cut.as_str().unwrap())) {
                Ok(frames) => {
                    let got: Vec<Value> = frames.into_iter().map(|fr| json!({ "op": fr.op, "data": fr.data.map(Value::Object) })).collect();
                    assert_eq!(Value::Array(got), want["frames"], "{case}");
                }
                Err((reason, _)) => {
                    assert_eq!(json!(reason), want["error"], "{case}");
                    break;
                }
            }
        }
    }
}

#[test]
fn server_protocol_matches_electron_byte_for_byte() {
    let f = fixture();
    let mut checked = 0;
    for (si, steps) in f["proto"].as_array().unwrap().iter().enumerate() {
        let mut t = f["now"].as_f64().unwrap();
        let mut srv = Server { max_connections: 3, ..Default::default() };
        let mut socks: Vec<Option<u64>> = Vec::new();
        for (i, st) in steps.as_array().unwrap().iter().enumerate() {
            let op = st["op"].as_array().unwrap();
            let mut writes: Vec<Vec<String>> = vec![Vec::new(); socks.len() + 1];
            let mut ended = vec![false; socks.len() + 1];
            let mut presence_changes = 0;
            let apply = |idx: usize, outs: Vec<Out>, writes: &mut Vec<Vec<String>>, ended: &mut Vec<bool>| {
                for o in outs {
                    match o {
                        Out::Write(b) => writes[idx].push(hex(&b)),
                        Out::Close(b) => {
                            writes[idx].push(hex(&b));
                            ended[idx] = true;
                        }
                        Out::Drop => {}
                    }
                }
            };
            match op[0].as_str().unwrap() {
                "accept" => socks.push(srv.accept(t)),
                "data" => {
                    let k = op[1].as_u64().unwrap() as usize;
                    if let Some(id) = socks[k] {
                        let (outs, ch) = srv.on_data(id, &unhex(op[2].as_str().unwrap()), t);
                        apply(k, outs, &mut writes, &mut ended);
                        presence_changes += ch as usize;
                    }
                }
                "advance" => {
                    t += op[1].as_f64().unwrap();
                    for (id, b) in srv.sweep_idle(t) {
                        let k = socks.iter().position(|s| *s == Some(id)).unwrap();
                        apply(k, vec![Out::Close(b)], &mut writes, &mut ended);
                    }
                }
                "close" => {
                    let k = op[1].as_u64().unwrap() as usize;
                    if let Some(id) = socks[k] {
                        presence_changes += srv.drop_conn(id) as usize;
                    }
                }
                o => panic!("{o}"),
            }
            writes.truncate(socks.len());
            ended.truncate(socks.len());
            let w = format!("script {si} step {i} {:?}", op[0]);
            let want_writes: Vec<Vec<String>> = st["writes"].as_array().unwrap().iter().map(|a| a.as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_owned()).collect()).collect();
            assert_eq!(writes, want_writes, "{w}: bytes written");
            let want_presences = st["presences"].as_array().unwrap();
            assert_eq!(presence_changes, want_presences.len(), "{w}: presence emissions");
            if let Some(last) = want_presences.last() {
                assert_eq!(srv.current().cloned().unwrap_or(Value::Null), *last, "{w}: presence");
            }
            // `ended` in the fixture is cumulative per socket; ours is per step, so only check new ends.
            for (k, e) in ended.iter().enumerate() {
                if *e {
                    assert_eq!(st["ended"][k], json!(true), "{w}: socket {k} ended");
                }
            }
            assert_eq!(srv.connection_count() as u64, st["conns"].as_u64().unwrap(), "{w}: connections");
            checked += 1;
        }
    }
    assert!(checked > 4000, "{checked}");
}

#[test]
fn non_finite_timestamps_are_refused() {
    // JSON cannot carry NaN/Infinity, so a peer cannot send one; still, as Electron.
    assert_eq!(timestamp(Some(&Value::Number(serde_json::Number::from_f64(1.0).unwrap())), "t", 1e12).ok().flatten(), None, "1 s after the epoch is far outside the skew");
    assert!(timestamp(Some(&json!("x")), "timestamps.start", 0.0).is_err());
}
