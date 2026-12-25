//! The page-snapshot window (Electron's `unfurl/page-snapshot.ts`, Windows half). The queue, the timeline,
//! the judging and every refusal rule live in `cl_host::embeds::{page_snapshot, snapshot_verdict,
//! snapshot_proxy}` and are unit-tested on any host; this file only owns the window.
//!
//! One snapshot = one hidden WebView2 window:
//!
//! - its OWN temporary profile folder (so it is a separate WebView2 environment and browser process, takes
//!   its own command line, and shares no cookies / cache / storage / service workers with the app or with any
//!   other snapshot; deleted afterwards), in-private, no Cipherline init script, shim or IPC capability (the
//!   label is in no capability file, so every host command and event is denied);
//! - the browser process is started with `--proxy-server=http://127.0.0.1:<port>` (and `<-loopback>` so
//!   loopback names go through it instead of around it): EVERY request, the page's and its scripts', goes
//!   through `snapshot_proxy` (https/443 only, every host resolved and checked against private ranges,
//!   tunnel pinned to the checked address, byte and tunnel caps), plus `--force-webrtc-ip-handling-policy=
//!   disable_non_proxied_udp` and `--disable-quic`;
//! - never shown (the window is created invisible, placed off every screen, and only the WebView2 controller is marked visible so it
//!   still paints), never focused, no taskbar entry, content-protected, audio muted, devtools off;
//! - JavaScript ON; every permission denied; popups denied; downloads cancelled; HTTP auth and client
//!   certificate prompts cancelled; script dialogs off; any navigation after the first load is cancelled, and
//!   during it a redirect to a sign-in page, to a non-https URL, or past 5 hops, or a page-initiated
//!   navigation to another site;
//! - destroyed after every job and on timeout / cancel; the proxy closed with all its sockets.
//!
//! Capture is WebView2's `CapturePreview` (PNG), decoded, judged, scaled to 1200x675 and re-encoded here.
//! Nothing is logged about a URL or host (counters and fixed words only).
//!
//! NOT run live on the dev box (no Windows): see the worklog entry for what needs the Windows PC.

#[cfg(windows)]
pub fn init(app: &tauri::AppHandle) {
    imp::init(app);
}

#[cfg(not(windows))]
pub fn init(_app: &tauri::AppHandle) {}

#[cfg(windows)]
mod imp {
    use cl_host::embeds::fetch::EMBED_FETCH_UA;
    use cl_host::embeds::page_snapshot::{request_decision, run_snapshot, site_of, Bitmap, Cancel, Decision, PageStatus, Runner, SnapshotPage, SnapshotQueue, SnapshotResult, MAX_BYTES, MAX_REDIRECTS, MAX_TUNNELS, VIEWPORT};
    use cl_host::embeds::snapshot_proxy::{ProxyOptions, SnapshotProxy};
    use cl_host::embeds::snapshot_verdict::is_login_url;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
    use std::sync::mpsc::{channel, Receiver};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;
    use tauri::webview::{DownloadEvent, NewWindowResponse};
    use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

    pub fn init(app: &AppHandle) {
        let q = SnapshotQueue::new(Arc::new(WindowRunner { app: app.clone(), seq: AtomicU64::new(0) }));
        cl_host::embeds::ipc::global().set_snapshotter(Arc::new(q));
    }

    /// Logical px, far left of and above any desk (and still inside Win32's coordinate range at 300% scale).
    const OFF_SCREEN: f64 = -10_000.0;

    struct WindowRunner {
        app: AppHandle,
        seq: AtomicU64,
    }

    /// What the window's event handlers share with the timeline.
    #[derive(Default)]
    struct Shared {
        status: Mutex<PageStatus>,
        /// After the first load nothing navigates.
        frozen: AtomicBool,
        navigations: AtomicU32,
        redirects: AtomicU32,
        blocked: AtomicU32,
        permissions: AtomicU32,
        popups: AtomicU32,
        downloads: AtomicU32,
        site: Mutex<String>,
    }

