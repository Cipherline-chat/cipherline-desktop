//! Discord import, host side: the previews Discord made for links in a person's message are handed over as
//! `linkEmbeds` (the renderer maps them into LinkEmbed); bot / app embeds keep the quoted-text path; the
//! picture is Discord's copy (its media hosts or its external-image proxy), never the linked site.
//! Port of `electron/discord-import/history.linkEmbeds.test.ts`.

use super::client::*;
use super::history::*;
use super::testkit::*;
use serde_json::{json, Value};
use std::sync::Arc;

fn base() -> Value {
    json!({ "id": sf(901), "type": 0, "timestamp": "2026-11-20T00:00:00Z", "author": people().alex, "mentions": [], "attachments": [] })
}

fn with(extra: Value) -> Value {
    let mut b = base();
    for (k, v) in extra.as_object().unwrap() {
        b[k] = v.clone();
    }
    b
}

fn article() -> Value {
    json!({
        "type": "article", "url": "https://news.example/a", "title": "A headline", "description": "Body", "color": 0xff4e00, "provider": { "name": "News" }, "author": { "name": "Someone" },
        "thumbnail": { "url": "https://news.example/hero.jpg", "proxy_url": "https://images-ext-1.discordapp.net/external/AbC123/https/news.example/hero.jpg", "width": 1200, "height": 630 },
    })
}

#[test]
fn a_link_article_video_preview_becomes_a_link_preview_not_quoted_text_its_picture_discords_proxy_copy() {
    let reg = MediaRegistry::new();
    let n = normalize_message(&with(json!({ "content": "read https://news.example/a", "embeds": [article()] })), &reg, MOCK_TEXT_CHANNEL).unwrap();
    assert!(n.embeds.is_empty());
    assert!(n.files.is_empty());
    let le = n.link_embeds.clone().unwrap();
    assert_eq!(le.len(), 1);
    let e = &le[0];
    assert_eq!((e.url.as_str(), e.kind.as_str(), e.title.as_deref(), e.description.as_deref(), e.site.as_deref(), e.author.as_deref(), e.color.as_deref()), ("https://news.example/a", "article", Some("A headline"), Some("Body"), Some("News"), Some("Someone"), Some("#ff4e00")));
    assert_eq!((e.thumb_width, e.thumb_height, e.video_url.clone()), (Some(1200), Some(630), None));
    let r = e.thumb_ref.clone().expect("a thumbnail ref");
    assert_eq!(r.len(), 36);
    assert_eq!(url::Url::parse(&reg.get(&r).unwrap().url).unwrap().host_str(), Some("images-ext-1.discordapp.net"));
    assert_eq!(reg.get(&r).unwrap().max, LINK_EMBED_THUMB_FETCH_MAX);
    // POSITIVE CONTROL: the linked site's own picture URL is never registered.
    assert!(!reg.urls().iter().any(|u| u.starts_with("https://news.example/")), "{:?}", reg.urls());
    // And the wire shape the renderer reads (camelCase, `type`, nulls kept).
    let wire = serde_json::to_value(&n).unwrap();
    assert_eq!(wire["linkEmbeds"][0]["type"], "article");
    assert_eq!(wire["linkEmbeds"][0]["thumbWidth"], 1200);
    assert_eq!(wire["linkEmbeds"][0]["videoUrl"], Value::Null);
}

#[test]
fn a_rich_embed_for_a_link_in_a_persons_words_is_a_preview_a_bots_rich_embed_stays_quoted_text() {
    let tweet = json!({ "type": "rich", "url": "https://x.com/jack/status/20", "description": "just setting up my twttr", "author": { "name": "jack (@jack)" } });
    let person = normalize_message(&with(json!({ "content": "https://x.com/jack/status/20", "embeds": [tweet.clone()] })), &MediaRegistry::new(), MOCK_TEXT_CHANNEL).unwrap();
    assert_eq!(person.link_embeds.as_ref().unwrap().iter().map(|e| e.kind.as_str()).collect::<Vec<_>>(), ["rich"]);
    assert!(person.embeds.is_empty());
    let bot_embed = json!({ "type": "rich", "title": "Daily stats", "url": "https://stats.example/", "fields": [{ "name": "Users", "value": "5" }], "footer": { "text": "bot" } });
    let bot = normalize_message(&with(json!({ "author": people().farmbot, "content": "https://stats.example/", "embeds": [bot_embed, tweet] })), &MediaRegistry::new(), MOCK_TEXT_CHANNEL).unwrap();
    assert!(bot.link_embeds.is_none(), "a bot's embeds never become link previews");
    assert_eq!(bot.embeds.iter().map(|e| e.title.clone()).collect::<Vec<_>>(), [Some("Daily stats".to_owned()), None]);
    // A rich embed whose url is NOT in the person's words is not a preview either.
    let stray = normalize_message(&with(json!({ "content": "no link here", "embeds": [json!({ "type": "rich", "url": "https://x.com/jack/status/20", "description": "d" })] })), &MediaRegistry::new(), MOCK_TEXT_CHANNEL).unwrap();
    assert!(stray.link_embeds.is_none());
}

