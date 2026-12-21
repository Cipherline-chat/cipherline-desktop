//! The URLs the host will stream (media-embed/media-registry.ts).
//!
//! The media endpoint never takes a URL from the request. The page registers the media URL of an
//! embed it is SHOWING (validated IPC, `ipc.rs`) and gets back `/__cl/media/<token>`: 128 random bits
//! naming one registry entry. The server only ever looks the token up, so an unregistered URL, a
//! guessed token or an evicted entry is a 404 with no network request at all.
//!
//! Bounded (LRU): the oldest registration is forgotten once more than `capacity` embeds have been
//! played. Per app run only; nothing persists.

use super::fetch::assert_https_url_shape;
use rand_core::{OsRng, RngCore};
use std::sync::atomic::AtomicI64;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MediaKind {
    Video,
    Image,
}

impl MediaKind {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "video" => Some(Self::Video),
            "image" => Some(Self::Image),
            _ => None,
        }
    }
}

pub type HostRule = Arc<dyn Fn(&str) -> bool + Send + Sync>;

#[derive(Clone)]
pub struct MediaEntry {
    pub url: String,
    pub kind: MediaKind,
    /// Video file hosts the entry may START on (clip pages: the provider's CDN).
    pub host_allowed: Option<HostRule>,
    /// A SENDER's frame grab (embeds-always-thumb): the bytes this entry may still stream, across all its
    /// requests. Once spent, a stream is cut (the grab only needs the file's index and a few frames).
    pub budget: Option<Arc<AtomicI64>>,
}

/// Where the page loads registered media from: same origin as the renderer (so the CSP's `'self'`
/// covers it; no new origin is opened).
pub const MEDIA_PATH_PREFIX: &str = "/__cl/media/";