    impl Runner for WindowRunner {
        fn run(&self, url: &str, cancel: &Cancel) -> SnapshotResult {
            // The proxy first: nothing the window does can leave without it.
            let Ok(mut proxy) = SnapshotProxy::start(ProxyOptions { max_tunnels: MAX_TUNNELS, ..ProxyOptions::guarded(MAX_BYTES) }) else { return SnapshotResult::Fail("failed") };
            let seq = self.seq.fetch_add(1, Ordering::SeqCst);
            let label = format!("cl-snapshot-{seq}");
            let dir = std::env::temp_dir().join(format!("cl-snapshot-{}-{seq}", std::process::id()));
            let shared = Arc::new(Shared::default());
            *shared.site.lock().unwrap() = site_of(url);
            let result = match create_window(&self.app, &label, &dir, proxy.port, &shared) {
                Ok(()) => {
                    let mut page = HiddenPage { app: self.app.clone(), label: label.clone(), shared: shared.clone() };
                    let stats = || {
                        let s = proxy.stats();
                        format!(
                            "tunnels={} refused={} bytes={} blocked={} permissions={} popups={} downloads={}",
                            s.tunnels,
                            s.refused,
                            s.bytes,
                            shared.blocked.load(Ordering::SeqCst),
                            shared.permissions.load(Ordering::SeqCst),
                            shared.popups.load(Ordering::SeqCst),
                            shared.downloads.load(Ordering::SeqCst)
                        )
                    };
                    run_snapshot(&mut page, url, cancel, &stats)
                }
                Err(_) => {
                    cl_host::hlog!("snapshot: window could not be created");
                    SnapshotResult::Fail("failed")
                }
            };
            // Always: destroy the window, close the proxy, delete the profile.
            destroy_window(&self.app, &label);
            proxy.close();
            remove_dir_later(dir);
            result
        }
    }

