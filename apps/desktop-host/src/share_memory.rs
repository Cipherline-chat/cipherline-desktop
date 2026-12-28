//! What did not work for screen sharing on THIS PC, so the next share does not run into it again.
//!
//! A tiny local JSON in the profile folder: which part failed, how often in a row, in one fixed word why, and when. Never uploaded, not in
//! backups, nothing about what was shared or with whom. It is forgotten when the app version or the Windows build changes, after
//! [`REMEMBER_MS`], and as soon as the part works again, so a PC never stays on the slower path for a reason that is gone.

use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const FILE: &str = "share-device-memory.json";
pub const REMEMBER_MS: u64 = 7 * 24 * 60 * 60 * 1000;
/// A failure that may be bad luck (a busy PC, a game that took the GPU) must happen this many times in a row.
pub const STRIKES: u32 = 2;

/// How Windows Graphics Capture is used on this PC.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WgcMode {
    /// Its callback does the work itself (measured and in use on Windows 11 24H2 and later).
    Direct,
    /// Its callback only rings; a worker thread does the work.
    Handoff,
    /// It hung here both ways: the other methods go first, this one is the last resort.
    Last,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Entry {
    strikes: u32,
    at_ms: u64,
    why: String,
}

impl Entry {
    fn holds(&self, now_ms: u64) -> bool {
        self.strikes >= STRIKES && now_ms.saturating_sub(self.at_ms) < REMEMBER_MS
    }
    fn json(&self) -> Value {
        json!({ "strikes": self.strikes, "at": self.at_ms, "why": self.why })
    }
    fn parse(v: &Value) -> Option<Entry> {
        Some(Entry {
            strikes: v.get("strikes")?.as_u64()?.min(100) as u32,
            at_ms: v.get("at")?.as_u64()?,
            why: v.get("why").and_then(Value::as_str).map(word).unwrap_or_default(),
        })
    }
}

/// Only our own fixed words get in: letters, digits, `_`, `:` and `-`, at most 48.
fn word(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ':' | '-')).take(48).collect()
}

#[derive(Debug, Default)]
struct State {
    loaded: bool,
    /// Windows Graphics Capture, one entry per way of using it ([`WgcMode::Direct`], [`WgcMode::Handoff`]).
    direct: Option<Entry>,
    handoff: Option<Entry>,
    native: Option<Entry>,
}

/// Which way to capture, before anything went wrong here. Windows 10 raises `FrameArrived` holding the D3D11 device's lock (capture_guard.rs);
/// from 26100 (Windows 11 24H2) on the direct way is proven by members' reports. Between them there is no proof, so the safe way.
pub fn default_wgc_mode(windows_build: u32, forced_handoff: Option<bool>) -> WgcMode {
    match forced_handoff {
        Some(true) => WgcMode::Handoff,
        Some(false) => WgcMode::Direct,
        None if windows_build >= 26_100 => WgcMode::Direct,
        None => WgcMode::Handoff,
    }
}

pub struct ShareMemory {
    file: Option<PathBuf>,
    /// App version and Windows build the entries belong to.
    stamp: String,
    state: Mutex<State>,
}

impl ShareMemory {
    /// `file` None = in memory only (tests, no profile).
    pub fn new(file: Option<PathBuf>, app_version: &str, windows_build: u32) -> Self {
        ShareMemory { file, stamp: format!("{app_version}/{windows_build}"), state: Mutex::new(State::default()) }
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        let mut g = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if !g.loaded {
            g.loaded = true;
            let v = self.file.as_ref().and_then(|f| std::fs::read_to_string(f).ok()).and_then(|s| serde_json::from_str::<Value>(&s).ok());
            if let Some(v) = v.filter(|v| v.get("stamp").and_then(Value::as_str) == Some(self.stamp.as_str())) {
                g.direct = v.get("wgcDirect").and_then(Entry::parse);
                g.handoff = v.get("wgcHandoff").and_then(Entry::parse);
                g.native = v.get("native").and_then(Entry::parse);
            }
        }
        g
    }

    fn save(&self, s: &State) {
        let Some(f) = &self.file else { return };
        let j = |e: &Option<Entry>| e.as_ref().map(Entry::json);
        let v = json!({ "stamp": self.stamp, "wgcDirect": j(&s.direct), "wgcHandoff": j(&s.handoff), "native": j(&s.native) });
        let tmp = f.with_extension("json.tmp");
        if std::fs::write(&tmp, v.to_string()).is_ok() {
            let _ = std::fs::rename(&tmp, f);
        }
    }

    fn strike(e: &mut Option<Entry>, proven: bool, why: &str, now_ms: u64) {
        let before = e.as_ref().filter(|x| now_ms.saturating_sub(x.at_ms) < REMEMBER_MS).map_or(0, |x| x.strikes);
        *e = Some(Entry { strikes: if proven { STRIKES.max(before + 1) } else { before + 1 }, at_ms: now_ms, why: word(why) });
    }

