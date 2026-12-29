// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
vi.mock('../../utils/secureLocalStore', () => ({
    default: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, whenAccountReady: () => Promise.resolve() },
}));
const sub = {
    status: null as unknown, planInterval: 'month', openInAppCheckout: vi.fn(), previewPlanChange: vi.fn(), changePlan: vi.fn(),
};
const toast = vi.fn();
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ push: toast }) }));
vi.mock('./RenewalConsent', () => ({
    RenewalConsent: (p: { checked: boolean; onChange: (v: boolean) => void }) =>
        React.createElement('input', { type: 'checkbox', id: 'consent', checked: p.checked, onChange: () => p.onChange(!p.checked) }),
}));
vi.mock('../../contexts/SubscriptionContext', () => ({ useSubscription: () => sub }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ userId: 'u1' }) }));
vi.mock('./CheckoutLayout', () => ({ CHECKOUT_FEATURES: [{ key: 'video', title: 'HD video calls', detail: '' }] }));
vi.mock('../cl', () => ({
    ClModal: (p: { open: boolean; children: React.ReactNode }) => (p.open ? React.createElement('div', { role: 'dialog' }, p.children) : null),
    ClButton: (p: { onClick: () => void; disabled?: boolean; loading?: boolean; children: React.ReactNode }) =>
        React.createElement('button', { onClick: p.onClick, disabled: p.disabled || p.loading }, p.children),
}));

import { UltraPromo, ULTRA_PROMO_DELAY_MS } from './UltraPromo';
import { noteUltraPromoEligibility, ULTRA_PROMO_KEY } from '../../utils/ultraPromo';
import { __resetSpotlight, claimSpotlight, spotlightOwner } from '../../utils/spotlight';
import { RENEWAL_DISCLOSURE_VERSION } from '@cipherline/shared';

const status = () => ({
    subscription_status: 'trial', effective_status: 'expired', is_comp: false, trial_days_left: 0, trial_ends_at: '2020-01-01T00:00:00Z',
    has_subscription: false, plan_amount: 250, plan_currency: 'usd', founder: null,
    plus: { price_minor: 499, year_price_minor: 5999, currency: 'usd', founder: true, can_switch: false },
});

let root: Root;
let el: HTMLDivElement;
const tick = (ms = ULTRA_PROMO_DELAY_MS + 50) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const render = (enabled = true, blocked = false) => act(async () => { root.render(React.createElement(UltraPromo, { enabled, blocked })); });
const mount = async (enabled = true) => { await render(enabled); await tick(); };
const shown = () => !!el.querySelector('[data-testid="ultra-promo"]');
const click = (id: string) => act(async () => { (el.querySelector(`[data-testid="${id}"] button`) as HTMLButtonElement).click(); });

beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    store.clear(); __resetSpotlight(); sub.status = status(); sub.planInterval = 'month'; toast.mockClear();
    sub.openInAppCheckout.mockReset(); sub.previewPlanChange.mockReset(); sub.changePlan.mockReset();
    el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
});
afterEach(() => { act(() => root.unmount()); el.remove(); vi.useRealTimers(); });

