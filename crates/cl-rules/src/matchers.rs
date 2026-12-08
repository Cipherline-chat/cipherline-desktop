//! Compiled matchers: build from rule params (with the M3 limits) and run against a prepared message.
//! Every matcher is linear in the input length: Aho-Corasick for word lists, the `regex` crate (no backtracking) for
//! patterns, single passes for everything else.

use crate::links::{self, domain_matches};
use crate::normalize::{collapse_pattern, fold, fold_plain, is_word_char, Folded, Rewritten};
use crate::schema::*;
use aho_corasick::{AhoCorasick, MatchKind};
use regex::{Regex, RegexBuilder};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::cell::OnceCell;
use std::collections::HashSet;

pub enum BuildErr {
    /// This rule is unusable (bad params, wrong list kind, bad regex): skipped with `invalid`.
    Invalid(String),
    /// A declared list was not supplied or does not match its signed hash.
    ListMissing,
    /// A global cap (M3) is exceeded: the whole rule set is refused.
    Limit(String),
}

pub struct BuildCtx<'a> {
    pub decls: &'a [ListDecl],
    pub lists: &'a Lists,
    pub regex_count: usize,
}

impl<'a> BuildCtx<'a> {
    fn list(&self, id: &str, want_kind: &str) -> Result<Vec<String>, BuildErr> {
        let d = self.decls.iter().find(|d| d.id == id).ok_or_else(|| BuildErr::Invalid(format!("unknown list '{id}'")))?;
        if d.kind != want_kind {
            return Err(BuildErr::Invalid(format!("list '{id}' is {} not {want_kind}", d.kind)));
        }
        let entries: Vec<String> = match (&d.entries, d.source.as_str()) {
            (Some(e), "inline") => e.clone(),
            (_, "inline") => vec![],
            _ => self.lists.get(id).cloned().ok_or(BuildErr::ListMissing)?,
        };
        if d.source != "inline" || d.content_hash.is_some() {
            match &d.content_hash {
                Some(h) if *h == crate::verify::list_content_hash(&entries) => {}
                _ => return Err(BuildErr::ListMissing),
            }
        }
        if entries.len() > limits::MAX_LIST_ENTRIES {
            return Err(BuildErr::Limit(format!("list '{id}' has more than {} entries", limits::MAX_LIST_ENTRIES)));
        }
        Ok(entries)
    }
}

// ------------------------------------------------------------------------------------------------------------------
// Prepared input
// ------------------------------------------------------------------------------------------------------------------

pub struct Prepared<'a> {
    pub text: &'a str,
    pub truncated: bool,
    pub msg: &'a Message,
    pub ctx: &'a Context,
    plain: OnceCell<Folded>,
    leeted: OnceCell<Folded>,
    stretched: [OnceCell<Rewritten>; 2],
    spaced: [OnceCell<Rewritten>; 2],
    fp: OnceCell<Option<String>>,
}

impl<'a> Prepared<'a> {
    pub fn new(text: &'a str, truncated: bool, msg: &'a Message, ctx: &'a Context) -> Self {
        Prepared { text, truncated, msg, ctx, plain: OnceCell::new(), leeted: OnceCell::new(), stretched: [OnceCell::new(), OnceCell::new()], spaced: [OnceCell::new(), OnceCell::new()], fp: OnceCell::new() }
    }
    pub fn folded(&self, leet: bool) -> &Folded {
        if leet {
            self.leeted.get_or_init(|| fold(self.text, true))
        } else {
            self.plain.get_or_init(|| fold(self.text, false))
        }
    }
    /// The folded text with runs of one letter collapsed (norm "stretched").
    pub fn stretched(&self, leet: bool) -> &Rewritten {
        self.stretched[leet as usize].get_or_init(|| self.folded(leet).collapse_runs())
    }
    /// The folded text with chains of single letters joined, then runs collapsed (norm "spaced").
    pub fn spaced(&self, leet: bool) -> &Rewritten {
        self.spaced[leet as usize].get_or_init(|| self.folded(leet).join_spaced_and_collapse())
    }
    pub fn fingerprint(&self) -> Option<&str> {
        self.fp
            .get_or_init(|| {
                let f = &self.folded(false).s;
                if f.is_empty() {
                    None
                } else {
                    let d = Sha256::digest(f.as_bytes());
                    Some(crate::verify::hex(&d[..8]))
                }
            })
            .as_deref()
    }
}

