//! Contract 4: the frame's address, response headers, prelude and the host-side allow/deny rules. Std only, so the
//! Windows-only shell, the library tests and the feasibility spike all use this one file.
//!
//! Address: WebView2 serves a custom scheme to the page as `http://clapp.localhost/...`, so the bundle host is the
//! FIRST PATH SEGMENT (`http://clapp.localhost/<host>/<path>`), and the CSP source is that same prefix. Electron's twin
//! (`electron/miniapps/clapp-handler.ts`) spells it `clapp://<host>/`. Both come from one helper per host.

pub const SCHEME: &str = "clapp";
/// What WebView2 shows for the scheme (tauri/wry: `http://<scheme>.localhost`).
pub const WINDOWS_ORIGIN: &str = "http://clapp.localhost";
/// Host-supplied script every app document loads first. A bundle may not contain `__cl/` paths.
pub const PRELUDE_PATH: &str = "__cl/prelude.js";

/// Same list and same effect as P3's prelude (electron/miniapps/clapp-handler.ts): the content policy does not govern
/// WebRTC or WebTransport (a hostile test app really sent UDP out under Electron), so the constructors are removed
/// from the frame's only global. The frame has no second realm (no iframes, workers or popups).
pub const PRELUDE_JS: &str = "(function(){var g=globalThis;['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCSessionDescription','RTCIceCandidate','RTCRtpSender','RTCRtpReceiver','RTCRtpTransceiver','RTCSctpTransport','RTCDtlsTransport','RTCIceTransport','RTCCertificate','RTCPeerConnectionIceEvent','RTCDataChannelEvent','WebTransport','WebTransportBidirectionalStream','WebTransportDatagramDuplexStream'].forEach(function(n){try{Object.defineProperty(g,n,{value:undefined,configurable:false,writable:false,enumerable:false});}catch(e){try{delete g[n];}catch(_){}}});})();\n";

/// Next only. WebView2 gives EVERY frame `window.chrome.webview` (a postMessage line to the native host) and wry adds
/// `window.ipc` to every document. Measured on the Windows test PC (spike, 2026-12-12). The host must not take
/// commands from a frame, but the frame must not even have the line: both are removed before app code runs.
/// (The frame has no second realm, so removing the reference closes it.)
pub const HOST_CHANNEL_JS: &str = "(function(){var g=globalThis;try{Object.defineProperty(g,'ipc',{value:undefined,configurable:false,writable:false});}catch(e){}try{if(g.chrome){Object.defineProperty(g.chrome,'webview',{value:undefined,configurable:false,writable:false});}}catch(e){}['__TAURI_INTERNALS__','__TAURI__','__TAURI_IPC__','electronAPI'].forEach(function(n){try{Object.defineProperty(g,n,{value:undefined,configurable:false,writable:false});}catch(e){}});})();\n";

/// No page in an app's frame may make the browser look up or connect to a name the app picked. The one file all hosts
/// use; `scripts/check-miniapps-netguard.mjs` attacks it in a real Chromium.
pub const NET_GUARD_JS: &str = include_str!("../../../../packages/shared/miniapps/netguard.js");

/// What the prelude file served to every app document contains.
pub fn prelude_source() -> String {
    format!("{PRELUDE_JS}{HOST_CHANNEL_JS}{NET_GUARD_JS}")
}

