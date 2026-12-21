//! The 2026-11-22 Electron catch-up, ported: `media-robustness.test.ts`, `media-channel.test.ts`,
//! `zero-channels.test.ts`, `quit-guard.test.ts`, and the new cases of `history.test.ts` / `snapshot.test.ts`.
//!
//! What is NOT here: the halves of `media-channel` / `zero-channels` that drive the REAL renderer runner
//! (`utils/discordImport/history/runner.ts`: placeholder lines, the per-channel report, Retry) with a fake Cipherline
//! API. That runner is renderer code, shared with Electron and unchanged by this host; what this file covers is
//! exactly the host half those tests exercise: the handler's JSON for the same mock Discord, scenario by scenario.

use super::client::*;
use super::handlers::{describe_error, describe_read_error, DiscordImport, ReadStep};
use super::history::*;
use super::quit_guard::*;
use super::snapshot::*;
use super::testkit::*;
use super::util::{encode_uri_component, iso_string};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

const API: &str = "https://discord.com/api/v10";
const GENERIC: &str = "Something went wrong talking to Discord.";
const MB: u64 = 1024 * 1024;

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

// ═════════════════════════════ media-robustness.test.ts ═════════════════════════════

fn client(f: &Arc<FakeFetcher>, clock: &Arc<FakeClock>) -> DiscordClient {
    client_for(f, clock)
}

fn jmsg(id: &str, reactions: Value) -> ImportMessage {
    let raw = json!({ "id": id, "type": 0, "content": "x", "timestamp": "2026-11-20T10:00:00.000Z", "author": people().alex, "mentions": [], "attachments": [], "embeds": [], "reactions": reactions });
    normalize_message(&raw, &MediaRegistry::new(), MOCK_TEXT_CHANNEL).unwrap()
}

fn re(name: &str, count: u64) -> Value {
    json!({ "count": count, "emoji": { "id": null, "name": name } })
}

#[test]
fn reactors_a_pinned_copy_with_fewer_reactions_than_the_window_copy_no_longer_breaks_the_read() {
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, |_, _| Ok(resp(200, &json!([{ "id": hsf(2), "username": "sam", "global_name": "Sam" }]))));
    let mut win = vec![jmsg(&hsf(1), json!([re("\u{1F525}", 3), re("\u{1F602}", 1)]))];
    let mut pin = vec![jmsg(&hsf(1), json!([re("\u{1F602}", 1)]))];
    pin[0].pinned = true;
    let spent = fetch_reactors(&mut client(&f, &clock), MOCK_TEXT_CHANNEL, &mut [&mut win, &mut pin], &Cancel::new(), 500, None).unwrap();
    assert_eq!(spent, 2);
    let names = |m: &ImportMessage| m.reactions.iter().map(|r| r.users.iter().map(|u| u.name.clone()).collect::<Vec<_>>()).collect::<Vec<_>>();
    assert_eq!(names(&win[0]), [["Sam"], ["Sam"]]);
    assert_eq!(names(&pin[0]), [["Sam"]]);
}

#[test]
fn reactors_a_pinned_copy_with_the_reactions_in_another_order_gets_each_emojis_own_names() {
    let clock = FakeClock::new(0);
    let fire = encode_uri_component("\u{1F525}");
    let f = FakeFetcher::new(&clock, move |req, _| {
        let is_fire = req.url.contains(&fire);
        Ok(resp(200, &json!([{ "id": if is_fire { hsf(2) } else { hsf(3) }, "username": if is_fire { "fire" } else { "laugh" } }])))
    });
    let mut win = vec![jmsg(&hsf(1), json!([re("\u{1F525}", 1), re("\u{1F602}", 1)]))];
    let mut pin = vec![jmsg(&hsf(1), json!([re("\u{1F602}", 1), re("\u{1F525}", 1)]))];
    fetch_reactors(&mut client(&f, &clock), MOCK_TEXT_CHANNEL, &mut [&mut win, &mut pin], &Cancel::new(), 500, None).unwrap();
    let got: Vec<String> = pin[0].reactions.iter().map(|x| format!("{}:{}", x.emoji.name, x.users[0].name)).collect();
    assert_eq!(got, ["\u{1F602}:laugh", "\u{1F525}:fire"]);
}

#[test]
fn reactors_a_lookup_discord_keeps_failing_stops_the_names_with_a_gap_note_never_an_error() {
    for (status, body) in [(502u16, json!({ "message": "x" })), (429, json!({ "retry_after": 120, "global": false }))] {
        let clock = FakeClock::new(0);
        let f = FakeFetcher::new(&clock, move |_, _| Ok(resp(status, &body)));
        let mut msgs = vec![jmsg(&hsf(2), json!([re("\u{1F44D}", 2)])), jmsg(&hsf(1), json!([re("\u{1F44D}", 1)]))];
        let mut gaps = ReadGaps::default();
        let spent = fetch_reactors(&mut client(&f, &clock), MOCK_TEXT_CHANNEL, &mut [&mut msgs], &Cancel::new(), 500, Some(&mut gaps)).unwrap();
        assert_eq!(spent, 1, "stops looking up names after the first failure ({status})");
        assert!(gaps.reactors.is_some(), "{status}");
        assert_eq!(msgs[0].reactions[0].count, 2); // the emoji and count stay
    }
}

#[test]
fn reactors_a_cancel_is_still_an_error_not_a_gap() {
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, |_, _| Ok(resp(502, &json!({}))));
    let cancel = Cancel::new();
    let mut msgs = vec![jmsg(&hsf(1), json!([re("\u{1F44D}", 1)]))];
    let mut gaps = ReadGaps::default();
    cancel.cancel();
    let e = kind_of(fetch_reactors(&mut client(&f, &clock), MOCK_TEXT_CHANNEL, &mut [&mut msgs], &cancel, 500, Some(&mut gaps)));
    assert_eq!(e.kind, ErrorKind::Aborted);
    assert!(gaps.reactors.is_none());
}

#[test]
fn window_one_odd_message_never_costs_the_channel_and_the_others_come_over_oldest_first() {
    let good = |n: u64| json!({ "id": hsf(n), "type": 0, "content": format!("m{n}"), "timestamp": iso_string(MOCK_NOW), "author": people().alex });
    let odd = json!({ "id": hsf(2), "type": 0, "content": "m2", "timestamp": iso_string(MOCK_NOW), "author": people().alex,
        "poll": { "question": { "text": "q" }, "answers": { "not": "an array" } }, "reactions": "nope", "attachments": 5, "embeds": { "x": 1 } });
    let page = Value::Array(vec![good(3), odd, good(1)]);
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, move |_, _| Ok(resp(200, &page)));
    let w = fetch_channel_window(&mut client(&f, &clock), MOCK_TEXT_CHANNEL, &MediaRegistry::new(), &Cancel::new(), &WindowOpts::default()).unwrap();
    let words: Vec<&str> = w.messages.iter().map(|m| m.content.as_str()).collect();
    assert!(words.contains(&"m1") && words.contains(&"m3"), "{words:?}");
    assert_eq!(w.read, 3);
    assert_eq!(w.messages.len() + w.unreadable, 3); // every message is either imported or counted as left out
    assert!(w.messages.first().unwrap().id < w.messages.last().unwrap().id);
}

