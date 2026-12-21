//! Official-client attestation token: Electron's `attest:sign` (`electron/main.ts`),
//! checked by `apps/api/src/common/attestation.util.ts`.
//!
//! `base64("<unixSeconds>:<hex HMAC-SHA256(secret, unixSeconds)>")`. Deterrence only:
//! the secret ships in the binary, and the server enforces every entitlement anyway.

use base64::Engine;
use hmac::{Hmac, Mac};
use sha2::Sha256;

pub fn token(secret: &str, unix_s: u64) -> String {
    let ts = unix_s.to_string();
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC takes any key length");
    mac.update(ts.as_bytes());
    let sig: String = mac.finalize().into_bytes().iter().map(|b| format!("{b:02x}")).collect();
    base64::engine::general_purpose::STANDARD.encode(format!("{ts}:{sig}"))
}

/// The signing secret: CI compiles `CLIENT_ATTEST_SECRET` in (Electron bakes it into package.json); the env var overrides
/// it, as in Electron. Empty in dev / forks.
pub fn secret() -> String {
    std::env::var("CLIENT_ATTEST_SECRET").ok().filter(|v| !v.is_empty()).or(option_env!("CLIENT_ATTEST_SECRET").map(str::to_owned)).unwrap_or_default()
}

/// A token for right now, or None when this build has no secret.
pub fn current_token() -> Option<String> {
    let s = secret();
    if s.is_empty() {
        return None;
    }
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    Some(token(&s, now))
}

#[cfg(test)]
mod tests {
    #[test]
    fn matches_node_createhmac() {
        // node: createHmac('sha256','test-secret').update('1795100000').digest('hex'), then base64("ts:sig")
        assert_eq!(
            super::token("test-secret", 1_795_100_000),
            "MTc5NTEwMDAwMDpmMjU5ZGQ5YTg1ZDc0MzI0MDRmMzI0MmMwMzc1N2Q5NmE2NWE1Y2QzYTEwOWU5MWYxODhhZTkwZWQyMDI1OWFi"
        );
        assert_ne!(super::token("other", 1_795_100_000), super::token("test-secret", 1_795_100_000));
    }
}
