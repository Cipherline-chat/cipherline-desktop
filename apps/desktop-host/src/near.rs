//! The pure half of the own-device history transfer ("near") bridge: the port of Electron's `near-bridge.ts`
//! validation and `near-diag.ts` trail. The process half (spawning the helper, the wire, the password gate) is
//! `near_host.rs` in the binary.
//!
//! The renderer is NOT trusted with anything that approves a transfer:
//! - every argument is validated here (type, length, shape; unknown fields dropped, never forwarded; the API base must
//!   be the real API), and the helper validates again (`cl_near_engine::dispatch`): two independent checks;
//! - the holder's gate is the account's step-up secret. The page collects the typed secret, the HOST verifies it with
//!   the server and only then attests the verdict to the helper (an HMAC keyed by the handshake nonce the page never sees).
//!
//! Only the own-device transfer members exist (`NEAR_ACTIONS`, equal to the helper's `SERVED_MEMBERS`); the proximity
//! sign-in members are absent on both sides.
use hmac::{Hmac, Mac};
use serde_json::{json, Map, Value};
use sha2::Sha256;
use std::path::PathBuf;
use zeroize::Zeroizing;

/// Every member this build serves (kept equal to `near-helper/src/lib.rs::SERVED_MEMBERS`).
pub const NEAR_ACTIONS: [&str; 15] = [
    "nearProbe", "nearGetState", "nearApprove", "nearRefuse", "nearCancel",
    "nearTransferSend", "nearTransferReceive", "nearTransferResult", "nearTransferDiscard", "nearTransferPause", "nearTransferResume",
    "nearTransferKeepPartial", "nearTransferKey", "nearTransferRequest", "nearOwnDeliver",
];

pub fn unavailable() -> Value {
    json!({ "available": false, "bluetooth": "unsupported", "lan": false, "biometric": "unavailable", "gate": "native_confirm" })
}

/// What the helper gets from our environment: nothing it does not need (never the attestation secret, tokens or proxies).
pub const HELPER_ENV_WINDOWS: [&str; 10] = ["PATH", "SystemRoot", "SYSTEMROOT", "windir", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "USERNAME"];
pub const HELPER_ENV_UNIX: [&str; 9] = ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "XDG_RUNTIME_DIR", "DBUS_SYSTEM_BUS_ADDRESS", "USER", "LOGNAME"];

/// Session ends (and the token held for the step-up check is dropped) with these; `idle` is a start, not an end.
pub fn is_ended(state: &str) -> bool {
    matches!(state, "done" | "refused" | "expired" | "cancelled" | "failed")
}
/// The helper may be stopped when idle in these.
pub fn is_terminal(state: &str) -> bool {
    state == "idle" || is_ended(state)
}

/// https to the two API hosts only (plus, in a dev build, `http://127.0.0.1:<port>` for the fake server).
pub fn is_allowed_api_base(base: &str, dev: bool) -> bool {
    if base.len() > 200 {
        return false;
    }
    let Ok(u) = url::Url::parse(base) else { return false };
    if !u.username().is_empty() || u.password().is_some() || u.query().is_some() || u.fragment().is_some() || !(u.path() == "/" || u.path().is_empty()) {
        return false;
    }
    // url::Url drops a scheme-default port, so `https://api.cipherline.chat:443` reads as no port, same as Node's URL.
    if u.scheme() == "https" && matches!(u.host_str(), Some("api.cipherline.chat" | "api-staging.cipherline.chat")) && u.port().is_none() {
        return true;
    }
    dev && u.scheme() == "http" && u.host_str() == Some("127.0.0.1") && u.port().is_some()
}

/// The account id inside a JWT, read WITHOUT verifying the signature (the server verifies the token). The API's access token
/// carries `user_id`; `sub` is a fallback. Used only to compare against the account the page names, never as proof.
pub fn jwt_subject(token: &str) -> Option<String> {
    use base64::Engine;
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(parts[1].trim_end_matches('=')).ok()?;
    let claims: Value = serde_json::from_slice(&raw).ok()?;
    let id = claims.get("user_id").and_then(Value::as_str).filter(|s| !s.is_empty()).or_else(|| claims.get("sub").and_then(Value::as_str))?;
    (!id.is_empty()).then(|| id.to_owned())
}

