//! What the Next (Rust) host can say about the machine, for the issue reporter: the static facts Electron fills from Node and Chromium
//! (CPU model, RAM, GPU adapters, OS build, uptime; before this the Next reports said `cpu_model: unknown`, `ram_gb: 0`, no GPU) and a
//! live load line while a share or call is up (`host:load` perf rows every 5 s, carried in the report's perf log with no schema change).
//!
//! Numbers only: no names, paths or identities. CPU is read from the kernel's own counters (GetSystemTimes / GetProcessTimes); GPU
//! load comes from NVML when the NVIDIA driver ships it (utilisation, encoder and decoder engines, video memory); other vendors
//! report no GPU load (the line simply leaves the fields out) rather than a guess.
use serde_json::{json, Value};

/// `system` fields to merge into the `diagGetSystemInfo` reply (empty off Windows).
pub fn static_info() -> Value {
    imp::static_info()
}

/// A sampler that logs one `host:load` row every 5 s while something is live. Safe to call repeatedly.
pub fn set_live(on: bool, emit: fn(&str)) {
    imp::set_live(on, emit)
}

/// `host:load` detail text from two readings; pure, so it is unit-tested.
pub fn load_line(sys_pct: f64, proc_core_pct: f64, cores: usize, gpu: Option<&GpuLoad>) -> String {
    let mut s = format!("sys={:.0} proc_core={:.0} cores={cores}", sys_pct.clamp(0.0, 100.0), proc_core_pct.max(0.0));
    if let Some(g) = gpu {
        s.push_str(&format!(" gpu={} enc={} dec={} vram_mb={}", g.gpu, g.enc, g.dec, g.vram_mb));
    }
    s
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct GpuLoad {
    pub gpu: u32,
    pub enc: u32,
    pub dec: u32,
    pub vram_mb: u32,
}

/// CPU busy percent between two counter readings (`idle` is included in `kernel`, as GetSystemTimes reports it).
pub fn busy_pct(d_idle: u64, d_kernel: u64, d_user: u64) -> f64 {
    let total = d_kernel + d_user;
    if total == 0 {
        return 0.0;
    }
    (total.saturating_sub(d_idle)) as f64 * 100.0 / total as f64
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use windows::core::{w, HSTRING};
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE};
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32};
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};
    use windows::Win32::System::SystemInformation::{GetTickCount64, GlobalMemoryStatusEx, MEMORYSTATUSEX};
    use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes, GetSystemTimes};

    fn reg_sz(key: &str, name: &str) -> Option<String> {
        unsafe {
            let mut buf = [0u16; 256];
            let mut size = (buf.len() * 2) as u32;
            RegGetValueW(HKEY_LOCAL_MACHINE, &HSTRING::from(key), &HSTRING::from(name), RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr() as *mut _), Some(&mut size))
                .ok()
                .ok()?;
            let n = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
            let s = String::from_utf16_lossy(&buf[..n]).trim().to_string();
            (!s.is_empty()).then_some(s)
        }
    }

    pub fn static_info() -> Value {
        let cpu = reg_sz(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0", "ProcessorNameString").map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "));
        let build = reg_sz(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion", "CurrentBuildNumber");
        let ram_gb = unsafe {
            let mut m = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
            GlobalMemoryStatusEx(&mut m).ok().map(|_| ((m.ullTotalPhys as f64 / (1u64 << 30) as f64) * 10.0).round() / 10.0)
        };
        let mut devices = Vec::new();
        unsafe {
            if let Ok(f) = CreateDXGIFactory1::<IDXGIFactory1>() {
                let mut i = 0;
                while let Ok(a) = f.EnumAdapters1(i) {
                    i += 1;
                    if let Ok(d) = a.GetDesc1() {
                        let software = d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0;
                        if software {
                            continue;
                        }
                        devices.push(json!({
                            "vendor_id": format!("0x{:04x}", d.VendorId),
                            "device_id": format!("0x{:04x}", d.DeviceId),
                            "active": devices.is_empty(),
                        }));
                    }
                    if i >= 6 {
                        break;
                    }
                }
            }
        }
        let mut sys = serde_json::Map::new();
        if let Some(c) = cpu {
            sys.insert("cpu_model".into(), json!(c.chars().take(96).collect::<String>()));
        }
        if let Some(r) = ram_gb {
            sys.insert("ram_gb".into(), json!(r));
        }
        if let Some(b) = build {
            sys.insert("os_version".into(), json!(format!("10.0.{b}")));
        }
        sys.insert("uptime_s".into(), json!(unsafe { GetTickCount64() } / 1000));
        sys.insert("gpu".into(), json!({ "devices": devices, "feature_status": {} }));
        Value::Object(sys)
    }

    fn ft(f: FILETIME) -> u64 {
        ((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64
    }

    #[derive(Clone, Copy)]
    struct Counters {
        idle: u64,
        kernel: u64,
        user: u64,
        proc: u64,
    }

    fn counters() -> Option<Counters> {
        unsafe {
            let (mut i, mut k, mut u) = (FILETIME::default(), FILETIME::default(), FILETIME::default());
            GetSystemTimes(Some(&mut i), Some(&mut k), Some(&mut u)).ok()?;
            let (mut c, mut e, mut pk, mut pu) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
            GetProcessTimes(GetCurrentProcess(), &mut c, &mut e, &mut pk, &mut pu).ok()?;
            Some(Counters { idle: ft(i), kernel: ft(k), user: ft(u), proc: ft(pk) + ft(pu) })
        }
    }

    // NVML, loaded from System32 only (the driver installs nvml.dll there); every call is optional.
    type NvmlInit = unsafe extern "C" fn() -> i32;
    type NvmlHandle = unsafe extern "C" fn(u32, *mut *mut core::ffi::c_void) -> i32;
    type NvmlUtil = unsafe extern "C" fn(*mut core::ffi::c_void, *mut [u32; 2]) -> i32;
    type NvmlEngine = unsafe extern "C" fn(*mut core::ffi::c_void, *mut u32, *mut u32) -> i32;
    type NvmlMem = unsafe extern "C" fn(*mut core::ffi::c_void, *mut [u64; 3]) -> i32;
    struct Nvml {
        dev: *mut core::ffi::c_void,
        util: NvmlUtil,
        enc: Option<NvmlEngine>,
        dec: Option<NvmlEngine>,
        mem: Option<NvmlMem>,
    }
    unsafe impl Send for Nvml {}

    fn nvml_open() -> Option<Nvml> {
        unsafe {
            let lib = LoadLibraryExW(w!("nvml.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).ok()?;
            macro_rules! sym {
                ($n:expr) => {
                    GetProcAddress(lib, windows::core::PCSTR($n.as_ptr()))
                };
            }
            let init: NvmlInit = std::mem::transmute(sym!(b"nvmlInit_v2\0")?);
            let handle: NvmlHandle = std::mem::transmute(sym!(b"nvmlDeviceGetHandleByIndex_v2\0")?);
            let util: NvmlUtil = std::mem::transmute(sym!(b"nvmlDeviceGetUtilizationRates\0")?);
            let enc = sym!(b"nvmlDeviceGetEncoderUtilization\0").map(|p| std::mem::transmute::<_, NvmlEngine>(p));
            let dec = sym!(b"nvmlDeviceGetDecoderUtilization\0").map(|p| std::mem::transmute::<_, NvmlEngine>(p));
            let mem = sym!(b"nvmlDeviceGetMemoryInfo\0").map(|p| std::mem::transmute::<_, NvmlMem>(p));
            if init() != 0 {
                return None;
            }
            let mut dev = std::ptr::null_mut();
            if handle(0, &mut dev) != 0 || dev.is_null() {
                return None;
            }
            Some(Nvml { dev, util, enc, dec, mem })
        }
    }

    fn nvml_read(n: &Nvml) -> Option<GpuLoad> {
        unsafe {
            let mut u = [0u32; 2];
            if (n.util)(n.dev, &mut u) != 0 {
                return None;
            }
            let engine = |f: Option<NvmlEngine>| {
                f.map(|f| {
                    let (mut v, mut p) = (0u32, 0u32);
                    if f(n.dev, &mut v, &mut p) == 0 { v } else { 0 }
                })
                .unwrap_or(0)
            };
            let vram_mb = n
                .mem
                .map(|f| {
                    let mut m = [0u64; 3]; // total, free, used
                    if f(n.dev, &mut m) == 0 { (m[2] >> 20) as u32 } else { 0 }
                })
                .unwrap_or(0);
            Some(GpuLoad { gpu: u[0], enc: engine(n.enc), dec: engine(n.dec), vram_mb })
        }
    }

    static RUNNING: AtomicBool = AtomicBool::new(false);
    static WANT: AtomicBool = AtomicBool::new(false);

    pub fn set_live(on: bool, emit: fn(&str)) {
        WANT.store(on, Ordering::Release);
        if !on || RUNNING.swap(true, Ordering::AcqRel) {
            return;
        }
        let _ = std::thread::Builder::new().name("cl-host-load".into()).spawn(move || {
            let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
            let nv = nvml_open();
            let mut prev = counters();
            let mut last = std::time::Instant::now();
            while WANT.load(Ordering::Acquire) {
                std::thread::sleep(std::time::Duration::from_secs(5));
                if !WANT.load(Ordering::Acquire) {
                    break;
                }
                let (Some(p), Some(c)) = (prev, counters()) else { prev = counters(); continue };
                let secs = last.elapsed().as_secs_f64().max(0.001);
                last = std::time::Instant::now();
                let sys = busy_pct(c.idle.saturating_sub(p.idle), c.kernel.saturating_sub(p.kernel), c.user.saturating_sub(p.user));
                // FILETIME units are 100 ns: process CPU seconds / wall seconds = cores busy; x100 = percent of ONE core.
                let proc_core = c.proc.saturating_sub(p.proc) as f64 / 1.0e7 / secs * 100.0;
                prev = Some(c);
                let gpu = nv.as_ref().and_then(nvml_read);
                emit(&load_line(sys, proc_core, cores, gpu.as_ref()));
            }
            RUNNING.store(false, Ordering::Release);
        });
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub fn static_info() -> Value {
        json!({})
    }
    pub fn set_live(_on: bool, _emit: fn(&str)) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn busy_is_total_minus_idle_over_total() {
        // kernel includes idle: 100 total, 60 idle -> 40 % busy
        assert_eq!(busy_pct(60, 70, 30), 40.0);
        assert_eq!(busy_pct(0, 0, 0), 0.0);
        assert_eq!(busy_pct(100, 100, 0), 0.0);
    }

    #[test]
    fn load_line_has_numbers_only_and_leaves_gpu_out_when_unknown() {
        assert_eq!(load_line(12.4, 158.0, 16, None), "sys=12 proc_core=158 cores=16");
        let g = GpuLoad { gpu: 71, enc: 40, dec: 3, vram_mb: 2048 };
        assert_eq!(load_line(12.4, 158.0, 16, Some(&g)), "sys=12 proc_core=158 cores=16 gpu=71 enc=40 dec=3 vram_mb=2048");
    }
}
