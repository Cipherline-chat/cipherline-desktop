/**
 * Whether this account can be shown the "Introducing Ultra" pop-up right now,
 * and what it offers (who is owed it at all: utils/ultraPromo.ts). Pure, so it
 * is unit-tested.
 *
 *  - 'get': no plan (on trial or free) and Ultra can be bought (canBuyUltra).
 *  - 'upgrade': a running subscription the server says can move to Ultra in
 *    place (`plus.can_switch`). A Pro account that can't switch sees nothing.
 *
 * Never with Ultra, a comp or a live gift. The price is what this account would
 * pay, founding or not. While the trial-ending prompt is due, or was up today,
 * that prompt has the floor.
 */
import type { FounderStatus } from '@cipherline/shared';
import { ultraOffers, type PlanPrice } from './planBoxCopy';
import { localDay, trialPromptStage, type TrialPromptRecord, type TrialPromptStatus } from './trialEndingPromptRule';
import type { PlanOfferStatus } from './planOffer';

export type UltraPromoStatus = PlanOfferStatus & Partial<TrialPromptStatus> & { founder?: FounderStatus | null };

export interface UltraPromoOffer {
    kind: 'get' | 'upgrade';
    price: PlanPrice;
}

export function ultraPromoOffer(
    status: UltraPromoStatus | null | undefined,
    trialRecord: TrialPromptRecord = {},
    now: Date = new Date(),
): UltraPromoOffer | null {
    const offer = buyOrSwitch(status);
    if (!offer) return null;
    if (trialPromptStage(status as TrialPromptStatus, now)) return null;
    const today = localDay(now);
    if (trialRecord.early === today || trialRecord.last === today || trialRecord.ended === today) return null;
    return offer;
}

function buyOrSwitch(status: UltraPromoStatus | null | undefined): UltraPromoOffer | null {
    const plus = status?.plus;
    if (!status || !plus || typeof plus.price_minor !== 'number') return null;
    if (plus.can_switch) {
        if (status.plan_tier === 'plus' || status.is_comp === true) return null;
        return {
            kind: 'upgrade',
            price: { amount: plus.price_minor, currency: plus.currency ?? status.plan_currency ?? 'usd', founder: plus.founder, year: plus.year_price_minor },
        };
    }
    if (status.has_subscription === true) return null;
    const buy = ultraOffers(status)?.plus;
    return buy ? { kind: 'get', price: buy } : null;
}
