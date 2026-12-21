//! Outbound HTTP the host does on the renderer's behalf, with Electron's
//! guards (`net-guard.ts`, `upload-host-policy.ts`):
//! - uploads go ONLY to `https://media.cipherline.chat` or the R2 account endpoint (path-style presigned PUT);
//! - remote image fetches are https-only, ≤ 2048-char URLs, never to a
//!   private / loopback / link-local / reserved address, with DNS PINNED to
//!   the address that was checked (no rebinding between check and connect),
//!   ≤ 3 redirects each re-checked, ≤ 25 MiB, image content types only.

use std::io::Read;
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};

pub const MEDIA_UPLOAD_HOSTS: &[&str] = &["media.cipherline.chat", crate::static_server::R2_MEDIA_HOST];
pub const MAX_REMOTE_IMAGE_URL_LENGTH: usize = 2048;
pub const FETCH_MAX_BYTES: u64 = 25 * 1024 * 1024;
const FETCH_IMAGE_TYPES: &[&str] = &["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp", "image/avif", "image/bmp", "image/x-icon", "image/vnd.microsoft.icon"];

pub fn ipv4_private(b: [u8; 4]) -> bool {
    let [a, c, d, _] = b;
    a == 0
        || a == 10
        || a == 127
        || (a == 169 && c == 254)
        || (a == 172 && (16..=31).contains(&c))
        || (a == 192 && c == 168)
        || (a == 100 && (64..=127).contains(&c))
        || (a == 192 && c == 0 && d == 0)
        || (a == 192 && c == 0 && d == 2)
        || (a == 198 && (c == 18 || c == 19))
        || (a == 198 && c == 51 && d == 100)
        || (a == 203 && c == 0 && d == 113)
        || a >= 224
}

pub fn ipv6_private(b: [u8; 16]) -> bool {
    let v4 = |i: usize| ipv4_private([b[i], b[i + 1], b[i + 2], b[i + 3]]);
    let starts = |p: &[u8]| b.starts_with(p);
    if starts(&[0; 12]) || starts(&[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff]) || starts(&[0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 0]) {
        return v4(12);
    }
    if starts(&[0x00, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0]) {
        return v4(12);
    }
    if starts(&[0x00, 0x64, 0xff, 0x9b, 0x00, 0x01]) {
        return true;
    }
    if b[0] == 0x20 && b[1] == 0x02 {
        return v4(2);
    }
    starts(&[0x20, 0x01, 0x00, 0x00])
        || starts(&[0x20, 0x01, 0x0d, 0xb8])
        || starts(&[0x01, 0x00, 0, 0, 0, 0, 0, 0])
        || (b[0] == 0xfe && (b[1] & 0xc0) == 0x80)
        || (b[0] == 0xfe && (b[1] & 0xc0) == 0xc0)
        || (b[0] & 0xfe) == 0xfc
        || b[0] == 0xff
}

pub fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => ipv4_private(v.octets()),
        IpAddr::V6(v) => ipv6_private(v.octets()),
    }
}

/// `checkUploadUrl` (packaged mode: no dev hosts).
pub fn check_upload_url(raw: &str) -> Result<url::Url, &'static str> {
    if raw.is_empty() || raw.len() > 4096 {
        return Err("malformed");
    }
    let u = url::Url::parse(raw).map_err(|_| "malformed")?;
    if !u.username().is_empty() || u.password().is_some() {
        return Err("userinfo");
    }
    let host = u.host_str().unwrap_or("").to_ascii_lowercase();
    if !MEDIA_UPLOAD_HOSTS.contains(&host.as_str()) {
        return Err("host");
    }
    if u.scheme() != "https" {
        return Err("scheme");
    }
    if u.port().is_some_and(|p| p != 443) {
        return Err("port");
    }
    Ok(u)
}

/// `assertRemoteImageUrlShape`.
pub fn check_image_url_shape(raw: &str) -> Result<url::Url, &'static str> {
    if raw.is_empty() || raw.len() > MAX_REMOTE_IMAGE_URL_LENGTH {
        return Err("Invalid image URL");
    }
    let u = url::Url::parse(raw).map_err(|_| "Invalid image URL")?;
    if u.scheme() != "https" {
        return Err("Only https images are fetched");
    }
    if !u.username().is_empty() || u.password().is_some() || u.as_str().len() > MAX_REMOTE_IMAGE_URL_LENGTH {
        return Err("Invalid image URL");
    }
    Ok(u)
}