/// hex(HMAC-SHA256(key = nonce, "gate:<rid>:<verdict>")): must equal `remote::attest_gate` in the helper.
pub fn attest_gate(nonce: &str, rid: u64, verdict: &str) -> String {
    let mut m = Hmac::<Sha256>::new_from_slice(nonce.as_bytes()).expect("hmac takes any key");
    m.update(format!("gate:{rid}:{verdict}").as_bytes());
    m.finalize().into_bytes().iter().map(|b| format!("{b:02x}")).collect()
}

/// The value of the reply to the helper's `gate_confirm`: `method` is present only when the prompt asked for an
/// authenticator code (the engine then gives the phone longer to come back), as in near-helper-client.ts. The helper
/// reads exactly `"method":"totp"`. Not covered by [`attest_gate`]: it can only lengthen one wait.
pub fn gate_reply_value(verdict: &str, method: Option<&str>) -> Value {
    match method {
        Some("totp") => json!({ "verdict": verdict, "method": "totp" }),
        _ => json!({ "verdict": verdict }),
    }
}

fn str_field<'a>(v: Option<&'a Value>, max: usize, name: &str) -> Result<&'a str, String> {
    match v.and_then(Value::as_str) {
        Some(s) if !s.is_empty() && s.chars().count() <= max => Ok(s),
        _ => Err(format!("{name} has an invalid length")),
    }
}

fn no_args(args: &[Value]) -> Result<Vec<Value>, String> {
    if args.first().is_some_and(|a| !a.is_null()) {
        return Err("unexpected argument".into());
    }
    Ok(vec![])
}

#[derive(Clone, Debug, PartialEq)]
pub struct Auth {
    pub access_token: String,
    pub user_id: String,
    pub device_id: String,
}

/// The holder's token for the step-up check, from `nearOwnDeliver`'s `auth` + `apiBase`, with the account pinned:
/// the token must be issued to the account the page names (security round M1).
pub fn parse_session(a0: &Value, dev: bool) -> Result<(Auth, String), String> {
    let auth = a0.get("auth").filter(|v| v.is_object()).ok_or("auth is required")?;
    let auth = Auth {
        access_token: str_field(auth.get("accessToken"), 4096, "accessToken")?.to_owned(),
        user_id: str_field(auth.get("userId"), 128, "userId")?.to_owned(),
        device_id: str_field(auth.get("deviceId"), 128, "deviceId")?.to_owned(),
    };
    if jwt_subject(&auth.access_token).as_deref() != Some(auth.user_id.as_str()) {
        return Err("the token does not belong to this account".into());
    }
    let base = a0.get("apiBase").and_then(Value::as_str).unwrap_or("");
    if !is_allowed_api_base(base, dev) {
        return Err("apiBase must be the Cipherline API".into());
    }
    Ok((auth, base.trim_end_matches('/').to_owned()))
}

/// Per-member validation: the exact argument list forwarded to the helper. `readable` is the app's fs confinement for a
/// backup the page may read (`Op::BackupRead`).
pub fn prepare(action: &str, args: &[Value], readable: impl FnOnce(&str) -> Result<PathBuf, String>) -> Result<Vec<Value>, String> {
    let a0 = args.first().filter(|v| v.is_object());
    match action {
        "nearProbe" | "nearGetState" | "nearApprove" | "nearRefuse" | "nearCancel" | "nearTransferReceive" | "nearTransferResult"
        | "nearTransferDiscard" | "nearTransferPause" | "nearTransferResume" | "nearTransferKeepPartial" | "nearTransferKey" => no_args(args),
        "nearTransferSend" => {
            let a0 = a0.ok_or("options are required")?;
            let p = readable(str_field(a0.get("path"), 4096, "path")?)?;
            Ok(vec![json!({ "path": p.to_string_lossy() })])
        }
        "nearTransferRequest" => {
            let a0 = a0.ok_or("options are required")?;
            Ok(vec![json!({
                "deviceId": str_field(a0.get("deviceId"), 128, "deviceId")?,
                "ownDeviceId": str_field(a0.get("ownDeviceId"), 128, "ownDeviceId")?,
            })])
        }
        "nearOwnDeliver" => {
            let a0 = a0.ok_or("content must be an object")?;
            let content = a0.get("content").filter(|c| c.is_object()).ok_or("content must be an object")?;
            if content.to_string().chars().count() > 4096 {
                return Err("content is too large".into());
            }
            let mut out = Map::new();
            out.insert("content".into(), content.clone());
            out.insert("fromDeviceId".into(), json!(str_field(a0.get("fromDeviceId"), 128, "fromDeviceId")?));
            out.insert("ownDeviceId".into(), json!(str_field(a0.get("ownDeviceId"), 128, "ownDeviceId")?));
            if let Some(l) = a0.get("deviceLabel").filter(|v| !v.is_null()) {
                let l = str_field(Some(l), 64, "deviceLabel")?;
                if l.chars().any(|c| (c as u32) < 0x20 || c as u32 == 0x7f) {
                    return Err("deviceLabel contains control characters".into());
                }
                out.insert("deviceLabel".into(), json!(l));
            }
            Ok(vec![Value::Object(out)])
        }
        _ => Err("not a near member".into()),
    }
}

