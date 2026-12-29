/* ── EU / EEA / UK consumer rules for the paid subscription ──────────────────
 *
 * Pure helpers for selling Cipherline Pro to consumers in the EEA and the UK.
 * See docs/compliance/selling-worldwide/consumer-checkout.md for the legal shape
 * and the engineering spec. NOTHING here is wired into a checkout yet: it is the
 * single definition both checkouts (website + desktop) and the API will share
 * once the EU/UK block (BILLING_BLOCKED_COUNTRIES) is lifted.
 *
 * Kept separate from the U.S. auto-renewal disclosure in billing.ts on purpose:
 * that text is hashed and versioned, and released clients send its exact
 * version. A second, feature-detected withdrawal consent leaves U.S. buyers and
 * older clients untouched.
 */
import type { PlanTier } from './plans';

/** The 27 EU member states (ISO 3166-1 alpha-2; Greece is GR, not EL). */
export const EU_MEMBER_STATES: readonly string[] = [
    'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE',
    'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
];

/** EEA members outside the EU: the Consumer Rights Directive applies there too. */
export const EEA_NON_EU: readonly string[] = ['IS', 'LI', 'NO'];

/**
 * Billing countries whose consumers get the 14-day withdrawal right on a
 * digital-service contract: EU + EEA (Consumer Rights Directive 2011/83/EU) and
 * the UK (Consumer Contracts Regulations 2013). Switzerland has no equivalent
 * statutory right for online contracts, so it is not listed.
 */
export const WITHDRAWAL_RIGHT_COUNTRIES: readonly string[] = [...EU_MEMBER_STATES, ...EEA_NON_EU, 'GB'];

/**
 * Countries where a price shown to consumers must already include VAT/GST.
 * EEA + UK (Price Indication Directive 98/6/EC and the UK equivalent), plus
 * Switzerland, Australia, New Zealand and Japan, whose consumer rules also
 * expect a tax-inclusive total. Verify before relying on a non-EEA entry;
 * showing an inclusive price where it is not required is harmless.
 */
export const TAX_INCLUSIVE_DISPLAY_COUNTRIES: readonly string[] = [
    ...WITHDRAWAL_RIGHT_COUNTRIES, 'CH', 'AU', 'NZ', 'JP',
];

