//! Reads the playable video a clip PAGE publishes (media-embed/clip-page.ts; pure, fixture-tested
//! against pages saved live).
//!
//! Sources, in order of trust: JSON-LD `VideoObject.contentUrl`; `og:video:secure_url`, `og:video`,
//! `og:video:url`; `twitter:player:stream`. A candidate must be https, on the provider's media hosts,
//! and look like a video: a .mp4/.webm/.mov path, or a declared video type on an extension-less path.
//! A path with an image extension never counts (Imgur labels a .gif as video/mp4).

use super::clip_links::{media_host_allowed, ClipProvider};
use super::text::{clean_text, json_ld_video_urls, meta_tags, re};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq)]
pub struct ClipMedia {
    pub url: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// The page's own title, cleaned for display (plain text, bounded).
    pub title: Option<String>,
}

/// og:title / twitter:title without the provider's boilerplate.
pub fn clip_title(raw: Option<&str>, p: ClipProvider) -> Option<String> {
    let mut t = clean_text(raw.unwrap_or(""), 300);
    match p {
        ClipProvider::Medal => t = re!(r"(?i)\s+-\s+Clipped .{1,80} with Medal\.tv$").replace(&t, "").into_owned(),
        ClipProvider::Streamable => {
            if let Some(c) = re!(r#"(?i)^Watch "(.*)" \| Streamable$"#).captures(&t) {
                t = c[1].to_owned();
            }
        }
        ClipProvider::Tenor => t = re!(r"(?i)\s+-\s+Discover & Share GIFs$").replace(&t, "").into_owned(),
        _ => {}
    }
    let t = clean_text(&t, 120);
    (!t.is_empty()).then_some(t)
}

fn int(v: Option<&str>) -> Option<u32> {
    let v = v?;
    if v.is_empty() || v.len() > 5 || !v.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    v.parse().ok().filter(|n| *n > 0)
}

/// The video to play for `provider`'s page, or None when it publishes none we accept.
pub fn parse_clip_page(html: &str, provider: ClipProvider) -> Option<ClipMedia> {
    let metas = meta_tags(html);
    let mut type_for: HashMap<String, String> = HashMap::new();
    let mut candidates: Vec<String> = json_ld_video_urls(html);
    let mut last_og: Option<String> = None;
    for m in &metas {
        match m.key.as_str() {
            "og:video" | "og:video:url" | "og:video:secure_url" => {
                candidates.push(m.content.clone());
                last_og = Some(m.content.clone());
            }
            "og:video:type" => {
                if let Some(l) = &last_og {
                    type_for.insert(l.clone(), m.content.to_ascii_lowercase());
                }
            }
            _ => {}
        }
    }
    for m in metas.iter().filter(|m| m.key == "twitter:player:stream") {
        candidates.push(m.content.clone());
    }
    for m in metas.iter().filter(|m| m.key == "twitter:player:stream:content_type") {
        for c in &candidates {
            type_for.entry(c.clone()).or_insert_with(|| m.content.to_ascii_lowercase());
        }
    }

    let mut ok: Vec<(String, bool)> = Vec::new();
    let mut seen = HashSet::new();
    for c in &candidates {
        let Ok(u) = url::Url::parse(c) else { continue };
        if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || u.port().is_some() {
            continue;
        }
        if !media_host_allowed(provider, u.host_str().unwrap_or("")) {
            continue;
        }
        if u.as_str().len() > 2048 || seen.contains(u.as_str()) {
            continue;
        }
        if re!(r"(?i)\.(gif|gifv|jpe?g|png|webp|avif|bmp)$").is_match(u.path()) {
            continue;
        }
        let ext = re!(r"(?i)\.(mp4|m4v|webm|mov)$").is_match(u.path());
        let declared_video = type_for.get(c).map(|d| d.split(';').next().unwrap_or("").trim().to_owned()).is_some_and(|d| matches!(d.as_str(), "video/mp4" | "video/webm" | "video/quicktime"));
        if !ext && !declared_video {
            continue;
        }
        seen.insert(u.to_string());
        ok.push((u.to_string(), ext));
    }
    let best = ok.iter().find(|(_, e)| *e).or(ok.first())?;
    let get = |k: &str| metas.iter().find(|m| m.key == k).map(|m| m.content.as_str());
    Some(ClipMedia {
        url: best.0.clone(),
        width: int(get("og:video:width")),
        height: int(get("og:video:height")),
        title: clip_title(get("og:title").or(get("twitter:title")), provider),
    })
}

#[cfg(test)]
mod tests {
    use super::super::fx::clip;
    use super::*;
    use ClipProvider::*;

