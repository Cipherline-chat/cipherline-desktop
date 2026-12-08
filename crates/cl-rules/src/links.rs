//! Link extraction and classification (domains, invites). Runs on FOLDED text (lowercase, hidden characters removed,
//! look-alikes mapped) so `dіscord.gg` with a Cyrillic і is caught.

use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

#[derive(Debug, Clone)]
pub struct Link {
    pub host: String,
    pub path: String,
    /// byte range in the folded string
    pub start: usize,
    pub end: usize,
}

const COMMON_TLDS: &[&str] = &[
    "com", "net", "org", "io", "gg", "me", "co", "us", "uk", "de", "fr", "ru", "cn", "jp", "info", "biz", "xyz", "app",
    "dev", "tv", "ly", "cc", "to", "gl", "link", "chat", "online", "site", "shop", "club", "top", "ml", "tk", "ga", "cf",
    "gq", "zip", "mov", "gift", "live", "store", "tech", "pro", "ai", "sh", "so", "cl", "ca", "au", "nl", "br", "in", "it",
    "es", "eu", "ws", "vip", "fun", "icu", "cam", "page", "bio",
];

fn link_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?x)
            (?P<scheme>[a-z][a-z0-9+.\-]{1,14}://)?
            (?P<user>[^\s/@?\#<>"']{0,64}@)?
            (?P<host>(?:[a-z0-9_\-]+\.)+(?P<tld>[a-z]{2,24})|\d{1,3}(?:\.\d{1,3}){3})
            (?::\d{1,5})?
            (?P<path>[/?\#][^\s<>"'\)\]]*)?
            "#,
        )
        .expect("link regex is valid")
    })
}

fn idn_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?:[a-z][a-z0-9+.\-]{1,14}://|www\.)[^\s/?\#]*[^\x00-\x7F][^\s/?\#]*"#).expect("idn regex is valid"))
}

pub fn extract_links(folded: &str) -> Vec<Link> {
    let tlds: HashSet<&str> = COMMON_TLDS.iter().copied().collect();
    let mut out = Vec::new();
    for c in link_re().captures_iter(folded) {
        let m = c.get(0).unwrap();
        let has_scheme = c.name("scheme").is_some();
        let host = c.name("host").unwrap().as_str().trim_end_matches('.').to_string();
        let is_ip = host.as_bytes()[0].is_ascii_digit() && host.bytes().all(|b| b.is_ascii_digit() || b == b'.');
        // An email address: user@host without a scheme.
        if !has_scheme && c.name("user").is_some() {
            continue;
        }
        // Preceded by '@' (the match began after the userinfo of something we skipped): not a link either.
        if m.start() > 0 && folded.as_bytes()[m.start() - 1] == b'@' {
            continue;
        }
        let www = host.starts_with("www.");
        if is_ip {
            if !has_scheme {
                continue;
            }
        } else if !has_scheme && !www {
            let tld = c.name("tld").map(|t| t.as_str()).unwrap_or("");
            if !tlds.contains(tld) {
                continue;
            }
        }
        // Lengths are checked here, not in the regex: big counted repetitions make the automaton slow.
        if host.len() > 253 || host.split('.').any(|l| l.len() > 63) {
            continue;
        }
        let path: String = c.name("path").map(|p| p.as_str().chars().take(2000).collect()).unwrap_or_default();
        out.push(Link { host, path, start: m.start(), end: m.end() });
    }
    out
}

/// Links whose authority contains non-ASCII characters (internationalised hosts, a classic phishing vector).
pub fn idn_links(folded: &str) -> Vec<(usize, usize)> {
    idn_re().find_iter(folded).map(|m| (m.start(), m.end())).collect()
}

/// `domain` matches `host` when equal or `host` is a subdomain of it.
pub fn domain_matches(set: &HashSet<String>, host: &str) -> bool {
    let mut h = host;
    loop {
        if set.contains(h) {
            return true;
        }
        match h.find('.') {
            Some(i) => h = &h[i + 1..],
            None => return false,
        }
    }
}

/// Is this an invite to ANOTHER chat service (or to Cipherline)? Returns the invite code (lowercased) when it is.
pub fn invite_code(host: &str, path: &str) -> Option<String> {
    let seg = |p: &str| -> String {
        p.trim_start_matches('/')
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect::<String>()
    };
    let host = host.strip_prefix("www.").unwrap_or(host);
    match host {
        "discord.gg" | "dsc.gg" | "invite.gg" | "discord.me" | "guilded.gg" | "rvlt.gg" | "discord.link" => Some(seg(path)),
        "discord.com" | "discordapp.com" => path.strip_prefix("/invite/").map(seg),
        "cipherline.chat" => path.strip_prefix("/invite/").map(seg),
        "revolt.chat" => path.strip_prefix("/invite/").map(seg),
        "chat.whatsapp.com" | "signal.group" | "matrix.to" => Some(seg(path)),
        "t.me" | "telegram.me" => {
            if path.starts_with("/+") || path.starts_with("/joinchat") {
                Some(seg(path.trim_start_matches("/+").trim_start_matches("/joinchat")))
            } else {
                None
            }
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hosts(s: &str) -> Vec<String> {
        extract_links(s).into_iter().map(|l| l.host).collect()
    }

    #[test]
    fn finds_schemed_www_and_bare_known_tld() {
        assert_eq!(hosts("see https://example.com/x and www.foo.org plus discord.gg/abc"), vec!["example.com", "www.foo.org", "discord.gg"]);
    }

    #[test]
    fn ignores_file_names_versions_and_emails() {
        assert!(hosts("open notes.txt or v1.2.3 or e.g. this, mail me@site.com").is_empty());
    }

    #[test]
    fn invite_detection() {
        assert_eq!(invite_code("discord.gg", "/AbC"), Some("AbC".into()));
        assert_eq!(invite_code("discord.com", "/invite/xyz"), Some("xyz".into()));
        assert_eq!(invite_code("discord.com", "/channels/1"), None);
        assert_eq!(invite_code("t.me", "/+abcd"), Some("abcd".into()));
        assert_eq!(invite_code("t.me", "/durov"), None);
    }

    #[test]
    fn subdomain_match() {
        let set: HashSet<String> = ["evil.com".to_string()].into_iter().collect();
        assert!(domain_matches(&set, "a.b.evil.com"));
        assert!(!domain_matches(&set, "notevil.com"));
    }
}