#[test]
fn window_the_ceiling_peek_failing_is_only_a_nicety_the_window_still_comes() {
    let all = Value::Array((0..100u64).map(|i| json!({ "id": (700_000_000_000_000_000u64 + 100 - i).to_string(), "type": 0, "content": "m", "timestamp": iso_string(MOCK_NOW - i as i64 * 60_000), "author": people().alex })).collect());
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, move |req, _| Ok(if req.url.contains("limit=1&") { resp(503, &json!({})) } else { resp(200, &all) }));
    let opts = WindowOpts { now: Some(MOCK_NOW), min_messages: 100, max_messages: 100, ..Default::default() };
    let w = fetch_channel_window(&mut client(&f, &clock), MOCK_TEXT_CHANNEL, &MediaRegistry::new(), &Cancel::new(), &opts).unwrap();
    assert_eq!(w.messages.len(), 100);
    assert!(w.truncated); // assume there is more
    assert!(!w.ceiling_hit);
}

#[test]
fn media_urls_discord_really_hands_out_are_accepted() {
    for u in [
        "https://cdn.discordapp.com/attachments/1/2/party_(1)!~+,'.png?ex=6744&is=6743&hm=ab&",
        "https://cdn.discordapp.com/attachments/1/2/%F0%9F%8E%89.png?ex=6744&is=6743&hm=ab&",
        "https://media.discordapp.net/attachments/1/2/cat.png?ex=6744&is=6743&hm=ab&=&format=webp&quality=lossless&width=400&height=300",
    ] {
        assert!(check_media_url(u).is_some(), "{u}");
    }
}

#[test]
fn media_urls_other_hosts_schemes_credentials_ports_paths_dotdot_and_unknown_query_keys_stay_refused() {
    for u in [
        "https://evil.example/attachments/1/2/a.png",
        "http://cdn.discordapp.com/attachments/1/2/a.png",
        "https://user:pw@cdn.discordapp.com/attachments/1/2/a.png",
        "https://cdn.discordapp.com:8443/attachments/1/2/a.png",
        "https://cdn.discordapp.com/external/abc/a.png",
        "https://cdn.discordapp.com/attachments/1/../../x",
        "https://cdn.discordapp.com/attachments/1/2/a.png?token=1",
        "https://cdn.discordapp.com/attachments/1/2/a.png?x=",
        "https://cdn.discordapp.com/attachments/1/2/a.png?=x",
    ] {
        assert!(check_media_url(u).is_none(), "{u}");
    }
}

#[test]
fn media_the_signature_expiry_is_read_from_ex_in_hex_seconds() {
    assert_eq!(signed_url_expires_at("https://cdn.discordapp.com/attachments/1/2/a.png?ex=6744a1b0&is=1&hm=2"), Some(0x6744a1b0i64 * 1000));
    assert_eq!(signed_url_expires_at("https://cdn.discordapp.com/avatars/1/abc.png?size=128"), None);
    assert_eq!(signed_url_expires_at("https://cdn.discordapp.com/attachments/1/2/a.png?ex=zz"), None);
    assert_eq!(signed_url_expires_at("not a url"), None);
}

fn media_entry(url: &str, max: u64) -> (MediaRegistry, String) {
    let reg = MediaRegistry::new();
    let r = reg.register(MediaEntry { url: url.into(), kind: MediaKind::File, channel_id: MOCK_TEXT_CHANNEL.into(), message_id: None, attachment_id: None, max }).unwrap();
    (reg, r)
}

#[test]
fn download_an_interrupted_body_becomes_a_network_error_and_a_stalled_one_a_timeout() {
    let clock = FakeClock::new(0);
    for (err, kind) in [(BodyError::Interrupted, ErrorKind::Network), (BodyError::Timeout, ErrorKind::Timeout)] {
        let f = FakeFetcher::new(&clock, move |_, _| {
            let mut r = raw(200, &[1], &[("content-type", "image/png")]);
            r.body_error = Some(err);
            Ok(r)
        });
        let e = kind_of(client(&f, &clock).get_media("https://cdn.discordapp.com/attachments/1/2/a.png", 100, &Cancel::new()));
        assert_eq!(e.kind, kind);
        assert_ne!(e.message, GENERIC);
        assert_eq!(f.calls().len(), 1, "the client does not retry a body that broke after the headers");
    }
}

#[test]
fn download_over_the_cap_is_its_own_kind_declared_or_real() {
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, |_, _| Ok(raw(200, &[0; 5], &[("content-length", "999")])));
    let e = kind_of(client(&f, &clock).get_media("https://cdn.discordapp.com/attachments/1/2/a.png", 10, &Cancel::new()));
    assert_eq!((e.kind, e.message.as_str(), e.status), (ErrorKind::TooLarge, "too_large", Some(200)));
    let g = FakeFetcher::new(&clock, |_, _| Ok(raw(200, &[0; 50], &[])));
    assert_eq!(kind_of(client(&g, &clock).get_media("https://cdn.discordapp.com/attachments/1/2/a.png", 10, &Cancel::new())).kind, ErrorKind::TooLarge);
}

#[test]
fn download_the_body_deadline_is_60s_plus_4s_per_mib_at_most_15_minutes() {
    assert_eq!(media_body_deadline_ms(Some(MB), 100 * MB), 60_000 + 4_000);
    assert_eq!(media_body_deadline_ms(Some(256 * 1024), 100 * MB), 61_000);
    assert_eq!(media_body_deadline_ms(Some(100 * MB), 100 * MB), 60_000 + 400 * 1000);
    assert_eq!(media_body_deadline_ms(None, 100 * MB), 60_000 + 400 * 1000); // no length: assume the cap
    assert_eq!(media_body_deadline_ms(Some(0), 100 * MB), 60_000 + 400 * 1000);
    assert_eq!(media_body_deadline_ms(Some(2 * 1024 * MB), 2 * 1024 * MB), 15 * 60_000);
}

#[test]
fn media_a_download_that_was_interrupted_is_tried_once_more_and_a_second_break_is_the_error() {
    let clock = FakeClock::new(0);
    let (reg, r) = media_entry("https://cdn.discordapp.com/attachments/1/2/a.png", 100);
    let n = Arc::new(AtomicUsize::new(0));
    let n2 = n.clone();
    let f = FakeFetcher::new(&clock, move |_, _| {
        if n2.fetch_add(1, Ordering::SeqCst) == 0 {
            let mut x = raw(200, &[1], &[]);
            x.body_error = Some(BodyError::Interrupted);
            Ok(x)
        } else {
            Ok(raw(200, &PNG_BYTES, &[("content-type", "image/png")]))
        }
    });
    let (bytes, _) = fetch_media_by_ref(&mut client(&f, &clock), &reg, &r, &Cancel::new()).unwrap();
    assert_eq!(bytes.len(), PNG_BYTES.len());
    assert_eq!(f.calls().len(), 2);
    let always = FakeFetcher::new(&clock, |_, _| {
        let mut x = raw(200, &[1], &[]);
        x.body_error = Some(BodyError::Interrupted);
        Ok(x)
    });
    assert_eq!(kind_of(fetch_media_by_ref(&mut client(&always, &clock), &reg, &r, &Cancel::new())).kind, ErrorKind::Network);
    assert_eq!(always.calls().len(), 2); // one try + exactly one more
}

