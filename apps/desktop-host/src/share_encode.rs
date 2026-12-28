//! Screen share encoded IN the host (Windows hardware H.264 through Media Foundation): the Next twin of
//! the Linux native share (apps/desktop/native/share-encoder + electron/native-share-encoder.ts).
//!
//! Why: Next's normal share path reads every captured frame back from the GPU, copies it through a WebView2
//! shared buffer into the page, builds a `VideoFrame` on the page's main thread and hands it to Chromium's
//! encoder, which uploads it to the GPU again (~4 copies of 5.5 MB per 1440p frame; the 12-12 baseline measured
//! Next's share at ~50 points of a core more than Electron's while minimised). Here the frame never leaves the
//! GPU: WGC texture -> D3D11 video processor (scale + BGRA->NV12, the same converter as the normal path) ->
//! Media Foundation's hardware H.264 encoder (NVENC / AMF / Quick Sync behind the MFT) -> a few hundred KB of
//! access units per second to the page.
//!
//! E2EE is unchanged: the page publishes a tiny stand-in track and the E2EE worker replaces each stand-in
//! frame's bytes with the next access unit IN FRONT OF LiveKit's cryptor (apps/desktop/src/utils/
//! nativeShareWorker.ts, nativeShareInject.ts, h264ReceiverView.ts), exactly as on Linux. Nothing here sees a
//! key; nothing here is sent anywhere but our own page.
//!
//! Off by default: the page only asks for this path when Settings -> Advanced -> "Hardware screen share
//! (Cipherline Next)" is on, and any failure (no hardware encoder, encoder error, stall) ends the native
//! session so the page restarts the share the normal way.
//!
//! Wire format to the page (same as the Linux helper's stdout, nativeShareInject.ts AccessUnitParser):
//! 24-byte little-endian header `u32 len | u8 flags | 3 pad | u64 capture_us | u64 done_us`, then `len` bytes.
//! flags bit0 = IDR, bit1 = the lighter copy (low simulcast layer), bit2 = a sharer preview picture (not an AU).
//!
//! The platform-neutral parts (record layout, ring placement, parameter-set repair, stats, command parsing)
//! are unit tested here; the Media Foundation half is verified on the Windows test PC.

use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const AU_HEADER: usize = 24;
pub const FLAG_KEY: u8 = 1;
pub const FLAG_LOW: u8 = 2;
pub const FLAG_PREVIEW: u8 = 4;
/// Not an access unit: the host discarded a full-layer access unit after it was encoded (the 1 s peak net refused it), so the page's
/// injector must treat the chain as broken (resync on the next key frame) instead of feeding the next delta to the viewers.
pub const FLAG_GAP: u8 = 8;

/// Frame-level backpressure ("adapt, don't degrade", owner 2026-12-15). The page acknowledges every full-layer access unit its stand-in
/// actually carried (`{cmd:'ack', t: done_us}`); the encoder takes a NEW picture only while fewer than `FLOW_WINDOW` access units are
/// unacknowledged. When the page falls behind (a game loading, a long renderer frame) the capture keeps replacing the one pending
/// picture, so whole pictures are skipped BEFORE encoding (a lower frame rate for a moment) instead of encoded units being lost
/// afterwards (a broken picture until the next key frame: the stutter in the 0.2.5-108 reports, 53 resyncs in 3 minutes).
pub const FLOW_WINDOW: usize = 6;
/// No acknowledgement progress for this long while the window is full = the unacknowledged units were lost on the way (the page's ring
/// overran); forget them so the encoder never waits forever. The page resyncs on its own (gap -> key-frame ask).
pub const FLOW_RESET: Duration = Duration::from_millis(1000);

/// The backpressure state (see FLOW_WINDOW). Off until the page's first ack, so a page that never acks (an older page) is unaffected.
#[derive(Debug)]
pub struct Flow {
    /// False when CL_SHARE_FLOW_WINDOW=0 (kill switch): the host never announces flow, ignores acks, never holds a picture.
    pub allowed: bool,
    pub on: bool,
    /// done_us of every full-layer unit sent and not yet acknowledged, oldest first.
    pub out: std::collections::VecDeque<u64>,
    pub last_progress: Instant,
    pub window: usize,
    /// Smoothed size of a delta unit and of the last key unit (bits): what the next one will need from the 1 s budget.
    pub avg_bits: f64,
    pub key_bits: f64,
    /// Per stats window: most units outstanding, window resets, pictures held back by the window / by the 1 s budget.
    pub max_out: usize,
    pub resets: u32,
    pub held_flow: u32,
    pub held_peak: u32,
}

impl Flow {
    pub fn new(window: usize) -> Self {
        Flow { allowed: window != 0, on: false, out: Default::default(), last_progress: Instant::now(), window: window.clamp(2, 32), avg_bits: 0.0, key_bits: 0.0, max_out: 0, resets: 0, held_flow: 0, held_peak: 0 }
    }
    /// A full-layer unit went out (done_us is its id on the page's side).
    pub fn sent(&mut self, done_us: u64, bytes: usize, key: bool) {
        let bits = bytes as f64 * 8.0;
        if key { self.key_bits = bits; } else { self.avg_bits = if self.avg_bits == 0.0 { bits } else { 0.9 * self.avg_bits + 0.1 * bits }; }
        if self.on {
            self.out.push_back(done_us);
            while self.out.len() > 64 { self.out.pop_front(); }
            self.max_out = self.max_out.max(self.out.len());
        }
    }
    /// The page carried every unit up to and including `t` (units before it that never reached the page are forgotten too).
    pub fn ack(&mut self, t: u64) {
        if !self.allowed { return; }
        if !self.on { self.on = true; self.out.clear(); }
        let before = self.out.len();
        while self.out.front().is_some_and(|&d| d <= t) { self.out.pop_front(); }
        if self.out.len() != before || self.out.is_empty() { self.last_progress = Instant::now(); }
    }
    /// May the encoder take a new picture now (window only; the budget check is `Shared::may_feed`)?
    pub fn open(&mut self) -> bool {
        if !self.on || self.out.len() < self.window { return true; }
        if self.last_progress.elapsed() > FLOW_RESET {
            self.out.clear();
            self.resets += 1;
            self.last_progress = Instant::now();
            return true;
        }
        false
    }
}

/// OWNER RULE 2026-12-15: every screen-share tier is held to 20 Mbps, hard, measured as the peak over any 1 s window.
/// Same number as SHARE_HARD_CAP_BPS in apps/desktop/src/utils/shareTiers.ts (a vitest compares them).
pub const HARD_CAP_BPS: u32 = 20_000_000;
/// Ultra alone may send more (owner 2026-12-26): `share_max_bps` in packages/shared/plans.ts. The page passes it as `capBps`
/// when the share starts; a session without it keeps HARD_CAP_BPS.
pub const PLUS_HARD_CAP_BPS: u32 = 30_000_000;
/// Bitrate bounds for anything the page asks.
pub const MIN_BPS: u32 = 150_000;
pub const MAX_BPS: u32 = PLUS_HARD_CAP_BPS;
/// The encoder's rate-control target is held to this, so a VBV-sized burst on top of it still fits the cap: a CBR encoder may
/// send target x (1 + VBV seconds) in one second. 25 % headroom: measured on the 2080 Ti (hard 1440p scene) a 17.4 Mbps target (15 % headroom) still sent 19.5-20+ Mbps in one second out of every three, so the limiter dropped frames and the forced key frames made it worse.
pub const ENC_TARGET_MAX_BPS: u32 = enc_target_max(HARD_CAP_BPS);

/// The rate-control target ceiling under a peak cap of `cap_bps`.
pub const fn enc_target_max(cap_bps: u32) -> u32 {
    (cap_bps as u64 * 100 / 125) as u32
}

/// The session cap for what the page asked: never under HARD_CAP_BPS, never over PLUS_HARD_CAP_BPS.
pub fn session_cap_bps(asked: Option<f64>) -> u32 {
    match asked {
        Some(v) if v.is_finite() => (v.max(0.0) as u64).clamp(HARD_CAP_BPS as u64, PLUS_HARD_CAP_BPS as u64) as u32,
        _ => HARD_CAP_BPS,
    }
}

/// Sliding one-second budget for the encoded stream (the safety net behind the encoder's own rate control). `admit` says whether an
/// access unit of `bytes` sent at `t_us` keeps every 1 s window at or under `cap_bps`; when it says no the caller drops the unit and
/// asks for a refresh (a dropped delta frame breaks the picture until the next key frame, so this only fires when rate control has
/// already failed: the count is reported as `limiter_drops` in stats).
pub struct PeakLimiter {
    cap_bits: u64,
    window_us: u64,
    sent: std::collections::VecDeque<(u64, u64)>,
    sum_bits: u64,
    pub drops: u32,
}

impl PeakLimiter {
    pub fn new(cap_bps: u32) -> Self {
        PeakLimiter { cap_bits: cap_bps as u64, window_us: 1_000_000, sent: Default::default(), sum_bits: 0, drops: 0 }
    }
    /// Bits a unit sent at `t_us` may still use without breaking the cap (read-only: used to hold a picture back BEFORE encoding it).
    pub fn headroom(&self, t_us: u64) -> u64 {
        let used: u64 = self.sent.iter().filter(|&&(t, _)| t_us.saturating_sub(t) < self.window_us).map(|&(_, b)| b).sum();
        self.cap_bits.saturating_sub(used)
    }
    pub fn admit(&mut self, t_us: u64, bytes: usize) -> bool {
        while let Some(&(t, b)) = self.sent.front() {
            if t_us.saturating_sub(t) >= self.window_us { self.sum_bits -= b; self.sent.pop_front(); } else { break; }
        }
        let bits = bytes as u64 * 8;
        if self.sum_bits + bits > self.cap_bits {
            self.drops += 1;
            return false;
        }
        self.sum_bits += bits;
        self.sent.push_back((t_us, bits));
        true
    }
}

/// A still source (WGC sends nothing while nothing changes) is re-encoded this often, so a late viewer, a lost
/// packet's keyframe request and the page's stall watchdog (1.5 s without an AU = dead) all keep working.
pub const REPEAT_AFTER: Duration = Duration::from_millis(500);
/// An IDR asked for while the source is still: the last picture is encoded as a key frame this soon.
pub const IDR_REPEAT_AFTER: Duration = Duration::from_millis(30);
/// Forced key frames are spaced at least this far apart: a receiver in trouble sends a PLI storm (49 in one report), and a
/// 1440p key frame is 10-20x a delta frame, so each extra one starves the following frames and makes the next loss likelier.
/// Extra asks wait for the next slot; a viewer that missed one recovers by NACK/retransmit or by that next key frame.
pub const KEY_MIN_GAP: Duration = Duration::from_millis(1000);

/// The sharer's own preview picture (nativeSharePreview.ts): at most this wide, this many a second.
pub const PREVIEW_MAX_W: u32 = 1280;
pub const PREVIEW_MAX_FPS: u32 = 15;

pub fn clamp_bps(v: f64) -> Option<u32> {
    (v.is_finite() && v > 0.0).then(|| (v as u64).clamp(MIN_BPS as u64, MAX_BPS as u64) as u32)
}

/// The 24-byte record header.
pub fn au_header(len: u32, flags: u8, capture_us: u64, done_us: u64) -> [u8; AU_HEADER] {
    let mut h = [0u8; AU_HEADER];
    h[0..4].copy_from_slice(&len.to_le_bytes());
    h[4] = flags;
    h[8..16].copy_from_slice(&capture_us.to_le_bytes());
    h[16..24].copy_from_slice(&done_us.to_le_bytes());
    h
}

/// A preview record's payload: `u16 w | u16 h | w*h*4 RGBA` (nativeSharePreview.ts readPreviewPayload).
/// `bgra` is `h` rows of `pitch` bytes; alpha is forced to 255.
pub fn preview_payload(bgra: &[u8], w: u32, h: u32, pitch: usize) -> Option<Vec<u8>> {
    if w == 0 || h == 0 || w > PREVIEW_MAX_W || h > PREVIEW_MAX_W || pitch < w as usize * 4 || bgra.len() < pitch * (h as usize - 1) + w as usize * 4 {
        return None;
    }
    let mut out = Vec::with_capacity(4 + (w * h * 4) as usize);
    out.extend_from_slice(&(w as u16).to_le_bytes());
    out.extend_from_slice(&(h as u16).to_le_bytes());
    for y in 0..h as usize {
        let row = &bgra[y * pitch..y * pitch + w as usize * 4];
        for px in row.chunks_exact(4) {
            out.extend_from_slice(&[px[2], px[1], px[0], 255]);
        }
    }
    Some(out)
}

/// Where a record of `rec` bytes goes in a ring of `size` bytes whose writer is at absolute position `pos`
/// (absolute = bytes ever written, wrap skips counted). A record never straddles the end: when it does not
/// fit before the end it starts at the next lap. None = the record is too big for this ring (more than half
/// of it: the reader could never hold it while the writer moves on).
pub fn ring_place(pos: u64, rec: usize, size: usize) -> Option<u64> {
    if rec == 0 || size == 0 || rec > size / 2 {
        return None;
    }
    let off = (pos % size as u64) as usize;
    Some(if off + rec <= size { pos } else { pos + (size - off) as u64 })
}

/// The NAL unit types in an Annex-B access unit, in order.
pub fn nal_types(d: &[u8]) -> Vec<u8> {
    nal_spans(d).into_iter().map(|(s, _)| d[s] & 0x1f).collect()
}

/// (payload start, payload end) of each NAL unit (start code excluded).
fn nal_spans(d: &[u8]) -> Vec<(usize, usize)> {
    let mut starts = Vec::new(); // (start-code start, payload start)
    let mut i = 0;
    while i + 3 <= d.len() {
        if d[i] == 0 && d[i + 1] == 0 && d[i + 2] == 1 {
            let sc = if i > 0 && d[i - 1] == 0 { i - 1 } else { i };
            starts.push((sc, i + 3));
            i += 3;
        } else {
            i += 1;
        }
    }
    let mut out = Vec::new();
    for (k, &(_, p)) in starts.iter().enumerate() {
        let end = starts.get(k + 1).map(|n| n.0).unwrap_or(d.len());
        if p < end {
            out.push((p, end));
        }
    }
    out
}

