//! The safe copy of the message store, wired to the app (the rules are in `cl_host::store_safety`; Electron:
//! `electron/store-safety-ipc.ts` and its lines in `electron/main.ts`).
//!
//! Windows only, like the store it guards: WebView2 is Chromium and keeps IndexedDB in files under the profile. WebKit
//! on macOS keeps it in SQLite, outside the profile, and does not delete it on damage in this way; the shim leaves
//! `storeSafety` out there and the page works as before.

use cl_host::store_safety::{LoadReport, Options, StoreSafety, MARK_MS};
use cl_host::hlog;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::{Arc, Once, OnceLock};
use std::time::{Duration, Instant};

static SAFETY: OnceLock<Arc<StoreSafety>> = OnceLock::new();
/// How long to wait for the browser of the instance before this one (a restart) to let go of the files.
const RELEASE_WAIT: Duration = Duration::from_secs(5);

/// Before the window is made: once the page has opened a damaged store, it is gone. Call it when this process is known
/// to be the only instance.
pub fn prepare(profile: &Path, origin: &str) {
    if !cfg!(windows) {
        return;
    }
    let safety = StoreSafety::new(Options {
        profile: profile.to_path_buf(),
        idb: profile.join("WebView2").join("EBWebView").join("Default").join("IndexedDB"),
        origin: origin.to_string(),
        now: Box::new(|| crate::now_ms_u64() as i64),
        log: Box::new(|l| hlog!("store safety: {l}")),
        fault: Box::new(|_| Ok(())),
    });
    let Some(safety) = safety else { return };
    let started = Instant::now();
    let mut held = crate::storage_shell::webview_locked(profile);
    while held && started.elapsed() < RELEASE_WAIT {
        std::thread::sleep(Duration::from_millis(50));
        held = crate::storage_shell::webview_locked(profile);
    }
    let waited = started.elapsed();
    safety.prepare(held);
    hlog!("store safety: looked at the store in {} ms (waited {} ms)", (started.elapsed() - waited).as_millis(), waited.as_millis());
    let _ = SAFETY.set(Arc::new(safety));
}

/// On the way out.
pub fn note_now() {
    if let Some(s) = SAFETY.get() {
        s.note_now();
    }
}

pub fn action(action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    let call = action.strip_prefix("storeSafety")?;
    let Some(s) = SAFETY.get() else { return Some(Err("the store safety is not available".into())) };
    let done = |()| Ok(Value::Null);
    Some(match call {
        "Info" => Ok(json!(s.info())),
        "Opened" => Ok(json!(s.opened(args.first() == Some(&Value::Bool(true))))),
        "Loaded" => match serde_json::from_value::<LoadReport>(args.first().cloned().unwrap_or(Value::Null)) {
            // What the page says is not taken on trust: anything that is not a report changes nothing.
            Err(_) => Ok(json!("ok")),
            Ok(report) => {
                let (verdict, job) = s.loaded(report);
                if let Some(job) = job {
                    let s = s.clone();
                    std::thread::spawn(move || {
                        s.run(job);
                        watch(&s);
                    });
                }
                Ok(json!(verdict))
            }
        },
        "Retry" => Ok(json!(s.retry())),
        "Accept" => Ok(json!(s.accept())),
        "SeenNotice" => done(s.seen_notice()),
        "ReleaseHold" => done(s.release_hold()),
        "Forget" => done(s.forget()),
        // Takes no path from the page.
        "ShowFolder" => crate::open_in_browser(&s.folder_path().to_string_lossy()).map(|()| Value::Null),
        _ => Err(format!("unknown action {action}")),
    })
}

/// While the app runs: how far the log got, and a newer copy now and then.
fn watch(s: &Arc<StoreSafety>) {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let s = s.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(MARK_MS));
            s.tick();
        });
    });
}
