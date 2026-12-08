/**
 * Levels and activity (docs/plans/mod-automations-api.md section 5, SPEC 5.13). Pure (no React, no I/O), unit-tested in activityModel.test.ts.
 *
 * What the server keeps is COUNTS ONLY: messages, voice seconds and active days per member. A "level" is nothing special on the
 * server: it is an `activity_threshold` automation whose action is `add_role`. This file turns those automations into a plain
 * list of levels, builds the documents and request bodies, validates a level before it is sent, and words a member's progress.
 */
import { AUTOMATION_LIMITS, AUTOMATION_SCHEMA, isAutomationV2, validateAutomation, type AnyAutomationDoc, type AutomationDoc } from '@cipherline/shared';
import {
    mapAutomationError, roleIsDangerous, type AutoError, type AutomationRowView, type RoleLite,
} from './automationsModel';
import { mapSettingsError } from './welcomeModel';
import * as i18n from '../../../i18n';

// ── Metrics ─────────────────────────────────────────────────────────────────────────────────────────

export type ActivityMetric = 'messages' | 'voice_hours' | 'active_days';
export const METRIC_ORDER: readonly ActivityMetric[] = ['messages', 'voice_hours', 'active_days'];
export const METRIC_OPTIONS: ReadonlyArray<{ value: ActivityMetric; label: string }> = [
    { value: 'messages', label: 'messages' },
    { value: 'voice_hours', get label() { return i18n.t('voice hours'); } },
    { value: 'active_days', get label() { return i18n.t('active days'); } },
];
export const AT_MIN = 1;
export const AT_MAX = 1_000_000;

const NOUN: Record<ActivityMetric, [string, string]> = { messages: ['message', 'messages'], voice_hours: ['voice hour', 'voice hours'], active_days: ['active day', 'active days'] };
const num = (n: number): string => (Number.isInteger(n) ? n.toLocaleString('en-US') : String(n));
/** "1 message", "200 messages", "1 voice hour", "3 active days". */
export const metricAmount = (metric: ActivityMetric, n: number): string => `${num(n)} ${NOUN[metric][n === 1 ? 0 : 1]}`;
export const isMetric = (m: unknown): m is ActivityMetric => m === 'messages' || m === 'voice_hours' || m === 'active_days';

// ── Shapes the API answers with ─────────────────────────────────────────────────────────────────────

export interface ActivityMe { counted_messages: number; voice_seconds: number; active_days: number; opted_out: boolean; /** The SERVER's counting switch (not the member's choice). */ counting: boolean; pending_migration: boolean }
export interface LevelTier { metric: ActivityMetric; at: number; role_id: string }
export interface LevelsView { counting: boolean; levels: LevelTier[] }
export interface LeaderboardEntry { user_id: string; counted_messages: number; voice_seconds: number; active_days: number }

const nonNeg = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : 0);

export function normaliseMe(raw: unknown): ActivityMe {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    return {
        counted_messages: nonNeg(r.counted_messages), voice_seconds: nonNeg(r.voice_seconds), active_days: nonNeg(r.active_days),
        opted_out: r.opted_out === true, counting: r.counting === true, pending_migration: r.pending_migration === true,
    };
}
export function normaliseLevels(raw: unknown): LevelsView {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const list = Array.isArray(r.levels) ? r.levels : [];
    const levels: LevelTier[] = [];
    for (const l of list) {
        const x = (l && typeof l === 'object' ? l : {}) as Record<string, unknown>;
        if (isMetric(x.metric) && typeof x.at === 'number' && Number.isFinite(x.at) && x.at >= AT_MIN && typeof x.role_id === 'string' && x.role_id) levels.push({ metric: x.metric, at: x.at, role_id: x.role_id });
    }
    return { counting: r.counting === true, levels: sortTiers(levels) };
}
export function normaliseLeaderboard(raw: unknown): LeaderboardEntry[] {
    const list = Array.isArray((raw as { entries?: unknown } | null)?.entries) ? (raw as { entries: unknown[] }).entries : [];
    const out: LeaderboardEntry[] = [];
    for (const e of list) {
        const x = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>;
        if (typeof x.user_id === 'string' && x.user_id) out.push({ user_id: x.user_id, counted_messages: nonNeg(x.counted_messages), voice_seconds: nonNeg(x.voice_seconds), active_days: nonNeg(x.active_days) });
    }
    return out;
}

