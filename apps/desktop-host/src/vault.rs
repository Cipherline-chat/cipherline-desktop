//! SecureStore: `<profile>/secure-store.json`, file-compatible with
//! `apps/desktop/electron/storage.ts` + `record-binding.ts`.
//!
//! The file is a flat JSON map `name → { iv, authTag, ciphertext, a? }`. Every
//! value is AES-256-GCM under the device master key. `a: 1` marks an entry
//! sealed with AAD `JSON.stringify(["cl-securestore/v2", name])`, so it only
//! opens under its own name. New writes are always bound; unbound (legacy)
//! entries still read. Plaintext is held in memory only as long as the vault
//! is open, in `Zeroizing` strings.
//!
//! Writes are durable and atomic: write `<file>.tmp`, fsync, then rename over
//! the original. A crash leaves either the old or the new vault, never half of
//! one. `batch` groups many writes into one flush (identity generation writes
//! ~200 keys).

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use zeroize::Zeroizing;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EncryptedEntry {
    pub iv: String,
    #[serde(rename = "authTag")]
    pub auth_tag: String,
    pub ciphertext: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub a: Option<u8>,
}

#[derive(Debug, thiserror::Error)]
pub enum VaultError {
    #[error("vault is locked (no master key)")]
    Locked,
    #[error("vault file is corrupt: {0}")]
    Corrupt(String),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
}

/// `JSON.stringify(['cl-securestore/v2', name])`.
pub fn entry_aad(name: &str) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!(["cl-securestore/v2", name])).expect("json")
}

pub fn encrypt_entry(master: &[u8; 32], name: &str, plaintext: &str) -> EncryptedEntry {
    let mut iv = [0u8; 12];
    OsRng.fill_bytes(&mut iv);
    let aad = entry_aad(name);
    let out = Aes256Gcm::new_from_slice(master)
        .expect("32-byte key")
        .encrypt(Nonce::from_slice(&iv), Payload { msg: plaintext.as_bytes(), aad: &aad })
        .expect("aes-gcm encrypt");
    let (ct, tag) = out.split_at(out.len() - 16);
    EncryptedEntry { iv: B64.encode(iv), auth_tag: B64.encode(tag), ciphertext: B64.encode(ct), a: Some(1) }
}

pub fn decrypt_entry(master: &[u8; 32], name: &str, e: &EncryptedEntry) -> Option<Zeroizing<String>> {
    let iv = B64.decode(&e.iv).ok()?;
    if iv.len() != 12 {
        return None;
    }
    let mut ct = B64.decode(&e.ciphertext).ok()?;
    ct.extend_from_slice(&B64.decode(&e.auth_tag).ok()?);
    let aad = if e.a == Some(1) { entry_aad(name) } else { Vec::new() };
    let pt = Aes256Gcm::new_from_slice(master)
        .ok()?
        .decrypt(Nonce::from_slice(&iv), Payload { msg: &ct, aad: &aad })
        .ok()?;
    String::from_utf8(pt).ok().map(Zeroizing::new)
}

pub struct Vault {
    path: Option<PathBuf>,
    master: Option<Zeroizing<[u8; 32]>>,
    /// Sealed entries exactly as on disk (entries we could not open are kept, never dropped).
    sealed: BTreeMap<String, EncryptedEntry>,
    /// Decrypted cache.
    plain: BTreeMap<String, Zeroizing<String>>,
    batch_depth: u32,
    dirty: bool,
    /// Set when the file existed but could not be parsed: never overwrite it.
    corrupt: bool,
    /// Write generation: every snapshot taken for a write gets the next number.
    gen: u64,
    /// Newest generation that reached the disk. Every write goes through this lock, so writes never interleave and an
    /// older snapshot never renames over a newer one.
    io: Arc<Mutex<u64>>,
    /// Set by an off-lock write ([`FlushJob`]) that failed: the next flush then writes again instead of assuming it landed.
    io_failed: Arc<AtomicBool>,
}

