//! Shell glue for the Electron → Next hand-over (see `cl_host::handover`).
//!
//! * At boot, before the vault opens: adopt Electron's export into a fresh profile.
//! * `handoverTake` gives the page its `kv_enc` rows once, before it hydrates.
//! * `handoverDone(ok)`: on success the rows are deleted, `cipherline://` becomes
//!   Next's, and Electron is uninstalled silently (only the uninstaller in its own
//!   `%LOCALAPPDATA%\Programs\` folder, and in signed builds only when signed by
//!   Cipherline LLC). Its `%APPDATA%\Cipherline` profile is kept
//!   (electron-builder's `deleteAppDataOnUninstall: false`), so it remains the rollback.

use cl_host::handover::{self, Plan};
use cl_host::{authenticode, hlog, keystore};
use serde_json::{json, Value};
use std::path::Path;

pub const ELECTRON_PROFILE_DIR: &str = "Cipherline";

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Runs before `load_or_create_poc_key`, so an adopted key is what that then loads.
pub fn adopt_at_boot(profile: &Path) {
    // Electron writes its export into its userData: the chosen folder when the user moved its data.
    let electron = cl_host::storage_location::electron_profile_dir(&keystore::roaming_dir(ELECTRON_PROFILE_DIR), crate::storage_host::BOOT_CHECK_TIMEOUT);
    let export = std::fs::read(electron.join(handover::EXPORT_FILE)).ok();
    let failed = |why: String| failed_adopt(&electron, &why);
    match handover::plan(profile.join("store.key").exists(), export.as_deref(), now_ms()) {
        Plan::Skip("no_export") => {}
        Plan::Skip(r @ "next_profile_in_use") => hlog!("handover: skipped ({r})"),
        // An export is there but cannot be used: same as a failed adopt.
        Plan::Skip(r) => failed(format!("export unusable: {r}")),
        Plan::Adopt(ex) => {
            let r = keystore::resolve_electron_profile(&electron);
            let Some(key) = r.key else {
                return failed(format!("Electron's key could not be opened ({})", r.form));
            };
            match handover::adopt(&ex, &electron, profile, &key, now_ms(), |k| keystore::store_poc_key(profile, k)) {
                Ok(a) => {
                    hlog!(
                        "handover: adopted Electron profile ({} vault entries, {} page rows, {} files / {} bytes copied, {} files failed)",
                        a.vault_entries, a.rows, a.files.files, a.files.bytes, a.files.failed
                    );
                    carry_start_with_windows();
                }
                Err(e) => failed(e),
            }
        }
    }
}

/// An export Next could not adopt. Next's profile is left fresh (no `store.key` is written
/// here), the export is marked failed, and when Electron is still installed it is started
/// again and Next quits: the user goes on with their data in Electron, whose updater tries
/// the hand-over again later. Without Electron, Next opens on a fresh profile.
fn failed_adopt(electron: &Path, why: &str) {
    handover::mark_export_failed(electron, now_ms());
    match handover::on_failure(relaunch_electron()) {
        handover::OnFailure::BackToElectron => {
            hlog!("handover: not adopted ({why}); Electron started again, Next quits");
            std::process::exit(0);
        }
        handover::OnFailure::StartFresh => hlog!("handover: not adopted ({why}); starting fresh"),
    }
}

/// Starts Electron's exe from its own install folder (signature-checked in signed builds).
/// True once it is running.
#[cfg(windows)]
fn relaunch_electron() -> bool {
    let Ok(local) = std::env::var("LOCALAPPDATA") else { return false };
    let base = local.trim_end_matches(['\\', '/']);
    for d in handover::ELECTRON_INSTALL_DIRS {
        let exe = std::path::PathBuf::from(format!(r"{base}\Programs\{d}\Cipherline.exe"));
        if !exe.is_file() { continue; }
        let Ok((guard, exe)) = authenticode::open_locked(&exe) else { continue };
        if !handover::is_electron_exe_path(&exe.to_string_lossy(), &local) { continue; }
        if let Err(e) = authenticode::require(&exe, &guard) {
            hlog!("handover: Electron refused: {e}");
            continue;
        }
        let ok = std::process::Command::new(&exe).spawn().is_ok();
        drop(guard);
        if ok { return true; }
    }
    false
}

