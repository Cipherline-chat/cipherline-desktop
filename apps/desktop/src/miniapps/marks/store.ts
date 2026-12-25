/**
 * Unread marks of app channels (contract §25): what the server says is new in each app since this member last looked,
 * kept apart from the channel's own counts so that neither can overwrite the other. Dashboard adds the two together and
 * every badge surface reads the sum, so an app's row is marked by exactly the rule of a text channel's.
 *
 * Never saved on the device: asked again at start and on reconnect, so it agrees with the member's other devices.
 */
import { useSyncExternalStore } from 'react';
import { miniappsApi } from '../api';
import type { CountMap } from '../../utils/unreadBadges';

export interface AppMark { server_id: string; channel_id: string; install_id: string; news: number; direct: number; latest_at: string }
export type AppMarks = Readonly<Record<string, AppMark>>;
export interface NewsPush { server_id: string; channel_id: string; install_id: string; news_id: string; at: string }

const EMPTY: AppMarks = {};

export function createAppMarks() {
    let state: AppMarks = EMPTY;
    /** Up to when each channel was read here: an answer that was already on its way must not light it again. */
    const cleared = new Map<string, string>();
    const seen = new Set<string>();
    /** When another device of mine last read each channel (this device's clock). */
    const elsewhere = new Map<string, number>();
    const listeners = new Set<() => void>();
    const emit = (next: AppMarks) => { state = next; for (const l of listeners) l(); };
    const stale = (channelId: string, at: string) => at <= (cleared.get(channelId) ?? '');

    return {
        get: () => state,
        subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
        /** The server's whole answer: what it leaves out is read. */
        load(rows: readonly AppMark[]) {
            const next: Record<string, AppMark> = {};
            for (const r of rows) if (!stale(r.channel_id, r.latest_at)) next[r.channel_id] = r;
            if (Object.keys(next).length || Object.keys(state).length) emit(next);
        },
        add(p: NewsPush) {
            if (seen.has(p.news_id) || stale(p.channel_id, p.at)) return;
            if (seen.size > 500) seen.clear();
            seen.add(p.news_id);
            const was = state[p.channel_id] ?? { server_id: p.server_id, channel_id: p.channel_id, install_id: p.install_id, news: 0, direct: 0, latest_at: p.at };
            emit({ ...state, [p.channel_id]: { ...was, news: was.news + 1, latest_at: p.at > was.latest_at ? p.at : was.latest_at } });
        },
        /** Read, here or (with the server's time of it) on another device. */
        clear(channelIds: Iterable<string>, at?: string) {
            let next: Record<string, AppMark> | null = null;
            for (const id of channelIds) {
                const upTo = at ?? state[id]?.latest_at;
                if (upTo && upTo > (cleared.get(id) ?? '')) cleared.set(id, upTo);
                if (!(next ?? state)[id]) continue;
                next ??= { ...state };
                delete next[id];
            }
            if (next) emit(next);
        },
        readElsewhere(channelId: string) { elsewhere.set(channelId, Date.now()); },
        readElsewhereWithin: (channelId: string, ms: number) => Date.now() - (elsewhere.get(channelId) ?? -Infinity) < ms,
        reset() {
            elsewhere.clear();
            cleared.clear();
            seen.clear();
            if (Object.keys(state).length) emit(EMPTY);
        },
    };
}

export const appMarks = createAppMarks();

export const useAppMarks = (): AppMarks => useSyncExternalStore(appMarks.subscribe, appMarks.get, appMarks.get);

let running: Promise<void> | null = null;
let again: string | null = null;

/** Ask the server. Calls while one is on its way make one more, after it. */
export function refreshAppMarks(token: string): Promise<void> {
    if (running) { again = token; return running; }
    running = (async () => {
        let t: string | null = token;
        while (t) {
            again = null;
            try { appMarks.load((await miniappsApi.marks(t)).marks); } catch { /* an older API or no network: what is shown stays */ }
            t = again;
        }
        running = null;
    })();
    return running;
}

/**
 * The counts every badge surface reads: the channel's own plus the app's. A notice aimed at me counts like a mention
 * (red), and one post that both is new and names me is one thing. `known` leaves out channels this list does not have,
 * so nothing is counted that no row can show. Returns the SAME maps when there is nothing to add.
 */
export function withAppMarks(unread: CountMap, mentions: CountMap, marks: AppMarks, known: (channelId: string) => boolean): { unread: CountMap; mentions: CountMap } {
    let u: CountMap | null = null;
    let m: CountMap | null = null;
    for (const [id, x] of Object.entries(marks)) {
        if (!known(id)) continue;
        u ??= { ...unread };
        u[id] = (u[id] ?? 0) + Math.max(x.news, x.direct);
        if (x.direct > 0) {
            m ??= { ...mentions };
            m[id] = (m[id] ?? 0) + x.direct;
        }
    }
    return { unread: u ?? unread, mentions: m ?? mentions };
}