#[test]
fn failure_words_a_bug_of_ours_says_so_plainly_with_the_step_and_a_label_only() {
    let h = super::handlers::internal_failure(ReadStep::Reactions, Some(TOKEN));
    assert_failure(&h, "internal");
    let msg = h["error"]["message"].as_str().unwrap();
    assert_ne!(msg, GENERIC);
    assert!(msg.contains("Cipherline ran into a problem of its own"));
    assert_eq!((&h["error"]["step"], &h["error"]["errorName"]), (&json!("reactions"), &json!("Panic")));
    assert!(h["error"].get("status").is_none());
}

#[test]
fn failure_words_a_channel_read_failure_carries_the_step_discords_status_and_the_error_class() {
    let mut e = DiscordApiError::new(ErrorKind::Server, "x");
    e.status = Some(503);
    let f = describe_read_error(&e, ReadStep::Read, Some(TOKEN));
    assert_eq!(f["error"]["code"], json!("discord_down"));
    assert_eq!((&f["error"]["step"], &f["error"]["status"], &f["error"]["errorName"]), (&json!("read"), &json!(503), &json!("discord_server")));
    // no status when Discord never answered
    let n = describe_read_error(&DiscordApiError::new(ErrorKind::Network, "x"), ReadStep::Pins, Some(TOKEN));
    assert!(n["error"].get("status").is_none());
    assert_eq!(n["error"]["errorName"], json!("discord_network"));
    // describe_error itself stays context-free, and knows the new kind
    let big = describe_error(&DiscordApiError::new(ErrorKind::TooLarge, "too_large"), Some(TOKEN));
    assert_failure(&big, "too_large");
    assert!(big["error"].get("step").is_none());
    assert!(!big.to_string().contains(TOKEN));
}

#[test]
fn error_kinds_have_electrons_label_strings() {
    use ErrorKind::*;
    let all = [InvalidToken, Forbidden, NotFound, RateLimited, Server, Network, Timeout, Aborted, InvalidResponse, MembersIntent, TooLarge];
    let names: Vec<&str> = all.iter().map(|k| k.as_str()).collect();
    assert_eq!(names, ["invalid_token", "forbidden", "not_found", "rate_limited", "server", "network", "timeout", "aborted", "invalid_response", "members_intent", "too_large"]);
}

#[test]
fn the_transient_set_is_outages_timeouts_rate_limits_and_unreadable_bodies_only() {
    let mk = |kind, status| {
        let mut e = DiscordApiError::new(kind, "x");
        e.status = status;
        e
    };
    for k in [ErrorKind::Server, ErrorKind::Network, ErrorKind::Timeout, ErrorKind::RateLimited] {
        assert!(transient_discord_error(&mk(k, None)), "{k:?}");
    }
    assert!(transient_discord_error(&mk(ErrorKind::InvalidResponse, None))); // a 200 that was not JSON
    assert!(transient_discord_error(&mk(ErrorKind::InvalidResponse, Some(502))));
    assert!(transient_discord_error(&mk(ErrorKind::InvalidResponse, Some(408))));
    assert!(!transient_discord_error(&mk(ErrorKind::InvalidResponse, Some(400))));
    for k in [ErrorKind::InvalidToken, ErrorKind::Forbidden, ErrorKind::NotFound, ErrorKind::Aborted, ErrorKind::MembersIntent, ErrorKind::TooLarge] {
        assert!(!transient_discord_error(&mk(k, None)), "{k:?}");
    }
}

// ═════════════════════════════ media-channel.test.ts (host half) ═════════════════════════════

const MEDIA_CH: &str = "800000000000000018"; // mock-guild's "general", used as the owner's media channel
const GENERAL_NUM: i64 = 8;
const NOW: i64 = MOCK_NOW;
fn msf(n: u64) -> String {
    (930_000_000_000_000_000u64 + n).to_string()
}
fn ex_ok() -> String {
    format!("{:x}", (NOW + 24 * 3_600_000) / 1000)
}
fn ex_past() -> String {
    format!("{:x}", (NOW - 3_600_000) / 1000)
}
fn cdn(aid: u64, name: &str, ex: &str) -> String {
    format!("https://cdn.discordapp.com/attachments/{MEDIA_CH}/{}/{name}?ex={ex}&is={}&hm={}&", msf(aid), ex_ok(), "ab".repeat(16))
}
fn att(mid: u64, k: u64, filename: &str, size: u64, ctype: &str) -> Value {
    let aid = 10_000 + mid * 20 + k;
    json!({ "id": msf(aid), "filename": filename, "size": size, "url": cdn(aid, &encode_uri_component(filename).replace("%20", "_"), &ex_ok()), "proxy_url": "x", "content_type": ctype })
}

/// The media channel, newest first: 150 messages over 2 pages. Message 150 (the newest) is PINNED and reacted to
/// with two emoji; its pins copy carries only one (the shape that killed the channel).
fn media_messages(expired: bool) -> Vec<Value> {
    let p = people();
    let cast = [p.alex, p.sam, p.riley];
    let mut out = Vec::new();
    for i in (1..=150u64).rev() {
        let mut m = json!({ "id": msf(i), "type": 0, "content": if i % 4 == 0 || i % 5 == 0 || i == 150 { format!("look {i}") } else { String::new() },
            "timestamp": iso_string(NOW - (151 - i as i64) * 60_000), "author": cast[(i % 3) as usize], "mentions": [], "embeds": [], "attachments": [] });
        if i == 150 {
            m["pinned"] = json!(true);
            m["reactions"] = json!([{ "count": 3, "emoji": { "id": null, "name": "\u{1F525}" } }, { "count": 1, "emoji": { "id": null, "name": "\u{1F602}" } }]);
        }
        m["attachments"] = match i {
            149 => json!([att(i, 0, "holiday.mov", 612 * MB, "video/quicktime")]),
            148 => json!([att(i, 0, "clip.webm", 30 * MB, "video/webm")]),
            147 => json!([att(i, 0, "IMG_0042.HEIC", 3 * MB, "image/heic")]),
            146 => json!([att(i, 0, "\u{1F389} party (1) \u{2013} \u{fc}n\u{ef}c\u{f6}d\u{e9}.png", 2048, "image/png")]),
            145 => json!([att(i, 0, &format!("{}.jpg", "very-long-name-".repeat(15)), 2048, "image/jpeg")]),
            144 => json!([att(i, 0, "SPOILER_secret.png", 2048, "image/png")]),
            143 => json!([att(i, 0, "voice-message.ogg", 4096, "audio/ogg")]),
            142 => Value::Array((0..12).map(|k| att(i, k, &format!("pic-{k}.png"), 1024, "image/png")).collect()),
            140 => json!([att(i, 0, "odd.mp4", 4096, "application/octet-stream; charset=binary")]),
            139 => json!([att(i, 0, "interrupted.png", 2048, "image/png")]),
            138 => json!([att(i, 0, "always-interrupted.png", 2048, "image/png")]),
            137 => json!([att(i, 0, "expired.png", 2048, "image/png")]),
            141 => json!([]),
            _ if i % 5 != 0 => json!([att(i, 0, &format!("photo-{i}.jpg"), 2048, "image/jpeg")]),
            _ => json!([]),
        };
        if i == 143 {
            m["flags"] = json!(1 << 13);
        }
        if i == 141 {
            m["embeds"] = json!([{ "type": "image", "url": "https://example.com/cat.png", "thumbnail": { "url": "https://example.com/cat.png",
                "proxy_url": format!("https://media.discordapp.net/attachments/{MEDIA_CH}/{}/cat.png?ex={}&is={}&hm={}&=&format=webp&quality=lossless&width=400&height=300", msf(9999), ex_ok(), ex_ok(), "cd".repeat(16)) } }]);
        }
        if expired && i == 137 {
            m["attachments"][0]["url"] = json!(cdn(10_000 + i * 20, "expired.png", &ex_past()));
        }
        out.push(m);
    }
    out
}

