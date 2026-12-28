/**
 * Which payment methods the desktop checkout offers, and how a confirm that leaves the page is finished.
 *
 * Every method the Dashboard enables completes in the app: card, Link and Bank inside Stripe's frames (a bank's
 * sign-in window is let through by the shell), Cash App as a QR code, and the ones that redirect (Amazon Pay,
 * Klarna) in a payment window of the app's own. The app says so with `PAY_METHODS_HEADERS`, and the server then
 * answers `payment_method_types: null` (no restriction). An older API ignores the header and answers card + Link,
 * which is honoured: a form that offers more than the server's intent allows fails at the confirm.
 *
 * Apple Pay and Google Pay stay off: Stripe needs a registered https domain for them, and the app's page is
 * http://127.0.0.1.
 */
import type { StripePaymentElementOptions } from '@stripe/stripe-js';
import { DESKTOP_PAYMENT_METHOD_TYPES } from '@cipherline/shared';

/** Sent with every request that shapes or starts a payment (apps/api/src/common/pay-methods.ts). */
export const PAY_METHODS_HEADERS = { 'X-Cipherline-Pay-Methods': 'all' } as const;

/** Elements' `paymentMethodTypes`: nothing (the Dashboard decides) only when the server says `null`. */
export function desktopPaymentMethodTypes(fromServer: readonly string[] | null | undefined): { paymentMethodTypes?: string[] } {
    if (fromServer === null) return {};
    const allowed: readonly string[] = DESKTOP_PAYMENT_METHOD_TYPES;
    const subset = Array.isArray(fromServer) ? fromServer.filter((t) => allowed.includes(t)) : [];
    return { paymentMethodTypes: subset.length > 0 ? Array.from(new Set(subset)) : [...allowed] };
}

/** Where Stripe sends a redirect method back. The shell closes its payment window here; the page is never loaded. */
export const PAY_RETURN_URL = 'https://cipherline.chat/account?pay=return';

/**
 * Payment Element options for every desktop payment screen: the website's list, card first and open.
 */
export const DESKTOP_PAYMENT_ELEMENT_OPTIONS: StripePaymentElementOptions = {
    layout: { type: 'accordion', defaultCollapsed: false, radios: true, spacedAccordionItems: true, visibleAccordionItemsCount: 0 },
    paymentMethodOrder: ['card'],
    wallets: { applePay: 'never', googlePay: 'never' },
};
