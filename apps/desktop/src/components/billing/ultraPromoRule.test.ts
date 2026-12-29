import { describe, expect, it } from 'vitest';
import { ultraPromoOffer, type UltraPromoStatus } from './ultraPromoRule';
import { localDay } from './trialEndingPromptRule';

const NOW = new Date('2027-01-10T12:00:00');
const day = 86_400_000;
const founder = { limit: 10000, claimed: 1, remaining: 9999, open: true, number: null, price_locked: false, lock_ended_at: null };
const plus = { price_minor: 499, year_price_minor: 5999, currency: 'usd', founder: true, can_switch: false };

const free = (over: Record<string, unknown> = {}) => ({
    subscription_status: 'trial', effective_status: 'expired', is_comp: false, trial_days_left: 0,
    trial_ends_at: new Date(NOW.getTime() - 30 * day).toISOString(), has_subscription: false,
    plan_amount: 250, plan_currency: 'usd', founder, plus, ...over,
}) as unknown as UltraPromoStatus;
const trial = (daysLeft: number, over: Record<string, unknown> = {}) =>
    free({ effective_status: 'active', trial_days_left: daysLeft, trial_ends_at: new Date(NOW.getTime() + daysLeft * day).toISOString(), ...over });
const offer = (s: UltraPromoStatus | null, record = {}) => ultraPromoOffer(s, record, NOW);

describe('ultraPromoOffer', () => {
    const pro = (over: Record<string, unknown> = {}) => free({
        subscription_status: 'active', effective_status: 'active', has_subscription: true, plan_tier: 'pro', trial_ends_at: null,
        plus: { ...plus, can_switch: true }, ...over,
    });
    it('offers Ultra to buy to a free or trial account, founding price or not', () => {
        expect(offer(free())).toMatchObject({ kind: 'get', price: { amount: 499, year: 5999, founder: true } });
        expect(offer(trial(10))?.kind).toBe('get');
        expect(offer(free({ subscription_status: 'canceled_pending' }))?.kind).toBe('get');
        expect(offer(free({ plus: { ...plus, founder: false, price_minor: 999 } }))).toMatchObject({ price: { amount: 999, founder: false } });
    });
    it('offers the upgrade to a subscriber the server says can switch', () => {
        expect(offer(pro())).toMatchObject({ kind: 'upgrade', price: { amount: 499, founder: true } });
        expect(offer(pro({ plus: { ...plus, founder: false, price_minor: 999, can_switch: true } }))?.kind).toBe('upgrade');
    });
    it('needs Ultra on sale with a price', () => {
        expect(offer(null)).toBeNull();
        expect(offer(free({ plus: null }))).toBeNull();
        expect(offer(free({ plus: { ...plus, price_minor: null } }))).toBeNull();
        expect(offer(pro({ plus: { ...plus, can_switch: true, price_minor: null } }))).toBeNull();
    });
    it('never to someone with Ultra, a comp, a gift, a failed payment or a plan that cannot switch', () => {
        expect(offer(free({ plan_tier: 'plus' }))).toBeNull();
        expect(offer(pro({ plan_tier: 'plus' }))).toBeNull();
        expect(offer(free({ is_comp: true }))).toBeNull();
        expect(offer(pro({ is_comp: true }))).toBeNull();
        expect(offer(free({ gift_pro_until: '2099-01-01T00:00:00Z' }))).toBeNull();
        expect(offer(free({ has_subscription: true }))).toBeNull();
        expect(offer(free({ subscription_status: 'past_due' }))).toBeNull();
        expect(offer(pro({ plus }))).toBeNull();
    });
    it('leaves the floor to the trial-ending prompt', () => {
        expect(offer(trial(3))).toBeNull();
        expect(offer(trial(1))).toBeNull();
        expect(offer(free({ trial_ends_at: new Date(NOW.getTime() - 2 * day).toISOString() }))).toBeNull();
        expect(offer(free(), { ended: localDay(NOW) })).toBeNull();
        expect(offer(free(), { ended: '2027-01-01' })).not.toBeNull();
    });
});