#[derive(Clone, Default)]
struct Scenario {
    /// The pinned copy of message 150 has fewer reactions than the window copy (the owner's crash).
    pin_fewer_reactions: bool,
    /// Message pages fail like this: page 0 = first, 1 = second; `times` = how many times before it answers.
    page_fails: Option<(u8, u16, i32, Option<f64>)>,
    expired: bool,
}

struct Rig {
    h: DiscordImport,
    f: Arc<FakeFetcher>,
    clock: Arc<FakeClock>,
}

fn guild_route(path: &str) -> Option<(u16, Value)> {
    let g = format!("/guilds/{MOCK_GUILD_ID}");
    Some(if path == "/users/@me" {
        (200, mock_me())
    } else if path == "/oauth2/applications/@me" {
        (200, mock_app(BOTH_INTENTS_LIMITED))
    } else if path == g {
        (200, mock_guild())
    } else if path == format!("{g}/channels") {
        (200, mock_channels())
    } else if path.starts_with(&format!("{g}/members")) {
        (200, mock_members())
    } else if path.starts_with(&format!("{g}/bans")) {
        (200, mock_bans())
    } else {
        return None;
    })
}

fn query_of(url: &str) -> HashMap<String, String> {
    url::Url::parse(url).unwrap().query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect()
}

fn media_discord(sc: Scenario) -> impl Fn(&HttpRequest, &Cancel) -> Result<HttpResponse, FetchError> + Send + Sync + 'static {
    let msgs = media_messages(sc.expired);
    let fails_left = AtomicI64::new(sc.page_fails.map_or(0, |p| p.2 as i64));
    let interrupted_once = AtomicBool::new(false);
    move |req, _| {
        let url = req.url;
        let api = url.strip_prefix(API).unwrap_or("");
        let path = api.split('?').next().unwrap_or("");
        let ch = format!("/channels/{MEDIA_CH}");
        if let Some((s, b)) = guild_route(path) {
            return Ok(resp(s, &b));
        }
        if path == format!("{ch}/messages/pins") {
            let mut pinned = msgs[0].clone();
            if sc.pin_fewer_reactions {
                pinned["reactions"] = json!([pinned["reactions"][1].clone()]); // the pins answer: only the second emoji
            }
            return Ok(resp(200, &json!({ "items": [{ "pinned_at": iso_string(NOW), "message": pinned }], "has_more": false })));
        }
        if path.starts_with(&format!("{ch}/messages/")) && path.contains("/reactions/") {
            return Ok(resp(200, &json!([{ "id": hsf(2), "username": "samwise.k", "global_name": "Sam" }, { "id": hsf(1), "username": "alex_92", "global_name": "Alex" }])));
        }
        if path == format!("{ch}/messages") {
            let q = query_of(url);
            let before = q.get("before");
            let page: u8 = u8::from(before.is_some());
            if let Some((fp, status, _, retry_after)) = sc.page_fails {
                if fp == page && fails_left.load(Ordering::SeqCst) > 0 {
                    fails_left.fetch_sub(1, Ordering::SeqCst);
                    let body = if status == 429 { json!({ "retry_after": retry_after.unwrap_or(1.0), "global": false }) } else { json!({ "message": "upstream" }) };
                    return Ok(resp(status, &body));
                }
            }
            let start = before.map_or(0, |b| msgs.iter().position(|m| m["id"].as_str() == Some(b.as_str())).unwrap() + 1);
            let limit: usize = q.get("limit").map_or(50, |l| l.parse().unwrap());
            return Ok(resp(200, &Value::Array(msgs[start.min(msgs.len())..(start + limit).min(msgs.len())].to_vec())));
        }
        if path.starts_with(&format!("{ch}/messages/")) {
            // The single-message re-read behind a refreshed (expired) URL: hands out a fresh signature.
            let mid = path.rsplit('/').next().unwrap();
            let mut m = msgs.iter().find(|x| x["id"].as_str() == Some(mid)).cloned().unwrap_or(json!({}));
            if let Some(list) = m.get_mut("attachments").and_then(Value::as_array_mut) {
                for a in list {
                    let fresh = a["url"].as_str().unwrap_or("").replace(&format!("ex={}", ex_past()), &format!("ex={}", ex_ok())).replace(&"ab".repeat(16), "fresh");
                    a["url"] = json!(fresh);
                }
            }
            return Ok(resp(200, &m));
        }
        if path.starts_with("/channels/") {
            return Ok(resp(200, &if path.ends_with("/messages") { json!([]) } else if path.ends_with("/pins") { json!({ "items": [], "has_more": false }) } else { json!({ "id": path.split('/').nth(2), "type": 0, "last_message_id": null }) }));
        }
        if url.starts_with("https://cdn.discordapp.com/") || url.starts_with("https://media.discordapp.net/") {
            let u = url::Url::parse(url).unwrap();
            let name = super::util::decode_uri_component(u.path().rsplit('/').next().unwrap()).unwrap_or_default();
            if query_of(url).get("ex").map(String::as_str) == Some(ex_past().as_str()) {
                return Ok(resp(404, &json!({})));
            }
            let png = [("content-type", "image/png")];
            let broken = |r: HttpResponse| {
                let mut r = r;
                r.body_error = Some(BodyError::Interrupted);
                r
            };
            if name == "interrupted.png" && !interrupted_once.swap(true, Ordering::SeqCst) {
                return Ok(broken(raw(200, &[1], &png)));
            }
            if name == "always-interrupted.png" {
                return Ok(broken(raw(200, &[1], &png)));
            }
            let ctype = if name.ends_with(".mov") { "video/quicktime" } else if name.ends_with(".webm") { "video/webm" } else { "image/png" };
            let declared = if name == "holiday.mov" { Some((612 * MB).to_string()) } else if name == "clip.webm" { Some((30 * MB).to_string()) } else { None };
            let mut headers = vec![("content-type", ctype)];
            if let Some(d) = declared.as_deref() {
                headers.push(("content-length", d));
            }
            return Ok(raw(200, &PNG_BYTES, &headers));
        }
        Ok(resp(404, &json!({ "message": "Unknown", "code": 10003 })))
    }
}

fn rig(sc: Scenario) -> Rig {
    let clock = FakeClock::new(NOW);
    let f = FakeFetcher::new(&clock, media_discord(sc));
    let h = importer(MemStore::new(), f.clone(), &clock);
    assert_eq!(h.connect(&json!({ "token": TOKEN }))["ok"], json!(true));
    assert_eq!(h.snapshot(&json!({ "guildId": MOCK_GUILD_ID }))["ok"], json!(true));
    Rig { h, f, clock }
}

