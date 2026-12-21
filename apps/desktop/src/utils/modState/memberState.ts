/**
 * What the server tells a member about what moderation did to THEM (SPEC section 9, docs/plans/mod-member-api.md). Types, wire parsers
 * and the window events the realtime hook publishes. PURE: nothing here touches React, the network or the clock.
 *
 * The wire is never trusted: every parser returns null for a malformed payload, and an UNKNOWN action also returns null so a newer
 * server can add actions without an older client doing something odd with them. Times become epoch milliseconds here, once.
 *
 * Privacy: none of these shapes carries a moderator, a reporter or another member. `reasonPublic` is the reason the moderator CHOSE
 * to show; a trap-channel action arrives with none (the server withholds it, so there is nothing to leak here).
 */

export const MEMBER_ACTIONED_EVENT = 'cipherline:member_actioned';
export const MEMBER_WARNED_EVENT = 'cipherline:member_warned';

export type RestrictionKind = 'timeout' | 'hold' | 'quarantine' | 'pending';

/** `restriction` on `GET servers/:id/me` and on each `GET servers` row. `until` is null for a hold: it has no end to show. */
export interface MemberRestriction {
    kind: RestrictionKind;
    until: number | null;
    reasonPublic: string | null;
    caseNumber: number | null;
    appealable: boolean;
}

export type ActionedAction = 'timeout' | 'untimeout' | 'hold' | 'release' | 'kick' | 'softban' | 'ban' | 'unban' | 'appeal_accepted' | 'appeal_rejected';
const ACTIONS: ReadonlySet<string> = new Set(['timeout', 'untimeout', 'hold', 'release', 'kick', 'softban', 'ban', 'unban', 'appeal_accepted', 'appeal_rejected']);

/** `member:actioned`: something was done to me in this server. */
export interface MemberActioned {
    serverId: string;
    action: ActionedAction;
    reasonPublic: string | null;
    expiresAt: number | null;
    caseNumber: number | null;
    automatic: boolean;
    /** The server takes appeals and this ban / timeout can be appealed (the sheet confirms the live state). */
    appealable: boolean;
}

export interface LadderNext { remaining: number; action: string; count: number; withinDays: number }

/** `member:warned`: I was warned. `warnsOpen` counts my open warnings inside the ladder window; `next` is null when the ladder is off. */
export interface MemberWarned {
    serverId: string;
    caseNumber: number | null;
    reasonPublic: string | null;
    expiresAt: number | null;
    warnsOpen: number;
    next: LadderNext | null;
}

export type NoticeKind = 'kick' | 'ban' | 'warn' | 'timeout' | 'hold' | 'unban' | 'appeal_ok' | 'appeal_no';
const NOTICE_KINDS: ReadonlySet<string> = new Set(['kick', 'ban', 'warn', 'timeout', 'hold', 'unban', 'appeal_ok', 'appeal_no']);

/** One row of `GET /v1/me/mod-notices` ("From your servers"). */
export interface ModNotice {
    id: string;
    serverId: string;
    serverName: string;
    kind: NoticeKind;
    reasonPublic: string | null;
    expiresAt: number | null;
    caseNumber: number | null;
    appealable: boolean;
    createdAt: number;
}

const isId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
const str = (v: unknown, max = 500): string | null => (typeof v === 'string' && v.trim() ? v.slice(0, max) : null);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
const time = (v: unknown): number | null => {
    if (typeof v !== 'string') return null;
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
};
const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export function parseRestriction(raw: unknown): MemberRestriction | null {
    const d = rec(raw);
    if (!d) return null;
    if (d.kind !== 'timeout' && d.kind !== 'hold' && d.kind !== 'quarantine' && d.kind !== 'pending') return null;
    return {
        kind: d.kind,
        // A hold never has an end, whatever the wire says: the server hides it on purpose and the UI must not invent one.
        until: d.kind === 'hold' ? null : time(d.until),
        reasonPublic: d.kind === 'hold' || d.kind === 'quarantine' ? null : str(d.reason_public),
        caseNumber: d.kind === 'hold' ? null : int(d.case_number),
        appealable: d.appealable === true,
    };
}

export function parseMemberActioned(data: unknown): MemberActioned | null {
    const d = rec(data);
    if (!d || !isId(d.server_id) || typeof d.action !== 'string' || !ACTIONS.has(d.action)) return null;
    const hold = d.action === 'hold';
    return {
        serverId: d.server_id,
        action: d.action as ActionedAction,
        reasonPublic: hold ? null : str(d.reason_public),
        expiresAt: hold ? null : time(d.expires_at),
        caseNumber: hold ? null : int(d.case_number),
        automatic: d.automatic === true,
        appealable: !hold && d.appealable === true,
    };
}

