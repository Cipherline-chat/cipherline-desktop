//! Optional SOCKS5 proxy (Settings -> Advanced -> Network proxy). The Rust twin of Electron's
//! `electron/proxy-settings.ts` + `proxy-relay.ts`; the renderer card is shared (`NetworkProxyCard.tsx`).
//!
//! OFF by default. Saved at once, applied on the NEXT launch (WebView2 reads its browser arguments once).
//!
//! How it works when on:
//! - A loopback relay (127.0.0.1, random port) runs in this process. It speaks SOCKS5 (no login, CONNECT only) to
//!   WebView2 and HTTP `CONNECT` to the host's own `ureq` agents, and forwards every connection to the real proxy,
//!   with the user's login. WebView2 therefore needs no credentials (Chromium cannot send SOCKS5 ones).
//! - WebView2 gets `--proxy-server=socks5://127.0.0.1:<relay>` and `--force-webrtc-ip-handling-policy=
//!   disable_non_proxied_udp`: calls and screen share use TCP through the proxy only and never UDP outside it.
//!   UDP ASSOCIATE and BIND are refused by the relay.
//! - Host names are forwarded as names (remote DNS). Two documented gaps: the SSRF guards still resolve a link's host
//!   locally to check it is public, which asks the local DNS resolver (never connects to the server); and the proxy
//!   cannot carry UDP, so a call server reachable only over UDP will not connect (it is never reached directly).
//! - Fail closed: if the relay cannot start, the browser and every host request are pointed at a dead local port.
//!
//! The password lives in the vault (DPAPI-wrapped), never in `proxy-settings.json` and never returned to the page.

