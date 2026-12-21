//! CI smoke mode for the shipped Next exe (port of the idea behind electron/smoke-report.ts).
//!
//! The release exe has every debugging channel switched off (webview_env.rs strips `--remote-debugging-*`), and the
//! gate must run the binary that ships, so the app reports on itself: in smoke mode the shim watches its own page and,
//! once it has painted, hands the host a small report (text length, console errors, whether the host bridge
//! answered, heap size); the host adds its own facts (version, time since start, per-process memory) and writes
//! `smoke-report.json` into the throwaway profile, then quits. No debugging channel is opened.
//!
//! Smoke mode needs ALL of: `CIPHERLINE_SMOKE_TEST=1`, the `--cipherline-smoke-test` argument, and `%APPDATA%`
//! pointing INSIDE the temp folder. The last one is what makes it safe to leave in the shipped exe: the profile, the
//! vault and the WebView2 data all live under `%APPDATA%`, so a smoke run can never read or write a real profile, and
//! a launch that is not set up that way is an ordinary launch.

use serde_json::{json, Value};
use std::path::Path;

pub const ENV: &str = "CIPHERLINE_SMOKE_TEST";
pub const ARG: &str = "--cipherline-smoke-test";
pub const REPORT_FILE: &str = "smoke-report.json";
/// No report from the page by then: the host writes a "timeout" report and quits.
pub const TIMEOUT_MS: u64 = 60_000;
const MAX_ERRORS: usize = 50;
const MAX_ERROR_CHARS: usize = 2000;

fn lower_parts(p: &Path) -> Option<Vec<String>> {
    // As text, both separators: the same answer on the Windows runner and in the Linux unit tests.
    let mut out = Vec::new();
    for c in p.to_string_lossy().replace('/', "\\").split('\\') {
        match c {
            "" | "." => {}
            ".." => return None, // never decide on a path that climbs
            c => out.push(c.to_lowercase()),
        }
    }
    Some(out)
}

/// `inner` is strictly inside `outer` (case-insensitive, component-wise, no `..`).
pub fn is_strictly_inside(inner: &Path, outer: &Path) -> bool {
    match (lower_parts(inner), lower_parts(outer)) {
        (Some(i), Some(o)) => !o.is_empty() && i.len() > o.len() && i[..o.len()] == o[..],
        _ => false,
    }
}

/// The real, long form of a folder for the containment check: `C:\\Users\\ADMINI~1\\...` (8.3 short name, what TMP
/// often holds for a user name longer than 8 characters) and `C:\\Users\\Administrator\\...` are the same folder, but
/// compared as text they are not - which kept smoke mode OFF on the WINDOWSSVR runner (2026-11-29..12-01). Resolves the
/// path when it exists and drops the `\\?\\` verbatim prefix `canonicalize` adds on Windows; otherwise returns it as is.
pub fn real_path(p: &Path) -> std::path::PathBuf {
    let r = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    strip_verbatim(&r)
}

/// `\\?\\C:\\x` -> `C:\\x`, `\\?\\UNC\\srv\\share` -> `\\\\srv\\share`; anything else unchanged.
pub fn strip_verbatim(p: &Path) -> std::path::PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix("\\\\?\\UNC\\") {
        return std::path::PathBuf::from(format!("\\\\{rest}"));
    }
    match s.strip_prefix("\\\\?\\") {
        Some(rest) => std::path::PathBuf::from(rest),
        None => p.to_path_buf(),
    }
}

/// Why `decide` said no (for the host log): which of the three conditions failed. Never includes anything but these paths.
pub fn why_not(env: Option<&str>, args: &[String], appdata: Option<&Path>, temp: &Path) -> String {
    let mut why = Vec::new();
    if env != Some("1") { why.push("env not set".to_string()); }
    if !args.iter().any(|a| a == ARG) { why.push("argument missing".to_string()); }
    match appdata {
        None => why.push("APPDATA unset".to_string()),
        Some(a) if !is_strictly_inside(a, temp) => why.push(format!("APPDATA {} is not inside temp {}", a.display(), temp.display())),
        _ => {}
    }
    why.join("; ")
}

pub fn decide(env: Option<&str>, args: &[String], appdata: Option<&Path>, temp: &Path) -> bool {
    env == Some("1") && args.iter().any(|a| a == ARG) && appdata.is_some_and(|a| is_strictly_inside(a, temp))
}

/// The page's half, validated: nothing the page says is trusted beyond these shapes and caps.
pub fn page_facts(page: &Value) -> Value {
    let body_chars = page.get("bodyChars").and_then(Value::as_u64).unwrap_or(0);
    let errors: Vec<String> = page
        .get("errors")
        .and_then(Value::as_array)
        .map(|a| a.iter().take(MAX_ERRORS).map(|e| e.as_str().unwrap_or("(not text)").chars().take(MAX_ERROR_CHARS).collect()).collect())
        .unwrap_or_default();
    let url: String = page.get("url").and_then(Value::as_str).unwrap_or("").chars().take(200).collect();
    let bridge_ok = page.get("bridgeOk").and_then(Value::as_bool).unwrap_or(false);
    let heap_mb = page.get("jsHeapMb").and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0);
    let painted_ms = page.get("paintedMs").and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0);
    json!({ "bodyChars": body_chars, "consoleErrors": errors, "url": url, "bridgeOk": bridge_ok, "jsHeapMb": heap_mb, "paintedMs": painted_ms })
}

