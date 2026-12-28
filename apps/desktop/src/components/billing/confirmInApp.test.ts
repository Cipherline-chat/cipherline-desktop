// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PaymentIntentResult, Stripe } from '@stripe/stripe-js';
import { confirmPaymentInApp } from './confirmInApp';
import { desktopPaymentMethodTypes } from './checkoutPaymentMethods';

const never = () => new Promise<PaymentIntentResult>(() => {});
const result = (status: string) => ({ paymentIntent: { status } }) as unknown as PaymentIntentResult;
const stripeWith = (status: string) => {
    const retrievePaymentIntent = vi.fn(async () => result(status));
    return { stripe: { retrievePaymentIntent } as unknown as Stripe, retrievePaymentIntent };
};
const shell = (how: Promise<'returned' | 'closed' | 'none'>) => {
    const done = vi.fn(async () => {});
    (window as unknown as { electron: unknown }).electron = { payRedirectWait: () => how, payRedirectDone: done };
    return done;
};

afterEach(() => { delete (window as unknown as { electron?: unknown }).electron; });

describe('confirmPaymentInApp', () => {
    it('a method that stays on the page settles on Stripe\'s own answer', async () => {
        const done = shell(new Promise(() => {}));
        const { stripe, retrievePaymentIntent } = stripeWith('succeeded');
        await expect(confirmPaymentInApp(stripe, 's', async () => result('processing'), 'no')).resolves.toEqual(result('processing'));
        expect(retrievePaymentIntent).not.toHaveBeenCalled();
        expect(done).toHaveBeenCalled();
    });
    it('after the payment window, reads the intent back from Stripe', async () => {
        shell(Promise.resolve('returned'));
        const { stripe, retrievePaymentIntent } = stripeWith('succeeded');
        await expect(confirmPaymentInApp(stripe, 's', never, 'no')).resolves.toEqual(result('succeeded'));
        expect(retrievePaymentIntent).toHaveBeenCalledWith('s');
    });
    it('a window closed without paying is an error, not a payment', async () => {
        shell(Promise.resolve('closed'));
        const { stripe } = stripeWith('requires_payment_method');
        await expect(confirmPaymentInApp(stripe, 's', never, 'no')).resolves.toMatchObject({ error: { message: 'no' } });
    });
    it('with no shell it is just the confirm', async () => {
        const { stripe } = stripeWith('succeeded');
        await expect(confirmPaymentInApp(stripe, 's', async () => result('succeeded'), 'no')).resolves.toEqual(result('succeeded'));
    });
});

describe('desktopPaymentMethodTypes', () => {
    it('lifts the restriction only when the server says null', () => {
        expect(desktopPaymentMethodTypes(null)).toEqual({});
        expect(desktopPaymentMethodTypes(undefined)).toEqual({ paymentMethodTypes: ['card', 'link'] });
        expect(desktopPaymentMethodTypes([])).toEqual({ paymentMethodTypes: ['card', 'link'] });
        expect(desktopPaymentMethodTypes(['card', 'us_bank_account'])).toEqual({ paymentMethodTypes: ['card'] });
    });
});
