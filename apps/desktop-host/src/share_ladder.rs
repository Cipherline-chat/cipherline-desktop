//! The screen-share encoder fallback ladder (platform neutral, unit tested on any host).
//!
//! One place decides WHICH encoder a share uses, WHEN to give one up, and WHAT to tell the sender, so that a share is never
//! silently dead (owner 2026-12-15: a hardware share that never started, no message, the viewer saw nothing).
//!
//! The rungs, best first, per GPU vendor (the host walks the first four, the page walks the last two when the host ends the session):
//!   NVIDIA : Nvenc  -> MfHw   -> ChromiumHw -> Software
//!   AMD    : Amf    -> MfHw   -> ChromiumHw -> Software      (Amf = the Media Foundation MFT on the AMD adapter, AMD's AMF behind it)
//!   Intel  : Qsv    -> MfHw   -> ChromiumHw -> Software      (Qsv = the Media Foundation MFT on the Intel adapter, Quick Sync behind it)
//!   other  : MfHw   -> ChromiumHw -> Software
//!   none / Microsoft Basic Render / WARP / remote desktop / VM : Software only, at a CPU-sized tier.
//! `MfHw` is "any hardware MFT on any adapter": on a hybrid laptop it finds the other GPU's encoder when the captured display's own adapter has
//! none. A rung is dropped for the rest of the app run once it has failed twice (stall-skip), and a runtime stall / device loss is first
//! restarted IN PLACE (same rung) up to `MAX_IN_PLACE` times a minute before the ladder moves down.
//!
//! Failures are injected for tests by `CL_SHARE_FAULT` (see [`FaultPlan::parse`]), so every rung's failure path can be driven on a real PC.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Duration;

/// A share whose encoder has produced no access unit this long after it opened is "never started": move down (owner target ~4 s).
pub const START_DEADLINE: Duration = Duration::from_secs(4);
/// In-place restarts of one rung per minute before the ladder moves down.
pub const MAX_IN_PLACE: usize = 2;
/// A rung that failed this many times in one app run is skipped for the rest of it.
pub const SKIP_AFTER_FAILS: u32 = 2;
/// How long a failed rung stays skipped (a driver update or a reboot-less fix is rare inside a session; ten minutes is plenty).
pub const SKIP_TTL_MS: u64 = 10 * 60 * 1000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Rung {
    Nvenc,
    Amf,
    Qsv,
    MfHw,
    ChromiumHw,
    Software,
}

