/**
 * UltraPromo — the "Introducing Ultra" pop-up, shown once to people who updated
 * (utils/ultraPromo.ts). No plan: "Get Ultra" opens checkout. A Pro subscriber
 * who can switch: "Upgrade to Ultra" moves the running subscription right here,
 * on the saved payment method, through the same preview + renewal consent +
 * confirm steps as Settings (PlanPlusCard). The first click never charges.
 * Who and what: ultraPromoRule.ts. It waits for a calm moment and for any other
 * dialog, holds the spotlight while up, and steps aside for a call or the lock
 * screen. Shared by Electron and Cipherline Next.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { motion, useReducedMotion, type Variants } from 'framer-motion';
import { Check, Crown } from 'lucide-react';
import {
    formatPlanPrice, intervalPeriod, renewalConsentAdvertised, renewalConsentPayload, PLUS_YEARLY_PRICE_MINOR,
    type BillingInterval, type PlanChangePreview,
} from '@cipherline/shared';
import { ClModal, ClButton } from '../cl';
import { UltraGem } from '../cl/ultra/UltraGem';
import { useSubscription } from '../../contexts/SubscriptionContext';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { RenewalConsent } from './RenewalConsent';
import secureLocalStore from '../../utils/secureLocalStore';
import { claimSpotlight, otherDialogOpen, releaseSpotlight } from '../../utils/spotlight';
import { readSeenVersion } from '../../utils/whatsNew';
import { noteUltraPromoEligibility, writeUltraPromo } from '../../utils/ultraPromo';
import { regularPrice, REGULAR_ULTRA_MINOR } from './planBoxCopy';
import { CHECKOUT_FEATURES } from './CheckoutLayout';
import { PLUS_PERK_MESSAGES } from './plusCopy';
import { parseTrialPromptRecord, trialPromptKey } from './trialEndingPromptRule';
import { ultraPromoOffer, type UltraPromoOffer } from './ultraPromoRule';
import { t, tDynamic } from '../../i18n';
import '../../styles/plan-confirm.css';
import './ultra-promo.css';

/** After What's new (1.2 s) and the apps-and-bots pop-up (2.5 s). */
export const ULTRA_PROMO_DELAY_MS = 3500;
export const ULTRA_PROMO_RETRY_MS = 4000;
const SPOTLIGHT_ID = 'ultra-promo';

export interface UltraPromoViewProps {
    open: boolean;
    offer: UltraPromoOffer;
    /** The running plan's billing interval: a switch keeps it. */
    planInterval?: BillingInterval;
    /** Upgrade only: the preview being confirmed (null = the first step). */
    confirming?: PlanChangePreview | null;
    consentRequired?: boolean;
    consented?: boolean;
    busy?: boolean;
    error?: string | null;
    onConsent?: (checked: boolean) => void;
    onGet: () => void;
    /** Upgrade: the first step, which only asks what it would cost. */
    onUpgrade?: () => void;
    onConfirm?: () => void;
    onBack?: () => void;
    onLater: () => void;
}

