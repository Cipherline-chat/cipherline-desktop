//! The Electron module's unit tests (`discord-client.test.ts`, `ipc.test.ts`, `snapshot.test.ts`,
//! `history.test.ts`, `history-ipc.test.ts`) ported case by case, against a fake HTTP layer and clock.
//! (`contract.test.ts` runs the API's template parser over a snapshot: that contract lives in the API repo
//! and is unchanged, the snapshot shape asserted below is what it consumes.)

use super::client::*;
use super::handlers::{describe_error, intents_from_flags, looks_like_no_message_content, DiscordImport, DISCORD_BOT_STORE_KEY};
use super::history::*;
use super::snapshot::*;
use super::testkit::*;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const API: &str = "https://discord.com/api/v10";

fn kind_of<T: std::fmt::Debug>(r: ApiResult<T>) -> DiscordApiError {
    match r {
        Err(e) => e,
        Ok(v) => panic!("expected an error, got {v:?}"),
    }
}

fn assert_failure(v: &Value, code: &str) {
    assert_eq!(v["ok"], json!(false), "{v}");
    assert_eq!(v["error"]["code"], json!(code), "{v}");
}

// ═════════════════════════════ discord-client.test.ts ═════════════════════════════

fn harness(replies: Vec<Reply>) -> (DiscordClient, Arc<FakeFetcher>, Arc<FakeClock>) {
    let clock = FakeClock::new(1_000_000);
    let fetcher = FakeFetcher::queued(&clock, replies);
    (client_for(&fetcher, &clock), fetcher, clock)
}

fn ok_json(v: Value) -> Reply {
    Reply::Resp(resp(200, &v))
}

#[test]
fn client_sends_the_bot_token_to_discord_api_only() {
    let (mut c, f, _) = harness(vec![ok_json(json!({ "id": "1" }))]);
    c.get_json("/users/@me", &Cancel::new()).unwrap();
    let calls = f.calls();
    assert_eq!(calls[0].url, "https://discord.com/api/v10/users/@me");
    assert_eq!(calls[0].auth.as_deref(), Some(format!("Bot {TOKEN}").as_str()));
}

#[test]
fn client_cdn_requests_carry_no_authorization_and_stay_on_the_cdn_host() {
    let (mut c, f, _) = harness(vec![Reply::Resp(raw(200, &[1, 2, 3], &[("content-type", "image/png")]))]);
    let (_, ct) = c.get_cdn("/emojis/123456789012345678.png?size=128", 1000, &Cancel::new()).unwrap();
    assert_eq!(f.calls()[0].url, "https://cdn.discordapp.com/emojis/123456789012345678.png?size=128");
    assert_eq!(f.calls()[0].auth, None);
    assert_eq!(ct, "image/png");
}

#[test]
fn client_refuses_odd_paths_before_any_request() {
    let (mut c, f, _) = harness(vec![]);
    let cancel = Cancel::new();
    for p in ["guilds/1", "/guilds/../x", "//evil.example/x"] {
        assert_eq!(kind_of(c.get_json(p, &cancel)).kind, ErrorKind::InvalidResponse, "{p}");
    }
    for p in ["/attachments/1/2/x.png", "/emojis/../../x.png", "/role-icons/../../x.png", "/role-iconsX/1/2.png", "/stickers/1.png"] {
        assert_eq!(kind_of(c.get_cdn(p, 10, &cancel)).kind, ErrorKind::InvalidResponse, "{p}");
    }
    assert!(f.calls().is_empty());
}

#[test]
fn client_role_icons_are_on_the_cdn_allow_list_without_authorization() {
    let (mut c, f, _) = harness(vec![Reply::Resp(raw(200, &[1], &[("content-type", "image/png")]))]);
    c.get_cdn("/role-icons/123456789012345678/abc123.png?size=128", 1000, &Cancel::new()).unwrap();
    assert_eq!(f.calls()[0].url, "https://cdn.discordapp.com/role-icons/123456789012345678/abc123.png?size=128");
    assert_eq!(f.calls()[0].auth, None);
}

#[test]
fn client_guild_stickers_come_through_the_strict_media_path_without_authorization() {
    let (mut c, f, _) = harness(vec![Reply::Resp(raw(200, &[1], &[("content-type", "image/gif")]))]);
    c.get_media("https://media.discordapp.net/stickers/123456789012345678.gif", 1000, &Cancel::new()).unwrap();
    assert_eq!(f.calls()[0].url, "https://media.discordapp.net/stickers/123456789012345678.gif");
    assert_eq!(f.calls()[0].auth, None);
}

#[test]
fn client_cdn_rejects_an_oversize_body_declared_or_actual() {
    let (mut a, _, _) = harness(vec![Reply::Resp(raw(200, &[0], &[("content-length", "5000")]))]);
    assert_eq!(kind_of(a.get_cdn("/emojis/123456789012345678.png", 100, &Cancel::new())).kind, ErrorKind::InvalidResponse);
    let (mut b, _, _) = harness(vec![Reply::Resp(raw(200, &[0; 500], &[]))]);
    assert_eq!(kind_of(b.get_cdn("/emojis/123456789012345678.png", 100, &Cancel::new())).kind, ErrorKind::InvalidResponse);
    // The real fetcher flags a body it refused to read.
    let mut over = raw(200, &[], &[]);
    over.over_limit = true;
    let (mut c, _, _) = harness(vec![Reply::Resp(over)]);
    assert_eq!(kind_of(c.get_cdn("/emojis/123456789012345678.png", 100, &Cancel::new())).kind, ErrorKind::InvalidResponse);
}

#[test]
fn rate_limit_429_waits_retry_after_from_the_body_then_retries() {
    let (mut c, f, clock) = harness(vec![Reply::Resp(resp(429, &json!({ "retry_after": 1.5, "global": false }))), ok_json(json!({ "ok": 1 }))]);
    assert_eq!(c.get_json("/guilds/123456789012345678", &Cancel::new()).unwrap(), json!({ "ok": 1 }));
    assert_eq!(clock.sleeps(), vec![1500]);
    assert_eq!(f.calls().len(), 2);
}

#[test]
fn rate_limit_429_with_an_unreadable_body_falls_back_to_the_retry_after_header() {
    let (mut c, _, clock) = harness(vec![Reply::Resp(raw(429, b"not json", &[("retry-after", "2")])), ok_json(json!({}))]);
    c.get_json("/users/@me", &Cancel::new()).unwrap();
    assert_eq!(clock.sleeps(), vec![2000]);
}

#[test]
fn rate_limit_a_global_429_blocks_a_different_route_too() {
    let (mut c, _, clock) = harness(vec![Reply::Resp(resp(429, &json!({ "retry_after": 3, "global": true }))), ok_json(json!(1)), ok_json(json!(2))]);
    let cancel = Cancel::new();
    c.get_json("/users/@me", &cancel).unwrap();
    let before = clock.sleeps().len();
    c.get_json("/guilds/123456789012345678/channels", &cancel).unwrap();
    // the second route found the global block already served: no extra wait
    assert_eq!(clock.sleeps().len(), before);
    assert_eq!(clock.sleeps()[0], 3000);
}

#[test]
fn rate_limit_per_route_buckets_wait_before_sending_once_remaining_hits_zero() {
    let (mut c, f, clock) = harness(vec![
        Reply::Resp(resp_h(200, &json!(1), &[("x-ratelimit-bucket", "abc"), ("x-ratelimit-remaining", "0"), ("x-ratelimit-reset-after", "2.2")])),
        Reply::Resp(resp_h(200, &json!(2), &[("x-ratelimit-bucket", "abc"), ("x-ratelimit-remaining", "4"), ("x-ratelimit-reset-after", "5")])),
    ]);
    let cancel = Cancel::new();
    c.get_json("/guilds/123456789012345678", &cancel).unwrap();
    c.get_json("/guilds/123456789012345678", &cancel).unwrap();
    assert_eq!(clock.sleeps(), vec![2200]);
    assert_eq!(f.calls()[1].at - f.calls()[0].at, 2200);
}

#[test]
fn rate_limit_buckets_are_per_guild_major_parameter() {
    assert_ne!(route_key("GET", "/guilds/123456789012345678/channels"), route_key("GET", "/guilds/223456789012345678/channels"));
    let (mut c, _, clock) = harness(vec![
        Reply::Resp(resp_h(200, &json!(1), &[("x-ratelimit-bucket", "abc"), ("x-ratelimit-remaining", "0"), ("x-ratelimit-reset-after", "9")])),
        ok_json(json!(2)),
    ]);
    let cancel = Cancel::new();
    c.get_json("/guilds/123456789012345678/channels", &cancel).unwrap();
    c.get_json("/guilds/223456789012345678/channels", &cancel).unwrap();
    assert!(clock.sleeps().is_empty());
}

#[test]
fn rate_limit_gives_up_with_retry_after_after_the_retry_budget() {
    let (mut c, f, _) = harness((0..6).map(|_| Reply::Resp(resp(429, &json!({ "retry_after": 0.1 })))).collect());
    let e = kind_of(c.get_json("/users/@me", &Cancel::new()));
    assert_eq!((e.kind, e.retry_after_ms), (ErrorKind::RateLimited, Some(100)));
    assert_eq!(f.calls().len(), 6);
}

#[test]
fn rate_limit_a_wait_longer_than_max_wait_is_surfaced_not_slept_through() {
    let (mut c, _, clock) = harness(vec![Reply::Resp(resp(429, &json!({ "retry_after": 600 })))]);
    let e = kind_of(c.get_json("/users/@me", &Cancel::new()));
    assert_eq!((e.kind, e.retry_after_ms), (ErrorKind::RateLimited, Some(600_000)));
    assert!(clock.sleeps().is_empty());
}

#[test]
fn errors_401_is_invalid_token_and_not_retried() {
    let (mut c, f, _) = harness(vec![Reply::Resp(resp(401, &json!({ "code": 0 })))]);
    let e = kind_of(c.get_json("/users/@me", &Cancel::new()));
    assert_eq!((e.kind, e.status), (ErrorKind::InvalidToken, Some(401)));
    assert_eq!(f.calls().len(), 1);
}

#[test]
fn errors_403_carries_discords_numeric_code_only_and_404_is_not_retried() {
    let (mut c, _, _) = harness(vec![Reply::Resp(resp(403, &json!({ "code": 50001, "message": "Missing Access" }))), Reply::Resp(resp(404, &json!({ "code": 10004 })))]);
    let cancel = Cancel::new();
    let a = kind_of(c.get_json("/guilds/123456789012345678", &cancel));
    assert_eq!((a.kind, a.discord_code), (ErrorKind::Forbidden, Some(50001)));
    let b = kind_of(c.get_json("/guilds/123456789012345679", &cancel));
    assert_eq!((b.kind, b.discord_code), (ErrorKind::NotFound, Some(10004)));
}

#[test]
fn errors_5xx_backs_off_exponentially_then_succeeds() {
    let (mut c, _, clock) = harness(vec![Reply::Resp(resp(502, &json!({}))), Reply::Resp(resp(503, &json!({}))), Reply::Resp(resp(500, &json!({}))), ok_json(json!({ "ok": true }))]);
    assert_eq!(c.get_json("/users/@me", &Cancel::new()).unwrap(), json!({ "ok": true }));
    // random() = 0 => half of base each time: 250, 500, 1000
    assert_eq!(clock.sleeps(), vec![250, 500, 1000]);
}

#[test]
fn errors_network_failure_retries_then_reports_a_redacted_network_error() {
    let (mut c, f, _) = harness((0..6).map(|_| Reply::Throw(format!("connect failed for Bot {TOKEN}"))).collect());
    let e = kind_of(c.get_json("/users/@me", &Cancel::new()));
    assert_eq!(e.kind, ErrorKind::Network);
    assert!(!e.message.contains(TOKEN), "{}", e.message);
    assert!(!e.message.contains("MTIzNDU2Nzg5MDEyMzQ1Njc4"), "{}", e.message);
    assert_eq!(f.calls().len(), 6);
}

#[test]
fn errors_timeout_reports_timeout() {
    let clock = FakeClock::new(0);
    let f = FakeFetcher::queued(&clock, vec![Reply::Timeout]);
    let mut cfg = config(f, &clock);
    cfg.max_retries = 0;
    let mut c = DiscordClient::new(TOKEN, cfg);
    assert_eq!(kind_of(c.get_json("/users/@me", &Cancel::new())).kind, ErrorKind::Timeout);
}

#[test]
fn errors_a_cancelled_signal_stops_before_sending() {
    let (mut c, f, _) = harness(vec![ok_json(json!(1))]);
    let cancel = Cancel::new();
    cancel.cancel();
    assert_eq!(kind_of(c.get_json("/users/@me", &cancel)).kind, ErrorKind::Aborted);
    assert!(f.calls().is_empty());
}

#[test]
fn errors_a_cancel_during_a_wait_stops_the_retry() {
    // The fake clock cancels while "sleeping" the 429's retry_after: the retry must not be sent.
    struct CancellingClock(Arc<FakeClock>, Cancel);
    impl Clock for CancellingClock {
        fn now_ms(&self) -> i64 {
            self.0.now_ms()
        }
        fn sleep_ms(&self, ms: i64, c: &Cancel) {
            self.0.sleep_ms(ms, c);
            self.1.cancel();
        }
        fn random(&self) -> f64 {
            0.0
        }
    }
    let cancel = Cancel::new();
    let fake = FakeClock::new(0);
    let f = FakeFetcher::queued(&fake, vec![Reply::Resp(resp(429, &json!({ "retry_after": 1 }))), ok_json(json!(1))]);
    let mut cfg = config(f.clone(), &fake);
    cfg.clock = Arc::new(CancellingClock(fake, cancel.clone()));
    let mut c = DiscordClient::new(TOKEN, cfg);
    assert_eq!(kind_of(c.get_json("/users/@me", &cancel)).kind, ErrorKind::Aborted);
    assert_eq!(f.calls().len(), 1);
}

#[test]
fn errors_never_put_the_token_in_any_error_text() {
    for status in [401u16, 403, 404, 418, 500] {
        let (mut c, _, _) = harness((0..7).map(|_| Reply::Resp(resp(status, &json!({})))).collect());
        let e = kind_of(c.get_json("/users/@me", &Cancel::new()));
        let shown = format!("{} {:?} {e}", e.message, e);
        assert!(!shown.contains(TOKEN), "{status}: {shown}");
    }
}