pub struct HitData {
    pub detail: String,
    pub spans: Vec<(u32, u32)>,
}
fn hit(detail: &str) -> Option<HitData> {
    Some(HitData { detail: detail.into(), spans: vec![] })
}

// ------------------------------------------------------------------------------------------------------------------
// Matchers
// ------------------------------------------------------------------------------------------------------------------

pub struct Kw {
    ac: AhoCorasick,
    open: Vec<(bool, bool)>, // (left_open, right_open) per pattern
    leet: bool,
    /// Present only when the rule's params carry `allow_words` / `allow_lists` (Discord AutoMod's "allow list"): a listed word or phrase that,
    /// when it COVERS a keyword hit in the same message, cancels that hit ("class" allowed, so `*ass*` does not fire inside it). An older
    /// engine ignores the unknown fields and keeps blocking, which is the safe side for a filter. Applies to the plain (and leet) match only,
    /// not to the `norm` evasion forms.
    allow: Option<Allow>,
    /// Present only when the rule's params carry `norm` (engine generation 2): the same patterns with runs of one letter collapsed, so
    /// "sluuur" and "s l u r" are found. An older engine ignores the unknown `norm` field and applies plain matching, which is the point.
    evasion: Option<Evasion>,
}
struct Allow {
    ac: AhoCorasick,
    open: Vec<(bool, bool)>,
}
struct Evasion {
    stretch: bool,
    spaced: bool,
    ac: AhoCorasick,
    /// Per pattern: run length of each collapsed char in the ORIGINAL pattern (the text must have at least this many).
    need: Vec<Vec<u32>>,
    /// Per pattern: may it match as letters spaced apart? Only words of `SPACED_MIN_LETTERS` or more letters, one word.
    spaced_ok: Vec<bool>,
}
/// The spaced form only matches listed words of at least this many letters: shorter ones would hit ordinary text too often.
pub const SPACED_MIN_LETTERS: usize = 4;
pub struct Rx {
    res: Vec<Regex>,
    raw: bool,
}
pub struct Lk {
    deny_mode: bool,
    domains: HashSet<String>,
    block_invites: bool,
    allow_codes: HashSet<String>,
    block_idn: bool,
}
pub struct At {
    block_all: bool,
    deny_mime: Vec<String>,
    deny_ext: HashSet<String>,
    allow_ext: HashSet<String>,
    max_count: Option<u32>,
    max_bytes: Option<u64>,
}

pub enum Matcher {
    Keywords(Kw),
    Regex(Rx),
    Links(Lk),
    Mentions { max: u32, count_everyone: bool, window_secs: i64, window_max: u32 },
    Caps { max_permille: u32, min_letters: u32 },
    Emoji { max: u32 },
    Duplicate { count: u32, window_secs: i64, min_chars: u32 },
    Attachments(At),
    Length { max_chars: Option<u32>, min_chars: Option<u32>, max_lines: Option<u32>, max_blank_run: Option<u32> },
    AutoReply { inner: Box<Matcher>, text: String, visibility: String, cooldown_secs: u64 },
}

impl Matcher {
    pub fn reply(&self) -> Option<(&str, &str, u64)> {
        match self {
            Matcher::AutoReply { text, visibility, cooldown_secs, .. } => Some((text, visibility, *cooldown_secs)),
            _ => None,
        }
    }
}

fn parse<T: for<'de> Deserialize<'de>>(v: &Value) -> Result<T, BuildErr> {
    let v = if v.is_null() { Value::Object(Default::default()) } else { v.clone() };
    serde_json::from_value(v).map_err(|e| BuildErr::Invalid(e.to_string()))
}
fn d_true() -> bool {
    true
}

