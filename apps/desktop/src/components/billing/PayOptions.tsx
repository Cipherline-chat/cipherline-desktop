/**
 * The ways to pay on every desktop payment screen (plans, boosts, gifts and "Change payment method"): PayPal,
 * then Stripe's own list (Card first and open, then whatever else the Dashboard enables). Everything finishes
 * in the app: see checkoutPaymentMethods.ts.
 */
import React from 'react';
import { OrPayAnotherWay } from './PayPalAppButton';

export interface PayOptionsProps {
    /** The in-app PayPal button. */
    paypal?: React.ReactNode;
    /** Only Stripe's form, e.g. while an exact total waits to be confirmed. It stays mounted. */
    cardOnly?: boolean;
    /** Stripe's Payment Element. */
    children: React.ReactNode;
}

export const PayOptions: React.FC<PayOptionsProps> = ({ paypal, cardOnly, children }) => (
    <div data-testid="pay-options">
        {!cardOnly && paypal && (
            <>
                {paypal}
                <OrPayAnotherWay />
            </>
        )}
        {children}
    </div>
);
