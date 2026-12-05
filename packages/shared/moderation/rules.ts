/**
 * The Cipherline rule-engine contract (moderation plan sections 5-6, Phase 3a).
 *
 * Mirrors `crates/cl-rules/src/schema.rs` field for field. The engine itself is the Rust crate `cl-rules` (WebAssembly on
 * desktop, native on phones); these are only the TYPES and constants every client and the API share. Spec:
 * `docs/plans/mod-phase3-engine.md`. Shared test vectors: `packages/shared/moderation/vectors/*.json`.
 *
 * Wire rules that matter to anyone producing a rule set:
 *  - all numbers are INTEGERS with |n| <= 2^53 - 1 (ratios are permille): the document is signed over canonical JSON and
 *    floats are refused;
 *  - everything an newer author might extend (`kind`, `params`, `conditions`, `actions`, unknown fields) is kept as-is, and
 *    an older engine fails closed per rule it does not understand (plan decision 14).
 */

export const RULES_SCHEMA = 'cipherline.ruleset/v1' as const;
/** Engine generation implemented by the bundled `cl-rules`. A rule set's `min_engine` above this is still verified, then fails closed per rule. */
export const RULES_ENGINE_LEVEL = 2;

/**
 * Optional normalisation of a keyword rule, `params.norm`: "stretch" also sees stretched letters ("sluuur"), "spaced" also sees letters spaced apart
 * ("s l u r", listed words of 4+ letters only). It is an ADDITIVE param on an ordinary level-1 `kw` rule, deliberately NOT a capability tag: an engine
 * that does not know it ignores the field and applies plain keyword matching, so an older app (the phones, an old desktop) keeps chatting and only
 * misses the extra tricks. The rule needs no higher engine level, so `min_engine` does not rise and no 412 "update" wall is caused by it.
 */
export const KEYWORD_NORM = ['stretch', 'spaced'] as const;

/** The `@level` of a rule's capability tag; a rule with no tag is level 1. */
export function ruleTagLevel(r: { requires?: string }): number {
    const m = typeof r.requires === 'string' ? /@(\d{1,3})$/.exec(r.requires) : null;
    return m ? Number(m[1]) : 1;
}

/** The `min_engine` a rule set needs: the highest level any of its rules declares (1 when none declares more). */
export function minEngineFor(rules: ReadonlyArray<{ requires?: string }>): number {
    return rules.reduce((n, r) => Math.max(n, ruleTagLevel(r)), 1);
}

/** M3 limits, enforced at compile time on every client regardless of what the server validated. */
export const RULES_LIMITS = {
    maxDocBytes: 1024 * 1024,
    maxRules: 50,
    maxLists: 10,
    maxListEntries: 1000,
    maxEntryChars: 60,
    maxRegexes: 20,
    maxRegexChars: 256,
    maxExplanationChars: 200,
    maxReplyChars: 500,
    maxIdChars: 128,
    /** Longer messages are evaluated as head + tail windows and flagged `truncated`. */
    maxEvalChars: 100_000,
} as const;

/** Rule kinds this engine generation knows, with the capability tag each needs (`<tag>@<level>`). */
export const RULE_KIND_TAGS = {
    keywords: 'kw',
    regex: 'regex',
    links: 'link',
    mentions: 'mention',
    caps: 'caps',
    emoji: 'emoji',
    duplicate: 'dup',
    attachments: 'attach',
    length: 'len',
    auto_reply: 'reply',
} as const;
export type RuleKind = keyof typeof RULE_KIND_TAGS;

/** Actions a device may carry out itself. */
export type RuleDeviceActionType = 'block' | 'hide' | 'flag' | 'log';
/** Actions only the SERVER executes, on a moderator-device verifier's authority (plan 5.3). Never on receivers (M2). */
export type RuleServerActionType = 'timeout' | 'warn' | 'delete' | 'kick' | 'ban' | 'add_role' | 'remove_role';

