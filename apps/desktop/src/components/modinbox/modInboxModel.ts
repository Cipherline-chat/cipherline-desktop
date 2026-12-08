/**
 * Mod inbox model (docs/design/moderation-ux/SPEC.md 5.9, 2.8): the item shapes, how the four sources become one
 * ordered list, filter counts, who may do what, and the keyboard map. Pure (no React, no I/O): unit-tested in
 * modInboxModel.test.ts. Every permission is enforced again by the API; this only decides what to SHOW.
 *
 * Sources (all ids and metadata, never message text):
 *  - reports            GET servers/:sid/reports            (persisted; anonymous reporter)
 *  - filter alerts      GET servers/:sid/mod-alerts         (persisted; a member's app hid a message under a rule)
 *  - join requests      GET servers/:sid/join-requests      (persisted; shown as ONE "N people waiting" item)
 *  - safety alerts      gateway pokes (honeypot_trip, join_check, raid_detected, antinuke, automation_alert):
 *                       NOT persisted by the API, so they live for this session only (modInboxSessionStore).
 *  - appeals            GET servers/:sid/appeals            (persisted; sealed to the drop box, opened on this device by the pane)
 */
import { Permissions, hasPermission } from '@cipherline/shared';
import type { ModAction } from '../server/moderate/moderateModel';
import { availableActions } from '../server/moderate/moderateModel';
import { categoryLabel } from '../../utils/modReports';
import type { JoinRequestRow } from '../../utils/safety';
import type { AppealRow } from '../../utils/modAppeals/appealApi';
import * as i18n from '../../i18n';

export type InboxKind = 'report' | 'automod' | 'join' | 'safety' | 'appeal';
export type InboxFilter = 'all' | 'report' | 'automod' | 'join' | 'safety' | 'appeal' | 'done';

export const FILTERS: ReadonlyArray<{ id: InboxFilter; label: string }> = [
    { id: 'all', get label() { return i18n.t('Everything'); } },
    { id: 'report', get label() { return i18n.t('Reports'); } },
    { id: 'automod', get label() { return i18n.t('Filter alerts'); } },
    { id: 'join', get label() { return i18n.t('Join requests'); } },
    { id: 'safety', get label() { return i18n.t('Safety alerts'); } },
    { id: 'appeal', get label() { return i18n.t('Appeals'); } },
    { id: 'done', get label() { return i18n.t('Done'); } },
];

export interface ReportRow {
    id: string; channel_id: string | null; channel_name: string | null; message_id: string | null;
    target_user_id: string | null; target_username: string | null; target_discriminator?: number | string | null;
    category: string; status: 'open' | 'resolved' | 'dismissed';
    claimed_by: string | null; claimed_by_username: string | null;
    created_at: string; resolved_at: string | null; other_reports: number;
}

/**
 * `automod` (newer APIs, moderation 5.3): what the moderators' automod devices are doing with the flag. `confirmed` = a device checked it
 * and the rules DO catch it, with nothing set to happen automatically; `checking` = a device holds it now; `waiting` = no device has taken
 * it yet (none online, or none can see the channel); `needs_person` = devices tried and could not check it. Absent on an API without it.
 */
export type AutomodState = 'confirmed' | 'checking' | 'waiting' | 'needs_person';
export interface ModAlertRow { id: string; channel_id: string; message_id: string; flags: number; status: string; first_at: string; last_at: string; automod?: AutomodState }

const AUTOMOD_STATES: readonly AutomodState[] = ['confirmed', 'checking', 'waiting', 'needs_person'];
/** Only a state this app knows; anything else reads as absent (never guessed at). */
export function automodStateOf(a: Pick<ModAlertRow, 'automod'>): AutomodState | null {
    return AUTOMOD_STATES.includes(a.automod as AutomodState) ? a.automod as AutomodState : null;
}

/** The short label on the row, and the sentence in the detail card. */
export function automodStateCopy(state: AutomodState): { short: string; line: string } {
    switch (state) {
        case 'confirmed': return { short: 'Confirmed by automod', line: "Automod checked it on a moderator's device: your rules do catch this message. Nothing was set to happen automatically, so it's your call." };
        case 'checking': return { short: 'Automod is checking', line: "Automod is checking it on a moderator's device right now." };
        case 'waiting': return { short: 'Waiting for automod', line: "Waiting for automod: no moderator's device with automod switched on has picked it up yet. It runs as soon as one is open." };
        case 'needs_person': return { short: 'Needs a person', line: "Automod couldn't check this one (a moderator's device couldn't open the message). Please take a look yourself." };
    }
}

