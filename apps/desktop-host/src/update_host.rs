//! Auto-update: the host side of Electron's updater (`updater:*` IPC and the
//! `update:state` stream, same `UpdateState` shapes as `electron/updater-state.ts`).
//!
//! The flow:
//! 1. Check 20 s after start, every 4 h, and on "Check for updates".
//! 2. Fetch `<feed>/staging.yml` and its `.sig` and verify the signature (`cl_host::update`).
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
use cl_host::update::{self, Manifest, FEED};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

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
fn feed_url(name: &str) -> Result<String, String> {
    let base = url::Url::parse(FEED.base_url).map_err(|e| e.to_string())?;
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
fn fetch_manifest() -> Result<Manifest, (&'static str, String)> {
    let body = get_text(&feed_url(FEED.manifest).map_err(|e| ("download", e))?, 64 * 1024).map_err(|e| ("download", e))?;
    let sig = get_text(&feed_url(&format!("{}.sig", FEED.manifest)).map_err(|e| ("download", e))?, 1024).map_err(|e| ("download", e))?;
    if !update::verify_manifest(&FEED, &body, &String::from_utf8_lossy(&sig)) {
        return Err(("verify", "manifest signature did not verify".into()));
    }
    update::parse_manifest(&String::from_utf8_lossy(&body)).ok_or(("verify", "manifest unreadable".into()))
}

fn download(app: &AppHandle, m: &Manifest) -> Result<PathBuf, (&'static str, String)> {
    if m.size > MAX_INSTALLER {
        return Err(("verify", "installer larger than allowed".into()));
    }
    let dir = update::download_dir(std::env::var("LOCALAPPDATA").ok().as_deref()).ok_or(("download", "no LOCALAPPDATA folder".to_string()))?;
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| ("download", e.to_string()))?;
    let dest = dir.join(&m.url);
    let res = agent().get(&feed_url(&m.url).map_err(|e| ("download", e))?).call().map_err(|e| ("download", e.to_string()))?;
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
    type Fail = (&'static str, String, Option<String>);
    let r = (|| -> Result<(), Fail> {
        let m = fetch_manifest().map_err(|(s, e)| (s, e, None))?;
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
        let path = download(app, &m).map_err(|(s, e)| (s, e, Some(m.version.clone())))?;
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
        if let Some(v) = version {
            push(app, json!({ "phase": "failed", "version": v, "stage": stage }));
        }
    }
    BUSY.store(false, Ordering::SeqCst);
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

pub fn action(app: &AppHandle, action: &str, _args: &[Value]) -> Option<Result<Value, String>> {
    Some(match action {
        "updaterGetState" => Ok(state()),
        "updaterCheckNow" | "updaterRetry" => {
            if action == "updaterRetry" {
                *READY.lock().unwrap() = None;
            }
            spawn_check(app);
            Ok(json!(true))
        }
        "updaterGetChannel" | "updaterSetChannel" => Ok(json!(FEED.channel)),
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
