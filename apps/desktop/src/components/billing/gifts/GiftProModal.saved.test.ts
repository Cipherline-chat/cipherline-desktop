// @vitest-environment jsdom
// Gifting with a method already saved: exactly the two buttons; PayOptions only behind the second.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});

const h = vi.hoisted(() => ({
    api: { config: vi.fn(), paySaved: vi.fn(), purchase: vi.fn(), confirm: vi.fn() },
    sendGiftCard: vi.fn(),
}));
vi.mock('./giftsApi', () => ({ useGiftsApi: () => h.api }));
vi.mock('./GiftActionsContext', () => ({
    useGiftActions: () => ({ friends: [{ user_id: 'u1', username: 'sam' }], nameFor: () => 'Sam', sendGiftCard: h.sendGiftCard }),
}));
vi.mock('./GiftBox', () => ({ GiftBox: () => null }));
vi.mock('../../EncryptedAvatar', () => ({ EncryptedAvatar: () => null }));
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ token: 'tok' }) }));
vi.mock('@stripe/stripe-js/pure', () => ({ loadStripe: () => Promise.resolve({}) }));
vi.mock('@stripe/react-stripe-js', () => ({
    Elements: ({ children }: { children: React.ReactNode }) => children,
    PaymentElement: () => null,
    useStripe: () => null,
    useElements: () => null,
}));

import { GiftProModal } from './GiftProModal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

const button = (text: RegExp) => [...document.querySelectorAll('button')].find(b => text.test(b.textContent ?? ''));
const list = () => document.querySelector('[data-testid="pay-options"]');
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); };
const config = (saved_method: unknown) => ({
    enabled: true, publishable_key: 'pk', refund_after_days: 90, automatic_tax: true, payment_method_types: null,
    offers: [{ months: 1, amount: 500, currency: 'usd' }],
    ...(saved_method === undefined ? {} : { saved_method }),
});
const toPayStep = async (saved: unknown) => {
    h.api.config.mockResolvedValue(config(saved));
    await act(async () => { root.render(React.createElement(GiftProModal, { onClose: () => {}, initialRecipientId: 'u1' })); });
    await click(button(/^\s*Continue/));
};
const visa = { type: 'card', brand: 'visa', last4: '4242' };

beforeEach(() => {
    Object.values(h.api).forEach(f => f.mockReset());
    h.sendGiftCard.mockReset().mockResolvedValue(true);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(async () => {
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '';
});

describe('gift purchase with a saved method', () => {
    it('pay button shows the price and method and charges exactly that', async () => {
        h.api.paySaved.mockResolvedValue({ status: 'paid', gift_id: 'g1' });
        await toPayStep(visa);
        const pay = button(/^Pay \$5\.00.*with .*4242/);
        expect(pay).toBeTruthy();
        expect(button(/Use another payment method/)).toBeTruthy();
        expect(list()).toBeNull();
        expect(button(/PayPal/)).toBeUndefined();
        await click(pay);
        expect(h.api.paySaved).toHaveBeenCalledWith({ recipient_user_id: 'u1', months: 1, expected_total_minor: 500 });
        expect(h.api.purchase).not.toHaveBeenCalled();
        expect(h.sendGiftCard).toHaveBeenCalledWith('u1', 'g1');
    });

    it('a different total with tax is shown first and only then charged', async () => {
        h.api.paySaved
            .mockRejectedValueOnce({ response: { data: { code: 'gift_total_confirm', amount_subtotal: 500, amount_tax: 34, amount_total: 534, currency: 'usd' } } })
            .mockResolvedValueOnce({ status: 'paid', gift_id: 'g1' });
        await toPayStep(visa);
        await click(button(/^Pay .*with/));
        expect(document.querySelector('[data-testid="gift-tax-confirm"]')?.textContent).toContain('$5.34');
        expect(h.sendGiftCard).not.toHaveBeenCalled();
        await click(button(/^Pay \$5\.34 with/));
        expect(h.api.paySaved).toHaveBeenLastCalledWith({ recipient_user_id: 'u1', months: 1, expected_total_minor: 534 });
        expect(h.sendGiftCard).toHaveBeenCalledWith('u1', 'g1');
    });

    it('"Use another payment method" opens the full list and charges nothing', async () => {
        await toPayStep(visa);
        await click(button(/Use another payment method/));
        expect(list()).toBeTruthy();
        expect(button(/Use another payment method/)).toBeUndefined();
        expect(h.api.paySaved).not.toHaveBeenCalled();
    });

    it('a saved method the server refuses opens the list with the reason', async () => {
        h.api.paySaved.mockRejectedValue({ response: { data: { code: 'SAVED_METHOD_UNUSABLE', message: 'Cannot use that one.' } } });
        await toPayStep(visa);
        await click(button(/^Pay .*with/));
        expect(list()).toBeTruthy();
        expect(document.body.textContent).toContain('Cannot use that one.');
    });

    it('the same gift twice within a minute shows the server message and keeps the buttons', async () => {
        h.api.paySaved.mockRejectedValue({ response: { status: 409, data: { code: 'gift_duplicate', message: 'You just started this gift.' } } });
        await toPayStep(visa);
        await click(button(/^Pay .*with/));
        expect(document.querySelector('[role="alert"]')?.textContent).toContain('You just started this gift.');
        expect(button(/^Pay .*with/)).toBeTruthy();
        expect(list()).toBeNull();
        expect(h.sendGiftCard).not.toHaveBeenCalled();
    });

    it.each([['nothing saved', null], ['an older server', undefined]])('%s: the list shows directly', async (_name, saved) => {
        await toPayStep(saved);
        expect(list()).toBeTruthy();
        expect(button(/Use another payment method/)).toBeUndefined();
    });
});
