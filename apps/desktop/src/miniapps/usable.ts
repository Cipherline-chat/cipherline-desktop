/**
 * Whether in-chat apps (miniapps) are usable for this account. Independent of the bot platform: it never reads
 * `GET /v1/apps/me`, so a server with BOTS_ENABLED off still shows the built-in apps to testers.
 *
 * The answer comes from the miniapps API only: `GET /v1/miniapps/me` -> `{ enabled, can_install? }`; an API that does
 * not have that probe yet is asked for `GET /v1/miniapps/catalog` instead (it answers 404 for an account outside
 * MINIAPPS_ACCESS, exactly like the probe). Cached for the session (until the token changes or `resetMiniappsUsable`),
 * like the old bot hook; a network failure is not cached, so the next mount asks again.
 */
import { setAppsClosedFlag } from './closedFlag';
import { useEffect, useSyncExternalStore } from 'react';
import { miniappsApi, MiniappsApiError } from './api';

export interface MiniappsUsable { enabled: boolean; canInstall: boolean }

const OFF: MiniappsUsable = { enabled: false, canInstall: false };

let cachedFor: string | null = null;
let value: MiniappsUsable | null = null;
let inflight: Promise<void> | null = null;
let version = 0;
const listeners = new Set<() => void>();
const emit = () => { version++; setAppsClosedFlag(value?.enabled === false); for (const l of [...listeners]) l(); };

/** Pure: turn a probe answer into the usable state. A missing `can_install` means "yes when enabled" (the server still checks). */
export function usableFromProbe(me: { enabled?: unknown; can_install?: unknown } | null | undefined): MiniappsUsable {
    if (!me || me.enabled !== true) return OFF;
    return { enabled: true, canInstall: me.can_install !== false };
}

async function probe(token: string): Promise<MiniappsUsable> {
    try {
        return usableFromProbe(await miniappsApi.probe(token));
    } catch (e) {
        if (!(e instanceof MiniappsApiError) || e.status !== 404) throw e;
    }
    // 404 from the probe: either the account is outside the feature or this API predates the probe. The catalog route
    // tells the two apart (404 = off for this account, any answer = on).
    try {
        await miniappsApi.catalog(token);
        return { enabled: true, canInstall: true };
    } catch (e) {
        if (e instanceof MiniappsApiError && (e.status === 404 || e.status === 403)) return OFF;
        throw e;
    }
}

/** Ask once per session/token; resolves when the answer is known (or the ask failed, leaving it unknown). */
export function ensureMiniappsUsable(token: string | null): Promise<void> {
    if (!token) return Promise.resolve();
    if (cachedFor !== token) { cachedFor = token; value = null; inflight = null; emit(); }
    if (value || inflight) return inflight ?? Promise.resolve();
    const mine = token;
    inflight = probe(token)
        .then(v => { if (cachedFor === mine) { value = v; emit(); } })
        .catch(() => { /* offline or a server error: stay unknown, the next mount asks again */ })
        .finally(() => { if (cachedFor === mine) inflight = null; });
    return inflight;
}

/**
 * Ask again WITHOUT clearing the current answer (no flash): the admin apps switch moved (`apps:access_changed`) or the
 * socket came back after being down. Hooks re-render when the new answer lands; a failed ask keeps the old one.
 */
export function refreshMiniappsUsable(token: string | null): Promise<void> {
    if (!token) return Promise.resolve();
    if (cachedFor !== token) return ensureMiniappsUsable(token);
    const mine = token;
    return probe(token)
        .then(v => { if (cachedFor === mine && (!value || value.enabled !== v.enabled || value.canInstall !== v.canInstall)) { value = v; emit(); } })
        .catch(() => { /* keep the last answer */ });
}

/** For tests and sign-out. */
export function resetMiniappsUsable(): void { cachedFor = null; value = null; inflight = null; emit(); }

export function peekMiniappsUsable(): MiniappsUsable | null { return value; }

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => version;

/** True once the server has said apps are not open to this account (not while the answer is still on its way). */
export function useAppsClosed(token: string | null): boolean {
    useMiniappsUsable(token);
    return !!token && cachedFor === token && value?.enabled === false;
}

/** React view of the probe. `enabled` is false until the answer arrives (install UI stays hidden while unknown). */
export function useMiniappsUsable(token: string | null): MiniappsUsable {
    useSyncExternalStore(subscribe, snapshot, snapshot);
    useEffect(() => { void ensureMiniappsUsable(token); }, [token]);
    return token && cachedFor === token && value ? value : OFF;
}
