//! What a media file IS, from its bytes (unfurl/media-sniff.ts; embeds-media-everywhere).
//!
//! The sender's unfurler decides "image / GIF / video" by CONTENT, never by the URL's extension: a
//! Discord CDN link ends in `.gif?ex=...&is=...&hm=...`, Gravatar and picsum serve images at paths with
//! no extension, i.imgur.com/<id> can redirect to an HTML page, and Tenor sends a 9.5 MB GIF to a
//! request that asked for 64 KB. So the host reads the first bytes (`media_probe`, a ranged GET) and
//! this module reads them. Everything is bounds-checked; a truncated or hostile file gives less, never
//! a panic.

use std::collections::HashMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SniffedMime {
    Gif,
    Png,
    Jpeg,
    Webp,
    Avif,
    Mp4,
    Quicktime,
    Webm,
}

impl SniffedMime {
    pub fn as_str(self) -> &'static str {
        match self {
            SniffedMime::Gif => "image/gif",
            SniffedMime::Png => "image/png",
            SniffedMime::Jpeg => "image/jpeg",
            SniffedMime::Webp => "image/webp",
            SniffedMime::Avif => "image/avif",
            SniffedMime::Mp4 => "video/mp4",
            SniffedMime::Quicktime => "video/quicktime",
            SniffedMime::Webm => "video/webm",
        }
    }
    pub fn is_video(self) -> bool {
        matches!(self, SniffedMime::Mp4 | SniffedMime::Quicktime | SniffedMime::Webm)
    }
    pub fn is_image(self) -> bool {
        !self.is_video()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct MediaFacts {
    pub mime: SniffedMime,
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// An image with more than one frame. None when the bytes did not tell.
    pub animated: Option<bool>,
    pub duration_s: Option<f64>,
    /// Video only, when `moov` was read.
    pub has_audio: Option<bool>,
    pub has_video: Option<bool>,
    /// Video only: false when the container index (`moov`) was not in the bytes read.
    pub complete: Option<bool>,
}

impl MediaFacts {
    fn of(mime: SniffedMime) -> Self {
        MediaFacts { mime, width: None, height: None, animated: None, duration_s: None, has_audio: None, has_video: None, complete: None }
    }
}

/// A video this short with no sound track is a GIF (plan section 6: "<= 15 s, no audio track").
pub const SHORT_LOOP_MAX_S: f64 = 15.0;

fn u16be(b: &[u8], o: usize) -> u32 {
    if o + 2 > b.len() {
        return 0;
    }
    ((b[o] as u32) << 8) | b[o + 1] as u32
}
fn u32be(b: &[u8], o: usize) -> u64 {
    if o + 4 > b.len() {
        return 0;
    }
    ((b[o] as u64) << 24) | ((b[o + 1] as u64) << 16) | ((b[o + 2] as u64) << 8) | b[o + 3] as u64
}
fn u16le(b: &[u8], o: usize) -> u32 {
    if o + 2 > b.len() {
        return 0;
    }
    b[o] as u32 | ((b[o + 1] as u32) << 8)
}
fn u24le(b: &[u8], o: usize) -> u32 {
    if o + 3 > b.len() {
        return 0;
    }
    b[o] as u32 | ((b[o + 1] as u32) << 8) | ((b[o + 2] as u32) << 16)
}
fn ascii(b: &[u8], o: usize, n: usize) -> String {
    if o + n <= b.len() {
        b[o..o + n].iter().map(|c| *c as char).collect()
    } else {
        String::new()
    }
}
fn at(b: &[u8], o: usize) -> u8 {
    b.get(o).copied().unwrap_or(0)
}
fn dim(n: u64) -> Option<u32> {
    (1..=65535).contains(&n).then_some(n as u32)
}

fn gif_facts(b: &[u8]) -> MediaFacts {
    let mut out = MediaFacts::of(SniffedMime::Gif);
    out.width = dim(u16le(b, 6) as u64);
    out.height = dim(u16le(b, 8) as u64);
    let mut o = 13usize;
    let flags = at(b, 10);
    if flags & 0x80 != 0 {
        o += 3 * (1usize << ((flags & 7) + 1));
    }
    let mut frames = 0;
    let mut netscape = false;
    let mut guard = 0;
    while o < b.len() && guard < 100_000 {
        guard += 1;
        let t = b[o];
        if t == 0x3b {
            break;
        }
        if t == 0x21 {
            let label = at(b, o + 1);
            if label == 0xff && ascii(b, o + 3, 11) == "NETSCAPE2.0" {
                netscape = true;
            }
            o += 2;
            while o < b.len() && b[o] != 0 {
                o += b[o] as usize + 1;
            }
            o += 1;
            continue;
        }
        if t == 0x2c {
            frames += 1;
            if frames >= 2 {
                break;
            }
            if o + 10 > b.len() {
                break;
            }
            let lf = b[o + 9];
            o += 10;
            if lf & 0x80 != 0 {
                o += 3 * (1usize << ((lf & 7) + 1));
            }
            o += 1;
            while o < b.len() && b[o] != 0 {
                o += b[o] as usize + 1;
            }
            o += 1;
            continue;
        }
        break;
    }
    if frames >= 2 || netscape {
        out.animated = Some(true);
    } else if o < b.len() && b[o] == 0x3b {
        out.animated = Some(false);
    }
    out
}

fn png_facts(b: &[u8]) -> MediaFacts {
    let mut out = MediaFacts::of(SniffedMime::Png);
    out.width = dim(u32be(b, 16));
    out.height = dim(u32be(b, 20));
    let mut o = 8usize;
    let mut guard = 0;
    while o + 8 <= b.len() && guard < 10_000 {
        guard += 1;
        let len = u32be(b, o) as usize;
        let ty = ascii(b, o + 4, 4);
        if ty == "acTL" {
            out.animated = Some(true);
            break;
        }
        if ty == "IDAT" {
            out.animated = Some(false);
            break;
        }
        o = o.saturating_add(12 + len);
    }
    out
}

fn jpeg_facts(b: &[u8]) -> MediaFacts {
    let mut out = MediaFacts::of(SniffedMime::Jpeg);
    out.animated = Some(false);
    let mut o = 2usize;
    let mut guard = 0;
    while o + 9 < b.len() && guard < 10_000 {
        guard += 1;
        if b[o] != 0xff {
            o += 1;
            continue;
        }
        let m = b[o + 1];
        if m == 0xff {
            o += 1;
            continue;
        }
        if m == 0xd8 || m == 0x01 || (0xd0..=0xd7).contains(&m) {
            o += 2;
            continue;
        }
        if (0xc0..=0xcf).contains(&m) && m != 0xc4 && m != 0xc8 && m != 0xcc {
            out.height = dim(u16be(b, o + 5) as u64);
            out.width = dim(u16be(b, o + 7) as u64);
            break;
        }
        if m == 0xda {
            break;
        }
        o += 2 + u16be(b, o + 2) as usize;
    }
    out
}

fn webp_facts(b: &[u8]) -> MediaFacts {
    let mut out = MediaFacts::of(SniffedMime::Webp);
    let chunk = ascii(b, 12, 4);
    if chunk == "VP8X" && b.len() >= 30 {
        out.animated = Some(b[20] & 0x02 != 0);
        out.width = dim(u24le(b, 24) as u64 + 1);
        out.height = dim(u24le(b, 27) as u64 + 1);
    } else if chunk == "VP8 " && b.len() >= 30 {
        out.animated = Some(false);
        out.width = dim((u16le(b, 26) & 0x3fff) as u64);
        out.height = dim((u16le(b, 28) & 0x3fff) as u64);
    } else if chunk == "VP8L" && b.len() >= 25 && b[20] == 0x2f {
        out.animated = Some(false);
        let bits = b[21] as u32 | ((b[22] as u32) << 8) | ((b[23] as u32) << 16) | ((b[24] as u32) << 24);
        out.width = dim((bits & 0x3fff) as u64 + 1);
        out.height = dim(((bits >> 14) & 0x3fff) as u64 + 1);
    }
    out
}

struct BoxRef {
    ty: String,
    body: usize,
    end: usize,
}

/// The boxes in b[from, to): bounded, stops at anything malformed.
fn boxes(b: &[u8], from: usize, to: usize) -> Vec<BoxRef> {
    let mut out = Vec::new();
    let mut o = from;
    let to = to.min(usize::MAX / 4);
    while o + 8 <= to && out.len() < 512 {
        let mut size = u32be(b, o);
        let ty = ascii(b, o + 4, 4);
        let mut body = o + 8;
        if size == 1 {
            if o + 16 > to {
                break;
            }
            size = u32be(b, o + 12).saturating_add(u32be(b, o + 8).saturating_mul(1 << 32));
            body = o + 16;
        } else if size == 0 {
            size = (to - o) as u64;
        }
        if size < (body - o) as u64 {
            break;
        }
        let end = (o as u64).saturating_add(size).min(usize::MAX as u64 / 4) as usize;
        out.push(BoxRef { ty, body, end });
        o = end;
    }
    out
}

fn mp4_facts(b: &[u8]) -> MediaFacts {
    let brand = ascii(b, 8, 4);
    let mut out = MediaFacts::of(if brand == "qt  " { SniffedMime::Quicktime } else { SniffedMime::Mp4 });
    out.complete = Some(false);
    let top = boxes(b, 0, b.len());
    let Some(moov) = top.iter().find(|x| x.ty == "moov") else { return out };
    if moov.end > b.len() {
        return out;
    }
    out.complete = Some(true);
    let (mut audio, mut video) = (false, false);
    for x in boxes(b, moov.body, moov.end) {
        if x.ty == "mvhd" {
            let v = at(b, x.body);
            let scale = if v == 1 { u32be(b, x.body + 20) } else { u32be(b, x.body + 12) };
            let dur = if v == 1 { u32be(b, x.body + 24).saturating_mul(1 << 32).saturating_add(u32be(b, x.body + 28)) } else { u32be(b, x.body + 16) };
            if scale > 0 && dur > 0 {
                let s = dur as f64 / scale as f64;
                if s.is_finite() && s > 0.0 && s <= 86400.0 {
                    out.duration_s = Some((s * 100.0).round() / 100.0);
                }
            }
        } else if x.ty == "trak" {
            let mut handler = String::new();
            let (mut w, mut h) = (None, None);
            for t in boxes(b, x.body, x.end.min(b.len())) {
                if t.ty == "tkhd" && t.end >= 8 {
                    // Width / height are the box's last 8 bytes, 16.16 fixed point.
                    w = Some((u32be(b, t.end - 8) as f64 / 65536.0).round() as u64);
                    h = Some((u32be(b, t.end - 4) as f64 / 65536.0).round() as u64);
                } else if t.ty == "mdia" {
                    if let Some(hdlr) = boxes(b, t.body, t.end.min(b.len())).into_iter().find(|m| m.ty == "hdlr") {
                        handler = ascii(b, hdlr.body + 8, 4);
                    }
                }
            }
            if handler == "soun" {
                audio = true;
            }
            if handler == "vide" {
                video = true;
                if out.width.is_none() {
                    if let (Some(wd), Some(ht)) = (w.and_then(dim), h.and_then(dim)) {
                        out.width = Some(wd);
                        out.height = Some(ht);
                    }
                }
            }
        }
    }
    out.has_audio = Some(audio);
    out.has_video = Some(video);
    out
}

/// The media type and facts of a file's first bytes; None when it is none of the types above.
pub fn sniff_media(b: &[u8]) -> Option<MediaFacts> {
    if b.len() < 12 {
        if b.len() >= 6 && ascii(b, 0, 4) == "GIF8" {
            return Some(gif_facts(b));
        }
        return None;
    }
    if ascii(b, 0, 4) == "GIF8" {
        return Some(gif_facts(b));
    }
    if b[0] == 0x89 && ascii(b, 1, 3) == "PNG" {
        return Some(png_facts(b));
    }
    if b[0] == 0xff && b[1] == 0xd8 && b[2] == 0xff {
        return Some(jpeg_facts(b));
    }
    if ascii(b, 0, 4) == "RIFF" && ascii(b, 8, 4) == "WEBP" {
        return Some(webp_facts(b));
    }
    if b[0] == 0x1a && b[1] == 0x45 && b[2] == 0xdf && b[3] == 0xa3 {
        let mut f = MediaFacts::of(SniffedMime::Webm);
        f.complete = Some(false);
        return Some(f);
    }
    if ascii(b, 4, 4) == "ftyp" {
        let brand = ascii(b, 8, 4);
        if brand == "avif" {
            let mut f = MediaFacts::of(SniffedMime::Avif);
            f.animated = Some(false);
            return Some(f);
        }
        if brand == "avis" {
            let mut f = MediaFacts::of(SniffedMime::Avif);
            f.animated = Some(true);
            return Some(f);
        }
        return Some(mp4_facts(b));
    }
    None
}

/// A GIF-like video: no sound track and short. Unknown facts (moov not read) are never a loop.
pub fn is_short_loop(f: &MediaFacts) -> bool {
    f.mime.is_video() && f.has_audio == Some(false) && f.duration_s.is_some_and(|d| d > 0.0 && d <= SHORT_LOOP_MAX_S)
}

// ── Expiring / signed media links ─────────────────────────────────────────

const DISCORD_MEDIA_HOSTS: &[&str] = &["cdn.discordapp.com", "media.discordapp.net", "cdn.discord.com", "media.discord.com"];

/// Does this media link carry an expiring signature (so a reader opening it later gets a 404)?
/// Generic, by the signing schemes CDNs actually use (Discord `ex`+`hm`, AWS SigV4, Google Cloud,
/// CloudFront, Azure SAS, Facebook `oe`+`oh`, or an expiry-named timestamp next to a signature-named
/// parameter). A signature alone (picsum's `hmac=`, Reddit preview's `s=`) is not expiry.
pub fn is_expiring_media_url(raw: &str) -> bool {
    let Ok(u) = url::Url::parse(raw) else { return false };
    let host = u.host_str().unwrap_or("").to_ascii_lowercase();
    let mut q: HashMap<String, String> = HashMap::new();
    for (k, v) in u.query_pairs() {
        q.insert(k.to_ascii_lowercase(), v.into_owned());
    }
    let has = |ks: &[&str]| ks.iter().all(|k| q.contains_key(*k));
    let hex_ex = |v: &str| (6..=16).contains(&v.len()) && v.bytes().all(|c| c.is_ascii_hexdigit());
    let path = u.path();
    if DISCORD_MEDIA_HOSTS.contains(&host.as_str()) && (path.starts_with("/attachments/") || path.starts_with("/ephemeral-attachments/") || has(&["ex", "hm"])) {
        return true;
    }
    if has(&["ex", "hm"]) && q.get("ex").is_some_and(|v| hex_ex(v)) {
        return true;
    }
    if has(&["x-amz-signature"]) && (q.contains_key("x-amz-expires") || q.contains_key("x-amz-date")) {
        return true;
    }
    if has(&["x-goog-signature"]) && q.contains_key("x-goog-expires") {
        return true;
    }
    if has(&["signature", "key-pair-id"]) && (q.contains_key("expires") || q.contains_key("policy")) {
        return true;
    }
    if has(&["googleaccessid", "expires", "signature"]) {
        return true;
    }
    if has(&["se", "sig"]) && q.contains_key("sv") {
        return true;
    }
    if has(&["oe", "oh"]) {
        return true;
    }
    const EXP: &[&str] = &["expires", "expire", "expiry", "exp", "e", "expiration", "validto", "valid_until", "deadline"];
    const SIG: &[&str] = &["signature", "sig", "token", "hmac", "hash", "hdnts", "auth", "sign", "st", "md5", "s"];
    let ts = |v: &str| (9..=13).contains(&v.len()) && v.bytes().all(|c| c.is_ascii_digit()) || (v.len() == 8 && v.bytes().all(|c| c.is_ascii_hexdigit()));
    EXP.iter().any(|k| q.get(*k).is_some_and(|v| ts(v))) && SIG.iter().any(|k| q.get(*k).is_some_and(|v| v.len() >= 8))
}

#[cfg(test)]
pub(crate) mod fx {
    macro_rules! media {
        ($n:literal) => {
            include_bytes!(concat!("../../../desktop/electron/unfurl/__fixtures__/media/", $n))
        };
    }
    pub(crate) use media;
}

#[cfg(test)]
mod tests {
    use super::fx::media;
    use super::*;

    fn check(bytes: &[u8], mime: &str, size: Option<(u32, u32)>, animated: bool) {
        let f = sniff_media(bytes).expect("media");
        assert_eq!(f.mime.as_str(), mime);
        if let Some((w, h)) = size {
            assert_eq!((f.width, f.height), (Some(w), Some(h)));
        }
        assert_eq!(f.animated.unwrap_or(false), animated, "animated for {mime}");
    }

    #[test]
    fn live_bytes() {
        check(media!("discord-cdn-gif.bin"), "image/gif", Some((128, 128)), true);
        check(media!("discord-cdn-png.bin"), "image/png", Some((256, 256)), false);
        check(media!("giphy-media.bin"), "image/gif", Some((480, 480)), true);
        check(media!("tenor-media-gif.bin"), "image/gif", Some((298, 498)), true);
        check(media!("wikimedia-gif.bin"), "image/gif", Some((400, 400)), true);
        check(media!("animated-webp.bin"), "image/webp", Some((400, 400)), true);
        check(media!("gravatar-extensionless.bin"), "image/png", Some((128, 128)), false);
        check(media!("picsum-extensionless-hop1.bin"), "image/jpeg", Some((400, 300)), false);
        check(media!("reddit-i.bin"), "image/jpeg", Some((3000, 4000)), false);
    }

    #[test]
    fn klipy_magic_bytes() {
        assert_eq!(sniff_media(media!("klipy-gif.bin")).unwrap().mime.as_str(), "image/gif");
        assert_eq!(sniff_media(media!("klipy-mp4.bin")).unwrap().mime.as_str(), "video/mp4");
    }

    #[test]
    fn mp4_facts_and_short_loop_decision() {
        let l = sniff_media(media!("discord-cdn-mp4-loop.bin")).unwrap();
        assert_eq!((l.mime, l.width, l.height, l.has_audio, l.has_video, l.complete), (SniffedMime::Mp4, Some(320), Some(240), Some(false), Some(true), Some(true)));
        assert!((l.duration_s.unwrap() - 2.0).abs() < 0.5);
        assert!(is_short_loop(&l));
        let c = sniff_media(media!("discord-cdn-mp4-audio.bin")).unwrap();
        assert_eq!((c.mime, c.width, c.height, c.has_audio, c.has_video), (SniffedMime::Mp4, Some(192), Some(108), Some(true), Some(true)));
        assert!(c.duration_s.unwrap() > 19.0);
        assert!(!is_short_loop(&c));
    }

    /// POSITIVE CONTROL for the GIF decision: a short clip WITH sound is never a loop, and neither is a
    /// silent one over the limit or one whose index was not read.
    #[test]
    fn short_loop_needs_silence_shortness_and_a_read_index() {
        let mut f = sniff_media(media!("discord-cdn-mp4-loop.bin")).unwrap();
        assert!(is_short_loop(&f));
        f.has_audio = Some(true);
        assert!(!is_short_loop(&f), "sound track: not a loop");
        f.has_audio = Some(false);
        f.duration_s = Some(15.5);
        assert!(!is_short_loop(&f), "too long");
        f.duration_s = Some(2.0);
        f.has_audio = None;
        assert!(!is_short_loop(&f), "index not read: unknown is never a loop");
    }

    #[test]
    fn an_mp4_with_its_index_at_the_end_is_a_video_with_unknown_facts() {
        let all = media!("discord-cdn-mp4-tailmoov.bin");
        assert_eq!(sniff_media(all).unwrap().mime, SniffedMime::Mp4);
        let head = sniff_media(&all[..4096]).unwrap();
        assert_eq!((head.mime, head.complete), (SniffedMime::Mp4, Some(false)));
        assert!(!is_short_loop(&head));
    }

    #[test]
    fn live_mp4_heads_are_videos() {
        assert_eq!(sniff_media(media!("mdn-mp4.bin")).unwrap().mime, SniffedMime::Mp4);
        assert_eq!(sniff_media(media!("tenor-media-mp4.bin")).unwrap().mime, SniffedMime::Mp4);
    }

    #[test]
    fn not_media() {
        assert!(sniff_media(media!("discord-cdn-expired.bin")).is_none());
        assert!(sniff_media(media!("klipy-page.bin")).is_none());
        assert!(sniff_media(media!("imgur-direct-extensionless-hop1.bin")).is_none());
        assert!(sniff_media(b"{\"message\":\"404\"}").is_none());
        assert!(sniff_media(&[]).is_none());
    }

    #[test]
    fn truncated_and_hostile_bytes_never_panic() {
        let gif = media!("discord-cdn-gif.bin");
        for n in [0usize, 1, 6, 7, 13, 20, 100, 800, 5000] {
            let _ = sniff_media(&gif[..n.min(gif.len())]);
        }
        let mp4 = media!("discord-cdn-mp4-loop.bin");
        for n in [12usize, 30, 200, 1000, 4000] {
            let _ = sniff_media(&mp4[..n.min(mp4.len())]);
        }
        let mut evil = [0u8; 64];
        evil[..12].copy_from_slice(&[0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
        evil[24..32].copy_from_slice(&[0xff, 0xff, 0xff, 0xff, 0x6d, 0x6f, 0x6f, 0x76]);
        let _ = sniff_media(&evil);
        // A 64-bit box size that overflows.
        let mut big = [0u8; 64];
        big[..12].copy_from_slice(&[0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
        big[24..40].copy_from_slice(&[0, 0, 0, 1, 0x6d, 0x6f, 0x6f, 0x76, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
        let _ = sniff_media(&big);
    }

    #[test]
    fn a_one_frame_gif_read_to_its_trailer_is_not_animated() {
        use base64::Engine;
        let one = base64::engine::general_purpose::STANDARD.decode("R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=").unwrap();
        let f = sniff_media(&one).unwrap();
        assert_eq!((f.mime, f.width, f.height, f.animated), (SniffedMime::Gif, Some(1), Some(1), Some(false)));
        assert_eq!(sniff_media(media!("discord-cdn-gif.bin")).unwrap().animated, Some(true));
    }

    #[test]
    fn expiring_links() {
        let cases: &[(&str, bool)] = &[
            ("https://cdn.discordapp.com/attachments/1/2/a.gif?ex=656a5c4b&is=6557e74b&hm=2b0ef6", true),
            ("https://media.discordapp.net/attachments/1/2/a.mp4?ex=656a5c4b&is=6557e74b&hm=2b&=&width=400", true),
            ("https://cdn.discordapp.com/attachments/1/2/a.png", true),
            ("https://cdn.discordapp.com/emojis/1113579886439833690.gif?size=128", false),
            ("https://cdn.discordapp.com/emojis/1113579886439833690.gif?size=128&ex=6745d2a1&is=67448121&hm=9f3c", true),
            ("https://bucket.s3.amazonaws.com/a.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=20261124T000000Z&X-Amz-Expires=3600&X-Amz-Signature=abc", true),
            ("https://storage.googleapis.com/b/a.gif?X-Goog-Algorithm=GOOG4&X-Goog-Expires=900&X-Goog-Signature=abc", true),
            ("https://d111.cloudfront.net/a.mp4?Expires=1732400000&Signature=abcdefgh&Key-Pair-Id=K2", true),
            ("https://acct.blob.core.windows.net/c/a.png?sv=2022-11-02&se=2026-11-25T00%3A00%3A00Z&sig=abc", true),
            ("https://scontent.xx.fbcdn.net/v/a.jpg?oh=00_AbC&oe=6745D2A1", true),
            ("https://cdn.example/a.mp4?expires=1732400000&signature=0123456789abcdef", true),
            ("https://fastly.picsum.photos/id/237/400/300.jpg?hmac=32RuLp2fb9I2fzPP3U", false),
            ("https://preview.redd.it/abc.gif?width=640&format=mp4&s=0123456789abcdef", false),
            ("https://media.giphy.com/media/JIX9t2j0ZTN9S/giphy.gif", false),
            ("https://example.com/a.gif?e=hello&s=0123456789abcdef", false),
            ("not a url", false),
        ];
        for (u, want) in cases {
            assert_eq!(is_expiring_media_url(u), *want, "{u}");
        }
    }
}
