//! Crash records for the issue reporter: port of the record half of Electron's
//! `electron/diagnostics.ts` (crash builders, signature, the pending list, the
//! unclean-exit session marker).
//!
//! Records are process-level facts only (kind, process type, Chromium's reason
//! enum, exit code, version, time): no dumps, no content. The page offers to send
//! them on the next boot ("Cipherline closed unexpectedly"); nothing is uploaded
//! from the host. At most 5 are kept; a repeat of the same signature is merged.

use serde_json::{json, Map, Value};

pub const MAX_PENDING_CRASHES: usize = 5;
pub const UNCLEAN_EXIT_MARKER_FILE: &str = "diag-session.json";
const CRASH_REASONS: [&str; 5] = ["crashed", "oom", "launch-failed", "integrity-failure", "abnormal-exit"];
const KINDS: [&str; 5] = ["renderer_gone", "child_process_gone", "main_exception", "renderer_exception", "unclean_exit"];
const HANDLED: [&str; 3] = ["recovered", "restart_prompted", "not_in_call"];

/// `new Date(ms).toISOString()`.
pub fn iso(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Civil-from-days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3600, rem % 3600 / 60, rem % 60, ms % 1000)
}
/// "2026-11-18T11:06:40.123Z" -> ms since the epoch.
pub fn parse_iso_ms(s: &str) -> Option<u64> {
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (n(0..4)?, n(5..7)?, n(8..10)?, n(11..13)?, n(14..16)?, n(17..19)?);
    let ms = if s.as_bytes().get(19) == Some(&b'.') { s.get(20..23).and_then(|x| x.trim_end_matches('Z').parse::<i64>().ok()).unwrap_or(0) } else { 0 };
    let (y2, m2) = if mo <= 2 { (y - 1, mo + 9) } else { (y, mo - 3) };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * m2 + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    u64::try_from(((days * 86_400 + h * 3600 + mi * 60 + se) * 1000) + ms).ok()
}

fn is_iso(s: &str) -> bool {
    let b = s.as_bytes();
    let digits = |r: std::ops::Range<usize>| r.clone().all(|i| b.get(i).is_some_and(u8::is_ascii_digit));
    let base = b.len() >= 20 && digits(0..4) && b[4] == b'-' && digits(5..7) && b[7] == b'-' && digits(8..10) && b[10] == b'T' && digits(11..13) && b[13] == b':' && digits(14..16) && b[16] == b':' && digits(17..19);
    if !base {
        return false;
    }
    match &b[19..] {
        [b'Z'] => true,
        [b'.', rest @ ..] => rest.len() >= 2 && rest.len() <= 4 && rest[rest.len() - 1] == b'Z' && rest[..rest.len() - 1].iter().all(u8::is_ascii_digit),
        _ => false,
    }
}
/// `VERSION_RE`: `^\d{1,4}\.\d{1,4}\.\d{1,6}(?:[-+][0-9A-Za-z.-]{1,40})?$`
fn is_version(s: &str) -> bool {
    let (core, tail) = match s.find(['-', '+']) {
        Some(i) => (&s[..i], Some(&s[i + 1..])),
        None => (s, None),
    };
    let p: Vec<&str> = core.split('.').collect();
    let num = |x: &str, max: usize| !x.is_empty() && x.len() <= max && x.bytes().all(|c| c.is_ascii_digit());
    p.len() == 3 && num(p[0], 4) && num(p[1], 4) && num(p[2], 6) && tail.is_none_or(|t| (1..=40).contains(&t.len()) && t.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'.' || c == b'-'))
}
fn is_process_type(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 40 && b[0].is_ascii_alphabetic() && b.iter().all(|c| c.is_ascii_alphabetic() || *c == b' ' || *c == b'-')
}
fn is_reason(s: &str) -> bool {
    (1..=40).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_lowercase() || c == b'-')
}

fn base(kind: &str, process_type: &str, reason: &str, exit: Option<i64>, now_ms: u64, version: &str) -> Value {
    let mut m = Map::new();
    m.insert("kind".into(), json!(kind));
    m.insert("process_type".into(), json!(process_type));
    m.insert("reason".into(), json!(reason));
    if let Some(e) = exit {
        m.insert("exit_code".into(), json!(e));
    }
    m.insert("occurred_at".into(), json!(iso(now_ms)));
    if is_version(version) {
        m.insert("app_version_at_crash".into(), json!(version));
    }
    Value::Object(m)
}

