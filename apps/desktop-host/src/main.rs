//! Cipherline Next — the desktop client on a Rust host (Tauri 2 / WebView2).
//!
//! A SEPARATE app from the Electron "Cipherline" install:
//!   identifier chat.cipherline.next, profile %APPDATA%\Cipherline-Next,
//!   its own installer, single-instance lock, AppUserModelID (toasts/taskbar),
//!   loopback port (42937; Electron uses 42917). Next always claims
//!   `cipherline://` on Windows while installed (deeplink_host.rs). Its own signed update feed (update_host.rs).
//!
//!   cipherline-next                   bundled renderer (resources\dist) on http://127.0.0.1:42937
//!   CL_RENDERER_URL=http://cipherline.chat:5174 cipherline-next   dev: renderer from the Vite server (debug builds only)
//!   cipherline-next --probe-keystore  READ-ONLY: can it open the Electron install's master key?
//!   cipherline-next --hidden          start in the tray when "Start minimized" is on (autostart)
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod annot_host;
mod call_popout_host;
mod paypal_host;
mod pay_window_host;
mod snapshot_host;
mod power_host;
mod taskbar;
mod game_art_host;
mod drive_host;
mod discord_import_host;
mod media_host;
mod update_host;
mod deeplink_host;
mod perf_host;
mod staging_host;
mod crash_host;
#[cfg(windows)]
mod crash_trace;
mod process_host;
mod clipboard_host;
mod handover_host;
mod boost_host;
mod rpc_host;
mod window_state;
mod share_host;
mod theme_host;
mod near_host;
mod memory_host;
mod repaint_host;
mod smoke_host;
mod storage_host;
mod storage_shell;
mod store_safety_host;
mod miniapps_host;
mod youtube_referer;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use cl_host::account::{self, Approval};
use cl_host::bridge::{now_ms, Engine, SharedFs, SharedKv};
use cl_host::boot_vault;
use cl_host::capped_log;
use cl_host::hold_keys::HoldKeys;
use cl_host::panic_ledger;
use cl_host::web_permissions;
use cl_host::proxy;
use cl_host::webview_env;
use cl_host::channels::ChannelReplay;
use cl_host::diag;
use cl_host::host_i18n::{tr, trf};
use cl_host::native_confirm;
use cl_host::vault_gate::{self, VaultGate};
use cl_host::e2ee::ReplaySet;
use cl_host::files::FsState;
use cl_host::game::{self, CustomGame, Detector};
use cl_host::hotkeys;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use cl_host::keystore;
use cl_host::kv_crypto::KvCrypto;
use cl_host::net;
use cl_host::static_server::{self, NEXT_PROD_PORT};
use cl_host::winnative::{self, ToastEvent};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use zeroize::Zeroizing;

const SHIM: &str = include_str!("../shim/electron-api.js");

/// `{ platform, macOSMajor }` for the shim (Electron's preload reads `process.platform` and
/// `process.getSystemVersion()`); it takes the value once and deletes the global.
fn host_platform_script() -> String {
    let (platform, major) = if cfg!(target_os = "macos") {
        ("mac", macos_major().map_or("null".to_string(), |m| m.to_string()))
    } else if cfg!(target_os = "linux") {
        ("linux", "null".to_string())
    } else {
        ("windows", "null".to_string())
    };
    format!("globalThis.__CL_HOST_PLATFORM__={{platform:'{platform}',macOSMajor:{major}}};")
}

/// macOS major version (27 = macOS 27), from `sw_vers -productVersion`; None off macOS or unreadable.
fn macos_major() -> Option<u32> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let out = std::process::Command::new("/usr/bin/sw_vers").arg("-productVersion").output().ok()?;
    String::from_utf8(out.stdout).ok()?.trim().split('.').next()?.parse().ok().filter(|m| *m > 0)
}
pub const PROFILE_DIR: &str = "Cipherline-Next";
pub(crate) const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const TRAY_ID: &str = "main-tray";

/// The main window's WebView2 profile folder and browser args, reused by the overlay window.
pub static WEBVIEW_CFG: std::sync::OnceLock<(std::path::PathBuf, String)> = std::sync::OnceLock::new();

/// Chromium switches for the WebView2 browser process — what Electron gets from its
/// own defaults and main.ts:
/// - wry's defaults (no mini menu / PDF UI / SmartScreen on our own loopback origin);
/// - `autoplay-policy=no-user-gesture-required`: Electron's default — ringtones and
///   remote call audio must play without a click;
/// - no background throttling / renderer backgrounding / occlusion (Electron
///   `backgroundThrottling:false`): a minimised window in a call keeps its timers,
///   E2EE key work and stats at full rate;
/// - `PlatformH264CbpEncoding` + `AllowWgcScreenCapturer` (capture-flags.ts on win32);
/// - no spare renderer (`SpareRendererForSitePerProcess`): Chromium keeps an idle, pre-started renderer process
///   around to make the next cross-site navigation faster. This app is one page that never navigates, so that
///   process was pure RAM (tens of MB); a link embed's iframe simply starts its process when it is played.
/// - memory (next-ram-diet, owner's Windows capture 2026-12-10 with these via webview-tuning.txt: the utility
///   processes went 89 -> 20 MB, the browser process +19 MB, call and 1080p share unaffected):
///   `NetworkServiceInProcess2` (the network service runs inside the browser process instead of its own),
///   `PartitionAllocMemoryReclaimer`, and no `OptimizationHints` / `MediaRouter` (Cast) / `BackForwardCache`
///   (one page, never navigates), and the audio service inside the browser process (`AudioServiceOutOfProcess`
///   off; owner's 2026-12-10 calls with and without a share were clean).
/// - NOT `--js-flags=--optimize-for-size` (baked in 2026-12-10 with the memory set above, removed 2026-12-12,
///   next-usability-speed): measured alone on the rig it made start-up JavaScript ~35% slower (main-thread script
///   602-645 -> 802-874 ms, a signed-in boot) and typing ~10% slower, for 0.1 MB of JS heap and no change in the
///   page renderer's memory (144 vs 144-145 MB PSS). Electron never set it. It stays in the tuning file's list
///   (src/webview_env.rs) for a Windows A/B.
const WEBVIEW_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,UseEcoQoSForBackgroundProcess,SpareRendererForSitePerProcess,OptimizationHints,MediaRouter,BackForwardCache,AudioServiceOutOfProcess \
--enable-features=PlatformH264CbpEncoding,AllowWgcScreenCapturer,NetworkServiceInProcess2,PartitionAllocMemoryReclaimer \
--autoplay-policy=no-user-gesture-required \
--enable-blink-features=BlockingFocusWithoutUserActivation \
--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

type Shared = Arc<Mutex<Engine>>;
type Games = Arc<Mutex<Detector>>;


/// Quitting for real (tray Quit / relaunch) vs. the window's close button.
static QUITTING: AtomicBool = AtomicBool::new(false);

/// A quit was ASKED FOR (tray Quit, close, Restart & install, relaunch): from here on
/// processes going away are not crashes, and the unclean-exit marker goes now (an
/// installer may force-kill a slow quit), as Electron's before-quit does.
pub(crate) fn begin_quit() {
    QUITTING.store(true, Ordering::SeqCst);
    crash_host::clear_marker();
    near_host::shutdown();
    miniapps_host::shutdown();
}
/// The window's close was confirmed with "Quit anyway" while an import runs: the re-issued close goes through
/// (Electron: `closeConfirmedWhileImporting`).
static CLOSE_CONFIRMED_WHILE_IMPORTING: AtomicBool = AtomicBool::new(false);
/// One native confirm at a time + a short cooldown after "Cancel" (approval gate).
static CONFIRM_BUSY: AtomicBool = AtomicBool::new(false);
static DECLINED_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);
static VAULT_GATE: VaultGate = VaultGate::new();
/// Hold-key combos per slot (push-to-talk / push-to-mute), watched by one poller.
static HOLD_KEYS: HoldKeys = HoldKeys::new();
/// `renderer-crashes.jsonl` rotates at this size.
const RENDERER_CRASH_LOG_MAX: u64 = 256 * 1024;
/// The last setGlobalHoldKey result per slot (None = no key set), for `getHoldKeyDiagnostics`.
static HOLD_RESULTS: Mutex<[Option<Value>; hotkeys::HOLD_SLOTS.len()]> = Mutex::new([const { None }; hotkeys::HOLD_SLOTS.len()]);
/// Elevated-foreground monitor (global-ptt.ts ForegroundElevationMonitor): blocked now, last game answer.
static HOLD_ELEVATION: Mutex<(bool, Option<&'static str>)> = Mutex::new((false, None));
/// Registered global shortcuts: accelerator → renderer action id.
static SHORTCUTS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());
/// Toast replies waiting for the page's `notifReplyReady` (cl_host::notif_reply).
static REPLIES: std::sync::LazyLock<Mutex<cl_host::notif_reply::ReplyQueue>> = std::sync::LazyLock::new(Default::default);
static REPLY_FALLBACK_ARMED: AtomicBool = AtomicBool::new(false);

/// Wall clock in ms for the storage files (`createdAt`, set-aside folder names).
fn now_ms_u64() -> u64 {
    now_ms().max(0) as u64
}

/// The app's Tauri context (config, assets, icons). One place, so the storage shell and the app share it.
fn tauri_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

fn reply_now() -> u64 {
    now_ms().max(0) as u64
}

fn deliver_replies(app: &AppHandle, replies: Vec<cl_host::notif_reply::Reply>) {
    for r in replies {
        let _ = app.emit_to("main", "cl:notification-replied", json!({ "conv_id": r.conv_id, "text": r.text }));
    }
}

/// `queueReply`: deliver now if the page has announced its listener, else hold it
/// and arm the 3 s no-handshake fallback once.
fn queue_reply(app: &AppHandle, conv_id: String, text: String) {
    let now = REPLIES.lock().unwrap().push(cl_host::notif_reply::Reply { conv_id, text }, reply_now());
    deliver_replies(app, now);
    if REPLIES.lock().unwrap().pending() > 0 && !REPLY_FALLBACK_ARMED.swap(true, Ordering::SeqCst) {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(cl_host::notif_reply::HANDSHAKE_GRACE_MS));
            REPLY_FALLBACK_ARMED.store(false, Ordering::SeqCst);
            let late = REPLIES.lock().unwrap().fallback(reply_now());
            if !late.is_empty() {
                cl_host::hlog!("notif: delivering {} queued reply(s) without a page handshake", late.len());
            }
            deliver_replies(&app, late);
        });
    }
}