    /// How to use Windows Graphics Capture now.
    pub fn wgc_mode(&self, default: WgcMode, now_ms: u64) -> WgcMode {
        let s = self.state();
        let bad = |e: &Option<Entry>| e.as_ref().is_some_and(|e| e.holds(now_ms));
        if default == WgcMode::Direct && !bad(&s.direct) {
            WgcMode::Direct
        } else if bad(&s.handoff) {
            WgcMode::Last
        } else {
            WgcMode::Handoff
        }
    }

    /// Windows Graphics Capture gave no picture and another method then did (so the source was fine). `hung` = one of its steps was stuck.
    pub fn wgc_failed(&self, handoff: bool, hung: bool, why: &str, now_ms: u64) {
        let mut s = self.state();
        Self::strike(if handoff { &mut s.handoff } else { &mut s.direct }, hung, why, now_ms);
        self.save(&s);
    }

    /// Windows Graphics Capture delivers this way. (Working with the hand-off does not acquit the direct way.)
    pub fn wgc_works(&self, handoff: bool) {
        let mut s = self.state();
        let e = if handoff { &mut s.handoff } else { &mut s.direct };
        if e.take().is_some() {
            self.save(&s);
        }
    }

    /// The hardware (host-encoded) share failed. `hung` = its encoder never finished opening.
    pub fn native_failed(&self, hung: bool, why: &str, now_ms: u64) {
        let mut s = self.state();
        Self::strike(&mut s.native, hung, why, now_ms);
        self.save(&s);
    }

    pub fn native_works(&self) {
        let mut s = self.state();
        if s.native.take().is_some() {
            self.save(&s);
        }
    }

    /// Why the hardware share is not offered by itself on this PC right now (None = nothing against it).
    pub fn native_avoided(&self, now_ms: u64) -> Option<String> {
        self.state().native.as_ref().filter(|e| e.holds(now_ms)).map(|e| e.why.clone())
    }
}

/// Reads a hardware share's own events and remembers how it went.
pub struct NativeVerdict {
    announced: Option<Instant>,
    good: bool,
}

/// A hardware share that has run this long works on this PC.
pub const NATIVE_PROVEN: Duration = Duration::from_secs(30);

impl NativeVerdict {
    #[allow(clippy::new_without_default)]
    pub fn new() -> Self {
        NativeVerdict { announced: None, good: false }
    }