#[test]
fn errors_a_non_json_success_body_is_invalid_response() {
    let (mut c, _, _) = harness(vec![Reply::Resp(raw(200, b"<html>", &[]))]);
    assert_eq!(kind_of(c.get_json("/users/@me", &Cancel::new())).kind, ErrorKind::InvalidResponse);
}

fn page(from: u64, n: u64) -> Value {
    Value::Array((0..n).map(|i| json!({ "id": (100_000_000_000_000_000u64 + from + i).to_string() })).collect())
}

#[test]
fn pagination_follows_the_after_cursor_until_a_short_page() {
    let (mut c, f, _) = harness(vec![ok_json(page(0, 3)), ok_json(page(3, 3)), ok_json(page(6, 1))]);
    let all = c.paginate_after("/users/@me/guilds", 3, &Cancel::new(), 50).unwrap();
    assert_eq!(all.len(), 7);
    let urls = f.urls();
    assert!(urls[0].contains("/users/@me/guilds?limit=3"));
    assert!(!urls[0].contains("after="));
    assert!(urls[1].contains(&format!("after={}", 100_000_000_000_000_002u64)));
    assert!(urls[2].contains(&format!("after={}", 100_000_000_000_000_005u64)));
}

#[test]
fn pagination_an_exact_multiple_costs_one_extra_empty_request() {
    let (mut c, f, _) = harness(vec![ok_json(page(0, 2)), ok_json(json!([]))]);
    assert_eq!(c.paginate_after("/users/@me/guilds", 2, &Cancel::new(), 50).unwrap().len(), 2);
    assert_eq!(f.calls().len(), 2);
}

#[test]
fn pagination_stops_at_the_page_limit_instead_of_looping_forever() {
    let (mut c, f, _) = harness((0..5).map(|i| ok_json(page(i * 2, 2))).collect());
    c.paginate_after("/users/@me/guilds", 2, &Cancel::new(), 3).unwrap();
    assert_eq!(f.calls().len(), 3);
}

#[test]
fn pagination_a_non_array_page_is_invalid_response() {
    let (mut c, _, _) = harness(vec![ok_json(json!({ "message": "nope" }))]);
    assert_eq!(kind_of(c.paginate_after("/users/@me/guilds", 2, &Cancel::new(), 50)).kind, ErrorKind::InvalidResponse);
}

#[test]
fn route_key_keeps_the_channel_as_a_major_parameter() {
    assert_eq!(route_key("GET", &format!("/channels/{MOCK_TEXT_CHANNEL}/messages?limit=100")), format!("GET /channels/{MOCK_TEXT_CHANNEL}/messages"));
    assert_ne!(route_key("GET", "/channels/800000000000000011/messages"), route_key("GET", "/channels/800000000000000012/messages"));
    assert_eq!(route_key("GET", "/users/@me"), "GET /users/@me");
}

#[test]
fn check_media_url_allows_only_https_discord_media_paths() {
    for ok in [
        "https://cdn.discordapp.com/attachments/1/2/a.png?ex=1&is=2&hm=3",
        "https://media.discordapp.net/attachments/1/2/a.png",
        "https://cdn.discordapp.com/avatars/1/abc.png?size=128",
    ] {
        assert!(check_media_url(ok).is_some(), "{ok}");
    }
    for bad in [
        "http://cdn.discordapp.com/attachments/1/2/a.png",
        "https://evil.example/attachments/1/a.png",
        "https://cdn.discordapp.com.evil.example/attachments/1/a.png",
        "https://user:pw@cdn.discordapp.com/attachments/1/a.png",
        "https://cdn.discordapp.com:8443/attachments/1/a.png",
        "https://cdn.discordapp.com/api/v10/users/@me",
        "https://cdn.discordapp.com/attachments/1/a.png?token=x",
        "file:///etc/passwd",
        "https://169.254.169.254/latest",
        "",
    ] {
        assert!(check_media_url(bad).is_none(), "{bad}");
    }
    assert!(check_media_url(&format!("https://cdn.discordapp.com/attachments/{}", "a".repeat(2100))).is_none());
}

// ═════════════════════════════ ipc.test.ts ═════════════════════════════

#[derive(Default, Clone)]
struct Opts {
    me: Option<Value>,
    app: Option<Value>,
    guilds: Option<Value>,
    status: Option<u16>,
    code: Option<i64>,
}

fn discord_fetcher(clock: &Arc<FakeClock>, o: Opts) -> Arc<FakeFetcher> {
    FakeFetcher::new(clock, move |req, _| {
        let path = req.url.strip_prefix(API).unwrap_or(req.url).to_owned();
        let (mut status, mut body) = (200u16, json!({}));
        if let Some(s) = o.status {
            status = s;
            body = o.code.map_or(json!({}), |c| json!({ "code": c, "message": "x" }));
        } else if path == "/users/@me" {
            body = o.me.clone().unwrap_or_else(mock_me);
        } else if path == "/oauth2/applications/@me" {
            body = o.app.clone().unwrap_or_else(|| mock_app(BOTH_INTENTS_LIMITED));
        } else if path.starts_with("/users/@me/guilds") {
            body = o.guilds.clone().unwrap_or_else(mock_guild_list);
        } else if path == format!("/guilds/{MOCK_GUILD_ID}") {
            body = mock_guild();
        } else if path == format!("/guilds/{MOCK_GUILD_ID}/channels") {
            body = mock_channels();
        } else if path.starts_with(&format!("/guilds/{MOCK_GUILD_ID}/members?")) {
            body = if path.contains("after=0") { mock_members() } else { json!([]) };
        } else if path.starts_with(&format!("/guilds/{MOCK_GUILD_ID}/bans?")) {
            body = if path.contains("after=0") { mock_bans() } else { json!([]) };
        } else {
            status = 404;
        }
        Ok(resp(status, &body))
    })
}

struct Rig {
    h: DiscordImport,
    store: Arc<MemStore>,
    fetcher: Arc<FakeFetcher>,
}

fn rig_with(o: Opts, store: Arc<MemStore>) -> Rig {
    let clock = FakeClock::new(0);
    let fetcher = discord_fetcher(&clock, o);
    Rig { h: importer(store.clone(), fetcher.clone(), &clock), store, fetcher }
}

fn rig(o: Opts) -> Rig {
    rig_with(o, MemStore::new())
}

fn app_json() -> Value {
    json!({ "id": sf(900), "name": "Cipherline Importer", "intents": { "messageContent": true, "members": true } })
}

#[test]
fn token_connect_validates_stores_and_never_returns_it() {
    let r = rig(Opts::default());
    let out = r.h.connect(&json!({ "token": TOKEN }));
    assert_eq!(out, json!({ "ok": true, "bot": { "id": mock_me()["id"], "name": "Cipherline Importer" }, "app": app_json() }));
    assert!(!out.to_string().contains(TOKEN));
    // Electron's StoredBot shape (and key order), under the same SecureStore key.
    let stored = r.store.raw(DISCORD_BOT_STORE_KEY).unwrap();
    assert_eq!(
        stored,
        format!(
            "{{\"token\":\"{TOKEN}\",\"botId\":\"{}\",\"botName\":\"Cipherline Importer\",\"app\":{{\"id\":\"{}\",\"name\":\"Cipherline Importer\",\"intents\":{{\"messageContent\":true,\"members\":true}}}}}}",
            sf(900),
            sf(900)
        )
    );
    assert_eq!(DISCORD_BOT_STORE_KEY, "discordImport.bot");
    let s = r.h.status();
    assert_eq!(s, json!({ "ok": true, "hasToken": true, "bot": { "id": mock_me()["id"], "name": "Cipherline Importer" }, "app": app_json(), "storageReady": true }));
    assert!(!s.to_string().contains(TOKEN));
}

#[test]
fn token_accepts_a_pasted_bot_prefix_and_surrounding_whitespace() {
    let r = rig(Opts::default());
    assert_eq!(r.h.connect(&json!({ "token": format!("  Bot {TOKEN}\n") }))["ok"], json!(true));
}

#[test]
fn token_a_rejected_token_is_not_stored_and_the_message_never_contains_it() {
    let r = rig(Opts { status: Some(401), ..Default::default() });
    let out = r.h.connect(&json!({ "token": TOKEN }));
    assert_failure(&out, "invalid_token");
    assert!(!out.to_string().contains(TOKEN));
    assert_eq!(r.store.len(), 0);
}

#[test]
fn token_a_user_account_token_is_refused_and_never_stored() {
    let r = rig(Opts { me: Some(json!({ "id": "800000000000000900", "username": "someone" })), ..Default::default() });
    assert_failure(&r.h.connect(&json!({ "token": TOKEN })), "not_a_bot");
    assert_eq!(r.store.len(), 0);
}

#[test]
fn token_malformed_input_or_a_locked_store_never_contacts_discord() {
    let r = rig(Opts::default());
    let long_junk = format!("{TOKEN} ").repeat(2);
    for bad in [
        Value::Null,
        json!(5),
        json!({}),
        json!({ "token": 5 }),
        json!({ "token": "short" }),
        json!({ "token": long_junk }),
        json!({ "token": TOKEN, "extra": 1 }),
        json!([TOKEN]),
        json!({ "token": "a b ".repeat(10) }),
    ] {
        assert_failure(&r.h.connect(&bad), "bad_token");
    }
    assert!(r.fetcher.calls().is_empty());
    let locked = rig_with(Opts::default(), MemStore::locked());
    assert_failure(&locked.h.connect(&json!({ "token": TOKEN })), "storage_locked");
    assert!(locked.fetcher.calls().is_empty());
    assert_eq!(locked.h.status(), json!({ "ok": true, "hasToken": false, "bot": null, "app": null, "storageReady": false }));
}

#[test]
fn token_forget_deletes_it_clears_image_refs_and_status_says_none() {
    let r = rig(Opts::default());
    r.h.connect(&json!({ "token": TOKEN }));
    r.h.snapshot(&json!({ "guildId": MOCK_GUILD_ID }));
    assert_eq!(r.h.forget(), json!({ "ok": true }));
    assert_eq!(r.store.len(), 0);
    let s = r.h.status();
    assert_eq!((&s["hasToken"], &s["bot"]), (&json!(false), &Value::Null));
    assert_eq!(r.h.image(&json!({ "guildId": MOCK_GUILD_ID, "kind": "icon" }))["ok"], json!(false));
    assert_failure(&r.h.list_guilds(), "no_token");
}

#[test]
fn token_a_corrupt_stored_value_is_no_token_not_a_crash() {
    let store = MemStore::new();
    store.put(DISCORD_BOT_STORE_KEY, "{not json");
    let r = rig_with(Opts::default(), store);
    assert_eq!(r.h.status()["hasToken"], json!(false));
    store_shapes_that_are_not_a_bot();
}

fn store_shapes_that_are_not_a_bot() {
    for raw in ["", "null", "[]", "{}", "{\"token\":5,\"botId\":\"1\",\"botName\":\"x\"}", "{\"token\":\"t\",\"botId\":1,\"botName\":\"x\"}"] {
        let store = MemStore::new();
        store.put(DISCORD_BOT_STORE_KEY, raw);
        assert_eq!(rig_with(Opts::default(), store).h.status()["hasToken"], json!(false), "{raw}");
    }
}

#[test]
fn application_connect_reads_the_tokens_own_application_not_the_bot_user_id() {
    let r = rig(Opts {
        me: Some(json!({ "id": "600000000000000999", "username": "Old Importer", "bot": true })),
        app: Some(json!({ "id": "600000000000000123", "name": "Old Importer", "flags": 0 })),
        ..Default::default()
    });
    let out = r.h.connect(&json!({ "token": TOKEN }));
    assert_eq!(out["ok"], json!(true));
    assert_eq!(out["bot"]["id"], json!("600000000000000999"));
    assert_eq!(out["app"], json!({ "id": "600000000000000123", "name": "Old Importer", "intents": { "messageContent": false, "members": false } }));
    assert!(r.fetcher.urls().contains(&format!("{API}/oauth2/applications/@me")));
}

#[test]
fn application_intents_are_read_from_the_flags() {
    use super::handlers::app_flags::*;
    let f = |v: Value| intents_from_flags(Some(&v));
    assert_eq!(f(json!(0)), (false, false));
    assert_eq!(f(json!(GATEWAY_MESSAGE_CONTENT_LIMITED)), (true, false));
    assert_eq!(f(json!(GATEWAY_MESSAGE_CONTENT | GATEWAY_GUILD_MEMBERS)), (true, true));
    assert_eq!(f(json!(GATEWAY_GUILD_MEMBERS_LIMITED)), (false, true));
    for junk in [Value::Null, json!("262144"), json!(-1), json!(1.5)] {
        assert_eq!(f(junk), (false, false));
    }
    assert_eq!(intents_from_flags(None), (false, false));
    assert_eq!([GATEWAY_GUILD_MEMBERS, GATEWAY_GUILD_MEMBERS_LIMITED, GATEWAY_MESSAGE_CONTENT, GATEWAY_MESSAGE_CONTENT_LIMITED], [16384, 32768, 262144, 524288]);
}

#[test]
fn application_an_unreadable_answer_refuses_the_token_and_saves_nothing() {
    let r = rig(Opts { app: Some(json!({ "id": "nope" })), ..Default::default() });
    assert_failure(&r.h.connect(&json!({ "token": TOKEN })), "invalid_response");
    assert_eq!(r.store.len(), 0);
}

#[test]
fn application_check_app_rereads_the_flags_and_updates_what_is_saved() {
    let store = MemStore::new();
    // saved by the old version: no app
    store.put(DISCORD_BOT_STORE_KEY, &json!({ "token": TOKEN, "botId": mock_me()["id"], "botName": "x" }).to_string());
    let r = rig_with(Opts::default(), store);
    let s = r.h.status();
    assert_eq!((&s["hasToken"], &s["app"]), (&json!(true), &Value::Null));
    assert_eq!(r.h.check_app(), json!({ "ok": true, "app": app_json() }));
    assert_eq!(r.h.status()["app"], app_json());
    assert_failure(&rig(Opts::default()).h.check_app(), "no_token");
}

