//! Music facts for a music link's preview (2026-12-12): the Rust port of Electron's `unfurl/music.ts`
//! (same rules, same tests). Read by the SENDER while it builds the preview, so the facts travel inside the
//! encrypted message (packages/shared `LinkEmbedMusic`) and a reader contacts no music service before play.
//!
//! - Spotify, Deezer: the head the preview already read (`music:duration`, `music:release_date`, `music:song_count`).
//! - SoundCloud: the page's `window.__sc_hydration` JSON, its `sound` / `playlist` entry only (length, plays,
//!   likes, reposts, genre, release date, first tracks), then the waveform JSON on `wave.sndcdn.com` (exact
//!   host), reduced to 96 values 0-100. Nothing else from the page is kept (it also carries a geo guess).

use super::text::re;
use serde_json::{json, Map, Value};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MusicService {
    Spotify,
    SoundCloud,
    Deezer,
}

pub const WAVE_HOST: &str = "wave.sndcdn.com";
pub const WAVE_BARS: usize = 96;

pub fn is_soundcloud_host(h: &str) -> bool {
    matches!(h, "soundcloud.com" | "www.soundcloud.com" | "m.soundcloud.com")
}

/// The music service a page link belongs to, when it has facts worth reading.
pub fn music_service_of(href: &str) -> Option<MusicService> {
    let u = url::Url::parse(href).ok()?;
    if u.scheme() != "https" {
        return None;
    }
    let h = u.host_str()?.to_ascii_lowercase();
    let segs = u.path().split('/').filter(|s| !s.is_empty()).count();
    match h.as_str() {
        "open.spotify.com" => Some(MusicService::Spotify),
        "deezer.com" | "www.deezer.com" => Some(MusicService::Deezer),
        h if is_soundcloud_host(h) && segs >= 2 => Some(MusicService::SoundCloud),
        _ => None,
    }
}

