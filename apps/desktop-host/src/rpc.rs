//! Local Rich Presence: ports of Electron's `electron/rpc-frame.ts`, `rpc-activity.ts`,
//! `rpc-app-names.ts`, `rich-presence.ts` (merge, key, held hint) and the
//! per-connection protocol of `rpc-ipc-server.ts`.
//!
//! Games and launchers announce "what you are doing" over the local Discord-RPC IPC
//! transport (`\\.\pipe\discord-ipc-N`). This is the transport-free half: framing,
//! the strict activity whitelist (buttons and secrets never kept; image refs are data,
//! never fetched), the handshake / SET_ACTIVITY / SUBSCRIBE protocol with a token-bucket
//! rate limit and idle sweep, and how a presence merges with the process scan into the
//! ONE game the page sees. `rpc_host.rs` owns the pipes.
//!
//! `tests/fixtures/rpc.json` holds Electron's own answers (`tools/rpc-fixture.mjs`),
//! including its server driven over fake sockets; the tests replay every byte written.

use regex::Regex;
use serde_json::{json, Map, Value};
use std::sync::OnceLock;
use unicode_normalization::UnicodeNormalization;

pub const OP_HANDSHAKE: u32 = 0;
pub const OP_FRAME: u32 = 1;
pub const OP_CLOSE: u32 = 2;
pub const OP_PING: u32 = 3;
pub const OP_PONG: u32 = 4;
pub const MAX_FRAME_BYTES: u32 = 64 * 1024;
pub const RPC_TEXT_MAX: usize = 128;
pub const RPC_IMAGE_MAX: usize = 256;
pub const MAX_PARTY: i64 = 1_000_000;
pub const MAX_TIMESTAMP_SKEW_MS: f64 = 30.0 * 24.0 * 3600.0 * 1000.0;
pub const SLOT_COUNT: u32 = 10;
pub const MAX_CONNECTIONS: usize = 8;
pub const HANDSHAKE_TIMEOUT_MS: f64 = 10_000.0;
pub const IDLE_TIMEOUT_MS: f64 = 120_000.0;
pub const PROBE_INTERVAL_MS: u64 = 15_000;
pub const RATE_BURST: f64 = 10.0;
pub const RATE_REFILL_PER_SEC: f64 = 1.0;
pub const RATE_DROP_AFTER: u32 = 30;
pub const CLOSE_NORMAL: u32 = 1000;
pub const CLOSE_UNSUPPORTED: u32 = 1003;
pub const CLOSE_INVALID_CLIENT_ID: u32 = 4000;
pub const CLOSE_RATE_LIMITED: u32 = 4002;
pub const CLOSE_INVALID_VERSION: u32 = 4004;
pub const HELD_HINT_AFTER_MS: f64 = 30_000.0;
pub const GAME_TITLE_MAX: usize = 100;

fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| matches!(c, '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'))
}

// ── frames ───────────────────────────────────────────────────────────────

pub fn encode_frame(op: u32, data: &Value) -> Vec<u8> {
    let body = serde_json::to_vec(data).unwrap_or_else(|_| b"null".to_vec());
    let mut out = Vec::with_capacity(8 + body.len());
    out.extend_from_slice(&op.to_le_bytes());
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.extend_from_slice(&body);
    out
}

#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    pub op: u32,
    pub data: Option<Map<String, Value>>,
}

/// `RpcFrameDecoder`: reason + message on failure; after one failure it stays failed.
#[derive(Default)]
pub struct FrameDecoder {
    buf: Vec<u8>,
    failed: bool,
}

