/** Whether this account can buy Ultra outright (not switch to it): nothing running to bill alongside. */
import type { PlusOffer } from '@cipherline/shared';

export interface PlanOfferStatus {
    plus?: PlusOffer | null;
    plan_tier?: string | null;
    is_comp?: boolean;
    gift_pro_until?: string | null;
    subscription_status?: string | null;
    effective_status?: string | null;
}

export function canBuyUltra(status: PlanOfferStatus | null | undefined): boolean {
    if (!status?.plus || status.plan_tier === 'plus' || status.is_comp === true) return false;
    if (status.gift_pro_until && new Date(status.gift_pro_until).getTime() > Date.now()) return false;
    if (status.subscription_status === 'past_due' || status.plus.can_switch) return false;
    return status.subscription_status === 'trial' || status.effective_status === 'expired';
}
