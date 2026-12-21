//! The playable media a web PAGE publishes about itself (unfurl/page-media.ts; pure).
//!
//! - video: `og:video:secure_url` / `og:video` / `og:video:url` (each paired with the `og:video:type` /
//!   `:width` / `:height` that follow it), `twitter:player:stream` (+ `:content_type`), JSON-LD
//!   VideoObject `contentUrl`. Only a real FILE counts: video/mp4 | webm | quicktime by its declared type
//!   or by its extension; an og:video that is an HTML player page (YouTube's /embed/, text/html) is not one.
//! - animated: an `og:image` / `twitter:image` that is a GIF (image/gif, or .gif), paired with its own
//!   width / height; JSON-LD ImageObject `contentUrl` ending in .gif.
//!
//! GIF pages (KLIPY, Tenor, Giphy, Imgur, ...) publish both a GIF and an mp4 of it; the unfurler decides
//! which one to use. Every URL leaving here is a checked https URL.

use super::text::{abs_https, json_ld_blocks, json_ld_video_urls, meta_tags, re, walk_json};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq)]
pub struct PageMediaFile {
    pub url: String,
    /// `video/mp4` | `video/webm` | `video/quicktime` | `image/gif`.
    pub mime: Option<&'static str>,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

#[derive(Debug, Default, PartialEq)]
pub struct PageMedia {
    pub video: Option<PageMediaFile>,
    pub gif: Option<PageMediaFile>,
}

fn int(v: Option<&str>) -> Option<u32> {
    let v = v?.trim();
    (re!(r"^\d{1,5}$").is_match(v)).then(|| v.parse().ok()).flatten().filter(|n| *n > 0)
}

fn ext_of(u: &str) -> String {
    url::Url::parse(u).ok().and_then(|u| re!(r"(?i)\.([a-z0-9]{2,4})$").captures(u.path()).map(|c| c[1].to_ascii_lowercase())).unwrap_or_default()
}

fn video_mime(url: &str, declared: Option<&str>) -> Option<&'static str> {
    let t = declared.unwrap_or("").split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    if !t.is_empty() {
        return match t.as_str() {
            "video/mp4" | "video/x-m4v" => Some("video/mp4"),
            "video/webm" => Some("video/webm"),
            "video/quicktime" => Some("video/quicktime"),
            _ => None, // text/html, application/x-shockwave-flash, ...
        };
    }
    match ext_of(url).as_str() {
        "mp4" | "m4v" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "mov" => Some("video/quicktime"),
        _ => None,
    }
}

/// `contentUrl` of every ImageObject in the page's JSON-LD that is a .gif (bounded).
fn json_ld_gif_urls(html: &str) -> Vec<String> {
    let mut out = Vec::new();
    for b in json_ld_blocks(html, 200_000) {
        walk_json(&b, 50, |o| {
            let is_image = match o.get("@type") {
                Some(Value::String(t)) => t == "ImageObject",
                Some(Value::Array(a)) => a.iter().any(|x| x.as_str() == Some("ImageObject")),
                _ => false,
            };
            if let (true, Some(Value::String(u))) = (is_image, o.get("contentUrl")) {
                if ext_of(u) == "gif" {
                    out.push(u.clone());
                }
            }
        });
    }
    out
}

#[derive(Default)]
struct Group {
    url: String,
    ty: Option<String>,
    width: Option<String>,
    height: Option<String>,
}

