//! Read one Discord channel's recent history and pins with the user's OWN bot
//! (`electron/discord-import/history.ts`). Host process only; pure of Tauri so it
//! is unit-tested with a fake Discord.
//!
//! The window: per channel, the LARGER of "the last 1,000 messages" and "every
//! message from the last 30 days, counted from the import", never more than the
//! 25,000-message ceiling. Pins are fetched separately and always come over,
//! whatever their age.
//!
//! What leaves this module for the renderer: message text, author names and
//! Discord ids (the renderer registers authors with the API, which stores only a
//! keyed hash), message ids (reply/pin mapping, never sent anywhere), and an
//! opaque `ref` per file. File URLs (signed, expiring) stay HERE in a registry:
//! the renderer can only ask "the bytes of ref X", never name a URL.
//!
//! Reactions: every message object already carries its reactions (emoji + count).
//! WHO reacted costs one request per (message, emoji) for the first 100 people
//! ([`fetch_reactors`]), budgeted per channel; past the budget a reaction keeps
//! its emoji and count with no names.

use super::client::{check_embed_proxy_url, check_media_url, ApiResult, Cancel, DiscordApiError, DiscordClient, ErrorKind};
use super::redact::{is_snowflake, is_snowflake_str};
use super::util::{decode_uri_component, encode_uri_component, iso_string, is_true, now_ms, num, parse_iso_ms, random_uuid, s, to_int32};
use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, LazyLock, Mutex};

pub const HISTORY_WINDOW_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// The floor: at least this many of the newest messages.
pub const HISTORY_MIN_MESSAGES: usize = 1000;
/// The safety ceiling per channel.
pub const HISTORY_MAX_MESSAGES: usize = 25_000;
pub const PINS_MAX: usize = 250;
/// Files are held in memory and handed over IPC: anything bigger is skipped with a note.
pub const MEDIA_MAX_BYTES: u64 = 100 * 1024 * 1024;
pub const AVATAR_MAX_BYTES: u64 = 2 * 1024 * 1024;
/// Reactor requests per channel (one per message x emoji, 100 people each), newest messages first.
pub const REACTION_FETCH_BUDGET_PER_CHANNEL: usize = 500;
pub const REACTORS_PER_REACTION: usize = 100;

/// A sticker's picture on Discord's media host (GIF stickers live only there; PNG / APNG as .png).
pub fn sticker_media_url(id: &str, ext: &str) -> String {
    format!("https://media.discordapp.net/stickers/{id}.{ext}")
}

/// Message types that carry a person's words. Everything else (joins, boosts, pin notices...) is dropped.
const KEPT_TYPES: [f64; 4] = [0.0, 19.0, 20.0, 23.0];
const VOICE_MESSAGE_FLAG: i32 = 1 << 13;
const MAX_EMBED_IMAGES_PER_MESSAGE: usize = 10;

static HANDLE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z0-9_.]{2,32}$").unwrap());
static AVATAR_HASH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(a_)?[0-9a-f]{32}$").unwrap());
static MIME_SHAPE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^[a-z0-9.+-]+/[a-z0-9.+-]+$").unwrap());
static EMOJI_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_~]{1,64}$").unwrap());
static HTTP_URL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^https?://").unwrap());
static FILE_EXT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\.[A-Za-z0-9]{2,5}$").unwrap());
static NON_FILENAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^A-Za-z0-9_.\-]+").unwrap());
static HTMLISH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"html|svg|javascript|ecmascript|xml").unwrap());

