/**
 * The in-app checkout's layout: a plan summary beside (or, in a narrow window,
 * above) the payment panel. Presentational only — InAppCheckout owns every
 * piece of state and payment logic and hands this the pieces.
 *
 *   wide  (>= CHECKOUT_WIDE_MIN_PX)   [ summary | title + scrolling form + sticky footer ]
 *   narrow                            [ compact summary / title / form / sticky footer ]  (one scroll)
 *
 * Scrolling contract (checkout.css): the modal card is capped to the viewport
 * and never clips. Wide: only `.ckt-scroll` scrolls; the footer (Pay + fine
 * print) is a fixed row under it. Narrow: the whole body scrolls and the footer
 * is `position: sticky; bottom: 0`. Either way Pay is always reachable and
 * Stripe's iframe can grow (Link's "Save my info") without pushing it off.
 */
import React, { useContext } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowLeft, Check, Crown, MonitorUp, ShieldCheck, Sparkles, Upload, Video, HardDrive, Hash } from 'lucide-react';
import { formatConfirmedTotal, formatTotalBreakdown, type BillingInterval, type SubscribeResult } from '@cipherline/shared';
import { PLUS_PERK_MESSAGES } from './plusCopy';
import { CheckoutBackContext, CheckoutRegularContext, CheckoutPlanContext } from './checkoutPlan';
import './plan-boxes.css';
import { PlanMark } from './PlanBoxes';
import { UltraIcon } from '../cl/ultra/UltraIcon';
import { Keys, type KeysSignal } from '../mascot/Keys';
import { FREE_UPLOAD_LIMIT_LABEL, PRO_UPLOAD_LIMIT_LABEL } from '../../utils/uploadLimitCopy';
import { PRO_TAG_FEATURE_TITLE, PRO_TAG_FEATURE_DETAIL } from '../../utils/discriminatorField';
import '../../styles/checkout.css';
import { msg, t, tDynamic } from '../../i18n';

/** What Pro adds over the free tier. Mirrors UpgradePromptModal's PERKS,
 *  ProWelcome and BillingService.getEntitlements: video + screen share, the
 *  upload cap, the per-server saved-storage quota - and the custom #number
 *  (BillingService.canChangeDiscriminator; owner 2026-11-16). */
export const CHECKOUT_FEATURES = [
    { key: 'video', Icon: Video, get title() { return t('HD video calls'); }, get detail() { return t('Camera on in any call'); } },
    { key: 'screen', Icon: MonitorUp, get title() { return t('Screen sharing'); }, get detail() { return t('Share your screen live'); } },
    { key: 'upload', Icon: Upload, get title() { return t('{PRO_UPLOAD_LIMIT_LABEL} file uploads', { PRO_UPLOAD_LIMIT_LABEL }); }, get detail() { return t('Up from {FREE_UPLOAD_LIMIT_LABEL}', { FREE_UPLOAD_LIMIT_LABEL }); } },
    { key: 'storage', Icon: HardDrive, get title() { return t('Bigger saved storage'); }, get detail() { return t('Grows with your server'); } },
    { key: 'tag', Icon: Hash, title: tDynamic(PRO_TAG_FEATURE_TITLE), detail: tDynamic(PRO_TAG_FEATURE_DETAIL) },
] as const;

export const UNLOCK_LINE = msg('Everything unlocks the moment this goes through.');

/** The speech pill under Keys. Keyed on its text so a change animates. */
export const KeysBubble: React.FC<{ text: string; announce?: boolean }> = ({ text, announce = true }) => (
    <AnimatePresence mode="wait">
        <motion.div
            key={text}
            className="ckt-bubble"
            // role=status announces progress ("Working out your total…"); an
            // error is announced by the form's own role=alert, so it is hidden
            // from assistive tech here rather than read twice.
            {...(announce ? { role: 'status' } : { 'aria-hidden': true })}
            initial={{ opacity: 0, y: 6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 320, damping: 22 }}
        >
            {text}
        </motion.div>
    </AnimatePresence>
);

export interface CheckoutSummaryProps {
    wide: boolean;
    /** "$2.50/mo + tax" */
    priceLabel: string;
    /** Which interval the price / total is for. Default monthly. */
    interval?: BillingInterval;
    /** The Monthly / Yearly picker, only when the API offers yearly. */
    intervalPicker?: React.ReactNode;
    /** The server's exact quote once known; replaces the "+ tax" label. */
    total?: SubscribeResult | null;
    signal: KeysSignal;
    bubble: string;
    /** False when the bubble repeats an error shown elsewhere. */
    announceBubble?: boolean;
    /** Payment is under way: no going back to the plans. */
    backHidden?: boolean;
}

