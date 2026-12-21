//! "Import from Discord", host side: Electron's `discord-import:*` IPC (`registerDiscordImportIpc`).
//! The logic is `cl_host::discord_import` (tested there); this is the vault-backed store and the actions.
//!
//! The user's Discord BOT token lives in the vault under `discordImport.bot` (the same key and JSON shape as
//! Electron's SecureStore, so it is encrypted at rest and `RENDERER_SECURE_KEYS` does not list it: the page can
//! never read it back). No action returns it, and it is never logged: this file logs the action name and the
//! outcome code only.
//!
//! Every action runs on the blocking pool (`cl_host` is `spawn_blocking`), so a long snapshot or history read does
//! not hold the UI, and `discordImportCancel` can run while it is in flight.

use cl_host::discord_import::client::{ClientConfig, SystemClock};
use cl_host::discord_import::handlers::{DiscordImport, KeyValueStore};
use cl_host::discord_import::http::UreqFetcher;
use cl_host::discord_import::quit_guard::QuitGuard;
use serde_json::Value;
use std::sync::{Arc, Mutex, OnceLock};

type Shared = Arc<Mutex<cl_host::bridge::Engine>>;

/// The vault as the importer's key-value store.
struct VaultStore(Shared);

impl KeyValueStore for VaultStore {
    fn ready(&self) -> bool {
        self.0.lock().map(|e| !e.vault.is_locked()).unwrap_or(false)
    }
    fn get(&self, key: &str) -> Option<String> {
        self.0.lock().ok()?.vault.get(key).map(str::to_owned)
    }
    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        self.0.lock().map_err(|_| "engine poisoned".to_string())?.vault.set(key, value).map_err(|e| e.to_string())
    }
    fn delete(&self, key: &str) -> Result<(), String> {
        self.0.lock().map_err(|_| "engine poisoned".to_string())?.vault.delete(key).map_err(|e| e.to_string())
    }
}

static IMPORT: OnceLock<DiscordImport> = OnceLock::new();

/// Whether the page reports a background import ("An import is running - quit anyway?"): read by the window's
/// close and the tray's Quit in `main.rs`, cleared when the page reloads.
pub(crate) static QUIT_GUARD: QuitGuard = QuitGuard::new();

fn importer(engine: &Shared) -> &'static DiscordImport {
    IMPORT.get_or_init(|| {
        DiscordImport::new(Arc::new(VaultStore(engine.clone())), ClientConfig::new(Arc::new(UreqFetcher), Arc::new(SystemClock))).with_running_hook(Arc::new(|running| QUIT_GUARD.set_running(running)))
    })
}

pub fn action(engine: &Shared, action: &str, args: &[Value]) -> Option<Result<Value, String>> {
    if !action.starts_with("discordImport") {
        return None;
    }
    let input = args.first().unwrap_or(&Value::Null);
    let d = importer(engine);
    let out = match action {
        "discordImportStatus" => d.status(),
        "discordImportConnect" => d.connect(input),
        "discordImportCheckApp" => d.check_app(),
        "discordImportForget" => d.forget(),
        "discordImportListGuilds" => d.list_guilds(),
        "discordImportSnapshot" => d.snapshot(input),
        "discordImportImage" => d.image(input),
        "discordImportCancel" => d.cancel(),
        "discordImportHistory" => d.history(input),
        "discordImportMedia" => d.media(input),
        "discordImportSetRunning" => d.set_running(input),
        _ => return Some(Err(format!("unknown action {action}"))),
    };
    // Fixed words only: the action and the outcome code from the importer's own table.
    if action != "discordImportStatus" {
        let code = out.get("error").and_then(|e| e.get("code")).and_then(Value::as_str).unwrap_or("ok");
        cl_host::hlog!("discord-import: {action} -> {code}");
    }
    Some(Ok(out))
}
