//! Release verification (contract 3.1-3.2, security-review M7): only a release signed by a compiled-in apps release key
//! runs, and only files whose SHA-256 matches the signed list. The Next twin of Electron's `electron/miniapps/release.ts`:
//! the same checks in the same order with the same error codes, so a release either runs on both desktops or on neither.
//! No network, no disk: bytes in, a verdict out.
use super::crypto::canonical_json;
use super::errors::{err, HostResult, BAD_RELEASE, BAD_SIGNATURE, HASH_MISMATCH, REVOKED, TOO_LARGE, UNKNOWN_KEY};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::sync::LazyLock;

pub const MAX_FILES: usize = 2000;
pub const MAX_BUNDLE_BYTES: u64 = 200 * 1024 * 1024;
const ALLOWED_EXT: &[&str] = &["html", "js", "mjs", "css", "json", "wasm", "png", "jpg", "webp", "avif", "gif", "svg", "woff2", "opus", "ogg", "mp3", "webm", "woff", "ttf", "otf", "wav", "flac", "m4a", "aac", "mp4", "glb", "gltf", "bin", "ktx2", "basis", "hdr", "exr", "obj", "mtl", "stl", "fbx", "txt", "csv", "xml", "atlas", "fnt", "glsl", "wgsl", "dat", "ico", "bmp"];

/// Public half of the apps release key (Ed25519, raw 32 bytes, base64), the SAME list as Electron's
/// `electron/miniapps/release-keys.ts`. An array so the key can rotate: a release verifies if ANY entry matches.
/// STAGING TEST key (2026-12-13, owner decision D3 still open for the real key). Its private half lives only on the dev
/// box (~/.cipherline-keys), never in the repo. Replace or add the real key before apps go to anyone but testers.
/// `release_keys_match_electron` (below) fails if the two lists ever differ.
pub const MINIAPPS_RELEASE_PUBKEYS: &[&str] = &["p77s/RoWaG3HotocN+9fI7dLAqrW8KIxMB1Wsmig/qg="];

/// Public half of the offline ROOT key (base64 raw Ed25519), the SAME list as Electron's `MINIAPPS_ROOT_PUBKEYS`; EMPTY until the
/// owner's key ceremony (scripts/apps-keys/ceremony.mjs). `release_roots_match_electron` (below) fails if the lists differ.
pub const MINIAPPS_ROOT_PUBKEYS: &[&str] = &["s264qS+rE0pkrbaeS7+4v/ugjCeDm4mpE7cRFxgsqqM="];

/// Electron's `releasePubkeys(isPackaged)`: the compiled-in keys, plus `MINIAPPS_DEV_PUBKEY` in a DEBUG build only
/// (Electron: unpackaged only). A release build never reads the environment for a key.
pub fn release_pubkeys() -> Vec<String> {
    let mut keys: Vec<String> = MINIAPPS_RELEASE_PUBKEYS.iter().map(|s| s.to_string()).collect();
    if cfg!(debug_assertions) {
        if let Ok(k) = std::env::var("MINIAPPS_DEV_PUBKEY") {
            if !k.is_empty() {
                keys.push(k);
            }
        }
    }
    keys
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileEntry {
    pub path: String,
    pub sha256: String,
    pub bytes: u64,
}

/// A verified release record. `raw` is the record exactly as signed (it is what the cache stores).
#[derive(Debug, Clone)]
pub struct Release {
    pub release_id: String,
    pub app_id: String,
    pub version: String,
    pub bundle_hash: String,
    pub entry: String,
    pub files: Vec<FileEntry>,
    pub manifest: Value,
    pub raw: Value,
}

#[derive(Default)]
pub struct VerifyOptions<'a> {
    /// base64 raw Ed25519 public keys. A list on purpose: the store chain passes the keys of its certificates, a developer
    /// install (S5) passes `[pinned_key]`.
    pub pubkeys: &'a [String],
    /// Release ids the server's kill switch revoked (M7, M11).
    pub revoked: Option<&'a HashSet<String>>,
    /// Signing window per key (base64 key to ms range) from the key chain; keys not listed have no window.
    pub windows: Option<&'a std::collections::HashMap<String, (i64, i64)>>,
    /// Device clock in ms for the "signed_at is not in the future" rule; None = the system clock.
    pub now_ms: Option<i64>,
}

