//! Performance log, host side: Electron's `perf:*` IPC and its freeze-monitor wiring
//! (`electron/main.ts`). The log itself is `cl_host::freeze::FreezeMonitor`.
//!
//! - A watchdog thread asks the UI thread to run a tiny probe every 100 ms and records how
//!   late it ran (Electron times its own event loop the same way). A UI thread blocked
//!   for 200 ms (100 ms during a capture) freezes the whole window, so it is a row.
//!   While the window is hidden or minimised (and no capture runs) it probes once a
//!   second: nothing is on screen to freeze, and ten wakeups a second cost battery.
//! - "Run a 60-second freeze capture" lowers that threshold and adds a per-process CPU
//!   and memory row every 2 s: this process plus WebView2's (browser, renderers, GPU,
//!   utilities) from `GetProcessInfos`.
//! - The page sends its own long tasks (`perfRecord`) and `call:*` breadcrumbs.

use cl_host::freeze::{FreezeMonitor, ProcMetric};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager};

static MON: LazyLock<Mutex<FreezeMonitor>> = LazyLock::new(Default::default);
static CAPTURE_GEN: AtomicU64 = AtomicU64::new(0);
static LAST_METRICS_AT: AtomicU64 = AtomicU64::new(0);
static LAST_STALL_METRICS_AT: AtomicU64 = AtomicU64::new(0);
static LAST_MEM_HIGH_AT: AtomicU64 = AtomicU64::new(0);
static STARTED: AtomicBool = AtomicBool::new(false);
/// The UI thread's OS id (set once, on that thread), so a long stall can be named. 0 = unknown.
static UI_THREAD_ID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
static LAST_STACK_AT: AtomicU64 = AtomicU64::new(0);

const PROBE_VISIBLE: Duration = Duration::from_millis(100);
const PROBE_HIDDEN: Duration = Duration::from_secs(1);

fn now() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

/// A lifecycle event for the log (static label + static detail words).
pub fn event(name: &str, ms: f64, detail: Option<&str>) {
    MON.lock().unwrap().event(name, ms, detail, now());
}

/// Name a span of host work, so a stall it overlaps says what was running.
pub fn begin(label: &str) -> u64 {
    MON.lock().unwrap().begin(label, now())
}
pub fn end(id: u64) {
    MON.lock().unwrap().end(id, now());
}

/// Start the UI-thread watchdog (once).
pub fn spawn(app: AppHandle) {
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let started_ms = process_uptime_ms();
    event("startup:app-ready", started_ms, Some("ms since process start"));
    #[cfg(windows)]
    {
        let _ = app.run_on_main_thread(|| UI_THREAD_ID.store(unsafe { windows::Win32::System::Threading::GetCurrentThreadId() }, Ordering::Relaxed));
    }
    // The previous session ended while memory was very high: say so once, after things have settled (mem_high.rs).
    let _ = std::thread::Builder::new().name("cl-mem-prev".into()).spawn(|| {
        std::thread::sleep(Duration::from_secs(5));
        if let Some((row, up_min)) = cl_host::mem_high::take(&crate::storage_host::data_dir()) {
            event("mem:high_prev", 0.0, Some(&format!("up {up_min}min")));
            let r = cl_host::mem_high::fit_row(&format!("prev-high: {row}"));
            if !r.is_empty() {
                MON.lock().unwrap().metrics(&r, now());
            }
        }
    });
    let _ = std::thread::Builder::new().name("cl-freeze-watch".into()).spawn(move || watch(app));
}

/// The probe has not run for `STALL_STACK_AFTER_MS`: record where the UI thread is (one `main:stall-stack` event row).
/// At most once per `STALL_STACK_MIN_GAP_MS`, and only module basenames + offsets go in. See `cl_host::stall_stack`.
fn note_stall_stack(sent: f64) {
    use cl_host::stall_stack::{capture_raw, format_stack, resolve, STALL_STACK_MIN_GAP_MS};
    let t = now() as u64;
    if t.saturating_sub(LAST_STACK_AT.load(Ordering::Relaxed)) < STALL_STACK_MIN_GAP_MS {
        return;
    }
    let ips = capture_raw(UI_THREAD_ID.load(Ordering::Relaxed));
    if ips.is_empty() {
        return;
    }
    LAST_STACK_AT.store(t, Ordering::Relaxed);
    let labels: Vec<String> = ips.iter().map(|&ip| resolve(ip)).collect();
    event("main:stall-stack", (now() - sent).max(0.0), Some(format_stack(&labels).as_str()));
}

