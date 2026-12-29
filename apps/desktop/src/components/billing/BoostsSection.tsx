/**
 * Settings -> Billing: how many server boosts this account has and where they are. Buying happens right here.
 */
import React, { Suspense, useState } from 'react';
import axios from 'axios';
import { apiErrorMessage, BOOST_MIN_PURCHASE, boostPriceIncludesTax, boostTotalMinor, formatMoney } from '@cipherline/shared';
import { API_BASE } from '../../constants';
import { ClButton } from '../cl';
import { SERVER_BOOSTS_WINDOW_EVENT, useMyBoosts } from '../../hooks/useServerBoosts';
import { t } from '../../i18n';
import { boostEndDay } from '../server/boosts/MyBoostsHere';
import './boosts-section.css';

const BuyBoostsDialog = React.lazy(() => import('../server/boosts/BuyBoostsDialog'));

export const BoostsSection: React.FC<{ token: string | null }> = ({ token }) => {
    const { data, reload } = useMyBoosts(token);
    const [buying, setBuying] = useState<false | 'change' | 'cancel'>(false);
    const [working, setWorking] = useState(false);
    const [error, setError] = useState<string | null>(null);
    if (!data?.enabled) return null;
    const sub = data.subscription && (data.subscription.status === 'active' || data.subscription.status === 'past_due') ? data.subscription : null;
    const currency = sub?.currency ?? 'usd';
    const price = sub ? formatMoney(boostTotalMinor(sub.quantity), currency) : '';
    const gifted = data.gifted ?? 0;
    const until = sub?.current_period_end ? boostEndDay(sub.current_period_end) : '';
    const setCancel = async (cancel: boolean) => {
        setWorking(true); setError(null);
        try {
            await axios.post(cancel ? `${API_BASE}/billing/boosts/cancel` : `${API_BASE}/billing/boosts/resume`, {}, { headers: { Authorization: `Bearer ${token}` } });
            window.dispatchEvent(new CustomEvent(SERVER_BOOSTS_WINDOW_EVENT, { detail: {} }));
            reload();
        } catch (e) {
            setError(apiErrorMessage(e, t('That did not work. Try again.')));
        } finally {
            setWorking(false);
        }
    };
    return (
        <div className="sd-card">
            <h3>{t('Server boosts')}</h3>
            <p className="sd-sub">
                {t('You have {count, plural, one {# boost} other {# boosts}}.', { count: data.total })}
                {data.pro_free > 0 ? ` ${t('{free} come free with Ultra.', { free: data.pro_free })}` : ''}
            </p>
            {data.available > 0 ? (
                <div className="boosts-spare" data-testid="boosts-spare">
                    <span className="boosts-spare-num">{data.available}</span>
                    <div>
                        <strong>{t('{count, plural, one {Boost not used yet} other {Boosts not used yet}}', { count: data.available })}</strong>
                        <span className="boosts-spare-how">{t('To use one, open a server\'s menu and pick Boost server.')}</span>
                    </div>
                </div>
            ) : data.total > 0 && <p className="sd-sub" data-testid="boosts-all-used">{t('All your boosts are in use.')}</p>}
            {data.allocations.length > 0 && (
                <>
                    <p className="boosts-used">{t('In use')}</p>
                    <ul className="flex flex-col gap-1 mb-3">
                        {data.allocations.map(a => (
                            <li key={a.server_id} className="flex items-center justify-between gap-3 text-[12.5px] text-cl-text">
                                <span className="truncate">{a.server_name}</span>
                                <span className="shrink-0 text-cl-muted">{t('{count, plural, one {# boost} other {# boosts}}', { count: a.count })}
                                    {a.ending > 0 && a.ends_at ? ` · ${t('{count} ending {date}', { count: a.ending, date: boostEndDay(a.ends_at) })}` : ''}</span>
                            </li>
                        ))}
                    </ul>
                </>
            )}
            {gifted > 0 && <p className="sd-sub" data-testid="boosts-gifted">{t('{count, plural, one {# boost was given to you.} other {# boosts were given to you.}}', { count: gifted })}</p>}
            {sub && (
                <p className="sd-sub" data-testid="boost-subscription" role="status">
                    {sub.cancel_at_period_end
                        ? t('Canceled. Your {count, plural, one {# bought boost stays} other {# bought boosts stay}} until {date}. You will not be charged again.', { count: sub.quantity, date: until })
                        : boostPriceIncludesTax(currency)
                            ? t('You pay for {count, plural, one {# boost} other {# boosts}}: {price} a month, tax included. Renews {date}.', { count: sub.quantity, price, date: until })
                            : t('You pay for {count, plural, one {# boost} other {# boosts}}: {price} a month plus tax. Renews {date}.', { count: sub.quantity, price, date: until })}
                </p>
            )}
            <div className="flex flex-wrap gap-2">
                <ClButton size="sm" onClick={() => setBuying('change')}>{sub ? t('Change how many') : t('Get boosts')}</ClButton>
                {sub && !sub.cancel_at_period_end && sub.quantity > BOOST_MIN_PURCHASE && (
                    <ClButton size="sm" variant="ghost" disabled={working} onClick={() => setBuying('cancel')}>{t('Cancel some')}</ClButton>
                )}
                {sub && (
                    <ClButton size="sm" variant="ghost" loading={working} disabled={working} onClick={() => void setCancel(!sub.cancel_at_period_end)}>
                        {sub.cancel_at_period_end ? t('Keep my boosts') : t('Cancel all {count}', { count: sub.quantity })}
                    </ClButton>
                )}
            </div>
            {error && <p className="sd-sub" role="alert" style={{ color: 'var(--cl-danger-text)' }}>{error}</p>}
            {buying && token && (
                <Suspense fallback={null}>
                    <BuyBoostsDialog cancelSome={buying === 'cancel'} token={token} onClose={() => setBuying(false)} onBought={reload} />
                </Suspense>
            )}
        </div>
    );
};