static PATH_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^[A-Za-z0-9._/-]{1,128}$").unwrap());
static APP_ID_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^[a-z][a-z0-9]{1,15}(\.[a-z0-9][a-z0-9-]{1,31}){1,2}$").unwrap());

fn is_hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn ext_of(p: &str) -> String {
    p.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default()
}

/// Content types the scheme serves, by extension (nosniff is always set). Electron's `EXT_CONTENT_TYPE`.
pub fn content_type(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "wasm" => "application/wasm",
        "png" => "image/png",
        "jpg" => "image/jpeg",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "woff2" => "font/woff2",
        "opus" => "audio/ogg; codecs=opus",
        "ogg" => "audio/ogg",
        "mp3" => "audio/mpeg",
        "webm" => "video/webm",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "mp4" => "video/mp4",
        "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        "bin" => "application/octet-stream",
        "ktx2" => "image/ktx2",
        "basis" => "application/octet-stream",
        "hdr" => "application/octet-stream",
        "exr" => "application/octet-stream",
        "obj" => "text/plain; charset=utf-8",
        "mtl" => "text/plain; charset=utf-8",
        "stl" => "application/octet-stream",
        "fbx" => "application/octet-stream",
        "txt" => "text/plain; charset=utf-8",
        "csv" => "text/csv; charset=utf-8",
        "xml" => "text/plain; charset=utf-8",
        "atlas" => "text/plain; charset=utf-8",
        "fnt" => "text/plain; charset=utf-8",
        "glsl" => "text/plain; charset=utf-8",
        "wgsl" => "text/plain; charset=utf-8",
        "dat" => "application/octet-stream",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        _ => return None,
    })
}

/// `^[A-Za-z0-9._/-]{1,128}$`, not starting or ending with `/`, not under the host's reserved `__cl/`, no empty, `..` or
/// dot-file segment, and an allowed extension.
pub fn valid_path(p: &str) -> bool {
    if !PATH_RE.is_match(p) || p.starts_with('/') || p.ends_with('/') || p.starts_with("__cl/") {
        return false;
    }
    if p.split('/').any(|s| s.is_empty() || s.starts_with('.')) {
        return false;
    }
    ALLOWED_EXT.contains(&ext_of(p).as_str())
}

pub fn sha256_hex(b: &[u8]) -> String {
    Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect()
}

/// `bundle_hash = SHA-256(UTF-8(join("\n", sort(files).map(f => f.path + " " + f.sha256))))` (paths are ASCII, so byte
/// order equals JavaScript's code-unit order).
pub fn bundle_hash(files: &[FileEntry]) -> String {
    let mut v: Vec<&FileEntry> = files.iter().collect();
    v.sort_by(|a, b| a.path.cmp(&b.path));
    sha256_hex(v.iter().map(|f| format!("{} {}", f.path, f.sha256)).collect::<Vec<_>>().join("\n").as_bytes())
}

/// First 32 hex of the bundle hash: the frame's host name (contract 4.1).
pub fn host_for_bundle(bundle_hash: &str) -> String {
    bundle_hash.chars().take(32).collect()
}

/// A raw 32-byte Ed25519 public key in base64, as Electron's `importReleasePubkey` accepts it.
pub fn import_pubkey(b64: &str) -> Option<VerifyingKey> {
    let raw = B64.decode(b64.trim()).ok()?;
    VerifyingKey::from_bytes(&<[u8; 32]>::try_from(raw.as_slice()).ok()?).ok()
}

