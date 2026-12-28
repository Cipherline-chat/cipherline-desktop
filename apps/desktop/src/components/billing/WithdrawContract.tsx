/**
 * "Withdraw from contract": the EEA/UK statutory withdrawal function (Terms
 * §7.7; Consumer Rights Directive Art. 11a, in force since 19 June 2026, which
 * requires a clearly labelled withdrawal function for the whole 14 days).
 *
 * Shown only while GET /billing/status carries `withdrawal_available_until`.
 * Two steps, inline: the button, then a confirmation that says exactly what
 * happens (Pro ends now; the unused part of the payment is refunded). The
 * SERVER decides everything (eligibility, the period, the amount) in
 * POST /billing/withdrawal; this only asks and reports.
 *
 * Distinct from Cancel on purpose: cancelling keeps Pro to the end of the paid
 * period with no refund; withdrawing ends it now with one.
 */
import React, { useState } from 'react';
import axios from 'axios';
import { apiErrorMessage, formatBillingDateOr, formatMoney } from '@cipherline/shared';
import { ClButton } from '../cl';
import { API_BASE } from '../../constants';
import { t } from '../../i18n';

export interface WithdrawContractProps {
    /** ISO end of the withdrawal period, from billing status. */
    until: string;
    /** The plan is Ultra, not Pro. */
    ultra?: boolean;
    token: string | null;
    /** Called after a confirmed withdrawal (refresh billing status). */
    onWithdrawn: () => void;
}

export const WithdrawContract: React.FC<WithdrawContractProps> = ({ until, ultra, token, onWithdrawn }) => {
    // The translated lines name Pro; the plan's name is the same in every language.
    const named = (line: string) => (ultra ? line.replace(/\bPro\b/, 'Ultra') : line);
    const [armed, setArmed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState<string | null>(null);
    const untilLabel = formatBillingDateOr(until, 'the 14th day after you subscribed');

    const withdraw = async () => {
        setBusy(true);
        setError(null);
        try {
            const res = await axios.post<{ refunded_minor: number; currency: string | null }>(
                `${API_BASE}/billing/withdrawal`, {},
                { headers: token ? { Authorization: `Bearer ${token}` } : undefined },
            );
            const { refunded_minor, currency } = res.data ?? { refunded_minor: 0, currency: null };
            setDone(refunded_minor > 0 && currency
                ? `Done. Your subscription has ended and we are refunding ${formatMoney(refunded_minor, currency)} to your original payment method. We have emailed you a confirmation.`
                : 'Done. Your subscription has ended. We have emailed you a confirmation.');
            onWithdrawn();
        } catch (err) {
            setError(apiErrorMessage(err, t('Could not withdraw right now. Please try again, or email hello@cipherline.chat.')));
        } finally {
            setBusy(false);
        }
    };

    if (done) {
        return <p className="text-[13px] text-cl-text mt-3" data-testid="withdraw-done" role="status">{done}</p>;
    }
    return (
        <div className="mt-3" data-testid="withdraw-contract">
            <p className="text-[12.5px] text-cl-muted mb-2">
                {named(t('You can withdraw from this subscription until {untilLabel} without giving a reason. You pay only for the days you had Pro; we refund the rest.', { untilLabel }))}</p>
            {!armed ? (
                <ClButton type="button" variant="ghost" size="sm" onClick={() => { setArmed(true); setError(null); }}>
                    {t('Withdraw from contract')}</ClButton>
            ) : (
                <div className="rounded-2xl p-3" style={{ background: 'var(--cl-surface)' }} data-testid="withdraw-confirm">
                    <p className="text-[13px] text-cl-text mb-2.5">
                        {named(t('Withdraw now? Pro ends immediately and we refund the unused part of your payment to the card you paid with. Your account, messages and the free plan are not affected.'))}</p>
                    {error && <p className="text-[12.5px] mb-2" style={{ color: 'var(--cl-danger-text)' }} role="alert">{error}</p>}
                    <div className="flex gap-2 flex-wrap">
                        <ClButton type="button" variant="primary" size="sm" onClick={() => { void withdraw(); }} loading={busy}>
                            {t('Withdraw and refund')}</ClButton>
                        <ClButton type="button" variant="ghost" size="sm" onClick={() => setArmed(false)} disabled={busy}>
                            {named(t('Keep Pro'))}</ClButton>
                    </div>
                </div>
            )}
        </div>
    );
};

export default WithdrawContract;
