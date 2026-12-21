//! Guarded outbound HTTPS for link embeds (media-embed/pinned-fetch.ts).
//!
//! Every request a link embed makes leaves from here, so the rules live in one place:
//! - https only, bounded URL length, no userinfo;
//! - the host is resolved and EVERY address checked against the private / loopback / link-local
//!   ranges (`net::resolve_public`), and the connection is pinned to the checked address so a DNS
//!   rebind cannot swap it in between;
//! - the same check on every redirect hop, with a bounded number of hops (redirects are followed
//!   HERE, never by the HTTP client);
//! - no cookies (the client has no jar), no referrer, no auth headers, one generic browser UA;
//! - a deadline and a byte cap on everything.
//!
//! The DNS check and the transport are injectable so the policy is unit-tested without a network.
//! Error text never carries a URL: callers map every failure to a fixed reason.

use crate::net;
use std::collections::BTreeMap;
use std::io::Read;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The one UA embeds send: a stock desktop Chrome, nothing app-identifying. Some hosts return no
/// OpenGraph tags to a non-browser UA.
pub const EMBED_FETCH_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
/// The short link-preview UA Signal Desktop sends (embeds-fixes): big sites serve their OpenGraph head to
/// link-preview crawlers but a JavaScript bot challenge to an unknown "browser" without JavaScript. Like
/// [`EMBED_FETCH_UA`] it names nothing about Cipherline; the unfurler falls back to the browser UA.
pub const EMBED_PREVIEW_UA: &str = "WhatsApp/2";
pub const MAX_EMBED_URL_LENGTH: usize = 2048;

/// The only two User-Agents an embed request may carry.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Ua {
    #[default]
    Browser,
    Preview,
}

impl Ua {
    pub fn as_str(self) -> &'static str {
        match self {
            Ua::Browser => EMBED_FETCH_UA,
            Ua::Preview => EMBED_PREVIEW_UA,
        }
    }
}

/// The status of a "non-2xx" fetch error (`HTTP 404` -> 404): the site answered, so it is reachable.
pub fn http_status_of(err: &str) -> Option<u16> {
    err.strip_prefix("HTTP ")?.trim().parse().ok()
}

/// The content type of an "unexpected content type" fetch error (empty when it carried none).
pub fn unexpected_type_of(err: &str) -> Option<&str> {
    let rest = err.strip_prefix("Unexpected content type")?;
    Some(rest.strip_prefix(": ").unwrap_or(""))
}

pub struct RawResponse {
    pub status: u16,
    /// Lower-cased header names.
    pub headers: BTreeMap<String, String>,
    pub body: Box<dyn Read + Send>,
}

impl RawResponse {
    pub fn header(&self, name: &str) -> &str {
        self.headers.get(name).map(String::as_str).unwrap_or("")
    }
    /// Content type without parameters, lower-cased.
    pub fn content_type(&self) -> String {
        self.header("content-type").split(';').next().unwrap_or("").trim().to_ascii_lowercase()
    }
}

/// One GET to an already-checked, pinned address. Must NOT follow redirects.
pub trait Transport: Send + Sync {
    fn get(&self, url: &str, pin: SocketAddr, headers: &[(String, String)], timeout: Option<Duration>, read_timeout: Option<Duration>) -> Result<RawResponse, String>;
}

pub type ResolveFn = dyn Fn(&url::Url) -> Result<SocketAddr, String> + Send + Sync;

#[derive(Clone)]
pub struct Net {
    pub transport: Arc<dyn Transport>,
    pub resolve: Arc<ResolveFn>,
}

impl Net {
    /// The real thing: SChannel / rustls via ureq, the SSRF-checking resolver.
    pub fn system() -> Net {
        Net { transport: Arc::new(UreqTransport), resolve: Arc::new(net::resolve_public) }
    }
}

pub struct UreqTransport;