impl Rung {
    pub fn as_str(self) -> &'static str {
        match self {
            Rung::Nvenc => "nvenc",
            Rung::Amf => "amf",
            Rung::Qsv => "qsv",
            Rung::MfHw => "mf",
            Rung::ChromiumHw => "chromium_hw",
            Rung::Software => "software",
        }
    }
    pub fn parse(s: &str) -> Option<Rung> {
        Some(match s {
            "nvenc" => Rung::Nvenc,
            "amf" => Rung::Amf,
            "qsv" => Rung::Qsv,
            "mf" | "mft" => Rung::MfHw,
            "chromium" | "chromium_hw" => Rung::ChromiumHw,
            "software" | "sw" => Rung::Software,
            _ => return None,
        })
    }
    /// True for the rungs the Rust host itself runs (the page runs the last two).
    pub fn is_host(self) -> bool {
        matches!(self, Rung::Nvenc | Rung::Amf | Rung::Qsv | Rung::MfHw)
    }
    /// True for any hardware rung.
    pub fn is_hardware(self) -> bool {
        !matches!(self, Rung::Software)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Vendor {
    Nvidia,
    Amd,
    Intel,
    /// Microsoft Basic Render Driver / WARP: no GPU at all (RDP, VM without GPU, broken driver).
    Software,
    Other,
}

pub fn vendor_of(vendor_id: u32) -> Vendor {
    match vendor_id {
        0x10de => Vendor::Nvidia,
        0x1002 | 0x1022 => Vendor::Amd,
        0x8086 => Vendor::Intel,
        0x1414 => Vendor::Software,
        _ => Vendor::Other,
    }
}

/// One DXGI adapter as the planner sees it.
#[derive(Clone, Debug)]
pub struct Adapter {
    pub vendor_id: u32,
    pub name: String,
    /// DXGI_ADAPTER_FLAG_SOFTWARE, or a description that is a software renderer.
    pub software: bool,
}

impl Adapter {
    pub fn vendor(&self) -> Vendor {
        if self.software || is_software_name(&self.name) {
            Vendor::Software
        } else {
            vendor_of(self.vendor_id)
        }
    }
    pub fn key(&self) -> String {
        format!("{:04x}:{}", self.vendor_id, self.name)
    }
}

/// Descriptions that mean "no real GPU" even when the flag is unset (RDP's mirror driver, Hyper-V video, VMware SVGA, QEMU, WARP).
pub fn is_software_name(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    ["basic render", "warp", "microsoft basic", "remote display", "hyper-v video", "vmware svga", "qxl", "llvmpipe", "swiftshader", "virtualbox"]
        .iter()
        .any(|k| n.contains(k))
}

/// What the page / host learned about this PC's encoders before the share starts (each is cheap and cached).
#[derive(Clone, Copy, Debug, Default)]
pub struct Facts {
    /// A direct NVENC session opens on the captured adapter.
    pub nvenc_opens: bool,
    /// Media Foundation lists a hardware H.264 encoder on the captured adapter.
    pub mft_on_adapter: bool,
    /// Media Foundation lists a hardware H.264 encoder on ANY adapter.
    pub mft_any: bool,
}

/// The rungs to try for `adapter`, best first. Pure: the order is the contract the tests pin.
/// `skipped` = rungs the failure memory says to leave out; `sim_hw_off` = tests forcing "no hardware encoder at all".
pub fn plan(adapter: Option<&Adapter>, facts: Facts, skipped: &[Rung]) -> Vec<Rung> {
    let vendor = adapter.map(|a| a.vendor()).unwrap_or(Vendor::Software);
    let mut v: Vec<Rung> = Vec::new();
    match vendor {
        Vendor::Software => {}
        Vendor::Nvidia => {
            if facts.nvenc_opens {
                v.push(Rung::Nvenc);
            }
            if facts.mft_on_adapter || facts.mft_any {
                v.push(Rung::MfHw);
            }
            v.push(Rung::ChromiumHw);
        }
        Vendor::Amd | Vendor::Intel => {
            if facts.mft_on_adapter {
                v.push(if vendor == Vendor::Amd { Rung::Amf } else { Rung::Qsv });
            }
            if facts.mft_any {
                v.push(Rung::MfHw);
            }
            v.push(Rung::ChromiumHw);
        }
        Vendor::Other => {
            if facts.mft_on_adapter || facts.mft_any {
                v.push(Rung::MfHw);
            }
            v.push(Rung::ChromiumHw);
        }
    }
    v.retain(|r| !skipped.contains(r));
    // The last rung always exists: a share is never left with nothing to try.
    v.push(Rung::Software);
    v
}

// ── Fault injection ─────────────────────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    /// The encoder refuses to open.
    OpenFail,
    /// The encoder takes input and never answers (the 3 s stall watchdog's case).
    Stall,
    /// The encoder opens and runs but produces nothing (the silent never-started share).
    ZeroFrames,
    /// The D3D device is removed / reset (a driver TDR).
    DeviceLost,
    /// The capture source goes away (window closed, display unplugged).
    CaptureLost,
    /// The display's size or adapter changes mid-share.
    DisplayChange,
    /// The encoder process-level crash (Chromium GPU process dies).
    Crash,
}

impl Fault {
    pub fn as_str(self) -> &'static str {
        match self {
            Fault::OpenFail => "open_fail",
            Fault::Stall => "stall",
            Fault::ZeroFrames => "zero_frames",
            Fault::DeviceLost => "device_lost",
            Fault::CaptureLost => "capture_lost",
            Fault::DisplayChange => "display_change",
            Fault::Crash => "crash",
        }
    }
    fn parse(s: &str) -> Option<Fault> {
        Some(match s {
            "open_fail" => Fault::OpenFail,
            "stall" => Fault::Stall,
            "zero_frames" => Fault::ZeroFrames,
            "device_lost" | "tdr" => Fault::DeviceLost,
            "capture_lost" => Fault::CaptureLost,
            "display_change" => Fault::DisplayChange,
            "crash" => Fault::Crash,
            _ => return None,
        })
    }
    /// Faults that hit when the encoder opens (everything else is applied while it runs).
    pub fn at_open(self) -> bool {
        matches!(self, Fault::OpenFail)
    }
}

