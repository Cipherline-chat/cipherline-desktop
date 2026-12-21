//! The channel replay ledger — desktop `channel-replay.ts`, keys byte for byte.
//!
//! Every accepted message's (channel, canonical nonce) is recorded against a tag of its
//! server id. A genuine sender never repeats a nonce under a key (that would already break
//! GCM) and the server cannot change one without breaking the tag, so "same channel, same
//! nonce, different server id" is a re-post of an existing ciphertext — for v1 and v2 alike.
//! Re-reading the SAME row stays accepted (history refresh re-decrypts the newest page).
//!
//! The durable ledger lives in the store; [`ReplayLedger`] is the in-memory rule it persists.
use std::collections::HashMap;

use sha2::{Digest, Sha256};

use super::ChannelError;
use crate::encoding::b64_nopad;

/// 128 bits of a domain-separated SHA-256 over (channel, canonical nonce), base64 unpadded.
pub fn channel_replay_key(channel_id: &str, nonce_canon: &str) -> String {
    let h = Sha256::digest(format!("cl-chan-replay-v1\0{channel_id}\0{nonce_canon}").as_bytes());
    b64_nopad(&h[..16])
}

/// v2 key: also commits to the ciphertext, so re-posting DIFFERENT content under a copied nonce cannot make the
/// genuine row read as a replay (desktop `ledgerKeyCt`, 2026-11-02). `ct_digest_b64` is [`ciphertext_digest`].
pub fn channel_replay_key_ct(channel_id: &str, nonce_canon: &str, ct_digest_b64: &str) -> String {
    let h = Sha256::digest(format!("cl-chan-replay-v2\0{channel_id}\0{nonce_canon}\0{ct_digest_b64}").as_bytes());
    b64_nopad(&h[..16])
}

/// Standard padded base64 of SHA-256(ciphertext ‖ GCM tag) — desktop `ciphertextDigest`.
pub fn ciphertext_digest(ciphertext: &[u8]) -> String {
    crate::encoding::b64(&Sha256::digest(ciphertext))
}

/// 96-bit tag of a server message id, base64 unpadded.
pub fn channel_message_id_tag(message_id: &str) -> String {
    let h = Sha256::digest(format!("cl-chan-msgid-v1\0{message_id}").as_bytes());
    b64_nopad(&h[..12])
}

#[derive(Clone, Debug, Default)]
pub struct ReplayLedger {
    entries: HashMap<String, String>,
}

impl ReplayLedger {
    pub fn new() -> Self {
        Self::default()
    }

    /// Claim (channel, nonce) for `message_id`. Call only AFTER every other check passed: a
    /// rejected message must claim nothing, or a forged copy could lock out the genuine row.
    pub fn claim(&mut self, channel_id: &str, nonce_canon: &str, message_id: &str) -> Result<(), ChannelError> {
        let key = channel_replay_key(channel_id, nonce_canon);
        let tag = channel_message_id_tag(message_id);
        match self.entries.get(&key) {
            Some(existing) if *existing != tag => Err(ChannelError::Replay { channel_id: channel_id.to_owned() }),
            Some(_) => Ok(()),
            None => {
                self.entries.insert(key, tag);
                Ok(())
            }
        }
    }

    /// Digest-aware claim, desktop `classifyChannelNonce` + `recordChannelNonce` with a digest: a replay is the SAME
    /// ciphertext under another server id. An old nonce-only (v1) entry written by an earlier build keeps its meaning
    /// (a different id there is still a replay, failing toward the old protection). New entries use the v2 key, so
    /// older builds that read this ledger simply never see them. Call only AFTER every other check passed.
    pub fn claim_ct(&mut self, channel_id: &str, nonce_canon: &str, message_id: &str, ct_digest_b64: &str) -> Result<(), ChannelError> {
        let tag = channel_message_id_tag(message_id);
        let replay = || ChannelError::Replay { channel_id: channel_id.to_owned() };
        let k2 = channel_replay_key_ct(channel_id, nonce_canon, ct_digest_b64);
        if let Some(seen) = self.entries.get(&k2) {
            return if *seen == tag { Ok(()) } else { Err(replay()) };
        }
        if let Some(seen) = self.entries.get(&channel_replay_key(channel_id, nonce_canon)) {
            return if *seen == tag { Ok(()) } else { Err(replay()) };
        }
        self.entries.insert(k2, tag);
        Ok(())
    }

    /// Persisted form: replay key → id tag.
    pub fn entries(&self) -> &HashMap<String, String> {
        &self.entries
    }

    pub fn from_entries(entries: HashMap<String, String>) -> Self {
        Self { entries }
    }
}

/// Order a page of rows oldest first by `created_at`, so a replay can never claim the ledger
/// slot ahead of the original it copies. Unparseable timestamps sort last; ties keep their
/// input order. Desktop `oldestFirst`.
pub fn oldest_first<T>(rows: Vec<T>, created_at: impl Fn(&T) -> &str) -> Vec<T> {
    let mut keyed: Vec<(i64, usize, T)> = rows
        .into_iter()
        .enumerate()
        .map(|(i, r)| (crate::time::parse_iso_ms(created_at(&r)).unwrap_or(i64::MAX), i, r))
        .collect();
    keyed.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    keyed.into_iter().map(|(_, _, r)| r).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const CH: &str = "622108d3-0000-4000-8000-000000000001";

    #[test]
    fn squatted_nonce_does_not_suppress_the_genuine_row() {
        let mut l = ReplayLedger::new();
        let (genuine, squat) = (ciphertext_digest(b"genuine"), ciphertext_digest(b"squatter"));
        l.claim_ct(CH, "bm9uY2U", "row-squat", &squat).unwrap(); // attacker's row seen first
        l.claim_ct(CH, "bm9uY2U", "row-genuine", &genuine).unwrap(); // genuine row still accepted
        l.claim_ct(CH, "bm9uY2U", "row-genuine", &genuine).unwrap(); // same row again: fine
        // the SAME ciphertext under another id is a replay
        assert!(l.claim_ct(CH, "bm9uY2U", "row-copy", &genuine).is_err());
    }

    #[test]
    fn old_nonce_only_entries_keep_their_meaning() {
        let mut l = ReplayLedger::new();
        l.claim(CH, "bm9uY2U", "row-1").unwrap(); // written by a build without the digest
        let d = ciphertext_digest(b"x");
        l.claim_ct(CH, "bm9uY2U", "row-1", &d).unwrap();
        assert!(l.claim_ct(CH, "bm9uY2U", "row-2", &d).is_err());
        // and an old build reading a ledger a new build wrote just sees extra keys
        let mut new_written = ReplayLedger::new();
        new_written.claim_ct(CH, "bm9uY2U", "row-1", &d).unwrap();
        let mut old = ReplayLedger::from_entries(new_written.entries().clone());
        old.claim(CH, "bm9uY2U", "row-2").unwrap(); // unaffected, as before
    }

    /// Same bytes as desktop `channel-replay.ts`: sha256("cl-chan-replay-v2\0ch\0nonce\0digest")[..16], unpadded base64.
    #[test]
    fn v2_key_and_digest_shape() {
        assert_eq!(ciphertext_digest(b"").len(), 44);
        let k = channel_replay_key_ct(CH, "bm9uY2U", &ciphertext_digest(b"abc"));
        assert_eq!(k.len(), 22);
        assert_ne!(k, channel_replay_key(CH, "bm9uY2U"));
    }
}
