//! WebView2 process failures: what Electron does on `render-process-gone`,
//! `unresponsive` / `responsive` and a GPU `child-process-gone` (`electron/main.ts`).
//!
//! - Page process gone: the share and its consent end, the crash is recorded, and the
//!   page is reloaded (deferred), unless it crashed more than 3 times in 60 s, when
//!   an error box says so instead of looping.
//! - Page unresponsive: `cl:renderer-unresponsive` (the page's hang banner, shown once
//!   it can paint again); a probe script then runs every second, and its first answer
//!   is `cl:renderer-responsive` (WebView2 has no "responsive again" event).
//! - GPU process gone: `cl:gpu-restarted` with the restart's seq; the page answers
//!   `reportGpuRecovery`, which marks the crash record handled.
//! - The browser process gone: nothing in this window can recover, so the app restarts.

use cl_host::proc_events::{self, GpuRestartLedger};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Emitter};
#[cfg(windows)]
use tauri::Manager;

static GPU: LazyLock<Mutex<GpuRestartLedger>> = LazyLock::new(Default::default);
static CRASHES: Mutex<Vec<f64>> = Mutex::new(Vec::new());
static PROBING: AtomicBool = AtomicBool::new(false);

fn now() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

pub fn action(action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    Some(match action {
        "reportGpuRecovery" => {
            let Some((seq, outcome)) = proc_events::parse_recovery_report(&args.first().cloned().unwrap_or(Value::Null)) else {
                return Some(Err("invalid gpu recovery report".into()));
            };
            let sig = GPU.lock().unwrap().resolve(seq);
            cl_host::hlog!("GPU restart #{seq}: page reports {outcome}");
            if let Some(Some(sig)) = sig {
                crate::crash_host::mark_handled(&sig, outcome);
            }
            Ok(Value::Null)
        }
        _ => return None,
    })
}

#[cfg(windows)]
pub fn watch(w: &tauri::WebviewWindow) {
    let app = w.app_handle().clone();
    let _ = w.with_webview(move |wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        // The WebView2 browser process: its tree (renderer, GPU, audio service)
        // is where ALL of Cipherline's sound plays, so screen-share audio
        // excludes it (share_host startWindowAudioCapture).
        let mut bpid = 0u32;
        if core.BrowserProcessId(&mut bpid).is_ok() && bpid != 0 {
            crate::share_host::WEBVIEW_BROWSER_PID.store(bpid, std::sync::atomic::Ordering::SeqCst);
            cl_host::hlog!("webview browser process {bpid}");
        }
        // Electron's right-click menu (cl_host::context_menu): spelling + Cut/Copy/Paste/Select all only.
        if let Ok(c11) = windows::core::Interface::cast::<ICoreWebView2_11>(&core) {
            let mut cm_token = Default::default();
            let _ = c11.add_ContextMenuRequested(
                &webview2_com::ContextMenuRequestedEventHandler::create(Box::new(move |_sender, args| {
                    let Some(args) = args else { return Ok(()) };
                    let items = args.MenuItems()?;
                    let mut n = 0u32;
                    items.Count(&mut n)?;
                    let mut list = Vec::with_capacity(n as usize);
                    for i in 0..n {
                        let it = items.GetValueAtIndex(i)?;
                        let mut kind = COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND::default();
                        let _ = it.Kind(&mut kind);
                        let mut name = windows::core::PWSTR::null();
                        let _ = it.Name(&mut name);
                        list.push((webview2_com::take_pwstr(name), kind == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR));
                    }
                    let remove = cl_host::context_menu::plan(&list);
                    if remove.len() == list.len() {
                        args.SetHandled(true)?; // nothing Electron would show: no menu at all
                        return Ok(());
                    }
                    for i in remove.into_iter().rev() {
                        let _ = items.RemoveValueAtIndex(i as u32);
                    }
                    Ok(())
                })),
                &mut cm_token,
            );
        }
        let mut token = Default::default();
        let _ = core.add_ProcessFailed(
            &webview2_com::ProcessFailedEventHandler::create(Box::new(move |_sender, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                args.ProcessFailedKind(&mut kind)?;
                let (mut reason, mut exit) = (COREWEBVIEW2_PROCESS_FAILED_REASON::default(), 0i32);
                if let Ok(a2) = windows::core::Interface::cast::<ICoreWebView2ProcessFailedEventArgs2>(&args) {
                    let _ = a2.Reason(&mut reason);
                    let _ = a2.ExitCode(&mut exit);
                }
                // WebView2's reason, in Electron's child-process-gone words.
                let why = match reason {
                    COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED => "crashed",
                    COREWEBVIEW2_PROCESS_FAILED_REASON_TERMINATED => "killed",
                    COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY => "oom",
                    COREWEBVIEW2_PROCESS_FAILED_REASON_LAUNCH_FAILED => "launch-failed",
                    COREWEBVIEW2_PROCESS_FAILED_REASON_UNRESPONSIVE => "unresponsive",
                    _ => "abnormal-exit",
                };
                let quitting = crate::QUITTING.load(Ordering::SeqCst);
                match kind {
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => unresponsive(&app),
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => renderer_gone(&app, why, exit, reason.0, quitting),
                    COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED => {
                        crate::perf_host::event("process:gone", 0.0, Some(&format!("type=GPU reason={why} code={exit}")));
                        let details = json!({ "type": "GPU", "reason": why, "exitCode": exit });
                        let seq = GPU.lock().unwrap().next();
                        if let Some(payload) = proc_events::gpu_restart_payload(&details, &json!(seq), quitting) {
                            let sig = crate::crash_host::record_child_gone("GPU", why, exit, reason.0);
                            GPU.lock().unwrap().issued(seq, sig);
                            cl_host::hlog!("GPU process gone ({why}, code {exit}): restart #{seq}");
                            let _ = app.emit("cl:gpu-restarted", payload);
                            crate::repaint_host::woke(&app);
                        }
                    }
                    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => {
                        cl_host::hlog!("WebView2 browser process gone ({why}, code {exit}, {})", cl_host::crash::failure_note(reason.0, exit as i64));
                        crate::crash_host::record_child_gone("Browser", why, exit, reason.0);
                        if !quitting {
                            // Nothing hosted in this window can come back: start the app again.
                            crate::begin_quit();
                            app.restart();
                        }
                    }
                    _ => {
                        crate::perf_host::event("process:gone", 0.0, Some(&format!("type=Utility reason={why} code={exit}")));
                        cl_host::hlog!("WebView2 helper process gone ({why}, code {exit})");
                    }
                }
                Ok(())
            })),
            &mut token,
        );
    });
}
#[cfg(not(windows))]
pub fn watch(_w: &tauri::WebviewWindow) {}

