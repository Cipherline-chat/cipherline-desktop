//! The IPC surface of the link embeds (media-embed/ipc.ts + unfurl/ipc.ts).
//!
//! Actions (shim names, Electron channels):
//! - `youtubeOEmbed`      `embed:youtube-oembed`        id -> `{ title, author }` | null
//! - `registerMedia`      `embed:register-media`        (url, kind) -> `{ ok, src }`
//! - `resolveClipMedia`   `embed:resolve-clip`          pageUrl -> `{ ok, src, ... }` | `{ ok: false, reason }`
//! - `registerClipMedia`  `embed:register-clip-media`   (pageUrl, mediaUrl) -> `{ ok, src }`
//! - `registerPostMedia`  `embed:register-post-media`   (pageUrl, mediaUrl) -> `{ ok, src }`
//! - `registerThumbMedia` `embed:register-thumb-media` (pageUrl, mediaUrl) -> `{ ok, src }` (a byte-budgeted entry for the SENDER's frame grab)
//! - `unfurlLink`         `embed:unfurl`                url -> `{ ok, embed, image?, icon?, images?, snapshot?, snapshotable?, copy? }` | `{ ok: false, reason }`
//! - `snapshotPage`       `embed:snapshot`              (url, token) -> `{ ok, bytesB64, mime, width, height, ms }` | `{ ok: false, reason }`
//! - `cancelPageSnapshot` `embed:snapshot-cancel`       token -> bool
//! - `fetchMediaCopy`     `embed:media-copy`            (url, maxBytes) -> `{ ok, bytesB64, mime, ... }` | `{ ok: false, reason }`
//!
//! Every argument is validated here; a bad one gets a quiet `{ ok: false }` / null, never an error
//! with detail (never coerced). `src` is a same-origin path (`/__cl/media/<token>`) the static
//! server streams. Logging is fixed words only: never a URL, host or id.

use super::clip_links::{clip_link_of, media_host_allowed, page_host_allowed, ClipProvider};
use super::clip_page::{parse_clip_page, ClipMedia};
use super::fetch::{assert_https_url_shape, fetch_text_pinned, Net, TextFetchOptions};
use super::media_probe::{fetch_media_copy, COPY_TIMEOUT};
use super::media_serve::{serve, MediaReply};
use super::page_snapshot::{SnapshotQueue, SnapshotResult};
use super::provider_links::{reddit_ref_of, x_status_ref_of};
use super::registry::{HostRule, MediaKind, MediaRegistry};
use super::text::re;
use super::unfurl::{copy_cap_for, to_wire, unfurl_link, CopyOffer, Reason, Unfurled};
use super::{youtube, Obj};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::Duration;

const PAGE_TIMEOUT: Duration = Duration::from_secs(4);
const PAGE_MAX_BYTES: usize = 512 * 1024;
const CLIP_CACHE_TTL_MS: u64 = 20 * 60_000;
const CLIP_CACHE_MAX: usize = 64;
pub const UNFURL_CONCURRENCY: usize = 3;
pub const UNFURL_CACHE_TTL_MS: u64 = 2 * 60_000;
const UNFURL_CACHE_MAX: usize = 12;
/// How long a link the unfurler flagged stays eligible for a snapshot / a media copy.
pub const ELIGIBLE_TTL_MS: u64 = 10 * 60_000;
const ELIGIBLE_MAX: usize = 32;
pub const COPY_CONCURRENCY: usize = 2;
/// What one frame grab may stream in total (its index + 2-3 seeks of a 1080p clip, with room).
pub const FRAME_GRAB_BUDGET_BYTES: u64 = 24 * 1024 * 1024;
/// A cached unfurl bigger than this (base64 pictures) is not kept.
const UNFURL_CACHE_MAX_BYTES: usize = 8 * 1024 * 1024;

fn video_path(p: &str) -> bool {
    re!(r"(?i)\.(mp4|m4v|webm|mov)$").is_match(p)
}
/// A post's video file: a video extension, or on v.redd.it Reddit's extensionless fallback names
/// (`DASH_720`, `DASH_9_6_M`, `CMAF_480`), which older posts still carry (PC 0.1.61: a 2018 post's
/// `fallback_url` is `/gyh95hiqc0b11/DASH_9_6_M?source=fallback`). The served type is still checked.
fn post_video_path(is_x: bool, p: &str) -> bool {
    video_path(p) || (!is_x && re!(r"^/[A-Za-z0-9]{1,32}/(?:DASH|CMAF)_[A-Za-z0-9_]{1,24}$").is_match(p))
}
fn image_path(p: &str) -> bool {
    re!(r"(?i)\.(png|jpe?g|gif|webp|avif)$").is_match(p)
}
/// The last path segment has NO extension (media by content: the sender found an extensionless link to be media).
fn bare_path(p: &str) -> bool {
    !re!(r"(?i)\.[a-z0-9]{1,6}$").is_match(p)
}

/// Links the unfurler flagged (snapshot / copy), for a while, bounded. Oldest first.
struct Gate<T> {
    items: Vec<(String, u64, T)>,
}

impl<T> Gate<T> {
    fn new() -> Self {
        Gate { items: Vec::new() }
    }
    fn mark(&mut self, url: &str, v: T, now: u64) {
        self.items.retain(|(k, _, _)| k != url);
        self.items.push((url.to_owned(), now, v));
        while self.items.len() > ELIGIBLE_MAX {
            self.items.remove(0);
        }
    }
    fn get(&self, url: &str, now: u64) -> Option<&T> {
        self.items.iter().find(|(k, at, _)| k == url && now.saturating_sub(*at) < ELIGIBLE_TTL_MS).map(|(_, _, v)| v)
    }
}

