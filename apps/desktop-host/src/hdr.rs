//! HDR screen share decisions — a port of `electron/hdr-share.ts`.
//!
//! Electron's HDR path is OFF unless `CIPHERLINE_HDR_SHARE=auto|force`, because
//! it has never been verified on a real HDR PC. Next has no HDR capture addon
//! at all, so with the pref on it answers `no_native`; either way the page falls
//! back to the ordinary SDR share, exactly as Electron does at its default.

use serde_json::{json, Value};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Pref { Off, Auto, Force }

/// `parseHdrSharePref`: only `auto` / `force` (trimmed, any case) turn it on.
pub fn parse_pref(v: Option<&str>) -> Pref {
    match v.unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "auto" => Pref::Auto,
        "force" => Pref::Force,
        _ => Pref::Off,
    }
}

/// `screenIndexFromSourceId`: `screen:<1-2 digits>:<digits>` only.
pub fn screen_index(id: &Value) -> Option<u32> {
    let s = id.as_str()?;
    let rest = s.strip_prefix("screen:")?;
    let (idx, tail) = rest.split_once(':')?;
    let digits = |t: &str| !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit());
    if idx.len() > 2 || !digits(idx) || !digits(tail) { return None; }
    idx.parse().ok()
}

/// `decideHdrShare`, returning the same `{use, reason, hdr, display}` object.
pub fn decide(platform: &str, pref: Pref, source_id: &Value, native: bool, displays: &[Value]) -> Value {
    let no = |reason: &str, hdr: Value, display: Value| json!({ "use": false, "reason": reason, "hdr": hdr, "display": display });
    if platform != "win32" { return no("not_windows", Value::Null, Value::Null); }
    let Some(index) = screen_index(source_id) else { return no("window_source", Value::Null, Value::Null) };
    let display = displays.iter().find(|d| d["index"].as_u64() == Some(index as u64)).cloned();
    let hdr = display.as_ref().map(|d| d["hdr"].clone()).unwrap_or(Value::Null);
    let dv = display.clone().unwrap_or(Value::Null);
    if pref == Pref::Off { return no("off", hdr, dv); }
    if !native { return no("no_native", hdr, dv); }
    let Some(d) = display else { return no("display_unknown", Value::Null, Value::Null) };
    let is_hdr = d["hdr"].as_bool() == Some(true);
    if !is_hdr && pref != Pref::Force { return no("sdr_display", json!(false), d); }
    if d["sameAdapterAsDefault"].as_bool() != Some(true) { return no("cross_adapter", d["hdr"].clone(), d); }
    let rot = d["rotation"].as_u64();
    if rot != Some(0) && rot != Some(1) { return no("rotated", d["hdr"].clone(), d); }
    json!({ "use": true, "reason": if is_hdr { "hdr" } else { "forced" }, "hdr": d["hdr"], "display": d })
}

/// The `share:hdr-probe` reply: the decision with the display trimmed to what the page reads.
pub fn probe_reply(decision: &Value) -> Value {
    let d = &decision["display"];
    let display = if d.is_null() { Value::Null } else {
        json!({ "width": d["width"], "height": d["height"], "sdrWhiteNits": d["sdrWhiteNits"], "maxLuminance": d["maxLuminance"], "bitsPerColor": d["bitsPerColor"] })
    };
    json!({ "use": decision["use"], "reason": decision["reason"], "hdr": decision["hdr"], "display": display })
}

/// What Next's host answers: no HDR addon and no HDR display list, so never `use`.
pub fn host_probe(source_id: &Value) -> Value {
    let pref = parse_pref(std::env::var("CIPHERLINE_HDR_SHARE").ok().as_deref());
    probe_reply(&decide(if cfg!(windows) { "win32" } else { std::env::consts::OS }, pref, source_id, false, &[]))
}

/// `share:hdr-start`: `bad_source` for a non-screen id, else the decision's reason.
pub fn host_start(source_id: &Value) -> Value {
    if screen_index(source_id).is_none() { return json!({ "ok": false, "error": "bad_source" }); }
    let pref = parse_pref(std::env::var("CIPHERLINE_HDR_SHARE").ok().as_deref());
    let d = decide(if cfg!(windows) { "win32" } else { std::env::consts::OS }, pref, source_id, false, &[]);
    json!({ "ok": false, "error": d["reason"] })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fx() -> Value { serde_json::from_str(include_str!("../tests/fixtures/hdr.json")).unwrap() }

    #[test]
    fn decisions_match_electron() {
        let f = fx();
        let sets: Vec<Vec<Value>> = f["displaySets"].as_array().unwrap().iter().map(|s| s.as_array().unwrap().clone()).collect();
        let mut n = 0;
        for c in f["decisions"].as_array().unwrap() {
            let pref = parse_pref(c["pref"].as_str());
            let got = decide(c["platform"].as_str().unwrap(), pref, &c["sourceId"], c["nativeAvailable"].as_bool().unwrap(), &sets[c["di"].as_u64().unwrap() as usize]);
            assert_eq!(got, c["out"], "case {c}");
            n += 1;
        }
        assert_eq!(n, 288);
    }

    #[test]
    fn prefs_and_ids_match_electron() {
        let f = fx();
        for c in f["prefs"].as_array().unwrap() {
            let want = match c["out"].as_str().unwrap() { "auto" => Pref::Auto, "force" => Pref::Force, _ => Pref::Off };
            assert_eq!(parse_pref(c["v"].as_str()), want, "{c}");
        }
        for c in f["ids"].as_array().unwrap() {
            assert_eq!(screen_index(&c["v"]).map(|i| json!(i)).unwrap_or(Value::Null), c["out"], "{c}");
        }
    }

    #[test]
    fn decisions_cover_every_reason() {
        // Negative control: the grid must actually reach every branch, or the
        // match test above would pass on a port that skips one.
        let f = fx();
        let mut seen: Vec<String> = f["decisions"].as_array().unwrap().iter().map(|c| c["out"]["reason"].as_str().unwrap().to_string()).collect();
        seen.sort(); seen.dedup();
        assert_eq!(seen, ["cross_adapter", "display_unknown", "forced", "hdr", "no_native", "not_windows", "off", "rotated", "sdr_display", "window_source"]);
    }

    #[test]
    fn next_never_uses_hdr() {
        assert_eq!(host_start(&json!("window:1:0")), json!({ "ok": false, "error": "bad_source" }));
        assert_eq!(host_probe(&json!("screen:0:0"))["use"], json!(false));
    }
}
