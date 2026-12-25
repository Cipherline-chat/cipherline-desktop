//! The web slot without its window (contract 9.7): what a navigation, an answer, a press or a timer means, and what the
//! renderer is told. The same decisions as `apps/desktop/electron/miniapps/web/slot.ts`; the events have the same shape.
//! No WebView2, no Tauri, no clock of its own: the window half (`web_win.rs`, and the phones' views) asks before it acts.
use super::web_policy::{account_kind, host_ok, nav_decision, presented_url, shows_others, site_for, web_url, within_ok, Followed, Input, Links, Nav, NavKind, Refused, SiteRule, ANSWER_MS, HIDDEN_MS, MEMORY_BYTES, PRESS_MS, SITES, ZOOM_MAX, ZOOM_MIN};
use serde_json::{json, Map, Value};
use std::sync::OnceLock;

/// The page scripts and headers every host shares (generated from Electron's `page-scripts.ts`).
pub struct PageText {
    pub harden: String,
    pub guard_full: String,
    pub guard_scroll: String,
    pub guard_view: String,
    pub facts: String,
    pub css: String,
    pub sandbox: String,
    pub permissions_policy: String,
    pub blink_off: String,
}

impl PageText {
    pub fn guard(&self, i: Input) -> &str {
        match i {
            Input::Full => &self.guard_full,
            Input::Scroll => &self.guard_scroll,
            Input::View => &self.guard_view,
        }
    }
}

pub fn page_text() -> &'static PageText {
    static T: OnceLock<PageText> = OnceLock::new();
    T.get_or_init(|| {
        let v: Value = serde_json::from_str(include_str!("web-page.json")).expect("web-page.json");
        let s = |x: &Value| x.as_str().expect("web-page.json: text").to_owned();
        PageText { harden: s(&v["harden"]), guard_full: s(&v["guard"]["full"]), guard_scroll: s(&v["guard"]["scroll"]), guard_view: s(&v["guard"]["view"]), facts: s(&v["facts"]), css: s(&v["css"]), sandbox: s(&v["sandbox"]), permissions_policy: s(&v["permissions_policy"]), blink_off: s(&v["blink_off"]) }
    })
}