// ── What the renderer gets ───────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportAuthorInfo {
    /// Discord user / webhook id. Sent to the API once, where only its keyed hash is kept.
    pub id: String,
    pub name: String,
    /// The new-style Discord handle, when it has one.
    pub username: Option<String>,
    pub kind: String,
    pub avatar_ref: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportFileInfo {
    #[serde(rename = "ref")]
    pub ref_: String,
    pub filename: String,
    pub size: Value,
    pub mime: String,
    pub voice: bool,
    /// A picture lifted out of an embed (image / thumbnail), not an attachment of the message.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub embed_image: Option<bool>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ImportEmbedField {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ImportEmbed {
    pub title: Option<String>,
    pub description: Option<String>,
    pub url: Option<String>,
    pub fields: Vec<ImportEmbedField>,
    pub author: Option<String>,
    pub footer: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ImportStickerItem {
    pub id: String,
    pub name: String,
    pub format: Value,
    #[serde(rename = "ref")]
    pub ref_: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ImportForwarded {
    pub content: String,
    pub ts: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ImportPollAnswer {
    pub text: String,
    pub votes: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ImportPoll {
    pub question: String,
    pub answers: Vec<ImportPollAnswer>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ImportReactor {
    pub id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ImportReactionEmoji {
    pub id: Option<String>,
    pub name: String,
    pub animated: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ImportReaction {
    pub emoji: ImportReactionEmoji,
    pub count: u64,
    pub users: Vec<ImportReactor>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportMessage {
    pub id: String,
    pub ts: String,
    pub edited: bool,
    pub author: ImportAuthorInfo,
    pub content: String,
    /// User id -> display name, for `<@id>` mentions in `content`.
    pub mention_names: BTreeMap<String, String>,
    pub reply_to: Option<String>,
    pub files: Vec<ImportFileInfo>,
    pub embeds: Vec<ImportEmbed>,
    pub stickers: Vec<String>,
    /// The stickers with their Discord id: `ref` fetches the picture (PNG / APNG / GIF) through the media path;
    /// null for a Lottie sticker, which cannot become a picture.
    pub sticker_items: Vec<ImportStickerItem>,
    /// A forward: the ORIGINAL's words (its files and embeds are folded into `files` / `embeds`).
    pub forwarded: Option<ImportForwarded>,
    pub poll: Option<ImportPoll>,
    pub pinned: bool,
    /// Up to 20 per message (Discord's limit). `users` filled by [`fetch_reactors`] (first 100), empty past the budget.
    pub reactions: Vec<ImportReaction>,
    /// The previews Discord generated for links in the message (link embeds phase 4): the renderer maps them
    /// into LinkEmbed so imported history keeps its previews. Absent when the message has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_embeds: Option<Vec<ImportLinkEmbed>>,
}

/// One link preview Discord made for a link in a message (see [`collect_link_embeds`]).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportLinkEmbed {
    pub url: String,
    /// `link` | `article` | `video` | `rich`.
    #[serde(rename = "type")]
    pub kind: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub site: Option<String>,
    pub author: Option<String>,
    /// `#rrggbb` from Discord's colour integer.
    pub color: Option<String>,
    /// The preview picture, fetched from Discord (its own media or its external-image proxy copy), never from the site.
    pub thumb_ref: Option<String>,
    pub thumb_width: Option<u32>,
    pub thumb_height: Option<u32>,
    /// The page's video (https), as Discord recorded it; the renderer keeps it only for providers it can play.
    pub video_url: Option<String>,
}

// ── the media registry ───────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaKind {
    File,
    Avatar,
}

#[derive(Debug, Clone)]
pub struct MediaEntry {
    pub url: String,
    pub kind: MediaKind,
    pub channel_id: String,
    pub message_id: Option<String>,
    pub attachment_id: Option<String>,
    pub max: u64,
}

#[derive(Default)]
struct RegistryInner {
    entries: HashMap<String, MediaEntry>,
    by_url: HashMap<String, String>,
}

/// File / avatar refs handed to the renderer -> the (signed) Discord URL. Never leaves the host.
/// Shared between concurrent requests (a `media` call can run while a `history` call is still reading).
#[derive(Clone, Default)]
pub struct MediaRegistry(Arc<Mutex<RegistryInner>>);

impl MediaRegistry {
    pub fn new() -> Self {
        Self::default()
    }
    fn lock(&self) -> std::sync::MutexGuard<'_, RegistryInner> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }
    /// A ref for this entry, or `None` when its URL is not an allowed Discord media URL. The same URL keeps its ref.
    pub fn register(&self, e: MediaEntry) -> Option<String> {
        check_media_url(&e.url)?;
        self.insert(e)
    }
    /// [`Self::register`] for a link preview's picture: Discord's media hosts OR its external-image proxy.
    pub fn register_any(&self, e: MediaEntry) -> Option<String> {
        if check_media_url(&e.url).is_none() && check_embed_proxy_url(&e.url).is_none() {
            return None;
        }
        self.insert(e)
    }
    fn insert(&self, e: MediaEntry) -> Option<String> {
        let mut g = self.lock();
        if let Some(r) = g.by_url.get(&e.url) {
            return Some(r.clone());
        }
        let r = random_uuid();
        g.by_url.insert(e.url.clone(), r.clone());
        g.entries.insert(r.clone(), e);
        Some(r)
    }
    pub fn get(&self, r: &str) -> Option<MediaEntry> {
        self.lock().entries.get(r).cloned()
    }
    pub fn contains(&self, r: &str) -> bool {
        self.lock().entries.contains_key(r)
    }
    /// A signed URL was refreshed.
    pub fn set_url(&self, r: &str, url: &str) {
        let mut g = self.lock();
        let old = g.entries.get_mut(r).map(|e| std::mem::replace(&mut e.url, url.to_owned()));
        if let Some(old) = old {
            if g.by_url.get(&old).is_some_and(|x| x == r) {
                g.by_url.remove(&old);
            }
            g.by_url.entry(url.to_owned()).or_insert_with(|| r.to_owned());
        }
    }
    pub fn clear(&self) {
        let mut g = self.lock();
        g.entries.clear();
        g.by_url.clear();
    }
    /// Every registered URL (tests; the page never sees these).
    pub fn urls(&self) -> Vec<String> {
        self.lock().entries.values().map(|e| e.url.clone()).collect()
    }
    pub fn len(&self) -> usize {
        self.lock().entries.len()
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

// ── normalising a message ────────────────────────────────────────────────

fn register(reg: &MediaRegistry, e: MediaEntry) -> Option<String> {
    reg.register(e)
}

fn display_name(u: &Value, fallback: &str) -> String {
    let g = s(u.get("global_name"), 80);
    if !g.is_empty() {
        return g;
    }
    let n = s(u.get("username"), 80);
    if !n.is_empty() {
        n
    } else {
        fallback.to_owned()
    }
}

fn author_of(m: &Value, reg: &MediaRegistry, channel_id: &str) -> Option<ImportAuthorInfo> {
    let a = m.get("author")?;
    let id = a.get("id").and_then(Value::as_str).filter(|i| is_snowflake_str(i))?;
    let is_webhook = is_snowflake(m.get("webhook_id"));
    let kind = if is_webhook {
        "webhook"
    } else if is_true(a.get("bot")) {
        "app"
    } else {
        "user"
    };
    let uname = a.get("username").and_then(Value::as_str).unwrap_or("");
    let name = display_name(a, "Unknown");
    let discriminator_ok = match a.get("discriminator") {
        None => true,
        Some(Value::String(d)) => d == "0",
        _ => false,
    };
    let handle = (!is_webhook && HANDLE.is_match(uname) && discriminator_ok).then(|| uname.to_owned());
    let avatar_ref = a.get("avatar").and_then(Value::as_str).filter(|h| AVATAR_HASH.is_match(h)).and_then(|h| {
        let url = format!("https://cdn.discordapp.com/avatars/{id}/{h}.png?size=128");
        register(reg, MediaEntry { url, kind: MediaKind::Avatar, channel_id: channel_id.to_owned(), message_id: None, attachment_id: None, max: AVATAR_MAX_BYTES })
    });
    Some(ImportAuthorInfo { id: id.to_owned(), name, username: handle, kind: kind.to_owned(), avatar_ref })
}

fn collect_files(list: Option<&Value>, voice: bool, message_id: &str, reg: &MediaRegistry, channel_id: &str, files: &mut Vec<ImportFileInfo>) {
    for att in list.and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) {
        let Some(att_id) = att.get("id").and_then(Value::as_str).filter(|i| is_snowflake_str(i)) else { continue };
        let r = att.get("url").and_then(Value::as_str).and_then(|url| {
            register(reg, MediaEntry { url: url.to_owned(), kind: MediaKind::File, channel_id: channel_id.to_owned(), message_id: Some(message_id.to_owned()), attachment_id: Some(att_id.to_owned()), max: MEDIA_MAX_BYTES })
        });
        let filename = s(att.get("filename"), 255);
        let size = match att.get("size") {
            Some(v) if num(Some(v)).is_some_and(|f| f >= 0.0) => v.clone(),
            _ => Value::from(0),
        };
        let mime = att.get("content_type").and_then(Value::as_str).map(|c| c.split(';').next().unwrap_or("")).filter(|c| MIME_SHAPE.is_match(c)).map(str::to_lowercase).unwrap_or_else(|| "application/octet-stream".to_owned());
        files.push(ImportFileInfo { ref_: r.unwrap_or_default(), filename: if filename.is_empty() { "file".to_owned() } else { filename }, size, mime, voice, embed_image: None });
    }
}

fn non_empty(v: String) -> Option<String> {
    (!v.is_empty()).then_some(v)
}

/// Embeds as text fields, plus ONE picture per embed (its image, else its thumbnail) when that picture lives
/// on Discord's own media hosts (the same strict allow-list as attachments; an external site's picture is
/// reached only through Discord's proxy host, which is not on it, so it stays a link). At most 10 pictures per
/// message; they ride the normal file path, so the same size limits, MIME sniffing and encryption apply.
fn collect_embeds(list: Option<&Value>, reg: &MediaRegistry, channel_id: &str, files: &mut Vec<ImportFileInfo>, embeds: &mut Vec<ImportEmbed>) {
    let mut pics = files.iter().filter(|f| f.embed_image == Some(true)).count();
    for e in list.and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]).iter().take(10) {
        if !e.is_object() {
            continue;
        }
        let fields: Vec<ImportEmbedField> = e
            .get("fields")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[])
            .iter()
            .take(25)
            .filter(|f| f.is_object())
            .map(|f| ImportEmbedField { name: s(f.get("name"), 256), value: s(f.get("value"), 1024) })
            .collect();
        let url = e.get("url").and_then(Value::as_str).filter(|u| HTTP_URL.is_match(u)).map(|u| u.chars().take(2048).collect::<String>());
        let out = ImportEmbed {
            title: non_empty(s(e.get("title"), 256)),
            description: non_empty(s(e.get("description"), 4096)),
            url,
            fields,
            author: non_empty(s(e.get("author").and_then(|a| a.get("name")), 256)),
            footer: non_empty(s(e.get("footer").and_then(|f| f.get("text")), 2048)),
        };
        if out.title.is_some() || out.description.is_some() || !out.fields.is_empty() || out.author.is_some() || out.footer.is_some() || out.url.is_some() {
            embeds.push(out);
        }
        if pics >= MAX_EMBED_IMAGES_PER_MESSAGE {
            continue;
        }
        for img in [e.get("image"), e.get("thumbnail")] {
            let Some(url) = [img.and_then(|i| i.get("url")), img.and_then(|i| i.get("proxy_url"))]
                .into_iter()
                .filter_map(|u| u.and_then(Value::as_str))
                .find(|u| check_media_url(u).is_some())
            else {
                continue;
            };
            let Some(r) = register(reg, MediaEntry { url: url.to_owned(), kind: MediaKind::File, channel_id: channel_id.to_owned(), message_id: None, attachment_id: None, max: MEDIA_MAX_BYTES }) else { continue };
            if files.iter().any(|f| f.ref_ == r) {
                break; // already an attachment of this message
            }
            let last = url::Url::parse(url).ok().and_then(|u| u.path().split('/').next_back().and_then(decode_uri_component)).unwrap_or_default();
            let last: String = NON_FILENAME.replace_all(&last, "_").chars().take(100).collect();
            let filename = if FILE_EXT.is_match(&last) { last } else { "embed-image".to_owned() };
            files.push(ImportFileInfo { ref_: r, filename, size: Value::from(0), mime: "application/octet-stream".to_owned(), voice: false, embed_image: Some(true) });
            pics += 1;
            break;
        }
    }
}

/// A link preview's picture is small; anything bigger is not worth the import's time or storage.
pub const LINK_EMBED_THUMB_FETCH_MAX: u64 = 5 * 1024 * 1024;

/// Previews Discord's own unfurler generated for links IN the message (link embeds phase 4): type link / article /
/// video, or a `rich` one whose url is a link in the words of a PERSON's message (X / Twitter and others unfurl as
/// rich). Bot and webhook embeds (fields, footers, no link in the words) stay with `collect_embeds`' quoted text,
/// unchanged. At most 5 per message (the receivers' cap). The picture is Discord's copy: on its media hosts, or
/// its external-image proxy ([`check_embed_proxy_url`]) - never the linked site. Returns the embeds left over.
fn collect_link_embeds(list: Option<&Value>, content: &str, is_person: bool, reg: &MediaRegistry, channel_id: &str, out: &mut Vec<ImportLinkEmbed>) -> Vec<Value> {
    let mut rest: Vec<Value> = Vec::new();
    let int = |v: Option<&Value>| num(v).filter(|f| f.fract() == 0.0 && *f > 0.0 && *f <= 16384.0).map(|f| f as u32);
    let https = |v: Option<&Value>| v.and_then(Value::as_str).filter(|u| u.starts_with("https://") && u.encode_utf16().count() <= 2048).map(str::to_owned);
    for e in list.and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]).iter().take(10) {
        if !(e.is_object() || e.is_array()) {
            continue;
        }
        let url = https(e.get("url"));
        let ty = e.get("type").and_then(Value::as_str).unwrap_or("");
        let is_link = url.as_deref().is_some_and(|u| {
            matches!(ty, "link" | "article" | "video") || (ty == "rich" && is_person && content.contains(u) && !e.get("fields").is_some_and(Value::is_array))
        });
        if !is_link || out.len() >= 5 {
            rest.push(e.clone());
            continue;
        }
        let (mut thumb_ref, mut thumb_width, mut thumb_height) = (None, None, None);
        for img in [e.get("thumbnail"), e.get("image")] {
            let Some(u) = [img.and_then(|i| i.get("proxy_url")), img.and_then(|i| i.get("url"))]
                .into_iter()
                .filter_map(|x| x.and_then(Value::as_str))
                .find(|x| check_media_url(x).is_some() || check_embed_proxy_url(x).is_some())
            else {
                continue;
            };
            thumb_ref = reg.register_any(MediaEntry { url: u.to_owned(), kind: MediaKind::File, channel_id: channel_id.to_owned(), message_id: None, attachment_id: None, max: LINK_EMBED_THUMB_FETCH_MAX });
            thumb_width = int(img.and_then(|i| i.get("width")));
            thumb_height = int(img.and_then(|i| i.get("height")));
            if thumb_ref.is_some() {
                break;
            }
        }
        let color = num(e.get("color")).filter(|c| c.fract() == 0.0 && *c >= 0.0 && *c <= 16_777_215.0).map(|c| format!("#{:06x}", c as u32));
        out.push(ImportLinkEmbed {
            url: url.unwrap_or_default(),
            kind: ty.to_owned(),
            title: non_empty(s(e.get("title"), 256)),
            description: non_empty(s(e.get("description"), 700)),
            site: non_empty(s(e.get("provider").and_then(|p| p.get("name")), 80)),
            author: non_empty(s(e.get("author").and_then(|a| a.get("name")), 120)),
            color,
            thumb_ref,
            thumb_width,
            thumb_height,
            video_url: https(e.get("video").and_then(|v| v.get("url"))),
        });
    }
    rest
}

fn voice_flag(v: Option<&Value>) -> bool {
    num(v).is_some_and(|f| to_int32(f) & VOICE_MESSAGE_FLAG != 0)
}

fn mention_names(list: Option<&Value>, into: &mut BTreeMap<String, String>) {
    for u in list.and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) {
        if let Some(id) = u.get("id").and_then(Value::as_str).filter(|i| is_snowflake_str(i)) {
            into.insert(id.to_owned(), display_name(u, "someone"));
        }
    }
}

/// One raw message -> what the renderer needs, or `None` for types that carry no words.
pub fn normalize_message(m: &Value, reg: &MediaRegistry, channel_id: &str) -> Option<ImportMessage> {
    let id = m.get("id").and_then(Value::as_str).filter(|i| is_snowflake_str(i))?;
    let ty = num(m.get("type"))?;
    if !KEPT_TYPES.contains(&ty) {
        return None;
    }
    let ts = m.get("timestamp").and_then(Value::as_str).and_then(parse_iso_ms)?;
    let author = author_of(m, reg, channel_id)?;
    let mut mention_map: BTreeMap<String, String> = BTreeMap::new();
    let mut fwd_stickers: Vec<String> = Vec::new();
    mention_names(m.get("mentions"), &mut mention_map);
    let mut files: Vec<ImportFileInfo> = Vec::new();
    let mut embeds: Vec<ImportEmbed> = Vec::new();
    collect_files(m.get("attachments"), voice_flag(m.get("flags")), id, reg, channel_id, &mut files);
    // Discord's previews of links in the words become LinkEmbed (renderer); the rest stays quoted text.
    let mut link_embeds: Vec<ImportLinkEmbed> = Vec::new();
    let other_embeds = Value::Array(collect_link_embeds(m.get("embeds"), m.get("content").and_then(Value::as_str).unwrap_or(""), author.kind == "user", reg, channel_id, &mut link_embeds));
    collect_embeds(Some(&other_embeds), reg, channel_id, &mut files, &mut embeds);
    // A forward: the words, files and embeds of the ORIGINAL become this message's body.
    let mut forwarded: Option<ImportForwarded> = None;
    let reference = m.get("message_reference");
    let snap = if num(reference.and_then(|r| r.get("type"))) == Some(1.0) {
        m.get("message_snapshots").and_then(Value::as_array).and_then(|a| a.first()).and_then(|x| x.get("message")).filter(|x| x.is_object())
    } else {
        None
    };
    if let Some(snap) = snap {
        mention_names(snap.get("mentions"), &mut mention_map);
        collect_files(snap.get("attachments"), voice_flag(snap.get("flags")), id, reg, channel_id, &mut files);
        collect_embeds(snap.get("embeds"), reg, channel_id, &mut files, &mut embeds);
        let sts = snap.get("timestamp").and_then(Value::as_str).and_then(parse_iso_ms);
        forwarded = Some(ImportForwarded { content: s(snap.get("content"), 4000), ts: sts.map(iso_string) });
        for x in snap.get("sticker_items").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) {
            let n = s(x.get("name"), 80);
            if !n.is_empty() {
                fwd_stickers.push(n);
            }
        }
    }
    let own_items = m.get("sticker_items").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    let mut stickers: Vec<String> = own_items.iter().map(|x| s(x.get("name"), 80)).filter(|n| !n.is_empty()).collect();
    stickers.extend(fwd_stickers);
    // The message's own stickers (Discord allows 3), by id: a picture's bytes come through the same strict
    // media path as attachments (media host, stickers/).
    let mut sticker_items: Vec<ImportStickerItem> = Vec::new();
    for x in own_items.iter().take(3) {
        let Some(sid) = x.get("id").and_then(Value::as_str).filter(|i| is_snowflake_str(i)) else { continue };
        let Some(format) = num(x.get("format_type")) else { continue };
        let name = s(x.get("name"), 80);
        let ext = if format == 4.0 {
            Some("gif")
        } else if format == 1.0 || format == 2.0 {
            Some("png")
        } else {
            None
        };
        let r = ext.and_then(|e| register(reg, MediaEntry { url: sticker_media_url(sid, e), kind: MediaKind::File, channel_id: channel_id.to_owned(), message_id: None, attachment_id: None, max: MEDIA_MAX_BYTES }));
        sticker_items.push(ImportStickerItem { id: sid.to_owned(), name: if name.is_empty() { "sticker".to_owned() } else { name }, format: x["format_type"].clone(), ref_: r });
    }
    let mut poll: Option<ImportPoll> = None;
    if let Some(p) = m.get("poll").filter(|p| p.is_object()) {
        let mut counts: HashMap<i64, i64> = HashMap::new();
        for c in p.get("results").and_then(|r| r.get("answer_counts")).and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) {
            if let (Some(cid), Some(count)) = (num(c.get("id")), num(c.get("count"))) {
                if cid.fract() == 0.0 {
                    counts.insert(cid as i64, count as i64);
                }
            }
        }
        let question = s(p.get("question").and_then(|q| q.get("text")), 300);
        let answers = p
            .get("answers")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[])
            .iter()
            .take(10)
            .map(|a| ImportPollAnswer {
                text: s(a.get("poll_media").and_then(|p| p.get("text")), 55),
                votes: num(a.get("answer_id")).filter(|f| f.fract() == 0.0).and_then(|f| counts.get(&(f as i64)).copied()).unwrap_or(0),
            })
            .collect();
        poll = Some(ImportPoll { question: if question.is_empty() { "Poll".to_owned() } else { question }, answers });
    }
    let mut reactions: Vec<ImportReaction> = Vec::new();
    for r in m.get("reactions").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]).iter().take(20) {
        let Some(e) = r.get("emoji").filter(|e| e.is_object()) else { continue };
        let count = num(r.get("count")).filter(|c| c.fract() == 0.0 && *c > 0.0 && *c <= 9_007_199_254_740_991.0).map(|c| c as u64).unwrap_or(0);
        if count == 0 {
            continue;
        }
        let eid = e.get("id").and_then(Value::as_str).filter(|i| is_snowflake_str(i)).map(str::to_owned);
        let name = s(e.get("name"), 64);
        if name.is_empty() || (eid.is_some() && !EMOJI_NAME.is_match(&name)) {
            continue;
        }
        reactions.push(ImportReaction { emoji: ImportReactionEmoji { id: eid, name, animated: is_true(e.get("animated")) }, count, users: Vec::new() });
    }
    let reply_to = (ty == 19.0)
        .then(|| reference.filter(|r| r.get("type").is_none() || num(r.get("type")) == Some(0.0)))
        .flatten()
        .and_then(|r| r.get("message_id"))
        .and_then(Value::as_str)
        .filter(|i| is_snowflake_str(i))
        .map(str::to_owned);
    Some(ImportMessage {
        id: id.to_owned(),
        ts: iso_string(ts),
        edited: m.get("edited_timestamp").and_then(Value::as_str).is_some_and(|e| !e.is_empty()),
        author,
        content: s(m.get("content"), 4000),
        mention_names: mention_map,
        reply_to,
        files,
        embeds,
        stickers,
        sticker_items,
        forwarded,
        poll,
        pinned: is_true(m.get("pinned")),
        reactions,
        link_embeds: (!link_embeds.is_empty()).then_some(link_embeds),
    })
}

