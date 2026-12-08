/**
 * Cipherline's one-month birthday (Dec 14 2026, midnight to midnight US
 * Central): the "Month One" profile effect, claimable for that one day.
 *
 * The rules live on the server (season `month-one-2026`, effect `month-one`,
 * apps/api/src/auth/profile-cosmetics.catalog.ts): claimed = in
 * `/auth/me` cosmetic_claims, on every device. This file is only WHEN the
 * desktop offers it (components/monthOne/MonthOneHost.tsx) and what it says.
 * Phone contract: docs/plans/month-one-anniversary.md.
 */
import { formatClock, formatDateTime } from './a11y/timeFormat';
import secureLocalStore from './secureLocalStore';
import { SEASON_CLAIM_GRACE_MS, seasonInstants } from './profileCosmetics';
import { t } from '../i18n';

export const MONTH_ONE_SEASON = 'month-one-2026';
export const MONTH_ONE_EFFECT = 'month-one';

/** "Not now" on this device (the server only knows claims; a dismissal stays local). */
export const MONTH_ONE_DISMISSED_KEY = 'cipherline_month_one_dismissed';

/** After landing on Home, wait this long before offering (it is not the first thing you see). */
export const LAND_DELAY_MS = 4_000;
/** A brand-new account: after onboarding ends, give them this long with their new home first. */
export const ONBOARDED_DELAY_MS = 15_000;
/** Never while typing: this long since the last key. */
export const QUIET_KEY_MS = 2_500;
/** Busy (another pop-up, a call, typing): look again this often. */
export const RETRY_MS = 2_000;

/** Fired on window to open the dialog on demand (dev preview, the harness). */
export const OPEN_MONTH_ONE_EVENT = 'cipherline:month-one-open';

export type MonthOneDecision = 'offer' | 'claimed' | 'dismissed' | 'not-today';

/**
 * Should this device offer the claim right now? Claimed (any device) beats
 * everything; outside the day nothing is offered; a "Not now" here holds for
 * the rest of the day on this device only.
 */
export function decideMonthOne(now: number, claims: readonly string[] | null | undefined, dismissed: boolean): MonthOneDecision {
    if (claims?.includes(MONTH_ONE_SEASON)) return 'claimed';
    const w = seasonInstants(MONTH_ONE_SEASON);
    if (!w || now < w.opensAt || now >= w.closesAt) return 'not-today';
    return dismissed ? 'dismissed' : 'offer';
}

/** The Claim button still works (the card was opened before midnight): the server's grace. */
export function claimStillOpen(now: number): boolean {
    const w = seasonInstants(MONTH_ONE_SEASON);
    return !!w && now >= w.opensAt && now < w.closesAt + SEASON_CLAIM_GRACE_MS;
}

/**
 * When the claim closes, in this device's clock. The day is US Central, so
 * "until 11:59 PM tonight" is only true where the last minute falls on the
 * same local evening (hour 18 or later, today); elsewhere (Paris 6:59 AM,
 * Tokyo 2:59 PM the next day) show the weekday and drop "tonight":
 * "until Tue 6:59 AM". Same rule as the phones.
 * `timeZone`/`locale` are for tests; the app uses the device's own.
 */
export function claimDeadline(now: number, opts: { timeZone?: string; locale?: string } = {}): { until: string; tonight: boolean } {
    const w = seasonInstants(MONTH_ONE_SEASON);
    if (!w) return { until: '', tonight: false };
    const last = new Date(w.closesAt - 60_000);
    const { timeZone, locale } = opts;
    const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d); // time-format-ok: day comparison only, never shown
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(last)); // time-format-ok: parsed to a number, never shown
    const tonight = hour >= 18 && day(last) === day(new Date(now));
    const until = tonight
        ? formatClock(last, locale, { timeZone, hour: 'numeric', minute: '2-digit' })
        : formatDateTime(last, locale, { timeZone, weekday: 'short', hour: 'numeric', minute: '2-digit' });
    return { until, tonight };
}

// Also held in memory: a "Not now" holds for this session even if the store refuses the write.
let dismissedHere = false;
export function readDismissed(): boolean {
    if (dismissedHere) return true;
    try { return secureLocalStore.getItem(MONTH_ONE_DISMISSED_KEY) === '1'; } catch { return false; }
}
export function writeDismissed(): void {
    dismissedHere = true;
    try { secureLocalStore.setItem(MONTH_ONE_DISMISSED_KEY, '1'); } catch { /* best effort */ }
}

/** The wording, in one place (tests and the phone doc quote it). */
export const MONTH_ONE_COPY = {
    get eyebrow() { return t('Today only'); },
    get title() { return t('Cipherline is 1 month old!'); },
    get sub() { return t('Thirty days of private messages and zero peeking. We can’t, actually. That’s the whole point.'); },
    get body() { return t('Thanks for being here this early. This profile effect only exists today: a wall of Keys that leans toward your mouse. Claim it and it stays yours, forever.'); },
    get hover() { return t('Move your mouse over the card'); },
    get claim() { return t('Claim it'); },
    get later() { return t('Not now'); },
    get laterHint() { return t('You can still grab it in Settings, Profile, until midnight.'); },
    get claimedTitle() { return t('It’s yours!'); },
    get claimedSub() { return t('Month One is on your profile now. Anyone who opens your card gets the full Keys treatment.'); },
    get claimedHint() { return t('Change it anytime in Settings, Profile.'); },
    get keepOld() { return t('Keep my old effect'); },
    get done() { return t('Done'); },
    get over() { return t('The birthday is over, so this one can’t be claimed any more. Thanks for stopping by!'); },
    get failed() { return t('That didn’t go through. Check your connection and try again.'); },
} as const;
