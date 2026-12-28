//! The rules of the call pop-out window (docs/plans/call-popout-2026-12-26.md), without Windows, so they are tested here.
//! The same rules as Electron's `electron/call-popout-policy.ts`, checked against the same cases
//! (apps/desktop/electron/__fixtures__/call-popout-cases.json).
//!
//! The app's window may open exactly ONE other window: an empty page (`about:blank`) of its own, which the call view is
//! drawn into. The page first asks this host for a TICKET over its bridge (app frames and embeds have none) and opens the
//! window under that name. A ticket is random, works once, and only for a few seconds.
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const URL: &str = "about:blank";
pub const TICKET_PREFIX: &str = "cl-call-";
pub const TICKET_MS: u64 = 5_000;
pub const MIN: (f64, f64) = (400.0, 260.0);
pub const DEFAULT: (f64, f64) = (960.0, 600.0);
const PLACES_MAX: usize = 12;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Ticket {
    pub name: String,
    pub at: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Allow,
    NoTicket,
    WrongName,
    Expired,
    WrongUrl,
    WrongFeatures,
    AlreadyOpen,
}

/// What a page asked for. WebView2 parses the feature string itself and hands over facts: `popup` = it asked for a window
/// (not a tab), `placed` = it named a position or size. Electron sees the string: exactly `popup`.
#[derive(Clone, Copy, Debug)]
pub struct Request<'a> {
    pub url: &'a str,
    pub name: &'a str,
    pub popup: bool,
    pub placed: bool,
}

/// Is this the one window the app may open? Anything that is not exactly it is refused.
pub fn open_verdict(req: &Request, ticket: Option<&Ticket>, now: u64, open: bool) -> Verdict {
    let Some(t) = ticket else { return Verdict::NoTicket };
    if !t.name.starts_with(TICKET_PREFIX) || req.name != t.name {
        return Verdict::WrongName;
    }
    if now < t.at || now - t.at > TICKET_MS {
        return Verdict::Expired;
    }
    if req.url != URL {
        return Verdict::WrongUrl;
    }
    if !req.popup || req.placed {
        return Verdict::WrongFeatures;
    }
    if open {
        return Verdict::AlreadyOpen;
    }
    Verdict::Allow
}

// ── Where the window stands ────────────────────────────────────────────────

/// One monitor: `work` is its usable size in its own scaled pixels.
#[derive(Clone, Debug, Deserialize)]
pub struct Display {
    pub key: String,
    pub work: Size,
    pub app: bool,
}
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Size {
    pub width: f64,
    pub height: f64,
}
/// Where the window stood on one monitor, from that monitor's own usable corner.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub maximized: bool,
}
/// `on` in the order the monitors were last used (newest last).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Places {
    pub last: Option<String>,
    pub on: Vec<(String, Place)>,
    pub always_on_top: bool,
}

impl Places {
    /// Whatever is in the file: only what can be a window survives.
    pub fn parse(v: &Value) -> Self {
        let ok = |n: f64| n.is_finite() && n.abs() < 100_000.0;
        let mut on = Vec::new();
        for (key, p) in v["on"].as_object().into_iter().flatten().take(PLACES_MAX) {
            let Ok(p) = serde_json::from_value::<Place>(p.clone()) else { continue };
            if key.is_empty() || key.chars().count() > 200 || ![p.x, p.y, p.width, p.height].into_iter().all(ok) || p.width < 1.0 || p.height < 1.0 {
                continue;
            }
            on.push((key.clone(), Place { x: p.x.round(), y: p.y.round(), width: p.width.round(), height: p.height.round(), maximized: p.maximized }));
        }
        let last = v["last"].as_str().filter(|l| on.iter().any(|(k, _)| k == l)).map(str::to_owned);
        Places { last, on, always_on_top: v["alwaysOnTop"] == Value::Bool(true) }
    }

    pub fn to_json(&self) -> Value {
        let on: serde_json::Map<String, Value> = self.on.iter().map(|(k, p)| (k.clone(), serde_json::to_value(p).unwrap_or(Value::Null))).collect();
        serde_json::json!({ "last": self.last, "on": on, "alwaysOnTop": self.always_on_top })
    }

    pub fn remember(&mut self, key: &str, place: Place) {
        self.on.retain(|(k, _)| k != key);
        self.on.push((key.to_owned(), place));
        let extra = self.on.len().saturating_sub(PLACES_MAX);
        self.on.drain(..extra);
        self.last = Some(key.to_owned());
    }

    fn on(&self, key: &str) -> Option<Place> {
        self.on.iter().find(|(k, _)| k == key).map(|(_, p)| *p)
    }
}

/// Never larger than the monitor, never with its title bar out of reach.
pub fn fit(p: Place, work: Size) -> Place {
    let width = work.width.min(p.width.max(MIN.0));
    let height = work.height.min(p.height.max(MIN.1));
    Place { width, height, maximized: p.maximized, x: p.x.max(0.0).min(work.width - width).round(), y: p.y.max(0.0).min(work.height - height).round() }
}