    /// Runs `f` on the UI thread and waits for it (bounded).
    fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        let (tx, rx) = channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(f());
        })
        .ok()?;
        rx.recv_timeout(Duration::from_secs(5)).ok()
    }

    fn browser_args(port: u16) -> String {
        // Wry passes `--disable-features=...` by default and drops it when we give our own arguments, so it is repeated.
        // --hide-scrollbars: Electron's offscreen window draws no scrollbars, so neither does the snapshot (PC 0.1.60).
        format!("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --proxy-server=http://127.0.0.1:{port} --proxy-bypass-list=<-loopback> --force-webrtc-ip-handling-policy=disable_non_proxied_udp --disable-quic --mute-audio --hide-scrollbars --no-pings --disable-sync --disable-component-update --disable-background-networking")
    }

    fn create_window(app: &AppHandle, label: &str, dir: &std::path::Path, port: u16, shared: &Arc<Shared>) -> Result<(), String> {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let (a, label_s, dir_s, args, sh) = (app.clone(), label.to_owned(), dir.to_path_buf(), browser_args(port), shared.clone());
        on_main(app, move || -> Result<(), String> {
            let (sh_p, sh_d) = (sh.clone(), sh.clone());
            let w = WebviewWindowBuilder::new(&a, &label_s, WebviewUrl::External("about:blank".parse().map_err(|_| "url".to_string())?))
                .title("")
                .visible(false)
                .focused(false)
                .focusable(false)
                .decorations(false)
                .skip_taskbar(true)
                .resizable(false)
                .shadow(false)
                // Off every screen as well as hidden: should Windows ever show it, it must not be a white box on the desktop.
                .position(OFF_SCREEN, OFF_SCREEN)
                .content_protected(true)
                .inner_size(VIEWPORT.0 as f64, VIEWPORT.1 as f64)
                .data_directory(dir_s)
                .additional_browser_args(&args)
                .incognito(true)
                .user_agent(EMBED_FETCH_UA)
                .devtools(false)
                .disable_drag_drop_handler()
                .zoom_hotkeys_enabled(false)
                .on_new_window(move |_, _| {
                    sh_p.popups.fetch_add(1, Ordering::SeqCst);
                    NewWindowResponse::Deny
                })
                .on_download(move |_, ev| {
                    if matches!(ev, DownloadEvent::Requested { .. }) {
                        sh_d.downloads.fetch_add(1, Ordering::SeqCst);
                    }
                    false
                })
                .build()
                .map_err(|e| e.to_string())?;
            let _ = w.set_size(tauri::PhysicalSize::new(VIEWPORT.0, VIEWPORT.1));
            let sh2 = sh.clone();
            w.with_webview(move |wv| unsafe { guard(wv, &sh2) }).map_err(|e| e.to_string())?;
            Ok(())
        })
        .ok_or_else(|| "main thread".to_string())?
    }

    /// The WebView2 side of the lock-down (on the UI thread).
    unsafe fn guard(wv: tauri::webview::PlatformWebview, sh: &Arc<Shared>) {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        use windows::core::{Interface, PWSTR};
        use windows::Win32::Foundation::RECT;
        let controller = wv.controller();
        let Ok(core) = controller.CoreWebView2() else { return };
        // It must still paint although its host window is hidden.
        let _ = controller.SetBounds(RECT { left: 0, top: 0, right: VIEWPORT.0 as i32, bottom: VIEWPORT.1 as i32 });
        let _ = controller.SetIsVisible(true);
        if let Ok(s) = core.Settings() {
            let _ = s.SetIsScriptEnabled(true);
            let _ = s.SetIsWebMessageEnabled(false);
            let _ = s.SetAreDefaultScriptDialogsEnabled(false);
            let _ = s.SetIsStatusBarEnabled(false);
            let _ = s.SetAreDevToolsEnabled(false);
            let _ = s.SetAreDefaultContextMenusEnabled(false);
            let _ = s.SetAreHostObjectsAllowed(false);
            let _ = s.SetIsZoomControlEnabled(false);
            let _ = s.SetIsBuiltInErrorPageEnabled(false);
            if let Ok(s3) = s.cast::<ICoreWebView2Settings3>() {
                let _ = s3.SetAreBrowserAcceleratorKeysEnabled(false);
            }
            if let Ok(s4) = s.cast::<ICoreWebView2Settings4>() {
                let _ = s4.SetIsGeneralAutofillEnabled(false);
                let _ = s4.SetIsPasswordAutosaveEnabled(false);
            }
            if let Ok(s6) = s.cast::<ICoreWebView2Settings6>() {
                let _ = s6.SetIsSwipeNavigationEnabled(false);
            }
        }
        if let Ok(c8) = core.cast::<ICoreWebView2_8>() {
            let _ = c8.SetIsMuted(true);
        }
        let mut token = Default::default();

        // Every navigation: after the first load none; never to a sign-in page, a non-https URL, past 5
        // redirects; a page-initiated navigation never to another site.
        let s1 = sh.clone();
        let _ = core.add_NavigationStarting(
            &webview2_com::NavigationStartingEventHandler::create(Box::new(move |_sender, args| {
                let Some(args) = args else { return Ok(()) };
                let mut uri = PWSTR::null();
                args.Uri(&mut uri)?;
                let uri = webview2_com::take_pwstr(uri);
                let mut redirected = windows::core::BOOL::default();
                let _ = args.IsRedirected(&mut redirected);
                let n = s1.navigations.fetch_add(1, Ordering::SeqCst);
                let block = |why_login: bool| {
                    s1.blocked.fetch_add(1, Ordering::SeqCst);
                    if why_login {
                        s1.status.lock().unwrap().login_seen = true;
                    }
                    args.SetCancel(true)
                };
                if uri == "about:blank" && n == 0 {
                    return Ok(()); // the window's own initial page (counted: the snapshot's URL is then navigation 1)
                }
                if s1.frozen.load(Ordering::SeqCst) {
                    return block(false);
                }
                if is_login_url(&uri) {
                    return block(true);
                }
                if request_decision(&uri, 0, u64::MAX) != Decision::Allow || !uri.starts_with("https:") {
                    return block(false);
                }
                if redirected.as_bool() {
                    if s1.redirects.fetch_add(1, Ordering::SeqCst) + 1 > MAX_REDIRECTS {
                        return block(false);
                    }
                } else if n >= 1 && site_of(&uri) != *s1.site.lock().unwrap() {
                    return block(false);
                }
                Ok(())
            })),
            &mut token,
        );
        let s2 = sh.clone();
        let _ = core.add_NavigationCompleted(
            &webview2_com::NavigationCompletedEventHandler::create(Box::new(move |_sender, args| {
                let Some(args) = args else { return Ok(()) };
                if s2.frozen.load(Ordering::SeqCst) {
                    return Ok(());
                }
                let mut ok = windows::core::BOOL::default();
                args.IsSuccess(&mut ok)?;
                let mut err = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                let _ = args.WebErrorStatus(&mut err);
                let mut code = 0i32;
                if let Ok(a2) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
                    let _ = a2.HttpStatusCode(&mut code);
                }
                let mut st = s2.status.lock().unwrap();
                if ok.as_bool() {
                    st.loaded = true;
                    st.dom_ready = true;
                    if code > 0 {
                        st.http_status = code as u16;
                    }
                } else if err != COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
                    // The window's own cancelled navigations are not a failed page.
                    st.failed = true;
                }
                Ok(())
            })),
            &mut token,
        );
        if let Ok(c2) = core.cast::<ICoreWebView2_2>() {
            let s3 = sh.clone();
            let _ = c2.add_DOMContentLoaded(
                &webview2_com::DOMContentLoadedEventHandler::create(Box::new(move |_sender, _args| {
                    s3.status.lock().unwrap().dom_ready = true;
                    Ok(())
                })),
                &mut token,
            );
        }
        let s4 = sh.clone();
        let _ = core.add_ProcessFailed(
            &webview2_com::ProcessFailedEventHandler::create(Box::new(move |_sender, args| {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                if let Some(args) = args {
                    let _ = args.ProcessFailedKind(&mut kind);
                }
                // Only the page's renderer dying ends the job (a utility process is not the page).
                if kind != COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED {
                    s4.status.lock().unwrap().gone = true;
                }
                Ok(())
            })),
            &mut token,
        );
        // Every permission (camera, microphone, geolocation, notifications, clipboard, sensors, ...) denied.
        let s5 = sh.clone();
        let _ = core.add_PermissionRequested(
            &webview2_com::PermissionRequestedEventHandler::create(Box::new(move |_sender, args| {
                if let Some(args) = args {
                    s5.permissions.fetch_add(1, Ordering::SeqCst);
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                }
                Ok(())
            })),
            &mut token,
        );
        // HTTP auth prompts and client-certificate prompts: cancelled.
        if let Ok(c10) = core.cast::<ICoreWebView2_10>() {
            let _ = c10.add_BasicAuthenticationRequested(
                &webview2_com::BasicAuthenticationRequestedEventHandler::create(Box::new(move |_sender, args| {
                    if let Some(args) = args {
                        args.SetCancel(true)?;
                    }
                    Ok(())
                })),
                &mut token,
            );
        }
        if let Ok(c5) = core.cast::<ICoreWebView2_5>() {
            let _ = c5.add_ClientCertificateRequested(
                &webview2_com::ClientCertificateRequestedEventHandler::create(Box::new(move |_sender, args| {
                    if let Some(args) = args {
                        args.SetCancel(true)?;
                    }
                    Ok(())
                })),
                &mut token,
            );
        }
    }

    /// The window as the timeline sees it.
    struct HiddenPage {
        app: AppHandle,
        label: String,
        shared: Arc<Shared>,
    }

    impl SnapshotPage for HiddenPage {
        fn navigate(&mut self, url: &str) -> Result<(), String> {
            let (label, url) = (self.label.clone(), url.to_owned());
            // The window's own about:blank may or may not have been seen by the handler yet: count from here
            // (the snapshot's URL is navigation 0; anything else page-initiated to another site is refused).
            self.shared.navigations.store(0, Ordering::SeqCst);
            let app = self.app.clone();
            let a2 = app.clone();
            on_main(&app, move || -> Result<(), String> {
                let w = a2.get_webview_window(&label).ok_or("gone")?;
                w.with_webview(move |wv| unsafe {
                    let Ok(core) = wv.controller().CoreWebView2() else { return };
                    let h = windows::core::HSTRING::from(url.as_str());
                    let _ = core.Navigate(&h);
                })
                .map_err(|e| e.to_string())
            })
            .ok_or_else(|| "main thread".to_string())?
        }

        fn status(&self) -> PageStatus {
            *self.shared.status.lock().unwrap()
        }

        fn freeze(&mut self) {
            self.shared.frozen.store(true, Ordering::SeqCst);
        }

        fn run_facts(&mut self, script: &str, timeout: Duration) -> Option<serde_json::Value> {
            let (tx, rx): (_, Receiver<String>) = channel();
            let (label, script) = (self.label.clone(), script.to_owned());
            let a2 = self.app.clone();
            on_main(&self.app, move || {
                let Some(w) = a2.get_webview_window(&label) else { return };
                let _ = w.with_webview(move |wv| unsafe {
                    let Ok(core) = wv.controller().CoreWebView2() else { return };
                    let h = windows::core::HSTRING::from(script.as_str());
                    let _ = core.ExecuteScript(
                        &h,
                        &webview2_com::ExecuteScriptCompletedHandler::create(Box::new(move |_r, json| {
                            let _ = tx.send(json);
                            Ok(())
                        })),
                    );
                });
            })?;
            // ExecuteScript answers with the result as JSON text.
            serde_json::from_str(&rx.recv_timeout(timeout).ok()?).ok()
        }

        fn capture(&mut self, timeout: Duration) -> Option<Bitmap> {
            let (tx, rx): (_, Receiver<Vec<u8>>) = channel();
            let (label, a2) = (self.label.clone(), self.app.clone());
            on_main(&self.app, move || {
                let Some(w) = a2.get_webview_window(&label) else { return };
                let _ = w.with_webview(move |wv| unsafe {
                    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
                    use windows::Win32::System::Com::{IStream, STREAM_SEEK_SET};
                    use windows::Win32::UI::Shell::SHCreateMemStream;
                    let Ok(core) = wv.controller().CoreWebView2() else { return };
                    let Some(stream) = SHCreateMemStream(None) else { return };
                    let s2: IStream = stream.clone();
                    let _ = core.CapturePreview(
                        COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                        &stream,
                        &webview2_com::CapturePreviewCompletedHandler::create(Box::new(move |r| {
                            if r.is_ok() {
                                let mut out = Vec::new();
                                let _ = s2.Seek(0, STREAM_SEEK_SET, None);
                                let mut buf = vec![0u8; 64 * 1024];
                                loop {
                                    let mut read = 0u32;
                                    if s2.Read(buf.as_mut_ptr().cast(), buf.len() as u32, Some(&mut read)).is_err() || read == 0 {
                                        break;
                                    }
                                    out.extend_from_slice(&buf[..read as usize]);
                                    if out.len() > 32 * 1024 * 1024 {
                                        break;
                                    }
                                }
                                let _ = tx.send(out);
                            }
                            Ok(())
                        })),
                    );
                });
            })?;
            decode_png(&rx.recv_timeout(timeout).ok()?)
        }

        fn encode_png(&self, b: &Bitmap) -> Option<Vec<u8>> {
            let mut out = Vec::new();
            let mut enc = png::Encoder::new(&mut out, b.width, b.height);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            let mut w = enc.write_header().ok()?;
            w.write_image_data(&b.pixels).ok()?;
            w.finish().ok()?;
            Some(out)
        }
    }

    /// A PNG of any colour type -> 4 bytes per pixel (RGBA).
    fn decode_png(bytes: &[u8]) -> Option<Bitmap> {
        let mut dec = png::Decoder::new(std::io::Cursor::new(bytes));
        dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
        let mut r = dec.read_info().ok()?;
        let mut buf = vec![0; r.output_buffer_size()?];
        let info = r.next_frame(&mut buf).ok()?;
        let (w, h) = (info.width as usize, info.height as usize);
        if w == 0 || h == 0 || w > 16384 || h > 16384 {
            return None;
        }
        let src = &buf[..info.buffer_size()];
        let mut px = Vec::with_capacity(w * h * 4);
        match info.color_type {
            png::ColorType::Rgba => px.extend_from_slice(src),
            png::ColorType::Rgb => (0..src.len() / 3).for_each(|i| px.extend_from_slice(&[src[i * 3], src[i * 3 + 1], src[i * 3 + 2], 255])),
            png::ColorType::GrayscaleAlpha => (0..src.len() / 2).for_each(|i| px.extend_from_slice(&[src[i * 2], src[i * 2], src[i * 2], src[i * 2 + 1]])),
            png::ColorType::Grayscale => src.iter().for_each(|g| px.extend_from_slice(&[*g, *g, *g, 255])),
            png::ColorType::Indexed => return None,
        }
        (px.len() == w * h * 4).then_some(Bitmap { width: w as u32, height: h as u32, pixels: px })
    }

    /// Destroys the window (UI thread). Safe to call twice.
    fn destroy_window(app: &AppHandle, label: &str) {
        let (a, l) = (app.clone(), label.to_owned());
        let _ = on_main(app, move || {
            if let Some(w) = a.get_webview_window(&l) {
                let _ = w.destroy();
            }
        });
    }

    /// The browser process holds its profile folder for a moment after the window is gone.
    fn remove_dir_later(dir: PathBuf) {
        let _ = std::thread::Builder::new().name("cl-snapshot-clean".into()).spawn(move || {
            for _ in 0..20 {
                if std::fs::remove_dir_all(&dir).is_ok() || !dir.exists() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(500));
            }
        });
    }
}
