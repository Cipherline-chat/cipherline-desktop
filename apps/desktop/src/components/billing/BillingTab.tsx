/**
 * Midnight · Subscription — Descent redesign (phase 3).
 * Plan reads as a proper plan card (Fredoka plan name + perk checklist);
 * the upgrade button is THE ceremony button (kit hero: idle shine sweep +
 * confetti on press — the one place it's allowed). Referral panel keeps its
 * logic, restyled. Status copy unchanged.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { celebrationReducedNow } from '../../utils/a11y/motionPrefs';
import axios from 'axios';
import { useSubscription } from '../../contexts/SubscriptionContext';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { RefreshCw, CheckCircle2, AlertTriangle, Clock, Sparkles, Gift, Copy, Check, Link2 } from 'lucide-react';
import { ClButton, ClSkeleton } from '../cl';
import { UpdateCardModal } from './UpdateCardModal';
import { cardBrandLabel } from './cardBrandLabel';
import { InvoiceRow } from './InvoiceRow';
import { openExternalLink } from '../../utils/openExternalLink';
import { type PaymentMethodView, type InvoiceView } from '@cipherline/shared';
import { API_BASE } from '../../constants';
import { writeToClipboard } from '../../utils/clipboard';
import { motion } from 'framer-motion';
import { formatBillingDateOr, cancellationKeepProSentence, formatPlanPrice, founderPanel, founderCancelPrompt, founderOfferApplies } from '@cipherline/shared';
import { nudges } from '../../utils/firstWeekNudgeStore';
import { useOwnedServersOverFreeStorage } from '../../hooks/useServerStorageStatus';
import { CancelServerStorageNotice } from './CancelServerStorageNotice';
import { CancelTagNotice } from './CancelTagNotice';
import { PRO_TAG_FEATURE_TITLE } from '../../utils/discriminatorField';
import { FounderCancelPrompt } from './FounderCancelPrompt';
import { FounderStatusPanel } from './FounderStatusPanel';
import { IntervalSwitch } from './IntervalSwitch';
import { WithdrawContract } from './WithdrawContract';
import { canSwitchInterval, currentInterval, planNameWithInterval, yearlyUpsellLabel } from './planInterval';
import { GiftsSection } from './gifts/GiftsSection';
import { BoostsSection } from './BoostsSection';
import { PlanPlusCard } from './PlanPlusCard';
import { PlanBoxes } from './PlanBoxes';
import { planBoxes } from './planBoxCopy';
import { canBuyUltra } from './planOffer';
import { t, tDynamic } from '../../i18n';

/**
 * Standalone-field date. Returns the em-dash placeholder ONLY where that reads
 * correctly on its own ("Renews on —"). Sentences that embed a date use
 * `cancellationKeepProSentence` instead: interpolating this placeholder
 * mid-sentence is what produced "You'll keep Pro until — — the period you've
 * already paid for". See packages/shared/billing.ts.
 */
function formatDate(iso: string | null): string {
    return formatBillingDateOr(iso, '—');
}

/** Receipts are Stripe-hosted pages; open them in the real browser rather than
 *  re-rendering a PDF ourselves. Goes through the validated helper, which
 *  enforces the scheme before handing anything to the main process. App-
 *  authored (`source: 'app'`): the receipt URL comes from our server, not from
 *  any message, so it skips the leaving-Cipherline dialog. */
function openReceipt(url: string): void {
    openExternalLink(url, { source: 'app' });
}

/** Confetti for the one ceremony button. Escalates nowhere — upgrading is the payoff. */
function celebrate(host: HTMLElement) {
    if (celebrationReducedNow()) return;
    const cols = ['#25E0C8', '#FF6B5E', '#FFC94D', '#F4F7FF', '#3BEAD6'];
    const r = host.getBoundingClientRect();
    for (let i = 0; i < 12; i++) {
        const c = document.createElement('i');
        c.className = 'sd-conf';
        c.style.background = cols[i % cols.length];
        c.style.left = (r.width / 2 + (Math.random() * 40 - 20)) + 'px';
        c.style.top = '6px';
        c.style.setProperty('--dx', (Math.random() * 160 - 80) + 'px');
        c.style.setProperty('--dy', (-(30 + Math.random() * 70)) + 'px');
        c.style.setProperty('--rot', (Math.random() * 360 - 180) + 'deg');
        host.appendChild(c);
        setTimeout(() => c.remove(), 850);
    }
}

interface ReferralStatus {
    referral_code: string | null;
    referrals_count: number;
    rewards_claimed: number;
    max_referrals: number;
    days_per_referral: number;
}

/** A function, not a constant: the copy is read in the app's language at render time. */
const proPerks = (): ReadonlyArray<readonly [string, string]> => [
    [t('HD video calls + screen sharing'), t('free: audio calls')],
    [t('2 GB file uploads'), t('free: 100 MB')],
    [t('Bigger saved storage that grows with your server (500 MB to 20 GB)'), t('free: 100 MB per server')],
    // Owner 2026-11-16: "Add custom #0001 Tags to the list of features on pro".
    [t('{feature}: pick the number after your name', { feature: tDynamic(PRO_TAG_FEATURE_TITLE) }), t('free: a random #number')],
];

