//! Loopback HTTP server for the bundled renderer, mirroring Electron's
//! `prodServer` in `apps/desktop/electron/main.ts`.
//!
//! Why a server and not Tauri's own asset protocol: the API's CORS allows
//! `http://127.0.0.1:<port>` (Electron's packaged origin) but not
//! `http://tauri.localhost`, and changing the API is out of scope for an
//! isolated build. The port differs from Electron's (42917) so both apps can
//! run side by side, and the origin (hence IndexedDB) is distinct.
//!
//! Same guards as Electron: DNS-rebinding check (exact Host header), no path
//! traversal, SPA fallback to index.html, CSP + nosniff + no-referrer on every
//! response. Beyond it: the listener is exclusive (no other process can bind
//! over it on Windows), requests from other sites are refused, every response is
//! `Cross-Origin-Resource-Policy: same-origin`, and a pool of workers means one
//! reader that stops reading cannot hold up the others.

use std::net::TcpListener;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

pub const NEXT_PROD_PORT: u16 = 42937;
/// Requests served at once (media streams get threads of their own).
pub const WORKERS: usize = 8;
/// A relaunch can start while the old process's connections are still closing, and an exclusive bind refuses those.
const BIND_ATTEMPTS: u32 = 40;
const BIND_RETRY: Duration = Duration::from_millis(250);

/// Cloudflare R2 account endpoint next to media.cipherline.chat (Electron `R2_MEDIA_HOST`, upload-host-policy.ts).
pub const R2_MEDIA_HOST: &str = "ce156e0ba2f49f1b43f48866493871f5.r2.cloudflarestorage.com";
const API_CONNECT: &str = "https://api.cipherline.chat wss://api.cipherline.chat https://api-staging.cipherline.chat wss://api-staging.cipherline.chat https://media.cipherline.chat https://ce156e0ba2f49f1b43f48866493871f5.r2.cloudflarestorage.com https://rtc.cipherline.chat wss://rtc.cipherline.chat";
/// Electron `CALL_SERVER_CSP_CONNECT` (call-server-hosts.ts): the city call servers, exact hosts.
const CALL_SERVER_CONNECT: &str = "https://rtc-nyc.cipherline.chat wss://rtc-nyc.cipherline.chat https://rtc-la.cipherline.chat wss://rtc-la.cipherline.chat https://rtc-eu.cipherline.chat wss://rtc-eu.cipherline.chat https://rtc-chi.cipherline.chat wss://rtc-chi.cipherline.chat";
const KLIPY_CONNECT: &str = "https://api.klipy.com";
const KLIPY_IMG: &str = "https://static.klipy.com https://static1.klipy.com https://static2.klipy.com";

/// Electron's production CSP (main.ts), directive for directive.
pub fn production_csp() -> String {
    [
        "default-src 'self'".to_string(),
        "script-src 'self' blob: 'wasm-unsafe-eval' https://js.stripe.com https://*.js.stripe.com https://challenges.cloudflare.com".into(),
        "style-src 'self' 'unsafe-inline'".into(),
        // `ipc: http://ipc.localhost`: Tauri's own bridge (invoke / plugin:event). Tauri adds these itself when IT sets the
        // CSP; this server sets the header, so they must be listed here or every `listen` is refused by CSP and falls back
        // to the slower postMessage path, logging an error on every launch (the CI smoke check, 2026-12-01).
        format!("connect-src 'self' blob: ipc: http://ipc.localhost {API_CONNECT} {CALL_SERVER_CONNECT} https://api.stripe.com https://m.stripe.network https://link.com https://*.link.com https://challenges.cloudflare.com {KLIPY_CONNECT}"),
        format!("img-src 'self' data: blob: https://media.cipherline.chat https://{R2_MEDIA_HOST} https://*.stripe.com https://*.link.com {KLIPY_IMG}"),
        "media-src 'self' blob:".into(),
        "font-src 'self' data:".into(),
        "object-src 'self' blob:".into(),
        "worker-src 'self' blob:".into(),
        // clips.twitch.tv / player.twitch.tv / www.tiktok.com (link embeds phase 4): the Twitch and TikTok players,
        // mounted only when the viewer presses play, their URL built by the renderer from {provider, id} (never a
        // wildcard). Registered link media is served from THIS origin (/__cl/media/<token>), so `img-src` /
        // `media-src` need no new origin: 'self' already covers it (Electron needs `clmedia:` only because its
        // media comes from a custom scheme).
        "frame-src https://www.youtube-nocookie.com https://clips.twitch.tv https://player.twitch.tv https://www.tiktok.com https://player.vimeo.com https://streamable.com https://www.instagram.com https://open.spotify.com https://w.soundcloud.com https://embed.music.apple.com https://bandcamp.com https://widget.deezer.com https://embed.tidal.com blob: https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://link.com https://*.link.com https://challenges.cloudflare.com https://cipherline.chat http://clapp.localhost".into(),
        "frame-ancestors 'none'".into(),
        "base-uri 'self'".into(),
        "form-action 'self'".into(),
    ]
    .join("; ")
}

