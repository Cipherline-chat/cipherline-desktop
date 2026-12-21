//! "Prioritize calls and screen share while gaming" (Settings): ports of Electron's
//! `CallPriorityBooster` (`electron/gaming-video-mode.ts`) and `ShareBoostController`
//! + `PowerThrottleOptOut` + `GpuSchedulingBoost` (`electron/share-boost.ts`).
//!
//! With the setting on, Windows' foreground boost would otherwise starve a call and
//! a share behind a game. So, while it applies:
//! - in a call: every Cipherline process at ABOVE_NORMAL (HIGH for the share path
//!   while sharing); only OUR change is ever undone;
//! - sharing (or just our camera live): those processes out of Windows power
//!   throttling (EcoQoS), a 1 ms timer for capture pacing, and the WDDM GPU
//!   scheduling class REALTIME (HIGH without the privilege); all handed back after.
//!
//! The OS is behind [`BoostOs`]; `tests/fixtures/boost.json` holds every OS call and
//! report Electron's own classes made over 6,000 scripted steps on a fake OS
//! (`tools/boost-fixture.mjs`), and the replay must make exactly the same calls.

use serde_json::{json, Value};

pub const PRIORITY_ABOVE_NORMAL: i32 = -7;
pub const PRIORITY_HIGH: i32 = -14;
pub const GPU_SCHED_NORMAL: i32 = 2;
pub const GPU_SCHED_HIGH: i32 = 4;
pub const GPU_SCHED_REALTIME: i32 = 5;
const GPU_SCHED_NAMES: [&str; 6] = ["idle", "below_normal", "normal", "above_normal", "high", "realtime"];
pub const POWER_ERR_NOT_PRESENT: i64 = -1;
pub const POWER_ERR_UNAVAILABLE: i64 = -2;
pub const GPU_SCHED_ERR_UNAVAILABLE: i64 = -2;
pub const SHARE_TIMER_RESOLUTION_MS: u32 = 1;
pub const PRIORITY_REAPPLY_MS: u64 = 15_000;
pub const SHARE_THROTTLE_REAPPLY_MS: u64 = 4_000;

