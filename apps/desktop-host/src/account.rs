//! Account-level signatures and helpers, ported from `device-approval-keys.ts`,
//! `device-approval-sign-gate.ts`, `pow-challenge.ts` and the `crypto:*` /
//! `pow:solve` handlers in `main.ts`. Message strings are byte-identical (the
//! API verifies them).
//!
//! SECURITY: the approval signers and the recovery-key reveal are NOT reachable
//! through `Engine::call` (the renderer's allow-list). Only the Rust shell
//! calls them, after a native confirm dialog the page cannot click — the same
//! guarantee Electron's main-process gate gives.

use crate::identity;
use crate::vault::Vault;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use hkdf::Hkdf;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub const RECOVERY_APPROVAL_INFO: &str = "cl-device-approval-recovery:v1";
pub const POW_MAX_ITER: u64 = 80_000_000;
pub const VAULT_CANARY: (&str, &str) = ("__canary__", "cipherline-keycheck-v1");

pub fn is_id(v: &str) -> bool {
    (1..=64).contains(&v.len()) && v.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}
pub fn is_key_b64(v: &str) -> bool {
    v.len() == 44 && v.ends_with('=') && v[..43].bytes().all(|c| c.is_ascii_alphanumeric() || c == b'+' || c == b'/')
}
pub fn is_ts(v: i64) -> bool {
    v > 0 && v <= 9_007_199_254_740_991
}

pub fn approval_decision_message(user: &str, approver: &str, pending: &str, pending_key: &str, decision: &str, ts: i64) -> String {
    format!("cipherline-device-approve:v1:{user}:{approver}:{pending}:{pending_key}:{decision}:{ts}")
}
pub fn recovery_proof_message(user: &str, pending: &str, pending_key: &str, recovery_pub: &str, ts: i64) -> String {
    format!("cipherline-device-recovery-approve:v1:{user}:{pending}:{pending_key}:{recovery_pub}:{ts}")
}
pub fn recovery_commit_message(user: &str, device: &str, recovery_pub: &str, ts: i64) -> String {
    format!("cipherline-device-recovery-commit:v1:{user}:{device}:{recovery_pub}:{ts}")
}
pub fn link_approve_message(user: &str, approver: &str, link_id: &str, new_key: Option<&str>, ts: i64) -> String {
    format!("cipherline-link-approve:v1:{user}:{approver}:{link_id}:{}:{ts}", new_key.unwrap_or("-"))
}

/// The recovery-approval keypair: Ed25519 seeded by HKDF(master, "cl-device-approval-recovery:v1").
pub fn recovery_keypair(master: &[u8; 32]) -> ed25519_dalek::SigningKey {
    let mut seed = Zeroizing::new([0u8; 32]);
    Hkdf::<Sha256>::new(Some(&[]), master).expand(RECOVERY_APPROVAL_INFO.as_bytes(), seed.as_mut()).expect("32");
    ed25519_dalek::SigningKey::from_bytes(&seed)
}
pub fn recovery_keypair_from_b64(typed: &str) -> Option<ed25519_dalek::SigningKey> {
    let raw = Zeroizing::new(B64.decode(typed.trim()).ok()?);
    let k: [u8; 32] = raw.as_slice().try_into().ok()?;
    Some(recovery_keypair(&k))
}
fn pub_b64(k: &ed25519_dalek::SigningKey) -> String {
    B64.encode(k.verifying_key().as_bytes())
}
fn sign_b64(k: &ed25519_dalek::SigningKey, msg: &str) -> String {
    use ed25519_dalek::Signer;
    B64.encode(k.sign(msg.as_bytes()).to_bytes())
}

/// `crypto:recovery-commitment` — on THIS device: the recovery public key, signed by the identity.
pub fn recovery_commitment(v: &mut Vault, master: Option<&[u8; 32]>, user: &str, device: &str, ts: i64, now_ms: i64) -> Option<serde_json::Value> {
    let master = master?;
    let kp = recovery_keypair(master);
    identity::ensure_identity(v, None, now_ms).ok()?;
    let ident = identity::local_identity_pub(v)?;
    let rp = pub_b64(&kp);
    let sig = identity::sign_identity_message(v, &recovery_commit_message(user, device, &rp, ts))?;
    Some(serde_json::json!({ "recoveryPub": rp, "identityPub": ident, "sig": sig }))
}

/// `crypto:recovery-proof` — on a NEW device, from a typed recovery key (used once, discarded).
pub fn recovery_proof(typed: &str, user: &str, pending: &str, pending_key: &str, ts: i64) -> Option<serde_json::Value> {
    let kp = recovery_keypair_from_b64(typed)?;
    let rp = pub_b64(&kp);
    Some(serde_json::json!({ "recoveryPub": rp, "sig": sign_b64(&kp, &recovery_proof_message(user, pending, pending_key, &rp, ts)) }))
}

