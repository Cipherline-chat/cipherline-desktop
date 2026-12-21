//! The Google sign-in loopback redirect: what one request to the listener means. `state` is checked on EVERY
//! callback, `error=` included, and the Host header must be the listener's own address (DNS rebinding). A request
//! that fails either check never ends the flow, so another local program or web page cannot abort a sign-in.

#[derive(Debug, PartialEq, Eq)]
pub enum Callback {
    BadHost,
    NotFound,
    BadState,
    Denied(String),
    Code(String),
}

pub fn classify(host: Option<&str>, target: &str, port: u16, state: &str) -> Callback {
    if host != Some(format!("127.0.0.1:{port}").as_str()) {
        return Callback::BadHost;
    }
    // Origin-form only: `//other/callback` or an absolute URL is not our redirect.
    if !target.starts_with('/') {
        return Callback::NotFound;
    }
    let Ok(u) = url::Url::parse(&format!("http://127.0.0.1{target}")) else { return Callback::NotFound };
    if u.path() != "/callback" {
        return Callback::NotFound;
    }
    let all = |k: &str| u.query_pairs().filter(|(n, _)| n == k).map(|(_, v)| v.into_owned()).collect::<Vec<_>>();
    let (error, code, got) = (all("error"), all("code"), all("state"));
    if error.is_empty() && code.is_empty() {
        return Callback::NotFound;
    }
    if got.len() != 1 || got[0] != state {
        return Callback::BadState;
    }
    match (error.into_iter().next(), code.into_iter().next()) {
        (Some(e), _) => Callback::Denied(e.chars().take(100).collect()),
        (None, Some(c)) => Callback::Code(c),
        (None, None) => Callback::NotFound,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOST: Option<&str> = Some("127.0.0.1:5000");

    fn c(target: &str) -> Callback {
        classify(HOST, target, 5000, "s1")
    }

    #[test]
    fn state_is_required_for_codes_and_errors() {
        assert_eq!(c("/callback?code=abc&state=s1"), Callback::Code("abc".into()));
        assert_eq!(c("/callback?error=access_denied&state=s1"), Callback::Denied("access_denied".into()));
        for bad in ["/callback?code=abc", "/callback?error=x", "/callback?code=abc&state=s2", "/callback?error=x&state=", "/callback?code=a&state=s1&state=s2"] {
            assert_eq!(c(bad), Callback::BadState, "{bad}");
        }
    }

    #[test]
    fn host_must_be_the_listener() {
        for host in [None, Some("localhost:5000"), Some("127.0.0.1:5001"), Some("evil.example:5000"), Some("127.0.0.1")] {
            assert_eq!(classify(host, "/callback?code=a&state=s1", 5000, "s1"), Callback::BadHost, "{host:?}");
        }
    }

    #[test]
    fn other_paths_are_not_the_callback() {
        for t in ["/", "/favicon.ico", "/callback", "/callback?state=s1", "http://evil.example/callback?code=a&state=s1"] {
            assert_eq!(c(t), Callback::NotFound, "{t}");
        }
    }
}
