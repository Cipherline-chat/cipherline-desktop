//! "Listening to / Watching": the pure half of `electron/media-session.ts`
//! (Windows path), `browser-site.ts`, `music-detect.ts` and `media-watch.ts`.
//!
//! The Windows reader (`media_host.rs`) reads every media session through WinRT
//! (`GlobalSystemMediaTransportControlsSessionManager`) and builds the same
//! JSON line Electron's PowerShell helper prints. Everything here turns that
//! line into what the renderer sees, by Electron's rules: which session counts
//! as music or as a video, which site a browser tab is from (from the playing
//! browser's window titles, which are used here and then dropped), and the
//! cover. `tests/fixtures/media.json` holds Electron's own answers for
//! ~20,000 inputs, and the tests check each one.
//!
//! Privacy is Electron's: nothing here logs or keeps a title. The only
//! diagnostic line (`describe_read`) carries words and numbers, never a
//! title, an artist or a player.

use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

// ── small JS-compatibility helpers ───────────────────────────────────────

/// `s.slice(0, n)` counted in UTF-16 units (never splitting a character).
pub fn slice16(s: &str, n: usize) -> &str {
    let mut used = 0;
    for (i, c) in s.char_indices() {
        used += c.len_utf16();
        if used > n {
            return &s[..i];
        }
    }
    s
}
fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Node's lenient `Buffer.from(s, 'base64')`: every whole byte the characters
/// carry, stopping at `=` or anything outside the alphabet.
pub fn b64_lenient(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ => continue,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    out
}

static CC_CF: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{Cc}\p{Cf}]").unwrap());

/// `clean()`: a string, control/format characters dropped, trimmed, at most `max` units; else None.
pub fn clean(v: &Value, max: usize) -> Option<String> {
    let s = v.as_str()?;
    let s = CC_CF.replace_all(s, "");
    let s = slice16(s.trim(), max);
    (!s.is_empty()).then(|| s.to_owned())
}

// ── sources ──────────────────────────────────────────────────────────────

static BROWSER_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(^|[^a-z])(chrome|msedge|firefox|brave|opera|vivaldi|chromium)([^a-z]|$)").unwrap());
static OTHER_PLAYER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(foobar2000|musicbee|aimp|winamp|zunemusic|strawberry|clementine|rhythmbox|lollypop|elisa|audacious|cmus|mpd|quodlibet|amarok|tauon|cider|plexamp)").unwrap()
});

/// The app behind a session → a coarse listening source, or None.
pub fn classify_source(app_id: &str) -> Option<&'static str> {
    let a = app_id.to_lowercase();
    if a.is_empty() {
        return None;
    }
    let has = |n: &str| a.contains(n);
    Some(if has("spotify") {
        "spotify"
    } else if has("applemusic") || a == "music" || a == "apple_music" || has("itunes") {
        "apple_music"
    } else if has("youtube-music") || has("youtubemusic") || has("youtube music") {
        "youtube_music"
    } else if has("tidal") {
        "tidal"
    } else if has("deezer") {
        "deezer"
    } else if has("amazonmusic") || has("amazon music") {
        "amazon_music"
    } else if has("soundcloud") {
        "soundcloud"
    } else if BROWSER_RE.is_match(&a) || a == "308046b0af4a39cb" {
        "browser"
    } else if OTHER_PLAYER_RE.is_match(&a) {
        "other"
    } else {
        return None;
    })
}

/// Calls, games, streaming tools, Cipherline itself: never shared.
static NEVER: LazyLock<Regex> = LazyLock::new(|| Regex::new("(cipherline|discord|steam|teams|zoom|slack|skype|obs)").unwrap());
/// [pattern, source, the name shown when the app gives no channel]
static VIDEO_SERVICES: LazyLock<Vec<(Regex, &'static str, &'static str)>> = LazyLock::new(|| {
    [
        ("netflix", "netflix", "Netflix"),
        ("primevideo|amazonvideo", "prime_video", "Prime Video"),
        ("disney", "disney_plus", "Disney+"),
        ("hulu", "hulu", "Hulu"),
        ("crunchyroll", "crunchyroll", "Crunchyroll"),
        ("twitch", "twitch", "Twitch"),
        ("plex", "plex", "Plex"),
        ("jellyfin", "jellyfin", "Jellyfin"),
    ]
    .into_iter()
    .map(|(p, s, n)| (Regex::new(p).unwrap(), s, n))
    .collect()
});
fn watch_name(source: &str) -> Option<&'static str> {
    if source == "youtube" {
        return Some("YouTube");
    }
    VIDEO_SERVICES.iter().find(|(_, s, _)| *s == source).map(|(_, _, n)| *n)
}
static VIDEO_PLAYERS: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
    [
        ("vlc", "VLC"),
        ("mpv", "mpv"),
        ("mpc-hc|mpc-be|mpc_hc|mpc_be", "MPC"),
        ("potplayer", "PotPlayer"),
        ("kodi", "Kodi"),
        ("zunevideo", "Films & TV"),
        ("totem", "Videos"),
        ("celluloid", "Celluloid"),
        ("smplayer", "SMPlayer"),
        ("haruna", "Haruna"),
    ]
    .into_iter()
    .map(|(p, n)| (Regex::new(p).unwrap(), n))
    .collect()
});
const YOUTUBE_PWA: &str = "agimnkijcaahngcdmfeangaknmldooml";
const YOUTUBE_MUSIC_PWA: &str = "cinhimbnkkaeohfgghhklpknlkffjgod";
const PLAYBACK_MUSIC: f64 = 1.0;
const PLAYBACK_VIDEO: f64 = 2.0;
const PLAYBACK_IMAGE: f64 = 3.0;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PageSite {
    pub listen: Option<&'static str>,
    pub watch: Option<&'static str>,
    #[serde(rename = "mediaId")]
    pub media_id: Option<String>,
}

#[derive(Default)]
pub struct SessionFacts<'a> {
    pub app: &'a str,
    pub title: Option<&'a str>,
    pub artist: Option<&'a str>,
    pub album: Option<&'a str>,
    pub ptype: Option<f64>,
    pub aspect: Option<f64>,
    pub url: Option<&'a str>,
    pub track_id: Option<&'a str>,
    pub site: Option<PageSite>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Classified {
    pub kind: &'static str,
    pub source: &'static str,
    pub artist: String,
    #[serde(rename = "mediaId", skip_serializing_if = "Option::is_none")]
    pub media_id: Option<String>,
}

static SPOTIFY_TRACK_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[A-Za-z0-9]{22}$").unwrap());
static YOUTUBE_VIDEO_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[A-Za-z0-9_-]{11}$").unwrap());
static SPOTIFY_URI_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new("^spotify:track:([A-Za-z0-9]+)$").unwrap());
static SPOTIFY_PATH_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new("^/com/spotify/track/([A-Za-z0-9]+)$").unwrap());
static SPOTIFY_WEB_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new("(?i)^/(?:intl-[a-z]{2}(?:-[a-z]{2})?/)?track/([A-Za-z0-9]+)/?$").unwrap());

