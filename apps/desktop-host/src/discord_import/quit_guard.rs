//! "An import is running — quit anyway?" (`electron/discord-import/quit-guard.ts`, owner 2026-11-22).
//!
//! The Discord import runs in the background now (renderer: `utils/discordImport/backgroundImport.ts`); quitting
//! mid-import stops it (resume after a restart is out of scope), so the person is asked first. What was copied
//! stays either way.
//!
//! Asked BEFORE a quit starts, at the two user-facing entry points the host owns (the main window's close when it
//! really closes, and the tray's Quit), never from the exit event: by then the quit has begun (the presence
//! "going away" signal, the unclean-exit marker, the RPC gate...) and a cancelled quit would leave them half torn down.
//!
//! Pure of Tauri and of any dialog toolkit (the question is injected), so it is unit-tested on any host.

use std::sync::{Arc, Condvar, Mutex};

pub const QUIT_PROMPT_TITLE: &str = "Import running";
pub const QUIT_PROMPT_MESSAGE: &str = "An import is running \u{2014} quit anyway?";
pub const QUIT_PROMPT_DETAIL: &str = "It will stop and what\u{2019}s copied stays.";
/// Button 0 = keep (the default, and what Esc / closing the dialog means: `cancelId` 0); button 1 = quit.
pub const QUIT_PROMPT_BUTTONS: [&str; 2] = ["Keep importing", "Quit anyway"];
const QUIT_ANYWAY: usize = 1;

/// The dialog's body in one text: Electron shows `message` bold over `detail`; a native box has one description.
pub fn quit_prompt_text() -> String {
    // In the app language (host_i18n.rs); English when none was chosen.
    format!("{}\n\n{}", crate::host_i18n::tr(QUIT_PROMPT_MESSAGE), crate::host_i18n::tr(QUIT_PROMPT_DETAIL))
}

/// The button index for what the native dialog answered: the label of the button pressed, or `None` when it was
/// dismissed (Esc / the close box), which means "Keep importing" like Electron's `cancelId: 0`.
pub fn response_for_label(label: Option<&str>) -> usize {
    if label == Some(QUIT_PROMPT_BUTTONS[QUIT_ANYWAY]) {
        QUIT_ANYWAY
    } else {
        0
    }
}

/// What the dialog said: the button index, or `None` when it could not be shown.
pub type Answer = Option<usize>;

#[derive(Default)]
struct Pending {
    answer: Mutex<Option<bool>>,
    done: Condvar,
}

struct State {
    running: bool,
    pending: Option<Arc<Pending>>,
}

pub struct QuitGuard {
    state: Mutex<State>,
}

impl QuitGuard {
    pub const fn new() -> Self {
        Self { state: Mutex::new(State { running: false, pending: None }) }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// The renderer's report (`discordImportSetRunning`).
    pub fn set_running(&self, running: bool) {
        self.lock().running = running;
    }

    pub fn is_running(&self) -> bool {
        self.lock().running
    }

    /// Before a quit the person asked for. `true` = go ahead (nothing running, or "Quit anyway"); `false` = stay.
    /// One question at a time: a second request while the dialog is up waits for, and gets, the same answer.
    /// A dialog that cannot be shown (or panics) must never trap the person in the app: that is a "go ahead".
    pub fn confirm_quit(&self, ask: impl FnOnce() -> Answer) -> bool {
        let (pending, mine) = {
            let mut g = self.lock();
            if !g.running {
                return true;
            }
            match &g.pending {
                Some(p) => (p.clone(), false),
                None => {
                    let p = Arc::new(Pending::default());
                    g.pending = Some(p.clone());
                    (p, true)
                }
            }
        };
        if mine {
            let go = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(ask)) {
                Ok(Some(response)) => response == QUIT_ANYWAY,
                Ok(None) | Err(_) => true,
            };
            // Clear the slot first, then wake whoever waited (a later request asks afresh, like `.finally`).
            self.lock().pending = None;
            *pending.answer.lock().unwrap_or_else(|p| p.into_inner()) = Some(go);
            pending.done.notify_all();
            return go;
        }
        let mut a = pending.answer.lock().unwrap_or_else(|p| p.into_inner());
        while a.is_none() {
            a = pending.done.wait(a).unwrap_or_else(|p| p.into_inner());
        }
        a.unwrap_or(true)
    }
}

impl Default for QuitGuard {
    fn default() -> Self {
        Self::new()
    }
}

/// What the main window's close sees. Ask first only for a REAL close while an import runs: not hidden to the tray
/// (where the import simply keeps going), not a quit already under way, not one already confirmed.
#[derive(Debug, Clone, Copy)]
pub struct CloseState {
    pub is_quitting: bool,
    pub hides_to_tray: bool,
    pub import_running: bool,
    pub confirmed: bool,
}

pub fn should_ask_before_close(o: CloseState) -> bool {
    o.import_running && !o.is_quitting && !o.hides_to_tray && !o.confirmed
}
