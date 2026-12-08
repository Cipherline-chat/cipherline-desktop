/**
 * Server Settings → Members: the pure half. Search, filters, sort, selection and "what may this viewer do to this
 * member", over the roster the client already holds (`GET servers/:id/members` via serverRosterCache — one request for
 * the whole list, shared with the member panel). Nothing here fetches; the page virtualizes what this returns.
 *
 * The permission helpers decide what the page SHOWS. They mirror the server (ModerationService.ensureCanActOn,
 * RolesService.highestPositionFor) so a moderator is not offered a button that will only 403, but the server re-checks
 * every action — these are UX, never the gate.
 */
import { Permissions, hasPermission } from '@cipherline/shared';
import type { RosterMember, RosterRole } from '../../../utils/serverRosterCache';
import type { UserStatus } from '../../../utils/userStatusModel';
import * as i18n from '../../../i18n';

// ── Filters ──────────────────────────────────────────────────────────────────

/** The "Role" filter's pseudo-role for members with no role but @everyone. */
export const NO_ROLE = '__none__';

export type JoinedWindow = '' | '24h' | '7d' | '30d' | '90d' | 'over_1y';
export const JOINED_WINDOWS: ReadonlyArray<{ id: Exclude<JoinedWindow, ''>; label: string }> = [
    { id: '24h', get label() { return i18n.t('Last 24 hours'); } },
    { id: '7d', get label() { return i18n.t('Last 7 days'); } },
    { id: '30d', get label() { return i18n.t('Last 30 days'); } },
    { id: '90d', get label() { return i18n.t('Last 90 days'); } },
    { id: 'over_1y', get label() { return i18n.t('Over a year ago'); } },
];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WINDOW_MS: Record<Exclude<JoinedWindow, '' | 'over_1y'>, number> = { '24h': DAY, '7d': 7 * DAY, '30d': 30 * DAY, '90d': 90 * DAY };

export type StatusFilter = UserStatus;
export const STATUS_FILTERS: ReadonlyArray<{ id: StatusFilter; label: string }> = [
    { id: 'online', get label() { return i18n.t('Online'); } },
    { id: 'away', get label() { return i18n.t('Away'); } },
    { id: 'dnd', get label() { return i18n.t('Do not disturb'); } },
    { id: 'offline', get label() { return i18n.t('Offline'); } },
];

export interface MemberFilters {
    query: string;
    /** Any-of. May hold NO_ROLE. */
    roleIds: string[];
    /** Any-of. Empty = every status. */
    statuses: StatusFilter[];
    joined: JoinedWindow;
    timedOut: boolean;
    /** Members who kept their Discord join date when an imported server was claimed (`member_since`). */
    imported: boolean;
    /** Owner during storage grace only: members with Pro. */
    proOnly: boolean;
}

export const EMPTY_FILTERS: MemberFilters = { query: '', roleIds: [], statuses: [], joined: '', timedOut: false, imported: false, proOnly: false };

/** How many filters (not counting the search box) are narrowing the list. */
export function activeFilterCount(f: MemberFilters): number {
    return (f.roleIds.length ? 1 : 0) + (f.statuses.length ? 1 : 0) + (f.joined ? 1 : 0) + (f.timedOut ? 1 : 0) + (f.imported ? 1 : 0) + (f.proOnly ? 1 : 0);
}

export const hasAnyFilter = (f: MemberFilters): boolean => activeFilterCount(f) > 0 || f.query.trim() !== '';

// ── Sort ─────────────────────────────────────────────────────────────────────

export type MemberSort = 'joined_desc' | 'joined_asc' | 'name_asc' | 'name_desc' | 'role_desc' | 'status';
export const SORTS: ReadonlyArray<{ id: MemberSort; label: string }> = [
    { id: 'joined_desc', get label() { return i18n.t('Newest members'); } },
    { id: 'joined_asc', get label() { return i18n.t('Oldest members'); } },
    { id: 'name_asc', get label() { return i18n.t('Name, A to Z'); } },
    { id: 'name_desc', get label() { return i18n.t('Name, Z to A'); } },
    { id: 'role_desc', get label() { return i18n.t('Highest role'); } },
    { id: 'status', get label() { return i18n.t('Online first'); } },
];
export const DEFAULT_SORT: MemberSort = 'joined_desc';

// ── Row context ──────────────────────────────────────────────────────────────

