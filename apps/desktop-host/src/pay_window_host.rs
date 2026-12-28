//! Paying without leaving the app: the windows Stripe needs beyond its own frames (Electron:
//! electron/payment-windows.ts; rules: `cl_host::pay_window`). Neither window has host access (no capability names
//! it), and nothing it says is trusted for money: the page reads the payment back from Stripe.

use cl_host::pay_window::{self as rules, Nav};
use serde_json::{json, Value};
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::time::Duration;
use tauri::webview::{NewWindowFeatures, NewWindowResponse, WebviewWindowBuilder};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WindowEvent};

const REDIRECT: &str = "pay-redirect";
const POPUP: &str = "pay-bank";
const SIZE: (f64, f64) = (500.0, 720.0);
/// Long enough to sign in and pass a bank check.
const GIVE_UP: Duration = Duration::from_secs(20 * 60);

/// The confirm now waiting to hear about a redirect.
static WAITING: Mutex<Option<Sender<&'static str>>> = Mutex::new(None);

fn settle(outcome: &'static str) {
    if let Some(tx) = WAITING.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = tx.send(outcome);
    }
}

pub fn action(app: &AppHandle, action: &str) -> Option<Result<Value, String>> {
    match action {
        // Runs on a blocking thread (cl_host).
        "payRedirectWait" => {
            settle("none");
            let (tx, rx) = mpsc::channel();
            *WAITING.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
            Some(Ok(json!(rx.recv_timeout(GIVE_UP).unwrap_or("none"))))
        }
        "payRedirectDone" => {
            if app.get_webview_window(REDIRECT).is_none() {
                settle("none");
            }
            Some(Ok(Value::Null))
        }
        _ => None,
    }
}

/// The main window was about to leave for `url` (and will not). Opens the payment window if a confirm is waiting.
pub fn redirect(app: &AppHandle, url: &tauri::Url) {
    if !rules::is_stripe_redirect(url.as_str()) || WAITING.lock().unwrap_or_else(|e| e.into_inner()).is_none() {
        return;
    }
    let (app, url) = (app.clone(), url.clone());
    // Never from inside the navigation handler: building a window there deadlocks WebView2.
    std::thread::spawn(move || {
        if let Some(w) = app.get_webview_window(REDIRECT) {
            let _ = w.set_focus();
            return;
        }
        if let Err(e) = open_redirect(&app, url) {
            cl_host::hlog!("payment window: could not open ({e})");
            settle("closed");
        }
    });
}

fn open_redirect(app: &AppHandle, url: tauri::Url) -> tauri::Result<()> {
    let (nav_app, title_app) = (app.clone(), app.clone());
    let mut b = WebviewWindowBuilder::new(app, REDIRECT, WebviewUrl::External(url))
        .title("Payment")
        .inner_size(SIZE.0, SIZE.1)
        .content_protected(true)
        .incognito(true)
        .on_navigation(move |u| match rules::classify(u) {
            Nav::Allow => {
                // No address bar, so the title says which site is asking for the password.
                if let (Some(w), Some(host)) = (title_app.get_webview_window(REDIRECT), u.host_str()) {
                    let _ = w.set_title(&format!("Payment · {host}"));
                }
                true
            }
            Nav::Block => false,
            Nav::Returned => {
                settle("returned");
                let app = nav_app.clone();
                std::thread::spawn(move || {
                    if let Some(w) = app.get_webview_window(REDIRECT) {
                        let _ = w.destroy();
                    }
                });
                false
            }
        })
        .on_new_window(|_, _| NewWindowResponse::Deny);
    if let Some((dir, browser_args)) = crate::WEBVIEW_CFG.get() {
        b = b.data_directory(dir.clone()).additional_browser_args(browser_args);
    }
    if let Some(main) = app.get_webview_window("main") {
        b = b.parent(&main)?;
    }
    b.build()?.on_window_event(|e| {
        if matches!(e, WindowEvent::Destroyed) {
            settle("closed");
        }
    });
    Ok(())
}

/// A bank's sign-in that `call_popout_host::watch` has allowed. It shares the opener's environment, which is what
/// lets Stripe's frame hear back from it.
pub fn popup(app: &AppHandle, url: &tauri::Url, features: NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    if app.get_webview_window(POPUP).is_some() {
        return NewWindowResponse::Deny;
    }
    match build_popup(app, url, features) {
        Ok(window) => NewWindowResponse::Create { window },
        Err(e) => {
            cl_host::hlog!("bank window: could not open ({e})");
            NewWindowResponse::Deny
        }
    }
}

fn build_popup(app: &AppHandle, url: &tauri::Url, features: NewWindowFeatures) -> tauri::Result<WebviewWindow> {
    let title = format!("Payment · {}", url.host_str().unwrap_or_default());
    let mut b = WebviewWindowBuilder::new(app, POPUP, WebviewUrl::External("about:blank".parse().map_err(|_| tauri::Error::WindowNotFound)?))
        .window_features(features)
        .title(title)
        .inner_size(SIZE.0, SIZE.1)
        .content_protected(true)
        .on_navigation(|u| rules::classify(u) != Nav::Block)
        .on_new_window(|_, _| NewWindowResponse::Deny);
    if let Some(main) = app.get_webview_window("main") {
        b = b.parent(&main)?;
    }
    b.build()
}