/// 10 ms poll of the hold keys while any is armed (parked otherwise); emits `cl:hold-state` on every edge.
fn spawn_hold_poller(app: AppHandle) {
    std::thread::spawn(move || {
        let mut was = [false; hotkeys::HOLD_SLOTS.len()];
        let mut elevation_tick = 150u32;
        loop {
            let keys = HOLD_KEYS.snapshot();
            for (i, g) in keys.iter().enumerate() {
                let down = g.as_ref().is_some_and(|g| hotkeys::groups_down(g));
                if down != was[i] {
                    was[i] = down;
                    let _ = app.emit_to("main", "cl:hold-state", json!({ "slot": hotkeys::HOLD_SLOTS[i], "down": down }));
                }
            }
            // Windows: a game running as administrator hides the key state from the poll (UIPI).
            // Sampled every ~1.5 s while a key is watched; only a CHANGE of "blocked" is reported.
            let watching = keys.iter().any(Option::is_some);
            elevation_tick += 1;
            if cfg!(windows) && watching && elevation_tick >= 150 {
                elevation_tick = 0;
                let (fg, self_elevated) = hotkeys::foreground_elevation();
                let state = hotkeys::admin_game_state(fg, self_elevated);
                let now = state == Some("yes");
                let mut e = HOLD_ELEVATION.lock().unwrap();
                if state.is_some() {
                    e.1 = state;
                }
                if now != e.0 {
                    e.0 = now;
                    let _ = app.emit_to("main", "cl:hold-elevation", json!({ "blocked": now }));
                }
            } else if !watching {
                let mut e = HOLD_ELEVATION.lock().unwrap();
                if e.0 {
                    e.0 = false;
                    let _ = app.emit_to("main", "cl:hold-elevation", json!({ "blocked": false }));
                }
            }
            if watching {
                std::thread::sleep(Duration::from_millis(10));
            } else {
                // Releases and "no longer blocked" went out above: nothing left to report until a key is armed.
                HOLD_KEYS.wait_until_armed();
                elevation_tick = 150;
            }
        }
    });
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

fn show_main(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        let _ = w.unminimize();
        // a display may have gone or changed while it was hidden: never show it off-screen
        window_state::ensure_on_screen(&w);
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// The ported logic (crypto, vault, files, channels…): one ACL-gated command,
/// an explicit allow-list inside `Engine::call`. Runs off the UI thread.
#[tauri::command]
async fn cl_call(engine: tauri::State<'_, Shared>, fs: tauri::State<'_, SharedFs>, kv: tauri::State<'_, SharedKv>, method: String, args: Vec<Value>) -> Result<Value, String> {
    let engine = engine.inner().clone();
    let fs = fs.inner().clone();
    let kv = kv.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // In-chat apps (src/miniapps_host.rs): release downloads, frames, the app cache. Off the engine lock.
        if let Some(r) = miniapps_host::call(&method, &args) {
            return r;
        }
        // Sealing local-store records needs only the kv layer: its own lock, so a seal never waits behind a decrypt
        // or a vault write (and they never wait behind it).
        if method == "secureKvSeal" {
            return Ok(cl_host::bridge::kv_seal_call(&kv, &args));
        }
        // File-store methods run under the file store's own lock, never the engine's: a big read or a backup chunk
        // no longer holds up decrypts and key lookups (audit P1). They touch no vault or key.
        if let Some(r) = cl_host::bridge::fs_call(&mut fs.lock().unwrap_or_else(|p| p.into_inner()), &method, &args, None) {
            return r;
        }
        let r = engine.lock().map_err(|_| "engine poisoned".to_string())?.call(&method, &args);
        // The gaming mode's runtime half follows the saved value at once (Electron).
        if method == "setStartupFlags" && r.is_ok() {
            if let Some(on) = args.first().and_then(|p| p.get("gamingVideo")).and_then(Value::as_bool) {
                boost_host::set_enabled(on);
            }
        }
        r
    })
        .await
        .map_err(|e| e.to_string())?
}

/// File-store reads whose answer is bytes (`bridge::FS_BYTE_METHODS` only), returned as a raw ArrayBuffer instead of
/// base64 inside JSON: no 4/3 blow-up, no binary string + base64 string + JSON copies on either side (audit P3).
#[tauri::command]
async fn cl_bytes(fs: tauri::State<'_, SharedFs>, method: String, args: Vec<Value>) -> Result<tauri::ipc::Response, String> {
    if !cl_host::bridge::FS_BYTE_METHODS.contains(&method.as_str()) {
        return Err(format!("cl_bytes: {method} is not a byte read"));
    }
    let fs = fs.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        cl_host::bridge::fs_bytes(&mut fs.lock().unwrap_or_else(|p| p.into_inner()), &method, &args)
            .unwrap_or_else(|| Err("cl_bytes: unknown method".into()))
            .map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// File-store writes (`bridge::FS_PUT_METHODS` only) with the bytes as the raw request body. The method and the
/// other arguments ride in headers: `cl-method`, and `cl-args` = base64 of the JSON argument array (base64 because a
/// header is ASCII and a path need not be). The bytes argument's slot in that array is ignored.
#[tauri::command]
async fn cl_put(fs: tauri::State<'_, SharedFs>, request: tauri::ipc::Request<'_>) -> Result<Value, String> {
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(str::to_owned);
    let method = header("cl-method").ok_or("cl_put: no method")?;
    let apps = cl_host::miniapps::service::BYTE_METHODS.contains(&method.as_str());
    if !apps && !cl_host::bridge::FS_PUT_METHODS.iter().any(|(m, _)| *m == method) {
        return Err(format!("cl_put: {method} is not a byte write"));
    }
    let args_json = B64.decode(header("cl-args").unwrap_or_default()).map_err(|_| "cl_put: bad arguments")?;
    let args: Vec<Value> = serde_json::from_slice(&args_json).map_err(|_| "cl_put: bad arguments")?;
    let body: Vec<u8> = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b.clone(),
        // Tauri's postMessage fallback (custom-protocol IPC unavailable) carries a byte array as JSON numbers.
        tauri::ipc::InvokeBody::Json(Value::Array(a)) => a
            .iter()
            .map(|v| v.as_u64().filter(|n| *n <= 255).map(|n| n as u8))
            .collect::<Option<Vec<u8>>>()
            .ok_or("cl_put: the body must be bytes")?,
        _ => return Err("cl_put: the body must be bytes".into()),
    };
    let fs = fs.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // An app's file going to disk (contract 32): the same checks as without bytes.
        if apps {
            return Ok(miniapps_host::put(&method, &args, &body));
        }
        cl_host::bridge::fs_call(&mut fs.lock().unwrap_or_else(|p| p.into_inner()), &method, &args, Some(&body))
            .unwrap_or_else(|| Err("cl_put: unknown method".into()))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn sarg(args: &[Value], i: usize) -> Result<String, String> {
    args.get(i).and_then(Value::as_str).map(str::to_owned).ok_or_else(|| format!("argument {i} must be a string"))
}

/// "An import is running - quit anyway?" (discord_import/quit_guard.rs). Blocks on the native dialog, so call it
/// off the UI thread. `true` = go ahead (nothing running, or "Quit anyway"); `false` = keep importing.
fn confirm_import_quit(app: &AppHandle) -> bool {
    use cl_host::discord_import::quit_guard as qg;
    discord_import_host::QUIT_GUARD.confirm_quit(|| {
        // "Keep importing" is the default and what dismissing the box means.
        let [keep, quit] = qg::QUIT_PROMPT_BUTTONS;
        // Shown in the app language; the ANSWER is still mapped through the English label constants.
        let yes = native_yes_no(app, &tr(qg::QUIT_PROMPT_TITLE), &qg::quit_prompt_text(), &tr(quit), &tr(keep));
        Some(qg::response_for_label(yes.then_some(quit)))
    })
}

/// Native confirm dialog, parented to the main window. One at a time; a
/// "Cancel" silences further prompts for 15 s (Electron's approval gate).
fn confirm(app: &AppHandle, title: &str, detail: &str, ok: &str) -> Result<bool, &'static str> {
    if CONFIRM_BUSY.swap(true, Ordering::SeqCst) {
        return Err("busy");
    }
    if DECLINED_UNTIL.lock().unwrap().is_some_and(|t| Instant::now() < t) {
        CONFIRM_BUSY.store(false, Ordering::SeqCst);
        return Err("declined");
    }
    let yes = native_yes_no(app, title, detail, ok, &tr("Cancel"));
    if !yes {
        *DECLINED_UNTIL.lock().unwrap() = Some(Instant::now() + Duration::from_secs(15));
    }
    CONFIRM_BUSY.store(false, Ordering::SeqCst);
    Ok(yes)
}

/// "Start fresh" prompt. Same one-at-a-time rule as [`confirm`], but the gate (vault_gate.rs) keeps its own
/// 30 s decline cooldown. `None` = no prompt could be shown.
fn confirm_factory_reset(app: &AppHandle) -> Option<bool> {
    if CONFIRM_BUSY.swap(true, Ordering::SeqCst) {
        return None;
    }
    let silenced = DECLINED_UNTIL.lock().unwrap().is_some_and(|t| Instant::now() < t);
    let answer = (!silenced).then(|| {
        let text = format!("{}\n\n{}", tr(vault_gate::PROMPT_MESSAGE), tr(vault_gate::PROMPT_DETAIL));
        native_yes_no(app, &tr(vault_gate::PROMPT_TITLE), &text, &tr("Erase and start fresh"), &tr("Cancel"))
    });
    CONFIRM_BUSY.store(false, Ordering::SeqCst);
    answer
}

/// A native yes/no box where "no" is the DEFAULT button; Cancel, Esc and the close box are "no"
/// (cl_host::native_confirm). Blocks, so call it off the UI thread.
#[cfg(windows)]
pub(crate) fn native_yes_no(app: &AppHandle, title: &str, text: &str, yes: &str, no: &str) -> bool {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_DEFBUTTON2, MB_ICONWARNING, MB_OKCANCEL, MB_SETFOREGROUND};
    let parent = main_window(app).and_then(|w| w.hwnd().ok()).map(|h| HWND(h.0 as _));
    let (ok_label, cancel_label) = os_button_labels();
    let text = HSTRING::from(native_confirm::message_box_text(text, yes, no, &ok_label, &cancel_label));
    let title = HSTRING::from(title);
    let answer = unsafe { MessageBoxW(parent, &text, &title, MB_OKCANCEL | MB_DEFBUTTON2 | MB_ICONWARNING | MB_SETFOREGROUND) };
    native_confirm::message_box_is_yes(answer.0)
}

/// The labels Windows puts on a MessageBox's OK and Cancel buttons (its display language,
/// accelerator `&` removed). English when user32 has none to give.
///
/// MB_GetString is exported by user32.dll but missing from the SDK's user32.lib, so a
/// static import does not link (LNK2019). Look it up at run time instead: a Windows
/// without the export then falls back to English rather than refusing to start.
#[cfg(windows)]
fn os_button_labels() -> (String, String) {
    use windows::core::{s, w};
    use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
    type MbGetString = unsafe extern "system" fn(u32) -> *const u16;
    // SAFETY: user32 is loaded in every GUI process; GetProcAddress returns the export or None,
    // and MB_GetString's documented signature is `LPCWSTR MB_GetString(UINT wBtn)`.
    let mb_get_string: Option<MbGetString> = unsafe {
        GetModuleHandleW(w!("user32.dll"))
            .ok()
            .and_then(|m| GetProcAddress(m, s!("MB_GetString")))
            .map(|f| std::mem::transmute::<unsafe extern "system" fn() -> isize, MbGetString>(f))
    };
    let Some(mb_get_string) = mb_get_string else {
        return ("OK".to_owned(), "Cancel".to_owned());
    };
    let get = |index: u32, fallback: &str| -> String {
        // SAFETY: MB_GetString returns a pointer to a static, NUL-terminated UTF-16 string or null.
        unsafe {
            let p = mb_get_string(index);
            if p.is_null() {
                return fallback.to_owned();
            }
            let mut n = 0usize;
            while n < 64 && *p.add(n) != 0 {
                n += 1;
            }
            let s = String::from_utf16_lossy(std::slice::from_raw_parts(p, n)).replace('&', "");
            if s.trim().is_empty() { fallback.to_owned() } else { s.trim().to_owned() }
        }
    };
    (get(0, "OK"), get(1, "Cancel"))
}

#[cfg(not(windows))]
pub(crate) fn native_yes_no(app: &AppHandle, title: &str, text: &str, yes: &str, no: &str) -> bool {
    // The first button is the default.
    let mut d = rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Warning)
        .set_title(title)
        .set_description(text)
        .set_buttons(rfd::MessageButtons::OkCancelCustom(no.to_owned(), yes.to_owned()));
    if let Some(w) = main_window(app) {
        d = d.set_parent(&w);
    }
    let label = match d.show() {
        rfd::MessageDialogResult::Custom(b) => Some(b),
        _ => None,
    };
    native_confirm::label_is_yes(label.as_deref(), yes)
}

/// Electron's `dialog.showOpenDialog` / `showSaveDialog` options, mapped onto rfd.
fn file_dialog(app: &AppHandle, opts: &Value) -> rfd::FileDialog {
    let mut d = rfd::FileDialog::new();
    if let Some(w) = main_window(app) {
        d = d.set_parent(&w);
    }
    if let Some(t) = opts.get("title").and_then(Value::as_str) {
        d = d.set_title(t);
    }
    if let Some(p) = opts.get("defaultPath").and_then(Value::as_str) {
        let p = std::path::Path::new(p);
        if p.is_dir() {
            d = d.set_directory(p);
        } else {
            if let Some(dir) = p.parent().filter(|d| d.is_dir()) {
                d = d.set_directory(dir);
            }
            if let Some(n) = p.file_name() {
                d = d.set_file_name(n.to_string_lossy());
            }
        }
    }
    for f in opts.get("filters").and_then(Value::as_array).into_iter().flatten() {
        let name = f.get("name").and_then(Value::as_str).unwrap_or("Files");
        let exts: Vec<&str> = f.get("extensions").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).filter(|e| *e != "*").collect()).unwrap_or_default();
        if !exts.is_empty() {
            d = d.add_filter(name, &exts);
        }
    }
    d
}

