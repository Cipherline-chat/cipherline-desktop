//! Settings → Storage → "Where your data is kept", the host side. Port of Electron's
//! `electron/storage-boot.ts` + `storage-location-ipc.ts` (logic in `cl_host::storage_location`
//! and `cl_host::storage_move`; the copy itself runs in the storage shell, src/storage_shell.rs).
//!
//! * `boot()` runs in `main()` before the vault or WebView2 open: it reads the pointer and
//!   decides where the profile is. A missing chosen folder or an unfinished move hands the
//!   whole process to the storage shell instead.
//! * The renderer never sends a path. A folder comes from a host dialog; the preflight
//!   result carries a one-time token, and `storageLocationStartMove` accepts only that token.
//!   Starting a move writes the journal and restarts: the shell copies with the app closed.
//! * While the data is in a chosen folder, a monitor checks it every 15 s and tells the page
//!   when it stops (or starts) answering.
//!
//! macOS: WKWebView keeps the page's IndexedDB in ~/Library/WebKit/<bundle id>, outside the
//! profile, and has no public API to put it elsewhere. Moving the profile there would split
//! the history from its keys, so the feature is Windows-only in Next; the shim leaves
//! `storageLocation` out on macOS and the renderer hides the card (as in older Electron builds).

use cl_host::storage_location::{
    self as loc, check_store_bounded, decide_boot, read_journal, read_pointer, BootDecision, Platform, PreflightInputs, StoreCheck,
};
use cl_host::{hlog, keystore, restore};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

/// How long boot waits for a chosen folder to answer before calling it missing.
pub const BOOT_CHECK_TIMEOUT: Duration = Duration::from_secs(8);
const MONITOR_INTERVAL: Duration = Duration::from_secs(15);
const MONITOR_TIMEOUT: Duration = Duration::from_secs(5);
/// How long the app may take to quit after "Restart and move" before the move is withdrawn.
const QUIT_GRACE: Duration = Duration::from_secs(20);

pub const STATUS_EVENT: &str = "cl:storage-status";
pub const MOVE_ABORTED_EVENT: &str = "cl:storage-move-aborted";

/// Is the feature offered on this platform (see the module note on macOS)?
pub const SUPPORTED: bool = cfg!(windows);

struct BootState {
    bootstrap: PathBuf,
    data: PathBuf,
    /// Set when the data is in a chosen folder (the marker id the monitor checks).
    relocated_store_id: Option<String>,
}

static STATE: OnceLock<BootState> = OnceLock::new();

/// What `main()` does next.
pub enum Boot {
    /// Open the app on this profile folder.
    Open,
    /// Run the storage shell instead of the app.
    Shell(PathBuf, BootDecision),
}

pub fn bootstrap_dir() -> PathBuf {
    keystore::roaming_dir(crate::PROFILE_DIR)
}

/// The profile folder this launch uses (the default folder until `boot()` has run).
pub fn data_dir() -> PathBuf {
    STATE.get().map(|s| s.data.clone()).unwrap_or_else(bootstrap_dir)
}

/// Decide where the data is. Call once, before the vault opens.
pub fn boot() -> Boot {
    let bootstrap = bootstrap_dir();
    let smoke = crate::smoke_host::active();
    let decision = decide_boot(
        || read_journal(&bootstrap),
        || read_pointer(&bootstrap),
        |dir, id| check_store_bounded(Path::new(dir), id, BOOT_CHECK_TIMEOUT),
        smoke,
    );
    let (data, relocated) = match decision {
        BootDecision::Default => match (!smoke && SUPPORTED).then(|| follow_electron_location(&bootstrap)).flatten() {
            Some((dir, id)) => (dir, Some(id)),
            None => (bootstrap.clone(), None),
        },
        BootDecision::Relocated { dir, store_id } => {
            hlog!("storage: data is in a chosen folder");
            (PathBuf::from(dir), Some(store_id))
        }
        d => {
            hlog!("storage: {} at boot: running the storage shell", if matches!(d, BootDecision::Move { .. }) { "a move is in flight" } else { "the chosen folder is missing" });
            return Boot::Shell(bootstrap, d);
        }
    };
    let _ = STATE.set(BootState { bootstrap, data, relocated_store_id: relocated });
    Boot::Open
}