fn history(r: &Rig) -> Value {
    r.h.history(&json!({ "guildId": MOCK_GUILD_ID, "channel": GENERAL_NUM }))
}

fn all_files(h: &Value) -> Vec<Value> {
    h["messages"].as_array().unwrap().iter().flat_map(|m| m["files"].as_array().unwrap().clone()).collect()
}

fn file_ref(h: &Value, name: &str) -> Value {
    all_files(h).into_iter().find(|f| f["filename"] == json!(name)).unwrap_or_else(|| panic!("no file {name}"))["ref"].clone()
}

#[test]
fn media_channel_reproduced_a_pinned_picture_whose_pins_copy_has_fewer_reactions_now_comes_over() {
    let r = rig(Scenario { pin_fewer_reactions: true, ..Default::default() });
    let out = history(&r);
    // Before the fix: error "Something went wrong talking to Discord.", 0 rows.
    assert_eq!(out["ok"], json!(true), "{out}");
    assert!(!out.to_string().contains(GENERIC));
    assert_eq!(out["messages"].as_array().unwrap().len(), 150);
    assert!(out.get("notes").is_none(), "{out}");
    // The window copy (the one posted) got the names of who reacted with the first AND the second emoji.
    let newest = out["messages"].as_array().unwrap().last().unwrap();
    assert_eq!(newest["id"], json!(msf(150)));
    for i in 0..2 {
        assert_eq!(newest["reactions"][i]["users"].as_array().unwrap().len(), 2, "{newest}");
    }
    // The pins copy carries the one reaction it had, with names.
    assert_eq!(out["pins"][0]["reactions"].as_array().unwrap().len(), 1);
    assert_eq!(out["pins"][0]["reactions"][0]["users"].as_array().unwrap().len(), 2);
}

#[test]
fn media_channel_odd_names_types_and_url_shapes_all_get_a_ref() {
    let out = history(&rig(Scenario::default()));
    let files = all_files(&out);
    let names: Vec<String> = files.iter().map(|f| f["filename"].as_str().unwrap().to_owned()).collect();
    for name in ["IMG_0042.HEIC", "\u{1F389} party (1) \u{2013} \u{fc}n\u{ef}c\u{f6}d\u{e9}.png", &format!("{}.jpg", "very-long-name-".repeat(15)), "SPOILER_secret.png", "voice-message.ogg", "pic-11.png", "odd.mp4", "cat.png", "holiday.mov"] {
        assert!(names.contains(&name.to_owned()), "{name}");
    }
    assert_eq!(names.iter().filter(|n| n.starts_with("pic-") && n.ends_with(".png")).count(), 12);
    // every one of them is fetchable: a ref, never a URL
    assert!(files.iter().all(|f| f["ref"].as_str().is_some_and(|r| r.len() == 36)));
    let odd = files.iter().find(|f| f["filename"] == json!("odd.mp4")).unwrap();
    assert_eq!(odd["mime"], json!("application/octet-stream")); // "; charset=binary" dropped
    let voice = files.iter().find(|f| f["filename"] == json!("voice-message.ogg")).unwrap();
    assert_eq!(voice["voice"], json!(true));
    assert!(!out.to_string().contains("cdn.discordapp.com"));
}

#[test]
fn media_channel_oversized_videos_are_too_large_without_reading_the_body_and_nothing_else_is_lost() {
    let r = rig(Scenario::default());
    let out = history(&r);
    assert_eq!(out["messages"].as_array().unwrap().len(), 150);
    // 612 MB declared > the 100 MB cap: the renderer is told `too_large` (its placeholder line), with no step label.
    let big = r.h.media(&json!({ "ref": file_ref(&out, "holiday.mov") }));
    assert_failure(&big, "too_large");
    assert!(big["error"].get("step").is_none(), "{big}");
    assert_eq!(big["error"]["message"], json!("This file is too large to bring over."));
    // 30 MB declared is under the cap: copied.
    assert_eq!(r.h.media(&json!({ "ref": file_ref(&out, "clip.webm") }))["ok"], json!(true));
}

#[test]
fn media_channel_an_interrupted_download_is_retried_once_one_that_keeps_failing_is_a_network_error() {
    let r = rig(Scenario::default());
    let out = history(&r);
    assert_eq!(r.h.media(&json!({ "ref": file_ref(&out, "interrupted.png") }))["ok"], json!(true));
    let bad = r.h.media(&json!({ "ref": file_ref(&out, "always-interrupted.png") }));
    assert_failure(&bad, "network");
    assert_eq!((&bad["error"]["step"], &bad["error"]["errorName"]), (&json!("media"), &json!("discord_network")));
    assert_ne!(bad["error"]["message"], json!(GENERIC));
}

#[test]
fn media_channel_an_expired_signed_cdn_url_is_refreshed_by_rereading_its_message() {
    let r = rig(Scenario { expired: true, ..Default::default() });
    let out = history(&r);
    let got = r.h.media(&json!({ "ref": file_ref(&out, "expired.png") }));
    assert_eq!(got["ok"], json!(true), "{got}");
    let urls = r.f.urls();
    assert!(urls.iter().any(|u| u.contains(&format!("/channels/{MEDIA_CH}/messages/{}", msf(137)))));
    assert!(urls.iter().any(|u| u.contains("expired.png") && u.contains("hm=fresh")));
    // the stale address was never sent to the CDN (the expiry is read from `ex`, not learned from a 404)
    assert!(!urls.iter().any(|u| u.contains("expired.png") && u.contains(&format!("ex={}", ex_past()))));
    // and the CDN request carried no token
    for c in r.f.calls().iter().filter(|c| c.url.starts_with("https://cdn.discordapp.com/")) {
        assert!(c.auth.is_none());
    }
}

#[test]
fn media_channel_a_message_page_discord_fails_a_few_times_is_reread_with_backoff_and_comes_over_whole() {
    let r = rig(Scenario { page_fails: Some((1, 503, 7, None)), ..Default::default() });
    let out = history(&r);
    assert_eq!(out["ok"], json!(true), "{out}");
    assert!(out.get("partial").is_none());
    assert_eq!(out["messages"].as_array().unwrap().len(), 150);
    // The client's own quick retries (6 tries), then one page-level pause of 5 s.
    assert!(r.clock.sleeps().contains(&5_000), "{:?}", r.clock.sleeps());
}

#[test]
fn media_channel_a_429_with_retry_after_on_a_page_is_waited_out_not_a_failure() {
    let r = rig(Scenario { page_fails: Some((0, 429, 3, Some(90.0))), ..Default::default() });
    let out = history(&r);
    assert_eq!(out["ok"], json!(true), "{out}");
    assert_eq!(out["messages"].as_array().unwrap().len(), 150);
    assert!(r.clock.sleeps().iter().any(|ms| *ms >= 90_000), "{:?}", r.clock.sleeps());
}

#[test]
fn media_channel_a_retry_after_longer_than_five_minutes_is_not_waited_out() {
    let r = rig(Scenario { page_fails: Some((0, 429, 1_000, Some(400.0))), ..Default::default() });
    let out = history(&r);
    assert_failure(&out, "rate_limited");
    assert_eq!(out["error"]["retryAfterMs"], json!(400_000));
    assert!(r.clock.sleeps().iter().all(|ms| *ms < 300_000));
}

