//! Reads a web page's preview metadata (unfurl/parse-page.ts; pure, fixture-tested against pages
//! saved live). Every value that leaves here is plain text (`clean_text`) or a checked https URL.

use super::text::{abs_https, attr, clean_text, decode_entities, html_title, json_ld_blocks, link_tags, meta_tags, re, walk_json, Meta};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct PageImage {
    pub url: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct PageMeta {
    pub title: Option<String>,
    pub description: Option<String>,
    pub site: Option<String>,
    pub author: Option<String>,
    pub color: Option<String>,
    pub image: Option<PageImage>,
    /// twitter:card = summary_large_image (a hint: wide picture under the text).
    pub large_image: bool,
    pub oembed_url: Option<String>,
    pub duration_s: Option<f64>,
    /// og:type (lower-case), e.g. article, video.other.
    pub kind: Option<String>,
}

const TITLE: usize = 256;
const DESCRIPTION: usize = 350;
const SITE: usize = 80;
const AUTHOR: usize = 120;

/// ISO 8601 duration (PT1H2M3.5S) → seconds.
pub fn iso_duration_seconds(v: &str) -> Option<f64> {
    let m = re!(r"(?i)^P(?:(\d{1,3})D)?(?:T(?:(\d{1,3})H)?(?:(\d{1,4})M)?(?:(\d{1,6}(?:\.\d{1,3})?)S)?)?$").captures(v.trim())?;
    if m.get(1).is_none() && m.get(2).is_none() && m.get(3).is_none() && m.get(4).is_none() {
        return None;
    }
    let n = |i: usize| m.get(i).map_or(0.0, |x| x.as_str().parse::<f64>().unwrap_or(0.0));
    let s = n(1) * 86400.0 + n(2) * 3600.0 + n(3) * 60.0 + n(4);
    (s.is_finite() && s > 0.0 && s <= 86400.0).then(|| (s * 100.0).round() / 100.0)
}

fn int_str(v: Option<&str>) -> Option<u32> {
    let s = v?.trim();
    if s.is_empty() || s.len() > 5 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok().filter(|n| *n > 0)
}

fn int_val(v: Option<&Value>) -> Option<u32> {
    match v? {
        Value::Number(n) => int_str(Some(&n.to_string())),
        Value::String(s) => int_str(Some(s)),
        _ => None,
    }
}

pub fn normalize_theme_color(v: Option<&str>) -> Option<String> {
    let s = v?.trim().to_ascii_lowercase();
    if re!(r"^#[0-9a-f]{6}$").is_match(&s) {
        return Some(s);
    }
    let m = re!(r"^#([0-9a-f])([0-9a-f])([0-9a-f])$").captures(&s)?;
    Some(format!("#{0}{0}{1}{1}{2}{2}", &m[1], &m[2], &m[3]))
}

#[derive(Default)]
struct LdFacts {
    title: Option<String>,
    description: Option<String>,
    author: Option<String>,
    publisher: Option<String>,
    image: Option<PageImage>,
    duration_s: Option<f64>,
}

const ARTICLE_TYPES: &[&str] = &["article", "newsarticle", "reportagenewsarticle", "blogposting", "techarticle", "scholarlyarticle", "analysisnewsarticle", "opinionnewsarticle", "reviewnewsarticle", "report", "webpage", "videoobject", "product", "softwareapplication", "recipe"];

fn types_of(o: &serde_json::Map<String, Value>) -> Vec<String> {
    match o.get("@type") {
        Some(Value::String(s)) => vec![s.to_ascii_lowercase()],
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).map(str::to_ascii_lowercase).collect(),
        _ => vec![],
    }
}

fn name_of(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::String(s) => Some(s.clone()),
        Value::Array(a) => name_of(a.first()),
        Value::Object(o) => o.get("name").and_then(Value::as_str).map(str::to_owned),
        _ => None,
    }
}

fn image_of(v: Option<&Value>, base: &str) -> Option<PageImage> {
    match v? {
        Value::String(s) => abs_https(Some(s), base).map(|url| PageImage { url, ..Default::default() }),
        Value::Array(a) => a.iter().take(4).find_map(|x| image_of(Some(x), base)),
        Value::Object(o) => {
            let raw = o.get("url").and_then(Value::as_str).or(o.get("contentUrl").and_then(Value::as_str));
            abs_https(raw, base).map(|url| PageImage { url, width: int_val(o.get("width")), height: int_val(o.get("height")) })
        }
        _ => None,
    }
}

