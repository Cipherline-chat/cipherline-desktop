//! "Prioritize calls and screen share while gaming", host side: Electron's
//! `syncCallPriority` wiring (`electron/main.ts`). Rules are `cl_host::boost`.
//!
//! Inputs: the setting (startup flag `gamingVideo`, applied at launch and whenever
//! it changes), a call live (`setCallMediaActive`), a share live (`setShareActive`),
//! our camera live (`setCameraActive`). Priorities are re-applied every 15 s while a
//! boost is on; the throttling opt-out and GPU class follow new processes every 4 s.
//!
//! The processes: this one (it captures the screen, so it is "Browser", the main
//! process) plus WebView2's from GetProcessInfos; a utility's role comes from its
//! command line (`--utility-sub-type=video_capture.mojom.VideoCaptureService`).

use cl_host::boost::{BoostOs, Boosts, GpuResult, PowerResult, Proc};
use serde_json::Value;
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Emitter};

static BOOSTS: LazyLock<Mutex<Boosts>> = LazyLock::new(|| Mutex::new(Boosts::new(std::process::id() as i64)));
static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

pub fn set_enabled(on: bool) {
    with(|b, os| b.set_enabled(os, on));
}
pub fn set_in_call(on: bool) {
    // a call alone does not need WebView2 at NORMAL while the window is hidden (src/memory_host.rs)
    crate::memory_host::note_call(on);
    with(|b, os| b.set_in_call(os, on));
}
pub fn set_sharing(on: bool) {
    crate::memory_host::note_share(on);
    wake_if(on);
    with(|b, os| b.set_sharing(os, on));
}
pub fn set_camera_live(on: bool) {
    crate::memory_host::note_camera(on);
    wake_if(on);
    with(|b, os| b.set_camera_live(os, on));
}

/// Our own share or camera brings WebView2's memory target back to normal at once (src/memory_host.rs).
fn wake_if(on: bool) {
    if let (true, Some(app)) = (on, APP.get()) {
        crate::memory_host::wake(app);
    }
}

fn with(f: impl FnOnce(&mut Boosts, &mut dyn BoostOs)) {
    let Some(app) = APP.get() else { return };
    let mut os = WinOs { app: app.clone() };
    f(&mut BOOSTS.lock().unwrap(), &mut os);
}

/// Read the setting and start the re-apply timers. Once, at startup.
pub fn spawn(app: AppHandle, gaming_video: bool) {
    if APP.set(app).is_err() {
        return;
    }
    set_enabled(gaming_video);
    let _ = std::thread::Builder::new().name("cl-boost".into()).spawn(|| {
        let mut n = 0u64;
        loop {
            std::thread::sleep(std::time::Duration::from_secs(1));
            n += 1;
            if n.is_multiple_of(cl_host::boost::PRIORITY_REAPPLY_MS / 1000) {
                with(|b, os| b.call.tick(os));
            }
            if n.is_multiple_of(cl_host::boost::SHARE_THROTTLE_REAPPLY_MS / 1000) {
                with(|b, os| {
                    if b.throttle_active() {
                        b.tick_throttle(os);
                    }
                });
            }
        }
    });
}

struct WinOs {
    app: AppHandle,
}

impl BoostOs for WinOs {
    fn list(&mut self) -> Vec<Proc> {
        let mut out = vec![Proc { pid: std::process::id() as i64, kind: "Browser".into(), ..Default::default() }];
        out.extend(webview_processes(&self.app));
        out
    }
    fn get_priority(&mut self, pid: i64) -> Option<i32> {
        imp::get_priority(pid)
    }
    fn set_priority(&mut self, pid: i64, v: i32) -> bool {
        imp::set_priority(pid, v)
    }
    fn power(&mut self, pid: i64, enabled: bool) -> PowerResult {
        imp::power(pid, enabled)
    }
    fn timer(&mut self, ms: u32, on: bool) -> bool {
        imp::timer(ms, on)
    }
    fn gpu_set(&mut self, pid: i64, level: i32) -> GpuResult {
        imp::gpu_set(pid, level)
    }
    fn gpu_get(&mut self, pid: i64) -> GpuResult {
        imp::gpu_get(pid)
    }
    fn report(&mut self, kind: &str, r: Value) {
        // share:power / share:gpu-sched go to the page (its call event log);
        // priority lines go to the Performance log, as in Electron.
        match kind {
            "power" => {
                let _ = self.app.emit("cl:share-power", r);
            }
            "gpu" => {
                let _ = self.app.emit("cl:share-gpu-sched", r);
            }
            _ => crate::perf_host::event("share:priority", 0.0, r.as_str()),
        }
    }
}