impl FrameDecoder {
    pub fn push(&mut self, chunk: &[u8]) -> Result<Vec<Frame>, (&'static str, String)> {
        if self.failed {
            return Err(("bad_shape", "decoder already failed".into()));
        }
        self.buf.extend_from_slice(chunk);
        let mut out = Vec::new();
        loop {
            if self.buf.len() < 8 {
                break;
            }
            let op = u32::from_le_bytes(self.buf[0..4].try_into().unwrap());
            let len = u32::from_le_bytes(self.buf[4..8].try_into().unwrap());
            let fail = |s: &mut Self, r: &'static str, m: String| {
                s.failed = true;
                s.buf.clear();
                Err((r, m))
            };
            if op > 4 {
                return fail(self, "bad_opcode", format!("unknown opcode {op}"));
            }
            if len > MAX_FRAME_BYTES {
                return fail(self, "oversize", format!("frame of {len} bytes exceeds {MAX_FRAME_BYTES}"));
            }
            if self.buf.len() < 8 + len as usize {
                break;
            }
            let body = self.buf[8..8 + len as usize].to_vec();
            let data = if body.is_empty() {
                None
            } else {
                let Ok(text) = std::str::from_utf8(&body) else { return fail(self, "bad_json", "frame body is not valid UTF-8".into()) };
                let Ok(v) = serde_json::from_str::<Value>(text) else { return fail(self, "bad_json", "frame body is not valid JSON".into()) };
                match v {
                    Value::Null => None,
                    Value::Object(m) => Some(m),
                    _ => return fail(self, "bad_shape", format!("opcode {op} body must be a JSON object")),
                }
            };
            out.push(Frame { op, data });
            self.buf.drain(..8 + len as usize);
        }
        Ok(out)
    }
}

// ── activity ─────────────────────────────────────────────────────────────

struct Refuse(String);

fn text(v: Option<&Value>, field: &str, max: usize) -> Result<Option<String>, Refuse> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            let cleaned: String = s.chars().map(|c| if matches!(c as u32, 0..=0x1f | 0x7f..=0x9f | 0x202a..=0x202e | 0x2066..=0x2069) { ' ' } else { c }).collect();
            let t = js_trim(&cleaned);
            if t.is_empty() {
                return Ok(None);
            }
            if js_len(t) > max {
                return Err(Refuse(format!("{field} must be {max} or fewer characters")));
            }
            Ok(Some(t.to_owned()))
        }
        _ => Err(Refuse(format!("{field} must be a string"))),
    }
}

fn js_round(x: f64) -> f64 {
    let r = (x + 0.5).floor();
    if r == 0.0 { 0.0 } else { r }
}

fn timestamp(v: Option<&Value>, field: &str, now: f64) -> Result<Option<i64>, Refuse> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => {
            let v = n.as_f64().unwrap_or(f64::NAN);
            if !v.is_finite() {
                return Err(Refuse(format!("{field} must be a number")));
            }
            if v <= 0.0 {
                return Ok(None);
            }
            let ms = if v < 1e11 { js_round(v * 1000.0) } else { js_round(v) };
            Ok(((ms - now).abs() <= MAX_TIMESTAMP_SKEW_MS).then_some(ms as i64))
        }
        _ => Err(Refuse(format!("{field} must be a number"))),
    }
}

/// `imageRef`: an https URL (normalised, no credentials) or an asset key; else None.
pub fn image_ref(v: Option<&Value>) -> Option<String> {
    let s = js_trim(v?.as_str()?);
    if s.is_empty() || js_len(s) > RPC_IMAGE_MAX {
        return None;
    }
    if s.len() >= 8 && s[..8].eq_ignore_ascii_case("https://") {
        let u = url::Url::parse(s).ok()?;
        if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || u.host_str().is_none_or(str::is_empty) {
            return None;
        }
        let out = u.to_string();
        return (js_len(&out) <= RPC_IMAGE_MAX).then_some(out);
    }
    static SCHEME: OnceLock<Regex> = OnceLock::new();
    if SCHEME.get_or_init(|| Regex::new(r"(?i)^[a-z][a-z0-9+.-]*://").unwrap()).is_match(s) {
        return None;
    }
    (s.len() <= 256 && s.bytes().all(|c| c.is_ascii_alphanumeric() || b"_.:/-".contains(&c))).then(|| s.to_owned())
}

