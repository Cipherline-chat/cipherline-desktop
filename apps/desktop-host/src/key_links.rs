//! History links and invite key copies: port of `electron/key-links.ts` (the locked forms of a channel key the
//! server stores for the key fast paths; docs/plans/invite-keys-pilot.md). Same standard parts as Electron:
//! HKDF-SHA256 derives a wrapping key, AES-256-GCM locks. The bytes are the contract with Electron and the
//! phone core: the fixed vectors in the tests below are the SAME literals as `key-links.test.ts`.
//!
//! History link (stored on version n+1, opens version n):
//!   wrap = HKDF-SHA256(ikm = K(n+1), salt = "", info = "cipherline/history-link/v1/<channelId>/<n>", 32)
//!   aad  = "cipherline/history-link/v1|<channelId>|<n>|<fingerprint of K(n)>"
//!   link = base64(nonce(12) || AES-256-GCM(wrap, nonce, K(n), aad))   (80 characters)
//! Invite copy (newest key of a channel):
//!   wrap = HKDF-SHA256(ikm = secret(32), salt = "<invite code>", info = "cipherline/invite-key/v1", 32)
//!   aad  = "cipherline/invite-copy/v1|<code>|<channelId>|<epoch>|<fingerprint of K>"
//!
//! The fingerprint (SHA-256 of the key, base64) is bound in as associated data AND checked against the server's
//! arbitrated fingerprint before anything is installed, so a wrong, stale or swapped item can only fail to open.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::{GeneralPurpose, GeneralPurposeConfig, STANDARD as B64};
use base64::{alphabet, Engine};
use hkdf::Hkdf;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

const KEY_BYTES: usize = 32;
const NONCE_BYTES: usize = 12;
const TAG_BYTES: usize = 16;
pub const LOCKED_B64_LENGTH: usize = 80;
const MAX_EPOCH: i64 = 1_000_000;

/// Node's `Buffer.from(s, 'base64url')` accepts non-canonical trailing bits; so do we.
const URL_LENIENT: GeneralPurpose = GeneralPurpose::new(&alphabet::URL_SAFE, GeneralPurposeConfig::new().with_decode_allow_trailing_bits(true).with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent));

pub fn fingerprint_of_key(key: &[u8]) -> String {
    B64.encode(Sha256::digest(key))
}

pub(crate) fn valid_channel(c: &str) -> bool {
    crate::channels::is_valid_channel_id(c)
}
/// key-links.ts `assertEpoch` and main.ts `kfpEpoch`: 1..=1_000_000.
pub fn valid_epoch(e: i64) -> bool {
    (1..=MAX_EPOCH).contains(&e)
}
pub(crate) fn valid_code(c: &str) -> bool {
    (4..=64).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(crate) fn lock(wrap: &[u8; 32], plaintext: &[u8], aad: &str, nonce: [u8; NONCE_BYTES]) -> String {
    let ct = Aes256Gcm::new_from_slice(wrap)
        .unwrap()
        .encrypt(Nonce::from_slice(&nonce), Payload { msg: plaintext, aad: aad.as_bytes() })
        .expect("AES-GCM encrypt of 32 bytes cannot fail");
    let mut out = Vec::with_capacity(NONCE_BYTES + ct.len());
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ct); // ciphertext || tag, the layout Node writes
    B64.encode(out)
}

/// None when the bytes do not open (wrong key, tampered, wrong binding) or the result is not the expected key.
pub(crate) fn unlock(wrap: &[u8; 32], locked_b64: &str, aad: &str, expected_fp: &str) -> Option<Zeroizing<[u8; 32]>> {
    let key = unlock_raw(wrap, locked_b64, aad)?;
    (fingerprint_of_key(key.as_ref()) == expected_fp).then_some(key)
}

/// Like `unlock` but with no fingerprint to compare (GCM and the AAD binding are the whole check). For plaintexts
/// that have no registered fingerprint, such as an invite's secret.
pub(crate) fn unlock_raw(wrap: &[u8; 32], locked_b64: &str, aad: &str) -> Option<Zeroizing<[u8; 32]>> {
    if locked_b64.len() != LOCKED_B64_LENGTH {
        return None;
    }
    // Node's decoder takes the URL-safe alphabet too; a string it would shorten fails the length check below.
    let normalized: String = locked_b64.chars().map(|c| match c { '-' => '+', '_' => '/', c => c }).collect();
    let raw = B64.decode(normalized).ok()?;
    if raw.len() != NONCE_BYTES + KEY_BYTES + TAG_BYTES {
        return None;
    }
    let pt = Aes256Gcm::new_from_slice(wrap).ok()?.decrypt(Nonce::from_slice(&raw[..NONCE_BYTES]), Payload { msg: &raw[NONCE_BYTES..], aad: aad.as_bytes() }).ok()?;
    let key: [u8; 32] = pt.try_into().ok()?;
    Some(Zeroizing::new(key))
}

