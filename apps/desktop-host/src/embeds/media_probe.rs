//! Reading a media link on the SENDER (unfurl/media-probe.ts; embeds-media-everywhere).
//!
//! - [`probe_media`]: a RANGED GET of the first `PROBE_BYTES` and `media_sniff` on them: what the file
//!   really is (by its bytes, whatever its extension or Content-Type says), its size, animation,
//!   duration, tracks, and its total length. A server that ignores Range (Tenor sends a whole 9.5 MB
//!   GIF) is cut off at `PROBE_BYTES`.
//! - [`fetch_media_copy`]: the WHOLE file, for the copy a sender attaches when the link expires (a
//!   Discord CDN attachment): refused up front when its declared length is over the cap, cut off the
//!   moment it passes it, and its bytes must sniff as the media type the probe found.
//!
//! Same fetch rules as every unfurl request (`fetch.rs`): https only, every redirect hop re-checked,
//! every DNS answer checked against private ranges and pinned, no cookies / auth / referrer, a generic UA.

use super::fetch::{open_pinned, Net, OpenOptions, Ua};
use super::media_sniff::{sniff_media, MediaFacts};
use std::io::Read;
use std::time::{Duration, Instant};

/// The first bytes read to tell what a file is (an mp4's index, when it is at the front, is usually within this).
pub const PROBE_BYTES: usize = 256 * 1024;
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(4);
/// A copy download may take this long in all (a 25 MB file at ~7 Mbit/s).
pub const COPY_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug)]
pub enum ProbeResult {
    Ok(Probe),
    /// The server answered with a status other than 200 / 206.
    Http(u16),
    /// DNS, the guard, a timeout, a broken connection.
    Network,
}

#[derive(Debug)]
pub struct Probe {
    pub final_url: String,
    /// The Content-Type the server declared (lower-case, no parameters).
    pub content_type: String,
    /// The file's whole length, when the server said.
    pub total: Option<u64>,
    /// What the bytes are; None when they are not media (an HTML page, a JSON error).
    pub facts: Option<MediaFacts>,
    /// The bytes read (at most `PROBE_BYTES`).
    pub head: Vec<u8>,
    /// `head` is the entire file.
    pub whole: bool,
}

fn total_of(status: u16, content_range: &str, content_length: &str) -> Option<u64> {
    if status == 206 {
        if let Some(i) = content_range.rfind('/') {
            let t = content_range[i + 1..].trim();
            if (1..=15).contains(&t.len()) && t.bytes().all(|c| c.is_ascii_digit()) {
                return t.parse().ok();
            }
        }
    }
    if status == 200 {
        return content_length.trim().parse().ok();
    }
    None
}

/// Reads at most `max` bytes before `deadline`. Returns (bytes, ended). `fail_on_overflow`: a body past
/// `max` is an error (a copy); otherwise it is cut there (a probe).
fn read_capped(mut body: Box<dyn Read + Send>, max: usize, deadline: Instant, fail_on_overflow: bool) -> Result<(Vec<u8>, bool), &'static str> {
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 32 * 1024];
    loop {
        if Instant::now() >= deadline {
            return if fail_on_overflow { Err("timeout") } else { Ok((buf, false)) };
        }
        match body.read(&mut chunk) {
            Ok(0) => return Ok((buf, true)),
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() > max {
                    if fail_on_overflow {
                        return Err("too-large");
                    }
                    buf.truncate(max);
                    return Ok((buf, false));
                }
                if !fail_on_overflow && buf.len() >= max {
                    return Ok((buf, false));
                }
            }
            Err(_) => return if fail_on_overflow { Err("failed") } else { Ok((buf, false)) },
        }
    }
}

