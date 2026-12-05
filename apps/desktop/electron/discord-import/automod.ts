/**
 * Discord's moderation setup, read with the user's own read-only bot and reduced to plain, sanitised facts.
 *
 * Two sources:
 *   - `GET /guilds/:id/auto-moderation/rules`: the AutoMod rules (needs Manage Server; the invite link asks for
 *     Administrator, which includes it, but a bot added another way may lack it: 403 is reported, never fatal);
 *   - the guild object itself: verification level, explicit-media filter, moderator 2FA, the alerts channel and the
 *     feature flags that say invites are paused or raid alerts are off.
 *
 * This file only NORMALISES. It decides nothing about Cipherline (it cannot import the app's rule types: electron/ is
 * compiled on its own). The renderer turns these facts into Cipherline rules, safety settings and a plain-language list
 * of what could not be carried (src/utils/discordImport/moderationPlan.ts). Role and channel ids are renumbered with the
 * snapshot's own numbers, so no Discord id leaves this process in either structure.
 */
import { DiscordApiError, type DiscordClient } from './discord-client';
import { isSnowflake } from './redact';

// ── What Discord returns (only the fields we read) ───────────────────────

interface RawAutomodAction { type?: unknown; metadata?: { channel_id?: unknown; duration_seconds?: unknown; custom_message?: unknown } | null }
export interface RawAutomodRule {
    id?: unknown; name?: unknown; enabled?: unknown; event_type?: unknown; trigger_type?: unknown;
    trigger_metadata?: {
        keyword_filter?: unknown; regex_patterns?: unknown; presets?: unknown; allow_list?: unknown;
        mention_total_limit?: unknown; mention_raid_protection_enabled?: unknown;
    } | null;
    actions?: RawAutomodAction[] | null;
    exempt_roles?: unknown; exempt_channels?: unknown;
}

// ── Output ───────────────────────────────────────────────────────────────

export type AutomodTrigger = 'keyword' | 'spam' | 'preset' | 'mentions' | 'profile' | 'other';
export type AutomodPreset = 'profanity' | 'sexual_content' | 'slurs';

export interface SnapshotAutomodRule {
    name: string;
    /** Switched on in Discord. A switched-off rule still comes over (in "try it out" mode), so nothing configured is lost. */
    enabled: boolean;
    trigger: AutomodTrigger;
    /** Discord's own trigger number when `trigger` is 'other' (a type this version does not know). */
    otherType?: number;
    /** Discord event 2 (member updated): the rule watches names and bios, not messages. */
    onProfile: boolean;
    keywords: string[];
    regex: string[];
    allow: string[];
    presets: AutomodPreset[];
    mentionLimit?: number;
    mentionRaid: boolean;
    block: boolean;
    /** The words Discord shows the member whose message was blocked (at most 150 characters). */
    blockMessage?: string;
    alert: boolean;
    /** Snapshot channel number of the channel Discord posts the alert in. */
    alertChannel?: number;
    /** The alert channel is not in the snapshot (deleted, or not a channel that comes over). */
    alertChannelLost: boolean;
    timeoutSecs?: number;
    blockInteraction: boolean;
    /** Snapshot role / channel numbers. */
    exemptRoles: number[];
    exemptChannels: number[];
    /** Exempt roles / channels that are not in the snapshot (a bot role, a deleted channel). */
    exemptDropped: number;
    /** Entries cut because they were too long, or beyond Discord's own caps (never silently: reported). */
    entriesCut: number;
}

export interface SnapshotAutomod {
    /** `forbidden`: the bot cannot read AutoMod (needs Manage Server). `failed`: Discord did not answer in a usable way. */
    status: 'read' | 'forbidden' | 'failed';
    rules: SnapshotAutomodRule[];
    /** Rules in the list that could not be read at all (not an object, no trigger). */
    unreadable: number;
}

/** The guild-level facts of Discord's moderation setup. */
export interface SnapshotModeration {
    /** 0 none, 1 low (verified email), 2 medium (+ account over 5 minutes), 3 high (+ member over 10 minutes), 4 very high (verified phone). */
    verificationLevel: number;
    /** 0 off, 1 members without a role, 2 everyone. */
    explicitContentFilter: number;
    /** 1 = moderators need two-factor sign-in for moderation actions. */
    mfaLevel: number;
    invitesDisabled: boolean;
    raidAlertsDisabled: boolean;
    /** Members must accept the rules before they can talk (Discord "membership screening"). */
    membershipScreening: boolean;
    /** Snapshot channel number of Discord's safety-alerts channel (raid and DM-spam alerts). */
    safetyAlertsChannel?: number;
    /** Snapshot channel number of the rules channel (it comes over as an ordinary channel). */
    rulesChannel?: number;
}

