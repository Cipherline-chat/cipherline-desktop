//! OS power + session signals — Electron's `powerMonitor` wiring in main.ts.
//!
//! A hidden top-level window on its own thread (message-only windows do not
//! get WM_POWERBROADCAST) registered for session notifications and the AC/DC
//! power-source setting. Each OS signal becomes, exactly as on Electron:
//! - `cl:power-signal` "lock-screen" | "unlock-screen" | "suspend" | "resume" |
//!   "on-ac" | "on-battery" (onOsPowerSignal: attention routing to the phone);
//! - `cl:os-lock` on lock or suspend (onOsLockScreen: the app's own screen lock);
//! - `cl:resumed` on resume or unlock (onOsResume / onAppResumed: reconnect the
//!   WebSocket at once and re-hydrate — a socket left open across a sleep is a
//!   zombie the heartbeat would only catch later), with Electron's
//!   power:resumed payload: one event per wake episode, `resume` then
//!   `unlock-screen` within WAKE_EPISODE_MS merged as "resume+unlock".

use tauri::AppHandle;

#[cfg(windows)]
pub use imp::spawn;

#[cfg(not(windows))]
pub fn spawn(_app: AppHandle) {}

#[cfg(windows)]
mod imp {
    use super::*;
    use serde_json::json;
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
    use tauri::Emitter;
    use windows::core::w;
    use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Power::{RegisterPowerSettingNotification, POWERBROADCAST_SETTING};
    use windows::Win32::System::RemoteDesktop::{WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION};
    use windows::Win32::System::SystemServices::GUID_ACDC_POWER_SOURCE;
    use windows::Win32::UI::WindowsAndMessaging::*;

    /// An unlock this soon after a resume is the same wake (power-events.ts).
    const WAKE_EPISODE_MS: u64 = 60_000;

    static APP: OnceLock<AppHandle> = OnceLock::new();

    #[derive(Default)]
    struct St {
        suspended_at: Option<Instant>,
        locked_at: Option<Instant>,
        /// The last resume, for merging an unlock that follows it.
        resumed_at: Option<Instant>,
        on_battery: Option<bool>,
    }
    static ST: Mutex<Option<St>> = Mutex::new(None);

    fn emit_signal(app: &AppHandle, s: &str) {
        cl_host::hlog!("power: {s}");
        crate::perf_host::event(&format!("power:{s}"), 0.0, None);
        let _ = app.emit("cl:power-signal", s);
    }

    fn emit_resumed(app: &AppHandle, reason: &str, asleep: Option<Duration>, locked: Option<Duration>) {
        let at = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        crate::repaint_host::woke(app);
        let _ = app.emit(
            "cl:resumed",
            json!({ "reason": reason, "asleepMs": asleep.map(|d| d.as_millis() as u64), "lockedMs": locked.map(|d| d.as_millis() as u64), "at": at }),
        );
    }

    fn handle(sig: &str) {
        let Some(app) = APP.get() else { return };
        let mut g = ST.lock().unwrap();
        let st = g.get_or_insert_with(St::default);
        match sig {
            "suspend" => {
                st.suspended_at = Some(Instant::now());
                emit_signal(app, sig);
                let _ = app.emit("cl:os-lock", ());
            }
            "lock-screen" => {
                st.locked_at = Some(Instant::now());
                emit_signal(app, sig);
                let _ = app.emit("cl:os-lock", ());
            }
            "resume" => {
                // Windows sends both RESUMEAUTOMATIC and RESUMESUSPEND for one wake.
                if st.resumed_at.is_some_and(|t| t.elapsed() < Duration::from_secs(5)) {
                    return;
                }
                let asleep = st.suspended_at.take().map(|t| t.elapsed());
                st.resumed_at = Some(Instant::now());
                emit_signal(app, sig);
                emit_resumed(app, "resume", asleep, None);
                // Updates: check once the network has settled (update-check-scheduler.ts 'resume').
                crate::update_host::note_resume();
            }
            "unlock-screen" => {
                let locked = st.locked_at.take().map(|t| t.elapsed());
                emit_signal(app, sig);
                let same_wake = st.resumed_at.is_some_and(|t| t.elapsed() < Duration::from_millis(WAKE_EPISODE_MS));
                emit_resumed(app, if same_wake { "resume+unlock" } else { "unlock" }, None, locked);
            }
            "on-ac" | "on-battery" => {
                let batt = sig == "on-battery";
                if st.on_battery != Some(batt) {
                    let first = st.on_battery.is_none();
                    st.on_battery = Some(batt);
                    // The registration reports the current source at once: that is a state, not a change.
                    if !first {
                        emit_signal(app, sig);
                    }
                }
            }
            _ => {}
        }
    }

    extern "system" fn wndproc(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        match msg {
            WM_WTSSESSION_CHANGE => match wp.0 as u32 {
                0x7 /* WTS_SESSION_LOCK */ => handle("lock-screen"),
                0x8 /* WTS_SESSION_UNLOCK */ => handle("unlock-screen"),
                _ => {}
            },
            // Windows is logging off / shutting down: a quit, not a crash (Electron's
            // 'session-end'). WM_ENDSESSION with wParam != 0 means it is really ending.
            0x0016 /* WM_ENDSESSION */ if wp.0 != 0 => crate::crash_host::clear_marker(),
            WM_POWERBROADCAST => match wp.0 as u32 {
                PBT_APMSUSPEND => handle("suspend"),
                PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND => handle("resume"),
                PBT_POWERSETTINGCHANGE => unsafe {
                    let s = &*(lp.0 as *const POWERBROADCAST_SETTING);
                    if s.PowerSetting == GUID_ACDC_POWER_SOURCE && s.DataLength >= 4 {
                        // 0 = AC, 1 = DC (battery), 2 = short-term (UPS)
                        let v = u32::from_le_bytes(std::ptr::read_unaligned(s.Data.as_ptr() as *const [u8; 4]));
                        handle(if v == 0 { "on-ac" } else { "on-battery" });
                    }
                },
                _ => {}
            },
            _ => {}
        }
        unsafe { DefWindowProcW(h, msg, wp, lp) }
    }

    pub fn spawn(app: AppHandle) {
        if APP.set(app).is_err() {
            return;
        }
        std::thread::Builder::new()
            .name("cl-power".into())
            .spawn(|| unsafe {
                let Ok(hinst) = GetModuleHandleW(None) else { return };
                let class = w!("CipherlineNextPower");
                let wc = WNDCLASSW { lpfnWndProc: Some(wndproc), hInstance: hinst.into(), lpszClassName: class, ..Default::default() };
                RegisterClassW(&wc);
                // Top-level (never shown): broadcasts like WM_POWERBROADCAST skip message-only windows.
                let Ok(hwnd) = CreateWindowExW(WINDOW_EX_STYLE::default(), class, w!(""), WS_OVERLAPPED, 0, 0, 0, 0, None, None, Some(hinst.into()), None) else {
                    cl_host::hlog!("power: watcher window failed");
                    return;
                };
                if WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION).is_err() {
                    cl_host::hlog!("power: session notifications unavailable");
                }
                let _ = RegisterPowerSettingNotification(HANDLE(hwnd.0), &GUID_ACDC_POWER_SOURCE, REGISTER_NOTIFICATION_FLAGS(0) /* DEVICE_NOTIFY_WINDOW_HANDLE */);
                cl_host::hlog!("power: watching lock/unlock/suspend/resume/AC");
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    DispatchMessageW(&msg);
                }
            })
            .ok();
    }
}