export const UltraPromoView: React.FC<UltraPromoViewProps> = ({
    open, offer, planInterval = 'month', confirming = null, consentRequired = false, consented = false, busy = false, error = null,
    onConsent, onGet, onUpgrade, onConfirm, onBack, onLater,
}) => {
    const reduced = !!useReducedMotion();
    const { kind, price } = offer;
    const upgrade = kind === 'upgrade';
    // A yearly Pro subscriber moves to yearly Ultra (when it is sold), so that is their price.
    const yearly = upgrade && planInterval === 'year' && typeof price.year === 'number';
    const amount = yearly ? price.year as number : price.amount;
    const regular = yearly
        ? (price.founder && amount < PLUS_YEARLY_PRICE_MINOR
            ? { label: t('Regular price'), price: formatPlanPrice(PLUS_YEARLY_PRICE_MINOR, price.currency, { period: 'yr', tax: false }) } : undefined)
        : regularPrice(price, REGULAR_ULTRA_MINOR);
    const title = t('Introducing Ultra');
    const container: Variants = { hidden: {}, show: { transition: reduced ? {} : { staggerChildren: 0.09, delayChildren: 0.32 } } };
    const rise: Variants = {
        hidden: reduced ? { opacity: 1, y: 0 } : { opacity: 0, y: 18 },
        show: { opacity: 1, y: 0, transition: reduced ? { duration: 0 } : { type: 'spring', stiffness: 300, damping: 26 } },
    };
    return (
        <ClModal focusCard open={open} onClose={onLater} width={780} label={title} cardClassName="mcard--scroll ultra-promo-card cl-island-dark">
            <motion.div
                className={`ultra-promo${confirming ? ' ultra-promo--confirming' : ''}`}
                data-testid="ultra-promo" data-kind={kind} data-motion={reduced ? 'off' : 'on'}
                variants={container} initial="hidden" animate="show"
            >
                <header className="ultra-promo-hero">
                    <span className="ultra-promo-stage" aria-hidden="true">
                        {!reduced && (
                            <motion.span
                                className="ultra-promo-burst"
                                initial={{ opacity: 0, scale: 0.2 }}
                                animate={{ opacity: [0, 0.9, 0], scale: [0.2, 1.4, 2.1] }}
                                transition={{ duration: 1.1, delay: 0.28, ease: 'easeOut' }}
                            />
                        )}
                        <motion.span
                            className="ultra-promo-gem"
                            initial={reduced ? false : { opacity: 0, scale: 0.2, y: 90, rotate: -50 }}
                            animate={{ opacity: 1, scale: 1, y: 0, rotate: 0 }}
                            transition={{ type: 'spring', stiffness: 170, damping: 13, delay: 0.08 }}
                        >
                            <UltraGem />
                        </motion.span>
                    </span>
                    <motion.h2 variants={rise}>{title}</motion.h2>
                    {price.founder && <motion.span variants={rise} className="ultra-promo-eyebrow">{t('Founding price')}</motion.span>}
                    <motion.div variants={rise} className="ultra-promo-price">
                        <strong data-testid="ultra-promo-price">{formatPlanPrice(amount, price.currency, { period: null, tax: false })}</strong>
                        <span>{yearly ? '/yr + tax' : '/mo + tax'}</span>{/* i18n-ignore: price suffix, as formatPlanPrice writes it */}
                    </motion.div>
                    {regular && <motion.div variants={rise} className="ultra-promo-regular" data-testid="ultra-promo-regular">{regular.label} <s>{regular.price}</s></motion.div>}
                    {!upgrade && typeof price.year === 'number' && (
                        <motion.div variants={rise} className="ultra-promo-yearly" data-testid="ultra-promo-yearly">{t('or {price}', { price: formatPlanPrice(price.year, price.currency, { period: 'yr' }) })}</motion.div>
                    )}
                    {price.founder && <motion.p variants={rise} className="ultra-promo-kept">{t('Yours for as long as you stay subscribed.')}</motion.p>}
                </header>
                {confirming ? (
                    <div className="plan-confirm ultra-promo-confirm" data-testid="ultra-promo-confirm">
                        <dl className="plan-confirm-sum">
                            <div className="plan-confirm-row">
                                <dt>{t('Due today')}</dt>
                                <dd>{confirming.amount_due_now !== null
                                    ? formatPlanPrice(confirming.amount_due_now, confirming.currency, { period: null, tax: false })
                                    : t('The difference')}</dd>
                            </div>
                            <div className="plan-confirm-row">
                                <dt>{t('Then')}</dt>
                                <dd>{formatPlanPrice(confirming.new_price, confirming.currency, { period: intervalPeriod(confirming.interval) })}</dd>
                            </div>
                        </dl>
                        {planInterval === 'year' && confirming.interval !== 'year' && (
                            <p className="plan-confirm-note">{t('Ultra is billed monthly. The unused part of your year counts toward it.')}</p>
                        )}
                        {consentRequired && (
                            <div className="plan-confirm-consent">
                                <RenewalConsent amount={confirming.new_price!} currency={confirming.currency ?? 'usd'} interval={confirming.interval} plan={confirming.plan}
                                    checked={consented} onChange={(v) => onConsent?.(v)} disabled={busy} />
                            </div>
                        )}
                    </div>
                ) : (
                    <motion.div variants={rise} className="ultra-promo-lists">
                        <section className="ultra-promo-list ultra-promo-list--ultra">
                            <h3><span className="ultra-promo-mark" aria-hidden="true"><UltraGem /></span>{t('Only with Ultra')}</h3>
                            <ul>
                                {PLUS_PERK_MESSAGES.map((perk) => (
                                    <li key={perk}><Check size={15} aria-hidden /><span>{tDynamic(perk)}</span></li>
                                ))}
                            </ul>
                        </section>
                        <section className="ultra-promo-list">
                            <h3><Crown size={16} aria-hidden />{t('Everything in Pro')}</h3>
                            <ul>
                                {CHECKOUT_FEATURES.map(({ key, title: feature }) => (
                                    <li key={key}><Check size={15} aria-hidden /><span>{feature}</span></li>
                                ))}
                            </ul>
                        </section>
                    </motion.div>
                )}
                {error && <p className="ultra-promo-error" role="alert" data-testid="ultra-promo-error">{error}</p>}
                <motion.div variants={rise} className="ultra-promo-actions">
                    {confirming ? (
                        <>
                            <span className="ultra-promo-get" data-testid="ultra-promo-confirm-button">
                                <ClButton type="button" fullWidth loading={busy} disabled={consentRequired && !consented} onClick={onConfirm}>{t('Upgrade now')}</ClButton>
                            </span>
                            <span data-testid="ultra-promo-back"><ClButton type="button" fullWidth variant="ghost" disabled={busy} onClick={onBack}>{t('Not now')}</ClButton></span>
                        </>
                    ) : (
                        <>
                            <span className="ultra-promo-get" data-testid="ultra-promo-get">
                                <ClButton type="button" fullWidth loading={busy} onClick={upgrade ? onUpgrade : onGet}>{upgrade ? t('Upgrade to Ultra') : t('Get Ultra')}</ClButton>
                            </span>
                            <span data-testid="ultra-promo-later"><ClButton type="button" fullWidth variant="ghost" disabled={busy} onClick={onLater}>{t('Maybe later')}</ClButton></span>
                        </>
                    )}
                </motion.div>
                <motion.p variants={rise} className="ultra-promo-foot">
                    {price.founder
                        ? t('Billed until you cancel. If your subscription ever ends, so does the founding price.')
                        : t('Billed until you cancel.')}
                </motion.p>
            </motion.div>
        </ClModal>
    );
};

