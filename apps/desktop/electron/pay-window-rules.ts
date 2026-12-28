/**
 * The rules of the two payment windows (payment-windows.ts; Next: apps/desktop-host/src/pay_window.rs). Pure.
 *
 * 1. A bank's sign-in: Stripe's own frame calls window.open and listens to the window it opened. Only Stripe's and
 *    Link's frames may, and only an https page.
 * 2. A method that redirects (Amazon Pay, Klarna…): Stripe.js navigates the whole page to Stripe's redirect host.
 *    The main window never goes; the address opens in a payment window, and only while a confirm is waiting.
 */

function https(raw: string): URL | null {
    try {
        const u = new URL(raw);
        return u.protocol === 'https:' && !u.username && !u.password ? u : null;
    } catch {
        return null;
    }
}

const under = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** `referrer` is the opening frame's own address, as Chromium reports it (no other site can claim Stripe's). */
export function isStripePopup(url: string, referrer: string): boolean {
    const from = https(referrer);
    return !!https(url) && !!from && (under(from.hostname, 'js.stripe.com') || under(from.hostname, 'link.com'));
}

export function isStripeRedirect(url: string): boolean {
    const u = https(url);
    return !!u && (u.hostname === 'pm-redirects.stripe.com' || u.hostname === 'hooks.stripe.com');
}

/** Inside the redirect window: our own site is the way back (never loaded), other https pages show. */
export function classifyPayNav(url: string): 'returned' | 'allow' | 'block' {
    const u = https(url);
    if (!u) return url === 'about:blank' ? 'allow' : 'block';
    return under(u.hostname, 'cipherline.chat') ? 'returned' : 'allow';
}
