//! Google Drive backup: the host side of `electron/googleDriveAuth.ts` and the
//! `gdrive:*` IPC handlers in `electron/main.ts`. The Drive logic itself is
//! `cl_host::drive` (tested there).
//!
//! OAuth is RFC 8252 loopback with PKCE S256 and a random `state`. A
//! one-shot HTTP server on 127.0.0.1 (port picked by the OS) receives the
//! redirect, and the system browser shows Google's consent screen. Tokens live
//! in the vault under Electron's `oauth:google:*` names. None of those names
//! is in `RENDERER_SECURE_KEYS`, so the renderer can never read a token, and
//! no action returns one.
//!
//! The client id/secret are compiled in from CI (`GOOGLE_DRIVE_CLIENT_ID` /
//! `GOOGLE_DRIVE_CLIENT_SECRET`, the same secrets Electron's release build
//! uses). A runtime env var of the same name overrides them. For installed apps
//! Google documents that the secret is not secret: the loopback redirect is
//! what binds the flow. A build without them has Drive turned off.

use crate::Shared;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64URL;
use base64::Engine as _;
use cl_host::drive::{self, DriveApi, DriveDeps, UreqHttp};
use cl_host::files::Op;
use cl_host::oauth_callback::{self, Callback};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

const K_REFRESH: &str = "oauth:google:refresh_token";
const K_ACCESS: &str = "oauth:google:access_token";
/// Milliseconds since the epoch (Electron stores an ISO string; this vault is Next's own).
const K_EXPIRY: &str = "oauth:google:token_expiry";
const K_EMAIL: &str = "oauth:google:account_email";
const K_NAME: &str = "oauth:google:account_name";
const K_FOLDER: &str = "oauth:google:folder_id";
const ALL_KEYS: [&str; 6] = [K_REFRESH, K_ACCESS, K_EXPIRY, K_EMAIL, K_NAME, K_FOLDER];

const OAUTH_TIMEOUT: Duration = Duration::from_secs(10 * 60);

