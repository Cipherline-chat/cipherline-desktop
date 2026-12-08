/**
 * Mod mode / live raid view — the pure part. Everything here is a plain function over data the moderator's device
 * already holds (the messages it decrypted this session, the join events it received, the roster read), so it is
 * testable without React, timers or a network, and nothing here ever leaves the device.
 *
 * ── Threat level (our design; tuned for "obvious raids say RAID, a busy evening says CALM") ──────────────────────
 * Signals, all over the moderator's own live session (only channels this device can read):
 *   msgs/sec       messages in the last 30 s / 30
 *   joins/min      joins in the last 60 s
 *   new share      of joins in the last 10 min, the share whose ACCOUNT is under a day old (needs >= 3 joins)
 *   copy-paste     the most distinct accounts posting the same normalised text in the last 5 min
 *   ghost pings    mentions deleted by their own author within 5 s, last 10 min
 * Points:
 *   joins/min  >= max(15, ceil(0.6 * sqrt(members)))   5   (the server raid detector's Balanced floor and curve)
 *              >= max(5,  ceil(0.25 * sqrt(members)))  2
 *   new share  >= 70 % of >= 5 joins                   2
 *              >= 50 % of >= 3 joins                   1
 *   copy-paste >= 6 accounts                           5   (a coordinated spam wave on its own is a raid)
 *              >= 3 accounts                           2
 *   ghost pings>= 5                                    2
 *              >= 2                                    1
 *   msgs/sec   >= 12                                   2
 *              >= 5                                    1
 * Level: score >= 5 RAID, >= 2 ELEVATED, else CALM. Going UP is immediate; going DOWN waits until the lower level has
 * held for 60 s (smoothThreat), so the badge does not flicker between waves.
 */

import * as i18n from '../../i18n';
export type AgeBucket = 'lt1h' | 'lt1d' | 'lt30d' | 'older';
export const AGE_BUCKETS: readonly AgeBucket[] = ['lt1h', 'lt1d', 'lt30d', 'older'];
export const AGE_LABEL: Record<AgeBucket, string> = { get lt1h() { return i18n.t('Under 1 hour'); }, get lt1d() { return i18n.t('Under 1 day'); }, get lt30d() { return i18n.t('Under 30 days'); }, get older() { return i18n.t('30 days or more'); } };
export const AGE_SHORT: Record<AgeBucket, string> = { lt1h: '<1h', lt1d: '<1d', lt30d: '<30d', older: 'older' };

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Bucket an account age (ms since creation). The server does this in SQL; this mirror is for tests and the harness. */
export function bucketForAge(ageMs: number): AgeBucket {
    if (!Number.isFinite(ageMs) || ageMs < 0) return 'lt1h';
    if (ageMs < HOUR) return 'lt1h';
    if (ageMs < DAY) return 'lt1d';
    if (ageMs < 30 * DAY) return 'lt30d';
    return 'older';
}

/** "New account" everywhere in the raid view = under a day old. */
export const isNewAccount = (b: AgeBucket | undefined | null): boolean => b === 'lt1h' || b === 'lt1d';

export function parseAgeBucket(v: unknown): AgeBucket {
    return (AGE_BUCKETS as readonly unknown[]).includes(v) ? (v as AgeBucket) : 'older';
}

// ── Session data ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface RaidMessage {
    id: string;
    channelId: string;
    userId: string;
    /** Epoch ms the message was created. */
    ts: number;
    /** Plaintext as this device decrypted it ('' for an attachment / sticker without text). Memory only. */
    text: string;
    /** The message mentioned someone (a user, a role, @everyone or @here). */
    mentions: boolean;
    /** A short label for a message without text ("Attachment · cat.png", "GIF"). */
    note?: string;
    /** Set when the message was deleted during the session. */
    deletedAt?: number;
    deletedBy?: 'author' | 'moderator';
    ghostPing?: boolean;
}

export interface RaidJoin { userId: string; ts: number }

// ── Text normalisation (copy-paste groups, ban by phrase) ─────────────────────────────────────────────────────────