export interface RuleActionDef {
    type: RuleDeviceActionType | RuleServerActionType | (string & {});
    [param: string]: unknown;
}

export type RuleConditionDef =
    | { type: 'has_role'; role_id: string; negate?: boolean }
    | { type: 'account_age'; op: 'lt' | 'gte'; secs: number; negate?: boolean }
    | { type: 'member_age'; op: 'lt' | 'gte'; secs: number; negate?: boolean }
    | { type: 'verified'; value: boolean; negate?: boolean }
    | { type: 'has_avatar'; value: boolean; negate?: boolean }
    | { type: string; [k: string]: unknown };

export interface RuleScope {
    channels: 'all' | 'include' | 'exclude';
    channel_ids?: string[];
}

export type RuleMode = 'on' | 'test';
export type RuleEvalMode = 'pre_send' | 'on_receipt' | 'verifier';

export interface RuleDef {
    id: string;
    name?: string;
    /** `protect` needs MANAGE_SAFETY to sign, `automation` needs MANAGE_AUTOMATIONS; anything else needs both. */
    category?: 'protect' | 'automation' | (string & {});
    kind: RuleKind | (string & {});
    /** `<tag>@<level>`; empty = the kind's level-1 tag. */
    requires?: string;
    mode?: RuleMode;
    params?: Record<string, unknown>;
    scope?: RuleScope;
    exempt_roles?: string[];
    conditions?: RuleConditionDef[];
    /** Empty = the kind's default (`auto_reply`: on_receipt only; everything else: all three). */
    applies?: RuleEvalMode[];
    /** Empty = alert-only (flag). */
    actions?: RuleActionDef[];
    /** Author-written plain-language note shown to members, at most 200 characters. */
    explanation?: string;
}

export interface RuleListDecl {
    id: string;
    name?: string;
    kind: 'keywords' | 'domains' | 'regex';
    /** `inline`: entries are in this document; `client_part`: decrypted from the policy channel; `preset`: a shipped list. */
    source: 'inline' | 'client_part' | 'preset';
    entries?: string[];
    /** sha256 hex of the canonical entries array (`ruleListHash`). REQUIRED for non-inline sources. */
    content_hash?: string;
}

export interface RuleClientPartRef {
    channel_id: string;
    message_id: string;
    epoch: number;
    /** sha256 hex of the canonical `lists` object of the encrypted client part. */
    hash: string;
}

/**
 * Media rules a server asks every member's client to follow (not rules the ENGINE runs). Lives beside `rules` as a plain
 * top-level field, deliberately NOT a rule `kind`: an engine that predates it still verifies the signature over the exact bytes and
 * simply never reads `media`, whereas an unknown rule kind would fail closed and stop the sender posting in the channels it covers.
 * Blur is a comfort filter; an older app ignoring it must never break chatting.
 *
 * `explicit_blur: 'required'`: every member's app blurs images that its on-device classifier finds explicit, in the covered channels,
 * whatever the member's own setting says. The member can still tap "Show". Nothing is ever reported back. Absent or `'off'`: no
 * server preference. `scope` is the same channel scope a rule has; absent = the whole server.
 */
export interface RuleSetMedia {
    explicit_blur?: 'off' | 'required';
    /**
     * What `explicit_blur: 'required'` does. Absent or 'blur' = blur with tap-to-show (everything before this field). 'block' = the sender's
     * app refuses an explicit image for the covered channels, and members' apps hide one that gets through with no Show. It is a SIBLING of
     * `explicit_blur` (which stays 'required'), so an app that predates it still reads 'required' and blurs: the safe direction.
     */
    explicit_action?: 'blur' | 'block';
    scope?: RuleScope;
    [future: string]: unknown;
}

export const EXPLICIT_BLUR_MODES = ['off', 'required'] as const;
export const EXPLICIT_ACTIONS = ['blur', 'block'] as const;

