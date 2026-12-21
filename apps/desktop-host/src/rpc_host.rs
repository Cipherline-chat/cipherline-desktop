//! Local Rich Presence, host side: Electron's `RpcIpcServer` transport + `RpcListenerGate`
//! and the game-activity merge in `electron/main.ts`. Protocol and rules are `cl_host::rpc`.
//!
//! Listens on `\\.\pipe\discord-ipc-N` only while the user shares game activity (the
//! game-detection switch), and never fights the real Discord (Electron's coexistence
//! rule): before claiming a slot every `discord-ipc-*` pipe is listed, and with ANY other
//! listener present we take none ("standby"). Every 15 s the probe repeats; the moment
//! another listener appears we close ours and drop our clients, which reconnect to it.
//! No TCP / WebSocket transport: a web page can reach a loopback port, not a named pipe.
//!
//! The ONE game the page sees is `rpc::merge_game_activity(scan, presence)`, published
//! from here for both the process scan (the poller) and presence changes.

use cl_host::rpc::{self, MergeCtx, Out, Server};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use tauri::{AppHandle, Emitter};

type Games = Arc<Mutex<cl_host::game::Detector>>;

static APP: std::sync::OnceLock<(AppHandle, Games)> = std::sync::OnceLock::new();
static SERVER: LazyLock<Mutex<Server>> = LazyLock::new(Default::default);
/// Frames a client may be behind by. `Server`'s rate limit answers about a dozen per read at most, so only a client
/// that stopped reading gets here.
const WRITE_QUEUE: usize = 64;
/// How long a closing connection may take to drain its queue.
#[cfg(windows)]
const DRAIN: std::time::Duration = std::time::Duration::from_secs(2);
/// Per connection: frames to write (`None` = hang up), and the signal that drops it.
struct Writer {
    tx: tokio::sync::mpsc::Sender<Option<Vec<u8>>>,
    kill: Arc<tokio::sync::Notify>,
}
static WRITERS: LazyLock<Mutex<HashMap<u64, Writer>>> = LazyLock::new(Default::default);
static WANTED: AtomicBool = AtomicBool::new(false);
static FOREIGN: AtomicBool = AtomicBool::new(false);
static LISTENER: Mutex<Option<(String, tauri::async_runtime::JoinHandle<()>)>> = Mutex::new(None);

/// What the merge works from.
#[derive(Default)]
struct Activity {
    scan: Option<(String, String)>,
    presence: Option<Value>,
    sender_process: Option<String>,
    sender_game: Option<String>,
    last_key: Option<String>,
    seq: u64,
}
static ACTIVITY: LazyLock<Mutex<Activity>> = LazyLock::new(Default::default);
static HELD: LazyLock<Mutex<rpc::HeldHint>> = LazyLock::new(Default::default);

fn now() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

pub fn init(app: AppHandle, games: Games) {
    let _ = APP.set((app, games));
    tauri::async_runtime::spawn(async {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(5));
        let mut n = 0u64;
        loop {
            tick.tick().await;
            n += 1;
            sweep();
            if n.is_multiple_of(rpc::PROBE_INTERVAL_MS / 5000) {
                reconcile();
            }
        }
    });
}

/// `rpcGate.setEnabled`: the listener runs only while game activity is shared.
pub fn set_enabled(on: bool) {
    WANTED.store(on, Ordering::SeqCst);
    reconcile();
}

/// The process scan's answer (the game poller).
pub fn set_scan(scan: Option<(String, String)>) {
    ACTIVITY.lock().unwrap().scan = scan;
    publish();
}

/// `heldHint.tick` (from the poller): a known RPC game runs but another server holds
/// the endpoint, so nothing reaches us. The page applies its once-per-device rule.
pub fn tick_held_hint() {
    let Some((app, _)) = APP.get() else { return };
    let (scan, rpc_active) = {
        let a = ACTIVITY.lock().unwrap();
        (a.scan.as_ref().map(|s| s.0.clone()), a.presence.is_some())
    };
    let known = scan.as_deref().is_some_and(rpc::is_known_rpc_game_name);
    let running = LISTENER.lock().unwrap().is_some() || FOREIGN.load(Ordering::SeqCst);
    let hint = HELD.lock().unwrap().tick(scan.as_deref(), known, FOREIGN.load(Ordering::SeqCst), rpc_active, WANTED.load(Ordering::SeqCst) && running, now());
    if let Some(name) = hint {
        let _ = app.emit("cl:rpc-held", json!({ "name": name }));
    }
}