#[derive(Clone, Debug, PartialEq)]
pub struct Open {
    pub slot: String,
    pub url: String,
    pub sites: Vec<SiteRule>,
    pub links: Links,
    pub within: Option<String>,
    pub input: Input,
    pub sound: bool,
    pub zoom: f64,
    pub mobile: bool,
    pub dark: bool,
    /// Where on the page to begin, percent of its height.
    pub start: Option<f64>,
    /// A new throw-away profile even when this slot is open already.
    pub fresh: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Change {
    pub input: Option<Input>,
    pub sound: Option<bool>,
    pub zoom: Option<f64>,
    pub dark: Option<bool>,
    pub sites: Option<Vec<SiteRule>>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
}

// ── what the renderer may ask for; every argument is checked here again ──

type R<T> = Result<T, &'static str>;

fn flag(v: &Value, w: &'static str) -> R<bool> {
    v.as_bool().ok_or(w)
}
fn num(v: &Value, lo: f64, hi: f64, w: &'static str) -> R<f64> {
    v.as_f64().filter(|n| n.is_finite() && *n >= lo && *n <= hi).ok_or(w)
}
fn input_arg(v: &Value) -> R<Input> {
    match v.as_str() {
        Some("full") => Ok(Input::Full),
        Some("scroll") => Ok(Input::Scroll),
        Some("view") => Ok(Input::View),
        _ => Err("input"),
    }
}
pub fn slot_arg(v: &Value) -> R<String> {
    v["slot"].as_str().filter(|s| (1..=64).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')).map(str::to_owned).ok_or("slot")
}
pub fn sites_arg(v: &Value) -> R<Vec<SiteRule>> {
    let a = v.as_array().filter(|a| a.len() <= SITES).ok_or("sites")?;
    a.iter().map(|s| Ok(SiteRule { host: s["host"].as_str().filter(|h| host_ok(h)).ok_or("sites")?.to_owned(), subdomains: flag(&s["subdomains"], "sites")? })).collect()
}
pub fn open_arg(v: &Value) -> R<Open> {
    let url = v["url"].as_str().filter(|u| web_url(u).is_some()).ok_or("url")?;
    let within = match &v["within"] {
        Value::Null => None,
        w => Some(w.as_str().filter(|w| within_ok(w)).ok_or("within")?.to_owned()),
    };
    Ok(Open {
        slot: slot_arg(v)?,
        url: url.to_owned(),
        sites: sites_arg(&v["sites"])?,
        links: match v["links"].as_str() {
            Some("page") => Links::Page,
            Some("site") => Links::Site,
            Some("listed") => Links::Listed,
            _ => return Err("links"),
        },
        within,
        input: input_arg(&v["input"])?,
        sound: flag(&v["sound"], "sound")?,
        zoom: num(&v["zoom"], ZOOM_MIN, ZOOM_MAX, "zoom")?,
        mobile: match v["layout"].as_str() {
            Some("desktop") => false,
            Some("mobile") => true,
            _ => return Err("layout"),
        },
        dark: flag(&v["dark"], "dark")?,
        start: if v["start"].is_null() { None } else { Some(num(&v["start"], 0.0, 100.0, "start")?) },
        fresh: v["fresh"] == true,
    })
}
pub fn change_arg(v: &Value) -> R<Change> {
    let some = |k: &str| Some(&v[k]).filter(|x| !x.is_null());
    Ok(Change {
        input: some("input").map(input_arg).transpose()?,
        sound: some("sound").map(|x| flag(x, "sound")).transpose()?,
        zoom: some("zoom").map(|x| num(x, ZOOM_MIN, ZOOM_MAX, "zoom")).transpose()?,
        dark: some("dark").map(|x| flag(x, "dark")).transpose()?,
        sites: some("sites").map(sites_arg).transpose()?,
    })
}
pub fn rect_arg(v: &Value) -> R<Option<Rect>> {
    if v.is_null() {
        return Ok(None);
    }
    let r = Rect { x: num(&v["x"], -20_000.0, 20_000.0, "rect")?, y: num(&v["y"], -20_000.0, 20_000.0, "rect")?, width: num(&v["width"], 0.0, 20_000.0, "rect")?, height: num(&v["height"], 0.0, 20_000.0, "rect")?, radius: if v["radius"].is_null() { 0.0 } else { num(&v["radius"], 0.0, 64.0, "rect")? } };
    Ok(Some(r).filter(|r| r.width >= 1.0 && r.height >= 1.0))
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Go {
    Back,
    Forward,
    Reload,
    Start,
}
pub fn go_arg(v: &Value) -> R<Go> {
    match v["to"].as_str() {
        Some("back") => Ok(Go::Back),
        Some("forward") => Ok(Go::Forward),
        Some("reload") => Ok(Go::Reload),
        Some("start") => Ok(Go::Start),
        _ => Err("to"),
    }
}

// ── small things the hosts share ──

/// The browser name a website is told: a plain Chrome, never ours.
pub fn user_agent(chrome_major: u32, mobile: bool) -> String {
    let (os, m) = if mobile { ("Linux; Android 10; K", "Mobile ") } else { ("Windows NT 10.0; Win64; x64", "") };
    format!("Mozilla/5.0 ({os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{chrome_major}.0.0.0 {m}Safari/537.36")
}

/// Does a `Rating` header or a page say about itself that it is adult (RTA and the older words)?
pub fn rating_is_adult(v: &str) -> bool {
    let low = v.to_lowercase();
    low.contains("rta-5042-1996-1400-1577-rta") || low.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| w == "adult")
}

/// The headers a document is given instead of its own: a sandbox, no plug-ins, no device features; or None when the page
/// labels itself adult.
pub fn document_headers(headers: &[(String, String)]) -> Option<Vec<(String, String)>> {
    let t = page_text();
    let mut out = Vec::with_capacity(headers.len() + 3);
    for (k, v) in headers {
        match k.to_ascii_lowercase().as_str() {
            "rating" if rating_is_adult(v) => return None,
            "permissions-policy" | "feature-policy" | "origin-trial" | "report-to" | "reporting-endpoints" | "nel" => {}
            _ => out.push((k.clone(), v.clone())),
        }
    }
    out.push(("Content-Security-Policy".into(), t.sandbox.clone()));
    out.push(("Content-Security-Policy".into(), "object-src 'none'".into()));
    out.push(("Permissions-Policy".into(), t.permissions_policy.clone()));
    Some(out)
}

/// A key the page wants, as Windows names it. `control`, `alt`, `shift`, `meta` are held.
#[derive(Clone, Copy, Debug, Default)]
pub struct Key {
    pub vk: u32,
    pub control: bool,
    pub alt: bool,
    pub shift: bool,
    pub meta: bool,
}

/// May a key that is a shortcut (a modifier is held, or it types nothing) reach the page? Letters are the guard script's business.
pub fn shortcut_allowed(mode: Input, k: Key) -> bool {
    const TAB: u32 = 0x09;
    const INSERT: u32 = 0x2D;
    let moves = (0x21..=0x28).contains(&k.vk) || k.vk == 0x20; // page up/down, end, home, arrows, space
    match mode {
        Input::View => false,
        Input::Scroll => moves && !k.control && !k.alt && !k.meta,
        Input::Full => {
            if k.meta || (k.alt && !k.control) {
                return false;
            }
            if k.control && k.alt {
                return true; // AltGr types letters on many keyboards
            }
            if k.control {
                // copy, select all, cut, undo, redo, and moving by words; not paste, print, save, find, reload
                return matches!(k.vk, 0x41 | 0x43 | 0x58 | 0x59 | 0x5A | 0x08 | 0x2E) || (0x23..=0x28).contains(&k.vk);
            }
            if k.shift && k.vk == INSERT {
                return false; // paste
            }
            // function keys, browser and media keys, print screen, the menu key
            !((0x70..=0x87).contains(&k.vk) || (0xA6..=0xB7).contains(&k.vk) || matches!(k.vk, 0x2C | 0x5D | 0x2A | 0x2F)) || k.vk == TAB
        }
    }
}

// ── the slot ──

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Loading,
    Ready,
    Stopped,
    Closed,
}

/// What the window half must do with a navigation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Verdict {
    Allow,
    /// Ask again for this https address instead.
    Upgrade(String),
    Refuse,
}

/// What is on screen now, as the window half sees it.
#[derive(Clone, Debug, Default)]
pub struct Seen {
    pub url: String,
    pub can_back: bool,
    pub can_forward: bool,
}