export interface ListContext {
    now: number;
    /** Live presence for a member (the page resolves friendStatuses + the roster's fallback). */
    statusOf: (m: RosterMember) => UserStatus;
    /** role_id → position (higher = more senior). @everyone is not in member role_ids. */
    rolePos: ReadonlyMap<string, number>;
    proSet?: ReadonlySet<string> | null;
    ownerId?: string | null;
}

export const displayName = (m: Pick<RosterMember, 'nickname' | 'username' | 'user_id'>): string =>
    (m.nickname && m.nickname.trim()) || m.username || i18n.t('Unknown member');

export const handleOf = (m: Pick<RosterMember, 'username' | 'discriminator'>): string =>
    m.discriminator != null ? `${m.username}#${String(m.discriminator).padStart(4, '0')}` : m.username;

/** Lower-case, accents folded, so "jose" finds "José". */
export function fold(s: string): string {
    return s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * Search: display name, username, nickname or `name#0042` (any substring), or a user id (prefix, so a pasted id —
 * or the start of one — finds its member). Case and accents are ignored. A blank query matches everyone.
 */
export function matchesQuery(m: RosterMember, query: string): boolean {
    const q = fold(query.trim());
    if (!q) return true;
    if (m.user_id.toLowerCase().startsWith(q)) return true;
    const hay = fold(`${m.nickname ?? ''}\u0000${handleOf(m)}`);
    return hay.includes(q);
}

export const joinedMs = (m: Pick<RosterMember, 'joined_at'>): number => {
    const t = Date.parse(m.joined_at);
    return Number.isFinite(t) ? t : 0;
};

export function timedOutUntil(m: Pick<RosterMember, 'muted_until'>, now: number): number | null {
    if (!m.muted_until) return null;
    const t = Date.parse(m.muted_until);
    return Number.isFinite(t) && t > now ? t : null;
}

export function joinedWithin(w: JoinedWindow, joined: number, now: number): boolean {
    if (!w) return true;
    if (w === 'over_1y') return joined > 0 && now - joined >= 365 * DAY;
    return now - joined < WINDOW_MS[w];
}

/** The member's highest role position, or -1 with none (the server's rule; the owner is ranked above everyone). */
export function topRolePosition(m: Pick<RosterMember, 'user_id' | 'role_ids'>, rolePos: ReadonlyMap<string, number>, ownerId?: string | null): number {
    if (ownerId && m.user_id === ownerId) return Number.POSITIVE_INFINITY;
    let top = -1;
    for (const id of m.role_ids) {
        const p = rolePos.get(id);
        if (p !== undefined && p > top) top = p;
    }
    return top;
}

const statusFilterOf = (s: UserStatus): StatusFilter => (s === 'online' || s === 'away' || s === 'dnd' ? s : 'offline');

export function filterMembers(rows: readonly RosterMember[], f: MemberFilters, ctx: ListContext): RosterMember[] {
    const roles = f.roleIds.length ? new Set(f.roleIds) : null;
    const wantNone = !!roles?.has(NO_ROLE);
    const statuses = f.statuses.length ? new Set(f.statuses) : null;
    const q = f.query.trim();
    const out: RosterMember[] = [];
    for (const m of rows) {
        if (q && !matchesQuery(m, q)) continue;
        if (roles) {
            const any = m.role_ids.some(id => roles.has(id)) || (wantNone && m.role_ids.length === 0);
            if (!any) continue;
        }
        if (statuses && !statuses.has(statusFilterOf(ctx.statusOf(m)))) continue;
        if (f.joined && !joinedWithin(f.joined, joinedMs(m), ctx.now)) continue;
        if (f.timedOut && timedOutUntil(m, ctx.now) === null) continue;
        if (f.imported && !m.member_since) continue;
        if (f.proOnly && !ctx.proSet?.has(m.user_id)) continue;
        out.push(m);
    }
    return out;
}

const STATUS_RANK: Record<StatusFilter, number> = { online: 0, dnd: 1, away: 2, offline: 3 };
const collator = typeof Intl !== 'undefined' ? new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }) : null;
const byName = (a: RosterMember, b: RosterMember): number => {
    const x = displayName(a), y = displayName(b);
    return collator ? collator.compare(x, y) : x.localeCompare(y);
};

