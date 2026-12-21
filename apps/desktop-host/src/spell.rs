//! Spell check for the message box on Cipherline Next.
//!
//! Electron gets red underlines + suggestions from Chromium. The Edge WebView2 runtime does not give a reliable
//! equivalent for a rich contenteditable (and its dictionaries are not ours to control), so the host asks the
//! WINDOWS spell checker (`ISpellChecker`, the same engine Windows apps use, with the languages the user has
//! installed). Words go from the page to this process and nowhere else: no network, no message text stored or logged.
//! The page does the drawing (CSS highlight) and the right-click menu.
//!
//! Pure parts ([`candidates`]) are tested everywhere; the COM part is Windows-only and runs on one worker thread
//! (COM objects stay on the thread that made them).

/// Windows wants a full tag ("en-US"); the app language is often just "en". Tags to try, best first.
pub fn candidates(app_lang: &str) -> Vec<String> {
    let code = app_lang.trim().replace('_', "-");
    if code.is_empty() || code.len() > 20 || !code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return vec!["en-US".into()];
    }
    let base = code.split('-').next().unwrap_or("en").to_ascii_lowercase();
    let default_region = match base.as_str() {
        "en" => "en-US", "de" => "de-DE", "fr" => "fr-FR", "es" => "es-ES", "pt" => "pt-BR", "it" => "it-IT",
        "nl" => "nl-NL", "pl" => "pl-PL", "ru" => "ru-RU", "sv" => "sv-SE", "da" => "da-DK", "nb" | "no" => "nb-NO",
        "fi" => "fi-FI", "cs" => "cs-CZ", "tr" => "tr-TR", "uk" => "uk-UA", "el" => "el-GR", "hu" => "hu-HU",
        "ro" => "ro-RO", "ca" => "ca-ES", "he" => "he-IL", "ar" => "ar-SA", "hi" => "hi-IN", "ko" => "ko-KR",
        _ => "",
    };
    let mut v = vec![code.clone()];
    if !default_region.is_empty() && !v.iter().any(|x| x.eq_ignore_ascii_case(default_region)) {
        v.push(default_region.to_owned());
    }
    if !v.iter().any(|x| x.eq_ignore_ascii_case(&base)) {
        v.push(base);
    }
    v
}

/// A word the page may ask about: bounded, no whitespace or controls.
pub fn sane_word(w: &str) -> bool {
    let n = w.chars().count();
    (1..=64).contains(&n) && !w.chars().any(|c| c.is_whitespace() || c.is_control())
}

