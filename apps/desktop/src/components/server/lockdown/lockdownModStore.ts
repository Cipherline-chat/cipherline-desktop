import { useSyncExternalStore } from 'react';

/**
 * What GET safety/status told THIS viewer about a lockdown beyond "it is on": which parts are locked (every member), and for
 * moderators who started it, when, and whether they can lift it. Published by SafetyHost (one GET per server opened, refetched on
 * `server:lockdown`), read by the chat strip. UX only; the server decides who gets the moderator fields.
 */
export interface LockdownDetail {
    scope: { joins: boolean; chat: boolean } | null;
    /** Only staff can chat (the join side's overlay). Every member is told, so the message box can say so before a send is refused. */
    staff_only?: boolean;
    /** The lockdown slow mode (0 = none); the composer's slowmode countdown uses the larger of this and the channel's own. */
    slowmode_seconds?: number;
    started_by_name?: string | null;
    started_at?: string | null;
    auto?: boolean;
    chat_channels?: number;
    can_lift?: boolean;
}

let state: Readonly<Record<string, LockdownDetail>> = {};
const subs = new Set<() => void>();
const emit = () => { for (const s of subs) s(); };

export function setLockdownDetail(serverId: string, d: LockdownDetail | null): void {
    if (!d) {
        if (!(serverId in state)) return;
        const next = { ...state };
        delete next[serverId];
        state = next;
    } else state = { ...state, [serverId]: d };
    emit();
}

/** Parse the `lockdown` object of GET safety/status (ids and booleans only; anything malformed is dropped). */
export function parseLockdownDetail(raw: unknown): LockdownDetail | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (r.active !== true) return null;
    const sc = r.scope as Record<string, unknown> | null | undefined;
    const scope = sc && typeof sc === 'object' ? { joins: sc.joins === true, chat: sc.chat === true } : null;
    const out: LockdownDetail = { scope };
    if (typeof r.staff_only === 'boolean') out.staff_only = r.staff_only;
    if (typeof r.slowmode_seconds === 'number' && Number.isFinite(r.slowmode_seconds)) out.slowmode_seconds = Math.max(0, Math.floor(r.slowmode_seconds));
    if (typeof r.started_by_name === 'string') out.started_by_name = r.started_by_name.slice(0, 64);
    else if (r.started_by_name === null) out.started_by_name = null;
    if (typeof r.started_at === 'string' && !Number.isNaN(Date.parse(r.started_at))) out.started_at = r.started_at;
    if (typeof r.auto === 'boolean') out.auto = r.auto;
    if (typeof r.chat_channels === 'number' && Number.isFinite(r.chat_channels)) out.chat_channels = Math.max(0, Math.trunc(r.chat_channels));
    if (typeof r.can_lift === 'boolean') out.can_lift = r.can_lift;
    return out;
}

export function useLockdownDetail(serverId: string | null | undefined): LockdownDetail | null {
    return useSyncExternalStore(
        (cb) => { subs.add(cb); return () => subs.delete(cb); },
        () => (serverId ? state[serverId] ?? null : null),
        () => null,
    );
}

/** Merge what a `server:lockdown` event says (fresher than the last GET) into the server's detail, keeping the moderator fields. */
export function mergeLockdownEvent(serverId: string, ev: { scope?: { joins: boolean; chat: boolean } | null; staff_only?: boolean; slowmode_seconds?: number }): void {
    const cur = state[serverId] ?? { scope: null };
    setLockdownDetail(serverId, {
        ...cur,
        ...(ev.scope !== undefined ? { scope: ev.scope } : {}),
        ...(ev.staff_only !== undefined ? { staff_only: ev.staff_only } : {}),
        ...(ev.slowmode_seconds !== undefined ? { slowmode_seconds: ev.slowmode_seconds } : {}),
    });
}

// ── Which servers are locked down right now (any server: the rail's red ring) ────────────────────────────────────────────────────────
// Fed by every `server:lockdown` (sent to every member of that server) and by the status GET of the server being viewed.
let active: Readonly<Record<string, number | null>> = {};
const activeSubs = new Set<() => void>();

/** `until` ms since epoch, null = until a moderator ends it; `false` = not locked down. */
export function setLockdownActive(serverId: string, until: number | null | false): void {
    if (until === false) {
        if (!(serverId in active)) return;
        const next = { ...active };
        delete next[serverId];
        active = next;
    } else {
        if (serverId in active && active[serverId] === until) return;
        active = { ...active, [serverId]: until };
    }
    for (const s of activeSubs) s();
}

/** Is this server locked down (as far as this device knows)? An expired end time reads as no. */
export function isLockdownActive(serverId: string | null | undefined, now: number = Date.now()): boolean {
    if (!serverId || !(serverId in active)) return false;
    const until = active[serverId];
    return until === null || until > now;
}

/** On / off and the end time (ms; null = until a moderator ends it) of a server's lockdown, live. */
export function useLockdownState(serverId: string | null | undefined): { on: boolean; until: number | null } {
    const snap = useSyncExternalStore(
        (cb) => { activeSubs.add(cb); return () => activeSubs.delete(cb); },
        () => active,
        () => active,
    );
    const on = isLockdownActive(serverId);
    return { on, until: on && serverId ? snap[serverId] ?? null : null };
}

/** Test hook. */
export function resetLockdownStoresForTests(): void { state = {}; active = {}; emit(); for (const s of activeSubs) s(); }
