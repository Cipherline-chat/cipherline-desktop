//! The reader against an IndexedDB written by a real Electron (tests/fixtures/electron-idb/generate.cjs):
//! overwrites, a delete, unicode keys, values big enough to be moved into blob files and compressed.
use cl_host::electron_idb::read_kv_rows;
use std::collections::HashMap;
use std::path::Path;

fn bytes(n: usize, seed: u32) -> Vec<u8> {
    let mut x = f64::from(seed);
    (0..n)
        .map(|_| {
            // The generator's JS: (x * 1103515245 + 12345) >>> 0, in doubles.
            x = (x * 1_103_515_245.0 + 12_345.0).rem_euclid(4_294_967_296.0).trunc();
            ((x as u32) >> 24) as u8
        })
        .collect()
}

#[test]
fn reads_every_record_exactly_as_the_page_wrote_it() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/electron-idb");
    let rows: HashMap<String, (Option<String>, Vec<u8>)> = read_kv_rows(&dir).unwrap().into_iter().map(|r| (r.k, (r.o, r.b))).collect();
    let user = |u: &str, b: Vec<u8>| (Some(u.to_string()), b);
    assert_eq!(rows["master-row"], (None, bytes(40, 1)));
    assert_eq!(rows["will-be-overwritten"], user("user-2", bytes(70_000, 6)));
    assert!(!rows.contains_key("deleted-row"));
    assert_eq!(rows["ünïcode-key-😀"], user("user-ünï-😀", bytes(300, 4)));
    assert_eq!(rows["big-random"], user("user-1", bytes(90_000, 5)));
    assert_eq!(rows["big-compressible"], user("user-1", vec![7; 3_000_000]));
    assert_eq!(rows["empty"], user("user-1", Vec::new()));
    // Written 300 times over 120 keys: the last write of each wins.
    for i in 0..120usize {
        let last = if i + 240 < 300 { i + 240 } else { i + 120 };
        assert_eq!(rows[&format!("many-{i}")], user("user-1", vec![100 + (last % 120) as u8; 20_000]), "many-{i}");
    }
    assert_eq!(rows.len(), 6 + 120);
}

#[test]
fn a_folder_without_the_database_is_an_error_not_an_empty_restore() {
    assert!(read_kv_rows(&std::env::temp_dir().join("cl-no-such-profile")).is_err());
}

mod restore {
    use cl_host::restore::{self, Found};
    use cl_host::storage_location::read_pointer;
    use cl_host::vault::Vault;
    use std::path::{Path, PathBuf};

    const KEY: [u8; 32] = [9; 32];

    /// X/Cipherline as the classic app leaves it: the real IndexedDB, a sealed vault, a key file.
    fn classic(name: &str) -> (PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("cl-restore-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let dir = root.join("X").join("Cipherline");
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/electron-idb/IndexedDB");
        for sub in ["http_127.0.0.1_42917.indexeddb.leveldb", "http_127.0.0.1_42917.indexeddb.blob/1/00"] {
            let to = dir.join("IndexedDB").join(sub);
            std::fs::create_dir_all(&to).unwrap();
            for f in std::fs::read_dir(fixture.join(sub)).unwrap() {
                let f = f.unwrap();
                std::fs::copy(f.path(), to.join(f.file_name())).unwrap();
            }
        }
        std::fs::write(dir.join("store.key"), b"wrapped-for-another-computer").unwrap();
        let mut v = Vault::open(Some(dir.join("secure-store.json")), Some(KEY)).unwrap();
        v.set("device", "identity").unwrap();
        v.flush().unwrap();
        (root, dir)
    }

    #[test]
    fn a_classic_folder_is_brought_across_and_left_untouched() {
        let (root, dir) = classic("ok");
        assert_eq!(restore::locate(&root.join("X")), Some(Found::Classic { dir: dir.clone() }));
        let boot = root.join("boot");
        let before = std::fs::read(dir.join("secure-store.json")).unwrap();
        restore::restore_classic(&boot, &dir, &KEY, 5, |t, k| {
            std::fs::write(t.join("store.key"), k).map_err(|e| e.to_string())
        })
        .unwrap();
        let target = root.join("X").join("Cipherline-Next");
        assert_eq!(read_pointer(&boot).unwrap().unwrap().path, target.to_string_lossy());
        assert_eq!(std::fs::read(target.join("store.key")).unwrap(), KEY);
        assert!(target.join(restore::RESTORED_FILE).exists());
        assert_eq!(cl_host::handover::take_pending(&target).as_array().unwrap().len(), 126);
        assert_eq!(std::fs::read(dir.join("secure-store.json")).unwrap(), before);
        // Next time the same pick finds Next's own folder.
        assert_eq!(restore::locate(&root.join("X")), Some(Found::Next { dir: target }));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_wrong_recovery_key_changes_nothing() {
        let (root, dir) = classic("wrong");
        let boot = root.join("boot");
        let r = restore::restore_classic(&boot, &dir, &[1; 32], 5, |_, _| panic!("must not store a wrong key"));
        assert_eq!(r.unwrap_err(), "wrong-key");
        assert!(!root.join("X").join("Cipherline-Next").exists());
        assert!(read_pointer(&boot).unwrap().is_none());
        let _ = std::fs::remove_dir_all(&root);
    }
}