/// The first article-like / video JSON-LD node's facts (bounded walk).
fn json_ld_facts(html: &str, base: &str) -> LdFacts {
    let mut f = LdFacts::default();
    for block in json_ld_blocks(html, 200_000) {
        walk_json(&block, 50, |o| {
            let types = types_of(o);
            if !types.iter().any(|t| ARTICLE_TYPES.contains(&t.as_str())) {
                return;
            }
            let is_video = types.iter().any(|t| t == "videoobject");
            // An article's own facts win; a VideoObject only fills gaps (and gives the duration).
            if f.title.is_none() {
                f.title = o.get("headline").and_then(Value::as_str).map(str::to_owned).or_else(|| if is_video { None } else { o.get("name").and_then(Value::as_str).map(str::to_owned) });
            }
            if f.description.is_none() && !is_video {
                f.description = o.get("description").and_then(Value::as_str).map(str::to_owned);
            }
            if f.author.is_none() {
                f.author = name_of(o.get("author"));
            }
            if f.publisher.is_none() {
                f.publisher = name_of(o.get("publisher"));
            }
            if f.image.is_none() {
                f.image = image_of(o.get("image"), base).or_else(|| image_of(o.get("thumbnailUrl"), base));
            }
            if is_video && f.duration_s.is_none() {
                f.duration_s = o.get("duration").and_then(Value::as_str).and_then(iso_duration_seconds);
            }
        });
    }
    f
}

/// Everything this page says about itself, for a preview.
pub fn parse_page_meta(html: &str, page_url: &str) -> PageMeta {
    let metas: Vec<Meta> = meta_tags(html);
    let get = |keys: &[&str]| -> Option<&str> {
        for k in keys {
            if let Some(h) = metas.iter().find(|x| x.key == *k && !x.content.is_empty()) {
                return Some(h.content.as_str());
            }
        }
        None
    };
    let ld = json_ld_facts(html, page_url);
    let links = link_tags(html);

    let mut image: Option<PageImage> = None;
    for key in ["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"] {
        if let Some(url) = abs_https(get(&[key]), page_url) {
            image = Some(PageImage { url, width: int_str(get(&["og:image:width"])), height: int_str(get(&["og:image:height"])) });
            break;
        }
    }
    let image = image.or(ld.image.clone());

    let oembed = links.iter().find(|l| {
        attr(l, "rel").unwrap_or("").to_ascii_lowercase().split_whitespace().any(|r| r == "alternate") && attr(l, "type").unwrap_or("").eq_ignore_ascii_case("application/json+oembed")
    });
    let raw_author = get(&["author", "article:author", "parsely-author", "sailthru.author", "cxenseparse:author"]);
    let author: Option<String> = match raw_author {
        Some(a) if !re!(r"(?i)^https?://").is_match(a.trim()) => Some(a.to_owned()),
        _ => ld.author.clone(),
    };

    let t = |v: Option<&str>, max: usize| v.map(|s| clean_text(s, max)).filter(|s| !s.is_empty());
    let title_src = get(&["og:title", "twitter:title"]).map(str::to_owned).or(ld.title.clone()).or_else(|| html_title(html));
    let desc_src = get(&["og:description", "twitter:description", "description"]).map(str::to_owned).or(ld.description.clone());
    let site_src = get(&["og:site_name", "application-name"]).map(str::to_owned).or(ld.publisher.clone());
    PageMeta {
        title: t(title_src.as_deref(), TITLE),
        description: t(desc_src.as_deref(), DESCRIPTION),
        site: t(site_src.as_deref(), SITE),
        author: t(author.as_deref(), AUTHOR),
        color: normalize_theme_color(get(&["theme-color"])),
        image,
        large_image: get(&["twitter:card"]).unwrap_or("").eq_ignore_ascii_case("summary_large_image"),
        oembed_url: abs_https(oembed.and_then(|l| attr(l, "href")), page_url),
        duration_s: ld.duration_s,
        kind: get(&["og:type"]).map(str::to_ascii_lowercase),
    }
}

#[derive(Debug, Default, PartialEq)]
pub struct OEmbedFacts {
    pub title: Option<String>,
    pub author: Option<String>,
    pub site: Option<String>,
    pub thumbnail: Option<PageImage>,
}

/// A provider's oEmbed JSON → the few fields a card uses. None when it is not oEmbed JSON.
pub fn parse_oembed_json(body: &str, base: &str) -> Option<OEmbedFacts> {
    let j: Value = serde_json::from_str(body).ok()?;
    let o = j.as_object()?;
    let s = |k: &str, max: usize| o.get(k).and_then(Value::as_str).map(|v| clean_text(v, max)).filter(|v| !v.is_empty());
    let thumb = abs_https(o.get("thumbnail_url").and_then(Value::as_str), base);
    Some(OEmbedFacts {
        title: s("title", TITLE),
        author: s("author_name", AUTHOR),
        site: s("provider_name", SITE),
        thumbnail: thumb.map(|url| PageImage { url, width: int_val(o.get("thumbnail_width")), height: int_val(o.get("thumbnail_height")) }),
    })
}

// ── Site icon (favicon) ─────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct IconCandidate {
    pub url: String,
    pub size: Option<u32>,
}

