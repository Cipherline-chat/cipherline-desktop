/**
 * "Watch Party plays videos from YouTube" consent, once per member per server
 * (owner decision D2, 2026-12-12; contract §5.1).
 *
 * Only a YES is remembered (encrypted at rest in secureLocalStore, backed up with the account:
 * it is the member's own choice). A "Not now" lasts until the member turns videos on from the
 * slot's own bar, for this run of the app only, so declining never sticks silently and the app
 * cannot re-ask by itself.
 */
import * as storeModule from '../../utils/secureLocalStore';

export type ConsentState = 'unknown' | 'granted' | 'declined';

export interface ConsentStore {
    get(serverId: string): ConsentState;
    grant(serverId: string): void;
    decline(serverId: string): void;
    revoke(serverId: string): void;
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
const MAX_SERVERS = 500;

export function parseConsent(raw: string | null | undefined): string[] {
    if (!raw) return [];
    try {
        const o = JSON.parse(raw) as unknown;
        if (o && typeof o === 'object' && Array.isArray((o as { servers?: unknown }).servers)) {
            return ((o as { servers: unknown[] }).servers).filter((s): s is string => typeof s === 'string' && SERVER_ID_RE.test(s)).slice(-MAX_SERVERS);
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
        get(serverId) {
            if (read().includes(serverId)) return 'granted';
            return declined.has(serverId) ? 'declined' : 'unknown';
        },
        grant(serverId) {
            if (!SERVER_ID_RE.test(serverId)) return;
            declined.delete(serverId);
            const s = read().filter((x) => x !== serverId);
            write([...s, serverId]);
        },
        decline(serverId) {
            declined.add(serverId);
        },
        revoke(serverId) {
            declined.delete(serverId);
            write(read().filter((x) => x !== serverId));
        },
    };
}
