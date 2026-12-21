//! Reddit posts for the unfurler (unfurl/reddit.ts; pure parsing).
//!
//! `www.reddit.com/oembed` works without auth (title, author, subreddit). The post's `.json` is
//! still tried (a sender on another network gets the picture, gallery, video, score and flags) and a
//! refusal falls back to the oEmbed card. v.redd.it's `fallback_url` is video-only, so readers play
//! it muted ("Open on Reddit for sound").

use super::text::{clean_text, re};
use super::timefmt::iso_from_epoch;
use super::youtube::urlencoding;
use serde_json::{Map, Value};

pub fn oembed_url(post_url: &str) -> String {
    format!("https://www.reddit.com/oembed?url={}", urlencoding(post_url))
}
pub fn json_url(id: &str) -> String {
    format!("https://www.reddit.com/comments/{}/.json?raw_json=1&limit=1", urlencoding(id))
}
/// The same post's .json on old.reddit.com (answers where www's is blocked; RECHECKED 2026-11-23).
pub fn old_json_url(id: &str) -> String {
    format!("https://old.reddit.com/comments/{}/.json?raw_json=1&limit=1", urlencoding(id))
}
pub fn api_host_allowed(h: &str) -> bool {
    h == "www.reddit.com" || h == "reddit.com" || h == "old.reddit.com"
}
pub fn image_host_allowed(h: &str) -> bool {
    // share.redd.it: the post page's own og:image (a picture of the post: its image, subreddit, votes).
    matches!(h, "i.redd.it" | "preview.redd.it" | "external-preview.redd.it" | "b.thumbs.redditmedia.com" | "a.thumbs.redditmedia.com" | "share.redd.it")
}
pub fn video_host_allowed(h: &str) -> bool {
    h == "v.redd.it"
}

