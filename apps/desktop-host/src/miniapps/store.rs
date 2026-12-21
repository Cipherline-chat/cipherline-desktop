//! The app cache on the member's device (contract 3.4, security-review M7, M12): Electron's `electron/miniapps/cache.ts`
//! with the same layout, so the rules (and a Settings → Storage figure) are the same on both desktops.
//!
//! ```text
//! <root>/cache/<bundle_hash>/{release.json, meta.json, files/<path>}   verified bundles
//! <root>/files/<install_id>/<name>                                     sealed shelf files
//! <root>/settings.json                                                 { budget_bytes }
//! ```
//! One budget covers both (200 MB default, 50 MB-2 GB). Eviction ([`super::cache::evict`]): anything unused for 30 days,
//! then least recently used first while over budget; a bundle a frame has open is never evicted. Every file is
//! re-hashed (and the release signature re-checked) the first time a bundle is opened per app start; a mismatch deletes
//! the bundle so it is fetched again.
use super::cache::{clamp_budget, evict, Entry, DEFAULT_BUDGET};
use super::errors::{err, HostResult, BAD_INPUT, BAD_RELEASE, HASH_MISMATCH};
use super::release::{verify_file_bytes, verify_record, Release, VerifyOptions};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const TOUCH_THROTTLE_MS: i64 = 60_000;
static SHELF_INSTALL_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^[A-Za-z0-9-]{1,64}$").unwrap());
static SHELF_NAME_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^[A-Za-z0-9._-]{1,128}$").unwrap());

