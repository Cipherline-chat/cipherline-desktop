//! Server key (Stage B, docs/plans/server-key-stage-b.md): port of `electron/server-key.ts`. One 32-byte key line per
//! server for the channels every member can see; a channel's key is DERIVED from it. Same standard parts as
//! `key_links.rs` (HKDF-SHA256, AES-256-GCM). The fixed vectors below are the SAME literals as `server-key.test.ts`.
//!
//!   K(c,e)   = HKDF-SHA256(ikm = SK(v), salt = "<channelId lower case>", info = "cipherline/server-key/v1/channel/<e>", 32)
//!   link     : wrap = HKDF(ikm = SK(v+1), salt = "", info = "cipherline/server-key/v1/link/<serverId>/<v>"),
//!              aad = "cipherline/server-key/v1/link|<serverId>|<v>|<fp SK(v)>"
//!   invite   : wrap = HKDF(ikm = secret(32), salt = "<code>", info = "cipherline/server-key/v1/invite"),
//!              aad = "cipherline/server-key/v1/invite|<code>|<serverId>|<v>|<fp SK(v)>"

use crate::key_links::{fingerprint_of_key, hkdf32, lock, random_nonce, unlock, unlock_raw, valid_channel, valid_code, valid_epoch};
use base64::engine::general_purpose::{GeneralPurpose, GeneralPurposeConfig};
use base64::{alphabet, Engine};
use zeroize::Zeroizing;

const NONCE_BYTES: usize = 12;
const URL_LENIENT: GeneralPurpose = GeneralPurpose::new(&alphabet::URL_SAFE, GeneralPurposeConfig::new().with_decode_allow_trailing_bits(true).with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent));

/// Same range as an epoch: 1..=1_000_000.
pub fn valid_version(v: i64) -> bool {
    valid_epoch(v)
}

/// The key of `channel` at `epoch`, derived from server key `sk`. Err = bad arguments (Electron throws).
pub fn derive_channel_key(sk: &[u8; 32], channel: &str, epoch: i64) -> Result<Zeroizing<[u8; 32]>, String> {
    if !valid_channel(channel) || !valid_epoch(epoch) {
        return Err("bad channel id or epoch".into());
    }
    Ok(hkdf32(sk, channel.to_lowercase().as_bytes(), &format!("cipherline/server-key/v1/channel/{epoch}")))
}

fn link_wrap(newer: &[u8; 32], server: &str, older_version: i64) -> Zeroizing<[u8; 32]> {
    hkdf32(newer, &[], &format!("cipherline/server-key/v1/link/{}/{older_version}", server.to_lowercase()))
}
fn link_aad(server: &str, older_version: i64, fp: &str) -> String {
    format!("cipherline/server-key/v1/link|{}|{older_version}|{fp}", server.to_lowercase())
}

/// Stored on server key version `older_version + 1`; opens `older_version`.
pub fn make_server_key_link(server: &str, older_version: i64, older: &[u8; 32], newer: &[u8; 32], nonce: Option<[u8; NONCE_BYTES]>) -> Result<String, String> {
    if !valid_channel(server) || !valid_version(older_version) {
        return Err("bad server id or version".into());
    }
    let wrap = link_wrap(newer, server, older_version);
    Ok(lock(&wrap, older, &link_aad(server, older_version, &fingerprint_of_key(older)), nonce.unwrap_or_else(random_nonce)))
}

pub fn open_server_key_link(server: &str, older_version: i64, newer: &[u8; 32], link_b64: &str, older_fp_b64: &str) -> Option<Zeroizing<[u8; 32]>> {
    if !valid_channel(server) || !valid_version(older_version) || older_fp_b64.len() != 44 {
        return None;
    }
    unlock(&link_wrap(newer, server, older_version), link_b64, &link_aad(server, older_version, older_fp_b64), older_fp_b64)
}

fn invite_wrap(secret_b64url: &str, code: &str) -> Option<Zeroizing<[u8; 32]>> {
    if secret_b64url.len() != 43 || !secret_b64url.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') || !valid_code(code) {
        return None;
    }
    let secret = Zeroizing::new(URL_LENIENT.decode(secret_b64url).ok()?);
    if secret.len() != 32 {
        return None;
    }
    Some(hkdf32(&secret, code.as_bytes(), "cipherline/server-key/v1/invite"))
}
fn invite_aad(code: &str, server: &str, version: i64, fp: &str) -> String {
    format!("cipherline/server-key/v1/invite|{code}|{}|{version}|{fp}", server.to_lowercase())
}

