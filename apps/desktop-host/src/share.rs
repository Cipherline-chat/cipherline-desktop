//! Screen share sources, capture and share audio — what Electron gets from
//! `desktopCapturer` + its `setDisplayMediaRequestHandler`, and from the
//! native WASAPI addon (`audio_capture.node`).
//!
//! WebView2 has no way for the host to pick the source of a `getDisplayMedia`
//! call (its own picker always shows), so the share is captured here instead:
//! - sources: monitors (`screen:<index>:0`) and top-level windows
//!   (`window:<hwnd>:0`, the ids Electron uses), with JPEG thumbnails;
//! - video: Windows.Graphics.Capture → GPU scale + BGRA→NV12 (D3D11 video
//!   processor) → one CPU readback per frame, handed to a sink. main.rs puts
//!   the frames in a WebView2 shared buffer; the shim turns them into a
//!   `MediaStreamTrackGenerator` track returned from `getDisplayMedia`, so the
//!   renderer's whole share pipeline (crop, publish, E2EE) runs unchanged;
//! - audio: WASAPI process loopback (Windows 10 2004+) — INCLUDE the shared
//!   app's process tree, or EXCLUDE our own for a screen — as 48 kHz stereo
//!   f32 chunks, the format `onWindowAudioChunk` delivers in Electron.
//!
//! The platform-neutral parts (ids, sizing, the frame-slot layout) are unit
//! tested here; the Windows half is verified on the Windows test PC.

/// What a source id names.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceRef {
    Screen(u32),
    Window(u64),
}

/// `screen:<index>:<n>` / `window:<hwnd>:<n>` (Electron's `DesktopCapturerSource.id`).
pub fn parse_source_id(id: &str) -> Option<SourceRef> {
    let mut it = id.split(':');
    let kind = it.next()?;
    let n = it.next()?;
    if !n.bytes().all(|b| b.is_ascii_digit()) || n.is_empty() || n.len() > 20 {
        return None;
    }
    match kind {
        "screen" => n.parse().ok().map(SourceRef::Screen),
        "window" => n.parse().ok().filter(|h| *h != 0).map(SourceRef::Window),
        _ => None,
    }
}

/// The output size for `src` held inside `max`: aspect kept, never upscaled,
/// even dimensions (4:2:0), at least 2×2.
pub fn fit_output(src_w: u32, src_h: u32, max_w: u32, max_h: u32) -> (u32, u32) {
    let even = |v: f64| (((v.floor() as u32) / 2) * 2).max(2);
    if src_w == 0 || src_h == 0 {
        return (even(max_w.max(2) as f64), even(max_h.max(2) as f64));
    }
    let sx = if max_w > 0 { max_w as f64 / src_w as f64 } else { 1.0 };
    let sy = if max_h > 0 { max_h as f64 / src_h as f64 } else { 1.0 };
    let s = sx.min(sy).min(1.0);
    (even(src_w as f64 * s), even(src_h as f64 * s))
}

/// Frame formats in a slot header (the shim maps them to `VideoFrame` formats).
pub const FMT_NV12: u32 = 1;
pub const FMT_BGRX: u32 = 2;

/// One shared buffer per video session: `SLOTS` slots, each a 32-byte header
/// then the pixels. The header is a seqlock — `seq` is odd while the slot is
/// being written — so the page can tell a torn read and drop it:
/// `[u32 seq][u32 width][u32 height][u32 format][f64 timestamp µs][u32 len][u32 pad]`.
pub const SLOTS: usize = 3;
pub const SLOT_HEADER: usize = 32;

pub fn frame_bytes(w: u32, h: u32, fmt: u32) -> usize {
    let (w, h) = (w as usize, h as usize);
    if fmt == FMT_NV12 { w * h * 3 / 2 } else { w * h * 4 }
}

/// The smallest BGRX picture a slot always holds: the fallback paths (no GPU video processor, no GPU at all) send
/// the source unscaled, and `write_frame_fit` thins a larger one down to fit.
pub const BGRX_FLOOR: (u32, u32) = (1280, 720);

/// Bytes per slot for frames up to `max_w × max_h`. Sized for NV12 (1.5 bytes/pixel), what the GPU path sends at
/// the output size, not BGRX at the monitor size (4 bytes/pixel): the buffer is mapped in BOTH this process and the
/// page's, so on a 2560x1440 monitor the three slots were 44 MB in each (next-ram-diet, 2026-12-10); now 17 MB.
pub fn slot_size(max_w: u32, max_h: u32) -> usize {
    let nv12 = frame_bytes(max_w.max(2), max_h.max(2), FMT_NV12);
    let floor = frame_bytes(BGRX_FLOOR.0.min(max_w.max(2)), BGRX_FLOOR.1.min(max_h.max(2)), FMT_BGRX);
    SLOT_HEADER + nv12.max(floor)
}

/// Writes `f` into slot `slot` like [`write_frame`]; a BGRX frame too large for the slot (a fallback path sending
/// the source unscaled) is thinned by the smallest whole step that fits, keeping every `k`-th pixel of every
/// `k`-th row, instead of being dropped. NV12 frames never exceed the slot (they are scaled to the output box).
///
/// # Safety
/// As [`write_slot`].
pub unsafe fn write_frame_fit(base: *mut u8, slot_size: usize, slot: usize, f: &Frame<'_>) -> Option<u32> {
    use crate::frame_path::{packed_len, src_len};
    if SLOT_HEADER + packed_len(f.width, f.height, f.format) <= slot_size || f.format != FMT_BGRX {
        return write_frame(base, slot_size, slot, f);
    }
    let pitch = if f.pitch == 0 { f.width as usize * 4 } else { f.pitch };
    if f.width < 2 || f.height < 2 || f.data.len() < src_len(pitch, f.width, f.height, f.format) {
        return None;
    }
    let room = slot_size.checked_sub(SLOT_HEADER)?;
    let mut k = 2u32;
    let (ow, oh) = loop {
        let (ow, oh) = ((f.width / k) & !1, (f.height / k) & !1);
        if ow < 2 || oh < 2 {
            return None;
        }
        if packed_len(ow, oh, FMT_BGRX) <= room {
            break (ow, oh);
        }
        k += 1;
    };
    let (src, k) = (f.data, k as usize);
    write_slot_with(base, slot_size, slot, ow, oh, FMT_BGRX, f.ts_us, packed_len(ow, oh, FMT_BGRX), |dst| {
        for y in 0..oh as usize {
            let row = src.as_ptr().add(y * k * pitch);
            let out = dst.add(y * ow as usize * 4);
            for x in 0..ow as usize {
                std::ptr::copy_nonoverlapping(row.add(x * k * 4), out.add(x * 4), 4);
            }
        }
    })
}

/// Writes one tightly packed frame into slot `slot` of a buffer laid out as above.
///
/// # Safety
/// `base` must point to at least `SLOTS * slot_size` writable bytes that stay
/// mapped for the call, 4-byte aligned.
#[allow(clippy::too_many_arguments)]
pub unsafe fn write_slot(base: *mut u8, slot_size: usize, slot: usize, w: u32, h: u32, fmt: u32, ts_us: f64, data: &[u8]) -> Option<u32> {
    write_slot_with(base, slot_size, slot, w, h, fmt, ts_us, data.len(), |dst| std::ptr::copy_nonoverlapping(data.as_ptr(), dst, data.len()))
}

/// Writes `f` into slot `slot`: when the frame is a pitched surface (`f.pitch != 0`, a mapped GPU
/// staging texture) it is packed straight from the mapped memory into the shared buffer, one `memcpy`
/// per plane (see `frame_path::copy_frame`); there is no intermediate copy.
///
/// # Safety
/// As [`write_slot`].
pub unsafe fn write_frame(base: *mut u8, slot_size: usize, slot: usize, f: &Frame<'_>) -> Option<u32> {
    use crate::frame_path::{copy_frame, packed_len, src_len};
    if f.pitch == 0 {
        return write_slot(base, slot_size, slot, f.width, f.height, f.format, f.ts_us, f.data);
    }
    if f.width < 2 || f.height < 2 || f.data.len() < src_len(f.pitch, f.width, f.height, f.format) {
        return None;
    }
    let len = packed_len(f.width, f.height, f.format);
    write_slot_with(base, slot_size, slot, f.width, f.height, f.format, f.ts_us, len, |dst| copy_frame(f.data.as_ptr(), f.pitch, f.width, f.height, f.format, dst))
}

#[allow(clippy::too_many_arguments)]
unsafe fn write_slot_with(base: *mut u8, slot_size: usize, slot: usize, w: u32, h: u32, fmt: u32, ts_us: f64, len: usize, fill: impl FnOnce(*mut u8)) -> Option<u32> {
    use std::sync::atomic::{fence, AtomicU32, Ordering};
    if slot >= SLOTS || SLOT_HEADER + len > slot_size {
        return None;
    }
    let p = base.add(slot * slot_size);
    let seq = &*(p as *const AtomicU32);
    let prev = seq.load(Ordering::Relaxed);
    let start = if prev.is_multiple_of(2) { prev.wrapping_add(1) } else { prev.wrapping_add(2) }; // odd: writing
    seq.store(start, Ordering::Relaxed);
    fence(Ordering::Release);
    (p.add(4) as *mut u32).write_unaligned(w);
    (p.add(8) as *mut u32).write_unaligned(h);
    (p.add(12) as *mut u32).write_unaligned(fmt);
    (p.add(16) as *mut f64).write_unaligned(ts_us);
    (p.add(24) as *mut u32).write_unaligned(len as u32);
    fill(p.add(SLOT_HEADER));
    fence(Ordering::Release);
    let done = start.wrapping_add(1); // even: readable
    seq.store(done, Ordering::Release);
    Some(done)
}

/// Settings a running capture reads every frame (changed by `applyConstraints`).
#[derive(Debug, Clone, Copy)]
pub struct CaptureCfg {
    pub max_w: u32,
    pub max_h: u32,
    pub fps: f64,
}

/// One captured frame. `pitch == 0`: `data` is tightly packed (NV12: Y plane then interleaved UV).
/// `pitch != 0`: `data` is a surface whose rows are `pitch` bytes apart (NV12: the UV plane follows the
/// Y plane at the same pitch) that may be larger than the picture; `width`/`height` is the part to send.
pub struct Frame<'a> {
    pub width: u32,
    pub height: u32,
    pub format: u32,
    pub ts_us: f64,
    pub data: &'a [u8],
    pub pitch: usize,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct SourceInfo {
    pub id: String,
    pub name: String,
    #[serde(rename = "thumbnailDataUrl")]
    pub thumbnail_data_url: String,
    pub display_id: String,
    #[serde(rename = "appIcon")]
    pub app_icon: Option<String>,
}

/// share_power.cc IsShellWindow's class list: the desktop (Progman / WorkerW) and the taskbars.
pub fn is_shell_class(cls: &str) -> bool {
    matches!(cls, "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd")
}

/// share_power.cc `fgCoversMonitor`: the foreground window's rect IS the monitor's (left, top, right, bottom).
pub fn rect_is_monitor(w: (i32, i32, i32, i32), m: (i32, i32, i32, i32)) -> bool {
    w == m
}

/// Which process plays a window's sound. A UWP / packaged app's top-level window belongs to
/// `ApplicationFrameHost.exe`, which only draws the frame: the app itself (and its audio) is
/// the process that owns the hosted `Windows.UI.Core.CoreWindow` child. Loopback of the frame
/// host's tree captures silence, so for a frame-host window take the hosted app's pid
/// (the CoreWindow first, else any child window of another process). A minimised / suspended
/// UWP app has no hosted child: then the frame host is all there is.
pub fn frame_host_target(owner_exe: &str, owner_pid: u32, children: &[(u32, String)]) -> u32 {
    let base = owner_exe.rsplit(['\\', '/']).next().unwrap_or(owner_exe);
    if !base.eq_ignore_ascii_case("applicationframehost.exe") {
        return owner_pid;
    }
    let other = |c: &&(u32, String)| c.0 != 0 && c.0 != owner_pid;
    children
        .iter()
        .filter(other)
        .find(|c| c.1 == "Windows.UI.Core.CoreWindow")
        .or_else(|| children.iter().find(other))
        .map(|c| c.0)
        .unwrap_or(owner_pid)
}

/// `cleanExeName` (electron/share-foreground.ts): a bare, plain file name or "".
pub fn clean_exe_name(raw: &str) -> String {
    let base = raw.rsplit(['\\', '/']).next().unwrap_or("").trim();
    if base.is_empty() || base.encode_utf16().count() > 48 || base.chars().any(|c| (c as u32) < 0x20) {
        return String::new();
    }
    if base.bytes().all(|c| c.is_ascii_alphanumeric() || b"._ +()-".contains(&c)) { base.to_owned() } else { String::new() }
}

/// `validateForegroundRequest`: absent = None; a source id string, or an error.
pub fn validate_foreground_request(v: &serde_json::Value) -> Result<Option<String>, String> {
    if v.is_null() {
        return Ok(None);
    }
    let s = v.as_str().filter(|s| s.len() <= 64).ok_or("share:get-foreground-info: expected a source id string")?;
    if parse_source_id(s).is_none() {
        return Err("share:get-foreground-info: not a capture source id".into());
    }
    Ok(Some(s.to_owned()))
}

/// GPU vendor names, as `electron/capture-flags.ts` GPU_VENDORS.
pub fn gpu_vendor_name(vendor_id: u32) -> String {
    match vendor_id {
        0x10de => "NVIDIA".into(),
        0x1002 | 0x1022 => "AMD".into(),
        0x8086 => "Intel".into(),
        0x5143 | 0x4d4f4351 => "Qualcomm".into(),
        0x106b => "Apple".into(),
        0x1414 => "Microsoft (software)".into(),
        v => format!("0x{v:x}"),
    }
}

/// `resolveCapturedDisplayHz` (electron/capture-flags.ts) without the Linux-portal
/// `sharedRect` branch: `displays` are `getDisplayRefreshRates` rows.
pub fn resolve_display_hz(source_id: &str, displays: &[serde_json::Value]) -> (Option<u32>, Option<&'static str>) {
    let hz_of = |d: Option<&serde_json::Value>| d.and_then(|d| d["displayFrequency"].as_u64()).filter(|&h| h > 0).map(|h| h as u32);
    let kind = source_kind(source_id);
    if kind == "screen" {
        let id = source_id.split(':').nth(1).unwrap_or("");
        if let Some(h) = hz_of(displays.iter().find(|d| d["id"].as_str() == Some(id))) {
            return (Some(h), Some("matched"));
        }
    }
    if kind == "unknown" {
        return (None, None);
    }
    if displays.len() == 1 {
        if let Some(h) = hz_of(displays.first()) {
            return (Some(h), Some("only-display"));
        }
    }
    if let Some(h) = hz_of(displays.iter().find(|d| d["isPrimary"].as_bool() == Some(true))) {
        return (Some(h), Some("primary"));
    }
    (None, None)
}

pub fn source_kind(source_id: &str) -> &'static str {
    if source_id.starts_with("screen:") {
        "screen"
    } else if source_id.starts_with("window:") {
        "window"
    } else {
        "unknown"
    }
}

/// `screenshare:get-diagnostics` (electron/main.ts) for this host: capture is always
/// Windows.Graphics.Capture, and PlatformH264CbpEncoding is on (main.rs browser args).
pub fn share_diagnostics(source_id: &str, windows_build: Option<u32>, displays: &[serde_json::Value], gpus: Vec<serde_json::Value>) -> serde_json::Value {
    let (hz, how) = resolve_display_hz(source_id, displays);
    serde_json::json!({
        "platform": "win32",
        "windowsBuild": windows_build,
        "sourceKind": source_kind(source_id),
        "displayHz": hz,
        "displayHzSource": how,
        "capturer": { "backend": "wgc", "why": "Cipherline captures with Windows.Graphics.Capture" },
        "capturerPref": "auto",
        "gpus": gpus,
        "videoEncode": null,
        "h264CbpHwEnabled": true,
        "captureFpsCeiling": null,
        "captureLog": false,
    })
}

/// WGC's `MinUpdateInterval` for a target fps, in 100 ns units: HALF the frame period, clamped to 240..1 fps like
/// the rest of capture. WGC hands frames over only on the display's refresh ticks, so the interval decides which
/// tick comes next: at 0.9 x the period (the old value) a 165 Hz screen (6.06 ms ticks) shared at 90 fps got a
/// frame every OTHER tick past 10 ms = 12.12 ms = 82.5 fps (report 1029fdf1: src_fps 78-84). At half the period
/// every tick of a 120-165 Hz screen arrives and [`FpsPacer`] picks the ones that make an even 90.
pub fn wgc_min_interval_100ns(fps: f64) -> i64 {
    let fps = if fps.is_finite() { fps.clamp(1.0, 240.0) } else { 30.0 };
    (1e7 / fps * 0.5).round() as i64
}

/// The outgoing fps gate. Frames arrive on refresh ticks that rarely line up with the target period; gating on
/// "at least 0.9 x period since the last frame" (the old rule) rounds every gap UP to whole ticks, so 90 fps on a
/// 165 Hz screen came out at 82.5. This keeps a SCHEDULE instead: a frame is admitted once its slot is due (less
/// [`PACER_SLACK`] for tick jitter) and the next slot is the previous one + one period - not "now + period" - so
/// early and late ticks average out to the target. Never faster than the target over any stretch longer than one
/// frame. A source that falls behind (static screen, slow display) restarts the schedule from the frame it sends,
/// so it never bursts to catch up. Times are offsets from the session start.
#[derive(Debug, Default, Clone, Copy)]
pub struct FpsPacer {
    due: Option<std::time::Duration>,
    /// Frames of burst credit (0 = none). A source that delivers in CLUMPS but averages under the target (share rig
    /// 2026-12-14: a ~79 fps game reaches WGC as pairs a millisecond apart and 24 ms gaps) would otherwise lose the second
    /// frame of every pair to the gate - 17 % of the game's frames - although it is nowhere near the target on average.
    /// With a credit of one period the second frame goes straight out; a source ABOVE the target still averages the target.
    burst: u32,
    /// The period of the last `sent` (the credit's unit).
    period: std::time::Duration,
}

/// A tick this early is still taken for its slot (WGC/DXGI tick jitter is well under this).
pub const PACER_SLACK: std::time::Duration = std::time::Duration::from_micros(1500);

impl FpsPacer {
    /// A pacer that lets `burst` frames through ahead of schedule (see the field).
    pub fn with_burst(burst: u32) -> Self {
        FpsPacer { burst, ..Default::default() }
    }
    fn period(fps: f64) -> std::time::Duration {
        let fps = if fps.is_finite() { fps.clamp(1.0, 240.0) } else { 30.0 };
        std::time::Duration::from_secs_f64(1.0 / fps)
    }
    /// How long until a frame may go out (zero = now).
    pub fn wait(&self, now: std::time::Duration) -> std::time::Duration {
        self.due.map_or(std::time::Duration::ZERO, |d| d.saturating_sub(PACER_SLACK).saturating_sub(self.period * self.burst).saturating_sub(now))
    }
    /// A frame now would be ahead of the schedule.
    pub fn gated(&self, now: std::time::Duration) -> bool {
        !self.wait(now).is_zero()
    }
    /// A frame went out at `now`: book the next slot.
    pub fn sent(&mut self, now: std::time::Duration, fps: f64) {
        let period = Self::period(fps);
        self.period = period;
        let base = match self.due {
            // On schedule (taken within slack of its slot, or up to one period late): keep the cadence.
            Some(d) if (now + period > d || self.burst > 0) && now < d + period => d,
            // First frame, a forced one far ahead of its slot, or the source fell behind: start over from here.
            _ => now,
        };
        self.due = Some(base + period);
    }
}

/// Whether our main window has focus, kept by the window-event handler so the capture thread can read it without
/// asking the UI thread. Only used to label the delivery meter's lines.
static WINDOW_FOCUSED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
/// Where a capture-method switch is reported (the binary hooks its Performance log in, so a
/// diagnostic report says when the fullscreen-game trickle rule acted). Numbers and method names only.
pub static CAPTURE_SWITCH_EVENT: std::sync::OnceLock<fn(&str)> = std::sync::OnceLock::new();
/// Where the sharer is told, in one plain sentence, that the share runs on another capture method now. The code only
/// (`capture_fallback`); the page has the words.
pub static CAPTURE_NOTICE: std::sync::OnceLock<Box<dyn Fn(&'static str) + Send + Sync>> = std::sync::OnceLock::new();
/// What did not work on this PC before (share_memory.rs). The binary sets it with the profile's file; without it, memory only.
pub static MEMORY: std::sync::OnceLock<crate::share_memory::ShareMemory> = std::sync::OnceLock::new();

/// Why a capture ended without being stopped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EndReason {
    /// The window was closed or the display went away.
    SourceClosed,
    /// The source is there, but no capture method got a picture of it. Starting the same share again would fail the same way.
    CaptureFailed,
}

impl EndReason {
    pub fn code(self) -> &'static str {
        match self {
            EndReason::SourceClosed => "source_closed",
            EndReason::CaptureFailed => "capture_failed",
        }
    }
}

pub fn set_window_focused(on: bool) {
    WINDOW_FOCUSED.store(on, std::sync::atomic::Ordering::Relaxed);
}
pub fn window_focused() -> bool {
    WINDOW_FOCUSED.load(std::sync::atomic::Ordering::Relaxed)
}

/// Counts the frames on the host -> page hand-off, per `every`, so a report can say WHERE a frame went missing
/// (reports a08e252f / c44cf15f / 1029fdf1: "worse when unfocused", with no number for the stretch between WGC and
/// the page). `captured` = frames the capture sink wrote into a slot; `posted` = notifications actually queued to
/// the UI thread; `coalesced` = frames written while an earlier notification was still pending - the page reads
/// only the newest slot when that one lands, so each of these is a frame the page never sees. A healthy share has
/// `captured == posted + coalesced` and `coalesced` near 0; coalescing climbing while `focus=0` means the UI thread
/// (not capture, not the encoder) is the limit.
#[derive(Debug, Default)]
pub struct DeliveryMeter {
    captured: u64,
    posted: u64,
    coalesced: u64,
    since: Option<std::time::Duration>,
}

