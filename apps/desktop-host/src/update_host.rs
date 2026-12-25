//! Auto-update: the host side of Electron's updater (`updater:*` IPC and the
//! `update:state` stream, same `UpdateState` shapes as `electron/updater-state.ts`).
//!
//! The flow:
//! 1. Check 20 s after start, every 4 h, and on "Check for updates".
//! 2. Fetch the chosen channel's `staging.yml` / `latest.yml` and its `.sig` and verify the signature
//!    (`cl_host::update`). The channel is the one picked in Settings, else the build's own.
//!    A manifest that does not verify is `failed{stage:'verify'}`, never used.
//! 3. When the version is newer, download the installer to
//!    `%LOCALAPPDATA%\Cipherline-Next-Updates\`.
//! 4. Check its size and SHA-512 (`ready`).
//! 5. "Restart & install" locks the file against writes, checks size and SHA-512
//!    again and (signed builds) the Authenticode publisher, then starts it with
//!    Tauri's updater flags (`/S /UPDATE /R`: silent, over the old files, relaunch)
//!    and the app quits; the installer closes it if it is still running.
//!
//! Every URL is HTTPS on the feed's own host. Nothing here runs a file that
//! was not checked against the signed manifest just before the launch.

use cl_host::authenticode;
use cl_host::update::{self, Feed, Manifest, CHANNEL_STORE_KEY};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

type Shared = Arc<Mutex<cl_host::bridge::Engine>>;

/// When to check: Electron's update-check-scheduler.ts (src/update_schedule.rs).
static SCHEDULE: Mutex<Option<cl_host::update_schedule::Schedule>> = Mutex::new(None);

fn wall_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// The machine woke up (src/power_host.rs): check once the network has settled.
pub fn note_resume() {
    if let Some(s) = SCHEDULE.lock().unwrap().as_mut() {
        s.note_resume(wall_ms());
    }
}
const MAX_INSTALLER: u64 = 512 * 1024 * 1024;
/// A feed that trickles bytes inside the per-read timeout is still cut off.
const DOWNLOAD_DEADLINE: Duration = Duration::from_secs(3600);

static STATE: Mutex<Option<Value>> = Mutex::new(None);
/// The verified installer, ready to run: what the manifest said, and where it is.
static READY: Mutex<Option<(Manifest, PathBuf)>> = Mutex::new(None);
static BUSY: AtomicBool = AtomicBool::new(false);
/// The saved channel choice (None = the build's own), and a count of changes to it, so a check
/// that was already running for the old channel throws its result away.
static CHOICE: Mutex<Option<String>> = Mutex::new(None);
static SWITCHES: AtomicU64 = AtomicU64::new(0);

fn feed() -> &'static Feed {
    update::feed_for(CHOICE.lock().unwrap().as_deref())
}

fn load_choice(app: &AppHandle) {
    let stored = app.try_state::<Shared>().and_then(|e| e.lock().ok().and_then(|e| e.vault.get(CHANNEL_STORE_KEY).map(str::to_owned)));
    *CHOICE.lock().unwrap() = stored;
}

/// Saves the channel. A change drops anything found or downloaded on the old one and checks again.
pub fn set_channel(app: &AppHandle, engine: &Shared, channel: &str) {
    let before = feed().channel;
    *CHOICE.lock().unwrap() = Some(channel.to_owned());
    if let Err(e) = engine.lock().map_err(|_| "engine poisoned".to_string()).and_then(|mut e| e.vault.set(CHANNEL_STORE_KEY, channel).map_err(|e| e.to_string())) {
        cl_host::hlog!("update: channel saved for this launch only ({e})");
    }
    if feed().channel != before {
        cl_host::hlog!("update: channel is now {}", feed().channel);
        SWITCHES.fetch_add(1, Ordering::SeqCst);
        *READY.lock().unwrap() = None;
        push(app, json!({ "phase": "idle" }));
        spawn_check(app);
    }
}

fn state() -> Value {
    STATE.lock().unwrap().clone().unwrap_or_else(|| json!({ "phase": "idle" }))
}

fn push(app: &AppHandle, s: Value) {
    let phase = s["phase"].as_str().unwrap_or("").to_owned();
    if phase != "downloading" {
        cl_host::hlog!("update: {}", s);
    }
    *STATE.lock().unwrap() = Some(s.clone());
    let _ = app.emit("cl:update-state", s);
}