/// A vault snapshot taken under the engine lock ([`Vault::take_flush`]) whose disk write (write, fsync, rename) runs
/// after the lock is released. The snapshot is the WHOLE sealed map, so a later snapshot always contains everything an
/// earlier one did; if the earlier one is still waiting its turn it is skipped, never written over the newer file.
pub struct FlushJob {
    path: PathBuf,
    bytes: Vec<u8>,
    gen: u64,
    io: Arc<Mutex<u64>>,
    failed: Arc<AtomicBool>,
}

impl FlushJob {
    pub fn run(self) -> std::io::Result<()> {
        let mut last = self.io.lock().unwrap_or_else(|p| p.into_inner());
        if self.gen <= *last {
            return Ok(());
        }
        match atomic_write(&self.path, &self.bytes) {
            Ok(()) => {
                *last = self.gen;
                Ok(())
            }
            Err(e) => {
                // The snapshot did not land: make the next flush write again (it is a full snapshot, so it covers this one).
                self.failed.store(true, Ordering::SeqCst);
                Err(e)
            }
        }
    }
}

impl Vault {
    /// Opens (or starts) the vault at `path`. `master = None` = locked: reads
    /// return nothing and writes are refused, the file is never touched.
    pub fn open(path: Option<PathBuf>, master: Option<[u8; 32]>) -> Result<Self, VaultError> {
        let mut v = Vault {
            path,
            master: master.map(Zeroizing::new),
            sealed: BTreeMap::new(),
            plain: BTreeMap::new(),
            batch_depth: 0,
            dirty: false,
            corrupt: false,
            gen: 0,
            io: Arc::new(Mutex::new(0)),
            io_failed: Arc::new(AtomicBool::new(false)),
        };
        if let Some(p) = v.path.clone() {
            match std::fs::read(&p) {
                Ok(bytes) => match serde_json::from_slice::<BTreeMap<String, EncryptedEntry>>(&bytes) {
                    Ok(map) => v.sealed = map,
                    Err(e) => {
                        v.corrupt = true;
                        return Err(VaultError::Corrupt(e.to_string()));
                    }
                },
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.into()),
            }
        }
        if let Some(m) = v.master.as_ref() {
            let m = **m;
            for (name, e) in &v.sealed {
                if let Some(pt) = decrypt_entry(&m, name, e) {
                    v.plain.insert(name.clone(), pt);
                }
            }
        }
        Ok(v)
    }

    pub fn in_memory(master: [u8; 32]) -> Self {
        Self::open(None, Some(master)).expect("in-memory vault")
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }
    pub fn sealed_count(&self) -> usize {
        self.sealed.len()
    }
    pub fn opened_count(&self) -> usize {
        self.plain.len()
    }

    pub fn is_locked(&self) -> bool {
        self.master.is_none()
    }

    /// The IVs of every entry, for the kv store's domain separation.
    pub fn entry_ivs(&self) -> Vec<[u8; 12]> {
        self.sealed.values().filter_map(|e| B64.decode(&e.iv).ok()?.try_into().ok()).collect()
    }

    pub fn get(&self, name: &str) -> Option<&str> {
        self.plain.get(name).map(|s| s.as_str())
    }

    pub fn keys_with_prefix<'a>(&'a self, prefix: &'a str) -> impl Iterator<Item = &'a str> + 'a {
        self.plain.range(prefix.to_string()..).map(|(k, _)| k.as_str()).take_while(move |k| k.starts_with(prefix))
    }

    pub fn set(&mut self, name: &str, value: &str) -> Result<(), VaultError> {
        let m = **self.master.as_ref().ok_or(VaultError::Locked)?;
        self.sealed.insert(name.to_owned(), encrypt_entry(&m, name, value));
        self.plain.insert(name.to_owned(), Zeroizing::new(value.to_owned()));
        self.touch()
    }

    /// Like [`set`](Self::set), but the file is NOT rewritten now: it is written by the next flush (any non-deferred
    /// write, the 2-second ledger timer in the shell, or quit). For bulk, re-fetchable values only (avatar keys): a
    /// backup restore sets thousands of them, and rewriting + fsyncing the whole file for each one was quadratic.
    /// Never for anything that must survive a crash the moment the call returns (consumed prekeys, identity, settings).
    pub fn set_deferred(&mut self, name: &str, value: &str) -> Result<(), VaultError> {
        let m = **self.master.as_ref().ok_or(VaultError::Locked)?;
        self.sealed.insert(name.to_owned(), encrypt_entry(&m, name, value));
        self.plain.insert(name.to_owned(), Zeroizing::new(value.to_owned()));
        self.dirty = true;
        Ok(())
    }

    /// Seals `value` for a side file next to the vault (the replay-ledger segments): the same entry format and name
    /// binding as a vault entry, as JSON bytes. `name` must be unique to that file.
    pub fn seal_blob(&self, name: &str, value: &str) -> Result<Vec<u8>, VaultError> {
        let m = **self.master.as_ref().ok_or(VaultError::Locked)?;
        Ok(serde_json::to_vec(&encrypt_entry(&m, name, value)).expect("json"))
    }

    /// Opens bytes made by [`seal_blob`](Self::seal_blob) under the same `name`; None when they do not open.
    pub fn open_blob(&self, name: &str, bytes: &[u8]) -> Option<Zeroizing<String>> {
        let m = **self.master.as_ref()?;
        decrypt_entry(&m, name, &serde_json::from_slice::<EncryptedEntry>(bytes).ok()?)
    }

    /// Like [`delete`](Self::delete), but the file is rewritten by the next flush (see [`set_deferred`](Self::set_deferred)).
    pub fn delete_deferred(&mut self, name: &str) {
        if self.master.is_none() {
            return;
        }
        if self.sealed.remove(name).is_some() | self.plain.remove(name).is_some() {
            self.dirty = true;
        }
    }

    /// Whether writes are waiting for a flush.
    pub fn is_dirty(&self) -> bool {
        self.dirty
    }

    pub fn delete(&mut self, name: &str) -> Result<(), VaultError> {
        if self.master.is_none() {
            return Err(VaultError::Locked);
        }
        let had = self.sealed.remove(name).is_some() | self.plain.remove(name).is_some();
        if had {
            self.touch()?;
        }
        Ok(())
    }

    /// Runs `f` with flushes deferred to the end (one atomic write).
    pub fn batch<T>(&mut self, f: impl FnOnce(&mut Self) -> T) -> Result<T, VaultError> {
        self.batch_depth += 1;
        let out = f(self);
        self.batch_depth -= 1;
        if self.batch_depth == 0 && self.dirty {
            self.flush()?;
        }
        Ok(out)
    }

    fn touch(&mut self) -> Result<(), VaultError> {
        self.dirty = true;
        if self.batch_depth == 0 {
            self.flush()?;
        }
        Ok(())
    }

    /// Writes the vault now (write, fsync, rename) and returns once it is on disk, including any off-lock write that
    /// was still in flight. This is the durable path: every non-deferred `set`/`delete`, quit and restart use it.
    pub fn flush(&mut self) -> Result<(), VaultError> {
        // Waits for a background write that is running. If a snapshot was taken but has not landed (still waiting to
        // start, or failed), this write redoes it: "flushed" must mean "on disk", whatever the background thread is doing.
        let landed = *self.io.lock().unwrap_or_else(|p| p.into_inner());
        if landed < self.gen && !self.corrupt {
            self.dirty = true;
        }
        if let Some(job) = self.take_flush() {
            job.run()?;
        }
        Ok(())
    }

    /// Takes a snapshot of the vault for writing, or None when there is nothing to write. The caller runs the returned
    /// [`FlushJob`] (after releasing the engine lock, for the 2-second ledger timer). The vault counts as written once
    /// the job has run; if the job fails, [`io_failed`](Self) makes the next flush write again.
    pub fn take_flush(&mut self) -> Option<FlushJob> {
        if self.io_failed.swap(false, Ordering::SeqCst) {
            self.dirty = true;
        }
        if !self.dirty || self.corrupt {
            return None;
        }
        self.dirty = false;
        let Some(path) = self.path.clone() else { return None };
        self.gen += 1;
        Some(FlushJob { path, bytes: serde_json::to_vec(&self.sealed).expect("json"), gen: self.gen, io: self.io.clone(), failed: self.io_failed.clone() })
    }

    /// Factory reset: forget everything (file removed).
    pub fn wipe(&mut self) -> Result<(), VaultError> {
        self.sealed.clear();
        self.plain.clear();
        self.dirty = false;
        // A snapshot still waiting to be written must not bring the old vault back after the wipe.
        self.gen += 1;
        let mut last = self.io.lock().unwrap_or_else(|p| p.into_inner());
        *last = self.gen;
        self.io_failed.store(false, Ordering::SeqCst);
        if let Some(p) = &self.path {
            match std::fs::remove_file(p) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
        }
        Ok(())
    }
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cl-vault-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d.join("secure-store.json")
    }

    #[test]
    fn deferred_writes_land_on_the_next_flush() {
        let p = tmp("deferred");
        let mut v = Vault::open(Some(p.clone()), Some([9u8; 32])).unwrap();
        v.set("a", "1").unwrap();
        v.set_deferred("avatar_key:x", "k").unwrap();
        assert!(v.is_dirty());
        // Not on disk yet.
        assert_eq!(Vault::open(Some(p.clone()), Some([9u8; 32])).unwrap().get("avatar_key:x"), None);
        v.flush().unwrap();
        assert!(!v.is_dirty());
        let r = Vault::open(Some(p.clone()), Some([9u8; 32])).unwrap();
        assert_eq!(r.get("avatar_key:x"), Some("k"));
        assert_eq!(r.get("a"), Some("1"));
        // A normal write after deferred ones carries them along.
        v.set_deferred("avatar_key:y", "k2").unwrap();
        v.set("b", "2").unwrap();
        assert_eq!(Vault::open(Some(p), Some([9u8; 32])).unwrap().get("avatar_key:y"), Some("k2"));
    }

    #[test]
    fn persists_and_reopens() {
        let p = tmp("persist");
        let mut v = Vault::open(Some(p.clone()), Some([3; 32])).unwrap();
        v.batch(|v| {
            v.set("identity_priv", "aa").unwrap();
            v.set("otp_priv_1", "bb").unwrap();
            v.set("otp_priv_2", "cc").unwrap();
        })
        .unwrap();
        let v2 = Vault::open(Some(p.clone()), Some([3; 32])).unwrap();
        assert_eq!(v2.get("identity_priv"), Some("aa"));
        assert_eq!(v2.keys_with_prefix("otp_priv_").collect::<Vec<_>>(), vec!["otp_priv_1", "otp_priv_2"]);
        // Wrong key: entries are kept sealed, nothing decrypts.
        let v3 = Vault::open(Some(p), Some([4; 32])).unwrap();
        assert_eq!(v3.get("identity_priv"), None);
    }

    #[test]
    fn bound_entry_does_not_open_under_another_name() {
        let e = encrypt_entry(&[1; 32], "a", "secret");
        assert_eq!(decrypt_entry(&[1; 32], "a", &e).as_deref().map(|s| s.as_str()), Some("secret"));
        assert!(decrypt_entry(&[1; 32], "b", &e).is_none());
    }

    #[test]
    fn locked_vault_refuses_writes_and_never_touches_the_file() {
        let p = tmp("locked");
        std::fs::write(&p, br#"{"x":{"iv":"AAAAAAAAAAAAAAAA","authTag":"AAAAAAAAAAAAAAAAAAAAAA==","ciphertext":""}}"#).unwrap();
        let before = std::fs::read(&p).unwrap();
        let mut v = Vault::open(Some(p.clone()), None).unwrap();
        assert!(v.set("a", "b").is_err());
        assert_eq!(std::fs::read(&p).unwrap(), before);
    }

    #[test]
    fn corrupt_file_is_reported_not_overwritten() {
        let p = tmp("corrupt");
        std::fs::write(&p, b"{not json").unwrap();
        assert!(matches!(Vault::open(Some(p.clone()), Some([1; 32])), Err(VaultError::Corrupt(_))));
        assert_eq!(std::fs::read(&p).unwrap(), b"{not json");
    }

    #[test]
    fn off_lock_flush_writes_the_snapshot_and_an_older_one_never_overwrites_a_newer() {
        let p = tmp("offlock");
        let mut v = Vault::open(Some(p.clone()), Some([5u8; 32])).unwrap();
        v.set_deferred("a", "1").unwrap();
        let old = v.take_flush().expect("job");
        assert!(!v.is_dirty());
        v.set_deferred("a", "2").unwrap();
        let newer = v.take_flush().expect("job");
        // The newer snapshot lands first (writer threads may run in any order), then the older one must be skipped.
        newer.run().unwrap();
        old.run().unwrap();
        assert_eq!(Vault::open(Some(p), Some([5u8; 32])).unwrap().get("a"), Some("2"));
        assert!(v.take_flush().is_none(), "nothing left to write");
    }

    #[test]
    fn flush_redoes_a_snapshot_that_was_taken_but_never_ran() {
        // Quit while the timer thread holds a snapshot it has not written yet: the quit flush must still put it on disk.
        let p = tmp("neverran");
        let mut v = Vault::open(Some(p.clone()), Some([6u8; 32])).unwrap();
        v.set_deferred("seen", "x").unwrap();
        let _pending = v.take_flush().expect("job");
        v.flush().unwrap();
        assert_eq!(Vault::open(Some(p), Some([6u8; 32])).unwrap().get("seen"), Some("x"));
    }

    #[test]
    fn a_failed_off_lock_write_is_retried_by_the_next_flush() {
        let p = tmp("failed");
        let mut v = Vault::open(Some(p.clone()), Some([7u8; 32])).unwrap();
        v.set_deferred("seen", "y").unwrap();
        let job = v.take_flush().expect("job");
        // Make the write fail: a directory sits where the temp file goes.
        let tmpf = p.with_extension("json.tmp");
        std::fs::create_dir_all(&tmpf).unwrap();
        assert!(job.run().is_err());
        std::fs::remove_dir_all(&tmpf).unwrap();
        // Nothing is marked dirty by the vault itself, but the failure is remembered: the next take (timer) rewrites.
        let retry = v.take_flush().expect("failure forces a rewrite");
        retry.run().unwrap();
        assert_eq!(Vault::open(Some(p), Some([7u8; 32])).unwrap().get("seen"), Some("y"));
    }

    #[test]
    fn wipe_is_not_undone_by_a_snapshot_still_waiting() {
        let p = tmp("wipe");
        let mut v = Vault::open(Some(p.clone()), Some([8u8; 32])).unwrap();
        v.set_deferred("a", "1").unwrap();
        let stale = v.take_flush().expect("job");
        v.wipe().unwrap();
        stale.run().unwrap();
        assert!(!p.exists());
    }

    /// `cargo test --release -p cl-host bench_ledger -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn bench_ledger_flush() {
        use std::time::Instant;
        let p = tmp("bench");
        let mut v = Vault::open(Some(p), Some([2u8; 32])).unwrap();
        for i in 0..400 {
            v.set_deferred(&format!("chan_key_{i}"), &"k".repeat(120)).unwrap();
        }
        let list: Vec<(String, String)> = (0..30_000).map(|i| (format!("{:064x}", i * 7919), format!("{:016x}", i))).collect();
        for round in 0..3 {
            let t = Instant::now();
            let json = serde_json::to_string(&list).unwrap();
            let t_json = t.elapsed();
            let t = Instant::now();
            v.set_deferred("__channel_replay__", &json).unwrap();
            let t_enc = t.elapsed();
            let t = Instant::now();
            let job = v.take_flush().unwrap();
            let t_snap = t.elapsed();
            let t = Instant::now();
            job.run().unwrap();
            let t_write = t.elapsed();
            eprintln!("round {round}: ledger {} KB; json {t_json:?}, encrypt+insert {t_enc:?}, vault snapshot {t_snap:?} (under lock); write+fsync {t_write:?} (off lock)", json.len() / 1024);
        }
    }
}