fn snapshot_token_ok(t: &str) -> bool {
    (8..=64).contains(&t.len()) && t.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

/// Video hosts a post's media may be on, per provider.
pub fn post_media_host_allowed(provider_is_x: bool, hostname: &str) -> bool {
    let h = hostname.to_ascii_lowercase();
    if provider_is_x {
        h == "video.twimg.com"
    } else {
        h == "v.redd.it"
    }
}

fn ok_src(src: String) -> Value {
    json!({ "ok": true, "src": src })
}
fn not_ok() -> Value {
    json!({ "ok": false })
}

struct Flight {
    done: Mutex<Option<Value>>,
    cv: Condvar,
}

pub struct Embeds {
    net: Net,
    registry: Mutex<MediaRegistry>,
    now: Arc<dyn Fn() -> u64 + Send + Sync>,
    sleep: Arc<dyn Fn(Duration) + Send + Sync>,
    clips: Mutex<Vec<(String, ClipMedia, u64)>>,
    unfurl_cache: Mutex<Vec<(String, u64, Value)>>,
    unfurl_flights: Mutex<HashMap<String, Arc<Flight>>>,
    active: Mutex<usize>,
    slot: Condvar,
    snapshot_gate: Mutex<Gate<()>>,
    copy_gate: Mutex<Gate<CopyOffer>>,
    copy_active: Mutex<usize>,
    copy_slot: Condvar,
    snapshotter: OnceLock<Arc<SnapshotQueue>>,
    bandcamp: super::bandcamp::Cache,
}

impl Embeds {
    pub fn new(net: Net) -> Self {
        let start = std::time::Instant::now();
        Self::with(net, MediaRegistry::new(), Arc::new(move || start.elapsed().as_millis() as u64), Arc::new(std::thread::sleep))
    }

    pub fn with(net: Net, registry: MediaRegistry, now: Arc<dyn Fn() -> u64 + Send + Sync>, sleep: Arc<dyn Fn(Duration) + Send + Sync>) -> Self {
        Embeds { net, registry: Mutex::new(registry), now, sleep, clips: Mutex::new(vec![]), unfurl_cache: Mutex::new(vec![]), unfurl_flights: Mutex::new(HashMap::new()), active: Mutex::new(0), slot: Condvar::new(), snapshot_gate: Mutex::new(Gate::new()), copy_gate: Mutex::new(Gate::new()), copy_active: Mutex::new(0), copy_slot: Condvar::new(), snapshotter: OnceLock::new(), bandcamp: Default::default() }
    }

    /// The page snapshotter (the hidden-window runner), installed once by the shell. Without one a snapshot
    /// is answered `{ ok: false, reason: 'failed' }`, the renderer's documented failure.
    pub fn set_snapshotter(&self, q: Arc<SnapshotQueue>) {
        let _ = self.snapshotter.set(q);
    }

    fn register(&self, url: &str, kind: MediaKind, rule: Option<HostRule>) -> Result<String, String> {
        self.registry.lock().map_err(|_| "poisoned".to_string())?.register(url, kind, rule)
    }

    fn register_budgeted(&self, url: &str, kind: MediaKind, rule: Option<HostRule>, budget: u64) -> Result<String, String> {
        self.registry.lock().map_err(|_| "poisoned".to_string())?.register_with(url, kind, rule, Some(budget))
    }

    // ── embed:youtube-oembed ───────────────────────────────────────────────

    pub fn youtube_oembed(&self, id: &Value) -> Value {
        let Some(id) = id.as_str() else { return Value::Null };
        match youtube::meta_for(&self.net, id) {
            Some(m) => json!({ "title": m.title, "author": m.author }),
            None => Value::Null,
        }
    }

    // ── embed:bandcamp-player ──────────────────────────────────────────────

    /// A Bandcamp album / track page → `{ kind, id }` for its player, read on play from that artist's subdomain.
    pub fn bandcamp_player(&self, page_url: &Value) -> Value {
        super::bandcamp::resolve(&self.net, &self.bandcamp, (self.now)(), page_url)
    }

    // ── embed:register-media ───────────────────────────────────────────────

    /// A direct media link (the URL itself is the file).
    pub fn register_direct(&self, url: &Value, kind: &Value) -> Value {
        let (Some(url), Some(kind)) = (url.as_str(), kind.as_str().and_then(MediaKind::parse)) else { return not_ok() };
        let Ok(parsed) = url::Url::parse(url) else { return not_ok() };
        // By content (embeds-media-everywhere): the kind's extension, or none at all (the protocol serves only
        // a response whose type is the kind's; octet-stream only for a matching extension).
        let fits = match kind {
            MediaKind::Video => video_path(parsed.path()) || bare_path(parsed.path()),
            MediaKind::Image => image_path(parsed.path()) || bare_path(parsed.path()),
        };
        if !fits {
            return not_ok();
        }
        self.register(url, kind, None).map(ok_src).unwrap_or_else(|_| not_ok())
    }

    // ── embed:register-clip-media ──────────────────────────────────────────

    /// A sender-supplied video file for a clip page: the page URL must be a supported clip page,
    /// and the file an https video on THAT provider's media hosts.
    pub fn register_sender_clip_media(&self, page_url: &Value, media_url: &Value) -> Value {
        let (Some(page), Some(media)) = (page_url.as_str(), media_url.as_str()) else { return not_ok() };
        let Some(link) = clip_link_of(page) else { return not_ok() };
        if media.len() > 2048 {
            return not_ok();
        }
        let Ok(u) = url::Url::parse(media) else { return not_ok() };
        if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || u.port().is_some() {
            return not_ok();
        }
        let provider = link.provider;
        if !media_host_allowed(provider, u.host_str().unwrap_or("")) || image_path(u.path()) {
            return not_ok();
        }
        let rule: HostRule = Arc::new(move |h| media_host_allowed(provider, h));
        self.register(u.as_str(), MediaKind::Video, Some(rule)).map(ok_src).unwrap_or_else(|_| not_ok())
    }

    // ── embed:register-post-media ──────────────────────────────────────────

    /// A sender-supplied video file for a POST (an X status or a Reddit post): the page URL must be
    /// one, and the file an https video on that provider's own media host.
    pub fn register_sender_post_media(&self, page_url: &Value, media_url: &Value) -> Value {
        let (Some(page), Some(media)) = (page_url.as_str(), media_url.as_str()) else { return not_ok() };
        let is_x = if x_status_ref_of(page).is_some() {
            true
        } else if reddit_ref_of(page).is_some() {
            false
        } else {
            return not_ok();
        };
        if media.len() > 2048 {
            return not_ok();
        }
        let Ok(u) = url::Url::parse(media) else { return not_ok() };
        if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || u.port().is_some() {
            return not_ok();
        }
        if !post_media_host_allowed(is_x, u.host_str().unwrap_or("")) || !post_video_path(is_x, u.path()) {
            return not_ok();
        }
        let rule: HostRule = Arc::new(move |h| post_media_host_allowed(is_x, h));
        self.register(u.as_str(), MediaKind::Video, Some(rule)).map(ok_src).unwrap_or_else(|_| not_ok())
    }

    // ── embed:register-thumb-media ─────────────────────────────────────────

    /// The video file a SENDER's frame grab may stream, with a fresh byte-budgeted registration. Refused:
    /// anything that is not a clip page, a post, or a direct video link naming itself; a file off that
    /// provider's media hosts; an image path.
    pub fn register_thumb_media(&self, page_url: &Value, media_url: &Value) -> Value {
        let (Some(page), Some(media)) = (page_url.as_str(), media_url.as_str()) else { return not_ok() };
        if media.len() > 2048 {
            return not_ok();
        }
        let Ok(u) = url::Url::parse(media) else { return not_ok() };
        if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || u.port().is_some() {
            return not_ok();
        }
        if image_path(u.path()) {
            return not_ok();
        }
        let host = u.host_str().unwrap_or("").to_owned();
        let rule: Option<HostRule> = if let Some(link) = clip_link_of(page) {
            let provider = link.provider;
            if !media_host_allowed(provider, &host) {
                return not_ok();
            }
            Some(Arc::new(move |h: &str| media_host_allowed(provider, h)))
        } else if let Some(is_x) = if x_status_ref_of(page).is_some() { Some(true) } else if reddit_ref_of(page).is_some() { Some(false) } else { None } {
            if !post_media_host_allowed(is_x, &host) || !post_video_path(is_x, u.path()) {
                return not_ok();
            }
            Some(Arc::new(move |h: &str| post_media_host_allowed(is_x, h)))
        } else if page != media || !(video_path(u.path()) || bare_path(u.path())) {
            // Only a direct video link naming itself: a video extension, or none (decided by its bytes).
            // The protocol serves only a real video/* response, within the budget.
            return not_ok();
        } else {
            None
        };
        self.register_budgeted(u.as_str(), MediaKind::Video, rule, FRAME_GRAB_BUDGET_BYTES).map(ok_src).unwrap_or_else(|_| not_ok())
    }

    // ── embed:resolve-clip ─────────────────────────────────────────────────

    fn clip_media_for(&self, key: &str, page_url: &str, provider: ClipProvider) -> Result<Option<ClipMedia>, ()> {
        let now = (self.now)();
        if let Some((_, m, at)) = self.clips.lock().map_err(|_| ())?.iter().find(|(k, _, at)| k == key && now.saturating_sub(*at) < CLIP_CACHE_TTL_MS) {
            let _ = at;
            return Ok(Some(m.clone()));
        }
        let allowed = move |h: &str| page_host_allowed(provider, h);
        let page = fetch_text_pinned(
            &self.net,
            page_url,
            &TextFetchOptions { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", allowed_types: &["text/html", "application/xhtml+xml"], max_bytes: PAGE_MAX_BYTES, timeout: PAGE_TIMEOUT, max_redirects: 3, truncate: true, host_allowed: Some(&allowed) },
        )
        .map_err(|_| ())?;
        let media = parse_clip_page(&page.text, provider);
        if let Some(m) = &media {
            let mut c = self.clips.lock().map_err(|_| ())?;
            c.retain(|(k, _, _)| k != key);
            c.push((key.to_owned(), m.clone(), now));
            while c.len() > CLIP_CACHE_MAX {
                c.remove(0);
            }
        }
        Ok(media)
    }

    /// Clip-page resolution, cached per clip (signed URLs last hours; 20 min is well inside).
    pub fn resolve_clip(&self, page_url: &Value) -> Value {
        let unsupported = || json!({ "ok": false, "reason": "unsupported" });
        let Some(link) = page_url.as_str().and_then(clip_link_of) else { return unsupported() };
        let media = match &link.direct_url {
            Some(d) => Ok(Some(ClipMedia { url: d.clone(), width: None, height: None, title: None })),
            None => self.clip_media_for(&format!("{:?}:{}", link.provider, link.id), link.page_url.as_deref().unwrap_or(""), link.provider),
        };
        let media = match media {
            Err(()) => return json!({ "ok": false, "reason": "failed" }),
            Ok(None) => return json!({ "ok": false, "reason": "no-media" }),
            Ok(Some(m)) => m,
        };
        let provider = link.provider;
        let rule: HostRule = Arc::new(move |h| media_host_allowed(provider, h));
        match self.register(&media.url, MediaKind::Video, Some(rule)) {
            Ok(src) => Obj::new().set("ok", true).set("src", src).opt("width", media.width).opt("height", media.height).opt("title", media.title).build(),
            Err(_) => json!({ "ok": false, "reason": "no-media" }),
        }
    }

    // ── embed:unfurl ───────────────────────────────────────────────────────

    fn acquire(&self) {
        let mut a = self.active.lock().unwrap();
        while *a >= UNFURL_CONCURRENCY {
            a = self.slot.wait(a).unwrap();
        }
        *a += 1;
    }
    fn release(&self) {
        *self.active.lock().unwrap() -= 1;
        self.slot.notify_one();
    }

    /// At most `UNFURL_CONCURRENCY` unfurls run at once (a pasted list of links must not open dozens
    /// of connections), the same URL asked twice while in flight shares one run, and a finished
    /// result is reused for 2 minutes so typing around a link does not refetch it.
    pub fn unfurl(&self, url: &Value) -> Value {
        let invalid = || json!({ "ok": false, "reason": "invalid" });
        let Some(url) = url.as_str().filter(|u| !u.is_empty() && u.len() <= 2048) else { return invalid() };
        let now = (self.now)();
        if let Some((_, _, v)) = self.unfurl_cache.lock().unwrap().iter().find(|(k, at, _)| k == url && now.saturating_sub(*at) < UNFURL_CACHE_TTL_MS) {
            return v.clone();
        }
        let (flight, leader) = {
            let mut f = self.unfurl_flights.lock().unwrap();
            match f.get(url) {
                Some(x) => (x.clone(), false),
                None => {
                    let x = Arc::new(Flight { done: Mutex::new(None), cv: Condvar::new() });
                    f.insert(url.to_owned(), x.clone());
                    (x, true)
                }
            }
        };
        if !leader {
            let mut d = flight.done.lock().unwrap();
            while d.is_none() {
                d = flight.cv.wait(d).unwrap();
            }
            return d.clone().unwrap();
        }
        self.acquire();
        let sleep = self.sleep.clone();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| unfurl_link(&self.net, url, &*sleep))).unwrap_or(Err(Reason::Failed));
        self.release();
        // Fixed words only: the kind of card (or the refusal), never the URL or its host.
        crate::hlog!("embed: unfurl {}", match &result {
            Ok(u) => u.embed.get("kind").and_then(Value::as_str).unwrap_or("?"),
            Err(r) => r.as_str(),
        });
        if let Ok(u) = &result {
            self.mark_eligible(url, u);
        }
        let wire = to_wire(&result);
        if !matches!(result, Err(Reason::Failed)) {
            let size = wire.to_string().len();
            if size <= UNFURL_CACHE_MAX_BYTES {
                let mut c = self.unfurl_cache.lock().unwrap();
                c.retain(|(k, _, _)| k != url);
                c.push((url.to_owned(), (self.now)(), wire.clone()));
                while c.len() > UNFURL_CACHE_MAX {
                    c.remove(0);
                }
            }
        }
        *flight.done.lock().unwrap() = Some(wire.clone());
        flight.cv.notify_all();
        self.unfurl_flights.lock().unwrap().remove(url);
        wire
    }

    fn mark_eligible(&self, url: &str, u: &Unfurled) {
        let now = (self.now)();
        if u.snapshot || u.snapshotable {
            self.snapshot_gate.lock().unwrap().mark(url, (), now);
        }
        if let Some(c) = &u.copy {
            self.copy_gate.lock().unwrap().mark(url, c.clone(), now);
        }
    }

    // ── embed:snapshot / embed:snapshot-cancel ─────────────────────────────

    /// A picture of a page that has none of its own. ONLY for a URL this unfurler flagged (`snapshot` /
    /// `snapshotable`) in the last 10 minutes (never a wall, an error status, an unreachable host, a bare
    /// media file, or a URL the renderer made up). The counters are for the host log, never the renderer.
    pub fn snapshot(&self, url: &Value, token: &Value) -> Value {
        let fail = |r: &str| json!({ "ok": false, "reason": r });
        let (Some(url), Some(token)) = (url.as_str(), token.as_str().filter(|t| snapshot_token_ok(t))) else { return fail("invalid") };
        if assert_https_url_shape(url).is_err() {
            return fail("invalid");
        }
        if self.snapshot_gate.lock().unwrap().get(url, (self.now)()).is_none() {
            return fail("not-eligible");
        }
        let Some(q) = self.snapshotter.get() else { return fail("failed") };
        match q.request(url, token) {
            SnapshotResult::Ok { png, width, height, ms } => {
                use base64::Engine;
                json!({ "ok": true, "bytesB64": base64::engine::general_purpose::STANDARD.encode(png), "mime": "image/png", "width": width, "height": height, "ms": ms })
            }
            SnapshotResult::Fail(r) => fail(r),
        }
    }

    pub fn cancel_snapshot(&self, token: &Value) -> Value {
        let Some(t) = token.as_str().filter(|t| snapshot_token_ok(t)) else { return json!(false) };
        json!(self.snapshotter.get().is_some_and(|q| q.cancel(t)))
    }

    // ── embed:media-copy ───────────────────────────────────────────────────

    /// The WHOLE media file of an expiring link, for the copy the sender attaches. ONLY for a URL this
    /// unfurler returned a copy offer for in the last 10 minutes, only the file the offer names, at most
    /// min(maxBytes, the cap for its type), and its bytes must sniff as the offered type.
    pub fn media_copy(&self, url: &Value, max_bytes: &Value) -> Value {
        let fail = |r: &str| json!({ "ok": false, "reason": r });
        let Some(url) = url.as_str().filter(|u| !u.is_empty() && u.len() <= 2048) else { return fail("invalid") };
        // An integer > 0 only (a float, a string, a negative number or 0 is never coerced).
        let Some(max) = max_bytes.as_u64().filter(|m| *m > 0) else { return fail("invalid") };
        let Some(offer) = self.copy_gate.lock().unwrap().get(url, (self.now)()).cloned() else { return fail("not-eligible") };
        let cap = max.min(copy_cap_for(&offer.mime));
        if offer.bytes.is_some_and(|b| b > cap) {
            return fail("too-large");
        }
        {
            let mut a = self.copy_active.lock().unwrap();
            while *a >= COPY_CONCURRENCY {
                a = self.copy_slot.wait(a).unwrap();
            }
            *a += 1;
        }
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| fetch_media_copy(&self.net, &offer.media_url, cap as usize, &offer.mime, COPY_TIMEOUT)));
        *self.copy_active.lock().unwrap() -= 1;
        self.copy_slot.notify_one();
        match r {
            Ok(Ok((bytes, f))) => {
                use base64::Engine;
                let mut o = Obj::new().set("ok", true).set("bytesB64", base64::engine::general_purpose::STANDARD.encode(bytes)).set("mime", f.mime.as_str());
                if let Some((w, h)) = f.width.zip(f.height) {
                    o = o.set("width", w).set("height", h);
                }
                o = o.opt("duration_s", f.duration_s.filter(|d| *d > 0.0)).opt("has_audio", f.has_audio).opt("animated", f.animated);
                o.build()
            }
            Ok(Err(e)) => fail(e.as_str()),
            Err(_) => fail("failed"),
        }
    }

    // ── the media endpoint ─────────────────────────────────────────────────

    /// What the static server sends for `GET|HEAD /__cl/media/<token>` (None = not a media path).
    pub fn serve_media(&self, request_path: &str, head: bool, range: Option<&str>) -> Option<MediaReply> {
        if !request_path.starts_with(super::registry::MEDIA_PATH_PREFIX) {
            return None;
        }
        let entry = self.registry.lock().ok()?.lookup_path(request_path);
        let Some(entry) = entry else {
            // Unregistered, guessed or evicted: a 404 and no network request at all.
            return Some(MediaReply { status: 404, headers: vec![("Cache-Control".into(), "no-store".into())], body: None, body_len: None });
        };
        Some(serve(&self.net, &entry, head, range, &|line| crate::hlog!("embed: {line}")))
    }
}