/**
 * The server's explicit-blur ask for ONE channel. Pure and total: a value it does not recognise (a newer author's), or a scope it cannot
 * read, reads as "no ask" (a comfort filter never guesses toward blurring). An unknown channel
 * (`null`: an image shown outside a channel, e.g. a pinned card) is covered only when the scope is the whole server or an exclude list.
 */
export function explicitBlurRequiredFor(media: unknown, channelId: string | null | undefined): boolean {
    if (!media || typeof media !== 'object' || Array.isArray(media)) return false;
    const m = media as RuleSetMedia;
    if (m.explicit_blur !== 'required') return false;
    const s = m.scope;
    if (s === undefined || s === null) return true;
    if (typeof s !== 'object' || Array.isArray(s)) return false;
    if (s.channels === 'all') return true;
    if (s.channels !== 'include' && s.channels !== 'exclude') return false;
    const ids = Array.isArray(s.channel_ids) ? s.channel_ids.filter((x): x is string => typeof x === 'string').map(x => x.toLowerCase()) : [];
    const listed = !!channelId && ids.includes(channelId.toLowerCase());
    return s.channels === 'include' ? listed : !listed;
}

/**
 * What the server asks for ONE channel: null (no ask), 'blur' (the ask, and also what any unknown `explicit_action` reads as: the milder
 * of the two, never a guess toward hiding) or 'block'.
 */
export function explicitActionFor(media: unknown, channelId: string | null | undefined): 'blur' | 'block' | null {
    if (!explicitBlurRequiredFor(media, channelId)) return null;
    return (media as RuleSetMedia).explicit_action === 'block' ? 'block' : 'blur';
}

export interface RuleSetBody {
    schema: typeof RULES_SCHEMA;
    server_id: string;
    /** +1 per saved change, never reused (a rollback is a NEW version with old content). */
    version: number;
    /** `contentHash` of the previous version; null for version 1. */
    prev_hash: string | null;
    /** Highest engine generation any device-run rule needs. */
    min_engine: number;
    signer: { user_id: string; device_id: string };
    /** Unix seconds. */
    created_at: number;
    rules: RuleDef[];
    lists: RuleListDecl[];
    client_part?: RuleClientPartRef;
    /** Media asks to every member's client (see `RuleSetMedia`). Optional and additive: older clients ignore it. */
    media?: RuleSetMedia;
    [unknown: string]: unknown;
}

/** The signed document: the body plus the author device's Ed25519 signature over `signingBytes(body)`. */
export interface RuleSetDocument extends RuleSetBody {
    sig_b64: string;
}

/**
 * The plaintext of the ONE encrypted message in the server's `policy` channel (plan 5.1): custom word / domain / regex
 * lists. Encrypted like any channel message (the channel's sender key at `epoch`, AES-256-GCM, signed by the editing
 * device). The manifest's `client_part.hash` is sha256 over the canonical JSON of `lists`; each list's `content_hash` binds its entries.
 */
export interface RuleClientPartPlaintext {
    schema: 'cipherline.ruleset.lists/v1';
    server_id: string;
    version: number;
    lists: Record<string, string[]>;
}

// ----- verification -----------------------------------------------------------------------------------------------

export interface RuleTrustedSigner {
    user_id: string;
    device_id: string;
    /** Ed25519 public key, base64 (32 bytes). */
    public_key_b64: string;
    can_manage_safety?: boolean;
    can_manage_automations?: boolean;
}

export interface RuleVerifyInput {
    expected_server_id: string;
    /** Devices of members who CURRENTLY hold the needed permission. The caller resolves this; the engine never decides who may sign. */
    signers: RuleTrustedSigner[];
    cached?: { version: number; hash: string } | null;
    /** `strict` (default): version must be cached+1 and prev_hash must equal cached.hash. */
    chain?: 'strict' | 'allow_forward_gap';
    /** Unix seconds; a document dated more than 5 minutes ahead is refused. */
    now?: number;
}

