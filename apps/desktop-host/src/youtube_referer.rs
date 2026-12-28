//! YouTube's embed player answers "This video is unavailable" to a page whose address is a bare IP (found
//! 2026-12-26), and the app is served from `http://127.0.0.1:<port>`. The player's page request is sent as
//! coming from `http://localhost/` instead (Electron: `media-embed/youtube-referer.ts`). The app's own origin
//! does not change: saved data is keyed to it.

pub const YOUTUBE_REFERER: &str = "http://localhost/";

/// The player pages whose request is touched (also the WebView2 request filters).
const PLAYERS: [&str; 2] = [
    "https://www.youtube-nocookie.com/embed/",
    "https://www.youtube.com/embed/",
];

/// The Referer to send instead, or `None` to leave the request alone.
pub fn player_referer(url: &str, referer: &str) -> Option<&'static str> {
    (referer.starts_with("http://127.0.0.1:") && PLAYERS.iter().any(|p| url.starts_with(p)))
        .then_some(YOUTUBE_REFERER)
}

#[cfg(windows)]
pub fn watch(w: &tauri::WebviewWindow) {
    let _ = w.with_webview(|wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        use windows::core::{HSTRING, PWSTR};
        let Ok(core) = wv.controller().CoreWebView2() else {
            return;
        };
        for player in PLAYERS {
            let filter = HSTRING::from(format!("{player}*"));
            if let Err(e) = core
                .AddWebResourceRequestedFilter(&filter, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT)
            {
                cl_host::hlog!("youtube: no request filter, players will not load ({e})");
                return;
            }
        }
        let mut token = Default::default();
        let _ = core.add_WebResourceRequested(
            &webview2_com::WebResourceRequestedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let request = args.Request()?;
                let mut uri = PWSTR::null();
                request.Uri(&mut uri)?;
                let uri = webview2_com::take_pwstr(uri);
                let headers = request.Headers()?;
                let name = HSTRING::from("Referer");
                let mut current = PWSTR::null();
                // No Referer header: nothing to replace.
                if headers.GetHeader(&name, &mut current).is_err() {
                    return Ok(());
                }
                if let Some(referer) = player_referer(&uri, &webview2_com::take_pwstr(current)) {
                    headers.SetHeader(&name, &HSTRING::from(referer))?;
                }
                Ok(())
            })),
            &mut token,
        );
    });
}
#[cfg(not(windows))]
pub fn watch(_w: &tauri::WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_player_request_from_the_loopback_ip_is_rewritten() {
        let app = "http://127.0.0.1:42937/";
        assert_eq!(
            player_referer("https://www.youtube-nocookie.com/embed/x?autoplay=1", app),
            Some(YOUTUBE_REFERER)
        );
        assert_eq!(
            player_referer("https://www.youtube.com/embed/x", app),
            Some(YOUTUBE_REFERER)
        );
        assert_eq!(
            player_referer("https://www.youtube.com/watch?v=x", app),
            None
        );
        assert_eq!(
            player_referer("https://www.youtube.com.evil.example/embed/x", app),
            None
        );
        assert_eq!(
            player_referer("https://www.youtube.com/embed/x", "http://localhost:5174/"),
            None
        );
        assert_eq!(
            player_referer(
                "https://www.youtube.com/embed/x",
                "http://127.0.0.1.evil.example/"
            ),
            None
        );
    }
}
