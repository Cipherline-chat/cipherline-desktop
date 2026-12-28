//! Which capture method to use for a share, and when to give up on one.
//!
//! The OBS lesson: no single Windows capture API works on every PC. Windows
//! Graphics Capture (WGC) is the modern default, but some drivers stall it, and
//! older or odd setups refuse it. DXGI Desktop Duplication is the fastest
//! whole-screen path, but it is tied to the GPU that drives that monitor and
//! loses access on mode changes and the secure desktop. GDI (BitBlt /
//! PrintWindow) is slow but works everywhere, including with no GPU at all. So
//! a share walks a chain of methods, and a watchdog moves to the next method
//! when the current one fails to start, never produces a first frame, keeps
//! erroring, or stalls while the source is visibly changing.
//!
//! This file is the pure decision logic; the Windows capture code is in `share.rs`.

use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Wgc,
    Dxgi,
    Gdi,
}

impl Method {
    pub fn name(self) -> &'static str {
        match self {
            Method::Wgc => "wgc",
            Method::Dxgi => "dxgi",
            Method::Gdi => "gdi",
        }
    }
    pub fn parse(s: &str) -> Option<Method> {
        match s.trim().to_ascii_lowercase().as_str() {
            "wgc" => Some(Method::Wgc),
            "dxgi" => Some(Method::Dxgi),
            "gdi" => Some(Method::Gdi),
            _ => None,
        }
    }
}

/// The order to try. DXGI is screens-only. `first` (a test override) is tried
/// first, and the rest of the chain then follows in its usual order.
pub fn chain(is_screen: bool, first: Option<Method>) -> Vec<Method> {
    let base: &[Method] = if is_screen { &[Method::Wgc, Method::Dxgi, Method::Gdi] } else { &[Method::Wgc, Method::Gdi] };
    let first = first.filter(|f| base.contains(f));
    first.into_iter().chain(base.iter().copied().filter(|m| Some(*m) != first)).collect()
}

/// Is a method that gave no first picture itself the trouble (so that it is remembered, and the sharer told)? Not when it was a window that
/// sent nothing: a minimised or hidden one has no picture to give, on a PC where the method works perfectly well.
pub fn method_to_blame(is_screen: bool, hung: bool, arrived: u64) -> bool {
    is_screen || hung || arrived > 0
}

/// The same chain with `last` moved to its end: a method that hung on this PC before (share_memory.rs) stays as the last resort.
pub fn demote(chain: Vec<Method>, last: Method) -> Vec<Method> {
    let (tail, mut head): (Vec<_>, Vec<_>) = chain.into_iter().partition(|m| *m == last);
    head.extend(tail);
    head
}

pub const FIRST_FRAME_WITHIN: Duration = Duration::from_secs(3);
pub const MAX_CONSECUTIVE_ERRORS: u64 = 30;
/// A stall: the source changed at least this many times in the window…
pub const STALL_MIN_CHANGES: usize = 3;
/// …and the method delivered no frame during it.
pub const STALL_WINDOW: Duration = Duration::from_secs(8);

/// What the supervisor saw on one tick, all times since the method started.
#[derive(Debug, Clone, Copy, Default)]
pub struct Observed {
    pub since_start: Duration,
    pub frames: u64,
    pub consecutive_errors: u64,
    /// The method reported something it cannot recover from (device lost twice, rotated display, …).
    pub fatal: bool,
    /// When the last frame was delivered, since start (None = never).
    pub last_frame_at: Option<Duration>,
    /// Pictures arrive, and the method is waiting for a hardware encoder to open. Another capture method would wait for the same encoder;
    /// the opening has its own deadline (share_encode.rs), which ends the hardware share, not the capture.
    pub opening_encoder: bool,
    /// The first picture is owed from here on, since start (zero, or when the encoder finished opening).
    pub owed_from: Duration,
}

/// Stall detection: remembers when the source's sampled thumbnail changed.
#[derive(Debug, Default)]
pub struct Watchdog {
    changes: Vec<Duration>,
}

