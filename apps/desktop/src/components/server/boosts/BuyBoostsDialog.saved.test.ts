// @vitest-environment jsdom
// A first boost purchase with a method already saved: exactly the two buttons; PayOptions only behind the second.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});

const { get, post, put } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('axios', () => ({ default: { get, post, put } }));
vi.mock('@stripe/stripe-js/pure', () => ({ loadStripe: () => Promise.resolve({}) }));
vi.mock('@stripe/react-stripe-js', () => ({
    Elements: ({ children }: { children: React.ReactNode }) => children,
    PaymentElement: () => null,
    useStripe: () => null,
    useElements: () => null,
}));

import { BuyBoostsDialog } from './BuyBoostsDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let saved: unknown;
let quote: Record<string, unknown>;
/** Answers to the charging calls; quotes are answered separately. */
const charge = vi.fn();
const charges = () => charge.mock.calls;

const button = (text: RegExp) => [...document.querySelectorAll('button')].find(b => text.test(b.textContent ?? ''));
const list = () => document.querySelector('[data-testid="pay-options"]');
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); };
const mount = async () => {
    await act(async () => { root.render(React.createElement(BuyBoostsDialog, { token: 'tok', onClose: () => {} })); });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
};

beforeEach(() => {
    put.mockReset().mockResolvedValue({ data: {} });
    saved = { type: 'card', brand: 'visa', last4: '4242' };
    get.mockReset().mockImplementation(async (url: string) => url.endsWith('/billing/boosts')
        ? { data: { can_buy: true, publishable_key: 'pk', saved_method: saved } }
        : { data: { subscription: null, paid: 0 } });
    quote = { due_now_minor: 536, due_now_tax_minor: 36, monthly_minor: 536, monthly_tax_minor: 36, currency: 'usd', tax_known: true };
    charge.mockReset().mockResolvedValue({ data: { status: 'paid' } });
    post.mockReset().mockImplementation(async (url: string, body: { quantity?: number }) => url.endsWith('/billing/boosts/quote')
        ? { data: { ...quote, quantity: body.quantity } }
        : charge(url, body));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(async () => {
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '';
});

describe('boost purchase with a saved method', () => {
    it('one button names the total with tax, waits for the consent box, then charges exactly that', async () => {
        await mount();
        const pay = button(/^Pay \$5\.36 per month$/)!;
        expect(document.body.textContent).toContain('4242');
        expect(document.querySelector('[data-testid="boost-total"]')?.textContent).toContain('$0.36');
        expect(button(/Use another payment method/)).toBeTruthy();
        expect(list()).toBeNull();
        expect(button(/PayPal/)).toBeUndefined();
        expect(pay.disabled).toBe(false);
        await click(pay);
        expect(document.querySelector('[data-testid="pay-blocked"]')?.textContent).toContain('Tick the box');
        expect(charge).not.toHaveBeenCalled();
        await click(document.querySelector('[data-testid="boost-consent"]'));
        await click(button(/^Pay \$5\.36 per month$/));
        expect(charges()).toHaveLength(1);
        expect(charges()[0][0]).toMatch(/\/billing\/boosts\/subscribe-saved$/);
        expect(charges()[0][1]).toMatchObject({ quantity: 2, accepted: true, expected_total_minor: 536 });
        expect(document.body.textContent).toContain('Your boosts are ready');
    });

    it('"Use another payment method" opens the full list and charges nothing', async () => {
        await mount();
        await click(button(/Use another payment method/));
        expect(list()).toBeTruthy();
        expect(button(/Use another payment method/)).toBeUndefined();
        expect(charge).not.toHaveBeenCalled();
    });

    it('a saved method the server refuses opens the list with the reason', async () => {
        charge.mockRejectedValue({ response: { data: { code: 'SAVED_METHOD_UNUSABLE', message: 'Cannot use that one.' } } });
        await mount();
        await click(document.querySelector('[data-testid="boost-consent"]'));
        await click(button(/^Pay \$5\.36/));
        expect(list()).toBeTruthy();
        expect(document.body.textContent).toContain('Cannot use that one.');
    });

    it('a price that moved charges nothing and puts the new one on the button', async () => {
        charge.mockRejectedValueOnce({ response: { data: { code: 'boost_total_confirm', amount_total: 1234, amount_tax: 84, currency: 'usd' } } });
        await mount();
        await click(document.querySelector('[data-testid="boost-consent"]'));
        await click(button(/^Pay \$5\.36/));
        expect(document.body.textContent).toContain('Nothing was charged');
        await click(button(/^Pay \$12\.34 per month$/));
        expect(charges()[1][1]).toMatchObject({ expected_total_minor: 1234 });
        expect(document.body.textContent).toContain('Your boosts are ready');
    });

    it('"Use another payment method" is locked while a charge is in flight', async () => {
        charge.mockReturnValue(new Promise(() => {}));
        await mount();
        await click(document.querySelector('[data-testid="boost-consent"]'));
        await click(button(/^Pay \$5\.36/));
        expect((button(/Use another payment method/) as HTMLButtonElement).disabled).toBe(true);
    });

    it('card form: Pay with the box unticked says why instead of being dead', async () => {
        saved = null;
        await mount();
        const pay = button(/^Pay \$5\.00 per month$/) as HTMLButtonElement;
        expect(pay.disabled).toBe(false);
        await click(pay);
        expect(document.querySelector('[role="alert"]')?.textContent).toContain('Tick the box');
        expect(charge).not.toHaveBeenCalled();
    });

    const paying = (cancel_at_period_end = false) => {
        saved = null;
        quote = { due_now_minor: 251, due_now_tax_minor: 16, monthly_minor: 756, monthly_tax_minor: 51, currency: 'usd', tax_known: true, proration_date: 111 };
        get.mockImplementation(async (url: string) => url.endsWith('/billing/boosts')
            ? { data: { can_buy: true, publishable_key: 'pk' } }
            : { data: { subscription: { status: 'active', quantity: 3, cancel_at_period_end, current_period_end: '2027-01-28T00:00:00Z' }, paid: 3, gifted: 10 } });
    };

    it('already paying: names what is due today and the new month, then sends exactly that', async () => {
        paying();
        await mount();
        expect(document.querySelector('[data-testid="boost-given"]')?.textContent).toContain('10 boosts were given to you');
        expect(document.querySelector('[data-testid="boost-quote"]')?.textContent).toContain('$7.56');
        const add = button(/^Pay \$2\.51 now$/) as HTMLButtonElement;
        await click(add);
        expect(document.querySelector('[role="alert"]')?.textContent).toContain('Tick the box');
        expect(put).not.toHaveBeenCalled();
        await click(document.querySelector('[data-testid="boost-consent"]'));
        await click(button(/^Pay \$2\.51 now$/));
        expect(put.mock.calls[0][1]).toMatchObject({ quantity: 4, expected_total_minor: 251, proration_date: 111 });
    });

    it('already paying: cancel is in the dialog and says what happened', async () => {
        paying();
        await mount();
        await click(button(/^Cancel all 3$/));
        expect(charges()[0][0]).toMatch(/\/billing\/boosts\/cancel$/);
        expect(document.body.textContent).toContain('You will not be charged again');
    });

    it('cancelled: offers to keep them, and will not add on top', async () => {
        paying(true);
        await mount();
        expect(document.body.textContent).toContain('stay until');
        expect(button(/^Pay .* now$/)).toBeUndefined();
        await click(button(/^Keep my boosts$/));
        expect(charges()[0][0]).toMatch(/\/billing\/boosts\/resume$/);
    });

    it('lowering charges nothing and needs no consent', async () => {
        paying();
        await mount();
        await click(document.querySelector('[aria-label="One fewer"]'));
        await click(document.querySelector('[aria-label="One fewer"]'));
        await click(button(/^Lower to 2 boosts$/));
        expect(put.mock.calls[0][1]).toMatchObject({ quantity: 2 });
        expect(document.body.textContent).toContain('credited on your next bill');
    });

    it('cancel some: 4 paid, cancel 2, keeps 2 and leaves free boosts alone', async () => {
        paying();
        const base = get.getMockImplementation()!;
        get.mockImplementation(async (url: string) => {
            const r = await base(url);
            if (r.data.subscription) r.data.subscription.quantity = 4;
            return r;
        });
        await mount();
        expect(document.querySelector('[data-testid="boost-free-stay"]')?.textContent).toContain('10 free boosts');
        await click(button(/^Cancel some$/));
        expect(document.querySelector('[data-testid="boost-keep"]')?.textContent).toContain('You keep 2 boosts');
        expect((document.querySelector('[aria-label="One more"]') as HTMLButtonElement).disabled).toBe(true);
        await click(button(/^Cancel 2 boosts$/));
        expect(put).toHaveBeenCalledTimes(1);
        expect(put.mock.calls[0][1]).toMatchObject({ quantity: 2 });
        expect(charge).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain('Canceled 2 boosts. You now pay for 2 boosts.');
    });

    it('with nothing saved the list shows directly', async () => {
        saved = null;
        await mount();
        expect(list()).toBeTruthy();
        expect(button(/Use another payment method/)).toBeUndefined();
    });
});
