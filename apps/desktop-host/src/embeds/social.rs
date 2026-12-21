//! Phase-4 provider adapters for the unfurler (unfurl/social.ts): Twitch, X / Twitter, TikTok,
//! Reddit. Each one fills a draft LinkEmbed from that provider's public, key-less endpoints and
//! fetches its pictures - on the SENDER's device, through the same guarded fetch as every unfurl
//! (`fetch.rs`), with a per-provider host allowlist on every hop.
//!
//! Fail soft: a provider that refuses or changed shape gives the best card it can (Twitch / TikTok
//! still get a player built from the link alone), never an error the composer would show.

use super::fetch::{fetch_image_pinned, fetch_text_pinned_ex, Net, TextExtra, TextFetchOptions, Ua};
use super::parse_page::{parse_page_meta, PageMeta};
use super::provider_links::*;
use super::{reddit, tiktok, twitch, x, Obj};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Clone, Debug, PartialEq)]
pub struct FetchedImage {
    pub bytes: Vec<u8>,
    pub mime: String,
}

/// What an adapter hands back: the draft (no pictures) + the pictures' bytes.
#[derive(Debug)]
pub struct SocialResult {
    pub embed: Value,
    pub image: Option<FetchedImage>,
    pub icon: Option<FetchedImage>,
    pub images: Vec<FetchedImage>,
    /// For the shared page fallback (`unfurl::with_page_fallback`): whether a read of the link's page is
    /// the real page (Twitch's generic app shell is not: its picture is the Twitch logo, not the clip).
    pub page_usable: Option<fn(&PageMeta) -> bool>,
}

impl SocialResult {
    fn bare(embed: Value) -> Self {
        SocialResult { embed, image: None, icon: None, images: vec![], page_usable: None }
    }
}

#[derive(Debug)]
pub enum Social {
    /// Not a phase-4 provider link.
    NotProvider,
    /// A provider link with nothing usable: the caller sends no embed.
    Nothing,
    Got(SocialResult),
}

pub struct SocialDeps<'a> {
    pub net: &'a Net,
    /// Pause before a retry (Twitch's shell); injectable for tests.
    pub sleep: &'a (dyn Fn(Duration) + Sync),
    pub timeout: Duration,
    pub html_max: usize,
    pub json_max: usize,
    pub image_max: usize,
}

type Host<'a> = &'a (dyn Fn(&str) -> bool + Sync);

impl SocialDeps<'_> {
    fn json(&self, url: &str, host: Host) -> Option<String> {
        self.json_ua(url, host, Ua::Browser)
    }

    fn json_ua(&self, url: &str, host: Host, ua: Ua) -> Option<String> {
        fetch_text_pinned_ex(
            self.net,
            url,
            &TextFetchOptions { accept: "application/json", allowed_types: &["application/json", "text/json", "text/javascript"], max_bytes: self.json_max, timeout: self.timeout, max_redirects: 3, truncate: false, host_allowed: Some(host) },
            &TextExtra { ua, ..Default::default() },
        )
        .ok()
        .map(|r| r.text)
    }

    fn html(&self, url: &str, host: Host) -> Option<(String, String)> {
        fetch_text_pinned_ex(
            self.net,
            url,
            &TextFetchOptions { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", allowed_types: &["text/html", "application/xhtml+xml"], max_bytes: self.html_max, timeout: self.timeout, max_redirects: 5, truncate: true, host_allowed: Some(host) },
            &TextExtra::default(),
        )
        .ok()
        .map(|r| (r.text, r.final_url))
    }

    fn pic(&self, url: Option<&str>, host: Host) -> Option<FetchedImage> {
        let url = url?;
        fetch_image_pinned(self.net, url, self.image_max, self.timeout, 5, Some(host)).ok().map(|(bytes, mime)| FetchedImage { bytes, mime })
    }
}

