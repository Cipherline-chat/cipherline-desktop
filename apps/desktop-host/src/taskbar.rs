//! Taskbar overlay glyph + tray tooltip — Electron's badge.ts / tray.ts.
//!
//! ONE overlay glyph (mention > deafened > muted > unread dot), the exact
//! pixels of electron/overlay-glyphs.ts (`cl_host::overlay_glyphs`), and the
//! tray tooltip naming the call state. Explorer round trips are only made for
//! a CHANGED result (an overlay is re-applied after 30 s anyway, in case
//! Explorer dropped it), and the speaking flip — the one state that changes
//! several times a second — reaches the tooltip at most once per second,
//! trailing edge, so it still ends up right.

#[cfg(windows)]
use cl_host::overlay_glyphs::overlay_rgba;
use cl_host::overlay_glyphs::{resolve_overlay, tray_tip, OverlayInputs, OverlayKind};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const NAME: &str = "Cipherline";
const OVERLAY_REFRESH: Duration = Duration::from_secs(30);
const SPEAKING_FLIP_MIN: Duration = Duration::from_millis(1000);

#[derive(Default)]
struct St {
    in_call: bool,
    speaking: bool,
    muted: bool,
    deafened: bool,
    unread: u64,
    mention: bool,
    overlay: Option<(OverlayKind, Instant)>,
    tip: String,
    tip_at: Option<Instant>,
    tip_pending: bool,
}
static ST: Mutex<Option<St>> = Mutex::new(None);

pub fn set_unread(app: &AppHandle, count: u64, mention: Option<bool>) {
    {
        let mut g = ST.lock().unwrap();
        let s = g.get_or_insert_with(St::default);
        s.unread = count;
        if let Some(m) = mention {
            s.mention = m;
        }
    }
    apply(app);
}

/// Re-apply the tooltip (after a language switch: its words changed, the state did not).
pub fn refresh(app: &AppHandle) {
    apply(app);
}

pub fn set_call(app: &AppHandle, in_call: bool, speaking: bool, muted: bool, deafened: bool) {
    {
        let mut g = ST.lock().unwrap();
        let s = g.get_or_insert_with(St::default);
        s.in_call = in_call;
        s.speaking = speaking;
        s.muted = muted;
        s.deafened = deafened;
    }
    apply(app);
}

fn apply(app: &AppHandle) {
    let (overlay, tip, delay) = {
        let mut g = ST.lock().unwrap();
        let s = g.get_or_insert_with(St::default);
        let (kind, _desc) = resolve_overlay(&OverlayInputs { in_call: s.in_call, is_deafened: s.deafened, is_muted: s.muted, has_mention: s.mention, unread_count: s.unread });
        let overlay = match s.overlay {
            Some((k, at)) if k == kind && at.elapsed() < OVERLAY_REFRESH => None,
            _ => {
                s.overlay = Some((kind, Instant::now()));
                Some(kind)
            }
        };
        let want = tray_tip(NAME, s.in_call, s.speaking, s.muted, s.deafened, s.unread);
        let mut tip = None;
        let mut delay = None;
        if want != s.tip {
            let (speaking, in_call) = (format!("· {}", cl_host::host_i18n::tr("Speaking")), format!("· {}", cl_host::host_i18n::tr("In a call")));
            let speaking_pair = |t: &str| t.ends_with(&speaking) || t.ends_with(&in_call);
            let wait = s.tip_at.map(|at| SPEAKING_FLIP_MIN.saturating_sub(at.elapsed())).unwrap_or_default();
            if speaking_pair(&want) && speaking_pair(&s.tip) && !wait.is_zero() {
                if !s.tip_pending {
                    s.tip_pending = true;
                    delay = Some(wait);
                }
            } else {
                s.tip = want.clone();
                s.tip_at = Some(Instant::now());
                tip = Some(want);
            }
        }
        (overlay, tip, delay)
    };
    // Windows: the taskbar overlay glyph. macOS: the Dock badge carries the
    // unread count only, as Electron's badge.ts does (app.dock.setBadge).
    #[cfg(windows)]
    if let Some(kind) = overlay {
        if let Some(w) = app.get_webview_window("main") {
            let icon = overlay_rgba(kind).map(|(size, px)| tauri::image::Image::new_owned(px, size as u32, size as u32));
            let _ = w.set_overlay_icon(icon);
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = overlay;
        let unread = ST.lock().unwrap().as_ref().map(|s| s.unread).unwrap_or(0);
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.set_badge_label(if unread > 0 { Some(unread.to_string()) } else { None });
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = overlay;
    if let Some(t) = tip {
        if let Some(tray) = app.tray_by_id(crate::TRAY_ID) {
            let _ = tray.set_tooltip(Some(t));
        }
    }
    if let Some(d) = delay {
        let a = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(d);
            if let Some(s) = ST.lock().unwrap().as_mut() {
                s.tip_pending = false;
                s.tip_at = None;
            }
            apply(&a);
        });
    }
}
