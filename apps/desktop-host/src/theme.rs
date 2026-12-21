//! Device theme + interface size: the host side of Electron's `electron/theme-boot.ts`,
//! `electron/theme-custom-boot.ts` and `electron/ui-scale.ts`, ported rule for rule (the
//! renderer's theme engine and Settings -> Accessibility are unchanged). Pure: no Tauri,
//! unit-tested here; `theme_host.rs` owns the window, the vault and the events.

use serde_json::{json, Map, Value};

/// SecureStore keys, the same as Electron's (theme-boot.ts / theme-custom-boot.ts / ui-scale.ts).
pub const THEME_STORE_KEY: &str = "theme";
pub const THEME_CUSTOM_STORE_KEY: &str = "themeCustom";
pub const UI_SCALE_STORE_KEY: &str = "uiScale";

pub const BOOT_THEME_IDS: [&str; 5] = ["dark", "light", "midnight", "hc-dark", "hc-light"];
pub const DEFAULT_BOOT_THEME_ID: &str = "dark";
pub const CUSTOM_THEME_PREF: &str = "custom";
pub const CUSTOM_BOOT_JSON_MAX: usize = 4096;
const CUSTOM_BOOT_KNOBS: [&str; 9] = ["bg", "panel", "surface", "text", "muted", "accent", "onAccent", "danger", "border"];
const BOOT_KEYS: [&str; 15] = ["abyss", "deep", "surface", "border", "sink", "lume", "lumeHi", "lumeDeep", "glow", "ok", "text", "muted", "faint", "windowBackground", "card"];

/// What the host paints itself: the window background and the caption buttons (Electron: the
/// Windows titleBarOverlay). The rest of BOOT_PALETTES is the renderer's business.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowColors {
    pub window_background: String,
    pub title_bar: String,
    pub symbol: String,
}

/// theme-boot.ts BOOT_PALETTES: windowBackground + titleBar of each built-in theme.
pub fn built_in_colors(id: &str) -> WindowColors {
    let (bg, sym) = match id {
        "light" => ("#FFF8EE", "#1C2240"),
        "midnight" => ("#000000", "#F2F5FC"),
        "hc-dark" => ("#000000", "#FFFFFF"),
        "hc-light" => ("#FFFFFF", "#0A0E1F"),
        _ => ("#0B0F1E", "#F4F7FF"),
    };
    WindowColors { window_background: bg.into(), title_bar: bg.into(), symbol: sym.into() }
}

pub fn is_boot_theme_id(v: &str) -> bool {
    BOOT_THEME_IDS.contains(&v)
}

pub fn is_boot_theme_preference(v: &str) -> bool {
    is_boot_theme_id(v) || v == "system"
}

/// theme-boot.ts themeIdForBootPreference.
pub fn theme_id_for_preference(pref: &str, system_dark: bool, system_more_contrast: bool) -> &'static str {
    if pref != "system" {
        return BOOT_THEME_IDS.iter().copied().find(|i| *i == pref).unwrap_or(DEFAULT_BOOT_THEME_ID);
    }
    match (system_more_contrast, system_dark) {
        (true, true) => "hc-dark",
        (true, false) => "hc-light",
        (false, true) => "dark",
        (false, false) => "light",
    }
}

fn is_hex(v: &Value) -> bool {
    v.as_str().is_some_and(|s| s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit()))
}

