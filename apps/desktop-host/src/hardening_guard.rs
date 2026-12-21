//! Source checks for shell-only rules (`main.rs` needs the Tauri shell, which these tests do not build).

#[cfg(test)]
mod tests {
    const MAIN: &str = include_str!("main.rs");
    const DRIVE: &str = include_str!("drive_host.rs");

    /// Everything the host pushes to the page names its window.
    #[test]
    fn shell_events_target_the_main_window() {
        for (name, src) in [("main.rs", MAIN), ("drive_host.rs", DRIVE)] {
            assert!(!src.contains(".emit("), "{name}: use emit_to(\"main\", …)");
            assert!(src.contains(".emit_to("), "{name}: the check is not vacuous");
        }
    }

    /// The environment is cleaned before anything can start (or ask the version of) WebView2.
    #[test]
    fn webview_env_is_sanitised_first() {
        let main = &MAIN[MAIN.find("\nfn main() {").expect("fn main")..];
        let clean = main.find("webview_env::sanitize_process_env(").expect("sanitise call");
        for later in ["--near-helper", "webview_version()", "tauri::Builder::default()"] {
            assert!(clean < main.find(later).expect(later), "{later}");
        }
    }

    #[test]
    fn vault_open_cannot_panic() {
        assert!(!MAIN.contains("cannot open the vault") && !MAIN.contains("fresh vault\")"));
    }
}
