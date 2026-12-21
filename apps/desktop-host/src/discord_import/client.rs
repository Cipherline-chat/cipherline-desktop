//! Minimal, polite Discord REST client for the structure importer
//! (`electron/discord-import/discord-client.ts`).
//!
//! Runs in the host process, on the user's own machine, with the user's own BOT
//! token (`Authorization: Bot <token>`, never a user token). Cipherline's
//! servers are never involved. The HTTP layer ([`Fetcher`]) and the clock
//! ([`Clock`]) are injected, so the rate-limit logic is unit-tested with fake
//! headers and 429s and no network.
//!
//! Rate limits follow Discord's documented behaviour:
//! - per-route buckets: `X-RateLimit-Bucket` links a route to a bucket,
//!   `X-RateLimit-Remaining` / `X-RateLimit-Reset-After` say when the next
//!   request may go; we wait BEFORE sending rather than eating a 429;
//! - a 429 is honoured (`retry_after` from the body, else `Retry-After`), and a
//!   `global` 429 blocks every route until it clears;
//! - 5xx and network failures back off exponentially (GET only, bounded);
//! - 401 / 403 / 404 are never retried (a bad token retried is how a client
//!   earns an IP ban: Discord counts invalid requests);
//! - every request has a timeout and can be cancelled ([`Cancel`]).

use super::redact::redact_text;
use super::util::{js_number, num};
use regex::Regex;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use zeroize::Zeroizing;

pub const DISCORD_API_BASE: &str = "https://discord.com/api/v10";
pub const DISCORD_CDN_BASE: &str = "https://cdn.discordapp.com";
/// A JSON answer bigger than this is refused (a member page of 1,000 people is a few MB).
pub const JSON_MAX_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    InvalidToken,
    Forbidden,
    NotFound,
    RateLimited,
    Server,
    Network,
    Timeout,
    Aborted,
    InvalidResponse,
    /// `GET /guilds/:id/members` refused: the bot's Server Members Intent is off.
    MembersIntent,
    /// A file bigger than the byte cap we will hold (the message is also `too_large`, for older callers).
    TooLarge,
}

impl ErrorKind {
    /// Electron's `DiscordErrorKind` string: labels for the report and the beta diagnostics event, never text from Discord.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InvalidToken => "invalid_token",
            Self::Forbidden => "forbidden",
            Self::NotFound => "not_found",
            Self::RateLimited => "rate_limited",
            Self::Server => "server",
            Self::Network => "network",
            Self::Timeout => "timeout",
            Self::Aborted => "aborted",
            Self::InvalidResponse => "invalid_response",
            Self::MembersIntent => "members_intent",
            Self::TooLarge => "too_large",
        }
    }
}

/// An error built from controlled text only: never a header, URL or body that could carry the token.
#[derive(Debug, Clone)]
pub struct DiscordApiError {
    pub kind: ErrorKind,
    pub message: String,
    pub status: Option<u16>,
    /// Discord's own JSON error code (e.g. 50001 Missing Access), a number, never free text.
    pub discord_code: Option<i64>,
    pub retry_after_ms: Option<i64>,
}

impl DiscordApiError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into(), status: None, discord_code: None, retry_after_ms: None }
    }
    fn with_status(mut self, status: u16) -> Self {
        self.status = Some(status);
        self
    }
    fn with_code(mut self, code: Option<i64>) -> Self {
        self.discord_code = code;
        self
    }
}

impl std::fmt::Display for DiscordApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

pub type ApiResult<T> = Result<T, DiscordApiError>;

/// What the wizard's Cancel flips. A handler captures the current one when it starts, so a cancel
/// aborts what was in flight before it and not what starts after (`inflight` in ipc.ts).
#[derive(Clone, Default)]
pub struct Cancel(Arc<AtomicBool>);

impl Cancel {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

// ── injected HTTP + clock ────────────────────────────────────────────────

pub struct HttpRequest<'a> {
    pub url: &'a str,
    pub headers: Vec<(&'a str, String)>,
    pub timeout: Duration,
    /// The most body bytes worth reading; past it the response says `over_limit` instead.
    pub max_body: u64,
    /// A file download (media host): the body gets a total deadline ([`media_body_deadline_ms`]) and a body that
    /// stalls or breaks comes back as the response's `body_error`, not as a failed request (the headers did arrive).
    pub media_body: bool,
}

/// Why a media body could not be read to the end.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BodyError {
    /// The total deadline ran out.
    Timeout,
    /// The connection broke (Electron: undici "terminated").
    Interrupted,
}

