//! Push-to-talk / push-to-mute hold keys and global shortcut combos, ported
//! from `electron/global-ptt.ts` (win32 table) and `src-native/key_state.cc`.
//!
//! A combo is tokens joined by '+' (≤ 4 parts, ≤ 1 non-modifier, no repeats):
//!   modifiers  ctrl alt shift meta (either side) and the side-specific
//!              controlleft/right altleft/right shiftleft/right metaleft/right
//!   physical   the lowercased `KeyboardEvent.code`: keya, digit1, numpad1,
//!              capslock, bracketleft, intlbackslash, f13, … Keys whose virtual
//!              key depends on the layout are stored as `WIN_SCAN_CODE | scan`
//!              and turned into this layout's virtual key when the watch starts.
//!   mouse      mouse3 (middle) mouse4 (back) mouse5 (forward)
//!   legacy     what older recorders stored (a-z, 0-9, f1-f24, space, ';', …).
//! A hold combo is "down" while every group has a key down; it is watched with
//! `GetAsyncKeyState` on a 10 ms poll. Nothing is ever intercepted.

use serde_json::{json, Value};

/// `app-0`..`app-7` carry the keys members set for apps.
pub const HOLD_SLOTS: [&str; 10] = ["push-to-talk", "push-to-mute", "app-0", "app-1", "app-2", "app-3", "app-4", "app-5", "app-6", "app-7"];

/// The addon's flag for "a set-1 scan code, resolve under the keyboard layout".
pub const WIN_SCAN_CODE: u32 = 0x10000;

pub fn is_hold_slot(s: &str) -> bool {
    HOLD_SLOTS.contains(&s)
}

const GENERIC_MODIFIERS: [&str; 4] = ["ctrl", "alt", "shift", "meta"];

fn generic_mod(p: &str) -> Option<Vec<u32>> {
    Some(match p {
        "ctrl" => vec![0x11],
        "alt" => vec![0x12],
        "shift" => vec![0x10],
        "meta" => vec![0x5b, 0x5c],
        _ => return None,
    })
}

const fn sc(n: u32) -> u32 {
    WIN_SCAN_CODE | n
}

