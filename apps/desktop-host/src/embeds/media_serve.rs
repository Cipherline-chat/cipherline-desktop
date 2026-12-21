//! Streams a registered remote media file to the renderer with HTTP Range support, so an inline
//! video starts in about a second and seeks without downloading the whole file
//! (media-embed/media-protocol.ts).
//!
//! Why a stream and not a fetch-to-blob: a 40-80 MB clip would have to be downloaded in full (and
//! held in memory) before the first frame. Every request:
//! - names a registered token, or it is a 404 with no network request (`registry.rs`);
//! - goes out through `fetch::open_pinned`: https only, every hop's addresses checked against
//!   private / loopback / link-local ranges and pinned, at most 5 redirects, no cookies, no
//!   referrer, generic UA;
//! - forwards ONLY a single well-formed `Range: bytes=a-b` header;
//! - must come back as an allowed image/* or video/* type (a CDN's octet-stream is accepted only for
//!   a path with a video/image extension, and re-labelled from that extension), under a size cap,
//!   with a deadline for the headers and an idle timeout while streaming.
//!
//! The body is streamed (never buffered whole). Logging carries fixed words only.

use super::fetch::{open_pinned, Net, OpenOptions};
use super::registry::{MediaEntry, MediaKind};
use super::text::re;
use std::io::Read;
use std::time::Duration;

pub const VIDEO_TYPES: &[&str] = &["video/mp4", "video/webm", "video/quicktime", "video/x-m4v"];
pub const IMAGE_TYPES: &[&str] = &["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"];
pub const MAX_VIDEO_BYTES: u64 = 1024 * 1024 * 1024; // 1 GiB per file
pub const MAX_IMAGE_BYTES: u64 = 25 * 1024 * 1024;
pub const HEADERS_TIMEOUT: Duration = Duration::from_secs(15);
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_REDIRECTS: usize = 5;

fn ext_type(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        _ => return None,
    })
}

/// A single, well-formed byte range, or None (anything else is not forwarded).
pub fn forwardable_range(raw: Option<&str>) -> Option<String> {
    let v = raw?.trim();
    let m = re!(r"^bytes=(\d{1,15})-(\d{0,15})$").captures(v)?;
    if !m[2].is_empty() && m[2].parse::<u64>().ok()? < m[1].parse::<u64>().ok()? {
        return None;
    }
    Some(v.to_owned())
}

/// The type to serve for an upstream response, or None to refuse it.
pub fn served_type(kind: MediaKind, upstream_type: &str, final_url: &str) -> Option<String> {
    let t = upstream_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    let allowed = if kind == MediaKind::Video { VIDEO_TYPES } else { IMAGE_TYPES };
    if allowed.contains(&t.as_str()) {
        return Some(if t == "video/x-m4v" { "video/mp4".into() } else { t });
    }
    if t.is_empty() || t == "application/octet-stream" || t == "binary/octet-stream" {
        let u = url::Url::parse(final_url).ok()?;
        let ext = re!(r"(?i)\.([a-z0-9]{2,5})$").captures(u.path()).map(|c| c[1].to_ascii_lowercase())?;
        let by_ext = ext_type(&ext)?;
        return allowed.contains(&by_ext).then(|| by_ext.to_owned());
    }
    None
}

/// What to send back to the page: a status, headers and (for GET) a streamed body.
pub struct MediaReply {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Option<Box<dyn Read + Send>>,
    /// The body's exact length when the upstream declared one.
    pub body_len: Option<u64>,
}

impl MediaReply {
    fn empty(status: u16) -> Self {
        MediaReply { status, headers: vec![("Cache-Control".into(), "no-store".into())], body: None, body_len: None }
    }
}

/// A frame grab's byte budget (embeds-always-thumb): every byte read is taken off the entry's budget, and
/// the stream is cut once it is overspent.
pub struct Budgeted<R> {
    inner: R,
    budget: std::sync::Arc<std::sync::atomic::AtomicI64>,
}

impl<R: Read> Read for Budgeted<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        if self.budget.fetch_sub(n as i64, std::sync::atomic::Ordering::SeqCst) - (n as i64) < 0 {
            return Err(std::io::Error::other("frame-grab budget spent"));
        }
        Ok(n)
    }
}