pub fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("html") => "text/html",
        Some("js") | Some("mjs") => "application/javascript",
        Some("css") => "text/css",
        Some("json") => "application/json",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("wav") => "audio/wav",
        Some("mp3") => "audio/mpeg",
        Some("webp") => "image/webp",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// Host header must be exactly our loopback origin (DNS-rebinding guard).
pub fn is_expected_host(host: Option<&str>, port: u16) -> bool {
    matches!(host, Some(h) if h == format!("127.0.0.1:{port}") || h == format!("localhost:{port}"))
}

/// Maps a request path to a file under `root`; `None` = refuse (403).
/// Only plain path segments are accepted: no `..`, no root/prefix, no backslash tricks.
pub fn resolve(root: &Path, url_path: &str) -> Option<PathBuf> {
    let path = url_path.split(['?', '#']).next().unwrap_or("/");
    let decoded = percent_decode(path)?;
    if decoded.contains('\\') || decoded.contains('\0') || decoded.contains(':') {
        return None;
    }
    let rel = decoded.trim_start_matches('/');
    let rel = if rel.is_empty() { "index.html" } else { rel };
    let rel_path = Path::new(rel);
    if !rel_path.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    let candidate = root.join(rel_path);
    Some(if candidate.is_file() { candidate } else { root.join("index.html") })
}

fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The device's theme state as JSON, for the shim's synchronous boot ask (Electron: the preload's
/// `theme:get-sync`), kept current by the host (theme_host.rs). Theme ids and colours only.
static BOOT_THEME: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
pub const BOOT_THEME_PATH: &str = "/__cl/boot-theme";

pub fn set_boot_theme(json: String) {
    *BOOT_THEME.lock().unwrap() = json;
}

fn boot_theme() -> String {
    let s = BOOT_THEME.lock().unwrap().clone();
    if s.is_empty() { r#"{"id":"dark","pref":"dark"}"#.into() } else { s }
}

/// `GET|HEAD /__cl/media/<token>`: the registry decides everything (unregistered = 404, no network);
/// the body is streamed from the upstream, never buffered whole.
fn respond_media(req: tiny_http::Request) {
    use tiny_http::{Header, Response, StatusCode};
    let head = *req.method() == tiny_http::Method::Head;
    let range = req.headers().iter().find(|h| h.field.equiv("Range")).map(|h| h.value.as_str().to_owned());
    let path = req.url().to_owned();
    let Some(reply) = crate::embeds::ipc::global().serve_media(&path, head, range.as_deref()) else {
        let _ = req.respond(Response::empty(404));
        return;
    };
    let mut headers: Vec<Header> = reply.headers.iter().filter_map(|(k, v)| Header::from_bytes(k.as_bytes(), v.as_bytes()).ok()).collect();
    // Third-party bytes on our origin: nothing in them may run or be framed (types are already allow-listed).
    for (k, v) in [("Referrer-Policy", "no-referrer"), ("Content-Security-Policy", "default-src 'none'; sandbox"), ("Cross-Origin-Resource-Policy", "same-origin")] {
        if let Ok(h) = Header::from_bytes(k.as_bytes(), v.as_bytes()) {
            headers.push(h);
        }
    }
    let len = reply.body_len.map(|l| l as usize);
    let has_body = reply.body.is_some();
    let body: Box<dyn std::io::Read + Send> = reply.body.unwrap_or_else(|| Box::new(std::io::empty()));
    // A HEAD carries the declared length but no body; an empty error reply is length 0.
    let data_len = if has_body || head { len } else { Some(0) };
    let _ = req.respond(Response::new(StatusCode(reply.status), headers, body, data_len, None));
}

/// A request another site made: `Sec-Fetch-Site` says so, or an `Origin` that is not ours came with it. Our own page
/// sends `same-origin` (and `none` for the window's first navigation).
pub fn is_foreign_request(sec_fetch_site: Option<&str>, origin: Option<&str>, port: u16) -> bool {
    if sec_fetch_site.is_some_and(|s| s.eq_ignore_ascii_case("cross-site") || s.eq_ignore_ascii_case("same-site")) {
        return true;
    }
    origin.is_some_and(|o| o != format!("http://127.0.0.1:{port}") && o != format!("http://localhost:{port}"))
}

#[cfg(windows)]
fn claim_address(s: &socket2::Socket) -> std::io::Result<()> {
    use std::os::windows::io::AsRawSocket;
    use windows::Win32::Networking::WinSock::{setsockopt, SOCKET, SOL_SOCKET, SO_EXCLUSIVEADDRUSE};
    let on = 1i32.to_ne_bytes();
    // SAFETY: a live socket owned by `s`, and an option buffer that outlives the call.
    let r = unsafe { setsockopt(SOCKET(s.as_raw_socket() as usize), SOL_SOCKET, SO_EXCLUSIVEADDRUSE, Some(&on)) };
    if r == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}
/// Elsewhere a second bind of a listening port already fails; SO_REUSEADDR is std's default (rebind after TIME_WAIT).
#[cfg(not(windows))]
fn claim_address(s: &socket2::Socket) -> std::io::Result<()> {
    s.set_reuse_address(true)
}

/// The 127.0.0.1 listener, set up before bind so no other socket can share or take over the port.
pub fn bind_exclusive(port: u16) -> std::io::Result<TcpListener> {
    use socket2::{Domain, Protocol, Socket, Type};
    let s = Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP))?;
    claim_address(&s)?;
    s.bind(&std::net::SocketAddr::from(([127, 0, 0, 1], port)).into())?;
    s.listen(128)?;
    Ok(s.into())
}

fn bind_with_retry(port: u16) -> std::io::Result<TcpListener> {
    let mut left = BIND_ATTEMPTS;
    loop {
        match bind_exclusive(port) {
            Ok(l) => return Ok(l),
            Err(e) if left <= 1 => return Err(e),
            Err(_) => {
                left -= 1;
                std::thread::sleep(BIND_RETRY);
            }
        }
    }
}

/// Vite's content-hashed build output (`assets/<name>-<8+ char hash>.<ext>`): its bytes can never change under the
/// same name, so WebView2 may keep it. Decided on the RESOLVED file, so the SPA fallback (index.html for a missing
/// name) is never marked immutable.
pub fn is_immutable_asset(root: &Path, file: &Path) -> bool {
    if file.parent() != Some(root.join("assets").as_path()) {
        return false;
    }
    let Some(name) = file.file_name().and_then(|n| n.to_str()) else { return false };
    let Some((stem, ext)) = name.rsplit_once('.') else { return false };
    let Some((_, hash)) = stem.rsplit_once('-') else { return false };
    !ext.is_empty() && hash.len() >= 8 && hash.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
}

/// A validator for everything else (index.html, public/ files): length + modified time, so a relaunch revalidates
/// with a 304 instead of downloading again. Chromium keeps a script's compiled code (V8 code cache) only for a
/// response that came from its HTTP cache, so without a validator every launch re-parsed the whole bundle.
pub fn etag_for(md: &std::fs::Metadata) -> String {
    let mtime = md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_nanos()).unwrap_or(0);
    format!("\"{:x}-{:x}\"", md.len(), mtime)
}

/// `If-None-Match` names this ETag (a list, or `*`; weak `W/` forms compare equal).
pub fn etag_matches(if_none_match: Option<&str>, etag: &str) -> bool {
    if_none_match.is_some_and(|h| h.split(',').map(|t| t.trim().trim_start_matches("W/")).any(|t| t == "*" || t == etag))
}

