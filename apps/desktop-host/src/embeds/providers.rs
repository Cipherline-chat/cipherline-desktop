//! Per-provider adapters for the unfurler, pure (unfurl/providers.ts): the YouTube link rules and
//! Medal's title / game.

use super::text::{clean_text, re};

const YT_HOSTS: &[&str] = &["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"];
const MAX_START_S: u64 = 48 * 3600;

#[derive(Debug, PartialEq, Eq)]
pub struct YouTubeRef {
    pub id: String,
    pub start: u64,
    pub short: bool,
}

fn yt_time(raw: Option<&str>) -> u64 {
    let Some(raw) = raw else { return 0 };
    let v = raw.trim().to_ascii_lowercase();
    let s: u64 = if re!(r"^\d{1,6}$").is_match(&v) {
        v.parse().unwrap_or(0)
    } else {
        let Some(m) = re!(r"^(?:(\d{1,3})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s)?$").captures(&v) else { return 0 };
        if m.get(1).is_none() && m.get(2).is_none() && m.get(3).is_none() {
            return 0;
        }
        let n = |i: usize| m.get(i).map_or(0, |x| x.as_str().parse::<u64>().unwrap_or(0));
        n(1) * 3600 + n(2) * 60 + n(3)
    };
    if s > 0 && s <= MAX_START_S {
        s
    } else {
        0
    }
}

/// The YouTube video a link names, or None (same rules as the renderer's `youtubeLink.ts`).
pub fn youtube_ref_of(raw: &str) -> Option<YouTubeRef> {
    if raw.len() > 2048 {
        return None;
    }
    let u = url::Url::parse(raw).ok()?;
    if u.scheme() != "https" && u.scheme() != "http" {
        return None;
    }
    if !u.username().is_empty() || u.password().is_some() {
        return None;
    }
    let host = u.host_str().unwrap_or("").to_ascii_lowercase();
    let segs: Vec<&str> = u.path().split('/').filter(|s| !s.is_empty()).collect();
    let query = |k: &str| u.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
    let mut id: Option<String> = None;
    let mut short = false;
    if host == "youtu.be" {
        id = segs.first().map(|s| (*s).to_owned());
    } else if YT_HOSTS.contains(&host.as_str()) {
        match segs.first().copied() {
            Some("watch") => id = query("v"),
            Some(k @ ("embed" | "shorts" | "live")) if segs.len() > 1 => {
                id = Some(segs[1].to_owned());
                short = k == "shorts";
            }
            _ => {}
        }
    }
    let id = id.filter(|i| re!(r"^[A-Za-z0-9_-]{11}$").is_match(i))?;
    let hash_t = u.fragment().and_then(|f| url::form_urlencoded::parse(f.as_bytes()).find(|(n, _)| n == "t").map(|(_, v)| v.into_owned()));
    let t = query("t").or(query("start")).or(hash_t);
    Some(YouTubeRef { id, start: yt_time(t.as_deref()), short })
}

/// Thumbnails to try for a YouTube video, best first: 1280x720 (no letterbox), then 320x180.
pub fn youtube_thumb_candidates(id: &str) -> Vec<String> {
    if !re!(r"^[A-Za-z0-9_-]{11}$").is_match(id) {
        return vec![];
    }
    vec![format!("https://i.ytimg.com/vi/{id}/hq720.jpg"), format!("https://i.ytimg.com/vi/{id}/mqdefault.jpg")]
}

/// A game slug → display name: "valorant" → "Valorant", "rocket-league" → "Rocket League".
pub fn game_from_slug(slug: &str) -> Option<String> {
    if !re!(r"(?i)^[a-z0-9-]{2,64}$").is_match(slug) {
        return None;
    }
    let name = slug
        .split('-')
        .filter(|w| !w.is_empty())
        .map(|w| {
            if w.len() <= 3 && w.bytes().any(|b| b.is_ascii_digit()) {
                w.to_ascii_uppercase()
            } else {
                let mut c = w.chars();
                c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
            }
        })
        .collect::<Vec<_>>()
        .join(" ");
    Some(clean_text(&name, 40)).filter(|s| !s.is_empty())
}