pub fn has_idr(d: &[u8]) -> bool {
    nal_types(d).contains(&5)
}

/// The SPS + PPS NAL units of `d` (with 4-byte start codes), when it has both.
pub fn parameter_sets(d: &[u8]) -> Option<Vec<u8>> {
    let spans = nal_spans(d);
    let mut out = Vec::new();
    let (mut sps, mut pps) = (false, false);
    for (s, e) in spans {
        match d[s] & 0x1f {
            7 => sps = true,
            8 => pps = true,
            _ => continue,
        }
        out.extend_from_slice(&[0, 0, 0, 1]);
        out.extend_from_slice(&d[s..e]);
    }
    (sps && pps).then_some(out)
}

/// MF's `MF_MT_MPEG_SEQUENCE_HEADER` is the SPS+PPS in Annex-B (some encoders) or avcC-style length-prefixed
/// form (others): either way, Annex-B out.
pub fn sequence_header_to_annexb(blob: &[u8]) -> Option<Vec<u8>> {
    if let Some(ps) = parameter_sets(blob) {
        return Some(ps);
    }
    // 2-byte big-endian lengths (the form MF documents for avc1), then 4-byte ones.
    for width in [2usize, 4] {
        let mut out = Vec::new();
        let mut i = 0;
        let mut ok = true;
        while i < blob.len() {
            if i + width > blob.len() {
                ok = false;
                break;
            }
            let n = blob[i..i + width].iter().fold(0usize, |a, b| (a << 8) | *b as usize);
            i += width;
            if n == 0 || i + n > blob.len() {
                ok = false;
                break;
            }
            out.extend_from_slice(&[0, 0, 0, 1]);
            out.extend_from_slice(&blob[i..i + n]);
            i += n;
        }
        if ok {
            if let Some(ps) = parameter_sets(&out) {
                return Some(ps);
            }
        }
    }
    None
}

/// A decoder can only start (or resume) at an IDR that carries its SPS and PPS: an IDR the encoder wrote
/// without them gets the last known ones in front. Anything else is returned unchanged.
pub fn ensure_parameter_sets(au: Vec<u8>, known: Option<&[u8]>) -> Vec<u8> {
    let types = nal_types(&au);
    if !types.contains(&5) || (types.contains(&7) && types.contains(&8)) {
        return au;
    }
    match known {
        Some(ps) => {
            let mut out = Vec::with_capacity(ps.len() + au.len());
            out.extend_from_slice(ps);
            out.extend_from_slice(&au);
            out
        }
        None => au,
    }
}

/// A command from the page (the worker's port messages, nativeShareWorker.ts), validated.
#[derive(Debug, Clone, PartialEq)]
pub enum Cmd {
    Idr { low: bool },
    Bitrate(u32),
    Preview { on: bool, w: u32, fps: u32 },
    Low(Option<LowReq>),
    /// The page's stand-in carried every full-layer unit up to this done_us (frame-level backpressure, see FLOW_WINDOW).
    Ack(u64),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LowReq {
    pub w: u32,
    pub h: u32,
    pub fps: u32,
    pub bps: u32,
}

pub fn parse_cmd(v: &Value) -> Option<Cmd> {
    let n = |k: &str| v.get(k).and_then(Value::as_f64).filter(|x| x.is_finite() && *x > 0.0);
    match v.get("cmd")?.as_str()? {
        // intra refresh is not used here (the page asks for it only with intraRefresh, which Next never sets): a full IDR.
        "idr" | "refresh" => Some(Cmd::Idr { low: v.get("layer").and_then(Value::as_str) == Some("low") }),
        "bitrate" => Some(Cmd::Bitrate(clamp_bps(n("bps")?)?)),
        "ack" => Some(Cmd::Ack(n("t").filter(|t| *t < 1e15)? as u64)),
        "preview" => {
            if v.get("on").and_then(Value::as_bool) != Some(true) {
                return Some(Cmd::Preview { on: false, w: 0, fps: 0 });
            }
            let w = (n("w")? as u32).clamp(64, PREVIEW_MAX_W) & !1;
            let fps = (n("fps")? as u32).clamp(1, PREVIEW_MAX_FPS);
            Some(Cmd::Preview { on: true, w, fps })
        }
        "low" => {
            if v.get("on").and_then(Value::as_bool) != Some(true) {
                return Some(Cmd::Low(None));
            }
            let w = (n("w")? as u32).clamp(16, 7680) & !1;
            let h = (n("h")? as u32).clamp(16, 4320) & !1;
            let fps = (n("fps")? as u32).clamp(1, 240);
            let bps = clamp_bps(n("bps")?)?;
            Some(Cmd::Low(Some(LowReq { w, h, fps, bps })))
        }
        _ => None,
    }
}

/// The encoder's per-second numbers for the page's `stats` event (nativeSharePipeline.ts StatsEv).
#[derive(Debug, Default)]
pub struct EncStats {
    since: Option<Instant>,
    frames: u32,
    /// Frames that carried a new picture (not a still-source repeat).
    fresh: u32,
    bytes: u64,
    dropped_total: u64,
    enc_ms: Vec<f32>,
    low_frames: u32,
    low_bytes: u64,
    /// Pictures the capture delivered (full layer), whether encoded or not: the source's own rate, for the page's fps-hold governor.
    captured: u32,
}

impl EncStats {
    pub fn captured(&mut self) {
        self.captured += 1;
    }
    pub fn frame(&mut self, bytes: usize, enc_ms: f32, repeat: bool) {
        self.frames += 1;
        if !repeat {
            self.fresh += 1;
        }
        self.bytes += bytes as u64;
        if self.enc_ms.len() < 1024 {
            self.enc_ms.push(enc_ms);
        }
    }
    pub fn low_frame(&mut self, bytes: usize) {
        self.low_frames += 1;
        self.low_bytes += bytes as u64;
    }
    pub fn dropped(&mut self) {
        self.dropped_total += 1;
    }
    pub fn dropped_total(&self) -> u64 {
        self.dropped_total
    }
    /// Once a second: the stats event (and the window resets).
    pub fn report(&mut self, now: Instant, encoder: &str, w: u32, h: u32, low_on: bool) -> Option<Value> {
        let since = *self.since.get_or_insert(now);
        let el = now.saturating_duration_since(since).as_secs_f64();
        if el < 1.0 {
            return None;
        }
        let mut ms = std::mem::take(&mut self.enc_ms);
        ms.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let p95 = if ms.is_empty() { 0.0 } else { ms[((ms.len() as f64 * 0.95).ceil() as usize).clamp(1, ms.len()) - 1] };
        let v = json!({
            "event": "stats", "encoder": encoder, "w": w, "h": h,
            "fps": (self.frames as f64 / el * 10.0).round() / 10.0,
            "effFps": (self.fresh as f64 / el * 10.0).round() / 10.0,
            "dropped": self.dropped_total,
            "encMsP95": (p95 as f64 * 100.0).round() / 100.0,
            "kbps": (self.bytes as f64 * 8.0 / 1000.0 / el).round(),
            "low": low_on,
            "lowFps": (self.low_frames as f64 / el * 10.0).round() / 10.0,
            "lowKbps": (self.low_bytes as f64 * 8.0 / 1000.0 / el).round(),
            "capFps": (self.captured as f64 / el * 10.0).round() / 10.0,
        });
        let dropped_total = self.dropped_total;
        *self = EncStats { since: Some(now), dropped_total, ..Default::default() };
        Some(v)
    }
}

/// What a native session hands to the host (share_host.rs turns these into ring records and page events).
pub enum Out<'a> {
    /// One record: an access unit (flags KEY/LOW) or a preview picture (flags PREVIEW).
    Record { flags: u8, capture_us: u64, done_us: u64, data: &'a [u8] },
    /// A page event (`format`, `stats`, `low`, `low_failed`, `error`, `ended`).
    Event(Value),
}

pub type Sink = Box<dyn FnMut(Out<'_>) + Send>;

/// The state of ONE native share session that outlives any one capture lane (a method switch makes a new
/// D3D11 device, hence a new encoder): what the page asked for, and the way out to it.
pub struct Shared {
    pub bps: AtomicU32,
    pub fps: AtomicU32,
    pub idr: AtomicBool,
    pub low_idr: AtomicBool,
    pub preview: Mutex<Option<(u32, u32)>>,
    pub low: Mutex<Option<LowReq>>,
    /// The lighter copy failed once: never retried this session.
    pub low_failed: AtomicBool,
    pub stats: Mutex<EncStats>,
    sink: Mutex<Option<Sink>>,
    /// Set once: the session cannot go on natively (no encoder, encoder error). The page falls back.
    pub dead: AtomicBool,
    /// The last `format` event sent (so a new lane at the same size does not re-announce it).
    pub last_format: Mutex<Option<(u32, u32, u32, u32, String)>>,
    pub started: Instant,
    /// Encoder name for stats (e.g. "nvenc").
    pub encoder: Mutex<String>,
    /// Which encoder actually opened: (direct NVENC?, backend name, why NVENC did not open when it did not). Goes into `format`
    /// and every `stats` event, so a share report proves which encoder ran (the vendor-based `encoder` name cannot).
    pub backend: Mutex<(bool, String, String)>,
    /// How long the last encoder open took (ms): the biggest piece of a hardware share's start-up, reported in `format` as `encOpenMs`.
    pub enc_open_ms: AtomicU32,
    /// The ladder's latest report (share_ladder.rs: GPU, rung order, attempts, current rung): goes into `format` and the `ladder` event.
    pub ladder: Mutex<Value>,
    pub size: Mutex<(u32, u32)>,
    /// For the host log (every 5 s): key-frame requests from the page, key frames sent, stats reports.
    pub idr_reqs: AtomicU32,
    pub keys_sent: AtomicU32,
    reports: AtomicU32,
    /// The 1 s peak budget for the full-quality layer: 20 Mbps, 25 on Ultra (the lighter copy and previews are separate and small).
    limiter: Mutex<PeakLimiter>,
    /// The rate-control target ceiling under this session's peak cap.
    target_max: u32,
    /// Frame-level backpressure (FLOW_WINDOW).
    pub flow: Mutex<Flow>,
}

impl Shared {
    pub fn new(fps: u32, bps: u32, sink: Sink) -> Self {
        Self::with_cap(fps, bps, HARD_CAP_BPS, sink)
    }

    /// `cap_bps`: this session's peak cap (`session_cap_bps`).
    pub fn with_cap(fps: u32, bps: u32, cap_bps: u32, sink: Sink) -> Self {
        let cap_bps = cap_bps.clamp(HARD_CAP_BPS, PLUS_HARD_CAP_BPS);
        let target_max = enc_target_max(cap_bps);
        Shared {
            bps: AtomicU32::new(bps.clamp(MIN_BPS, MAX_BPS).min(target_max)),
            target_max,
            fps: AtomicU32::new(fps.clamp(1, 240)),
            idr: AtomicBool::new(false),
            low_idr: AtomicBool::new(false),
            preview: Mutex::new(None),
            low: Mutex::new(None),
            low_failed: AtomicBool::new(false),
            stats: Mutex::new(EncStats::default()),
            sink: Mutex::new(Some(sink)),
            dead: AtomicBool::new(false),
            last_format: Mutex::new(None),
            started: Instant::now(),
            encoder: Mutex::new(String::new()),
            backend: Mutex::new((false, String::new(), String::new())),
            enc_open_ms: AtomicU32::new(0),
            ladder: Mutex::new(Value::Null),
            size: Mutex::new((0, 0)),
            idr_reqs: AtomicU32::new(0),
            keys_sent: AtomicU32::new(0),
            reports: AtomicU32::new(0),
            limiter: Mutex::new(PeakLimiter::new(cap_bps)),
            // OFF by default since 2026-12-16: on the owner's PC (0.2.5-110, NVENC 1440p90, two layers) backpressure carried only ~22 fps
            // ("hardware streaming is unwatchable"). `CL_SHARE_FLOW_WINDOW=<n>` (e.g. 6) turns it on for testing; unset or 0 = the old path.
            flow: Mutex::new(Flow::new(std::env::var("CL_SHARE_FLOW_WINDOW").ok().and_then(|v| v.parse().ok()).unwrap_or(0))),
        }
    }

    /// Access units the 1 s peak budget refused (0 when rate control behaves).
    pub fn limiter_drops(&self) -> u32 {
        self.limiter.lock().unwrap().drops
    }

    pub fn now_us(&self) -> u64 {
        self.started.elapsed().as_micros() as u64
    }

    pub fn emit(&self, o: Out<'_>) {
        if let Out::Record { flags, data, .. } = &o {
            // The hard cap: no 1 s window of the full-quality layer may carry more than the session's cap. Rate control keeps well under it
            // (`enc_target_max` + a short VBV); this is the net under it. A refused unit is dropped and a refresh asked for.
            if flags & (FLAG_LOW | FLAG_PREVIEW | FLAG_GAP) == 0 && !self.limiter.lock().unwrap().admit(self.now_us(), data.len()) {
                self.idr.store(true, Ordering::SeqCst);
                // Tell the page: the next delta would reference this missing unit (a corrupt picture for every viewer until the key
                // frame). With the gap marker the injector holds the picture still and resyncs on the key frame instead.
                if let Some(s) = self.sink.lock().unwrap().as_mut() {
                    s(Out::Record { flags: FLAG_GAP, capture_us: 0, done_us: self.now_us(), data: &[0] });
                }
                return;
            }
            if flags & (FLAG_LOW | FLAG_PREVIEW | FLAG_GAP) == 0 {
                if let Out::Record { done_us, .. } = &o {
                    self.flow.lock().unwrap().sent(*done_us, data.len(), flags & FLAG_KEY != 0);
                }
            }
        }
        if let Out::Record { flags, .. } = &o {
            if flags & (FLAG_KEY | FLAG_LOW | FLAG_PREVIEW) == FLAG_KEY {
                self.keys_sent.fetch_add(1, Ordering::Relaxed);
            }
        }
        if let Some(s) = self.sink.lock().unwrap().as_mut() {
            s(o);
        }
    }

    pub fn event(&self, v: Value) {
        self.emit(Out::Event(v));
    }

    /// The native session cannot go on (no encoder, encoder error, no GPU): tell the page once (`fatal`: the page
    /// treats it like the Linux helper exiting, i.e. restarts the share the normal way), and send nothing after.
    pub fn end(&self, reason: &str) {
        if self.dead.swap(true, Ordering::SeqCst) {
            return;
        }
        crate::hlog!("native share: failed ({reason})");
        self.event(json!({ "event": "fatal", "reason": reason }));
    }

    /// The shared source went away (window closed, display unplugged): the page ends the share (not a failure).
    pub fn source_ended(&self, reason: &str) {
        if self.dead.swap(true, Ordering::SeqCst) {
            return;
        }
        crate::hlog!("native share: source ended ({reason})");
        self.event(json!({ "event": "ended", "reason": reason }));
    }

    /// Stop delivering (the host is tearing the session down).
    pub fn close(&self) {
        self.dead.store(true, Ordering::SeqCst);
        *self.sink.lock().unwrap() = None;
    }

    pub fn apply(&self, c: Cmd) {
        match c {
            Cmd::Idr { low: false } => {
                self.idr_reqs.fetch_add(1, Ordering::Relaxed);
                self.idr.store(true, Ordering::SeqCst)
            }
            Cmd::Idr { low: true } => self.low_idr.store(true, Ordering::SeqCst),
            Cmd::Bitrate(b) => self.bps.store(b.min(self.target_max), Ordering::SeqCst),
            Cmd::Preview { on, w, fps } => *self.preview.lock().unwrap() = on.then_some((w, fps)),
            Cmd::Low(r) => {
                if r.is_some() && self.low_failed.load(Ordering::SeqCst) {
                    return;
                }
                *self.low.lock().unwrap() = r;
            }
            Cmd::Ack(t) => self.flow.lock().unwrap().ack(t),
        }
    }

    /// May the full layer's encoder take a NEW picture now? No while the page has `FLOW_WINDOW` units it has not carried yet, or while
    /// the 1 s peak budget has no room for the unit it would make (a key frame when one is due). A "no" holds the picture back (the
    /// capture replaces it with a newer one): the frame rate dips for a moment, the stream never breaks.
    pub fn may_feed(&self, key_due: bool) -> bool {
        let mut f = self.flow.lock().unwrap();
        if !f.open() {
            f.held_flow += 1;
            return false;
        }
        let need = if key_due { f.key_bits.max(f.avg_bits * 8.0) } else { f.avg_bits * 1.5 };
        if need > 0.0 && (self.limiter.lock().unwrap().headroom(self.now_us()) as f64) < need {
            f.held_peak += 1;
            return false;
        }
        true
    }

    /// The ladder moved (or started): remember its report and tell the page, with the notice the sender should see (if any).
    pub fn ladder_event(&self, report: Value, notice: Option<crate::share_ladder::Notice>) {
        *self.ladder.lock().unwrap() = report.clone();
        let mut ev = json!({ "event": "ladder", "report": report });
        if let Some(n) = notice {
            ev["notice"] = json!(n.code());
            ev["text"] = json!(n.text());
        }
        self.event(ev);
    }

    pub fn low_failed(&self, code: &str, message: &str) {
        if self.low_failed.swap(true, Ordering::SeqCst) {
            return;
        }
        *self.low.lock().unwrap() = None;
        crate::hlog!("native share: lighter copy failed ({code}: {message})");
        self.event(json!({ "event": "low_failed", "code": code, "message": message }));
    }

    /// Announce the encoded size (and source size) when it changes.
    pub fn format(&self, src: (u32, u32), out: (u32, u32), encoder: &str, gpu: &str) {
        let key = (src.0, src.1, out.0, out.1, encoder.to_string());
        let mut lf = self.last_format.lock().unwrap();
        if lf.as_ref() == Some(&key) {
            return;
        }
        *lf = Some(key);
        drop(lf);
        *self.encoder.lock().unwrap() = encoder.to_string();
        *self.size.lock().unwrap() = out;
        let (nv, backend, nv_reason) = self.backend.lock().unwrap().clone();
        self.event(json!({ "event": "format", "srcW": src.0, "srcH": src.1, "w": out.0, "h": out.1, "encoder": encoder, "gpu": gpu,
            "nv": nv, "backend": backend, "nvReason": nv_reason, "ladder": self.ladder.lock().unwrap().clone(),
            // Start-up phases (host side): session start -> this announcement, and the encoder open inside it.
            "sinceStartMs": self.started.elapsed().as_millis() as u64, "encOpenMs": self.enc_open_ms.load(Ordering::Relaxed),
            // This host holds new pictures back while the page is behind (FLOW_WINDOW): the page then acks every carried unit.
            "flow": self.flow.lock().unwrap().allowed }));
    }

    /// The stats event, at most once a second (called from the encoder after each frame and on idle ticks).
    pub fn maybe_stats(&self) {
        let enc = self.encoder.lock().unwrap().clone();
        let (w, h) = *self.size.lock().unwrap();
        let low_on = self.low.lock().unwrap().is_some();
        let v = self.stats.lock().unwrap().report(Instant::now(), &enc, w, h, low_on);
        if let Some(mut v) = v {
            let (nv, backend, _) = self.backend.lock().unwrap().clone();
            v["nv"] = json!(nv);
            v["backend"] = json!(backend);
            {
                let mut f = self.flow.lock().unwrap();
                v["flow"] = json!({ "on": f.on, "maxOut": f.max_out, "out": f.out.len(), "resets": f.resets, "heldFlow": f.held_flow, "heldPeak": f.held_peak, "limiterDrops": self.limiter_drops() });
                (f.max_out, f.resets, f.held_flow, f.held_peak) = (f.out.len(), 0, 0, 0);
            }
            if self.reports.fetch_add(1, Ordering::Relaxed) % 5 == 0 {
                crate::hlog!(
                    "native share: {v} keys {} idr-asks {}",
                    self.keys_sent.load(Ordering::Relaxed),
                    self.idr_reqs.load(Ordering::Relaxed)
                );
            }
            self.event(v);
        }
    }
}

/// Short encoder names by GPU vendor id (what the page shows: "NVENC (native)").
pub fn encoder_short_name(vendor_id: u32) -> &'static str {
    match vendor_id {
        0x10de => "nvenc",
        0x1002 | 0x1022 => "amf",
        0x8086 => "qsv",
        _ => "mft",
    }
}

/// A gap this long between two NEW pictures means the screen was still.
pub const STILL_GAP: Duration = Duration::from_millis(100);

/// The frame rate NVENC is told. CBR budgets bitrate / fps per picture, so a rate learned from a still screen (a few repeats a second)
/// must never carry into motion: at 40 fps told and 120 fed, every picture gets 3x its share and the burst freezes viewers (report
/// 1a97e76b, "static to motion hitches"). Raising it is at once, lowering it (a source that really delivers less) is gradual.
pub struct FrameRate {
    nominal: f64,
    eff: f64,
    win: Instant,
    n: u32,
    last_new: Option<Instant>,
}

impl FrameRate {
    pub fn new(nominal: u32, now: Instant) -> Self {
        FrameRate { nominal: nominal as f64, eff: nominal as f64, win: now, n: 0, last_new: None }
    }

