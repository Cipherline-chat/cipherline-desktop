//! Append-only line files with a size cap: `<file>` rotates to `<file>.1` before it would pass `max` bytes, so one
//! file and one previous generation are all that ever exist (like `hostlog`).

use std::io::Write;
use std::path::{Path, PathBuf};

pub fn rotated(path: &Path) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(".1");
    PathBuf::from(s)
}

/// `false` = not written (a line larger than the cap, or an I/O error).
pub fn append(path: &Path, line: &str, max: u64) -> bool {
    let need = line.len() as u64 + 1;
    if need > max {
        return false;
    }
    let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if size + need > max && std::fs::rename(path, rotated(path)).is_err() {
        // Cannot rotate: start over rather than grow past the cap.
        if std::fs::remove_file(path).is_err() {
            return false;
        }
    }
    let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) else { return false };
    f.write_all(format!("{line}\n").as_bytes()).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotates_and_never_passes_the_cap() {
        let d = std::env::temp_dir().join(format!("cl-capped-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join("x.jsonl");
        for i in 0..200 {
            assert!(append(&p, &format!("line-{i:04}"), 100)); // 10 bytes each
            assert!(std::fs::metadata(&p).unwrap().len() <= 100);
        }
        assert!(std::fs::metadata(rotated(&p)).unwrap().len() <= 100);
        assert!(std::fs::read_to_string(&p).unwrap().ends_with("line-0199\n"));
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 2);
        assert!(!append(&p, &"y".repeat(100), 100), "an oversized line is refused");
    }
}