pub fn build(kind: &str, params: &Value, cx: &mut BuildCtx) -> Result<Matcher, BuildErr> {
    match kind {
        "keywords" => {
            #[derive(Deserialize)]
            struct P {
                #[serde(default)]
                lists: Vec<String>,
                #[serde(default)]
                words: Vec<String>,
                #[serde(default)]
                leet: bool,
                #[serde(default = "d_true")]
                whole_word: bool,
                /// Words / phrases (same `*` rules as `words`) that cancel a keyword hit they cover. Additive: an engine that does not know them ignores them.
                #[serde(default)]
                allow_words: Vec<String>,
                #[serde(default)]
                allow_lists: Vec<String>,
                /// Optional extra normalisation, honoured from engine generation 2: "stretch" (sluuur), "spaced" (s l u r). Unknown values are ignored.
                #[serde(default)]
                norm: Vec<Value>,
            }
            let p: P = parse(params)?;
            let mut entries = p.words.clone();
            for id in &p.lists {
                entries.extend(cx.list(id, "keywords")?);
            }
            let mut pats = Vec::new();
            let mut open = Vec::new();
            for e in entries {
                if e.chars().count() > limits::MAX_ENTRY_CHARS {
                    return Err(BuildErr::Limit(format!("keyword longer than {} characters", limits::MAX_ENTRY_CHARS)));
                }
                let t = e.trim();
                let (l, r) = (t.starts_with('*') || !p.whole_word, t.ends_with('*') || !p.whole_word);
                let core = t.trim_start_matches('*').trim_end_matches('*');
                if core.contains('*') {
                    return Err(BuildErr::Invalid("'*' is only allowed at the start or end of a word".into()));
                }
                let f = fold_plain(core, p.leet);
                if f.is_empty() {
                    continue;
                }
                pats.push(f);
                open.push((l, r));
            }
            let ac = AhoCorasick::builder()
                .match_kind(MatchKind::Standard)
                .build(&pats)
                .map_err(|e| BuildErr::Invalid(e.to_string()))?;
            let mut allow_entries = p.allow_words.clone();
            for id in &p.allow_lists {
                allow_entries.extend(cx.list(id, "keywords")?);
            }
            let mut allow_pats = Vec::new();
            let mut allow_open = Vec::new();
            for e in allow_entries {
                if e.chars().count() > limits::MAX_ENTRY_CHARS {
                    return Err(BuildErr::Limit(format!("allowed word longer than {} characters", limits::MAX_ENTRY_CHARS)));
                }
                let t = e.trim();
                // An allowed word is a whole word unless it carries `*` (Discord's own rule), independent of the rule's `whole_word`.
                let (l, r) = (t.starts_with('*'), t.ends_with('*'));
                let core = t.trim_start_matches('*').trim_end_matches('*');
                if core.contains('*') {
                    return Err(BuildErr::Invalid("'*' is only allowed at the start or end of a word".into()));
                }
                let f = fold_plain(core, p.leet);
                if f.is_empty() {
                    continue;
                }
                allow_pats.push(f);
                allow_open.push((l, r));
            }
            let allow = if allow_pats.is_empty() {
                None
            } else {
                Some(Allow {
                    ac: AhoCorasick::builder().match_kind(MatchKind::Standard).build(&allow_pats).map_err(|e| BuildErr::Invalid(e.to_string()))?,
                    open: allow_open,
                })
            };
            let (n_stretch, n_spaced) = (p.norm.iter().any(|x| x.as_str() == Some("stretch")), p.norm.iter().any(|x| x.as_str() == Some("spaced")));
            let evasion = if n_stretch || n_spaced {
                let mut cpats = Vec::with_capacity(pats.len());
                let mut need = Vec::with_capacity(pats.len());
                let mut spaced_ok = Vec::with_capacity(pats.len());
                for f in &pats {
                    let (c, n) = collapse_pattern(f);
                    spaced_ok.push(f.chars().count() >= SPACED_MIN_LETTERS && f.chars().all(|ch| ch.is_alphanumeric()));
                    cpats.push(c);
                    need.push(n);
                }
                let eac = AhoCorasick::builder()
                    .match_kind(MatchKind::Standard)
                    .build(&cpats)
                    .map_err(|e| BuildErr::Invalid(e.to_string()))?;
                Some(Evasion { stretch: n_stretch, spaced: n_spaced, ac: eac, need, spaced_ok })
            } else {
                None
            };
            Ok(Matcher::Keywords(Kw { ac, open, leet: p.leet, allow, evasion }))
        }
        "regex" => {
            #[derive(Deserialize)]
            struct P {
                #[serde(default)]
                patterns: Vec<String>,
                #[serde(default)]
                lists: Vec<String>,
                #[serde(default)]
                target: String,
            }
            let p: P = parse(params)?;
            let mut pats = p.patterns.clone();
            for id in &p.lists {
                pats.extend(cx.list(id, "regex")?);
            }
            let mut res = Vec::new();
            for pat in pats {
                cx.regex_count += 1;
                if cx.regex_count > limits::MAX_REGEXES {
                    return Err(BuildErr::Limit(format!("more than {} regexes", limits::MAX_REGEXES)));
                }
                if pat.chars().count() > limits::MAX_REGEX_CHARS {
                    return Err(BuildErr::Limit(format!("regex longer than {} characters", limits::MAX_REGEX_CHARS)));
                }
                let re = RegexBuilder::new(&pat)
                    .size_limit(limits::REGEX_SIZE_LIMIT)
                    .dfa_size_limit(limits::REGEX_SIZE_LIMIT * 2)
                    .nest_limit(48)
                    .build()
                    .map_err(|e| BuildErr::Invalid(format!("regex: {e}")))?;
                res.push(re);
            }
            if res.is_empty() {
                return Err(BuildErr::Invalid("no patterns".into()));
            }
            Ok(Matcher::Regex(Rx { res, raw: p.target == "raw" }))
        }
        "links" => {
            #[derive(Deserialize)]
            struct P {
                #[serde(default)]
                mode: String,
                #[serde(default)]
                domains: Vec<String>,
                #[serde(default)]
                lists: Vec<String>,
                #[serde(default)]
                block_invites: bool,
                #[serde(default)]
                allow_invite_codes: Vec<String>,
                #[serde(default)]
                block_idn: bool,
            }
            let p: P = parse(params)?;
            let deny_mode = match p.mode.as_str() {
                "" | "deny" => true,
                "allow" => false,
                other => return Err(BuildErr::Invalid(format!("unknown links mode '{other}'"))),
            };
            let mut ds = p.domains.clone();
            for id in &p.lists {
                ds.extend(cx.list(id, "domains")?);
            }
            let mut domains = HashSet::new();
            for d in ds {
                if d.chars().count() > limits::MAX_ENTRY_CHARS {
                    return Err(BuildErr::Limit("domain entry too long".into()));
                }
                let f = fold_plain(d.trim().trim_start_matches("*.").trim_start_matches("www."), false);
                if !f.is_empty() {
                    domains.insert(f);
                }
            }
            Ok(Matcher::Links(Lk {
                deny_mode,
                domains,
                block_invites: p.block_invites,
                allow_codes: p.allow_invite_codes.iter().map(|c| c.to_lowercase()).collect(),
                block_idn: p.block_idn,
            }))
        }
        "mentions" => {
            #[derive(Deserialize)]
            struct P {
                #[serde(default = "five")]
                max: u32,
                #[serde(default = "d_true")]
                count_everyone: bool,
                /// Mention flood across messages (Discord's "mention raid protection"): this author's mentions in the last `window_secs`
                /// seconds, from the caller's `recent[]` window plus this message, may not pass `window_max`. 0 = off. Additive: an engine
                /// that does not know these fields still enforces the per-message `max`.
                #[serde(default)]
                window_secs: u32,
                #[serde(default)]
                window_max: u32,
            }
            fn five() -> u32 {
                5
            }
            let p: P = parse(params)?;
            Ok(Matcher::Mentions { max: p.max, count_everyone: p.count_everyone, window_secs: p.window_secs as i64, window_max: p.window_max })
        }
        "caps" => {
            #[derive(Deserialize)]
            struct P {
                #[serde(default = "d700")]
                max_permille: u32,
                #[serde(default = "d12")]
                min_letters: u32,
            }
            fn d700() -> u32 {
                700
            }
            fn d12() -> u32 {
                12
            }
            let p: P = parse(params)?;
            if p.max_permille > 1000 {
                return Err(BuildErr::Invalid("max_permille must be 0..1000".into()));
            }
            Ok(Matcher::Caps { max_permille: p.max_permille, min_letters: p.min_letters })
        }
        "emoji" => {
            #[derive(Deserialize)]
            struct P {
                #[serde(default = "ten")]
                max: u32,
            }
            fn ten() -> u32 {
                10
            }
            let p: P = parse(params)?;
            Ok(Matcher::Emoji { max: p.max })
        }
        "duplicate" => {
            #[derive(Deserialize)]
            struct P {
                #[serde(default = "three")]
                count: u32,
                #[serde(default = "sixty")]
                window_secs: u32,
                #[serde(default = "four")]
                min_chars: u32,
            }
            fn three() -> u32 {
                3
            }
            fn sixty() -> u32 {
                60
            }
            fn four() -> u32 {
                4
            }
            let p: P = parse(params)?;
            if p.count < 2 {
                return Err(BuildErr::Invalid("duplicate count must be >= 2".into()));
            }
            Ok(Matcher::Duplicate { count: p.count, window_secs: p.window_secs as i64, min_chars: p.min_chars })
        }
        "attachments" => {
            #[derive(Deserialize)]
            struct P {
                #[serde(default)]
                block_all: bool,
                #[serde(default)]
                deny_mime: Vec<String>,
                #[serde(default)]
                deny_ext: Vec<String>,
                #[serde(default)]
                allow_ext: Vec<String>,
                #[serde(default)]
                max_count: Option<u32>,
                #[serde(default)]
                max_bytes: Option<u64>,
            }
            let p: P = parse(params)?;
            let norm = |v: &[String]| -> HashSet<String> {
                v.iter().map(|s| s.trim().trim_start_matches('.').to_lowercase()).filter(|s| !s.is_empty()).collect()
            };
            Ok(Matcher::Attachments(At {
                block_all: p.block_all,
                deny_mime: p.deny_mime.iter().map(|s| s.trim().to_lowercase()).collect(),
                deny_ext: norm(&p.deny_ext),
                allow_ext: norm(&p.allow_ext),
                max_count: p.max_count,
                max_bytes: p.max_bytes,
            }))
        }
        "length" => {
            #[derive(Deserialize)]
            struct P {
                #[serde(default)]
                max_chars: Option<u32>,
                #[serde(default)]
                min_chars: Option<u32>,
                #[serde(default)]
                max_lines: Option<u32>,
                #[serde(default)]
                max_consecutive_newlines: Option<u32>,
            }
            let p: P = parse(params)?;
            Ok(Matcher::Length { max_chars: p.max_chars, min_chars: p.min_chars, max_lines: p.max_lines, max_blank_run: p.max_consecutive_newlines })
        }
        "auto_reply" => {
            #[derive(Deserialize)]
            struct M {
                kind: String,
                #[serde(default)]
                params: Value,
            }
            #[derive(Deserialize)]
            struct R {
                text: String,
                #[serde(default)]
                visibility: String,
            }
            #[derive(Deserialize)]
            struct P {
                #[serde(rename = "match")]
                m: M,
                reply: R,
                #[serde(default)]
                cooldown_secs: u64,
            }
            let p: P = parse(params)?;
            if matches!(p.m.kind.as_str(), "auto_reply" | "duplicate") {
                return Err(BuildErr::Invalid(format!("auto_reply cannot match on '{}'", p.m.kind)));
            }
            if p.reply.text.chars().count() > limits::MAX_REPLY_CHARS || p.reply.text.trim().is_empty() {
                return Err(BuildErr::Invalid("reply text must be 1..500 characters".into()));
            }
            let visibility = match p.reply.visibility.as_str() {
                "" | "everyone" => "everyone",
                "only_you" => "only_you",
                other => return Err(BuildErr::Invalid(format!("unknown reply visibility '{other}'"))),
            };
            let inner = build(&p.m.kind, &p.m.params, cx)?;
            Ok(Matcher::AutoReply { inner: Box::new(inner), text: p.reply.text, visibility: visibility.into(), cooldown_secs: p.cooldown_secs })
        }
        other => Err(BuildErr::Invalid(format!("unknown kind '{other}'"))),
    }
}

