//! Staging lock, host side: Electron's `staging-lock:*` IPC (`electron/main.ts`).
//! Rules and crypto are `cl_host::staging_lock`.
//!
//! Enforced in packaged (release) builds, as in Electron; a dev build is never locked.
//! Every release build refuses the staging channel while locked. A packaged staging build
//! (not a production one, `update::PROD_BUILD`) also locks the whole app:
//! the page shows its full-screen unlock until this device has passed the check once.
//! The remembered unlock is a vault entry bound to the shipped verifier (the page
//! cannot read or write it).

use cl_host::staging_lock::{self as sl, AttemptLimiter, STAGING_UNLOCK_STORE_KEY, STAGING_VERIFIER};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

type Shared = Arc<Mutex<cl_host::bridge::Engine>>;

/// Release builds: the staging channel needs the password.
const ENFORCED: bool = !cfg!(debug_assertions);
/// Only a staging build locks the app itself: a production build (`CL_NEXT_CHANNEL=latest`,
/// `cl_host::update::PROD_BUILD`) is for everyone.
const STAGING_BUILD: bool = ENFORCED && !cl_host::update::PROD_BUILD;
static UNLOCKED: AtomicBool = AtomicBool::new(false);
static LOADED: AtomicBool = AtomicBool::new(false);
static ATTEMPTS: LazyLock<Mutex<AttemptLimiter>> = LazyLock::new(Default::default);

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// `isStagingUnlocked`, loading the remembered marker on first use. Any problem
/// reading it means "locked"; it never blocks.
pub fn unlocked(engine: &Shared) -> bool {
    if !ENFORCED {
        return true;
    }
    if !LOADED.swap(true, Ordering::SeqCst) {
        let marker = engine.lock().ok().and_then(|e| e.vault.get(STAGING_UNLOCK_STORE_KEY).map(str::to_owned));
        if sl::is_valid_unlock_marker(marker.as_deref(), &STAGING_VERIFIER) {
            UNLOCKED.store(true, Ordering::SeqCst);
        }
    }
    UNLOCKED.load(Ordering::SeqCst)
}

fn status(engine: &Shared) -> Value {
    json!({
        "enforced": ENFORCED,
        "isStagingBuild": STAGING_BUILD,
        "unlocked": unlocked(engine),
        "retryAfterMs": ATTEMPTS.lock().unwrap().retry_after_ms(now_ms()),
    })
}

pub fn action(app: &tauri::AppHandle, engine: &Shared, action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    Some(match action {
        "stagingLockStatus" => Ok(status(engine)),
        "stagingUnlock" => {
            let pw = args.first().cloned().unwrap_or(Value::Null);
            if !sl::is_acceptable_input(&pw) {
                return Some(Err("Invalid input".into()));
            }
            if !ENFORCED || unlocked(engine) {
                return Some(Ok(json!({ "ok": true, "retryAfterMs": 0 })));
            }
            let wait = ATTEMPTS.lock().unwrap().retry_after_ms(now_ms());
            if wait > 0 {
                return Some(Ok(json!({ "ok": false, "retryAfterMs": wait })));
            }
            // Nothing about the attempt is logged: not the input, not its length.
            if !sl::verify_password(&pw, &STAGING_VERIFIER) {
                let mut a = ATTEMPTS.lock().unwrap();
                a.record_failure(now_ms());
                return Some(Ok(json!({ "ok": false, "retryAfterMs": a.retry_after_ms(now_ms()) })));
            }
            ATTEMPTS.lock().unwrap().record_success();
            UNLOCKED.store(true, Ordering::SeqCst);
            let marker = sl::serialize_unlock_marker(&STAGING_VERIFIER, now_ms());
            if let Err(e) = engine.lock().map_err(|_| "engine poisoned".to_string()).and_then(|mut e| e.vault.set(STAGING_UNLOCK_STORE_KEY, &marker).map_err(|e| e.to_string())) {
                cl_host::hlog!("staging lock: unlocked for this launch only ({e})");
            }
            cl_host::hlog!("staging lock: staging access unlocked on this device");
            Ok(json!({ "ok": true, "retryAfterMs": 0 }))
        }
        "stagingRelock" => {
            if ENFORCED {
                UNLOCKED.store(false, Ordering::SeqCst);
                if let Ok(mut e) = engine.lock() {
                    let _ = e.vault.delete(STAGING_UNLOCK_STORE_KEY);
                }
                cl_host::hlog!("staging lock: staging access locked again");
                // Electron: forgetting the password also goes back to the Stable channel.
                crate::update_host::set_channel(app, engine, "latest");
            }
            Ok(status(engine))
        }
        _ => return None,
    })
}