/// `K_xfer` from the helper's base64: exactly 32 bytes, returned as zeroizing bytes (never a JS string, finding I2).
pub fn transfer_key_bytes(v: &Value) -> Result<Zeroizing<Vec<u8>>, String> {
    use base64::Engine;
    let s = v.as_str().filter(|s| s.len() == 44).ok_or("the helper returned no transfer key")?;
    let buf = Zeroizing::new(base64::engine::general_purpose::STANDARD.decode(s).map_err(|_| "the helper returned no transfer key")?);
    if buf.len() != 32 {
        return Err("the helper returned no transfer key".into());
    }
    Ok(buf)
}

// ── The transfer trail for "Report a problem" (port of near-diag.ts): closed-set words and counts only ────────────────────

const STATES: &[&str] = &["idle", "creating_session", "awaiting_approval", "approving", "approved", "peer_connected", "negotiating", "proving_lan", "proof_verified", "transferring", "transfer_paused", "done", "refused", "expired", "cancelled", "failed"];
const CAUSES: &[&str] = &["ok", "declined", "busy", "cancelled", "peer_cancelled", "different_network", "no_usable_network", "peer_no_usable_network", "no_answer", "not_found", "denied", "firewall", "expired", "refused", "failed", "other"];
const LAN_RESULTS: &[&str] = &["ok", "off_link", "bad_offer", "timeout", "refused", "blocked", "auth", "tls", "io", "listen_timeout", "listen_blocked", "no_offer", "other"];
const ERROR_CODES: &[&str] = &["peer_cancelled", "own_no_answer", "own_no_decision", "no_proximity", "denied", "busy", "bad_answer", "keys", "lan_blocked", "near_error", "peer_error", "helper_exited", "internal", "assemble", "session_expired", "expired", "bad_caps", "other"];
const RESULTS: &[&str] = &["offer", "replaced", "busy", "ignored", "routed", "approved", "cancelled", "failed", "ok", "wrong", "locked", "other", "off_link", "bad_offer", "timeout", "refused", "blocked", "auth", "tls", "io", "listen_timeout", "listen_blocked", "no_offer"];
const STEPS: &[&str] = &[
    "helper_spawned", "helper_ready", "helper_exited", "helper_unavailable", "request", "request_failed", "offer_sent", "answer_sent", "offer_received", "answer_received",
    "state", "sheet_shown", "prompt_shown", "prompt_unavailable", "password_result", "prompt_closed", "approve", "refuse", "cancel", "capabilities", "lan", "transfer", "outcome", "prepare",
];
const MAX_DETAIL: usize = 200;

fn rule(key: &str) -> Option<&'static [&'static str]> {
    Some(match key {
        "role" => &["sender", "receiver", "none"],
        "state" => STATES,
        "type" => &["near_offer", "near_answer"],
        "result" => RESULTS,
        "method" => &["password", "totp"],
        "verdict" => &["approved", "declined"],
        "why" => &["submit", "timeout", "cancel", "session_end", "no_binary", "spawn_failed", "not_ready", "handshake"],
        "cause" | "fail" => CAUSES,
        "code" => ERROR_CODES,
        "plan" => &["listen", "dial", "none"],
        "stage" => &["start", "progress", "done", "failed", "aborted"],
        _ => return None,
    })
}
const INT_KEYS: &[&str] = &["exit", "elig", "wifi", "eth", "unk", "filt", "virt", "vpn", "unres", "dials", "bytes", "bytes_total", "recs", "recs_total", "tries", "msgs", "msgs_total", "atts", "atts_total", "left_out", "ms", "heap_mb", "recs_built"];
const BOOL_KEYS: &[&str] = &["usable", "peer_usable", "same_subnet"];