fn credential(env: &str, built: Option<&'static str>) -> String {
    std::env::var(env).ok().filter(|v| !v.is_empty()).or(built.map(str::to_owned)).unwrap_or_default()
}
fn client_id() -> String {
    credential("GOOGLE_DRIVE_CLIENT_ID", option_env!("GOOGLE_DRIVE_CLIENT_ID"))
}
fn client_secret() -> String {
    credential("GOOGLE_DRIVE_CLIENT_SECRET", option_env!("GOOGLE_DRIVE_CLIENT_SECRET"))
}
pub fn is_configured() -> bool {
    !client_id().is_empty() && !client_secret().is_empty()
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn vault_get(engine: &Shared, k: &str) -> Option<String> {
    engine.lock().ok()?.vault.get(k).map(str::to_owned)
}
fn vault_set(engine: &Shared, k: &str, v: &str) -> Result<(), String> {
    engine.lock().map_err(|_| "engine poisoned".to_string())?.vault.set(k, v).map_err(|e| e.to_string())
}

fn agent() -> ureq::Agent {
    cl_host::net::agent_builder().redirects(0).timeout(Duration::from_secs(30)).build()
}

/// A Google OAuth endpoint's JSON answer, error statuses included. The body is
/// never put in an error message: it can carry token material.
fn google_json(res: Result<ureq::Response, ureq::Error>) -> Result<Value, String> {
    let r = match res {
        Ok(r) | Err(ureq::Error::Status(_, r)) => r,
        Err(e) => return Err(format!("Google request failed: {}", e.kind())),
    };
    let status = r.status();
    let mut raw = Vec::new();
    let _ = r.into_reader().take(1 << 20).read_to_end(&mut raw);
    serde_json::from_slice(&raw).map_err(|_| format!("Google returned non-JSON response (status {status}, {} bytes)", raw.len()))
}

fn google_post(path: &str, form: &[(&str, &str)]) -> Result<Value, String> {
    google_json(agent().post(&format!("https://oauth2.googleapis.com{path}")).send_form(form))
}

/// Best-effort revoke of one token at Google (it may already be gone).
fn revoke_google_token(token: &str) {
    let _ = agent().post(&format!("https://oauth2.googleapis.com/revoke?token={}", drive::encode_component(token))).send_bytes(&[]);
}

static REFRESH_LOCK: Mutex<()> = Mutex::new(());

/// A valid access token, refreshed when within 5 minutes of expiry.
fn access_token(engine: &Shared) -> Result<String, String> {
    let _one_at_a_time = REFRESH_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let expiry: Option<u64> = vault_get(engine, K_EXPIRY).and_then(|s| s.parse().ok());
    let cached = vault_get(engine, K_ACCESS).filter(|s| !s.is_empty());
    let refresh = vault_get(engine, K_REFRESH).filter(|s| !s.is_empty());
    let needs_refresh = cached.is_none() || expiry.is_none_or(|e| now_ms() + 5 * 60_000 > e);
    let Some(refresh) = refresh else {
        return match cached {
            Some(c) if !needs_refresh => Ok(c),
            _ => Err("Google Drive not linked".into()),
        };
    };
    if let (Some(c), false) = (&cached, needs_refresh) {
        return Ok(c.clone());
    }
    let (id, secret) = (client_id(), client_secret());
    let resp = google_post("/token", &[("client_id", &id), ("client_secret", &secret), ("refresh_token", &refresh), ("grant_type", "refresh_token")])?;
    if let Some(err) = resp.get("error").and_then(Value::as_str) {
        let desc = resp.get("error_description").and_then(Value::as_str).unwrap_or(err).to_owned();
        // Only a permanent revocation unlinks; a transient failure keeps the link.
        if err == "invalid_grant" || err == "unauthorized_client" {
            revoke_tokens(engine);
            return Err(format!("Google Drive token revoked — please re-link: {desc}"));
        }
        return Err(format!("Google Drive token refresh failed: {desc}"));
    }
    let token = resp.get("access_token").and_then(Value::as_str).ok_or("Google Drive token refresh failed: no access token")?.to_owned();
    let expires_in = resp.get("expires_in").and_then(Value::as_u64).unwrap_or(3600);
    vault_set(engine, K_ACCESS, &token)?;
    vault_set(engine, K_EXPIRY, &(now_ms() + expires_in.saturating_sub(60) * 1000).to_string())?;
    Ok(token)
}

/// Revoke at Google (best effort) and forget every stored credential.
fn revoke_tokens(engine: &Shared) {
    if let Some(t) = vault_get(engine, K_REFRESH).or_else(|| vault_get(engine, K_ACCESS)).filter(|t| !t.is_empty()) {
        revoke_google_token(&t);
    }
    if let Ok(mut e) = engine.lock() {
        let _ = e.vault.batch(|v| {
            for k in ALL_KEYS {
                let _ = v.delete(k);
            }
        });
    }
}

/// Link status without any network call.
fn linked_account(engine: &Shared) -> Value {
    let Ok(e) = engine.lock() else { return json!({ "linked": false }) };
    let g = |k| e.vault.get(k).filter(|s| !s.is_empty()).map(str::to_owned);
    let has_refresh = g(K_REFRESH).is_some();
    let has_valid_access = g(K_ACCESS).is_some() && g(K_EXPIRY).and_then(|s| s.parse::<u64>().ok()).is_some_and(|x| now_ms() < x);
    if !has_refresh && !has_valid_access {
        return json!({ "linked": false });
    }
    let email = g(K_EMAIL).unwrap_or_default();
    let name = g(K_NAME).unwrap_or_else(|| if email.is_empty() { "Google Account".into() } else { email.clone() });
    json!({ "linked": true, "email": email, "name": name })
}

/// A newer sign-in replaces an older one still waiting on its browser tab.
static OAUTH_GEN: AtomicU64 = AtomicU64::new(0);

fn page(req: tiny_http::Request, status: u16, success: bool, heading: &str, body: &str) {
    let html = drive::callback_page(success, heading, body);
    let ct = tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"text/html; charset=utf-8"[..]).unwrap();
    let _ = req.respond(tiny_http::Response::from_data(html.into_bytes()).with_status_code(status).with_header(ct));
}