pub fn make_server_key_invite_copy(secret_b64url: &str, code: &str, server: &str, version: i64, sk: &[u8; 32], nonce: Option<[u8; NONCE_BYTES]>) -> Result<String, String> {
    if !valid_channel(server) || !valid_version(version) {
        return Err("bad server id or version".into());
    }
    let wrap = invite_wrap(secret_b64url, code).ok_or("bad invite secret or code")?;
    Ok(lock(&wrap, sk, &invite_aad(code, server, version, &fingerprint_of_key(sk)), nonce.unwrap_or_else(random_nonce)))
}

pub fn open_server_key_invite_copy(secret_b64url: &str, code: &str, server: &str, version: i64, copy_b64: &str, fp_b64: &str) -> Option<Zeroizing<[u8; 32]>> {
    if !valid_channel(server) || !valid_version(version) || fp_b64.len() != 44 {
        return None;
    }
    let wrap = invite_wrap(secret_b64url, code)?;
    unlock(&wrap, copy_b64, &invite_aad(code, server, version, fp_b64), fp_b64)
}

// ── anchor root and invite anchor (docs/plans/server-key-build.md; port of server-key.ts) ──────────────────────────
//
// The server key is the anchor channel's own key at one epoch, expanded for the server:
//   SK = HKDF-SHA256(ikm = anchorChannelKey, salt = "<serverId lower case>", info = "cipherline/server-key/v2/root", 32)
// and a channel's key is derive_channel_key(SK, channel, epoch). The invite's `#k=` secret is locked under the anchor
// channel's key so any member can refresh the invite's key copies:
//   wrap = HKDF(ikm = anchorKey, salt = "<code>", info = "cipherline/invite-anchor/v1")
//   aad  = "cipherline/invite-anchor/v1|<code>|<serverId>|<anchorChannelId>|<epoch>|<fp anchorKey>"

pub fn server_key_from_anchor(anchor: &[u8; 32], server: &str) -> Result<Zeroizing<[u8; 32]>, String> {
    if !valid_channel(server) {
        return Err("bad server id".into());
    }
    Ok(hkdf32(anchor, server.to_lowercase().as_bytes(), "cipherline/server-key/v2/root"))
}

pub fn derive_from_anchor(anchor: &[u8; 32], server: &str, channel: &str, epoch: i64) -> Result<Zeroizing<[u8; 32]>, String> {
    let sk = server_key_from_anchor(anchor, server)?;
    derive_channel_key(&sk, channel, epoch)
}

fn anchor_wrap(anchor: &[u8; 32], code: &str) -> Option<Zeroizing<[u8; 32]>> {
    valid_code(code).then(|| hkdf32(anchor, code.as_bytes(), "cipherline/invite-anchor/v1"))
}
fn anchor_aad(code: &str, server: &str, anchor_channel: &str, epoch: i64, anchor_fp: &str) -> String {
    format!("cipherline/invite-anchor/v1|{code}|{}|{}|{epoch}|{anchor_fp}", server.to_lowercase(), anchor_channel.to_lowercase())
}

pub fn make_invite_anchor(secret_b64url: &str, code: &str, server: &str, anchor_channel: &str, epoch: i64, anchor: &[u8; 32], nonce: Option<[u8; NONCE_BYTES]>) -> Result<String, String> {
    if !valid_channel(server) || !valid_channel(anchor_channel) || !valid_version(epoch) {
        return Err("bad server id, channel id or epoch".into());
    }
    if secret_b64url.len() != 43 || !secret_b64url.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
        return Err("bad invite secret".into());
    }
    let secret = Zeroizing::new(URL_LENIENT.decode(secret_b64url).map_err(|_| "bad invite secret".to_string())?);
    if secret.len() != 32 {
        return Err("bad invite secret".into());
    }
    let wrap = anchor_wrap(anchor, code).ok_or("bad invite code")?;
    Ok(lock(&wrap, &secret, &anchor_aad(code, server, anchor_channel, epoch, &fingerprint_of_key(anchor)), nonce.unwrap_or_else(random_nonce)))
}

