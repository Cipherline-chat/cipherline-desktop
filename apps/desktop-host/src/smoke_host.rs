//! CI smoke mode, host side (rules: `cl_host::smoke`). The page reports through `smokeReport`; the host adds its own
//! facts, writes `smoke-report.json` into the throwaway profile and quits. Inert unless `cl_host::smoke::decide` said
//! yes at start.
use cl_host::smoke;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::AppHandle;

static ACTIVE: AtomicBool = AtomicBool::new(false);
static STARTED: OnceLock<Instant> = OnceLock::new();
static DONE: AtomicBool = AtomicBool::new(false);

pub fn init(started: Instant) {
    let _ = STARTED.set(started);
    let args: Vec<String> = std::env::args().collect();
    // Both folders in their real (resolved, long) form: TMP often holds the 8.3 short name of a long user name.
    let appdata = std::env::var_os("APPDATA").map(|a| smoke::real_path(&PathBuf::from(a)));
    let temp = smoke::real_path(&std::env::temp_dir());
    let env = std::env::var(smoke::ENV).ok();
    let on = smoke::decide(env.as_deref(), &args, appdata.as_deref(), &temp);
    ACTIVE.store(on, Ordering::SeqCst);
    // This runs before the host log is open: keep the line and write it from `log_decision` once it is.
    let line = if on {
        Some("smoke mode: throwaway profile, reports and quits".to_string())
    } else if env.is_some() {
        Some(format!("smoke mode OFF although {} is set: {}", smoke::ENV, smoke::why_not(env.as_deref(), &args, appdata.as_deref(), &temp)))
    } else {
        None
    };
    let _ = DECISION.set(line);
}

static DECISION: OnceLock<Option<String>> = OnceLock::new();

/// Call once the host log is open: records the smoke decision `init` made before it was.
pub fn log_decision() {
    if let Some(Some(line)) = DECISION.get() {
        cl_host::hlog!("{line}");
    }
}

pub fn active() -> bool {
    ACTIVE.load(Ordering::SeqCst)
}

/// In front of the shim in smoke mode only: tells the shim to watch the page and report (shim/electron-api.js).
pub fn init_script() -> &'static str {
    if active() {
        "window.__CL_SMOKE__=true;"
    } else {
        ""
    }
}

fn elapsed_ms() -> u64 {
    STARTED.get().map(|t| t.elapsed().as_millis() as u64).unwrap_or(0)
}

fn processes(app: &AppHandle) -> Value {
    let list = crate::perf_host::process_metrics(app);
    Value::Array(
        list.iter()
            .map(|m| json!({ "kind": m.kind, "workingSetMb": (m.working_set_kb as f64 / 1024.0 * 10.0).round() / 10.0, "privateMb": m.private_kb.map(|k| (k as f64 / 1024.0 * 10.0).round() / 10.0) }))
            .collect(),
    )
}

fn write_and_quit(app: &AppHandle, report: &Value) {
    if DONE.swap(true, Ordering::SeqCst) {
        return;
    }
    let dir = cl_host::keystore::roaming_dir(crate::PROFILE_DIR);
    let file = dir.join(smoke::REPORT_FILE);
    let tmp = dir.join(format!("{}.tmp", smoke::REPORT_FILE));
    let ok = std::fs::create_dir_all(&dir).is_ok() && std::fs::write(&tmp, report.to_string()).is_ok() && std::fs::rename(&tmp, &file).is_ok();
    cl_host::hlog!("smoke: report {} ({})", if ok { "written" } else { "NOT written" }, report["status"].as_str().unwrap_or("?"));
    let code = if report["ok"] == json!(true) { 0 } else { 1 };
    app.exit(code);
}

/// `smokeReport` from the shim. Refused outside smoke mode.
pub fn page_report(app: &AppHandle, page: &Value) -> Result<Value, String> {
    if !active() {
        return Err("not available".into());
    }
    let r = smoke::report(page, crate::APP_VERSION, elapsed_ms(), processes(app));
    write_and_quit(app, &r);
    Ok(Value::Null)
}

/// The page never reported: a "timeout" report, then quit.
pub fn spawn_deadline(app: AppHandle) {
    let _ = std::thread::Builder::new().name("cl-smoke-deadline".into()).spawn(move || {
        std::thread::sleep(Duration::from_millis(smoke::TIMEOUT_MS));
        if !DONE.load(Ordering::SeqCst) {
            let r = smoke::timeout_report(crate::APP_VERSION, elapsed_ms(), processes(&app));
            write_and_quit(&app, &r);
        }
    });
}