impl Transport for UreqTransport {
    fn get(&self, url: &str, pin: SocketAddr, headers: &[(String, String)], timeout: Option<Duration>, read_timeout: Option<Duration>) -> Result<RawResponse, String> {
        let mut b = net::pin(net::agent_builder().timeout_connect(Duration::from_secs(15)), pin).redirects(0);
        if let Some(t) = timeout {
            b = b.timeout(t);
        }
        if let Some(t) = read_timeout {
            b = b.timeout_read(t);
        }
        let mut req = b.build().get(url);
        for (k, v) in headers {
            req = req.set(k, v);
        }
        let resp = match req.call() {
            Ok(r) => r,
            Err(ureq::Error::Status(_, r)) => r,
            Err(_) => return Err("request failed".into()),
        };
        let mut map = BTreeMap::new();
        for name in resp.headers_names() {
            if let Some(v) = resp.header(&name) {
                map.insert(name.to_ascii_lowercase(), v.to_owned());
            }
        }
        Ok(RawResponse { status: resp.status(), headers: map, body: Box::new(resp.into_reader()) })
    }
}

/// Bounded https URL without credentials; returns the parsed URL.
pub fn assert_https_url_shape(raw: &str) -> Result<url::Url, String> {
    if raw.is_empty() || raw.len() > MAX_EMBED_URL_LENGTH {
        return Err("Invalid URL".into());
    }
    let u = url::Url::parse(raw).map_err(|_| "Invalid URL".to_string())?;
    if u.scheme() != "https" {
        return Err("Only https URLs are fetched".into());
    }
    if !u.username().is_empty() || u.password().is_some() || u.as_str().len() > MAX_EMBED_URL_LENGTH {
        return Err("Invalid URL".into());
    }
    Ok(u)
}

pub type HostPolicy<'a> = Option<&'a (dyn Fn(&str) -> bool + Sync)>;

pub struct OpenOptions<'a> {
    /// Extra request headers (only ones the caller built itself).
    pub headers: Vec<(String, String)>,
    pub max_redirects: usize,
    /// Time allowed until the response headers arrive (all hops together).
    pub headers_timeout: Duration,
    /// The body's idle timeout (None = the overall budget below governs).
    pub read_timeout: Option<Duration>,
    /// Overall deadline for headers AND body of each hop (None = unbounded: media streams).
    pub overall: Option<Duration>,
    /// Optional per-hop host policy (e.g. a provider's own page hosts).
    pub host_allowed: HostPolicy<'a>,
    /// Which of the two stock UAs to send.
    pub ua: Ua,
}

pub struct Opened {
    pub resp: RawResponse,
    pub final_url: String,
}

/// Opens a GET and follows redirects, validating and pinning every hop. Returns the first
/// non-redirect response (any status); the caller reads or drops it.
pub fn open_pinned(net: &Net, raw_url: &str, opts: &OpenOptions) -> Result<Opened, String> {
    let deadline = Instant::now() + opts.headers_timeout;
    let mut url = assert_https_url_shape(raw_url)?;
    let mut hop = 0;
    loop {
        let host = url.host_str().unwrap_or("").to_ascii_lowercase();
        if let Some(allowed) = opts.host_allowed {
            if !allowed(&host) {
                return Err("Host not allowed".into());
            }
        }
        // Resolve + SSRF-check THIS hop, then connect to exactly the address that was checked.
        let pin = (net.resolve)(&url)?;
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err("Request timed out".into());
        }
        let mut headers = vec![("User-Agent".to_owned(), opts.ua.as_str().to_owned()), ("Accept-Encoding".to_owned(), "identity".to_owned())];
        headers.extend(opts.headers.iter().cloned());
        let resp = net.transport.get(url.as_str(), pin, &headers, opts.overall.map(|_| remaining), opts.read_timeout)?;
        let loc = resp.header("location").to_owned();
        if (300..400).contains(&resp.status) && !loc.is_empty() {
            drop(resp);
            if hop >= opts.max_redirects {
                return Err("Too many redirects".into());
            }
            let next = url.join(&loc).map_err(|_| "Bad redirect".to_string())?;
            url = assert_https_url_shape(next.as_str())?;
            hop += 1;
            continue;
        }
        return Ok(Opened { resp, final_url: url.to_string() });
    }
}

