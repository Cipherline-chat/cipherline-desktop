/**
 * The faces on an app's row in the channel list (contract §22): who has one of the app's open rooms open right now.
 *
 * One request answers for every app of the server on screen. It is asked again when the server says the faces changed
 * (an ordinary server), at the calm pace the server names while the window is visible (which is all a large server gets),
 * after a reconnect, and after this member walked into or out of a room. Each row reads only its own app, so one change
 * redraws one row. An API without the route: nothing is shown and it is not asked again.
 */
import { useEffect, useSyncExternalStore } from 'react';
import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { SERVER_ROSTER_EVENT } from '../../utils/modEvents';

export interface AppFace { userId: string; name: string; avatarId: string | null }
export interface AppFaces { people: readonly AppFace[]; count: number }

/** Fired by presence.ts when this window starts or stops watching a session, or says a room's game is over. */
export const WATCH_CHANGED_EVENT = 'cipherline:miniapp-watch';

const MIN_GAP_MS = 2_000;
const RETRY_MS = 60_000;
/** Faces older than this are not put back up when a server comes back on screen. */
const STALE_MS = 60_000;

const faces = new Map<string, AppFaces>();
const byServer = new Map<string, { ids: string[]; at: number }>();
const rowListeners = new Set<() => void>();
const pushListeners = new Set<(serverId: string, spreadMs: number) => void>();
/** The API has no such route (it predates this): not asked again for this account. */
let unsupported = false;
let account: string | null = null;

const emit = () => { for (const l of [...rowListeners]) l(); };
const subscribe = (l: () => void) => { rowListeners.add(l); return () => { rowListeners.delete(l); }; };

export const appFaces = (installId: string): AppFaces | null => faces.get(installId) ?? null;
export const useAppFaces = (installId: string): AppFaces | null => {
    const read = () => appFaces(installId);
    return useSyncExternalStore(subscribe, read, read);
};

/** `miniapp:faces` (wsBus.ts). */
export function facesChanged(serverId: string, spreadMs: number): void {
    for (const l of [...pushListeners]) l(serverId, spreadMs);
}

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** The answer as far as it can be trusted: anything odd is left out. */
export function parseFaces(raw: unknown): { apps: Map<string, AppFaces>; pollMs: number; cacheMs: number } {
    const r = (raw ?? {}) as { apps?: unknown; poll_ms?: unknown; cache_ms?: unknown };
    const apps = new Map<string, AppFaces>();
    for (const a of Array.isArray(r.apps) ? r.apps.slice(0, 50) : []) {
        const { install_id, people, count } = (a ?? {}) as { install_id?: unknown; people?: unknown; count?: unknown };
        if (!isText(install_id, 64) || !Array.isArray(people) || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) continue;
        const shown = people.slice(0, 3).flatMap((p): AppFace[] => {
            const { user_id, name, avatar_url } = (p ?? {}) as { user_id?: unknown; name?: unknown; avatar_url?: unknown };
            if (!isText(user_id, 64)) return [];
            return [{ userId: user_id, name: typeof name === 'string' ? name.slice(0, 64) : '', avatarId: isText(avatar_url, 512) ? avatar_url : null }];
        });
        if (shown.length) apps.set(install_id, { people: shown, count: Math.max(count, shown.length) });
    }
    const ms = (v: unknown, min: number) => (typeof v === 'number' && v > 0 ? Math.min(Math.max(v, min), 600_000) : 0);
    return { apps, pollMs: ms(r.poll_ms, 15_000), cacheMs: ms(r.cache_ms, 1_000) };
}

const same = (a: AppFaces | undefined, b: AppFaces) => !!a && a.count === b.count && a.people.length === b.people.length
    && a.people.every((p, i) => p.userId === b.people[i].userId && p.name === b.people[i].name && p.avatarId === b.people[i].avatarId);

function apply(serverId: string, apps: Map<string, AppFaces>): void {
    let changed = false;
    for (const id of byServer.get(serverId)?.ids ?? []) if (!apps.has(id)) changed = faces.delete(id) || changed;
    for (const [id, next] of apps) if (!same(faces.get(id), next)) { faces.set(id, next); changed = true; }
    byServer.set(serverId, { ids: [...apps.keys()], at: Date.now() });
    if (changed) emit();
}

/** For tests and account changes. */
export function resetRoomFaces(): void { faces.clear(); byServer.clear(); unsupported = false; account = null; emit(); }

