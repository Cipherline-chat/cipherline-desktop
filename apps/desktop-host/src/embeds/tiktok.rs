//! TikTok videos for the unfurler (unfurl/tiktok.ts; pure parsing).
//!
//! oEmbed answers 200 JSON but today carries only the video id; the video page's
//! `__UNIVERSAL_DATA_FOR_REHYDRATION__` script fills the card (caption, author, cover, avatar).
//! Playback is TikTok's own player frame on click; the video file itself is never fetched.

use super::text::{clean_text, re};
use super::timefmt::iso_from_epoch;
use super::youtube::urlencoding;
use serde_json::{Map, Value};

pub fn oembed_url(page_url: &str) -> String {
    format!("https://www.tiktok.com/oembed?url={}", urlencoding(page_url))
}

pub fn page_host_allowed(h: &str) -> bool {
    matches!(h, "www.tiktok.com" | "tiktok.com" | "m.tiktok.com" | "vm.tiktok.com" | "vt.tiktok.com")
}

/// TikTok's image CDNs (covers, avatars).
pub fn image_host_allowed(h: &str) -> bool {
    re!(r"^[a-z0-9-]+\.tiktokcdn(?:-us|-eu)?\.com$").is_match(h)
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TikTokFacts {
    pub id: Option<String>,
    pub caption: Option<String>,
    pub author: Option<String>,
    pub handle: Option<String>,
    pub cover_url: Option<String>,
    pub avatar_url: Option<String>,
    pub width: Option<u64>,
    pub height: Option<u64>,
    pub duration_s: Option<u64>,
    pub created_at: Option<String>,
}

fn s(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str)
}
fn num(v: Option<&Value>) -> Option<u64> {
    match v? {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite() && *f > 0.0).map(|f| f as u64),
        Value::String(t) if !t.is_empty() && t.len() <= 12 && t.bytes().all(|b| b.is_ascii_digit()) => t.parse().ok().filter(|n| *n > 0),
        _ => None,
    }
}
fn img(v: Option<&Value>) -> Option<String> {
    let raw = s(v)?;
    if raw.len() > 2048 {
        return None;
    }
    let u = url::Url::parse(raw).ok()?;
    (u.scheme() == "https" && image_host_allowed(&u.host_str().unwrap_or("").to_ascii_lowercase())).then(|| u.to_string())
}
fn clean(v: Option<&str>, max: usize) -> Option<String> {
    v.map(|t| clean_text(t, max)).filter(|t| !t.is_empty())
}
fn video_id(v: Option<&str>) -> Option<String> {
    v.filter(|i| re!(r"^\d{10,25}$").is_match(i)).map(str::to_owned)
}

/// oEmbed JSON → whatever it still says (title, author, thumbnail, the video id).
pub fn parse_oembed(body: &str) -> Option<TikTokFacts> {
    let j: Value = serde_json::from_str(body).ok()?;
    let o = j.as_object()?;
    let handle = re!(r"^https://www\.tiktok\.com/@([A-Za-z0-9_.]{1,30})$").captures(s(o.get("author_url")).unwrap_or("")).map(|c| c[1].to_owned());
    Some(TikTokFacts {
        id: video_id(s(o.get("embed_product_id"))),
        caption: clean(s(o.get("title")), 700),
        author: clean(s(o.get("author_name")), 120),
        handle,
        cover_url: img(o.get("thumbnail_url")),
        ..Default::default()
    })
}

fn objo(v: Option<&Value>) -> Option<&Map<String, Value>> {
    v.and_then(Value::as_object)
}

