//! Reads what Electron's `safeStorage.encryptString` wrote on Windows, so an
//! existing install's `store.key` opens in the Rust host without re-pairing.
//!
//! Chromium OSCrypt (Windows):
//! - `<userData>\Local State` → `os_crypt.encrypted_key` = base64(`"DPAPI"` ||
//!   CryptProtectData(32-byte AES key)), user scope.
//! - A wrapped string = `"v10"` || nonce(12) || AES-256-GCM(ct || tag), no AAD.
//!
//! The AES half is platform-neutral and unit-tested here; the DPAPI half is
//! `cfg(windows)` and only verifiable on the Windows test PC
//! (`cipherline-next --probe-keystore`).

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use zeroize::Zeroizing;

pub const V10: &[u8] = b"v10";
pub const DPAPI_PREFIX: &[u8] = b"DPAPI";

#[derive(Debug, thiserror::Error)]
pub enum OsCryptError {
    #[error("Local State has no os_crypt.encrypted_key")]
    NoKey,
    #[error("os_crypt.encrypted_key is not DPAPI-prefixed base64")]
    BadKeyEncoding,
    #[error("DPAPI unprotect failed: {0}")]
    Dpapi(String),
    #[error("not a v10 blob")]
    NotV10,
    #[error("AES-GCM open failed")]
    Decrypt,
    #[error("DPAPI is only available on Windows")]
    Unsupported,
}

/// Extracts the DPAPI blob from a `Local State` JSON document.
pub fn dpapi_blob_from_local_state(local_state_json: &str) -> Result<Vec<u8>, OsCryptError> {
    let v: serde_json::Value = serde_json::from_str(local_state_json).map_err(|_| OsCryptError::NoKey)?;
    let b64 = v["os_crypt"]["encrypted_key"].as_str().ok_or(OsCryptError::NoKey)?;
    let raw = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|_| OsCryptError::BadKeyEncoding)?;
    raw.strip_prefix(DPAPI_PREFIX).map(<[u8]>::to_vec).ok_or(OsCryptError::BadKeyEncoding)
}

/// Opens a `v10` blob under the OSCrypt key.
pub fn decrypt_v10(os_crypt_key: &[u8; 32], blob: &[u8]) -> Result<Zeroizing<Vec<u8>>, OsCryptError> {
    let rest = blob.strip_prefix(V10).ok_or(OsCryptError::NotV10)?;
    if rest.len() < 12 + 16 {
        return Err(OsCryptError::Decrypt);
    }
    let cipher = Aes256Gcm::new_from_slice(os_crypt_key).map_err(|_| OsCryptError::Decrypt)?;
    cipher
        .decrypt(Nonce::from_slice(&rest[..12]), &rest[12..])
        .map(Zeroizing::new)
        .map_err(|_| OsCryptError::Decrypt)
}

/// Produces a `v10` blob (what `safeStorage.encryptString` would write).
pub fn encrypt_v10(os_crypt_key: &[u8; 32], plaintext: &[u8]) -> Vec<u8> {
    use rand_core::{OsRng, RngCore};
    let mut nonce = [0u8; 12];
    OsRng.fill_bytes(&mut nonce);
    let ct = Aes256Gcm::new_from_slice(os_crypt_key)
        .expect("32-byte key")
        .encrypt(Nonce::from_slice(&nonce), plaintext)
        .expect("aes-gcm encrypt");
    [V10, &nonce, &ct].concat()
}

#[cfg(windows)]
pub fn dpapi_unprotect(blob: &[u8]) -> Result<Zeroizing<Vec<u8>>, OsCryptError> {
    use windows::Win32::Foundation::{HLOCAL, LocalFree};
    use windows::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB};
    unsafe {
        let input = CRYPT_INTEGER_BLOB { cbData: blob.len() as u32, pbData: blob.as_ptr() as *mut u8 };
        let mut out = CRYPT_INTEGER_BLOB::default();
        CryptUnprotectData(&input, None, None, None, None, 0, &mut out)
            .map_err(|e| OsCryptError::Dpapi(e.to_string()))?;
        let bytes = Zeroizing::new(std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec());
        std::ptr::write_bytes(out.pbData, 0, out.cbData as usize);
        let _ = LocalFree(Some(HLOCAL(out.pbData as *mut _)));
        Ok(bytes)
    }
}

#[cfg(not(windows))]
pub fn dpapi_unprotect(_blob: &[u8]) -> Result<Zeroizing<Vec<u8>>, OsCryptError> {
    Err(OsCryptError::Unsupported)
}

/// Full path: `Local State` JSON → OSCrypt AES key (via DPAPI).
pub fn os_crypt_key(local_state_json: &str) -> Result<Zeroizing<[u8; 32]>, OsCryptError> {
    let key = dpapi_unprotect(&dpapi_blob_from_local_state(local_state_json)?)?;
    let arr: [u8; 32] = key.as_slice().try_into().map_err(|_| OsCryptError::BadKeyEncoding)?;
    Ok(Zeroizing::new(arr))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v10_roundtrip_and_tamper() {
        let k = [9u8; 32];
        let blob = encrypt_v10(&k, b"deadbeef");
        assert_eq!(&blob[..3], b"v10");
        assert_eq!(decrypt_v10(&k, &blob).unwrap().as_slice(), b"deadbeef");
        let mut bad = blob.clone();
        *bad.last_mut().unwrap() ^= 1;
        assert!(decrypt_v10(&k, &bad).is_err());
        assert!(decrypt_v10(&[8u8; 32], &blob).is_err());
    }

    #[test]
    fn local_state_parse() {
        let b64 = base64::engine::general_purpose::STANDARD.encode([b"DPAPI".as_slice(), &[1, 2, 3]].concat());
        let json = format!(r#"{{"os_crypt":{{"encrypted_key":"{b64}"}},"other":1}}"#);
        assert_eq!(dpapi_blob_from_local_state(&json).unwrap(), vec![1, 2, 3]);
        assert!(dpapi_blob_from_local_state("{}").is_err());
    }
}