#[cfg(windows)]
mod win {
    use super::{candidates, sane_word};
    use std::collections::HashMap;
    use std::sync::mpsc::{channel, Sender};
    use std::sync::{Mutex, OnceLock};
    use std::time::Duration;
    use windows::core::{HSTRING, PWSTR};
    use windows::Win32::Globalization::{ISpellChecker, ISpellCheckerFactory, SpellCheckerFactory};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, IEnumString, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};

    enum Job {
        Check(String, Vec<String>, Sender<Option<Vec<usize>>>),
        Suggest(String, String, Sender<Option<Vec<String>>>),
        Add(String, String, Sender<bool>),
    }

    static TX: OnceLock<Mutex<Sender<Job>>> = OnceLock::new();

    fn sender() -> Sender<Job> {
        let m = TX.get_or_init(|| {
            let (tx, rx) = channel::<Job>();
            std::thread::Builder::new()
                .name("spell".into())
                .spawn(move || unsafe {
                    let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
                    let factory: Option<ISpellCheckerFactory> = CoCreateInstance(&SpellCheckerFactory, None, CLSCTX_INPROC_SERVER).ok();
                    let mut cache: HashMap<String, Option<ISpellChecker>> = HashMap::new();
                    let mut get = |lang: &str| -> Option<ISpellChecker> {
                        if let Some(c) = cache.get(lang) {
                            return c.clone();
                        }
                        let made = factory.as_ref().and_then(|f| make(f, lang));
                        cache.insert(lang.to_owned(), made.clone());
                        made
                    };
                    while let Ok(job) = rx.recv() {
                        match job {
                            Job::Check(lang, words, reply) => {
                                let out = get(&lang).map(|c| {
                                    words.iter().enumerate().filter(|(_, w)| sane_word(w) && misspelled(&c, w)).map(|(i, _)| i).collect()
                                });
                                let _ = reply.send(out);
                            }
                            Job::Suggest(lang, word, reply) => {
                                let out = get(&lang).and_then(|c| c.Suggest(&HSTRING::from(word.as_str())).ok()).map(|e| strings(&e, 6));
                                let _ = reply.send(out);
                            }
                            Job::Add(lang, word, reply) => {
                                let ok = get(&lang).map(|c| c.Add(&HSTRING::from(word.as_str())).is_ok()).unwrap_or(false);
                                let _ = reply.send(ok);
                            }
                        }
                    }
                })
                .expect("spell thread");
            Mutex::new(tx)
        });
        m.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    unsafe fn make(f: &ISpellCheckerFactory, app_lang: &str) -> Option<ISpellChecker> {
        for tag in candidates(app_lang) {
            let h = HSTRING::from(tag.as_str());
            if f.IsSupported(&h).map(|b| b.as_bool()).unwrap_or(false) {
                if let Ok(c) = f.CreateSpellChecker(&h) {
                    return Some(c);
                }
            }
        }
        // "es-MX" asked, only "es-ES" installed: any supported tag with the same base language.
        let base = app_lang.split(['-', '_']).next().unwrap_or("").to_ascii_lowercase();
        if base.is_empty() {
            return None;
        }
        let all = strings(&f.SupportedLanguages().ok()?, 400);
        let tag = all.into_iter().find(|t| t.split('-').next().map(|b| b.eq_ignore_ascii_case(&base)).unwrap_or(false))?;
        f.CreateSpellChecker(&HSTRING::from(tag.as_str())).ok()
    }

    unsafe fn misspelled(c: &ISpellChecker, word: &str) -> bool {
        let Ok(en) = c.Check(&HSTRING::from(word)) else { return false };
        let mut one = None;
        en.Next(&mut one).is_ok() && one.is_some()
    }

    unsafe fn strings(e: &IEnumString, max: usize) -> Vec<String> {
        let mut out = vec![];
        while out.len() < max {
            let mut slot = [PWSTR::null()];
            let mut got = 0u32;
            let hr = e.Next(&mut slot, Some(&mut got));
            if hr.is_err() || got == 0 || slot[0].is_null() {
                break;
            }
            out.push(slot[0].to_string().unwrap_or_default());
            CoTaskMemFree(Some(slot[0].0 as *const _));
        }
        out
    }

    fn ask<T>(job: impl FnOnce(Sender<T>) -> Job) -> Option<T> {
        let (tx, rx) = channel();
        sender().send(job(tx)).ok()?;
        rx.recv_timeout(Duration::from_secs(3)).ok()
    }

    /// Indices of the misspelled words, or `None` when no spell checker is available for the language.
    pub fn check(lang: &str, words: Vec<String>) -> Option<Vec<usize>> {
        let (l, w) = (lang.to_owned(), words);
        ask(|tx| Job::Check(l, w, tx)).flatten()
    }
    pub fn suggest(lang: &str, word: &str) -> Vec<String> {
        let (l, w) = (lang.to_owned(), word.to_owned());
        ask(|tx| Job::Suggest(l, w, tx)).flatten().unwrap_or_default()
    }
    pub fn add(lang: &str, word: &str) -> bool {
        let (l, w) = (lang.to_owned(), word.to_owned());
        ask(|tx| Job::Add(l, w, tx)).unwrap_or(false)
    }
}

#[cfg(windows)]
pub use win::{add, check, suggest};

#[cfg(not(windows))]
pub fn check(_lang: &str, _words: Vec<String>) -> Option<Vec<usize>> {
    None
}
#[cfg(not(windows))]
pub fn suggest(_lang: &str, _word: &str) -> Vec<String> {
    vec![]
}
#[cfg(not(windows))]
pub fn add(_lang: &str, _word: &str) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_codes_get_a_region_to_try() {
        assert_eq!(candidates("en"), ["en", "en-US"]);
        assert_eq!(candidates("pt-PT"), ["pt-PT", "pt-BR", "pt"]);
        assert_eq!(candidates("de"), ["de", "de-DE"]);
    }
    #[test]
    fn junk_language_falls_back_to_english() {
        assert_eq!(candidates("../../x y"), ["en-US"]);
        assert_eq!(candidates(""), ["en-US"]);
    }
    #[test]
    fn words_are_bounded() {
        assert!(sane_word("don't"));
        assert!(!sane_word(""));
        assert!(!sane_word("two words"));
        assert!(!sane_word(&"a".repeat(65)));
    }
}
