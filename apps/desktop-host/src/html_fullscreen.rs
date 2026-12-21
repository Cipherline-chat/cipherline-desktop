//! HTML fullscreen (a video's fullscreen button, YouTube's own button inside its iframe, the call
//! overlay's root request) must be REAL OS fullscreen, the whole display, and leaving it (Esc, the
//! player's exit button) must put the window back exactly as it was: maximized stays maximized, a
//! windowed window gets its bounds back (Electron's `html-fullscreen.ts`; owner 2026-11-23: a video's
//! fullscreen only filled the window).
//!
//! WebView2 reports a page's request through `ContainsFullScreenElementChanged` (main.rs hooks it);
//! the host answers with `set_fullscreen`. This file is the decision logic only, pure, so it is
//! tested without a window: what to do on enter, what to do on leave, what to put right once the OS
//! has settled, and when the window geometry must NOT be persisted.
//!
//! Window-state saving skips while a page-requested fullscreen is active (and while the window is
//! fullscreen for any reason): the display-sized rectangle is never saved as the window's own.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

/// How long the OS gets to finish its own transition before the restore is checked (Electron: 350 ms).
pub const SETTLE_MS: u64 = 350;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// What the window looks like right now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Facts {
    pub maximized: bool,
    pub fullscreen: bool,
    pub bounds: Rect,
}

/// The state to put back after leaving.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Pre {
    pub maximized: bool,
    pub bounds: Rect,
    /// The window was already OS-fullscreen before the page asked (F11-style): leave it alone.
    pub was_fullscreen: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Act {
    SetFullscreen(bool),
    Maximize,
    Unmaximize,
    SetBounds(Rect),
}

#[derive(Default)]
pub struct HtmlFullscreen {
    /// Some between the page's request and the restore after leaving it.
    pre: Option<Pre>,
}

impl HtmlFullscreen {
    pub fn active(&self) -> bool {
        self.pre.is_some()
    }

    /// The page asked for fullscreen (`on = true` with nothing active): remember the window as it is
    /// and ask the OS for fullscreen. A repeat while active does nothing.
    pub fn enter(&mut self, now: Facts) -> Vec<Act> {
        if self.pre.is_some() {
            return vec![];
        }
        self.pre = Some(Pre { maximized: now.maximized, bounds: now.bounds, was_fullscreen: now.fullscreen });
        if now.fullscreen {
            vec![]
        } else {
            vec![Act::SetFullscreen(true)]
        }
    }

    /// The page left fullscreen: what to do right now, and the state to check after `SETTLE_MS`.
    /// `None` = nothing was active. The state stays "active" until [`Self::finish`].
    pub fn leave(&mut self) -> Option<(Vec<Act>, Pre)> {
        let p = self.pre?;
        Some((if p.was_fullscreen { vec![] } else { vec![Act::SetFullscreen(false)] }, p))
    }

    /// The restore after leaving has been applied.
    pub fn finish(&mut self) {
        self.pre = None;
    }
}

/// What still has to be put right once the OS has settled after leaving fullscreen, so the window is
/// exactly as it was.
pub fn restore_plan(pre: &Pre, now: &Facts) -> Vec<Act> {
    // The window was fullscreen before the page asked, or is again: nothing of ours to undo.
    if pre.was_fullscreen || now.fullscreen {
        return vec![];
    }
    if pre.maximized {
        return if now.maximized { vec![] } else { vec![Act::Maximize] };
    }
    let mut out = Vec::new();
    if now.maximized {
        out.push(Act::Unmaximize);
        out.push(Act::SetBounds(pre.bounds));
    } else if now.bounds != pre.bounds {
        out.push(Act::SetBounds(pre.bounds));
    }
    out
}

/// Whether the window geometry may be written to `window-state.json`: never while a page-requested
/// fullscreen is active, and never while the window is fullscreen for any reason.
pub fn may_persist_window_state(html_active: bool, window_fullscreen: bool) -> bool {
    !html_active && !window_fullscreen
}

// ── process-wide state (the shell's single window) ─────────────────────────

static STATE: Mutex<Option<HtmlFullscreen>> = Mutex::new(None);
static ACTIVE: AtomicBool = AtomicBool::new(false);

pub fn with<R>(f: impl FnOnce(&mut HtmlFullscreen) -> R) -> R {
    let mut g = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let st = g.get_or_insert_with(HtmlFullscreen::default);
    let r = f(st);
    ACTIVE.store(st.active(), Ordering::SeqCst);
    r
}

