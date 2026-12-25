//! DEV-ONLY test harness (an example: never part of the app or the installer).
//!
//! Serves a built renderer exactly like the app does (same resolver, CSP and
//! Host guard as `static_server`), plus `POST /__bridge`, which runs the REAL
//! `Engine::call`. A browser that defines `window.__TAURI_INTERNALS__.invoke`
//! as a fetch to `/__bridge` and then runs `shim/electron-api.js` therefore
//! exercises the whole host bridge on any OS — headless Chromium on the dev
//! box, against the staging API.
//!
//! In-chat apps: the `miniapps*` methods the shell answers in the app (src/miniapps_host.rs) run on a real
//! `miniapps::service::Service` whose system windows are stand-ins: `<profile>/pick.json` says what the next file window
//! answers, events wait at `GET /__events`, app frames are served from `/__clapp/<path>`, `POST /__drop` stands for a
//! drop from the desktop, and opened links go to `<profile>/opened.log`.
//!
//!   cargo run --no-default-features --example harness -- <dist dir> [port] [profile dir]
use cl_host::bridge::{now_ms, Engine};
use cl_host::channels::ChannelReplay;
use cl_host::e2ee::ReplaySet;
use cl_host::kv_crypto::{KeyStatus, KvCrypto};
use cl_host::miniapps::files::{transfer, Pickers};
use cl_host::miniapps::links::{LinkSystem, Opener};
use cl_host::miniapps::service::{Service, Shell, BYTE_METHODS};
use cl_host::static_server::{is_expected_host, mime_for, production_csp, resolve};
use cl_host::vault::Vault;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// The shell's windows, answered from a file.
struct Fake {
    profile: PathBuf,
    events: Mutex<Vec<serde_json::Value>>,
}
impl Fake {
    fn pick(&self) -> serde_json::Value {
        std::fs::read(self.profile.join("pick.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }
}
impl Pickers for Fake {
    fn open(&self, _: bool, _: &[String]) -> Vec<PathBuf> {
        self.pick()["open"].as_array().map(|a| a.iter().filter_map(|p| p.as_str().map(PathBuf::from)).collect()).unwrap_or_default()
    }
    fn save(&self, _: &str, _: &str) -> Option<PathBuf> {
        self.pick()["save"].as_str().map(PathBuf::from)
    }
    fn folder(&self) -> Option<PathBuf> {
        self.pick()["folder"].as_str().map(PathBuf::from)
    }
}
impl Shell for Fake {
    fn emit(&self, event: &str, payload: serde_json::Value) {
        self.events.lock().unwrap().push(serde_json::json!({ "event": event, "payload": payload }));
    }
}
impl LinkSystem for Fake {
    fn handler_name(&self, _: &str) -> Option<String> {
        None
    }
    fn open(&self, url: &str) -> Result<(), ()> {
        let mut log = std::fs::read_to_string(self.profile.join("opened.log")).unwrap_or_default();
        log.push_str(url);
        log.push('\n');
        std::fs::write(self.profile.join("opened.log"), log).map_err(|_| ())
    }
}

fn main() {
    let mut a = std::env::args().skip(1);
    let dist = PathBuf::from(a.next().expect("usage: harness <dist> [port] [profile]"));
    let port: u16 = a.next().map(|p| p.parse().unwrap()).unwrap_or(42937);
    let profile = a.next().map(PathBuf::from).unwrap_or_else(|| std::env::temp_dir().join("cl-next-harness"));
    std::fs::create_dir_all(&profile).unwrap();
    // A per-profile random master key, kept in a plain file: harness only.
    let key_file = profile.join("harness-master.key");
    let master: [u8; 32] = std::fs::read(&key_file).ok().and_then(|b| b.try_into().ok()).unwrap_or_else(|| {
        let mut k = [0u8; 32];
        rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut k);
        std::fs::write(&key_file, k).unwrap();
        k
    });
    let vault = Vault::open(Some(profile.join("secure-store.json")), Some(master)).expect("vault");
    let mut engine = Engine {
        replay: ReplaySet::load(&vault),
        channel_replay: ChannelReplay::load(&vault),
        kv: cl_host::bridge::shared_kv(KvCrypto::new(Some(master), KeyStatus::Ok).with_reserved_ivs(vault.entry_ivs())),
        vault,
        profile: profile.clone(),
        corruption_backup: None,
        device_name: "Cipherline Next harness".into(),
        app_version: env!("CARGO_PKG_VERSION").into(),
        now: now_ms,
        fs: cl_host::bridge::shared_fs(cl_host::files::FsState::new(profile.clone(), None)),
        master: Some(zeroize::Zeroizing::new(master)),
        link: None,
        apps: Default::default(),
    };
    let csp = production_csp();
    let fake = Arc::new(Fake { profile: profile.clone(), events: Mutex::default() });
    // The test's file site is on this computer, so the address guard is stood aside HERE (the app always has it).
    // HARNESS_SITE=127.0.0.1:port: every address an app names goes to that stand-in site instead.
    let site = std::env::var("HARNESS_SITE").ok();
    let deps = transfer::Deps {
        guard: Box::new(move |u| {
            let url = site.as_ref().map_or_else(|| u.to_string(), |s| format!("http://{s}{}", u.path()));
            Ok(transfer::Target { url, pin: None })
        }),
        ..Default::default()
    };
    let apps = Service::with_shell(profile.join("miniapps"), fake.clone(), transfer::Transfers::new(deps));
    let mut opener = Opener::default();
    let ancestors = [format!("http://127.0.0.1:{port}")];
    let server = tiny_http::Server::http(("127.0.0.1", port)).expect("bind");
    eprintln!("[harness] http://127.0.0.1:{port}/  dist={}  profile={}", dist.display(), profile.display());
    for mut req in server.incoming_requests() {
        let host = req.headers().iter().find(|h| h.field.equiv("Host")).map(|h| h.value.as_str().to_owned());
        if !is_expected_host(host.as_deref(), port) {
            let _ = req.respond(tiny_http::Response::empty(421));
            continue;
        }
        let h = |k: &str, v: &str| tiny_http::Header::from_bytes(k.as_bytes(), v.as_bytes()).unwrap();
        if req.url() == "/__events" {
            let all = std::mem::take(&mut *fake.events.lock().unwrap());
            let _ = req.respond(tiny_http::Response::from_string(serde_json::Value::Array(all).to_string()).with_header(h("Content-Type", "application/json")));
            continue;
        }
        if let Some(path) = req.url().strip_prefix("/__clapp") {
            let range = req.headers().iter().find(|h| h.field.equiv("Range")).map(|h| h.value.as_str().to_owned());
            let served = apps.serve(req.method().as_str(), path, range.as_deref(), &ancestors.iter().map(String::as_str).collect::<Vec<_>>());
            let mut r = tiny_http::Response::from_data(served.body).with_status_code(served.status);
            for (k, v) in served.headers {
                r.add_header(h(&k.to_string(), &v.to_string()));
            }
            let _ = req.respond(r);
            continue;
        }
        if *req.method() == tiny_http::Method::Post && req.url() == "/__drop" {
            let mut body = String::new();
            let _ = req.as_reader().read_to_string(&mut body);
            apps.files.note_drop(serde_json::from_str::<Vec<PathBuf>>(&body).unwrap_or_default());
            let _ = req.respond(tiny_http::Response::empty(204));
            continue;
        }
        if *req.method() == tiny_http::Method::Post && req.url() == "/__bridge_put" {
            // cl_put: raw body + cl-method / cl-args (base64 JSON) headers, as src/main.rs.
            let get = |k: &'static str| req.headers().iter().find(|h| h.field.equiv(k)).map(|h| h.value.as_str().to_owned()).unwrap_or_default();
            let method = get("cl-method");
            let args: Vec<serde_json::Value> = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, get("cl-args"))
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or_default();
            let mut body = Vec::new();
            let _ = std::io::Read::read_to_end(req.as_reader(), &mut body);
            let r = if BYTE_METHODS.contains(&method.as_str()) {
                Ok(apps.ability(&method, &args, Some(&body)))
            } else if cl_host::bridge::FS_PUT_METHODS.iter().any(|(m, _)| *m == method) {
                cl_host::bridge::fs_call(&mut engine.fs(), &method, &args, Some(&body)).unwrap_or_else(|| Err("unknown".into()))
            } else {
                Err(format!("cl_put: {method} is not a byte write"))
            };
            let (code, out) = match r {
                Ok(v) => (200, v),
                Err(e) => (500, serde_json::json!(e)),
            };
            eprintln!("[harness] cl_put {method} -> {code}");
            let _ = req.respond(tiny_http::Response::from_string(out.to_string()).with_status_code(code).with_header(h("Content-Type", "application/json")));
            continue;
        }
        if *req.method() == tiny_http::Method::Post && req.url() == "/__bridge" {
            let mut body = String::new();
            let _ = req.as_reader().read_to_string(&mut body);
            let v: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
            let method = v["args"]["method"].as_str().unwrap_or("").to_owned();
            let args: Vec<serde_json::Value> = v["args"]["args"].as_array().cloned().unwrap_or_default();
            if v["cmd"].as_str() == Some("cl_bytes") {
                let r = if cl_host::bridge::FS_BYTE_METHODS.contains(&method.as_str()) {
                    cl_host::bridge::fs_bytes(&mut engine.fs(), &method, &args).unwrap_or_else(|| Err("unknown".into()))
                } else {
                    Err(format!("cl_bytes: {method} is not a byte read"))
                };
                eprintln!("[harness] cl_bytes {method} -> {}", if r.is_ok() { 200 } else { 500 });
                let _ = match r {
                    Ok(b) => req.respond(tiny_http::Response::from_data(b).with_header(h("Content-Type", "application/octet-stream"))),
                    Err(e) => req.respond(tiny_http::Response::from_string(serde_json::json!(e).to_string()).with_status_code(500).with_header(h("Content-Type", "application/json"))),
                };
                continue;
            }
            let (code, out) = match v["cmd"].as_str() {
                Some("cl_call") if method == "miniappsOpenLink" => (200, opener.open(args.first().unwrap_or(&serde_json::Value::Null), now_ms() as u64, fake.as_ref())),
                Some("cl_call") if cl_host::miniapps::service::METHODS.contains(&method.as_str()) => {
                    let events = fake.clone();
                    let notify = move |frame: &str, reason: &str| events.emit("cl:miniapps-frame-stopped", serde_json::json!({ "frame_id": frame, "reason": reason }));
                    (200, apps.call(&method, &args, &notify).unwrap_or_default())
                }
                Some("cl_call") => match engine.call(&method, &args) {
                    Ok(r) => (200, r),
                    Err(e) => (500, serde_json::json!(e)),
                },
                Some("cl_host") => {
                    let action = v["args"]["action"].as_str().unwrap_or("");
                    if action == "missing" {
                        eprintln!("[harness] MISSING: {}", v["args"]["arg"].as_str().unwrap_or(""));
                    }
                    (200, serde_json::json!({ "host": "harness" }))
                }
                _ => (404, serde_json::json!("unknown command")),
            };
            eprintln!("[harness] {} {} -> {}", v["cmd"].as_str().unwrap_or("?"), method, code);
            engine.persist_ledgers();
            let _ = req.respond(tiny_http::Response::from_string(out.to_string()).with_status_code(code).with_header(h("Content-Type", "application/json")));
            continue;
        }
        let Some(file) = resolve(&dist, req.url()) else {
            let _ = req.respond(tiny_http::Response::empty(403));
            continue;
        };
        match std::fs::File::open(&file) {
            Ok(f) => {
                let _ = req.respond(
                    tiny_http::Response::from_file(f)
                        .with_header(h("Content-Type", mime_for(&file)))
                        .with_header(h("Content-Security-Policy", &csp))
                        .with_header(h("X-Content-Type-Options", "nosniff"))
                        .with_header(h("Referrer-Policy", "no-referrer")),
                );
            }
            Err(_) => {
                let _ = req.respond(tiny_http::Response::empty(404));
            }
        }
    }
}
