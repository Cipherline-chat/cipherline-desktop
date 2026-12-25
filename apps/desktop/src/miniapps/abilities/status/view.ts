/**
 * §38, the reader's side: an app's status arrives as the app's id and sealed bytes. Where this member can use the app it
 * opens here into the usual detail lines; everywhere else it stays "In <app>".
 */
import { useEffect, useState } from 'react';
import type { GameDetail } from '../../../utils/richPresence';
import type { OpenedStatus } from './join';

let token: string | null = null;
export function setStatusViewer(t: string | null): void { token = t; seen.clear(); }

/** One open per status, however many places draw it; one that did not open is tried again later. */
const seen = new Map<string, { at: number; got: Promise<OpenedStatus | null> }>();
const RETRY_MS = 60_000;
const KEPT = 500;

function opened(userId: string, appId: string, blob: string): Promise<OpenedStatus | null> {
    const key = `${userId}|${appId}|${blob}`;
    const held = seen.get(key);
    if (held && Date.now() - held.at < RETRY_MS) return held.got;
    if (!token) return Promise.resolve(null);
    // Loaded on first use: the member list draws this hook, and must not pull the apps host in with it.
    const t = token;
    const got = import('./join').then((m) => m.openStatus(t, userId, appId, blob));
    seen.delete(key);
    if (seen.size >= KEPT) seen.delete(seen.keys().next().value!);
    seen.set(key, { at: Date.now(), got });
    return got;
}

export function withOpened(d: GameDetail, s: OpenedStatus): GameDetail {
    return { ...d, details: s.text, state: s.detail, partySize: s.partySize, partyMax: s.partyMax, start: s.since };
}

/** `d` with an app status's lines filled in, once they are open here. Anything else passes through. */
export function useAppStatusDetail<T extends GameDetail | null | undefined>(userId: string | null | undefined, d: T): T | GameDetail {
    const appId = d?.app, blob = d?.join;
    const key = userId && appId && blob && !d?.details ? `${userId}|${appId}|${blob}` : null;
    const [got, setGot] = useState<{ key: string; status: OpenedStatus } | null>(null);
    useEffect(() => {
        if (!key) return;
        let live = true;
        void opened(userId!, appId!, blob!).then((status) => { if (live && status) setGot({ key, status }); });
        return () => { live = false; };
    }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
    return d && key && got?.key === key ? withOpened(d, got.status) : d;
}
