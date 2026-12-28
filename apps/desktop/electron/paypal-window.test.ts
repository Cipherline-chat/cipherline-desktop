import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {}, session: {} }));

import { classifyPayPalNav, isPayPalStartUrl } from './paypal-window';

describe('the PayPal approval window', () => {
    it('starts only on PayPal', () => {
        expect(isPayPalStartUrl('https://www.paypal.com/agreements/approve?x=1')).toBe(true);
        expect(isPayPalStartUrl('https://paypal.com/a')).toBe(true);
        expect(isPayPalStartUrl('http://www.paypal.com/a')).toBe(false);
        expect(isPayPalStartUrl('https://paypal.com.evil.test/a')).toBe(false);
        expect(isPayPalStartUrl('https://u:p@www.paypal.com/a')).toBe(false);
        expect(isPayPalStartUrl(undefined)).toBe(false);
    });

    it('reads the way back without loading our page', () => {
        expect(classifyPayPalNav('https://cipherline.chat/account?paypal=return&approval_token_id=1')).toBe('approved');
        expect(classifyPayPalNav('https://preview.cipherline.chat/account?paypal=update')).toBe('approved');
        expect(classifyPayPalNav('https://cipherline.chat/account?boosts=paypal&x=1')).toBe('approved');
        expect(classifyPayPalNav('https://cipherline.chat/account?boosts=1')).toBe('cancelled');
        expect(classifyPayPalNav('https://cipherline.chat/account?paypal=cancel')).toBe('cancelled');
        expect(classifyPayPalNav('https://cipherline.chat/anything')).toBe('cancelled');
    });

    it('shows other https pages and refuses the rest', () => {
        expect(classifyPayPalNav('https://www.paypal.com/signin')).toBe('allow');
        expect(classifyPayPalNav('https://acs.bank.example/3ds')).toBe('allow');
        expect(classifyPayPalNav('https://notcipherline.chat/account?paypal=return')).toBe('allow');
        expect(classifyPayPalNav('http://www.paypal.com/')).toBe('block');
        expect(classifyPayPalNav('file:///etc/passwd')).toBe('block');
    });
});