#[derive(Debug, Clone, Default)]
pub struct Proc {
    pub pid: i64,
    /// Electron's process type: Browser, GPU, Tab, Utility, ...
    pub kind: String,
    pub name: String,
    pub service: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PowerResult {
    pub ok: bool,
    pub error: i64,
    pub mask: i64,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GpuResult {
    pub ok: bool,
    pub status: i64,
    pub error: i64,
    /// -1 when not read / not valid.
    pub level: i64,
}

pub trait BoostOs {
    fn list(&mut self) -> Vec<Proc>;
    /// None: the process has exited.
    fn get_priority(&mut self, pid: i64) -> Option<i32>;
    /// false: not permitted, or exited.
    fn set_priority(&mut self, pid: i64, v: i32) -> bool;
    /// `enabled = false` opts the process OUT of throttling; `true` hands it back.
    fn power(&mut self, pid: i64, enabled: bool) -> PowerResult;
    fn timer(&mut self, ms: u32, on: bool) -> bool;
    fn gpu_set(&mut self, pid: i64, level: i32) -> GpuResult;
    fn gpu_get(&mut self, pid: i64) -> GpuResult;
    fn report(&mut self, kind: &str, r: Value);
}

/// `isVideoCaptureProcess`: Chromium's video-capture utility (the webcam's process).
pub fn is_video_capture(p: &Proc) -> bool {
    if p.kind != "Utility" {
        return false;
    }
    let s = format!("{} {}", p.name, p.service).to_lowercase();
    let b = s.as_bytes();
    // /video[\s._-]*capture/i
    (0..b.len()).any(|i| {
        if !s[i..].starts_with("video") {
            return false;
        }
        let mut j = i + 5;
        while j < b.len() && matches!(b[j], b' ' | b'\t' | b'.' | b'_' | b'-') {
            j += 1;
        }
        s[j..].starts_with("capture")
    })
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    Off,
    Capture,
    Full,
}

// ── CallPriorityBooster ────────────────────────────────────────────────────

#[derive(Default)]
pub struct CallPriorityBooster {
    enabled: bool,
    in_call: bool,
    share_enabled: bool,
    sharing: bool,
    raised: Vec<(i64, i32, i32, String)>, // pid, before, set, type
    share_reported: bool,
}

impl CallPriorityBooster {
    pub fn active(&self) -> bool {
        (self.enabled && self.in_call) || self.share_active()
    }
    pub fn share_active(&self) -> bool {
        self.share_enabled && self.sharing
    }
    pub fn set_enabled(&mut self, os: &mut dyn BoostOs, on: bool) {
        self.enabled = on;
        self.sync(os);
    }
    pub fn set_in_call(&mut self, os: &mut dyn BoostOs, on: bool) {
        self.in_call = on;
        self.sync(os);
    }
    fn set_share_enabled(&mut self, os: &mut dyn BoostOs, on: bool) {
        self.share_enabled = on;
        self.sync(os);
    }
    fn set_sharing(&mut self, os: &mut dyn BoostOs, on: bool) {
        self.sharing = on;
        self.sync(os);
    }
    pub fn tick(&mut self, os: &mut dyn BoostOs) {
        if self.active() {
            self.apply(os);
        }
    }
    pub fn reset(&mut self, os: &mut dyn BoostOs) {
        for (pid, before, set, _) in std::mem::take(&mut self.raised) {
            if os.get_priority(pid) == Some(set) {
                os.set_priority(pid, before);
            }
        }
        self.report_share(os, false);
    }
    fn level_name(p: Option<i32>) -> String {
        match p {
            None => "none".into(),
            Some(PRIORITY_HIGH) => "high".into(),
            Some(PRIORITY_ABOVE_NORMAL) => "above_normal".into(),
            Some(v) => v.to_string(),
        }
    }
    fn report_share(&mut self, os: &mut dyn BoostOs, applied: bool) {
        if applied {
            if !self.share_active() {
                return self.report_share(os, false);
            }
            if self.share_reported || self.raised.is_empty() {
                return;
            }
            self.share_reported = true;
            let by = |t: &str| Self::level_name(self.raised.iter().find(|e| e.3 == t).map(|e| e.2));
            let other = Self::level_name(self.raised.iter().find(|e| !matches!(e.3.as_str(), "Tab" | "GPU" | "Browser")).map(|e| e.2));
            let line = format!("apply tab={} gpu={} browser={} other={other}", by("Tab"), by("GPU"), by("Browser"));
            os.report("priority", json!(line));
        } else if self.share_reported {
            self.share_reported = false;
            os.report("priority", json!("restore"));
        }
    }
    fn sync(&mut self, os: &mut dyn BoostOs) {
        if self.active() {
            self.apply(os);
        } else {
            self.reset(os);
        }
    }
    fn target_for(&self, kind: &str) -> i32 {
        if self.share_active() && matches!(kind, "GPU" | "Browser" | "Tab") {
            PRIORITY_HIGH
        } else {
            PRIORITY_ABOVE_NORMAL
        }
    }
    fn apply(&mut self, os: &mut dyn BoostOs) {
        let procs = os.list();
        self.raised.retain(|e| procs.iter().any(|p| p.pid == e.0));
        for p in &procs {
            if p.pid <= 0 {
                continue;
            }
            let Some(current) = os.get_priority(p.pid) else { continue };
            let target = self.target_for(&p.kind);
            match self.raised.iter().position(|e| e.0 == p.pid) {
                None => {
                    if current <= target {
                        continue;
                    }
                    if os.set_priority(p.pid, target) {
                        self.raised.push((p.pid, current, target, p.kind.clone()));
                    }
                }
                Some(i) => {
                    let (_, before, set, _) = self.raised[i].clone();
                    if current == set {
                        if set != target && os.set_priority(p.pid, target) {
                            self.raised[i].2 = target;
                        }
                    } else if current == before {
                        if os.set_priority(p.pid, target) {
                            self.raised[i].2 = target;
                        }
                    } else {
                        self.raised.remove(i);
                    }
                }
            }
        }
        self.report_share(os, true);
    }
}

// ── PowerThrottleOptOut ────────────────────────────────────────────────────

pub struct PowerThrottleOptOut {
    mode: Mode,
    opted_out: Vec<(i64, String)>,
    tried: Vec<i64>,
    timer_held: bool,
    self_pid: i64,
}

fn worse_error(cur: i64, next: i64) -> i64 {
    if cur == POWER_ERR_NOT_PRESENT {
        next
    } else if cur != 0 {
        cur
    } else {
        next
    }
}

impl PowerThrottleOptOut {
    pub fn new(self_pid: i64) -> Self {
        PowerThrottleOptOut { mode: Mode::Off, opted_out: Vec::new(), tried: Vec::new(), timer_held: false, self_pid }
    }
    pub fn active(&self) -> bool {
        self.mode != Mode::Off
    }
    pub fn set_mode(&mut self, os: &mut dyn BoostOs, mode: Mode) {
        if mode == self.mode {
            return;
        }
        let prev = self.mode;
        self.mode = mode;
        if mode == Mode::Off {
            self.restore(os);
        } else if prev == Mode::Off {
            self.apply(os, "apply");
        } else {
            self.rescope(os);
        }
    }
    pub fn tick(&mut self, os: &mut dyn BoostOs) {
        if self.mode != Mode::Off {
            self.apply(os, "reapply");
        }
    }
    fn wanted(&self, os: &mut dyn BoostOs) -> Vec<(i64, String)> {
        let full = self.mode == Mode::Full;
        let mut out: Vec<(i64, String)> = Vec::new();
        let put = |pid: i64, t: &str, out: &mut Vec<(i64, String)>| match out.iter_mut().find(|e| e.0 == pid) {
            Some(e) => e.1 = t.to_owned(),
            None => out.push((pid, t.to_owned())),
        };
        for p in os.list() {
            if p.pid <= 0 {
                continue;
            }
            if is_video_capture(&p) {
                put(p.pid, "VideoCapture", &mut out);
                continue;
            }
            if !full {
                continue;
            }
            if p.pid == self.self_pid {
                put(p.pid, "Browser", &mut out);
                continue;
            }
            if matches!(p.kind.as_str(), "Browser" | "GPU" | "Tab") {
                put(p.pid, &p.kind, &mut out);
            }
        }
        if full && !out.iter().any(|e| e.0 == self.self_pid) {
            out.push((self.self_pid, "Browser".into()));
        }
        out
    }
    fn apply(&mut self, os: &mut dyn BoostOs, phase: &str) {
        let wanted = self.wanted(os);
        self.opted_out.retain(|e| wanted.iter().any(|w| w.0 == e.0));
        self.tried.retain(|p| wanted.iter().any(|w| w.0 == *p));
        if self.mode == Mode::Full && !self.timer_held {
            self.timer_held = os.timer(SHARE_TIMER_RESOLUTION_MS, true);
        }
        let fresh: Vec<(i64, String)> = wanted.into_iter().filter(|w| !self.tried.contains(&w.0)).collect();
        let (mut ok, mut failed, mut mask) = (0, 0, 0);
        let (mut main_err, mut gpu_err, mut renderer_err) = (POWER_ERR_NOT_PRESENT, POWER_ERR_NOT_PRESENT, POWER_ERR_NOT_PRESENT);
        for (pid, t) in &fresh {
            self.tried.push(*pid);
            let r = os.power(*pid, false);
            if r.ok {
                ok += 1;
                self.opted_out.push((*pid, t.clone()));
                if mask == 0 {
                    mask = r.mask;
                }
            } else {
                failed += 1;
            }
            if *pid == self.self_pid {
                main_err = r.error;
            } else if t == "GPU" {
                gpu_err = r.error;
            } else if t == "Tab" {
                renderer_err = worse_error(renderer_err, r.error);
            }
        }
        if phase == "reapply" && fresh.is_empty() {
            return;
        }
        os.report("power", json!({ "phase": phase, "procs": fresh.len(), "ok": ok, "failed": failed, "mainErr": main_err, "gpuErr": gpu_err, "rendererErr": renderer_err, "mask": mask, "timer": self.timer_held }));
    }
    fn rescope(&mut self, os: &mut dyn BoostOs) {
        let keep: Vec<i64> = self.wanted(os).iter().map(|w| w.0).collect();
        for (pid, _) in self.opted_out.clone() {
            if keep.contains(&pid) {
                continue;
            }
            os.power(pid, true);
            self.opted_out.retain(|e| e.0 != pid);
            self.tried.retain(|p| *p != pid);
        }
        if self.mode != Mode::Full && self.timer_held {
            os.timer(SHARE_TIMER_RESOLUTION_MS, false);
            self.timer_held = false;
        }
        self.apply(os, "reapply");
    }
    fn restore(&mut self, os: &mut dyn BoostOs) {
        let (mut ok, mut failed) = (0, 0);
        let (mut main_err, mut gpu_err, mut renderer_err) = (POWER_ERR_NOT_PRESENT, POWER_ERR_NOT_PRESENT, POWER_ERR_NOT_PRESENT);
        let had = self.opted_out.len();
        for (pid, t) in std::mem::take(&mut self.opted_out) {
            let r = os.power(pid, true);
            if r.ok {
                ok += 1;
            } else {
                failed += 1;
            }
            if pid == self.self_pid {
                main_err = r.error;
            } else if t == "GPU" {
                gpu_err = r.error;
            } else if t == "Tab" {
                renderer_err = worse_error(renderer_err, r.error);
            }
        }
        let mut timer_ok = false;
        if self.timer_held {
            timer_ok = os.timer(SHARE_TIMER_RESOLUTION_MS, false);
            self.timer_held = false;
        }
        self.tried.clear();
        if had == 0 && !timer_ok {
            return;
        }
        os.report("power", json!({ "phase": "restore", "procs": had, "ok": ok, "failed": failed, "mainErr": main_err, "gpuErr": gpu_err, "rendererErr": renderer_err, "mask": 0, "timer": timer_ok }));
    }
}

// ── GpuSchedulingBoost ─────────────────────────────────────────────────────

fn fmt_gpu(r: Option<&GpuResult>) -> String {
    match r {
        None => "na".into(),
        Some(r) if r.error == GPU_SCHED_ERR_UNAVAILABLE => "na".into(),
        Some(r) if r.error != 0 => format!("err{}", r.error),
        Some(r) if r.status == 0 => "0".into(),
        Some(r) => format!("0x{:x}", r.status as i32 as u32),
    }
}
fn gpu_name(level: i64) -> String {
    usize::try_from(level).ok().and_then(|l| GPU_SCHED_NAMES.get(l)).map_or("unknown".into(), |s| (*s).to_owned())
}

pub struct GpuSchedulingBoost {
    mode: Mode,
    held: Vec<(i64, &'static str, i64)>, // pid, slot, level
    tried: Vec<(i64, &'static str)>,
    slots: Vec<(&'static str, Value)>,
    self_pid: i64,
}

impl GpuSchedulingBoost {
    pub fn new(self_pid: i64) -> Self {
        GpuSchedulingBoost { mode: Mode::Off, held: Vec::new(), tried: Vec::new(), slots: Vec::new(), self_pid }
    }
    pub fn active(&self) -> bool {
        self.mode != Mode::Off
    }
    pub fn set_mode(&mut self, os: &mut dyn BoostOs, mode: Mode) {
        if mode == self.mode {
            return;
        }
        let prev = self.mode;
        self.mode = mode;
        if mode == Mode::Off {
            self.restore(os);
        } else if prev == Mode::Off {
            self.apply(os, "apply");
        } else {
            self.rescope(os);
        }
    }
    pub fn tick(&mut self, os: &mut dyn BoostOs) {
        if self.mode != Mode::Off {
            self.apply(os, "reapply");
        }
    }
    fn slot_del(&mut self, s: &str) {
        self.slots.retain(|x| x.0 != s);
    }
    fn slot_set(&mut self, s: &'static str, v: Value) {
        match self.slots.iter_mut().find(|x| x.0 == s) {
            Some(x) => x.1 = v,
            None => self.slots.push((s, v)),
        }
    }
    fn slot(&self, s: &str) -> Value {
        self.slots.iter().find(|x| x.0 == s).map_or_else(|| json!({ "level": "absent", "rt": "na", "status": "na" }), |x| x.1.clone())
    }
    fn wanted(&self, os: &mut dyn BoostOs) -> Vec<(i64, &'static str)> {
        let full = self.mode == Mode::Full;
        let mut out: Vec<(i64, &'static str)> = Vec::new();
        if full {
            out.push((self.self_pid, "main"));
        }
        let (mut have_gpu, mut have_cap) = (false, false);
        for p in os.list() {
            if p.pid <= 0 || p.pid == self.self_pid {
                continue;
            }
            if full && p.kind == "GPU" && !have_gpu {
                out.push((p.pid, "gpu"));
                have_gpu = true;
            } else if !have_cap && is_video_capture(&p) {
                out.push((p.pid, "capture"));
                have_cap = true;
            }
        }
        out
    }
    fn apply(&mut self, os: &mut dyn BoostOs, phase: &str) {
        let wanted = self.wanted(os);
        for (pid, slot, _) in self.held.clone() {
            if !wanted.iter().any(|w| w.0 == pid) {
                self.held.retain(|h| h.0 != pid);
                self.slot_del(slot);
            }
        }
        for (pid, slot) in self.tried.clone() {
            if !wanted.iter().any(|w| w.0 == pid) {
                self.tried.retain(|t| t.0 != pid);
                self.slot_del(slot);
            }
        }
        let fresh: Vec<(i64, &'static str)> = wanted.into_iter().filter(|w| !self.tried.iter().any(|t| t.0 == w.0)).collect();
        for &(pid, slot) in &fresh {
            self.tried.push((pid, slot));
            let rt = os.gpu_set(pid, GPU_SCHED_REALTIME);
            let last = if rt.ok { rt } else { os.gpu_set(pid, GPU_SCHED_HIGH) };
            if !last.ok {
                self.slot_set(slot, json!({ "level": "none", "rt": fmt_gpu(Some(&rt)), "status": fmt_gpu(Some(&last)) }));
                continue;
            }
            let rb = os.gpu_get(pid);
            let level = if rb.ok { rb.level } else if rt.ok { GPU_SCHED_REALTIME as i64 } else { GPU_SCHED_HIGH as i64 };
            match self.held.iter_mut().find(|h| h.0 == pid) {
                Some(h) => *h = (pid, slot, level),
                None => self.held.push((pid, slot, level)),
            }
            self.slot_set(slot, json!({ "level": if rb.ok { gpu_name(rb.level) } else { "unread".into() }, "rt": fmt_gpu(Some(&rt)), "status": fmt_gpu(Some(&last)) }));
        }
        if phase == "reapply" && fresh.is_empty() {
            return;
        }
        os.report("gpu", json!({ "phase": phase, "procs": fresh.len(), "main": self.slot("main"), "gpu": self.slot("gpu") }));
    }
    fn rescope(&mut self, os: &mut dyn BoostOs) {
        let keep: Vec<i64> = self.wanted(os).iter().map(|w| w.0).collect();
        for (pid, slot, _) in self.held.clone() {
            if keep.contains(&pid) {
                continue;
            }
            os.gpu_set(pid, GPU_SCHED_NORMAL);
            self.held.retain(|h| h.0 != pid);
            self.slot_del(slot);
        }
        for (pid, slot) in self.tried.clone() {
            if keep.contains(&pid) {
                continue;
            }
            self.tried.retain(|t| t.0 != pid);
            self.slot_del(slot);
        }
        self.apply(os, "reapply");
    }
    fn restore(&mut self, os: &mut dyn BoostOs) {
        let had = self.held.len();
        let mut slots: Vec<(&str, Value)> = Vec::new();
        for (pid, slot, _) in std::mem::take(&mut self.held) {
            let r = os.gpu_set(pid, GPU_SCHED_NORMAL);
            let rb = r.ok.then(|| os.gpu_get(pid));
            let level = match rb {
                Some(rb) if rb.ok => gpu_name(rb.level),
                Some(_) => "unread".into(),
                None => "none".into(),
            };
            let v = json!({ "level": level, "rt": "na", "status": fmt_gpu(Some(&r)) });
            match slots.iter_mut().find(|s| s.0 == slot) {
                Some(s) => s.1 = v,
                None => slots.push((slot, v)),
            }
        }
        self.tried.clear();
        self.slots.clear();
        if had == 0 {
            return;
        }
        let get = |s: &str| slots.iter().find(|x| x.0 == s).map_or_else(|| json!({ "level": "absent", "rt": "na", "status": "na" }), |x| x.1.clone());
        os.report("gpu", json!({ "phase": "restore", "procs": had, "main": get("main"), "gpu": get("gpu") }));
    }
}

// ── ShareBoostController (+ applyGamingSetting) ───────────────────────────

pub struct Boosts {
    pub call: CallPriorityBooster,
    pub throttle: PowerThrottleOptOut,
    pub gpu: GpuSchedulingBoost,
    enabled: bool,
    sharing: bool,
    camera_live: bool,
}

impl Boosts {
    pub fn new(self_pid: i64) -> Self {
        Boosts { call: CallPriorityBooster::default(), throttle: PowerThrottleOptOut::new(self_pid), gpu: GpuSchedulingBoost::new(self_pid), enabled: false, sharing: false, camera_live: false }
    }
    pub fn mode(&self) -> Mode {
        if !self.enabled {
            Mode::Off
        } else if self.sharing {
            Mode::Full
        } else if self.camera_live {
            Mode::Capture
        } else {
            Mode::Off
        }
    }
    /// The setting (`applyGamingSetting`): drives the call boost AND the share boost.
    pub fn set_enabled(&mut self, os: &mut dyn BoostOs, on: bool) {
        self.call.set_enabled(os, on);
        self.enabled = on;
        self.sync(os);
    }
    pub fn set_in_call(&mut self, os: &mut dyn BoostOs, on: bool) {
        self.call.set_in_call(os, on);
    }
    pub fn set_sharing(&mut self, os: &mut dyn BoostOs, on: bool) {
        self.sharing = on;
        self.sync(os);
    }
    pub fn set_camera_live(&mut self, os: &mut dyn BoostOs, on: bool) {
        self.camera_live = on;
        self.sync(os);
    }
    pub fn throttle_active(&self) -> bool {
        self.throttle.active() || self.gpu.active()
    }
    pub fn tick_throttle(&mut self, os: &mut dyn BoostOs) {
        self.throttle.tick(os);
        self.gpu.tick(os);
    }
    fn sync(&mut self, os: &mut dyn BoostOs) {
        let (en, sh, mode) = (self.enabled, self.sharing, self.mode());
        self.call.set_share_enabled(os, en);
        self.call.set_sharing(os, sh);
        self.throttle.set_mode(os, mode);
        self.gpu.set_mode(os, mode);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{HashMap, HashSet};

    struct Fake {
        pool: Vec<Proc>,
        procs: Vec<i64>,
        prio: HashMap<String, i64>,
        denied: HashSet<i64>,
        power_fail: HashSet<i64>,
        rt_ok: bool,
        gpu_get_broken: bool,
        log: Vec<Value>,
        reports: Vec<Value>,
    }
    impl Fake {
        fn alive(&self, pid: i64) -> bool {
            self.procs.contains(&pid)
        }
    }
    impl BoostOs for Fake {
        fn list(&mut self) -> Vec<Proc> {
            self.procs.iter().map(|p| self.pool.iter().find(|x| x.pid == *p).unwrap().clone()).collect()
        }
        fn get_priority(&mut self, pid: i64) -> Option<i32> {
            self.alive(pid).then(|| *self.prio.get(&pid.to_string()).unwrap_or(&0) as i32)
        }
        fn set_priority(&mut self, pid: i64, v: i32) -> bool {
            self.log.push(json!(["prio", pid, v]));
            if !self.alive(pid) || self.denied.contains(&pid) {
                return false;
            }
            self.prio.insert(pid.to_string(), v as i64);
            true
        }
        fn power(&mut self, pid: i64, enabled: bool) -> PowerResult {
            self.log.push(json!(["power", pid, enabled]));
            if self.alive(pid) && !self.power_fail.contains(&pid) {
                PowerResult { ok: true, error: 0, mask: 5 }
            } else {
                PowerResult { ok: false, error: if self.alive(pid) { 5 } else { 87 }, mask: 0 }
            }
        }
        fn timer(&mut self, ms: u32, on: bool) -> bool {
            self.log.push(json!(["timer", ms, on]));
            true
        }
        fn gpu_set(&mut self, pid: i64, level: i32) -> GpuResult {
            self.log.push(json!(["gpuset", pid, level]));
            if !self.alive(pid) {
                return GpuResult { ok: false, status: -1073741811, error: 0, level: -1 };
            }
            if level == 5 && !self.rt_ok {
                return GpuResult { ok: false, status: -1073741790, error: 0, level: -1 };
            }
            self.prio.insert(format!("g{pid}"), level as i64);
            GpuResult { ok: true, status: 0, error: 0, level: -1 }
        }
        fn gpu_get(&mut self, pid: i64) -> GpuResult {
            self.log.push(json!(["gpuget", pid]));
            let level = if self.gpu_get_broken { 9 } else { *self.prio.get(&format!("g{pid}")).unwrap_or(&2) };
            // cleanGpuSchedRead: an out-of-range level is "not read".
            if (0..=5).contains(&level) { GpuResult { ok: true, status: 0, error: 0, level } } else { GpuResult { ok: false, status: 0, error: 0, level: -1 } }
        }
        fn report(&mut self, kind: &str, r: Value) {
            self.reports.push(json!([kind, r]));
        }
    }

    #[test]
    fn replays_electron_boost_os_calls() {
        let scripts: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/boost.json")).unwrap()).unwrap();
        let mut calls = 0;
        for (si, sc) in scripts.iter().enumerate() {
            let set = &sc["setup"];
            let s = |v: &Value| v.as_str().unwrap_or("").to_owned();
            let pool: Vec<Proc> = set["pool"].as_array().unwrap().iter().map(|p| Proc { pid: p["pid"].as_i64().unwrap(), kind: s(&p["type"]), name: s(&p["name"]), service: s(&p["serviceName"]) }).collect();
            let ids = |v: &Value| v.as_array().unwrap().iter().map(|x| x.as_i64().unwrap()).collect::<Vec<_>>();
            let mut os = Fake {
                prio: pool.iter().map(|p| (p.pid.to_string(), 0)).collect(),
                pool,
                procs: ids(&set["initialProcs"]),
                denied: ids(&set["denied"]).into_iter().collect(),
                power_fail: ids(&set["powerFail"]).into_iter().collect(),
                rt_ok: set["rtOk"].as_bool().unwrap(),
                gpu_get_broken: set["gpuGetBroken"].as_bool().unwrap(),
                log: Vec::new(),
                reports: Vec::new(),
            };
            let mut b = Boosts::new(100);
            for (i, st) in sc["steps"].as_array().unwrap().iter().enumerate() {
                let op = st["op"].as_array().unwrap();
                let on = || op[1].as_bool().unwrap();
                match op[0].as_str().unwrap() {
                    "enabled" => b.set_enabled(&mut os, on()),
                    "inCall" => b.set_in_call(&mut os, on()),
                    "sharing" => b.set_sharing(&mut os, on()),
                    "camera" => b.set_camera_live(&mut os, on()),
                    "tickPriority" => b.call.tick(&mut os),
                    "tickThrottle" => b.tick_throttle(&mut os),
                    "procs" => os.procs = ids(&op[1]),
                    o => panic!("{o}"),
                }
                let w = format!("script {si} step {i} {op:?}");
                assert_eq!(Value::Array(std::mem::take(&mut os.log)), st["log"], "{w}: OS calls");
                assert_eq!(Value::Array(std::mem::take(&mut os.reports)), st["reports"], "{w}: reports");
                assert_eq!(b.throttle_active(), st["throttleActive"].as_bool().unwrap(), "{w}");
                assert_eq!(b.call.active(), st["boosterActive"].as_bool().unwrap(), "{w}");
                calls += st["log"].as_array().unwrap().len();
            }
        }
        assert!(calls > 5000, "{calls}");
        assert!(is_video_capture(&Proc { pid: 1, kind: "Utility".into(), name: "Video Capture".into(), service: String::new() }));
        assert!(!is_video_capture(&Proc { pid: 1, kind: "Utility".into(), name: "Network Service".into(), service: String::new() }));
    }
}