export function sortTiers<T extends { metric: ActivityMetric; at: number }>(t: readonly T[]): T[] {
    return [...t].sort((a, b) => METRIC_ORDER.indexOf(a.metric) - METRIC_ORDER.indexOf(b.metric) || a.at - b.at);
}

// ── Time zone for the "active day" ──────────────────────────────────────────────────────────────────

export const TZ_MAX_CHARS = 64;
/** The server stores any string up to 64 characters; the page only offers real IANA names so the boundary is the one the manager means. */
export function tzProblem(tz: string, known: readonly string[]): string | null {
    if (!tz.trim()) return 'Pick a time zone.';
    if (tz.length > TZ_MAX_CHARS) return 'That time zone name is too long.';
    if (!known.includes(tz)) return 'That is not a time zone this app knows.';
    return null;
}

// ── Excluded channels ───────────────────────────────────────────────────────────────────────────────

export const EXCLUDED_MAX = 50;
/** Add / remove one channel, capped at the server's limit. Ignores a duplicate. */
export function toggleExcluded(ids: readonly string[], id: string): string[] {
    if (ids.includes(id)) return ids.filter(x => x !== id);
    return ids.length >= EXCLUDED_MAX ? [...ids] : [...ids, id];
}
/** Excluded ids that no longer exist (a deleted channel) are dropped before saving so the picker never shows "a deleted channel". */
export const pruneExcluded = (ids: readonly string[], channelIds: readonly string[]): string[] => {
    const have = new Set(channelIds.map(c => c.toLowerCase()));
    return ids.filter(i => have.has(i.toLowerCase()));
};
export function excludedWords(ids: readonly string[], channelName: (id: string) => string): string {
    if (ids.length === 0) return i18n.t('Every channel counts.');
    if (ids.length <= 2) return i18n.t('Not counted in {map}.', { map: ids.map(i => `#${channelName(i)}`).join(' or ') });
    return i18n.t('Not counted in {count} channels.', { count: ids.length });
}

// ── Levels as automations ───────────────────────────────────────────────────────────────────────────

export interface LevelDraft { metric: ActivityMetric; at: number; role_id: string }
export interface LevelRow extends LevelTier {
    /** The automation behind it. */
    id: string; version: number; name: string; status: 'live' | 'test' | 'paused' | 'off';
    pausedWhy: string | null; mode: 'on' | 'test'; enabled: boolean;
}

/** A level is the SINGLE shape of automation this panel owns: activity_threshold with one add_role action and no conditions (never a v2 document). */
export function isLevelAutomation(doc: AnyAutomationDoc | undefined | null): doc is AutomationDoc {
    if (!doc || isAutomationV2(doc) || doc.trigger?.kind !== 'activity_threshold') return false;
    return doc.actions.length === 1 && doc.actions[0].type === 'add_role' && doc.conditions.length === 0;
}

export const levelName = (metric: ActivityMetric, at: number): string => i18n.t('Level: {metric}', { metric: metricAmount(metric, at) });

/** The stored document. New levels start as "Test only": they record who WOULD get the role and change nothing until turned on. */
export function levelDoc(d: LevelDraft, mode: 'on' | 'test' = 'test'): AutomationDoc {
    return {
        schema: AUTOMATION_SCHEMA, name: levelName(d.metric, d.at), category: 'activity', enabled: true, mode,
        trigger: { kind: 'activity_threshold', metric: d.metric, at: d.at }, conditions: [], actions: [{ type: 'add_role', role_id: d.role_id }],
    };
}

