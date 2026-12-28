//! Downloads a release into the cache (contract 3.3), Electron's `electron/miniapps/fetcher.ts`:
//!   GET /v1/miniapps/releases/:release_id         → signed record
//!   GET /v1/miniapps/bundles/:bundle_hash/:path   → one file
//! A self-hosted release (the record has a `host_url`) takes its files from `${host_url}/:path` instead ([`Maker`]),
//! and only once the member agreed to that hostname (docs/plans/apps/hosting.md section 2).
//! The record's signature is checked BEFORE any file is requested; each file is size-capped by the signed list, then
//! hash-checked by the cache. The HTTP client is injected ([`Fetch`]) so this runs in tests without a network.
use super::floor::ReleaseFloor;
use super::domains::{release_domains, unapproved};
use super::errors::{err, HostError, HostResult, BAD_INPUT, BAD_RELEASE, DOMAINS_NOT_APPROVED, FETCH_FAILED, HOST_CONSENT, REVOKED, TOO_LARGE};
use super::release::{verify_record, Release, VerifyOptions};
use super::store::AppCache;
use super::maker::parse_host_url;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

pub const RECORD_MAX_BYTES: usize = 256 * 1024;
const CONCURRENCY: usize = 4;
static UUID_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$").unwrap());

pub struct Fetched {
    pub status: u16,
    pub content_length: Option<u64>,
    pub body: Vec<u8>,
}

/// One GET with the member's bearer token. `max` caps how many body bytes the client may read (it stops at max + 1).
pub trait Fetch: Sync {
    #[allow(clippy::result_unit_err)] // a failed fetch has one meaning (network), the caller maps it to MINIAPP_FETCH_FAILED
    fn get(&self, url: &str, max: u64) -> Result<Fetched, ()>;
}

/// Asks for `url` while `first` runs (one wait instead of two), and hands that answer to the one later `get(url)`.
pub struct Early<'a> {
    inner: &'a dyn Fetch,
    url: String,
    answer: Mutex<Option<Result<Fetched, ()>>>,
}

impl<'a> Early<'a> {
    pub fn new(inner: &'a dyn Fetch, release_id: &str, url: String, first: impl FnOnce()) -> Self {
        let answer = if UUID_RE.is_match(release_id) {
            std::thread::scope(|s| {
                let h = s.spawn(|| inner.get(&url, RECORD_MAX_BYTES as u64));
                first();
                Some(h.join().unwrap_or(Err(())))
            })
        } else {
            first();
            None
        };
        Early { inner, url, answer: Mutex::new(answer) }
    }
}

impl Fetch for Early<'_> {
    fn get(&self, url: &str, max: u64) -> Result<Fetched, ()> {
        if url == self.url {
            if let Some(a) = self.answer.lock().unwrap_or_else(|p| p.into_inner()).take() {
                return a;
            }
        }
        self.inner.get(url, max)
    }
}

/// The API exact origins a release may come from (Electron main.ts `allowedApiOrigins`).
pub fn allowed_api_origins() -> Vec<&'static str> {
    let mut v = vec!["https://api.cipherline.chat", "https://api-staging.cipherline.chat"];
    if cfg!(debug_assertions) {
        v.extend(["http://localhost:3005", "http://127.0.0.1:3005"]);
    }
    v
}

fn encode_segment(s: &str) -> String {
    // paths are `[A-Za-z0-9._-]` per segment (release::valid_path), so this only ever leaves them as they are
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'~') { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

fn get(f: &dyn Fetch, url: &str, max: u64) -> HostResult<Fetched> {
    let r = f.get(url, max).map_err(|_| err(FETCH_FAILED, "network"))?;
    match r.status {
        200 => Ok(r),
        410 => Err(err(REVOKED, "release removed by the server")),
        s => Err(err(FETCH_FAILED, format!("status {s}"))),
    }
}

/// Fetch (or reuse from the cache) and verify one release. `base` is e.g. `https://api.cipherline.chat/v1/miniapps`.
/// The cache lock is taken only for the quick open and the final store, never across the downloads.
pub fn ensure_release(release_id: &str, base: &str, f: &dyn Fetch, cache: &Mutex<AppCache>, o: &VerifyOptions) -> HostResult<Release> {
    ensure_release_with(release_id, base, f, cache, o, None, &[], None)
}

/// What a self-hosted release is downloaded with: `fetch` sends nothing about the member ([`super::maker::MakerHttp`]),
/// and `approved_host` is the hostname they agreed to for this install.
pub struct Maker<'a> {
    pub fetch: &'a dyn Fetch,
    pub approved_host: Option<&'a str>,
}