/** A new sorted array. Ties fall back to name, then user id, so the order is total and stable across refetches. */
export function sortMembers(rows: readonly RosterMember[], sort: MemberSort, ctx: ListContext): RosterMember[] {
    const tie = (a: RosterMember, b: RosterMember) => byName(a, b) || (a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0);
    let cmp: (a: RosterMember, b: RosterMember) => number;
    switch (sort) {
        case 'joined_asc': cmp = (a, b) => joinedMs(a) - joinedMs(b); break;
        case 'name_asc': cmp = () => 0; break;
        case 'name_desc': return [...rows].sort((a, b) => -tie(a, b));
        case 'role_desc': {
            const top = new Map(rows.map(m => [m.user_id, topRolePosition(m, ctx.rolePos, ctx.ownerId)]));
            cmp = (a, b) => (top.get(b.user_id)! > top.get(a.user_id)! ? 1 : top.get(b.user_id)! < top.get(a.user_id)! ? -1 : 0);
            break;
        }
        case 'status': {
            const rank = new Map(rows.map(m => [m.user_id, STATUS_RANK[statusFilterOf(ctx.statusOf(m))]]));
            cmp = (a, b) => rank.get(a.user_id)! - rank.get(b.user_id)!;
            break;
        }
        case 'joined_desc':
        default: cmp = (a, b) => joinedMs(b) - joinedMs(a);
    }
    return [...rows].sort((a, b) => cmp(a, b) || tie(a, b));
}

// ── Counts (filter menus show them) ──────────────────────────────────────────

export interface MemberCounts {
    byRole: Map<string, number>;
    noRole: number;
    byStatus: Record<StatusFilter, number>;
    timedOut: number;
    imported: number;
}

export function countMembers(rows: readonly RosterMember[], ctx: Pick<ListContext, 'now' | 'statusOf'>): MemberCounts {
    const byRole = new Map<string, number>();
    const byStatus: Record<StatusFilter, number> = { online: 0, away: 0, dnd: 0, offline: 0 };
    let noRole = 0, timedOut = 0, imported = 0;
    for (const m of rows) {
        if (m.role_ids.length === 0) noRole++;
        for (const id of m.role_ids) byRole.set(id, (byRole.get(id) ?? 0) + 1);
        byStatus[statusFilterOf(ctx.statusOf(m))]++;
        if (timedOutUntil(m, ctx.now) !== null) timedOut++;
        if (m.member_since) imported++;
    }
    return { byRole, noRole, byStatus, timedOut, imported };
}

/** Assignable roles, highest first (the Role filter and the bulk role menus). */
export function orderedRoles(roles: readonly RosterRole[]): RosterRole[] {
    return roles.filter(r => !r.is_everyone).sort((a, b) => b.position - a.position);
}

// ── Selection ────────────────────────────────────────────────────────────────

export function toggleSelected(sel: ReadonlySet<string>, id: string): Set<string> {
    const next = new Set(sel);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
}

/**
 * Shift-click: every row between the anchor and `to` (inclusive, in the CURRENT order) takes the state `to` is being
 * given. If the anchor is no longer listed (filtered away), only `to` changes.
 */
export function selectRange(sel: ReadonlySet<string>, order: readonly string[], anchor: string | null, to: string, select: boolean): Set<string> {
    const next = new Set(sel);
    const a = anchor ? order.indexOf(anchor) : -1;
    const b = order.indexOf(to);
    if (b < 0) return next;
    const [lo, hi] = a < 0 ? [b, b] : [Math.min(a, b), Math.max(a, b)];
    for (let i = lo; i <= hi; i++) {
        if (select) next.add(order[i]); else next.delete(order[i]);
    }
    return next;
}

export type SelectionState = 'none' | 'some' | 'all';
/** The header checkbox, against what is listed right now. */
export function selectionState(sel: ReadonlySet<string>, listed: readonly string[]): SelectionState {
    if (sel.size === 0 || listed.length === 0) return 'none';
    let n = 0;
    for (const id of listed) if (sel.has(id)) n++;
    return n === 0 ? 'none' : n === listed.length ? 'all' : 'some';
}

/** Header checkbox pressed: all listed rows on, or (when they already are) all listed rows off. Others are kept. */
export function toggleAllListed(sel: ReadonlySet<string>, listed: readonly string[], selectable: (id: string) => boolean): Set<string> {
    const next = new Set(sel);
    const ids = listed.filter(selectable);
    const allOn = ids.length > 0 && ids.every(id => next.has(id));
    for (const id of ids) { if (allOn) next.delete(id); else next.add(id); }
    return next;
}