/** A gateway-only alert kept for this session. */
export interface SessionAlert {
    id: string; serverId: string; kind: SessionAlertKind; at: number;
    userId: string | null; channelId: string | null; action: string | null; check: string | null;
    applied: boolean | null; blocked: boolean | null; joins: number | null; code: string | null;
    /** The stored row behind it (`server_safety_alerts.id`), when the API could persist it. Closing it calls the dismiss route. */
    rowId?: string | null;
    /** Flood / reaction spam: the rule was in Test only mode, and how many posts tripped it. */
    test?: boolean | null; count?: number | null;
    /** automation_alert: which automation sent it, and (when a report being filed started the run) which report. Ids only. */
    automationId?: string | null; reportId?: string | null;
}
export type SessionAlertKind = 'honeypot_trip' | 'join_check' | 'raid_detected' | 'antinuke' | 'automation_alert' | 'lockdown_started' | 'flood' | 'reaction_spam';
export const SESSION_ALERT_KINDS: readonly SessionAlertKind[] = ['honeypot_trip', 'join_check', 'raid_detected', 'antinuke', 'automation_alert', 'lockdown_started', 'flood', 'reaction_spam'];

export type InboxSource =
    | { kind: 'report'; report: ReportRow }
    | { kind: 'automod'; alert: ModAlertRow }
    | { kind: 'join'; requests: JoinRequestRow[] }
    | { kind: 'safety'; alert: SessionAlert }
    | { kind: 'appeal'; appeal: AppealRow };

export type TagTone = 'report' | 'filter' | 'join' | 'safety' | 'appeal';

export interface InboxItem {
    key: string;
    kind: InboxKind;
    /** ms epoch of the latest activity (list order, newest first). */
    at: number;
    /**
     * When the item last had NEW activity, for read / unread (modInboxRows.ts), when that differs from `at`: an open report
     * takes the newest open report about the same message (or member), so a second report brings the first back as unread.
     */
    activityAt?: number;
    title: string;
    sub: string;
    tag: { label: string; tone: TagTone };
    /** "Report x3": how many people reported / apps flagged / joiners waiting. */
    count: number;
    memberId: string | null;
    memberName: string | null;
    channelId: string | null;
    channelName: string | null;
    messageId: string | null;
    claimedBy: string | null;
    done: boolean;
    src: InboxSource;
}

export interface Names {
    channel: (id: string | null | undefined) => string | null;
    member: (id: string | null | undefined) => string | null;
    /** An automation's name, when this device could load the automations list (managers only). Absent / null = unknown. */
    automation?: (id: string | null | undefined) => string | null;
}

const ms = (iso: string | null | undefined): number => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(t) ? t : 0;
};

export function reportItem(r: ReportRow, names: Names): InboxItem {
    const member = r.target_username ?? names.member(r.target_user_id);
    const channel = r.channel_name ?? names.channel(r.channel_id);
    const done = r.status !== 'open';
    return {
        key: `report:${r.id}`, kind: 'report', at: ms(done ? (r.resolved_at ?? r.created_at) : r.created_at),
        title: member ?? i18n.t('A member'),
        sub: `${categoryLabel(r.category)}${channel ? ` · #${channel}` : ''}`,
        tag: { label: r.other_reports > 0 ? i18n.t('Report x{count}', { count: r.other_reports + 1 }) : i18n.t('Report'), tone: 'report' },
        count: r.other_reports + 1,
        memberId: r.target_user_id, memberName: member, channelId: r.channel_id, channelName: channel, messageId: r.message_id,
        claimedBy: r.status === 'open' ? r.claimed_by_username : null, done, src: { kind: 'report', report: r },
    };
}

