//! The own-device history transfer ("near") for Next: the port of Electron's `near-helper-client.ts` + `near-bridge.ts`.
//!
//! The engine runs in a CHILD COPY of this exe (`cipherline-next.exe --near-helper`, the same `cl_near_helper::serve` the
//! Electron build ships as `near-helper.exe`), started only when a transfer member is used and stopped 60 s after the engine
//! goes quiet (15 min after `done`, while the page still reads the result). A child, not a thread: the host is built with
//! `panic = "abort"`, and a malformed frame from the network must cost one transfer, never the app.
//!
//! The handshake is the Windows form of the helper's: a fresh 64-hex nonce as the first stdin line, repeated in `hello`;
//! the same nonce keys the HMAC that attests a gate verdict, so a verdict the helper accepts was produced here, after the
//! HOST checked the account secret with the server. The page only ever supplies the typed secret. The child gets an
//! allow-listed environment (never the attestation secret, tokens or proxies), no console window, and no argv secret.
use cl_host::files::Op;
use cl_host::near::{self, Auth, Trail};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use zeroize::Zeroizing;

#[path = "near_pipe.rs"]
mod pipe;

const START_TIMEOUT: Duration = Duration::from_secs(8);
const IDLE: Duration = Duration::from_secs(60);
const DONE_IDLE: Duration = Duration::from_secs(15 * 60);
const GATE_TIMEOUT: Duration = Duration::from_secs(150);
const MAX_GATE_ATTEMPTS: u32 = 5;
const MAX_COMMAND_BYTES: usize = 64 * 1024;
const MAX_HELPER_LINE: usize = 1024 * 1024;

type Reply = Result<Value, String>;

struct Proc {
    child: Child,
    /// The helper's stdin, behind its own writer thread: queueing never blocks, so `Near::inner` is never held across
    /// pipe IO.
    stdin: Option<pipe::LineWriter>,
    nonce: Zeroizing<String>,
    ready: bool,
    gen: u64,
}

struct Gate {
    ticket: String,
    method: &'static str,
    attempts: u32,
    done: Sender<&'static str>,
}

type TrailSink = Box<dyn Fn(&str, &str) + Send>;

struct Inner {
    proc: Option<Proc>,
    starting: bool,
    gen: u64,
    next_id: u64,
    pending: HashMap<u64, Sender<Reply>>,
    seq_base: u64,
    last_seq: u64,
    last: Option<Value>,
    session: Option<(Auth, String)>,
    approving: u32,
    gate: Option<Gate>,
    idle_gen: u64,
    trail: Trail<TrailSink>,
}

struct Near {
    app: AppHandle,
    engine: Arc<Mutex<cl_host::bridge::Engine>>,
    inner: Mutex<Inner>,
    cv: Condvar,
}

static NEAR: OnceLock<Near> = OnceLock::new();

pub fn init(app: AppHandle, engine: Arc<Mutex<cl_host::bridge::Engine>>) {
    let sink: TrailSink = Box::new(|name, detail| crate::perf_host::event(name, 0.0, (!detail.is_empty()).then_some(detail)));
    let _ = NEAR.set(Near {
        app,
        engine,
        inner: Mutex::new(Inner {
            proc: None, starting: false, gen: 0, next_id: 1, pending: HashMap::new(), seq_base: 0, last_seq: 0, last: None,
            session: None, approving: 0, gate: None, idle_gen: 0, trail: Trail::new(sink),
        }),
        cv: Condvar::new(),
    });
}

fn near() -> Result<&'static Near, String> {
    NEAR.get().ok_or_else(|| "near is not ready".to_string())
}