/// Stops (with an error, so the connection aborts) once more than `limit` bytes have been read.
pub struct Capped<R> {
    inner: R,
    sent: u64,
    limit: u64,
}

impl<R: Read> Read for Capped<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.sent += n as u64;
        if self.sent > self.limit {
            return Err(std::io::Error::other("size cap"));
        }
        Ok(n)
    }
}

/// Serves one request for a registered entry. `log` gets fixed words only.
pub fn serve(net: &Net, entry: &MediaEntry, head: bool, range_header: Option<&str>, log: &dyn Fn(&str)) -> MediaReply {
    // A frame grab's byte budget is spent: no more requests for it (the grab only needs the file's index and a few frames).
    if entry.budget.as_ref().is_some_and(|b| b.load(std::sync::atomic::Ordering::SeqCst) <= 0) {
        log("media 429 budget spent");
        return MediaReply::empty(429);
    }
    let range = forwardable_range(range_header);
    let accept = if entry.kind == MediaKind::Video { "video/*;q=1,*/*;q=0.5" } else { "image/*;q=1,*/*;q=0.5" };
    let mut headers = vec![("Accept".to_owned(), accept.to_owned())];
    if let Some(r) = &range {
        headers.push(("Range".into(), r.clone()));
    }
    let opened = match open_pinned(
        net,
        &entry.url,
        &OpenOptions { headers, max_redirects: MAX_REDIRECTS, headers_timeout: HEADERS_TIMEOUT, read_timeout: Some(IDLE_TIMEOUT), overall: None, host_allowed: None, ua: super::fetch::Ua::Browser },
    ) {
        Ok(o) => o,
        Err(_) => {
            log("media 502 open");
            return MediaReply::empty(502);
        }
    };
    let (resp, final_url) = (opened.resp, opened.final_url);
    let status = resp.status;
    if status == 416 {
        let cr = resp.header("content-range").to_owned();
        let valid = re!(r"^bytes (\d{1,15})-(\d{1,15})/(\d{1,15}|\*)$").is_match(&cr) || re!(r"^bytes \*/\d{1,15}$").is_match(&cr);
        return MediaReply { status: 416, headers: if valid { vec![("Content-Range".into(), cr)] } else { vec![] }, body: None, body_len: None };
    }
    if status != 200 && status != 206 {
        log("media 502 upstream status");
        return MediaReply::empty(502);
    }
    let Some(ty) = served_type(entry.kind, resp.header("content-type"), &final_url) else {
        log("media 415 refused content type");
        return MediaReply::empty(415);
    };
    let cap = if entry.kind == MediaKind::Video { MAX_VIDEO_BYTES } else { MAX_IMAGE_BYTES };
    let length: Option<u64> = Some(resp.header("content-length")).filter(|l| re!(r"^\d{1,15}$").is_match(l)).and_then(|l| l.parse().ok());
    let cr_raw = resp.header("content-range").to_owned();
    let cr = re!(r"^bytes (\d{1,15})-(\d{1,15})/(\d{1,15}|\*)$").captures(&cr_raw).map(|c| c[3].to_owned());
    if status == 206 && cr.is_none() {
        log("media 502 bad content-range");
        return MediaReply::empty(502);
    }
    let total: Option<u64> = match &cr {
        Some(t) if t == "*" => None,
        Some(t) => t.parse().ok(),
        None => length,
    };
    if total.is_some_and(|t| t > cap) || length.is_some_and(|l| l > cap) {
        log("media 413 too large");
        return MediaReply::empty(413);
    }
    let mut out_headers = vec![("Content-Type".to_owned(), ty), ("Cache-Control".into(), "no-store".into()), ("X-Content-Type-Options".into(), "nosniff".into())];
    if cr.is_some() {
        out_headers.push(("Content-Range".into(), cr_raw));
    }
    if status == 206 || resp.header("accept-ranges").eq_ignore_ascii_case("bytes") {
        out_headers.push(("Accept-Ranges".into(), "bytes".into()));
    }
    log(if status == 206 { "media 206" } else { "media 200" });
    if head {
        // Content-Length is written by the server layer from `body_len`.
        return MediaReply { status, headers: out_headers, body: None, body_len: length };
    }
    let limit = length.unwrap_or(cap);
    let capped = Capped { inner: resp.body, sent: 0, limit };
    let body: Box<dyn Read + Send> = match &entry.budget {
        Some(b) => Box::new(Budgeted { inner: capped, budget: b.clone() }),
        None => Box::new(capped),
    };
    MediaReply { status, headers: out_headers, body: Some(body), body_len: length }
}

