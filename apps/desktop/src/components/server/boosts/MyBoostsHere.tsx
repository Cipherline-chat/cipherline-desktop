/**
 * The caller's own boosts on this server: cancel one (it stays until the month ends, then comes back), or keep one
 * that was cancelled. Both are undoable until the date, so neither asks twice.
 */
import React, { useState } from 'react';
import { apiErrorMessage, type ServerBoosts } from '@cipherline/shared';
import { ClButton } from '../../cl';
import { changeBoost } from '../../../hooks/useServerBoosts';
import { t } from '../../../i18n';

export const boostEndDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });

export const MyBoostsHere: React.FC<{ serverId: string; token: string; data: ServerBoosts; onChanged: () => void }> = ({ serverId, token, data, onChanged }) => {
    const [busy, setBusy] = useState<'cancel' | 'keep' | null>(null);
    const [error, setError] = useState<string | null>(null);
    const ending = data.my_ending ?? 0;
    const staying = data.my_count - ending;
    if (data.my_count < 1) return null;
    const run = async (action: 'cancel' | 'keep') => {
        if (busy) return;
        setBusy(action); setError(null);
        try {
            await changeBoost(serverId, token, action);
            onChanged();
        } catch (e) {
            setError(apiErrorMessage(e, t('That did not work. Try again.')));
        } finally {
            setBusy(null);
        }
    };
    return (
        <div className="flex flex-col gap-2" data-testid="my-boosts-here">
            {staying > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-cl-text">
                    <span>{t('{count, plural, one {# of your boosts renews here every month.} other {# of your boosts renew here every month.}}', { count: staying })}</span>
                    <ClButton variant="ghost" size="sm" loading={busy === 'cancel'} disabled={!!busy} onClick={() => void run('cancel')}>{t('Cancel one')}</ClButton>
                </div>
            )}
            {ending > 0 && data.ends_at && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-cl-text">
                    <span>{t('{count, plural, one {# canceled. It stays until {date}, then you can use it elsewhere.} other {# canceled. They stay until {date}, then you can use them elsewhere.}}', { count: ending, date: boostEndDay(data.ends_at) })}</span>
                    <ClButton variant="ghost" size="sm" loading={busy === 'keep'} disabled={!!busy} onClick={() => void run('keep')}>{t('Keep it')}</ClButton>
                </div>
            )}
            {error && <div className="dlg-error" role="alert" style={{ margin: 0 }}>{error}</div>}
        </div>
    );
};
