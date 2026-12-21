//! Read a live Discord guild (with the user's own bot) and turn it into the
//! "template wire shape" the Cipherline API already knows how to map
//! (`electron/discord-import/snapshot.ts`): ids renumbered to small integers
//! (@everyone = 0), roles ordered lowest to highest, permission strings kept
//! verbatim. The API re-validates and maps it; nothing here decides what
//! Cipherline builds.
//!
//! Read: guild, roles, channels (+ overwrites), emojis, stickers, and the PEOPLE
//! side: the member list (role ids, nickname) and the ban list. People never
//! enter `body` (it stays id-free, like the preview): they travel in `members` /
//! `bans`, Discord user ids included, which the API hashes with its keyed hash at
//! once and keeps only as grants for whoever later proves that Discord account.
//! Bots are left out entirely (their members, overwrites and bans).

use super::client::{ApiResult, Cancel, DiscordApiError, DiscordClient, ErrorKind};
use super::redact::{is_snowflake, is_snowflake_str};
use super::util::{is_true, now_ms, nullish_or, num, parse_iso_ms, iso_string, str_opt, thousands, truthy};
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::LazyLock;
use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;

// ── Output ───────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct NotMappedItem {
    pub item: String,
    pub reason: String,
}

/// A Discord member whose roles / member overwrites / nickname come over. `id` is the Discord user id: sent
/// to the API once, which keeps only its keyed hash. `ref` is the local number type-1 overwrites in `body` use.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SnapshotMember {
    pub id: String,
    #[serde(rename = "ref")]
    pub ref_: i64,
    pub roles: Vec<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nick: Option<String>,
    /// The day they joined the Discord server (`YYYY-MM-DD`, UTC): "Member since" on claim.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub joined_at: Option<String>,
}

/// A Discord ban: whoever links that Discord account is banned in the new server.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SnapshotBan {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// A guild sticker Cipherline can carry (PNG, APNG, GIF). `name` is already a Cipherline sticker name
/// (`[a-z0-9_]{2,32}`, unique in this list); Lottie stickers are left out and counted in `notMapped`.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SnapshotSticker {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub tags: Vec<String>,
    pub animated: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SnapshotEmoji {
    pub id: String,
    pub name: String,
    pub animated: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotGuild {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub has_icon: bool,
    pub has_banner: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SnapshotCounts {
    pub roles: usize,
    pub categories: usize,
    pub channels: usize,
    pub emojis: usize,
    pub members: usize,
    pub bans: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GuildSnapshot {
    pub guild: SnapshotGuild,
    /// Template-shaped object for `POST .../preview-guild` and `.../import-guild`.
    pub body: Value,
    pub emojis: Vec<SnapshotEmoji>,
    /// Members with a role, a member overwrite or a nickname (bots never).
    pub members: Vec<SnapshotMember>,
    pub bans: Vec<SnapshotBan>,
    /// Snapshot role numbers whose role has an icon PICTURE (fetched by kind `role_icon`).
    pub role_icons: Vec<i64>,
    /// Guild stickers that come over (fetched by kind `sticker`).
    pub stickers: Vec<SnapshotSticker>,
    /// Snapshot channel number -> an opaque, stable SOURCE KEY for that Discord channel ("Copy messages from
    /// Discord" into an existing server: the API's no-duplicates rule and the next copy's auto-match).
    /// [`channel_source_key`]: a SHA-256 of the guild + channel ids, so the Discord channel id still never leaves
    /// the host; the API keys it again (HMAC) before storing. Message channels only.
    pub channel_keys: BTreeMap<i64, String>,
    pub counts: SnapshotCounts,
    /// Things Cipherline has no counterpart for, or that later phases cover.
    pub not_mapped: Vec<NotMappedItem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StickerFile {
    Png,
    Gif,
}

impl StickerFile {
    pub fn ext(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Gif => "gif",
        }
    }
}

#[derive(Debug, Clone)]
pub struct ChannelRef {
    pub id: String,
    pub kind: Value,
    pub name: String,
}

/// What the host remembers about a guild it read, so the renderer can only ask for THIS guild's images by
/// kind/id, and its channels' history by the snapshot's small channel number (the Discord channel id never
/// leaves the host).
#[derive(Debug, Clone, Default)]
pub struct ImageRefs {
    pub icon_hash: Option<String>,
    pub banner_hash: Option<String>,
    pub emoji_ids: HashSet<String>,
    pub animated_emoji: HashSet<String>,
    /// Snapshot channel number -> the Discord channel (history import).
    pub channels: HashMap<i64, ChannelRef>,
    /// Discord role / channel id -> name, to write mentions as text (insertion order).
    pub role_names: Vec<(String, String)>,
    pub channel_names: Vec<(String, String)>,
    /// Discord role / channel id -> the snapshot's number for it (`r:N` / `c:N` in the API's refs).
    pub role_nums: Vec<(String, i64)>,
    pub channel_nums: Vec<(String, i64)>,
    /// Snapshot role number -> its Discord role id + icon hash (CDN `role-icons/<id>/<hash>`).
    pub role_icons: BTreeMap<i64, (String, String)>,
    /// Guild sticker id -> the CDN file kind, for the stickers that come over.
    pub stickers: BTreeMap<String, StickerFile>,
}

const TYPE_CATEGORY: f64 = 4.0;
/// Discord channel types whose messages can be copied: text (0) and announcement (5).
const MESSAGE_TYPES: [f64; 2] = [0.0, 5.0];

/// The source key of one Discord channel: lower-case hex SHA-256 of a versioned, domain-separated string.
/// Stable across reads (the same channel always gives the same key), different per guild + channel.
pub fn channel_source_key(guild_id: &str, channel_id: &str) -> String {
    let d = Sha256::digest(format!("cipherline-discord-channel:v1:{guild_id}:{channel_id}").as_bytes());
    d.iter().map(|b| format!("{b:02x}")).collect()
}
const MAX_ROLES: usize = 250;
const MAX_CHANNELS: usize = 500;
/// People the API accepts per import (members / bans): its `MAX_GUILD_IMPORT_MEMBERS` / `_BANS`.
pub const MAX_IMPORT_MEMBERS: usize = 10_000;
pub const MAX_IMPORT_BANS: usize = 10_000;
/// `GET /guilds/:id/members` pages (1,000 each): the member list is read up to 50,000 people.
pub const MEMBER_PAGES: usize = 50;
pub const BAN_PAGES: usize = 10;

static ASSET_HASH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_]{1,64}$").unwrap());
static HASH_CHARS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_]+$").unwrap());
static NON_ALNUM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^a-z0-9]+").unwrap());
static NON_TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^a-z0-9_]+").unwrap());