fn media_obj(url: &str, w: Option<u64>, h: Option<u64>, duration: Option<f64>, flag: Option<(&str, bool)>) -> Value {
    let mut o = Obj::new().set("url", url).set("mime", "video/mp4");
    if let (Some(w), Some(h)) = (w, h) {
        if w > 0 && h > 0 {
            o = o.set("width", w).set("height", h);
        }
    }
    if let Some(d) = duration.filter(|d| *d > 0.0) {
        o = o.set("duration_s", d);
    }
    if let Some((k, true)) = flag {
        o = o.set(k, true);
    }
    o.build()
}

// ── Twitch ─────────────────────────────────────────────────────────────────

fn twitch(url: &str, d: &SocialDeps) -> Option<SocialResult> {
    let r = twitch_ref_of(url)?;
    let mut page: Option<PageMeta> = None;
    let mut text = String::new();
    for attempt in 0..2 {
        if let Some((t, final_url)) = d.html(&twitch::page_url(&r), &twitch::page_host_allowed) {
            let p = parse_page_meta(&t, &final_url);
            if !twitch::is_generic_shell(&p) {
                page = Some(p);
                text = t;
                break;
            }
        }
        if attempt == 0 {
            (d.sleep)(Duration::from_millis(700));
        }
    }
    let facts = match &page {
        Some(p) => twitch::facts(p, &r, &text),
        None => twitch::facts(&PageMeta::default(), &r, ""),
    };
    let fallback = match &r {
        TwitchRef::Channel { login } => format!("{} on Twitch", facts.author.clone().unwrap_or_else(|| login.clone())),
        TwitchRef::Video { .. } => "Twitch video".into(),
        TwitchRef::Clip { .. } => "Twitch clip".into(),
    };
    let embed = Obj::new()
        .set("url", url)
        .set("kind", "player")
        .set("site", "Twitch")
        .set("player", json!({ "provider": "twitch", "id": twitch_player_id(&r) }))
        .set("title", facts.title.unwrap_or(fallback))
        .opt("author", facts.author)
        .opt("tag", facts.tag)
        .opt("description", if matches!(r, TwitchRef::Channel { .. }) { page.as_ref().and_then(|p| p.description.clone()) } else { None })
        .build();
    let usable: fn(&PageMeta) -> bool = |p| !twitch::is_generic_shell(p);
    let Some(img_url) = page.as_ref().and_then(|p| p.image.as_ref()).map(|i| i.url.clone()) else { return Some(SocialResult { page_usable: Some(usable), ..SocialResult::bare(embed) }) };
    // A channel's picture is its profile picture (square): the author's icon, not a video frame.
    let img = d.pic(Some(&img_url), &twitch::image_host_allowed);
    Some(if matches!(r, TwitchRef::Channel { .. }) { SocialResult { icon: img, page_usable: Some(usable), ..SocialResult::bare(embed) } } else { SocialResult { image: img, page_usable: Some(usable), ..SocialResult::bare(embed) } })
}

// ── X / Twitter ────────────────────────────────────────────────────────────

fn syndication_host(h: &str) -> bool {
    h == "cdn.syndication.twimg.com"
}
fn xoembed_host(h: &str) -> bool {
    h == "publish.x.com" || h == "publish.twitter.com"
}
fn pbs_host(h: &str) -> bool {
    h == "pbs.twimg.com"
}