fn party(v: Option<&Value>) -> Result<Option<(i64, i64)>, Refuse> {
    let v = match v {
        None | Some(Value::Null) => return Ok(None),
        Some(v) => v,
    };
    let Some(o) = v.as_object() else { return Err(Refuse("party must be an object".into())) };
    let size = match o.get("size") {
        None | Some(Value::Null) => return Ok(None),
        Some(s) => s,
    };
    let Some(a) = size.as_array().filter(|a| a.len() == 2) else { return Err(Refuse("party.size must be [current, max]".into())) };
    let int = |v: &Value| v.as_f64().filter(|f| f.is_finite() && f.fract() == 0.0).map(|f| f as i64);
    let (Some(cur), Some(max)) = (int(&a[0]), int(&a[1])) else { return Err(Refuse("party.size must be integers".into())) };
    if cur < 0 || max < 1 || cur > max || max > MAX_PARTY {
        return Err(Refuse("party.size out of range".into()));
    }
    Ok(Some((cur, max)))
}

fn assets(v: Option<&Value>) -> Result<Value, Refuse> {
    let v = match v {
        None | Some(Value::Null) => return Ok(Value::Null),
        Some(v) => v,
    };
    let Some(o) = v.as_object() else { return Err(Refuse("assets must be an object".into())) };
    let li = image_ref(o.get("large_image"));
    let lt = text(o.get("large_text"), "assets.large_text", RPC_TEXT_MAX)?;
    let si = image_ref(o.get("small_image"));
    let st = text(o.get("small_text"), "assets.small_text", RPC_TEXT_MAX)?;
    if li.is_none() && lt.is_none() && si.is_none() && st.is_none() {
        return Ok(Value::Null);
    }
    Ok(json!({ "largeImage": li, "largeText": lt, "smallImage": si, "smallText": st }))
}

/// `sanitizeActivity`: `{ok:true, activity}` (activity null = cleared) or `{ok:false, error}`.
pub fn sanitize_activity(raw: Option<&Value>, now: f64) -> Value {
    let raw = match raw {
        None | Some(Value::Null) => return json!({ "ok": true, "activity": null }),
        Some(r) => r,
    };
    let Some(o) = raw.as_object() else { return json!({ "ok": false, "error": "activity must be an object" }) };
    let r = (|| -> Result<Value, Refuse> {
        let (mut start, mut end) = (None, None);
        match o.get("timestamps") {
            None | Some(Value::Null) => {}
            Some(t) => {
                let Some(t) = t.as_object() else { return Err(Refuse("timestamps must be an object".into())) };
                start = timestamp(t.get("start"), "timestamps.start", now)?;
                end = timestamp(t.get("end"), "timestamps.end", now)?;
            }
        }
        if !matches!(o.get("instance"), None | Some(Value::Null) | Some(Value::Bool(_))) {
            return Err(Refuse("instance must be a boolean".into()));
        }
        let name = text(o.get("name"), "name", RPC_TEXT_MAX)?;
        let details = text(o.get("details"), "details", RPC_TEXT_MAX)?;
        let state = text(o.get("state"), "state", RPC_TEXT_MAX)?;
        let party = party(o.get("party"))?;
        let assets = assets(o.get("assets"))?;
        Ok(json!({
            "name": name, "details": details, "state": state, "start": start, "end": end,
            "party": party.map(|(s, m)| json!({ "size": s, "max": m })), "assets": assets,
            "instance": o.get("instance") == Some(&Value::Bool(true)),
        }))
    })();
    match r {
        Ok(a) => json!({ "ok": true, "activity": a }),
        Err(Refuse(e)) => json!({ "ok": false, "error": e }),
    }
}

