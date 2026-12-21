//! The web slot's rules (contract 9.7): which addresses an admin's site list covers, and what the host does with every
//! navigation, redirect and frame of the page. The reference is `packages/shared/miniapps/web.ts`; `vectors/web-v1.json`
//! ties the copies together. The phones' core carries this same file (`cl-miniapps/src/web_policy.rs`).
//! No regular expressions over untrusted addresses: plain word lists compare the same in every language.
use url::Url;

pub const SITES: usize = 20;
pub const URL_MAX: usize = 2048;
pub const WITHIN_MAX: usize = 512;
pub const ZOOM_MIN: f64 = 0.5;
pub const ZOOM_MAX: f64 = 2.0;
/// No input for this long and the page counts as not in use.
pub const USED_MS: u64 = 30_000;
/// A page nobody can see for this long is closed.
pub const HIDDEN_MS: u64 = 60_000;
/// A site list is read again after this long, and closes the page when nobody could read it for longer than `LIST_GOOD_MS`.
pub const LIST_READ_MS: u64 = 10 * 60_000;
pub const LIST_GOOD_MS: u64 = 30 * 60_000;
pub const MEMORY_BYTES: u64 = 1024 * 1024 * 1024;
/// Tunnels of the page open at the same time.
pub const CONNECTIONS: u64 = 64;
pub const PRESS_MS: i64 = 1000;
pub const SHARED_URL_MAX: usize = 512;
/// A page that has not answered after this long is closed, process and all.
pub const ANSWER_MS: u64 = 30_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SiteRule {
    pub host: String,
    pub subdomains: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Links {
    Page,
    Site,
    Listed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Input {
    Full,
    Scroll,
    View,
}

/// `Open` = the host's own load and its redirects; `Link` = anything the page or the member started; `Frame` = a frame of the page.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NavKind {
    Open,
    Link,
    Frame,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    NotListed,
    Signin,
    Payment,
}

impl Refused {
    pub fn as_str(self) -> &'static str {
        match self {
            Refused::NotListed => "not_listed",
            Refused::Signin => "signin",
            Refused::Payment => "payment",
        }
    }
}

/// Ours, local and reserved names. `test`, `example` and `invalid` never resolve on the internet.
const REFUSED_SUFFIXES: &[&str] = &["cipherline.chat", "cipherline.app", "localhost", "local", "internal", "intranet", "lan", "home", "corp", "home.arpa", "in-addr.arpa", "ip6.arpa", "onion", "test", "invalid", "example"];

fn is_or_below(h: &str, name: &str) -> bool {
    h == name || h.strip_suffix(name).is_some_and(|rest| rest.ends_with('.'))
}

fn label_ok(l: &str) -> bool {
    let b = l.as_bytes();
    let alnum = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    !b.is_empty() && b.len() <= 63 && alnum(b[0]) && alnum(b[b.len() - 1]) && b.iter().all(|c| alnum(*c) || *c == b'-')
}

/// May this host be listed or shown at all? Lower-case ASCII (punycode) names only; never an address made of numbers.
pub fn host_ok(h: &str) -> bool {
    if h.len() < 4 || h.len() > 253 {
        return false;
    }
    let labels: Vec<&str> = h.split('.').collect();
    (2..=10).contains(&labels.len())
        && labels.iter().all(|l| label_ok(l))
        && labels[labels.len() - 1].bytes().any(|c| c.is_ascii_lowercase())
        && !REFUSED_SUFFIXES.iter().any(|s| is_or_below(h, s))
}

fn bare(h: &str) -> &str {
    h.strip_prefix("www.").unwrap_or(h)
}

/// The rule that covers a host: the host itself, its `www.` twin, or (with `subdomains`) any name below it.
pub fn site_for<'a>(host: &str, sites: &'a [SiteRule]) -> Option<&'a SiteRule> {
    let h = host.to_lowercase();
    if !host_ok(&h) {
        return None;
    }
    sites.iter().filter(|r| host_ok(&r.host)).find(|r| bare(&h) == bare(&r.host) || (r.subdomains && h != bare(&r.host) && is_or_below(&h, bare(&r.host))))
}