/// The merged activity right now (`getCurrentGame`).
pub fn current_activity() -> Value {
    let Some((_, games)) = APP.get() else { return Value::Null };
    let a = ACTIVITY.lock().unwrap();
    let d = games.lock().unwrap();
    let is_ignored = |p: &str| d.is_ignored(p);
    let is_name_ignored = |n: &str| d.is_game_name_ignored(n, rpc::game_name_key);
    rpc::merge_game_activity(
        a.scan.as_ref().map(|(n, p)| (n.as_str(), p.as_str())),
        a.presence.as_ref(),
        &MergeCtx { sender_process: a.sender_process.as_deref(), sender_game: a.sender_game.as_deref(), is_ignored: &is_ignored, is_name_ignored: &is_name_ignored },
    )
}

/// The ignore list or custom games changed: re-merge.
pub fn republish() {
    publish();
}

/// Merge scan + presence into the ONE game; tell the page when it changes.
fn publish() {
    let Some((app, games)) = APP.get() else { return };
    let mut a = ACTIVITY.lock().unwrap();
    let d = games.lock().unwrap();
    let is_ignored = |p: &str| d.is_ignored(p);
    let is_name_ignored = |n: &str| d.is_game_name_ignored(n, rpc::game_name_key);
    let merged = rpc::merge_game_activity(
        a.scan.as_ref().map(|(n, p)| (n.as_str(), p.as_str())),
        a.presence.as_ref(),
        &MergeCtx { sender_process: a.sender_process.as_deref(), sender_game: a.sender_game.as_deref(), is_ignored: &is_ignored, is_name_ignored: &is_name_ignored },
    );
    let key = rpc::activity_key(&merged);
    if key == a.last_key {
        return;
    }
    let was = a.last_key.take();
    a.last_key = key;
    drop(d);
    drop(a);
    if merged.is_null() {
        let _ = app.emit("cl:game-stopped", ());
        if was.is_some() {
            cl_host::hlog!("game: stopped");
        }
    } else {
        // Title and source only, never the detail lines.
        cl_host::hlog!("game: {} ({})", merged["name"].as_str().unwrap_or("?"), merged["source"].as_str().unwrap_or("?"));
        let _ = app.emit("cl:game-detected", merged);
    }
}

/// `onRpcPresence`: resolve the sending process, then merge.
fn presence_changed() {
    let cur = SERVER.lock().unwrap().current().cloned();
    let seq = {
        let mut a = ACTIVITY.lock().unwrap();
        a.seq += 1;
        a.seq
    };
    let pid = cur.as_ref().and_then(|p| p["pid"].as_i64());
    let (process, game) = match (pid, APP.get()) {
        (Some(pid), Some((_, games))) => {
            let proc = process_name(pid as u32);
            let game = proc.as_deref().and_then(|p| {
                let d = games.lock().unwrap();
                d.game_name_for_process(p).or_else(|| rpc::sender_alias(p, d.pattern_game(p)))
            });
            (proc, game)
        }
        _ => (None, None),
    };
    {
        let mut a = ACTIVITY.lock().unwrap();
        if a.seq != seq {
            return; // a newer update arrived while resolving
        }
        a.presence = cur;
        a.sender_process = process;
        a.sender_game = game;
    }
    publish();
}

/// `processNameForPid`: the executable's base name, lower case, without `.exe`.
#[cfg(windows)]
fn process_name(pid: u32) -> Option<String> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut n = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, windows::core::PWSTR(buf.as_mut_ptr()), &mut n).is_ok();
        let _ = CloseHandle(h);
        if !ok {
            return None;
        }
        let full = String::from_utf16_lossy(&buf[..n as usize]);
        let base = full.rsplit(['\\', '/']).next()?.to_lowercase();
        Some(base.strip_suffix(".exe").unwrap_or(&base).to_owned())
    }
}
#[cfg(not(windows))]
fn process_name(_pid: u32) -> Option<String> {
    None
}

/// Another process's `discord-ipc-N` pipe (ours excluded)?
fn foreign_listener_exists(ours: Option<&str>) -> bool {
    #[cfg(windows)]
    {
        let Ok(rd) = std::fs::read_dir(r"\\.\pipe\") else { return false };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let is_slot = name.strip_prefix("discord-ipc-").is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit());
            if is_slot && ours != Some(name.as_str()) {
                return true;
            }
        }
        false
    }
    #[cfg(not(windows))]
    {
        let _ = ours;
        false
    }
}