static GLOBAL: OnceLock<Embeds> = OnceLock::new();

pub fn global() -> &'static Embeds {
    GLOBAL.get_or_init(|| Embeds::new(Net::system()))
}

/// Tests that drive the real static server install a fake-network instance first (once per process).
#[cfg(test)]
pub(crate) fn install_global_for_test(e: Embeds) -> bool {
    GLOBAL.set(e).is_ok()
}

/// `host_action` entry: `None` = not an embed action.
pub fn action(action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    let a = |i: usize| args.get(i).unwrap_or(&Value::Null);
    let e = || global();
    Some(Ok(match action {
        "youtubeOEmbed" => e().youtube_oembed(a(0)),
        "bandcampPlayer" => e().bandcamp_player(a(0)),
        "registerMedia" => e().register_direct(a(0), a(1)),
        "resolveClipMedia" => e().resolve_clip(a(0)),
        "registerClipMedia" => e().register_sender_clip_media(a(0), a(1)),
        "registerPostMedia" => e().register_sender_post_media(a(0), a(1)),
        "registerThumbMedia" => e().register_thumb_media(a(0), a(1)),
        "unfurlLink" => e().unfurl(a(0)),
        "snapshotPage" => e().snapshot(a(0), a(1)),
        "cancelPageSnapshot" => e().cancel_snapshot(a(0)),
        "fetchMediaCopy" => e().media_copy(a(0), a(1)),
        _ => return None,
    }))
}