// ------------------------------------------------------------------------------------------------------------------
// Running
// ------------------------------------------------------------------------------------------------------------------

fn utf16_offset(text: &str, byte: usize) -> u32 {
    text[..byte].encode_utf16().count() as u32
}

impl Matcher {
    pub fn run(&self, p: &Prepared) -> Option<HitData> {
        match self {
            Matcher::Keywords(k) => run_keywords(k, p),
            Matcher::Regex(r) => run_regex(r, p),
            Matcher::Links(l) => run_links(l, p),
            Matcher::Mentions { max, count_everyone, window_secs, window_max } => {
                let m = &p.msg.mentions;
                let mut set: HashSet<&str> = HashSet::new();
                for u in m.user_ids.iter().take(limits::MAX_MENTIONS) {
                    set.insert(u.as_str());
                }
                let mut n = set.len();
                let mut roles: HashSet<&str> = HashSet::new();
                for r in m.role_ids.iter().take(limits::MAX_MENTIONS) {
                    roles.insert(r.as_str());
                }
                n += roles.len();
                if *count_everyone && m.everyone {
                    n += 1;
                }
                if n as u64 > *max as u64 {
                    return hit("too_many_mentions");
                }
                if *window_max > 0 && n > 0 {
                    let earlier: u64 = p
                        .ctx
                        .recent
                        .iter()
                        .take(limits::MAX_RECENT)
                        .filter(|r| r.author_id == p.ctx.author.user_id && p.ctx.now - r.at <= *window_secs && p.ctx.now - r.at >= -5)
                        .map(|r| r.mentions as u64)
                        .sum();
                    if earlier + n as u64 > *window_max as u64 {
                        return hit("mention_flood");
                    }
                }
                None
            }
            Matcher::Caps { max_permille, min_letters } => {
                let (mut letters, mut upper) = (0u64, 0u64);
                for c in p.text.chars() {
                    if c.is_uppercase() {
                        letters += 1;
                        upper += 1;
                    } else if c.is_lowercase() {
                        letters += 1;
                    }
                }
                if letters >= *min_letters as u64 && letters > 0 && upper * 1000 > letters * (*max_permille as u64) {
                    hit("too_many_capitals")
                } else {
                    None
                }
            }
            Matcher::Emoji { max } => {
                if count_emoji(p.text) > *max as u64 {
                    hit("too_many_emoji")
                } else {
                    None
                }
            }
            Matcher::Duplicate { count, window_secs, min_chars } => {
                let fp = p.fingerprint()?;
                if (p.folded(false).s.chars().count() as u32) < *min_chars {
                    return None;
                }
                let seen = p
                    .ctx
                    .recent
                    .iter()
                    .take(limits::MAX_RECENT)
                    .filter(|r| r.author_id == p.ctx.author.user_id && r.fingerprint == fp && p.ctx.now - r.at <= *window_secs && p.ctx.now - r.at >= -5)
                    .count() as u64;
                if seen + 1 >= *count as u64 {
                    hit("repeated_message")
                } else {
                    None
                }
            }
            Matcher::Attachments(a) => run_attachments(a, p),
            Matcher::Length { max_chars, min_chars, max_lines, max_blank_run } => {
                let n = p.text.chars().count() as u64;
                if let Some(m) = max_chars {
                    if n > *m as u64 {
                        return hit("too_long");
                    }
                }
                if let Some(m) = min_chars {
                    if n < *m as u64 && !p.text.is_empty() {
                        return hit("too_short");
                    }
                }
                if let Some(m) = max_lines {
                    if p.text.bytes().filter(|b| *b == b'\n').count() as u64 + 1 > *m as u64 {
                        return hit("too_many_lines");
                    }
                }
                if let Some(m) = max_blank_run {
                    let (mut run, mut best) = (0u32, 0u32);
                    for c in p.text.chars() {
                        if c == '\n' {
                            run += 1;
                            best = best.max(run);
                        } else if c != '\r' && c != ' ' && c != '\t' {
                            run = 0;
                        }
                    }
                    if best > *m {
                        return hit("too_many_blank_lines");
                    }
                }
                None
            }
            Matcher::AutoReply { inner, .. } => inner.run(p),
        }
    }
}