#[cfg(not(windows))]
fn relaunch_electron() -> bool {
    false
}

/// Electron's "Start with Windows" becomes Next's: on when any of Electron's own Run values
/// is on (Electron's default for a fresh install is on). Electron's values are removed after
/// its uninstall (`uninstall_electron_later`), since they then point at a deleted exe.
#[cfg(windows)]
fn carry_start_with_windows() {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let (names, on) = handover::electron_autostart(&run_values(RUN_KEY), &disabled_run_values(), &local);
    if names.is_empty() {
        hlog!("handover: Electron had no Start with Windows entry");
        return;
    }
    if on {
        let exe = std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default();
        match cl_host::winnative::set_start_with_windows(true, &exe) {
            Ok(()) => hlog!("handover: Start with Windows carried over (on)"),
            Err(e) => hlog!("handover: could not carry Start with Windows: {e}"),
        }
    } else {
        hlog!("handover: Electron's Start with Windows was off; Next's stays off");
    }
}

#[cfg(not(windows))]
fn carry_start_with_windows() {}

pub fn action(profile: &Path, action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    Some(match action {
        "handoverTake" => Ok(handover::take_pending(profile)),
        "handoverDone" => {
            let ok = args.first().and_then(Value::as_bool).unwrap_or(false);
            // Only a profile that actually adopted may uninstall anything.
            if handover::state(profile).as_deref() != Some("pending") && handover::state(profile).as_deref() != Some("restore_failed") {
                return Some(Ok(json!({ "state": handover::state(profile) })));
            }
            let s = handover::finish(profile, ok, now_ms());
            hlog!("handover: page restore {}", s);
            if ok {
                crate::deeplink_host::register_if_allowed(profile);
                // Restored from a folder after a reinstall: a classic install, if any, is the person's own business.
                if !profile.join(cl_host::restore::RESTORED_FILE).exists() {
                    uninstall_electron_later(profile.to_path_buf());
                }
            }
            Ok(json!({ "state": s }))
        }
        _ => return None,
    })
}

