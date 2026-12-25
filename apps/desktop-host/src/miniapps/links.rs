//! `ui.openLink` (contract 33), the host's half: Electron's `electron/miniapps/app-links.ts` + `gamelinks.ts`. The page is
//! not trusted: the address is checked again here, a game link is taken apart and BUILT AGAIN, and only the result reaches
//! the system. Cipherline starts nothing: the system opens whatever program registered the link.
//!
//! NEVER add: launch arguments, install/uninstall, file or web addresses inside a link, scripts, a person to follow, or
//! any free text (see contract 33).
use regex::Regex;
use serde_json::{json, Value};
use std::sync::LazyLock;
use url::Url;

pub const GAME_LINK_MAX: usize = 2048;
/// More than a person presses; the page's own limits are tighter.
const PER_MINUTE: usize = 12;

/// What the shell does for a link.
pub trait LinkSystem {
    /// The program that takes this kind of link: `Some("")` = none, `None` = cannot tell.
    fn handler_name(&self, url: &str) -> Option<String>;
    #[allow(clippy::result_unit_err)]
    fn open(&self, url: &str) -> Result<(), ()>;
}

/// 'public', 'local' (the member's own network: warned), or None (this computer, or an address that means nothing).
fn host_kind(host: &str) -> Option<bool> {
    static IP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$").unwrap());
    static LABEL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i-u)^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$").unwrap());
    static NUMBER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?:[0-9]+|0x[0-9a-f]*)$").unwrap());
    if let Some(m) = IP.captures(host) {
        let mut n = [0u32; 4];
        for i in 0..4 {
            let part = &m[i + 1];
            // Leading zeros mean octal to some programs: refused.
            n[i] = part.parse().ok().filter(|x| *x <= 255 && !(part.len() > 1 && part.starts_with('0')))?;
        }
        let (a, b) = (n[0], n[1]);
        if a == 0 || a == 127 || a >= 224 || (a == 169 && b == 254) {
            return None;
        }
        return Some(a == 10 || (a == 172 && (16..=31).contains(&b)) || (a == 192 && b == 168) || (a == 100 && (64..=127).contains(&b)));
    }
    if host.len() > 253 {
        return None;
    }
    let labels: Vec<&str> = host.split('.').collect();
    if labels.iter().any(|l| !LABEL.is_match(l)) {
        return None;
    }
    let last = labels[labels.len() - 1].to_ascii_lowercase();
    // A name whose last part is a number is an address in disguise ("2130706433", "127.1", "0x7f.0.0.1").
    if NUMBER.is_match(&last) || last == "localhost" {
        return None;
    }
    Some(labels.len() == 1 || ["local", "lan", "internal", "arpa"].contains(&last.as_str()))
}

fn port(p: &str) -> Option<u16> {
    static PORT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[1-9][0-9]{0,4}$").unwrap());
    PORT.is_match(p).then(|| p.parse().ok()).flatten()
}

/// `host:port`, lower case, when both mean something.
fn server(host: &str, p: &str) -> Option<String> {
    host_kind(host)?;
    Some(format!("{}:{}", host.to_ascii_lowercase(), port(p)?))
}

macro_rules! re {
    ($s:expr) => {{
        static R: LazyLock<Regex> = LazyLock::new(|| Regex::new($s).unwrap());
        &*R
    }};
}

fn steam(u: &str) -> Option<String> {
    let app = |v: &str| v.parse::<u32>().is_ok();
    if let Some(m) = re!(r"^steam://run/([1-9][0-9]{0,9})$").captures(u) {
        return app(&m[1]).then(|| format!("steam://run/{}", &m[1]));
    }
    if let Some(m) = re!(r"^steam://connect/([A-Za-z0-9.-]{1,253}):([1-9][0-9]{0,4})$").captures(u) {
        return server(&m[1], &m[2]).map(|a| format!("steam://connect/{a}"));
    }
    let m = re!(r"^steam://joinlobby/([1-9][0-9]{0,9})/([1-9][0-9]{0,19})/([1-9][0-9]{0,19})$").captures(u)?;
    let id = |v: &str| v.parse::<u64>().is_ok();
    (app(&m[1]) && id(&m[2]) && id(&m[3])).then(|| format!("steam://joinlobby/{}/{}/{}", &m[1], &m[2], &m[3]))
}

/// Bedrock only: the Java launcher documents no join link.
fn minecraft(u: &str) -> Option<String> {
    let m = re!(r"^minecraft://connect\?serverUrl=([A-Za-z0-9.-]{1,253})(?:&serverPort=([1-9][0-9]{0,4}))?$").captures(u)?;
    let a = server(&m[1], m.get(2).map_or("19132", |x| x.as_str()))?;
    let (host, p) = a.split_once(':')?;
    Some(format!("minecraft://connect?serverUrl={host}&serverPort={p}"))
}