/// `reconcile`: claim a slot, stay in standby, or yield to another server.
fn reconcile() {
    let wanted = WANTED.load(Ordering::SeqCst);
    let ours = LISTENER.lock().unwrap().as_ref().map(|(n, _)| n.clone());
    if !wanted {
        if ours.is_some() {
            release("Rich Presence listener stopped");
        }
        FOREIGN.store(false, Ordering::SeqCst);
        return;
    }
    let foreign = foreign_listener_exists(ours.as_deref());
    FOREIGN.store(foreign, Ordering::SeqCst);
    if foreign {
        if ours.is_some() {
            cl_host::hlog!("rich presence: another server appeared; yielding our endpoint");
            release("Rich Presence listener stopped");
        }
        return;
    }
    if ours.is_none() {
        claim();
    }
}

fn release(message: &str) {
    if let Some((_, task)) = LISTENER.lock().unwrap().take() {
        task.abort();
    }
    let _ = message;
    // Every client gets a CLOSE frame, then the hang-up; they reconnect elsewhere.
    let closes = SERVER.lock().unwrap().close_all();
    for (id, frame) in closes {
        send(id, Some(frame));
        send(id, None);
    }
    presence_changed();
}

#[cfg(windows)]
fn claim() {
    use tokio::net::windows::named_pipe::ServerOptions;
    for n in 0..rpc::SLOT_COUNT {
        let name = format!("discord-ipc-{n}");
        let path = format!(r"\\.\pipe\{name}");
        // first_pipe_instance: fails if anyone already owns this name (never steal).
        let Ok(first) = ServerOptions::new().first_pipe_instance(true).reject_remote_clients(true).create(&path) else { continue };
        cl_host::hlog!("rich presence: listening on {path}");
        let task = tauri::async_runtime::spawn(accept_loop(path, first));
        *LISTENER.lock().unwrap() = Some((name, task));
        return;
    }
    cl_host::hlog!("rich presence: no free slot; standby");
}
#[cfg(not(windows))]
fn claim() {}

#[cfg(windows)]
async fn accept_loop(path: String, mut server: tokio::net::windows::named_pipe::NamedPipeServer) {
    use tokio::net::windows::named_pipe::ServerOptions;
    loop {
        if server.connect().await.is_err() {
            return;
        }
        let conn = server;
        server = match ServerOptions::new().reject_remote_clients(true).create(&path) {
            Ok(s) => s,
            Err(_) => return,
        };
        tauri::async_runtime::spawn(handle(conn));
    }
}

#[cfg(windows)]
async fn handle(conn: tokio::net::windows::named_pipe::NamedPipeServer) {
    use std::future::Future;
    use std::task::Poll;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let Some(id) = SERVER.lock().unwrap().accept(now()) else { return }; // full: dropped
    let (mut rd, mut wr) = tokio::io::split(conn);
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Option<Vec<u8>>>(WRITE_QUEUE);
    let kill = Arc::new(tokio::sync::Notify::new());
    WRITERS.lock().unwrap().insert(id, Writer { tx, kill: kill.clone() });
    let mut writer = tauri::async_runtime::spawn(async move {
        while let Some(m) = rx.recv().await {
            match m {
                Some(b) => {
                    if wr.write_all(&b).await.is_err() {
                        break;
                    }
                }
                None => {
                    // CLOSE was sent: give the peer a moment to read it, then hang up.
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                    break;
                }
            }
        }
        let _ = wr.shutdown().await;
    });
    let mut buf = vec![0u8; 64 * 1024];
    let mut killed = std::pin::pin!(kill.notified());
    let mut dropped = false;
    loop {
        let read = {
            let mut read = std::pin::pin!(rd.read(&mut buf));
            std::future::poll_fn(|cx| {
                if killed.as_mut().poll(cx).is_ready() {
                    dropped = true;
                    return Poll::Ready(None);
                }
                read.as_mut().poll(cx).map(|r| r.ok().filter(|n| *n > 0))
            })
            .await
        };
        let Some(n) = read else { break };
        let (outs, changed) = SERVER.lock().unwrap().on_data(id, &buf[..n], now());
        let mut done = false;
        for o in outs {
            match o {
                Out::Write(b) => send(id, Some(b)),
                Out::Close(b) => {
                    send(id, Some(b));
                    send(id, None);
                    done = true;
                }
                Out::Drop => {
                    send(id, None);
                    done = true;
                }
            }
        }
        if changed {
            presence_changed();
        }
        if done {
            break;
        }
    }
    if SERVER.lock().unwrap().drop_conn(id) {
        presence_changed();
    }
    send(id, None);
    WRITERS.lock().unwrap().remove(&id);
    // A dropped client's writer is stuck on the full pipe: abort it, which closes our end.
    if dropped || tokio::time::timeout(DRAIN, &mut writer).await.is_err() {
        writer.abort();
    }
}