pub(crate) fn hkdf32(ikm: &[u8], salt: &[u8], info: &str) -> Zeroizing<[u8; 32]> {
    let mut out = Zeroizing::new([0u8; 32]);
    Hkdf::<Sha256>::new(Some(salt), ikm).expand(info.as_bytes(), out.as_mut()).expect("32 bytes is a valid HKDF length");
    out
}

// ── history links ────────────────────────────────────────────────────────────

fn history_wrap(newer: &[u8; 32], channel: &str, older_epoch: i64) -> Zeroizing<[u8; 32]> {
    hkdf32(newer, &[], &format!("cipherline/history-link/v1/{}/{older_epoch}", channel.to_lowercase()))
}
fn history_aad(channel: &str, older_epoch: i64, older_fp: &str) -> String {
    format!("cipherline/history-link/v1|{}|{older_epoch}|{older_fp}", channel.to_lowercase())
}

/// The link stored on version `older_epoch + 1` that opens `older_epoch`. Err = bad arguments (Electron throws).
pub fn make_history_link(channel: &str, older_epoch: i64, older: &[u8; 32], newer: &[u8; 32], nonce: Option<[u8; NONCE_BYTES]>) -> Result<String, String> {
    if !valid_channel(channel) || !valid_epoch(older_epoch) {
        return Err("bad channel id or epoch".into());
    }
    let wrap = history_wrap(newer, channel, older_epoch);
    Ok(lock(&wrap, older, &history_aad(channel, older_epoch, &fingerprint_of_key(older)), nonce.unwrap_or_else(random_nonce)))
}

/// Open a link with the newer key; the result must match the server's fingerprint for `older_epoch`.
pub fn open_history_link(channel: &str, older_epoch: i64, newer: &[u8; 32], link_b64: &str, older_fp_b64: &str) -> Option<Zeroizing<[u8; 32]>> {
    if !valid_channel(channel) || !valid_epoch(older_epoch) || older_fp_b64.len() != 44 {
        return None;
    }
    unlock(&history_wrap(newer, channel, older_epoch), link_b64, &history_aad(channel, older_epoch, older_fp_b64), older_fp_b64)
}

// ── invite copies ────────────────────────────────────────────────────────────

fn invite_wrap(secret_b64url: &str, code: &str) -> Option<Zeroizing<[u8; 32]>> {
    if secret_b64url.len() != 43 || !secret_b64url.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') || !valid_code(code) {
        return None;
    }
    let secret = Zeroizing::new(URL_LENIENT.decode(secret_b64url).ok()?);
    if secret.len() != KEY_BYTES {
        return None;
    }
    Some(hkdf32(&secret, code.as_bytes(), "cipherline/invite-key/v1"))
}
fn invite_aad(code: &str, channel: &str, epoch: i64, fp: &str) -> String {
    format!("cipherline/invite-copy/v1|{code}|{}|{epoch}|{fp}", channel.to_lowercase())
}

pub fn make_invite_copy(secret_b64url: &str, code: &str, channel: &str, epoch: i64, key: &[u8; 32], nonce: Option<[u8; NONCE_BYTES]>) -> Result<String, String> {
    if !valid_channel(channel) || !valid_epoch(epoch) {
        return Err("bad channel id or epoch".into());
    }
    let wrap = invite_wrap(secret_b64url, code).ok_or("bad invite secret or code")?;
    Ok(lock(&wrap, key, &invite_aad(code, channel, epoch, &fingerprint_of_key(key)), nonce.unwrap_or_else(random_nonce)))
}

pub fn open_invite_copy(secret_b64url: &str, code: &str, channel: &str, epoch: i64, copy_b64: &str, fp_b64: &str) -> Option<Zeroizing<[u8; 32]>> {
    if !valid_channel(channel) || !valid_epoch(epoch) || fp_b64.len() != 44 {
        return None;
    }
    let wrap = invite_wrap(secret_b64url, code)?;
    unlock(&wrap, copy_b64, &invite_aad(code, channel, epoch, fp_b64), fp_b64)
}

pub(crate) fn random_nonce() -> [u8; NONCE_BYTES] {
    use rand_core::{OsRng, RngCore};
    let mut n = [0u8; NONCE_BYTES];
    OsRng.fill_bytes(&mut n);
    n
}

#[cfg(test)]
mod tests {
    use super::*;

    const K1: [u8; 32] = [0x11; 32];
    const K2: [u8; 32] = [0x22; 32];
    const N: [u8; 12] = [0x07; 12];
    const CH: &str = "0b4f5c1e-8d2a-4c3b-9e7f-1a2b3c4d5e6f";
    const SECRET: &str = "MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM";
    const CODE: &str = "zKKaUldlWXo";
    // The SAME literals as apps/desktop/electron/key-links.test.ts (Electron produced them).
    const FP1: &str = "AtRJox+7JnyPNS6ZaKeePl/JXBu+qlAv1kVOveWkvtw=";
    const FP2: &str = "n3LqDPSVNuPGbHh/cFGG35pDeAg3U66VNtZbOtf83cQ=";
    const LINK_1_UNDER_2: &str = "BwcHBwcHBwcHBwcHvxWeKkwWSFaDs6csZLnra3NOxKyaWeodbMZ2U7La+wVhfw3XAe3/r4rf1JG5d95b";
    const COPY_2: &str = "BwcHBwcHBwcHBwcHHL1cxrunz1nb9G5bOEyOg6IzUrI94p7WA0y5dYE55fzYusev3/Hd8nc303utY2dA";