export function automodItem(a: ModAlertRow, names: Names): InboxItem {
    const channel = names.channel(a.channel_id);
    return {
        key: `automod:${a.id}`, kind: 'automod', at: ms(a.last_at),
        title: i18n.t('A rule hid a message'),
        sub: (channel ? (automodStateOf(a) ? i18n.t('{flags, plural, one {\'#\'{channel} · {short}} other {\'#\'{channel} · flagged on # devices · {short}}}', { channel, short: automodStateCopy(automodStateOf(a)!).short, flags: a.flags }) : i18n.t('{flags, plural, one {\'#\'{channel}} other {\'#\'{channel} · flagged on # devices}}', { channel, flags: a.flags })) : (automodStateOf(a) ? i18n.t('{flags, plural, one {A channel · {short}} other {A channel · flagged on # devices · {short}}}', { short: automodStateCopy(automodStateOf(a)!).short, flags: a.flags }) : i18n.t('{flags, plural, one {A channel} other {A channel · flagged on # devices}}', { flags: a.flags }))),
        tag: { label: i18n.t('Filter'), tone: 'filter' }, count: a.flags,
        memberId: null, memberName: null, channelId: a.channel_id, channelName: channel, messageId: a.message_id,
        claimedBy: null, done: false, src: { kind: 'automod', alert: a },
    };
}

/** All pending join requests as ONE item (SPEC 5.9: "3 people waiting to join"). Null when nobody waits. */
export function joinItem(requests: readonly JoinRequestRow[]): InboxItem | null {
    const rows = requests.filter(r => r.status === 'pending');
    if (!rows.length) return null;
    const names = rows.map(r => r.username ?? 'Someone');
    const shown = names.slice(0, 3).join(', ') + (names.length > 3 ? `, +${names.length - 3}` : '');
    return {
        key: 'join:all', kind: 'join', at: Math.max(...rows.map(r => ms(r.created_at))),
        title: i18n.t('{count, plural, one {1 person waiting to join} other {# people waiting to join}}', { count: rows.length }),
        sub: shown, tag: { label: i18n.t('Join'), tone: 'join' }, count: rows.length,
        memberId: null, memberName: null, channelId: null, channelName: null, messageId: null,
        claimedBy: null, done: false, src: { kind: 'join', requests: rows },
    };
}

const APPEAL_ABOUT: Record<string, string> = { ban: 'a ban', timeout: 'a timeout' };

/** An appeal: who, which case, what it was about. NEVER the text (it is sealed; the pane opens it on this device). */
export function appealItem(a: AppealRow, names: Names): InboxItem {
    const member = a.targetName ?? names.member(a.targetUserId);
    const done = a.status !== 'pending';
    return {
        key: `appeal:${a.id}`, kind: 'appeal', at: done ? (a.decidedAt ?? a.createdAt) : a.createdAt,
        title: i18n.t('{count} appealed', { count: member ?? 'A member' }),
        sub: i18n.t('{count} · Case #{caseNumber}', { count: APPEAL_ABOUT[a.caseAction] ?? 'An action', caseNumber: a.caseNumber }),
        tag: { label: i18n.t('Appeal'), tone: 'appeal' }, count: 1,
        memberId: a.targetUserId, memberName: member, channelId: null, channelName: null, messageId: null,
        claimedBy: null, done, src: { kind: 'appeal', appeal: a },
    };
}

const CHECK_LABEL: Record<string, string> = {
    get account_age() { return i18n.t('a new account'); }, get default_avatar() { return i18n.t('a default avatar'); }, get no_avatar() { return i18n.t('no avatar'); }, get username() { return i18n.t('the username'); }, get email() { return i18n.t('an unverified email'); },
};

/** Which automation sent an alert: its name when this device knows it (a manager loaded the list), else a plain fallback. */
export function automationLabel(a: Pick<SessionAlert, 'automationId'>, names: Names): string {
    const n = a.automationId ? names.automation?.(a.automationId) : null;
    return n ? `"${n}"` : i18n.t('An automation');
}