/// Structure + signature check of a release record (Electron's `verifyReleaseRecord`, same order). File BYTES are
/// checked separately by [`verify_file_bytes`].
pub fn verify_record(raw: &Value, o: &VerifyOptions) -> HostResult<Release> {
    let bad = |m: &str| err(BAD_RELEASE, m);
    let obj = raw.as_object().ok_or_else(|| bad("not an object"))?;
    let s = |k: &str| obj.get(k).and_then(Value::as_str);
    let (Some(release_id), Some(app_id)) = (s("release_id"), s("app_id")) else { return Err(bad("ids")) };
    if !APP_ID_RE.is_match(app_id) {
        return Err(bad("ids"));
    }
    let (Some(version), Some(signed_at), Some(sig)) = (s("version"), s("signed_at"), s("sig")) else { return Err(bad("fields")) };
    let declared = s("bundle_hash").filter(|h| is_hex64(h)).ok_or_else(|| bad("bundle_hash"))?;
    let arr = obj.get("files").and_then(Value::as_array).filter(|a| !a.is_empty() && a.len() <= MAX_FILES).ok_or_else(|| bad("file count"))?;
    let manifest = obj.get("manifest").filter(|m| m.is_object()).ok_or_else(|| bad("manifest"))?;

    // Signature first: nothing below is trusted until this passes.
    if o.revoked.is_some_and(|r| r.contains(release_id)) {
        return Err(err(REVOKED, "release revoked"));
    }
    if o.pubkeys.is_empty() {
        return Err(err(UNKNOWN_KEY, "no release keys configured"));
    }
    let mut unsigned: Map<String, Value> = obj.clone();
    unsigned.remove("sig");
    let payload = canonical_json(&Value::Object(unsigned));
    let sig = B64.decode(sig).ok().and_then(|b| Signature::from_slice(&b).ok());
    let now = o.now_ms.unwrap_or_else(|| std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0));
    let signed_ms = super::chain::parse_iso_ms(signed_at);
    let ok = sig.is_some_and(|sig| {
        o.pubkeys.iter().any(|k| {
            let Some(vk) = import_pubkey(k) else { return false };
            vk.verify(payload.as_bytes(), &sig).is_ok() && signed_ms.is_some_and(|t| t <= now + super::chain::MAX_SIGNED_AHEAD_MS && o.windows.and_then(|w| w.get(k)).is_none_or(|(a, b)| t >= *a && t <= *b))
        })
    });
    if !ok {
        return Err(err(BAD_SIGNATURE, "release signature does not verify"));
    }

    // Now the (signed) content must be self-consistent.
    let mut files = Vec::with_capacity(arr.len());
    let mut seen = HashSet::new();
    let mut total: u64 = 0;
    for f in arr {
        let path = f.get("path").and_then(Value::as_str).unwrap_or("");
        if !valid_path(path) || seen.contains(path) {
            return Err(bad(&format!("file path {path}")));
        }
        let sha = f.get("sha256").and_then(Value::as_str).filter(|h| is_hex64(h)).ok_or_else(|| bad(&format!("file hash {path}")))?;
        let bytes = f.get("bytes").and_then(Value::as_u64).ok_or_else(|| bad(&format!("file size {path}")))?;
        seen.insert(path.to_owned());
        total = total.saturating_add(bytes);
        files.push(FileEntry { path: path.to_owned(), sha256: sha.to_owned(), bytes });
    }
    if total > MAX_BUNDLE_BYTES {
        return Err(err(TOO_LARGE, format!("bundle {total} bytes")));
    }
    if bundle_hash(&files) != declared {
        return Err(bad("bundle_hash does not match file list"));
    }
    let m = manifest.as_object().expect("checked above");
    if m.get("manifest_version").and_then(Value::as_f64) != Some(1.0) {
        return Err(bad("unknown manifest_version"));
    }
    if m.get("id").and_then(Value::as_str) != Some(app_id) || m.get("version").and_then(Value::as_str) != Some(version) {
        return Err(bad("manifest id/version differ from the release"));
    }
    // On-device apps reach nothing; connected apps (apps-store plan 5.1) reach exactly their listed https domains.
    match m.get("kind").and_then(Value::as_str) {
        Some("connected") => {
            if m.get("domains").and_then(super::domains::domain_list).is_none() {
                return Err(bad("connected app domains"));
            }
        }
        Some("on_device") if !m.contains_key("domains") => {}
        _ => return Err(bad("unknown app kind")),
    }
    let entry = m.get("entry").and_then(Value::as_str).filter(|e| seen.contains(*e)).ok_or_else(|| bad("entry not in file list"))?;
    if !seen.contains("manifest.json") {
        return Err(bad("manifest.json missing from file list"));
    }
    Ok(Release {
        release_id: release_id.to_owned(),
        app_id: app_id.to_owned(),
        version: version.to_owned(),
        bundle_hash: declared.to_owned(),
        entry: entry.to_owned(),
        files,
        manifest: manifest.clone(),
        raw: raw.clone(),
    })
}