/** Keeps one server's faces up to date while it is on screen. Returns the stop. */
export function followRoomFaces(serverId: string, token: string, userId: string = ''): () => void {
    // By account, not by token: a renewed token must not blink the faces off.
    if (account !== null && account !== userId) resetRoomFaces();
    account = userId;
    const had = byServer.get(serverId);
    if (had && Date.now() - had.at > STALE_MS) apply(serverId, new Map());
    if (unsupported) return () => { /* nothing to follow */ };

    let stopped = false;
    let asking = false;
    let again = false;
    let askedAt = -Infinity;
    let cacheMs = 5_000;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let due = Infinity;
    /** After a change of my own: one more look once the server's shared answer has run out. */
    let followUp: ReturnType<typeof setTimeout> | null = null;

    const visible = () => document.visibilityState !== 'hidden';
    const clear = () => { if (timer) clearTimeout(timer); timer = null; due = Infinity; };
    /** Ask in `ms` at the latest; an earlier ask already planned stands. */
    const soon = (ms: number) => {
        if (stopped) return;
        const at = Date.now() + Math.max(ms, askedAt + MIN_GAP_MS - Date.now(), 0);
        if (at >= due) return;
        clear();
        due = at;
        timer = setTimeout(() => { clear(); void ask(); }, at - Date.now());
    };
    const stop = () => {
        stopped = true;
        clear();
        if (followUp) clearTimeout(followUp);
        pushListeners.delete(onPush);
        document.removeEventListener('visibilitychange', onVisible);
        window.removeEventListener('cipherline:ws-connected', onSocket);
        window.removeEventListener(SERVER_ROSTER_EVENT, onRoster);
        window.removeEventListener(WATCH_CHANGED_EVENT, onWatch);
    };

    async function ask(): Promise<void> {
        // Hidden: nobody is looking; coming back asks.
        if (stopped || !visible()) return;
        if (asking) { again = true; return; }
        asking = true;
        askedAt = Date.now();
        try {
            const res = await axios.get(apiUrl`/miniapps/servers/${serverId}/here`, { headers: { Authorization: `Bearer ${token}` } });
            if (stopped) return;
            const got = parseFaces(res.data);
            apply(serverId, got.apps);
            cacheMs = got.cacheMs || cacheMs;
            // 0: no app here has rooms. Not exactly in step with everybody else who asks.
            if (got.pollMs) soon(got.pollMs * (0.85 + Math.random() * 0.3));
            else stop();
        } catch (e) {
            if (stopped) return;
            const r = (e as { response?: { status?: number; data?: { code?: unknown } } }).response;
            if (r?.status === 404 || r?.status === 403) {
                // No code: the route does not exist on this API. With one: not for this account or server, for now.
                if (r.status === 404 && typeof r.data?.code !== 'string') unsupported = true;
                apply(serverId, new Map());
                stop();
            } else soon(RETRY_MS);
        } finally {
            asking = false;
            if (again && !stopped) { again = false; soon(MIN_GAP_MS); }
        }
    }

    const onPush = (sid: string, spreadMs: number) => { if (sid === serverId) soon(Math.random() * Math.min(Math.max(spreadMs, 0), 120_000)); };
    const onVisible = () => { if (visible()) soon(Math.random() * 500); };
    const onSocket = () => soon(Math.random() * 3_000);
    const onRoster = (e: Event) => { if ((e as CustomEvent<{ server_id?: string }>).detail?.server_id === serverId) soon(cacheMs + Math.random() * 2_000); };
    const onWatch = () => {
        soon(1_500);
        if (followUp) clearTimeout(followUp);
        followUp = setTimeout(() => soon(0), cacheMs + 2_000);
    };

    pushListeners.add(onPush);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('cipherline:ws-connected', onSocket);
    window.addEventListener(SERVER_ROSTER_EVENT, onRoster);
    window.addEventListener(WATCH_CHANGED_EVENT, onWatch);
    soon(0);
    return stop;
}

/**
 * For the channel list: follows `serverId` while `on`. `apps` names the app channels shown, so adding or removing one asks
 * again. It holds no state of its own: the list does not redraw when faces change.
 */
export function useFollowRoomFaces(serverId: string, token: string | null, userId: string | null | undefined, on: boolean, apps: string): void {
    useEffect(() => (on && token && apps ? followRoomFaces(serverId, token, userId ?? '') : undefined), [serverId, token, userId, on, apps]);
}

/** How many faces show where the list has room for `room` of them: a "+1" is as wide as the face it stands for, so that face shows instead. */
export function facesShown(room: number, f: { count: number; people: readonly unknown[] }): number {
    const shown = Math.min(room, f.people.length);
    return f.count - shown === 1 && f.people.length > shown ? shown + 1 : shown;
}

/** The least room (1 to 3 faces) at which face `n` (from 1) shows. */
export function faceNeeds(n: number, f: { count: number; people: readonly unknown[] }): number {
    return [1, 2, 3].find((room) => facesShown(room, f) >= n) ?? 3;
}
