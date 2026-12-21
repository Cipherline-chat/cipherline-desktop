//! Electron → Next hand-over, end to end, on an Electron profile made by Electron's REAL
//! code (`tools/electron-profile-fixture.mjs`: record-binding.ts, kv-crypto.ts and
//! next-handover.ts under one master key). Next's real `plan` + `adopt` take it over, then
//! everything is opened again the way Next's first boot does: the vault with the adopted
//! key, the page rows with `KvCrypto`, and the carried files byte for byte.
use base64::Engine as _;
use cl_host::handover::{self, Plan};
use cl_host::kv_crypto::{CipherRecord, KeyStatus, KvCrypto};
use cl_host::vault::Vault;
use serde_json::Value;
use std::path::PathBuf;

struct Tmp(PathBuf);
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn fixture() -> Value {
    serde_json::from_str(include_str!("fixtures/electron-profile.json")).unwrap()
}

fn master(f: &Value) -> [u8; 32] {
    let h = f["master"].as_str().unwrap();
    let mut m = [0u8; 32];
    for (i, b) in m.iter_mut().enumerate() {
        *b = u8::from_str_radix(&h[i * 2..i * 2 + 2], 16).unwrap();
    }
    m
}

/// `%APPDATA%\Cipherline` as the last Electron build leaves it, plus Next's empty profile.
fn electron_profile(tag: &str, f: &Value) -> (Tmp, PathBuf, PathBuf) {
    let root = std::env::temp_dir().join(format!("cl-ho-e2e-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let el = root.join("Cipherline");
    let next = root.join("Cipherline-Next");
    std::fs::create_dir_all(el.join("cipherline-gifs")).unwrap();
    std::fs::create_dir_all(el.join("custom-sounds")).unwrap();
    std::fs::write(el.join("secure-store.json"), f["secureStore"].as_str().unwrap()).unwrap();
    std::fs::write(el.join(handover::EXPORT_FILE), f["exportBody"].as_str().unwrap()).unwrap();
    std::fs::write(el.join("cipherline-gifs/3f2a.enc"), [1u8, 2, 3, 4, 5]).unwrap();
    std::fs::write(el.join("cipherline-gifs/emoji-9.enc"), vec![9u8; 200_000]).unwrap();
    std::fs::write(el.join("custom-sounds/ping.mp3"), b"ID3fake").unwrap();
    std::fs::write(el.join("window-state.json"), br#"{"x":100,"y":80,"width":1400,"height":900,"isMaximized":false}"#).unwrap();
    // Not carried: caches and Electron-only files.
    std::fs::create_dir_all(el.join("IndexedDB")).unwrap();
    std::fs::write(el.join("IndexedDB/blob"), b"leveldb").unwrap();
    (Tmp(root), el, next)
}

#[test]
fn a_real_electron_profile_comes_back_whole_in_next() {
    let f = fixture();
    let key = master(&f);
    let now = f["createdAt"].as_u64().unwrap() + 60_000;
    let (_t, el, next) = electron_profile("whole", &f);

    let export = std::fs::read(el.join(handover::EXPORT_FILE)).unwrap();
    let Plan::Adopt(ex) = handover::plan(false, Some(&export), now) else { panic!("not adopted") };
    let mut stored = None;
    let a = handover::adopt(&ex, &el, &next, &key, now, |k| {
        stored = Some(*k);
        Ok(())
    })
    .unwrap();
    assert_eq!(stored, Some(key), "Next keeps Electron's device key (no re-encryption)");
    assert_eq!((a.vault_entries, a.rows), (10, 7));
    assert_eq!((a.files.files, a.files.failed), (4, 0));

    // Vault: sign-in identity, prekeys, Drive token, backup-folder grant, prefs, channel keys.
    let v = Vault::open(Some(next.join("secure-store.json")), Some(key)).unwrap();
    for (k, want) in f["vaultExpect"].as_object().unwrap() {
        assert_eq!(v.get(k), want.as_str(), "vault entry {k}");
    }
    assert!(cl_host::bridge::pref(&v, "startMinimized"), "never chosen in Electron: on, as Electron");
    assert!(!cl_host::bridge::pref(&v, "minimizeToTray"), "chosen off in Electron: stays off");

    // Page rows: session, settings, drafts, history, backup schedule, opened with Next's KvCrypto.
    let rows = handover::take_pending(&next);
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 7);
    let mut kv = KvCrypto::new(Some(key), KeyStatus::Ok);
    let recs: Vec<CipherRecord> = rows
        .iter()
        .map(|r| CipherRecord {
            k: r["k"].as_str().unwrap().into(),
            o: r["o"].as_str().map(Into::into),
            b: base64::engine::general_purpose::STANDARD.decode(r["b"].as_str().unwrap()).unwrap(),
        })
        .collect();
    let opened = kv.open(&recs);
    for (r, o) in recs.iter().zip(opened) {
        assert_eq!(o.v.as_deref(), f["kvExpect"][&r.k].as_str(), "kv row {}", r.k);
    }

    // Files the page names: byte for byte. Caches stay behind.
    for p in ["cipherline-gifs/3f2a.enc", "cipherline-gifs/emoji-9.enc", "custom-sounds/ping.mp3", "window-state.json"] {
        assert_eq!(std::fs::read(next.join(p)).unwrap(), std::fs::read(el.join(p)).unwrap(), "{p}");
    }
    assert!(!next.join("IndexedDB").exists());

    // Electron's profile is the rollback: unchanged except the spent export.
    assert_eq!(std::fs::read_to_string(el.join("secure-store.json")).unwrap(), f["secureStore"].as_str().unwrap());
    assert!(!el.join(handover::EXPORT_FILE).exists());
    assert!(std::fs::read_dir(&el).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("next-handover.adopted-")));
    assert!(el.join("cipherline-gifs/3f2a.enc").exists());

    // Page restore reported: rows go, a second launch adopts nothing.
    assert_eq!(handover::finish(&next, true, now + 1), "done");
    assert_eq!(handover::take_pending(&next), Value::Null);
    std::fs::write(next.join("store.key"), b"x").unwrap();
    assert_eq!(handover::plan(true, Some(&export), now + 2), Plan::Skip("next_profile_in_use"));
}

#[test]
fn a_crash_before_the_key_commit_adopts_again_on_the_next_launch() {
    let f = fixture();
    let key = master(&f);
    let now = f["createdAt"].as_u64().unwrap() + 1;
    let (_t, el, next) = electron_profile("crash", &f);
    let export = std::fs::read(el.join(handover::EXPORT_FILE)).unwrap();
    let Plan::Adopt(ex) = handover::plan(false, Some(&export), now) else { panic!() };
    // The key write fails (as if the process died there): nothing is committed.
    assert!(handover::adopt(&ex, &el, &next, &key, now, |_| Err("killed".into())).is_err());
    assert!(el.join(handover::EXPORT_FILE).exists(), "export not spent");
    // Second launch: still fresh, same export, adopts cleanly over the partial copy.
    let Plan::Adopt(ex) = handover::plan(next.join("store.key").exists(), Some(&export), now + 5) else { panic!() };
    let a = handover::adopt(&ex, &el, &next, &key, now + 5, |_| Ok(())).unwrap();
    assert_eq!((a.vault_entries, a.rows, a.files.files), (10, 7, 4));
}

#[test]
fn an_export_electron_outlived_is_refused_and_marked_failed() {
    let f = fixture();
    let key = master(&f);
    let now = f["createdAt"].as_u64().unwrap() + 1;
    let (_t, el, next) = electron_profile("outlived", &f);
    // Electron ran again after writing the export (installer never started): its vault moved on.
    let mut v = Vault::open(Some(el.join("secure-store.json")), Some(key)).unwrap();
    v.set("signed_prekey_priv_2", "new").unwrap();
    v.flush().unwrap();
    let export = std::fs::read(el.join(handover::EXPORT_FILE)).unwrap();
    let Plan::Adopt(ex) = handover::plan(false, Some(&export), now) else { panic!() };
    assert_eq!(handover::adopt(&ex, &el, &next, &key, now, |_| panic!("must not commit")).unwrap_err(), "vault_changed_since_export");
    // Next's host then marks it failed (and goes back to Electron when it can).
    handover::mark_export_failed(&el, now);
    assert!(!el.join(handover::EXPORT_FILE).exists());
    assert!(!next.join("store.key").exists());
    assert_eq!(handover::on_failure(true), handover::OnFailure::BackToElectron);
    assert_eq!(handover::on_failure(false), handover::OnFailure::StartFresh);
}