/// Physical key (`KeyboardEvent.code`, lowercased) → virtual keys / scan codes, and whether it is a modifier.
fn physical(code: &str) -> Option<(Vec<u32>, bool)> {
    const LETTERS: [u32; 26] = [
        0x1e, 0x30, 0x2e, 0x20, 0x12, 0x21, 0x22, 0x23, 0x17, 0x24, 0x25, 0x26, 0x32, 0x31, 0x18, 0x19, 0x10, 0x13, 0x1f, 0x14, 0x16, 0x2f, 0x11, 0x2d, 0x15, 0x2c,
    ];
    if let Some(l) = code.strip_prefix("key") {
        let b = l.as_bytes();
        if b.len() == 1 && b[0].is_ascii_lowercase() {
            return Some((vec![sc(LETTERS[usize::from(b[0] - b'a')])], false));
        }
        return None;
    }
    if let Some(d) = code.strip_prefix("digit") {
        let b = d.as_bytes();
        if b.len() == 1 && b[0].is_ascii_digit() {
            let n = u32::from(b[0] - b'0');
            return Some((vec![sc(if n == 0 { 0x0b } else { 0x01 + n })], false));
        }
        return None;
    }
    if let Some(n) = code.strip_prefix("numpad").and_then(|n| n.parse::<usize>().ok()).filter(|n| *n <= 9 && code.len() == 7) {
        // VK_NUMPADn, or (NumLock off) the navigation key it then sends.
        const NAV: [u32; 10] = [0x2d, 0x23, 0x28, 0x22, 0x25, 0x0c, 0x27, 0x24, 0x26, 0x21];
        return Some((vec![0x60 + n as u32, NAV[n]], false));
    }
    if let Some(n) = code.strip_prefix('f').and_then(|n| n.parse::<u32>().ok()).filter(|n| (1..=24).contains(n) && !code[1..].starts_with('0')) {
        return Some((vec![0x70 + n - 1], false));
    }
    let (win, modifier): (Vec<u32>, bool) = match code {
        "minus" => (vec![sc(0x0c)], false),
        "equal" => (vec![sc(0x0d)], false),
        "bracketleft" => (vec![sc(0x1a)], false),
        "bracketright" => (vec![sc(0x1b)], false),
        "semicolon" => (vec![sc(0x27)], false),
        "quote" => (vec![sc(0x28)], false),
        "backquote" => (vec![sc(0x29)], false),
        "backslash" => (vec![sc(0x2b)], false),
        "comma" => (vec![sc(0x33)], false),
        "period" => (vec![sc(0x34)], false),
        "slash" => (vec![sc(0x35)], false),
        "intlbackslash" => (vec![sc(0x56)], false),
        "intlro" => (vec![sc(0x73)], false),
        "intlyen" => (vec![sc(0x7d)], false),
        "escape" => (vec![0x1b], false),
        "backspace" => (vec![0x08], false),
        "tab" => (vec![0x09], false),
        "enter" | "numpadenter" => (vec![0x0d], false),
        "space" => (vec![0x20], false),
        "capslock" => (vec![0x14], false),
        "numlock" => (vec![0x90], false),
        "scrolllock" => (vec![0x91], false),
        "numpaddecimal" => (vec![0x6e, 0x2e], false),
        "numpadmultiply" => (vec![0x6a], false),
        "numpadsubtract" => (vec![0x6d], false),
        "numpadadd" => (vec![0x6b], false),
        "numpaddivide" => (vec![0x6f], false),
        "home" => (vec![0x24], false),
        "arrowup" => (vec![0x26], false),
        "pageup" => (vec![0x21], false),
        "arrowleft" => (vec![0x25], false),
        "arrowright" => (vec![0x27], false),
        "end" => (vec![0x23], false),
        "arrowdown" => (vec![0x28], false),
        "pagedown" => (vec![0x22], false),
        "insert" => (vec![0x2d], false),
        "delete" => (vec![0x2e], false),
        "pause" => (vec![0x13], false),
        "printscreen" => (vec![0x2c], false),
        "contextmenu" => (vec![0x5d], false),
        "controlleft" => (vec![0xa2], true),
        "controlright" => (vec![0xa3], true),
        "shiftleft" => (vec![0xa0], true),
        "shiftright" => (vec![0xa1], true),
        "altleft" => (vec![0xa4], true),
        "altright" => (vec![0xa5], true),
        "metaleft" => (vec![0x5b], true),
        "metaright" => (vec![0x5c], true),
        _ => return None,
    };
    Some((win, modifier))
}

/// Mouse buttons: VK_MBUTTON / VK_XBUTTON1 / VK_XBUTTON2.
fn mouse(token: &str) -> Option<u32> {
    match token {
        "mouse3" => Some(0x04),
        "mouse4" => Some(0x05),
        "mouse5" => Some(0x06),
        _ => None,
    }
}

pub fn is_mouse_token(t: &str) -> bool {
    mouse(t).is_some()
}

pub fn is_modifier_token(t: &str) -> bool {
    GENERIC_MODIFIERS.contains(&t) || physical(t).is_some_and(|(_, m)| m)
}

/// The legacy (KeyboardEvent.key-style) win32 code of a token, if it has one.
fn legacy(part: &str) -> Option<u32> {
    let b = part.as_bytes();
    if b.len() == 1 && b[0].is_ascii_lowercase() {
        return Some(u32::from(b[0] - b'a') + 0x41);
    }
    if b.len() == 1 && b[0].is_ascii_digit() {
        return Some(u32::from(b[0] - b'0') + 0x30);
    }
    if let Some(n) = part.strip_prefix('f').and_then(|n| n.parse::<u32>().ok()).filter(|n| (1..=24).contains(n) && !part[1..].starts_with('0')) {
        return Some(0x70 + n - 1);
    }
    named(part)
}

fn named(p: &str) -> Option<u32> {
    Some(match p {
        "space" => 0x20,
        "enter" => 0x0d,
        "tab" => 0x09,
        "backspace" => 0x08,
        "escape" => 0x1b,
        "pageup" => 0x21,
        "pagedown" => 0x22,
        "end" => 0x23,
        "home" => 0x24,
        "insert" => 0x2d,
        "delete" => 0x2e,
        "arrowleft" => 0x25,
        "arrowup" => 0x26,
        "arrowright" => 0x27,
        "arrowdown" => 0x28,
        ";" => 0xba,
        "=" => 0xbb,
        "," => 0xbc,
        "-" => 0xbd,
        "." => 0xbe,
        "/" => 0xbf,
        "`" => 0xc0,
        "[" => 0xdb,
        "\\" => 0xdc,
        "]" => 0xdd,
        "'" => 0xde,
        _ => return None,
    })
}