fn agent() -> ureq::Agent {
    cl_host::net::agent_builder()
        .redirects(0)
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(60))
        .timeout_write(Duration::from_secs(60))
        .build()
}

/// `<feed base><name>`, refusing anything that would leave the feed's folder.
fn feed_url(feed: &Feed, name: &str) -> Result<String, String> {
    let base = url::Url::parse(feed.base_url).map_err(|e| e.to_string())?;
    let u = base.join(name).map_err(|e| e.to_string())?;
    if u.scheme() != "https" || u.host_str() != base.host_str() || !u.path().starts_with(base.path()) {
        return Err("update file outside the feed".into());
    }
    Ok(u.to_string())
}

fn get_text(url: &str, max: u64) -> Result<Vec<u8>, String> {
    let res = agent().get(url).set("Cache-Control", "no-cache").call().map_err(|e| match e {
        ureq::Error::Status(s, _) => format!("HTTP {s}"),
        e => format!("network: {}", e.kind()),
    })?;
    let mut buf = Vec::new();
    res.into_reader().take(max).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

/// The signed manifest, or why not (`verify` = the signature failed).
fn fetch_manifest(feed: &Feed) -> Result<Manifest, (&'static str, String)> {
    let url = |name: &str| feed_url(feed, name).map_err(|e| ("download", e));
    let body = get_text(&url(feed.manifest)?, 64 * 1024).map_err(|e| ("download", e))?;
    let sig = get_text(&url(&format!("{}.sig", feed.manifest))?, 1024).map_err(|e| ("download", e))?;
    if !update::verify_manifest(feed, &body, &String::from_utf8_lossy(&sig)) {
        return Err(("verify", "manifest signature did not verify".into()));
    }
    update::parse_manifest(&String::from_utf8_lossy(&body)).ok_or(("verify", "manifest unreadable".into()))
}

fn download(app: &AppHandle, feed: &Feed, m: &Manifest) -> Result<PathBuf, (&'static str, String)> {
    if m.size > MAX_INSTALLER {
        return Err(("verify", "installer larger than allowed".into()));
    }
    let dir = update::download_dir(std::env::var("LOCALAPPDATA").ok().as_deref()).ok_or(("download", "no LOCALAPPDATA folder".to_string()))?;
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| ("download", e.to_string()))?;
    let dest = dir.join(&m.url);
    let res = agent().get(&feed_url(feed, &m.url).map_err(|e| ("download", e))?).call().map_err(|e| ("download", e.to_string()))?;
    let mut reader = res.into_reader().take(m.size + 1);
    // `create_new`: never writes through something already sitting at that name.
    let mut out = std::fs::OpenOptions::new().write(true).create_new(true).open(&dest).map_err(|e| ("download", e.to_string()))?;
    let (mut done, mut last_pct) = (0u64, -1i64);
    let mut buf = vec![0u8; 256 * 1024];
    let started = Instant::now();
    loop {
        if started.elapsed() > DOWNLOAD_DEADLINE {
            return Err(("download", "download took too long".into()));
        }
        let n = reader.read(&mut buf).map_err(|e| ("download", e.to_string()))?;
        if n == 0 {
            break;
        }
        done += n as u64;
        out.write_all(&buf[..n]).map_err(|e| ("download", e.to_string()))?;
        let pct = (done * 100 / m.size.max(1)).min(100) as i64;
        if pct != last_pct {
            last_pct = pct;
            push(app, json!({ "phase": "downloading", "version": m.version, "percent": pct }));
        }
    }
    out.sync_all().map_err(|e| ("download", e.to_string()))?;
    drop(out);
    // Checked as read back from disk, the same check the launch repeats.
    let checked = std::fs::File::open(&dest).map_err(|e| e.to_string()).and_then(|f| update::verify_installer(f, m.size, &m.sha512));
    if let Err(e) = checked {
        let _ = std::fs::remove_file(&dest);
        return Err(("verify", e));
    }
    Ok(dest)
}