/** Zero-width and other invisible format characters spammers use to dodge exact-match filters. */
const INVISIBLE_RANGES: ReadonlyArray<readonly [number, number]> = [
    [0x00ad, 0x00ad], [0x034f, 0x034f], [0x061c, 0x061c], [0x115f, 0x1160], [0x17b4, 0x17b5], [0x180b, 0x180f],
    [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x206f], [0x3164, 0x3164], [0xfe00, 0xfe0f], [0xfeff, 0xfeff], [0xffa0, 0xffa0],
];
const isInvisible = (cp: number) => INVISIBLE_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);
function stripInvisible(s: string): string {
    let out = '';
    for (const ch of s) if (!isInvisible(ch.codePointAt(0) ?? 0)) out += ch;
    return out;
}

/** NFKC (folds fullwidth / styled letters), drop invisible characters, lower-case, collapse whitespace. */
export function normalizeText(s: string): string {
    return stripInvisible((s ?? '').normalize('NFKC')).toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Mention tokens (`<@u:ID:name>`, `<@r:ID:name>`) collapse to "@" so the same text pinging different people still groups. */
const MENTION_TOKEN = /<@[ur]:[^>]{1,120}>/g;

/**
 * The key two messages share when they are the "same" text: normalised, mention tokens folded, every run of
 * non-letter/non-digit characters (punctuation, emoji, symbols) turned into one space, letters repeated 3+ times cut to
 * two ("heyyyyy" = "heyy"). So "FREE nitro!!! 👉 link" and "free   nitro 👉👉 link" are one group.
 */
export function nearDuplicateKey(s: string): string {
    return normalizeText(s)
        .replace(MENTION_TOKEN, ' @ ')
        .replace(/[^\p{L}\p{N}@]+/gu, ' ')
        .replace(/(\p{L})\1{2,}/gu, '$1$1')
        .replace(/\s+/g, ' ')
        .trim();
}

/** The key is recomputed only when a message's text changes (the view recomputes groups every second). */
const keyCache = new WeakMap<RaidMessage, { text: string; key: string }>();
function cachedKey(m: RaidMessage): string {
    const c = keyCache.get(m);
    if (c && c.text === m.text) return c.key;
    const key = nearDuplicateKey(m.text);
    keyCache.set(m, { text: m.text, key });
    return key;
}

/** Shorter keys ("hi", "lol", "gm") are not groupable: lots of real people type them. */
export const COPY_PASTE_MIN_KEY = 8;
export const COPY_PASTE_WINDOW_MS = 5 * 60_000;

export interface CopyPasteGroup {
    key: string;
    /** One original text, for display. */
    sample: string;
    userIds: string[];
    messageIds: string[];
    firstTs: number;
    lastTs: number;
}

/**
 * Accounts posting identical / near-identical text (see nearDuplicateKey) inside `windowMs`. A group needs at least
 * `minAccounts` DIFFERENT accounts (one person repeating themselves is a flood, not a copy-paste group). Sorted by
 * account count, then recency.
 */
export function copyPasteGroups(messages: readonly RaidMessage[], now: number, opts: { windowMs?: number; minAccounts?: number; hidden?: ReadonlySet<string> } = {}): CopyPasteGroup[] {
    const windowMs = opts.windowMs ?? COPY_PASTE_WINDOW_MS;
    const minAccounts = opts.minAccounts ?? 2;
    const by = new Map<string, { sample: string; users: Set<string>; ids: string[]; first: number; last: number }>();
    for (const m of messages) {
        if (now - m.ts > windowMs || m.ts > now + 60_000) continue;
        const key = cachedKey(m);
        if (key.replace(/[\s@]/g, '').length < COPY_PASTE_MIN_KEY) continue;
        if (opts.hidden?.has(key)) continue;
        let g = by.get(key);
        if (!g) { g = { sample: m.text, users: new Set(), ids: [], first: m.ts, last: m.ts }; by.set(key, g); }
        g.users.add(m.userId);
        g.ids.push(m.id);
        g.first = Math.min(g.first, m.ts);
        g.last = Math.max(g.last, m.ts);
    }
    const out: CopyPasteGroup[] = [];
    for (const [key, g] of by) {
        if (g.users.size < minAccounts) continue;
        out.push({ key, sample: g.sample, userIds: [...g.users], messageIds: g.ids, firstTs: g.first, lastTs: g.last });
    }
    return out.sort((a, b) => b.userIds.length - a.userIds.length || b.lastTs - a.lastTs);
}

// ── Ghost pings ───────────────────────────────────────────────────────────────────────────────────────────────────

export const GHOST_PING_MS = 5_000;

/** A ghost ping: a message that mentioned someone, deleted BY ITS OWN AUTHOR within 5 s of being sent. */
export function isGhostPing(original: Pick<RaidMessage, 'userId' | 'ts' | 'mentions'>, deleterUserId: string, deletedAt: number): boolean {
    if (!original.mentions) return false;
    if (deleterUserId !== original.userId) return false;
    const dt = deletedAt - original.ts;
    return dt >= 0 && dt <= GHOST_PING_MS;
}

// ── Ban by phrase ─────────────────────────────────────────────────────────────────────────────────────────────────

export const PHRASE_MIN = 3;
export const PHRASE_WINDOWS_MIN = [5, 15, 30] as const;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

export type PhraseMatcher = { ok: true; test: (text: string) => boolean } | { ok: false; error: string };

/**
 * Whole-word, case-insensitive match of a word, phrase or link over normalised text. "Whole word" = the phrase is not
 * glued to another letter or digit on either side, so "ape" does not hit "grape" and "free nitro" hits "FREE  nitro!".
 * Fewer than 3 non-space characters (after normalising) is refused.
 */
export function phraseMatcher(raw: string): PhraseMatcher {
    const p = normalizeText(raw);
    if (p.replace(/\s/g, '').length < PHRASE_MIN) return { ok: false, error: i18n.t('Type at least {PHRASE_MIN} characters.', { PHRASE_MIN }) };
    const body = p.split(' ').map(escapeRe).join('\\s+');
    const re = new RegExp(`(?:^|[^\\p{L}\\p{N}_])${body}(?=$|[^\\p{L}\\p{N}_])`, 'u');
    return { ok: true, test: (text: string) => re.test(normalizeText(text)) };
}

export interface PhraseHit { userId: string; messageIds: string[] }

/** Every account whose messages in the last `windowMin` minutes match the phrase (deleted ones included: the mod saw them). */
export function matchPhrase(messages: readonly RaidMessage[], phrase: string, now: number, windowMin: number): PhraseHit[] | { error: string } {
    const m = phraseMatcher(phrase);
    if (!m.ok) return { error: m.error };
    const by = new Map<string, string[]>();
    for (const msg of messages) {
        if (now - msg.ts > windowMin * 60_000) continue;
        if (!msg.text || !m.test(msg.text)) continue;
        const a = by.get(msg.userId) ?? [];
        a.push(msg.id);
        by.set(msg.userId, a);
    }
    return [...by].map(([userId, messageIds]) => ({ userId, messageIds })).sort((a, b) => b.messageIds.length - a.messageIds.length);
}

// ── Who can be selected ───────────────────────────────────────────────────────────────────────────────────────────

export interface MemberFacts {
    age?: AgeBucket;
    joinedAt?: number;
    left?: boolean;
    banned?: boolean;
    kicks24h?: number;
}

export interface SelectCtx {
    selfId: string | null;
    ownerId: string | null;
    moderatorIds: ReadonlySet<string>;
    /** Accounts banned this session (or known banned from the roster). */
    bannedIds: ReadonlySet<string>;
    facts: ReadonlyMap<string, MemberFacts>;
}

/** Never selectable: yourself, the owner, moderators, system / unknown senders, and anyone already banned. */
export function isSelectable(userId: string, ctx: SelectCtx): boolean {
    if (!userId || userId === 'system') return false;
    if (userId === ctx.selfId || userId === ctx.ownerId) return false;
    if (ctx.moderatorIds.has(userId)) return false;
    if (ctx.bannedIds.has(userId) || ctx.facts.get(userId)?.banned) return false;
    return true;
}

export function filterSelectable(ids: Iterable<string>, ctx: SelectCtx): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) if (!seen.has(id) && isSelectable(id, ctx)) { seen.add(id); out.push(id); }
    return out;
}