#[derive(Debug, Default, PartialEq)]
pub struct MedalFacts {
    pub title: Option<String>,
    pub game: Option<String>,
}

/// Medal's og:title is "<title> - Clipped <Game> with Medal.tv".
pub fn medal_facts(og_title: Option<&str>, page_url: &str) -> MedalFacts {
    let raw = clean_text(og_title.unwrap_or(""), 400);
    let mut title: Option<String> = None;
    let mut game: Option<String> = None;
    // The /clip/<id> page says "<title> - Clipped with Medal.tv" (no game).
    if let Some(m) = re!(r"(?i)^(.*?)\s+-\s+Clipped\s+(?:(.{1,80}?)\s+)?with\s+Medal\.tv$").captures(&raw) {
        title = Some(m[1].to_owned());
        game = m.get(2).map(|g| clean_text(g.as_str(), 40)).filter(|s| !s.is_empty());
    } else if !raw.is_empty() {
        title = Some(raw);
    }
    if game.is_none() {
        if let Ok(u) = url::Url::parse(page_url) {
            if let Some(m) = re!(r"(?i)/games/([a-z0-9-]{2,64})/").captures(u.path()) {
                game = game_from_slug(&m[1]);
            }
        }
    }
    MedalFacts { title: title.map(|t| clean_text(&t, 256)).filter(|s| !s.is_empty()), game }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn youtube_link_forms() {
        let r = youtube_ref_of("https://www.youtube.com/watch?v=jNQXAC9IVRw&t=5").unwrap();
        assert_eq!(r, YouTubeRef { id: "jNQXAC9IVRw".into(), start: 5, short: false });
        assert_eq!(youtube_ref_of("https://youtu.be/jNQXAC9IVRw?t=1m30s").unwrap().start, 90);
        assert!(youtube_ref_of("https://www.youtube.com/shorts/jNQXAC9IVRw").unwrap().short);
        assert_eq!(youtube_ref_of("https://www.youtube.com/watch?v=jNQXAC9IVRw#t=12").unwrap().start, 12);
        assert_eq!(youtube_ref_of("https://www.youtube.com/watch?v=jNQXAC9IVRw&t=999999999").unwrap().start, 0);
        for bad in ["https://www.youtube.com/watch?v=short", "https://evil.example/watch?v=jNQXAC9IVRw", "https://u:p@youtu.be/jNQXAC9IVRw", "ftp://youtu.be/jNQXAC9IVRw", "https://www.youtube.com/"] {
            assert!(youtube_ref_of(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn game_slugs_and_medal_titles() {
        assert_eq!(game_from_slug("valorant").as_deref(), Some("Valorant"));
        assert_eq!(game_from_slug("rocket-league").as_deref(), Some("Rocket League"));
        assert_eq!(game_from_slug("cs2").as_deref(), Some("CS2"));
        assert_eq!(game_from_slug("a b"), None);
        let m = medal_facts(Some("Insane 1v4 - Clipped Valorant with Medal.tv"), "https://medal.tv/clips/abcd1234");
        assert_eq!((m.title.as_deref(), m.game.as_deref()), (Some("Insane 1v4"), Some("Valorant")));
        let m = medal_facts(Some("Just a title"), "https://medal.tv/games/rocket-league/clips/abcd1234");
        assert_eq!((m.title.as_deref(), m.game.as_deref()), (Some("Just a title"), Some("Rocket League")));
        assert_eq!(medal_facts(None, "https://medal.tv/clips/abcd1234"), MedalFacts::default());
        // Medal's /clip/<id> page names no game ("... - Clipped with Medal.tv", live 2026-11-24): the boilerplate still goes.
        let m = medal_facts(Some("Playboi Carti- Rather Lie - Clipped with Medal.tv"), "https://medal.tv/clip/nTRtkRTuFjGCzGbP8");
        assert_eq!((m.title.as_deref(), m.game.as_deref()), (Some("Playboi Carti- Rather Lie"), None));
        let m = medal_facts(Some("Insane - Clipped with Medal.tv"), "https://medal.tv/games/rocket-league/clips/abcd1234");
        assert_eq!((m.title.as_deref(), m.game.as_deref()), (Some("Insane"), Some("Rocket League")));
    }
}
