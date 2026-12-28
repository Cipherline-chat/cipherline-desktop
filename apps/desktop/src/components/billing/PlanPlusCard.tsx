/**
 * The higher plan, Ultra, on the Subscription page: what it adds, what it costs this account, and the one
 * button that fits (buy, move up, or move back to Pro). The server decides the price and whether this account
 * can switch (GET /billing/status `plus`); a switch is previewed and confirmed before anything is charged.
 */
import React, { useState } from 'react';
import { Check, Sparkles } from 'lucide-react';
import { formatPlanPrice, intervalPeriod, renewalConsentAdvertised, renewalConsentPayload, type PlanChangePreview, type PlanTier } from '@cipherline/shared';
import { useSubscription } from '../../contexts/SubscriptionContext';
import { useToast } from '../../contexts/ToastContext';
import { ClButton } from '../cl';
import { PlanMark } from './PlanBoxes';
import { canBuyUltra } from './planOffer';
import { regularPrice, REGULAR_ULTRA_MINOR } from './planBoxCopy';
import './plan-boxes.css';
import { RenewalConsent } from './RenewalConsent';
import { formatSwitchDate } from './planInterval';
import { PLUS_MORE_COMING_MESSAGE, PLUS_PERK_MESSAGES } from './plusCopy';
import { t, tDynamic } from '../../i18n';
import '../../styles/plan-confirm.css';

