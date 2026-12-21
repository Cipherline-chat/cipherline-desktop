//! Opening the vault at start-up must never crash-loop the app. An I/O error (antivirus or a backup tool holding the
//! file) is retried; if it persists the app starts LOCKED, so the renderer shows its "storage locked" screen. The
//! locked vault has no path: nothing can write over the file that could not be read.

use crate::kv_crypto::KeyStatus;
use crate::vault::{Vault, VaultError};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const IO_RETRIES: u32 = 3;
pub const RETRY_DELAY: Duration = Duration::from_millis(200);

pub struct BootVault {
    pub vault: Vault,
    /// The master key the engine may use: None whenever the vault is locked.
    pub key: Option<[u8; 32]>,
    pub status: KeyStatus,
    pub corruption_backup: Option<String>,
}

type Open<'a> = dyn FnMut(PathBuf, Option<[u8; 32]>) -> Result<Vault, VaultError> + 'a;

fn retrying(open: &mut Open, sleep: &mut dyn FnMut(Duration), path: &Path, key: Option<[u8; 32]>) -> Result<Vault, VaultError> {
    let mut left = IO_RETRIES;
    loop {
        match open(path.to_path_buf(), key) {
            Err(VaultError::Io(e)) if left > 0 => {
                crate::hlog!("vault: open failed ({:?}), {left} retries left", e.kind());
                left -= 1;
                sleep(RETRY_DELAY);
            }
            other => return other,
        }
    }
}

fn locked(corruption_backup: Option<String>) -> BootVault {
    crate::hlog!("vault: cannot be opened, starting locked");
    let vault = Vault::open(None, None).expect("a vault without a file reads nothing");
    BootVault { vault, key: None, status: KeyStatus::Locked, corruption_backup }
}

pub fn open(profile: &Path, key: Option<[u8; 32]>, status: KeyStatus, now_ms: i64) -> BootVault {
    open_with(profile, key, status, now_ms, &mut |p, k| Vault::open(Some(p), k), &mut std::thread::sleep)
}

fn open_with(profile: &Path, key: Option<[u8; 32]>, status: KeyStatus, now_ms: i64, open: &mut Open, sleep: &mut dyn FnMut(Duration)) -> BootVault {
    let path = profile.join("secure-store.json");
    match retrying(open, sleep, &path, key) {
        Ok(vault) => BootVault { vault, key, status, corruption_backup: None },
        Err(VaultError::Corrupt(_)) => {
            let name = format!("secure-store.corrupt-{now_ms}.json");
            if std::fs::rename(&path, profile.join(&name)).is_err() {
                return locked(None);
            }
            match retrying(open, sleep, &path, key) {
                Ok(vault) => BootVault { vault, key, status, corruption_backup: Some(name) },
                Err(_) => locked(Some(name)),
            }
        }
        Err(_) => locked(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: [u8; 32] = [5; 32];

    fn dir(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cl-bootvault-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn io() -> VaultError {
        VaultError::Io(std::io::Error::from(std::io::ErrorKind::PermissionDenied))
    }

    #[test]
    fn a_transient_io_error_is_retried() {
        let d = dir("transient");
        let (mut calls, mut slept) = (0, Vec::new());
        let b = open_with(&d, Some(KEY), KeyStatus::Ok, 1, &mut |p, k| {
            calls += 1;
            if calls <= IO_RETRIES { Err(io()) } else { Vault::open(Some(p), k) }
        }, &mut |t| slept.push(t));
        assert_eq!((calls, slept.len(), b.status, b.key), (4, 3, KeyStatus::Ok, Some(KEY)));
        assert!(slept.iter().all(|t| *t == RETRY_DELAY));
    }

    #[test]
    fn a_persistent_io_error_starts_locked_and_leaves_the_file_alone() {
        // A directory in the vault's place is a real, persistent read error.
        let d = dir("persistent");
        std::fs::create_dir_all(d.join("secure-store.json")).unwrap();
        let mut b = open(&d, Some(KEY), KeyStatus::Ok, 1);
        assert_eq!((b.status, b.key), (KeyStatus::Locked, None));
        assert!(b.vault.is_locked() && b.vault.path().is_none());
        assert!(b.vault.set("x", "y").is_err());
        assert!(d.join("secure-store.json").is_dir());
    }

    #[test]
    fn a_corrupt_file_is_moved_aside() {
        let d = dir("corrupt");
        std::fs::write(d.join("secure-store.json"), "{nope").unwrap();
        let b = open(&d, Some(KEY), KeyStatus::Ok, 42);
        assert_eq!(b.corruption_backup.as_deref(), Some("secure-store.corrupt-42.json"));
        assert_eq!(b.status, KeyStatus::Ok);
        assert_eq!(std::fs::read_to_string(d.join("secure-store.corrupt-42.json")).unwrap(), "{nope");
    }

    #[test]
    fn corrupt_then_unopenable_starts_locked_instead_of_panicking() {
        let d = dir("corrupt-io");
        std::fs::write(d.join("secure-store.json"), "{nope").unwrap();
        let mut first = true;
        let b = open_with(&d, Some(KEY), KeyStatus::Ok, 7, &mut |_, _| {
            if std::mem::take(&mut first) { Err(VaultError::Corrupt("x".into())) } else { Err(io()) }
        }, &mut |_| {});
        assert_eq!((b.status, b.key), (KeyStatus::Locked, None));
        assert_eq!(b.corruption_backup.as_deref(), Some("secure-store.corrupt-7.json"));
    }
}
