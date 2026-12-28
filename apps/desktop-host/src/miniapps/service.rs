//! The `miniapps*` bridge methods (Electron's `electron/miniapps/ipc.ts` + `register.ts`): one object per call in, one
//! `{ ok, value }` / `{ ok: false, code, message }` out ([`super::errors::wrap`]). Every argument is validated; none
//! returns key material, tokens or another channel's bytes (M1). The shell (`src/miniapps_host.rs`) owns one [`Service`],
//! routes `cl_call` methods named `miniapps*` here (off the engine lock: a download never holds up a decrypt), and gives
//! the two that need the vault ([`seal_call`], [`open_call`]) the channel key store and the identity key.
use super::errors::{err, wrap, HostResult, BAD_INPUT, TOO_LARGE};
use super::domains::{is_valid_app_domain, MAX_APP_DOMAINS};
use super::floor::ReleaseFloor;
use super::fetch::{allowed_api_origins, ensure_release_hosted, Early, Fetch, Fetched, Maker};
use super::maker::MakerHttp;
use super::files::{transfer::Transfers, Files, Pickers};
use super::pins::DeveloperKeyPins;
use super::helper::{HelperState, PinStore};
use super::host::{Frames, HostEnv, StopReason};
use super::records::{ctx_from, open_record, seal_record};
use super::chain::{merge_chain, resolve_trust, windows_of};
use super::release::{host_for_bundle, release_pubkeys, VerifyOptions, MINIAPPS_ROOT_PUBKEYS};
use super::scheme::{serve, Served};
use super::store::{system_now_ms, AppCache};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::SigningKey;
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::io::Read;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use zeroize::Zeroizing;

/// Every method the shim's `miniapps` object calls (one to one). `miniappsSeal` / `miniappsOpen` go through the engine.
pub const METHODS: &[&str] = &[
    "miniappsEnsureRelease",
    "miniappsFrameOpen",
    "miniappsFrameClose",
    "miniappsFrameVisible",
    "miniappsRevoke",
    "miniappsCacheStatus",
    "miniappsCacheSetBudget",
    "miniappsCacheClear",
    "miniappsShelfPut",
    "miniappsShelfGet",
    "miniappsShelfRemoveInstall",
    "miniappsFiles",
    "miniappsFilesMany",
    "miniappsFilesDrop",
];
/// The methods whose last argument is a piece of bytes (sent as a raw body, `cl_put`).
pub const BYTE_METHODS: &[&str] = &["miniappsFiles", "miniappsFilesMany"];

/// What the shell lends the abilities: the system's windows, and events to the page.
pub trait Shell: Pickers {
    fn emit(&self, event: &str, payload: Value);
}

struct NoShell;
impl Pickers for NoShell {
    fn open(&self, _: bool, _: &[String]) -> Vec<PathBuf> {
        Vec::new()
    }
    fn save(&self, _: &str, _: &str) -> Option<PathBuf> {
        None
    }
    fn folder(&self) -> Option<PathBuf> {
        None
    }
}
impl Shell for NoShell {
    fn emit(&self, _: &str, _: Value) {}
}
pub const ENGINE_METHODS: &[&str] = &["miniappsSeal", "miniappsOpen", "miniappsInbox", "miniappsHelper"];
pub const SHELF_MAX_BYTES: usize = 110 * 1024 * 1024;

fn rec(v: Option<&Value>) -> HostResult<&Map<String, Value>> {
    v.and_then(Value::as_object).ok_or_else(|| err(BAD_INPUT, "expected an object"))
}
fn st<'a>(o: &'a Map<String, Value>, k: &str, what: &'static str, max: usize) -> HostResult<&'a str> {
    o.get(k).and_then(Value::as_str).filter(|s| !s.is_empty() && s.chars().count() <= max).ok_or_else(|| err(BAD_INPUT, what))
}