/// Runs one native file dialog on its OWN short-lived thread and returns what `f` made of it.
///
/// Why not on the calling thread: every host action runs on tauri's shared blocking pool, and other work on that
/// pool (the hardware share encoder's `MFStartup`, WIC cover shrinking, ...) initialises COM as MULTITHREADED on the
/// thread it happens to run on, for good. rfd opens its Windows dialog with `CoInitializeEx(APARTMENTTHREADED)`, which
/// fails on such a thread (RPC_E_CHANGED_MODE) - and rfd turns that failure into `None`, the same as Cancel. So "Save
/// to file" on a report worked or silently did nothing depending on which pool thread the click landed on, and more
/// often once a screen share had started (report 2026-12-14: "save to file usually doesn't work"). A fresh thread has
/// no COM mode yet, so the dialog always gets its own apartment.
pub(crate) fn dialog_on_fresh_thread<T: Send + 'static>(app: &AppHandle, opts: Value, f: impl FnOnce(rfd::FileDialog) -> T + Send + 'static) -> Result<T, String> {
    let app = app.clone();
    std::thread::Builder::new()
        .name("cl-file-dialog".into())
        .spawn(move || f(file_dialog(&app, &opts)))
        .map_err(|e| format!("dialog thread: {e}"))?
        .join()
        .map_err(|_| "file dialog crashed".to_string())
}

fn persist_master(profile: &std::path::Path, key: &[u8; 32]) -> Result<(), String> {
    keystore::store_poc_key(profile, key)
}


/// App / OS actions that need the app handle (dialogs, windows, clipboard,
/// network, notifications, tray) or must NOT be renderer-callable without a
/// native confirmation (approvals, recovery key).
#[tauri::command]
async fn cl_host(app: AppHandle, engine: tauri::State<'_, Shared>, action: String, args: Vec<Value>) -> Result<Value, String> {
    let engine = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Named for the performance log, so a UI stall it overlaps says what was running.
        let span = perf_host::begin(&format!("ipc:{action}"));
        let r = host_action(&app, &engine, &action, &args);
        perf_host::end(span);
        r
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The own-device transfer key as raw bytes (an ArrayBuffer in the page), never a JS string (near security finding I2).
#[tauri::command]
async fn cl_near_key() -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(|| near_host::transfer_key().map(|k| tauri::ipc::Response::new(k.to_vec())))
        .await
        .map_err(|e| e.to_string())?
}