    #[test]
    fn golden_vectors_match_electron() {
        assert_eq!(fingerprint_of_key(&K1), FP1);
        assert_eq!(fingerprint_of_key(&K2), FP2);
        assert_eq!(make_history_link(CH, 1, &K1, &K2, Some(N)).unwrap(), LINK_1_UNDER_2);
        assert_eq!(*open_history_link(CH, 1, &K2, LINK_1_UNDER_2, FP1).unwrap(), K1);
        assert_eq!(make_invite_copy(SECRET, CODE, CH, 2, &K2, Some(N)).unwrap(), COPY_2);
        assert_eq!(*open_invite_copy(SECRET, CODE, CH, 2, COPY_2, FP2).unwrap(), K2);
    }

    #[test]
    fn upper_case_channel_ids_bind_as_lower_case() {
        let up = CH.to_uppercase();
        assert_eq!(make_history_link(&up, 1, &K1, &K2, Some(N)).unwrap(), LINK_1_UNDER_2);
        assert_eq!(make_invite_copy(SECRET, CODE, &up, 2, &K2, Some(N)).unwrap(), COPY_2);
    }

    #[test]
    fn fresh_nonce_and_eighty_characters() {
        let a = make_history_link(CH, 4, &K1, &K2, None).unwrap();
        assert_ne!(a, make_history_link(CH, 4, &K1, &K2, None).unwrap());
        assert_eq!(a.len(), 80);
        assert_eq!(make_invite_copy(SECRET, CODE, CH, 5, &K2, None).unwrap().len(), 80);
    }

    #[test]
    fn nothing_wrong_ever_opens() {
        let link = make_history_link(CH, 4, &K1, &K2, None).unwrap();
        let copy = make_invite_copy(SECRET, CODE, CH, 5, &K2, None).unwrap();
        let other = [0x44u8; 32];
        assert!(open_history_link(CH, 4, &other, &link, FP1).is_none(), "wrong newer key");
        assert!(open_history_link("0b4f5c1e-8d2a-4c3b-9e7f-1a2b3c4d5e60", 4, &K2, &link, FP1).is_none(), "wrong channel");
        assert!(open_history_link(CH, 3, &K2, &link, FP1).is_none(), "wrong version");
        assert!(open_history_link(CH, 4, &K2, &link, FP2).is_none(), "wrong fingerprint");
        assert!(open_history_link(CH, 4, &K2, &link, "short").is_none());
        assert!(open_history_link(CH, 4, &K2, &link[..79], FP1).is_none(), "truncated");
        assert!(open_history_link(CH, 4, &K2, &format!("{link}A"), FP1).is_none(), "extended");
        // one flipped character anywhere
        for i in [0usize, 20, 40, 79] {
            let mut b = link.clone().into_bytes();
            b[i] = if b[i] == b'A' { b'B' } else { b'A' };
            assert!(open_history_link(CH, 4, &K2, std::str::from_utf8(&b).unwrap(), FP1).is_none(), "flip {i}");
        }
        assert!(open_invite_copy("N".repeat(43).as_str(), CODE, CH, 5, &copy, FP2).is_none(), "wrong secret");
        assert!(open_invite_copy(SECRET, "otherCode", CH, 5, &copy, FP2).is_none(), "wrong code");
        assert!(open_invite_copy(SECRET, CODE, CH, 6, &copy, FP2).is_none(), "wrong epoch");
        assert!(open_invite_copy(SECRET, CODE, CH, 5, &copy, FP1).is_none(), "wrong fingerprint");
        assert!(open_invite_copy("short", CODE, CH, 5, &copy, FP2).is_none(), "bad secret shape");
        assert!(open_invite_copy(SECRET, "abc", CH, 5, &copy, FP2).is_none(), "bad code shape");
        // positive controls
        assert_eq!(*open_history_link(CH, 4, &K2, &link, FP1).unwrap(), K1);
        assert_eq!(*open_invite_copy(SECRET, CODE, CH, 5, &copy, FP2).unwrap(), K2);
    }

    #[test]
    fn bad_arguments_are_refused_like_electron_throws() {
        assert!(make_history_link("not-a-uuid", 1, &K1, &K2, None).is_err());
        assert!(make_history_link(CH, 0, &K1, &K2, None).is_err());
        assert!(make_history_link(CH, 1_000_001, &K1, &K2, None).is_err());
        assert!(make_invite_copy("short", CODE, CH, 1, &K2, None).is_err());
        assert!(make_invite_copy(SECRET, "ab", CH, 1, &K2, None).is_err());
        assert!(!valid_epoch(0) && valid_epoch(1) && valid_epoch(1_000_000) && !valid_epoch(1_000_001));
    }
}
