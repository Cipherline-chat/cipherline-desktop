/**
 * Which turned-down join requests this account has already read (waitingStore `seen`), so the greyed rail tile does not come back after a
 * restart while the API still lists the request (one day). Ids only, newest 20, on this device (secureLocalStore, per account).
 */
import { secureLocalStore } from '../secureLocalStore';

export const DENIED_SEEN_KEY = 'cl_join_denied_seen_v1';
const MAX = 20;

export function readSeenDenials(): Set<string> {
    try {
        const raw: unknown = JSON.parse(secureLocalStore.getItem(DENIED_SEEN_KEY) ?? '[]');
        return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(-MAX) : []);
    } catch { return new Set(); }
}

export function rememberSeenDenial(id: string): void {
    try {
        const next = [...readSeenDenials()].filter((x) => x !== id).concat(id).slice(-MAX);
        secureLocalStore.setItem(DENIED_SEEN_KEY, JSON.stringify(next));
    } catch { /* best effort: at worst the tile shows again after a restart */ }
}