pub fn is_client_id(v: Option<&Value>) -> bool {
    v.and_then(Value::as_str).is_some_and(|s| (15..=21).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_digit()))
}
pub fn pid_of(v: Option<&Value>) -> Option<i64> {
    v.and_then(Value::as_f64).filter(|f| f.fract() == 0.0 && *f > 0.0 && *f <= 2_147_483_647.0).map(|f| f as i64)
}

/// `gameNameKey`: ™®© dropped, NFKD, lower case, runs of non-letters/digits -> one space.
pub fn game_name_key(name: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let s: String = name.chars().filter(|c| !matches!(c, '\u{2122}' | '\u{AE}' | '\u{A9}')).collect::<String>().nfkd().collect::<String>().to_lowercase();
    RE.get_or_init(|| Regex::new(r"[^\p{L}\p{N}]+").unwrap()).replace_all(&s, " ").trim_matches(' ').to_owned()
}

fn app_names() -> &'static std::collections::HashMap<&'static str, &'static str> {
    static M: OnceLock<std::collections::HashMap<&'static str, &'static str>> = OnceLock::new();
    M.get_or_init(|| {
        include_str!("../data/rpc-app-names.tsv").lines().filter_map(|l| l.split_once('\t').filter(|(id, _)| !id.is_empty())).collect()
    })
}
/// `rpcAppName`: the application's public name from Discord's detectable list.
pub fn rpc_app_name(client_id: &str) -> Option<&'static str> {
    app_names().get(client_id).copied()
}
/// `isKnownRpcGameName`.
pub fn is_known_rpc_game_name(name: &str) -> bool {
    static K: OnceLock<std::collections::HashSet<String>> = OnceLock::new();
    K.get_or_init(|| app_names().values().map(|n| game_name_key(n)).collect()).contains(&game_name_key(name))
}

/// `capTitle`: at most 100 UTF-16 units, cut on a code point, with an ellipsis.
pub fn cap_title(s: &str) -> String {
    if js_len(s) <= GAME_TITLE_MAX {
        return s.to_owned();
    }
    let (mut out, mut n) = (String::new(), 0);
    for c in s.chars() {
        if n + c.len_utf16() > GAME_TITLE_MAX - 1 {
            break;
        }
        n += c.len_utf16();
        out.push(c);
    }
    out.push('…');
    out
}

pub struct MergeCtx<'a> {
    pub sender_process: Option<&'a str>,
    pub sender_game: Option<&'a str>,
    pub is_ignored: &'a dyn Fn(&str) -> bool,
    pub is_name_ignored: &'a dyn Fn(&str) -> bool,
}

/// `mergeGameActivity`: the scan's game and a Rich Presence -> the one GameActivity.
pub fn merge_game_activity(scan: Option<(&str, &str)>, rpc: Option<&Value>, ctx: &MergeCtx) -> Value {
    let from_scan = || scan.map_or(Value::Null, |(n, p)| json!({ "name": n, "processName": p, "source": "process", "detail": null }));
    let Some(rpc) = rpc else { return from_scan() };
    let s = |k: &str| rpc.get(k).and_then(Value::as_str);
    let client = s("clientId").unwrap_or("");
    let (title, from) = if let Some(m) = rpc_app_name(client) {
        (m.to_owned(), "map")
    } else if let Some(g) = ctx.sender_game {
        (g.to_owned(), "process")
    } else if let Some(n) = s("name") {
        (n.to_owned(), "name")
    } else if let Some(d) = s("details") {
        (d.to_owned(), "details")
    } else {
        return from_scan();
    };
    let title = cap_title(&title);
    let rpc_key = format!("rpc:{client}");
    if (ctx.is_ignored)(&rpc_key) || ctx.sender_process.is_some_and(|p| (ctx.is_ignored)(p)) || (ctx.is_name_ignored)(&title) {
        return if scan.is_some_and(|(n, _)| game_name_key(n) == game_name_key(&title)) { Value::Null } else { from_scan() };
    }
    let same = scan.is_some_and(|(n, _)| game_name_key(n) == game_name_key(&title));
    let known = from == "map" || from == "process";
    if !known && scan.is_some() && !same {
        return from_scan();
    }
    let party = rpc.get("party").filter(|p| p.is_object());
    let d = json!({
        "details": if from == "details" { Value::Null } else { rpc["details"].clone() },
        "state": rpc["state"].clone(),
        "partySize": party.map_or(Value::Null, |p| p["size"].clone()),
        "partyMax": party.map_or(Value::Null, |p| p["max"].clone()),
        "start": rpc["start"].clone(),
        "end": rpc["end"].clone(),
    });
    let truthy = |v: &Value| match v {
        Value::Null => false,
        Value::String(s) => !s.is_empty(),
        Value::Number(n) => n.as_f64() != Some(0.0),
        _ => true,
    };
    let detail = if ["details", "state", "partyMax", "start", "end"].iter().any(|k| truthy(&d[k])) { d } else { Value::Null };
    json!({
        "name": if same { scan.unwrap().0.to_owned() } else { title },
        "processName": if same { scan.unwrap().1.to_owned() } else { ctx.sender_process.map_or(rpc_key, str::to_owned) },
        "source": "rpc",
        "detail": detail,
    })
}

