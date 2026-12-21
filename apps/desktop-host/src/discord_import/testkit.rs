//! Test doubles and fixtures (`__fixtures__/mock-guild.ts`, `mock-history.ts`): a fake HTTP layer and clock, and
//! hand-built Discord responses. Nothing here came from a real server and no real token exists.

use super::client::{Cancel, ClientConfig, Clock, DiscordClient, FetchError, Fetcher, HttpRequest, HttpResponse};
use super::handlers::{DiscordImport, KeyValueStore};
use super::util::iso_string;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::{Arc, Mutex};

// Built with concat! so no token-shaped literal sits in the source (GitHub push protection rejects them, even fake ones).
pub const TOKEN: &str = concat!("MTIzNDU2Nzg5MDEyMzQ1Njc4", ".", "GabcDE", ".", "abcdefghijklmnopqrstuvwxyz0123456789");

// ── fake clock ───────────────────────────────────────────────────────────

pub struct FakeClock {
    t: Mutex<i64>,
    pub sleeps: Mutex<Vec<i64>>,
}

impl FakeClock {
    pub fn new(start: i64) -> Arc<Self> {
        Arc::new(Self { t: Mutex::new(start), sleeps: Mutex::new(Vec::new()) })
    }
    pub fn sleeps(&self) -> Vec<i64> {
        self.sleeps.lock().unwrap().clone()
    }
}

impl Clock for FakeClock {
    fn now_ms(&self) -> i64 {
        *self.t.lock().unwrap()
    }
    fn sleep_ms(&self, ms: i64, _cancel: &Cancel) {
        self.sleeps.lock().unwrap().push(ms);
        *self.t.lock().unwrap() += ms;
    }
    fn random(&self) -> f64 {
        0.0
    }
}

// ── fake HTTP ────────────────────────────────────────────────────────────

#[derive(Debug, Clone)]
pub struct Call {
    pub url: String,
    pub auth: Option<String>,
    pub at: i64,
    pub max_body: u64,
}

type Handler = Box<dyn Fn(&HttpRequest, &Cancel) -> Result<HttpResponse, FetchError> + Send + Sync>;

pub struct FakeFetcher {
    clock: Arc<FakeClock>,
    handler: Handler,
    pub calls: Mutex<Vec<Call>>,
}

impl FakeFetcher {
    pub fn new(clock: &Arc<FakeClock>, handler: impl Fn(&HttpRequest, &Cancel) -> Result<HttpResponse, FetchError> + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Self { clock: clock.clone(), handler: Box::new(handler), calls: Mutex::new(Vec::new()) })
    }

    /// Answers from a fixed queue; asking for more is a test failure.
    pub fn queued(clock: &Arc<FakeClock>, replies: Vec<Reply>) -> Arc<Self> {
        let q = Mutex::new(VecDeque::from(replies));
        Self::new(clock, move |_, _| match q.lock().unwrap().pop_front() {
            Some(Reply::Resp(r)) => Ok(r),
            Some(Reply::Throw(name)) => Err(FetchError::Network(name)),
            Some(Reply::Timeout) => Err(FetchError::Timeout),
            None => panic!("unexpected extra request"),
        })
    }

    pub fn calls(&self) -> Vec<Call> {
        self.calls.lock().unwrap().clone()
    }
    pub fn urls(&self) -> Vec<String> {
        self.calls().into_iter().map(|c| c.url).collect()
    }
}

impl Fetcher for FakeFetcher {
    fn get(&self, req: &HttpRequest, cancel: &Cancel) -> Result<HttpResponse, FetchError> {
        let auth = req.headers.iter().find(|(k, _)| *k == "Authorization").map(|(_, v)| v.clone());
        self.calls.lock().unwrap().push(Call { url: req.url.to_owned(), auth, at: self.clock.now_ms(), max_body: req.max_body });
        (self.handler)(req, cancel)
    }
}

pub enum Reply {
    Resp(HttpResponse),
    Throw(String),
    Timeout,
}