/// True between a page's fullscreen request and the restore after leaving it.
pub fn active() -> bool {
    ACTIVE.load(Ordering::SeqCst)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DISPLAY: Rect = Rect { x: 0, y: 0, width: 1920, height: 1080 };
    const WIN: Rect = Rect { x: 300, y: 200, width: 1366, height: 768 };
    fn f(maximized: bool, fullscreen: bool, bounds: Rect) -> Facts {
        Facts { maximized, fullscreen, bounds }
    }

    #[test]
    fn enter_asks_the_os_for_fullscreen_once() {
        let mut h = HtmlFullscreen::default();
        assert_eq!(h.enter(f(false, false, WIN)), vec![Act::SetFullscreen(true)]);
        assert!(h.active());
        assert_eq!(h.enter(f(false, true, DISPLAY)), vec![], "a repeat event while active does nothing and must not overwrite the saved state");
        let (acts, pre) = h.leave().unwrap();
        assert_eq!(acts, vec![Act::SetFullscreen(false)]);
        assert_eq!(pre, Pre { maximized: false, bounds: WIN, was_fullscreen: false }, "the ORIGINAL state, not the fullscreen one");
    }

    #[test]
    fn windowed_window_gets_its_exact_bounds_back() {
        let pre = Pre { maximized: false, bounds: WIN, was_fullscreen: false };
        // The OS put it back exactly: nothing to do.
        assert_eq!(restore_plan(&pre, &f(false, false, WIN)), vec![]);
        // The OS left it at the display's size: restore the bounds.
        assert_eq!(restore_plan(&pre, &f(false, false, DISPLAY)), vec![Act::SetBounds(WIN)]);
        // The OS left it maximized: un-maximize first, then the bounds.
        assert_eq!(restore_plan(&pre, &f(true, false, DISPLAY)), vec![Act::Unmaximize, Act::SetBounds(WIN)]);
    }

    #[test]
    fn maximized_stays_maximized() {
        let pre = Pre { maximized: true, bounds: WIN, was_fullscreen: false };
        assert_eq!(restore_plan(&pre, &f(true, false, DISPLAY)), vec![]);
        assert_eq!(restore_plan(&pre, &f(false, false, WIN)), vec![Act::Maximize], "the OS dropped the maximized state");
        assert!(!restore_plan(&pre, &f(false, false, WIN)).contains(&Act::SetBounds(WIN)), "a maximized window is not given the windowed bounds");
    }

    #[test]
    fn a_window_that_was_already_fullscreen_is_left_alone() {
        let mut h = HtmlFullscreen::default();
        assert_eq!(h.enter(f(false, true, DISPLAY)), vec![], "already OS-fullscreen: no request");
        let (acts, pre) = h.leave().unwrap();
        assert_eq!(acts, vec![], "and no exit request either");
        assert_eq!(restore_plan(&pre, &f(false, true, DISPLAY)), vec![]);
        assert_eq!(restore_plan(&pre, &f(false, false, WIN)), vec![], "even if the OS dropped it, the user's own fullscreen is not ours to undo");
    }

    #[test]
    fn if_the_window_is_fullscreen_again_after_settling_nothing_is_forced() {
        let pre = Pre { maximized: false, bounds: WIN, was_fullscreen: false };
        assert_eq!(restore_plan(&pre, &f(false, true, DISPLAY)), vec![]);
    }

    #[test]
    fn active_spans_enter_to_finish_and_leave_without_enter_is_nothing() {
        let mut h = HtmlFullscreen::default();
        assert!(h.leave().is_none() && !h.active());
        h.enter(f(false, false, WIN));
        h.leave();
        assert!(h.active(), "still active during the settle window: state saving stays off");
        h.finish();
        assert!(!h.active());
        assert_eq!(h.enter(f(true, false, DISPLAY)), vec![Act::SetFullscreen(true)], "usable again");
    }

    #[test]
    fn window_state_is_never_persisted_while_fullscreen() {
        assert!(may_persist_window_state(false, false));
        assert!(!may_persist_window_state(true, false), "page fullscreen active");
        assert!(!may_persist_window_state(false, true), "window fullscreen for any reason");
        assert!(!may_persist_window_state(true, true));
    }

    #[test]
    fn process_wide_flag_follows_the_state() {
        // Single test touching the global, so no ordering hazards.
        assert!(!active());
        with(|h| h.enter(f(false, false, WIN)));
        assert!(active());
        with(|h| {
            h.leave();
            h.finish();
        });
        assert!(!active());
    }
}
