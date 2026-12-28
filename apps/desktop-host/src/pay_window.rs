//! The rules of the two payment windows (the shell half is src/pay_window_host.rs). Mirrors Electron's
//! electron/pay-window-rules.ts.
//!
//! 1. A bank's sign-in: Stripe's own frame calls window.open and listens to the window it opened.
//! 2. A method that redirects (Amazon Pay, Klarna…): Stripe.js navigates the whole page to Stripe's redirect host.

use url::Url;

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Nav {
    Allow,
    Block,
    Returned,
}

fn https(raw: &str) -> Option<Url> {
    let u = Url::parse(raw).ok()?;
    (u.scheme() == "https" && u.username().is_empty() && u.password().is_none() && u.host_str().is_some()).then_some(u)
}

fn under(u: &Url, domain: &str) -> bool {
    let host = u.host_str().unwrap_or_default();
    host == domain || host.strip_suffix(domain).is_some_and(|s| s.ends_with('.'))
}

/// `source` is the address of the frame that asked, as WebView2 reports it.
pub fn is_stripe_popup(url: &str, source: &str) -> bool {
    https(url).is_some() && https(source).is_some_and(|f| under(&f, "js.stripe.com") || under(&f, "link.com"))
}

pub fn is_stripe_redirect(url: &str) -> bool {
    https(url).is_some_and(|u| matches!(u.host_str(), Some("pm-redirects.stripe.com" | "hooks.stripe.com")))
}

/// Inside the redirect window: our own site is the way back (never loaded), other https pages show.
pub fn classify(u: &Url) -> Nav {
    match https(u.as_str()) {
        None if u.as_str() == "about:blank" => Nav::Allow,
        None => Nav::Block,
        Some(u) if under(&u, "cipherline.chat") => Nav::Returned,
        Some(_) => Nav::Allow,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_stripes_frames_open_a_window() {
        let bank = "https://bank.example/oauth";
        assert!(is_stripe_popup(bank, "https://js.stripe.com/v3/x.html"));
        assert!(is_stripe_popup(bank, "https://b.js.stripe.com/"));
        assert!(is_stripe_popup(bank, "https://link.com/"));
        for source in ["", "http://127.0.0.1:42917/", "https://www.youtube-nocookie.com/", "https://js.stripe.com.evil.test/", "https://evil-link.com/", "http://js.stripe.com/"] {
            assert!(!is_stripe_popup(bank, source), "{source}");
        }
        assert!(!is_stripe_popup("file:///etc/passwd", "https://js.stripe.com/"));
        assert!(!is_stripe_popup("about:blank", "https://js.stripe.com/"));
    }

    #[test]
    fn redirects_and_the_way_back() {
        assert!(is_stripe_redirect("https://pm-redirects.stripe.com/authorize/a/b"));
        assert!(is_stripe_redirect("https://hooks.stripe.com/redirect/x"));
        assert!(!is_stripe_redirect("https://pm-redirects.stripe.com.evil.test/"));
        assert!(!is_stripe_redirect("https://checkout.stripe.com/"));
        let nav = |s: &str| classify(&Url::parse(s).unwrap());
        assert_eq!(nav("https://cipherline.chat/account?pay=return"), Nav::Returned);
        assert_eq!(nav("https://www.amazon.com/pay"), Nav::Allow);
        assert_eq!(nav("https://notcipherline.chat/"), Nav::Allow);
        assert_eq!(nav("http://www.amazon.com/"), Nav::Block);
    }
}
