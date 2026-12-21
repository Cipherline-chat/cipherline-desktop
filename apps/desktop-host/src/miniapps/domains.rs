//! Connected apps (apps-store plan 5.1): the https hosts an app may reach. The Rust twin of
//! `packages/shared/miniapps/domains.ts` and `apps/desktop/electron/miniapps/domains.ts`; the tests below run the SHARED
//! vectors (`packages/shared/miniapps/vectors/domains-v1.json`), so the three copies cannot drift.
use serde_json::Value;

pub const MAX_APP_DOMAINS: usize = 8;
const REFUSED_SUFFIXES: &[&str] =
    &["cipherline.chat", "cipherline.app", "localhost", "local", "internal", "lan", "home.arpa", "onion", "test", "invalid", "example"];

fn valid_label(l: &str) -> bool {
    let b = l.as_bytes();
    !b.is_empty()
        && b.len() <= 63
        && b.iter().all(|c| matches!(c, b'a'..=b'z' | b'0'..=b'9' | b'-'))
        && b[0] != b'-'
        && b[b.len() - 1] != b'-'
}

pub fn is_valid_app_domain(d: &str) -> bool {
    if d.is_empty() || d.len() > 253 || d != d.to_ascii_lowercase() {
        return false;
    }
    let host = d.strip_prefix("*.").unwrap_or(d);
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() < 2 || labels.len() > 10 || !labels.iter().all(|l| valid_label(l)) {
        return false;
    }
    // The last label must hold a letter: no bare IPv4 address.
    if !labels[labels.len() - 1].bytes().any(|c| c.is_ascii_lowercase()) {
        return false;
    }
    !REFUSED_SUFFIXES.iter().any(|s| host == *s || host.ends_with(&format!(".{s}")))
}

pub fn is_valid_domain_list(list: &[String]) -> bool {
    let unique: std::collections::HashSet<&String> = list.iter().collect();
    (1..=MAX_APP_DOMAINS).contains(&list.len()) && list.iter().all(|d| is_valid_app_domain(d)) && unique.len() == list.len()
}

pub fn app_domain_matches(host: &str, pattern: &str) -> bool {
    let h = host.to_ascii_lowercase();
    let h = h.strip_suffix('.').unwrap_or(&h);
    match pattern.strip_prefix('*') {
        Some(base) => h.len() > base.len() && h.ends_with(base),
        None => h == pattern,
    }
}

/// https only, default port, no credentials, host under one of the domains.
pub fn app_url_allowed(url: &str, domains: &[String]) -> bool {
    let Ok(u) = url::Url::parse(url) else { return false };
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() {
        return false;
    }
    if u.port().is_some_and(|p| p != 443) {
        return false;
    }
    let Some(host) = u.host_str() else { return false };
    domains.iter().any(|d| app_domain_matches(host, d))
}

/// The domains a list in JSON form holds, or None unless it is a valid list.
pub fn domain_list(v: &Value) -> Option<Vec<String>> {
    let list: Vec<String> = v.as_array()?.iter().map(|d| d.as_str().map(str::to_owned)).collect::<Option<_>>()?;
    is_valid_domain_list(&list).then_some(list)
}

/// The domains a VERIFIED release may reach: empty for on-device apps.
pub fn release_domains(manifest: &Value) -> Vec<String> {
    if manifest.get("kind").and_then(Value::as_str) != Some("connected") {
        return Vec::new();
    }
    manifest.get("domains").and_then(domain_list).unwrap_or_default()
}

/// Domains in `release` the member's admin has not approved (`approved` = the install's approved list).
pub fn unapproved(release: &[String], approved: &[String]) -> Vec<String> {
    release.iter().filter(|d| !approved.contains(d)).cloned().collect()
}

/// CSP source list (`https://a.example.org https://*.cdn.example.org`).
pub fn csp_sources(domains: &[String]) -> String {
    domains.iter().map(|d| format!("https://{d}")).collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn vectors() -> Value {
        serde_json::from_str(include_str!("../../../../packages/shared/miniapps/vectors/domains-v1.json")).unwrap()
    }

    #[test]
    fn shared_vectors() {
        let v = vectors();
        for d in v["valid"].as_array().unwrap() {
            assert!(is_valid_app_domain(d.as_str().unwrap()), "valid: {d}");
        }
        for d in v["invalid"].as_array().unwrap() {
            assert!(!is_valid_app_domain(d.as_str().unwrap()), "invalid: {d}");
        }
        for m in v["matches"].as_array().unwrap() {
            assert_eq!(app_domain_matches(m["host"].as_str().unwrap(), m["pattern"].as_str().unwrap()), m["match"].as_bool().unwrap(), "{m}");
        }
        for u in v["urls"].as_array().unwrap() {
            let d: Vec<String> = serde_json::from_value(u["domains"].clone()).unwrap();
            assert_eq!(app_url_allowed(u["url"].as_str().unwrap(), &d), u["allowed"].as_bool().unwrap(), "{u}");
        }
    }

    #[test]
    fn lists_and_release_domains() {
        assert!(domain_list(&json!([])).is_none());
        assert!(domain_list(&json!(["a.example.org", "a.example.org"])).is_none());
        assert!(domain_list(&json!((0..9).map(|i| format!("a{i}.example.org")).collect::<Vec<_>>())).is_none());
        assert_eq!(domain_list(&json!(["a.example.org"])), Some(vec!["a.example.org".to_string()]));
        assert!(release_domains(&json!({"kind": "on_device", "domains": ["a.example.org"]})).is_empty());
        assert_eq!(release_domains(&json!({"kind": "connected", "domains": ["a.example.org"]})), vec!["a.example.org"]);
        assert_eq!(unapproved(&["a.example.org".into(), "b.example.org".into()], &["a.example.org".into()]), vec!["b.example.org"]);
        assert_eq!(csp_sources(&["a.example.org".into(), "*.cdn.q.org".into()]), "https://a.example.org https://*.cdn.q.org");
    }
}