#[cfg(windows)]
fn uninstall_electron_later(profile: std::path::PathBuf) {
    std::thread::spawn(move || {
        // Electron quit before Next started; give its uninstaller a settled system.
        std::thread::sleep(std::time::Duration::from_secs(10));
        let entries = uninstall_entries();
        let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
        let Some(exe) = handover::pick_electron_uninstaller(&entries, &local) else {
            hlog!("handover: no Electron uninstaller in its install folder (already removed?)");
            return;
        };
        // Locked from the signature check until the process has started.
        let (guard, exe) = match authenticode::open_locked(&exe) {
            Ok(x) => x,
            Err(e) => {
                hlog!("handover: Electron uninstaller could not be opened: {e}");
                return;
            }
        };
        // A link or junction must not lead the checked path out of the folder.
        if !handover::is_electron_uninstall_path(&exe.to_string_lossy(), &local) {
            hlog!("handover: Electron uninstaller resolves outside its install folder; not run");
            return;
        }
        if let Err(e) = authenticode::require(&exe, &guard) {
            hlog!("handover: Electron uninstaller refused: {e}");
            return;
        }
        // Electron's uninstaller deletes `Cipherline.lnk` on the Desktop and in the
        // Start menu by NAME, which can be ours once Next is called Cipherline.
        // Keep a byte copy of every shortcut that points at this exe (with the
        // installer's AppUserModelID inside), and put back whatever goes missing.
        let ours = own_shortcuts();
        // electron-builder's per-user NSIS: /S = silent, /currentuser = the per-user install.
        let child = std::process::Command::new(&exe).args(["/S", "/currentuser"]).spawn();
        // Released once it is running: the uninstaller deletes its own file.
        drop(guard);
        match child.and_then(|mut c| c.wait()) {
            Ok(s) => hlog!("handover: Electron uninstall finished ({s})"),
            Err(e) => hlog!("handover: Electron uninstall failed to start: {e}"),
        }
        // NSIS uninstallers copy themselves to %TEMP% and exit at once, so `wait()` above returns BEFORE the
        // shortcuts are deleted (found 2026-12-21: a second tester lost every shortcut even with the restore
        // below). Wait until Electron's uninstall entry is gone (up to 3 min), then a little longer.
        for _ in 0..36 {
            let still = handover::pick_electron_uninstaller(&uninstall_entries(), &std::env::var("LOCALAPPDATA").unwrap_or_default()).is_some();
            if !still {
                break;
            }
            std::thread::sleep(std::time::Duration::from_secs(5));
        }
        std::thread::sleep(std::time::Duration::from_secs(8));
        // Electron's Run values now start a deleted exe (Next's own is separate: `CipherlineNext`).
        let local_now = std::env::var("LOCALAPPDATA").unwrap_or_default();
        for name in handover::electron_autostart(&run_values(RUN_KEY), &[], &local_now).0 {
            delete_run_value(&name);
            hlog!("handover: removed Electron's Start with Windows entry");
        }
        // Its uninstaller may remove the cipherline:// class it registered; claim it again.
        crate::deeplink_host::register_if_allowed(&profile);
        for (path, bytes) in ours {
            if !path.exists() {
                match std::fs::write(&path, bytes) {
                    Ok(()) => hlog!("handover: restored shortcut {}", path.display()),
                    Err(e) => hlog!("handover: could not restore shortcut {}: {e}", path.display()),
                }
            }
        }
        // Whatever the uninstaller took that was not captured above: make sure at least one entry exists.
        ensure_start_menu_shortcut(&profile);
    });
}

#[cfg(not(windows))]
fn uninstall_electron_later(_profile: std::path::PathBuf) {}

/// Whether the Electron app is installed for this user (`handover::electron_installed`).
#[cfg(windows)]
pub fn electron_installed() -> bool {
    let local = std::env::var("LOCALAPPDATA").ok();
    handover::electron_installed(&uninstall_entries(), local.as_deref(), |p| Path::new(p).is_file())
}

#[cfg(not(windows))]
pub fn electron_installed() -> bool {
    false
}

/// Self-heal for a missing Start menu entry. Electron's uninstaller deletes `Cipherline.lnk` on the Desktop
/// and in the Start menu by NAME, and Next uses the same name, so a hand-over could leave the app with no
/// shortcut at all (found 2026-12-21 on the owner's PC: closed the app, nothing to reopen it with). Once per
/// app version (a marker is written only after one is created), when NO shortcut anywhere on the Desktop or in the Start menu points at this exe, write
/// `Cipherline.lnk` into the Start menu. A shortcut that exists, or one made since, is never touched.
#[cfg(windows)]
pub fn ensure_start_menu_shortcut(profile: &Path) {
    let profile = profile.to_path_buf();
    std::thread::spawn(move || {
        let marker = profile.join(format!("shortcut-heal-{}", crate::APP_VERSION));
        if marker.exists() {
            return;
        }
        if !own_shortcuts().is_empty() {
            return;
        }
        match create_start_menu_shortcut() {
            Ok(p) => {
                hlog!("shortcut: no Cipherline shortcut existed; created {}", p.display());
                let _ = std::fs::write(&marker, b"created");
            }
            Err(e) => hlog!("shortcut: could not create the Start menu entry: {e}"),
        }
    });
}