fn watch(app: AppHandle) {
    let mut period = PROBE_VISIBLE;
    loop {
        std::thread::sleep(period);
        let (tx, rx) = std::sync::mpsc::channel();
        let window = app.get_webview_window("main");
        let sent = now();
        if app
            .run_on_main_thread(move || {
                let ran = now();
                // Asked here, on the UI thread, where the answer needs no second round trip.
                let hidden = window.is_some_and(|w| !w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false));
                let _ = tx.send((ran, hidden));
            })
            .is_err()
        {
            return; // shutting down
        }
        let waited = match rx.recv_timeout(Duration::from_millis(cl_host::stall_stack::STALL_STACK_AFTER_MS)) {
            Ok(v) => Ok(v),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                // Still blocked after 3 s: name where, then keep waiting as before.
                note_stall_stack(sent);
                rx.recv_timeout(Duration::from_secs(120))
            }
            Err(e) => Err(e),
        };
        let Ok((ran, hidden)) = waited else { continue };
        let (stall, capturing) = {
            let mut m = MON.lock().unwrap();
            (m.loop_lag(sent, ran - sent, ran), m.capture_active(ran))
        };
        period = if hidden && !capturing { PROBE_HIDDEN } else { PROBE_VISIBLE };
        // After a long stall, record what every process was doing right then.
        if let Some(ms) = stall {
            let t = ran as u64;
            if ms >= 1000.0 && t.saturating_sub(LAST_STALL_METRICS_AT.load(Ordering::Relaxed)) >= 5000 {
                LAST_STALL_METRICS_AT.store(t, Ordering::Relaxed);
                sample_metrics(&app, "after-stall", 0);
            }
        }
    }
}

pub fn action(app: &AppHandle, action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    let arg = |i: usize| args.get(i).cloned().unwrap_or(Value::Null);
    Some(Ok(match action {
        // `perf:get-process-cpu`: this page's renderer and the GPU process, % of one core.
        "getProcessCpu" => {
            let m = process_metrics(app);
            let pct = |k: &str| m.iter().find(|p| p.kind == k).map(|p| json!(p.cpu_percent)).unwrap_or(Value::Null);
            json!({ "renderer": pct("Tab"), "gpu": pct("GPU") })
        }
        "perfRecord" => json!(MON.lock().unwrap().record_from_renderer(&arg(0))),
        "perfGetLog" => Value::Array(MON.lock().unwrap().snapshot().iter().map(|e| e.to_json()).collect()),
        "perfClear" => {
            MON.lock().unwrap().clear();
            Value::Null
        }
        "perfBreadcrumb" => json!(MON.lock().unwrap().breadcrumb(&arg(0), &arg(1), now())),
        "perfStartCapture" => {
            let ms = arg(0).as_f64().filter(|m| m.is_finite()).map_or(60_000.0, |m| m.clamp(5000.0, 300_000.0));
            MON.lock().unwrap().start_capture(ms, now());
            sample_metrics(app, "capture", 0);
            let gen = CAPTURE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
            let app = app.clone();
            let until = now() + ms;
            let _ = std::thread::Builder::new().name("cl-perf-capture".into()).spawn(move || loop {
                std::thread::sleep(Duration::from_secs(2));
                if CAPTURE_GEN.load(Ordering::SeqCst) != gen {
                    return; // a newer capture took over
                }
                if now() >= until {
                    event("capture:end", 0.0, None);
                    sample_metrics(&app, "capture", 0);
                    return;
                }
                sample_metrics(&app, "capture", 0);
            });
            Value::Null
        }
        _ => return None,
    }))
}

/// `sampleMetrics`: one `metrics` row, at most every `min_gap_ms`.
fn sample_metrics(app: &AppHandle, why: &str, min_gap_ms: u64) {
    let t = now() as u64;
    if t.saturating_sub(LAST_METRICS_AT.load(Ordering::Relaxed)) < min_gap_ms {
        return;
    }
    LAST_METRICS_AT.store(t, Ordering::Relaxed);
    let procs = process_metrics(app);
    if procs.is_empty() {
        return;
    }
    let summary = cl_host::freeze::summarize_metrics(&procs);
    let row = format!("{why}: {summary}");
    MON.lock().unwrap().metrics(&row, now());
    // Memory very high: keep that row on disk so a report sent after a restart still has it (mem_high.rs).
    if cl_host::mem_high::should_capture(cl_host::mem_high::total_mb(&procs), t as f64, LAST_MEM_HIGH_AT.load(Ordering::Relaxed) as f64)
        && cl_host::mem_high::write(&crate::storage_host::data_dir(), &summary, process_uptime_ms() / 60_000.0)
    {
        LAST_MEM_HIGH_AT.store(t, Ordering::Relaxed);
        event("mem:high", 0.0, Some(&format!("up {}min", (process_uptime_ms() / 60_000.0).round() as u64)));
    }
}

