/** The desktop's words for the two plan boxes (PlanBoxes takes them as props). */
import { formatPlanPrice, type PlanTier } from '@cipherline/shared';
import type { PlanBox } from './PlanBoxes';
import { CHECKOUT_FEATURES } from './CheckoutLayout';
import { PLUS_PERK_MESSAGES } from './plusCopy';
import { t, tDynamic } from '../../i18n';

/** `year` = the yearly price in minor units; absent/null = not sold yearly. */
export interface PlanPrice { amount: number; currency: string; founder?: boolean; year?: number | null }

const yearlyLine = (p: PlanPrice) => (typeof p.year === 'number'
    ? t('or {price}', { price: formatPlanPrice(p.year, p.currency, { period: 'yr' }) }) : undefined);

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
        perks: CHECKOUT_FEATURES.map(({ title, detail }) => ({ title, detail })),
        cta: t('Get Pro'),
        onPick: () => onPick('pro'),
    });
    return boxes;
}
