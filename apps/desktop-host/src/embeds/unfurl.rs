//! The sender-side unfurler (unfurl/unfurl.ts). docs/plans/embeds.md section 2, 5.
//!
//! When the person composing a message has a link in it (and "Generate link previews" is on), the
//! renderer asks the host to build a preview. The host - on the SENDER's device, never the server and
//! never a receiver - visits the link and returns a draft LinkEmbed (packages/shared link-embeds.ts) plus
//! the preview image's raw bytes. The renderer re-encodes the image, encrypts it like any attachment and
//! puts the result inside the end-to-end encrypted message.
//!
//! Fetch rules (all in `fetch.rs`): https only, at most 5 redirects, every hop re-checked; every DNS
//! answer checked against private / loopback / link-local / CGNAT / ULA ranges and the connection pinned
//! to the checked address; no cookies, no auth headers, no referrer; a generic UA; 4 s per request; a page
//! is read only until its `</head>` arrives (and at most 1 MB), a provider page to 512 KB, oEmbed JSON
//! <= 64 KB, images <= 5 MB (refused outright when larger, and only image/{jpeg,png,webp,gif,avif}), site
//! icons <= 1 MB sniffed by their bytes (PNG / JPEG / GIF / WebP / ICO; never SVG). Pages are read with
//! the link-preview UA first, then once with the browser UA when that got nothing; a challenge / block
//! page ("Just a moment...", AWS WAF, a captcha) is never used as the page.
//!
//! Which links get what:
//! - YouTube: oEmbed (title, channel) + i.ytimg.com thumbnail; the page is not fetched while those answer.
//! - Twitch, X, TikTok, Reddit: `social.rs`.
//! - Medal, Streamable, Imgur pages, Tenor: the clip page (provider hosts only on every hop). Tenor is a
//!   GIF: its media is marked `loop` and carries the file's real width / height.
//! - Giphy, Imgur .gifv: the GIF's file from the link's own pattern (no page read), marked `loop`.
//! - media files (embeds-media-everywhere): decided by their BYTES (`media_probe`), never by the extension
//!   alone: a link whose PATH ends in a media extension (the query is ignored), an expiring / signed link,
//!   or a link that answers a page read with an image / video. kind `image` or `video` (a short silent one
//!   is `loop`) at the file's real size. An EXPIRING link gets a `copy` offer; a dead link (404) gets the
//!   minimal card. KLIPY's media files are never fetched.
//! - pages with their own media (`page_media`): a KLIPY page -> KLIPY's GIF reference; a page with a video
//!   file (og:video ..., any host) -> a video embed; a GIF site's page -> its GIF.
//! - anything else: OpenGraph / Twitter / JSON-LD / <title> / meta description, plus the page's oEmbed
//!   when the page itself lacks a title or image, plus the site's icon. kind `card`. EVERY such link gets
//!   a card: a page with no metadata, a bot wall, an error status or an unreachable host still gets the
//!   minimal one (site = the host, plus the site's icon when the site answered).
//!
//! A web page that was read fine but gave no picture comes back with `snapshot: true`: the sender's app
//! then takes a snapshot of the page in a locked-down hidden window (`page_snapshot`) as the picture.

use super::clip_links::{clip_link_of, page_host_allowed, ClipProvider};
use super::clip_page::{clip_title, parse_clip_page};
use super::fetch::{assert_https_url_shape, fetch_image_pinned_ua, fetch_text_pinned, fetch_text_pinned_ex, http_status_of, open_pinned, unexpected_type_of, HostPolicy, Net, OpenOptions, TextExtra, TextFetchOptions, Ua};
use super::media_probe::{probe_media, Probe, ProbeResult, PROBE_BYTES, PROBE_TIMEOUT};
use super::music::{is_soundcloud_host, music_facts_from_head, music_service_of, soundcloud_facts, wave_from_json, MusicService, WAVE_HOST};
use super::media_sniff::{is_expiring_media_url, is_short_loop, MediaFacts};
use super::page_media::{is_gif_page_host, is_klipy_page_url, page_media};
use super::parse_page::{body_picture, body_picture_stop, default_favicon_url, icon_candidates, is_bot_wall, is_drive_file_page, parse_oembed_json, parse_page_meta, IconCandidate, PageImage, PageMeta};
use super::providers::{medal_facts, youtube_ref_of, youtube_thumb_candidates};
use super::social::{unfurl_social, FetchedImage, Social, SocialDeps};
use super::text::re;
use super::{youtube, Obj};
use serde_json::{json, Value};
use std::io::Read;
use std::time::{Duration, Instant};

pub const TIMEOUT: Duration = Duration::from_secs(4);
pub const MAX_REDIRECTS: usize = 5;
/// A provider page (Twitch, TikTok, a clip page) read up to here.
pub const HTML_MAX_BYTES: usize = 512 * 1024;
/// A page read for its preview: up to `</head>`, at most this much.
pub const HEAD_MAX_BYTES: usize = 1024 * 1024;
pub const OEMBED_MAX_BYTES: usize = 64 * 1024;
pub const IMAGE_MAX_BYTES: usize = 5 * 1024 * 1024;
/// A site icon (an .ico with a 256 px bitmap is ~270 KB).
pub const ICON_MAX_BYTES: usize = 1024 * 1024;
/// Site icons tried per page (its best ones, then /favicon.ico).
pub const ICON_TRIES: usize = 3;

/// The sender attaches copies up to these sizes (packages/shared LINK_EMBED_MEDIA_COPY_MAX_BYTES).
pub const COPY_MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;
pub const COPY_MAX_VIDEO_BYTES: u64 = 25 * 1024 * 1024;

pub fn copy_cap_for(mime: &str) -> u64 {
    if mime.starts_with("image/") {
        COPY_MAX_IMAGE_BYTES
    } else {
        COPY_MAX_VIDEO_BYTES
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    Invalid,
    Local,
    Empty,
    Failed,
}

impl Reason {
    pub fn as_str(self) -> &'static str {
        match self {
            Reason::Invalid => "invalid",
            Reason::Local => "local",
            Reason::Empty => "empty",
            Reason::Failed => "failed",
        }
    }
}

/// The sender may attach a copy of the media (an expiring / signed media URL within the cap for its type).
#[derive(Debug, Clone, PartialEq)]
pub struct CopyOffer {
    pub media_url: String,
    pub mime: String,
    pub bytes: Option<u64>,
}

#[derive(Debug, Default)]
pub struct Unfurled {
    /// The LinkEmbed minus its pictures, which the renderer builds from `image` / `icon` / `images`.
    pub embed: Value,
    /// The preview picture (thumbnail / poster).
    pub image: Option<FetchedImage>,
    /// The author's picture (a tweet's avatar, a TikTok author, a Twitch channel); on a card, the SITE's icon.
    pub icon: Option<FetchedImage>,
    /// A post's pictures in order (a tweet's photos, a Reddit gallery), at most 4.
    pub images: Vec<FetchedImage>,
    /// A real web page read fine but with no picture of its own: the renderer may ask for a snapshot of it.
    pub snapshot: bool,
    /// The link is a page the renderer may still ask a snapshot of when every earlier picture failed it.
    pub snapshotable: bool,
    pub copy: Option<CopyOffer>,
}

impl Unfurled {
    fn of(embed: Value) -> Self {
        Unfurled { embed, ..Default::default() }
    }
}

pub type UnfurlResult = Result<Unfurled, Reason>;

fn clip_site(p: ClipProvider) -> &'static str {
    match p {
        ClipProvider::Medal => "Medal",
        ClipProvider::Streamable => "Streamable",
        ClipProvider::Imgur => "Imgur",
        ClipProvider::Tenor => "Tenor",
        ClipProvider::Giphy => "GIPHY",
    }
}

fn clip_noun(p: ClipProvider) -> &'static str {
    match p {
        ClipProvider::Medal => "Medal clip",
        ClipProvider::Streamable => "Streamable video",
        ClipProvider::Imgur => "Imgur video",
        ClipProvider::Tenor => "Tenor GIF",
        ClipProvider::Giphy => "GIPHY GIF",
    }
}

fn video_mime(u: &str) -> &'static str {
    let p = url::Url::parse(u).map(|u| u.path().to_ascii_lowercase()).unwrap_or_default();
    if p.ends_with(".webm") {
        "video/webm"
    } else if p.ends_with(".mov") {
        "video/quicktime"
    } else {
        "video/mp4"
    }
}

fn host_label(u: &str) -> String {
    url::Url::parse(u).ok().and_then(|u| u.host_str().map(|h| h.strip_prefix("www.").unwrap_or(h).to_owned())).unwrap_or_default()
}

fn image(net: &Net, url: &str, ua: Ua) -> Result<FetchedImage, String> {
    fetch_image_pinned_ua(net, url, IMAGE_MAX_BYTES, TIMEOUT, MAX_REDIRECTS, None, ua).map(|(bytes, mime)| FetchedImage { bytes, mime })
}

fn first_image(net: &Net, candidates: &[Option<&str>], ua: Ua) -> Option<FetchedImage> {
    candidates.iter().flatten().find_map(|u| image(net, u, ua).ok())
}

// ── Site icons ─────────────────────────────────────────────────────────────

/// The real format of icon bytes (servers label .ico every which way, so the bytes decide). Never SVG / HTML.
pub fn sniff_icon_mime(b: &[u8]) -> Option<&'static str> {
    if b.len() >= 8 && b[..4] == [0x89, 0x50, 0x4e, 0x47] {
        return Some("image/png");
    }
    if b.len() >= 3 && b[..3] == [0xff, 0xd8, 0xff] {
        return Some("image/jpeg");
    }
    if b.len() >= 6 && b[..4] == [0x47, 0x49, 0x46, 0x38] {
        return Some("image/gif");
    }
    if b.len() >= 12 && b[..4] == [0x52, 0x49, 0x46, 0x46] && b[8..12] == [0x57, 0x45, 0x42, 0x50] {
        return Some("image/webp");
    }
    // ICO: reserved 0, type 1, 1..64 pictures.
    let count = if b.len() >= 6 { b[4] as u32 | ((b[5] as u32) << 8) } else { 0 };
    if b.len() >= 22 && b[..4] == [0, 0, 1, 0] && (1..=64).contains(&count) {
        return Some("image/x-icon");
    }
    None
}

const ICON_TYPES: &[&str] = &["", "image/x-icon", "image/vnd.microsoft.icon", "image/ico", "image/icon", "image/png", "image/jpeg", "image/gif", "image/webp", "application/octet-stream", "binary/octet-stream", "text/plain"];

/// One site icon under the rules above (its bytes sniffed; SVG / HTML refused).
pub fn fetch_icon_pinned(net: &Net, url: &str, ua: Ua, timeout: Duration) -> Result<FetchedImage, String> {
    let started = Instant::now();
    let opened = open_pinned(
        net,
        url,
        &OpenOptions { headers: vec![("Accept".into(), "image/avif,image/webp,image/png,image/x-icon,image/*;q=0.9,*/*;q=0.1".into())], max_redirects: MAX_REDIRECTS, headers_timeout: timeout, read_timeout: Some(timeout), overall: Some(timeout), host_allowed: None, ua },
    )?;
    let resp = opened.resp;
    if !(200..300).contains(&resp.status) {
        return Err(format!("HTTP {}", resp.status));
    }
    if !ICON_TYPES.contains(&resp.content_type().as_str()) {
        return Err("Not an icon".into());
    }
    if resp.header("content-length").parse::<usize>().is_ok_and(|n| n > ICON_MAX_BYTES) {
        return Err("Icon too large".into());
    }
    let mut buf = Vec::new();
    resp.body.take(ICON_MAX_BYTES as u64 + 1).read_to_end(&mut buf).map_err(|_| "read failed".to_string())?;
    if buf.len() > ICON_MAX_BYTES {
        return Err("Icon too large".into());
    }
    if started.elapsed() > timeout {
        return Err("Request timed out".into());
    }
    let mime = sniff_icon_mime(&buf).ok_or("Not an icon")?;
    Ok(FetchedImage { bytes: buf, mime: mime.into() })
}

/// The first of a page's icons that fetches as a raster image, within one overall deadline.
pub fn first_icon(net: &Net, candidates: &[IconCandidate], ua: Ua) -> Option<FetchedImage> {
    let deadline = Instant::now() + TIMEOUT;
    for c in candidates.iter().take(ICON_TRIES) {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        if let Ok(i) = fetch_icon_pinned(net, &c.url, ua, left) {
            return Some(i);
        }
    }
    None
}