function normalize(country: string | null | undefined): string | null {
    const c = (country ?? '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(c)) return null;
    return c === 'UK' ? 'GB' : c;
}

/** Does a consumer billed in this country have the 14-day withdrawal right? Unknown = false. */
export function withdrawalRightApplies(country: string | null | undefined): boolean {
    const c = normalize(country);
    return c !== null && WITHDRAWAL_RIGHT_COUNTRIES.includes(c);
}

/** Must the price shown to a buyer in this country include tax? Unknown = false. */
export function priceDisplayIncludesTax(country: string | null | undefined): boolean {
    const c = normalize(country);
    return c !== null && TAX_INCLUSIVE_DISPLAY_COUNTRIES.includes(c);
}

/** Bump whenever ANY user-visible wording in withdrawalDisclosure() changes. */
export const WITHDRAWAL_DISCLOSURE_VERSION = 'wd-2026-12-01';
/** The same words naming Ultra. */
export const ULTRA_WITHDRAWAL_DISCLOSURE_VERSION = 'wd-ultra-2026-12-28';

/** Length of the statutory withdrawal period, in days. */
export const WITHDRAWAL_PERIOD_DAYS = 14;

export interface WithdrawalDisclosure {
    version: string;
    heading: string;
    body: string;
    /** The checkbox label. The checkbox itself must start UNCHECKED and is separate
     *  from the renewal-terms checkbox. */
    consentLabel: string;
    /** Canonical text the API hashes to record what the buyer was shown. */
    text: string;
}

/**
 * The withdrawal information + express-request consent shown to EEA/UK buyers
 * next to the renewal disclosure. en-GB/en-US neutral English; no amounts, so
 * the text (and its hash) is the same for every price and interval.
 */
export function withdrawalDisclosure(plan: PlanTier = 'pro'): WithdrawalDisclosure {
    const name = plan === 'plus' ? 'Ultra' : 'Pro';
    const heading = 'Your right to withdraw';
    const body =
        `You can withdraw from this subscription within ${WITHDRAWAL_PERIOD_DAYS} days of subscribing, ` +
        `without giving a reason, using "Withdraw from contract here" at cipherline.chat/account ` +
        `or by telling us at hello@cipherline.chat. Because ${name} starts as soon as you pay, if you ` +
        `withdraw you pay only for the days you used, and we refund the rest within 14 days to ` +
        `your original payment method.`;
    const consentLabel =
        `I ask for Cipherline ${name} to start immediately, during the ${WITHDRAWAL_PERIOD_DAYS}-day ` +
        `withdrawal period, and I understand that if I withdraw I will pay for the days I have used.`;
    return {
        version: plan === 'plus' ? ULTRA_WITHDRAWAL_DISCLOSURE_VERSION : WITHDRAWAL_DISCLOSURE_VERSION,
        heading,
        body,
        consentLabel,
        text: [heading, body, consentLabel].join('\n'),
    };
}

/** Bump whenever ANY user-visible wording in hostingWithdrawalDisclosure() changes. */
export const HOSTING_WITHDRAWAL_DISCLOSURE_VERSION = 'wd-hosting-2026-12-26';

/**
 * The same information for a Cipherline hosting plan (third-party apps and bots, developer portal). The portal shows
 * exactly these strings and the API records the hash of `text`, so the record matches what the buyer saw.
 */
export function hostingWithdrawalDisclosure(): WithdrawalDisclosure {
    const heading = 'Your right to withdraw';
    const body =
        `You can withdraw within ${WITHDRAWAL_PERIOD_DAYS} days of buying, without giving a reason, by writing to ` +
        `hello@cipherline.chat. Because hosting starts as soon as you pay, if you withdraw you pay only for the days ` +
        `you used, and we refund the rest within 14 days to your original payment method.`;
    const consentLabel =
        `I ask for hosting to start immediately, during the ${WITHDRAWAL_PERIOD_DAYS}-day withdrawal period, and I ` +
        `understand that if I withdraw I will pay for the days I have used.`;
    return {
        version: HOSTING_WITHDRAWAL_DISCLOSURE_VERSION,
        heading,
        body,
        consentLabel,
        text: [heading, body, consentLabel].join('\n'),
    };
}

export const BOOST_WITHDRAWAL_DISCLOSURE_VERSION = 'wd-boost-2026-12-26';

/** The same information for server boosts. The website shows exactly these strings and the API records their hash. */
export function boostWithdrawalDisclosure(): WithdrawalDisclosure {
    const heading = 'Your right to withdraw';
    const body =
        `You can withdraw within ${WITHDRAWAL_PERIOD_DAYS} days of buying, without giving a reason, by writing to ` +
        `hello@cipherline.chat. Because boosts start as soon as you pay, if you withdraw you pay only for the days ` +
        `you had them, and we refund the rest within 14 days to your original payment method.`;
    const consentLabel =
        `I ask for my boosts to start immediately, during the ${WITHDRAWAL_PERIOD_DAYS}-day withdrawal period, and I ` +
        `understand that if I withdraw I will pay for the days I have used.`;
    return {
        version: BOOST_WITHDRAWAL_DISCLOSURE_VERSION,
        heading,
        body,
        consentLabel,
        text: [heading, body, consentLabel].join('\n'),
    };
}

export const GIFT_WITHDRAWAL_DISCLOSURE_VERSION = 'wd-gift-2026-12-28';

/** The same information for a gift. Both apps and the website show exactly these strings and the API records their hash. */
export function giftWithdrawalDisclosure(): WithdrawalDisclosure {
    const heading = 'Your right to withdraw';
    const body =
        `You can withdraw within ${WITHDRAWAL_PERIOD_DAYS} days of buying, without giving a reason, by writing to ` +
        `hello@cipherline.chat. If your friend has not opened the gift, you get everything back. If they have, you pay ` +
        `only for the days they used. We refund you within 14 days to your original payment method.`;
    const consentLabel =
        `I ask for my friend to be able to use the gift immediately, during the ${WITHDRAWAL_PERIOD_DAYS}-day withdrawal ` +
        `period, and I understand that if I withdraw I will pay for the days they have used.`;
    return {
        version: GIFT_WITHDRAWAL_DISCLOSURE_VERSION,
        heading,
        body,
        consentLabel,
        text: [heading, body, consentLabel].join('\n'),
    };
}

/** What a checkout sends alongside `consent` for an EEA/UK buyer. */
export interface WithdrawalConsentPayload {
    /** Literally true: the buyer ticked the (initially unchecked) box. */
    accepted: true;
    disclosure_version: string;
}

export function withdrawalConsentPayload(plan: PlanTier = 'pro'): WithdrawalConsentPayload {
    return { accepted: true, disclosure_version: withdrawalDisclosure(plan).version };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The last moment a withdrawal is in time: the end (23:59:59.999 UTC) of the
 * 14th day after the day the contract was concluded. The day of conclusion is not
 * counted (Regulation 1182/71 Art. 3(1)), and using the UTC end of day errs in
 * the consumer's favour for every European time zone.
 */
export function withdrawalDeadline(contractStart: Date): Date {
    const startDayUtc = Date.UTC(
        contractStart.getUTCFullYear(), contractStart.getUTCMonth(), contractStart.getUTCDate(),
    );
    return new Date(startDayUtc + (WITHDRAWAL_PERIOD_DAYS + 1) * DAY_MS - 1);
}

export function withinWithdrawalPeriod(contractStart: Date, at: Date): boolean {
    return at.getTime() >= contractStart.getTime() && at.getTime() <= withdrawalDeadline(contractStart).getTime();
}

/**
 * Refund owed on withdrawal (CRD Art. 14(3)): everything paid for the period,
 * less an amount proportionate to the time Pro was provided before withdrawal.
 * Integer minor units. The consumer's charge is rounded DOWN, so any rounding
 * goes in the consumer's favour. Withdrawal at or before the period start
 * refunds everything; at or after its end, nothing.
 */
export function proportionateRefundMinor(input: {
    amountPaidMinor: number;
    periodStart: Date;
    periodEnd: Date;
    withdrawnAt: Date;
}): number {
    const paid = Math.max(0, Math.trunc(input.amountPaidMinor));
    const start = input.periodStart.getTime();
    const end = input.periodEnd.getTime();
    const at = input.withdrawnAt.getTime();
    if (!(end > start) || !Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(at)) return paid;
    if (at <= start) return paid;
    if (at >= end) return 0;
    const used = Math.floor((paid * (at - start)) / (end - start));
    return paid - used;
}

/* ── Pricing currency ──────────────────────────────────────────────────────
 * Owner decision 2026-12-01: the SAME numbers as USD, in pounds for the UK and
 * euros for the EU/EEA (£/€4.99, founding £/€2.50, yearly 49.99 / 30.00),
 * tax-inclusive. Everyone else pays USD. The API falls back to USD whenever the
 * Price for a currency is not configured, so this mapping alone changes no
 * charge.
 */
export type PricingCurrency = 'usd' | 'gbp' | 'eur';
export const PRICING_CURRENCIES: readonly PricingCurrency[] = ['usd', 'gbp', 'eur'];

/** Which currency a buyer in this country is offered. Unknown = usd. */
export function pricingCurrencyForCountry(country: string | null | undefined): PricingCurrency {
    const c = normalize(country);
    if (c === 'GB') return 'gbp';
    if (c !== null && (EU_MEMBER_STATES.includes(c) || EEA_NON_EU.includes(c))) return 'eur';
    return 'usd';
}

/** API error code: an EEA/UK buyer's checkout arrived without the withdrawal consent. */
export const WITHDRAWAL_CONSENT_REQUIRED_CODE = 'WITHDRAWAL_CONSENT_REQUIRED';
/** API error code: the withdrawal consent names a disclosure version the server does not serve. */
export const WITHDRAWAL_CONSENT_STALE_CODE = 'WITHDRAWAL_CONSENT_STALE';
