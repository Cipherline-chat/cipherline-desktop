//! The `clapp` scheme (contract 4.2), Electron's `serveClapp` (`electron/miniapps/clapp-handler.ts`) for WebView2's form
//! of the address, `http://clapp.localhost/<host>/<path>` ([`super::frame`]). Serves only files of a bundle a frame has
//! open (verified, pinned), only paths in that signed release, and every response carries the frame CSP. Pure request →
//! response so it is tested here; `main.rs` hands it to Tauri.
use super::frame;
use super::release::{content_type, ext_of, host_for_bundle, Release};

pub struct Served {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub body: Vec<u8>,
}

fn none(status: u16) -> Served {
    Served {
        status,
        headers: vec![("Cache-Control", "no-store".into()), ("X-Content-Type-Options", "nosniff".into()), ("Content-Security-Policy", "default-src 'none'".into())],
        body: Vec::new(),
    }
}

fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let h = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(h, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// `path` is the request path (`/<host>/<file>`, query ignored). `lookup` gives the release of a bundle a frame has open
/// by host name; `read` reads a file of it; `ancestors` are the origins allowed to frame the app (the renderer's own).
pub fn serve(method: &str, path: &str, range: Option<&str>, lookup: impl Fn(&str) -> Option<Release>, read: impl Fn(&Release, &str) -> Option<Vec<u8>>, ancestors: &[&str]) -> Served {
    if method != "GET" && method != "HEAD" {
        return none(405);
    }
    let path = path.split(['?', '#']).next().unwrap_or("");
    // `/<host>` alone or `/<host>/` = the entry document
    let p = path.strip_prefix('/').unwrap_or("");
    let (host, rest) = p.split_once('/').unwrap_or((p, ""));
    if !frame::valid_host(host) {
        return none(404);
    }
    let Some(rec) = lookup(host) else { return none(404) };
    if host_for_bundle(&rec.bundle_hash) != host {
        return none(404);
    }
    let Some(mut name) = percent_decode(rest) else { return none(400) };
    if name.is_empty() {
        name = rec.entry.clone();
    }
    if name.contains('\\') || name.contains('\0') {
        return none(404);
    }
    let prelude = name == frame::PRELUDE_PATH;
    let body = if prelude {
        frame::prelude_source().into_bytes()
    } else {
        if !rec.files.iter().any(|f| f.path == name) {
            return none(404); // exact match against the signed list
        }
        match read(&rec, &name) {
            Some(b) if ext_of(&name) == "html" => frame::inject_prelude(&String::from_utf8_lossy(&b), host).into_bytes(),
            Some(b) => b,
            None => return none(404),
        }
    };
    let ct = if prelude { content_type("js") } else { content_type(&ext_of(&name)) }.unwrap_or("application/octet-stream");
    let mut headers = frame::headers(host, ancestors, Some(ct), &super::domains::release_domains(&rec.manifest));
    headers.push(("Accept-Ranges", "bytes".into()));
    let len = body.len();
    if let Some(caps) = range.and_then(|r| r.strip_prefix("bytes=")).and_then(|r| r.split_once('-')) {
        let digits = |s: &str| s.len() <= 15 && s.bytes().all(|b| b.is_ascii_digit());
        if digits(caps.0) && !caps.0.is_empty() && digits(caps.1) {
            let start: usize = caps.0.parse().unwrap_or(usize::MAX);
            let end = if caps.1.is_empty() { len.saturating_sub(1) } else { caps.1.parse::<usize>().unwrap_or(usize::MAX).min(len.saturating_sub(1)) };
            if len == 0 || start > end || start >= len {
                headers.push(("Content-Range", format!("bytes */{len}")));
                return Served { status: 416, headers, body: Vec::new() };
            }
            let part = body[start..=end].to_vec();
            headers.push(("Content-Range", format!("bytes {start}-{end}/{len}")));
            headers.push(("Content-Length", part.len().to_string()));
            return Served { status: 206, headers, body: if method == "HEAD" { Vec::new() } else { part } };
        }
    }
    headers.push(("Content-Length", len.to_string()));
    Served { status: 200, headers, body: if method == "HEAD" { Vec::new() } else { body } }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::miniapps::release::tests::{key, pk, signed};
    use crate::miniapps::release::{verify_record, VerifyOptions};
    use std::collections::HashMap;

    fn fixture() -> (Release, HashMap<String, Vec<u8>>) {
        let keys = pk(1);
        let (v, files) = signed(&key(1), &[("a/app.js", b"0123456789")]);
        (verify_record(&v, &VerifyOptions { pubkeys: &keys, revoked: None, ..Default::default() }).unwrap(), files.into_iter().collect())
    }
    fn get(path: &str, range: Option<&str>) -> Served {
        let (rec, files) = fixture();
        let host = host_for_bundle(&rec.bundle_hash);
        let r2 = rec.clone();
        serve("GET", &path.replace("@H", &host), range, move |h| (h == host).then(|| r2.clone()), |_, p| files.get(p).cloned(), &["http://127.0.0.1:42937"])
    }
    fn header<'a>(s: &'a Served, k: &str) -> Option<&'a str> {
        s.headers.iter().find(|(n, _)| *n == k).map(|(_, v)| v.as_str())
    }

    #[test]
    fn entry_gets_the_prelude_and_csp() {
        for p in ["/@H/", "/@H", "/@H/index.html", "/@H/index.html?x=1"] {
            let s = get(p, None);
            assert_eq!(s.status, 200, "{p}");
            let html = String::from_utf8(s.body.clone()).unwrap();
            assert!(html.starts_with("<!doctype html><script src=\"http://clapp.localhost/"), "{html}");
            assert!(header(&s, "Content-Security-Policy").unwrap().ends_with("frame-ancestors http://127.0.0.1:42937"));
            assert_eq!(header(&s, "Content-Type"), Some("text/html; charset=utf-8"));
        }
        let s = get("/@H/__cl/prelude.js", None);
        assert!(String::from_utf8(s.body).unwrap().contains("RTCPeerConnection"));
    }

    #[test]
    fn only_listed_files_of_open_bundles() {
        assert_eq!(get("/@H/a/app.js", None).status, 200);
        for p in ["/@H/release.json", "/@H/../x", "/@H/a%2Fapp.js%00", "/@H/meta.json", "/0123456789abcdef0123456789abcdef/index.html", "/nothex/index.html", "/", ""] {
            assert!(matches!(get(p, None).status, 400 | 404), "{p}");
        }
        assert_eq!(get("/@H/a%2Fapp.js", None).status, 200, "an encoded slash decodes to the listed path, as Electron");
        let (rec, _) = fixture();
        assert_eq!(serve("POST", "/x/y", None, |_| Some(rec.clone()), |_, _| None, &[]).status, 405);
    }

    #[test]
    fn ranges() {
        let s = get("/@H/a/app.js", Some("bytes=2-4"));
        assert_eq!((s.status, s.body.as_slice()), (206, b"234".as_slice()));
        assert_eq!(header(&s, "Content-Range"), Some("bytes 2-4/10"));
        assert_eq!(get("/@H/a/app.js", Some("bytes=7-")).body, b"789");
        assert_eq!(get("/@H/a/app.js", Some("bytes=20-")).status, 416);
        assert_eq!(get("/@H/a/app.js", Some("bytes=-3")).status, 200, "suffix ranges are not served as ranges, like Electron");
    }
}
