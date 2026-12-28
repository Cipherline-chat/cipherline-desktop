//! The storage shell: a minimal Tauri app that `main()` runs INSTEAD of Cipherline when
//!   - the user's chosen storage folder is missing (drive unplugged, share offline, a
//!     different disk on the same letter), or
//!   - a storage move is in flight (the copy must run while the app — and WebView2's
//!     handles on the profile — are NOT running).
//!
//! Port of Electron's `electron/storage-shell.ts`; same page, same words, same choices.
//!
//! It never opens the user's real profile: its WebView2 profile is `<default>\storage-shell`.
//! Its one window loads Electron's shell page (poc-dist/storage-shell/, built by
//! tools/build-storage-shell.mjs) under `default-src 'none'`; the page may only emit two
//! events ("ready", and one of a fixed set of action names) and listen for the view.
//! No path ever travels from the page: the folder picker is a host dialog.

use cl_host::hlog;
use cl_host::storage_location::{self as loc, check_store_bounded, read_journal, read_pointer, BootDecision, MoveJournal, StoreCheck};
use cl_host::storage_move::{self as mv, MoveEnv, MoveProgress};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Listener, Manager, WebviewUrl, WebviewWindowBuilder};

const LABEL: &str = "storage-shell";
const RETRY_TIMEOUT: Duration = Duration::from_secs(10);
/// How long the move waits for the old app (and its WebView2 browser) to let go of the profile.
const BUSY_WAIT: Duration = Duration::from_secs(60);
const ACTIONS: &[&str] = &["retry", "locate", "use-default", "quit", "cancel", "retry-move", "rollback", "relaunch"];

#[derive(Clone)]
enum View {
    Missing {
        dir: Option<String>,
        reason: String,
        busy: Option<&'static str>,
        notice: Option<String>,
    },
    Move {
        from: String,
        to: String,
        to_default: bool,
        stage: &'static str,
        done: u64,
        total: u64,
        cancelling: bool,
        error: Option<String>,
        finished: Option<Option<String>>,
    },
}

impl View {
    /// What the page gets: the view plus the texts derived from it (Electron's `viewForPage`).
    fn for_page(&self) -> Value {
        match self {
            View::Missing { dir, reason, busy, notice } => json!({
                "mode": "missing", "dir": dir, "reason": reason, "busy": busy, "notice": notice,
                "reasonText": loc::missing_reason_text(reason),
            }),
            View::Move { from, to, to_default, stage, done, total, cancelling, error, finished } => json!({
                "mode": "move", "from": from, "to": to, "toDefault": to_default, "stage": stage,
                "done": done, "total": total, "cancelling": cancelling,
                "error": error.as_ref().map(|c| json!({ "code": c, "text": loc::move_error_text(c) })),
                "finished": finished.as_ref().map(|l| json!({ "leftover": l })),
                "stageText": loc::stage_text(stage, *done, *total),
            }),
        }
    }
}

struct Shell {
    bootstrap: PathBuf,
    view: View,
    expected_store_id: Option<String>,
    move_running: bool,
    cancel: Arc<AtomicBool>,
    initial_journal: Option<MoveJournal>,
    last_push: Instant,
}

type S = Arc<Mutex<Shell>>;

fn push(app: &AppHandle, s: &Shell) {
    let _ = app.emit_to(LABEL, "cl:storage-shell-view", s.view.for_page());
}

fn update(app: &AppHandle, st: &S, f: impl FnOnce(&mut View)) {
    let mut s = st.lock().unwrap();
    f(&mut s.view);
    push(app, &s);
}

fn relaunch(app: &AppHandle) {
    app.restart();
}

fn window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window(LABEL)
}

// ── Missing mode ─────────────────────────────────────────────────────────────

fn set_missing(app: &AppHandle, st: &S, busy: Option<&'static str>, notice: Option<String>) {
    update(app, st, |v| {
        if let View::Missing { busy: b, notice: n, .. } = v {
            *b = busy;
            *n = notice;
        }
    });
}

