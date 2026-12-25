//! Crash records, host side: Electron's `diag:*` crash IPC and its session marker
//! (`electron/main.ts`, `electron/session-lifecycle.ts`). Rules are `cl_host::crash`.
//!
//! - The pending list lives in the vault (`diag_pending_crashes`; page-unreadable,
//!   never in a backup), so a record survives the restart the page offers it after.
//! - Unclean exits: a marker in the profile folder is written when this instance is
//!   the live one and removed the moment a quit is asked for (`begin_quit`) or Windows
//!   ends the session. Found at the next start, it is an unclean exit, except when:
//!   another app version (an installer replaced the app), or Windows restarted since
//!   the session began (a shutdown, not Cipherline closing). A real one is offered at
//!   most once a day; later ones in that day are kept for a manual report, unasked.
//! - Packaged (release) builds only, as in Electron: a dev session killed with Ctrl+C
//!   would otherwise prompt every launch.

use serde_json::{json, Value};
use std::sync::{Arc, Mutex, OnceLock};

type Shared = Arc<Mutex<cl_host::bridge::Engine>>;
const STORE_KEY: &str = "diag_pending_crashes";
const LAST_PROMPT_KEY: &str = "diag_unclean_prompt_at";
const PROMPT_EVERY_MS: u64 = 24 * 3600 * 1000;
const MARKER_ENABLED: bool = !cfg!(debug_assertions);

static ENGINE: OnceLock<Shared> = OnceLock::new();
static LIST: Mutex<Vec<Value>> = Mutex::new(Vec::new());
static SUPPRESSED: Mutex<(u32, u32)> = Mutex::new((0, 0)); // (installer_replaced, os_restart)

pub fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}
fn marker_path() -> std::path::PathBuf {
    cl_host::keystore::roaming_dir(crate::PROFILE_DIR).join(cl_host::crash::UNCLEAN_EXIT_MARKER_FILE)
}
fn persist(list: &[Value]) {
    let Some(e) = ENGINE.get() else { return };
    if let Ok(mut e) = e.lock() {
        let _ = if list.is_empty() { e.vault.delete(STORE_KEY) } else { e.vault.set(STORE_KEY, &serde_json::to_string(list).unwrap_or_default()) };
    }
}
fn add(crash: Option<Value>, seen: bool) -> Option<String> {
    let crash = crash?;
    let sig = cl_host::crash::signature(&crash);
    let mut l = LIST.lock().unwrap();
    *l = cl_host::crash::add_pending(&l, crash, seen);
    persist(&l);
    Some(sig)
}

/// Windows' boot time (ms since the epoch).
#[cfg(windows)]
fn boot_time_ms() -> u64 {
    now_ms().saturating_sub(unsafe { windows::Win32::System::SystemInformation::GetTickCount64() })
}
#[cfg(not(windows))]
fn boot_time_ms() -> u64 {
    0
}

/// Load the stored list, judge the previous session, arm ours. Once, at startup.
pub fn init(engine: Shared) {
    let _ = ENGINE.set(engine.clone());
    let version = crate::APP_VERSION;
    let stored = engine.lock().ok().and_then(|e| e.vault.get(STORE_KEY).map(str::to_owned));
    let mut list = cl_host::crash::parse_pending(stored.as_deref());
    // Unseen unclean exits of a version that has since been replaced are not actionable.
    list.retain(|p| !(p["crash"]["kind"] == "unclean_exit" && p["seen"] != json!(true) && p["crash"]["app_version_at_crash"].as_str().is_some_and(|v| v != version)));
    *LIST.lock().unwrap() = list.clone();
    persist(&list);
    if !MARKER_ENABLED {
        return;
    }
    let path = marker_path();
    let leftover = std::fs::read_to_string(&path).ok();
    let now = now_ms();
    if let Some(text) = &leftover {
        let started = serde_json::from_str::<Value>(text).ok().and_then(|m| m["started_at"].as_str().map(str::to_owned));
        let started_ms = started.as_deref().and_then(cl_host::crash::parse_iso_ms);
        match cl_host::crash::from_leftover_marker(Some(text), now, version) {
            None => {
                SUPPRESSED.lock().unwrap().0 += 1;
                cl_host::hlog!("unclean exit of the previous session: suppressed (installer replaced the app)");
            }
            Some(_) if started_ms.is_some_and(|s| boot_time_ms() > s) => {
                SUPPRESSED.lock().unwrap().1 += 1;
                cl_host::hlog!("unclean exit of the previous session: suppressed (Windows restarted since)");
            }
            Some(crash) => {
                let last = engine.lock().ok().and_then(|e| e.vault.get(LAST_PROMPT_KEY).and_then(|v| v.parse::<u64>().ok())).unwrap_or(0);
                let seen = now.saturating_sub(last) < PROMPT_EVERY_MS;
                if !seen {
                    if let Ok(mut e) = engine.lock() {
                        let _ = e.vault.set(LAST_PROMPT_KEY, &now.to_string());
                    }
                }
                cl_host::hlog!("unclean exit of the previous session: kept{}", if seen { " (not prompting: one prompt a day)" } else { "" });
                let trace = std::fs::read_to_string(cl_host::keystore::roaming_dir(crate::PROFILE_DIR).join("crash-dumps").join("last-native-crash.txt")).ok();
                add(Some(cl_host::crash::with_native_trace(crash, trace.as_deref(), started_ms)), seen);
            }
        }
    }
    let _ = std::fs::write(&path, cl_host::crash::serialize_marker(version, now));
}