/// `tokenGroup`: mouse first, then legacy (so an older saved combo is watched as before), then physical.
fn token_group(part: &str) -> Option<Vec<u32>> {
    if let Some(m) = mouse(part) {
        return Some(vec![m]);
    }
    if let Some(l) = legacy(part) {
        return Some(vec![l]);
    }
    physical(part).map(|(w, _)| w)
}

/// `comboToKeyGroups(combo, 'win32')`: one group per part, any code of a group counts.
/// Codes may carry `WIN_SCAN_CODE`; `resolve_groups` turns them into virtual keys.
pub fn combo_to_vk_groups(combo: &str) -> Option<Vec<Vec<u32>>> {
    if combo.is_empty() || combo.len() > 64 {
        return None;
    }
    let lower = combo.to_lowercase();
    let parts: Vec<&str> = lower.split('+').collect();
    if parts.is_empty() || parts.len() > 4 || parts.iter().any(|p| p.is_empty()) {
        return None;
    }
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    let mut main_keys = 0;
    for part in parts {
        if !seen.insert(part) {
            return None;
        }
        let group = match generic_mod(part) {
            Some(g) => g,
            None => {
                if !is_modifier_token(part) {
                    main_keys += 1;
                }
                token_group(part)?
            }
        };
        out.push(group);
    }
    (main_keys <= 1).then_some(out)
}

/// Physical tokens with a legacy (US-position) equivalent: keyv → v, digit1 → 1, minus → '-'.
pub fn legacy_token_of(token: &str) -> String {
    let t = token.to_lowercase();
    if let Some(l) = t.strip_prefix("key").filter(|l| l.len() == 1 && l.as_bytes()[0].is_ascii_lowercase()) {
        return l.to_owned();
    }
    if let Some(d) = t.strip_prefix("digit").filter(|d| d.len() == 1 && d.as_bytes()[0].is_ascii_digit()) {
        return d.to_owned();
    }
    match t.as_str() {
        "minus" => "-",
        "equal" => "=",
        "bracketleft" => "[",
        "bracketright" => "]",
        "semicolon" => ";",
        "quote" => "'",
        "backquote" => "`",
        "backslash" => "\\",
        "comma" => ",",
        "period" => ".",
        "slash" => "/",
        _ => return t,
    }
    .to_owned()
}

/// `comboToAccelerator`, in the form the global-shortcut plugin parses.
pub fn combo_to_accelerator(combo: &str) -> String {
    combo
        .split('+')
        .map(legacy_token_of)
        .map(|p| match p.as_str() {
            "ctrl" => "CmdOrCtrl".to_owned(),
            "alt" => "Alt".into(),
            "shift" => "Shift".into(),
            "meta" => "Super".into(),
            "arrowup" => "Up".into(),
            "arrowdown" => "Down".into(),
            "arrowleft" => "Left".into(),
            "arrowright" => "Right".into(),
            "pageup" => "PageUp".into(),
            "pagedown" => "PageDown".into(),
            "escape" => "Escape".into(),
            "backspace" => "Backspace".into(),
            "delete" => "Delete".into(),
            "insert" => "Insert".into(),
            "enter" => "Enter".into(),
            "space" => "Space".into(),
            "tab" => "Tab".into(),
            "home" => "Home".into(),
            "end" => "End".into(),
            other => other.to_uppercase(),
        })
        .collect::<Vec<_>>()
        .join("+")
}

