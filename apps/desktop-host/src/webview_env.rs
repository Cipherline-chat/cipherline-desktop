//! WebView2 reads override variables from the process environment: extra browser arguments (a CDP debugging port),
//! another browser executable, another profile folder, another release channel. Setting a user environment variable
//! needs no elevation, so a RELEASE build drops every `WEBVIEW2_*` variable before any WebView2 call (the Rust side of
//! Electron's `debug-switches.ts`). Debug builds keep them: that is how a developer attaches DevTools.

use std::ffi::OsString;

/// The whole prefix, not a list of names: the loader grows new overrides (`WEBVIEW2_CHANNEL_SEARCH_KIND`, …) and the
/// app itself sets none.
const ENV_PREFIX: &str = "WEBVIEW2_";
/// Browser switches that open a debugging channel. Matched as prefixes.
const BLOCKED_SWITCHES: &[&str] = &["--remote-debugging", "--remote-allow-origins", "--inspect"];

pub fn is_blocked_env(name: &str) -> bool {
    name.to_ascii_uppercase().starts_with(ENV_PREFIX)
}

/// Which of `names` must be removed. Nothing in a debug build.
pub fn blocked_env(names: impl IntoIterator<Item = OsString>, release: bool) -> Vec<OsString> {
    names.into_iter().filter(|n| release && is_blocked_env(&n.to_string_lossy())).collect()
}

