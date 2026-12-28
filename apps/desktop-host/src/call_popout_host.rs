//! The call pop-out window on Windows (docs/plans/call-popout-2026-12-26.md; Electron: electron/call-popout.ts).
//!
//! The window is an EMPTY page of the app's own renderer (`window.open('about:blank')`), drawn into by the page in the main
//! window. Keys, tokens, the LiveKit room and every decrypted frame stay in that one renderer process; nothing of a call
//! crosses this file. This file lets exactly that window through (rules: `cl_host::call_popout`), gives it nothing it does
//! not need, places it, and closes it with the page it belongs to.
//!
//! No host command can be called from it: `capabilities/` names no window called `call-popout`, and every command is
//! ACL-gated (build.rs).
//!
//! Two handlers see the main page's `window.open`. Tauri's (`on_new_window`) can create the window but is told neither the
//! name nor the frame; WebView2's own event has both. wry registers its handler first and runs Tauri's later, from the
//! message loop (it takes a deferral), so [`watch`] has judged a request before [`decide`] is asked about it. Requests for
//! an empty page are judged and answered in order, one answer each; any other address is refused without looking. No
//! verdict waiting = refused.
use cl_host::call_popout::{self as rules, Place, Places, Ticket};
use cl_host::html_fullscreen::HtmlFullscreen;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::webview::{NewWindowFeatures, NewWindowResponse, WebviewWindowBuilder};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow};

pub const LABEL: &str = "call-popout";
const FILE: &str = "call-popout.json";
const SAVE_MS: u64 = 500;

static TICKET: Mutex<Option<Ticket>> = Mutex::new(None);
/// One verdict per request for an empty page, oldest first.
static JUDGED: Mutex<VecDeque<bool>> = Mutex::new(VecDeque::new());
/// The same, for every other address: allowed only as a bank's sign-in from Stripe's frame (pay_window_host.rs).
static JUDGED_PAY: Mutex<VecDeque<bool>> = Mutex::new(VecDeque::new());
static PLACES: Mutex<Option<Places>> = Mutex::new(None);
static FULL: Mutex<Option<HtmlFullscreen>> = Mutex::new(None);
static SAVE_AT: AtomicU64 = AtomicU64::new(0);
/// Read by memory_host: a minimized app window still draws this one, so its renderer keeps its memory.
static OPEN: AtomicBool = AtomicBool::new(false);
/// On until the renderer has said otherwise, like the main window itself.
static PROTECTED: AtomicBool = AtomicBool::new(true);
/// Interface size in percent.
static ZOOM: AtomicU64 = AtomicU64::new(100);

pub fn is_open() -> bool {
    OPEN.load(Ordering::SeqCst)
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(LABEL)
}

fn places<R>(f: impl FnOnce(&mut Places) -> R) -> R {
    let mut g = PLACES.lock().unwrap_or_else(|e| e.into_inner());
    let p = g.get_or_insert_with(|| {
        let raw = std::fs::read(crate::storage_host::data_dir().join(FILE)).ok();
        raw.and_then(|b| serde_json::from_slice::<Value>(&b).ok()).map(|v| Places::parse(&v)).unwrap_or_default()
    });
    f(p)
}

fn write() {
    let v = places(|p| p.to_json());
    // Best effort: without it the window opens at its default place next time.
    let _ = std::fs::write(crate::storage_host::data_dir().join(FILE), v.to_string());
}

fn state(app: &AppHandle) -> Value {
    json!({
        "open": is_open(),
        "alwaysOnTop": places(|p| p.always_on_top),
        "maximized": window(app).is_some_and(|w| w.is_maximized().unwrap_or(false)),
    })
}

fn tell(app: &AppHandle) {
    let _ = app.emit_to("main", "cl:call-popout", state(app));
}

/// The bridge's three calls (shim `callPopout`). None = not one of ours.
pub fn action(app: &AppHandle, action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    Some(match action {
        "callPopoutTicket" => {
            use base64::Engine as _;
            use rand_core::RngCore;
            let mut raw = [0u8; 18];
            rand_core::OsRng.fill_bytes(&mut raw);
            let name = format!("{}{}", rules::TICKET_PREFIX, base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(raw));
            *TICKET.lock().unwrap_or_else(|e| e.into_inner()) = Some(Ticket { name: name.clone(), at: crate::now_ms_u64() });
            Ok(json!(name))
        }
        "callPopoutState" => Ok(state(app)),
        "callPopoutControl" => {
            match args.first().and_then(Value::as_str) {
                Some("close") => close(app, "asked"),
                Some("always-on-top") => {
                    let on = args.get(1).and_then(Value::as_bool).unwrap_or(false);
                    places(|p| p.always_on_top = on);
                    write();
                    if let Some(w) = window(app) {
                        let _ = w.set_always_on_top(on);
                    }
                    tell(app);
                }
                Some(what @ ("show" | "show-app")) => {
                    if let Some(w) = if what == "show" { window(app) } else { crate::main_window(app) } {
                        let _ = w.unminimize();
                        let _ = w.show();
                        let _ = w.set_focus();
                    }
                }
                _ => return Some(Err("callPopoutControl: unknown".into())),
            }
            Ok(Value::Null)
        }
        _ => return None,
    })
}