/// Electron's accelerator → the form `global-hotkey` 0.8 parses. Electron takes a shifted
/// symbol as the key ("CmdOrCtrl+Shift+!", which is what the screens save for Ctrl+Shift+1)
/// and presses Shift for it (Chromium's US-layout `KeyboardCodeFromCharCode`); global-hotkey
/// only knows the unshifted key. So `!` becomes `Shift+1`, `?` becomes `Shift+/`, and so on,
/// with Shift added once. Electron's `Plus` and a trailing `++` are Shift+`=`, `Return` is
/// Enter. Anything else passes through unchanged (and fails to parse exactly as before).
pub fn normalize_accelerator(accel: &str) -> String {
    let mut tokens: Vec<String> = if let Some(head) = accel.strip_suffix("++") {
        // "CmdOrCtrl++" / "CmdOrCtrl+Shift++": the key itself is '+'.
        head.split('+').map(str::to_owned).chain(std::iter::once("+".to_owned())).collect()
    } else if accel == "+" {
        vec!["+".into()]
    } else {
        accel.split('+').map(str::to_owned).collect()
    };
    let Some(last) = tokens.pop() else { return accel.to_owned() };
    let (key, shifted) = match last.as_str() {
        ")" => ("0", true),
        "!" => ("1", true),
        "@" => ("2", true),
        "#" => ("3", true),
        "$" => ("4", true),
        "%" => ("5", true),
        "^" => ("6", true),
        "&" => ("7", true),
        "*" => ("8", true),
        "(" => ("9", true),
        ":" => (";", true),
        "+" => ("=", true),
        "<" => (",", true),
        "_" => ("-", true),
        ">" => (".", true),
        "?" => ("/", true),
        "~" => ("`", true),
        "{" => ("[", true),
        "|" => ("\\", true),
        "}" => ("]", true),
        "\"" => ("'", true),
        k if k.eq_ignore_ascii_case("plus") => ("=", true),
        k if k.eq_ignore_ascii_case("return") => ("Enter", false),
        _ => {
            tokens.push(last);
            return tokens.join("+");
        }
    };
    if shifted && !tokens.iter().any(|t| t.eq_ignore_ascii_case("shift")) {
        tokens.push("Shift".into());
    }
    tokens.push(key.into());
    tokens.join("+")
}

/// `global-shortcuts:sync`'s map is `{ accelerator: actionId }` (useKeybinds.ts
/// buildGlobalShortcutMap: "CmdOrCtrl+Shift+M" -> "toggleMute"), exactly what Electron's
/// main hands to globalShortcut.register. Entries with an empty or oversized accelerator,
/// or a non-string / empty action, are skipped; the order is stable.
pub fn shortcut_entries(map: &serde_json::Map<String, Value>) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = map
        .iter()
        .filter_map(|(accel, action)| {
            let action = action.as_str().filter(|a| !a.is_empty() && a.len() <= 64)?;
            (!accel.is_empty() && accel.len() <= 64).then(|| (accel.clone(), action.to_owned()))
        })
        .collect();
    out.sort();
    out
}

/// Scan codes → this keyboard layout's virtual keys (0 = no such key here: never down).
pub fn resolve_groups(groups: &[Vec<u32>]) -> Vec<Vec<u16>> {
    groups.iter().map(|g| g.iter().map(|c| resolve_code(*c)).collect()).collect()
}

#[cfg(windows)]
fn resolve_code(code: u32) -> u16 {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyboardLayout, MapVirtualKeyExW, MAPVK_VSC_TO_VK_EX};
    if code & WIN_SCAN_CODE != 0 {
        // Same as key_state.cc: the layout of the thread that starts the watch.
        let vk = unsafe { MapVirtualKeyExW(code & 0xFFFF, MAPVK_VSC_TO_VK_EX, Some(GetKeyboardLayout(0))) };
        return u16::try_from(vk).unwrap_or(0);
    }
    u16::try_from(code).unwrap_or(0)
}
#[cfg(not(windows))]
fn resolve_code(code: u32) -> u16 {
    if code & WIN_SCAN_CODE != 0 {
        return 0;
    }
    u16::try_from(code).unwrap_or(0)
}

/// Is every group held right now?
#[cfg(windows)]
pub fn groups_down(groups: &[Vec<u16>]) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    groups.iter().all(|g| g.iter().any(|vk| *vk > 0 && unsafe { (GetAsyncKeyState(i32::from(*vk)) as u16) & 0x8000 != 0 }))
}
#[cfg(not(windows))]
pub fn groups_down(_groups: &[Vec<u16>]) -> bool {
    false
}

/// `holdKeySupport` for the win32 backend with the watcher present (Next always has it).
pub fn hold_key_support(combo: &Value) -> Value {
    let Some(c) = combo.as_str().filter(|c| !c.is_empty()) else { return Value::Null };
    if !cfg!(windows) {
        return json!({ "status": "focused-only", "backend": "none", "reason": "unsupported-os" });
    }
    if combo_to_vk_groups(c).is_none() {
        return json!({ "status": "focused-only", "backend": "win32", "reason": "unmapped-key" });
    }
    json!({ "status": "ok", "backend": "win32" })
}