fn cmp_snowflake(a: &str, b: &str) -> std::cmp::Ordering {
    // Snowflakes are validated 15-25 digit strings: they fit a u128 (Discord's real ones fit 64 bits).
    a.parse::<u128>().unwrap_or(0).cmp(&b.parse::<u128>().unwrap_or(0))
}

fn arr(v: Option<&Value>) -> &[Value] {
    v.and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])
}

fn id_of(v: &Value) -> Option<&str> {
    v.get("id").and_then(Value::as_str)
}

/// Discord's public launch: no membership is older.
const DISCORD_EPOCH_DAY: &str = "2015-05-13";

/// A member's `joined_at` as its UTC day (`YYYY-MM-DD`), or `None` when implausible.
pub fn joined_day(v: Option<&Value>, now: i64) -> Option<String> {
    let text = v?.as_str().filter(|t| t.len() <= 40)?;
    let t = parse_iso_ms(text)?;
    if t > now {
        return None;
    }
    let day = iso_string(t)[..10].to_owned();
    (day.as_str() >= DISCORD_EPOCH_DAY).then_some(day)
}

/// A Discord sticker name as a Cipherline sticker name: `[a-z0-9_]{2,32}`.
pub fn sticker_name_of(raw: Option<&Value>) -> String {
    let text = raw.and_then(Value::as_str).unwrap_or("");
    let stripped: String = text.nfkd().filter(|c| !('\u{0300}'..='\u{036f}').contains(c)).collect::<String>().to_lowercase();
    let collapsed = NON_ALNUM.replace_all(&stripped, "_");
    let trimmed = collapsed.trim_matches('_');
    let cut: String = trimmed.chars().take(32).collect();
    let base = cut.trim_end_matches('_');
    if base.len() >= 2 {
        base.to_owned()
    } else {
        "sticker".to_owned()
    }
}

/// Discord sticker tags (comma-separated words; a guild sticker's is often one unicode emoji) as Cipherline tags.
pub fn sticker_tags_of(raw: Option<&Value>) -> Vec<String> {
    let Some(text) = raw.and_then(Value::as_str) else { return Vec::new() };
    let mut out: Vec<String> = Vec::new();
    for t in text.split(',') {
        let lower = t.trim().to_lowercase();
        let replaced = NON_TAG.replace_all(&lower, "_");
        let c: String = replaced.trim_matches('_').chars().take(24).collect();
        if !c.is_empty() && !out.contains(&c) {
            out.push(c);
        }
        if out.len() >= 5 {
            break;
        }
    }
    out
}

/// What `GET /guilds/:id/stickers` gave: not asked for, refused (the import goes on), or the list.
#[derive(Debug, Clone, Default)]
pub enum StickerList {
    #[default]
    Unset,
    Unreadable,
    List(Vec<Value>),
}

#[derive(Debug, Clone, Default)]
pub struct People {
    pub members: Vec<Value>,
    pub bans: Vec<Value>,
    pub bans_unavailable: bool,
    pub stickers: StickerList,
}

fn not_mapped(item: impl Into<String>, reason: impl Into<String>) -> NotMappedItem {
    NotMappedItem { item: item.into(), reason: reason.into() }
}

pub fn build_snapshot(guild: &Value, channels: &Value, people: &People) -> (GuildSnapshot, ImageRefs) {
    build_snapshot_at(guild, channels, people, now_ms())
}

