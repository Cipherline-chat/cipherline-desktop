//! The page-snapshot window's only way out to the network (unfurl/snapshot-proxy.ts).
//!
//! The hidden snapshot window (`page_snapshot`) runs a web page with its scripts on, so EVERY request it
//! makes, the page's own and its scripts', is forced through this small loopback proxy
//! (`--proxy-server=127.0.0.1:<port>` on its own WebView2 browser process, with loopback names routed
//! through it too). Here, for each connection:
//!
//! - only HTTPS / WSS tunnels (HTTP CONNECT) to port 443; a plain-http request, a WebSocket upgrade or any
//!   other port is refused (403);
//! - the host is resolved and EVERY address checked by the same guard as the unfurler (`net::resolve_public`:
//!   private, loopback, link-local, CGNAT, ULA, multicast, `localhost`, `.local`), then the tunnel is opened to
//!   THAT checked address. The browser never resolves the name itself, so a DNS rebind cannot slip a private
//!   address in between the check and the connection;
//! - a cap on the bytes of all tunnels together; past it every tunnel is cut and new ones refused (the page
//!   stops loading; what has drawn is still captured).
//!
//! The proxy lives only for one snapshot (a few seconds) on 127.0.0.1 and an OS-chosen port, and is closed
//! with all its sockets afterwards. Pure std networking: unit-tested with real sockets and a fake resolver.
//! Nothing here logs a host or URL.