fn run_keywords(k: &Kw, p: &Prepared) -> Option<HitData> {
    let f = p.folded(k.leet);
    let s = f.s.as_str();
    let mut spans: Vec<(u32, u32)> = Vec::new();
    let mut hit_any = false;
    // Byte ranges of allowed words in this text, found at most once and only when a keyword matched.
    let mut allowed: Option<Vec<(usize, usize)>> = None;
    for (seen, m) in k.ac.find_overlapping_iter(s).enumerate() {
        if seen >= limits::MAX_RAW_MATCHES {
            return Some(HitData { detail: "scan_budget".into(), spans: vec![] });
        }
        let (l_open, r_open) = k.open[m.pattern().as_usize()];
        if !l_open && s[..m.start()].chars().next_back().map_or(false, is_word_char) {
            continue;
        }
        if !r_open && s[m.end()..].chars().next().map_or(false, is_word_char) {
            continue;
        }
        if let Some(al) = &k.allow {
            let ranges = allowed.get_or_insert_with(|| allowed_ranges(al, s));
            if ranges.iter().any(|&(a, b)| a <= m.start() && m.end() <= b) {
                continue; // an allowed word covers this hit
            }
        }
        hit_any = true;
        if p.truncated {
            break; // offsets would point into the head/tail windows, not the original
        }
        let sp = f.source_span(m.start(), m.end());
        if !spans.contains(&sp) {
            spans.push(sp);
        }
        if spans.len() >= limits::MAX_SPANS_PER_HIT {
            break;
        }
    }
    // norm: the same list, seen through stretched letters ("sluuur") and letters spaced apart ("s l u r"). Either form of a
    // word counts, so a word with a real double letter still matches as written, and "ass" never matches a lone "s".
    if let Some(ev) = &k.evasion {
        for (rw, spaced) in [(p.stretched(k.leet), false), (p.spaced(k.leet), true)] {
            if (spaced && !ev.spaced) || (!spaced && !ev.stretch) {
                continue;
            }
            if p.truncated && hit_any {
                break;
            }
            match run_evasion(k, ev, rw, spaced, p.truncated, &mut spans) {
                Err(budget) => return Some(budget),
                Ok(h) => hit_any |= h,
            }
        }
    }
    if hit_any {
        Some(HitData { detail: "word_list".into(), spans })
    } else {
        None
    }
}