pub fn page_media(html: &str, page_url: &str) -> PageMedia {
    let metas = meta_tags(html);
    let mut out = PageMedia::default();

    // ── video: og:video* groups in order (a URL key starts a group) ──
    let mut vids: Vec<Group> = Vec::new();
    for m in &metas {
        let (key, content) = (m.key.as_str(), m.content.as_str());
        if key == "og:video" || key == "og:video:url" || key == "og:video:secure_url" {
            if let Some(last) = vids.last_mut() {
                // og:video then og:video:secure_url for the same file are one group.
                if last.url == content || (key == "og:video:secure_url" && last.ty.is_none()) {
                    last.url = content.to_owned();
                    continue;
                }
            }
            vids.push(Group { url: content.to_owned(), ..Default::default() });
        } else if let Some(g) = vids.last_mut() {
            match key {
                "og:video:type" => {
                    g.ty.get_or_insert_with(|| content.to_owned());
                }
                "og:video:width" => {
                    g.width.get_or_insert_with(|| content.to_owned());
                }
                "og:video:height" => {
                    g.height.get_or_insert_with(|| content.to_owned());
                }
                _ => {}
            }
        }
    }
    let stream_type = metas.iter().find(|x| x.key == "twitter:player:stream:content_type").map(|x| x.content.clone());
    for m in &metas {
        if m.key == "twitter:player:stream" {
            vids.push(Group { url: m.content.clone(), ty: stream_type.clone(), ..Default::default() });
        }
    }
    for u in json_ld_video_urls(html) {
        vids.push(Group { url: u, ..Default::default() });
    }
    for g in &vids {
        let Some(url) = abs_https(Some(&g.url), page_url) else { continue };
        let Some(mime) = video_mime(&url, g.ty.as_deref()) else { continue };
        let (w, h) = (int(g.width.as_deref()), int(g.height.as_deref()));
        let size = w.zip(h);
        out.video = Some(PageMediaFile { url, mime: Some(mime), width: size.map(|s| s.0), height: size.map(|s| s.1) });
        break;
    }

    // ── animated picture: an og:image / twitter:image that is a GIF ──
    let mut imgs: Vec<Group> = Vec::new();
    for m in &metas {
        let key = m.key.as_str();
        let base = if key.starts_with("og:image") {
            "og:image"
        } else if key.starts_with("twitter:image") {
            "twitter:image"
        } else {
            continue;
        };
        let sub = &key[base.len()..];
        if sub.is_empty() || sub == ":url" || sub == ":secure_url" || sub == ":src" {
            if let Some(last) = imgs.last_mut() {
                if sub == ":secure_url" && last.ty.is_none() {
                    last.url = m.content.clone();
                    continue;
                }
            }
            imgs.push(Group { url: m.content.clone(), ..Default::default() });
        } else if let Some(g) = imgs.last_mut() {
            match sub {
                ":type" => {
                    g.ty.get_or_insert_with(|| m.content.clone());
                }
                ":width" => {
                    g.width.get_or_insert_with(|| m.content.clone());
                }
                ":height" => {
                    g.height.get_or_insert_with(|| m.content.clone());
                }
                _ => {}
            }
        }
    }
    for u in json_ld_gif_urls(html) {
        imgs.push(Group { url: u, ..Default::default() });
    }
    for g in &imgs {
        let Some(url) = abs_https(Some(&g.url), page_url) else { continue };
        let t = g.ty.as_deref().unwrap_or("").to_ascii_lowercase();
        let is_gif = if t.is_empty() { ext_of(&url) == "gif" } else { t == "image/gif" };
        if !is_gif {
            continue;
        }
        let size = int(g.width.as_deref()).zip(int(g.height.as_deref()));
        out.gif = Some(PageMediaFile { url, mime: Some("image/gif"), width: size.map(|s| s.0), height: size.map(|s| s.1) });
        break;
    }
    out
}

/// Sites whose pages ARE one GIF: their page link is drawn as that GIF, not as a web card.
const GIF_PAGE_HOSTS: &[&str] = &["klipy.com", "tenor.com", "giphy.com", "imgur.com", "gfycat.com", "redgifs.com", "gifer.com", "gifdb.com", "imgflip.com", "makeagif.com", "reactiongifs.com", "gyazo.com"];

pub fn is_gif_page_host(hostname: &str) -> bool {
    let h = hostname.to_ascii_lowercase();
    let h = h.strip_prefix("www.").unwrap_or(&h);
    GIF_PAGE_HOSTS.iter().any(|d| h == *d || h.ends_with(&format!(".{d}")))
}