pub fn is_token(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub struct MediaRegistry {
    capacity: usize,
    new_token: Box<dyn Fn() -> String + Send + Sync>,
    /// Oldest first.
    entries: Vec<(String, MediaEntry)>,
}

fn random_token() -> String {
    let mut b = [0u8; 16];
    OsRng.fill_bytes(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

impl MediaRegistry {
    pub fn new() -> Self {
        Self::with(64, Box::new(random_token))
    }

    pub fn with(capacity: usize, new_token: Box<dyn Fn() -> String + Send + Sync>) -> Self {
        Self { capacity, new_token, entries: Vec::new() }
    }

    /// Registers (or refreshes) `url`; returns its `/__cl/media/<token>` path. Errors on a bad URL.
    pub fn register(&mut self, url: &str, kind: MediaKind, host_allowed: Option<HostRule>) -> Result<String, String> {
        self.register_with(url, kind, host_allowed, None)
    }

    /// `budget_bytes`: a frame grab's entry is its own (a fresh token every time, never shared with the
    /// player's entry) with that many bytes to spend.
    pub fn register_with(&mut self, url: &str, kind: MediaKind, host_allowed: Option<HostRule>, budget_bytes: Option<u64>) -> Result<String, String> {
        if budget_bytes == Some(0) {
            return Err("Bad budget".into());
        }
        let href = assert_https_url_shape(url)?;
        if let Some(rule) = &host_allowed {
            if !rule(href.host_str().unwrap_or("")) {
                return Err("Host not allowed".into());
            }
        }
        let href = href.to_string();
        let budgeted = budget_bytes.is_some();
        if let (false, Some(i)) = (budgeted, self.entries.iter().position(|(_, e)| e.kind == kind && e.url == href && e.budget.is_none())) {
            let e = self.entries.remove(i);
            let token = e.0.clone();
            self.entries.push(e); // LRU touch
            return Ok(format!("{MEDIA_PATH_PREFIX}{token}"));
        }
        let token = (self.new_token)();
        if !is_token(&token) {
            return Err("Bad token".into());
        }
        self.entries.push((token.clone(), MediaEntry { url: href, kind, host_allowed, budget: budget_bytes.map(|b| Arc::new(AtomicI64::new(b.min(i64::MAX as u64) as i64))) }));
        while self.entries.len() > self.capacity {
            self.entries.remove(0);
        }
        Ok(format!("{MEDIA_PATH_PREFIX}{token}"))
    }

    /// The entry a request path (`/__cl/media/<token>`, query ignored) names, or None.
    pub fn lookup_path(&self, request_path: &str) -> Option<MediaEntry> {
        let path = request_path.split(['?', '#']).next()?;
        let token = path.strip_prefix(MEDIA_PATH_PREFIX)?;
        if !is_token(token) {
            return None;
        }
        self.entries.iter().find(|(t, _)| t == token).map(|(_, e)| e.clone())
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

impl Default for MediaRegistry {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn counting(capacity: usize) -> MediaRegistry {
        let n = AtomicU32::new(0);
        MediaRegistry::with(capacity, Box::new(move || format!("{:032x}", n.fetch_add(1, Ordering::SeqCst) + 1)))
    }

    #[test]
    fn registers_and_looks_up_by_token_only() {
        let mut r = counting(8);
        let src = r.register("https://cdn.example/a.mp4", MediaKind::Video, None).unwrap();
        assert!(src.starts_with(MEDIA_PATH_PREFIX) && is_token(&src[MEDIA_PATH_PREFIX.len()..]));
        assert_eq!(r.lookup_path(&src).unwrap().url, "https://cdn.example/a.mp4");
        assert_eq!(r.lookup_path(&format!("{src}?x=1")).unwrap().kind, MediaKind::Video);
        for bad in ["/__cl/media/", "/__cl/media/zz", "/__cl/media/../x", "/__cl/other/00000000000000000000000000000001", "/__cl/media/00000000000000000000000000000099", "/__cl/media/0000000000000000000000000000000A"] {
            assert!(r.lookup_path(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn same_url_and_kind_keeps_one_token_a_different_kind_gets_another() {
        let mut r = counting(8);
        let a = r.register("https://cdn.example/a", MediaKind::Video, None).unwrap();
        assert_eq!(r.register("https://cdn.example/a", MediaKind::Video, None).unwrap(), a);
        assert_ne!(r.register("https://cdn.example/a", MediaKind::Image, None).unwrap(), a);
        assert_eq!(r.len(), 2);
    }

    #[test]
    fn lru_evicts_the_oldest_and_a_touch_saves_one() {
        let mut r = counting(2);
        let a = r.register("https://cdn.example/a", MediaKind::Video, None).unwrap();
        let b = r.register("https://cdn.example/b", MediaKind::Video, None).unwrap();
        r.register("https://cdn.example/a", MediaKind::Video, None).unwrap(); // touch a
        let c = r.register("https://cdn.example/c", MediaKind::Video, None).unwrap();
        assert!(r.lookup_path(&a).is_some() && r.lookup_path(&c).is_some());
        assert!(r.lookup_path(&b).is_none(), "b was the least recently used");
        assert_eq!(r.len(), 2);
    }

    #[test]
    fn refuses_non_https_credentials_and_hosts_outside_the_rule() {
        let mut r = counting(8);
        for bad in ["http://cdn.example/a.mp4", "https://u:p@cdn.example/a.mp4", "", "nope"] {
            assert!(r.register(bad, MediaKind::Video, None).is_err(), "{bad}");
        }
        let rule: HostRule = Arc::new(|h| h == "cdn.medal.tv");
        assert!(r.register("https://evil.example/a.mp4", MediaKind::Video, Some(rule.clone())).is_err());
        assert!(r.register("https://cdn.medal.tv/a.mp4", MediaKind::Video, Some(rule)).is_ok());
        assert!(!r.is_empty());
    }

    #[test]
    fn random_tokens_are_32_hex_and_distinct() {
        let (a, b) = (random_token(), random_token());
        assert!(is_token(&a) && is_token(&b) && a != b);
    }

    #[test]
    fn a_budgeted_entry_is_its_own_never_shared_and_carries_its_budget() {
        let mut r = counting(8);
        let player = r.register("https://cdn.example/a.mp4", MediaKind::Video, None).unwrap();
        let grab1 = r.register_with("https://cdn.example/a.mp4", MediaKind::Video, None, Some(1000)).unwrap();
        let grab2 = r.register_with("https://cdn.example/a.mp4", MediaKind::Video, None, Some(1000)).unwrap();
        assert!(player != grab1 && grab1 != grab2, "a fresh token every time");
        assert!(r.lookup_path(&player).unwrap().budget.is_none());
        let b = r.lookup_path(&grab1).unwrap().budget.unwrap();
        assert_eq!(b.load(std::sync::atomic::Ordering::SeqCst), 1000);
        // The player's own registration is still shared, and never takes a grab's budgeted entry.
        assert_eq!(r.register("https://cdn.example/a.mp4", MediaKind::Video, None).unwrap(), player);
        assert!(r.register_with("https://cdn.example/a.mp4", MediaKind::Video, None, Some(0)).is_err(), "a zero budget is refused");
    }
}
