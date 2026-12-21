//! Device master key resolution, mirroring `electron/storage.ts`:
//! `<userData>/store.key` is either legacy plaintext hex (`/^[0-9a-f]{64}$/`)
//! or `safeStorage.encryptString(hex)` (see [`crate::os_crypt`]).
//!
//! The PoC never writes into the Electron profile. Its own profile gets a
//! fresh key wrapped by the OS, and the real profile is only ever READ by
//! `--probe-keystore`:
//! - Windows: DPAPI, user scope (prefix `CLDP1`).
//! - macOS: a random wrap key held in the login Keychain (generic password,
//!   service [`KEYCHAIN_SERVICE`]), the master key sealed under it with
//!   AES-256-GCM (prefix `CLKC1`). Electron's safeStorage likewise keeps its
//!   secret in the Keychain; only the item and the sealing differ.

use crate::kv_crypto::KeyStatus;
use crate::os_crypt;
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

pub const POC_WRAP_PREFIX: &[u8] = b"CLDP1";
pub const KEYCHAIN_WRAP_PREFIX: &[u8] = b"CLKC1";
/// The Keychain item (service, account) holding the macOS wrap key.
pub const KEYCHAIN_SERVICE: &str = "Cipherline Next Safe Storage";
pub const KEYCHAIN_ACCOUNT: &str = "Cipherline Next";

/// This platform's wrap prefix and form label (what `store.key` starts with).
#[cfg(target_os = "macos")]
const OS_WRAP: (&[u8], &str) = (KEYCHAIN_WRAP_PREFIX, "poc-keychain");
#[cfg(not(target_os = "macos"))]
const OS_WRAP: (&[u8], &str) = (POC_WRAP_PREFIX, "poc-dpapi");

pub struct Resolved {
    pub status: KeyStatus,
    pub key: Option<[u8; 32]>,
    /// How the key file was stored — for the probe report only.
    pub form: &'static str,
}

