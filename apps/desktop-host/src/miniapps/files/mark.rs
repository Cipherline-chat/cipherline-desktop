//! The system's "from the internet" mark on a file this process wrote itself (contract 32), Electron's `files/mark.ts`.
//! Windows: the `Zone.Identifier` stream. macOS: the quarantine attribute. Linux has no such mark. Best effort: a disk
//! that keeps no such mark (FAT, some network shares) must not lose the file.
use std::path::Path;

pub fn mark_from_internet(file: &Path) {
    #[cfg(windows)]
    {
        let mut stream = file.as_os_str().to_owned();
        stream.push(":Zone.Identifier");
        let _ = std::fs::write(stream, "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
    #[cfg(target_os = "macos")]
    {
        let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let _ = std::process::Command::new("/usr/bin/xattr").args(["-w", "com.apple.quarantine", &format!("0081;{at:x};Cipherline;")]).arg(file).status();
    }
    let _ = file;
}