#[test]
fn guild_list_reports_whether_the_bot_holds_administrator() {
    let r = rig(Opts {
        guilds: Some(json!([
            { "id": MOCK_GUILD_ID, "name": "A", "owner": false, "icon": null, "permissions": "8" },
            { "id": "800000000000000777", "name": "B", "owner": false, "icon": null, "permissions": "66560" },
            { "id": "800000000000000778", "name": "C", "owner": false, "icon": null },
            { "id": "800000000000000779", "name": "D", "owner": false, "icon": null, "permissions": "2251799813685247" },
            { "id": "800000000000000780", "name": "E", "owner": true, "icon": "x" },
        ])),
        ..Default::default()
    });
    r.h.connect(&json!({ "token": TOKEN }));
    let out = r.h.list_guilds();
    let admins: Vec<Value> = out["guilds"].as_array().unwrap().iter().map(|g| g["admin"].clone()).collect();
    assert_eq!(admins, vec![json!(true), json!(false), Value::Null, json!(true), json!(true)]);
    assert_eq!(out["guilds"][4]["hasIcon"], json!(true));
}

#[test]
fn guild_list_a_server_without_a_readable_name_is_still_listed() {
    let r = rig(Opts { guilds: Some(json!([{ "id": MOCK_GUILD_ID, "owner": false, "icon": null, "permissions": "8" }, { "id": "bad" }])), ..Default::default() });
    r.h.connect(&json!({ "token": TOKEN }));
    let out = r.h.list_guilds();
    assert_eq!(out["guilds"], json!([{ "id": MOCK_GUILD_ID, "name": "Unnamed server", "owner": false, "hasIcon": false, "admin": true }]));
}

#[test]
fn guild_list_lists_the_paginated_endpoint() {
    let r = rig(Opts::default());
    r.h.connect(&json!({ "token": TOKEN }));
    let names: Vec<Value> = r.h.list_guilds()["guilds"].as_array().unwrap().iter().map(|g| g["name"].clone()).collect();
    assert_eq!(names, vec![json!("Pixel Farm Co-op"), json!("Second Guild")]);
}

fn saved_token(o: Opts) -> Rig {
    let store = MemStore::new();
    store.put(DISCORD_BOT_STORE_KEY, &json!({ "token": TOKEN, "botId": mock_me()["id"], "botName": "x" }).to_string());
    rig_with(o, store)
}

#[test]
fn guild_missing_access_explains_administrator_and_reinviting() {
    let r = saved_token(Opts { status: Some(403), code: Some(50001), ..Default::default() });
    let out = r.h.snapshot(&json!({ "guildId": MOCK_GUILD_ID }));
    assert_failure(&out, "missing_access");
    let msg = out["error"]["message"].as_str().unwrap();
    assert!(msg.contains("Missing Access") && msg.contains("Administrator") && msg.contains("invite link again"), "{msg}");
}

#[test]
fn no_message_content_two_or_more_blank_messages_mean_the_intent_is_off() {
    let blank = |content: &str, files: bool, embeds: bool| {
        let mut m = normalize_message(&mock_channel_messages(MOCK_NOW)[0], &MediaRegistry::new(), MOCK_TEXT_CHANNEL).unwrap();
        m.content = content.to_owned();
        m.files = if files { vec![ImportFileInfo { ref_: String::new(), filename: "f".into(), size: json!(0), mime: "x/y".into(), voice: false, embed_image: None }] } else { vec![] };
        m.embeds = if embeds { vec![ImportEmbed { title: None, description: None, url: None, fields: vec![], author: None, footer: None }] } else { vec![] };
        m.stickers = vec![];
        m.poll = None;
        m
    };
    assert!(looks_like_no_message_content(&[blank("", false, false), blank("", false, false), blank("", false, false)]));
    assert!(!looks_like_no_message_content(&[blank("", false, false), blank("hi", false, false)]));
    assert!(!looks_like_no_message_content(&[blank("", false, false), blank("", true, false)]));
    assert!(!looks_like_no_message_content(&[blank("", false, false), blank("", false, true)]));
    assert!(!looks_like_no_message_content(&[blank("", false, false)]));
    assert!(!looks_like_no_message_content(&[]));
}

#[test]
fn snapshot_needs_a_valid_snowflake_and_a_saved_token() {
    let r = rig(Opts::default());
    assert_failure(&r.h.snapshot(&json!({ "guildId": "1" })), "bad_request");
    assert_failure(&r.h.snapshot(&json!({ "guildId": MOCK_GUILD_ID })), "no_token");
    r.h.connect(&json!({ "token": TOKEN }));
    let out = r.h.snapshot(&json!({ "guildId": MOCK_GUILD_ID }));
    assert_eq!(out["snapshot"]["counts"]["channels"], json!(7));
    // The renderer's field names.
    for k in ["guild", "body", "emojis", "members", "bans", "roleIcons", "stickers", "counts", "notMapped"] {
        assert!(out["snapshot"].get(k).is_some(), "{k}");
    }
    assert_eq!(out["snapshot"]["guild"]["hasIcon"], json!(true));
    assert_failure(&r.h.snapshot(&json!({ "guildId": MOCK_GUILD_ID, "extra": 1 })), "bad_request");
    assert_failure(&r.h.snapshot(&Value::Null), "bad_request");
}

#[test]
fn image_strict_payload_unknown_keys_bad_kinds_and_other_guilds_are_refused() {
    let r = rig(Opts::default());
    r.h.connect(&json!({ "token": TOKEN }));
    r.h.snapshot(&json!({ "guildId": MOCK_GUILD_ID }));
    let g = MOCK_GUILD_ID;
    for bad in [
        Value::Null,
        json!({}),
        json!({ "guildId": g }),
        json!({ "guildId": g, "kind": "url", "url": "https://evil" }),
        json!({ "guildId": g, "kind": "emoji" }),
        json!({ "guildId": g, "kind": "emoji", "emojiId": "../x" }),
        json!({ "guildId": g, "kind": "icon", "emojiId": "800000000000000041" }),
        json!({ "guildId": g, "kind": "icon", "path": "/x" }),
        json!({ "guildId": g, "kind": "role_icon" }),
        json!({ "guildId": g, "kind": "role_icon", "role": "2" }),
        json!({ "guildId": g, "kind": "role_icon", "role": 0 }),
        json!({ "guildId": g, "kind": "role_icon", "role": 1.5 }),
        json!({ "guildId": g, "kind": "role_icon", "role": 1001 }),
        json!({ "guildId": g, "kind": "role_icon", "role": 2, "emojiId": "800000000000000041" }),
        json!({ "guildId": g, "kind": "icon", "role": 2 }),
        json!({ "guildId": g, "kind": "emoji", "emojiId": "800000000000000041", "role": 2 }),
        json!({ "guildId": g, "kind": "sticker" }),
        json!({ "guildId": g, "kind": "sticker", "stickerId": "../x" }),
        json!({ "guildId": g, "kind": "sticker", "stickerId": "800000000000000060", "role": 2 }),
        json!({ "guildId": g, "kind": "icon", "stickerId": "800000000000000060" }),
        json!({ "guildId": g, "kind": "icon", "emojiId": null }),
    ] {
        assert_failure(&r.h.image(&bad), "bad_request");
    }
    // a guild that was never read cannot have images fetched
    assert_eq!(r.h.image(&json!({ "guildId": "800000000000000555", "kind": "icon" }))["ok"], json!(false));
}

#[test]
fn image_fetches_from_the_cdn_and_returns_base64() {
    let clock = FakeClock::new(0);
    let base = discord_fetcher(&clock, Opts::default());
    let b2 = base.clone();
    let fetcher = FakeFetcher::new(&clock, move |req, c| {
        if req.url.starts_with("https://cdn.discordapp.com/icons/") {
            return Ok(raw(200, &PNG_BYTES, &[("content-type", "image/png")]));
        }
        b2.get(req, c)
    });
    let r = importer(MemStore::new(), fetcher.clone(), &clock);
    r.connect(&json!({ "token": TOKEN }));
    r.snapshot(&json!({ "guildId": MOCK_GUILD_ID }));
    let out = r.image(&json!({ "guildId": MOCK_GUILD_ID, "kind": "icon" }));
    assert_eq!(out["ok"], json!(true), "{out}");
    assert_eq!(out["mime"], json!("image/png"));
    use base64::Engine as _;
    assert_eq!(base64::engine::general_purpose::STANDARD.decode(out["dataB64"].as_str().unwrap()).unwrap(), PNG_BYTES);
    assert!(out.get("note").is_none());
    let cdn_call = fetcher.calls().into_iter().find(|c| c.url.contains("/icons/")).unwrap();
    assert_eq!(cdn_call.url, format!("https://cdn.discordapp.com/icons/{MOCK_GUILD_ID}/a_1234abcd.png?size=512"));
    assert_eq!(cdn_call.auth, None);
}

#[test]
fn error_mapping_gives_plain_words_never_discord_text_or_the_token() {
    let r = saved_token(Opts { status: Some(403), ..Default::default() });
    let out = r.h.snapshot(&json!({ "guildId": MOCK_GUILD_ID }));
    assert_failure(&out, "forbidden");
    assert!(!out.to_string().contains(TOKEN));
    // Every kind has a code and a sentence of ours.
    let table = [
        (ErrorKind::InvalidToken, "invalid_token"),
        (ErrorKind::Forbidden, "forbidden"),
        (ErrorKind::NotFound, "not_found"),
        (ErrorKind::MembersIntent, "members_intent"),
        (ErrorKind::RateLimited, "rate_limited"),
        (ErrorKind::Aborted, "aborted"),
        (ErrorKind::Timeout, "timeout"),
        (ErrorKind::Network, "network"),
        (ErrorKind::Server, "discord_down"),
        (ErrorKind::InvalidResponse, "invalid_response"),
    ];
    for (kind, code) in table {
        let e = describe_error(&DiscordApiError::new(kind, format!("raw text with Bot {TOKEN} in it")), Some(TOKEN));
        assert_failure(&e, code);
        assert!(!e.to_string().contains(TOKEN) && !e.to_string().contains("raw text"), "{e}");
    }
    let mut forbidden = DiscordApiError::new(ErrorKind::Forbidden, "x");
    forbidden.discord_code = Some(50013);
    assert_failure(&describe_error(&forbidden, None), "missing_access");
    let mut limited = DiscordApiError::new(ErrorKind::RateLimited, "x");
    limited.retry_after_ms = Some(2500);
    assert_eq!(describe_error(&limited, None)["error"]["retryAfterMs"], json!(2500));
    assert!(describe_error(&DiscordApiError::new(ErrorKind::RateLimited, "x"), None)["error"].get("retryAfterMs").is_none());
    let m = describe_error(&DiscordApiError::new(ErrorKind::MembersIntent, "x"), None);
    assert!(m["error"]["message"].as_str().unwrap().contains("Server Members Intent"));
}

#[test]
fn a_429_on_a_handler_surfaces_retry_after_ms() {
    let clock = FakeClock::new(0);
    let fetcher = FakeFetcher::new(&clock, |_, _| Ok(resp(429, &json!({ "retry_after": 600 }))));
    let store = MemStore::new();
    store.put(DISCORD_BOT_STORE_KEY, &json!({ "token": TOKEN, "botId": "800000000000000900", "botName": "x" }).to_string());
    let h = importer(store, fetcher, &clock);
    let out = h.list_guilds();
    assert_failure(&out, "rate_limited");
    assert_eq!(out["error"]["retryAfterMs"], json!(600_000));
}

#[test]
fn the_token_is_in_no_response_url_or_error_across_the_whole_flow() {
    let r = rig(Opts::default());
    let mut outs: Vec<Value> = vec![
        r.h.connect(&json!({ "token": TOKEN })),
        r.h.status(),
        r.h.check_app(),
        r.h.list_guilds(),
        r.h.snapshot(&json!({ "guildId": MOCK_GUILD_ID })),
        r.h.image(&json!({ "guildId": MOCK_GUILD_ID, "kind": "banner" })),
        r.h.history(&json!({ "guildId": MOCK_GUILD_ID, "channel": 1 })),
        r.h.media(&json!({ "ref": "11111111-1111-4111-8111-111111111111" })),
        r.h.connect(&json!({ "token": format!("Bot {TOKEN}") })),
    ];
    let failing = saved_token(Opts { status: Some(500), ..Default::default() });
    outs.push(failing.h.list_guilds());
    outs.push(failing.h.snapshot(&json!({ "guildId": MOCK_GUILD_ID })));
    for o in &outs {
        let text = o.to_string();
        assert!(!text.contains(TOKEN) && !text.contains("MTIzNDU2Nzg5MDEyMzQ1Njc4") && !text.contains("abcdefghijklmnopqrstuvwxyz0123456789"), "{text}");
    }
    for call in r.fetcher.calls().iter().chain(failing.fetcher.calls().iter()) {
        assert!(!call.url.contains("MTIzNDU2") && !call.url.contains(TOKEN), "{}", call.url);
        assert!(call.url.starts_with("https://discord.com/api/v10/") || call.url.starts_with("https://cdn.discordapp.com/") || call.url.starts_with("https://media.discordapp.net/"), "{}", call.url);
        if !call.url.starts_with("https://discord.com/api/") {
            assert_eq!(call.auth, None, "{}", call.url);
        }
    }
}

