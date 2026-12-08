//! Rule-set document types. The TypeScript mirror lives in `packages/shared/moderation/rules.ts`.
//!
//! Forward compatibility rule: everything that a newer author could extend (rule `kind`, `params`, `conditions`,
//! `actions`, unknown fields) is kept as raw JSON so an OLD engine can still verify the signature over the exact bytes
//! and then decide, per rule, whether it understands it (decision 14: fail closed per channel).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

pub const SCHEMA: &str = "cipherline.ruleset/v1";
/// Engine generation. A rule set whose `min_engine` is higher still verifies; the engine then fails closed per rule.
pub const ENGINE_LEVEL: u32 = 2;

/// Domain separation prefixes (NUL terminated) for the signature and for the chain hash.
pub const SIGN_DOMAIN: &[u8] = b"cipherline.ruleset.sig.v1\0";
pub const HASH_DOMAIN: &[u8] = b"cipherline.ruleset.hash.v1\0";
pub const LIST_HASH_DOMAIN: &[u8] = b"cipherline.ruleset.list.v1\0";

/// M3: caps enforced at compile time on every client, whatever the server validated.
pub mod limits {
    pub const MAX_DOC_BYTES: usize = 1024 * 1024;
    pub const MAX_RULES: usize = 50;
    pub const MAX_LISTS: usize = 10;
    pub const MAX_LIST_ENTRIES: usize = 1000;
    pub const MAX_ENTRY_CHARS: usize = 60;
    pub const MAX_REGEXES: usize = 20;
    pub const MAX_REGEX_CHARS: usize = 256;
    /// Compiled-program limit per regex (regex crate `size_limit`).
    pub const REGEX_SIZE_LIMIT: usize = 1 << 20;
    pub const MAX_EXPLANATION_CHARS: usize = 200;
    pub const MAX_REPLY_CHARS: usize = 500;
    pub const MAX_ID_CHARS: usize = 128;
    /// Longest text evaluated in one piece; longer messages are evaluated as head + tail windows, flagged `truncated`,
    /// and a receiver/verifier raises an alert for them (an unscanned middle must never be a free pass).
    pub const MAX_EVAL_CHARS: usize = 100_000;
    /// Candidate word-list matches examined per evaluation; beyond it the message counts as a hit (`scan_budget`).
    pub const MAX_RAW_MATCHES: usize = 200_000;
    pub const MAX_ATTACHMENTS: usize = 64;
    pub const MAX_RECENT: usize = 256;
    pub const MAX_MENTIONS: usize = 2000;
    pub const MAX_SPANS_PER_HIT: usize = 8;
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct SignerRef {
    pub user_id: String,
    pub device_id: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ClientPartRef {
    pub channel_id: String,
    pub message_id: String,
    pub epoch: u64,
    /// sha256 (hex) of the canonical `lists` object stored in the policy channel message.
    pub hash: String,
}

/// The signed document, WITHOUT `sig_b64` (which is stripped before typed parsing).
#[derive(Debug, Clone, Deserialize)]
pub struct RuleSetBody {
    pub schema: String,
    pub server_id: String,
    pub version: u64,
    #[serde(default)]
    pub prev_hash: Option<String>,
    #[serde(default)]
    pub min_engine: u32,
    pub signer: SignerRef,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub rules: Vec<Rule>,
    #[serde(default)]
    pub lists: Vec<ListDecl>,
    #[serde(default)]
    pub client_part: Option<ClientPartRef>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ListDecl {
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// "keywords" | "domains" | "regex"
    pub kind: String,
    /// "inline" (entries in this document) | "client_part" (decrypted from the policy channel) | "preset" (shipped list)
    pub source: String,
    #[serde(default)]
    pub entries: Option<Vec<String>>,
    /// sha256 hex of canonical(entries array); REQUIRED for non-inline sources and verified against the supplied list.
    #[serde(default)]
    pub content_hash: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Scope {
    /// "all" | "include" | "exclude"
    #[serde(default = "scope_all")]
    pub channels: String,
    #[serde(default)]
    pub channel_ids: Vec<String>,
}
fn scope_all() -> String {
    "all".into()
}
impl Default for Scope {
    fn default() -> Self {
        Scope { channels: "all".into(), channel_ids: vec![] }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct Rule {
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// "protect" (needs MANAGE_SAFETY) | "automation" (needs MANAGE_AUTOMATIONS). Anything else needs both.
    #[serde(default = "cat_protect")]
    pub category: String,
    pub kind: String,
    /// Capability tag the rule needs, `<tag>@<level>`, e.g. `kw@1`. Empty = the kind's level-1 tag.
    #[serde(default)]
    pub requires: String,
    /// "on" | "test"
    #[serde(default = "mode_on")]
    pub mode: String,
    #[serde(default)]
    pub params: Value,
    #[serde(default)]
    pub scope: Scope,
    #[serde(default)]
    pub exempt_roles: Vec<String>,
    #[serde(default)]
    pub conditions: Vec<Value>,
    /// Subset of "pre_send" | "on_receipt" | "verifier". Empty = the kind's default.
    #[serde(default)]
    pub applies: Vec<String>,
    #[serde(default)]
    pub actions: Vec<Value>,
    /// Author-written plain-language note shown to members (<= 200 chars, E2EE in the client half in production).
    #[serde(default)]
    pub explanation: Option<String>,
}
fn cat_protect() -> String {
    "protect".into()
}
fn mode_on() -> String {
    "on".into()
}

// ------------------------------------------------------------------------------------------------------------------
// Evaluation input / output
// ------------------------------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EvalMode {
    /// The sender's composer, before the message is encrypted and sent.
    PreSend,
    /// A receiving client, after decrypt.
    OnReceipt,
    /// An opted-in moderator device re-running the rule to authorise server actions.
    Verifier,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Author {
    #[serde(default)]
    pub user_id: String,
    #[serde(default)]
    pub roles: Vec<String>,
    #[serde(default)]
    pub account_created_at: Option<i64>,
    #[serde(default)]
    pub member_joined_at: Option<i64>,
    #[serde(default)]
    pub verified: Option<bool>,
    #[serde(default)]
    pub has_avatar: Option<bool>,
    #[serde(default)]
    pub is_owner: bool,
    #[serde(default)]
    pub is_admin: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RecentEntry {
    pub author_id: String,
    pub fingerprint: String,
    pub at: i64,
    /// How many unique people / roles (+ @everyone) the message mentioned. Only the `mentions` rule's window reads it; absent = 0.
    #[serde(default)]
    pub mentions: u32,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Context {
    #[serde(default)]
    pub channel_id: String,
    /// Unix seconds. The engine never reads a clock (WASM has none): the caller supplies it.
    #[serde(default)]
    pub now: i64,
    #[serde(default)]
    pub author: Author,
    /// Recent messages the caller remembers for this channel (duplicate detection). At most 256 are read.
    #[serde(default)]
    pub recent: Vec<RecentEntry>,
    /// Owner opted in to content-triggered kick/ban (decision 5). Default false.
    #[serde(default)]
    pub allow_content_kick_ban: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Mentions {
    #[serde(default)]
    pub user_ids: Vec<String>,
    #[serde(default)]
    pub role_ids: Vec<String>,
    #[serde(default)]
    pub everyone: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Attachment {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub mime: String,
    #[serde(default)]
    pub size: u64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Message {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub mentions: Mentions,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Allow,
    Block,
    Hide,
    Flag,
    /// Pre-send only: a rule that covers this channel needs a newer engine. The caller must not send.
    FailClosed,
}

#[derive(Debug, Clone, Serialize)]
pub struct Reason {
    pub rule_id: String,
    pub rule_name: String,
    pub kind: String,
    /// Engine-generated plain sentence (English). The UI may localise by `kind`.
    pub default_text: String,
    /// The author's own explanation, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub explanation: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Hit {
    pub rule_id: String,
    /// Non-sensitive code for what matched: never list contents.
    pub detail: String,
    /// UTF-16 [start, end) ranges in the ORIGINAL text, at most 8. Empty for whole-message rules.
    pub spans: Vec<(u32, u32)>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ActionOut {
    pub rule_id: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Value::is_null")]
    pub params: Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct Reply {
    pub rule_id: String,
    pub text: String,
    /// "everyone" (virtual reply every client renders under the message) | "only_you"
    pub visibility: String,
    pub cooldown_secs: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct FailClosedRule {
    pub rule_id: String,
    /// "unsupported_kind" | "unsupported_level" | "unsupported_condition" | "unsupported_action"
    pub reason: String,
    pub requires: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Skipped {
    pub rule_id: String,
    /// "needs_update" | "invalid" | "list_missing"
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Verdict {
    pub outcome: Outcome,
    /// Receivers / verifiers: a mod alert should be posted for this message.
    pub alert: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<Reason>,
    /// Rules in mode "on" that matched.
    pub hits: Vec<Hit>,
    /// Rules in mode "test" that matched (never change the outcome).
    pub test_hits: Vec<Hit>,
    /// Extra actions this mode is allowed to carry: PreSend -> `self_report`; Verifier -> server actions; Receipt -> none (M2).
    pub actions: Vec<ActionOut>,
    pub replies: Vec<Reply>,
    pub fail_closed: Vec<FailClosedRule>,
    pub skipped: Vec<Skipped>,
    /// 16-hex fingerprint of the folded text for the caller's duplicate window; absent for empty text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    /// The text exceeded MAX_EVAL_CHARS and only its head and tail were evaluated.
    pub truncated: bool,
    pub rule_set_version: u64,
}

/// Lists the caller already decrypted / loaded, keyed by `ListDecl.id`.
pub type Lists = HashMap<String, Vec<String>>;