export function safetyItem(a: SessionAlert, names: Names): InboxItem {
    const member = names.member(a.userId);
    const channel = names.channel(a.channelId);
    let title: string; let sub: string;
    switch (a.kind) {
        case 'honeypot_trip':
            title = `${member ?? 'Someone'} posted in the trap channel`;
            sub = `${channel ? `#${channel} · ` : ''}${a.applied === false ? 'Nothing could be applied' : a.action ? `${a.action} applied` : 'Handled automatically'}`;
            break;
        case 'join_check':
            title = `${member ?? 'A new member'} was held by a join check`;
            sub = a.check ? `Flagged for ${CHECK_LABEL[a.check] ?? a.check.replace(/_/g, ' ')}` : 'A join check matched';
            break;
        case 'raid_detected':
            title = 'Lots of people joined at once';
            sub = a.joins != null ? `${a.joins} joins in the last minute` : 'A possible raid';
            break;
        case 'antinuke':
            title = 'A moderator went over an action limit';
            sub = `${a.action ? a.action.replace(/_/g, ' ') : 'A protected action'}${a.blocked ? ' · blocked' : ''}`;
            break;
        case 'lockdown_started':
            title = a.code === 'auto' ? 'Raid protection started a lockdown' : 'A lockdown was started';
            sub = 'Joins and chat are restricted until it ends';
            break;
        case 'flood':
            title = `${member ?? 'Someone'} sent messages too fast`;
            sub = `${channel ? `#${channel} · ` : ''}${a.test ? 'Test only, nothing was done' : a.applied ? 'Timed out' : 'Mods told'}${a.count != null ? ` · ${a.count} messages` : ''}`;
            break;
        case 'reaction_spam':
            title = `${member ?? 'Someone'} reacted too fast`;
            sub = `${channel ? `#${channel} · ` : ''}${a.test ? 'Test only, nothing was done' : a.applied ? 'Timed out' : 'Mods told'}${a.count != null ? ` · ${a.count} reactions` : ''}`;
            break;
        default:
            title = `${automationLabel(a, names)} needs a look`;
            {
                // The alert's code can itself be "report" ("from a report · report"): say it once.
                const codeWord = a.code ? a.code.replace(/_/g, ' ') : '';
                const dup = !!a.reportId && /^(from a )?report(ed)?$/i.test(codeWord);
                sub = `${member ? `About ${member}` : 'Tell mods'}${a.reportId ? ' · from a report' : ''}${codeWord && !dup ? ` · ${codeWord}` : ''}`;
            }
    }
    return {
        key: `safety:${a.id}`, kind: 'safety', at: a.at, title, sub, tag: { label: i18n.t('Safety'), tone: 'safety' }, count: 1,
        memberId: a.userId, memberName: member, channelId: a.channelId, channelName: channel, messageId: null,
        claimedBy: null, done: false, src: { kind: 'safety', alert: a },
    };
}

export interface InboxInputs {
    reports: readonly ReportRow[];
    alerts: readonly ModAlertRow[];
    joins: readonly JoinRequestRow[];
    session: readonly SessionAlert[];
    /** Appeals, pending and decided (the pending ones are open items, the decided ones are Done). Optional: older callers omit it. */
    appeals?: readonly AppealRow[];
    /** Reports already resolved or dismissed (the "Done" filter). */
    doneReports: readonly ReportRow[];
}

