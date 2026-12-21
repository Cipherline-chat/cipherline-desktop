//! The importer's request handlers: `electron/discord-import/ipc.ts` without Electron.
//!
//! Each method takes the renderer's payload as a [`serde_json::Value`] and returns the exact JSON the
//! preload bridge returned: `{ ok: true, ... }` or `{ ok: false, error: { code, message, retryAfterMs? } }`.
//! The store and the HTTP layer are injected so the whole contract is unit-tested with no vault and no network.
//!
//! Token safety:
//! - the bot token is stored ONLY via the injected store (the encrypted vault) and sent ONLY to
//!   discord.com in an `Authorization: Bot` header;
//! - no handler ever returns it: `status` says whether one is saved and the bot's name, nothing more;
//! - failures return a controlled `{ code, message }` (the message is redacted again on the way out),
//!   never a raw error.

use super::client::{Cancel, ClientConfig, DiscordApiError, DiscordClient, ErrorKind};
use super::history::{fetch_channel_pins, fetch_channel_window, fetch_media_by_ref, fetch_reactors, history_hidden_from_bot, sniff_mime, ImportMessage, MediaRegistry, ReadGaps, WindowOpts, REACTION_FETCH_BUDGET_PER_CHANNEL};
use super::redact::{is_snowflake, normalize_bot_token, redact_text};
use super::snapshot::{fetch_guild_image, fetch_guild_snapshot, ImageRefs, ImageRequest};
use super::util::{is_true, num, safe_int, thousands, to_int32};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use zeroize::Zeroizing;

/// The vault key. Excluded from backups on purpose (backupRegistry.ts).
pub const DISCORD_BOT_STORE_KEY: &str = "discordImport.bot";

/// The encrypted store the token lives in (the vault in the host, a map in tests).
pub trait KeyValueStore: Send + Sync {
    /// `store.status() === 'ok'`: false while the vault is locked.
    fn ready(&self) -> bool;
    fn get(&self, key: &str) -> Option<String>;
    fn set(&self, key: &str, value: &str) -> Result<(), String>;
    fn delete(&self, key: &str) -> Result<(), String>;
}

/// Application flags (Discord docs, "Application Flags"). The `_LIMITED` variant is what an unverified bot gets.
pub mod app_flags {
    pub const GATEWAY_GUILD_MEMBERS: i32 = 1 << 14;
    pub const GATEWAY_GUILD_MEMBERS_LIMITED: i32 = 1 << 15;
    pub const GATEWAY_MESSAGE_CONTENT: i32 = 1 << 18;
    pub const GATEWAY_MESSAGE_CONTENT_LIMITED: i32 = 1 << 19;
}

/// The bot's application, read FROM THE TOKEN (`GET /oauth2/applications/@me`). `id` is the OAuth2 client_id the
/// invite link must carry; for old applications the bot user id differs from the application id.
#[derive(Debug, Clone, PartialEq)]
pub struct AppInfo {
    pub id: String,
    pub name: String,
    /// Privileged intents switched on in the Developer Portal (Bot page).
    pub message_content: bool,
    pub members: bool,
}

impl AppInfo {
    pub fn to_json(&self) -> Value {
        json!({ "id": self.id, "name": self.name, "intents": { "messageContent": self.message_content, "members": self.members } })
    }
}

/// `(messageContent, members)` from the application flags; anything but a non-negative integer is 0.
pub fn intents_from_flags(flags: Option<&Value>) -> (bool, bool) {
    let f = num(flags).filter(|f| f.fract() == 0.0 && *f >= 0.0).unwrap_or(0.0);
    let bits = to_int32(f);
    (
        bits & (app_flags::GATEWAY_MESSAGE_CONTENT | app_flags::GATEWAY_MESSAGE_CONTENT_LIMITED) != 0,
        bits & (app_flags::GATEWAY_GUILD_MEMBERS | app_flags::GATEWAY_GUILD_MEMBERS_LIMITED) != 0,
    )
}