fn host_action(app: &AppHandle, engine: &Shared, action: &str, args: &[Value]) -> Result<Value, String> {
    let lock = || engine.lock().map_err(|_| "engine poisoned".to_string());
    let win = || main_window(app).ok_or_else(|| "no window".to_string());
    if let Some(r) = call_popout_host::action(app, action, args).or_else(|| paypal_host::action(app, action, args)).or_else(|| pay_window_host::action(app, action)) {
        return r;
    }
    if action == "getCurrentGameArt" {
        return Ok(game_art_host::current_art());
    }
    if action == "encryptFileToTemp" {
        // fs:encrypt-to-temp. The lock is held only for the allowlist check, not the
        // (possibly multi-GB) encryption.
        let p = args.first().and_then(Value::as_str).ok_or("encryptFileToTemp: path")?;
        let src = lock()?.fs().assert_resolved_file(p)?;
        let app2 = app.clone();
        return cl_host::files::FsState::encrypt_file_to_temp(&src, move |done, total| {
            let _ = app2.emit_to("main", "cl:encrypt-progress", json!({ "encrypted": done, "total": total }));
        });
    }
    if action == "attestSign" {
        // No secret (dev/forks) -> null.
        return Ok(cl_host::attest::current_token().map_or(Value::Null, |t| json!(t)));
    }
    // ── own-device history transfer (src/near_host.rs) ──
    if action == "nearGateSubmit" {
        return near_host::gate_submit(args.first().unwrap_or(&Value::Null), args.get(1).unwrap_or(&Value::Null));
    }
    if action == "nearGateCancel" {
        near_host::gate_cancel(args.first().unwrap_or(&Value::Null));
        return Ok(Value::Null);
    }
    if action == "smokeReport" {
        return smoke_host::page_report(app, args.first().unwrap_or(&Value::Null));
    }
    if action.starts_with("near") {
        return near_host::invoke(action, args);
    }
    if let Some(r) = share_host::action(app, action, args).or_else(|| annot_host::action(app, action, args)).or_else(|| drive_host::action(app, engine, action, args)).or_else(|| media_host::action(app, action, args)).or_else(|| update_host::action(app, engine, action, args)).or_else(|| deeplink_host::action(action, args)).or_else(|| perf_host::action(app, action, args)).or_else(|| staging_host::action(app, engine, action, args)).or_else(|| crash_host::action(action, args)).or_else(|| process_host::action(action, args)).or_else(|| handover_host::action(&storage_host::data_dir(), action, args)).or_else(|| storage_host::action(app, engine, action, args)).or_else(|| store_safety_host::action(action, args)).or_else(|| theme_host::action(app, engine, action, args)).or_else(|| discord_import_host::action(engine, action, args)).or_else(|| cl_host::embeds::ipc::action(action, args)) {
        return r;
    }
    match action {
        "info" => Ok(json!({ "host": "cipherline-next", "hostVersion": APP_VERSION, "webview": tauri::webview_version().unwrap_or_default() })),
        "log" => {
            cl_host::hlog!("page: {}", sarg(args, 0).unwrap_or_default().chars().take(400).collect::<String>());
            Ok(Value::Null)
        }
        "logTail" => Ok(json!(cl_host::hostlog::tail(args.first().and_then(Value::as_u64).unwrap_or(40).min(400) as usize))),
        "missing" => {
            cl_host::hlog!("renderer touched unported electronAPI members: {}", sarg(args, 0).unwrap_or_default());
            Ok(Value::Null)
        }
        "fakeMedia" => Ok(json!(lock()?.vault.get("nextFakeMedia") == Some("true"))),
        "toggleFakeMedia" => {
            let mut e = lock()?;
            let on = e.vault.get("nextFakeMedia") != Some("true");
            if on {
                e.vault.set("nextFakeMedia", "true").map_err(|x| x.to_string())?;
            } else {
                e.vault.delete("nextFakeMedia").map_err(|x| x.to_string())?;
            }
            cl_host::hlog!("fake media devices set {on} (applies after restart)");
            e.persist_ledgers();
            drop(e);
            begin_quit();
            app.restart()
        }
        "relaunch" => {
            lock()?.persist_ledgers();
            begin_quit();
            app.restart()
        }
        "openExternal" => {
            let parsed: tauri::Url = sarg(args, 0)?.parse().map_err(|_| "invalid url".to_string())?;
            if !matches!(parsed.scheme(), "https" | "http") || !parsed.username().is_empty() || parsed.password().is_some() {
                return Err("refused: only http(s) links open externally".into());
            }
            open_in_browser(parsed.as_str()).map(|_| json!(true))
        }
        "openScreenRecordingSettings" => Ok(json!(open_in_browser("ms-settings:privacy-broadfilesystemaccess").is_ok())),

        // ── window ────────────────────────────────────────────────────────
        "minimize" => win()?.minimize().map(|_| Value::Null).map_err(|e| e.to_string()),
        "maximize" => {
            let w = win()?;
            if w.is_maximized().unwrap_or(false) { w.unmaximize() } else { w.maximize() }.map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "close" => win()?.close().map(|_| Value::Null).map_err(|e| e.to_string()),
        // Fallback for drag regions when WebView2 didn't take the mousedown natively.
        "startDrag" => win()?.start_dragging().map(|_| Value::Null).map_err(|e| e.to_string()),
        "isFullScreen" => Ok(json!(win()?.is_fullscreen().unwrap_or(false))),
        "isMaximized" => Ok(json!(win()?.is_maximized().unwrap_or(false))),
        "setContentProtection" => {
            // Electron allows turning it OFF only for a deliberate "allow screenshots" setting.
            let on = args.first().and_then(Value::as_bool).unwrap_or(true);
            call_popout_host::set_content_protected(app, on);
            win()?.set_content_protected(on).map(|_| Value::Null).map_err(|e| e.to_string())
        }

        // ── dialogs + files ───────────────────────────────────────────────
        "showOpenDialog" => {
            let opts = args.first().cloned().unwrap_or(Value::Null);
            let props: Vec<&str> = opts.get("properties").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
            let (dir, multi) = (props.contains(&"openDirectory"), props.contains(&"multiSelections"));
            let picked: Vec<std::path::PathBuf> = dialog_on_fresh_thread(app, opts.clone(), move |d| {
                if dir {
                    d.pick_folder().into_iter().collect()
                } else if multi {
                    d.pick_files().unwrap_or_default()
                } else {
                    d.pick_file().into_iter().collect()
                }
            })?;
            let mut e = lock()?;
            for p in &picked {
                if props.contains(&"openDirectory") { e.admit_picked_dir(p) } else { e.fs().admit_picked_file(p) }
            }
            Ok(json!({ "canceled": picked.is_empty(), "filePaths": picked.iter().map(|p| p.display().to_string()).collect::<Vec<_>>() }))
        }
        "showSaveDialog" => {
            let opts = args.first().cloned().unwrap_or(Value::Null);
            match dialog_on_fresh_thread(app, opts, |d| d.save_file())? {
                Some(p) => {
                    lock()?.fs().admit_save_target(&p);
                    Ok(json!({ "canceled": false, "filePath": p.display().to_string() }))
                }
                None => Ok(json!({ "canceled": true })),
            }
        }
        "saveFileAs" => {
            let opts = args.first().cloned().unwrap_or(Value::Null);
            let data = B64.decode(sarg(args, 1)?).map_err(|_| "data must be bytes".to_string())?;
            match dialog_on_fresh_thread(app, opts, |d| d.save_file())? {
                Some(p) => {
                    if let Some(d) = p.parent() {
                        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
                    }
                    std::fs::write(&p, &data).map_err(|e| e.to_string())?;
                    lock()?.fs().admit_save_target(&p);
                    Ok(json!({ "canceled": false, "filePath": p.display().to_string(), "size": data.len() }))
                }
                None => Ok(json!({ "canceled": true })),
            }
        }

        // ── clipboard ─────────────────────────────────────────────────────
        "readClipboard" => {
            // Both lines, no content: a process that dies in the read leaves only the first.
            cl_host::hlog!("clipboard: read");
            let text = clipboard_host::with(|c| c.get_text()).unwrap_or_default();
            cl_host::hlog!("clipboard: read done");
            Ok(json!(text))
        }
        "writeClipboard" => {
            let t = sarg(args, 0)?;
            clipboard_host::with(|c| c.set_text(t)).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "clipboardWriteImage" => {
            let png = B64.decode(sarg(args, 0)?).map_err(|_| "not a PNG".to_string())?;
            if png.len() > 50 * 1024 * 1024 || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
                return Err("not a PNG".into());
            }
            let img = tauri::image::Image::from_bytes(&png).map_err(|e| e.to_string())?;
            if img.width() > 16_384 || img.height() > 16_384 {
                return Err("image too large".into());
            }
            let data = arboard::ImageData { width: img.width() as usize, height: img.height() as usize, bytes: img.rgba().to_vec().into() };
            clipboard_host::with(|c| c.set_image(data)).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }

        // ── network (guarded: net.rs) ─────────────────────────────────────
        "fetchBinary" => {
            let (bytes, mime) = net::fetch_image(&sarg(args, 0)?)?;
            Ok(json!({ "b64": B64.encode(bytes), "mimeType": mime }))
        }
        "streamUpload" => {
            let p = args.first().ok_or("Invalid upload request")?;
            let get = |k: &str| p.get(k).and_then(Value::as_str).map(str::to_owned).ok_or("Invalid upload request".to_string());
            let size = p.get("size").and_then(Value::as_u64).ok_or("Invalid upload request")?;
            let path = lock()?.fs().assert_upload_temp(&get("filePath")?)?;
            let app2 = app.clone();
            let last = Mutex::new(Instant::now() - Duration::from_secs(1));
            net::stream_upload(&get("url")?, &path, &get("contentType")?, size, move |done, total| {
                let mut l = last.lock().unwrap();
                if done == total || l.elapsed() > Duration::from_millis(100) {
                    *l = Instant::now();
                    let _ = app2.emit_to("main", "cl:upload-progress", json!({ "uploaded": done, "total": total }));
                }
            })?;
            Ok(Value::Null)
        }
        "solvePow" => {
            let token = sarg(args, 0)?;
            let diff = args.get(1).and_then(Value::as_u64).unwrap_or(0) as u32;
            Ok(json!(account::solve_pow(&token, diff)))
        }

        // ── confirmed secrets / signatures (never via cl_call) ────────────
        "revealRecoveryKey" => {
            if lock()?.master.is_none() {
                return Ok(json!({ "ok": false, "reason": "locked" }));
            }
            match confirm(app, &tr("Show your recovery key?"), &tr("Your recovery key decrypts everything Cipherline keeps on this device — your message history, settings and this device's identity — and every backup it has written. It never changes, so anyone who gets a copy keeps that access.\n\nOnly continue if you just asked to see it. Cipherline will never ask you to share it with anyone."), &tr("Show key")) {
                Ok(true) => Ok(json!({ "ok": true, "keyB64": lock()?.reveal_recovery_key() })),
                Ok(false) => Ok(json!({ "ok": false, "reason": "declined" })),
                Err(r) => Ok(json!({ "ok": false, "reason": r })),
            }
        }
        "recoverWithKey" => {
            let mut e = lock()?;
            match e.recover_with_key(&sarg(args, 0)?) {
                Ok(key) => {
                    persist_master(&e.profile, &key)?;
                    Ok(json!(true))
                }
                Err(_) => Ok(json!(false)),
            }
        }
        "factoryResetSecureStore" => {
            // Electron's vault gate: refused while healthy, native confirm, cooldown. `false`, never an error.
            match VAULT_GATE.factory_reset(engine, Instant::now, || confirm_factory_reset(app), persist_master) {
                Ok(()) => Ok(json!(true)),
                Err(r) => {
                    cl_host::hlog!("secure: factory reset refused: {r:?}");
                    Ok(json!(false))
                }
            }
        }
        "signDeviceApproval" | "signLinkApproval" => {
            let a = if action == "signDeviceApproval" { Approval::device(args) } else { Approval::link(args) };
            let Ok(a) = a else { return Ok(Value::Null) };
            if a.needs_confirmation() {
                let (title, detail) = a.prompt();
                if !matches!(confirm(app, &title, &detail, &tr("Approve")), Ok(true)) {
                    return Ok(Value::Null);
                }
            }
            Ok(a.sign(&lock()?.vault).unwrap_or(Value::Null))
        }

        // ── notifications, badge, tray ────────────────────────────────────
        "notifShow" => {
            let p = args.first().ok_or("payload required")?;
            let s = |k: &str| p.get(k).and_then(Value::as_str).unwrap_or("").to_owned();
            let conv = s("conv_id");
            if conv.is_empty() || conv.len() > 128 || conv.contains(['<', '>', '"', '&']) {
                return Err("invalid conversation id".into());
            }
            let reply = p.get("hasReply").and_then(Value::as_bool).unwrap_or(false).then(|| s("replyPlaceholder")).map(|ph| if ph.is_empty() { "Reply".to_owned() } else { ph });
            let app2 = app.clone();
            let on_event = move |ev| {
                show_main(&app2);
                match ev {
                    ToastEvent::Clicked { conv_id } => {
                        let _ = app2.emit_to("main", "cl:notification-clicked", conv_id);
                    }
                    ToastEvent::Replied { conv_id, text } => queue_reply(&app2, conv_id, text),
                }
            };
            // macOS: UNUserNotificationCenter, no avatar (Electron ignores `icon` there too).
            #[cfg(target_os = "macos")]
            cl_host::macnative::show_notification(&s("id"), &s("title"), &s("body"), &conv, reply.as_deref(), on_event)?;
            #[cfg(not(target_os = "macos"))]
            {
                let icon = p.get("iconDataUrl").and_then(Value::as_str).and_then(|u| save_toast_icon(app, &s("id"), u));
                let xml = winnative::toast_xml(&s("title"), &s("body"), &conv, reply.as_deref(), icon.as_deref());
                winnative::show_toast(&xml, &s("id"), on_event)?;
            }
            Ok(Value::Null)
        }
        "notifReplyReady" => {
            let ready = REPLIES.lock().unwrap().mark_ready(reply_now());
            deliver_replies(app, ready);
            Ok(json!({ "pending": REPLIES.lock().unwrap().pending() }))
        }
        "notifCloseAll" => {
            #[cfg(target_os = "macos")]
            cl_host::macnative::clear_notifications();
            #[cfg(not(target_os = "macos"))]
            winnative::clear_toasts();
            Ok(Value::Null)
        }
        // Message-box spell check (spell.rs): Windows' own checker; words stay on this machine.
        "spellCheck" => {
            let lang = sarg(args, 0)?;
            let words: Vec<String> = args.get(1).and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).take(400).map(str::to_owned).collect()).unwrap_or_default();
            Ok(match cl_host::spell::check(&lang, words) {
                Some(bad) => json!(bad),
                None => Value::Null, // no checker for this language / platform: the page draws nothing
            })
        }
        "spellSuggest" => {
            let (lang, word) = (sarg(args, 0)?, sarg(args, 1)?);
            Ok(if cl_host::spell::sane_word(&word) { json!(cl_host::spell::suggest(&lang, &word)) } else { json!([]) })
        }
        "spellAdd" => {
            let (lang, word) = (sarg(args, 0)?, sarg(args, 1)?);
            Ok(json!(cl_host::spell::sane_word(&word) && cl_host::spell::add(&lang, &word)))
        }
        "i18nSetLanguage" => {
            // Settings → Language. Only the CODE comes from the page; the words are compiled in (host_i18n.rs).
            let code = sarg(args, 0)?;
            if !cl_host::host_i18n::set_language(&code) {
                return Ok(json!(false));
            }
            let st = LAST_TRAY_STATE.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_else(|| json!({}));
            update_tray(app, &st);
            taskbar::refresh(app);
            Ok(json!(true))
        }
        "notifSetBadge" | "trayUpdateState" => {
            // badge.ts: several channels end up here; only the ones that know about
            // mentions pass the flag, and the rest must not clear it.
            if action == "notifSetBadge" {
                taskbar::set_unread(app, args.first().and_then(Value::as_u64).unwrap_or(0), args.get(1).and_then(Value::as_bool));
            } else {
                let st = args.first().cloned().unwrap_or(Value::Null);
                update_tray(app, &st);
                taskbar::set_unread(app, st.get("unreadCount").and_then(Value::as_u64).unwrap_or(0), st.get("hasMention").and_then(Value::as_bool));
            }
            Ok(Value::Null)
        }
        "traySetCallSpeaking" => {
            let b = |i: usize| args.get(i).and_then(Value::as_bool).unwrap_or(false);
            taskbar::set_call(app, b(0), b(1), b(2), b(3));
            Ok(Value::Null)
        }
        "notifFlashTaskbar" => {
            let w = win()?;
            if !w.is_focused().unwrap_or(false) {
                let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
            }
            Ok(Value::Null)
        }
        // ── diagnostics (issue reporter) ──────────────────────────────────
        "diagGetSystemInfo" => Ok(diag::system_info_reply(APP_VERSION, &tauri::webview_version().unwrap_or_default(), &diag::ScrubInputs::from_env())),
        "diagSaveReport" => {
            let category: String = sarg(args, 0)?.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(32).collect();
            let text = sarg(args, 1)?;
            if text.len() > 5 * 1024 * 1024 || serde_json::from_str::<Value>(&text).is_err() {
                return Err("Invalid report: not JSON or too large".into());
            }
            let name = format!("cipherline-next-{}-{}.json", if category.is_empty() { "report" } else { &category }, now_ms());
            let dl_dir = app.path().download_dir().ok();
            let dl = dl_dir.as_ref().map(|d| d.join(&name).display().to_string()).unwrap_or_else(|| name.clone());
            // A dialog opened while the window is minimized, behind a fullscreen game or mid-share can come up
            // hidden (or fail to open); bring the window forward first.
            if let Some(w) = main_window(app) {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            let started = std::time::Instant::now();
            let picked = dialog_on_fresh_thread(app, json!({ "title": "Save diagnostic report", "defaultPath": dl, "filters": [{ "name": "JSON", "extensions": ["json"] }] }), |d| d.save_file())?;
            let target = match picked {
                Some(p) => p,
                // "Cancelled" in under a third of a second is not a person choosing: the dialog never showed
                // (this was the "Save to file does nothing" report). Save to Downloads instead and say where.
                None if started.elapsed() < std::time::Duration::from_millis(350) => {
                    let Some(d) = dl_dir else { return Err("The save dialog could not open and there is no Downloads folder.".into()) };
                    d.join(&name)
                }
                None => return Ok(json!({ "status": "cancelled" })),
            };
            if let Some(d) = target.parent() {
                std::fs::create_dir_all(d).map_err(|e| format!("Couldn't create the folder: {e}"))?;
            }
            std::fs::write(&target, text).map_err(|e| format!("Couldn't write the file: {e}"))?;
            Ok(json!({ "status": "saved", "path": target.display().to_string() }))
        }
        "diagRecordRendererCrash" => {
            // Local only (like Electron's pending-crash ledger); never sent anywhere.
            let p = args.first().cloned().unwrap_or(Value::Null);
            let line = diag::crash_line(now_ms(), &p, &diag::ScrubInputs::from_env());
            let path = lock()?.profile.join("renderer-crashes.jsonl");
            capped_log::append(&path, &line.to_string(), RENDERER_CRASH_LOG_MAX);
            Ok(Value::Null)
        }

        // ── push-to-talk + global shortcuts ───────────────────────────────
        "setGlobalHoldKey" => {
            let slot = sarg(args, 0).unwrap_or_default();
            let Some(i) = hotkeys::HOLD_SLOTS.iter().position(|s| *s == slot) else { return Ok(json!({ "ok": false, "reason": "bad-key", "detail": "unmapped-key" })) };
            let combo = args.get(1).and_then(Value::as_str).unwrap_or("");
            let mut results = HOLD_RESULTS.lock().map_err(|_| "poisoned".to_string())?;
            if combo.is_empty() {
                HOLD_KEYS.set(i, None);
                results[i] = None;
                return Ok(json!({ "ok": true, "watching": false }));
            }
            let r = if !cfg!(windows) {
                HOLD_KEYS.set(i, None);
                json!({ "ok": false, "reason": "unsupported", "detail": "unsupported-os" })
            } else {
                match hotkeys::combo_to_vk_groups(combo) {
                    Some(g) => {
                        HOLD_KEYS.set(i, Some(hotkeys::resolve_groups(&g)));
                        json!({ "ok": true, "watching": true })
                    }
                    None => {
                        HOLD_KEYS.set(i, None);
                        json!({ "ok": false, "reason": "bad-key", "detail": "unmapped-key" })
                    }
                }
            };
            results[i] = Some(r.clone());
            Ok(r)
        }
        // Dry run for Settings / Keybinds: would this key work while another app has focus? Starts nothing.
        "checkGlobalHoldKey" => Ok(hotkeys::hold_key_support(args.first().unwrap_or(&Value::Null))),
        // Problem report: backend, what each live watch did, elevated-foreground state. No key text.
        "getHoldKeyDiagnostics" => {
            let results = HOLD_RESULTS.lock().map_err(|_| "poisoned".to_string())?.clone();
            let mut live = serde_json::Map::new();
            for (i, r) in results.iter().enumerate() {
                if let Some(r) = r {
                    live.insert(hotkeys::HOLD_SLOTS[i].to_owned(), hotkeys::support_from_result(r));
                }
            }
            let (blocked, game) = *HOLD_ELEVATION.lock().map_err(|_| "poisoned".to_string())?;
            Ok(json!({
                "backend": if cfg!(windows) { "win32" } else { "none" },
                "nativeWatcher": cfg!(windows),
                "elevationCheck": cfg!(windows),
                "foregroundBlocked": blocked,
                "adminGame": game,
                "live": live,
            }))
        }
        "syncGlobalShortcuts" => {
            let map = args.first().and_then(Value::as_object).cloned().unwrap_or_default();
            let gs = app.global_shortcut();
            let _ = gs.unregister_all();
            let mut table = SHORTCUTS.lock().map_err(|_| "poisoned".to_string())?;
            table.clear();
            let mut failed = Vec::new();
            // `{ accelerator: actionId }` (useKeybinds.ts buildGlobalShortcutMap), registered as given
            // like Electron's globalShortcut.register. (This used to read the map the other way round,
            // so every registration failed and the keys only worked while Cipherline had focus.)
            for (accel, action_id) in hotkeys::shortcut_entries(&map) {
                // "CmdOrCtrl+Shift+!" (what the screens save for Ctrl+Shift+1) → "CmdOrCtrl+Shift+1".
                let accel = hotkeys::normalize_accelerator(&accel);
                match accel.parse::<tauri_plugin_global_shortcut::Shortcut>() {
                    Ok(sc) if gs.register(sc).is_ok() => table.push((accel, action_id)),
                    _ => failed.push(action_id),
                }
            }
            if !failed.is_empty() {
                cl_host::hlog!("shortcuts: {} of {} could not be registered", failed.len(), failed.len() + table.len());
            }
            Ok(json!({ "failed": failed, "status": { "mode": "native", "reason": "", "desktop": "windows" } }))
        }

        // ── game activity ─────────────────────────────────────────────────
        "rpcSelfTest" => rpc_host::self_test(),
        "getCurrentGame" | "getRunningProcesses" | "setCustomGames" | "setIgnoredProcesses" | "setGameDetectionEnabled" => {
            let games = app.state::<Games>().inner().clone();
            // The detector lock is released before rpc_host runs (it takes it too).
            let after: Option<bool> = {
                let mut d = games.lock().map_err(|_| "detector poisoned".to_string())?;
                match action {
                    "getCurrentGame" => {
                        let enabled = d.enabled;
                        drop(d);
                        // Electron answers with the merged game (scan + Rich Presence).
                        return Ok(if enabled { rpc_host::current_activity() } else { Value::Null });
                    }
                    "getRunningProcesses" => {
                        let mut v = game::running_processes();
                        v.sort();
                        return Ok(json!(v));
                    }
                    "setCustomGames" => {
                        let list: Vec<CustomGame> = args.first().and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default();
                        d.set_custom(&list);
                        let _ = lock()?.vault.set("gameCustomGames", &args.first().cloned().unwrap_or(json!([])).to_string());
                        None
                    }
                    "setIgnoredProcesses" => {
                        let list: Vec<String> = args.first().and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default();
                        d.set_ignored(&list);
                        let _ = lock()?.vault.set("gameIgnoredProcesses", &json!(list).to_string());
                        None
                    }
                    _ => {
                        d.enabled = args.first().and_then(Value::as_bool) == Some(true);
                        Some(d.enabled)
                    }
                }
            };
            match after {
                // The local Rich Presence listener runs only while game activity is shared.
                Some(on) => rpc_host::set_enabled(on),
                None => rpc_host::republish(),
            }
            Ok(Value::Null)
        }
        _ => Err(format!("[cipherline-next] electronAPI.{action} is not ported yet")),
    }
}