export const LEVEL_STATUS_WORD: Record<LevelRow['status'], string> = { get live() { return i18n.t('On'); }, get test() { return i18n.t('Test only'); }, get paused() { return i18n.t('Paused'); }, get off() { return i18n.t('Off'); } };

export function levelsFromRows(rows: readonly AutomationRowView[]): LevelRow[] {
    const out: LevelRow[] = [];
    for (const r of rows) {
        const d = r.automation;
        if (!isLevelAutomation(d)) continue;
        const t = d.trigger as { metric: string; at: number };
        const a = d.actions[0] as { role_id: string };
        if (!isMetric(t.metric)) continue;
        const status: LevelRow['status'] = r.paused_reason ? 'paused' : !r.enabled ? 'off' : r.mode === 'test' ? 'test' : 'live';
        out.push({ id: r.id, version: r.version, name: r.name, metric: t.metric, at: t.at, role_id: a.role_id, status, pausedWhy: r.paused_reason, mode: r.mode, enabled: r.enabled });
    }
    return sortTiers(out);
}

/** "200", "1,000" or "1000" to a whole number in range, else null. Never rounds. */
export function parseAt(text: string): number | null {
    const t = text.trim().replace(/,/g, '');
    if (!/^\d+$/.test(t)) return null;
    const n = Number(t);
    return n >= AT_MIN && n <= AT_MAX ? n : null;
}

export interface LevelContext {
    roles: readonly RoleLite[];
    existing: readonly LevelRow[];
    /** When editing: the automation being changed (it may keep its own number). */
    ignoreId?: string;
    /** `used.total >= limits.automations` from the list answer. */
    atCap?: boolean;
}

/** The first plain sentence that stops this level from being saved, or null. The API re-checks everything (roles, danger, cycles). */
export function levelProblem(d: LevelDraft, ctx: LevelContext): string | null {
    if (!isMetric(d.metric)) return 'Pick what to count.';
    if (!Number.isInteger(d.at) || d.at < AT_MIN || d.at > AT_MAX) return `Enter a whole number from ${AT_MIN} to ${AT_MAX.toLocaleString('en-US')}.`;
    if (!d.role_id) return 'Pick the role this level gives.';
    const role = ctx.roles.find(r => r.role_id.toLowerCase() === d.role_id.toLowerCase());
    if (!role) return 'That role no longer exists in this server.';
    if (role.is_everyone) return '@everyone is given to everybody already.';
    if (roleIsDangerous(role)) return 'That role carries a powerful permission, so it can never be handed out automatically.';
    if (ctx.existing.some(l => l.id !== ctx.ignoreId && l.metric === d.metric && l.at === d.at)) return `There is already a level at ${metricAmount(d.metric, d.at)}.`;
    if (!ctx.ignoreId && ctx.atCap) return 'This server already has the most automations it can have. Delete one first.';
    const v = validateAutomation(levelDoc(d));
    return v.ok ? null : v.errors[0]?.message ?? 'That is not a valid level.';
}

export const MAX_LEVELS = AUTOMATION_LIMITS.automations;

/** One sentence for a stored level: "At 200 messages give Regular". */
export const levelSentence = (l: LevelTier, roleName: (id: string) => string): string => `At ${metricAmount(l.metric, l.at)} give ${roleName(l.role_id)}`;

/** Where the level stands, in words: the test-first honesty and the backfill promise. */
export function levelStateWords(l: Pick<LevelRow, 'status' | 'pausedWhy'>): string {
    switch (l.status) {
        case 'live': return 'On. Members who already have this much get the role within a few minutes.';
        case 'test': return 'Test only. It records who would get the role and changes nothing yet.';
        case 'paused': return l.pausedWhy ? 'Paused. Open Automations to see why.' : 'Paused.';
        default: return i18n.t('Off.');
    }
}

export const BACKFILL_NOTE = i18n.msg('When a level is turned on, members who already have enough get the role within a few minutes.');