fn header(k: &str, v: &str) -> tiny_http::Header {
    tiny_http::Header::from_bytes(k.as_bytes(), v.as_bytes()).expect("static header")
}

fn refuse(req: tiny_http::Request, status: u16) {
    let _ = req.respond(tiny_http::Response::empty(status).with_header(header("Cross-Origin-Resource-Policy", "same-origin")));
}

fn handle(req: tiny_http::Request, root: &Path, csp: &str, port: u16) {
    let get = |name: &'static str| req.headers().iter().find(|h| h.field.equiv(name)).map(|h| h.value.as_str().to_owned());
    if !is_expected_host(get("Host").as_deref(), port) {
        return refuse(req, 421);
    }
    if is_foreign_request(get("Sec-Fetch-Site").as_deref(), get("Origin").as_deref(), port) {
        return refuse(req, 403);
    }
    if *req.method() != tiny_http::Method::Get && *req.method() != tiny_http::Method::Head {
        return refuse(req, 405);
    }
    if req.url().starts_with(crate::embeds::registry::MEDIA_PATH_PREFIX) {
        // A registered link-embed media file, streamed (Range / 206) on its own thread so a long
        // video never holds up the renderer's own requests.
        let _ = std::thread::Builder::new().name("embed-media".into()).spawn(move || respond_media(req));
        return;
    }
    if req.url() == BOOT_THEME_PATH {
        let resp = tiny_http::Response::from_string(boot_theme())
            .with_header(header("Content-Type", "application/json"))
            .with_header(header("X-Content-Type-Options", "nosniff"))
            .with_header(header("Cross-Origin-Resource-Policy", "same-origin"))
            .with_header(header("Cache-Control", "no-store"));
        let _ = req.respond(resp);
        return;
    }
    let Some(file) = resolve(root, req.url()) else { return refuse(req, 403) };
    let Ok(f) = std::fs::File::open(&file) else { return refuse(req, 404) };
    let Ok(md) = f.metadata() else { return refuse(req, 404) };
    let etag = etag_for(&md);
    let cache = if is_immutable_asset(root, &file) { "public, max-age=31536000, immutable" } else { "no-cache" };
    let with_headers = |r: tiny_http::ResponseBox| {
        r.with_header(header("Content-Type", mime_for(&file)))
            .with_header(header("Content-Security-Policy", csp))
            .with_header(header("X-Content-Type-Options", "nosniff"))
            .with_header(header("Referrer-Policy", "no-referrer"))
            .with_header(header("Cross-Origin-Resource-Policy", "same-origin"))
            .with_header(header("Cache-Control", cache))
            .with_header(header("ETag", &etag))
    };
    if etag_matches(get("If-None-Match").as_deref(), &etag) {
        let _ = req.respond(with_headers(tiny_http::Response::empty(304).boxed()));
        return;
    }
    let _ = req.respond(with_headers(tiny_http::Response::from_file(f).boxed()));
}

