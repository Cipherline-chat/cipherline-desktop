//! The host's own words — tray menu, taskbar tooltip, native confirm dialogs,
//! toast buttons — in the app language the page chose (Settings → Language).
//!
//! The page only picks the LANGUAGE (`i18nSetLanguage`, a code checked against
//! the list below). The text itself is compiled into the exe
//! (`apps/desktop-host/i18n/<code>.json`), never supplied by the page: the
//! security prompts (device approval, recovery key, screen-share consent,
//! "start fresh") exist precisely so a compromised page cannot word its way
//! past the user, and a page-supplied translation would hand it that pen.
//!
//! English source text is the key, like the renderer's catalogs; a missing
//! entry falls back to English. Placeholders are `{name}`, filled in one pass
//! (a value that itself contains `{x}` is never re-expanded).
use std::collections::HashMap;
use std::sync::{OnceLock, RwLock};

macro_rules! catalogs {
    ($($code:literal),* $(,)?) => { &[$(($code, include_str!(concat!("../i18n/", $code, ".json")))),*] };
}

/// Every language the renderer offers except English (src/i18n/languages.ts).
pub const CATALOGS: &[(&str, &str)] = catalogs!(
    "es", "pt-BR", "fr", "de", "it", "nl", "pl", "tr", "id", "vi", "ru", "uk", "hi", "ja", "ko", "zh-CN", "zh-TW",
);

static ACTIVE: RwLock<&'static str> = RwLock::new("en");

fn parsed() -> &'static HashMap<&'static str, HashMap<String, String>> {
    static P: OnceLock<HashMap<&'static str, HashMap<String, String>>> = OnceLock::new();
    P.get_or_init(|| CATALOGS.iter().map(|(c, json)| (*c, serde_json::from_str(json).unwrap_or_default())).collect())
}

/// Switch language. `false` (and no change) for a code the host does not have;
/// English, and the renderer's pseudo-locale, mean the source text.
pub fn set_language(code: &str) -> bool {
    let code = code.trim();
    let hit = if code.eq_ignore_ascii_case("en") || code.eq_ignore_ascii_case("en-XA") {
        Some("en")
    } else {
        CATALOGS.iter().find(|(c, _)| c.eq_ignore_ascii_case(code)).map(|(c, _)| *c)
    };
    match hit {
        Some(c) => {
            *ACTIVE.write().unwrap_or_else(|e| e.into_inner()) = c;
            true
        }
        None => false,
    }
}

pub fn language() -> &'static str {
    *ACTIVE.read().unwrap_or_else(|e| e.into_inner())
}

/// `en` in the active language.
pub fn tr(en: &str) -> String {
    tr_in(language(), en)
}

fn tr_in(lang: &str, en: &str) -> String {
    if lang == "en" {
        return en.to_owned();
    }
    parsed().get(lang).and_then(|m| m.get(en)).filter(|s| !s.trim().is_empty()).cloned().unwrap_or_else(|| en.to_owned())
}

/// `tr` plus `{name}` placeholders, filled in a single pass.
pub fn trf(en: &str, args: &[(&str, &str)]) -> String {
    fill(&tr(en), args)
}