// ── reactors, window, pins ───────────────────────────────────────────────

fn skippable(e: &DiscordApiError) -> bool {
    matches!(e.kind, ErrorKind::NotFound | ErrorKind::Forbidden | ErrorKind::InvalidResponse)
}

/// What a best-effort part of a channel read could not get (for the report's notes).
#[derive(Debug, Default)]
pub struct ReadGaps {
    /// Set when who reacted stopped being looked up for this channel (the reason is a label, never Discord text).
    pub reactors: Option<String>,
}

fn emoji_key(e: &ImportReactionEmoji) -> String {
    match &e.id {
        Some(id) => format!("c:{id}"),
        None => format!("u:{}", e.name),
    }
}

/// Who reacted: `GET /channels/:cid/messages/:mid/reactions/:emoji?limit=100`, one request per (message, emoji),
/// first page only (100 people; the count still says how many in all). Spends at most `budget` requests per
/// channel, newest messages first (the ones people look at); the rest keep emoji and count without names. Rate
/// limits are Discord's headers, honoured by the client. Messages are mutated in place (the window and the pins
/// are separate lists: the same message in both is filled in both, each copy's reaction MATCHED BY EMOJI, since the
/// two are separate answers from Discord, seconds apart, and may differ in count or order). Returns the requests spent.
///
/// Who reacted is decoration: a lookup Discord keeps refusing (a long rate limit, an outage, timeouts) stops the
/// name lookups for this channel (`gaps.reactors` says so) instead of throwing away the whole channel read; only a
/// cancel is an error.
pub fn fetch_reactors(client: &mut DiscordClient, channel_id: &str, lists: &mut [&mut Vec<ImportMessage>], cancel: &Cancel, budget: usize, mut gaps: Option<&mut ReadGaps>) -> ApiResult<usize> {
    if !is_snowflake_str(channel_id) {
        return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "Bad channel id."));
    }
    let mut spent = 0usize;
    let mut by_id: HashMap<String, Vec<(usize, usize)>> = HashMap::new();
    for (li, list) in lists.iter().enumerate() {
        for (mi, m) in list.iter().enumerate() {
            by_id.entry(m.id.clone()).or_default().push((li, mi));
        }
    }
    let mut newest_first: Vec<String> = by_id.keys().cloned().collect();
    newest_first.sort_by_key(|a| std::cmp::Reverse(a.parse::<u128>().unwrap_or(0)));
    for mid in newest_first {
        let copies = &by_id[&mid];
        let (l0, m0) = copies[0];
        let n = lists[l0][m0].reactions.len();
        for i in 0..n {
            if spent >= budget {
                return Ok(spent);
            }
            let r = &lists[l0][m0].reactions[i];
            let want = emoji_key(&r.emoji);
            let key = encode_uri_component(&match &r.emoji.id {
                Some(id) => format!("{}:{id}", r.emoji.name),
                None => r.emoji.name.clone(),
            });
            spent += 1;
            let rows = match client.get_json(&format!("/channels/{channel_id}/messages/{mid}/reactions/{key}?limit={REACTORS_PER_REACTION}&type=0"), cancel) {
                Ok(v) => v,
                Err(e) if skippable(&e) => continue,
                Err(e) => {
                    if cancel.is_cancelled() || e.kind == ErrorKind::Aborted {
                        return Err(e);
                    }
                    if let Some(g) = gaps.as_deref_mut() {
                        g.reactors = Some(if e.message.is_empty() { "failed".to_owned() } else { e.message.clone() });
                    }
                    return Ok(spent);
                }
            };
            let mut users: Vec<ImportReactor> = Vec::new();
            for u in rows.as_array().map(Vec::as_slice).unwrap_or(&[]).iter().take(REACTORS_PER_REACTION) {
                let Some(uid) = u.get("id").and_then(Value::as_str).filter(|i| is_snowflake_str(i)) else { continue };
                if users.iter().any(|x| x.id == uid) {
                    continue;
                }
                users.push(ImportReactor { id: uid.to_owned(), name: display_name(u, "Unknown"), kind: if is_true(u.get("bot")) { "app" } else { "user" }.to_owned() });
            }
            for &(l, mi) in copies {
                if let Some(rc) = lists[l][mi].reactions.iter_mut().find(|x| emoji_key(&x.emoji) == want) {
                    rc.count = rc.count.max(users.len() as u64);
                    rc.users = users.clone();
                }
            }
        }
    }
    Ok(spent)
}

