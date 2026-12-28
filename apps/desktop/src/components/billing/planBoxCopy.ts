/** The desktop's words for the two plan boxes (PlanBoxes takes them as props). */
import { formatPlanPrice, founderOfferApplies, REGULAR_PRICE_AFTER_FOUNDERS_MINOR, type FounderStatus, type PlanTier } from '@cipherline/shared';
import { canBuyUltra, type PlanOfferStatus } from './planOffer';
import type { PlanBox } from './PlanBoxes';
import { CHECKOUT_FEATURES } from './CheckoutLayout';
import { PLUS_PERK_MESSAGES } from './plusCopy';
import { t, tDynamic } from '../../i18n';

/** Ultra's monthly price once founding spots are gone (the live Stripe Price; Pro's is the shared constant). */
export const REGULAR_ULTRA_MINOR = 999;

/** The crossed-out regular monthly price, only for a founding price that really is lower. */
export function regularPrice(p: PlanPrice, regularMinor: number): { label: string; price: string } | undefined {
    if (!p.founder || p.amount >= regularMinor) return undefined;
    return { label: t('Regular price'), price: formatPlanPrice(regularMinor, p.currency, { tax: false }) };
}

/** `year` = the yearly price in minor units; absent/null = not sold yearly. */
export interface PlanPrice { amount: number; currency: string; founder?: boolean; year?: number | null }

const yearlyLine = (p: PlanPrice) => (typeof p.year === 'number'
    ? t('or {price}', { price: formatPlanPrice(p.year, p.currency, { period: 'yr' }) }) : undefined);

type BoxStatus = PlanOfferStatus & {
    plan_amount?: number | null;
    plan_currency?: string | null;
    intervals_available?: readonly string[] | null;
    plan_prices?: { year?: { amount: number | null } | null } | null;
    founder?: FounderStatus | null;
};

/** Both plans with their prices when this account can buy Ultra; otherwise null (upsells then stay Pro-only). */
export function ultraOffers(status: BoxStatus | null | undefined): { plus: PlanPrice; pro: PlanPrice } | null {
    if (!status?.plus || !canBuyUltra(status) || typeof status.plus.price_minor !== 'number') return null;
    const currency = status.plan_currency ?? 'usd';
    return {
        plus: { amount: status.plus.price_minor, currency: status.plus.currency ?? currency, founder: status.plus.founder, year: status.plus.year_price_minor },
        pro: { amount: status.plan_amount ?? 0, currency, founder: founderOfferApplies(status.founder), year: status.intervals_available?.includes('year') ? status.plan_prices?.year?.amount : null },
    };
}

export function planBoxes(
    offers: { plus?: PlanPrice | null; pro: PlanPrice },
    onPick: (plan: PlanTier) => void,
): PlanBox[] {
    const boxes: PlanBox[] = [];
    if (offers.plus) {
        boxes.push({
            plan: 'plus',
            name: 'Cipherline Ultra', // i18n-ignore: plan name
            price: formatPlanPrice(offers.plus.amount, offers.plus.currency),
            yearly: yearlyLine(offers.plus),
            tag: offers.plus.founder ? t('Founding price') : undefined,
            regular: regularPrice(offers.plus, REGULAR_ULTRA_MINOR),
            intro: t('Everything in Pro, and:'),
            perks: PLUS_PERK_MESSAGES.map((perk) => ({ title: tDynamic(perk) })),
            cta: t('Get Ultra'),
            onPick: () => onPick('plus'),
        });
    }
    boxes.push({
        plan: 'pro',
        name: 'Cipherline Pro', // i18n-ignore: plan name
        price: formatPlanPrice(offers.pro.amount, offers.pro.currency),
        yearly: yearlyLine(offers.pro),
        tag: offers.pro.founder ? t('Founding price') : undefined,
        regular: regularPrice(offers.pro, REGULAR_PRICE_AFTER_FOUNDERS_MINOR),
        perks: CHECKOUT_FEATURES.map(({ title, detail }) => ({ title, detail })),
        cta: t('Get Pro'),
        onPick: () => onPick('pro'),
    });
    return boxes;
}