/// One file's bytes against the signed list (Electron's `verifyFileBytes`).
pub fn verify_file_bytes(rel: &Release, path: &str, bytes: &[u8]) -> HostResult<()> {
    let f = rel.files.iter().find(|f| f.path == path).ok_or_else(|| err(HASH_MISMATCH, format!("{path} is not in the release")))?;
    if bytes.len() as u64 != f.bytes {
        return Err(err(HASH_MISMATCH, format!("{path} has the wrong size")));
    }
    if sha256_hex(bytes) != f.sha256 {
        return Err(err(HASH_MISMATCH, format!("{path} hash differs")));
    }
    if path == "manifest.json" {
        let parsed: Value = serde_json::from_slice(bytes).map_err(|_| err(HASH_MISMATCH, "manifest.json is not JSON"))?;
        if canonical_json(&parsed) != canonical_json(&rel.manifest) {
            return Err(err(HASH_MISMATCH, "manifest.json differs from the signed manifest"));
        }
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    use serde_json::json;

    pub fn manifest() -> Value {
        json!({"manifest_version": 1, "id": "cl.test", "version": "1.0.0", "kind": "on_device", "entry": "index.html", "name": "Test"})
    }

    /// A release signed with `sk`. `manifest.json` (the signed manifest's bytes) and `index.html` are always included.
    pub fn signed(sk: &SigningKey, extra: &[(&str, &[u8])]) -> (Value, Vec<(String, Vec<u8>)>) {
        signed_with(sk, extra, manifest())
    }
    /// [`signed`] with another manifest (connected apps, S5).
    pub fn signed_with(sk: &SigningKey, extra: &[(&str, &[u8])], manifest: Value) -> (Value, Vec<(String, Vec<u8>)>) {
        let mf = serde_json::to_vec(&manifest).unwrap();
        let mut all: Vec<(String, Vec<u8>)> = vec![("manifest.json".into(), mf), ("index.html".into(), b"<!doctype html><p>hi".to_vec())];
        all.extend(extra.iter().map(|(p, b)| (p.to_string(), b.to_vec())));
        let entries: Vec<FileEntry> = all.iter().map(|(p, b)| FileEntry { path: p.clone(), sha256: sha256_hex(b), bytes: b.len() as u64 }).collect();
        let mut v = json!({
            "release_id": "0e5c4b2a-1111-4222-8333-944455556666", "app_id": "cl.test", "version": "1.0.0", "bundle_hash": bundle_hash(&entries),
            "files": entries.iter().map(|f| json!({"path": f.path, "sha256": f.sha256, "bytes": f.bytes})).collect::<Vec<_>>(),
            "manifest": manifest, "signed_at": "2026-12-12T00:00:00.000Z"
        });
        resign(sk, &mut v);
        (v, all)
    }
    pub fn resign(sk: &SigningKey, v: &mut Value) {
        v.as_object_mut().unwrap().remove("sig");
        let sig = sk.sign(canonical_json(v).as_bytes());
        v["sig"] = B64.encode(sig.to_bytes()).into();
    }
    pub fn key(n: u8) -> SigningKey {
        SigningKey::from_bytes(&[n; 32])
    }
    pub fn pk(n: u8) -> Vec<String> {
        vec![B64.encode(key(n).verifying_key().to_bytes())]
    }
    fn opts(keys: &[String]) -> VerifyOptions<'_> {
        VerifyOptions { pubkeys: keys, revoked: None, ..Default::default() }
    }

    #[test]
    fn good_release_verifies_and_files_check() {
        let (v, files) = signed(&key(1), &[("a/app.js", b"x=1")]);
        let r = verify_record(&v, &opts(&pk(1))).unwrap();
        assert_eq!(r.entry, "index.html");
        for (p, b) in &files {
            verify_file_bytes(&r, p, b).unwrap();
        }
        assert_eq!(host_for_bundle(&r.bundle_hash).len(), 32);
    }

    #[test]
    fn m7_tamper_cases_all_fail_with_electrons_codes() {
        let k = pk(1);
        let (v, _) = signed(&key(1), &[]);
        let r = verify_record(&v, &opts(&k)).unwrap();
        assert_eq!(verify_file_bytes(&r, "index.html", b"<!doctype html><p>ha").unwrap_err().code, HASH_MISMATCH);
        assert_eq!(verify_file_bytes(&r, "other.js", b"x").unwrap_err().code, HASH_MISMATCH);
        // a manifest.json whose bytes hash right but differ from the signed manifest cannot happen (hash is signed), but a
        // re-signed record with a different manifest object must still match the file
        let mut m = v.clone();
        m["manifest"]["name"] = "Evil".into();
        resign(&key(1), &mut m);
        let r2 = verify_record(&m, &opts(&k)).unwrap();
        let mf = serde_json::to_vec(&manifest()).unwrap();
        assert_eq!(verify_file_bytes(&r2, "manifest.json", &mf).unwrap_err().code, HASH_MISMATCH);
        // changed field after signing
        let mut t = v.clone();
        t["version"] = "9.9.9".into();
        assert_eq!(verify_record(&t, &opts(&k)).unwrap_err().code, BAD_SIGNATURE);
        // unknown key, no key
        assert_eq!(verify_record(&v, &opts(&pk(2))).unwrap_err().code, BAD_SIGNATURE);
        assert_eq!(verify_record(&v, &opts(&[])).unwrap_err().code, UNKNOWN_KEY);
        // revoked (checked before the signature, like Electron)
        let rv: HashSet<String> = [v["release_id"].as_str().unwrap().to_string()].into();
        assert_eq!(verify_record(&v, &VerifyOptions { pubkeys: &k, revoked: Some(&rv), ..Default::default() }).unwrap_err().code, REVOKED);
        // a file added after signing
        let mut f = v.clone();
        f["files"].as_array_mut().unwrap().push(json!({"path":"x.js","sha256":sha256_hex(b"x"),"bytes":1}));
        assert_eq!(verify_record(&f, &opts(&k)).unwrap_err().code, BAD_SIGNATURE);
    }

    #[test]
    fn signed_but_inconsistent_records_are_refused() {
        let k = pk(1);
        for bad in ["../x.js", ".hidden.js", "a//b.js", "x.exe", "ünï.js", "noext", "__cl/prelude.js", "/abs.js", &"a".repeat(130)] {
            let (v, _) = signed(&key(1), &[(bad, b"x")]);
            assert_eq!(verify_record(&v, &opts(&k)).unwrap_err().code, BAD_RELEASE, "{bad}");
        }
        // duplicate path
        let (mut v, _) = signed(&key(1), &[]);
        let dup = v["files"][0].clone();
        v["files"].as_array_mut().unwrap().push(dup);
        resign(&key(1), &mut v);
        assert_eq!(verify_record(&v, &opts(&k)).unwrap_err().code, BAD_RELEASE);
        // manifest rules
        for (field, val) in [("kind", json!("server")), ("manifest_version", json!(2)), ("id", json!("cl.other")), ("entry", json!("missing.html"))] {
            let (mut v, _) = signed(&key(1), &[]);
            v["manifest"][field] = val;
            resign(&key(1), &mut v);
            assert_eq!(verify_record(&v, &opts(&k)).unwrap_err().code, BAD_RELEASE, "{field}");
        }
        // connected apps (S5): a valid domain list is required; an on-device app may not list domains
        let mut m = manifest();
        m["kind"] = "connected".into();
        m["domains"] = json!(["quiz.example.org"]);
        assert!(verify_record(&signed_with(&key(1), &[], m.clone()).0, &opts(&k)).is_ok());
        for bad in [json!([]), json!(["10.0.0.1"]), json!(["api.cipherline.chat"]), json!("quiz.example.org")] {
            m["domains"] = bad.clone();
            assert_eq!(verify_record(&signed_with(&key(1), &[], m.clone()).0, &opts(&k)).unwrap_err().code, BAD_RELEASE, "{bad}");
        }
        m.as_object_mut().unwrap().remove("domains");
        assert_eq!(verify_record(&signed_with(&key(1), &[], m).0, &opts(&k)).unwrap_err().code, BAD_RELEASE);
        let mut m = manifest();
        m["domains"] = json!(["quiz.example.org"]);
        assert_eq!(verify_record(&signed_with(&key(1), &[], m).0, &opts(&k)).unwrap_err().code, BAD_RELEASE, "on-device with domains");
        // bad app id
        let (mut v, _) = signed(&key(1), &[]);
        v["app_id"] = "Bad_ID".into();
        resign(&key(1), &mut v);
        assert_eq!(verify_record(&v, &opts(&k)).unwrap_err().code, BAD_RELEASE);
        // wrong bundle hash
        let (mut v, _) = signed(&key(1), &[]);
        v["bundle_hash"] = "0".repeat(64).into();
        resign(&key(1), &mut v);
        assert_eq!(verify_record(&v, &opts(&k)).unwrap_err().code, BAD_RELEASE);
    }

    #[test]
    fn size_and_count_limits() {
        let k = pk(1);
        let many: Vec<String> = (0..MAX_FILES - 1).map(|i| format!("f{i}.js")).collect();
        let files: Vec<(&str, &[u8])> = many.iter().map(|n| (n.as_str(), b"x" as &[u8])).collect();
        assert_eq!(verify_record(&signed(&key(1), &files).0, &opts(&k)).unwrap_err().code, BAD_RELEASE);
        let (mut v, _) = signed(&key(1), &[]);
        v["files"][1]["bytes"] = json!(MAX_BUNDLE_BYTES + 1);
        resign(&key(1), &mut v);
        assert_eq!(verify_record(&v, &opts(&k)).unwrap_err().code, TOO_LARGE);
    }

    /// The compiled-in key list is Electron's, byte for byte (desktop parity: a release runs on both or neither).
    #[test]
    fn release_keys_match_electron() {
        let ts = include_str!("../../../desktop/electron/miniapps/release-keys.ts");
        let line = ts.lines().find(|l| l.contains("export const MINIAPPS_RELEASE_PUBKEYS")).expect("key list in release-keys.ts");
        let inner = &line[line.find("= [").unwrap() + 3..line.rfind(']').unwrap()];
        let electron: Vec<&str> = inner.split(',').map(|s| s.trim().trim_matches('\'').trim_matches('"')).filter(|s| !s.is_empty()).collect();
        assert_eq!(electron, MINIAPPS_RELEASE_PUBKEYS.to_vec());
        for k in MINIAPPS_RELEASE_PUBKEYS {
            assert!(import_pubkey(k).is_some(), "{k}");
        }
    }

    #[test]
    fn release_roots_match_electron() {
        let ts = include_str!("../../../desktop/electron/miniapps/release-keys.ts");
        let line = ts.lines().find(|l| l.contains("export const MINIAPPS_ROOT_PUBKEYS")).expect("root list in release-keys.ts");
        let inner = &line[line.find("= [").unwrap() + 3..line.rfind(']').unwrap()];
        let electron: Vec<&str> = inner.split(',').map(|s| s.trim().trim_matches('\'').trim_matches('"')).filter(|s| !s.is_empty()).collect();
        assert_eq!(electron, MINIAPPS_ROOT_PUBKEYS.to_vec());
        for k in MINIAPPS_ROOT_PUBKEYS {
            assert!(import_pubkey(k).is_some(), "{k}");
        }
    }

    /// A release signed inside a store certificate window runs; outside it, or with `signed_at` in the future, it does not.
    #[test]
    fn windows_and_future_signed_at() {
        let (a, _) = signed(&key(1), &[]);
        let k = vec![B64.encode(key(1).verifying_key().to_bytes())];
        let t = |s: &str| super::super::chain::parse_iso_ms(s).unwrap();
        let w_in: std::collections::HashMap<String, (i64, i64)> = [(k[0].clone(), (t("2026-12-01T00:00:00Z"), t("2027-01-01T00:00:00Z")))].into();
        let w_out: std::collections::HashMap<String, (i64, i64)> = [(k[0].clone(), (t("2027-01-01T00:00:00Z"), t("2027-03-01T00:00:00Z")))].into();
        let at = Some(t("2026-12-13T00:00:00Z"));
        assert!(verify_record(&a, &VerifyOptions { pubkeys: &k, windows: Some(&w_in), now_ms: at, ..Default::default() }).is_ok());
        assert_eq!(verify_record(&a, &VerifyOptions { pubkeys: &k, windows: Some(&w_out), now_ms: Some(t("2027-01-10T00:00:00Z")), ..Default::default() }).unwrap_err().code, BAD_SIGNATURE);
        assert_eq!(verify_record(&a, &VerifyOptions { pubkeys: &k, now_ms: Some(t("2026-12-01T00:00:00Z")), ..Default::default() }).unwrap_err().code, BAD_SIGNATURE);
    }
}