/** "Select all N": every listed, selectable row on; picks outside the list are kept. */
export function selectAllListed(sel: ReadonlySet<string>, listed: readonly string[], selectable: (id: string) => boolean): Set<string> {
    const next = new Set(sel);
    for (const id of listed) if (selectable(id)) next.add(id);
    return next;
}

/** Drop picks that left the server (kicked, banned, left) since they were made. Same Set back when nothing changed. */
export function pruneSelection(sel: Set<string>, present: ReadonlySet<string>): Set<string> {
    let changed = false;
    for (const id of sel) if (!present.has(id)) { changed = true; break; }
    if (!changed) return sel;
    return new Set([...sel].filter(id => present.has(id)));
}

// ── What this viewer may do ──────────────────────────────────────────────────

export interface ViewerCaps {
    isOwner: boolean;
    assignRoles: boolean;
    nickname: boolean;
    warn: boolean;
    timeout: boolean;
    kick: boolean;
    ban: boolean;
    /** Any action that works on a selection, so the checkboxes are worth showing. */
    bulk: boolean;
}

export function viewerCaps(perms: bigint, isOwner: boolean): ViewerCaps {
    const can = (bit: bigint) => isOwner || hasPermission(perms, Permissions.ADMINISTRATOR) || hasPermission(perms, bit);
    const mute = can(Permissions.MUTE_MEMBERS);
    const c = {
        isOwner,
        assignRoles: can(Permissions.MANAGE_ROLES),
        nickname: can(Permissions.MANAGE_NICKNAMES),
        warn: mute,
        timeout: mute,
        kick: can(Permissions.KICK_MEMBERS),
        ban: can(Permissions.BAN_MEMBERS),
    };
    return { ...c, bulk: c.assignRoles || c.warn || c.kick || c.ban };
}

/**
 * May the viewer moderate this member at all? The server's rule: never the owner, never yourself, and the viewer's
 * highest role must be strictly above the member's (owner = above everyone, no roles = -1).
 */
export function outranks(viewerId: string | null, viewerTop: number, target: Pick<RosterMember, 'user_id'>, targetTop: number, ownerId: string | null | undefined): boolean {
    if (!viewerId || target.user_id === viewerId) return false;
    if (ownerId && target.user_id === ownerId) return false;
    return viewerTop > targetTop;
}

export interface BulkSplit { allowed: string[]; skipped: string[] }
/** Split a selection into who the viewer outranks and who they would only get a refusal for. */
export function splitByRank(ids: Iterable<string>, canAct: (id: string) => boolean): BulkSplit {
    const allowed: string[] = [], skipped: string[] = [];
    for (const id of ids) (canAct(id) ? allowed : skipped).push(id);
    return { allowed, skipped };
}

// ── Formatting ───────────────────────────────────────────────────────────────

/** "just now", "5 min ago", "3 h ago", "12 days ago", "4 mo ago", "2 yr ago". */
export function joinedAgo(joined: number, now: number): string {
    if (!joined) return '—';
    const d = Math.max(0, now - joined);
    if (d < 60_000) return i18n.t('just now');
    if (d < HOUR) return i18n.t('{floor} min ago', { floor: Math.floor(d / 60_000) });
    if (d < DAY) return i18n.t('{floor} h ago', { floor: Math.floor(d / HOUR) });
    const days = Math.floor(d / DAY);
    if (days < 45) return i18n.t('{days, plural, one {1 day ago} other {# days ago}}', { days });
    const months = Math.floor(days / 30.44);
    if (months < 12) return i18n.t('{months} mo ago', { months });
    return i18n.t('{floor} yr ago', { floor: Math.floor(days / 365.25) });
}

/** "38 min left", "5 h left", "3 days left". */
export function timeLeft(until: number, now: number): string {
    const d = Math.max(0, until - now);
    if (d < HOUR) return `${Math.max(1, Math.ceil(d / 60_000))} min left`;
    if (d < DAY) return `${Math.ceil(d / HOUR)} h left`;
    const days = Math.ceil(d / DAY);
    return days === 1 ? '1 day left' : `${days} days left`;
}

/** "2,431" */
export const formatCount = (n: number): string => n.toLocaleString('en-US');