pub struct TextFetchOptions<'a> {
    pub accept: &'a str,
    /// Allowed media types (lower-case, no parameters).
    pub allowed_types: &'a [&'a str],
    pub max_bytes: usize,
    /// Whole-request deadline (headers AND body).
    pub timeout: Duration,
    pub max_redirects: usize,
    /// When true a body over `max_bytes` is cut there; otherwise it is an error.
    pub truncate: bool,
    pub host_allowed: HostPolicy<'a>,
}

/// What a page read adds to [`TextFetchOptions`] (all off by default).
#[derive(Default)]
pub struct TextExtra<'a> {
    pub ua: Ua,
    /// An HTML page read for its metadata: stop as soon as `</head>` (or `stop_at`) has arrived, accept a
    /// response without a Content-Type when its first bytes are HTML, and return what has arrived when the
    /// body breaks mid-way instead of failing.
    pub html_head: bool,
    pub stop_at: Option<&'a regex::Regex>,
}

#[derive(Debug)]
pub struct TextResult {
    pub text: String,
    pub final_url: String,
    pub truncated: bool,
    pub status: u16,
}

/// The first bytes of a response look like an HTML document.
pub fn looks_like_html(first: &str) -> bool {
    let head: String = first.chars().take(2048).collect();
    let mut rest = head.trim_start();
    while let Some(r) = rest.strip_prefix("<!--") {
        match r.find("-->") {
            Some(i) => rest = r[i + 3..].trim_start(),
            None => return false,
        }
    }
    let l = rest.to_ascii_lowercase();
    l.starts_with("<!doctype html") || l.starts_with("<html") || l.starts_with("<head")
}

/// Reads a body until `</head>` (or `stop_at`) has arrived, `max` bytes, or the body ends / breaks.
/// Returns (bytes, cut at `max`).
fn read_head(mut body: Box<dyn Read + Send>, max: usize, stop_at: Option<&regex::Regex>) -> (Vec<u8>, bool) {
    let head_end = regex::Regex::new(r"(?i)</head\s*>").unwrap();
    let stop = stop_at.unwrap_or(&head_end);
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 64 * 1024];
    let mut scan_from = 0usize;
    loop {
        match body.read(&mut chunk) {
            Ok(0) => return (buf, false),
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                let from = scan_from.saturating_sub(256);
                let tail: String = buf[from..].iter().map(|b| *b as char).collect();
                scan_from = buf.len();
                if buf.len() > max {
                    buf.truncate(max);
                    return (buf, true);
                }
                if stop.is_match(&tail) {
                    return (buf, false);
                }
            }
            // A body that breaks mid-head: what arrived may already hold the metadata.
            Err(_) => return (buf, false),
        }
    }
}

/// Reads at most `max` bytes (+1 to detect overflow).
fn read_capped(body: Box<dyn Read + Send>, max: usize) -> Result<(Vec<u8>, bool), String> {
    let mut buf = Vec::new();
    body.take(max as u64 + 1).read_to_end(&mut buf).map_err(|_| "read failed".to_string())?;
    let over = buf.len() > max;
    if over {
        buf.truncate(max);
    }
    Ok((buf, over))
}

/// A small text document (an HTML page head, an oEmbed JSON) under the rules above.
pub fn fetch_text_pinned(net: &Net, raw_url: &str, o: &TextFetchOptions) -> Result<TextResult, String> {
    fetch_text_pinned_ex(net, raw_url, o, &TextExtra::default())
}