/// [`build_snapshot`] with the clock injected (the join-day and timeout rules read "now").
pub fn build_snapshot_at(guild: &Value, channels: &Value, people: &People, now: i64) -> (GuildSnapshot, ImageRefs) {
    let guild_id = id_of(guild).unwrap_or("").to_owned();
    let mut not_mapped_list: Vec<NotMappedItem> = Vec::new();

    // Bots (from the member and ban lists): never carried, nor their overwrites.
    let mut bot_ids: HashSet<String> = HashSet::new();
    for m in people.members.iter().chain(people.bans.iter()) {
        let u = m.get("user");
        if is_true(u.and_then(|u| u.get("bot"))) {
            if let Some(id) = u.and_then(|u| u.get("id")).and_then(Value::as_str).filter(|i| is_snowflake_str(i)) {
                bot_ids.insert(id.to_owned());
            }
        }
    }

    // ── Roles: skip managed (bot/integration) roles, order low -> high ────
    let raw_roles = arr(guild.get("roles"));
    let managed = raw_roles.iter().filter(|r| is_true(r.get("managed"))).count();
    let mut human: Vec<&Value> = raw_roles
        .iter()
        .filter(|r| !is_true(r.get("managed")) && is_snowflake(r.get("id")) && id_of(r) != Some(guild_id.as_str()))
        .collect();
    human.sort_by(|a, b| {
        let pa = num(a.get("position")).unwrap_or(0.0);
        let pb = num(b.get("position")).unwrap_or(0.0);
        pa.partial_cmp(&pb).unwrap_or(std::cmp::Ordering::Equal).then_with(|| cmp_snowflake(id_of(a).unwrap_or(""), id_of(b).unwrap_or("")))
    });
    let roles_kept: Vec<&Value> = human.iter().copied().take(MAX_ROLES).collect();
    if human.len() > MAX_ROLES {
        not_mapped_list.push(not_mapped(
            format!("{} roles", human.len() - MAX_ROLES),
            format!("Over Cipherline's {MAX_ROLES} role limit; the lowest-ranked {MAX_ROLES} were kept"),
        ));
    }
    if managed > 0 {
        not_mapped_list.push(not_mapped(
            format!("Bot and integration roles ({managed})"),
            "Created by Discord bots and integrations; they only make sense with those bots",
        ));
    }
    let everyone = raw_roles.iter().find(|r| id_of(r) == Some(guild_id.as_str()));
    let mut role_id: HashMap<String, i64> = HashMap::from([(guild_id.clone(), 0)]);
    let mut role_nums: Vec<(String, i64)> = vec![(guild_id.clone(), 0)];
    for (i, r) in roles_kept.iter().enumerate() {
        let id = id_of(r).unwrap_or("").to_owned();
        role_id.insert(id.clone(), i as i64 + 1);
        role_nums.push((id, i as i64 + 1));
    }

    let mut roles: Vec<Value> = Vec::new();
    let mut role_icons: BTreeMap<i64, (String, String)> = BTreeMap::new();
    roles.push(json!({
        "id": 0, "name": "@everyone",
        "permissions": nullish_or(everyone.and_then(|e| e.get("permissions")), json!("0")),
        "color": 0, "hoist": false, "mentionable": false,
    }));
    for r in &roles_kept {
        let rid = role_id[id_of(r).unwrap_or("")];
        let mut o = Map::new();
        o.insert("id".into(), json!(rid));
        if let Some(v) = r.get("name") {
            o.insert("name".into(), v.clone());
        }
        if let Some(v) = r.get("permissions") {
            o.insert("permissions".into(), v.clone());
        }
        o.insert("color".into(), if num(r.get("color")).is_some() { r["color"].clone() } else { json!(0) });
        if let Some(v) = r.get("colors") {
            o.insert("colors".into(), v.clone());
        }
        o.insert("hoist".into(), json!(is_true(r.get("hoist"))));
        o.insert("mentionable".into(), json!(is_true(r.get("mentionable"))));
        o.insert("icon".into(), nullish_or(r.get("icon"), Value::Null));
        o.insert("unicode_emoji".into(), nullish_or(r.get("unicode_emoji"), Value::Null));
        roles.push(Value::Object(o));
        if let Some(icon) = r.get("icon").and_then(Value::as_str).filter(|i| ASSET_HASH.is_match(i)) {
            role_icons.insert(rid, (id_of(r).unwrap_or("").to_owned(), icon.to_owned()));
        }
    }

    // ── Channels: ids renumbered in snowflake (= creation) order ─────────
    let all_channels = arr(Some(channels));
    let mut chan_sorted: Vec<&Value> = all_channels.iter().filter(|c| is_snowflake(c.get("id"))).collect();
    chan_sorted.sort_by(|a, b| cmp_snowflake(id_of(a).unwrap_or(""), id_of(b).unwrap_or("")));
    chan_sorted.truncate(MAX_CHANNELS);
    if all_channels.len() > MAX_CHANNELS {
        not_mapped_list.push(not_mapped(format!("{} channels", all_channels.len() - MAX_CHANNELS), format!("Over Cipherline's {MAX_CHANNELS} channel limit")));
    }
    let mut chan_id: HashMap<String, i64> = HashMap::new();
    let mut channel_nums: Vec<(String, i64)> = Vec::new();
    for (i, c) in chan_sorted.iter().enumerate() {
        let id = id_of(c).unwrap_or("").to_owned();
        chan_id.insert(id.clone(), i as i64);
        channel_nums.push((id, i as i64));
    }
    let mut member_seq: i64 = 0;
    let mut member_id: HashMap<String, i64> = HashMap::new();
    let mut member_order: Vec<String> = Vec::new();
    // Discord ids named by a member (type 1) overwrite, before the member list adds more numbers.
    let mut member_overwrite_targets: Vec<String> = Vec::new();

    let mut out_channels: Vec<Value> = Vec::new();
    for c in &chan_sorted {
        let mut ows: Vec<Value> = Vec::new();
        for o in arr(c.get("permission_overwrites")) {
            let (Some(allow), Some(deny)) = (o.get("allow").and_then(Value::as_str), o.get("deny").and_then(Value::as_str)) else { continue };
            let ty = num(o.get("type"));
            if ty == Some(0.0) {
                let Some(rid) = o.get("id").and_then(Value::as_str).and_then(|i| role_id.get(i)) else { continue }; // bot role or unknown: dropped
                ows.push(json!({ "id": rid, "type": 0, "allow": allow, "deny": deny }));
            } else if ty == Some(1.0) {
                // Member overwrites: the body names the member by a local number only; the Discord id goes
                // in `members` (hashed by the API at once). Bots: dropped.
                let Some(id) = o.get("id").and_then(Value::as_str).filter(|i| is_snowflake_str(i) && !bot_ids.contains(*i)) else { continue };
                if !member_id.contains_key(id) {
                    member_seq += 1;
                    member_id.insert(id.to_owned(), member_seq);
                    member_order.push(id.to_owned());
                    member_overwrite_targets.push(id.to_owned());
                }
                ows.push(json!({ "id": member_id[id], "type": 1, "allow": allow, "deny": deny }));
            }
        }
        let cid = chan_id[id_of(c).unwrap_or("")];
        let parent = c.get("parent_id").and_then(Value::as_str).filter(|p| !p.is_empty()).and_then(|p| chan_id.get(p));
        let mut o = Map::new();
        o.insert("id".into(), json!(cid));
        if let Some(t) = c.get("type") {
            o.insert("type".into(), t.clone());
        }
        o.insert("name".into(), nullish_or(c.get("name"), json!("channel")));
        o.insert("position".into(), nullish_or(c.get("position"), json!(0)));
        o.insert("parent_id".into(), parent.map_or(Value::Null, |p| json!(p)));
        o.insert("topic".into(), str_opt(c.get("topic"), 1024).map_or(Value::Null, Value::String));
        o.insert("nsfw".into(), json!(is_true(c.get("nsfw"))));
        o.insert("rate_limit_per_user".into(), nullish_or(c.get("rate_limit_per_user"), json!(0)));
        o.insert("user_limit".into(), nullish_or(c.get("user_limit"), json!(0)));
        o.insert("permission_overwrites".into(), Value::Array(ows));
        out_channels.push(Value::Object(o));
    }

    let map_chan = |id: Option<&Value>| -> Value { id.and_then(Value::as_str).and_then(|i| chan_id.get(i)).map_or(Value::Null, |n| json!(n)) };
    let mut body = Map::new();
    body.insert("name".into(), json!(str_opt(guild.get("name"), 100).unwrap_or_else(|| "Imported server".into())));
    body.insert("description".into(), str_opt(guild.get("description"), 1000).map_or(Value::Null, Value::String));
    body.insert("verification_level".into(), nullish_or(guild.get("verification_level"), json!(0)));
    body.insert("default_message_notifications".into(), nullish_or(guild.get("default_message_notifications"), json!(0)));
    body.insert("explicit_content_filter".into(), nullish_or(guild.get("explicit_content_filter"), json!(0)));
    body.insert("afk_channel_id".into(), map_chan(guild.get("afk_channel_id")));
    body.insert("afk_timeout".into(), nullish_or(guild.get("afk_timeout"), json!(0)));
    body.insert("system_channel_id".into(), map_chan(guild.get("system_channel_id")));
    body.insert("system_channel_flags".into(), nullish_or(guild.get("system_channel_flags"), json!(0)));
    if let Some(l) = guild.get("preferred_locale") {
        body.insert("preferred_locale".into(), l.clone());
    }
    body.insert("roles".into(), Value::Array(roles));
    body.insert("channels".into(), Value::Array(out_channels));

    // ── Emojis ───────────────────────────────────────────────────────────
    let mut emojis: Vec<SnapshotEmoji> = Vec::new();
    let mut emoji_ids: HashSet<String> = HashSet::new();
    let mut animated_emoji: HashSet<String> = HashSet::new();
    let mut unavailable_emoji = 0;
    for e in arr(guild.get("emojis")) {
        let (Some(id), Some(name)) = (e.get("id").and_then(Value::as_str).filter(|i| is_snowflake_str(i)), e.get("name").and_then(Value::as_str)) else { continue };
        if e.get("available") == Some(&Value::Bool(false)) {
            unavailable_emoji += 1;
            continue;
        }
        let animated = is_true(e.get("animated"));
        emojis.push(SnapshotEmoji { id: id.to_owned(), name: name.to_owned(), animated });
        emoji_ids.insert(id.to_owned());
        if animated {
            animated_emoji.insert(id.to_owned());
        }
    }
    if unavailable_emoji > 0 {
        not_mapped_list.push(not_mapped(format!("{unavailable_emoji} unavailable emoji"), "Locked by Discord (boost level); the image cannot be fetched"));
    }

    // ── Stickers (server stickers): PNG / APNG / GIF come over; Lottie cannot ──
    let mut stickers: Vec<SnapshotSticker> = Vec::new();
    let mut sticker_files: BTreeMap<String, StickerFile> = BTreeMap::new();
    let mut sticker_names: HashSet<String> = HashSet::new();
    let (mut lottie, mut locked_stickers) = (0, 0);
    let sticker_rows: &[Value] = match &people.stickers {
        StickerList::List(l) => l,
        _ => &[],
    };
    for st in sticker_rows {
        let Some(id) = st.get("id").and_then(Value::as_str).filter(|i| is_snowflake_str(i)) else { continue };
        if sticker_files.contains_key(id) {
            continue;
        }
        let format = num(st.get("format_type"));
        if format == Some(3.0) {
            lottie += 1;
            continue;
        }
        if !matches!(format, Some(f) if f == 1.0 || f == 2.0 || f == 4.0) {
            continue;
        }
        if st.get("available") == Some(&Value::Bool(false)) {
            locked_stickers += 1;
            continue;
        }
        let base = sticker_name_of(st.get("name"));
        let mut name = base.clone();
        let mut n = 2;
        while sticker_names.contains(&name) {
            let keep = 32usize.saturating_sub(n.to_string().len() + 1);
            name = format!("{}_{n}", base.chars().take(keep).collect::<String>());
            n += 1;
        }
        sticker_names.insert(name.clone());
        let description = str_opt(st.get("description").and_then(|d| d.as_str().map(|t| Value::String(t.trim().to_owned()))).as_ref(), 100).filter(|d| !d.is_empty());
        let animated = format != Some(1.0);
        stickers.push(SnapshotSticker { id: id.to_owned(), name, description, tags: sticker_tags_of(st.get("tags")), animated });
        sticker_files.insert(id.to_owned(), if format == Some(4.0) { StickerFile::Gif } else { StickerFile::Png });
    }
    if lottie > 0 {
        not_mapped_list.push(not_mapped(format!("Stickers ({lottie} Lottie)"), "Moving vector (Lottie) stickers cannot be turned into a picture; the other stickers come over"));
    }
    if locked_stickers > 0 {
        not_mapped_list.push(not_mapped(
            format!("{locked_stickers} unavailable sticker{}", if locked_stickers == 1 { "" } else { "s" }),
            "Locked by Discord (boost level); the image cannot be fetched",
        ));
    }
    if matches!(people.stickers, StickerList::Unreadable) {
        not_mapped_list.push(not_mapped("Stickers", "The bot could not read the server's stickers"));
    }

    // ── People: roles, member overwrites, nicknames, bans ────────────────
    let mut members: Vec<SnapshotMember> = Vec::new();
    let mut seen_member: HashSet<String> = HashSet::new();
    let mut timeouts = 0;
    for m in &people.members {
        let Some(id) = m.get("user").and_then(|u| u.get("id")).and_then(Value::as_str).filter(|i| is_snowflake_str(i)) else { continue };
        if bot_ids.contains(id) || seen_member.contains(id) {
            continue;
        }
        seen_member.insert(id.to_owned());
        let mut roles: Vec<i64> = Vec::new();
        for r in arr(m.get("roles")) {
            if let Some(n) = r.as_str().and_then(|r| role_id.get(r)).copied().filter(|n| *n > 0) {
                roles.push(n);
            }
        }
        let nick: String = m.get("nick").and_then(Value::as_str).map(|n| n.trim().chars().take(32).collect()).unwrap_or_default();
        let joined = joined_day(m.get("joined_at"), now);
        if m.get("communication_disabled_until").and_then(Value::as_str).and_then(parse_iso_ms).is_some_and(|t| t > now) {
            timeouts += 1;
        }
        // Everyone with a join day comes over (their "Member since"); without one, only people with a role,
        // a nickname or a member overwrite.
        if roles.is_empty() && nick.is_empty() && !member_id.contains_key(id) && joined.is_none() {
            continue;
        }
        if !member_id.contains_key(id) {
            member_seq += 1;
            member_id.insert(id.to_owned(), member_seq);
            member_order.push(id.to_owned());
        }
        let mut unique: Vec<i64> = Vec::new();
        for r in roles {
            if !unique.contains(&r) {
                unique.push(r);
            }
        }
        members.push(SnapshotMember { id: id.to_owned(), ref_: member_id[id], roles: unique, nick: (!nick.is_empty()).then_some(nick), joined_at: joined });
    }
    // Overwrite targets who are no longer members on Discord still get theirs.
    let member_overwrite_ids: HashSet<&String> = member_overwrite_targets.iter().collect();
    for id in &member_order {
        if !seen_member.contains(id) {
            seen_member.insert(id.clone());
            members.push(SnapshotMember { id: id.clone(), ref_: member_id[id], roles: Vec::new(), nick: None, joined_at: None });
        }
    }
    if members.len() > MAX_IMPORT_MEMBERS {
        // Over the cap: people with a role, nickname or member overwrite are kept first (what they get is
        // permissions); "member since"-only people fill what is left, oldest members first.
        let weight = |x: &SnapshotMember| if !x.roles.is_empty() || x.nick.is_some() || member_overwrite_ids.contains(&x.id) { 0 } else { 1 };
        members.sort_by(|a, b| weight(a).cmp(&weight(b)).then_with(|| a.joined_at.as_deref().unwrap_or("9999").cmp(b.joined_at.as_deref().unwrap_or("9999"))));
        let dropped = members.len() - MAX_IMPORT_MEMBERS;
        let dropped_roles = members[MAX_IMPORT_MEMBERS..].iter().filter(|x| weight(x) == 0).count();
        not_mapped_list.push(if dropped_roles > 0 {
            not_mapped(
                format!("{} people's roles", thousands(dropped_roles)),
                format!("Over the {} people an import can carry roles for", thousands(MAX_IMPORT_MEMBERS)),
            )
        } else {
            not_mapped(
                format!("{} people's \u{201C}member since\u{201D} dates", thousands(dropped)),
                format!("Over the {} people an import can carry; the longest-standing members were kept", thousands(MAX_IMPORT_MEMBERS)),
            )
        });
        members.truncate(MAX_IMPORT_MEMBERS);
    }
    let mut bans: Vec<SnapshotBan> = Vec::new();
    let mut seen_ban: HashSet<String> = HashSet::new();
    for b in &people.bans {
        let Some(id) = b.get("user").and_then(|u| u.get("id")).and_then(Value::as_str).filter(|i| is_snowflake_str(i)) else { continue };
        if bot_ids.contains(id) || seen_ban.contains(id) {
            continue;
        }
        seen_ban.insert(id.to_owned());
        let reason: String = b.get("reason").and_then(Value::as_str).map(|r| r.trim().chars().take(500).collect()).unwrap_or_default();
        bans.push(SnapshotBan { id: id.to_owned(), reason: (!reason.is_empty()).then_some(reason) });
    }
    if bans.len() > MAX_IMPORT_BANS {
        not_mapped_list.push(not_mapped(format!("{} bans", bans.len() - MAX_IMPORT_BANS), format!("Over the {} bans an import can carry", thousands(MAX_IMPORT_BANS))));
        bans.truncate(MAX_IMPORT_BANS);
    }
    if people.bans_unavailable {
        not_mapped_list.push(not_mapped("Bans", "The bot cannot read the ban list (it needs Ban Members or Administrator)"));
    }
    if timeouts > 0 {
        not_mapped_list.push(not_mapped(format!("Timeouts ({timeouts})"), "They end on their own within 28 days; time someone out again here if needed"));
    }

    // ── What has no Cipherline counterpart (shown in the preview) ────────
    let features: HashSet<&str> = arr(guild.get("features")).iter().filter_map(Value::as_str).collect();
    let positive = |v: Option<&Value>| num(v).unwrap_or(0.0) > 0.0;
    if positive(guild.get("premium_subscription_count")) || positive(guild.get("premium_tier")) {
        not_mapped_list.push(not_mapped("Server boosts and boost tier", "Cipherline has no boosting"));
    }
    not_mapped_list.push(not_mapped("Integrations, bots and webhooks", "They run on Discord and have no Cipherline equivalent"));
    not_mapped_list.push(not_mapped("AutoMod rules", "Cipherline never scans messages (they are end-to-end encrypted)"));
    if features.contains("WELCOME_SCREEN_ENABLED") || features.contains("GUILD_ONBOARDING") || features.contains("COMMUNITY") {
        not_mapped_list.push(not_mapped("Welcome screen, onboarding and community settings", "Cipherline has no equivalent yet"));
    }
    if truthy(guild.get("vanity_url_code")) {
        not_mapped_list.push(not_mapped("Vanity invite URL", "Create a new Cipherline invite link instead"));
    }
    if truthy(guild.get("splash")) || truthy(guild.get("discovery_splash")) {
        not_mapped_list.push(not_mapped("Invite and discovery splash images", "Not supported"));
    }
    not_mapped_list.push(not_mapped("Scheduled events and soundboard", "Cipherline has no equivalent yet"));
    not_mapped_list.push(not_mapped("Threads", "Coming in a later import phase"));
    not_mapped_list.push(not_mapped(
        "Reactions, polls as live polls, voice messages",
        "Messages come over as text: reactions are dropped, polls become their results, voice messages a note",
    ));
    not_mapped_list.push(not_mapped(
        "Member accounts",
        "Nobody is copied: people join with an invite, and get their roles, nickname and channel permissions (or their ban) when they link the same Discord account",
    ));

    let categories = chan_sorted.iter().filter(|c| num(c.get("type")) == Some(TYPE_CATEGORY)).count();
    let hash_of = |v: Option<&Value>| v.and_then(Value::as_str).filter(|h| HASH_CHARS.is_match(h)).map(str::to_owned);
    let counts = SnapshotCounts { roles: roles_kept.len(), categories, channels: chan_sorted.len() - categories, emojis: emojis.len(), members: members.len(), bans: bans.len() };
    let channel_keys: BTreeMap<i64, String> = chan_sorted
        .iter()
        .filter(|c| num(c.get("type")).is_some_and(|ty| MESSAGE_TYPES.contains(&ty)))
        .map(|c| (chan_id[id_of(c).unwrap_or("")], channel_source_key(&guild_id, id_of(c).unwrap_or(""))))
        .collect();
    let snapshot = GuildSnapshot {
        guild: SnapshotGuild {
            id: guild_id,
            name: str_opt(guild.get("name"), 100).unwrap_or_else(|| "Imported server".into()),
            description: str_opt(guild.get("description"), 1000),
            has_icon: guild.get("icon").and_then(Value::as_str).is_some_and(|i| !i.is_empty()),
            has_banner: guild.get("banner").and_then(Value::as_str).is_some_and(|i| !i.is_empty()),
        },
        body: Value::Object(body),
        emojis,
        members,
        bans,
        role_icons: role_icons.keys().copied().collect(),
        stickers,
        channel_keys,
        counts,
        not_mapped: not_mapped_list,
    };
    let images = ImageRefs {
        icon_hash: hash_of(guild.get("icon")),
        banner_hash: hash_of(guild.get("banner")),
        emoji_ids,
        animated_emoji,
        channels: chan_sorted
            .iter()
            .map(|c| (chan_id[id_of(c).unwrap_or("")], ChannelRef { id: id_of(c).unwrap_or("").to_owned(), kind: c.get("type").cloned().unwrap_or(Value::Null), name: nullish_or(c.get("name"), json!("channel")).as_str().unwrap_or("channel").to_owned() }))
            .collect(),
        role_names: raw_roles.iter().filter(|r| is_snowflake(r.get("id"))).filter_map(|r| Some((id_of(r)?.to_owned(), r.get("name")?.as_str()?.to_owned()))).collect(),
        channel_names: chan_sorted.iter().map(|c| (id_of(c).unwrap_or("").to_owned(), nullish_or(c.get("name"), json!("channel")).as_str().unwrap_or("channel").to_owned())).collect(),
        role_nums,
        channel_nums,
        role_icons,
        stickers: sticker_files,
    };
    (snapshot, images)
}