struct StoredBot {
    token: Zeroizing<String>,
    bot_id: String,
    bot_name: String,
    app: Option<AppInfo>,
}

impl StoredBot {
    /// `JSON.stringify(StoredBot)`: the shape (and key order) Electron's SecureStore holds.
    fn to_json_string(&self) -> String {
        let mut o = Map::new();
        o.insert("token".into(), json!(self.token.as_str()));
        o.insert("botId".into(), json!(self.bot_id));
        o.insert("botName".into(), json!(self.bot_name));
        if let Some(a) = &self.app {
            o.insert("app".into(), a.to_json());
        }
        Value::Object(o).to_string()
    }
}

fn failure_with(code: &str, message: &str, token: Option<&str>, retry_after_ms: Option<i64>) -> Value {
    let mut e = Map::new();
    e.insert("code".into(), json!(code));
    e.insert("message".into(), json!(redact_text(message, token)));
    if let Some(ms) = retry_after_ms.filter(|ms| *ms != 0) {
        e.insert("retryAfterMs".into(), json!(ms));
    }
    json!({ "ok": false, "error": Value::Object(e) })
}

fn failure(code: &str, message: &str, token: Option<&str>) -> Value {
    failure_with(code, message, token, None)
}

/// Plain-words messages for each failure; never Discord's free text.
pub fn describe_error(e: &DiscordApiError, token: Option<&str>) -> Value {
    match e.kind {
        ErrorKind::InvalidToken => failure("invalid_token", "Discord says that token is not valid. Copy it again from the Bot page, or reset it there.", token),
        // 50001 Missing Access / 50013 Missing Permissions: the bot is in the server without Administrator, or was
        // kicked. Both are fixed the same way: approve the invite link again.
        ErrorKind::Forbidden if matches!(e.discord_code, Some(50001 | 50013)) => failure(
            "missing_access",
            "The bot can\u{2019}t see all of that server (Discord says \u{201C}Missing Access\u{201D}). It needs Administrator: open the invite link again, pick the server and approve it. If you removed the bot, that adds it back.",
            token,
        ),
        ErrorKind::Forbidden => failure("forbidden", "Discord won\u{2019}t let the bot read that. Open the invite link again and approve it with Administrator, then try again.", token),
        ErrorKind::NotFound => failure("not_found", "Discord could not find that. Is the bot still in the server? Open the invite link again to add it back.", token),
        ErrorKind::MembersIntent => failure(
            "members_intent",
            "Turn on \"Server Members Intent\" for your bot, then try again: Discord Developer Portal, your application, Bot, Privileged Gateway Intents. Cipherline needs the member list to give everyone their roles when they join.",
            token,
        ),
        ErrorKind::RateLimited => failure_with("rate_limited", "Discord is asking us to slow down. Wait a moment and try again.", token, e.retry_after_ms),
        ErrorKind::Aborted => failure("aborted", "Cancelled.", token),
        ErrorKind::Timeout => failure("timeout", "Discord did not answer in time. Check your connection and try again.", token),
        ErrorKind::Network => failure("network", "Could not reach Discord. Check your connection and try again.", token),
        ErrorKind::Server => failure("discord_down", "Discord is having trouble right now. Try again in a minute.", token),
        ErrorKind::TooLarge => failure("too_large", "This file is too large to bring over.", token),
        ErrorKind::InvalidResponse => failure("invalid_response", "Discord sent something we could not read.", token),
    }
}

/// Where a channel read failed: the read step, for the report and the beta diagnostics event (with Discord's HTTP
/// status and the error class, labels and numbers only, never text from Discord, a name or an id).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadStep {
    Read,
    Probe,
    Pins,
    Reactions,
    Media,
}

impl ReadStep {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Probe => "probe",
            Self::Pins => "pins",
            Self::Reactions => "reactions",
            Self::Media => "media",
        }
    }
}