// ── Reading a page ─────────────────────────────────────────────────────────

/// A page read for its preview. `reachable`: the site answered (any HTTP status, a non-HTML body).
#[allow(clippy::large_enum_variant)] // short-lived, one per read; boxing would only add noise
pub enum PageRead {
    Ok { html: String, final_url: String, page: PageMeta, ua: Ua },
    /// `media`: the link answered with an image / video instead of a page.
    Fail { reachable: bool, media: bool },
}

fn is_network_error(e: &str) -> bool {
    http_status_of(e).is_none() && !e.to_ascii_lowercase().contains("content type")
}

pub type Usable<'a> = Option<&'a dyn Fn(&PageMeta) -> bool>;

/// The page's head, read with the link-preview UA and, when that got nothing (an error status, a bot wall, a
/// page with no title / description / picture), once more with the browser UA. A bot wall is never returned.
/// An unreachable host (DNS failure, refused by the guard, timeout) is not retried.
pub fn read_page(net: &Net, url: &str, host: HostPolicy, usable: Usable) -> PageRead {
    let (mut reachable, mut media) = (false, false);
    let mut bare: Option<PageRead> = None;
    for ua in [Ua::Preview, Ua::Browser] {
        let r = fetch_text_pinned_ex(
            net,
            url,
            &TextFetchOptions { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", allowed_types: &["text/html", "application/xhtml+xml"], max_bytes: HEAD_MAX_BYTES, timeout: TIMEOUT, max_redirects: MAX_REDIRECTS, truncate: true, host_allowed: host },
            &TextExtra { ua, html_head: true, stop_at: body_picture_stop(url) },
        );
        match r {
            Ok(r) => {
                reachable = true;
                let mut page = parse_page_meta(&r.text, &r.final_url);
                if page.image.is_none() {
                    page.image = body_picture(&r.text, &r.final_url);
                }
                // 202 (AWS WAF's challenge), 204 and friends are not the page.
                if (r.status != 200 && r.status != 203) || is_bot_wall(&r.text, &page) || usable.is_some_and(|u| !u(&page)) {
                    continue;
                }
                let has = page.title.is_some() || page.description.is_some() || page.image.is_some();
                let read = PageRead::Ok { html: r.text, final_url: r.final_url, page, ua };
                if has {
                    return read;
                }
                bare.get_or_insert(read); // a real page with nothing in it: its icons still count
            }
            Err(e) => {
                if is_network_error(&e) {
                    break;
                }
                reachable = true;
                // An image / video (or a binary) where a page was expected: read it as media, not again as a page.
                if let Some(ct) = unexpected_type_of(&e) {
                    if ct.starts_with("image/") || ct.starts_with("video/") || ct == "application/octet-stream" || ct.starts_with("binary/") {
                        media = true;
                        break;
                    }
                }
            }
        }
    }
    bare.unwrap_or(PageRead::Fail { reachable, media })
}

fn fetch_html(net: &Net, url: &str, host: HostPolicy) -> Result<(String, String), String> {
    fetch_text_pinned(
        net,
        url,
        &TextFetchOptions { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", allowed_types: &["text/html", "application/xhtml+xml"], max_bytes: HTML_MAX_BYTES, timeout: TIMEOUT, max_redirects: MAX_REDIRECTS, truncate: true, host_allowed: host },
    )
    .map(|r| (r.text, r.final_url))
}

// ── Cards ──────────────────────────────────────────────────────────────────

/// The minimal card: the site (its host) and, when the site answered, its /favicon.ico.
fn minimal_card(net: &Net, url: &str, href: &str, reachable: bool) -> Unfurled {
    let site = Some(host_label(href)).filter(|h| !h.is_empty()).unwrap_or_else(|| href.to_owned());
    let embed = Obj::new().set("url", url).set("kind", "card").set("site", site).build();
    let icon = reachable.then(|| default_favicon_url(href)).flatten().and_then(|fav| first_icon(net, &[IconCandidate { url: fav, size: None }], Ua::Preview));
    Unfurled { icon, ..Unfurled::of(embed) }
}

// ── Media by CONTENT (embeds-media-everywhere) ─────────────────────────────

/// KLIPY's media files: never fetched or copied by the sender (KLIPY's terms; readers follow the KLIPY opt-in).
pub fn is_klipy_media_host(u: &str) -> bool {
    url::Url::parse(u).ok().and_then(|u| u.host_str().map(|h| matches!(h.to_ascii_lowercase().as_str(), "static.klipy.com" | "static1.klipy.com" | "static2.klipy.com"))).unwrap_or(false)
}

/// May the sender attach a copy of this file (an expiring link, within the cap for its type)?
fn copy_offer(media_url: &str, also_url: Option<&str>, mime: &str, total: Option<u64>) -> Option<CopyOffer> {
    if is_klipy_media_host(media_url) {
        return None;
    }
    if !is_expiring_media_url(media_url) && !also_url.is_some_and(is_expiring_media_url) {
        return None;
    }
    if total.is_some_and(|t| t > copy_cap_for(mime)) {
        return None;
    }
    Some(CopyOffer { media_url: media_url.to_owned(), mime: mime.to_owned(), bytes: total })
}

/// The media fields for a probed file, or None when it is not a type readers draw (AVIF: the reader's own embed).
fn media_fields(media_url: &str, f: &MediaFacts) -> Option<(&'static str, Value)> {
    let size = f.width.zip(f.height);
    if f.mime.is_image() {
        if f.mime.as_str() == "image/avif" {
            return None;
        }
        let mut o = Obj::new().set("url", media_url).set("mime", f.mime.as_str());
        if let Some((w, h)) = size {
            o = o.set("width", w).set("height", h);
        }
        if f.animated == Some(true) {
            o = o.set("animated", true);
        }
        return Some(("image", o.build()));
    }
    let mut o = Obj::new().set("url", media_url).set("mime", f.mime.as_str());
    if let Some((w, h)) = size {
        o = o.set("width", w).set("height", h);
    }
    if let Some(d) = f.duration_s.filter(|d| *d > 0.0) {
        o = o.set("duration_s", d);
    }
    if is_short_loop(f) {
        o = o.set("loop", true);
    }
    if f.has_audio == Some(false) {
        o = o.set("no_audio", true);
    }
    Some(("video", o.build()))
}

/// A link that IS a media file (decided by its bytes): an image / GIF embed or a video embed at the file's
/// real size, its picture (a small file's own bytes, else the image fetched under the picture rules; a
/// video's frame is grabbed by the renderer), and the copy offer for an expiring link.
fn direct_media_result(net: &Net, url: &str, href: &str, probe: &Probe) -> Option<Unfurled> {
    let facts = probe.facts.as_ref()?;
    let (kind, media) = media_fields(href, facts)?;
    let copy = copy_offer(href, Some(&probe.final_url), facts.mime.as_str(), probe.total);
    let site = Some(host_label(href)).filter(|h| !h.is_empty()).unwrap_or_else(|| href.to_owned());
    let embed = Obj::new().set("url", url).set("kind", kind).set("site", site).set("media", media).build();
    let mut img = None;
    if kind == "image" && !is_klipy_media_host(href) {
        if probe.whole {
            img = Some(FetchedImage { bytes: probe.head.clone(), mime: facts.mime.as_str().into() });
        } else if copy.is_none() {
            // A copy brings its own bytes (the picture is made from it); otherwise fetch the picture (<= 5 MB).
            img = first_image(net, &[Some(href)], Ua::Browser);
        }
    }
    Some(Unfurled { image: img, copy, ..Unfurled::of(embed) })
}

/// A page that publishes ITS OWN media (`page_media`): a KLIPY page -> its GIF under the KLIPY rules (no
/// file of KLIPY's fetched, stored or copied by the sender); a page with a video file (og:video /
/// twitter:player:stream / JSON-LD, any host) -> a video embed with the page's title, at the file's real
/// size, a short silent one drawn as a GIF; a GIF site's page with only a GIF -> that GIF. None: an
/// ordinary page (its card).
fn page_media_result(net: &Net, url: &str, href: &str, html: &str, final_url: &str, page: &PageMeta, ua: Ua) -> Option<Unfurled> {
    let pm = page_media(html, final_url);
    let host = url::Url::parse(final_url).ok().and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_default();
    let text = |o: Obj| {
        o.set("site", page.site.clone().unwrap_or_else(|| Some(host_label(final_url)).filter(|h| !h.is_empty()).unwrap_or_else(|| host_label(href))))
            .opt("title", page.title.clone())
            .opt("description", page.description.clone())
            .opt("author", page.author.clone())
            .opt("color", page.color.clone())
    };
    if is_klipy_page_url(href) {
        // KLIPY (klipy_gif_integration): the sender resolves the page to KLIPY's own GIF reference; readers
        // load it from KLIPY only under the KLIPY opt-in. No picture of KLIPY's media is made or attached.
        let gif = pm.gif.as_ref().filter(|g| is_klipy_media_host(&g.url))?;
        let mut m = Obj::new().set("url", gif.url.clone()).set("mime", "image/gif").set("animated", true);
        if let (Some(w), Some(h)) = (gif.width, gif.height) {
            m = m.set("width", w).set("height", h);
        }
        let embed = text(Obj::new().set("url", url).set("kind", "image")).set("site", "KLIPY").set("media", m.build()).build();
        return Some(Unfurled::of(embed));
    }
    if let Some(v) = &pm.video {
        let probe = probe_media(net, &v.url, PROBE_BYTES, PROBE_TIMEOUT);
        let (facts, final_probe, total) = match &probe {
            ProbeResult::Ok(p) => (p.facts.clone(), p.final_url.clone(), p.total),
            // A dead or unreachable file is no video: the page's card.
            _ => return None,
        };
        // A non-video file is no video either.
        if facts.as_ref().is_some_and(|f| !f.mime.is_video()) {
            return None;
        }
        let loop_ = match &facts {
            Some(f) => is_short_loop(f),
            None => is_gif_page_host(&host),
        };
        let size = facts.as_ref().and_then(|f| f.width.zip(f.height)).or(v.width.zip(v.height));
        let mime = facts.as_ref().map(|f| f.mime.as_str()).or(v.mime).unwrap_or("video/mp4");
        let copy = copy_offer(&v.url, Some(&final_probe), mime, total);
        let duration = facts.as_ref().and_then(|f| f.duration_s).or(page.duration_s);
        let mut m = Obj::new().set("url", v.url.clone()).set("mime", mime);
        if let Some((w, h)) = size {
            m = m.set("width", w).set("height", h);
        }
        if let Some(d) = duration.filter(|d| *d > 0.0) {
            m = m.set("duration_s", d);
        }
        if loop_ {
            m = m.set("loop", true);
        }
        if facts.as_ref().is_some_and(|f| f.has_audio == Some(false)) {
            m = m.set("no_audio", true);
        }
        let embed = text(Obj::new().set("url", url).set("kind", "video")).set("media", m.build()).build();
        let img = page.image.as_ref().filter(|i| !is_klipy_media_host(&i.url)).and_then(|i| first_image(net, &[Some(&i.url)], ua));
        return Some(Unfurled { image: img, copy, snapshotable: true, ..Unfurled::of(embed) });
    }
    if let Some(g) = &pm.gif {
        if is_gif_page_host(&host) {
            let ProbeResult::Ok(p) = probe_media(net, &g.url, 64 * 1024, PROBE_TIMEOUT) else { return None };
            let f = p.facts.as_ref().filter(|f| f.mime.as_str() == "image/gif")?;
            let size = f.width.zip(f.height).or(g.width.zip(g.height));
            let copy = copy_offer(&g.url, Some(&p.final_url), "image/gif", p.total);
            let img = if p.whole { Some(FetchedImage { bytes: p.head.clone(), mime: "image/gif".into() }) } else { page.image.as_ref().and_then(|i| first_image(net, &[Some(&i.url)], ua)) };
            let mut m = Obj::new().set("url", g.url.clone()).set("mime", "image/gif");
            if let Some((w, h)) = size {
                m = m.set("width", w).set("height", h);
            }
            if f.animated != Some(false) {
                m = m.set("animated", true);
            }
            let embed = text(Obj::new().set("url", url).set("kind", "image")).set("media", m.build()).build();
            return Some(Unfurled { image: img, copy, ..Unfurled::of(embed) });
        }
    }
    None
}

/// Any web page: its card from the page's own metadata, else the minimal card. Never "no card".
fn page_card(net: &Net, url: &str, href: &str) -> Unfurled {
    let (html, final_url, page, ua) = match read_page(net, href, None, None) {
        PageRead::Ok { html, final_url, page, ua } => (html, final_url, page, ua),
        PageRead::Fail { reachable, media } => {
            // The link answered with an image / video, not a page (an extensionless media URL).
            if media {
                if let ProbeResult::Ok(p) = probe_media(net, href, PROBE_BYTES, PROBE_TIMEOUT) {
                    if let Some(r) = direct_media_result(net, url, href, &p) {
                        return r;
                    }
                }
            }
            return minimal_card(net, url, href, reachable);
        }
    };
    if let Some(m) = page_media_result(net, url, href, &html, &final_url, &page, ua) {
        return m;
    }
    let (mut title, mut author, mut site) = (page.title.clone(), page.author.clone(), page.site.clone());
    let mut thumb: Option<PageImage> = page.image.clone();
    if let (Some(ou), true) = (&page.oembed_url, title.is_none() || thumb.is_none()) {
        let got = fetch_text_pinned_ex(
            net,
            ou,
            &TextFetchOptions { accept: "application/json", allowed_types: &["application/json", "text/json", "application/json+oembed"], max_bytes: OEMBED_MAX_BYTES, timeout: TIMEOUT, max_redirects: MAX_REDIRECTS, truncate: false, host_allowed: None },
            &TextExtra { ua, ..Default::default() },
        );
        if let Some(o) = got.ok().and_then(|r| parse_oembed_json(&r.text, &r.final_url)) {
            title = title.or(o.title);
            author = author.or(o.author);
            site = site.or(o.site);
            thumb = thumb.or(o.thumbnail);
        }
    }
    // Google labels a Drive file page "Google Docs" (og:site_name); it is Drive.
    if is_drive_file_page(&final_url) {
        site = Some("Google Drive".into());
    }
    let mut embed = Obj::new()
        .set("url", url)
        .set("kind", "card")
        .set("site", site.unwrap_or_else(|| Some(host_label(&final_url)).filter(|h| !h.is_empty()).unwrap_or_else(|| host_label(href))))
        .opt("title", title)
        .opt("description", page.description.clone())
        .opt("author", author)
        .opt("color", page.color.clone())
        .opt("image_large", page.large_image.then_some(true))
        .build();
    // The picture, the site's icon and a music link's facts in parallel.
    let (mut img, mut icon, mut music) = (None, None, None);
    std::thread::scope(|s| {
        let a = s.spawn(|| first_image(net, &[thumb.as_ref().map(|t| t.url.as_str())], ua));
        let b = s.spawn(|| first_icon(net, &icon_candidates(&html, &final_url), ua));
        let c = s.spawn(|| music_facts(net, href, &html));
        img = a.join().ok().flatten();
        icon = b.join().ok().flatten();
        music = c.join().ok().flatten();
    });
    if let (Some(m), Some(o)) = (music, embed.as_object_mut()) {
        o.insert("music".into(), m);
    }
    // A real page without a picture of its own: worth a snapshot (never for a wall, an error status or an
    // unreachable host, which got the minimal card above).
    let snapshot = img.is_none();
    Unfurled { image: img, icon, snapshot, snapshotable: true, ..Unfurled::of(embed) }
}

/// A music link's facts (music.rs): from the head already read, or SoundCloud's page data + waveform.
fn music_facts(net: &Net, href: &str, head: &str) -> Option<Value> {
    match music_service_of(href)? {
        MusicService::Spotify | MusicService::Deezer => music_facts_from_head(head),
        MusicService::SoundCloud => {
            let sc_host = |h: &str| is_soundcloud_host(h);
            let page = fetch_text_pinned_ex(
                net,
                href,
                &TextFetchOptions { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", allowed_types: &["text/html", "application/xhtml+xml"], max_bytes: HTML_MAX_BYTES, timeout: Duration::from_secs(6), max_redirects: MAX_REDIRECTS, truncate: true, host_allowed: Some(&sc_host) },
                &TextExtra { ua: Ua::Browser, ..Default::default() },
            )
            .ok()?;
            let (mut m, wave_url) = soundcloud_facts(&page.text)?;
            if let Some(w) = wave_url {
                let wave_host = |h: &str| h == WAVE_HOST;
                let got = fetch_text_pinned_ex(
                    net,
                    &w,
                    &TextFetchOptions { accept: "application/json", allowed_types: &["application/json", "text/json"], max_bytes: OEMBED_MAX_BYTES, timeout: TIMEOUT, max_redirects: 0, truncate: false, host_allowed: Some(&wave_host) },
                    &TextExtra { ua: Ua::Browser, ..Default::default() },
                );
                if let (Some(wave), Some(o)) = (got.ok().and_then(|r| wave_from_json(&r.text)), m.as_object_mut()) {
                    o.insert("wave".into(), json!(wave));
                }
            }
            m.as_object().is_some_and(|o| !o.is_empty()).then_some(m)
        }
    }
}

/// The shared "no embed without a preview" step: after a provider adapter, read the link's own page for
/// anything the adapter left empty (its picture first; also title, description, site and colour on a
/// non-post). Only gaps are filled; nothing the adapter found is replaced. A post's text is the post's own
/// words, so a page summary never becomes it; a post's page picture goes in `images` (where post cards draw
/// pictures), anything else's in `image`.
pub fn with_page_fallback(net: &Net, href: &str, mut r: Unfurled, usable: Usable) -> Unfurled {
    let kind = r.embed.get("kind").and_then(Value::as_str).unwrap_or("").to_owned();
    let post = kind == "post";
    let channel_player = kind == "player" && r.embed.get("player").and_then(|p| p.get("id")).and_then(Value::as_str).is_some_and(|id| id.starts_with("channel:"));
    // A post's author picture is part of the post; a player's (a TikTok author) is not a picture OF the
    // video, so it still gets the page's. A Twitch channel has no frame: its picture is the channel's.
    let has_picture = r.image.is_some() || !r.images.is_empty() || (post && r.icon.is_some()) || (channel_player && r.icon.is_some());
    let text_gap = !post && r.embed.get("title").is_none();
    if has_picture && !text_gap {
        return r;
    }
    let PageRead::Ok { page, ua, .. } = read_page(net, href, None, usable) else { return r };
    if let Some(o) = r.embed.as_object_mut() {
        if !post {
            if !o.contains_key("title") {
                if let Some(t) = &page.title {
                    o.insert("title".into(), json!(t));
                }
            }
            if !o.contains_key("description") {
                if let Some(d) = &page.description {
                    o.insert("description".into(), json!(d));
                }
            }
        }
        if !o.contains_key("site") {
            if let Some(s) = &page.site {
                o.insert("site".into(), json!(s));
            }
        }
        if !o.contains_key("color") {
            if let Some(c) = &page.color {
                o.insert("color".into(), json!(c));
            }
        }
    }
    if has_picture {
        return r;
    }
    let Some(pi) = &page.image else { return r };
    let Some(img) = first_image(net, &[Some(&pi.url)], ua) else { return r };
    if post && r.embed.get("media").is_none() {
        r.images = vec![img];
    } else {
        r.image = Some(img);
    }
    r
}

fn snapshotable(mut r: Unfurled) -> Unfurled {
    r.snapshotable = true;
    r
}

/// The unfurl of one link. `sleep` is the pause before an adapter's retry (a test seam).
pub fn unfurl_link(net: &Net, raw: &str, sleep: &(dyn Fn(Duration) + Sync)) -> UnfurlResult {
    let href = assert_https_url_shape(raw).map_err(|_| Reason::Invalid)?.to_string();
    let url = raw;

    // ── YouTube: oEmbed + thumbnail; the page only for a gap ────────────────
    if let Some(yt) = youtube_ref_of(&href) {
        let thumbs = youtube_thumb_candidates(&yt.id);
        let (mut meta, mut img) = (None, None);
        std::thread::scope(|s| {
            let a = s.spawn(|| youtube::meta_for(net, &yt.id));
            let b = s.spawn(|| first_image(net, &thumbs.iter().map(|t| Some(t.as_str())).collect::<Vec<_>>(), Ua::Browser));
            meta = a.join().ok().flatten();
            img = b.join().ok().flatten();
        });
        if meta.is_none() && img.is_none() {
            return Err(Reason::Failed);
        }
        let mut player = Obj::new().set("provider", "youtube").set("id", yt.id.clone());
        if yt.start > 0 {
            player = player.set("start_s", yt.start);
        }
        let embed = Obj::new()
            .set("url", url)
            .set("kind", "player")
            .set("site", "YouTube")
            .set("player", player.build())
            .opt("title", meta.as_ref().map(|m| m.title.clone()))
            .opt("author", meta.as_ref().map(|m| m.author.clone()).filter(|a| !a.is_empty()))
            .opt("tag", yt.short.then_some("Short"))
            .build();
        return Ok(snapshotable(with_page_fallback(net, &href, Unfurled { image: img, ..Unfurled::of(embed) }, None)));
    }

    // ── Twitch, X / Twitter, TikTok, Reddit (phase 4, social.rs) ────────────
    let deps = SocialDeps { net, sleep, timeout: TIMEOUT, html_max: HTML_MAX_BYTES, json_max: OEMBED_MAX_BYTES, image_max: IMAGE_MAX_BYTES };
    match unfurl_social(url, &deps) {
        // A provider link the provider would not describe (an X / Reddit post, a TikTok short link that
        // never resolved) still gets its page's card, and with it a picture (never "no embed").
        Social::Nothing => return Ok(page_card(net, url, &href)),
        Social::Got(r) => {
            let usable = r.page_usable;
            let u = Unfurled { embed: r.embed, image: r.image, icon: r.icon, images: r.images, ..Default::default() };
            let check = |p: &PageMeta| usable.is_none_or(|f| f(p));
            return Ok(snapshotable(with_page_fallback(net, &href, u, Some(&check))));
        }
        Social::NotProvider => {}
    }

    // ── Clip pages (phase-2 adapters, now on the sender) ────────────────────
    if let Some(clip) = clip_link_of(&href) {
        let Some(page_url) = clip.page_url.clone() else {
            // Giphy, Imgur .gifv: the GIF's file follows from the link (no page read). The renderer grabs a
            // frame of it for the picture and its shape.
            let Some(direct) = clip.direct_url.clone() else { return Err(Reason::Local) };
            let embed = Obj::new().set("url", url).set("kind", "video").set("site", clip_site(clip.provider)).set("media", json!({ "url": direct, "mime": "video/mp4", "loop": true })).build();
            return Ok(Unfurled::of(embed));
        };
        let allowed = |h: &str| page_host_allowed(clip.provider, h);
        let Ok((text, final_url)) = fetch_html(net, &page_url, Some(&allowed)) else {
            // The clip page did not answer: still a clip card (readers read the page again on play), and
            // the renderer's chain gives it a picture.
            let embed = Obj::new().set("url", url).set("kind", "video").set("site", clip_site(clip.provider)).set("title", clip_noun(clip.provider)).build();
            return Ok(Unfurled::of(embed));
        };
        let page = parse_page_meta(&text, &final_url);
        let media = parse_clip_page(&text, clip.provider);
        let medal = (clip.provider == ClipProvider::Medal).then(|| medal_facts(page.title.as_deref(), &page_url));
        let title = match &medal {
            Some(m) => m.title.clone(),
            None => clip_title(page.title.as_deref(), clip.provider),
        };
        let mut o = Obj::new().set("url", url).set("kind", "video").set("site", clip_site(clip.provider)).opt("title", title.clone());
        if clip.provider != ClipProvider::Medal {
            o = o.opt("description", page.description.clone());
        }
        o = o.opt("author", page.author.clone()).opt("tag", medal.as_ref().and_then(|m| m.game.clone())).opt("color", page.color.clone());
        if let Some(m) = &media {
            // The file's real shape: og:video:width/height, else the page picture's (Tenor's GIF poster has the GIF's shape).
            let from_page = m.width.is_none() || m.height.is_none();
            let (w, h) = if from_page { (page.image.as_ref().and_then(|i| i.width), page.image.as_ref().and_then(|i| i.height)) } else { (m.width, m.height) };
            let mut mo = Obj::new().set("url", m.url.clone()).set("mime", video_mime(&m.url));
            if let (Some(w), Some(h)) = (w, h) {
                mo = mo.set("width", w).set("height", h);
            }
            mo = mo.opt("duration_s", page.duration_s.filter(|d| *d > 0.0));
            // Tenor publishes GIFs as silent loops: readers draw them as GIFs.
            if clip.provider == ClipProvider::Tenor {
                mo = mo.set("loop", true);
            }
            o = o.set("media", mo.build());
        }
        let mut embed = o.build();
        if title.is_none() {
            embed["title"] = json!(clip_noun(clip.provider));
        }
        let img = first_image(net, &[page.image.as_ref().map(|i| i.url.as_str())], Ua::Browser);
        return Ok(snapshotable(with_page_fallback(net, &href, Unfurled { image: img, ..Unfurled::of(embed) }, None)));
    }

    // ── A media file, decided by its BYTES: a ranged GET of its first bytes. The extension (tested on the
    //    path only, never the query: `a.gif?ex=...&hm=...`) and an expiring signature only say "probe it";
    //    an extensionless link that answers with an image / video is caught by page_card below. ──
    let path = url::Url::parse(&href).map(|u| u.path().to_owned()).unwrap_or_default();
    // KLIPY's own media files: never fetched by the sender (readers' KLIPY rules).
    if is_klipy_media_host(&href) {
        return Err(Reason::Local);
    }
    if re!(r"(?i)\.(png|jpe?g|gif|webp|avif|bmp|mp4|m4v|webm|mov|gifv)$").is_match(&path) || is_expiring_media_url(&href) {
        return match probe_media(net, &href, PROBE_BYTES, PROBE_TIMEOUT) {
            ProbeResult::Ok(p) => {
                if let Some(r) = direct_media_result(net, url, &href, &p) {
                    return Ok(r);
                }
                // HTML behind a media-looking link (i.imgur.com/<id> -> an imgur.com page): read it as a page.
                if p.content_type.starts_with("text/html") || p.content_type.starts_with("application/xhtml") {
                    return Ok(page_card(net, url, &href));
                }
                // Anything else (JSON, text, an AVIF): the link stays visible with its card / the reader's embed.
                if p.facts.is_some() {
                    Err(Reason::Local)
                } else {
                    Ok(minimal_card(net, url, &href, true))
                }
            }
            // A dead link (an expired Discord attachment: 404) gets the minimal card, so readers see a card
            // naming the site, never an empty image box.
            ProbeResult::Http(_) => Ok(minimal_card(net, url, &href, true)),
            // Unreachable from here: as before (a video card the reader may still play; an image the
            // reader's own embed loads).
            ProbeResult::Network => {
                if re!(r"(?i)\.(mp4|m4v|webm|mov)$").is_match(&path) {
                    let site = Some(host_label(&href)).filter(|h| !h.is_empty()).unwrap_or_else(|| href.clone());
                    Ok(Unfurled::of(Obj::new().set("url", url).set("kind", "video").set("site", site).set("media", json!({ "url": href, "mime": video_mime(&href) })).build()))
                } else {
                    Err(Reason::Local)
                }
            }
        };
    }

    // ── Any other page: always a card (the minimal one when the page gave nothing) ──
    Ok(page_card(net, url, &href))
}

/// The wire shape the shim hands the page: images as `{ bytesB64, mime }` (the shim turns them into the
/// `Uint8Array` the preload returns).
pub fn to_wire(r: &UnfurlResult) -> Value {
    use base64::Engine;
    let pic = |i: &FetchedImage| json!({ "bytesB64": base64::engine::general_purpose::STANDARD.encode(&i.bytes), "mime": i.mime });
    match r {
        Ok(u) => {
            let mut o = Obj::new().set("ok", true).set("embed", u.embed.clone());
            o = o.opt("image", u.image.as_ref().map(pic)).opt("icon", u.icon.as_ref().map(pic));
            if !u.images.is_empty() {
                o = o.set("images", Value::Array(u.images.iter().map(pic).collect()));
            }
            if u.snapshot {
                o = o.set("snapshot", true);
            }
            if u.snapshotable {
                o = o.set("snapshotable", true);
            }
            if let Some(c) = &u.copy {
                o = o.set("copy", Obj::new().set("mediaUrl", c.media_url.clone()).set("mime", c.mime.clone()).opt("bytes", c.bytes).build());
            }
            o.build()
        }
        Err(reason) => json!({ "ok": false, "reason": reason.as_str() }),
    }
}

#[cfg(test)]
mod tests {
    use super::super::fetch::testkit::*;
    use super::super::fetch::{EMBED_FETCH_UA, EMBED_PREVIEW_UA};
    use super::super::ipc::Embeds;
    use super::super::registry::MediaRegistry;
    use super::super::fx::{clip, unfurl};
    use super::*;
    use std::sync::Arc;

    macro_rules! live_bin {
        ($n:literal) => {
            include_bytes!(concat!("../../../desktop/electron/unfurl/__fixtures__/live/", $n)) as &'static [u8]
        };
    }
    fn ua_of(headers: &[(String, String)]) -> String {
        headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("user-agent")).map(|(_, v)| v.clone()).unwrap_or_default()
    }
    fn page_ua(f: &Arc<Fake>, host: &str, path: &str) -> Vec<String> {
        f.hits.lock().unwrap().iter().filter(|h| url::Url::parse(&h.url).is_ok_and(|u| u.host_str() == Some(host) && u.path() == path)).map(|h| ua_of(&h.headers)).collect()
    }

    fn no_sleep(_: Duration) {}
    fn run(n: &Net, u: &str) -> UnfurlResult {
        unfurl_link(n, u, &no_sleep)
    }
    fn hosts(f: &Arc<Fake>) -> Vec<String> {
        let mut h: Vec<String> = f.hits.lock().unwrap().iter().map(|h| url::Url::parse(&h.url).unwrap().host_str().unwrap().to_owned()).collect();
        h.sort();
        h.dedup();
        h
    }
    fn jpeg() -> (u16, Vec<(&'static str, String)>, Vec<u8>) {
        (200, vec![("content-type", "image/jpeg".into())], PNG.to_vec())
    }
    fn ok(r: UnfurlResult) -> Unfurled {
        r.unwrap_or_else(|e| panic!("unfurl failed: {e:?}"))
    }
    fn s<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
        v.get(k).and_then(Value::as_str)
    }

    // ── a news article ────────────────────────────────────────────────────

    fn article_net() -> (Net, Arc<Fake>) {
        fake_net(Box::new(|u, _| {
            let h = u.host_str().unwrap();
            match (h, u.path()) {
                ("news.example", "/article") => html(&unfurl!("ars-article.html").replace("https://cdn.arstechnica.net/wp-content/uploads/2026/11/Asus-P16-3-1152x648.jpg", "https://img.example/hero.png")),
                ("img.example", "/hero.png") => png(),
                ("pages.example", "/huge") => html(&format!("<html><head><!--{}--><meta property=\"og:title\" content=\"too late\"></head></html>", "x".repeat(3 * 1024 * 1024))),
                ("pages.example", "/head-then-huge") => html(&format!("<html><head><meta property=\"og:title\" content=\"early title\"></head><body>{}</body></html>", "x".repeat(3 * 1024 * 1024))),
                ("pages.example", "/json") => json("{}"),
                ("pages.example", "/oembed-only") => html(r#"<link rel="alternate" type="application/json+oembed" href="https://pages.example/oembed.json">"#),
                ("pages.example", "/oembed.json") => json(r#"{"title":"From oEmbed","author_name":"Someone","provider_name":"Prov","thumbnail_url":"https://img.example/hero.png"}"#),
                ("pages.example", "/nothing") => html("<html><head></head></html>"),
                ("pages.example", "/to-private") => redirect("https://10.0.0.7/admin"),
                ("pages.example", p) if p.starts_with("/hop") => redirect(&format!("https://pages.example/hop{}", p[4..].parse::<u32>().unwrap() + 1)),
                _ => (500, vec![], vec![]),
            }
        }))
    }

    #[test]
    fn a_news_article_card_with_the_image_bytes_and_no_cookie_referrer_or_auth() {
        let (n, f) = article_net();
        let r = ok(run(&n, "https://news.example/article"));
        assert_eq!((s(&r.embed, "kind"), s(&r.embed, "site"), s(&r.embed, "title")), (Some("card"), Some("Ars Technica"), Some("Review: The Asus ProArt P16 offers a glimpse of a future powered by local AI")));
        assert_eq!(r.embed["image_large"], json!(true));
        assert_eq!(r.embed["url"], "https://news.example/article");
        let img = r.image.unwrap();
        assert_eq!((img.mime.as_str(), img.bytes.as_slice()), ("image/png", PNG));
        let hits = f.hits.lock().unwrap();
        for h in hits.iter() {
            for (k, v) in &h.headers {
                let k = k.to_ascii_lowercase();
                assert!(!matches!(k.as_str(), "cookie" | "referer" | "authorization"), "{k}");
                if k == "user-agent" {
                    // The page (and what it names) with the link-preview UA, which got a real page here.
                    assert_eq!(v, EMBED_PREVIEW_UA);
                }
            }
        }
        let urls: Vec<_> = hits.iter().map(|h| h.url.as_str()).collect();
        assert_eq!(urls[0], "https://news.example/article");
        assert!(urls.contains(&"https://img.example/hero.png"));
        // Everything else is the site's icon search (the Ars page's own icons, then /favicon.ico).
        assert!(urls.iter().filter(|u| **u != "https://news.example/article" && **u != "https://img.example/hero.png").all(|u| re!(r"(?i)icon|favicon|\.png|\.ico").is_match(u)), "{urls:?}");
    }

    #[test]
    fn falls_back_to_the_pages_oembed_and_a_page_with_nothing_still_gets_a_card() {
        let (n, _) = article_net();
        let r = ok(run(&n, "https://pages.example/oembed-only"));
        assert_eq!((s(&r.embed, "title"), s(&r.embed, "author"), s(&r.embed, "site")), (Some("From oEmbed"), Some("Someone"), Some("Prov")));
        assert_eq!(r.image.unwrap().bytes.len(), PNG.len());
        // A page with nothing to show still gets the minimal card (its site), flagged for a snapshot (a real page, read fine).
        let r = ok(run(&n, "https://pages.example/nothing"));
        assert_eq!(r.embed, json!({ "url": "https://pages.example/nothing", "kind": "card", "site": "pages.example" }));
        assert!(r.snapshot && r.snapshotable);
    }

    #[test]
    fn the_guards_refuse_before_any_request() {
        let (n, f) = article_net();
        for bad in ["http://news.example/article", "file:///etc/passwd", "https://u:p@news.example/", "", &format!("https://a.example/{}", "x".repeat(2100))] {
            assert_eq!(run(&n, bad).unwrap_err(), Reason::Invalid, "{bad}");
        }
        // Private / loopback / link-local targets are refused by the REAL resolver before any request: the minimal card, no icon.
        for (u, site) in [("https://127.0.0.1/", "127.0.0.1"), ("https://10.1.2.3/page", "10.1.2.3"), ("https://192.168.1.1/", "192.168.1.1"), ("https://169.254.169.254/latest/meta-data", "169.254.169.254"), ("https://[::1]/", "[::1]"), ("https://localhost/", "localhost")] {
            let r = ok(run(&n, u));
            assert_eq!(r.embed, json!({ "url": u, "kind": "card", "site": site }), "{u}");
            assert!(r.icon.is_none() && !r.snapshot && !r.snapshotable, "{u}");
        }
        assert_eq!(ok(run(&n, "https://[::ffff:10.0.0.1]/")).embed["kind"], "card");
        assert!(f.hits.lock().unwrap().is_empty());
    }

    #[test]
    fn a_redirect_to_a_private_address_is_refused_and_at_most_five_redirects_are_followed() {
        let (n, f) = article_net();
        let r = ok(run(&n, "https://pages.example/to-private"));
        assert_eq!(r.embed, json!({ "url": "https://pages.example/to-private", "kind": "card", "site": "pages.example" }));
        assert_eq!(f.hits.lock().unwrap().len(), 1, "nothing more fetched");
        f.hits.lock().unwrap().clear();
        let r = ok(run(&n, "https://pages.example/hop0"));
        assert_eq!(r.embed, json!({ "url": "https://pages.example/hop0", "kind": "card", "site": "pages.example" }));
        assert_eq!(f.hits.lock().unwrap().len(), 6, "the first request + 5 followed hops, then refused (not retried: unreachable)");
    }

    #[test]
    fn oversized_head_stops_at_1mb_and_a_non_html_link_gets_the_minimal_card() {
        let (n, _) = article_net();
        // Metadata past the 1 MB cap: the minimal card; a head that ends early is read.
        let huge = ok(run(&n, "https://pages.example/huge"));
        assert_eq!(huge.embed, json!({ "url": "https://pages.example/huge", "kind": "card", "site": "pages.example" }));
        assert_eq!(s(&ok(run(&n, "https://pages.example/head-then-huge")).embed, "title"), Some("early title"));
        // A non-HTML link (the site answered) gets the minimal card.
        assert_eq!(ok(run(&n, "https://pages.example/json")).embed, json!({ "url": "https://pages.example/json", "kind": "card", "site": "pages.example" }));
    }

    /// Giphy, Imgur .gifv: the file from the link (no request); direct media files: probed by their BYTES (one
    /// ranged GET each), at their real size.
    #[test]
    fn giphy_imgur_gifv_the_file_from_the_link_and_direct_media_by_its_bytes() {
        let (n, f) = fake_net(Box::new(|u, _| match (u.host_str().unwrap(), u.path()) {
            ("cdn.example", "/clip.webm") => (200, vec![("content-type", "video/webm".into())], vec![0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01, 0x42]),
            ("cdn.example", "/clip.mp4") => (200, vec![("content-type", "video/mp4".into())], super::super::media_sniff::fx::media!("discord-cdn-mp4-loop.bin").to_vec()),
            ("cdn.example", "/a.png") => png(),
            _ => (500, vec![], vec![]),
        }));
        assert_eq!(
            ok(run(&n, "https://giphy.com/gifs/abc-xyz123456")).embed,
            json!({ "url": "https://giphy.com/gifs/abc-xyz123456", "kind": "video", "site": "GIPHY", "media": { "url": "https://media.giphy.com/media/xyz123456/giphy.mp4", "mime": "video/mp4", "loop": true } })
        );
        assert_eq!(
            ok(run(&n, "https://i.imgur.com/A61SaA1.gifv")).embed,
            json!({ "url": "https://i.imgur.com/A61SaA1.gifv", "kind": "video", "site": "Imgur", "media": { "url": "https://i.imgur.com/A61SaA1.mp4", "mime": "video/mp4", "loop": true } })
        );
        assert!(f.hits.lock().unwrap().is_empty());
        assert_eq!(ok(run(&n, "https://cdn.example/clip.webm")).embed, json!({ "url": "https://cdn.example/clip.webm", "kind": "video", "site": "cdn.example", "media": { "url": "https://cdn.example/clip.webm", "mime": "video/webm" } }));
        // Not snapshotable: a file is not a page. A 2 s silent file is a GIF (loop).
        let mp4 = ok(run(&n, "https://cdn.example/clip.mp4"));
        assert!(!mp4.snapshotable);
        let m = &mp4.embed["media"];
        assert_eq!((m["mime"].as_str(), m["width"].as_u64(), m["height"].as_u64(), m["loop"].as_bool(), m["no_audio"].as_bool()), (Some("video/mp4"), Some(320), Some(240), Some(true), Some(true)));
        // A direct image is an image embed now (its real size; its own bytes are the picture).
        let p = ok(run(&n, "https://cdn.example/a.png"));
        assert_eq!((s(&p.embed, "kind"), s(&p.embed["media"], "mime"), p.embed["media"]["width"].as_u64()), (Some("image"), Some("image/png"), Some(1)));
        assert_eq!(p.image.unwrap().mime, "image/png");
        // One ranged GET per file, nothing else.
        let hits = f.hits.lock().unwrap();
        let seen: Vec<String> = hits.iter().map(|h| format!("{} {}", h.url, h.headers.iter().find(|(k, _)| k == "Range").map(|(_, v)| v.as_str()).unwrap_or(""))).collect();
        assert_eq!(seen, ["https://cdn.example/clip.webm bytes=0-262143", "https://cdn.example/clip.mp4 bytes=0-262143", "https://cdn.example/a.png bytes=0-262143"]);
    }

    // ── providers ─────────────────────────────────────────────────────────

    #[test]
    fn youtube_oembed_plus_thumbnail_and_never_the_watch_page() {
        let (n, f) = fake_net(Box::new(|u, _| match (u.host_str().unwrap(), u.path()) {
            ("www.youtube.com", "/oembed") => json(unfurl!("youtube-oembed.json")),
            ("i.ytimg.com", p) if p.ends_with("/hq720.jpg") => (404, vec![], vec![]),
            ("i.ytimg.com", p) if p.ends_with("/mqdefault.jpg") => jpeg(),
            _ => (500, vec![], vec![]),
        }));
        let r = ok(run(&n, "https://www.youtube.com/watch?v=jNQXAC9IVRw&t=5"));
        assert_eq!(
            r.embed,
            json!({ "url": "https://www.youtube.com/watch?v=jNQXAC9IVRw&t=5", "kind": "player", "site": "YouTube", "player": { "provider": "youtube", "id": "jNQXAC9IVRw", "start_s": 5 }, "title": "Me at the zoo", "author": "jawed" })
        );
        assert_eq!(r.image.unwrap().mime, "image/jpeg");
        assert!(f.hits.lock().unwrap().iter().all(|h| !h.url.contains("/watch")));
    }

    #[test]
    fn medal_title_game_author_duration_video_file_and_thumbnail() {
        let (n, _) = fake_net(Box::new(|u, _| match u.host_str().unwrap() {
            "medal.tv" => html(clip!("medal-clip.html")),
            "cdn.medal.tv" => jpeg(),
            _ => (500, vec![], vec![]),
        }));
        let r = ok(run(&n, "https://medal.tv/games/valorant/clips/nYiYMMGqugp5N9XWt"));
        assert_eq!((s(&r.embed, "kind"), s(&r.embed, "site"), s(&r.embed, "title"), s(&r.embed, "tag"), s(&r.embed, "author")), (Some("video"), Some("Medal"), Some("wyw my sweetie // Clips in my Discord"), Some("Valorant"), Some("TofuFPS")));
        assert_eq!(r.embed["media"]["mime"], "video/mp4");
        assert_eq!(r.embed["media"]["duration_s"], json!(24.15));
        assert!(s(&r.embed["media"], "url").unwrap().starts_with("https://cdn.medal.tv/mediac/"));
        assert_eq!(r.image.unwrap().mime, "image/jpeg");
    }

    fn social_net(shell_first: Arc<std::sync::atomic::AtomicU32>, syndication_down: bool, reddit_json_blocked: bool) -> (Net, Arc<Fake>) {
        use std::sync::atomic::Ordering::SeqCst;
        fake_net(Box::new(move |u, _| {
            let (h, p) = (u.host_str().unwrap(), u.path());
            let q = |k: &str| u.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
            match h {
                "clips.twitch.tv" => {
                    if shell_first.load(SeqCst) > 0 {
                        shell_first.fetch_sub(1, SeqCst);
                        return html(unfurl!("providers/twitch-generic-shell.html"));
                    }
                    html(unfurl!("providers/twitch-clip.html"))
                }
                "www.twitch.tv" if p == "/shroud" => html(unfurl!("providers/twitch-channel.html")),
                "static-cdn.jtvnw.net" | "pbs.twimg.com" | "v.redd.it" | "i.redd.it" | "external-preview.redd.it" | "preview.redd.it" => jpeg(),
                "cdn.syndication.twimg.com" => {
                    if syndication_down {
                        return (404, vec![("content-type", "text/html".into())], b"<!DOCTYPE html>".to_vec());
                    }
                    match q("id").as_deref() {
                        Some("1585341984679469056") => json(unfurl!("providers/x-video.json")),
                        Some("463440424141459456") => json(unfurl!("providers/x-photo.json")),
                        Some("983280288238317568") => json(unfurl!("providers/x-tombstone.json")),
                        _ => (404, vec![("content-type", "text/html".into())], b"<!DOCTYPE html>".to_vec()),
                    }
                }
                "publish.x.com" => if q("url").is_some_and(|u| u.contains("/status/20")) { json(unfurl!("providers/x-oembed.json")) } else { (404, vec![("content-type", "application/json".into())], b"{}".to_vec()) },
                "www.tiktok.com" if p == "/oembed" => json(unfurl!("providers/tiktok-oembed.json")),
                "www.tiktok.com" if p.starts_with("/@scout2015/video/") => html(unfurl!("providers/tiktok-page.html")),
                "vm.tiktok.com" => redirect("https://www.tiktok.com/@scout2015/video/6718335390845095173?_r=1"),
                h if h.ends_with(".tiktokcdn-us.com") || h.ends_with(".tiktokcdn.com") => jpeg(),
                "www.reddit.com" if p == "/oembed" => json(unfurl!("providers/reddit-oembed.json")),
                "www.reddit.com" if p.starts_with("/comments/") => {
                    if reddit_json_blocked {
                        (403, vec![("content-type", "text/html".into())], b"blocked".to_vec())
                    } else {
                        json(unfurl!("providers/reddit-post-video.json"))
                    }
                }
                _ => (500, vec![("content-type", "text/plain".into())], b"not routed".to_vec()),
            }
        }))
    }
    fn plain_social() -> (Net, Arc<Fake>) {
        social_net(Arc::new(0.into()), false, true)
    }

    #[test]
    fn twitch_clip_reads_clips_twitch_tv_and_gets_title_channel_game_and_frame() {
        let (n, f) = plain_social();
        let r = ok(run(&n, "https://www.twitch.tv/shroud/clip/DifficultBumblingHornetPeteZaroll-kszkMZEotS107MhR"));
        assert_eq!((s(&r.embed, "kind"), s(&r.embed, "site"), s(&r.embed, "title"), s(&r.embed, "author"), s(&r.embed, "tag")), (Some("player"), Some("Twitch"), Some("smol shroud"), Some("shroud"), Some("World of Warcraft")));
        assert_eq!(r.embed["player"], json!({ "provider": "twitch", "id": "clip:DifficultBumblingHornetPeteZaroll-kszkMZEotS107MhR" }));
        assert!(r.image.is_some());
        assert_eq!(hosts(&f), ["clips.twitch.tv", "static-cdn.jtvnw.net"]);
    }

    #[test]
    fn twitch_shell_once_retries_and_the_shell_every_time_still_gives_a_card_without_its_logo() {
        let clip = "https://clips.twitch.tv/DifficultBumblingHornetPeteZaroll-kszkMZEotS107MhR";
        let (n, f) = social_net(Arc::new(1.into()), false, true);
        assert_eq!(s(&ok(run(&n, clip)).embed, "title"), Some("smol shroud"));
        assert_eq!(f.hits.lock().unwrap().iter().filter(|h| h.url.contains("clips.twitch.tv")).count(), 2);
        // The shell every time (adapter twice, page fallback twice): still a playable card from the link, and
        // the shell's Twitch-logo picture is NOT used.
        let (n, f) = social_net(Arc::new(4.into()), false, true);
        let r = ok(run(&n, clip));
        assert_eq!((s(&r.embed, "kind"), s(&r.embed, "title"), s(&r.embed, "tag")), (Some("player"), Some("Twitch clip"), Some("Clip")));
        assert!(r.image.is_none());
        assert_eq!(f.hits.lock().unwrap().iter().filter(|h| h.url.contains("clips.twitch.tv")).count(), 4);
        assert!(f.hits.lock().unwrap().iter().all(|h| !h.url.contains("static-cdn.jtvnw.net")));
        // The shell twice, then the real page: the shared page fallback adds the clip's picture.
        let (n, _) = social_net(Arc::new(2.into()), false, true);
        assert!(ok(run(&n, clip)).image.is_some());
    }

    #[test]
    fn twitch_channel_picture_is_the_authors_icon() {
        let (n, _) = plain_social();
        let r = ok(run(&n, "https://www.twitch.tv/shroud"));
        assert_eq!((s(&r.embed, "title"), s(&r.embed, "tag")), (Some("shroud on Twitch"), Some("Channel")));
        assert!(s(&r.embed, "description").unwrap().contains("streams live on Twitch"));
        assert!(r.icon.is_some() && r.image.is_none());
    }

    #[test]
    fn x_video_tweet_is_a_post_and_the_x_page_is_never_fetched() {
        let (n, f) = plain_social();
        let r = ok(run(&n, "https://x.com/elonmusk/status/1585341984679469056"));
        assert_eq!((s(&r.embed, "kind"), s(&r.embed, "author"), s(&r.embed, "author_handle"), s(&r.embed, "published_at")), (Some("post"), Some("Elon Musk"), Some("@elonmusk"), Some("2022-10-26T18:45:58Z")));
        assert_eq!(s(&r.embed, "description"), Some("Entering Twitter HQ – let that sink in!"));
        let m = &r.embed["media"];
        assert!(s(m, "url").unwrap().starts_with("https://video.twimg.com/") && m["mime"] == "video/mp4" && m["width"] == 1920 && m["height"] == 1080 && m["duration_s"] == json!(9.3));
        assert!(r.image.is_some() && r.icon.is_some());
        assert_eq!(hosts(&f), ["cdn.syndication.twimg.com", "pbs.twimg.com"]);
    }

    #[test]
    fn x_photo_oembed_fallback_and_tombstone() {
        let (n, _) = plain_social();
        assert_eq!(ok(run(&n, "https://twitter.com/Interior/status/463440424141459456")).images.len(), 1);
        let (n, _) = social_net(Arc::new(0.into()), true, true);
        let r = ok(run(&n, "https://x.com/jack/status/20"));
        assert_eq!((s(&r.embed, "kind"), s(&r.embed, "author"), s(&r.embed, "author_handle"), s(&r.embed, "description")), (Some("post"), Some("jack"), Some("@jack"), Some("just setting up my twttr")));
        // A deleted tweet: no post, but still the link's card (the minimal one: x.com gives nothing here).
        let gone = ok(run(&n, "https://x.com/someone/status/983280288238317568"));
        assert_eq!(gone.embed, json!({ "url": "https://x.com/someone/status/983280288238317568", "kind": "card", "site": "x.com" }));
        let (n, _) = plain_social();
        assert_eq!(ok(run(&n, "https://x.com/someone/status/983280288238317568")).embed["kind"], "card");
    }

    #[test]
    fn tiktok_bare_oembed_page_fills_the_card_and_short_links_resolve() {
        let (n, _) = plain_social();
        let r = ok(run(&n, "https://www.tiktok.com/@scout2015/video/6718335390845095173"));
        assert_eq!((s(&r.embed, "author"), s(&r.embed, "author_handle"), s(&r.embed, "title")), (Some("Scout, Suki & Stella"), Some("@scout2015"), Some("Scramble up ur name & I’ll try to guess it😍❤️")));
        assert_eq!(r.embed["player"], json!({ "provider": "tiktok", "id": "6718335390845095173" }));
        assert!(r.image.is_some() && r.icon.is_some());
        let r = ok(run(&n, "https://vm.tiktok.com/ZMabcdEF/"));
        assert_eq!(r.embed["player"], json!({ "provider": "tiktok", "id": "6718335390845095173" }));
    }

    #[test]
    fn reddit_json_blocked_gives_the_oembed_card_reachable_gives_video_score_and_poster() {
        let (n, _) = plain_social();
        let r = ok(run(&n, "https://www.reddit.com/r/aww/comments/90bu6w/heat_index/"));
        assert_eq!((s(&r.embed, "kind"), s(&r.embed, "site"), s(&r.embed, "author"), s(&r.embed, "author_handle")), (Some("post"), Some("Reddit"), Some("r/aww"), Some("u/FootLoosePickleJuice")));
        assert!(s(&r.embed, "title").unwrap().starts_with("Heat index"));
        assert!(r.embed.get("media").is_none());
        let (n, _) = social_net(Arc::new(0.into()), false, false);
        let r = ok(run(&n, "https://redd.it/90bu6w"));
        assert_eq!((r.embed["score"].as_i64(), r.embed["comments"].as_i64()), (Some(151032), Some(1906)));
        let m = &r.embed["media"];
        assert_eq!((s(m, "url"), m["no_audio"].as_bool(), m["width"].as_u64(), m["height"].as_u64()), (Some("https://v.redd.it/zv89llsvexb11/DASH_720.mp4?source=fallback"), Some(true), Some(406), Some(720)));
        assert!(r.image.is_some() && r.images.is_empty());
    }

    #[test]
    fn wire_shape() {
        let (n, _) = plain_social();
        let w = to_wire(&run(&n, "https://x.com/elonmusk/status/1585341984679469056"));
        assert_eq!(w["ok"], true);
        assert!(w["image"]["bytesB64"].as_str().unwrap().len() > 10 && w["image"]["mime"] == "image/jpeg");
        assert!(w.get("images").is_none());
        assert_eq!(to_wire(&Err(Reason::Local)), json!({ "ok": false, "reason": "local" }));
    }

    // ═══ 2026-11-23 fixes: every web link gets a card ═══════════════════════

    fn fixes_net() -> (Net, Arc<Fake>) {
        fake_net(Box::new(|u, h| {
            let (host, p) = (u.host_str().unwrap(), u.path());
            let preview = ua_of(h) == EMBED_PREVIEW_UA;
            let ico = |ct: &'static str, b: &[u8]| (200, vec![("content-type", ct.to_string())], b.to_vec());
            match (host, p) {
                // amazon.com as measured live: the browser UA gets AWS WAF's challenge (202), the preview UA the
                // real page with NO Content-Type and megabytes after </head>.
                ("www.amazon.com", "/") if !preview => (202, vec![("content-type", "text/html; charset=UTF-8".into())], unfurl!("live/amazon-home-waf.html").as_bytes().to_vec()),
                ("www.amazon.com", "/") => (200, vec![], format!("{}{}", unfurl!("live/amazon-home.html"), "<div>xxxxxxxxxxxxxxxx</div>".repeat(60_000)).into_bytes()),
                ("www.amazon.com", "/favicon.ico") => ico("image/x-icon", live_bin!("amazon.ico")),
                ("m.media-amazon.com", _) => png(),
                ("www.amazon.com", "/dp/B0D1XD1ZV3") if !preview => html(unfurl!("live/amazon-product-captcha.html")),
                ("www.amazon.com", "/dp/B0D1XD1ZV3") => (200, vec![], unfurl!("live/amazon-product.html").as_bytes().to_vec()),
                // A Cloudflare challenge to every UA (stackoverflow, medium as measured): the minimal card.
                ("walled.example", "/q") => (403, vec![("content-type", "text/html".into())], unfurl!("live/stackoverflow-challenge.html").as_bytes().to_vec()),
                ("walled.example", "/favicon.ico") => ico("image/vnd.microsoft.icon", crate::embeds::fetch::testkit::PNG),
                // Icons: an SVG one (never requested), a PNG one; HTML served as an "icon" is refused.
                ("icons.example", "/") => html(r#"<html><head><title>Icons</title><link rel="icon" type="image/svg+xml" href="/i.svg"><link rel="mask-icon" href="/m.svg"><link rel="icon" href="/fav.png" sizes="32x32"></head></html>"#),
                ("icons.example", "/fav.png") => ico("application/octet-stream", crate::embeds::fetch::testkit::PNG),
                ("noicon.example", "/") => html("<html><head><title>No icon</title></head></html>"),
                ("noicon.example", "/favicon.ico") => html("<!doctype html><title>Not found</title>"),
                ("tenor.com", _) => html(unfurl!("live/tenor-gif.html")),
                (h, _) if h.ends_with(".tenor.com") => ico("image/gif", crate::embeds::fetch::testkit::PNG),
                ("medal.tv", _) => html(clip!("medal-clip.html")),
                ("cdn.medal.tv", _) => ico("image/jpeg", crate::embeds::fetch::testkit::PNG),
                _ => (404, vec![], vec![]),
            }
        }))
    }

    #[test]
    fn amazon_home_the_preview_ua_gets_the_page_and_the_browser_ua_alone_gets_the_waf_challenge() {
        let (n, f) = fixes_net();
        let r = ok(run(&n, "https://www.amazon.com/"));
        assert_eq!((s(&r.embed, "kind"), s(&r.embed, "site"), s(&r.embed, "title")), (Some("card"), Some("amazon.com"), Some("Amazon.com. Spend less. Smile more.")));
        assert!(s(&r.embed, "description").unwrap().starts_with("Free shipping"));
        assert!(r.image.is_some());
        assert_eq!(r.icon.unwrap().mime, "image/x-icon", "/favicon.ico, an .ico (decoded by the renderer)");
        assert_eq!(page_ua(&f, "www.amazon.com", "/"), [EMBED_PREVIEW_UA], "one read, preview UA first");
        // POSITIVE CONTROL: the browser UA alone gets the WAF challenge (202), which is a wall, never the page.
        use super::super::fetch::{fetch_text_pinned_ex, Ua};
        let got = fetch_text_pinned_ex(&n, "https://www.amazon.com/", &TextFetchOptions { accept: "text/html", allowed_types: &["text/html"], max_bytes: HEAD_MAX_BYTES, timeout: TIMEOUT, max_redirects: 5, truncate: true, host_allowed: None }, &TextExtra { ua: Ua::Browser, html_head: true, stop_at: None }).unwrap();
        assert_eq!(got.status, 202);
        assert!(is_bot_wall(&got.text, &parse_page_meta(&got.text, &got.final_url)));
    }

    #[test]
    fn an_amazon_product_page_its_photo_from_the_body_and_the_captcha_is_not_the_page() {
        let (n, f) = fixes_net();
        let r = ok(run(&n, "https://www.amazon.com/dp/B0D1XD1ZV3"));
        assert!(s(&r.embed, "title").unwrap().starts_with("Amazon.com: Apple AirPods Pro 2"));
        assert!(r.image.is_some());
        assert!(f.hits.lock().unwrap().iter().any(|h| h.url == "https://m.media-amazon.com/images/I/61SUj2aKoEL._AC_SL1500_.jpg"));
    }

    #[test]
    fn a_bot_wall_for_every_ua_is_the_minimal_card_with_the_sites_icon() {
        let (n, f) = fixes_net();
        let r = ok(run(&n, "https://walled.example/q"));
        assert_eq!(r.embed, json!({ "url": "https://walled.example/q", "kind": "card", "site": "walled.example" }), "\"Just a moment...\" is never a title");
        assert_eq!(r.icon.unwrap().mime, "image/png", "served as image/vnd.microsoft.icon; the bytes decide");
        assert_eq!(page_ua(&f, "walled.example", "/q"), [EMBED_PREVIEW_UA, EMBED_FETCH_UA]);
    }

    #[test]
    fn site_icons_an_svg_is_never_requested_and_a_page_with_no_icon_has_none() {
        let (n, f) = fixes_net();
        let r = ok(run(&n, "https://icons.example/"));
        assert_eq!((s(&r.embed, "title"), s(&r.embed, "site")), (Some("Icons"), Some("icons.example")));
        assert_eq!(r.icon.unwrap().mime, "image/png", "even labelled octet-stream");
        assert!(f.hits.lock().unwrap().iter().all(|h| !h.url.ends_with(".svg")));
        let r = ok(run(&n, "https://noicon.example/"));
        assert_eq!(r.embed, json!({ "url": "https://noicon.example/", "kind": "card", "site": "noicon.example", "title": "No icon" }));
        assert!(r.icon.is_none());
        assert_eq!(fetch_icon_pinned(&n, "https://noicon.example/favicon.ico", Ua::Browser, TIMEOUT).unwrap_err(), "Not an icon");
    }

    #[test]
    fn sniff_icon_mime_decides_by_the_bytes() {
        assert_eq!(sniff_icon_mime(live_bin!("amazon.ico")), Some("image/x-icon"));
        assert_eq!(sniff_icon_mime(live_bin!("nytimes.ico")), Some("image/png"));
        assert_eq!(sniff_icon_mime(PNG), Some("image/png"));
        for bad in [&b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>"[..], b"<!doctype html><html>", b"GIF", b""] {
            assert_eq!(sniff_icon_mime(bad), None);
        }
    }

    #[test]
    fn tenor_is_a_gif_with_the_files_real_size_and_a_medal_clip_is_not_a_loop() {
        let (n, _) = fixes_net();
        let r = ok(run(&n, "https://tenor.com/view/morning-morning-coffee-morning-cat-coffee-cat-bad-hair-cat-gif-3162456205570563299"));
        assert_eq!((s(&r.embed, "kind"), s(&r.embed, "site")), (Some("video"), Some("Tenor")));
        let m = &r.embed["media"];
        assert_eq!((m["mime"].as_str(), m["width"].as_u64(), m["height"].as_u64(), m["loop"].as_bool()), (Some("video/mp4"), Some(298), Some(498), Some(true)));
        let m = ok(run(&n, "https://medal.tv/games/valorant/clips/nYiYMMGqugp5N9XWt"));
        assert!(m.embed["media"].get("loop").is_none());
    }

    // ═══ "Always a thumbnail" (host half of always-thumb.invariant.test.ts) ═══

    const BLACK_MEDAL_THUMB: &[u8] = live_bin!("medal-thumb-black.avif");

    fn thumb_net() -> (Net, Arc<Fake>) {
        let mp4_audio = super::super::media_sniff::fx::media!("discord-cdn-mp4-audio.bin");
        super::super::testcorpus::net_with(Box::new(move |u, h| {
            let (host, p) = (u.host_str().unwrap(), u.path());
            let img = || (200, vec![("content-type", "image/png".into())], PNG.to_vec());
            let accept_image = h.iter().any(|(k, v)| k == "Accept" && v.contains("image/"));
            match (host, p) {
                ("medal.tv", p) if p.contains("/downclip") => (503, vec![("content-type", "text/html".into())], b"<h1>Server error</h1>".to_vec()),
                ("medal.tv", p) if p.contains("/goodclip") => html(&re!(r#"https://cdn\.medal\.tv/ugcc/content-thumbnail/[^"]+"#).replace_all(clip!("medal-clip.html"), "https://cdn.medal.tv/ugcc/content-thumbnail/good-0.jpg")),
                ("medal.tv", _) => html(clip!("medal-clip.html")),
                ("cdn.medal.tv", p) if p.contains("/content-thumbnail/good") => (200, vec![("content-type", "image/jpeg".into())], PNG.to_vec()),
                ("cdn.medal.tv", p) if p.contains("/content-thumbnail/") => (200, vec![("content-type", "image/avif".into())], BLACK_MEDAL_THUMB.to_vec()),
                ("tenor.com", _) => html(unfurl!("live/tenor-gif.html")),
                ("www.youtube.com", "/oembed") => json(unfurl!("youtube-oembed.json")),
                ("clips.twitch.tv", _) => html(unfurl!("providers/twitch-clip.html")),
                ("www.tiktok.com", "/oembed") if u.query().unwrap_or("").contains("vm.tiktok.com") => (404, vec![], vec![]),
                ("www.tiktok.com", "/oembed") => json(unfurl!("providers/tiktok-oembed.json")),
                ("www.tiktok.com", "/@scout2015/video/6718335390845095173") => html(unfurl!("providers/tiktok-page.html")),
                ("cdn.syndication.twimg.com", _) => json(unfurl!("providers/x-video.json")),
                ("publish.x.com", _) => json(unfurl!("providers/x-oembed.json")),
                ("www.reddit.com", "/oembed") => json(unfurl!("providers/reddit-oembed.json")),
                ("www.reddit.com", p) if p.ends_with("/.json") => json(unfurl!("providers/reddit-post-video.json")),
                ("news.example", "/article") => html(&re!(r#"https://cdn\.arstechnica\.net/[^"]+\.jpg"#).replace_all(unfurl!("ars-article.html"), "https://img.example/hero.png")),
                ("pages.example", "/nothing") => html("<html><head><title>Plain page</title></head><body>text</body></html>"),
                ("walled.example", _) => (403, vec![("content-type", "text/html".into())], unfurl!("live/stackoverflow-challenge.html").as_bytes().to_vec()),
                ("cdn.example", p) if p.ends_with(".mp4") => (200, vec![("content-type", "video/mp4".into())], mp4_audio.to_vec()),
                // Any picture a page names (avatars, posters, covers, favicons): a PNG.
                (_, p) if accept_image || re!(r"(?i)\.(png|jpe?g|webp|ico)$").is_match(p) => img(),
                _ => (404, vec![], vec![]),
            }
        }))
    }

    /// What the host hands the renderer's picture chain (provider -> page -> frame -> snapshot -> designed):
    /// the picture it found itself, the media a frame can be grabbed from, or the flags that let the renderer
    /// ask for a snapshot. `None` of these = the minimal card, which the renderer gives its designed picture.
    #[derive(Debug, PartialEq)]
    enum Pic {
        Provider,
        Frame,
        Snapshot,
        Designed,
    }
    fn chain(r: &Unfurled) -> Pic {
        let post = r.embed["kind"] == "post";
        if r.image.is_some() || !r.images.is_empty() || (post && r.icon.is_some()) {
            Pic::Provider
        } else if r.embed.get("media").is_some_and(|m| m["mime"].as_str().is_some_and(|t| t.starts_with("video/"))) {
            Pic::Frame
        } else if r.snapshot || r.snapshotable {
            Pic::Snapshot
        } else {
            Pic::Designed
        }
    }

    #[test]
    fn always_a_thumbnail_every_link_ends_on_the_expected_step_of_the_chain() {
        let (n, _) = thumb_net();
        let corpus: &[(&str, Pic)] = &[
            // Medal, the owner's bug: the og:image is the clip's black first frame. The host hands over that picture
            // (the renderer's flat check refuses it) AND the video file, so a frame is grabbed.
            ("https://medal.tv/games/valorant/clips/nYiYMMGqugp5N9XWt", Pic::Provider),
            ("https://medal.tv/clips/nYiYMMGqugp5N9XWt", Pic::Provider),
            ("https://medal.tv/games/valorant/clips/goodclip123", Pic::Provider),
            // Medal's page down: still a clip card (readers read the page again on play); no picture, no file: the designed one.
            ("https://medal.tv/games/valorant/clips/downclip123", Pic::Designed),
            // A direct video file and a GIF loop: a frame of the file itself.
            ("https://cdn.example/clips/match-point.mp4", Pic::Frame),
            ("https://giphy.com/gifs/cat-JIX9t2j0ZTN9S", Pic::Frame),
            ("https://i.imgur.com/A61SaA1.gifv", Pic::Frame),
            // Providers with their own picture.
            ("https://tenor.com/view/morning-morning-coffee-coffee-gif-12345678", Pic::Provider),
            ("https://www.youtube.com/watch?v=jNQXAC9IVRw", Pic::Provider),
            ("https://clips.twitch.tv/DifficultBumblingHornetPeteZaroll-kszkMZEotS107MhR", Pic::Provider),
            ("https://www.tiktok.com/@scout2015/video/6718335390845095173", Pic::Provider),
            // A TikTok whose page does not answer: no cover anywhere -> a snapshot of its page.
            ("https://www.tiktok.com/@someone/video/7000000000000000001", Pic::Snapshot),
            // A TikTok short link that never resolves: its page's card, designed picture.
            ("https://vm.tiktok.com/ZMabcdEF/", Pic::Designed),
            ("https://x.com/elonmusk/status/1585341984679469056", Pic::Provider),
            ("https://www.reddit.com/r/aww/comments/90bu6w/heat_index/", Pic::Provider),
            ("https://news.example/article", Pic::Provider),
            // A real page with no picture: its snapshot.
            ("https://pages.example/nothing", Pic::Snapshot),
            // A wall, and a host that does not resolve: the designed picture.
            ("https://walled.example/q", Pic::Designed),
            ("https://unreachable.invalid/page", Pic::Designed),
        ];
        for (u, want) in corpus {
            let r = ok(run(&n, u));
            assert_eq!(&chain(&r), want, "{u}: {:?}", r.embed);
        }
    }

    #[test]
    fn the_medal_clip_hands_over_the_black_thumbnail_and_the_file_so_a_frame_can_replace_it() {
        let (n, _) = thumb_net();
        let r = ok(run(&n, "https://medal.tv/games/valorant/clips/nYiYMMGqugp5N9XWt"));
        // POSITIVE CONTROL: without the renderer's flat-picture rule this black frame would have been sent as the picture.
        assert_eq!(r.image.as_ref().unwrap().bytes, BLACK_MEDAL_THUMB);
        assert!(r.snapshotable);
        let m = &r.embed["media"];
        assert!(s(m, "url").unwrap().starts_with("https://cdn.medal.tv/mediac/"));
        // The grab asks for the file the UNFURLER found (the clip page + its cdn.medal.tv file).
        let e = Embeds::with(net_for_register(), MediaRegistry::new(), Arc::new(|| 0), Arc::new(|_| {}));
        let page = json!("https://medal.tv/games/valorant/clips/nYiYMMGqugp5N9XWt");
        assert_eq!(e.register_thumb_media(&page, &m["url"])["ok"], true);
        assert_eq!(e.register_thumb_media(&page, &json!("https://evil.example/a.mp4")), json!({ "ok": false }));
    }
    fn net_for_register() -> Net {
        fake_net(Box::new(|_, _| (500, vec![], vec![]))).0
    }

    #[test]
    fn a_picture_that_is_not_flat_is_never_replaced_and_a_direct_mp4_has_a_real_size() {
        let (n, _) = thumb_net();
        let good = ok(run(&n, "https://medal.tv/games/valorant/clips/goodclip123"));
        assert_eq!(good.image.as_ref().unwrap().bytes, PNG);
        let v = ok(run(&n, "https://cdn.example/clips/match-point.mp4"));
        let m = &v.embed["media"];
        assert_eq!((m["width"].as_u64(), m["height"].as_u64(), m["loop"].as_bool()), (Some(192), Some(108), None));
        assert!(m["duration_s"].as_f64().unwrap() > 19.0);
        assert!(v.image.is_none() && !v.snapshotable);
    }

    // ═══ "Just works for everything" (host half of media-everywhere.invariant.test.ts) ═══

    use super::super::testcorpus::corpus_net;

    /// The invariant: media with a real shape, or a visible card. Never nothing.
    fn renderable(r: &UnfurlResult) -> Option<String> {
        let Ok(u) = r else { return Some(format!("nothing: {r:?}")) };
        let e = &u.embed;
        match e["kind"].as_str() {
            Some("card") => (e.get("site").is_none() && e.get("title").is_none()).then(|| "a card with nothing to show".into()),
            Some("image") | Some("video") => (!e["media"]["url"].is_string() || !e["media"]["mime"].is_string()).then(|| "media without url / mime".into()),
            Some("player") | Some("post") => None,
            other => Some(format!("unknown kind {other:?}")),
        }
    }

    #[test]
    fn every_link_in_the_live_corpus_is_media_or_a_visible_card_never_nothing() {
        let (c, n, _) = corpus_net();
        for (id, u) in &c.entries {
            if id.starts_with("klipy-gif") || id.starts_with("klipy-mp4") {
                continue; // KLIPY's media files: never fetched (below)
            }
            let r = run(&n, u);
            assert_eq!(renderable(&r), None, "{id}: {r:?}");
        }
        for u in [
            "https://tenor.com/view/morning-morning-coffee-morning-cat-coffee-cat-bad-hair-cat-gif-3162456205570563299",
            "https://giphy.com/gifs/cat-JIX9t2j0ZTN9S",
            "https://i.imgur.com/A61SaA1.gifv",
        ] {
            let r = run(&n, u);
            assert_eq!(renderable(&r), None, "{u}: {r:?}");
        }
    }

    fn media_of(r: &Unfurled) -> &Value {
        &r.embed["media"]
    }

    #[test]
    fn what_each_corpus_link_becomes() {
        let (c, n, f) = corpus_net();
        let go = |id: &str| ok(run(&n, &c.url(id)));
        // Discord CDN GIF (signed ex/is/hm): a GIF at its real size, with a COPY offer.
        let g = go("discord-cdn-gif");
        assert_eq!(s(&g.embed, "kind"), Some("image"));
        let m = media_of(&g);
        assert_eq!((m["mime"].as_str(), m["width"].as_u64(), m["height"].as_u64(), m["animated"].as_bool()), (Some("image/gif"), Some(128), Some(128), Some(true)));
        assert_eq!(g.copy.as_ref().map(|c| (c.mime.as_str(), c.bytes)), Some(("image/gif", Some(95920))));
        assert_eq!(g.image.as_ref().map(|i| i.mime.as_str()), Some("image/gif"), "a small file read whole: its own bytes are the picture");
        // PNG and mp4s: copied; a 2 s silent mp4 is a GIF loop, a 20 s one with sound a video.
        let p = go("discord-cdn-png");
        assert_eq!((s(&p.embed, "kind"), s(media_of(&p), "mime"), media_of(&p)["width"].as_u64()), (Some("image"), Some("image/png"), Some(256)));
        assert!(p.copy.is_some());
        let l = go("discord-cdn-mp4-loop");
        let lm = media_of(&l);
        assert_eq!((s(&l.embed, "kind"), lm["loop"].as_bool(), lm["no_audio"].as_bool(), lm["width"].as_u64(), lm["height"].as_u64()), (Some("video"), Some(true), Some(true), Some(320), Some(240)));
        assert_eq!(l.copy.as_ref().unwrap().bytes, Some(11509));
        let a = go("discord-cdn-mp4-audio");
        assert_eq!(s(&a.embed, "kind"), Some("video"));
        assert!(media_of(&a).get("loop").is_none() && a.copy.is_some());
        assert!(go("discord-cdn-mp4-tailmoov").copy.is_some());
        // An EXPIRED Discord attachment (Discord's real 404): the minimal card naming the site, no copy.
        for id in ["discord-cdn-expired", "discord-media-expired"] {
            let e = go(id);
            assert_eq!(s(&e.embed, "kind"), Some("card"));
            assert!(s(&e.embed, "site").unwrap().contains("discord"), "{id}");
            assert!(e.embed.get("media").is_none() && e.copy.is_none(), "{id}");
        }
        // KLIPY page: KLIPY's own GIF reference at its real size; NO request to KLIPY media hosts, no copy, no KLIPY picture.
        f.hits.lock().unwrap().clear();
        let k = go("klipy-page");
        assert_eq!((s(&k.embed, "kind"), s(&k.embed, "site"), s(media_of(&k), "mime"), media_of(&k)["animated"].as_bool(), media_of(&k)["width"].as_u64(), media_of(&k)["height"].as_u64()), (Some("image"), Some("KLIPY"), Some("image/gif"), Some(true), Some(281), Some(374)));
        assert!(re!(r"^https://static2\.klipy\.com/.+\.gif$").is_match(s(media_of(&k), "url").unwrap()));
        assert!(k.copy.is_none() && k.image.is_none());
        assert!(f.hits.lock().unwrap().iter().all(|h| !re!(r"//[^/]+\.klipy\.com/").is_match(&h.url)), "no request to a KLIPY media host");
        // A pasted KLIPY media URL is never fetched by the sender.
        f.hits.lock().unwrap().clear();
        for id in ["klipy-gif", "klipy-mp4"] {
            assert_eq!(run(&n, &c.url(id)).unwrap_err(), Reason::Local, "{id}");
        }
        assert!(f.hits.lock().unwrap().is_empty());
        // Known GIF hosts and direct media on arbitrary hosts: by their bytes, at their real size, no copy.
        let sz = |id: &str| { let r = go(id); let m = media_of(&r); (s(&r.embed, "kind").map(str::to_owned), m["mime"].as_str().map(str::to_owned), m["width"].as_u64(), m["height"].as_u64(), m["animated"].as_bool(), r.copy.is_some()) };
        assert_eq!(sz("giphy-media"), (Some("image".into()), Some("image/gif".into()), Some(480), Some(480), Some(true), false));
        assert_eq!(sz("tenor-media-gif"), (Some("image".into()), Some("image/gif".into()), Some(298), Some(498), Some(true), false)); // Tenor ignores Range: the probe stops at its cap
        assert_eq!(sz("wikimedia-gif").2, Some(400));
        assert_eq!(sz("animated-webp"), (Some("image".into()), Some("image/webp".into()), Some(400), Some(400), Some(true), false));
        assert_eq!(sz("reddit-i"), (Some("image".into()), Some("image/jpeg".into()), Some(3000), Some(4000), None, false));
        assert_eq!(sz("mdn-mp4").1.as_deref(), Some("video/mp4"));
        // Extensionless images are images (Gravatar; picsum through its redirect to a signed .jpg).
        assert_eq!(sz("gravatar-extensionless"), (Some("image".into()), Some("image/png".into()), Some(128), Some(128), None, false));
        assert_eq!(sz("picsum-extensionless"), (Some("image".into()), Some("image/jpeg".into()), Some(400), Some(300), None, false));
        // i.imgur.com/<id> that answers with an HTML page is a page card (the old URL rule called it an image).
        assert_eq!(s(&go("imgur-direct-extensionless").embed, "kind"), Some("card"));
        // A broken media link (404 HTML) is the minimal card.
        let b = go("wikimedia-404");
        assert_eq!((s(&b.embed, "kind"), s(&b.embed, "site")), (Some("card"), Some("mathiasbynens.be")));
    }

    #[test]
    fn media_type_decision_a_short_silent_clip_is_a_gif_and_one_with_sound_is_not() {
        // POSITIVE CONTROL for the media-sniff decision at the unfurl level: the same pipeline, two files.
        let (c, n, _) = corpus_net();
        let loop_ = ok(run(&n, &c.url("discord-cdn-mp4-loop")));
        let clip = ok(run(&n, &c.url("discord-cdn-mp4-audio")));
        assert_eq!(media_of(&loop_)["loop"], true);
        assert!(media_of(&clip).get("loop").is_none());
        assert_eq!(media_of(&clip)["no_audio"], Value::Null);
    }

    #[test]
    fn every_direct_media_wire_is_json_the_shim_can_forward() {
        let (c, n, _) = corpus_net();
        let w = to_wire(&run(&n, &c.url("discord-cdn-gif")));
        assert_eq!(w["ok"], true);
        assert_eq!(w["copy"]["mime"], "image/gif");
        assert_eq!(w["copy"]["bytes"], 95920);
        assert!(w["copy"]["mediaUrl"].as_str().unwrap().starts_with("https://cdn.discordapp.com/"));
        let w = to_wire(&run(&n, "https://pages.example/x"));
        assert_eq!(w["ok"], true);
        let (n2, _) = fixes_net();
        let w = to_wire(&run(&n2, "https://noicon.example/"));
        assert_eq!((w["snapshot"].as_bool(), w["snapshotable"].as_bool()), (Some(true), Some(true)));
        assert!(w.get("copy").is_none());
    }

    #[test]
    fn the_copy_caps_equal_the_shared_ones() {
        // packages/shared/link-embeds.ts LINK_EMBED_MEDIA_COPY_MAX_BYTES = { image: 8 MiB, video: 25 MiB }.
        let shared = include_str!("../../../../packages/shared/link-embeds.ts");
        assert!(shared.contains("LINK_EMBED_MEDIA_COPY_MAX_BYTES = { image: 8 * 1024 * 1024, video: 25 * 1024 * 1024 }"));
        assert_eq!((COPY_MAX_IMAGE_BYTES, COPY_MAX_VIDEO_BYTES), (8 * 1024 * 1024, 25 * 1024 * 1024));
        assert_eq!((copy_cap_for("image/gif"), copy_cap_for("video/mp4")), (COPY_MAX_IMAGE_BYTES, COPY_MAX_VIDEO_BYTES));
    }

    #[test]
    fn page_snapshot_flags_are_set_for_a_real_page_without_a_picture_only() {
        let (n, _) = fixes_net();
        let bare = ok(run(&n, "https://noicon.example/"));
        assert!(bare.snapshot);
        let wall = ok(run(&n, "https://walled.example/q"));
        assert!(!wall.snapshot && !wall.snapshotable, "a wall is never snapshotted");
        let (n, _) = article_net();
        let art = ok(run(&n, "https://news.example/article"));
        assert!(!art.snapshot && art.snapshotable, "a page with its own picture: only the flat-picture fallback");
        let unreachable = ok(run(&n, "https://unreachable.invalid/x"));
        assert!(!unreachable.snapshot && !unreachable.snapshotable);
    }

    // ═══ Reddit (embeds-fixes): old.reddit .json and the post page's own picture ═══

    fn reddit_net(www_json_blocked: bool, old_json_answers: bool) -> (Net, Arc<Fake>) {
        fake_net(Box::new(move |u, h| {
            let (host, p) = (u.host_str().unwrap(), u.path());
            let preview = ua_of(h) == EMBED_PREVIEW_UA;
            let blocked = || (403, vec![("content-type", "text/html".into())], b"You've been blocked by network security.".to_vec());
            match host {
                "www.reddit.com" if p == "/oembed" => json(unfurl!("providers/reddit-oembed.json")),
                "www.reddit.com" if p.starts_with("/comments/") => if www_json_blocked { blocked() } else { json(unfurl!("providers/reddit-post-video.json")) },
                // old.reddit.com answers the post .json to the link-preview UA (live 2026-11-23).
                "old.reddit.com" if p.starts_with("/comments/") => if old_json_answers && preview { json(unfurl!("live/reddit-live-image.json")) } else { blocked() },
                // The post PAGE: the real head (og:image = share.redd.it) to the preview UA, the block page to the browser UA.
                "www.reddit.com" if p.starts_with("/r/") => html(if preview { unfurl!("live/reddit-post-page.html") } else { unfurl!("live/reddit-post-page-blocked.html") }),
                "share.redd.it" | "i.redd.it" | "preview.redd.it" | "external-preview.redd.it" | "v.redd.it" => (200, vec![("content-type", "image/jpeg".into())], PNG.to_vec()),
                _ => (500, vec![], vec![]),
            }
        }))
    }

    #[test]
    fn reddit_every_json_blocked_gives_the_oembed_words_and_the_post_pages_picture_never_a_text_only_card() {
        let (n, f) = reddit_net(true, false);
        let r = ok(run(&n, "https://www.reddit.com/r/aww/comments/90bu6w/heat_index/"));
        assert_eq!((s(&r.embed, "kind"), s(&r.embed, "site"), s(&r.embed, "author"), s(&r.embed, "author_handle")), (Some("post"), Some("Reddit"), Some("r/aww"), Some("u/FootLoosePickleJuice")));
        assert!(s(&r.embed, "title").unwrap().starts_with("Heat index"));
        assert!(r.embed.get("media").is_none());
        assert_eq!(r.images.len(), 1);
        let hits = f.hits.lock().unwrap();
        let share = hits.iter().find(|h| url::Url::parse(&h.url).unwrap().host_str() == Some("share.redd.it")).expect("the page's og:image was fetched");
        assert_eq!(url::Url::parse(&share.url).unwrap().path(), "/preview/post/1y332n4", "the fixture page's og:image");
        assert_eq!(ua_of(&share.headers), EMBED_PREVIEW_UA, "same UA as the page read (Reddit draws the post only for it)");
        // The post's words are the post's: the page's summary does not become them.
        assert!(r.embed.get("description").is_none());
    }

    #[test]
    fn reddit_old_reddit_json_answers_the_preview_ua_the_full_post_and_the_page_is_not_read() {
        let (n, f) = reddit_net(true, true);
        let r = ok(run(&n, "https://www.reddit.com/r/aww/comments/1y332n4/my_new_cat_discovered_the_christmas_tree/"));
        assert_eq!((s(&r.embed, "kind"), s(&r.embed, "title"), s(&r.embed, "author"), s(&r.embed, "author_handle"), r.embed["comments"].as_i64()), (Some("post"), Some("My new cat discovered the Christmas Tree"), Some("r/aww"), Some("u/cubsfan1384"), Some(64)));
        assert_eq!(r.images.len(), 1);
        let hits = f.hits.lock().unwrap();
        let old = hits.iter().find(|h| h.url.starts_with("https://old.reddit.com/")).unwrap();
        assert_eq!(ua_of(&old.headers), EMBED_PREVIEW_UA);
        // A picture already: the page is not read again.
        assert!(hits.iter().all(|h| !(h.url.starts_with("https://www.reddit.com/r/"))));
    }
}