/// Queue a frame. A client whose queue is full is dropped.
fn send(id: u64, m: Option<Vec<u8>>) {
    use tokio::sync::mpsc::error::TrySendError;
    let mut writers = WRITERS.lock().unwrap();
    let full = writers.get(&id).is_some_and(|w| matches!(w.tx.try_send(m), Err(TrySendError::Full(_))));
    if full {
        if let Some(w) = writers.remove(&id) {
            w.kill.notify_one();
            cl_host::hlog!("rich presence: dropping a client that stopped reading");
        }
    }
}

/// Idle (2 min, no presence) and handshake (10 s) timeouts.
fn sweep() {
    let t = now();
    let closes = {
        let mut s = SERVER.lock().unwrap();
        let mut v = s.sweep_idle(t);
        v.extend(s.sweep_handshake(t));
        v
    };
    for (id, frame) in closes {
        send(id, Some(frame));
        send(id, None);
    }
}

/// Test aid (Ctrl+Alt+Shift+F9): connect to our own pipe exactly as a game's RPC
/// library does, announce a presence for 20 s, then leave. Every step is logged.
#[cfg(windows)]
pub fn self_test() -> Result<Value, String> {
    let name = LISTENER.lock().unwrap().as_ref().map(|(n, _)| n.clone()).ok_or("not listening (game activity off, or another Rich Presence server holds the endpoint)")?;
    let path = format!(r"\\.\pipe\{name}");
    tauri::async_runtime::spawn(async move {
        use tokio::io::AsyncWriteExt;
        let log = |m: String| cl_host::hlog!("rpc self-test: {m}");
        let mut c = match tokio::net::windows::named_pipe::ClientOptions::new().open(&path) {
            Ok(c) => c,
            Err(e) => return log(format!("connect failed: {e}")),
        };
        let _ = c.write_all(&rpc::encode_frame(rpc::OP_HANDSHAKE, &json!({ "v": 1, "client_id": "356875221078245376" }))).await;
        match read_frame(&mut c).await {
            Some((op, body)) => log(format!("handshake -> op {op} {}", body.chars().take(60).collect::<String>())),
            None => return log("no READY".into()),
        }
        let act = json!({ "cmd": "SET_ACTIVITY", "nonce": "selftest", "args": { "pid": std::process::id(), "activity": { "details": "Rich Presence self-test", "state": "Cipherline", "timestamps": { "start": now() as i64 } } } });
        let _ = c.write_all(&rpc::encode_frame(rpc::OP_FRAME, &act)).await;
        match read_frame(&mut c).await {
            Some((op, body)) => log(format!("SET_ACTIVITY -> op {op} {}", body.chars().take(120).collect::<String>())),
            None => return log("no SET_ACTIVITY reply".into()),
        }
        tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        let _ = c.write_all(&rpc::encode_frame(rpc::OP_CLOSE, &json!({}))).await;
        log("closed after 20 s".into());
    });
    Ok(json!({ "pipe": name }))
}
#[cfg(windows)]
async fn read_frame(c: &mut tokio::net::windows::named_pipe::NamedPipeClient) -> Option<(u32, String)> {
    use tokio::io::AsyncReadExt;
    let mut hdr = [0u8; 8];
    c.read_exact(&mut hdr).await.ok()?;
    let len = u32::from_le_bytes(hdr[4..8].try_into().ok()?) as usize;
    let mut body = vec![0u8; len.min(1 << 20)];
    c.read_exact(&mut body).await.ok()?;
    Some((u32::from_le_bytes(hdr[0..4].try_into().ok()?), String::from_utf8_lossy(&body).into_owned()))
}

#[cfg(not(windows))]
pub fn self_test() -> Result<Value, String> {
    Err("Windows only".into())
}