use serde_json::{json, Value};
use std::io::{self, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

pub const SETTINGS_FILE: &str = "proxy-settings.json";
pub const PASSWORD_KEY: &str = "net:proxy-password";
pub const CALLS_NOTE: &str = "Calls and screen share are sent over TCP through the proxy only: this app never sends them over UDP outside it, so your real IP is not exposed. If the call server cannot be reached over TCP through your proxy, calls will not connect. They are never sent directly.";
/// A port nothing listens on: where traffic goes when the proxy is on but the relay is not.
const DEAD_PORT: u16 = 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProxyConfig {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub username: String,
}

impl Default for ProxyConfig {
    fn default() -> Self {
        Self { enabled: false, host: String::new(), port: 1080, username: String::new() }
    }
}

impl ProxyConfig {
    pub fn active(&self) -> bool {
        self.enabled && valid_host(&self.host)
    }
    pub fn to_json(&self) -> Value {
        json!({ "enabled": self.enabled, "host": self.host, "port": self.port, "username": self.username })
    }
}

/// A DNS name, an IPv4 or an IPv6 address: no scheme, path, userinfo, space or quote (it ends up in a Chromium argument).
pub fn valid_host(h: &str) -> bool {
    if h.is_empty() || h.len() > 253 {
        return false;
    }
    if h.contains(':') {
        return h.parse::<std::net::Ipv6Addr>().is_ok();
    }
    h.split('.').all(|l| !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
}

fn valid_secret(s: &str) -> bool {
    s.len() <= 255 && !s.chars().any(|c| c.is_control())
}

/// An untrusted `{ enabled, host, port, username, password? }` -> a config and the password to store (if sent).
pub fn validate(v: &Value) -> Result<(ProxyConfig, Option<String>), String> {
    let o = v.as_object().ok_or("proxy: expected an object")?;
    for k in o.keys() {
        if !matches!(k.as_str(), "enabled" | "host" | "port" | "username" | "password") {
            return Err("proxy: unknown key".into());
        }
    }
    let enabled = o.get("enabled").and_then(Value::as_bool).ok_or("proxy: bad enabled")?;
    let host = o.get("host").and_then(Value::as_str).ok_or("proxy: bad host")?.trim().trim_start_matches('[').trim_end_matches(']').to_owned();
    if (enabled || !host.is_empty()) && !valid_host(&host) {
        return Err("proxy: bad host".into());
    }
    let port = o.get("port").and_then(Value::as_u64).filter(|p| (1..=65535).contains(p)).ok_or("proxy: bad port")? as u16;
    let username = match o.get("username") {
        None => String::new(),
        Some(u) => u.as_str().filter(|s| valid_secret(s)).ok_or("proxy: bad username")?.to_owned(),
    };
    let password = match o.get("password") {
        None => None,
        Some(p) => Some(p.as_str().filter(|s| valid_secret(s)).ok_or("proxy: bad password")?.to_owned()),
    };
    Ok((ProxyConfig { enabled, host, port, username }, password))
}

pub fn settings_path(profile: &Path) -> PathBuf {
    profile.join(SETTINGS_FILE)
}

/// What the file holds; anything off (missing, too big, garbled, invalid) is the default: proxy OFF.
pub fn read_saved(profile: &Path) -> ProxyConfig {
    let raw = match std::fs::read(settings_path(profile)) {
        Ok(b) if b.len() <= 4096 => b,
        _ => return ProxyConfig::default(),
    };
    let v: Value = serde_json::from_slice(&raw).unwrap_or(Value::Null);
    match validate(&v) {
        Ok((c, _)) if !c.enabled || valid_host(&c.host) => c,
        _ => ProxyConfig::default(),
    }
}

pub fn write_saved(profile: &Path, c: &ProxyConfig) -> Result<(), String> {
    crate::vault::atomic_write(&settings_path(profile), format!("{}\n", serde_json::to_string_pretty(&c.to_json()).unwrap_or_default()).as_bytes()).map_err(|e| e.to_string())
}

// ── SOCKS5 client ───────────────────────────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone)]
pub struct Upstream {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
}

const REPLY: [&str; 9] = ["succeeded", "general failure", "not allowed by the proxy", "network unreachable", "host unreachable", "connection refused", "TTL expired", "command not supported", "address type not supported"];

fn io_err(m: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::Other, m.into())
}

fn address_bytes(host: &str) -> io::Result<Vec<u8>> {
    if let Ok(ip) = host.parse::<std::net::Ipv4Addr>() {
        return Ok([&[1u8][..], &ip.octets()].concat());
    }
    if let Ok(ip) = host.parse::<std::net::Ipv6Addr>() {
        return Ok([&[4u8][..], &ip.octets()].concat());
    }
    if host.is_empty() || host.len() > 255 {
        return Err(io_err("bad host name"));
    }
    Ok([&[3u8, host.len() as u8][..], host.as_bytes()].concat())
}

/// A TCP connection to `dest_host:dest_port` through the SOCKS5 proxy (the NAME is sent: the proxy resolves it).
pub fn connect_via(up: &Upstream, dest_host: &str, dest_port: u16) -> io::Result<TcpStream> {
    let addr = (up.host.as_str(), up.port).to_socket_addrs()?.next().ok_or_else(|| io_err("proxy address did not resolve"))?;
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_secs(15))?;
    s.set_read_timeout(Some(Duration::from_secs(15)))?;
    s.set_write_timeout(Some(Duration::from_secs(15)))?;
    s.set_nodelay(true).ok();
    let auth = !up.username.is_empty();
    s.write_all(if auth { &[5, 2, 0, 2] } else { &[5, 1, 0] })?;
    let mut h = [0u8; 2];
    s.read_exact(&mut h)?;
    if h[0] != 5 {
        return Err(io_err("not a SOCKS5 proxy"));
    }
    match h[1] {
        2 if auth => {
            let (u, p) = (up.username.as_bytes(), up.password.as_bytes());
            if u.len() > 255 || p.len() > 255 {
                return Err(io_err("login too long"));
            }
            let mut m = vec![1, u.len() as u8];
            m.extend_from_slice(u);
            m.push(p.len() as u8);
            m.extend_from_slice(p);
            s.write_all(&m)?;
            let mut r = [0u8; 2];
            s.read_exact(&mut r)?;
            if r[1] != 0 {
                return Err(io_err("proxy login refused"));
            }
        }
        0 => {}
        2 => return Err(io_err("proxy needs a login")),
        _ => return Err(io_err("proxy accepts no method we offer")),
    }
    let mut req = vec![5, 1, 0];
    req.extend(address_bytes(dest_host)?);
    req.extend_from_slice(&dest_port.to_be_bytes());
    s.write_all(&req)?;
    let mut head = [0u8; 4];
    s.read_exact(&mut head)?;
    if head[0] != 5 {
        return Err(io_err("bad proxy reply"));
    }
    if head[1] != 0 {
        return Err(io_err(format!("proxy: {}", REPLY.get(head[1] as usize).copied().unwrap_or("failed"))));
    }
    let skip = match head[3] {
        1 => 6,
        4 => 18,
        3 => {
            let mut l = [0u8; 1];
            s.read_exact(&mut l)?;
            l[0] as usize + 2
        }
        _ => return Err(io_err("bad proxy reply")),
    };
    let mut junk = vec![0u8; skip];
    s.read_exact(&mut junk)?;
    s.set_read_timeout(None)?;
    s.set_write_timeout(None)?;
    Ok(s)
}