export const BillingTab: React.FC = () => {
    const {
        status, statusError, refresh, openInAppCheckout, extendTrial,
        setCancellation, fetchPaymentMethod, fetchInvoices,
    } = useSubscription();
    const { token, userId, user } = useAuth();
    const { push: pushToast } = useToast();

    const [referral, setReferral] = useState<ReferralStatus | null>(null);
    const [referralError, setReferralError] = useState<string | null>(null);
    const [copied, setCopied] = useState<'code' | 'link' | null>(null);
    const heroHostRef = useRef<HTMLSpanElement>(null);
    // In-flight guards. Without these every one of these buttons was silently
    // spammable — and because they gave no feedback at all, users who couldn't
    // tell whether the click registered would hammer them, firing N portal
    // sessions and N browser tabs.
    const [cancelBusy, setCancelBusy] = useState(false);
    /** Two-step cancel: the button arms a confirmation rather than acting. */
    const [confirmCancel, setConfirmCancel] = useState(false);
    const [cardOpen, setCardOpen] = useState(false);
    const [paymentMethod, setPaymentMethod] = useState<PaymentMethodView | null>(null);
    const [invoices, setInvoices] = useState<InvoiceView[]>([]);
    // Starts true: for an account with billing, the effect below fetches on
    // mount, and starting false would flash "No card on file" first.
    const [detailsBusy, setDetailsBusy] = useState(true);
    const [paypalAvailable, setPaypalAvailable] = useState(false);
    const [extendBusy, setExtendBusy] = useState(false);
    const [refreshBusy, setRefreshBusy] = useState(false);

    /** Arm the two-step cancel. */
    const armCancel = useCallback(() => setConfirmCancel(true), []);

    /**
     * Servers this user owns that use more than the free 100 MB: those enter the
     * 60-day storage grace once Pro ends (packages/shared/storage-grace.ts).
     * Checked ONLY while the confirmation is open, and only for servers the user
     * owns (the status endpoint is limited to 10 per 10 s; the shared store
     * paces and caches). The cancel button never waits on it.
     */
    const { overCount: serversOverFree } = useOwnedServersOverFreeStorage(confirmCancel, token, userId);

    /**
     * Cancel or resume. The server writes through from Stripe's own response
     * rather than waiting for the webhook, so `setCancellation` refreshes
     * status itself and the pane is correct the moment this resolves — no
     * optimistic guess, no polling.
     */
    const handleSetCancellation = useCallback(async (cancel: boolean) => {
        if (cancelBusy) return;
        setCancelBusy(true);
        try {
            const res = await setCancellation(cancel);
            if (res.ok && res.settled === false) {
                // Stripe accepted it but our own row hasn't caught up (e.g. a
                // past-due account, or a write-through that was skipped). Don't
                // claim a state the pane below isn't showing.
                pushToast({ kind: 'info', title: t('Subscription'), message: t('Your request was received. Your plan will update shortly.') });
                setConfirmCancel(false);
            } else if (res.ok) {
                pushToast({
                    kind: 'success',
                    message: cancel
                        ? (status?.plan_tier === 'plus' ? t('Canceled. You keep Ultra until the end of the period you already paid for.') : t('Canceled. You keep Pro until the end of the period you already paid for.'))
                        : t('Welcome back — your subscription will renew as normal.'),
                });
                setConfirmCancel(false);
            } else {
                pushToast({ kind: 'error', title: t('Subscription'), message: res.message ?? t('That didn’t work. Please try again.') });
            }
        } finally {
            setCancelBusy(false);
        }
    }, [setCancellation, cancelBusy, pushToast]);

    /** Card on file + payment history, fetched together. Used by the explicit
     *  refresh button; the mount-time load lives in the effect below so it can
     *  cancel cleanly if the pane closes mid-flight. */
    const loadBillingDetails = useCallback(async () => {
        setDetailsBusy(true);
        try {
            const [pmRes, invRes] = await Promise.all([fetchPaymentMethod(), fetchInvoices()]);
            if (pmRes.ok) { setPaymentMethod(pmRes.paymentMethod ?? null); setPaypalAvailable(pmRes.paypalAvailable === true); }
            if (invRes.ok) setInvoices(invRes.invoices ?? []);
        } finally {
            setDetailsBusy(false);
        }
    }, [fetchPaymentMethod, fetchInvoices]);

    // Load the card and receipts once the pane knows the account has a Stripe
    // customer. Deliberately not part of the 5-minute status heartbeat: these
    // are live Stripe reads, and nobody needs their invoice list re-fetched in
    // the background while they sit on another settings tab.
    const billingAccountReady = !!status?.stripe_customer_id;
    // Paying changes what is on file while the Stripe customer stays the same, and
    // so does switching on the website: read again on a plan change and on return.
    const planState = status?.subscription_status;
    useEffect(() => {
        if (!billingAccountReady) return;
        let cancelled = false;
        const load = async () => {
            const [pmRes, invRes] = await Promise.all([fetchPaymentMethod(), fetchInvoices()]);
            if (cancelled) return;
            if (pmRes.ok) { setPaymentMethod(pmRes.paymentMethod ?? null); setPaypalAvailable(pmRes.paypalAvailable === true); }
            if (invRes.ok) setInvoices(invRes.invoices ?? []);
            setDetailsBusy(false);
        };
        void load();
        const onFocus = () => { void load(); };
        window.addEventListener('focus', onFocus);
        return () => { cancelled = true; window.removeEventListener('focus', onFocus); };
    }, [billingAccountReady, planState, fetchPaymentMethod, fetchInvoices]);

    /** Refresh status and SAY something either way — a refresh button that
     *  produces no visible change is indistinguishable from a broken one. */
    const handleRefresh = useCallback(async () => {
        if (refreshBusy) return;
        setRefreshBusy(true);
        try {
            await refresh();
            pushToast({ kind: 'success', message: t('Subscription status up to date.') });
        } catch {
            pushToast({ kind: 'error', message: t('Could not refresh subscription status.') });
        } finally {
            setRefreshBusy(false);
        }
    }, [refresh, refreshBusy, pushToast]);

    /** extendTrial already returns {ok, message}; it was being discarded. */
    const handleExtendTrial = useCallback(async () => {
        if (extendBusy) return;
        setExtendBusy(true);
        try {
            const r = await extendTrial();
            pushToast(
                r.ok
                    ? { kind: 'success', title: t('Trial extended'), message: r.message ?? t('Added 3 more days.') }
                    : { kind: 'error', title: t('Could not extend trial'), message: r.message ?? t('Please try again.') },
            );
        } finally {
            setExtendBusy(false);
        }
    }, [extendTrial, extendBusy, pushToast]);

    useEffect(() => {
        if (!token) return;
        axios.get<ReferralStatus>(`${API_BASE}/billing/referral`, { headers: { Authorization: `Bearer ${token}` } })
            .then(r => { setReferral(r.data); setReferralError(null); })
            // Was `.catch(() => {})`, which left the referral panel on skeletons
            // forever with nothing explaining why.
            .catch(() => setReferralError(t('Could not load your referral status.')));
    }, [token]);

    const handleCopyCode = useCallback(() => {
        const code = referral?.referral_code;
        if (!code) return;
        writeToClipboard(code).then(() => {
            setCopied('code');
            pushToast({ kind: 'success', message: t('Referral code copied!') });
            setTimeout(() => setCopied(null), 2000);
        }).catch(() => pushToast({ kind: 'error', message: t('Could not copy — try selecting and copying manually.') }));
    }, [referral?.referral_code, pushToast]);

    const handleCopyLink = useCallback(() => {
        const code = referral?.referral_code;
        if (!code) return;
        writeToClipboard(`https://cipherline.chat/ref/${code}`).then(() => {
            setCopied('link');
            pushToast({ kind: 'success', message: t('Referral link copied!') });
            nudges.notify({ kind: 'invite_sent' });
            setTimeout(() => setCopied(null), 2000);
        }).catch(() => pushToast({ kind: 'error', message: t('Could not copy — try selecting and copying manually.') }));
    }, [referral?.referral_code, pushToast]);

    // Load FAILED (as opposed to still loading). Without this branch the pane
    // sat on skeletons forever with no error and no way out: the only refresh
    // control lives further down, inside the markup this early-returns past.
    if (!status && statusError) {
        return (
            <div className="sd-card">
                <div className="flex items-start gap-3">
                    <AlertTriangle size={16} className="text-cl-flash-text shrink-0 mt-0.5" />
                    <div className="flex-1">
                        <p className="text-[13.5px] text-cl-text m-0">{statusError}</p>
                        <p className="text-[12px] text-cl-faint mt-1 mb-3">
                            {t('Your subscription itself isn’t affected — this is just the status readout.')}</p>
                        <ClButton type="button" variant="primary" onClick={handleRefresh} loading={refreshBusy}>
                            {t('Try again')}</ClButton>
                    </div>
                </div>
            </div>
        );
    }

    if (!status) {
        return (
            <div className="sd-card">
                <div className="flex flex-col gap-3">
                    <ClSkeleton style={{ width: 140, height: 22 }} />
                    <ClSkeleton style={{ width: 280, height: 12 }} />
                    <ClSkeleton style={{ width: '100%', height: 44, borderRadius: 14 }} />
                </div>
            </div>
        );
    }

    // The raw enum is NOT the truth about expiry: a lapsed trial keeps
    // subscription_status === 'trial' forever — only the server-computed
    // effective_status flips to 'expired'. Key every "expired" visual off
    // effective_status or a trial that ran out never reads as expired.
    const isPastDue = status.subscription_status === 'past_due';
    const isExpired = status.effective_status === 'expired' && !isPastDue;
    // Gifted Pro: a friend paid for a period (server-side gift_pro_until). It
    // can sit on ANY raw status (a lapsed trial, a free account, even a live
    // trial it was stacked after), so it is checked before the trial copy.
    // A paid subscriber's gift became renewal credit instead, never time.
    const giftUntil = status.gift_pro_until ?? null;
    const giftLive = !!giftUntil && !isExpired && status.is_comp !== true
        && status.subscription_status !== 'active' && status.subscription_status !== 'past_due';
    const giftDaysLeft = giftUntil ? Math.max(0, Math.ceil((new Date(giftUntil).getTime() - Date.now()) / 86_400_000)) : 0;
    // A comp is never on a trial, whatever the raw column says (trialBannerRule.ts).
    const trialLive = status.subscription_status === 'trial' && !isExpired && status.is_comp !== true && !giftLive;
    // extendTrial revives a lapsed trial server-side (GREATEST(ends, NOW())+3d),
    // so the extend offer stays visible after expiry too.
    const showExtend = status.subscription_status === 'trial' && !status.trial_extended && status.is_comp !== true;
    // past_due is deliberately NOT an upgrade state — a new checkout would
    // stack a second subscription; the fix is updating the card (portal).
    // While a gift runs, subscribing would only bill alongside time a friend
    // already paid for, so the offer appears for the gift's last week.
    const canUpgrade = trialLive || isExpired || (giftLive && giftDaysLeft <= 7);
    // Complimentary (admin-granted) account: status reads 'active' but there is
    // no Stripe subscription and usually no Stripe customer at all.
    const isComp = status.is_comp === true;
    // Does this account have a Stripe customer at all? Gate the card/history
    // sections on the CUSTOMER, not on subscription_status — a comp grant sets
    // status 'active' with no customer (every control would be dead), while a
    // lapsed ex-payer keeps theirs and can still see receipts and fix a card.
    const hasBillingAccount = !!status.stripe_customer_id;
    // Is anything being (or about to be) charged? A free account has no
    // payment method worth showing.
    const paying = !isComp && ['active', 'canceled_pending', 'past_due'].includes(status.subscription_status);
    // Did a paid subscription lapse, or did a trial just run out?
    const hadPro = status.has_subscription || !!status.current_period_end;
    const refCount = referral?.referrals_count ?? 0;
    const maxRef = referral?.max_referrals ?? 5;
    const daysEarned = refCount * (referral?.days_per_referral ?? 7);

    // Founding-member price lock: a member sees their number, what would end the
    // lock and their Founder badge; everyone else the offer with the live count
    // while spots remain, or the price once they're gone. Comps have no price
    // to lock, so neither.
    // The interval the plan bills on (monthly on an older API). plan_amount is the
    // price of THIS interval, so every founder / price line below follows it.
    const interval = currentInterval(status);
    const founder = isComp ? null : founderPanel(status.founder, { amount: status.plan_amount, currency: status.plan_currency, interval, tier: status.plan_tier }, {
        cancelScheduled: status.subscription_status === 'canceled_pending' && !isExpired,
    });
    // A founder whose price lock is still in force gets a special, honest cancel
    // prompt (cancelling forfeits the lock); everyone else - non-founders, a
    // founder who already lost it, comps - keeps the ordinary confirmation.
    const founderCancel = isComp ? null : founderCancelPrompt(status.founder, { amount: status.plan_amount, currency: status.plan_currency, interval, tier: status.plan_tier });

    const onPlus = status.plan_tier === 'plus';
    const showSwitch = canSwitchInterval(status) && !isPastDue && !(onPlus && status.pending_plan === 'pro');
    // Both plans are open to buy: two boxes, Ultra first, replace the Pro list and button.
    const ultraPrice = canUpgrade && canBuyUltra(status) && typeof status.plus?.price_minor === 'number' ? status.plus.price_minor : null;
    const offerBoth = ultraPrice !== null;
    // A running Pro plan that can move up sees Ultra before its own plan card.
    const ultraLeads = !onPlus && status.plus?.can_switch === true;
    const planName =
        isComp ? 'Cipherline Pro — complimentary'
        : giftLive ? 'Cipherline Pro — gift'
        : status.subscription_status === 'active' ? planNameWithInterval('Cipherline Pro', interval, true)
        : trialLive ? 'Free trial'
        : status.subscription_status === 'canceled_pending' && !isExpired ? 'Pro — canceled'
        : isPastDue ? 'Cipherline Pro'
        : 'Free';
    const shownPlanName = onPlus ? planName.replace(/\bPro\b/, 'Ultra') : planName;

    return (
        <>
            {/* ── Payment problem — front and center, plain and complete ── */}
            {isPastDue && (
                <div className="sd-card sd-card--danger">
                    <div className="flex items-center gap-3">
                        <span className="sd-tile sd-tile--flash"><AlertTriangle size={16} /></span>
                        <div>
                            <h3 style={{ margin: 0 }}>{t('Your payment didn’t go through')}</h3>
                            <p className="sd-sub" style={{ margin: 0, color: 'var(--cl-muted)' }}>
                                {t('Your card was declined for the last renewal.')}</p>
                        </div>
                    </div>
                    <p className="text-[13px] leading-relaxed mt-3 mb-4" style={{ color: 'var(--cl-muted)' }}>
                        {t('{plan} stays active while the charge is retried automatically over the next few days. If every retry fails, your account drops to the free tier — your messages, keys, and encrypted backups are not affected either way. The usual causes are an expired card, insufficient funds, or a bank block on online payments.', { plan: onPlus ? 'Ultra' : 'Pro' })}</p>
                    <div className="flex flex-wrap items-center gap-3">
                        <ClButton type="button" variant="primary" onClick={() => setCardOpen(true)}>
                            {t('Change payment method')}</ClButton>
                        <ClButton type="button" variant="ghost" onClick={handleRefresh} loading={refreshBusy}>
                            {t('I’ve fixed it — recheck')}</ClButton>
                    </div>
                </div>
            )}

            {ultraLeads && <PlanPlusCard />}

            {/* ── Your plan ────────────────────────────────────────────── */}
            <div className="sd-card">
                <div className="flex items-center justify-between">
                    <h3>{t('Your plan')}</h3>
                    <ClButton type="button" variant="ghost" icon size="sm" onClick={handleRefresh} loading={refreshBusy} tooltip={t('Refresh')}>
                        <RefreshCw size={14} />
                    </ClButton>
                </div>

                {/* Status */}
                <div className="flex items-center gap-4 mt-2 mb-1">
                    <span className={`sd-tile${giftLive ? ' sd-tile--warm' : ''}${
                        (isPastDue || isExpired) ? ' sd-tile--flash'
                        : status.subscription_status === 'canceled_pending' ? ' sd-tile--warm' : ''}`}>
                        {(isPastDue || isExpired) ? <AlertTriangle size={17} />
                        : giftLive ? <Gift size={17} />
                        : status.subscription_status === 'active' ? <CheckCircle2 size={17} />
                        : trialLive ? <Clock size={17} />
                        : status.subscription_status === 'canceled_pending' ? <Clock size={17} />
                        : <Sparkles size={17} />}
                    </span>
                    <div>
                        <div className="flex items-center gap-2.5" style={{ fontFamily: 'var(--cl-font-display)', fontWeight: 600, fontSize: 22, color: 'var(--cl-text)', lineHeight: 1.2 }}>
                            {shownPlanName}
                            {isExpired && <span className="sd-chip sd-chip--flash">{(hadPro ? t('Pro expired') : t('Trial expired'))}</span>}
                            {isPastDue && <span className="sd-chip sd-chip--flash">{t('Payment failed')}</span>}
                        </div>
                        <div className="text-[12.5px]" style={{ color: 'var(--cl-muted)' }}>
                            {status.subscription_status === 'active' && !isComp && <>{t('Renews on {current_period_end}', { current_period_end: formatDate(status.current_period_end) })}{interval === 'year' && <> · {formatPlanPrice(status.plan_amount, status.plan_currency, { period: 'yr' })}</>}</>}
                            {isComp && (
                                status.comp_expires_at
                                    ? <>{t('Complimentary access until {comp_expires_at}. Nothing to pay, and no card on file.', { comp_expires_at: formatDate(status.comp_expires_at) })}</>
                                    : <>{t('Complimentary access, with no expiry. Nothing to pay, and no card on file.')}</>
                            )}
                            {giftLive && <>{t('A friend gifted you Pro. It runs until {giftUntil}, with nothing to pay and nothing that renews.', { giftUntil: formatDate(giftUntil) })}</>}
                            {trialLive && <>{t('{trial_days_left, plural, one {Ends {trial_ends_at} — # day left} other {Ends {trial_ends_at} — # days left}}', { trial_ends_at: formatDate(status.trial_ends_at), trial_days_left: status.trial_days_left })}</>}
                            {status.subscription_status === 'canceled_pending' && !isExpired && !giftLive && <>{t('Active until {current_period_end} — resubscribe anytime before then to keep access uninterrupted.', { current_period_end: formatDate(status.current_period_end) })}</>}
                            {isPastDue && <>{t('Retrying your card — see above to fix it now.')}</>}
                            {isExpired && (hadPro
                                ? <>{t('Your Pro subscription ended')}{' '}{status.current_period_end ? <>{t('on {current_period_end}', { current_period_end: formatDate(status.current_period_end) })}</> : null} {' '}{t('— you’re on the free tier now. Text, audio calls, and encrypted backups keep working; video, screen share and big uploads are paused until you resubscribe, and servers you own keep a flat 100 MB of saved storage.')}</>
                                : <>{t('Your trial ended')}{' '}{status.trial_ends_at ? <>{t('on {trial_ends_at}', { trial_ends_at: formatDate(status.trial_ends_at) })}</> : null} {' '}{t('— you’re on the free tier now. Text, audio calls, and encrypted backups keep working.')}</>)}
                            {(status.subscription_status !== 'active' && !trialLive && !giftLive && status.subscription_status !== 'canceled_pending' && !isPastDue && !isExpired) && <>{t('Messaging & audio calls are free. Ultra and Pro add video, 2 GB uploads, bigger server storage & custom #0001 tags.')}</>}
                        </div>
                    </div>
                </div>

                {/* Founding-member price lock (members: their number; others: the offer). */}
                {founder && <FounderStatusPanel panel={founder} />}

                {ultraPrice !== null && (
                    <div className="mt-3 mb-1">
                        <PlanBoxes boxes={planBoxes({
                            plus: { amount: ultraPrice, currency: status.plus?.currency ?? status.plan_currency ?? 'usd', founder: status.plus?.founder, year: status.plus?.year_price_minor },
                            pro: { amount: status.plan_amount ?? 0, currency: status.plan_currency ?? 'usd', founder: founderOfferApplies(status.founder), year: status.intervals_available?.includes('year') ? status.plan_prices?.year?.amount : null },
                        }, openInAppCheckout)} />
                    </div>
                )}

                {/* Perks */}
                {!offerBoth && <div className="mt-3 mb-1">
                    {proPerks().map(([perk, freeNote]) => (
                        <div key={perk} className="flex items-center gap-2.5 py-1 text-[13px] font-semibold" style={{ color: 'var(--cl-muted)' }}>
                            <Check size={14} style={{ color: 'var(--cl-lume-text)', flexShrink: 0 }} />
                            <span>{perk} {freeNote && <span style={{ color: 'var(--cl-faint)', fontWeight: 600 }}>({freeNote})</span>}</span>
                        </div>
                    ))}
                    <div className="flex items-center gap-2.5 py-1 text-[13px] font-semibold" style={{ color: 'var(--cl-muted)' }}>
                        <Check size={14} style={{ color: 'var(--cl-lume-text)', flexShrink: 0 }} />
                        <span>{t('Always: unlimited E2EE messages and no ads — encryption was never the paid part')}</span>
                    </div>
                </div>}

                {/* Actions */}
                <div className="flex flex-wrap items-center gap-3 mt-3">
                    {canUpgrade && !offerBoth && (
                        <span ref={heroHostRef} style={{ position: 'relative', display: 'inline-block' }}>
                            <ClButton
                                type="button"
                                variant="primary"
                                className="clb--hero"
                                onClick={() => {
                                    if (heroHostRef.current) celebrate(heroHostRef.current);
                                    openInAppCheckout();
                                }}
                            >
                                {(isExpired && hadPro ? t('Resubscribe — {plan_amount}', { plan_amount: formatPlanPrice(status.plan_amount, status.plan_currency) }) : t('Go Pro — {plan_amount}', { plan_amount: formatPlanPrice(status.plan_amount, status.plan_currency) }))}
                            </ClButton>
                        </span>
                    )}
                    {showExtend && (
                        <ClButton type="button" variant="ghost" onClick={handleExtendTrial} loading={extendBusy}>
                            {t('Extend trial +3 days')}</ClButton>
                    )}
                    {/* Resume is the prominent action while a cancellation is
                        pending — it's the one thing that undoes it, and only
                        until the paid period runs out. */}
                    {status.subscription_status === 'canceled_pending' && !isExpired && (
                        <ClButton type="button" variant="primary" onClick={() => handleSetCancellation(false)} loading={cancelBusy}>
                            {t('Resume subscription')}</ClButton>
                    )}
                    {/* Cancel only where there is genuinely a paid subscription
                        to cancel. Not for comps (nothing to cancel), not while
                        past_due (the fix there is the card, and cancelling
                        writes nothing server-side anyway). */}
                    {status.subscription_status === 'active' && !isComp && !confirmCancel && (
                        <ClButton type="button" variant="ghost" onClick={armCancel}>
                            {t('Cancel subscription')}</ClButton>
                    )}
                </div>

                {/* EEA/UK statutory withdrawal, only while the server says the
                    14-day period is open (Terms §7.7). Separate from Cancel:
                    it ends Pro now and refunds the unused part. */}
                {status.withdrawal_available_until && !isComp && (
                    <WithdrawContract
                        until={status.withdrawal_available_until}
                        ultra={status.plan_tier === 'plus'}
                        token={token}
                        onWithdrawn={() => { refresh().catch(() => { /* status error is shown */ }); }}
                    />
                )}

                {/* Monthly <-> yearly: only for an active paid plan with no scheduled cancel. */}
                {showSwitch && (
                    <IntervalSwitch current={interval} plan={status} founder={status.founder} />
                )}

                {/* Confirmation, inline rather than a modal — it's a reversible
                    action with a clear end date, so the copy does the work.

                    Surface: a panel nested inside a .sd-card uses --cl-surface,
                    the design system's inset token. It previously combined
                    `.sd-card--bare` (which strips padding AND border) with an
                    inline --cl-abyss, the PAGE token — darker than the card it
                    sits in, so it read as a black hole punched through the
                    surface with the text flush against its edges. */}
                {(() => {
                    // What every cancel confirmation tells you, founder or not.
                    const shared = (
                        <>
                            <p className="text-[13px] leading-relaxed" style={{ color: 'var(--cl-muted)', margin: '6px 0 12px' }}>
                                {cancellationKeepProSentence(status.current_period_end, undefined, status.plan_tier)}
                            </p>

                            <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--cl-faint)', margin: '0 0 12px' }}>
                                {t('Servers you own stay yours on the free tier, with 100 MB of saved storage each.')}</p>

                            <CancelServerStorageNotice overCount={serversOverFree} />

                            {/* What happens to the #number when Pro ENDS (owner 2026-11-16). */}
                            <CancelTagNotice discriminator={user?.discriminator ?? null} custom={user?.discriminator_custom === true} />
                        </>
                    );
                    // A founder with the lock in force gets the big slide-to-cancel
                    // modal instead of the inline panel (mounted while it applies,
                    // so ClModal can play its exit).
                    if (founderCancel) {
                        return (
                            <FounderCancelPrompt
                                open={confirmCancel}
                                copy={founderCancel}
                                busy={cancelBusy}
                                onKeep={() => setConfirmCancel(false)}
                                onCancel={() => handleSetCancellation(true)}
                            >
                                {shared}
                            </FounderCancelPrompt>
                        );
                    }
                    if (!confirmCancel) return null;
                    return (
                        <div
                            className="rounded-xl p-4"
                            style={{
                                marginTop: 12,
                                background: 'var(--cl-surface)',
                                border: '1px solid var(--cl-border)',
                            }}
                        >
                            <b style={{ fontSize: 14 }}>{t('Cancel your subscription?')}</b>
                            {shared}

                            <div className="flex flex-wrap items-center gap-2">
                                <ClButton
                                    type="button"
                                    variant="danger"
                                    onClick={() => handleSetCancellation(true)}
                                    loading={cancelBusy}
                                >
                                    {t('Yes, cancel at period end')}</ClButton>
                                <ClButton type="button" variant="ghost" onClick={() => setConfirmCancel(false)} disabled={cancelBusy}>
                                    {t('Keep my subscription')}</ClButton>
                            </div>
                        </div>
                    );
                })()}
                {canUpgrade && (
                    <p className="sd-sub" style={{ margin: '12px 0 0' }}>
                        {(() => {
                            const yearly = yearlyUpsellLabel(status);
                            return yearly
                                ? <>{t('Pick monthly or yearly ({yearly}) at checkout. Renews until canceled. Canceling takes two clicks, not a phone call.', { yearly })}</>
                                : <>{t('Renews monthly until canceled. Canceling takes two clicks, not a phone call.')}</>;
                        })()}
                    </p>
                )}
            </div>

            {!ultraLeads && !offerBoth && <PlanPlusCard />}

            {/* ── Gift Pro: buy for a friend; sent + received gifts ──────── */}
            <GiftsSection />

            <BoostsSection token={token} />

            {/* ── Payment method & history ─────────────────────────────────
                Only for accounts that actually have a Stripe customer. A comp
                has none (nothing to show, and every control would be dead), and
                a trial user who has never paid has nothing to list. A LAPSED
                ex-payer keeps their customer, so they still get their receipts. */}
            {hasBillingAccount && (paying || invoices.length > 0) && (
                <div className="sd-card">
                    {paying && (<>
                        <div className="flex items-center justify-between">
                            <h3>{t('Payment method')}</h3>
                            <ClButton
                                type="button" variant="ghost" icon size="sm"
                                onClick={loadBillingDetails} loading={detailsBusy} tooltip={t('Refresh')}
                            >
                                <RefreshCw size={14} />
                            </ClButton>
                        </div>

                        <div className="sd-row">
                            <div className="sd-rl">
                                <b>{paymentMethod?.type === 'paypal' ? 'PayPal' : paymentMethod?.type === 'link' ? t('Link') : paymentMethod && paymentMethod.type !== 'card' ? t('Saved payment method') : paymentMethod
                                    ? t('{cardBrandLabel} ending {value}', { cardBrandLabel: cardBrandLabel(paymentMethod.brand), value: paymentMethod.last4 ?? '••••' })
                                    : detailsBusy ? t('Checking…') : t('No payment method saved')}</b>
                                <span>
                                    {(paymentMethod?.exp_month && paymentMethod?.exp_year ? t('Expires {string}/{string2}', { string: String(paymentMethod.exp_month).padStart(2, '0'), string2: String(paymentMethod.exp_year).slice(-2) }) : paymentMethod?.type === 'paypal' ? t('Your renewals are charged to your PayPal account.') : paymentMethod?.type === 'card' ? t('This is the card your renewals are charged to.') : paymentMethod ? t('Your renewals are charged to it.') : t('Add one so your renewal can be charged.'))}
                                </span>
                            </div>
                            <div className="sd-rc">
                                <ClButton type="button" variant="ghost" size="sm" onClick={() => setCardOpen(true)}>
                                    {(paymentMethod ? t('Change payment method') : t('Add payment method'))}
                                </ClButton>
                            </div>
                        </div>
                    </>)}

                    <h3 style={{ marginTop: paying ? 22 : 0 }}>{t('Payment history')}</h3>
                    {invoices.length === 0 && (
                        <p className="sd-sub" style={{ margin: 0 }}>
                            {(detailsBusy ? t('Loading…') : t('No payments yet.'))}
                        </p>
                    )}
                    {invoices.map(inv => (
                        <InvoiceRow key={inv.id} inv={inv} dateLabel={formatDate(inv.created)} onOpen={openReceipt} />
                    ))}
                </div>
            )}

            {/* ── Refer a friend ───────────────────────────────────────── */}
            <div className="sd-card">
                <div className="flex items-center gap-3">
                    <span className="sd-tile"><Gift size={16} /></span>
                    <div>
                        <h3 style={{ margin: 0 }}>{t('Refer a friend')}</h3>
                        <p className="sd-sub" style={{ margin: 0 }}>
                            {t('You both get +7 trial days when they sign up with your code. Up to {maxRef} friends.', { maxRef })}</p>
                    </div>
                </div>

                {referral === null && referralError ? (
                    <p className="text-[12.5px] text-cl-faint mt-4 mb-0">{referralError}</p>
                ) : referral === null ? (
                    <div className="flex flex-col gap-2 mt-4">
                        <ClSkeleton style={{ width: '100%', height: 40, borderRadius: 10 }} />
                        <ClSkeleton style={{ width: '100%', height: 36, borderRadius: 10 }} />
                    </div>
                ) : (
                    <div className="mt-4">
                        {/* Code row */}
                        <div
                            className="flex items-center gap-2 rounded-lg px-3 py-2 mb-2"
                            style={{ background: 'rgb(var(--cl-shade-rgb) / 0.3)', border: '1px solid var(--cl-border)' }}
                        >
                            <span
                                className="flex-1 font-mono font-bold text-cl-lume-text text-[15px] select-all"
                                style={{ letterSpacing: '0.2em' }}
                            >
                                {referral.referral_code ?? '—'}
                            </span>
                            <button
                                onClick={handleCopyCode}
                                disabled={!referral.referral_code}
                                className="shrink-0 flex items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors disabled:opacity-40"
                                style={{ color: copied === 'code' ? '#4ade80' : 'var(--cl-lume)', height: 28, background: 'none', border: 'none', cursor: 'pointer' }}
                            >
                                {copied === 'code' ? <><Check size={12} />{t('Copied!')}</> : <><Copy size={12} />{t('Copy')}</>}
                            </button>
                        </div>

                        {/* Link row */}
                        <button
                            onClick={handleCopyLink}
                            disabled={!referral.referral_code}
                            className="w-full flex items-center gap-2 rounded-lg px-3 py-2 mb-3 text-left transition-colors hover:bg-white/[0.04] disabled:opacity-40 disabled:pointer-events-none"
                            style={{ border: '1px solid var(--cl-border)', background: 'transparent', cursor: 'pointer' }}
                        >
                            <Link2 size={13} className="shrink-0" style={{ color: 'var(--cl-faint)' }} />
                            <span className="flex-1 text-[12px] truncate" style={{ color: 'var(--cl-muted)' }}>
                                {t('cipherline.chat/ref/')}{referral.referral_code ?? '…'}
                            </span>
                            <span
                                className="shrink-0 text-[11px] font-medium"
                                style={{ color: copied === 'link' ? '#4ade80' : 'var(--cl-lume)' }}
                            >
                                {(copied === 'link' ? t('Copied!') : t('Copy link'))}
                            </span>
                        </button>
                        <p className="text-[11.5px] mt-0 mb-3" style={{ color: 'var(--cl-faint)' }}>
                            {t('Anyone with this link sees your username and profile picture.')}</p>

                        {/* Progress */}
                        <div className="flex flex-col gap-1.5">
                            <div className="flex justify-between items-center">
                                <span className="text-[12px]" style={{ color: 'var(--cl-muted)' }}>{t('{refCount} of {maxRef} friends referred', { refCount, maxRef })}</span>
                                {daysEarned > 0 && (
                                    <span className="text-[12px] font-medium" style={{ color: 'var(--cl-ok-text)' }}>{t('+{daysEarned} free trial days earned', { daysEarned })}</span>
                                )}
                            </div>
                            <div className="rounded-full overflow-hidden" style={{ height: 5, background: 'var(--cl-sink)', boxShadow: 'inset 0 1px 2px rgb(var(--cl-shade-rgb) / .6)' }}>
                                <motion.div
                                    className="h-full rounded-full"
                                    style={{ background: 'linear-gradient(90deg,var(--cl-lume-deep),var(--cl-lume))' }}
                                    initial={{ width: 0 }}
                                    animate={{ width: `${Math.min(100, (refCount / maxRef) * 100)}%` }}
                                    transition={{ duration: 0.6, ease: 'easeOut' }}
                                />
                            </div>
                        </div>
                    </div>
                )}
            </div>

            <UpdateCardModal
                paypalAvailable={paypalAvailable}
                open={cardOpen}
                onClose={() => setCardOpen(false)}
                onUpdated={() => {
                    setCardOpen(false);
                    pushToast({ kind: 'success', message: t('Payment method updated — your next renewal will use it.') });
                    void loadBillingDetails();
                    // A past-due account becomes payable again the moment the
                    // card is good, and Stripe retries on its own schedule —
                    // re-read status so the banner clears as soon as it does.
                    refresh().catch(() => { /* statusError is recorded by the context */ });
                }}
            />
        </>
    );
};