/// The child process entry (`--near-helper`): the helper's own main, Windows handshake form (nonce = first stdin line).
#[cfg(feature = "near")]
pub fn child_main() -> i32 {
    use std::io::IsTerminal;
    if std::io::stdin().is_terminal() {
        return cl_near_helper::EXIT_NOT_A_PIPE;
    }
    let stdin = std::io::stdin();
    let mut input = BufReader::new(stdin.lock());
    let Ok(nonce) = cl_near_helper::read_nonce_line(&mut input) else { return cl_near_helper::EXIT_BAD_HANDSHAKE };
    cl_near_helper::serve(input, std::io::stdout(), &nonce, cl_near_helper::platform::detect())
}

/// A build without the engine: the helper refuses to start, so `nearProbe` answers "not available".
#[cfg(not(feature = "near"))]
pub fn child_main() -> i32 {
    69
}

fn random_hex(bytes: usize) -> String {
    use rand_core::{OsRng, RngCore};
    let mut b = Zeroizing::new(vec![0u8; bytes]);
    OsRng.fill_bytes(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn helper_config(n: &Near) -> Value {
    let profile = crate::storage_host::data_dir();
    let label = n.engine.lock().map(|e| e.device_name.clone()).unwrap_or_default();
    let label: String = if label.trim().is_empty() { "Desktop".into() } else { label.chars().filter(|c| !c.is_control()).take(64).collect() };
    json!({
        "profile": profile.join("near-helper").to_string_lossy(),
        "stagingDir": profile.join(cl_host::files::BACKUP_STAGING).to_string_lossy(),
        "version": crate::APP_VERSION,
        "deviceLabel": label,
        "platform": if cfg!(windows) { "windows" } else if cfg!(target_os = "macos") { "mac" } else { "linux" },
    })
}

fn send_line(p: &mut Proc, obj: &Value) -> Result<(), String> {
    let mut line = Zeroizing::new(obj.to_string());
    if line.len() > MAX_COMMAND_BYTES {
        return Err("command too large".into());
    }
    line.push('\n');
    queue_line(p, line)
}

fn queue_line(p: &mut Proc, line: Zeroizing<String>) -> Result<(), String> {
    let w = p.stdin.as_ref().ok_or("the helper is not running")?;
    match w.send(line) {
        Ok(()) => Ok(()),
        Err(pipe::SendError::Full) => {
            // it stopped reading: end it (`read_loop` fails what is waiting; the next call starts a new one)
            cl_host::hlog!("near-helper: not reading its input; stopping it");
            let _ = p.child.kill();
            Err("the helper is not responding".into())
        }
        Err(pipe::SendError::Closed) => Err("the helper is not running".into()),
    }
}

/// To the main window only (the annotation overlay may listen to events; it has no business with a transfer).
fn emit(n: &Near, ev: &str, v: Value) {
    let _ = n.app.emit_to("main", ev, v);
}

// ── lifecycle ─────────────────────────────────────────────────────────────

fn spawn_child(n: &'static Near, inner: &mut Inner) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("no exe: {e}"))?;
    let mut cmd = Command::new(exe);
    cmd.arg("--near-helper").env_clear().stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let keep: &[&str] = if cfg!(windows) { &near::HELPER_ENV_WINDOWS } else { &near::HELPER_ENV_UNIX };
    for k in keep {
        if let Ok(v) = std::env::var(k) {
            cmd.env(k, v);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| {
        inner.trail.record("helper_unavailable", &[("why", json!("spawn_failed"))]);
        format!("spawn failed: {e}")
    })?;
    inner.trail.record("helper_spawned", &[]);
    inner.gen += 1;
    let gen = inner.gen;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take();
    let writer = child.stdin.take().and_then(|w| pipe::LineWriter::spawn(w, move || kill_unwritable(n, gen)).ok());
    let mut p = Proc { stdin: writer, child, nonce: Zeroizing::new(random_hex(32)), ready: false, gen };
    // the handshake: nonce line, then hello repeating it
    let first = Zeroizing::new(format!("{}\n", p.nonce.as_str()));
    let hello = json!({ "t": "hello", "v": 1, "nonce": p.nonce.as_str(), "config": helper_config(n) });
    let ok = queue_line(&mut p, first).is_ok() && send_line(&mut p, &hello).is_ok();
    if !ok {
        let _ = p.child.kill();
        let _ = p.child.wait();
        return Err("no handshake pipe".into());
    }
    inner.seq_base = inner.last_seq;
    inner.proc = Some(p);
    let tail = Arc::new(Mutex::new(String::new()));
    if let Some(mut e) = stderr {
        let tail = tail.clone();
        std::thread::Builder::new().name("cl-near-err".into()).spawn(move || {
            let mut buf = [0u8; 512];
            while let Ok(k) = e.read(&mut buf) {
                if k == 0 {
                    break;
                }
                let mut t = tail.lock().unwrap();
                t.push_str(&String::from_utf8_lossy(&buf[..k]));
                if t.len() > 1024 {
                    let cut = t.len() - 1024;
                    let cut = (cut..t.len()).find(|i| t.is_char_boundary(*i)).unwrap_or(t.len());
                    t.drain(..cut);
                }
            }
        }).ok();
    }
    std::thread::Builder::new().name("cl-near-out".into()).spawn(move || read_loop(n, gen, stdout, tail)).map_err(|e| e.to_string())?;
    Ok(())
}

/// A write to the helper failed (its stdin is closed): end it, if it is still the current one.
fn kill_unwritable(n: &Near, gen: u64) {
    let mut g = n.inner.lock().unwrap();
    if let Some(p) = g.proc.as_mut().filter(|p| p.gen == gen) {
        let _ = p.child.kill();
    }
}

/// Starts the helper if needed and waits until it said `ready`.
fn start(n: &'static Near) -> Result<(), String> {
    let mut g = n.inner.lock().unwrap();
    loop {
        if g.proc.as_ref().is_some_and(|p| p.ready) {
            return Ok(());
        }
        if !g.starting {
            break;
        }
        g = n.cv.wait_timeout(g, START_TIMEOUT).unwrap().0;
    }
    g.starting = true;
    if let Err(e) = spawn_child(n, &mut g) {
        g.starting = false;
        n.cv.notify_all();
        return Err(format!("near helper unavailable: {e}"));
    }
    let gen = g.gen;
    let (mut g, res) = n.cv.wait_timeout_while(g, START_TIMEOUT, |i| i.gen == gen && i.proc.as_ref().is_some_and(|p| !p.ready)).unwrap();
    g.starting = false;
    n.cv.notify_all();
    if g.gen == gen && g.proc.as_ref().is_some_and(|p| p.ready) {
        return Ok(());
    }
    if res.timed_out() {
        g.trail.record("helper_unavailable", &[("why", json!("not_ready"))]);
        if let Some(mut p) = g.proc.take() {
            let _ = p.child.kill();
        }
    }
    Err("near helper unavailable: did not become ready".into())
}

fn stop_locked(g: &mut Inner) {
    g.idle_gen += 1;
    let Some(mut p) = g.proc.take() else { return };
    // closing stdin ends the helper cleanly; the kill is the backstop
    drop(p.stdin.take());
    std::thread::spawn(move || {
        for _ in 0..15 {
            if matches!(p.child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = p.child.kill();
        let _ = p.child.wait();
    });
}

fn evaluate_idle(n: &'static Near, g: &mut Inner) {
    g.idle_gen += 1;
    if !g.proc.as_ref().is_some_and(|p| p.ready) || !g.pending.is_empty() {
        return;
    }
    let st = g.last.as_ref().and_then(|l| l.get("state")).and_then(Value::as_str).unwrap_or("idle").to_owned();
    if !near::is_terminal(&st) {
        return;
    }
    let my = g.idle_gen;
    let wait = if st == "done" { DONE_IDLE } else { IDLE };
    std::thread::spawn(move || {
        std::thread::sleep(wait);
        let mut g = n.inner.lock().unwrap();
        if g.idle_gen == my && g.pending.is_empty() {
            stop_locked(&mut g);
        }
    });
}

fn read_loop(n: &'static Near, gen: u64, stdout: std::process::ChildStdout, tail: Arc<Mutex<String>>) {
    let mut r = BufReader::new(stdout);
    let mut buf = Vec::with_capacity(4096);
    loop {
        buf.clear();
        match (&mut r).take(MAX_HELPER_LINE as u64 + 1).read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) if buf.len() > MAX_HELPER_LINE => {
                cl_host::hlog!("near-helper: oversized line from helper; stopping it");
                break;
            }
            Ok(_) => {}
        }
        let Ok(m) = serde_json::from_slice::<Value>(&buf) else { continue };
        zeroize::Zeroize::zeroize(&mut buf);
        on_line(n, gen, m);
    }
    // EOF: the child is gone (or was told to go)
    let mut g = n.inner.lock().unwrap();
    let current = g.proc.as_ref().is_some_and(|p| p.gen == gen);
    let code = if current {
        let mut p = g.proc.take().unwrap();
        let _ = p.child.kill();
        p.child.wait().ok().and_then(|s| s.code())
    } else {
        None
    };
    g.trail.record("helper_exited", &[("exit", code.map(|c| json!(c)).unwrap_or(Value::Null))]);
    let why = format!("exited ({})", code.map(|c| c.to_string()).unwrap_or_else(|| "?".into()));
    let t = tail.lock().unwrap().trim().to_owned();
    if !t.is_empty() {
        cl_host::hlog!("near-helper: {why}: {}", t.lines().rev().take(3).collect::<Vec<_>>().join(" | "));
    }
    n.cv.notify_all();
    if !current {
        return;
    }
    for (_, tx) in g.pending.drain() {
        let _ = tx.send(Err(format!("near helper unavailable: {why}")));
    }
    // a session that was running is over: tell the page rather than leave it waiting
    let st = g.last.as_ref().and_then(|l| l.get("state")).and_then(Value::as_str).unwrap_or("idle").to_owned();
    if g.last.is_some() && !near::is_terminal(&st) {
        g.last_seq += 1;
        let snap = json!({ "seq": g.last_seq, "role": null, "state": "failed", "error": { "code": "helper_exited", "message": why } });
        g.last = Some(snap.clone());
        emit(n, "cl:near-state", snap);
        g.session = None;
        finish_gate(n, &mut g, "declined", "session_end");
    }
}

fn on_line(n: &'static Near, gen: u64, m: Value) {
    let mut g = n.inner.lock().unwrap();
    if !g.proc.as_ref().is_some_and(|p| p.gen == gen) {
        return;
    }
    match m.get("t").and_then(Value::as_str) {
        Some("ready") => {
            if let Some(p) = g.proc.as_mut() {
                p.ready = true;
            }
            g.trail.record("helper_ready", &[]);
            n.cv.notify_all();
        }
        Some("result") => {
            let Some(id) = m.get("id").and_then(Value::as_u64) else { return };
            if let Some(tx) = g.pending.remove(&id) {
                let r = if m.get("ok") == Some(&Value::Bool(true)) {
                    Ok(m.get("value").cloned().unwrap_or(Value::Null))
                } else {
                    Err(m.get("error").and_then(Value::as_str).unwrap_or("failed").to_owned())
                };
                let _ = tx.send(r);
            }
            evaluate_idle(n, &mut g);
        }
        Some("state") => {
            let Some(s) = m.get("snapshot").filter(|s| s.is_object()) else { return };
            let seq = s.get("seq").and_then(Value::as_u64).unwrap_or(0) + g.seq_base;
            g.last_seq = g.last_seq.max(seq);
            let mut snap = s.clone();
            snap["seq"] = json!(seq);
            g.trail.on_state(&snap);
            let st = snap.get("state").and_then(Value::as_str).unwrap_or("").to_owned();
            g.last = Some(snap.clone());
            emit(n, "cl:near-state", snap);
            crate::memory_host::note_transfer(!near::is_terminal(&st));
            if near::is_ended(&st) {
                g.session = None;
                finish_gate(n, &mut g, "declined", "session_end");
            }
            evaluate_idle(n, &mut g);
        }
        Some("own_out") => {
            let Some(to) = m.get("to").and_then(Value::as_str) else { return };
            match m.get("content").and_then(|c| c.get("type")).and_then(Value::as_str) {
                Some("near_offer") => g.trail.record("offer_sent", &[]),
                Some("near_answer") => g.trail.record("answer_sent", &[]),
                _ => {}
            }
            emit(n, "cl:near-own-out", json!({ "to": to, "content": m.get("content").cloned().unwrap_or(Value::Null) }));
        }
        Some("req") => {
            let (Some(rid), Some(what)) = (m.get("rid").and_then(Value::as_u64), m.get("what").and_then(Value::as_str)) else { return };
            let what = what.to_owned();
            drop(g);
            std::thread::spawn(move || answer_request(n, gen, rid, &what));
        }
        Some("fatal") => cl_host::hlog!("near-helper: fatal: {}", m.get("error").and_then(Value::as_str).unwrap_or("").chars().take(120).collect::<String>()),
        _ => {}
    }
}

// ── the helper's requests: only the password gate is honoured ─────────────

fn answer_request(n: &'static Near, gen: u64, rid: u64, what: &str) {
    let (value, verdict) = match what {
        // the proximity sign-in requests are never honoured in this build: nothing is signed, no link key installed
        "identity_pub" => (json!({ "pub": null }), None),
        "sign" => (json!({ "sig": null }), None),
        "install_link" => (json!({ "ok": false }), None),
        "gate_confirm" => {
            let (v, method) = gate_confirm(n);
            (near::gate_reply_value(v, method), Some(v))
        }
        _ => (json!({ "error": "unknown request" }), None),
    };
    let mut g = n.inner.lock().unwrap();
    let Some(p) = g.proc.as_mut().filter(|p| p.gen == gen) else { return };
    let mut reply = json!({ "t": "reply", "rid": rid, "value": value });
    if let Some(v) = verdict {
        reply["attest"] = json!(near::attest_gate(&p.nonce, rid, v));
    }
    let _ = send_line(p, &reply);
}

fn http_agent() -> ureq::Agent {
    cl_host::net::agent_builder().redirects(0).timeout(Duration::from_secs(15)).build()
}

fn read_json(res: ureq::Response) -> Value {
    let mut body = Vec::new();
    let _ = res.into_reader().take(64 * 1024).read_to_end(&mut body);
    serde_json::from_slice(&body).unwrap_or(Value::Null)
}

fn http_status(r: Result<ureq::Response, ureq::Error>) -> Result<(u16, Value), String> {
    match r {
        Ok(res) => {
            let s = res.status();
            Ok((s, read_json(res)))
        }
        Err(ureq::Error::Status(s, res)) => Ok((s, read_json(res))),
        Err(e) => Err(e.kind().to_string()),
    }
}

fn step_up_method(auth: &Auth, base: &str) -> Option<&'static str> {
    let r = http_agent().get(&format!("{base}/v1/auth/2fa/totp/status")).set("Authorization", &format!("Bearer {}", auth.access_token)).call();
    let (s, body) = http_status(r).ok()?;
    if s != 200 || !body.is_object() {
        return None;
    }
    match body.get("step_up_method").and_then(Value::as_str) {
        Some("totp") => Some("totp"),
        Some("password") => Some("password"),
        _ => Some(if body.get("enabled").and_then(Value::as_bool) == Some(true) { "totp" } else { "password" }),
    }
}

fn finish_gate(n: &Near, g: &mut Inner, verdict: &'static str, why: &str) {
    let Some(gate) = g.gate.take() else { return };
    g.trail.record("prompt_closed", &[("verdict", json!(verdict)), ("why", json!(why))]);
    let _ = gate.done.send(verdict);
    emit(n, "cl:near-gate-prompt", json!({ "ticket": gate.ticket, "method": gate.method, "closed": true }));
}

/// The verdict, and what the prompt asked for (`None` when no prompt was shown).
fn gate_confirm(n: &'static Near) -> (&'static str, Option<&'static str>) {
    let session = {
        let g = n.inner.lock().unwrap();
        if g.approving == 0 || g.gate.is_some() {
            return ("declined", None);
        }
        match &g.session {
            Some(s) => s.clone(),
            None => return ("declined", None),
        }
    };
    let method = step_up_method(&session.0, &session.1);
    let (tx, rx) = channel();
    let method = {
        let mut g = n.inner.lock().unwrap();
        let same = g.session.as_ref().is_some_and(|s| s.0 == session.0);
        let Some(method) = method.filter(|_| same && g.approving > 0 && g.gate.is_none()) else {
            g.trail.record("prompt_unavailable", &[]);
            return ("declined", None);
        };
        let ticket = random_hex(16);
        g.gate = Some(Gate { ticket: ticket.clone(), method, attempts: 0, done: tx });
        g.trail.record("prompt_shown", &[("method", json!(method))]);
        emit(n, "cl:near-gate-prompt", json!({ "ticket": ticket, "method": method }));
        method
    };
    let verdict = match rx.recv_timeout(GATE_TIMEOUT) {
        Ok(v) => v,
        Err(_) => {
            let mut g = n.inner.lock().unwrap();
            finish_gate(n, &mut g, "declined", "timeout");
            "declined"
        }
    };
    (verdict, Some(method))
}

/// `near:gate-submit`: the HOST checks the typed secret with the server (`verify-step-up`); the page's say-so is never believed.
pub fn gate_submit(ticket: &Value, value: &Value) -> Result<Value, String> {
    let n = near()?;
    let (gate_ticket, method, session) = {
        let mut g = n.inner.lock().unwrap();
        let Some(gate) = g.gate.as_ref() else { return Ok(json!("expired")) };
        if ticket.as_str() != Some(gate.ticket.as_str()) {
            return Ok(json!("expired"));
        }
        let ok_len = value.as_str().is_some_and(|v| !v.trim().is_empty() && v.chars().count() <= 256);
        if !ok_len {
            return Ok(json!("rejected"));
        }
        let (t, m) = (gate.ticket.clone(), gate.method);
        let Some(s) = g.session.clone().filter(|_| g.approving > 0) else {
            finish_gate(n, &mut g, "declined", "session_end");
            return Ok(json!("expired"));
        };
        (t, m, s)
    };
    let secret = Zeroizing::new(value.as_str().unwrap_or("").to_owned());
    // Serialised straight from borrowed &str into a zeroizing buffer: the secret never sits in a temporary JSON value.
    #[derive(serde::Serialize)]
    struct StepUp<'a> {
        #[serde(skip_serializing_if = "Option::is_none")]
        code: Option<&'a str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        password: Option<&'a str>,
    }
    let body = if method == "totp" { StepUp { code: Some(secret.trim()), password: None } } else { StepUp { code: None, password: Some(secret.as_str()) } };
    let body = Zeroizing::new(serde_json::to_string(&body).map_err(|e| e.to_string())?);
    let r = http_agent()
        .post(&format!("{}/v1/auth/2fa/verify-step-up", session.1))
        .set("Authorization", &format!("Bearer {}", session.0.access_token))
        .set("Content-Type", "application/json")
        .send_string(&body);
    let mut g = n.inner.lock().unwrap();
    let Ok((status, _)) = http_status(r) else {
        g.trail.record("password_result", &[("result", json!("other"))]);
        return Ok(json!("unavailable"));
    };
    if g.gate.as_ref().map(|x| x.ticket.as_str()) != Some(gate_ticket.as_str()) {
        return Ok(json!("expired")); // answered, cancelled or timed out while the request was out
    }
    if (200..300).contains(&status) {
        g.trail.record("password_result", &[("result", json!("ok"))]);
        finish_gate(n, &mut g, "approved", "submit");
        return Ok(json!("ok"));
    }
    if status == 400 || status == 401 {
        let gate = g.gate.as_mut().unwrap();
        gate.attempts += 1;
        if gate.attempts >= MAX_GATE_ATTEMPTS {
            g.trail.record("password_result", &[("result", json!("locked"))]);
            finish_gate(n, &mut g, "declined", "submit");
            return Ok(json!("locked"));
        }
        g.trail.record("password_result", &[("result", json!("wrong"))]);
        return Ok(json!("rejected"));
    }
    g.trail.record("password_result", &[("result", json!("other"))]);
    Ok(json!(if status == 429 { "rate_limited" } else { "unavailable" }))
}

pub fn gate_cancel(ticket: &Value) {
    let Ok(n) = near() else { return };
    let mut g = n.inner.lock().unwrap();
    if g.gate.as_ref().is_some_and(|x| ticket.as_str() == Some(x.ticket.as_str())) {
        finish_gate(n, &mut g, "declined", "cancel");
    }
}

// ── calls ─────────────────────────────────────────────────────────────────

fn call(n: &'static Near, action: &str, args: Vec<Value>, timeout: Duration) -> Reply {
    start(n)?;
    let (tx, rx) = channel();
    let id = {
        let mut g = n.inner.lock().unwrap();
        let id = g.next_id;
        g.next_id += 1;
        g.idle_gen += 1; // a call in flight cancels a pending idle stop
        let p = g.proc.as_mut().ok_or("the helper is not running")?;
        send_line(p, &json!({ "t": "call", "id": id, "action": action, "args": args }))?;
        g.pending.insert(id, tx);
        id
    };
    match rx.recv_timeout(timeout) {
        Ok(r) => r,
        Err(_) => {
            let mut g = n.inner.lock().unwrap();
            g.pending.remove(&id);
            evaluate_idle(n, &mut g);
            Err("the helper did not answer in time".into())
        }
    }
}

/// The 32-byte transfer key, for the raw-bytes command (`cl_near_key`): never a JS string.
pub fn transfer_key() -> Result<Zeroizing<Vec<u8>>, String> {
    let n = near()?;
    let v = call(n, "nearTransferKey", vec![], Duration::from_secs(30))?;
    near::transfer_key_bytes(&v)
}

/// `nearTrace` (electron near-bridge `trace`): the page's `near:prepare` rows for "Report a problem" (sizes, counts and
/// timings only; every field passes the trail's closed schema or is dropped). Never starts the helper.
pub fn trace(fields: &Value) -> Result<Value, String> {
    let Some(obj) = fields.as_object() else { return Ok(Value::Null) };
    let Ok(n) = near() else { return Ok(Value::Null) };
    let pairs: Vec<(&str, Value)> = obj.iter().take(16).map(|(k, v)| (k.as_str(), v.clone())).collect();
    n.inner.lock().unwrap().trail.record("prepare", &pairs);
    Ok(Value::Null)
}

pub fn invoke(action: &str, args: &[Value]) -> Result<Value, String> {
    if action == "nearTrace" {
        return trace(args.first().unwrap_or(&Value::Null));
    }
    let n = near()?;
    if !near::NEAR_ACTIONS.contains(&action) || action == "nearTransferKey" {
        return Err("not a near member".into());
    }
    let engine = n.engine.clone();
    let forwarded = near::prepare(action, args, |p| engine.lock().map_err(|_| "engine poisoned".to_string())?.fs().assert_path(Op::BackupRead, p))?;
    let running = n.inner.lock().unwrap().proc.as_ref().is_some_and(|p| p.ready);
    // never start the helper just to read or stop something
    if !running {
        match action {
            "nearGetState" => return Ok(n.inner.lock().unwrap().last.clone().unwrap_or_else(|| json!({ "seq": 0, "role": null, "state": "idle" }))),
            "nearRefuse" | "nearCancel" | "nearTransferDiscard" => return Ok(Value::Null),
            "nearTransferResult" => return Ok(Value::Null),
            _ => {}
        }
    }
    const T: Duration = Duration::from_secs(30);
    match action {
        "nearProbe" => Ok(match call(n, "nearProbe", vec![], T) {
            Ok(v) if v.is_object() => {
                let mut v = v;
                v["available"] = json!(true);
                v
            }
            Ok(_) => near::unavailable(),
            Err(e) => {
                if !e.starts_with("near helper unavailable") {
                    cl_host::hlog!("near: probe failed: {e}");
                }
                near::unavailable()
            }
        }),
        "nearOwnDeliver" => {
            let a0 = args.first().cloned().unwrap_or(Value::Null);
            let mut own = None;
            if a0.get("auth").is_some_and(|v| !v.is_null()) {
                let s = near::parse_session(&a0, cfg!(debug_assertions))?;
                let mut g = n.inner.lock().unwrap();
                if g.session.as_ref().is_some_and(|cur| cur.0.user_id != s.0.user_id) {
                    return Err("a transfer is already running for another account".into());
                }
                g.session = Some(s.clone());
                own = Some(s);
            }
            let r = call(n, action, forwarded, T)?;
            let mut g = n.inner.lock().unwrap();
            let rs = r.as_str().unwrap_or("");
            match a0.get("content").and_then(|c| c.get("type")).and_then(Value::as_str) {
                Some("near_offer") => g.trail.record("offer_received", &[("result", json!(if matches!(rs, "offer" | "replaced" | "busy" | "ignored") { rs } else { "other" }))]),
                Some("near_answer") => g.trail.record("answer_received", &[("result", json!(if rs == "routed" { "routed" } else { "ignored" }))]),
                _ => {}
            }
            // a re-ask REPLACES an undecided sheet: the replaced session's end cleared `session` during this call; re-attach it
            // when this offer opened a sheet, so the new sheet's Send still reaches the password prompt
            if let Some(s) = own.filter(|_| matches!(rs, "offer" | "replaced")) {
                g.session = Some(s);
            }
            Ok(r)
        }
        "nearApprove" => {
            n.inner.lock().unwrap().approving += 1;
            let r = call(n, action, forwarded, Duration::from_secs(240));
            let mut g = n.inner.lock().unwrap();
            g.approving -= 1;
            let res = r.as_ref().ok().and_then(|v| v.get("result")).and_then(Value::as_str).unwrap_or("failed");
            g.trail.record("approve", &[("result", json!(if matches!(res, "approved" | "cancelled" | "failed") { res } else { "other" }))]);
            r
        }
        "nearTransferRequest" => {
            n.inner.lock().unwrap().trail.record("request", &[]);
            call(n, action, forwarded, T).inspect_err(|_| n.inner.lock().unwrap().trail.record("request_failed", &[]))
        }
        "nearCancel" | "nearRefuse" => {
            {
                let mut g = n.inner.lock().unwrap();
                g.trail.record(if action == "nearRefuse" { "refuse" } else { "cancel" }, &[]);
                finish_gate(n, &mut g, "declined", "cancel");
            }
            call(n, action, forwarded, T)
        }
        _ => call(n, action, forwarded, T),
    }
}

/// App quit: end the session and the helper.
pub fn shutdown() {
    let Ok(n) = near() else { return };
    let mut g = n.inner.lock().unwrap();
    finish_gate(n, &mut g, "declined", "session_end");
    g.session = None;
    stop_locked(&mut g);
}