// ── Join waves ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Accounts that joined in [t0, t1] (inclusive, either order), newest join per account. */
export function selectWave(joins: readonly RaidJoin[], t0: number, t1: number): string[] {
    const lo = Math.min(t0, t1), hi = Math.max(t0, t1);
    const seen = new Set<string>();
    for (const j of joins) if (j.ts >= lo && j.ts <= hi) seen.add(j.userId);
    return [...seen];
}

/** "Also ban these accounts" starts ON when at least half of the wave are new accounts (under a day). */
export function defaultAlsoBan(userIds: readonly string[], ageOf: (id: string) => AgeBucket | undefined): boolean {
    if (userIds.length === 0) return false;
    const n = userIds.filter(id => isNewAccount(ageOf(id))).length;
    return n * 2 >= userIds.length;
}

/** "Joined in a wave": at least this many joins within WAVE_SPAN_MS either side of the account's own join. */
export const WAVE_MIN_JOINS = 5;
export const WAVE_SPAN_MS = 60_000;

export function inJoinWave(userId: string, joins: readonly RaidJoin[]): { inWave: boolean; size: number } {
    const mine = joins.filter(j => j.userId === userId).map(j => j.ts);
    let best = 0;
    for (const t of mine) {
        const n = new Set(joins.filter(j => Math.abs(j.ts - t) <= WAVE_SPAN_MS).map(j => j.userId)).size;
        best = Math.max(best, n);
    }
    return { inWave: best >= WAVE_MIN_JOINS, size: best };
}