const KEYWORD_MAX_CHARS = 100;
const REGEX_MAX_CHARS = 300;
const KEYWORDS_MAX = 1000;
const REGEX_MAX = 20;
const ALLOW_MAX = 1000;
const NAME_MAX = 100;
const MESSAGE_MAX = 150;
const MENTION_LIMIT_MAX = 50;
/** Discord's timeout ceiling is 4 weeks. */
const TIMEOUT_MAX_SECS = 28 * 86_400;

const PRESET_BY_NUMBER: Record<number, AutomodPreset> = { 1: 'profanity', 2: 'sexual_content', 3: 'slurs' };
const TRIGGER_BY_NUMBER: Record<number, AutomodTrigger> = { 1: 'keyword', 3: 'spam', 4: 'preset', 5: 'mentions', 6: 'profile' };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null);

function strList(v: unknown, maxChars: number, maxEntries: number, cut: { n: number }): string[] {
    if (!Array.isArray(v)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const x of v) {
        if (typeof x !== 'string') continue;
        const t = Array.from(x.trim()).join('');
        if (!t) continue;
        if (Array.from(t).length > maxChars) { cut.n++; continue; }
        const k = t.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        if (out.length >= maxEntries) { cut.n++; continue; }
        out.push(t);
    }
    return out;
}

/**
 * Raw rules -> sanitised rules. `roleNums` / `channelNums` are the snapshot's id -> number maps (bot roles and channels
 * beyond the cap are not in them, so a reference to one is counted in `exemptDropped`, not carried).
 */
export function buildAutomod(
    raw: RawAutomodRule[] | null | 'forbidden', maps: { roleNums: ReadonlyMap<string, number>; channelNums: ReadonlyMap<string, number> },
): SnapshotAutomod {
    if (raw === 'forbidden') return { status: 'forbidden', rules: [], unreadable: 0 };
    if (raw === null) return { status: 'failed', rules: [], unreadable: 0 };
    const rules: SnapshotAutomodRule[] = [];
    let unreadable = 0;
    for (const r of raw.slice(0, 100)) {
        const tn = isObj(r) ? int(r.trigger_type) : null;
        if (!isObj(r) || tn === null) { unreadable++; continue; }
        const trigger: AutomodTrigger = TRIGGER_BY_NUMBER[tn] ?? 'other';
        const meta = isObj(r.trigger_metadata) ? r.trigger_metadata : {};
        const cut = { n: 0 };
        const presets = (Array.isArray(meta.presets) ? meta.presets : [])
            .map(p => (typeof p === 'number' ? PRESET_BY_NUMBER[p] : undefined))
            .filter((p, i, a): p is AutomodPreset => !!p && a.indexOf(p) === i);
        const limit = int(meta.mention_total_limit);

        let block = false; let alert = false; let blockInteraction = false;
        let blockMessage: string | undefined; let alertChannel: number | undefined; let alertChannelLost = false;
        let timeoutSecs: number | undefined;
        for (const a of Array.isArray(r.actions) ? r.actions : []) {
            const at = isObj(a) ? int(a.type) : null;
            const md = isObj(a) && isObj(a.metadata) ? a.metadata : {};
            if (at === 1) {
                block = true;
                const m = typeof md.custom_message === 'string' ? Array.from(md.custom_message.trim()).slice(0, MESSAGE_MAX).join('') : '';
                if (m) blockMessage = m;
            } else if (at === 2) {
                alert = true;
                const cid = md.channel_id;
                if (typeof cid === 'string' && isSnowflake(cid)) {
                    const n = maps.channelNums.get(cid);
                    if (n !== undefined) alertChannel = n; else alertChannelLost = true;
                }
            } else if (at === 3) {
                const d = int(md.duration_seconds);
                if (d !== null && d > 0) timeoutSecs = Math.min(d, TIMEOUT_MAX_SECS);
            } else if (at === 4) {
                blockInteraction = true;
            }
        }

        let exemptDropped = 0;
        const exemptRoles: number[] = [];
        for (const id of Array.isArray(r.exempt_roles) ? r.exempt_roles : []) {
            const n = typeof id === 'string' ? maps.roleNums.get(id) : undefined;
            if (n !== undefined && n > 0) exemptRoles.push(n); else exemptDropped++;
        }
        const exemptChannels: number[] = [];
        for (const id of Array.isArray(r.exempt_channels) ? r.exempt_channels : []) {
            const n = typeof id === 'string' ? maps.channelNums.get(id) : undefined;
            if (n !== undefined) exemptChannels.push(n); else exemptDropped++;
        }

        rules.push({
            name: (typeof r.name === 'string' && r.name.trim() ? Array.from(r.name.trim()).slice(0, NAME_MAX).join('') : 'AutoMod rule'),
            enabled: r.enabled === true,
            trigger,
            ...(trigger === 'other' ? { otherType: tn } : {}),
            onProfile: int(r.event_type) === 2,
            keywords: strList(meta.keyword_filter, KEYWORD_MAX_CHARS, KEYWORDS_MAX, cut),
            regex: strList(meta.regex_patterns, REGEX_MAX_CHARS, REGEX_MAX, cut),
            allow: strList(meta.allow_list, KEYWORD_MAX_CHARS, ALLOW_MAX, cut),
            presets,
            ...(limit !== null && limit > 0 ? { mentionLimit: Math.min(limit, MENTION_LIMIT_MAX) } : {}),
            mentionRaid: meta.mention_raid_protection_enabled === true,
            block,
            ...(blockMessage ? { blockMessage } : {}),
            alert,
            ...(alertChannel !== undefined ? { alertChannel } : {}),
            alertChannelLost,
            ...(timeoutSecs !== undefined ? { timeoutSecs } : {}),
            blockInteraction,
            exemptRoles: [...new Set(exemptRoles)],
            exemptChannels: [...new Set(exemptChannels)],
            exemptDropped,
            entriesCut: cut.n,
        });
    }
    return { status: 'read', rules, unreadable };
}