#[cfg(test)]
mod tests {
    use super::super::fetch::testkit::*;
    use super::super::fx::{clip, unfurl as ufx};
    use super::super::registry::MEDIA_PATH_PREFIX;
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn embeds(handler: Handler) -> (Embeds, Arc<Fake>, Arc<AtomicU64>) {
        let (net, fake) = fake_net(handler);
        let t = Arc::new(AtomicU64::new(0));
        let t2 = t.clone();
        (Embeds::with(net, MediaRegistry::new(), Arc::new(move || t2.load(Ordering::SeqCst)), Arc::new(|_| {})), fake, t)
    }
    fn nothing() -> Handler {
        Box::new(|_, _| (500, vec![], vec![]))
    }
    fn src(v: &Value) -> String {
        assert_eq!(v["ok"], true, "{v}");
        let s = v["src"].as_str().unwrap().to_owned();
        assert!(s.starts_with(MEDIA_PATH_PREFIX));
        s
    }

    #[test]
    fn register_media_validates_every_argument_and_never_coerces() {
        let (e, _, _) = embeds(nothing());
        assert!(src(&e.register_direct(&json!("https://cdn.example/a.mp4?x=1"), &json!("video"))).len() > 20);
        src(&e.register_direct(&json!("https://cdn.example/a.PNG"), &json!("image")));
        for (u, k) in [
            (json!("https://cdn.example/a.mp4"), json!("image")),
            (json!("https://cdn.example/a.png"), json!("video")),
            (json!("https://cdn.example/a.mp4"), json!("audio")),
            (json!("https://cdn.example/a.mp4"), json!(null)),
            (json!("http://cdn.example/a.mp4"), json!("video")),
            (json!("https://u:p@cdn.example/a.mp4"), json!("video")),
            (json!(7), json!("video")),
            (json!(null), json!("video")),
            (json!({"toString": 1}), json!("video")),
            (json!("https://cdn.example/a.exe"), json!("video")),
            (json!(format!("https://cdn.example/{}.mp4", "a".repeat(2100))), json!("video")),
        ] {
            assert_eq!(e.register_direct(&u, &k), json!({ "ok": false }), "{u} {k}");
        }
    }