/// `assertPublicHttpUrl`: resolve and refuse private targets; returns the address to pin.
pub fn resolve_public(u: &url::Url) -> Result<SocketAddr, String> {
    let host = u.host_str().ok_or("Invalid URL")?.trim_start_matches('[').trim_end_matches(']').to_owned();
    let bare = host.trim_end_matches('.').to_ascii_lowercase();
    if bare == "localhost" || bare.ends_with(".local") || bare.ends_with(".localhost") {
        return Err("Refusing to fetch a local/loopback host".into());
    }
    let port = u.port_or_known_default().ok_or("Invalid URL")?;
    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_private_ip(ip) {
            return Err("Refusing to fetch a private/loopback address".into());
        }
        return Ok(SocketAddr::new(ip, port));
    }
    let addrs: Vec<SocketAddr> = (host.as_str(), port).to_socket_addrs().map_err(|_| "Host did not resolve".to_string())?.collect();
    if addrs.is_empty() {
        return Err("Host did not resolve".into());
    }
    if addrs.iter().any(|a| is_private_ip(a.ip())) {
        return Err("Host resolves to a private/loopback address".into());
    }
    Ok(*addrs.iter().find(|a| a.is_ipv4()).unwrap_or(&addrs[0]))
}

/// Platform TLS: SChannel on Windows (system trust store), rustls elsewhere.
pub fn agent_builder() -> ureq::AgentBuilder {
    let b = ureq::AgentBuilder::new();
    // Optional SOCKS5 proxy (src/proxy.rs): every host request goes through the loopback relay (HTTP CONNECT), or, when
    // the relay could not start, to a dead port. Never direct.
    let b = match crate::proxy::http_proxy().and_then(|u| ureq::Proxy::new(u).ok()) {
        Some(p) => b.proxy(p),
        None => b,
    };
    #[cfg(windows)]
    let b = match native_tls::TlsConnector::new() {
        Ok(c) => b.tls_connector(std::sync::Arc::new(c)),
        Err(_) => b,
    };
    b
}

/// Pins the connection to the address the SSRF guard checked. With the proxy on, the connection goes to the proxy (whose
/// address a pinned resolver would hijack), so the pin is skipped there: the proxy resolves the name itself.
pub fn pin(b: ureq::AgentBuilder, pin: SocketAddr) -> ureq::AgentBuilder {
    if crate::proxy::http_proxy().is_some() {
        return b;
    }
    b.resolver(move |_: &str| -> std::io::Result<Vec<SocketAddr>> { Ok(vec![pin]) })
}

fn pinned_agent(pin_to: SocketAddr) -> ureq::Agent {
    pin(agent_builder(), pin_to)
        .redirects(0)
        .timeout(std::time::Duration::from_secs(15))
        .build()
}

/// `net:fetch-binary`: a remote image as `{ b64, mimeType }`.
pub fn fetch_image(raw: &str) -> Result<(Vec<u8>, String), String> {
    let mut url = check_image_url_shape(raw).map_err(str::to_owned)?;
    for _hop in 0..=3 {
        let pin = resolve_public(&url)?;
        let resp = match pinned_agent(pin)
            .get(url.as_str())
            .set("Accept", "image/*,*/*;q=0.8")
            .set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
            .call()
        {
            Ok(r) => r,
            Err(ureq::Error::Status(code, r)) if (300..400).contains(&code) => r,
            Err(e) => return Err(format!("fetch failed: {e}")),
        };
        if (300..400).contains(&resp.status()) {
            let loc = resp.header("location").ok_or("redirect without location")?;
            url = check_image_url_shape(url.join(loc).map_err(|_| "bad redirect")?.as_str()).map_err(str::to_owned)?;
            continue;
        }
        let mime = resp.content_type().to_ascii_lowercase();
        if !FETCH_IMAGE_TYPES.contains(&mime.as_str()) {
            return Err(format!("Not an image ({mime})"));
        }
        let mut buf = Vec::new();
        resp.into_reader().take(FETCH_MAX_BYTES + 1).read_to_end(&mut buf).map_err(|e| e.to_string())?;
        if buf.len() as u64 > FETCH_MAX_BYTES {
            return Err("Image too large".into());
        }
        return Ok((buf, mime));
    }
    Err("Too many redirects".into())
}

/// Per read / per write, so a connection that stops moving ends while a slow one does not.
pub const IO_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

fn upload_agent(pin_to: SocketAddr, io: std::time::Duration) -> ureq::Agent {
    pin(agent_builder(), pin_to)
        .redirects(0)
        .timeout_connect(std::time::Duration::from_secs(20))
        .timeout_read(io)
        .timeout_write(io)
        .build()
}