/// Validated approval request (the gate's input checks), ready to confirm + sign.
#[derive(Debug, Clone)]
pub enum Approval {
    Device { user: String, approver: String, pending: String, pending_key: String, decision: &'static str, ts: i64, device_name: String, platform: String },
    Link { user: String, approver: String, link_id: String, new_key: Option<String>, ts: i64 },
}

pub fn sanitize_display_name(v: Option<&str>) -> Option<String> {
    let s: String = v?.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(64).collect();
    (!s.is_empty()).then_some(s)
}
pub fn platform_display(v: Option<&str>) -> Option<&'static str> {
    match v? {
        "windows" | "win32" => Some("Windows"),
        "mac" | "darwin" | "macos" => Some("macOS"),
        "linux" => Some("Linux"),
        "ios" => Some("iPhone"),
        "android" => Some("Android"),
        "web" => Some("Web"),
        _ => None,
    }
}

impl Approval {
    pub fn device(args: &[serde_json::Value]) -> Result<Self, &'static str> {
        let s = |i: usize| args.get(i).and_then(|v| v.as_str()).unwrap_or("");
        let ts = args.get(5).and_then(|v| v.as_i64()).unwrap_or(0);
        let decision = match s(4) {
            "approve" => "approve",
            "deny" => "deny",
            _ => return Err("invalid"),
        };
        if !is_id(s(0)) || !is_id(s(1)) || !is_id(s(2)) || !is_key_b64(s(3)) || !is_ts(ts) {
            return Err("invalid");
        }
        let display = args.get(6);
        let name = sanitize_display_name(display.and_then(|d| d.get("deviceName")).and_then(|v| v.as_str()));
        let plat = platform_display(display.and_then(|d| d.get("platform")).and_then(|v| v.as_str()));
        if decision == "approve" && (name.is_none() || plat.is_none()) {
            return Err("invalid");
        }
        Ok(Approval::Device {
            user: s(0).into(),
            approver: s(1).into(),
            pending: s(2).into(),
            pending_key: s(3).into(),
            decision,
            ts,
            device_name: name.unwrap_or_default(),
            platform: plat.unwrap_or("").into(),
        })
    }
    pub fn link(args: &[serde_json::Value]) -> Result<Self, &'static str> {
        let s = |i: usize| args.get(i).and_then(|v| v.as_str()).unwrap_or("");
        let ts = args.get(4).and_then(|v| v.as_i64()).unwrap_or(0);
        let new_key = match args.get(3) {
            None | Some(serde_json::Value::Null) => None,
            Some(serde_json::Value::String(k)) if is_key_b64(k) => Some(k.clone()),
            _ => return Err("invalid"),
        };
        if !is_id(s(0)) || !is_id(s(1)) || !is_id(s(2)) || !is_ts(ts) {
            return Err("invalid");
        }
        Ok(Approval::Link { user: s(0).into(), approver: s(1).into(), link_id: s(2).into(), new_key, ts })
    }
    /// Denials sign without asking; approvals need the user's native confirmation.
    pub fn needs_confirmation(&self) -> bool {
        !matches!(self, Approval::Device { decision: "deny", .. })
    }
    /// The dialog text for the native confirmation.
    pub fn prompt(&self) -> (String, String) {
        match self {
            Approval::Device { device_name, platform, .. } => (
                crate::host_i18n::tr("Approve a new device?"),
                crate::host_i18n::trf("\"{device_name}\" ({platform}) is asking to join your account.\n\nApprove only if you are signing in on that device right now. An approved device can read new messages.",
                    &[("device_name", device_name.as_str()), ("platform", platform.as_str())],
                ),
            ),
            Approval::Link { .. } => (
                crate::host_i18n::tr("Link a new device?"),
                crate::host_i18n::tr("A device is asking to link to your account with the code you scanned.\n\nApprove only if you started this link yourself just now."),
            ),
        }
    }
    pub fn sign(&self, v: &Vault) -> Option<serde_json::Value> {
        let msg = match self {
            Approval::Device { user, approver, pending, pending_key, decision, ts, .. } => approval_decision_message(user, approver, pending, pending_key, decision, *ts),
            Approval::Link { user, approver, link_id, new_key, ts } => link_approve_message(user, approver, link_id, new_key.as_deref(), *ts),
        };
        let sig = identity::sign_identity_message(v, &msg)?;
        Some(serde_json::json!({ "identityPub": identity::local_identity_pub(v)?, "sig": sig }))
    }
}

/// `powChallengeToHash`: a 3-part token hashes as its first two parts.
pub fn pow_challenge(token: &str) -> String {
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() == 3 { format!("{}.{}", parts[0], parts[1]) } else { token.to_owned() }
}

fn leading_zero_bits(h: &[u8]) -> u32 {
    let mut bits = 0;
    for b in h {
        if *b == 0 {
            bits += 8;
        } else {
            return bits + b.leading_zeros();
        }
    }
    bits
}