// ── Joins chart ───────────────────────────────────────────────────────────────────────────────────────────────────

export const JOIN_CHART_SPAN_MS = 10 * 60_000;
export const JOIN_CHART_BINS = 20;

export interface JoinBin { t0: number; t1: number; counts: Record<AgeBucket, number>; total: number; userIds: string[] }

/** The last 10 minutes of joins in 20 x 30 s bins, each split by account age. */
export function joinsHistogram(joins: readonly RaidJoin[], now: number, ageOf: (id: string) => AgeBucket | undefined, spanMs = JOIN_CHART_SPAN_MS, bins = JOIN_CHART_BINS): JoinBin[] {
    const w = spanMs / bins;
    const start = now - spanMs;
    const out: JoinBin[] = Array.from({ length: bins }, (_, i) => ({
        t0: start + i * w, t1: start + (i + 1) * w, counts: { lt1h: 0, lt1d: 0, lt30d: 0, older: 0 }, total: 0, userIds: [],
    }));
    for (const j of joins) {
        if (j.ts < start || j.ts > now) continue;
        const i = Math.min(bins - 1, Math.floor((j.ts - start) / w));
        const b = ageOf(j.userId) ?? 'older';
        out[i].counts[b]++;
        out[i].total++;
        out[i].userIds.push(j.userId);
    }
    return out;
}

// ── Channels ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Messages per minute per channel over the last minute (only channels this device received anything in). */
export function channelRates(messages: readonly RaidMessage[], now: number, windowMs = 60_000): Map<string, number> {
    const out = new Map<string, number>();
    for (const m of messages) if (now - m.ts <= windowMs && m.ts <= now + 60_000) out.set(m.channelId, (out.get(m.channelId) ?? 0) + 1);
    if (windowMs !== 60_000) for (const [k, v] of out) out.set(k, v * 60_000 / windowMs);
    return out;
}

// ── Who's posting ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface Poster { userId: string; count: number; mainChannelId: string; lastTs: number }

/** Each account that posted in the window, with its post count and the channel it posted in most. */
export function posters(messages: readonly RaidMessage[], now: number, windowMs = 10 * 60_000): Poster[] {
    const by = new Map<string, { count: number; ch: Map<string, number>; last: number }>();
    for (const m of messages) {
        if (now - m.ts > windowMs) continue;
        let p = by.get(m.userId);
        if (!p) { p = { count: 0, ch: new Map(), last: 0 }; by.set(m.userId, p); }
        p.count++;
        p.ch.set(m.channelId, (p.ch.get(m.channelId) ?? 0) + 1);
        p.last = Math.max(p.last, m.ts);
    }
    const out: Poster[] = [];
    for (const [userId, p] of by) {
        let main = '', best = -1;
        for (const [c, n] of p.ch) if (n > best || (n === best && c < main)) { main = c; best = n; }
        out.push({ userId, count: p.count, mainChannelId: main, lastTs: p.last });
    }
    return out.sort((a, b) => b.count - a.count || a.userId.localeCompare(b.userId));
}

// ── Threat ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ThreatLevel = 'CALM' | 'ELEVATED' | 'RAID';

export interface RaidSignals {
    msgsPerSec: number;
    joinsPerMin: number;
    joins10m: number;
    /** Share of joins10m whose account is under 1 h / under 1 d / under 30 d (cumulative is NOT used: each is its own bucket). */
    joinAgeShare: Record<AgeBucket, number>;
    /** Share of joins10m whose account is under a day (lt1h + lt1d). */
    newShare: number;
    copyPasteAccounts: number;
    ghostPings10m: number;
    memberCount: number;
}

