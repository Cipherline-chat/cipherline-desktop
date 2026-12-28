/**
 * The "Merry Christmas" claim card, offered until New Year's (season
 * `christmas-2026`, apps/api/src/auth/profile-cosmetics.catalog.ts). Same
 * rules as the one-month birthday card (utils/monthOne.ts), on the device's own
 * calendar. The other Christmas touches: utils/christmasDay.ts.
 */
import secureLocalStore from './secureLocalStore';
import { isSeasonOpenLocal } from './profileCosmetics';
import { saysMerryChristmas } from './christmasDay';
import { t } from '../i18n';

export const CHRISTMAS_SEASON = 'christmas-2026';
/** What "Claim it" puts on your profile (the claim unlocks all five pieces). */
export const CHRISTMAS_DECORATION = 'santa-hat';
export const CHRISTMAS_EFFECT = 'santa-sleigh';
/** "Not now" on this device (the server only knows claims). */
export const CHRISTMAS_DISMISSED_KEY = 'cipherline_christmas_2026_dismissed';
export const OPEN_CHRISTMAS_EVENT = 'cipherline:christmas-open';

export type ChristmasDecision = 'offer' | 'claimed' | 'dismissed' | 'not-now';

export function decideChristmas(now: number, claims: readonly string[] | null | undefined, dismissed: boolean): ChristmasDecision {
    if (claims?.includes(CHRISTMAS_SEASON)) return 'claimed';
    if (!isSeasonOpenLocal(CHRISTMAS_SEASON, new Date(now))) return 'not-now';
    return dismissed ? 'dismissed' : 'offer';
}

let dismissedHere = false;
export function readChristmasDismissed(): boolean {
    if (dismissedHere) return true;
    try { return secureLocalStore.getItem(CHRISTMAS_DISMISSED_KEY) === '1'; } catch { return false; }
}
export function writeChristmasDismissed(): void {
    dismissedHere = true;
    try { secureLocalStore.setItem(CHRISTMAS_DISMISSED_KEY, '1'); } catch { /* best effort */ }
}

export const CHRISTMAS_COPY = {
    get eyebrow() { return t('Until New Year’s'); },
    get title() { return saysMerryChristmas(new Date(Date.now())) ? t('Merry Christmas!') : t('Christmas 2026'); },
    get sub() { return t('A little present from us: a Christmas set for your profile.'); },
    get body() { return t('A Santa hat, holiday lights, a holly wreath, Santa’s sleigh and wrapping paper. Claim it and they stay yours, forever.'); },
    get hover() { return t('Your card, with the Santa hat and sleigh'); },
    get claim() { return t('Claim it'); },
    get later() { return t('Not now'); },
    get hint() { return t('Free until New Year’s.'); },
    get claimedTitle() { return t('It’s yours!'); },
    get claimedSub() { return t('You’re wearing the Santa hat and sleigh. The other three pieces are in Settings, Profile.'); },
    get claimedHint() { return t('Change it anytime in Settings, Profile.'); },
    get keepOld() { return t('Keep my old look'); },
    get done() { return t('Done'); },
    get over() { return t('Christmas is over, so this set can’t be claimed any more. Happy New Year!'); },
    get notYet() { return t('The Christmas set isn’t ready just yet. Nothing is wrong on your end, and we’ll offer it again later.'); },
    get close() { return t('Close'); },
    get failed() { return t('That didn’t go through. Check your connection and try again.'); },
} as const;
