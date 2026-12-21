//! Staging lock: port of Electron's `electron/staging-lock.ts`.
//!
//! A password gate on pre-release access. A packaged staging build shows a
//! full-screen unlock screen before anything else in the page mounts, until this
//! device has passed the check once. Cipherline Next is pre-release software on the
//! staging feed, so a packaged Next build is a staging build.
//!
//! A DETERRENT, not a security boundary (same standing as client attestation): the
//! check runs locally in an open-source binary. The password is never logged, stored
//! or sent; only the shipped scrypt verifier's fingerprint is remembered, so rotating
//! the password re-asks every device. Repeated failures back off (5 free, then 30 s
//! doubling to 15 min).
//!
//! `tests/fixtures/staging_lock.json` holds Electron's own answers (`tools/staging-lock-fixture.mjs`).

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;

#[derive(Debug, Clone)]
pub struct ScryptVerifier {
    pub n: u32,
    pub r: u32,
    pub p: u32,
    pub len: usize,
    pub salt: &'static str,
    pub hash: &'static str,
}

/// The shipped verifier (electron/staging-lock.ts STAGING_VERIFIER).
pub const STAGING_VERIFIER: ScryptVerifier = ScryptVerifier {
    n: 32768,
    r: 8,
    p: 1,
    len: 32,
    salt: "84b5ce4cf340552875b8359c88cb9f44",
    hash: "20a5898347f7e52361a334b6a235a28cfca52433acbaa9a9287d059dc8cb1346",
};

pub const MAX_PASSWORD_LENGTH: usize = 256;
pub const FREE_ATTEMPTS: u32 = 5;
pub const BASE_DELAY_MS: u64 = 30_000;
pub const MAX_DELAY_MS: u64 = 15 * 60_000;
pub const UNLOCK_MARKER_VERSION: u64 = 2;
pub const UNLOCK_MARKER_MAX_CHARS: usize = 512;
/// Vault key of the remembered unlock (not in the page's readable keys).
pub const STAGING_UNLOCK_STORE_KEY: &str = "staging_unlock";

fn hex(s: &str) -> Option<Vec<u8>> {
    if s.is_empty() || !s.len().is_multiple_of(2) || !s.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}

/// `isAcceptablePasswordInput`: a string of at most 256 UTF-16 units.
pub fn is_acceptable_input(pw: &Value) -> bool {
    pw.as_str().is_some_and(|s| s.encode_utf16().count() <= MAX_PASSWORD_LENGTH)
}

/// `verifyPassword`: scrypt over the NFKC form, constant-time compare.
pub fn verify_password(pw: &Value, v: &ScryptVerifier) -> bool {
    let Some(pw) = pw.as_str().filter(|s| !s.is_empty() && s.encode_utf16().count() <= MAX_PASSWORD_LENGTH) else { return false };
    let (Some(salt), Some(expected)) = (hex(v.salt), hex(v.hash)) else { return false };
    if expected.len() != v.len || !v.n.is_power_of_two() {
        return false;
    }
    let Ok(params) = scrypt::Params::new(v.n.trailing_zeros() as u8, v.r, v.p, v.len) else { return false };
    let norm: String = pw.nfkc().collect();
    let mut derived = zeroize::Zeroizing::new(vec![0u8; v.len]);
    if scrypt::scrypt(norm.as_bytes(), &salt, &params, &mut derived).is_err() {
        return false;
    }
    derived.len() == expected.len() && derived.iter().zip(&expected).fold(0u8, |a, (x, y)| a | (x ^ y)) == 0
}

/// `delayAfterFailures`: none for the first 4 failures, then 30 s doubling, capped at 15 min.
pub fn delay_after_failures(failures: u32) -> u64 {
    if failures < FREE_ATTEMPTS {
        return 0;
    }
    let steps = (failures - FREE_ATTEMPTS).min(20);
    MAX_DELAY_MS.min(BASE_DELAY_MS.saturating_mul(1u64 << steps))
}

#[derive(Default)]
pub struct AttemptLimiter {
    failures: u32,
    locked_until: u64,
}
impl AttemptLimiter {
    pub fn retry_after_ms(&self, now: u64) -> u64 {
        self.locked_until.saturating_sub(now)
    }
    pub fn record_failure(&mut self, now: u64) {
        self.failures += 1;
        let d = delay_after_failures(self.failures);
        if d > 0 {
            self.locked_until = now + d;
        }
    }
    pub fn record_success(&mut self) {
        self.failures = 0;
        self.locked_until = 0;
    }
}