/// Waits before re-reading a page that failed transiently (on top of the client's own quick retries).
pub const PAGE_RETRY_DELAYS_MS: [i64; 3] = [5_000, 15_000, 30_000];
/// A Retry-After longer than this is not waited out on a page; the read stops there (partial / failed).
pub const PAGE_RETRY_MAX_WAIT_MS: i64 = 5 * 60_000;

#[derive(Debug, Clone)]
pub struct WindowOpts {
    pub window_ms: i64,
    pub min_messages: usize,
    pub max_messages: usize,
    pub now: Option<i64>,
    pub retry_delays_ms: Vec<i64>,
}

impl Default for WindowOpts {
    fn default() -> Self {
        Self { window_ms: HISTORY_WINDOW_MS, min_messages: HISTORY_MIN_MESSAGES, max_messages: HISTORY_MAX_MESSAGES, now: None, retry_delays_ms: PAGE_RETRY_DELAYS_MS.to_vec() }
    }
}

/// Where Discord stopped answering (labels only).
#[derive(Debug, Clone, PartialEq)]
pub struct WindowStop {
    pub kind: ErrorKind,
    pub status: Option<u16>,
}

#[derive(Debug)]
pub struct ChannelWindow {
    pub messages: Vec<ImportMessage>,
    pub truncated: bool,
    pub read: usize,
    pub ceiling_hit: bool,
    /// Messages Discord sent that could not be turned into an import message (left out, counted).
    pub unreadable: usize,
    /// Discord stopped answering after some pages: the newest messages came over, older ones did not.
    pub stopped_early: Option<WindowStop>,
}