    pub fn event(&mut self, v: &Value, now: Instant, mem: &ShareMemory, now_ms: u64) {
        match v.get("event").and_then(Value::as_str) {
            Some("format") => {
                self.announced.get_or_insert(now);
            }
            Some("stats") if !self.good && self.announced.is_some_and(|t| now.saturating_duration_since(t) >= NATIVE_PROVEN) => {
                self.good = true;
                mem.native_works();
            }
            Some("fatal") => {
                let reason = v.get("reason").and_then(Value::as_str).unwrap_or("");
                let hung = reason.contains("encoder_open_timeout");
                // An encoder that says no at once (all its sessions are in use, an old driver) costs the next share nothing: not remembered.
                if hung || !reason.starts_with("encoder_unavailable") {
                    mem.native_failed(hung, reason, now_ms);
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_800_000_000_000;

    fn mem(build: u32) -> ShareMemory {
        ShareMemory::new(None, "1.0.0", build)
    }

    #[test]
    fn windows_10_hands_off_and_proven_builds_stay_as_they_are() {
        for b in [0, 17_763, 19_041, 19_044, 19_045, 22_000, 22_631, 26_099] {
            assert_eq!(default_wgc_mode(b, None), WgcMode::Handoff, "{b}");
        }
        for b in [26_100, 26_200, 26_300] {
            assert_eq!(default_wgc_mode(b, None), WgcMode::Direct, "{b}");
        }
        assert_eq!(default_wgc_mode(26_200, Some(true)), WgcMode::Handoff);
        assert_eq!(default_wgc_mode(19_044, Some(false)), WgcMode::Direct);
    }

    #[test]
    fn a_hang_is_remembered_at_once_and_a_miss_only_the_second_time() {
        let m = mem(19_044);
        m.wgc_failed(true, false, "nothing_arrived", NOW);
        assert_eq!(m.wgc_mode(WgcMode::Handoff, NOW), WgcMode::Handoff, "once can be bad luck");
        m.wgc_failed(true, false, "nothing_arrived", NOW + 1);
        assert_eq!(m.wgc_mode(WgcMode::Handoff, NOW + 2), WgcMode::Last);
        let m = mem(19_044);
        m.wgc_failed(true, true, "hung:readback", NOW);
        assert_eq!(m.wgc_mode(WgcMode::Handoff, NOW), WgcMode::Last);
    }

    #[test]
    fn a_miss_between_two_good_shares_never_adds_up() {
        let m = mem(26_200);
        for i in 0..5 {
            m.wgc_failed(false, false, "nothing_arrived", NOW + i);
            assert_eq!(m.wgc_mode(WgcMode::Direct, NOW + i), WgcMode::Direct);
            m.wgc_works(false);
        }
    }

    #[test]
    fn the_direct_way_hanging_moves_to_the_worker_before_giving_the_method_up() {
        let m = mem(26_200);
        m.wgc_failed(false, true, "hung:encoder", NOW);
        assert_eq!(m.wgc_mode(WgcMode::Direct, NOW), WgcMode::Handoff);
        m.wgc_works(true); // the worker's way works: that says nothing for the direct one
        assert_eq!(m.wgc_mode(WgcMode::Direct, NOW), WgcMode::Handoff);
        m.wgc_failed(true, false, "nothing_arrived", NOW + 1);
        assert_eq!(m.wgc_mode(WgcMode::Direct, NOW + 1), WgcMode::Handoff, "one miss of the worker's way changes nothing");
        m.wgc_failed(true, true, "hung:frame", NOW + 2);
        assert_eq!(m.wgc_mode(WgcMode::Direct, NOW + 2), WgcMode::Last);
    }

    #[test]
    fn it_survives_a_restart_and_ends_with_a_new_version_a_new_windows_or_a_week() {
        let dir = std::env::temp_dir().join(format!("cl-share-memory-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join(FILE);
        let open = |v: &str, b: u32| ShareMemory::new(Some(f.clone()), v, b);
        let m = open("1.0.0", 19_044);
        m.wgc_failed(true, true, "hung:readback", NOW);
        m.native_failed(true, "encoder_unavailable:encoder_open_timeout:nvenc_session", NOW);
        assert_eq!(open("1.0.0", 19_044).wgc_mode(WgcMode::Handoff, NOW + 5), WgcMode::Last);
        assert_eq!(open("1.0.0", 19_044).native_avoided(NOW + 5).as_deref(), Some("encoder_unavailable:encoder_open_timeout:nvenc_s"));
        assert_eq!(open("1.0.1", 19_044).wgc_mode(WgcMode::Handoff, NOW + 5), WgcMode::Handoff);
        assert_eq!(open("1.0.0", 19_045).native_avoided(NOW + 5), None);
        assert_eq!(open("1.0.0", 19_044).wgc_mode(WgcMode::Handoff, NOW + REMEMBER_MS), WgcMode::Handoff);
        // A broken file is an empty memory, not a failed share.
        std::fs::write(&f, "{\"stamp\":\"1.0.0/19044\",\"wgcHandoff\":{\"strikes\":\"x\"}").unwrap();
        assert_eq!(open("1.0.0", 19_044).wgc_mode(WgcMode::Handoff, NOW), WgcMode::Handoff);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_file_holds_fixed_words_and_numbers_only() {
        let dir = std::env::temp_dir().join(format!("cl-share-memory-words-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join(FILE);
        let m = ShareMemory::new(Some(f.clone()), "1.0.0", 19_044);
        m.native_failed(false, "encoder_error:C:\\Users\\someone \"quoted\" text", NOW);
        let s = std::fs::read_to_string(&f).unwrap();
        assert!(!s.contains('\\') && !s.contains(' '), "{s}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_hardware_share_is_judged_by_its_own_events() {
        let m = mem(19_044);
        let t = Instant::now();
        let ev = |v: &mut NativeVerdict, e: Value, at: u64| v.event(&e, t + Duration::from_secs(at), &m, NOW);
        // The report's case: an opening that never came back. Not offered by itself again.
        let mut v = NativeVerdict::new();
        ev(&mut v, json!({ "event": "fatal", "reason": "encoder_unavailable:encoder_open_timeout:nvenc_session" }), 10);
        assert!(m.native_avoided(NOW).is_some());
        // The person turns it on and it runs for half a minute: forgotten.
        let mut v = NativeVerdict::new();
        ev(&mut v, json!({ "event": "format" }), 0);
        ev(&mut v, json!({ "event": "stats" }), 29);
        assert!(m.native_avoided(NOW).is_some());
        ev(&mut v, json!({ "event": "stats" }), 30);
        assert_eq!(m.native_avoided(NOW), None);
        // An encoder that refuses at once is not a reason, however often.
        for _ in 0..3 {
            let mut v = NativeVerdict::new();
            ev(&mut v, json!({ "event": "fatal", "reason": "encoder_unavailable:no_hw_encoder: page:chromium_hw" }), 0);
        }
        assert_eq!(m.native_avoided(NOW), None);
        // One that dies while running is, the second time in a row.
        for n in 1..=2 {
            let mut v = NativeVerdict::new();
            ev(&mut v, json!({ "event": "format" }), 0);
            ev(&mut v, json!({ "event": "fatal", "reason": "encoder_error:stalled" }), 5);
            assert_eq!(m.native_avoided(NOW).is_some(), n == 2);
        }
        // The shared window being closed is no failure.
        let m2 = mem(19_044);
        NativeVerdict::new().event(&json!({ "event": "ended", "reason": "source_closed" }), t, &m2, NOW);
        assert_eq!(m2.native_avoided(NOW), None);
    }
}