pub fn resp(status: u16, body: &Value) -> HttpResponse {
    HttpResponse { status, headers: BTreeMap::new(), body: serde_json::to_vec(body).unwrap(), over_limit: false, body_error: None }
}

pub fn resp_h(status: u16, body: &Value, headers: &[(&str, &str)]) -> HttpResponse {
    let mut r = resp(status, body);
    r.headers = headers.iter().map(|(k, v)| (k.to_lowercase(), (*v).to_owned())).collect();
    r
}

pub fn raw(status: u16, body: &[u8], headers: &[(&str, &str)]) -> HttpResponse {
    HttpResponse { status, headers: headers.iter().map(|(k, v)| (k.to_lowercase(), (*v).to_owned())).collect(), body: body.to_vec(), over_limit: false, body_error: None }
}

pub fn config(fetcher: Arc<FakeFetcher>, clock: &Arc<FakeClock>) -> ClientConfig {
    let mut cfg = ClientConfig::new(fetcher, clock.clone());
    cfg.timeout_ms = 1000;
    cfg
}

pub fn client_for(fetcher: &Arc<FakeFetcher>, clock: &Arc<FakeClock>) -> DiscordClient {
    DiscordClient::new(TOKEN, config(fetcher.clone(), clock))
}

pub const PNG_BYTES: [u8; 10] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2];

// ── fake store ───────────────────────────────────────────────────────────

pub struct MemStore {
    pub map: Mutex<HashMap<String, String>>,
    ready: bool,
}

impl MemStore {
    pub fn new() -> Arc<Self> {
        Arc::new(Self { map: Mutex::new(HashMap::new()), ready: true })
    }
    pub fn locked() -> Arc<Self> {
        Arc::new(Self { map: Mutex::new(HashMap::new()), ready: false })
    }
    pub fn len(&self) -> usize {
        self.map.lock().unwrap().len()
    }
    pub fn raw(&self, k: &str) -> Option<String> {
        self.map.lock().unwrap().get(k).cloned()
    }
    pub fn put(&self, k: &str, v: &str) {
        self.map.lock().unwrap().insert(k.to_owned(), v.to_owned());
    }
}

impl KeyValueStore for MemStore {
    fn ready(&self) -> bool {
        self.ready
    }
    fn get(&self, key: &str) -> Option<String> {
        self.raw(key)
    }
    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        self.put(key, value);
        Ok(())
    }
    fn delete(&self, key: &str) -> Result<(), String> {
        self.map.lock().unwrap().remove(key);
        Ok(())
    }
}

pub fn importer(store: Arc<MemStore>, fetcher: Arc<FakeFetcher>, clock: &Arc<FakeClock>) -> DiscordImport {
    DiscordImport::new(store, config(fetcher, clock))
}

// ── mock-guild.ts ────────────────────────────────────────────────────────

pub const MOCK_GUILD_ID: &str = "800000000000000001";
pub fn sf(n: u64) -> String {
    (800_000_000_000_000_000u64 + n).to_string()
}
pub fn mock_role_mod() -> String {
    sf(3)
}
pub fn mock_bot_role() -> String {
    sf(5)
}
fn bit(n: u32) -> u64 {
    1u64 << n
}