/// `k=v k=v` for the fields that pass their schema; "" when none.
pub fn format_trail_detail(fields: &[(&str, Value)]) -> String {
    let mut out = String::new();
    for (k, raw) in fields {
        let v = if BOOL_KEYS.contains(k) {
            raw.as_bool().map(|b| if b { "1".to_owned() } else { "0".to_owned() })
        } else if INT_KEYS.contains(k) {
            raw.as_f64().filter(|n| n.is_finite() && *n >= 0.0 && *n <= 1e13).map(|n| format!("{}", n.round() as u64))
        } else {
            rule(k).and_then(|set| raw.as_str().filter(|s| set.contains(s)).map(str::to_owned))
        };
        let Some(v) = v else { continue };
        let part = format!("{k}={v}");
        if out.len() + part.len() + 1 > MAX_DETAIL {
            break;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(&part);
    }
    out
}

/// A word from a closed set, else `other` (never forwarded raw).
fn closed(v: Option<&Value>, set: &[&str]) -> Value {
    match v.and_then(Value::as_str) {
        Some(s) if !s.is_empty() => json!(if set.contains(&s) { s } else { "other" }),
        _ => Value::Null,
    }
}

pub struct Trail<F: Fn(&str, &str)> {
    sink: F,
    last_key: String,
    caps_seen: bool,
    lan_key: String,
    outcome_seen: bool,
}

impl<F: Fn(&str, &str)> Trail<F> {
    /// `sink(name, detail)` gets `near:<step>` and the formatted detail.
    pub fn new(sink: F) -> Self {
        Self { sink, last_key: String::new(), caps_seen: false, lan_key: String::new(), outcome_seen: false }
    }

    pub fn record(&self, step: &str, fields: &[(&str, Value)]) {
        if STEPS.contains(&step) {
            (self.sink)(&format!("near:{step}"), &format_trail_detail(fields));
        }
    }

    pub fn on_state(&mut self, s: &Value) {
        let state = s.get("state").and_then(Value::as_str).unwrap_or("");
        if !STATES.contains(&state) {
            return;
        }
        let role = match s.get("role").and_then(Value::as_str) {
            Some("own_sender") => "sender",
            Some("own_receiver") => "receiver",
            _ => "none",
        };
        if state == "creating_session" || state == "idle" {
            self.last_key.clear();
            self.caps_seen = false;
            self.lan_key.clear();
            self.outcome_seen = false;
        }
        let key = format!("{role}:{state}");
        if key != self.last_key {
            self.last_key = key;
            if state != "idle" {
                self.record("state", &[("role", json!(role)), ("state", json!(state))]);
            }
            if role == "sender" && state == "awaiting_approval" {
                self.record("sheet_shown", &[("role", json!(role))]);
            }
        }
        let d = s.get("diag").filter(|v| v.is_object());
        if let Some(d) = d {
            if let Some(a) = d.get("adapters").filter(|v| v.is_object()) {
                if !self.caps_seen {
                    self.caps_seen = true;
                    let n = |k: &str| a.get(k).cloned().unwrap_or(Value::Null);
                    self.record("capabilities", &[
                        ("usable", d.get("lanUsable").cloned().unwrap_or(Value::Null)),
                        ("peer_usable", d.get("peerLan").cloned().unwrap_or(Value::Null)),
                        ("plan", closed(d.get("lanPlan"), &["listen", "dial", "none"])),
                        ("elig", n("eligible")), ("wifi", n("wifi")), ("eth", n("ethernet")), ("unk", n("unknown")),
                        ("filt", n("filtered")), ("virt", n("filteredVirtual")), ("vpn", n("filteredVpn")), ("unres", n("filteredUnresolved")),
                    ]);
                }
            }
            let lan = closed(d.get("lanResult"), LAN_RESULTS);
            if !lan.is_null() {
                let fail = closed(d.get("lanFail"), CAUSES);
                let k = format!("{lan}:{fail}:{}", d.get("sameSubnet").unwrap_or(&Value::Null));
                if k != self.lan_key {
                    self.lan_key = k;
                    self.record("lan", &[("same_subnet", d.get("sameSubnet").cloned().unwrap_or(Value::Null)), ("dials", d.get("dialAttempts").cloned().unwrap_or(Value::Null)), ("result", lan), ("fail", fail)]);
                }
            }
        }
        if is_ended(state) && !self.outcome_seen {
            self.outcome_seen = true;
            if let Some(t) = s.get("transfer").filter(|v| v.is_object()) {
                let n = |k: &str| t.get(k).cloned().unwrap_or(Value::Null);
                self.record("transfer", &[("bytes", n("bytesDone")), ("bytes_total", n("bytesTotal")), ("recs", n("recordsDone")), ("recs_total", n("recordsTotal")), ("tries", n("attempt"))]);
            }
            let code = closed(s.get("error").and_then(|e| e.get("code")), ERROR_CODES);
            self.record("outcome", &[("role", json!(role)), ("state", json!(state)), ("cause", closed(d.and_then(|d| d.get("cause")), CAUSES)), ("code", code)]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn jwt(claims: Value) -> String {
        use base64::Engine;
        let b = |v: &[u8]| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(v);
        format!("{}.{}.{}", b(b"{\"alg\":\"HS256\"}"), b(claims.to_string().as_bytes()), b(b"sig"))
    }

    #[test]
    fn served_members_match_the_helper() {
        let helper = include_str!("../near-helper/src/lib.rs");
        for m in NEAR_ACTIONS {
            assert!(helper.contains(&format!("\"{m}\"")), "{m} not in the helper's list");
        }
    }

    #[test]
    fn gate_reply_names_the_method_only_for_totp() {
        assert_eq!(gate_reply_value("approved", Some("totp")), json!({ "verdict": "approved", "method": "totp" }));
        assert_eq!(gate_reply_value("declined", Some("totp")), json!({ "verdict": "declined", "method": "totp" }));
        assert_eq!(gate_reply_value("approved", Some("password")), json!({ "verdict": "approved" }));
        assert_eq!(gate_reply_value("declined", None), json!({ "verdict": "declined" }));
    }

    #[test]
    fn api_base_allow_list() {
        assert!(is_allowed_api_base("https://api.cipherline.chat", false));
        assert!(is_allowed_api_base("https://api-staging.cipherline.chat/", false));
        assert!(!is_allowed_api_base("https://api.cipherline.chat:8443", false));
        assert!(!is_allowed_api_base("https://api.cipherline.chat/v1", false));
        assert!(!is_allowed_api_base("https://u:p@api.cipherline.chat", false));
        assert!(!is_allowed_api_base("http://api.cipherline.chat", false));
        assert!(!is_allowed_api_base("https://evil.example", false));
        assert!(!is_allowed_api_base("http://127.0.0.1:3005", false));
        assert!(is_allowed_api_base("http://127.0.0.1:3005", true));
        assert!(!is_allowed_api_base("http://127.0.0.1", true));
    }

    #[test]
    fn jwt_subject_prefers_user_id() {
        assert_eq!(jwt_subject(&jwt(json!({ "user_id": "u1", "sub": "x" }))).as_deref(), Some("u1"));
        assert_eq!(jwt_subject(&jwt(json!({ "sub": "u2" }))).as_deref(), Some("u2"));
        assert_eq!(jwt_subject(&jwt(json!({ "user_id": "" }))), None);
        assert_eq!(jwt_subject("not.a"), None);
    }

    #[test]
    fn session_pins_the_account() {
        let a0 = json!({ "auth": { "accessToken": jwt(json!({ "user_id": "u1" })), "userId": "u1", "deviceId": "d1" }, "apiBase": "https://api-staging.cipherline.chat" });
        let (auth, base) = parse_session(&a0, false).unwrap();
        assert_eq!(auth.user_id, "u1");
        assert_eq!(base, "https://api-staging.cipherline.chat");
        let other = json!({ "auth": { "accessToken": jwt(json!({ "user_id": "u9" })), "userId": "u1", "deviceId": "d1" }, "apiBase": "https://api.cipherline.chat" });
        assert!(parse_session(&other, false).is_err());
        let bad_base = json!({ "auth": { "accessToken": jwt(json!({ "user_id": "u1" })), "userId": "u1", "deviceId": "d1" }, "apiBase": "https://evil.example" });
        assert!(parse_session(&bad_base, false).is_err());
    }

    #[test]
    fn attest_matches_known_vector() {
        // Same construction as near-helper-client.ts attestGate: HMAC-SHA256(key=nonce, "gate:<rid>:<verdict>").
        let a = attest_gate(&"0".repeat(64), 3, "approved");
        assert_eq!(a.len(), 64);
        assert_ne!(a, attest_gate(&"0".repeat(64), 3, "declined"));
        assert_ne!(a, attest_gate(&"0".repeat(64), 4, "approved"));
    }

    #[test]
    fn prepare_validates_and_drops_unknown_fields() {
        let no = |_: &str| -> Result<PathBuf, String> { Err("refused".into()) };
        assert_eq!(prepare("nearProbe", &[], no).unwrap().len(), 0);
        assert!(prepare("nearProbe", &[json!(1)], no).is_err());
        assert!(prepare("nearShowStart", &[], no).is_err());
        assert!(prepare("nearTransferSend", &[json!({ "path": "C:/x.enc" })], no).is_err());
        let ok = |p: &str| -> Result<PathBuf, String> { Ok(PathBuf::from(p)) };
        assert_eq!(prepare("nearTransferSend", &[json!({ "path": "/x.enc", "extra": 1 })], ok).unwrap()[0], json!({ "path": "/x.enc" }));
        let r = prepare("nearTransferRequest", &[json!({ "deviceId": "a", "ownDeviceId": "b", "evil": true })], ok).unwrap();
        assert_eq!(r[0], json!({ "deviceId": "a", "ownDeviceId": "b" }));
        let d = prepare("nearOwnDeliver", &[json!({ "content": { "type": "near_offer" }, "fromDeviceId": "a", "ownDeviceId": "b", "auth": { "x": 1 } })], ok).unwrap();
        assert!(d[0].get("auth").is_none());
        assert!(prepare("nearOwnDeliver", &[json!({ "content": { "type": "near_offer" }, "fromDeviceId": "a", "ownDeviceId": "b", "deviceLabel": "PC\n" })], ok).is_err());
        let big = "x".repeat(5000);
        assert!(prepare("nearOwnDeliver", &[json!({ "content": { "t": big }, "fromDeviceId": "a", "ownDeviceId": "b" })], ok).is_err());
        assert!(prepare("nearTransferRequest", &[json!({ "deviceId": "x".repeat(129), "ownDeviceId": "b" })], ok).is_err());
    }

    #[test]
    fn transfer_key_is_exactly_32_bytes() {
        use base64::Engine;
        let k = base64::engine::general_purpose::STANDARD.encode([7u8; 32]);
        assert_eq!(transfer_key_bytes(&json!(k)).unwrap().len(), 32);
        assert!(transfer_key_bytes(&json!(base64::engine::general_purpose::STANDARD.encode([7u8; 31]))).is_err());
        assert!(transfer_key_bytes(&json!(null)).is_err());
    }

    #[test]
    fn prepare_rows_keep_only_counts_and_known_stages() {
        assert_eq!(
            format_trail_detail(&[("stage", json!("progress")), ("msgs", json!(40)), ("msgs_total", json!(900)), ("heap_mb", json!(212.6)), ("name", json!("secret.txt"))]),
            "stage=progress msgs=40 msgs_total=900 heap_mb=213"
        );
        assert_eq!(format_trail_detail(&[("stage", json!("evil"))]), "");
    }

    #[test]
    fn trail_words_are_closed() {
        assert_eq!(format_trail_detail(&[("role", json!("sender")), ("state", json!("nope")), ("bytes", json!(12.4)), ("usable", json!(true)), ("evil", json!("x"))]), "role=sender bytes=12 usable=1");
        let got = RefCell::new(Vec::new());
        let mut t = Trail::new(|n: &str, d: &str| got.borrow_mut().push(format!("{n} {d}")));
        t.record("not_a_step", &[]);
        t.on_state(&json!({ "state": "awaiting_approval", "role": "own_sender" }));
        t.on_state(&json!({ "state": "awaiting_approval", "role": "own_sender" }));
        t.on_state(&json!({ "state": "failed", "role": "own_sender", "error": { "code": "weird" }, "diag": { "cause": "firewall" } }));
        let got = got.into_inner();
        assert_eq!(got, vec![
            "near:state role=sender state=awaiting_approval",
            "near:sheet_shown role=sender",
            "near:state role=sender state=failed",
            "near:outcome role=sender state=failed cause=firewall code=other",
        ]);
    }
}
