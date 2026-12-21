//! Issue-reporter host data: the `diagGetSystemInfo` reply in Electron's
//! `{ system, scrub }` shape, and a small redaction for the renderer-crash line
//! this host stores (Electron re-scrubs those in main before storing them).

use regex::Regex;
use serde_json::{json, Value};

/// Input cap before any matching, and the caps on what is stored.
const MAX_INPUT: usize = 20_000;
const MAX_MESSAGE: usize = 500;
const MAX_NAME: usize = 100;
/// Shorter account names would shred ordinary text (the renderer scrubber's rule).
const MIN_USERNAME: usize = 3;

pub struct ScrubInputs {
    pub home_dir: Option<String>,
    pub os_username: Option<String>,
}

impl ScrubInputs {
    pub fn from_env() -> Self {
        let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
        let (home, user) = if cfg!(windows) { ("USERPROFILE", "USERNAME") } else { ("HOME", "USER") };
        ScrubInputs { home_dir: var(home), os_username: var(user) }
    }
}

/// `scrub` is scrubber INPUT for the renderer only; it is never part of a report payload.
pub fn system_info_reply(app_version: &str, webview: &str, s: &ScrubInputs) -> Value {
    let platform = match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => other,
    };
    let mut system = json!({
        "app_version": app_version,
        "platform": platform,
        "arch": arch,
        "chrome": webview,
        "cpu_cores": std::thread::available_parallelism().map(|n| n.get()).unwrap_or(0),
    });
    // CPU model, RAM, GPU adapters, OS build, uptime (sysload.rs); empty off Windows.
    if let (Some(base), Some(extra)) = (system.as_object_mut(), crate::sysload::static_info().as_object()) {
        for (k, v) in extra {
            base.insert(k.clone(), v.clone());
        }
    }
    json!({
        "system": system,
        "scrub": { "homeDir": s.home_dir, "osUsername": s.os_username },
    })
}

fn is_word(c: Option<char>) -> bool {
    c.is_some_and(char::is_alphanumeric)
}

/// Replaces matches that are not glued to a letter or digit on either side.
fn replace_whole(text: &str, re: &Regex, with: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for m in re.find_iter(text) {
        if is_word(text[..m.start()].chars().next_back()) || is_word(text[m.end()..].chars().next()) {
            continue;
        }
        out.push_str(&text[last..m.start()]);
        out.push_str(with);
        last = m.end();
    }
    out.push_str(&text[last..]);
    out
}

/// Home directory → `~`, any `Users`/`home` folder name → `~`, the account name → `<name>`; then truncate.
pub fn redact(text: &str, s: &ScrubInputs, max: usize) -> String {
    let mut t: String = text.chars().take(MAX_INPUT).collect();
    if let Some(home) = &s.home_dir {
        // Either separator, repeated (JSON-escaped backslashes), any case.
        let parts: Vec<String> = home.split(['/', '\\']).filter(|p| !p.is_empty()).map(regex::escape).collect();
        if !parts.is_empty() {
            let lead = if home.starts_with('/') { r"/+" } else { "" };
            if let Ok(re) = Regex::new(&format!(r"(?i){lead}{}", parts.join(r"[\\/]+"))) {
                t = replace_whole(&t, &re, "~");
            }
        }
    }
    if let Ok(re) = Regex::new(r#"(?i)(?:\b[a-z]:[\\/]+users[\\/]+|/(?:home|users)/)[^\\/\r\n"'<>|:]{1,64}"#) {
        t = re.replace_all(&t, "~").into_owned();
    }
    if let Some(user) = s.os_username.as_deref().filter(|u| u.chars().count() >= MIN_USERNAME) {
        if let Ok(re) = Regex::new(&format!("(?i){}", regex::escape(user))) {
            t = replace_whole(&t, &re, "<name>");
        }
    }
    t.chars().take(max).collect()
}

/// The line stored in `renderer-crashes.jsonl` (local only). The stack is not kept.
pub fn crash_line(at: i64, payload: &Value, s: &ScrubInputs) -> Value {
    let field = |k: &str, max| payload.get(k).and_then(Value::as_str).map(|v| redact(v, s, max));
    json!({ "at": at, "name": field("name", MAX_NAME), "message": field("message", MAX_MESSAGE) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn win() -> ScrubInputs {
        ScrubInputs { home_dir: Some(r"C:\Users\Jane Doe".into()), os_username: Some("Jane Doe".into()) }
    }

    #[test]
    fn reply_has_the_electron_shape() {
        let r = system_info_reply("0.1.0", "140.0", &win());
        assert_eq!(r["scrub"], json!({ "homeDir": r"C:\Users\Jane Doe", "osUsername": "Jane Doe" }));
        assert_eq!(r["system"]["app_version"], "0.1.0");
        assert_eq!(r["system"]["chrome"], "140.0");
        assert!(["win32", "darwin", "linux"].contains(&r["system"]["platform"].as_str().unwrap()));
        assert!(r.get("homeDir").is_none() && r["system"].get("homeDir").is_none());
    }

    #[test]
    fn home_dir_and_username_are_removed() {
        let s = win();
        for input in [r"open C:\Users\Jane Doe\x.txt", "open c:/users/jane doe/x.txt", r#"{"p":"C:\\Users\\Jane Doe\\x.txt"}"#, "user JANE DOE failed"] {
            let out = redact(input, &s, 500);
            assert!(!out.to_lowercase().contains("jane"), "{input} -> {out}");
        }
        assert_eq!(redact(r"open C:\Users\Jane Doe\x.txt", &s, 500), r"open ~\x.txt");
        let unix = ScrubInputs { home_dir: Some("/home/sam".into()), os_username: Some("sam".into()) };
        assert_eq!(redact("at /home/sam/a.js by sam; same sample", &unix, 500), "at ~/a.js by <name>; same sample");
        // Someone else's home folder goes too, with no inputs at all.
        let none = ScrubInputs { home_dir: None, os_username: None };
        assert_eq!(redact(r"D:\Users\bob\f and /Users/amy/g", &none, 500), r"~\f and ~/g");
    }

    #[test]
    fn crash_line_is_scrubbed_before_it_is_truncated() {
        let msg = format!(r"{}C:\Users\Jane Doe\secret", "x ".repeat(245));
        let line = crash_line(1, &json!({ "name": "Error for Jane Doe", "message": msg, "stack": "s" }), &win());
        assert!(!line.to_string().contains("Jane"));
        assert!(line["message"].as_str().unwrap().chars().count() <= MAX_MESSAGE);
        assert_eq!(line["name"], "Error for <name>");
        assert!(line.get("stack").is_none());
        assert_eq!(crash_line(1, &json!({ "name": { "x": 1 }, "message": 5 }), &win()), json!({ "at": 1, "name": null, "message": null }));
    }
}