#[cfg(windows)]
pub(crate) fn process_uptime_ms() -> f64 {
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
    let (mut c, mut e, mut k, mut u) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
    unsafe {
        if GetProcessTimes(GetCurrentProcess(), &mut c, &mut e, &mut k, &mut u).is_err() {
            return 0.0;
        }
    }
    let created = ((c.dwHighDateTime as u64) << 32 | c.dwLowDateTime as u64) as f64 / 10_000.0 - 11_644_473_600_000.0;
    (now() - created).max(0.0)
}
#[cfg(not(windows))]
pub(crate) fn process_uptime_ms() -> f64 {
    0.0
}

/// CPU (% of one core since the previous sample of that pid) and memory, for this
/// process and every WebView2 process.
#[cfg(windows)]
pub(crate) fn process_metrics(app: &AppHandle) -> Vec<ProcMetric> {
    use std::collections::HashMap;
    use windows::Win32::Foundation::{CloseHandle, FILETIME};
    use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX};
    use windows::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    static PREV: LazyLock<Mutex<HashMap<u32, (f64, f64)>>> = LazyLock::new(Default::default);

    let mut pids: Vec<(u32, &'static str)> = vec![(std::process::id(), "Host")];
    if let Some(w) = app.get_webview_window("main") {
        let (tx, rx) = std::sync::mpsc::channel();
        let _ = w.with_webview(move |wv| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::*;
            let mut out = Vec::new();
            if let Ok(env) = windows::core::Interface::cast::<ICoreWebView2Environment8>(&wv.environment()) {
                if let Ok(list) = env.GetProcessInfos() {
                    let mut n = 0u32;
                    let _ = list.Count(&mut n);
                    for i in 0..n.min(64) {
                        let Ok(p) = list.GetValueAtIndex(i) else { continue };
                        let (mut pid, mut kind) = (0i32, COREWEBVIEW2_PROCESS_KIND::default());
                        if p.ProcessId(&mut pid).is_err() || p.Kind(&mut kind).is_err() {
                            continue;
                        }
                        let k = match kind {
                            COREWEBVIEW2_PROCESS_KIND_BROWSER => "Browser",
                            COREWEBVIEW2_PROCESS_KIND_RENDERER => "Tab",
                            COREWEBVIEW2_PROCESS_KIND_GPU => "GPU",
                            COREWEBVIEW2_PROCESS_KIND_UTILITY => "Utility",
                            _ => "Other",
                        };
                        out.push((pid as u32, k));
                    }
                }
            }
            let _ = tx.send(out);
        });
        if let Ok(more) = rx.recv_timeout(Duration::from_secs(2)) {
            pids.extend(more);
        }
    }
    let t = now();
    let mut prev = PREV.lock().unwrap();
    // forget processes that are gone (each WebView2 restart brings new pids)
    prev.retain(|p, _| pids.iter().any(|(q, _)| q == p));
    let mut out = Vec::new();
    for (pid, kind) in pids {
        let Ok(h) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }) else { continue };
        let (mut c, mut e, mut k, mut u) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
        let ft = |f: FILETIME| ((f.dwHighDateTime as u64) << 32 | f.dwLowDateTime as u64) as f64 / 10_000.0;
        let cpu_ms = if unsafe { GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u) }.is_ok() { ft(k) + ft(u) } else { 0.0 };
        let mut mc = PROCESS_MEMORY_COUNTERS_EX { cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32, ..Default::default() };
        let mem_ok = unsafe { GetProcessMemoryInfo(h, &mut mc as *mut _ as *mut PROCESS_MEMORY_COUNTERS, mc.cb) }.is_ok();
        let _ = unsafe { CloseHandle(h) };
        let cpu_percent = match prev.insert(pid, (t, cpu_ms)) {
            Some((pt, pc)) if t > pt => ((cpu_ms - pc) / (t - pt) * 100.0).max(0.0),
            _ => 0.0,
        };
        out.push(ProcMetric {
            kind,
            cpu_percent,
            working_set_kb: if mem_ok { mc.WorkingSetSize as u64 / 1024 } else { 0 },
            private_kb: mem_ok.then_some(mc.PrivateUsage as u64 / 1024),
        });
    }
    out
}
#[cfg(not(windows))]
pub(crate) fn process_metrics(_app: &AppHandle) -> Vec<ProcMetric> {
    Vec::new()
}