/// The member list, 1,000 per request (`after` = the last user id). Needs the bot's privileged Server Members
/// Intent: without it Discord answers 403 (50001 Missing Access), turned into the clear `members_intent` error.
pub fn fetch_guild_members(client: &mut DiscordClient, guild_id: &str, cancel: &Cancel) -> ApiResult<Vec<Value>> {
    let mut all: Vec<Value> = Vec::new();
    let mut after = "0".to_owned();
    for _ in 0..MEMBER_PAGES {
        let rows = match client.get_json(&format!("/guilds/{guild_id}/members?limit=1000&after={after}"), cancel) {
            Ok(v) => v,
            Err(e) if e.kind == ErrorKind::Forbidden => {
                let mut m = DiscordApiError::new(ErrorKind::MembersIntent, "Server Members Intent is off.");
                m.status = Some(403);
                m.discord_code = e.discord_code;
                return Err(m);
            }
            Err(e) => return Err(e),
        };
        let Value::Array(rows) = rows else { return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "Discord sent something we could not read.")) };
        let n = rows.len();
        let last = rows.last().and_then(|r| r.get("user")).and_then(|u| u.get("id")).and_then(Value::as_str).filter(|i| is_snowflake_str(i)).map(str::to_owned);
        all.extend(rows);
        if n < 1000 {
            break;
        }
        match last {
            Some(l) => after = l,
            None => break,
        }
    }
    Ok(all)
}

