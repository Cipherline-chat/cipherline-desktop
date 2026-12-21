//! Name the code that blocked the UI thread (2026-12-19). Port of `electron/stall-stack.ts`.
//!
//! The Performance log says "the UI thread was blocked for 28 s" and lists the host work that overlapped it, which is
//! not what blocked it. When the watchdog (`perf_host`) has waited `STALL_STACK_AFTER_MS` for its probe, it calls
//! `capture_ui_thread`, which on Windows x64 briefly suspends the UI thread, walks its stack with the OS unwinder
//! (`RtlLookupFunctionEntry` / `RtlVirtualUnwind`: table lookups, no allocation, no locks) and resumes it. Only raw
//! return addresses are taken while the thread is suspended; they become `module.dll+0xRVA` afterwards.
//!
//! Privacy: a module BASENAME and a hex offset, nothing else. No path, no argument, no memory contents are read.
//! Cost: nothing unless the UI thread has been blocked for 3 s; at most one capture group per 30 s.
//!
//! The formatting is pure and tested on every host; the capture is Windows x64 only (elsewhere: no frames).

pub const STALL_STACK_AFTER_MS: u64 = 3000;
pub const STALL_STACK_MIN_GAP_MS: u64 = 30_000;
pub const MAX_FRAMES: usize = 12;

/// `name.dll+0x1a2b` from a module path (any separators) and an offset; characters outside the log's detail set become `_`.
pub fn frame_label(module_path: &str, rva: u64) -> String {
    let base = module_path.rsplit(['\\', '/']).next().unwrap_or("");
    let clean: String = base
        .chars()
        .take(32)
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-') { c } else { '_' })
        .collect();
    let clean = if clean.is_empty() { "unknown".to_owned() } else { clean };
    format!("{clean}+0x{rva:x}")
}

/// Frames joined with `|`, marker first, capped to the log's 240-character detail limit. Always passes `freeze::is_detail`.
pub fn format_stack(labels: &[String]) -> String {
    let mut s = String::from("ui");
    for l in labels.iter().take(MAX_FRAMES) {
        if s.len() + 1 + l.len() > 240 {
            break;
        }
        s.push('|');
        s.push_str(l);
    }
    s
}

/// Raw return addresses of `thread_id` (innermost first), empty when unsupported or refused. Never panics.
#[cfg(all(windows, target_arch = "x86_64"))]
pub fn capture_raw(thread_id: u32) -> Vec<u64> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::Debug::{
        GetThreadContext, RtlLookupFunctionEntry, RtlVirtualUnwind, CONTEXT, CONTEXT_FULL_AMD64, UNW_FLAG_NHANDLER,
    };
    use windows::Win32::System::Threading::{OpenThread, ResumeThread, SuspendThread, THREAD_GET_CONTEXT, THREAD_QUERY_INFORMATION, THREAD_SUSPEND_RESUME};
    if thread_id == 0 {
        return Vec::new();
    }
    let mut ips = [0u64; MAX_FRAMES];
    let mut n = 0usize;
    unsafe {
        let Ok(h) = OpenThread(THREAD_SUSPEND_RESUME | THREAD_GET_CONTEXT | THREAD_QUERY_INFORMATION, false, thread_id) else {
            return Vec::new();
        };
        // Nothing between Suspend and Resume may allocate or take a lock: the suspended thread could hold the heap lock.
        if SuspendThread(h) != u32::MAX {
            let mut ctx: CONTEXT = std::mem::zeroed();
            ctx.ContextFlags = CONTEXT_FULL_AMD64;
            if GetThreadContext(h, &mut ctx).is_ok() {
                while n < MAX_FRAMES {
                    let rip = ctx.Rip;
                    if rip == 0 {
                        break;
                    }
                    ips[n] = rip;
                    n += 1;
                    let mut base = 0u64;
                    let fe = RtlLookupFunctionEntry(rip, &mut base, None);
                    if fe.is_null() {
                        break; // a leaf without unwind data: stop rather than guess
                    }
                    let mut handler_data = std::ptr::null_mut();
                    let mut frame = 0u64;
                    RtlVirtualUnwind(UNW_FLAG_NHANDLER, base, rip, fe, &mut ctx, &mut handler_data, &mut frame, None);
                }
            }
            ResumeThread(h);
        }
        let _ = CloseHandle(h);
    }
    ips[..n].to_vec()
}

#[cfg(not(all(windows, target_arch = "x86_64")))]
pub fn capture_raw(_thread_id: u32) -> Vec<u64> {
    Vec::new()
}

/// `module.dll+0xRVA` for an address inside a loaded module.
#[cfg(windows)]
pub fn resolve(ip: u64) -> String {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HMODULE;
    use windows::Win32::System::LibraryLoader::{GetModuleFileNameW, GetModuleHandleExW, GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT};
    unsafe {
        let mut hm = HMODULE::default();
        if GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, PCWSTR(ip as usize as *const u16), &mut hm).is_err() {
            return frame_label("unknown", ip);
        }
        let mut buf = [0u16; 260];
        let n = GetModuleFileNameW(Some(hm), &mut buf) as usize;
        let path = String::from_utf16_lossy(&buf[..n.min(buf.len())]);
        frame_label(&path, ip.wrapping_sub(hm.0 as usize as u64))
    }
}

#[cfg(not(windows))]
pub fn resolve(ip: u64) -> String {
    frame_label("unknown", ip)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::freeze::is_detail;

    #[test]
    fn label_is_basename_and_offset_only() {
        assert_eq!(frame_label(r"C:\Users\Jane Doe\AppData\Local\Cipherline\cipherline-next.exe", 0x1a2b), "cipherline-next.exe+0x1a2b");
        assert_eq!(frame_label("/usr/lib/x.so", 16), "x.so+0x10");
        assert_eq!(frame_label("", 1), "unknown+0x1");
        assert_eq!(frame_label("we ird<>.dll", 0), "we_ird__.dll+0x0");
    }

    #[test]
    fn stack_is_capped_and_valid() {
        let labels: Vec<String> = (0..40).map(|i| frame_label(&format!("module_number_{i}_{}.dll", "x".repeat(40)), 0xdead_beef)).collect();
        let s = format_stack(&labels);
        assert!(s.len() <= 240 && is_detail(&s), "{s}");
        assert!(s.starts_with("ui|"));
        assert_eq!(format_stack(&[]), "ui");
    }

    #[test]
    fn capture_of_a_missing_thread_is_empty() {
        assert!(capture_raw(0).is_empty());
    }
}