/// The verdict: painted something, no console error, and the host bridge answered.
pub fn report(page: &Value, version: &str, elapsed_ms: u64, processes: Value) -> Value {
    let p = page_facts(page);
    let ok = p["bodyChars"].as_u64().unwrap_or(0) > 0 && p["consoleErrors"].as_array().is_some_and(|a| a.is_empty()) && p["bridgeOk"] == json!(true);
    json!({ "ok": ok, "status": "painted", "version": version, "elapsedMs": elapsed_ms, "page": p, "processes": processes })
}

pub fn timeout_report(version: &str, elapsed_ms: u64, processes: Value) -> Value {
    json!({ "ok": false, "status": "timeout", "version": version, "elapsedMs": elapsed_ms, "detail": "the page never reported that it painted", "processes": processes })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn verbatim_prefix_is_stripped_and_plain_paths_are_unchanged() {
        assert_eq!(strip_verbatim(Path::new("\\\\?\\C:\\Users\\Administrator\\AppData")), PathBuf::from("C:\\Users\\Administrator\\AppData"));
        assert_eq!(strip_verbatim(Path::new("\\\\?\\UNC\\srv\\share\\x")), PathBuf::from("\\\\srv\\share\\x"));
        assert_eq!(strip_verbatim(Path::new("C:\\Temp\\a")), PathBuf::from("C:\\Temp\\a"));
        assert_eq!(strip_verbatim(Path::new("/tmp/a")), PathBuf::from("/tmp/a"));
    }

    #[test]
    fn real_path_makes_a_short_and_a_long_spelling_of_one_folder_compare_equal() {
        // On Linux there are no 8.3 names; a symlinked temp dir is the same kind of "two spellings, one folder" case.
        let dir = std::env::temp_dir().join(format!("cl-smoke-real-{}", std::process::id()));
        let inner = dir.join("next-smoke-x");
        std::fs::create_dir_all(&inner).unwrap();
        let link = std::env::temp_dir().join(format!("cl-smoke-link-{}", std::process::id()));
        let _ = std::fs::remove_file(&link);
        #[cfg(unix)]
        std::os::unix::fs::symlink(&dir, &link).unwrap();
        #[cfg(unix)]
        {
            let via_link = link.join("next-smoke-x");
            assert!(!is_strictly_inside(&via_link, &dir), "as text the two spellings differ (the bug)");
            assert!(is_strictly_inside(&real_path(&via_link), &real_path(&dir)), "resolved, they are one folder");
            let _ = std::fs::remove_file(&link);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn why_not_names_the_failed_condition() {
        let temp = PathBuf::from("C:\\T");
        let inside = PathBuf::from("C:\\T\\x");
        let outside = PathBuf::from("C:\\Other");
        assert_eq!(why_not(Some("1"), &args(&[ARG]), Some(&inside), &temp), "");
        assert!(why_not(None, &args(&[ARG]), Some(&inside), &temp).contains("env not set"));
        assert!(why_not(Some("1"), &args(&[]), Some(&inside), &temp).contains("argument missing"));
        assert!(why_not(Some("1"), &args(&[ARG]), Some(&outside), &temp).contains("is not inside temp"));
    }

    #[test]
    fn smoke_mode_needs_all_three() {
        let temp = PathBuf::from("C:\\Users\\ci\\AppData\\Local\\Temp");
        let inside = PathBuf::from("C:\\Users\\ci\\AppData\\Local\\Temp\\next-smoke\\appdata");
        let real = PathBuf::from("C:\\Users\\ci\\AppData\\Roaming");
        let a = args(&["cipherline-next.exe", ARG]);
        assert!(decide(Some("1"), &a, Some(&inside), &temp));
        assert!(!decide(None, &a, Some(&inside), &temp));
        assert!(!decide(Some("true"), &a, Some(&inside), &temp));
        assert!(!decide(Some("1"), &args(&["x"]), Some(&inside), &temp));
        assert!(!decide(Some("1"), &a, Some(&real), &temp), "a real profile is never a smoke profile");
        assert!(!decide(Some("1"), &a, Some(&temp), &temp), "the temp folder itself is not inside it");
        assert!(!decide(Some("1"), &a, None, &temp));
        let climb = PathBuf::from("C:\\Users\\ci\\AppData\\Local\\Temp\\..\\..\\Roaming");
        assert!(!decide(Some("1"), &a, Some(&climb), &temp));
        let case = PathBuf::from("c:\\users\\CI\\appdata\\local\\temp\\x");
        assert!(decide(Some("1"), &a, Some(&case), &temp));
    }

    #[test]
    fn verdict_and_caps() {
        let good = json!({ "bodyChars": 120, "errors": [], "url": "http://127.0.0.1:42937/", "bridgeOk": true, "jsHeapMb": 41.5, "paintedMs": 900 });
        let r = report(&good, "0.1.73", 3000, json!([]));
        assert_eq!(r["ok"], json!(true));
        assert_eq!(r["page"]["jsHeapMb"], json!(41.5));
        for bad in [
            json!({ "bodyChars": 0, "errors": [], "bridgeOk": true }),
            json!({ "bodyChars": 10, "errors": ["TypeError: x"], "bridgeOk": true }),
            json!({ "bodyChars": 10, "errors": [], "bridgeOk": false }),
            json!("nonsense"),
        ] {
            assert_eq!(report(&bad, "v", 1, json!([]))["ok"], json!(false), "{bad}");
        }
        let many: Vec<String> = (0..200).map(|_| "e".repeat(5000)).collect();
        let p = page_facts(&json!({ "errors": many }));
        assert_eq!(p["consoleErrors"].as_array().unwrap().len(), MAX_ERRORS);
        assert_eq!(p["consoleErrors"][0].as_str().unwrap().len(), MAX_ERROR_CHARS);
        assert_eq!(timeout_report("v", 60000, json!([]))["ok"], json!(false));
    }
}
