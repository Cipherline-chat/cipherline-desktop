//! Links to the phase-4 providers (unfurl/provider-links.ts): Twitch, X / Twitter, TikTok, Reddit.
//! Pure; never fetches. The renderer's copy is the one that matters for safety (a READER derives
//! the player id from the visible link itself); this copy decides what the unfurler will visit.

use super::text::{host_lc, parse_https, re};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TwitchRef {
    Clip { slug: String, channel: Option<String> },
    Video { id: String },
    Channel { login: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XStatusRef {
    pub id: String,
    pub handle: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TikTokRef {
    pub id: Option<String>,
    pub handle: Option<String>,
    pub short: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RedditRef {
    pub id: Option<String>,
    pub sub: Option<String>,
    pub share: Option<String>,
}

const TWITCH_HOSTS: &[&str] = &["twitch.tv", "www.twitch.tv", "m.twitch.tv", "go.twitch.tv"];
/// First path segments on twitch.tv that are app pages, never a channel.
const TWITCH_RESERVED: &[&str] = &[
    "directory", "videos", "settings", "p", "downloads", "jobs", "search", "login", "signup", "subscriptions", "inventory", "wallet", "drops", "friends", "messages", "payments", "prime", "turbo", "store", "team", "u", "moderator", "popout", "embed", "broadcast", "user", "privacy", "legal", "clip", "clips", "creatorcamp", "following", "collections", "bits", "partner", "redeem", "activate", "products", "event", "events", "about", "security", "dashboard", "manager", "help", "logout", "passport-callback", "twitchcon",
];

fn segs(u: &url::Url) -> Vec<String> {
    u.path().split('/').filter(|s| !s.is_empty()).map(str::to_owned).collect()
}

fn slug_ok(s: &str) -> bool {
    re!(r"^[A-Za-z0-9_-]{3,100}$").is_match(s)
}
fn login_ok(s: &str) -> bool {
    re!(r"^[A-Za-z0-9_]{1,25}$").is_match(s)
}
fn digits(s: &str, min: usize, max: usize) -> bool {
    s.len() >= min && s.len() <= max && s.bytes().all(|b| b.is_ascii_digit())
}

/// A Twitch clip, VOD or channel link, or None.
pub fn twitch_ref_of(raw: &str) -> Option<TwitchRef> {
    let u = parse_https(raw)?;
    let host = host_lc(&u);
    let s = segs(&u);
    let s0 = s.first().map(String::as_str).unwrap_or("");
    let reserved = |x: &str| TWITCH_RESERVED.contains(&x.to_ascii_lowercase().as_str());
    if host == "clips.twitch.tv" {
        if s.len() != 1 || s0 == "embed" || !slug_ok(s0) {
            return None;
        }
        return Some(TwitchRef::Clip { slug: s0.to_owned(), channel: None });
    }
    if !TWITCH_HOSTS.contains(&host.as_str()) {
        return None;
    }
    if s0 == "videos" && s.len() == 2 && digits(&s[1], 1, 15) {
        return Some(TwitchRef::Video { id: s[1].clone() });
    }
    if s0 == "clip" && s.len() == 2 && slug_ok(&s[1]) {
        return Some(TwitchRef::Clip { slug: s[1].clone(), channel: None });
    }
    if s.len() == 3 && s[1] == "clip" && login_ok(&s[0]) && slug_ok(&s[2]) && !reserved(&s[0]) {
        return Some(TwitchRef::Clip { slug: s[2].clone(), channel: Some(s[0].to_ascii_lowercase()) });
    }
    if s.len() == 3 && s[1] == "v" && digits(&s[2], 1, 15) {
        return Some(TwitchRef::Video { id: s[2].clone() });
    }
    if s.len() == 1 && login_ok(s0) && !reserved(s0) {
        return Some(TwitchRef::Channel { login: s0.to_ascii_lowercase() });
    }
    None
}

/// The `player.id` a Twitch link gets.
pub fn twitch_player_id(r: &TwitchRef) -> String {
    match r {
        TwitchRef::Clip { slug, .. } => format!("clip:{slug}"),
        TwitchRef::Video { id } => format!("video:{id}"),
        TwitchRef::Channel { login } => format!("channel:{login}"),
    }
}

/// Only X's own hosts: a mirror (fxtwitter, vxtwitter…) is a different site the reader would open.
const X_HOSTS: &[&str] = &["x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"];

/// An X / Twitter status (tweet) link, or None.
pub fn x_status_ref_of(raw: &str) -> Option<XStatusRef> {
    let u = parse_https(raw)?;
    if !X_HOSTS.contains(&host_lc(&u).as_str()) {
        return None;
    }
    let s = segs(&u);
    let g = |i: usize| s.get(i).map(String::as_str);
    if g(0) == Some("i") && (g(1) == Some("status") || (g(1) == Some("web") && g(2) == Some("status"))) {
        let id = if g(1) == Some("status") { g(2) } else { g(3) };
        return id.filter(|i| digits(i, 1, 20)).map(|i| XStatusRef { id: i.to_owned(), handle: None });
    }
    if s.len() >= 3 && matches!(g(1), Some("status" | "statuses")) && re!(r"^[A-Za-z0-9_]{1,15}$").is_match(&s[0]) && digits(&s[2], 1, 20) {
        let rest = &s[3..];
        if !rest.is_empty() && !(rest.len() == 2 && (rest[0] == "photo" || rest[0] == "video") && re!(r"^[1-4]$").is_match(&rest[1])) {
            return None;
        }
        return Some(XStatusRef { id: s[2].clone(), handle: Some(s[0].clone()) });
    }
    None
}

/// A TikTok video link (id known), or a short share link (id only after its redirect), or None.
pub fn tiktok_ref_of(raw: &str) -> Option<TikTokRef> {
    let u = parse_https(raw)?;
    let host = host_lc(&u);
    let s = segs(&u);
    let short_code = |x: &str| re!(r"^[A-Za-z0-9]{5,16}$").is_match(x);
    let short = Some(TikTokRef { id: None, handle: None, short: true });
    if host == "vm.tiktok.com" || host == "vt.tiktok.com" {
        return if s.len() == 1 && short_code(&s[0]) { short } else { None };
    }
    if !matches!(host.as_str(), "tiktok.com" | "www.tiktok.com" | "m.tiktok.com") {
        return None;
    }
    if s.first().map(String::as_str) == Some("t") && s.len() == 2 && short_code(&s[1]) {
        return short;
    }
    if s.len() == 3 && re!(r"^@[A-Za-z0-9_.]{1,30}$").is_match(&s[0]) && s[1] == "video" && digits(&s[2], 10, 25) {
        return Some(TikTokRef { id: Some(s[2].clone()), handle: Some(s[0][1..].to_owned()), short: false });
    }
    if s.len() == 3 && s[0] == "embed" && s[1] == "v2" && digits(&s[2], 10, 25) {
        return Some(TikTokRef { id: Some(s[2].clone()), handle: None, short: false });
    }
    if s.len() == 2 && s[0] == "v" {
        if let Some(id) = s[1].strip_suffix(".html").filter(|i| digits(i, 10, 25)) {
            return Some(TikTokRef { id: Some(id.to_owned()), handle: None, short: false });
        }
    }
    None
}

const REDDIT_HOSTS: &[&str] = &["reddit.com", "www.reddit.com", "old.reddit.com", "new.reddit.com", "np.reddit.com", "m.reddit.com", "sh.reddit.com"];

fn post_id_ok(s: &str) -> bool {
    re!(r"(?i)^[a-z0-9]{4,10}$").is_match(s)
}

/// A Reddit post link (or a /s/ share link, whose post is known only after its redirect), or None.
pub fn reddit_ref_of(raw: &str) -> Option<RedditRef> {
    let u = parse_https(raw)?;
    let host = host_lc(&u);
    let s = segs(&u);
    let g = |i: usize| s.get(i).map(String::as_str);
    if host == "redd.it" {
        return (s.len() == 1 && post_id_ok(&s[0])).then(|| RedditRef { id: Some(s[0].to_ascii_lowercase()), sub: None, share: None });
    }
    if !REDDIT_HOSTS.contains(&host.as_str()) {
        return None;
    }
    if g(0) == Some("comments") && g(1).is_some_and(post_id_ok) && s.len() <= 3 {
        return Some(RedditRef { id: Some(s[1].to_ascii_lowercase()), sub: None, share: None });
    }
    if g(0) == Some("r") && g(1).is_some_and(|x| re!(r"^[A-Za-z0-9_]{2,21}$").is_match(x)) {
        if g(2) == Some("comments") && g(3).is_some_and(post_id_ok) && s.len() <= 5 {
            return Some(RedditRef { id: Some(s[3].to_ascii_lowercase()), sub: Some(s[1].clone()), share: None });
        }
        if g(2) == Some("s") && s.len() == 4 && re!(r"^[A-Za-z0-9]{6,16}$").is_match(&s[3]) {
            return Some(RedditRef { id: None, sub: Some(s[1].clone()), share: Some(s[3].clone()) });
        }
    }
    None
}

/// The canonical post URL Reddit's endpoints are asked about.
pub fn reddit_canonical_url(r: &RedditRef) -> Option<String> {
    let id = r.id.as_ref()?;
    Some(match &r.sub {
        Some(s) => format!("https://www.reddit.com/r/{s}/comments/{id}/"),
        None => format!("https://www.reddit.com/comments/{id}/"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tw_clip(slug: &str, ch: Option<&str>) -> Option<TwitchRef> {
        Some(TwitchRef::Clip { slug: slug.into(), channel: ch.map(Into::into) })
    }

    #[test]
    fn twitch_clips_vods_channels_and_app_pages() {
        assert_eq!(twitch_ref_of("https://clips.twitch.tv/DifficultBumblingHornetPeteZaroll-kszkMZEotS107MhR"), tw_clip("DifficultBumblingHornetPeteZaroll-kszkMZEotS107MhR", None));
        assert_eq!(twitch_ref_of("https://www.twitch.tv/shroud/clip/AbcDef-123"), tw_clip("AbcDef-123", Some("shroud")));
        assert_eq!(twitch_ref_of("https://m.twitch.tv/clip/AbcDef-123"), tw_clip("AbcDef-123", None));
        assert_eq!(twitch_ref_of("https://www.twitch.tv/videos/2931745878"), Some(TwitchRef::Video { id: "2931745878".into() }));
        assert_eq!(twitch_ref_of("https://twitch.tv/Shroud"), Some(TwitchRef::Channel { login: "shroud".into() }));
        for u in ["https://www.twitch.tv/directory", "https://www.twitch.tv/settings", "https://clips.twitch.tv/embed", "http://www.twitch.tv/shroud", "https://evil.twitch.tv.example/shroud", "https://www.twitch.tv/", "https://www.twitch.tv/a/b/c/d"] {
            assert_eq!(twitch_ref_of(u), None, "{u}");
        }
        assert_eq!(twitch_player_id(&TwitchRef::Clip { slug: "X-y".into(), channel: None }), "clip:X-y");
        assert_eq!(twitch_player_id(&TwitchRef::Video { id: "9".into() }), "video:9");
        assert_eq!(twitch_player_id(&TwitchRef::Channel { login: "abc".into() }), "channel:abc");
    }

    #[test]
    fn x_status_links_on_x_hosts_only() {
        let r = |id: &str, h: Option<&str>| Some(XStatusRef { id: id.into(), handle: h.map(Into::into) });
        assert_eq!(x_status_ref_of("https://x.com/elonmusk/status/1585341984679469056"), r("1585341984679469056", Some("elonmusk")));
        assert_eq!(x_status_ref_of("https://twitter.com/jack/status/20/photo/1"), r("20", Some("jack")));
        assert_eq!(x_status_ref_of("https://mobile.twitter.com/i/web/status/20"), r("20", None));
        for u in ["https://fxtwitter.com/jack/status/20", "https://vxtwitter.com/jack/status/20", "https://x.com/jack", "https://x.com/jack/status/abc", "https://x.com/jack/status/20/likes", "https://x.com.evil.example/jack/status/20", "https://user:pw@x.com/jack/status/20"] {
            assert_eq!(x_status_ref_of(u), None, "{u}");
        }
    }

    #[test]
    fn tiktok_video_links_carry_the_id_short_links_do_not() {
        let t = |id: Option<&str>, h: Option<&str>, short| Some(TikTokRef { id: id.map(Into::into), handle: h.map(Into::into), short });
        assert_eq!(tiktok_ref_of("https://www.tiktok.com/@scout2015/video/6718335390845095173"), t(Some("6718335390845095173"), Some("scout2015"), false));
        assert_eq!(tiktok_ref_of("https://vm.tiktok.com/ZMabcdEF/"), t(None, None, true));
        assert_eq!(tiktok_ref_of("https://www.tiktok.com/t/ZTabc123/"), t(None, None, true));
        assert_eq!(tiktok_ref_of("https://www.tiktok.com/embed/v2/6718335390845095173"), t(Some("6718335390845095173"), None, false));
        assert_eq!(tiktok_ref_of("https://www.tiktok.com/@scout2015"), None);
        assert_eq!(tiktok_ref_of("https://www.tiktok.com/@x/photo/6718335390845095173"), None);
    }

    #[test]
    fn reddit_posts_redd_it_share_links() {
        let r = |id: Option<&str>, s: Option<&str>, sh: Option<&str>| Some(RedditRef { id: id.map(Into::into), sub: s.map(Into::into), share: sh.map(Into::into) });
        assert_eq!(reddit_ref_of("https://www.reddit.com/r/aww/comments/90bu6w/heat_index/"), r(Some("90bu6w"), Some("aww"), None));
        assert_eq!(reddit_ref_of("https://old.reddit.com/comments/90bu6w"), r(Some("90bu6w"), None, None));
        assert_eq!(reddit_ref_of("https://redd.it/90bu6w"), r(Some("90bu6w"), None, None));
        assert_eq!(reddit_ref_of("https://www.reddit.com/r/aww/s/AbCdEf1234"), r(None, Some("aww"), Some("AbCdEf1234")));
        assert_eq!(reddit_ref_of("https://www.reddit.com/r/aww/"), None);
        assert_eq!(reddit_ref_of("https://www.reddit.com/user/x/"), None);
        assert_eq!(reddit_canonical_url(&RedditRef { id: Some("90bu6w".into()), sub: Some("aww".into()), share: None }).as_deref(), Some("https://www.reddit.com/r/aww/comments/90bu6w/"));
    }

    /// The same rows the Electron parity test runs (main and renderer must agree on each one);
    /// here: every non-provider row is refused by all four parsers.
    #[test]
    fn rows_of_the_electron_parity_table() {
        for u in ["not a url", "https://user:pw@x.com/jack/status/20", "http://www.twitch.tv/shroud"] {
            assert!(twitch_ref_of(u).is_none() && x_status_ref_of(u).is_none() && tiktok_ref_of(u).is_none() && reddit_ref_of(u).is_none(), "{u}");
        }
    }
}
