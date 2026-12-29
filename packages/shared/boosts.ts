/**
 * Server boosts - the contract between the API and every client (owner 2026-12-26).
 *
 * A boost is $2.50/month (less each when more are bought, BOOST_PRICE_STEPS), held by an account and applied to a server (any member may boost).
 * Paying Ultra subscribers (not trial, gift or comp) also hold 2 free boosts; plain Pro does not. A server's LEVEL follows the number of
 * boosts applied to it; the level sets how many in-chat apps it may run and adds saved storage on top of the
 * owner's plan. The API decides everything; clients only render what they are sent.
 */

const MB = 1024 * 1024;
const GB = 1024 * MB;

export const BOOST_PRICE_MINOR = 250;
/** The fewest boosts a purchase can hold. */
export const BOOST_MIN_PURCHASE = 2;
/**
 * Volume discount: EVERY boost in a purchase costs the price of the step its count reaches. Must match the tiers of the
 * Stripe Price (billing_scheme tiered, tiers_mode volume).
 */
export const BOOST_PRICE_STEPS: ReadonlyArray<{ from: number; each: number }> = [
    { from: 1, each: BOOST_PRICE_MINOR },
    { from: 3, each: 235 },
    { from: 6, each: 225 },
    { from: 10, each: 210 },
];
export function boostEachMinor(quantity: number): number {
    return [...BOOST_PRICE_STEPS].reverse().find((s) => quantity >= s.from)?.each ?? BOOST_PRICE_MINOR;
}
/** What `quantity` boosts cost a month. */
export function boostTotalMinor(quantity: number): number {
    return quantity * boostEachMinor(quantity);
}
/** What the discount takes off a month. */
export function boostSavingsMinor(quantity: number): number {
    return quantity * BOOST_PRICE_MINOR - boostTotalMinor(quantity);
}
/** What an app that does not ask for local prices is quoted and charged in. The numbers are the same in GBP and EUR. */
export const BOOST_PRICE_CURRENCY = 'usd';
/** GBP and EUR prices already include tax; USD has it added on top. */
export function boostPriceIncludesTax(currency: string): boolean {
    return currency.toLowerCase() !== 'usd';
}
/** Free boosts a paying Ultra subscriber holds (owner 2026-12-26: Pro has none). `pro_free` on MyBoosts keeps
 *  its name so older apps still read it. */
export const PLUS_FREE_BOOSTS = 2;
export const BOOST_MAX_PER_ACCOUNT = 100;

/** Boosts needed for level 1, 2, 3. */
export const BOOST_LEVEL_THRESHOLDS = [2, 6, 10] as const;
/** In-chat apps a server may run at levels 0..3. null = no boost limit (the server-wide technical cap still applies). */
export const BOOST_APP_LIMITS: ReadonlyArray<number | null> = [2, 4, 8, null];
/** Saved storage added at levels 0..3. */
export const BOOST_STORAGE_BONUS: readonly number[] = [0, 750 * MB, 4 * GB, 10 * GB];

export type BoostLevel = 0 | 1 | 2 | 3;

export function boostLevel(count: number): BoostLevel {
    const n = Number.isFinite(count) ? Math.floor(count) : 0;
    let level = 0;
    for (const need of BOOST_LEVEL_THRESHOLDS) if (n >= need) level++;
    return level as BoostLevel;
}

export function boostsForNextLevel(count: number): number | null {
    return BOOST_LEVEL_THRESHOLDS.find((t) => t > count) ?? null;
}

export function boostAppLimit(count: number): number | null {
    return BOOST_APP_LIMITS[boostLevel(count)];
}

export function boostStorageBonus(count: number): number {
    return BOOST_STORAGE_BONUS[boostLevel(count)];
}

/**
 * What a server's storage limit needs to know about boosts. `active: false` (the feature is not on for this server)
 * means the limits from before boosts apply, unchanged.
 */
export interface ServerBoostStorage {
    active: boolean;
    bonusBytes: number;
}

export const NO_BOOSTS: ServerBoostStorage = { active: false, bonusBytes: 0 };