fn new_frame_id() -> String {
    use rand_core::RngCore;
    let mut b = [0u8; 16];
    rand_core::OsRng.fill_bytes(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

/// The production HTTP client: the member's bearer token, the apps feature header, no redirects (Electron
/// `redirect: 'error'`: a 3xx is a failed fetch), the platform's TLS.
pub struct HttpFetch {
    token: String,
    /// What the renderer's axios stamps on every API call: the build version (the API's VersionGuard answers 426 to a
    /// request without one, so every app "did not start") and, when this build has the secret, the attestation token.
    client_version: String,
}

/// A client version the renderer may hand us: semver-ish characters only, short. Anything else falls back to the host's.
fn clean_version(v: Option<&str>) -> String {
    match v {
        Some(v) if !v.is_empty() && v.len() <= 32 && v.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'+')) => v.to_owned(),
        _ => env!("CARGO_PKG_VERSION").to_owned(),
    }
}
impl Fetch for HttpFetch {
    fn get(&self, url: &str, max: u64) -> Result<Fetched, ()> {
        let agent = crate::net::agent_builder().redirects(0).timeout(std::time::Duration::from_secs(30)).build();
        let mut req = agent.get(url).set("Authorization", &format!("Bearer {}", self.token)).set("X-CL-Features", "miniapps1").set("X-Cipherline-Version", &self.client_version);
        if let Some(t) = crate::attest::current_token() {
            req = req.set("X-Cipherline-Attest", &t);
        }
        let r = match req.call() {
            Ok(r) => r,
            Err(ureq::Error::Status(code, _)) => return Ok(Fetched { status: code, content_length: None, body: Vec::new() }),
            Err(_) => return Err(()),
        };
        let status = r.status();
        let content_length = r.header("Content-Length").and_then(|v| v.parse().ok());
        let mut body = Vec::new();
        r.into_reader().take(max.saturating_add(1)).read_to_end(&mut body).map_err(|_| ())?;
        Ok(Fetched { status, content_length, body })
    }
}

pub struct Service {
    root: PathBuf,
    cache: Mutex<AppCache>,
    frames: Arc<Mutex<Frames>>,
    /// "Not reviewed" apps (S5): the developer key this device saw first for each install.
    pins: Mutex<DeveloperKeyPins>,
    /// The newest release each install ran on this device.
    floor: Mutex<ReleaseFloor>,
    pub files: Files,
    shell: Arc<dyn Shell>,
}

impl Service {
    /// `root` = `<profile>/miniapps` (Electron: `<userData>/miniapps`).
    pub fn new(root: PathBuf) -> Self {
        Self::with_shell(root, Arc::new(NoShell), Transfers::new(Default::default()))
    }

    pub fn with_shell(root: PathBuf, shell: Arc<dyn Shell>, transfers: Transfers) -> Self {
        let mut frames = Frames::default();
        let revoked: Vec<String> = std::fs::read(root.join("revoked.json"))
            .ok()
            .and_then(|b| serde_json::from_slice::<Vec<Value>>(&b).ok())
            .map(|v| v.into_iter().filter_map(|x| x.as_str().map(str::to_owned)).collect())
            .unwrap_or_default();
        frames.load_revoked(revoked);
        let pins = Mutex::new(DeveloperKeyPins::new(root.join("developer-pins.json")));
        let floor = Mutex::new(ReleaseFloor::new(root.join("release-floor.json")));
        let frames = Arc::new(Mutex::new(frames));
        let files = Files::new(root.parent().map(|p| p.join("miniapps-half-saved.json")), transfers);
        let (out, held, running) = (shell.clone(), frames.clone(), files.transfers.clone());
        files.transfers.on_change(move |view, release_id| {
            // The kill switch reaches what is already running (on a thread of its own: cancel reports too).
            if view.state == "running" && held.lock().unwrap_or_else(|p| p.into_inner()).revoked().contains(release_id) {
                let (running, id) = (running.clone(), view.id.clone());
                std::thread::spawn(move || running.cancel(&id));
                return;
            }
            out.emit("cl:miniapps-transfer", view.json());
        });
        Service { cache: Mutex::new(AppCache::new(root.clone(), Box::new(system_now_ms))), frames, pins, floor, files, shell, root }
    }

