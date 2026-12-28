/**
 * The paid plans: Pro, and the higher tier Ultra (owner 2026-12-26). The contract between the API and every client.
 *
 * The API decides which plan an account is on (from the Stripe Price it pays) and sends the media limits to use;
 * clients only apply what they are sent. Call media is end-to-end encrypted and passes the call server unread, so
 * frame rate and bitrate limits are applied by the client that publishes.
 */

export type PlanTier = 'pro' | 'plus';
export const PLAN_NAMES: Readonly<Record<PlanTier, string>> = { pro: 'Pro', plus: 'Ultra' };

/** Prices in minor units (USD cents). Copy only: a checkout charges the Stripe Price. */
export const PLUS_PRICE_MINOR = 999;
/** The founding price of Ultra, from the same 10,000 founder places as Pro. */
export const PLUS_FOUNDER_PRICE_MINOR = 499;
/** Ultra paid yearly (owner 2026-12-27), and its founding price. */
export const PLUS_YEARLY_PRICE_MINOR = 9999;
export const PLUS_FOUNDER_YEARLY_PRICE_MINOR = 5999;

export interface MediaLimits {
    share_max_fps: 90 | 120;
    /** The most a screen share may send, bits per second. */
    share_max_bps: number;
    /** The most the microphone is encoded at, bits per second. */
    mic_max_bps: number;
    stereo_mic: boolean;
}

/** While Ultra is not on sale (or an older API sends nothing): exactly what Pro had before it. */
export const LEGACY_MEDIA: MediaLimits = { share_max_fps: 120, share_max_bps: 20_000_000, mic_max_bps: 64_000, stereo_mic: false };
/** Pro once Ultra is on sale. */
export const PRO_MEDIA: MediaLimits = { share_max_fps: 90, share_max_bps: 20_000_000, mic_max_bps: 64_000, stereo_mic: false };
export const PLUS_MEDIA: MediaLimits = { share_max_fps: 120, share_max_bps: 30_000_000, mic_max_bps: 128_000, stereo_mic: true };
/** Stereo carries two channels, so it gets twice the room. */
export const STEREO_MIC_BPS = 192_000;

export function mediaLimitsFor(tier: PlanTier, plusOnSale: boolean): MediaLimits {
    if (tier === 'plus') return PLUS_MEDIA;
    return plusOnSale ? PRO_MEDIA : LEGACY_MEDIA;
}

/** `plus` on GET /billing/status: null when Ultra is not on sale and this account does not have it. */
export interface PlusOffer {
    /** Monthly price THIS account would pay (founder or regular), minor units; null when it could not be read. */
    price_minor: number | null;
    /** The same account's yearly price; null or missing while yearly Ultra is not on sale. */
    year_price_minor?: number | null;
    currency: string | null;
    /** The price shown is the founding price. */
    founder: boolean;
    /** This account has a running subscription it can move between Pro and Ultra. */
    can_switch: boolean;
}

export interface PlanChangePreview {
    plan: PlanTier;
    /** What is charged now, minor units; null when it could not be worked out. */
    amount_due_now: number | null;
    /** The new price, per `interval`. */
    new_price: number | null;
    /** How the new price is billed; missing (older API) = monthly. */
    interval?: 'month' | 'year';
    currency: string | null;
    /** Moving down: the ISO date it happens (the end of the month already paid for). */
    effective_at?: string | null;
}

/** Extra line shown with the bigger plan. */
export const PLUS_MORE_COMING = 'More features are coming to Ultra.';
/** What Ultra adds, in the words every screen uses. Listings never state a bitrate number. */
export const PLUS_PERKS: readonly string[] = [
    '2 free server boosts every month',
    'Screen share up to 120 FPS',
    'Higher screen share bitrate',
    'Higher call audio quality',
    'Stereo microphone in calls',
];