pub fn fetch_text_pinned_ex(net: &Net, raw_url: &str, o: &TextFetchOptions, x: &TextExtra) -> Result<TextResult, String> {
    let opened = open_pinned(
        net,
        raw_url,
        &OpenOptions { headers: vec![("Accept".into(), o.accept.into())], max_redirects: o.max_redirects, headers_timeout: o.timeout, read_timeout: None, overall: Some(o.timeout), host_allowed: o.host_allowed, ua: x.ua },
    )?;
    let Opened { resp, final_url } = opened;
    let status = resp.status;
    if !(200..300).contains(&status) {
        return Err(format!("HTTP {status}"));
    }
    let ty = resp.content_type();
    // An untyped HTML head is sniffed below (its first bytes must be HTML).
    let untyped = x.html_head && ty.is_empty();
    if !o.allowed_types.contains(&ty.as_str()) && !untyped {
        return Err(format!("Unexpected content type: {ty}"));
    }
    let declared: usize = resp.header("content-length").parse().unwrap_or(0);
    if !o.truncate && declared > o.max_bytes {
        return Err("Response too large".into());
    }
    let (bytes, over) = if x.html_head { read_head(resp.body, o.max_bytes, x.stop_at) } else { read_capped(resp.body, o.max_bytes)? };
    if over && !o.truncate {
        return Err("Response too large".into());
    }
    let text = String::from_utf8_lossy(&bytes).into_owned();
    if untyped && !looks_like_html(&text) {
        return Err("Unexpected content type".into());
    }
    Ok(TextResult { text, final_url, truncated: over, status })
}

pub const IMAGE_TYPES: &[&str] = &["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"];

/// A raster image under a byte cap; anything else (SVG, HTML, too large) is an error.
pub fn fetch_image_pinned(net: &Net, url: &str, max_bytes: usize, timeout: Duration, max_redirects: usize, host_allowed: HostPolicy) -> Result<(Vec<u8>, String), String> {
    fetch_image_pinned_ua(net, url, max_bytes, timeout, max_redirects, host_allowed, Ua::Browser)
}

pub fn fetch_image_pinned_ua(net: &Net, url: &str, max_bytes: usize, timeout: Duration, max_redirects: usize, host_allowed: HostPolicy, ua: Ua) -> Result<(Vec<u8>, String), String> {
    let Opened { resp, .. } = open_pinned(
        net,
        url,
        &OpenOptions { headers: vec![("Accept".into(), "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1".into())], max_redirects, headers_timeout: timeout, read_timeout: None, overall: Some(timeout), host_allowed, ua },
    )?;
    if !(200..300).contains(&resp.status) {
        return Err(format!("HTTP {}", resp.status));
    }
    let ty = resp.content_type();
    if !IMAGE_TYPES.contains(&ty.as_str()) {
        return Err("Not an image".into());
    }
    let declared: usize = resp.header("content-length").parse().unwrap_or(0);
    if declared > max_bytes {
        return Err("Image too large".into());
    }
    let (bytes, over) = read_capped(resp.body, max_bytes)?;
    if over {
        return Err("Image too large".into());
    }
    Ok((bytes, ty))
}

/// Test doubles shared by the embeds' tests.
#[cfg(test)]
pub(crate) mod testkit {
    use super::*;
    use std::io::Cursor;
    use std::sync::Mutex;

    pub struct Hit {
        pub url: String,
        pub pin: SocketAddr,
        pub headers: Vec<(String, String)>,
    }