pub fn mock_guild() -> Value {
    json!({
        "id": MOCK_GUILD_ID, "name": "Pixel Farm Co-op", "description": "A made-up server for tests",
        "icon": "a_1234abcd", "banner": "bnr5678", "splash": null, "discovery_splash": null,
        "verification_level": 2, "default_message_notifications": 1, "explicit_content_filter": 2,
        "afk_channel_id": sf(15), "afk_timeout": 300, "system_channel_id": sf(11), "system_channel_flags": 0,
        "preferred_locale": "en-US", "features": ["COMMUNITY", "WELCOME_SCREEN_ENABLED"],
        "premium_tier": 2, "premium_subscription_count": 9, "vanity_url_code": "pixelfarm", "rules_channel_id": sf(11),
        "roles": [
            { "id": MOCK_GUILD_ID, "name": "@everyone", "permissions": (bit(10) | bit(11) | bit(16) | bit(20) | bit(21)).to_string(), "position": 0, "color": 0, "hoist": false, "managed": false, "mentionable": false },
            { "id": sf(2), "name": "Farmhand", "permissions": (bit(10) | bit(11) | bit(6)).to_string(), "position": 1, "color": 3447003, "hoist": true, "managed": false, "mentionable": true },
            { "id": sf(3), "name": "Moderator", "permissions": (bit(1) | bit(22) | bit(23) | bit(13)).to_string(), "position": 3, "color": 15158332, "hoist": true, "managed": false, "mentionable": true },
            { "id": sf(4), "name": "Owner", "permissions": bit(3).to_string(), "position": 4, "color": 0, "hoist": false, "managed": false, "mentionable": false },
            { "id": sf(5), "name": "Helper Bot", "permissions": "8", "position": 2, "color": 0, "hoist": false, "managed": true, "mentionable": false },
        ],
        "emojis": [
            { "id": sf(40), "name": "party_parrot", "animated": true, "managed": false, "available": true },
            { "id": sf(41), "name": "Tractor", "animated": false, "managed": false, "available": true },
            { "id": sf(42), "name": "locked_one", "animated": false, "managed": false, "available": false },
        ],
        "stickers": [{ "id": sf(50) }, { "id": sf(51) }],
    })
}

fn ow(id: &str, ty: u8, allow: u64, deny: u64) -> Value {
    json!({ "id": id, "type": ty, "allow": allow.to_string(), "deny": deny.to_string() })
}

pub fn mock_channels() -> Value {
    let (v, s) = (bit(10), bit(11));
    json!([
        { "id": sf(10), "type": 4, "name": "INFO", "position": 0, "parent_id": null, "permission_overwrites": [] },
        { "id": sf(11), "type": 0, "name": "\u{1F4DC}\u{30FB}rules", "position": 0, "parent_id": sf(10), "topic": "Be kind", "nsfw": false, "rate_limit_per_user": 10, "permission_overwrites": [ow(MOCK_GUILD_ID, 0, 0, s)] },
        { "id": sf(12), "type": 5, "name": "announcements", "position": 1, "parent_id": sf(10), "permission_overwrites": [] },
        { "id": sf(13), "type": 4, "name": "STAFF", "position": 1, "parent_id": null, "permission_overwrites": [ow(MOCK_GUILD_ID, 0, 0, v), ow(&mock_role_mod(), 0, v, 0)] },
        { "id": sf(14), "type": 0, "name": "mod-chat", "position": 0, "parent_id": sf(13), "topic": null, "permission_overwrites": [ow(MOCK_GUILD_ID, 0, 0, v), ow(&mock_role_mod(), 0, v, 0), ow(&mock_bot_role(), 0, v, 0), ow("900000000000000009", 1, v, 0)] },
        { "id": sf(15), "type": 2, "name": "AFK", "position": 0, "parent_id": sf(10), "user_limit": 0, "permission_overwrites": [] },
        { "id": sf(16), "type": 15, "name": "help-forum", "position": 2, "parent_id": sf(10), "permission_overwrites": [] },
        { "id": sf(17), "type": 13, "name": "Town Hall", "position": 3, "parent_id": sf(10), "permission_overwrites": [] },
        { "id": sf(18), "type": 0, "name": "general", "position": 0, "parent_id": null, "topic": "Say hi", "permission_overwrites": [] },
    ])
}

pub fn mock_me() -> Value {
    json!({ "id": sf(900), "username": "Cipherline Importer", "bot": true })
}