#[test]
fn cancel_aborts_the_request_in_flight_and_only_that_one() {
    let clock = FakeClock::new(0);
    let blocked_once = Arc::new(AtomicBool::new(false));
    let started = Arc::new(AtomicBool::new(false));
    let (b, s) = (blocked_once.clone(), started.clone());
    let fetcher = FakeFetcher::new(&clock, move |req, cancel| {
        if req.url.contains("/users/@me/guilds") && !b.swap(true, Ordering::SeqCst) {
            s.store(true, Ordering::SeqCst);
            // like the real HTTP layer: a blocked read returns the moment Cancel flips
            while !cancel.is_cancelled() {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            return Err(FetchError::Aborted);
        }
        Ok(resp(200, &json!([])))
    });
    let store = MemStore::new();
    store.put(DISCORD_BOT_STORE_KEY, &json!({ "token": TOKEN, "botId": "800000000000000900", "botName": "x" }).to_string());
    let h = importer(store, fetcher, &clock);
    let first = std::thread::scope(|sc| {
        let t = sc.spawn(|| h.list_guilds());
        while !started.load(Ordering::SeqCst) {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert_eq!(h.cancel(), json!({ "ok": true }));
        t.join().unwrap()
    });
    assert_failure(&first, "aborted");
    assert_eq!(first["error"]["message"], json!("Cancelled."));
    // a call that starts after the cancel gets a fresh signal
    assert_eq!(h.list_guilds(), json!({ "ok": true, "guilds": [] }));
}

#[test]
fn forget_also_aborts_what_is_in_flight() {
    let clock = FakeClock::new(0);
    let started = Arc::new(AtomicBool::new(false));
    let s = started.clone();
    let fetcher = FakeFetcher::new(&clock, move |_, cancel| {
        s.store(true, Ordering::SeqCst);
        while !cancel.is_cancelled() {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        Err(FetchError::Aborted)
    });
    let store = MemStore::new();
    store.put(DISCORD_BOT_STORE_KEY, &json!({ "token": TOKEN, "botId": "800000000000000900", "botName": "x" }).to_string());
    let h = importer(store.clone(), fetcher, &clock);
    let out = std::thread::scope(|sc| {
        let t = sc.spawn(|| h.list_guilds());
        while !started.load(Ordering::SeqCst) {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        h.forget();
        t.join().unwrap()
    });
    assert_failure(&out, "aborted");
    assert_eq!(store.len(), 0);
}

// ═════════════════════════════ snapshot.test.ts ═════════════════════════════

fn body_of(s: &GuildSnapshot) -> &Value {
    &s.body
}
fn roles_of(s: &GuildSnapshot) -> &Vec<Value> {
    s.body["roles"].as_array().unwrap()
}
fn channels_of(s: &GuildSnapshot) -> &Vec<Value> {
    s.body["channels"].as_array().unwrap()
}
fn chan<'a>(s: &'a GuildSnapshot, name: &str) -> &'a Value {
    channels_of(s).iter().find(|c| c["name"] == json!(name)).unwrap()
}
fn role_num(s: &GuildSnapshot, name: &str) -> i64 {
    roles_of(s).iter().find(|r| r["name"] == json!(name)).unwrap()["id"].as_i64().unwrap()
}
fn has_long_id(v: &Value) -> bool {
    regex::Regex::new(r"[0-9]{15,}").unwrap().is_match(&v.to_string())
}
fn not_mapped_has(s: &GuildSnapshot, pat: &str) -> bool {
    let re = regex::Regex::new(pat).unwrap();
    s.not_mapped.iter().any(|n| re.is_match(&n.item))
}

#[test]
fn snapshot_live_guild_to_template_wire_shape() {
    let (snapshot, images) = build_snapshot_at(&mock_guild(), &mock_channels(), &People::default(), MOCK_NOW);
    // renumbers ids to small ints; @everyone is 0; no snowflake leaves the machine
    assert_eq!((roles_of(&snapshot)[0]["id"].clone(), roles_of(&snapshot)[0]["name"].clone()), (json!(0), json!("@everyone")));
    assert!(!has_long_id(body_of(&snapshot)));
    for r in roles_of(&snapshot) {
        assert!(r["id"].as_i64().unwrap() < 1000);
    }
    for c in channels_of(&snapshot) {
        assert!(c["id"].as_i64().unwrap() < 500);
    }
    // roles run lowest to highest, managed (bot) roles are dropped and reported
    let names: Vec<&str> = roles_of(&snapshot).iter().map(|r| r["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["@everyone", "Farmhand", "Moderator", "Owner"]);
    assert!(not_mapped_has(&snapshot, r"Bot and integration roles \(1\)"));
    // permission strings, colours, hoist and mentionable verbatim
    let m = roles_of(&snapshot).iter().find(|r| r["name"] == json!("Moderator")).unwrap();
    assert_eq!((&m["color"], &m["hoist"], &m["mentionable"]), (&json!(15158332), &json!(true), &json!(true)));
    assert_ne!(m["permissions"].as_str().unwrap().parse::<u64>().unwrap() & 2, 0);
    // overwrites: role targets remapped, bot-role target dropped, member target anonymised
    let ows = chan(&snapshot, "mod-chat")["permission_overwrites"].as_array().unwrap();
    let mut role_targets: Vec<i64> = ows.iter().filter(|o| o["type"] == json!(0)).map(|o| o["id"].as_i64().unwrap()).collect();
    role_targets.sort();
    assert_eq!(role_targets, [0, 2]); // @everyone + Moderator; helper bot gone
    assert_eq!(ows.iter().find(|o| o["type"] == json!(1)).unwrap()["id"], json!(1));
    // parents and the system/AFK channels follow the new ids
    let rules = chan(&snapshot, "\u{1F4DC}\u{30FB}rules");
    assert_eq!(rules["parent_id"], chan(&snapshot, "INFO")["id"]);
    assert_eq!(body_of(&snapshot)["system_channel_id"], rules["id"]);
    assert_eq!(body_of(&snapshot)["afk_channel_id"], chan(&snapshot, "AFK")["id"]);
    assert_eq!(chan(&snapshot, "general")["parent_id"], Value::Null);
    // counts and emoji list (locked emoji skipped and reported)
    assert_eq!(snapshot.counts, SnapshotCounts { roles: 3, categories: 2, channels: 7, emojis: 2, members: 1, bans: 0 });
    let emojis: Vec<(String, bool)> = snapshot.emojis.iter().map(|e| (e.name.clone(), e.animated)).collect();
    assert_eq!(emojis, [("party_parrot".to_owned(), true), ("Tractor".to_owned(), false)]);
    assert!(not_mapped_has(&snapshot, r"1 unavailable emoji"));
    // lists what does not come over
    let items = snapshot.not_mapped.iter().map(|n| n.item.clone()).collect::<Vec<_>>().join("\n");
    for s in ["boosts", "Integrations", "AutoMod", "Welcome screen", "Vanity", "Threads", "Member accounts"] {
        assert!(items.contains(s), "{s}");
    }
    // remembers only hashes and ids for later image requests
    assert_eq!((images.icon_hash.as_deref(), images.banner_hash.as_deref()), (Some("a_1234abcd"), Some("bnr5678")));
    assert_eq!(images.emoji_ids.len(), 2);
    assert_eq!(snapshot.guild, SnapshotGuild { id: MOCK_GUILD_ID.into(), name: "Pixel Farm Co-op".into(), description: Some("A made-up server for tests".into()), has_icon: true, has_banner: true });
    // server settings
    assert_eq!(body_of(&snapshot)["preferred_locale"], json!("en-US"));
    assert_eq!(body_of(&snapshot)["verification_level"], json!(2));
}

#[test]
fn snapshot_survives_hostile_and_odd_input() {
    let odd_guild = json!({ "id": MOCK_GUILD_ID, "name": 42, "roles": "x", "emojis": [null, { "id": "nope" }] });
    let odd_channels = json!([null, { "id": "bad" }, { "id": "800000000000000099", "type": 0, "permission_overwrites": [{ "allow": 1 }, null] }]);
    let (s, _) = build_snapshot_at(&odd_guild, &odd_channels, &People::default(), MOCK_NOW);
    assert_eq!(s.guild.name, "Imported server");
    assert_eq!(s.counts.channels, 1);
    // and nothing at all
    let (empty, _) = build_snapshot_at(&Value::Null, &Value::Null, &People::default(), MOCK_NOW);
    assert_eq!(empty.counts, SnapshotCounts { roles: 0, categories: 0, channels: 0, emojis: 0, members: 0, bans: 0 });
}

#[test]
fn snapshot_caps_at_cipherline_limits_and_says_so() {
    let mut g = mock_guild();
    let mut roles = vec![g["roles"][0].clone()];
    roles.extend((0..260u64).map(|i| json!({ "id": (810_000_000_000_000_000u64 + i).to_string(), "name": format!("r{i}"), "permissions": "0", "position": i + 1 })));
    g["roles"] = Value::Array(roles);
    let chans: Vec<Value> = (0..510u64).map(|i| json!({ "id": (820_000_000_000_000_000u64 + i).to_string(), "type": 0, "name": format!("c{i}"), "position": i })).collect();
    let (s, _) = build_snapshot_at(&g, &Value::Array(chans), &People::default(), MOCK_NOW);
    assert_eq!((s.counts.roles, s.counts.channels), (250, 500));
    assert!(not_mapped_has(&s, r"10 roles"));
    assert!(not_mapped_has(&s, r"10 channels"));
}

fn people_set() -> People {
    People { members: mock_members().as_array().unwrap().clone(), bans: mock_bans().as_array().unwrap().clone(), ..Default::default() }
}

#[test]
fn snapshot_people_roles_member_overwrites_nicknames_bans() {
    let (s, _) = build_snapshot_at(&mock_guild(), &mock_channels(), &people_set(), MOCK_NOW);
    let by_id: HashMap<&str, &SnapshotMember> = s.members.iter().map(|m| (m.id.as_str(), m)).collect();
    let sam = by_id[MOCK_MEMBER_SAM];
    assert_eq!(sam.nick.as_deref(), Some("Sammy"));
    let mut sam_roles = sam.roles.clone();
    sam_roles.sort();
    let mut want = vec![role_num(&s, "Moderator"), role_num(&s, "Farmhand")];
    want.sort();
    assert_eq!(sam_roles, want);
    assert_eq!(by_id[MOCK_MEMBER_ALEX].roles, vec![role_num(&s, "Farmhand")]);
    assert_eq!(by_id[MOCK_MEMBER_ALEX].nick, None);
    assert_eq!((&by_id["900000000000000003"].roles, by_id["900000000000000003"].nick.as_deref()), (&Vec::<i64>::new(), Some("Q")));
    assert!(!by_id.contains_key("900000000000000004")); // nothing to carry
    // a member overwrite in the body names the SAME local number as that member
    let ow = chan(&s, "mod-chat")["permission_overwrites"].as_array().unwrap().iter().find(|o| o["type"] == json!(1)).unwrap().clone();
    assert_eq!(json!(by_id[MOCK_MEMBER_OVERWRITE].ref_), ow["id"]);
    assert!(!has_long_id(body_of(&s))); // still no Discord id in the body
    // bots are excluded everywhere: members, bans, overwrites
    assert!(!s.members.iter().any(|m| m.id == "800000000000000900"));
    assert_eq!(s.bans, [SnapshotBan { id: MOCK_BANNED.into(), reason: Some("Spam links".into()) }]);
    let mut chans = mock_channels();
    chans.as_array_mut().unwrap().iter_mut().find(|c| c["name"] == json!("mod-chat")).unwrap()["permission_overwrites"].as_array_mut().unwrap().push(json!({ "id": "800000000000000900", "type": 1, "allow": "1024", "deny": "0" }));
    let (out, _) = build_snapshot_at(&mock_guild(), &chans, &People { members: people_set().members, ..Default::default() }, MOCK_NOW);
    assert_eq!(chan(&out, "mod-chat")["permission_overwrites"].as_array().unwrap().iter().filter(|o| o["type"] == json!(1)).count(), 1);
    // counts and reports: people carried, timeouts not
    assert_eq!((s.counts.members, s.counts.bans), (4, 1));
    assert!(not_mapped_has(&s, r"Timeouts \(1\)"));
    // the serialised member keeps the API's field names
    let wire = serde_json::to_value(&s.members[0]).unwrap();
    assert!(wire.get("ref").is_some() && wire.get("id").is_some() && wire.get("roles").is_some());
}

fn tweaked_guild() -> Value {
    let mut g = mock_guild();
    for r in g["roles"].as_array_mut().unwrap() {
        match r["name"].as_str().unwrap() {
            "Moderator" => {
                r["icon"] = json!("abc123");
                r["colors"] = json!({ "primary_color": 15158332, "secondary_color": 3447003, "tertiary_color": null });
            }
            "Farmhand" => r["unicode_emoji"] = json!("\u{1F33E}"),
            "Owner" => r["icon"] = json!("../evil"),
            _ => {}
        }
    }
    g
}

fn final_pass_members() -> Vec<Value> {
    let mut v: Vec<Value> = mock_members().as_array().unwrap().clone();
    v[0]["joined_at"] = json!("2019-04-02T10:11:12.123000+00:00");
    v.push(json!({ "user": { "id": "900000000000000020", "username": "old-timer" }, "roles": [], "joined_at": "2016-01-05T00:00:00+00:00" }));
    v.push(json!({ "user": { "id": "900000000000000021", "username": "future" }, "roles": [], "joined_at": "2999-01-01T00:00:00+00:00" }));
    v.push(json!({ "user": { "id": "900000000000000022", "username": "pre-discord" }, "roles": [], "joined_at": "2010-01-01T00:00:00+00:00" }));
    v
}

#[test]
fn snapshot_final_pass_member_since_role_icons_gradients() {
    let (s, images) = build_snapshot_at(&tweaked_guild(), &mock_channels(), &People { members: final_pass_members(), ..Default::default() }, MOCK_NOW);
    let by_id: HashMap<&str, &SnapshotMember> = s.members.iter().map(|m| (m.id.as_str(), m)).collect();
    // every member with a plausible Discord join day comes over with it (the UTC day), even with no role
    assert_eq!((by_id[MOCK_MEMBER_SAM].joined_at.as_deref(), by_id[MOCK_MEMBER_SAM].nick.as_deref()), (Some("2019-04-02"), Some("Sammy")));
    let old = by_id["900000000000000020"];
    assert_eq!((old.roles.len(), old.joined_at.as_deref(), old.nick.as_deref()), (0, Some("2016-01-05"), None));
    // Future / before Discord existed: no day, and nothing else to carry, so not sent at all.
    assert!(!by_id.contains_key("900000000000000021"));
    assert!(!by_id.contains_key("900000000000000022"));
    assert!(!has_long_id(body_of(&s)));
    // role icons: pictures are remembered by snapshot role number (hash checked), emoji icons ride in the body
    assert_eq!(s.role_icons, vec![role_num(&s, "Moderator")]);
    assert_eq!(images.role_icons.get(&role_num(&s, "Moderator")), Some(&(mock_role_mod(), "abc123".to_owned())));
    assert!(!images.role_icons.contains_key(&role_num(&s, "Owner"))); // '../evil' is not a CDN hash
    let farm = roles_of(&s).iter().find(|r| r["name"] == json!("Farmhand")).unwrap();
    assert_eq!(farm["unicode_emoji"], json!("\u{1F33E}"));
    let moderator = roles_of(&s).iter().find(|r| r["name"] == json!("Moderator")).unwrap();
    assert_eq!(moderator["colors"]["primary_color"], json!(15158332));
    assert_eq!(moderator["colors"]["secondary_color"], json!(3447003));
    // slowmode and age-restricted travel in the body for the API mapper
    let rules = chan(&s, "\u{1F4DC}\u{30FB}rules");
    assert_eq!((&rules["rate_limit_per_user"], &rules["nsfw"]), (&json!(10), &json!(false)));
}

#[test]
fn snapshot_stickers_come_over_named_uniquely_lottie_and_locked_are_counted() {
    let stickers = vec![
        json!({ "id": "800000000000000060", "name": "Wave Hello!", "description": "Hi there", "tags": "wave, Hello", "format_type": 1 }),
        json!({ "id": "800000000000000061", "name": "wave hello", "tags": "\u{1F44B}", "format_type": 2 }),
        json!({ "id": "800000000000000062", "name": "Party", "format_type": 4 }),
        json!({ "id": "800000000000000063", "name": "Spinny", "format_type": 3 }),
        json!({ "id": "800000000000000064", "name": "Locked", "format_type": 1, "available": false }),
        json!({ "id": "not-an-id", "name": "x", "format_type": 1 }),
    ];
    let (s, images) = build_snapshot_at(&tweaked_guild(), &mock_channels(), &People { stickers: StickerList::List(stickers), ..Default::default() }, MOCK_NOW);
    assert_eq!(
        s.stickers,
        vec![
            SnapshotSticker { id: "800000000000000060".into(), name: "wave_hello".into(), description: Some("Hi there".into()), tags: vec!["wave".into(), "hello".into()], animated: false },
            SnapshotSticker { id: "800000000000000061".into(), name: "wave_hello_2".into(), description: None, tags: vec![], animated: true },
            SnapshotSticker { id: "800000000000000062".into(), name: "party".into(), description: None, tags: vec![], animated: true },
        ]
    );
    let files: Vec<(String, StickerFile)> = images.stickers.iter().map(|(k, v)| (k.clone(), *v)).collect();
    assert_eq!(files, [("800000000000000060".into(), StickerFile::Png), ("800000000000000061".into(), StickerFile::Png), ("800000000000000062".into(), StickerFile::Gif)]);
    assert!(not_mapped_has(&s, r"Stickers \(1 Lottie\)"));
    assert!(not_mapped_has(&s, r"1 unavailable sticker"));
    assert!(!not_mapped_has(&s, r"Cipherline has no server stickers"));
    // the wire shape omits an absent description
    assert!(serde_json::to_value(&s.stickers[1]).unwrap().get("description").is_none());
    // An unreadable sticker list (403) is said, not fatal.
    let (u, _) = build_snapshot_at(&tweaked_guild(), &mock_channels(), &People { stickers: StickerList::Unreadable, ..Default::default() }, MOCK_NOW);
    assert!(u.not_mapped.iter().any(|n| n.reason.contains("could not read the server's stickers")));
}

#[test]
fn snapshot_over_the_people_cap_keeps_role_people_first_then_the_longest_standing() {
    let mut members: Vec<Value> = (0..10_005u64)
        .map(|i| json!({ "user": { "id": (910_000_000_000_000_000u64 + i).to_string(), "username": format!("m{i}") }, "roles": [], "joined_at": format!("20{:02}-01-01T00:00:00Z", 17 + (i % 9)) }))
        .collect();
    members.extend(mock_members().as_array().unwrap().clone());
    let (s, _) = build_snapshot_at(&tweaked_guild(), &mock_channels(), &People { members: members.clone(), ..Default::default() }, MOCK_NOW);
    assert_eq!(s.members.len(), 10_000);
    let ids: std::collections::HashSet<&str> = s.members.iter().map(|m| m.id.as_str()).collect();
    for keep in [MOCK_MEMBER_SAM, MOCK_MEMBER_ALEX, MOCK_MEMBER_OVERWRITE] {
        assert!(ids.contains(keep), "{keep}");
    }
    let dropped: Vec<&Value> = members.iter().filter(|m| m.get("joined_at").is_some() && !ids.contains(m["user"]["id"].as_str().unwrap())).collect();
    assert!(!dropped.is_empty());
    assert!(dropped.iter().all(|m| m["joined_at"].as_str().unwrap() >= "2025")); // the newest went
    assert!(not_mapped_has(&s, r"member since"));
}

#[test]
fn snapshot_helpers_sticker_name_tags_and_join_day() {
    assert_eq!(sticker_name_of(Some(&json!("Caf\u{00E9} Time!!"))), "cafe_time");
    assert_eq!(sticker_name_of(Some(&json!("!"))), "sticker");
    assert_eq!(sticker_name_of(None), "sticker");
    assert_eq!(sticker_name_of(Some(&json!("a".repeat(40)))).len(), 32);
    assert_eq!(sticker_tags_of(Some(&json!("a,b,c,d,e,f,g"))).len(), 5);
    assert_eq!(sticker_tags_of(Some(&json!(5))), Vec::<String>::new());
    assert_eq!(joined_day(Some(&json!("2015-05-12T23:59:59Z")), MOCK_NOW), None);
    assert_eq!(joined_day(Some(&json!("2015-05-13T00:00:00Z")), MOCK_NOW).as_deref(), Some("2015-05-13"));
    assert_eq!(joined_day(Some(&json!(5)), MOCK_NOW), None);
    assert_eq!(joined_day(Some(&json!("x".repeat(41))), MOCK_NOW), None);
}

fn routed_fetcher(clock: &Arc<FakeClock>, routes: Vec<(String, Value)>) -> Arc<FakeFetcher> {
    let routes: HashMap<String, Value> = routes.into_iter().collect();
    FakeFetcher::new(clock, move |req, _| {
        let path = req.url.strip_prefix(API).unwrap_or(req.url);
        Ok(match routes.get(path) {
            Some(v) => resp(200, v),
            None => resp(404, &json!({ "code": 10004 })),
        })
    })
}

fn gp(suffix: &str) -> String {
    format!("/guilds/{MOCK_GUILD_ID}{suffix}")
}

#[test]
fn fetch_snapshot_reads_guild_channels_members_and_bans_with_bot_authorised_requests() {
    let clock = FakeClock::new(0);
    let f = routed_fetcher(&clock, vec![(gp(""), mock_guild()), (gp("/channels"), mock_channels()), (gp("/members?limit=1000&after=0"), mock_members()), (gp("/bans?limit=1000&after=0"), mock_bans())]);
    let (s, _) = fetch_guild_snapshot(&mut client_for(&f, &clock), MOCK_GUILD_ID, &Cancel::new()).unwrap();
    assert_eq!((s.counts.channels, s.counts.members, s.counts.bans), (7, 4, 1));
    assert_eq!(f.calls().len(), 5); // + GET /guilds/:id/stickers (404 here: reported, not fatal)
    assert!(f.calls().iter().all(|c| c.auth.is_some()));
    assert!(s.not_mapped.iter().any(|n| n.item == "Stickers"));
}

#[test]
fn fetch_snapshot_pages_the_member_list_1000_at_a_time() {
    let page1: Vec<Value> = (0..1000u64).map(|i| json!({ "user": { "id": (910_000_000_000_000_000u64 + i).to_string() }, "roles": ["800000000000000002"] })).collect();
    let page2 = vec![json!({ "user": { "id": "920000000000000000" }, "roles": ["800000000000000002"] })];
    let clock = FakeClock::new(0);
    let f = routed_fetcher(
        &clock,
        vec![
            (gp(""), mock_guild()),
            (gp("/channels"), mock_channels()),
            (gp("/members?limit=1000&after=0"), Value::Array(page1)),
            (gp("/members?limit=1000&after=910000000000000999"), Value::Array(page2)),
            (gp("/bans?limit=1000&after=0"), json!([])),
        ],
    );
    let (s, _) = fetch_guild_snapshot(&mut client_for(&f, &clock), MOCK_GUILD_ID, &Cancel::new()).unwrap();
    assert_eq!(s.members.len(), 1002); // 1,001 + the overwrite target
}

#[test]
fn fetch_snapshot_members_intent_off_is_a_clear_error_and_nothing_else_is_read() {
    let clock = FakeClock::new(0);
    let routes: HashMap<String, Value> = [(gp(""), mock_guild()), (gp("/channels"), mock_channels())].into_iter().collect();
    let f = FakeFetcher::new(&clock, move |req, _| {
        let path = req.url.strip_prefix(API).unwrap_or(req.url);
        if path.contains("/members?") {
            return Ok(resp(403, &json!({ "message": "Missing Access", "code": 50001 })));
        }
        Ok(routes.get(path).map_or_else(|| resp(404, &json!({})), |v| resp(200, v)))
    });
    let e = kind_of(fetch_guild_snapshot(&mut client_for(&f, &clock), MOCK_GUILD_ID, &Cancel::new()));
    assert_eq!((e.kind, e.discord_code), (ErrorKind::MembersIntent, Some(50001)));
    assert!(!f.urls().iter().any(|u| u.contains("/bans")));
    let shown = describe_error(&DiscordApiError::new(ErrorKind::MembersIntent, "x"), None);
    assert_eq!(shown["error"]["code"], json!("members_intent"));
    assert!(shown["error"]["message"].as_str().unwrap().contains("Server Members Intent"));
}

#[test]
fn fetch_snapshot_a_bot_that_may_not_read_bans_goes_on_and_says_so() {
    let clock = FakeClock::new(0);
    let routes: HashMap<String, Value> = [(gp(""), mock_guild()), (gp("/channels"), mock_channels()), (gp("/members?limit=1000&after=0"), mock_members())].into_iter().collect();
    let f = FakeFetcher::new(&clock, move |req, _| {
        let path = req.url.strip_prefix(API).unwrap_or(req.url);
        if path.contains("/bans?") {
            return Ok(resp(403, &json!({ "code": 50013 })));
        }
        Ok(routes.get(path).map_or_else(|| resp(404, &json!({})), |v| resp(200, v)))
    });
    let (s, _) = fetch_guild_snapshot(&mut client_for(&f, &clock), MOCK_GUILD_ID, &Cancel::new()).unwrap();
    assert!(s.bans.is_empty());
    assert!(s.not_mapped.iter().any(|n| n.item == "Bans"));
}

#[test]
fn fetch_snapshot_rejects_a_body_for_a_different_guild_and_a_bad_id_before_any_request() {
    let clock = FakeClock::new(0);
    let mut other = mock_guild();
    other["id"] = json!("800000000000000002");
    let f = routed_fetcher(&clock, vec![(gp(""), other)]);
    let mut c = client_for(&f, &clock);
    assert_eq!(kind_of(fetch_guild_snapshot(&mut c, MOCK_GUILD_ID, &Cancel::new())).kind, ErrorKind::InvalidResponse);
    assert_eq!(kind_of(fetch_guild_snapshot(&mut c, "../../users/@me", &Cancel::new())).kind, ErrorKind::InvalidResponse);
    assert_eq!(f.calls().len(), 1);
}

fn refs_basic() -> ImageRefs {
    ImageRefs {
        icon_hash: Some("a_1234abcd".into()),
        emoji_ids: ["800000000000000040".to_owned(), "800000000000000041".to_owned()].into_iter().collect(),
        animated_emoji: ["800000000000000040".to_owned()].into_iter().collect(),
        ..Default::default()
    }
}

/// A CDN that answers `routes` (path under either media host) with PNG bytes, `big` with a declared 99 MB GIF, else 404.
fn cdn_fetcher(clock: &Arc<FakeClock>, routes: Vec<&'static str>, big: Vec<&'static str>) -> Arc<FakeFetcher> {
    FakeFetcher::new(clock, move |req, _| {
        let path = req.url.trim_start_matches("https://cdn.discordapp.com").trim_start_matches("https://media.discordapp.net");
        if big.contains(&path) {
            return Ok(raw(200, &[], &[("content-type", "image/gif"), ("content-length", "99999999")]));
        }
        if routes.contains(&path) {
            return Ok(raw(200, &PNG_BYTES[..4], &[("content-type", "image/png")]));
        }
        Ok(raw(404, b"{}", &[]))
    })
}

fn image(f: &Arc<FakeFetcher>, clock: &Arc<FakeClock>, refs: &ImageRefs, req: ImageRequest) -> ApiResult<FetchedImage> {
    fetch_guild_image(&mut client_for(f, clock), MOCK_GUILD_ID, refs, &req, &Cancel::new())
}

#[test]
fn image_icon_uses_the_png_endpoint_without_auth() {
    let clock = FakeClock::new(0);
    let f = cdn_fetcher(&clock, vec!["/icons/800000000000000001/a_1234abcd.png?size=512"], vec![]);
    let r = image(&f, &clock, &refs_basic(), ImageRequest::Icon).unwrap();
    assert_eq!(r.mime, "image/png");
    assert_eq!(f.calls()[0].auth, None);
}

#[test]
fn image_a_guild_without_a_banner_has_nothing_to_fetch() {
    let clock = FakeClock::new(0);
    let f = cdn_fetcher(&clock, vec![], vec![]);
    assert_eq!(kind_of(image(&f, &clock, &refs_basic(), ImageRequest::Banner)).kind, ErrorKind::NotFound);
    assert!(f.calls().is_empty());
}

#[test]
fn image_emoji_only_ids_from_the_snapshot() {
    let clock = FakeClock::new(0);
    let f = cdn_fetcher(&clock, vec!["/emojis/800000000000000041.png?size=128"], vec![]);
    assert_eq!(kind_of(image(&f, &clock, &refs_basic(), ImageRequest::Emoji { emoji_id: "999999999999999999".into() })).kind, ErrorKind::NotFound);
    let r = image(&f, &clock, &refs_basic(), ImageRequest::Emoji { emoji_id: "800000000000000041".into() }).unwrap();
    assert_eq!(r.bytes.len(), 4);
}

#[test]
fn image_animated_emoji_falls_back_to_a_still_png_when_the_gif_is_over_the_cap() {
    let clock = FakeClock::new(0);
    let f = cdn_fetcher(&clock, vec!["/emojis/800000000000000040.png?size=128"], vec!["/emojis/800000000000000040.gif?size=128"]);
    let r = image(&f, &clock, &refs_basic(), ImageRequest::Emoji { emoji_id: "800000000000000040".into() }).unwrap();
    assert!(r.note.unwrap().contains("animation dropped"));
    assert_eq!(f.calls().len(), 2);
}

#[test]
fn image_role_icon_by_snapshot_role_number_only() {
    let clock = FakeClock::new(0);
    let mut with_icons = refs_basic();
    with_icons.role_icons.insert(2, ("800000000000000003".into(), "abc123".into()));
    let f = cdn_fetcher(&clock, vec!["/role-icons/800000000000000003/abc123.png?size=128"], vec![]);
    let r = image(&f, &clock, &with_icons, ImageRequest::RoleIcon { role: 2 }).unwrap();
    assert_eq!(r.mime, "image/png");
    assert_eq!(f.urls(), ["https://cdn.discordapp.com/role-icons/800000000000000003/abc123.png?size=128"]);
    assert_eq!(kind_of(image(&f, &clock, &with_icons, ImageRequest::RoleIcon { role: 1 })).kind, ErrorKind::NotFound);
    assert_eq!(kind_of(image(&f, &clock, &refs_basic(), ImageRequest::RoleIcon { role: 2 })).kind, ErrorKind::NotFound);
}

#[test]
fn image_sticker_through_the_media_path_only_for_a_kept_sticker() {
    let clock = FakeClock::new(0);
    let mut with = refs_basic();
    with.stickers.insert("800000000000000060".into(), StickerFile::Png);
    with.stickers.insert("800000000000000062".into(), StickerFile::Gif);
    let f = cdn_fetcher(&clock, vec!["/stickers/800000000000000060.png", "/stickers/800000000000000062.gif"], vec![]);
    image(&f, &clock, &with, ImageRequest::Sticker { sticker_id: "800000000000000060".into() }).unwrap();
    image(&f, &clock, &with, ImageRequest::Sticker { sticker_id: "800000000000000062".into() }).unwrap();
    assert_eq!(f.urls(), ["https://media.discordapp.net/stickers/800000000000000060.png", "https://media.discordapp.net/stickers/800000000000000062.gif"]);
    assert!(f.calls().iter().all(|c| c.auth.is_none()));
    assert_eq!(kind_of(image(&f, &clock, &with, ImageRequest::Sticker { sticker_id: "800000000000000063".into() })).kind, ErrorKind::NotFound);
}

#[test]
fn image_an_unexpected_file_type_is_refused() {
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, |_, _| Ok(raw(200, b"<svg/>", &[("content-type", "image/svg+xml")])));
    assert_eq!(kind_of(image(&f, &clock, &refs_basic(), ImageRequest::Icon)).kind, ErrorKind::InvalidResponse);
}

// ═════════════════════════════ history.test.ts ═════════════════════════════

fn pager(all: Vec<Value>) -> impl Fn(&HttpRequest, &Cancel) -> Result<HttpResponse, FetchError> + Send + Sync + 'static {
    let index: HashMap<String, usize> = all.iter().enumerate().map(|(i, m)| (m["id"].as_str().unwrap().to_owned(), i)).collect();
    move |req, _| {
        let u = url::Url::parse(req.url).unwrap();
        let q: HashMap<String, String> = u.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        let start = q.get("before").map_or(0, |b| index[b] + 1);
        let limit: usize = q.get("limit").map_or(50, |l| l.parse().unwrap());
        Ok(resp(200, &Value::Array(all[start.min(all.len())..(start + limit).min(all.len())].to_vec())))
    }
}

/// A channel of `n` messages, one per `step_ms` going back from `now`.
fn long_channel(n: u64, now: i64, step_ms: i64) -> Vec<Value> {
    let alex = people().alex;
    (0..n)
        .map(|i| {
            json!({ "id": (700_000_000_000_000_000u64 + (n - i)).to_string(), "type": 0, "content": format!("m{}", n - i),
                "timestamp": super::util::iso_string(now - i as i64 * step_ms), "author": alex, "mentions": [], "attachments": [], "embeds": [] })
        })
        .collect()
}

const WNOW: i64 = 1_795_305_600_000; // 2026-11-22T00:00:00Z
const DAY: i64 = 86_400_000;

fn window_of(all: Vec<Value>) -> (ApiResult<ChannelWindow>, Arc<FakeFetcher>) {
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, pager(all));
    let r = fetch_channel_window(&mut client_for(&f, &clock), MOCK_TEXT_CHANNEL, &MediaRegistry::new(), &Cancel::new(), &WindowOpts { now: Some(WNOW), ..Default::default() });
    (r, f)
}

#[test]
fn window_no_messages_in_30_days_of_12000_gives_the_last_1000() {
    let (r, _) = window_of(long_channel(12_000, WNOW - 60 * DAY, 60_000)); // newest is 60 days old
    let r = r.unwrap();
    assert_eq!(r.messages.len(), 1000);
    assert!(r.truncated);
    assert!(!r.ceiling_hit);
    assert_eq!(r.messages.last().unwrap().content, "m12000"); // oldest first, ends at the newest
}

#[test]
fn window_8000_in_the_last_30_days_gives_all_8000() {
    let recent: Vec<Value> = long_channel(9_000, WNOW, 5 * 60_000).into_iter().take(8_000).collect();
    let old: Vec<Value> = long_channel(1_000, WNOW - 40 * DAY, 60_000)
        .into_iter()
        .map(|mut m| {
            let n: u64 = m["id"].as_str().unwrap().parse::<u64>().unwrap() % 100_000;
            m["id"] = json!((600_000_000_000_000_000u64 + n).to_string());
            m
        })
        .collect();
    let (r, _) = window_of([recent, old].concat());
    let r = r.unwrap();
    assert_eq!(r.messages.len(), 8000);
    assert!(r.truncated);
}

#[test]
fn window_300_in_all_gives_all_300_untruncated() {
    let (r, _) = window_of(long_channel(300, WNOW - 400 * DAY, 3_600_000));
    let r = r.unwrap();
    assert_eq!(r.messages.len(), 300);
    assert!(!r.truncated);
}

#[test]
fn window_the_25000_ceiling_flags_it_and_never_reads_a_page_more() {
    let (r, f) = window_of(long_channel(30_000, WNOW, 60_000));
    let r = r.unwrap();
    assert_eq!(r.messages.len(), 25_000);
    assert!(r.ceiling_hit && r.truncated);
    let urls = f.urls();
    assert_eq!(urls.len(), 251); // 250 pages of 100 + a one-message peek, never a page more
    assert_eq!(urls.iter().filter(|u| u.contains("limit=100")).count(), 250);
}

#[test]
fn window_positive_control_exactly_25000_recent_is_not_flagged_as_cut() {
    let (r, _) = window_of(long_channel(25_000, WNOW, 60_000));
    let r = r.unwrap();
    assert_eq!(r.messages.len(), 25_000);
    assert!(!r.ceiling_hit);
}

#[test]
fn window_refuses_a_non_snowflake_channel_id_before_any_request() {
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, |_, _| Ok(resp(200, &json!([]))));
    let e = kind_of(fetch_channel_window(&mut client_for(&f, &clock), "../x", &MediaRegistry::new(), &Cancel::new(), &WindowOpts::default()));
    assert_eq!(e.kind, ErrorKind::InvalidResponse);
    assert!(f.calls().is_empty());
}