/// Content Manager's join form only: `ip`, `httpPort` and, if the server has one, `plainPassword`. Nothing else.
fn content_manager(u: &str) -> Option<String> {
    let m = re!(r"^(?:acmanager://|https://acstuff\.(?:club|ru)/s/q:)race/online/join\?([^#]*)$").captures(u)?;
    let (mut ip, mut http, mut password) = (None, None, None);
    for part in m[1].split('&') {
        let kv = re!(r"^(ip|httpPort|plainPassword)=([A-Za-z0-9._-]{1,253})$").captures(part)?;
        let slot = match &kv[1] {
            "ip" => &mut ip,
            "httpPort" => &mut http,
            _ => &mut password,
        };
        if slot.replace(kv[2].to_owned()).is_some() {
            return None;
        }
    }
    if password.as_ref().is_some_and(|p| p.len() > 64) {
        return None;
    }
    let a = server(&ip?, &http?)?;
    let (host, p) = a.split_once(':')?;
    let tail = password.map(|x| format!("&plainPassword={x}")).unwrap_or_default();
    Some(format!("acmanager://race/online/join?ip={host}&httpPort={p}{tail}"))
}

fn fivem(u: &str) -> Option<String> {
    if let Some(m) = re!(r"^fivem://connect/cfx\.re/join/([a-z0-9]{4,12})$").captures(u) {
        return Some(format!("fivem://connect/cfx.re/join/{}", &m[1]));
    }
    let m = re!(r"^fivem://connect/([A-Za-z0-9.-]{1,253}):([1-9][0-9]{0,4})$").captures(u)?;
    server(&m[1], &m[2]).map(|a| format!("fivem://connect/{a}"))
}

/// A place, or one running copy of it. Never a person to follow, a private-server code or `launchData`.
fn roblox(u: &str) -> Option<String> {
    let m = re!(r"^roblox://placeId=([1-9][0-9]{0,18})(?:&gameInstanceId=([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}))?$").captures(u)?;
    let tail = m.get(2).map(|g| format!("&gameInstanceId={}", g.as_str().to_ascii_lowercase())).unwrap_or_default();
    Some(format!("roblox://placeId={}{tail}", &m[1]))
}

/// Whether this text is meant for a game program. Every https address of Content Manager's share sites but their bare
/// front page counts. The site is read the way a browser reads it. An address that cannot be read counts too.
pub fn is_game_link_like(url: &str) -> bool {
    if !url.to_ascii_lowercase().starts_with("https:") {
        return true;
    }
    let Ok(u) = Url::parse(url) else { return true };
    let host = u.host_str().unwrap_or("").trim_end_matches('.').to_ascii_lowercase();
    let share = ["acstuff.club", "acstuff.ru"].iter().any(|d| host == *d || host.ends_with(&format!(".{d}")));
    share && !(u.path() == "/" && u.query().is_none_or(str::is_empty) && u.fragment().is_none_or(str::is_empty))
}

/// The game link in `url`, rebuilt; None = not one of the known shapes.
pub fn parse_game_link(url: &str) -> Option<String> {
    if url.len() > GAME_LINK_MAX || url.is_empty() || !url.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
        return None;
    }
    let parsers: [(&str, fn(&str) -> Option<String>); 7] = [
        ("steam://", steam),
        ("minecraft://", minecraft),
        ("acmanager://", content_manager),
        ("fivem://", fivem),
        ("roblox://", roblox),
        ("https://acstuff.club/s/", content_manager),
        ("https://acstuff.ru/s/", content_manager),
    ];
    parsers.iter().find(|(p, _)| url.starts_with(p)).and_then(|(_, f)| f(url))
}

/// An ordinary web page: https, no name or password in it.
fn web_link(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.len() > 8192 || !raw.get(..8).is_some_and(|p| p.eq_ignore_ascii_case("https://")) {
        return None;
    }
    let u = Url::parse(raw).ok()?;
    (u.scheme() == "https" && u.username().is_empty() && u.password().is_none()).then(|| u.to_string())
}

#[derive(Default)]
pub struct Opener {
    recent: Vec<u64>,
}

