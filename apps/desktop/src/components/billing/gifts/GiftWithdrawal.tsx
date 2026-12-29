/**
 * EEA/UK gift buyers: the 14-day withdrawal words and their own unticked box, used by the desktop and the website gift
 * windows. The words live in @cipherline/shared (giftWithdrawalDisclosure) and the server refuses the gift without
 * them, so this is only the asking. It shows when the server's config says so, or once the server refuses.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import {
    WITHDRAWAL_CONSENT_REQUIRED_CODE,
    WITHDRAWAL_CONSENT_STALE_CODE,
    giftWithdrawalDisclosure,
} from '@cipherline/shared';
import { ClCheck } from '../../cl/ClCheck';
import { t } from '../../../i18n';

export interface GiftWithdrawalState {
    shown: boolean;
    agreed: boolean;
    setAgreed: (v: boolean) => void;
    /** What to say when Pay is pressed before the box is ticked. */
    blocked: string | null;
    /** Spread into the purchase request. */
    body: { withdrawal_consent?: { accepted: boolean; disclosure_version: string } };
    /** True when this refusal asked for the box, which is now shown. */
    askedFor: (code: string | null | undefined) => boolean;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useGiftWithdrawal(configSays: boolean | undefined): GiftWithdrawalState {
    const [refused, setRefused] = useState(false);
    const [agreed, setAgreed] = useState(false);
    const shown = configSays === true || refused;
    return {
        shown,
        agreed,
        setAgreed,
        blocked: shown && !agreed ? t('Tick the box above first.') : null,
        body: shown && agreed
            ? { withdrawal_consent: { accepted: true, disclosure_version: giftWithdrawalDisclosure().version } }
            : {},
        askedFor: (code) => {
            if (code !== WITHDRAWAL_CONSENT_REQUIRED_CODE && code !== WITHDRAWAL_CONSENT_STALE_CODE) return false;
            setRefused(true);
            setAgreed(false);
            return true;
        },
    };
}

/** `told` counts the times Pay was pressed too early: each one brings the box into view and says what is missing. */
export const GiftWithdrawalBox: React.FC<{ state: GiftWithdrawalState; disabled?: boolean; told?: number }> = ({ state, disabled, told = 0 }) => {
    const id = useId();
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => { if (told > 0) box.current?.scrollIntoView?.({ block: 'nearest' }); }, [told]);
    if (!state.shown) return null;
    const d = giftWithdrawalDisclosure();
    return (
        <div ref={box} data-testid="gift-withdrawal" style={{ margin: '12px 0', fontSize: 13, lineHeight: 1.45, textAlign: 'left', color: 'var(--cl-text)' }}>
            <p style={{ margin: '0 0 8px' }}><strong>{d.heading}.</strong> {d.body}</p>
            <label htmlFor={id} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: disabled ? 'default' : 'pointer' }}>
                <ClCheck
                    id={id}
                    data-testid="gift-withdrawal-consent"
                    checked={state.agreed}
                    disabled={disabled}
                    onChange={(e) => state.setAgreed(e.target.checked)}
                />
                <span>{d.consentLabel}</span>
            </label>
            {told > 0 && state.blocked && <p role="alert" style={{ margin: '8px 0 0', fontWeight: 700, color: 'var(--cl-danger-text)' }}>{state.blocked}</p>}
        </div>
    );
};