fn retry(app: &AppHandle, st: &S) {
    let bootstrap = st.lock().unwrap().bootstrap.clone();
    set_missing(app, st, Some("retry"), None);
    let pointer = match read_pointer(&bootstrap) {
        Ok(p) => p,
        Err(_) => {
            update(app, st, |v| {
                if let View::Missing { busy, reason, notice, .. } = v {
                    *busy = None;
                    *reason = "pointer-corrupt".into();
                    *notice = Some("Still can’t read the location setting. Use “Find the folder…” to point Cipherline at your data.".into());
                }
            });
            return;
        }
    };
    // The setting was cleared: the default folder is the location again.
    let Some(p) = pointer else { return relaunch(app) };
    let r = check_store_bounded(Path::new(&p.path), &p.store_id, RETRY_TIMEOUT);
    if r == StoreCheck::Ok {
        return relaunch(app);
    }
    st.lock().unwrap().expected_store_id = Some(p.store_id.clone());
    update(app, st, |v| {
        if let View::Missing { busy, dir, reason, notice } = v {
            *busy = None;
            *dir = Some(p.path.clone());
            *reason = r.as_str().into();
            *notice = Some("Still not reachable.".into());
        }
    });
}

fn locate(app: &AppHandle, st: &S) {
    let (bootstrap, expected) = {
        let s = st.lock().unwrap();
        (s.bootstrap.clone(), s.expected_store_id.clone())
    };
    set_missing(app, st, Some("locate"), None);
    let mut d = rfd::FileDialog::new().set_title("Find your Cipherline data folder");
    if let Some(w) = window(app) {
        d = d.set_parent(&w);
    }
    let Some(picked) = d.pick_folder() else { return set_missing(app, st, None, None) };
    let Some((dir, id)) = mv::locate_store_dir(&picked) else {
        return set_missing(app, st, None, Some("That folder doesn’t hold Cipherline data. Pick the “Cipherline-Next” folder your history was moved to.".into()));
    };
    if expected.as_deref().is_some_and(|e| e != id) {
        let mut m = rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Warning)
            .set_title("Different data folder")
            .set_description("This is a different Cipherline data folder.\n\nIt isn’t the one this computer was last using. If it came from another computer, its keys may not unlock here and you’ll need your recovery key.\n\nUse it anyway?")
            .set_buttons(rfd::MessageButtons::OkCancelCustom("Use this folder".into(), "Cancel".into()));
        if let Some(w) = window(app) {
            m = m.set_parent(&w);
        }
        if !matches!(m.show(), rfd::MessageDialogResult::Custom(ref b) if b == "Use this folder") {
            return set_missing(app, st, None, None);
        }
    }
    match loc::write_pointer(&bootstrap, &dir.display().to_string(), &id) {
        Ok(()) => relaunch(app),
        Err(e) => set_missing(app, st, None, Some(format!("Couldn’t use that folder: {e}"))),
    }
}

fn use_default(app: &AppHandle, st: &S) {
    let bootstrap = st.lock().unwrap().bootstrap.clone();
    set_missing(app, st, Some("default"), None);
    // Anything left in the default folder (an old copy whose cleanup failed) is set aside,
    // never reused and never deleted.
    let r = mv::set_aside_bootstrap_profile(&bootstrap, crate::now_ms_u64()).and_then(|_| loc::clear_pointer(&bootstrap));
    match r {
        Ok(()) => relaunch(app),
        Err(e) => set_missing(app, st, None, Some(format!("Couldn’t switch to the default location: {e}"))),
    }
}

// ── Move mode ────────────────────────────────────────────────────────────────

#[cfg(windows)]
fn pid_alive(pid: u32) -> bool {
    use windows::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    // SAFETY: plain Win32 calls on a handle we own and close.
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
        let mut code = 0u32;
        let alive = GetExitCodeProcess(h, &mut code).is_ok() && code == STILL_ACTIVE.0 as u32;
        let _ = CloseHandle(h);
        alive
    }
}

#[cfg(not(windows))]
fn pid_alive(pid: u32) -> bool {
    pid != 0 && pid != std::process::id() && Path::new("/proc").join(pid.to_string()).exists()
}

/// WebView2's browser outlives the host process by a moment while it flushes the profile;
/// its `lockfile` is held without sharing until it exits.
#[cfg(windows)]
pub(crate) fn webview_locked(profile: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    let f = profile.join("WebView2").join("EBWebView").join("lockfile");
    match std::fs::OpenOptions::new().read(true).share_mode(0).open(&f) {
        Ok(_) => false,
        Err(e) => e.raw_os_error() == Some(32), // ERROR_SHARING_VIOLATION
    }
}