/// Drops debugging switches from a browser argument string. Unchanged in a debug build.
pub fn strip_debug_switches(args: &str, release: bool) -> String {
    if !release {
        return args.to_owned();
    }
    args.split_whitespace()
        .filter(|a| {
            let a = a.trim_matches('"').to_ascii_lowercase();
            !BLOCKED_SWITCHES.iter().any(|b| a.starts_with(b))
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Call first in `main`, while the process is still single-threaded and before anything asks WebView2 for its version.
/// Returns the removed names (for the log).
pub fn sanitize_process_env(release: bool) -> Vec<String> {
    let found = blocked_env(std::env::vars_os().map(|(k, _)| k), release);
    for name in &found {
        std::env::remove_var(name);
    }
    found.iter().map(|n| n.to_string_lossy().into_owned()).collect()
}

/// The memory-tuning file (`<profile>\webview-tuning.txt`): lets the browser arguments be tried on a real machine
/// without a build per experiment. One token per line, `#` comments. ONLY the fixed lists below are honoured - a
/// switch is matched exactly, a feature name toggles that feature in OUR `--enable-features`/`--disable-features`
/// (Chromium keeps only the last of each, so a second list would silently drop ours). Anything else is ignored
/// and reported, so the file can never open a debugging port or turn a security feature off.
pub const TUNING_FILE: &str = "webview-tuning.txt";
const TUNING_SWITCHES: &[&str] = &[
    "--renderer-process-limit=1",
    "--in-process-gpu",
    "--enable-low-end-device-mode",
    "--js-flags=--optimize-for-size",
    "--js-flags=--lite-mode",
    "--disable-background-networking",
    "--disable-component-update",
    "--force-gpu-mem-available-mb=64",
    "--force-gpu-mem-available-mb=128",
    "--force-gpu-mem-available-mb=256",
];
const TUNING_ENABLE: &[&str] = &["NetworkServiceInProcess", "NetworkServiceInProcess2", "PartitionAllocMemoryReclaimer", "ReduceCpuUtilization2"];
const TUNING_DISABLE: &[&str] = &["AudioServiceOutOfProcess", "StorageServiceOutOfProcess", "BackForwardCache", "msEdgeTranslate", "Translate", "OptimizationHints", "MediaRouter", "DialMediaRouteProvider", "AutofillServerCommunication", "CertificateTransparencyComponentUpdater"];

#[derive(Debug, Default, PartialEq)]
pub struct Tuning {
    pub switches: Vec<String>,
    pub enable: Vec<String>,
    pub disable: Vec<String>,
    pub ignored: Vec<String>,
}

impl Tuning {
    pub fn is_empty(&self) -> bool {
        self.switches.is_empty() && self.enable.is_empty() && self.disable.is_empty()
    }
    pub fn summary(&self) -> String {
        let mut p: Vec<String> = self.switches.clone();
        p.extend(self.enable.iter().map(|f| format!("+{f}")));
        p.extend(self.disable.iter().map(|f| format!("-{f}")));
        if !self.ignored.is_empty() {
            p.push(format!("ignored: {}", self.ignored.join(",")));
        }
        p.join(" ")
    }
}

/// Lines: a switch (`--...`), `+Feature` (enable) or `-Feature` (disable).
pub fn parse_tuning(text: &str) -> Tuning {
    let mut t = Tuning::default();
    for raw in text.lines().take(64) {
        let line = raw.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let push = |v: &mut Vec<String>, s: &str| {
            if !v.iter().any(|x| x == s) {
                v.push(s.to_owned());
            }
        };
        if line.starts_with("--") && TUNING_SWITCHES.contains(&line) {
            push(&mut t.switches, line);
        } else if let Some(f) = line.strip_prefix('+').filter(|f| TUNING_ENABLE.contains(f)) {
            push(&mut t.enable, f);
        } else if let Some(f) = line.strip_prefix('-').filter(|f| !f.starts_with('-') && TUNING_DISABLE.contains(f)) {
            push(&mut t.disable, f);
        } else {
            push(&mut t.ignored, &line.chars().take(60).collect::<String>());
        }
    }
    t
}

/// `base` with the tuning merged in: features added to the existing lists (or new lists), switches appended.
pub fn apply_tuning(base: &str, t: &Tuning) -> String {
    let mut out: Vec<String> = Vec::new();
    let (mut saw_en, mut saw_dis) = (false, false);
    for a in base.split_whitespace() {
        if let Some(v) = a.strip_prefix("--enable-features=") {
            saw_en = true;
            let mut l: Vec<&str> = v.split(',').filter(|s| !s.is_empty()).collect();
            l.extend(t.enable.iter().map(String::as_str).filter(|f| !v.split(',').any(|x| x == *f)));
            out.push(format!("--enable-features={}", l.join(",")));
        } else if let Some(v) = a.strip_prefix("--disable-features=") {
            saw_dis = true;
            let mut l: Vec<&str> = v.split(',').filter(|s| !s.is_empty()).collect();
            l.extend(t.disable.iter().map(String::as_str).filter(|f| !v.split(',').any(|x| x == *f)));
            out.push(format!("--disable-features={}", l.join(",")));
        } else {
            out.push(a.to_owned());
        }
    }
    if !saw_en && !t.enable.is_empty() {
        out.push(format!("--enable-features={}", t.enable.join(",")));
    }
    if !saw_dis && !t.disable.is_empty() {
        out.push(format!("--disable-features={}", t.disable.join(",")));
    }
    out.extend(t.switches.iter().cloned());
    out.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_browser_args_keep_v8_at_full_speed() {
        // main.rs WEBVIEW_ARGS: V8's optimize-for-size cost ~35% of start-up script time for no measurable memory
        // (next-usability-speed 2026-12-12). It may only come back through the tuning file, on purpose.
        let main = include_str!("main.rs");
        let start = main.find("const WEBVIEW_ARGS: &str =").expect("WEBVIEW_ARGS");
        let args = &main[start..start + main[start..].find("\";").expect("end of WEBVIEW_ARGS")];
        assert!(!args.contains("--js-flags"), "{args}");
        assert!(TUNING_SWITCHES.contains(&"--js-flags=--optimize-for-size"));
    }

    #[test]
    fn tuning_only_takes_the_allowlist_and_merges_into_our_feature_lists() {
        let t = parse_tuning("# try\n--renderer-process-limit=1\n+NetworkServiceInProcess2\n-AudioServiceOutOfProcess\n--remote-debugging-port=9222\n-IsolateOrigins\n--js-flags=--allow-natives-syntax\n+NetworkServiceInProcess2\n");
        assert_eq!(t.switches, vec!["--renderer-process-limit=1"]);
        assert_eq!(t.enable, vec!["NetworkServiceInProcess2"]);
        assert_eq!(t.disable, vec!["AudioServiceOutOfProcess"]);
        assert_eq!(t.ignored.len(), 3, "{:?}", t.ignored);
        let a = apply_tuning("--disable-features=A,B --enable-features=C --x", &t);
        assert_eq!(a, "--disable-features=A,B,AudioServiceOutOfProcess --enable-features=C,NetworkServiceInProcess2 --x --renderer-process-limit=1");
        // Still exactly one list of each, so ours are never dropped.
        assert_eq!(a.matches("--enable-features=").count(), 1);
        assert_eq!(a.matches("--disable-features=").count(), 1);
        // A debugging switch can't get in even through the release filter's back door.
        assert!(!a.contains("remote-debugging"));
        assert!(parse_tuning("").is_empty());
        assert_eq!(apply_tuning("--x", &parse_tuning("+ReduceCpuUtilization2")), "--x --enable-features=ReduceCpuUtilization2");
    }

    fn names(v: &[&str]) -> Vec<OsString> {
        v.iter().map(OsString::from).collect()
    }

    #[test]
    fn release_removes_every_webview2_override() {
        let all = names(&[
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER",
            "WEBVIEW2_USER_DATA_FOLDER",
            "WEBVIEW2_RELEASE_CHANNEL_PREFERENCE",
            "webview2_additional_browser_arguments",
            "PATH",
            "MY_WEBVIEW2_NOTE",
        ]);
        let out = blocked_env(all.clone(), true);
        assert_eq!(out, all[..5].to_vec());
        assert!(blocked_env(all, false).is_empty(), "a debug build keeps them");
    }

    #[test]
    fn process_env_is_actually_cleared() {
        std::env::set_var("WEBVIEW2_CL_TEST_ONLY", "--remote-debugging-port=9222");
        assert!(sanitize_process_env(false).is_empty());
        assert!(std::env::var_os("WEBVIEW2_CL_TEST_ONLY").is_some());
        assert!(sanitize_process_env(true).contains(&"WEBVIEW2_CL_TEST_ONLY".to_string()));
        assert!(std::env::var_os("WEBVIEW2_CL_TEST_ONLY").is_none());
    }

    #[test]
    fn debug_switches_leave_the_argument_string_in_release_only() {
        let args = "--a=1 --remote-debugging-port=9222 --REMOTE-DEBUGGING-PIPE \"--remote-allow-origins=*\" --inspect-brk --b";
        assert_eq!(strip_debug_switches(args, true), "--a=1 --b");
        assert_eq!(strip_debug_switches(args, false), args);
    }
}