/// [`ensure_release`] for a "Not reviewed" install (apps-store S5): with `developer_key` the record must verify against
/// that pinned key ONLY (never the Cipherline keys), and every domain a connected app's signed manifest lists must be in
/// `approved_domains` (what the server's admin approved). `floor` = the install this is for and what this device remembers
/// about it: an older release than it already ran is refused before any file is requested.
#[allow(clippy::too_many_arguments)]
pub fn ensure_release_with(
    release_id: &str,
    base: &str,
    f: &dyn Fetch,
    cache: &Mutex<AppCache>,
    o: &VerifyOptions,
    developer_key: Option<&str>,
    approved_domains: &[String],
    floor: Option<(&str, &Mutex<ReleaseFloor>)>,
) -> HostResult<Release> {
    ensure_release_hosted(release_id, base, f, cache, o, developer_key, approved_domains, floor, None)
}

/// [`ensure_release_with`] that can also download a self-hosted release; without `maker` such a release is refused.
#[allow(clippy::too_many_arguments)]
pub fn ensure_release_hosted(
    release_id: &str,
    base: &str,
    f: &dyn Fetch,
    cache: &Mutex<AppCache>,
    o: &VerifyOptions,
    developer_key: Option<&str>,
    approved_domains: &[String],
    floor: Option<(&str, &Mutex<ReleaseFloor>)>,
    maker: Option<Maker>,
) -> HostResult<Release> {
    let dk: Vec<String> = developer_key.map(|k| vec![k.to_owned()]).unwrap_or_default();
    let o = &(if developer_key.is_some() { VerifyOptions { pubkeys: &dk, revoked: o.revoked, windows: o.windows, now_ms: o.now_ms } } else { VerifyOptions { pubkeys: o.pubkeys, revoked: o.revoked, windows: o.windows, now_ms: o.now_ms } });
    if !UUID_RE.is_match(release_id) {
        return Err(err(BAD_INPUT, "release id"));
    }
    let rec = get(f, &format!("{base}/releases/{release_id}"), RECORD_MAX_BYTES as u64)?;
    if rec.body.len() > RECORD_MAX_BYTES {
        return Err(err(TOO_LARGE, "release record"));
    }
    let mut json: Value = serde_json::from_slice(&rec.body).map_err(|_| err(BAD_RELEASE, "not JSON"))?;
    // `host_url` is not part of the signed record (the signed file hashes are what protect the bytes), so it is set aside.
    let host_url = json.as_object_mut().and_then(|o| o.remove("host_url")).filter(|v| !v.is_null());
    let rel = verify_record(&json, o)?;
    if rel.release_id != release_id {
        return Err(err(BAD_RELEASE, "release id differs from the request"));
    }
    if !unapproved(&release_domains(&rel.manifest), approved_domains).is_empty() {
        return Err(err(DOMAINS_NOT_APPROVED, "a website this app reaches was not approved"));
    }
    if let Some((install, marks)) = floor {
        marks.lock().unwrap_or_else(|p| p.into_inner()).check(install, &rel)?;
    }
    let done = |r: Release| {
        if let Some((install, marks)) = floor {
            marks.lock().unwrap_or_else(|p| p.into_inner()).record(install, &rel);
        }
        r
    };
    if let Some(cached) = lock(cache).open_with(&rel.bundle_hash, o, developer_key)? {
        return Ok(done(cached));
    }
    let own = match &host_url {
        None => None,
        Some(v) => Some(v.as_str().and_then(parse_host_url).ok_or_else(|| err(BAD_RELEASE, "host_url"))?),
    };
    // Not one request to the maker's server before the member's yes. The message is the hostname to ask about.
    let maker = match &own {
        None => None,
        Some(h) => {
            if maker.as_ref().and_then(|m| m.approved_host) != Some(h.hostname.as_str()) {
                return Err(err(HOST_CONSENT, h.hostname.clone()));
            }
            maker.map(|m| (m.fetch, h.base.as_str()))
        }
    };

    let queue = Mutex::new(rel.files.clone());
    let got: Mutex<HashMap<String, Vec<u8>>> = Mutex::new(HashMap::new());
    let failure: Mutex<Option<HostError>> = Mutex::new(None);
    std::thread::scope(|s| {
        for _ in 0..CONCURRENCY.min(rel.files.len()) {
            s.spawn(|| loop {
                if failure.lock().unwrap().is_some() {
                    return;
                }
                let Some(file) = queue.lock().unwrap().pop() else { return };
                let path: Vec<String> = file.path.split('/').map(encode_segment).collect();
                let got_file = match maker {
                    None => get(f, &format!("{base}/bundles/{}/{}", rel.bundle_hash, path.join("/")), file.bytes),
                    // Only 200 counts; a maker's 410 is a failed fetch, not the server revoking the release.
                    Some((mf, host)) => match mf.get(&format!("{host}/{}", path.join("/")), file.bytes) {
                        Ok(r) if r.status == 200 => Ok(r),
                        Ok(r) => Err(err(FETCH_FAILED, format!("status {}", r.status))),
                        Err(()) => Err(err(FETCH_FAILED, "network")),
                    },
                };
                let r = got_file.and_then(|r| {
                    if r.content_length.is_some_and(|n| n > file.bytes) || r.body.len() as u64 > file.bytes {
                        return Err(err(TOO_LARGE, format!("{} (signed {} bytes, got {}{})", file.path, file.bytes, r.body.len(), r.content_length.map(|n| format!(", length header {n}")).unwrap_or_default())));
                    }
                    Ok(r.body)
                });
                match r {
                    Ok(b) => {
                        got.lock().unwrap().insert(file.path.clone(), b);
                    }
                    Err(e) => {
                        failure.lock().unwrap().get_or_insert(e);
                        return;
                    }
                }
            });
        }
    });
    if let Some(e) = failure.into_inner().unwrap() {
        return Err(e);
    }
    let stored = lock(cache).store_with(&json, &got.into_inner().unwrap(), o, developer_key)?; // verifies every hash
    Ok(done(stored))
}