/// Where allowed words occur in the folded text (same boundary rule as keywords: whole word unless the entry carries `*`).
fn allowed_ranges(al: &Allow, s: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    for (seen, m) in al.ac.find_overlapping_iter(s).enumerate() {
        if seen >= limits::MAX_RAW_MATCHES {
            break;
        }
        let (l_open, r_open) = al.open[m.pattern().as_usize()];
        if !l_open && s[..m.start()].chars().next_back().map_or(false, is_word_char) {
            continue;
        }
        if !r_open && s[m.end()..].chars().next().map_or(false, is_word_char) {
            continue;
        }
        out.push((m.start(), m.end()));
    }
    out
}

/// Scan a rewritten text (runs collapsed, optionally chains joined) with the collapsed patterns, then verify each candidate:
/// every collapsed run in the text is at least as long as the pattern's run, and the word boundaries hold on the rewritten text.
fn run_evasion(k: &Kw, ev: &Evasion, rw: &Rewritten, spaced: bool, truncated: bool, spans: &mut Vec<(u32, u32)>) -> Result<bool, HitData> {
    let s = rw.f.s.as_str();
    let char_starts = rw.f.char_starts();
    let mut hit_any = false;
    for (seen, m) in ev.ac.find_overlapping_iter(s).enumerate() {
        if seen >= limits::MAX_RAW_MATCHES {
            return Err(HitData { detail: "scan_budget".into(), spans: vec![] });
        }
        let pi = m.pattern().as_usize();
        if spaced && !ev.spaced_ok[pi] {
            continue;
        }
        let (l_open, r_open) = k.open[pi];
        if !l_open && s[..m.start()].chars().next_back().map_or(false, is_word_char) {
            continue;
        }
        if !r_open && s[m.end()..].chars().next().map_or(false, is_word_char) {
            continue;
        }
        let first = match char_starts.binary_search(&(m.start() as u32)) {
            Ok(i) => i,
            Err(_) => continue,
        };
        let need = &ev.need[pi];
        let covered = &rw.counts[first..first + need.len()];
        if covered.iter().zip(need).any(|(have, want)| have < want) {
            continue;
        }
        if spaced && !rw.chain[first..first + need.len()].iter().any(|c| *c) {
            continue; // nothing was joined here: the plain scan already covers it
        }
        hit_any = true;
        if truncated {
            break;
        }
        let sp = rw.f.source_span(m.start(), m.end());
        if !spans.contains(&sp) {
            spans.push(sp);
        }
        if spans.len() >= limits::MAX_SPANS_PER_HIT {
            break;
        }
    }
    Ok(hit_any)
}