/// The ban list (1,000 per request). Needs Ban Members: `None` when the bot may not read it.
pub fn fetch_guild_bans(client: &mut DiscordClient, guild_id: &str, cancel: &Cancel) -> ApiResult<Option<Vec<Value>>> {
    let mut all: Vec<Value> = Vec::new();
    let mut after = "0".to_owned();
    for _ in 0..BAN_PAGES {
        let rows = match client.get_json(&format!("/guilds/{guild_id}/bans?limit=1000&after={after}"), cancel) {
            Ok(v) => v,
            Err(e) if e.kind == ErrorKind::Forbidden => return Ok(None),
            Err(e) => return Err(e),
        };
        let Value::Array(rows) = rows else { return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "Discord sent something we could not read.")) };
        let n = rows.len();
        let last = rows.last().and_then(|r| r.get("user")).and_then(|u| u.get("id")).and_then(Value::as_str).filter(|i| is_snowflake_str(i)).map(str::to_owned);
        all.extend(rows);
        if n < 1000 {
            break;
        }
        match last {
            Some(l) => after = l,
            None => break,
        }
    }
    Ok(Some(all))
}

/// The guild's stickers (`GET /guilds/:id/stickers`). `None` when the bot may not read them (the import goes on).
pub fn fetch_guild_stickers(client: &mut DiscordClient, guild_id: &str, cancel: &Cancel) -> ApiResult<Option<Vec<Value>>> {
    match client.get_json(&format!("/guilds/{guild_id}/stickers"), cancel) {
        Ok(Value::Array(rows)) => Ok(Some(rows.into_iter().take(500).collect())),
        Ok(_) => Ok(None),
        Err(e) if matches!(e.kind, ErrorKind::Forbidden | ErrorKind::NotFound) => Ok(None),
        Err(e) => Err(e),
    }
}