/** The guild-level facts, with channel ids renumbered. */
export function buildModeration(
    guild: { verification_level?: unknown; explicit_content_filter?: unknown; mfa_level?: unknown; features?: unknown; safety_alerts_channel_id?: unknown; rules_channel_id?: unknown },
    channelNums: ReadonlyMap<string, number>,
): SnapshotModeration {
    const features = new Set(Array.isArray(guild.features) ? guild.features.filter((f): f is string => typeof f === 'string') : []);
    const chan = (v: unknown) => (typeof v === 'string' ? channelNums.get(v) : undefined);
    const clampInt = (v: unknown, hi: number) => { const n = int(v); return n === null ? 0 : Math.max(0, Math.min(hi, n)); };
    const safety = chan(guild.safety_alerts_channel_id);
    const rules = chan(guild.rules_channel_id);
    return {
        verificationLevel: clampInt(guild.verification_level, 4),
        explicitContentFilter: clampInt(guild.explicit_content_filter, 2),
        mfaLevel: clampInt(guild.mfa_level, 1),
        invitesDisabled: features.has('INVITES_DISABLED'),
        raidAlertsDisabled: features.has('RAID_ALERTS_DISABLED'),
        membershipScreening: features.has('MEMBER_VERIFICATION_GATE_ENABLED'),
        ...(safety !== undefined ? { safetyAlertsChannel: safety } : {}),
        ...(rules !== undefined ? { rulesChannel: rules } : {}),
    };
}

/**
 * The guild's AutoMod rules (GET only). 'forbidden' when the bot may not read them (403 / 401-style refusal on this
 * route: needs Manage Server), null when Discord did not answer in a usable way. Never throws except for a cancel.
 */
export async function fetchAutomodRules(client: DiscordClient, guildId: string, signal?: AbortSignal): Promise<RawAutomodRule[] | null | 'forbidden'> {
    try {
        const rows = await client.getJson<RawAutomodRule[]>(`/guilds/${guildId}/auto-moderation/rules`, signal);
        return Array.isArray(rows) ? rows : null;
    } catch (e) {
        if (e instanceof DiscordApiError) {
            if (e.kind === 'forbidden') return 'forbidden';
            if (e.kind === 'aborted') throw e;
            if (e.kind === 'invalid_token') throw e; // a dead token is the same answer for every route: surface it once
            return null;
        }
        throw e;
    }
}