// ── The loopback relay ──────────────────────────────────────────────────────────────────────────────────────────────

pub struct Relay {
    pub port: u16,
    stop: std::sync::Arc<AtomicBool>,
}

impl Relay {
    pub fn start(up: Upstream) -> io::Result<Relay> {
        let l = TcpListener::bind(("127.0.0.1", 0))?;
        let port = l.local_addr()?.port();
        let stop = std::sync::Arc::new(AtomicBool::new(false));
        let st = stop.clone();
        std::thread::Builder::new().name("proxy-relay".into()).spawn(move || {
            for c in l.incoming() {
                if st.load(Ordering::Relaxed) {
                    break;
                }
                if let Ok(c) = c {
                    let up = up.clone();
                    std::thread::spawn(move || {
                        let _ = serve(c, &up);
                    });
                }
            }
        })?;
        Ok(Relay { port, stop })
    }
    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = TcpStream::connect(("127.0.0.1", self.port)); // wake the accept loop
    }
}

/// One local client: SOCKS5 (first byte 5) or HTTP CONNECT. Only CONNECT, only through the proxy.
fn serve(mut c: TcpStream, up: &Upstream) -> io::Result<()> {
    c.set_read_timeout(Some(Duration::from_secs(15)))?;
    let mut first = [0u8; 1];
    c.read_exact(&mut first)?;
    let (host, port, http) = if first[0] == 5 {
        let mut n = [0u8; 1];
        c.read_exact(&mut n)?;
        let mut methods = vec![0u8; n[0] as usize];
        c.read_exact(&mut methods)?;
        if !methods.contains(&0) {
            return c.write_all(&[5, 0xff]);
        }
        c.write_all(&[5, 0])?;
        let mut r = [0u8; 4];
        c.read_exact(&mut r)?;
        let refuse = |c: &mut TcpStream, code: u8| c.write_all(&[5, code, 0, 1, 0, 0, 0, 0, 0, 0]);
        let host = match r[3] {
            1 => {
                let mut b = [0u8; 4];
                c.read_exact(&mut b)?;
                std::net::Ipv4Addr::from(b).to_string()
            }
            4 => {
                let mut b = [0u8; 16];
                c.read_exact(&mut b)?;
                std::net::Ipv6Addr::from(b).to_string()
            }
            3 => {
                let mut l = [0u8; 1];
                c.read_exact(&mut l)?;
                let mut b = vec![0u8; l[0] as usize];
                c.read_exact(&mut b)?;
                String::from_utf8(b).map_err(|_| io_err("bad host"))?
            }
            _ => return refuse(&mut c, 8),
        };
        let mut p = [0u8; 2];
        c.read_exact(&mut p)?;
        if r[1] != 1 {
            return refuse(&mut c, 7); // CONNECT only: no UDP ASSOCIATE, no BIND
        }
        (host, u16::from_be_bytes(p), false)
    } else {
        // "CONNECT host:port HTTP/1.1" + headers up to a blank line.
        let mut line = vec![first[0]];
        let mut b = [0u8; 1];
        while !line.ends_with(b"\r\n\r\n") {
            if line.len() > 8192 {
                return Err(io_err("request too long"));
            }
            c.read_exact(&mut b)?;
            line.push(b[0]);
        }
        let text = String::from_utf8_lossy(&line).into_owned();
        let target = text.lines().next().and_then(|l| l.strip_prefix("CONNECT ")).and_then(|l| l.split_whitespace().next());
        let Some(target) = target else {
            return c.write_all(b"HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n");
        };
        let (h, p) = target.rsplit_once(':').ok_or_else(|| io_err("bad target"))?;
        (h.trim_start_matches('[').trim_end_matches(']').to_owned(), p.parse::<u16>().map_err(|_| io_err("bad port"))?, true)
    };
    c.set_read_timeout(None)?;
    let remote = match connect_via(up, &host, port) {
        Ok(r) => r,
        Err(_) => {
            return if http { c.write_all(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n") } else { c.write_all(&[5, 1, 0, 1, 0, 0, 0, 0, 0, 0]) };
        }
    };
    if http {
        c.write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")?;
    } else {
        c.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0])?;
    }
    pipe(c, remote);
    Ok(())
}

