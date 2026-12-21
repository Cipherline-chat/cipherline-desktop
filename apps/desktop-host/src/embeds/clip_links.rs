//! Clip PAGE links whose video can play inside Cipherline (media-embed/clip-links.ts).
//!
//! THIS copy is the authority: the host refuses any page URL it does not accept itself (the
//! renderer has its own copy only to choose the card). Pure; never fetches.

use super::text::{host_lc, parse_https, re};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClipProvider {
    Medal,
    Streamable,
    Imgur,
    Tenor,
    Giphy,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClipLink {
    pub provider: ClipProvider,
    pub id: String,
    /// The canonical page to fetch, when the video has to be read from the page.
    pub page_url: Option<String>,
    /// The video file, when the provider's pattern gives it without a page fetch.
    pub direct_url: Option<String>,
}

const STREAMABLE_RESERVED: &[&str] = &["login", "signup", "pricing", "about", "upload", "settings", "terms", "privacy", "documentation", "blog", "careers", "help", "contact", "videos", "clipper", "free", "static", "api"];
const IMGUR_RESERVED: &[&str] = &["upload", "about", "apps", "privacy", "tos", "rules", "signin", "register", "search", "hot", "new", "top", "random", "memegen", "vidgif", "emerald", "gallery", "user", "account", "download"];

/// The clip a page URL points at, or None.
pub fn clip_link_of(raw: &str) -> Option<ClipLink> {
    let u = parse_https(raw)?;
    let host = host_lc(&u);
    let host = host.strip_prefix("www.").unwrap_or(&host).to_owned();
    let path = u.path();
    match host.as_str() {
        "medal.tv" => {
            let m = re!(r"(?i)^/(?:[a-z]{2}(?:-[a-z]{2})?/)?(?:games/[a-z0-9-]{1,64}/)?clips?/([A-Za-z0-9_-]{4,40})(?:/[^/]*)?/?$").captures(path)?;
            Some(ClipLink { provider: ClipProvider::Medal, id: m[1].to_owned(), page_url: Some(format!("https://medal.tv{path}")), direct_url: None })
        }
        "streamable.com" => {
            let m = re!(r"(?i)^/(?:e/)?([a-z0-9]{3,12})/?$").captures(path)?;
            if STREAMABLE_RESERVED.contains(&m[1].to_ascii_lowercase().as_str()) {
                return None;
            }
            Some(ClipLink { provider: ClipProvider::Streamable, id: m[1].to_owned(), page_url: Some(format!("https://streamable.com/{}", &m[1])), direct_url: None })
        }
        "i.imgur.com" => {
            let m = re!(r"^/([A-Za-z0-9]{5,10})\.gifv$").captures(path)?;
            Some(ClipLink { provider: ClipProvider::Imgur, id: m[1].to_owned(), page_url: None, direct_url: Some(format!("https://i.imgur.com/{}.mp4", &m[1])) })
        }
        "imgur.com" => {
            let m = re!(r"^/([A-Za-z0-9]{5,10})/?$").captures(path)?;
            if IMGUR_RESERVED.contains(&m[1].to_ascii_lowercase().as_str()) {
                return None;
            }
            Some(ClipLink { provider: ClipProvider::Imgur, id: m[1].to_owned(), page_url: Some(format!("https://imgur.com/{}", &m[1])), direct_url: None })
        }
        "tenor.com" => {
            let m = re!(r"(?i)^/(?:[a-z]{2}(?:-[a-z]{2})?/)?view/[A-Za-z0-9%_-]*-(\d{5,25})/?$").captures(path)?;
            Some(ClipLink { provider: ClipProvider::Tenor, id: m[1].to_owned(), page_url: Some(format!("https://tenor.com{path}")), direct_url: None })
        }
        "giphy.com" => {
            let m = re!(r"^/(?:gifs/(?:[A-Za-z0-9_-]*-)?|embed/)([A-Za-z0-9]{6,40})/?$").captures(path)?;
            Some(ClipLink { provider: ClipProvider::Giphy, id: m[1].to_owned(), page_url: None, direct_url: Some(format!("https://media.giphy.com/media/{}/giphy.mp4", &m[1])) })
        }
        _ => None,
    }
}

/// Hosts a provider's clip PAGE may be served from (every redirect hop is checked).
pub fn page_host_allowed(p: ClipProvider, hostname: &str) -> bool {
    let h = hostname.to_ascii_lowercase();
    match p {
        ClipProvider::Medal => h == "medal.tv" || h == "www.medal.tv",
        ClipProvider::Streamable => h == "streamable.com" || h == "www.streamable.com",
        ClipProvider::Imgur => h == "imgur.com" || h == "www.imgur.com",
        ClipProvider::Tenor => h == "tenor.com" || h == "www.tenor.com",
        ClipProvider::Giphy => false, // never fetched
    }
}

/// Hosts a provider's VIDEO FILE may start on (defence in depth: a page that names some other
/// host is not played). Redirects while streaming are SSRF-checked per hop like every request.
pub fn media_host_allowed(p: ClipProvider, hostname: &str) -> bool {
    let h = hostname.to_ascii_lowercase();
    match p {
        ClipProvider::Medal => h == "cdn.medal.tv" || h == "medal.tv",
        ClipProvider::Streamable => h.ends_with(".streamable.com"),
        ClipProvider::Imgur => h == "i.imgur.com",
        ClipProvider::Tenor => h == "media.tenor.com" || re!(r"^media\d*\.tenor\.com$").is_match(&h) || h == "c.tenor.com",
        ClipProvider::Giphy => h == "media.giphy.com" || h == "i.giphy.com" || re!(r"^media\d\.giphy\.com$").is_match(&h),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_each_provider_and_refuses_lookalikes() {
        let c = clip_link_of("https://medal.tv/games/valorant/clips/nYiYMMGqugp5N9XWt").unwrap();
        assert_eq!((c.provider, c.id.as_str()), (ClipProvider::Medal, "nYiYMMGqugp5N9XWt"));
        assert_eq!(c.page_url.as_deref(), Some("https://medal.tv/games/valorant/clips/nYiYMMGqugp5N9XWt"));
        assert_eq!(clip_link_of("https://www.medal.tv/clips/abcd1234").unwrap().provider, ClipProvider::Medal);
        assert_eq!(clip_link_of("https://streamable.com/moo").unwrap().provider, ClipProvider::Streamable);
        assert!(clip_link_of("https://streamable.com/login").is_none());
        let g = clip_link_of("https://giphy.com/gifs/abc-xyz123456").unwrap();
        assert_eq!(g.direct_url.as_deref(), Some("https://media.giphy.com/media/xyz123456/giphy.mp4"));
        assert_eq!(clip_link_of("https://i.imgur.com/A61SaA1.gifv").unwrap().direct_url.as_deref(), Some("https://i.imgur.com/A61SaA1.mp4"));
        assert!(clip_link_of("https://imgur.com/gallery").is_none());
        assert_eq!(clip_link_of("https://tenor.com/view/aww-yeah-gif-12345678").unwrap().id, "12345678");
        for bad in ["http://medal.tv/clips/abcd1234", "https://u:p@medal.tv/clips/abcd1234", "https://medal.tv:8443/clips/abcd1234", "https://medal.tv.evil.example/clips/abcd1234", "https://evil.example/medal.tv/clips/abcd1234", "nope"] {
            assert!(clip_link_of(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn host_policies() {
        assert!(page_host_allowed(ClipProvider::Medal, "MEDAL.tv"));
        assert!(!page_host_allowed(ClipProvider::Medal, "cdn.medal.tv"));
        assert!(!page_host_allowed(ClipProvider::Giphy, "giphy.com"));
        assert!(media_host_allowed(ClipProvider::Medal, "cdn.medal.tv"));
        assert!(!media_host_allowed(ClipProvider::Medal, "cdn.medal.tv.evil.example"));
        assert!(media_host_allowed(ClipProvider::Streamable, "cdn-cf-west.streamable.com"));
        assert!(!media_host_allowed(ClipProvider::Streamable, "streamable.com"));
        assert!(media_host_allowed(ClipProvider::Tenor, "media1.tenor.com"));
        assert!(media_host_allowed(ClipProvider::Giphy, "media3.giphy.com"));
        assert!(!media_host_allowed(ClipProvider::Giphy, "media10.giphy.com"));
    }
}