#[derive(Clone, Debug)]
struct FaultRule {
    rung: Option<Rung>, // None = every rung
    fault: Fault,
    after_ms: u64,
    /// One-shot rules fire once; `!once` rules fire every time the rung runs (a rung that is broken on this machine).
    once: bool,
    fired: bool,
}

/// What a test run does to the ladder. `CL_SHARE_FAULT="nvenc:stall@3,mf:open_fail,adapter:amd"`:
///   `<rung>:<fault>[@<seconds>]`  rung = nvenc|amf|qsv|mf|chromium|software|*   fault = open_fail|stall|zero_frames|device_lost|capture_lost|display_change|crash
///   `<rung>:<fault>@<seconds>!`   a trailing `!` means "every time", otherwise the fault fires once (so in-place recovery can be seen working)
///   `adapter:amd|intel|nvidia|other|software|none`   plan as if the captured adapter were that vendor (the real device still runs the encoder)
///   `hw:off`   plan as if no hardware encoder exists (Media Foundation lists none)
#[derive(Clone, Debug, Default)]
pub struct FaultPlan {
    rules: Vec<FaultRule>,
    pub sim_adapter: Option<Vendor>,
    pub hw_off: bool,
}

impl FaultPlan {
    pub fn parse(spec: &str) -> FaultPlan {
        let mut p = FaultPlan::default();
        for item in spec.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            let Some((a, b)) = item.split_once(':') else { continue };
            match a {
                "adapter" => {
                    p.sim_adapter = match b {
                        "amd" => Some(Vendor::Amd),
                        "intel" => Some(Vendor::Intel),
                        "nvidia" => Some(Vendor::Nvidia),
                        "other" => Some(Vendor::Other),
                        "software" | "none" | "warp" => Some(Vendor::Software),
                        _ => None,
                    }
                }
                "hw" => p.hw_off = b == "off",
                _ => {
                    let rung = if a == "*" { None } else { match Rung::parse(a) { Some(r) => Some(r), None => continue } };
                    let once = !b.ends_with('!');
                    let b = b.trim_end_matches('!');
                    let (f, after) = match b.split_once('@') {
                        Some((f, s)) => (f, s.parse::<f64>().ok().map(|s| (s * 1000.0) as u64)),
                        None => (b, None),
                    };
                    let Some(fault) = Fault::parse(f) else { continue };
                    p.rules.push(FaultRule { rung, fault, after_ms: after.unwrap_or(if fault.at_open() { 0 } else { 3000 }), once, fired: false });
                }
            }
        }
        p
    }

    pub fn from_env() -> FaultPlan {
        FaultPlan::parse(&std::env::var("CL_SHARE_FAULT").unwrap_or_default())
    }

    pub fn is_empty(&self) -> bool {
        self.rules.is_empty() && self.sim_adapter.is_none() && !self.hw_off
    }

    /// An open-time fault for `rung` (OpenFail). One-shot rules are consumed.
    pub fn open_fault(&mut self, rung: Rung) -> Option<Fault> {
        self.take(rung, 0, true)
    }

    /// A runtime fault due for `rung` after it has run `ran_ms`. One-shot rules are consumed.
    pub fn runtime_fault(&mut self, rung: Rung, ran_ms: u64) -> Option<Fault> {
        self.take(rung, ran_ms, false)
    }

    fn take(&mut self, rung: Rung, ran_ms: u64, open: bool) -> Option<Fault> {
        for r in self.rules.iter_mut() {
            if r.fault.at_open() != open || r.fired && r.once {
                continue;
            }
            if r.rung.is_some_and(|x| x != rung) || ran_ms < r.after_ms {
                continue;
            }
            r.fired = true;
            return Some(r.fault);
        }
        None
    }

    /// The rules as text, for the report.
    pub fn describe(&self) -> Vec<String> {
        let mut v: Vec<String> = self
            .rules
            .iter()
            .map(|r| format!("{}:{}@{}ms{}", r.rung.map(Rung::as_str).unwrap_or("*"), r.fault.as_str(), r.after_ms, if r.once { "" } else { "!" }))
            .collect();
        if let Some(a) = self.sim_adapter {
            v.push(format!("adapter:{a:?}"));
        }
        if self.hw_off {
            v.push("hw:off".into());
        }
        v
    }
}

// ── Failure memory ───────────────────────────────────────────────────────────────────────────────────────────────

