/**
 * WithdrawalConsent: the EEA/UK 14-day withdrawal information and the express
 * request to start Pro immediately, shown under the renewal consent for buyers
 * in the EU, the EEA or the UK.
 *
 * The WORDING is not written here: it is `withdrawalDisclosure()` in
 * @cipherline/shared (eu-consumer.ts), the same text the API hashes and records
 * on the subscription, and the same text the website checkout renders.
 *
 * A separate, initially UNCHECKED box (never merged with the renewal box): the
 * express request has to be its own act (CRD Art. 16(m); UK CCR reg. 36). It
 * gates the Pay button in the parent; the SERVER independently refuses an
 * EEA/UK subscription without it, so this is UX, not enforcement.
 */
import { ClCheck } from '../cl/ClCheck';
import React, { useId, useMemo } from 'react';
import { withdrawalDisclosure, type PlanTier } from '@cipherline/shared';

export interface WithdrawalConsentProps {
    plan: PlanTier;
    checked: boolean;
    onChange: (checked: boolean) => void;
    /** Locked while a charge is being prepared or a total is being confirmed. */
    disabled?: boolean;
}

export const WithdrawalConsent: React.FC<WithdrawalConsentProps> = ({ plan, checked, onChange, disabled }) => {
    const id = useId();
    const d = useMemo(() => withdrawalDisclosure(plan), [plan]);
    return (
        <div className="ckt-consent" data-testid="withdrawal-consent">
            <p className="ckt-consent-text"><strong>{d.heading}.</strong> {d.body}</p>
            <label className="ckt-consent-check" htmlFor={id}>
                <ClCheck
                    id={id}
                   
                    data-testid="withdrawal-consent-checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={(e) => onChange(e.target.checked)}
                />
                <span>{d.consentLabel}</span>
            </label>
        </div>
    );
};

export default WithdrawalConsent;