/// `activityKey`: identity of what the page was told.
pub fn activity_key(a: &Value) -> Option<String> {
    if a.is_null() {
        return None;
    }
    let d = &a["detail"];
    let g = |k: &str| if d.is_object() { d[k].clone() } else { Value::Null };
    Some(serde_json::to_string(&json!([a["processName"], a["name"], a["source"], g("details"), g("state"), g("partySize"), g("partyMax"), g("start"), g("end")])).unwrap())
}

/// `senderAlias`: a pattern game, or a known mod runtime (FiveM / RedM).
pub fn sender_alias(proc: &str, pattern_game: Option<String>) -> Option<String> {
    if pattern_game.is_some() {
        return pattern_game;
    }
    static R: OnceLock<[(Regex, &str); 2]> = OnceLock::new();
    let r = R.get_or_init(|| [(Regex::new(r"^fivem(_[a-z0-9]+)*$").unwrap(), "Grand Theft Auto V (FiveM)"), (Regex::new(r"^redm(_[a-z0-9]+)*$").unwrap(), "Red Dead Redemption 2 (RedM)")]);
    r.iter().find(|(re, _)| re.is_match(proc)).map(|(_, n)| (*n).to_owned())
}

/// `HeldHintTracker`: a known RPC game runs, but another server holds the endpoint.
#[derive(Default)]
pub struct HeldHint {
    since: Option<f64>,
    game: Option<String>,
    fired: std::collections::HashSet<String>,
}
impl HeldHint {
    pub fn tick(&mut self, scan_game: Option<&str>, known: bool, foreign: bool, rpc_active: bool, enabled: bool, now: f64) -> Option<String> {
        let eligible = enabled && scan_game.is_some() && known && foreign && !rpc_active;
        if !eligible {
            self.since = None;
            self.game = None;
            return None;
        }
        let g = scan_game.unwrap();
        if self.game.as_deref() != Some(g) {
            self.game = Some(g.to_owned());
            self.since = Some(now);
        }
        if self.since.is_some_and(|s| now - s >= HELD_HINT_AFTER_MS) && !self.fired.contains(&game_name_key(g)) {
            self.fired.insert(game_name_key(g));
            return Some(g.to_owned());
        }
        None
    }
}

// ── the server's per-connection protocol ────────────────────────────────

fn ready_data() -> Value {
    json!({
        "v": 1,
        "config": { "cdn_host": "cdn.discordapp.com", "api_endpoint": "//discord.com/api", "environment": "production" },
        "user": { "id": "0", "username": "cipherline", "discriminator": "0", "global_name": "Cipherline", "avatar": null, "avatar_decoration_data": null, "bot": false, "flags": 0, "premium_type": 0 },
    })
}

