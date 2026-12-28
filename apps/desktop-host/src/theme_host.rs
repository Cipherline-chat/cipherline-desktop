//! Theme + interface size on the host: Electron main.ts's `theme:*` / `ui-scale:*` handlers
//! (electron/theme-boot.ts, theme-custom-boot.ts, ui-scale.ts), over `cl_host::theme`'s pure rules.
//!
//! - The stored preference / custom copy live in the vault under Electron's SecureStore keys
//!   (`theme`, `themeCustom`, `uiScale`); a failed write applies for this session only, like Electron.
//! - The host paints what Electron's main paints: the window background and the caption buttons
//!   (here the shim's, recoloured through the `cl:window-colors` event).
//! - Boot: the preload's synchronous `theme:get-sync` becomes `GET /__cl/boot-theme` on the
//!   renderer's own server (static_server.rs) plus an init-script snapshot for the dev server.
//! - `system` follows the OS live (WindowEvent::ThemeChanged, plus Windows High Contrast).

use cl_host::theme::{self as th, WindowColors};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

type Shared = Arc<Mutex<cl_host::bridge::Engine>>;

struct State {
    session_pref: Option<String>,
    session_custom: Option<String>,
    preview: bool,
    /// The renderer's night dive is on screen (main.ts NightDiveState): memory only.
    night: bool,
    ui_scale: Option<u32>,
    ui_max: u32,
    ui_last_sent: (u32, u32),
    /// What the window was last given (minimum size, zoom %): a display re-check that changes
    /// neither leaves the window alone. Setting the minimum re-applies the window's size
    /// (tao: SetWindowPos + full repaint) and the zoom re-lays out the page.
    ui_applied: Option<((u32, u32), u32)>,
}

static STATE: Mutex<State> = Mutex::new(State { session_pref: None, session_custom: None, preview: false, night: false, ui_scale: None, ui_max: 200, ui_last_sent: (0, 0), ui_applied: None });

fn system_dark(app: &AppHandle) -> bool {
    crate::main_window(app).and_then(|w| w.theme().ok()).map(|t| t != tauri::Theme::Light).unwrap_or_else(registry_dark)
}

/// Before the window exists: Windows' "Choose your app mode" (what nativeTheme reads).
#[cfg(windows)]
fn registry_dark() -> bool {
    use windows::core::w;
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
    let mut v: u32 = 1;
    let mut n = std::mem::size_of::<u32>() as u32;
    let r = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"), w!("AppsUseLightTheme"), RRF_RT_REG_DWORD, None, Some(&mut v as *mut u32 as *mut _), Some(&mut n))
    };
    !(r.is_ok() && v == 1)
}
#[cfg(not(windows))]
fn registry_dark() -> bool {
    true
}

#[cfg(windows)]
fn system_more_contrast() -> bool {
    use windows::Win32::UI::Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW};
    use windows::Win32::UI::WindowsAndMessaging::{SystemParametersInfoW, SPI_GETHIGHCONTRAST, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS};
    let mut hc = HIGHCONTRASTW { cbSize: std::mem::size_of::<HIGHCONTRASTW>() as u32, ..Default::default() };
    let ok = unsafe { SystemParametersInfoW(SPI_GETHIGHCONTRAST, hc.cbSize, Some(&mut hc as *mut _ as *mut _), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0)) };
    ok.is_ok() && hc.dwFlags.contains(HCF_HIGHCONTRASTON)
}
#[cfg(not(windows))]
fn system_more_contrast() -> bool {
    false
}

/// main.ts deviceThemeState(): session choice first (a locked store still shows it), else the vault.
pub fn device_state(app: &AppHandle, engine: &Shared) -> Value {
    let (sp, sc) = {
        let s = STATE.lock().unwrap();
        (s.session_pref.clone(), s.session_custom.clone())
    };
    let (dark, hc) = (system_dark(app), system_more_contrast());
    if let Some(p) = sp {
        return th::device_theme_state(Some(&p), sc.as_deref(), dark, hc);
    }
    let e = engine.lock();
    let (p, c) = match &e {
        Ok(e) => (e.vault.get(th::THEME_STORE_KEY).map(str::to_owned), e.vault.get(th::THEME_CUSTOM_STORE_KEY).map(str::to_owned)),
        Err(_) => (None, None),
    };
    th::device_theme_state(p.as_deref(), c.as_deref(), dark, hc)
}