#[cfg(test)]
mod tests {
    use super::super::fetch::testkit::*;
    use super::*;
    use std::sync::Arc;

    // ── Range parser ──────────────────────────────────────────────────────

    #[test]
    fn range_accepts_exactly_one_well_formed_byte_range() {
        for ok in ["bytes=0-", "bytes=0-0", "bytes=5-5", "bytes=0-1023", "bytes=1048576-", "bytes=999999999999999-", " bytes=0-1 "] {
            assert_eq!(forwardable_range(Some(ok)).as_deref(), Some(ok.trim()), "{ok}");
        }
    }

    #[test]
    fn range_boundaries_and_malformed_forms_are_not_forwarded() {
        for bad in [
            "bytes=5-4",                 // end before start
            "bytes=-500",                // suffix range
            "bytes=0-1,5-9",             // multi-range
            "bytes=0-1, 5-9",
            "items=0-1",                 // other unit
            "bytes=a-b",
            "bytes=0",
            "bytes 0-1",
            "bytes=0-1\r\nX-Evil: 1",    // header injection
            "bytes=1000000000000000-",   // 16 digits
            "bytes=0-1000000000000000",
            "bytes=+1-2",
            "",
            "bytes=",
        ] {
            assert_eq!(forwardable_range(Some(bad)), None, "{bad:?}");
        }
        assert_eq!(forwardable_range(None), None);
    }

    // ── served type ───────────────────────────────────────────────────────

    #[test]
    fn types_are_allow_listed_and_octet_stream_needs_a_media_extension() {
        let v = MediaKind::Video;
        let i = MediaKind::Image;
        assert_eq!(served_type(v, "video/mp4", "https://a.example/x").as_deref(), Some("video/mp4"));
        assert_eq!(served_type(v, "Video/WebM; codecs=vp9", "https://a.example/x").as_deref(), Some("video/webm"));
        assert_eq!(served_type(v, "video/x-m4v", "https://a.example/x").as_deref(), Some("video/mp4"));
        assert_eq!(served_type(v, "application/octet-stream", "https://a.example/clip.mov?sig=1").as_deref(), Some("video/quicktime"));
        assert_eq!(served_type(v, "", "https://a.example/clip.mp4").as_deref(), Some("video/mp4"));
        assert_eq!(served_type(v, "binary/octet-stream", "https://a.example/clip.m4v").as_deref(), Some("video/mp4"));
        for (k, t, u) in [
            (v, "text/html", "https://a.example/x.mp4"),
            (v, "image/png", "https://a.example/x.png"),
            (v, "application/octet-stream", "https://a.example/x"),
            (v, "application/octet-stream", "https://a.example/x.png"), // an image extension is not a video
            (v, "application/octet-stream", "https://a.example/x.exe"),
            (i, "video/mp4", "https://a.example/x.mp4"),
            (i, "image/svg+xml", "https://a.example/x.svg"),
        ] {
            assert_eq!(served_type(k, t, u), None, "{t} {u}");
        }
    }

    // ── serve() ───────────────────────────────────────────────────────────

