/**
 * Pay with PayPal, or switch to it, without leaving the app.
 *
 * The server makes the PayPal link; the approval happens in a window of ours (Electron:
 * electron/paypal-window.ts, Next: apps/desktop-host/src/paypal_host.rs); then the server is asked to
 * check it with PayPal and finish. Nothing the window says is trusted for money.
 */
import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { apiErrorMessage, WITHDRAWAL_CONSENT_REQUIRED_CODE } from '@cipherline/shared';
import { API_BASE } from '../../constants';
import { t } from '../../i18n';
import { PayPalLogo } from './PayPalLogo';

interface Start { setup_token: string; approve_url: string; total_minor?: number; currency?: string }

/** The app can open PayPal's page itself (an older shell cannot). */
// eslint-disable-next-line react-refresh/only-export-components
export const canPayPalInApp = (): boolean => typeof window.electron?.paypalApprove === 'function';

function countries(): Array<{ code: string; name: string }> {
    const names = new Intl.DisplayNames(undefined, { type: 'region', fallback: 'none' });
    const out: Array<{ code: string; name: string }> = [];
    for (let a = 65; a <= 90; a++) {
        for (let b = 65; b <= 90; b++) {
            const code = String.fromCharCode(a, b);
            const name = names.of(code);
            if (name) out.push({ code, name });
        }
    }
    return out.sort((x, y) => x.name.localeCompare(y.name));
}

export interface PayPalAppButtonProps {
    token: string | null;
    /** Another purchase with the same two PayPal routes (boosts). */
    api?: string;
    /** 'subscribe' buys a plan; 'switch' only changes what an existing plan is charged to. */
    mode: 'subscribe' | 'switch';
    disabled?: boolean;
    /** Set while a box still needs ticking: a click calls this and nothing else. */
    onBlocked?: () => void;
    /** Subscribe only: the request body minus the location. */
    request?: () => Record<string, unknown>;
    /** Subscribe only: what is on screen now; a different total (tax) is shown before leaving. */
    quoteMinor?: number;
    formatTotal?: (minor: number, currency: string) => string;
    onBusyChange?: (busy: boolean) => void;
    onWithdrawalRequired?: () => void;
    /** The confirm route's body, when it is not `{ setup_token }` (gifts call it `order_id`). */
    confirmBody?: (setupToken: string) => Record<string, string>;
    /** PayPal approved and the server accepted it. 'pending' = PayPal is still clearing the payment. */
    onDone: (status: 'paid' | 'pending' | 'saved', reply: { gift_id?: string }) => void;
}

export const PayPalAppButton: React.FC<PayPalAppButtonProps> = ({
    token, api, mode, disabled, onBlocked, request, quoteMinor, formatTotal, onBusyChange, onWithdrawalRequired, confirmBody, onDone,
}) => {
    const [step, setStep] = useState<'idle' | 'starting' | 'window' | 'finishing'>('idle');
    const [error, setError] = useState('');
    const [needLocation, setNeedLocation] = useState(false);
    const [country, setCountry] = useState('US');
    const [postal, setPostal] = useState('');
    const [ready, setReady] = useState<Start | null>(null);
    // The plan changed under a prepared link: ask again.
    useEffect(() => { setReady(null); }, [quoteMinor, disabled]);
    const list = useMemo(() => (needLocation ? countries() : []), [needLocation]);
    const headers = { Authorization: `Bearer ${token}` };
    const base = api ?? (mode === 'switch' ? `${API_BASE}/billing/paypal/update` : `${API_BASE}/billing/paypal`);

    const approve = async (start: Start) => {
        setReady(null);
        setStep('window');
        const outcome = await window.electron!.paypalApprove!(start.approve_url);
        if (outcome !== 'approved') return;
        setStep('finishing');
        const res = await axios.post<{ status: 'paid' | 'pending' | 'saved'; gift_id?: string }>(`${base}/confirm`, confirmBody?.(start.setup_token) ?? { setup_token: start.setup_token }, { headers });
        onDone(res.data.status, res.data);
    };

    const run = async () => {
        setError('');
        onBusyChange?.(true);
        try {
            if (ready) { await approve(ready); return; }
            setStep('starting');
            const res = await axios.post<Start>(`${base}/start`, mode === 'switch' ? {} : {
                ...request?.(),
                ...(needLocation ? { location: { country, ...(postal.trim() ? { postal_code: postal.trim() } : {}) } } : {}),
            }, { headers });
            if (mode === 'subscribe' && res.data.total_minor !== quoteMinor) { setReady(res.data); return; }
            await approve(res.data);
        } catch (err) {
            const code = (err as { response?: { data?: { code?: string } } })?.response?.data?.code;
            if (code === 'tax_location_required') {
                setNeedLocation(true);
                setError(needLocation ? t('Check your country and postal code.') : '');
            } else {
                if (code === WITHDRAWAL_CONSENT_REQUIRED_CODE) onWithdrawalRequired?.();
                setError(apiErrorMessage(err, t('PayPal did not finish. Please try again.')));
            }
        } finally {
            setStep('idle');
            onBusyChange?.(false);
        }
    };

    const busy = step !== 'idle';
    const off = disabled || busy;
    const field: React.CSSProperties = { padding: '9px 10px', borderRadius: 10, border: '1px solid var(--cl-border)', background: 'var(--cl-surface)', color: 'var(--cl-text)', fontSize: 13.5, minWidth: 0 };
    return (
        <div data-testid="paypal">
            {needLocation && !ready && (
                <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                    <select aria-label={t('Country')} value={country} onChange={(e) => setCountry(e.target.value)} style={{ ...field, flex: 2 }}>
                        {list.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                    </select>
                    <input aria-label={t('Postal code')} placeholder={t('Postal code')} value={postal} maxLength={20} autoComplete="postal-code" onChange={(e) => setPostal(e.target.value)} style={{ ...field, flex: 1 }} />
                </div>
            )}
            {error && <p role="alert" style={{ margin: '0 0 8px', fontSize: 13, color: 'var(--cl-flash-text)' }}>{error}</p>}
            {/* PayPal's own colours. */}
            <button
                type="button" disabled={off} aria-busy={busy} aria-label={ready || busy ? undefined : t('Pay with PayPal')}
                onClick={() => { if (onBlocked) onBlocked(); else void run(); }}
                style={{ width: '100%', minHeight: 44, padding: '8px 12px', border: 0, borderRadius: 6, background: '#0070BA', color: '#fff', font: 'inherit', fontSize: 13.5, fontWeight: 800, cursor: off ? 'default' : 'pointer', opacity: off ? 0.5 : 1 }}
            >
                {step === 'starting' ? t('Opening PayPal…')
                    : step === 'window' ? t('Finish in the PayPal window…')
                        : step === 'finishing' ? t('Finishing…')
                            : ready ? t('Continue to PayPal — {total} with tax', { total: formatTotal?.(ready.total_minor!, ready.currency!) ?? '' })
                                : <PayPalLogo />}
            </button>
        </div>
    );
};

/** The line between PayPal and the card form, as in the first purchase. */
export const OrPayAnotherWay: React.FC = () => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '14px 0', color: 'var(--cl-faint)', fontSize: 11.5 }}>
        <span style={{ flex: 1, height: 1, background: 'var(--cl-border)' }} />
        {t('or pay another way')}
        <span style={{ flex: 1, height: 1, background: 'var(--cl-border)' }} />
    </div>
);