/// A page read Discord may answer better in a moment: an outage, a timeout, a long rate limit, an unreadable body.
pub fn transient_discord_error(e: &DiscordApiError) -> bool {
    if matches!(e.kind, ErrorKind::Server | ErrorKind::Network | ErrorKind::Timeout | ErrorKind::RateLimited) {
        return true;
    }
    // A 200 whose body was not JSON (an edge HTML page), or an odd 5xx-ish status the client did not retry.
    e.kind == ErrorKind::InvalidResponse && e.status.is_none_or(|s| s >= 500 || s == 408)
}

fn aborted(cancel: &Cancel, e: &DiscordApiError) -> bool {
    cancel.is_cancelled() || e.kind == ErrorKind::Aborted
}

/// One page, re-read after a pause when Discord fails it transiently (the client already retried quickly).
fn read_page(client: &mut DiscordClient, path: &str, cancel: &Cancel, delays: &[i64]) -> ApiResult<Vec<Value>> {
    let mut attempt = 0usize;
    loop {
        let e = match client.get_json(path, cancel) {
            Ok(Value::Array(page)) => return Ok(page),
            Ok(_) => DiscordApiError::new(ErrorKind::InvalidResponse, "Discord sent something we could not read."),
            Err(e) => e,
        };
        if aborted(cancel, &e) || !transient_discord_error(&e) || attempt >= delays.len() {
            return Err(e);
        }
        let wait = delays[attempt].max(e.retry_after_ms.unwrap_or(0));
        if wait > PAGE_RETRY_MAX_WAIT_MS {
            return Err(e);
        }
        client.pause(wait, cancel)?;
        attempt += 1;
    }
}