#[cfg(not(windows))]
pub(crate) fn webview_locked(_profile: &Path) -> bool {
    false
}

fn start_move(app: &AppHandle, st: &S, journal: MoveJournal) {
    let (bootstrap, cancel) = {
        let mut s = st.lock().unwrap();
        if s.move_running {
            return;
        }
        s.move_running = true;
        s.cancel = Arc::new(AtomicBool::new(false));
        if let View::Move { stage, done, total, cancelling, error, finished, .. } = &mut s.view {
            *stage = "waiting";
            *done = 0;
            *total = 0;
            *cancelling = false;
            *error = None;
            *finished = None;
        }
        push(app, &s);
        (s.bootstrap.clone(), s.cancel.clone())
    };
    let (app, st) = (app.clone(), st.clone());
    std::thread::spawn(move || {
        let from = PathBuf::from(&journal.from);
        let busy = |pid: u32| pid_alive(pid) || webview_locked(&from);
        let free = |p: &Path| loc::free_bytes(p);
        let now = crate::now_ms_u64;
        let env = MoveEnv { bootstrap: &bootstrap, is_busy: &busy, free_bytes: &free, busy_wait: BUSY_WAIT, now_ms: &now, before_copy_file: None, after_copy: None };
        let mut on_progress = |p: MoveProgress| {
            let mut s = st.lock().unwrap();
            let stage_changed = matches!(&s.view, View::Move { stage, .. } if *stage != p.stage.as_str());
            if let View::Move { stage, done, total, .. } = &mut s.view {
                *stage = p.stage.as_str();
                *done = p.done;
                *total = p.total;
            }
            if stage_changed || s.last_push.elapsed() > Duration::from_millis(100) {
                s.last_push = Instant::now();
                push(&app, &s);
            }
        };
        let r = mv::run_move(&journal, &env, &mut on_progress, &cancel);
        st.lock().unwrap().move_running = false;
        match r {
            Ok(res) => {
                hlog!("storage-shell: move finished{}", if res.leftover.is_some() { " (old copy left behind)" } else { "" });
                let leftover = res.leftover.clone();
                update(&app, &st, |v| {
                    if let View::Move { finished, cancelling, .. } = v {
                        *finished = Some(leftover);
                        *cancelling = false;
                    }
                });
                if res.leftover.is_none() {
                    std::thread::sleep(Duration::from_millis(1200));
                    relaunch(&app);
                }
            }
            Err(e) if e.code == "cancelled" => {
                let j = read_journal(&bootstrap).ok().flatten().unwrap_or(journal);
                mv::rollback_move(&j, &bootstrap);
                hlog!("storage-shell: move cancelled and rolled back");
                relaunch(&app);
            }
            Err(e) => {
                hlog!("storage-shell: move failed: {e}");
                update(&app, &st, |v| {
                    if let View::Move { error, cancelling, .. } = v {
                        *error = Some(e.code.to_string());
                        *cancelling = false;
                    }
                });
            }
        }
    });
}

fn cancel_move(app: &AppHandle, st: &S) {
    let mut s = st.lock().unwrap();
    if !s.move_running {
        return;
    }
    if let View::Move { stage, cancelling, .. } = &mut s.view {
        if *stage == "switching" || *stage == "cleaning" {
            return; // past the point of no return
        }
        *cancelling = true;
    }
    s.cancel.store(true, Ordering::SeqCst);
    push(app, &s);
}

fn current_journal(st: &S) -> Option<MoveJournal> {
    let b = st.lock().unwrap().bootstrap.clone();
    read_journal(&b).ok().flatten()
}

fn dispatch(app: &AppHandle, st: &S, name: &str) {
    let (missing, running) = {
        let s = st.lock().unwrap();
        (matches!(s.view, View::Missing { .. }), s.move_running)
    };
    let missing_idle = missing && matches!(st.lock().unwrap().view, View::Missing { busy: None, .. });
    match name {
        "retry" if missing_idle => retry(app, st),
        "locate" if missing_idle => locate(app, st),
        "use-default" if missing_idle => use_default(app, st),
        "quit" if !running => app.exit(0),
        "cancel" if !missing => cancel_move(app, st),
        "retry-move" if !missing && !running => match current_journal(st) {
            Some(j) => start_move(app, st, j),
            None => relaunch(app),
        },
        "rollback" if !missing && !running => {
            if let Some(j) = current_journal(st) {
                let b = st.lock().unwrap().bootstrap.clone();
                mv::rollback_move(&j, &b);
            }
            relaunch(app)
        }
        "relaunch" if !running => relaunch(app),
        _ => {}
    }
}