fn with_read_context(mut f: Value, step: ReadStep, status: Option<u16>, error_name: &str) -> Value {
    if let Some(e) = f.get_mut("error").and_then(Value::as_object_mut) {
        e.insert("step".into(), json!(step.as_str()));
        if let Some(s) = status {
            e.insert("status".into(), json!(s));
        }
        e.insert("errorName".into(), json!(error_name));
    }
    f
}

/// `describe_error` for a channel read: the same words, plus where it failed (step, Discord's status, the error class).
pub fn describe_read_error(e: &DiscordApiError, step: ReadStep, token: Option<&str>) -> Value {
    with_read_context(describe_error(e, token), step, e.status, &format!("discord_{}", e.kind.as_str()))
}

/// A bug of ours (a panic while reading a channel), not Discord: say so in plain words instead of blaming the
/// connection; the class goes to diagnostics. Never the panic's own text.
pub fn internal_failure(step: ReadStep, token: Option<&str>) -> Value {
    with_read_context(
        failure(
            "internal",
            "Cipherline ran into a problem of its own while reading this from Discord (not your connection or Discord). Try again; if it keeps happening, update Cipherline.",
            token,
        ),
        step,
        None,
        "Panic",
    )
}

fn unknown_failure(token: Option<&str>) -> Value {
    failure("unknown", "Something went wrong talking to Discord.", token)
}

/// Strict payload checks: a plain object with known keys only.
fn plain<'a>(input: &'a Value, keys: &[&str]) -> Option<&'a Map<String, Value>> {
    let o = input.as_object()?;
    o.keys().all(|k| keys.contains(&k.as_str())).then_some(o)
}

/// `ADMINISTRATOR`, the one permission the invite asks for.
const ADMINISTRATOR: u128 = 8;

fn admin_of(permissions: Option<&Value>, owner: bool) -> Value {
    if owner {
        return json!(true);
    }
    match permissions.and_then(Value::as_str).filter(|p| (1..=30).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit())) {
        Some(p) => json!(p.parse::<u128>().map(|v| v & ADMINISTRATOR == ADMINISTRATOR).unwrap_or(false)),
        None => Value::Null,
    }
}

/// Without Message Content Intent Discord still returns messages, but with empty text, no attachments, no
/// embeds. Two or more messages that are ALL completely empty can only mean that (a single one could be an odd
/// message type, so one is not enough to refuse).
pub fn looks_like_no_message_content(messages: &[ImportMessage]) -> bool {
    messages.len() >= 2 && messages.iter().all(|m| m.content.is_empty() && m.files.is_empty() && m.embeds.is_empty() && m.stickers.is_empty() && m.poll.is_none())
}

fn chars(v: &str, max: usize) -> String {
    v.chars().take(max).collect()
}

pub struct DiscordImport {
    store: Arc<dyn KeyValueStore>,
    cfg: ClientConfig,
    inflight: Mutex<Cancel>,
    /// Remembered per guild after a snapshot, so image requests cannot name arbitrary URLs.
    refs: Mutex<HashMap<String, Arc<ImageRefs>>>,
    /// File / avatar refs handed to the renderer -> the (signed) Discord URL. Never leaves the host.
    media: MediaRegistry,
    /// An import started / stopped running in the renderer (the quit guard asks before quitting).
    on_running_change: Option<Arc<dyn Fn(bool) + Send + Sync>>,
}

impl DiscordImport {
    pub fn new(store: Arc<dyn KeyValueStore>, cfg: ClientConfig) -> Self {
        Self { store, cfg, inflight: Mutex::new(Cancel::new()), refs: Mutex::new(HashMap::new()), media: MediaRegistry::new(), on_running_change: None }
    }