/// theme-custom-boot.ts parseCustomBootPayload: validate an untrusted payload (IPC argument or
/// the stored JSON string) and return the clean copy, or None. Same rules, same normalisation
/// (knob colours lower-case, boot colours upper-case).
pub fn parse_custom_boot_payload(raw: &Value) -> Option<Value> {
    let parsed;
    let v = match raw {
        Value::String(s) => {
            if s.len() > CUSTOM_BOOT_JSON_MAX {
                return None;
            }
            parsed = serde_json::from_str::<Value>(s).ok()?;
            &parsed
        }
        other => {
            if other.to_string().len() > CUSTOM_BOOT_JSON_MAX {
                return None;
            }
            other
        }
    };
    let o = v.as_object()?;
    let id = o.get("id")?.as_str()?;
    if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return None;
    }
    let theme = o.get("theme")?.as_object()?;
    if theme.get("v") != Some(&json!(1)) {
        return None;
    }
    let base = theme.get("base")?.as_str()?;
    if base != "dark" && base != "light" {
        return None;
    }
    let glow = theme.get("glow")?.as_bool()?;
    let colors_in = theme.get("colors")?.as_object()?;
    let mut colors = Map::new();
    for k in CUSTOM_BOOT_KNOBS {
        let c = colors_in.get(k)?;
        if !is_hex(c) {
            return None;
        }
        colors.insert(k.into(), json!(c.as_str()?.to_lowercase()));
    }
    if colors_in.len() != CUSTOM_BOOT_KNOBS.len() {
        return None;
    }
    let boot = o.get("boot")?.as_object()?;
    let mut out = Map::new();
    for k in BOOT_KEYS {
        let c = boot.get(k)?;
        if !is_hex(c) {
            return None;
        }
        out.insert(k.into(), json!(c.as_str()?.to_uppercase()));
    }
    let tb = boot.get("titleBar")?.as_object()?;
    let (tc, ts) = (tb.get("color")?, tb.get("symbolColor")?);
    if !is_hex(tc) || !is_hex(ts) {
        return None;
    }
    out.insert("titleBar".into(), json!({ "color": tc.as_str()?.to_uppercase(), "symbolColor": ts.as_str()?.to_uppercase() }));
    let g = boot.get("gradient")?.as_array()?;
    if g.len() != 3 || !g.iter().all(is_hex) {
        return None;
    }
    out.insert("gradient".into(), Value::Array(g.iter().map(|c| json!(c.as_str().unwrap_or_default().to_uppercase())).collect()));
    Some(json!({ "id": id, "theme": { "v": 1, "base": base, "colors": colors, "glow": glow }, "boot": out }))
}

/// theme-custom-boot.ts readDeviceThemeStateWithCustom: `{ id, pref, custom? }`. A stored
/// `custom` with a missing/invalid payload falls back to the default built-in.
pub fn device_theme_state(pref: Option<&str>, custom: Option<&str>, system_dark: bool, system_more_contrast: bool) -> Value {
    if pref == Some(CUSTOM_THEME_PREF) {
        if let Some(c) = custom.and_then(|s| parse_custom_boot_payload(&json!(s))) {
            let base = c["theme"]["base"].as_str().unwrap_or(DEFAULT_BOOT_THEME_ID).to_string();
            return json!({ "id": base, "pref": CUSTOM_THEME_PREF, "custom": c });
        }
        return json!({ "id": DEFAULT_BOOT_THEME_ID, "pref": DEFAULT_BOOT_THEME_ID });
    }
    let pref = pref.filter(|p| is_boot_theme_preference(p)).unwrap_or(DEFAULT_BOOT_THEME_ID);
    json!({ "id": theme_id_for_preference(pref, system_dark, system_more_contrast), "pref": pref })
}

/// The colours to paint for a state (or a validated preview payload): the custom boot palette,
/// else the built-in one (theme-custom-boot.ts paletteForState).
pub fn colors_for_state(state: &Value) -> WindowColors {
    if let Some(b) = state.get("custom").map(|c| &c["boot"]) {
        if let (Some(bg), Some(tc), Some(ts)) = (b["windowBackground"].as_str(), b["titleBar"]["color"].as_str(), b["titleBar"]["symbolColor"].as_str()) {
            return WindowColors { window_background: bg.into(), title_bar: tc.into(), symbol: ts.into() };
        }
    }
    built_in_colors(state["id"].as_str().unwrap_or(DEFAULT_BOOT_THEME_ID))
}

/// night-dive-chrome.ts NIGHT_DIVE_TITLE_BAR (theme-boot.ts): the caption colour while the
/// renderer's night dive (00:00-05:00, built-in Dark only) is on screen.
pub const NIGHT_DIVE_TITLE_BAR: &str = "#05070F";

