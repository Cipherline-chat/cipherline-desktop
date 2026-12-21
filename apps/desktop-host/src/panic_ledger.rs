//! Panics leave a crash record. The release profile is `panic = "abort"`, so nothing runs after the panic hook: the
//! hook appends one scrubbed line to `<profile>/panic-crashes.jsonl` (no lock, no vault), and the next start moves
//! those lines into the pending-crash list that `crash_host.rs` offers to the user.

use crate::vault::Vault;
use crate::{capped_log, crash, diag};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const FILE: &str = "panic-crashes.jsonl";
/// `crash_host.rs`'s vault key (a test keeps the two equal).
pub const PENDING_KEY: &str = "diag_pending_crashes";
const MAX_FILE: u64 = 64 * 1024;
const MAX_MESSAGE: usize = 500;

pub fn record_line(now_ms: u64, version: &str, location: &str, message: &str, s: &diag::ScrubInputs) -> String {
    let one_line = message.split_whitespace().collect::<Vec<_>>().join(" ");
    // Location first, so truncation never loses it.
    let text = diag::redact(&format!("{location}: {one_line}"), s, MAX_MESSAGE);
    json!({
        "kind": "main_exception",
        "process_type": "browser",
        "reason": "panic",
        "message": text,
        "occurred_at": crash::iso(now_ms),
        "app_version_at_crash": version,
    })
    .to_string()
}

/// Install the hook. `recorded` runs only when the record reached the disk (the shell drops its unclean-exit marker
/// there, so one crash is offered once).
pub fn install(profile: PathBuf, version: &'static str, recorded: fn()) {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = info.payload();
        let message = payload.downcast_ref::<&str>().copied().or_else(|| payload.downcast_ref::<String>().map(String::as_str)).unwrap_or("panic");
        let location = info.location().map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column())).unwrap_or_else(|| "unknown".into());
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let line = record_line(now, version, &location, message, &diag::ScrubInputs::from_env());
        let _ = std::fs::create_dir_all(&profile);
        if capped_log::append(&profile.join(FILE), &line, MAX_FILE) {
            recorded();
        }
        previous(info);
    }));
}

/// Move the recorded panics into the pending-crash list. The file stays if the vault cannot be written (locked).
pub fn merge_into(vault: &mut Vault, profile: &Path) -> usize {
    let path = profile.join(FILE);
    let Ok(text) = std::fs::read_to_string(&path) else { return 0 };
    let records: Vec<Value> = text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    let recent = &records[records.len().saturating_sub(crash::MAX_PENDING_CRASHES)..];
    let mut list = crash::parse_pending(vault.get(PENDING_KEY));
    for r in recent {
        list = crash::add_pending(&list, r.clone(), false);
    }
    if !recent.is_empty() && vault.set(PENDING_KEY, &Value::Array(list).to_string()).is_err() {
        return 0;
    }
    let _ = std::fs::remove_file(&path);
    let _ = std::fs::remove_file(capped_log::rotated(&path));
    recent.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cl-panic-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn scrub() -> diag::ScrubInputs {
        diag::ScrubInputs { home_dir: Some("/home/janedoe".into()), os_username: Some("janedoe".into()) }
    }

    #[test]
    fn record_survives_the_pending_parser_and_is_scrubbed() {
        let line = record_line(1_763_000_000_000, "0.1.0", "src/main.rs:10:5", "cannot open\n/home/janedoe/x", &scrub());
        assert!(!line.contains("janedoe"), "{line}");
        let p = dir("parse");
        std::fs::write(p.join(FILE), format!("{line}\nnot json\n")).unwrap();
        let mut v = Vault::in_memory([3; 32]);
        assert_eq!(merge_into(&mut v, &p), 1);
        assert!(!p.join(FILE).exists());
        let list = crash::parse_pending(v.get(PENDING_KEY));
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["crash"]["kind"], "main_exception");
        assert_eq!(list[0]["crash"]["message"], "src/main.rs:10:5: cannot open ~/x");
        assert_eq!(list[0]["seen"], false);
    }

    #[test]
    fn a_locked_vault_keeps_the_file() {
        let p = dir("locked");
        std::fs::write(p.join(FILE), record_line(1, "0.1.0", "a:1:1", "x", &scrub())).unwrap();
        let mut v = Vault::open(None, None).unwrap();
        assert_eq!(merge_into(&mut v, &p), 0);
        assert!(p.join(FILE).exists());
    }

    #[test]
    fn the_hook_writes_the_message_and_location() {
        static RAN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        let p = dir("hook");
        // The hook is process-wide: install, panic on a thread of our own, restore at once.
        let before = std::panic::take_hook();
        install(p.clone(), "0.1.0", || RAN.store(true, std::sync::atomic::Ordering::SeqCst));
        let _ = std::thread::spawn(|| panic!("cl-test-panic {}", 7)).join();
        let _ = std::panic::take_hook();
        std::panic::set_hook(before);
        let text = std::fs::read_to_string(p.join(FILE)).unwrap();
        assert!(text.contains("cl-test-panic 7") && text.contains("panic_ledger.rs:"), "{text}");
        assert!(RAN.load(std::sync::atomic::Ordering::SeqCst));
    }

    #[test]
    fn pending_key_matches_crash_host() {
        assert!(include_str!("crash_host.rs").contains(&format!("const STORE_KEY: &str = \"{PENDING_KEY}\";")));
    }
}