/// A user whose Electron data lives in a chosen folder (D:\X\Cipherline) and who is being
/// handed over to Next: Next keeps its data in that same chosen folder (D:\X\Cipherline-Next)
/// rather than quietly on C:. Only on a fresh Next profile, only when Electron really moved
/// its data and left a hand-over export there, and only into an absent or empty folder.
fn follow_electron_location(bootstrap: &Path) -> Option<(PathBuf, String)> {
    let electron_boot = keystore::roaming_dir(crate::handover_host::ELECTRON_PROFILE_DIR);
    match loc::follow_electron_location(bootstrap, &electron_boot, cl_host::handover::EXPORT_FILE, BOOT_CHECK_TIMEOUT) {
        loc::Follow::No => None,
        loc::Follow::NotEmpty => {
            hlog!("storage: Electron's data is in a chosen folder, but {} there is not empty; Next stays in its default folder", loc::STORE_SUBDIR);
            None
        }
        loc::Follow::Failed(e) => {
            hlog!("storage: could not follow Electron's chosen folder ({e}); Next stays in its default folder");
            None
        }
        loc::Follow::Followed(dir, id) => {
            hlog!("storage: following Electron's chosen folder for the hand-over");
            Some((dir, id))
        }
    }
}

/// Extra WebView2 switches for a relocated profile: keep the HTTP cache on the local disk
/// (a slow share should not carry cache traffic), as Electron's `disk-cache-dir`.
pub fn webview_args() -> Option<String> {
    let s = STATE.get()?;
    s.relocated_store_id.as_ref()?;
    Some(format!("--disk-cache-dir=\"{}\"", s.bootstrap.join(loc::LOCAL_CACHE_DIR).display()))
}

// ── The page's calls ─────────────────────────────────────────────────────────

struct Pending {
    token: String,
    to: String,
    to_default: bool,
}

static PENDING: Mutex<Option<Pending>> = Mutex::new(None);
static REACHABLE: AtomicBool = AtomicBool::new(true);
static LAST_CHECK: Mutex<StoreCheck> = Mutex::new(StoreCheck::Ok);
static PROBING: Mutex<()> = Mutex::new(());

fn new_token() -> String {
    loc::new_store_id()
}

fn state() -> Result<&'static BootState, String> {
    STATE.get().ok_or_else(|| "storage location not decided".to_string())
}

fn key_protection(engine: &crate::Shared) -> String {
    engine
        .lock()
        .ok()
        .and_then(|mut e| e.call("getKeyProtection", &[]).ok())
        .and_then(|v| v.get("level").and_then(Value::as_str).map(str::to_owned))
        .unwrap_or_else(|| "unknown".into())
}

fn measure(dir: &Path) -> Option<u64> {
    cl_host::storage_move::measure_store(dir).ok().map(|(b, _)| b)
}

fn class_json(c: &loc::LocationClass) -> (Value, Value) {
    (json!(c.kind), json!(c.fs_type))
}

pub fn action(app: &AppHandle, engine: &crate::Shared, action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    if !action.starts_with("storageLocation") {
        return None;
    }
    if !SUPPORTED {
        return Some(Err("storage location is not available on this platform".into()));
    }
    Some(match action {
        "storageLocationGet" => get(engine),
        "storageLocationChoose" => choose(app, engine),
        "storageLocationPreflightDefault" => preflight_default(engine),
        "storageLocationStartMove" => start_move(app, args.first().and_then(Value::as_str).unwrap_or("")),
        "storageLocationAttachChoose" => attach_choose(app),
        "storageLocationAttachConfirm" => attach_confirm(
            app,
            args.first().and_then(Value::as_str).unwrap_or(""),
            args.get(1).and_then(Value::as_str),
        ),
        "storageLocationDetach" => detach(app),
        "storageLocationRecheck" => Ok(probe(app)),
        "storageLocationRestart" => {
            restart_soon(app);
            Ok(Value::Null)
        }
        _ => Err(format!("unknown action {action}")),
    })
}