/// `net:stream-upload`: PUT a file to the presigned media URL, reporting progress.
pub fn stream_upload(raw_url: &str, path: &std::path::Path, content_type: &str, size: u64, progress: impl Fn(u64, u64) + Send + 'static) -> Result<(), String> {
    let url = check_upload_url(raw_url).map_err(|r| format!("Refusing to upload to a host that is not the Cipherline media host ({r})"))?;
    if content_type.len() > 200 {
        return Err("Invalid upload request".into());
    }
    let file = std::fs::File::open(path).map_err(|_| "Upload source not found".to_string())?;
    if file.metadata().map(|m| m.len()).unwrap_or(u64::MAX) != size {
        return Err("Upload size does not match the file".into());
    }
    let pin = resolve_public(&url)?;
    struct Progress<R, F: Fn(u64, u64)> {
        inner: R,
        done: u64,
        total: u64,
        cb: F,
    }
    impl<R: Read, F: Fn(u64, u64)> Read for Progress<R, F> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let n = self.inner.read(buf)?;
            self.done += n as u64;
            (self.cb)(self.done, self.total);
            Ok(n)
        }
    }
    let agent = upload_agent(pin, IO_TIMEOUT);
    let body = Progress { inner: std::io::BufReader::with_capacity(1 << 20, file), done: 0, total: size, cb: progress };
    match agent.put(url.as_str()).set("Content-Type", content_type).set("Content-Length", &size.to_string()).send(body) {
        Ok(_) => Ok(()),
        Err(ureq::Error::Status(code, _)) => Err(format!("Upload failed: HTTP {code}")),
        Err(e) => Err(format!("Upload failed: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_ranges_match_net_guard() {
        for ip in ["10.1.2.3", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.27", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1", "::1", "::ffff:10.0.0.1", "fe80::1", "fd00::1", "ff02::1", "2001:db8::1", "64:ff9b::a00:1", "2002:a00:1::"] {
            assert!(is_private_ip(ip.parse().unwrap()), "{ip} should be private");
        }
        for ip in ["1.1.1.1", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "64:ff9b::808:808"] {
            assert!(!is_private_ip(ip.parse().unwrap()), "{ip} should be public");
        }
    }

    #[test]
    fn a_silent_server_times_the_upload_out() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let pin = l.local_addr().unwrap();
        // Accept, read nothing back, keep the socket open.
        let server = std::thread::spawn(move || {
            let c = l.accept().unwrap();
            std::thread::sleep(std::time::Duration::from_secs(3));
            drop(c);
        });
        let t0 = std::time::Instant::now();
        let r = upload_agent(pin, std::time::Duration::from_millis(300)).put(&format!("http://{pin}/x")).send_bytes(b"data");
        assert!(r.is_err());
        assert!(t0.elapsed() < std::time::Duration::from_millis(2500), "{:?}", t0.elapsed());
        server.join().unwrap();
    }

    #[test]
    fn upload_url_policy() {
        assert!(check_upload_url("https://media.cipherline.chat/b/k?X-Amz=1").is_ok());
        assert_eq!(check_upload_url("http://media.cipherline.chat/x").unwrap_err(), "scheme");
        assert_eq!(check_upload_url("https://media.cipherline.chat:8443/x").unwrap_err(), "port");
        assert_eq!(check_upload_url("https://evil.example/x").unwrap_err(), "host");
        assert_eq!(check_upload_url("https://u:p@media.cipherline.chat/x").unwrap_err(), "userinfo");
        assert_eq!(check_upload_url("https://media.cipherline.chat.evil.example/x").unwrap_err(), "host");
        // R2 (desktop parity ee3790e4b): the account endpoint, path-style only; other accounts and lookalikes refused.
        let r2 = crate::static_server::R2_MEDIA_HOST;
        assert!(check_upload_url(&format!("https://{r2}/cipherline/channels/a/b?X-Amz-Signature=deadbeef")).is_ok());
        for bad in [format!("https://cipherline.{r2}/x"), "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/x".into(), format!("https://{r2}.evil.example/x"), format!("http://{r2}/x")] {
            assert!(check_upload_url(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn image_url_and_resolution_guards() {
        assert!(check_image_url_shape("http://x.example/a.png").is_err());
        assert!(check_image_url_shape(&format!("https://x.example/{}", "a".repeat(3000))).is_err());
        for bad in ["https://localhost/a.png", "https://printer.local/a.png", "https://127.0.0.1/a.png", "https://[::1]/a.png", "https://10.0.0.5/a.png", "https://169.254.169.254/latest"] {
            let u = url::Url::parse(bad).unwrap();
            assert!(resolve_public(&u).is_err(), "{bad}");
        }
        assert!(resolve_public(&url::Url::parse("https://1.1.1.1/a.png").unwrap()).is_ok());
    }
}