/// `supportFromResult`: a live setGlobalHoldKey result as a support value.
pub fn support_from_result(r: &Value) -> Value {
    let ok = r.get("ok").and_then(Value::as_bool).unwrap_or(false);
    let watching = r.get("watching").and_then(Value::as_bool).unwrap_or(false);
    if ok && watching {
        return json!({ "status": "ok", "backend": "win32" });
    }
    if ok {
        return json!({ "status": "focused-only", "backend": "win32", "reason": "failed" });
    }
    let reason = r.get("detail").and_then(Value::as_str).unwrap_or(match r.get("reason").and_then(Value::as_str) {
        Some("bad-key") => "unmapped-key",
        Some("unsupported") => "unsupported-os",
        _ => "failed",
    });
    json!({ "status": "focused-only", "backend": "win32", "reason": reason })
}

// ── Elevated foreground window ────────────────────────────────────────────────

/// `adminGameState(parseForegroundElevation(…))`: 'yes' only when POSITIVELY confirmed.
pub fn admin_game_state(foreground: &str, self_elevated: bool) -> Option<&'static str> {
    match foreground {
        "self" | "none" => None,
        _ if self_elevated => Some("no"),
        "higher" => Some("yes"),
        "same" => Some("no"),
        _ => Some("unknown"),
    }
}