pub fn close(app: &AppHandle, why: &str) {
    TICKET.lock().unwrap_or_else(|e| e.into_inner()).take();
    if let Some(w) = window(app) {
        cl_host::hlog!("call pop-out: closed ({why})");
        save(&w);
        let _ = w.destroy();
    }
}

pub fn set_content_protected(app: &AppHandle, on: bool) {
    PROTECTED.store(on, Ordering::SeqCst);
    if let Some(w) = window(app) {
        let _ = w.set_content_protected(on);
    }
}

pub fn set_zoom(app: &AppHandle, percent: u32) {
    ZOOM.store(percent as u64, Ordering::SeqCst);
    if let Some(w) = window(app) {
        let _ = w.set_zoom(percent as f64 / 100.0);
    }
}

/// The same question in both handlers, so that their queue never slips by one.
fn blank(url: &tauri::Url) -> bool {
    url.as_str() == rules::URL
}

/// Tauri's answer to a page's `window.open`: the pop-out if [`watch`] has just allowed it, otherwise nothing opens.
pub fn decide(app: &AppHandle, url: &tauri::Url, features: NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    if !blank(url) {
        let bank = JUDGED_PAY.lock().unwrap_or_else(|e| e.into_inner()).pop_front().unwrap_or(false);
        return if bank { crate::pay_window_host::popup(app, url, features) } else { NewWindowResponse::Deny };
    }
    let allowed = JUDGED.lock().unwrap_or_else(|e| e.into_inner()).pop_front().unwrap_or(false);
    if !allowed || window(app).is_some() {
        return NewWindowResponse::Deny;
    }
    match build(app, features) {
        Ok(window) => NewWindowResponse::Create { window },
        Err(e) => {
            cl_host::hlog!("call pop-out: could not open ({e})");
            NewWindowResponse::Deny
        }
    }
}

/// The monitors as the rules see them: a key, the usable size in that monitor's own pixels, where the app is.
fn monitors(app: &AppHandle) -> Vec<(rules::Display, tauri::Monitor)> {
    let all = app.available_monitors().unwrap_or_default();
    let screens: Vec<rules::Screen> = all
        .iter()
        .map(|m| rules::Screen { label: m.name().cloned().unwrap_or_default(), x: m.position().x, y: m.position().y, width: m.size().width, height: m.size().height })
        .collect();
    let home = crate::main_window(app).and_then(|w| w.current_monitor().ok().flatten()).map(|m| *m.position());
    rules::display_keys(&screens)
        .into_iter()
        .zip(all)
        .map(|(key, m)| {
            let (sf, wa) = (m.scale_factor(), m.work_area());
            let work = rules::Size { width: wa.size.width as f64 / sf, height: wa.size.height as f64 / sf };
            (rules::Display { key, work, app: home == Some(*m.position()) }, m)
        })
        .collect()
}

