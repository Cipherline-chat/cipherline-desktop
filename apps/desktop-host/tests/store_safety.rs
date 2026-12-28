//! The safe copy of the message store on this machine's own file system (CI runs this on Windows). The full list of
//! cases is `apps/desktop/electron/store-safety.test.ts`, run against this code with `examples/store_safety_rig.rs`.

use cl_host::leveldb_files::{heal_store, list_store, masked_crc, read_index, scan_log, table_reads, LogState};
use cl_host::store_safety::{Info, LoadReport, LoadStatus, NoticeKind, Options, StoreSafety, Verdict, REFRESH_MS};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

const FOLDER: &str = "http_127.0.0.1_42937";

fn varint(mut n: u64) -> Vec<u8> {
    let mut b = Vec::new();
    while n > 127 {
        b.push(n as u8 | 128);
        n >>= 7;
    }
    b.push(n as u8);
    b
}

/// Entries as LevelDB writes them to a log that is `at` bytes long.
fn log_bytes(entries: &[Vec<u8>], at: usize) -> Vec<u8> {
    let mut out = Vec::new();
    for e in entries {
        let (mut left, mut first) = (&e[..], true);
        while first || !left.is_empty() {
            let mut room = 32768 - (at + out.len()) % 32768;
            if room < 7 {
                out.resize(out.len() + room, 0);
                room = 32768;
            }
            let (body, rest) = left.split_at(left.len().min(room - 7));
            let kind = [[4u8, 3], [1, 2]][usize::from(first)][usize::from(!rest.is_empty())];
            let rec = [&[kind], body].concat();
            out.extend(masked_crc(&rec).to_le_bytes());
            out.extend((body.len() as u16).to_le_bytes());
            out.extend(rec);
            (left, first) = (rest, false);
        }
    }
    out
}

fn batch(seq: u64) -> Vec<u8> {
    [&seq.to_le_bytes()[..], &1u32.to_le_bytes(), &[seq as u8; 200]].concat()
}

fn index_entry(log: u64, next: u64, seq: u64, add: Option<(u64, usize)>) -> Vec<u8> {
    let mut e = [vec![2], varint(log), vec![3], varint(next), vec![4], varint(seq)].concat();
    if let Some((n, size)) = add {
        e.extend([vec![7, 0], varint(n), varint(size as u64), vec![1, b'a', 1, b'z']].concat());
    }
    e
}

fn table(seed: u8) -> Vec<u8> {
    fn block(out: &mut Vec<u8>, b: &[u8]) -> Vec<u8> {
        let handle = [varint(out.len() as u64), varint(b.len() as u64)].concat();
        let all = [b, &[0]].concat();
        out.extend(&all);
        out.extend(masked_crc(&all).to_le_bytes());
        handle
    }
    let list = |hs: &[Vec<u8>]| -> Vec<u8> {
        let mut b: Vec<u8> = hs.iter().enumerate().flat_map(|(i, h)| [vec![0, 1], varint(h.len() as u64), vec![b'a' + i as u8], h.clone()].concat()).collect();
        b.extend([0, 0, 0, 0, 1, 0, 0, 0]);
        b
    };
    let mut out = Vec::new();
    let data: Vec<Vec<u8>> = (0..4).map(|i| block(&mut out, &[seed.wrapping_add(i); 900])).collect();
    let (meta, index) = (block(&mut out, &list(&[])), block(&mut out, &list(&data)));
    let mut foot = [meta, index].concat();
    foot.resize(40, 0);
    foot.extend(0xdb47_7524_8b80_fb57u64.to_le_bytes());
    out.extend(foot);
    out
}