export type RulesErrorCode =
    | 'too_large' | 'malformed' | 'bad_schema' | 'wrong_server' | 'non_canonical' | 'future_dated' | 'unknown_signer'
    | 'bad_key' | 'bad_signature' | 'signer_lacks_permission' | 'rollback' | 'chain_broken'
    | 'limit' | 'bad_request' | 'unknown_handle' | 'too_many_handles' | 'engine_trapped';

export interface RuleVerifyResult {
    version: number;
    /** Chain hash of this version: the next version's `prev_hash`. */
    hash: string;
    engine_too_old: boolean;
}

export interface RuleLoadResult extends RuleVerifyResult {
    warnings: string[];
    unsupported: { rule_id: string; reason: string }[];
}

// ----- evaluation -------------------------------------------------------------------------------------------------

export interface RuleEvalAuthor {
    user_id?: string;
    roles?: string[];
    /** Unix seconds. Facts the caller cannot supply are omitted: a missing fact never exempts anyone. */
    account_created_at?: number;
    member_joined_at?: number;
    verified?: boolean;
    has_avatar?: boolean;
    is_owner?: boolean;
    is_admin?: boolean;
}

export interface RuleRecentEntry {
    author_id: string;
    /** From `fingerprint(text)`. */
    fingerprint: string;
    at: number;
}

export interface RuleEvalContext {
    channel_id: string;
    /** Unix seconds. The engine reads no clock. */
    now: number;
    author?: RuleEvalAuthor;
    /** The caller's small per-channel recent window, for duplicate detection (at most 256 entries are read). */
    recent?: RuleRecentEntry[];
    /** Owner opted in to content-triggered kick/ban (decision 5). Default false. */
    allow_content_kick_ban?: boolean;
}

export interface RuleEvalMessage {
    text: string;
    mentions?: { user_ids?: string[]; role_ids?: string[]; everyone?: boolean };
    attachments?: { name?: string; mime?: string; size?: number }[];
}

export type RuleOutcome = 'allow' | 'block' | 'hide' | 'flag' | 'fail_closed';

export interface RuleReason {
    rule_id: string;
    rule_name: string;
    kind: string;
    /** Engine-generated plain sentence (English); the UI may localise by `kind`. */
    default_text: string;
    /** The author's own note; shown after the default text. */
    explanation?: string;
}

export interface RuleHit {
    rule_id: string;
    /** A non-sensitive code for what matched (never list contents). */
    detail: string;
    /** UTF-16 [start, end) ranges in the ORIGINAL text (at most 8): JS string offsets. Empty for whole-message rules or truncated text. */
    spans: [number, number][];
}

export interface RuleActionOut {
    rule_id: string;
    type: string;
    params?: Record<string, unknown>;
}

export interface RuleReply {
    rule_id: string;
    text: string;
    visibility: 'everyone' | 'only_you';
    cooldown_secs: number;
}

export interface RuleVerdict {
    outcome: RuleOutcome;
    /** Receivers / verifiers: post a mod alert for this message. */
    alert: boolean;
    reason?: RuleReason;
    hits: RuleHit[];
    /** Rules in mode `test` that matched: they never change the outcome. */
    test_hits: RuleHit[];
    /** pre_send: `self_report`; verifier: server actions the verifier may execute; on_receipt: always empty (M2). */
    actions: RuleActionOut[];
    replies: RuleReply[];
    /** pre_send only: rules (covering this channel) this engine cannot run. The composer must not send. */
    fail_closed: { rule_id: string; reason: string; requires: string }[];
    skipped: { rule_id: string; reason: 'needs_update' | 'invalid' | 'list_missing' | (string & {}) }[];
    /** Hash of the folded text for the caller's duplicate window. */
    fingerprint?: string;
    truncated: boolean;
    rule_set_version: number;
}

export interface RulesEngineCapabilities {
    engine_level: number;
    schema: string;
    capabilities: string[];
    limits: Record<string, number>;
}
