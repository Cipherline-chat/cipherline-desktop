//! The rules of the PayPal approval window (the shell half is src/paypal_host.rs). Mirrors Electron's
//! electron/paypal-window.ts: only PayPal may start it, it shows only https, and it closes on the way back.

use url::Url;

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Nav {
    Allow,
    Block,
    Approved,
    Cancelled,
}

pub fn is_start_url(raw: &str) -> bool {
    let Ok(u) = Url::parse(raw) else { return false };
    let host = u.host_str().unwrap_or_default();
    u.scheme() == "https" && u.username().is_empty() && u.password().is_none() && (host == "paypal.com" || host.ends_with(".paypal.com"))
}

pub fn classify(u: &Url) -> Nav {
    if u.scheme() != "https" {
        return if u.as_str() == "about:blank" { Nav::Allow } else { Nav::Block };
    }
    let host = u.host_str().unwrap_or_default();
    if host != "cipherline.chat" && !host.ends_with(".cipherline.chat") {
        return Nav::Allow;
    }
    // Our account page is never loaded here: the query says what happened.
    let on_account = u.path().trim_end_matches('/') == "/account";
    if on_account && u.query_pairs().any(|(k, v)| (k == "boosts" || k == "gifts") && v == "paypal") {
        return Nav::Approved;
    }
    match u.query_pairs().find(|(k, _)| k == "paypal").map(|(_, v)| v.into_owned()).as_deref() {
        Some("return" | "update") if on_account => Nav::Approved,
        _ => Nav::Cancelled,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nav(s: &str) -> Nav {
        classify(&Url::parse(s).unwrap())
    }

    #[test]
    fn starts_only_on_paypal() {
        assert!(is_start_url("https://www.paypal.com/agreements/approve?x=1"));
        assert!(!is_start_url("http://www.paypal.com/a"));
        assert!(!is_start_url("https://paypal.com.evil.test/a"));
        assert!(!is_start_url("https://u:p@www.paypal.com/a"));
    }

    #[test]
    fn reads_the_way_back() {
        assert_eq!(nav("https://cipherline.chat/account?paypal=return&x=1"), Nav::Approved);
        assert_eq!(nav("https://preview.cipherline.chat/account?paypal=update"), Nav::Approved);
        assert_eq!(nav("https://cipherline.chat/account?paypal=cancel"), Nav::Cancelled);
        assert_eq!(nav("https://cipherline.chat/account?boosts=paypal&x=1"), Nav::Approved);
        assert_eq!(nav("https://cipherline.chat/account?boosts=1"), Nav::Cancelled);
        assert_eq!(nav("https://cipherline.chat/account?gifts=paypal&x=1"), Nav::Approved);
        assert_eq!(nav("https://cipherline.chat/account?gifts=paypal-cancel"), Nav::Cancelled);
        assert_eq!(nav("https://notcipherline.chat/account?paypal=return"), Nav::Allow);
        assert_eq!(nav("https://acs.bank.example/3ds"), Nav::Allow);
        assert_eq!(nav("http://www.paypal.com/"), Nav::Block);
        assert_eq!(nav("file:///etc/passwd"), Nav::Block);
    }
}