/// `pow:solve`: the first nonce with sha256(`challenge:nonce`) having ≥ `difficulty` leading zero bits.
pub fn solve_pow(token: &str, difficulty: u32) -> Option<String> {
    if token.is_empty() || difficulty == 0 || difficulty > 32 {
        return None;
    }
    let c = pow_challenge(token);
    let prefix = format!("{c}:");
    let base = Sha256::new().chain_update(prefix.as_bytes());
    let mut buf = itoa_buf();
    for nonce in 0..POW_MAX_ITER {
        let n = fmt_u64(nonce, &mut buf);
        let h = base.clone().chain_update(n).finalize();
        if leading_zero_bits(&h) >= difficulty {
            return Some(nonce.to_string());
        }
    }
    None
}
fn itoa_buf() -> [u8; 20] {
    [0u8; 20]
}
fn fmt_u64(mut n: u64, buf: &mut [u8; 20]) -> &[u8] {
    let mut i = 20;
    loop {
        i -= 1;
        buf[i] = b'0' + (n % 10) as u8;
        n /= 10;
        if n == 0 {
            break;
        }
    }
    &buf[i..]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn messages_are_byte_identical_to_desktop() {
        assert_eq!(approval_decision_message("u", "a", "p", "K=", "approve", 5), "cipherline-device-approve:v1:u:a:p:K=:approve:5");
        assert_eq!(link_approve_message("u", "a", "l", None, 5), "cipherline-link-approve:v1:u:a:l:-:5");
        assert_eq!(recovery_commit_message("u", "d", "R", 5), "cipherline-device-recovery-commit:v1:u:d:R:5");
        assert_eq!(recovery_proof_message("u", "p", "K", "R", 5), "cipherline-device-recovery-approve:v1:u:p:K:R:5");
    }

    #[test]
    fn recovery_key_on_old_and_new_device_agree() {
        let master = [9u8; 32];
        let mut v = Vault::in_memory(master);
        let commit = recovery_commitment(&mut v, Some(&master), "u1", "dev-old", 100, 0).unwrap();
        let proof = recovery_proof(&B64.encode(master), "u1", "dev-new", "K", 101).unwrap();
        assert_eq!(commit["recoveryPub"], proof["recoveryPub"], "typed key must derive the committed recovery key");
        assert!(recovery_proof("not base64!", "u", "p", "k", 1).is_none());
        assert!(recovery_proof(&B64.encode([1u8; 31]), "u", "p", "k", 1).is_none());
    }

    #[test]
    fn approval_validation_and_signing() {
        let mut v = Vault::in_memory([1; 32]);
        identity::ensure_identity(&mut v, None, 0).unwrap();
        let key = B64.encode([7u8; 32]);
        let ok = Approval::device(&[json!("u1"), json!("dev-a"), json!("dev-b"), json!(key), json!("approve"), json!(1_763_000_000_000i64), json!({ "deviceName": "Pixel\u{7}9", "platform": "android" })]).unwrap();
        assert!(ok.needs_confirmation());
        assert!(ok.prompt().1.contains("\"Pixel9\" (Android)"));
        let signed = ok.sign(&v).unwrap();
        let msg = approval_decision_message("u1", "dev-a", "dev-b", &key, "approve", 1_763_000_000_000);
        assert!(cl_crypto::keys::verify(signed["identityPub"].as_str().unwrap(), msg.as_bytes(), &B64.decode(signed["sig"].as_str().unwrap()).unwrap()));
        // Bad ids / keys / colons are refused before any dialog.
        assert!(Approval::device(&[json!("u:1"), json!("a"), json!("b"), json!(key), json!("approve"), json!(1), json!({ "deviceName": "x", "platform": "linux" })]).is_err());
        assert!(Approval::device(&[json!("u"), json!("a"), json!("b"), json!("short"), json!("approve"), json!(1), json!({})]).is_err());
        // Deny needs no display info and no confirmation.
        let deny = Approval::device(&[json!("u"), json!("a"), json!("b"), json!(key), json!("deny"), json!(1)]).unwrap();
        assert!(!deny.needs_confirmation());
        let link = Approval::link(&[json!("u"), json!("a"), json!("link-1"), json!(null), json!(9)]).unwrap();
        assert!(link.needs_confirmation());
        assert!(Approval::link(&[json!("u"), json!("a"), json!("l"), json!("bad"), json!(9)]).is_err());
    }

    #[test]
    fn pow_matches_desktop_rule() {
        assert_eq!(pow_challenge("a.b.c"), "a.b");
        assert_eq!(pow_challenge("a.b"), "a.b");
        let n = solve_pow("chal.sig.extra", 12).unwrap();
        let h = Sha256::digest(format!("chal.sig:{n}").as_bytes());
        assert!(leading_zero_bits(&h) >= 12);
        assert!(solve_pow("", 4).is_none());
        assert!(solve_pow("x", 0).is_none());
    }
}