/// `crashFromRenderGone`: only a crash reason makes a record.
pub fn from_render_gone(reason: &str, exit: Option<i64>, now_ms: u64, version: &str) -> Option<Value> {
    CRASH_REASONS.contains(&reason).then(|| base("renderer_gone", "renderer", reason, exit, now_ms, version))
}
/// `crashFromChildGone`.
pub fn from_child_gone(process_type: &str, reason: &str, exit: Option<i64>, now_ms: u64, version: &str) -> Option<Value> {
    let pt = if is_process_type(process_type) { process_type } else { "unknown" };
    CRASH_REASONS.contains(&reason).then(|| base("child_process_gone", pt, reason, exit, now_ms, version))
}

/// What the report can say about a WebView2 process failure beyond Chromium's reason words: the raw
/// `COREWEBVIEW2_PROCESS_FAILED_REASON` number, the exit code in hex, and a name for the codes Windows
/// uses when something ends a process from outside. Numbers and fixed words only (no paths, no names).
pub fn failure_note(reason_code: i32, exit: i64) -> String {
    let hex = format!("0x{:08X}", exit as i32 as u32);
    let what = match exit as i32 as u32 {
        0x4001_0004 => ", DBG_TERMINATE_PROCESS: ended from outside, not a crash in Cipherline",
        0xC000_013A => ", STATUS_CONTROL_C_EXIT",
        0xC000_026B => ", STATUS_DLL_INIT_FAILED_LOGOFF",
        0xC000_0005 => ", STATUS_ACCESS_VIOLATION",
        _ => "",
    };
    format!("WebView2 failure reason {reason_code}, exit code {hex}{what}")
}

/// Attach `failure_note` to a record (the server keeps `message`, scrubbed).
pub fn with_note(crash: Option<Value>, note: &str) -> Option<Value> {
    crash.map(|mut c| {
        c["message"] = json!(note);
        c
    })
}

/// `crashSignature`: kind|process|reason|service|error|first message line|top frame.
pub fn signature(c: &Value) -> String {
    let s = |k: &str| c.get(k).and_then(Value::as_str).unwrap_or("").to_owned();
    let msg: String = s("message").split('\n').next().unwrap_or("").chars().take(160).collect();
    let top = c.get("stack").and_then(Value::as_str).and_then(|st| st.split('\n').find(|l| l.trim_start().starts_with("at ")).map(|l| l.trim().chars().take(200).collect::<String>())).unwrap_or_default();
    [s("kind"), s("process_type"), s("reason"), s("service_name"), s("error_name"), msg, top].join("|")
}

/// `addPendingCrash`: merge a repeat (moved to the end, count+1, asked about again).
pub fn add_pending(list: &[Value], crash: Value, seen: bool) -> Vec<Value> {
    let sig = signature(&crash);
    let count = list.iter().find(|p| p["signature"] == sig.as_str()).and_then(|p| p["count"].as_u64()).unwrap_or(0) + 1;
    let mut out: Vec<Value> = list.iter().filter(|p| p["signature"] != sig.as_str()).cloned().collect();
    out.push(json!({ "signature": sig, "count": count, "seen": seen, "crash": crash }));
    let n = out.len().saturating_sub(MAX_PENDING_CRASHES);
    out.drain(..n);
    out
}

