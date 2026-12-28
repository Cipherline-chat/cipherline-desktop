/**
 * The game badge on the server rail: which of my servers have somebody playing or watching in an app's room right now
 * (Watch Party, Table Flip, Word Noodle, Party Box and any app with rooms).
 *
 * One request (`GET miniapps/me/here`) answers for every server, under the same rules as the faces on the channel list:
 * open rooms only, only apps this member may use, "appear offline" respected. It is asked again on the faces push, after
 * a reconnect, after this member walks into or out of a room, and at the pace the server names while the window is
 * visible. An API without the route: no badges, and it is not asked again.
 */
import { useEffect, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { onFacesPush, WATCH_CHANGED_EVENT } from './roomFaces';

export interface ServerParty {
    /** How many people are in a room somewhere on this server. */
    count: number;
    /** Some of their names, for the hover card. */
    names: string[];
    /** The apps they are in. */
    apps: string[];
}

export const NO_PARTIES: ReadonlyMap<string, ServerParty> = new Map();

const MIN_GAP_MS = 2_000;
const RETRY_MS = 60_000;
/** After my own walking in or out: the server's shared answer runs out a few seconds later. */
const OWN_CHANGE_MS = 7_000;

const texts = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.slice(0, max) : [])
    .flatMap((x) => (typeof x === 'string' && x ? [x.slice(0, 64)] : []));

/** The answer as far as it can be trusted: anything odd is left out. */
export function parseParties(raw: unknown): { servers: Map<string, ServerParty>; pollMs: number } {
    const r = (raw ?? {}) as { servers?: unknown; poll_ms?: unknown };
    const servers = new Map<string, ServerParty>();
    for (const s of Array.isArray(r.servers) ? r.servers.slice(0, 500) : []) {
        const { server_id, count, people, apps } = (s ?? {}) as { server_id?: unknown; count?: unknown; people?: unknown; apps?: unknown };
        if (typeof server_id !== 'string' || !server_id || server_id.length > 64) continue;
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) continue;
        const names = texts((Array.isArray(people) ? people.slice(0, 20) : []).map((p) => (p as { name?: unknown } | null)?.name), 20);
        servers.set(server_id, { count, names, apps: texts(apps, 10) });
    }
    const pollMs = typeof r.poll_ms === 'number' && r.poll_ms > 0 ? Math.min(Math.max(r.poll_ms, 15_000), 600_000) : 0;
    return { servers, pollMs };
}

const same = (a: ReadonlyMap<string, ServerParty>, b: ReadonlyMap<string, ServerParty>) => a.size === b.size
    && [...b].every(([id, n]) => { const o = a.get(id); return !!o && o.count === n.count && o.names.join('\n') === n.names.join('\n') && o.apps.join('\n') === n.apps.join('\n'); });

/** Keeps asking while the returned stop is not called. `onChange` hears only real changes. */
export function followServerParties(token: string, onChange: (next: ReadonlyMap<string, ServerParty>) => void): () => void {
    let stopped = false;
    let unsupported = false;
    let asking = false;
    let again = false;
    let askedAt = -Infinity;
    let shown: ReadonlyMap<string, ServerParty> = NO_PARTIES;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let due = Infinity;
    let followUp: ReturnType<typeof setTimeout> | null = null;

    const visible = () => document.visibilityState !== 'hidden';
    const clear = () => { if (timer) clearTimeout(timer); timer = null; due = Infinity; };
    /** Ask in `ms` at the latest; an earlier ask already planned stands. */
    const soon = (ms: number) => {
        if (stopped || unsupported) return;
        const at = Date.now() + Math.max(ms, askedAt + MIN_GAP_MS - Date.now(), 0);
        if (at >= due) return;
        clear();
        due = at;
        timer = setTimeout(() => { clear(); void ask(); }, at - Date.now());
    };
    const apply = (next: ReadonlyMap<string, ServerParty>) => {
        if (same(shown, next)) return;
        shown = next;
        onChange(next);
    };

    async function ask(): Promise<void> {
        if (stopped || !visible()) return;
        if (asking) { again = true; return; }
        asking = true;
        askedAt = Date.now();
        try {
            const res = await axios.get(apiUrl`/miniapps/me/here`, { headers: { Authorization: `Bearer ${token}` } });
            if (stopped) return;
            const got = parseParties(res.data);
            apply(got.servers);
            if (got.pollMs) soon(got.pollMs * (0.85 + Math.random() * 0.3));
        } catch (e) {
            if (stopped) return;
            const r = (e as { response?: { status?: number; data?: { code?: unknown } } }).response;
            if (r?.status === 404 || r?.status === 403) {
                // No code: the route does not exist on this API. With one: apps are not for this account, for now; a
                // reconnect asks again.
                if (r.status === 404 && typeof r.data?.code !== 'string') unsupported = true;
                apply(NO_PARTIES);
            } else soon(RETRY_MS);
        } finally {
            asking = false;
            if (again && !stopped) { again = false; soon(MIN_GAP_MS); }
        }
    }

    const stopPush = onFacesPush((_server, spreadMs) => soon(Math.random() * Math.min(Math.max(spreadMs, 0), 120_000)));
    const onVisible = () => { if (visible()) soon(Math.random() * 500); };
    const onSocket = () => soon(Math.random() * 3_000);
    const onWatch = () => {
        soon(1_500);
        if (followUp) clearTimeout(followUp);
        followUp = setTimeout(() => soon(0), OWN_CHANGE_MS);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('cipherline:ws-connected', onSocket);
    window.addEventListener(WATCH_CHANGED_EVENT, onWatch);
    soon(0);

    return () => {
        stopped = true;
        clear();
        if (followUp) clearTimeout(followUp);
        stopPush();
        document.removeEventListener('visibilitychange', onVisible);
        window.removeEventListener('cipherline:ws-connected', onSocket);
        window.removeEventListener(WATCH_CHANGED_EVENT, onWatch);
    };
}

/** For the rail. `serverKey` names the servers joined, so joining or leaving one asks again. */
export function useServerParties(token: string | null, userId: string | null | undefined, serverKey: string): ReadonlyMap<string, ServerParty> {
    // Held with the account it belongs to, so another account never shows the last one's badges.
    const [got, setGot] = useState<{ account: string; map: ReadonlyMap<string, ServerParty> }>({ account: '', map: NO_PARTIES });
    const account = userId ?? '';
    useEffect(() => (token && serverKey ? followServerParties(token, (map) => setGot({ account, map })) : undefined), [token, account, serverKey]);
    return got.account === account ? got.map : NO_PARTIES;
}