fn start_oauth(engine: &Shared) -> Result<Value, String> {
    if !is_configured() {
        return Err("Google Drive backup is not configured in this build (no OAuth client ID).".into());
    }
    let gen = OAUTH_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let mut rnd = [0u8; 48];
    rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut rnd);
    let verifier = B64URL.encode(&rnd[..32]);
    let challenge = B64URL.encode(Sha256::digest(verifier.as_bytes()));
    let state: String = rnd[32..].iter().map(|b| format!("{b:02x}")).collect();

    let server = tiny_http::Server::http("127.0.0.1:0").map_err(|e| format!("Could not start the sign-in listener: {e}"))?;
    let port = server.server_addr().to_ip().map(|a| a.port()).ok_or("Could not start the sign-in listener")?;
    let redirect = format!("http://127.0.0.1:{port}/callback");
    let mut auth = url::Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap();
    auth.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &client_id())
        .append_pair("redirect_uri", &redirect)
        .append_pair("scope", drive::OAUTH_SCOPE)
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent")
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", &state);
    crate::open_in_browser(auth.as_str())?;
    cl_host::hlog!("drive: sign-in opened in the browser (listener on 127.0.0.1:{port})");

    let deadline = Instant::now() + OAUTH_TIMEOUT;
    let code = loop {
        if OAUTH_GEN.load(Ordering::SeqCst) != gen {
            return Err("Google sign-in was restarted".into());
        }
        if Instant::now() > deadline {
            return Err("OAuth flow timed out after 10 minutes".into());
        }
        let Ok(Some(req)) = server.recv_timeout(Duration::from_millis(500)) else { continue };
        if *req.method() != tiny_http::Method::Get {
            let _ = req.respond(tiny_http::Response::empty(405));
            continue;
        }
        let host = req.headers().iter().find(|h| h.field.equiv("Host")).map(|h| h.value.as_str().to_owned());
        match oauth_callback::classify(host.as_deref(), req.url(), port, &state) {
            Callback::BadHost => {
                let _ = req.respond(tiny_http::Response::empty(421));
            }
            Callback::NotFound => {
                let _ = req.respond(tiny_http::Response::from_string("Not found").with_status_code(404));
            }
            // Not the answer to this sign-in: say so and keep waiting for the real one.
            Callback::BadState => {
                cl_host::hlog!("drive: ignored a callback with a wrong or missing state");
                page(req, 400, false, "Authorization failed", "Something did not match up. Close this tab and try connecting again from Cipherline.");
            }
            Callback::Denied(err) => {
                page(req, 200, false, "Authorization denied", "You can close this tab and return to Cipherline.");
                return Err(format!("OAuth denied: {err}"));
            }
            Callback::Code(code) => {
                page(req, 200, true, "Cipherline connected to Google Drive", "You can close this tab and return to Cipherline.");
                break code;
            }
        }
    };
    drop(server);

    let (id, secret) = (client_id(), client_secret());
    let tok = google_post(
        "/token",
        &[("code", &code), ("client_id", &id), ("client_secret", &secret), ("redirect_uri", &redirect), ("grant_type", "authorization_code"), ("code_verifier", &verifier)],
    )?;
    if let Some(err) = tok.get("error").and_then(Value::as_str) {
        return Err(format!("Token exchange failed: {}", tok.get("error_description").and_then(Value::as_str).unwrap_or(err)));
    }
    // Continue pressed with the Drive box unticked: don't keep a token that can't reach Drive.
    if !drive::drive_access_was_granted(tok.get("scope").unwrap_or(&Value::Null)) {
        if let Some(stray) = tok.get("refresh_token").or(tok.get("access_token")).and_then(Value::as_str) {
            revoke_google_token(stray);
        }
        return Err(drive::DRIVE_ACCESS_NOT_GRANTED_MESSAGE.into());
    }
    let access = tok.get("access_token").and_then(Value::as_str).ok_or("Token exchange failed: no access token")?.to_owned();
    let expires_in = tok.get("expires_in").and_then(Value::as_u64).unwrap_or(3600);
    let info = google_json(agent().get("https://www.googleapis.com/oauth2/v3/userinfo").set("Authorization", &format!("Bearer {access}")).call())?;
    let email = info.get("email").and_then(Value::as_str).unwrap_or("").to_owned();
    let name = info.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).map(str::to_owned).unwrap_or_else(|| email.clone());

    let mut e = engine.lock().map_err(|_| "engine poisoned".to_string())?;
    e.vault
        .batch(|v| -> Result<(), String> {
            let mut set = |k: &str, val: &str| v.set(k, val).map_err(|x| x.to_string());
            set(K_ACCESS, &access)?;
            set(K_EXPIRY, &(now_ms() + expires_in.saturating_sub(60) * 1000).to_string())?;
            set(K_EMAIL, &email)?;
            set(K_NAME, &name)?;
            if let Some(r) = tok.get("refresh_token").and_then(Value::as_str) {
                set(K_REFRESH, r)?;
            }
            Ok(())
        })
        .map_err(|x| x.to_string())??;
    cl_host::hlog!("drive: linked (refresh token {})", if tok.get("refresh_token").is_some() { "stored" } else { "not returned" });
    Ok(json!({ "email": email, "name": name }))
}

// ── the gdrive:* actions ────────────────────────────────────────────────

static API: OnceLock<DriveApi> = OnceLock::new();

fn api(engine: &Shared) -> &'static DriveApi {
    API.get_or_init(|| {
        let (e1, e2, e3) = (engine.clone(), engine.clone(), engine.clone());
        DriveApi::new(DriveDeps {
            http: Box::new(UreqHttp::new()),
            token: Box::new(move || access_token(&e1)),
            get_trusted: Box::new(move || vault_get(&e2, K_FOLDER)),
            set_trusted: Box::new(move |id| {
                let _ = vault_set(&e3, K_FOLDER, id);
            }),
            now_ms: Box::new(now_ms),
            sleep: Box::new(std::thread::sleep),
        })
    })
}

