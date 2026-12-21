//! X / Twitter tweets for the unfurler (unfurl/x.ts; pure parsing).
//!
//! `cdn.syndication.twimg.com/tweet-result` (the endpoint X's own embed widget uses; no key, no
//! cookie) gives the author, text, photos and video variants; `publish.x.com/oembed` is the words-only
//! fallback. The x.com page itself returns no tweet metadata to a logged-out client, so it is never
//! fetched.

use super::text::{clean_text, re};
use super::timefmt::{epoch_from_iso, iso_from_epoch};
use super::youtube::urlencoding;
use serde_json::{Map, Value};

#[derive(Debug, Clone, PartialEq)]
pub struct TweetMedia {
    pub url: String,
    pub width: Option<u64>,
    pub height: Option<u64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TweetVideo {
    pub url: String,
    pub width: Option<u64>,
    pub height: Option<u64>,
    pub duration_s: Option<f64>,
    pub poster: Option<String>,
    pub looped: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TweetFacts {
    pub id: String,
    pub name: String,
    pub handle: String,
    pub avatar_url: Option<String>,
    /// Plain text: t.co links expanded, the trailing media link removed.
    pub text: String,
    pub created_at: Option<String>,
    pub photos: Vec<TweetMedia>,
    pub video: Option<TweetVideo>,
    pub sensitive: bool,
}

/// JavaScript's `Number.prototype.toString(36)` for a finite non-negative double (V8's
/// `DoubleToRadixCString`: the shortest digit string that round-trips).
pub fn js_radix36(value: f64) -> String {
    const CHARS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let radix = 36.0_f64;
    let mut integer = value.floor();
    let mut fraction = value - integer;
    let next = |v: f64| f64::from_bits(v.to_bits() + 1);
    let mut delta = 0.5 * (next(value) - value);
    delta = delta.max(next(0.0));
    let mut frac: Vec<u8> = Vec::new();
    if fraction >= delta {
        loop {
            fraction *= radix;
            delta *= radix;
            let digit = fraction as usize;
            frac.push(CHARS[digit]);
            fraction -= digit as f64;
            if (fraction > 0.5 || (fraction == 0.5 && (digit & 1) == 1)) && fraction + delta > 1.0 {
                // Round up, carrying through the digits already written.
                loop {
                    match frac.pop() {
                        None => {
                            integer += 1.0;
                            break;
                        }
                        Some(c) => {
                            let d = if c > b'9' { (c - b'a' + 10) as usize } else { (c - b'0') as usize };
                            if d + 1 < 36 {
                                frac.push(CHARS[d + 1]);
                                break;
                            }
                        }
                    }
                }
                break;
            }
            if fraction < delta {
                break;
            }
        }
    }
    let mut int_digits: Vec<u8> = Vec::new();
    loop {
        let rem = integer % radix;
        int_digits.push(CHARS[rem as usize]);
        integer = (integer - rem) / radix;
        if integer <= 0.0 {
            break;
        }
    }
    int_digits.reverse();
    let mut out = String::from_utf8(int_digits).unwrap();
    if !frac.is_empty() {
        out.push('.');
        out.push_str(std::str::from_utf8(&frac).unwrap());
    }
    out
}

/// The `token` X's embed widget sends with tweet-result (derived from the id).
pub fn syndication_token(id: &str) -> String {
    let n: f64 = id.parse().unwrap_or(0.0);
    let s = js_radix36(n / 1e15 * std::f64::consts::PI);
    s.chars().filter(|c| *c != '0' && *c != '.').collect()
}

pub fn syndication_url(id: &str) -> String {
    format!("https://cdn.syndication.twimg.com/tweet-result?id={}&token={}&lang=en", urlencoding(id), syndication_token(id))
}

pub fn oembed_url(id: &str, handle: Option<&str>) -> String {
    let status = format!("https://x.com/{}/status/{id}", handle.unwrap_or("i"));
    format!("https://publish.x.com/oembed?url={}&omit_script=1&dnt=true", urlencoding(&status))
}

fn s(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str)
}

fn https_on(v: Option<&Value>, ok: fn(&str) -> bool) -> Option<String> {
    let raw = s(v)?;
    if raw.len() > 2048 {
        return None;
    }
    let u = url::Url::parse(raw).ok()?;
    (u.scheme() == "https" && u.username().is_empty() && u.port().is_none() && ok(&u.host_str().unwrap_or("").to_ascii_lowercase())).then(|| u.to_string())
}

fn is_pbs(h: &str) -> bool {
    h == "pbs.twimg.com"
}
fn is_video(h: &str) -> bool {
    h == "video.twimg.com"
}

/// A bigger avatar than the 48 px `_normal` one (X serves _200x200 for the same picture).
fn avatar_of(v: Option<&Value>) -> Option<String> {
    let u = https_on(v, is_pbs)?;
    Some(re!(r"(?i)_normal(\.[a-z]{3,4})$").replace(&u, "_200x200$1").into_owned())
}

/// A photo's URL at a card-sized rendition.
fn photo_url(v: Option<&Value>) -> Option<String> {
    let u = https_on(v, is_pbs)?;
    let mut p = url::Url::parse(&u).ok()?;
    if let Some(m) = re!(r"(?i)\.(jpg|jpeg|png|webp)$").captures(p.path()) {
        let ext = m[1].to_ascii_lowercase();
        let ext = if ext == "jpeg" { "jpg".to_owned() } else { ext };
        let base = p.path()[..p.path().len() - m[0].len()].to_owned();
        p.set_path(&base);
        p.set_query(Some(&format!("format={ext}&name=medium")));
    }
    Some(p.to_string())
}

/// Text as shown: within display_text_range, t.co links expanded, &amp; etc. decoded.
fn tweet_text(j: &Map<String, Value>) -> String {
    let mut text: String = s(j.get("text")).unwrap_or("").to_owned();
    if let Some(Value::Array(range)) = j.get("display_text_range") {
        let chars: Vec<char> = text.chars().collect();
        if let Some(end) = range.get(1).and_then(Value::as_f64) {
            if end >= 0.0 && end <= chars.len() as f64 {
                let start = range.first().and_then(Value::as_f64).filter(|x| *x > 0.0).unwrap_or(0.0) as usize;
                let end = end as usize;
                text = if start <= end { chars[start..end].iter().collect() } else { String::new() };
            }
        }
    }
    if let Some(Value::Object(ents)) = j.get("entities") {
        if let Some(Value::Array(urls)) = ents.get("urls") {
            for e in urls {
                let Value::Object(e) = e else { continue };
                if let (Some(short), Some(full)) = (s(e.get("url")), s(e.get("expanded_url"))) {
                    if !short.is_empty() && re!(r"^https?://").is_match(full) {
                        text = text.replace(short, full);
                    }
                }
            }
        }
    }
    // Any remaining t.co link is the media link (or a quoted tweet's): it says nothing a reader can use.
    text = re!(r"https?://t\.co/[A-Za-z0-9]+").replace_all(&text, "").into_owned();
    text = text.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'");
    text.trim().to_owned()
}

/// The best mp4 for an inline player: the highest bitrate up to ~2.5 Mb/s (720p), else the smallest.
fn pick_mp4(variants: Option<&Value>) -> Option<String> {
    let Some(Value::Array(vs)) = variants else { return None };
    let mut mp4s: Vec<(String, u64)> = vs
        .iter()
        .filter_map(|v| {
            let o = v.as_object()?;
            let url = https_on(o.get("url").or(o.get("src")), is_video)?;
            let ty = s(o.get("content_type").or(o.get("type")))?;
            let bitrate = o.get("bitrate").and_then(Value::as_u64).unwrap_or(0);
            (ty == "video/mp4").then_some((url, bitrate))
        })
        .collect();
    if mp4s.is_empty() {
        return None;
    }
    let mut ok: Vec<(String, u64)> = mp4s.iter().filter(|v| v.1 <= 2_600_000).cloned().collect();
    ok.sort_by_key(|v| std::cmp::Reverse(v.1));
    if let Some(v) = ok.into_iter().next() {
        return Some(v.0);
    }
    mp4s.sort_by_key(|v| v.1);
    Some(mp4s.remove(0).0)
}

fn iso(v: Option<&Value>) -> Option<String> {
    epoch_from_iso(s(v)?).map(iso_from_epoch)
}

fn dim(v: Option<&Value>) -> Option<u64> {
    v.and_then(Value::as_f64).filter(|x| *x >= 0.0).map(|x| x as u64)
}

/// tweet-result JSON → facts; None for a tombstone, an error page, or anything unexpected.
pub fn parse_tweet_result(body: &str) -> Option<TweetFacts> {
    let j: Value = serde_json::from_str(body).ok()?;
    let j = j.as_object()?;
    if s(j.get("__typename")) != Some("Tweet") {
        return None;
    }
    let user = j.get("user").and_then(Value::as_object);
    let id = s(j.get("id_str"))?;
    let handle = s(user.and_then(|u| u.get("screen_name")))?;
    if !re!(r"^\d{1,20}$").is_match(id) || !re!(r"^[A-Za-z0-9_]{1,15}$").is_match(handle) {
        return None;
    }
    let mut photos = Vec::new();
    let mut video: Option<TweetVideo> = None;
    if let Some(Value::Array(ms)) = j.get("mediaDetails") {
        for m in ms.iter().take(4) {
            let Some(m) = m.as_object() else { continue };
            let info = m.get("original_info").and_then(Value::as_object);
            let width = dim(info.and_then(|i| i.get("width")));
            let height = dim(info.and_then(|i| i.get("height")));
            let ty = s(m.get("type"));
            if ty == Some("photo") {
                if let Some(url) = photo_url(m.get("media_url_https")) {
                    photos.push(TweetMedia { url, width, height });
                }
            } else if matches!(ty, Some("video" | "animated_gif")) && video.is_none() {
                let vi = m.get("video_info").and_then(Value::as_object);
                let Some(url) = pick_mp4(vi.and_then(|v| v.get("variants"))) else { continue };
                let ms = vi.and_then(|v| v.get("duration_millis")).and_then(Value::as_f64).unwrap_or(0.0);
                video = Some(TweetVideo {
                    url,
                    width,
                    height,
                    looped: ty == Some("animated_gif"),
                    duration_s: (ms > 0.0).then(|| (ms / 10.0).round() / 100.0),
                    poster: https_on(m.get("media_url_https"), is_pbs),
                });
            }
        }
    }
    let name = clean_text(s(user.and_then(|u| u.get("name"))).unwrap_or(handle), 120);
    Some(TweetFacts {
        id: id.to_owned(),
        name: if name.is_empty() { handle.to_owned() } else { name },
        handle: handle.to_owned(),
        avatar_url: avatar_of(user.and_then(|u| u.get("profile_image_url_https"))),
        text: tweet_text(j),
        created_at: iso(j.get("created_at")),
        photos,
        video,
        sensitive: j.get("possibly_sensitive") == Some(&Value::Bool(true)),
    })
}

fn decode_oembed_entities(t: &str) -> String {
    let t = t.replace("&mdash;", "—").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'");
    re!(r"&#(\d{1,6});")
        .replace_all(&t, |c: &regex::Captures| match c[1].parse::<u32>().ok().filter(|n| *n > 0 && *n < 0x110000).and_then(char::from_u32) {
            Some(ch) => ch.to_string(),
            None => String::new(),
        })
        .into_owned()
}

/// publish.x.com oEmbed → name, handle and text (the first <p> of the blockquote, tags dropped).
/// Only ever turned into plain text here.
pub fn parse_x_oembed(body: &str) -> Option<(String, String, String)> {
    let j: Value = serde_json::from_str(body).ok()?;
    let o = j.as_object()?;
    let name = clean_text(s(o.get("author_name")).unwrap_or(""), 120);
    let handle = url::Url::parse(s(o.get("author_url")).unwrap_or("")).ok().and_then(|u| u.path().split('/').find(|x| !x.is_empty()).map(str::to_owned));
    let handle = handle.filter(|h| re!(r"^[A-Za-z0-9_]{1,15}$").is_match(h));
    if name.is_empty() {
        return None;
    }
    let handle = handle?;
    let html = s(o.get("html")).unwrap_or("");
    let p = re!(r"(?is)<p\b[^>]*>(.*?)</p>").captures(html).map_or("", |c| c.get(1).unwrap().as_str()).to_owned();
    let p = re!(r"(?i)<br\s*/?>").replace_all(&p, "\n").into_owned();
    let p = re!(r"<[^>]*>").replace_all(&p, "").into_owned();
    let text = re!(r"https?://t\.co/[A-Za-z0-9]+").replace_all(&decode_oembed_entities(&p), "").trim().to_owned();
    Some((name, handle, text))
}

#[cfg(test)]
mod tests {
    use super::super::fx::unfurl;
    use super::*;