    #[test]
    fn sender_clip_media_must_be_on_the_providers_own_media_hosts() {
        let (e, _, _) = embeds(nothing());
        let page = json!("https://medal.tv/games/valorant/clips/nYiYMMGqugp5N9XWt");
        src(&e.register_sender_clip_media(&page, &json!("https://cdn.medal.tv/mediac/a.mp4?auth=1")));
        for (p, m) in [
            (json!("https://example.com/not-a-clip"), json!("https://cdn.medal.tv/a.mp4")),
            (page.clone(), json!("https://evil.example/a.mp4")),
            (page.clone(), json!("https://cdn.medal.tv.evil.example/a.mp4")),
            (page.clone(), json!("http://cdn.medal.tv/a.mp4")),
            (page.clone(), json!("https://cdn.medal.tv:8443/a.mp4")),
            (page.clone(), json!("https://cdn.medal.tv/a.gif")),
            (page.clone(), json!("https://u:p@cdn.medal.tv/a.mp4")),
            (page.clone(), json!(5)),
            (json!(5), json!("https://cdn.medal.tv/a.mp4")),
        ] {
            assert_eq!(e.register_sender_clip_media(&p, &m), json!({ "ok": false }), "{p} {m}");
        }
    }

    #[test]
    fn sender_post_media_is_video_twimg_or_v_redd_it_only() {
        let (e, _, _) = embeds(nothing());
        src(&e.register_sender_post_media(&json!("https://x.com/jack/status/20"), &json!("https://video.twimg.com/ext_tw_video/1/a.mp4?tag=14")));
        src(&e.register_sender_post_media(&json!("https://redd.it/90bu6w"), &json!("https://v.redd.it/zv89llsvexb11/DASH_720.mp4?source=fallback")));
        // Older posts' extensionless fallback names (live, a 2018 post).
        src(&e.register_sender_post_media(&json!("https://www.reddit.com/r/aww/comments/90bu6w/heat_index/"), &json!("https://v.redd.it/gyh95hiqc0b11/DASH_9_6_M?source=fallback")));
        src(&e.register_sender_post_media(&json!("https://redd.it/90bu6w"), &json!("https://v.redd.it/gyh95hiqc0b11/CMAF_480")));
        for (p, m) in [
            (json!("https://x.com/jack/status/20"), json!("https://v.redd.it/zv/DASH_720.mp4")), // the other provider's host
            (json!("https://redd.it/90bu6w"), json!("https://video.twimg.com/a.mp4")),
            (json!("https://x.com/jack/status/20"), json!("https://video.twimg.com/a.gif")),
            (json!("https://x.com/jack/status/20"), json!("https://video.twimg.com/playlist.m3u8")),
            (json!("https://x.com/jack"), json!("https://video.twimg.com/a.mp4")),
            (json!("https://fxtwitter.com/jack/status/20"), json!("https://video.twimg.com/a.mp4")),
            (json!("https://x.com/jack/status/20"), json!("http://video.twimg.com/a.mp4")),
            (json!("https://x.com/jack/status/20"), json!("https://video.twimg.com.evil.example/a.mp4")),
            (json!("https://x.com/jack/status/20"), json!("https://video.twimg.com/ext_tw_video/1/DASH_720")), // extensionless only on v.redd.it
            (json!("https://redd.it/90bu6w"), json!("https://v.redd.it/gyh95hiqc0b11/HLSPlaylist")),
            (json!("https://redd.it/90bu6w"), json!("https://v.redd.it/gyh95hiqc0b11/DASH_9_6_M/x")),
            (json!("https://redd.it/90bu6w"), json!("https://v.redd.it/DASH_720")),
            (json!("https://redd.it/90bu6w"), json!("https://v.redd.it/gyh95hiqc0b11/DASH_720.m3u8")),
        ] {
            assert_eq!(e.register_sender_post_media(&p, &m), json!({ "ok": false }), "{p} {m}");
        }
    }