#[derive(Debug, Clone, PartialEq)]
pub struct RedditImage {
    pub url: String,
    pub width: Option<i64>,
    pub height: Option<i64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RedditVideo {
    pub url: String,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub duration_s: Option<i64>,
    pub has_audio: bool,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct RedditFacts {
    pub title: Option<String>,
    pub author: Option<String>,
    pub sub: Option<String>,
    pub selftext: Option<String>,
    pub score: Option<i64>,
    pub comments: Option<i64>,
    pub nsfw: bool,
    pub spoiler: bool,
    pub created_at: Option<String>,
    pub images: Vec<RedditImage>,
    pub video: Option<RedditVideo>,
    /// A link post: the page it links to.
    pub link_url: Option<String>,
}

fn s(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str)
}
fn int(v: Option<&Value>) -> Option<i64> {
    v.and_then(Value::as_i64)
}
fn obj(v: Option<&Value>) -> Option<&Map<String, Value>> {
    v.and_then(Value::as_object)
}
fn host_url(v: Option<&Value>, ok: &dyn Fn(&str) -> bool) -> Option<String> {
    let raw = s(v)?;
    if raw.len() > 2048 {
        return None;
    }
    let u = url::Url::parse(&raw.replace("&amp;", "&")).ok()?;
    (u.scheme() == "https" && u.username().is_empty() && u.port().is_none() && ok(&u.host_str().unwrap_or("").to_ascii_lowercase())).then(|| u.to_string())
}
fn user(v: Option<&Value>) -> Option<String> {
    s(v).filter(|x| re!(r"^[A-Za-z0-9_-]{3,20}$").is_match(x) && *x != "[deleted]").map(str::to_owned)
}
fn sub(v: Option<&str>) -> Option<String> {
    v.filter(|x| re!(r"^[A-Za-z0-9_]{2,21}$").is_match(x)).map(str::to_owned)
}

/// oEmbed → title, author, subreddit.
pub fn parse_oembed(body: &str) -> Option<RedditFacts> {
    let j: Value = serde_json::from_str(body).ok()?;
    let o = j.as_object()?;
    let title = Some(clean_text(s(o.get("title")).unwrap_or(""), 300)).filter(|t| !t.is_empty());
    let author = user(o.get("author_name"));
    let sub_name = sub(re!(r#"href="https://www\.reddit\.com/r/([A-Za-z0-9_]{2,21})/""#).captures(s(o.get("html")).unwrap_or("")).map(|c| c.get(1).unwrap().as_str()));
    if title.is_none() && author.is_none() {
        return None;
    }
    Some(RedditFacts { title, author, sub: sub_name, ..Default::default() })
}

/// A gallery's pictures in the post's order (media_metadata + gallery_data).
fn gallery_images(post: &Map<String, Value>) -> Vec<RedditImage> {
    let Some(meta) = obj(post.get("media_metadata")) else { return vec![] };
    let order: &[Value] = match post.get("gallery_data").and_then(|g| g.get("items")) {
        Some(Value::Array(a)) => a,
        _ => &[],
    };
    let mut out = Vec::new();
    for it in order.iter().take(20) {
        let Some(id) = it.as_object().and_then(|o| s(o.get("media_id"))) else { continue };
        let Some(m) = obj(meta.get(id)) else { continue };
        if s(m.get("status")) != Some("valid") || !matches!(s(m.get("e")), Some("Image" | "AnimatedImage")) {
            continue;
        }
        let previews: Vec<&Map<String, Value>> = match m.get("p") {
            Some(Value::Array(a)) => a.iter().filter_map(Value::as_object).collect(),
            _ => vec![],
        };
        // A ~640 px rendition is plenty for a card (the sender re-encodes to 920 px at most).
        let pick = previews.iter().find(|p| int(p.get("x")).unwrap_or(0) >= 640).or(previews.last()).copied().or(obj(m.get("s")));
        let url = pick.and_then(|p| host_url(p.get("u").or(p.get("gif")), &image_host_allowed));
        if let (Some(url), Some(p)) = (url, pick) {
            out.push(RedditImage { url, width: int(p.get("x")), height: int(p.get("y")) });
        }
        if out.len() >= 4 {
            break;
        }
    }
    out
}

/// The post object out of `/comments/<id>/.json` (a two-listing array).
fn post_of(j: &Value) -> Option<&Map<String, Value>> {
    let first = match j {
        Value::Array(a) => a.first()?,
        other => other,
    };
    let children = first.get("data")?.get("children")?.as_array()?;
    let c = children.iter().find(|x| x.get("kind").and_then(Value::as_str) == Some("t3"))?;
    c.get("data")?.as_object()
}

pub fn parse_post_json(body: &str) -> Option<RedditFacts> {
    let j: Value = serde_json::from_str(body).ok()?;
    let p = post_of(&j)?;
    let mut images: Vec<RedditImage> = Vec::new();
    let mut video: Option<RedditVideo> = None;
    let rv = obj(p.get("secure_media").and_then(|m| m.get("reddit_video"))).or(obj(p.get("media").and_then(|m| m.get("reddit_video"))));
    if let (Some(true), Some(rv)) = (p.get("is_video").and_then(Value::as_bool), rv) {
        if let Some(url) = host_url(rv.get("fallback_url"), &video_host_allowed) {
            let d = int(rv.get("duration"));
            video = Some(RedditVideo { url, width: int(rv.get("width")), height: int(rv.get("height")), duration_s: d.filter(|d| *d > 0), has_audio: rv.get("has_audio") == Some(&Value::Bool(true)) });
        }
    }
    if p.get("is_gallery") == Some(&Value::Bool(true)) {
        images.extend(gallery_images(p));
    }
    let preview = p.get("preview").and_then(|pr| pr.get("images")).and_then(Value::as_array).and_then(|a| a.first()).and_then(Value::as_object);
    if images.is_empty() {
        let direct = host_url(p.get("url_overridden_by_dest").or(p.get("url")), &|h| h == "i.redd.it");
        let src = preview.and_then(|pv| obj(pv.get("source")));
        let res: Vec<&Map<String, Value>> = match preview.and_then(|pv| pv.get("resolutions")) {
            Some(Value::Array(a)) => a.iter().filter_map(Value::as_object).collect(),
            _ => vec![],
        };
        let mid = res.iter().find(|r| int(r.get("width")).unwrap_or(0) >= 640).copied().or(src);
        let direct_img = direct.as_ref().filter(|d| url::Url::parse(d).is_ok_and(|u| re!(r"(?i)\.(jpe?g|png|webp|gif)$").is_match(u.path())) && video.is_none());
        if let Some(d) = direct_img {
            images.push(RedditImage { url: d.clone(), width: src.and_then(|x| int(x.get("width"))), height: src.and_then(|x| int(x.get("height"))) });
        } else if let Some(mid) = mid {
            if let Some(url) = host_url(mid.get("url"), &image_host_allowed) {
                images.push(RedditImage { url, width: int(mid.get("width")), height: int(mid.get("height")) });
            }
        }
    }
    let created = p.get("created_utc").and_then(Value::as_f64).filter(|c| c.is_finite() && *c > 1.1e9);
    let link_url = if p.get("is_self") != Some(&Value::Bool(true)) && video.is_none() && images.is_empty() { host_url(p.get("url_overridden_by_dest").or(p.get("url")), &|_| true) } else { None };
    let selftext = s(p.get("selftext")).filter(|_| p.get("is_self") == Some(&Value::Bool(true))).map(|t| clean_text(t, 700)).filter(|t| !t.is_empty());
    Some(RedditFacts {
        title: Some(clean_text(s(p.get("title")).unwrap_or(""), 300)).filter(|t| !t.is_empty()),
        author: user(p.get("author")),
        sub: sub(s(p.get("subreddit"))),
        selftext,
        score: int(p.get("score")),
        comments: int(p.get("num_comments")),
        nsfw: p.get("over_18") == Some(&Value::Bool(true)),
        spoiler: p.get("spoiler") == Some(&Value::Bool(true)),
        created_at: created.map(|c| iso_from_epoch(c.floor() as i64)),
        images,
        video,
        link_url,
    })
}

#[cfg(test)]
mod tests {
    use super::super::fx::unfurl;
    use super::*;

    #[test]
    fn oembed_live_fixture() {
        let f = parse_oembed(unfurl!("providers/reddit-oembed.json")).unwrap();
        assert_eq!(f.title.as_deref(), Some("Heat index was 110 degrees so we offered him a cold drink. He went for a full body soak instead"));
        assert_eq!((f.author.as_deref(), f.sub.as_deref()), (Some("FootLoosePickleJuice"), Some("aww")));
    }

    #[test]
    fn video_post_with_its_poster() {
        let f = parse_post_json(unfurl!("providers/reddit-post-video.json")).unwrap();
        assert_eq!((f.sub.as_deref(), f.author.as_deref(), f.score, f.comments), (Some("aww"), Some("FootLoosePickleJuice"), Some(151032), Some(1906)));
        assert_eq!(f.created_at.as_deref(), Some("2018-07-19T16:40:18Z"));
        assert_eq!(f.video, Some(RedditVideo { url: "https://v.redd.it/zv89llsvexb11/DASH_720.mp4?source=fallback".into(), width: Some(406), height: Some(720), duration_s: Some(13), has_audio: true }));
        assert_eq!(f.images.len(), 1);
        assert!(f.images[0].url.contains("external-preview.redd.it") && !f.images[0].url.contains("&amp;"));
        assert!(!f.nsfw);
    }

    #[test]
    fn gallery_keeps_order_skips_failed_and_off_host_caps_at_four() {
        let f = parse_post_json(unfurl!("providers/reddit-post-gallery.json")).unwrap();
        let paths: Vec<String> = f.images.iter().map(|i| url::Url::parse(&i.url).unwrap().path().to_owned()).collect();
        assert_eq!(paths, ["/m3.png", "/m1.jpg", "/m2.jpg", "/m6.jpg"]);
        assert_eq!((f.images[1].width, f.images[1].height), (Some(640), Some(480)));
        assert!(f.spoiler);
    }

    #[test]
    fn self_post_nsfw_negative_score_deleted_author() {
        let f = parse_post_json(unfurl!("providers/reddit-post-self.json")).unwrap();
        assert_eq!((f.sub.as_deref(), f.nsfw, f.score, f.comments), (Some("AskReddit"), true, Some(-3), Some(0)));
        assert!(f.author.is_none());
        assert!(f.selftext.unwrap().starts_with("Long text post body."));
        assert!(f.images.is_empty());
    }

    #[test]
    fn block_page_and_junk_give_none() {
        assert!(parse_post_json("<body>blocked</body>").is_none());
        assert!(parse_post_json("[]").is_none());
        assert!(parse_oembed("{}").is_none());
    }

    #[test]
    fn host_policies() {
        assert!(video_host_allowed("v.redd.it") && !video_host_allowed("v.redd.it.evil.example"));
        assert!(image_host_allowed("i.redd.it") && !image_host_allowed("evil.example"));
        // old.reddit.com answers the post .json to the link-preview UA (rechecked 2026-11-23); share.redd.it is the post page's own og:image.
        assert!(api_host_allowed("www.reddit.com") && api_host_allowed("old.reddit.com") && !api_host_allowed("evil.example") && !api_host_allowed("old.reddit.com.evil.example"));
        assert!(image_host_allowed("share.redd.it") && !image_host_allowed("share.redd.it.evil.example"));
        assert_eq!(old_json_url("abc"), "https://old.reddit.com/comments/abc/.json?raw_json=1&limit=1");
    }
}