use crate::net;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{IpAddr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Resolve + check a host; must fail for a non-public target. Returns the address to connect to.
pub type ProxyResolve = Arc<dyn Fn(&str) -> Result<IpAddr, String> + Send + Sync>;

pub struct ProxyOptions {
    pub resolve: ProxyResolve,
    /// All tunnels together, both directions.
    pub max_bytes: u64,
    /// Ports a tunnel may go to (default: 443 only).
    pub ports: Vec<u16>,
    pub connect_timeout: Duration,
    /// Tunnels opened in all (a stand-in for a request count; one HTTP/2 tunnel carries many requests).
    pub max_tunnels: u64,
    /// The web slot (miniapps/web_win.rs, contract 9.7) lives for hours where a snapshot lives for seconds, so it also sets:
    pub slot: Option<SlotRules>,
}

pub struct SlotRules {
    /// Every tunnel must bring this name and password, so no other program on this computer can use the proxy.
    pub user: String,
    pub pass: String,
    /// The name this proxy puts in its password question: made up for every slot and told to nobody, so no website can ask in our name.
    pub realm: String,
    /// Tunnels open at the same time.
    pub max_open: u64,
    /// A tunnel with no bytes either way for this long is closed.
    pub idle: Duration,
    /// Tests only: a local server cannot listen on 443.
    pub connect_port: Option<u16>,
}

impl ProxyOptions {
    /// The shipping policy: the REAL SSRF guard, port 443 only.
    pub fn guarded(max_bytes: u64) -> Self {
        ProxyOptions { resolve: Arc::new(default_resolve), max_bytes, ports: vec![443], connect_timeout: Duration::from_secs(4), max_tunnels: 300, slot: None }
    }
}

/// The unfurler's guard, by host name (IPv6 literals bracketed for the URL parser).
pub fn default_resolve(host: &str) -> Result<IpAddr, String> {
    let u = url::Url::parse(&format!("https://{}/", if host.contains(':') { format!("[{host}]") } else { host.to_owned() })).map_err(|_| "bad host".to_string())?;
    net::resolve_public(&u).map(|a| a.ip())
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ProxyStats {
    pub tunnels: u64,
    pub refused: u64,
    pub bytes: u64,
    pub over_cap: bool,
}

/// `host:port` of a CONNECT line (IPv6 in brackets), or None.
pub fn parse_connect_target(raw: &str) -> Option<(String, u16)> {
    if raw.is_empty() || raw.len() > 300 {
        return None;
    }
    let (host, port) = if let Some(rest) = raw.strip_prefix('[') {
        let (h, p) = rest.split_once("]:")?;
        if h.is_empty() || !h.bytes().all(|c| c.is_ascii_hexdigit() || matches!(c, b':' | b'.' | b'%')) {
            return None;
        }
        (h, p)
    } else {
        let (h, p) = raw.rsplit_once(':')?;
        if h.is_empty() || h.len() > 253 || !h.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-')) {
            return None;
        }
        (h, p)
    };
    if port.is_empty() || port.len() > 5 || !port.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let port: u16 = port.parse().ok().filter(|p| *p >= 1)?;
    Some((host.to_ascii_lowercase(), port))
}

struct Shared {
    closed: AtomicBool,
    over_cap: AtomicBool,
    tunnels: AtomicU64,
    refused: AtomicU64,
    bytes: AtomicU64,
    /// Every socket that is still in use, so a cut reaches all of them.
    sockets: Mutex<HashMap<u64, TcpStream>>,
    next: AtomicU64,
    open: AtomicU64,
    /// `Basic …` a tunnel must bring, when a password is set.
    expected: Option<String>,
    opts: ProxyOptions,
}

impl Shared {
    /// Kept for `cut_all` until the guard goes: a proxy that runs for hours must not hold on to closed sockets.
    fn track(self: &Arc<Self>, s: &TcpStream) -> Tracked {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        if let Ok(c) = s.try_clone() {
            if let Ok(mut g) = self.sockets.lock() {
                g.insert(id, c);
            }
        }
        Tracked(self.clone(), id)
    }
    fn cut_all(&self) {
        if let Ok(mut g) = self.sockets.lock() {
            for (_, s) in g.drain() {
                let _ = s.shutdown(Shutdown::Both);
            }
        }
    }
    fn count(&self, n: usize) {
        let total = self.bytes.fetch_add(n as u64, Ordering::SeqCst) + n as u64;
        if total > self.opts.max_bytes && !self.over_cap.swap(true, Ordering::SeqCst) {
            self.cut_all();
        }
    }
    fn refuse(&self, client: &mut TcpStream) {
        self.refused.fetch_add(1, Ordering::SeqCst);
        let _ = client.write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        let _ = client.shutdown(Shutdown::Both);
    }
}

struct Tracked(Arc<Shared>, u64);
impl Drop for Tracked {
    fn drop(&mut self) {
        if let Ok(mut g) = self.0.sockets.lock() {
            g.remove(&self.1);
        }
    }
}
/// One place of `max_open`.
struct Place(Arc<Shared>);
impl Drop for Place {
    fn drop(&mut self) {
        self.0.open.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Equal, without telling by the time it took where the first difference is.
fn same_text(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

pub struct SnapshotProxy {
    pub port: u16,
    shared: Arc<Shared>,
    accept: Option<std::thread::JoinHandle<()>>,
}

impl SnapshotProxy {
    pub fn start(opts: ProxyOptions) -> std::io::Result<SnapshotProxy> {
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        use base64::Engine;
        let expected = opts.slot.as_ref().map(|s| format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("{}:{}", s.user, s.pass))));
        let shared = Arc::new(Shared { closed: AtomicBool::new(false), over_cap: AtomicBool::new(false), tunnels: AtomicU64::new(0), refused: AtomicU64::new(0), bytes: AtomicU64::new(0), sockets: Mutex::new(HashMap::new()), next: AtomicU64::new(0), open: AtomicU64::new(0), expected, opts });
        let sh = shared.clone();
        let accept = std::thread::Builder::new().name("cl-snap-proxy".into()).spawn(move || {
            while !sh.closed.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((s, _)) => {
                        // Windows: an accepted socket INHERITS the listener's non-blocking mode (Linux
                        // does not), so without this every tunnel read returns WouldBlock and `pump`
                        // closes the tunnel at once (CI build 0.1.59: EOF right after the 200).
                        if s.set_nonblocking(false).is_err() {
                            continue;
                        }
                        let sh = sh.clone();
                        let _ = std::thread::Builder::new().name("cl-snap-conn".into()).spawn(move || handle(s, &sh));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(10)),
                    Err(_) => break,
                }
            }
        })?;
        Ok(SnapshotProxy { port, shared, accept: Some(accept) })
    }

    pub fn stats(&self) -> ProxyStats {
        ProxyStats { tunnels: self.shared.tunnels.load(Ordering::SeqCst), refused: self.shared.refused.load(Ordering::SeqCst), bytes: self.shared.bytes.load(Ordering::SeqCst), over_cap: self.shared.over_cap.load(Ordering::SeqCst) }
    }

    /// Ends the listener and every open socket.
    pub fn close(&mut self) {
        self.shared.closed.store(true, Ordering::SeqCst);
        self.shared.cut_all();
        if let Some(h) = self.accept.take() {
            let _ = h.join();
        }
    }
}