fn build(app: &AppHandle, features: NewWindowFeatures) -> tauri::Result<WebviewWindow> {
    let blank: tauri::Url = rules::URL.parse().map_err(|_| tauri::Error::WindowNotFound)?;
    let w = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(blank))
        // The opener's own environment: the same browser process, profile and arguments.
        .window_features(features)
        .title("Cipherline call")
        // Windows draws the title bar here: its buttons, snapping and dragging work without any script or permission.
        .decorations(true)
        .theme(Some(tauri::Theme::Dark))
        .background_color(tauri::window::Color(0x05, 0x07, 0x0F, 0xFF))
        .min_inner_size(rules::MIN.0, rules::MIN.1)
        .inner_size(rules::DEFAULT.0, rules::DEFAULT.1)
        .always_on_top(places(|p| p.always_on_top))
        .content_protected(PROTECTED.load(Ordering::SeqCst))
        .visible(false)
        .on_navigation(|u| u.as_str() == rules::URL)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    *FULL.lock().unwrap_or_else(|e| e.into_inner()) = None;
    let all = monitors(app);
    let displays: Vec<rules::Display> = all.iter().map(|(d, _)| d.clone()).collect();
    if let Some((key, p)) = places(|s| rules::choose(s, &displays)) {
        if let Some((_, m)) = all.iter().find(|(d, _)| d.key == key) {
            let (sf, at) = (m.scale_factor(), m.work_area().position);
            // The place first: the size is then in that monitor's pixels.
            let _ = w.set_position(tauri::PhysicalPosition::new(at.x + (p.x * sf).round() as i32, at.y + (p.y * sf).round() as i32));
            let _ = w.set_size(tauri::PhysicalSize::new((p.width * sf).round() as u32, (p.height * sf).round() as u32));
        }
        if p.maximized {
            let _ = w.maximize();
        }
    }
    let _ = w.set_zoom(ZOOM.load(Ordering::SeqCst) as f64 / 100.0);
    crate::no_form_memory(&w);
    crate::lock_browser_input(&w);
    restrict(&w);
    let (app2, w2) = (app.clone(), w.clone());
    w.on_window_event(move |e| match e {
        tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => save_soon(&w2),
        tauri::WindowEvent::CloseRequested { .. } => save(&w2),
        tauri::WindowEvent::Destroyed => {
            OPEN.store(false, Ordering::SeqCst);
            tell(&app2);
        }
        _ => {}
    });
    let _ = w.show();
    OPEN.store(true, Ordering::SeqCst);
    crate::memory_host::wake(app);
    // Said once WebView2 has taken the window, which happens right after this returns: from another thread, so that it
    // waits its turn on the message loop. The app's page waits for it, then for a page in the window that stays.
    let app3 = app.clone();
    std::thread::spawn(move || {
        let app4 = app3.clone();
        let _ = app3.run_on_main_thread(move || tell(&app4));
    });
    Ok(w)
}

fn save_soon(w: &WebviewWindow) {
    let at = crate::now_ms_u64() + SAVE_MS;
    if SAVE_AT.swap(at, Ordering::SeqCst) > crate::now_ms_u64() {
        return; // one waiter is enough: it looks at the newest time
    }
    let w = w.clone();
    std::thread::spawn(move || loop {
        let left = SAVE_AT.load(Ordering::SeqCst).saturating_sub(crate::now_ms_u64());
        if left == 0 {
            save(&w);
            tell(w.app_handle());
            return;
        }
        std::thread::sleep(Duration::from_millis(left));
    });
}

fn save(w: &WebviewWindow) {
    let full = FULL.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|f| f.active());
    if full || w.is_fullscreen().unwrap_or(true) || w.is_minimized().unwrap_or(true) {
        return;
    }
    let (Ok(at), Ok(size), Ok(Some(m))) = (w.outer_position(), w.inner_size(), w.current_monitor()) else { return };
    let Some((d, m)) = monitors(w.app_handle()).into_iter().find(|(_, x)| x.position() == m.position()) else { return };
    let (sf, corner) = (m.scale_factor(), m.work_area().position);
    let maximized = w.is_maximized().unwrap_or(false);
    places(|p| {
        let before = p.on.iter().find(|(k, _)| *k == d.key).map(|(_, p)| *p);
        let place = match (maximized, before) {
            // Maximized: keep the size it goes back to.
            (true, Some(b)) => Place { maximized, ..b },
            _ => Place { x: ((at.x - corner.x) as f64 / sf).round(), y: ((at.y - corner.y) as f64 / sf).round(), width: (size.width as f64 / sf).round(), height: (size.height as f64 / sf).round(), maximized },
        };
        p.remember(&d.key, place);
    });
    write();
}