#[cfg(windows)]
fn renderer_gone(app: &AppHandle, why: &str, exit: i32, reason_code: i32, quitting: bool) {
    cl_host::hlog!("page process gone: {why} ({exit})");
    crate::perf_host::event("process:gone", 0.0, Some(&format!("type=Tab reason={why} code={exit}")));
    // Its share had nowhere to go; nothing may keep capturing for it.
    crate::share_host::forget_page();
    crate::boost_host::set_in_call(false);
    crate::boost_host::set_sharing(false);
    crate::boost_host::set_camera_live(false);
    crate::crash_host::record_renderer_gone(why, exit, reason_code);
    // 0xC000001D: stop the camera from picking a hardware codec again (the page asks via cameraHwCrashStrike).
    crate::crash_host::STRIKE.note(exit as i64, crate::crash_host::now_ms());
    if quitting {
        cl_host::hlog!("page gone during a quit: not a crash, not recovered");
        return;
    }
    let give_up = proc_events::should_give_up_on_crash_loop(&mut CRASHES.lock().unwrap(), now(), 60_000.0, 3);
    if give_up {
        cl_host::hlog!("page crashed repeatedly within 60 s: giving up on auto-recovery");
        let _ = rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Error)
            .set_title(cl_host::host_i18n::tr("Renderer Process Gone"))
            .set_description(cl_host::host_i18n::trf("Renderer process crashed or was killed.\nReason: {why}\nExit Code: {exit}\n\nCipherline tried to recover automatically but the renderer kept crashing. Please restart the app.",
                &[("why", &why.to_string()), ("exit", &exit.to_string())],
            ))
            .show();
        return;
    }
    let app = app.clone();
    let _ = std::thread::spawn(move || {
        // Deferred, as Electron does: never reload from inside the failure callback.
        std::thread::sleep(std::time::Duration::from_millis(50));
        if let Some(w) = crate::main_window(&app) {
            cl_host::hlog!("reloading the page after its process was gone; a call in progress must be rejoined");
            let _ = w.reload();
        }
    });
}

#[cfg(windows)]
fn unresponsive(app: &AppHandle) {
    cl_host::hlog!("page unresponsive");
    crate::perf_host::event("renderer:unresponsive", 0.0, None);
    let _ = app.emit("cl:renderer-unresponsive", ());
    if PROBING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    let _ = std::thread::spawn(move || {
        let answered = std::sync::Arc::new(AtomicBool::new(false));
        for _ in 0..3600 {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if answered.load(Ordering::SeqCst) {
                break;
            }
            let Some(w) = crate::main_window(&app) else { break };
            let a = answered.clone();
            // The callback runs only once the page's script runs again.
            let _ = w.with_webview(move |wv| unsafe {
                if let Ok(core) = wv.controller().CoreWebView2() {
                    let _ = core.ExecuteScript(
                        windows::core::w!("0"),
                        &webview2_com::ExecuteScriptCompletedHandler::create(Box::new(move |_r, _v| {
                            a.store(true, Ordering::SeqCst);
                            Ok(())
                        })),
                    );
                }
            });
        }
        PROBING.store(false, Ordering::SeqCst);
        if answered.load(Ordering::SeqCst) {
            cl_host::hlog!("page responsive again");
            let _ = app.emit("cl:renderer-responsive", ());
        }
    });
}