fn parse_hex_key(s: &str) -> Option<[u8; 32]> {
    let s = s.trim();
    if s.len() != 64 || !s.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, o) in out.iter_mut().enumerate() {
        *o = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

/// Read-only resolution of an Electron-written `store.key`.
pub fn resolve_electron_profile(user_data: &Path) -> Resolved {
    let locked = |form| Resolved { status: KeyStatus::Locked, key: None, form };
    let raw = match std::fs::read(user_data.join("store.key")) {
        Ok(r) => r,
        Err(_) => return Resolved { status: KeyStatus::Absent, key: None, form: "absent" },
    };
    if let Some(k) = std::str::from_utf8(&raw).ok().and_then(parse_hex_key) {
        return Resolved { status: KeyStatus::Ok, key: Some(k), form: "plaintext-hex" };
    }
    let Ok(local_state) = std::fs::read_to_string(user_data.join("Local State")) else {
        return locked("wrapped (no Local State)");
    };
    let Ok(osk) = os_crypt::os_crypt_key(&local_state) else { return locked("wrapped (DPAPI failed)") };
    let Ok(hex) = os_crypt::decrypt_v10(&osk, &raw) else { return locked("wrapped (v10 open failed)") };
    match std::str::from_utf8(&hex).ok().and_then(parse_hex_key) {
        Some(k) => Resolved { status: KeyStatus::Ok, key: Some(k), form: "safeStorage v10" },
        None => locked("wrapped (bad payload)"),
    }
}

/// Windows and macOS have an OS keystore; elsewhere (Linux dev runs) there is none.
pub const HAS_OS_KEYSTORE: bool = cfg!(any(windows, target_os = "macos"));

/// The PoC's own profile: load, or create on first run.
pub fn load_or_create_poc_key(user_data: &Path) -> Resolved {
    load_or_create_with(user_data, HAS_OS_KEYSTORE, os_protect, os_unprotect)
}

fn load_or_create_with(
    user_data: &Path,
    has_keystore: bool,
    protect: impl FnOnce(&[u8]) -> Result<Vec<u8>, String>,
    unprotect: impl FnOnce(&[u8]) -> Result<Zeroizing<Vec<u8>>, String>,
) -> Resolved {
    let path = user_data.join("store.key");
    let (prefix, form) = OS_WRAP;
    let locked = |form| Resolved { status: KeyStatus::Locked, key: None, form };
    match std::fs::read(&path) {
        Ok(raw) => {
            return match raw.strip_prefix(prefix).map(unprotect) {
                Some(Ok(k)) if k.len() == 32 => Resolved { status: KeyStatus::Ok, key: Some(k.as_slice().try_into().unwrap()), form },
                // Never replace a key we failed to open (that is data loss).
                _ => locked("poc (unopenable)"),
            };
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        // The file may well be there (held open, access denied): a new key would overwrite it.
        Err(_) => return locked("poc (unreadable)"),
    }
    let mut key = Zeroizing::new([0u8; 32]);
    rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, key.as_mut());
    match protect(key.as_ref()) {
        Ok(blob) => {
            let _ = std::fs::create_dir_all(user_data);
            if std::fs::write(&path, [prefix, &blob].concat()).is_err() {
                return locked("poc (write failed)");
            }
            Resolved { status: KeyStatus::Ok, key: Some(*key), form: "poc (new)" }
        }
        // A keystore that FAILED must not turn into an unprotected vault.
        Err(_) if has_keystore => locked("poc (protect failed)"),
        // No OS keystore at all (non-Windows dev run): TAG_RAW records, like Electron's keyless path.
        Err(_) => Resolved { status: KeyStatus::Ok, key: None, form: "keyless" },
    }
}

/// Replace this profile's master key (after a verified recovery). Atomic.
pub fn store_poc_key(user_data: &Path, key: &[u8; 32]) -> Result<(), String> {
    let blob = os_protect(key)?;
    crate::vault::atomic_write(&user_data.join("store.key"), &[OS_WRAP.0, &blob].concat()).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn dpapi_protect(data: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{HLOCAL, LocalFree};
    use windows::Win32::Security::Cryptography::{CryptProtectData, CRYPT_INTEGER_BLOB};
    unsafe {
        let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
        let mut out = CRYPT_INTEGER_BLOB::default();
        CryptProtectData(&input, None, None, None, None, 0, &mut out).map_err(|e| e.to_string())?;
        let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(out.pbData as *mut _)));
        Ok(v)
    }
}

#[cfg(windows)]
fn os_protect(data: &[u8]) -> Result<Vec<u8>, String> {
    dpapi_protect(data)
}

#[cfg(windows)]
fn os_unprotect(blob: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
    os_crypt::dpapi_unprotect(blob).map_err(|e| e.to_string())
}

/// macOS: seal under the Keychain wrap key, creating that key on first use.
#[cfg(target_os = "macos")]
fn os_protect(data: &[u8]) -> Result<Vec<u8>, String> {
    use security_framework::passwords::{get_generic_password, set_generic_password};
    let wrap = match get_generic_password(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT) {
        Ok(w) => Zeroizing::new(w),
        Err(_) => {
            let mut fresh = Zeroizing::new(vec![0u8; 32]);
            rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, fresh.as_mut_slice());
            set_generic_password(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, &fresh).map_err(|e| e.to_string())?;
            fresh
        }
    };
    let wrap: [u8; 32] = wrap.as_slice().try_into().map_err(|_| "keychain wrap key is not 32 bytes".to_string())?;
    let wrap = Zeroizing::new(wrap);
    Ok(os_crypt::encrypt_v10(&wrap, data))
}

/// macOS: open with the Keychain wrap key. A missing item is an error, never a
/// fresh key: the sealed master key would be unrecoverable.
#[cfg(target_os = "macos")]
fn os_unprotect(blob: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
    use security_framework::passwords::get_generic_password;
    let wrap = Zeroizing::new(get_generic_password(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT).map_err(|e| e.to_string())?);
    let wrap: [u8; 32] = wrap.as_slice().try_into().map_err(|_| "keychain wrap key is not 32 bytes".to_string())?;
    let wrap = Zeroizing::new(wrap);
    os_crypt::decrypt_v10(&wrap, blob).map_err(|e| e.to_string())
}