/// Poll like Electron (GAME_POLL_MS = 10 s); rescan Steam libraries every 5 min.
fn spawn_game_poller(_app: AppHandle, games: Games) {
    std::thread::spawn(move || {
        let mut last: Option<game::DetectedGame> = None;
        let mut steam_at: Option<Instant> = None;
        loop {
            let enabled = games.lock().map(|d| d.enabled).unwrap_or(false);
            if enabled {
                if steam_at.is_none_or(|t| t.elapsed() > Duration::from_secs(300)) {
                    let mut fresh = Detector::new();
                    fresh.rebuild_steam_cache();
                    if let Ok(mut d) = games.lock() {
                        d.steam = std::mem::take(&mut fresh.steam);
                        d.steam_appids = std::mem::take(&mut fresh.steam_appids);
                    }
                    steam_at = Some(Instant::now());
                }
                let now = games.lock().ok().and_then(|d| d.detect(&game::running_processes()));
                if now != last {
                    game_art_host::set_current(now.clone(), now.as_ref().and_then(|g| games.lock().ok().and_then(|d| d.steam_appids.get(&g.name).copied())));
                    // Merged with any Rich Presence and published by rpc_host.
                    rpc_host::set_scan(now.as_ref().map(|g| (g.name.clone(), g.process_name.clone())));
                    last = now;
                }
                rpc_host::tick_held_hint();
            } else if last.take().is_some() {
                game_art_host::set_current(None, None);
                rpc_host::set_scan(None);
            }
            std::thread::sleep(Duration::from_secs(10));
        }
    });
}

#[cfg(not(target_os = "macos"))]
/// Avatar for a toast: validated PNG data URL → a temp file Windows can read.
fn save_toast_icon(app: &AppHandle, id: &str, data_url: &str) -> Option<String> {
    let b64 = data_url.strip_prefix("data:image/png;base64,")?;
    let png = B64.decode(b64).ok().filter(|b| b.len() < 512 * 1024 && b.starts_with(b"\x89PNG"))?;
    let dir = app.path().app_cache_dir().ok()?.join("toast-icons");
    std::fs::create_dir_all(&dir).ok()?;
    let safe: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(64).collect();
    let p = dir.join(format!("{}.png", if safe.is_empty() { "icon".into() } else { safe }));
    std::fs::write(&p, png).ok()?;
    Some(format!("file:///{}", p.display().to_string().replace('\\', "/")))
}

/// WebView2 remembers typed form values (and offers to save passwords) in its profile folder, unencrypted; Electron's
/// Chromium has no autofill at all. The app's own secure store is the only place anything typed may persist.
#[cfg(windows)]
fn no_form_memory(w: &tauri::WebviewWindow) {
    let _ = w.with_webview(|wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let Ok(settings) = core.Settings() else { return };
        if let Ok(s4) = windows::core::Interface::cast::<ICoreWebView2Settings4>(&settings) {
            let _ = s4.SetIsGeneralAutofillEnabled(false);
            let _ = s4.SetIsPasswordAutosaveEnabled(false);
        }
    });
}
#[cfg(not(windows))]
fn no_form_memory(_w: &tauri::WebviewWindow) {}

/// The browser behaviour WebView2 has and Electron's window never had (electron/page-zoom-lock.ts and the default
/// Electron window):
/// - touchpad / touch-screen pinch zoom: Electron's `setVisualZoomLevelLimits(1, 1)`; WebView2 keeps it on even
///   with zoom control off, so a pinch on a precision touchpad shrank or blew up the whole app;
/// - swipe back / forward on a touch screen: Electron has none, WebView2 walks the page's history;
/// - browser-only keys, release builds only (debug keeps F12 / Ctrl+Shift+I for DevTools): Ctrl+P opened a print
///   dialog, Ctrl+F / F3 / Ctrl+G Edge's find bar over the app, Alt+Left / Alt+Right / BrowserBack stepped the
///   page's history. The page still receives every one of these keys (the app's own Ctrl+F search keeps working),
///   and text-editing keys (Ctrl+C / V / X / Z / A) are not browser keys. Reload (Ctrl+R / Ctrl+Shift+R / F5) is
///   put back by the shim, as Electron's default menu had it.
#[cfg(windows)]
fn lock_browser_input(w: &tauri::WebviewWindow) {
    let release = !cfg!(debug_assertions);
    let _ = w.with_webview(move |wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let Ok(settings) = core.Settings() else { return };
        if let Ok(s5) = windows::core::Interface::cast::<ICoreWebView2Settings5>(&settings) {
            let _ = s5.SetIsPinchZoomEnabled(false);
        }
        if let Ok(s6) = windows::core::Interface::cast::<ICoreWebView2Settings6>(&settings) {
            let _ = s6.SetIsSwipeNavigationEnabled(false);
        }
        if release {
            if let Ok(s3) = windows::core::Interface::cast::<ICoreWebView2Settings3>(&settings) {
                let _ = s3.SetAreBrowserAcceleratorKeysEnabled(false);
            }
        }
    });
}
#[cfg(not(windows))]
fn lock_browser_input(_w: &tauri::WebviewWindow) {}

/// Electron's `shell.openExternal` on Windows: ShellExecute "open". (`explorer.exe <url>`
/// split a long URL with `&` / `,` and opened File Explorer instead of the browser.)
#[cfg(windows)]
fn open_in_browser(url: &str) -> Result<(), String> {
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let r = unsafe { ShellExecuteW(None, windows::core::w!("open"), &windows::core::HSTRING::from(url), None, None, SW_SHOWNORMAL) };
    if r.0 as isize > 32 {
        Ok(())
    } else {
        Err(format!("could not open the link (ShellExecute {})", r.0 as isize))
    }
}
/// The program that takes links of this address's scheme (Electron's `getApplicationNameForProtocol`): `Some("")` =
/// none, `None` = this system gives no answer.
#[cfg(windows)]
fn link_handler_name(url: &str) -> Option<String> {
    use windows::Win32::UI::Shell::{AssocQueryStringW, ASSOCF_IS_PROTOCOL, ASSOCSTR_FRIENDLYAPPNAME};
    let scheme = windows::core::HSTRING::from(url.split_once(':')?.0);
    let mut buf = [0u16; 260];
    let mut len = buf.len() as u32;
    let r = unsafe { AssocQueryStringW(ASSOCF_IS_PROTOCOL, ASSOCSTR_FRIENDLYAPPNAME, &scheme, None, Some(windows::core::PWSTR(buf.as_mut_ptr())), &mut len) };
    Some(if r.is_ok() { String::from_utf16_lossy(&buf[..(len as usize).saturating_sub(1).min(buf.len())]) } else { String::new() })
}
#[cfg(not(windows))]
fn link_handler_name(_url: &str) -> Option<String> {
    None
}
#[cfg(not(windows))]
fn open_in_browser(url: &str) -> Result<(), String> {
    std::process::Command::new(if cfg!(target_os = "macos") { "open" } else { "xdg-open" }).arg(url).spawn().map(|_| ()).map_err(|e| e.to_string())
}

// ── tray ─────────────────────────────────────────────────────────────────
fn build_tray_menu(app: &AppHandle, st: &Value) -> tauri::Result<Menu<tauri::Wry>> {
    let status = st.get("status").and_then(Value::as_str).unwrap_or("online");
    let unread = st.get("unreadCount").and_then(Value::as_u64).unwrap_or(0);
    let dnd = st.get("dndManual").and_then(Value::as_bool).unwrap_or(false);
    let lock_ok = st.get("screenLockAvailable").and_then(Value::as_bool).unwrap_or(false);
    let label = |s: &str| match s {
        "online" => tr("Online"),
        "away" => tr("Away"),
        "dnd" => tr("Do Not Disturb"),
        _ => tr("Invisible"),
    };
    let statuses: Vec<CheckMenuItem<tauri::Wry>> = ["online", "away", "dnd", "offline"]
        .iter()
        .map(|s| CheckMenuItem::with_id(app, format!("status:{s}"), label(s), true, status == *s, None::<&str>))
        .collect::<tauri::Result<_>>()?;
    let status_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = statuses.iter().map(|i| i as &dyn tauri::menu::IsMenuItem<tauri::Wry>).collect();
    let open_label = if unread > 0 { trf("Open Cipherline ({count} unread)", &[("count", &unread.to_string())]) } else { tr("Open Cipherline") };
    Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "open", open_label, true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &Submenu::with_items(app, tr("Status"), true, &status_refs)?,
            &CheckMenuItem::with_id(app, "dnd", tr("Pause notifications"), true, dnd, None::<&str>)?,
            &MenuItem::with_id(app, "lock", tr("Lock Cipherline"), lock_ok, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "signout", tr("Sign out"), true, None::<&str>)?,
            &MenuItem::with_id(app, "quit", tr("Quit Cipherline"), true, None::<&str>)?,
        ],
    )
}

/// The page's last tray state, so a language switch can rebuild the menu in place.
static LAST_TRAY_STATE: Mutex<Option<Value>> = Mutex::new(None);

