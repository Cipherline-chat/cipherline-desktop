//! Restore from a data folder left behind by a reinstall (Settings → Storage and the
//! sign-in screen; logic here, the page's calls in `storage_host.rs`).
//!
//! Two kinds of folder:
//! * **Next's own** (`X\Cipherline-Next`): nothing is copied. The pointer is rewritten and
//!   the app opens it; when this computer cannot unwrap the key, the locked screen asks for
//!   the recovery key, as after any OS reinstall.
//! * **The classic app's** (`X\Cipherline`): brought across into a new `X\Cipherline-Next`
//!   beside it, the same way the live hand-over does it ([`handover::adopt`]), except the
//!   page rows are read from disk ([`electron_idb`]). The classic folder is not modified.

use crate::electron_idb::{self, ORIGIN_DIR};
use crate::handover::{self, Export};
use crate::storage_location as loc;
use base64::Engine as _;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// In a profile restored from the classic app: the classic install, if there is one, is left alone.
pub const RESTORED_FILE: &str = "restored-from-classic";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Found {
    Next { dir: PathBuf },
    Classic { dir: PathBuf },
}

fn has_vault(dir: &Path) -> bool {
    dir.join("secure-store.json").is_file() && dir.join("store.key").is_file()
}

fn is_classic(dir: &Path) -> bool {
    has_vault(dir) && dir.join("IndexedDB").join(format!("{ORIGIN_DIR}.indexeddb.leveldb")).is_dir()
}

/// What a picked folder holds: the folder itself or its store subfolder. Next's own comes first.
pub fn locate(picked: &Path) -> Option<Found> {
    for dir in [picked.join(loc::STORE_SUBDIR), picked.to_path_buf()] {
        if has_vault(&dir) && !is_classic(&dir) {
            return Some(Found::Next { dir });
        }
    }
    [picked.to_path_buf(), picked.join(loc::ELECTRON_STORE_SUBDIR)]
        .into_iter()
        .find(|d| is_classic(d))
        .map(|dir| Found::Classic { dir })
}

/// Where a classic folder is brought to.
pub fn classic_target(classic: &Path) -> Option<PathBuf> {
    classic.parent().map(|p| p.join(loc::STORE_SUBDIR))
}

pub fn is_empty_or_absent(dir: &Path) -> bool {
    match std::fs::read_dir(dir) {
        Ok(mut r) => r.next().is_none(),
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

/// The typed recovery key: base64 of the 32-byte master key.
pub fn parse_recovery_key(typed: &str) -> Option<[u8; 32]> {
    base64::engine::general_purpose::STANDARD.decode(typed.trim()).ok()?.try_into().ok()
}

/// Point this install at one of Next's own folders, marking it first if it has no marker.
pub fn attach_next(bootstrap: &Path, dir: &Path) -> Result<(), String> {
    let id = match loc::read_marker(dir) {
        Some(m) => m.store_id,
        None => {
            let id = loc::new_store_id();
            loc::write_marker(dir, &id).map_err(|e| e.to_string())?;
            id
        }
    };
    std::fs::create_dir_all(bootstrap).map_err(|e| e.to_string())?;
    loc::write_pointer(bootstrap, &dir.to_string_lossy(), &id).map_err(|e| e.to_string())
}

/// Bring a classic folder across and point this install at it. `"wrong-key"` when `master`
/// does not open its vault. On failure the new folder is removed and nothing else changed.
pub fn restore_classic(
    bootstrap: &Path,
    classic: &Path,
    master: &[u8; 32],
    now_ms: u64,
    store_key: impl FnOnce(&Path, &[u8; 32]) -> Result<(), String>,
) -> Result<(), String> {
    let target = classic_target(classic).ok_or("no parent folder")?;
    if !is_empty_or_absent(&target) {
        return Err("not-empty".into());
    }
    let vault = std::fs::read(classic.join("secure-store.json")).map_err(|e| format!("vault_read: {e}"))?;
    let export = Export {
        created_at: now_ms,
        vault_sha256: Some(Sha256::digest(&vault).into()),
        rows: electron_idb::read_kv_rows(classic)?,
    };
    let result = (|| {
        handover::adopt(&export, classic, &target, master, now_ms, |k| store_key(&target, k)).map_err(|e| {
            if e.starts_with("vault_key_mismatch") { "wrong-key".to_string() } else { e }
        })?;
        std::fs::write(target.join(RESTORED_FILE), b"1").map_err(|e| e.to_string())?;
        attach_next(bootstrap, &target)
    })();
    if result.is_err() {
        // It was empty or absent above: everything in it is ours.
        let _ = std::fs::remove_dir_all(&target);
    }
    result
}