#[cfg(windows)]
fn create_start_menu_shortcut() -> Result<std::path::PathBuf, String> {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::System::Com::*;
    use windows::Win32::UI::Shell::*;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().ok_or("no exe folder")?.to_path_buf();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let programs = SHGetKnownFolderPath(&FOLDERID_Programs, KNOWN_FOLDER_FLAG(0), None).map_err(|e| e.to_string())?;
        let root = std::path::PathBuf::from(programs.to_string().unwrap_or_default());
        CoTaskMemFree(Some(programs.0 as *const _));
        if root.as_os_str().is_empty() {
            return Err("no Start menu folder".into());
        }
        let lnk = root.join("Cipherline.lnk");
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).map_err(|e| e.to_string())?;
        link.SetPath(&HSTRING::from(exe.as_os_str())).map_err(|e| e.to_string())?;
        link.SetWorkingDirectory(&HSTRING::from(dir.as_os_str())).map_err(|e| e.to_string())?;
        link.SetDescription(&HSTRING::from("Cipherline")).map_err(|e| e.to_string())?;
        let file = link.cast::<IPersistFile>().map_err(|e| e.to_string())?;
        file.Save(&HSTRING::from(lnk.as_os_str()), true).map_err(|e| e.to_string())?;
        Ok(lnk)
    }
}

#[cfg(not(windows))]
pub fn ensure_start_menu_shortcut(_profile: &Path) {}

/// Every `.lnk` on the Desktop and in the Start menu (one folder deep) whose
/// target is this exe, as `(path, bytes)`.
#[cfg(windows)]
fn own_shortcuts() -> Vec<(std::path::PathBuf, Vec<u8>)> {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::System::Com::*;
    use windows::Win32::UI::Shell::*;
    let Ok(exe) = std::env::current_exe() else { return Vec::new() };
    let exe = exe.to_string_lossy().to_lowercase();
    let mut out = Vec::new();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let folder = |id: &windows::core::GUID| SHGetKnownFolderPath(id, KNOWN_FOLDER_FLAG(0), None).ok().map(|p| {
            let s = p.to_string().unwrap_or_default();
            CoTaskMemFree(Some(p.0 as *const _));
            std::path::PathBuf::from(s)
        });
        let mut lnks = Vec::new();
        for root in [folder(&FOLDERID_Desktop), folder(&FOLDERID_Programs)].into_iter().flatten() {
            let Ok(rd) = std::fs::read_dir(&root) else { continue };
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() {
                    if let Ok(sub) = std::fs::read_dir(&p) { lnks.extend(sub.flatten().map(|e| e.path())); }
                } else {
                    lnks.push(p);
                }
            }
        }
        for p in lnks.into_iter().filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk"))) {
            let Ok(link) = CoCreateInstance::<_, IShellLinkW>(&ShellLink, None, CLSCTX_INPROC_SERVER) else { continue };
            let Ok(file) = link.cast::<IPersistFile>() else { continue };
            if file.Load(&HSTRING::from(p.as_os_str()), STGM_READ).is_err() { continue; }
            let mut buf = [0u16; 1024];
            if link.GetPath(&mut buf, std::ptr::null_mut(), 0).is_err() { continue; }
            let n = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
            if String::from_utf16_lossy(&buf[..n]).to_lowercase() == exe {
                if let Ok(bytes) = std::fs::read(&p) { out.push((p, bytes)); }
            }
        }
    }
    out
}

#[cfg(windows)]
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
const STARTUP_APPROVED_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