/// Per GPU, per rung: how often it failed this app run. A rung that failed twice is skipped for `SKIP_TTL_MS`.
#[derive(Default)]
pub struct Memory {
    fails: HashMap<(String, Rung), (u32, u64)>,
}

impl Memory {
    pub fn record_fail(&mut self, gpu: &str, rung: Rung, now_ms: u64) {
        let e = self.fails.entry((gpu.to_string(), rung)).or_insert((0, now_ms));
        e.0 += 1;
        e.1 = now_ms;
    }
    pub fn record_ok(&mut self, gpu: &str, rung: Rung) {
        self.fails.remove(&(gpu.to_string(), rung));
    }
    pub fn skipped(&self, gpu: &str, now_ms: u64) -> Vec<Rung> {
        self.fails
            .iter()
            .filter(|((g, r), (n, at))| g == gpu && *r != Rung::Software && *n >= SKIP_AFTER_FAILS && now_ms.saturating_sub(*at) < SKIP_TTL_MS)
            .map(|((_, r), _)| *r)
            .collect()
    }
}

// ── The ladder for one share ─────────────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// Encoder would not open / is not there.
    OpenFailed,
    /// Opened, but no access unit within `START_DEADLINE` (the silent never-started share).
    NeverStarted,
    /// Took input, stopped answering.
    Stalled,
    /// The GPU device was removed or reset.
    DeviceLost,
    /// The encoder (or the Chromium GPU process) crashed.
    Crashed,
    /// The capture source ended; no encoder is at fault.
    CaptureLost,
    /// The display changed size or adapter; the encoder is rebuilt at the new size.
    DisplayChange,
}

impl Why {
    pub fn as_str(self) -> &'static str {
        match self {
            Why::OpenFailed => "open_failed",
            Why::NeverStarted => "never_started",
            Why::Stalled => "stalled",
            Why::DeviceLost => "device_lost",
            Why::Crashed => "crashed",
            Why::CaptureLost => "capture_lost",
            Why::DisplayChange => "display_change",
        }
    }
    pub fn from_fault(f: Fault) -> Why {
        match f {
            Fault::OpenFail => Why::OpenFailed,
            Fault::Stall => Why::Stalled,
            Fault::ZeroFrames => Why::NeverStarted,
            Fault::DeviceLost => Why::DeviceLost,
            Fault::CaptureLost => Why::CaptureLost,
            Fault::DisplayChange => Why::DisplayChange,
            Fault::Crash => Why::Crashed,
        }
    }
    /// Worth one in-place restart of the SAME rung before moving down.
    fn restartable(self) -> bool {
        matches!(self, Why::Stalled | Why::DeviceLost | Why::DisplayChange)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Decision {
    /// Rebuild the encoder on the same rung (a new D3D device when `new_device`).
    Restart { rung: Rung, new_device: bool },
    /// Move down to `to`; `notice` is what the sender is told (None = nothing worth telling, e.g. a first-rung probe miss).
    Fall { from: Rung, to: Rung, notice: Option<Notice> },
    /// Nothing left that could work (software also failed) or the source is gone.
    End { reason: &'static str },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Notice {
    /// "Hardware screen share isn't available on this PC, so Cipherline is using standard screen share."
    HardwareUnavailable,
    /// "Your graphics card's encoder stopped responding, so Cipherline switched to a safer screen share mode."
    EncoderStopped,
    /// "Screen share is running without a graphics encoder, so the picture is limited to {w}x{h} at {fps} fps to keep your PC responsive."
    SoftwareTier,
}

impl Notice {
    pub fn code(self) -> &'static str {
        match self {
            Notice::HardwareUnavailable => "hardware_unavailable",
            Notice::EncoderStopped => "encoder_stopped",
            Notice::SoftwareTier => "software_tier",
        }
    }
    /// The English text; the page translates by code.
    pub fn text(self) -> &'static str {
        match self {
            Notice::HardwareUnavailable => "Hardware screen share isn't available on this PC, so Cipherline is using standard screen share.",
            Notice::EncoderStopped => "Your graphics card's video encoder stopped responding, so Cipherline switched to a safer screen share mode.",
            Notice::SoftwareTier => "Screen share is running without a graphics encoder, so the picture is limited to keep your PC responsive.",
        }
    }
}

#[derive(Clone, Debug)]
pub struct Attempt {
    pub rung: Rung,
    pub ok: bool,
    pub why: Option<Why>,
    pub detail: String,
    pub at_ms: u64,
}