fn lock(c: &Mutex<AppCache>) -> std::sync::MutexGuard<'_, AppCache> {
    c.lock().unwrap_or_else(|p| p.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::miniapps::errors::{BAD_SIGNATURE, HASH_MISMATCH};
    use crate::miniapps::release::tests::{key, manifest, pk, signed, signed_with};
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Fake {
        routes: HashMap<String, (u16, Vec<u8>)>,
        calls: AtomicUsize,
    }
    impl Fetch for Fake {
        fn get(&self, url: &str, _max: u64) -> Result<Fetched, ()> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let (status, body) = self.routes.get(url).cloned().unwrap_or((404, vec![]));
            Ok(Fetched { status, content_length: Some(body.len() as u64), body })
        }
    }
    const B: &str = "https://api.test/v1/miniapps";

    fn setup(name: &str, tamper: bool) -> (Fake, Value) {
        let (v, files) = signed(&key(1), &[("js/app.js", b"x=1")]);
        let id = v["release_id"].as_str().unwrap();
        let h = v["bundle_hash"].as_str().unwrap();
        let mut routes = HashMap::new();
        routes.insert(format!("{B}/releases/{id}"), (200, serde_json::to_vec(&v).unwrap()));
        for (p, b) in files {
            let b = if tamper && p == "js/app.js" { b"x=2".to_vec() } else { b };
            routes.insert(format!("{B}/bundles/{h}/{p}"), (200, b));
        }
        let _ = name;
        (Fake { routes, calls: AtomicUsize::new(0) }, v)
    }
    fn cache(name: &str) -> Mutex<AppCache> {
        let d = std::env::temp_dir().join(format!("cl-miniapps-fetch-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        Mutex::new(AppCache::new(d, Box::new(|| 1_000_000)))
    }

    #[test]
    fn fetches_verifies_and_then_serves_from_cache() {
        let (f, v) = setup("ok", false);
        let c = cache("ok");
        let keys = pk(1);
        let o = VerifyOptions { pubkeys: &keys, revoked: None, ..Default::default() };
        let id = v["release_id"].as_str().unwrap();
        let r = ensure_release(id, B, &f, &c, &o).unwrap();
        assert_eq!(r.files.len(), 3);
        assert_eq!(f.calls.load(Ordering::SeqCst), 4);
        ensure_release(id, B, &f, &c, &o).unwrap();
        assert_eq!(f.calls.load(Ordering::SeqCst), 5, "second time: the record only");
    }

    #[test]
    fn refusals() {
        let keys = pk(1);
        let o = VerifyOptions { pubkeys: &keys, revoked: None, ..Default::default() };
        let (f, v) = setup("t", true);
        let id = v["release_id"].as_str().unwrap();
        assert_eq!(ensure_release(id, B, &f, &cache("t"), &o).unwrap_err().code, HASH_MISMATCH);
        // signature checked before any file is requested
        let (f, _) = setup("k", false);
        let other = pk(2);
        assert_eq!(ensure_release(id, B, &f, &cache("k"), &VerifyOptions { pubkeys: &other, revoked: None, ..Default::default() }).unwrap_err().code, BAD_SIGNATURE);
        assert_eq!(f.calls.load(Ordering::SeqCst), 1);
        // id mismatch, bad id, 410
        let other_id = "0e5c4b2a-1111-4222-8333-000000000000";
        let mut f2 = setup("m", false).0;
        f2.routes.insert(format!("{B}/releases/{other_id}"), f2.routes[&format!("{B}/releases/{id}")].clone());
        assert_eq!(ensure_release(other_id, B, &f2, &cache("m"), &o).unwrap_err().code, BAD_RELEASE);
        assert_eq!(ensure_release("../x", B, &f2, &cache("m"), &o).unwrap_err().code, BAD_INPUT);
        f2.routes.insert(format!("{B}/releases/{id}"), (410, vec![]));
        assert_eq!(ensure_release(id, B, &f2, &cache("m"), &o).unwrap_err().code, REVOKED);
    }

    fn routes_for(v: &Value, files: Vec<(String, Vec<u8>)>) -> Fake {
        let id = v["release_id"].as_str().unwrap();
        let h = v["bundle_hash"].as_str().unwrap();
        let mut routes = HashMap::new();
        routes.insert(format!("{B}/releases/{id}"), (200, serde_json::to_vec(v).unwrap()));
        for (p, b) in files {
            routes.insert(format!("{B}/bundles/{h}/{p}"), (200, b));
        }
        Fake { routes, calls: AtomicUsize::new(0) }
    }

    /// Electron's twin: `maker.test.ts`.
    #[test]
    fn a_self_hosted_release_is_downloaded_from_its_maker_only_after_the_yes() {
        use crate::miniapps::errors::HOST_CONSENT;
        const H: &str = "https://apps.example.org/a";
        let (v, files) = signed(&key(1), &[("js/app.js", b"x=1")]);
        let id = v["release_id"].as_str().unwrap().to_owned();
        let record = |host: Value| {
            let mut r = v.clone();
            r["host_url"] = host;
            (200, serde_json::to_vec(&r).unwrap())
        };
        let api = |host: Value| Fake { routes: HashMap::from([(format!("{B}/releases/{id}"), record(host))]), calls: AtomicUsize::new(0) };
        let own = Fake { routes: files.iter().map(|(p, b)| (format!("{H}/{p}"), (200, b.clone()))).collect(), calls: AtomicUsize::new(0) };
        let keys = pk(1);
        let o = VerifyOptions { pubkeys: &keys, revoked: None, ..Default::default() };
        let c = cache("maker");
        let go = |f: &Fake, host: Option<&str>| ensure_release_hosted(&id, B, f, &c, &o, None, &[], None, Some(Maker { fetch: &own, approved_host: host }));
        let f = api(H.into());
        for wrong in [None, Some("other.example.org")] {
            let e = go(&f, wrong).unwrap_err();
            assert_eq!((e.code, e.message.as_str()), (HOST_CONSENT, "apps.example.org"));
        }
        assert_eq!(ensure_release(&id, B, &f, &c, &o).unwrap_err().code, HOST_CONSENT);
        assert_eq!(go(&api("https://10.0.0.1".into()), Some("10.0.0.1")).unwrap_err().code, BAD_RELEASE);
        assert_eq!(go(&api(5.into()), None).unwrap_err().code, BAD_RELEASE);
        assert_eq!(own.calls.load(Ordering::SeqCst), 0, "nothing from the maker without the yes");
        assert_eq!(go(&f, Some("apps.example.org")).unwrap().files.len(), 3);
        assert_eq!(own.calls.load(Ordering::SeqCst), 3);
        // cached: nothing to download, so no question
        go(&f, None).unwrap();
        assert_eq!(own.calls.load(Ordering::SeqCst), 3);
        // `host_url: null` is a Cipherline release
        let (mut plain, _) = setup("null", false);
        let pid = plain.routes.keys().find(|k| k.contains("/releases/")).unwrap().clone();
        let mut r: Value = serde_json::from_slice(&plain.routes[&pid].1).unwrap();
        r["host_url"] = Value::Null;
        plain.routes.insert(pid.clone(), (200, serde_json::to_vec(&r).unwrap()));
        ensure_release(r["release_id"].as_str().unwrap(), B, &plain, &cache("null"), &o).unwrap();
    }

    #[test]
    fn not_reviewed_app_verifies_against_its_developer_key_only() {
        use crate::miniapps::errors::DOMAINS_NOT_APPROVED;
        let cipherline = pk(1);
        let dev = pk(7)[0].clone();
        let o = VerifyOptions { pubkeys: &cipherline, revoked: None, ..Default::default() };
        let mut m = manifest();
        m["kind"] = "connected".into();
        m["domains"] = serde_json::json!(["quiz.example.org"]);
        let (v, files) = signed_with(&key(7), &[], m);
        let id = v["release_id"].as_str().unwrap().to_owned();
        let f = routes_for(&v, files);
        let c = cache("dev");
        // the Cipherline keys never accept a developer-signed record
        assert_eq!(ensure_release(&id, B, &f, &c, &o).unwrap_err().code, BAD_SIGNATURE);
        // the domain must have been approved by the server's admin
        assert_eq!(ensure_release_with(&id, B, &f, &c, &o, Some(&dev), &[], None).unwrap_err().code, DOMAINS_NOT_APPROVED);
        let ok = ensure_release_with(&id, B, &f, &c, &o, Some(&dev), &["quiz.example.org".into()], None).unwrap();
        assert_eq!(lock(&c).developer_key_of(&ok.bundle_hash).as_deref(), Some(dev.as_str()));
        // from the cache: same key fine, another key drops the bundle (then the record itself fails that key)
        ensure_release_with(&id, B, &f, &c, &o, Some(&dev), &["quiz.example.org".into()], None).unwrap();
        let other = pk(8)[0].clone();
        assert_eq!(ensure_release_with(&id, B, &f, &c, &o, Some(&other), &["quiz.example.org".into()], None).unwrap_err().code, BAD_SIGNATURE);
        assert!(lock(&c).open_with(&ok.bundle_hash, &o, Some(&other)).unwrap().is_none());
        // a Cipherline-signed record does not pass with a developer key set
        let (v2, files2) = signed(&key(1), &[("b.js", b"2")]);
        let id2 = v2["release_id"].as_str().unwrap().to_owned();
        assert_eq!(ensure_release_with(&id2, B, &routes_for(&v2, files2), &cache("dev2"), &o, Some(&dev), &[], None).unwrap_err().code, BAD_SIGNATURE);
    }

    /// Electron's twin: `ipc.test.ts`, "an older signed release".
    #[test]
    fn an_older_signed_release_is_refused_once_the_install_ran_a_newer_one() {
        use crate::miniapps::errors::OLDER_RELEASE;
        const A: &str = "11111111-1111-4111-8111-111111111111";
        let rel = |version: &str, id: &str, at: &str, extra: &[(&str, &[u8])]| {
            let mut m = manifest();
            m["version"] = version.into();
            let (mut v, files) = signed_with(&key(1), extra, m);
            v["version"] = version.into();
            v["release_id"] = id.into();
            v["signed_at"] = at.into();
            crate::miniapps::release::tests::resign(&key(1), &mut v);
            (routes_for(&v, files), id.to_owned())
        };
        let (old, old_id) = rel("1.9.0", "0e5c4b2a-1111-4222-8333-000000000109", "2026-12-12T00:00:00Z", &[]);
        let (new, new_id) = rel("1.10.0", "0e5c4b2a-1111-4222-8333-000000000110", "2026-12-12T00:00:00Z", &[("b.js", b"2")]);
        let (again, again_id) = rel("1.10.0", "0e5c4b2a-1111-4222-8333-000000000111", "2026-12-12T00:00:00.5Z", &[("b.js", b"3")]);
        let (mut broken, broken_id) = rel("2.0.0", "0e5c4b2a-1111-4222-8333-000000000200", "2026-12-12T00:00:00Z", &[("c.js", b"4")]);
        broken.routes.retain(|k, _| !k.ends_with("/c.js"));
        let dir = std::env::temp_dir().join(format!("cl-miniapps-floor-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let file = dir.join("release-floor.json");
        let marks = Mutex::new(ReleaseFloor::new(file.clone()));
        let (c, keys) = (cache("floor"), pk(1));
        let o = VerifyOptions { pubkeys: &keys, revoked: None, ..Default::default() };
        let go = |f: &Fake, id: &str, install: &str| ensure_release_with(id, B, f, &c, &o, None, &[], Some((install, &marks))).map(|r| r.version).map_err(|e| e.code);
        assert_eq!(go(&broken, &broken_id, A), Err(FETCH_FAILED)); // never arrived, so it does not count
        assert_eq!(go(&old, &old_id, A).as_deref(), Ok("1.9.0"));
        assert_eq!(go(&new, &new_id, A).as_deref(), Ok("1.10.0"));
        let before = old.calls.load(Ordering::SeqCst);
        assert_eq!(go(&old, &old_id, &A.to_uppercase()), Err(OLDER_RELEASE));
        assert_eq!(old.calls.load(Ordering::SeqCst), before + 1, "the record only");
        assert_eq!(go(&again, &again_id, A).as_deref(), Ok("1.10.0")); // signed again later: an update
        assert_eq!(go(&new, &new_id, A), Err(OLDER_RELEASE));
        assert_eq!(go(&old, &old_id, "22222222-2222-4222-8222-222222222222").as_deref(), Ok("1.9.0")); // another server's install
        assert_eq!(go(&old, &old_id, "i1"), Err(BAD_INPUT));
        assert!(ensure_release(&old_id, B, &old, &c, &o).is_ok()); // a renderer that does not say which install
        // an install is one app
        let mut other = manifest();
        other["id"] = "cl.other".into();
        other["version"] = "3.0.0".into();
        let (mut v, files) = signed_with(&key(1), &[], other);
        (v["app_id"], v["version"]) = ("cl.other".into(), "3.0.0".into());
        crate::miniapps::release::tests::resign(&key(1), &mut v);
        let id = v["release_id"].as_str().unwrap().to_owned();
        assert_eq!(go(&routes_for(&v, files), &id, A), Err(BAD_RELEASE));
        // after a restart too; a damaged file is like a new device
        let rec = crate::miniapps::release::verify_record(&serde_json::from_slice(&old.routes[&format!("{B}/releases/{old_id}")].1).unwrap(), &o).unwrap();
        assert_eq!(ReleaseFloor::new(file.clone()).check(A, &rec).unwrap_err().code, OLDER_RELEASE);
        std::fs::write(&file, b"{nope").unwrap();
        assert!(ReleaseFloor::new(file).check(A, &rec).is_ok());
    }
}