    pub type Handler = Box<dyn Fn(&url::Url, &[(String, String)]) -> (u16, Vec<(&'static str, String)>, Vec<u8>) + Send + Sync>;

    /// Answers every request from a closure and records what was asked.
    pub struct Fake {
        pub hits: Mutex<Vec<Hit>>,
        pub handler: Handler,
    }

    impl Transport for Fake {
        fn get(&self, url: &str, pin: SocketAddr, headers: &[(String, String)], _t: Option<Duration>, _r: Option<Duration>) -> Result<RawResponse, String> {
            self.hits.lock().unwrap().push(Hit { url: url.into(), pin, headers: headers.to_vec() });
            let u = url::Url::parse(url).unwrap();
            let (status, hdrs, body) = (self.handler)(&u, headers);
            let mut map = BTreeMap::new();
            for (k, v) in hdrs {
                map.insert(k.to_owned(), v);
            }
            Ok(RawResponse { status, headers: map, body: Box::new(Cursor::new(body)) })
        }
    }

    /// Hosts the tests treat as public; everything else is refused like the real resolver would.
    pub fn fake_net(handler: Handler) -> (Net, Arc<Fake>) {
        let fake = Arc::new(Fake { hits: Mutex::new(vec![]), handler });
        // Named hosts are "public" (no DNS in tests); IP literals and local names go through the
        // REAL resolver so the SSRF rules are exercised for real.
        let resolve: Arc<ResolveFn> = Arc::new(|u: &url::Url| match u.host() {
            Some(url::Host::Domain(d)) if d != "localhost" && !d.ends_with(".local") && !d.ends_with(".localhost") => Ok("93.184.215.14:443".parse().unwrap()),
            _ => net::resolve_public(u),
        });
        (Net { transport: fake.clone(), resolve }, fake)
    }

    pub fn html(body: &str) -> (u16, Vec<(&'static str, String)>, Vec<u8>) {
        (200, vec![("content-type", "text/html; charset=utf-8".into())], body.as_bytes().to_vec())
    }
    pub fn json(body: &str) -> (u16, Vec<(&'static str, String)>, Vec<u8>) {
        (200, vec![("content-type", "application/json".into())], body.as_bytes().to_vec())
    }
    pub fn png() -> (u16, Vec<(&'static str, String)>, Vec<u8>) {
        (200, vec![("content-type", "image/png".into())], PNG.to_vec())
    }
    pub fn redirect(to: &str) -> (u16, Vec<(&'static str, String)>, Vec<u8>) {
        (302, vec![("location", to.into())], vec![])
    }
    /// A 1x1 PNG.
    pub const PNG: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0xfc, 0xcf, 0xc0, 0xf0, 0x1f, 0x00, 0x05, 0x85, 0x01, 0x80, 0x84, 0xa9, 0x8c, 0x21, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];
}

#[cfg(test)]
mod tests {
    use super::testkit::*;
    use super::*;

    fn opts() -> OpenOptions<'static> {
        OpenOptions { headers: vec![], max_redirects: 5, headers_timeout: Duration::from_secs(4), read_timeout: None, overall: None, host_allowed: None, ua: Ua::Browser }
    }

    fn ok_handler() -> Handler {
        Box::new(|_, _| html("<html></html>"))
    }

    /// A transport that counts calls, with the REAL resolver (literal addresses never touch DNS).
    fn real_resolver_net() -> (Net, Arc<Fake>) {
        let fake = Arc::new(Fake { hits: Default::default(), handler: ok_handler() });
        (Net { transport: fake.clone(), resolve: Arc::new(net::resolve_public) }, fake)
    }

    #[test]
    fn url_shape_refusals() {
        for bad in ["http://a.example/", "file:///etc/passwd", "https://u:p@a.example/", "", "not a url", &format!("https://a.example/{}", "x".repeat(2100))] {
            assert!(assert_https_url_shape(bad).is_err(), "{bad}");
        }
        assert!(assert_https_url_shape("https://a.example/ok").is_ok());
    }

    #[test]
    fn private_loopback_linklocal_and_mapped_targets_never_reach_the_transport() {
        let (n, fake) = real_resolver_net();
        let targets = [
            "https://127.0.0.1/", "https://10.1.2.3/page", "https://192.168.1.1/", "https://169.254.169.254/latest/meta-data", "https://172.16.0.1/",
            "https://100.64.0.1/", "https://0.0.0.0/", "https://[::1]/", "https://[::]/", "https://[fe80::1]/", "https://[fd00::1]/", "https://[ff02::1]/",
            // IPv4 hidden in IPv6 (the WHATWG parser re-serialises these in hex):
            "https://[::ffff:10.0.0.1]/", "https://[::ffff:7f00:1]/", "https://[::ffff:a9fe:a9fe]/", "https://[64:ff9b::a00:1]/", "https://[2002:a00:1::]/", "https://[::127.0.0.1]/",
            // Alternate IPv4 spellings the URL parser normalises to dotted quads:
            "https://2130706433/", "https://0x7f.1/", "https://017700000001/", "https://127.1/",
            "https://localhost/", "https://printer.local/", "https://x.localhost/",
        ];
        for t in targets {
            assert!(open_pinned(&n, t, &opts()).is_err(), "{t} must be refused");
        }
        assert!(fake.hits.lock().unwrap().is_empty(), "no request may leave for a private target");
        // Positive control: the same URLs DO reach the transport when the guard is out of the way.
        let permissive = Net { transport: fake.clone(), resolve: Arc::new(|u: &url::Url| Ok(SocketAddr::new("93.184.215.14".parse().unwrap(), u.port_or_known_default().unwrap_or(443)))) };
        for t in ["https://127.0.0.1/", "https://[::1]/", "https://[::ffff:10.0.0.1]/"] {
            assert!(open_pinned(&permissive, t, &opts()).is_ok(), "{t}");
        }
        assert_eq!(fake.hits.lock().unwrap().len(), 3, "without the guard the requests go out: the test is sensitive to it");
        // And a public literal passes the real resolver.
        assert!(open_pinned(&n, "https://1.1.1.1/", &opts()).is_ok());
    }

    #[test]
    fn the_connection_is_pinned_to_the_address_that_was_checked() {
        let (n, fake) = fake_net(ok_handler());
        open_pinned(&n, "https://pages.example/x", &opts()).unwrap();
        let hits = fake.hits.lock().unwrap();
        assert_eq!(hits[0].pin, "93.184.215.14:443".parse().unwrap());
    }

    #[test]
    fn no_cookie_referrer_or_auth_and_one_stock_user_agent() {
        let (n, fake) = fake_net(ok_handler());
        open_pinned(&n, "https://pages.example/x", &OpenOptions { headers: vec![("Accept".into(), "text/html".into())], ..opts() }).unwrap();
        for h in &fake.hits.lock().unwrap()[0].headers {
            let k = h.0.to_ascii_lowercase();
            assert!(!matches!(k.as_str(), "cookie" | "referer" | "authorization" | "origin"), "{k}");
        }
        let names: Vec<_> = fake.hits.lock().unwrap()[0].headers.iter().map(|h| h.0.clone()).collect();
        assert!(names.contains(&"User-Agent".to_string()) && names.contains(&"Accept-Encoding".to_string()));
        let hits = fake.hits.lock().unwrap();
        let ua = &hits[0].headers.iter().find(|h| h.0 == "User-Agent").unwrap().1;
        assert_eq!(ua, EMBED_FETCH_UA);
    }

    #[test]
    fn a_redirect_to_a_private_address_is_refused_at_that_hop() {
        let (n, fake) = fake_net(Box::new(|u, _| if u.path() == "/to-private" { redirect("https://10.0.0.7/admin") } else { html("") }));
        assert!(open_pinned(&n, "https://pages.example/to-private", &opts()).is_err());
        let urls: Vec<String> = fake.hits.lock().unwrap().iter().map(|h| h.url.clone()).collect();
        assert_eq!(urls, ["https://pages.example/to-private"], "the private hop is never requested");
    }

    #[test]
    fn redirect_to_http_or_credentials_is_refused() {
        for loc in ["http://pages.example/plain", "https://u:p@pages.example/x", "javascript:alert(1)"] {
            let l = loc.to_owned();
            let (n, _) = fake_net(Box::new(move |_, _| redirect(&l)));
            assert!(open_pinned(&n, "https://pages.example/a", &opts()).is_err(), "{loc}");
        }
    }

    #[test]
    fn relative_redirects_are_followed_and_at_most_five() {
        let (n, fake) = fake_net(Box::new(|u, _| {
            let hop: u32 = u.path().trim_start_matches("/hop").parse().unwrap_or(0);
            if u.path().starts_with("/hop") && hop < 3 { redirect(&format!("/hop{}", hop + 1)) } else { html("done") }
        }));
        let o = open_pinned(&n, "https://pages.example/hop0", &opts()).unwrap();
        assert_eq!(o.final_url, "https://pages.example/hop3");
        assert_eq!(fake.hits.lock().unwrap().len(), 4);
        let (n, fake) = fake_net(Box::new(|u, _| {
            let hop: u32 = u.path().trim_start_matches("/hop").parse().unwrap_or(0);
            redirect(&format!("/hop{}", hop + 1))
        }));
        assert!(open_pinned(&n, "https://pages.example/hop0", &opts()).is_err());
        assert_eq!(fake.hits.lock().unwrap().len(), 6, "the first request + 5 followed hops, then refused");
    }

    #[test]
    fn the_host_policy_applies_on_every_hop() {
        let (n, fake) = fake_net(Box::new(|u, _| if u.host_str() == Some("medal.tv") { redirect("https://other.example/x") } else { html("") }));
        let only_medal = |h: &str| h == "medal.tv";
        let o = OpenOptions { host_allowed: Some(&only_medal), ..opts() };
        assert!(open_pinned(&n, "https://medal.tv/clip", &o).is_err());
        assert_eq!(fake.hits.lock().unwrap().len(), 1);
        assert!(open_pinned(&n, "https://other.example/", &o).is_err());
    }

    #[test]
    fn text_fetch_type_status_and_size_rules() {
        let big = "x".repeat(700 * 1024);
        let (n, _) = fake_net(Box::new(move |u, _| match u.path() {
            "/json" => json("{}"),
            "/big" => html(&big),
            "/404" => (404, vec![("content-type", "text/html".into())], vec![]),
            _ => html("<title>t</title>"),
        }));
        let o = |truncate| TextFetchOptions { accept: "text/html", allowed_types: &["text/html"], max_bytes: 512 * 1024, timeout: Duration::from_secs(4), max_redirects: 5, truncate, host_allowed: None };
        assert!(fetch_text_pinned(&n, "https://pages.example/json", &o(true)).is_err(), "json is not html");
        assert!(fetch_text_pinned(&n, "https://pages.example/404", &o(true)).is_err());
        let t = fetch_text_pinned(&n, "https://pages.example/big", &o(true)).unwrap();
        assert!(t.truncated && t.text.len() == 512 * 1024);
        assert!(fetch_text_pinned(&n, "https://pages.example/big", &o(false)).is_err());
        assert!(!fetch_text_pinned(&n, "https://pages.example/ok", &o(true)).unwrap().truncated);
    }

    #[test]
    fn images_are_raster_and_capped() {
        let (n, _) = fake_net(Box::new(|u, _| match u.path() {
            "/huge.png" => (200, vec![("content-type", "image/png".into())], vec![0; 5 * 1024 * 1024 + 10]),
            "/svg" => (200, vec![("content-type", "image/svg+xml".into())], b"<svg/>".to_vec()),
            _ => png(),
        }));
        let f = |p: &str| fetch_image_pinned(&n, &format!("https://img.example{p}"), 5 * 1024 * 1024, Duration::from_secs(4), 5, None);
        assert!(f("/huge.png").unwrap_err().contains("too large"));
        assert!(f("/svg").unwrap_err().contains("Not an image"));
        let (bytes, mime) = f("/hero.png").unwrap();
        assert_eq!((mime.as_str(), bytes.as_slice()), ("image/png", PNG));
    }

    // ═══ page reads: user agent, `</head>` stop, untyped HTML, status ═══════════

    fn head_opts() -> TextFetchOptions<'static> {
        TextFetchOptions { accept: "text/html", allowed_types: &["text/html"], max_bytes: 1024 * 1024, timeout: Duration::from_secs(4), max_redirects: 5, truncate: true, host_allowed: None }
    }

    #[test]
    fn a_page_head_is_read_only_until_head_ends_and_the_status_comes_back() {
        let body = format!("<html><head><title>t</title></head><body>{}</body></html>", "x".repeat(900 * 1024));
        let (n, _) = fake_net(Box::new(move |_, _| html(&body)));
        let r = fetch_text_pinned_ex(&n, "https://pages.example/p", &head_opts(), &TextExtra { html_head: true, ..Default::default() }).unwrap();
        assert!(r.text.contains("</head>") && r.text.len() <= 64 * 1024, "stopped within the first read after </head>: {}", r.text.len());
        assert_eq!(r.status, 200);
        // Without html_head the whole body (up to the cap) is read.
        let r = fetch_text_pinned_ex(&n, "https://pages.example/p", &head_opts(), &TextExtra::default()).unwrap();
        assert!(r.text.len() > 800 * 1024);
    }

    #[test]
    fn an_untyped_response_is_accepted_only_for_html_heads_and_only_if_it_looks_like_html() {
        let (n, _) = fake_net(Box::new(|u, _| match u.path() {
            "/html" => (200, vec![], b"<!-- c --><!DOCTYPE html><html><head><title>t</title></head>".to_vec()),
            "/junk" => (200, vec![], b"\x89PNG....".to_vec()),
            "/typed-image" => (200, vec![("content-type", "image/png".into())], PNG.to_vec()),
            _ => (500, vec![], vec![]),
        }));
        let x = TextExtra { html_head: true, ..Default::default() };
        assert!(fetch_text_pinned_ex(&n, "https://pages.example/html", &head_opts(), &x).is_ok());
        assert_eq!(fetch_text_pinned_ex(&n, "https://pages.example/junk", &head_opts(), &x).unwrap_err(), "Unexpected content type");
        // Without html_head an untyped body is refused (as before).
        assert!(fetch_text_pinned_ex(&n, "https://pages.example/html", &head_opts(), &TextExtra::default()).is_err());
        // A typed non-HTML answer carries its type, so the unfurler can read it as media.
        let e = fetch_text_pinned_ex(&n, "https://pages.example/typed-image", &head_opts(), &x).unwrap_err();
        assert_eq!((unexpected_type_of(&e), http_status_of(&e)), (Some("image/png"), None));
        let e = fetch_text_pinned_ex(&n, "https://pages.example/boom", &head_opts(), &x).unwrap_err();
        assert_eq!((http_status_of(&e), unexpected_type_of(&e)), (Some(500), None));
    }

    #[test]
    fn the_user_agent_is_one_of_the_two_stock_ones_and_defaults_to_the_browser() {
        let (n, f) = fake_net(Box::new(|_, _| html("<title>t</title>")));
        for (ua, want) in [(Ua::Browser, EMBED_FETCH_UA), (Ua::Preview, EMBED_PREVIEW_UA)] {
            fetch_text_pinned_ex(&n, "https://pages.example/p", &head_opts(), &TextExtra { ua, ..Default::default() }).unwrap();
            let hits = f.hits.lock().unwrap();
            let got = hits.last().unwrap().headers.iter().find(|(k, _)| k == "User-Agent").map(|(_, v)| v.clone()).unwrap();
            assert_eq!(got, want);
        }
        assert!(!EMBED_PREVIEW_UA.to_ascii_lowercase().contains("cipherline"));
        assert_eq!(Ua::default(), Ua::Browser);
        fetch_text_pinned(&n, "https://pages.example/p", &head_opts()).unwrap();
        assert!(f.hits.lock().unwrap().last().unwrap().headers.iter().any(|(k, v)| k == "User-Agent" && v == EMBED_FETCH_UA));
    }

    #[test]
    fn looks_like_html_rules() {
        for ok in ["<!doctype html><html>", "  <html lang=en>", "<head>", "<!-- a --> <!-- b --><!DOCTYPE HTML>"] {
            assert!(looks_like_html(ok), "{ok}");
        }
        for bad in ["", "{\"a\":1}", "<?xml version=\"1.0\"?><svg/>", "<!-- unterminated <html>", "GIF89a"] {
            assert!(!looks_like_html(bad), "{bad}");
        }
    }
}