export function computeSignals(input: {
    messages: readonly RaidMessage[];
    joins: readonly RaidJoin[];
    now: number;
    ageOf: (id: string) => AgeBucket | undefined;
    memberCount: number;
    hiddenGroups?: ReadonlySet<string>;
}): RaidSignals {
    const { messages, joins, now, ageOf } = input;
    const recentMsgs = messages.filter(m => now - m.ts <= 30_000 && m.ts <= now + 60_000).length;
    const joins1m = new Set(joins.filter(j => now - j.ts <= 60_000 && j.ts <= now).map(j => j.userId)).size;
    const joined10 = [...new Set(joins.filter(j => now - j.ts <= 10 * 60_000 && j.ts <= now).map(j => j.userId))];
    const share: Record<AgeBucket, number> = { lt1h: 0, lt1d: 0, lt30d: 0, older: 0 };
    for (const id of joined10) share[ageOf(id) ?? 'older']++;
    const n = joined10.length;
    if (n) for (const b of AGE_BUCKETS) share[b] = share[b] / n;
    const groups = copyPasteGroups(messages, now, { hidden: input.hiddenGroups });
    return {
        msgsPerSec: recentMsgs / 30,
        joinsPerMin: joins1m,
        joins10m: n,
        joinAgeShare: share,
        newShare: n ? share.lt1h + share.lt1d : 0,
        copyPasteAccounts: groups[0]?.userIds.length ?? 0,
        ghostPings10m: messages.filter(m => m.ghostPing && now - (m.deletedAt ?? m.ts) <= 10 * 60_000).length,
        memberCount: input.memberCount,
    };
}

export const THREAT = {
    raidJoinsFloor: 15, raidJoinsK: 0.6,
    elevatedJoinsFloor: 5, elevatedJoinsK: 0.25,
    newShareHigh: 0.7, newShareHighMin: 5, newShareMid: 0.5, newShareMidMin: 3,
    copyPasteRaid: 6, copyPasteElevated: 3,
    ghostHigh: 5, ghostMid: 2,
    msgsHigh: 12, msgsMid: 5,
    raidScore: 5, elevatedScore: 2,
    downgradeHoldMs: 60_000,
} as const;

export const raidJoinThreshold = (members: number) => Math.max(THREAT.raidJoinsFloor, Math.ceil(THREAT.raidJoinsK * Math.sqrt(Math.max(0, members))));
export const elevatedJoinThreshold = (members: number) => Math.max(THREAT.elevatedJoinsFloor, Math.ceil(THREAT.elevatedJoinsK * Math.sqrt(Math.max(0, members))));

export interface ThreatReason { key: 'joins' | 'new' | 'copy' | 'ghost' | 'rate'; label: string; points: number }
export interface Threat { level: ThreatLevel; score: number; reasons: ThreatReason[] }

const pct = (x: number) => `${Math.round(x * 100)}%`;

