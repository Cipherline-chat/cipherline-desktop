//! Run on the faster GPU on a Windows laptop with two of them: a port of `electron/hybrid-gpu.ts`.
//!
//! Windows starts a program on the power-saving GPU unless told otherwise. On an Intel + NVIDIA
//! laptop that cost a viewer thousands of dropped frames at 1440p (see the Electron module). Electron
//! uses two levers: Chromium's `force_high_performance_gpu` switch, and a per-exe entry under
//! HKCU\Software\Microsoft\DirectX\UserGpuPreferences.
//!
//! Next uses the switch only. In WebView2 the GPU work runs in `msedgewebview2.exe`, the shared
//! system runtime, not in our exe: an entry for our exe would do nothing, and an entry for the
//! runtime would change every app on the machine that uses WebView2. So that half is left out.
//!
//! Electron decides from the previous launch's GPU layout (Chromium only reports it after start).
//! Next reads the DXGI adapters itself before WebView2 starts, so it decides from this launch's.
//! Same rule: Intel next to NVIDIA or AMD. An AMD + NVIDIA pair is what a desktop with two cards
//! looks like, so it is left to the driver (Electron counts it only through Chromium's own hybrid
//! flag, which Next has no access to). Off along with "Prioritize call video while gaming".

/// Chromium's switch, as WebView2 takes it in its browser arguments.
pub const HIGH_PERFORMANCE_GPU_SWITCH: &str = "--force_high_performance_gpu";

const INTEL: u32 = 0x8086;
const NVIDIA: u32 = 0x10de;
const AMD: &[u32] = &[0x1002, 0x1022];

/// Hardware GPU vendor ids (software adapters already left out) → is this a hybrid laptop?
pub fn is_hybrid(vendor_ids: &[u32]) -> bool {
    vendor_ids.contains(&INTEL) && vendor_ids.iter().any(|v| *v == NVIDIA || AMD.contains(v))
}

/// The switch to add to the WebView2 arguments, if any (`highPerformanceGpuSwitches`).
pub fn switch_for(gaming_video: bool, vendor_ids: &[u32]) -> Option<&'static str> {
    (gaming_video && is_hybrid(vendor_ids)).then_some(HIGH_PERFORMANCE_GPU_SWITCH)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hybrid_is_intel_beside_a_discrete_gpu() {
        assert!(is_hybrid(&[INTEL, NVIDIA]));
        assert!(is_hybrid(&[NVIDIA, INTEL]));
        assert!(is_hybrid(&[INTEL, 0x1002]));
        assert!(is_hybrid(&[INTEL, 0x1022]));
        assert!(!is_hybrid(&[INTEL]));
        assert!(!is_hybrid(&[NVIDIA]));
        assert!(!is_hybrid(&[0x1002, NVIDIA]), "two discrete cards = a desktop: left to the driver");
        assert!(!is_hybrid(&[]));
    }

    #[test]
    fn switch_only_on_hybrid_with_the_setting_on() {
        assert_eq!(switch_for(true, &[INTEL, NVIDIA]), Some("--force_high_performance_gpu"));
        assert_eq!(switch_for(false, &[INTEL, NVIDIA]), None);
        assert_eq!(switch_for(true, &[NVIDIA]), None);
    }
}