/// `driveOptStr`: undefined/null → None, a non-string → error.
fn opt_str(v: Option<&Value>, what: &str) -> Result<Option<String>, String> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        _ => Err(format!("Invalid {what}")),
    }
}
fn plain_id(v: &str) -> bool {
    !v.is_empty() && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
fn plain_backup_name(v: &str) -> bool {
    !v.contains('/') && !v.contains('\\') && !v.contains("..") && v.ends_with(".enc")
}

/// Progress events at most every 100 ms (and always the last one).
fn progress_emitter(app: &AppHandle, kind: &'static str) -> impl Fn(u64, u64) {
    let app = app.clone();
    let last = Mutex::new(Instant::now() - Duration::from_secs(1));
    move |done, total| {
        let mut l = last.lock().unwrap();
        if done >= total || l.elapsed() > Duration::from_millis(100) {
            *l = Instant::now();
            let _ = app.emit_to("main", "cl:gdrive-progress", json!({ "kind": kind, "done": done, "total": total }));
        }
    }
}

pub fn action(app: &AppHandle, engine: &Shared, action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    if !action.starts_with("gdrive") {
        return None;
    }
    let a = |i: usize| args.get(i).unwrap_or(&Value::Null);
    let r = (|| -> Result<Value, String> {
        match action {
            "gdriveAuthStart" => start_oauth(engine),
            "gdriveAuthStatus" => Ok(linked_account(engine)),
            "gdriveDisconnect" => {
                revoke_tokens(engine);
                cl_host::hlog!("drive: disconnected");
                Ok(Value::Null)
            }
            "gdriveResolveFolder" => {
                let create = a(1).as_bool().ok_or("Invalid arguments")?;
                api(engine).resolve_folder(opt_str(args.first(), "Drive folder id")?.as_deref(), create)
            }
            "gdriveEnsureFolder" => Ok(json!({ "folderId": api(engine).ensure_folder()? })),
            "gdriveResolveBackupTarget" => api(engine).resolve_backup_target(opt_str(args.first(), "Drive folder id")?.as_deref(), a(1)),
            "gdriveLocateBackup" => api(engine).locate_backup(opt_str(args.first(), "Drive folder id")?.as_deref(), opt_str(args.get(1), "backup file name")?.as_deref()),
            "gdriveStatFile" => api(engine).stat_file(a(0)),
            "gdriveFindFile" => Ok(api(engine).find_file(a(0), a(1))?.map(|f| f.to_json()).unwrap_or(Value::Null)),
            "gdriveListFolder" => Ok(Value::Array(api(engine).list_folder(a(0))?.iter().map(|f| f.to_json()).collect())),
            "gdriveDeleteFolderFiles" => api(engine).delete_folder_files(a(0), a(1)),
            "gdriveUploadFile" => {
                let folder = a(0).as_str().filter(|s| plain_id(s)).ok_or("Invalid Drive folder id")?;
                let existing = match a(3) {
                    Value::Null => None,
                    Value::String(s) if plain_id(s) => Some(s.as_str()),
                    _ => return Err("Invalid Drive file id".into()),
                };
                let name = a(1).as_str().filter(|s| plain_backup_name(s)).ok_or("Invalid backup filename")?;
                let path = a(2).as_str().filter(|s| !s.is_empty()).ok_or("Invalid path")?;
                let source = engine.lock().map_err(|_| "engine poisoned".to_string())?.fs().assert_path(Op::DriveUpload, path)?;
                let api = api(engine);
                // The gate runs before a single byte moves.
                api.check_upload(a(0), a(1), a(3))?;
                let t0 = Instant::now();
                let r = api.upload_resumable(folder, name, &source, existing, &progress_emitter(app, "upload"));
                cl_host::hlog!("drive: upload {} in {} ms", if r.is_ok() { "verified" } else { "failed" }, t0.elapsed().as_millis());
                r
            }
            "gdriveDownloadFile" => {
                let id = a(0).as_str().filter(|s| plain_id(s)).ok_or("Invalid Drive file id")?;
                let name = a(1).as_str().filter(|s| plain_backup_name(s)).ok_or("Invalid backup filename")?;
                let api = api(engine);
                api.check_download(a(0), a(1))?;
                let dir = engine.lock().map_err(|_| "engine poisoned".to_string())?.fs().backup_staging_dir()?;
                let dest = dir.join(name);
                let t0 = Instant::now();
                let size = api.download_to_path(id, &dest, drive::MAX_DRIVE_BACKUP_BYTES, &progress_emitter(app, "download"))?;
                cl_host::hlog!("drive: downloaded {size} bytes in {} ms", t0.elapsed().as_millis());
                Ok(json!({ "path": dest.to_string_lossy(), "size": size }))
            }
            _ => Err(format!("unknown action {action}")),
        }
    })();
    if let Err(e) = &r {
        cl_host::hlog!("drive: {action} failed: {e}");
    }
    Some(r)
}