    fn frames(&self) -> std::sync::MutexGuard<'_, Frames> {
        self.frames.lock().unwrap_or_else(|p| p.into_inner())
    }
    fn cache(&self) -> std::sync::MutexGuard<'_, AppCache> {
        self.cache.lock().unwrap_or_else(|p| p.into_inner())
    }
    fn revoked(&self) -> HashSet<String> {
        self.frames().revoked().clone()
    }

    fn roots() -> Vec<String> {
        MINIAPPS_ROOT_PUBKEYS.iter().map(|s| s.to_string()).collect()
    }
    fn read_chain(&self) -> Option<Value> {
        let b = std::fs::read(self.root.join("key-chain.json")).ok().filter(|b| b.len() <= 256 * 1024)?;
        serde_json::from_slice(&b).ok()
    }
    /// Keys, windows and revoked release ids for one verification (signing-chain.md section 3). `fresh` = a download.
    fn trust(&self, fresh: bool) -> (Vec<String>, std::collections::HashMap<String, (i64, i64)>, HashSet<String>) {
        let now = system_now_ms();
        let t = resolve_trust(&Self::roots(), &release_pubkeys(), self.read_chain().as_ref(), now as i64, fresh);
        let mut revoked = self.revoked();
        revoked.extend(t.revoked_releases.iter().cloned());
        (t.keys.iter().map(|k| k.pubkey.clone()).collect(), windows_of(&t), revoked)
    }
    /// Best effort: fetch the signed chain and merge it into the kept file. A failure or a bad answer changes nothing.
    fn refresh_chain(&self, f: &dyn Fetch, base: &str) {
        let Ok(r) = f.get(&format!("{base}/key-chain"), 256 * 1024) else { return };
        if r.status != 200 || r.body.len() > 256 * 1024 {
            return;
        }
        let Ok(inc) = serde_json::from_slice::<Value>(&r.body) else { return };
        if let Some(next) = merge_chain(self.read_chain().as_ref(), &inc, &Self::roots()) {
            let _ = std::fs::create_dir_all(&self.root);
            let tmp = self.root.join("key-chain.json.tmp");
            if std::fs::write(&tmp, serde_json::to_vec(&next).unwrap_or_default()).is_ok() {
                let _ = std::fs::rename(&tmp, self.root.join("key-chain.json"));
            }
        }
    }

    /// `cl_call` for the methods in [`METHODS`]; None for anything else. `notify(frame_id, reason)` tells the renderer a
    /// frame was stopped (it removes the iframe).
    pub fn call(&self, method: &str, args: &[Value], notify: &dyn Fn(&str, &str)) -> Option<Value> {
        if !METHODS.contains(&method) {
            return None;
        }
        if BYTE_METHODS.contains(&method) || method == "miniappsFilesDrop" {
            return Some(self.ability(method, args, None));
        }
        Some(wrap(self.dispatch(method, args.first(), notify)))
    }

    /// The ability methods, which answer `{ ok, ... }` themselves. `bytes` = the raw body of a `cl_put`.
    pub fn ability(&self, method: &str, args: &[Value], bytes: Option<&[u8]>) -> Value {
        let first = args.first().unwrap_or(&Value::Null);
        let release_for = |id: &str| self.frames().open_release(id);
        let op = |v: &Value| v.get("op").and_then(Value::as_str).unwrap_or("").to_owned();
        let inner = |v: &Value| v.get("args").cloned().unwrap_or(Value::Null);
        match method {
            "miniappsFiles" => self.files.files(&op(first), &inner(first), bytes, &release_for, self.shell.as_ref()),
            "miniappsFilesMany" => self.files.many_op(&op(first), &inner(first), bytes, &release_for, self.shell.as_ref()),
            "miniappsFilesDrop" => self.files.take_drop(first.get("frame").unwrap_or(&Value::Null), &release_for),
            _ => wrap(Err(err(BAD_INPUT, "unknown method"))),
        }
    }

    fn dispatch(&self, method: &str, a: Option<&Value>, notify: &dyn Fn(&str, &str)) -> HostResult<Value> {
        Ok(match method {
            "miniappsEnsureRelease" => {
                let a = rec(a)?;
                let origin = st(a, "api_origin", "api_origin", 256)?;
                if !allowed_api_origins().contains(&origin) {
                    return Err(err(BAD_INPUT, "api_origin not allowed"));
                }
                let id = st(a, "release_id", "release_id", 64)?;
                let install = match a.get("install_id") {
                    None | Some(Value::Null) => None,
                    Some(_) => Some(st(a, "install_id", "install_id", 64)?),
                };
                // "Not reviewed" app (apps-store S5): verify against the developer key pinned for this install ONLY, and
                // pin it on this device on first sight (a different key later is refused: MINIAPP_KEY_CHANGED).
                let developer_key = match a.get("developer_key") {
                    None | Some(Value::Null) => None,
                    Some(_) => {
                        let k = st(a, "developer_key", "developer_key", 64)?;
                        self.pins.lock().unwrap_or_else(|p| p.into_inner()).check(install.ok_or_else(|| err(BAD_INPUT, "install_id"))?, k)?;
                        Some(k)
                    }
                };
                let approved: Vec<String> = match a.get("approved_domains") {
                    None => Vec::new(),
                    Some(Value::Array(v)) if v.len() <= MAX_APP_DOMAINS => v
                        .iter()
                        .map(|d| d.as_str().filter(|d| is_valid_app_domain(d)).map(str::to_owned))
                        .collect::<Option<_>>()
                        .ok_or_else(|| err(BAD_INPUT, "approved_domains"))?,
                    Some(_) => return Err(err(BAD_INPUT, "approved_domains")),
                };
                let approved_host = match a.get("approved_host") {
                    None | Some(Value::Null) => None,
                    Some(_) => Some(st(a, "approved_host", "approved_host", 253)?),
                };
                let own = MakerHttp::default();
                let f = HttpFetch { token: st(a, "token", "token", 4096)?.to_owned(), client_version: clean_version(a.get("client_version").and_then(Value::as_str)) };
                let base = format!("{origin}/v1/miniapps");
                // the record is asked for while the key chain is read; it is verified only after the chain is in
                let early = Early::new(&f, id, format!("{base}/releases/{id}"), || self.refresh_chain(&f, &base));
                let (keys, windows, revoked) = self.trust(true);
                let o = VerifyOptions { pubkeys: &keys, revoked: Some(&revoked), windows: Some(&windows), now_ms: None };
                let maker = Maker { fetch: &own, approved_host };
                let r = ensure_release_hosted(id, &base, &early, &self.cache, &o, developer_key, &approved, install.map(|i| (i, &self.floor)), Some(maker))?;
                json!({ "bundle_hash": r.bundle_hash, "host": host_for_bundle(&r.bundle_hash), "app_id": r.app_id, "version": r.version, "release_id": r.release_id })
            }
            "miniappsFrameOpen" => {
                let h = st(rec(a)?, "bundle_hash", "bundle_hash", 64)?.to_owned();
                // trust() takes the frames lock itself, so it runs before this call holds it
                let (keys, windows, revoked) = self.trust(false);
                let mut frames = self.frames();
                frames.has_room()?;
                let mut cache = self.cache();
                let r = cache.open(&h, &VerifyOptions { pubkeys: &keys, revoked: Some(&revoked), windows: Some(&windows), now_ms: None })?;
                let o = frames.open(r, new_frame_id(), true)?;
                cache.pin(&h);
                json!({ "frameId": o.frame_id, "url": o.url, "host": o.host })
            }
            "miniappsFrameClose" => {
                let id = st(rec(a)?, "frame_id", "frame_id", 64)?;
                if let Some(h) = self.frames().close(id) {
                    self.cache().unpin(&h);
                }
                json!(true)
            }
            "miniappsFrameVisible" => {
                let a = rec(a)?;
                let id = st(a, "frame_id", "frame_id", 64)?;
                self.frames().set_visible(id, a.get("visible") == Some(&Value::Bool(true)));
                json!(true)
            }
            "miniappsRevoke" => {
                let id = st(rec(a)?, "release_id", "release_id", 64)?;
                let stop = self.frames().revoke(id);
                for f in &stop {
                    self.stop(f, StopReason::Revoked, notify);
                }
                let ids: Vec<String> = self.revoked().into_iter().collect();
                let keep = &ids[ids.len().saturating_sub(5000)..];
                let _ = std::fs::create_dir_all(&self.root);
                let _ = std::fs::write(self.root.join("revoked.json"), serde_json::to_vec(keep).unwrap_or_default()); // best effort; the server returns 410 anyway
                json!({ "stopped": stop.len() })
            }
            "miniappsCacheStatus" => self.cache().status(),
            "miniappsCacheSetBudget" => {
                let n = rec(a)?.get("budget_bytes").and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0 && *n <= (super::cache::MAX_BUDGET * 4) as f64).ok_or_else(|| err(BAD_INPUT, "budget_bytes"))?;
                json!(self.cache().set_budget(n)?)
            }
            "miniappsCacheClear" => {
                self.cache().clear();
                json!(true)
            }
            "miniappsShelfPut" => {
                let a = rec(a)?;
                let b64 = a.get("sealed").and_then(Value::as_str).ok_or_else(|| err(BAD_INPUT, "sealed"))?;
                if b64.len() > SHELF_MAX_BYTES / 3 * 4 + 8 {
                    return Err(err(TOO_LARGE, "shelf file"));
                }
                let bytes = B64.decode(b64).map_err(|_| err(BAD_INPUT, "sealed"))?;
                if bytes.len() > SHELF_MAX_BYTES {
                    return Err(err(TOO_LARGE, "shelf file"));
                }
                self.cache().put_shelf(st(a, "install_id", "install_id", 64)?, st(a, "name", "name", 128)?, &bytes)?;
                json!(true)
            }
            "miniappsShelfGet" => {
                let a = rec(a)?;
                match self.cache().get_shelf(st(a, "install_id", "install_id", 64)?, st(a, "name", "name", 128)?)? {
                    Some(b) => json!({ "b64": B64.encode(b) }),
                    None => Value::Null,
                }
            }
            "miniappsShelfRemoveInstall" => {
                self.cache().remove_install_shelf(st(rec(a)?, "install_id", "install_id", 64)?)?;
                json!(true)
            }
            _ => return Err(err(BAD_INPUT, "unknown method")),
        })
    }

    fn stop(&self, frame_id: &str, why: StopReason, notify: &dyn Fn(&str, &str)) {
        if let Some(h) = self.frames().close(frame_id) {
            self.cache().unpin(&h);
            notify(frame_id, why.as_str());
        }
    }

    /// A frame tried to leave its page (navigation, a second document): destroy every frame of that bundle (4.3).
    pub fn stop_host(&self, host: &str, notify: &dyn Fn(&str, &str)) {
        let ids = self.frames().frames_for_host(host);
        for id in ids {
            self.stop(&id, StopReason::LeftPage, notify);
        }
    }

    pub fn frame_count(&self) -> usize {
        self.frames().count()
    }

    /// The renderer page reloaded or navigated: every frame it opened is gone with it, so free the slots (MAX_FRAMES)
    /// and unpin the bundles. Without this, four reloads with an app open leave every later open TOO_MANY_FRAMES
    /// (Electron: `host.closeFramesOf` on did-start-navigation). No notify: the page that would hear it is gone.
    pub fn close_all(&self) -> usize {
        self.files.page_gone(false);
        let ids = self.frames().ids();
        let mut n = 0;
        for id in ids {
            if let Some(h) = self.frames().close(&id) {
                self.cache().unpin(&h);
                n += 1;
            }
        }
        n
    }

    /// The monitor pass (every 5 s, Electron's `host.tick()`).
    pub fn tick(&self, env: &mut dyn HostEnv, notify: &dyn Fn(&str, &str)) {
        let stop = self.frames().tick(env);
        for (id, why) in stop {
            if why == StopReason::Busy {
                notify(&id, why.as_str()); // a warning: the frame stays
                continue;
            }
            self.stop(&id, why, notify);
        }
    }

    /// The 30-day / budget sweep (at start and daily).
    pub fn sweep(&self) {
        self.cache().sweep();
    }

    /// The `clapp` scheme handler body. Reads go through the cache's signed file list.
    pub fn serve(&self, method: &str, path: &str, range: Option<&str>, ancestors: &[&str]) -> Served {
        let cache = &self.cache;
        serve(
            method,
            path,
            range,
            |h| self.frames().lookup_host(h).cloned(),
            |r, p| cache.lock().unwrap_or_else(|e| e.into_inner()).read_file(r, p),
            ancestors,
        )
    }
}