    #[test]
    fn resolve_clip_fetches_the_page_once_registers_and_caches_for_20_minutes() {
        let (e, fake, t) = embeds(Box::new(|u, _| if u.host_str() == Some("medal.tv") { html(clip!("medal-clip.html")) } else { (500, vec![], vec![]) }));
        let page = json!("https://medal.tv/games/valorant/clips/nYiYMMGqugp5N9XWt");
        let r = e.resolve_clip(&page);
        src(&r);
        assert_eq!((r["width"].as_u64(), r["height"].as_u64(), r["title"].as_str()), (Some(1280), Some(720), Some("wyw my sweetie // Clips in my Discord")));
        assert_eq!(fake.hits.lock().unwrap().len(), 1);
        src(&e.resolve_clip(&page));
        assert_eq!(fake.hits.lock().unwrap().len(), 1, "second ask comes from the cache");
        t.store(CLIP_CACHE_TTL_MS + 1, Ordering::SeqCst);
        src(&e.resolve_clip(&page));
        assert_eq!(fake.hits.lock().unwrap().len(), 2, "after 20 minutes the page is read again");
    }

    #[test]
    fn resolve_clip_direct_urls_unsupported_no_media_and_failures() {
        let (e, fake, _) = embeds(Box::new(|u, _| match u.host_str().unwrap() {
            "streamable.com" => html("<html><head><title>x</title></head></html>"),
            _ => (500, vec![], vec![]),
        }));
        src(&e.resolve_clip(&json!("https://giphy.com/gifs/abc-xyz123456")));
        assert!(fake.hits.lock().unwrap().is_empty(), "Giphy is never fetched");
        src(&e.resolve_clip(&json!("https://i.imgur.com/A61SaA1.gifv")));
        for bad in [json!("https://example.com/x"), json!(null), json!(3), json!("http://medal.tv/clips/abcd1234")] {
            assert_eq!(e.resolve_clip(&bad), json!({ "ok": false, "reason": "unsupported" }), "{bad}");
        }
        assert_eq!(e.resolve_clip(&json!("https://streamable.com/moo")), json!({ "ok": false, "reason": "no-media" }));
        assert_eq!(e.resolve_clip(&json!("https://medal.tv/clips/abcd1234")), json!({ "ok": false, "reason": "failed" }));
    }

    #[test]
    fn youtube_oembed_takes_only_an_id() {
        let (e, fake, _) = embeds(Box::new(|u, _| if u.path() == "/oembed" { json(ufx!("youtube-oembed.json")) } else { (500, vec![], vec![]) }));
        assert_eq!(e.youtube_oembed(&json!("jNQXAC9IVRw")), json!({ "title": "Me at the zoo", "author": "jawed" }));
        for bad in [json!("https://evil.example/"), json!("short"), json!(null), json!(12345678901u64), json!(["jNQXAC9IVRw"])] {
            assert_eq!(e.youtube_oembed(&bad), Value::Null, "{bad}");
        }
        assert_eq!(fake.hits.lock().unwrap().len(), 1, "only the valid id reached the network");
        assert!(fake.hits.lock().unwrap()[0].url.starts_with("https://www.youtube.com/oembed?"));
    }

    fn page_hits(f: &Arc<Fake>) -> usize {
        f.hits.lock().unwrap().iter().filter(|h| !h.url.contains("favicon")).count()
    }