/// Sign-in and payment services, whatever the path. Covers every name below them.
const SIGNIN_HOSTS: &[&str] = &[
    "accounts.google.com", "login.microsoftonline.com", "login.live.com", "login.microsoft.com", "account.microsoft.com", "account.live.com", "appleid.apple.com", "idmsa.apple.com", "account.apple.com", "login.yahoo.com", "signin.aws.amazon.com",
    "auth.atlassian.com", "id.atlassian.com", "login.salesforce.com", "sso.godaddy.com", "accounts.spotify.com", "signin.ebay.com", "id.twitch.tv", "okta.com", "auth0.com", "onelogin.com", "duosecurity.com", "accounts.youtube.com",
    "myaccount.google.com", "passwords.google.com",
];
const PAYMENT_HOSTS: &[&str] = &[
    "paypal.com", "paypal.me", "checkout.stripe.com", "buy.stripe.com", "billing.stripe.com", "pay.google.com", "payments.google.com", "wallet.google.com", "cash.app", "venmo.com", "klarna.com", "checkout.shopify.com", "shop.app", "pay.amazon.com",
    "squareup.com", "square.link", "wise.com", "revolut.com", "revolut.me",
];
const SIGNIN_FIRST_LABELS: &[&str] = &["login", "signin", "sign-in", "sso", "auth", "accounts", "account", "idp", "secure-login", "myaccount", "passport"];
const PAYMENT_FIRST_LABELS: &[&str] = &["checkout", "pay", "payment", "payments", "billing"];
const SIGNIN_SEGMENTS: &[&str] = &[
    "login", "log-in", "log_in", "signin", "sign-in", "sign_in", "logon", "sign-on", "servicelogin", "interactivelogin", "signup", "sign-up", "sign_up", "create-account", "createaccount", "forgot-password", "forgotpassword", "reset-password",
    "resetpassword", "password-reset", "oauth", "oauth2", "authorize", "saml", "saml2", "sso", "auth", "account", "accounts", "my-account", "myaccount", "wp-login", "wp-admin", "two-factor", "2fa", "mfa",
];
const PAYMENT_SEGMENTS: &[&str] = &["checkout", "checkouts", "payment", "payments", "pay", "billing", "place-order", "purchase"];
const ENDINGS: &[&str] = &[".php", ".aspx", ".asp", ".jsp", ".html", ".htm", ".do", ".action"];

/// `decodeURIComponent`, or the text as it is when it is not valid.
fn decoded(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] != b'%' {
            out.push(b[i]);
            i += 1;
            continue;
        }
        let hex = |c: Option<&u8>| c.and_then(|c| (*c as char).to_digit(16));
        match (hex(b.get(i + 1)), hex(b.get(i + 2))) {
            (Some(a), Some(c)) => out.push((a * 16 + c) as u8),
            _ => return s.to_owned(),
        }
        i += 3;
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_owned())
}

/// The words of a path and of a `#/route`: lower case, percent-decoded, without a file ending.
fn words(u: &Url) -> Vec<String> {
    let frag = u.fragment().unwrap_or("");
    let route = frag.strip_prefix('!').unwrap_or(frag);
    let route = if route.starts_with('/') { route.split('?').next().unwrap_or("") } else { "" };
    u.path()
        .split('/')
        .chain(route.split('/'))
        .filter(|w| !w.is_empty())
        .take(64)
        .map(|w| {
            let d = decoded(w).to_lowercase();
            let d = d.split(';').next().unwrap_or("").to_owned();
            match ENDINGS.iter().find_map(|e| d.strip_suffix(e)) {
                Some(x) => x.to_owned(),
                None => d,
            }
        })
        .collect()
}

