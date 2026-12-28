/**
 * The member's own moderation state, in one tiny external store (useSyncExternalStore-friendly, no React inside). Reducers are PURE
 * functions of (state, event, context) so every transition is a unit test; the singleton at the bottom only holds the current value.
 *
 *   restrictions   my current pause per server (timeout / hold / quarantine): from `GET servers/:id/me`, `GET servers`, and live events
 *   removed        servers I was kicked or banned from, until I leave that page (the server pane is replaced by the page)
 *   timeline       private in-channel notices ("You're in a timeout until 4:40 PM") that have not been dismissed
 *   notices        "From your servers": GET /v1/me/mod-notices rows
 *
 * UX only. Nothing here decides what is allowed: the server refuses, this explains. Never persisted (it is rebuilt from the API on
 * every start), so there is no plaintext copy of moderation history on disk.
 */
import {
    endsRestriction, removesMe, restrictionFromActioned,
    type MemberActioned, type MemberRestriction, type MemberWarned, type ModNotice,
} from './memberState';
import type { ComposerState } from './composerState';

export interface RemovedInfo {
    serverId: string;
    serverName: string;
    action: 'kick' | 'ban';
    reasonPublic: string | null;
    /** Temporary ban end; null = permanent (or a kick). */
    expiresAt: number | null;
    caseNumber: number | null;
    /** A ban the server lets this member appeal (live from `member:actioned`). */
    appealable: boolean;
    at: number;
    /** I had this server on screen when I was removed: only then does the rail keep a greyed tile for it. */
    wasOpen: boolean;
}

/** How long that greyed tile lasts (owner, 2026-12-28). */
export const REMOVED_TILE_MS = 24 * 3_600_000;

/** The removed servers the rail draws a tile for: on screen at removal, not rejoined, and less than a day old. */
export function removedTiles(removed: MemberState['removed'], memberServerIds: ReadonlySet<string>, now: number): RemovedInfo[] {
    return Object.values(removed).filter(r => r.wasOpen && !memberServerIds.has(r.serverId) && now - r.at < REMOVED_TILE_MS);
}

export type TimelineKind = 'timeout_start' | 'timeout_end' | 'hold' | 'warn' | 'removed';
export interface TimelineNotice {
    id: string;
    serverId: string;
    serverName: string;
    kind: TimelineKind;
    at: number;
    until: number | null;
    reasonPublic: string | null;
    caseNumber: number | null;
    /** `removed`: how many of MY messages a moderator removed, and where. Only the author ever sees this; others see nothing. */
    removed?: { count: number; channelId: string; channelName: string | null; appChat?: boolean };
    warn?: { open: number; nextRemaining: number | null; nextAction: string | null; withinDays: number; expiresAt: number | null };
}

export interface MemberState {
    restrictions: Readonly<Record<string, MemberRestriction | null>>;
    removed: Readonly<Record<string, RemovedInfo>>;
    timeline: readonly TimelineNotice[];
    notices: readonly ModNotice[];
    noticesLoaded: boolean;
    /** Servers in lockdown right now (`GET safety/status`, kept live by `server:lockdown`): the banner and the slower-chat chip. `until` null = until a moderator ends it. */
    lockdown: Readonly<Record<string, { until: number | null }>>;
    /** Notice ids the member has seen this session (the unread dot); the server copy stays until acknowledged. */
    seen: readonly string[];
}

export const EMPTY_STATE: MemberState = { restrictions: {}, removed: {}, timeline: [], notices: [], noticesLoaded: false, lockdown: {}, seen: [] };
const TIMELINE_CAP = 20;

let seq = 0;
const nid = (kind: string, serverId: string, at: number) => `${kind}:${serverId}:${at}:${seq++}`;

export interface EventCtx { serverName: string; now: number; /** The server is the one on screen. */ wasOpen?: boolean }

export function setRestriction(s: MemberState, serverId: string, r: MemberRestriction | null): MemberState {
    const cur = s.restrictions[serverId] ?? null;
    if (JSON.stringify(cur) === JSON.stringify(r)) return s;
    return { ...s, restrictions: { ...s.restrictions, [serverId]: r } };
}