impl Drop for SnapshotProxy {
    fn drop(&mut self) {
        self.close();
    }
}

/// The request head (up to the blank line), or None when it is not one within bounds / time.
fn read_head(client: &mut TcpStream) -> Option<(String, Vec<u8>)> {
    let _ = client.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 2048];
    loop {
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..i]).into_owned();
            return Some((head, buf[i + 4..].to_vec()));
        }
        if buf.len() > 16 * 1024 {
            return None;
        }
        match client.read(&mut chunk) {
            Ok(0) | Err(_) => return None,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    }
}

fn handle(mut client: TcpStream, sh: &Arc<Shared>) {
    let _client = sh.track(&client);
    let _ = client.set_nodelay(true);
    let Some((head, rest)) = read_head(&mut client) else {
        let _ = client.shutdown(Shutdown::Both);
        return;
    };
    let mut line = head.lines().next().unwrap_or("").split_whitespace();
    let (method, target) = (line.next().unwrap_or(""), line.next().unwrap_or(""));
    // A plain-http request (absolute URI to the proxy), an upgrade or anything else: never forwarded.
    if method != "CONNECT" || sh.closed.load(Ordering::SeqCst) || sh.over_cap.load(Ordering::SeqCst) {
        // To a page our "no" to a plain-http request looks like an answer from that address, so the slot hangs up instead.
        if method != "CONNECT" && sh.opts.slot.is_some() {
            sh.refused.fetch_add(1, Ordering::SeqCst);
            let _ = client.shutdown(Shutdown::Both);
        } else {
            sh.refuse(&mut client);
        }
        return;
    }
    if let (Some(want), Some(slot)) = (&sh.expected, &sh.opts.slot) {
        let got = head.lines().skip(1).find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case("proxy-authorization")).map(|(_, v)| v.trim()));
        if !got.is_some_and(|g| same_text(g, want)) {
            sh.refused.fetch_add(1, Ordering::SeqCst);
            let _ = client.write_all(format!("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"{}\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", slot.realm).as_bytes());
            let _ = client.shutdown(Shutdown::Both);
            return;
        }
    }
    let open = sh.open.fetch_add(1, Ordering::SeqCst);
    let _place = Place(sh.clone());
    if sh.opts.slot.as_ref().is_some_and(|s| open >= s.max_open) {
        return sh.refuse(&mut client);
    }
    let Some((host, port)) = parse_connect_target(target) else { return sh.refuse(&mut client) };
    if !sh.opts.ports.contains(&port) {
        return sh.refuse(&mut client);
    }
    let Ok(ip) = (sh.opts.resolve)(&host) else { return sh.refuse(&mut client) };
    // Connect to exactly the address that was checked.
    let to = sh.opts.slot.as_ref().and_then(|s| s.connect_port).unwrap_or(port);
    let Ok(mut upstream) = TcpStream::connect_timeout(&SocketAddr::new(ip, to), sh.opts.connect_timeout) else {
        let _ = client.shutdown(Shutdown::Both);
        return;
    };
    if sh.closed.load(Ordering::SeqCst) || sh.over_cap.load(Ordering::SeqCst) || sh.tunnels.load(Ordering::SeqCst) >= sh.opts.max_tunnels {
        let _ = upstream.shutdown(Shutdown::Both);
        let _ = client.shutdown(Shutdown::Both);
        return;
    }
    let _upstream = sh.track(&upstream);
    let _ = upstream.set_nodelay(true);
    sh.tunnels.fetch_add(1, Ordering::SeqCst);
    if client.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").is_err() {
        return;
    }
    let idle = sh.opts.slot.as_ref().map(|s| s.idle);
    let _ = client.set_read_timeout(idle);
    let _ = upstream.set_read_timeout(idle);
    let last = Arc::new(Mutex::new(Instant::now()));
    if !rest.is_empty() {
        sh.count(rest.len());
        if upstream.write_all(&rest).is_err() {
            return;
        }
    }
    let (Ok(mut c2), Ok(mut u2)) = (client.try_clone(), upstream.try_clone()) else { return };
    let (sh2, last2) = (sh.clone(), last.clone());
    let up = std::thread::spawn(move || pump(&mut c2, &mut u2, &sh2, &last2));
    pump(&mut upstream, &mut client, sh, &last);
    let _ = up.join();
}