/// One check (and, when newer, the download). None = another check was running;
/// Some(ok) = whether this one reached the feed and finished.
fn check(app: &AppHandle) -> Option<bool> {
    // The feed (updates.cipherline.chat/next/) carries the Windows installer only: a Mac
    // must never download it and offer it as "ready". Idle until there is a macOS feed.
    if !cfg!(windows) {
        cl_host::hlog!("update: no feed for this platform");
        push(app, json!({ "phase": "idle" }));
        return Some(true);
    }
    if BUSY.swap(true, Ordering::SeqCst) {
        return None;
    }
    let current = crate::APP_VERSION;
    let (feed, switches) = (feed(), SWITCHES.load(Ordering::SeqCst));
    let stale = || SWITCHES.load(Ordering::SeqCst) != switches;
    type Fail = (&'static str, String, Option<String>);
    let r = (|| -> Result<(), Fail> {
        let m = fetch_manifest(feed).map_err(|(s, e)| (s, e, None))?;
        if stale() {
            return Ok(());
        }
        if !update::is_newer(&m.version, current) {
            cl_host::hlog!("update: up to date ({current}; feed has {})", m.version);
            if state()["phase"].as_str() != Some("ready") {
                push(app, json!({ "phase": "idle" }));
            }
            return Ok(());
        }
        if READY.lock().unwrap().as_ref().is_some_and(|(r, p)| *r == m && p.exists()) {
            push(app, json!({ "phase": "ready", "version": m.version }));
            return Ok(());
        }
        push(app, json!({ "phase": "available", "version": m.version }));
        // The download replaces the folder an older "ready" installer sits in.
        *READY.lock().unwrap() = None;
        let path = download(app, feed, &m).map_err(|(s, e)| (s, e, Some(m.version.clone())))?;
        if stale() {
            return Ok(());
        }
        let version = m.version.clone();
        *READY.lock().unwrap() = Some((m, path));
        push(app, json!({ "phase": "ready", "version": version }));
        Ok(())
    })();
    let ok = r.is_ok();
    if let Err((stage, why, version)) = r {
        cl_host::hlog!("update: check failed at {stage}: {why}");
        // A feed that cannot be read stays quiet (logged); a failed download or a
        // bad installer for a known version is shown in the app, with Retry.
        if let Some(v) = version.filter(|_| !stale()) {
            push(app, json!({ "phase": "failed", "version": v, "stage": stage }));
        }
    }
    BUSY.store(false, Ordering::SeqCst);
    // The channel changed while this ran (the new check found us busy): run it now.
    if stale() {
        push(app, json!({ "phase": "idle" }));
        return check(app);
    }
    Some(ok)
}

/// "Check now" / Retry: always runs, and counts as the latest attempt.
fn spawn_check(app: &AppHandle) {
    let app = app.clone();
    std::thread::Builder::new().name("cl-update".into()).spawn(move || {
        if let Some(s) = SCHEDULE.lock().unwrap().as_mut() {
            s.manual(wall_ms());
        }
        if let Some(ok) = check(&app) {
            if let Some(s) = SCHEDULE.lock().unwrap().as_mut() {
                s.done(ok);
            }
        }
    })
    .ok();
}

pub fn spawn(app: AppHandle) {
    use cl_host::update_schedule::{Schedule, STARTUP_DELAY_MS, TICK_MS};
    load_choice(&app);
    *SCHEDULE.lock().unwrap() = Some(Schedule::new(wall_ms()));
    std::thread::Builder::new()
        .name("cl-update-timer".into())
        .spawn(move || {
            std::thread::sleep(Duration::from_millis(STARTUP_DELAY_MS));
            loop {
                // An update already downloaded is not re-announced (Electron's canCheck 'update-ready').
                let blocked = BUSY.load(Ordering::SeqCst) || state()["phase"].as_str() == Some("ready");
                let due = SCHEDULE.lock().unwrap().as_mut().and_then(|s| s.tick(wall_ms(), blocked));
                if let Some(reason) = due {
                    let outcome = check(&app);
                    cl_host::hlog!("update: check reason={} result={}", reason.as_str(), match outcome { Some(true) => "ok", Some(false) => "error", None => "skipped-in-flight" });
                    if let Some(ok) = outcome {
                        if let Some(s) = SCHEDULE.lock().unwrap().as_mut() {
                            s.done(ok);
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(TICK_MS));
            }
        })
        .ok();
}

/// Checks the installer and starts it. The error carries the failed stage: `verify`
/// means the file is not the one the signed manifest and publisher vouch for.
fn run_installer(m: &Manifest, installer: &std::path::Path) -> Result<(), (&'static str, String)> {
    // Held until the process has started: no write, rename or delete in between.
    let (mut file, path) = authenticode::open_locked(installer).map_err(|e| ("install", format!("could not lock the installer: {e}")))?;
    update::verify_installer(&mut file, m.size, &m.sha512).map_err(|e| ("verify", e))?;
    authenticode::require(&path, &file).map_err(|e| ("verify", e))?;
    let started = start_installer(&path).map_err(|e| ("install", e));
    drop(file);
    started
}

#[cfg(windows)]
fn start_installer(installer: &std::path::Path) -> Result<(), String> {
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    // What Tauri's own updater does: start the verified installer directly with
    // `/S /UPDATE /R`, then quit. Silent, the installer closes a still-running app
    // itself (Restart Manager, `CheckIfAppIsRunning`); /UPDATE installs over the old
    // files without running the old uninstaller first (plain /S did, and aborted with
    // the app deleted: 0.1.22 -> 0.1.23); /R relaunches as the normal user.
    // No script helper: an unsigned app that writes a hidden `-ExecutionPolicy Bypass`
    // PowerShell script to %TEMP% and runs an installer from it is what Defender
    // quarantines as malware (it removed 0.1.28 on the PC).
    let r = unsafe {
        ShellExecuteW(
            None,
            windows::core::w!("open"),
            &windows::core::HSTRING::from(installer.as_os_str()),
            windows::core::w!("/S /UPDATE /R"),
            None,
            SW_SHOWNORMAL,
        )
    };
    if r.0 as isize > 32 {
        cl_host::hlog!("update: installer started");
        Ok(())
    } else {
        Err(format!("could not start the installer (ShellExecute {})", r.0 as isize))
    }
}

#[cfg(not(windows))]
fn start_installer(_installer: &std::path::Path) -> Result<(), String> {
    Err("installing updates is Windows-only in this build".into())
}

pub fn action(app: &AppHandle, engine: &Shared, action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    Some(match action {
        "updaterGetState" => Ok(state()),
        "updaterCheckNow" | "updaterRetry" => {
            if action == "updaterRetry" {
                *READY.lock().unwrap() = None;
            }
            spawn_check(app);
            Ok(json!(true))
        }
        "updaterGetChannel" => Ok(json!(feed().channel)),
        // Electron's `updater:set-channel`: Stable is never gated; Staging needs the password and a native yes.
        "updaterSetChannel" => {
            let channel = if args.first().and_then(Value::as_str) == Some("staging") { "staging" } else { "latest" };
            if channel == "staging" {
                if !crate::staging_host::unlocked(engine) {
                    return Some(Err("STAGING_LOCKED".into()));
                }
                if feed().channel != "staging" && !cfg!(debug_assertions) {
                    let detail = cl_host::host_i18n::tr("Staging builds are published automatically and are not release-tested. Cipherline will download and install them on this computer from now on, until you switch back to Stable.\n\nOnly do this if you were asked to test a pre-release build.");
                    if !matches!(crate::confirm(app, &cl_host::host_i18n::tr("Switch Cipherline to Staging builds?"), &detail, &cl_host::host_i18n::tr("Switch to Staging")), Ok(true)) {
                        return Some(Ok(json!(feed().channel)));
                    }
                }
            }
            set_channel(app, engine, channel);
            Ok(json!(channel))
        }
        "updaterQuitAndInstall" => {
            let Some((m, path)) = READY.lock().unwrap().clone() else { return Some(Err("no update is ready".into())) };
            cl_host::hlog!("update: installing {}", m.version);
            if let Err((stage, e)) = run_installer(&m, &path) {
                cl_host::hlog!("update: not installed, failed at {stage}: {e}");
                if stage == "verify" {
                    *READY.lock().unwrap() = None;
                    let _ = std::fs::remove_file(&path);
                }
                push(app, json!({ "phase": "failed", "version": m.version, "stage": stage }));
                return Some(Err(e));
            }
            crate::begin_quit();
            app.exit(0);
            Ok(Value::Null)
        }
        _ => return None,
    })
}