pub struct Slot {
    pub opt: Open,
    pub seen: Seen,
    state: State,
    /// A load the host itself started is on its way; its redirects are judged as `Open`.
    opening: bool,
    ever_ready: bool,
    /// The navigation under way comes from a form (its address holds what was typed).
    form: bool,
    press: Option<u64>,
    /// How long after the last real press the navigation under way began. A slow website answers much later.
    press_age: Option<i64>,
    typed: bool,
    /// Addresses the view moved to by itself, and whether a real press led there (the last 200).
    clicked: Vec<(String, bool)>,
    used_sent: Option<u64>,
    hidden_since: Option<u64>,
    answer_by: Option<u64>,
    hung_since: Option<u64>,
    out: Vec<Value>,
}

impl Slot {
    pub fn new(opt: Open, now: u64) -> Slot {
        Slot { opt, seen: Seen::default(), state: State::Closed, opening: false, ever_ready: false, form: false, press: None, press_age: None, typed: false, clicked: Vec::new(), used_sent: None, hidden_since: Some(now), answer_by: None, hung_since: None, out: Vec::new() }
    }
    pub fn state(&self) -> State {
        self.state
    }
    /// Events for the renderer since the last call, in order.
    pub fn take(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.out)
    }

    fn decide(&self, url: &str, kind: NavKind) -> Result<String, Refused> {
        nav_decision(&Nav { url, sites: &self.opt.sites, links: self.opt.links, start: &self.opt.url, within: self.opt.within.as_deref(), kind })
    }

    /// The first look at the address, or the next page of the app in the same slot. False = stopped, nothing may load.
    pub fn begin(&mut self, now: u64) -> bool {
        self.ever_ready = false;
        self.typed = false;
        if let Err(w) = self.decide(&self.opt.url.clone(), NavKind::Open) {
            self.stop(w.as_str());
            return false;
        }
        self.loading(now);
        true
    }
    /// The host itself starts a load (open, start, reload, back, forward).
    pub fn loading(&mut self, now: u64) {
        self.opening = true;
        self.form = false;
        self.press = None;
        self.press_age = None;
        self.answer_by = Some(now + ANSWER_MS);
        self.say(State::Loading, None);
    }
    /// Back and forward: the list may have changed since.
    pub fn may_return_to(&self, url: &str) -> bool {
        self.decide(url, NavKind::Open).is_ok()
    }

    /// Every navigation and redirect, before it happens. `tell` = this is the first place that hears of it.
    pub fn navigating(&mut self, url: &str, main: bool, redirect: bool, tell: bool, now: u64) -> Verdict {
        if !main {
            return if self.decide(url, NavKind::Frame).is_ok() { Verdict::Allow } else { Verdict::Refuse };
        }
        if tell && !redirect {
            self.press_age = self.press.map(|p| now as i64 - p as i64);
        }
        let plain = url.get(..5).is_some_and(|s| s.eq_ignore_ascii_case("http:"));
        let https = if plain { format!("https:{}", &url[5..]) } else { url.to_owned() };
        match self.decide(&https, if self.opening { NavKind::Open } else { NavKind::Link }) {
            Ok(_) if plain => Verdict::Upgrade(https),
            Ok(_) => Verdict::Allow,
            Err(_) if !tell => Verdict::Refuse,
            Err(w) => {
                if self.opening && !self.ever_ready {
                    self.stop(w.as_str());
                } else {
                    self.blocked(w.as_str());
                    if self.opening {
                        // A reload that is sent elsewhere: the page from before is still there.
                        self.opening = false;
                        self.answer_by = None;
                        self.say(State::Ready, None);
                    }
                }
                Verdict::Refuse
            }
        }
    }
    /// A link that wanted a new window loads here, under the same rules. Some = load it.
    pub fn window_wanted(&mut self, url: &str, now: u64) -> bool {
        match self.decide(url, NavKind::Link) {
            Ok(_) => {
                self.press_age = self.press.map(|p| now as i64 - p as i64);
                true
            }
            Err(w) => {
                self.blocked(w.as_str());
                false
            }
        }
    }
    /// The browser says why a navigation began (`formSubmissionGet`, `anchorClick`, ...).
    pub fn reason(&mut self, why: &str) {
        self.form = why.starts_with("formSubmission");
    }

    /// The website answered the host's own load with this status. False = stopped.
    pub fn answered(&mut self, status: u16) -> bool {
        if !self.opening || status < 400 {
            return true;
        }
        self.stop(match status {
            401 | 403 | 407 | 429 | 451 => "refused",
            404 | 410 => "missing",
            _ => "broken",
        });
        false
    }

    /// A document is there. A second look at what it really is, whatever was said before. Returns whether to scroll to `start`.
    pub fn committed(&mut self, seen: Seen) -> bool {
        if self.state == State::Stopped {
            return false;
        }
        self.seen = seen;
        let url = self.seen.url.clone();
        let kind = if self.opening || self.opt.links != Links::Page { NavKind::Open } else { NavKind::Link };
        if let Err(w) = self.decide(&url, kind) {
            self.stop(w.as_str());
            return false;
        }
        let own = self.opening;
        self.opening = false;
        self.answer_by = None;
        self.ever_ready = true;
        if !own {
            self.follow(&url);
        }
        let scroll = own && self.opt.start.is_some_and(|s| s > 0.0) && self.at_start();
        self.say(if own { State::Loading } else { State::Ready }, None);
        scroll
    }
    /// The page changed its own address without a request (`#/login`).
    pub fn in_page(&mut self, seen: Seen, now: u64) {
        if self.state == State::Stopped {
            return;
        }
        self.seen = seen;
        let url = self.seen.url.clone();
        let Some(u) = web_url(&url) else { return };
        if let Some(w) = account_kind(&u).or(shows_others(&u).then_some(Refused::Signin)) {
            self.stop(w.as_str());
            return;
        }
        self.press_age = self.press.map(|p| now as i64 - p as i64);
        self.follow(&url);
        self.say(if self.state == State::Loading { State::Loading } else { State::Ready }, None);
    }
    /// What the view says about itself. Whether one can go back changes a moment after the page does, so a shown page says it again.
    pub fn see(&mut self, seen: Seen) {
        let other = (self.seen.can_back, self.seen.can_forward) != (seen.can_back, seen.can_forward);
        self.seen = seen;
        if other && self.state == State::Ready {
            self.say(State::Ready, None);
        }
    }
    pub fn loaded(&mut self) {
        if self.state == State::Loading && !self.opening {
            self.say(State::Ready, None);
        }
    }
    /// The load failed for another reason than our own refusal.
    pub fn failed(&mut self, offline: bool) {
        self.stop(if offline { "offline" } else { "broken" });
    }
    pub fn download(&mut self) {
        if self.opening {
            self.stop("broken");
        } else {
            self.blocked("download");
        }
    }

    /// The guard script's three words, from its own world.
    pub fn said(&mut self, word: &str, now: u64) {
        match word {
            "press" => self.press = Some(now),
            "typed" => self.typed = true,
            "used" => {
                if self.used_sent.is_none_or(|t| now.saturating_sub(t) > 1000) {
                    self.used_sent = Some(now);
                    self.out.push(json!({ "slot": self.opt.slot, "type": "used" }));
                }
            }
            _ => {}
        }
    }
    /// Esc in the page: the keyboard goes back to Cipherline.
    pub fn escape(&mut self) {
        self.out.push(json!({ "slot": self.opt.slot, "type": "escape" }));
    }

    /// New settings. The caller applies them to the view; a site that left the list closes the page now, not at its next click.
    pub fn change(&mut self, c: Change) {
        let o = &mut self.opt;
        if let Some(x) = c.input {
            o.input = x;
        }
        if let Some(x) = c.sound {
            o.sound = x;
        }
        if let Some(x) = c.zoom {
            o.zoom = x;
        }
        if let Some(x) = c.dark {
            o.dark = x;
        }
        if let Some(x) = c.sites {
            o.sites = x;
            let at = if self.seen.url.is_empty() || self.seen.url == "about:blank" { self.opt.url.clone() } else { self.seen.url.clone() };
            if self.state != State::Stopped && self.state != State::Closed && self.decide(&at, NavKind::Open).is_err() {
                self.stop("switched_off");
            }
        }
    }

    pub fn placed(&mut self, visible: bool, now: u64) {
        self.hidden_since = if visible { None } else { self.hidden_since.or(Some(now)) };
    }
    pub fn visible(&self) -> bool {
        self.hidden_since.is_none()
    }
    /// The page's process stopped answering (true) or answers again.
    pub fn hung(&mut self, hung: bool, now: u64) {
        self.hung_since = if hung { self.hung_since.or(Some(now)) } else { None };
    }
    /// Every second or so. `memory` = bytes of the page's processes, when measured.
    pub fn tick(&mut self, now: u64, memory: Option<u64>) {
        if self.state == State::Stopped || self.state == State::Closed {
            return;
        }
        if self.answer_by.is_some_and(|t| now >= t) {
            return self.stop("broken");
        }
        if memory.is_some_and(|m| m > MEMORY_BYTES) || self.hung_since.is_some_and(|t| now.saturating_sub(t) > 10_000) {
            return self.stop("heavy");
        }
        if self.hidden_since.is_some_and(|t| now.saturating_sub(t) > HIDDEN_MS) {
            self.close();
        }
    }

    /// `web.share`: the address on screen now, or None when it is not one the app may hand on.
    pub fn address(&self) -> Option<String> {
        let u = web_url(&self.seen.url)?;
        (self.state != State::Stopped && self.state != State::Closed && self.decide(u.as_str(), NavKind::Open).is_ok() && account_kind(&u).is_none()).then(|| u.as_str().to_owned())
    }

    /// `web.pickStart`: the address on screen and how it came to be, for the warnings Cipherline shows before an app may
    /// have it. `link`: somebody pressed a link (or it is the address the page was opened with). `typed`: something was
    /// typed in this view, so any later address may carry it.
    pub fn picked(&self) -> Option<Value> {
        let url = self.address()?;
        let link = self.clicked.iter().find(|c| c.0 == url).map_or_else(|| self.at_start_url(&url), |c| c.1);
        Some(json!({ "url": url, "link": link, "typed": self.typed }))
    }
    fn at_start_url(&self, url: &str) -> bool {
        matches!((web_url(url), web_url(&self.opt.url)), (Some(a), Some(b)) if a == b)
    }
    /// The view has a document of the site in it (perhaps still loading).
    pub fn committed_page(&self) -> bool {
        self.ever_ready
    }

    /// The page goes away, with a reason the member sees.
    pub fn stop(&mut self, why: &'static str) {
        if self.state == State::Stopped {
            return;
        }
        self.opening = false;
        self.answer_by = None;
        self.seen.can_back = false;
        self.seen.can_forward = false;
        self.say(State::Stopped, Some(why));
    }
    pub fn close(&mut self) {
        if self.state == State::Stopped || self.state == State::Closed {
            return;
        }
        self.say(State::Closed, None);
    }

    fn at_start(&self) -> bool {
        matches!((web_url(&self.seen.url), web_url(&self.opt.url)), (Some(a), Some(b)) if a == b)
    }
    fn follow(&mut self, url: &str) {
        let how = Followed { link: !self.form, press_ms: self.press_age, typed: self.typed };
        if let Some(u) = web_url(url) {
            let link = !self.form && self.press_age.is_some_and(|p| (0..=PRESS_MS).contains(&p));
            match self.clicked.iter_mut().find(|c| c.0 == u.as_str()) {
                Some(c) => c.1 = link,
                None => self.clicked.push((u.as_str().to_owned(), link)),
            }
            if self.clicked.len() > 200 {
                self.clicked.remove(0);
            }
        }
        self.form = false;
        if let Some(u) = presented_url(url, how, &self.opt.sites) {
            self.out.push(json!({ "slot": self.opt.slot, "type": "followed", "url": u }));
        }
    }
    fn blocked(&mut self, why: &str) {
        self.out.push(json!({ "slot": self.opt.slot, "type": "blocked", "why": why }));
    }
    fn say(&mut self, state: State, why: Option<&str>) {
        self.state = state;
        let here = web_url(&self.seen.url);
        let listed = |u: &Option<url::Url>| u.as_ref().and_then(|u| site_for(u.host_str().unwrap_or(""), &self.opt.sites)).map(|r| r.host.clone());
        let host = listed(&here).or_else(|| listed(&web_url(&self.opt.url)));
        let mut e = Map::new();
        e.insert("slot".into(), json!(self.opt.slot));
        e.insert("type".into(), json!("state"));
        e.insert("state".into(), json!(match state { State::Loading => "loading", State::Ready => "ready", State::Stopped => "stopped", State::Closed => "closed" }));
        if let Some(w) = why {
            e.insert("why".into(), json!(w));
        }
        if let Some(h) = host {
            e.insert("host".into(), json!(h));
        }
        e.insert("can_back".into(), json!(self.seen.can_back));
        e.insert("can_forward".into(), json!(self.seen.can_forward));
        e.insert("at_start".into(), json!(here.is_none() || self.at_start()));
        self.out.push(Value::Object(e));
    }
}

