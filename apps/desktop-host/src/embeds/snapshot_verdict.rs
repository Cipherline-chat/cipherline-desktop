//! Is a page snapshot worth showing? (unfurl/snapshot-verdict.ts; pure.)
//!
//! A link preview must never show a login page, a captcha or a bot wall, an error page or a blank screen
//! (owner, 2026-11-23). After the hidden window has loaded the page, `page_snapshot` gathers a few facts
//! about what is on screen (its final URL, title, visible text, a visible password field, captcha frames,
//! challenge markers, how much is drawn) plus the main document's HTTP status and whether the page tried
//! to go to a sign-in host, and measures how uniform the captured pixels are. This decides.
//!
//! Anything but `Ok` sends the designed no-picture card instead (site icon or letter, site name, title):
//! never the screenshot.

use super::parse_page::challenge_title;
use super::text::re;
use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Ok,
    Login,
    BotWall,
    Error,
    Blank,
}

impl Verdict {
    /// The renderer's failure word for a snapshot that was judged not worth showing.
    pub fn reason(self) -> &'static str {
        match self {
            Verdict::Ok => "ok",
            Verdict::Login => "login",
            Verdict::BotWall => "bot-wall",
            Verdict::Error => "error",
            Verdict::Blank => "blank",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct PageFacts {
    /// Where the window ended up (after redirects).
    pub final_url: String,
    pub title: String,
    /// The first ~2000 characters of the page's visible text, whitespace collapsed.
    pub text: String,
    /// Length of all the visible text.
    pub text_length: f64,
    /// A visible `<input type=password>`.
    pub visible_password: bool,
    /// Visible iframes from captcha / challenge providers.
    pub captcha_frames: f64,
    /// Challenge markup in the document (Cloudflare, AWS WAF, DataDome, PerimeterX, Amazon).
    pub challenge_markers: bool,
    /// Visible pictures (img / svg / canvas / video / picture) of a real size.
    pub media: f64,
}

pub struct VerdictInput<'a> {
    pub facts: Option<&'a PageFacts>,
    /// The main document's HTTP status (0 = unknown).
    pub http_status: u16,
    /// The page (or a redirect) tried to go to a sign-in host / path.
    pub login_seen: bool,
    /// Share of the captured pixels in the most common colour (0..1).
    pub uniformity: f64,
}

const LOGIN_HOSTS: &[&str] = &[
    "accounts.google.com", "login.microsoftonline.com", "login.live.com", "login.microsoft.com", "appleid.apple.com", "idmsa.apple.com", "login.yahoo.com", "signin.aws.amazon.com", "auth.atlassian.com", "id.atlassian.com",
    "login.salesforce.com", "sso.godaddy.com", "accounts.spotify.com", "signin.ebay.com", "id.twitch.tv", "login.okta.com",
];

/// A sign-in URL (a login host, or a login path on any host).
pub fn is_login_url(raw: &str) -> bool {
    let Ok(u) = url::Url::parse(raw) else { return false };
    let host = u.host_str().unwrap_or("").to_ascii_lowercase();
    if LOGIN_HOSTS.contains(&host.as_str()) || re!(r"(?i)^(?:login|signin|sign-in|sso|auth|accounts|idp|secure-login)\.").is_match(&host) {
        return true;
    }
    re!(r"(?i)(?:^|/)(?:login|log-in|signin|sign-in|sign_in|logon|ServiceLogin|InteractiveLogin|session/new|users/sign_in|account/login|ap/signin|auth/login|oauth2?/authorize|saml2?|sso)(?:[/.?#]|$)").is_match(u.path())
}

fn bot_text(s: &str) -> bool {
    re!(r"(?i)just a moment\.\.\.|checking (?:your|if the site connection is secure|the site connection)|verify(?:ing)? (?:that )?you are (?:a )?human|are you a robot|unusual traffic from your (?:computer|network)|press (?:&|and) hold|complete the security check|enable javascript and cookies to continue|you have been blocked|you've been blocked|access to this page has been denied|request unsuccessful\. incapsula|pardon our interruption|attention required!? \| cloudflare|performing security verification|ray id: [0-9a-f]{10,}|why have i been blocked|solve the (?:captcha|puzzle)|(?:you(?:'|\x{2019})re|you are|i(?:'|\x{2019})m|i am) not a robot").is_match(s)
}

fn login_title(s: &str) -> bool {
    re!(r"(?i)^(?:sign[ -]?in|log[ -]?in|login|sign[ -]?on|log on)\b|\b(?:sign[ -]?in|log[ -]?in) (?:to|with|[-\x{2013}|:])\b|^(?:google|microsoft|apple) accounts?$|\bsign in - google accounts\b").is_match(s)
}

fn login_text(s: &str) -> bool {
    re!(r"(?i)\b(?:sign in to continue|log in to continue|you need (?:to sign in|permission)|request access|sign in to (?:view|access|open)|you must (?:be )?(?:log(?:ged)? in|sign(?:ed)? in))\b").is_match(s)
}

fn error_title(s: &str) -> bool {
    re!(r"(?i)^(?:4\d\d|5\d\d)\b|\b(?:404|403|410|500|502|503|504)\b.*(?:error|not found|forbidden|unavailable)|\b(?:page|file|site) (?:not found|unavailable|does(?:n't| not) exist)\b|^not found$|^(?:error|forbidden|service unavailable|bad gateway|gateway time-?out|internal server error)\b|^problem loading page$|this site can(?:'|\x{2019})t be reached").is_match(s)
}

/// The verdict for one loaded page. `facts` None (the page could not be read: a hung or crashed
/// renderer) is never shown.
pub fn judge_page(v: &VerdictInput) -> Verdict {
    let Some(f) = v.facts else { return Verdict::Blank };
    if v.login_seen || is_login_url(&f.final_url) {
        return Verdict::Login;
    }
    let title = f.title.trim();
    let text = f.text.as_str();
    if f.challenge_markers || f.captcha_frames > 0.0 || challenge_title(title) || bot_text(title) || (f.text_length < 4000.0 && bot_text(text)) {
        return Verdict::BotWall;
    }
    if v.http_status >= 400 {
        return Verdict::Error;
    }
    if login_title(title) {
        return Verdict::Login;
    }
    // A visible password box on a page that is mostly that box is a login page; a long article with a
    // sign-in widget in its header is not.
    if f.visible_password && f.text_length < 2500.0 {
        return Verdict::Login;
    }
    if f.text_length < 1500.0 && login_text(text) {
        return Verdict::Login;
    }
    if f.text_length < 1500.0 && error_title(title) {
        return Verdict::Error;
    }
    // Blank: nothing to read and nothing drawn, or one flat colour.
    if f.text_length < 25.0 && f.media == 0.0 {
        return Verdict::Blank;
    }
    if v.uniformity >= 0.995 || (v.uniformity >= 0.97 && f.text_length < 25.0) {
        return Verdict::Blank;
    }
    Verdict::Ok
}

/// Share of pixels in the most common colour (each channel quantised to 4 bits), sampled on a grid.
/// `bitmap` is 32-bit pixels (BGRA or RGBA: the channel order does not change the answer). 1 = one flat colour.
pub fn pixel_uniformity(bitmap: &[u8], width: usize, height: usize, step: usize) -> f64 {
    if width == 0 || height == 0 || bitmap.len() < width * height * 4 {
        return 1.0;
    }
    let mut counts: std::collections::HashMap<u32, u32> = std::collections::HashMap::new();
    let mut n = 0u32;
    let mut y = 0;
    while y < height {
        let mut x = 0;
        while x < width {
            let i = (y * width + x) * 4;
            let key = (((bitmap[i] >> 4) as u32) << 8) | (((bitmap[i + 1] >> 4) as u32) << 4) | (bitmap[i + 2] >> 4) as u32;
            *counts.entry(key).or_insert(0) += 1;
            n += 1;
            x += step.max(1);
        }
        y += step.max(1);
    }
    let top = counts.values().copied().max().unwrap_or(0);
    if n == 0 {
        1.0
    } else {
        top as f64 / n as f64
    }
}

/// The facts script, run in the snapshot window after the load. Returns a PageFacts-shaped object;
/// `clean_facts` validates every field before judging. (Electron runs it in an isolated world; WebView2's
/// `ExecuteScript` runs in the page's own world, so a hostile page could lie to it. That can only make the
/// host show or hide ITS OWN screenshot of that page to the sender; nothing else depends on the answer.)
pub const PAGE_FACTS_SCRIPT: &str = r#"(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05; };
  const body = document.body;
  const raw = body ? (body.innerText || '') : '';
  const text = raw.replace(/\s+/g, ' ').trim();
  const frames = [...document.querySelectorAll('iframe')].filter((f) => /recaptcha|hcaptcha|challenges\.cloudflare\.com|turnstile|captcha-delivery|arkoselabs|funcaptcha|geo\.captcha|perimeterx|px-cdn|awswaf/i.test(f.src || '') && vis(f)).length;
  const html = document.documentElement ? document.documentElement.outerHTML.slice(0, 300000) : '';
  const markers = /cf-chl-|_cf_chl_opt|challenge-platform|id="challenge-form"|AwsWafIntegration|captcha-delivery\.com|px-captcha|validateCaptcha|cf-turnstile|g-recaptcha|h-captcha/i.test(html);
  const pw = [...document.querySelectorAll('input[type=password]')].some(vis);
  const media = [...document.querySelectorAll('img, svg, canvas, video, picture')].filter((e) => { const r = e.getBoundingClientRect(); return r.width * r.height >= 2500 && r.top < innerHeight && r.bottom > 0 && vis(e); }).length;
  return { finalUrl: location.href, title: document.title || '', text: text.slice(0, 2000), textLength: text.length, visiblePassword: pw, captchaFrames: frames, challengeMarkers: markers, media };
})()"#;