/// `miniappsSeal`: the argument object `{ ctx, type, body }`. `channel_key` looks the key up in the vault.
pub fn seal_call(args: &[Value], channel_key: impl FnOnce(&str, i64) -> Option<Zeroizing<[u8; 32]>>, signer: impl FnOnce() -> Option<SigningKey>) -> Value {
    wrap((|| {
        let a = rec(args.first())?;
        let ctx = ctx_from(a.get("ctx").unwrap_or(&Value::Null))?;
        let t = st(a, "type", "type", 64)?;
        seal_record(&ctx, t, a.get("body").unwrap_or(&Value::Null), a.get("h"), channel_key(&ctx.channel_id, ctx.epoch), signer())
    })())
}

/// `miniappsOpen`: `{ ctx, sealed, author_identity_pub_b64 }`.
pub fn open_call(args: &[Value], channel_key: impl FnOnce(&str, i64) -> Option<Zeroizing<[u8; 32]>>) -> Value {
    wrap((|| {
        let a = rec(args.first())?;
        let ctx = ctx_from(a.get("ctx").unwrap_or(&Value::Null))?;
        let sealed = a.get("sealed").filter(|s| s.is_object()).ok_or_else(|| err(BAD_INPUT, "expected an object"))?;
        let author = st(a, "author_identity_pub_b64", "author key", 64)?;
        open_record(&ctx, sealed, author, || channel_key(&ctx.channel_id, ctx.epoch))
    })())
}

