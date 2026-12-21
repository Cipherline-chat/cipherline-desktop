//! `cipherline://` deep links and the install hand-off: the host side of Electron's
//! `deep-link:*` and `attribution:peek-clipboard` (`electron/main.ts`). Parsing and
//! validation are in `cl_host::deep_link`.
//!
//! The app makes itself the `cipherline://` handler at every start (Windows only), also
//! while Electron is still installed: Next owns the scheme (owner, 2026-12-13). Electron
//! defers to an installed Next (`electron/protocol-owner.ts`), and the NSIS installer
//! hooks (`windows/installer-hooks.nsh`) write the same key at install and remove it, if it is
//! still ours, at uninstall.
//!
//! A code arrives on the command line (cold start) or from a second launch (the
//! single-instance plugin hands over its argv). It is pushed to the page and also
//! parked until the page pulls it, which covers a push that lands before the page's
//! listener exists; the first read clears it.

use cl_host::deep_link::{self, Link};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

static PENDING_INVITE: Mutex<Option<String>> = Mutex::new(None);
static PENDING_REF: Mutex<Option<String>> = Mutex::new(None);
static PENDING_THEME: Mutex<Option<String>> = Mutex::new(None);
static PENDING_DISCOVER: Mutex<Option<String>> = Mutex::new(None);
/// invite code -> (`#k=` secret, expiry in ms). Memory only, never logged or emitted; at most 20, 10 minutes each,
/// taken (and removed) by the page when it opens that invite. Same shape as main.ts `deepLinkInviteSecrets`.
static INVITE_SECRETS: Mutex<Vec<(String, String, u128)>> = Mutex::new(Vec::new());

fn now_ms() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis())
}

/// Keep the secret a launch's invite link carried (if any) until the page asks for it.
fn stash_invite_secret(url: &str) {
    let (Some(code), Some(secret)) = (deep_link::parse_invite_url(url), deep_link::parse_invite_secret(url)) else { return };
    let mut m = INVITE_SECRETS.lock().unwrap();
    let now = now_ms();
    m.retain(|(c, _, until)| *until >= now && *c != code);
    if m.len() < 20 {
        m.push((code, secret, now + 10 * 60_000));
    }
}

fn take_invite_secret(code: &str) -> Option<String> {
    let mut m = INVITE_SECRETS.lock().unwrap();
    let i = m.iter().position(|(c, _, _)| c == code)?;
    let (_, secret, until) = m.remove(i);
    (until >= now_ms()).then_some(secret)
}

fn park(link: &Link) {
    match link {
        Link::Invite(c) => *PENDING_INVITE.lock().unwrap() = Some(c.clone()),
        Link::Ref(c) => *PENDING_REF.lock().unwrap() = Some(c.clone()),
        Link::Theme(c) => *PENDING_THEME.lock().unwrap() = Some(c.clone()),
        Link::Discover(c) => *PENDING_DISCOVER.lock().unwrap() = Some(c.clone()),
    }
}

/// At start: register the scheme if it is ours to take, and park any link this
/// launch carries.
pub fn init() {
    register_if_allowed(&crate::storage_host::data_dir());
    let argv: Vec<String> = std::env::args().collect();
    if let Some(url) = deep_link::extract_from_argv(&argv) {
        stash_invite_secret(&url);
    }
    if let Some(link) = deep_link::from_argv(&argv) {
        cl_host::hlog!("deep link at start: {}", kind(&link));
        park(&link);
    }
}

/// A second launch handed over its argv (the window is already being raised).
pub fn second_instance(app: &AppHandle, argv: &[String]) {
    let Some(url) = deep_link::extract_from_argv(argv) else { return };
    let Some(link) = deep_link::parse_url(&url) else { return };
    stash_invite_secret(&url);
    cl_host::hlog!("deep link from a second launch: {}", kind(&link));
    park(&link);
    let _ = match &link {
        Link::Invite(c) => app.emit("cl:deep-link-invite", c),
        Link::Ref(c) => app.emit("cl:deep-link-ref", c),
        Link::Theme(c) => app.emit("cl:deep-link-theme", c),
        Link::Discover(c) => app.emit("cl:deep-link-discover", c),
    };
}

fn kind(l: &Link) -> &'static str {
    match l {
        Link::Invite(_) => "invite",
        Link::Ref(_) => "ref",
        Link::Theme(_) => "theme",
        Link::Discover(_) => "discover",
    }
}

pub fn action(action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    Some(Ok(match action {
        "takeDeepLinkInviteSecret" => args.first().and_then(Value::as_str).and_then(take_invite_secret).map_or(Value::Null, |s| json!(s)),
        "deepLinkGetPending" => json!(PENDING_INVITE.lock().unwrap().take()),
        "deepLinkGetPendingRef" => json!(PENDING_REF.lock().unwrap().take()),
        "deepLinkGetPendingTheme" => json!(PENDING_THEME.lock().unwrap().take()),
        "deepLinkGetPendingDiscover" => json!(PENDING_DISCOVER.lock().unwrap().take()),
        // Read-only, and only ever one of OUR links, never raw clipboard text.
        "peekAttributionClipboard" => arboard::Clipboard::new()
            .and_then(|mut c| c.get_text())
            .ok()
            .and_then(|t| deep_link::parse_attribution_clipboard(&t))
            .map_or(Value::Null, |l| l.to_json()),
        _ => return None,
    }))
}

/// `profile` is Next's own profile folder (where the hand-over state lives).
pub fn register_if_allowed(profile: &Path) {
    if !cfg!(windows) {
        return;
    }
    let state = cl_host::handover::state(profile);
    if deep_link::should_register(state.as_deref(), crate::handover_host::electron_installed()) {
        register_protocol();
    } else {
        cl_host::hlog!("deep link: cipherline:// not claimed (should_register said no)");
    }
}

#[cfg(windows)]
fn register_protocol() {
    use windows::core::{w, PCWSTR};
    use windows::Win32::System::Registry::{RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
    let Ok(exe) = std::env::current_exe() else { return };
    let set = |sub: PCWSTR, name: PCWSTR, value: &str| {
        let wide: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
        let bytes = (wide.len() * 2) as u32;
        unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, sub, name, REG_SZ.0, Some(wide.as_ptr().cast()), bytes) }
    };
    // What Electron's setAsDefaultProtocolClient('cipherline') writes on Windows.
    let cmd = format!("\"{}\" \"%1\"", exe.display());
    let r = [
        set(w!(r"Software\Classes\cipherline"), PCWSTR::null(), "URL:cipherline"),
        set(w!(r"Software\Classes\cipherline"), w!("URL Protocol"), ""),
        set(w!(r"Software\Classes\cipherline\shell\open\command"), PCWSTR::null(), &cmd),
    ];
    if let Some(e) = r.iter().find(|e| e.is_err()) {
        cl_host::hlog!("deep link: could not register cipherline:// ({e:?})");
    }
}

#[cfg(not(windows))]
fn register_protocol() {}