/** Newest first; ties keep a stable order by key. */
export function sortItems(items: readonly InboxItem[]): InboxItem[] {
    return [...items].sort((a, b) => (b.at - a.at) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Reports about the same message (or, with no message, the same member) are one thread: the API's `other_reports` grouping. */
const reportThread = (r: ReportRow): string => `${r.message_id ?? ''}|${r.target_user_id ?? ''}`;

/** The OPEN items (everything but Done), ordered. */
export function buildOpenItems(i: InboxInputs, names: Names): InboxItem[] {
    const out: InboxItem[] = [];
    const openReports = i.reports.filter(r => r.status === 'open');
    const newest = new Map<string, number>();
    for (const r of openReports) { const t = ms(r.created_at); const k = reportThread(r); if (t > (newest.get(k) ?? 0)) newest.set(k, t); }
    for (const r of openReports) {
        const item = reportItem(r, names);
        const latest = newest.get(reportThread(r)) ?? item.at;
        out.push(latest > item.at ? { ...item, activityAt: latest } : item);
    }
    for (const a of i.alerts) if (a.status === 'open') out.push(automodItem(a, names));
    const j = joinItem(i.joins);
    if (j) out.push(j);
    for (const s of i.session) out.push(safetyItem(s, names));
    for (const a of i.appeals ?? []) if (a.status === 'pending') out.push(appealItem(a, names));
    return sortItems(out);
}

export function buildDoneItems(i: InboxInputs, names: Names): InboxItem[] {
    return sortItems([
        ...i.doneReports.filter(r => r.status !== 'open').map(r => reportItem(r, names)),
        ...(i.appeals ?? []).filter(a => a.status !== 'pending').map(a => appealItem(a, names)),
    ]);
}

export function filterItems(open: readonly InboxItem[], done: readonly InboxItem[], filter: InboxFilter): InboxItem[] {
    if (filter === 'done') return [...done];
    if (filter === 'all') return [...open];
    return open.filter(i => i.kind === filter);
}

export interface InboxCounts { all: number; report: number; automod: number; join: number; safety: number; appeal: number; done: number }

export function countItems(open: readonly InboxItem[], doneCount: number): InboxCounts {
    const c: InboxCounts = { all: open.length, report: 0, automod: 0, join: 0, safety: 0, appeal: 0, done: doneCount };
    for (const i of open) c[i.kind] += 1;
    return c;
}

// ── Who may do what ─────────────────────────────────────────────────────────────────────────────

export interface Viewer { perms: bigint; isOwner: boolean }

const can = (v: Viewer, bit: bigint): boolean => v.isOwner || hasPermission(v.perms, Permissions.ADMINISTRATOR) || hasPermission(v.perms, bit);

/** The reports API's bar (mirrors ServerReportsService REPORT_MOD_BITS). */
export function canUseInbox(v: Viewer): boolean {
    return can(v, Permissions.KICK_MEMBERS) || can(v, Permissions.BAN_MEMBERS) || can(v, Permissions.MANAGE_MESSAGES);
}
export const canViewAudit = (v: Viewer): boolean => can(v, Permissions.VIEW_AUDIT_LOG);
export const canDeleteMessages = (v: Viewer): boolean => can(v, Permissions.MANAGE_MESSAGES);
/** Join requests need KICK_MEMBERS (or the manager bits) on the API. */
export const canDecideJoins = (v: Viewer): boolean => can(v, Permissions.KICK_MEMBERS) || can(v, Permissions.MANAGE_SERVER);
/** Lockdown: MANAGE_SERVER | KICK | BAN (SafetyService). */
export const canLockdown = (v: Viewer): boolean => can(v, Permissions.MANAGE_SERVER) || can(v, Permissions.KICK_MEMBERS) || can(v, Permissions.BAN_MEMBERS);

export type DetailAction = 'claim' | 'dismiss' | 'delete' | 'warn' | 'timeout' | 'kick' | 'ban' | 'case';

/**
 * The actions to OFFER for an item. Hidden, never disabled, when the viewer cannot use them (SPEC 2.7).
 * `dismiss` is only offered where the API can record it (reports); session alerts clear locally.
 */
export function actionsFor(item: InboxItem, v: Viewer): DetailAction[] {
    // An appeal is answered in its own pane (accept / decline with a reply), not with the member actions below.
    if (item.kind === 'join' || item.kind === 'appeal') return [];
    const out: DetailAction[] = [];
    if (item.kind === 'report' && !item.done) out.push('claim');
    if ((item.kind === 'report' && !item.done) || item.kind === 'safety' || item.kind === 'automod') out.push('dismiss');
    if (item.messageId && item.channelId && canDeleteMessages(v)) out.push('delete');
    if (item.memberId) {
        for (const a of availableActions(v.perms, v.isOwner, true) as ModAction[]) out.push(a);
        out.push('case');
    }
    return out;
}

// ── Keyboard (SPEC 2.8) ─────────────────────────────────────────────────────────────────────────

export const SHORTCUTS: ReadonlyArray<{ key: string; label: string; action: DetailAction | 'next' | 'prev' }> = [
    { key: 'j', label: 'next', action: 'next' }, { key: 'k', label: 'previous', action: 'prev' },
    { key: 'e', label: 'done', action: 'dismiss' }, { key: 'd', get label() { return i18n.t('delete message'); }, action: 'delete' },
    { key: 'w', label: 'warn', action: 'warn' }, { key: 't', get label() { return i18n.t('time out'); }, action: 'timeout' },
    { key: 'b', label: 'ban', action: 'ban' }, { key: 'c', get label() { return i18n.t('open case'); }, action: 'case' },
];

/** A key press -> the action it asks for, or null. Plain letters only: any modifier (or a held key) is not ours. */
export function keyToAction(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean; repeat?: boolean }): DetailAction | 'next' | 'prev' | null {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat) return null;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === 'ArrowDown') return 'next';
    if (k === 'ArrowUp') return 'prev';
    return SHORTCUTS.find(s => s.key === k)?.action ?? null;
}