// ── the picture of a page for a card (contract §27, Electron web/snapshot.ts) ─────────────────────────────────────

/// The most a card's picture may weigh for readers to take it (`LINK_EMBED_THUMB_MAX_BYTES`).
pub const PICTURE_MAX_BYTES: usize = 150 * 1024;

/// A cookie or consent box over the middle of the page: a picture of that says nothing about the page.
pub const BANNER_SCRIPT: &str = r#"(() => {
  const w = innerWidth, h = innerHeight;
  for (let e = document.elementFromPoint(w / 2, h / 2); e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
    const s = getComputedStyle(e);
    if (s.position !== 'fixed' && s.position !== 'sticky' && !e.matches('dialog,[role=dialog],[aria-modal=true]')) continue;
    const r = e.getBoundingClientRect();
    if (r.width * r.height > w * h * 0.15 && /cookie|consent|gdpr|privacy (choices|settings|preferences)/i.test((e.innerText || '').slice(0, 3000))) return true;
  }
  return false;
})()"#;

/// The view a card's picture is taken of: a listed address, looked at only, in a view of its own that nobody typed into.
pub fn snapshot_open(arg: &Value, slot: &str) -> R<Open> {
    if !arg.is_object() {
        return Err("expected an object");
    }
    open_arg(&json!({
        "slot": slot, "url": arg["url"], "sites": arg["sites"], "links": "page", "within": arg["within"],
        "input": "view", "sound": false, "zoom": 1, "layout": "desktop", "dark": arg["dark"],
    }))
}