/// The deadline for a media body, counted from the answer's headers: 60 s + 4 s per MiB (at least 256 KiB/s), at
/// most 15 min. `declared` is the Content-Length when there was one; without it the size is assumed to be the cap.
pub fn media_body_deadline_ms(declared: Option<u64>, max_bytes: u64) -> u64 {
    let size = declared.filter(|d| *d > 0).unwrap_or(max_bytes);
    (15 * 60_000u64).min(60_000 + size.div_ceil(256 * 1024) * 1000)
}

pub struct HttpResponse {
    pub status: u16,
    /// Lower-case names.
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
    /// The body was bigger than `max_body` (declared by `Content-Length`, or actually longer): `body` is not the whole thing.
    pub over_limit: bool,
    /// Set only for a `media_body` request whose body did not arrive whole (`body` is then not the whole thing).
    pub body_error: Option<BodyError>,
}

impl HttpResponse {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).map(String::as_str)
    }
}

#[derive(Debug)]
pub enum FetchError {
    Timeout,
    /// A short fixed word for the failure class (never a URL or header text); redacted again by the client.
    Network(String),
    Aborted,
}

pub trait Fetcher: Send + Sync {
    /// One GET. Never follows a redirect (a 3xx is a [`FetchError::Network`]). Returns every HTTP status as a response.
    fn get(&self, req: &HttpRequest, cancel: &Cancel) -> Result<HttpResponse, FetchError>;
}

pub trait Clock: Send + Sync {
    fn now_ms(&self) -> i64;
    /// Sleep `ms`, returning early when `cancel` flips.
    fn sleep_ms(&self, ms: i64, cancel: &Cancel);
    fn random(&self) -> f64;
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> i64 {
        super::util::now_ms()
    }
    fn sleep_ms(&self, ms: i64, cancel: &Cancel) {
        let end = std::time::Instant::now() + Duration::from_millis(ms.max(0) as u64);
        while !cancel.is_cancelled() {
            let left = end.saturating_duration_since(std::time::Instant::now());
            if left.is_zero() {
                return;
            }
            std::thread::sleep(left.min(Duration::from_millis(100)));
        }
    }
    fn random(&self) -> f64 {
        f64::from(rand_core::RngCore::next_u32(&mut rand_core::OsRng)) / 4_294_967_296.0
    }
}

#[derive(Clone)]
pub struct ClientConfig {
    pub fetcher: Arc<dyn Fetcher>,
    pub clock: Arc<dyn Clock>,
    pub timeout_ms: u64,
    /// Retries for 429 / 5xx / network, per request.
    pub max_retries: u32,
    /// A single wait longer than this is surfaced to the caller instead of blocking.
    pub max_wait_ms: i64,
}

impl ClientConfig {
    pub fn new(fetcher: Arc<dyn Fetcher>, clock: Arc<dyn Clock>) -> Self {
        Self { fetcher, clock, timeout_ms: 15_000, max_retries: 5, max_wait_ms: 60_000 }
    }
}

// ── routes ───────────────────────────────────────────────────────────────

