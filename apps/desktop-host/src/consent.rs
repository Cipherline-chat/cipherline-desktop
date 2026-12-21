//! Capture consent: port of Electron's `electron/capture-consent.ts` (security audit E-5).
//!
//! The share picker is page UI, so a compromised page could otherwise name any screen
//! or window (or start per-process / whole-system audio) and the host would capture it
//! silently. Instead:
//! 1. When the user picks a source in OUR picker, the page asks the host to MINT a grant
//!    for exactly that source (and whether audio was chosen): an opaque, single-use,
//!    short-lived token bound to the sender and the source.
//! 2. The capture that follows must present it. A video capture WITHOUT a valid,
//!    TRUSTED grant is not refused outright: the host shows a native confirmation
//!    naming the source from its OWN list ("Don't allow" is the default; dismissing
//!    denies). Audio never prompts: it needs a valid trusted grant AND a live share.
//! 3. "Trusted" means minted within 10 s of REAL input in our window (or the share
//!    hotkey), which page script cannot forge, or a re-share of the source allowed
//!    within the last 2 minutes (automatic republish).
//!
//! `tests/fixtures/consent.json` holds the real TS module's answers to 8,400 scripted
//! operations (`tools/consent-fixture.mjs`); the tests replay them. The video half is
//! split in two (`authorize_video_begin` / `_finish`) so the host never holds the
//! consent lock while a dialog is open; replayed sequentially it is the TS function.
//! Not ported: `beginNativeShare` (Linux portal shares only).

use crate::host_i18n::{tr, trf};
use serde_json::{json, Value};

pub const GRANT_TTL_MS: f64 = 30_000.0;
pub const AUDIO_AFTER_VIDEO_MS: f64 = 120_000.0;
pub const PRESENCE_WINDOW_MS: f64 = 10_000.0;
pub const CONTINUATION_MS: f64 = 120_000.0;
pub const DECLINE_COOLDOWN_MS: f64 = 30_000.0;
pub const MAX_OUTSTANDING_PER_SENDER: usize = 8;
const MAX_LIVE_SOURCES_PER_SENDER: usize = 4;

/// `/^(screen|window):[A-Za-z0-9_.:-]{1,80}$/`
pub fn is_capture_source_id(v: &Value) -> bool {
    let Some(s) = v.as_str() else { return false };
    let rest = s.strip_prefix("screen:").or_else(|| s.strip_prefix("window:"));
    rest.is_some_and(|r| (1..=80).contains(&r.len()) && r.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b':' | b'-')))
}

fn is_control_or_bidi(c: char) -> bool {
    matches!(c as u32, 0x00..=0x1f | 0x7f | 0x2028..=0x2029 | 0x202a..=0x202e | 0x2066..=0x2069)
}
/// JS regex `\s`.
fn is_js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}