impl Watchdog {
    pub fn new() -> Self {
        Self::default()
    }

    /// Record that the sampled source looked different at `at` (since start).
    pub fn source_changed(&mut self, at: Duration) {
        self.changes.push(at);
        let keep_from = at.saturating_sub(STALL_WINDOW);
        self.changes.retain(|t| *t >= keep_from);
    }

    /// None = keep the method; Some(reason) = move to the next one.
    pub fn verdict(&self, o: Observed) -> Option<&'static str> {
        if o.fatal {
            return Some("fatal");
        }
        if o.frames == 0 && !o.opening_encoder && o.since_start.saturating_sub(o.owed_from) >= FIRST_FRAME_WITHIN {
            return Some("no_first_frame");
        }
        if o.consecutive_errors >= MAX_CONSECUTIVE_ERRORS {
            return Some("errors");
        }
        // A stall only counts once the method has had a full window to prove itself.
        if o.since_start >= STALL_WINDOW {
            let from = o.since_start.saturating_sub(STALL_WINDOW);
            let changes = self.changes.iter().filter(|t| **t >= from).count();
            let delivered_in_window = o.last_frame_at.is_some_and(|t| t >= from);
            if changes >= STALL_MIN_CHANGES && !delivered_in_window {
                return Some("stalled");
            }
        }
        None
    }
}

// ── Restart the same method after a recoverable loss (2026-12-11) ──────────
//
// A GPU reset (driver update, TDR: DEVICE_REMOVED / DEVICE_RESET) or a display
// mode change under Desktop Duplication marks the running method `fatal`, and the
// chain used to move DOWN for the rest of the share: WGC -> DXGI -> GDI, so one
// driver hiccup or a resolution change left a 90 fps share on GDI's few fps for
// good. A method that HAD delivered frames is restarted once on a fresh device
// first, at most SAME_METHOD_RESTARTS times per SAME_METHOD_WINDOW; one that never
// delivered, or a restart that keeps failing, still moves down as before.

pub const SAME_METHOD_RESTARTS: usize = 3;
pub const SAME_METHOD_WINDOW: Duration = Duration::from_secs(60);
/// A restart the system refuses (Desktop Duplication on a locked PC) is retried every second for this
/// long before the chain moves down.
pub const RESTART_WAIT: Duration = Duration::from_secs(30);

#[derive(Debug, Default)]
pub struct SameMethodRetry {
    recent: Vec<Duration>,
}

impl SameMethodRetry {
    pub fn new() -> Self {
        Self::default()
    }

    /// `at` = time since the SHARE started; `why` = the watchdog's verdict; `frames` = what the
    /// failing run delivered. True = restart the same method (and the restart is counted).
    pub fn allow(&mut self, at: Duration, why: &str, frames: u64) -> bool {
        if why != "fatal" || frames == 0 {
            return false;
        }
        let from = at.saturating_sub(SAME_METHOD_WINDOW);
        self.recent.retain(|t| *t >= from);
        if self.recent.len() >= SAME_METHOD_RESTARTS {
            return false;
        }
        self.recent.push(at);
        true
    }
}

// ── Fullscreen-game trickle (owner reports 2026-12-11) ────────────────────
//
// A whole-SCREEN WGC share with a fullscreen game in front kept delivering a
// trickle (1-15 fps for minutes, 90 asked) instead of stopping: viewers saw a
// frozen picture with live audio. The stall rule above never fires on a trickle
// (it needs an 8 s window with NO frame), and its GDI thumbnail does not see a
// game that presents straight to the display anyway. So the trickle rule keys on
// the foreground instead: another program's window exactly covering the shared
// monitor, for a whole window, while WGC delivers under TRICKLE_MAX_FPS. Then
// the supervisor TRIES Desktop Duplication once and keeps it only if it really
// delivers more (`probe_keeps`); otherwise it goes back to WGC for the rest of
// the share. A covering window that WGC captures fine (borderless games, video
// players) delivers more than that, so it never triggers.