export const BOOST_ERR = {
    noneAvailable: 'BOOST_NONE_AVAILABLE',
    unavailable: 'BOOSTS_NOT_AVAILABLE',
    appLimit: 'MINIAPP_BOOST_LIMIT',
    appLocked: 'MINIAPP_BOOST_LOCKED',
} as const;

/** WS event: a server's boosts changed. Payload `{ server_id }`; refetch. */
export const SERVER_BOOSTS_EVENT = 'server:boosts_changed';

/** Apps over the limit are removed, with their data, this long after they locked (servers that lost boosts only). */
export const BOOST_LOCKED_APP_REMOVE_DAYS = 30;
/** Grace after losing boosts while storage is over the limit. */
export const BOOST_STORAGE_GRACE_DAYS = 30;

/** `GET /v1/boosts/me`. */
export interface MyBoosts {
    enabled: boolean;
    total: number;
    /** Bought, through the boost subscription. */
    paid: number;
    /** Granted by hand; adds to `paid`. Absent from older APIs. */
    gifted?: number;
    pro_free: number;
    used: number;
    available: number;
    allocations: Array<{ server_id: string; server_name: string; count: number; movable: number; next_movable_at: string | null;
        /** Cancelled here: still counting until `ends_at`, then free again. */
        ending: number; ends_at: string | null }>;
    subscription: null | { status: string; quantity: number; cancel_at_period_end: boolean; current_period_end: string | null;
        /** Absent from older APIs, which bill in USD. */
        currency?: string };
}

/** `POST /v1/billing/boosts/quote`: what `quantity` boosts would cost, tax included. */
export interface BoostQuote {
    /** Boosts already paid for (0 = a first purchase). */
    current_quantity: number;
    quantity: number;
    /** Charged on confirm (0 when lowering). */
    due_now_minor: number;
    due_now_tax_minor: number;
    /** The new monthly price. */
    monthly_minor: number;
    monthly_tax_minor: number;
    currency: string;
    /** False: tax applies but there is no address yet, so the figures are before tax. */
    tax_known: boolean;
    /** Send back with the confirm, so the charge is the quoted one. */
    proration_date?: number;
    renews_at: string | null;
}

/** `GET /v1/servers/:id/boosts`. */
export interface ServerBoosts {
    enabled: boolean;
    boost_count: number;
    level: BoostLevel;
    next_level_at: number | null;
    app_limit: number | null;
    apps_used: number;
    storage_limit_bytes: number;
    my_count: number;
    my_movable: number;
    /** My boosts here that were cancelled, and when the first of them ends. */
    my_ending: number;
    ends_at: string | null;
  /** Where boosts are announced; null or absent = the welcome channel. */
  announce_channel_id?: string | null;
    my_available: number;
    boosters: Array<{ user_id: string; count: number }>;
}

/** What the website shows and the server records at boost checkout. */
export const BOOST_DISCLOSURE_VERSION = '2026-12-27a';
/** The USD text is what released apps show and hash: never change it without a new version. */
export function boostDisclosure(quantity: number, currency: string = BOOST_PRICE_CURRENCY): string {
    const code = currency.toUpperCase();
    const total = `${{ GBP: '£', EUR: '€' }[code] ?? '$'}${(boostTotalMinor(quantity) / 100).toFixed(2)} ${code}`;
    return `${total} per month (${boostPriceIncludesTax(currency) ? 'tax included' : 'plus any tax'}) for ${quantity} server boost${quantity === 1 ? '' : 's'}. ` +
        'It renews every month until you cancel. You can cancel any time in your account and keep the boosts until the month ends. ' +
        'Boosts start right away. A boost stays on the server you add it to, month after month. If you cancel it there, it stays until that month ends and then you can use it on another server. If a server loses boosts, apps over its limit stop working and are removed with their data after 30 days, ' +
        'and saved items over its storage limit can be deleted after 30 days, oldest first. Pinned messages are never deleted this way.';
}

/** The payment method already saved for Pro/Ultra, when boosts can be bought with it (GET /billing/boosts). */
export interface BoostSavedMethod {
    /** 'card', 'paypal', 'link' or 'us_bank_account'. */
    type: string;
    brand: string | null;
    last4: string | null;
}
