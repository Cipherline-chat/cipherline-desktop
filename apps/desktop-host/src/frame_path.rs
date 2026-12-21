//! The platform-neutral half of the share frame path (the Windows half is `share.rs`).
//!
//! * [`StageRing`] — a small ring of GPU→CPU staging textures. A frame is copied into a FREE one by the
//!   GPU and read back LATER (the oldest pending, and only once the GPU is done with it), so the CPU
//!   `Map` never waits on the frame that was just submitted.
//! * [`copy_frame`] — the one readback copy: tightly packed, row-pitch aware, one `memcpy` per plane when
//!   the driver's pitch equals the row (the usual case), straight from the mapped texture into the
//!   WebView2 shared-buffer slot (no intermediate `Vec`).
//! * [`TimingRing`] — the bounded per-frame timing record behind `getScreenCaptureTiming` (Electron's
//!   `screenshare:get-capture-timing`, shape = `CaptureTiming` in electron/capture-flags.ts).

use serde_json::{json, Value};
use std::collections::VecDeque;

pub use crate::share::FMT_NV12;

// ── staging ring ─────────────────────────────────────────────────────────────

/// `cap` textures in all: some free, some holding a submitted frame in order. `T` is the texture, `M` the
/// frame's metadata. Pure bookkeeping so it is unit-tested without a GPU.
pub struct StageRing<T, M> {
    cap: usize,
    free: Vec<T>,
    pending: VecDeque<(T, M)>,
}

impl<T, M> StageRing<T, M> {
    pub fn new(cap: usize) -> Self {
        StageRing { cap: cap.max(1), free: Vec::new(), pending: VecDeque::new() }
    }
    /// Textures that exist (free + holding a frame).
    pub fn total(&self) -> usize {
        self.free.len() + self.pending.len()
    }
    /// A free texture is waiting.
    pub fn has_free(&self) -> bool {
        !self.free.is_empty()
    }
    /// A texture may still be created (the ring is not at capacity).
    pub fn can_grow(&self) -> bool {
        self.total() < self.cap
    }
    /// A free texture to copy the next frame into, if any.
    pub fn take_free(&mut self) -> Option<T> {
        self.free.pop()
    }
    /// Adds a newly created texture to the free list.
    pub fn add_free(&mut self, t: T) {
        self.free.push(t);
    }
    /// The texture now holds a submitted frame (oldest first).
    pub fn push_pending(&mut self, t: T, m: M) {
        self.pending.push_back((t, m));
    }
    pub fn oldest(&self) -> Option<&(T, M)> {
        self.pending.front()
    }
    pub fn pop_oldest(&mut self) -> Option<(T, M)> {
        self.pending.pop_front()
    }
    pub fn pending_len(&self) -> usize {
        self.pending.len()
    }
    /// A readback finished (or was abandoned): the texture is reusable.
    pub fn give_back(&mut self, t: T) {
        self.free.push(t);
    }
    /// The frame size/format changed: forget the free textures (their pixels are the wrong size). Pending
    /// frames keep their own texture and are read as they are; they are not given back afterwards.
    pub fn drop_free(&mut self) {
        self.free.clear();
    }
    /// Everything pending is dropped (a lost device): the textures go with it.
    pub fn clear(&mut self) {
        self.free.clear();
        self.pending.clear();
    }
}

// ── readback copy ────────────────────────────────────────────────────────────

/// Bytes of a mapped texture a [`copy_frame`] of `w`×`h` reads (the last row is read only up to its pixels).
pub fn src_len(pitch: usize, w: u32, h: u32, fmt: u32) -> usize {
    let (w, h) = (w as usize, h as usize);
    if fmt == FMT_NV12 {
        let rows = h + h / 2;
        pitch * (rows - 1) + w
    } else {
        pitch * (h - 1) + w * 4
    }
}

