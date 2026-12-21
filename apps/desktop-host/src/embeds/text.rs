//! Scanning helpers shared by the page parsers (clip-page.ts, youtube-oembed.ts `cleanText`).
//!
//! A page is only SCANNED for tags with bounded regular expressions (Rust's `regex` is linear time).
//! Nothing is rendered as HTML, no script runs, and every value that leaves is plain text or a
//! checked https URL.

use regex::Captures;
use serde_json::Value;

/// Compiles `pattern` once into `cell` (the pattern is a literal, so `unwrap` cannot fail at run time).
pub fn compile(cell: &'static std::sync::OnceLock<regex::Regex>, pattern: &str) -> &'static regex::Regex {
    cell.get_or_init(|| regex::Regex::new(pattern).unwrap())
}

macro_rules! re {
    ($p:expr) => {{
        static R: ::std::sync::OnceLock<::regex::Regex> = ::std::sync::OnceLock::new();
        $crate::embeds::text::compile(&R, $p)
    }};
}
pub(crate) use re;

/// Plain display text: no control or bidi-override characters, whitespace collapsed, bounded to
/// `max` characters (an ellipsis replaces the cut).
pub fn clean_text(v: &str, max: usize) -> String {
    let mut out = String::with_capacity(v.len().min(max * 4));
    for ch in v.chars() {
        let c = ch as u32;
        if c < 0x20 || c == 0x7f || (0x80..0xa0).contains(&c) {
            out.push(' ');
            continue;
        }
        if (0x202a..=0x202e).contains(&c) || (0x2066..=0x2069).contains(&c) || c == 0x200e || c == 0x200f {
            continue;
        }
        out.push(ch);
    }
    let collapsed = re!(r"\s+").replace_all(&out, " ");
    let t = collapsed.trim();
    if t.chars().count() > max {
        let mut s: String = t.chars().take(max.saturating_sub(1)).collect();
        s.push('…');
        s
    } else {
        t.to_owned()
    }
}

pub fn clean_opt(v: Option<&str>, max: usize) -> Option<String> {
    v.map(|s| clean_text(s, max)).filter(|s| !s.is_empty())
}

pub fn decode_entities(s: &str) -> String {
    re!(r"(?i)&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});")
        .replace_all(s, |c: &Captures| {
            let body = &c[1];
            if let Some(rest) = body.strip_prefix('#') {
                let code = if let Some(h) = rest.strip_prefix(['x', 'X']) { u32::from_str_radix(h, 16).ok() } else { rest.parse::<u32>().ok() };
                return match code.and_then(|n| if n > 0 { char::from_u32(n) } else { None }) {
                    Some(ch) => ch.to_string(),
                    None => c[0].to_owned(),
                };
            }
            match body.to_ascii_lowercase().as_str() {
                "amp" => "&".into(),
                "quot" => "\"".into(),
                "apos" => "'".into(),
                "lt" => "<".into(),
                "gt" => ">".into(),
                "nbsp" => " ".into(),
                _ => c[0].to_owned(),
            }
        })
        .into_owned()
}

/// Attributes of one tag (lower-cased names, first one wins, entities decoded).
pub fn attrs_of(tag: &str) -> Vec<(String, String)> {
    let re = re!(r#"([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))"#);
    let mut out: Vec<(String, String)> = Vec::new();
    for m in re.captures_iter(tag) {
        let k = m[1].to_ascii_lowercase();
        if out.iter().any(|(n, _)| *n == k) {
            continue;
        }
        let v = m.get(2).or(m.get(3)).or(m.get(4)).map_or("", |x| x.as_str());
        out.push((k, decode_entities(v)));
    }
    out
}

pub fn attr<'a>(attrs: &'a [(String, String)], name: &str) -> Option<&'a str> {
    attrs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
}

#[derive(Debug, Clone, PartialEq)]
pub struct Meta {
    pub key: String,
    pub content: String,
}

/// Every `<meta property|name=… content=…>` in document order, keys lower-cased.
pub fn meta_tags(html: &str) -> Vec<Meta> {
    let mut out = Vec::new();
    for m in re!(r"(?i)<meta\b[^>]*>").find_iter(html) {
        let a = attrs_of(m.as_str());
        let key = attr(&a, "property").or(attr(&a, "name")).or(attr(&a, "itemprop")).unwrap_or("").trim().to_ascii_lowercase();
        if let (false, Some(c)) = (key.is_empty(), attr(&a, "content")) {
            out.push(Meta { key, content: c.trim().to_owned() });
        }
    }
    out
}

/// `<link …>` attributes in document order (bounded).
pub fn link_tags(html: &str) -> Vec<Vec<(String, String)>> {
    re!(r"(?i)<link\b[^>]*>").find_iter(html).take(400).map(|m| attrs_of(m.as_str())).collect()
}

/// `<title>` text, entity-decoded.
pub fn html_title(html: &str) -> Option<String> {
    re!(r"(?is)<title\b[^>]*>(.{0,2000}?)</title>").captures(html).map(|c| decode_entities(&c[1]))
}