    /// Where `set_running` reports to (`onRunningChange` in Electron's `DiscordImportDeps`).
    pub fn with_running_hook(mut self, hook: Arc<dyn Fn(bool) + Send + Sync>) -> Self {
        self.on_running_change = Some(hook);
        self
    }

    fn signal(&self) -> Cancel {
        self.inflight.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }

    /// Abort whatever Discord requests are in flight; later calls get a fresh signal.
    fn abort_inflight(&self) {
        let mut g = self.inflight.lock().unwrap_or_else(|p| p.into_inner());
        g.cancel();
        *g = Cancel::new();
    }

    fn refs_for(&self, guild_id: &str) -> Option<Arc<ImageRefs>> {
        self.refs.lock().unwrap_or_else(|p| p.into_inner()).get(guild_id).cloned()
    }

    fn client(&self, token: &str) -> DiscordClient {
        DiscordClient::new(token, self.cfg.clone())
    }

    fn load(&self) -> Option<StoredBot> {
        let raw = self.store.get(DISCORD_BOT_STORE_KEY).filter(|r| !r.is_empty())?;
        let p: Value = serde_json::from_str(&raw).ok()?;
        let token = Zeroizing::new(p.get("token")?.as_str()?.to_owned());
        let bot_id = p.get("botId")?.as_str()?.to_owned();
        let bot_name = p.get("botName")?.as_str()?.to_owned();
        let app = p.get("app").and_then(|a| {
            let intents = a.get("intents");
            let (mc, mem) = (intents.and_then(|i| i.get("messageContent")), intents.and_then(|i| i.get("members")));
            if !is_snowflake(a.get("id")) || !a.get("name")?.is_string() || !mc?.is_boolean() || !mem?.is_boolean() {
                return None;
            }
            Some(AppInfo { id: a["id"].as_str()?.to_owned(), name: a["name"].as_str()?.to_owned(), message_content: is_true(mc), members: is_true(mem) })
        });
        Some(StoredBot { token, bot_id, bot_name, app })
    }