/// The first bytes of a link and what they are. Never panics.
pub fn probe_media(net: &Net, url: &str, max_bytes: usize, timeout: Duration) -> ProbeResult {
    let started = Instant::now();
    let opened = open_pinned(
        net,
        url,
        &OpenOptions {
            headers: vec![
                ("Accept".into(), "image/avif,image/webp,image/*,video/*;q=0.9,*/*;q=0.5".into()),
                ("Range".into(), format!("bytes=0-{}", max_bytes.saturating_sub(1))),
            ],
            max_redirects: 5,
            headers_timeout: timeout,
            read_timeout: Some(timeout),
            overall: Some(timeout),
            host_allowed: None,
            ua: Ua::Browser,
        },
    );
    let Ok(opened) = opened else { return ProbeResult::Network };
    let status = opened.resp.status;
    if status != 200 && status != 206 {
        return ProbeResult::Http(status);
    }
    let content_type = opened.resp.content_type();
    let total = total_of(status, opened.resp.header("content-range"), opened.resp.header("content-length"));
    let final_url = opened.final_url;
    let deadline = started + timeout;
    let Ok((bytes, ended)) = read_capped(opened.resp.body, max_bytes, deadline, false) else { return ProbeResult::Network };
    let whole = total.is_some_and(|t| bytes.len() as u64 >= t) || (ended && status == 200);
    ProbeResult::Ok(Probe { final_url, content_type, total, facts: sniff_media(&bytes), head: bytes, whole })
}

#[derive(Debug, PartialEq)]
pub enum CopyFailure {
    TooLarge,
    Http,
    NotMedia,
    Mismatch,
    Failed,
}

impl CopyFailure {
    pub fn as_str(&self) -> &'static str {
        match self {
            CopyFailure::TooLarge => "too-large",
            CopyFailure::Http => "http",
            CopyFailure::NotMedia => "not-media",
            CopyFailure::Mismatch => "mismatch",
            CopyFailure::Failed => "failed",
        }
    }
}

/// The whole file, at most `max_bytes`, whose bytes must sniff as `expect_mime` (the probe's finding: a
/// link that changed into something else is refused). Never panics.
pub fn fetch_media_copy(net: &Net, url: &str, max_bytes: usize, expect_mime: &str, timeout: Duration) -> Result<(Vec<u8>, MediaFacts), CopyFailure> {
    if max_bytes == 0 {
        return Err(CopyFailure::TooLarge);
    }
    let started = Instant::now();
    let opened = open_pinned(
        net,
        url,
        &OpenOptions {
            headers: vec![("Accept".into(), "image/*,video/*;q=0.9,*/*;q=0.5".into())],
            max_redirects: 5,
            headers_timeout: timeout.min(PROBE_TIMEOUT * 2),
            read_timeout: Some(PROBE_TIMEOUT * 2),
            overall: Some(timeout),
            host_allowed: None,
            ua: Ua::Browser,
        },
    )
    .map_err(|_| CopyFailure::Failed)?;
    if opened.resp.status != 200 {
        return Err(CopyFailure::Http);
    }
    if opened.resp.header("content-length").trim().parse::<u64>().is_ok_and(|d| d > max_bytes as u64) {
        return Err(CopyFailure::TooLarge);
    }
    let (bytes, ended) = read_capped(opened.resp.body, max_bytes, started + timeout, true).map_err(|e| if e == "too-large" { CopyFailure::TooLarge } else { CopyFailure::Failed })?;
    if !ended {
        return Err(CopyFailure::TooLarge);
    }
    let facts = sniff_media(&bytes).ok_or(CopyFailure::NotMedia)?;
    if facts.mime.as_str() != expect_mime {
        return Err(CopyFailure::Mismatch);
    }
    Ok((bytes, facts))
}

#[cfg(test)]
mod tests {
    use super::super::fetch::testkit::*;
    use super::super::media_sniff::fx::media;
    use super::*;