/** Bulk-load from `GET servers`: only servers the response names are touched. */
export function setRestrictions(s: MemberState, rows: ReadonlyArray<{ serverId: string; restriction: MemberRestriction | null }>): MemberState {
    return rows.reduce((acc, r) => setRestriction(acc, r.serverId, r.restriction), s);
}

function pushTimeline(s: MemberState, n: TimelineNotice): MemberState {
    return { ...s, timeline: [...s.timeline, n].slice(-TIMELINE_CAP) };
}

/** The ban for this server is over: its earlier "From your servers" ban row must stop offering "Appeal…" (the server would refuse it). */
function stopAppealing(notices: readonly ModNotice[], serverId: string): readonly ModNotice[] {
    return notices.some(n => n.serverId === serverId && n.kind === 'ban' && n.appealable)
        ? notices.map(n => (n.serverId === serverId && n.kind === 'ban' && n.appealable ? { ...n, appealable: false } : n))
        : notices;
}

/** `member:actioned`: start / end a restriction, show the private notice, or record that I was removed. */
export function reduceActioned(s: MemberState, e: MemberActioned, ctx: EventCtx): MemberState {
    const { serverName, now, wasOpen } = ctx;
    if (removesMe(e)) {
        const action: 'kick' | 'ban' = e.action === 'ban' ? 'ban' : 'kick';
        const prior = s.removed[e.serverId];
        const removed: RemovedInfo = {
            serverId: e.serverId, serverName: prior?.serverName ?? serverName, action,
            reasonPublic: e.reasonPublic, expiresAt: action === 'ban' ? e.expiresAt : null, caseNumber: e.caseNumber, appealable: action === 'ban' && (e.appealable || prior?.appealable === true), at: prior?.at ?? now, wasOpen: prior?.wasOpen ?? wasOpen === true,
        };
        // Being removed ends any pause I was under there; its private notices are moot.
        return {
            ...setRestriction(s, e.serverId, null),
            removed: { ...s.removed, [e.serverId]: removed },
            timeline: s.timeline.filter(n => n.serverId !== e.serverId),
        };
    }
    if (e.action === 'timeout') {
        const r = restrictionFromActioned(e);
        if (!r || r.until === null) return s;
        const next = setRestriction(s, e.serverId, r);
        // A replaced timeout (a longer or shorter one) updates the card in place instead of stacking another.
        const rest = next.timeline.filter(n => !(n.serverId === e.serverId && (n.kind === 'timeout_start' || n.kind === 'timeout_end' || n.kind === 'hold')));
        return pushTimeline({ ...next, timeline: rest }, {
            id: nid('to', e.serverId, now), serverId: e.serverId, serverName, kind: 'timeout_start', at: now,
            until: r.until, reasonPublic: e.reasonPublic, caseNumber: e.caseNumber,
        });
    }
    if (e.action === 'hold') {
        const next = setRestriction(s, e.serverId, restrictionFromActioned(e));
        // An earlier "You can chat again" is old news once a hold says otherwise (mark 28).
        const rest = next.timeline.filter(n => !(n.serverId === e.serverId && (n.kind === 'timeout_start' || n.kind === 'timeout_end' || n.kind === 'hold')));
        return pushTimeline({ ...next, timeline: rest }, {
            id: nid('hold', e.serverId, now), serverId: e.serverId, serverName, kind: 'hold', at: now, until: null, reasonPublic: null, caseNumber: null,
        });
    }
    if (endsRestriction(e)) {
        const had = s.restrictions[e.serverId];
        const next = setRestriction(s, e.serverId, null);
        const rest = next.timeline.filter(n => !(n.serverId === e.serverId && (n.kind === 'timeout_start' || n.kind === 'hold')));
        // Only say "You can chat again" for a pause that was really in force; an old clean-up event says nothing.
        if (!had) return { ...next, timeline: rest };
        return pushTimeline({ ...next, timeline: rest }, {
            id: nid('end', e.serverId, now), serverId: e.serverId, serverName, kind: 'timeout_end', at: now, until: null, reasonPublic: null, caseNumber: null,
        });
    }
    // A ban that ended (a moderator's unban, or an accepted appeal) ends the "you're banned" page: it would be telling the member something untrue.
    // Its earlier ban row in "From your servers" stops offering "Appeal…" at the same moment, whether or not the page was open.
    if (e.action === 'unban' || e.action === 'appeal_accepted') {
        const notices = stopAppealing(s.notices, e.serverId);
        if (s.removed[e.serverId]?.action === 'ban') {
            const { [e.serverId]: _gone, ...rest } = s.removed;
            void _gone;
            return { ...s, removed: rest, notices };
        }
        return notices === s.notices ? s : { ...s, notices };
    }
    // appeal_rejected and the rest: nothing to show live (the Home row and the appeal sheet carry the outcome).
    return s;
}