/// Read the guild: guild (roles + emojis), channels, members, bans, stickers.
pub fn fetch_guild_snapshot(client: &mut DiscordClient, guild_id: &str, cancel: &Cancel) -> ApiResult<(GuildSnapshot, ImageRefs)> {
    let unreadable = || DiscordApiError::new(ErrorKind::InvalidResponse, "Discord sent something we could not read.");
    if !is_snowflake_str(guild_id) {
        return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "Bad server id."));
    }
    let guild = client.get_json(&format!("/guilds/{guild_id}"), cancel)?;
    if !guild.is_object() || id_of(&guild) != Some(guild_id) || !guild.get("name").is_some_and(Value::is_string) {
        return Err(unreadable());
    }
    let channels = client.get_json(&format!("/guilds/{guild_id}/channels"), cancel)?;
    if !channels.is_array() {
        return Err(unreadable());
    }
    let members = fetch_guild_members(client, guild_id, cancel)?;
    let bans = fetch_guild_bans(client, guild_id, cancel)?;
    let stickers = fetch_guild_stickers(client, guild_id, cancel)?;
    let people = People {
        members,
        bans_unavailable: bans.is_none(),
        bans: bans.unwrap_or_default(),
        stickers: stickers.map_or(StickerList::Unreadable, StickerList::List),
    };
    Ok(build_snapshot(&guild, &channels, &people))
}

