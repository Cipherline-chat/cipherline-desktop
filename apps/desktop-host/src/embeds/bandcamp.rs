//! `embed:bandcamp-player` (Electron `media-embed/bandcamp.ts`, music embeds 2026-12-08).
//!
//! Bandcamp's player needs the album's / track's numeric id, which a Bandcamp link does not carry. The page names
//! it in its player meta tags (`og:video` / `twitter:player` = `https://bandcamp.com/EmbeddedPlayer/v=2/track=…/`).
//! The host reads it ON PLAY only (the viewer pressed play on a Bandcamp card), from `<artist>.bandcamp.com` only
//! (every hop), and hands the page two checked values, never the page. The renderer builds the player URL itself.

use super::fetch::{fetch_text_pinned_ex, Net, TextExtra, TextFetchOptions, Ua};
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::Duration;

const PAGE_TIMEOUT: Duration = Duration::from_millis(6000);
const PAGE_MAX_BYTES: usize = 768 * 1024;
pub const CACHE_TTL_MS: u64 = 60 * 60_000;
const CACHE_MAX: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlayerId {
    pub kind: &'static str,
    pub id: String,
}

fn label_ok(l: &str) -> bool {
    let b = l.as_bytes();
    !b.is_empty() && b.len() <= 63 && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit()) && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

/// `https://<artist>.bandcamp.com/<album|track>/<slug>` → its canonical URL, or None.
pub fn page_url(raw: &Value) -> Option<String> {
    let raw = raw.as_str()?;
    if raw.len() > 2048 {
        return None;
    }
    let u = url::Url::parse(raw).ok()?;
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || u.port().is_some() {
        return None;
    }
    let host = u.host_str()?.to_ascii_lowercase();
    let artist = host.strip_suffix(".bandcamp.com")?;
    if !label_ok(artist) || ["www", "daily", "blog"].contains(&artist) {
        return None;
    }
    let segs: Vec<&str> = u.path().split('/').filter(|s| !s.is_empty()).collect();
    if segs.len() != 2 || !["track", "album"].contains(&segs[0]) {
        return None;
    }
    let slug = segs[1];
    if slug.is_empty() || slug.len() > 200 || !slug.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-') {
        return None;
    }
    Some(format!("https://{artist}.bandcamp.com/{}/{}", segs[0], slug.to_ascii_lowercase()))
}

/// The player id a Bandcamp page names, from its meta tags only (og:video, og:video:secure_url, og:video:url,
/// twitter:player); the kind must be the page's own. None otherwise.
pub fn parse_player_id(html: &str, page_kind: &str) -> Option<PlayerId> {
    let mut end = html.len().min(256 * 1024);
    while !html.is_char_boundary(end) {
        end -= 1;
    }
    let head = &html[..end];
    let meta = regex::Regex::new(r"(?i)<meta\b[^>]{0,600}>").unwrap();
    let named = regex::Regex::new(r#"(?i)(?:property|name)\s*=\s*["'](?:og:video(?::secure_url|:url)?|twitter:player)["']"#).unwrap();
    let content = regex::Regex::new(r#"(?i)content\s*=\s*["']([^"']{1,600})["']"#).unwrap();
    let player = regex::Regex::new(r"^https://bandcamp\.com/EmbeddedPlayer/(?:v=2/)?(album|track)=(\d{1,15})/").unwrap();
    for tag in meta.find_iter(head).map(|m| m.as_str()) {
        if !named.is_match(tag) {
            continue;
        }
        let Some(c) = content.captures(tag).and_then(|c| c.get(1)) else { continue };
        if let Some(m) = player.captures(c.as_str()) {
            let kind = if &m[1] == "track" { "track" } else { "album" };
            if kind == page_kind {
                return Some(PlayerId { kind, id: m[2].to_owned() });
            }
        }
    }
    None
}

/// Resolved ids, newest last: (canonical page, when, id). Misses are not cached (a transient failure retries).
#[derive(Default)]
pub struct Cache(Mutex<Vec<(String, u64, PlayerId)>>);

pub fn resolve(net: &Net, cache: &Cache, now: u64, raw: &Value) -> Value {
    let Some(page) = page_url(raw) else { return Value::Null };
    if let Some((_, _, hit)) = cache.0.lock().unwrap().iter().find(|(k, at, _)| *k == page && now.saturating_sub(*at) < CACHE_TTL_MS) {
        return json!({ "kind": hit.kind, "id": hit.id });
    }
    let kind = if page.contains(".bandcamp.com/track/") { "track" } else { "album" };
    let host = url::Url::parse(&page).ok().and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_default();
    // The artist's own subdomain only, on every hop (a custom-domain page is not read).
    let allowed = move |h: &str| h.eq_ignore_ascii_case(&host);
    let read = fetch_text_pinned_ex(
        net,
        &page,
        &TextFetchOptions { accept: "text/html", allowed_types: &["text/html"], max_bytes: PAGE_MAX_BYTES, timeout: PAGE_TIMEOUT, max_redirects: 2, truncate: true, host_allowed: Some(&allowed) },
        &TextExtra { ua: Ua::Preview, html_head: true, stop_at: None },
    );
    let Ok(read) = read else { return Value::Null };
    let Some(id) = parse_player_id(&read.text, kind) else { return Value::Null };
    let mut c = cache.0.lock().unwrap();
    c.retain(|(k, _, _)| *k != page);
    if c.len() >= CACHE_MAX {
        c.remove(0);
    }
    c.push((page, now, id.clone()));
    json!({ "kind": id.kind, "id": id.id })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_urls_are_artist_subdomain_album_or_track_only() {
        assert_eq!(page_url(&json!("https://Artist-1.bandcamp.com/track/Some-Song?from=x")).as_deref(), Some("https://artist-1.bandcamp.com/track/some-song"));
        assert_eq!(page_url(&json!("https://a.bandcamp.com/album/b")).as_deref(), Some("https://a.bandcamp.com/album/b"));
        for bad in [
            json!("http://a.bandcamp.com/track/b"),
            json!("https://www.bandcamp.com/track/b"),
            json!("https://daily.bandcamp.com/track/b"),
            json!("https://a.bandcamp.com/track/b/extra"),
            json!("https://a.bandcamp.com/merch/b"),
            json!("https://a.bandcamp.com:8443/track/b"),
            json!("https://u:p@a.bandcamp.com/track/b"),
            json!("https://a.bandcamp.com.evil.example/track/b"),
            json!("https://a.b.bandcamp.com/track/b"),
            json!("https://a.bandcamp.com/track/b_c"),
            json!(5),
            Value::Null,
        ] {
            assert_eq!(page_url(&bad), None, "{bad}");
        }
    }

    #[test]
    fn reads_the_player_id_from_the_electron_fixture() {
        let html = super::super::fx::clip!("bandcamp-track-head.html");
        let id = parse_player_id(html, "track").expect("track id");
        assert_eq!(id.kind, "track");
        assert!(id.id.chars().all(|c| c.is_ascii_digit()));
        // The kind must be the page's own.
        assert_eq!(parse_player_id(html, "album"), None);
        assert_eq!(parse_player_id(r#"<meta property="og:video" content="https://evil.example/EmbeddedPlayer/track=1/">"#, "track"), None);
        assert_eq!(
            parse_player_id(r#"<meta name="twitter:player" content="https://bandcamp.com/EmbeddedPlayer/v=2/album=42/size=large/">"#, "album"),
            Some(PlayerId { kind: "album", id: "42".into() })
        );
    }
}