/// The JSON the boot ask returns, kept current for the renderer server's `/__cl/boot-theme`.
fn publish_boot(state: &Value) {
    cl_host::static_server::set_boot_theme(state.to_string());
}

/// The colours for `state` with the night dive applied (night-dive-chrome.ts titleBarColoursFor).
fn colors(state: &Value) -> WindowColors {
    let (night, preview) = {
        let s = STATE.lock().unwrap();
        (s.night, s.preview)
    };
    th::night_dive_colors(state, night, preview)
}

fn paint(app: &AppHandle, c: &WindowColors) {
    if let Some(w) = crate::main_window(app) {
        if let Some((r, g, b)) = th::parse_hex_rgb(&c.window_background) {
            let _ = w.set_background_color(Some(tauri::window::Color(r, g, b, 0xFF)));
        }
    }
    let _ = app.emit("cl:window-colors", json!({ "color": c.title_bar, "symbolColor": c.symbol }));
}

/// paintWindowTheme(): repaint (unless a preview is up) and tell the renderer.
fn changed(app: &AppHandle, state: &Value) {
    publish_boot(state);
    if !STATE.lock().unwrap().preview {
        paint(app, &colors(state));
    }
    let _ = app.emit("cl:theme-changed", state);
}

/// Window creation: the colours to start with (Electron paints before `new BrowserWindow`)
/// and the init-script snapshot of the boot state.
pub fn initial(app: &AppHandle, engine: &Shared) -> (WindowColors, String) {
    let state = device_state(app, engine);
    publish_boot(&state);
    (colors(&state), format!("window.__clBootTheme={};\n", state))
}

/// After the window exists: paint the caption buttons too (the shim asks once it has mounted them).
pub fn on_ready(app: &AppHandle, engine: &Shared) {
    let state = device_state(app, engine);
    publish_boot(&state);
    paint(app, &colors(&state));
}

/// A page (re)load ends a live preview (main.ts `theme:get-sync`): the page boots in the stored theme.
/// It also drops the night-dive flag: the new page announces its own (main.ts nightDive.reset()).
pub fn on_page_load(app: &AppHandle, engine: &Shared) {
    let (was, night_was) = {
        let mut s = STATE.lock().unwrap();
        (std::mem::replace(&mut s.preview, false), std::mem::replace(&mut s.night, false))
    };
    if was || night_was {
        paint(app, &colors(&device_state(app, engine)));
    }
}

/// nativeTheme 'updated': only a `system` preference follows the OS.
pub fn on_system_theme_changed(app: &AppHandle, engine: &Shared) {
    let state = device_state(app, engine);
    if state["pref"] == "system" {
        changed(app, &state);
    }
}

// ── interface size ──────────────────────────────────────────────────────────

fn stored_scale(engine: &Shared) -> u32 {
    if let Some(s) = STATE.lock().unwrap().ui_scale {
        return s;
    }
    let raw = engine.lock().ok().and_then(|e| e.vault.get(th::UI_SCALE_STORE_KEY).map(str::to_owned));
    let s = th::parse_stored_ui_scale(raw.as_deref());
    STATE.lock().unwrap().ui_scale = Some(s);
    s
}

fn write_scale(engine: &Shared, percent: u32) {
    STATE.lock().unwrap().ui_scale = Some(percent);
    if let Ok(mut e) = engine.lock() {
        let _ = e.vault.set(th::UI_SCALE_STORE_KEY, &percent.to_string());
    }
}

/// A new window minimum waits here while the window is maximized / fullscreen / minimized.
static MIN_GATE: Mutex<cl_host::window_geom::MinSizeGate> = Mutex::new(cl_host::window_geom::MinSizeGate::EMPTY);

fn is_normal(w: &tauri::WebviewWindow) -> bool {
    !w.is_maximized().unwrap_or(false) && !w.is_fullscreen().unwrap_or(false) && !w.is_minimized().unwrap_or(false)
}

/// The main window was resized (maximize, restore, snap, fullscreen): once it is a normal window
/// again, apply a minimum that was held while it was not. Off the event callback, like every other
/// min-size change (it resizes the window, which reports a resize).
pub fn on_window_state_change(app: &AppHandle) {
    let Some(w) = crate::main_window(app) else { return };
    let Some((mw, mh)) = MIN_GATE.lock().unwrap().on_state_change(is_normal(&w)) else { return };
    std::thread::spawn(move || {
        // checked again: it may have been maximized again in between
        if is_normal(&w) {
            let _ = w.set_min_size(Some(tauri::LogicalSize::new(mw as f64, mh as f64)));
        } else {
            let _ = MIN_GATE.lock().unwrap().request((mw, mh), false);
        }
    });
}