static MAJOR_ROUTE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/(guilds|channels)/([0-9]+)(.*)$").unwrap());
static LONG_ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[0-9]{15,25}").unwrap());
static CDN_PATH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/(icons|banners|emojis|role-icons)/[0-9A-Za-z_./-]+(\?size=[0-9]{2,4})?$").unwrap());
/// The media paths, with any RFC 3986 path character after the prefix (a file name Discord kept with `(`, `)`, `!`,
/// `~`, `+`, `,` or `'`, or percent-encoded unicode). The host is fixed and https, so the characters themselves
/// cannot reach anything else; `..` is still refused below.
static MEDIA_PATH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/(attachments|ephemeral-attachments|avatars|embed/avatars|stickers)/[0-9A-Za-z_.~!$&'()*+,;=:@%/-]+$").unwrap());
/// Query keys Discord puts on media URLs: the signature (ex / is / hm) and the proxy's resize options.
const MEDIA_QUERY_KEYS: [&str; 9] = ["ex", "is", "hm", "size", "format", "quality", "width", "height", "animated"];

/// Route key for bucket lookup: method + path with ids replaced, except the "major
/// parameters" (guild / channel ids), which Discord rate limits separately.
pub fn route_key(method: &str, path: &str) -> String {
    let clean = path.split('?').next().unwrap_or("");
    if let Some(m) = MAJOR_ROUTE.captures(clean) {
        return format!("{method} /{}/{}{}", &m[1], &m[2], LONG_ID.replace_all(&m[3], ":id"));
    }
    format!("{method} {}", LONG_ID.replace_all(clean, ":id"))
}

pub const DISCORD_MEDIA_HOSTS: [&str; 2] = ["cdn.discordapp.com", "media.discordapp.net"];

/// A Discord media URL we will fetch, or `None`. Strict: https, fixed hosts, media paths, no credentials or port.
pub fn check_media_url(raw: &str) -> Option<url::Url> {
    if raw.len() > 2048 {
        return None;
    }
    let u = url::Url::parse(raw).ok()?;
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || u.port().is_some() {
        return None;
    }
    if !DISCORD_MEDIA_HOSTS.contains(&u.host_str()?) {
        return None;
    }
    if !MEDIA_PATH.is_match(u.path()) || u.path().contains("..") {
        return None;
    }
    // Discord's proxy URLs carry an empty `&=&` pair; an empty key with an empty value names nothing.
    for (k, v) in u.query_pairs() {
        if !MEDIA_QUERY_KEYS.contains(&k.as_ref()) && !(k.is_empty() && v.is_empty()) {
            return None;
        }
    }
    Some(u)
}

/// Discord's EXTERNAL image proxy (`images-ext-N.discordapp.net/external/...`): the copy Discord's own servers made
/// of a linked page's preview picture when the message was posted. Used only for a link preview's thumbnail (link
/// embeds, `history.rs` `collect_link_embeds`), so importing it contacts Discord, never the linked site.
pub const DISCORD_EMBED_PROXY_HOSTS: [&str; 2] = ["images-ext-1.discordapp.net", "images-ext-2.discordapp.net"];
static EMBED_PROXY_PATH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^/external/[0-9A-Za-z_.~!$&'()*+,;=:@%/-]+$").unwrap());

/// `checkEmbedProxyUrl`. Strict: https, these hosts, the `/external/` path, the media query keys only.
pub fn check_embed_proxy_url(raw: &str) -> Option<url::Url> {
    if raw.len() > 2048 {
        return None;
    }
    let u = url::Url::parse(raw).ok()?;
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || u.port().is_some() {
        return None;
    }
    if !DISCORD_EMBED_PROXY_HOSTS.contains(&u.host_str()?) {
        return None;
    }
    if !EMBED_PROXY_PATH.is_match(u.path()) || u.path().contains("..") {
        return None;
    }
    for (k, v) in u.query_pairs() {
        if !MEDIA_QUERY_KEYS.contains(&k.as_ref()) && !(k.is_empty() && v.is_empty()) {
            return None;
        }
    }
    Some(u)
}

fn discord_code_of(res: &HttpResponse) -> Option<i64> {
    let v: Value = serde_json::from_slice(&res.body).ok()?;
    num(v.get("code")).map(|c| c as i64)
}

fn content_type_of(res: &HttpResponse) -> String {
    res.header("content-type").unwrap_or("").split(';').next().unwrap_or("").trim().to_lowercase()
}

/// `Number(content-length) > max` (a missing header is 0; junk is NaN, which compares false).
fn declared_over(res: &HttpResponse, max: u64) -> bool {
    let declared = js_number(res.header("content-length"));
    declared.is_finite() && declared > max as f64
}

// ── the client ───────────────────────────────────────────────────────────

struct Bucket {
    remaining: f64,
    reset_at: i64,
}

pub struct DiscordClient {
    token: Zeroizing<String>,
    cfg: ClientConfig,
    /// route key -> bucket id (learned from X-RateLimit-Bucket).
    route_bucket: HashMap<String, String>,
    buckets: HashMap<String, Bucket>,
    global_blocked_until: i64,
}

impl DiscordClient {
    pub fn new(token: &str, cfg: ClientConfig) -> Self {
        Self { token: Zeroizing::new(token.to_owned()), cfg, route_bucket: HashMap::new(), buckets: HashMap::new(), global_blocked_until: 0 }
    }

    /// Errors never contain the token: this is the one place text from outside gets in.
    fn safe(&self, text: &str) -> String {
        redact_text(text, Some(&self.token))
    }

    fn now(&self) -> i64 {
        self.cfg.clock.now_ms()
    }

    /// The clock's now (the signed-URL expiry check in `history.rs` reads it).
    pub fn now_ms(&self) -> i64 {
        self.now()
    }

    fn wait_for_slot(&mut self, key: &str, cancel: &Cancel) -> ApiResult<()> {
        let now = self.now();
        let mut wait = (self.global_blocked_until - now).max(0);
        let st = self.route_bucket.get(key).and_then(|b| self.buckets.get(b));
        if let Some(st) = st.filter(|s| s.remaining <= 0.0) {
            wait = wait.max(st.reset_at - now);
        }
        if wait <= 0 {
            return Ok(());
        }
        if wait > self.cfg.max_wait_ms {
            let mut e = DiscordApiError::new(ErrorKind::RateLimited, "Discord asked us to wait too long. Try again later.").with_status(429);
            e.retry_after_ms = Some(wait);
            return Err(e);
        }
        self.pause(wait, cancel)
    }

    /// Sleep `ms` on the client's clock; `Aborted` when cancelled before or during.
    pub fn pause(&self, ms: i64, cancel: &Cancel) -> ApiResult<()> {
        let aborted = || DiscordApiError::new(ErrorKind::Aborted, "Cancelled");
        if cancel.is_cancelled() {
            return Err(aborted());
        }
        self.cfg.clock.sleep_ms(ms, cancel);
        if cancel.is_cancelled() {
            return Err(aborted());
        }
        Ok(())
    }

    fn learn(&mut self, key: &str, res: &HttpResponse) {
        let Some(bucket) = res.header("x-ratelimit-bucket").filter(|b| !b.is_empty()) else { return };
        self.route_bucket.insert(key.to_owned(), bucket.to_owned());
        let rem = res.header("x-ratelimit-remaining").map_or(f64::NAN, |h| js_number(Some(h)));
        let reset = res.header("x-ratelimit-reset-after").map_or(f64::NAN, |h| js_number(Some(h)));
        if rem.is_finite() && reset.is_finite() {
            self.buckets.insert(bucket.to_owned(), Bucket { remaining: rem, reset_at: self.now() + (reset * 1000.0).ceil() as i64 });
        }
    }

    fn backoff(&self, attempt: u32) -> i64 {
        let base = (500.0 * 2f64.powi(attempt as i32)).min(8_000.0);
        (base / 2.0 + self.cfg.clock.random() * (base / 2.0)).round() as i64
    }

    #[allow(clippy::too_many_arguments)]
    fn send(&mut self, url: &str, key: &str, accept: &str, cancel: &Cancel, authorize: bool, max_body: u64, media_body: bool) -> ApiResult<HttpResponse> {
        let aborted = || DiscordApiError::new(ErrorKind::Aborted, "Cancelled");
        let mut last_err: Option<DiscordApiError> = None;
        for attempt in 0..=self.cfg.max_retries {
            if cancel.is_cancelled() {
                return Err(aborted());
            }
            self.wait_for_slot(key, cancel)?;

            let mut headers = vec![("Accept", accept.to_owned())];
            if authorize {
                headers.push(("Authorization", format!("Bot {}", self.token.as_str())));
            }
            let req = HttpRequest { url, headers, timeout: Duration::from_millis(self.cfg.timeout_ms), max_body, media_body };
            let res = match self.cfg.fetcher.get(&req, cancel) {
                Ok(r) => r,
                Err(e) => {
                    if cancel.is_cancelled() || matches!(e, FetchError::Aborted) {
                        return Err(aborted());
                    }
                    let err = match e {
                        FetchError::Timeout => DiscordApiError::new(ErrorKind::Timeout, "Discord did not answer in time."),
                        FetchError::Network(name) => DiscordApiError::new(ErrorKind::Network, self.safe(&format!("Could not reach Discord ({name})."))),
                        FetchError::Aborted => unreachable!(),
                    };
                    last_err = Some(err.clone());
                    if attempt < self.cfg.max_retries {
                        self.pause(self.backoff(attempt), cancel)?;
                        continue;
                    }
                    return Err(err);
                }
            };

            if authorize {
                self.learn(key, &res);
            }

            if res.status == 429 {
                let mut retry_after_ms = 1000i64;
                let mut is_global = res.header("x-ratelimit-global") == Some("true");
                match serde_json::from_slice::<Value>(&res.body) {
                    Ok(body) if !body.is_null() => {
                        if let Some(r) = num(body.get("retry_after")).filter(|r| *r >= 0.0) {
                            retry_after_ms = (r * 1000.0).ceil() as i64;
                        }
                        if body.get("global") == Some(&Value::Bool(true)) {
                            is_global = true;
                        }
                    }
                    _ => {
                        let h = js_number(res.header("retry-after"));
                        if h.is_finite() && h >= 0.0 {
                            retry_after_ms = (h * 1000.0).ceil() as i64;
                        }
                    }
                }
                let until = self.now() + retry_after_ms;
                if is_global {
                    self.global_blocked_until = self.global_blocked_until.max(until);
                } else {
                    let bid = self.route_bucket.get(key).cloned().unwrap_or_else(|| format!("route:{key}"));
                    self.buckets.insert(bid.clone(), Bucket { remaining: 0.0, reset_at: until });
                    self.route_bucket.insert(key.to_owned(), bid);
                }
                let mut err = DiscordApiError::new(ErrorKind::RateLimited, "Discord is rate limiting us.").with_status(429);
                err.retry_after_ms = Some(retry_after_ms);
                if retry_after_ms > self.cfg.max_wait_ms || attempt >= self.cfg.max_retries {
                    return Err(err);
                }
                last_err = Some(err);
                self.pause(retry_after_ms + (self.cfg.clock.random() * 100.0).round() as i64, cancel)?;
                continue;
            }

            if res.status >= 500 {
                let err = DiscordApiError::new(ErrorKind::Server, format!("Discord had a problem ({}).", res.status)).with_status(res.status);
                last_err = Some(err.clone());
                if attempt < self.cfg.max_retries {
                    self.pause(self.backoff(attempt), cancel)?;
                    continue;
                }
                return Err(err);
            }
            return Ok(res);
        }
        Err(last_err.unwrap_or_else(|| DiscordApiError::new(ErrorKind::Network, "Could not reach Discord.")))
    }

    /// GET a JSON resource under the API base. `path` must start with "/".
    pub fn get_json(&mut self, path: &str, cancel: &Cancel) -> ApiResult<Value> {
        if !path.starts_with('/') || path.contains("..") || path.contains("//") {
            return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "Bad request path."));
        }
        let res = self.send(&format!("{DISCORD_API_BASE}{path}"), &route_key("GET", path), "application/json", cancel, true, JSON_MAX_BYTES, false)?;
        match res.status {
            401 => Err(DiscordApiError::new(ErrorKind::InvalidToken, "Discord rejected the bot token.").with_status(401)),
            403 => Err(DiscordApiError::new(ErrorKind::Forbidden, "The bot is not allowed to read that.").with_status(403).with_code(discord_code_of(&res))),
            404 => Err(DiscordApiError::new(ErrorKind::NotFound, "Discord could not find that.").with_status(404).with_code(discord_code_of(&res))),
            s if !(200..300).contains(&s) => Err(DiscordApiError::new(ErrorKind::InvalidResponse, format!("Unexpected answer from Discord ({s}).")).with_status(s)),
            _ => {
                if res.over_limit {
                    return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "Discord sent something we could not read."));
                }
                serde_json::from_slice(&res.body).map_err(|_| DiscordApiError::new(ErrorKind::InvalidResponse, "Discord sent something we could not read."))
            }
        }
    }

    /// GET raw bytes from Discord's public CDN. No Authorization header is sent (the CDN is public;
    /// the token must not leave for another host), the host is fixed, and the size is capped.
    pub fn get_cdn(&mut self, path: &str, max_bytes: u64, cancel: &Cancel) -> ApiResult<(Vec<u8>, String)> {
        if !CDN_PATH.is_match(path) || path.contains("..") {
            return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "Bad image path."));
        }
        let folder = path.split('/').nth(1).unwrap_or("");
        let res = self.send(&format!("{DISCORD_CDN_BASE}{path}"), &format!("CDN {folder}"), "image/*", cancel, false, max_bytes, false)?;
        if res.status == 404 {
            return Err(DiscordApiError::new(ErrorKind::NotFound, "Image not found.").with_status(404));
        }
        if !(200..300).contains(&res.status) {
            return Err(DiscordApiError::new(ErrorKind::InvalidResponse, format!("Image fetch failed ({}).", res.status)).with_status(res.status));
        }
        if declared_over(&res, max_bytes) || res.over_limit || res.body.len() as u64 > max_bytes {
            return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "Image is too large."));
        }
        let ct = content_type_of(&res);
        Ok((res.body, ct))
    }

    /// GET a message attachment / avatar / sticker from Discord's media hosts. The URL came from a message
    /// object Discord returned (attachment URLs are SIGNED and expire: `ex`, `is`, `hm`). Only https on the two
    /// Discord media hosts, only the media paths, no credentials, no redirects, no token, and a hard byte cap.
    pub fn get_media(&mut self, raw_url: &str, max_bytes: u64, cancel: &Cancel) -> ApiResult<(Vec<u8>, String)> {
        let Some(url) = check_media_url(raw_url).or_else(|| check_embed_proxy_url(raw_url)) else {
            return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "Bad media address."));
        };
        let host = url.host_str().unwrap_or("").to_owned();
        let res = self.send(url.as_str(), &format!("MEDIA {host}"), "*/*", cancel, false, max_bytes, true)?;
        if matches!(res.status, 403 | 404 | 410) {
            return Err(DiscordApiError::new(ErrorKind::NotFound, "That file has expired or is gone.").with_status(res.status));
        }
        if !(200..300).contains(&res.status) {
            return Err(DiscordApiError::new(ErrorKind::InvalidResponse, format!("File fetch failed ({}).", res.status)).with_status(res.status));
        }
        if declared_over(&res, max_bytes) || res.over_limit {
            return Err(DiscordApiError::new(ErrorKind::TooLarge, "too_large").with_status(res.status));
        }
        // The request timeout covers the answer's headers only: the body of a big video can take minutes. The
        // fetcher gave the body a total deadline; an interrupted or stalled one is a DiscordApiError here (it used
        // to hang the import, or escape as something the report could only call "went wrong talking to Discord").
        match res.body_error {
            Some(BodyError::Timeout) => return Err(DiscordApiError::new(ErrorKind::Timeout, "The download from Discord took too long.")),
            Some(BodyError::Interrupted) => return Err(DiscordApiError::new(ErrorKind::Network, "The download from Discord was interrupted.")),
            None => {}
        }
        if res.body.len() as u64 > max_bytes {
            return Err(DiscordApiError::new(ErrorKind::TooLarge, "too_large").with_status(res.status));
        }
        let ct = content_type_of(&res);
        Ok((res.body, ct))
    }

    /// Follow Discord's `after`-cursor pagination (used by `GET /users/@me/guilds`) until a short page.
    /// `page_limit` bounds runaway loops.
    pub fn paginate_after(&mut self, path: &str, page_size: usize, cancel: &Cancel, page_limit: usize) -> ApiResult<Vec<Value>> {
        let bad = || DiscordApiError::new(ErrorKind::InvalidResponse, "Discord sent something we could not read.");
        let mut all: Vec<Value> = Vec::new();
        let mut after: Option<String> = None;
        for _ in 0..page_limit {
            let sep = if path.contains('?') { '&' } else { '?' };
            let q = format!("{path}{sep}limit={page_size}{}", after.as_ref().map(|a| format!("&after={a}")).unwrap_or_default());
            let rows = match self.get_json(&q, cancel)? {
                Value::Array(r) => r,
                _ => return Err(bad()),
            };
            let n = rows.len();
            let last = rows.last().cloned();
            all.extend(rows);
            if n < page_size {
                return Ok(all);
            }
            after = match last.as_ref().and_then(|l| l.get("id")).and_then(Value::as_str) {
                Some(id) => Some(id.to_owned()),
                None => return Err(bad()),
            };
        }
        Ok(all)
    }
}