fn raw_reaction_message(id: &str, reactions: Value) -> Value {
    json!({ "id": id, "type": 0, "content": "x", "timestamp": "2026-11-20T00:00:00Z", "author": people().alex, "mentions": [], "attachments": [], "embeds": [], "reactions": reactions })
}

#[test]
fn reactions_normalize_keeps_emoji_and_count_junk_dropped() {
    let m = normalize_message(
        &raw_reaction_message(
            "700000000000000001",
            json!([
                { "count": 3, "emoji": { "id": null, "name": "\u{1F389}" } },
                { "count": 1, "emoji": { "id": "800000000000000040", "name": "party_parrot", "animated": true } },
                { "count": 0, "emoji": { "id": null, "name": "\u{1F44D}" } },
                { "count": 2, "emoji": { "id": "800000000000000041", "name": "bad name!" } },
            ]),
        ),
        &MediaRegistry::new(),
        MOCK_TEXT_CHANNEL,
    )
    .unwrap();
    assert_eq!(
        m.reactions,
        vec![
            ImportReaction { emoji: ImportReactionEmoji { id: None, name: "\u{1F389}".into(), animated: false }, count: 3, users: vec![] },
            ImportReaction { emoji: ImportReactionEmoji { id: Some("800000000000000040".into()), name: "party_parrot".into(), animated: true }, count: 1, users: vec![] },
        ]
    );
}

