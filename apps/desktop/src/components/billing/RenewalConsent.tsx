/**
 * RenewalConsent: the auto-renewal disclosure and the affirmative consent box
 * that sit directly above the Pay button in the desktop checkout.
 *
 * The WORDING is not written here: it is `renewalDisclosure()` in
 * @cipherline/shared, the same function the API recomputes (and hashes) to
 * record exactly what the customer was shown, and the same text the website
 * checkout renders. The price comes from the API's checkout-config, so a founder
 * sees the founder price.
 *
 * Body-size text in the normal text colour (not a faint footnote) and an
 * initially UNCHECKED box: both are the point (California ARL style). The box
 * gates the Pay button in the parent; the SERVER independently refuses a
 * subscription without a consent, so this is UX, not enforcement.
 */
import { ClCheck } from '../cl/ClCheck';
import React, { useId, useMemo } from 'react';
import { t } from '../../i18n';
import { renewalDisclosure, type BillingInterval, type PlanTier } from '@cipherline/shared';

export interface RenewalConsentProps {
    amount: number;
    currency: string;
    /** Billing interval the shown price is for. Default monthly. A consent is per interval. */
    interval?: BillingInterval;
    /** The plan the price is for. Default Pro. */
    plan?: PlanTier;
    checked: boolean;
    onChange: (checked: boolean) => void;
    /** Locked while a charge is being prepared or a total is being confirmed. */
    disabled?: boolean;
}

export const RenewalConsent: React.FC<RenewalConsentProps> = ({ amount, currency, interval, plan, checked, onChange, disabled }) => {
    const id = useId();
    const d = useMemo(() => renewalDisclosure({ priceMinor: amount, currency, interval, plan }), [amount, currency, interval, plan]);
    return (
        <div className="ckt-consent" data-testid="renewal-consent">
            <label className="ckt-consent-check" htmlFor={id}>
                <ClCheck
                    id={id}
                   
                    data-testid="renewal-consent-checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={(e) => onChange(e.target.checked)}
                />
                <span>{d.consentLabel}</span>
            </label>
            {/* The price, the period and "until you cancel" stay on screen; the full wording opens. */}
            <details className="ckt-terms">
                <summary data-testid="renewal-summary">
                    {interval === 'year'
                        ? t('{price} every year until you cancel.', { price: d.priceLabel })
                        : t('{price} every month until you cancel.', { price: d.priceLabel })}
                    {' '}<span className="ckt-terms-more">{t('Renewal terms')}</span>
                </summary>
                <p className="ckt-consent-text" data-testid="renewal-disclosure">{d.renewalLine}</p>
                <p className="ckt-consent-text">{d.cancelLine}</p>
            </details>
        </div>
    );
};

export default RenewalConsent;