/// `miniappsInbox`: `{ op, args }` (contract 16.4, [`super::inbox`]). Runs in the engine: it needs the vault, the
/// identity key and the signed prekeys.
pub fn inbox_call(args: &[Value], vault: &mut crate::vault::Vault, signer: Option<SigningKey>, prekeys: Vec<Zeroizing<[u8; 32]>>, now: i64) -> Value {
    static STATE: std::sync::LazyLock<Mutex<super::inbox::InboxState>> = std::sync::LazyLock::new(Default::default);
    wrap((|| {
        use rand_core::RngCore;
        let a = rec(args.first())?;
        let op = st(a, "op", "op", 32)?;
        let mut state = STATE.lock().unwrap_or_else(|p| p.into_inner());
        let mut random = |b: &mut [u8]| rand_core::OsRng.fill_bytes(b);
        let mut wrap_random = |b: &mut [u8]| rand_core::OsRng.fill_bytes(b);
        vault
            .batch(|vault| {
                let mut deps = super::inbox::Deps { vault, signer, prekeys, now, random: &mut random, wrap_random: &mut wrap_random };
                super::inbox::run(&mut state, &mut deps, op, a.get("args"))
            })
            .map_err(|_| err(super::errors::INTERNAL, "could not save"))?
    })())
}