#[test]
fn reactions_fetch_reactors_uses_the_right_route_marks_bots_and_the_budget_stops_it() {
    let clock = FakeClock::new(0);
    let sam = people().sam;
    let f = FakeFetcher::new(&clock, move |_, _| Ok(resp(200, &json!([{ "id": sam["id"], "username": "sam", "global_name": "Sam" }, { "id": "900000000000000077", "username": "helper", "bot": true }]))));
    let reg = MediaRegistry::new();
    let mut msgs = vec![
        normalize_message(&raw_reaction_message("700000000000000002", json!([{ "count": 5, "emoji": { "id": null, "name": "\u{1F389}" } }, { "count": 1, "emoji": { "id": "800000000000000040", "name": "party_parrot" } }])), &reg, MOCK_TEXT_CHANNEL).unwrap(),
        normalize_message(&raw_reaction_message("700000000000000001", json!([{ "count": 1, "emoji": { "id": null, "name": "\u{1F44D}" } }])), &reg, MOCK_TEXT_CHANNEL).unwrap(),
    ];
    let spent = fetch_reactors(&mut client_for(&f, &clock), MOCK_TEXT_CHANNEL, &mut [&mut msgs], &Cancel::new(), 2, None).unwrap();
    assert_eq!(spent, 2);
    let urls = f.urls();
    assert!(urls[0].contains(&format!("/messages/700000000000000002/reactions/{}?limit=100&type=0", super::util::encode_uri_component("\u{1F389}"))), "{}", urls[0]);
    assert!(urls[1].contains(&format!("/reactions/{}?limit=100", super::util::encode_uri_component("party_parrot:800000000000000040"))), "{}", urls[1]);
    assert_eq!(
        msgs[0].reactions[0].users,
        vec![ImportReactor { id: people().sam["id"].as_str().unwrap().into(), name: "Sam".into(), kind: "user".into() }, ImportReactor { id: "900000000000000077".into(), name: "helper".into(), kind: "app".into() }]
    );
    assert_eq!(msgs[0].reactions[0].count, 5); // Discord's total kept
    assert!(msgs[1].reactions[0].users.is_empty()); // past the budget: emoji + count, no names
}

#[test]
fn reactions_the_same_message_in_the_window_and_the_pins_is_filled_in_both() {
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, |_, _| Ok(resp(200, &json!([{ "id": "900000000000000077", "username": "helper" }]))));
    let reg = MediaRegistry::new();
    let m = normalize_message(&raw_reaction_message("700000000000000002", json!([{ "count": 1, "emoji": { "id": null, "name": "\u{1F389}" } }])), &reg, MOCK_TEXT_CHANNEL).unwrap();
    let (mut window, mut pins) = (vec![m.clone()], vec![m]);
    let spent = fetch_reactors(&mut client_for(&f, &clock), MOCK_TEXT_CHANNEL, &mut [&mut window, &mut pins], &Cancel::new(), 500, None).unwrap();
    assert_eq!(spent, 1); // one request serves both copies
    assert_eq!(window[0].reactions[0].users.len(), 1);
    assert_eq!(pins[0].reactions[0].users.len(), 1);
}

#[test]
fn reactions_a_missing_message_is_skipped_but_an_abort_stops() {
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, |_, _| Ok(resp(404, &json!({ "code": 10008 }))));
    let reg = MediaRegistry::new();
    let mut msgs = vec![normalize_message(&raw_reaction_message("700000000000000002", json!([{ "count": 1, "emoji": { "id": null, "name": "\u{1F389}" } }])), &reg, MOCK_TEXT_CHANNEL).unwrap()];
    assert_eq!(fetch_reactors(&mut client_for(&f, &clock), MOCK_TEXT_CHANNEL, &mut [&mut msgs], &Cancel::new(), 500, None).unwrap(), 1);
    assert!(msgs[0].reactions[0].users.is_empty());
    let cancel = Cancel::new();
    cancel.cancel();
    assert_eq!(kind_of(fetch_reactors(&mut client_for(&f, &clock), MOCK_TEXT_CHANNEL, &mut [&mut msgs], &cancel, 500, None)).kind, ErrorKind::Aborted);
}

fn normalized_all() -> (Vec<Option<ImportMessage>>, MediaRegistry) {
    let reg = MediaRegistry::new();
    let msgs = mock_channel_messages(MOCK_NOW).iter().map(|m| normalize_message(m, &reg, MOCK_TEXT_CHANNEL)).collect();
    (msgs, reg)
}

fn by_id(msgs: &[Option<ImportMessage>], n: u64) -> &ImportMessage {
    msgs.iter().flatten().find(|m| m.id == hsf(n)).unwrap()
}

#[test]
fn normalize_drops_system_messages_only_words_come_over() {
    let (msgs, _) = normalized_all();
    assert_eq!(msgs.iter().filter(|m| m.is_none()).count(), 1); // the type-7 join
}