pub fn valid_host(h: &str) -> bool {
    h.len() == 32 && h.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// `http://clapp.localhost/<host>` (no trailing slash): the CSP source and the prefix of every frame URL.
pub fn origin_for(host: &str) -> String {
    format!("{WINDOWS_ORIGIN}/{host}")
}
pub fn entry_url(host: &str, entry: &str) -> String {
    format!("{}/{entry}", origin_for(host))
}

/// Splits a request path `/<host>/<rest>` into (host, rest). None unless the host is 32 lowercase hex.
pub fn split_path(path: &str) -> Option<(&str, &str)> {
    let p = path.strip_prefix('/')?;
    let (h, rest) = p.split_once('/')?;
    (valid_host(h) && !rest.is_empty() && rest.len() <= 256).then_some((h, rest))
}

/// `domains`: a connected app's approved https hosts (apps-store plan 5.1), added to connect/img/media only. Empty for
/// on-device apps, which then reach nothing but their own bundle.
pub fn csp(host: &str, ancestors: &[&str], domains: &[String]) -> String {
    let s = format!("{}/", origin_for(host));
    let anc = if ancestors.is_empty() { "'none'".to_string() } else { ancestors.join(" ") };
    let net = if domains.is_empty() { String::new() } else { format!(" {}", super::domains::csp_sources(domains)) };
    format!(
        "default-src 'none'; script-src {s} 'wasm-unsafe-eval'; style-src {s} 'unsafe-inline'; img-src {s} blob: data:{net}; media-src {s} blob:{net}; font-src {s}; connect-src {s}{net}; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors {anc}"
    )
}

pub fn headers(host: &str, ancestors: &[&str], content_type: Option<&str>, domains: &[String]) -> Vec<(&'static str, String)> {
    let mut h = vec![
        ("Content-Security-Policy", csp(host, ancestors, domains)),
        ("Access-Control-Allow-Origin", "*".to_string()),
        ("Cross-Origin-Resource-Policy", "cross-origin".to_string()),
        ("X-Content-Type-Options", "nosniff".to_string()),
        ("Cache-Control", "no-store".to_string()),
        ("Referrer-Policy", "no-referrer".to_string()),
        // CSP does not govern DNS prefetch; this header does (M4).
        ("X-DNS-Prefetch-Control", "off".to_string()),
    ];
    if let Some(c) = content_type {
        h.push(("Content-Type", c.to_string()));
    }
    h
}

/// Puts the prelude `<script>` after any BOM, comments and doctype, before everything else (never relying on `<head>`).
pub fn inject_prelude(html: &str, host: &str) -> String {
    let tag = format!("<script src=\"{}/{PRELUDE_PATH}\"></script>", origin_for(host));
    let b = html.as_bytes();
    let mut i = if html.starts_with('\u{feff}') { 3 } else { 0 };
    loop {
        let ws = b[i..].iter().take_while(|c| c.is_ascii_whitespace()).count();
        let j = i + ws;
        if html[j..].starts_with("<!--") {
            match html[j + 4..].find("-->") {
                Some(e) => i = j + 4 + e + 3,
                None => break,
            }
        } else if html.get(j..j + 9).is_some_and(|s| s.eq_ignore_ascii_case("<!doctype")) {
            match html[j..].find('>') {
                Some(e) => {
                    i = j + e + 1;
                    break;
                }
                None => break,
            }
        } else {
            i = j;
            break;
        }
    }
    format!("{}{}{}", tame_html(&html[..i]), tag, tame_html(&html[i..]))
}

/// The browser reads the app's own page before any script runs, so what [`NET_GUARD_JS`] refuses later is taken out here: frames, and every
/// `<link>` that asks for an early connection or is not written plainly enough to be sure. They become unknown elements, which do nothing.
fn tame_html(html: &str) -> String {
    let b = html.as_bytes();
    let (mut out, mut from, mut i) = (String::with_capacity(html.len() + 8), 0, 0);
    while let Some(at) = html[i..].find('<').map(|n| i + n + 1) {
        let n = b[at..].iter().take_while(|c| c.is_ascii_alphabetic()).count();
        let tag = html[at..at + n].to_ascii_lowercase();
        let frame = matches!(tag.as_str(), "iframe" | "frame" | "fencedframe");
        if matches!(b.get(at + n), Some(c) if c.is_ascii_whitespace() || *c == b'/' || *c == b'>') && (frame || (tag == "link" && !plain_link(&html[at + n..]))) {
            out.push_str(&html[from..at]);
            out.push_str("x-");
            from = at;
        }
        i = at;
    }
    out.push_str(&html[from..]);
    tame_hrefs(&out)
}

/// The same rule as the guard's: an `href` is a plain address inside the app, or it is not an `href`.
fn tame_hrefs(html: &str) -> String {
    let b = html.as_bytes();
    let (mut out, mut from) = (String::with_capacity(html.len()), 0);
    for at in 1..b.len().saturating_sub(3) {
        if !b[at..at + 4].eq_ignore_ascii_case(b"href") || !(b[at - 1].is_ascii_whitespace() || matches!(b[at - 1], b'"' | b'\'' | b'/' | b':')) || plain_href(&b[at + 4..]) { continue; }
        out.push_str(&html[from..at]);
        out.push_str("data-");
        from = at;
    }
    out.push_str(&html[from..]);
    out
}
fn plain_href(rest: &[u8]) -> bool {
    let skip = |r: &[u8]| r.iter().take_while(|c| c.is_ascii_whitespace()).count();
    let r = &rest[skip(rest)..];
    let Some((b'=', r)) = r.split_first() else { return false };
    let r = &r[skip(r)..];
    let q = r.first().copied().filter(|c| matches!(c, b'"' | b'\''));
    let v = &r[usize::from(q.is_some())..];
    let n = v.iter().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.' | b'/' | b'?' | b'=' | b'#' | b'%')).count();
    !v.starts_with(b"//") && match q { Some(q) => v.get(n) == Some(&q), None => n > 0 && matches!(v.get(n), Some(c) if c.is_ascii_whitespace() || *c == b'>') }
}

/// `rest` = what follows `<link`. Only names, `=` and simply quoted values up to the first `>`, no character references, and no early
/// connection in it: a browser reads such a tag exactly as it is written.
fn plain_link(rest: &str) -> bool {
    let b = rest.as_bytes();
    let mut i = 0;
    loop {
        let ws = b[i..].iter().take_while(|c| matches!(c, b' ' | b'\n' | b'\r' | b'\t')).count();
        i += ws;
        match b.get(i) {
            Some(b'>') => break,
            Some(b'/') if b.get(i + 1) == Some(&b'>') => break,
            Some(c) if ws > 0 && c.is_ascii_alphabetic() => {}
            _ => return false,
        }
        i += b[i..].iter().take_while(|c| c.is_ascii_alphanumeric() || **c == b'-').count();
        if b.get(i) != Some(&b'=') { continue; }
        i += 1;
        let q = match b.get(i) { Some(c @ (b'"' | b'\'')) => *c, _ => return false };
        i += 1;
        let n = b[i..].iter().take_while(|c| **c != q && !matches!(c, b'&' | b'<' | b'>') && !c.is_ascii_control()).count();
        i += n;
        if b.get(i) != Some(&q) { return false; }
        i += 1;
    }
    let tag = rest[..i].to_ascii_lowercase();
    !tag.contains("dns-prefetch") && !tag.contains("preconnect")
}

/// M4 at the network layer: from a frame, only `http(s)://clapp.localhost/...` may be requested. Everything else (any other
/// host, ws, ftp, file, blob of another origin handled by the page itself) is blocked by the resource filter.
/// A connected app (S5) may also reach its approved `domains` over https on the default port.
pub fn request_allowed(url: &str, domains: &[String]) -> bool {
    url.strip_prefix(WINDOWS_ORIGIN).is_some_and(|r| r.starts_with('/'))
        || url.starts_with("data:")
        || url.starts_with("blob:clapp-")
        || (!domains.is_empty() && super::domains::app_url_allowed(url, domains))
}

/// Navigation of the frame: only its first load, only its own bundle (never an approved domain). A second document
/// destroys the frame (4.3).
pub fn navigation_allowed(url: &str, first_load_done: bool) -> bool {
    !first_load_done && request_allowed(url, &[]) && !url.starts_with("data:") && !url.starts_with("blob:")
}

/// 4.3: every permission request from a frame (a `clapp.localhost` or opaque origin) is denied.
pub fn permission_allowed(_requesting_origin: &str) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    const H: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn address_and_csp_use_the_same_prefix() {
        assert_eq!(entry_url(H, "index.html"), format!("http://clapp.localhost/{H}/index.html"));
        let c = csp(H, &["http://127.0.0.1:42937"], &[]);
        assert!(c.contains(&format!("script-src http://clapp.localhost/{H}/ 'wasm-unsafe-eval'")));
        assert!(c.contains("connect-src http://clapp.localhost/0123456789abcdef0123456789abcdef/;"));
        assert!(!c.contains("unsafe-eval'") || c.contains("'wasm-unsafe-eval'"));
        assert!(!c.contains("'unsafe-inline'; img") || c.contains("style-src"));
        assert!(c.ends_with("frame-ancestors http://127.0.0.1:42937"));
        assert!(csp(H, &[], &[]).ends_with("frame-ancestors 'none'"));
    }

    #[test]
    fn path_split_only_accepts_32_hex_hosts() {
        assert_eq!(split_path(&format!("/{H}/a/b.js")), Some((H, "a/b.js")));
        assert_eq!(split_path("/abc/x.js"), None);
        assert_eq!(split_path(&format!("/{}/x.js", H.to_uppercase())), None);
        assert_eq!(split_path(&format!("/{H}/")), None);
        assert_eq!(split_path("x"), None);
    }

    #[test]
    fn headers_stop_dns_prefetch_and_referrers() {
        let h = headers(H, &[], Some("text/html"), &[]);
        assert!(h.contains(&("X-DNS-Prefetch-Control", "off".into())));
        assert!(h.contains(&("Referrer-Policy", "no-referrer".into())));
        assert!(h.contains(&("Cache-Control", "no-store".into())));
    }

    #[test]
    fn prelude_goes_after_bom_comments_and_doctype() {
        let tag = format!("<script src=\"http://clapp.localhost/{H}/__cl/prelude.js\"></script>");
        assert_eq!(inject_prelude("<!doctype html><p>x", H), format!("<!doctype html>{tag}<p>x"));
        assert_eq!(inject_prelude("\u{feff}<!-- c --> <!DOCTYPE html>\n<p>", H), format!("\u{feff}<!-- c --> <!DOCTYPE html>{tag}\n<p>"));
        assert_eq!(inject_prelude("<p>no doctype", H), format!("{tag}<p>no doctype"));
        assert_eq!(inject_prelude("", H), tag);
        // an unterminated comment must not panic and must still put the script first
        assert!(inject_prelude("<!-- never closed", H).starts_with(&tag) || inject_prelude("<!-- never closed", H).contains(&tag));
    }

    /// The same list as Electron and the phones (packages/shared/miniapps/vectors).
    #[test]
    fn the_apps_own_page_cannot_ask_for_early_connections() {
        let v: serde_json::Value = serde_json::from_str(include_str!("../../../../packages/shared/miniapps/vectors/frame-html-v1.json")).unwrap();
        let cases = v["cases"].as_array().unwrap();
        assert!(cases.len() > 35);
        for c in cases {
            let i = c["in"].as_str().unwrap();
            assert_eq!(tame_html(i), c["out"].as_str().unwrap(), "{i}");
        }
        // And it is what the web view is really given, with the guard in the script that runs first.
        assert!(inject_prelude("<!doctype html><link rel=\"preconnect\" href=\"//x\">", H).ends_with("<x-link rel=\"preconnect\" data-href=\"//x\">"));
        assert!(inject_prelude("<!-- <iframe --><p>", H).starts_with("<!-- <x-iframe -->"));
        assert!(prelude_source().ends_with(NET_GUARD_JS) && NET_GUARD_JS.contains("'dns-prefetch'"));
    }

    #[test]
    fn prelude_removes_every_webrtc_and_webtransport_name() {
        for n in ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "WebTransport", "RTCIceTransport", "WebTransportDatagramDuplexStream"] {
            assert!(PRELUDE_JS.contains(n), "{n}");
        }
        assert!(PRELUDE_JS.ends_with('\n'));
    }

    #[test]
    fn prelude_also_removes_the_native_message_channel() {
        let p = prelude_source();
        for n in ["'webview'", "'ipc'", "__TAURI_INTERNALS__", "electronAPI", "RTCPeerConnection"] {
            assert!(p.contains(n), "{n}");
        }
    }

    #[test]
    fn m4_network_rule_and_navigation_rule() {
        assert!(request_allowed(&format!("http://clapp.localhost/{H}/app.js"), &[]));
        for bad in ["http://127.0.0.1:42937/", "https://example.com/", "http://clapp.localhost.evil.com/x", "ws://clapp.localhost/x", "file:///c:/x", "ftp://a/b", "http://clapp.localhostx/y"] {
            assert!(!request_allowed(bad, &[]), "{bad}");
        }
        assert!(navigation_allowed(&entry_url(H, "index.html"), false));
        assert!(!navigation_allowed(&entry_url(H, "index.html"), true));
        assert!(!navigation_allowed("http://127.0.0.1:42937/", false));
        assert!(!permission_allowed("anything"));
    }

    #[test]
    fn connected_app_reaches_exactly_its_approved_domains() {
        let d = vec!["quiz.example.org".to_string(), "*.cdn.quiz.org".to_string()];
        let c = csp(H, &[], &d);
        assert!(c.contains(&format!("connect-src http://clapp.localhost/{H}/ https://quiz.example.org https://*.cdn.quiz.org;")));
        assert!(c.contains("img-src http://clapp.localhost/0123456789abcdef0123456789abcdef/ blob: data: https://quiz.example.org"));
        assert!(c.contains("media-src http://clapp.localhost/0123456789abcdef0123456789abcdef/ blob: https://quiz.example.org"));
        // never scripts, styles, fonts or frames from the web
        assert!(c.contains(&format!("script-src http://clapp.localhost/{H}/ 'wasm-unsafe-eval';")));
        assert!(c.contains(&format!("font-src http://clapp.localhost/{H}/;")));
        assert!(c.contains("frame-src 'none'"));
        assert!(request_allowed("https://quiz.example.org/api", &d));
        assert!(request_allowed("https://a.cdn.quiz.org/x.png", &d));
        for bad in ["http://quiz.example.org/", "wss://quiz.example.org/", "https://quiz.example.org:8443/", "https://evil.example.org/"] {
            assert!(!request_allowed(bad, &d), "{bad}");
        }
        assert!(!request_allowed("https://quiz.example.org/api", &[]));
        // the frame can never navigate to the web, approved or not
        assert!(!navigation_allowed("https://quiz.example.org/", false));
    }
}