/// Sign-in, account or payment address. Word lists, so a page that calls it something else is not recognised.
pub fn account_kind(u: &Url) -> Option<Refused> {
    let h = u.host_str().unwrap_or("").to_lowercase();
    let first = h.split('.').next().unwrap_or("").to_owned();
    let w = words(u);
    let under = |list: &[&str]| list.iter().any(|s| is_or_below(&h, s));
    let has = |list: &[&str]| w.iter().any(|x| list.contains(&x.as_str()));
    if under(PAYMENT_HOSTS) || PAYMENT_FIRST_LABELS.contains(&first.as_str()) || has(PAYMENT_SEGMENTS) {
        return Some(Refused::Payment);
    }
    if under(SIGNIN_HOSTS) || SIGNIN_FIRST_LABELS.contains(&first.as_str()) || has(SIGNIN_SEGMENTS) {
        return Some(Refused::Signin);
    }
    None
}

/// An https address without user info, on the default port, or None. A trailing dot is another name for the same host: refused.
pub fn web_url(raw: &str) -> Option<Url> {
    if raw.encode_utf16().count() > URL_MAX {
        return None;
    }
    let u = Url::parse(raw).ok()?;
    let plain = u.scheme() == "https" && u.username().is_empty() && u.password().unwrap_or("").is_empty() && u.port().is_none();
    (plain && host_ok(u.host_str()?)).then_some(u)
}

/// `within`: the path itself or anything below it. Compared as the browser writes the path.
pub fn within_path(u: &Url, within: Option<&str>) -> bool {
    let Some(w) = within.filter(|w| !w.is_empty() && *w != "/") else { return true };
    let w = w.strip_suffix('/').unwrap_or(w);
    u.path() == w || u.path().strip_prefix(w).is_some_and(|rest| rest.starts_with('/'))
}

pub fn within_ok(w: &str) -> bool {
    w.len() <= WITHIN_MAX
        && w.starts_with('/')
        && w.bytes().all(|c| c.is_ascii_alphanumeric() || b"-._~!$&'()*+,;=:@%/".contains(&c))
        && !w.split('/').any(|s| s == "." || s == "..")
        && !w.to_ascii_lowercase().contains("%2e")
}

pub struct Nav<'a> {
    pub url: &'a str,
    pub sites: &'a [SiteRule],
    pub links: Links,
    /// The address the host was asked to open.
    pub start: &'a str,
    pub within: Option<&'a str>,
    pub kind: NavKind,
}

/// The one decision for every navigation, redirect and frame: the listed host it belongs to (empty for a blank frame), or
/// why not. Anything it does not know is refused.
pub fn nav_decision(n: &Nav) -> Result<String, Refused> {
    if n.kind == NavKind::Frame && (n.url == "about:blank" || n.url == "about:srcdoc") {
        return Ok(String::new());
    }
    let u = web_url(n.url).ok_or(Refused::NotListed)?;
    let acc = account_kind(&u);
    let Some(rule) = site_for(u.host_str().unwrap_or(""), n.sites) else { return Err(acc.unwrap_or(Refused::NotListed)) };
    if let Some(a) = acc {
        return Err(a);
    }
    if shows_others(&u) {
        return Err(Refused::NotListed);
    }
    if n.kind == NavKind::Frame {
        return Ok(rule.host.clone());
    }
    let s = web_url(n.start).ok_or(Refused::NotListed)?;
    let home = site_for(s.host_str().unwrap_or(""), n.sites).ok_or(Refused::NotListed)?;
    let same_site = rule.host == home.host;
    if n.links != Links::Listed && !same_site {
        return Err(Refused::NotListed);
    }
    if same_site && !within_path(&u, n.within) {
        return Err(Refused::NotListed);
    }
    if n.links == Links::Page && n.kind == NavKind::Link && !(u.host_str() == s.host_str() && u.path() == s.path() && u.query().unwrap_or("") == s.query().unwrap_or("")) {
        return Err(Refused::NotListed);
    }
    Ok(rule.host.clone())
}