/// Binds 127.0.0.1:`port` and serves `root` on [`WORKERS`] background threads.
pub fn spawn(root: PathBuf, port: u16) -> std::io::Result<()> {
    let listener = bind_with_retry(port)?;
    let server = Arc::new(tiny_http::Server::from_listener(listener, None).map_err(std::io::Error::other)?);
    let shared = Arc::new((root, production_csp()));
    for i in 0..WORKERS {
        let (server, shared) = (server.clone(), shared.clone());
        std::thread::Builder::new().name(format!("renderer-http-{i}")).spawn(move || loop {
            match server.recv() {
                Ok(req) => handle(req, &shared.0, &shared.1, port),
                Err(_) => std::thread::sleep(Duration::from_millis(100)),
            }
        })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn csp_lets_the_page_reach_tauris_own_bridge() {
        let csp = super::production_csp();
        let connect = csp.split("; ").find(|d| d.starts_with("connect-src")).expect("connect-src");
        assert!(connect.contains(" ipc: ") && connect.contains(" http://ipc.localhost "), "{connect}");
        // and nothing broader slipped in with it
        assert!(!connect.contains("http://*") && !connect.contains(" * "), "{connect}");
    }

    use super::*;

    fn root() -> PathBuf {
        let d = std::env::temp_dir().join(format!("cl-static-{}", std::process::id()));
        std::fs::create_dir_all(d.join("assets")).unwrap();
        std::fs::write(d.join("index.html"), "<html>").unwrap();
        std::fs::write(d.join("assets/app.js"), "x").unwrap();
        d
    }

    #[test]
    fn serves_files_and_spa_fallback() {
        let r = root();
        assert_eq!(resolve(&r, "/assets/app.js?v=1").unwrap(), r.join("assets/app.js"));
        assert_eq!(resolve(&r, "/").unwrap(), r.join("index.html"));
        assert_eq!(resolve(&r, "/settings/advanced").unwrap(), r.join("index.html"));
        assert_eq!(resolve(&r, "/assets").unwrap(), r.join("index.html")); // directory → SPA
    }

    #[test]
    fn refuses_traversal() {
        let r = root();
        for bad in ["/../secret", "/assets/../../x", "/%2e%2e/x", "/..%2fx", "/a\\..\\b", "/C:/x", "/%00", "/%zz"] {
            assert!(resolve(&r, bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn boot_theme_defaults_then_follows_the_host() {
        assert_eq!(boot_theme(), r#"{"id":"dark","pref":"dark"}"#);
        set_boot_theme(r#"{"id":"light","pref":"light"}"#.into());
        assert_eq!(boot_theme(), r#"{"id":"light","pref":"light"}"#);
        set_boot_theme(String::new());
    }

    /// One raw HTTP exchange against the real server: (status line, lowercased headers, body bytes).
    fn http(port: u16, req: &str) -> (String, Vec<String>, Vec<u8>) {
        use std::io::{Read, Write};
        let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
        s.write_all(req.as_bytes()).unwrap();
        let mut raw = Vec::new();
        let _ = s.read_to_end(&mut raw);
        let split = raw.windows(4).position(|w| w == b"\r\n\r\n").expect("no header end");
        let head = String::from_utf8_lossy(&raw[..split]).into_owned();
        let mut lines = head.split("\r\n");
        let status = lines.next().unwrap().to_owned();
        (status, lines.map(|l| l.to_ascii_lowercase()).collect(), raw[split + 4..].to_vec())
    }

    /// End to end through the real loopback server: registered token -> Range/206 streaming with the
    /// right headers; unregistered / guessed tokens -> 404 with NO upstream request; wrong Host -> 421.
    #[test]
    fn media_endpoint_streams_ranges_and_refuses_unregistered_tokens() {
        use crate::embeds::fetch::testkit::*;
        use crate::embeds::{ipc::Embeds, registry::MediaRegistry};
        let body: Vec<u8> = (0..100u8).collect();
        let b2 = body.clone();
        let (net, fake) = fake_net(Box::new(move |_, h| match h.iter().find(|x| x.0 == "Range").map(|x| x.1.as_str()) {
            Some("bytes=10-19") => (206, vec![("content-type", "video/mp4".into()), ("content-range", "bytes 10-19/100".into()), ("content-length", "10".into())], b2[10..20].to_vec()),
            _ => (200, vec![("content-type", "video/mp4".into()), ("content-length", "100".into()), ("accept-ranges", "bytes".into())], b2.clone()),
        }));
        assert!(crate::embeds::ipc::install_global_for_test(Embeds::with(net, MediaRegistry::new(), std::sync::Arc::new(|| 0), std::sync::Arc::new(|_| {}))), "global installed once");
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        spawn(root(), port).unwrap();
        let registered = crate::embeds::ipc::global().register_direct(&serde_json::json!("https://cdn.example/clip.mp4"), &serde_json::json!("video"));
        let path = registered["src"].as_str().unwrap().to_owned();
        let get = |p: &str, extra: &str| http(port, &format!("GET {p} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}Connection: close\r\n\r\n"));

        let (st, h, b) = get(&path, "Range: bytes=10-19\r\n");
        assert!(st.contains(" 206 "), "{st}");
        assert!(h.contains(&"content-range: bytes 10-19/100".to_string()) && h.contains(&"content-type: video/mp4".to_string()), "{h:?}");
        assert!(h.contains(&"x-content-type-options: nosniff".to_string()) && h.contains(&"referrer-policy: no-referrer".to_string()));
        assert!(h.iter().any(|x| x.starts_with("content-security-policy: default-src 'none'")));
        assert_eq!(b, &body[10..20]);

        let (st, _, b) = get(&path, "");
        assert!(st.contains(" 200 "), "{st}");
        assert_eq!(b, body);

        let hits_before = fake.hits.lock().unwrap().len();
        for bad in ["/__cl/media/00000000000000000000000000000000", "/__cl/media/xyz", "/__cl/media/../index.html"] {
            let (st, _, b) = get(bad, "");
            assert!(st.contains(" 404 ") || st.contains(" 403 "), "{bad}: {st}");
            assert!(b.is_empty());
        }
        assert_eq!(fake.hits.lock().unwrap().len(), hits_before, "unregistered tokens cost no network request");

        let (st, _, _) = http(port, &format!("GET {path} HTTP/1.1\r\nHost: evil.example:{port}\r\nConnection: close\r\n\r\n"));
        assert!(st.contains(" 421 "), "{st}");
        let (st, _, _) = http(port, &format!("POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"));
        assert!(st.contains(" 405 "), "{st}");
    }

    fn free_port() -> u16 {
        TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
    }

    #[test]
    fn foreign_request_table() {
        for (site, origin) in [(None, None), (Some("same-origin"), None), (Some("none"), None), (Some("same-origin"), Some("http://127.0.0.1:42937")), (None, Some("http://localhost:42937"))] {
            assert!(!is_foreign_request(site, origin, 42937), "{site:?} {origin:?}");
        }
        for (site, origin) in [
            (Some("cross-site"), None),
            (Some("same-site"), None),
            (Some("CROSS-SITE"), Some("http://127.0.0.1:42937")),
            (None, Some("null")),
            (None, Some("https://evil.example")),
            (None, Some("http://127.0.0.1:42917")),
            (None, Some("https://127.0.0.1:42937")),
            (Some("same-origin"), Some("http://127.0.0.1:429370")),
        ] {
            assert!(is_foreign_request(site, origin, 42937), "{site:?} {origin:?}");
        }
    }

    #[test]
    fn other_sites_are_refused_and_every_reply_is_same_origin_only() {
        let port = free_port();
        spawn(root(), port).unwrap();
        let get = |path: &str, extra: &str| http(port, &format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}Connection: close\r\n\r\n"));
        let corp = "cross-origin-resource-policy: same-origin".to_string();
        for path in ["/", "/assets/app.js", BOOT_THEME_PATH] {
            let (st, h, _) = get(path, "Sec-Fetch-Site: same-origin\r\n");
            assert!(st.contains(" 200 "), "{path}: {st}");
            assert!(h.contains(&corp), "{path}: {h:?}");
            for bad in ["Sec-Fetch-Site: cross-site\r\n", "Sec-Fetch-Site: same-site\r\n", "Origin: https://evil.example\r\n"] {
                let (st, h, b) = get(path, bad);
                assert!(st.contains(" 403 "), "{path} {bad}: {st}");
                assert!(b.is_empty() && h.contains(&corp));
            }
        }
    }

    #[test]
    fn a_reader_that_stalls_does_not_block_other_requests() {
        use std::io::Write;
        let r = std::env::temp_dir().join(format!("cl-static-stall-{}", std::process::id()));
        std::fs::create_dir_all(&r).unwrap();
        std::fs::write(r.join("index.html"), "<html>").unwrap();
        std::fs::write(r.join("big.bin"), vec![0u8; 32 * 1024 * 1024]).unwrap();
        let port = free_port();
        spawn(r.clone(), port).unwrap();
        // Ask for the big file and never read it, on all but one worker.
        let stalled: Vec<_> = (0..WORKERS - 1)
            .map(|_| {
                let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
                s.write_all(format!("GET /big.bin HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n").as_bytes()).unwrap();
                s
            })
            .collect();
        std::thread::sleep(Duration::from_millis(500));
        let (st, _, b) = http(port, &format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"));
        assert!(st.contains(" 200 "), "{st}");
        assert_eq!(b, b"<html>");
        drop(stalled);
        let _ = std::fs::remove_dir_all(r);
    }

    #[test]
    fn the_port_cannot_be_bound_twice() {
        let first = bind_exclusive(0).unwrap();
        assert!(bind_exclusive(first.local_addr().unwrap().port()).is_err());
    }

    #[test]
    fn only_hashed_build_files_are_immutable() {
        let r = PathBuf::from("/dist");
        assert!(is_immutable_asset(&r, &r.join("assets/index-B3x_9aQz.js")));
        assert!(is_immutable_asset(&r, &r.join("assets/livekit-Dq81ab0Z.js")));
        assert!(is_immutable_asset(&r, &r.join("assets/rnnoise-0a1b2c3d4e.wasm")));
        assert!(!is_immutable_asset(&r, &r.join("index.html")), "the entry page always revalidates");
        assert!(!is_immutable_asset(&r, &r.join("assets/logo.svg")), "no hash");
        assert!(!is_immutable_asset(&r, &r.join("assets/a-short.js")), "too short to be a hash");
        assert!(!is_immutable_asset(&r, &r.join("sounds/ping-abcdefgh.mp3")), "public/ files keep their names across builds");
        assert!(!is_immutable_asset(&r, &r.join("assets/sub/x-abcdefgh.js")));
    }

    #[test]
    fn etag_conditional_table() {
        let e = "\"10-abc\"";
        assert!(etag_matches(Some(e), e));
        assert!(etag_matches(Some("W/\"10-abc\""), e));
        assert!(etag_matches(Some("\"x\", \"10-abc\""), e));
        assert!(etag_matches(Some("*"), e));
        assert!(!etag_matches(Some("\"10-abd\""), e));
        assert!(!etag_matches(None, e));
    }

    #[test]
    fn hashed_assets_are_cached_and_the_rest_revalidates_with_304() {
        // Its own folder: the shared root() is rewritten by tests running in parallel, which would change the ETag.
        let r = std::env::temp_dir().join(format!("cl-static-cache-{}", std::process::id()));
        std::fs::create_dir_all(r.join("assets")).unwrap();
        std::fs::write(r.join("index.html"), "<html>").unwrap();
        std::fs::write(r.join("assets/index-AbCd1234.js"), "console.log(1)").unwrap();
        let port = free_port();
        spawn(r.clone(), port).unwrap();
        let (st, hs, _) = http(port, &format!("GET /assets/index-AbCd1234.js HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"));
        assert!(st.contains(" 200 "), "{st}");
        assert!(hs.iter().any(|h| h.eq_ignore_ascii_case("cache-control: public, max-age=31536000, immutable")), "{hs:?}");
        let (st, hs, _) = http(port, &format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"));
        assert!(st.contains(" 200 "));
        assert!(hs.iter().any(|h| h.eq_ignore_ascii_case("cache-control: no-cache")), "{hs:?}");
        let etag = hs.iter().find_map(|h| h.strip_prefix("ETag: ").or_else(|| h.strip_prefix("etag: "))).expect("etag").to_string();
        let (st, hs, body) = http(port, &format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nIf-None-Match: {etag}\r\nConnection: close\r\n\r\n"));
        assert!(st.contains(" 304 "), "{st}");
        assert!(body.is_empty());
        assert!(hs.iter().any(|h| h.to_ascii_lowercase().starts_with("content-security-policy:")), "a 304 keeps the CSP");
        // A missing hashed name falls back to index.html: that must NOT be cached as immutable.
        let (_, hs, _) = http(port, &format!("GET /assets/gone-ZZZZ9999.js HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"));
        assert!(hs.iter().any(|h| h.eq_ignore_ascii_case("cache-control: no-cache")), "{hs:?}");
    }

    #[test]
    fn host_guard() {
        assert!(is_expected_host(Some("127.0.0.1:42937"), 42937));
        assert!(!is_expected_host(Some("127.0.0.1:42917"), 42937));
        assert!(!is_expected_host(Some("evil.example:42937"), 42937));
        assert!(!is_expected_host(None, 42937));
    }

    #[test]
    fn csp_matches_electron_shape() {
        let c = production_csp();
        assert!(c.starts_with("default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'"));
        assert!(!c.contains("unsafe-eval'") || c.contains("wasm-unsafe-eval"));
        assert!(c.contains("frame-ancestors 'none'"));
    }

    /// Electron's CSP diff for link embeds: exactly three extra frame origins, never a wildcard, and
    /// no `clmedia:` (media is same-origin here, covered by 'self').
    #[test]
    fn csp_link_embed_additions() {
        let c = production_csp();
        let frame = c.split("; ").find(|d| d.starts_with("frame-src ")).unwrap();
        for o in ["https://clips.twitch.tv", "https://player.twitch.tv", "https://www.tiktok.com", "https://www.youtube-nocookie.com"] {
            assert!(frame.split(' ').any(|t| t == o), "{o}");
        }
        assert!(!frame.contains("*.twitch.tv") && !frame.contains("*.tiktok.com"));
        // Apps v1 (P4): the app frame is framed from the renderer; the Watch Party player is the existing nocookie embed above.
        assert!(frame.split(' ').any(|t| t == "http://clapp.localhost"));
        assert!(!c.contains("clmedia:"));
        for d in ["img-src ", "media-src "] {
            let dir = c.split("; ").find(|x| x.starts_with(d)).unwrap();
            assert!(dir.contains(" 'self'"), "{d}");
            assert!(!dir.contains("http:") && !dir.split(' ').any(|t| t == "*" || t == "https:"), "{d} must stay closed to the internet");
        }
        assert_eq!(c.split("; ").find(|x| x.starts_with("media-src ")).unwrap(), "media-src 'self' blob:");
    }
}

#[cfg(test)]
mod electron_csp_parity {
    /// Every source Electron's packaged CSP allows (main.ts, with its `${...}` constants expanded) is allowed here too,
    /// directive by directive, and nothing extra beyond the Tauri bridge (`ipc:`) and Electron's custom scheme (`clmedia:`,
    /// which Next serves from 'self'). Catches the next time Electron widens a directive and Next is not told.
    #[test]
    fn production_csp_matches_electron_main_ts() {
        let main = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../desktop/electron/main.ts")).expect("main.ts");
        let hosts = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../desktop/electron/call-server-hosts.ts")).expect("call-server-hosts.ts");
        let city: Vec<String> = hosts.lines().filter_map(|l| l.split('\'').nth(1).filter(|h| h.starts_with("rtc-")).map(|h| format!("https://{h} wss://{h}"))).collect();
        let klipy_c = "https://api.klipy.com";
        let klipy_i = "https://static.klipy.com https://static1.klipy.com https://static2.klipy.com";
        let ours = super::production_csp();
        let mut checked = 0;
        for line in main.lines().map(str::trim) {
            let Some(body) = line.strip_prefix('`').or_else(|| line.strip_prefix('"')) else { continue };
            let body = body.trim_end_matches(',').trim_end_matches('`').trim_end_matches('"');
            let Some((dir, _)) = body.split_once(' ') else { continue };
            if !["default-src", "script-src", "style-src", "connect-src", "img-src", "media-src", "font-src", "object-src", "worker-src", "frame-src"].contains(&dir) { continue }
            let expanded = body
                .replace("${CALL_SERVER_CSP_CONNECT}", &city.join(" "))
                .replace("${KLIPY_CSP_CONNECT}", klipy_c)
                .replace("${KLIPY_CSP_IMG}", klipy_i)
                .replace("${connectExtra}", "")
                .replace("${scriptExtra}", "");
            assert!(!expanded.contains("${"), "unexpanded constant in Electron's {dir}: {expanded}");
            let theirs: std::collections::BTreeSet<&str> = expanded.split_whitespace().skip(1).filter(|t| !["clmedia:", "clapp:"].contains(t)).collect(); // clapp: is Electron's app scheme; Next's twin is http://clapp.localhost (below)
            let mine_line = ours.split("; ").find(|d| d.starts_with(&format!("{dir} "))).unwrap_or_else(|| panic!("Next has no {dir}"));
            let mine: std::collections::BTreeSet<&str> = mine_line.split_whitespace().skip(1).filter(|t| !["ipc:", "http://ipc.localhost", "http://clapp.localhost"].contains(t)).collect();
            assert_eq!(mine, theirs, "{dir} differs from Electron's main.ts");
            checked += 1;
        }
        assert_eq!(checked, 10, "found every Electron directive");
    }
}
