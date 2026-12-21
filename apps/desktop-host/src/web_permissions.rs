//! Who may use a WebView2 permission (Electron: `permission-policy.ts`). Deny by default: only the app's own origin,
//! only its main frame (the shell denies every request raised by an iframe), and only the kinds listed here.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Microphone,
    Camera,
    Notifications,
    ClipboardRead,
    /// Ringtones and remote call audio (the `autoplay-policy` switch already allows it).
    Autoplay,
    Other,
}

/// Scheme, host and port compared exactly. A prefix test would accept `http://127.0.0.1:429370` or
/// `http://127.0.0.1:42937.evil.example`.
pub fn same_origin(url: &str, origin: &str) -> bool {
    let (Ok(u), Ok(o)) = (url::Url::parse(url), url::Url::parse(origin)) else { return false };
    matches!(u.scheme(), "http" | "https")
        && u.username().is_empty()
        && u.password().is_none()
        && u.scheme() == o.scheme()
        && u.host_str().is_some()
        && u.host_str() == o.host_str()
        && u.port_or_known_default() == o.port_or_known_default()
}

pub fn allow(kind: Kind, requester: &str, app_origin: &str, main_frame: bool) -> bool {
    main_frame && kind != Kind::Other && same_origin(requester, app_origin)
}

#[cfg(test)]
mod tests {
    use super::*;

    const APP: &str = "http://127.0.0.1:42937";

    #[test]
    fn origin_is_exact() {
        for ok in ["http://127.0.0.1:42937", "http://127.0.0.1:42937/", "http://127.0.0.1:42937/a?b#c"] {
            assert!(same_origin(ok, APP), "{ok}");
        }
        for bad in [
            "http://127.0.0.1:429370/",
            "http://127.0.0.1:42937.evil.example/",
            "http://127.0.0.1:42937@evil.example/",
            "http://user@127.0.0.1:42937/",
            "https://127.0.0.1:42937/",
            "http://localhost:42937/",
            "http://127.0.0.1:42917/",
            "http://127.0.0.1/",
            "blob:http://127.0.0.1:42937/uuid",
            "data:text/html,x",
            "",
            "null",
        ] {
            assert!(!same_origin(bad, APP), "{bad}");
        }
        assert!(same_origin("http://cipherline.chat:5174/x", "http://cipherline.chat:5174"));
        assert!(same_origin("https://a.example:443/", "https://a.example"));
    }

    #[test]
    fn decision_table() {
        let kinds = [Kind::Microphone, Kind::Camera, Kind::Notifications, Kind::ClipboardRead, Kind::Autoplay];
        for k in kinds {
            assert!(allow(k, APP, APP, true), "{k:?}");
            assert!(!allow(k, APP, APP, false), "{k:?} from an iframe");
            assert!(!allow(k, "https://www.youtube-nocookie.com/", APP, true), "{k:?} foreign");
        }
        assert!(!allow(Kind::Other, APP, APP, true), "unlisted kinds are denied even to the app");
    }
}