/** The page's own live-state sentence. */
export function activityLiveWords(a: { enabled: boolean; leaderboard: boolean; tz: string }, levels: readonly LevelRow[]): string {
    if (!a.enabled) return i18n.t('Off. Nothing is counted and no level roles are given.');
    const on = levels.filter(l => l.status === 'live').length;
    const test = levels.filter(l => l.status === 'test').length;
    const lv = levels.length === 0 ? 'no levels yet' : `${on} level${on === 1 ? '' : 's'} on${test ? `, ${test} in test` : ''}`;
    return (a.leaderboard ? i18n.t('Counting is on (days change at midnight in {tz}), {lv}, leaderboard on.', { tz: a.tz, lv }) : i18n.t('Counting is on (days change at midnight in {tz}), {lv}, leaderboard off.', { tz: a.tz, lv }));
}

// ── Request bodies ──────────────────────────────────────────────────────────────────────────────────

export const createLevelBody = (d: LevelDraft) => ({ automation: levelDoc(d, 'test') });
/** Edit a level: the document with the new numbers and a fresh name, mode and on/off kept, saved against the version we saw. */
export function updateLevelBody(row: Pick<LevelRow, 'version' | 'mode' | 'enabled'>, d: LevelDraft) {
    return { automation: { ...levelDoc(d, row.mode), enabled: row.enabled }, expected_version: row.version };
}
/** "Turn on" from Test only (or back to Test only): the same level with a new mode, saved against the version we saw. */
export function levelModeBody(row: Pick<LevelRow, 'version' | 'metric' | 'at' | 'role_id'>, mode: 'on' | 'test') {
    return { automation: levelDoc({ metric: row.metric, at: row.at, role_id: row.role_id }, mode), expected_version: row.version };
}
export const memberPrefBody = (counting: boolean) => ({ counting });

// ── Progress (member side) ──────────────────────────────────────────────────────────────────────────

export interface MetricProgress {
    metric: ActivityMetric;
    /** The member's number in this metric's own unit (voice in hours, fractional). */
    value: number;
    reached: LevelTier[];
    next: (LevelTier & { remaining: number }) | null;
    /** 0 to 100, from the last level reached (or zero) to the next. */
    pct: number;
}

export const voiceHours = (seconds: number): number => seconds / 3600;
const valueFor = (metric: ActivityMetric, me: Pick<ActivityMe, 'counted_messages' | 'voice_seconds' | 'active_days'>): number =>
    metric === 'messages' ? me.counted_messages : metric === 'voice_hours' ? voiceHours(me.voice_seconds) : me.active_days;

/** Per metric that has levels: what is reached, what is next and how far. The server's rule is "value >= at". */
export function progressOf(me: Pick<ActivityMe, 'counted_messages' | 'voice_seconds' | 'active_days'>, levels: readonly LevelTier[]): MetricProgress[] {
    const out: MetricProgress[] = [];
    for (const metric of METRIC_ORDER) {
        const tiers = sortTiers(levels.filter(l => l.metric === metric));
        if (tiers.length === 0) continue;
        const value = valueFor(metric, me);
        const reached = tiers.filter(t => value >= t.at);
        const nextTier = tiers.find(t => value < t.at) ?? null;
        const base = reached.length ? reached[reached.length - 1].at : 0;
        const pct = nextTier ? Math.max(0, Math.min(100, Math.floor(((value - base) / (nextTier.at - base)) * 100))) : 100;
        out.push({ metric, value, reached, next: nextTier ? { ...nextTier, remaining: nextTier.at - value } : null, pct });
    }
    return out;
}

/**
 * "2 messages", "25 voice minutes", "1.5 voice hours": the member's own total, readable. Under an hour voice reads in minutes (a quarter
 * of an hour of talking is never "0.3 voice hours"); an hour and over reads in hours with one decimal only when needed.
 */
export function totalWords(metric: ActivityMetric, value: number): string {
    if (metric === 'voice_hours') {
        const minutes = Math.round(value * 60);
        if (minutes < 60) return i18n.t('{minutes, plural, one {# voice minute} other {# voice minutes}}', { minutes });
        const h = Math.round(value * 10) / 10;
        return i18n.t('{h2, plural, one {{h} voice hour} other {{h} voice hours}}', { h: num(h), h2: h });
    }
    return metricAmount(metric, value);
}