/// What the transport must do for one connection.
#[derive(Debug, PartialEq)]
pub enum Out {
    Write(Vec<u8>),
    /// Send this CLOSE frame, then close the connection.
    Close(Vec<u8>),
    /// Close now (the peer sent CLOSE, or the connection is gone).
    Drop,
}

struct Conn {
    id: u64,
    decoder: FrameDecoder,
    client_id: Option<String>,
    presence: Option<(u64, Value)>,
    tokens: f64,
    refilled_at: f64,
    over_budget: u32,
    last_frame_at: f64,
    opened_at: f64,
    closed: bool,
}

/// The connections and the "current presence" of `RpcIpcServer`.
pub struct Server {
    conns: Vec<Conn>,
    next_id: u64,
    next_presence: u64,
    last_emitted: Option<u64>,
    pub max_connections: usize,
}

impl Default for Server {
    fn default() -> Self {
        Server { conns: Vec::new(), next_id: 0, next_presence: 0, last_emitted: None, max_connections: MAX_CONNECTIONS }
    }
}

impl Server {
    /// A new connection: its id, or None when full (close it).
    pub fn accept(&mut self, now: f64) -> Option<u64> {
        if self.conns.len() >= self.max_connections {
            return None;
        }
        let id = self.next_id;
        self.next_id += 1;
        self.conns.push(Conn { id, decoder: FrameDecoder::default(), client_id: None, presence: None, tokens: RATE_BURST, refilled_at: now, over_budget: 0, last_frame_at: now, opened_at: now, closed: false });
        Some(id)
    }
    pub fn connection_count(&self) -> usize {
        self.conns.len()
    }
    fn conn(&mut self, id: u64) -> Option<&mut Conn> {
        self.conns.iter_mut().find(|c| c.id == id && !c.closed)
    }

    /// Bytes from connection `id`. Returns what to do, and whether the presence changed.
    pub fn on_data(&mut self, id: u64, chunk: &[u8], now: f64) -> (Vec<Out>, bool) {
        let mut out = Vec::new();
        let mut changed = false;
        let frames = match self.conn(id).map(|c| c.decoder.push(chunk)) {
            None => return (out, false),
            Some(Ok(f)) => f,
            Some(Err((_, msg))) => {
                changed |= self.close(id, CLOSE_UNSUPPORTED, &msg, &mut out);
                return (out, changed);
            }
        };
        for f in frames {
            let Some(c) = self.conn(id) else { break };
            // token bucket
            let add = ((now - c.refilled_at) / 1000.0) * RATE_REFILL_PER_SEC;
            if add > 0.0 {
                c.tokens = RATE_BURST.min(c.tokens + add);
                c.refilled_at = now;
            }
            if c.tokens < 1.0 {
                c.over_budget += 1;
                let (ob, op) = (c.over_budget, f.op);
                if ob == 1 && op == OP_FRAME {
                    out.push(Out::Write(reply(f.data.as_ref(), Some("ERROR"), json!({ "code": 5011, "message": "Rate limited" }))));
                }
                if ob >= RATE_DROP_AFTER {
                    changed |= self.close(id, CLOSE_RATE_LIMITED, "Rate limited", &mut out);
                    return (out, changed);
                }
                continue;
            }
            c.tokens -= 1.0;
            c.over_budget = 0;
            c.last_frame_at = now;
            changed |= self.on_frame(id, f, now, &mut out);
        }
        (out, changed)
    }

