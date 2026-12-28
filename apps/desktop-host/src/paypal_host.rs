//! PayPal's approval page in a window of the app's own (Electron: electron/paypal-window.ts). The window has
//! no host access (no capability names it), keeps nothing (in-private), and the page only learns
//! "approved" or "cancelled": the server verifies the approval with PayPal.

use cl_host::paypal::{self, Nav};
use serde_json::{json, Value};
use std::sync::mpsc;
use std::time::Duration;
use tauri::webview::{NewWindowResponse, WebviewWindowBuilder};
use tauri::{AppHandle, Manager, WebviewUrl, WindowEvent};

const LABEL: &str = "paypal";
/// Long enough to sign in and pass a bank check.
const GIVE_UP: Duration = Duration::from_secs(20 * 60);

pub fn action(app: &AppHandle, action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    (action == "paypalApprove").then(|| approve(app, args.first().and_then(Value::as_str).unwrap_or_default()))
}

/// Runs on a blocking thread (cl_host), so building a window here cannot deadlock the main thread.
fn approve(app: &AppHandle, url: &str) -> Result<Value, String> {
    if !paypal::is_start_url(url) {
        return Ok(json!("cancelled"));
    }
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.set_focus();
        return Ok(json!("cancelled"));
    }
    let parsed: tauri::Url = url.parse().map_err(|_| "invalid url".to_string())?;
    let (tx, rx) = mpsc::channel::<bool>();
    let (nav_tx, title_app) = (tx.clone(), app.clone());
    let mut b = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(parsed))
        .title("PayPal")
        .inner_size(500.0, 720.0)
        .content_protected(true)
        .incognito(true)
        .on_navigation(move |u| match paypal::classify(u) {
            Nav::Allow => {
                // No address bar, so the title says which site is asking for the password.
                if let (Some(w), Some(host)) = (title_app.get_webview_window(LABEL), u.host_str()) {
                    let _ = w.set_title(&format!("PayPal · {host}"));
                }
                true
            }
            Nav::Block => false,
            end => {
                let _ = nav_tx.send(end == Nav::Approved);
                false
            }
        })
        .on_new_window(|_, _| NewWindowResponse::Deny);
    if let Some((dir, browser_args)) = crate::WEBVIEW_CFG.get() {
        b = b.data_directory(dir.clone()).additional_browser_args(browser_args);
    }
    if let Some(main) = app.get_webview_window("main") {
        b = b.parent(&main).map_err(|e| e.to_string())?;
    }
    let w = b.build().map_err(|e| e.to_string())?;
    w.on_window_event(move |e| {
        if matches!(e, WindowEvent::Destroyed) {
            let _ = tx.send(false);
        }
    });
    let approved = rx.recv_timeout(GIVE_UP).unwrap_or(false);
    let _ = w.destroy();
    Ok(json!(if approved { "approved" } else { "cancelled" }))
}