    /// `GET /oauth2/applications/@me`: the token's own application (a GET, like every call here).
    fn read_app(&self, c: &mut DiscordClient, cancel: &Cancel) -> Result<AppInfo, DiscordApiError> {
        let a = c.get_json("/oauth2/applications/@me", cancel)?;
        if !is_snowflake(a.get("id")) {
            return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "unreadable"));
        }
        let name = a.get("name").and_then(Value::as_str).filter(|n| !n.trim().is_empty()).map(|n| chars(n, 80)).unwrap_or_else(|| "your application".to_owned());
        let (message_content, members) = intents_from_flags(a.get("flags"));
        Ok(AppInfo { id: a["id"].as_str().unwrap_or_default().to_owned(), name, message_content, members })
    }

    /// What is saved. No network: a token saved before the application was recorded has `app: null` (see `check_app`).
    pub fn status(&self) -> Value {
        if !self.store.ready() {
            return json!({ "ok": true, "hasToken": false, "bot": null, "app": null, "storageReady": false });
        }
        let b = self.load();
        json!({
            "ok": true,
            "hasToken": b.is_some(),
            "bot": b.as_ref().map(|b| json!({ "id": b.bot_id, "name": b.bot_name })),
            "app": b.as_ref().and_then(|b| b.app.as_ref()).map(AppInfo::to_json),
            "storageReady": true,
        })
    }

    /// Re-read the bot's application from Discord: its id (for the invite link) and whether the privileged intents
    /// are on now (the user may have just switched them on). Updates what is saved.
    pub fn check_app(&self) -> Value {
        let Some(mut b) = self.load() else { return failure("no_token", "Add your bot token first.", None) };
        let cancel = self.signal();
        let token = b.token.clone();
        match self.read_app(&mut self.client(&token), &cancel) {
            Ok(app) => {
                b.app = Some(app.clone());
                let _ = self.store.set(DISCORD_BOT_STORE_KEY, &b.to_json_string()); // still usable this session
                json!({ "ok": true, "app": app.to_json() })
            }
            Err(e) => describe_error(&e, Some(token.as_str())),
        }
    }

    /// Validate with `GET /users/@me`, then (and only then) save.
    pub fn connect(&self, input: &Value) -> Value {
        let p = plain(input, &["token"]);
        let token = p.and_then(|p| normalize_bot_token(p.get("token")));
        let Some(token) = token.map(Zeroizing::new) else {
            return failure("bad_token", "That does not look like a bot token. It is a long string of letters, numbers, dots and dashes from the Bot page.", None);
        };
        if !self.store.ready() {
            return failure("storage_locked", "Secure storage is locked, so the token cannot be saved safely. Unlock it first.", Some(token.as_str()));
        }
        let cancel = self.signal();
        let run = || -> Result<Value, DiscordApiError> {
            let me = self.client(&token).get_json("/users/@me", &cancel)?;
            let unreadable = || DiscordApiError::new(ErrorKind::InvalidResponse, "unreadable");
            if !is_snowflake(me.get("id")) || !me.get("username").is_some_and(Value::is_string) {
                return Err(unreadable());
            }
            if !is_true(me.get("bot")) {
                return Ok(failure("not_a_bot", "That token belongs to a person, not a bot. Cipherline only works with a bot you create yourself, never a personal account token.", Some(token.as_str())));
            }
            let bot_name = chars(me["username"].as_str().unwrap_or_default(), 80);
            let bot_id = me["id"].as_str().unwrap_or_default().to_owned();
            // The invite link is built from THIS (never a typed id), so it always adds the token's own bot.
            let app = self.read_app(&mut self.client(&token), &cancel)?;
            let stored = StoredBot { token: token.clone(), bot_id: bot_id.clone(), bot_name: bot_name.clone(), app: Some(app.clone()) };
            if self.store.set(DISCORD_BOT_STORE_KEY, &stored.to_json_string()).is_err() {
                return Ok(unknown_failure(Some(token.as_str())));
            }
            Ok(json!({ "ok": true, "bot": { "id": bot_id, "name": bot_name }, "app": app.to_json() }))
        };
        run().unwrap_or_else(|e| describe_error(&e, Some(token.as_str())))
    }

    pub fn forget(&self) -> Value {
        self.abort_inflight();
        self.refs.lock().unwrap_or_else(|p| p.into_inner()).clear();
        self.media.clear();
        let _ = self.store.delete(DISCORD_BOT_STORE_KEY); // nothing stored
        json!({ "ok": true })
    }

    pub fn list_guilds(&self) -> Value {
        let Some(b) = self.load() else { return failure("no_token", "Add your bot token first.", None) };
        let cancel = self.signal();
        match self.client(&b.token).paginate_after("/users/@me/guilds", 200, &cancel, 50) {
            Ok(rows) => {
                let guilds: Vec<Value> = rows
                    .iter()
                    .filter(|g| is_snowflake(g.get("id")))
                    // A guild without a readable name is still listed: silently dropping rows is one way to tell a
                    // bot that IS in a server that it is in none.
                    .map(|g| {
                        let owner = is_true(g.get("owner"));
                        let name = g.get("name").and_then(Value::as_str).filter(|n| !n.trim().is_empty()).map(|n| chars(n, 100)).unwrap_or_else(|| "Unnamed server".to_owned());
                        json!({
                            "id": g["id"],
                            "name": name,
                            "owner": owner,
                            "hasIcon": g.get("icon").and_then(Value::as_str).is_some_and(|i| !i.is_empty()),
                            "admin": admin_of(g.get("permissions"), owner),
                        })
                    })
                    .collect();
                json!({ "ok": true, "guilds": guilds })
            }
            Err(e) => describe_error(&e, Some(b.token.as_str())),
        }
    }

    pub fn snapshot(&self, input: &Value) -> Value {
        let guild_id = plain(input, &["guildId"]).and_then(|p| p.get("guildId")).filter(|g| is_snowflake(Some(g))).and_then(Value::as_str);
        let Some(guild_id) = guild_id else { return failure("bad_request", "Pick a server first.", None) };
        let Some(b) = self.load() else { return failure("no_token", "Add your bot token first.", None) };
        let cancel = self.signal();
        match fetch_guild_snapshot(&mut self.client(&b.token), guild_id, &cancel) {
            Ok((snapshot, images)) => {
                self.refs.lock().unwrap_or_else(|p| p.into_inner()).insert(guild_id.to_owned(), Arc::new(images));
                json!({ "ok": true, "snapshot": serde_json::to_value(&snapshot).unwrap_or(Value::Null) })
            }
            Err(e) => describe_error(&e, Some(b.token.as_str())),
        }
    }

    pub fn image(&self, input: &Value) -> Value {
        let bad = || failure("bad_request", "Bad request.", None);
        let Some(p) = plain(input, &["guildId", "kind", "emojiId", "role", "stickerId"]) else { return bad() };
        let Some(guild_id) = p.get("guildId").filter(|g| is_snowflake(Some(g))).and_then(Value::as_str) else { return bad() };
        let others = |keep: &[&str]| ["emojiId", "role", "stickerId"].iter().any(|k| !keep.contains(k) && p.contains_key(*k));
        let req = match p.get("kind").and_then(Value::as_str) {
            Some("icon") if !others(&[]) => ImageRequest::Icon,
            Some("banner") if !others(&[]) => ImageRequest::Banner,
            Some("emoji") if is_snowflake(p.get("emojiId")) && !others(&["emojiId"]) => ImageRequest::Emoji { emoji_id: p["emojiId"].as_str().unwrap_or_default().to_owned() },
            // A role by the snapshot's small number: the Discord role id and icon hash come from what this guild's read remembered.
            Some("role_icon") if safe_int(p.get("role")).is_some_and(|r| r > 0 && r <= 1_000) && !others(&["role"]) => ImageRequest::RoleIcon { role: safe_int(p.get("role")).unwrap_or(0) },
            // A guild sticker by its Discord id: only one this guild's read kept is fetchable.
            Some("sticker") if is_snowflake(p.get("stickerId")) && !others(&["stickerId"]) => ImageRequest::Sticker { sticker_id: p["stickerId"].as_str().unwrap_or_default().to_owned() },
            _ => return bad(),
        };
        let b = self.load();
        let r = self.refs_for(guild_id);
        let Some(b) = b else { return failure("no_token", "Add your bot token first.", None) };
        let Some(r) = r else { return failure("bad_request", "Read the server first.", None) };
        let cancel = self.signal();
        match fetch_guild_image(&mut self.client(&b.token), guild_id, &r, &req, &cancel) {
            Ok(img) => {
                let mut o = Map::new();
                o.insert("ok".into(), json!(true));
                o.insert("mime".into(), json!(img.mime));
                o.insert("dataB64".into(), json!(B64.encode(&img.bytes)));
                if let Some(n) = img.note.filter(|n| !n.is_empty()) {
                    o.insert("note".into(), json!(n));
                }
                Value::Object(o)
            }
            Err(e) => describe_error(&e, Some(b.token.as_str())),
        }
    }

    /// One channel's history window (the larger of the last 1,000 messages and the last 30 days, at most 25,000)
    /// plus all its pins and who reacted, for the history import. `channel` is the SNAPSHOT channel number: the
    /// Discord channel id never leaves the host. Also returns role / channel names so mentions can be written as text.
    ///
    /// The messages are what matters: pins and who-reacted are extras on top, and a failure in either (Discord, or a
    /// bug of ours) costs only that extra, which the `notes` say. A channel Discord stops answering partway keeps
    /// its newest messages (`partial`); one odd message is left out and counted (`unreadable`).
    pub fn history(&self, input: &Value) -> Value {
        let bad = || failure("bad_request", "Bad request.", None);
        let Some(p) = plain(input, &["guildId", "channel"]) else { return bad() };
        let Some(guild_id) = p.get("guildId").filter(|g| is_snowflake(Some(g))).and_then(Value::as_str) else { return bad() };
        let Some(channel) = num(p.get("channel")).filter(|c| c.fract() == 0.0 && *c >= 0.0) else { return bad() };
        let b = self.load();
        let r = self.refs_for(guild_id);
        let Some(b) = b else { return failure("no_token", "Add your bot token first.", None) };
        let ch = r.as_ref().and_then(|r| r.channels.get(&(channel as i64)));
        let (Some(r), Some(ch)) = (&r, ch) else { return failure("bad_request", "Read the server first.", None) };
        let cancel = self.signal();
        let token = Some(b.token.as_str());
        let step = std::cell::Cell::new(ReadStep::Read);
        let run = || -> Result<Value, DiscordApiError> {
            let mut c = self.client(&b.token);
            let mut win = fetch_channel_window(&mut c, &ch.id, &self.media, &cancel, &WindowOpts::default())?;
            step.set(ReadStep::Probe);
            if win.read == 0 && history_hidden_from_bot(&mut c, &ch.id, &cancel)? {
                return Ok(failure(
                    "history_hidden",
                    "Discord sent no messages for this channel, but it has some: the bot can\u{2019}t read its history. Give the bot Administrator (or Read Message History in this channel), then retry it.",
                    token,
                ));
            }
            if looks_like_no_message_content(&win.messages) {
                return Ok(failure(
                    "no_message_content",
                    "Discord sent this channel\u{2019}s messages without their text, which means Message Content Intent is off. Turn it on in the Developer Portal (your application, Bot page, Privileged Gateway Intents), press Save Changes, then try again.",
                    token,
                ));
            }
            // Pins and who-reacted are extras on top of the messages: if Discord refuses them, the messages still
            // come over and the report says what is missing (it used to drop the whole channel).
            let mut notes: Vec<String> = Vec::new();
            if win.stopped_early.is_some() {
                notes.push(format!("Discord stopped answering partway through, so only the newest {} messages came over. Older ones were left on Discord.", thousands(win.messages.len())));
            }
            if win.unreadable > 0 {
                let n = win.unreadable;
                notes.push(format!("{} message{} Discord sent could not be read and {} left out.", thousands(n), if n == 1 { "" } else { "s" }, if n == 1 { "was" } else { "were" }));
            }
            let mut pins: Vec<ImportMessage> = Vec::new();
            step.set(ReadStep::Pins);
            match fetch_channel_pins(&mut c, &ch.id, &self.media, &cancel) {
                Ok(v) => pins = v,
                Err(e) if e.kind == ErrorKind::Aborted => return Err(e),
                Err(_) => notes.push("Pinned messages could not be read from Discord, so pins were not copied.".to_owned()),
            }
            // Who reacted is decoration on top of the messages: NOTHING that goes wrong here (Discord, or a bug of
            // ours) may cost the channel. Emoji and counts stay.
            step.set(ReadStep::Reactions);
            let mut gaps = ReadGaps::default();
            let mut reaction_requests = 0usize;
            let reacted = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| fetch_reactors(&mut c, &ch.id, &mut [&mut win.messages, &mut pins], &cancel, REACTION_FETCH_BUDGET_PER_CHANNEL, Some(&mut gaps))));
            match reacted {
                Ok(Ok(n)) => reaction_requests = n,
                Ok(Err(e)) => {
                    if cancel.is_cancelled() || e.kind == ErrorKind::Aborted {
                        return Err(e);
                    }
                    gaps.reactors = Some("failed".to_owned());
                }
                Err(_) => gaps.reactors = Some("Panic".to_owned()),
            }
            if gaps.reactors.is_some() {
                notes.push("Discord stopped answering who reacted, so some reactions show a count without names.".to_owned());
            }
            let names = |v: &[(String, String)]| Value::Object(v.iter().map(|(k, n)| (k.clone(), json!(n))).collect());
            let nums = |v: &[(String, i64)]| Value::Object(v.iter().map(|(k, n)| (k.clone(), json!(n))).collect());
            let mut out = Map::new();
            out.insert("ok".into(), json!(true));
            out.insert("messages".into(), serde_json::to_value(&win.messages).unwrap_or(Value::Null));
            out.insert("pins".into(), serde_json::to_value(&pins).unwrap_or(Value::Null));
            out.insert("truncated".into(), json!(win.truncated));
            out.insert("ceilingHit".into(), json!(win.ceiling_hit));
            out.insert("reactionRequests".into(), json!(reaction_requests));
            if !notes.is_empty() {
                out.insert("notes".into(), json!(notes));
            }
            if win.unreadable > 0 {
                out.insert("unreadable".into(), json!(win.unreadable));
            }
            if let Some(stop) = &win.stopped_early {
                let mut partial = Map::new();
                partial.insert("kind".into(), json!(stop.kind.as_str()));
                if let Some(s) = stop.status {
                    partial.insert("status".into(), json!(s));
                }
                out.insert("partial".into(), Value::Object(partial));
            }
            out.insert(
                "names".into(),
                json!({
                    "roles": names(&r.role_names),
                    "channels": names(&r.channel_names),
                    "roleNums": nums(&r.role_nums),
                    "channelNums": nums(&r.channel_nums),
                }),
            );
            Ok(Value::Object(out))
        };
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(run)) {
            Ok(Ok(v)) => v,
            Ok(Err(e)) => describe_read_error(&e, step.get(), token),
            Err(_) => internal_failure(step.get(), token),
        }
    }

    /// Bytes of one file / avatar the renderer was given a ref for (and only those). The bytes come back as
    /// `bytesB64` (the page shim turns them into the `Uint8Array` the preload returned).
    pub fn media(&self, input: &Value) -> Value {
        let bad = || failure("bad_request", "Bad request.", None);
        let Some(p) = plain(input, &["ref"]) else { return bad() };
        let Some(r) = p.get("ref").and_then(Value::as_str).filter(|r| r.len() == 36 && r.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b'-')) else { return bad() };
        let Some(b) = self.load() else { return failure("no_token", "Add your bot token first.", None) };
        if !self.media.contains(r) {
            return failure("bad_request", "Unknown file.", None);
        }
        let cancel = self.signal();
        match fetch_media_by_ref(&mut self.client(&b.token), &self.media, r, &cancel) {
            Ok((bytes, mime)) => json!({ "ok": true, "mime": sniff_mime(&bytes, &mime), "bytesB64": B64.encode(&bytes) }),
            // An oversized file is not a read problem: plain words, no step label (the report has its own line for it).
            Err(e) if e.kind == ErrorKind::TooLarge && e.message == "too_large" => failure("too_large", "This file is too large to bring over.", Some(b.token.as_str())),
            Err(e) => describe_read_error(&e, ReadStep::Media, Some(b.token.as_str())),
        }
    }

    /// The renderer's background import started / stopped (`{ running: boolean }`, nothing else).
    pub fn set_running(&self, input: &Value) -> Value {
        let running = plain(input, &["running"]).and_then(|p| p.get("running")).and_then(Value::as_bool);
        let Some(running) = running else { return failure("bad_request", "Bad request.", None) };
        if let Some(hook) = &self.on_running_change {
            hook(running);
        }
        json!({ "ok": true })
    }

    /// Abort whatever Discord requests are in flight (the wizard's Cancel).
    pub fn cancel(&self) -> Value {
        self.abort_inflight();
        json!({ "ok": true })
    }
}