/// The window, newest first while reading: keep going while EITHER fewer than 1,000 messages have been read OR
/// the message is from the last 30 days (counted from `now`, the import); stop at the 25,000 ceiling. So: 0
/// recent messages of 12,000 -> the last 1,000; 8,000 in 30 days -> all 8,000; 300 in all -> all 300.
/// `ceiling_hit` = stopped by the ceiling while the rule wanted more. Returns OLDEST FIRST.
///
/// Robustness: a page Discord fails transiently is re-read after a pause; a page that keeps failing AFTER some pages
/// keeps what came (the newest messages, `stopped_early` says where it stopped) instead of losing the channel; one
/// message shaped in a way we did not expect costs that message (`unreadable`), never the channel.
pub fn fetch_channel_window(client: &mut DiscordClient, channel_id: &str, reg: &MediaRegistry, cancel: &Cancel, opts: &WindowOpts) -> ApiResult<ChannelWindow> {
    if !is_snowflake_str(channel_id) {
        return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "Bad channel id."));
    }
    let cutoff = opts.now.unwrap_or_else(now_ms) - opts.window_ms;
    let mut out: Vec<ImportMessage> = Vec::new();
    let mut before: Option<String> = None;
    let (mut read, mut truncated, mut ceiling_hit, mut unreadable) = (0usize, false, false, 0usize);
    let mut stopped_early: Option<WindowStop> = None;
    loop {
        let url = format!("/channels/{channel_id}/messages?limit=100{}", before.as_ref().map(|b| format!("&before={b}")).unwrap_or_default());
        let page = match read_page(client, &url, cancel, &opts.retry_delays_ms) {
            Ok(p) => p,
            Err(e) => {
                // Some pages already came: keep them (the newest messages) and say where it stopped, instead of
                // throwing the whole channel away. Nothing read yet, or not a passing problem: the channel fails.
                if read > 0 && transient_discord_error(&e) && !aborted(cancel, &e) {
                    stopped_early = Some(WindowStop { kind: e.kind, status: e.status });
                    truncated = true;
                    break;
                }
                return Err(e);
            }
        };
        if page.is_empty() {
            break;
        }
        let mut stop = false;
        for raw in &page {
            let recent = raw.get("timestamp").and_then(Value::as_str).and_then(parse_iso_ms).is_some_and(|ts| ts >= cutoff);
            if read >= opts.min_messages && !recent {
                stop = true;
                truncated = true;
                break;
            }
            if read >= opts.max_messages {
                stop = true;
                truncated = true;
                ceiling_hit = true;
                break;
            }
            read += 1;
            // One message Discord shaped in a way we did not expect costs that message, never the channel.
            match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| normalize_message(raw, reg, channel_id))) {
                Ok(Some(n)) => out.push(n),
                Ok(None) => {}
                Err(_) => unreadable += 1,
            }
        }
        if stop || page.len() < 100 {
            break;
        }
        let Some(last) = page.last().and_then(|m| m.get("id")).and_then(Value::as_str).filter(|i| is_snowflake_str(i)) else { break };
        before = Some(last.to_owned());
        // At the ceiling on a page boundary: peek at ONE message to tell "the rule wanted more" (ceiling) from
        // "the channel simply ends here".
        if read >= opts.max_messages {
            match client.get_json(&format!("/channels/{channel_id}/messages?limit=1&before={last}"), cancel) {
                Ok(peek) => {
                    if let Some(next) = peek.as_array().and_then(|a| a.first()) {
                        truncated = true;
                        ceiling_hit = next.get("timestamp").and_then(Value::as_str).and_then(parse_iso_ms).is_some_and(|ts| ts >= cutoff);
                    }
                }
                Err(e) => {
                    if aborted(cancel, &e) {
                        return Err(e);
                    }
                    truncated = true; // the peek is only a nicety: assume there is more
                }
            }
            break;
        }
    }
    out.reverse();
    Ok(ChannelWindow { messages: out, truncated, read, ceiling_hit, unreadable, stopped_early })
}