    fn fx_video() -> &'static str {
        unfurl!("providers/x-video.json")
    }

    #[test]
    fn radix36_matches_javascript() {
        // Known JS results: (0.5).toString(36) = "0.i", (255).toString(36) = "73", (1/3).toString(36) = "0.c".
        assert_eq!(js_radix36(0.5), "0.i");
        assert_eq!(js_radix36(255.0), "73");
        assert_eq!(js_radix36(1.0 / 3.0), "0.c");
    }

    #[test]
    fn token_matches_the_one_the_embed_widget_sends() {
        assert_eq!(syndication_token("20"), "6dq1a2xwd93");
        assert!(syndication_url("20").ends_with("&token=6dq1a2xwd93&lang=en"));
    }

    #[test]
    fn video_tweet() {
        let t = parse_tweet_result(fx_video()).unwrap();
        assert_eq!((t.id.as_str(), t.name.as_str(), t.handle.as_str()), ("1585341984679469056", "Elon Musk", "elonmusk"));
        assert_eq!(t.text, "Entering Twitter HQ – let that sink in!");
        assert_eq!(t.created_at.as_deref(), Some("2022-10-26T18:45:58Z"));
        assert!(!t.sensitive && t.photos.is_empty());
        let a = t.avatar_url.unwrap();
        assert!(a.starts_with("https://pbs.twimg.com/profile_images/") && a.ends_with("_200x200.jpg"), "{a}");
        let v = t.video.unwrap();
        assert_eq!((v.width, v.height, v.duration_s, v.looped), (Some(1920), Some(1080), Some(9.3), false));
        assert_eq!(v.url, "https://video.twimg.com/ext_tw_video/1585341912877146112/pu/vid/1280x720/cwj11yOgYZ05R_sY.mp4?tag=14");
        assert!(v.poster.unwrap().starts_with("https://pbs.twimg.com/"));
    }