impl DeliveryMeter {
    /// A frame was written to a slot; `notified` = false when a notification was already pending.
    pub fn frame(&mut self, notified: bool) {
        self.captured += 1;
        if notified { self.posted += 1 } else { self.coalesced += 1 }
    }
    /// At most once per `every`: the counters as one log line (rates per second), then reset. `now` is an offset
    /// from the session start. The first call only starts the clock.
    pub fn report(&mut self, now: std::time::Duration, every: std::time::Duration, focused: bool) -> Option<String> {
        let since = *self.since.get_or_insert(now);
        let dt = now.saturating_sub(since);
        if dt < every || dt.is_zero() {
            return None;
        }
        let secs = dt.as_secs_f64();
        let line = format!(
            "captured={:.1}/s posted={:.1}/s coalesced={:.1}/s coalesced_pct={:.1} focus={}",
            self.captured as f64 / secs,
            self.posted as f64 / secs,
            self.coalesced as f64 / secs,
            if self.captured == 0 { 0.0 } else { self.coalesced as f64 * 100.0 / self.captured as f64 },
            u8::from(focused),
        );
        *self = DeliveryMeter { since: Some(now), ..Default::default() };
        Some(line)
    }
}

#[cfg(windows)]
pub use win::*;

#[cfg(windows)]
mod win {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use windows::core::{Interface, BOOL};
    use windows::Foundation::TypedEventHandler;
    use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession};
    use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
    use windows::Graphics::DirectX::DirectXPixelFormat;
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT, WAIT_OBJECT_0};
    use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
    use windows::Win32::Graphics::Direct3D11::*;
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_NV12, DXGI_RATIONAL, DXGI_SAMPLE_DESC};
    use windows::Win32::Graphics::Dxgi::IDXGIDevice;
    use windows::Win32::Graphics::Gdi::*;
    use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
    use windows::Win32::System::Threading::{GetCurrentProcessId, OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
    use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};
    use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
    use windows::Win32::UI::WindowsAndMessaging::*;

    const THUMB_W: u32 = 320;
    const THUMB_H: u32 = 180;

    // ── Sources ────────────────────────────────────────────────────────────

    pub fn monitors() -> Vec<(HMONITOR, RECT, bool)> {
        unsafe extern "system" fn cb(m: HMONITOR, _: HDC, _: *mut RECT, lp: LPARAM) -> BOOL {
            let v = &mut *(lp.0 as *mut Vec<(HMONITOR, RECT, bool)>);
            let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
            if GetMonitorInfoW(m, &mut mi).as_bool() {
                v.push((m, mi.rcMonitor, mi.dwFlags & 1 != 0));
            }
            true.into()
        }
        let mut v: Vec<(HMONITOR, RECT, bool)> = Vec::new();
        unsafe {
            let _ = EnumDisplayMonitors(None, None, Some(cb), LPARAM(&mut v as *mut _ as isize));
        }
        v
    }

    fn window_title(h: HWND) -> String {
        unsafe {
            let n = GetWindowTextLengthW(h);
            if n <= 0 {
                return String::new();
            }
            let mut buf = vec![0u16; n as usize + 1];
            let got = GetWindowTextW(h, &mut buf);
            String::from_utf16_lossy(&buf[..got.max(0) as usize])
        }
    }

    /// The windows Chromium's window picker lists: visible, titled, not
    /// cloaked, not a tool window, no owner, not minimised, not ours.
    pub fn shareable_windows() -> Vec<(HWND, String)> {
        unsafe extern "system" fn cb(h: HWND, lp: LPARAM) -> BOOL {
            let v = &mut *(lp.0 as *mut Vec<HWND>);
            v.push(h);
            true.into()
        }
        let mut all: Vec<HWND> = Vec::new();
        unsafe {
            let _ = EnumWindows(Some(cb), LPARAM(&mut all as *mut _ as isize));
        }
        let me = unsafe { GetCurrentProcessId() };
        all.into_iter()
            .filter_map(|h| unsafe {
                if !IsWindowVisible(h).as_bool() || IsIconic(h).as_bool() {
                    return None;
                }
                let ex = GetWindowLongW(h, GWL_EXSTYLE) as u32;
                if ex & WS_EX_TOOLWINDOW.0 != 0 {
                    return None;
                }
                if GetWindow(h, GW_OWNER).map(|o| !o.is_invalid()).unwrap_or(false) {
                    return None;
                }
                let mut cloaked = 0u32;
                let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut _, 4);
                if cloaked != 0 {
                    return None;
                }
                let mut pid = 0u32;
                GetWindowThreadProcessId(h, Some(&mut pid));
                if pid == me {
                    return None;
                }
                let title = window_title(h);
                if title.trim().is_empty() || title == "Program Manager" {
                    return None;
                }
                Some((h, title))
            })
            .collect()
    }

    /// `screen-share:window-geometry` (electron/main.ts + window_geometry.cc getWindowInfo):
    /// the shared window's state and the physical rect of every screen source. Geometry
    /// and booleans only, never a title. `window_only`: skip the screen list (crop-follow tick).
    pub fn window_geometry(source_id: &str, window_only: bool) -> serde_json::Value {
        let rect = |r: RECT| serde_json::json!({ "x": r.left, "y": r.top, "width": r.right - r.left, "height": r.bottom - r.top });
        let window = match parse_source_id(source_id) {
            Some(SourceRef::Window(h)) => unsafe {
                let hwnd = HWND(h as usize as *mut _);
                if !IsWindow(Some(hwnd)).as_bool() {
                    serde_json::json!({ "exists": false, "visible": false, "minimized": false, "cloaked": false, "frame": null })
                } else {
                    let mut cloaked = 0u32;
                    let _ = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut _, 4);
                    let mut r = RECT::default();
                    let frame = DwmGetWindowAttribute(hwnd, windows::Win32::Graphics::Dwm::DWMWA_EXTENDED_FRAME_BOUNDS, &mut r as *mut _ as *mut _, std::mem::size_of::<RECT>() as u32)
                        .ok()
                        .filter(|_| r.right > r.left && r.bottom > r.top)
                        .map(|_| rect(r));
                    serde_json::json!({
                        "exists": true,
                        "visible": IsWindowVisible(hwnd).as_bool(),
                        "minimized": IsIconic(hwnd).as_bool(),
                        "cloaked": cloaked != 0,
                        "frame": frame,
                    })
                }
            },
            _ => serde_json::Value::Null,
        };
        let screens: Vec<serde_json::Value> = if window_only {
            Vec::new()
        } else {
            monitors().iter().enumerate().map(|(i, (_m, rc, _p))| serde_json::json!({ "sourceId": format!("screen:{i}:0"), "rect": rect(*rc) })).collect()
        };
        serde_json::json!({ "window": window, "screens": screens })
    }

    /// `getDesktopSources(types, { thumbnails })`.
    pub fn list_sources(want_screens: bool, want_windows: bool, thumbnails: bool) -> Vec<SourceInfo> {
        let mut out = Vec::new();
        if want_screens {
            let mons = monitors();
            let single = mons.len() == 1;
            for (i, (_m, rc, _primary)) in mons.iter().enumerate() {
                out.push(SourceInfo {
                    id: format!("screen:{i}:0"),
                    name: if single { "Entire screen".into() } else { format!("Screen {}", i + 1) },
                    thumbnail_data_url: if thumbnails { thumb_screen(*rc).unwrap_or_default() } else { String::new() },
                    display_id: i.to_string(),
                    app_icon: None,
                });
            }
        }
        if want_windows {
            for (h, title) in shareable_windows() {
                out.push(SourceInfo {
                    id: format!("window:{}:0", h.0 as usize as u64),
                    name: title,
                    thumbnail_data_url: if thumbnails { thumb_window(h).unwrap_or_default() } else { String::new() },
                    display_id: String::new(),
                    app_icon: None,
                });
            }
        }
        out
    }

    /// GDI capture of `(x, y, w, h)` from `src` scaled into a THUMB box → JPEG data URL.
    unsafe fn gdi_thumb(src: HDC, x: i32, y: i32, w: i32, h: i32) -> Option<String> {
        if w <= 0 || h <= 0 {
            return None;
        }
        let (tw, th) = fit_output(w as u32, h as u32, THUMB_W, THUMB_H);
        let mem = CreateCompatibleDC(Some(src));
        let bmp = CreateCompatibleBitmap(src, tw as i32, th as i32);
        let old = SelectObject(mem, bmp.into());
        SetStretchBltMode(mem, HALFTONE);
        let ok = StretchBlt(mem, 0, 0, tw as i32, th as i32, Some(src), x, y, w, h, SRCCOPY).as_bool();
        let mut bi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: tw as i32,
                biHeight: -(th as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: 0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut px = vec![0u8; (tw * th * 4) as usize];
        let lines = GetDIBits(mem, bmp, 0, th, Some(px.as_mut_ptr() as *mut _), &mut bi, DIB_RGB_COLORS);
        SelectObject(mem, old);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(mem);
        if !ok || lines == 0 {
            return None;
        }
        jpeg_data_url(&px, tw as u16, th as u16)
    }

    fn jpeg_data_url(bgra: &[u8], w: u16, h: u16) -> Option<String> {
        use base64::Engine;
        let mut out = Vec::new();
        jpeg_encoder::Encoder::new(&mut out, 80).encode(bgra, w, h, jpeg_encoder::ColorType::Bgra).ok()?;
        Some(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(out)))
    }

    fn thumb_screen(rc: RECT) -> Option<String> {
        unsafe {
            let screen = GetDC(None);
            let r = gdi_thumb(screen, rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top);
            ReleaseDC(None, screen);
            r
        }
    }

    fn thumb_window(h: HWND) -> Option<String> {
        unsafe {
            let mut rc = RECT::default();
            GetWindowRect(h, &mut rc).ok()?;
            let (w, hh) = (rc.right - rc.left, rc.bottom - rc.top);
            if w <= 0 || hh <= 0 || w > 16384 || hh > 16384 {
                return None;
            }
            let screen = GetDC(None);
            let full = CreateCompatibleDC(Some(screen));
            let bmp = CreateCompatibleBitmap(screen, w, hh);
            let old = SelectObject(full, bmp.into());
            // PW_RENDERFULLCONTENT (2): DirectComposition / GPU windows render too.
            let printed = PrintWindow(h, full, PRINT_WINDOW_FLAGS(2)).as_bool();
            let r = if printed { gdi_thumb(full, 0, 0, w, hh) } else { None };
            SelectObject(full, old);
            let _ = DeleteObject(bmp.into());
            let _ = DeleteDC(full);
            ReleaseDC(None, screen);
            r
        }
    }

    // ── Process ids (share audio) ─────────────────────────────────────────

    /// `getPidFromSourceId`: the window's process, walked up to the root of
    /// its app (parents with the same executable) so INCLUDE-tree loopback
    /// covers multi-process apps whose audio comes from a child.
    pub fn pid_for_source(id: &str) -> Option<u32> {
        let SourceRef::Window(h) = parse_source_id(id)? else { return None };
        let hwnd = HWND(h as usize as *mut _);
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        if pid == 0 {
            return None;
        }
        Some(root_of(hosted_app_pid(hwnd, pid)))
    }

    /// `frame_host_target` with the window's real children (see there).
    fn hosted_app_pid(hwnd: HWND, owner: u32) -> u32 {
        let exe = process_image(owner).unwrap_or_default();
        if !exe.to_ascii_lowercase().ends_with("applicationframehost.exe") {
            return owner;
        }
        unsafe extern "system" fn each(h: HWND, l: LPARAM) -> BOOL {
            let out = &mut *(l.0 as *mut Vec<(u32, String)>);
            let mut pid = 0u32;
            GetWindowThreadProcessId(h, Some(&mut pid));
            let mut cls = [0u16; 128];
            let n = GetClassNameW(h, &mut cls).max(0) as usize;
            out.push((pid, String::from_utf16_lossy(&cls[..n])));
            BOOL(1)
        }
        let mut kids: Vec<(u32, String)> = Vec::new();
        unsafe {
            let _ = EnumChildWindows(Some(hwnd), Some(each), LPARAM(&mut kids as *mut _ as isize));
        }
        let t = super::frame_host_target(&exe, owner, &kids);
        crate::hlog!("share audio: frame-host window -> hosted app pid {}", if t == owner { "none (minimised?)".to_string() } else { "found".to_string() });
        t
    }

    /// Every running process: pid → (parent pid, lower-cased exe file name).
    fn proc_table() -> crate::app_audio::ProcTable {
        use windows::Win32::System::Diagnostics::ToolHelp::*;
        let mut table = crate::app_audio::ProcTable::new();
        unsafe {
            let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return table };
            let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            if Process32FirstW(snap, &mut e).is_ok() {
                loop {
                    let n = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
                    table.insert(e.th32ProcessID, (e.th32ParentProcessID, String::from_utf16_lossy(&e.szExeFile[..n]).to_lowercase()));
                    if Process32NextW(snap, &mut e).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
        }
        table
    }

    fn root_of(pid: u32) -> u32 {
        let table = proc_table();
        if table.is_empty() {
            return pid;
        }
        crate::app_audio::tree_root(&table, pid)
    }

    // ── Applications playing audio (per-app share audio) ──────────────────

    /// One application with a live render session: its process-tree root and a name for the picker.
    pub struct AudioApp {
        pub pid: u32,
        /// Lower-cased exe file name of the root.
        pub exe: String,
        pub name: String,
    }

    /// Pids with an ACTIVE render session on the default output device (IAudioSessionManager2). Runs on its
    /// own COM thread with a deadline, so a wedged audio service answers "nothing" and never stalls the page.
    fn active_audio_pids() -> Vec<u32> {
        use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
        let (tx, rx) = std::sync::mpsc::channel();
        let _ = std::thread::Builder::new().name("cl-audio-apps".into()).spawn(move || {
            let run = || -> windows::core::Result<Vec<u32>> {
                unsafe {
                    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                    let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
                    let dev = en.GetDefaultAudioEndpoint(eRender, eConsole)?;
                    let mgr: IAudioSessionManager2 = dev.Activate(CLSCTX_ALL, None)?;
                    let list = mgr.GetSessionEnumerator()?;
                    let mut pids = Vec::new();
                    for i in 0..list.GetCount()? {
                        let Ok(ctl) = list.GetSession(i) else { continue };
                        let Ok(c2) = ctl.cast::<IAudioSessionControl2>() else { continue };
                        // S_OK = the system-sounds session (no process worth offering).
                        if c2.IsSystemSoundsSession().0 == 0 {
                            continue;
                        }
                        if ctl.GetState().ok() != Some(AudioSessionStateActive) {
                            continue;
                        }
                        if let Ok(pid) = c2.GetProcessId() {
                            if pid != 0 {
                                pids.push(pid);
                            }
                        }
                    }
                    Ok(pids)
                }
            };
            let _ = tx.send(run().unwrap_or_default());
        });
        rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap_or_default()
    }

    /// The exe's version-info FileDescription ("Spotify", "Google Chrome"), if it has one.
    fn file_description(path: &str) -> Option<String> {
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
        let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            let size = GetFileVersionInfoSizeW(PCWSTR(wide.as_ptr()), None);
            if size == 0 || size > 1 << 20 {
                return None;
            }
            let mut data = vec![0u8; size as usize];
            GetFileVersionInfoW(PCWSTR(wide.as_ptr()), None, size, data.as_mut_ptr() as *mut _).ok()?;
            let query = |sub: &str| -> Option<(*const u16, u32)> {
                let q: Vec<u16> = sub.encode_utf16().chain(std::iter::once(0)).collect();
                let mut p: *mut core::ffi::c_void = std::ptr::null_mut();
                let mut n = 0u32;
                VerQueryValueW(data.as_ptr() as *const _, PCWSTR(q.as_ptr()), &mut p, &mut n).as_bool().then_some(())?;
                (!p.is_null() && n > 0).then_some((p as *const u16, n))
            };
            // the first language/codepage pair, else US English
            let lang = query("\\VarFileInfo\\Translation").filter(|(_, n)| *n >= 4).map(|(p, _)| (*p, *p.add(1))).unwrap_or((0x0409, 0x04B0));
            for (l, cp) in [lang, (0x0409, 0x04B0)] {
                if let Some((p, n)) = query(&format!("\\StringFileInfo\\{l:04x}{cp:04x}\\FileDescription")) {
                    let text = String::from_utf16_lossy(std::slice::from_raw_parts(p, n as usize)).trim_end_matches('\0').trim().to_owned();
                    if !text.is_empty() {
                        return Some(text);
                    }
                }
            }
            None
        }
    }

    /// The applications playing audio right now, one per process tree, never Cipherline itself (our own
    /// tree and the WebView2 browser's: that is the call's voices and chimes).
    pub fn list_audio_apps(own: u32, webview_browser: u32) -> Vec<AudioApp> {
        let pids = active_audio_pids();
        if pids.is_empty() {
            return Vec::new();
        }
        let table = proc_table();
        let own_root = crate::app_audio::tree_root(&table, own);
        let wv_root = (webview_browser != 0).then(|| crate::app_audio::tree_root(&table, webview_browser));
        let ours = |p: u32| {
            let r = crate::app_audio::tree_root(&table, p);
            r == own_root || wv_root == Some(r) || p == own
        };
        let roots = crate::app_audio::dedupe_roots(&table, &pids, &ours);
        let windows: Vec<(u32, String)> = shareable_windows()
            .into_iter()
            .map(|(h, title)| {
                let mut pid = 0u32;
                unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
                (crate::app_audio::tree_root(&table, pid), title)
            })
            .collect();
        roots
            .into_iter()
            .map(|r| {
                let exe = table.get(&r).map(|t| t.1.clone()).unwrap_or_default();
                let path = process_image(r);
                let desc = path.as_deref().and_then(file_description);
                let title = windows.iter().find(|(p, _)| *p == r).map(|(_, t)| t.as_str());
                let name = crate::app_audio::friendly_name(desc.as_deref(), title, path.as_deref().unwrap_or(&exe));
                AudioApp { pid: r, exe, name }
            })
            .collect()
    }

    /// A shared window whose own process tree is silent while the SAME installed app plays from a process outside
    /// it: that process's root (app_audio::related_audio_root has the rules). None = the window's tree is right.
    pub fn related_audio_for(window_root: u32, own: u32, webview_browser: u32) -> Option<u32> {
        let pids = active_audio_pids();
        if pids.is_empty() {
            return None;
        }
        let table = proc_table();
        let own_root = crate::app_audio::tree_root(&table, own);
        let wv_root = (webview_browser != 0).then(|| crate::app_audio::tree_root(&table, webview_browser));
        let ours = |p: u32| {
            let r = crate::app_audio::tree_root(&table, p);
            r == own_root || wv_root == Some(r) || p == own
        };
        let sys = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        let key = |p: u32| process_image(p).and_then(|path| crate::app_audio::install_key(&path, &sys));
        let r = crate::app_audio::related_audio_root(&table, window_root, &pids, &ours, &key);
        if r.is_some() {
            crate::hlog!("share audio: the window is silent; using the same app's playing process");
        }
        r
    }

    /// The lower-cased exe file name of `pid` (None if it is gone).
    pub fn exe_of_pid(pid: u32) -> Option<String> {
        process_image(pid).map(|p| p.rsplit(['\\', '/']).next().unwrap_or("").to_lowercase())
    }

    // ── Video capture ─────────────────────────────────────────────────────

    struct Gpu {
        device: ID3D11Device,
        ctx: ID3D11DeviceContext,
        winrt: IDirect3DDevice,
    }

    /// A D3D11 device on `adapter` (None = the default GPU), or WARP (software).
    fn gpu_on(adapter: Option<windows::Win32::Graphics::Dxgi::IDXGIAdapter>, warp: bool) -> windows::core::Result<Gpu> {
        use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_UNKNOWN, D3D_DRIVER_TYPE_WARP};
        unsafe {
            let mut device = None;
            let mut ctx = None;
            let driver = if warp { D3D_DRIVER_TYPE_WARP } else if adapter.is_some() { D3D_DRIVER_TYPE_UNKNOWN } else { D3D_DRIVER_TYPE_HARDWARE };
            D3D11CreateDevice(
                adapter.as_ref(),
                driver,
                Default::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut ctx),
            )
            .or_else(|_| {
                // Some drivers (and WARP) refuse VIDEO_SUPPORT: the converter then sends BGRX.
                D3D11CreateDevice(adapter.as_ref(), driver, Default::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut device), None, Some(&mut ctx))
            })?;
            let device: ID3D11Device = device.ok_or_else(windows::core::Error::empty)?;
            let ctx = ctx.ok_or_else(windows::core::Error::empty)?;
            if let Ok(mt) = device.cast::<ID3D11Multithread>() {
                let _ = mt.SetMultithreadProtected(true);
            }
            let dxgi: IDXGIDevice = device.cast()?;
            // The capture/convert/encode device's GPU queue priority (-7..7, 0 = default). Under a game at ~90 % GPU the
            // convert + encode submissions wait behind the game's work; a higher thread priority is the non-admin part of
            // what OBS gets by running elevated. Default 0 until the share rig scores it.
            let gp = GPU_THREAD_PRIO.load(Ordering::SeqCst);
            if gp != 0 {
                match dxgi.SetGPUThreadPriority(gp) {
                    Ok(()) => crate::hlog!("share: GPU thread priority {gp}"),
                    Err(e) => crate::hlog!("share: GPU thread priority {gp} refused ({e})"),
                }
            }
            let winrt: IDirect3DDevice = CreateDirect3D11DeviceFromDXGIDevice(&dxgi)?.cast()?;
            Ok(Gpu { device, ctx, winrt })
        }
    }

    fn capture_item(src: SourceRef) -> windows::core::Result<GraphicsCaptureItem> {
        let interop = windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
        unsafe {
            match src {
                SourceRef::Window(h) => interop.CreateForWindow(HWND(h as usize as *mut _)),
                SourceRef::Screen(i) => {
                    let m = monitors().get(i as usize).map(|m| m.0).ok_or_else(windows::core::Error::empty)?;
                    interop.CreateForMonitor(m)
                }
            }
        }
    }

    /// Staging textures in flight (the readback reads the OLDEST while the GPU fills a newer one).
    const STAGE_RING: usize = 3;

    /// A frame held back (over the fps cap) is sent after the source has been quiet this long.
    const HOLD_GRACE: Duration = Duration::from_millis(25);

    /// What a submitted frame needs when it is read back.
    struct Pending {
        w: u32,
        h: u32,
        fmt: u32,
        ts_us: f64,
        /// When the capture handed the frame over (pipeline latency is measured from here).
        arrived: Instant,
    }

    enum Read {
        /// Nothing submitted.
        Empty,
        /// The GPU has not finished the oldest frame yet (non-blocking read only).
        NotReady,
        Done,
    }

    /// Scale + BGRA→NV12 on the GPU; the result is read back through a small ring of staging textures.
    ///
    /// Per frame: `stash` (GPU copy of the captured surface into our own texture, which the capture may then
    /// recycle), `submit` (GPU scale/convert + copy into a FREE staging texture; nothing waits), and, one
    /// or more frames later, `read_oldest` (CPU `Map` of the oldest staging texture, which the GPU finished
    /// long ago, straight into the shared-buffer slot). No per-frame allocation: the textures, the video
    /// processor and its input view are created once per size.
    struct Converter {
        in_tex: Option<(ID3D11Texture2D, u32, u32)>,
        /// The video processor's view of `in_tex` (created once per `in_tex` / processor).
        in_view: Option<ID3D11VideoProcessorInputView>,
        vp: Option<VideoPath>,
        ring: crate::frame_path::StageRing<ID3D11Texture2D, Pending>,
        ring_key: Option<(u32, u32, u32)>, // w, h, fmt of the textures in `ring`
        nv12_ok: bool,
        /// Output views of the encoder's own slot textures (keyed by texture pointer): the video processor writes straight into them.
        slot_views: Vec<(usize, ID3D11VideoProcessorOutputView)>,
    }

    struct VideoPath {
        vdev: ID3D11VideoDevice,
        vctx: ID3D11VideoContext,
        en: ID3D11VideoProcessorEnumerator,
        proc_: ID3D11VideoProcessor,
        out: ID3D11Texture2D,
        out_view: ID3D11VideoProcessorOutputView,
        key: (u32, u32, u32, u32),
    }

    impl Converter {
        fn new() -> Self {
            Converter { in_tex: None, in_view: None, vp: None, ring: crate::frame_path::StageRing::new(STAGE_RING), ring_key: None, nv12_ok: true, slot_views: Vec::new() }
        }

        /// No staging texture is free and none may be created: the readback is behind.
        fn ring_full(&self) -> bool {
            !self.ring.can_grow() && !self.ring.has_free()
        }

        fn tex(dev: &ID3D11Device, w: u32, h: u32, fmt: windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT, usage: D3D11_USAGE, bind: u32, cpu: u32) -> windows::core::Result<ID3D11Texture2D> {
            let desc = D3D11_TEXTURE2D_DESC {
                Width: w,
                Height: h,
                MipLevels: 1,
                ArraySize: 1,
                Format: fmt,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: usage,
                BindFlags: bind,
                CPUAccessFlags: cpu,
                MiscFlags: 0,
            };
            let mut t = None;
            unsafe { dev.CreateTexture2D(&desc, None, Some(&mut t))? };
            t.ok_or_else(windows::core::Error::empty)
        }

        fn video_path(&mut self, g: &Gpu, iw: u32, ih: u32, ow: u32, oh: u32) -> windows::core::Result<()> {
            if self.vp.as_ref().map(|v| v.key) == Some((iw, ih, ow, oh)) {
                return Ok(());
            }
            self.vp = None;
            self.in_view = None;
            self.slot_views.clear();
            unsafe {
                let vdev: ID3D11VideoDevice = g.device.cast()?;
                let vctx: ID3D11VideoContext = g.ctx.cast()?;
                let desc = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
                    InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
                    InputFrameRate: DXGI_RATIONAL { Numerator: 60, Denominator: 1 },
                    InputWidth: iw,
                    InputHeight: ih,
                    OutputFrameRate: DXGI_RATIONAL { Numerator: 60, Denominator: 1 },
                    OutputWidth: ow,
                    OutputHeight: oh,
                    Usage: D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
                };
                let en = vdev.CreateVideoProcessorEnumerator(&desc)?;
                let proc_ = vdev.CreateVideoProcessor(&en, 0)?;
                let out = Self::tex(&g.device, ow, oh, DXGI_FORMAT_NV12, D3D11_USAGE_DEFAULT, D3D11_BIND_RENDER_TARGET.0 as u32, 0)?;
                let ovd = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
                    Anonymous: D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPOV { MipSlice: 0 } },
                };
                let mut out_view = None;
                vdev.CreateVideoProcessorOutputView(&out, &en, &ovd, Some(&mut out_view))?;
                let out_view = out_view.ok_or_else(windows::core::Error::empty)?;
                // Input: full-range RGB. Output: BT.709 limited-range YCbCr (bit 2 = 709
                // matrix, bits 4-5 = nominal range 16-235) — what the shim tells VideoFrame.
                vctx.VideoProcessorSetStreamColorSpace(&proc_, 0, &D3D11_VIDEO_PROCESSOR_COLOR_SPACE { _bitfield: 0 });
                vctx.VideoProcessorSetOutputColorSpace(&proc_, &D3D11_VIDEO_PROCESSOR_COLOR_SPACE { _bitfield: (1 << 2) | (1 << 4) });
                vctx.VideoProcessorSetStreamFrameFormat(&proc_, 0, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
                vctx.VideoProcessorSetStreamAutoProcessingMode(&proc_, 0, false);
                let src = RECT { left: 0, top: 0, right: iw as i32, bottom: ih as i32 };
                let dst = RECT { left: 0, top: 0, right: ow as i32, bottom: oh as i32 };
                vctx.VideoProcessorSetStreamSourceRect(&proc_, 0, true, Some(&src));
                vctx.VideoProcessorSetStreamDestRect(&proc_, 0, true, Some(&dst));
                vctx.VideoProcessorSetOutputTargetRect(&proc_, true, Some(&dst));
                self.vp = Some(VideoPath { vdev, vctx, en, proc_, out, out_view, key: (iw, ih, ow, oh) });
            }
            Ok(())
        }

        /// GPU copy of `content` (cw×ch at the top-left of `src`) into our own texture, so the capture can
        /// recycle `src` at once. No CPU work, no waiting.
        fn stash(&mut self, g: &Gpu, src: &ID3D11Texture2D, cw: u32, ch: u32) -> windows::core::Result<()> {
            unsafe {
                if self.in_tex.as_ref().map(|t| (t.1, t.2)) != Some((cw, ch)) {
                    let t = Self::tex(&g.device, cw, ch, DXGI_FORMAT_B8G8R8A8_UNORM, D3D11_USAGE_DEFAULT, (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32, 0)?;
                    self.in_tex = Some((t, cw, ch));
                    self.in_view = None;
                }
                let input = &self.in_tex.as_ref().unwrap().0;
                let bx = D3D11_BOX { left: 0, top: 0, front: 0, right: cw, bottom: ch, back: 1 };
                g.ctx.CopySubresourceRegion(input, 0, 0, 0, 0, src, 0, Some(&bx));
            }
            Ok(())
        }

        /// Scale + convert the stashed frame on the GPU into a free staging texture. `Ok(false)` = the
        /// readback is behind (every staging texture holds a frame): nothing was queued, drop or hold it.
        fn submit(&mut self, g: &Gpu, cfg: CaptureCfg, meta: impl FnOnce(u32, u32, u32) -> Pending) -> windows::core::Result<bool> {
            let Some((input, cw, ch)) = self.in_tex.clone() else { return Ok(false) };
            if self.ring_full() {
                return Ok(false);
            }
            let (ow, oh) = fit_output(cw, ch, cfg.max_w, cfg.max_h);
            unsafe {
                // scale + convert (or the plain BGRX fallback)
                let mut fmt = FMT_BGRX;
                let (mut fw, mut fh) = (cw & !1, ch & !1);
                if self.nv12_ok {
                    match self.video_path(g, cw, ch, ow, oh).and_then(|_| self.blit(&input)) {
                        Ok(()) => {
                            fmt = FMT_NV12;
                            (fw, fh) = (ow, oh);
                        }
                        Err(e) => {
                            crate::hlog!("share: video processor unavailable ({e}); sending BGRX");
                            self.nv12_ok = false;
                            self.vp = None;
                            self.in_view = None;
                        }
                    }
                }

                // a free staging texture of the right size (a size change retires the free ones)
                let key = (fw, fh, fmt);
                if self.ring_key != Some(key) {
                    self.ring.drop_free();
                    self.ring_key = Some(key);
                }
                let staging = match self.ring.take_free() {
                    Some(t) => t,
                    None if self.ring.can_grow() => {
                        let f = if fmt == FMT_NV12 { DXGI_FORMAT_NV12 } else { DXGI_FORMAT_B8G8R8A8_UNORM };
                        Self::tex(&g.device, fw, fh, f, D3D11_USAGE_STAGING, 0, D3D11_CPU_ACCESS_READ.0 as u32)?
                    }
                    None => return Ok(false),
                };
                if fmt == FMT_NV12 {
                    g.ctx.CopyResource(&staging, &self.vp.as_ref().unwrap().out);
                } else {
                    let bx = D3D11_BOX { left: 0, top: 0, front: 0, right: fw, bottom: fh, back: 1 };
                    g.ctx.CopySubresourceRegion(&staging, 0, 0, 0, 0, &input, 0, Some(&bx));
                }
                self.ring.push_pending(staging, meta(fw, fh, fmt));
            }
            Ok(true)
        }

        /// Reads the OLDEST submitted frame, if the GPU is done with it (`blocking = false`: never waits),
        /// and hands the mapped surface to `f`. The texture goes back to the ring afterwards.
        fn read_oldest(&mut self, g: &Gpu, blocking: bool, f: impl FnOnce(&Pending, &[u8], usize)) -> windows::core::Result<Read> {
            use windows::Win32::Graphics::Dxgi::DXGI_ERROR_WAS_STILL_DRAWING;
            let Some((tex, _)) = self.ring.oldest() else { return Ok(Read::Empty) };
            let tex = tex.clone();
            let flags = if blocking { 0 } else { D3D11_MAP_FLAG_DO_NOT_WAIT.0 as u32 };
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            if let Err(e) = unsafe { g.ctx.Map(&tex, 0, D3D11_MAP_READ, flags, Some(&mut map)) } {
                if e.code() == DXGI_ERROR_WAS_STILL_DRAWING {
                    return Ok(Read::NotReady);
                }
                // This frame cannot be read: forget it (its texture is dropped with it).
                let _ = self.ring.pop_oldest();
                self.ring_key = None;
                return Err(e);
            }
            let (t, meta) = self.ring.pop_oldest().expect("oldest was just seen");
            let pitch = map.RowPitch as usize;
            let len = crate::frame_path::src_len(pitch, meta.w, meta.h, meta.fmt);
            let data = unsafe { std::slice::from_raw_parts(map.pData as *const u8, len) };
            f(&meta, data, pitch);
            unsafe { g.ctx.Unmap(&tex, 0) };
            if self.ring_key == Some((meta.w, meta.h, meta.fmt)) {
                self.ring.give_back(t);
            }
            Ok(Read::Done)
        }

        unsafe fn blit(&mut self, input: &ID3D11Texture2D) -> windows::core::Result<()> {
            self.blit_to(input, None)
        }

        /// The blit, optionally straight into `dst` (an NV12 render-target texture of the output size) instead of the converter's own output.
        unsafe fn blit_to(&mut self, input: &ID3D11Texture2D, dst: Option<&ID3D11Texture2D>) -> windows::core::Result<()> {
            use windows::core::Interface;
            let out_view = match dst {
                None => self.vp.as_ref().unwrap().out_view.clone(),
                Some(t) => {
                    let key = t.as_raw() as usize;
                    if let Some((_, v)) = self.slot_views.iter().find(|(k, _)| *k == key) {
                        v.clone()
                    } else {
                        let vp = self.vp.as_ref().unwrap();
                        let ovd = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                            ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
                            Anonymous: D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPOV { MipSlice: 0 } },
                        };
                        let mut v = None;
                        vp.vdev.CreateVideoProcessorOutputView(t, &vp.en, &ovd, Some(&mut v))?;
                        let v = v.ok_or_else(windows::core::Error::empty)?;
                        self.slot_views.push((key, v.clone()));
                        v
                    }
                }
            };
            let vp = self.vp.as_ref().unwrap();
            if self.in_view.is_none() {
                let ivd = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
                    FourCC: 0,
                    ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
                    Anonymous: D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPIV { MipSlice: 0, ArraySlice: 0 } },
                };
                let mut iv = None;
                vp.vdev.CreateVideoProcessorInputView(input, &vp.en, &ivd, Some(&mut iv))?;
                self.in_view = iv;
            }
            let stream = D3D11_VIDEO_PROCESSOR_STREAM {
                Enable: true.into(),
                pInputSurface: std::mem::ManuallyDrop::new(self.in_view.clone()),
                ..Default::default()
            };
            let mut streams = [stream];
            let r = vp.vctx.VideoProcessorBlt(&vp.proc_, &out_view, 0, &streams);
            std::mem::ManuallyDrop::drop(&mut streams[0].pInputSurface);
            r
        }
    }

    // ── Capture: three methods, one delivery path, a supervisor ───────────
    //
    // See capture_plan.rs for why. Every method ends in `Lane::deliver` (its
    // own D3D11 device + converter, so a method on another GPU or on WARP is
    // self-contained) or, with no device at all, `Out::deliver_cpu`.

    use crate::capture_guard::{spawn_frame_worker, FrameWork, Health, Step};
    use crate::capture_plan::{self, Method, Watchdog};
    use crate::share_memory::{default_wgc_mode, ShareMemory, WgcMode};
    use std::sync::atomic::AtomicU8;
    use std::time::{Duration, Instant};

    /// Test aid (Ctrl+Alt+Shift+F8): the method a NEW share tries first. 0 = automatic.
    pub static FORCED_METHOD: AtomicU8 = AtomicU8::new(0);
    /// `IDXGIDevice::SetGPUThreadPriority` for the share's D3D11 device (see `gpu_on`).
    /// Rig knob: 1 = keep the old extra copy into the encoder slot.
    pub static DIRECT_OFF: AtomicBool = AtomicBool::new(false);
    pub static GPU_THREAD_PRIO: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);

    pub fn cycle_forced_method() -> &'static str {
        let next = (FORCED_METHOD.load(Ordering::SeqCst) + 1) % 4;
        FORCED_METHOD.store(next, Ordering::SeqCst);
        forced_name(next)
    }
    fn forced_name(v: u8) -> &'static str {
        match v { 1 => "wgc", 2 => "dxgi", 3 => "gdi", _ => "auto" }
    }
    fn forced_method() -> Option<Method> {
        Method::parse(forced_name(FORCED_METHOD.load(Ordering::SeqCst)))
    }

    /// The session-wide output: the sink, the fps gate and the clock.
    struct Out {
        sink: Box<dyn FnMut(Frame<'_>) + Send>,
        started: Instant,
        pacer: FpsPacer,
        /// A native (host-encoded) session: frames go to the GPU encoder (crate::share_encode), never to `sink`.
        native: Option<Arc<crate::share_encode::Shared>>,
    }

    impl Out {
        /// True when a frame now would be ahead of the asked fps (see [`FpsPacer`]).
        fn gated(&self, _cfg: &CaptureCfg, now: Instant) -> bool {
            self.pacer.gated(now.saturating_duration_since(self.started))
        }

        /// How long until the fps gate opens (zero = open now).
        fn gate_wait(&self, _cfg: &CaptureCfg, now: Instant) -> Duration {
            self.pacer.wait(now.saturating_duration_since(self.started))
        }

        /// A frame went out at `at`.
        fn mark_sent(&mut self, cfg: &CaptureCfg, at: Instant) {
            let t = at.saturating_duration_since(self.started);
            self.pacer.sent(t, cfg.fps);
        }

        fn ts_us(&self) -> f64 {
            self.started.elapsed().as_secs_f64() * 1e6
        }

        /// No GPU at all: send BGRX straight from a top-down 32-bit buffer (cropped to even sides by the pitch-aware
        /// copy into the shared buffer; nothing is repacked here).
        fn deliver_cpu(&mut self, cfg: &CaptureCfg, health: &Health, bgra: &[u8], w: u32, h: u32) {
            if let Some(n) = &self.native {
                // No D3D11 device at all: nothing to encode on. The page restarts the share the normal way.
                health.while_live(|| n.end("no_gpu"));
                return;
            }
            let (fw, fh) = (w & !1, h & !1);
            if fw < 2 || fh < 2 {
                return;
            }
            self.mark_sent(cfg, Instant::now());
            let ts = self.ts_us();
            health.while_live(|| (self.sink)(Frame { width: fw, height: fh, format: FMT_BGRX, ts_us: ts, data: bgra, pitch: w as usize * 4 }));
            health.ok();
        }
    }

    /// Per-frame timings of the live (or last) share, for `getScreenCaptureTiming`.
    static TIMING: Mutex<crate::frame_path::TimingRing> = Mutex::new(crate::frame_path::TimingRing::new());

    /// `screenshare:get-capture-timing`: the summary over the newest `window` frames, or None.
    pub fn capture_timing(window: usize) -> Option<serde_json::Value> {
        let mut v = TIMING.lock().ok()?.summarize(window)?;
        // How long the WGC callback itself holds a pool buffer (rig diagnosis, 2026-12-14): average, worst, and how many ran over 4 / 8 ms.
        let n = CB_N.load(Ordering::Relaxed).max(1);
        if let Some(o) = v.as_object_mut() {
            o.insert("cbMsAvg".into(), serde_json::json!(CB_US.load(Ordering::Relaxed) as f64 / n as f64 / 1000.0));
            o.insert("cbMsMax".into(), serde_json::json!(CB_MAX_US.load(Ordering::Relaxed) as f64 / 1000.0));
            o.insert("cbOver4".into(), serde_json::json!(CB_OVER4.load(Ordering::Relaxed)));
            o.insert("cbOver8".into(), serde_json::json!(CB_OVER8.load(Ordering::Relaxed)));
            o.insert("cbCount".into(), serde_json::json!(n));
        }
        Some(v)
    }
    static CB_N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    static CB_US: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    static CB_MAX_US: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    static CB_OVER4: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    static CB_OVER8: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    fn cb_note(us: u64) {
        CB_N.fetch_add(1, Ordering::Relaxed);
        CB_US.fetch_add(us, Ordering::Relaxed);
        CB_MAX_US.fetch_max(us, Ordering::Relaxed);
        if us > 4000 { CB_OVER4.fetch_add(1, Ordering::Relaxed); }
        if us > 8000 { CB_OVER8.fetch_add(1, Ordering::Relaxed); }
    }

    fn timing_poll(at: Duration, taken: bool, grab: Duration) {
        if let Ok(mut t) = TIMING.lock() {
            t.note_poll(at.as_micros() as u64, taken, grab.as_secs_f64() * 1000.0);
        }
    }

    /// A device + its converter. D3D11 devices are free-threaded and the context is
    /// multithread-protected, so a lane may move between threads.
    struct Lane {
        g: Gpu,
        conv: Converter,
        /// The newest frame was not submitted (over the fps cap, or the readback was behind) but is still
        /// stashed in `conv.in_tex`: send it when the gate opens, so a source that goes still right after
        /// a burst still ends on its last picture (content size, and since when it has been held).
        held: Option<(u32, u32, Instant)>,
        /// true: the readback of a frame happens on a LATER call (`tick`), never waiting for the GPU.
        /// false (GDI): read straight away, blocking, as before.
        pipelined: bool,
        /// Native (host-encoded) session only: this lane's encoders (they live on this lane's device).
        native: Option<NativeLane>,
    }
    unsafe impl Send for Lane {}

    /// A native session's per-device state: the full-layer encoder, the lighter copy (its own scaler + encoder),
    /// and the sharer's preview pictures.
    #[derive(Default)]
    struct NativeLane {
        full: Option<crate::share_encode::LaneEncoder>,
        low: Option<(Scaler, crate::share_encode::LaneEncoder, crate::share_encode::LowReq)>,
        low_last: Option<Instant>,
        preview: Option<Previewer>,
        /// (vendor id, adapter description) of this lane's device.
        adapter: Option<(u32, String)>,
    }

    /// A D3D11 video processor from one input size to one output size/format (the lighter copy's NV12, the
    /// preview's BGRA). Same set-up as `Converter::video_path`, parameterised by the output format.
    struct Scaler {
        vdev: ID3D11VideoDevice,
        vctx: ID3D11VideoContext,
        en: ID3D11VideoProcessorEnumerator,
        proc_: ID3D11VideoProcessor,
        out: ID3D11Texture2D,
        out_view: ID3D11VideoProcessorOutputView,
        in_view: Option<(ID3D11VideoProcessorInputView, usize)>,
        key: (u32, u32, u32, u32),
    }

    impl Scaler {
        fn new(g: &Gpu, iw: u32, ih: u32, ow: u32, oh: u32, fmt: windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT) -> windows::core::Result<Self> {
            unsafe {
                let vdev: ID3D11VideoDevice = g.device.cast()?;
                let vctx: ID3D11VideoContext = g.ctx.cast()?;
                let desc = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
                    InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
                    InputFrameRate: DXGI_RATIONAL { Numerator: 60, Denominator: 1 },
                    InputWidth: iw,
                    InputHeight: ih,
                    OutputFrameRate: DXGI_RATIONAL { Numerator: 60, Denominator: 1 },
                    OutputWidth: ow,
                    OutputHeight: oh,
                    Usage: D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
                };
                let en = vdev.CreateVideoProcessorEnumerator(&desc)?;
                let proc_ = vdev.CreateVideoProcessor(&en, 0)?;
                let out = Converter::tex(&g.device, ow, oh, fmt, D3D11_USAGE_DEFAULT, D3D11_BIND_RENDER_TARGET.0 as u32, 0)?;
                let ovd = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
                    Anonymous: D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPOV { MipSlice: 0 } },
                };
                let mut out_view = None;
                vdev.CreateVideoProcessorOutputView(&out, &en, &ovd, Some(&mut out_view))?;
                let out_view = out_view.ok_or_else(windows::core::Error::empty)?;
                vctx.VideoProcessorSetStreamColorSpace(&proc_, 0, &D3D11_VIDEO_PROCESSOR_COLOR_SPACE { _bitfield: 0 });
                let yuv = fmt == DXGI_FORMAT_NV12;
                // NV12: BT.709 limited range, exactly as the full layer. BGRA (preview): full-range RGB.
                vctx.VideoProcessorSetOutputColorSpace(&proc_, &D3D11_VIDEO_PROCESSOR_COLOR_SPACE { _bitfield: if yuv { (1 << 2) | (1 << 4) } else { 0 } });
                vctx.VideoProcessorSetStreamFrameFormat(&proc_, 0, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
                vctx.VideoProcessorSetStreamAutoProcessingMode(&proc_, 0, false);
                let src = RECT { left: 0, top: 0, right: iw as i32, bottom: ih as i32 };
                let dst = RECT { left: 0, top: 0, right: ow as i32, bottom: oh as i32 };
                vctx.VideoProcessorSetStreamSourceRect(&proc_, 0, true, Some(&src));
                vctx.VideoProcessorSetStreamDestRect(&proc_, 0, true, Some(&dst));
                vctx.VideoProcessorSetOutputTargetRect(&proc_, true, Some(&dst));
                Ok(Scaler { vdev, vctx, en, proc_, out, out_view, in_view: None, key: (iw, ih, ow, oh) })
            }
        }

        fn blit(&mut self, input: &ID3D11Texture2D) -> windows::core::Result<()> {
            unsafe {
                let id = input.as_raw() as usize;
                if self.in_view.as_ref().map(|v| v.1) != Some(id) {
                    let ivd = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
                        FourCC: 0,
                        ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
                        Anonymous: D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPIV { MipSlice: 0, ArraySlice: 0 } },
                    };
                    let mut iv = None;
                    self.vdev.CreateVideoProcessorInputView(input, &self.en, &ivd, Some(&mut iv))?;
                    self.in_view = iv.map(|v| (v, id));
                }
                let stream = D3D11_VIDEO_PROCESSOR_STREAM {
                    Enable: true.into(),
                    pInputSurface: std::mem::ManuallyDrop::new(self.in_view.as_ref().map(|v| v.0.clone())),
                    ..Default::default()
                };
                let mut streams = [stream];
                let r = self.vctx.VideoProcessorBlt(&self.proc_, &self.out_view, 0, &streams);
                std::mem::ManuallyDrop::drop(&mut streams[0].pInputSurface);
                r
            }
        }
    }

    /// The sharer's own preview pictures (nativeSharePreview.ts): a small BGRA copy, read back without waiting.
    struct Previewer {
        scaler: Scaler,
        staging: ID3D11Texture2D,
        /// A picture copied to `staging` and not yet read: (capture time).
        queued: Option<u64>,
        last: Option<Instant>,
    }

    /// What `Lane::tick` wants next.
    enum Wake {
        /// Nothing in flight.
        Idle,
        /// Call `tick` again after this long.
        After(Duration),
    }

    impl Lane {
        fn new(g: Gpu, pipelined: bool) -> Self {
            Lane { g, conv: Converter::new(), held: None, pipelined, native: None }
        }

        fn has_work(&self) -> bool {
            self.held.is_some() || self.conv.ring.pending_len() > 0
        }

        fn lost(&self, e: &windows::core::Error, health: &Health) {
            if e.code() == windows::Win32::Graphics::Dxgi::DXGI_ERROR_DEVICE_REMOVED || e.code() == windows::Win32::Graphics::Dxgi::DXGI_ERROR_DEVICE_RESET {
                crate::hlog!("share: GPU device lost ({e})");
                health.fatal.store(true, Ordering::SeqCst);
            }
        }

        /// Takes a captured frame (content `cw`×`ch` at the top-left of `tex`): GPU-copies it, and submits it
        /// unless the fps cap says it is too soon (`force` skips the cap). Never waits for the GPU. Returns
        /// whether the frame was submitted.
        #[allow(clippy::too_many_arguments)] // the session's three shared handles + the frame
        fn ingest(&mut self, out: &Mutex<Out>, health: &Arc<Health>, cfg: &Mutex<CaptureCfg>, tex: &ID3D11Texture2D, cw: u32, ch: u32, force: bool) -> bool {
            if health.retired() {
                return false; // another method has taken over
            }
            health.note_arrival();
            let _step = health.enter(Step::Frame);
            let c = *cfg.lock().unwrap();
            let arrived = Instant::now();
            let (gated, ts, at) = {
                let o = out.lock().unwrap();
                (!force && o.gated(&c, arrived), o.ts_us(), arrived.duration_since(o.started))
            };
            if let Err(e) = self.conv.stash(&self.g, tex, cw, ch) {
                self.frame_failed(&e, health, cw, ch);
                return false;
            }
            if gated {
                self.held = Some((cw, ch, arrived));
                timing_poll(at, false, arrived.elapsed());
                return false;
            }
            let native = out.lock().unwrap().native.clone();
            let submitted = match &native {
                Some(n) => self.native_submit(n, health, c),
                None => self.conv.submit(&self.g, c, |w, h, fmt| Pending { w, h, fmt, ts_us: ts, arrived }),
            };
            let ok = match submitted {
                Ok(true) => {
                    self.held = None;
                    out.lock().unwrap().mark_sent(&c, arrived);
                    true
                }
                Ok(false) => {
                    self.held = Some((cw, ch, arrived)); // the readback is behind: this picture waits for a free texture
                    false
                }
                Err(e) => {
                    self.frame_failed(&e, health, cw, ch);
                    false
                }
            };
            timing_poll(at, ok, arrived.elapsed());
            // The previous frame is almost always finished by now: send it from here, without waiting.
            self.tick(out, health, cfg, !self.pipelined);
            ok
        }

        /// Native session: scale + convert the stashed frame on the GPU (the same video processor as the normal
        /// path), copy it into a free encoder texture and hand it to the hardware encoder. No readback. `Ok(false)` =
        /// the encoder is behind (every pool texture busy): the frame is held like a readback that is behind.
        ///
        /// Everything it tells the session goes through `health.while_live`: a lane the supervisor has replaced (it may have been waiting for
        /// its encoder all the while) must not end the session the next method keeps running.
        fn native_submit(&mut self, sh: &Arc<crate::share_encode::Shared>, health: &Arc<Health>, c: CaptureCfg) -> windows::core::Result<bool> {
            use crate::share_encode::{encoder_short_name, Layer, LaneEncoder};
            if sh.dead.load(Ordering::SeqCst) {
                return Ok(true); // ended: swallow frames until the host stops the capture
            }
            let Some((input, cw, ch)) = self.conv.in_tex.clone() else { return Ok(false) };
            let ablate = NATIVE_ABLATE.load(Ordering::Relaxed);
            if ablate == 1 {
                health.ok();
                return Ok(true);
            }
            let (ow, oh) = fit_output(cw, ch, c.max_w, c.max_h);
            if ow < 16 || oh < 16 {
                return Ok(true); // a sliver of a window: nothing worth encoding (the last picture stays)
            }
            // Steady state: the converter writes straight into a free encoder slot (no second full-frame copy).
            let direct = if ablate == 0 && !DIRECT_OFF.load(Ordering::Relaxed) {
                self.native.as_ref().and_then(|nl| nl.full.as_ref()).filter(|e| (e.w, e.h) == (ow, oh) && e.alive()).and_then(|e| e.free_slot().map(|(s, t)| (s, t.clone())))
            } else {
                None
            };
            if direct.is_none() && self.native.as_ref().and_then(|nl| nl.full.as_ref()).map(|e| (e.w, e.h) == (ow, oh) && e.alive()).unwrap_or(false) && ablate == 0 && !DIRECT_OFF.load(Ordering::Relaxed) {
                return Ok(false); // encoder busy: no free slot
            }
            if let Err(e) = self.conv.video_path(&self.g, cw, ch, ow, oh).and_then(|_| unsafe { self.conv.blit_to(&input, direct.as_ref().map(|d| &d.1)) }) {
                // The normal path would fall back to BGRX; a native session has no such fallback.
                health.while_live(|| sh.end(&format!("no_video_processor:{e}")));
                return Err(e);
            }
            if ablate == 2 {
                health.ok();
                return Ok(true);
            }
            let nl = self.native.get_or_insert_with(NativeLane::default);
            if nl.adapter.is_none() {
                nl.adapter = Some(crate::share_encode::adapter_of(&self.g.device).map(|a| (a.1, a.2)).unwrap_or_default());
            }
            let (vendor, gpu) = nl.adapter.clone().unwrap_or_default();
            if nl.full.as_ref().map(|e| (e.w, e.h, e.alive())) != Some((ow, oh, true)) {
                self.conv.slot_views.clear();
                nl.full = None; // a new size (or a dead encoder thread): a new encoder; the page sees a new format and an IDR
                let open_t0 = Instant::now();
                let opened = {
                    let _step = health.enter(Step::Encoder);
                    LaneEncoder::new(&self.g.device, ow, oh, Layer::Full, sh.clone(), None, health.clone())
                };
                match opened {
                    Ok(e) => {
                        crate::hlog!("native share: encoder '{}' {}x{} on {} (direct NVENC: {})", e.name, ow, oh, gpu, e.nvenc);
                        // The truthful name: an NVIDIA GPU whose NVENC did not open runs Media Foundation, and says so.
                        let short = if e.nvenc { "nvenc" } else if vendor == 0x10de { "mft" } else { encoder_short_name(vendor) };
                        let why = crate::share_encode::NV_REASON.lock().unwrap().clone();
                        let announced = health.while_live(|| {
                            sh.enc_open_ms.store(open_t0.elapsed().as_millis().min(u32::MAX as u128) as u32, Ordering::Relaxed);
                            *sh.backend.lock().unwrap() = (e.nvenc, e.name.clone(), why);
                            sh.format((cw, ch), (ow, oh), short, &gpu);
                        });
                        if announced.is_none() {
                            return Ok(true); // replaced while it was opening: this encoder goes again
                        }
                        nl.full = Some(e);
                    }
                    Err(e) => {
                        health.while_live(|| sh.end(&format!("encoder_unavailable:{}", e.chars().take(120).collect::<String>())));
                        return Ok(true);
                    }
                }
            }
            let enc = nl.full.as_ref().unwrap();
            let slot = if let Some((s, _)) = &direct {
                *s
            } else {
                let Some((slot, tex)) = enc.free_slot() else { return Ok(false) };
                if ablate == 5 {
                    health.ok();
                    return Ok(true); // encoder open and idle, no copy
                }
                unsafe { self.g.ctx.CopyResource(tex, &self.conv.vp.as_ref().unwrap().out) };
                slot
            };
            if enc.nvenc && ablate != 3 {
                // NVENC reads the texture from its own queue: the copy must be on the GPU's way before the encoder is told.
                unsafe { self.g.ctx.Flush() };
            }
            let now_us = sh.now_us();
            if ablate == 4 {
                health.ok();
                return Ok(true); // copy into the encoder texture, but never hand it to the encoder
            }
            enc.submit(slot, now_us);
            health.ok();

            // The lighter copy: its own scale of the same stashed frame, at its own (lower) frame rate.
            let want_low = *sh.low.lock().unwrap();
            match want_low {
                None => nl.low = None,
                Some(lr) => {
                    let (lw, lh) = (lr.w.min(ow) & !1, lr.h.min(oh) & !1);
                    let stale = nl.low.as_ref().map(|(s, e, r)| s.key != (cw, ch, lw, lh) || *r != lr || !e.alive()).unwrap_or(true);
                    if stale && !sh.low_failed.load(Ordering::SeqCst) {
                        nl.low = None;
                        let made = {
                            let _step = health.enter(Step::Encoder);
                            Scaler::new(&self.g, cw, ch, lw, lh, DXGI_FORMAT_NV12)
                                .map_err(|e| e.to_string())
                                .and_then(|s| LaneEncoder::new(&self.g.device, lw, lh, Layer::Low, sh.clone(), Some(lr), health.clone()).map(|e| (s, e)))
                        };
                        match made {
                            Ok((s, e)) => {
                                health.while_live(|| sh.event(serde_json::json!({ "event": "low", "state": "on", "reason": "asked", "w": lw, "h": lh })));
                                nl.low = Some((s, e, lr));
                            }
                            Err(e) => {
                                health.while_live(|| sh.low_failed(if e.contains("no_hw_encoder") || e.contains("encoder_open") { "session_limit" } else { "open_error" }, &e));
                            }
                        }
                    }
                    let due = nl.low_last.is_none_or(|t| t.elapsed() >= Duration::from_secs_f64(0.9 / lr.fps.max(1) as f64));
                    if let (true, Some((s, e, _))) = (due, nl.low.as_mut()) {
                        if let Some((ls, lt)) = e.free_slot() {
                            let lt = lt.clone();
                            if s.blit(&input).is_ok() {
                                unsafe { self.g.ctx.CopyResource(&lt, &s.out) };
                                if e.nvenc {
                                    unsafe { self.g.ctx.Flush() };
                                }
                                e.submit(ls, now_us);
                                nl.low_last = Some(Instant::now());
                            }
                        }
                    }
                }
            }

            // The sharer's own preview (only while a tile shows it).
            let want_prev = *sh.preview.lock().unwrap();
            match want_prev {
                None => nl.preview = None,
                Some((pw, pfps)) => {
                    let ph = ((pw as u64 * ch as u64 / cw.max(1) as u64) as u32).clamp(2, crate::share_encode::PREVIEW_MAX_W) & !1;
                    let pw = pw.min(cw & !1).max(2);
                    let ph = ph.min(ch & !1).max(2);
                    if nl.preview.as_ref().map(|p| p.scaler.key) != Some((cw, ch, pw, ph)) {
                        nl.preview = Scaler::new(&self.g, cw, ch, pw, ph, DXGI_FORMAT_B8G8R8A8_UNORM)
                            .and_then(|scaler| {
                                let staging = Converter::tex(&self.g.device, pw, ph, DXGI_FORMAT_B8G8R8A8_UNORM, D3D11_USAGE_STAGING, 0, D3D11_CPU_ACCESS_READ.0 as u32)?;
                                Ok(Previewer { scaler, staging, queued: None, last: None })
                            })
                            .ok();
                    }
                    if let Some(p) = nl.preview.as_mut() {
                        Self::preview_read(&self.g, p, sh);
                        let due = p.last.is_none_or(|t| t.elapsed() >= Duration::from_secs_f64(1.0 / pfps.max(1) as f64));
                        if due && p.queued.is_none() && p.scaler.blit(&input).is_ok() {
                            unsafe { self.g.ctx.CopyResource(&p.staging, &p.scaler.out) };
                            p.queued = Some(now_us);
                            p.last = Some(Instant::now());
                        }
                    }
                }
            }
            Ok(true)
        }

        /// The queued preview picture, if the GPU has finished it (never waits).
        fn preview_read(g: &Gpu, p: &mut Previewer, sh: &crate::share_encode::Shared) {
            use windows::Win32::Graphics::Dxgi::DXGI_ERROR_WAS_STILL_DRAWING;
            let Some(cap) = p.queued else { return };
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            match unsafe { g.ctx.Map(&p.staging, 0, D3D11_MAP_READ, D3D11_MAP_FLAG_DO_NOT_WAIT.0 as u32, Some(&mut map)) } {
                Ok(()) => {}
                Err(e) if e.code() == DXGI_ERROR_WAS_STILL_DRAWING => return,
                Err(_) => {
                    p.queued = None;
                    return;
                }
            }
            p.queued = None;
            let (_, _, w, h) = p.scaler.key;
            let pitch = map.RowPitch as usize;
            let data = unsafe { std::slice::from_raw_parts(map.pData as *const u8, pitch * (h as usize - 1) + w as usize * 4) };
            let payload = crate::share_encode::preview_payload(data, w, h, pitch);
            unsafe { g.ctx.Unmap(&p.staging, 0) };
            if let Some(pl) = payload {
                sh.emit(crate::share_encode::Out::Record { flags: crate::share_encode::FLAG_PREVIEW, capture_us: cap, done_us: sh.now_us(), data: &pl });
            }
        }

        fn frame_failed(&self, e: &windows::core::Error, health: &Health, cw: u32, ch: u32) {
            let n = health.err();
            if n <= 3 {
                crate::hlog!("share: frame dropped ({e}) content {cw}x{ch}");
            }
            self.lost(e, health);
        }

        /// Sends every submitted frame the GPU has finished (all of them, waiting if `blocking`), then
        /// submits the held frame if the fps gate is open and a staging texture is free. Returns when to call
        /// again.
        ///
        /// `out` is shared by every capture method of the share, so it is only ever held while a picture that is already in memory is handed
        /// on, never while the GPU is asked for one: a device that does not answer then stops this method, not all of them.
        fn tick(&mut self, out: &Mutex<Out>, health: &Arc<Health>, cfg: &Mutex<CaptureCfg>, blocking: bool) -> Wake {
            let _step = health.enter(Step::Readback);
            let c = *cfg.lock().unwrap();
            loop {
                let mut posted: Option<(f64, f64)> = None; // (copy ms, latency ms)
                let r = self.conv.read_oldest(&self.g, blocking, |m, data, pitch| {
                    let mut o = out.lock().unwrap();
                    let t0 = Instant::now();
                    health.while_live(|| (o.sink)(Frame { width: m.w, height: m.h, format: m.fmt, ts_us: m.ts_us, data, pitch }));
                    posted = Some((t0.elapsed().as_secs_f64() * 1000.0, m.arrived.elapsed().as_secs_f64() * 1000.0));
                });
                match r {
                    Ok(Read::Done) => {
                        health.ok();
                        if let (Some((copy, lat)), Ok(mut t)) = (posted, TIMING.lock()) {
                            t.note_readback(copy, lat);
                        }
                    }
                    Ok(Read::NotReady) => return Wake::After(Duration::from_millis(1)),
                    Ok(Read::Empty) => break,
                    Err(e) => self.frame_failed(&e, health, 0, 0),
                }
            }
            // The held picture: only once no fresher one has replaced it for HOLD_GRACE (during motion a newer
            // frame always does, and is sent instead), and the fps gate is open.
            if let Some((cw, ch, since)) = self.held {
                let now = Instant::now();
                let (gate, ts) = {
                    let o = out.lock().unwrap();
                    (o.gate_wait(&c, now), o.ts_us())
                };
                let wait = gate.max(HOLD_GRACE.saturating_sub(now.duration_since(since)));
                if !wait.is_zero() {
                    return Wake::After(wait);
                }
                let native = out.lock().unwrap().native.clone();
                let submitted = match &native {
                    Some(n) => self.native_submit(n, health, c),
                    None => self.conv.submit(&self.g, c, |w, h, fmt| Pending { w, h, fmt, ts_us: ts, arrived: now }),
                };
                match submitted {
                    Ok(true) => {
                        self.held = None;
                        out.lock().unwrap().mark_sent(&c, now);
                        return Wake::After(Duration::from_millis(1));
                    }
                    Ok(false) => return Wake::After(Duration::from_millis(2)),
                    Err(e) => {
                        self.held = None;
                        self.frame_failed(&e, health, cw, ch);
                    }
                }
            }
            if self.conv.ring.pending_len() > 0 { Wake::After(Duration::from_millis(1)) } else { Wake::Idle }
        }
    }

    /// A hardware device (on `adapter`, else the default one), else WARP (software).
    /// Test knob (the share rig's `--adapter-vendor 1002|8086|10de`): run the share on the first adapter of this vendor instead of the default
    /// one, so a PC with a second GPU (the gaming PC's AMD card) exercises that vendor's real encoder. 0 = the default adapter.
    pub static FORCE_VENDOR: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

    fn adapter_by_vendor(vendor: u32) -> Option<windows::Win32::Graphics::Dxgi::IDXGIAdapter> {
        use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE};
        let f = unsafe { CreateDXGIFactory1::<IDXGIFactory1>() }.ok()?;
        for i in 0..16u32 {
            let a = unsafe { f.EnumAdapters1(i) }.ok()?;
            let d = unsafe { a.GetDesc1() }.ok()?;
            if d.VendorId == vendor && d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 == 0 {
                return a.cast().ok();
            }
        }
        None
    }

    fn gpu_any(adapter: Option<&windows::Win32::Graphics::Dxgi::IDXGIAdapter1>) -> Result<Gpu, String> {
        let forced = if adapter.is_none() { adapter_by_vendor(FORCE_VENDOR.load(Ordering::SeqCst)).filter(|_| FORCE_VENDOR.load(Ordering::SeqCst) != 0) } else { None };
        if let Some(a) = forced {
            if let Ok(g) = gpu_on(Some(a), false) {
                return Ok(g);
            }
        }
        match gpu_on(adapter.map(|a| a.cast().unwrap()), false) {
            Ok(g) => Ok(g),
            Err(e) => {
                crate::hlog!("share: no hardware D3D11 device ({e}); using WARP (software)");
                gpu_on(None, true).map_err(|e2| format!("d3d11: {e}; warp: {e2}"))
            }
        }
    }

    fn src_rect(src: SourceRef) -> Option<RECT> {
        unsafe {
            match src {
                SourceRef::Screen(i) => monitors().get(i as usize).map(|m| m.1),
                SourceRef::Window(h) => {
                    let hwnd = HWND(h as usize as *mut _);
                    if !IsWindow(Some(hwnd)).as_bool() {
                        return None;
                    }
                    let mut r = RECT::default();
                    // The visible frame (no invisible resize borders), like WGC's item.
                    if DwmGetWindowAttribute(hwnd, windows::Win32::Graphics::Dwm::DWMWA_EXTENDED_FRAME_BOUNDS, &mut r as *mut _ as *mut _, std::mem::size_of::<RECT>() as u32).is_err() {
                        let _ = GetWindowRect(hwnd, &mut r);
                    }
                    Some(r)
                }
            }
        }
    }

    /// Whether the person at this PC can see a mouse pointer right now. A game that hides its pointer does it with
    /// `ShowCursor(FALSE)` (Windows then reports no SHOWING flag) or with `SetCursor(NULL)` (the flag stays set but
    /// there is no shape); in both the player sees none, so the share must not draw one either. Also false while
    /// the pointer is suppressed (touch / pen input). Owner report 2026-12-12: in a fullscreen game he saw no
    /// pointer but the viewers did.
    unsafe fn pointer_visible() -> bool {
        let mut ci = CURSORINFO { cbSize: std::mem::size_of::<CURSORINFO>() as u32, ..Default::default() };
        GetCursorInfo(&mut ci).is_ok()
            && ci.flags.0 & CURSOR_SHOWING.0 != 0
            && ci.flags.0 & CURSOR_SUPPRESSED.0 == 0
            && !ci.hCursor.is_invalid()
    }

    /// Draws the mouse pointer onto `hdc` whose (0,0) is `origin` on the desktop.
    unsafe fn draw_cursor(hdc: HDC, origin: (i32, i32)) {
        let mut ci = CURSORINFO { cbSize: std::mem::size_of::<CURSORINFO>() as u32, ..Default::default() };
        if GetCursorInfo(&mut ci).is_err() || ci.flags.0 & CURSOR_SHOWING.0 == 0 || ci.flags.0 & CURSOR_SUPPRESSED.0 != 0 || ci.hCursor.is_invalid() {
            return;
        }
        let mut ii = ICONINFO::default();
        let (hx, hy) = if GetIconInfo(HICON(ci.hCursor.0), &mut ii).is_ok() {
            if !ii.hbmMask.is_invalid() { let _ = DeleteObject(ii.hbmMask.into()); }
            if !ii.hbmColor.is_invalid() { let _ = DeleteObject(ii.hbmColor.into()); }
            (ii.xHotspot as i32, ii.yHotspot as i32)
        } else {
            (0, 0)
        };
        let _ = DrawIconEx(hdc, ci.ptScreenPos.x - origin.0 - hx, ci.ptScreenPos.y - origin.1 - hy, HICON(ci.hCursor.0), 0, 0, 0, None, DI_NORMAL);
    }

    /// A running method; dropping it stops it.
    type Run = Box<dyn Send>;
    type Started = (Run, (u32, u32), Arc<Health>);

    // ── Method 1: Windows Graphics Capture ──

    /// Buffers in WGC's frame pool. MEASURED with the share rig (2560x1440 high-motion scene, game ~79 fps, 2 reps each):
    /// pool 2 = 58-63 fps shared, 74-80 % of game frames covered; pool 3 = 46-47 fps / 59 %; pool 4 = 49-51 fps / 63 %.
    /// The deeper pool (added on the theory that WGC drops frames when the callback holds a buffer) made capture WORSE:
    /// more frames arrive (79 vs 69 per second) but 22 % of them repeat an earlier game frame (pool 2: 10 %), so the
    /// pacer spends output slots on repeats. Keep 2 unless the rig says otherwise.
    /// Rig switch: false = never ask WGC to draw the pointer into frames (default true, the app's behaviour).
    pub static WGC_CURSOR: AtomicBool = AtomicBool::new(true);
    /// Rig ablation (never set by the app): 0 = full pipeline, 1 = capture + stash copy only, 2 = + scale/convert blit,
    /// 3 = full pipeline without the context flush after the encoder copy.
    pub static NATIVE_ABLATE: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    pub static WGC_POOL: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(2);

    struct WgcRun {
        stop: Arc<AtomicBool>,
        session: GraphicsCaptureSession,
        pool: Direct3D11CaptureFramePool,
    }
    unsafe impl Send for WgcRun {}
    impl Drop for WgcRun {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            let _ = self.session.Close();
            let _ = self.pool.Close();
        }
    }

    /// Asks once per run for borderless capture (Windows 11 22000+); false where the API is
    /// missing (Windows 10) or the answer is not "Allowed".
    fn borderless_allowed() -> bool {
        static ALLOWED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *ALLOWED.get_or_init(|| {
            use windows::Graphics::Capture::{GraphicsCaptureAccess, GraphicsCaptureAccessKind};
            use windows::Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus;
            // on its own thread with a deadline: a hung answer must never stall a share start
            let (tx, rx) = std::sync::mpsc::channel();
            let _ = std::thread::Builder::new().name("cl-borderless".into()).spawn(move || {
                let _ = tx.send(GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless).and_then(|op| op.join()).map(|s| s.0));
            });
            let r = rx.recv_timeout(std::time::Duration::from_secs(2));
            let ok = matches!(r, Ok(Ok(s)) if s == AppCapabilityAccessStatus::Allowed.0);
            crate::hlog!("share: borderless capture {}", match &r { Ok(Ok(_)) if ok => "allowed".to_string(), Ok(Ok(s)) => format!("not allowed ({s})"), Ok(Err(e)) => format!("unavailable ({e})"), Err(_) => "no answer in 2 s".to_string() });
            ok
        })
    }

    /// One WGC run's state, and what is done with each of its pictures: the same code whether the callback runs it (direct) or the worker
    /// does (hand-off, capture_guard.rs).
    struct WgcTaker {
        lane: Mutex<Lane>,
        out: Arc<Mutex<Out>>,
        cfg: Arc<Mutex<CaptureCfg>>,
        health: Arc<Health>,
        pointer_on: AtomicBool,
        pointer_session: GraphicsCaptureSession,
        winrt: IDirect3DDevice,
        pool_size: Mutex<(i32, i32)>,
    }
    // The device, the session and the pool are free-threaded objects; the lane is behind its lock.
    unsafe impl Send for WgcTaker {}
    unsafe impl Sync for WgcTaker {}

    impl WgcTaker {
        /// Takes the next waiting picture from `p`. None = none is waiting; Some(true) = the lane has something left to read back or send.
        fn take(&self, p: &Direct3D11CaptureFramePool) -> Option<bool> {
            let frame = match p.TryGetNextFrame() {
                Ok(f) => f,
                Err(e) if e.code().is_ok() => return None, // an empty pool is not an error
                Err(e) => {
                    if self.health.err() <= 3 { crate::hlog!("share: TryGetNextFrame failed ({e})"); }
                    return None;
                }
            };
            struct Note(Instant);
            impl Drop for Note { fn drop(&mut self) { cb_note(self.0.elapsed().as_micros() as u64); } }
            let _note = Note(Instant::now());
            // Follow the system pointer: on while the player can see it, off while a game has hidden it. The
            // flip applies to this frame's successors (a hidden pointer can show for one more frame at most).
            let want = unsafe { pointer_visible() } && WGC_CURSOR.load(Ordering::SeqCst);
            if self.pointer_on.swap(want, Ordering::Relaxed) != want {
                let _ = self.pointer_session.SetIsCursorCaptureEnabled(want);
            }
            let cs = match frame.ContentSize() {
                Ok(cs) => cs,
                Err(e) => {
                    if self.health.err() <= 3 { crate::hlog!("share: frame size unavailable ({e})"); }
                    let _ = frame.Close();
                    return Some(false);
                }
            };
            // A new content size: re-size the pool, but only AFTER this frame is used —
            // recreating first can invalidate its surface, and a window that then stays
            // still never sends another one.
            let resize = {
                let ps = self.pool_size.lock().unwrap();
                ((cs.Width, cs.Height) != *ps && cs.Width > 0 && cs.Height > 0).then_some(cs)
            };
            let tex: windows::core::Result<ID3D11Texture2D> = frame.Surface().and_then(|s| s.cast::<IDirect3DDxgiInterfaceAccess>()).and_then(|a| unsafe { a.GetInterface() });
            let mut has_work = false;
            match tex {
                Ok(tex) => {
                    let mut desc = D3D11_TEXTURE2D_DESC::default();
                    unsafe { tex.GetDesc(&mut desc) };
                    let cw = (cs.Width.max(2) as u32).min(desc.Width);
                    let ch = (cs.Height.max(2) as u32).min(desc.Height);
                    let mut l = self.lane.lock().unwrap();
                    l.ingest(&self.out, &self.health, &self.cfg, &tex, cw, ch, resize.is_some());
                    has_work = l.has_work();
                }
                Err(e) => {
                    if self.health.err() <= 3 { crate::hlog!("share: frame surface unavailable ({e})"); }
                }
            }
            let _ = frame.Close();
            if let Some(cs) = resize {
                if p.Recreate(&self.winrt, DirectXPixelFormat::B8G8R8A8UIntNormalized, WGC_POOL.load(Ordering::SeqCst), cs).is_ok() {
                    *self.pool_size.lock().unwrap() = (cs.Width, cs.Height);
                }
            }
            Some(has_work)
        }

        /// Sends what the GPU has finished; how long until it is worth looking again.
        fn send_finished(&self) -> Duration {
            match self.lane.lock().unwrap().tick(&self.out, &self.health, &self.cfg, false) {
                Wake::Idle => Duration::from_millis(200),
                Wake::After(d) => d.max(Duration::from_millis(1)),
            }
        }
    }

    /// The hand-off's worker: it alone touches the lane, so nothing the callback holds can be in its way.
    struct WgcWork {
        pool: Direct3D11CaptureFramePool,
        taker: Arc<WgcTaker>,
    }
    unsafe impl Send for WgcWork {}
    impl FrameWork for WgcWork {
        fn take_frame(&mut self) -> bool {
            self.taker.take(&self.pool).is_some()
        }
        fn tick(&mut self) -> Duration {
            self.taker.send_finished()
        }
    }

    fn start_wgc(src: SourceRef, out: Arc<Mutex<Out>>, cfg: Arc<Mutex<CaptureCfg>>, health: Arc<Health>, handoff: bool) -> Result<(Run, (u32, u32)), String> {
        if !GraphicsCaptureSession::IsSupported().unwrap_or(false) {
            return Err("not supported on this system".into());
        }
        let g = gpu_any(None)?;
        let item = capture_item(src).map_err(|e| format!("capture item: {e}"))?;
        let size = item.Size().map_err(|e| e.to_string())?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&g.winrt, DirectXPixelFormat::B8G8R8A8UIntNormalized, WGC_POOL.load(Ordering::SeqCst), size).map_err(|e| e.to_string())?;
        let session = pool.CreateCaptureSession(&item).map_err(|e| e.to_string())?;
        // The pointer is part of the capture only while the person at the PC can see one (`pointer_visible`): Windows
        // itself draws it into the frames even when a fullscreen game has hidden it. Re-checked on every frame below.
        let _ = session.SetIsCursorCaptureEnabled(unsafe { pointer_visible() } && WGC_CURSOR.load(Ordering::SeqCst));
        let pointer_on = AtomicBool::new(unsafe { pointer_visible() } && WGC_CURSOR.load(Ordering::SeqCst));
        // WGC delivers at most one frame per MinUpdateInterval, and its default is ~16.7 ms: a 165 Hz screen
        // shared at "90 fps" came out at 56-61 (report a08e252f, src_fps 59 with the encoder idle). Ask for the
        // frame period of the chosen fps, a little shorter so the fps gate (0.9 x period) still decides. Older
        // Windows builds have no such property; there the call fails and the 60 ceiling stays.
        let fps = cfg.lock().unwrap().fps;
        match session.SetMinUpdateInterval(windows::Foundation::TimeSpan { Duration: wgc_min_interval_100ns(fps) }) {
            Ok(()) => crate::hlog!("share: wgc min interval {:.2} ms for {fps} fps", wgc_min_interval_100ns(fps) as f64 / 1e4),
            Err(e) => crate::hlog!("share: wgc min interval not settable ({e}) - capped near 60 fps"),
        }
        // Windows 11 refuses IsBorderRequired(false) until the app has asked for borderless
        // capture (Chromium asks the same way; an unpackaged desktop app is allowed at once).
        // Without it every share drew Windows' yellow frame around the shared window.
        if borderless_allowed() {
            if let Err(e) = session.SetIsBorderRequired(false) {
                crate::hlog!("share: borderless refused ({e})");
            }
        }
        let stop = Arc::new(AtomicBool::new(false));
        let taker = Arc::new(WgcTaker {
            winrt: g.winrt.clone(),
            lane: Mutex::new(Lane::new(g, true)),
            out,
            cfg,
            health: health.clone(),
            pointer_on,
            pointer_session: session.clone(),
            pool_size: Mutex::new((size.Width, size.Height)),
        });
        if handoff {
            // The callback only rings: Windows 10 calls it with the D3D11 device locked, and whatever waited in here for another thread
            // that needs the device waited for good (capture_guard.rs has the whole story).
            let bell = spawn_frame_worker("cl-share-wgc", stop.clone(), above_normal_priority, WgcWork { pool: pool.clone(), taker }).map_err(|e| e.to_string())?;
            pool.FrameArrived(&TypedEventHandler::new(move |_: windows::core::Ref<Direct3D11CaptureFramePool>, _| {
                bell.ring();
                Ok(())
            }))
            .map_err(|e| e.to_string())?;
        } else {
            // The readback runs here, off the capture callback: it sends each frame once the GPU has
            // finished it (about a millisecond after the callback returned) and the held frame once the
            // fps gate opens, so the callback itself never waits on the GPU or on the page.
            let (kick, kicked) = std::sync::mpsc::channel::<()>();
            {
                let (taker, stop) = (taker.clone(), stop.clone());
                std::thread::Builder::new()
                    .name("cl-share-readback".into())
                    .spawn(move || {
                        above_normal_priority();
                        let mut wait = Duration::from_millis(200);
                        while !stop.load(Ordering::SeqCst) {
                            match kicked.recv_timeout(wait) {
                                Ok(()) => while kicked.try_recv().is_ok() {},
                                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                            }
                            wait = taker.send_finished();
                        }
                    })
                    .map_err(|e| e.to_string())?;
            }
            let stop = stop.clone();
            pool.FrameArrived(&TypedEventHandler::new(move |p: windows::core::Ref<Direct3D11CaptureFramePool>, _| {
                if stop.load(Ordering::SeqCst) {
                    return Ok(());
                }
                let Some(p) = p.as_ref() else { return Ok(()) };
                if taker.take(p) == Some(true) {
                    let _ = kick.send(());
                }
                Ok(())
            }))
            .map_err(|e| e.to_string())?;
        }
        {
            let health = health.clone();
            item.Closed(&TypedEventHandler::new(move |_, _| {
                health.closed.store(true, Ordering::SeqCst);
                Ok(())
            }))
            .map_err(|e| e.to_string())?;
        }
        session.StartCapture().map_err(|e| e.to_string())?;
        Ok((Box::new(WgcRun { stop, session, pool }), (size.Width.max(0) as u32, size.Height.max(0) as u32)))
    }


    /// Share-rig probe (never called by the app): what does WGC itself deliver for `source_id`, with NO processing in the
    /// callback? Reads the test game's frame-number barcode (top 64 px, 32 cells) from each delivered frame, so the result is
    /// "which game frames arrived, how many twice, how many never" before any of our copy/convert/encode work could matter.
    /// `pool` = frame pool buffers, `interval_div` = MinUpdateInterval is period/interval_div of 90 fps (0 = leave WGC's default),
    /// `copy_work` = also GPU-copy the whole frame like the share's stash does.
    pub fn wgc_probe(source_id: &str, secs: f64, pool_n: i32, interval_div: f64, copy_work: bool, gpu_prio: i32) -> Result<serde_json::Value, String> {
        let src = parse_source_id(source_id).ok_or("bad source id")?;
        GPU_THREAD_PRIO.store(gpu_prio, Ordering::SeqCst);
        let g = gpu_any(None)?;
        let item = capture_item(src).map_err(|e| e.to_string())?;
        let size = item.Size().map_err(|e| e.to_string())?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&g.winrt, DirectXPixelFormat::B8G8R8A8UIntNormalized, pool_n, size).map_err(|e| e.to_string())?;
        let session = pool.CreateCaptureSession(&item).map_err(|e| e.to_string())?;
        let _ = session.SetIsCursorCaptureEnabled(WGC_CURSOR.load(Ordering::SeqCst) && unsafe { pointer_visible() });
        if interval_div > 0.0 {
            let _ = session.SetMinUpdateInterval(windows::Foundation::TimeSpan { Duration: (1e7 / 90.0 / interval_div).round() as i64 });
        }
        if borderless_allowed() {
            let _ = session.SetIsBorderRequired(false);
        }
        let (w, h) = (size.Width as u32, size.Height as u32);
        let mk = |h2: u32, usage, bind: u32, cpu: u32| -> windows::core::Result<ID3D11Texture2D> { Converter::tex(&g.device, w, h2, DXGI_FORMAT_B8G8R8A8_UNORM, usage, bind, cpu) };
        let staging = mk(64, D3D11_USAGE_STAGING, 0, D3D11_CPU_ACCESS_READ.0 as u32).map_err(|e| e.to_string())?;
        let stash = mk(h, D3D11_USAGE_DEFAULT, D3D11_BIND_SHADER_RESOURCE.0 as u32, 0).map_err(|e| e.to_string())?;
        // (arrival seconds, system-relative time in ms, game frame number or u32::MAX)
        let log: Arc<Mutex<Vec<(f64, f64, u32)>>> = Arc::new(Mutex::new(Vec::new()));
        let t0 = Instant::now();
        let (ctx, log2) = (g.ctx.clone(), log.clone());
        struct S<T>(T);
        unsafe impl<T> Send for S<T> {}
        let (staging2, stash2, ctx2) = (S(staging), S(stash), S(ctx));
        pool.FrameArrived(&TypedEventHandler::new(move |p: windows::core::Ref<Direct3D11CaptureFramePool>, _| {
            let Some(p) = p.as_ref() else { return Ok(()) };
            let Ok(frame) = p.TryGetNextFrame() else { return Ok(()) };
            let at = t0.elapsed().as_secs_f64();
            let sys = frame.SystemRelativeTime().map(|t| t.Duration as f64 / 1e4).unwrap_or(0.0);
            let mut n = u32::MAX;
            if let Ok(tex) = frame.Surface().and_then(|s| s.cast::<IDirect3DDxgiInterfaceAccess>()).and_then(|a| unsafe { a.GetInterface::<ID3D11Texture2D>() }) {
                unsafe {
                    let ctx = &ctx2.0;
                    if copy_work {
                        ctx.CopyResource(&stash2.0, &tex);
                    }
                    let b = D3D11_BOX { left: 0, top: 0, front: 0, right: w, bottom: 64, back: 1 };
                    ctx.CopySubresourceRegion(&staging2.0, 0, 0, 0, 0, &tex, 0, Some(&b));
                    let mut m = D3D11_MAPPED_SUBRESOURCE::default();
                    if ctx.Map(&staging2.0, 0, D3D11_MAP_READ, 0, Some(&mut m)).is_ok() {
                        let row = std::slice::from_raw_parts((m.pData as *const u8).add(m.RowPitch as usize * 32), w as usize * 4);
                        let mut v = 0u32;
                        for cell in 0..32usize {
                            let x = ((cell as f64 + 0.5) * w as f64 / 32.0) as usize;
                            let lum = row[x * 4] as u32 + row[x * 4 + 1] as u32 + row[x * 4 + 2] as u32;
                            v = (v << 1) | (lum > 384) as u32;
                        }
                        ctx.Unmap(&staging2.0, 0);
                        n = v;
                    }
                }
            }
            let _ = frame.Close();
            log2.lock().unwrap().push((at, sys, n));
            Ok(())
        }))
        .map_err(|e| e.to_string())?;
        session.StartCapture().map_err(|e| e.to_string())?;
        std::thread::sleep(Duration::from_secs_f64(secs));
        let _ = session.Close();
        let _ = pool.Close();
        let v = log.lock().unwrap().clone();
        let judged: Vec<&(f64, f64, u32)> = v.iter().filter(|r| r.0 >= 2.0).collect(); // skip start-up
        let span = judged.last().map(|l| l.0).unwrap_or(0.0) - judged.first().map(|f| f.0).unwrap_or(0.0);
        let mut repeats = 0u32;
        let mut uniq: Vec<u32> = Vec::new();
        let mut back = 0u32;
        for r in &judged {
            if r.2 == u32::MAX {
                continue;
            }
            match uniq.last() {
                Some(&l) if r.2 == l => repeats += 1,
                Some(&l) if r.2 < l => back += 1,
                _ => uniq.push(r.2),
            }
        }
        let first = uniq.first().copied().unwrap_or(0);
        let last = uniq.last().copied().unwrap_or(0);
        let game_frames = (last.saturating_sub(first) + 1) as f64;
        let mut skip_hist = std::collections::BTreeMap::new();
        for w2 in uniq.windows(2) {
            *skip_hist.entry((w2[1] - w2[0]).min(6)).or_insert(0u32) += 1;
        }
        let mut gaps: Vec<f64> = judged.windows(2).map(|w2| w2[1].0 - w2[0].0).collect();
        gaps.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let gp = |p: f64| gaps.get(((gaps.len() as f64 * p) as usize).min(gaps.len().saturating_sub(1))).copied().unwrap_or(0.0) * 1000.0;
        Ok(serde_json::json!({
            "pool": pool_n, "interval_div": interval_div, "copy_work": copy_work, "gpu_prio": gpu_prio,
            "callbacks": judged.len(), "callbacks_per_s": judged.len() as f64 / span.max(0.001),
            "unique_game_frames": uniq.len(), "unique_per_s": uniq.len() as f64 / span.max(0.001),
            "game_frames_in_span": game_frames, "covered_pct": 100.0 * uniq.len() as f64 / game_frames.max(1.0),
            "repeat_callbacks": repeats, "out_of_order": back,
            "frame_delta_hist": skip_hist,
            "gap_ms_p50": gp(0.5), "gap_ms_p95": gp(0.95), "gap_ms_p99": gp(0.99), "gap_ms_max": gaps.last().copied().unwrap_or(0.0) * 1000.0,
        }))
    }

    // ── Method 2: DXGI Desktop Duplication (screens) ──

    struct ThreadRun(Arc<AtomicBool>);
    impl Drop for ThreadRun {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    fn above_normal_priority() {
        use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL};
        unsafe { let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_ABOVE_NORMAL); }
    }

    /// The adapter + output that drive `monitor` (DXGI must duplicate on that GPU).
    fn output_for(monitor: HMONITOR) -> Option<(windows::Win32::Graphics::Dxgi::IDXGIAdapter1, windows::Win32::Graphics::Dxgi::IDXGIOutput1, windows::Win32::Graphics::Dxgi::DXGI_OUTPUT_DESC)> {
        use windows::Win32::Graphics::Dxgi::*;
        unsafe {
            let f: IDXGIFactory1 = CreateDXGIFactory1().ok()?;
            let mut i = 0;
            while let Ok(a) = f.EnumAdapters1(i) {
                let mut j = 0;
                while let Ok(o) = a.EnumOutputs(j) {
                    if let Ok(d) = o.GetDesc() {
                        if d.Monitor == monitor {
                            return o.cast::<IDXGIOutput1>().ok().map(|o1| (a.clone(), o1, d));
                        }
                    }
                    j += 1;
                }
                i += 1;
            }
            None
        }
    }

    fn gdi_texture(dev: &ID3D11Device, w: u32, h: u32) -> windows::core::Result<ID3D11Texture2D> {
        let desc = D3D11_TEXTURE2D_DESC {
            Width: w,
            Height: h,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32,
            CPUAccessFlags: 0,
            MiscFlags: D3D11_RESOURCE_MISC_GDI_COMPATIBLE.0 as u32,
        };
        let mut t = None;
        unsafe { dev.CreateTexture2D(&desc, None, Some(&mut t))? };
        t.ok_or_else(windows::core::Error::empty)
    }

    fn start_dxgi(src: SourceRef, out: Arc<Mutex<Out>>, cfg: Arc<Mutex<CaptureCfg>>, health: Arc<Health>) -> Result<(Run, (u32, u32)), String> {
        use windows::Win32::Graphics::Dxgi::Common::*;
        use windows::Win32::Graphics::Dxgi::*;
        let SourceRef::Screen(i) = src else { return Err("screens only".into()) };
        let (monitor, rc, _) = *monitors().get(i as usize).ok_or("no such display")?;
        let (adapter, output, desc) = output_for(monitor).ok_or("no DXGI output for this display")?;
        if desc.Rotation != DXGI_MODE_ROTATION_IDENTITY && desc.Rotation != DXGI_MODE_ROTATION_UNSPECIFIED {
            return Err("rotated display".into());
        }
        let g = gpu_on(Some(adapter.cast().map_err(|e| e.to_string())?), false).map_err(|e| format!("d3d11 on the display's GPU: {e}"))?;
        let dup = unsafe { output.DuplicateOutput(&g.device) }.map_err(|e| format!("DuplicateOutput: {e}"))?;
        let dd = unsafe { dup.GetDesc() };
        let (w, h) = (dd.ModeDesc.Width, dd.ModeDesc.Height);
        let base = gdi_texture(&g.device, w, h).map_err(|e| e.to_string())?;
        let comp = gdi_texture(&g.device, w, h).map_err(|e| e.to_string())?;
        let stop = Arc::new(AtomicBool::new(false));
        struct Moved { lane: Lane, dup: IDXGIOutputDuplication, output: IDXGIOutput1, base: ID3D11Texture2D, comp: ID3D11Texture2D }
        unsafe impl Send for Moved {}
        let mut m = Moved { lane: Lane::new(g, true), dup, output, base, comp };
        let stop2 = stop.clone();
        std::thread::Builder::new()
            .name("cl-share-dxgi".into())
            .spawn(move || unsafe {
                above_normal_priority();
                let origin = (rc.left, rc.top);
                let mut have_base = false;
                let mut dirty = false;
                let mut lost_in_a_row = 0u32;
                while !stop2.load(Ordering::SeqCst) {
                    let fps = cfg.lock().unwrap().fps.clamp(1.0, 240.0);
                    // A submitted frame is read back as soon as the GPU has finished it: look again in 2 ms
                    // while one is in flight instead of sleeping a whole frame period in AcquireNextFrame.
                    let in_flight = m.lane.has_work();
                    let wait_ms = if in_flight { 2 } else { ((1000.0 / fps) as u32).clamp(4, 50) };
                    if in_flight {
                        m.lane.tick(&out, &health, &cfg, false);
                    }
                    let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
                    let mut res: Option<IDXGIResource> = None;
                    match m.dup.AcquireNextFrame(wait_ms, &mut info, &mut res) {
                        Ok(()) => {
                            lost_in_a_row = 0;
                            if info.LastPresentTime != 0 {
                                if let Some(t) = res.as_ref().and_then(|r| r.cast::<ID3D11Texture2D>().ok()) {
                                    m.lane.g.ctx.CopyResource(&m.base, &t);
                                    have_base = true;
                                }
                            }
                            drop(res);
                            let _ = m.dup.ReleaseFrame();
                            if have_base && (info.LastPresentTime != 0 || info.LastMouseUpdateTime != 0) {
                                dirty = true;
                            }
                        }
                        Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => {}
                        Err(e) if e.code() == DXGI_ERROR_ACCESS_LOST => {
                            // Mode change, secure desktop, full-screen app: duplicate again.
                            lost_in_a_row += 1;
                            if lost_in_a_row == 1 || lost_in_a_row.is_multiple_of(10) {
                                crate::hlog!("share: dxgi access lost ({lost_in_a_row}); re-duplicating");
                            }
                            if lost_in_a_row > 40 {
                                health.fatal.store(true, Ordering::SeqCst);
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(150));
                            match m.output.DuplicateOutput(&m.lane.g.device) {
                                Ok(d) => {
                                    let nd = d.GetDesc();
                                    if (nd.ModeDesc.Width, nd.ModeDesc.Height) != (w, h) {
                                        crate::hlog!("share: dxgi display mode changed; handing over");
                                        health.fatal.store(true, Ordering::SeqCst);
                                        break;
                                    }
                                    m.dup = d;
                                }
                                Err(_) => continue,
                            }
                        }
                        Err(e) => {
                            let n = health.err();
                            if n <= 3 {
                                crate::hlog!("share: dxgi AcquireNextFrame failed ({e})");
                            }
                            if e.code() == DXGI_ERROR_DEVICE_REMOVED || e.code() == DXGI_ERROR_DEVICE_RESET {
                                health.fatal.store(true, Ordering::SeqCst);
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(20));
                        }
                    }
                    if dirty && !out.lock().unwrap().gated(&cfg.lock().unwrap(), Instant::now()) {
                        m.lane.g.ctx.CopyResource(&m.comp, &m.base);
                        if let Ok(surf) = m.comp.cast::<IDXGISurface1>() {
                            if let Ok(hdc) = surf.GetDC(false) {
                                draw_cursor(hdc, origin);
                                let _ = surf.ReleaseDC(None);
                            }
                        }
                        if m.lane.ingest(&out, &health, &cfg, &m.comp, w, h, true) {
                            dirty = false;
                        }
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok((Box::new(ThreadRun(stop)), (w, h)))
    }

    // ── Method 3: GDI (BitBlt / PrintWindow) — slow, works everywhere ──

    fn start_gdi(src: SourceRef, out: Arc<Mutex<Out>>, cfg: Arc<Mutex<CaptureCfg>>, health: Arc<Health>) -> Result<(Run, (u32, u32)), String> {
        let rc = src_rect(src).ok_or("source gone")?;
        let size = ((rc.right - rc.left).max(2) as u32, (rc.bottom - rc.top).max(2) as u32);
        // Optional: no device at all still works (BGRX from the CPU).
        let lane = gpu_any(None).ok().map(|g| Lane::new(g, false));
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = stop.clone();
        std::thread::Builder::new()
            .name("cl-share-gdi".into())
            .spawn(move || unsafe {
                above_normal_priority();
                let mut lane = lane;
                let mut tex: Option<(ID3D11Texture2D, u32, u32)> = None;
                let mut dib: Option<(HDC, HBITMAP, HGDIOBJ, *mut u8, u32, u32)> = None;
                let free = |d: &mut Option<(HDC, HBITMAP, HGDIOBJ, *mut u8, u32, u32)>| {
                    if let Some((dc, bmp, old, _, _, _)) = d.take() {
                        SelectObject(dc, old);
                        let _ = DeleteObject(bmp.into());
                        let _ = DeleteDC(dc);
                    }
                };
                while !stop2.load(Ordering::SeqCst) {
                    let t0 = Instant::now();
                    let fps = cfg.lock().unwrap().fps.clamp(1.0, 240.0);
                    let Some(r) = src_rect(src) else {
                        health.closed.store(true, Ordering::SeqCst);
                        break;
                    };
                    let (w, h) = ((r.right - r.left).max(2) as u32, (r.bottom - r.top).max(2) as u32);
                    if dib.as_ref().map(|d| (d.4, d.5)) != Some((w, h)) {
                        free(&mut dib);
                        let screen = GetDC(None);
                        let dc = CreateCompatibleDC(Some(screen));
                        ReleaseDC(None, screen);
                        let bi = BITMAPINFO {
                            bmiHeader: BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w as i32, biHeight: -(h as i32), biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() },
                            ..Default::default()
                        };
                        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
                        match CreateDIBSection(Some(dc), &bi, DIB_RGB_COLORS, &mut bits, None, 0) {
                            Ok(bmp) if !bits.is_null() => {
                                let old = SelectObject(dc, bmp.into());
                                dib = Some((dc, bmp, old, bits as *mut u8, w, h));
                            }
                            _ => {
                                let _ = DeleteDC(dc);
                                health.err();
                                std::thread::sleep(Duration::from_millis(100));
                                continue;
                            }
                        }
                    }
                    let (dc, _, _, bits, _, _) = *dib.as_ref().unwrap();
                    let ok = match src {
                        SourceRef::Screen(_) => {
                            let screen = GetDC(None);
                            let ok = BitBlt(dc, 0, 0, w as i32, h as i32, Some(screen), r.left, r.top, SRCCOPY | CAPTUREBLT).is_ok();
                            ReleaseDC(None, screen);
                            ok
                        }
                        SourceRef::Window(hw) => {
                            let hwnd = HWND(hw as usize as *mut _);
                            // Minimised: nothing to draw; the last frame stays.
                            !IsIconic(hwnd).as_bool() && PrintWindow(hwnd, dc, PRINT_WINDOW_FLAGS(2 /* PW_RENDERFULLCONTENT */)).as_bool()
                        }
                    };
                    if ok {
                        draw_cursor(dc, (r.left, r.top));
                        let _ = GdiFlush();
                        let data = std::slice::from_raw_parts(bits, (w * h * 4) as usize);
                        match lane.as_mut() {
                            Some(l) => {
                                if tex.as_ref().map(|t| (t.1, t.2)) != Some((w, h)) {
                                    tex = Converter::tex(&l.g.device, w, h, DXGI_FORMAT_B8G8R8A8_UNORM, D3D11_USAGE_DEFAULT, D3D11_BIND_SHADER_RESOURCE.0 as u32, 0).ok().map(|t| (t, w, h));
                                }
                                if let Some((t, _, _)) = tex.as_ref() {
                                    l.g.ctx.UpdateSubresource(t, 0, None, data.as_ptr() as *const _, w * 4, 0);
                                    l.ingest(&out, &health, &cfg, t, w, h, true);
                                }
                            }
                            None => { let c = *cfg.lock().unwrap(); out.lock().unwrap().deliver_cpu(&c, &health, data, w, h) }
                        }
                    } else {
                        health.err();
                    }
                    let gap = Duration::from_secs_f64(1.0 / fps);
                    if let Some(rest) = gap.checked_sub(t0.elapsed()) {
                        std::thread::sleep(rest);
                    }
                }
                free(&mut dib);
            })
            .map_err(|e| e.to_string())?;
        Ok((Box::new(ThreadRun(stop)), size))
    }

    /// Rig switch for how WGC pictures are taken (`CL_SHARE_WGC_HANDOFF`: 1 = always by the worker, 0 = always in the callback).
    fn forced_handoff() -> Option<bool> {
        match std::env::var("CL_SHARE_WGC_HANDOFF").as_deref() {
            Ok("1") => Some(true),
            Ok("0") => Some(false),
            _ => None,
        }
    }

    fn windows_build() -> u32 {
        static BUILD: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
        *BUILD.get_or_init(|| crate::winnative::windows_build().unwrap_or(0))
    }

    fn wall_ms() -> u64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
    }

    /// What this PC is known to have trouble with (share_memory.rs).
    pub fn memory() -> &'static ShareMemory {
        super::MEMORY.get_or_init(|| ShareMemory::new(None, env!("CARGO_PKG_VERSION"), windows_build()))
    }

    /// Stops a method without waiting for it: closing one that hangs could take as long as the hang.
    fn stop_run(run: Run) {
        let (done, gone) = std::sync::mpsc::channel::<()>();
        let t = std::thread::Builder::new().name("cl-share-stop".into()).spawn(move || {
            drop(run);
            let _ = done.send(());
        });
        if t.is_ok() {
            let _ = gone.recv_timeout(Duration::from_secs(1));
        }
    }

    fn start_method(m: Method, src: SourceRef, out: &Arc<Mutex<Out>>, cfg: &Arc<Mutex<CaptureCfg>>, handoff: bool) -> Result<Started, String> {
        let health = Health::new();
        let r = match m {
            Method::Wgc => start_wgc(src, out.clone(), cfg.clone(), health.clone(), handoff),
            Method::Dxgi => start_dxgi(src, out.clone(), cfg.clone(), health.clone()),
            Method::Gdi => start_gdi(src, out.clone(), cfg.clone(), health.clone()),
        };
        r.map(|(run, size)| (run, size, health))
    }

    /// A 32×18 grey thumbnail of the source as the screen shows it (stall check).
    /// Is the shared window the foreground window (or its top-level root)?
    fn window_in_front(src: SourceRef) -> bool {
        let SourceRef::Window(h) = src else { return true };
        unsafe {
            let fg = GetForegroundWindow();
            if fg.is_invalid() {
                return false;
            }
            let root = GetAncestor(fg, GA_ROOT);
            let target = HWND(h as usize as *mut _);
            fg == target || root == target
        }
    }

    /// Another program's window exactly covers the shared screen (a fullscreen game, usually):
    /// the trickle check's only input besides the frame count. Cheap (a few user32 calls).
    fn game_covers(src: SourceRef) -> bool {
        let SourceRef::Screen(_) = src else { return false };
        let Some(r) = src_rect(src) else { return false };
        unsafe {
            let fg = GetForegroundWindow();
            if fg.is_invalid() || fg == GetDesktopWindow() || fg == GetShellWindow() {
                return false;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(fg, Some(&mut pid));
            if pid == 0 || pid == std::process::id() {
                return false;
            }
            let mut cls = [0u16; 64];
            let n = GetClassNameW(fg, &mut cls).max(0) as usize;
            if super::is_shell_class(&String::from_utf16_lossy(&cls[..n])) {
                return false;
            }
            let mut wr = RECT::default();
            GetWindowRect(fg, &mut wr).is_ok() && super::rect_is_monitor((wr.left, wr.top, wr.right, wr.bottom), (r.left, r.top, r.right, r.bottom))
        }
    }

    fn sample_thumb(src: SourceRef) -> Option<Vec<u8>> {
        const TW: i32 = 32;
        const TH: i32 = 18;
        let r = src_rect(src)?;
        unsafe {
            let screen = GetDC(None);
            let dc = CreateCompatibleDC(Some(screen));
            let bi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: TW, biHeight: -TH, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() },
                ..Default::default()
            };
            let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
            let out = match CreateDIBSection(Some(dc), &bi, DIB_RGB_COLORS, &mut bits, None, 0) {
                Ok(bmp) if !bits.is_null() => {
                    let old = SelectObject(dc, bmp.into());
                    SetStretchBltMode(dc, HALFTONE);
                    let ok = StretchBlt(dc, 0, 0, TW, TH, Some(screen), r.left, r.top, r.right - r.left, r.bottom - r.top, SRCCOPY).as_bool();
                    let _ = GdiFlush();
                    let px = std::slice::from_raw_parts(bits as *const u8, (TW * TH * 4) as usize);
                    let grey = ok.then(|| px.as_chunks::<4>().0.iter().map(|p| ((p[0] as u32 + 2 * p[1] as u32 + p[2] as u32) / 4) as u8).collect());
                    SelectObject(dc, old);
                    let _ = DeleteObject(bmp.into());
                    grey
                }
                _ => None,
            };
            let _ = DeleteDC(dc);
            ReleaseDC(None, screen);
            out
        }
    }

    /// A running capture. Dropping it stops the capture.
    pub struct VideoCapture {
        stop: Arc<AtomicBool>,
        pub cfg: Arc<Mutex<CaptureCfg>>,
        pub src_size: (u32, u32),
    }

    impl Drop for VideoCapture {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
        }
    }

    /// Starts capturing `source_id`. `sink` gets every frame; `on_closed` runs once
    /// if the source goes away (window closed, display unplugged) or no capture
    /// method works any more (it says which).
    pub fn start_video(
        source_id: &str,
        cfg: CaptureCfg,
        sink: Box<dyn FnMut(Frame<'_>) + Send>,
        on_closed: Box<dyn FnOnce(EndReason) + Send>,
    ) -> Result<VideoCapture, String> {
        start_any(source_id, cfg, sink, None, on_closed)
    }

    /// Starts a NATIVE (host-encoded) capture of `source_id`: the same capture methods and supervisor as
    /// `start_video`, but every frame goes to the hardware encoder of `native` (crate::share_encode) instead of
    /// being read back. Encoder failures end the session through `native` (`ended` event); `on_closed` as above.
    pub fn start_native(source_id: &str, cfg: CaptureCfg, native: Arc<crate::share_encode::Shared>, on_closed: Box<dyn FnOnce(EndReason) + Send>) -> Result<VideoCapture, String> {
        start_any(source_id, cfg, Box::new(|_| {}), Some(native), on_closed)
    }

    fn start_any(
        source_id: &str,
        cfg: CaptureCfg,
        sink: Box<dyn FnMut(Frame<'_>) + Send>,
        native: Option<Arc<crate::share_encode::Shared>>,
        on_closed: Box<dyn FnOnce(EndReason) + Send>,
    ) -> Result<VideoCapture, String> {
        let src = parse_source_id(source_id).ok_or("unknown source")?;
        let is_screen = matches!(src, SourceRef::Screen(_));
        let mode = memory().wgc_mode(default_wgc_mode(windows_build(), forced_handoff()), wall_ms());
        let handoff = mode != WgcMode::Direct;
        let mut methods = capture_plan::chain(is_screen, forced_method());
        if mode == WgcMode::Last && forced_method().is_none() {
            methods = capture_plan::demote(methods, Method::Wgc);
        }
        // Into the host log and the report's performance log: methods, fixed words and numbers only.
        let switch_event = |line: String| {
            crate::hlog!("share: {line}");
            if let Some(f) = super::CAPTURE_SWITCH_EVENT.get() {
                f(&line);
            }
        };
        if mode == WgcMode::Last {
            switch_event("wgc goes last: it gave no picture on this PC before".into());
        }
        let is_native = native.is_some();
        let out = Arc::new(Mutex::new(Out { sink, started: Instant::now(), pacer: FpsPacer::with_burst(if native.is_some() { 1 } else { 0 }), native }));
        if let Ok(mut t) = TIMING.lock() {
            t.reset(cfg.fps, None);
        }
        let cfg = Arc::new(Mutex::new(cfg));
        let mut idx = 0;
        let mut errors = Vec::new();
        let (mut run, src_size, mut health) = loop {
            let Some(&m) = methods.get(idx) else {
                return Err(format!("no capture method works: {}", errors.join("; ")));
            };
            match start_method(m, src, &out, &cfg, handoff) {
                Ok(v) => break v,
                Err(e) => {
                    switch_event(format!("{} unavailable ({e})", m.name()));
                    errors.push(format!("{}: {e}", m.name()));
                    idx += 1;
                }
            }
        };
        let note_method = move |m: Method| {
            if let (true, Ok(mut t)) = (is_screen, TIMING.lock()) {
                t.wgc_screen = Some(m == Method::Wgc);
            }
        };
        note_method(methods[idx]);
        crate::hlog!("share: capture started {} via {} size {}x{}", if is_screen { "screen" } else { "window" }, methods[idx].name(), src_size.0, src_size.1);
        let stop = Arc::new(AtomicBool::new(false));
        {
            let stop = stop.clone();
            let cfg = cfg.clone();
            std::thread::Builder::new()
                .name("cl-share-supervisor".into())
                .spawn(move || {
                    let mut wd = Watchdog::new();
                    let mut thumb: Option<Vec<u8>> = None;
                    let mut last_sample = Instant::now();
                    let mut logged = Instant::now();
                    // Fullscreen-game trickle (capture_plan.rs): tried at most once per share.
                    let wgc_at = methods.iter().position(|m| *m == Method::Wgc);
                    let dxgi_at = methods.iter().position(|m| *m == Method::Dxgi);
                    let mut trickle = capture_plan::TrickleCheck::new();
                    let mut retry = capture_plan::SameMethodRetry::new();
                    // Some((since, last try)) while the same method is refused and being retried.
                    let mut pending_restart: Option<(Instant, Instant)> = None;
                    let share_started = Instant::now();
                    let mut last_look = Instant::now();
                    let mut trickle_tried = false;
                    // Some((since, the WGC trickle fps it has to beat)) while Desktop Duplication is on trial.
                    let mut probe: Option<(Instant, f64)> = None;
                    // Some((method, hung, why)) from the moment a method is to blame for having no first picture until another one delivers.
                    let mut fell_from: Option<(Method, bool, String)> = None;
                    let mut wgc_noted = false;
                    loop {
                        std::thread::sleep(Duration::from_millis(250));
                        if stop.load(Ordering::SeqCst) {
                            break;
                        }
                        if health.closed.load(Ordering::SeqCst) {
                            crate::hlog!("share: source closed");
                            health.retire();
                            stop_run(run);
                            on_closed(EndReason::SourceClosed);
                            return;
                        }
                        let m = methods[idx];
                        if m != Method::Gdi && last_sample.elapsed() >= Duration::from_secs(1) {
                            last_sample = Instant::now();
                            if !capture_plan::may_sample(is_screen, window_in_front(src)) {
                                // Covered: the screen is not the window. Forget the last look so a
                                // change across the gap is not counted when it comes back.
                                thumb = None;
                            } else if let Some(t) = sample_thumb(src) {
                                if thumb.as_ref().is_some_and(|p| capture_plan::thumb_changed(p, &t)) {
                                    wd.source_changed(health.started.elapsed());
                                }
                                thumb = Some(t);
                            }
                        }
                        let o = health.observed();
                        if o.frames > 0 {
                            if let Some((from, hung, why)) = fell_from.take() {
                                // The source was fine, so it was the method: remember it for this PC, and tell the sharer.
                                if from == Method::Wgc {
                                    memory().wgc_failed(handoff, hung, &why, wall_ms());
                                }
                                switch_event(format!("{} delivers in place of {} ({why})", m.name(), from.name()));
                                if let Some(f) = super::CAPTURE_NOTICE.get() {
                                    f("capture_fallback");
                                }
                            }
                            if m == Method::Wgc && !wgc_noted {
                                wgc_noted = true;
                                memory().wgc_works(handoff);
                            }
                        }
                        if logged.elapsed() >= Duration::from_secs(5) {
                            logged = Instant::now();
                            let lat = TIMING.lock().map(|t| t.mean_latency_ms(120)).unwrap_or(0.0);
                            crate::hlog!("share: {} frames {} errors-in-a-row {} capture-to-buffer {} ms", m.name(), o.frames, o.consecutive_errors, lat);
                        }
                        if is_screen && pending_restart.is_none() && (probe.is_some() || (m == Method::Wgc && !trickle_tried && dxgi_at.is_some())) && last_look.elapsed() >= Duration::from_secs(1) {
                            last_look = Instant::now();
                            trickle.note(o.since_start, game_covers(src), o.frames);
                            if let Some((since, beat)) = probe {
                                let failed = wd.verdict(o).is_some();
                                if failed || since.elapsed() >= capture_plan::PROBE_WINDOW {
                                    let got = trickle.fps_over(capture_plan::PROBE_WINDOW).unwrap_or(0.0);
                                    probe = None;
                                    if !failed && capture_plan::probe_keeps(got, beat) {
                                        switch_event(format!("kept dxgi fps={got:.1} wgc_fps={beat:.1}"));
                                    } else if let Some(w) = wgc_at {
                                        match start_method(Method::Wgc, src, &out, &cfg, handoff) {
                                            Ok((r, _, h)) => {
                                                switch_event(format!("back to wgc dxgi_fps={got:.1} wgc_fps={beat:.1} failed={}", failed as u8));
                                                health.retire();
                                                stop_run(std::mem::replace(&mut run, r));
                                                health = h;
                                                idx = w;
                                                note_method(Method::Wgc);
                                                wd = Watchdog::new();
                                                trickle = capture_plan::TrickleCheck::new();
                                                thumb = None;
                                            }
                                            // WGC will not come back: let the normal chain judge DXGI.
                                            Err(e) => switch_event(format!("wgc unavailable on return ({e}); staying on dxgi")),
                                        }
                                    }
                                    continue;
                                }
                            } else if trickle.trickling() {
                                trickle_tried = true;
                                let beat = trickle.fps_over(capture_plan::TRICKLE_WINDOW).unwrap_or(0.0);
                                if let Some(d) = dxgi_at {
                                    // Start the trial BEFORE stopping WGC, so a refusal leaves the share as it was.
                                    match start_method(Method::Dxgi, src, &out, &cfg, handoff) {
                                        Ok((r, size, h)) => {
                                            switch_event(format!("trying dxgi why=game_trickle wgc_fps={beat:.1} size={}x{}", size.0, size.1));
                                            health.retire();
                                            stop_run(std::mem::replace(&mut run, r));
                                            health = h;
                                            idx = d;
                                            note_method(Method::Dxgi);
                                            wd = Watchdog::new();
                                            trickle = capture_plan::TrickleCheck::new();
                                            thumb = None;
                                            probe = Some((Instant::now(), beat));
                                        }
                                        Err(e) => switch_event(format!("dxgi unavailable for game_trickle ({e}); staying on wgc")),
                                    }
                                }
                                continue;
                            }
                        }
                        if probe.is_some() {
                            // On trial: a failing DXGI goes back to WGC (above), never on down the chain to GDI.
                            continue;
                        }
                        if let Some((since, last_try)) = pending_restart {
                            // The same method is waiting to come back (a locked PC refuses Desktop Duplication
                            // until it is unlocked): try again every second, up to RESTART_WAIT.
                            if last_try.elapsed() < Duration::from_secs(1) {
                                continue;
                            }
                            match start_method(m, src, &out, &cfg, handoff) {
                                Ok((r, size, h)) => {
                                    switch_event(format!("restarted {} after {:.0}s size={}x{}", m.name(), since.elapsed().as_secs_f64(), size.0, size.1));
                                    run = r;
                                    health = h;
                                    wd = Watchdog::new();
                                    thumb = None;
                                    pending_restart = None;
                                    continue;
                                }
                                Err(_) if since.elapsed() < capture_plan::RESTART_WAIT => {
                                    pending_restart = Some((since, Instant::now()));
                                    continue;
                                }
                                Err(e) => {
                                    switch_event(format!("{} did not come back in {}s ({e}); trying the next method", m.name(), capture_plan::RESTART_WAIT.as_secs()));
                                    pending_restart = None;
                                }
                            }
                        } else {
                            let Some(why) = wd.verdict(o) else { continue };
                            if retry.allow(share_started.elapsed(), why, o.frames) {
                                // GPU reset / display mode change / lock screen: a fresh run of the SAME method
                                // first (capture_plan::SameMethodRetry), never straight down to a slower one.
                                health.retire();
                                stop_run(run);
                                match start_method(m, src, &out, &cfg, handoff) {
                                    Ok((r, size, h)) => {
                                        switch_event(format!("restarted {} why={why} size={}x{}", m.name(), size.0, size.1));
                                        run = r;
                                        health = h;
                                        wd = Watchdog::new();
                                        thumb = None;
                                    }
                                    Err(e) => {
                                        switch_event(format!("restart of {} refused ({e}); retrying for up to {}s", m.name(), capture_plan::RESTART_WAIT.as_secs()));
                                        // Nothing is running meanwhile: viewers keep the last frame.
                                        run = Box::new(ThreadRun(Arc::new(AtomicBool::new(true))));
                                        pending_restart = Some((Instant::now(), Instant::now()));
                                    }
                                }
                                continue;
                            }
                            // Which step it is stuck in is the whole answer when a share does not start: it goes into the report.
                            let hung = health.stuck_in();
                            let at = match hung {
                                Some(s) => format!("hung:{}", s.name()),
                                None if o.frames > 0 => "delivered_before".into(),
                                None if health.arrived() > 0 => "no_output".into(),
                                None => "nothing_arrived".into(),
                            };
                            switch_event(format!(
                                "{} gave up why={why} at={at} arrived={} frames={} after_ms={} handoff={} native={} build={}",
                                m.name(), health.arrived(), o.frames, o.since_start.as_millis(), handoff as u8, is_native as u8, windows_build()
                            ));
                            if o.frames == 0 && fell_from.is_none() && capture_plan::method_to_blame(is_screen, hung.is_some(), health.arrived()) {
                                fell_from = Some((m, hung.is_some(), at));
                            }
                        }
                        health.retire();
                        stop_run(run);
                        loop {
                            idx += 1;
                            let Some(&next) = methods.get(idx) else {
                                switch_event("no capture method left; ending the share".into());
                                on_closed(EndReason::CaptureFailed);
                                return;
                            };
                            match start_method(next, src, &out, &cfg, handoff) {
                                Ok((r, size, h)) => {
                                    switch_event(format!("switched to {} size={}x{}", next.name(), size.0, size.1));
                                    note_method(next);
                                    run = r;
                                    health = h;
                                    wd = Watchdog::new();
                                    break;
                                }
                                Err(e) => switch_event(format!("{} unavailable ({e})", next.name())),
                            }
                        }
                    }
                    drop(run);
                })
                .map_err(|e| e.to_string())?;
        }
        Ok(VideoCapture { stop, cfg, src_size })
    }

    // ── Share audio: WASAPI process loopback ──────────────────────────────

    use windows::Win32::Media::Audio::*;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    #[windows::core::implement(IActivateAudioInterfaceCompletionHandler, windows::Win32::System::Com::IAgileObject)]
    struct Activated(std::sync::mpsc::SyncSender<()>);

    impl windows::Win32::System::Com::IAgileObject_Impl for Activated_Impl {}

    impl IActivateAudioInterfaceCompletionHandler_Impl for Activated_Impl {
        fn ActivateCompleted(&self, _op: windows::core::Ref<IActivateAudioInterfaceAsyncOperation>) -> windows::core::Result<()> {
            let _ = self.0.try_send(());
            Ok(())
        }
    }

    /// Process loopback needs Windows 10 2004 (build 19041).
    pub fn audio_capture_supported() -> bool {
        crate::winnative::windows_build().is_some_and(|b| b >= 19041)
    }

    pub struct AudioCapture {
        stop: Arc<AtomicBool>,
        thread: Option<std::thread::JoinHandle<()>>,
    }

    impl Drop for AudioCapture {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(t) = self.thread.take() {
                let _ = t.join();
            }
        }
    }

    pub type AudioSink = Box<dyn FnMut(&[f32]) + Send>;
    pub const AUDIO_RATE: u32 = 48_000;
    pub const AUDIO_CHANNELS: u16 = 2;
    /// 20 ms per chunk.
    const CHUNK_FRAMES: usize = 960;

    /// Starts loopback of `pid`'s process tree (`include`) or of everything but
    /// it (`!include`). Blocks until WASAPI has answered (≤ 3 s). `on_chunk` gets
    /// interleaved stereo f32 at 48 kHz; `on_exit` runs if the target exits; `on_fail` runs (with the
    /// reason `onWindowAudioFailed` carries: "error") if the capture device stops answering mid-share,
    /// after which the capture has ended.
    pub fn start_audio(
        pid: u32,
        include: bool,
        mut on_chunk: AudioSink,
        on_exit: Box<dyn FnOnce() + Send>,
        on_fail: Box<dyn FnOnce(&'static str) + Send>,
    ) -> Result<AudioCapture, String> {
        let stop = Arc::new(AtomicBool::new(false));
        let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);
        let stop2 = stop.clone();
        let thread = std::thread::Builder::new()
            .name("cl-share-audio".into())
            .spawn(move || unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                let setup = || -> Result<(IAudioClient, IAudioCaptureClient, windows::Win32::Foundation::HANDLE), String> {
                    let params = AUDIOCLIENT_ACTIVATION_PARAMS {
                        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
                        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
                            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                                TargetProcessId: pid,
                                ProcessLoopbackMode: if include { PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE } else { PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE },
                            },
                        },
                    };
                    let mut pv = windows::Win32::System::Com::StructuredStorage::PROPVARIANT::default();
                    {
                        let inner = &mut *pv.Anonymous.Anonymous;
                        inner.vt = windows::Win32::System::Variant::VT_BLOB;
                        inner.Anonymous.blob = windows::Win32::System::Com::BLOB {
                            cbSize: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
                            pBlobData: &params as *const _ as *mut u8,
                        };
                    }
                    let (tx, rx) = std::sync::mpsc::sync_channel(1);
                    let handler: IActivateAudioInterfaceCompletionHandler = Activated(tx).into();
                    let op = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, &IAudioClient::IID, Some(&pv), &handler)
                        .map_err(|e| format!("activate: {e}"))?;
                    // The PROPVARIANT only borrows `params`: never PropVariantClear it.
                    std::mem::forget(pv);
                    rx.recv_timeout(std::time::Duration::from_secs(3)).map_err(|_| "activation timed out".to_string())?;
                    let mut hr = windows::core::HRESULT(0);
                    let mut unk = None;
                    op.GetActivateResult(&mut hr, &mut unk).map_err(|e| e.to_string())?;
                    hr.ok().map_err(|e| format!("activation: {e}"))?;
                    let client: IAudioClient = unk.ok_or("no audio client")?.cast().map_err(|e| e.to_string())?;
                    let fmt = WAVEFORMATEX {
                        wFormatTag: 3, // WAVE_FORMAT_IEEE_FLOAT
                        nChannels: AUDIO_CHANNELS,
                        nSamplesPerSec: AUDIO_RATE,
                        nAvgBytesPerSec: AUDIO_RATE * 8,
                        nBlockAlign: 8,
                        wBitsPerSample: 32,
                        cbSize: 0,
                    };
                    client
                        .Initialize(
                            AUDCLNT_SHAREMODE_SHARED,
                            AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                            200_000,
                            0,
                            &fmt,
                            None,
                        )
                        .map_err(|e| format!("initialize: {e}"))?;
                    let ev = windows::Win32::System::Threading::CreateEventW(None, false, false, None).map_err(|e| e.to_string())?;
                    client.SetEventHandle(ev).map_err(|e| e.to_string())?;
                    let cap: IAudioCaptureClient = client.GetService().map_err(|e| e.to_string())?;
                    client.Start().map_err(|e| format!("start: {e}"))?;
                    Ok((client, cap, ev))
                };
                let (client, cap, ev) = match setup() {
                    Ok(v) => {
                        let _ = ready_tx.send(Ok(()));
                        v
                    }
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                };
                let target = if include { OpenProcess(PROCESS_SYNCHRONIZE, false, pid).ok() } else { None };
                let mut acc: Vec<f32> = Vec::with_capacity(CHUNK_FRAMES * 2 * 2);
                let mut on_exit = Some(on_exit);
                let mut on_fail = Some(on_fail);
                let mut bad_rounds = 0u32;
                while !stop2.load(Ordering::SeqCst) {
                    let _ = WaitForSingleObject(ev, 100);
                    let mut round_failed = false;
                    loop {
                        let Ok(n) = cap.GetNextPacketSize() else {
                            round_failed = true;
                            break;
                        };
                        if n == 0 {
                            break;
                        }
                        let mut data = std::ptr::null_mut();
                        let mut frames = 0u32;
                        let mut flags = 0u32;
                        if cap.GetBuffer(&mut data, &mut frames, &mut flags, None, None).is_err() {
                            round_failed = true;
                            break;
                        }
                        let samples = frames as usize * AUDIO_CHANNELS as usize;
                        if flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0 || data.is_null() {
                            acc.extend(std::iter::repeat_n(0.0f32, samples));
                        } else {
                            acc.extend_from_slice(std::slice::from_raw_parts(data as *const f32, samples));
                        }
                        let _ = cap.ReleaseBuffer(frames);
                        while acc.len() >= CHUNK_FRAMES * 2 {
                            on_chunk(&acc[..CHUNK_FRAMES * 2]);
                            acc.drain(..CHUNK_FRAMES * 2);
                        }
                    }
                    // The endpoint went away (device removed / format changed): ~3 s of that is the end of this
                    // capture, said out loud instead of a share that is silent from here on.
                    bad_rounds = if round_failed { bad_rounds + 1 } else { 0 };
                    if bad_rounds >= 30 {
                        crate::hlog!("share audio: the capture device stopped answering; ending the capture");
                        if let Some(f) = on_fail.take() {
                            f("error");
                        }
                        break;
                    }
                    if let Some(h) = target {
                        if WaitForSingleObject(h, 0) == WAIT_OBJECT_0 {
                            if let Some(f) = on_exit.take() {
                                f();
                            }
                            break;
                        }
                    }
                }
                let _ = client.Stop();
                if let Some(h) = target {
                    let _ = CloseHandle(h);
                }
                let _ = CloseHandle(ev);
            })
            .map_err(|e| e.to_string())?;
        match ready_rx.recv_timeout(std::time::Duration::from_secs(5)) {
            Ok(Ok(())) => Ok(AudioCapture { stop, thread: Some(thread) }),
            Ok(Err(e)) => Err(e),
            Err(_) => Err("audio capture did not start".into()),
        }
    }

    /// The machine's hardware GPUs (DXGI adapters), in Chromium's `gpuDevice` order:
    /// adapter 0 drives the primary display and is the one the page renders on.
    /// Native share probe: the hardware H.264 encoder Media Foundation offers on the GPU a capture would use
    /// (the default adapter, as `gpu_any(None)`). (encoder name, vendor id, adapter description); None = no
    /// hardware encoder (the page keeps the normal path).
    pub fn native_probe() -> Option<(String, u32, String)> {
        let g = gpu_on(None, false).ok()?;
        crate::share_encode::probe(Some(&g.device))
    }

    /// Does a direct NVENC session open on the GPU that would encode a share (NVIDIA only)? Drives the Next hardware-share default.
    pub fn native_nvenc_opens() -> bool {
        let Ok(g) = gpu_on(None, false) else { return false };
        let vendor = crate::share_encode::adapter_of(&g.device).map(|a| a.1).unwrap_or(0);
        crate::nvenc::NV_MODE.load(Ordering::SeqCst) != 1 && crate::nvenc::is_nvidia(vendor) && crate::nvenc::NvEnc::session_opens(&g.device).is_ok()
    }

    /// The ladder's plan for THIS PC (share_ladder.rs): the captured adapter, the rungs in order, the safe software tier. For the probe the page
    /// logs, the share report and the tester script. Cheap: no encoder is opened (the open attempt at share start is the real probe).
    pub fn native_ladder_plan() -> serde_json::Value {
        use crate::share_ladder as l;
        let cores = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(2);
        let adapters = gpu_devices();
        let real = gpu_on(None, false).ok().and_then(|g| crate::share_encode::adapter_of(&g.device));
        let ad = real.as_ref().map(|(_, v, n)| l::Adapter { vendor_id: *v, name: n.clone(), software: false });
        let facts = l::Facts { nvenc_opens: true, mft_on_adapter: true, mft_any: true };
        let order = l::plan(ad.as_ref(), facts, &[]);
        let t = l::software_tier(cores, 2560, 1440, 60);
        serde_json::json!({
            "gpus": adapters, "captured": ad.as_ref().map(|a| serde_json::json!({ "name": a.name, "vendorId": a.vendor_id, "vendor": format!("{:?}", a.vendor()).to_lowercase() })),
            "order": order.iter().map(|r| r.as_str()).collect::<Vec<_>>(), "cores": cores,
            "softwareTier": { "w": t.w, "h": t.h, "fps": t.fps }, "noGpu": ad.as_ref().is_none_or(|a| a.vendor() == l::Vendor::Software),
        })
    }

    pub fn gpu_devices() -> Vec<serde_json::Value> {
        use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE};
        let mut out = Vec::new();
        let Ok(f) = (unsafe { CreateDXGIFactory1::<IDXGIFactory1>() }) else { return out };
        for i in 0..16u32 {
            let Ok(a) = (unsafe { f.EnumAdapters1(i) }) else { break };
            let Ok(d) = (unsafe { a.GetDesc1() }) else { continue };
            if d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0 || (d.VendorId == 0 && d.DeviceId == 0) {
                continue;
            }
            let n = d.Description.iter().position(|&c| c == 0).unwrap_or(d.Description.len());
            let name = String::from_utf16_lossy(&d.Description[..n]).trim().chars().take(80).collect::<String>();
            out.push(serde_json::json!({
                "vendor": super::gpu_vendor_name(d.VendorId),
                "vendorId": d.VendorId,
                "deviceId": d.DeviceId,
                "name": if name.is_empty() { serde_json::Value::Null } else { serde_json::json!(name) },
                "active": out.is_empty(),
            }));
        }
        out
    }

    /// `share:get-foreground-info` (Windows): what has the screen right now, for the
    /// share_fps / share_background diagnostics. Names only the foreground program's
    /// basename (cleaned), never a title.
    pub fn foreground_info(source_id: Option<&str>) -> serde_json::Value {
        use windows::Win32::UI::Shell::SHQueryUserNotificationState;
        use windows::Win32::UI::WindowsAndMessaging::{GetClassNameW, GetDesktopWindow, GetForegroundWindow, GetShellWindow, GetWindowRect};
        // share_power.cc IsShellWindow: the desktop / taskbar never "covers" the monitor.
        let is_shell = |h: HWND| -> bool {
            if h == unsafe { GetDesktopWindow() } || h == unsafe { GetShellWindow() } {
                return true;
            }
            let mut cls = [0u16; 64];
            let n = unsafe { GetClassNameW(h, &mut cls) }.max(0) as usize;
            super::is_shell_class(&String::from_utf16_lossy(&cls[..n]))
        };
        const STATES: [&str; 8] = ["QUNS_UNKNOWN", "QUNS_NOT_PRESENT", "QUNS_BUSY", "QUNS_RUNNING_D3D_FULL_SCREEN", "QUNS_PRESENTATION_MODE", "QUNS_ACCEPTS_NOTIFICATIONS", "QUNS_QUIET_TIME", "QUNS_APP"];
        let state = unsafe { SHQueryUserNotificationState() }.ok().map(|q| q.0 as usize).and_then(|i| STATES.get(i).copied()).unwrap_or("QUNS_UNKNOWN");
        let fg = unsafe { GetForegroundWindow() };
        let (mut exe, mut covers, mut ours, mut mon) = (String::new(), false, false, None::<RECT>);
        if !fg.is_invalid() {
            let mut pid = 0u32;
            unsafe { GetWindowThreadProcessId(fg, Some(&mut pid)) };
            if pid != 0 {
                ours = root_of(pid) == std::process::id() || pid == std::process::id();
                exe = super::clean_exe_name(&process_image(pid).unwrap_or_default());
            }
            let m = unsafe { MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST) };
            let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
            let mut wr = RECT::default();
            if unsafe { GetMonitorInfoW(m, &mut mi) }.as_bool() {
                let r = mi.rcMonitor;
                mon = Some(r);
                // Exactly the monitor, like share_power.cc: a maximized window (work area, a few px of
                // invisible frame past the edges) is not fullscreen, and neither is the desktop.
                if !is_shell(fg) && unsafe { GetWindowRect(fg, &mut wr) }.is_ok() {
                    covers = super::rect_is_monitor((wr.left, wr.top, wr.right, wr.bottom), (r.left, r.top, r.right, r.bottom));
                }
            }
        }
        let mons = monitors();
        let on_shared = match source_id.and_then(parse_source_id) {
            Some(SourceRef::Screen(i)) => match (mons.get(i as usize), mon) {
                (Some((_, r, _)), Some(m)) => Some((r.left - m.left).abs() <= 2 && (r.top - m.top).abs() <= 2 && (r.right - m.right).abs() <= 2 && (r.bottom - m.bottom).abs() <= 2),
                _ if mons.len() == 1 => Some(true),
                _ => None,
            },
            _ => None,
        };
        serde_json::json!({ "notificationState": state, "fgExe": exe, "fgCoversMonitor": covers, "fgIsCipherline": ours, "onSharedScreen": on_shared })
    }

    fn process_image(pid: u32) -> Option<String> {
        use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = [0u16; 1024];
            let mut n = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, windows::core::PWSTR(buf.as_mut_ptr()), &mut n).is_ok();
            let _ = CloseHandle(h);
            ok.then(|| String::from_utf16_lossy(&buf[..n as usize]))
        }
    }

    /// `getDisplayRefreshRates`: per monitor (ids match `display_id`), its current Hz.
    pub fn display_refresh_rates() -> Vec<serde_json::Value> {
        let mut out = Vec::new();
        for (i, (m, _rc, primary)) in monitors().into_iter().enumerate() {
            let mut mi = MONITORINFOEXW::default();
            mi.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
            let mut hz = 0u32;
            unsafe {
                if GetMonitorInfoW(m, &mut mi as *mut MONITORINFOEXW as *mut MONITORINFO).as_bool() {
                    let mut dm = DEVMODEW { dmSize: std::mem::size_of::<DEVMODEW>() as u16, ..Default::default() };
                    if EnumDisplaySettingsW(windows::core::PCWSTR(mi.szDevice.as_ptr()), ENUM_CURRENT_SETTINGS, &mut dm).as_bool() {
                        hz = dm.dmDisplayFrequency;
                    }
                }
            }
            // 0/1 mean "hardware default": unknown, not a limit.
            out.push(serde_json::json!({ "id": i.to_string(), "displayFrequency": if hz > 1 { hz } else { 0 }, "isPrimary": primary, "captureFpsCeiling": null }));
        }
        out
    }

    /// `getAudioOutputFacts` (the native addon's getAudioOutputEndpoints, already
    /// normalised the way electron/audio-output-facts.ts maps it on win32).
    pub fn audio_output_facts() -> Vec<serde_json::Value> {
        use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
        use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL, STGM_READ};
        const FORM: [&str; 11] = ["remote", "speakers", "line_level", "headphones", "microphone", "headset", "handset", "digital_passthrough", "spdif", "display", "unknown"];
        let run = || -> windows::core::Result<Vec<serde_json::Value>> {
            unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
                let id_of = |d: &IMMDevice| -> Option<String> { d.GetId().ok().and_then(|p| { let s = p.to_string().ok(); windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as *const _)); s }) };
                let def = en.GetDefaultAudioEndpoint(eRender, eConsole).ok().and_then(|d| id_of(&d));
                let comm = en.GetDefaultAudioEndpoint(eRender, eCommunications).ok().and_then(|d| id_of(&d));
                let col = en.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
                let mut out = Vec::new();
                for i in 0..col.GetCount()?.min(64) {
                    let d = col.Item(i)?;
                    let id = id_of(&d);
                    let props = d.OpenPropertyStore(STGM_READ)?;
                    let name = props.GetValue(&PKEY_Device_FriendlyName).ok().map(|v| v.to_string()).unwrap_or_default();
                    if name.is_empty() {
                        continue;
                    }
                    let mut f = serde_json::json!({ "name": name.chars().take(200).collect::<String>(), "isDefault": id.is_some() && id == def, "isCommunications": id.is_some() && id == comm });
                    if let Ok(v) = props.GetValue(&PKEY_AudioEndpoint_FormFactor) {
                        if let Ok(n) = u32::try_from(&v) {
                            if let Some(ff) = FORM.get(n as usize) {
                                f["formFactor"] = serde_json::json!(ff);
                            }
                        }
                    }
                    if let Ok(v) = props.GetValue(&PKEY_AudioEndpoint_JackSubType) {
                        let g = v.to_string().trim_matches(|c| c == '{' || c == '}').to_lowercase();
                        if g.len() == 36 && g.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
                            f["jackSubType"] = serde_json::json!(g);
                        }
                    }
                    out.push(f);
                }
                Ok(out)
            }
        };
        run().unwrap_or_default()
    }

    /// The tree a "system audio minus Cipherline" capture excludes: the WebView2
    /// browser process when it is alive and really is msedgewebview2.exe, else our own.
    pub fn exclude_target(own: u32, browser: u32) -> u32 {
        use windows::Win32::System::Diagnostics::ToolHelp::*;
        if browser == 0 { return own; }
        let mut found: Option<(u32, String)> = None;
        unsafe {
            let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return own };
            let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            if Process32FirstW(snap, &mut e).is_ok() {
                loop {
                    if e.th32ProcessID == browser {
                        let n = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
                        found = Some((e.th32ParentProcessID, String::from_utf16_lossy(&e.szExeFile[..n]).to_lowercase()));
                        break;
                    }
                    if Process32NextW(snap, &mut e).is_err() { break; }
                }
            }
            let _ = CloseHandle(snap);
        }
        match found {
            Some((parent, exe)) if exe == "msedgewebview2.exe" => {
                crate::hlog!("share audio: excluding webview tree {browser} (parent {parent}, ours {own})");
                browser
            }
            other => {
                crate::hlog!("share audio: webview browser {browser} not usable ({other:?}); excluding our own tree");
                own
            }
        }
    }

    pub fn own_pid() -> u32 {
        unsafe { GetCurrentProcessId() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delivery_meter_counts_and_resets() {
        use std::time::Duration;
        let mut m = DeliveryMeter::default();
        let every = Duration::from_secs(5);
        assert!(m.report(Duration::from_secs(0), every, true).is_none(), "first call starts the clock");
        for i in 0..450 {
            m.frame(i % 10 != 0); // 1 in 10 coalesced
        }
        assert!(m.report(Duration::from_secs(4), every, true).is_none(), "not due yet");
        let line = m.report(Duration::from_secs(5), every, false).expect("due");
        assert_eq!(line, "captured=90.0/s posted=81.0/s coalesced=9.0/s coalesced_pct=10.0 focus=0");
        // reset: the next window starts empty
        assert!(m.report(Duration::from_secs(9), every, true).is_none());
        let line = m.report(Duration::from_secs(10), every, true).unwrap();
        assert!(line.starts_with("captured=0.0/s") && line.contains("coalesced_pct=0.0"), "{line}");
    }

    #[test]
    fn wgc_min_interval_lets_90_and_above_through() {
        // Half the frame period: 90 fps -> 5.56 ms, under a 165 Hz tick (6.06 ms), so every tick arrives.
        assert_eq!(wgc_min_interval_100ns(90.0), 55_556);
        assert!(wgc_min_interval_100ns(90.0) < 60_606);
        assert_eq!(wgc_min_interval_100ns(60.0), 83_333);
        assert_eq!(wgc_min_interval_100ns(240.0), 20_833);
        // Out-of-range and junk values fall back inside the same 1..240 fps window as capture itself.
        assert_eq!(wgc_min_interval_100ns(1000.0), wgc_min_interval_100ns(240.0));
        assert_eq!(wgc_min_interval_100ns(0.0), 5_000_000);
        assert_eq!(wgc_min_interval_100ns(f64::NAN), wgc_min_interval_100ns(30.0));
    }

    /// Frames that WGC would hand over in one second: every display tick no sooner than the min interval after
    /// the last delivered one, then what the pacer lets out of those.
    fn paced_fps(display_hz: f64, fps: f64, jitter_us: i64) -> usize {
        use std::time::Duration;
        let tick = 1.0 / display_hz;
        let min = wgc_min_interval_100ns(fps) as f64 / 1e7;
        let mut pacer = FpsPacer::default();
        let (mut last_arrival, mut sent) = (f64::NEG_INFINITY, 0usize);
        let mut n = 0u64;
        loop {
            // Deterministic +/- jitter on the tick, as a compositor shows.
            let j = if n % 3 == 0 { jitter_us } else if n % 3 == 1 { -jitter_us } else { 0 } as f64 / 1e6;
            let t = n as f64 * tick + j;
            n += 1;
            if t >= 1.0 { break; }
            if t - last_arrival < min { continue; }
            last_arrival = t;
            let now = Duration::from_secs_f64(t.max(0.0));
            if !pacer.gated(now) {
                pacer.sent(now, fps);
                sent += 1;
            }
        }
        sent
    }

    #[test]
    fn pacer_hits_the_target_on_every_common_refresh_rate() {
        // The report-1029fdf1 case: 90 fps on 165 Hz was 82.5 under the old 0.9 x period rule.
        for hz in [120.0, 144.0, 165.0, 170.0, 175.0, 180.0, 240.0, 360.0] {
            for jitter in [0, 400, 900] {
                let got = paced_fps(hz, 90.0, jitter);
                assert!((89..=91).contains(&got), "{hz} Hz, jitter {jitter} us: {got} fps");
            }
        }
        // 60 fps from 144 Hz, 120 from 240: also exact.
        assert!((59..=61).contains(&paced_fps(144.0, 60.0, 300)));
        assert!((119..=121).contains(&paced_fps(240.0, 120.0, 300)));
        // A display slower than the target gives every tick, never more.
        assert_eq!(paced_fps(60.0, 90.0, 0), 60);
    }

    #[test]
    fn pacer_burst_credit_keeps_a_clumpy_source_below_target_whole() {
        use std::time::Duration;
        // A 79 fps source delivered as pairs 1 ms apart every 25 ms, against a 90 fps target.
        let run = |burst: u32| {
            let mut p = FpsPacer::with_burst(burst);
            let (mut sent, mut t) = (0, 0.0f64);
            while t < 5.0 {
                for off in [0.0, 0.001] {
                    let now = Duration::from_secs_f64(t + off);
                    if !p.gated(now) {
                        p.sent(now, 90.0);
                        sent += 1;
                    }
                }
                t += 0.025;
            }
            sent as f64 / 5.0
        };
        assert!(run(0) < 66.0, "no credit loses the second frame of most pairs: {}", run(0));
        assert!(run(1) > 79.0, "with one period of credit nothing is lost: {}", run(1));
        // A source above the target still averages the target.
        let mut p = FpsPacer::with_burst(1);
        let (mut sent, mut t) = (0, 0.0f64);
        while t < 5.0 {
            let now = Duration::from_secs_f64(t);
            if !p.gated(now) {
                p.sent(now, 90.0);
                sent += 1;
            }
            t += 1.0 / 165.0;
        }
        assert!((89.0..=92.0).contains(&(sent as f64 / 5.0)), "{}", sent as f64 / 5.0);
    }

    #[test]
    fn pacer_never_bursts_after_a_still_screen() {
        use std::time::Duration;
        let ms = |v: u64| Duration::from_millis(v);
        let mut p = FpsPacer::default();
        p.sent(ms(0), 90.0);
        // Quiet for 2 s, then frames every 1 ms: the first goes out, and the next only a period later -
        // the schedule restarts from the frame that ended the quiet, it does not "catch up" 180 frames.
        assert!(!p.gated(ms(2000)));
        p.sent(ms(2000), 90.0);
        assert!(p.gated(ms(2001)));
        assert!(p.gated(ms(2008)));
        assert!(!p.gated(ms(2010)), "slot due at 2011.1 ms, taken within slack");
        assert_eq!(p.wait(ms(2000)), Duration::from_micros(11_111 - 1_500) + Duration::from_nanos(111));
    }

    #[test]
    fn covers_monitor_like_share_power_cc() {
        let m = (0, 0, 1920, 1080);
        assert!(rect_is_monitor((0, 0, 1920, 1080), m), "borderless fullscreen");
        assert!(!rect_is_monitor((-8, -8, 1928, 1048), m), "maximized: work area plus the invisible frame");
        assert!(!rect_is_monitor((-1, -1, 1921, 1081), m), "larger than the monitor is not exactly it");
        assert!(is_shell_class("Progman") && is_shell_class("WorkerW") && is_shell_class("Shell_TrayWnd"));
        assert!(!is_shell_class("Notepad"));
    }

    #[test]
    fn frame_host_windows_resolve_to_the_hosted_app() {
        let core = |p: u32| (p, "Windows.UI.Core.CoreWindow".to_string());
        let other = |p: u32| (p, "SomeChild".to_string());
        // an ordinary window: its own process, children ignored
        assert_eq!(frame_host_target(r"C:\Program Files\VLC\vlc.exe", 10, &[core(99)]), 10);
        // a UWP frame: the CoreWindow's process, ahead of any other child
        let afh = r"C:\Windows\System32\ApplicationFrameHost.exe";
        assert_eq!(frame_host_target(afh, 10, &[(10, "ApplicationFrameInputSinkWindow".into()), other(77), core(42)]), 42);
        assert_eq!(frame_host_target("applicationframehost.exe", 10, &[other(77)]), 77);
        // minimised / suspended: only the frame host's own children (or none)
        assert_eq!(frame_host_target(afh, 10, &[(10, "ApplicationFrameTitleBarWindow".into())]), 10);
        assert_eq!(frame_host_target(afh, 10, &[]), 10);
        assert_eq!(frame_host_target(afh, 10, &[(0, "Windows.UI.Core.CoreWindow".into())]), 10, "pid 0 is not a process");
    }

    #[test]
    fn source_ids() {
        assert_eq!(parse_source_id("screen:0:0"), Some(SourceRef::Screen(0)));
        assert_eq!(parse_source_id("screen:2:0"), Some(SourceRef::Screen(2)));
        assert_eq!(parse_source_id("window:132456:0"), Some(SourceRef::Window(132456)));
        for bad in ["", "screen", "screen::0", "window:0:0", "tab:1:0", "window:-1:0", "screen:x:0", "window:1e3:0", "screen:system-picker:0"] {
            assert_eq!(parse_source_id(bad), None, "{bad}");
        }
    }

    #[test]
    fn fit_keeps_aspect_never_upscales_even() {
        assert_eq!(fit_output(3840, 2160, 1920, 1080), (1920, 1080));
        assert_eq!(fit_output(1920, 1080, 3840, 2160), (1920, 1080));
        assert_eq!(fit_output(5120, 1440, 1920, 1080), (1920, 540));
        assert_eq!(fit_output(1001, 701, 4000, 4000), (1000, 700));
        assert_eq!(fit_output(800, 3000, 1920, 1080), (288, 1080));
        assert_eq!(fit_output(1, 1, 100, 100), (2, 2));
    }

    #[test]
    fn slot_seqlock_layout() {
        let ss = slot_size(4, 2);
        let mut buf = vec![0u32; SLOTS * ss / 4 + 1];
        let base = buf.as_mut_ptr() as *mut u8;
        let px = [7u8; 12]; // 4x2 NV12
        let s1 = unsafe { write_slot(base, ss, 1, 4, 2, FMT_NV12, 1234.5, &px) }.unwrap();
        assert_eq!(s1 % 2, 0);
        let bytes = unsafe { std::slice::from_raw_parts(base, SLOTS * ss) };
        let o = ss;
        let u = |i: usize| u32::from_le_bytes(bytes[o + i..o + i + 4].try_into().unwrap());
        assert_eq!((u(0), u(4), u(8), u(12), u(24)), (s1, 4, 2, FMT_NV12, 12));
        assert_eq!(f64::from_le_bytes(bytes[o + 16..o + 24].try_into().unwrap()), 1234.5);
        assert_eq!(&bytes[o + SLOT_HEADER..o + SLOT_HEADER + 12], &px);
        let s2 = unsafe { write_slot(base, ss, 1, 4, 2, FMT_NV12, 0.0, &px) }.unwrap();
        assert!(s2 > s1 && s2 % 2 == 0);
        assert!(unsafe { write_slot(base, ss, 3, 4, 2, FMT_NV12, 0.0, &px) }.is_none());
        assert!(unsafe { write_slot(base, ss, 0, 4, 2, FMT_NV12, 0.0, &[0u8; 1000]) }.is_none());
        assert_eq!(frame_bytes(4, 2, FMT_NV12), 12);
        assert_eq!(frame_bytes(4, 2, FMT_BGRX), 32);
    }
    #[test]
    fn pitched_frames_pack_straight_into_the_slot() {
        // A mapped 4x2 NV12 texture with a 16-byte pitch (12 bytes of padding per row): Y rows then UV row.
        let ss = slot_size(4, 2);
        let mut buf = vec![0u32; SLOTS * ss / 4 + 1];
        let base = buf.as_mut_ptr() as *mut u8;
        let mut mapped = vec![0xEEu8; 16 * 3];
        for (row, vals) in [[1u8, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]].iter().enumerate() {
            mapped[row * 16..row * 16 + 4].copy_from_slice(vals);
        }
        let f = Frame { width: 4, height: 2, format: FMT_NV12, ts_us: 9.0, data: &mapped, pitch: 16 };
        let s = unsafe { write_frame(base, ss, 2, &f) }.unwrap();
        assert_eq!(s % 2, 0);
        let bytes = unsafe { std::slice::from_raw_parts(base, SLOTS * ss) };
        let o = 2 * ss;
        assert_eq!(u32::from_le_bytes(bytes[o + 24..o + 28].try_into().unwrap()), 12);
        assert_eq!(&bytes[o + SLOT_HEADER..o + SLOT_HEADER + 12], &[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
        // a surface smaller than the picture needs is refused, never over-read
        let short = Frame { width: 4, height: 2, format: FMT_NV12, ts_us: 0.0, data: &mapped[..20], pitch: 16 };
        assert!(unsafe { write_frame(base, ss, 0, &short) }.is_none());
        // pitch 0 = the tightly packed path
        let tight = Frame { width: 4, height: 2, format: FMT_NV12, ts_us: 0.0, data: &[7u8; 12], pitch: 0 };
        assert!(unsafe { write_frame(base, ss, 0, &tight) }.is_some());
        // a BGRX picture cropped out of a wider, taller surface (the CPU/GDI path hands over its own buffer)
        let ss2 = slot_size(6, 2);
        let mut buf2 = vec![0u32; SLOTS * ss2 / 4 + 1];
        let base2 = buf2.as_mut_ptr() as *mut u8;
        let wide: Vec<u8> = (0..(8 * 4 * 3) as u32).map(|v| v as u8).collect(); // 8x3 BGRX, rows 32 bytes
        let f = Frame { width: 6, height: 2, format: FMT_BGRX, ts_us: 0.0, data: &wide, pitch: 32 };
        assert!(unsafe { write_frame(base2, ss2, 1, &f) }.is_some());
        let out = unsafe { std::slice::from_raw_parts(base2.add(ss2 + SLOT_HEADER), 48) };
        assert_eq!(&out[..24], &wide[..24]);
        assert_eq!(&out[24..48], &wide[32..56]);
    }
    #[test]
    fn slots_are_sized_for_nv12_and_oversize_bgrx_is_thinned_not_dropped() {
        // 2560x1440: three BGRX slots were 44 MB; NV12 at the box is 5.5 MB a slot
        assert_eq!(slot_size(2560, 1440), SLOT_HEADER + 2560 * 1440 * 3 / 2);
        // a small box still holds the BGRX floor (capped to the box)
        assert_eq!(slot_size(1280, 800), SLOT_HEADER + 1280 * 720 * 4);
        assert_eq!(slot_size(640, 360), SLOT_HEADER + 640 * 360 * 4);
        // every NV12 frame up to the box fits as is
        let ss = slot_size(64, 32);
        let mut buf = vec![0u32; SLOTS * ss / 4 + 1];
        let base = buf.as_mut_ptr() as *mut u8;
        let nv = vec![1u8; 64 * 32 * 3 / 2];
        let f = Frame { width: 64, height: 32, format: FMT_NV12, ts_us: 1.0, data: &nv, pitch: 0 };
        assert!(unsafe { write_frame_fit(base, ss, 0, &f) }.is_some());
        // a BGRX source bigger than the slot: 200x100 into a slot for 64x32 (floor = 64x32 BGRX = 8192 bytes)
        let (w, h) = (200u32, 100u32);
        let pitch = 208 * 4;
        let mut px = vec![0u8; pitch * h as usize];
        for y in 0..h as usize {
            for x in 0..w as usize {
                px[y * pitch + x * 4..y * pitch + x * 4 + 4].copy_from_slice(&[x as u8, y as u8, 7, 0]);
            }
        }
        let big = Frame { width: w, height: h, format: FMT_BGRX, ts_us: 2.0, data: &px, pitch };
        assert!(unsafe { write_frame(base, ss, 1, &big) }.is_none(), "would be dropped without thinning");
        assert!(unsafe { write_frame_fit(base, ss, 1, &big) }.is_some());
        let bytes = unsafe { std::slice::from_raw_parts(base, SLOTS * ss) };
        let o = ss;
        let u = |i: usize| u32::from_le_bytes(bytes[o + i..o + i + 4].try_into().unwrap());
        let (ow, oh, len) = (u(4), u(8), u(24) as usize);
        assert_eq!((ow, oh), (50, 24)); // k = 4: 50x25 -> even 50x24, 4800 bytes <= 8192; k = 3 (66x32) needs 8448
        assert_eq!(len, (ow * oh * 4) as usize);
        let px_at = |x: usize, y: usize| &bytes[o + SLOT_HEADER + (y * ow as usize + x) * 4..o + SLOT_HEADER + (y * ow as usize + x) * 4 + 4];
        assert_eq!(px_at(0, 0), &[0, 0, 7, 0]);
        assert_eq!(px_at(3, 2), &[12, 8, 7, 0]); // source pixel (12, 8)
        assert_eq!(px_at(49, 23), &[196, 92, 7, 0]);
        // a surface shorter than it claims is refused, never over-read
        let short = Frame { width: w, height: h, format: FMT_BGRX, ts_us: 0.0, data: &px[..1000], pitch };
        assert!(unsafe { write_frame_fit(base, ss, 2, &short) }.is_none());
    }
    #[test]
    fn display_hz_follows_electron_order() {
        use serde_json::json;
        let d = [json!({"id":"0","displayFrequency":60,"isPrimary":true}), json!({"id":"1","displayFrequency":144,"isPrimary":false})];
        assert_eq!(resolve_display_hz("screen:1:0", &d), (Some(144), Some("matched")));
        assert_eq!(resolve_display_hz("window:123:0", &d), (Some(60), Some("primary")));
        assert_eq!(resolve_display_hz("", &d), (None, None));
        assert_eq!(resolve_display_hz("window:1:0", &d[1..]), (Some(144), Some("only-display")));
        let z = [json!({"id":"0","displayFrequency":0,"isPrimary":true})];
        assert_eq!(resolve_display_hz("screen:0:0", &z), (None, None));
        assert_eq!(gpu_vendor_name(0x10de), "NVIDIA");
        assert_eq!(gpu_vendor_name(0xabcd), "0xabcd");
    }

    #[test]
    fn foreground_helpers_follow_electron() {
        assert_eq!(clean_exe_name("C:\\Games\\eldenring.exe"), "eldenring.exe");
        assert_eq!(clean_exe_name("a/b/x (1).exe"), "x (1).exe");
        assert_eq!(clean_exe_name("évil.exe"), "");
        assert_eq!(clean_exe_name(&"a".repeat(49)), "");
        assert_eq!(clean_exe_name("  "), "");
        assert_eq!(validate_foreground_request(&serde_json::Value::Null), Ok(None));
        assert_eq!(validate_foreground_request(&serde_json::json!("screen:0:0")), Ok(Some("screen:0:0".into())));
        assert!(validate_foreground_request(&serde_json::json!("tab:1")).is_err());
        assert!(validate_foreground_request(&serde_json::json!(5)).is_err());
    }

}