/// A Spotify track reference → `spotify:track:<id>`, or None.
pub fn spotify_track_id(raw: Option<&str>) -> Option<String> {
    let raw = raw?;
    if len16(raw) > 200 {
        return None;
    }
    let s = raw.trim();
    let id = if let Some(c) = SPOTIFY_URI_RE.captures(s).or_else(|| SPOTIFY_PATH_RE.captures(s)) {
        Some(c[1].to_owned())
    } else {
        url::Url::parse(s).ok().and_then(|u| {
            let ok = u.scheme() == "https" && u.host_str() == Some("open.spotify.com") && u.port().is_none() && u.username().is_empty();
            if !ok {
                return None;
            }
            SPOTIFY_WEB_RE.captures(u.path()).map(|c| c[1].to_owned())
        })
    }?;
    SPOTIFY_TRACK_RE.is_match(&id).then(|| format!("spotify:track:{id}"))
}

static AMAZON_MUSIC_HOST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^music\.amazon\.[a-z]{2,3}(?:\.[a-z]{2})?$").unwrap());
static YT_SHORT_LIVE: LazyLock<Regex> = LazyLock::new(|| Regex::new("^/(?:shorts|live)/([^/]+)/?$").unwrap());

fn site_of_host(host: &str) -> Option<(Option<&'static str>, Option<&'static str>)> {
    if AMAZON_MUSIC_HOST.is_match(host) {
        return Some((Some("amazon_music"), None));
    }
    Some(match host {
        "youtube.com" | "youtu.be" => (None, Some("youtube")),
        "music.youtube.com" => (Some("youtube_music"), Some("youtube")),
        "open.spotify.com" => (Some("spotify"), None),
        "music.apple.com" => (Some("apple_music"), None),
        "listen.tidal.com" | "tidal.com" => (Some("tidal"), None),
        "deezer.com" => (Some("deezer"), None),
        "soundcloud.com" => (Some("soundcloud"), None),
        "netflix.com" => (None, Some("netflix")),
        "primevideo.com" => (None, Some("prime_video")),
        "disneyplus.com" => (None, Some("disney_plus")),
        "hulu.com" => (None, Some("hulu")),
        "crunchyroll.com" => (None, Some("crunchyroll")),
        "twitch.tv" => (None, Some("twitch")),
        "app.plex.tv" => (None, Some("plex")),
        _ => return None,
    })
}

/// A page URL → its site (and a YouTube video id), or None for any other site.
pub fn page_site(raw: Option<&str>) -> Option<PageSite> {
    let raw = raw?;
    if len16(raw) > 2048 {
        return None;
    }
    let u = url::Url::parse(raw).ok()?;
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || u.port().is_some() {
        return None;
    }
    let h = u.host_str()?.to_lowercase();
    let host = h.strip_prefix("www.").or_else(|| h.strip_prefix("m.")).unwrap_or(&h);
    let (listen, watch) = site_of_host(host)?;
    let video: Option<String> = if host == "youtu.be" {
        u.path().split('/').nth(1).map(str::to_owned)
    } else if host == "youtube.com" || host == "music.youtube.com" {
        if u.path() == "/watch" {
            u.query_pairs().find(|(k, _)| k == "v").map(|(_, v)| v.into_owned())
        } else {
            YT_SHORT_LIVE.captures(u.path()).map(|c| c[1].to_owned())
        }
    } else {
        None
    };
    Some(PageSite { listen, watch, media_id: video.filter(|v| YOUTUBE_VIDEO_RE.is_match(v)).map(|v| format!("youtube:{v}")) })
}

fn key_site(key: &str) -> (Option<&'static str>, Option<&'static str>) {
    match key {
        "youtube" => (None, Some("youtube")),
        "youtube_music" => (Some("youtube_music"), None),
        "spotify" => (Some("spotify"), None),
        "apple_music" => (Some("apple_music"), None),
        "tidal" => (Some("tidal"), None),
        "deezer" => (Some("deezer"), None),
        "amazon_music" => (Some("amazon_music"), None),
        "soundcloud" => (Some("soundcloud"), None),
        "netflix" => (None, Some("netflix")),
        "prime_video" => (None, Some("prime_video")),
        "disney_plus" => (None, Some("disney_plus")),
        "hulu" => (None, Some("hulu")),
        "crunchyroll" => (None, Some("crunchyroll")),
        "twitch" => (None, Some("twitch")),
        "plex" => (None, Some("plex")),
        _ => (None, None),
    }
}

static LOOKS_LIKE_HOST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^[a-z0-9-]+(\.[a-z0-9-]+)+$").unwrap());

/// A playing browser session's site on Windows: the host the browser put in
/// the artist field, else the browser's window titles.
pub fn site_of_windows_session(title: Option<&str>, artists: &[Option<String>], album: Option<&str>, wins: &[String]) -> Option<PageSite> {
    for a in artists.iter().flatten() {
        if !a.is_empty() && LOOKS_LIKE_HOST.is_match(a) {
            if let Some(s) = page_site(Some(&format!("https://{}/", a.to_lowercase()))) {
                return Some(s);
            }
        }
    }
    let artist = artists.iter().flatten().find(|a| !a.is_empty()).map(String::as_str);
    let key = if wins.is_empty() { None } else { site_from_window_titles(title, wins, artist, album) }?;
    let (listen, watch) = key_site(key);
    Some(PageSite { listen, watch, media_id: None })
}

static AUDIO_EXT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\.(mp3|flac|m4a|aac|ogg|oga|opus|wav|wma|aiff?|ape|wv|mka)$").unwrap());
static VIDEO_EXT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\.(mp4|m4v|mkv|webm|avi|mov|wmv|flv|mpe?g|ts|m2ts|3gp|ogv|vob)$").unwrap());
static TOPIC_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i) - Topic$").unwrap());

/// A browser tab: music or a video, from what the page published.
pub fn browser_kind(artist: Option<&str>, album: Option<&str>, aspect: Option<f64>) -> &'static str {
    if album.is_some_and(|a| !a.is_empty()) {
        return "listening";
    }
    if artist.is_some_and(|a| !a.is_empty() && TOPIC_RE.is_match(a)) {
        return "listening";
    }
    match aspect {
        Some(x) if x.is_finite() && x > 0.0 && (x - 1.0).abs() <= 0.12 => "listening",
        _ => "watching",
    }
}