/// What any other request of the page (picture, style, script, socket) may go to: a public https host on the normal port.
pub fn resource_ok(raw: &str) -> bool {
    let Ok(u) = Url::parse(raw) else { return false };
    match u.scheme() {
        "data" | "blob" => true,
        "https" | "wss" => u.port().is_none() && u.username().is_empty() && u.password().unwrap_or("").is_empty() && u.host_str().is_some_and(|h| host_ok(h.strip_suffix('.').unwrap_or(h))),
        _ => false,
    }
}

const STRICT_SEARCH: &[(&str, &str)] = &[
    ("youtube.com", "restrict.youtube.com"), ("m.youtube.com", "restrict.youtube.com"), ("youtube-nocookie.com", "restrict.youtube.com"), ("youtubei.googleapis.com", "restrict.youtube.com"), ("youtube.googleapis.com", "restrict.youtube.com"),
    ("bing.com", "strict.bing.com"), ("duckduckgo.com", "safe.duckduckgo.com"),
];

/// `google.de`, `google.co.uk`, `google.com.au`, `google.cat`: Google's own country spellings.
fn is_google(h: &str) -> bool {
    let two = |s: &str| s.len() == 2 && s.bytes().all(|c| c.is_ascii_lowercase());
    let Some(end) = h.strip_prefix("google.") else { return false };
    end == "com" || end == "cat" || two(end) || end.strip_prefix("co.").is_some_and(two) || end.strip_prefix("com.").is_some_and(two)
}

/// Search engines: the host connects to the second name instead (TLS still checks the first one).
pub fn strict_search_host(host: &str) -> String {
    let low = host.to_lowercase();
    let h = bare(&low);
    if is_google(h) {
        return "forcesafesearch.google.com".into();
    }
    STRICT_SEARCH.iter().find(|(n, _)| *n == h).map_or_else(|| host.to_owned(), |(_, s)| (*s).to_owned())
}

/// Pages of an allowed site that show a page or file of any other site under their own name.
pub fn shows_others(u: &Url) -> bool {
    let low = u.host_str().unwrap_or("").to_lowercase();
    let h = bare(&low);
    let w = words(u);
    let first = w.first().map_or("", String::as_str);
    if is_google(h) {
        return matches!(first, "amp" | "imgres" | "translate");
    }
    h == "docs.google.com" && matches!(first, "viewer" | "viewerng" | "gview")
}

/// How a navigation came about, as the host saw it.
#[derive(Clone, Copy, Debug)]
pub struct Followed {
    pub link: bool,
    /// Milliseconds since the last real press in the page.
    pub press_ms: Option<i64>,
    /// Something was typed in this profile since the page was opened.
    pub typed: bool,
}