#[test]
fn normalize_authors_display_name_handle_and_kind() {
    let (msgs, _) = normalized_all();
    let a = &by_id(&msgs, 100).author;
    assert_eq!((a.id.as_str(), a.name.as_str(), a.username.as_deref(), a.kind.as_str()), (people().alex["id"].as_str().unwrap(), "Alex", Some("alex_92"), "user"));
    let bot = &by_id(&msgs, 104).author;
    assert_eq!((bot.name.as_str(), bot.username.as_deref(), bot.kind.as_str()), ("FarmBot", None, "app"));
    let r = by_id(&msgs, 100).author.avatar_ref.clone().unwrap();
    assert!(r.len() == 36 && r.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'));
    assert_eq!(by_id(&msgs, 102).author.avatar_ref, None);
}

#[test]
fn normalize_replies_edits_voice_polls_embeds_stickers_pins() {
    let (msgs, _) = normalized_all();
    assert_eq!(by_id(&msgs, 103).reply_to, Some(hsf(102)));
    assert_eq!(by_id(&msgs, 103).mention_names[people().sam["id"].as_str().unwrap()], "Sam");
    assert!(by_id(&msgs, 105).edited);
    let voice = &by_id(&msgs, 106).files[0];
    assert!(voice.voice);
    assert_eq!(voice.mime, "audio/ogg");
    assert_eq!(by_id(&msgs, 107).poll, Some(ImportPoll { question: "Next crop?".into(), answers: vec![ImportPollAnswer { text: "Corn".into(), votes: 4 }, ImportPollAnswer { text: "Beans".into(), votes: 2 }] }));
    let e = &by_id(&msgs, 104).embeds[0];
    assert_eq!(e.title.as_deref(), Some("Tomorrow"));
    assert_eq!(e.fields, vec![ImportEmbedField { name: "Wind".into(), value: "8 km/h".into() }]);
    assert_eq!(by_id(&msgs, 108).stickers, ["wave"]);
    assert!(by_id(&msgs, 108).pinned);
    // ISO timestamps, the way toISOString writes them
    assert_eq!(by_id(&msgs, 108).ts, super::util::iso_string(MOCK_NOW - 60 * 60_000));
}

#[test]
fn normalize_sticker_items_get_an_opaque_ref_and_no_url_reaches_the_renderer() {
    let reg = MediaRegistry::new();
    let mut raw_msg = mock_channel_messages(MOCK_NOW)[0].clone();
    raw_msg["sticker_items"] = json!([
        { "id": "800000000000000060", "name": "Wave", "format_type": 1 },
        { "id": "800000000000000062", "name": "Party", "format_type": 4 },
        { "id": "800000000000000063", "name": "Spinny", "format_type": 3 },
        { "id": "nope", "name": "x", "format_type": 1 },
    ]);
    let m = normalize_message(&raw_msg, &reg, MOCK_TEXT_CHANNEL).unwrap();
    let got: Vec<(String, String, Value, bool)> = m.sticker_items.iter().map(|x| (x.id.clone(), x.name.clone(), x.format.clone(), x.ref_.is_some())).collect();
    assert_eq!(got, [("800000000000000060".into(), "Wave".into(), json!(1), true), ("800000000000000062".into(), "Party".into(), json!(4), true), ("800000000000000063".into(), "Spinny".into(), json!(3), false)]);
    assert_eq!(reg.get(m.sticker_items[0].ref_.as_ref().unwrap()).unwrap().url, "https://media.discordapp.net/stickers/800000000000000060.png");
    assert_eq!(reg.get(m.sticker_items[1].ref_.as_ref().unwrap()).unwrap().url, "https://media.discordapp.net/stickers/800000000000000062.gif");
    assert!(!serde_json::to_string(&m).unwrap().contains("discordapp"));
}

#[test]
fn normalize_file_urls_never_leave_the_host_only_an_opaque_ref() {
    let (msgs, reg) = normalized_all();
    let f = &by_id(&msgs, 102).files[0];
    assert!(f.ref_.len() == 36);
    let all: Vec<&ImportMessage> = msgs.iter().flatten().collect();
    assert!(!serde_json::to_string(&all).unwrap().contains("cdn.discordapp.com"));
    assert!(reg.get(&f.ref_).unwrap().url.contains("/attachments/"));
}

#[test]
fn normalize_serialises_with_the_renderers_field_names() {
    let (msgs, _) = normalized_all();
    let v = serde_json::to_value(by_id(&msgs, 103)).unwrap();
    for k in ["id", "ts", "edited", "author", "content", "mentionNames", "replyTo", "files", "embeds", "stickers", "stickerItems", "forwarded", "poll", "pinned", "reactions"] {
        assert!(v.get(k).is_some(), "{k}");
    }
    assert!(v["author"].get("avatarRef").is_some());
    let f = serde_json::to_value(&by_id(&msgs, 102).files[0]).unwrap();
    assert!(f.get("ref").is_some() && f.get("embedImage").is_none());
}

#[test]
fn pins_read_the_paginated_route_newest_first_including_pins_older_than_the_window() {
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, |req, _| Ok(if req.url.contains("/messages/pins") { resp(200, &mock_pins(MOCK_NOW)) } else { resp(404, &json!({})) }));
    let pins = fetch_channel_pins(&mut client_for(&f, &clock), MOCK_TEXT_CHANNEL, &MediaRegistry::new(), &Cancel::new()).unwrap();
    assert_eq!(pins.iter().map(|p| p.id.clone()).collect::<Vec<_>>(), [hsf(108), hsf(100), hsf(50)]);
    assert!(pins.iter().all(|p| p.pinned));
}

#[test]
fn pins_fall_back_to_the_legacy_route() {
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, |req, _| Ok(if req.url.ends_with("/pins") { resp(200, &json!([mock_pins(MOCK_NOW)["items"][2]["message"].clone()])) } else { resp(404, &json!({})) }));
    let pins = fetch_channel_pins(&mut client_for(&f, &clock), MOCK_TEXT_CHANNEL, &MediaRegistry::new(), &Cancel::new()).unwrap();
    assert_eq!(pins.iter().map(|p| p.id.clone()).collect::<Vec<_>>(), [hsf(50)]);
    assert!(pins[0].pinned);
}

#[test]
fn pins_a_real_failure_is_not_swallowed_by_the_fallback() {
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, |_, _| Ok(resp(401, &json!({}))));
    assert_eq!(kind_of(fetch_channel_pins(&mut client_for(&f, &clock), MOCK_TEXT_CHANNEL, &MediaRegistry::new(), &Cancel::new())).kind, ErrorKind::InvalidToken);
}

fn registered_pumpkins() -> (MediaRegistry, String, Value) {
    let reg = MediaRegistry::new();
    let raw_msg = mock_channel_messages(MOCK_NOW).into_iter().find(|m| m["id"] == json!(hsf(102))).unwrap();
    let n = normalize_message(&raw_msg, &reg, MOCK_TEXT_CHANNEL).unwrap();
    (reg, n.files[0].ref_.clone(), raw_msg)
}

#[test]
fn media_never_sends_the_bot_token_to_the_media_host() {
    let (reg, r, _) = registered_pumpkins();
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, |_, _| Ok(raw(200, &PNG_BYTES, &[("content-type", "image/png")])));
    let (bytes, _) = fetch_media_by_ref(&mut client_for(&f, &clock), &reg, &r, &Cancel::new()).unwrap();
    assert_eq!(bytes.len(), PNG_BYTES.len());
    // (The fixture's signature is long expired, so the message is re-read first, WITH the token, on discord.com.)
    let media: Vec<Call> = f.calls().into_iter().filter(|c| c.url.starts_with("https://cdn.discordapp.com/")).collect();
    assert!(!media.is_empty());
    for m in &media {
        assert_eq!(m.auth, None);
        assert_eq!(m.max_body, MEDIA_MAX_BYTES);
    }
    assert!(f.calls().iter().filter(|c| c.auth.is_some()).all(|c| c.url.starts_with("https://discord.com/api/")));
}

#[test]
fn media_an_expired_signed_url_is_refreshed_once_by_rereading_the_message() {
    let (reg, r, raw_msg) = registered_pumpkins();
    let mut fresh = raw_msg.clone();
    let url = fresh["attachments"][0]["url"].as_str().unwrap().replace("hm=abc", "hm=fresh");
    fresh["attachments"][0]["url"] = json!(url);
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, move |req, _| {
        Ok(if req.url.contains("hm=abc") {
            resp(403, &json!({}))
        } else if req.url.contains("/api/v10/channels/") {
            resp(200, &fresh)
        } else {
            raw(200, &[1, 2, 3], &[])
        })
    });
    let (bytes, _) = fetch_media_by_ref(&mut client_for(&f, &clock), &reg, &r, &Cancel::new()).unwrap();
    assert_eq!(bytes.len(), 3);
    assert_eq!(f.urls().iter().filter(|u| u.contains("hm=fresh")).count(), 1);
    // the refreshed URL is what the ref points at now
    assert!(reg.get(&r).unwrap().url.contains("hm=fresh"));
    // and the message re-read carried the bot token (an API call), the media fetches did not
    for c in f.calls() {
        assert_eq!(c.auth.is_some(), c.url.contains("/api/v10/"), "{}", c.url);
    }
}

#[test]
fn media_an_avatar_or_unrefreshable_file_is_not_re_read() {
    let reg = MediaRegistry::new();
    let r = reg.register(MediaEntry { url: "https://cdn.discordapp.com/avatars/1/abc.png?size=128".into(), kind: MediaKind::Avatar, channel_id: MOCK_TEXT_CHANNEL.into(), message_id: None, attachment_id: None, max: AVATAR_MAX_BYTES }).unwrap();
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, |_, _| Ok(resp(404, &json!({}))));
    assert_eq!(kind_of(fetch_media_by_ref(&mut client_for(&f, &clock), &reg, &r, &Cancel::new())).kind, ErrorKind::NotFound);
    assert_eq!(f.calls().len(), 1);
    assert_eq!(kind_of(fetch_media_by_ref(&mut client_for(&f, &clock), &reg, "11111111-1111-4111-8111-111111111111", &Cancel::new())).kind, ErrorKind::NotFound);
}

#[test]
fn media_over_the_cap_is_too_large_without_reading_the_body_when_the_length_is_declared() {
    let reg = MediaRegistry::new();
    let r = reg.register(MediaEntry { url: "https://cdn.discordapp.com/attachments/1/2/big.bin".into(), kind: MediaKind::File, channel_id: MOCK_TEXT_CHANNEL.into(), message_id: None, attachment_id: None, max: 10 }).unwrap();
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, |_, _| Ok(raw(200, &[0; 5], &[("content-length", "999")])));
    let e = kind_of(fetch_media_by_ref(&mut client_for(&f, &clock), &reg, &r, &Cancel::new()));
    assert_eq!(e.message, "too_large");
    // and an actual body over the cap, with no declared length
    let g = FakeFetcher::new(&clock, |_, _| Ok(raw(200, &[0; 50], &[])));
    assert_eq!(kind_of(fetch_media_by_ref(&mut client_for(&g, &clock), &reg, &r, &Cancel::new())).message, "too_large");
}

#[test]
fn media_registry_dedupes_urls_and_refuses_foreign_ones() {
    let reg = MediaRegistry::new();
    let e = |url: &str| MediaEntry { url: url.into(), kind: MediaKind::File, channel_id: MOCK_TEXT_CHANNEL.into(), message_id: None, attachment_id: None, max: 10 };
    let a = reg.register(e("https://cdn.discordapp.com/attachments/1/2/a.png")).unwrap();
    assert_eq!(reg.register(e("https://cdn.discordapp.com/attachments/1/2/a.png")), Some(a.clone()));
    assert_eq!(reg.register(e("https://evil.example/attachments/1/2/a.png")), None);
    assert_eq!(reg.len(), 1);
    reg.clear();
    assert!(reg.is_empty() && !reg.contains(&a));
}

#[test]
fn sniff_mime_magic_bytes_win_over_the_claimed_type() {
    let png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];
    assert_eq!(sniff_mime(&png, "image/png"), "image/png");
    assert_eq!(sniff_mime(&png, "image/jpeg"), "image/png");
    assert_eq!(sniff_mime(&[1, 2, 3], "image/png"), "application/octet-stream");
    assert_eq!(sniff_mime(&[60, 104], "text/html"), "application/octet-stream");
    assert_eq!(sniff_mime(&[60, 115], "image/svg+xml"), "application/octet-stream");
    assert_eq!(sniff_mime(&[0], "application/pdf"), "application/pdf");
    assert_eq!(sniff_mime(&[0], ""), "application/octet-stream");
    assert_eq!(sniff_mime(&[0xff, 0xd8, 0xff, 0xe0], "IMAGE/JPEG"), "image/jpeg");
}

fn forward_base() -> Value {
    json!({ "id": hsf(900), "type": 0, "content": "", "timestamp": super::util::iso_string(MOCK_NOW), "author": people().alex, "mentions": [], "attachments": [], "embeds": [] })
}

#[test]
fn forwards_import_their_snapshot_words_attachments_embeds_mentions() {
    let reg = MediaRegistry::new();
    let mut m = forward_base();
    m["flags"] = json!(1 << 14);
    m["message_reference"] = json!({ "type": 1, "message_id": hsf(1) });
    m["message_snapshots"] = json!([{ "message": {
        "content": format!("original <@{}>", people().sam["id"].as_str().unwrap()), "timestamp": "2026-10-01T00:00:00.000Z", "mentions": [people().sam],
        "attachments": [{ "id": hsf(950), "filename": "a.png", "size": 3, "url": "https://cdn.discordapp.com/attachments/1/2/a.png?ex=1&is=2&hm=3", "content_type": "image/png" }],
        "embeds": [{ "title": "T" }],
    } }]);
    let n = normalize_message(&m, &reg, MOCK_TEXT_CHANNEL).unwrap();
    assert_eq!(n.forwarded, Some(ImportForwarded { content: format!("original <@{}>", people().sam["id"].as_str().unwrap()), ts: Some("2026-10-01T00:00:00.000Z".into()) }));
    assert_eq!(n.reply_to, None);
    assert_eq!(n.mention_names[people().sam["id"].as_str().unwrap()], "Sam");
    assert_eq!(n.files.len(), 1);
    assert_eq!(n.files[0].ref_.len(), 36);
    assert_eq!(n.embeds[0].title.as_deref(), Some("T"));
}