fn get(engine: &crate::Shared) -> Result<Value, String> {
    let s = state()?;
    let is_default = s.relocated_store_id.is_none();
    let cls = if is_default { loc::LocationClass { kind: "local", fs_type: None } } else { loc::classify_location(&s.data) };
    let (kind, fs_type) = class_json(&cls);
    Ok(json!({
        "current": s.data.display().to_string(),
        "defaultDir": s.bootstrap.display().to_string(),
        "isDefault": is_default,
        "kind": kind,
        "fsType": fs_type,
        "reachable": REACHABLE.load(Ordering::SeqCst),
        "keyProtection": key_protection(engine),
        "sizeBytes": measure(&s.data),
    }))
}

fn choose(app: &AppHandle, engine: &crate::Shared) -> Result<Value, String> {
    *PENDING.lock().unwrap() = None;
    let picked = crate::dialog_on_fresh_thread(app, json!({ "title": "Choose where to keep your Cipherline data" }), |d| d.pick_folder())?;
    let Some(picked) = picked else { return Ok(Value::Null) };
    preflight_folder(&picked, engine)
}

fn preflight_folder(picked: &Path, engine: &crate::Shared) -> Result<Value, String> {
    let s = state()?;
    let platform = Platform::current();
    let picked_s = picked.display().to_string();
    let target = loc::join(&picked_s, loc::STORE_SUBDIR, platform);
    let kp = key_protection(engine);
    let path_problem = loc::target_path_problem(&picked_s, &s.data.to_string_lossy(), &s.bootstrap.to_string_lossy(), platform);
    let target_non_empty = std::fs::read_dir(&target).map(|mut r| r.next().is_some()).unwrap_or(false);
    let cls = loc::classify_location(picked);
    let mbps = if path_problem.is_some() { None } else { loc::measure_write_speed(picked) };
    let free = loc::free_bytes(picked);
    let needed = measure(&s.data).unwrap_or(0);
    let problem = loc::decide_preflight(&PreflightInputs {
        path_problem,
        target_non_empty,
        write_mbps: if path_problem.is_some() { Some(1.0) } else { mbps },
        free,
        needed,
        kind: cls.kind,
        key_protection: &kp,
    });
    let token = problem.is_none().then(new_token);
    *PENDING.lock().unwrap() = token.as_ref().map(|t| Pending { token: t.clone(), to: target.clone(), to_default: false });
    let (kind, fs_type) = class_json(&cls);
    Ok(json!({
        "token": token, "picked": picked_s, "target": target, "toDefault": false, "problem": problem,
        "kind": kind, "fsType": fs_type, "writeMBps": mbps,
        "slow": mbps.is_some_and(|m| m < loc::SLOW_WRITE_MBPS),
        "neededBytes": needed, "freeBytes": free, "keyProtection": kp,
    }))
}

fn preflight_default(engine: &crate::Shared) -> Result<Value, String> {
    *PENDING.lock().unwrap() = None;
    let s = state()?;
    let kp = key_protection(engine);
    let free = loc::free_bytes(&s.bootstrap);
    let needed = measure(&s.data).unwrap_or(0);
    let problem = if s.relocated_store_id.is_none() {
        Some("already-default")
    } else if !loc::has_room_for(free, needed) {
        Some("no-space")
    } else {
        None
    };
    let token = problem.is_none().then(new_token);
    *PENDING.lock().unwrap() = token.as_ref().map(|t| Pending { token: t.clone(), to: s.bootstrap.display().to_string(), to_default: true });
    Ok(json!({
        "token": token, "picked": null, "target": s.bootstrap.display().to_string(), "toDefault": true, "problem": problem,
        "kind": "local", "fsType": null, "writeMBps": null, "slow": false,
        "neededBytes": needed, "freeBytes": free, "keyProtection": kp,
    }))
}