/// `getForegroundElevation()` of key_state.cc: (foreground kind, self elevated).
#[cfg(windows)]
pub fn foreground_elevation() -> (&'static str, bool) {
    use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ACCESS_DENIED, HANDLE};
    use windows::Win32::Security::{GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, IsValidSid, TokenElevation, TokenIntegrityLevel, TOKEN_ELEVATION, TOKEN_MANDATORY_LABEL, TOKEN_QUERY};
    use windows::Win32::System::Threading::{GetCurrentProcess, GetCurrentProcessId, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    unsafe fn integrity(token: HANDLE) -> Option<u32> {
        let mut buf = [0u8; 128];
        let mut len = 0u32;
        GetTokenInformation(token, TokenIntegrityLevel, Some(buf.as_mut_ptr().cast()), buf.len() as u32, &mut len).ok()?;
        let label = &*(buf.as_ptr().cast::<TOKEN_MANDATORY_LABEL>());
        let sid = label.Label.Sid;
        if sid.is_invalid() || !IsValidSid(sid).as_bool() {
            return None;
        }
        let n = *GetSidSubAuthorityCount(sid);
        if n == 0 {
            return None;
        }
        Some(*GetSidSubAuthority(sid, u32::from(n - 1)))
    }

    unsafe {
        let mut self_il = None;
        let mut self_elevated = false;
        let mut tok = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut tok).is_ok() {
            self_il = integrity(tok);
            let mut e = TOKEN_ELEVATION::default();
            let mut len = 0u32;
            if GetTokenInformation(tok, TokenElevation, Some((&raw mut e).cast()), std::mem::size_of::<TOKEN_ELEVATION>() as u32, &mut len).is_ok() {
                self_elevated = e.TokenIsElevated != 0;
            }
            let _ = CloseHandle(tok);
        }
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() {
            return ("none", self_elevated);
        }
        let mut pid = 0u32;
        if GetWindowThreadProcessId(hwnd, Some(&mut pid)) == 0 || pid == 0 {
            return ("unknown", self_elevated);
        }
        if pid == GetCurrentProcessId() {
            return ("self", self_elevated);
        }
        let mut fg = "unknown";
        if let Ok(proc) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            let mut t = HANDLE::default();
            if OpenProcessToken(proc, TOKEN_QUERY, &mut t).is_ok() {
                if let (Some(il), Some(me)) = (integrity(t), self_il) {
                    fg = if il > me { "higher" } else { "same" };
                }
                let _ = CloseHandle(t);
            } else if GetLastError() == ERROR_ACCESS_DENIED {
                fg = "denied";
            }
            let _ = CloseHandle(proc);
        }
        (fg, self_elevated)
    }
}
#[cfg(not(windows))]
pub fn foreground_elevation() -> (&'static str, bool) {
    ("none", false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn combos_match_global_ptt_ts() {
        assert_eq!(combo_to_vk_groups("ctrl+shift+m"), Some(vec![vec![0x11], vec![0x10], vec![0x4d]]));
        assert_eq!(combo_to_vk_groups("f13"), Some(vec![vec![0x7c]]));
        assert_eq!(combo_to_vk_groups("`"), Some(vec![vec![0xc0]]));
        assert_eq!(combo_to_vk_groups("Alt+5"), Some(vec![vec![0x12], vec![0x35]]));
        for bad in ["", "ctrl+", "a+b", "ctrl+ctrl", "f25", "f0", "f01", "ctrl+alt+shift+a+b", "hyper", "keyv+keyb", "mouse4+keya", "numpad10", "key1"] {
            assert!(combo_to_vk_groups(bad).is_none(), "{bad}");
        }
        assert_eq!(combo_to_accelerator("ctrl+shift+arrowup"), "CmdOrCtrl+Shift+Up");
        assert_eq!(combo_to_accelerator("alt+m"), "Alt+M");
        assert_eq!(combo_to_accelerator("ctrl+keyv"), "CmdOrCtrl+V");
        assert_eq!(combo_to_accelerator("shift+digit1"), "Shift+1");
    }

    #[test]
    fn physical_and_mouse_tokens() {
        // Layout-dependent keys travel as scan codes.
        assert_eq!(combo_to_vk_groups("keyv"), Some(vec![vec![WIN_SCAN_CODE | 0x2f]]));
        assert_eq!(combo_to_vk_groups("shift+digit1"), Some(vec![vec![0x10], vec![WIN_SCAN_CODE | 0x02]]));
        assert_eq!(combo_to_vk_groups("digit0"), Some(vec![vec![WIN_SCAN_CODE | 0x0b]]));
        // Numpad digits also count under their NumLock-off navigation key.
        assert_eq!(combo_to_vk_groups("numpad1"), Some(vec![vec![0x61, 0x23]]));
        assert_eq!(combo_to_vk_groups("mouse4"), Some(vec![vec![0x05]]));
        assert_eq!(combo_to_vk_groups("ctrl+mouse5"), Some(vec![vec![0x11], vec![0x06]]));
        assert_eq!(combo_to_vk_groups("meta"), Some(vec![vec![0x5b, 0x5c]]));
        assert_eq!(combo_to_vk_groups("capslock"), Some(vec![vec![0x14]]));
        // A side-specific modifier is a modifier: it does not use up the one main key.
        assert_eq!(combo_to_vk_groups("altright+keym"), Some(vec![vec![0xa5], vec![WIN_SCAN_CODE | 0x32]]));
        assert!(combo_to_vk_groups("controlleft+shiftleft").is_some());
        // Legacy wins for shared tokens.
        assert_eq!(combo_to_vk_groups("space"), Some(vec![vec![0x20]]));
        assert_eq!(combo_to_vk_groups("f5"), Some(vec![vec![0x74]]));
    }

    #[test]
    fn shifted_symbols_become_shift_plus_base_key() {
        assert_eq!(normalize_accelerator("CmdOrCtrl+Shift+!"), "CmdOrCtrl+Shift+1");
        assert_eq!(normalize_accelerator("CmdOrCtrl+!"), "CmdOrCtrl+Shift+1");
        assert_eq!(normalize_accelerator("Alt+Shift+?"), "Alt+Shift+/");
        assert_eq!(normalize_accelerator("CmdOrCtrl+Shift+)"), "CmdOrCtrl+Shift+0");
        assert_eq!(normalize_accelerator("CmdOrCtrl+Shift++"), "CmdOrCtrl+Shift+=");
        assert_eq!(normalize_accelerator("CmdOrCtrl++"), "CmdOrCtrl+Shift+=");
        assert_eq!(normalize_accelerator("CmdOrCtrl+Plus"), "CmdOrCtrl+Shift+=");
        assert_eq!(normalize_accelerator("CmdOrCtrl+Shift+|"), "CmdOrCtrl+Shift+\\");
        assert_eq!(normalize_accelerator("CmdOrCtrl+Shift+\""), "CmdOrCtrl+Shift+'");
        assert_eq!(normalize_accelerator("Alt+Return"), "Alt+Enter");
        // Unshifted keys are untouched.
        for a in ["CmdOrCtrl+Shift+M", "Alt+1", "CmdOrCtrl+/", "F9", "CmdOrCtrl+Shift+Up"] {
            assert_eq!(normalize_accelerator(a), a);
        }
    }

    #[test]
    fn every_shifted_symbol_parses_for_the_shortcut_plugin() {
        for sym in ["!", "@", "#", "$", "%", "^", "&", "*", "(", ")", ":", "+", "<", "_", ">", "?", "~", "{", "|", "}", "\"", "Plus"] {
            let a = normalize_accelerator(&format!("CmdOrCtrl+Shift+{sym}"));
            assert!(a.parse::<global_hotkey::hotkey::HotKey>().is_ok(), "{sym} -> {a} does not parse");
            // Before the fix the raw form failed (Plus aside, which never parsed either).
            assert!(format!("CmdOrCtrl+Shift+{sym}").parse::<global_hotkey::hotkey::HotKey>().is_err(), "{sym} already parsed raw");
        }
    }

    /// Every key the Keybinds recorder can save (useKeybinds.ts eventToCombo: lowercased `KeyboardEvent.key`,
    /// then comboToAccelerator), as Electron's globalShortcut would take it, must register with the shortcut
    /// plugin after normalize_accelerator; otherwise that bind silently works only while Next has focus.
    /// (ContextMenu is left out: Electron's accelerators have no such key either.)
    #[test]
    fn every_recordable_key_parses_for_the_shortcut_plugin() {
        let to_accel = |key: &str| -> String {
            match key {
                "escape" => "Escape".into(),
                "space" => "Space".into(),
                "arrowup" => "Up".into(),
                "arrowdown" => "Down".into(),
                "arrowleft" => "Left".into(),
                "arrowright" => "Right".into(),
                k => k.to_uppercase(),
            }
        };
        let mut keys: Vec<String> = ('a'..='z').chain('0'..='9').map(|c| c.to_string()).collect();
        keys.extend((1..=24).map(|n| format!("f{n}")));
        for k in [
            "escape", "space", "arrowup", "arrowdown", "arrowleft", "arrowright", "enter", "tab", "backspace", "delete", "insert", "home", "end",
            "pageup", "pagedown", ",", ".", "/", ";", "'", "[", "]", "\\", "-", "=", "`", "!", "@", "#", "$", "%", "^", "&", "*", "(", ")", ":", "+", "<",
            "_", ">", "?", "~", "{", "|", "}", "\"", "capslock", "numlock", "scrolllock", "pause", "printscreen", "audiovolumeup",
            "audiovolumedown", "audiovolumemute", "mediaplaypause", "mediatracknext", "mediatrackprevious", "mediastop",
        ] {
            keys.push(k.to_owned());
        }
        let mut bad = Vec::new();
        for k in &keys {
            for mods in ["CmdOrCtrl+Shift+", "Alt+", "CmdOrCtrl+Alt+", ""] {
                let a = normalize_accelerator(&format!("{mods}{}", to_accel(k)));
                if a.parse::<global_hotkey::hotkey::HotKey>().is_err() {
                    bad.push(format!("{mods}{k} -> {a}"));
                }
            }
        }
        assert!(bad.is_empty(), "do not register: {bad:?}");
    }

    #[test]
    fn shortcut_map_is_accelerator_to_action() {
        let m = json!({ "CmdOrCtrl+Shift+M": "toggleMute", "CmdOrCtrl+Shift+F10": "toggleCamera", "": "x", "Alt+K": "", "Alt+J": 5 });
        assert_eq!(
            shortcut_entries(m.as_object().unwrap()),
            vec![("CmdOrCtrl+Shift+F10".to_owned(), "toggleCamera".to_owned()), ("CmdOrCtrl+Shift+M".to_owned(), "toggleMute".to_owned())]
        );
    }

    #[test]
    fn support_and_elevation() {
        assert_eq!(hold_key_support(&json!("")), Value::Null);
        if cfg!(windows) {
            assert_eq!(hold_key_support(&json!("mouse4"))["status"], "ok");
            assert_eq!(hold_key_support(&json!("shift+!"))["reason"], "unmapped-key");
        }
        assert_eq!(support_from_result(&json!({ "ok": false, "reason": "bad-key" }))["reason"], "unmapped-key");
        assert_eq!(support_from_result(&json!({ "ok": true, "watching": true }))["status"], "ok");
        assert_eq!(admin_game_state("higher", false), Some("yes"));
        assert_eq!(admin_game_state("higher", true), Some("no"));
        assert_eq!(admin_game_state("denied", false), Some("unknown"));
        assert_eq!(admin_game_state("self", false), None);
    }
}