/// Nearly one color: nothing was drawn yet, or a blank page. Pixels of 3 or 4 bytes (only the first three are read).
pub fn nearly_blank(pixels: &[u8], bytes_per_pixel: usize) -> bool {
    let mut seen = std::collections::HashMap::new();
    let (mut most, mut all) = (0usize, 0usize);
    for p in pixels.chunks_exact(bytes_per_pixel.max(3)) {
        let n = seen.entry((p[0] >> 3, p[1] >> 3, p[2] >> 3)).or_insert(0usize);
        *n += 1;
        most = most.max(*n);
        all += 1;
    }
    most * 100 >= all * 99
}

#[cfg(test)]
mod tests {
    use super::*;

    fn arg(x: Value) -> Value {
        let mut v = json!({ "slot": "s-1", "url": "https://club.org/", "sites": [{ "host": "club.org", "subdomains": false }, { "host": "harbor.net", "subdomains": true }], "links": "site", "input": "full", "sound": false, "zoom": 1, "layout": "desktop", "dark": false });
        for (k, y) in x.as_object().unwrap() {
            v[k] = y.clone();
        }
        v
    }
    fn slot(x: Value) -> Slot {
        Slot::new(open_arg(&arg(x)).unwrap(), 0)
    }
    fn at(url: &str) -> Seen {
        Seen { url: url.into(), can_back: true, can_forward: false }
    }
    /// The last thing said, short: `stopped signin`, `ready`, `blocked not_listed`, `followed https://…`.
    fn last(s: &mut Slot) -> String {
        s.take().last().map_or(String::new(), |e| {
            let t = e["type"].as_str().unwrap();
            let a = if t == "state" { e["state"].as_str().unwrap() } else { t };
            let b = e["why"].as_str().or(e["url"].as_str()).unwrap_or("");
            format!("{a} {b}").trim().to_owned()
        })
    }
    /// Opened and on screen.
    fn shown(x: Value) -> Slot {
        let mut s = slot(x);
        assert!(s.begin(0));
        assert_eq!(s.navigating(&s.opt.url.clone(), true, false, true, 0), Verdict::Allow);
        assert!(s.answered(200));
        let u = s.opt.url.clone();
        s.committed(at(&u));
        s.loaded();
        assert_eq!(last(&mut s), "ready");
        s
    }