/// A PageFacts from whatever the script returned (anything malformed: None).
pub fn clean_facts(v: &Value) -> Option<PageFacts> {
    let o = v.as_object()?;
    let s = |k: &str, max: usize| o.get(k).and_then(Value::as_str).map(|x| x.chars().take(max).collect::<String>()).unwrap_or_default();
    let n = |k: &str| o.get(k).and_then(Value::as_f64).filter(|x| x.is_finite() && *x >= 0.0).map_or(0.0, |x| x.min(1e9));
    o.get("finalUrl").and_then(Value::as_str)?;
    Some(PageFacts {
        final_url: s("finalUrl", 4096),
        title: s("title", 500),
        text: s("text", 2000),
        text_length: n("textLength"),
        visible_password: o.get("visiblePassword") == Some(&Value::Bool(true)),
        captcha_frames: n("captchaFrames"),
        challenge_markers: o.get("challengeMarkers") == Some(&Value::Bool(true)),
        media: n("media"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn page() -> PageFacts {
        PageFacts { final_url: "https://news.example/story".into(), title: "A real story".into(), text: "Lorem ipsum ".repeat(300), text_length: 3600.0, media: 4.0, ..Default::default() }
    }
    fn judge(f: Option<&PageFacts>, status: u16, login_seen: bool, uniformity: f64) -> Verdict {
        judge_page(&VerdictInput { facts: f, http_status: status, login_seen, uniformity })
    }
    fn j(f: &PageFacts) -> Verdict {
        judge(Some(f), 200, false, 0.4)
    }

    #[test]
    fn login_urls() {
        for u in [
            "https://accounts.google.com/ServiceLogin?continue=https://docs.google.com/document/d/x/edit",
            "https://accounts.google.com/v3/signin/identifier?dsh=1",
            "https://login.microsoftonline.com/common/oauth2/authorize",
            "https://www.example.com/login",
            "https://www.example.com/users/sign_in",
            "https://example.com/account/login?next=/",
            "https://www.amazon.com/ap/signin?openid=1",
            "https://login.example.org/",
            "https://sso.corp.example/",
        ] {
            assert!(is_login_url(u), "{u}");
        }
        for u in ["https://docs.google.com/document/d/1MPjVwL-oB8RT476yEPP47JEVqk6iVty5WpylrqsGESg/edit", "https://www.bbc.com/news", "https://id.wikipedia.org/wiki/Kucing", "https://blog.example/how-to-fix-login-issues", "https://example.com/", "not a url"] {
            assert!(!is_login_url(u), "{u}");
        }
    }

    #[test]
    fn a_real_page_is_shown() {
        assert_eq!(j(&page()), Verdict::Ok);
    }

    #[test]
    fn login_walls() {
        assert_eq!(judge(Some(&page()), 200, true, 0.4), Verdict::Login);
        assert_eq!(j(&PageFacts { final_url: "https://accounts.google.com/v3/signin/identifier".into(), ..page() }), Verdict::Login);
        assert_eq!(j(&PageFacts { title: "Sign in - Google Accounts".into(), ..page() }), Verdict::Login);
        assert_eq!(j(&PageFacts { title: "Log in to Example".into(), ..page() }), Verdict::Login);
        assert_eq!(j(&PageFacts { title: "Example".into(), visible_password: true, text_length: 400.0, text: "Email Password Forgot?".into(), ..page() }), Verdict::Login);
        assert_eq!(j(&PageFacts { title: "Example Docs".into(), text_length: 300.0, text: "You need permission. Request access, or switch to an account with access.".into(), ..page() }), Verdict::Login);
    }

    #[test]
    fn bot_walls_and_captchas() {
        assert_eq!(j(&PageFacts { title: "Just a moment...".into(), text_length: 120.0, text: "Verifying you are human. This may take a few seconds.".into(), ..page() }), Verdict::BotWall);
        assert_eq!(j(&PageFacts { title: "stackoverflow.com".into(), text_length: 200.0, text: "Performing security verification. This website uses a security service to protect against malicious bots.".into(), ..page() }), Verdict::BotWall);
        assert_eq!(j(&PageFacts { challenge_markers: true, ..page() }), Verdict::BotWall);
        assert_eq!(j(&PageFacts { captcha_frames: 1.0, ..page() }), Verdict::BotWall);
        assert_eq!(j(&PageFacts { title: "Amazon.com".into(), text_length: 300.0, text: "Click the button below to continue shopping. Sorry, we just need to make sure you're not a robot.".into(), ..page() }), Verdict::BotWall);
        assert_eq!(j(&PageFacts { title: "Robot Check".into(), ..page() }), Verdict::BotWall);
        assert_eq!(j(&PageFacts { title: "Access to this page has been denied".into(), text_length: 200.0, text: "Press & Hold to confirm you are a human (and not a bot).".into(), ..page() }), Verdict::BotWall);
    }

    #[test]
    fn error_pages() {
        assert_eq!(judge(Some(&page()), 404, false, 0.4), Verdict::Error);
        assert_eq!(judge(Some(&page()), 503, false, 0.4), Verdict::Error);
        assert_eq!(j(&PageFacts { title: "404 Not Found".into(), text_length: 60.0, text: "Not Found. The requested URL was not found on this server.".into(), ..page() }), Verdict::Error);
        assert_eq!(j(&PageFacts { title: "Page not found | Example".into(), text_length: 300.0, text: "Sorry".into(), ..page() }), Verdict::Error);
    }

    #[test]
    fn blank_pages() {
        assert_eq!(j(&PageFacts { text_length: 0.0, text: String::new(), media: 0.0, ..page() }), Verdict::Blank);
        assert_eq!(judge(Some(&page()), 200, false, 0.999), Verdict::Blank);
        assert_eq!(judge(Some(&PageFacts { text_length: 10.0, text: "Loading\u{2026}".into(), media: 1.0, ..page() }), 200, false, 0.98), Verdict::Blank);
        assert_eq!(judge(None, 200, false, 0.4), Verdict::Blank, "a page that could not be read is never shown");
    }

    /// POSITIVE CONTROLS: real pages that look a little like walls are still shown.
    #[test]
    fn real_pages_that_look_like_walls_are_still_shown() {
        assert_eq!(j(&PageFacts { visible_password: true, text_length: 9000.0, ..page() }), Verdict::Ok, "a long article with a header sign-in box");
        assert_eq!(j(&PageFacts { title: "How to fix a 500 Internal Server Error in Nginx".into(), text_length: 8000.0, ..page() }), Verdict::Ok, "an article ABOUT errors");
        assert_eq!(judge(Some(&PageFacts { title: "Example Domain".into(), text_length: 160.0, text: "Example Domain This domain is for use in documentation examples without needing permission.".into(), media: 0.0, ..page() }), 200, false, 0.96), Verdict::Ok);
        assert_eq!(judge(Some(&PageFacts { text_length: 12.0, text: "Photos".into(), media: 6.0, ..page() }), 200, false, 0.6), Verdict::Ok);
    }

    #[test]
    fn pixel_uniformity_cases() {
        let solid = |w: usize, h: usize, px: [u8; 4]| -> Vec<u8> { (0..w * h).flat_map(|_| px).collect() };
        assert_eq!(pixel_uniformity(&solid(120, 60, [255, 255, 255, 255]), 120, 60, 6), 1.0);
        let mut b = solid(120, 60, [255, 255, 255, 255]);
        for y in 0..60 {
            for x in 60..120 {
                let i = (y * 120 + x) * 4;
                b[i..i + 4].copy_from_slice(&[10, 20, 30, 255]);
            }
        }
        let u = pixel_uniformity(&b, 120, 60, 6);
        assert!(u > 0.4 && u < 0.6, "{u}");
        assert_eq!(pixel_uniformity(&[0u8; 10], 120, 60, 6), 1.0);
    }

    #[test]
    fn clean_facts_keeps_well_typed_fields_and_drops_junk() {
        let f = clean_facts(&json!({ "finalUrl": "https://a.example/", "title": "x".repeat(900), "text": "y", "textLength": 5, "visiblePassword": "yes", "captchaFrames": -3, "challengeMarkers": 1, "media": 1e30 })).unwrap();
        assert_eq!(f, PageFacts { final_url: "https://a.example/".into(), title: "x".repeat(500), text: "y".into(), text_length: 5.0, visible_password: false, captcha_frames: 0.0, challenge_markers: false, media: 1e9 });
        assert!(clean_facts(&Value::Null).is_none());
        assert!(clean_facts(&json!({ "title": "no url" })).is_none());
    }
}