/// The largest edge a `sizes` attribute names ("32x32 16x16" -> 32; "any" -> None).
fn sizes_edge(v: Option<&str>) -> Option<u32> {
    let mut best: Option<u32> = None;
    for m in re!(r"(?i)(\d{1,4})\s*[x\u{d7}]\s*(\d{1,4})").captures_iter(v?) {
        let n = m[1].parse::<u32>().unwrap_or(0).max(m[2].parse::<u32>().unwrap_or(0));
        if n > 0 && best.is_none_or(|b| n > b) {
            best = Some(n);
        }
    }
    best
}

/// What a card wants: about 64-96 px (drawn at 16-32 px, 2x for HiDPI). Lower = better.
fn icon_rank(c: &IconCandidate) -> f64 {
    let Some(s) = c.size else { return 3.0 }; // unknown: after every sensible known size
    let s = s as f64;
    if (48.0..=256.0).contains(&s) {
        (s - 96.0).abs() / 1000.0
    } else if s > 256.0 {
        2.0 + s / 100000.0
    } else {
        1.0 + (64.0 - s.min(63.0)) / 100.0
    }
}

/// `https://<host>/favicon.ico` for a page, or None.
pub fn default_favicon_url(page_url: &str) -> Option<String> {
    let u = url::Url::parse(page_url).ok()?;
    (u.scheme() == "https" && u.port().is_none()).then(|| format!("https://{}/favicon.ico", u.host_str().unwrap_or("")))
}

/// The page's own icons, best first, then `/favicon.ico` at the page's origin: `<link rel="icon" |
/// "shortcut icon" | "alternate icon" | "apple-touch-icon" | "apple-touch-icon-precomposed">`, https only
/// (relative ones resolved). SVG icons are skipped (never decoded: the re-encode needs pixels, and an SVG
/// is a document). `mask-icon` (a one-colour SVG) is not an icon for this.
pub fn icon_candidates(html: &str, page_url: &str) -> Vec<IconCandidate> {
    let mut out: Vec<IconCandidate> = Vec::new();
    for l in link_tags(html) {
        let rel = attr(&l, "rel").unwrap_or("").to_ascii_lowercase();
        let rels: Vec<&str> = rel.split_whitespace().collect();
        let touch = rels.contains(&"apple-touch-icon") || rels.contains(&"apple-touch-icon-precomposed");
        if !touch && !rels.contains(&"icon") {
            continue;
        }
        if attr(&l, "type").unwrap_or("").to_ascii_lowercase().contains("svg") {
            continue;
        }
        let Some(url) = abs_https(attr(&l, "href"), page_url) else { continue };
        if out.iter().any(|c| c.url == url) {
            continue;
        }
        let Ok(parsed) = url::Url::parse(&url) else { continue };
        if re!(r"(?i)\.svgz?$").is_match(parsed.path()) {
            continue;
        }
        // An apple-touch-icon without sizes is 180 px by Apple's convention.
        out.push(IconCandidate { url, size: sizes_edge(attr(&l, "sizes")).or(touch.then_some(180)) });
        if out.len() >= 12 {
            break;
        }
    }
    out.sort_by(|a, b| icon_rank(a).partial_cmp(&icon_rank(b)).unwrap_or(std::cmp::Ordering::Equal));
    if let Some(fb) = default_favicon_url(page_url) {
        if !out.iter().any(|c| c.url == fb) {
            out.push(IconCandidate { url: fb, size: None });
        }
    }
    out
}

// ── Bot walls ───────────────────────────────────────────────────────────────

/// Titles of challenge / block pages ("Just a moment...").
pub fn challenge_title(title: &str) -> bool {
    re!(r"(?i)^(?:just a moment\.*|attention required!?.*|access denied\.?|robot check|are you a (?:human|robot)\??|security check|verify(?:ing)? (?:you are|that you are) (?:a )?human.*|please wait\.*|one more step|captcha.*|error page.*|sorry! something went wrong!?|you've been blocked.*|blocked|request rejected)$").is_match(title.trim())
}

/// A bot challenge / block page instead of the page itself (AWS WAF, Cloudflare, DataDome, PerimeterX,
/// Amazon's captcha, Reddit's network block). Its title ("Just a moment...") must never become a card's title.
pub fn is_bot_wall(html: &str, meta: &PageMeta) -> bool {
    if meta.title.as_deref().is_some_and(challenge_title) {
        return true;
    }
    // A real page with real metadata is not a wall even if it loads a captcha script somewhere.
    if meta.image.is_some() || meta.description.is_some() {
        return false;
    }
    let head: String = html.chars().take(200_000).collect();
    re!(r"(?i)awsWafIntegration|challenge-platform|cf-chl-|_cf_chl_opt|captcha-delivery\.com|px-captcha|validateCaptcha|automated access to Amazon data|blocked by network security").is_match(&head)
}

// ── Pictures that live in the body ─────────────────────────────────────────

