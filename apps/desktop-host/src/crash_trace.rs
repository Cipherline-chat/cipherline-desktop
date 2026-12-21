//! Records WHERE a native access violation happens (Windows). A vectored exception handler sees every first-chance
//! 0xc0000005 in this process: it writes the faulting module + offset and a short call trace (module+offset per frame,
//! no memory contents) to host.log, and, for a fault inside WebView2's own client DLL, a small minidump to
//! `<profile>/crash-dumps/` (first one per run only). It never handles the exception: the process dies exactly as it
//! would have. Local files only, nothing is sent anywhere.
#![cfg(windows)]

use std::os::windows::io::AsRawHandle;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use windows::Win32::Foundation::{HANDLE, HMODULE};
use windows::Win32::System::Diagnostics::Debug::{
    AddVectoredExceptionHandler, MiniDumpWithIndirectlyReferencedMemory, MiniDumpWriteDump, RtlCaptureStackBackTrace, EXCEPTION_POINTERS,
    MINIDUMP_EXCEPTION_INFORMATION,
};
use windows::Win32::System::LibraryLoader::{GetModuleFileNameW, GetModuleHandleExW, GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT};
use windows::Win32::System::Threading::{GetCurrentProcess, GetCurrentProcessId, GetCurrentThreadId};

static DUMP_DIR: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();
static LOGGED: AtomicU32 = AtomicU32::new(0);
static DUMPED: AtomicBool = AtomicBool::new(false);

pub fn init(profile: std::path::PathBuf) {
    let _ = DUMP_DIR.set(profile.join("crash-dumps"));
    unsafe {
        AddVectoredExceptionHandler(0, Some(handler));
    }
}

fn module_of(addr: usize) -> (String, usize) {
    let mut h = HMODULE::default();
    unsafe {
        if GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, windows::core::PCWSTR(addr as *const u16), &mut h).is_err() {
            return ("?".into(), addr);
        }
        let mut buf = [0u16; 260];
        let n = GetModuleFileNameW(Some(h), &mut buf) as usize;
        let name = String::from_utf16_lossy(&buf[..n.min(260)]);
        let short = name.rsplit('\\').next().unwrap_or("?").to_string();
        (short, addr.wrapping_sub(h.0 as usize))
    }
}

unsafe extern "system" fn handler(info: *mut EXCEPTION_POINTERS) -> i32 {
    const CONTINUE_SEARCH: i32 = 0;
    let Some(info) = info.as_ref() else { return CONTINUE_SEARCH };
    let Some(rec) = info.ExceptionRecord.as_ref() else { return CONTINUE_SEARCH };
    if rec.ExceptionCode.0 as u32 != 0xc000_0005 || LOGGED.fetch_add(1, Ordering::Relaxed) >= 5 {
        return CONTINUE_SEARCH;
    }
    let (m, off) = module_of(rec.ExceptionAddress as usize);
    // [0] = 0 read / 1 write / 8 execute, [1] = the address touched.
    let (kind, target) = (rec.ExceptionInformation[0], rec.ExceptionInformation[1]);
    let mut frames = [std::ptr::null_mut::<core::ffi::c_void>(); 24];
    let n = RtlCaptureStackBackTrace(0, &mut frames, None) as usize;
    let trace: Vec<String> = frames[..n].iter().map(|f| { let (m, o) = module_of(*f as usize); format!("{m}+{o:#x}") }).collect();
    let line = format!("native access violation: {m}+{off:#x} (kind {kind}, address {target:#x}) trace: {}", trace.join(" < "));
    cl_host::hlog!("{line}");
    if let Some(dir) = DUMP_DIR.get() {
        let _ = std::fs::create_dir_all(dir);
        let _ = std::fs::write(dir.join("last-native-crash.txt"), format!("{} {line}\n", cl_host::bridge::now_ms()));
    }
    if m.eq_ignore_ascii_case("EmbeddedBrowserWebView.dll") && !DUMPED.swap(true, Ordering::Relaxed) {
        if let Some(dir) = DUMP_DIR.get() {
            let _ = std::fs::create_dir_all(dir);
            let ts = cl_host::bridge::now_ms();
            if let Ok(f) = std::fs::File::create(dir.join(format!("webview-av-{ts}.dmp"))) {
                let ex = MINIDUMP_EXCEPTION_INFORMATION { ThreadId: GetCurrentThreadId(), ExceptionPointers: info as *const _ as *mut _, ClientPointers: false.into() };
                let ok = MiniDumpWriteDump(GetCurrentProcess(), GetCurrentProcessId(), HANDLE(f.as_raw_handle()), MiniDumpWithIndirectlyReferencedMemory, Some(&ex as *const _), None, None);
                cl_host::hlog!("crash dump written to crash-dumps (ok={})", ok.is_ok());
            }
        }
    }
    CONTINUE_SEARCH
}