fn update_tray(app: &AppHandle, st: &Value) {
    *LAST_TRAY_STATE.lock().unwrap_or_else(|e| e.into_inner()) = Some(st.clone());
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Ok(menu) = build_tray_menu(app, st) {
            let _ = tray.set_menu(Some(menu));
        }
        // The tooltip follows the call state too: src/taskbar.rs owns it.
    }
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = build_tray_menu(app, &json!({}))?;
    let mut b = TrayIconBuilder::with_id(TRAY_ID).menu(&menu).tooltip("Cipherline").show_menu_on_left_click(false);
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    b.on_menu_event(|app, ev| {
        let id = ev.id().as_ref();
        match id {
            "open" => show_main(app),
            "dnd" => {
                let _ = app.emit_to("main", "cl:tray-toggle-dnd", ());
            }
            "lock" => {
                let _ = app.emit_to("main", "cl:tray-lock", ());
            }
            "signout" => {
                show_main(app);
                let _ = app.emit_to("main", "cl:tray-sign-out", ());
            }
            "quit" => {
                // A Discord import running in the background: ask first (off the UI thread: the dialog blocks).
                if !discord_import_host::QUIT_GUARD.is_running() {
                    begin_quit();
                    app.exit(0);
                    return;
                }
                let app = app.clone();
                std::thread::spawn(move || {
                    if confirm_import_quit(&app) {
                        begin_quit();
                        app.exit(0);
                    }
                });
            }
            s if s.starts_with("status:") => {
                let _ = app.emit_to("main", "cl:tray-set-status", &s["status:".len()..]);
            }
            _ => {}
        }
    })
    .on_tray_icon_event(|tray, ev| {
        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
            show_main(tray.app_handle());
        }
    })
    .build(app)?;
    Ok(())
}

// ── WebView2 permissions: mic / camera / notifications / clipboard / autoplay for OUR main frame only ──
#[cfg(windows)]
fn grant_own_origin_permissions(w: &WebviewWindow, origin: String, engine: Shared) {
    let win_for_fs = w.clone();
    let app_for_files = w.app_handle().clone();
    let _ = w.with_webview(move |wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        use webview2_com::PermissionRequestedEventHandler;
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        // webUtils.getPathForFile: the shim posts the native File objects of a file-input
        // change or a drop (`chrome.webview.postMessageWithAdditionalObjects`), and WebView2
        // hands each one over as an ICoreWebView2File carrying its real path. Those paths,
        // and only those, become readable by encryptFileToTemp (Electron's
        // resolvedFilePaths): never a path string the page supplies.
        let files_origin = origin.clone();
        let mut msg_token = Default::default();
        let _ = core.add_WebMessageReceived(
            &webview2_com::WebMessageReceivedEventHandler::create(Box::new(move |_sender, args| {
                let Some(args) = args else { return Ok(()) };
                let mut src = windows::core::PWSTR::null();
                args.Source(&mut src)?;
                if !web_permissions::same_origin(&webview2_com::take_pwstr(src), &files_origin) {
                    return Ok(());
                }
                let mut m = windows::core::PWSTR::null();
                if args.TryGetWebMessageAsString(&mut m).is_err() {
                    return Ok(());
                }
                let msg = webview2_com::take_pwstr(m);
                let Some(token) = msg.strip_prefix("cl-files:") else { return Ok(()) };
                let Ok(a2) = windows::core::Interface::cast::<ICoreWebView2WebMessageReceivedEventArgs2>(&args) else { return Ok(()) };
                let Ok(objs) = a2.AdditionalObjects() else { return Ok(()) };
                let mut n = 0u32;
                objs.Count(&mut n)?;
                let mut paths = Vec::new();
                for i in 0..n.min(1000) {
                    let path = objs
                        .GetValueAtIndex(i)
                        .ok()
                        .and_then(|o| windows::core::Interface::cast::<ICoreWebView2File>(&o).ok())
                        .and_then(|f| {
                            let mut p = windows::core::PWSTR::null();
                            f.Path(&mut p).ok()?;
                            Some(webview2_com::take_pwstr(p))
                        })
                        .unwrap_or_default();
                    if !path.is_empty() {
                        if let Ok(e) = engine.lock() {
                            e.fs().admit_resolved_file(std::path::Path::new(&path));
                        }
                    }
                    paths.push(path);
                }
                let _ = app_for_files.emit_to("main", "cl:file-paths", json!({ "token": token, "paths": paths }));
                Ok(())
            })),
            &mut msg_token,
        );
        // Main frame: the app's own origin, listed kinds only; everything else is denied. Iframes: see
        // `deny_frame_permissions` (the event below cannot tell which frame asked).
        let mut token = Default::default();
        let origin = origin.clone();
        let _ = core.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(move |_sender, args| {
                let Some(args) = args else { return Ok(()) };
                // Deny first: any error below leaves it denied.
                args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                // Decided afresh every time, never from a saved answer.
                if let Ok(a3) = windows::core::Interface::cast::<ICoreWebView2PermissionRequestedEventArgs3>(&args) {
                    let _ = a3.SetSavesInProfile(false);
                }
                let mut uri = windows::core::PWSTR::null();
                args.Uri(&mut uri)?;
                let uri = webview2_com::take_pwstr(uri);
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                args.PermissionKind(&mut kind)?;
                let kind = match kind {
                    COREWEBVIEW2_PERMISSION_KIND_MICROPHONE => web_permissions::Kind::Microphone,
                    COREWEBVIEW2_PERMISSION_KIND_CAMERA => web_permissions::Kind::Camera,
                    COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS => web_permissions::Kind::Notifications,
                    COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ => web_permissions::Kind::ClipboardRead,
                    COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY => web_permissions::Kind::Autoplay,
                    _ => web_permissions::Kind::Other,
                };
                if web_permissions::allow(kind, &uri, &origin, true) {
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                }
                Ok(())
            })),
            &mut token,
        );
        match windows::core::Interface::cast::<ICoreWebView2_4>(&core) {
            Ok(core4) => {
                let mut frame_token = Default::default();
                let _ = core4.add_FrameCreated(
                    &webview2_com::FrameCreatedEventHandler::create(Box::new(|_, args| {
                        if let Some(args) = args {
                            deny_frame_permissions(args.Frame()?);
                        }
                        Ok(())
                    })),
                    &mut frame_token,
                );
            }
            Err(e) => cl_host::hlog!("permissions: no frame events from this WebView2 runtime ({e})"),
        }
        // HTML fullscreen (the call view's `requestFullscreen`) must fill the screen, as it
        // does in Electron; by default WebView2 only fills its own bounds.
        let win = win_for_fs.clone();
        let mut fs_token = Default::default();
        let _ = core.add_ContainsFullScreenElementChanged(
            &webview2_com::ContainsFullScreenElementChangedEventHandler::create(Box::new(move |sender, _| {
                let Some(sender) = sender else { return Ok(()) };
                let mut on = windows::core::BOOL::default();
                sender.ContainsFullScreenElement(&mut on)?;
                html_fullscreen_changed(&win, on.as_bool());
                Ok(())
            })),
            &mut fs_token,
        );
    });
}
/// An iframe (a link embed, payments, a challenge widget) gets no permission at all, nested frames included. Marking
/// the request handled stops it reaching the main handler, which could mistake a delegated request for our own.
#[cfg(windows)]
unsafe fn deny_frame_permissions(frame: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Frame) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    if let Ok(f3) = windows::core::Interface::cast::<ICoreWebView2Frame3>(&frame) {
        let mut token = Default::default();
        let _ = f3.add_PermissionRequested(
            &webview2_com::FramePermissionRequestedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                args.SetHandled(true)
            })),
            &mut token,
        );
    }
    if let Ok(f7) = windows::core::Interface::cast::<ICoreWebView2Frame7>(&frame) {
        let mut token = Default::default();
        let _ = f7.add_FrameCreated(
            &webview2_com::FrameChildFrameCreatedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    deny_frame_permissions(args.Frame()?);
                }
                Ok(())
            })),
            &mut token,
        );
    }
}
/// What the window looks like right now, for `cl_host::html_fullscreen`.
#[cfg(windows)]
fn fs_facts(w: &WebviewWindow) -> Option<cl_host::html_fullscreen::Facts> {
    use cl_host::html_fullscreen::{Facts, Rect};
    let p = w.outer_position().ok()?;
    let s = w.outer_size().ok()?;
    Some(Facts { maximized: w.is_maximized().unwrap_or(false), fullscreen: w.is_fullscreen().unwrap_or(false), bounds: Rect { x: p.x, y: p.y, width: s.width, height: s.height } })
}

#[cfg(windows)]
fn fs_apply(w: &WebviewWindow, acts: &[cl_host::html_fullscreen::Act]) {
    use cl_host::html_fullscreen::Act;
    for a in acts {
        let _ = match a {
            Act::SetFullscreen(on) => w.set_fullscreen(*on),
            Act::Maximize => w.maximize(),
            Act::Unmaximize => w.unmaximize(),
            Act::SetBounds(r) => w.set_position(tauri::PhysicalPosition::new(r.x, r.y)).and_then(|_| w.set_size(tauri::PhysicalSize::new(r.width, r.height))),
        };
    }
}

/// A page's fullscreen request (a video's button, YouTube's, the call overlay) or its end, as reported by
/// WebView2's ContainsFullScreenElementChanged: real OS fullscreen of the whole display, and leaving it
/// puts the window back EXACTLY as it was (decisions: `cl_host::html_fullscreen`; Electron's
/// `html-fullscreen.ts`). Window-state saving is off for the whole span (window_state.rs).
#[cfg(windows)]
fn html_fullscreen_changed(win: &WebviewWindow, on: bool) {
    use cl_host::html_fullscreen::{self as hf, restore_plan};
    if on {
        if let Some(now) = fs_facts(win) {
            let acts = hf::with(|h| h.enter(now));
            fs_apply(win, &acts);
        }
        let _ = win.emit_to("main", "cl:fullscreen-change", true);
        return;
    }
    let Some((acts, pre)) = hf::with(|h| h.leave()) else {
        let _ = win.emit_to("main", "cl:fullscreen-change", false);
        return;
    };
    fs_apply(win, &acts);
    let _ = win.emit_to("main", "cl:fullscreen-change", false);
    // Once the OS has finished its own transition, check the window really is as it was.
    let win = win.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(hf::SETTLE_MS));
        if let Some(now) = fs_facts(&win) {
            fs_apply(&win, &restore_plan(&pre, &now));
        }
        hf::with(|h| h.finish());
        if let Some(ww) = win.app_handle().get_webview_window("main") {
            window_state::changed(&ww);
        }
        let _ = win.emit_to("main", "cl:maximize-change", win.is_maximized().unwrap_or(false));
    });
}

#[cfg(not(windows))]
fn grant_own_origin_permissions(_w: &WebviewWindow, _origin: String, _engine: Shared) {}

fn probe_keystore() {
    use sha2::{Digest, Sha256};
    let dir = keystore::roaming_dir("Cipherline");
    let r = keystore::resolve_electron_profile(&dir);
    let fp: String = r.key.map(|k| Sha256::digest(k).iter().take(8).map(|b| format!("{b:02x}")).collect()).unwrap_or_else(|| "-".into());
    println!("Electron profile : {}", dir.display());
    println!("store.key        : {} -> {:?}", r.form, r.status);
    println!("key fingerprint  : {fp} (sha256, first 8 bytes)");
    match std::fs::read(dir.join("secure-store.json")).ok().and_then(|b| serde_json::from_slice::<serde_json::Map<String, Value>>(&b).ok()) {
        Some(m) => {
            let opened = r.key.map(|k| m.iter().filter(|(name, e)| serde_json::from_value((*e).clone()).ok().and_then(|e| cl_host::vault::decrypt_entry(&k, name, &e)).is_some()).count());
            println!("secure-store.json: {} entries, {} open with that key", m.len(), opened.map(|n| n.to_string()).unwrap_or("-".into()));
        }
        None => println!("secure-store.json: not found / unreadable"),
    }
}

/// A start-up milestone for the Performance log (Settings → Advanced) and host.log: ms since the OS created the
/// process, so the loader's own time before `main` is included. Windows timing steps: docs/plans/next-open-fast-2026-12-18.md.
fn boot_mark(name: &'static str) {
    let ms = perf_host::process_uptime_ms();
    cl_host::hlog!("boot: {name} at {ms:.0} ms");
    perf_host::event(&format!("startup:{name}"), ms, Some("ms since process start"));
}