fn start_move(app: &AppHandle, token: &str) -> Result<Value, String> {
    let s = state()?;
    let p = {
        let mut g = PENDING.lock().unwrap();
        match g.take() {
            Some(p) if !token.is_empty() && p.token == token => p,
            other => {
                *g = other;
                return Ok(json!({ "ok": false }));
            }
        }
    };
    let journal = loc::MoveJournal {
        v: 1,
        id: p.token.clone(),
        from: s.data.display().to_string(),
        to: p.to,
        to_default: p.to_default,
        store_id: loc::new_store_id(),
        pid: std::process::id(),
        phase: loc::MovePhase::Pending,
        created_at: crate::now_ms_u64(),
    };
    loc::write_journal(&s.bootstrap, &journal).map_err(|e| e.to_string())?;
    hlog!("storage: move requested ({}); restarting into the storage shell", if journal.to_default { "back to the default folder" } else { "to a chosen folder" });
    // Electron quits with app.quit(), which a quit guard can cancel. Next's one guard is a
    // running Discord import: ask, as closing the window does.
    let app2 = app.clone();
    let id = journal.id.clone();
    let bootstrap = s.bootstrap.clone();
    std::thread::spawn(move || {
        let importing = crate::discord_import_host::QUIT_GUARD.is_running();
        if importing && !crate::confirm_import_quit(&app2) {
            withdraw(&app2, &bootstrap, &id);
            return;
        }
        std::thread::sleep(Duration::from_millis(300)); // let the page get its answer first
        restart(&app2);
    });
    // Belt and braces: should the restart not happen, withdraw the move so it does not
    // start by surprise on some later launch.
    let (app3, bootstrap, id) = (app.clone(), s.bootstrap.clone(), journal.id);
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_GRACE);
        withdraw(&app3, &bootstrap, &id);
    });
    Ok(json!({ "ok": true }))
}

// ── Restore from an existing data folder (after a reinstall) ─────────────────

static ATTACH: Mutex<Option<(String, restore::Found)>> = Mutex::new(None);

fn attach_choose(app: &AppHandle) -> Result<Value, String> {
    *ATTACH.lock().unwrap() = None;
    let picked = crate::dialog_on_fresh_thread(app, json!({ "title": "Find your Cipherline data folder" }), |d| d.pick_folder())?;
    let Some(picked) = picked else { return Ok(Value::Null) };
    let s = state()?;
    let platform = Platform::current();
    let refuse = |dir: &Path, problem: &str| Ok(json!({ "token": null, "dir": dir.display().to_string(), "problem": problem, "needsKey": false }));
    let Some(found) = restore::locate(&picked) else { return refuse(&picked, "no-data") };
    let (dir, needs_key) = match &found {
        restore::Found::Next { dir } => (dir.clone(), false),
        // The classic app's folder: brought across now, so this computer's secure storage
        // must open its key, or the person types the recovery key.
        restore::Found::Classic { dir } => (dir.clone(), keystore::resolve_electron_profile(dir).key.is_none()),
    };
    let dir_s = dir.to_string_lossy();
    if loc::norm_for_compare(&dir_s, platform) == loc::norm_for_compare(&s.data.to_string_lossy(), platform) {
        return refuse(&dir, "already-open");
    }
    if loc::is_inside_or_equal(&s.bootstrap.to_string_lossy(), &dir_s, platform) {
        return refuse(&dir, "inside-bootstrap");
    }
    if let restore::Found::Classic { dir: classic } = &found {
        if !restore::classic_target(classic).is_some_and(|t| restore::is_empty_or_absent(&t)) {
            return refuse(&dir, "not-empty");
        }
    }
    let token = new_token();
    *ATTACH.lock().unwrap() = Some((token.clone(), found));
    Ok(json!({ "token": token, "dir": dir_s, "problem": null, "needsKey": needs_key }))
}