fn x_post(url: &str, d: &SocialDeps) -> Option<SocialResult> {
    let r = x_status_ref_of(url)?;
    let t = d.json(&x::syndication_url(&r.id), &syndication_host).and_then(|b| x::parse_tweet_result(&b));
    let Some(t) = t else {
        // The oEmbed fallback: words only (no media, no avatar). A deleted tweet has neither.
        let o = d.json(&x::oembed_url(&r.id, r.handle.as_deref()), &xoembed_host)?;
        let (name, handle, text) = x::parse_x_oembed(&o)?;
        if text.is_empty() {
            return None;
        }
        return Some(SocialResult::bare(Obj::new().set("url", url).set("kind", "post").set("site", "X").set("author", name).set("author_handle", format!("@{handle}")).set("description", text).build()));
    };
    if t.text.is_empty() && t.video.is_none() && t.photos.is_empty() {
        return None;
    }
    let embed = Obj::new()
        .set("url", url)
        .set("kind", "post")
        .set("site", "X")
        .set("author", t.name.clone())
        .set("author_handle", format!("@{}", t.handle))
        .opt("description", Some(t.text.clone()).filter(|s| !s.is_empty()))
        .opt("published_at", t.created_at.clone())
        .opt("nsfw", t.sensitive.then_some(true))
        .opt("media", t.video.as_ref().map(|v| media_obj(&v.url, v.width, v.height, v.duration_s, Some(("loop", v.looped)))))
        .build();
    let (mut icon, mut poster) = (None, None);
    let mut photos: Vec<Option<FetchedImage>> = vec![];
    std::thread::scope(|s| {
        let a = s.spawn(|| d.pic(t.avatar_url.as_deref(), &pbs_host));
        let p = s.spawn(|| d.pic(t.video.as_ref().and_then(|v| v.poster.as_deref()), &pbs_host));
        let ph: Vec<_> = t.photos.iter().take(4).map(|m| s.spawn(|| d.pic(Some(&m.url), &pbs_host))).collect();
        icon = a.join().ok().flatten();
        poster = p.join().ok().flatten();
        photos = ph.into_iter().map(|h| h.join().ok().flatten()).collect();
    });
    Some(SocialResult { embed, image: poster, icon, images: photos.into_iter().flatten().collect(), page_usable: None })
}

// ── TikTok ─────────────────────────────────────────────────────────────────

fn tiktok_oembed_host(h: &str) -> bool {
    h == "www.tiktok.com"
}

/// `{ ...base, ...over }` where only the fields `over` defines win.
fn overlay(base: tiktok::TikTokFacts, over: tiktok::TikTokFacts) -> tiktok::TikTokFacts {
    tiktok::TikTokFacts {
        id: over.id.or(base.id),
        caption: over.caption.or(base.caption),
        author: over.author.or(base.author),
        handle: over.handle.or(base.handle),
        cover_url: over.cover_url.or(base.cover_url),
        avatar_url: over.avatar_url.or(base.avatar_url),
        width: over.width.or(base.width),
        height: over.height.or(base.height),
        duration_s: over.duration_s.or(base.duration_s),
        created_at: over.created_at.or(base.created_at),
    }
}

fn tiktok_post(url: &str, d: &SocialDeps) -> Option<SocialResult> {
    let r = tiktok_ref_of(url)?;
    let mut facts = d.json(&tiktok::oembed_url(url), &tiktok_oembed_host).and_then(|o| tiktok::parse_oembed(&o)).unwrap_or_default();
    let mut id = r.id.clone().or(facts.id.clone());
    if facts.caption.is_none() || facts.author.is_none() || facts.cover_url.is_none() || id.is_none() {
        if let Some((text, final_url)) = d.html(url, &tiktok::page_host_allowed) {
            let from_page = tiktok::parse_page(&text).unwrap_or_default();
            facts = overlay(from_page.clone(), facts);
            // The visible link's own id wins; a short link's comes from where it redirected.
            if r.id.is_none() {
                id = tiktok_ref_of(&final_url).and_then(|x| x.id).or(from_page.id).or(id);
            }
        }
    }
    // A short link whose video could not be found cannot get a player: no embed.
    let id = id?;
    let handle = facts.handle.clone().or(r.handle.clone());
    let author = facts.author.clone().or(handle.clone());
    let embed = Obj::new()
        .set("url", url)
        .set("kind", "player")
        .set("site", "TikTok")
        .set("player", json!({ "provider": "tiktok", "id": id }))
        .set("title", tiktok::title_of(facts.caption.as_deref()).unwrap_or_else(|| "TikTok video".into()))
        .opt("author", author)
        .opt("author_handle", handle.map(|h| format!("@{h}")))
        .opt("published_at", facts.created_at.clone())
        .build();
    let (mut image, mut icon) = (None, None);
    std::thread::scope(|s| {
        let a = s.spawn(|| d.pic(facts.cover_url.as_deref(), &tiktok::image_host_allowed));
        let b = s.spawn(|| d.pic(facts.avatar_url.as_deref(), &tiktok::image_host_allowed));
        image = a.join().ok().flatten();
        icon = b.join().ok().flatten();
    });
    Some(SocialResult { embed, image, icon, images: vec![], page_usable: None })
}