// ── Images ───────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub enum ImageRequest {
    Icon,
    Banner,
    Emoji { emoji_id: String },
    RoleIcon { role: i64 },
    Sticker { sticker_id: String },
}

#[derive(Debug, Clone)]
pub struct FetchedImage {
    pub mime: String,
    pub bytes: Vec<u8>,
    pub note: Option<String>,
}

const IMG_MIMES: [&str; 4] = ["image/png", "image/jpeg", "image/webp", "image/gif"];
pub const EMOJI_FETCH_MAX_BYTES: u64 = 1024 * 1024;
pub const GUILD_IMAGE_MAX_BYTES: u64 = 8 * 1024 * 1024;
/// Raw sticker bytes accepted (Cipherline's own upload cap for stickers).
pub const STICKER_FETCH_MAX_BYTES: u64 = 5 * 1024 * 1024;

/// Fetch one image from Discord's CDN for a guild already read. The path is built here from remembered
/// hashes/ids, never from renderer text, so the renderer can only ask "the icon / the banner / emoji N of this
/// guild". Icons and banners are requested as PNG (the CDN serves a still frame for an animated one). An
/// animated emoji is fetched as a GIF; when that is over the byte cap the still PNG is used instead and the
/// note says so.
pub fn fetch_guild_image(client: &mut DiscordClient, guild_id: &str, refs: &ImageRefs, req: &ImageRequest, cancel: &Cancel) -> ApiResult<FetchedImage> {
    let ok = |r: (Vec<u8>, String), note: Option<&str>| -> ApiResult<FetchedImage> {
        if !IMG_MIMES.contains(&r.1.as_str()) {
            return Err(DiscordApiError::new(ErrorKind::InvalidResponse, "Discord sent an unexpected file type."));
        }
        Ok(FetchedImage { mime: r.1, bytes: r.0, note: note.map(str::to_owned) })
    };
    let not_found = |m: &str| DiscordApiError::new(ErrorKind::NotFound, m);
    match req {
        ImageRequest::Icon | ImageRequest::Banner => {
            let icon = matches!(req, ImageRequest::Icon);
            let hash = if icon { &refs.icon_hash } else { &refs.banner_hash };
            let Some(hash) = hash else { return Err(not_found("This server has no such image.")) };
            let (dir, size) = if icon { ("icons", 512) } else { ("banners", 1024) };
            ok(client.get_cdn(&format!("/{dir}/{guild_id}/{hash}.png?size={size}"), GUILD_IMAGE_MAX_BYTES, cancel)?, None)
        }
        ImageRequest::Sticker { sticker_id } => {
            // A guild sticker: media.discordapp.net/stickers/<id>.png (PNG and APNG) or .gif (Discord serves GIF
            // stickers only there), through the strict media path, only for a sticker THIS guild's read kept.
            let Some(file) = refs.stickers.get(sticker_id) else { return Err(not_found("Unknown sticker.")) };
            ok(client.get_media(&format!("https://media.discordapp.net/stickers/{sticker_id}.{}", file.ext()), STICKER_FETCH_MAX_BYTES, cancel)?, None)
        }
        ImageRequest::RoleIcon { role } => {
            // A role's icon picture: CDN role-icons/<role id>/<hash>.png (a still PNG even for an animated one),
            // from what THIS guild's read remembered.
            let Some((id, hash)) = refs.role_icons.get(role) else { return Err(not_found("This role has no icon picture.")) };
            ok(client.get_cdn(&format!("/role-icons/{id}/{hash}.png?size=128"), EMOJI_FETCH_MAX_BYTES, cancel)?, None)
        }
        ImageRequest::Emoji { emoji_id } => {
            if !refs.emoji_ids.contains(emoji_id) {
                return Err(not_found("Unknown emoji."));
            }
            if refs.animated_emoji.contains(emoji_id) {
                return match client.get_cdn(&format!("/emojis/{emoji_id}.gif?size=128"), EMOJI_FETCH_MAX_BYTES, cancel) {
                    Ok(r) => ok(r, None),
                    Err(e) if e.kind == ErrorKind::InvalidResponse => ok(client.get_cdn(&format!("/emojis/{emoji_id}.png?size=128"), EMOJI_FETCH_MAX_BYTES, cancel)?, Some("animation dropped (too large)")),
                    Err(e) => Err(e),
                };
            }
            ok(client.get_cdn(&format!("/emojis/{emoji_id}.png?size=128"), EMOJI_FETCH_MAX_BYTES, cancel)?, None)
        }
    }
}