#[test]
fn forwards_a_non_forward_ignores_message_snapshots() {
    let mut m = forward_base();
    m["message_snapshots"] = json!([{ "message": { "content": "x" } }]);
    assert_eq!(normalize_message(&m, &MediaRegistry::new(), MOCK_TEXT_CHANNEL).unwrap().forwarded, None);
}

#[test]
fn embed_pictures_become_files_only_on_discord_media_hosts_at_most_10_per_message() {
    let ok = |i: u32| json!({ "image": { "url": format!("https://cdn.discordapp.com/attachments/1/{i}/p{i}.png?ex=1&is=2&hm=3") } });
    let ext = json!({ "image": { "url": "https://evil.example/x.png", "proxy_url": "https://images-ext-1.discordapp.net/external/abc/x.png" } });
    let mut embeds: Vec<Value> = (1..=10).map(ok).collect();
    embeds.push(ext.clone());
    let mut m = forward_base();
    m["embeds"] = Value::Array(embeds);
    let n = normalize_message(&m, &MediaRegistry::new(), MOCK_TEXT_CHANNEL).unwrap();
    assert_eq!(n.files.len(), 10);
    assert!(n.files.iter().all(|f| f.embed_image == Some(true) && !f.ref_.is_empty()));
    let mut only = forward_base();
    only["embeds"] = json!([ext, { "thumbnail": { "url": "https://cdn.discordapp.com/attachments/1/9/t.jpg" } }]);
    let o = normalize_message(&only, &MediaRegistry::new(), MOCK_TEXT_CHANNEL).unwrap();
    assert_eq!(o.files.iter().map(|f| f.filename.clone()).collect::<Vec<_>>(), ["t.jpg"]);
}

#[test]
fn embed_positive_control_an_external_host_picture_is_never_registered() {
    let reg = MediaRegistry::new();
    let mut m = forward_base();
    m["embeds"] = json!([{ "image": { "url": "https://evil.example/x.png" } }]);
    normalize_message(&m, &reg, MOCK_TEXT_CHANNEL);
    assert!(!reg.urls().iter().any(|u| u.contains("evil.example")));
    assert!(reg.urls().iter().all(|u| u.starts_with("https://cdn.discordapp.com/avatars/"))); // only the author's avatar
}

// ═════════════════════════════ history-ipc.test.ts ═════════════════════════════

fn history_fetcher(clock: &Arc<FakeClock>) -> Arc<FakeFetcher> {
    let base = discord_fetcher(clock, Opts::default());
    FakeFetcher::new(clock, move |req, c| {
        let api = req.url.strip_prefix(API).unwrap_or("");
        let msgs = format!("/channels/{MOCK_TEXT_CHANNEL}/messages");
        if api.starts_with(&format!("{msgs}/pins")) {
            return Ok(resp(200, &mock_pins(MOCK_NOW)));
        }
        if api.starts_with(&msgs) {
            return Ok(resp(200, &if api.contains("before=") { json!([]) } else { Value::Array(mock_channel_messages(MOCK_NOW)) }));
        }
        if req.url.starts_with("https://cdn.discordapp.com/") {
            return Ok(raw(200, &PNG_BYTES, &[("content-type", "image/png")]));
        }
        base.get(req, c)
    })
}

fn ready_rig() -> (DiscordImport, Arc<FakeFetcher>) {
    let clock = FakeClock::new(0);
    let f = history_fetcher(&clock);
    let h = importer(MemStore::new(), f.clone(), &clock);
    assert_eq!(h.connect(&json!({ "token": TOKEN }))["ok"], json!(true));
    assert_eq!(h.snapshot(&json!({ "guildId": MOCK_GUILD_ID }))["ok"], json!(true));
    (h, f)
}

#[test]
fn history_reads_a_channel_by_its_snapshot_number() {
    let (h, _) = ready_rig();
    let r = h.history(&json!({ "guildId": MOCK_GUILD_ID, "channel": 1 }));
    assert_eq!(r["ok"], json!(true), "{r}");
    let msgs = r["messages"].as_array().unwrap();
    assert_eq!(msgs.len(), 8); // 9 minus the system join
    assert!(msgs[0]["ts"].as_str().unwrap() < msgs[msgs.len() - 1]["ts"].as_str().unwrap()); // oldest first
    assert_eq!(r["pins"].as_array().unwrap().len(), 3);
    assert!(r["names"]["channels"].get(MOCK_TEXT_CHANNEL).is_some());
    assert_eq!(r["names"]["channelNums"][MOCK_TEXT_CHANNEL], json!(1));
    assert_eq!(r["names"]["roleNums"][MOCK_GUILD_ID], json!(0));
    assert_eq!((&r["truncated"], &r["ceilingHit"], &r["reactionRequests"]), (&json!(false), &json!(false), &json!(0)));
    let text = r.to_string();
    assert!(!regex::Regex::new(r"cdn\.discordapp\.com|discord\.com/api").unwrap().is_match(&text));
    assert!(!text.contains(TOKEN));
}

#[test]
fn history_refuses_malformed_requests_and_a_channel_number_it_never_handed_out() {
    let (h, _) = ready_rig();
    for bad in [
        Value::Null,
        json!({}),
        json!({ "guildId": MOCK_GUILD_ID }),
        json!({ "guildId": MOCK_GUILD_ID, "channel": "1" }),
        json!({ "guildId": MOCK_GUILD_ID, "channel": -1 }),
        json!({ "guildId": MOCK_GUILD_ID, "channel": 1.5 }),
        json!({ "guildId": MOCK_GUILD_ID, "channel": 1, "extra": 1 }),
    ] {
        assert_eq!(h.history(&bad)["ok"], json!(false), "{bad}");
    }
    assert_failure(&h.history(&json!({ "guildId": MOCK_GUILD_ID, "channel": 999 })), "bad_request");
    // a guild that was never read
    assert_failure(&h.history(&json!({ "guildId": "800000000000000555", "channel": 1 })), "bad_request");
}

#[test]
fn history_blank_messages_mean_message_content_intent_is_off() {
    let clock = FakeClock::new(0);
    let base = history_fetcher(&clock);
    let f = FakeFetcher::new(&clock, move |req, c| {
        let msgs = format!("{API}/channels/{MOCK_TEXT_CHANNEL}/messages");
        if req.url.starts_with(&msgs) && !req.url.contains("/pins") {
            let blank: Vec<Value> = (0..3u64).map(|i| json!({ "id": hsf(300 + i), "type": 0, "content": "", "timestamp": "2026-11-20T00:00:00Z", "author": people().alex, "mentions": [], "attachments": [], "embeds": [] })).collect();
            return Ok(resp(200, &Value::Array(blank)));
        }
        base.get(req, c)
    });
    let h = importer(MemStore::new(), f, &clock);
    h.connect(&json!({ "token": TOKEN }));
    h.snapshot(&json!({ "guildId": MOCK_GUILD_ID }));
    let out = h.history(&json!({ "guildId": MOCK_GUILD_ID, "channel": 1 }));
    assert_failure(&out, "no_message_content");
    assert!(out["error"]["message"].as_str().unwrap().contains("Message Content Intent"));
}

#[test]
fn media_only_refs_it_handed_out_bytes_come_back_and_never_with_the_token_on_the_cdn() {
    let (h, f) = ready_rig();
    let r = h.history(&json!({ "guildId": MOCK_GUILD_ID, "channel": 1 }));
    let file_ref = r["messages"].as_array().unwrap().iter().flat_map(|m| m["files"].as_array().unwrap().clone()).find(|f| f["filename"] == json!("pumpkins.png")).unwrap()["ref"].clone();
    let got = h.media(&json!({ "ref": file_ref }));
    assert_eq!(got["ok"], json!(true), "{got}");
    assert_eq!(got["mime"], json!("image/png"));
    use base64::Engine as _;
    assert_eq!(base64::engine::general_purpose::STANDARD.decode(got["bytesB64"].as_str().unwrap()).unwrap().len(), 10);
    assert!(f.calls().iter().filter(|c| c.url.starts_with("https://cdn.discordapp.com")).all(|c| c.auth.is_none()));
    assert_eq!(h.media(&json!({ "ref": "11111111-1111-4111-8111-111111111111" }))["ok"], json!(false));
    assert_eq!(h.media(&json!({ "ref": "https://evil.example/x" }))["ok"], json!(false));
    assert_eq!(h.media(&json!({ "url": "https://cdn.discordapp.com/x" }))["ok"], json!(false));
    assert_failure(&h.media(&json!({ "ref": 5 })), "bad_request");
}

#[test]
fn media_a_file_over_the_cap_reports_too_large() {
    let clock = FakeClock::new(0);
    let base = history_fetcher(&clock);
    let f = FakeFetcher::new(&clock, move |req, c| {
        if req.url.starts_with("https://cdn.discordapp.com/attachments/") {
            return Ok(raw(200, &[], &[("content-length", "999999999")]));
        }
        base.get(req, c)
    });
    let h = importer(MemStore::new(), f, &clock);
    h.connect(&json!({ "token": TOKEN }));
    h.snapshot(&json!({ "guildId": MOCK_GUILD_ID }));
    let r = h.history(&json!({ "guildId": MOCK_GUILD_ID, "channel": 1 }));
    let file_ref = r["messages"].as_array().unwrap().iter().flat_map(|m| m["files"].as_array().unwrap().clone()).find(|f| f["filename"] == json!("pumpkins.png")).unwrap()["ref"].clone();
    assert_failure(&h.media(&json!({ "ref": file_ref })), "too_large");
}

#[test]
fn media_forget_clears_the_file_registry() {
    let (h, _) = ready_rig();
    let r = h.history(&json!({ "guildId": MOCK_GUILD_ID, "channel": 1 }));
    let file_ref = r["messages"][0]["files"][0]["ref"].clone();
    h.forget();
    assert_eq!(h.media(&json!({ "ref": file_ref }))["ok"], json!(false));
}

// ═════════════════════════════ source invariants (token safety) ═════════════════════════════

const SOURCES: [(&str, &str); 9] = [
    ("client.rs", include_str!("client.rs")),
    ("handlers.rs", include_str!("handlers.rs")),
    ("history.rs", include_str!("history.rs")),
    ("http.rs", include_str!("http.rs")),
    ("quit_guard.rs", include_str!("quit_guard.rs")),
    ("redact.rs", include_str!("redact.rs")),
    ("snapshot.rs", include_str!("snapshot.rs")),
    ("util.rs", include_str!("util.rs")),
    ("mod.rs", include_str!("mod.rs")),
];
const HOST_SOURCE: &str = include_str!("../discord_import_host.rs");

/// Production code only: everything before the file's `#[cfg(test)]` module.
fn production(src: &str) -> &str {
    src.split("#[cfg(test)]").next().unwrap()
}

#[test]
fn source_the_library_never_logs_anything() {
    let re = regex::Regex::new(r"hlog!|println!|eprintln!|dbg!|print!|log::|tracing::").unwrap();
    for (f, text) in SOURCES {
        assert!(!re.is_match(production(text)), "{f} logs");
    }
}

#[test]
fn source_the_host_logs_only_the_action_and_a_fixed_outcome_code() {
    let logs: Vec<&str> = HOST_SOURCE.lines().filter(|l| l.contains("hlog!")).collect();
    assert_eq!(logs.len(), 1, "{logs:?}");
    assert!(logs[0].contains("{action} -> {code}"), "{}", logs[0]);
    // the token never reaches the host file at all
    for needle in ["token", "Token"] {
        for l in HOST_SOURCE.lines().filter(|l| !l.trim_start().starts_with("//")) {
            assert!(!l.contains(needle), "{l}");
        }
    }
}

#[test]
fn source_only_talks_to_discord_and_the_token_header_exists_in_exactly_one_place() {
    let host_re = regex::Regex::new(r"https?://([a-z0-9.-]+)").unwrap();
    let mut hosts = std::collections::BTreeSet::new();
    for (_, text) in SOURCES {
        for line in production(text).lines().filter(|l| !l.trim_start().starts_with("//")) {
            // the User-Agent identification string is not a request target
            if line.contains("const USER_AGENT") {
                continue;
            }
            for m in host_re.captures_iter(line) {
                hosts.insert(m[1].to_owned());
            }
        }
    }
    assert_eq!(hosts.into_iter().collect::<Vec<_>>(), ["cdn.discordapp.com", "discord.com", "media.discordapp.net"]);
    let auth: Vec<&str> = SOURCES.iter().filter(|(_, t)| production(t).contains("\"Authorization\"")).map(|(f, _)| *f).collect();
    assert_eq!(auth, ["client.rs"]);
}

#[test]
fn source_read_only_even_with_administrator_the_only_http_method_is_get() {
    for (f, text) in SOURCES {
        let p = production(text);
        for bad in [".post(", ".put(", ".patch(", ".delete(", ".head(", "\"POST\"", "\"PUT\"", "\"PATCH\"", "\"DELETE\""] {
            // `.delete(` is also the key-value store's method (handlers.rs); no other file may name an HTTP DELETE.
            if bad == ".delete(" && f == "handlers.rs" {
                continue;
            }
            assert!(!p.contains(bad), "{f}: {bad}");
        }
    }
    assert!(production(include_str!("http.rs")).contains("agent.get("));
}

#[test]
fn source_never_follows_a_redirect_and_stores_only_the_one_vault_key() {
    assert!(production(include_str!("http.rs")).contains(".redirects(0)"));
    assert_eq!(DISCORD_BOT_STORE_KEY, "discordImport.bot");
    // the only vault key the host module and the library name
    let keys: std::collections::BTreeSet<&str> = regex::Regex::new(r#""(discordImport\.[A-Za-z.]+)""#).unwrap().captures_iter(production(include_str!("handlers.rs"))).map(|c| c.get(1).unwrap().as_str()).collect();
    assert_eq!(keys.into_iter().collect::<Vec<_>>(), ["discordImport.bot"]);
}

#[test]
fn the_vault_key_is_not_renderer_readable() {
    assert!(!crate::bridge::RENDERER_SECURE_KEYS.contains(&DISCORD_BOT_STORE_KEY));
}