/// ui-scale.ts apply(): clamp to the display, raise the minimum, grow the window if it is
/// now too small (not when maximized / fullscreen), set the zoom, report a change.
pub fn apply_ui_scale(app: &AppHandle, engine: &Shared, source: &str) -> Value {
    let stored = stored_scale(engine);
    if let Some(w) = crate::main_window(app) {
        let sf = w.scale_factor().unwrap_or(1.0);
        let mon = w.current_monitor().ok().flatten().or_else(|| w.primary_monitor().ok().flatten());
        if let Some(m) = mon {
            let wa = m.work_area();
            let work = ((wa.position.x as f64 / sf) as i32, (wa.position.y as f64 / sf) as i32, (wa.size.width as f64 / sf) as u32, (wa.size.height as f64 / sf) as u32);
            let max = th::max_scale_for_work_area(work.2, work.3);
            STATE.lock().unwrap().ui_max = max;
            let eff = th::effective_ui_scale(stored, max);
            let (mw, mh) = th::min_window_size_for(eff);
            // A display re-check that changes nothing touches nothing (it used to resize and re-zoom
            // the window every 300 ms of a drag: the lag the owner saw moving the window).
            let unchanged = source == "display" && STATE.lock().unwrap().ui_applied == Some(((mw, mh), eff));
            STATE.lock().unwrap().ui_applied = Some(((mw, mh), eff));
            if !unchanged {
                // Never while maximized / fullscreen / minimized: tao's min-size re-check resizes the
                // window and that un-maximizes it (held, applied on restore: on_window_state_change).
                if let Some((aw, ah)) = MIN_GATE.lock().unwrap().request((mw, mh), is_normal(&w)) {
                    let _ = w.set_min_size(Some(tauri::LogicalSize::new(aw as f64, ah as f64)));
                }
            }
            if !w.is_maximized().unwrap_or(false) && !w.is_fullscreen().unwrap_or(false) {
                if let (Ok(p), Ok(s)) = (w.outer_position(), w.inner_size()) {
                    let b = ((p.x as f64 / sf) as i32, (p.y as f64 / sf) as i32, (s.width as f64 / sf) as u32, (s.height as f64 / sf) as u32);
                    if let Some((x, y, gw, gh)) = th::grow_bounds_to_fit(b, (mw, mh), work) {
                        let _ = w.set_size(tauri::LogicalSize::new(gw as f64, gh as f64));
                        let _ = w.set_position(tauri::LogicalPosition::new(x as f64, y as f64));
                    }
                }
            }
            if !unchanged {
                let _ = w.set_zoom(eff as f64 / 100.0);
                crate::call_popout_host::set_zoom(app, eff);
            }
        }
    }
    let (max, last) = {
        let s = STATE.lock().unwrap();
        (s.ui_max, s.ui_last_sent)
    };
    let state = th::ui_scale_state(stored, max, source);
    let now = (state["effective"].as_u64().unwrap_or(100) as u32, max);
    if source != "init" && (source != "display" || now != last) {
        let _ = app.emit("cl:ui-scale-changed", &state);
    }
    STATE.lock().unwrap().ui_last_sent = now;
    state
}

