/**
 * The one-time "Introducing Ultra" pop-up: who is owed it.
 *
 * Only people who UPDATED, never a fresh install or a new account (owner,
 * 2026-12-28: new members get the offer when their trial runs out). Same test
 * as the apps-and-bots pop-up (utils/appsAnnouncement.ts): "updated" means this
 * device already had a What's new version recorded for the account the first
 * time a build with this pop-up ran. Every release since October 2026 records
 * one, so existing installs count although this code is new to them. The answer
 * is written once, BEFORE What's new records the current version.
 *
 * Stored in secureLocalStore (per account, encrypted), never leaves the device.
 */
import secureLocalStore from './secureLocalStore';

export const ULTRA_PROMO_KEY = 'cipherline_ultra_promo';
export type UltraPromoState = 'pending' | 'done';

export function readUltraPromo(): UltraPromoState | null {
    try {
        const v = secureLocalStore.getItem(ULTRA_PROMO_KEY);
        return v === 'pending' || v === 'done' ? v : null;
    } catch { return null; }
}

/** False when it could not be saved (then don't show: it would show on every launch). */
export function writeUltraPromo(state: UltraPromoState): boolean {
    try { secureLocalStore.setItem(ULTRA_PROMO_KEY, state); return true; } catch { return false; }
}

/** Decide once. `lastSeenVersion` is What's new's record as it was BEFORE this launch wrote to it. */
export function noteUltraPromoEligibility(lastSeenVersion: string | null): UltraPromoState {
    const had = readUltraPromo();
    if (had) return had;
    const state: UltraPromoState = lastSeenVersion ? 'pending' : 'done';
    writeUltraPromo(state);
    return state;
}