/// Every value of HKCU `<sub>` as `(name, data, type)`: the data as
/// raw bytes; with the value type.
#[cfg(windows)]
fn reg_values(sub: &str) -> Vec<(String, Vec<u8>, u32)> {
    use windows::core::{HSTRING, PWSTR};
    use windows::Win32::System::Registry::*;
    let mut out = Vec::new();
    unsafe {
        let mut key = HKEY::default();
        if RegOpenKeyExW(HKEY_CURRENT_USER, &HSTRING::from(sub), Some(0), KEY_READ, &mut key).is_err() {
            return out;
        }
        for i in 0..1024u32 {
            let mut name = [0u16; 512];
            let mut name_len = name.len() as u32;
            let mut ty = 0u32;
            let mut data = vec![0u8; 4096];
            let mut data_len = data.len() as u32;
            let r = RegEnumValueW(key, i, Some(PWSTR(name.as_mut_ptr())), &mut name_len, None, Some(&mut ty), Some(data.as_mut_ptr()), Some(&mut data_len));
            if r == windows::Win32::Foundation::ERROR_NO_MORE_ITEMS { break; }
            if r.is_err() { continue; }
            data.truncate(data_len as usize);
            out.push((String::from_utf16_lossy(&name[..name_len as usize]), data, ty));
        }
        let _ = RegCloseKey(key);
    }
    out
}

/// HKCU `Run` as `(name, command)` (REG_SZ / REG_EXPAND_SZ values only).
#[cfg(windows)]
fn run_values(sub: &str) -> Vec<(String, String)> {
    use windows::Win32::System::Registry::{REG_EXPAND_SZ, REG_SZ};
    reg_values(sub).into_iter()
        .filter(|(_, _, ty)| *ty == REG_SZ.0 || *ty == REG_EXPAND_SZ.0)
        .map(|(n, d, _)| {
            let w: Vec<u16> = d.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).take_while(|c| *c != 0).collect();
            (n, String::from_utf16_lossy(&w))
        })
        .collect()
}

/// Run value names switched off in Task Manager / Settings → Startup.
#[cfg(windows)]
fn disabled_run_values() -> Vec<String> {
    reg_values(STARTUP_APPROVED_KEY).into_iter()
        .filter(|(_, d, _)| d.first().is_some_and(|b| b & 1 == 1))
        .map(|(n, _, _)| n)
        .collect()
}

#[cfg(windows)]
fn delete_run_value(name: &str) {
    use windows::core::HSTRING;
    use windows::Win32::System::Registry::*;
    unsafe {
        let mut key = HKEY::default();
        if RegOpenKeyExW(HKEY_CURRENT_USER, &HSTRING::from(RUN_KEY), Some(0), KEY_SET_VALUE, &mut key).is_ok() {
            let _ = RegDeleteValueW(key, &HSTRING::from(name));
            let _ = RegCloseKey(key);
        }
    }
}

/// HKCU `…\CurrentVersion\Uninstall\*` as `(DisplayName, UninstallString)`.
#[cfg(windows)]
fn uninstall_entries() -> Vec<(String, String)> {
    use windows::core::HSTRING;
    use windows::Win32::System::Registry::*;
    const ROOT: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";
    let read = |sub: &str, name: &str| -> Option<String> {
        let mut buf = vec![0u16; 2048];
        let mut size = (buf.len() * 2) as u32;
        unsafe {
            RegGetValueW(HKEY_CURRENT_USER, &HSTRING::from(format!(r"{ROOT}\{sub}")), &HSTRING::from(name), RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr() as *mut _), Some(&mut size)).ok().ok()?;
        }
        let n = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
        Some(String::from_utf16_lossy(&buf[..n]))
    };
    let mut out = Vec::new();
    unsafe {
        let mut key = HKEY::default();
        if RegOpenKeyExW(HKEY_CURRENT_USER, &HSTRING::from(ROOT), Some(0), KEY_READ, &mut key).is_err() {
            return out;
        }
        for i in 0..4096u32 {
            let mut name = [0u16; 256];
            let mut len = name.len() as u32;
            if RegEnumKeyExW(key, i, Some(windows::core::PWSTR(name.as_mut_ptr())), &mut len, None, Some(windows::core::PWSTR::null()), None, None).is_err() {
                break;
            }
            let sub = String::from_utf16_lossy(&name[..len as usize]);
            if let (Some(d), Some(u)) = (read(&sub, "DisplayName"), read(&sub, "UninstallString")) {
                out.push((d, u));
            }
        }
        let _ = RegCloseKey(key);
    }
    out
}