pub fn action(app: &AppHandle, engine: &Shared, action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    let arg = || args.first().cloned().unwrap_or(Value::Null);
    Some(match action {
        "themeGet" => Ok(device_state(app, engine)),
        "themeSet" => (|| {
            let pref = arg();
            let pref = pref.as_str().filter(|p| th::is_boot_theme_preference(p)).ok_or("theme:set expects a built-in theme id or system")?.to_owned();
            if let Ok(mut e) = engine.lock() {
                let _ = e.vault.set(th::THEME_STORE_KEY, &pref);
            }
            STATE.lock().unwrap().session_pref = Some(pref);
            let state = device_state(app, engine);
            changed(app, &state);
            Ok(state)
        })(),
        "themeSetCustom" => (|| {
            let custom = th::parse_custom_boot_payload(&arg()).ok_or("theme:set-custom expects a valid custom theme")?;
            let json = custom.to_string();
            if let Ok(mut e) = engine.lock() {
                let _ = e.vault.set(th::THEME_CUSTOM_STORE_KEY, &json).and_then(|_| e.vault.set(th::THEME_STORE_KEY, th::CUSTOM_THEME_PREF));
            }
            {
                let mut s = STATE.lock().unwrap();
                s.session_pref = Some(th::CUSTOM_THEME_PREF.into());
                s.session_custom = Some(json);
            }
            let state = device_state(app, engine);
            changed(app, &state);
            Ok(state)
        })(),
        // Paint from a payload, STORE NOTHING, send no theme:changed.
        "themePreview" => (|| {
            let custom = th::parse_custom_boot_payload(&arg()).ok_or("theme:preview expects a valid custom theme")?;
            STATE.lock().unwrap().preview = true;
            paint(app, &th::colors_for_state(&json!({ "custom": custom })));
            Ok(json!(true))
        })(),
        "themePreviewEnd" => {
            let was = std::mem::replace(&mut STATE.lock().unwrap().preview, false);
            if was {
                paint(app, &colors(&device_state(app, engine)));
            }
            Ok(json!(was))
        }
        // window:night-dive: exactly true / false (parseNightDivePayload), anything else rejected.
        "setNightDive" => (|| {
            let on = arg().as_bool().ok_or("window:night-dive expects a boolean")?;
            let changed = std::mem::replace(&mut STATE.lock().unwrap().night, on) != on;
            if changed && !STATE.lock().unwrap().preview {
                paint(app, &colors(&device_state(app, engine)));
            }
            Ok(Value::Null)
        })(),
        "windowColors" => {
            on_ready(app, engine);
            Ok(Value::Null)
        }
        "uiScaleGet" => {
            let (stored, max) = (stored_scale(engine), STATE.lock().unwrap().ui_max);
            Ok(th::ui_scale_state(stored, max, "init"))
        }
        "uiScaleSet" => (|| {
            let p = arg().as_u64().map(|n| n as u32).filter(|n| th::is_ui_scale_step(*n)).ok_or("ui-scale:set expects a UI scale step")?;
            write_scale(engine, p);
            Ok(apply_ui_scale(app, engine, "set"))
        })(),
        // Ctrl/Cmd + = / - / 0 (page-zoom-lock.ts onShortcut).
        "uiScaleStep" => (|| {
            let a = arg();
            let a = a.as_str().filter(|a| matches!(*a, "in" | "out" | "reset")).ok_or("uiScaleStep expects in | out | reset")?;
            let max = STATE.lock().unwrap().ui_max;
            write_scale(engine, th::step_ui_scale(stored_scale(engine), a, max));
            Ok(apply_ui_scale(app, engine, "shortcut"))
        })(),
        _ => return None,
    })
}

/// Re-check the display maximum after a move / display change. Windows reports a move for
/// every step of a drag: only a move onto another display (or a new scale / work area) is
/// news, and the check runs once, 300 ms after the last such event, like Electron's
/// `moved` + debounced recheck (main.ts). Never on every step of a drag.
pub fn on_moved(app: &AppHandle) {
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    /// The display last seen: work area (x, y, w, h) + scale factor bits.
    type Display = (i32, i32, u32, u32, u64);
    static LAST_DISPLAY: Mutex<Option<Display>> = Mutex::new(None);
    static GEN: AtomicU64 = AtomicU64::new(0);
    static PENDING: AtomicBool = AtomicBool::new(false);
    let Some(w) = crate::main_window(app) else { return };
    let key = w.current_monitor().ok().flatten().map(|m| {
        let wa = m.work_area();
        (wa.position.x, wa.position.y, wa.size.width, wa.size.height, m.scale_factor().to_bits())
    });
    {
        let mut last = LAST_DISPLAY.lock().unwrap();
        if key.is_some() && *last == key {
            return;
        }
        *last = key;
    }
    GEN.fetch_add(1, Ordering::SeqCst);
    if PENDING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let mut seen = GEN.load(Ordering::SeqCst);
        loop {
            std::thread::sleep(std::time::Duration::from_millis(300));
            let now = GEN.load(Ordering::SeqCst);
            if now == seen {
                break;
            }
            seen = now;
        }
        PENDING.store(false, Ordering::SeqCst);
        if let Some(engine) = app.try_state::<Shared>() {
            apply_ui_scale(&app, engine.inner(), "display");
        }
    });
}
