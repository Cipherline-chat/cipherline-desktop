/**
 * "Watch Party plays videos from YouTube" consent, once per member per server and per site
 * (owner decision D2, 2026-12-12; contract §5.1). A YouTube yes is the bare server id, as it has
 * always been stored; a yes to another site is `<site>:<server id>`.
 *
 * Only a YES is remembered (encrypted at rest in secureLocalStore, backed up with the account:
 * it is the member's own choice). A "Not now" lasts until the member turns videos on from the
 * slot's own bar, for this run of the app only, so declining never sticks silently and the app
 * cannot re-ask by itself.
 */
import type { Miniapps } from '@cipherline/shared';
import * as storeModule from '../../utils/secureLocalStore';

type MediaProvider = Miniapps.MediaProvider;

export type ConsentState = 'unknown' | 'granted' | 'declined';

export interface ConsentStore {
    get(serverId: string, provider?: MediaProvider): ConsentState;
    grant(serverId: string, provider?: MediaProvider): void;
    decline(serverId: string, provider?: MediaProvider): void;
    revoke(serverId: string, provider?: MediaProvider): void;
}

export const consentKey = (userId: string) => `cipherline_miniapps_yt_consent_${userId}`;

type Store = typeof storeModule.secureLocalStore;
function store(): Store | undefined {
    try { return storeModule.secureLocalStore ?? (storeModule.default as unknown as Store); } catch { return undefined; }
}

const changed = new Set<() => void>();
/** Somebody said yes (or took it back) in this run: what waited for it draws again. */
export const subscribeConsent = (l: () => void) => { changed.add(l); return () => { changed.delete(l); }; };

const SERVER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ENTRY_RE = /^(?:(?:twitch|vimeo|soundcloud|streamable|tiktok):)?[A-Za-z0-9_-]{1,64}$/;
/** Per server and site. */
const MAX_SERVERS = 2000;
const entry = (serverId: string, provider: MediaProvider) => (provider === 'youtube' ? serverId : `${provider}:${serverId}`);

export function parseConsent(raw: string | null | undefined): string[] {
    if (!raw) return [];
    try {
        const o = JSON.parse(raw) as unknown;
        if (o && typeof o === 'object' && Array.isArray((o as { servers?: unknown }).servers)) {
            return ((o as { servers: unknown[] }).servers).filter((s): s is string => typeof s === 'string' && ENTRY_RE.test(s)).slice(-MAX_SERVERS);
        }
    } catch { /* nothing remembered */ }
    return [];
}

export function createConsentStore(userId: string, backing: Pick<Store, 'getItem' | 'setItem'> | undefined = store()): ConsentStore {
    const declined = new Set<string>();
    const key = consentKey(userId);
    const read = () => { try { return parseConsent(backing?.getItem(key)); } catch { return []; } };
    const write = (servers: string[]) => {
        try { backing?.setItem(key, JSON.stringify({ servers: servers.slice(-MAX_SERVERS) })); } catch { /* best effort: asked again next time */ }
        changed.forEach(l => l());
    };
    return {
        get(serverId, provider = 'youtube') {
            const e = entry(serverId, provider);
            if (read().includes(e)) return 'granted';
            return declined.has(e) ? 'declined' : 'unknown';
        },
        grant(serverId, provider = 'youtube') {
            if (!SERVER_ID_RE.test(serverId)) return;
            const e = entry(serverId, provider);
            declined.delete(e);
            write([...read().filter((x) => x !== e), e]);
        },
        decline(serverId, provider = 'youtube') {
            declined.add(entry(serverId, provider));
        },
        revoke(serverId, provider = 'youtube') {
            const e = entry(serverId, provider);
            declined.delete(e);
            write(read().filter((x) => x !== e));
        },
    };
}