/// A quit was asked for, or Windows is ending the session.
pub fn clear_marker() {
    if MARKER_ENABLED {
        let _ = std::fs::remove_file(marker_path());
    }
}

pub fn record_renderer_gone(reason: &str, exit: i32, reason_code: i32) -> Option<String> {
    if crate::QUITTING.load(std::sync::atomic::Ordering::SeqCst) {
        return None; // teardown, not a crash
    }
    add(cl_host::crash::with_note(cl_host::crash::from_render_gone(reason, Some(exit as i64), now_ms(), crate::APP_VERSION), &cl_host::crash::failure_note(reason_code, exit as i64)), false)
}
pub fn record_child_gone(process_type: &str, reason: &str, exit: i32, reason_code: i32) -> Option<String> {
    if crate::QUITTING.load(std::sync::atomic::Ordering::SeqCst) || exit as i64 == cl_host::proc_events::STATUS_DLL_INIT_FAILED_LOGOFF {
        return None;
    }
    add(cl_host::crash::with_note(cl_host::crash::from_child_gone(process_type, reason, Some(exit as i64), now_ms(), crate::APP_VERSION), &cl_host::crash::failure_note(reason_code, exit as i64)), false)
}
/// The page handled the GPU restart behind `sig`: seen (the app never closed) + how.
pub fn mark_handled(sig: &str, how: &str) {
    let mut l = LIST.lock().unwrap();
    if let Some(p) = l.iter_mut().find(|p| p["signature"] == sig) {
        p["seen"] = json!(true);
        p["handled"] = json!(how);
    }
    persist(&l);
}

pub fn action(action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    let arg = || args.first().cloned().unwrap_or(Value::Null);
    Some(Ok(match action {
        // 0xC000001D containment: the camera stays on VP8 while a strike is active (cl_host::crash_strike).
        "cameraHwCrashStrike" => json!(STRIKE.active(now_ms())),
        "diagGetPendingCrashes" => Value::Array(LIST.lock().unwrap().clone()),
        "diagClearPendingCrashes" => {
            let mut l = LIST.lock().unwrap();
            match cl_host::crash::parse_signatures(&arg()) {
                None => l.clear(),
                Some(sigs) => l.retain(|p| !sigs.iter().any(|s| p["signature"] == s.as_str())),
            }
            persist(&l);
            Value::Null
        }
        "diagMarkCrashesSeen" => {
            let sigs = cl_host::crash::parse_signatures(&arg());
            let mut l = LIST.lock().unwrap();
            for p in l.iter_mut() {
                if sigs.as_ref().is_none_or(|s| s.iter().any(|x| p["signature"] == x.as_str())) {
                    p["seen"] = json!(true);
                }
            }
            persist(&l);
            Value::Null
        }
        // The boot prompt's answer about an unclean exit; logged (counts only).
        "diagUncleanPromptOutcome" => {
            if let Some(o) = arg().as_str().filter(|o| matches!(*o, "reviewed" | "dismissed")) {
                cl_host::hlog!("unclean-exit prompt: {o}");
            }
            Value::Null
        }
        // How many unclean exits were not offered this launch (counts only).
        "diagGetSuppressedUnclean" => {
            if !MARKER_ENABLED {
                Value::Null
            } else {
                // As suppressedCounts: only classes that happened; null when none.
                let (inst, os) = *SUPPRESSED.lock().unwrap();
                let mut m = serde_json::Map::new();
                if inst > 0 {
                    m.insert("installer_replaced".into(), json!(inst));
                }
                if os > 0 {
                    m.insert("os_restart".into(), json!(os));
                }
                if m.is_empty() { Value::Null } else { Value::Object(m) }
            }
        }
        _ => return None,
    }))
}

/// Renderer 0xC000001D strikes (Electron `crash-strike.ts`), kept in the profile folder.
pub static STRIKE: std::sync::LazyLock<cl_host::crash_strike::CrashStrikeStore> = std::sync::LazyLock::new(|| {
    cl_host::crash_strike::CrashStrikeStore::new(Some(cl_host::keystore::roaming_dir(crate::PROFILE_DIR).join(cl_host::crash_strike::STRIKE_FILE)))
});