fn is_hash(h: &str) -> bool {
    h.len() == 64 && h.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn mtime_ms(p: &Path) -> Option<i64> {
    let t = fs::metadata(p).ok()?.modified().ok()?;
    Some(t.duration_since(UNIX_EPOCH).ok()?.as_millis() as i64)
}
fn set_mtime(p: &Path, ms: i64) {
    if let Ok(f) = fs::OpenOptions::new().write(true).open(p) {
        let _ = f.set_modified(UNIX_EPOCH + Duration::from_millis(ms.max(0) as u64));
    }
}

enum Kind {
    Bundle,
    Shelf,
}
struct Item {
    kind: Kind,
    key: String,
    path: PathBuf,
    bytes: u64,
    last_used: i64,
}

pub struct AppCache {
    root: PathBuf,
    now: Box<dyn Fn() -> i64 + Send + Sync>,
    pins: HashMap<String, u32>,
    verified_this_run: HashSet<String>,
    last_touch: HashMap<String, i64>,
}

impl AppCache {
    pub fn new(root: PathBuf, now: Box<dyn Fn() -> i64 + Send + Sync>) -> Self {
        AppCache { root, now, pins: HashMap::new(), verified_this_run: HashSet::new(), last_touch: HashMap::new() }
    }
    pub fn root(&self) -> &Path {
        &self.root
    }

    fn bundle_dir(&self, h: &str) -> HostResult<PathBuf> {
        if !is_hash(h) {
            return Err(err(BAD_INPUT, "bundle hash"));
        }
        Ok(self.root.join("cache").join(h))
    }
    fn shelf_root(&self) -> PathBuf {
        self.root.join("files")
    }

    // ---- budget ------------------------------------------------------------
    pub fn budget(&self) -> u64 {
        fs::read(self.root.join("settings.json"))
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .and_then(|v| v.get("budget_bytes").and_then(Value::as_f64))
            .filter(|f| f.is_finite())
            .map(|f| clamp_budget(f.max(0.0) as u64))
            .unwrap_or(DEFAULT_BUDGET)
    }
    pub fn set_budget(&mut self, bytes: f64) -> HostResult<u64> {
        if !bytes.is_finite() {
            return Err(err(BAD_INPUT, "budget"));
        }
        let v = clamp_budget(bytes.max(0.0).floor() as u64);
        fs::create_dir_all(&self.root).map_err(|_| err(BAD_INPUT, "cache folder"))?;
        fs::write(self.root.join("settings.json"), json!({ "budget_bytes": v }).to_string()).map_err(|_| err(BAD_INPUT, "cache settings"))?;
        self.sweep();
        Ok(v)
    }

    // ---- pins --------------------------------------------------------------
    pub fn pin(&mut self, h: &str) {
        *self.pins.entry(h.to_owned()).or_default() += 1;
    }
    pub fn unpin(&mut self, h: &str) {
        if let Some(n) = self.pins.get_mut(h) {
            *n -= 1;
            if *n == 0 {
                self.pins.remove(h);
            }
        }
    }
    pub fn is_pinned(&self, h: &str) -> bool {
        self.pins.contains_key(h)
    }

    // ---- store / open --------------------------------------------------------
    /// Verify every file against the signed record and install the bundle atomically (temp dir, rename).
    pub fn store(&mut self, record: &Value, files: &HashMap<String, Vec<u8>>, o: &VerifyOptions) -> HostResult<Release> {
        self.store_with(record, files, o, None)
    }

    /// [`AppCache::store`] for a "Not reviewed" app (S5) when `developer_key` is set: the record must verify against that
    /// one key only (never the Cipherline keys), and a `developer.json` sidecar marks the bundle as developer-signed.
    pub fn store_with(&mut self, record: &Value, files: &HashMap<String, Vec<u8>>, o: &VerifyOptions, developer_key: Option<&str>) -> HostResult<Release> {
        let dk: Vec<String> = developer_key.map(|k| vec![k.to_owned()]).unwrap_or_default();
        let o = if developer_key.is_some() { VerifyOptions { pubkeys: &dk, revoked: o.revoked, windows: o.windows, now_ms: o.now_ms } } else { VerifyOptions { pubkeys: o.pubkeys, revoked: o.revoked, windows: o.windows, now_ms: o.now_ms } };
        let rec = verify_record(record, &o)?;
        for f in &rec.files {
            let b = files.get(&f.path).ok_or_else(|| err(HASH_MISMATCH, format!("{} was not delivered", f.path)))?;
            verify_file_bytes(&rec, &f.path, b)?;
        }
        if files.len() != rec.files.len() {
            return Err(err(HASH_MISMATCH, "extra files delivered"));
        }
        let dest = self.bundle_dir(&rec.bundle_hash)?;
        let tmp = PathBuf::from(format!("{}.tmp-{}-{}", dest.display(), std::process::id(), (self.now)()));
        let _ = fs::remove_dir_all(&tmp);
        let write = || -> std::io::Result<()> {
            for f in &rec.files {
                let p = f.path.split('/').fold(tmp.join("files"), |acc, s| acc.join(s));
                fs::create_dir_all(p.parent().expect("has parent"))?;
                fs::write(&p, &files[&f.path])?;
            }
            let bytes: u64 = rec.files.iter().map(|f| f.bytes).sum();
            fs::write(tmp.join("release.json"), serde_json::to_vec(&rec.raw)?)?;
            fs::write(tmp.join("meta.json"), json!({ "last_used": (self.now)(), "bytes": bytes }).to_string())?;
            if let Some(k) = developer_key {
                fs::write(tmp.join("developer.json"), json!({ "key": k }).to_string())?;
            }
            let _ = fs::remove_dir_all(&dest);
            fs::create_dir_all(dest.parent().expect("has parent"))?;
            fs::rename(&tmp, &dest)
        };
        if let Err(e) = write() {
            let _ = fs::remove_dir_all(&tmp);
            return Err(err(BAD_INPUT, format!("cache write failed ({})", e.kind())));
        }
        self.verified_this_run.insert(rec.bundle_hash.clone());
        self.sweep();
        Ok(rec)
    }

    /// A cached bundle's verified release record, or None (not cached, or it failed a check and was deleted).
    pub fn open(&mut self, h: &str, o: &VerifyOptions) -> HostResult<Option<Release>> {
        self.open_with(h, o, None)
    }

    /// The developer key a cached bundle was stored with (None = Cipherline-signed).
    pub fn developer_key_of(&self, h: &str) -> Option<String> {
        let b = fs::read(self.bundle_dir(h).ok()?.join("developer.json")).ok()?;
        serde_json::from_slice::<Value>(&b).ok()?.get("key")?.as_str().map(str::to_owned)
    }

    /// [`AppCache::open`]; a developer-signed bundle verifies against its own key only, and with `expect_developer_key`
    /// set the stored key must be exactly that one (otherwise the bundle is dropped and None comes back, as Electron).
    pub fn open_with(&mut self, h: &str, o: &VerifyOptions, expect_developer_key: Option<&str>) -> HostResult<Option<Release>> {
        let dir = self.bundle_dir(h)?;
        let raw = match fs::read(dir.join("release.json")) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => {
                self.remove(h);
                return Ok(None);
            }
        };
        let dev = self.developer_key_of(h);
        if expect_developer_key.is_some() && dev.as_deref() != expect_developer_key {
            self.remove(h);
            return Ok(None);
        }
        let dk: Vec<String> = dev.iter().cloned().collect();
        let vo = if dev.is_some() { VerifyOptions { pubkeys: &dk, revoked: o.revoked, windows: o.windows, now_ms: o.now_ms } } else { VerifyOptions { pubkeys: o.pubkeys, revoked: o.revoked, windows: o.windows, now_ms: o.now_ms } };
        let rec = serde_json::from_slice::<Value>(&raw)
            .map_err(|_| err(BAD_RELEASE, "not JSON"))
            .and_then(|v| verify_record(&v, &vo))
            .and_then(|r| if r.bundle_hash == h { Ok(r) } else { Err(err(BAD_RELEASE, "directory/hash differ")) });
        let rec = match rec {
            Ok(r) => r,
            Err(_) => {
                self.remove(h);
                return Ok(None);
            }
        };
        if !self.verified_this_run.contains(h) {
            let all_ok = rec.files.iter().all(|f| {
                let p = f.path.split('/').fold(dir.join("files"), |acc, s| acc.join(s));
                fs::read(&p).ok().is_some_and(|b| verify_file_bytes(&rec, &f.path, &b).is_ok())
            });
            if !all_ok {
                self.remove(h);
                return Ok(None);
            }
            self.verified_this_run.insert(h.to_owned());
        }
        self.touch(h);
        Ok(Some(rec))
    }

    /// One file of a bundle that [`AppCache::open`] accepted. Only paths in the signed list exist.
    pub fn read_file(&self, rec: &Release, p: &str) -> Option<Vec<u8>> {
        if !rec.files.iter().any(|f| f.path == p) {
            return None;
        }
        let dir = self.bundle_dir(&rec.bundle_hash).ok()?;
        fs::read(p.split('/').fold(dir.join("files"), |acc, s| acc.join(s))).ok()
    }

    fn touch(&mut self, h: &str) {
        let t = (self.now)();
        if t - self.last_touch.get(h).copied().unwrap_or(0) < TOUCH_THROTTLE_MS {
            return;
        }
        self.last_touch.insert(h.to_owned(), t);
        let Ok(dir) = self.bundle_dir(h) else { return };
        let mp = dir.join("meta.json");
        if let Some(mut m) = fs::read(&mp).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) {
            m["last_used"] = json!(t);
            let _ = fs::write(&mp, m.to_string());
        }
    }

    pub fn remove(&mut self, h: &str) {
        self.verified_this_run.remove(h);
        if let Ok(d) = self.bundle_dir(h) {
            let _ = fs::remove_dir_all(d);
        }
    }

    // ---- shelf files (sealed; opened on use) -----------------------------------
    fn shelf_path(&self, install_id: &str, name: &str) -> HostResult<PathBuf> {
        if !SHELF_INSTALL_RE.is_match(install_id) || !SHELF_NAME_RE.is_match(name) || name.starts_with('.') {
            return Err(err(BAD_INPUT, "shelf file name"));
        }
        Ok(self.shelf_root().join(install_id).join(name))
    }
    pub fn put_shelf(&mut self, install_id: &str, name: &str, sealed: &[u8]) -> HostResult<()> {
        let p = self.shelf_path(install_id, name)?;
        fs::create_dir_all(p.parent().expect("has parent")).map_err(|_| err(BAD_INPUT, "shelf folder"))?;
        fs::write(&p, sealed).map_err(|_| err(BAD_INPUT, "shelf write"))?;
        set_mtime(&p, (self.now)()); // recency for LRU uses the cache's clock
        self.sweep();
        Ok(())
    }
    pub fn get_shelf(&self, install_id: &str, name: &str) -> HostResult<Option<Vec<u8>>> {
        let p = self.shelf_path(install_id, name)?;
        Ok(fs::read(&p).ok().inspect(|_| set_mtime(&p, (self.now)())))
    }
    pub fn remove_install_shelf(&mut self, install_id: &str) -> HostResult<()> {
        self.shelf_path(install_id, "x")?;
        let _ = fs::remove_dir_all(self.shelf_root().join(install_id));
        Ok(())
    }

    // ---- accounting and eviction ------------------------------------------------
    fn items(&self) -> Vec<Item> {
        let mut out = Vec::new();
        let cache_dir = self.root.join("cache");
        for name in read_dir_names(&cache_dir) {
            let dir = cache_dir.join(&name);
            if !is_hash(&name) {
                let _ = fs::remove_dir_all(&dir); // stray temp dirs
                continue;
            }
            match fs::read(dir.join("meta.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) {
                Some(m) => out.push(Item {
                    kind: Kind::Bundle,
                    key: name,
                    path: dir,
                    bytes: m["bytes"].as_f64().unwrap_or(0.0).max(0.0) as u64,
                    last_used: m["last_used"].as_f64().unwrap_or(0.0) as i64,
                }),
                None => {
                    let _ = fs::remove_dir_all(&dir);
                }
            }
        }
        let shelf = self.shelf_root();
        for inst in read_dir_names(&shelf) {
            for name in read_dir_names(&shelf.join(&inst)) {
                let p = shelf.join(&inst).join(&name);
                if let Ok(md) = fs::metadata(&p) {
                    out.push(Item { kind: Kind::Shelf, key: format!("{inst}/{name}"), bytes: md.len(), last_used: mtime_ms(&p).unwrap_or(0), path: p });
                }
            }
        }
        out
    }

    /// The 30-day and budget sweep. Returns how many entries went.
    pub fn sweep(&mut self) -> usize {
        let items = self.items();
        let entries: Vec<Entry> = items
            .iter()
            .map(|i| Entry { id: i.key.clone(), bytes: i.bytes, last_used_ms: i.last_used, in_use: matches!(i.kind, Kind::Bundle) && self.is_pinned(&i.key) })
            .collect();
        let gone = evict(&entries, self.budget(), (self.now)());
        for id in &gone {
            if let Some(i) = items.iter().find(|i| &i.key == id) {
                match i.kind {
                    Kind::Bundle => {
                        let _ = fs::remove_dir_all(&i.path);
                        self.verified_this_run.remove(&i.key);
                    }
                    Kind::Shelf => {
                        let _ = fs::remove_file(&i.path);
                    }
                }
            }
        }
        gone.len()
    }

    /// Electron's `CacheStatus`.
    pub fn status(&self) -> Value {
        let items = self.items();
        let mut bundles = Vec::new();
        for i in items.iter().filter(|i| matches!(i.kind, Kind::Bundle)) {
            if let Some(r) = fs::read(i.path.join("release.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) {
                bundles.push(json!({
                    "bundle_hash": i.key, "app_id": r["app_id"], "version": r["version"], "bytes": i.bytes,
                    "last_used": i.last_used, "in_use": self.is_pinned(&i.key),
                }));
            }
        }
        let shelf: u64 = items.iter().filter(|i| matches!(i.kind, Kind::Shelf)).map(|i| i.bytes).sum();
        json!({ "used_bytes": items.iter().map(|i| i.bytes).sum::<u64>(), "budget_bytes": self.budget(), "bundles": bundles, "shelf_bytes": shelf })
    }

    /// "Clear app cache" in Settings → Storage: everything not in use.
    pub fn clear(&mut self) {
        for i in self.items() {
            match i.kind {
                Kind::Bundle if self.is_pinned(&i.key) => {}
                Kind::Bundle => {
                    let _ = fs::remove_dir_all(&i.path);
                    self.verified_this_run.remove(&i.key);
                }
                Kind::Shelf => {
                    let _ = fs::remove_file(&i.path);
                }
            }
        }
    }
}

fn read_dir_names(d: &Path) -> Vec<String> {
    fs::read_dir(d).map(|it| it.filter_map(|e| e.ok()?.file_name().into_string().ok()).collect()).unwrap_or_default()
}

pub fn system_now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::miniapps::release::tests::{key, pk, signed};
    use std::sync::atomic::{AtomicI64, Ordering};
    use std::sync::Arc;

    const DAY: i64 = 86_400_000;
    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cl-miniapps-store-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        d
    }
    fn cache(name: &str) -> (AppCache, Arc<AtomicI64>) {
        let clock = Arc::new(AtomicI64::new(100 * DAY));
        let c2 = clock.clone();
        (AppCache::new(tmp(name), Box::new(move || c2.load(Ordering::SeqCst))), clock)
    }

    #[test]
    fn store_open_read_and_tamper_deletes() {
        let (mut c, _) = cache("tamper");
        let keys = pk(1);
        let o = VerifyOptions { pubkeys: &keys, revoked: None, ..Default::default() };
        let (v, files) = signed(&key(1), &[("app.js", b"x=1")]);
        let map: HashMap<String, Vec<u8>> = files.into_iter().collect();
        let rec = c.store(&v, &map, &o).unwrap();
        assert_eq!(c.read_file(&rec, "app.js").unwrap(), b"x=1");
        assert!(c.read_file(&rec, "../release.json").is_none());
        // a missing file and an extra file are refused
        let mut less = map.clone();
        less.remove("app.js");
        assert_eq!(c.store(&v, &less, &o).unwrap_err().code, HASH_MISMATCH);
        let mut more = map.clone();
        more.insert("x.js".into(), b"1".to_vec());
        assert_eq!(c.store(&v, &more, &o).unwrap_err().code, HASH_MISMATCH);
        // first open of a new run re-hashes: change a byte on disk → bundle deleted, None
        let (mut c2, _) = (AppCache::new(c.root().to_path_buf(), Box::new(|| 100 * DAY)), ());
        let h = rec.bundle_hash.clone();
        fs::write(c.root().join("cache").join(&h).join("files").join("app.js"), b"x=2").unwrap();
        assert!(c2.open(&h, &o).unwrap().is_none());
        assert!(!c.root().join("cache").join(&h).exists());
        // a key the run no longer trusts also deletes it
        let rec = c.store(&v, &map, &o).unwrap();
        let other = pk(2);
        let mut c3 = AppCache::new(c.root().to_path_buf(), Box::new(|| 100 * DAY));
        assert!(c3.open(&rec.bundle_hash, &VerifyOptions { pubkeys: &other, revoked: None, ..Default::default() }).unwrap().is_none());
        assert_eq!(c.open(&"0".repeat(63), &o).unwrap_err().code, BAD_INPUT);
    }

    #[test]
    fn shelf_budget_eviction_and_pins() {
        let (mut c, clock) = cache("evict");
        let keys = pk(1);
        let o = VerifyOptions { pubkeys: &keys, revoked: None, ..Default::default() };
        let (v, files) = signed(&key(1), &[]);
        let rec = c.store(&v, &files.into_iter().collect(), &o).unwrap();
        c.pin(&rec.bundle_hash);
        c.put_shelf("inst-1", "f1.bin", &[1u8; 1000]).unwrap();
        assert_eq!(c.get_shelf("inst-1", "f1.bin").unwrap().unwrap().len(), 1000);
        assert_eq!(c.put_shelf("../x", "a", b"").unwrap_err().code, BAD_INPUT);
        assert_eq!(c.put_shelf("i", ".hidden", b"").unwrap_err().code, BAD_INPUT);
        // 31 days later: the shelf file is stale and goes, the pinned bundle stays
        clock.store(131 * DAY, Ordering::SeqCst);
        assert_eq!(c.sweep(), 1);
        assert!(c.get_shelf("inst-1", "f1.bin").unwrap().is_none());
        assert!(c.root().join("cache").join(&rec.bundle_hash).exists());
        // unpinned and stale: it goes too
        c.unpin(&rec.bundle_hash);
        assert_eq!(c.sweep(), 1);
        let s = c.status();
        assert_eq!(s["used_bytes"], 0);
        assert_eq!(c.set_budget(1.0).unwrap(), crate::miniapps::cache::MIN_BUDGET);
        assert_eq!(c.status()["budget_bytes"], crate::miniapps::cache::MIN_BUDGET);
    }
}