fn pump(from: &mut TcpStream, to: &mut TcpStream, sh: &Shared, last: &Mutex<Instant>) {
    let mut buf = [0u8; 16 * 1024];
    let now = || *last.lock().unwrap_or_else(|p| p.into_inner());
    loop {
        match from.read(&mut buf) {
            // Nothing this way for `idle`: only a tunnel that is quiet both ways is closed (a long download sends nothing up).
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) && sh.opts.slot.as_ref().is_some_and(|s| now().elapsed() < s.idle) => {}
            Ok(0) | Err(_) => break,
            Ok(n) => {
                *last.lock().unwrap_or_else(|p| p.into_inner()) = Instant::now();
                sh.count(n);
                if sh.over_cap.load(Ordering::SeqCst) || to.write_all(&buf[..n]).is_err() {
                    break;
                }
            }
        }
    }
    let _ = to.shutdown(Shutdown::Both);
    let _ = from.shutdown(Shutdown::Both);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener as L;

    /// A TCP echo server on 127.0.0.1 (stands in for a site's :443).
    fn echo_server() -> u16 {
        let l = L::bind(("127.0.0.1", 0)).unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for s in l.incoming().flatten() {
                std::thread::spawn(move || {
                    let mut s = s;
                    let mut b = [0u8; 4096];
                    while let Ok(n) = s.read(&mut b) {
                        if n == 0 || s.write_all(&b[..n]).is_err() {
                            break;
                        }
                    }
                });
            }
        });
        port
    }

    /// CONNECT through the proxy; returns the status line and the (still open) socket.
    fn connect(proxy: u16, target: &str) -> (String, TcpStream) {
        let mut s = TcpStream::connect(("127.0.0.1", proxy)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        s.write_all(format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n").as_bytes()).unwrap();
        let mut buf = Vec::new();
        let mut b = [0u8; 1];
        while !buf.ends_with(b"\r\n\r\n") {
            match s.read(&mut b) {
                Ok(1) => buf.push(b[0]),
                _ => break,
            }
        }
        let text = String::from_utf8_lossy(&buf).into_owned();
        (text.lines().next().unwrap_or("(closed)").to_owned(), s)
    }

    fn allow_only(host: &'static str) -> ProxyResolve {
        Arc::new(move |h: &str| if h == host { Ok("127.0.0.1".parse().unwrap()) } else { Err("nope".into()) })
    }
    fn opts(resolve: ProxyResolve, ports: Vec<u16>, max_bytes: u64) -> ProxyOptions {
        ProxyOptions { resolve, max_bytes, ports, connect_timeout: Duration::from_secs(2), max_tunnels: 300, slot: None }
    }

    /// POSITIVE CONTROL: a tunnel to an allowed (resolver-approved) target carries bytes both ways.
    #[test]
    fn a_tunnel_to_an_allowed_target_carries_bytes_both_ways() {
        let port = echo_server();
        let mut p = SnapshotProxy::start(opts(allow_only("public.test"), vec![port], 1_000_000)).unwrap();
        let (status, mut s) = connect(p.port, &format!("public.test:{port}"));
        assert_eq!(status, "HTTP/1.1 200 Connection Established");
        s.write_all(b"hello").unwrap();
        let mut got = [0u8; 5];
        s.read_exact(&mut got).unwrap();
        assert_eq!(&got, b"hello");
        let st = p.stats();
        assert_eq!((st.tunnels, st.refused), (1, 0));
        p.close();
    }

    /// The REAL guard refuses loopback, private, link-local, CGNAT and local names (even on an allowed port).
    #[test]
    fn the_real_guard_refuses_private_loopback_and_local_targets() {
        let port = echo_server();
        let mut p = SnapshotProxy::start(ProxyOptions { resolve: Arc::new(default_resolve), max_bytes: 1_000_000, ports: vec![port], connect_timeout: Duration::from_secs(2), max_tunnels: 300, slot: None }).unwrap();
        let targets = [format!("127.0.0.1:{port}"), format!("localhost:{port}"), format!("192.168.1.10:{port}"), format!("10.0.0.5:{port}"), format!("169.254.169.254:{port}"), format!("100.64.0.1:{port}"), format!("[::1]:{port}"), format!("printer.local:{port}")];
        for t in &targets {
            let (status, _s) = connect(p.port, t);
            assert_eq!(status, "HTTP/1.1 403 Forbidden", "{t}");
        }
        let st = p.stats();
        assert_eq!((st.tunnels, st.refused), (0, 8));
        p.close();
    }

    /// POSITIVE CONTROL for the above: with the guard replaced by "allow everything", the same private
    /// target IS tunnelled. This is the test that fails when the private-address refusal is disabled.
    #[test]
    fn the_same_loopback_target_is_reachable_through_a_resolver_that_allows_it() {
        let port = echo_server();
        let allow_all: ProxyResolve = Arc::new(|h: &str| h.parse::<IpAddr>().map_err(|_| "x".to_string()));
        let mut p = SnapshotProxy::start(opts(allow_all, vec![port], 1_000_000)).unwrap();
        let (status, _s) = connect(p.port, &format!("127.0.0.1:{port}"));
        assert_eq!(status, "HTTP/1.1 200 Connection Established");
        p.close();
    }

    #[test]
    fn only_port_443_by_default_and_plain_http_is_refused() {
        let mut p = SnapshotProxy::start(ProxyOptions { resolve: Arc::new(|_: &str| Ok("127.0.0.1".parse().unwrap())), ..ProxyOptions::guarded(1_000_000) }).unwrap();
        let (status, _s) = connect(p.port, "public.test:22");
        assert_eq!(status, "HTTP/1.1 403 Forbidden");
        let mut s = TcpStream::connect(("127.0.0.1", p.port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        s.write_all(b"GET http://public.test/ HTTP/1.1\r\nHost: public.test\r\n\r\n").unwrap();
        let mut out = String::new();
        let _ = s.read_to_string(&mut out);
        assert!(out.starts_with("HTTP/1.1 403"), "{out}");
        p.close();
    }

    #[test]
    fn the_byte_cap_cuts_every_tunnel_and_refuses_new_ones() {
        let port = echo_server();
        let mut p = SnapshotProxy::start(opts(allow_only("public.test"), vec![port], 64)).unwrap();
        let (_, mut s) = connect(p.port, &format!("public.test:{port}"));
        let _ = s.write_all(&[b'x'; 200]);
        let mut sink = Vec::new();
        let _ = s.read_to_end(&mut sink); // ends: the proxy cut the tunnel
        assert!(p.stats().over_cap);
        let (status, _) = connect(p.port, &format!("public.test:{port}"));
        assert_eq!(status, "HTTP/1.1 403 Forbidden");
        p.close();
    }

    #[test]
    fn close_ends_open_tunnels() {
        let port = echo_server();
        let mut p = SnapshotProxy::start(opts(allow_only("public.test"), vec![port], 1_000_000)).unwrap();
        let (_, mut s) = connect(p.port, &format!("public.test:{port}"));
        p.close();
        let mut sink = Vec::new();
        let _ = s.read_to_end(&mut sink);
        // The listener is gone.
        assert!(TcpStream::connect_timeout(&SocketAddr::new("127.0.0.1".parse().unwrap(), p.port), Duration::from_millis(300)).is_err());
    }

    #[test]
    fn the_tunnel_count_is_capped() {
        let port = echo_server();
        let mut p = SnapshotProxy::start(ProxyOptions { max_tunnels: 2, ..opts(allow_only("public.test"), vec![port], 1_000_000) }).unwrap();
        let t = format!("public.test:{port}");
        let (a, _sa) = connect(p.port, &t);
        let (b, _sb) = connect(p.port, &t);
        assert_eq!((a.as_str(), b.as_str()), ("HTTP/1.1 200 Connection Established", "HTTP/1.1 200 Connection Established"));
        let (c, _sc) = connect(p.port, &t);
        assert_ne!(c, "HTTP/1.1 200 Connection Established", "the third tunnel is over the cap");
        p.close();
    }

    /// CONNECT with a password header; returns the status line and the socket.
    fn connect_as(proxy: u16, target: &str, auth: &str) -> (String, TcpStream) {
        use base64::Engine;
        let mut s = TcpStream::connect(("127.0.0.1", proxy)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        s.write_all(format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\nproxy-authorization: Basic {}\r\n\r\n", base64::engine::general_purpose::STANDARD.encode(auth)).as_bytes()).unwrap();
        let mut buf = Vec::new();
        let mut b = [0u8; 1];
        while !buf.ends_with(b"\r\n\r\n") && matches!(s.read(&mut b), Ok(1)) {
            buf.push(b[0]);
        }
        (String::from_utf8_lossy(&buf).lines().next().unwrap_or("(closed)").to_owned(), s)
    }

    #[test]
    fn the_web_slots_proxy_wants_its_password_and_gives_places_back() {
        let port = echo_server();
        let slot = SlotRules { user: "u".into(), pass: "p4ss".into(), realm: "only-ours".into(), max_open: 2, idle: Duration::from_millis(400), connect_port: Some(port) };
        let mut p = SnapshotProxy::start(ProxyOptions { slot: Some(slot), ..opts(allow_only("public.test"), vec![443], u64::MAX) }).unwrap();
        let t = "public.test:443";
        for (s, who) in [connect(p.port, t), connect_as(p.port, t, "u:wrong"), connect_as(p.port, t, "u:p4s")].iter().map(|(s, _)| s).zip(["nobody", "wrong", "short"]) {
            assert_eq!(s, "HTTP/1.1 407 Proxy Authentication Required", "{who}");
        }
        let mut plain = TcpStream::connect(("127.0.0.1", p.port)).unwrap();
        plain.write_all(b"GET http://192.168.1.1/ HTTP/1.1\r\nHost: 192.168.1.1\r\n\r\n").unwrap();
        let mut said = Vec::new();
        let _ = plain.read_to_end(&mut said);
        assert!(said.is_empty(), "plain http gets no answer at all");
        let ok = "HTTP/1.1 200 Connection Established";
        let (a, mut sa) = connect_as(p.port, t, "u:p4ss");
        let (b, sb) = connect_as(p.port, t, "u:p4ss");
        assert_eq!((a.as_str(), b.as_str()), (ok, ok));
        assert_eq!(connect_as(p.port, t, "u:p4ss").0, "HTTP/1.1 403 Forbidden", "two at once");
        drop(sb);
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(connect_as(p.port, t, "u:p4ss").0, ok, "a closed tunnel gives its place back");
        // Kept open by traffic, closed when quiet, and nothing is held on to afterwards.
        for _ in 0..4 {
            std::thread::sleep(Duration::from_millis(200));
            sa.write_all(b"x").unwrap();
            let mut one = [0u8; 1];
            sa.read_exact(&mut one).unwrap();
        }
        let mut sink = Vec::new();
        sa.read_to_end(&mut sink).unwrap();
        std::thread::sleep(Duration::from_millis(600));
        assert_eq!((p.shared.sockets.lock().unwrap().len(), p.shared.open.load(Ordering::SeqCst)), (0, 0));
        p.close();
    }

    #[test]
    fn connect_targets() {
        assert_eq!(parse_connect_target("example.com:443"), Some(("example.com".into(), 443)));
        assert_eq!(parse_connect_target("[2001:db8::1]:443"), Some(("2001:db8::1".into(), 443)));
        for bad in ["example.com", "exa mple.com:443", "example.com:99999", "example.com:0", "", "[]:443", "a/b:443"] {
            assert_eq!(parse_connect_target(bad), None, "{bad}");
        }
    }
}