export const PlanPlusCard: React.FC = () => {
    const { status, planInterval, openInAppCheckout, previewPlanChange, changePlan } = useSubscription();
    const { push: pushToast } = useToast();
    /** The switch being confirmed, with what the server says it costs. */
    const [pending, setPending] = useState<PlanChangePreview | null>(null);
    const [consented, setConsented] = useState(false);
    const [busy, setBusy] = useState(false);

    const plus = status?.plus ?? null;
    const onPlus = status?.plan_tier === 'plus';
    if (!status || (!plus && !onPlus)) return null;

    const consentRequired = renewalConsentAdvertised(status);
    const canSwitch = plus?.can_switch === true;
    const canBuy = canBuyUltra(status);
    const giftLive = !!status.gift_pro_until && new Date(status.gift_pro_until).getTime() > Date.now();
    const price = plus && typeof plus.price_minor === 'number' ? formatPlanPrice(plus.price_minor, plus.currency) : null;
    const regular = plus && typeof plus.price_minor === 'number'
        ? regularPrice({ amount: plus.price_minor, currency: plus.currency ?? 'usd', founder: plus.founder }, REGULAR_ULTRA_MINOR) : undefined;
    const yearPrice = plus && typeof plus.year_price_minor === 'number'
        ? formatPlanPrice(plus.year_price_minor, plus.currency, { period: 'yr' }) : null;
    /** "$59.99/yr + tax" for the switch being confirmed. */
    const perInterval = (minor: number | null, change: PlanChangePreview) => formatPlanPrice(minor, change.currency, { period: intervalPeriod(change.interval) });

    const close = () => { setPending(null); setConsented(false); };
    /** A move down to Pro already booked: Ultra stays until this date. */
    const booked = onPlus && status.pending_plan === 'pro';
    const bookedDate = formatSwitchDate(status.pending_plan_at) ?? t('your renewal date');

    const keepUltra = async () => {
        setBusy(true);
        const res = await changePlan('plus');
        setBusy(false);
        if (res.ok) pushToast({ kind: 'success', message: t('You’re staying on Ultra.') });
        else pushToast({ kind: 'error', title: t('Subscription'), message: res.message ?? t('That didn’t work. Please try again.') });
    };

    const ask = async (target: PlanTier) => {
        setBusy(true);
        const res = await previewPlanChange(target);
        setBusy(false);
        if (res.ok && res.preview && typeof res.preview.new_price === 'number') { setConsented(false); setPending(res.preview); }
        else pushToast({ kind: 'error', title: t('Subscription'), message: res.message ?? t('Could not work out that change. Please try again.') });
    };

    const confirm = async () => {
        if (!pending || pending.new_price === null) return;
        setBusy(true);
        const res = await changePlan(pending.plan, consentRequired
            ? renewalConsentPayload({ priceMinor: pending.new_price, currency: pending.currency ?? 'usd', interval: pending.interval, plan: pending.plan })
            : undefined);
        setBusy(false);
        if (res.ok) {
            pushToast({
                kind: 'success',
                message: pending.plan === 'plus' ? t('You’re on Ultra.')
                    : t('You keep Ultra until {date}, then move to Pro.', { date: formatSwitchDate(pending.effective_at) ?? t('your renewal date') }),
            });
            close();
        } else {
            pushToast({ kind: 'error', title: t('Subscription'), message: res.message ?? t('That didn’t work. Please try again.') });
        }
    };

    return (
        <div className="sd-card plan-box--plus" data-testid="plan-plus-card">
            <div className="flex flex-wrap items-center justify-between gap-2">
                {/* i18n-ignore: plan name */}
                <h3 style={{ margin: 0 }} className="flex items-center gap-3"><PlanMark plan="plus" size={40} />Cipherline Ultra</h3>
                {price && !onPlus && (
                    <div className="flex items-center gap-2 text-[13px] font-bold text-cl-text">
                        {plus?.founder && <span className="sd-chip">{t('Founding price')}</span>}
                        <span data-testid="plan-plus-price">{price}</span>
                        {regular && <span className="plan-box-regular" data-testid="plan-plus-regular">{regular.label} <s>{regular.price}</s></span>}
                        {yearPrice && <span data-testid="plan-plus-year-price" style={{ color: 'var(--cl-muted)' }}>{t('or {price}', { price: yearPrice })}</span>}
                    </div>
                )}
            </div>
            <p className="text-[12.5px] mt-1 mb-2" style={{ color: 'var(--cl-muted)' }}>
                {onPlus ? t('You have Ultra. It includes everything in Pro, and:') : t('Everything in Pro, and:')}</p>
            {PLUS_PERK_MESSAGES.map((perk) => (
                <div key={perk} className="flex items-center gap-2.5 py-1 text-[13px] font-semibold" style={{ color: 'var(--cl-muted)' }}>
                    <Check size={14} style={{ color: 'var(--cl-lume-text)', flexShrink: 0 }} />
                    <span>{tDynamic(perk)}</span>
                </div>
            ))}
            <div className="flex items-center gap-2.5 py-1 text-[13px] font-semibold" style={{ color: 'var(--cl-muted)' }}>
                <Sparkles size={14} style={{ color: 'var(--cl-lume-text)', flexShrink: 0 }} />
                <span>{tDynamic(PLUS_MORE_COMING_MESSAGE)}</span>
            </div>

            {pending ? (
                <div className="plan-confirm" data-testid="plan-plus-confirm">
                    <dl className="plan-confirm-sum">
                        {pending.plan === 'plus' ? (
                            <>
                                <div className="plan-confirm-row">
                                    <dt>{t('Due today')}</dt>
                                    <dd>{pending.amount_due_now !== null
                                        ? formatPlanPrice(pending.amount_due_now, pending.currency, { period: null, tax: false })
                                        : t('The difference')}</dd>
                                </div>
                                <div className="plan-confirm-row">
                                    <dt>{t('Then')}</dt>
                                    <dd>{perInterval(pending.new_price, pending)}</dd>
                                </div>
                            </>
                        ) : (
                            <>
                                <div className="plan-confirm-row">
                                    <dt>{t('Due today')}</dt>
                                    <dd>{formatPlanPrice(0, pending.currency, { period: null, tax: false })}</dd>
                                </div>
                                <div className="plan-confirm-row">
                                    <dt>{t('Pro from {date}', { date: formatSwitchDate(pending.effective_at) ?? t('your renewal date') })}</dt>
                                    <dd>{perInterval(pending.new_price, pending)}</dd>
                                </div>
                            </>
                        )}
                    </dl>
                    {pending.plan !== 'plus' && <p className="plan-confirm-note">{t('You keep Ultra, with its free boosts, until then.')}</p>}
                    {pending.plan === 'plus' && planInterval === 'year' && pending.interval !== 'year' && (
                        <p className="plan-confirm-note">{t('Ultra is billed monthly. The unused part of your year counts toward it.')}</p>
                    )}
                    {consentRequired && (
                        <div className="plan-confirm-consent">
                            <RenewalConsent amount={pending.new_price!} currency={pending.currency ?? 'usd'} interval={pending.interval} plan={pending.plan}
                                checked={consented} onChange={setConsented} disabled={busy} />
                        </div>
                    )}
                    <div className="plan-confirm-actions">
                        <ClButton type="button" variant="primary" onClick={() => { void confirm(); }} loading={busy} disabled={consentRequired && !consented}>
                            {pending.plan === 'plus' ? t('Upgrade now') : t('Switch to Pro')}</ClButton>
                        <ClButton type="button" variant="ghost" onClick={close} disabled={busy}>{t('Not now')}</ClButton>
                    </div>
                </div>
            ) : (
                <div className="flex flex-wrap items-center gap-3 mt-3">
                    {!onPlus && canSwitch && (
                        <ClButton type="button" variant="primary" onClick={() => { void ask('plus'); }} loading={busy}>{t('Upgrade to Ultra')}</ClButton>
                    )}
                    {canBuy && (
                        <ClButton type="button" variant="primary" onClick={() => openInAppCheckout('plus')}>{t('Get Ultra')}</ClButton>
                    )}
                    {booked && (
                        <>
                            <span className="text-[12.5px] w-full" style={{ color: 'var(--cl-muted)' }} data-testid="plan-plus-booked">
                                {t('You keep Ultra until {date}, then move to Pro.', { date: bookedDate })}</span>
                            <ClButton type="button" variant="primary" onClick={() => { void keepUltra(); }} loading={busy}>{t('Keep Ultra')}</ClButton>
                        </>
                    )}
                    {onPlus && canSwitch && !booked && (
                        <ClButton type="button" variant="ghost" onClick={() => { void ask('pro'); }} loading={busy}>{t('Switch to Pro')}</ClButton>
                    )}
                    {!onPlus && !canSwitch && !canBuy && (giftLive || status.is_comp === true) && (
                        <span className="text-[12.5px]" style={{ color: 'var(--cl-muted)' }}>
                            {giftLive ? t('You can get Ultra once your gifted Pro ends.') : t('Ultra isn’t available while your account is complimentary.')}</span>
                    )}
                    {!onPlus && !canSwitch && status.subscription_status === 'canceled_pending' && status.effective_status === 'active' && (
                        <span className="text-[12.5px]" style={{ color: 'var(--cl-muted)' }}>{t('Resume your subscription to upgrade.')}</span>
                    )}
                </div>
            )}
        </div>
    );
};