/// A KLIPY web page (klipy.com/gifs/<slug>, /stickers/<slug>, /clips/<slug>, /memes/<slug>, ...).
pub fn is_klipy_page_url(raw: &str) -> bool {
    let Ok(u) = url::Url::parse(raw) else { return false };
    let h = u.host_str().unwrap_or("").to_ascii_lowercase();
    u.scheme() == "https" && (h == "klipy.com" || h == "www.klipy.com") && re!(r"(?i)^/[a-z-]+/[^/]+").is_match(u.path())
}

#[cfg(test)]
mod tests {
    use super::*;

    const KLIPY: &str = include_str!("../../../desktop/electron/unfurl/__fixtures__/media/klipy-page.bin");
    const TENOR: &str = include_str!("../../../desktop/electron/unfurl/__fixtures__/live/tenor-gif.html");

    #[test]
    fn klipy_page_live() {
        let m = page_media(KLIPY, "https://klipy.com/gifs/livvy-dunne");
        assert_eq!(m.gif, Some(PageMediaFile { url: "https://static2.klipy.com/ii/4493325008d34b7bf8cd6813cd5c1619/1d/1b/H3If9Bb35lxCdqQAOo.gif".into(), mime: Some("image/gif"), width: Some(281), height: Some(374) }));
        assert_eq!(m.video, Some(PageMediaFile { url: "https://static2.klipy.com/ii/4493325008d34b7bf8cd6813cd5c1619/1d/1b/lDw3Gx0fT8Uf51timeC.mp4".into(), mime: Some("video/mp4"), width: Some(374), height: Some(498) }));
    }

    #[test]
    fn tenor_page_live() {
        let m = page_media(TENOR, "https://tenor.com/view/x-3162456205570563299");
        assert_eq!(m.video.unwrap().mime, Some("video/mp4"));
        assert!(m.gif.unwrap().url.ends_with(".gif"));
    }

    #[test]
    fn html_players_are_not_files_but_stream_and_json_ld_are() {
        assert!(page_media(r#"<meta property="og:video" content="https://www.youtube.com/embed/abc"><meta property="og:video:type" content="text/html">"#, "https://a.example/").video.is_none());
        assert_eq!(page_media(r#"<meta name="twitter:player:stream" content="https://cdn.a.example/v.mp4">"#, "https://a.example/").video.unwrap().url, "https://cdn.a.example/v.mp4");
        assert_eq!(page_media(r#"<script type="application/ld+json">{"@type":"VideoObject","contentUrl":"https://cdn.a.example/c.webm"}</script>"#, "https://a.example/").video.unwrap().mime, Some("video/webm"));
        assert!(page_media(r#"<meta property="og:video" content="http://cdn.a.example/v.mp4">"#, "https://a.example/").video.is_none());
    }

    #[test]
    fn a_static_og_image_is_not_a_gif_a_dot_gif_is() {
        assert!(page_media(r#"<meta property="og:image" content="https://a.example/p.jpg">"#, "https://a.example/").gif.is_none());
        assert_eq!(page_media(r#"<meta property="og:image" content="https://a.example/p.gif">"#, "https://a.example/").gif.unwrap().url, "https://a.example/p.gif");
    }

    #[test]
    fn hosts() {
        for u in ["https://klipy.com/gifs/livvy-dunne", "https://www.klipy.com/stickers/x", "https://klipy.com/clips/y", "https://klipy.com/memes/z"] {
            assert!(is_klipy_page_url(u), "{u}");
        }
        for u in ["https://klipy.com/", "https://static2.klipy.com/a.gif", "http://klipy.com/gifs/x", "https://notklipy.com/gifs/x"] {
            assert!(!is_klipy_page_url(u), "{u}");
        }
        assert!(is_gif_page_host("www.tenor.com") && is_gif_page_host("klipy.com") && !is_gif_page_host("example.com"));
    }
}
