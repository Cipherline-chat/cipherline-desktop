//! Limits and names of contract 32: the host's copy of `packages/shared/miniapps/abilities/files.ts` (`FilesLimits`,
//! `cleanSaveName`, `appHeaderAllowed`, `numberedSaveName`, `foldSaveName`, `planSaveNames`).
use regex::Regex;
use std::collections::HashSet;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

pub const PICK_MAX: usize = 100;
pub const READ_BYTES: u64 = 4 * 1024 * 1024;
pub const HANDLE_BYTES_MAX: u64 = 20 * 1024 * 1024 * 1024;
pub const PICK_NAME_MAX: usize = 255;
pub const SAVE_BYTES: u64 = 100 * 1024 * 1024;
pub const SAVE_MANY_MAX: usize = 50;
pub const SAVE_MANY_BYTES: u64 = 500 * 1024 * 1024;
pub const TRANSFERS_PER_APP: usize = 3;
pub const URL_MAX: usize = 2048;
pub const RESPONSE_CHARS: usize = 16 * 1024;
pub const HANDLES_MAX: usize = 500;
pub const REDIRECTS: usize = 5;
pub const STALL_MS: u64 = 30_000;
pub const REPLY_MS: u64 = 120_000;
pub const PROGRESS_MS: u64 = 100;

/// File systems count a name in bytes (255); room is left for " (999)".
const NAME_BYTES: usize = 240;
const NAME_CHARS: usize = 200;

/// Control characters, invisible marks and the ones that turn writing around.
fn hidden(c: char) -> bool {
    matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{ad}' | '\u{61c}' | '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
}

/// The last ending (`.pdf`), dot included, at most 16 characters after it.
fn ending(name: &str) -> &str {
    static EXT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\.[^.]{1,16}$").unwrap());
    EXT.find(name).map_or("", |m| m.as_str())
}

/// The name a host offers in a save dialog for any kind of file: only the last part of a path, no control or direction
/// characters, no name a system keeps for itself. Every ending stays.
pub fn clean_save_name(wish: &str) -> String {
    static BAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"[:*?"<>|]+"#).unwrap());
    static SPACE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
    static DEVICE: LazyLock<Regex> = LazyLock::new(|| Regex::new("(?i)^(con|prn|aux|nul|conin\\$|conout\\$|com[0-9\u{b9}\u{b2}\u{b3}]|lpt[0-9\u{b9}\u{b2}\u{b3}])$").unwrap());
    let plain: String = wish.nfc().filter(|c| !hidden(*c)).collect();
    let last = plain.split(['\\', '/']).rfind(|p| !p.is_empty() && *p != "." && *p != "..").unwrap_or("");
    let spaced = SPACE.replace_all(&BAD.replace_all(last, " "), " ").into_owned();
    let mut name = spaced.trim_matches(|c: char| c == '.' || c.is_whitespace()).to_owned();
    if name.chars().count() > NAME_CHARS {
        let ext = ending(&name).to_owned();
        let head: String = name.chars().take(NAME_CHARS - ext.chars().count()).collect();
        name = head.trim_end_matches(|c: char| c == '.' || c.is_whitespace()).to_owned() + &ext;
    }
    if name.is_empty() {
        return "file".into();
    }
    if DEVICE.is_match(name.split('.').next().unwrap_or("").trim()) {
        return format!("file {name}");
    }
    name
}

const APP_HEADERS: &[&str] = &["accept", "accept-language", "authorization", "content-disposition", "content-md5", "content-type", "if-match", "if-none-match"];

/// The headers an app may put on its own transfer: a short list, and `x-` names that claim nothing about who is calling.
pub fn app_header_allowed(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    if APP_HEADERS.contains(&n.as_str()) {
        return true;
    }
    let token = !n.is_empty() && n.bytes().all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b));
    token && n.starts_with("x-") && !["cipherline", "cl-", "forwarded", "real-ip", "client-ip", "http-method", "original-"].iter().any(|p| n[2..].starts_with(p))
}

fn split_name(name: &str) -> (&str, &str) {
    let ext = ending(name);
    if !ext.is_empty() && ext.len() < name.len() {
        name.split_at(name.len() - ext.len())
    } else {
        (name, "")
    }
}

/// `name (2).pdf`. Below 2 it is the name itself.
pub fn numbered_save_name(name: &str, n: usize) -> String {
    if n < 2 {
        return name.to_owned();
    }
    let (stem, ext) = split_name(name);
    format!("{stem} ({n}){ext}")
}

/// The same name on a disk that ignores case (Windows, macOS).
pub fn fold_save_name(name: &str) -> String {
    name.nfc().collect::<String>().to_lowercase()
}

/// The cleaned names of one `files.saveMany`; two that would be one file on disk get different ones.
pub fn plan_save_names(wishes: &[&str]) -> Vec<String> {
    let clean: Vec<String> = wishes
        .iter()
        .map(|w| {
            let cleaned = clean_save_name(w);
            let (stem, ext) = split_name(&cleaned);
            let mut stem = stem.to_owned();
            while !stem.is_empty() && stem.len() + ext.len() > NAME_BYTES {
                stem.pop();
            }
            let out = stem.trim_end_matches(|c: char| c == '.' || c.is_whitespace()).to_owned() + ext;
            if out.is_empty() { "file".into() } else { out }
        })
        .collect();
    let all: HashSet<String> = clean.iter().map(|n| fold_save_name(n)).collect();
    let mut taken = HashSet::new();
    clean
        .into_iter()
        .map(|name| {
            let mut out = name.clone();
            // A number must not take a name another file of the list arrived with.
            let mut n = 2;
            while taken.contains(&fold_save_name(&out)) || (out != name && all.contains(&fold_save_name(&out))) {
                out = numbered_save_name(&name, n);
                n += 1;
            }
            taken.insert(fold_save_name(&out));
            out
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_the_last_part_and_nothing_sly() {
        for (wish, want) in [
            ("../../etc/passwd", "passwd"),
            ("C:\\Windows\\system32\\x.dll", "x.dll"),
            ("photo\u{202e}gpj.exe", "photogpj.exe"),
            ("photo.jpg.exe", "photo.jpg.exe"),
            ("  .hidden  ", "hidden"),
            ("a:b*c?.txt", "a b c .txt"),
            ("", "file"),
            ("..", "file"),
            ("CON.txt", "file CON.txt"),
            ("lpt1", "file lpt1"),
        ] {
            assert_eq!(clean_save_name(wish), want, "{wish:?}");
        }
        let long = format!("{}.pdf", "a".repeat(400));
        let got = clean_save_name(&long);
        assert_eq!((got.chars().count(), got.ends_with(".pdf")), (200, true));
    }

    #[test]
    fn two_names_for_one_file_get_numbers() {
        assert_eq!(plan_save_names(&["a.txt", "A.TXT", "a (2).txt", "a.txt"]), ["a.txt", "A (3).TXT", "a (2).txt", "a (4).txt"]);
        let wide = "é".repeat(300);
        assert!(plan_save_names(&[&wide])[0].len() <= 240);
    }

    #[test]
    fn only_listed_headers() {
        for ok in ["Authorization", "content-type", "x-goog-meta-a"] {
            assert!(app_header_allowed(ok), "{ok}");
        }
        for no in ["cookie", "host", "origin", "referer", "x-cipherline-attest", "X-CL-Features", "x-forwarded-for", "x-real-ip", "content-length", "x-a b", "x-a\r\n"] {
            assert!(!app_header_allowed(no), "{no}");
        }
    }
}