fn open_engine() -> Engine {
    // Where the data is (Settings → Storage; src/storage_host.rs decided it before this runs).
    let profile = storage_host::data_dir();
    handover_host::adopt_at_boot(&profile);
    handover_host::ensure_start_menu_shortcut(&profile);
    let resolved = keystore::load_or_create_poc_key(&profile);
    boot_mark("key-ready");
    // Never panics: an unreadable vault starts the app locked (boot_vault.rs).
    let boot_vault::BootVault { mut vault, key, status, corruption_backup } = boot_vault::open(&profile, resolved.key, resolved.status, now_ms());
    // Crash records are this machine's own: they stay in the default folder (src/storage_host.rs).
    boot_mark("vault-open");
    let moved = panic_ledger::merge_into(&mut vault, &storage_host::bootstrap_dir());
    if moved > 0 {
        cl_host::hlog!("crash records: {moved} panic(s) from earlier runs");
    }
    let kv = KvCrypto::new(key, status).with_reserved_ivs(vault.entry_ivs());
    let fs = FsState::new(profile.clone(), vault.get(cl_host::files::PICKED_DIRS_STORE_KEY));
    let mut e = Engine {
        // Read after the window exists (warm_ledgers) or at the first decrypt: ~35 ms of a full profile's 63 ms here.
        replay: ReplaySet::deferred(),
        channel_replay: ChannelReplay::deferred(),
        vault,
        kv: cl_host::bridge::shared_kv(kv),
        profile,
        corruption_backup,
        device_name: std::env::var("COMPUTERNAME").unwrap_or_else(|_| "Windows PC".into()),
        app_version: APP_VERSION.into(),
        now: now_ms,
        fs: cl_host::bridge::shared_fs(fs),
        master: key.map(Zeroizing::new),
        link: None,
        apps: Default::default(),
    };
    e.ensure_canary();
    e
}