/// An empty first page is ambiguous: an empty channel, or one whose history the bot may not read (Discord then
/// answers `[]`, not an error). The channel's `last_message_id` tells them apart: none, or one Discord no longer
/// has (404) = really empty; a message Discord shows (200) or refuses (403) = the history exists but the list came
/// back empty, which must be reported as a failure, never as "0 messages" (that read as success in the report).
pub fn history_hidden_from_bot(client: &mut DiscordClient, channel_id: &str, cancel: &Cancel) -> ApiResult<bool> {
    if !is_snowflake_str(channel_id) {
        return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "Bad channel id."));
    }
    // The probe only ever ADDS a failure: if Discord will not describe the channel (other than "Missing Access"),
    // an empty list stays an empty channel.
    let ch = match client.get_json(&format!("/channels/{channel_id}"), cancel) {
        Ok(v) => v,
        Err(e) if e.kind == ErrorKind::Forbidden => return Ok(true),
        Err(e) if aborted(cancel, &e) => return Err(e),
        Err(_) => return Ok(false),
    };
    let Some(last) = ch.get("last_message_id").filter(|l| is_snowflake(Some(l))).and_then(Value::as_str) else { return Ok(false) };
    match client.get_json(&format!("/channels/{channel_id}/messages/{last}"), cancel) {
        Ok(_) => Ok(true),
        Err(e) if e.kind == ErrorKind::Forbidden => Ok(true),
        Err(e) if aborted(cancel, &e) => Err(e),
        Err(_) => Ok(false), // 404: the last message was deleted, the channel really is empty
    }
}

fn pinned(m: &Value) -> Value {
    let mut m = m.clone();
    if let Some(o) = m.as_object_mut() {
        o.insert("pinned".into(), Value::Bool(true));
    }
    m
}

/// Every pin of the channel, newest pin first (Discord's order). Tries the paginated pins route, falls back to
/// the older single-page one.
pub fn fetch_channel_pins(client: &mut DiscordClient, channel_id: &str, reg: &MediaRegistry, cancel: &Cancel) -> ApiResult<Vec<ImportMessage>> {
    if !is_snowflake_str(channel_id) {
        return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "Bad channel id."));
    }
    let mut raw: Vec<Value> = Vec::new();
    let mut paginated = || -> ApiResult<()> {
        let mut before: Option<String> = None;
        let mut page = 0;
        while page < 10 && raw.len() < PINS_MAX {
            let url = format!("/channels/{channel_id}/messages/pins?limit=50{}", before.as_ref().map(|b| format!("&before={}", encode_uri_component(b))).unwrap_or_default());
            let r = client.get_json(&url, cancel)?;
            let Some(items) = r.get("items").and_then(Value::as_array) else { return Err(DiscordApiError::new(ErrorKind::NotFound, "no paginated pins")) };
            for it in items {
                if let Some(m) = it.get("message").filter(|m| !m.is_null()) {
                    raw.push(pinned(m));
                }
            }
            let last = items.last().and_then(|i| i.get("pinned_at")).and_then(Value::as_str);
            match (r.get("has_more") == Some(&Value::Bool(true)), last) {
                (true, Some(l)) => before = Some(l.to_owned()),
                _ => break,
            }
            page += 1;
        }
        Ok(())
    };
    if let Err(e) = paginated() {
        if !matches!(e.kind, ErrorKind::NotFound | ErrorKind::InvalidResponse) {
            return Err(e);
        }
        let Value::Array(legacy) = client.get_json(&format!("/channels/{channel_id}/pins"), cancel)? else {
            return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "Discord sent something we could not read."));
        };
        raw = legacy.iter().map(pinned).collect();
    }
    let mut out: Vec<ImportMessage> = Vec::new();
    for m in raw.iter().take(PINS_MAX) {
        if let Some(mut n) = normalize_message(m, reg, channel_id) {
            n.pinned = true;
            out.push(n);
        }
    }
    Ok(out)
}