describe('UltraPromo', () => {
    it('shows once to someone who updated; Get Ultra opens the Ultra checkout', async () => {
        store.set('cipherline_whats_new_seen', '0.2.8');
        await mount();
        expect(shown()).toBe(true);
        expect(el.textContent).toContain('$4.99');
        expect(el.textContent).toContain('$9.99');
        expect(el.textContent).toContain('$59.99/yr + tax');
        expect(store.get(ULTRA_PROMO_KEY)).toBe('done');
        expect(spotlightOwner()).toBe('ultra-promo');
        await click('ultra-promo-get');
        expect(sub.openInAppCheckout).toHaveBeenCalledWith('plus');
        expect(shown()).toBe(false);
        expect(spotlightOwner()).toBeNull();
    });
    it('never shows on a fresh install or new account, even after What’s new records a version', async () => {
        await mount();
        expect(shown()).toBe(false);
        expect(store.get(ULTRA_PROMO_KEY)).toBe('done');
        store.set('cipherline_whats_new_seen', '0.2.9');
        expect(noteUltraPromoEligibility('0.2.9')).toBe('done');
    });
    it('does not come back', async () => {
        store.set(ULTRA_PROMO_KEY, 'done');
        store.set('cipherline_whats_new_seen', '0.2.8');
        await mount();
        expect(shown()).toBe(false);
    });
    it('waits for a calm moment and for other pop-ups', async () => {
        store.set('cipherline_whats_new_seen', '0.2.8');
        await mount(false);
        expect(shown()).toBe(false);
        claimSpotlight('apps-announcement');
        await mount(true);
        expect(shown()).toBe(false);
        expect(store.get(ULTRA_PROMO_KEY)).toBe('pending');
        __resetSpotlight();
        await tick(5000);
        expect(shown()).toBe(true);
    });
    it('steps aside for a call and returns after it', async () => {
        store.set('cipherline_whats_new_seen', '0.2.8');
        await mount();
        await render(false, true);
        expect(shown()).toBe(false);
        await render(false, false);
        expect(shown()).toBe(true);
        await click('ultra-promo-later');
        expect(shown()).toBe(false);
        expect(sub.openInAppCheckout).not.toHaveBeenCalled();
    });
    it('stays owed while the account cannot be offered it; an Ultra member is never owed it', async () => {
        store.set('cipherline_whats_new_seen', '0.2.8');
        sub.status = { ...status(), subscription_status: 'active', effective_status: 'active', has_subscription: true };   // a plan that cannot switch
        await mount();
        expect(shown()).toBe(false);
        expect(store.get(ULTRA_PROMO_KEY)).toBe('pending');
        sub.status = { ...status(), plan_tier: 'plus' };
        await mount();
        expect(store.get(ULTRA_PROMO_KEY)).toBe('done');
    });

    const proStatus = () => ({
        ...status(), subscription_status: 'active', effective_status: 'active', has_subscription: true, plan_tier: 'pro',
        renewal_consent: { required: true },
        plus: { price_minor: 499, year_price_minor: 5999, currency: 'usd', founder: true, can_switch: true },
    });
    const preview = { plan: 'plus', interval: 'month', amount_due_now: 249, new_price: 499, currency: 'usd' };
    const button = (id: string) => el.querySelector(`[data-testid="${id}"] button`) as HTMLButtonElement;

    it('upgrades a Pro subscriber in place: preview, consent, then confirm; never on the first click', async () => {
        store.set('cipherline_whats_new_seen', '0.2.8');
        sub.status = proStatus();
        sub.previewPlanChange.mockResolvedValue({ ok: true, preview });
        sub.changePlan.mockResolvedValue({ ok: true });
        await mount();
        expect(el.textContent).toContain('Upgrade to Ultra');
        expect(el.textContent).not.toContain('Get Ultra');
        await click('ultra-promo-get');
        expect(sub.previewPlanChange).toHaveBeenCalledWith('plus');
        expect(sub.changePlan).not.toHaveBeenCalled();
        expect(sub.openInAppCheckout).not.toHaveBeenCalled();
        expect(el.textContent).toContain('$2.49');
        expect(el.textContent).toContain('$4.99/mo + tax');
        expect(button('ultra-promo-confirm-button').disabled).toBe(true);
        await act(async () => { (el.querySelector('#consent') as HTMLInputElement).click(); });
        await click('ultra-promo-confirm-button');
        expect(sub.changePlan).toHaveBeenCalledWith('plus', expect.objectContaining({ accepted: true, disclosure_version: RENEWAL_DISCLOSURE_VERSION, price_minor: 499 }));
        expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
        expect(shown()).toBe(false);
    });
    it('shows a declined card and stays open to try again', async () => {
        store.set('cipherline_whats_new_seen', '0.2.8');
        sub.status = proStatus();
        sub.previewPlanChange.mockResolvedValue({ ok: true, preview });
        sub.changePlan.mockResolvedValue({ ok: false, message: 'We could not charge your card' });
        await mount();
        await click('ultra-promo-get');
        await act(async () => { (el.querySelector('#consent') as HTMLInputElement).click(); });
        await click('ultra-promo-confirm-button');
        expect(el.querySelector('[data-testid="ultra-promo-error"]')?.textContent).toContain('could not charge');
        expect(shown()).toBe(true);
        await click('ultra-promo-back');
        expect(el.querySelector('[data-testid="ultra-promo-confirm"]')).toBeNull();
    });
    it('reports a preview that fails without asking to confirm', async () => {
        store.set('cipherline_whats_new_seen', '0.2.8');
        sub.status = proStatus();
        sub.previewPlanChange.mockResolvedValue({ ok: false, message: 'nope' });
        await mount();
        await click('ultra-promo-get');
        expect(el.textContent).toContain('nope');
        expect(el.querySelector('[data-testid="ultra-promo-confirm"]')).toBeNull();
        expect(sub.changePlan).not.toHaveBeenCalled();
    });
    it('shows the plain price, and no founding claims, to an account that is not eligible', async () => {
        store.set('cipherline_whats_new_seen', '0.2.8');
        sub.status = { ...status(), plus: { price_minor: 999, year_price_minor: 9999, currency: 'usd', founder: false, can_switch: false } };
        await mount();
        expect(el.textContent).toContain('$9.99');
        expect(el.textContent).not.toMatch(/founding/i);
        expect(el.querySelector('[data-testid="ultra-promo-regular"]')).toBeNull();
    });
});