/// WebView2's processes, in Electron's process types.
#[cfg(windows)]
fn webview_processes(app: &AppHandle) -> Vec<Proc> {
    let Some(w) = crate::main_window(app) else { return Vec::new() };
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
                    out.push((pid as i64, k));
                }
            }
        }
        let _ = tx.send(out);
    });
    let Ok(list) = rx.recv_timeout(std::time::Duration::from_secs(2)) else { return Vec::new() };
    list.into_iter()
        .map(|(pid, k)| {
            let service = if k == "Utility" { imp::utility_sub_type(pid).unwrap_or_default() } else { String::new() };
            Proc { pid, kind: k.into(), name: String::new(), service }
        })
        .collect()
}
#[cfg(not(windows))]
fn webview_processes(_app: &AppHandle) -> Vec<Proc> {
    Vec::new()
}

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::Win32::Foundation::{CloseHandle, GetLastError, HANDLE};
    use windows::Win32::System::Threading::*;

    struct H(HANDLE);
    impl Drop for H {
        fn drop(&mut self) {
            let _ = unsafe { CloseHandle(self.0) };
        }
    }
    fn open(pid: i64, access: PROCESS_ACCESS_RIGHTS) -> Result<H, i64> {
        unsafe { OpenProcess(access, false, pid as u32) }.map(H).map_err(|_| unsafe { GetLastError() }.0 as i64)
    }

    /// Node's os.getPriority / setPriority values <-> Windows priority classes.
    fn to_node(c: PROCESS_CREATION_FLAGS) -> i32 {
        match c {
            IDLE_PRIORITY_CLASS => 19,
            BELOW_NORMAL_PRIORITY_CLASS => 10,
            ABOVE_NORMAL_PRIORITY_CLASS => -7,
            HIGH_PRIORITY_CLASS => -14,
            REALTIME_PRIORITY_CLASS => -20,
            _ => 0,
        }
    }
    fn from_node(v: i32) -> PROCESS_CREATION_FLAGS {
        match v {
            v if v < -14 => REALTIME_PRIORITY_CLASS,
            v if v < -7 => HIGH_PRIORITY_CLASS,
            v if v < 0 => ABOVE_NORMAL_PRIORITY_CLASS,
            v if v < 10 => NORMAL_PRIORITY_CLASS,
            v if v < 19 => BELOW_NORMAL_PRIORITY_CLASS,
            _ => IDLE_PRIORITY_CLASS,
        }
    }
    pub fn get_priority(pid: i64) -> Option<i32> {
        let h = open(pid, PROCESS_QUERY_LIMITED_INFORMATION).ok()?;
        let c = unsafe { GetPriorityClass(h.0) };
        (c != 0).then(|| to_node(PROCESS_CREATION_FLAGS(c)))
    }
    pub fn set_priority(pid: i64, v: i32) -> bool {
        open(pid, PROCESS_SET_INFORMATION).is_ok_and(|h| unsafe { SetPriorityClass(h.0, from_node(v)) }.is_ok())
    }
    /// Opt out of power throttling (execution speed + timer resolution; the older
    /// Windows subset if that is refused), or hand the process back (mask 0).
    pub fn power(pid: i64, enabled: bool) -> PowerResult {
        let h = match open(pid, PROCESS_SET_INFORMATION) {
            Ok(h) => h,
            Err(e) => return PowerResult { ok: false, error: e, mask: 0 },
        };
        let set = |mask: u32| {
            let st = PROCESS_POWER_THROTTLING_STATE { Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION, ControlMask: mask, StateMask: 0 };
            unsafe { SetProcessInformation(h.0, ProcessPowerThrottling, &st as *const _ as *const core::ffi::c_void, std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32) }
        };
        if enabled {
            return match set(0) {
                Ok(()) => PowerResult { ok: true, error: 0, mask: 0 },
                Err(_) => PowerResult { ok: false, error: unsafe { GetLastError() }.0 as i64, mask: 0 },
            };
        }
        for mask in [PROCESS_POWER_THROTTLING_EXECUTION_SPEED | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED] {
            if set(mask).is_ok() {
                return PowerResult { ok: true, error: 0, mask: mask as i64 };
            }
        }
        PowerResult { ok: false, error: unsafe { GetLastError() }.0 as i64, mask: 0 }
    }
    pub fn timer(ms: u32, on: bool) -> bool {
        use windows::Win32::Media::{timeBeginPeriod, timeEndPeriod};
        (unsafe { if on { timeBeginPeriod(ms) } else { timeEndPeriod(ms) } }) == 0
    }
    pub fn gpu_set(pid: i64, level: i32) -> GpuResult {
        use windows::Wdk::Graphics::Direct3D::{D3DKMTSetProcessSchedulingPriorityClass, D3DKMT_SCHEDULINGPRIORITYCLASS};
        let h = match open(pid, PROCESS_SET_INFORMATION) {
            Ok(h) => h,
            Err(e) => return GpuResult { ok: false, status: 0, error: e, level: -1 },
        };
        let st = unsafe { D3DKMTSetProcessSchedulingPriorityClass(h.0, D3DKMT_SCHEDULINGPRIORITYCLASS(level)) };
        GpuResult { ok: st.0 == 0, status: st.0 as i64, error: 0, level: -1 }
    }
    pub fn gpu_get(pid: i64) -> GpuResult {
        use windows::Wdk::Graphics::Direct3D::{D3DKMTGetProcessSchedulingPriorityClass, D3DKMT_SCHEDULINGPRIORITYCLASS};
        let h = match open(pid, PROCESS_QUERY_LIMITED_INFORMATION) {
            Ok(h) => h,
            Err(e) => return GpuResult { ok: false, status: 0, error: e, level: -1 },
        };
        let mut c = D3DKMT_SCHEDULINGPRIORITYCLASS(-1);
        let st = unsafe { D3DKMTGetProcessSchedulingPriorityClass(h.0, &mut c) };
        let ok = st.0 == 0 && (0..=5).contains(&c.0);
        GpuResult { ok, status: st.0 as i64, error: 0, level: if ok { c.0 as i64 } else { -1 } }
    }
    /// A Chromium utility's `--utility-sub-type=...` from its command line.
    pub fn utility_sub_type(pid: i64) -> Option<String> {
        use windows::Wdk::System::Threading::{NtQueryInformationProcess, PROCESSINFOCLASS};
        let h = open(pid, PROCESS_QUERY_LIMITED_INFORMATION).ok()?;
        let mut buf = vec![0u8; 8192];
        let mut len = 0u32;
        // ProcessCommandLineInformation (60): a UNICODE_STRING followed by its text.
        let st = unsafe { NtQueryInformationProcess(h.0, PROCESSINFOCLASS(60), buf.as_mut_ptr().cast(), buf.len() as u32, &mut len) };
        if st.0 != 0 {
            return None;
        }
        let us = unsafe { &*(buf.as_ptr() as *const windows::Win32::Foundation::UNICODE_STRING) };
        let s = unsafe { String::from_utf16_lossy(std::slice::from_raw_parts(us.Buffer.0, (us.Length / 2) as usize)) };
        let tag = "--utility-sub-type=";
        let i = s.find(tag)? + tag.len();
        Some(s[i..].split(|c: char| c.is_whitespace() || c == '"').next().unwrap_or("").chars().take(120).collect())
    }
}
#[cfg(not(windows))]
mod imp {
    use super::*;
    pub fn get_priority(_pid: i64) -> Option<i32> {
        None
    }
    pub fn set_priority(_pid: i64, _v: i32) -> bool {
        false
    }
    pub fn power(_pid: i64, _e: bool) -> PowerResult {
        PowerResult { ok: false, error: cl_host::boost::POWER_ERR_UNAVAILABLE, mask: 0 }
    }
    pub fn timer(_ms: u32, _on: bool) -> bool {
        false
    }
    pub fn gpu_set(_pid: i64, _l: i32) -> GpuResult {
        GpuResult { ok: false, status: 0, error: cl_host::boost::GPU_SCHED_ERR_UNAVAILABLE, level: -1 }
    }
    pub fn gpu_get(_pid: i64) -> GpuResult {
        GpuResult { ok: false, status: 0, error: cl_host::boost::GPU_SCHED_ERR_UNAVAILABLE, level: -1 }
    }
}