// ── Reddit ─────────────────────────────────────────────────────────────────

fn reddit_post(url: &str, d: &SocialDeps) -> Option<SocialResult> {
    let r = reddit_ref_of(url)?;
    let canonical = reddit_canonical_url(&r).unwrap_or_else(|| url.to_owned());
    let (mut o, mut j) = (None, None);
    std::thread::scope(|s| {
        let a = s.spawn(|| d.json(&reddit::oembed_url(&canonical), &reddit::api_host_allowed));
        let b = s.spawn(|| r.id.as_deref().and_then(|id| d.json(&reddit::json_url(id), &reddit::api_host_allowed)));
        o = a.join().ok().flatten();
        j = b.join().ok().flatten();
    });
    let base = o.and_then(|b| reddit::parse_oembed(&b));
    let mut full = j.and_then(|b| reddit::parse_post_json(&b));
    if full.is_none() {
        if let Some(id) = r.id.as_deref() {
            // www.reddit.com refuses the post .json to many networks (403 "blocked by network security");
            // old.reddit.com answers it to the link-preview UA (checked live 2026-11-23).
            full = d.json_ua(&reddit::old_json_url(id), &reddit::api_host_allowed, Ua::Preview).and_then(|b| reddit::parse_post_json(&b));
        }
    }
    let (bt, bf) = (base.clone().unwrap_or_default(), full.clone().unwrap_or_default());
    let title = bf.title.clone().or(bt.title);
    let author = bf.author.clone().or(bt.author);
    let sub = bf.sub.clone().or(bt.sub).or(r.sub.clone());
    if title.is_none() && author.is_none() {
        return None;
    }
    let video = full.as_ref().and_then(|f| f.video.clone());
    let embed = Obj::new()
        .set("url", url)
        .set("kind", "post")
        .set("site", "Reddit")
        .opt("title", title)
        .opt("author", sub.map(|s| format!("r/{s}")))
        .opt("author_handle", author.map(|a| format!("u/{a}")))
        .opt("description", bf.selftext.clone())
        .opt("published_at", bf.created_at.clone())
        .opt("score", bf.score)
        .opt("comments", bf.comments)
        .opt("nsfw", bf.nsfw.then_some(true))
        .opt("spoiler", bf.spoiler.then_some(true))
        // fallback_url is Reddit's video-only rendition, whatever has_audio says.
        .opt("media", video.as_ref().map(|v| media_obj(&v.url, v.width.map(|x| x as u64), v.height.map(|x| x as u64), v.duration_s.map(|x| x as f64), Some(("no_audio", true)))))
        .build();
    let imgs = bf.images.clone();
    let mut got: Vec<Option<FetchedImage>> = vec![];
    std::thread::scope(|s| {
        let hs: Vec<_> = imgs.iter().take(4).map(|i| s.spawn(|| d.pic(Some(&i.url), &reddit::image_host_allowed))).collect();
        got = hs.into_iter().map(|h| h.join().ok().flatten()).collect();
    });
    let got: Vec<FetchedImage> = got.into_iter().flatten().collect();
    // A video's preview picture is its poster, not a gallery picture.
    if video.is_some() {
        return Some(SocialResult { image: got.into_iter().next(), ..SocialResult::bare(embed) });
    }
    Some(SocialResult { images: got, ..SocialResult::bare(embed) })
}

/// The provider adapter for `url`, if it is one of them.
pub fn unfurl_social(url: &str, d: &SocialDeps) -> Social {
    let run = |f: fn(&str, &SocialDeps) -> Option<SocialResult>| f(url, d).map_or(Social::Nothing, Social::Got);
    if twitch_ref_of(url).is_some() {
        return run(twitch);
    }
    if x_status_ref_of(url).is_some() {
        return run(x_post);
    }
    if tiktok_ref_of(url).is_some() {
        return run(tiktok_post);
    }
    if reddit_ref_of(url).is_some() {
        return run(reddit_post);
    }
    Social::NotProvider
}