/// `sanitizeLabel`: control/bidi characters out, whitespace collapsed, capped (UTF-16 units).
pub fn sanitize_label(raw: &Value, max: usize) -> String {
    let s = raw.as_str().unwrap_or("");
    let mut out = String::new();
    let mut in_space = false;
    for c in s.chars() {
        if is_control_or_bidi(c) || is_js_space(c) {
            in_space = true;
        } else {
            if in_space && !out.is_empty() {
                out.push(' ');
            }
            in_space = false;
            out.push(c);
        }
    }
    if out.is_empty() {
        return "Untitled".into();
    }
    let u: Vec<u16> = out.encode_utf16().collect();
    if u.len() > max {
        format!("{}…", String::from_utf16_lossy(&u[..max - 1]))
    } else {
        out
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Screen,
    Window,
}

#[derive(Debug, Clone)]
pub struct Prompt {
    pub kind: Kind,
    pub name: String,
    pub with_audio: bool,
}

/// `describePrompt`: the dialog's message and detail.
pub fn describe_prompt(p: &Prompt) -> (String, String) {
    let name = sanitize_label(&json!(p.name), 120);
    match p.kind {
        Kind::Screen => (
            trf("Cipherline wants to share your screen: {name}", &[("name", &name)]),
            if p.with_audio {
                tr("Everything on this screen will be visible to the people in your call. Audio will be shared too.\n\nOnly allow this if you just asked to share your screen.")
            } else {
                tr("Everything on this screen will be visible to the people in your call.\n\nOnly allow this if you just asked to share your screen.")
            },
        ),
        Kind::Window => (
            trf("Cipherline wants to share a window: {name}", &[("name", &name)]),
            if p.with_audio {
                tr("Everything shown in this window will be visible to the people in your call. Its audio will be shared too.\n\nOnly allow this if you just asked to share it.")
            } else {
                tr("Everything shown in this window will be visible to the people in your call.\n\nOnly allow this if you just asked to share it.")
            },
        ),
    }
}

#[derive(Debug, Clone)]
struct Grant {
    token: String,
    sender: i64,
    source_id: String,
    audio: bool,
    trusted: bool,
    confirmed: bool,
    created_at: f64,
    video_used_at: Option<f64>,
    audio_used: bool,
}

impl Grant {
    fn video_deadline(&self) -> f64 {
        self.created_at + GRANT_TTL_MS
    }
    fn audio_deadline(&self) -> f64 {
        self.video_deadline().max(self.video_used_at.map_or(0.0, |v| v + AUDIO_AFTER_VIDEO_MS))
    }
}

/// `video_begin` result: decided now, or a dialog the caller must show (then `_finish`).
pub enum VideoStep {
    Decided(Value),
    Ask(Ticket),
}

pub struct Ticket {
    pub prompt: Prompt,
    sender: i64,
    source_id: String,
    token: Option<String>,
    audio: bool,
    status: &'static str,
}

/// Live shares per sender: (source id, since, carries audio, via a screen), oldest first.
/// "Via a screen": a WINDOW live only as the audio of a screen share its video fell back to
/// (capture-consent.ts `viaScreen`); dropped with the sender's last screen entry.
type LiveShares = Vec<(i64, Vec<LiveEntry>)>;
type LiveEntry = (String, f64, bool, bool);

fn drop_orphaned_via_screen(m: &mut Vec<LiveEntry>) {
    if m.iter().any(|e| e.0.starts_with("screen:")) {
        return;
    }
    m.retain(|e| !e.3);
}

#[derive(Default)]
pub struct Consent {
    grants: Vec<Grant>,
    presence_by_sender: Vec<(i64, f64)>,
    presence_global: f64,
    active: Vec<(i64, String, f64)>,
    live: LiveShares,
    prompt_in_flight: bool,
    declined_until: f64,
}

impl Consent {
    fn sweep(&mut self, t: f64) {
        self.grants.retain(|g| !(t > g.audio_deadline() + 1000.0 || (g.video_used_at.is_some() && g.audio_used)));
        self.active.retain(|a| t - a.2 <= CONTINUATION_MS);
    }

    /// Real input in our window (`Some(sender)`), or a host-originated trigger such as
    /// the share hotkey (`None`).
    pub fn note_presence(&mut self, sender: Option<i64>, t: f64) {
        match sender {
            None => self.presence_global = t,
            Some(s) => match self.presence_by_sender.iter_mut().find(|p| p.0 == s) {
                Some(p) => p.1 = t,
                None => self.presence_by_sender.push((s, t)),
            },
        }
    }
    fn presence_fresh(&self, sender: i64, t: f64) -> bool {
        let by = self.presence_by_sender.iter().find(|p| p.0 == sender).map_or(0.0, |p| p.1);
        t - by.max(self.presence_global) <= PRESENCE_WINDOW_MS
    }

    fn set_active(&mut self, sender: i64, source: &str, t: f64) {
        self.active.retain(|a| a.0 != sender);
        self.active.push((sender, source.to_owned(), t));
    }
    fn mark_live(&mut self, sender: i64, source: &str, audio: bool, t: f64) {
        self.mark_live_via(sender, source, audio, false, t);
    }
    fn mark_live_via(&mut self, sender: i64, source: &str, audio: bool, via_screen: bool, t: f64) {
        let m = match self.live.iter_mut().position(|l| l.0 == sender) {
            Some(i) => &mut self.live[i].1,
            None => {
                self.live.push((sender, Vec::new()));
                &mut self.live.last_mut().unwrap().1
            }
        };
        m.retain(|e| e.0 != source);
        m.push((source.to_owned(), t, audio, via_screen));
        while m.len() > MAX_LIVE_SOURCES_PER_SENDER {
            m.remove(0);
        }
        // The screen a fallback window's audio rode on may just have been evicted.
        drop_orphaned_via_screen(m);
    }
    fn live_of(&mut self, sender: i64, source: &str) -> Option<&mut LiveEntry> {
        let m = &mut self.live.iter_mut().find(|l| l.0 == sender)?.1;
        drop_orphaned_via_screen(m);
        m.iter_mut().find(|e| e.0 == source)
    }
    fn has_live_screen(&self, sender: i64) -> bool {
        self.live.iter().find(|l| l.0 == sender).is_some_and(|l| l.1.iter().any(|e| e.0.starts_with("screen:")))
    }
    fn evict_for(&mut self, sender: i64) {
        loop {
            let mine: Vec<(f64, usize)> = self.grants.iter().enumerate().filter(|(_, g)| g.sender == sender).map(|(i, g)| (g.created_at, i)).collect();
            if mine.len() < MAX_OUTSTANDING_PER_SENDER {
                return;
            }
            // Oldest first; ties keep insertion order (JS's stable sort).
            let oldest = mine.iter().fold(mine[0], |a, b| if b.0 < a.0 { *b } else { a });
            self.grants.remove(oldest.1);
        }
    }

    /// `capture:mint-grant`.
    pub fn mint(&mut self, sender: i64, source_id: &Value, audio: &Value, t: f64, new_token: &mut dyn FnMut() -> String) -> Value {
        let (true, Some(audio)) = (is_capture_source_id(source_id), audio.as_bool()) else { return json!({ "ok": false, "reason": "bad_request" }) };
        let source_id = source_id.as_str().unwrap().to_owned();
        self.sweep(t);
        // A source whose share is still LIVE for this sender continues however long ago its capture started
        // (a mid-share restart is the same share the user allowed; it must never prompt).
        let continuation = self.active.iter().any(|a| a.0 == sender && a.1 == source_id && t - a.2 <= CONTINUATION_MS) || self.live_of(sender, &source_id).is_some();
        let trusted = self.presence_fresh(sender, t) || continuation;
        self.evict_for(sender);
        let token = new_token();
        self.grants.push(Grant { token: token.clone(), sender, source_id, audio, trusted, confirmed: false, created_at: t, video_used_at: None, audio_used: false });
        json!({ "ok": true, "token": token, "trusted": trusted })
    }

    /// Is `token` a grant `sender` may spend on `video` (else audio) now? Does not spend it.
    fn inspect(&self, sender: i64, token: &Value, video: bool, matches: &dyn Fn(&str) -> bool, wants_audio: bool, t: f64) -> (&'static str, Option<usize>) {
        if token.is_null() || token.as_str() == Some("") {
            return ("missing", None);
        }
        let Some(tok) = token.as_str() else { return ("unknown", None) };
        let Some(i) = self.grants.iter().position(|g| g.token == tok) else { return ("unknown", None) };
        let g = &self.grants[i];
        if g.sender != sender {
            return ("sender", None);
        }
        if video {
            if g.video_used_at.is_some() {
                return ("used", None);
            }
            if t > g.video_deadline() {
                return ("expired", None);
            }
            if !matches(&g.source_id) {
                return ("source", None);
            }
            if wants_audio && !g.audio {
                return ("audio", None);
            }
        } else {
            if g.audio_used {
                return ("used", None);
            }
            if t > g.audio_deadline() {
                return ("expired", None);
            }
            if !g.audio {
                return ("audio", None);
            }
            if !matches(&g.source_id) {
                return ("source", None);
            }
        }
        ("valid", Some(i))
    }

    /// The video half (`desktop-capturer-resolve`), step 1. `source` is the host's own
    /// record of the source (id + name from its list), never the page's words.
    pub fn video_begin(&mut self, sender: i64, token: &Value, source_id: &str, source_name: &str, with_audio: bool, t: f64) -> VideoStep {
        self.sweep(t);
        let kind = if source_id.starts_with("window:") { Kind::Window } else { Kind::Screen };
        let (status, gi) = self.inspect(sender, token, true, &|sid| sid == source_id, with_audio, t);
        let mut audio = with_audio;
        let mut grant_token = None;
        if let Some(i) = gi {
            let g = &mut self.grants[i];
            g.video_used_at = Some(t); // spent, whatever happens next
            audio = g.audio;
            grant_token = Some(g.token.clone());
            if g.trusted || g.confirmed {
                self.set_active(sender, source_id, t);
                self.mark_live(sender, source_id, audio, t);
                return VideoStep::Decided(json!({ "allowed": true, "via": "grant", "grant": status }));
            }
        }
        if self.prompt_in_flight {
            return VideoStep::Decided(json!({ "allowed": false, "why": "busy", "grant": status }));
        }
        if t < self.declined_until {
            return VideoStep::Decided(json!({ "allowed": false, "why": "cooldown", "grant": status }));
        }
        self.prompt_in_flight = true;
        VideoStep::Ask(Ticket { prompt: Prompt { kind, name: source_name.to_owned(), with_audio: audio }, sender, source_id: source_id.to_owned(), token: grant_token, audio, status })
    }

    /// Step 2: the dialog's answer (`true` only for an explicit "Allow").
    pub fn video_finish(&mut self, tk: Ticket, allowed: bool, t: f64) -> Value {
        self.prompt_in_flight = false;
        if !allowed {
            self.declined_until = t + DECLINE_COOLDOWN_MS;
            return json!({ "allowed": false, "why": "declined", "grant": tk.status });
        }
        if let Some(tok) = &tk.token {
            if let Some(g) = self.grants.iter_mut().find(|g| &g.token == tok) {
                g.confirmed = true; // the user said yes to this share, audio included
            }
        }
        self.set_active(tk.sender, &tk.source_id, t);
        self.mark_live(tk.sender, &tk.source_id, tk.audio, t);
        json!({ "allowed": true, "via": "dialog", "grant": tk.status })
    }

    /// The audio half (`audio:start-window-capture`). Never asks.
    pub fn authorize_audio(&mut self, sender: i64, token: &Value, matches: &dyn Fn(&str) -> bool, t: f64) -> Value {
        self.sweep(t);
        let (status, gi) = self.inspect(sender, token, false, matches, false, t);
        let Some(i) = gi else { return json!({ "allowed": false, "why": "no_grant", "grant": status }) };
        self.grants[i].audio_used = true; // spent, whatever happens next
        let g = self.grants[i].clone();
        if !(g.trusted || g.confirmed) {
            return json!({ "allowed": false, "why": "untrusted", "grant": status });
        }
        let has_live = self.live_of(sender, &g.source_id).is_some();
        // A WINDOW whose video fell back to a capture of a SCREEN (src/utils/windowShareFallback.ts):
        // its own audio rides on that live screen share (capture-consent.ts viaScreenFallback). The
        // grant must still be trusted (or confirmed), minted with audio, for exactly this window.
        let via_screen = !has_live && g.video_used_at.is_none() && g.source_id.starts_with("window:") && self.has_live_screen(sender);
        if !(g.video_used_at.is_some() || has_live || via_screen) {
            return json!({ "allowed": false, "why": "no_share", "grant": status });
        }
        if let Some(l) = self.live_of(sender, &g.source_id) {
            l.2 = true;
        }
        if via_screen {
            self.mark_live_via(sender, &g.source_id, true, true, t);
        }
        json!({ "allowed": true, "via": "grant", "grant": status })
    }

    /// `capture:continue-grant`: an automatic restart of the share that is already live.
    pub fn continue_live(&mut self, sender: i64, source_id: &Value, audio: &Value, t: f64, new_token: &mut dyn FnMut() -> String) -> Value {
        let (true, Some(audio)) = (is_capture_source_id(source_id), audio.as_bool()) else { return json!({ "ok": false, "reason": "bad_request" }) };
        let source_id = source_id.as_str().unwrap().to_owned();
        self.sweep(t);
        let fresh = self.presence_fresh(sender, t);
        let Some(live_audio) = self.live_of(sender, &source_id).map(|l| l.2) else { return json!({ "ok": false, "reason": "no_share" }) };
        let with_audio = audio && (live_audio || fresh);
        self.evict_for(sender);
        let token = new_token();
        self.grants.push(Grant { token: token.clone(), sender, source_id: source_id.clone(), audio: with_audio, trusted: true, confirmed: true, created_at: t, video_used_at: Some(t), audio_used: false });
        self.set_active(sender, &source_id, t);
        if let Some(l) = self.live_of(sender, &source_id) {
            l.1 = t;
            if with_audio {
                l.2 = true;
            }
        }
        json!({ "ok": true, "token": token, "audio": with_audio })
    }

    /// The sender's share ended: audio can no longer be started on it.
    pub fn end_share(&mut self, sender: i64, t: f64) {
        // The page reports "no share" while it republishes a live share: the restart that follows is the
        // same share, so the continuation window starts from now for the source that was live.
        let latest = self.live.iter().find(|l| l.0 == sender).and_then(|l| {
            l.1.iter().filter(|e| !e.3).fold(None::<&LiveEntry>, |best, e| match best { Some(b) if b.1 > e.1 => Some(b), _ => Some(e) }).map(|e| e.0.clone())
        });
        if let Some(src) = latest {
            self.set_active(sender, &src, t);
        }
        self.live.retain(|l| l.0 != sender);
    }
    /// The page went away (reload / crash): forget everything keyed by it.
    pub fn forget_sender(&mut self, sender: i64) {
        self.grants.retain(|g| g.sender != sender);
        self.presence_by_sender.retain(|p| p.0 != sender);
        self.active.retain(|a| a.0 != sender);
        self.live.retain(|l| l.0 != sender);
    }
    pub fn outstanding(&self) -> usize {
        self.grants.len()
    }
    pub fn is_share_live(&self, sender: i64) -> bool {
        self.live.iter().any(|l| l.0 == sender)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_audio_rides_on_a_screen_fallback() {
        let mut c = Consent::default();
        let mut n = 0;
        let mut tok = || { n += 1; format!("tok{n}") };
        let t = 1_000_000.0;
        c.note_presence(Some(1), t);
        // The window's share fell back to its monitor: a trusted screen grant spent on video.
        let screen = c.mint(1, &json!("screen:0:0"), &json!(true), t, &mut tok);
        assert!(matches!(c.video_begin(1, &screen["token"], "screen:0:0", "Screen 1", true, t + 10.0), VideoStep::Decided(ref v) if v["allowed"] == true));
        // The window's own audio grant (never used for video) is allowed while the screen is live.
        let win = c.mint(1, &json!("window:1001:0"), &json!(true), t + 20.0, &mut tok);
        let r = c.authorize_audio(1, &win["token"], &|sid| sid == "window:1001:0", t + 30.0);
        assert_eq!(r["allowed"], true, "{r}");
        // ... and is now live: an automatic restart may continue it with audio.
        assert_eq!(c.continue_live(1, &json!("window:1001:0"), &json!(true), t + 40.0, &mut tok)["ok"], true);
        // No screen share live: refused (no_share), exactly as before.
        c.end_share(1, t + 45.0);
        c.note_presence(Some(1), t + 50.0);
        let win2 = c.mint(1, &json!("window:1001:0"), &json!(true), t + 50.0, &mut tok);
        assert_eq!(c.authorize_audio(1, &win2["token"], &|sid| sid == "window:1001:0", t + 60.0)["why"], "no_share");
    }

    #[test]
    fn replays_electron_capture_consent_fixture() {
        let f: Value = serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/consent.json")).unwrap()).unwrap();
        let mut allowed = 0;
        for (si, steps) in f["scripts"].as_array().unwrap().iter().enumerate() {
            let mut t = 5_000_000.0;
            let mut n = 0;
            let mut tok = move || {
                n += 1;
                format!("tok{n}")
            };
            let mut c = Consent::default();
            for (i, st) in steps.as_array().unwrap().iter().enumerate() {
                let op = st["op"].as_array().unwrap();
                let w = format!("script {si} step {i} {op:?}");
                let sender = op.get(1).and_then(Value::as_i64).unwrap_or(0);
                let got = match op[0].as_str().unwrap() {
                    "notePresence" => {
                        c.note_presence(op[1].as_i64(), t);
                        Value::Null
                    }
                    "mint" => c.mint(sender, &op[2], &op[3], t, &mut tok),
                    "continueLive" => c.continue_live(sender, &op[2], &op[3], t, &mut tok),
                    "authorizeVideo" => match c.video_begin(sender, &op[2], op[3].as_str().unwrap(), op[4].as_str().unwrap(), op[5].as_bool().unwrap(), t) {
                        VideoStep::Decided(v) => v,
                        VideoStep::Ask(tk) => {
                            let (m, d) = describe_prompt(&tk.prompt);
                            assert!(m.starts_with("Cipherline wants to share"), "{w}: {m} {d}");
                            c.video_finish(tk, op[6].as_bool() == Some(true), t)
                        }
                    },
                    "authorizeAudio" => {
                        let m = op[3].clone();
                        let matches = move |sid: &str| if m.get("screen").is_some() { sid.starts_with("screen:") } else { m["id"].as_str() == Some(sid) };
                        c.authorize_audio(sender, &op[2], &matches, t)
                    }
                    "endShare" => {
                        c.end_share(sender, t);
                        Value::Null
                    }
                    "forgetSender" => {
                        c.forget_sender(sender);
                        Value::Null
                    }
                    "advance" => {
                        t += op[1].as_f64().unwrap();
                        Value::Null
                    }
                    o => panic!("{o}"),
                };
                assert_eq!(got, st["res"], "{w}");
                if got["allowed"] == json!(true) {
                    allowed += 1;
                }
                assert_eq!(c.outstanding() as u64, st["outstanding"].as_u64().unwrap(), "{w}: outstanding");
                assert_eq!(c.is_share_live(1), st["live1"].as_bool().unwrap(), "{w}: live1");
                assert_eq!(c.is_share_live(2), st["live2"].as_bool().unwrap(), "{w}: live2");
            }
        }
        assert!(allowed >= 50, "too few allowed outcomes compared: {allowed}");
        for l in f["labels"].as_array().unwrap() {
            assert_eq!(sanitize_label(&l["t"], 120), l["out"].as_str().unwrap(), "label {:?}", l["t"]);
        }
        for p in f["prompts"].as_array().unwrap() {
            let kind = if p["kind"] == "screen" { Kind::Screen } else { Kind::Window };
            let (m, d) = describe_prompt(&Prompt { kind, name: p["name"].as_str().unwrap().into(), with_audio: p["withAudio"].as_bool().unwrap() });
            assert_eq!(m, p["out"]["message"].as_str().unwrap());
            assert_eq!(d, p["out"]["detail"].as_str().unwrap());
        }
        for i in f["ids"].as_array().unwrap() {
            assert_eq!(is_capture_source_id(&i["v"]), i["ok"].as_bool().unwrap(), "id {:?}", i["v"]);
        }
    }
}