/// No OS keystore here (Linux dev runs): the keyless path.
#[cfg(not(any(windows, target_os = "macos")))]
fn os_protect(_data: &[u8]) -> Result<Vec<u8>, String> {
    Err("no OS keystore".into())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn os_unprotect(_blob: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
    Err("no OS keystore".into())
}

/// Electron's `app.getPath('userData')` for `app.setName(name)`:
/// `%APPDATA%\<name>` on Windows, `~/Library/Application Support/<name>` on macOS.
#[cfg(not(target_os = "macos"))]
pub fn roaming_dir(name: &str) -> PathBuf {
    std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir).join(name)
}

#[cfg(target_os = "macos")]
pub fn roaming_dir(name: &str) -> PathBuf {
    std::env::var_os("HOME")
        .map(|h| PathBuf::from(h).join("Library/Application Support"))
        .unwrap_or_else(std::env::temp_dir)
        .join(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_key_rule_matches_storage_ts() {
        assert!(parse_hex_key(&"ab".repeat(32)).is_some());
        assert!(parse_hex_key(&format!("{}\n", "0f".repeat(32))).is_some()); // .trim() like storage.ts
        assert!(parse_hex_key(&"AB".repeat(32)).is_none()); // uppercase rejected by the TS regex
        assert!(parse_hex_key(&"ab".repeat(31)).is_none());
    }

    fn fresh(n: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cl-keystore-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn fail_p(_: &[u8]) -> Result<Vec<u8>, String> {
        Err("CryptProtectData failed".into())
    }
    fn fail_u(_: &[u8]) -> Result<Zeroizing<Vec<u8>>, String> {
        Err("CryptUnprotectData failed".into())
    }

    #[test]
    fn a_failing_keystore_is_locked_never_keyless() {
        let d = fresh("protect");
        let r = load_or_create_with(&d, true, fail_p, fail_u);
        assert_eq!((r.status, r.key), (KeyStatus::Locked, None));
        assert!(!d.join("store.key").exists());
        // With no keystore at all the dev path stays keyless.
        let r = load_or_create_with(&d, false, fail_p, fail_u);
        assert_eq!((r.status, r.key, r.form), (KeyStatus::Ok, None, "keyless"));
    }

    #[test]
    fn an_unopenable_or_unreadable_key_file_is_locked_and_kept() {
        let d = fresh("unprotect");
        let stored = [OS_WRAP.0, b"blob"].concat();
        std::fs::write(d.join("store.key"), &stored).unwrap();
        let r = load_or_create_with(&d, true, |_| panic!("must not mint a key"), fail_u);
        assert_eq!((r.status, r.key), (KeyStatus::Locked, None));
        assert_eq!(std::fs::read(d.join("store.key")).unwrap(), stored);
        // A read error other than "not there".
        let d = fresh("unreadable");
        std::fs::create_dir_all(d.join("store.key")).unwrap();
        let r = load_or_create_with(&d, true, |_| panic!("must not mint a key"), fail_u);
        assert_eq!((r.status, r.key), (KeyStatus::Locked, None));
    }

    #[test]
    fn a_new_key_is_wrapped_and_reopens() {
        let d = fresh("roundtrip");
        let r = load_or_create_with(&d, true, |k| Ok(k.to_vec()), fail_u);
        let again = load_or_create_with(&d, true, fail_p, |b| Ok(Zeroizing::new(b.to_vec())));
        assert_eq!((again.status, again.key), (KeyStatus::Ok, r.key));
        assert!(r.key.is_some());
    }

    #[test]
    fn electron_profile_plaintext_and_absent() {
        let dir = std::env::temp_dir().join(format!("cl-host-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(resolve_electron_profile(&dir).status, KeyStatus::Absent);
        std::fs::write(dir.join("store.key"), "11".repeat(32)).unwrap();
        let r = resolve_electron_profile(&dir);
        assert_eq!((r.status, r.key), (KeyStatus::Ok, Some([0x11; 32])));
        std::fs::write(dir.join("store.key"), b"v10garbage").unwrap();
        assert_eq!(resolve_electron_profile(&dir).status, KeyStatus::Locked);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