/// While presenting: the address others follow, or None. Only a link the presenter really clicked counts, and nothing any
/// more once something was typed (any later address can carry it).
pub fn presented_url(raw: &str, how: Followed, sites: &[SiteRule]) -> Option<String> {
    if !how.link || how.typed || !how.press_ms.is_some_and(|p| (0..=PRESS_MS).contains(&p)) {
        return None;
    }
    let u = web_url(raw)?;
    (u.as_str().encode_utf16().count() <= SHARED_URL_MAX && site_for(u.host_str()?, sites).is_some() && account_kind(&u).is_none() && !shows_others(&u)).then(|| u.as_str().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    const VECTORS: &str = include_str!("../../../../packages/shared/miniapps/vectors/web-v1.json");

    fn sites(v: &Value) -> Vec<SiteRule> {
        v["sites"].as_array().unwrap().iter().map(|s| SiteRule { host: s["host"].as_str().unwrap().into(), subdomains: s["subdomains"].as_bool().unwrap() }).collect()
    }

    /// The same vectors as the shared rules, the server, Electron and the phones.
    #[test]
    fn the_shared_vectors_pass() {
        let v: Value = serde_json::from_str(VECTORS).unwrap();
        let s = sites(&v);
        for h in v["hosts_ok"].as_array().unwrap() {
            assert!(host_ok(h.as_str().unwrap()), "{h}");
        }
        for h in v["hosts_bad"].as_array().unwrap() {
            assert!(!h.as_str().is_some_and(host_ok), "{h}");
        }
        for r in v["site_for"].as_array().unwrap() {
            assert_eq!(site_for(r[0].as_str().unwrap(), &s).map(|x| x.host.as_str()), r[1].as_str(), "{r}");
        }
        for r in v["account"].as_array().unwrap() {
            assert_eq!(account_kind(&Url::parse(r[0].as_str().unwrap()).unwrap()).map(Refused::as_str), r[1].as_str(), "{r}");
        }
        let mut n = 0;
        for r in v["nav"].as_array().unwrap() {
            let kind = match r["kind"].as_str().unwrap() { "open" => NavKind::Open, "link" => NavKind::Link, "frame" => NavKind::Frame, k => panic!("{k}") };
            let links = match r["links"].as_str().unwrap() { "page" => Links::Page, "site" => Links::Site, "listed" => Links::Listed, k => panic!("{k}") };
            let d = nav_decision(&Nav { url: r["url"].as_str().unwrap(), sites: &s, links, start: r["start"].as_str().unwrap(), within: r["within"].as_str(), kind });
            match d {
                Ok(h) => assert!(r["ok"] == true && r["host"].as_str().is_none_or(|x| x == h), "{r} -> {h}"),
                Err(w) => assert!(r["ok"] == false && r["why"].as_str().is_none_or(|x| x == w.as_str()), "{r} -> {w:?}"),
            }
            n += 1;
        }
        assert!(n > 50);
        for r in v["strict"].as_array().unwrap() {
            assert_eq!(strict_search_host(r[0].as_str().unwrap()), r[1].as_str().unwrap(), "{r}");
        }
        for r in v["shows_others"].as_array().unwrap() {
            assert_eq!(shows_others(&Url::parse(r[0].as_str().unwrap()).unwrap()), r[1].as_bool().unwrap(), "{r}");
        }
        for r in v["presented"].as_array().unwrap() {
            let how = Followed { link: r["link"].as_bool().unwrap(), press_ms: r["press_ms"].as_i64(), typed: r["typed"].as_bool().unwrap() };
            assert_eq!(presented_url(r["url"].as_str().unwrap(), how, &s).as_deref(), r["out"].as_str(), "{r}");
        }
    }

    #[test]
    fn other_requests_go_to_public_https_hosts_on_the_normal_port_only() {
        for u in ["https://cdn.example.org/a.js", "wss://live.example.org/s", "data:text/css,x", "blob:https://club.org/1"] {
            assert!(resource_ok(u), "{u}");
        }
        for u in ["http://cdn.example.org/a.js", "ws://live.example.org/", "https://127.0.0.1/", "https://[::1]/", "https://localhost/", "https://printer.local/", "https://intranet/", "https://cdn.example.org:8443/", "https://a:b@cdn.example.org/", "file:///etc/passwd", "chrome://gpu", "clapp://x/", "ftp://example.org/", "https://10.0.0.1./", "nonsense"] {
            assert!(!resource_ok(u), "{u}");
        }
    }

    #[test]
    fn within() {
        for w in ["/", "/a", "/a/b%20c", "/a:b@c"] {
            assert!(within_ok(w), "{w}");
        }
        for w in ["", "a", "/a b", "/../a", "/a/..", "/a/./b", "/%2e%2E/a", "/a?x", "/a#x", "/ä"] {
            assert!(!within_ok(w), "{w}");
        }
        let u = web_url("https://club.org/menu/today").unwrap();
        assert!(within_path(&u, Some("/menu")) && within_path(&u, Some("/menu/")) && within_path(&u, None) && !within_path(&u, Some("/men")));
    }
}