/// The monitor and rectangle for the next opening: where it stood last if that monitor is there, else the place it had on
/// another connected monitor, else the default size in the middle of the monitor the app is on.
pub fn choose(places: &Places, displays: &[Display]) -> Option<(String, Place)> {
    let known = places.last.as_ref().and_then(|l| displays.iter().find(|d| &d.key == l));
    let known = known.or_else(|| places.on.iter().rev().find_map(|(k, _)| displays.iter().find(|d| &d.key == k)));
    if let Some((d, p)) = known.and_then(|d| places.on(&d.key).map(|p| (d, p))) {
        return Some((d.key.clone(), fit(p, d.work)));
    }
    let home = displays.iter().find(|d| d.app).or_else(|| displays.first())?;
    let (w, h) = (DEFAULT.0.min((home.work.width * 0.8).round()), DEFAULT.1.min((home.work.height * 0.8).round()));
    let p = Place { width: w, height: h, x: (home.work.width - w) / 2.0, y: (home.work.height - h) / 2.0, maximized: false };
    Some((home.key.clone(), fit(p, home.work)))
}

#[derive(Clone, Debug, Deserialize)]
pub struct Screen {
    pub label: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Monitors by name and size; two of the same are numbered from the left, so each keeps its own place.
pub fn display_keys(all: &[Screen]) -> Vec<String> {
    let base: Vec<String> = all
        .iter()
        .map(|d| {
            let label: String = d.label.chars().take(80).collect();
            format!("{}|{}x{}", if label.is_empty() { "display" } else { &label }, d.width, d.height)
        })
        .collect();
    (0..all.len())
        .map(|i| {
            let mut twins: Vec<usize> = (0..all.len()).filter(|&j| base[j] == base[i]).collect();
            twins.sort_by_key(|&j| (all[j].x, all[j].y));
            match twins.iter().position(|&j| j == i) {
                Some(n) if n > 0 => format!("{}#{}", base[i], n + 1),
                _ => base[i].clone(),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cases() -> Value {
        serde_json::from_str(include_str!("../../desktop/electron/__fixtures__/call-popout-cases.json")).unwrap()
    }

    #[test]
    fn the_same_verdicts_as_electron() {
        let c = cases();
        let mut seen = 0;
        for c in c["open"].as_array().unwrap() {
            let (r, f) = (&c["request"], c["request"]["features"].as_str().unwrap());
            let req = Request {
                url: r["url"].as_str().unwrap(),
                name: r["frameName"].as_str().unwrap(),
                popup: f.split(',').any(|x| x == "popup"),
                placed: ["left=", "top=", "width=", "height="].iter().any(|k| f.contains(k)),
            };
            // WebView2 never tells the host about words it does not know, and none of them means anything to it: a window
            // that "asks for node" gets the same empty window. Electron, where such words did mean something, refuses.
            if f.contains("nodeIntegration") {
                continue;
            }
            let ticket: Option<Ticket> = serde_json::from_value(c["ticket"].clone()).unwrap();
            let got = open_verdict(&req, ticket.as_ref(), c["now"].as_u64().unwrap(), c["open"].as_bool().unwrap());
            assert_eq!(serde_json::to_value(got).unwrap(), c["verdict"], "{}", c["what"]);
            seen += 1;
        }
        assert!(seen >= 17);
    }

    #[test]
    fn the_same_places_as_electron() {
        let c = cases();
        for c in c["place"].as_array().unwrap() {
            let displays: Vec<Display> = serde_json::from_value(c["displays"].clone()).unwrap();
            let got = choose(&Places::parse(&c["places"]), &displays);
            let want: Option<(String, Place)> = c["chosen"].as_object().map(|o| (o["key"].as_str().unwrap().to_owned(), serde_json::from_value(o["place"].clone()).unwrap()));
            assert_eq!(got, want, "{}", c["what"]);
        }
        for c in c["keys"].as_array().unwrap() {
            let s: Vec<Screen> = serde_json::from_value(c["displays"].clone()).unwrap();
            assert_eq!(serde_json::to_value(display_keys(&s)).unwrap(), c["keys"], "{}", c["what"]);
        }
    }

    #[test]
    fn remembers_one_place_per_monitor_and_survives_a_bad_file() {
        let mut p = Places::default();
        let at = |x: f64| Place { x, y: 0.0, width: 500.0, height: 300.0, maximized: false };
        for i in 0..15 {
            p.remember(&format!("m{i}"), at(i as f64));
        }
        p.remember("m5", at(99.0));
        assert_eq!(p.on.len(), 12);
        assert_eq!((p.last.as_deref(), p.on("m5").unwrap().x, p.on("m0")), (Some("m5"), 99.0, None));
        assert_eq!(Places::parse(&p.to_json()), p);
        for bad in ["null", "1", "[]", "{\"on\":5}", "{\"last\":\"x\",\"on\":{\"x\":{\"x\":1e9,\"y\":0,\"width\":5,\"height\":5}}}"] {
            assert_eq!(Places::parse(&serde_json::from_str(bad).unwrap()), Places::default(), "{bad}");
        }
    }
}