    /// A new picture is about to be encoded. Some(fps) = tell the encoder this BEFORE it: motion is back after a still screen.
    pub fn new_picture(&mut self, now: Instant) -> Option<u32> {
        let still = self.last_new.replace(now).is_some_and(|t| now.saturating_duration_since(t) > STILL_GAP);
        if still {
            (self.win, self.n, self.eff) = (now, 0, self.nominal);
        }
        self.n += 1;
        still.then_some(self.nominal as u32)
    }

    /// Once a second: Some(fps) = the rate the source delivers now.
    pub fn tick(&mut self, now: Instant) -> Option<u32> {
        let span = now.saturating_duration_since(self.win);
        if span < Duration::from_secs(1) {
            return None;
        }
        // A still screen delivers almost nothing (repeats cost no bits): never tell the encoder less than a third of nominal.
        let got = (self.n as f64 / span.as_secs_f64()).clamp(self.nominal / 3.0, self.nominal);
        (self.win, self.n) = (now, 0);
        self.eff = if got >= self.eff { got } else { 0.5 * self.eff + 0.5 * got };
        Some(self.eff.round() as u32)
    }
}

#[cfg(windows)]
pub use win::*;

#[cfg(windows)]
mod win {
    //! Media Foundation hardware H.264 encoder (async MFT) fed with D3D11 NV12 textures, on its own thread.
    use super::*;
    use std::collections::VecDeque;
    use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
    use std::sync::atomic::AtomicU32;
    use std::sync::Arc;
    use windows::core::{Interface, GUID};
    use windows::Win32::Graphics::Direct3D11::*;
    use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_NV12, DXGI_SAMPLE_DESC};
    use windows::Win32::Graphics::Dxgi::IDXGIDevice;
    use windows::Win32::Media::MediaFoundation::*;
    use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, COINIT_MULTITHREADED};
    use windows::Win32::System::Variant::VARIANT;

    /// Textures the capture lane can fill while the encoder works on others.
    const POOL: usize = 6;
    /// An encoder that has not produced an access unit for this long after taking input is broken.
    const STALL: Duration = Duration::from_secs(3);

    /// The encoder's threads run a notch above normal: a game keeps most of the CPU busy and gets Windows' foreground boost,
    /// and an encoder thread that waits a few ms for a core hands the next frame to the page late (in-game the encoder's
    /// output swung between 3 and 30 fps in owner report 2026-12-14). Above-normal, not high: it never starves the game.
    /// Test switch for the share rig (default on).
    pub static ENC_ABOVE_NORMAL: AtomicBool = AtomicBool::new(true);
    /// VBV buffer in tenths of a second of the target bitrate (0 = leave the encoder's own, which is ~1 frame in low-latency mode).
    /// A screen share may be a few seconds late; a deeper buffer lets the rate control spend bits on hard frames.
    pub static ENC_VBV_TENTHS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    /// CODECAPI_AVEncCommonQualityVsSpeed (0..100); 255 = unset.
    pub static ENC_QVS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(255);
    /// 1 = keep AVLowLatencyMode on (the default), 0 = off (lets the encoder look ahead / buffer).
    pub static ENC_LOWLAT: AtomicBool = AtomicBool::new(true);
    fn above_normal_thread() {
        if !ENC_ABOVE_NORMAL.load(Ordering::SeqCst) {
            return;
        }
        use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL};
        unsafe {
            let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_ABOVE_NORMAL);
        }
    }

    struct SendDev(ID3D11Device);
    unsafe impl Send for SendDev {}
    struct SendTex(ID3D11Texture2D);
    unsafe impl Send for SendTex {}
    unsafe impl Sync for SendTex {}

    #[derive(Default, Clone, Copy)]
    struct Slot {
        pending: bool,
        inflight: u32,
        last: bool,
    }
    impl Slot {
        fn free(&self) -> bool {
            !self.pending && self.inflight == 0 && !self.last
        }
    }

    enum Msg {
        Frame { slot: usize, capture_us: u64 },
        Need,
        Have,
        PumpErr(windows::core::HRESULT),
        Stop,
    }

    /// Which simulcast layer an encoder serves.
    #[derive(Clone, Copy, PartialEq, Eq, Debug)]
    pub enum Layer {
        Full,
        Low,
    }

    /// One encoder on one D3D11 device at one size: a texture pool the capture lane writes and an encoder
    /// thread that feeds them to the MFT. Dropping it stops the thread.
    pub struct LaneEncoder {
        tex: Vec<SendTex>,
        slots: Arc<Mutex<Vec<Slot>>>,
        tx: Sender<Msg>,
        thread: Option<std::thread::JoinHandle<()>>,
        pub w: u32,
        pub h: u32,
        pub layer: Layer,
        pub name: String,
        /// NVENC reads the pool textures on its own queue: the capture lane flushes its device context after each copy.
        pub nvenc: bool,
    }

    impl Drop for LaneEncoder {
        fn drop(&mut self) {
            let _ = self.tx.send(Msg::Stop);
            if let Some(t) = self.thread.take() {
                let _ = t.join();
            }
        }
    }

    fn nv12_tex(dev: &ID3D11Device, w: u32, h: u32) -> windows::core::Result<ID3D11Texture2D> {
        let mut desc = D3D11_TEXTURE2D_DESC {
            Width: w,
            Height: h,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_NV12,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32,
            CPUAccessFlags: 0,
            MiscFlags: 0,
        };
        let mut t = None;
        unsafe {
            if dev.CreateTexture2D(&desc, None, Some(&mut t)).is_err() {
                desc.BindFlags = D3D11_BIND_RENDER_TARGET.0 as u32;
                dev.CreateTexture2D(&desc, None, Some(&mut t))?;
            }
        }
        t.ok_or_else(windows::core::Error::empty)
    }

    /// The adapter behind `dev`: (LUID as 8 bytes, vendor id, description).
    pub fn adapter_of(dev: &ID3D11Device) -> Option<([u8; 8], u32, String)> {
        unsafe {
            let dx: IDXGIDevice = dev.cast().ok()?;
            let a = dx.GetAdapter().ok()?;
            let d = a.GetDesc().ok()?;
            let mut luid = [0u8; 8];
            luid[..4].copy_from_slice(&d.AdapterLuid.LowPart.to_le_bytes());
            luid[4..].copy_from_slice(&d.AdapterLuid.HighPart.to_le_bytes());
            let n = d.Description.iter().position(|c| *c == 0).unwrap_or(d.Description.len());
            Some((luid, d.VendorId, String::from_utf16_lossy(&d.Description[..n])))
        }
    }

    fn mf_started() -> windows::core::Result<()> {
        static STARTED: std::sync::OnceLock<windows::core::HRESULT> = std::sync::OnceLock::new();
        let hr = *STARTED.get_or_init(|| unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            match MFStartup(MF_VERSION, MFSTARTUP_FULL) {
                Ok(()) => windows::core::HRESULT(0),
                Err(e) => e.code(),
            }
        });
        hr.ok()
    }

    /// The hardware H.264 encoders MF offers for the adapter `luid` (None = any), best first: (activate, name).
    fn hw_encoders(luid: Option<[u8; 8]>) -> windows::core::Result<Vec<(IMFActivate, String)>> {
        mf_started()?;
        unsafe {
            let input = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_NV12 };
            let output = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_H264 };
            let mut attrs: Option<IMFAttributes> = None;
            MFCreateAttributes(&mut attrs, 1)?;
            let attrs = attrs.ok_or_else(windows::core::Error::empty)?;
            if let Some(l) = luid {
                attrs.SetBlob(&MFT_ENUM_ADAPTER_LUID, &l)?;
            }
            let mut pp: *mut Option<IMFActivate> = std::ptr::null_mut();
            let mut n = 0u32;
            MFTEnum2(
                MFT_CATEGORY_VIDEO_ENCODER,
                MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER,
                Some(&input),
                Some(&output),
                &attrs,
                &mut pp,
                &mut n,
            )?;
            let mut out = Vec::new();
            if !pp.is_null() {
                let list = std::slice::from_raw_parts_mut(pp, n as usize);
                for a in list.iter_mut() {
                    if let Some(a) = a.take() {
                        let mut name = String::new();
                        let mut p = windows::core::PWSTR::null();
                        let mut len = 0u32;
                        if a.GetAllocatedString(&MFT_FRIENDLY_NAME_Attribute, &mut p, &mut len).is_ok() && !p.is_null() {
                            name = p.to_string().unwrap_or_default();
                            CoTaskMemFree(Some(p.0 as *const _));
                        }
                        out.push((a, name));
                    }
                }
                CoTaskMemFree(Some(pp as *const _));
            }
            Ok(out)
        }
    }

    /// Probe for the page: is there a hardware H.264 encoder on the default adapter? (name, vendor, gpu)
    pub fn probe(dev: Option<&ID3D11Device>) -> Option<(String, u32, String)> {
        let ad = dev.and_then(adapter_of);
        let list = hw_encoders(ad.as_ref().map(|a| a.0)).ok()?;
        let (_, name) = list.into_iter().next()?;
        Some((name, ad.as_ref().map(|a| a.1).unwrap_or(0), ad.map(|a| a.2).unwrap_or_default()))
    }

    struct Mft {
        tf: IMFTransform,
        codec: Option<ICodecAPI>,
        _mgr: IMFDXGIDeviceManager,
        gen: IMFMediaEventGenerator,
        provides_samples: bool,
        out_cb: u32,
        seq: Option<Vec<u8>>,
    }

    fn set_codec(codec: &ICodecAPI, api: &GUID, v: VARIANT) -> bool {
        unsafe { codec.SetValue(api, &v).is_ok() }
    }

    fn pack(a: u32, b: u32) -> u64 {
        ((a as u64) << 32) | b as u64
    }

    fn open_mft(dev: &ID3D11Device, w: u32, h: u32, fps: u32, bps: u32, any_adapter: bool) -> Result<(Mft, String), String> {
        let ad = adapter_of(dev);
        let list = hw_encoders(if any_adapter { None } else { ad.as_ref().map(|a| a.0) }).map_err(|e| format!("enum: {e}"))?;
        if list.is_empty() {
            return Err("no_hw_encoder".into());
        }
        let mut errs = Vec::new();
        for (act, name) in list {
            match unsafe { open_one(&act, dev, w, h, fps, bps) } {
                Ok(m) => return Ok((m, name)),
                Err(e) => {
                    crate::hlog!("native share: encoder '{name}' refused ({e})");
                    errs.push(format!("{name}: {e}"));
                    unsafe {
                        let _ = act.ShutdownObject();
                    }
                }
            }
        }
        Err(format!("encoder_open: {}", errs.join("; ")))
    }

    /// The encoder behind one lane: NVENC when the device is NVIDIA's and it opens (unless `NV_MODE` says Media Foundation
    /// only), the Media Foundation MFT otherwise. `NV_MODE` 2 = NVENC or an error (the rig's comparison runs).
    /// Why the last NVENC open failed (empty when it opened or was not tried): the lane reads it into the `format` event.
    pub static NV_REASON: Mutex<String> = Mutex::new(String::new());

    enum Be {
        Mf(Mft),
        Nv(crate::nvenc::NvEnc),
    }

    std::thread_local! {
        /// The step the encoder being opened on this thread is in, shared with whoever waits for it (`LaneEncoder::new`).
        static OPEN_STEP: std::cell::RefCell<Option<Arc<Mutex<&'static str>>>> = const { std::cell::RefCell::new(None) };
    }
    /// Names the opening step that starts now, so that an opening that never comes back says where it hung.
    pub fn note_open_step(step: &'static str) {
        OPEN_STEP.with(|s| {
            if let Some(s) = s.borrow().as_ref() {
                *s.lock().unwrap() = step;
            }
        });
    }
    /// Process-wide ladder state: the failure memory (a rung that failed twice is skipped for ten minutes) and the injected faults of a test
    /// run (`CL_SHARE_FAULT`, or `set_faults` from the share rig). Both outlive one share so the memory carries to the next.
    static LADDER_MEM: std::sync::OnceLock<Mutex<crate::share_ladder::Memory>> = std::sync::OnceLock::new();
    static FAULTS: std::sync::OnceLock<Mutex<crate::share_ladder::FaultPlan>> = std::sync::OnceLock::new();
    static FAULTS_ON: AtomicBool = AtomicBool::new(false);
    fn ladder_mem() -> std::sync::MutexGuard<'static, crate::share_ladder::Memory> {
        LADDER_MEM.get_or_init(|| Mutex::new(crate::share_ladder::Memory::default())).lock().unwrap()
    }
    fn faults() -> std::sync::MutexGuard<'static, crate::share_ladder::FaultPlan> {
        FAULTS
            .get_or_init(|| {
                let p = crate::share_ladder::FaultPlan::from_env();
                FAULTS_ON.store(!p.is_empty(), Ordering::SeqCst);
                Mutex::new(p)
            })
            .lock()
            .unwrap()
    }
    /// The share rig / the tester script sets faults without restarting the app ("" clears them).
    pub fn set_faults(spec: &str) {
        let p = crate::share_ladder::FaultPlan::parse(spec);
        FAULTS_ON.store(!p.is_empty(), Ordering::SeqCst);
        *faults() = p;
        FAULTS_ON.store(!faults().is_empty(), Ordering::SeqCst);
    }
    /// A fault due now for `rung`, which has run for `ran`. Cheap when none is set (one atomic load).
    fn injected(rung: crate::share_ladder::Rung, ran: Duration) -> Option<crate::share_ladder::Fault> {
        if !FAULTS_ON.load(Ordering::Relaxed) {
            return None;
        }
        faults().runtime_fault(rung, ran.as_millis() as u64)
    }

    /// The lane's failure text -> the ladder's reason.
    fn why_of(s: &str) -> crate::share_ladder::Why {
        use crate::share_ladder::{Fault, Why};
        let l = s.to_ascii_lowercase();
        if let Some(f) = l.strip_prefix("injected:") {
            return match f {
                "stall" => Why::from_fault(Fault::Stall),
                "zero_frames" => Why::from_fault(Fault::ZeroFrames),
                "device_lost" => Why::from_fault(Fault::DeviceLost),
                "capture_lost" => Why::from_fault(Fault::CaptureLost),
                "display_change" => Why::from_fault(Fault::DisplayChange),
                _ => Why::from_fault(Fault::Crash),
            };
        }
        if l.starts_with("never_started") {
            Why::NeverStarted
        // DXGI_ERROR_DEVICE_REMOVED / _RESET / _HUNG: a driver reset (TDR)
        } else if l.contains("887a0005") || l.contains("887a0007") || l.contains("887a0006") || l.contains("device_removed") || l.contains("device removed") {
            Why::DeviceLost
        } else {
            Why::Stalled
        }
    }

    /// The captured adapter as the ladder sees it (a test's `adapter:amd` changes only the PLAN: the real device still runs the encoder).
    fn ladder_for(dev: &ID3D11Device) -> (crate::share_ladder::Ladder, Option<crate::share_ladder::Adapter>) {
        use crate::share_ladder::*;
        let real = adapter_of(dev).map(|(_, v, n)| Adapter { vendor_id: v, name: n, software: false });
        let (sim, hw_off) = {
            let f = faults();
            (f.sim_adapter, f.hw_off)
        };
        let planned = match (&real, sim) {
            (Some(r), Some(v)) => Some(Adapter {
                vendor_id: match v {
                    Vendor::Nvidia => 0x10de,
                    Vendor::Amd => 0x1002,
                    Vendor::Intel => 0x8086,
                    Vendor::Software => 0x1414,
                    Vendor::Other => 0x1234,
                },
                name: format!("{} (simulated {v:?})", r.name),
                software: v == Vendor::Software,
            }),
            (_, _) if sim == Some(Vendor::Software) => None,
            (r, _) => r.clone(),
        };
        // The open attempt is the probe: assume every host rung can work and let a failed open move the ladder down.
        let facts = Facts { nvenc_opens: !hw_off, mft_on_adapter: !hw_off, mft_any: !hw_off };
        let skipped = ladder_mem().skipped(&planned.as_ref().map(Adapter::key).unwrap_or_else(|| "none".into()), wall_ms());
        let order = plan(planned.as_ref(), facts, &skipped);
        (Ladder::new(planned.as_ref(), order), real)
    }

    fn wall_ms() -> u64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
    }

    /// Open exactly one rung of the host's ladder. Err = this rung is not available (the ladder decides what is next).
    fn open_rung(rung: crate::share_ladder::Rung, dev: &ID3D11Device, tex: &[ID3D11Texture2D], w: u32, h: u32, fps: u32, bps: u32) -> Result<(Be, String), String> {
        use crate::share_ladder::Rung;
        if FAULTS_ON.load(Ordering::Relaxed) {
            let mut f = faults();
            if f.hw_off {
                return Err("injected:hw_off".into());
            }
            if let Some(x) = f.open_fault(rung) {
                return Err(format!("injected:{}", x.as_str()));
            }
        }
        match rung {
            Rung::Nvenc => {
                let vendor = adapter_of(dev).map(|a| a.1).unwrap_or(0);
                if crate::nvenc::NV_MODE.load(Ordering::SeqCst) == 1 {
                    return Err("nv_mode_off".into());
                }
                if !crate::nvenc::is_nvidia(vendor) {
                    return Err("not_nvidia".into());
                }
                crate::nvenc::NvEnc::open(dev, tex, w, h, fps, bps).map(|n| {
                    let name = n.name.clone();
                    (Be::Nv(n), name)
                }).map_err(|e| e.to_string())
            }
            Rung::Amf | Rung::Qsv => open_mft(dev, w, h, fps, bps, false).map(|(m, n)| (Be::Mf(m), n)),
            Rung::MfHw => open_mft(dev, w, h, fps, bps, true).map(|(m, n)| (Be::Mf(m), n)),
            Rung::ChromiumHw | Rung::Software => Err("page_rung".into()),
        }
    }

    /// Walk the host rungs from the ladder's current one until one opens. Err = no host rung is left: the page takes over (`page:<rung>`).
    fn open_walk(l: &mut crate::share_ladder::Ladder, shared: &Shared, quiet: bool, dev: &ID3D11Device, tex: &[ID3D11Texture2D], w: u32, h: u32, fps: u32, bps: u32) -> Result<(Be, String), String> {
        use crate::share_ladder::*;
        NV_REASON.lock().unwrap().clear();
        let mut errs: Vec<String> = Vec::new();
        loop {
            let rung = l.current();
            if !rung.is_host() {
                if !quiet {
                    shared.ladder_event(l.report(&faults(), None), Some(Notice::HardwareUnavailable));
                }
                return Err(format!("no_hw_encoder: page:{} [{}]", rung.as_str(), errs.join("; ")));
            }
            let t0 = Instant::now();
            note_open_step(rung.as_str());
            match open_rung(rung, dev, tex, w, h, fps, bps) {
                Ok(v) => {
                    l.mark_ok(&mut ladder_mem(), wall_ms());
                    crate::hlog!("native share: ladder rung {} opened ({} ms) on {}", rung.as_str(), t0.elapsed().as_millis(), l.gpu);
                    if !quiet {
                        shared.ladder_event(l.report(&faults(), None), None);
                    }
                    return Ok(v);
                }
                Err(e) => {
                    crate::hlog!("native share: ladder rung {} unavailable ({e})", rung.as_str());
                    if rung == Rung::Nvenc {
                        *NV_REASON.lock().unwrap() = e.chars().take(120).collect();
                    }
                    if rung == Rung::Nvenc && crate::nvenc::NV_MODE.load(Ordering::SeqCst) == 2 {
                        return Err(format!("nvenc_required: {e}")); // the rig's NVENC-or-nothing comparison runs
                    }
                    errs.push(format!("{}: {}", rung.as_str(), e.chars().take(80).collect::<String>()));
                    let d = l.fail(Why::OpenFailed, &e, &mut ladder_mem(), wall_ms());
                    match d {
                        Decision::Fall { notice, .. } => {
                            if !quiet {
                                shared.ladder_event(l.report(&faults(), None), notice);
                            }
                        }
                        _ => return Err(format!("encoder_open: {}", errs.join("; "))),
                    }
                }
            }
        }
    }

    /// Tags a Media Foundation failure with the numbered step of `open_one` that produced it (the Nth call), so a report says where it failed.
    fn step(e: windows::core::Error, at: &str) -> windows::core::Error {
        windows::core::Error::new(e.code(), format!("{at}: {}", e.message()))
    }

    unsafe fn open_one(act: &IMFActivate, dev: &ID3D11Device, w: u32, h: u32, fps: u32, bps: u32) -> windows::core::Result<Mft> {
        let tf: IMFTransform = act.ActivateObject().map_err(|e| step(e, "open_one#1"))?;
        let attrs = tf.GetAttributes().map_err(|e| step(e, "open_one#2"))?;
        if attrs.GetUINT32(&MF_TRANSFORM_ASYNC).unwrap_or(0) == 1 {
            attrs.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1).map_err(|e| step(e, "open_one#3"))?;
        } else {
            // Every hardware encoder MFT is asynchronous; a synchronous one is not what we expect here.
            return Err(windows::core::Error::new(windows::core::HRESULT(0x80004001u32 as i32), "not an async MFT"));
        }
        let _ = attrs.SetUINT32(&MF_LOW_LATENCY, 1);

        let mut token = 0u32;
        let mut mgr: Option<IMFDXGIDeviceManager> = None;
        MFCreateDXGIDeviceManager(&mut token, &mut mgr).map_err(|e| step(e, "open_one#4"))?;
        let mgr = mgr.ok_or_else(windows::core::Error::empty)?;
        mgr.ResetDevice(dev, token).map_err(|e| step(e, "open_one#5"))?;
        tf.ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, mgr.as_raw() as usize).map_err(|e| step(e, "open_one#6"))?;

        let codec: Option<ICodecAPI> = tf.cast().ok();
        if let Some(c) = &codec {
            // Before the media types (some encoders lock rate control once the types are set).
            set_codec(c, &CODECAPI_AVEncCommonRateControlMode, VARIANT::from(eAVEncCommonRateControlMode_CBR.0 as u32));
            set_codec(c, &CODECAPI_AVEncCommonMeanBitRate, VARIANT::from(bps));
            set_codec(c, &CODECAPI_AVLowLatencyMode, VARIANT::from(ENC_LOWLAT.load(Ordering::SeqCst)));
            let vbv = ENC_VBV_TENTHS.load(Ordering::SeqCst);
            if vbv > 0 {
                set_codec(c, &CODECAPI_AVEncCommonBufferSize, VARIANT::from(((bps as u64) * vbv as u64 / 10).min(u32::MAX as u64 / 2) as u32 / 8));
            }
            let qvs = ENC_QVS.load(Ordering::SeqCst);
            if qvs <= 100 {
                set_codec(c, &CODECAPI_AVEncCommonQualityVsSpeed, VARIANT::from(qvs));
            }
            set_codec(c, &CODECAPI_AVEncMPVDefaultBPictureCount, VARIANT::from(0u32));
            // CAVLC: the receive-side normaliser (h264ReceiverView.ts) needs it, and Constrained Baseline has no CABAC anyway.
            set_codec(c, &CODECAPI_AVEncH264CABACEnable, VARIANT::from(false));
            // Key frames on request only (a PLI, a new viewer): a long GOP keeps quality steady on a still screen.
            if !set_codec(c, &CODECAPI_AVEncMPVGOPSize, VARIANT::from(0xFFFFu32)) {
                set_codec(c, &CODECAPI_AVEncMPVGOPSize, VARIANT::from(fps.saturating_mul(10)));
            }
        }

        let out = MFCreateMediaType().map_err(|e| step(e, "open_one#7"))?;
        out.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(|e| step(e, "open_one#8"))?;
        out.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264).map_err(|e| step(e, "open_one#9"))?;
        out.SetUINT32(&MF_MT_AVG_BITRATE, bps).map_err(|e| step(e, "open_one#10"))?;
        out.SetUINT64(&MF_MT_FRAME_SIZE, pack(w, h)).map_err(|e| step(e, "open_one#11"))?;
        out.SetUINT64(&MF_MT_FRAME_RATE, pack(fps, 1)).map_err(|e| step(e, "open_one#12"))?;
        out.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack(1, 1)).map_err(|e| step(e, "open_one#13"))?;
        out.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32).map_err(|e| step(e, "open_one#14"))?;
        if out.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_ConstrainedBase.0 as u32).is_ok() && tf.SetOutputType(0, &out, 0).is_ok() {
        } else {
            out.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Base.0 as u32).map_err(|e| step(e, "open_one#15"))?;
            tf.SetOutputType(0, &out, 0).map_err(|e| step(e, "open_one#16"))?;
        }

        // The encoder's own NV12 input type, sized.
        let mut set_in = false;
        for i in 0..32 {
            let Ok(t) = tf.GetInputAvailableType(0, i) else { break };
            if t.GetGUID(&MF_MT_SUBTYPE).ok() != Some(MFVideoFormat_NV12) {
                continue;
            }
            t.SetUINT64(&MF_MT_FRAME_SIZE, pack(w, h)).map_err(|e| step(e, "open_one#17"))?;
            t.SetUINT64(&MF_MT_FRAME_RATE, pack(fps, 1)).map_err(|e| step(e, "open_one#18"))?;
            if tf.SetInputType(0, &t, 0).is_ok() {
                set_in = true;
                break;
            }
        }
        if !set_in {
            let t = MFCreateMediaType().map_err(|e| step(e, "open_one#19"))?;
            t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(|e| step(e, "open_one#20"))?;
            t.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12).map_err(|e| step(e, "open_one#21"))?;
            t.SetUINT64(&MF_MT_FRAME_SIZE, pack(w, h)).map_err(|e| step(e, "open_one#22"))?;
            t.SetUINT64(&MF_MT_FRAME_RATE, pack(fps, 1)).map_err(|e| step(e, "open_one#23"))?;
            t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32).map_err(|e| step(e, "open_one#24"))?;
            tf.SetInputType(0, &t, 0).map_err(|e| step(e, "open_one#25"))?;
        }

        let seq = tf.GetOutputCurrentType(0).ok().and_then(|t| {
            let mut n = 0u32;
            if t.GetBlobSize(&MF_MT_MPEG_SEQUENCE_HEADER).map(|s| n = s).is_err() || n == 0 {
                return None;
            }
            let mut b = vec![0u8; n as usize];
            t.GetBlob(&MF_MT_MPEG_SEQUENCE_HEADER, &mut b, None).ok()?;
            sequence_header_to_annexb(&b)
        });

        let info = tf.GetOutputStreamInfo(0).map_err(|e| step(e, "open_one#26"))?;
        let provides_samples = info.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 as u32 | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES.0 as u32) != 0;
        let gen: IMFMediaEventGenerator = tf.cast().map_err(|e| step(e, "open_one#27"))?;
        tf.ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0).map_err(|e| step(e, "open_one#28"))?;
        tf.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0).map_err(|e| step(e, "open_one#29"))?;
        tf.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0).map_err(|e| step(e, "open_one#30"))?;
        Ok(Mft { tf, codec, _mgr: mgr, gen, provides_samples, out_cb: info.cbSize.max(1 << 20), seq })
    }

    impl LaneEncoder {
        /// Opens the encoder (on its own thread, where it lives) and the texture pool; Err = this device has no
        /// usable hardware encoder at this size. `owner` is the capture method it belongs to: once that is retired, this encoder stops by
        /// itself and says nothing more to the session (the method that replaced it has its own).
        pub fn new(dev: &ID3D11Device, w: u32, h: u32, layer: Layer, shared: Arc<Shared>, low: Option<LowReq>, owner: Arc<crate::capture_guard::Health>) -> Result<Self, String> {
            let mut tex = Vec::with_capacity(POOL);
            for _ in 0..POOL {
                tex.push(SendTex(nv12_tex(dev, w, h).map_err(|e| format!("pool texture: {e}"))?));
            }
            let slots = Arc::new(Mutex::new(vec![Slot::default(); POOL]));
            let (tx, rx) = channel::<Msg>();
            let (ready_tx, ready_rx) = channel::<Result<(String, bool), String>>();
            let dev2 = SendDev(dev.clone());
            let tex2: Vec<SendTex> = tex.iter().map(|t| SendTex(t.0.clone())).collect();
            let tex_res: Vec<SendTex> = tex.iter().map(|t| SendTex(t.0.clone())).collect();
            let (slots2, tx2) = (slots.clone(), tx.clone());
            let step = Arc::new(Mutex::new("start"));
            let step2 = step.clone();
            let thread = std::thread::Builder::new()
                .name(if layer == Layer::Full { "cl-share-encode".into() } else { "cl-share-encode-low".into() })
                .spawn(move || {
                    let dev = dev2;
                    above_normal_thread();
                    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
                    OPEN_STEP.with(|s| *s.borrow_mut() = Some(step2));
                    note_open_step("adapter");
                    let fps = match low {
                        Some(l) => l.fps,
                        None => shared.fps.load(Ordering::SeqCst),
                    }
                    .clamp(1, 240);
                    let bps = match low {
                        Some(l) => l.bps,
                        None => shared.bps.load(Ordering::SeqCst),
                    };
                    let res: Vec<ID3D11Texture2D> = tex_res.iter().map(|t| t.0.clone()).collect();
                    let (mut ladder, _) = ladder_for(&dev.0);
                    let quiet = layer != Layer::Full;
                    let (be, name) = match open_walk(&mut ladder, &shared, quiet, &dev.0, &res, w, h, fps, bps) {
                        Ok(v) => v,
                        Err(e) => {
                            let _ = ready_tx.send(Err(e));
                            return;
                        }
                    };
                    let _ = ready_tx.send(Ok((name, matches!(be, Be::Nv(_)))));
                    let gen = Arc::new(AtomicU32::new(0));
                    let mut be = be;
                    let mut bps = bps;
                    loop {
                        let ended = match be {
                            Be::Mf(m) => run(m, &tex2, &slots2, &rx, &tx2, &shared, &owner, layer, fps, bps, low, &gen, ladder.current()),
                            Be::Nv(n) => run_nv(n, &slots2, &rx, &shared, &owner, layer, bps, &gen, ladder.current()),
                        };
                        match ended {
                            RunEnd::Done => break,
                            RunEnd::Recoverable(why) => {
                                // The ladder decides (share_ladder.rs): a stalled encoder is restarted in place (twice a minute),
                                // then the share moves down a rung (NVENC -> Media Foundation -> the page's own path) with a message
                                // to the sender; a share is never left running on an encoder that sends nothing.
                                crate::hlog!("native share: {layer:?} encoder failed ({why}) on rung {}", ladder.current().as_str());
                                if shared.dead.load(Ordering::SeqCst) || owner.retired() {
                                    break;
                                }
                                use crate::share_ladder::{Decision, Why};
                                let w_why = why_of(&why);
                                let d = ladder.fail(w_why, &why, &mut ladder_mem(), wall_ms());
                                if !quiet {
                                    let notice = if let Decision::Fall { notice, .. } = &d { *notice } else { None };
                                    shared.ladder_event(ladder.report(&faults(), None), notice);
                                }
                                {
                                    let mut s = slots2.lock().unwrap();
                                    for x in s.iter_mut() {
                                        *x = Slot::default();
                                    }
                                }
                                let mut stop = false;
                                while let Ok(m) = rx.try_recv() {
                                    stop |= matches!(m, Msg::Stop);
                                }
                                if stop {
                                    break;
                                }
                                if layer == Layer::Full {
                                    bps = shared.bps.load(Ordering::SeqCst);
                                }
                                match d {
                                    Decision::End { reason } => {
                                        fatal(&shared, &owner, layer, &format!("{reason}:{why}"));
                                        break;
                                    }
                                    // A lost D3D device takes the capture lane's textures with it: only the page can rebuild the share.
                                    Decision::Restart { .. } if w_why == Why::DeviceLost => {
                                        if !quiet {
                                            shared.ladder_event(ladder.report(&faults(), None), Some(crate::share_ladder::Notice::EncoderStopped));
                                        }
                                        fatal(&shared, &owner, layer, &format!("device_lost:{why}"));
                                        break;
                                    }
                                    Decision::Restart { .. } | Decision::Fall { .. } => {}
                                }
                                match open_walk(&mut ladder, &shared, quiet, &dev.0, &res, w, h, fps, bps) {
                                    Ok((b, _)) => be = b,
                                    Err(e) => {
                                        fatal(&shared, &owner, layer, &format!("reopen:{e}"));
                                        break;
                                    }
                                }
                                shared.event(json!({ "event": "encoder_restart", "reason": why, "layer": format!("{layer:?}"), "n": ladder.restarts_total, "rung": ladder.current().as_str() }));
                            }
                        }
                    }
                })
                .map_err(|e| e.to_string())?;
            let name = match ready_rx.recv_timeout(Duration::from_secs(10)) {
                Ok(Ok(n)) => n,
                Ok(Err(e)) => {
                    let _ = thread.join();
                    return Err(e);
                }
                Err(_) => {
                    // The thread may still come back: this is waiting for it then, and it goes again without encoding anything.
                    let _ = tx.send(Msg::Stop);
                    return Err(format!("encoder_open_timeout:{}", step.lock().unwrap()));
                }
            };
            let (name, nvenc) = name;
            Ok(LaneEncoder { tex, slots, tx, thread: Some(thread), w, h, layer, name, nvenc })
        }

        /// A free pool texture to write the next picture into (None = the encoder is behind: drop this picture).
        pub fn free_slot(&self) -> Option<(usize, &ID3D11Texture2D)> {
            let s = self.slots.lock().unwrap();
            // Prefer a slot that is not the pending one, so the pending picture is replaced only by a newer one.
            let i = (0..POOL).find(|&i| s[i].free())?;
            Some((i, &self.tex[i].0))
        }

        /// The picture in `slot` is written (the GPU copy is queued on the same device, so it is ordered before the
        /// encoder reads it): hand it to the encoder.
        pub fn submit(&self, slot: usize, capture_us: u64) -> bool {
            {
                let mut s = self.slots.lock().unwrap();
                s[slot].pending = true;
            }
            self.tx.send(Msg::Frame { slot, capture_us }).is_ok()
        }

        pub fn alive(&self) -> bool {
            self.thread.as_ref().is_some_and(|t| !t.is_finished())
        }
    }

    enum RunEnd {
        Done,
        Recoverable(String),
    }

    fn fatal(shared: &Shared, owner: &crate::capture_guard::Health, layer: Layer, f: &str) {
        crate::hlog!("native share: {layer:?} encoder failed ({f})");
        owner.while_live(|| {
            if layer == Layer::Full {
                shared.end(&format!("encoder_error:{}", f.chars().take(80).collect::<String>()));
            } else {
                shared.low_failed("encode_error", f);
            }
        });
    }

    #[allow(clippy::too_many_arguments)]
    fn run(mft: Mft, tex: &[SendTex], slots: &Arc<Mutex<Vec<Slot>>>, rx: &Receiver<Msg>, tx: &Sender<Msg>, shared: &Arc<Shared>, owner: &crate::capture_guard::Health, layer: Layer, fps: u32, mut bps: u32, low: Option<LowReq>, gen: &Arc<AtomicU32>, rung: crate::share_ladder::Rung) -> RunEnd {
        let my_gen = gen.fetch_add(1, Ordering::SeqCst) + 1;
        // The event pump: GetEvent blocks, so it runs on its own thread and forwards into our channel.
        struct SendGen(IMFMediaEventGenerator);
        unsafe impl Send for SendGen {}
        let pump = {
            let g = SendGen(mft.gen.clone());
            let tx = tx.clone();
            let gen = gen.clone();
            std::thread::Builder::new().name("cl-share-encode-events".into()).spawn(move || {
                let g = g;
                let tx = move |m: Msg| if gen.load(Ordering::SeqCst) == my_gen { tx.send(m).map_err(|_| ()) } else { Err(()) };
                above_normal_thread();
                let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
                loop {
                    let ev = match unsafe { g.0.GetEvent(MF_EVENT_FLAG_NONE) } {
                        Ok(e) => e,
                        Err(e) => {
                            let _ = tx(Msg::PumpErr(e.code()));
                            return;
                        }
                    };
                    let t = unsafe { ev.GetType() }.unwrap_or(0);
                    let st = unsafe { ev.GetStatus() }.unwrap_or(windows::core::HRESULT(0));
                    let m = if st.is_err() {
                        Msg::PumpErr(st)
                    } else if t == METransformNeedInput.0 as u32 {
                        Msg::Need
                    } else if t == METransformHaveOutput.0 as u32 {
                        Msg::Have
                    } else {
                        continue;
                    };
                    if tx(m).is_err() {
                        return;
                    }
                }
            })
        };
        let low_flag = if layer == Layer::Low { FLAG_LOW } else { 0 };
        let frame_100ns = 10_000_000i64 / fps.max(1) as i64;
        let mut need = 0u32;
        let mut pending: Option<(usize, u64)> = None; // newest picture not yet given to the encoder
        let mut last: Option<usize> = None; // the newest picture given (re-encoded while the source is still)
        let mut inflight: VecDeque<(usize, u64, Instant, bool)> = VecDeque::new();
        let mut last_input = Instant::now();
        let mut last_output = Instant::now();
        let run_start = last_output;
        // Test faults (share_ladder.rs): a frozen encoder takes input and its answers are never read, so the real stall watchdog fires.
        let mut frozen = false;
        let mut seq = mft.seq.clone();
        let mut fail: Option<String> = None;
        let mut fed = 0u64;
        let mut last_key = Instant::now() - KEY_MIN_GAP;
        let mut held = false;
        'main: loop {
            let idr_flag = if layer == Layer::Full { &shared.idr } else { &shared.low_idr };
            let wait = if held && need > 0 {
                Duration::from_millis(2)
            } else if last.is_some() && pending.is_none() {
                let due = if idr_flag.load(Ordering::SeqCst) && last_key.elapsed() >= KEY_MIN_GAP { IDR_REPEAT_AFTER } else { REPEAT_AFTER };
                due.saturating_sub(last_input.elapsed()).max(Duration::from_millis(1))
            } else {
                Duration::from_millis(250)
            };
            match rx.recv_timeout(wait) {
                Ok(Msg::Stop) | Err(RecvTimeoutError::Disconnected) => break 'main,
                Ok(Msg::Frame { slot, capture_us }) => {
                    if layer == Layer::Full {
                        shared.stats.lock().unwrap().captured();
                    }
                    let mut s = slots.lock().unwrap();
                    if let Some((old, _)) = pending.replace((slot, capture_us)) {
                        s[old].pending = false; // a newer picture replaces one the encoder never took
                        if layer == Layer::Full {
                            shared.stats.lock().unwrap().dropped();
                        }
                    }
                }
                Ok(Msg::Need) => need += 1,
                Ok(Msg::Have) if frozen => {}
                Ok(Msg::Have) => {
                    if let Err(e) = take_output(&mft, &mut seq, &mut inflight, &slots, &shared, low_flag, &mut last_output) {
                        fail = Some(format!("output: {e}"));
                        break 'main;
                    }
                }
                Ok(Msg::PumpErr(hr)) => {
                    fail = Some(format!("encoder event error {hr}"));
                    break 'main;
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
            if shared.dead.load(Ordering::SeqCst) || owner.retired() {
                break 'main;
            }
            if let Some(f) = injected(rung, run_start.elapsed()) {
                use crate::share_ladder::Fault;
                match f {
                    Fault::Stall | Fault::ZeroFrames => frozen = true,
                    other => {
                        fail = Some(format!("injected:{}", other.as_str()));
                        break 'main;
                    }
                }
            }
            // Bitrate changes (full layer: the page's controller; low layer: fixed per lighter-copy request).
            if layer == Layer::Full {
                let want = shared.bps.load(Ordering::SeqCst);
                if want != bps {
                    if let Some(c) = &mft.codec {
                        if set_codec(c, &CODECAPI_AVEncCommonMeanBitRate, VARIANT::from(want)) {
                            bps = want;
                        }
                    }
                }
            }
            // Feed: the newest picture, or (still source) the last one again - unless the page is behind or the 1 s budget is full
            // (frame-level backpressure, see FLOW_WINDOW).
            held = false;
            while need > 0 {
                let repeat_due = last.is_some() && last_input.elapsed() >= if idr_flag.load(Ordering::SeqCst) && last_key.elapsed() >= KEY_MIN_GAP { IDR_REPEAT_AFTER } else { REPEAT_AFTER };
                if layer == Layer::Full
                    && (pending.is_some() || repeat_due)
                    && !shared.may_feed(fed == 0 || (idr_flag.load(Ordering::SeqCst) && last_key.elapsed() >= KEY_MIN_GAP))
                {
                    held = true;
                    break;
                }
                let (slot, cap_us, repeat) = if let Some((s, c)) = pending.take() {
                    (s, c, false)
                } else if let Some(s) = last {
                    let due = if idr_flag.load(Ordering::SeqCst) && last_key.elapsed() >= KEY_MIN_GAP { IDR_REPEAT_AFTER } else { REPEAT_AFTER };
                    if last_input.elapsed() < due {
                        break;
                    }
                    (s, shared.now_us(), true)
                } else {
                    break;
                };
                let key = fed == 0 || (idr_flag.load(Ordering::SeqCst) && last_key.elapsed() >= KEY_MIN_GAP);
                if key {
                    idr_flag.store(false, Ordering::SeqCst);
                    last_key = Instant::now();
                }
                if key {
                    if let Some(c) = &mft.codec {
                        set_codec(c, &CODECAPI_AVEncVideoForceKeyFrame, VARIANT::from(1u32));
                    }
                }
                {
                    let mut s = slots.lock().unwrap();
                    s[slot].pending = false;
                    s[slot].inflight += 1;
                    if !repeat {
                        if let Some(l) = last.replace(slot) {
                            s[l].last = false;
                        }
                        s[slot].last = true;
                    }
                }
                if let Err(e) = unsafe { feed(&mft, &tex[slot].0, cap_us, frame_100ns) } {
                    let mut s = slots.lock().unwrap();
                    s[slot].inflight = s[slot].inflight.saturating_sub(1);
                    fail = Some(format!("input: {e}"));
                    break 'main;
                }
                fed += 1;
                need -= 1;
                last_input = Instant::now();
                inflight.push_back((slot, cap_us, Instant::now(), repeat));
            }
            if !inflight.is_empty() && last_output.elapsed() > STALL && inflight.front().is_some_and(|f| f.2.elapsed() > STALL) {
                // Never one access unit since this encoder opened = the silent never-started share; otherwise it stalled mid-share.
                fail = Some(if last_output == run_start { "never_started".into() } else { "encoder_stalled".into() });
                break 'main;
            }
            if layer == Layer::Full {
                shared.maybe_stats();
            }
        }
        let _ = low;
        gen.fetch_add(1, Ordering::SeqCst); // the pump of this run stops sending
        unsafe {
            let _ = mft.tf.ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
            let _ = mft.tf.ProcessMessage(MFT_MESSAGE_NOTIFY_END_STREAMING, 0);
            if let Ok(sd) = mft.tf.cast::<IMFShutdown>() {
                let _ = sd.Shutdown();
            }
        }
        if let Ok(p) = pump {
            // Shutdown makes GetEvent return MF_E_SHUTDOWN; an encoder without IMFShutdown is left to exit with the process.
            let deadline = Instant::now() + Duration::from_secs(2);
            while !p.is_finished() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(10));
            }
            if p.is_finished() {
                let _ = p.join();
            }
        }
        match fail {
            Some(f) if !shared.dead.load(Ordering::SeqCst) && !owner.retired() => RunEnd::Recoverable(f),
            _ => RunEnd::Done,
        }
    }

    /// The NVENC lane: the same slot protocol, stall watchdog, repeat-on-still-source and key-frame rules as `run`
    /// (the MFT loop), driven by the encoder's completion events instead of the MFT's event queue.
    #[allow(clippy::too_many_arguments)]
    fn run_nv(mut nv: crate::nvenc::NvEnc, slots: &Arc<Mutex<Vec<Slot>>>, rx: &Receiver<Msg>, shared: &Arc<Shared>, owner: &crate::capture_guard::Health, layer: Layer, mut bps: u32, _gen: &Arc<AtomicU32>, rung: crate::share_ladder::Rung) -> RunEnd {
        let low_flag = if layer == Layer::Low { FLAG_LOW } else { 0 };
        let depth = nv.depth();
        let mut pending: Option<(usize, u64)> = None;
        let mut last: Option<usize> = None;
        let mut meta: VecDeque<(usize, u64, Instant, bool)> = VecDeque::new();
        let mut last_input = Instant::now();
        let mut last_output = Instant::now();
        let run_start = last_output;
        let mut frozen = false;
        let mut seq: Option<Vec<u8>> = None;
        let mut fail: Option<String> = None;
        let mut fed = 0u64;
        let mut last_key = Instant::now() - KEY_MIN_GAP;
        // Delivered picture rate (new pictures only), measured over ~1 s windows, smoothed: the encoder's rate control is told it.
        let nominal_fps = nv.fps();
        let mut rate = FrameRate::new(nominal_fps, Instant::now());
        let mut held = false;
        let emit = |d: crate::nvenc::Done, meta: &mut VecDeque<(usize, u64, Instant, bool)>, seq: &mut Option<Vec<u8>>, last_output: &mut Instant| {
            *last_output = Instant::now();
            let (slot, cap_us, t0, repeat) = meta.pop_front().unwrap_or((usize::MAX, shared.now_us(), Instant::now(), false));
            if slot != usize::MAX {
                let mut s = slots.lock().unwrap();
                s[slot].inflight = s[slot].inflight.saturating_sub(1);
            }
            let au = d.au;
            if au.is_empty() {
                return;
            }
            let key = has_idr(&au) || d.idr;
            if key {
                if let Some(ps) = parameter_sets(&au) {
                    *seq = Some(ps);
                }
            }
            let au = if key { ensure_parameter_sets(au, seq.as_deref()) } else { au };
            let enc_ms = t0.elapsed().as_secs_f32() * 1000.0;
            {
                let mut st = shared.stats.lock().unwrap();
                if low_flag == 0 {
                    st.frame(au.len(), enc_ms, repeat);
                } else {
                    st.low_frame(au.len());
                }
            }
            if !shared.dead.load(Ordering::SeqCst) {
                shared.emit(Out::Record { flags: low_flag | if key { FLAG_KEY } else { 0 }, capture_us: cap_us, done_us: shared.now_us(), data: &au });
            }
        };
        'main: loop {
            let idr_flag = if layer == Layer::Full { &shared.idr } else { &shared.low_idr };
            let wait = if !meta.is_empty() || held {
                Duration::from_millis(if held { 2 } else { 1 })
            } else if last.is_some() && pending.is_none() {
                let due = if idr_flag.load(Ordering::SeqCst) && last_key.elapsed() >= KEY_MIN_GAP { IDR_REPEAT_AFTER } else { REPEAT_AFTER };
                due.saturating_sub(last_input.elapsed()).max(Duration::from_millis(1))
            } else {
                Duration::from_millis(250)
            };
            match rx.recv_timeout(wait) {
                Ok(Msg::Stop) | Err(RecvTimeoutError::Disconnected) => break 'main,
                Ok(Msg::Frame { slot, capture_us }) => {
                    if layer == Layer::Full {
                        shared.stats.lock().unwrap().captured();
                    }
                    let mut s = slots.lock().unwrap();
                    if let Some((old, _)) = pending.replace((slot, capture_us)) {
                        s[old].pending = false; // a newer picture replaces one the encoder never took
                        if layer == Layer::Full {
                            shared.stats.lock().unwrap().dropped();
                        }
                    }
                }
                Ok(_) | Err(RecvTimeoutError::Timeout) => {}
            }
            if shared.dead.load(Ordering::SeqCst) || owner.retired() {
                break 'main;
            }
            if let Some(f) = injected(rung, run_start.elapsed()) {
                use crate::share_ladder::Fault;
                match f {
                    Fault::Stall | Fault::ZeroFrames => frozen = true,
                    other => {
                        fail = Some(format!("injected:{}", other.as_str()));
                        break 'main;
                    }
                }
            }
            if layer == Layer::Full {
                let want = shared.bps.load(Ordering::SeqCst);
                if want != bps {
                    match nv.set_bitrate(want) {
                        Ok(()) => bps = want,
                        Err(e) => crate::hlog!("native share: NVENC rate change refused ({e})"),
                    }
                }
            }
            // Finished pictures first (never waits long: the next one may already be queued behind it).
            while !meta.is_empty() && !frozen {
                match nv.next_output(if meta.len() >= depth { 4 } else { 0 }) {
                    Ok(Some(d)) => emit(d, &mut meta, &mut seq, &mut last_output),
                    Ok(None) => break,
                    Err(e) => {
                        fail = Some(format!("output: {e}"));
                        break 'main;
                    }
                }
            }
            // Feed: the newest picture, or (still source) the last one again - unless the page is behind or the 1 s budget is full
            // (frame-level backpressure: the picture waits and a newer capture replaces it; nothing already encoded is lost).
            let repeat_due = last.is_some() && last_input.elapsed() >= if idr_flag.load(Ordering::SeqCst) && last_key.elapsed() >= KEY_MIN_GAP { IDR_REPEAT_AFTER } else { REPEAT_AFTER };
            held = layer == Layer::Full
                && meta.len() < depth
                && (pending.is_some() || repeat_due)
                && !shared.may_feed(fed == 0 || (idr_flag.load(Ordering::SeqCst) && last_key.elapsed() >= KEY_MIN_GAP));
            if meta.len() < depth && !held {
                let pick = if let Some((s, c)) = pending.take() {
                    Some((s, c, false))
                } else if let Some(s) = last {
                    let due = if idr_flag.load(Ordering::SeqCst) && last_key.elapsed() >= KEY_MIN_GAP { IDR_REPEAT_AFTER } else { REPEAT_AFTER };
                    if last_input.elapsed() >= due {
                        Some((s, shared.now_us(), true))
                    } else {
                        None
                    }
                } else {
                    None
                };
                if let Some((slot, cap_us, repeat)) = pick {
                    let want_key = idr_flag.load(Ordering::SeqCst) && last_key.elapsed() >= KEY_MIN_GAP;
                    let mut key = fed == 0 || want_key;
                    if want_key && fed > 0 && nv.wants_refresh_instead_of_idr() {
                        nv.request_refresh();
                        key = false;
                        idr_flag.store(false, Ordering::SeqCst);
                        last_key = Instant::now();
                    }
                    if key {
                        idr_flag.store(false, Ordering::SeqCst);
                        last_key = Instant::now();
                    }
                    {
                        let mut s = slots.lock().unwrap();
                        s[slot].pending = false;
                        s[slot].inflight += 1;
                        if !repeat {
                            if let Some(l) = last.replace(slot) {
                                s[l].last = false;
                            }
                            s[slot].last = true;
                        }
                    }
                    if let Some(fps) = if repeat { None } else { rate.new_picture(Instant::now()) } {
                        if let Err(e) = nv.set_fps(fps) {
                            crate::hlog!("native share: NVENC frame-rate change refused ({e})");
                        }
                    }
                    if let Err(e) = nv.encode(slot, key, cap_us) {
                        let mut s = slots.lock().unwrap();
                        s[slot].inflight = s[slot].inflight.saturating_sub(1);
                        fail = Some(format!("input: {e}"));
                        break 'main;
                    }
                    fed += 1;
                    last_input = Instant::now();
                    meta.push_back((slot, cap_us, Instant::now(), repeat));
                    // An idle encoder answers within a few ms: take the picture now instead of at the next wake-up.
                    if let Some(d) = if frozen { None } else { nv.next_output(0).ok().flatten() } {
                        emit(d, &mut meta, &mut seq, &mut last_output);
                    }
                }
            }
            if !meta.is_empty() && last_output.elapsed() > STALL && meta.front().is_some_and(|f| f.2.elapsed() > STALL) {
                fail = Some(if last_output == run_start { "never_started".into() } else { "encoder_stalled".into() });
                break 'main;
            }
            if let Some(want) = rate.tick(Instant::now()) {
                if want.abs_diff(nv.fps()) >= (nv.fps() / 16).max(2) {
                    if let Err(e) = nv.set_fps(want) {
                        crate::hlog!("native share: NVENC frame-rate change refused ({e})");
                    }
                }
            }
            if layer == Layer::Full {
                shared.maybe_stats();
            }
        }
        drop(nv);
        match fail {
            Some(f) if !shared.dead.load(Ordering::SeqCst) && !owner.retired() => RunEnd::Recoverable(f),
            _ => RunEnd::Done,
        }
    }

    unsafe fn feed(mft: &Mft, tex: &ID3D11Texture2D, cap_us: u64, dur_100ns: i64) -> windows::core::Result<()> {
        let buf = MFCreateDXGISurfaceBuffer(&ID3D11Texture2D::IID, tex, 0, false)?;
        if let Ok(b2) = buf.cast::<IMF2DBuffer>() {
            if let Ok(n) = b2.GetContiguousLength() {
                buf.SetCurrentLength(n)?;
            }
        }
        let sample = MFCreateSample()?;
        sample.AddBuffer(&buf)?;
        sample.SetSampleTime(cap_us as i64 * 10)?;
        sample.SetSampleDuration(dur_100ns)?;
        mft.tf.ProcessInput(0, &sample, 0)
    }

    fn take_output(mft: &Mft, seq: &mut Option<Vec<u8>>, inflight: &mut VecDeque<(usize, u64, Instant, bool)>, slots: &Mutex<Vec<Slot>>, shared: &Shared, low_flag: u8, last_output: &mut Instant) -> windows::core::Result<()> {
        unsafe {
            let own = if mft.provides_samples {
                None
            } else {
                let s = MFCreateSample()?;
                s.AddBuffer(&MFCreateMemoryBuffer(mft.out_cb)?)?;
                Some(s)
            };
            let mut ob = [MFT_OUTPUT_DATA_BUFFER { dwStreamID: 0, pSample: std::mem::ManuallyDrop::new(own), dwStatus: 0, pEvents: std::mem::ManuallyDrop::new(None) }];
            let mut status = 0u32;
            let r = mft.tf.ProcessOutput(0, &mut ob, &mut status);
            let sample = std::mem::ManuallyDrop::take(&mut ob[0].pSample);
            let _events = std::mem::ManuallyDrop::take(&mut ob[0].pEvents);
            match r {
                Ok(()) => {}
                Err(e) if e.code() == MF_E_TRANSFORM_STREAM_CHANGE => {
                    // Re-take the encoder's own output type (its sequence header may have changed with it).
                    if let Ok(t) = mft.tf.GetOutputAvailableType(0, 0) {
                        mft.tf.SetOutputType(0, &t, 0)?;
                    }
                    return Ok(());
                }
                Err(e) if e.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => return Ok(()),
                Err(e) => return Err(e),
            }
            let Some(sample) = sample else { return Ok(()) };
            let buf = sample.ConvertToContiguousBuffer()?;
            let mut p: *mut u8 = std::ptr::null_mut();
            let mut len = 0u32;
            buf.Lock(&mut p, None, Some(&mut len))?;
            let au = std::slice::from_raw_parts(p, len as usize).to_vec();
            let _ = buf.Unlock();
            *last_output = Instant::now();
            let (slot, cap_us, t0, repeat) = inflight.pop_front().unwrap_or((usize::MAX, shared.now_us(), Instant::now(), false));
            if slot != usize::MAX {
                let mut s = slots.lock().unwrap();
                s[slot].inflight = s[slot].inflight.saturating_sub(1);
            }
            if au.is_empty() {
                return Ok(());
            }
            // The bytes decide (the CleanPoint attribute is not set by every encoder): an IDR slice = a key frame.
            let key = has_idr(&au);
            if key {
                if let Some(ps) = parameter_sets(&au) {
                    *seq = Some(ps);
                }
            }
            let au = if key { ensure_parameter_sets(au, seq.as_deref()) } else { au };
            let enc_ms = t0.elapsed().as_secs_f32() * 1000.0;
            {
                let mut st = shared.stats.lock().unwrap();
                if low_flag == 0 {
                    st.frame(au.len(), enc_ms, repeat);
                } else {
                    st.low_frame(au.len());
                }
            }
            if !shared.dead.load(Ordering::SeqCst) {
                shared.emit(Out::Record { flags: low_flag | if key { FLAG_KEY } else { 0 }, capture_us: cap_us, done_us: shared.now_us(), data: &au });
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod frame_rate_tests {
    use super::*;

    /// Feed `fps` new pictures a second for `secs`, returning every rate told to the encoder.
    fn feed(r: &mut FrameRate, t: &mut Instant, fps: u32, secs: u32) -> Vec<u32> {
        let mut told = vec![];
        for _ in 0..fps * secs {
            *t += Duration::from_secs(1) / fps;
            told.extend(r.new_picture(*t));
            told.extend(r.tick(*t));
        }
        told
    }

    #[test]
    fn motion_after_a_still_screen_is_budgeted_at_the_nominal_rate_at_once() {
        let mut t = Instant::now();
        let mut r = FrameRate::new(120, t);
        feed(&mut r, &mut t, 120, 3);
        for _ in 0..20 {
            t += REPEAT_AFTER;
            r.tick(t);
        }
        assert!(r.eff < 45.0, "a still screen lowers the rate: {}", r.eff);
        t += REPEAT_AFTER;
        assert_eq!(r.new_picture(t), Some(120), "told before the first moving picture is encoded");
        assert!(feed(&mut r, &mut t, 120, 3).iter().all(|&f| f >= 119));
    }

    #[test]
    fn a_slower_source_still_gets_its_bits_and_speeds_back_up_within_a_second() {
        let mut t = Instant::now();
        let mut r = FrameRate::new(120, t);
        let told = feed(&mut r, &mut t, 60, 6);
        assert!(told.last().is_some_and(|&f| (59..=63).contains(&f)), "{told:?}");
        let told = feed(&mut r, &mut t, 120, 2);
        assert!(told.last().is_some_and(|&f| f >= 119), "{told:?}");
    }
}

#[cfg(test)]
mod peak_tests {
    use super::*;

    /// Peak bits in any 1 s window of (t_us, bytes) sends: the owner's measure.
    fn peak(sent: &[(u64, usize)]) -> u64 {
        let mut best = 0u64;
        for (i, &(t, _)) in sent.iter().enumerate() {
            let sum: u64 = sent.iter().skip(i).take_while(|(t2, _)| *t2 - t < 1_000_000).map(|&(_, b)| b as u64 * 8).sum();
            best = best.max(sum);
        }
        best
    }

    /// A hostile encoder: 120 fps of small frames with a 600 KB key frame every 250 ms, far more than 20 Mbps in total. Whatever the
    /// limiter lets through must never exceed the cap in ANY 1 s window.
    #[test]
    fn limiter_never_lets_a_second_exceed_the_cap() {
        let mut l = PeakLimiter::new(HARD_CAP_BPS);
        let mut sent = vec![];
        let mut t = 0u64;
        for n in 0..(120 * 20) {
            let bytes = if n % 30 == 0 { 600_000 } else { 40_000 };
            if l.admit(t, bytes) { sent.push((t, bytes)); }
            t += 8_333;
        }
        assert!(l.drops > 0, "the hostile stream must have been limited");
        assert!(peak(&sent) <= HARD_CAP_BPS as u64, "peak {} bps", peak(&sent));
    }

    /// A well-behaved stream at the encoder's own target (with a key frame burst) is never touched.
    #[test]
    fn limiter_passes_a_stream_at_the_encoder_target() {
        let mut l = PeakLimiter::new(HARD_CAP_BPS);
        let per_frame = (ENC_TARGET_MAX_BPS as usize / 8 / 90) * 9 / 10;   // 90 fps at 90 % of the encoder target
        let mut t = 0u64;
        let mut sent = vec![];
        for n in 0..(90 * 20) {
            let bytes = if n % 90 == 0 { 150_000 } else { per_frame };
            assert!(l.admit(t, bytes), "dropped frame {n}");
            sent.push((t, bytes));
            t += 11_111;
        }
        assert_eq!(l.drops, 0);
        assert!(peak(&sent) <= HARD_CAP_BPS as u64);
    }

    #[test]
    fn encoder_target_plus_vbv_fits_the_cap_and_requests_are_clamped() {
        assert!((ENC_TARGET_MAX_BPS as u64) * 125 / 100 <= HARD_CAP_BPS as u64);
        assert_eq!(clamp_bps(1e12), Some(PLUS_HARD_CAP_BPS));
        assert_eq!(MAX_BPS, PLUS_HARD_CAP_BPS);
        assert_eq!(session_cap_bps(None), HARD_CAP_BPS);
        assert_eq!(session_cap_bps(Some(1e12)), PLUS_HARD_CAP_BPS);
        assert_eq!(session_cap_bps(Some(1.0)), HARD_CAP_BPS);
        // A session without the Ultra cap still holds a high ask to the 20 Mbps target.
        let plain = Shared::new(90, 25_000_000, Box::new(|_| {}));
        plain.apply(Cmd::Bitrate(MAX_BPS));
        assert_eq!(plain.bps.load(Ordering::SeqCst), ENC_TARGET_MAX_BPS);
        let plus = Shared::with_cap(90, 25_000_000, PLUS_HARD_CAP_BPS, Box::new(|_| {}));
        assert_eq!(plus.bps.load(Ordering::SeqCst), enc_target_max(PLUS_HARD_CAP_BPS));
    }

    /// End to end through Shared::emit: a flood of full-layer records reaches the sink at no more than the cap per second, the lighter
    /// copy is not counted against it, and a refused unit asks for a refresh.
    #[test]
    fn shared_emit_enforces_the_cap_on_the_full_layer() {
        let got = std::sync::Arc::new(Mutex::new(0usize));
        let g2 = got.clone();
        let sh = Shared::new(90, 20_000_000, Box::new(move |o| { if let Out::Record { data, .. } = o { *g2.lock().unwrap() += data.len(); } }));
        let big = vec![0u8; 200_000];
        for _ in 0..40 { sh.emit(Out::Record { flags: 0, capture_us: 0, done_us: 0, data: &big }); }   // 8 MB in well under a second
        assert!(*got.lock().unwrap() as u64 * 8 <= HARD_CAP_BPS as u64, "passed {} bytes", got.lock().unwrap());
        assert!(sh.idr.load(Ordering::SeqCst), "a refused unit asks for a refresh");
        let before = *got.lock().unwrap();
        sh.emit(Out::Record { flags: FLAG_LOW, capture_us: 0, done_us: 0, data: &big });
        assert_eq!(*got.lock().unwrap(), before + big.len(), "the lighter copy is not in the full layer's budget");
    }

    /// A refused unit is replaced by a GAP marker (so the page resyncs) instead of vanishing silently (a corrupt picture until the key frame).
    #[test]
    fn a_refused_unit_becomes_a_gap_marker() {
        let flags = std::sync::Arc::new(Mutex::new(vec![]));
        let f2 = flags.clone();
        let sh = Shared::new(90, 20_000_000, Box::new(move |o| { if let Out::Record { flags, .. } = o { f2.lock().unwrap().push(flags); } }));
        let big = vec![0u8; 2_000_000];
        sh.emit(Out::Record { flags: FLAG_KEY, capture_us: 0, done_us: 1, data: &big });
        sh.emit(Out::Record { flags: 0, capture_us: 0, done_us: 2, data: &big });
        assert_eq!(*flags.lock().unwrap(), vec![FLAG_KEY, FLAG_GAP]);
    }

    /// Backpressure: off until the first ack; then at most FLOW_WINDOW units unacknowledged; an ack frees the window; lost units are
    /// forgotten after FLOW_RESET so the encoder never waits forever.
    #[test]
    fn flow_window_holds_new_pictures_until_the_page_catches_up() {
        let sh = Shared::new(90, 20_000_000, Box::new(|_| {}));
        *sh.flow.lock().unwrap() = Flow::new(FLOW_WINDOW);   // opt-in (CL_SHARE_FLOW_WINDOW); off by default
        let small = vec![0u8; 1000];
        for t in 1..=20u64 { sh.emit(Out::Record { flags: 0, capture_us: 0, done_us: t, data: &small }); }
        assert!(sh.may_feed(false), "an older page that never acks is never held");
        sh.apply(Cmd::Ack(20));
        for t in 21..=(20 + FLOW_WINDOW as u64) { assert!(sh.may_feed(false)); sh.emit(Out::Record { flags: 0, capture_us: 0, done_us: t, data: &small }); }
        assert!(!sh.may_feed(false), "a full window holds the next picture");
        sh.apply(Cmd::Ack(21));
        assert!(sh.may_feed(false), "one ack frees one place");
        sh.emit(Out::Record { flags: 0, capture_us: 0, done_us: 100, data: &small });
        assert!(!sh.may_feed(false));
        sh.apply(Cmd::Ack(100));
        assert!(sh.may_feed(false), "an ack past units that never arrived forgets them too");
        // a key frame is held while the 1 s budget has no room for it, and goes once the window slides
        let mut f = Flow::new(6);
        f.ack(0);
        f.sent(1, 10, true);
        assert_eq!(f.out.len(), 1);
        let mut w = Flow::new(3);
        w.ack(0);
        for t in 1..=3 { w.sent(t, 10, false); }
        assert!(!w.open());
        w.last_progress = Instant::now() - FLOW_RESET - Duration::from_millis(10);
        assert!(w.open(), "lost units are forgotten after FLOW_RESET");
        assert_eq!(w.resets, 1);
    }

    #[test]
    fn may_feed_holds_a_key_frame_the_budget_cannot_carry() {
        let sh = Shared::new(90, 20_000_000, Box::new(|_| {}));
        let key = vec![0u8; 400_000];   // 3.2 Mbit
        let delta = vec![0u8; 20_000];
        sh.emit(Out::Record { flags: FLAG_KEY, capture_us: 0, done_us: 1, data: &key });
        for t in 0..90u64 { sh.emit(Out::Record { flags: 0, capture_us: 0, done_us: 2 + t, data: &delta }); }   // 3.2 + 14.4 = 17.6 Mbit
        assert!(sh.may_feed(false), "a delta still fits");
        assert!(!sh.may_feed(true), "a key frame would break the cap: held until the window slides");
        assert_eq!(sh.limiter_drops(), 0);
    }

    /// Off by default (0.2.5-110: backpressure carried ~22 fps on the owner's PC): a page's acks never hold a picture unless opted in.
    #[test]
    fn backpressure_is_off_by_default() {
        if std::env::var("CL_SHARE_FLOW_WINDOW").is_ok() { return; }
        let sh = Shared::new(90, 20_000_000, Box::new(|_| {}));
        let small = vec![0u8; 1000];
        sh.apply(Cmd::Ack(1));
        for t in 2..=40u64 { sh.emit(Out::Record { flags: 0, capture_us: 0, done_us: t, data: &small }); }
        assert!(sh.may_feed(false));
    }
    #[test]
    fn flow_window_zero_is_a_kill_switch() {
        let mut f = Flow::new(0);
        assert!(!f.allowed);
        f.ack(5);
        for i in 0..40 { f.sent(i, 1000, false); }
        assert!(!f.on);
        assert!(f.open(), "a disabled flow never holds a picture");
    }
    #[test]
    fn ack_command_parses() {
        assert!(matches!(parse_cmd(&json!({"cmd": "ack", "t": 12345})), Some(Cmd::Ack(12345))));
        assert!(parse_cmd(&json!({"cmd": "ack", "t": -1})).is_none());
        assert!(parse_cmd(&json!({"cmd": "ack"})).is_none());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_layout_matches_the_page_parser() {
        let h = au_header(0x0102_0304, FLAG_KEY | FLAG_LOW, 0x1122_3344_5566_7788, 9);
        assert_eq!(&h[0..4], &[4, 3, 2, 1]);
        assert_eq!(h[4], 3);
        assert_eq!(&h[5..8], &[0, 0, 0]);
        assert_eq!(u64::from_le_bytes(h[8..16].try_into().unwrap()), 0x1122_3344_5566_7788);
        assert_eq!(u64::from_le_bytes(h[16..24].try_into().unwrap()), 9);
    }

    #[test]
    fn ring_records_never_straddle_the_end() {
        assert_eq!(ring_place(0, 100, 1000), Some(0));
        assert_eq!(ring_place(850, 100, 1000), Some(850));
        assert_eq!(ring_place(950, 100, 1000), Some(1000)); // next lap
        assert_eq!(ring_place(1950, 100, 1000), Some(2000));
        assert_eq!(ring_place(1900, 100, 1000), Some(1900)); // exactly fits
        assert_eq!(ring_place(0, 501, 1000), None); // too big for the ring
        assert_eq!(ring_place(0, 0, 1000), None);
    }

    fn nal(t: u8, body: &[u8]) -> Vec<u8> {
        let mut v = vec![0, 0, 0, 1, t];
        v.extend_from_slice(body);
        v
    }

    #[test]
    fn nal_scan_finds_types_with_3_and_4_byte_start_codes() {
        let mut au = nal(0x67, &[1, 2]);
        au.extend_from_slice(&[0, 0, 1, 0x68, 9]);
        au.extend(nal(0x65, &[7, 7, 7]));
        assert_eq!(nal_types(&au), vec![7, 8, 5]);
        assert!(has_idr(&au));
        assert!(!has_idr(&nal(0x41, &[1])));
    }

    #[test]
    fn an_idr_without_parameter_sets_gets_the_known_ones() {
        let mut ps = nal(0x67, &[1]);
        ps.extend(nal(0x68, &[2]));
        let idr = nal(0x65, &[3, 3]);
        let fixed = ensure_parameter_sets(idr.clone(), Some(&ps));
        assert_eq!(nal_types(&fixed), vec![7, 8, 5]);
        // already complete, a P frame, or nothing known: unchanged
        let mut full = ps.clone();
        full.extend(idr.clone());
        assert_eq!(ensure_parameter_sets(full.clone(), Some(&ps)), full);
        let p = nal(0x41, &[4]);
        assert_eq!(ensure_parameter_sets(p.clone(), Some(&ps)), p);
        assert_eq!(ensure_parameter_sets(idr.clone(), None), idr);
        assert_eq!(parameter_sets(&full), Some(ps));
    }

    #[test]
    fn sequence_header_in_either_form() {
        let mut annexb = nal(0x67, &[1, 2, 3]);
        annexb.extend(nal(0x68, &[4]));
        assert_eq!(sequence_header_to_annexb(&annexb), Some(annexb.clone()));
        // avcC-style 2-byte lengths
        let blob = [0, 4, 0x67, 1, 2, 3, 0, 2, 0x68, 4];
        assert_eq!(sequence_header_to_annexb(&blob), Some(annexb));
        assert_eq!(sequence_header_to_annexb(&[0, 9, 1]), None);
    }

    #[test]
    fn commands_are_validated_and_clamped() {
        assert_eq!(parse_cmd(&json!({ "cmd": "idr" })), Some(Cmd::Idr { low: false }));
        assert_eq!(parse_cmd(&json!({ "cmd": "idr", "layer": "low" })), Some(Cmd::Idr { low: true }));
        assert_eq!(parse_cmd(&json!({ "cmd": "refresh" })), Some(Cmd::Idr { low: false }));
        assert_eq!(parse_cmd(&json!({ "cmd": "bitrate", "bps": 8_000_000 })), Some(Cmd::Bitrate(8_000_000)));
        assert_eq!(parse_cmd(&json!({ "cmd": "bitrate", "bps": 1e12 })), Some(Cmd::Bitrate(MAX_BPS)));
        assert_eq!(parse_cmd(&json!({ "cmd": "bitrate", "bps": 10 })), Some(Cmd::Bitrate(MIN_BPS)));
        assert_eq!(parse_cmd(&json!({ "cmd": "bitrate", "bps": -1 })), None);
        assert_eq!(parse_cmd(&json!({ "cmd": "bitrate" })), None);
        assert_eq!(parse_cmd(&json!({ "cmd": "preview", "on": true, "w": 512, "fps": 6 })), Some(Cmd::Preview { on: true, w: 512, fps: 6 }));
        assert_eq!(parse_cmd(&json!({ "cmd": "preview", "on": true, "w": 99999, "fps": 600 })), Some(Cmd::Preview { on: true, w: PREVIEW_MAX_W, fps: PREVIEW_MAX_FPS }));
        assert_eq!(parse_cmd(&json!({ "cmd": "preview", "on": false })), Some(Cmd::Preview { on: false, w: 0, fps: 0 }));
        assert_eq!(parse_cmd(&json!({ "cmd": "low", "on": true, "w": 1281, "h": 721, "fps": 30, "bps": 2_000_000 })), Some(Cmd::Low(Some(LowReq { w: 1280, h: 720, fps: 30, bps: 2_000_000 }))));
        assert_eq!(parse_cmd(&json!({ "cmd": "low", "on": false })), Some(Cmd::Low(None)));
        assert_eq!(parse_cmd(&json!({ "cmd": "low", "on": true, "w": 1280 })), None);
        assert_eq!(parse_cmd(&json!({ "cmd": "exec" })), None);
        assert_eq!(parse_cmd(&json!("idr")), None);
    }

    #[test]
    fn preview_payload_is_rgba_with_dimensions() {
        // 2x1 BGRA with a padded pitch of 12
        let bgra = [10, 20, 30, 0, 40, 50, 60, 0, 99, 99, 99, 99];
        let p = preview_payload(&bgra, 2, 1, 12).unwrap();
        assert_eq!(&p[0..4], &[2, 0, 1, 0]);
        assert_eq!(&p[4..], &[30, 20, 10, 255, 60, 50, 40, 255]);
        assert!(preview_payload(&bgra, 4, 1, 12).is_none()); // pitch too small
        assert!(preview_payload(&bgra, 0, 1, 12).is_none());
    }

    #[test]
    fn stats_report_once_a_second_with_p95_and_kept_drop_count() {
        let mut s = EncStats::default();
        let t0 = Instant::now();
        assert!(s.report(t0, "nvenc", 1920, 1080, false).is_none()); // starts the window
        for i in 0..60 {
            s.frame(10_000, if i == 59 { 20.0 } else { 2.0 }, i % 2 == 1);
        }
        s.dropped();
        assert!(s.report(t0 + Duration::from_millis(500), "nvenc", 1920, 1080, false).is_none());
        let v = s.report(t0 + Duration::from_secs(1), "nvenc", 1920, 1080, false).unwrap();
        assert_eq!(v["fps"], 60.0);
        assert_eq!(v["effFps"], 30.0);
        assert_eq!(v["kbps"], 4800.0);
        assert_eq!(v["encMsP95"], 2.0);
        assert_eq!(v["dropped"], 1);
        let v2 = s.report(t0 + Duration::from_secs(2), "nvenc", 1920, 1080, false).unwrap();
        assert_eq!(v2["fps"], 0.0);
        assert_eq!(v2["dropped"], 1); // a running total, like the Linux helper's
    }

    #[test]
    fn shared_applies_commands_and_latches_low_failure() {
        let got = std::sync::Arc::new(Mutex::new(Vec::<Value>::new()));
        let g2 = got.clone();
        let sh = Shared::new(60, 8_000_000, Box::new(move |o| {
            if let Out::Event(v) = o {
                g2.lock().unwrap().push(v);
            }
        }));
        sh.apply(Cmd::Bitrate(5_000_000));
        assert_eq!(sh.bps.load(Ordering::SeqCst), 5_000_000);
        sh.apply(Cmd::Idr { low: false });
        assert!(sh.idr.load(Ordering::SeqCst));
        let lr = LowReq { w: 1280, h: 720, fps: 30, bps: 2_000_000 };
        sh.apply(Cmd::Low(Some(lr)));
        assert_eq!(*sh.low.lock().unwrap(), Some(lr));
        sh.low_failed("x", "y");
        assert!(sh.low.lock().unwrap().is_none());
        sh.apply(Cmd::Low(Some(lr)));
        assert!(sh.low.lock().unwrap().is_none(), "a failed lighter copy is not retried");
        *sh.backend.lock().unwrap() = (true, "NVENC".into(), String::new());
        sh.format((2560, 1440), (1920, 1080), "nvenc", "RTX");
        sh.format((2560, 1440), (1920, 1080), "nvenc", "RTX"); // unchanged: not re-sent
        sh.end("a");
        sh.end("b");
        let ev = got.lock().unwrap();
        let kinds: Vec<&str> = ev.iter().map(|v| v["event"].as_str().unwrap()).collect();
        assert_eq!(kinds, vec!["low_failed", "format", "fatal"]);
        assert_eq!(ev[2]["reason"], "a");
        assert_eq!(ev[1]["nv"], true);
        assert_eq!(ev[1]["backend"], "NVENC");
    }
}