pub struct Ladder {
    pub gpu: String,
    pub vendor: Vendor,
    pub order: Vec<Rung>,
    idx: usize,
    in_place: Vec<u64>,
    pub attempts: Vec<Attempt>,
    pub restarts_total: u32,
}

impl Ladder {
    pub fn new(adapter: Option<&Adapter>, order: Vec<Rung>) -> Ladder {
        Ladder {
            gpu: adapter.map(Adapter::key).unwrap_or_else(|| "none".into()),
            vendor: adapter.map(Adapter::vendor).unwrap_or(Vendor::Software),
            order,
            idx: 0,
            in_place: Vec::new(),
            attempts: Vec::new(),
            restarts_total: 0,
        }
    }

    pub fn current(&self) -> Rung {
        self.order[self.idx.min(self.order.len() - 1)]
    }

    /// The current rung is up and delivering (first access unit seen).
    pub fn mark_ok(&mut self, mem: &mut Memory, now_ms: u64) {
        let r = self.current();
        mem.record_ok(&self.gpu, r);
        self.attempts.push(Attempt { rung: r, ok: true, why: None, detail: String::new(), at_ms: now_ms });
    }

    /// The current rung failed. Decides restart-in-place, move-down or end, and updates the failure memory.
    pub fn fail(&mut self, why: Why, detail: &str, mem: &mut Memory, now_ms: u64) -> Decision {
        let from = self.current();
        self.attempts.push(Attempt { rung: from, ok: false, why: Some(why), detail: detail.chars().take(160).collect(), at_ms: now_ms });
        if why == Why::CaptureLost {
            return Decision::End { reason: "capture_lost" };
        }
        // A display change is not the encoder's fault: rebuild, never count it against the rung.
        if why == Why::DisplayChange {
            self.restarts_total += 1;
            return Decision::Restart { rung: from, new_device: true };
        }
        self.in_place.retain(|t| now_ms.saturating_sub(*t) < 60_000);
        if why.restartable() && self.in_place.len() < MAX_IN_PLACE {
            self.in_place.push(now_ms);
            self.restarts_total += 1;
            return Decision::Restart { rung: from, new_device: why == Why::DeviceLost };
        }
        mem.record_fail(&self.gpu, from, now_ms);
        self.in_place.clear();
        if self.idx + 1 >= self.order.len() {
            return Decision::End { reason: "no_encoder_left" };
        }
        self.idx += 1;
        let to = self.current();
        let notice = match (from.is_hardware(), to) {
            (_, Rung::Software) => Some(Notice::SoftwareTier),
            (true, _) if why == Why::OpenFailed => None, // a rung that simply is not here: the next one starts quietly
            (true, _) => Some(Notice::EncoderStopped),
            _ => None,
        };
        // Every move to the page's standard path is told, even when the hardware rung never opened: that path looks different.
        let notice = if !to.is_host() && notice.is_none() { Some(Notice::HardwareUnavailable) } else { notice };
        Decision::Fall { from, to, notice }
    }

    pub fn report(&self, faults: &FaultPlan, tier: Option<Tier>) -> Value {
        json!({
            "gpu": self.gpu,
            "vendor": format!("{:?}", self.vendor).to_lowercase(),
            "order": self.order.iter().map(|r| r.as_str()).collect::<Vec<_>>(),
            "rung": self.current().as_str(),
            "restarts": self.restarts_total,
            "attempts": self.attempts.iter().map(|a| json!({
                "rung": a.rung.as_str(), "ok": a.ok, "why": a.why.map(Why::as_str), "detail": a.detail, "atMs": a.at_ms,
            })).collect::<Vec<_>>(),
            "tier": tier.map(|t| json!({ "w": t.w, "h": t.h, "fps": t.fps })),
            "faults": faults.describe(),
        })
    }
}

// ── The start watchdog ──────────────────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StartState {
    Waiting,
    Started,
    /// No access unit inside `START_DEADLINE`: the rung is dead, move down.
    NeverStarted,
}

/// Pure check, driven by the encoder thread's clock: `opened_ms` when the encoder opened, `first_au_ms` when the first AU left it.
pub fn start_state(opened_ms: u64, first_au_ms: Option<u64>, now_ms: u64) -> StartState {
    if first_au_ms.is_some() {
        StartState::Started
    } else if now_ms.saturating_sub(opened_ms) >= START_DEADLINE.as_millis() as u64 {
        StartState::NeverStarted
    } else {
        StartState::Waiting
    }
}