fn run_regex(r: &Rx, p: &Prepared) -> Option<HitData> {
    if r.raw {
        for re in &r.res {
            if let Some(m) = re.find(p.text) {
                let spans = if p.truncated { vec![] } else { vec![(utf16_offset(p.text, m.start()), utf16_offset(p.text, m.end()))] };
                return Some(HitData { detail: "pattern".into(), spans });
            }
        }
    } else {
        let f = p.folded(false);
        for re in &r.res {
            if let Some(m) = re.find(&f.s) {
                let spans = if p.truncated { vec![] } else { vec![f.source_span(m.start(), m.end())] };
                return Some(HitData { detail: "pattern".into(), spans });
            }
        }
    }
    None
}

fn run_links(l: &Lk, p: &Prepared) -> Option<HitData> {
    let f = p.folded(false);
    let mut first: Option<(&str, (usize, usize))> = None;
    let found = links::extract_links(&f.s);
    for k in &found {
        let in_set = domain_matches(&l.domains, &k.host);
        let reason: Option<&'static str> = if l.block_invites
            && links::invite_code(&k.host, &k.path).map_or(false, |c| !l.allow_codes.contains(&c))
        {
            Some("invite")
        } else if l.deny_mode && in_set {
            Some("denied_domain")
        } else if !l.deny_mode && !in_set {
            Some("link")
        } else {
            None
        };
        if let Some(r) = reason {
            first = first.or(Some((r, (k.start, k.end))));
            break;
        }
    }
    if first.is_none() && l.block_idn {
        if let Some(&(s, e)) = links::idn_links(&f.s).first() {
            first = Some(("idn_link", (s, e)));
        }
    }
    first.map(|(d, (s, e))| HitData {
        detail: d.into(),
        spans: if p.truncated { vec![] } else { vec![f.source_span(s, e)] },
    })
}