    /// WebView2 knows whether one can go back only a moment after the page changed.
    #[test]
    fn the_way_back_is_said_when_it_opens_and_only_then() {
        let mut s = shown(json!({}));
        s.see(at("https://club.org/"));
        assert!(s.take().is_empty(), "nothing new");
        s.see(Seen { url: "https://club.org/".into(), can_back: false, can_forward: true });
        let e = s.take();
        assert_eq!((e.len(), &e[0]["state"], &e[0]["can_back"], &e[0]["can_forward"]), (1, &json!("ready"), &json!(false), &json!(true)));
        s.stop("refused");
        s.take();
        s.see(at("https://club.org/"));
        assert!(s.take().is_empty(), "a page that was stopped stays stopped");
    }

    #[test]
    fn what_the_window_may_ask_for() {
        let o = open_arg(&arg(json!({ "preload": "x", "within": "/menu", "start": 40 }))).unwrap();
        assert_eq!((o.within.as_deref(), o.start, o.mobile, o.sites.len()), (Some("/menu"), Some(40.0), false, 2));
        for bad in [
            json!({ "url": "http://club.org/" }), json!({ "url": "https://a@club.org/" }), json!({ "url": "https://127.0.0.1/" }), json!({ "url": "file:///x" }), json!({ "url": null }), json!({ "slot": "../x" }), json!({ "links": "any" }), json!({ "input": "all" }), json!({ "zoom": 99 }), json!({ "zoom": null }),
            json!({ "sound": 1 }), json!({ "sites": [{ "host": "*.org", "subdomains": true }] }), json!({ "sites": [{ "host": "10.0.0.1", "subdomains": false }] }), json!({ "sites": [{ "host": "club.org" }] }), json!({ "sites": (0..500).map(|i| json!({ "host": format!("a{i}.org"), "subdomains": false })).collect::<Vec<_>>() }),
            json!({ "within": "admin" }), json!({ "start": -1 }), json!({ "layout": "wide" }),
        ] {
            assert!(open_arg(&arg(bad.clone())).is_err(), "{bad}");
        }
        assert_eq!(rect_arg(&Value::Null), Ok(None));
        assert_eq!(rect_arg(&json!({ "x": 1, "y": 2, "width": 3, "height": 4, "radius": 12 })), Ok(Some(Rect { x: 1.0, y: 2.0, width: 3.0, height: 4.0, radius: 12.0 })));
        assert_eq!(rect_arg(&json!({ "x": 1, "y": 2, "width": 0, "height": 4 })), Ok(None), "an empty place hides the page");
        for r in [json!({ "x": "1", "y": 0, "width": 1, "height": 1 }), json!({ "x": 0, "y": 0, "width": -1, "height": 1 }), json!({ "x": 0, "y": 0, "width": 1, "height": 1, "radius": 900 }), json!([])] {
            assert!(rect_arg(&r).is_err(), "{r}");
        }
        assert!(change_arg(&json!({ "input": "x" })).is_err() && go_arg(&json!({ "to": "home" })).is_err() && change_arg(&json!({})).unwrap() == Change::default());
    }

    #[test]
    fn opening_and_what_stops_it() {
        for (u, why) in [("https://evil.example.org/", "stopped not_listed"), ("https://club.org/login", "stopped signin"), ("https://club.org/checkout", "stopped payment")] {
            let mut s = slot(json!({ "url": u }));
            assert!(!s.begin(0));
            assert_eq!(last(&mut s), why);
        }
        for (code, why) in [(403, "refused"), (401, "refused"), (404, "missing"), (500, "broken")] {
            let mut s = slot(json!({}));
            s.begin(0);
            assert!(!s.answered(code));
            assert_eq!(last(&mut s), format!("stopped {why}"));
        }
        // Sent on to another site by the server, before anything was shown.
        let mut s = slot(json!({}));
        s.begin(0);
        assert_eq!(s.navigating("https://evil.example.org/x", true, true, true, 5), Verdict::Refuse);
        assert_eq!(last(&mut s), "stopped not_listed");
        // No answer for half a minute.
        let mut s = slot(json!({}));
        s.begin(0);
        s.placed(true, 1);
        s.tick(29_000, None);
        assert_eq!(last(&mut s), "loading");
        s.tick(30_001, None);
        assert_eq!(last(&mut s), "stopped broken");
        s.tick(99_000, None);
        s.stop("heavy");
        s.committed(at("https://club.org/"));
        assert_eq!(last(&mut s), "", "stopped is the end");
    }