#[test]
fn media_channel_a_later_page_that_keeps_failing_keeps_the_newest_messages_with_a_note() {
    let r = rig(Scenario { page_fails: Some((1, 503, 1_000, None)), ..Default::default() });
    let out = history(&r);
    assert_eq!(out["ok"], json!(true), "{out}");
    assert_eq!(out["messages"].as_array().unwrap().len(), 100);
    assert_eq!(out["truncated"], json!(true));
    assert_eq!(out["partial"], json!({ "kind": "server", "status": 503 }));
    let notes = out["notes"].as_array().unwrap().iter().map(|n| n.as_str().unwrap()).collect::<Vec<_>>().join(" ");
    assert!(notes.contains("Discord stopped answering partway through, so only the newest 100 messages came over"), "{notes}");
}

#[test]
fn media_channel_a_first_page_that_keeps_failing_fails_the_channel_with_a_specific_reason_and_the_step() {
    let r = rig(Scenario { page_fails: Some((0, 503, 1_000, None)), ..Default::default() });
    let out = history(&r);
    assert_failure(&out, "discord_down");
    assert_eq!(out["error"]["message"], json!("Discord is having trouble right now. Try again in a minute."));
    assert_eq!((&out["error"]["step"], &out["error"]["status"], &out["error"]["errorName"]), (&json!("read"), &json!(503), &json!("discord_server")));
    assert!(out.get("messages").is_none());
}

// ═════════════════════════════ zero-channels.test.ts (host half) ═════════════════════════════

const BUSY: u64 = 250;

fn busy_messages() -> Vec<Value> {
    let p = people();
    let cast = [p.alex, p.sam, p.riley];
    (0..BUSY)
        .map(|i| {
            json!({ "id": (910_000_000_000_000_000u64 + (BUSY - i)).to_string(), "type": 0, "content": format!("message {}", BUSY - i),
                "timestamp": iso_string(NOW - i as i64 * 60_000), "author": cast[(i % 3) as usize], "mentions": [], "attachments": [], "embeds": [],
                "reactions": [{ "count": 2, "emoji": { "id": null, "name": "\u{1F44D}" } }] })
        })
        .collect()
}

#[derive(Clone, Copy)]
enum Hidden {
    No,
    /// The list answers []; the channel's last message answers this status.
    LastStatus(u16),
    NoLast,
    ProbeStatus(u16),
}

#[derive(Clone)]
struct Busy {
    /// Reactor lookups for this message id fail like this, every time.
    reactor_fails: Option<(String, u16, Value)>,
    pins_status: Option<u16>,
    hidden: Hidden,
}

fn busy_rig(sc: Busy) -> Rig {
    let msgs = busy_messages();
    let clock = FakeClock::new(NOW);
    let f = FakeFetcher::new(&clock, move |req, _| {
        let api = req.url.strip_prefix(API).unwrap_or("");
        let path = api.split('?').next().unwrap_or("");
        let g = format!("/channels/{MEDIA_CH}");
        if let Some((s, b)) = guild_route(path) {
            return Ok(resp(s, &b));
        }
        if path == g {
            return Ok(match sc.hidden {
                Hidden::ProbeStatus(s) => resp(s, &json!({ "message": "x", "code": if s == 403 { 50001 } else { 10003 } })),
                Hidden::NoLast => resp(200, &json!({ "id": MEDIA_CH, "type": 0, "last_message_id": null })),
                _ => resp(200, &json!({ "id": MEDIA_CH, "type": 0, "last_message_id": msgs[0]["id"] })),
            });
        }
        if path == format!("{g}/messages/pins") || path == format!("{g}/pins") {
            return Ok(match sc.pins_status {
                Some(s) => resp(s, &json!({ "message": "boom" })),
                None if path.ends_with("/pins") && !path.contains("/messages/") => resp(200, &json!([])),
                None => resp(200, &json!({ "items": [], "has_more": false })),
            });
        }
        if path.starts_with(&format!("{g}/messages/")) && path.contains("/reactions/") {
            let mid = path.split('/').nth(4).unwrap_or("");
            if let Some((id, status, body)) = &sc.reactor_fails {
                if id == mid {
                    return Ok(resp(*status, body));
                }
            }
            return Ok(resp(200, &json!([{ "id": hsf(2), "username": "samwise.k", "global_name": "Sam" }, { "id": hsf(1), "username": "alex_92", "global_name": "Alex" }])));
        }
        if path.starts_with(&format!("{g}/messages/")) {
            // the single-message lookup behind history_hidden_from_bot
            return Ok(match sc.hidden {
                Hidden::LastStatus(s) if s != 200 => resp(s, &json!({ "message": "x", "code": if s == 403 { 50001 } else { 10008 } })),
                _ => resp(200, &msgs[0]),
            });
        }
        if path == format!("{g}/messages") {
            if !matches!(sc.hidden, Hidden::No) {
                return Ok(resp(200, &json!([])));
            }
            let q = query_of(req.url);
            let start = q.get("before").map_or(0, |b| msgs.iter().position(|m| m["id"].as_str() == Some(b.as_str())).unwrap() + 1);
            let limit: usize = q.get("limit").map_or(50, |l| l.parse().unwrap());
            return Ok(resp(200, &Value::Array(msgs[start.min(msgs.len())..(start + limit).min(msgs.len())].to_vec())));
        }
        if req.url.starts_with("https://cdn.discordapp.com/") {
            return Ok(raw(200, &PNG_BYTES, &[("content-type", "image/png")]));
        }
        Ok(resp(404, &json!({ "message": "Unknown", "code": 10003 })))
    });
    let h = importer(MemStore::new(), f.clone(), &clock);
    assert_eq!(h.connect(&json!({ "token": TOKEN }))["ok"], json!(true));
    assert_eq!(h.snapshot(&json!({ "guildId": MOCK_GUILD_ID }))["ok"], json!(true));
    Rig { h, f, clock }
}

fn busy_ok() -> Busy {
    Busy { reactor_fails: None, pins_status: None, hidden: Hidden::No }
}

fn notes_of(out: &Value) -> String {
    out["notes"].as_array().map(|n| n.iter().map(|x| x.as_str().unwrap()).collect::<Vec<_>>().join(" ")).unwrap_or_default()
}

#[test]
fn zero_channels_control_a_healthy_busy_channel_reads_every_message_and_its_reactor_names() {
    let r = busy_rig(busy_ok());
    let out = history(&r);
    assert_eq!(out["ok"], json!(true), "{out}");
    assert_eq!(out["messages"].as_array().unwrap().len(), BUSY as usize);
    assert!(out.get("notes").is_none() && out.get("partial").is_none() && out.get("unreadable").is_none());
    assert_eq!(out["reactionRequests"], json!(BUSY));
    assert_eq!(out["messages"][0]["reactions"][0]["users"].as_array().unwrap().len(), 2);
}

#[test]
fn zero_channels_a_who_reacted_lookup_discord_keeps_failing_5xx_costs_only_the_names() {
    let mid = busy_messages()[3]["id"].as_str().unwrap().to_owned();
    let r = busy_rig(Busy { reactor_fails: Some((mid, 502, json!({ "message": "Discord had a problem" }))), ..busy_ok() });
    let out = history(&r);
    // Before the fix: error "Discord is having trouble right now", 0 rows.
    assert_eq!(out["ok"], json!(true), "{out}");
    assert_eq!(out["messages"].as_array().unwrap().len(), BUSY as usize);
    assert!(notes_of(&out).contains("who reacted"), "{out}");
}