/// The invite secret (base64url, 43 characters) or None.
pub fn open_invite_anchor(code: &str, server: &str, anchor_channel: &str, epoch: i64, anchor: &[u8; 32], locked_b64: &str) -> Option<String> {
    if !valid_channel(server) || !valid_channel(anchor_channel) || !valid_version(epoch) {
        return None;
    }
    let wrap = anchor_wrap(anchor, code)?;
    let secret = unlock_raw(&wrap, locked_b64, &anchor_aad(code, server, anchor_channel, epoch, &fingerprint_of_key(anchor)))?;
    Some(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(secret.as_ref()))
}

/// A fresh invite secret: 32 random bytes from the OS CSPRNG, base64url (43 characters).
pub fn new_invite_secret() -> String {
    use rand_core::{OsRng, RngCore};
    let mut b = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(b.as_mut());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b.as_ref())
}

#[cfg(test)]
mod tests {
    use super::*;

    const S1: [u8; 32] = [0x11; 32];
    const S2: [u8; 32] = [0x22; 32];
    const N: [u8; 12] = [0x07; 12];
    const SRV: &str = "5c1e9a70-3b2d-4f6a-8e1c-0d9b7a6f5e43";
    const CH: &str = "0b4f5c1e-8d2a-4c3b-9e7f-1a2b3c4d5e6f";
    const SECRET: &str = "MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM";
    const CODE: &str = "zKKaUldlWXo";
    // The SAME literals as apps/desktop/electron/server-key.test.ts (Electron produced them).
    const FP1: &str = "AtRJox+7JnyPNS6ZaKeePl/JXBu+qlAv1kVOveWkvtw=";
    const FP2: &str = "n3LqDPSVNuPGbHh/cFGG35pDeAg3U66VNtZbOtf83cQ=";
    const DERIVED_HEX: &str = "9584b953b2b53daefd8f25171ebe128f3fc20732614b5fe61faf92eb437d5c08";
    const DERIVED_FP: &str = "vnA9PtsT96CtKzzrQPEDbzlyggWule8h5NWsTPrhOb8=";
    const LINK_1_UNDER_2: &str = "BwcHBwcHBwcHBwcHVTnmtO/KShvK7RQbyR7pit7z2XYzEdLamayIO6wpBiT/7Am5v1rUNKN2kqOIZQVh";
    const COPY_2: &str = "BwcHBwcHBwcHBwcHx5m3Cd/yvA4E+5A1HtbnmBBis2+oD0jhbjibGAMFIyJOyQ+t1Bn5DYIr/6MJxA5S";

    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }

    #[test]
    fn golden_vectors_match_electron() {
        let d = derive_channel_key(&S2, CH, 3).unwrap();
        assert_eq!(hex(d.as_ref()), DERIVED_HEX);
        assert_eq!(fingerprint_of_key(d.as_ref()), DERIVED_FP);
        assert_eq!(*derive_channel_key(&S2, &CH.to_uppercase(), 3).unwrap(), *d);
        assert_eq!(make_server_key_link(SRV, 1, &S1, &S2, Some(N)).unwrap(), LINK_1_UNDER_2);
        assert_eq!(*open_server_key_link(SRV, 1, &S2, LINK_1_UNDER_2, FP1).unwrap(), S1);
        assert_eq!(make_server_key_invite_copy(SECRET, CODE, SRV, 2, &S2, Some(N)).unwrap(), COPY_2);
        assert_eq!(*open_server_key_invite_copy(SECRET, CODE, SRV, 2, COPY_2, FP2).unwrap(), S2);
    }

    #[test]
    fn nothing_wrong_ever_opens() {
        let link = make_server_key_link(SRV, 4, &S1, &S2, None).unwrap();
        let copy = make_server_key_invite_copy(SECRET, CODE, SRV, 5, &S2, None).unwrap();
        assert_eq!(link.len(), 80);
        assert!(open_server_key_link(SRV, 4, &[0x44; 32], &link, FP1).is_none());
        assert!(open_server_key_link("5c1e9a70-3b2d-4f6a-8e1c-0d9b7a6f5e44", 4, &S2, &link, FP1).is_none());
        assert!(open_server_key_link(SRV, 3, &S2, &link, FP1).is_none());
        assert!(open_server_key_link(SRV, 4, &S2, &link, FP2).is_none());
        assert!(open_server_key_link(SRV, 4, &S2, &link[..79], FP1).is_none());
        assert!(open_server_key_invite_copy(&"N".repeat(43), CODE, SRV, 5, &copy, FP2).is_none());
        assert!(open_server_key_invite_copy(SECRET, "otherCode", SRV, 5, &copy, FP2).is_none());
        assert!(open_server_key_invite_copy(SECRET, CODE, SRV, 6, &copy, FP2).is_none());
        assert!(open_server_key_invite_copy(SECRET, CODE, SRV, 5, &copy, FP1).is_none());
        assert_eq!(*open_server_key_link(SRV, 4, &S2, &link, FP1).unwrap(), S1);
        assert_eq!(*open_server_key_invite_copy(SECRET, CODE, SRV, 5, &copy, FP2).unwrap(), S2);
    }

    #[test]
    fn bad_arguments_are_refused() {
        assert!(derive_channel_key(&S1, CH, 0).is_err());
        assert!(derive_channel_key(&S1, "nope", 1).is_err());
        assert!(make_server_key_link("nope", 1, &S1, &S2, None).is_err());
        assert!(make_server_key_invite_copy("short", CODE, SRV, 1, &S2, None).is_err());
    }

    // Anchor root and invite anchor: the SAME literals as server-key.test.ts (Electron produced them).
    const A: [u8; 32] = [0x33; 32];
    const ANCHOR_CH: &str = "7a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const SK_FROM_ANCHOR_HEX: &str = "070f5365f0ee631faac3c473c9422d7a9597c2c83fe34c67d4a446b7e58d797f";
    const DERIVED_FROM_ANCHOR_HEX: &str = "df1cd024239381d4a37a02bc91e284afd0574cf89b74c92ef975e77e6bd63798";
    const DERIVED_FROM_ANCHOR_FP: &str = "DMNYXCcKy9j5fNu/YkNsQ5lidebXnoxwnLZuhOo9b+M=";
    const INVITE_ANCHOR: &str = "BwcHBwcHBwcHBwcH9orAM4/AwNJIOs6J+qSq5OyaaSdkxcFnQ+ryv6dSkEuOfbOM2v6KCsp9B8iMo/96";

    #[test]
    fn anchor_vectors_match_electron() {
        assert_eq!(hex(server_key_from_anchor(&A, SRV).unwrap().as_ref()), SK_FROM_ANCHOR_HEX);
        let d = derive_from_anchor(&A, SRV, CH, 3).unwrap();
        assert_eq!(hex(d.as_ref()), DERIVED_FROM_ANCHOR_HEX);
        assert_eq!(fingerprint_of_key(d.as_ref()), DERIVED_FROM_ANCHOR_FP);
        assert_eq!(make_invite_anchor(SECRET, CODE, SRV, ANCHOR_CH, 2, &A, Some(N)).unwrap(), INVITE_ANCHOR);
        assert_eq!(open_invite_anchor(CODE, SRV, ANCHOR_CH, 2, &A, INVITE_ANCHOR).as_deref(), Some(SECRET));
    }

    #[test]
    fn invite_anchor_never_opens_wrong() {
        assert!(open_invite_anchor(CODE, SRV, ANCHOR_CH, 2, &[0x34; 32], INVITE_ANCHOR).is_none());
        assert!(open_invite_anchor("zKKaUldlWXp", SRV, ANCHOR_CH, 2, &A, INVITE_ANCHOR).is_none());
        assert!(open_invite_anchor(CODE, "5c1e9a70-3b2d-4f6a-8e1c-0d9b7a6f5e44", ANCHOR_CH, 2, &A, INVITE_ANCHOR).is_none());
        assert!(open_invite_anchor(CODE, SRV, CH, 2, &A, INVITE_ANCHOR).is_none());
        assert!(open_invite_anchor(CODE, SRV, ANCHOR_CH, 3, &A, INVITE_ANCHOR).is_none());
        assert!(open_invite_anchor(CODE, SRV, ANCHOR_CH, 2, &A, "short").is_none());
        // domain separation: not a server-key invite copy, nor the reverse
        assert!(open_server_key_invite_copy(SECRET, CODE, SRV, 2, INVITE_ANCHOR, FP2).is_none());
        assert!(open_invite_anchor(CODE, SRV, ANCHOR_CH, 2, &S2, COPY_2).is_none());
        assert!(make_invite_anchor("short", CODE, SRV, ANCHOR_CH, 2, &A, None).is_err());
    }

    #[test]
    fn fresh_secrets_are_43_base64url_and_differ() {
        let a = new_invite_secret();
        assert_eq!(a.len(), 43);
        assert!(a.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
        assert_ne!(a, new_invite_secret());
    }
}
