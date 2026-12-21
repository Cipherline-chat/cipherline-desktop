use super::*;
use std::path::PathBuf;

const NOW: u64 = 1_800_000_000_000;

struct Dirs { _t: tempdir::Tmp, electron: PathBuf, next: PathBuf }
mod tempdir {
    pub struct Tmp(pub std::path::PathBuf);
    impl Drop for Tmp { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }
}
fn dirs(tag: &str) -> Dirs {
    let root = std::env::temp_dir().join(format!("cl-handover-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let electron = root.join("Cipherline");
    let next = root.join("Cipherline-Next");
    std::fs::create_dir_all(&electron).unwrap();
    Dirs { _t: tempdir::Tmp(root), electron, next }
}
fn electron_vault(d: &Dirs, key: [u8; 32]) -> Vec<u8> {
    let mut v = Vault::open(Some(d.electron.join("secure-store.json")), Some(key)).unwrap();
    v.set("signal_identity", "{\"priv\":\"x\"}").unwrap();
    v.set("channel_key:abc", "k").unwrap();
    v.flush().unwrap();
    std::fs::read(d.electron.join("secure-store.json")).unwrap()
}
fn export_json(vault: Option<&[u8]>, created_at: u64, rows: Value) -> Vec<u8> {
    let h = vault.map(|b| Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect::<String>());
    serde_json::to_vec(&json!({ "v": 1, "createdAt": created_at, "vaultSha256": h, "rows": rows })).unwrap()
}
fn rows2() -> Value {
    json!([{ "k": "cipherline_token", "o": "u1", "b": "AQIDBA==" }, { "k": "theme", "o": null, "b": "BQY=" }])
}

#[test]
fn parse_rejects_every_malformed_shape() {
    let ok = |v: Value| parse_export(&serde_json::to_vec(&v).unwrap());
    let base = || json!({ "v": 1, "createdAt": NOW, "vaultSha256": null, "rows": [] });
    assert!(ok(base()).is_ok());
    let cases: Vec<(Value, &str)> = vec![
        (json!({ "v": 2, "createdAt": NOW, "vaultSha256": null, "rows": [] }), "bad_version"),
        (json!({ "v": 1, "vaultSha256": null, "rows": [] }), "bad_created_at"),
        (json!({ "v": 1, "createdAt": NOW, "vaultSha256": "abc", "rows": [] }), "bad_vault_hash"),
        (json!({ "v": 1, "createdAt": NOW, "vaultSha256": 5, "rows": [] }), "bad_vault_hash"),
        (json!({ "v": 1, "createdAt": NOW, "vaultSha256": null }), "bad_rows"),
        (json!({ "v": 1, "createdAt": NOW, "vaultSha256": null, "rows": [{ "k": "", "o": null, "b": "AA==" }] }), "bad_row_key"),
        (json!({ "v": 1, "createdAt": NOW, "vaultSha256": null, "rows": [{ "k": "a", "o": 3, "b": "AA==" }] }), "bad_row_owner"),
        (json!({ "v": 1, "createdAt": NOW, "vaultSha256": null, "rows": [{ "k": "a", "o": null, "b": "!!" }] }), "bad_row_record"),
        (json!({ "v": 1, "createdAt": NOW, "vaultSha256": null, "rows": [{ "k": "a", "o": null, "b": "" }] }), "bad_row_record"),
        (json!({ "v": 1, "createdAt": NOW, "vaultSha256": null, "rows": [{ "k": "a", "o": null, "b": "AA==" }, { "k": "a", "o": null, "b": "AA==" }] }), "duplicate_row_key"),
    ];
    for (v, want) in cases { assert_eq!(ok(v.clone()), Err(want), "{v}"); }
    assert_eq!(parse_export(b"nope"), Err("not_json"));
}

#[test]
fn plan_skips_unless_fresh_and_recent() {
    let ex = export_json(None, NOW, json!([]));
    assert_eq!(plan(true, Some(&ex), NOW), Plan::Skip("next_profile_in_use"));
    assert_eq!(plan(false, None, NOW), Plan::Skip("no_export"));
    assert!(matches!(plan(false, Some(&ex), NOW), Plan::Adopt(_)));
    assert!(matches!(plan(false, Some(&ex), NOW + MAX_EXPORT_AGE_MS), Plan::Adopt(_)));
    assert_eq!(plan(false, Some(&ex), NOW + MAX_EXPORT_AGE_MS + 1), Plan::Skip("export_stale"));
    assert_eq!(plan(false, Some(&ex), NOW - 5 * 60_000 - 1), Plan::Skip("export_from_future"));
}

#[test]
fn adopt_moves_vault_rows_and_key_then_spends_the_export() {
    let d = dirs("ok");
    let key = [7u8; 32];
    let vb = electron_vault(&d, key);
    let exb = export_json(Some(&vb), NOW, rows2());
    std::fs::write(d.electron.join(EXPORT_FILE), &exb).unwrap();
    let Plan::Adopt(ex) = plan(false, Some(&exb), NOW) else { panic!() };
    let mut stored = None;
    let r = adopt(&ex, &d.electron, &d.next, &key, NOW, |k| { stored = Some(*k); Ok(()) }).unwrap();
    assert_eq!(r, Adopted { vault_entries: 2, rows: 2, files: Carried::default() });
    assert_eq!(stored, Some(key));
    // The vault is byte-identical and opens in Next with the same key.
    assert_eq!(std::fs::read(d.next.join("secure-store.json")).unwrap(), vb);
    let v = Vault::open(Some(d.next.join("secure-store.json")), Some(key)).unwrap();
    assert_eq!(v.get("signal_identity"), Some("{\"priv\":\"x\"}"));
    // Rows come back verbatim for the renderer.
    assert_eq!(take_pending(&d.next), rows2());
    assert_eq!(state(&d.next).as_deref(), Some("pending"));
    // Electron's export is renamed (no second adopt), its vault untouched.
    assert!(!d.electron.join(EXPORT_FILE).exists());
    assert_eq!(std::fs::read(d.electron.join("secure-store.json")).unwrap(), vb);
    assert!(!d.next.join("secure-store.handover-probe.json").exists());
    // Restore reported: pending rows go, state is done.
    assert_eq!(finish(&d.next, true, NOW + 1), "done");
    assert_eq!(take_pending(&d.next), Value::Null);
    assert_eq!(state(&d.next).as_deref(), Some("done"));
}

#[test]
fn failed_restore_keeps_rows_for_a_retry() {
    let d = dirs("retry");
    let exb = export_json(None, NOW, rows2());
    let Plan::Adopt(ex) = plan(false, Some(&exb), NOW) else { panic!() };
    adopt(&ex, &d.electron, &d.next, &[1; 32], NOW, |_| Ok(())).unwrap();
    assert_eq!(finish(&d.next, false, NOW), "restore_failed");
    assert_eq!(take_pending(&d.next), rows2());
}

#[test]
fn a_vault_written_after_the_export_is_refused_and_nothing_commits() {
    let d = dirs("changed");
    let key = [7u8; 32];
    let vb = electron_vault(&d, key);
    let exb = export_json(Some(&vb), NOW, rows2());
    // Electron kept writing after the export.
    let mut v = Vault::open(Some(d.electron.join("secure-store.json")), Some(key)).unwrap();
    v.set("late", "1").unwrap();
    v.flush().unwrap();
    let Plan::Adopt(ex) = plan(false, Some(&exb), NOW) else { panic!() };
    let mut committed = false;
    let e = adopt(&ex, &d.electron, &d.next, &key, NOW, |_| { committed = true; Ok(()) }).unwrap_err();
    assert_eq!(e, "vault_changed_since_export");
    assert!(!committed);
    assert!(!d.next.join("secure-store.json").exists());
}

#[test]
fn the_wrong_master_key_is_refused_before_commit() {
    let d = dirs("wrongkey");
    let vb = electron_vault(&d, [7u8; 32]);
    let exb = export_json(Some(&vb), NOW, rows2());
    let Plan::Adopt(ex) = plan(false, Some(&exb), NOW) else { panic!() };
    let mut committed = false;
    let e = adopt(&ex, &d.electron, &d.next, &[8u8; 32], NOW, |_| { committed = true; Ok(()) }).unwrap_err();
    assert!(e.starts_with("vault_key_mismatch: 0/2"), "{e}");
    assert!(!committed);
    assert!(!d.next.join("secure-store.json").exists());
    assert!(!d.next.join("secure-store.handover-probe.json").exists());
}

#[test]
fn a_key_write_failure_leaves_the_profile_fresh_for_a_retry() {
    let d = dirs("keyfail");
    let exb = export_json(None, NOW, rows2());
    std::fs::write(d.electron.join(EXPORT_FILE), &exb).unwrap();
    let Plan::Adopt(ex) = plan(false, Some(&exb), NOW) else { panic!() };
    assert!(adopt(&ex, &d.electron, &d.next, &[1; 32], NOW, |_| Err("denied".into())).is_err());
    // Export not spent, so the next launch (still no store.key) adopts again.
    assert!(d.electron.join(EXPORT_FILE).exists());
    assert!(!d.next.join("store.key").exists());
}

#[test]
fn missing_or_unexpected_vault_is_refused() {
    let d = dirs("vaultstate");
    let key = [7u8; 32];
    let exb = export_json(Some(b"{}"), NOW, json!([]));
    let Plan::Adopt(ex) = plan(false, Some(&exb), NOW) else { panic!() };
    assert_eq!(adopt(&ex, &d.electron, &d.next, &key, NOW, |_| Ok(())).unwrap_err(), "vault_missing");
    electron_vault(&d, key);
    let exb = export_json(None, NOW, json!([]));
    let Plan::Adopt(ex) = plan(false, Some(&exb), NOW) else { panic!() };
    assert_eq!(adopt(&ex, &d.electron, &d.next, &key, NOW, |_| Ok(())).unwrap_err(), "vault_appeared_since_export");
}

const LOCAL: &str = r"C:\Users\a\AppData\Local";

fn entry(n: &str, c: &str) -> (String, String) { (n.to_string(), c.to_string()) }

#[test]
fn picks_only_electrons_uninstaller() {
    let e = entry;
    let pick = |v: &[(String, String)]| pick_electron_uninstaller(v, LOCAL);
    for dir in ["desktop", "cipherline", "Cipherline"] {
        let u = format!(r"{LOCAL}\Programs\{dir}\Uninstall Cipherline.exe");
        assert_eq!(pick(&[e("Cipherline Next", r#""C:\x\uninstall.exe""#), e("Cipherline 0.1.2", &format!("\"{u}\" /currentuser"))]), Some(PathBuf::from(&u)));
        assert_eq!(pick(&[e("Cipherline", &format!("{u} /currentuser"))]), Some(PathBuf::from(&u)));
        assert_eq!(pick(&[e("Cipherline Next", &format!("\"{u}\""))]), None);
        // A planted entry listed first does not hide the real one.
        let evil = e("Cipherline 9.9.9", r#""C:\evil\Uninstall Cipherline.exe""#);
        assert_eq!(pick(&[evil.clone(), e("Cipherline 0.1.2", &format!("\"{u}\""))]), Some(PathBuf::from(&u)));
        assert_eq!(pick(&[evil]), None);
    }
    assert_eq!(pick(&[e("Cipherline 0.1.2", r#""C:\evil\setup.exe" /S"#)]), None);
    assert_eq!(pick(&[]), None);
}

#[test]
fn uninstaller_path_rules() {
    let ok = |p: &str| is_electron_uninstall_path(p, LOCAL);
    assert!(ok(r"C:\Users\a\AppData\Local\Programs\desktop\Uninstall Cipherline.exe"));
    assert!(ok(r"c:\users\A\appdata\local\PROGRAMS\Desktop\uninstall cipherline.exe"));
    assert!(is_electron_uninstall_path(r"C:\Users\a\AppData\Local\Programs\desktop\Uninstall Cipherline.exe", r"C:\Users\a\AppData\Local\"));
    for bad in [
        r"C:\evil\Uninstall Cipherline.exe",
        r"C:\Users\a\AppData\Local\Uninstall Cipherline.exe",
        r"C:\Users\a\AppData\Local\Programs\Uninstall Cipherline.exe",
        r"C:\Users\a\AppData\Local\Programs\evil\Uninstall Cipherline.exe",
        r"C:\Users\a\AppData\Local\Programs\desktop\sub\Uninstall Cipherline.exe",
        r"C:\Users\a\AppData\Local\Programs\desktop\..\..\..\evil\Uninstall Cipherline.exe",
        r"C:\Users\a\AppData\Local\Temp\desktop\Uninstall Cipherline.exe",
        r"C:\Users\a\AppData\Local-evil\Programs\desktop\Uninstall Cipherline.exe",
        r"C:\Users\b\AppData\Local\Programs\desktop\Uninstall Cipherline.exe",
        r"C:\Users\a\AppData\Local\Programs\desktop\evil.exe",
        r"\\server\share\Programs\desktop\Uninstall Cipherline.exe",
        r"Programs\desktop\Uninstall Cipherline.exe",
        "",
    ] { assert!(!ok(bad), "{bad}"); }
    for base in ["", r"\", "C:", r"AppData\Local"] {
        assert!(!is_electron_uninstall_path(&format!(r"{base}\Programs\desktop\Uninstall Cipherline.exe"), base), "{base:?}");
    }
}

#[test]
fn knows_whether_electron_is_installed() {
    let custom = r"D:\Apps\Cipherline\Uninstall Cipherline.exe";
    let entries = [entry("Cipherline 0.1.2", &format!("\"{custom}\""))];
    // registry entry whose uninstaller is there, even in an unusual folder
    assert!(electron_installed(&entries, Some(LOCAL), |p| p == custom));
    // stale entry, nothing on disk
    assert!(!electron_installed(&entries, Some(LOCAL), |_| false));
    // no registry entry, but the app is in its default folder
    assert!(electron_installed(&[], Some(LOCAL), |p| p == r"C:\Users\a\AppData\Local\Programs\desktop\Cipherline.exe"));
    assert!(electron_installed(&[], Some(LOCAL), |p| p == r"C:\Users\a\AppData\Local\Programs\cipherline\Cipherline.exe"));
    // Next's own entry never counts, including once it is itself called "Cipherline"
    let next = [entry("Cipherline Next", r#""C:\n\uninstall.exe""#), entry("Cipherline", r#""C:\n\uninstall.exe""#)];
    assert!(!electron_installed(&next, Some(LOCAL), |p| p == r"C:\n\uninstall.exe"));
    assert!(!electron_installed(&[], None, |_| true));
}

#[test]
fn parses_exports_written_by_electrons_build_export() {
    let f: Value = serde_json::from_str(include_str!("../../tests/fixtures/handover.json")).unwrap();
    let want: Vec<Row> = f["rows"].as_array().unwrap().iter().map(|r| Row {
        k: r["k"].as_str().unwrap().into(),
        o: r["o"].as_str().map(Into::into),
        b: base64::engine::general_purpose::STANDARD.decode(r["b"].as_str().unwrap()).unwrap(),
    }).collect();
    let c = &f["cases"][0];
    let ex = parse_export(c["body"].as_str().unwrap().as_bytes()).unwrap();
    assert_eq!(ex.rows, want);
    assert_eq!(ex.created_at, 1_800_000_000_000);
    let h: [u8; 32] = Sha256::digest(c["vault"].as_str().unwrap().as_bytes()).into();
    assert_eq!(ex.vault_sha256, Some(h));
    let c = &f["cases"][1];
    let ex = parse_export(c["body"].as_str().unwrap().as_bytes()).unwrap();
    assert_eq!((ex.rows.len(), ex.vault_sha256), (0, None));
}

#[test]
fn carries_gifs_sounds_and_window_state_but_never_follows_links() {
    let d = dirs("carry");
    std::fs::create_dir_all(d.electron.join("cipherline-gifs/sub")).unwrap();
    std::fs::create_dir_all(d.electron.join("custom-sounds")).unwrap();
    std::fs::write(d.electron.join("cipherline-gifs/a.enc"), b"aa").unwrap();
    std::fs::write(d.electron.join("cipherline-gifs/sub/b.enc"), b"bbb").unwrap();
    std::fs::write(d.electron.join("custom-sounds/ping.wav"), b"RIFF").unwrap();
    std::fs::write(d.electron.join("window-state.json"), b"{}").unwrap();
    std::fs::write(d.electron.join("secure-store.json.bak"), b"not carried").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink("/etc", d.electron.join("cipherline-gifs/escape")).unwrap();
    let c = carry_files(&d.electron, &d.next);
    assert_eq!((c.files, c.bytes, c.failed), (4, 2 + 3 + 4 + 2, 0));
    assert_eq!(std::fs::read(d.next.join("cipherline-gifs/sub/b.enc")).unwrap(), b"bbb");
    assert!(!d.next.join("cipherline-gifs/escape").exists(), "a link is not followed");
    assert!(!d.next.join("secure-store.json.bak").exists());
    // Repeating is harmless (a retry after a crash before the commit).
    assert_eq!(carry_files(&d.electron, &d.next).files, 4);
    // A huge window-state.json is not taken.
    std::fs::write(d.electron.join("window-state.json"), vec![b' '; 70_000]).unwrap();
    assert_eq!(carry_files(&d.electron, &d.next).files, 3);
    // An Electron profile without these files carries nothing.
    let e = dirs("carry-empty");
    assert_eq!(carry_files(&e.electron, &e.next), Carried::default());
}

#[test]
fn finds_electrons_start_with_windows_by_target() {
    let exe = format!(r"{LOCAL}\Programs\desktop\Cipherline.exe");
    let v = |n: &str, c: &str| (n.to_string(), c.to_string());
    let runs = [
        v("com.cipherline.desktop", &format!("\"{exe}\" --autostart")),
        v("electron.app.Cipherline", &format!("{exe} --autostart")),
        v("CipherlineNext", r#""C:\Users\a\AppData\Local\Cipherline Next\cipherline-next.exe" --hidden"#),
        v("Evil", r#""C:\evil\Cipherline.exe" --autostart"#),
        v("Other", r#""C:\Program Files\Steam\steam.exe" -silent"#),
    ];
    let (names, on) = electron_autostart(&runs, &[], LOCAL);
    assert_eq!(names, vec!["com.cipherline.desktop".to_string(), "electron.app.Cipherline".to_string()]);
    assert!(on);
    // Turned off in Task Manager: both disabled = off; one still enabled = on.
    let both = ["com.cipherline.desktop".to_string(), "ELECTRON.APP.CIPHERLINE".to_string()];
    assert!(!electron_autostart(&runs, &both, LOCAL).1);
    assert!(electron_autostart(&runs, &both[..1], LOCAL).1);
    // No Electron entry: nothing to carry, nothing to remove.
    assert_eq!(electron_autostart(&runs[2..], &[], LOCAL), (vec![], false));
}

#[test]
fn electron_exe_path_rules() {
    assert!(is_electron_exe_path(r"C:\Users\a\AppData\Local\Programs\cipherline\Cipherline.exe", LOCAL));
    assert!(is_electron_exe_path(r"c:\users\a\appdata\local\programs\desktop\cipherline.EXE", LOCAL));
    for bad in [
        r"C:\evil\Cipherline.exe",
        r"C:\Users\a\AppData\Local\Programs\desktop\evil.exe",
        r"C:\Users\a\AppData\Local\Programs\desktop\x\Cipherline.exe",
        r"C:\Users\a\AppData\Local\Programs\desktop\..\..\Cipherline.exe",
        "Cipherline.exe",
        "",
    ] { assert!(!is_electron_exe_path(bad, LOCAL), "{bad}"); }
}

#[test]
fn a_failed_export_is_set_aside_once() {
    let d = dirs("markfail");
    std::fs::write(d.electron.join(EXPORT_FILE), b"{}").unwrap();
    mark_export_failed(&d.electron, NOW);
    assert!(!d.electron.join(EXPORT_FILE).exists());
    assert!(d.electron.join(format!("next-handover.failed-{NOW}.json")).exists());
    mark_export_failed(&d.electron, NOW + 1); // nothing left: harmless
    assert_eq!(on_failure(true), OnFailure::BackToElectron);
    assert_eq!(on_failure(false), OnFailure::StartFresh);
}
