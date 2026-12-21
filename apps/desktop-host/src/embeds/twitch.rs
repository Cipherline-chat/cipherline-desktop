//! Twitch clips, VODs and channels for the unfurler (unfurl/twitch.ts; pure parsing).
//!
//! Twitch has no public oEmbed; its pages are server-rendered with OpenGraph + JSON-LD for link
//! previews. The FIRST request for a URL is often answered with the generic app shell and the real
//! page a moment later (the unfurler retries once). Playback is Twitch's own player, on click.

use super::parse_page::PageMeta;
use super::provider_links::TwitchRef;
use super::text::re;

/// Twitch's generic shell instead of the page asked for (no metadata yet).
pub fn is_generic_shell(p: &PageMeta) -> bool {
    p.title.as_deref().unwrap_or("").trim().eq_ignore_ascii_case("twitch") && p.kind.as_deref().unwrap_or("website") == "website"
}

/// The page to read for a Twitch link.
pub fn page_url(r: &TwitchRef) -> String {
    match r {
        TwitchRef::Clip { slug, .. } => format!("https://clips.twitch.tv/{slug}"),
        TwitchRef::Video { id } => format!("https://www.twitch.tv/videos/{id}"),
        TwitchRef::Channel { login } => format!("https://www.twitch.tv/{login}"),
    }
}

pub fn page_host_allowed(h: &str) -> bool {
    matches!(h, "clips.twitch.tv" | "www.twitch.tv" | "twitch.tv" | "m.twitch.tv")
}
pub fn image_host_allowed(h: &str) -> bool {
    matches!(h, "static-cdn.jtvnw.net" | "clips-media-assets2.twitch.tv")
}

#[derive(Debug, Default, PartialEq)]
pub struct TwitchFacts {
    pub title: Option<String>,
    pub author: Option<String>,
    pub tag: Option<String>,
    pub duration_s: Option<u64>,
}

/// "<title> - <channel> on Twitch" → title + channel; "<channel> - Twitch" (a channel page) → channel.
pub fn facts(page: &PageMeta, r: &TwitchRef, html: &str) -> TwitchFacts {
    let raw = page.title.as_deref().unwrap_or("").trim().to_owned();
    let mut title: Option<String> = None;
    let mut author: Option<String> = None;
    if let Some(m) = re!(r"(?i)^(.*\S)\s+-\s+(.{1,40}?)\s+on Twitch$").captures(&raw) {
        title = Some(m[1].to_owned());
        author = Some(m[2].to_owned());
    } else if let Some(c) = re!(r"(?i)^(.{1,40}?)\s+-\s+Twitch$").captures(&raw) {
        author = Some(c[1].to_owned());
    } else if !raw.is_empty() && !raw.eq_ignore_ascii_case("twitch") {
        title = Some(raw);
    }
    if author.is_none() {
        match r {
            TwitchRef::Clip { channel: Some(c), .. } => author = Some(c.clone()),
            TwitchRef::Channel { login } => author = Some(login.clone()),
            _ => {}
        }
    }
    // Game: the clip description reads "Watch <ch>'s <Game> clip titled …".
    let game = re!(r"(?i)^Watch .{1,40}?'s (.{1,60}?) clip titled ").captures(page.description.as_deref().unwrap_or("")).map(|c| c[1].to_owned());
    let og = re!(r#"(?i)<meta[^>]+(?:property|name)=["']og:video:duration["'][^>]*content=["'](\d{1,6})["']|<meta[^>]+content=["'](\d{1,6})["'][^>]*(?:property|name)=["']og:video:duration["']"#).captures(html);
    let d = og.and_then(|c| c.get(1).or(c.get(2)).and_then(|x| x.as_str().parse::<f64>().ok())).or(page.duration_s).unwrap_or(0.0);
    let is_channel = matches!(r, TwitchRef::Channel { .. });
    TwitchFacts {
        title,
        author,
        tag: Some(match (game, r) {
            (Some(g), _) => g,
            (None, TwitchRef::Channel { .. }) => "Channel".into(),
            (None, TwitchRef::Video { .. }) => "VOD".into(),
            (None, TwitchRef::Clip { .. }) => "Clip".into(),
        }),
        // A channel page lists its VODs in JSON-LD: their lengths are not the channel's.
        duration_s: (!is_channel && d > 0.0 && d < 86400.0 * 2.0).then_some(d as u64),
    }
}

#[cfg(test)]
mod tests {
    use super::super::fx::unfurl;
    use super::super::parse_page::parse_page_meta;
    use super::*;

    #[test]
    fn clip_page_title_channel_game_duration_and_the_1080p_frame() {
        let html = unfurl!("providers/twitch-clip.html");
        let page = parse_page_meta(html, "https://clips.twitch.tv/x");
        assert!(!is_generic_shell(&page));
        let f = facts(&page, &TwitchRef::Clip { slug: "x".into(), channel: None }, html);
        assert_eq!(f, TwitchFacts { title: Some("smol shroud".into()), author: Some("shroud".into()), tag: Some("World of Warcraft".into()), duration_s: Some(18) });
        let img = page.image.unwrap().url;
        assert!(img.starts_with("https://static-cdn.jtvnw.net/") && img.ends_with("1920x1080.jpg"), "{img}");
    }

    #[test]
    fn vod_channel_and_the_generic_shell() {
        let vod = unfurl!("providers/twitch-vod.html");
        let f = facts(&parse_page_meta(vod, "https://www.twitch.tv/videos/1"), &TwitchRef::Video { id: "1".into() }, vod);
        assert_eq!((f.title.as_deref(), f.author.as_deref(), f.tag.as_deref()), (Some("short dungeon sesh with the boys"), Some("shroud"), Some("VOD")));
        let ch = unfurl!("providers/twitch-channel.html");
        let page = parse_page_meta(ch, "https://www.twitch.tv/shroud");
        assert_eq!(facts(&page, &TwitchRef::Channel { login: "shroud".into() }, ch), TwitchFacts { title: None, author: Some("shroud".into()), tag: Some("Channel".into()), duration_s: None });
        assert!(page.image.unwrap().url.contains("profile_image-300x300"));
        assert!(is_generic_shell(&parse_page_meta(unfurl!("providers/twitch-generic-shell.html"), "https://m.twitch.tv/clip/x")));
    }

    #[test]
    fn url_and_host_policy() {
        assert_eq!(page_url(&TwitchRef::Clip { slug: "S-1".into(), channel: Some("c".into()) }), "https://clips.twitch.tv/S-1");
        assert_eq!(page_url(&TwitchRef::Channel { login: "abc".into() }), "https://www.twitch.tv/abc");
        assert!(page_host_allowed("clips.twitch.tv") && !page_host_allowed("evil.example"));
        assert!(image_host_allowed("static-cdn.jtvnw.net") && !image_host_allowed("jtvnw.net.evil.example"));
    }
}