export function parseMemberWarned(data: unknown): MemberWarned | null {
    const d = rec(data);
    if (!d || !isId(d.server_id)) return null;
    const n = rec(d.next_step);
    const next: LadderNext | null = n && int(n.remaining) !== null && typeof n.action === 'string'
        ? { remaining: n.remaining as number, action: String(n.action).slice(0, 12), count: int(n.count) ?? 0, withinDays: int(n.within_days) ?? 0 }
        : null;
    return {
        serverId: d.server_id,
        caseNumber: int(d.case_number),
        reasonPublic: str(d.reason_public),
        expiresAt: time(d.expires_at),
        warnsOpen: int(d.warns_open) ?? 1,
        next,
    };
}

export function parseModNotice(raw: unknown): ModNotice | null {
    const d = rec(raw);
    if (!d || !isId(d.id) || !isId(d.server_id) || typeof d.kind !== 'string' || !NOTICE_KINDS.has(d.kind)) return null;
    const createdAt = time(d.created_at);
    if (createdAt === null) return null;
    const hold = d.kind === 'hold';
    return {
        id: d.id,
        serverId: d.server_id,
        serverName: str(d.server_name, 100) ?? 'a server',
        kind: d.kind as NoticeKind,
        reasonPublic: hold ? null : str(d.reason_public),
        expiresAt: hold ? null : time(d.expires_at),
        caseNumber: hold ? null : int(d.case_number),
        appealable: d.appealable === true,
        createdAt,
    };
}

/** `GET /v1/me/mod-notices` body: `{ notices, pending_migration? }`. Newest first, malformed rows dropped. */
export function parseModNotices(data: unknown): ModNotice[] {
    const d = rec(data);
    const rows = d && Array.isArray(d.notices) ? d.notices : [];
    return rows.map(parseModNotice).filter((n): n is ModNotice => n !== null).sort((a, b) => b.createdAt - a.createdAt);
}

/** The same restriction as a live state, from a `member:actioned` event (the next `GET servers/:id/me` confirms it). */
export function restrictionFromActioned(e: MemberActioned): MemberRestriction | null {
    if (e.action === 'timeout') return { kind: 'timeout', until: e.expiresAt, reasonPublic: e.reasonPublic, caseNumber: e.caseNumber, appealable: e.appealable };
    if (e.action === 'hold') return { kind: 'hold', until: null, reasonPublic: null, caseNumber: null, appealable: false };
    return null;
}

/** Does this event END a restriction (untimeout / release)? */
export const endsRestriction = (e: MemberActioned): boolean => e.action === 'untimeout' || e.action === 'release';

/** Does this event remove me from the server (the page replaces the server pane)? */
export const removesMe = (e: MemberActioned): boolean => e.action === 'kick' || e.action === 'softban' || e.action === 'ban';

/** Is the restriction still in force at `now`? A hold has no end, so it lasts until a release arrives. */
export function restrictionActive(r: MemberRestriction | null, now: number): boolean {
    if (!r) return false;
    if (r.kind === 'hold' || r.kind === 'pending') return true;
    return r.until === null ? false : r.until > now;
}

/**
 * Does the "Appeal…" button still make sense on this notice row? The server refuses an appeal for a ban that is already over, so the button
 * after a lift was a dead end. A ban / timeout row is stale when (a) its own end time has passed (a temporary ban the daily sweep lifted, a
 * timeout that ran out), or (b) a later `unban` / `appeal_ok` notice for the same server exists (a moderator lifted it, or an appeal was
 * accepted). Pure: the notice list is the signal; the server still arbitrates.
 */
export function noticeAppealStillApplies(n: ModNotice, all: readonly ModNotice[], now: number): boolean {
    if (!n.appealable || (n.kind !== 'ban' && n.kind !== 'timeout')) return false;
    if (n.expiresAt !== null && n.expiresAt <= now) return false;
    if (n.kind === 'ban' && all.some(o => o.serverId === n.serverId && (o.kind === 'unban' || o.kind === 'appeal_ok') && o.createdAt >= n.createdAt)) return false;
    // An accepted appeal lifted this case: a timeout row kept offering "Appeal…" (and its old end time) after the decision.
    if (n.caseNumber !== null && all.some(o => o.serverId === n.serverId && o.kind === 'appeal_ok' && o.caseNumber === n.caseNumber && o.createdAt >= n.createdAt)) return false;
    return true;
}

/** A temporary ban whose end time has passed no longer lets the member appeal (the daily sweep lifts it; the page may still be open). */
export const banAppealStillApplies = (appealable: boolean, expiresAt: number | null, now: number): boolean =>
    appealable && (expiresAt === null || expiresAt > now);
