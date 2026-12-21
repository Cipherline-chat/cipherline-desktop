//! YouTube's public oEmbed endpoint (media-embed/youtube-oembed.ts): the title and channel shown on
//! the click-to-play facade. The renderer sends only a video id; the URL is built HERE from that id.

use super::fetch::{fetch_text_pinned, Net, TextFetchOptions};
use super::text::{clean_text, re};
use serde_json::Value;
use std::time::Duration;

pub fn is_youtube_id(id: &str) -> bool {
    re!(r"^[A-Za-z0-9_-]{11}$").is_match(id)
}

pub fn oembed_url(id: &str) -> Option<String> {
    if !is_youtube_id(id) {
        return None;
    }
    let watch = format!("https://www.youtube.com/watch?v={id}");
    Some(format!("https://www.youtube.com/oembed?url={}&format=json", urlencoding(&watch)))
}

/// `encodeURIComponent`: everything except `A-Za-z0-9 - _ . ! ~ * ' ( )` is percent-encoded.
pub fn urlencoding(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

#[derive(Debug, PartialEq)]
pub struct YouTubeMeta {
    pub title: String,
    pub author: String,
}

/// The oEmbed JSON → title/channel, or None when it carries no usable title.
pub fn parse_oembed(body: &str) -> Option<YouTubeMeta> {
    let j: Value = serde_json::from_str(body).ok()?;
    let o = j.as_object()?;
    let title = clean_text(o.get("title").and_then(Value::as_str).unwrap_or(""), 200);
    if title.is_empty() {
        return None;
    }
    Some(YouTubeMeta { title, author: clean_text(o.get("author_name").and_then(Value::as_str).unwrap_or(""), 200) })
}

/// The title and channel for a video id (media-embed/ipc.ts `youTubeMetaFor`). The URL is built from
/// the id alone, so the page cannot point this fetch anywhere else.
pub fn meta_for(net: &Net, id: &str) -> Option<YouTubeMeta> {
    let url = oembed_url(id)?;
    let r = fetch_text_pinned(
        net,
        &url,
        &TextFetchOptions { accept: "application/json", allowed_types: &["application/json", "text/json"], max_bytes: 64 * 1024, timeout: Duration::from_secs(4), max_redirects: 2, truncate: false, host_allowed: Some(&|h: &str| h == "www.youtube.com" || h == "youtube.com") },
    )
    .ok()?;
    parse_oembed(&r.text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn id_validation_and_url_built_from_the_id_only() {
        assert!(is_youtube_id("jNQXAC9IVRw"));
        for bad in ["", "short", "jNQXAC9IVRw1", "jNQXAC9IVR!", "../../etc/pas"] {
            assert!(!is_youtube_id(bad), "{bad}");
            assert!(oembed_url(bad).is_none());
        }
        assert_eq!(
            oembed_url("jNQXAC9IVRw").unwrap(),
            "https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DjNQXAC9IVRw&format=json"
        );
    }

    #[test]
    fn oembed_fixture() {
        let m = parse_oembed(super::super::fx::unfurl!("youtube-oembed.json")).unwrap();
        assert_eq!(m, YouTubeMeta { title: "Me at the zoo".into(), author: "jawed".into() });
        assert!(parse_oembed("{}").is_none());
        assert!(parse_oembed("nope").is_none());
        assert!(parse_oembed("[1]").is_none());
        assert!(parse_oembed(r#"{"title":"  \u0007 "}"#).is_none());
    }
}