/** "Next level at 200 messages: 38 to go, gives Regular." or the top-of-ladder sentence. */
export function nextLevelWords(p: MetricProgress, roleName: (id: string) => string): string {
    if (!p.next) return i18n.t('You have reached the last level for {value2}.', { value2: NOUN[p.metric][1] });
    const left = p.metric === 'voice_hours' ? `${Math.ceil(p.next.remaining * 10) / 10} to go` : `${num(Math.ceil(p.next.remaining))} to go`;
    return i18n.t('Next level at {metric}: {left}, gives {roleName}.', { metric: metricAmount(p.metric, p.next.at), left, roleName: roleName(p.next.role_id) });
}

// ── Milestones (member side) ────────────────────────────────────────────────────────────────────────

/**
 * What happens at each milestone, for the member page. A milestone is a level tier the server switched on (`GET activity/levels`):
 * the ONLY effect a member can be shown is the role it gives, because that read returns nothing else of the automation behind it
 * (an automation may also send a notice, but the member read does not say so, and this page never promises what it cannot see).
 * `reached` is null when the member is not counted (opted out): there is nothing to measure them against.
 */
export interface MilestoneRow { key: string; metric: ActivityMetric; at: number; amount: string; role_id: string; reached: boolean | null }
export function milestoneRows(levels: readonly LevelTier[], me: Pick<ActivityMe, 'counted_messages' | 'voice_seconds' | 'active_days' | 'opted_out'> | null): MilestoneRow[] {
    return sortTiers(levels).map(l => ({
        key: `${l.metric}:${l.at}:${l.role_id}`, metric: l.metric, at: l.at, amount: metricAmount(l.metric, l.at), role_id: l.role_id,
        reached: !me || me.opted_out ? null : valueFor(l.metric, me) >= l.at,
    }));
}
/** "You get the Regular role." */
export const milestoneEffect = (roleName: string): string => `You get the ${roleName} role.`;

// ── Leaderboard ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The rows to rank. A member who opted out is never on the board (the server leaves them out); their own row is also dropped here in
 * case an older server, or a moment-old answer from before the switch, still has it.
 */
export function boardWithoutMe(entries: readonly LeaderboardEntry[], myId: string | null, optedOut: boolean): LeaderboardEntry[] {
    if (!optedOut || !myId) return [...entries];
    const me = myId.toLowerCase();
    return entries.filter(e => e.user_id.toLowerCase() !== me);
}

/** The member page's switch: what the board ranks by, as the tab reads and as the API's `?by=` spells it. */
export const BOARD_TABS: ReadonlyArray<{ value: ActivityMetric; label: string; by: 'messages' | 'voice' | 'days' }> = [
    { value: 'messages', get label() { return i18n.t('Messages'); }, by: 'messages' },
    { value: 'voice_hours', get label() { return i18n.t('Voice'); }, by: 'voice' },
    { value: 'active_days', get label() { return i18n.t('Active days'); }, by: 'days' },
];
export const boardBy = (metric: ActivityMetric): 'messages' | 'voice' | 'days' => BOARD_TABS.find(t => t.value === metric)?.by ?? 'messages';

/** One measure of a member's totals, in that measure's own unit (voice in hours). */
export const metricOf = (metric: ActivityMetric, e: Pick<LeaderboardEntry, 'counted_messages' | 'voice_seconds' | 'active_days'>): number =>
    metric === 'messages' ? e.counted_messages : metric === 'voice_hours' ? voiceHours(e.voice_seconds) : e.active_days;

/**
 * A number set large with its unit beside it: "4,210" "messages", "61.5" "hours", "24" "min", "1" "day". Voice under an hour reads in
 * minutes (never "0.3 hours"); an hour and over in hours with one decimal only when needed.
 */