fn run_attachments(a: &At, p: &Prepared) -> Option<HitData> {
    let at = &p.msg.attachments;
    if at.is_empty() {
        return None;
    }
    if a.block_all {
        return hit("attachment");
    }
    if let Some(m) = a.max_count {
        if at.len() as u64 > m as u64 {
            return hit("too_many_attachments");
        }
    }
    for x in at.iter().take(limits::MAX_ATTACHMENTS) {
        let mime = x.mime.to_lowercase();
        let ext = x.name.rsplit_once('.').map(|(_, e)| e.to_lowercase()).unwrap_or_default();
        if let Some(m) = a.max_bytes {
            if x.size > m {
                return hit("attachment_too_big");
            }
        }
        if a.deny_mime.iter().any(|d| match d.strip_suffix("/*") {
            Some(prefix) => mime.starts_with(&format!("{prefix}/")),
            None => *d == mime,
        }) {
            return hit("attachment_type");
        }
        if a.deny_ext.contains(&ext) {
            return hit("attachment_type");
        }
        if !a.allow_ext.is_empty() && !a.allow_ext.contains(&ext) {
            return hit("attachment_type");
        }
    }
    None
}

fn emoji_re() -> &'static Regex {
    static RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[\p{Extended_Pictographic}\p{Regional_Indicator}]|:[a-zA-Z0-9_]{2,32}:").expect("emoji regex"))
}

/// Emoji count: pictographs (a ZWJ sequence counts once), regional-indicator PAIRS (a flag counts once), and `:custom:` tokens.
pub fn count_emoji(text: &str) -> u64 {
    let (mut n, mut ri) = (0u64, 0u64);
    let mut prev_end = usize::MAX;
    let mut prev_was_zwj_joined = false;
    for m in emoji_re().find_iter(text) {
        let s = m.as_str();
        let c = s.chars().next().unwrap();
        if ('\u{1F1E6}'..='\u{1F1FF}').contains(&c) {
            ri += 1;
            continue;
        }
        // joined to the previous pictograph by a ZWJ (and optional variation selector)?
        let joined = prev_end != usize::MAX && {
            let gap = &text[prev_end..m.start()];
            !gap.is_empty() && gap.chars().all(|g| g == '\u{200D}' || g == '\u{FE0F}') && gap.contains('\u{200D}')
        };
        let _ = prev_was_zwj_joined;
        prev_was_zwj_joined = joined;
        if !joined {
            n += 1;
        }
        prev_end = m.end();
    }
    n + ri.div_ceil(2)
}