fn pipe(a: TcpStream, b: TcpStream) {
    let (Ok(mut a2), Ok(mut b2)) = (a.try_clone(), b.try_clone()) else { return };
    let (mut a1, mut b1) = (a, b);
    let t = std::thread::spawn(move || {
        let _ = io::copy(&mut a1, &mut b1);
        let _ = b1.shutdown(Shutdown::Both);
        let _ = a1.shutdown(Shutdown::Both);
    });
    let _ = io::copy(&mut b2, &mut a2);
    let _ = a2.shutdown(Shutdown::Both);
    let _ = b2.shutdown(Shutdown::Both);
    let _ = t.join();
}

// ── Process-wide state: where the host's own requests (ureq) must go ─────────────────────────────────────────────────

static HTTP_PROXY: OnceLock<String> = OnceLock::new();
static ACTIVE: OnceLock<ProxyConfig> = OnceLock::new();
static PASSWORD_CHANGED: AtomicBool = AtomicBool::new(false);

/// What this launch applied (set once, before the window exists).
pub fn set_active(c: ProxyConfig) {
    let _ = ACTIVE.set(c);
}
pub fn note_password_changed() {
    PASSWORD_CHANGED.store(true, Ordering::Relaxed);
}
/// The reply of `getProxySettings` / `setProxySettings`: same shape as Electron's (`src/utils/networkProxy.ts`).
pub fn state_json(saved: &ProxyConfig, has_password: bool) -> Value {
    let active = ACTIVE.get().cloned().unwrap_or_default();
    json!({
        "saved": saved.to_json(),
        "active": active.to_json(),
        "hasPassword": has_password,
        "restartNeeded": *saved != active || PASSWORD_CHANGED.load(Ordering::Relaxed),
        "callsNote": CALLS_NOTE,
    })
}