// ── media ────────────────────────────────────────────────────────────────

type Magic = (&'static str, fn(&[u8]) -> bool);
const MAGIC: [Magic; 4] = [
    ("image/png", |b| b.len() > 8 && b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4e && b[3] == 0x47),
    ("image/jpeg", |b| b.len() > 3 && b[0] == 0xff && b[1] == 0xd8 && b[2] == 0xff),
    ("image/gif", |b| b.len() > 6 && b[0] == 0x47 && b[1] == 0x49 && b[2] == 0x46 && b[3] == 0x38),
    ("image/webp", |b| b.len() > 12 && b[0] == 0x52 && b[1] == 0x49 && b[2] == 0x46 && b[3] == 0x46 && b[8] == 0x57 && b[9] == 0x45 && b[10] == 0x42 && b[11] == 0x50),
];

/// Check magic bytes against the claimed type. An image type whose bytes are not that image becomes a generic
/// download; nothing claimed as HTML/SVG/script is ever kept as such.
pub fn sniff_mime(bytes: &[u8], claimed: &str) -> String {
    let c = claimed.to_lowercase();
    let found = MAGIC.iter().find(|(_, test)| test(bytes)).map(|(m, _)| *m);
    if c.starts_with("image/") {
        return match found {
            Some(m) if m == c => c,
            Some(m) => m.to_owned(),
            None => "application/octet-stream".to_owned(),
        };
    }
    if HTMLISH.is_match(&c) {
        return "application/octet-stream".to_owned();
    }
    if c.is_empty() {
        "application/octet-stream".to_owned()
    } else {
        c
    }
}

/// When a signed Discord media URL stops working: its `ex` parameter (hex unix seconds), in ms. `None` when unsigned
/// (avatars, stickers) or unreadable.
pub fn signed_url_expires_at(url: &str) -> Option<i64> {
    let u = url::Url::parse(url).ok()?;
    let ex = u.query_pairs().find(|(k, _)| k == "ex").map(|(_, v)| v.into_owned())?;
    if ex.is_empty() || ex.len() > 12 || !ex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(i64::from_str_radix(&ex, 16).ok()?.saturating_mul(1000))
}

/// A refresh is worth it this long before the signature runs out (a big file takes a while to download).
const EXPIRY_MARGIN_MS: i64 = 5 * 60_000;

/// Bytes for a registered ref. Signed attachment URLs expire about a day after Discord hands them out, and a big
/// channel can take longer than that to copy (or the person retries tomorrow): one that has run out (by its `ex`,
/// or Discord answering 403 / 404 / 410) is refreshed by re-reading its message, which carries a new one (once per
/// file). A download that was interrupted is tried once more.
pub fn fetch_media_by_ref(client: &mut DiscordClient, reg: &MediaRegistry, r: &str, cancel: &Cancel) -> ApiResult<(Vec<u8>, String)> {
    let Some(e) = reg.get(r) else { return Err(DiscordApiError::new(ErrorKind::NotFound, "Unknown file.")) };
    let mut url = e.url.clone();
    let mut refreshed = false;
    // Re-read the message for a fresh signature. `Ok(false)` = nothing to refresh with (or nothing better found);
    // only a cancel is an error here, like `rethrowAbort` in history.ts.
    let mut refresh = |client: &mut DiscordClient, url: &mut String| -> ApiResult<bool> {
        let (Some(mid), Some(aid)) = (&e.message_id, &e.attachment_id) else { return Ok(false) };
        if e.kind != MediaKind::File || refreshed {
            return Ok(false);
        }
        refreshed = true;
        let fresh = match client.get_json(&format!("/channels/{}/messages/{mid}", e.channel_id), cancel) {
            Ok(v) => v,
            Err(err) if aborted(cancel, &err) => return Err(err),
            Err(_) => return Ok(false),
        };
        let snapshots = fresh.get("message_snapshots").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
        let found = fresh
            .get("attachments")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[])
            .iter()
            .chain(snapshots.iter().flat_map(|x| x.get("message").and_then(|m| m.get("attachments")).and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]).iter()))
            .find(|a| a.get("id").and_then(Value::as_str) == Some(aid.as_str()));
        let Some(fresh_url) = found.and_then(|a| a.get("url")).and_then(Value::as_str).filter(|u| check_media_url(u).is_some()) else { return Ok(false) };
        reg.set_url(r, fresh_url);
        *url = fresh_url.to_owned();
        Ok(true)
    };
    // Ran out already: ask Discord for a fresh address first instead of eating a 404 (the old one is tried anyway).
    if signed_url_expires_at(&url).is_some_and(|exp| exp - EXPIRY_MARGIN_MS <= client.now_ms()) {
        refresh(client, &mut url)?;
    }
    let mut retried = false;
    loop {
        match client.get_media(&url, e.max, cancel) {
            Ok(v) => return Ok(v),
            Err(err) => {
                if err.kind == ErrorKind::NotFound && refresh(client, &mut url)? {
                    continue;
                }
                if matches!(err.kind, ErrorKind::Network | ErrorKind::Timeout) && !retried && !cancel.is_cancelled() {
                    retried = true;
                    continue;
                }
                return Err(err);
            }
        }
    }
}