/// night-dive-chrome.ts titleBarColoursFor(): the night dive darkens the caption buttons only
/// while the host paints exactly the built-in Dark palette (no custom theme, no preview); the
/// symbol colour and the window background stay Dark's.
pub fn night_dive_colors(state: &Value, night: bool, preview: bool) -> WindowColors {
    let mut c = colors_for_state(state);
    let built_in_dark = state.get("custom").is_none() && state["id"].as_str().unwrap_or(DEFAULT_BOOT_THEME_ID) == "dark";
    if night && !preview && built_in_dark {
        c.title_bar = NIGHT_DIVE_TITLE_BAR.into();
    }
    c
}

pub fn parse_hex_rgb(s: &str) -> Option<(u8, u8, u8)> {
    if s.len() != 7 || !s.starts_with('#') {
        return None;
    }
    let n = u32::from_str_radix(&s[1..], 16).ok()?;
    Some(((n >> 16) as u8, (n >> 8) as u8, n as u8))
}

// ── Interface size (ui-scale.ts) ─────────────────────────────────────────────

pub const UI_SCALE_STEPS: [u32; 8] = [80, 90, 100, 110, 125, 150, 175, 200];
pub const UI_SCALE_DEFAULT: u32 = 100;
/// The renderer's layout floor in CSS px, and the window minimum at 100 % (ui-scale.ts).
pub const LAYOUT_MIN_CSS: (u32, u32) = (1000, 600);
pub const BASE_WINDOW_MIN: (u32, u32) = (1000, 720);

pub fn is_ui_scale_step(v: u32) -> bool {
    UI_SCALE_STEPS.contains(&v)
}

pub fn parse_stored_ui_scale(raw: Option<&str>) -> u32 {
    match raw {
        Some(s) if (2..=3).contains(&s.len()) && s.chars().all(|c| c.is_ascii_digit()) => s.parse().ok().filter(|n| is_ui_scale_step(*n)).unwrap_or(UI_SCALE_DEFAULT),
        _ => UI_SCALE_DEFAULT,
    }
}

fn layout_px(css: u32, percent: u32) -> u32 {
    (css * percent).div_ceil(100)
}

/// Minimum window size (logical px) for an effective scale.
pub fn min_window_size_for(percent: u32) -> (u32, u32) {
    (BASE_WINDOW_MIN.0.max(layout_px(LAYOUT_MIN_CSS.0, percent)), BASE_WINDOW_MIN.1.max(layout_px(LAYOUT_MIN_CSS.1, percent)))
}

/// The largest step whose layout floor fits the display's work area (logical px); never below 100.
pub fn max_scale_for_work_area(w: u32, h: u32) -> u32 {
    let mut best = UI_SCALE_DEFAULT;
    for s in UI_SCALE_STEPS {
        if s > UI_SCALE_DEFAULT && layout_px(LAYOUT_MIN_CSS.0, s) <= w && layout_px(LAYOUT_MIN_CSS.1, s) <= h {
            best = s;
        }
    }
    best
}

pub fn effective_ui_scale(stored: u32, max: u32) -> u32 {
    (if is_ui_scale_step(stored) { stored } else { UI_SCALE_DEFAULT }).min(max)
}

/// Ctrl/Cmd + = / - / 0 (ui-scale.ts stepUiScale).
pub fn step_ui_scale(stored: u32, action: &str, max: u32) -> u32 {
    if action == "reset" {
        return UI_SCALE_DEFAULT;
    }
    let shown = effective_ui_scale(stored, max);
    let i = UI_SCALE_STEPS.iter().position(|s| *s == shown).unwrap_or(2);
    if action == "in" {
        let next = UI_SCALE_STEPS[(i + 1).min(UI_SCALE_STEPS.len() - 1)];
        return if next <= max { next } else { shown };
    }
    UI_SCALE_STEPS[i.saturating_sub(1)]
}