/// `parsePendingCrashes` for the host's own stored list: anything malformed is dropped.
pub fn parse_pending(raw: Option<&str>) -> Vec<Value> {
    let Some(v) = raw.and_then(|r| serde_json::from_str::<Value>(r).ok()) else { return Vec::new() };
    let Some(a) = v.as_array() else { return Vec::new() };
    let mut out = Vec::new();
    for it in a.iter().skip(a.len().saturating_sub(MAX_PENDING_CRASHES)) {
        let Some(c) = it.get("crash").and_then(Value::as_object) else { continue };
        if !c.get("kind").and_then(Value::as_str).is_some_and(|k| KINDS.contains(&k)) || !c.get("occurred_at").and_then(Value::as_str).is_some_and(is_iso) {
            continue;
        }
        let mut crash = Map::new();
        crash.insert("kind".into(), c["kind"].clone());
        if let Some(v) = c.get("process_type").and_then(Value::as_str).filter(|v| is_process_type(v)) {
            crash.insert("process_type".into(), json!(v));
        }
        if let Some(v) = c.get("reason").and_then(Value::as_str).filter(|v| is_reason(v)) {
            crash.insert("reason".into(), json!(v));
        }
        if let Some(v) = c.get("exit_code").and_then(Value::as_f64).filter(|f| f.is_finite()) {
            crash.insert("exit_code".into(), json!(v.trunc() as i64));
        }
        if let Some(v) = c.get("message").and_then(Value::as_str) {
            crash.insert("message".into(), json!(v.chars().take(2000).collect::<String>()));
        }
        crash.insert("occurred_at".into(), c["occurred_at"].clone());
        if let Some(v) = c.get("app_version_at_crash").and_then(Value::as_str).filter(|v| is_version(v)) {
            crash.insert("app_version_at_crash".into(), json!(v));
        }
        let crash = Value::Object(crash);
        let mut p = json!({
            "signature": signature(&crash),
            "count": it.get("count").and_then(Value::as_f64).filter(|n| *n > 0.0).map_or(1, |n| n.trunc().min(1_000_000.0) as u64),
            "seen": it.get("seen") == Some(&json!(true)),
            "crash": crash,
        });
        if let Some(h) = it.get("handled").and_then(Value::as_str).filter(|h| HANDLED.contains(h)) {
            p["handled"] = json!(h);
        }
        out.push(p);
    }
    out
}

/// `parseSignatures`: None = all; otherwise at most 10 strings of at most 600 chars.
pub fn parse_signatures(v: &Value) -> Option<Vec<String>> {
    if v.is_null() {
        return None;
    }
    Some(v.as_array().map_or_else(Vec::new, |a| a.iter().filter_map(Value::as_str).filter(|s| s.chars().count() <= 600).take(MAX_PENDING_CRASHES * 2).map(str::to_owned).collect()))
}

/// `crash-dumps/last-native-crash.txt` ("<ms> <line>"): when it was written during the session that
/// ended uncleanly, its line says where Cipherline faulted, so it replaces the generic message.
pub fn with_native_trace(mut crash: Value, trace_file: Option<&str>, started_ms: Option<u64>) -> Value {
    let line = trace_file.and_then(|t| t.trim_end().split_once(' ')).and_then(|(ms, line)| Some((ms.parse::<u64>().ok()?, line)));
    if let (Some((at, line)), Some(started)) = (line, started_ms) {
        if at >= started {
            crash["message"] = json!(line.chars().take(2000).collect::<String>());
        }
    }
    crash
}

pub fn serialize_marker(version: &str, now_ms: u64) -> String {
    json!({ "v": 1, "version": if is_version(version) { version } else { "0.0.0" }, "started_at": iso(now_ms) }).to_string()
}