fn attach_confirm(app: &AppHandle, token: &str, typed: Option<&str>) -> Result<Value, String> {
    let s = state()?;
    let Some((want, found)) = ATTACH.lock().unwrap().clone() else { return Ok(json!({ "ok": false, "reason": "expired" })) };
    if token.is_empty() || token != want {
        return Ok(json!({ "ok": false, "reason": "expired" }));
    }
    let done = match &found {
        restore::Found::Next { dir } => restore::attach_next(&s.bootstrap, dir),
        restore::Found::Classic { dir } => {
            let key = keystore::resolve_electron_profile(dir).key.or_else(|| typed.and_then(restore::parse_recovery_key));
            match key {
                Some(key) => restore::restore_classic(&s.bootstrap, dir, &key, crate::now_ms_u64(), keystore::store_poc_key),
                None => Err("wrong-key".into()),
            }
        }
    };
    match done {
        Ok(()) => {
            *ATTACH.lock().unwrap() = None;
            hlog!("storage: restoring from an existing folder; restarting");
            restart_soon(app);
            Ok(json!({ "ok": true }))
        }
        // The token stays good, so the key can be typed again.
        Err(e) if e == "wrong-key" => Ok(json!({ "ok": false, "reason": "wrong-key" })),
        Err(e) => {
            hlog!("storage: restore from a folder failed: {e}");
            Ok(json!({ "ok": false, "reason": "failed" }))
        }
    }
}

/// The locked screen's way back: the default folder again, the chosen one untouched.
fn detach(app: &AppHandle) -> Result<Value, String> {
    let s = state()?;
    if s.relocated_store_id.is_none() {
        return Ok(json!({ "ok": false }));
    }
    loc::clear_pointer(&s.bootstrap).map_err(|e| e.to_string())?;
    restart_soon(app);
    Ok(json!({ "ok": true }))
}

fn withdraw(app: &AppHandle, bootstrap: &Path, id: &str) {
    if let Ok(Some(cur)) = read_journal(bootstrap) {
        if cur.id == id && cur.phase == loc::MovePhase::Pending {
            let _ = loc::clear_journal(bootstrap);
            hlog!("storage: the app did not restart; move withdrawn");
            let _ = app.emit_to("main", MOVE_ABORTED_EVENT, json!({ "reason": "quit-cancelled" }));
        }
    }
}

fn restart(app: &AppHandle) {
    if let Some(engine) = tauri::Manager::try_state::<crate::Shared>(app) {
        if let Ok(mut e) = engine.lock() {
            e.persist_ledgers();
        }
    }
    crate::begin_quit();
    app.restart();
}

fn restart_soon(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        restart(&app);
    });
}

// ── Reachability monitor (chosen folder only) ───────────────────────────────

fn probe(app: &AppHandle) -> Value {
    let Some(s) = STATE.get() else { return json!({ "reachable": true, "check": "ok" }) };
    let Some(id) = s.relocated_store_id.as_deref() else { return json!({ "reachable": true, "check": "ok" }) };
    // One probe at a time; a second caller gets the last answer.
    let Ok(_g) = PROBING.try_lock() else {
        return json!({ "reachable": REACHABLE.load(Ordering::SeqCst), "check": LAST_CHECK.lock().unwrap().as_str() });
    };
    let r = check_store_bounded(&s.data, id, MONITOR_TIMEOUT);
    let ok = r == StoreCheck::Ok;
    let changed = REACHABLE.swap(ok, Ordering::SeqCst) != ok;
    *LAST_CHECK.lock().unwrap() = r;
    let ev = json!({ "reachable": ok, "check": r.as_str() });
    if changed {
        hlog!("storage: chosen folder {}", if ok { "answers again" } else { "stopped answering" });
        let _ = app.emit_to("main", STATUS_EVENT, ev.clone());
    }
    ev
}

/// Start the monitor when the data is in a chosen folder. Call once from setup.
pub fn spawn_monitor(app: AppHandle) {
    if STATE.get().and_then(|s| s.relocated_store_id.as_ref()).is_none() {
        return;
    }
    let _ = std::thread::Builder::new().name("cl-storage-monitor".into()).spawn(move || loop {
        std::thread::sleep(MONITOR_INTERVAL);
        probe(&app);
    });
}