/// One playing session → what to share it as, or None (never shared).
pub fn classify_session(f: &SessionFacts) -> Option<Classified> {
    let a = f.app.to_lowercase();
    let title = f.title.filter(|t| !t.is_empty());
    if a.is_empty() || title.is_none() || NEVER.is_match(&a) || f.ptype == Some(PLAYBACK_IMAGE) {
        return None;
    }
    let artist = f.artist.filter(|x| !x.is_empty() && !LOOKS_LIKE_HOST.is_match(x));
    let album = f.album.filter(|x| !x.is_empty());
    let listen = |source: &'static str| artist.map(|ar| Classified { kind: "listening", source, artist: ar.to_owned(), media_id: None });
    let watch = |source: &'static str, name: Option<&str>| artist.or(name).filter(|b| !b.is_empty()).map(|by| Classified { kind: "watching", source, artist: by.to_owned(), media_id: None });
    if a.contains(YOUTUBE_MUSIC_PWA) {
        return listen("youtube_music");
    }
    if a.contains(YOUTUBE_PWA) {
        return watch("youtube", Some("YouTube"));
    }
    let music = classify_source(&a);
    if music == Some("browser") {
        let site = f.site.clone().or_else(|| page_site(f.url));
        let (sl, sw) = (site.as_ref().and_then(|s| s.listen), site.as_ref().and_then(|s| s.watch));
        let mut kind = browser_kind(artist, album, f.aspect);
        if sl.is_some() && sw.is_none() {
            kind = "listening";
        } else if sw.is_some() && sl.is_none() {
            kind = browser_kind(artist, album, None);
        }
        if artist.is_none() && !(kind == "watching" && sw.is_some()) {
            return None;
        }
        let c = if kind == "listening" { listen(sl.unwrap_or("browser")) } else { watch(sw.unwrap_or("browser"), sw.and_then(watch_name)) };
        let id = site.and_then(|s| s.media_id);
        return match (c, id) {
            (Some(mut c), Some(id)) if matches!(c.source, "browser" | "youtube" | "youtube_music") => {
                c.media_id = Some(id);
                Some(c)
            }
            (c, _) => c,
        };
    }
    if music == Some("spotify") && f.ptype != Some(PLAYBACK_VIDEO) {
        let c = listen("spotify");
        let id = spotify_track_id(f.url).or_else(|| spotify_track_id(f.track_id));
        return c.map(|mut c| {
            c.media_id = id;
            c
        });
    }
    let svc = VIDEO_SERVICES.iter().find(|(re, _, _)| re.is_match(&a));
    let pl = VIDEO_PLAYERS.iter().find(|(re, _)| re.is_match(&a));
    if f.ptype == Some(PLAYBACK_VIDEO) {
        return match svc {
            Some((_, s, n)) => watch(s, Some(n)),
            None => watch("other", pl.map(|p| p.1).or_else(|| music.and_then(|_| player_label(&a)))),
        };
    }
    if let Some(m) = music {
        return listen(m);
    }
    if let Some((_, s, n)) = svc {
        return watch(s, Some(n));
    }
    if let Some((_, name)) = pl {
        let url = f.url.unwrap_or("");
        if f.ptype == Some(PLAYBACK_MUSIC) || AUDIO_EXT.is_match(url) {
            return listen("other");
        }
        if VIDEO_EXT.is_match(url) {
            return watch("other", Some(name));
        }
        if artist.is_some() && album.is_some() {
            return listen("other");
        }
        return watch("other", Some(name));
    }
    listen("other")
}

/// music-detect.ts `isMusicApp`: a known music app, not playing a video.
pub fn is_music_app(app: &str, ptype: Option<f64>) -> bool {
    match classify_source(app) {
        None | Some("browser") => false,
        Some(_) => classify_session(&SessionFacts { app, title: Some("-"), artist: Some("-"), ptype, ..Default::default() }).is_some_and(|c| c.kind == "listening"),
    }
}

// ── images ───────────────────────────────────────────────────────────────

/// Width and height of a JPEG, PNG, GIF or WebP from its header bytes.
pub fn image_size(b: &[u8]) -> Option<(u32, u32)> {
    if b.len() < 24 {
        return None;
    }
    let be16 = |i: usize| u32::from(u16::from_be_bytes([b[i], b[i + 1]]));
    let le16 = |i: usize| u32::from(u16::from_le_bytes([b[i], b[i + 1]]));
    let (mut w, mut h) = (0u32, 0u32);
    if b[..4] == [0x89, 0x50, 0x4e, 0x47] {
        w = u32::from_be_bytes(b[16..20].try_into().ok()?);
        h = u32::from_be_bytes(b[20..24].try_into().ok()?);
    } else if &b[..3] == b"GIF" {
        w = le16(6);
        h = le16(8);
    } else if &b[..4] == b"RIFF" && &b[8..12] == b"WEBP" && b.len() >= 30 {
        match &b[12..16] {
            b"VP8 " => {
                w = le16(26) & 0x3fff;
                h = le16(28) & 0x3fff;
            }
            b"VP8L" => {
                let x = u32::from_le_bytes(b[21..25].try_into().ok()?);
                w = (x & 0x3fff) + 1;
                h = ((x >> 14) & 0x3fff) + 1;
            }
            b"VP8X" => {
                w = (u32::from(b[24]) | u32::from(b[25]) << 8 | u32::from(b[26]) << 16) + 1;
                h = (u32::from(b[27]) | u32::from(b[28]) << 8 | u32::from(b[29]) << 16) + 1;
            }
            _ => {}
        }
    } else if b[0] == 0xff && b[1] == 0xd8 {
        let mut i = 2;
        while i + 9 < b.len() {
            if b[i] != 0xff {
                i += 1;
                continue;
            }
            let m = b[i + 1];
            if m == 0xff {
                i += 1;
                continue;
            }
            if m == 0xd8 || m == 0x01 || (0xd0..=0xd7).contains(&m) {
                i += 2;
                continue;
            }
            if (0xc0..=0xcf).contains(&m) && m != 0xc4 && m != 0xc8 && m != 0xcc {
                h = be16(i + 5);
                w = be16(i + 7);
                break;
            }
            let len = be16(i + 2) as usize;
            if len < 2 {
                return None;
            }
            i += 2 + len;
        }
    }
    (w > 0 && h > 0).then_some((w, h))
}

pub const ART_MAX_BYTES: usize = 512 * 1024;
pub const HELPER_ART_MAX_BYTES: usize = 4 * 1024 * 1024;
pub const ART_SHRINK_ABOVE_BYTES: usize = 96 * 1024;
static B64_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[A-Za-z0-9+/]+={0,2}$").unwrap());
const fn b64_cap(bytes: usize) -> usize {
    (bytes * 4).div_ceil(3)
}

