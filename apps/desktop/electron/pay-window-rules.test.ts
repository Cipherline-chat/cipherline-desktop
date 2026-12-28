import { describe, expect, it } from 'vitest';
import { classifyPayNav, isStripePopup, isStripeRedirect } from './pay-window-rules';
import { classifyPayPalNav } from './paypal-window';

describe('the bank sign-in window', () => {
    const bank = 'https://bank.example/oauth';
    it('opens only for Stripe\'s and Link\'s own frames', () => {
        for (const from of ['https://js.stripe.com/', 'https://b.js.stripe.com/x', 'https://link.com/']) expect(isStripePopup(bank, from)).toBe(true);
        for (const from of ['', 'http://127.0.0.1:42917/', 'https://www.youtube-nocookie.com/', 'https://js.stripe.com.evil.test/', 'https://evil-link.com/', 'http://js.stripe.com/']) {
            expect(isStripePopup(bank, from)).toBe(false);
        }
    });
    it('and only for an https page', () => {
        for (const url of ['about:blank', 'file:///etc/passwd', 'http://bank.example/', 'https://u:p@bank.example/', 'steam://x']) {
            expect(isStripePopup(url, 'https://js.stripe.com/')).toBe(false);
        }
    });
});

describe('the redirect window', () => {
    it('starts only on Stripe\'s redirect hosts', () => {
        expect(isStripeRedirect('https://pm-redirects.stripe.com/authorize/a/b')).toBe(true);
        expect(isStripeRedirect('https://hooks.stripe.com/redirect/x')).toBe(true);
        expect(isStripeRedirect('https://pm-redirects.stripe.com.evil.test/')).toBe(false);
        expect(isStripeRedirect('https://checkout.stripe.com/')).toBe(false);
        expect(isStripeRedirect('http://hooks.stripe.com/')).toBe(false);
    });
    it('ends on our own site and refuses anything that is not https', () => {
        expect(classifyPayNav('https://cipherline.chat/account?pay=return')).toBe('returned');
        expect(classifyPayNav('https://www.amazon.com/pay')).toBe('allow');
        expect(classifyPayNav('https://notcipherline.chat/')).toBe('allow');
        expect(classifyPayNav('about:blank')).toBe('allow');
        expect(classifyPayNav('http://www.amazon.com/')).toBe('block');
        expect(classifyPayNav('file:///etc/passwd')).toBe('block');
    });
});

it('a PayPal gift counts as approved on the way back', () => {
    expect(classifyPayPalNav('https://cipherline.chat/account?gifts=paypal&token=x')).toBe('approved');
    expect(classifyPayPalNav('https://cipherline.chat/account?gifts=paypal-cancel')).toBe('cancelled');
});
