//! A small host log file — `<profile>/host.log`, rotated to `host.log.1` at 2 MB —
//! so a GUI build's diagnostics survive (a windowed exe has no console).
//! Fixed words, counts and error strings only: never message content, keys or ids
//! of people. `hlog!` also prints to stderr for dev runs.

use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

static PATH: Mutex<Option<PathBuf>> = Mutex::new(None);
const MAX: u64 = 2 * 1024 * 1024;

pub fn init(dir: PathBuf) {
    let _ = std::fs::create_dir_all(&dir);
    *PATH.lock().unwrap() = Some(dir.join("host.log"));
}

pub fn write(line: &str) {
    eprintln!("[cipherline-next] {line}");
    let Some(p) = PATH.lock().unwrap().clone() else { return };
    if std::fs::metadata(&p).map(|m| m.len() > MAX).unwrap_or(false) {
        let _ = std::fs::rename(&p, p.with_extension("log.1"));
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&p) {
        let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        let _ = writeln!(f, "{ts} {line}");
    }
}

/// The last `n` lines of the current log (the in-app log viewer, Ctrl+Alt+Shift+F11).
pub fn tail(n: usize) -> String {
    let Some(p) = PATH.lock().unwrap().clone() else { return String::new() };
    let text = std::fs::read_to_string(p).unwrap_or_default();
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

#[macro_export]
macro_rules! hlog {
    ($($t:tt)*) => { $crate::hostlog::write(&format!($($t)*)) };
}