export const CheckoutSummary: React.FC<CheckoutSummaryProps> = ({ wide, priceLabel, interval = 'month', intervalPicker, total, signal, bubble, announceBubble = true, backHidden }) => {
    const plan = useContext(CheckoutPlanContext);
    const back = useContext(CheckoutBackContext);
    const regular = useContext(CheckoutRegularContext);
    return (
    <aside className="ckt-summary" data-testid="checkout-summary" aria-labelledby="ckt-plan-title">
        {back && !backHidden && (
            <button type="button" className="ckt-back" onClick={back}><ArrowLeft size={14} aria-hidden /> {t('Both plans')}</button>
        )}
        <div className="ckt-brand">
            <PlanMark plan={plan} size={wide ? 80 : 48} />
            <div className="ckt-plan">
                {/* i18n-ignore: plan names are brand names */}
                <h2 id="ckt-plan-title" className="ckt-plan-title">{plan === 'plus' ? 'Cipherline Ultra' : 'Cipherline Pro'}</h2>
                <div className="ckt-price" data-testid="checkout-price">
                    {total ? formatConfirmedTotal(total, interval) : priceLabel}
                </div>
                {!total && regular && interval === 'month' && <div className="plan-box-regular" data-testid="checkout-regular">{regular.label} <s>{regular.price}</s></div>}
                {total && <div className="ckt-price-sub">{formatTotalBreakdown(total)}</div>}
            </div>
        </div>

        {intervalPicker}

        {/* Keys says the line under him. */}
        <div className="ckt-says">
            <div className="ckt-keys">
                <Keys size={40} signal={signal} interactive={false} waveOnMount={false} />
            </div>
            <KeysBubble text={bubble} announce={announceBubble} />
        </div>

        {wide && (
            <>
                {plan === 'plus' && (
                    <>
                        <ul className="ckt-features" data-testid="checkout-ultra-features">
                            {PLUS_PERK_MESSAGES.map((perk) => (
                                <li key={perk}>
                                    <span className="ckt-feat-ico ckt-feat-ico--ultra"><UltraIcon size={16} /></span>
                                    <span><span className="ckt-feat-title">{tDynamic(perk)}</span></span>
                                </li>
                            ))}
                        </ul>
                        <div className="ckt-group"><Crown size={14} aria-hidden /> {t('Plus everything in Pro')}</div>
                    </>
                )}
                <ul className="ckt-features" data-testid="checkout-features">
                    {CHECKOUT_FEATURES.map(({ key, Icon, title, detail }) => (
                        <li key={key}>
                            <span className="ckt-feat-ico"><Icon size={16} aria-hidden /></span>
                            <span>
                                <span className="ckt-feat-title">{title}</span>
                                <span className="ckt-feat-detail">{detail}</span>
                            </span>
                        </li>
                    ))}
                </ul>
                <ul className="ckt-reassure" data-testid="checkout-reassure">
                    <li><Check size={13} aria-hidden /> {' '}{t('Cancel anytime in Settings → Subscription')}</li>
                    <li><ShieldCheck size={13} aria-hidden /> {' '}{t('Card details go straight to Stripe, never to our servers')}</li>
                    <li><Check size={13} aria-hidden /> {' '}{t('Text, audio calls and servers stay free')}</li>
                </ul>
            </>
        )}

        <p className="ckt-unlock" data-testid="checkout-unlock">
            <Sparkles size={13} aria-hidden /> {tDynamic(UNLOCK_LINE)}
        </p>
    </aside>
    );
};

export interface CheckoutShellProps {
    wide: boolean;
    /** Rendered without the modal card (the wizard hosts it): static footer. Callers also force wide=false. */
    inline?: boolean;
    summary: React.ReactNode;
    /** Heading of the payment panel. */
    title: string;
    /** Pinned under the scrolling body: errors, Pay / Confirm, fine print. */
    footer?: React.ReactNode;
    children: React.ReactNode;
}

export const CheckoutShell: React.FC<CheckoutShellProps> = ({ wide, inline, summary, title, footer, children }) => (
    <div
        className="ckt"
        data-testid="checkout-layout"
        data-layout={wide ? 'wide' : 'narrow'}
        data-inline={inline ? 'true' : undefined}
    >
        {summary}
        <section className="ckt-pay" aria-label={title}>
            <h3 className="ckt-title">{title}</h3>
            <div className="ckt-scroll" data-testid="checkout-scroll">
                <div className="ckt-form">{children}</div>
            </div>
            {footer && (
                <div className="ckt-footer" data-testid="checkout-footer">
                    <div className="ckt-form">{footer}</div>
                </div>
            )}
        </section>
    </div>
);