/// The video page's rehydration JSON → the card's facts; None when it is not there (or not a video).
pub fn parse_page(html: &str) -> Option<TikTokFacts> {
    let m = re!(r#"(?is)<script\b[^>]*id=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>(.*?)</script>"#).captures(html)?;
    if m[1].len() > 1_000_000 {
        return None;
    }
    let j: Value = serde_json::from_str(&m[1]).ok()?;
    let scope = objo(j.get("__DEFAULT_SCOPE__"))?;
    let item = objo(scope.get("webapp.video-detail")?.get("itemInfo")?.get("itemStruct"))?;
    let video = objo(item.get("video"));
    let author = objo(item.get("author"));
    let vget = |k: &str| video.and_then(|v| v.get(k));
    let aget = |k: &str| author.and_then(|v| v.get(k));
    let handle = s(aget("uniqueId")).filter(|h| re!(r"^[A-Za-z0-9_.]{1,30}$").is_match(h)).map(str::to_owned);
    let both = num(vget("width")).zip(num(vget("height")));
    let created = num(item.get("createTime")).filter(|c| *c > 1_100_000_000 && *c < 4_000_000_000);
    Some(TikTokFacts {
        id: video_id(s(item.get("id"))),
        caption: clean(s(item.get("desc")), 700),
        author: clean(s(aget("nickname")), 120),
        handle,
        cover_url: img(vget("cover")).or_else(|| img(vget("originCover"))),
        avatar_url: img(aget("avatarMedium")).or_else(|| img(aget("avatarThumb"))),
        width: both.map(|b| b.0),
        height: both.map(|b| b.1),
        duration_s: num(vget("duration")),
        created_at: created.map(|c| iso_from_epoch(c as i64)),
    })
}

/// "Scramble up ur name & I'll try… #foryoupage #aesthetic" → a title without the trailing hashtag run.
pub fn title_of(caption: Option<&str>) -> Option<String> {
    let c = caption.filter(|c| !c.is_empty())?;
    let t = re!(r"(?:\s*#[\p{L}\p{N}_]+)+\s*$").replace(c, "").trim().to_owned();
    let t = if t.is_empty() { c.to_owned() } else { t };
    Some(t.chars().take(256).collect())
}

#[cfg(test)]
mod tests {
    use super::super::fx::unfurl;
    use super::*;

    #[test]
    fn oembed_today_has_only_the_id() {
        assert_eq!(parse_oembed(unfurl!("providers/tiktok-oembed.json")), Some(TikTokFacts { id: Some("6718335390845095173".into()), ..Default::default() }));
    }

    #[test]
    fn rehydration_json_fills_the_card() {
        let f = parse_page(unfurl!("providers/tiktok-page.html")).unwrap();
        assert_eq!(f.id.as_deref(), Some("6718335390845095173"));
        assert_eq!((f.author.as_deref(), f.handle.as_deref()), (Some("Scout, Suki & Stella"), Some("scout2015")));
        assert_eq!((f.width, f.height, f.duration_s), (Some(576), Some(1024), Some(10)));
        assert_eq!(f.created_at.as_deref(), Some("2019-07-27T13:32:38Z"));
        let cap = f.caption.clone().unwrap();
        assert!(cap.starts_with("Scramble up ur name"), "{cap}");
        assert_eq!(title_of(Some(&cap)).as_deref(), Some("Scramble up ur name & I’ll try to guess it😍❤️"));
        assert_eq!(url::Url::parse(&f.cover_url.unwrap()).unwrap().host_str(), Some("p16-common-sign.tiktokcdn-us.com"));
        assert!(f.avatar_url.is_some());
    }

    #[test]
    fn image_hosts_are_tiktok_cdns_only() {
        assert!(image_host_allowed("p16-common-sign.tiktokcdn-us.com"));
        assert!(image_host_allowed("p19-sign.tiktokcdn.com"));
        assert!(!image_host_allowed("tiktokcdn.com.evil.example"));
        assert!(!image_host_allowed("evil.example"));
    }

    #[test]
    fn page_without_the_script_or_with_junk_gives_none() {
        assert!(parse_page("<html></html>").is_none());
        assert!(parse_page(r#"<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">{nope</script>"#).is_none());
    }

    #[test]
    fn title_drops_the_trailing_hashtag_run_only() {
        assert_eq!(title_of(Some("hello #a #b")).as_deref(), Some("hello"));
        assert_eq!(title_of(Some("#only #tags")).as_deref(), Some("#only #tags"));
        assert_eq!(title_of(Some("a #mid tag")).as_deref(), Some("a #mid tag"));
        assert_eq!(title_of(None), None);
    }
}
