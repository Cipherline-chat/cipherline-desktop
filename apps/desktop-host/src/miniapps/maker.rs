//! Self-hosted apps (docs/plans/apps/hosting.md): Electron's `electron/miniapps/host-url.ts` + `maker-fetch.ts`. The one
//! request that goes to a server an app's maker runs. It carries nothing about the member (no Authorization, no
//! Cipherline headers, no cookie store), follows no redirect, refuses a host with a non-public address and connects to
//! the address that was checked. With the SOCKS proxy on there is no pin ([`crate::net::pin`]): the proxy resolves the
//! name itself, after the same local check.
use super::fetch::{Fetch, Fetched};
use std::io::Read;
use std::net::SocketAddr;
use std::time::Duration;
use url::{Host, Url};

pub const HOST_URL_MAX: usize = 300;

/// `base` has no trailing slash; `hostname` is what the member is shown and what their yes is remembered under.
#[derive(Debug, PartialEq, Eq)]
pub struct HostUrl {
    pub base: String,
    pub hostname: String,
}

/// The rules of hosting.md section 1; None for anything else.
pub fn parse_host_url(raw: &str) -> Option<HostUrl> {
    if raw.chars().count() > HOST_URL_MAX || !raw.get(..8).is_some_and(|s| s.eq_ignore_ascii_case("https://")) {
        return None;
    }
    // Refused as written, before a parser can quietly repair or drop any of it.
    if raw.chars().any(|c| c <= ' ' || matches!(c, '\u{7f}' | '\\' | '?' | '#')) || raw[8..].split('/').next().is_some_and(|a| a.contains('@')) {
        return None;
    }
    let u = Url::parse(raw).ok()?;
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() {
        return None;
    }
    // Only a name: an IP literal in any spelling parses as Ipv4 / Ipv6.
    let Some(Host::Domain(d)) = u.host() else { return None };
    let hostname = d.trim_end_matches('.').to_ascii_lowercase();
    let local = hostname == "localhost" || [".localhost", ".local", ".internal"].iter().any(|s| hostname.ends_with(s));
    if hostname.is_empty() || local || hostname == "cipherline.chat" || hostname.ends_with(".cipherline.chat") {
        return None;
    }
    Some(HostUrl { base: u.as_str().trim_end_matches('/').to_owned(), hostname })
}

/// The production download from a maker's host. `resolve` is the SSRF check (tests point it at a local listener).
pub struct MakerHttp {
    pub resolve: fn(&Url) -> Result<SocketAddr, String>,
}

impl Default for MakerHttp {
    fn default() -> Self {
        MakerHttp { resolve: crate::net::resolve_public }
    }
}