/// Bytes a tightly packed frame takes.
pub fn packed_len(w: u32, h: u32, fmt: u32) -> usize {
    let (w, h) = (w as usize, h as usize);
    if fmt == FMT_NV12 { w * h * 3 / 2 } else { w * h * 4 }
}

unsafe fn copy_plane(src: *const u8, pitch: usize, dst: *mut u8, row: usize, rows: usize) {
    if pitch == row {
        std::ptr::copy_nonoverlapping(src, dst, row * rows);
    } else {
        for y in 0..rows {
            std::ptr::copy_nonoverlapping(src.add(y * pitch), dst.add(y * row), row);
        }
    }
}

/// Copies a mapped `w`×`h` frame (rows `pitch` bytes apart; NV12: the Y plane, then the interleaved UV plane
/// right after it at the same pitch) into `dst` tightly packed. One `memcpy` per plane when `pitch` equals the
/// row length.
///
/// # Safety
/// `src` must be readable for [`src_len`] bytes and `dst` writable for [`packed_len`], not overlapping.
/// `w` and `h` must be at least 2 and, for NV12, even.
pub unsafe fn copy_frame(src: *const u8, pitch: usize, w: u32, h: u32, fmt: u32, dst: *mut u8) {
    let (wu, hu) = (w as usize, h as usize);
    if fmt == FMT_NV12 {
        copy_plane(src, pitch, dst, wu, hu);
        copy_plane(src.add(pitch * hu), pitch, dst.add(wu * hu), wu, hu / 2);
    } else {
        copy_plane(src, pitch, dst, wu * 4, hu);
    }
}

// ── capture timing ───────────────────────────────────────────────────────────

/// Newest frames kept (Electron's window tops out at 300).
pub const TIMING_KEEP: usize = 512;
pub const TIMING_DEFAULT_WINDOW: usize = 300;
pub const TIMING_MIN_WINDOW: usize = 10;

/// `validateCaptureTimingWindow`: absent (`None`) = the default 300 (an explicit null is NOT absent); otherwise an integer 10..=300, anything else
/// is refused (`None`), never coerced.
pub fn validate_timing_window(v: Option<&Value>) -> Option<usize> {
    match v {
        None => Some(TIMING_DEFAULT_WINDOW),
        Some(Value::Number(n)) => {
            let i = n.as_i64().or_else(|| n.as_f64().filter(|f| f.fract() == 0.0 && f.abs() < 1e9).map(|f| f as i64))?;
            (TIMING_MIN_WINDOW as i64..=TIMING_DEFAULT_WINDOW as i64).contains(&i).then_some(i as usize)
        }
        _ => None,
    }
}

#[derive(Debug, Clone, Copy)]
struct Poll {
    /// µs since the session started, when the capture handed us a frame.
    at_us: u64,
    /// The frame was submitted for delivery (false = dropped by the fps cap or a full ring).
    taken: bool,
    /// CPU time spent on the grab + GPU submit, ms.
    grab_ms: f32,
}

#[derive(Debug, Clone, Copy)]
struct Readback {
    /// CPU time of the readback copy into the shared buffer (Map + memcpy + Unmap), ms.
    copy_ms: f32,
    /// Capture arrival → written to the shared buffer, ms (pipeline latency; logged, not in the JSON shape).
    latency_ms: f32,
}

/// Bounded record of the newest [`TIMING_KEEP`] polls and readbacks of the live (or last) share.
#[derive(Default)]
pub struct TimingRing {
    polls: VecDeque<Poll>,
    reads: VecDeque<Readback>,
    pub requested_fps: Option<f64>,
    pub wgc_screen: Option<bool>,
}

fn push_bounded<T>(q: &mut VecDeque<T>, v: T) {
    if q.len() >= TIMING_KEEP {
        q.pop_front();
    }
    q.push_back(v);
}

fn mean1(xs: impl Iterator<Item = f64>) -> f64 {
    let (mut s, mut n) = (0.0, 0usize);
    for x in xs {
        s += x;
        n += 1;
    }
    if n == 0 { 0.0 } else { (s / n as f64 * 10.0).round() / 10.0 }
}