/** `member:warned`: a private notice with the reason, the ladder heads-up and when it stops counting. */
export function reduceWarned(s: MemberState, w: MemberWarned, ctx: EventCtx): MemberState {
    return pushTimeline(s, {
        id: nid('warn', w.serverId, ctx.now), serverId: w.serverId, serverName: ctx.serverName, kind: 'warn', at: ctx.now,
        until: null, reasonPublic: w.reasonPublic, caseNumber: w.caseNumber,
        warn: {
            open: w.warnsOpen, nextRemaining: w.next ? w.next.remaining : null, nextAction: w.next ? w.next.action : null,
            withinDays: w.next ? w.next.withinDays : 0, expiresAt: w.expiresAt,
        },
    });
}

/** The restriction ran out by the clock: the pause is over locally (the caller then refetches `GET servers/:id/me` to confirm). */
export function reduceExpired(s: MemberState, serverId: string, ctx: EventCtx): MemberState {
    const had = s.restrictions[serverId];
    if (!had) return s;
    const next = setRestriction(s, serverId, null);
    const rest = next.timeline.filter(n => !(n.serverId === serverId && (n.kind === 'timeout_start' || n.kind === 'hold')));
    return pushTimeline({ ...next, timeline: rest }, {
        id: nid('end', serverId, ctx.now), serverId, serverName: ctx.serverName, kind: 'timeout_end', at: ctx.now, until: null, reasonPublic: null, caseNumber: null,
    });
}

export function setLockdown(s: MemberState, serverId: string, until: number | null | undefined): MemberState {
    // undefined = not in lockdown.
    const cur = s.lockdown[serverId];
    if (until === undefined) {
        if (!cur) return s;
        const lockdown = { ...s.lockdown };
        delete lockdown[serverId];
        return { ...s, lockdown };
    }
    if (cur && cur.until === until) return s;
    return { ...s, lockdown: { ...s.lockdown, [serverId]: { until } } };
}

/**
 * A moderator removed some of MY messages (`channel:messages_redacted`, a purge or a ban clean-up): one private line for me, merged into
 * the previous one for the same channel so a purge of 30 messages is ONE line, not thirty. Others get nothing (the messages just go).
 */
export function reduceMyMessagesRemoved(s: MemberState, p: { serverId: string; serverName: string; channelId: string; channelName: string | null; appChat?: boolean; count: number }, now: number): MemberState {
    if (p.count <= 0) return s;
    const prev = s.timeline.find(n => n.kind === 'removed' && n.serverId === p.serverId && n.removed?.channelId === p.channelId && now - n.at < 5 * 60_000);
    if (prev && prev.removed) {
        const merged: TimelineNotice = { ...prev, at: now, removed: { ...prev.removed, count: prev.removed.count + p.count } };
        return { ...s, timeline: s.timeline.map(n => (n.id === prev.id ? merged : n)) };
    }
    return pushTimeline(s, {
        id: nid('rm', p.serverId, now), serverId: p.serverId, serverName: p.serverName, kind: 'removed', at: now, until: null, reasonPublic: null, caseNumber: null,
        removed: { count: p.count, channelId: p.channelId, channelName: p.channelName, appChat: p.appChat },
    });
}

/**
 * What sits in the message box's place says "you can't chat here right now" (utils/modState/composerState.ts): a timeout, a hold, a
 * lockdown with only staff chatting, or a paused channel.
 */