    #[test]
    fn medal_json_ld_content_url_beats_og_video() {
        let m = parse_clip_page(clip!("medal-clip.html"), Medal).unwrap();
        assert_eq!(m.url, "https://cdn.medal.tv/mediac/nMMYxJgAb8bP9b.mp4?auth=exp=1795469400~data=REDACTEDDATA~hmac=REDACTEDHMAC");
        assert_eq!((m.width, m.height), (Some(1280), Some(720)));
        assert_eq!(m.title.as_deref(), Some("wyw my sweetie // Clips in my Discord"));
    }

    #[test]
    fn medal_without_json_ld_uses_the_extensionless_og_video() {
        let html = re!(r"(?s)<script[^>]*ld\+json.*?</script>").replace_all(clip!("medal-clip.html"), "").into_owned();
        let m = parse_clip_page(&html, Medal).unwrap();
        assert!(m.url.starts_with("https://medal.tv/api/content/nYiYMMGqugp5N9XWt/socialVideoUrl?v=24.15&i="), "{}", m.url);
    }

    #[test]
    fn streamable_tenor_imgur() {
        let m = parse_clip_page(clip!("streamable-moo.html"), Streamable).unwrap();
        assert!(m.url.starts_with("https://cdn-cf-west.streamable.com/video/f6441ae0c84311e4af010bc47400a0a4.mp4?Expires="), "{}", m.url);
        assert_eq!((m.width, m.height), (Some(852), Some(480)));
        assert_eq!(m.title.as_deref(), Some("Please don't eat me!"));
        let t = parse_clip_page(clip!("tenor-view.html"), Tenor).unwrap();
        assert_eq!(t.url, "https://media.tenor.com/gs59zxSVz8AAAAPo/aww-yeah.mp4");
        assert_eq!(t.title.as_deref(), Some("Aww Yeah GIF - Aww Yeah Get"));
        // The .gif mislabelled as video/mp4 is skipped for the real mp4.
        assert!(clip!("imgur-page.html").contains("og:video\" data-react-helmet=\"true\" content=\"https://i.imgur.com/A61SaA1.gif\""));
        assert_eq!(parse_clip_page(clip!("imgur-page.html"), Imgur).unwrap().url, "https://i.imgur.com/A61SaA1.mp4");
        assert_eq!(parse_clip_page(clip!("imgur-gifv.html"), Imgur).unwrap().url, "https://i.imgur.com/A61SaA1.mp4");
        // A provider mismatch finds nothing.
        assert!(parse_clip_page(clip!("medal-clip.html"), Streamable).is_none());
    }

    #[test]
    fn refusals() {
        let page = |m: &str| format!("<html><head>{m}</head></html>");
        assert!(parse_clip_page(&page(r#"<meta property="og:image" content="https://cdn.medal.tv/x.jpg">"#), Medal).is_none());
        assert!(parse_clip_page("", Medal).is_none());
        for u in ["http://cdn.medal.tv/a.mp4", "https://u:p@cdn.medal.tv/a.mp4", "https://cdn.medal.tv:8443/a.mp4", "https://evil.example/a.mp4", "https://cdn.medal.tv/a.gif", "javascript:alert(1)", "/relative.mp4"] {
            let h = page(&format!(r#"<meta property="og:video" content="{u}"><meta property="og:video:type" content="video/mp4">"#));
            assert!(parse_clip_page(&h, Medal).is_none(), "{u}");
        }
        assert!(parse_clip_page(&page(r#"<meta property="og:video" content="https://cdn.medal.tv/api/x">"#), Medal).is_none());
        assert!(parse_clip_page(&page(r#"<meta property="og:video" content="https://cdn.medal.tv/api/x"><meta property="og:video:type" content="text/html">"#), Medal).is_none());
        assert_eq!(parse_clip_page(&page(r#"<meta property="og:video" content="https://cdn.medal.tv/api/x"><meta property="og:video:type" content="video/mp4">"#), Medal).unwrap().url, "https://cdn.medal.tv/api/x");
        let h = r#"<script type="application/ld+json">{not json</script><meta property="og:video" content="https://cdn.medal.tv/a.mp4">"#;
        assert_eq!(parse_clip_page(h, Medal).unwrap().url, "https://cdn.medal.tv/a.mp4");
    }

    #[test]
    fn clip_title_is_plain_bounded_text_without_boilerplate() {
        assert_eq!(clip_title(Some("Insane 1v4 - Clipped Valorant with Medal.tv"), Medal).as_deref(), Some("Insane 1v4"));
        assert_eq!(clip_title(Some("a\u{202E}b<script>"), Imgur).as_deref(), Some("ab<script>"));
        assert_eq!(clip_title(Some(&"x".repeat(400)), Imgur).unwrap().chars().count(), 120);
        assert_eq!(clip_title(Some(""), Medal), None);
        assert_eq!(clip_title(None, Medal), None);
    }
}