#[test]
fn a_picture_on_a_host_that_is_neither_discord_media_nor_its_proxy_the_preview_comes_over_without_one() {
    let reg = MediaRegistry::new();
    let mut a = article();
    a["thumbnail"] = json!({ "url": "https://evil.example/x.png", "proxy_url": "https://evil.example/y.png" });
    let n = normalize_message(&with(json!({ "content": "https://news.example/a", "embeds": [a] })), &reg, MOCK_TEXT_CHANNEL).unwrap();
    assert_eq!(n.link_embeds.unwrap()[0].thumb_ref, None);
    assert!(!reg.urls().iter().any(|u| u.contains("evil.example")));
}

#[test]
fn at_most_five_previews_per_message_the_rest_stay_quoted_and_odd_values_are_dropped_not_coerced() {
    let many: Vec<Value> = (0..7).map(|i| json!({ "type": "link", "url": format!("https://l{i}.example/"), "title": format!("t{i}") })).collect();
    let content = (0..7).map(|i| format!("https://l{i}.example/")).collect::<Vec<_>>().join(" ");
    let n = normalize_message(&with(json!({ "content": content, "embeds": many })), &MediaRegistry::new(), MOCK_TEXT_CHANNEL).unwrap();
    assert_eq!(n.link_embeds.unwrap().len(), 5);
    assert_eq!(n.embeds.len(), 2);
    let odd = json!({ "type": "video", "url": "https://v.example/x", "color": -1, "video": { "url": "http://v.example/insecure.mp4" }, "thumbnail": { "url": "https://cdn.discordapp.com/attachments/1/2/a.png", "width": 99999, "height": 1.5 } });
    let n = normalize_message(&with(json!({ "content": "https://v.example/x", "embeds": [odd, "junk", null, 5] })), &MediaRegistry::new(), MOCK_TEXT_CHANNEL).unwrap();
    let e = &n.link_embeds.unwrap()[0];
    assert_eq!((e.color.clone(), e.video_url.clone(), e.thumb_width, e.thumb_height), (None, None, None, None));
    assert!(e.thumb_ref.is_some(), "Discord's own media host is fine");
    for bad_url in ["http://v.example/x", "javascript:alert(1)", ""] {
        let n = normalize_message(&with(json!({ "content": bad_url, "embeds": [json!({ "type": "link", "url": bad_url })] })), &MediaRegistry::new(), MOCK_TEXT_CHANNEL).unwrap();
        assert!(n.link_embeds.is_none(), "{bad_url}");
    }
}

#[test]
fn check_embed_proxy_url_the_proxy_hosts_and_the_external_path_only() {
    assert!(check_embed_proxy_url("https://images-ext-2.discordapp.net/external/a_b/https/x.example/p.png?width=400&height=225").is_some());
    for u in [
        "https://images-ext-1.discordapp.net/attachments/1/2/a.png",
        "http://images-ext-1.discordapp.net/external/a",
        "https://images-ext-1.discordapp.net.evil.example/external/a",
        "https://images-ext-1.discordapp.net/external/../x",
        "https://images-ext-1.discordapp.net/external/a?redirect=https://evil.example",
        "https://images-ext-3.discordapp.net/external/a",
        "https://u:p@images-ext-1.discordapp.net/external/a",
        "https://images-ext-1.discordapp.net:8443/external/a",
        "https://cdn.discordapp.com/external/a",
    ] {
        assert!(check_embed_proxy_url(u).is_none(), "{u}");
    }
    // The strict media check still refuses the proxy (it is its own, narrower allowance).
    assert!(check_media_url("https://images-ext-1.discordapp.net/external/a").is_none());
}

#[test]
fn the_client_fetches_a_proxy_thumbnail_without_authorization_and_still_refuses_everything_else() {
    let clock = FakeClock::new(1_000_000);
    let f = FakeFetcher::queued(&clock, vec![Reply::Resp(raw(200, &PNG_BYTES, &[("content-type", "image/png")]))]);
    let mut c: DiscordClient = client_for(&f, &clock);
    let (bytes, ct) = c.get_media("https://images-ext-1.discordapp.net/external/AbC123/https/news.example/hero.jpg", 1000, &Cancel::new()).unwrap();
    assert_eq!((bytes.len(), ct.as_str()), (PNG_BYTES.len(), "image/png"));
    assert_eq!(f.calls()[0].url, "https://images-ext-1.discordapp.net/external/AbC123/https/news.example/hero.jpg");
    assert_eq!(f.calls()[0].auth, None, "the bot token never goes to the proxy");
    let e = c.get_media("https://news.example/hero.jpg", 1000, &Cancel::new()).unwrap_err();
    assert_eq!(e.kind, ErrorKind::InvalidResponse);
    assert_eq!(f.calls().len(), 1, "a foreign host costs no request");
    let _: Arc<FakeFetcher> = f;
}
