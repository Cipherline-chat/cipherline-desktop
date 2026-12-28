/**
 * Run a Stripe confirm so that a method which leaves the page still finishes in the app.
 *
 * Amazon Pay, Klarna and the like make Stripe.js navigate the whole page. The shell stops that navigation and shows
 * it in a payment window of its own (electron/payment-windows.ts, apps/desktop-host/src/pay_window_host.rs), and
 * Stripe's promise then never settles: when the window closes, the intent is read back from Stripe instead. Card,
 * Link, Bank and Cash App settle on Stripe's own promise and never reach any of this.
 */
import type { PaymentIntentResult, SetupIntentResult, Stripe } from '@stripe/stripe-js';

/** A redirect method's intent is one of these once it is through; anything else was abandoned or refused. */
const DONE = ['succeeded', 'processing', 'requires_capture'];

async function viaWindow<T>(confirm: () => Promise<T>, retrieve: () => Promise<T>): Promise<T> {
    const shell = window.electron;
    if (!shell?.payRedirectWait) return confirm();
    const left = shell.payRedirectWait();
    const confirmed = confirm();
    try {
        const first = await Promise.race([
            confirmed.then((value) => ({ value })),
            left.then((how: 'returned' | 'closed' | 'none') => ({ how })),
        ]);
        if ('value' in first) return first.value;
        // 'none' = the shell stopped waiting without opening a window (a newer confirm took over).
        return first.how === 'none' ? await confirmed : await retrieve();
    } finally {
        shell.payRedirectDone?.();
    }
}

const notFinished = (message: string) => ({ error: { type: 'api_error' as const, message } });

export function confirmPaymentInApp(
    stripe: Stripe, clientSecret: string, confirm: () => Promise<PaymentIntentResult>, notFinishedMessage: string,
): Promise<PaymentIntentResult> {
    return viaWindow(confirm, async () => {
        const read = await stripe.retrievePaymentIntent(clientSecret);
        return read.error || DONE.includes(read.paymentIntent.status) ? read : (notFinished(notFinishedMessage) as PaymentIntentResult);
    });
}

export function confirmSetupInApp(
    stripe: Stripe, clientSecret: string, confirm: () => Promise<SetupIntentResult>, notFinishedMessage: string,
): Promise<SetupIntentResult> {
    return viaWindow(confirm, async () => {
        const read = await stripe.retrieveSetupIntent(clientSecret);
        return read.error || DONE.includes(read.setupIntent.status) ? read : (notFinished(notFinishedMessage) as SetupIntentResult);
    });
}