/** True when a key event came from somewhere typing happens (so J/K/E... must not fire). */
export function isTypingTarget(t: { tagName?: string; isContentEditable?: boolean; getAttribute?: (n: string) => string | null } | null): boolean {
    if (!t) return false;
    const tag = (t.tagName ?? '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    if (t.isContentEditable) return true;
    const role = t.getAttribute?.('role');
    return role === 'textbox' || role === 'combobox' || role === 'searchbox';
}

/** Move the selection by `delta` within `keys`, clamped (no wrap). Nothing selected -> the first (or last for -1). */
export function moveSelection(keys: readonly string[], current: string | null, delta: 1 | -1): string | null {
    if (!keys.length) return null;
    const i = current ? keys.indexOf(current) : -1;
    if (i < 0) return delta === 1 ? keys[0] : keys[keys.length - 1];
    return keys[Math.max(0, Math.min(keys.length - 1, i + delta))];
}

/** After removing `key` from the list, which key should be selected next (the one that slid into its place, else the previous). */
export function selectionAfterRemove(keys: readonly string[], removed: string): string | null {
    const i = keys.indexOf(removed);
    if (i < 0) return keys[0] ?? null;
    return keys[i + 1] ?? keys[i - 1] ?? null;
}

/** Short age for list rows: "now", "8m", "2h", "3d". */
export function shortAge(at: number, now: number = Date.now()): string {
    const s = Math.max(0, Math.round((now - at) / 1000));
    if (s < 60) return 'now';
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    return h < 48 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

export function initials(name: string | null): string {
    const n = (name ?? '').trim();
    if (!n) return '?';
    const parts = n.split(/[\s_\-.]+/).filter(Boolean);
    // By code point, so an emoji in a name is never cut in half.
    const [a, b] = [Array.from(parts[0] ?? ''), Array.from(parts[1] ?? '')];
    return ((a[0] ?? '') + (b[0] ?? a[1] ?? '')).toUpperCase() || '?';
}

// ── Session alerts from gateway pokes ──────────────────────────────────────────────────────────

/** Gateway detail -> a session alert, or null for kinds the inbox does not keep (REST covers those or they are banners). */
export function sessionAlertFrom(
    d: { server_id: string; kind: string; user_id?: string | null; target_user_id?: string | null; channel_id?: string | null; action?: string | null; check?: string | null;
        applied?: boolean; blocked?: boolean; joins_last_minute?: number; code?: string | null; item_id?: string | null; test?: boolean; count?: number; auto?: boolean;
        automation_id?: string | null; report_id?: string | null },
    now: number = Date.now(),
): SessionAlert | null {
    const kind = d.kind as SessionAlertKind;
    if (!SESSION_ALERT_KINDS.includes(kind)) return null;
    const userId = d.user_id ?? d.target_user_id ?? null;
    // One honeypot / join-check row per person per minute so a burst does not bury the list; raids collapse per minute.
    const bucket = Math.floor(now / 60_000);
    const id = d.item_id ? `${kind}:${d.item_id}` : `${kind}:${userId ?? d.action ?? ''}:${bucket}`;
    return {
        id, serverId: d.server_id, kind, at: now, userId, channelId: d.channel_id ?? null, action: d.action ?? null, check: d.check ?? null,
        applied: d.applied ?? null, blocked: d.blocked ?? null, joins: d.joins_last_minute ?? null, code: d.auto ? 'auto' : d.code ?? null,
        rowId: d.item_id ?? null, test: d.test ?? null, count: d.count ?? null,
        automationId: d.automation_id ?? null, reportId: d.report_id ?? null,
    };
}

/** One row of `GET safety-alerts` -> a session alert with the SAME id a live poke carrying `item_id` gets, so the two never double up. */
export interface PersistedAlertRow { id: string; kind: string; user_id: string | null; channel_id: string | null; detail: Record<string, unknown>; created_at: string }
export function alertFromRow(serverId: string, r: PersistedAlertRow): SessionAlert | null {
    const d = r.detail ?? {};
    const num = (k: string): number | undefined => (typeof d[k] === 'number' ? d[k] as number : undefined);
    const bool = (k: string): boolean | undefined => (typeof d[k] === 'boolean' ? d[k] as boolean : undefined);
    const str = (k: string): string | undefined => (typeof d[k] === 'string' ? d[k] as string : undefined);
    const at = Date.parse(r.created_at);
    const a = sessionAlertFrom({
        server_id: serverId, kind: r.kind, user_id: r.user_id, channel_id: r.channel_id, item_id: r.id,
        action: str('action'), check: str('check'), applied: bool('applied'), blocked: bool('blocked'), joins_last_minute: num('joins_last_minute'),
        code: str('code'), test: bool('test'), count: num('count'), auto: bool('auto'),
        automation_id: str('automation_id'), report_id: str('report_id'),
    }, Number.isNaN(at) ? Date.now() : at);
    return a;
}
