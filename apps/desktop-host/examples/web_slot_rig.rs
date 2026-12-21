//! Runs the web slot (src/miniapps/web_win.rs, contract 9.7) in a real window on Windows: a stand-in for Cipherline's own page
//! underneath, the slot above it. Driven over stdin/stdout, one JSON per line, by tests/web-slot/run.mjs, which brings the
//! hostile website. Never reaches the internet: every name is answered by the script's own server.
#[cfg(not(windows))]
fn main() {
    eprintln!("Windows only");
}

#[cfg(windows)]
fn main() {
    rig::main()
}

#[cfg(windows)]
mod rig {
    use cl_host::miniapps::web_win;
    use serde_json::{json, Value};
    use std::cell::RefCell;
    use std::io::{BufRead, Write};
    use std::sync::atomic::{AtomicIsize, AtomicU32, Ordering};
    use std::sync::mpsc::channel;
    use std::sync::Arc;
    use std::time::Duration;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use windows::core::{w, Interface, BOOL, HSTRING, PCWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::ClientToScreen;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Input::KeyboardAndMouse::{SendInput, SetFocus, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_WHEEL, MOUSEINPUT, MOUSE_EVENT_FLAGS, VIRTUAL_KEY};
    use windows::Win32::UI::WindowsAndMessaging::*;

    static MAIN: AtomicIsize = AtomicIsize::new(0);
    const WM_JOB: u32 = WM_APP + 9;
    thread_local! { static OWNER: RefCell<Option<ICoreWebView2Controller>> = const { RefCell::new(None) }; }
    type Job = Box<dyn FnOnce() + Send>;

    fn hwnd() -> HWND {
        HWND(MAIN.load(Ordering::SeqCst) as _)
    }
    fn post(j: Job) {
        let p = Box::into_raw(Box::new(j));
        if unsafe { PostMessageW(Some(hwnd()), WM_JOB, WPARAM(0), LPARAM(p as isize)) }.is_err() {
            drop(unsafe { Box::from_raw(p) });
        }
    }
    fn say(v: Value) {
        let mut o = std::io::stdout().lock();
        let _ = writeln!(o, "{v}");
        let _ = o.flush();
    }
    unsafe extern "system" fn proc(h: HWND, m: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        match m {
            WM_JOB => {
                let j: Box<Job> = unsafe { Box::from_raw(lp.0 as *mut Job) };
                j();
                LRESULT(0)
            }
            WM_DESTROY => {
                unsafe { PostQuitMessage(0) };
                LRESULT(0)
            }
            _ => unsafe { DefWindowProcW(h, m, wp, lp) },
        }
    }

    /// The made-up name service: public names are the script's server, the others are what an attacker would answer.
    fn resolve(h: &str) -> Result<std::net::IpAddr, String> {
        static TURN: AtomicU32 = AtomicU32::new(0);
        let here = "127.0.0.1".parse().expect("address");
        match h {
            "lan.example.org" | "mixed.example.org" => Err("private".into()),
            "rebind.example.org" if TURN.fetch_add(1, Ordering::SeqCst) % 2 == 1 => Err("private".into()),
            "offline.example.org" => Err("dns".into()),
            _ => Ok(here),
        }
    }

    fn owner_view(dir: std::path::PathBuf, ready: std::sync::mpsc::Sender<bool>) {
        let fail = ready.clone();
        let opts = webview2_com::CoreWebView2EnvironmentOptions::default();
        let r = unsafe {
            CreateCoreWebView2EnvironmentWithOptions(
                PCWSTR::null(),
                &HSTRING::from(dir.as_os_str()),
                &ICoreWebView2EnvironmentOptions::from(opts),
                &webview2_com::CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |r, env| {
                    let (Ok(()), Some(env)) = (&r, env) else {
                        eprintln!("no browser: {r:?}");
                        let _ = ready.send(false);
                        return Ok(());
                    };
                    env.CreateCoreWebView2Controller(
                        hwnd(),
                        &webview2_com::CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |r, c| {
                            let (Ok(()), Some(c)) = (&r, c) else {
                                eprintln!("no view: {r:?}");
                                let _ = ready.send(false);
                                return Ok(());
                            };
                            let mut rc = RECT::default();
                            let _ = GetClientRect(hwnd(), &mut rc);
                            c.SetBounds(rc)?;
                            c.SetIsVisible(true)?;
                            c.CoreWebView2()?.NavigateToString(w!("<!doctype html><title>owner</title><body style='margin:0;background:#234'><input id=own autofocus style='position:fixed;bottom:0;left:0;width:300px;height:30px'><script>window.seen={};for(const n of ['wheel','mousedown','mousemove'])addEventListener(n,()=>seen[n]=(seen[n]||0)+1)</script>"))?;
                            OWNER.with(|o| *o.borrow_mut() = Some(c));
                            let _ = ready.send(true);
                            Ok(())
                        })),
                    )
                })),
            )
        };
        if let Err(e) = r {
            eprintln!("WebView2 refused to start: {e:?}");
            let _ = fail.send(false);
        }
    }

    fn key(vk: u16, up: bool) -> INPUT {
        INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, ..Default::default() } } }
    }
    fn letter(c: u16, up: bool) -> INPUT {
        INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wScan: c, dwFlags: if up { KEYEVENTF_UNICODE | KEYEVENTF_KEYUP } else { KEYEVENTF_UNICODE }, ..Default::default() } } }
    }
    fn mouse(f: MOUSE_EVENT_FLAGS, data: i32) -> INPUT {
        INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dwFlags: f, mouseData: data as u32, ..Default::default() } } }
    }
    fn send(i: &[INPUT]) -> bool {
        unsafe { SendInput(i, std::mem::size_of::<INPUT>() as i32) as usize == i.len() }
    }

    /// Runs on the stdin thread.
    fn act(v: &Value) -> Value {
        let (tx, rx) = channel::<Value>();
        let wait = |ms: u64| rx.recv_timeout(Duration::from_millis(ms)).unwrap_or(json!("no answer"));
        match v["do"].as_str().unwrap_or("") {
            "call" => match web_win::call(v["name"].as_str().unwrap_or(""), &v["arg"]) {
                Ok(x) => x,
                Err(e) => json!({ "error": e }),
            },
            "eval" => {
                let c = v["code"].as_str().unwrap_or("").to_owned();
                post(Box::new(move || web_win::rig::eval(c, tx)));
                wait(5000)
            }
            "cdp" => {
                let (m, p) = (v["method"].as_str().unwrap_or("").to_owned(), v["params"].clone());
                post(Box::new(move || web_win::rig::cdp(m, p, tx)));
                wait(1500)
            }
            "facts" => {
                post(Box::new(move || { let _ = tx.send(web_win::rig::facts()); }));
                wait(2000)
            }
            "owner" => {
                let c = v["code"].as_str().unwrap_or("").to_owned();
                post(Box::new(move || {
                    let core = OWNER.with(|o| o.borrow().as_ref().and_then(|c| unsafe { c.CoreWebView2() }.ok()));
                    if let Some(core) = core {
                        let _ = unsafe { core.ExecuteScript(&HSTRING::from(c), &webview2_com::ExecuteScriptCompletedHandler::create(Box::new(move |_, j| { let _ = tx.send(serde_json::from_str(&j).unwrap_or(Value::Null)); Ok(()) }))) };
                    }
                }));
                wait(3000)
            }
            "owner_focus" => {
                post(Box::new(move || { focus_owner(); let _ = tx.send(json!(true)); }));
                wait(2000)
            }
            // Real mouse and keys, where somebody could be sitting: `x`, `y` in our window.
            "click" | "wheel" | "move" => {
                let mut p = POINT { x: v["x"].as_i64().unwrap_or(0) as i32, y: v["y"].as_i64().unwrap_or(0) as i32 };
                let moved = unsafe { ClientToScreen(hwnd(), &mut p).as_bool() && SetCursorPos(p.x, p.y).is_ok() };
                std::thread::sleep(Duration::from_millis(60));
                let ok = match v["do"].as_str() {
                    Some("click") => send(&[mouse(MOUSEEVENTF_LEFTDOWN, 0)]) && { std::thread::sleep(Duration::from_millis(30)); send(&[mouse(MOUSEEVENTF_LEFTUP, 0)]) },
                    Some("wheel") => send(&[mouse(MOUSEEVENTF_WHEEL, -120)]),
                    _ => true,
                };
                json!(moved && ok)
            }
            "type" => json!(v["text"].as_str().unwrap_or("").encode_utf16().all(|c| { std::thread::sleep(Duration::from_millis(15)); send(&[letter(c, false), letter(c, true)]) })),
            "key" => {
                let k: Vec<u16> = v["keys"].as_array().into_iter().flatten().filter_map(|k| k.as_u64().map(|k| k as u16)).collect();
                let mut i: Vec<INPUT> = k.iter().map(|k| key(*k, false)).collect();
                i.extend(k.iter().rev().map(|k| key(*k, true)));
                json!(send(&i))
            }
            // Which window takes a click at this place: the website's, or ours below it.
            "hit" => {
                let p = POINT { x: v["x"].as_i64().unwrap_or(0) as i32, y: v["y"].as_i64().unwrap_or(0) as i32 };
                let h = unsafe { ChildWindowFromPointEx(hwnd(), p, CWP_SKIPDISABLED | CWP_SKIPINVISIBLE) };
                json!(class_of(h))
            }
            "windows" => json!(windows()),
            "desk" => {
                use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
                let mut s = 0u32;
                let _ = unsafe { ProcessIdToSessionId(std::process::id(), &mut s) };
                let mut p = POINT::default();
                json!({ "session": s, "mouse": unsafe { GetCursorPos(&mut p) }.is_ok(), "front": unsafe { SetForegroundWindow(hwnd()).as_bool() && GetForegroundWindow() == hwnd() } })
            }
            "moved" => {
                post(Box::new(move || { web_win::window_moved(); let _ = tx.send(json!(true)); }));
                wait(1000)
            }
            "quit" => {
                post(Box::new(|| { web_win::drop_all(); }));
                std::thread::sleep(Duration::from_millis(1500));
                std::process::exit(0)
            }
            _ => json!("unknown"),
        }
    }
    fn focus_owner() {
        let _ = unsafe { SetFocus(Some(hwnd())) };
        if let Some(c) = OWNER.with(|o| o.borrow().clone()) {
            let _ = unsafe { c.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) };
        }
    }
    fn class_of(h: HWND) -> String {
        let mut b = [0u16; 128];
        let n = unsafe { GetClassNameW(h, &mut b) };
        String::from_utf16_lossy(&b[..n.max(0) as usize])
    }
    /// Every visible top-level window of this desktop.
    fn windows() -> Vec<String> {
        unsafe extern "system" fn each(h: HWND, l: LPARAM) -> BOOL {
            if unsafe { IsWindowVisible(h) }.as_bool() {
                unsafe { &mut *(l.0 as *mut Vec<String>) }.push(class_of(h));
            }
            true.into()
        }
        let mut v: Vec<String> = Vec::new();
        let _ = unsafe { EnumWindows(Some(each), LPARAM(&mut v as *mut _ as isize)) };
        v
    }

    pub fn main() {
        let port: u16 = std::env::args().nth(1).and_then(|p| p.parse().ok()).expect("port");
        let dir = std::path::PathBuf::from(std::env::args().nth(2).expect("folder"));
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let inst = GetModuleHandleW(None).expect("module");
            let c = WNDCLASSW { lpfnWndProc: Some(proc), hInstance: inst.into(), lpszClassName: w!("ClWebSlotRig"), hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(), ..Default::default() };
            RegisterClassW(&c);
            let h = CreateWindowExW(WINDOW_EX_STYLE(0), w!("ClWebSlotRig"), w!("Web slot test"), WS_POPUP | WS_VISIBLE | WS_CLIPCHILDREN, 0, 0, 1000, 720, None, None, Some(inst.into()), None).expect("window");
            MAIN.store(h.0 as isize, Ordering::SeqCst);
        }
        web_win::init(web_win::Deps {
            post: Box::new(post),
            emit: Box::new(|e| say(json!({ "event": e }))),
            window: Box::new(|| Some((hwnd().0 as isize, 1.0))),
            focus_owner: Box::new(focus_owner),
            folder: dir.join("web"),
            test: Some(web_win::Test { resolve: Arc::new(resolve), port }),
        });
        let mut v = windows::core::PWSTR::null();
        let r = unsafe { GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), &mut v) };
        eprintln!("WebView2 runtime: {} {r:?}", webview2_com::take_pwstr(v));
        let (tx, rx) = channel();
        owner_view(dir.join("owner"), tx);
        std::thread::spawn(move || {
            let ok = rx.recv_timeout(Duration::from_secs(60)).unwrap_or(false);
            say(json!({ "ready": ok }));
            for l in std::io::stdin().lock().lines().map_while(Result::ok) {
                if let Ok(v) = serde_json::from_str::<Value>(&l) {
                    let a = act(&v);
                    say(json!({ "id": v["id"], "value": a }));
                }
            }
            std::process::exit(0);
        });
        let mut m = MSG::default();
        unsafe {
            while GetMessageW(&mut m, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&m);
                DispatchMessageW(&m);
            }
        }
        let _: Option<ICoreWebView2> = OWNER.with(|o| o.borrow().as_ref().and_then(|c| c.cast::<ICoreWebView2>().ok()));
    }
}