const CANT_CHAT_NOW: ReadonlySet<ComposerState['kind']> = new Set<ComposerState['kind']>(['timeout', 'hold', 'lockdown', 'paused']);

/**
 * Owner's UX round 2026-12-02, mark 28 ("clear the old 'You can chat again' card once a newer notice replaces it"): when the message
 * box's place says you can't chat right now (the channel was paused, the server locked down, a hold or a new timeout), an earlier
 * "You can chat again" for that server is old news that contradicts it, so it goes. Returns the same state when there is nothing to clear.
 */
export function clearChatAgain(s: MemberState, serverId: string, composerKind: ComposerState['kind']): MemberState {
    if (!CANT_CHAT_NOW.has(composerKind)) return s;
    const timeline = s.timeline.filter(n => !(n.serverId === serverId && n.kind === 'timeout_end'));
    return timeline.length === s.timeline.length ? s : { ...s, timeline };
}

/**
 * The private notices the chat shows for one server, given what sits in the message box's place.
 *   - timeout: the bar already says it, with the reason (mark 25: "same timeout said twice: keep the bar, drop the in-chat card"). The
 *     notice stays in the store, because its start time drains the bar's ring; the end notice replaces it when the timeout ends.
 *   - can't chat now: "You can chat again" is hidden at once, before `clearChatAgain` removes it (no one-frame contradiction).
 */
export function visibleTimeline(notices: readonly TimelineNotice[], composerKind: ComposerState['kind']): readonly TimelineNotice[] {
    const hideStart = composerKind === 'timeout';
    const hideEnd = CANT_CHAT_NOW.has(composerKind);
    if (!hideStart && !hideEnd) return notices;
    const out = notices.filter(n => !((hideStart && n.kind === 'timeout_start') || (hideEnd && n.kind === 'timeout_end')));
    return out.length === notices.length ? notices : out;
}

export function dismissTimeline(s: MemberState, id: string): MemberState {
    const timeline = s.timeline.filter(n => n.id !== id);
    return timeline.length === s.timeline.length ? s : { ...s, timeline };
}

export function setNotices(s: MemberState, notices: readonly ModNotice[]): MemberState {
    return { ...s, notices, noticesLoaded: true };
}

export function removeNotice(s: MemberState, id: string): MemberState {
    const notices = s.notices.filter(n => n.id !== id);
    return notices.length === s.notices.length ? s : { ...s, notices };
}

export function markSeen(s: MemberState, ids: readonly string[]): MemberState {
    const fresh = ids.filter(i => !s.seen.includes(i));
    return fresh.length ? { ...s, seen: [...s.seen, ...fresh] } : s;
}

/** I left the removed page (or rejoined): the server pane is mine to navigate again. */
export function clearRemoved(s: MemberState, serverId: string): MemberState {
    if (!s.removed[serverId]) return s;
    const removed = { ...s.removed };
    delete removed[serverId];
    return { ...s, removed };
}

/** Unread = a notice I have not seen this session. */
export const unreadCount = (s: MemberState): number => s.notices.filter(n => !s.seen.includes(n.id)).length;

/** Used by Home's card: mark every row as seen once it has been on screen (the singleton is updated, not a React state). */
export function markNoticesSeenNow(ids: readonly string[]): void {
    memberStateStore.update(s => markSeen(s, ids));
}
/** Leaving the removed page (or rejoining): the server pane is the member's to navigate again. */
export function leaveRemovedPage(serverId: string): void {
    memberStateStore.update(s => clearRemoved(s, serverId));
}

// ── The singleton ───────────────────────────────────────────────────────────────────────────────

type Listener = () => void;
let current: MemberState = EMPTY_STATE;
const listeners = new Set<Listener>();

export const memberStateStore = {
    get: (): MemberState => current,
    subscribe(l: Listener): () => void { listeners.add(l); return () => { listeners.delete(l); }; },
    update(fn: (s: MemberState) => MemberState): void {
        const next = fn(current);
        if (next === current) return;
        current = next;
        listeners.forEach(l => l());
    },
    /** Tests and sign-out. */
    reset(): void { current = EMPTY_STATE; listeners.forEach(l => l()); },
};