/// How long the game must have covered the screen with WGC trickling.
pub const TRICKLE_WINDOW: Duration = Duration::from_secs(6);
/// Under this many frames per second (averaged over the window) is a trickle.
pub const TRICKLE_MAX_FPS: f64 = 8.0;
/// How long Desktop Duplication gets to prove it delivers more.
pub const PROBE_WINDOW: Duration = Duration::from_secs(6);

/// One-per-second looks at (foreground covers the shared screen, frames delivered so far).
#[derive(Debug, Default)]
pub struct TrickleCheck {
    looks: Vec<(Duration, bool, u64)>,
}

impl TrickleCheck {
    pub fn new() -> Self {
        Self::default()
    }

    /// `at` and `frames` are the CURRENT method's (since its start, its own count).
    pub fn note(&mut self, at: Duration, game_covers: bool, frames: u64) {
        self.looks.push((at, game_covers, frames));
        let keep_from = at.saturating_sub(TRICKLE_WINDOW + Duration::from_secs(2));
        self.looks.retain(|l| l.0 >= keep_from);
    }

    /// Frames per second over the newest `window` (None = not that much history yet).
    pub fn fps_over(&self, window: Duration) -> Option<f64> {
        let (now, _, f_now) = *self.looks.last()?;
        let from = now.checked_sub(window)?;
        let (t0, _, f0) = *self.looks.iter().find(|l| l.0 >= from)?;
        let span = now.saturating_sub(t0).as_secs_f64();
        (span >= window.as_secs_f64() * 0.8).then(|| f_now.saturating_sub(f0) as f64 / span)
    }

    /// The game covered the screen at every look of the window, and WGC trickled.
    pub fn trickling(&self) -> bool {
        let Some(&(now, _, _)) = self.looks.last() else { return false };
        let Some(from) = now.checked_sub(TRICKLE_WINDOW) else { return false };
        let in_window: Vec<_> = self.looks.iter().filter(|l| l.0 >= from).collect();
        if in_window.len() < 4 || !in_window.iter().all(|l| l.1) {
            return false;
        }
        self.fps_over(TRICKLE_WINDOW).is_some_and(|fps| fps < TRICKLE_MAX_FPS)
    }
}

/// Keep the trial method only when it clearly beats the trickle it replaced.
pub fn probe_keeps(trial_fps: f64, trickle_fps: f64) -> bool {
    trial_fps >= (trickle_fps * 1.5).max(trickle_fps + 5.0)
}

/// May the stall watchdog sample the source right now? It reads the SCREEN under the
/// source, so for a window that is only the window's own pixels while the window is in
/// front. Covered by another window (Cipherline itself, the app being worked in), the
/// screen changes while the window does not: WGC rightly sends nothing new, and counting
/// those changes would call a healthy capture "stalled" and drop the share to GDI.
pub fn may_sample(is_screen: bool, window_in_front: bool) -> bool {
    is_screen || window_in_front
}

/// A tiny grey thumbnail's fingerprint, compared between samples. Small
/// differences (noise, a blinking caret) do not count as a change.
pub fn thumb_changed(prev: &[u8], cur: &[u8]) -> bool {
    if prev.len() != cur.len() || prev.is_empty() {
        return true;
    }
    let diff: u64 = prev.iter().zip(cur).map(|(a, b)| (*a as i32 - *b as i32).unsigned_abs() as u64).sum();
    // Mean absolute difference above ~2 levels per pixel.
    diff > 2 * prev.len() as u64
}

#[cfg(test)]
mod tests {
    #[test]
    fn same_method_restarts_only_a_fatal_loss_of_a_working_method() {
        let mut r = SameMethodRetry::new();
        let t = Duration::from_secs(100);
        assert!(!r.allow(t, "stalled", 500), "a stall is not a device loss");
        assert!(!r.allow(t, "no_first_frame", 0));
        assert!(!r.allow(t, "fatal", 0), "never delivered: move down");
        assert!(r.allow(t, "fatal", 500));
        assert!(r.allow(t + Duration::from_secs(1), "fatal", 10));
        assert!(r.allow(t + Duration::from_secs(2), "fatal", 10));
        assert!(!r.allow(t + Duration::from_secs(3), "fatal", 10), "a 4th within a minute moves down");
        // The budget refills once the old restarts age out of the window.
        assert!(r.allow(t + SAME_METHOD_WINDOW + Duration::from_secs(3), "fatal", 10));
    }