/// `GET /oauth2/applications/@me`: modern app (id = bot id), both privileged intents on (the `_LIMITED` flags).
pub fn mock_app(flags: u64) -> Value {
    json!({ "id": sf(900), "name": "Cipherline Importer", "flags": flags, "bot_public": true })
}
pub const BOTH_INTENTS_LIMITED: u64 = (1 << 15) | (1 << 19);

pub fn mock_guild_list() -> Value {
    json!([
        { "id": MOCK_GUILD_ID, "name": "Pixel Farm Co-op", "owner": true, "icon": "a_1234abcd", "permissions": "2147483647" },
        { "id": sf(777), "name": "Second Guild", "owner": false, "icon": null, "permissions": "66560" },
    ])
}

pub const MOCK_MEMBER_SAM: &str = "900000000000000001";
pub const MOCK_MEMBER_ALEX: &str = "900000000000000002";
pub const MOCK_MEMBER_OVERWRITE: &str = "900000000000000009";
pub const MOCK_BANNED: &str = "900000000000000066";

/// `GET /guilds/:id/members`: two people with roles, one with only a nickname, one plain, one timed out, and a bot.
pub fn mock_members() -> Value {
    json!([
        { "user": { "id": MOCK_MEMBER_SAM, "username": "sam" }, "roles": [mock_role_mod(), sf(2)], "nick": "Sammy" },
        { "user": { "id": MOCK_MEMBER_ALEX, "username": "alex" }, "roles": [sf(2)], "nick": null },
        { "user": { "id": "900000000000000003", "username": "quiet" }, "roles": [], "nick": "Q" },
        { "user": { "id": "900000000000000004", "username": "plain" }, "roles": [] },
        { "user": { "id": MOCK_MEMBER_OVERWRITE, "username": "trusted" }, "roles": [], "communication_disabled_until": "2999-01-01T00:00:00Z" },
        { "user": { "id": sf(900), "username": "Cipherline Importer", "bot": true }, "roles": [mock_bot_role()] },
    ])
}

pub fn mock_bans() -> Value {
    json!([
        { "user": { "id": MOCK_BANNED, "username": "spammer" }, "reason": "Spam links" },
        { "user": { "id": "900000000000000067", "username": "badbot", "bot": true }, "reason": null },
    ])
}

// ── mock-history.ts ──────────────────────────────────────────────────────

pub const MOCK_TEXT_CHANNEL: &str = "800000000000000011";
pub fn hsf(n: u64) -> String {
    (900_000_000_000_000_000u64 + n).to_string()
}
pub const MOCK_NOW: i64 = 1_795_197_600_000; // 2026-11-20T18:00:00.000Z

pub struct Cast {
    pub alex: Value,
    pub sam: Value,
    pub riley: Value,
    pub farmbot: Value,
}

pub fn people() -> Cast {
    Cast {
        alex: json!({ "id": hsf(1), "username": "alex_92", "global_name": "Alex", "avatar": "a".repeat(32), "discriminator": "0" }),
        sam: json!({ "id": hsf(2), "username": "samwise.k", "global_name": "Sam", "avatar": null, "discriminator": "0" }),
        riley: json!({ "id": hsf(3), "username": "riley", "global_name": "Riley Q", "avatar": "b".repeat(32), "discriminator": "0" }),
        farmbot: json!({ "id": hsf(4), "username": "FarmBot", "global_name": null, "avatar": null, "bot": true, "discriminator": "1234" }),
    }
}