    fn on_frame(&mut self, id: u64, f: Frame, now: f64, out: &mut Vec<Out>) -> bool {
        let data = f.data.map(Value::Object);
        match f.op {
            OP_PING => {
                out.push(Out::Write(encode_frame(OP_PONG, data.as_ref().unwrap_or(&Value::Null))));
                false
            }
            OP_PONG => false,
            OP_CLOSE => {
                let ch = self.drop_conn(id);
                out.push(Out::Drop);
                ch
            }
            OP_HANDSHAKE => {
                let c = self.conn(id).unwrap();
                if c.client_id.is_some() {
                    return self.close(id, CLOSE_UNSUPPORTED, "Already handshaken", out);
                }
                let v = data.as_ref().and_then(|d| d.get("v"));
                if !(v == Some(&json!(1)) || v == Some(&json!("1")) || v.and_then(Value::as_f64) == Some(1.0)) {
                    return self.close(id, CLOSE_INVALID_VERSION, "Invalid version", out);
                }
                if !is_client_id(data.as_ref().and_then(|d| d.get("client_id"))) {
                    return self.close(id, CLOSE_INVALID_CLIENT_ID, "Invalid client ID", out);
                }
                c.client_id = Some(data.as_ref().unwrap()["client_id"].as_str().unwrap().to_owned());
                out.push(Out::Write(encode_frame(OP_FRAME, &json!({ "cmd": "DISPATCH", "evt": "READY", "data": ready_data(), "nonce": null }))));
                false
            }
            _ => {
                let Some(client) = self.conn(id).unwrap().client_id.clone() else {
                    return self.close(id, CLOSE_UNSUPPORTED, "Need to handshake first", out);
                };
                self.on_command(id, &client, data, now, out)
            }
        }
    }

    fn on_command(&mut self, id: u64, client: &str, data: Option<Value>, now: f64, out: &mut Vec<Out>) -> bool {
        let req = data.as_ref().and_then(Value::as_object);
        let Some(cmd) = req.and_then(|d| d.get("cmd")).and_then(Value::as_str).map(str::to_owned) else {
            out.push(Out::Write(reply(req, Some("ERROR"), json!({ "code": 4000, "message": "Missing cmd" }))));
            return false;
        };
        let args = req.and_then(|d| d.get("args")).filter(|a| a.is_object()).cloned().unwrap_or_else(|| json!({}));
        match cmd.as_str() {
            "SET_ACTIVITY" => {
                let res = sanitize_activity(args.get("activity"), now);
                if res["ok"] != json!(true) {
                    out.push(Out::Write(reply(req, Some("ERROR"), json!({ "code": 4000, "message": res["error"] }))));
                    return false;
                }
                let a = res["activity"].clone();
                let presence = (!a.is_null()).then(|| {
                    let mut p = a.as_object().unwrap().clone();
                    p.insert("clientId".into(), json!(client));
                    p.insert("pid".into(), json!(pid_of(args.get("pid"))));
                    p.insert("at".into(), json!(now as i64));
                    self.next_presence += 1;
                    (self.next_presence, Value::Object(p))
                });
                let ack = if a.is_null() {
                    Value::Null
                } else {
                    let mut m = Map::new();
                    m.insert("application_id".into(), json!(client));
                    m.insert("type".into(), json!(0));
                    m.insert("name".into(), json!(""));
                    if let Some(d) = a["details"].as_str() {
                        m.insert("details".into(), json!(d));
                    }
                    if let Some(s) = a["state"].as_str() {
                        m.insert("state".into(), json!(s));
                    }
                    Value::Object(m)
                };
                if let Some(c) = self.conn(id) {
                    c.presence = presence;
                }
                out.push(Out::Write(reply(req, None, ack)));
                self.changed()
            }
            "SUBSCRIBE" | "UNSUBSCRIBE" => {
                out.push(Out::Write(reply(req, None, json!({ "evt": args.get("evt").and_then(Value::as_str) }))));
                false
            }
            _ => {
                let c64 = String::from_utf16_lossy(&cmd.encode_utf16().take(64).collect::<Vec<u16>>());
                out.push(Out::Write(reply(req, Some("ERROR"), json!({ "code": 4002, "message": format!("Unsupported command {c64}") }))));
                false
            }
        }
    }