impl TimingRing {
    pub const fn new() -> Self {
        TimingRing { polls: VecDeque::new(), reads: VecDeque::new(), requested_fps: None, wgc_screen: None }
    }
    pub fn reset(&mut self, requested_fps: f64, wgc_screen: Option<bool>) {
        self.polls.clear();
        self.reads.clear();
        self.requested_fps = Some(requested_fps);
        self.wgc_screen = wgc_screen;
    }
    pub fn note_poll(&mut self, at_us: u64, taken: bool, grab_ms: f64) {
        push_bounded(&mut self.polls, Poll { at_us, taken, grab_ms: grab_ms as f32 });
    }
    pub fn note_readback(&mut self, copy_ms: f64, latency_ms: f64) {
        push_bounded(&mut self.reads, Readback { copy_ms: copy_ms as f32, latency_ms: latency_ms as f32 });
    }
    pub fn is_empty(&self) -> bool {
        self.polls.is_empty()
    }
    /// Mean pipeline latency of the newest `n` readbacks, ms (for the host log).
    pub fn mean_latency_ms(&self, n: usize) -> f64 {
        mean1(self.reads.iter().rev().take(n).map(|r| r.latency_ms as f64))
    }

    /// `CaptureTiming` (electron/capture-flags.ts) over the newest `window` polls; `None` below 10 polls (as
    /// `parseCaptureTimingLog`). Fields: `samples`; `captureMs` (mean grab + readback CPU time of a delivered
    /// frame); `periodMs` and `intervalMs` (mean gap between frames the capture handed over; this capture is
    /// event-driven, so the scheduled period and the measured one are the same number); `pollFps`;
    /// `unchangedRatio` (share of capture frames that were not delivered: over the fps cap, or the readback
    /// was behind); `requestedFps`; `wgcScreenAllowed`. `maxCpuPercent` is left out (unknown here, optional).
    pub fn summarize(&self, window: usize) -> Option<Value> {
        let n = self.polls.len().min(window);
        if n < TIMING_MIN_WINDOW {
            return None;
        }
        let tail: Vec<&Poll> = self.polls.iter().rev().take(n).collect(); // newest first
        let gaps: Vec<f64> = tail.windows(2).map(|w| (w[0].at_us.saturating_sub(w[1].at_us)) as f64 / 1000.0).collect();
        let period = mean1(gaps.iter().copied());
        let taken: Vec<&&Poll> = tail.iter().filter(|p| p.taken).collect();
        let grab = if taken.is_empty() { 0.0 } else { taken.iter().map(|p| p.grab_ms as f64).sum::<f64>() / taken.len() as f64 };
        let rb_n = self.reads.len().min(taken.len().max(1));
        let read = if rb_n == 0 { 0.0 } else { self.reads.iter().rev().take(rb_n).map(|r| r.copy_ms as f64).sum::<f64>() / rb_n as f64 };
        let mut o = json!({
            "samples": n,
            "captureMs": (((grab + read) * 10.0).round() / 10.0),
            "periodMs": period,
            "pollFps": if period > 0.0 { ((1000.0 / period) * 10.0).round() / 10.0 } else { 0.0 },
            "unchangedRatio": (((n - taken.len()) as f64 / n as f64) * 1000.0).round() / 1000.0,
        });
        if period > 0.0 {
            o["intervalMs"] = json!(period);
        }
        if let Some(f) = self.requested_fps {
            o["requestedFps"] = json!(f);
        }
        if let Some(b) = self.wgc_screen {
            o["wgcScreenAllowed"] = json!(b);
        }
        Some(o)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_hands_out_free_then_pends_in_order_and_recycles() {
        let mut r: StageRing<u32, &str> = StageRing::new(3);
        assert!(r.can_grow() && r.take_free().is_none());
        for t in 0..3 {
            r.add_free(t);
        }
        assert!(!r.can_grow());
        let a = r.take_free().unwrap();
        r.push_pending(a, "a");
        let b = r.take_free().unwrap();
        r.push_pending(b, "b");
        assert_eq!(r.pending_len(), 2);
        // readback reads the OLDEST, never the one just submitted
        assert_eq!(r.oldest().map(|x| x.1), Some("a"));
        let (ta, m) = r.pop_oldest().unwrap();
        assert_eq!((ta, m), (a, "a"));
        r.give_back(ta);
        assert_eq!(r.oldest().map(|x| x.1), Some("b"));
        let c = r.take_free().unwrap();
        r.push_pending(c, "c");
        let d = r.take_free().unwrap();
        r.push_pending(d, "d");
        // every texture is pending now: the next frame has nowhere to go (it is dropped, not waited for)
        assert!(r.take_free().is_none() && !r.can_grow());
        assert_eq!(r.total(), 3);
    }

    #[test]
    fn ring_resize_drops_only_free_textures() {
        let mut r: StageRing<u32, ()> = StageRing::new(2);
        r.add_free(1);
        r.add_free(2);
        let t = r.take_free().unwrap();
        r.push_pending(t, ());
        r.drop_free();
        assert_eq!(r.total(), 1);
        assert!(r.can_grow());
        r.clear();
        assert_eq!(r.total(), 0);
    }

    fn mapped(w: usize, h: usize, pitch: usize, fmt: u32) -> (Vec<u8>, Vec<u8>) {
        // A pitched surface where every visible byte is a function of (plane, x, y) and the padding is 0xEE.
        let rows = if fmt == FMT_NV12 { h + h / 2 } else { h };
        let row = if fmt == FMT_NV12 { w } else { w * 4 };
        let mut src = vec![0xEEu8; pitch * rows];
        let mut want = Vec::new();
        for y in 0..rows {
            for x in 0..row {
                let v = ((y * 31 + x * 7) % 251) as u8;
                src[y * pitch + x] = v;
                want.push(v);
            }
        }
        (src, want)
    }

    #[test]
    fn copy_frame_is_row_pitch_aware_for_both_formats() {
        for &(w, h, pitch, fmt) in &[(8usize, 4usize, 8usize, FMT_NV12), (8, 4, 64, FMT_NV12), (6, 2, 256, FMT_NV12), (4, 2, 16, 0), (4, 2, 64, 0), (2, 2, 8, 0)] {
            let (src, want) = mapped(w, h, pitch, fmt);
            assert!(src.len() >= src_len(pitch, w as u32, h as u32, fmt));
            let mut dst = vec![0u8; packed_len(w as u32, h as u32, fmt)];
            unsafe { copy_frame(src.as_ptr(), pitch, w as u32, h as u32, fmt, dst.as_mut_ptr()) };
            assert_eq!(dst, want, "w{w} h{h} pitch{pitch} fmt{fmt}");
        }
    }

    #[test]
    fn copy_frame_reads_no_further_than_src_len() {
        // The mapped slice may end right after the last pixel of the last row (no trailing pad).
        let (w, h, pitch) = (8usize, 4usize, 32usize);
        let (src, want) = mapped(w, h, pitch, FMT_NV12);
        let need = src_len(pitch, w as u32, h as u32, FMT_NV12);
        assert!(need < src.len());
        let exact = src[..need].to_vec();
        let mut dst = vec![0u8; packed_len(w as u32, h as u32, FMT_NV12)];
        unsafe { copy_frame(exact.as_ptr(), pitch, w as u32, h as u32, FMT_NV12, dst.as_mut_ptr()) };
        assert_eq!(dst, want);
    }

    #[test]
    fn contiguous_pitch_is_one_copy_per_plane_and_faster_than_row_by_row() {
        // 1080p NV12, pitch == width: the bulk path. A micro-benchmark, not an assertion on time: it prints
        // the numbers (cargo test -- --nocapture) and only asserts the output is right.
        let (w, h) = (1920usize, 1080usize);
        let (src, want) = mapped(w, h, w, FMT_NV12);
        let mut dst = vec![0u8; packed_len(w as u32, h as u32, FMT_NV12)];
        let t = std::time::Instant::now();
        for _ in 0..200 {
            unsafe { copy_frame(src.as_ptr(), w, w as u32, h as u32, FMT_NV12, dst.as_mut_ptr()) };
        }
        let one = t.elapsed();
        assert_eq!(dst, want);
        let (src2, _) = mapped(w, h, w + 64, FMT_NV12);
        let t = std::time::Instant::now();
        for _ in 0..200 {
            unsafe { copy_frame(src2.as_ptr(), w + 64, w as u32, h as u32, FMT_NV12, dst.as_mut_ptr()) };
        }
        eprintln!("copy_frame 1080p NV12 x200: contiguous {:?} ({:.3} ms/frame), pitched {:?} ({:.3} ms/frame)", one, one.as_secs_f64() * 5.0, t.elapsed(), t.elapsed().as_secs_f64() * 5.0);
    }

    #[test]
    fn timing_window_validation_matches_electron() {
        assert_eq!(validate_timing_window(None), Some(300));
        assert_eq!(validate_timing_window(Some(&Value::Null)), None); // typeof null !== 'number'
        assert_eq!(validate_timing_window(Some(&json!(10))), Some(10));
        assert_eq!(validate_timing_window(Some(&json!(300))), Some(300));
        assert_eq!(validate_timing_window(Some(&json!(9))), None);
        assert_eq!(validate_timing_window(Some(&json!(301))), None);
        assert_eq!(validate_timing_window(Some(&json!(30.5))), None);
        assert_eq!(validate_timing_window(Some(&json!("30"))), None);
        assert_eq!(validate_timing_window(Some(&json!(-20))), None);
        assert_eq!(validate_timing_window(Some(&json!(true))), None);
    }

    #[test]
    fn timing_summary_shape_and_values() {
        let mut t = TimingRing::default();
        t.reset(30.0, Some(true));
        assert!(t.summarize(300).is_none());
        // 20 polls 20 ms apart, every 4th not taken; 2 ms grab, 1 ms readback
        for i in 0..20u64 {
            let taken = i % 4 != 3;
            t.note_poll(i * 20_000, taken, 2.0);
            if taken {
                t.note_readback(1.0, 25.0);
            }
        }
        let v = t.summarize(300).unwrap();
        assert_eq!(v["samples"], 20);
        assert_eq!(v["periodMs"], 20.0);
        assert_eq!(v["intervalMs"], 20.0);
        assert_eq!(v["pollFps"], 50.0);
        assert_eq!(v["captureMs"], 3.0);
        assert_eq!(v["unchangedRatio"], 0.25);
        assert_eq!(v["requestedFps"], 30.0);
        assert_eq!(v["wgcScreenAllowed"], true);
        assert!(v.get("maxCpuPercent").is_none());
        // a short window sees only the newest polls
        assert_eq!(t.summarize(10).unwrap()["samples"], 10);
        assert_eq!(t.mean_latency_ms(5), 25.0);
        // the parser on the renderer side needs these three numeric
        for k in ["samples", "captureMs", "periodMs"] {
            assert!(v[k].is_number());
        }
    }

    #[test]
    fn timing_ring_is_bounded() {
        let mut t = TimingRing::default();
        for i in 0..(TIMING_KEEP as u64 * 3) {
            t.note_poll(i * 1000, true, 1.0);
            t.note_readback(1.0, 1.0);
        }
        assert_eq!(t.polls.len(), TIMING_KEEP);
        assert_eq!(t.reads.len(), TIMING_KEEP);
        assert_eq!(t.summarize(300).unwrap()["samples"], 300);
    }
}
