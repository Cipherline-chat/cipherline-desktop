//! `getCurrentGameArt` — game-art.ts's resolver on Windows: the detected
//! game's own executable icon (128 px PNG data URL), the launcher folder it
//! lives under, and its Steam app id. The executable's path never leaves this
//! module. Answers are remembered per game; one without a picture is asked
//! again after 10 minutes (a launcher may not have been readable yet).

use cl_host::game::DetectedGame;
use cl_host::game_art;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

static CURRENT: Mutex<Option<(DetectedGame, Option<u32>)>> = Mutex::new(None);
static CACHE: Mutex<Option<HashMap<String, (Instant, Value)>>> = Mutex::new(None);
const RETRY: Duration = Duration::from_secs(600);

pub fn set_current(game: Option<DetectedGame>, steam_appid: Option<u32>) {
    *CURRENT.lock().unwrap() = game.map(|g| (g, steam_appid));
}

pub fn current_art() -> Value {
    let Some((g, appid)) = CURRENT.lock().unwrap().clone() else { return Value::Null };
    let key = format!("{}\n{}", g.process_name, g.name);
    if let Some((at, v)) = CACHE.lock().unwrap().get_or_insert_with(HashMap::new).get(&key) {
        if !v["icon"].is_null() || at.elapsed() < RETRY {
            return v.clone();
        }
    }
    let v = resolve(&g, appid);
    let mut c = CACHE.lock().unwrap();
    let m = c.get_or_insert_with(HashMap::new);
    if m.len() >= 32 {
        m.clear();
    }
    m.insert(key, (Instant::now(), v.clone()));
    v
}

fn resolve(g: &DetectedGame, appid: Option<u32>) -> Value {
    let mut store: Option<&'static str> = appid.map(|_| "steam");
    let mut icon: Option<String> = None;
    #[cfg(windows)]
    {
        // Minecraft Java has no executable of its own (the process is java).
        let exe = if g.process_name == "java" || !game_art::is_safe_process_name(&g.process_name) { None } else { imp::exe_path(&g.process_name) };
        if let Some(p) = exe.as_deref() {
            store = game_art::classify_store(p).or(store);
            icon = imp::icon_data_url(p);
        }
        if icon.is_none() && g.name == "Minecraft" {
            let env = |k: &str| std::env::var(k).ok();
            for c in game_art::minecraft_launcher_candidates(env("ProgramFiles(x86)").as_deref(), env("ProgramFiles").as_deref(), env("LOCALAPPDATA").as_deref()) {
                if std::path::Path::new(&c).is_file() {
                    icon = imp::icon_data_url(&c);
                    if icon.is_some() {
                        break;
                    }
                }
            }
        }
    }
    cl_host::hlog!("game art: store {:?}, icon {}, appId {}", store, icon.is_some(), appid.is_some());
    json!({ "name": g.name, "icon": icon, "store": store, "appId": appid })
}

#[cfg(windows)]
mod imp {
    use super::game_art;
    use base64::Engine;
    use windows::core::{HSTRING, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, SIZE};
    use windows::Win32::Graphics::Gdi::*;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::System::Diagnostics::ToolHelp::*;
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_ICONONLY};

    /// The full path of a running `<process_name>.exe` (first one that answers).
    pub fn exe_path(process_name: &str) -> Option<String> {
        let want = format!("{}.exe", process_name.to_lowercase());
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
            let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            let mut found = None;
            if Process32FirstW(snap, &mut e).is_ok() {
                loop {
                    let len = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
                    if String::from_utf16_lossy(&e.szExeFile[..len]).to_lowercase() == want {
                        if let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, e.th32ProcessID) {
                            let mut buf = [0u16; 1024];
                            let mut n = buf.len() as u32;
                            let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut n).is_ok();
                            let _ = CloseHandle(h);
                            if ok {
                                found = game_art::read_exe_path(&String::from_utf16_lossy(&buf[..n as usize]));
                                if found.is_some() {
                                    break;
                                }
                            }
                        }
                    }
                    if Process32NextW(snap, &mut e).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
            found
        }
    }

    /// The file's shell icon at up to 128 px as a PNG data URL (bounded).
    pub fn icon_data_url(path: &str) -> Option<String> {
        let path = path.to_string();
        // Shell items want an STA: do it on a thread of our own.
        std::thread::spawn(move || unsafe {
            let co = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
            let r = (|| {
                let f: IShellItemImageFactory = SHCreateItemFromParsingName(&HSTRING::from(path.as_str()), None).ok()?;
                let px = game_art::ICON_PX as i32;
                let hbm = f.GetImage(SIZE { cx: px, cy: px }, SIIGBF_ICONONLY).ok()?;
                let out = bitmap_png(hbm);
                let _ = DeleteObject(hbm.into());
                out
            })();
            if co {
                CoUninitialize();
            }
            r
        })
        .join()
        .ok()
        .flatten()
        .map(|png| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png)))
        .filter(|u| u.len() <= game_art::ICON_MAX_CHARS)
    }

    /// A 32-bpp (premultiplied) HBITMAP → straight-alpha RGBA PNG.
    unsafe fn bitmap_png(hbm: HBITMAP) -> Option<Vec<u8>> {
        let mut bm = BITMAP::default();
        if GetObjectW(hbm.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _)) == 0 {
            return None;
        }
        let (w, h) = (bm.bmWidth, bm.bmHeight.abs());
        if w <= 0 || h <= 0 || w > 512 || h > 512 {
            return None;
        }
        let mut bi = BITMAPINFO { bmiHeader: BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB.0, ..Default::default() }, ..Default::default() };
        let mut buf = vec![0u8; (w * h * 4) as usize];
        let dc = GetDC(None);
        let lines = GetDIBits(dc, hbm, 0, h as u32, Some(buf.as_mut_ptr() as *mut _), &mut bi, DIB_RGB_COLORS);
        ReleaseDC(None, dc);
        if lines == 0 {
            return None;
        }
        let any_alpha = buf.as_chunks::<4>().0.iter().any(|p| p[3] != 0);
        for p in buf.as_chunks_mut::<4>().0 {
            let (b, g, r, a) = (p[0], p[1], p[2], if any_alpha { p[3] } else { 255 });
            let un = |c: u8| if a == 0 { 0 } else { ((c as u32 * 255 + a as u32 / 2) / a as u32).min(255) as u8 };
            p.copy_from_slice(&[un(r), un(g), un(b), a]);
        }
        if buf.as_chunks::<4>().0.iter().all(|p| p[3] == 0) {
            return None;
        }
        let mut png = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut png, w as u32, h as u32);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            let mut wr = enc.write_header().ok()?;
            wr.write_image_data(&buf).ok()?;
        }
        Some(png)
    }
}