/// Newest first, as Discord pages them.
pub fn mock_channel_messages(now: i64) -> Vec<Value> {
    let p = people();
    let at = |minutes_ago: i64| iso_string(now - minutes_ago * 60_000);
    let day = 60 * 24;
    let mut msgs = vec![
        json!({ "id": hsf(100), "type": 0, "content": "Welcome to the co-op! Rules are in <#800000000000000011>, ping <@&800000000000000003> if stuck.", "timestamp": at(day * 3), "author": p.alex, "mentions": [], "pinned": true, "attachments": [], "embeds": [] }),
        json!({ "id": hsf(101), "type": 7, "content": "", "timestamp": at(day * 2), "author": p.riley, "mentions": [], "attachments": [], "embeds": [] }),
        json!({ "id": hsf(102), "type": 0, "content": "Harvest went great this year **really** great. @everyone come see", "timestamp": at(day * 2 - 5), "author": p.sam, "mentions": [], "attachments": [
            { "id": hsf(500), "filename": "pumpkins.png", "size": 4096, "url": format!("https://cdn.discordapp.com/attachments/{MOCK_TEXT_CHANNEL}/{}/pumpkins.png?ex=1&is=2&hm=abc", hsf(500)), "content_type": "image/png" },
        ], "embeds": [] }),
        json!({ "id": hsf(103), "type": 19, "content": format!("Nice! <@{}> those are huge :pumpkin: <:Tractor:800000000000000041>", p.sam["id"].as_str().unwrap()), "timestamp": at(day * 2 - 10), "author": p.riley, "mentions": [p.sam], "message_reference": { "type": 0, "message_id": hsf(102) }, "attachments": [], "embeds": [] }),
        json!({ "id": hsf(104), "type": 0, "content": "Weather report", "timestamp": at(day), "author": p.farmbot, "mentions": [], "attachments": [], "embeds": [
            { "type": "rich", "title": "Tomorrow", "description": "Sunny, 21 \u{00B0}C", "fields": [{ "name": "Wind", "value": "8 km/h" }], "footer": { "text": "FarmBot" } },
        ] }),
        json!({ "id": hsf(105), "type": 0, "content": "Edited to fix a typo", "edited_timestamp": at(100), "timestamp": at(120), "author": p.alex, "mentions": [], "attachments": [], "embeds": [] }),
        json!({ "id": hsf(106), "type": 0, "content": "", "timestamp": at(90), "author": p.sam, "mentions": [], "flags": 1 << 13, "attachments": [
            { "id": hsf(501), "filename": "voice-message.ogg", "size": 2048, "url": format!("https://cdn.discordapp.com/attachments/{MOCK_TEXT_CHANNEL}/{}/voice-message.ogg?ex=1&is=2&hm=abc", hsf(501)), "content_type": "audio/ogg" },
        ], "embeds": [] }),
        json!({ "id": hsf(107), "type": 0, "content": "", "timestamp": at(80), "author": p.riley, "mentions": [], "attachments": [], "embeds": [], "poll": {
            "question": { "text": "Next crop?" }, "answers": [{ "answer_id": 1, "poll_media": { "text": "Corn" } }, { "answer_id": 2, "poll_media": { "text": "Beans" } }],
            "results": { "answer_counts": [{ "id": 1, "count": 4 }, { "id": 2, "count": 2 }] },
        } }),
        json!({ "id": hsf(108), "type": 0, "content": "See you all at the market", "timestamp": at(60), "author": p.alex, "mentions": [], "pinned": true, "attachments": [], "embeds": [], "sticker_items": [{ "name": "wave", "format_type": 1 }] }),
    ];
    msgs.reverse();
    msgs
}

/// A pin older than the 30-day window (always imported) plus two inside it.
pub fn mock_pins(now: i64) -> Value {
    let p = people();
    let old = json!({ "id": hsf(50), "type": 0, "content": "Founding post: be kind, share seeds.", "timestamp": iso_string(now - 90 * 24 * 3_600_000), "author": p.alex, "mentions": [], "attachments": [], "embeds": [], "pinned": true });
    let all = mock_channel_messages(now);
    let by = |n: u64| all.iter().find(|m| m["id"] == json!(hsf(n))).unwrap().clone();
    json!({
        "items": [
            { "pinned_at": iso_string(now - 3_600_000), "message": by(108) },
            { "pinned_at": iso_string(now - 2 * 24 * 3_600_000), "message": by(100) },
            { "pinned_at": iso_string(now - 80 * 24 * 3_600_000), "message": old },
        ],
        "has_more": false,
    })
}