pub fn fill(template: &str, args: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(template.len() + 32);
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        match after.find('}') {
            Some(close) => {
                let name = &after[..close];
                match args.iter().find(|(k, _)| *k == name) {
                    Some((_, v)) => out.push_str(v),
                    None => {
                        out.push('{');
                        out.push_str(name);
                        out.push('}');
                    }
                }
                rest = &after[close + 1..];
            }
            None => {
                out.push_str(&rest[open..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    /// Every `tr("…")` / `trf("…", …)` literal in the host's sources.
    fn source_messages() -> BTreeSet<String> {
        let mut out = BTreeSet::new();
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
        let mut stack = vec![std::path::PathBuf::from(dir)];
        while let Some(p) = stack.pop() {
            for e in std::fs::read_dir(&p).unwrap().flatten() {
                let path = e.path();
                if path.is_dir() {
                    stack.push(path);
                } else if path.extension().is_some_and(|x| x == "rs") && !path.ends_with("host_i18n.rs") {
                    let text = std::fs::read_to_string(&path).unwrap();
                    for pat in ["tr(\"", "trf(\""] {
                        let mut s = text.as_str();
                        while let Some(i) = s.find(pat) {
                            let before = s[..i].chars().last();
                            s = &s[i + pat.len()..];
                            if before.is_some_and(|c| c.is_alphanumeric() || c == '_') {
                                continue;
                            }
                            // Read a Rust string literal (handles \" and \n escapes).
                            let mut lit = String::new();
                            let mut chars = s.chars();
                            while let Some(c) = chars.next() {
                                match c {
                                    '"' => break,
                                    '\\' => match chars.next() {
                                        Some('n') => lit.push('\n'),
                                        Some('"') => lit.push('"'),
                                        Some('\\') => lit.push('\\'),
                                        Some('u') => {
                                            let code: String = chars.by_ref().skip(1).take_while(|c| *c != '}').collect();
                                            lit.push(char::from_u32(u32::from_str_radix(&code, 16).unwrap()).unwrap());
                                        }
                                        Some(o) => lit.push(o),
                                        None => {}
                                    },
                                    o => lit.push(o),
                                }
                            }
                            out.insert(lit);
                        }
                    }
                }
            }
        }
        out
    }

    fn placeholders(s: &str) -> BTreeSet<String> {
        let mut out = BTreeSet::new();
        let mut rest = s;
        while let Some(i) = rest.find('{') {
            let after = &rest[i + 1..];
            if let Some(j) = after.find('}') {
                out.insert(after[..j].to_owned());
                rest = &after[j + 1..];
            } else {
                break;
            }
        }
        out
    }

    #[test]
    fn every_language_has_every_host_message_with_the_same_placeholders() {
        let mut msgs = source_messages();
        // Constants passed to tr() by name (their own modules' tests pin the English).
        for m in [
            crate::vault_gate::PROMPT_TITLE,
            crate::vault_gate::PROMPT_MESSAGE,
            crate::vault_gate::PROMPT_DETAIL,
            crate::discord_import::quit_guard::QUIT_PROMPT_TITLE,
            crate::discord_import::quit_guard::QUIT_PROMPT_MESSAGE,
            crate::discord_import::quit_guard::QUIT_PROMPT_DETAIL,
            crate::discord_import::quit_guard::QUIT_PROMPT_BUTTONS[0],
            crate::discord_import::quit_guard::QUIT_PROMPT_BUTTONS[1],
        ] {
            msgs.insert(m.to_owned());
        }
        assert!(msgs.len() > 30, "found only {} tr() messages: {msgs:?}", msgs.len());
        for (code, _) in CATALOGS {
            let cat = parsed().get(code).unwrap_or_else(|| panic!("{code} does not parse"));
            assert!(!cat.is_empty(), "{code} catalog empty or invalid JSON");
            for m in &msgs {
                let t = cat.get(m).unwrap_or_else(|| panic!("{code} is missing {m:?}"));
                assert_eq!(placeholders(t), placeholders(m), "{code}: placeholders differ for {m:?}");
                for keep in ["Cipherline"] {
                    if m.contains(keep) {
                        assert!(t.contains(keep), "{code}: {m:?} must keep {keep}");
                    }
                }
            }
            for k in cat.keys() {
                assert!(msgs.contains(k), "{code} has a stale entry {k:?}");
            }
        }
    }

    #[test]
    fn switching_and_fallback() {
        // set_language is global: only codes that leave the source text active, so a
        // concurrently running test that asserts English wording is never disturbed.
        assert!(!set_language("xx"));
        assert!(set_language("en-XA"));
        assert!(set_language("EN"));
        assert_eq!(language(), "en");
        assert_ne!(tr_in("de", "Sign out"), "Sign out");
        assert_eq!(tr_in("de", "not a host message"), "not a host message");
        assert_eq!(tr_in("en", "Sign out"), "Sign out");
    }

    #[test]
    fn fill_is_single_pass() {
        assert_eq!(fill("\"{device_name}\" ({platform})", &[("device_name", "{platform}"), ("platform", "Windows")]), "\"{platform}\" (Windows)");
        assert_eq!(fill("a {missing} b {", &[]), "a {missing} b {");
    }
}