    use super::*;
    const S: fn(u64) -> Duration = Duration::from_secs;

    #[test]
    fn chains() {
        use Method::*;
        assert!(may_sample(true, false));
        assert!(may_sample(false, true));
        assert!(!may_sample(false, false), "a covered window's screen pixels are not the window");
        assert_eq!(chain(true, None), vec![Wgc, Dxgi, Gdi]);
        assert_eq!(chain(false, None), vec![Wgc, Gdi]);
        assert_eq!(chain(true, Some(Gdi)), vec![Gdi, Wgc, Dxgi]);
        assert_eq!(chain(true, Some(Dxgi)), vec![Dxgi, Wgc, Gdi]);
        // DXGI cannot capture a window: the override is ignored there.
        assert_eq!(chain(false, Some(Dxgi)), vec![Wgc, Gdi]);
        assert_eq!(Method::parse(" DXGI "), Some(Dxgi));
        assert_eq!(Method::parse("obs"), None);
    }

    #[test]
    fn first_frame_and_errors() {
        let w = Watchdog::new();
        let o = |since, frames, errs| Observed { since_start: since, frames, consecutive_errors: errs, last_frame_at: (frames > 0).then_some(Duration::ZERO), ..Default::default() };
        assert_eq!(w.verdict(o(Duration::from_millis(2999), 0, 0)), None);
        assert_eq!(w.verdict(o(S(3), 0, 0)), Some("no_first_frame"));
        assert_eq!(w.verdict(o(S(3), 1, 29)), None);
        assert_eq!(w.verdict(o(S(3), 1, 30)), Some("errors"));
        assert_eq!(w.verdict(Observed { fatal: true, frames: 100, ..o(S(1), 1, 0) }), Some("fatal"));
    }

    #[test]
    fn a_minimised_window_is_not_the_methods_fault() {
        assert!(!method_to_blame(false, false, 0));
        assert!(method_to_blame(false, true, 0), "a step that hangs is");
        assert!(method_to_blame(false, false, 7), "pictures came and none went out");
        assert!(method_to_blame(true, false, 0), "a screen always has a picture");
    }

    #[test]
    fn a_method_that_hung_here_goes_last_and_is_never_dropped() {
        use Method::*;
        assert_eq!(demote(chain(true, None), Wgc), vec![Dxgi, Gdi, Wgc]);
        assert_eq!(demote(chain(false, None), Wgc), vec![Gdi, Wgc]);
        assert_eq!(demote(vec![Gdi], Wgc), vec![Gdi]);
    }

    #[test]
    fn an_encoder_that_is_opening_is_not_a_capture_without_pictures() {
        let w = Watchdog::new();
        let o = Observed { since_start: S(8), opening_encoder: true, ..Default::default() };
        assert_eq!(w.verdict(o), None, "the opening has its own deadline");
        // Opened after 8 s: the first picture is owed from then on.
        let o = Observed { since_start: S(10), owed_from: S(8), ..Default::default() };
        assert_eq!(w.verdict(o), None);
        assert_eq!(w.verdict(Observed { since_start: S(11), ..o }), Some("no_first_frame"));
    }

    #[test]
    fn a_still_source_is_not_a_stall() {
        // WGC/DXGI send nothing while the screen is still: that is fine.
        let w = Watchdog::new();
        let o = Observed { since_start: S(60), frames: 1, last_frame_at: Some(S(0)), ..Default::default() };
        assert_eq!(w.verdict(o), None);
    }