fn main() {
    // Before any thread or WebView2 call: a release build takes no WebView2 override from the environment.
    let dropped_env = webview_env::sanitize_process_env(!cfg!(debug_assertions));
    // The own-device transfer engine runs in a child copy of this exe (src/near_host.rs): nothing of the app starts there.
    if std::env::args().nth(1).as_deref() == Some("--near-helper") {
        std::process::exit(near_host::child_main());
    }
    let started = Instant::now();
    smoke_host::init(started);
    if std::env::args().any(|a| a == "--probe-keystore") {
        return probe_keystore();
    }
    winnative::set_app_id();
    if let Ok(exe) = std::env::current_exe() { winnative::repair_start_with_windows(&exe.display().to_string()); }
    #[cfg(target_os = "macos")]
    cl_host::macnative::init();
    cl_host::hostlog::init(keystore::roaming_dir(PROFILE_DIR));
    boot_mark("main");
    #[cfg(windows)]
    crash_trace::init(keystore::roaming_dir(PROFILE_DIR));
    smoke_host::log_decision();
    // A panic aborts a release build: record it first, and offer that record instead of an "unclean exit".
    panic_ledger::install(keystore::roaming_dir(PROFILE_DIR), APP_VERSION, crash_host::clear_marker);
    if !dropped_env.is_empty() {
        cl_host::hlog!("ignored environment overrides: {}", dropped_env.join(", "));
    }
    cl_host::hlog!("start {APP_VERSION} webview {}", tauri::webview_version().unwrap_or_default());
    // Settings → Storage: a chosen data folder that is missing, or a move in flight, runs the
    // storage shell instead of the app (src/storage_shell.rs). Before the vault or WebView2 open.
    if let storage_host::Boot::Shell(bootstrap, decision) = storage_host::boot() {
        storage_shell::run(bootstrap, decision);
        return;
    }
    let engine: Shared = Arc::new(Mutex::new(open_engine()));
    boot_mark("engine-ready");
    // The file store, shared with cl_call / cl_bytes / cl_put so file I/O runs outside the engine lock.
    let shared_fs: SharedFs = engine.lock().map(|e| e.fs.clone()).expect("engine");
    let shared_kv: SharedKv = engine.lock().map(|e| e.kv.clone()).expect("engine");
    let profile = storage_host::data_dir();
    // Dev only: the renderer from the Vite server. A RELEASE build ignores the variable: setting a user environment
    // variable needs no elevation, so honouring it in an installed build would let any local program point the window
    // (and its host commands) at a page it serves (Electron MED-3, "one dev/prod switch, anchored to app.isPackaged").
    let dev_url = if cfg!(debug_assertions) { std::env::var("CL_RENDERER_URL").ok() } else { None };
    let start_hidden = std::env::args().any(|a| a == "--hidden") && engine.lock().map(|e| cl_host::bridge::pref(&e.vault, "startMinimized")).unwrap_or(false);

    {
        let e = engine.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(2));
            // Snapshot under the lock, write + fsync after releasing it (the file write is the slow part).
            let (seg, job) = e.lock().ok().map(|mut e| e.persist_ledgers_take()).unwrap_or((None, None));
            if let Some(seg) = seg {
                if let Err(err) = seg.run() {
                    cl_host::hlog!("channel replay: background save failed: {err}");
                }
            }
            if let Some(job) = job {
                if let Err(err) = job.run() {
                    cl_host::hlog!("vault: background flush failed: {err}");
                }
            }
        });
    }

    let games: Games = {
        let mut d = Detector::new();
        if let Ok(e) = engine.lock() {
            if let Some(list) = e.vault.get("gameCustomGames").and_then(|s| serde_json::from_str::<Vec<CustomGame>>(s).ok()) {
                d.set_custom(&list);
            }
            if let Some(list) = e.vault.get("gameIgnoredProcesses").and_then(|s| serde_json::from_str::<Vec<String>>(s).ok()) {
                d.set_ignored(&list);
            }
        }
        Arc::new(Mutex::new(d))
    };
    let games_for_setup = games.clone();
    let engine_for_exit = engine.clone();
    let engine_for_close = engine.clone();
    let engine_for_setup = engine.clone();
    let builder = tauri::Builder::default();
    // A smoke run (src/smoke_host.rs) is never "a second launch" of a real Next: it must not hand its argv to one
    // running on this machine, so it takes no single-instance lock.
    let builder = if smoke_host::active() {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            show_main(app);
            deeplink_host::second_instance(app, &argv);
        }))
    };
    builder
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    // Quick Screen Share shares "the window in front when the shortcut was
                    // pressed": remember it now, before Cipherline takes focus.
                    share_host::note_foreground();
                    let fired = shortcut.into_string().to_lowercase();
                    let table = SHORTCUTS.lock().map(|t| t.clone()).unwrap_or_default();
                    for (accel, action) in table {
                        let parsed: Result<tauri_plugin_global_shortcut::Shortcut, _> = accel.parse();
                        if parsed.is_ok_and(|p| p.into_string().to_lowercase() == fired) {
                            let _ = app.emit_to("main", "cl:global-shortcut", action);
                        }
                    }
                })
                .build(),
        )
        .on_window_event(move |w, e| {
            // The overlay window ("annot") has its own life: its focus and its many
            // resizes while it follows a shared window must not reach the renderer as
            // the MAIN window's focus / maximise state.
            if w.label() != "main" {
                return;
            }
            match e {
            tauri::WindowEvent::Focused(focused) => {
                cl_host::share::set_window_focused(*focused);
                if *focused {
                    memory_host::wake(w.app_handle());
                    repaint_host::shown(w.app_handle());
                } else if w.is_minimized().unwrap_or(false) || !w.is_visible().unwrap_or(true) {
                    repaint_host::hidden();
                }
                let ev = if *focused {
                    "cl:window-focus"
                } else if w.is_minimized().unwrap_or(false) {
                    "cl:window-minimize"
                } else if !w.is_visible().unwrap_or(true) {
                    "cl:window-hide"
                } else {
                    "cl:window-blur"
                };
                let _ = w.emit_to("main", ev, ());
            }
            tauri::WindowEvent::Resized(_) => {
                // Minimizing an unfocused window raises no focus event.
                if w.is_minimized().unwrap_or(false) {
                    repaint_host::hidden();
                }
                let max = w.is_maximized().unwrap_or(false);
                let _ = w.emit_to("main", "cl:maximize-change", max);
                if let Some(ww) = w.app_handle().get_webview_window("main") {
                    window_state::changed(&ww);
                }
                // a window minimum held while maximized is applied once it is restored
                theme_host::on_window_state_change(w.app_handle());
            }
            tauri::WindowEvent::Moved(_) => {
                if let Some(ww) = w.app_handle().get_webview_window("main") {
                    window_state::changed(&ww);
                }
                // another display can hold a different interface-size maximum (ui-scale.ts rule 4)
                theme_host::on_moved(w.app_handle());
                miniapps_host::web::window_moved();
            }
            tauri::WindowEvent::ScaleFactorChanged { .. } => theme_host::on_moved(w.app_handle()),
            tauri::WindowEvent::ThemeChanged(_) => {
                if let Some(engine) = w.app_handle().try_state::<Shared>() {
                    theme_host::on_system_theme_changed(w.app_handle(), engine.inner());
                }
            }
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if let Some(ww) = w.app_handle().get_webview_window("main") {
                    window_state::save_now(&ww);
                }
                // "Minimize to tray": the close button hides; Quit is in the tray menu.
                let to_tray = engine_for_close.lock().map(|e| cl_host::bridge::pref(&e.vault, "minimizeToTray")).unwrap_or(false);
                let is_quitting = QUITTING.load(Ordering::SeqCst);
                let hides_to_tray = to_tray && !is_quitting;
                // How the app ended, for a "closed unexpectedly" report with no crash behind it (host.log only).
                cl_host::hlog!("window: close asked{}", if hides_to_tray { " (hides to tray)" } else { "" });
                if hides_to_tray {
                    api.prevent_close();
                    let _ = w.hide();
                    repaint_host::hidden();
                    let _ = w.emit_to("main", "cl:window-hide", ());
                } else if cl_host::discord_import::quit_guard::should_ask_before_close(cl_host::discord_import::quit_guard::CloseState {
                    is_quitting,
                    hides_to_tray,
                    import_running: discord_import_host::QUIT_GUARD.is_running(),
                    confirmed: CLOSE_CONFIRMED_WHILE_IMPORTING.load(Ordering::SeqCst),
                }) {
                    // A real close while a Discord import runs: ask, then close again on "Quit anyway".
                    api.prevent_close();
                    let (app, win) = (w.app_handle().clone(), w.clone());
                    std::thread::spawn(move || {
                        if confirm_import_quit(&app) {
                            CLOSE_CONFIRMED_WHILE_IMPORTING.store(true, Ordering::SeqCst);
                            let _ = win.close();
                        }
                    });
                }
            }
            tauri::WindowEvent::Destroyed => cl_host::hlog!("window: destroyed"),
            _ => {}
            }
        })
        .manage(engine)
        .manage(shared_fs)
        .manage(shared_kv)
        .manage(games)
        .invoke_handler(tauri::generate_handler![cl_call, cl_bytes, cl_put, cl_host, cl_near_key])
        // In-chat apps' frames (WebView2: http://clapp.localhost/<bundle>/…), src/miniapps_host.rs. Off the UI thread.
        .register_asynchronous_uri_scheme_protocol("clapp", |_ctx, req, responder| {
            std::thread::spawn(move || responder.respond(miniapps_host::respond(&req)));
        })
        .setup(move |app| {
            boot_mark("setup");
            near_host::init(app.handle().clone(), engine_for_setup.clone());
            memory_host::spawn(app.handle().clone());
            // The Vite dev server's origins may call the host in a debug build only (capabilities/main.json lists the
            // bundled renderer alone).
            #[cfg(debug_assertions)]
            app.add_capability(
                tauri::ipc::CapabilityBuilder::new("dev-renderer")
                    .window("main")
                    .remote("http://cipherline.chat:5174/*".into())
                    .remote("http://localhost:5174/*".into())
                    .permission("core:event:default")
                    .permission("allow-cl-call")
                    .permission("allow-cl-bytes")
                    .permission("allow-cl-put")
                    .permission("allow-cl-host")
                    .permission("allow-cl-near-key"),
            )?;
            let url: tauri::Url = match &dev_url {
                Some(u) => u.parse()?,
                None => {
                    let dist = app.path().resource_dir()?.join("dist");
                    static_server::spawn(dist, NEXT_PROD_PORT)?;
                    format!("http://127.0.0.1:{NEXT_PROD_PORT}/").parse()?
                }
            };
            // Test aid of this preview build (Ctrl+Alt+Shift+F12, see the shim): Chromium's
            // fake camera + mic, for machines without devices. Shown in the title bar.
            let fake_media = engine_for_setup.lock().map(|e| e.vault.get("nextFakeMedia") == Some("true")).unwrap_or(false);
            // Optional SOCKS5 proxy (src/proxy.rs): OFF by default. On: a loopback relay carries the login and the browser
            // goes through it, TCP only for calls; if the relay cannot start the browser points at a dead port (closed).
            let proxy_cfg = proxy::read_saved(&profile);
            let proxy_relay = if proxy_cfg.active() {
                let pw = engine_for_setup.lock().map(|e| e.vault.get(proxy::PASSWORD_KEY).unwrap_or("").to_owned()).unwrap_or_default();
                let r = proxy::start_for_launch(&proxy_cfg, &pw);
                cl_host::hlog!("proxy: SOCKS5 ON for this launch ({})", if r.is_some() { "relay up" } else { "relay FAILED, blocked" });
                Some((proxy::webview_args(r.as_ref().map(|r| r.port)), r))
            } else {
                None
            };
            proxy::set_active(if proxy_cfg.active() { proxy_cfg } else { proxy::ProxyConfig::default() });
            let webview_args = if fake_media {
                cl_host::hlog!("fake media devices ON");
                format!("{WEBVIEW_ARGS} --use-fake-device-for-media-stream")
            } else {
                WEBVIEW_ARGS.to_string()
            };
            // Memory experiments on a real machine (allowlisted, see webview_env::parse_tuning).
            let webview_args = match std::fs::read_to_string(storage_host::bootstrap_dir().join(webview_env::TUNING_FILE)) {
                Ok(text) => {
                    let t = webview_env::parse_tuning(&text);
                    let s = t.summary();
                    cl_host::hlog!("webview tuning: {}", if s.is_empty() { "(none)" } else { &s });
                    if !s.is_empty() {
                        perf_host::event("webview:tuning", 0.0, Some(&s));
                    }
                    webview_env::apply_tuning(&webview_args, &t)
                }
                Err(_) => webview_args,
            };
            let webview_args = match &proxy_relay {
                Some((extra, _)) => format!("{webview_args} {extra}"),
                None => webview_args,
            };
            let webview_args = webview_env::strip_debug_switches(&webview_args, !cfg!(debug_assertions));
            // Data in a chosen folder: the HTTP cache stays on the local disk (Electron's disk-cache-dir).
            let webview_args = match storage_host::webview_args() {
                Some(extra) => format!("{webview_args} {extra}"),
                None => webview_args,
            };
            // A laptop with two GPUs: ask Chromium for the faster one (src/hybrid_gpu.rs, Electron's hybrid-gpu.ts).
            #[cfg(windows)]
            let webview_args = {
                let gaming = engine_for_setup.lock().map(|e| e.saved_startup_flags()["gamingVideo"].as_bool().unwrap_or(true)).unwrap_or(true);
                let t = Instant::now();
                let vendors: Vec<u32> = cl_host::share::gpu_devices().iter().filter_map(|d| d["vendorId"].as_u64()).map(|v| v as u32).collect();
                perf_host::event("startup:gpu-list-ms", t.elapsed().as_secs_f64() * 1000.0, Some("ms, DXGI adapter list"));
                match cl_host::hybrid_gpu::switch_for(gaming, &vendors) {
                    Some(sw) => {
                        cl_host::hlog!("gpu: hybrid ({vendors:x?}), asking for the high-performance GPU");
                        format!("{webview_args} {sw}")
                    }
                    None => webview_args,
                }
            };
            // Every webview of this app shares the main window's WebView2 profile and
            // browser arguments (one browser process; WebView2 refuses a second
            // environment with different options in the same folder).
            let _ = WEBVIEW_CFG.set((profile.join("WebView2"), webview_args.clone()));
            boot_mark("webview-args");
            let (saved_state, saved_phys) = window_state::load(&profile, &app.available_monitors().unwrap_or_default());
            let origin = url.origin();
            let origin_str = origin.ascii_serialization();
            // In-chat apps: only this renderer origin may frame an app (frame-ancestors).
            miniapps_host::init(app.handle(), &profile, vec![origin_str.clone()]);
            // The device theme (electron/theme-boot.ts): the window background is painted before the
            // renderer exists, and the boot state rides in front of the shim for the dev server.
            let (theme_colors, theme_boot) = theme_host::initial(app.handle(), &engine_for_setup);
            let (bg_r, bg_g, bg_b) = cl_host::theme::parse_hex_rgb(&theme_colors.window_background).unwrap_or((0x0B, 0x0F, 0x1E));
            let init_script = format!("{}{}{theme_boot}{SHIM}", host_platform_script(), smoke_host::init_script());
            let engine_for_load = engine_for_setup.clone();
            let app_for_windows = app.handle().clone();
            let app_for_redirects = app.handle().clone();
            // The first window with the page's data folder: a damaged store has to be put right before it exists. Here
            // no second instance is left (it handed over and ended before setup) and the port is ours.
            store_safety_host::prepare(&profile, &url.origin().ascii_serialization());
            boot_mark("store-checked");
            let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("Cipherline");
            // Windows: frameless, like Electron's `frame:false` + titleBarOverlay: the renderer's
            // top bar is the title bar (its `-webkit-app-region: drag` areas move the
            // window — wry turns on WebView2 non-client regions) and the shim draws the
            // caption buttons where Electron's native overlay sits.
            #[cfg(not(target_os = "macos"))]
            let w = w.decorations(false);
            // macOS: Electron's titleBarStyle 'hiddenInset': the native traffic lights over
            // the renderer's own top bar, no title text.
            #[cfg(target_os = "macos")]
            let w = w
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(14.0, 18.0));
            let w = w
                .shadow(true)
                .background_color(tauri::window::Color(bg_r, bg_g, bg_b, 0xFF))
                .inner_size(saved_state.width, saved_state.height)
                .min_inner_size(1000.0, 720.0)
                .visible(!start_hidden)
                .content_protected(true) // == win.setContentProtection(true)
                .data_directory(profile.join("WebView2"))
                .additional_browser_args(&webview_args)
                .initialization_script(&init_script)
                // Electron's will-navigate + setWindowOpenHandler(deny): the window never leaves its own origin and
                // never opens a popup. Nothing is opened in the browser from here either: links go through the
                // renderer's `openExternal` (after its leaving-Cipherline warning), never around it.
                .on_navigation(move |u| {
                    let own = u.origin() == origin;
                    // A payment method's redirect gets a window of its own; this one stays (src/pay_window_host.rs).
                    if !own {
                        pay_window_host::redirect(&app_for_redirects, u);
                    }
                    own
                })
                // One exception, by a one-time ticket: the empty page the call is drawn into (src/call_popout_host.rs).
                .on_new_window(move |u, f| call_popout_host::decide(&app_for_windows, &u, f))
                .on_page_load(move |_w, p| {
                    if matches!(p.event(), tauri::webview::PageLoadEvent::Finished) {
                        cl_host::hlog!("page loaded {} ms after start", started.elapsed().as_millis());
                        perf_host::event("startup:did-finish-load", started.elapsed().as_millis() as f64, Some("ms since process start"));
                    }
                    if matches!(p.event(), tauri::webview::PageLoadEvent::Started) {
                        // A reload ends a live theme preview (Electron: theme:get-sync).
                        theme_host::on_page_load(_w.app_handle(), &engine_for_load);
                        // A reload ends the page that asked for "Now playing" (Electron: did-navigate).
                        media_host::shutdown();
                        REPLIES.lock().unwrap().mark_lost();
                        // A reload ends the page's import: nothing to ask about any more (Electron: did-navigate).
                        discord_import_host::QUIT_GUARD.set_running(false);
                        // A reloaded page holds no grants or shares (Electron: forgetSender).
                        share_host::forget_page();
                        // A reloaded page holds no app frames (Electron: closeFramesOf on did-start-navigation).
                        miniapps_host::on_page_load();
                        miniapps_host::web::page_gone();
                        // The page that draws into the call window is going, and so is the window.
                        call_popout_host::close(_w.app_handle(), "the app reloaded");
                        // A reloaded page has no call, share or camera (Electron: did-navigate).
                        boost_host::set_in_call(false);
                        boost_host::set_sharing(false);
                        boost_host::set_camera_live(false);
                    }
                })
                .build()?;
            boot_mark("window-built");
            if start_hidden {
                repaint_host::hidden();
            }
            // Work the first paint does not need, while WebView2 starts its own processes: the replay ledgers
            // (deferred in open_engine) and the one-time GIF file rename.
            {
                let (engine, fs) = (engine_for_setup.clone(), app.state::<SharedFs>().inner().clone());
                let _ = std::thread::Builder::new().name("cl-boot-warm".into()).spawn(move || {
                    let t = Instant::now();
                    if let Ok(mut e) = engine.lock() {
                        e.warm_ledgers();
                    }
                    let ledgers_ms = t.elapsed().as_millis();
                    // Saved GIFs / My Emojis written by Next builds before 2026-12-11 lack `.enc`.
                    let healed = fs.lock().map(|f| f.heal_gif_names()).unwrap_or_default();
                    if healed != cl_host::files::GifHeal::default() {
                        cl_host::hlog!("gif files: renamed {} to .enc, kept {}, failed {}", healed.renamed, healed.kept, healed.failed);
                    }
                    cl_host::hlog!("boot: replay ledgers read in {ledgers_ms} ms (after the window)");
                    perf_host::event("startup:ledgers-ms", ledgers_ms as f64, Some("ms, off the window path"));
                });
            }
            // Link-preview page snapshots (hidden, locked-down window per job; src/snapshot_host.rs).
            snapshot_host::init(app.handle());
            // A file with a physical rectangle is placed by it (mixed-DPI desks, src/window_geom.rs `phys`), and
            // centred when that rectangle is off every screen now; an older file keeps the logical x/y rule.
            match (saved_phys, saved_state.phys.is_some(), saved_state.x, saved_state.y) {
                (Some((x, y)), _, _, _) => {
                    let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
                }
                (None, false, Some(x), Some(y)) => {
                    let _ = w.set_position(tauri::LogicalPosition::new(x, y));
                }
                _ => {
                    let _ = w.center();
                }
            }
            // The saved position passed a logical-px check; make sure it really landed on a display.
            window_state::ensure_on_screen(&w);
            if saved_state.is_maximized {
                let _ = w.maximize();
            }
            window_state::seed(&w);
            // Interface size: minimum + grow for the stored scale FIRST, then the zoom (ui-scale.ts rule 5).
            theme_host::apply_ui_scale(app.handle(), &engine_for_setup, "init");
            grant_own_origin_permissions(&w, origin_str, engine_for_setup.clone());
            call_popout_host::watch(&w);
            miniapps_host::watch(&w);
            youtube_referer::watch(&w);
            no_form_memory(&w);
            lock_browser_input(&w);
            process_host::watch(&w);
            // A smoke run touches nothing outside its throwaway profile: no tray icon, no updater, no cipherline://
            // registration, no Rich Presence pipe; it quits on its own (src/smoke_host.rs).
            let smoke = smoke_host::active();
            if smoke {
                smoke_host::spawn_deadline(app.handle().clone());
            } else {
                setup_tray(app.handle())?;
            }
            spawn_game_poller(app.handle().clone(), games_for_setup.clone());
            spawn_hold_poller(app.handle().clone());
            power_host::spawn(app.handle().clone());
            if !smoke {
                update_host::spawn(app.handle().clone());
                deeplink_host::init();
            }
            perf_host::spawn(app.handle().clone());
            storage_host::spawn_monitor(app.handle().clone());
            share_host::spawn_presence_watch(app.handle().clone());
            crash_host::init(engine_for_setup.clone());
            let gaming = engine_for_setup.lock().map(|e| e.saved_startup_flags()["gamingVideo"].as_bool().unwrap_or(true)).unwrap_or(true);
            boost_host::spawn(app.handle().clone(), gaming);
            if !smoke {
                rpc_host::init(app.handle().clone(), games_for_setup.clone());
            }
            Ok(())
        })
        .build(tauri_context())
        .expect("tauri app")
        // (OS wake/unlock comes from src/power_host.rs: RunEvent::Resumed fires once at
        // startup on desktop, never after a sleep.)
        .run(move |app, event| {
            if let tauri::RunEvent::Exit = event {
                cl_host::hlog!("exit: event loop ended");
            }
            if let tauri::RunEvent::ExitRequested { .. } = event {
                cl_host::hlog!("exit: asked");
                begin_quit();
                media_host::shutdown();
                let _ = app.emit_to("main", "cl:before-quit", ());
                if let Ok(mut e) = engine_for_exit.lock() {
                    e.persist_ledgers();
                }
                store_safety_host::note_now();
            }
        });
}