#[test]
fn zero_channels_a_who_reacted_lookup_rate_limited_for_longer_than_we_wait_costs_only_the_names() {
    let mid = busy_messages()[0]["id"].as_str().unwrap().to_owned();
    let r = busy_rig(Busy { reactor_fails: Some((mid, 429, json!({ "retry_after": 120, "global": false }))), ..busy_ok() });
    let out = history(&r);
    assert_eq!(out["ok"], json!(true), "{out}");
    assert_eq!(out["messages"].as_array().unwrap().len(), BUSY as usize);
    assert!(notes_of(&out).contains("who reacted"), "{out}");
}

#[test]
fn zero_channels_a_pins_read_discord_keeps_failing_costs_only_the_pins() {
    let r = busy_rig(Busy { pins_status: Some(503), ..busy_ok() });
    let out = history(&r);
    assert_eq!(out["ok"], json!(true), "{out}");
    assert_eq!(out["messages"].as_array().unwrap().len(), BUSY as usize);
    assert_eq!(out["pins"], json!([]));
    assert!(notes_of(&out).contains("Pinned messages could not be read"), "{out}");
}

#[test]
fn zero_channels_history_the_bot_cannot_read_is_a_failed_channel_with_the_reason_not_zero_messages() {
    for hidden in [Hidden::LastStatus(200), Hidden::LastStatus(403), Hidden::ProbeStatus(403)] {
        let r = busy_rig(Busy { hidden, ..busy_ok() });
        let out = history(&r);
        assert_failure(&out, "history_hidden");
        assert!(out["error"]["message"].as_str().unwrap().contains("can\u{2019}t read its history"), "{out}");
        assert!(out.get("messages").is_none());
    }
}

#[test]
fn zero_channels_a_really_empty_channel_is_still_just_zero_messages() {
    for hidden in [Hidden::NoLast, Hidden::LastStatus(404), Hidden::ProbeStatus(404), Hidden::ProbeStatus(500)] {
        let r = busy_rig(Busy { hidden, ..busy_ok() });
        let out = history(&r);
        assert_eq!(out["ok"], json!(true), "{out}");
        assert_eq!(out["messages"], json!([]));
    }
}

#[test]
fn zero_channels_a_nonempty_first_page_never_runs_the_probe() {
    let r = busy_rig(busy_ok());
    history(&r);
    assert!(!r.f.urls().iter().any(|u| u.ends_with(&format!("/channels/{MEDIA_CH}"))));
}

#[test]
fn zero_channels_the_probe_is_a_get_with_the_token_on_discord_com_only() {
    let r = busy_rig(Busy { hidden: Hidden::LastStatus(403), ..busy_ok() });
    history(&r);
    let probes: Vec<Call> = r.f.calls().into_iter().filter(|c| c.url.ends_with(&format!("/channels/{MEDIA_CH}")) || c.url.contains(&format!("/channels/{MEDIA_CH}/messages/{}", busy_messages()[0]["id"].as_str().unwrap()))).collect();
    assert_eq!(probes.len(), 2);
    for p in probes {
        assert!(p.url.starts_with("https://discord.com/api/v10/"));
        assert!(p.auth.as_deref().is_some_and(|a| a.starts_with("Bot ")));
    }
}

#[test]
fn history_responses_never_carry_the_token_or_a_url() {
    for r in [rig(Scenario::default()), rig(Scenario { page_fails: Some((1, 503, 1_000, None)), ..Default::default() })] {
        let out = history(&r).to_string();
        assert!(!out.contains(TOKEN));
        assert!(!out.contains("cdn.discordapp.com") && !out.contains("discord.com/api"));
    }
}

// ═════════════════════════════ snapshot.test.ts: channel source keys ═════════════════════════════

#[test]
fn channel_keys_one_per_message_channel_hex_sha256_stable_and_never_the_discord_id() {
    let build = || build_snapshot_at(&mock_guild(), &mock_channels(), &People::default(), MOCK_NOW).0;
    let (a, b) = (build(), build());
    let channels = a.body["channels"].as_array().unwrap();
    let mut message_nums: Vec<i64> = channels.iter().filter(|c| matches!(c["type"].as_i64(), Some(0 | 5))).map(|c| c["id"].as_i64().unwrap()).collect();
    message_nums.sort();
    assert!(!message_nums.is_empty());
    assert_eq!(a.channel_keys.keys().copied().collect::<Vec<_>>(), message_nums);
    for k in a.channel_keys.values() {
        assert_eq!(k.len(), 64);
        assert!(k.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)), "{k}");
    }
    assert_eq!(a.channel_keys, b.channel_keys);
    let wire = serde_json::to_value(&a).unwrap();
    assert!(wire["channelKeys"].is_object(), "{wire}");
    assert_eq!(wire["channelKeys"].as_object().unwrap().len(), message_nums.len());
    let dump = wire["channelKeys"].to_string();
    for c in mock_channels().as_array().unwrap() {
        assert!(!dump.contains(c["id"].as_str().unwrap()));
    }
    assert_eq!(a.channel_keys.values().collect::<std::collections::BTreeSet<_>>().len(), message_nums.len());
    // voice, category, forum and stage channels have no key
    for c in channels.iter().filter(|c| !matches!(c["type"].as_i64(), Some(0 | 5))) {
        assert!(!a.channel_keys.contains_key(&c["id"].as_i64().unwrap()));
    }
}

#[test]
fn channel_keys_are_domain_separated_per_guild_and_channel_and_match_electrons_hash() {
    assert_ne!(channel_source_key("800000000000000001", "800000000000000010"), channel_source_key("800000000000000002", "800000000000000010"));
    assert_ne!(channel_source_key("800000000000000001", "800000000000000010"), channel_source_key("800000000000000001", "800000000000000011"));
    assert_eq!(channel_source_key("800000000000000001", "800000000000000010"), channel_source_key("800000000000000001", "800000000000000010"));
    // `printf cipherline-discord-channel:v1:1:2 | sha256sum`: the same bytes node's createHash('sha256') hashes in snapshot.ts
    assert_eq!(channel_source_key("1", "2"), "2e076810bc190d44fbb5bb0cf763db6ffbd4a44e6ff05480743b581002d29a2d");
}

// ═════════════════════════════ quit-guard.test.ts ═════════════════════════════

fn running_guard() -> QuitGuard {
    let g = QuitGuard::new();
    g.set_running(true);
    g
}

#[test]
fn quit_nothing_running_quits_at_once_with_no_dialog() {
    let g = QuitGuard::new();
    assert!(g.confirm_quit(|| panic!("no dialog when nothing runs")));
    assert!(!g.is_running());
}

