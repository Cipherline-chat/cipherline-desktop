//! Containment for the renderer 0xC000001D (STATUS_ILLEGAL_INSTRUCTION) crash (Electron `crash-strike.ts`).
//!
//! A page process that dies with that exit code marks the machine "struck": the camera codec chooser then stays on
//! VP8 (the renderer asks through `cameraHwCrashStrike`, utils/cameraPublish.ts). Persisted for [`STRIKE_TTL_MS`] so
//! the next launch does not repeat the crash; it expires so a fixed driver / WebView2 is picked up again.
//! Tiny local JSON (timestamp only), in the profile folder. Never uploaded.

use std::path::PathBuf;
use std::sync::Mutex;

pub const STRIKE_FILE: &str = "camera-hw-crash-strike.json";
pub const STRIKE_TTL_MS: u64 = 14 * 24 * 60 * 60 * 1000;

/// 0xC000001D as WebView2 reports it (a signed `i32`) and as unsigned.
pub fn is_illegal_instruction_exit(code: i64) -> bool {
    code == -1_073_741_795 || code == 0xC000_001D
}

pub struct CrashStrikeStore {
    file: Option<PathBuf>,
    at: Mutex<Option<Option<u64>>>,
}

impl CrashStrikeStore {
    /// `file` None = in memory only (tests, no profile).
    pub fn new(file: Option<PathBuf>) -> Self {
        Self { file, at: Mutex::new(None) }
    }

    fn loaded(&self) -> std::sync::MutexGuard<'_, Option<Option<u64>>> {
        let mut g = self.at.lock().unwrap();
        if g.is_none() {
            let at = self
                .file
                .as_ref()
                .and_then(|f| std::fs::read_to_string(f).ok())
                .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                .and_then(|j| j.get("at").and_then(serde_json::Value::as_f64))
                .filter(|f| f.is_finite() && *f >= 0.0)
                .map(|f| f as u64);
            *g = Some(at);
        }
        g
    }

    /// Record a page-process exit; only an illegal-instruction exit strikes.
    pub fn note(&self, exit_code: i64, now: u64) -> bool {
        if !is_illegal_instruction_exit(exit_code) {
            return false;
        }
        let mut g = self.loaded();
        *g = Some(Some(now));
        if let Some(f) = &self.file {
            let tmp = f.with_extension("json.tmp");
            if std::fs::write(&tmp, format!("{{\"at\":{now}}}")).is_ok() {
                let _ = std::fs::rename(&tmp, f);
            }
        }
        true
    }

    pub fn active(&self, now: u64) -> bool {
        matches!(*self.loaded(), Some(Some(at)) if now >= at && now - at < STRIKE_TTL_MS)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_illegal_instruction_strikes_and_it_expires() {
        let s = CrashStrikeStore::new(None);
        assert!(!s.note(1, 1000));
        assert!(!s.active(1000));
        assert!(s.note(-1_073_741_795, 1000));
        assert!(s.active(1000) && s.active(1000 + STRIKE_TTL_MS - 1));
        assert!(!s.active(1000 + STRIKE_TTL_MS));
        assert!(!s.active(999), "a clock that went back is not a strike");
        assert!(is_illegal_instruction_exit(0xC000_001D));
    }

    #[test]
    fn persists_across_launches() {
        let dir = std::env::temp_dir().join(format!("cl-strike-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join(STRIKE_FILE);
        let _ = std::fs::remove_file(&f);
        assert!(!CrashStrikeStore::new(Some(f.clone())).active(5));
        CrashStrikeStore::new(Some(f.clone())).note(-1_073_741_795, 5);
        assert!(CrashStrikeStore::new(Some(f.clone())).active(6));
        std::fs::write(&f, "garbage").unwrap();
        assert!(!CrashStrikeStore::new(Some(f.clone())).active(6));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