    #[test]
    fn gif_photo_tombstone_and_junk() {
        let g = parse_tweet_result(unfurl!("providers/x-gif.json")).unwrap().video.unwrap();
        assert_eq!(g.url, "https://video.twimg.com/tweet_video/EAZ-JyTXkAEtZeH.mp4");
        assert!(g.looped);
        let p = parse_tweet_result(unfurl!("providers/x-photo.json")).unwrap();
        assert_eq!(p.photos.len(), 1);
        let u = &p.photos[0].url;
        assert!(u.starts_with("https://pbs.twimg.com/media/") && u.ends_with("?format=jpg&name=medium") && u.matches('?').count() == 1, "{u}");
        assert_eq!(p.text, "Sunsets don't get much better than this one over @GrandTetonNPS. #nature #sunset");
        assert!(p.video.is_none());
        assert!(parse_tweet_result(unfurl!("providers/x-tombstone.json")).is_none());
        assert!(parse_tweet_result("<!DOCTYPE html><html></html>").is_none());
        assert!(parse_tweet_result(r#"{"__typename":"Tweet","id_str":"1","user":{"screen_name":"bad handle!"}}"#).is_none());
    }

    #[test]
    fn media_on_any_host_but_xs_own_is_dropped() {
        let swapped = fx_video().replace("video.twimg.com", "evil.example").replace("pbs.twimg.com/profile_images", "evil.example/profile_images");
        let t = parse_tweet_result(&swapped).unwrap();
        assert!(t.video.is_none());
        assert!(t.avatar_url.is_none());
    }

    #[test]
    fn oembed_fallback_words_only() {
        assert_eq!(parse_x_oembed(unfurl!("providers/x-oembed.json")), Some(("jack".into(), "jack".into(), "just setting up my twttr".into())));
        let body = serde_json::json!({ "author_name": "a", "author_url": "https://x.com/a", "html": "<blockquote><p>hi <b>there</b><script>x</script> &amp; bye</p></blockquote>" }).to_string();
        assert_eq!(parse_x_oembed(&body), Some(("a".into(), "a".into(), "hi therex & bye".into())));
        assert_eq!(parse_x_oembed("{}"), None);
    }
}