#[test]
fn quit_running_asks_with_the_owners_words_keep_importing_stays_quit_anyway_goes() {
    let g = running_guard();
    assert!(!g.confirm_quit(|| Some(0)));
    assert!(g.confirm_quit(|| Some(1)));
    assert_eq!(QUIT_PROMPT_MESSAGE, "An import is running \u{2014} quit anyway?");
    assert_eq!(QUIT_PROMPT_DETAIL, "It will stop and what\u{2019}s copied stays.");
    assert_eq!(QUIT_PROMPT_TITLE, "Import running");
    assert_eq!(QUIT_PROMPT_BUTTONS, ["Keep importing", "Quit anyway"]);
    assert_eq!(quit_prompt_text(), "An import is running \u{2014} quit anyway?\n\nIt will stop and what\u{2019}s copied stays.");
    // Esc / closing the dialog = keep importing (cancelId 0); only the "Quit anyway" button quits
    assert_eq!(response_for_label(None), 0);
    assert_eq!(response_for_label(Some("Keep importing")), 0);
    assert_eq!(response_for_label(Some("Quit anyway")), 1);
    assert_eq!(response_for_label(Some("something else")), 0);
    // the running flag is what decides: cleared, no question
    g.set_running(false);
    assert!(g.confirm_quit(|| panic!("cleared flag asks nothing")));
}

#[test]
fn quit_one_question_at_a_time_a_second_request_gets_the_same_answer() {
    let g = Arc::new(running_guard());
    let asked = Arc::new(AtomicUsize::new(0));
    let (started_tx, started_rx) = mpsc::channel::<()>();
    let (answer_tx, answer_rx) = mpsc::channel::<usize>();
    let (g1, a1) = (g.clone(), asked.clone());
    let first = std::thread::spawn(move || {
        g1.confirm_quit(|| {
            a1.fetch_add(1, Ordering::SeqCst);
            started_tx.send(()).unwrap();
            answer_rx.recv().ok()
        })
    });
    started_rx.recv().unwrap();
    let (g2, a2) = (g.clone(), asked.clone());
    let second = std::thread::spawn(move || {
        g2.confirm_quit(|| {
            a2.fetch_add(1, Ordering::SeqCst);
            Some(0)
        })
    });
    std::thread::sleep(Duration::from_millis(250)); // the second request is parked on the open dialog
    answer_tx.send(1).unwrap();
    assert!(first.join().unwrap());
    assert!(second.join().unwrap());
    assert_eq!(asked.load(Ordering::SeqCst), 1);
    // afterwards a new request asks afresh (the pending question is cleared)
    assert!(!g.confirm_quit(|| Some(0)));
}

#[test]
fn quit_a_dialog_that_cannot_be_shown_never_traps_the_user() {
    assert!(running_guard().confirm_quit(|| None));
    assert!(running_guard().confirm_quit(|| panic!("no display")));
}

#[test]
fn quit_the_window_close_asks_only_for_a_real_close_while_running() {
    let base = CloseState { is_quitting: false, hides_to_tray: false, import_running: true, confirmed: false };
    assert!(should_ask_before_close(base));
    assert!(!should_ask_before_close(CloseState { hides_to_tray: true, ..base })); // hidden to the tray: it keeps going
    assert!(!should_ask_before_close(CloseState { is_quitting: true, ..base })); // tray Quit already asked
    assert!(!should_ask_before_close(CloseState { confirmed: true, ..base }));
    assert!(!should_ask_before_close(CloseState { import_running: false, ..base }));
}

#[test]
fn set_running_strict_payload_running_boolean_only_and_the_hook_sees_each_report() {
    let seen = Arc::new(Mutex::new(Vec::<bool>::new()));
    let s2 = seen.clone();
    let clock = FakeClock::new(0);
    let f = FakeFetcher::new(&clock, |_, _| panic!("setRunning never touches Discord"));
    let h = importer(MemStore::new(), f.clone(), &clock).with_running_hook(Arc::new(move |r| s2.lock().unwrap().push(r)));
    assert_eq!(h.set_running(&json!({ "running": true })), json!({ "ok": true }));
    assert_eq!(h.set_running(&json!({ "running": false })), json!({ "ok": true }));
    for bad in [Value::Null, json!(true), json!({ "running": "yes" }), json!({ "running": 1 }), json!({ "running": true, "extra": 1 }), json!([]), json!({})] {
        assert_failure(&h.set_running(&bad), "bad_request");
    }
    assert_eq!(*seen.lock().unwrap(), [true, false]);
    assert!(f.calls().is_empty());
    // with no hook (tests, tooling) it is still a valid, quiet call
    let bare = importer(MemStore::new(), f, &clock);
    assert_eq!(bare.set_running(&json!({ "running": true })), json!({ "ok": true }));
}

// main / shim wiring (source), like the Electron test's "main / tray / preload wiring" block.
const MAIN: &str = include_str!("../main.rs");
const HOST: &str = include_str!("../discord_import_host.rs");
const SHIM: &str = include_str!("../../shim/electron-api.js");

#[test]
fn wiring_the_page_report_reaches_the_guard() {
    assert!(SHIM.contains("setRunning: (running) => host('discordImportSetRunning', { running: running === true })"));
    assert!(HOST.contains("\"discordImportSetRunning\" => d.set_running(input)"));
    assert!(HOST.contains(".with_running_hook(Arc::new(|running| QUIT_GUARD.set_running(running)))"));
}

#[test]
fn wiring_the_window_close_asks_never_from_the_exit_event_and_only_recloses_after_quit_anyway() {
    let close = &MAIN[MAIN.find("tauri::WindowEvent::CloseRequested").unwrap()..];
    let close = &close[..close.find("_ => {}").unwrap()];
    assert!(close.contains("should_ask_before_close(") && close.contains("import_running: discord_import_host::QUIT_GUARD.is_running()"));
    assert!(close.contains("api.prevent_close();"));
    let again = close.find("if confirm_import_quit(&app) {").unwrap();
    assert!(close[again..].contains("CLOSE_CONFIRMED_WHILE_IMPORTING.store(true, Ordering::SeqCst);") && close[again..].contains("win.close()"));
    // the ask happens before a quit starts: never from RunEvent::ExitRequested
    let exit = &MAIN[MAIN.find("tauri::RunEvent::ExitRequested").unwrap()..];
    assert!(!exit.contains("confirm_import_quit") && !exit.contains("QUIT_GUARD"));
}

#[test]
fn wiring_the_tray_quit_asks_first_and_quits_only_on_yes() {
    let q = &MAIN[MAIN.find("\"quit\" => {").unwrap()..];
    let q = &q[..q.find("s if s.starts_with(\"status:\")").unwrap()];
    assert!(q.contains("QUIT_GUARD.is_running()"));
    let ask = q.find("if confirm_import_quit(&app) {").unwrap();
    assert!(q[ask..].contains("begin_quit();") && q[ask..].contains("app.exit(0);"));
}

#[test]
fn wiring_a_page_reload_clears_the_flag_and_the_dialog_is_the_owners() {
    let load = &MAIN[MAIN.find("PageLoadEvent::Started").unwrap()..];
    assert!(load[..load.find(".build()?").unwrap()].contains("discord_import_host::QUIT_GUARD.set_running(false);"));
    // "Keep importing" is the default / dismiss answer; only "Quit anyway" quits.
    assert!(MAIN.contains("let [keep, quit] = qg::QUIT_PROMPT_BUTTONS;"));
    assert!(MAIN.contains("native_yes_no(app, &tr(qg::QUIT_PROMPT_TITLE), &qg::quit_prompt_text(), &tr(quit), &tr(keep))"));
    assert!(MAIN.contains("Some(qg::response_for_label(yes.then_some(quit)))"));
    assert!(MAIN.contains("qg::response_for_label(yes.then_some(quit))"));
}