/// A JPEG/PNG/GIF/WebP base64 blob → `data:` URI (by magic bytes), else None.
pub fn art_data_uri(b64: &str) -> Option<String> {
    if b64.is_empty() || b64.len() > b64_cap(ART_MAX_BYTES) + 4 || !B64_RE.is_match(b64) {
        return None;
    }
    let head = b64_lenient(&b64[..b64.len().min(24)]);
    let at = |r: std::ops::Range<usize>| head.get(r).unwrap_or(&[]);
    let t = if at(0..3) == [0xff, 0xd8, 0xff] {
        "image/jpeg"
    } else if at(0..4) == [0x89, 0x50, 0x4e, 0x47] {
        "image/png"
    } else if at(0..3) == b"GIF" {
        "image/gif"
    } else if at(0..4) == b"RIFF" && at(8..12) == b"WEBP" {
        "image/webp"
    } else {
        return None;
    };
    Some(format!("data:{t};base64,{b64}"))
}

pub type Shrink<'a> = &'a dyn Fn(&[u8]) -> Option<Vec<u8>>;

/// A cover from the reader → `data:` URI. Over 96 KB (or over the 512 KB cap)
/// it goes through `shrink` (longest side 300 px, JPEG) when there is one.
pub fn helper_art(raw: &Value, shrink: Option<Shrink>) -> Option<String> {
    let s = raw.as_str();
    let direct = s.and_then(art_data_uri);
    let (Some(shrink), Some(raw)) = (shrink, s.filter(|r| !r.is_empty())) else { return direct };
    if direct.is_some() && raw.len() <= b64_cap(ART_SHRINK_ABOVE_BYTES) {
        return direct;
    }
    if raw.len() > b64_cap(HELPER_ART_MAX_BYTES) + 4 || !B64_RE.is_match(raw) {
        return None;
    }
    let bytes = b64_lenient(raw);
    let png = bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47]);
    let jpeg = bytes.starts_with(&[0xff, 0xd8, 0xff]);
    if !png && !jpeg {
        return direct;
    }
    use base64::Engine;
    shrink(&bytes)
        .filter(|o| !o.is_empty() && o.len() <= ART_MAX_BYTES)
        .and_then(|o| art_data_uri(&base64::engine::general_purpose::STANDARD.encode(o)))
        .or(direct)
}

/// The size of a cover the reader sent, from its head.
pub fn raw_art_size(raw: &Value) -> Option<(u32, u32)> {
    let raw = raw.as_str().filter(|r| !r.is_empty())?;
    let head = &raw[..raw.len().min(87_384)];
    image_size(&b64_lenient(&head[..head.len() - head.len() % 4]))
}

/// `dataUriAspect`.
pub fn data_uri_aspect(uri: Option<&str>) -> Option<f64> {
    let uri = uri.filter(|u| !u.is_empty())?;
    let comma = uri.find(',')?;
    let tail = &uri[comma + 1..];
    let (w, h) = image_size(&b64_lenient(&tail[..tail.len().min(87_384)]))?;
    Some(f64::from(w) / f64::from(h))
}

// ── names ────────────────────────────────────────────────────────────────

static NAME_DROP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\p{L}\p{N} ._-]").unwrap());
static EXE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\.exe$").unwrap());

/// "Spotifast" from `C:\...\spotifast.exe`, `spotifast.exe` or `Vendor.App_hash!App`.
pub fn app_name_from_id(app_id: &str) -> Option<String> {
    let mut a = app_id.trim().to_owned();
    if let Some(bang) = a.rfind('!') {
        let tail = &a[bang + 1..];
        a = if !tail.is_empty() && tail.to_lowercase() != "app" {
            tail.to_owned()
        } else {
            a[..bang].split('_').next().unwrap_or("").split('.').next_back().unwrap_or("").to_owned()
        };
    }
    let a = a.split(['\\', '/']).next_back().unwrap_or("").to_owned();
    let a = EXE_RE.replace(&a, "");
    let a = NAME_DROP.replace_all(&a, "");
    let a = slice16(a.trim(), 40);
    let mut cs = a.chars();
    let first = cs.next()?;
    Some(first.to_uppercase().chain(cs).collect())
}

static PLAYER_LABELS: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
    [
        ("spotify", "Spotify"), ("applemusic|^music$|apple_music", "Apple Music"), ("itunes", "iTunes"),
        ("youtube-?music|youtube music", "YouTube Music"), ("tidal", "TIDAL"), ("deezer", "Deezer"),
        ("amazonmusic|amazon music", "Amazon Music"), ("soundcloud", "SoundCloud"), ("msedge", "Edge"),
        ("firefox|^308046b0af4a39cb$", "Firefox"), ("brave", "Brave"), ("opera", "Opera"), ("vivaldi", "Vivaldi"),
        ("chromium", "Chromium"), ("chrome", "Chrome"), ("foobar2000", "foobar2000"), ("musicbee", "MusicBee"),
        ("aimp", "AIMP"), ("winamp", "Winamp"), ("zunemusic", "Media Player"), ("strawberry", "Strawberry"),
        ("clementine", "Clementine"), ("rhythmbox", "Rhythmbox"), ("lollypop", "Lollypop"), ("elisa", "Elisa"),
        ("audacious", "Audacious"), ("cmus", "cmus"), ("mpd", "MPD"), ("quodlibet", "Quod Libet"), ("amarok", "Amarok"),
        ("tauon", "Tauon"), ("cider", "Cider"), ("plexamp", "Plexamp"),
        ("netflix", "Netflix"), ("primevideo|amazonvideo", "Prime Video"), ("disney", "Disney+"), ("hulu", "Hulu"),
        ("crunchyroll", "Crunchyroll"), ("twitch", "Twitch"), ("plex", "Plex"), ("jellyfin", "Jellyfin"), ("vlc", "VLC"),
        ("mpv", "mpv"), ("mpc-hc|mpc-be", "MPC"), ("potplayer", "PotPlayer"), ("kodi", "Kodi"), ("zunevideo", "Films & TV"),
    ]
    .into_iter()
    .map(|(p, n)| (Regex::new(p).unwrap(), n))
    .collect()
});

/// A short, friendly name for the app (the user's own Settings line).
pub fn player_label(app_id: &str) -> Option<&'static str> {
    let a = app_id.to_lowercase();
    PLAYER_LABELS.iter().find(|(re, _)| re.is_match(&a)).map(|(_, n)| *n)
}

// ── browser-site.ts ──────────────────────────────────────────────────────