pub fn verifier_fingerprint(v: &ScryptVerifier) -> String {
    let d = Sha256::digest(format!("cipherline-staging-verifier/v1|scrypt|{}|{}|{}|{}|{}|{}", v.n, v.r, v.p, v.len, v.salt, v.hash).as_bytes());
    d.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn serialize_unlock_marker(v: &ScryptVerifier, now_ms: u64) -> String {
    json!({ "v": UNLOCK_MARKER_VERSION, "verifier": verifier_fingerprint(v), "unlockedAt": now_ms }).to_string()
}

/// `isValidUnlockMarker`: version 2, a positive unlockedAt, and THIS verifier's fingerprint.
pub fn is_valid_unlock_marker(raw: Option<&str>, v: &ScryptVerifier) -> bool {
    let Some(raw) = raw.filter(|r| !r.is_empty() && r.encode_utf16().count() <= UNLOCK_MARKER_MAX_CHARS) else { return false };
    let Ok(o) = serde_json::from_str::<Value>(raw) else { return false };
    if !o.is_object() || o["v"].as_f64() != Some(UNLOCK_MARKER_VERSION as f64) {
        return false;
    }
    if !o["unlockedAt"].as_f64().is_some_and(|t| t.is_finite() && t > 0.0) {
        return false;
    }
    let Some(fp) = o["verifier"].as_str().filter(|f| f.len() == 64 && f.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))) else { return false };
    let want = verifier_fingerprint(v);
    fp.bytes().zip(want.bytes()).fold(0u8, |a, (x, y)| a | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn leak(s: &str) -> &'static str {
        Box::leak(s.to_owned().into_boxed_str())
    }
    fn verifier_of(v: &Value) -> ScryptVerifier {
        ScryptVerifier {
            n: v["N"].as_u64().unwrap() as u32,
            r: v["r"].as_u64().unwrap() as u32,
            p: v["p"].as_u64().unwrap() as u32,
            len: v["len"].as_u64().unwrap() as usize,
            salt: leak(v["salt"].as_str().unwrap()),
            hash: leak(v["hash"].as_str().unwrap()),
        }
    }

    #[test]
    fn matches_electron_staging_lock() {
        let f: Value = serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/staging_lock.json")).unwrap()).unwrap();
        let tv = verifier_of(&f["testVerifier"]);
        for c in f["verify"].as_array().unwrap() {
            assert_eq!(verify_password(&c["pw"], &tv), c["ok"].as_bool().unwrap(), "verify {:?}", c["pw"]);
        }
        let sv = verifier_of(&f["stagingVerifier"]);
        assert_eq!(sv.salt, STAGING_VERIFIER.salt);
        assert_eq!(sv.hash, STAGING_VERIFIER.hash);
        assert_eq!((sv.n, sv.r, sv.p, sv.len), (STAGING_VERIFIER.n, STAGING_VERIFIER.r, STAGING_VERIFIER.p, STAGING_VERIFIER.len));
        for fp in f["fingerprints"].as_array().unwrap() {
            assert_eq!(verifier_fingerprint(&verifier_of(&fp["v"])), fp["fp"].as_str().unwrap());
        }
        for m in f["markers"].as_array().unwrap() {
            assert_eq!(is_valid_unlock_marker(m["m"].as_str(), &STAGING_VERIFIER), m["ok"].as_bool().unwrap(), "marker {:?}", m["m"]);
        }
        assert!(is_valid_unlock_marker(Some(&serialize_unlock_marker(&STAGING_VERIFIER, 7)), &STAGING_VERIFIER));
        for (i, d) in f["delays"].as_array().unwrap().iter().enumerate() {
            assert_eq!(delay_after_failures(i as u32), d.as_u64().unwrap(), "delay after {i}");
        }
        let mut l = AttemptLimiter::default();
        for _ in 0..4 {
            l.record_failure(1000);
        }
        assert_eq!(l.retry_after_ms(1000), 0);
        l.record_failure(1000);
        assert_eq!(l.retry_after_ms(1000), 30_000);
        l.record_success();
        assert_eq!(l.retry_after_ms(1000), 0);
    }
}
