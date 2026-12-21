//! `cipherline://` deep links and the signup-attribution hand-off: ports of
//! Electron's `electron/deep-link.ts` and `electron/attribution-link.ts`.
//!
//! Every source of these strings is attacker-reachable (any web page can open a
//! `cipherline://` URL, any local process can launch the app with one), so codes
//! are validated here against the same charset Electron uses before anything
//! reaches the page. `tests/fixtures/deeplink.json` holds Electron's own answers
//! (`tools/deeplink-fixture.mjs`); the tests below match every one.

use regex::Regex;
use std::sync::OnceLock;

/// No real deep link is anywhere near this long.
pub const MAX_DEEP_LINK_LENGTH: usize = 512;
/// Anything longer cannot be one of our clipboard links.
const MAX_CLIPBOARD_CHARS: usize = 200;

/// JS `string.length` (UTF-16 code units).
fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn code_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"^[A-Za-z0-9_-]{4,64}$").unwrap())
}

/// `#k=` + exactly 43 base64url characters (an invite's server-key secret; docs/plans/server-key-build.md).
fn invite_secret_fragment(f: &str) -> Option<&str> {
    let k = f.strip_prefix("k=")?;
    (k.len() == 43 && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')).then_some(k)
}

fn code_for(url: &str, host: &str) -> Option<String> {
    if js_len(url) > MAX_DEEP_LINK_LENGTH {
        return None;
    }
    let u = url::Url::parse(url).ok()?;
    if u.scheme() != "cipherline" || u.host_str() != Some(host) {
        return None;
    }
    // JS `URL.search` / `.hash` are "" for a bare "?" / "#", so only a non-empty one refuses. An invite may carry
    // exactly one strictly formed `#k=` secret; any other fragment (and any fragment on a referral) refuses.
    if u.query().is_some_and(|q| !q.is_empty()) {
        return None;
    }
    if let Some(f) = u.fragment().filter(|f| !f.is_empty()) {
        if !(host == "invite" && invite_secret_fragment(f).is_some()) {
            return None;
        }
    }
    if !u.username().is_empty() || u.password().is_some() || u.port().is_some() {
        return None;
    }
    let code = u.path().trim_start_matches('/').trim_end_matches('/').trim();
    code_re().is_match(code).then(|| code.to_owned())
}

/// The `#k=` secret of a `cipherline://invite/...` link, or None. Never log the result.
pub fn parse_invite_secret(url: &str) -> Option<String> {
    parse_invite_url(url)?;
    let u = url::Url::parse(url).ok()?;
    invite_secret_fragment(u.fragment()?).map(str::to_owned)
}

/// `cipherline://invite/<CODE>` -> the invite code.
pub fn parse_invite_url(url: &str) -> Option<String> {
    code_for(url, "invite")
}

/// `cipherline://ref/<CODE>` -> the referral code, upper-cased.
pub fn parse_referral_url(url: &str) -> Option<String> {
    code_for(url, "ref").map(|c| c.to_uppercase())
}

/// `cipherline://discover/<name>` -> the listing's page name (the website's /s/<name> "Open in Cipherline").
/// Opens that server's Discover preview; joining is still the person's click. Port of `parseDiscoverUrl`
/// (`DISCOVER_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/`; same query/hash/userinfo/port refusals as the others).
pub fn parse_discover_url(url: &str) -> Option<String> {
    if js_len(url) > MAX_DEEP_LINK_LENGTH {
        return None;
    }
    let u = url::Url::parse(url).ok()?;
    if u.scheme() != "cipherline" || u.host_str() != Some("discover") {
        return None;
    }
    if u.query().is_some_and(|q| !q.is_empty()) || u.fragment().is_some_and(|f| !f.is_empty()) {
        return None;
    }
    if !u.username().is_empty() || u.password().is_some() || u.port().is_some() {
        return None;
    }
    let slug = u.path().trim_start_matches('/').trim_end_matches('/');
    let b = slug.as_bytes();
    let ok_edge = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    (b.len() >= 3 && b.len() <= 32 && ok_edge(b[0]) && ok_edge(b[b.len() - 1]) && b.iter().all(|&c| ok_edge(c) || c == b'-')).then(|| slug.to_owned())
}

/// Theme links carry a whole (small) theme in the fragment, so they get their own, larger cap
/// (deep-link.ts THEME_DEEP_LINK_CODE_MAX; the renderer's THEME_LINK_CODE_MAX is the same 1024).
pub const THEME_DEEP_LINK_CODE_MAX: usize = 1024;
pub const MAX_THEME_DEEP_LINK_LENGTH: usize = "cipherline://theme/#".len() + THEME_DEEP_LINK_CODE_MAX;

/// `cipherline://theme#clth1.<code>` -> the share code. SHAPE ONLY (prefix, base64url, length):
/// the host never decodes a theme; the renderer previews it and saves nothing on its own.
pub fn parse_theme_deep_link(url: &str) -> Option<String> {
    static R: OnceLock<Regex> = OnceLock::new();
    let re = R.get_or_init(|| Regex::new(r"(?i)^cipherline://theme/?#(clth1\.[A-Za-z0-9_-]+)$").unwrap());
    if js_len(url) > MAX_THEME_DEEP_LINK_LENGTH {
        return None;
    }
    let code = re.captures(url)?.get(1)?.as_str();
    // `clth1.` is case-sensitive in the code itself.
    (code.len() <= THEME_DEEP_LINK_CODE_MAX && code.starts_with("clth1.")).then(|| code.to_owned())
}

fn is_theme_link_start(a: &str) -> bool {
    let b = a.as_bytes();
    b.len() >= 19 && b[..18].eq_ignore_ascii_case(b"cipherline://theme") && matches!(b[18], b'/' | b'#')
}

/// The first `cipherline://` argument in a process argv. Switches are never interpreted.
pub fn extract_from_argv<S: AsRef<str>>(argv: &[S]) -> Option<String> {
    argv.iter().map(AsRef::as_ref).find(|a| {
        let max = if is_theme_link_start(a) { MAX_THEME_DEEP_LINK_LENGTH } else { MAX_DEEP_LINK_LENGTH };
        a.starts_with("cipherline://") && js_len(a) <= max && !a.chars().any(|c| c == '"' || is_js_space(c))
    }).map(str::to_owned)
}

/// A `cipherline://` URL -> the link it carries; a theme link first, like main.ts.
pub fn parse_url(url: &str) -> Option<Link> {
    parse_theme_deep_link(url).map(Link::Theme).or_else(|| parse_discover_url(url).map(Link::Discover)).or_else(|| parse_invite_url(url).map(Link::Invite)).or_else(|| parse_referral_url(url).map(Link::Ref))
}

/// JS regex `\s` (and `String.prototype.trim`'s set).
fn is_js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Link {
    Invite(String),
    Ref(String),
    /// A theme share code (cipherline://theme#clth1.…). Never from the clipboard or a switch.
    Theme(String),
    /// A Discover page name (cipherline://discover/<name>). Never from the clipboard or a switch.
    Discover(String),
}

impl Link {
    pub fn to_json(&self) -> serde_json::Value {
        match self {
            Link::Invite(c) => serde_json::json!({ "kind": "invite", "code": c }),
            Link::Ref(c) => serde_json::json!({ "kind": "ref", "code": c }),
            Link::Theme(c) => serde_json::json!({ "kind": "theme", "code": c }),
            Link::Discover(c) => serde_json::json!({ "kind": "discover", "code": c }),
        }
    }
}

fn is_ref_code(c: &str) -> bool {
    c.len() == 8 && c.bytes().all(|b| b.is_ascii_digit() || (b'A'..=b'F').contains(&b))
}

/// The whole clipboard is exactly one of our links, or nothing.
pub fn parse_attribution_clipboard(text: &str) -> Option<Link> {
    static R: OnceLock<Regex> = OnceLock::new();
    let re = R.get_or_init(|| Regex::new(r"(?i-u)^(?:cipherline://|https://(?:www\.)?cipherline\.chat/)(ref|invite)/([A-Za-z0-9_-]{4,64})/?$").unwrap());
    let n = js_len(text);
    if n == 0 || n > MAX_CLIPBOARD_CHARS {
        return None;
    }
    let m = re.captures(text.trim_matches(is_js_space))?;
    let code = &m[2];
    if m[1].eq_ignore_ascii_case("ref") {
        let up = code.to_uppercase();
        is_ref_code(&up).then_some(Link::Ref(up))
    } else {
        Some(Link::Invite(code.to_owned()))
    }
}

/// `--referral=<CODE>` / `--invite=<CODE>` on the command line.
pub fn parse_attribution_argv<S: AsRef<str>>(argv: &[S]) -> Option<Link> {
    static R: OnceLock<Regex> = OnceLock::new();
    let re = R.get_or_init(|| Regex::new(r"^--(referral|invite)=([A-Za-z0-9_-]{4,64})$").unwrap());
    for a in argv {
        let Some(m) = re.captures(a.as_ref()) else { continue };
        if &m[1] == "referral" {
            let up = m[2].to_uppercase();
            if is_ref_code(&up) {
                return Some(Link::Ref(up));
            }
        } else {
            return Some(Link::Invite(m[2].to_owned()));
        }
    }
    None
}

/// Whether this app makes itself the `cipherline://` handler. Always: Windows users move to Next, so
/// while Next is installed it owns the scheme (owner, 2026-12-13), including next to a still-installed
/// Electron. Electron defers in turn (`electron/protocol-owner.ts`), so neither steals it back.
/// `handover_state` is `handover::state`; it no longer matters, the parameters stay for the call shape.
pub fn should_register(_handover_state: Option<&str>, _electron_installed: bool) -> bool {
    true
}

/// What a launch argv carries: a `cipherline://` URL first, else an attribution switch.
pub fn from_argv<S: AsRef<str>>(argv: &[S]) -> Option<Link> {
    if let Some(url) = extract_from_argv(argv) {
        return parse_url(&url);
    }
    parse_attribution_argv(argv)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_links_like_deep_link_ts() {
        assert_eq!(parse_theme_deep_link("cipherline://theme#clth1.AbC_-9"), Some("clth1.AbC_-9".into()));
        assert_eq!(parse_theme_deep_link("cipherline://theme/#clth1.x"), Some("clth1.x".into()));
        assert_eq!(parse_theme_deep_link("CIPHERLINE://THEME#clth1.x"), Some("clth1.x".into()), "scheme/host case-insensitive");
        assert_eq!(parse_theme_deep_link("cipherline://theme#CLTH1.x"), None, "the code prefix is case-sensitive");
        assert_eq!(parse_theme_deep_link("cipherline://theme#clth1.a+b"), None);
        assert_eq!(parse_theme_deep_link("cipherline://theme?x#clth1.a"), None);
        let long = format!("cipherline://theme#clth1.{}", "a".repeat(1019));
        assert!(parse_theme_deep_link(&long).is_none(), "code over 1024");
        let ok = format!("cipherline://theme#clth1.{}", "a".repeat(1018));
        assert!(parse_theme_deep_link(&ok).is_some());
        // argv: the larger cap applies to theme links only
        assert_eq!(from_argv(&["x.exe", ok.as_str()]), Some(Link::Theme(ok[19..].into())));
        let long_invite = format!("cipherline://invite/{}", "a".repeat(600));
        assert_eq!(extract_from_argv(&["x.exe", long_invite.as_str()]), None);
        assert_eq!(parse_url("cipherline://invite/abcd"), Some(Link::Invite("abcd".into())));
    }
    use serde_json::Value;

    fn link(v: &Value) -> Option<Link> {
        match v {
            Value::Null => None,
            o => Some(match o["kind"].as_str().unwrap() {
                "ref" => Link::Ref(o["code"].as_str().unwrap().into()),
                _ => Link::Invite(o["code"].as_str().unwrap().into()),
            }),
        }
    }

    #[test]
    fn matches_electron_on_every_fixture_case() {
        let cases: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/deeplink.json")).unwrap()).unwrap();
        assert!(cases.len() > 10_000);
        let mut bad = Vec::new();
        for c in &cases {
            let s = c["s"].as_str().unwrap();
            let s_opt = |v: &Value| v.as_str().map(str::to_owned);
            let argv = ["Cipherline.exe", s];
            if parse_invite_url(s) != s_opt(&c["invite"]) { bad.push(format!("invite {s:?}")); }
            if parse_referral_url(s) != s_opt(&c["ref"]) { bad.push(format!("ref {s:?}")); }
            if parse_discover_url(s) != s_opt(&c["discover"]) { bad.push(format!("discover {s:?}")); }
            if extract_from_argv(&argv) != s_opt(&c["argv"]) { bad.push(format!("argv {s:?}")); }
            if parse_attribution_clipboard(s) != link(&c["clip"]) { bad.push(format!("clip {s:?}")); }
            if parse_attribution_argv(&argv) != link(&c["attrArgv"]) { bad.push(format!("attrArgv {s:?}")); }
        }
        assert!(bad.is_empty(), "{} mismatches, first: {:?}", bad.len(), &bad[..bad.len().min(12)]);
    }

    #[test]
    fn discover_links_match_electron() {
        // Electron's own deep-link.test.ts cases.
        assert_eq!(parse_discover_url("cipherline://discover/retro-games").as_deref(), Some("retro-games"));
        assert_eq!(parse_discover_url("cipherline://discover/abc/").as_deref(), Some("abc"));
        let long = format!("cipherline://discover/{}", "a".repeat(33));
        let max = format!("cipherline://discover/{}", "a".repeat(32));
        for bad in [
            "cipherline://discover/", "cipherline://discover/ab", "cipherline://discover/Retro", "cipherline://discover/-abc",
            "cipherline://discover/abc-", "cipherline://discover/a_b_c", "cipherline://discover/abc?x=1", "cipherline://discover/abc#k=1",
            "cipherline://discover/abc/def", long.as_str(), "cipherline://invite/abcd", "https://cipherline.chat/s/abc",
            "cipherline://user:pw@discover/abc", "cipherline://discover:80/abc", "cipherline://discover//abc/def", "",
        ] {
            assert_eq!(parse_discover_url(bad), None, "{bad}");
        }
        assert!(parse_discover_url(&max).is_some(), "32 characters is the cap");
        // (an upper-case host is refused, as in Electron: `new URL` keeps the host of a custom scheme as written)
        assert_eq!(parse_discover_url("CIPHERLINE://DISCOVER/abc"), None);
        assert_eq!(parse_discover_url("CIPHERLINE://discover/abc").as_deref(), Some("abc"));
        // routing: a theme link first, then discover, then invite, then ref (main.ts order)
        assert_eq!(parse_url("cipherline://discover/retro-games"), Some(Link::Discover("retro-games".into())));
        assert_eq!(from_argv(&["x.exe", "cipherline://discover/retro-games"]), Some(Link::Discover("retro-games".into())));
        assert_eq!(parse_url("cipherline://invite/abcd"), Some(Link::Invite("abcd".into())));
        assert_eq!(Link::Discover("abc".into()).to_json(), serde_json::json!({ "kind": "discover", "code": "abc" }));
    }

    #[test]
    fn next_always_claims_the_scheme() {
        for state in [None, Some("pending"), Some("restore_failed"), Some("junk"), Some("done")] {
            for electron in [true, false] {
                assert!(should_register(state, electron), "{state:?} electron={electron}");
            }
        }
    }

    #[test]
    fn positive_controls() {
        assert_eq!(parse_invite_url("cipherline://invite/Ab3_-xY9zQk").as_deref(), Some("Ab3_-xY9zQk"));
        assert_eq!(parse_referral_url("cipherline://ref/a1b2c3d4").as_deref(), Some("A1B2C3D4"));
        assert_eq!(from_argv(&["x.exe", "cipherline://ref/a1b2c3d4"]), Some(Link::Ref("A1B2C3D4".into())));
        assert_eq!(from_argv(&["x.exe", "--invite=abcd"]), Some(Link::Invite("abcd".into())));
        assert_eq!(from_argv(&["x.exe", "--hidden"]), None);
    }

    #[test]
    fn invite_links_may_carry_one_strict_secret() {
        let k = "MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM";
        assert_eq!(parse_invite_url(&format!("cipherline://invite/abcd1234#k={k}")).as_deref(), Some("abcd1234"));
        assert_eq!(parse_invite_secret(&format!("cipherline://invite/abcd1234#k={k}")).as_deref(), Some(k));
        assert_eq!(parse_invite_secret("cipherline://invite/abcd1234"), None);
        for bad in [format!("#k={k}x"), format!("#k={}", &k[1..]), format!("#k={k}="), "#x=1".to_string(), format!("#k={k}&a=1"), "#k=".to_string()] {
            let u = format!("cipherline://invite/abcd1234{bad}");
            assert_eq!(parse_invite_url(&u), None, "{bad}");
            assert_eq!(parse_invite_secret(&u), None, "{bad}");
        }
        assert_eq!(parse_referral_url(&format!("cipherline://ref/abcd1234#k={k}")), None);
    }
}
