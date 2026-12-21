//! Windows-native pieces of the host (cfg(windows) only; stubs elsewhere so
//! the library still builds and tests on Linux).
//!
//! - App identity: `AppUserModelID` = `chat.cipherline.next`, so toasts and the
//!   taskbar group belong to Cipherline Next, never to the live Electron app.
//! - Toasts (WinRT) with an inline reply box; activation (click / reply) is
//!   handed back through a callback (→ `notification:clicked` / `:replied`).
//! - System idle time (GetLastInputInfo), start-with-Windows (HKCU Run).
//! - WebView2 permission policy: mic / camera / notifications / clipboard are
//!   granted ONLY for the app's own renderer origin (Electron's permission
//!   handler did the same); everything else keeps WebView2's default.

pub const AUMID: &str = "chat.cipherline.next";
pub const RUN_VALUE: &str = "CipherlineNext";

#[derive(Debug, Clone)]
pub enum ToastEvent {
    Clicked { conv_id: String },
    Replied { conv_id: String, text: String },
}

/// XML-escape for toast text and attributes.
pub fn xml_escape(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            '\'' => o.push_str("&apos;"),
            c if (c as u32) < 0x20 && c != '\n' && c != '\t' => {}
            c => o.push(c),
        }
    }
    o
}

/// Toast XML. `launch` carries the conversation id back on activation.
/// Text is clipped like Electron's notifications (title 64, body 200 chars).
pub fn toast_xml(title: &str, body: &str, conv_id: &str, reply: Option<&str>, icon_path: Option<&str>) -> String {
    let clip = |s: &str, n: usize| -> String { s.chars().take(n).collect() };
    let launch = xml_escape(&format!("conv={conv_id}"));
    let image = icon_path
        .map(|p| format!(r#"<image placement="appLogoOverride" hint-crop="circle" src="{}"/>"#, xml_escape(p)))
        .unwrap_or_default();
    let actions = match reply {
        Some(ph) => format!(
            r#"<actions><input id="reply" type="text" placeHolderContent="{}"/><action content="{}" arguments="{}" hint-inputId="reply"/></actions>"#,
            xml_escape(&clip(ph, 64)),
            xml_escape(&crate::host_i18n::tr("Send")),
            xml_escape(&format!("reply={conv_id}"))
        ),
        None => String::new(),
    };
    format!(
        // Silent: the renderer plays its own sound (Electron passes `silent: true`); without this a
        // message rang twice, the page's sound and Windows' default toast sound.
        r#"<toast launch="{launch}"><visual><binding template="ToastGeneric">{image}<text>{}</text><text>{}</text></binding></visual>{actions}<audio silent="true"/></toast>"#,
        xml_escape(&clip(title, 64)),
        xml_escape(&clip(body, 200)),
    )
}

/// Parses toast activation arguments (`conv=<id>` / `reply=<id>`).
pub fn parse_activation(args: &str, user_text: Option<String>) -> Option<ToastEvent> {
    if let Some(id) = args.strip_prefix("reply=") {
        let text = user_text.unwrap_or_default();
        if text.trim().is_empty() {
            return Some(ToastEvent::Clicked { conv_id: id.to_owned() });
        }
        return Some(ToastEvent::Replied { conv_id: id.to_owned(), text: text.chars().take(4000).collect() });
    }
    args.strip_prefix("conv=").map(|id| ToastEvent::Clicked { conv_id: id.to_owned() })
}

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::core::{HSTRING, Interface};
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{ToastActivatedEventArgs, ToastNotification, ToastNotificationManager};
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

    pub fn set_app_id() {
        unsafe {
            let _ = SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(AUMID));
        }
    }

    pub fn idle_seconds() -> u64 {
        unsafe {
            let mut lii = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
            if GetLastInputInfo(&mut lii).as_bool() {
                (GetTickCount().wrapping_sub(lii.dwTime) / 1000) as u64
            } else {
                0
            }
        }
    }

    pub fn show_toast(xml: &str, tag: &str, on_event: impl Fn(ToastEvent) + Send + Sync + 'static) -> Result<(), String> {
        let doc = XmlDocument::new().map_err(|e| e.to_string())?;
        doc.LoadXml(&HSTRING::from(xml)).map_err(|e| e.to_string())?;
        let toast = ToastNotification::CreateToastNotification(&doc).map_err(|e| e.to_string())?;
        // Tag (≤ 64 chars) lets a newer toast for the same message replace the old one.
        let tag: String = tag.chars().take(64).collect();
        let _ = toast.SetTag(&HSTRING::from(tag.as_str()));
        let _ = toast.SetGroup(&HSTRING::from("messages"));
        toast
            .Activated(&TypedEventHandler::new(move |_t, args: windows::core::Ref<windows::core::IInspectable>| {
                if let Some(insp) = args.as_ref() {
                    if let Ok(a) = insp.cast::<ToastActivatedEventArgs>() {
                        let arguments = a.Arguments().map(|s| s.to_string()).unwrap_or_default();
                        let text = a
                            .UserInput()
                            .ok()
                            .and_then(|vs| vs.Lookup(&HSTRING::from("reply")).ok())
                            .and_then(|v| v.cast::<windows::Foundation::IPropertyValue>().ok())
                            .and_then(|pv| pv.GetString().ok())
                            .map(|s| s.to_string());
                        if let Some(ev) = parse_activation(&arguments, text) {
                            on_event(ev);
                        }
                    }
                }
                Ok(())
            }))
            .map_err(|e| e.to_string())?;
        let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(AUMID)).map_err(|e| e.to_string())?;
        notifier.Show(&toast).map_err(|e| e.to_string())?;
        // The Activated handler lives only as long as this object: a toast that went
        // straight to the notification center (Do Not Disturb, or clicked later) would
        // otherwise do nothing when clicked. Keep the newest ones alive, per tag.
        let mut live = LIVE_TOASTS.lock().unwrap();
        live.retain(|(t, _)| *t != tag);
        live.push_back((tag, toast));
        while live.len() > 50 {
            live.pop_front();
        }
        Ok(())
    }

    static LIVE_TOASTS: std::sync::Mutex<std::collections::VecDeque<(String, ToastNotification)>> = std::sync::Mutex::new(std::collections::VecDeque::new());

    pub fn clear_toasts() {
        if let Ok(h) = ToastNotificationManager::History() {
            let _ = h.ClearWithId(&HSTRING::from(AUMID));
        }
        LIVE_TOASTS.lock().unwrap().clear();
    }

    pub fn set_start_with_windows(on: bool, exe: &str) -> Result<(), String> {
        use windows::Win32::System::Registry::*;
        let path = HSTRING::from(r"Software\Microsoft\Windows\CurrentVersion\Run");
        unsafe {
            let mut key = HKEY::default();
            RegOpenKeyExW(HKEY_CURRENT_USER, &path, Some(0), KEY_SET_VALUE | KEY_QUERY_VALUE, &mut key).ok().map_err(|e| e.to_string())?;
            let name = HSTRING::from(RUN_VALUE);
            let res = if on {
                let val: Vec<u16> = format!("\"{exe}\" --hidden").encode_utf16().chain(std::iter::once(0)).collect();
                let bytes = std::slice::from_raw_parts(val.as_ptr() as *const u8, val.len() * 2);
                RegSetValueExW(key, &name, Some(0), REG_SZ, Some(bytes)).ok()
            } else {
                let r = RegDeleteValueW(key, &name);
                if r == windows::Win32::Foundation::ERROR_FILE_NOT_FOUND { Ok(()) } else { r.ok() }
            };
            let _ = RegCloseKey(key);
            res.map_err(|e| e.to_string())
        }
    }

    /// `CurrentBuildNumber` (e.g. 22631), read from the registry (no manifest games).
    pub fn windows_build() -> Option<u32> {
        use windows::Win32::System::Registry::*;
        unsafe {
            let mut buf = [0u16; 32];
            let mut size = (buf.len() * 2) as u32;
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                &HSTRING::from(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion"),
                &HSTRING::from("CurrentBuildNumber"),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr() as *mut _),
                Some(&mut size),
            )
            .ok()
            .ok()?;
            let n = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
            String::from_utf16_lossy(&buf[..n]).trim().parse().ok()
        }
    }

    /// Keeps the system and display awake while a call/share is live (Electron's
    /// `powerSaveBlocker`). Execution state belongs to a thread, so one parked
    /// thread holds it.
    pub fn keep_awake(on: bool) {
        use std::sync::mpsc::{channel, Sender};
        use std::sync::{Mutex, OnceLock};
        use windows::Win32::System::Power::*;
        static TX: OnceLock<Mutex<Sender<bool>>> = OnceLock::new();
        let tx = TX.get_or_init(|| {
            let (tx, rx) = channel::<bool>();
            std::thread::Builder::new()
                .name("cl-keep-awake".into())
                .spawn(move || {
                    for on in rx {
                        unsafe {
                            SetThreadExecutionState(if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED } else { ES_CONTINUOUS });
                        }
                    }
                })
                .expect("keep-awake thread");
            Mutex::new(tx)
        });
        let _ = tx.lock().map(|t| t.send(on));
    }

    /// The app moved folders when "Cipherline Next" became "Cipherline" (its installer now
    /// removes the old folder). If "Start with Windows" is on but its command starts an exe that
    /// no longer exists, point it at this exe. Never touches a value that still works, or an
    /// off switch.
    pub fn repair_start_with_windows(exe: &str) {
        use windows::Win32::System::Registry::*;
        unsafe {
            let mut buf = vec![0u16; 1024];
            let mut size = (buf.len() * 2) as u32;
            let ok = RegGetValueW(HKEY_CURRENT_USER, &HSTRING::from(r"Software\Microsoft\Windows\CurrentVersion\Run"), &HSTRING::from(RUN_VALUE), RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr() as *mut _), Some(&mut size)).is_ok();
            if !ok { return; }
            let n = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
            let cmd = String::from_utf16_lossy(&buf[..n]);
            let old = cmd.trim().strip_prefix('"').and_then(|r| r.split('"').next()).unwrap_or("");
            if !old.is_empty() && !std::path::Path::new(old).exists() {
                let _ = set_start_with_windows(true, exe);
            }
        }
    }

    pub fn start_with_windows() -> bool {
        use windows::Win32::System::Registry::*;
        unsafe {
            let mut size = 0u32;
            RegGetValueW(
                HKEY_CURRENT_USER,
                &HSTRING::from(r"Software\Microsoft\Windows\CurrentVersion\Run"),
                &HSTRING::from(RUN_VALUE),
                RRF_RT_REG_SZ,
                None,
                None,
                Some(&mut size),
            )
            .is_ok()
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub fn set_app_id() {}
    pub fn windows_build() -> Option<u32> {
        None
    }
    pub fn keep_awake(_on: bool) {}
    pub fn idle_seconds() -> u64 {
        0
    }
    pub fn show_toast(_xml: &str, _tag: &str, _on: impl Fn(ToastEvent) + Send + Sync + 'static) -> Result<(), String> {
        Err("toasts are Windows-only".into())
    }
    pub fn clear_toasts() {}
    pub fn set_start_with_windows(_on: bool, _exe: &str) -> Result<(), String> {
        Err("Windows-only".into())
    }
    pub fn start_with_windows() -> bool {
        false
    }
    pub fn repair_start_with_windows(_exe: &str) {}
}

pub use imp::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toast_xml_escapes_and_clips() {
        let x = toast_xml("<Alice & \"Bob\">", &"x".repeat(500), "c1", Some("Reply to Alice"), None);
        assert!(x.contains("&lt;Alice &amp; &quot;Bob&quot;&gt;"));
        assert!(!x.contains("<Alice"));
        assert!(x.contains(&format!("<text>{}</text>", "x".repeat(200))));
        assert!(x.contains(r#"arguments="reply=c1""#));
        assert!(x.contains(r#"launch="conv=c1""#));
        // Body cannot inject markup.
        let y = toast_xml("t", "</text><action/>", "c", None, None);
        assert!(y.contains("&lt;/text&gt;&lt;action/&gt;"));
        // Silent, like Electron's `silent: true`: the renderer plays the sound.
        assert!(x.ends_with(r#"<audio silent="true"/></toast>"#));
        assert!(y.ends_with(r#"<audio silent="true"/></toast>"#));
    }

    #[test]
    fn activation_parsing() {
        assert!(matches!(parse_activation("conv=abc", None), Some(ToastEvent::Clicked { conv_id }) if conv_id == "abc"));
        assert!(matches!(parse_activation("reply=abc", Some("hi".into())), Some(ToastEvent::Replied { text, .. }) if text == "hi"));
        // Empty reply = just open the conversation.
        assert!(matches!(parse_activation("reply=abc", Some("  ".into())), Some(ToastEvent::Clicked { .. })));
        assert!(parse_activation("evil", None).is_none());
    }
}