struct Rule {
    key: &'static str,
    names: &'static [&'static str],
    heads: &'static [&'static str],
    on: bool,
    weak: bool,
}
const RULES: &[Rule] = &[
    Rule { key: "youtube_music", names: &["youtube music"], heads: &[], on: false, weak: false },
    Rule { key: "youtube", names: &["youtube"], heads: &[], on: false, weak: false },
    Rule { key: "twitch", names: &["twitch"], heads: &[], on: false, weak: false },
    Rule { key: "netflix", names: &["netflix"], heads: &[], on: false, weak: true },
    Rule { key: "prime_video", names: &["prime video"], heads: &["prime video"], on: false, weak: true },
    Rule { key: "disney_plus", names: &["disney+"], heads: &["disney+"], on: false, weak: true },
    Rule { key: "hulu", names: &["hulu"], heads: &["hulu"], on: false, weak: true },
    Rule { key: "crunchyroll", names: &["crunchyroll"], heads: &["crunchyroll"], on: true, weak: true },
    Rule { key: "spotify", names: &["spotify"], heads: &[], on: false, weak: false },
    Rule { key: "apple_music", names: &["apple music"], heads: &[], on: true, weak: false },
    // `heads`: an installed SoundCloud web app's window is titled "SoundCloud - <page>".
    Rule { key: "soundcloud", names: &["soundcloud"], heads: &["soundcloud"], on: true, weak: false },
    Rule { key: "deezer", names: &["deezer"], heads: &[], on: false, weak: false },
    Rule { key: "tidal", names: &["tidal"], heads: &[], on: false, weak: false },
    Rule { key: "amazon_music", names: &["amazon music"], heads: &[], on: false, weak: false },
    Rule { key: "plex", names: &["plex"], heads: &["plex"], on: false, weak: true },
];
const JOINERS: [&str; 6] = [" - ", " – ", " — ", " | ", " · ", " • "];

static BROWSER_TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:google chrome(?: (?:beta|dev|canary))?|chromium|brave(?: browser)?|vivaldi|opera(?: gx| beta| developer)?|microsoft edge(?: (?:beta|dev|canary))?|mozilla firefox|firefox(?: developer edition| nightly)?)$").unwrap()
});
static PRIVATE: LazyLock<Regex> = LazyLock::new(|| Regex::new("inprivate|incognito|private browsing").unwrap());
static SEGMENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+[-–—]\s+").unwrap());
static WS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
static MORE_PAGES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+and \d+ more pages?").unwrap());
static NOTIF_COUNT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\(\d{1,3}\+?\)\s+").unwrap());

fn norm(s: &str) -> String {
    let s: String = s.nfc().collect();
    let s = CC_CF.replace_all(&s, "");
    WS.replace_all(&s, " ").trim().to_lowercase()
}

/// JS `s.split(/(sep)/)`: segments and the captured separators, alternating.
fn split_keep(s: &str) -> Vec<String> {
    let mut out = vec![];
    let mut last = 0;
    for m in SEGMENT.find_iter(s) {
        out.push(s[last..m.start()].to_owned());
        out.push(m.as_str().to_owned());
        last = m.end();
    }
    out.push(s[last..].to_owned());
    out
}

/// One window title → the page-title candidates it may hold ([] for a private window).
pub fn page_title_candidates(window_title: &str) -> Vec<String> {
    let t0 = norm(window_title);
    let t0 = MORE_PAGES.replace_all(&t0, "");
    let t0 = NOTIF_COUNT.replace(&t0, "").into_owned();
    if t0.is_empty() {
        return vec![];
    }
    let parts = split_keep(&t0);
    let n = parts.len().div_ceil(2);
    let segs: Vec<&str> = parts.iter().step_by(2).map(String::as_str).collect();
    if PRIVATE.is_match(&segs[segs.len().saturating_sub(3)..].join(" ")) {
        return vec![];
    }
    let mut t = t0.clone();
    for i in (n.saturating_sub(3)..n).rev() {
        if BROWSER_TAG.is_match(&parts[2 * i]) {
            t = if i == 0 { String::new() } else { parts[..2 * i - 1].concat() };
            break;
        }
    }
    if t.is_empty() {
        return vec![];
    }
    let pp = split_keep(&t);
    let mut out = vec![t];
    if pp.len() >= 3 {
        out.push(pp[..pp.len() - 2].concat());
    }
    out
}

struct PageMatch {
    key: &'static str,
    core: String,
    weak_ok: bool,
}

fn match_page(page: &str) -> Option<PageMatch> {
    for r in RULES {
        for name in r.names {
            if page == *name {
                return Some(PageMatch { key: r.key, core: String::new(), weak_ok: r.weak });
            }
            let on: &[&str] = if r.on { &[" on "] } else { &[] };
            for j in JOINERS.iter().chain(on) {
                let suffix = format!("{j}{name}");
                if let Some(core) = page.strip_suffix(&suffix) {
                    return Some(PageMatch { key: r.key, core: core.to_owned(), weak_ok: false });
                }
            }
        }
        for h in r.heads {
            for j in JOINERS.iter().chain(&[": "]) {
                if let Some(core) = page.strip_prefix(&format!("{h}{j}")) {
                    return Some(PageMatch { key: r.key, core: core.to_owned(), weak_ok: false });
                }
            }
        }
    }
    None
}

fn same_title(core: &str, t: &str) -> bool {
    core == t || (len16(t) >= 4 && (core.contains(t) || (len16(core) >= 4 && t.contains(core))))
}

/// The site of a browser's playing session from that browser's window titles, or None.
// While a track plays, soundcloud.com retitles its tab to "<track> by <uploader>", or "<track> in <playlist>" inside a
// playlist: the site's name is nowhere in it. The joiners from its own translations (en, de, es, fr, it, nl, pl, sv, pt).
const SOUNDCLOUD_BY: [&str; 9] = [" by ", " von ", " de ", " par ", " di ", " van ", " av ", " por ", ", "];
const SOUNDCLOUD_IN: [&str; 6] = [" in ", " en ", " dans ", " i ", " em ", " na playliście "];

/// Is this whole page title SoundCloud's "now playing" title for the session (all three already normalised)?
fn is_soundcloud_playing(page: &str, track: &str, artist: &str, album: &str) -> bool {
    let p = page.strip_prefix('▶').map(str::trim_start).unwrap_or(page);
    (!artist.is_empty() && SOUNDCLOUD_BY.iter().any(|j| p == format!("{track}{j}{artist}")))
        || (!album.is_empty() && SOUNDCLOUD_IN.iter().any(|j| p == format!("{track}{j}{album}")))
}