/// The parsed bodies of up to 16 `application/ld+json` blocks (each at most `max_len` bytes).
pub fn json_ld_blocks(html: &str, max_len: usize) -> Vec<Value> {
    let re = re!(r#"(?is)<script\b[^>]*type\s*=\s*["']?application/ld\+json["']?[^>]*>(.*?)</script>"#);
    let mut out = Vec::new();
    for (blocks, m) in re.captures_iter(html).enumerate() {
        if blocks >= 16 {
            break;
        }
        if m[1].len() > max_len {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<Value>(&m[1]) {
            out.push(v);
        }
    }
    out
}

/// A breadth-first, bounded walk of a JSON document in document order (the same traversal the
/// Electron parsers use: at most 500 nodes visited, `array_cap` elements taken from each array).
pub fn walk_json<'a>(root: &'a Value, array_cap: usize, mut visit: impl FnMut(&'a serde_json::Map<String, Value>)) {
    let mut queue: Vec<&'a Value> = vec![root];
    let mut i = 0;
    while i < queue.len() && i < 500 {
        let node = queue[i];
        i += 1;
        match node {
            Value::Array(a) => queue.extend(a.iter().take(array_cap)),
            Value::Object(o) => {
                visit(o);
                for v in o.values() {
                    if v.is_object() || v.is_array() {
                        queue.push(v);
                    }
                }
            }
            _ => {}
        }
    }
}

/// `contentUrl` of every VideoObject in the page's JSON-LD blocks.
pub fn json_ld_video_urls(html: &str) -> Vec<String> {
    let blocks = json_ld_blocks(html, usize::MAX);
    let mut out = Vec::new();
    for b in &blocks {
        walk_json(b, usize::MAX, |o| {
            let is_video = match o.get("@type") {
                Some(Value::String(t)) => t == "VideoObject",
                Some(Value::Array(a)) => a.iter().any(|x| x.as_str() == Some("VideoObject")),
                _ => false,
            };
            if let (true, Some(Value::String(u))) = (is_video, o.get("contentUrl")) {
                out.push(u.clone());
            }
        });
    }
    out
}

/// An https URL (relative ones resolved against `base`) without credentials or a port, or None.
pub fn abs_https(raw: Option<&str>, base: &str) -> Option<String> {
    let v = raw?.trim();
    if v.is_empty() || v.len() > 2048 {
        return None;
    }
    let u = url::Url::parse(base).ok()?.join(v).ok()?;
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || u.port().is_some() {
        return None;
    }
    (u.as_str().len() <= 2048).then(|| u.to_string())
}

/// Parse an absolute https URL with no credentials and no explicit port (the shape every provider
/// link and media URL must have), or None.
pub fn parse_https(raw: &str) -> Option<url::Url> {
    if raw.is_empty() || raw.len() > 2048 {
        return None;
    }
    let u = url::Url::parse(raw).ok()?;
    (u.scheme() == "https" && u.username().is_empty() && u.password().is_none() && u.port().is_none()).then_some(u)
}

pub fn host_lc(u: &url::Url) -> String {
    u.host_str().unwrap_or("").to_ascii_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_the_entities_pages_use_leaves_unknown_ones() {
        assert_eq!(decode_entities("a&amp;b &quot;q&quot; &#x27;s&#39; &lt;&gt; &bogus; &#0;"), "a&b \"q\" 's' <> &bogus; &#0;");
    }

    #[test]
    fn reads_meta_in_either_attribute_order_and_quote_style() {
        let m = meta_tags(r#"<meta content='https://x/a.mp4' property=og:video><META NAME="twitter:player:stream" CONTENT="b">"#);
        assert_eq!(m, vec![Meta { key: "og:video".into(), content: "https://x/a.mp4".into() }, Meta { key: "twitter:player:stream".into(), content: "b".into() }]);
    }

    #[test]
    fn json_ld_video_object_content_url_only_through_arrays_and_graph_in_order() {
        let ld = serde_json::json!({ "@graph": [{"@type":"ImageObject","contentUrl":"https://x/i.gif"},{"@type":"VideoObject","contentUrl":"https://x/1.mp4"},[{"@type":["VideoObject"],"contentUrl":"https://x/2.mp4"}]] });
        let html = format!("<script type=\"application/ld+json\">{ld}</script>");
        assert_eq!(json_ld_video_urls(&html), vec!["https://x/1.mp4", "https://x/2.mp4"]);
    }

    #[test]
    fn clean_text_is_plain_bounded_text() {
        assert_eq!(clean_text("a\u{202E}b\u{7}c  d", 50), "ab c d");
        assert_eq!(clean_text(&"x".repeat(300), 200).chars().count(), 200);
        assert!(clean_text(&"x".repeat(300), 200).ends_with('…'));
    }

    #[test]
    fn abs_https_resolves_and_refuses() {
        assert_eq!(abs_https(Some("//cdn.example/x.png"), "https://a.example/").as_deref(), Some("https://cdn.example/x.png"));
        assert_eq!(abs_https(Some("x.png"), "http://a.example/"), None);
        for bad in ["http://a.example/a.png", "data:image/png;base64,AAAA", "https://u:p@a.example/a.png", "https://a.example:8443/a.png", "javascript:alert(1)"] {
            assert_eq!(abs_https(Some(bad), "https://a.example/"), None, "{bad}");
        }
    }

    #[test]
    fn hostile_json_ld_does_not_panic() {
        let deep = format!("{}{}", "[".repeat(5000), "]".repeat(5000));
        let html = format!("<script type=\"application/ld+json\">{{oops</script><script type=\"application/ld+json\">{deep}</script>");
        let _ = json_ld_video_urls(&html);
        let _ = json_ld_blocks(&html, 200_000);
    }
}