export function threatLevel(s: RaidSignals): Threat {
    const reasons: ThreatReason[] = [];
    const raidJ = raidJoinThreshold(s.memberCount), elevJ = elevatedJoinThreshold(s.memberCount);
    if (s.joinsPerMin >= raidJ) reasons.push({ key: 'joins', label: i18n.t('{joinsPerMin} joins in the last minute (raid line {raidJ})', { joinsPerMin: s.joinsPerMin, raidJ }), points: 5 });
    else if (s.joinsPerMin >= elevJ) reasons.push({ key: 'joins', label: i18n.t('{joinsPerMin} joins in the last minute (busy line {elevJ})', { joinsPerMin: s.joinsPerMin, elevJ }), points: 2 });
    if (s.joins10m >= THREAT.newShareHighMin && s.newShare >= THREAT.newShareHigh) reasons.push({ key: 'new', label: i18n.t('{newShare} of {joins10m} recent joins are accounts under a day old', { newShare: pct(s.newShare), joins10m: s.joins10m }), points: 2 });
    else if (s.joins10m >= THREAT.newShareMidMin && s.newShare >= THREAT.newShareMid) reasons.push({ key: 'new', label: i18n.t('{newShare} of {joins10m} recent joins are accounts under a day old', { newShare: pct(s.newShare), joins10m: s.joins10m }), points: 1 });
    if (s.copyPasteAccounts >= THREAT.copyPasteRaid) reasons.push({ key: 'copy', label: i18n.t('{copyPasteAccounts} accounts posting the same text', { copyPasteAccounts: s.copyPasteAccounts }), points: 5 });
    else if (s.copyPasteAccounts >= THREAT.copyPasteElevated) reasons.push({ key: 'copy', label: i18n.t('{copyPasteAccounts} accounts posting the same text', { copyPasteAccounts: s.copyPasteAccounts }), points: 2 });
    if (s.ghostPings10m >= THREAT.ghostHigh) reasons.push({ key: 'ghost', label: i18n.t('{ghostPings10m} ghost pings in 10 minutes', { ghostPings10m: s.ghostPings10m }), points: 2 });
    else if (s.ghostPings10m >= THREAT.ghostMid) reasons.push({ key: 'ghost', label: i18n.t('{ghostPings10m} ghost pings in 10 minutes', { ghostPings10m: s.ghostPings10m }), points: 1 });
    if (s.msgsPerSec >= THREAT.msgsHigh) reasons.push({ key: 'rate', label: i18n.t('{msgsPerSec} messages a second', { msgsPerSec: s.msgsPerSec.toFixed(1) }), points: 2 });
    else if (s.msgsPerSec >= THREAT.msgsMid) reasons.push({ key: 'rate', label: i18n.t('{msgsPerSec} messages a second', { msgsPerSec: s.msgsPerSec.toFixed(1) }), points: 1 });
    const score = reasons.reduce((a, r) => a + r.points, 0);
    const level: ThreatLevel = score >= THREAT.raidScore ? 'RAID' : score >= THREAT.elevatedScore ? 'ELEVATED' : 'CALM';
    return { level, score, reasons: reasons.sort((a, b) => b.points - a.points) };
}

const RANK: Record<ThreatLevel, number> = { CALM: 0, ELEVATED: 1, RAID: 2 };

export interface SmoothState { shown: ThreatLevel; lowerSince: number | null }

/** Up immediately; down only after the lower level has held for THREAT.downgradeHoldMs. */
export function smoothThreat(prev: SmoothState, computed: ThreatLevel, now: number): SmoothState {
    if (RANK[computed] >= RANK[prev.shown]) return { shown: computed, lowerSince: null };
    const since = prev.lowerSince ?? now;
    if (now - since >= THREAT.downgradeHoldMs) return { shown: computed, lowerSince: null };
    return { shown: prev.shown, lowerSince: since };
}

// ── Why an account stands out / suspects / similar accounts ──────────────────────────────────────────────────────

export interface StandoutCtx {
    now: number;
    messages: readonly RaidMessage[];
    joins: readonly RaidJoin[];
    facts: ReadonlyMap<string, MemberFacts>;
    groups: readonly CopyPasteGroup[];
    /** Accounts in a watched wave that are posting together right now. */
    watchedCoPosting?: ReadonlySet<string>;
}

export interface Standout { key: 'age' | 'wave' | 'copy' | 'ghost' | 'kicked' | 'watched' | 'left'; label: string; strong: boolean }

/** Plain-words reasons an account stands out, strongest first. Empty = nothing unusual. */
export function standoutReasons(userId: string, ctx: StandoutCtx): Standout[] {
    const out: Standout[] = [];
    const f = ctx.facts.get(userId);
    if (f?.age === 'lt1h') out.push({ key: 'age', label: i18n.t('Account is under an hour old'), strong: true });
    else if (f?.age === 'lt1d') out.push({ key: 'age', label: i18n.t('Account is under a day old'), strong: true });
    else if (f?.age === 'lt30d') out.push({ key: 'age', label: i18n.t('Account is under 30 days old'), strong: false });
    const wave = inJoinWave(userId, ctx.joins);
    if (wave.inWave) out.push({ key: 'wave', label: i18n.t('Joined in a wave of {count} accounts within a minute', { count: wave.size }), strong: true });
    const g = ctx.groups.find(x => x.userIds.includes(userId) && x.userIds.length >= 2);
    if (g) out.push({ key: 'copy', label: (g.userIds.length === 2 ? i18n.t('Posted the same text as {value} other account', { value: g.userIds.length - 1 }) : i18n.t('Posted the same text as {value} other accounts', { value: g.userIds.length - 1 })), strong: g.userIds.length >= THREAT.copyPasteElevated });
    const ghosts = ctx.messages.filter(m => m.userId === userId && m.ghostPing).length;
    if (ghosts) out.push({ key: 'ghost', label: i18n.t('{ghosts, plural, one {# ghost ping (mention deleted within 5 s)} other {# ghost pings (mention deleted within 5 s)}}', { ghosts }), strong: true });
    if ((f?.kicks24h ?? 0) > 0) out.push({ key: 'kicked', label: i18n.t('Kicked {kicks24h}x today and came back', { kicks24h: f!.kicks24h }), strong: true });
    if (ctx.watchedCoPosting?.has(userId)) out.push({ key: 'watched', label: i18n.t('From a wave you are watching, posting with the others'), strong: true });
    if (f?.left) out.push({ key: 'left', label: i18n.t('Left the server'), strong: false });
    return out.sort((a, b) => Number(b.strong) - Number(a.strong));
}