function trialRecord(uid: string) {
    try { return parseTrialPromptRecord(secureLocalStore.getItem(trialPromptKey(uid))); } catch { return {}; }
}

interface Props {
    /** A good moment to open: loaded, nothing else up, no call. */
    enabled: boolean;
    /** A call or the lock screen: an open pop-up steps aside until it is over. */
    blocked: boolean;
}

export const UltraPromo: React.FC<Props> = ({ enabled, blocked }) => {
    const { status, planInterval, openInAppCheckout, previewPlanChange, changePlan } = useSubscription();
    const { push: pushToast } = useToast();
    const { userId } = useAuth();
    const [pending, setPending] = useState(false);
    /** What the pop-up opened with; stays put while it is up. */
    const [shown, setShown] = useState<UltraPromoOffer | null>(null);
    const [open, setOpen] = useState(false);
    /** Upgrade: the change being confirmed, with what the server says it costs. */
    const [confirming, setConfirming] = useState<PlanChangePreview | null>(null);
    const [consented, setConsented] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!userId) return;
        let live = true;
        void secureLocalStore.whenAccountReady().then(
            () => { if (live) setPending(noteUltraPromoEligibility(readSeenVersion()) === 'pending'); },
            () => { /* store stays cold: never shows */ },
        );
        return () => { live = false; };
    }, [userId]);

    useEffect(() => {
        if (!pending || !userId || !status) return;
        // Already on Ultra: nothing to offer, now or after a later cancel.
        if (status.plan_tier === 'plus') { writeUltraPromo('done'); return; }
        if (!enabled || !ultraPromoOffer(status, trialRecord(userId))) return;
        let timer: number;
        const attempt = () => {
            const offer = ultraPromoOffer(status, trialRecord(userId));
            if (!offer) return;
            // Any other dialog first; try again later.
            if (otherDialogOpen() || !claimSpotlight(SPOTLIGHT_ID)) {
                timer = window.setTimeout(attempt, ULTRA_PROMO_RETRY_MS);
                return;
            }
            if (!writeUltraPromo('done')) { releaseSpotlight(SPOTLIGHT_ID); return; }
            setShown(offer);
            setOpen(true);
            setPending(false);
        };
        timer = window.setTimeout(attempt, ULTRA_PROMO_DELAY_MS);
        return () => window.clearTimeout(timer);
    }, [pending, userId, status, enabled]);

    useEffect(() => () => releaseSpotlight(SPOTLIGHT_ID), []);

    const close = useCallback(() => { setOpen(false); releaseSpotlight(SPOTLIGHT_ID); }, []);

    const consentRequired = renewalConsentAdvertised(status);

    // The first click only asks what the move would cost; nothing is charged here.
    const ask = async () => {
        setBusy(true);
        setError(null);
        const res = await previewPlanChange('plus');
        setBusy(false);
        if (res.ok && res.preview && typeof res.preview.new_price === 'number') { setConsented(false); setConfirming(res.preview); }
        else setError(res.message ?? t('Could not work out that change. Please try again.'));
    };

    const confirm = async () => {
        if (!confirming || confirming.new_price === null || busy) return;
        if (consentRequired && !consented) return;
        setBusy(true);
        setError(null);
        const res = await changePlan(confirming.plan, consentRequired
            ? renewalConsentPayload({ priceMinor: confirming.new_price, currency: confirming.currency ?? 'usd', interval: confirming.interval, plan: confirming.plan })
            : undefined);
        setBusy(false);
        if (res.ok) {
            // The app's Ultra celebration follows (SubscriptionContext.changePlan).
            pushToast({ kind: 'success', message: t('You’re on Ultra.') });
            close();
        } else {
            setError(res.message ?? t('That didn’t work. Please try again.'));
        }
    };

    if (!shown) return null;
    return (
        <UltraPromoView
            open={open && !blocked}
            offer={shown}
            planInterval={planInterval}
            confirming={confirming}
            consentRequired={consentRequired}
            consented={consented}
            busy={busy}
            error={error}
            onConsent={setConsented}
            onGet={() => { close(); openInAppCheckout('plus'); }}
            onUpgrade={() => { void ask(); }}
            onConfirm={() => { void confirm(); }}
            onBack={() => { setConfirming(null); setError(null); }}
            // Escape or a click outside must not drop a charge in flight.
            onLater={() => { if (!busy) close(); }}
        />
    );
};

export default UltraPromo;