/// Run the shell for a missing folder or a move in flight. Never returns to the app.
pub fn run(bootstrap: PathBuf, decision: BootDecision) {
    let profile = bootstrap.join(loc::SHELL_PROFILE_DIR);
    let _ = std::fs::create_dir_all(&profile);
    let (view, expected, journal) = match decision {
        BootDecision::Missing { dir, store_id, reason } => (View::Missing { dir, reason: reason.as_str().into(), busy: None, notice: None }, store_id, None),
        BootDecision::Move { journal } => (
            View::Move { from: journal.from.clone(), to: journal.to.clone(), to_default: journal.to_default, stage: "waiting", done: 0, total: 0, cancelling: false, error: None, finished: None },
            None,
            Some(journal),
        ),
        _ => return,
    };
    let st: S = Arc::new(Mutex::new(Shell {
        bootstrap,
        view,
        expected_store_id: expected,
        move_running: false,
        cancel: Arc::new(AtomicBool::new(false)),
        initial_journal: journal,
        last_push: Instant::now(),
    }));
    let st_close = st.clone();
    let st_setup = st.clone();
    tauri::Builder::default()
        // One shell at a time: a second launch during a move must not start a second copy.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(w) = window(app) {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .on_window_event(move |w, e| {
            // Closing mid-copy is safe (the move resumes next launch), but say so rather than vanish.
            if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                if !st_close.lock().unwrap().move_running {
                    return;
                }
                api.prevent_close();
                let app = w.app_handle().clone();
                let w2 = w.clone();
                std::thread::spawn(move || {
                    let r = rfd::MessageDialog::new()
                        .set_level(rfd::MessageLevel::Info)
                        .set_title("Close Cipherline?")
                        .set_description("The move isn’t finished.\n\nYour data stays in the old folder, and the move picks up again the next time you open Cipherline.")
                        .set_buttons(rfd::MessageButtons::OkCancelCustom("Keep moving".into(), "Close".into()))
                        .set_parent(&w2)
                        .show();
                    if matches!(r, rfd::MessageDialogResult::Custom(ref b) if b == "Close") {
                        app.exit(0);
                    }
                });
            }
        })
        .setup(move |app| {
            let h = app.handle().clone();
            let st = st_setup.clone();
            app.listen_any("cl:storage-shell-ready", move |_| {
                let start = {
                    let mut s = st.lock().unwrap();
                    push(&h, &s);
                    let fresh = matches!(&s.view, View::Move { error: None, finished: None, .. });
                    if fresh && !s.move_running { s.initial_journal.take() } else { None }
                };
                if let Some(j) = start {
                    start_move(&h, &st, j);
                }
            });
            let h = app.handle().clone();
            let st = st_setup.clone();
            app.listen_any("cl:storage-shell-act", move |e| {
                let Ok(name) = serde_json::from_str::<String>(e.payload()) else { return };
                if !ACTIONS.contains(&name.as_str()) {
                    return;
                }
                let (h, st) = (h.clone(), st.clone());
                // Dialogs and probes block: never on the event thread.
                std::thread::spawn(move || dispatch(&h, &st, &name));
            });
            let w = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("storage-shell/index.html".into()))
                .title("Cipherline")
                .inner_size(580.0, 560.0)
                .min_inner_size(460.0, 460.0)
                .center()
                .background_color(tauri::window::Color(0x0B, 0x0F, 0x1E, 0xFF))
                .content_protected(true)
                .data_directory(profile.clone())
                .on_navigation(|u| u.path().starts_with("/storage-shell/") && matches!(u.host_str(), Some("localhost") | Some("tauri.localhost")))
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .build()?;
            let _ = w.set_focus();
            Ok(())
        })
        .build(crate::tauri_context())
        .map(|a| a.run(|_, _| {}))
        .unwrap_or_else(|e| hlog!("storage-shell: failed to start: {e}"));
}