/// ui-scale.ts growBoundsToFit: grow (and pull back on screen) a window smaller than `min`.
/// Rects are (x, y, w, h) in logical px. None when it already fits.
pub fn grow_bounds_to_fit(b: (i32, i32, u32, u32), min: (u32, u32), work: (i32, i32, u32, u32)) -> Option<(i32, i32, u32, u32)> {
    if b.2 >= min.0 && b.3 >= min.1 {
        return None;
    }
    let w = b.2.max(min.0).min(work.2);
    let h = b.3.max(min.1).min(work.3);
    let x = work.0.max(b.0.min(work.0 + work.2 as i32 - w as i32));
    let y = work.1.max(b.1.min(work.1 + work.3 as i32 - h as i32));
    Some((x, y, w, h))
}

/// The `{ percent, effective, max, source }` the renderer gets.
pub fn ui_scale_state(stored: u32, max: u32, source: &str) -> Value {
    json!({ "percent": stored, "effective": effective_ui_scale(stored, max), "max": max, "source": source })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload() -> Value {
        json!({
            "id": "my-theme_1",
            "theme": { "v": 1, "base": "light", "glow": true, "colors": {
                "bg": "#AABBCC", "panel": "#112233", "surface": "#445566", "text": "#778899", "muted": "#ABCDEF",
                "accent": "#FEDCBA", "onAccent": "#000000", "danger": "#FF0000", "border": "#00FF00" } },
            "boot": {
                "abyss": "#010203", "deep": "#010203", "surface": "#010203", "border": "#010203", "sink": "#010203",
                "lume": "#010203", "lumeHi": "#010203", "lumeDeep": "#010203", "glow": "#010203", "ok": "#010203",
                "text": "#010203", "muted": "#010203", "faint": "#010203", "windowBackground": "#a1b2c3", "card": "#010203",
                "titleBar": { "color": "#a1b2c3", "symbolColor": "#ffffff" },
                "gradient": ["#000000", "#111111", "#222222"] }
        })
    }

    #[test]
    fn custom_payload_validates_and_normalises_like_the_ts() {
        let p = parse_custom_boot_payload(&payload()).unwrap();
        assert_eq!(p["theme"]["colors"]["bg"], "#aabbcc");
        assert_eq!(p["boot"]["windowBackground"], "#A1B2C3");
        assert_eq!(p["boot"]["titleBar"]["symbolColor"], "#FFFFFF");
        // the same JSON as a stored string
        assert_eq!(parse_custom_boot_payload(&json!(payload().to_string())), Some(p));
    }

    #[test]
    fn custom_payload_refusals() {
        let mut bad = payload();
        bad["theme"]["colors"]["extra"] = json!("#000000");
        assert!(parse_custom_boot_payload(&bad).is_none(), "unknown knob");
        let mut bad = payload();
        bad["boot"]["deep"] = json!("red");
        assert!(parse_custom_boot_payload(&bad).is_none(), "not #rrggbb");
        let mut bad = payload();
        bad["id"] = json!("has space");
        assert!(parse_custom_boot_payload(&bad).is_none());
        let mut bad = payload();
        bad["theme"]["v"] = json!(2);
        assert!(parse_custom_boot_payload(&bad).is_none());
        let mut bad = payload();
        bad["boot"]["gradient"] = json!(["#000000"]);
        assert!(parse_custom_boot_payload(&bad).is_none());
        assert!(parse_custom_boot_payload(&json!("x".repeat(5000))).is_none(), "oversized");
        assert!(parse_custom_boot_payload(&json!("{not json")).is_none());
    }

    #[test]
    fn device_state_resolution() {
        assert_eq!(device_theme_state(None, None, true, false), json!({ "id": "dark", "pref": "dark" }));
        assert_eq!(device_theme_state(Some("light"), None, true, false), json!({ "id": "light", "pref": "light" }));
        assert_eq!(device_theme_state(Some("system"), None, false, false), json!({ "id": "light", "pref": "system" }));
        assert_eq!(device_theme_state(Some("system"), None, true, true), json!({ "id": "hc-dark", "pref": "system" }));
        assert_eq!(device_theme_state(Some("system"), None, false, true), json!({ "id": "hc-light", "pref": "system" }));
        assert_eq!(device_theme_state(Some("bogus"), None, true, false), json!({ "id": "dark", "pref": "dark" }));
        // custom without a valid copy -> default built-in, never half-painted
        assert_eq!(device_theme_state(Some("custom"), Some("{}"), true, false), json!({ "id": "dark", "pref": "dark" }));
        let s = device_theme_state(Some("custom"), Some(&payload().to_string()), true, false);
        assert_eq!((s["id"].as_str(), s["pref"].as_str()), (Some("light"), Some("custom")));
        assert_eq!(colors_for_state(&s).window_background, "#A1B2C3");
        assert_eq!(colors_for_state(&json!({ "id": "midnight", "pref": "midnight" })).window_background, "#000000");
    }

    #[test]
    fn ui_scale_rules() {
        assert_eq!(parse_stored_ui_scale(Some("125")), 125);
        assert_eq!(parse_stored_ui_scale(Some("123")), 100);
        assert_eq!(parse_stored_ui_scale(Some("0125")), 100);
        assert_eq!(parse_stored_ui_scale(None), 100);
        // 1920x1040 work area: 175 fits (1750x1050? no: height 1050 > 1040) -> 150
        assert_eq!(max_scale_for_work_area(1920, 1040), 150);
        assert_eq!(max_scale_for_work_area(2560, 1400), 200);
        assert_eq!(max_scale_for_work_area(1280, 680), 110, "1100x660 fits");
        assert_eq!(max_scale_for_work_area(1280, 650), 100);
        assert_eq!(effective_ui_scale(200, 150), 150);
        assert_eq!(step_ui_scale(100, "in", 150), 110);
        assert_eq!(step_ui_scale(150, "in", 150), 150);
        assert_eq!(step_ui_scale(200, "out", 150), 125, "steps from what is shown");
        assert_eq!(step_ui_scale(80, "out", 150), 80);
        assert_eq!(step_ui_scale(175, "reset", 200), 100);
        assert_eq!(min_window_size_for(100), (1000, 720));
        assert_eq!(min_window_size_for(150), (1500, 900));
        assert_eq!(grow_bounds_to_fit((100, 100, 1200, 800), (1000, 720), (0, 0, 1920, 1040)), None);
        assert_eq!(grow_bounds_to_fit((900, 500, 1200, 800), (1500, 900), (0, 0, 1920, 1040)), Some((420, 140, 1500, 900)));
        assert_eq!(ui_scale_state(200, 150, "set"), json!({ "percent": 200, "effective": 150, "max": 150, "source": "set" }));
    }
    #[test]
    fn night_dive_darkens_only_built_in_dark() {
        let dark = json!({ "id": "dark", "pref": "dark" });
        assert_eq!(night_dive_colors(&dark, true, false).title_bar, NIGHT_DIVE_TITLE_BAR);
        assert_eq!(night_dive_colors(&dark, true, false).symbol, "#F4F7FF");
        assert_eq!(night_dive_colors(&dark, true, false).window_background, "#0B0F1E");
        assert_eq!(night_dive_colors(&dark, false, false).title_bar, "#0B0F1E");
        assert_eq!(night_dive_colors(&dark, true, true).title_bar, "#0B0F1E");
        let light = json!({ "id": "light", "pref": "system" });
        assert_eq!(night_dive_colors(&light, true, false).title_bar, "#FFF8EE");
        let custom = json!({ "id": "dark", "pref": "custom", "custom": { "boot": { "windowBackground": "#0B0F1E", "titleBar": { "color": "#0B0F1E", "symbolColor": "#F4F7FF" } } } });
        assert_eq!(night_dive_colors(&custom, true, false).title_bar, "#0B0F1E");
    }

}