/** Joined in the last 30 min with a brand-new account and posted: the classic raid-account shape. */
const FRESH_JOIN_MS = 30 * 60_000;

/**
 * "Select suspects" (S): selectable accounts with a STRONG reason — in a copy-paste group of 3+, a ghost ping, kicked
 * today and back, a watched wave posting together, or a new account (under a day) that joined in the last 30 minutes
 * and has posted.
 */
export function suspects(ctx: StandoutCtx & SelectCtx): string[] {
    const cand = new Set<string>();
    for (const g of ctx.groups) if (g.userIds.length >= THREAT.copyPasteElevated) g.userIds.forEach(u => cand.add(u));
    for (const m of ctx.messages) if (m.ghostPing) cand.add(m.userId);
    for (const [id, f] of ctx.facts) if ((f.kicks24h ?? 0) > 0 && !f.left) cand.add(id);
    ctx.watchedCoPosting?.forEach(u => cand.add(u));
    const postedBy = new Set(ctx.messages.map(m => m.userId));
    for (const [id, f] of ctx.facts) {
        if (isNewAccount(f.age) && f.joinedAt != null && ctx.now - f.joinedAt <= FRESH_JOIN_MS && postedBy.has(id)) cand.add(id);
    }
    return filterSelectable(cand, ctx);
}

export interface Similar { userId: string; why: Array<'wave' | 'created' | 'text'> }

/**
 * "Find similar accounts": same join wave (joined within a minute of this account), created around the same time
 * (the same NEW-account bucket and joined within 10 minutes; buckets are all the server gives), or posting the same text.
 */
export function similarAccounts(userId: string, ctx: StandoutCtx & SelectCtx): Similar[] {
    const me = ctx.facts.get(userId);
    const myJoins = ctx.joins.filter(j => j.userId === userId).map(j => j.ts);
    if (me?.joinedAt != null) myJoins.push(me.joinedAt);
    const why = new Map<string, Set<'wave' | 'created' | 'text'>>();
    const add = (id: string, w: 'wave' | 'created' | 'text') => { if (id === userId) return; const s = why.get(id) ?? new Set(); s.add(w); why.set(id, s); };
    const joinOf = new Map<string, number[]>();
    for (const j of ctx.joins) joinOf.set(j.userId, [...(joinOf.get(j.userId) ?? []), j.ts]);
    for (const [id, f] of ctx.facts) if (f.joinedAt != null) joinOf.set(id, [...(joinOf.get(id) ?? []), f.joinedAt]);
    for (const [id, ts] of joinOf) {
        if (myJoins.some(t => ts.some(x => Math.abs(x - t) <= WAVE_SPAN_MS))) add(id, 'wave');
        const f = ctx.facts.get(id);
        if (isNewAccount(me?.age) && f?.age === me?.age && myJoins.some(t => ts.some(x => Math.abs(x - t) <= 10 * 60_000))) add(id, 'created');
    }
    for (const g of ctx.groups) if (g.userIds.includes(userId)) g.userIds.forEach(u => add(u, 'text'));
    return [...why].filter(([id]) => isSelectable(id, ctx)).map(([id, s]) => ({ userId: id, why: [...s] }))
        .sort((a, b) => b.why.length - a.why.length || a.userId.localeCompare(b.userId));
}

// ── Watched waves (kept on the moderator's device for 30 days) ───────────────────────────────────────────────────

export const WATCH_TTL_MS = 30 * DAY;
export const WATCH_COPOST_MS = 2 * 60_000;
export const WATCH_MAX_WAVES = 50;
export const WATCH_MAX_IDS = 500;

export interface WatchedWave { id: string; createdAt: number; userIds: string[]; label: string }