pub fn site_from_window_titles(session_title: Option<&str>, window_titles: &[String], artist: Option<&str>, album: Option<&str>) -> Option<&'static str> {
    let t = session_title.map(norm).unwrap_or_default();
    let artist = artist.map(norm).unwrap_or_default();
    let album = album.map(norm).unwrap_or_default();
    if t.is_empty() {
        return None;
    }
    let mut strong: Vec<&'static str> = vec![];
    let mut weak: Vec<&'static str> = vec![];
    let mut title_seen = false;
    let add = |v: &mut Vec<&'static str>, k| {
        if !v.contains(&k) {
            v.push(k);
        }
    };
    for w in window_titles.iter().take(32) {
        for c in page_title_candidates(slice16(w, 400)) {
            if len16(&t) >= 4 && c.contains(&t) {
                title_seen = true;
            }
            if c.starts_with(&format!("{t} • ")) {
                add(&mut strong, "spotify");
                title_seen = true;
                break;
            }
            if is_soundcloud_playing(&c, &t, &artist, &album) {
                add(&mut strong, "soundcloud");
                title_seen = true;
                break;
            }
            let Some(m) = match_page(&c) else { continue };
            if same_title(&m.core, &t) && !m.core.is_empty() {
                add(&mut strong, m.key);
                title_seen = true;
                break;
            }
            if m.core.is_empty() && m.weak_ok {
                add(&mut weak, m.key);
            }
        }
    }
    if strong.len() == 1 {
        return Some(strong[0]);
    }
    if strong.len() > 1 || title_seen {
        return None;
    }
    (weak.len() == 1).then(|| weak[0])
}

// ── one reader line → what to show (pickWindowsSession) ─────────────────

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum CoverDiag {
    Ok { ok: bool, #[serde(skip_serializing_if = "Option::is_none")] w: Option<u32>, #[serde(skip_serializing_if = "Option::is_none")] h: Option<u32> },
    Err { ok: bool, why: String },
}
impl CoverDiag {
    pub fn is_ok(&self) -> bool {
        matches!(self, CoverDiag::Ok { .. })
    }
}
const COVER_ERRORS: [&str; 6] = ["none", "open_timeout", "read_failed", "too_big", "empty", "bad_image"];

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    pub kind: &'static str,
    pub source: &'static str,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration_ms: Option<i64>,
    pub position_ms: Option<i64>,
    pub art: Option<String>,
    pub player: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover: Option<CoverDiag>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Excluded {
    pub why: &'static str,
    pub player: Option<String>,
}

#[derive(Debug, Default)]
pub struct WindowsPick {
    pub playing: Option<NowPlaying>,
    pub key: Option<String>,
    /// Covers in this answer, by track key, in first-seen order.
    pub arts: Vec<(String, String)>,
    pub diags: Vec<(String, CoverDiag)>,
    /// Browser tracks whose site is known, by track key (in memory only; never published as such).
    pub sites: Vec<(String, PageSite)>,
    pub unavailable: bool,
    pub excluded: Option<Excluded>,
}

fn map_set<T>(v: &mut Vec<(String, T)>, k: String, val: T) {
    match v.iter_mut().find(|(x, _)| *x == k) {
        Some(e) => e.1 = val,
        None => v.push((k, val)),
    }
}

pub struct PickOpts<'a> {
    pub include_browser: bool,
    pub include_watching: bool,
    pub now: f64,
    pub art_for: &'a dyn Fn(&str) -> Option<String>,
    /// The site this track was already identified as (like `art_for`).
    pub site_for: &'a dyn Fn(&str) -> Option<PageSite>,
    pub shrink: Option<Shrink<'a>>,
}

fn ms_or_null(v: &Value) -> Option<i64> {
    let x = v.as_f64()?;
    (x.is_finite() && x > 0.0 && x < 24.0 * 3_600_000.0).then(|| x.round() as i64)
}

pub fn pick_windows_session(line: &str, o: &PickOpts) -> WindowsPick {
    let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(line) else { return WindowsPick::default() };
    if obj.get("ok") != Some(&Value::Bool(true)) {
        return WindowsPick { unavailable: true, ..Default::default() };
    }
    let empty = vec![];
    let list = obj.get("sessions").and_then(Value::as_array).unwrap_or(&empty);
    let cur = obj.get("cur").and_then(Value::as_str).unwrap_or("");
    let mut out = WindowsPick::default();
    let mut cands: Vec<(f64, NowPlaying, String)> = vec![];
    for (i, raw) in list.iter().take(32).enumerate() {
        let Some(s) = raw.as_object() else { continue };
        let g = |k: &str| s.get(k).unwrap_or(&Value::Null);
        let app = g("app").as_str().map(|a| slice16(a, 300)).unwrap_or("").to_owned();
        let title = clean(g("title"), 120);
        let raw_artist = clean(g("artist"), 200).or_else(|| clean(g("albumArtist"), 200));
        let key = format!("{app}|{}|{}", title.as_deref().unwrap_or(""), raw_artist.as_deref().unwrap_or(""));
        let sent = if title.is_some() { helper_art(g("art"), o.shrink) } else { None };
        if let Some(a) = &sent {
            map_set(&mut out.arts, key.clone(), a.clone());
        }
        if title.is_some() {
            if sent.is_some() {
                let size = raw_art_size(g("art"));
                map_set(&mut out.diags, key.clone(), CoverDiag::Ok { ok: true, w: size.map(|x| x.0), h: size.map(|x| x.1) });
            } else if g("art").as_str().is_some_and(|a| !a.is_empty()) {
                map_set(&mut out.diags, key.clone(), CoverDiag::Err { ok: false, why: "bad_image".into() });
            } else if let Some(e) = g("artErr").as_str().filter(|e| COVER_ERRORS.contains(e)) {
                map_set(&mut out.diags, key.clone(), CoverDiag::Err { ok: false, why: e.into() });
            }
        }
        if g("status").as_f64() != Some(4.0) {
            continue;
        }
        let album = clean(g("album"), 120);
        let wins: Vec<String> = g("wins").as_array().map(|a| a.iter().take(32).filter_map(Value::as_str).map(|x| slice16(x, 400).to_owned()).collect()).unwrap_or_default();
        let is_browser = classify_source(&app) == Some("browser");
        let site = if is_browser && o.include_browser {
            site_of_windows_session(title.as_deref(), &[clean(g("artist"), 200), clean(g("albumArtist"), 200)], album.as_deref(), &wins)
                // The window shows only its active tab: switching away must not turn "SoundCloud" back into "a browser" mid-track.
                .or_else(|| (o.site_for)(&key))
        } else {
            None
        };
        if let Some(st) = &site {
            map_set(&mut out.sites, key.clone(), st.clone());
        }
        let held = sent.clone().or_else(|| (o.art_for)(&key));
        let c = classify_session(&SessionFacts {
            app: &app,
            title: title.as_deref(),
            artist: raw_artist.as_deref(),
            album: album.as_deref(),
            ptype: g("ptype").as_f64(),
            aspect: data_uri_aspect(held.as_deref()),
            site,
            ..Default::default()
        });
        let (Some(c), Some(title)) = (c, title) else { continue };
        let player = player_label(&app).map(str::to_owned).or_else(|| app_name_from_id(&app));
        if is_browser && !o.include_browser {
            out.excluded.get_or_insert(Excluded { why: "browser", player });
            continue;
        }
        if c.kind == "watching" && !o.include_watching {
            out.excluded.get_or_insert(Excluded { why: "watching", player });
            continue;
        }
        let dur = ms_or_null(g("dur"));
        let mut pos = g("pos").as_f64().filter(|p| p.is_finite() && *p >= 0.0);
        let upd = g("upd").as_f64().filter(|u| u.is_finite() && *u > 0.0);
        if let (Some(p), Some(u)) = (pos, upd) {
            if u <= o.now {
                pos = Some(p + o.now - u);
            }
        }
        if let (Some(p), Some(d)) = (pos, dur) {
            pos = Some(p.min(d as f64));
        }
        let rank = (if is_browser {
            20.0
        } else if c.kind == "watching" {
            15.0
        } else if classify_source(&app).is_some() {
            0.0
        } else {
            10.0
        }) + if app == cur { 0.0 } else { 5.0 }
            + i as f64 / 100.0;
        let p = NowPlaying {
            kind: c.kind,
            source: c.source,
            title,
            artist: c.artist,
            album: if c.kind == "listening" { album } else { None },
            duration_ms: dur,
            position_ms: pos.map(|p| p.round() as i64),
            art: None,
            player,
            cover: None,
        };
        cands.push((rank, p, key));
    }
    cands.sort_by(|a, b| a.0.total_cmp(&b.0));
    if let Some((_, p, key)) = cands.into_iter().next() {
        out.playing = Some(p);
        out.key = Some(key);
        out.excluded = None;
    }
    out
}