    fn bin_net(body: &'static [u8], ct: &'static str, extra: Vec<(&'static str, String)>, status: u16) -> (Net, std::sync::Arc<Fake>) {
        fake_net(Box::new(move |_, _| {
            let mut h = vec![("content-type", ct.to_string())];
            h.extend(extra.clone());
            (status, h, body.to_vec())
        }))
    }

    #[test]
    fn probe_sends_a_range_and_reads_what_the_bytes_say() {
        let (n, f) = bin_net(media!("giphy-media.bin"), "application/octet-stream", vec![("content-range", "bytes 0-16383/90000".into())], 206);
        let ProbeResult::Ok(p) = probe_media(&n, "https://media.example/x", PROBE_BYTES, PROBE_TIMEOUT) else { panic!() };
        assert_eq!(p.facts.unwrap().mime.as_str(), "image/gif");
        assert_eq!(p.total, Some(90000));
        assert!(!p.whole);
        let h = f.hits.lock().unwrap();
        assert!(h[0].headers.iter().any(|(k, v)| k == "Range" && v == "bytes=0-262143"));
        assert!(h[0].headers.iter().all(|(k, _)| !k.eq_ignore_ascii_case("cookie") && !k.eq_ignore_ascii_case("referer")));
    }

    #[test]
    fn a_server_that_ignores_range_is_cut_at_the_probe_size() {
        static BIG: [u8; 300 * 1024] = {
            let mut b = [0u8; 300 * 1024];
            b[0] = b'G';
            b[1] = b'I';
            b[2] = b'F';
            b[3] = b'8';
            b[4] = b'9';
            b[5] = b'a';
            b
        };
        let (n, _) = bin_net(&BIG, "image/gif", vec![("content-length", (300 * 1024).to_string())], 200);
        let ProbeResult::Ok(p) = probe_media(&n, "https://media.example/x", PROBE_BYTES, PROBE_TIMEOUT) else { panic!() };
        assert_eq!(p.head.len(), PROBE_BYTES);
        assert!(!p.whole);
        assert_eq!(p.total, Some(300 * 1024));
    }

    #[test]
    fn a_small_whole_file_is_whole() {
        let (n, _) = bin_net(media!("discord-cdn-png.bin"), "image/png", vec![("content-length", "1268".into())], 200);
        let ProbeResult::Ok(p) = probe_media(&n, "https://media.example/x.png", PROBE_BYTES, PROBE_TIMEOUT) else { panic!() };
        assert!(p.whole);
        assert_eq!(p.facts.unwrap().mime.as_str(), "image/png");
    }

    #[test]
    fn statuses_and_html_and_private_targets() {
        let (n, _) = bin_net(media!("discord-cdn-expired.bin"), "text/plain", vec![], 404);
        assert!(matches!(probe_media(&n, "https://cdn.example/a.gif", PROBE_BYTES, PROBE_TIMEOUT), ProbeResult::Http(404)));
        let (n, _) = bin_net(b"<html><head></head></html>", "text/html", vec![], 200);
        let ProbeResult::Ok(p) = probe_media(&n, "https://x.example/i", PROBE_BYTES, PROBE_TIMEOUT) else { panic!() };
        assert!(p.facts.is_none());
        assert_eq!(p.content_type, "text/html");
        let (n, f) = bin_net(b"x", "image/png", vec![], 200);
        assert!(matches!(probe_media(&n, "https://127.0.0.1/a.png", PROBE_BYTES, PROBE_TIMEOUT), ProbeResult::Network));
        assert!(f.hits.lock().unwrap().is_empty(), "a private target never reaches the transport");
    }

    #[test]
    fn copy_rules() {
        let png = media!("discord-cdn-png.bin");
        let (n, _) = bin_net(png, "image/png", vec![("content-length", "1268".into())], 200);
        let (bytes, facts) = fetch_media_copy(&n, "https://cdn.example/a.png", 8 * 1024 * 1024, "image/png", COPY_TIMEOUT).unwrap();
        assert_eq!((bytes.len(), facts.mime.as_str()), (1268, "image/png"));
        // declared length over the cap: refused up front; a body past it: cut.
        let (n, _) = bin_net(png, "image/png", vec![("content-length", "99999999".into())], 200);
        assert_eq!(fetch_media_copy(&n, "https://cdn.example/a.png", 1024, "image/png", COPY_TIMEOUT).unwrap_err(), CopyFailure::TooLarge);
        let (n, _) = bin_net(png, "image/png", vec![], 200);
        assert_eq!(fetch_media_copy(&n, "https://cdn.example/a.png", 1000, "image/png", COPY_TIMEOUT).unwrap_err(), CopyFailure::TooLarge);
        // changed into something else / not media / http.
        assert_eq!(fetch_media_copy(&n, "https://cdn.example/a.png", 8 << 20, "image/gif", COPY_TIMEOUT).unwrap_err(), CopyFailure::Mismatch);
        let (n, _) = bin_net(b"<html></html>", "image/png", vec![], 200);
        assert_eq!(fetch_media_copy(&n, "https://cdn.example/a.png", 8 << 20, "image/png", COPY_TIMEOUT).unwrap_err(), CopyFailure::NotMedia);
        let (n, _) = bin_net(b"", "text/plain", vec![], 404);
        assert_eq!(fetch_media_copy(&n, "https://cdn.example/a.png", 8 << 20, "image/png", COPY_TIMEOUT).unwrap_err(), CopyFailure::Http);
    }
}