export function pruneWaves(waves: readonly WatchedWave[], now: number): WatchedWave[] {
    return waves.filter(w => now - w.createdAt < WATCH_TTL_MS && w.userIds.length > 0).slice(-WATCH_MAX_WAVES);
}

export function parseWaves(raw: string | null, now: number): WatchedWave[] {
    if (!raw) return [];
    try {
        const v = JSON.parse(raw);
        if (!Array.isArray(v)) return [];
        const out: WatchedWave[] = [];
        for (const w of v) {
            if (!w || typeof w.id !== 'string' || typeof w.createdAt !== 'number' || !Array.isArray(w.userIds)) continue;
            out.push({ id: w.id, createdAt: w.createdAt, label: typeof w.label === 'string' ? w.label.slice(0, 80) : '', userIds: w.userIds.filter((x: unknown) => typeof x === 'string').slice(0, WATCH_MAX_IDS) });
        }
        return pruneWaves(out, now);
    } catch { return []; }
}

/**
 * Warn when a watched wave posts TOGETHER: at least min(3, wave size) of its accounts (and never fewer than 2) posted in
 * the last 2 minutes. Returns each tripping wave with who posted.
 */
export function waveCoPosting(waves: readonly WatchedWave[], messages: readonly RaidMessage[], now: number): Array<{ wave: WatchedWave; posting: string[] }> {
    const recent = new Set(messages.filter(m => now - m.ts <= WATCH_COPOST_MS && m.ts <= now + 60_000).map(m => m.userId));
    const out: Array<{ wave: WatchedWave; posting: string[] }> = [];
    for (const w of waves) {
        const posting = w.userIds.filter(u => recent.has(u));
        const need = Math.max(2, Math.min(3, w.userIds.length));
        if (posting.length >= need) out.push({ wave: w, posting });
    }
    return out;
}

// ── Voice: how long each person has been in their call ───────────────────────────────────────────────────────────

/**
 * First-seen time per (room, person), kept while they stay. People already in voice when the view opened are marked
 * `atOpen` (shown as "≥ 3m": we only know since when WE have seen them). Returns `prev` itself when nothing changed, so
 * a caller can keep it as state and update it only on a real change.
 */
export function mergeVoiceSince(
    prev: ReadonlyMap<string, { ts: number; atOpen: boolean }>,
    rooms: ReadonlyArray<{ key: string; participants: readonly string[] }>,
    now: number,
    openedAt: number,
): ReadonlyMap<string, { ts: number; atOpen: boolean }> {
    const live = new Set<string>();
    let changed = false;
    const next = new Map(prev);
    for (const r of rooms) for (const u of r.participants) {
        const k = `${r.key}:${u}`;
        live.add(k);
        if (!next.has(k)) { next.set(k, { ts: now, atOpen: now - openedAt < 3000 }); changed = true; }
    }
    for (const k of prev.keys()) if (!live.has(k)) { next.delete(k); changed = true; }
    return changed ? next : prev;
}

// ── Keyboard ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type RaidKey = 'ban' | 'kick' | 'delete' | 'suspects' | 'lockdown' | 'freeze' | 'search';

/** B ban, K kick, Delete, S suspects, L lock down, F freeze bubbles, / message box. No modifiers. (Esc goes through the shared escape stack: RaidView's useEscape.) */
export function raidKeyToAction(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): RaidKey | null {
    if (e.ctrlKey || e.metaKey || e.altKey) return null;
    switch (e.key) {
        case 'b': case 'B': return 'ban';
        case 'k': case 'K': return 'kick';
        case 'Delete': return 'delete';
        case 's': case 'S': return 'suspects';
        case 'l': case 'L': return 'lockdown';
        case 'f': case 'F': return 'freeze';
        case '/': return 'search';
        default: return null;
    }
}

/** Shift-click range selection over an ordered list: everything between the anchor and the clicked id, inclusive. */
export function rangeSelect(order: readonly string[], anchor: string | null, clicked: string): string[] {
    const b = order.indexOf(clicked);
    const a = anchor ? order.indexOf(anchor) : -1;
    if (b < 0) return [];
    if (a < 0) return [clicked];
    const [lo, hi] = a < b ? [a, b] : [b, a];
    return order.slice(lo, hi + 1);
}

/** Split a list into batches of at most `size` (bulk ban takes 200 per call). */
export function batches<T>(items: readonly T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
}