impl Opener {
    /// `raw` as the page gave it, `now` in ms. The answer is Electron's `AppLinkResult`.
    pub fn open(&mut self, raw: &Value, now: u64, sys: &dyn LinkSystem) -> Value {
        let refused = |code: &str| json!({ "ok": false, "code": code });
        let Some(raw) = raw.as_str() else { return refused("refused") };
        let game = is_game_link_like(raw);
        let Some(url) = (if game { parse_game_link(raw) } else { web_link(raw) }) else { return refused("refused") };
        self.recent.retain(|t| now.saturating_sub(*t) < 60_000);
        if self.recent.len() >= PER_MINUTE {
            return refused("busy");
        }
        self.recent.push(now);
        // Asked first, so that there is a plain sentence instead of the system's own "no program" box. An asker that
        // cannot tell is not a "no": the link is handed over.
        if game && sys.handler_name(&url).as_deref() == Some("") {
            return refused("no_program");
        }
        match sys.open(&url) {
            Ok(()) => json!({ "ok": true }),
            Err(()) => refused(if game { "no_program" } else { "failed" }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Fake {
        handler: Option<&'static str>,
        fail: bool,
        opened: RefCell<Vec<String>>,
    }
    fn fake(handler: Option<&'static str>) -> Fake {
        Fake { handler, fail: false, opened: RefCell::new(Vec::new()) }
    }
    impl LinkSystem for Fake {
        fn handler_name(&self, _: &str) -> Option<String> {
            self.handler.map(str::to_owned)
        }
        fn open(&self, url: &str) -> Result<(), ()> {
            if self.fail {
                return Err(());
            }
            self.opened.borrow_mut().push(url.to_owned());
            Ok(())
        }
    }

    #[test]
    fn opens_the_rebuilt_address_never_the_text_it_was_given() {
        let (mut o, s) = (Opener::default(), fake(Some("Steam")));
        o.open(&json!("https://acstuff.club/s/q:race/online/join?httpPort=8081&ip=203.0.113.9"), 0, &s);
        o.open(&json!("https://Example.com/a b"), 0, &s);
        assert_eq!(*s.opened.borrow(), ["acmanager://race/online/join?ip=203.0.113.9&httpPort=8081", "https://example.com/a%20b"]);
    }

    #[test]
    fn refuses_everything_else_whatever_the_page_says() {
        let (mut o, s) = (Opener::default(), fake(Some("Steam")));
        let long = format!("steam://run/1{}", "0".repeat(3000));
        for u in [
            json!("http://example.com/"), json!("mailto:a@example.com"), json!("file:///etc/passwd"), json!("ms-settings:x"),
            json!("https://u:p@example.com/"), json!("steam://rungameid/1"), json!("steam://run/1//-x"),
            json!("acmanager://install?url=https://x.example"), json!("https://acstuff.ru/s/q:install?url=x"),
            json!("https://acstuff.club/%73/q:install?url=x"), json!("https://acstuff.club\\s\\q:install?url=x"),
            json!("https://%61cstuff.ru/s/x"), json!("steam://connect/127.0.0.1:27015"), json!("steam://connect/localhost:27015"),
            json!("steam://connect/2130706433:80"), json!("steam://connect/010.0.0.1:80"), json!("steam://run/4294967296"),
            json!("roblox://placeId=1&launchData=x"), json!(long), json!(42), Value::Null, json!(""),
        ] {
            assert_eq!(o.open(&u, 0, &s), json!({ "ok": false, "code": "refused" }), "{u}");
        }
        assert!(s.opened.borrow().is_empty());
    }

    #[test]
    fn every_program_has_its_shape() {
        for (u, want) in [
            ("steam://joinlobby/730/109775240000000000/76561190000000000", "steam://joinlobby/730/109775240000000000/76561190000000000"),
            ("steam://connect/Play.Example.org:27015", "steam://connect/play.example.org:27015"),
            ("minecraft://connect?serverUrl=192.168.1.4", "minecraft://connect?serverUrl=192.168.1.4&serverPort=19132"),
            ("fivem://connect/cfx.re/join/abc123", "fivem://connect/cfx.re/join/abc123"),
            ("roblox://placeId=5&gameInstanceId=AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE", "roblox://placeId=5&gameInstanceId=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"),
        ] {
            assert_eq!(parse_game_link(u).as_deref(), Some(want), "{u}");
        }
    }

    #[test]
    fn no_program_is_said_and_web_pages_are_not_asked() {
        let (mut o, s) = (Opener::default(), fake(Some("")));
        assert_eq!(o.open(&json!("steam://run/1"), 0, &s), json!({ "ok": false, "code": "no_program" }));
        assert!(s.opened.borrow().is_empty());
        assert_eq!(o.open(&json!("https://example.com/"), 0, &s), json!({ "ok": true }));
    }

    #[test]
    fn a_failing_system_call_is_an_answer() {
        let mut s = fake(None);
        s.fail = true;
        let mut o = Opener::default();
        assert_eq!(o.open(&json!("steam://run/1"), 0, &s)["code"], "no_program");
        assert_eq!(o.open(&json!("https://example.com/"), 0, &s)["code"], "failed");
    }

    #[test]
    fn stops_after_a_dozen_a_minute() {
        let (mut o, s) = (Opener::default(), fake(Some("Steam")));
        for _ in 0..12 {
            assert_eq!(o.open(&json!("steam://run/1"), 0, &s)["ok"], true);
        }
        assert_eq!(o.open(&json!("steam://run/1"), 10, &s)["code"], "busy");
        assert_eq!(o.open(&json!("steam://run/1"), 61_000, &s)["ok"], true);
    }
}