// ── The software tier ───────────────────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tier {
    pub w: u32,
    pub h: u32,
    pub fps: u32,
}

/// Pixels per second a software H.264 / VP8 encode may cost for `cores` logical CPUs, so the PC stays usable (measured on the dev box:
/// OpenH264 ~1080p30 on 4 cores uses ~2 cores). Clamped to what was asked for; never upscaled; width and height stay even.
pub fn software_tier(cores: u32, want_w: u32, want_h: u32, want_fps: u32) -> Tier {
    let (px, max_fps): (u64, u32) = match cores {
        0..=2 => (1280 * 720, 24),
        3..=4 => (1280 * 720, 30),
        5..=8 => (1920 * 1080, 30),
        _ => (1920 * 1080, 60),
    };
    let fps = want_fps.clamp(1, max_fps);
    let (mut w, mut h) = (want_w.max(2) as u64, want_h.max(2) as u64);
    if w * h > px {
        let s = (px as f64 / (w * h) as f64).sqrt();
        w = ((w as f64 * s) as u64).max(2);
        h = ((h as f64 * s) as u64).max(2);
    }
    Tier { w: (w & !1) as u32, h: (h & !1) as u32, fps }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ad(v: u32, n: &str) -> Adapter {
        Adapter { vendor_id: v, name: n.into(), software: false }
    }
    fn all() -> Facts {
        Facts { nvenc_opens: true, mft_on_adapter: true, mft_any: true }
    }

    #[test]
    fn order_per_vendor() {
        use Rung::*;
        assert_eq!(plan(Some(&ad(0x10de, "RTX 2080 Ti")), all(), &[]), vec![Nvenc, MfHw, ChromiumHw, Software]);
        assert_eq!(plan(Some(&ad(0x1002, "Radeon RX 6800")), all(), &[]), vec![Amf, MfHw, ChromiumHw, Software]);
        assert_eq!(plan(Some(&ad(0x8086, "Intel(R) UHD 630")), all(), &[]), vec![Qsv, MfHw, ChromiumHw, Software]);
        assert_eq!(plan(Some(&ad(0x1234, "Mystery")), all(), &[]), vec![MfHw, ChromiumHw, Software]);
    }

    #[test]
    fn no_gpu_is_software_only() {
        use Rung::*;
        assert_eq!(plan(None, all(), &[]), vec![Software]);
        assert_eq!(plan(Some(&ad(0x1414, "Microsoft Basic Render Driver")), all(), &[]), vec![Software]);
        assert_eq!(plan(Some(&ad(0x15ad, "VMware SVGA 3D")), all(), &[]), vec![Software]);
        let warp = Adapter { vendor_id: 0x10de, name: "anything".into(), software: true };
        assert_eq!(plan(Some(&warp), all(), &[]), vec![Software]);
    }

    #[test]
    fn missing_facts_drop_rungs() {
        use Rung::*;
        let f = Facts { nvenc_opens: false, mft_on_adapter: false, mft_any: true };
        assert_eq!(plan(Some(&ad(0x10de, "RTX")), f, &[]), vec![MfHw, ChromiumHw, Software]);
        // a hybrid laptop: the captured display is on an AMD iGPU with no encoder, an NVIDIA dGPU has one
        assert_eq!(plan(Some(&ad(0x1002, "Radeon Graphics")), f, &[]), vec![MfHw, ChromiumHw, Software]);
        let none = Facts::default();
        assert_eq!(plan(Some(&ad(0x8086, "UHD")), none, &[]), vec![ChromiumHw, Software]);
    }

    #[test]
    fn skipped_rungs_leave_the_plan_but_software_stays() {
        use Rung::*;
        assert_eq!(plan(Some(&ad(0x10de, "RTX")), all(), &[Nvenc, MfHw, ChromiumHw]), vec![Software]);
    }

    #[test]
    fn a_stall_restarts_in_place_twice_then_moves_down() {
        let a = ad(0x10de, "RTX");
        let mut l = Ladder::new(Some(&a), plan(Some(&a), all(), &[]));
        let mut m = Memory::default();
        assert_eq!(l.fail(Why::Stalled, "", &mut m, 1000), Decision::Restart { rung: Rung::Nvenc, new_device: false });
        assert_eq!(l.fail(Why::Stalled, "", &mut m, 5000), Decision::Restart { rung: Rung::Nvenc, new_device: false });
        match l.fail(Why::Stalled, "", &mut m, 9000) {
            Decision::Fall { from: Rung::Nvenc, to: Rung::MfHw, notice: Some(Notice::EncoderStopped) } => {}
            d => panic!("{d:?}"),
        }
        assert_eq!(l.current(), Rung::MfHw);
        assert_eq!(l.restarts_total, 2);
    }

    #[test]
    fn in_place_budget_refills_after_a_minute() {
        let a = ad(0x8086, "UHD");
        let mut l = Ladder::new(Some(&a), plan(Some(&a), all(), &[]));
        let mut m = Memory::default();
        assert!(matches!(l.fail(Why::Stalled, "", &mut m, 0), Decision::Restart { .. }));
        assert!(matches!(l.fail(Why::Stalled, "", &mut m, 10_000), Decision::Restart { .. }));
        assert!(matches!(l.fail(Why::Stalled, "", &mut m, 90_000), Decision::Restart { .. })); // both earlier restarts aged out
        assert_eq!(l.current(), Rung::Qsv);
    }

    #[test]
    fn device_lost_restarts_on_a_new_device() {
        let a = ad(0x1002, "Radeon");
        let mut l = Ladder::new(Some(&a), plan(Some(&a), all(), &[]));
        let mut m = Memory::default();
        assert_eq!(l.fail(Why::DeviceLost, "tdr", &mut m, 0), Decision::Restart { rung: Rung::Amf, new_device: true });
    }

    #[test]
    fn never_started_and_open_failures_move_down_at_once() {
        let a = ad(0x1002, "Radeon");
        let mut l = Ladder::new(Some(&a), plan(Some(&a), all(), &[]));
        let mut m = Memory::default();
        // an open failure is quiet (the next host rung starts), a never-started share is told about
        assert_eq!(l.fail(Why::OpenFailed, "x", &mut m, 0), Decision::Fall { from: Rung::Amf, to: Rung::MfHw, notice: None });
        match l.fail(Why::NeverStarted, "", &mut m, 4000) {
            Decision::Fall { from: Rung::MfHw, to: Rung::ChromiumHw, notice: Some(_) } => {}
            d => panic!("{d:?}"),
        }
    }

    #[test]
    fn every_move_to_a_page_rung_is_told() {
        let a = ad(0x8086, "UHD");
        let mut l = Ladder::new(Some(&a), plan(Some(&a), Facts::default(), &[]));
        let mut m = Memory::default();
        assert_eq!(l.current(), Rung::ChromiumHw);
        assert_eq!(l.fail(Why::OpenFailed, "", &mut m, 0), Decision::Fall { from: Rung::ChromiumHw, to: Rung::Software, notice: Some(Notice::SoftwareTier) });
        assert!(matches!(l.fail(Why::Crashed, "", &mut m, 10), Decision::End { reason: "no_encoder_left" }));
    }

    #[test]
    fn capture_lost_ends_without_blaming_the_encoder() {
        let a = ad(0x10de, "RTX");
        let mut l = Ladder::new(Some(&a), plan(Some(&a), all(), &[]));
        let mut m = Memory::default();
        assert_eq!(l.fail(Why::CaptureLost, "", &mut m, 0), Decision::End { reason: "capture_lost" });
        assert!(m.skipped(&l.gpu, 1).is_empty());
    }

    #[test]
    fn display_change_rebuilds_and_is_never_counted() {
        let a = ad(0x10de, "RTX");
        let mut l = Ladder::new(Some(&a), plan(Some(&a), all(), &[]));
        let mut m = Memory::default();
        for i in 0..10 {
            assert_eq!(l.fail(Why::DisplayChange, "", &mut m, i * 100), Decision::Restart { rung: Rung::Nvenc, new_device: true });
        }
        assert!(m.skipped(&l.gpu, 2000).is_empty());
    }

    #[test]
    fn a_rung_that_failed_twice_is_skipped_for_the_next_share() {
        let a = ad(0x10de, "RTX");
        let mut m = Memory::default();
        for t in [0u64, 1000] {
            let mut l = Ladder::new(Some(&a), plan(Some(&a), all(), &[]));
            l.fail(Why::OpenFailed, "", &mut m, t);
        }
        let sk = m.skipped(&Adapter::key(&a), 2000);
        assert_eq!(sk, vec![Rung::Nvenc]);
        assert_eq!(plan(Some(&a), all(), &sk), vec![Rung::MfHw, Rung::ChromiumHw, Rung::Software]);
        // ten minutes later it gets another chance
        assert!(m.skipped(&Adapter::key(&a), 2000 + SKIP_TTL_MS).is_empty());
        // and a success clears it
        m.record_ok(&Adapter::key(&a), Rung::Nvenc);
        assert!(m.skipped(&Adapter::key(&a), 2000).is_empty());
    }

    #[test]
    fn start_watchdog_is_four_seconds() {
        assert_eq!(start_state(1000, None, 3999), StartState::Waiting);
        assert_eq!(start_state(1000, None, 5000), StartState::NeverStarted);
        assert_eq!(start_state(1000, Some(1200), 9000), StartState::Started);
    }

    #[test]
    fn software_tier_fits_the_cpu() {
        assert_eq!(software_tier(2, 2560, 1440, 60), Tier { w: 1280, h: 720, fps: 24 });
        assert_eq!(software_tier(4, 1920, 1080, 60), Tier { w: 1280, h: 720, fps: 30 });
        let t8 = software_tier(8, 2560, 1440, 90);
        assert_eq!(t8.fps, 30);
        assert_eq!(t8.w % 2 + t8.h % 2, 0);
        assert!(t8.w as u64 * t8.h as u64 <= 1920 * 1080 && t8.w * 9 / 16 >= t8.h - 2 && t8.w >= 1900);
        assert_eq!(software_tier(16, 1920, 1080, 90), Tier { w: 1920, h: 1080, fps: 60 });
        // never upscaled, always even
        let t = software_tier(16, 801, 601, 10);
        assert_eq!((t.w, t.h, t.fps), (800, 600, 10));
    }

    #[test]
    fn fault_plan_parses_and_fires() {
        let mut p = FaultPlan::parse("nvenc:stall@2,mf:open_fail!,*:zero_frames@1, adapter:amd, hw:off, bogus:stall, nvenc:wat");
        assert_eq!(p.sim_adapter, Some(Vendor::Amd));
        assert!(p.hw_off);
        assert_eq!(p.open_fault(Rung::MfHw), Some(Fault::OpenFail));
        assert_eq!(p.open_fault(Rung::MfHw), Some(Fault::OpenFail)); // "!" = every time
        assert_eq!(p.open_fault(Rung::Nvenc), None);
        assert_eq!(p.runtime_fault(Rung::Software, 500), None); // too early for every runtime rule
        assert_eq!(p.runtime_fault(Rung::Nvenc, 2500), Some(Fault::Stall));
        assert_eq!(p.runtime_fault(Rung::Nvenc, 2600), Some(Fault::ZeroFrames)); // the "*" rule, once
        assert_eq!(p.runtime_fault(Rung::Nvenc, 9000), None);
        assert!(!p.describe().is_empty());
        assert!(FaultPlan::parse("").is_empty());
    }

    /// A whole bad day, driven the way the Windows lane drives it: NVENC stalls twice and is restarted, stalls again and is dropped, MF
    /// never starts and is dropped, the Chromium rung crashes, software carries the share.
    #[test]
    fn a_bad_day_ends_on_software_with_a_notice_each_step() {
        let a = ad(0x10de, "RTX");
        let mut l = Ladder::new(Some(&a), plan(Some(&a), all(), &[]));
        let mut m = Memory::default();
        let mut told = Vec::new();
        let mut t = 0;
        for why in [Why::Stalled, Why::Stalled, Why::Stalled, Why::NeverStarted, Why::Crashed] {
            t += 5000;
            if let Decision::Fall { notice: Some(n), .. } = l.fail(why, "", &mut m, t) {
                told.push(n.code());
            }
        }
        assert_eq!(l.current(), Rung::Software);
        assert_eq!(told, vec!["encoder_stopped", "encoder_stopped", "software_tier"]);
        let rep = l.report(&FaultPlan::default(), Some(software_tier(4, 2560, 1440, 60)));
        assert_eq!(rep["rung"], "software");
        assert_eq!(rep["attempts"].as_array().unwrap().len(), 5);
    }

    #[test]
    fn notice_texts_are_present() {
        for n in [Notice::HardwareUnavailable, Notice::EncoderStopped, Notice::SoftwareTier] {
            assert!(n.text().len() > 20 && !n.code().is_empty());
        }
    }
}
