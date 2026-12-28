import { t } from '../../i18n';

/** 'visa' -> 'Visa'. Stripe returns lowercase ids; 'amex' is the one that doesn't simply capitalise. */
export function cardBrandLabel(brand: string | null): string {
    if (!brand) return t('Card');
    if (brand === 'amex') return t('American Express');
    return brand.charAt(0).toUpperCase() + brand.slice(1);
}