    fn entry(kind: MediaKind) -> MediaEntry {
        MediaEntry { url: "https://cdn.example/v/clip.mp4".into(), kind, host_allowed: None, budget: None }
    }
    fn quiet(_: &str) {}
    fn hdr<'a>(r: &'a MediaReply, k: &str) -> Option<&'a str> {
        r.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(k)).map(|(_, v)| v.as_str())
    }
    fn read_all(r: MediaReply) -> std::io::Result<Vec<u8>> {
        let mut out = vec![];
        r.body.unwrap().read_to_end(&mut out).map(|_| out)
    }
    fn upstream(f: impl Fn(&[(String, String)]) -> (u16, Vec<(&'static str, String)>, Vec<u8>) + Send + Sync + 'static) -> (Net, Arc<Fake>) {
        fake_net(Box::new(move |_, h| f(h)))
    }

    #[test]
    fn a_range_request_is_forwarded_and_answered_206_with_the_range_headers() {
        let (n, fake) = upstream(|h| {
            let range = h.iter().find(|x| x.0 == "Range").map(|x| x.1.clone());
            assert_eq!(range.as_deref(), Some("bytes=2-5"));
            (206, vec![("content-type", "video/mp4".into()), ("content-range", "bytes 2-5/100".into()), ("content-length", "4".into())], b"cdef".to_vec())
        });
        let r = serve(&n, &entry(MediaKind::Video), false, Some("bytes=2-5"), &quiet);
        assert_eq!(r.status, 206);
        assert_eq!(hdr(&r, "Content-Range"), Some("bytes 2-5/100"));
        assert_eq!(hdr(&r, "Accept-Ranges"), Some("bytes"));
        assert_eq!(hdr(&r, "Content-Type"), Some("video/mp4"));
        assert_eq!(hdr(&r, "X-Content-Type-Options"), Some("nosniff"));
        assert_eq!(r.body_len, Some(4));
        assert_eq!(read_all(r).unwrap(), b"cdef");
        assert_eq!(fake.hits.lock().unwrap().len(), 1);
    }

    #[test]
    fn a_malformed_range_is_not_sent_upstream() {
        let (n, fake) = upstream(|_| (200, vec![("content-type", "video/mp4".into()), ("content-length", "3".into())], b"abc".to_vec()));
        for bad in ["bytes=0-1,5-9", "bytes=-5", "bytes=9-1"] {
            let r = serve(&n, &entry(MediaKind::Video), false, Some(bad), &quiet);
            assert_eq!(r.status, 200);
        }
        assert!(fake.hits.lock().unwrap().iter().all(|h| !h.headers.iter().any(|x| x.0 == "Range")));
    }

    #[test]
    fn a_plain_200_streams_the_whole_body_and_head_has_no_body() {
        let (n, _) = upstream(|_| (200, vec![("content-type", "video/mp4".into()), ("content-length", "5".into()), ("accept-ranges", "bytes".into())], b"hello".to_vec()));
        let r = serve(&n, &entry(MediaKind::Video), false, None, &quiet);
        assert_eq!((r.status, hdr(&r, "Accept-Ranges")), (200, Some("bytes")));
        assert_eq!(read_all(r).unwrap(), b"hello");
        let h = serve(&n, &entry(MediaKind::Video), true, None, &quiet);
        assert!(h.status == 200 && h.body.is_none() && h.body_len == Some(5));
    }

    #[test]
    fn upstream_416_passes_a_valid_content_range_only() {
        let (n, _) = upstream(|_| (416, vec![("content-range", "bytes */100".into())], vec![]));
        let r = serve(&n, &entry(MediaKind::Video), false, Some("bytes=500-"), &quiet);
        assert_eq!((r.status, hdr(&r, "Content-Range")), (416, Some("bytes */100")));
        let (n, _) = upstream(|_| (416, vec![("content-range", "garbage\r\nX: y".into())], vec![]));
        assert_eq!(hdr(&serve(&n, &entry(MediaKind::Video), false, Some("bytes=500-"), &quiet), "Content-Range"), None);
    }

    #[test]
    fn refusals_wrong_type_upstream_error_missing_content_range_oversize() {
        let case = |status: u16, headers: Vec<(&'static str, String)>, kind: MediaKind| {
            let (n, _) = upstream(move |_| (status, headers.clone(), vec![0; 4]));
            serve(&n, &entry(kind), false, None, &quiet).status
        };
        assert_eq!(case(200, vec![("content-type", "text/html".into())], MediaKind::Video), 415);
        assert_eq!(case(200, vec![("content-type", "image/png".into())], MediaKind::Video), 415);
        assert_eq!(case(404, vec![("content-type", "video/mp4".into())], MediaKind::Video), 502);
        assert_eq!(case(500, vec![], MediaKind::Video), 502);
        assert_eq!(case(206, vec![("content-type", "video/mp4".into())], MediaKind::Video), 502, "a 206 must carry a Content-Range");
        assert_eq!(case(200, vec![("content-type", "video/mp4".into()), ("content-length", (MAX_VIDEO_BYTES + 1).to_string())], MediaKind::Video), 413);
        assert_eq!(case(200, vec![("content-type", "video/mp4".into()), ("content-length", MAX_VIDEO_BYTES.to_string())], MediaKind::Video), 200);
        assert_eq!(case(206, vec![("content-type", "video/mp4".into()), ("content-range", format!("bytes 0-3/{}", MAX_VIDEO_BYTES + 1))], MediaKind::Video), 413);
        assert_eq!(case(200, vec![("content-type", "image/png".into()), ("content-length", (MAX_IMAGE_BYTES + 1).to_string())], MediaKind::Image), 413);
    }

    #[test]
    fn a_body_longer_than_it_declared_is_cut_with_an_error() {
        let (n, _) = upstream(|_| (200, vec![("content-type", "video/mp4".into()), ("content-length", "4".into())], vec![1; 10]));
        let r = serve(&n, &entry(MediaKind::Video), false, None, &quiet);
        assert!(read_all(r).is_err(), "more bytes than Content-Length must abort the stream");
    }

    #[test]
    fn a_private_redirect_target_is_a_502_with_no_request_to_it() {
        let (n, fake) = fake_net(Box::new(|_, _| redirect("https://169.254.169.254/latest/meta-data")));
        let r = serve(&n, &entry(MediaKind::Video), false, None, &quiet);
        assert_eq!(r.status, 502);
        assert_eq!(fake.hits.lock().unwrap().len(), 1);
    }

    // ═══ a frame grab's byte budget (embeds-always-thumb) ═══════════════════

    fn budgeted(bytes: i64) -> MediaEntry {
        MediaEntry { budget: Some(Arc::new(std::sync::atomic::AtomicI64::new(bytes))), ..entry(MediaKind::Video) }
    }

    #[test]
    fn a_budgeted_stream_is_cut_when_the_budget_is_spent_and_later_requests_get_429() {
        let (n, _) = upstream(|_| (200, vec![("content-type", "video/mp4".into()), ("content-length", "10000".into())], vec![7u8; 10_000]));
        let e = budgeted(4_000);
        let r = serve(&n, &e, false, None, &quiet);
        assert_eq!(r.status, 200);
        let err = read_all(r).expect_err("the stream is cut past the budget");
        assert!(err.to_string().contains("budget"));
        // Spent: no more requests (and no network request for them).
        let (n2, fake) = upstream(|_| (200, vec![("content-type", "video/mp4".into())], b"x".to_vec()));
        assert_eq!(serve(&n2, &e, false, None, &quiet).status, 429);
        assert_eq!(serve(&n2, &e, true, Some("bytes=0-1"), &quiet).status, 429);
        assert!(fake.hits.lock().unwrap().is_empty());
        // POSITIVE CONTROL: the same file through an entry WITHOUT a budget streams in full.
        let r = serve(&n, &entry(MediaKind::Video), false, None, &quiet);
        assert_eq!(read_all(r).unwrap().len(), 10_000);
    }

    #[test]
    fn a_range_read_within_the_budget_is_served_and_spends_only_what_it_read() {
        let (n, _) = upstream(|_| (206, vec![("content-type", "video/mp4".into()), ("content-range", "bytes 0-99/10000".into()), ("content-length", "100".into())], vec![1u8; 100]));
        let e = budgeted(1_000);
        let r = serve(&n, &e, false, Some("bytes=0-99"), &quiet);
        assert_eq!(r.status, 206);
        assert_eq!(read_all(r).unwrap().len(), 100);
        assert_eq!(e.budget.as_ref().unwrap().load(std::sync::atomic::Ordering::SeqCst), 900);
    }
}