    /// `closeConn`: CLOSE frame, then gone. Returns whether the presence changed.
    fn close(&mut self, id: u64, code: u32, message: &str, out: &mut Vec<Out>) -> bool {
        if self.conn(id).is_none() {
            return false;
        }
        out.push(Out::Close(encode_frame(OP_CLOSE, &json!({ "code": code, "message": message }))));
        self.drop_conn(id)
    }
    /// The connection is gone (peer closed / error). Returns whether the presence changed.
    pub fn drop_conn(&mut self, id: u64) -> bool {
        let Some(i) = self.conns.iter().position(|c| c.id == id && !c.closed) else { return false };
        let had = self.conns[i].presence.is_some();
        self.conns.remove(i);
        had && self.changed()
    }
    /// `sweepIdle`: a connection with no presence that sent nothing for 2 minutes.
    pub fn sweep_idle(&mut self, now: f64) -> Vec<(u64, Vec<u8>)> {
        let ids: Vec<u64> = self.conns.iter().filter(|c| c.presence.is_none() && now - c.last_frame_at > IDLE_TIMEOUT_MS).map(|c| c.id).collect();
        ids.into_iter().map(|id| { self.drop_conn(id); (id, encode_frame(OP_CLOSE, &json!({ "code": CLOSE_NORMAL, "message": "Idle" }))) }).collect()
    }
    /// Handshake timeout: no handshake within 10 s of connecting.
    pub fn sweep_handshake(&mut self, now: f64) -> Vec<(u64, Vec<u8>)> {
        let ids: Vec<u64> = self.conns.iter().filter(|c| c.client_id.is_none() && now - c.opened_at >= HANDSHAKE_TIMEOUT_MS).map(|c| c.id).collect();
        ids.into_iter().map(|id| { self.drop_conn(id); (id, encode_frame(OP_CLOSE, &json!({ "code": CLOSE_UNSUPPORTED, "message": "Handshake timeout" }))) }).collect()
    }
    /// Every connection closed (the listener stops / yields).
    pub fn close_all(&mut self) -> Vec<(u64, Vec<u8>)> {
        let ids: Vec<u64> = self.conns.iter().map(|c| c.id).collect();
        ids.into_iter().map(|id| { self.drop_conn(id); (id, encode_frame(OP_CLOSE, &json!({ "code": CLOSE_NORMAL, "message": "Rich Presence listener stopped" }))) }).collect()
    }
    /// The most recently set live presence.
    pub fn current(&self) -> Option<&Value> {
        let mut best: Option<&(u64, Value)> = None;
        for c in &self.conns {
            if let Some(p) = &c.presence {
                if best.is_none_or(|b| p.1["at"].as_f64() >= b.1["at"].as_f64()) {
                    best = Some(p);
                }
            }
        }
        best.map(|b| &b.1)
    }
    fn current_serial(&self) -> Option<u64> {
        let mut best: Option<&(u64, Value)> = None;
        for c in &self.conns {
            if let Some(p) = &c.presence {
                if best.is_none_or(|b| p.1["at"].as_f64() >= b.1["at"].as_f64()) {
                    best = Some(p);
                }
            }
        }
        best.map(|b| b.0)
    }
    /// `emitIfChanged`: true when the current presence is a different one than last told.
    fn changed(&mut self) -> bool {
        let cur = self.current_serial();
        if cur == self.last_emitted {
            return false;
        }
        self.last_emitted = cur;
        true
    }
}

fn reply(req: Option<&Map<String, Value>>, evt: Option<&str>, data: Value) -> Vec<u8> {
    let nonce = req.and_then(|r| r.get("nonce")).and_then(Value::as_str).filter(|n| js_len(n) <= 128);
    let cmd = req.and_then(|r| r.get("cmd")).and_then(Value::as_str).map(|c| String::from_utf16_lossy(&c.encode_utf16().take(64).collect::<Vec<u16>>()));
    encode_frame(OP_FRAME, &json!({ "cmd": cmd, "evt": evt, "nonce": nonce, "data": data }))
}

#[cfg(test)]
mod tests;