    #[test]
    fn unfurl_validates_caches_ok_and_retries_failures() {
        let (e, fake, t) = embeds(Box::new(|u, _| match (u.host_str().unwrap(), u.path()) {
            ("news.example", "/article") => html(r#"<meta property="og:title" content="Hello">"#),
            ("www.youtube.com", _) | ("i.ytimg.com", _) => (500, vec![], vec![]),
            _ => (500, vec![], vec![]),
        }));
        for bad in [json!(null), json!(5), json!(""), json!("x".repeat(2049)), json!({ "a": 1 })] {
            assert_eq!(e.unfurl(&bad), json!({ "ok": false, "reason": "invalid" }), "{bad}");
        }
        assert!(fake.hits.lock().unwrap().is_empty());
        let a = e.unfurl(&json!("https://news.example/article"));
        assert_eq!((a["ok"].clone(), a["embed"]["title"].clone()), (json!(true), json!("Hello")));
        let n1 = fake.hits.lock().unwrap().len();
        assert_eq!(e.unfurl(&json!("https://news.example/article")), a);
        assert_eq!(fake.hits.lock().unwrap().len(), n1, "typing around a link does not refetch it");
        t.store(UNFURL_CACHE_TTL_MS + 1, Ordering::SeqCst);
        e.unfurl(&json!("https://news.example/article"));
        assert_eq!(fake.hits.lock().unwrap().len(), 2 * n1, "after the TTL it is fetched again");
        // A web page that gave nothing still answers (the minimal card) and is cached too.
        let m = e.unfurl(&json!("https://news.example/empty"));
        assert_eq!((m["ok"].clone(), m["embed"]["kind"].clone()), (json!(true), json!("card")));
        let n2 = fake.hits.lock().unwrap().len();
        e.unfurl(&json!("https://news.example/empty"));
        assert_eq!(fake.hits.lock().unwrap().len(), n2);
        // A real failure (YouTube with neither title nor picture) is not cached.
        let yt = json!("https://www.youtube.com/watch?v=jNQXAC9IVRw");
        assert_eq!(e.unfurl(&yt), json!({ "ok": false, "reason": "failed" }));
        let n3 = fake.hits.lock().unwrap().len();
        e.unfurl(&yt);
        assert!(fake.hits.lock().unwrap().len() > n3, "a failure is not cached");
    }

    #[test]
    fn concurrent_asks_for_the_same_url_share_one_run() {
        let (e, fake, _) = embeds(Box::new(|u, _| {
            if u.path() == "/favicon.ico" {
                return (404, vec![], vec![]);
            }
            std::thread::sleep(Duration::from_millis(60));
            html(r#"<meta property="og:title" content="Slow">"#)
        }));
        let e = Arc::new(e);
        let hs: Vec<_> = (0..6).map(|_| { let e = e.clone(); std::thread::spawn(move || e.unfurl(&json!("https://news.example/slow"))) }).collect();
        let outs: Vec<Value> = hs.into_iter().map(|h| h.join().unwrap()).collect();
        assert!(outs.iter().all(|o| o["embed"]["title"] == "Slow"));
        assert_eq!(page_hits(&fake), 1);
    }

    #[test]
    fn at_most_three_unfurls_run_at_once() {
        let live = Arc::new(AtomicU64::new(0));
        let peak = Arc::new(AtomicU64::new(0));
        let (l, p) = (live.clone(), peak.clone());
        let (e, _, _) = embeds(Box::new(move |_, _| {
            let n = l.fetch_add(1, Ordering::SeqCst) + 1;
            p.fetch_max(n, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(40));
            l.fetch_sub(1, Ordering::SeqCst);
            html(r#"<meta property="og:title" content="t">"#)
        }));
        let e = Arc::new(e);
        let hs: Vec<_> = (0..9).map(|i| { let e = e.clone(); std::thread::spawn(move || e.unfurl(&json!(format!("https://news.example/p{i}")))) }).collect();
        for h in hs {
            h.join().unwrap();
        }
        assert!(peak.load(Ordering::SeqCst) <= UNFURL_CONCURRENCY as u64, "peak {}", peak.load(Ordering::SeqCst));
        assert!(peak.load(Ordering::SeqCst) >= 2, "they did run in parallel");
    }

    #[test]
    fn the_media_endpoint_serves_only_registered_tokens() {
        let (e, fake, _) = embeds(Box::new(|_, _| (200, vec![("content-type", "video/mp4".into()), ("content-length", "5".into())], b"hello".to_vec())));
        let path = src(&e.register_direct(&json!("https://cdn.example/a.mp4"), &json!("video")));
        let r = e.serve_media(&path, false, None).unwrap();
        assert_eq!(r.status, 200);
        assert_eq!(fake.hits.lock().unwrap().len(), 1);
        for bad in ["/__cl/media/00000000000000000000000000000000", "/__cl/media/not-a-token", "/__cl/media/", "/__cl/media/../index.html"] {
            assert_eq!(e.serve_media(bad, false, None).unwrap().status, 404, "{bad}");
        }
        assert_eq!(fake.hits.lock().unwrap().len(), 1, "unregistered tokens cause no network request");
        assert!(e.serve_media("/assets/app.js", false, None).is_none());
    }

    #[test]
    fn action_dispatch_ignores_other_actions() {
        assert!(action("notAnEmbedAction", &[]).is_none());
        assert!(action("discordImportStatus", &[]).is_none());
    }

    // ═══ frame-grab registrations, snapshots and media copies ═══════════════

    #[test]
    fn register_media_accepts_an_extensionless_link_by_content_and_still_refuses_other_extensions() {
        let (e, _, _) = embeds(nothing());
        src(&e.register_direct(&json!("https://www.gravatar.com/avatar/abc123?s=128"), &json!("image")));
        src(&e.register_direct(&json!("https://cdn.example/stream/12345"), &json!("video")));
        assert_eq!(e.register_direct(&json!("https://cdn.example/file.exe"), &json!("video")), json!({ "ok": false }));
        assert_eq!(e.register_direct(&json!("https://cdn.example/a.mp4"), &json!("image")), json!({ "ok": false }));
    }

    #[test]
    fn thumb_media_is_a_fresh_budgeted_entry_for_the_unfurlers_own_files_only() {
        let (e, _, _) = embeds(nothing());
        let page = json!("https://medal.tv/games/valorant/clips/nYiYMMGqugp5N9XWt");
        let a = src(&e.register_thumb_media(&page, &json!("https://cdn.medal.tv/mediac/a.mp4?auth=1")));
        let b = src(&e.register_thumb_media(&page, &json!("https://cdn.medal.tv/mediac/a.mp4?auth=1")));
        assert_ne!(a, b, "a fresh token every time");
        let reg = e.registry.lock().unwrap();
        let spent = reg.lookup_path(&a).unwrap().budget.unwrap();
        assert_eq!(spent.load(Ordering::SeqCst) as u64, FRAME_GRAB_BUDGET_BYTES);
        drop(reg);
        // The player's own registration (resolve / register-clip-media) has no budget and keeps its token.
        let player = src(&e.register_sender_clip_media(&page, &json!("https://cdn.medal.tv/mediac/a.mp4?auth=1")));
        assert!(e.registry.lock().unwrap().lookup_path(&player).unwrap().budget.is_none());
        // A direct video link naming itself (by extension or none) and posts on their own hosts.
        src(&e.register_thumb_media(&json!("https://cdn.example/a.mp4"), &json!("https://cdn.example/a.mp4")));
        src(&e.register_thumb_media(&json!("https://cdn.example/stream/9"), &json!("https://cdn.example/stream/9")));
        src(&e.register_thumb_media(&json!("https://x.com/jack/status/20"), &json!("https://video.twimg.com/ext/a.mp4")));
        src(&e.register_thumb_media(&json!("https://redd.it/90bu6w"), &json!("https://v.redd.it/zv/DASH_720.mp4")));
        src(&e.register_thumb_media(&json!("https://redd.it/90bu6w"), &json!("https://v.redd.it/gyh95hiqc0b11/DASH_9_6_M?source=fallback")));
        for (p, m) in [
            (page.clone(), json!("https://evil.example/a.mp4")),
            (page.clone(), json!("https://cdn.medal.tv/a.gif")),
            (page.clone(), json!("http://cdn.medal.tv/a.mp4")),
            (page.clone(), json!("https://cdn.medal.tv:8443/a.mp4")),
            (page.clone(), json!("https://u:p@cdn.medal.tv/a.mp4")),
            (page.clone(), json!(5)),
            (json!(5), json!("https://cdn.medal.tv/a.mp4")),
            // A direct link must name ITSELF, and be a video path.
            (json!("https://cdn.example/a.mp4"), json!("https://other.example/a.mp4")),
            (json!("https://cdn.example/a.png"), json!("https://cdn.example/a.png")),
            (json!("https://cdn.example/a.exe"), json!("https://cdn.example/a.exe")),
            // A post's media only on that provider's host, as a video.
            (json!("https://x.com/jack/status/20"), json!("https://v.redd.it/zv/DASH_720.mp4")),
            (json!("https://x.com/jack/status/20"), json!("https://video.twimg.com/a.m3u8")),
            (json!("https://redd.it/90bu6w"), json!("https://v.redd.it/zv/a.jpg")),
        ] {
            assert_eq!(e.register_thumb_media(&p, &m), json!({ "ok": false }), "{p} {m}");
        }
    }

    fn corpus_embeds() -> (Embeds, Arc<Fake>) {
        let (c, n, f) = super::super::testcorpus::corpus_net();
        let _ = c;
        (Embeds::with(n, MediaRegistry::new(), Arc::new(|| 0), Arc::new(|_| {})), f)
    }

    #[test]
    fn media_copy_only_for_a_link_the_unfurler_offered_within_the_caps_and_the_type() {
        let (e, f) = corpus_embeds();
        let gif = super::super::testcorpus::load().url("discord-cdn-gif");
        let ask = |max: Value| e.media_copy(&json!(gif), &max);
        // Never offered: refused, and nothing is fetched.
        assert_eq!(ask(json!(1_000_000)), json!({ "ok": false, "reason": "not-eligible" }));
        assert!(f.hits.lock().unwrap().is_empty());
        let u = e.unfurl(&json!(gif));
        assert_eq!(u["copy"]["mime"], "image/gif");
        assert_eq!(u["copy"]["bytes"], 95920);
        f.hits.lock().unwrap().clear();
        // The renderer's limit below the file: refused before any download.
        assert_eq!(ask(json!(50_000)), json!({ "ok": false, "reason": "too-large" }));
        assert!(f.hits.lock().unwrap().is_empty());
        // Malformed limits are never coerced.
        for bad in [json!(0), json!(-5), json!(1.5), json!("1000000"), json!(null), json!([1])] {
            assert_eq!(ask(bad.clone()), json!({ "ok": false, "reason": "invalid" }), "{bad}");
        }
        assert_eq!(e.media_copy(&json!(5), &json!(1000)), json!({ "ok": false, "reason": "invalid" }));
        assert_eq!(e.media_copy(&json!(""), &json!(1000)), json!({ "ok": false, "reason": "invalid" }));
        // A URL the unfurler did not offer is refused even when it is the same host.
        assert_eq!(e.media_copy(&json!("https://cdn.discordapp.com/attachments/1/2/other.gif?ex=1&is=2&hm=3"), &json!(1_000_000)), json!({ "ok": false, "reason": "not-eligible" }));
        let ok = ask(json!(1_000_000));
        assert_eq!((ok["ok"].clone(), ok["mime"].clone(), ok["width"].clone(), ok["height"].clone(), ok["animated"].clone()), (json!(true), json!("image/gif"), json!(128), json!(128), json!(true)));
        use base64::Engine;
        assert_eq!(base64::engine::general_purpose::STANDARD.decode(ok["bytesB64"].as_str().unwrap()).unwrap().len(), 95920);
    }

    #[test]
    fn media_copy_offers_expire_and_the_offer_names_the_file() {
        let c = super::super::testcorpus::load();
        let (n, _) = {
            let c2 = super::super::testcorpus::load();
            super::super::testcorpus::net_with(Box::new(move |u, h| c2.answer(u, h)))
        };
        let t = Arc::new(AtomicU64::new(0));
        let t2 = t.clone();
        let e = Embeds::with(n, MediaRegistry::new(), Arc::new(move || t2.load(Ordering::SeqCst)), Arc::new(|_| {}));
        let png = c.url("discord-cdn-png");
        e.unfurl(&json!(png));
        assert_eq!(e.media_copy(&json!(png), &json!(1_000_000))["ok"], true);
        t.store(ELIGIBLE_TTL_MS + 1, Ordering::SeqCst);
        assert_eq!(e.media_copy(&json!(png), &json!(1_000_000)), json!({ "ok": false, "reason": "not-eligible" }), "an offer lasts 10 minutes");
    }

    struct FakeShots(std::sync::Mutex<Vec<(String, String)>>, SnapshotResult);
    impl super::super::page_snapshot::Runner for FakeShots {
        fn run(&self, url: &str, _c: &super::super::page_snapshot::Cancel) -> SnapshotResult {
            self.0.lock().unwrap().push((url.to_owned(), String::new()));
            self.1.clone()
        }
    }

    #[test]
    fn snapshot_only_for_a_url_the_unfurler_flagged_and_validates_every_argument() {
        let (e, fake, t) = embeds(Box::new(|u, _| match u.path() {
            "/page" => html("<html><head><title>Plain</title></head></html>"),
            "/wall" => (403, vec![("content-type", "text/html".into())], b"<title>Just a moment...</title>".to_vec()),
            _ => (404, vec![], vec![]),
        }));
        let shots = Arc::new(FakeShots(Default::default(), SnapshotResult::Ok { png: vec![1, 2, 3], width: 1200, height: 675, ms: 12 }));
        e.set_snapshotter(Arc::new(SnapshotQueue::new(shots.clone())));
        let tok = json!("tok-abcdefgh");
        let url = json!("https://news.example/page");
        // Never flagged (the renderer made the URL up): refused, no window.
        assert_eq!(e.snapshot(&url, &tok), json!({ "ok": false, "reason": "not-eligible" }));
        // Malformed arguments: invalid, before anything else.
        for (u, k) in [(json!(5), tok.clone()), (url.clone(), json!(5)), (url.clone(), json!("short")), (url.clone(), json!("has space 1234")), (url.clone(), json!("x".repeat(65))), (json!("http://news.example/page"), tok.clone()), (json!(null), json!(null))] {
            assert_eq!(e.snapshot(&u, &k), json!({ "ok": false, "reason": "invalid" }), "{u} {k}");
        }
        // Flagged by the unfurl (a real page without a picture): allowed.
        let w = e.unfurl(&url);
        assert_eq!(w["snapshot"], true);
        let r = e.snapshot(&url, &tok);
        assert_eq!((r["ok"].clone(), r["mime"].clone(), r["width"].clone(), r["height"].clone(), r["ms"].clone()), (json!(true), json!("image/png"), json!(1200), json!(675), json!(12)));
        assert_eq!(r["bytesB64"], "AQID");
        assert_eq!(shots.0.lock().unwrap().len(), 1);
        // A wall is never flagged: it was answered with the minimal card, so no snapshot.
        let wall = json!("https://walled.example/wall");
        let ww = e.unfurl(&wall);
        assert!(ww.get("snapshot").is_none() && ww.get("snapshotable").is_none());
        assert_eq!(e.snapshot(&wall, &tok), json!({ "ok": false, "reason": "not-eligible" }));
        // The flag lasts 10 minutes.
        t.store(ELIGIBLE_TTL_MS + 1, Ordering::SeqCst);
        assert_eq!(e.snapshot(&url, &tok), json!({ "ok": false, "reason": "not-eligible" }));
        let _ = fake;
    }

    #[test]
    fn snapshot_failures_use_the_renderers_words_and_without_a_window_it_is_failed() {
        let (e, _, _) = embeds(Box::new(|_, _| html("<html><head><title>Plain</title></head></html>")));
        let url = json!("https://news.example/page");
        e.unfurl(&url);
        // No window (e.g. not Windows): the documented failure shape.
        assert_eq!(e.snapshot(&url, &json!("tok-abcdefgh")), json!({ "ok": false, "reason": "failed" }));
        assert_eq!(e.cancel_snapshot(&json!("tok-abcdefgh")), json!(false));
        e.set_snapshotter(Arc::new(SnapshotQueue::new(Arc::new(FakeShots(Default::default(), SnapshotResult::Fail("login"))))));
        assert_eq!(e.snapshot(&url, &json!("tok-abcdefgh")), json!({ "ok": false, "reason": "login" }));
        for bad in [json!(5), json!(null), json!("short"), json!("a b c d e f g h")] {
            assert_eq!(e.cancel_snapshot(&bad), json!(false), "{bad}");
        }
    }
}