/// A profile with a store in it that is written to and opened the way the engine does.
struct Device {
    dir: PathBuf,
    clock: Arc<AtomicI64>,
    fault: Arc<Mutex<Option<(&'static str, std::io::ErrorKind)>>>,
    said: Arc<Mutex<Vec<String>>>,
}

impl Drop for Device {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl Device {
    fn new() -> Device {
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("cl-store-safety-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        let d = Device { dir, clock: Arc::new(AtomicI64::new(1_798_452_000_000)), fault: Arc::default(), said: Arc::default() };
        d.create();
        d
    }
    fn idb(&self) -> PathBuf {
        self.dir.join("WebView2/EBWebView/Default/IndexedDB")
    }
    fn db(&self) -> PathBuf {
        self.idb().join(format!("{FOLDER}.indexeddb.leveldb"))
    }
    fn blob(&self) -> PathBuf {
        self.idb().join(format!("{FOLDER}.indexeddb.blob"))
    }
    fn safe(&self, p: &str) -> PathBuf {
        self.dir.join("store-safety").join(FOLDER).join(p)
    }
    fn create(&self) {
        std::fs::create_dir_all(self.db()).unwrap();
        let first = [vec![1, 8], b"idb_cmp1".to_vec(), index_entry(0, 2, 0, None)].concat();
        std::fs::write(self.db().join("MANIFEST-000001"), log_bytes(&[first, index_entry(3, 4, 0, None)], 0)).unwrap();
        std::fs::write(self.db().join("CURRENT"), "MANIFEST-000001\n").unwrap();
        std::fs::write(self.db().join("000003.log"), "").unwrap();
        std::fs::write(self.db().join("LOCK"), "").unwrap();
    }
    fn one(&self, end: &str) -> PathBuf {
        self.db().join(list_store(&self.db()).into_iter().rfind(|n| n.starts_with(end) || n.ends_with(end)).unwrap())
    }
    fn seq(&self) -> u64 {
        heal_store(&self.db(), &[], None).unwrap().last_seq
    }
    /// One write and one message file each.
    fn write(&self, n: u64) {
        std::fs::create_dir_all(self.blob().join("1/00")).unwrap();
        for _ in 0..n {
            let seq = self.seq() + 1;
            let log = self.one(".log");
            let mut b = std::fs::read(&log).unwrap();
            b.extend(log_bytes(&[batch(seq)], b.len()));
            std::fs::write(log, b).unwrap();
            let m = self.blob().join(format!("1/00/{seq:x}"));
            let _ = std::fs::remove_file(&m);
            std::fs::write(m, format!("message {seq}").repeat(100)).unwrap();
        }
    }
    /// The log is full: its writes go into a table, and a new log starts.
    fn rotate(&self) {
        let (seq, old, index) = (self.seq(), self.one(".log"), self.one("MANIFEST-"));
        let num: u64 = old.file_stem().unwrap().to_str().unwrap().parse().unwrap();
        let t = table(num as u8);
        std::fs::write(self.db().join(format!("{:06}.ldb", num + 2)), &t).unwrap();
        std::fs::write(self.db().join(format!("{:06}.log", num + 1)), "").unwrap();
        let mut b = std::fs::read(&index).unwrap();
        b.extend(log_bytes(&[index_entry(num + 1, num + 3, seq, Some((num + 2, t.len())))], b.len()));
        std::fs::write(index, b).unwrap();
        std::fs::remove_file(old).unwrap();
    }
    fn messages(&self) -> usize {
        std::fs::read_dir(self.blob().join("1/00")).map_or(0, Iterator::count)
    }
    fn safety(&self) -> StoreSafety {
        let (clock, fault, said) = (self.clock.clone(), self.fault.clone(), self.said.clone());
        clock.fetch_add(1000, Ordering::Relaxed);
        StoreSafety::new(Options {
            profile: self.dir.clone(),
            idb: self.idb(),
            origin: "http://127.0.0.1:42937".into(),
            now: Box::new(move || clock.load(Ordering::Relaxed)),
            log: Box::new(move |l| said.lock().unwrap().push(l.into())),
            fault: Box::new(move |p| match *fault.lock().unwrap() {
                Some((at, kind)) if at == p => Err(kind.into()),
                _ => Ok(()),
            }),
        })
        .unwrap()
    }
    /// One start of the app: the host looks first, then the engine opens the store and the page reports.
    fn start(&self) -> (Verdict, u64, StoreSafety) {
        let s = self.safety();
        s.prepare(false);
        if s.info().lost {
            return (Verdict::Lost, 0, s);
        }
        // As strict as the engine: what it would not open, it deletes.
        let fine = heal_store(&self.db(), &[], None).is_ok_and(|h| !h.changed && !h.lost);
        if !fine {
            let _ = std::fs::remove_dir_all(self.db());
            let _ = std::fs::remove_dir_all(self.blob());
            self.create();
        }
        let records = self.seq();
        let mut v = s.opened(!fine);
        if v == Verdict::Ok {
            let (verdict, job) = s.loaded(LoadReport { status: LoadStatus::Ok, records });
            v = verdict;
            if let Some(job) = job {
                s.run(job);
            }
        }
        (v, if v == Verdict::Ok { records } else { 0 }, s)
    }
    /// 10 writes, a good copy of 8 of them.
    fn used() -> Device {
        let d = Device::new();
        d.write(4);
        d.rotate();
        d.write(4);
        let (v, n, s) = d.start();
        assert_eq!((v, n), (Verdict::Ok, 8));
        d.write(2);
        s.note_now();
        d
    }
}

const QUIET: Info = Info { lost: false, space: false, notice: None, hold: None };

fn flip(file: &Path, at: usize) {
    let mut b = std::fs::read(file).unwrap();
    let end = b.len().min(at + 8);
    b[at..end].iter_mut().for_each(|x| *x ^= 0xff);
    std::fs::write(file, b).unwrap();
}

#[test]
fn message_files_are_linked_and_the_rest_is_copied() {
    let d = Device::used();
    for n in list_store(&d.safe("g1/good")) {
        let copy = std::fs::read(d.safe("g1/good").join(&n)).unwrap();
        assert!(std::fs::read(d.db().join(&n)).unwrap().starts_with(&copy), "{n}");
    }
    // Written in place, a linked file changes in both places and a copied one does not.
    std::fs::write(d.blob().join("1/00/1"), "same file").unwrap();
    assert_eq!(std::fs::read(d.safe("g1/blob/1/00/1")).unwrap(), b"same file");
    let table = d.one(".ldb");
    flip(&table, 100);
    assert!(!table_reads(&std::fs::read(&table).unwrap()));
    assert!(table_reads(&std::fs::read(d.safe("g1/good").join(table.file_name().unwrap())).unwrap()));
}

#[test]
fn damage_that_used_to_delete_everything_loses_nothing() {
    for (what, at) in [("CURRENT", 3), ("MANIFEST-", 20), (".ldb", 500)] {
        for gone in [false, true] {
            let d = Device::used();
            let file = d.one(what);
            if gone { std::fs::remove_file(&file).unwrap() } else { flip(&file, at) }
            let (v, n, s) = d.start();
            assert_eq!((v, n, s.info(), d.messages()), (Verdict::Ok, 10, QUIET, 10), "{what} gone={gone}");
            s.note_now();
            let (v, n, _) = d.start();
            assert_eq!((v, n), (Verdict::Ok, 10), "{what} gone={gone}, the start after it");
        }
    }
}

#[test]
fn a_damaged_or_shorter_log_keeps_what_is_left_and_says_so() {
    for cut in [false, true] {
        let d = Device::used();
        let log = d.one(".log");
        let size = std::fs::metadata(&log).unwrap().len() as usize;
        if cut {
            std::fs::OpenOptions::new().write(true).open(&log).unwrap().set_len(size as u64 / 5).unwrap();
        } else {
            flip(&log, size * 4 / 5);
        }
        let (v, n, s) = d.start();
        assert_eq!(v, Verdict::Ok);
        assert!((8..10).contains(&n), "{n}");
        let i = s.info();
        assert_eq!(i.notice.unwrap().kind, NoticeKind::Cut);
        assert!(i.hold.unwrap().copy_at.is_some());
        d.write(1);
        s.note_now();
        let (v, m, s) = d.start();
        assert_eq!((v, m), (Verdict::Ok, n + 1));
        s.seen_notice();
        s.release_hold();
        assert_eq!(d.start().2.info(), QUIET);
    }
}

#[test]
fn a_store_that_is_gone_or_emptied_is_put_back_from_the_copy() {
    let d = Device::used();
    std::fs::remove_dir_all(d.idb()).unwrap();
    let (v, n, s) = d.start();
    assert_eq!((v, n, d.messages()), (Verdict::Ok, 8, 8));
    assert_eq!(s.info().notice.unwrap().kind, NoticeKind::Restored);

    // The engine found something the look before it did not.
    let d = Device::used();
    let s = d.safety();
    s.prepare(false);
    std::fs::remove_dir_all(d.idb()).unwrap();
    d.create();
    assert_eq!([s.opened(true), s.opened(false)], [Verdict::Restart; 2]);
    let (v, n, _) = d.start();
    assert_eq!((v, n), (Verdict::Ok, 8));
}

#[test]
fn with_nothing_to_put_back_it_says_lost_and_keeps_every_file() {
    let d = Device::new();
    d.write(4);
    d.rotate();
    d.write(40);
    std::fs::write(d.one("MANIFEST-"), "").unwrap();
    for _ in 0..2 {
        assert_eq!(d.start().0, Verdict::Lost);
        assert_eq!(d.messages(), 44);
    }
    let s = d.safety();
    s.prepare(false);
    assert!(s.accept());
    let (v, n, s) = d.start();
    assert_eq!((v, n), (Verdict::Ok, 0));
    assert_eq!(s.info().hold.unwrap().copy_at, None);
    let kept = std::fs::read_dir(&d.dir).unwrap().flatten().find(|e| e.file_name().to_string_lossy().starts_with("store-kept-")).unwrap().path();
    assert_eq!(std::fs::read_dir(kept.join("as-found.blob/1/00")).unwrap().count(), 44);
    // A wipe on purpose removes those too.
    s.forget();
    assert!(!kept.exists() && !d.safe("").exists());
}

#[test]
fn a_full_disk_and_a_disk_without_links() {
    use std::io::ErrorKind::{PermissionDenied, StorageFull};
    for point in ["state", "copy", "pool", "file", "rename"] {
        let d = Device::used();
        *d.fault.lock().unwrap() = Some((point, StorageFull));
        assert_eq!(d.start().1, 10, "{point}");
    }
    for point in ["put", "swap", "swapped"] {
        let d = Device::used();
        flip(&d.one(".ldb"), 500);
        *d.fault.lock().unwrap() = Some((point, StorageFull));
        let (v, _, s) = d.start();
        assert_eq!((v, s.info().space), (Verdict::Lost, true), "{point}");
        *d.fault.lock().unwrap() = None;
        let (v, n, _) = d.start();
        assert!(v == Verdict::Ok && n >= 8, "{point}: {n}");
    }
    let d = Device::new();
    *d.fault.lock().unwrap() = Some(("link", PermissionDenied));
    d.write(4);
    d.rotate();
    d.write(4);
    d.start();
    std::fs::remove_dir_all(d.idb()).unwrap();
    assert_eq!((d.start().1, d.messages()), (8, 8));
}

#[test]
fn a_newer_copy_is_taken_while_the_app_runs() {
    let d = Device::used();
    let (_, _, s) = d.start();
    d.write(1);
    d.clock.fetch_add(REFRESH_MS, Ordering::Relaxed);
    s.tick();
    assert_eq!(heal_store(&d.safe("g1/recent"), &[], None).unwrap().last_seq, 11);
    // A store that is still open in another process is not touched.
    flip(&d.one(".ldb"), 500);
    let before = std::fs::read(d.one(".ldb")).unwrap();
    let s = d.safety();
    s.prepare(true);
    assert!(!s.info().lost);
    assert_eq!(std::fs::read(d.one(".ldb")).unwrap(), before);
}

/// A panic ends a release build, and this runs at every start on files that may hold anything.
#[test]
fn no_bytes_make_it_panic() {
    let d = Device::used();
    let files: Vec<PathBuf> = list_store(&d.db()).into_iter().map(|n| d.db().join(n)).collect();
    let copy = d.safe("g1/good");
    let mut rnd = 0x2545_f491_4f6c_dd1du64;
    let mut next = |n: usize| {
        rnd ^= rnd << 13;
        rnd ^= rnd >> 7;
        rnd ^= rnd << 17;
        (rnd % n.max(1) as u64) as usize
    };
    // The checksums are slow in a build that is not optimised (CI): fewer rounds there, 1 s each ten.
    for round in 0..if cfg!(debug_assertions) { 40 } else { 600 } {
        let file = &files[round % files.len()];
        let good = std::fs::read(file).unwrap();
        let mut b = good.clone();
        match next(4) {
            0 => b.truncate(next(good.len())),
            1 => b = (0..next(400)).map(|_| next(256) as u8).collect(),
            _ => (0..=next(6)).for_each(|_| {
                let at = next(b.len());
                if let Some(x) = b.get_mut(at) {
                    *x = next(256) as u8;
                }
            }),
        }
        // Checksums that match, so that what they cover is looked at too.
        if b.len() > 7 && next(2) == 0 {
            let end = b.len().min(7 + usize::from(u16::from_le_bytes([b[4], b[5]])));
            let crc = masked_crc(&b[6..end]).to_le_bytes();
            b[..4].copy_from_slice(&crc);
        }
        let _ = (read_index(&b), table_reads(&b));
        assert!(scan_log(&b).end <= b.len() && (scan_log(&b).state != LogState::Clean || scan_log(&b).end == b.len()));
        std::fs::write(file, &b).unwrap();
        for copies in [&[][..], &[copy.as_path()][..]] {
            if let Ok(h) = heal_store(&d.db(), copies, None) {
                assert!(h.files.len() >= 2);
            }
        }
        std::fs::write(file, good).unwrap();
    }
}
