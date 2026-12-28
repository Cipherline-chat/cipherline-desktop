/**
 * The one-time "Apps and bots are here" announcement: who gets it.
 *
 * Only people who UPDATED, never a fresh install. "Updated" means this device
 * already had a What's new version recorded (utils/whatsNew.ts) the first time a
 * build with this announcement ran. That answer is written down once, BEFORE
 * What's new records the current version, so a fresh install stays `done` for
 * good. An updater stays `pending` until the dialog has actually opened, which
 * may be weeks later (apps and bots can be switched on for them after the
 * update).
 *
 * Stored in secureLocalStore (per account, encrypted), never leaves the device.
 */
import secureLocalStore from './secureLocalStore';

export const APPS_ANNOUNCE_KEY = 'cipherline_apps_announce';
export type AppsAnnounceState = 'pending' | 'done';

export function readAppsAnnounce(): AppsAnnounceState | null {
    try {
        const v = secureLocalStore.getItem(APPS_ANNOUNCE_KEY);
        return v === 'pending' || v === 'done' ? v : null;
    } catch { return null; }
}

export function writeAppsAnnounce(state: AppsAnnounceState): void {
    try { secureLocalStore.setItem(APPS_ANNOUNCE_KEY, state); } catch { /* best effort */ }
}

/** Decide once. `lastSeenVersion` is What's new's record as it was BEFORE this launch wrote to it. */
export function noteAppsAnnounceEligibility(lastSeenVersion: string | null): AppsAnnounceState {
    const had = readAppsAnnounce();
    if (had) return had;
    const state: AppsAnnounceState = lastSeenVersion ? 'pending' : 'done';
    writeAppsAnnounce(state);
    return state;
}