/// Set once at startup when the proxy is on: `http://127.0.0.1:<relay port>` (or a dead port: closed, never direct).
pub fn set_http_proxy(port: u16) {
    let _ = HTTP_PROXY.set(format!("http://127.0.0.1:{port}"));
}
pub fn http_proxy() -> Option<&'static str> {
    HTTP_PROXY.get().map(String::as_str)
}
/// Browser arguments for the launch. `port` is the relay's, or `None` when it could not start (dead port).
pub fn webview_args(relay_port: Option<u16>) -> String {
    format!("--proxy-server=socks5://127.0.0.1:{} --force-webrtc-ip-handling-policy=disable_non_proxied_udp --disable-quic", relay_port.unwrap_or(DEAD_PORT))
}
/// Starts the relay for an active config. Sets the host-wide HTTP proxy to it (or to a dead port) and returns the port.
pub fn start_for_launch(c: &ProxyConfig, password: &str) -> Option<Relay> {
    let up = Upstream { host: c.host.clone(), port: c.port, username: c.username.clone(), password: password.to_owned() };
    match Relay::start(up) {
        Ok(r) => {
            set_http_proxy(r.port);
            Some(r)
        }
        Err(e) => {
            crate::hlog!("proxy: relay did not start, network stays blocked: {e}");
            set_http_proxy(DEAD_PORT);
            None
        }
    }
}
/// One test connection through the proxy as saved.
pub fn test(c: &ProxyConfig, password: &str, dest: &str) -> Result<(), String> {
    let up = Upstream { host: c.host.clone(), port: c.port, username: c.username.clone(), password: password.to_owned() };
    connect_via(&up, dest, 443).map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// A fake upstream SOCKS5 proxy: optional login, records the destination, then echoes.
    fn fake(user: &str, pass: &str) -> (u16, Arc<Mutex<Vec<String>>>) {
        let l = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (s2, user, pass) = (seen.clone(), user.to_owned(), pass.to_owned());
        std::thread::spawn(move || {
            for c in l.incoming() {
                let (mut c, seen, user, pass) = (c.unwrap(), s2.clone(), user.clone(), pass.clone());
                std::thread::spawn(move || {
                    let mut h = [0u8; 2];
                    c.read_exact(&mut h).unwrap();
                    let mut m = vec![0u8; h[1] as usize];
                    c.read_exact(&mut m).unwrap();
                    if !user.is_empty() {
                        c.write_all(&[5, 2]).unwrap();
                        let mut a = [0u8; 2];
                        c.read_exact(&mut a).unwrap();
                        let mut u = vec![0u8; a[1] as usize];
                        c.read_exact(&mut u).unwrap();
                        let mut pl = [0u8; 1];
                        c.read_exact(&mut pl).unwrap();
                        let mut p = vec![0u8; pl[0] as usize];
                        c.read_exact(&mut p).unwrap();
                        let ok = u == user.as_bytes() && p == pass.as_bytes();
                        c.write_all(&[1, if ok { 0 } else { 1 }]).unwrap();
                        if !ok {
                            return;
                        }
                        seen.lock().unwrap().push(format!("login {}", String::from_utf8_lossy(&u)));
                    } else {
                        c.write_all(&[5, 0]).unwrap();
                    }
                    let mut r = [0u8; 4];
                    c.read_exact(&mut r).unwrap();
                    let name = if r[3] == 3 {
                        let mut l = [0u8; 1];
                        c.read_exact(&mut l).unwrap();
                        let mut b = vec![0u8; l[0] as usize];
                        c.read_exact(&mut b).unwrap();
                        String::from_utf8(b).unwrap()
                    } else {
                        let mut b = [0u8; 4];
                        c.read_exact(&mut b).unwrap();
                        "ip".to_string()
                    };
                    let mut p = [0u8; 2];
                    c.read_exact(&mut p).unwrap();
                    seen.lock().unwrap().push(format!("{name}:{}", u16::from_be_bytes(p)));
                    c.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).unwrap();
                    let mut buf = [0u8; 64];
                    while let Ok(n) = c.read(&mut buf) {
                        if n == 0 || c.write_all(&buf[..n]).is_err() {
                            break;
                        }
                    }
                });
            }
        });
        (port, seen)
    }
    fn up(port: u16, u: &str, p: &str) -> Upstream {
        Upstream { host: "127.0.0.1".into(), port, username: u.into(), password: p.into() }
    }
    fn echo(mut s: TcpStream) -> String {
        s.write_all(b"ping").unwrap();
        let mut b = [0u8; 4];
        s.read_exact(&mut b).unwrap();
        String::from_utf8(b.to_vec()).unwrap()
    }

    #[test]
    fn config_is_off_by_default_and_validated() {
        assert!(!ProxyConfig::default().enabled);
        let ok = json!({ "enabled": true, "host": "proxy.example.com", "port": 1080, "username": "" });
        assert!(validate(&ok).is_ok());
        for bad in [json!({ "enabled": true, "host": "a b", "port": 1 }), json!({ "enabled": true, "host": "x --proxy-bypass-list=*", "port": 1 }), json!({ "enabled": true, "host": "socks5://x", "port": 1 }), json!({ "enabled": true, "host": "a.com", "port": 0 }), json!({ "enabled": true, "host": "a.com", "port": 70000 }), json!({ "enabled": true, "host": "a.com", "port": 1, "evil": 1 }), json!({ "enabled": "yes", "host": "a.com", "port": 1 }), json!({ "enabled": true, "host": "a.com", "port": 1, "username": "x".repeat(256) })] {
            assert!(validate(&bad).is_err(), "{bad}");
        }
        assert!(valid_host("2001:db8::1") && valid_host("10.0.0.1") && valid_host("my-proxy.lan"));
    }

    #[test]
    fn saved_file_round_trips_and_garbage_means_off() {
        let dir = std::env::temp_dir().join(format!("cl-proxy-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let c = ProxyConfig { enabled: true, host: "proxy.example.com".into(), port: 9050, username: "u".into() };
        write_saved(&dir, &c).unwrap();
        assert_eq!(read_saved(&dir), c);
        std::fs::write(settings_path(&dir), "{nope").unwrap();
        assert!(!read_saved(&dir).enabled);
    }

    #[test]
    fn webview_args_are_tcp_only_and_closed_without_a_relay() {
        let a = webview_args(Some(4000));
        assert!(a.contains("--proxy-server=socks5://127.0.0.1:4000") && a.contains("disable_non_proxied_udp"));
        assert!(webview_args(None).contains("127.0.0.1:1 "));
    }

    #[test]
    fn socks5_client_sends_the_name_and_the_login() {
        let (port, seen) = fake("u", "pw");
        let s = connect_via(&up(port, "u", "pw"), "api.example.test", 443).unwrap();
        assert_eq!(echo(s), "ping");
        let seen = seen.lock().unwrap().clone();
        assert!(seen.contains(&"login u".to_string()) && seen.contains(&"api.example.test:443".to_string()), "{seen:?}");
        assert!(connect_via(&up(port, "u", "wrong"), "a.test", 80).unwrap_err().to_string().contains("login refused"));
    }

    #[test]
    fn relay_serves_socks5_and_http_connect_through_the_authenticated_upstream() {
        let (port, seen) = fake("u", "pw");
        let relay = Relay::start(up(port, "u", "pw")).unwrap();
        // WebView2-style client: SOCKS5 with no login.
        let s = connect_via(&up(relay.port, "", ""), "media.example.test", 443).unwrap();
        assert_eq!(echo(s), "ping");
        // ureq-style client: HTTP CONNECT.
        let mut h = TcpStream::connect(("127.0.0.1", relay.port)).unwrap();
        h.write_all(b"CONNECT files.example.test:443 HTTP/1.1\r\nHost: files.example.test:443\r\n\r\n").unwrap();
        let mut resp = [0u8; 39];
        h.read_exact(&mut resp).unwrap();
        assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 200"));
        assert_eq!(echo(h), "ping");
        let seen = seen.lock().unwrap().clone();
        assert!(seen.contains(&"media.example.test:443".to_string()) && seen.contains(&"files.example.test:443".to_string()), "{seen:?}");
        relay.stop();
    }

    #[test]
    fn relay_refuses_udp_associate_and_plain_http() {
        let (port, _) = fake("", "");
        let relay = Relay::start(up(port, "", "")).unwrap();
        let mut s = TcpStream::connect(("127.0.0.1", relay.port)).unwrap();
        s.write_all(&[5, 1, 0]).unwrap();
        let mut a = [0u8; 2];
        s.read_exact(&mut a).unwrap();
        s.write_all(&[5, 3, 0, 1, 0, 0, 0, 0, 0, 0]).unwrap();
        let mut r = [0u8; 10];
        s.read_exact(&mut r).unwrap();
        assert_eq!(r[1], 7, "UDP ASSOCIATE refused");
        let mut g = TcpStream::connect(("127.0.0.1", relay.port)).unwrap();
        g.write_all(b"GET http://x/ HTTP/1.1\r\n\r\n").unwrap();
        let mut out = String::new();
        g.read_to_string(&mut out).unwrap();
        assert!(out.starts_with("HTTP/1.1 405"));
        relay.stop();
    }

    #[test]
    fn a_dead_upstream_never_goes_direct() {
        let relay = Relay::start(up(DEAD_PORT, "", "")).unwrap();
        assert!(connect_via(&up(relay.port, "", ""), "a.test", 80).is_err());
        relay.stop();
    }
}