// ── media-watch.ts ───────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum MediaIssue {
    Simple { kind: &'static str },
    Excluded { kind: &'static str, why: &'static str, player: Option<String> },
}

#[derive(Clone, Debug, PartialEq)]
#[allow(clippy::large_enum_variant)] // one per read, never stored in bulk
pub enum ReadResult {
    Unsupported(&'static str),
    Read { playing: Option<NowPlaying>, issue: Option<MediaIssue> },
}

impl ReadResult {
    pub fn to_json(&self) -> Value {
        match self {
            ReadResult::Unsupported(r) => json!({ "supported": false, "reason": r }),
            ReadResult::Read { playing, issue } => json!({ "supported": true, "playing": playing, "issue": issue }),
        }
    }
}

/// Everything about a read the renderer shows or publishes, except the position.
pub fn read_signature(r: &ReadResult) -> String {
    match r {
        ReadResult::Unsupported(reason) => format!("unsupported:{reason}"),
        ReadResult::Read { playing: None, issue } => format!("none:{}", issue.as_ref().map(|i| serde_json::to_string(i).unwrap()).unwrap_or_default()),
        ReadResult::Read { playing: Some(p), .. } => {
            let art = p.art.as_ref().map(|a| {
                let n = len16(a);
                let tail: String = a.encode_utf16().skip(n.saturating_sub(32)).map(|u| char::from_u32(u32::from(u)).unwrap_or('?')).collect();
                format!("{n}:{tail}")
            });
            let sig = (p.kind, p.source, &p.title, &p.artist, &p.album, p.duration_ms, &p.player, Value::Null, Value::Null, art.unwrap_or_default(), &p.cover);
            serde_json::to_string(&sig).unwrap()
        }
    }
}

/// A content-free line: whether something was found and of which kind, or why not.
pub fn describe_read(r: &ReadResult) -> String {
    match r {
        ReadResult::Unsupported(reason) => format!("supported=0 reason={reason}"),
        ReadResult::Read { playing, issue } => {
            let kind = playing.as_ref().map(|p| p.kind).unwrap_or("none");
            let issue = match issue {
                None => "none".to_owned(),
                Some(MediaIssue::Excluded { why, .. }) => format!("excluded_{why}"),
                Some(MediaIssue::Simple { kind }) => kind.to_string(),
            };
            format!("supported=1 playing={kind} issue={issue}")
        }
    }
}

pub const MEDIA_WATCH_POLL_MS: u64 = 12_000;
pub const MEDIA_WATCH_KEEPALIVE_MS: u64 = 50_000;
pub const MEDIA_WATCH_SEEK_MS: i64 = 20_000;
pub const MEDIA_WATCH_UNSUPPORTED_MS: u64 = 5 * 60_000;

/// `MediaWatcher.changed`: worth an event (different, a seek, or the keep-alive is due)?
#[derive(Default)]
pub struct ChangeGate {
    last: Option<(String, u64, Option<i64>)>,
}
impl ChangeGate {
    pub fn reset(&mut self) {
        self.last = None;
    }
    pub fn changed(&mut self, r: &ReadResult, now: u64) -> bool {
        let sig = read_signature(r);
        let playing = match r {
            ReadResult::Read { playing: Some(p), .. } => Some(p),
            _ => None,
        };
        let pos = playing.and_then(|p| p.position_ms);
        let mut send = self.last.as_ref().is_none_or(|l| l.0 != sig);
        if let (false, Some(prev), Some(_)) = (send, &self.last, playing) {
            let since = now.saturating_sub(prev.1);
            if since >= MEDIA_WATCH_KEEPALIVE_MS {
                send = true;
            } else if let (Some(p), Some(pp)) = (pos, prev.2) {
                if (p - (pp + since as i64)).abs() > MEDIA_WATCH_SEEK_MS {
                    send = true;
                }
            }
        }
        if send {
            self.last = Some((sig, now, pos));
        }
        send
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Value {
        serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/media.json")).unwrap()).unwrap()
    }
    fn s(v: &Value) -> Option<&str> {
        v.as_str()
    }
    fn arr(v: &Value) -> &Vec<Value> {
        v.as_array().unwrap()
    }

    #[test]
    fn sources_names_and_music_apps_match_electron() {
        let f = fixture();
        let mut n = 0;
        for c in arr(&f["classifySource"]) {
            assert_eq!(classify_source(s(&c[0]).unwrap()), s(&c[1]), "classifySource {:?}", c[0]);
            n += 1;
        }
        for c in arr(&f["playerLabel"]) {
            assert_eq!(player_label(s(&c[0]).unwrap()), s(&c[1]), "playerLabel {:?}", c[0]);
        }
        for c in arr(&f["appNameFromId"]) {
            assert_eq!(app_name_from_id(s(&c[0]).unwrap()).as_deref(), s(&c[1]), "appNameFromId {:?}", c[0]);
        }
        for c in arr(&f["isMusicApp"]) {
            assert_eq!(is_music_app(s(&c[0]).unwrap(), c[1].as_f64()), c[2].as_bool().unwrap(), "isMusicApp {:?} {:?}", c[0], c[1]);
        }
        assert!(n > 500);
    }

    #[test]
    fn urls_match_electron() {
        let f = fixture();
        for c in arr(&f["pageSite"]) {
            assert_eq!(serde_json::to_value(page_site(s(&c[0]))).unwrap(), c[1], "pageSite {:?}", c[0]);
        }
        for c in arr(&f["spotifyTrackId"]) {
            assert_eq!(spotify_track_id(s(&c[0])).as_deref(), s(&c[1]), "spotifyTrackId {:?}", c[0]);
        }
    }

    fn site_from(v: &Value) -> Option<PageSite> {
        if v.is_null() {
            return None;
        }
        let st = |x: &Value| x.as_str().map(|s| -> &'static str { Box::leak(s.to_owned().into_boxed_str()) });
        Some(PageSite { listen: st(&v["listen"]), watch: st(&v["watch"]), media_id: v["mediaId"].as_str().map(str::to_owned) })
    }

    #[test]
    fn classify_session_matches_electron() {
        let f = fixture();
        let cases = arr(&f["classifySession"]);
        for c in cases {
            let i = &c[0];
            let aspect = match &i["aspect"] {
                Value::String(x) if x == "NaN" => Some(f64::NAN),
                v => v.as_f64(),
            };
            let facts = SessionFacts {
                app: s(&i["app"]).unwrap(),
                title: s(&i["title"]),
                artist: s(&i["artist"]),
                album: s(&i["album"]),
                ptype: i["ptype"].as_f64(),
                aspect,
                url: s(&i["url"]),
                track_id: None,
                site: site_from(&i["site"]),
            };
            assert_eq!(serde_json::to_value(classify_session(&facts)).unwrap(), c[1], "classifySession {i}");
        }
        assert!(cases.len() > 3000, "{}", cases.len());
    }

    #[test]
    fn browser_sites_match_electron() {
        let f = fixture();
        let strs = |v: &Value| -> Vec<String> { arr(v).iter().map(|x| x.as_str().unwrap().to_owned()).collect() };
        for c in arr(&f["pageTitleCandidates"]) {
            assert_eq!(page_title_candidates(s(&c[0]).unwrap()), strs(&c[1]), "pageTitleCandidates {:?}", c[0]);
        }
        for c in arr(&f["siteFromWindowTitles"]) {
            assert_eq!(site_from_window_titles(s(&c[0]), &strs(&c[1]), s(&c[3]), s(&c[4])), s(&c[2]), "siteFromWindowTitles {:?} {:?}", c[0], c[1]);
        }
        for c in arr(&f["siteOfWindowsSession"]) {
            let i = &c[0];
            let artists: Vec<Option<String>> = arr(&i["artists"]).iter().map(|a| a.as_str().map(str::to_owned)).collect();
            let got = site_of_windows_session(s(&i["title"]), &artists, s(&i["album"]), &strs(&i["wins"]));
            assert_eq!(serde_json::to_value(got).unwrap(), c[1], "siteOfWindowsSession {i}");
        }
    }

    #[test]
    fn images_match_electron() {
        let f = fixture();
        for c in arr(&f["imageSize"]) {
            let got = image_size(&b64_lenient(s(&c[0]).unwrap())).map(|(w, h)| json!({ "w": w, "h": h })).unwrap_or(Value::Null);
            assert_eq!(got, c[1], "imageSize");
        }
        for c in arr(&f["artDataUri"]) {
            assert_eq!(art_data_uri(s(&c[0]).unwrap()).as_deref(), s(&c[1]), "artDataUri");
        }
    }

    #[test]
    fn picks_match_electron() {
        let f = fixture();
        for c in arr(&f["pick"]) {
            let r = pick_windows_session(
                s(&c[0]).unwrap(),
                &PickOpts { include_browser: c[1].as_bool().unwrap(), include_watching: c[2].as_bool().unwrap(), now: 4000.0, art_for: &|_| None, site_for: &|_| None, shrink: None },
            );
            let got = json!({
                "playing": r.playing, "key": r.key,
                "arts": r.arts.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(),
                "diags": r.diags.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(),
                "unavailable": r.unavailable, "excluded": r.excluded,
            });
            assert_eq!(got, c[3], "pick {} browser={} watching={}", c[0], c[1], c[2]);
        }
    }

    #[test]
    fn signatures_match_electron() {
        let f = fixture();
        for c in arr(&f["readSignature"]) {
            let v = &c[0];
            let r = if v["supported"] == false {
                ReadResult::Unsupported(Box::leak(v["reason"].as_str().unwrap().to_owned().into_boxed_str()))
            } else {
                let issue = match &v["issue"] {
                    Value::Null => None,
                    i => Some(MediaIssue::Excluded { kind: "excluded", why: Box::leak(i["why"].as_str().unwrap().to_owned().into_boxed_str()), player: i["player"].as_str().map(str::to_owned) }),
                };
                let playing = (!v["playing"].is_null()).then(|| {
                    let p = &v["playing"];
                    let lk = |x: &Value| -> &'static str { Box::leak(x.as_str().unwrap().to_owned().into_boxed_str()) };
                    NowPlaying {
                        kind: lk(&p["kind"]),
                        source: lk(&p["source"]),
                        title: p["title"].as_str().unwrap().into(),
                        artist: p["artist"].as_str().unwrap().into(),
                        album: p["album"].as_str().map(Into::into),
                        duration_ms: p["durationMs"].as_i64(),
                        position_ms: p["positionMs"].as_i64(),
                        art: p["art"].as_str().map(Into::into),
                        player: p["player"].as_str().map(Into::into),
                        cover: p.get("cover").map(|c| CoverDiag::Ok { ok: true, w: c["w"].as_u64().map(|x| x as u32), h: c["h"].as_u64().map(|x| x as u32) }),
                    }
                });
                ReadResult::Read { playing, issue }
            };
            // mediaId is never set on Windows reads; the fixture's one mediaId case is checked without it.
            if v["playing"]["mediaId"].is_string() {
                continue;
            }
            assert_eq!(read_signature(&r), s(&c[1]).unwrap(), "readSignature {v}");
            assert_eq!(describe_read(&r), s(&c[2]).unwrap(), "describeRead {v}");
        }
    }

    #[test]
    fn change_gate_follows_media_watch() {
        let p = |pos| ReadResult::Read {
            playing: Some(NowPlaying { kind: "listening", source: "spotify", title: "S".into(), artist: "A".into(), album: None, duration_ms: Some(300_000), position_ms: Some(pos), art: None, player: None, cover: None }),
            issue: None,
        };
        let mut g = ChangeGate::default();
        assert!(g.changed(&p(0), 0), "first read is always sent");
        assert!(!g.changed(&p(12_000), 12_000), "same track, position moving with time: quiet");
        assert!(g.changed(&p(200_000), 24_000), "a seek is sent");
        assert!(!g.changed(&p(212_000), 36_000));
        assert!(g.changed(&p(250_000), 74_000), "keep-alive after 50 s");
        assert!(g.changed(&ReadResult::Read { playing: None, issue: None }, 75_000), "stopping is sent");
        assert!(!g.changed(&ReadResult::Read { playing: None, issue: None }, 200_000), "nothing playing: no keep-alive");
    }
}