    #[test]
    fn links_frames_and_addresses_after_that() {
        let mut s = shown(json!({}));
        assert_eq!(s.navigating("https://club.org/b", true, false, true, 10), Verdict::Allow);
        assert_eq!(s.navigating("http://club.org/b", true, false, true, 10), Verdict::Upgrade("https://club.org/b".into()));
        assert_eq!(s.navigating("HTTP://evil.example.org/b", true, false, true, 10), Verdict::Refuse);
        assert_eq!(last(&mut s), "blocked not_listed");
        assert_eq!(s.navigating("https://club.org/login", true, true, true, 10), Verdict::Refuse);
        assert_eq!(last(&mut s), "blocked signin");
        assert_eq!(s.navigating("https://evil.example.org/b", true, false, false, 10), Verdict::Refuse);
        assert_eq!(last(&mut s), "", "the second gate does not say it twice");
        for (u, v) in [("https://deep.harbor.net/f", Verdict::Allow), ("about:blank", Verdict::Allow), ("https://evil.example.org/f", Verdict::Refuse), ("http://club.org/f", Verdict::Refuse), ("data:text/html,x", Verdict::Refuse)] {
            assert_eq!(s.navigating(u, false, false, true, 10), v, "{u}");
        }
        assert!(s.window_wanted("https://club.org/w", 10) && !s.window_wanted("https://evil.example.org/w", 10));
        s.download();
        assert_eq!(last(&mut s), "blocked download");
        s.in_page(at("https://club.org/#/login"), 10);
        assert_eq!(last(&mut s), "stopped signin");
        assert_eq!(s.address(), None);
        // The browser shows something else than was asked for: closed.
        let mut s = shown(json!({}));
        s.committed(at("https://evil.example.org/"));
        assert_eq!(last(&mut s), "stopped not_listed");
    }

    #[test]
    fn a_reload_that_is_sent_elsewhere_leaves_the_page_as_it_was() {
        let mut s = shown(json!({}));
        s.loading(100);
        assert_eq!(s.navigating("https://club.org/login", true, true, true, 120), Verdict::Refuse);
        assert_eq!(last(&mut s), "ready");
        s.tick(40_000, None);
        assert_eq!(last(&mut s), "");
    }

    #[test]
    fn presenting_passes_on_real_clicks_only_also_on_a_slow_website() {
        let mut s = shown(json!({}));
        s.said("press", 1000);
        assert_eq!(s.navigating("https://club.org/b?x=1", true, false, true, 1080), Verdict::Allow);
        s.committed(at("https://club.org/b?x=1")); // seconds later; the press counts from when the navigation began
        assert_eq!(s.take().iter().filter(|e| e["type"] == "followed").count(), 1);
        // By script, long after the press.
        s.navigating("https://club.org/c", true, false, true, 9000);
        s.committed(at("https://club.org/c"));
        assert!(s.take().iter().all(|e| e["type"] != "followed"));
        // A form carries what was typed.
        s.said("press", 10_000);
        s.navigating("https://club.org/search?q=secret", true, false, true, 10_010);
        s.reason("formSubmissionGet");
        s.committed(at("https://club.org/search?q=secret"));
        assert!(s.take().iter().all(|e| e["type"] != "followed"));
        // After typing nothing is passed on any more.
        s.said("typed", 11_000);
        s.said("press", 12_000);
        s.navigating("https://club.org/d", true, false, true, 12_010);
        s.committed(at("https://club.org/d"));
        assert!(s.take().iter().all(|e| e["type"] != "followed"));
    }

    #[test]
    fn the_list_the_clock_and_memory_close_a_page() {
        let only = |h: &str| Change { sites: Some(vec![SiteRule { host: h.into(), subdomains: true }]), ..Default::default() };
        let mut s = shown(json!({ "links": "listed" }));
        s.change(only("club.org"));
        assert_eq!(last(&mut s), "", "this site is still listed");
        assert!(!s.may_return_to("https://deep.harbor.net/x"));
        s.change(only("other.org"));
        assert_eq!(last(&mut s), "stopped switched_off");
        let mut s = shown(json!({ "links": "listed" }));
        s.committed(at("https://deep.harbor.net/x"));
        s.take();
        s.change(only("club.org"));
        assert_eq!(last(&mut s), "stopped switched_off");
        let mut s = shown(json!({}));
        s.placed(true, 0);
        s.tick(1000, Some(MEMORY_BYTES + 1));
        assert_eq!(last(&mut s), "stopped heavy");
        let mut s = shown(json!({}));
        s.placed(true, 0);
        s.hung(true, 1000);
        s.tick(10_000, None);
        s.hung(false, 10_500);
        s.tick(50_000, None);
        assert_eq!(last(&mut s), "");
        s.placed(false, 50_000);
        s.placed(false, 100_000);
        s.tick(110_001, None);
        assert_eq!(last(&mut s), "closed");
    }