/// Looks at every window the main page (or a frame in it) asks for, with the facts only WebView2 has.
#[cfg(windows)]
pub fn watch(main: &WebviewWindow) {
    let app = main.app_handle().clone();
    let _ = main.with_webview(move |wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        use windows::core::{Interface, BOOL, PWSTR};
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let mut token = Default::default();
        let r = core.add_NewWindowRequested(
            &webview2_com::NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut uri = PWSTR::null();
                args.Uri(&mut uri)?;
                let uri = webview2_com::take_pwstr(uri);
                if !uri.parse::<tauri::Url>().is_ok_and(|u| blank(&u)) {
                    // Only the frame's own address decides; an older runtime that cannot give it is a "no".
                    let source = args
                        .cast::<ICoreWebView2NewWindowRequestedEventArgs3>()
                        .and_then(|a| a.OriginalSourceFrameInfo())
                        .and_then(|i| {
                            let mut s = PWSTR::null();
                            i.Source(&mut s).map(|_| webview2_com::take_pwstr(s))
                        })
                        .unwrap_or_default();
                    JUDGED_PAY.lock().unwrap_or_else(|e| e.into_inner()).push_back(cl_host::pay_window::is_stripe_popup(&uri, &source));
                    return Ok(()); // decide() reads this answer
                }
                // Whatever fails from here on is a "no" in the queue: one answer per request, always.
                let facts = (|| {
                    let mut name = PWSTR::null();
                    args.cast::<ICoreWebView2NewWindowRequestedEventArgs2>().ok()?.Name(&mut name).ok()?;
                    let name = webview2_com::take_pwstr(name);
                    let (mut pos, mut size, mut bar) = (BOOL(1), BOOL(1), BOOL(1));
                    let f = args.WindowFeatures().ok()?;
                    f.HasPosition(&mut pos).ok()?;
                    f.HasSize(&mut size).ok()?;
                    f.ShouldDisplayToolbar(&mut bar).ok()?;
                    // Newer runtimes also say which frame asked: only the page itself may.
                    let main_frame = args
                        .cast::<ICoreWebView2NewWindowRequestedEventArgs3>()
                        .and_then(|a| a.OriginalSourceFrameInfo())
                        .and_then(|i| i.cast::<ICoreWebView2FrameInfo2>())
                        .and_then(|i| {
                            let mut kind = COREWEBVIEW2_FRAME_KIND::default();
                            i.FrameKind(&mut kind).map(|_| kind == COREWEBVIEW2_FRAME_KIND_MAIN_FRAME)
                        })
                        .unwrap_or(true);
                    Some((name, !bar.as_bool(), pos.as_bool() || size.as_bool(), main_frame))
                })();
                let allowed = facts.is_some_and(|(name, popup, placed, main_frame)| {
                    let mut held = TICKET.lock().unwrap_or_else(|e| e.into_inner());
                    let v = rules::open_verdict(&rules::Request { url: &uri, name: &name, popup, placed }, held.as_ref(), crate::now_ms_u64(), window(&app).is_some());
                    // One try per ticket, whatever came of it. A stranger's attempt does not use up ours.
                    if !matches!(v, rules::Verdict::NoTicket | rules::Verdict::WrongName) {
                        held.take();
                    }
                    if v != rules::Verdict::Allow || !main_frame {
                        cl_host::hlog!("window refused: {v:?}{}", if main_frame { "" } else { ", asked by a frame" });
                    }
                    v == rules::Verdict::Allow && main_frame
                });
                JUDGED.lock().unwrap_or_else(|e| e.into_inner()).push_back(allowed);
                Ok(())
            })),
            &mut token,
        );
        if r.is_err() {
            cl_host::hlog!("call pop-out: this WebView2 runtime gives no window events, so the pop-out stays closed");
        }
    });
}

/// The page in the pop-out asks the system for nothing (its microphone and camera are the main page's), and full screen is
/// the whole monitor the window is on.
#[cfg(windows)]
fn restrict(w: &WebviewWindow) {
    let win = w.clone();
    let _ = w.with_webview(move |wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let mut token = Default::default();
        let _ = core.add_PermissionRequested(
            &webview2_com::PermissionRequestedEventHandler::create(Box::new(|_, args| match args {
                Some(args) => args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY),
                None => Ok(()),
            })),
            &mut token,
        );
        let mut token = Default::default();
        let _ = core.add_ContainsFullScreenElementChanged(
            &webview2_com::ContainsFullScreenElementChangedEventHandler::create(Box::new(move |sender, _| {
                let Some(sender) = sender else { return Ok(()) };
                let mut on = windows::core::BOOL::default();
                sender.ContainsFullScreenElement(&mut on)?;
                fullscreen(&win, on.as_bool());
                Ok(())
            })),
            &mut token,
        );
    });
}

/// main.rs `html_fullscreen_changed` for this window: its own memory of what to go back to.
#[cfg(windows)]
fn fullscreen(w: &WebviewWindow, on: bool) {
    use cl_host::html_fullscreen::{restore_plan, SETTLE_MS};
    let with = |f: &mut dyn FnMut(&mut HtmlFullscreen)| f(FULL.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HtmlFullscreen::default));
    if on {
        let Some(now) = crate::fs_facts(w) else { return };
        let mut acts = vec![];
        with(&mut |h| acts = h.enter(now));
        crate::fs_apply(w, &acts);
        return;
    }
    let mut left = None;
    with(&mut |h| left = h.leave());
    let Some((acts, pre)) = left else { return };
    crate::fs_apply(w, &acts);
    let w = w.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(SETTLE_MS));
        if let Some(now) = crate::fs_facts(&w) {
            crate::fs_apply(&w, &restore_plan(&pre, &now));
        }
        if let Some(h) = FULL.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            h.finish();
        }
    });
}

#[cfg(not(windows))]
pub fn watch(_main: &WebviewWindow) {}
#[cfg(not(windows))]
fn restrict(_w: &WebviewWindow) {}