/// An Amazon product page (its head has no og:image; the product photo is in the body).
pub fn is_amazon_product_page(page_url: &str) -> bool {
    let Ok(u) = url::Url::parse(page_url) else { return false };
    re!(r"(?i)^(?:www\.|smile\.)?amazon\.(?:com|ca|co\.uk|de|fr|it|es|nl|se|pl|com\.be|com\.mx|com\.br|com\.au|co\.jp|in|sg|ae|sa|com\.tr|eg)$").is_match(u.host_str().unwrap_or(""))
        && re!(r"/(?:dp|gp/product|gp/aw/d)/[A-Z0-9]{10}(?:[/?]|$)").is_match(u.path())
}

/// Where to stop reading a page whose picture lives in the body (None: stop at `</head>`).
pub fn body_picture_stop(page_url: &str) -> Option<&'static regex::Regex> {
    is_amazon_product_page(page_url).then(|| re!(r#"data-old-hires="[^"]{8,}""#))
}

/// A Google Drive file viewer page (drive.google.com/file/d/<id>/...).
pub fn is_drive_file_page(page_url: &str) -> bool {
    let Ok(u) = url::Url::parse(page_url) else { return false };
    u.host_str() == Some("drive.google.com") && re!(r"^/file/d/[\w-]{10,}(?:/|$)").is_match(u.path())
}

/// Google Drive's own first-page picture of a file: the viewer preloads it in the head as
/// `<link id="texmex-thumb" rel="preload" as="image" href="https://drive.google.com/drive-viewer/...">`.
/// Only that exact tag, only on Drive's own host and path.
pub fn drive_picture(html: &str, page_url: &str) -> Option<PageImage> {
    if !is_drive_file_page(page_url) {
        return None;
    }
    let l = link_tags(html).into_iter().find(|l| {
        attr(l, "id") == Some("texmex-thumb") && attr(l, "rel").unwrap_or("").eq_ignore_ascii_case("preload") && attr(l, "as").unwrap_or("").eq_ignore_ascii_case("image")
    })?;
    let url = abs_https(attr(&l, "href"), page_url)?;
    let u = url::Url::parse(&url).ok()?;
    (u.host_str() == Some("drive.google.com") && u.path().starts_with("/drive-viewer/")).then(|| PageImage { url, ..Default::default() })
}

/// A page's picture from its body when its head names none: an Amazon product photo (`data-old-hires` /
/// `"hiRes"` on Amazon's own image hosts), Google Drive's first-page picture, else a
/// `<link rel="image_src">` (an old, still common convention).
pub fn body_picture(html: &str, page_url: &str) -> Option<PageImage> {
    if let Some(d) = drive_picture(html, page_url) {
        return Some(d);
    }
    if is_amazon_product_page(page_url) {
        let raw = re!(r#"data-old-hires="([^"]{8,2048})""#).captures(html).map(|c| c[1].to_owned()).or_else(|| re!(r#""hiRes":"(https:[^"]{8,2048})""#).captures(html).map(|c| c[1].to_owned()));
        if let Some(url) = abs_https(raw.map(|r| decode_entities(&r)).as_deref(), page_url) {
            if let Ok(u) = url::Url::parse(&url) {
                if re!(r"(?i)^(?:m\.media-amazon\.com|images-na\.ssl-images-amazon\.com|images-eu\.ssl-images-amazon\.com|images-fe\.ssl-images-amazon\.com)$").is_match(u.host_str().unwrap_or("")) {
                    return Some(PageImage { url, ..Default::default() });
                }
            }
        }
    }
    let l = link_tags(html).into_iter().find(|l| attr(l, "rel").unwrap_or("").to_ascii_lowercase().split_whitespace().any(|r| r == "image_src"))?;
    abs_https(attr(&l, "href"), page_url).map(|url| PageImage { url, ..Default::default() })
}

#[cfg(test)]
mod tests {
    use super::super::clip_links::ClipProvider;
    use super::super::clip_page::parse_clip_page;
    use super::super::fx::{clip, unfurl};
    use super::super::providers::medal_facts;
    use super::*;

    fn img(url: &str, w: Option<u32>, h: Option<u32>) -> PageImage {
        PageImage { url: url.into(), width: w, height: h }
    }

    #[test]
    fn news_article_ars() {
        let url = "https://arstechnica.com/reviews/2026/11/review-the-asus-proart-p16-offers-a-glimpse-of-a-future-powered-by-local-ai/";
        let m = parse_page_meta(unfurl!("ars-article.html"), url);
        assert_eq!(m.title.as_deref(), Some("Review: The Asus ProArt P16 offers a glimpse of a future powered by local AI"));
        assert_eq!(m.description.as_deref(), Some("The new Asus ProArt laptop costs up to $7,000, but it can run a gaggle of local AI agents."));
        assert_eq!(m.site.as_deref(), Some("Ars Technica"));
        assert_eq!(m.image, Some(img("https://cdn.arstechnica.net/wp-content/uploads/2026/11/Asus-P16-3-1152x648.jpg", Some(1152), Some(648))));
        assert!(m.large_image);
        assert_eq!(m.kind.as_deref(), Some("article"));
        assert!(m.author.is_some());
    }

    #[test]
    fn news_article_bbc() {
        let m = parse_page_meta(unfurl!("bbc-article.html"), "https://www.bbc.com/news/articles/cr894gjz0j0yo");
        assert_eq!(m.title.as_deref(), Some("Russian warship hit by Ukrainian drones in Libya, Zelensky says"));
        assert!(m.description.unwrap().contains("\"escalation of tensions in the region\""));
        assert_eq!(m.color.as_deref(), Some("#ffffff"));
        assert_eq!(m.site.as_deref(), Some("BBC News"));
        assert_eq!(m.author.as_deref(), Some("Hafsa Khalil | Joe Inwood"));
        assert!(m.image.unwrap().url.starts_with("https://ichef.bbci.co.uk/news/1024/"));
        assert_eq!(m.duration_s, Some(87.0));
    }

    #[test]
    fn github_pages_wiki_and_bare() {
        let m = parse_page_meta(unfurl!("gh-repo.html"), "https://github.com/electron/electron");
        assert_eq!(m.site.as_deref(), Some("GitHub"));
        assert_eq!(m.color.as_deref(), Some("#1e2327"));
        let i = m.image.unwrap();
        assert_eq!((i.width, i.height), (Some(1200), Some(600)));
        assert!(m.large_image);
        let u = parse_page_meta(unfurl!("gh-user.html"), "https://github.com/torvalds");
        assert_eq!(u.title.as_deref(), Some("torvalds - Overview"));
        assert!(u.image.unwrap().url.starts_with("https://avatars.githubusercontent.com/"));
        assert!(!u.large_image);
        let w = parse_page_meta(unfurl!("wiki-noimage.html"), "https://en.wikipedia.org/wiki/Tick_(software)");
        assert_eq!(w.title.as_deref(), Some("Tick (software) - Wikipedia"));
        assert!(w.image.is_none());
        let e = parse_page_meta(unfurl!("example-bare.html"), "https://example.com/");
        assert_eq!(e.title.as_deref(), Some("Example Domain"));
        assert!(e.image.is_none() && e.site.is_none());
    }

    #[test]
    fn medal_clip_page() {
        let html = clip!("medal-clip.html");
        let url = "https://medal.tv/games/valorant/clips/nYiYMMGqugp5N9XWt";
        let m = parse_page_meta(html, url);
        assert_eq!(m.duration_s, Some(24.15));
        assert_eq!(m.author.as_deref(), Some("TofuFPS"));
        assert!(m.image.as_ref().unwrap().url.starts_with("https://cdn.medal.tv/ugcc/content-thumbnail/"));
        assert_eq!(m.oembed_url.as_deref(), Some("https://medal.tv/api/oembed?url=https://medal.tv/games/valorant/clips/nYiYMMGqugp5N9XWt"));
        let f = medal_facts(m.title.as_deref(), url);
        assert_eq!((f.title.as_deref(), f.game.as_deref()), (Some("wyw my sweetie // Clips in my Discord"), Some("Valorant")));
        assert!(parse_clip_page(html, ClipProvider::Medal).unwrap().url.starts_with("https://cdn.medal.tv/mediac/"));
    }

    #[test]
    fn hostile_input_is_plain_text_and_bounded() {
        let html = format!(
            "<meta property=\"og:title\" content=\"&lt;img src=x onerror=alert(1)&gt;\u{202E}gnp.exe\u{7} title\"><meta property=\"og:description\" content=\"{}\"><meta name=\"theme-color\" content=\"red; background:url(https://evil.example)\">",
            "d".repeat(2000)
        );
        let m = parse_page_meta(&html, "https://a.example/");
        assert_eq!(m.title.as_deref(), Some("<img src=x onerror=alert(1)>gnp.exe title"));
        assert_eq!(m.description.unwrap().chars().count(), 350);
        assert!(m.color.is_none());
    }

    #[test]
    fn image_urls_resolve_against_the_page_and_unsafe_ones_are_refused() {
        assert_eq!(parse_page_meta(r#"<meta property="og:image" content="/img/a.png">"#, "https://a.example/p/q").image.unwrap().url, "https://a.example/img/a.png");
        for bad in ["http://a.example/a.png", "data:image/png;base64,AAAA", "https://u:p@a.example/a.png", "https://a.example:8443/a.png", "javascript:alert(1)"] {
            assert!(parse_page_meta(&format!(r#"<meta property="og:image" content="{bad}">"#), "https://a.example/").image.is_none(), "{bad}");
        }
    }

    #[test]
    fn a_url_valued_author_is_not_an_author() {
        assert!(parse_page_meta(r#"<meta name="author" content="https://facebook.com/someone">"#, "https://a.example/").author.is_none());
    }

    #[test]
    fn broken_json_ld_and_absurd_nesting_do_not_panic() {
        let deep = format!("{}{}", "[".repeat(5000), "]".repeat(5000));
        let _ = parse_page_meta(&format!("<script type=\"application/ld+json\">{{oops</script><script type=\"application/ld+json\">{deep}</script>"), "https://a.example/");
    }

    #[test]
    fn helpers() {
        assert_eq!(iso_duration_seconds("PT0H0M24.15S"), Some(24.15));
        assert_eq!(iso_duration_seconds("PT1M27S"), Some(87.0));
        assert_eq!(iso_duration_seconds("PT2H"), Some(7200.0));
        for bad in ["", "P", "PT", "24", "PT-5S", "P2D"] {
            assert_eq!(iso_duration_seconds(bad), None, "{bad}");
        }
        assert_eq!(normalize_theme_color(Some("#ABC")).as_deref(), Some("#aabbcc"));
        assert_eq!(normalize_theme_color(Some(" #1E2327 ")).as_deref(), Some("#1e2327"));
        for bad in ["red", "rgb(1,2,3)", "#12345", "#1234567"] {
            assert_eq!(normalize_theme_color(Some(bad)), None, "{bad}");
        }
        assert_eq!(normalize_theme_color(None), None);
    }

    #[test]
    fn oembed_json() {
        let yt = parse_oembed_json(unfurl!("youtube-oembed.json"), "https://www.youtube.com/oembed").unwrap();
        assert_eq!((yt.title.as_deref(), yt.author.as_deref(), yt.site.as_deref()), (Some("Me at the zoo"), Some("jawed"), Some("YouTube")));
        assert_eq!(yt.thumbnail, Some(img("https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg", Some(480), Some(360))));
        assert_eq!(parse_oembed_json(unfurl!("medal-oembed.json"), "https://medal.tv/api/oembed").unwrap().title.as_deref(), Some("wyw my sweetie // Clips in my Discord"));
        assert!(parse_oembed_json("[1,2]", "https://a.example/").is_none());
        assert!(parse_oembed_json("nope", "https://a.example/").is_none());
    }

    // ═══ Page heads saved LIVE on 2026-11-23 (parse-page.live.test.ts) ═══════════

    struct Live {
        meta: PageMeta,
        wall: bool,
        icons: Vec<String>,
    }
    fn live(html: &'static str, url: &str) -> Live {
        let mut meta = parse_page_meta(html, url);
        if meta.image.is_none() {
            meta.image = body_picture(html, url);
        }
        Live { wall: is_bot_wall(html, &meta), icons: icon_candidates(html, url).into_iter().map(|c| c.url).collect(), meta }
    }

    #[test]
    fn real_pages_give_a_real_card() {
        let p = live(unfurl!("live/amazon-home.html"), "https://www.amazon.com/");
        assert!(!p.wall);
        assert_eq!(p.meta.title.as_deref(), Some("Amazon.com. Spend less. Smile more."));
        assert!(p.meta.description.as_deref().unwrap().starts_with("Free shipping on millions of items"));
        assert!(p.meta.image.as_ref().unwrap().url.starts_with("https://m.media-amazon.com/images/"));
        assert_eq!(p.icons, ["https://www.amazon.com/favicon.ico"]);

        // An Amazon product page: no og:image in the head, the product photo from the body.
        let url = "https://www.amazon.com/dp/B0D1XD1ZV3";
        assert!(body_picture_stop(url).is_some() && body_picture_stop("https://www.amazon.com/").is_none());
        let p = live(unfurl!("live/amazon-product.html"), url);
        assert!(!p.wall);
        assert!(p.meta.title.as_deref().unwrap().starts_with("Amazon.com: Apple AirPods Pro 2"));
        assert_eq!(p.meta.image.as_ref().unwrap().url, "https://m.media-amazon.com/images/I/61SUj2aKoEL._AC_SL1500_.jpg");
        // Positive control: a lookalike host is not Amazon and gets no body picture.
        assert!(body_picture(unfurl!("live/amazon-product.html"), "https://www.amazon.com.evil.example/dp/B0D1XD1ZV3").is_none());

        // nytimes.com: title, site, picture; the SVG icon skipped, the PNG / ICO ones kept.
        let p = live(unfurl!("live/nytimes-home.html"), "https://www.nytimes.com/");
        assert!(!p.wall);
        assert_eq!((p.meta.site.as_deref(), p.meta.title.as_deref()), (Some("The New York Times"), Some("The New York Times - Breaking News, US News, World News and Videos")));
        assert!(p.meta.image.as_ref().unwrap().url.starts_with("https://"));
        assert!(!p.icons.iter().any(|u| u.ends_with(".svg")));
        assert!(re!(r"^https://static01\.nyt\.com/.*\.png$").is_match(&p.icons[0]), "a 114 px touch icon: the closest to ~96 px: {:?}", p.icons);
        assert!(p.icons.contains(&"https://static01.nyt.com/vi-assets/static-assets/assets/favicon-NXM0N6-N.ico".to_owned()));

        // wikipedia, github, bbc: titles, pictures and the best icon first.
        let w = live(unfurl!("live/wikipedia-cat.html"), "https://en.wikipedia.org/wiki/Cat");
        assert_eq!(w.meta.title.as_deref(), Some("Cat - Wikipedia"));
        assert!(w.meta.image.as_ref().unwrap().url.starts_with("https://upload.wikimedia.org/"));
        assert_eq!(w.icons[0], "https://en.wikipedia.org/static/apple-touch/wikipedia.png");
        assert!(w.icons.contains(&"https://en.wikipedia.org/static/favicon/wikipedia.ico".to_owned()));
        let g = live(unfurl!("live/github-repo-wa.html"), "https://github.com/electron/electron");
        assert!(g.meta.title.as_deref().unwrap().contains("electron/electron"));
        assert_eq!(g.icons[0], "https://github.githubassets.com/favicons/favicon.png", "the svg one is skipped");
        assert!(!g.icons.iter().any(|u| u.ends_with(".svg")));
        let b = live(unfurl!("live/bbc-news.html"), "https://www.bbc.com/news");
        assert!(b.meta.title.as_deref().unwrap().starts_with("BBC News"));
        assert!(b.icons[0].ends_with("apple-touch-icon.png"), "180 px");
        assert!(b.icons[1].ends_with("favicon-32x32.png"));
        assert!(b.icons.iter().position(|u| u.contains("favicon-16x16")).unwrap() > 1);

        // The Reddit post page (preview UA): og:title and the share picture of the post.
        let p = live(unfurl!("live/reddit-post-page.html"), "https://www.reddit.com/r/aww/comments/1y332n4/my_new_cat_discovered_the_christmas_tree/");
        assert!(!p.wall);
        assert_eq!(p.meta.title.as_deref(), Some("From the aww community on Reddit: My new cat discovered the Christmas Tree"));
        assert_eq!(p.meta.image.as_ref().unwrap().url, "https://share.redd.it/preview/post/1y332n4");

        // A site with no icon and no metadata (example.com): its title, and only /favicon.ico to try.
        let p = live(unfurl!("live/example-nofavicon.html"), "https://example.com/");
        assert!(!p.wall && p.meta.image.is_none());
        assert_eq!(p.meta.title.as_deref(), Some("Example Domain"));
        assert_eq!(p.icons, ["https://example.com/favicon.ico"]);

        // A missing Google Doc (404): parsed fine, the status decides (unfurl readPage).
        let p = live(unfurl!("live/gdocs-missing.html"), "https://docs.google.com/document/d/x/edit");
        assert_eq!(p.icons[0], "https://docs.google.com/favicon.ico", "protocol-relative resolved to https");
    }

    #[test]
    fn google_docs_and_drive_pictures() {
        let p = live(unfurl!("live/gdocs-public.html"), "https://docs.google.com/document/d/1MPjVwL-oB8RT476yEPP47JEVqk6iVty5WpylrqsGESg/edit");
        assert!(!p.wall);
        assert_eq!(p.meta.title.as_deref(), Some("(SAMPLE DOCUMENT) - How To Download Google Docs"));
        let i = p.meta.image.as_ref().unwrap();
        assert_eq!((i.width, i.height), (Some(1200), Some(630)));
        assert!(i.url.starts_with("https://lh7-us.googleusercontent.com/docs/"));

        // A public Drive FILE page has no og:image: the viewer's own preloaded first-page picture is used.
        let url = "https://drive.google.com/file/d/1jWdfwVurLfpG71aOVsTOQQn6aV3lu7ya/view";
        let html = unfurl!("live/gdrive-docx.html");
        assert!(parse_page_meta(html, url).image.is_none(), "the root cause of \"Google Drive gets no preview\"");
        let p = live(html, url);
        assert!(!p.wall);
        assert_eq!(p.meta.title.as_deref(), Some("2021R_Updated curriculum and syllabus_04-04-2025.docx"));
        assert!(p.meta.image.as_ref().unwrap().url.starts_with("https://drive.google.com/drive-viewer/AKGpih"));
        // Positive controls: the same tag on another host or path is not Drive's picture.
        assert!(drive_picture(html, "https://drive.google.com.evil.example/file/d/1jWdfwVurLfpG71aOVsTOQQn6aV3lu7ya/view").is_none());
        assert!(drive_picture(html, "https://drive.google.com/drive/folders/1jWdfwVurLfpG71aOVsTOQQn6aV3lu7ya").is_none());
        assert!(drive_picture(&html.replace("https://drive.google.com/drive-viewer/", "https://evil.example/drive-viewer/"), url).is_none());
        // A Drive file it cannot preview (.zip) has no picture at all: the snapshot step takes over.
        let p = live(unfurl!("live/gdrive-zip.html"), "https://drive.google.com/file/d/18nRGlpZpYuUNVWsQ8v26Hvnqs-MHMcB8/view");
        assert_eq!(p.meta.title.as_deref(), Some("image.zip"));
        assert!(p.meta.image.is_none());
        // A PRIVATE Google Doc answers 401 with a sign-in shell (no title, no picture): never a page card.
        let p = live(unfurl!("live/gdocs-private.html"), "https://docs.google.com/document/d/16fWhE5jynZrw2nzDVrDq0TCnqo9vvt6_Ec2ni_gRKu0/edit");
        assert!(p.meta.title.is_none() && p.meta.image.is_none());
    }

    #[test]
    fn bot_walls_are_never_a_card_and_real_pages_are_not_walls() {
        for (html, url) in [
            (unfurl!("live/amazon-home-waf.html"), "https://www.amazon.com/"),
            (unfurl!("live/amazon-product-captcha.html"), "https://www.amazon.com/dp/B0D1XD1ZV3"),
            (unfurl!("live/stackoverflow-challenge.html"), "https://stackoverflow.com/questions/1"),
        ] {
            assert!(live(html, url).wall, "{url}");
        }
        // Positive control: a wall title on a page WITH real metadata still counts as a wall; a real page
        // with a captcha script somewhere does not.
        let m = |title: Option<&str>, description: Option<&str>| PageMeta { title: title.map(Into::into), description: description.map(Into::into), ..Default::default() };
        assert!(is_bot_wall("<title>Just a moment...</title>", &m(Some("Just a moment..."), None)));
        let script = r#"<script src="https://geo.captcha-delivery.com/x.js"></script>"#;
        assert!(!is_bot_wall(script, &m(Some("Shop"), Some("Real page"))));
        assert!(is_bot_wall(script, &m(Some("Shop"), None)));
    }

    #[test]
    fn tenor_a_gif_with_its_real_shape() {
        let html = unfurl!("live/tenor-gif.html");
        let media = parse_clip_page(html, ClipProvider::Tenor).unwrap();
        assert_eq!((media.width, media.height), (Some(298), Some(498)));
        assert!(re!(r"^https://media\.tenor\.com/.+\.mp4$").is_match(&media.url));
        let meta = parse_page_meta(html, "https://tenor.com/view/x-3162456205570563299");
        let i = meta.image.unwrap();
        assert_eq!((i.width, i.height), (Some(165), Some(276)), "the poster has the same shape");
    }

    #[test]
    fn reddit_post_json_captured_live_from_old_reddit() {
        use super::super::reddit::parse_post_json;
        let f = parse_post_json(unfurl!("live/reddit-live-image.json")).unwrap();
        assert_eq!((f.title.as_deref(), f.sub.as_deref(), f.author.as_deref()), (Some("My new cat discovered the Christmas Tree"), Some("aww"), Some("cubsfan1384")));
        assert!(f.score.unwrap() > 1000);
        assert_eq!(f.images.len(), 1);
        assert!(re!(r"^https://(i|preview)\.redd\.it/").is_match(&f.images[0].url));
        let f = parse_post_json(unfurl!("live/reddit-live-self.json")).unwrap();
        assert_eq!(f.sub.as_deref(), Some("AskReddit"));
        assert!(f.images.is_empty() && f.video.is_none(), "its words, no picture (the page picture is added by the shared fallback)");
        let f = parse_post_json(unfurl!("live/reddit-live-video.json")).unwrap();
        assert!(f.video.unwrap().url.starts_with("https://v.redd.it/"));
        assert_eq!(f.images.len(), 1);
    }

    #[test]
    fn icon_ranking_and_favicon_defaults() {
        assert_eq!(default_favicon_url("https://a.example/x/y?z=1").as_deref(), Some("https://a.example/favicon.ico"));
        assert_eq!(default_favicon_url("https://a.example:8443/"), None);
        assert_eq!(default_favicon_url("http://a.example/"), None);
        let html = r#"<link rel="icon" href="/16.png" sizes="16x16"><link rel="icon" href="/96.png" sizes="96x96"><link rel="apple-touch-icon" href="/touch.png"><link rel="icon" href="/big.png" sizes="512x512"><link rel="icon" href="/x.svg"><link rel="icon" type="image/svg+xml" href="/y"><link rel="mask-icon" href="/m.png"><link rel="icon" href="http://a.example/insecure.png">"#;
        let urls: Vec<String> = icon_candidates(html, "https://a.example/").into_iter().map(|c| c.url).collect();
        assert_eq!(urls, ["https://a.example/96.png", "https://a.example/touch.png", "https://a.example/16.png", "https://a.example/big.png", "https://a.example/favicon.ico"]);
    }
}