export function bigNumber(metric: ActivityMetric, value: number): { big: string; unit: string } {
    if (metric === 'voice_hours') {
        const minutes = Math.round(value * 60);
        if (minutes < 60) return { big: num(minutes), unit: 'min' };
        const h = Math.round(value * 10) / 10;
        return { big: num(h), unit: h === 1 ? 'hour' : 'hours' };
    }
    const n = Math.round(value);
    return { big: num(n), unit: metric === 'messages' ? (n === 1 ? 'message' : 'messages') : (n === 1 ? 'day' : 'days') };
}

export interface BoardRow {
    /** 1-based; members level on the ranked measure share a rank. 0 = not ranked (my own row before anything is counted). */
    rank: number;
    user_id: string;
    name: string;
    value: number;
    big: string;
    unit: string;
    /** Bar length against the top of the board, 0 to 100 (a member with anything at all shows at least a sliver). */
    pct: number;
    mine: boolean;
    /** All three totals in words, for the row's tooltip and screen readers. */
    detail: string;
}

const detailOf = (e: Pick<LeaderboardEntry, 'counted_messages' | 'voice_seconds' | 'active_days'>): string =>
    `${metricAmount('messages', e.counted_messages)}, ${totalWords('voice_hours', voiceHours(e.voice_seconds))}, ${metricAmount('active_days', e.active_days)}`;

/**
 * Rank the board by one measure. The server already sorts by what was asked; sorting again here (stable, so the server's tie order holds)
 * keeps the view right against an older server that only ranks by messages. Members level on that measure share a rank.
 * `nameOf` is the member lookup; unknown people read "Member".
 */
export function rankBoard(entries: readonly LeaderboardEntry[], metric: ActivityMetric, nameOf: (userId: string) => string | null, myId: string | null): BoardRow[] {
    const sorted = entries.map((e, i) => ({ e, i, v: metricOf(metric, e) })).sort((a, b) => b.v - a.v || a.i - b.i);
    const top = sorted[0]?.v ?? 0;
    const me = myId?.toLowerCase() ?? null;
    let prevV = Number.NaN; let prevRank = 0;
    return sorted.map(({ e, v }, i) => {
        const rank = v === prevV ? prevRank : i + 1;
        prevV = v; prevRank = rank;
        const { big, unit } = bigNumber(metric, v);
        return {
            rank, user_id: e.user_id, name: nameOf(e.user_id) ?? i18n.t('Member'), value: v, big, unit,
            pct: top > 0 ? (v > 0 ? Math.max(3, Math.round((v / top) * 100)) : 0) : 0,
            mine: me !== null && e.user_id.toLowerCase() === me, detail: detailOf(e),
        };
    });
}

/** What a member with nothing counted yet reads on the board, in place of a row that does not exist. */
export const BOARD_NOTHING_YET = i18n.msg('You have not posted yet');

/**
 * The member's own row, with zeros, when the board has none for them (they have not been counted yet). Only ever THEIR row: other members with
 * nothing counted are never added. Null when they are already on the board, opted out, or unknown. `rank` is 0: they are not ranked yet.
 */
export function ownEmptyRow(rows: readonly BoardRow[], metric: ActivityMetric, myId: string | null, myName: string, optedOut: boolean): BoardRow | null {
    if (!myId || optedOut || rows.some(r => r.mine)) return null;
    const { big, unit } = bigNumber(metric, 0);
    return { rank: 0, user_id: myId, name: myName, value: 0, big, unit, pct: 0, mine: true, detail: detailOf({ counted_messages: 0, voice_seconds: 0, active_days: 0 }) };
}

/**
 * The one line under my own pinned row: how far to the next person up, in the board's measure. "You lead the board." at the top,
 * "Level with mira for 2nd." when tied, "112 messages to pass elena." otherwise. Null when I am not on the board.
 */