    #[test]
    fn headers_of_a_document() {
        let h = |k: &str, v: &str| (k.to_owned(), v.to_owned());
        let out = document_headers(&[h("Content-Type", "text/html"), h("permissions-policy", "camera=*"), h("content-security-policy", "default-src 'self'"), h("NEL", "{}"), h("Origin-Trial", "x")]).unwrap();
        let names: Vec<String> = out.iter().map(|(k, _)| k.to_lowercase()).collect();
        assert_eq!(names, ["content-type", "content-security-policy", "content-security-policy", "content-security-policy", "permissions-policy"]);
        assert!(out[1].1 == "default-src 'self'" && out[2].1.starts_with("sandbox ") && !out[2].1.contains("allow-modals") && out[4].1.contains("camera=()"));
        assert!(document_headers(&[h("Rating", "RTA-5042-1996-1400-1577-RTA")]).is_none() && document_headers(&[h("rating", "adult")]).is_none() && document_headers(&[h("rating", "general")]).is_some());
    }

    #[test]
    fn keys_and_names() {
        let k = |vk: u32| Key { vk, ..Default::default() };
        let c = |vk: u32| Key { vk, control: true, ..Default::default() };
        for vk in [0x41, 0x22, 0x74, 0x1B] {
            assert!(!shortcut_allowed(Input::View, k(vk)));
        }
        assert!(shortcut_allowed(Input::Scroll, k(0x28)) && shortcut_allowed(Input::Scroll, k(0x22)) && !shortcut_allowed(Input::Scroll, c(0x28)) && !shortcut_allowed(Input::Scroll, k(0x2E)) && !shortcut_allowed(Input::Scroll, Key { vk: 0x25, alt: true, ..Default::default() }));
        for x in [c(0x43), c(0x41), c(0x27), k(0x27), k(0x09), k(0x2E), Key { vk: 0x51, control: true, alt: true, ..Default::default() }] {
            assert!(shortcut_allowed(Input::Full, x), "{x:?}");
        }
        for x in [c(0x56), c(0x50), c(0x52), c(0x53), c(0x46), c(0x57), c(0x54), k(0x74), k(0x7B), k(0xA6), k(0x2C), Key { vk: 0x2D, shift: true, ..Default::default() }, Key { vk: 0x25, alt: true, ..Default::default() }, Key { vk: 0x49, control: true, shift: true, ..Default::default() }, Key { vk: 0x43, meta: true, ..Default::default() }] {
            assert!(!shortcut_allowed(Input::Full, x), "{x:?}");
        }
        for m in [true, false] {
            let ua = user_agent(142, m).to_lowercase();
            assert!(ua.contains("chrome/142.0.0.0") && !ua.contains("edg") && !ua.contains("cipherline") && !ua.contains("webview"));
        }
        assert!(page_text().harden.contains("RTCPeerConnection") && page_text().guard(Input::Scroll).contains("let mode = 'scroll'"));
    }

    #[test]
    fn what_is_picked_says_how_the_address_came_to_be() {
        let mut s = shown(json!({}));
        let start = s.opt.url.clone();
        assert_eq!(s.picked(), Some(json!({ "url": web_url(&start).unwrap().as_str(), "link": true, "typed": false })));
        s.said("press", 1000);
        s.navigating("https://club.org/b", true, false, true, 1100);
        s.committed(at("https://club.org/b"));
        assert_eq!(s.picked().unwrap()["link"], true);
        // By script, long after the press; then something typed.
        s.navigating("https://club.org/c", true, false, true, 60_000);
        s.committed(at("https://club.org/c"));
        assert_eq!(s.picked().unwrap()["link"], false);
        s.said("typed", 61_000);
        assert_eq!(s.picked().unwrap()["typed"], true);
        s.in_page(at("https://club.org/#/login"), 62_000);
        assert_eq!(s.picked(), None, "a stopped page hands on nothing");
    }

    #[test]
    fn the_picture_one_color_is_none_and_only_a_listed_shape_of_address() {
        let px = |n: usize, white: usize| (0..n).flat_map(|i| if i < white { [255u8; 4] } else { [0u8; 4] }).collect::<Vec<u8>>();
        assert!(nearly_blank(&px(1000, 1000), 4));
        assert!(nearly_blank(&px(1000, 995), 4));
        assert!(!nearly_blank(&px(1000, 900), 4));
        let ok = json!({ "url": "https://club.org/", "sites": [{ "host": "club.org", "subdomains": false }], "dark": false });
        let o = snapshot_open(&ok, "abc").unwrap();
        assert!(!o.sound && o.input == Input::View && o.start.is_none());
        for (k, v) in [("url", json!("file:///etc/passwd")), ("url", json!("http://club.org/")), ("sites", json!("all")), ("within", json!("../x")), ("dark", json!("no"))] {
            let mut bad = ok.clone();
            bad[k] = v;
            assert!(snapshot_open(&bad, "abc").is_err(), "{bad}");
        }
        assert!(snapshot_open(&Value::Null, "abc").is_err());
        // `web.picked` takes one thing, the slot's name.
        for bad in [json!({}), json!({ "slot": 1 }), json!({ "slot": "../x" }), json!({ "slot": "a".repeat(65) }), Value::Null] {
            assert!(slot_arg(&bad).is_err(), "{bad}");
        }
    }
}