    #[test]
    fn a_changing_source_with_no_frames_is_a_stall() {
        let mut w = Watchdog::new();
        for t in [20, 22, 24] {
            w.source_changed(S(t));
        }
        let o = |last| Observed { since_start: S(25), frames: 10, last_frame_at: Some(S(last)), ..Default::default() };
        assert_eq!(w.verdict(o(10)), Some("stalled"));
        assert_eq!(w.verdict(o(18)), None); // a frame inside the window: alive
        // Two changes are not enough.
        let mut w2 = Watchdog::new();
        w2.source_changed(S(20));
        w2.source_changed(S(24));
        assert_eq!(w2.verdict(o(10)), None);
        // Old changes age out.
        let mut w3 = Watchdog::new();
        for t in [1, 2, 3] {
            w3.source_changed(S(t));
        }
        assert_eq!(w3.verdict(o(0)), None);
        // Never judged before a full window has passed.
        let mut w4 = Watchdog::new();
        for t in [1, 2, 3] {
            w4.source_changed(S(t));
        }
        assert_eq!(w4.verdict(Observed { since_start: S(5), frames: 1, last_frame_at: Some(S(0)), ..Default::default() }), None);
    }

    /// One look a second from `from` to `to` (inclusive), at `fps`, game covering or not.
    fn looks(t: &mut TrickleCheck, from: u64, to: u64, fps: u64, covers: bool, frames: &mut u64) {
        for s in from..=to {
            t.note(S(s), covers, *frames);
            *frames += fps;
        }
    }

    #[test]
    fn a_game_with_a_trickling_capture_is_caught() {
        // Report c21292db: BeamNG fullscreen, WGC at 1-6 fps.
        let mut t = TrickleCheck::new();
        let mut f = 0;
        looks(&mut t, 0, 3, 3, true, &mut f);
        assert!(!t.trickling(), "needs a whole window first");
        looks(&mut t, 4, 8, 3, true, &mut f);
        assert!(t.trickling());
        let fps = t.fps_over(TRICKLE_WINDOW).unwrap();
        assert!((fps - 3.0).abs() < 0.01, "{fps}");
    }

    #[test]
    fn no_game_or_a_healthy_capture_is_left_alone() {
        // A still desktop: WGC sends ~nothing, but nothing covers the screen.
        let mut t = TrickleCheck::new();
        let mut f = 0;
        looks(&mut t, 0, 20, 0, false, &mut f);
        assert!(!t.trickling());
        // A borderless game or fullscreen video that WGC captures well.
        let mut t = TrickleCheck::new();
        looks(&mut t, 0, 20, 60, true, &mut f);
        assert!(!t.trickling());
        // Just at the limit is not a trickle; just under is.
        let mut t = TrickleCheck::new();
        looks(&mut t, 0, 20, 8, true, &mut f);
        assert!(!t.trickling());
        let mut t = TrickleCheck::new();
        looks(&mut t, 0, 20, 7, true, &mut f);
        assert!(t.trickling());
        // The game left the screen for one look inside the window: wait.
        let mut t = TrickleCheck::new();
        looks(&mut t, 0, 10, 2, true, &mut f);
        looks(&mut t, 11, 11, 2, false, &mut f);
        looks(&mut t, 12, 14, 2, true, &mut f);
        assert!(!t.trickling());
        looks(&mut t, 15, 18, 2, true, &mut f);
        assert!(t.trickling(), "a full window again after it came back");
    }

    #[test]
    fn the_trial_must_clearly_win() {
        assert!(!probe_keeps(3.0, 3.0));
        assert!(!probe_keeps(7.0, 3.0));
        assert!(probe_keeps(8.0, 3.0));
        assert!(probe_keeps(85.0, 6.0));
        assert!(!probe_keeps(0.0, 0.0));
        assert!(probe_keeps(5.0, 0.0));
    }

    #[test]
    fn thumb_noise_is_ignored() {
        let a = vec![100u8; 576];
        let mut b = a.clone();
        b[0] = 140; // one changed pixel (a caret)
        assert!(!thumb_changed(&a, &b));
        let c = vec![110u8; 576];
        assert!(thumb_changed(&a, &c));
        assert!(thumb_changed(&a, &a[..10]));
    }
}