/// `crashFromLeftoverMarker`: a marker the previous launch left behind is an unclean
/// exit, unless it was another app version (an installer replaced the running app:
/// an update, not a crash).
pub fn from_leftover_marker(text: Option<&str>, now_ms: u64, current_version: &str) -> Option<Value> {
    let text = text?;
    let m = (text.len() <= 512).then(|| serde_json::from_str::<Value>(text).ok()).flatten().filter(|m| m["v"] == json!(1) && m["started_at"].as_str().is_some_and(is_iso));
    let version = m.as_ref().and_then(|m| m["version"].as_str()).filter(|v| is_version(v)).unwrap_or("0.0.0").to_owned();
    if m.is_some() && version != "0.0.0" && is_version(current_version) && version != current_version {
        return None;
    }
    let mut c = json!({
        "kind": "unclean_exit",
        "process_type": "browser",
        "reason": "unclean-exit",
        "message": "The previous session ended without a clean quit (occurred_at is when that session started).",
        "occurred_at": m.as_ref().and_then(|m| m["started_at"].as_str()).map_or_else(|| iso(now_ms), str::to_owned),
    });
    if m.is_some() && version != "0.0.0" {
        c["app_version_at_crash"] = json!(version);
    }
    Some(c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failure_note_names_the_code() {
        let n = failure_note(0, 1_073_807_364);
        assert!(n.contains("reason 0") && n.contains("0x40010004") && n.contains("ended from outside"), "{n}");
        assert!(failure_note(3, -1_073_741_819).contains("0xC0000005"));
        assert!(failure_note(1, 7).ends_with("0x00000007"));
        let c = with_note(from_child_gone("Browser", "abnormal-exit", Some(1), 1, "0.1.1"), &n).unwrap();
        assert_eq!(c["message"], json!(n));
        assert!(with_note(None, &n).is_none());
    }

    #[test]
    fn native_trace_only_from_the_dead_session() {
        let c = || json!({ "message": "generic" });
        let file = Some("500 native access violation: a.dll+0x1\n");
        assert_eq!(with_native_trace(c(), file, Some(400))["message"], json!("native access violation: a.dll+0x1"));
        assert_eq!(with_native_trace(c(), file, Some(600))["message"], json!("generic"));
        assert_eq!(with_native_trace(c(), None, Some(400))["message"], json!("generic"));
        assert_eq!(with_native_trace(c(), Some("junk"), Some(400))["message"], json!("generic"));
    }

    #[test]
    fn iso_matches_js() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_795_000_000_123), "2026-11-18T11:06:40.123Z"); // node: new Date(1795000000123).toISOString()
        assert_eq!(iso(951_782_400_000), "2000-02-29T00:00:00.000Z");
        for ms in [0u64, 951_782_400_000, 1_795_000_000_123, 4_102_444_799_999] {
            assert_eq!(parse_iso_ms(&iso(ms)), Some(ms), "round trip {ms}");
        }
        assert!(is_iso("2026-11-18T08:26:40.123Z") && is_iso("2026-11-18T08:26:40Z") && !is_iso("2026-11-18 08:26:40Z"));
    }

    #[test]
    fn records_store_and_marker() {
        assert!(from_render_gone("clean-exit", Some(0), 0, "0.1.40").is_none(), "not a crash");
        let r = from_render_gone("crashed", Some(-1073741819), 1_795_000_000_000, "0.1.40").unwrap();
        assert_eq!(signature(&r), "renderer_gone|renderer|crashed||||");
        let g = from_child_gone("GPU", "oom", None, 1, "bad version").unwrap();
        assert!(g.get("app_version_at_crash").is_none() && g.get("exit_code").is_none());
        let mut list = Vec::new();
        list = add_pending(&list, r.clone(), false);
        list = add_pending(&list, g.clone(), false);
        list = add_pending(&list, r.clone(), false);
        assert_eq!(list.len(), 2);
        assert_eq!(list[1]["count"], 2, "repeat merged, moved last");
        for i in 0..10 {
            list = add_pending(&list, from_child_gone(&format!("T{}", "x".repeat(i)), "crashed", None, 1, "0.1.1").unwrap(), false);
        }
        assert_eq!(list.len(), MAX_PENDING_CRASHES);
        let round = parse_pending(Some(&serde_json::to_string(&list).unwrap()));
        assert_eq!(round, list, "persisted list round-trips");
        assert!(parse_pending(Some("[{\"crash\":{\"kind\":\"evil\",\"occurred_at\":\"2026-11-18T08:26:40Z\"}}]")).is_empty());
        // marker
        let m = serialize_marker("0.1.40", 1_795_000_000_000);
        let u = from_leftover_marker(Some(&m), 2, "0.1.40").unwrap();
        assert_eq!(u["occurred_at"], "2026-11-18T11:06:40.000Z");
        assert_eq!(u["app_version_at_crash"], "0.1.40");
        assert!(from_leftover_marker(Some(&m), 2, "0.1.41").is_none(), "another version = an update, not a crash");
        assert!(from_leftover_marker(None, 2, "0.1.40").is_none());
        assert!(from_leftover_marker(Some("garbage"), 2, "0.1.40").is_some(), "unreadable marker is still unclean");
        assert_eq!(parse_signatures(&Value::Null), None);
        assert_eq!(parse_signatures(&json!("x")), Some(vec![]));
    }
}