/// The member side of helpers (contract 37.1): the channel keys and this device's identity key stay here.
pub fn helper_call(args: &[Value], vault: &mut crate::vault::Vault, signer: Option<SigningKey>, channel_key: &dyn Fn(&crate::vault::Vault, &str, i64) -> Option<Zeroizing<[u8; 32]>>, now: i64) -> Value {
    static STATE: std::sync::LazyLock<Mutex<HelperState>> = std::sync::LazyLock::new(Default::default);
    struct Pins(Vec<(String, String)>, Option<String>);
    impl PinStore for Pins {
        fn get(&self, _: &str) -> Option<String> {
            self.1.clone()
        }
        fn set(&mut self, k: &str, v: &str) -> Result<(), ()> {
            self.0.push((k.to_owned(), v.to_owned()));
            Ok(())
        }
    }
    let arg = args.first().unwrap_or(&Value::Null);
    // The one pin a call can read: the helper it names.
    let named = ["/args/ctx/helper_id", "/args/route/helper_id"].iter().find_map(|p| arg.pointer(p).and_then(Value::as_str));
    let mut pins = Pins(Vec::new(), named.and_then(|h| vault.get(&format!("helper_pin_{h}")).map(str::to_owned)));
    let mut state = STATE.lock().unwrap_or_else(|p| p.into_inner());
    let out = {
        let held = &*vault;
        let key = |c: &str, e: i64| channel_key(held, c, e);
        super::helper::helper_call(&mut state, super::helper::Deps { channel_key: &key, signer, pins: &mut pins, now }, arg)
    };
    for (k, v) in pins.0 {
        if vault.set(&k, &v).is_err() {
            return wrap(Err(err(super::errors::INTERNAL, "could not save")));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::miniapps::release::tests::{key, signed};

    fn svc(name: &str) -> Service {
        let d = std::env::temp_dir().join(format!("cl-miniapps-svc-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        Service::new(d)
    }
    fn no(_: &str, _: &str) {}

    #[test]
    fn client_version_is_cleaned() {
        assert_eq!(clean_version(Some("1.4.2-rc.1+7")), "1.4.2-rc.1+7");
        for bad in [None, Some(""), Some("1 2"), Some("a\r\nX: y"), Some(&"9".repeat(33)[..])] {
            assert_eq!(clean_version(bad), env!("CARGO_PKG_VERSION"));
        }
    }

    /// The release record and bundle files must carry the version header (the API answers 426 without it) and the token.
    #[test]
    fn downloads_send_the_version_and_apps_headers() {
        use std::io::{Read as _, Write as _};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/x", l.local_addr().unwrap());
        let h = std::thread::spawn(move || {
            let (mut c, _) = l.accept().unwrap();
            let mut buf = [0u8; 4096];
            let n = c.read(&mut buf).unwrap();
            c.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok").unwrap();
            String::from_utf8_lossy(&buf[..n]).to_lowercase()
        });
        let f = HttpFetch { token: "tok".into(), client_version: "1.2.3".into() };
        assert_eq!(f.get(&url, 10).unwrap().status, 200);
        let req = h.join().unwrap();
        assert!(req.contains("x-cipherline-version: 1.2.3"), "{req}");
        assert!(req.contains("authorization: bearer tok") && req.contains("x-cl-features: miniapps1"), "{req}");
    }

    #[test]
    fn unknown_and_bad_input_are_wrapped_never_thrown() {
        let s = svc("bad");
        assert!(s.call("readFile", &[], &no).is_none());
        let r = s.call("miniappsFrameOpen", &[json!("x")], &no).unwrap();
        assert_eq!(r, json!({"ok": false, "code": "MINIAPP_BAD_INPUT", "message": "expected an object"}));
        let r = s.call("miniappsEnsureRelease", &[json!({"api_origin": "https://evil.example", "release_id": "x", "token": "t"})], &no).unwrap();
        assert_eq!(r["message"], "api_origin not allowed");
        let r = s.call("miniappsFrameOpen", &[json!({"bundle_hash": "a".repeat(64)})], &no).unwrap();
        assert_eq!(r["code"], "MINIAPP_NOT_CACHED");
        let r = s.call("miniappsCacheSetBudget", &[json!({"budget_bytes": -1})], &no).unwrap();
        assert_eq!(r["code"], "MINIAPP_BAD_INPUT");
        // S5: a developer key needs an install id; approved domains must be valid; a changed key is refused
        let base = json!({"api_origin": "https://api.cipherline.chat", "release_id": "0e5c4b2a-1111-4222-8333-944455556666", "token": "t"});
        let with = |extra: Value| {
            let mut a = base.clone();
            a.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            s.call("miniappsEnsureRelease", &[a], &no).unwrap()
        };
        let k1 = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
        let k2 = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA=";
        let inst = "0e5c4b2a-1111-4222-8333-000000000009";
        assert_eq!(with(json!({"developer_key": k1}))["message"], "install_id");
        assert_eq!(with(json!({"approved_domains": ["10.0.0.1"]}))["message"], "approved_domains");
        assert_eq!(with(json!({"approved_domains": "quiz.example.org"}))["message"], "approved_domains");
        // pins k1, then stops at the bad domain list before any network request
        assert_eq!(with(json!({"developer_key": k1, "install_id": inst, "approved_domains": ["10.0.0.1"]}))["message"], "approved_domains");
        assert_eq!(with(json!({"developer_key": k2, "install_id": inst}))["code"], "MINIAPP_KEY_CHANGED");
    }

    #[test]
    fn open_serve_close_revoke_through_the_bridge() {
        // staging key is compiled in; this test signs with its own key, so store directly with that key
        let s = svc("flow");
        let (v, files) = signed(&key(1), &[]);
        let keys = crate::miniapps::release::tests::pk(1);
        let rec = s.cache().store(&v, &files.into_iter().collect(), &VerifyOptions { pubkeys: &keys, revoked: None, ..Default::default() }).unwrap();
        // a release the compiled-in key did not sign cannot open a frame (M7): the cache drops it
        let r = s.call("miniappsFrameOpen", &[json!({"bundle_hash": rec.bundle_hash})], &no).unwrap();
        assert_eq!(r["code"], "MINIAPP_NOT_CACHED");
        assert!(!s.root.join("cache").join(&rec.bundle_hash).exists());
        // the scheme serves nothing for a bundle no frame has open
        assert_eq!(s.serve("GET", &format!("/{}/index.html", host_for_bundle(&rec.bundle_hash)), None, &[]).status, 404);
        // shelf round trip, revoke persistence
        assert_eq!(s.call("miniappsShelfPut", &[json!({"install_id": "i1", "name": "f", "sealed": B64.encode(b"abc")})], &no).unwrap()["ok"], true);
        assert_eq!(s.call("miniappsShelfGet", &[json!({"install_id": "i1", "name": "f"})], &no).unwrap()["value"]["b64"], B64.encode(b"abc"));
        assert_eq!(s.call("miniappsShelfGet", &[json!({"install_id": "i1", "name": "g"})], &no).unwrap()["value"], Value::Null);
        assert_eq!(s.call("miniappsRevoke", &[json!({"release_id": rec.release_id})], &no).unwrap()["value"]["stopped"], 0);
        let s2 = Service::new(s.root.clone());
        assert!(s2.revoked().contains(&rec.release_id));
    }

    #[test]
    fn close_all_frees_every_slot() {
        let s = svc("closeall");
        let (v, files) = signed(&key(1), &[]);
        let keys = crate::miniapps::release::tests::pk(1);
        let rec = s.cache().store(&v, &files.into_iter().collect(), &VerifyOptions { pubkeys: &keys, revoked: None, ..Default::default() }).unwrap();
        for i in 0..crate::miniapps::host::MAX_FRAMES {
            s.frames().open(Some(rec.clone()), format!("f{i}"), true).unwrap();
        }
        assert!(s.frames().has_room().is_err());
        assert_eq!(s.close_all(), crate::miniapps::host::MAX_FRAMES);
        assert_eq!(s.frame_count(), 0);
        assert!(s.frames().has_room().is_ok());
        assert_eq!(s.close_all(), 0);
    }

    #[test]
    fn seal_and_open_calls() {
        let ctx = json!({"channel_id":"c1","epoch":3,"install_id":"inst1","session_id":"s1","kind":"event","author_user_id":"u1","author_device_id":"d1","client_event_id":"x1"});
        let k = || Some(Zeroizing::new([7u8; 32]));
        let sk = SigningKey::from_bytes(&[1; 32]);
        let s = seal_call(&[json!({"ctx": ctx, "type": "move", "body": {"a": 1}})], |_, _| k(), || Some(sk.clone()));
        assert_eq!(s["ok"], true);
        let o = open_call(&[json!({"ctx": ctx, "sealed": s["value"], "author_identity_pub_b64": B64.encode(sk.verifying_key().to_bytes())})], |c, e| {
            assert_eq!((c, e), ("c1", 3));
            k()
        });
        assert_eq!(o["value"], json!({"type": "move", "body": {"a": 1}}));
        assert_eq!(seal_call(&[json!({"ctx": ctx, "type": "t"})], |_, _| None, || None)["code"], "MINIAPP_NO_KEY");
    }
}
