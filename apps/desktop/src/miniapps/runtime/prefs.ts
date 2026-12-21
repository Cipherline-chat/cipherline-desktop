/**
 * Per member, per install app preferences (contract §6.3 `prefs.get/set`, ≤ 16 KB each), kept on this device only.
 * The platform hosts hold no prefs store, so they live here in secureLocalStore (AES-GCM at rest, per account), one
 * key per account: `cipherline_miniapps_prefs_<uid>` → { install_id: value }. Classified in backupRegistry.
 */
import secureLocalStore from '../../utils/secureLocalStore';
import { LIMITS } from '../contract';
import { wireBytes } from '../bridge/limits';

/** Bounds the map so a stale account never grows without limit (each value is already ≤ 16 KB). */
const MAX_INSTALLS = 64;
const key = (uid: string) => `cipherline_miniapps_prefs_${uid}`;

function readAll(uid: string): Record<string, unknown> {
    try {
        const v = JSON.parse(secureLocalStore.getItem(key(uid)) ?? '{}');
        return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
    } catch { return {}; }
}

export function prefsGet(uid: string, installId: string): unknown {
    const v = readAll(uid)[installId];
    return v === undefined ? null : v;
}

export function prefsSet(uid: string, installId: string, value: unknown): void {
    if (wireBytes(value) > LIMITS.prefsBytes) throw new RangeError('prefs too large');
    const all = readAll(uid);
    delete all[installId];
    if (value !== null && value !== undefined) all[installId] = value;
    const ids = Object.keys(all);
    for (const id of ids.slice(0, Math.max(0, ids.length - MAX_INSTALLS))) delete all[id];
    secureLocalStore.setItem(key(uid), JSON.stringify(all));
}

/** Removing an app (or clearing its data) forgets its prefs on this device. */
export function prefsForget(uid: string, installId: string): void {
    const all = readAll(uid);
    if (!(installId in all)) return;
    delete all[installId];
    secureLocalStore.setItem(key(uid), JSON.stringify(all));
}