export function chaseWords(rows: readonly BoardRow[], metric: ActivityMetric): string | null {
    const i = rows.findIndex(r => r.mine);
    if (i < 0) return null;
    const mine = rows[i];
    if (mine.rank === 1 && !rows.some(r => !r.mine && r.rank === 1)) return i18n.t('You lead the board.');
    const level = rows.find(r => !r.mine && r.rank === mine.rank);
    if (level) return i18n.t('Level with {levelName} for {rank}.', { levelName: level.name, rank: ordinal(mine.rank) });
    const ahead = [...rows.slice(0, i)].reverse().find(r => r.value > mine.value);
    if (!ahead) return null;
    const gap = ahead.value - mine.value;
    const left = metric === 'voice_hours'
        ? (gap < 1 ? `${Math.max(1, Math.ceil(gap * 60))} voice ${Math.ceil(gap * 60) === 1 ? 'minute' : 'minutes'}` : `${Math.ceil(gap * 10) / 10} voice hours`)
        : metricAmount(metric, Math.floor(gap) + 1);
    return i18n.t('{left} to pass {aheadName}.', { left, aheadName: ahead.name });
}

/** 1st, 2nd, 3rd, 4th ... 11th, 12th, 13th, 21st. */
export function ordinal(n: number): string {
    const t = n % 100;
    if (t >= 11 && t <= 13) return `${n}th`;
    return `${n}${n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th'}`;
}

/**
 * What switching counting ON sends. A server whose time zone was never set on purpose counts its days in the owner's own zone (this device's),
 * not UTC; one that was set keeps what it has. The server checks the zone against the platform's list and keeps the "chosen" mark itself.
 */
export function switchOnPatch(cur: { tz: string; tz_chosen?: boolean }, deviceTz: string): { enabled: true; tz?: string } {
    return cur.tz_chosen === true || !deviceTz ? { enabled: true } : { enabled: true, tz: deviceTz };
}

// ── Errors ──────────────────────────────────────────────────────────────────────────────────────────

export type ActivityErrKind = AutoError['kind'] | 'disabled';
export interface ActivityError { kind: ActivityErrKind; message: string; code: string }
interface ErrShape { response?: { status?: number } }

/** The leaderboard answers 404 when the server has it off: that is a state, not a failure. */
export function mapLeaderboardError(e: unknown): ActivityError {
    if ((e as ErrShape)?.response?.status === 404) return { kind: 'disabled', code: 'NOT_FOUND', message: i18n.tDynamic(BOARD_PRIVATE) };
    const m = mapAutomationError(e, i18n.t('The leaderboard did not load.'));
    return m.kind === 'rate' ? { ...m, message: i18n.t('Slow down a little. Try again in a minute.') } : { ...m, message: m.kind === 'other' ? i18n.t('The leaderboard did not load.') : m.message };
}
export function mapPrefError(e: unknown): AutoError {
    return mapAutomationError(e, i18n.t('That did not save. Check your connection and try again.'));
}
export const mapActivitySaveError = (e: unknown): AutoError => mapSettingsError(e);

/** The sentence under "Stop counting activity?": plainly what is deleted (how many members' totals) and that it cannot be undone. */
export function stopCountingMessage(members: number | null): string {
    const who = members === null ? "every member's totals" : members === 0 ? 'the totals (no member has any yet)' : `the totals of ${members} ${members === 1 ? 'member' : 'members'}`;
    return i18n.t('This deletes {who}: messages, voice hours and active days. It cannot be undone. The leaderboard switches off too, and comes back if you turn counting on again. Levels already given stay as they are.', { who });
}
export function mapLevelError(e: unknown): AutoError { return mapAutomationError(e, i18n.t('That level did not save. Check your connection and try again.')); }

/** The quiet line on the leaderboard for a member who opted out (the board itself still shows, without them). */
/** Counting is on but the leaderboard is off: say so, so members are not left guessing. */
export const BOARD_PRIVATE = i18n.msg('This server keeps its leaderboard private.');
export const BOARD_NOT_COUNTED = i18n.msg('You are not counted, so you are not on the leaderboard.');

export const MEMBER_PRIVACY = i18n.msg('Only totals are kept: how many messages, how many hours in voice and how many days active. Never what you wrote, when, or where. Turn this off and your totals here are deleted.');
