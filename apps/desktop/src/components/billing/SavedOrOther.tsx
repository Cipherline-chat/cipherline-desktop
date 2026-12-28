/**
 * Every place someone pays starts with the same two buttons when a method is already saved: pay with the last
 * one used, or open the full list (PayOptions). With nothing saved there is nothing to offer: screens go
 * straight to the list.
 */
import React from 'react';
import { CreditCard } from 'lucide-react';
import { ClButton } from '../ClButton';
import { cardBrandLabel } from './cardBrandLabel';
import { t } from '../../i18n';

export interface SavedMethod { type: string; brand: string | null; last4: string | null }

// eslint-disable-next-line react-refresh/only-export-components
export function savedMethodName(m: SavedMethod): string {
    const name = m.type === 'paypal' ? 'PayPal' /* i18n-ignore: brand */
        : m.type === 'link' ? 'Link' /* i18n-ignore: brand */
            : m.type === 'us_bank_account' ? t('Bank')
                : m.brand ? cardBrandLabel(m.brand) : t('saved card');
    return m.last4 ? `${name} •••• ${m.last4}` : name;
}

/** The reason can land below the screen's edge: bring it into view on every press. */
const intoView = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'nearest' });

export const SavedOrOther: React.FC<{
    saved: SavedMethod;
    /** "$5.35/mo", shown in the pay button when known. */
    price?: string;
    /** The whole button ("Pay $5.36 per month"); the method is then named underneath. */
    label?: string;
    busy?: boolean;
    disabled?: boolean;
    /** Why pay cannot go ahead yet (a box is not ticked). The button stays live and says this when pressed. */
    blocked?: string | null;
    onPay: () => void;
    onOther: () => void;
}> = ({ saved, price, label, busy, disabled, blocked, onPay, onOther }) => {
    const [told, setTold] = React.useState(0);
    return (
    <div data-testid="saved-or-other" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <ClButton fullWidth loading={busy} disabled={disabled || busy} onClick={() => { if (blocked) { setTold((n) => n + 1); return; } setTold(0); onPay(); }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <CreditCard size={16} aria-hidden />
                {label ?? (price ? t('Pay {price} with {method}', { price, method: savedMethodName(saved) }) : t('Pay with {method}', { method: savedMethodName(saved) }))}
            </span>
        </ClButton>
        {label && <span style={{ fontSize: 12.5, textAlign: 'center', color: 'var(--cl-muted)' }}>{t('Charged to {method}', { method: savedMethodName(saved) })}</span>}
        {told > 0 && blocked && <p key={told} ref={intoView} role="alert" data-testid="pay-blocked" style={{ margin: 0, fontSize: 13, fontWeight: 700, textAlign: 'center', color: 'var(--cl-danger-text)' }}>{blocked}</p>}
        <ClButton variant="ghost" fullWidth disabled={busy} onClick={onOther}>{t('Use another payment method')}</ClButton>
    </div>
    );
};