impl Fetch for MakerHttp {
    fn get(&self, url: &str, max: u64) -> Result<Fetched, ()> {
        let u = Url::parse(url).map_err(|_| ())?;
        let pin = (self.resolve)(&u).map_err(|_| ())?;
        let agent = crate::net::pin(crate::net::agent_builder(), pin).redirects(0).timeout_connect(Duration::from_secs(15)).timeout(Duration::from_secs(120)).build();
        let r = match agent.get(u.as_str()).set("Accept-Encoding", "identity").call() {
            Ok(r) => r,
            Err(ureq::Error::Status(code, _)) => return Ok(Fetched { status: code, content_length: None, body: Vec::new() }),
            Err(_) => return Err(()),
        };
        let status = r.status();
        let content_length = r.header("Content-Length").and_then(|v| v.parse().ok());
        let mut body = Vec::new();
        r.into_reader().take(max.saturating_add(1)).read_to_end(&mut body).map_err(|_| ())?;
        Ok(Fetched { status, content_length, body })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;

    /// Electron's twin: `maker.test.ts`.
    #[test]
    fn host_url_rules() {
        let ok = |s: &str| parse_host_url(s).map(|h| (h.base, h.hostname));
        let pair = |a: &str, b: &str| Some((a.to_owned(), b.to_owned()));
        assert_eq!(ok("https://apps.example.org"), pair("https://apps.example.org", "apps.example.org"));
        assert_eq!(ok("https://apps.example.org/"), pair("https://apps.example.org", "apps.example.org"));
        assert_eq!(ok("HTTPS://Apps.Example.ORG:8443/a/b/"), pair("https://apps.example.org:8443/a/b", "apps.example.org"));
        assert_eq!(ok("https://apps.example.org./x"), pair("https://apps.example.org./x", "apps.example.org"));
        assert_eq!(ok("https://notcipherline.chat"), pair("https://notcipherline.chat", "notcipherline.chat"));
        let long = format!("https://a.example/{}", "x".repeat(300));
        for bad in [
            "", "http://apps.example.org", "ftp://apps.example.org", "apps.example.org", "https://", "https://u@apps.example.org", "https://u:p@apps.example.org",
            "https://@apps.example.org", "https://apps.example.org/?a=1", "https://apps.example.org?", "https://apps.example.org/#x", "https://apps.example.org\\@evil.example",
            "https://apps.example.org/a b", " https://apps.example.org", "https://127.0.0.1", "https://8.8.8.8/x", "https://2130706433", "https://0x7f.1", "https://[::1]",
            "https://[2606:4700::1111]", "https://localhost", "https://localhost./", "https://a.localhost", "https://printer.local", "https://db.internal",
            "https://DB.Internal.", "https://cipherline.chat", "https://api.cipherline.chat/v1", "https://CIPHERLINE.chat.", long.as_str(),
        ] {
            assert_eq!(parse_host_url(bad), None, "{bad}");
        }
    }

    fn serve(reply: &'static [u8]) -> (SocketAddr, std::thread::JoinHandle<String>) {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = l.local_addr().unwrap();
        let h = std::thread::spawn(move || {
            let (mut c, _) = l.accept().unwrap();
            let mut buf = [0u8; 4096];
            let n = c.read(&mut buf).unwrap();
            c.write_all(reply).unwrap();
            String::from_utf8_lossy(&buf[..n]).to_lowercase()
        });
        (addr, h)
    }

    /// The name does not resolve here: the connection goes to the address the check returned, and nothing else.
    #[test]
    fn the_request_is_pinned_and_says_nothing_about_the_member() {
        static TO: std::sync::Mutex<Option<SocketAddr>> = std::sync::Mutex::new(None);
        let f = MakerHttp { resolve: |_| TO.lock().unwrap().ok_or_else(String::new) };
        let (addr, h) = serve(b"HTTP/1.1 200 OK\r\nSet-Cookie: id=1\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
        *TO.lock().unwrap() = Some(addr);
        assert_eq!(f.get("http://maker.invalid/a.js", 10).unwrap().body, b"ok");
        let req = h.join().unwrap();
        for never in ["authorization", "cookie", "x-cipherline", "x-cl-", "cipherline"] {
            assert!(!req.contains(never), "{never}: {req}");
        }
        // a redirect is an answer, not followed
        let (addr, h) = serve(b"HTTP/1.1 302 Found\r\nLocation: http://maker.invalid/b.js\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        *TO.lock().unwrap() = Some(addr);
        assert_eq!(f.get("http://maker.invalid/a.js", 10).unwrap().status, 302);
        h.join().unwrap();
        // no more than one byte past the signed size is read
        let (addr, h) = serve(b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\n12345678");
        *TO.lock().unwrap() = Some(addr);
        assert_eq!(f.get("http://maker.invalid/a.js", 3).unwrap().body.len(), 4);
        h.join().unwrap();
    }

    #[test]
    fn a_private_address_is_never_asked() {
        let f = MakerHttp::default();
        for url in ["https://127.0.0.1:1/a", "https://10.0.0.1/a", "https://localhost/a"] {
            assert!(f.get(url, 10).is_err(), "{url}");
        }
    }
}