fn meta_content(html: &str, name: &str) -> Option<String> {
    let tags = re!(r#"(?is)<meta\s[^>]*>"#);
    let name_re = re!(r#"(?i)\b(?:name|property)\s*=\s*["']([^"']*)["']"#);
    let content_re = re!(r#"(?i)\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')"#);
    for t in tags.find_iter(html) {
        let tag = t.as_str();
        if name_re.captures(tag).is_some_and(|c| c[1].eq_ignore_ascii_case(name)) {
            let c = content_re.captures(tag)?;
            return c.get(1).or(c.get(2)).map(|m| m.as_str().to_owned());
        }
    }
    None
}

fn int_of(v: &Value, lo: i64, hi: i64) -> Option<i64> {
    let n = match v {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64))?,
        Value::String(s) if !s.trim().is_empty() && s.trim().len() <= 13 && s.trim().bytes().all(|b| b.is_ascii_digit()) => s.trim().parse().ok()?,
        _ => return None,
    };
    (lo..=hi).contains(&n).then_some(n)
}

fn day(v: Option<&str>) -> Option<String> {
    let c = re!(r"^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?").captures(v?)?;
    if &c[1] < "1900" {
        return None;
    }
    Some([c.get(1), c.get(2), c.get(3)].iter().flatten().map(|m| m.as_str()).collect::<Vec<_>>().join("-"))
}

fn words(v: &Value, max: usize) -> Option<String> {
    let s = v.as_str()?;
    let t: String = s
        .chars()
        .map(|ch| {
            let c = ch as u32;
            if c < 0x20 || c == 0x7f || (0x202a..=0x202e).contains(&c) || (0x2066..=0x2069).contains(&c) { ' ' } else { ch }
        })
        .collect();
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    (!t.is_empty()).then(|| t.chars().take(max).collect())
}

fn put(m: &mut Map<String, Value>, k: &str, v: Option<impl Into<Value>>) {
    if let Some(v) = v {
        m.insert(k.to_owned(), v.into());
    }
}

/// Spotify / Deezer: the `music:*` tags of the head.
pub fn music_facts_from_head(html: &str) -> Option<Value> {
    let mut m = Map::new();
    put(&mut m, "duration_s", meta_content(html, "music:duration").and_then(|s| int_of(&json!(s), 1, 100 * 3600)));
    put(&mut m, "released", day(meta_content(html, "music:release_date").as_deref()));
    put(&mut m, "tracks", meta_content(html, "music:song_count").and_then(|s| int_of(&json!(s), 1, 10000)));
    (!m.is_empty()).then_some(Value::Object(m))
}

/// SoundCloud: the `sound` / `playlist` entry of the page's hydration JSON, and the waveform address to read next.
pub fn soundcloud_facts(html: &str) -> Option<(Value, Option<String>)> {
    let at = html.find("window.__sc_hydration")?;
    let start = at + html[at..].find('[')?;
    let end = start + html[start..].find("</script>")?;
    if end - start > 2_000_000 {
        return None;
    }
    let body = html[start..end].trim_end().trim_end_matches(';');
    let arr: Value = serde_json::from_str(body).ok()?;
    let entry = arr.as_array()?.iter().find(|h| matches!(h.get("hydratable").and_then(Value::as_str), Some("sound" | "playlist")))?;
    let playlist = entry["hydratable"] == "playlist";
    let d = entry.get("data")?.as_object()?;
    let g = |k: &str| d.get(k).unwrap_or(&Value::Null);
    let ms = |v: &Value| int_of(v, 1000, 100 * 3600 * 1000).map(|ms| (ms as f64 / 1000.0).round() as i64);
    let mut m = Map::new();
    put(&mut m, "duration_s", ms(if g("full_duration").is_null() { g("duration") } else { g("full_duration") }));
    if !playlist {
        put(&mut m, "plays", int_of(g("playback_count"), 0, 1_000_000_000_000));
    }
    put(&mut m, "likes", int_of(g("likes_count"), 0, 1_000_000_000_000));
    put(&mut m, "reposts", int_of(g("reposts_count"), 0, 1_000_000_000_000));
    put(&mut m, "genre", words(g("genre"), 40));
    put(&mut m, "released", day(g("release_date").as_str()).or_else(|| day(g("display_date").as_str())));
    if playlist {
        put(&mut m, "tracks", int_of(g("track_count"), 1, 10000));
        if let Some(tracks) = g("tracks").as_array() {
            let list: Vec<Value> = tracks
                .iter()
                .take(5)
                .filter_map(|t| {
                    let title = words(t.get("title")?, 120)?;
                    let d = ms(if t.get("full_duration").is_some_and(|v| !v.is_null()) { &t["full_duration"] } else { t.get("duration").unwrap_or(&Value::Null) });
                    Some(match d {
                        Some(d) => json!({ "title": title, "duration_s": d }),
                        None => json!({ "title": title }),
                    })
                })
                .collect();
            if !list.is_empty() {
                m.insert("list".into(), Value::Array(list));
            }
        }
    }
    let wave = if playlist {
        None
    } else {
        g("waveform_url").as_str().and_then(|w| url::Url::parse(w).ok()).filter(|w| {
            w.scheme() == "https" && w.host_str() == Some(WAVE_HOST) && w.query().is_none() && re!(r"^/[A-Za-z0-9_-]{4,64}_m\.json$").is_match(w.path())
        })
    };
    // `Url::parse` resolves dot segments, so re-check the address as written.
    let wave = wave.filter(|w| g("waveform_url").as_str() == Some(w.as_str())).map(|w| w.to_string());
    (!m.is_empty() || wave.is_some()).then(|| (Value::Object(m), wave))
}

/// SoundCloud's waveform JSON (`{width, height, samples}`) -> WAVE_BARS values 0-100 (each the mean of its slice).
pub fn wave_from_json(text: &str) -> Option<Vec<i64>> {
    let j: Value = serde_json::from_str(text).ok()?;
    let height = int_of(&j["height"], 1, 10000)? as f64;
    let s = j["samples"].as_array()?;
    if s.len() < WAVE_BARS || s.len() > 100_000 {
        return None;
    }
    let s: Vec<f64> = s.iter().map(Value::as_f64).collect::<Option<_>>()?;
    Some(
        (0..WAVE_BARS)
            .map(|i| {
                let (a, b) = (i * s.len() / WAVE_BARS, (i + 1) * s.len() / WAVE_BARS);
                let mean = s[a..b].iter().sum::<f64>() / (b - a) as f64;
                ((mean / height * 100.0).round() as i64).clamp(0, 100)
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sc_page(entry: Value) -> String {
        let arr = json!([{ "hydratable": "geoip", "data": { "country_code": "XX", "city": "Nowhere" } }, entry]);
        format!("<html><body><script>window.__sc_hydration = {arr};</script></body></html>")
    }

    #[test]
    fn knows_which_links_have_facts() {
        assert_eq!(music_service_of("https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8"), Some(MusicService::Spotify));
        assert_eq!(music_service_of("https://www.deezer.com/track/3135556"), Some(MusicService::Deezer));
        assert_eq!(music_service_of("https://soundcloud.com/forss/flickermood"), Some(MusicService::SoundCloud));
        assert_eq!(music_service_of("https://soundcloud.com/forss"), None);
        assert_eq!(music_service_of("http://open.spotify.com/track/x"), None);
        assert_eq!(music_service_of("https://example.com/track"), None);
    }

    #[test]
    fn reads_spotify_music_tags() {
        let head = r#"<meta property="og:title" content="Never Gonna Give You Up"/><meta name="music:duration" content="214"/>
            <meta name="music:release_date" content="1987-11-16"/><meta name="music:album:track" content="1"/>"#;
        assert_eq!(music_facts_from_head(head), Some(json!({ "duration_s": 214, "released": "1987-11-16" })));
        assert_eq!(music_facts_from_head(r#"<meta name="music:song_count" content="10"><meta name="music:release_date" content="2002">"#), Some(json!({ "tracks": 10, "released": "2002" })));
        assert_eq!(music_facts_from_head(r#"<meta name="music:duration" content="-3">"#), None);
        assert_eq!(music_facts_from_head(r#"<meta name="music:duration" content="1e9">"#), None);
    }

    #[test]
    fn reads_a_soundcloud_track_and_nothing_else() {
        let (m, w) = soundcloud_facts(&sc_page(json!({ "hydratable": "sound", "data": {
            "duration": 213886, "full_duration": 213886, "playback_count": 977316, "likes_count": 2626, "reposts_count": 414,
            "genre": "Electronic", "release_date": "2003-06-02T00:00:00Z", "display_date": "2007-09-22T14:45:46Z",
            "waveform_url": "https://wave.sndcdn.com/cWHNerOLlkUq_m.json", "title": "Flickermood", "user_id": 1 } })))
        .unwrap();
        assert_eq!(m, json!({ "duration_s": 214, "plays": 977316, "likes": 2626, "reposts": 414, "genre": "Electronic", "released": "2003-06-02" }));
        assert_eq!(w.as_deref(), Some("https://wave.sndcdn.com/cWHNerOLlkUq_m.json"));
        assert!(!m.to_string().contains("Nowhere"));
    }

    #[test]
    fn reads_a_soundcloud_playlist() {
        let tracks: Vec<Value> = (0..7).map(|i| json!({ "title": format!("Track {}", i + 1), "duration": 200000 + i * 1000 })).collect();
        let (m, w) = soundcloud_facts(&sc_page(json!({ "hydratable": "playlist", "data": { "duration": 2384498, "track_count": 10, "likes_count": 3084, "reposts_count": 553, "genre": "Electronic", "release_date": "2012-06-12T00:00:00Z", "tracks": tracks } }))).unwrap();
        assert_eq!(m["tracks"], 10);
        assert_eq!(m["duration_s"], 2384);
        assert_eq!(m["list"].as_array().unwrap().len(), 5);
        assert_eq!(m["list"][0], json!({ "title": "Track 1", "duration_s": 200 }));
        assert!(m.get("plays").is_none() && w.is_none());
    }

    #[test]
    fn waveform_only_from_soundclouds_host() {
        let at = |u: &str| soundcloud_facts(&sc_page(json!({ "hydratable": "sound", "data": { "duration": 5000, "waveform_url": u } }))).and_then(|x| x.1);
        assert_eq!(at("https://wave.sndcdn.com/abcdEF12_m.json").as_deref(), Some("https://wave.sndcdn.com/abcdEF12_m.json"));
        assert_eq!(at("https://evil.example/abcd_m.json"), None);
        assert_eq!(at("http://wave.sndcdn.com/abcd_m.json"), None);
        assert_eq!(at("https://wave.sndcdn.com/../x_m.json?y=1"), None);
    }

    #[test]
    fn cleans_words_and_refuses_pages_without_data() {
        let (m, _) = soundcloud_facts(&sc_page(json!({ "hydratable": "sound", "data": { "genre": "Deep\u{202e} House\n", "duration": 9000 } }))).unwrap();
        assert_eq!(m["genre"], "Deep House");
        assert!(soundcloud_facts("<html>no data</html>").is_none());
        assert!(soundcloud_facts("<script>window.__sc_hydration = [oops</script>").is_none());
    }

    #[test]
    fn reduces_a_waveform() {
        let samples: Vec<i64> = (0..1800).map(|i| if i < 900 { 140 } else { 70 }).collect();
        let w = wave_from_json(&json!({ "width": 1800, "height": 140, "samples": samples }).to_string()).unwrap();
        assert_eq!(w.len(), WAVE_BARS);
        assert_eq!((w[0], w[WAVE_BARS - 1]), (100, 50));
        assert!(wave_from_json(r#"{"height":140,"samples":[1,2]}"#).is_none());
        assert!(wave_from_json(&json!({ "height": 140, "samples": vec!["x"; 200] }).to_string()).is_none());
        assert!(wave_from_json("nope").is_none());
    }
}
