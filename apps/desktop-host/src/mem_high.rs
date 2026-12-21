//! "Memory is very high" capture, Next host half (Electron: apps/desktop/electron/memory-high.ts; keep the two in step).
//!
//! Report d751e06a: Cipherline grew to ~8 GB and menus took 3 s to answer; the player restarted it, so the report held a
//! healthy session. When the app's private memory crosses `MEM_HIGH_MB`, the per-process-type summary row the perf log
//! already builds (process TYPES, CPU %, MB: static words and numbers) is written to one small file in the data folder, at
//! most once per `MEM_HIGH_GAP_MS`. The next launch reads it ONCE, deletes it and logs `mem:high_prev` + a `prev-high:`
//! metrics row, so a report sent after the restart carries it. No message content, names or ids: every row must pass
//! `freeze::is_detail`, the same rule as every perf-log row.
use crate::freeze::{is_detail, ProcMetric};
use serde_json::{json, Value};
use std::path::Path;

pub const MEM_HIGH_MB: u64 = 3072;
pub const MEM_HIGH_GAP_MS: f64 = 30.0 * 60_000.0;
pub const MEM_HIGH_FILE: &str = "mem-high.json";

/// Private memory when known (Windows), else the working set; in MB.
pub fn total_mb(ms: &[ProcMetric]) -> u64 {
    let privs: Vec<u64> = ms.iter().filter_map(|m| m.private_kb).collect();
    let kb: u64 = if privs.is_empty() { ms.iter().map(|m| m.working_set_kb).sum() } else { privs.iter().sum() };
    (kb as f64 / 1024.0).round() as u64
}

pub fn should_capture(total_mb: u64, now_ms: f64, last_at_ms: f64) -> bool {
    total_mb >= MEM_HIGH_MB && (last_at_ms <= 0.0 || now_ms - last_at_ms >= MEM_HIGH_GAP_MS || now_ms < last_at_ms)
}

/// Drop trailing ` | ` sections until the row passes the log's pattern; empty when nothing does.
pub fn fit_row(row: &str) -> String {
    let mut r = row;
    while !is_detail(r) {
        match r.rfind(" | ") {
            Some(i) => r = &r[..i],
            None => return String::new(),
        }
    }
    r.to_owned()
}

pub fn write(dir: &Path, row: &str, up_min: f64) -> bool {
    let r = fit_row(row);
    if r.is_empty() {
        return false;
    }
    let body = json!({ "v": 1, "up_min": up_min.max(0.0).round() as u64, "row": r }).to_string();
    std::fs::write(dir.join(MEM_HIGH_FILE), body).is_ok()
}

/// The previous session's capture, once; the file is deleted whatever it held. Malformed = dropped, never coerced.
pub fn take(dir: &Path) -> Option<(String, u64)> {
    let p = dir.join(MEM_HIGH_FILE);
    let raw = std::fs::read_to_string(&p).ok()?;
    let _ = std::fs::remove_file(&p);
    let j: Value = serde_json::from_str(&raw).ok()?;
    if j.get("v")?.as_u64()? != 1 {
        return None;
    }
    let row = j.get("row")?.as_str()?;
    if !is_detail(row) {
        return None;
    }
    Some((row.to_owned(), j.get("up_min")?.as_u64()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pm(ws: u64, p: Option<u64>) -> ProcMetric {
        ProcMetric { kind: "Tab", cpu_percent: 0.0, working_set_kb: ws * 1024, private_kb: p.map(|x| x * 1024) }
    }

    #[test]
    fn total_prefers_private() {
        assert_eq!(total_mb(&[pm(100, Some(50)), pm(100, Some(50))]), 100);
        assert_eq!(total_mb(&[pm(100, None), pm(100, None)]), 200);
    }

    #[test]
    fn capture_rule() {
        assert!(!should_capture(MEM_HIGH_MB - 1, 1.0, 0.0));
        assert!(should_capture(MEM_HIGH_MB, 1.0, 0.0));
        assert!(!should_capture(MEM_HIGH_MB, 1000.0 + MEM_HIGH_GAP_MS - 1.0, 1000.0));
        assert!(should_capture(MEM_HIGH_MB, 1000.0 + MEM_HIGH_GAP_MS, 1000.0));
    }

    #[test]
    fn fit_row_trims_sections_and_rejects_bad_characters() {
        let long = format!("browser 1.0% 100MB | tab 2.0% 900MB | total 1000MB private 900MB | {}", "x".repeat(300));
        assert_eq!(fit_row(&long), "browser 1.0% 100MB | tab 2.0% 900MB | total 1000MB private 900MB");
        assert_eq!(fit_row("a \"quote\""), "");
    }

    #[test]
    fn round_trip_once_then_gone_and_tampered_dropped() {
        let dir = std::env::temp_dir().join(format!("cl-memhigh-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(write(&dir, "tab 1.0% 5000MB | total 5000MB private 4900MB", 130.4));
        assert_eq!(take(&dir), Some(("tab 1.0% 5000MB | total 5000MB private 4900MB".to_owned(), 130)));
        assert_eq!(take(&dir), None);
        std::fs::write(dir.join(MEM_HIGH_FILE), r#"{"v":1,"up_min":1,"row":"C:\\Users\\x"}"#).unwrap();
        assert_eq!(take(&dir), None);
        std::fs::write(dir.join(MEM_HIGH_FILE), "not json").unwrap();
        assert_eq!(take(&dir), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
