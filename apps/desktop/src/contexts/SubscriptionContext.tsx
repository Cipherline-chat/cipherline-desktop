/**
 * SubscriptionContext — keeps the user's billing state in one place.
 *
 * The status object mirrors `GET /v1/billing/status`. Fetched on mount, after
 * every login, and at a 5-minute heartbeat so the trial countdown and the
 * "expired" state flip without a full app reload.
 *
 * A non-paying account (effective_status === 'expired') is NOT locked out — it
 * drops to a usable FREE TIER: text + audio calls + ≤100 MB uploads + joining
 * AND creating servers (100 MB of saved storage per server you own) + encrypted
 * backups. Paid/trial accounts (effective_status === 'active') add video/
 * screen-share, 2 GB uploads, and saved-storage quotas that grow with the
 * server. Components read `isPaid` / `canPublishVideo` / `maxUploadBytes` to
 * gate the premium affordances (UX only — the server enforces every limit).
 * Server creation is NOT gated for any plan (2026-10-04).
 */
import { setPlanMedia } from '../utils/planMedia';
import type { MediaLimits, PlanChangePreview, PlanTier, PlusOffer, RenewalConsentPayload } from '@cipherline/shared';
import React, { createContext, useContext, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import axios from 'axios';
import { API_BASE, MAX_ATTACHMENT_BYTES, FREE_TIER_MAX_UPLOAD_BYTES } from '../constants';
import { useAuth } from './AuthContext';
import { InAppCheckout } from '../components/billing/InAppCheckout';
import { UpgradePromptModal, type UpgradeReason } from '../components/billing/UpgradePromptModal';
import { secureLocalStore } from '../utils/secureLocalStore';
import { observeProStatus, recordProPurchase } from '../utils/proCelebration';
import { cancellationOutcome } from '../components/billing/cancellationOutcome';
import { apiErrorMessage, yearlyOffered, type PaymentMethodView, type InvoiceView, type FounderStatus, type PlanIntervalStatus, type BillingInterval, type IntervalChangePreview, type IntervalChangeResult } from '@cipherline/shared';
import { useVisibleInterval } from '../hooks/useVisibleInterval';
import { t } from '../i18n';

/** How long the in-app checkout stays mounted under the Pro celebration's veil
 *  (the veil fades in over 420 ms; see styles/pro-celebration.css). */
const CHECKOUT_HANDOFF_MS = 480;

export type SubscriptionStatus ='trial' | 'active' | 'canceled_pending' | 'past_due' | 'expired';
export type EffectiveStatus = 'active' | 'expired';

interface BillingStatus extends PlanIntervalStatus {
    /** 'plus' while the account has Ultra. Absent on an older API. */
    plan_tier?: PlanTier;
    /** Call media limits for this account (utils/planMedia.ts applies them). Absent on an older API. */
    media?: MediaLimits;
    /** The Ultra offer; null when it is not on sale (and the account does not have it). */
    plus?: PlusOffer | null;
    /** Present only on an API that requires renewal consent (feature detection; see RenewalConsentSupport). */
    renewal_consent?: { required: true; version: string; text_hash: string | null } | null;
    subscription_status: SubscriptionStatus;
    effective_status: EffectiveStatus;
    trial_ends_at: string | null;
    trial_extended: boolean;
    trial_days_left: number;
    current_period_end: string | null;
    has_subscription: boolean;
    /** Present only when the account has a Stripe customer. This — NOT
     *  subscription_status — is what decides whether the billing portal can
     *  open: a comp grant sets status 'active' with no Stripe customer at all. */
    stripe_customer_id: string | null;
    /** Admin-granted complimentary subscription. */
    is_comp?: boolean;
    /** Comp expiry; null = indefinite. NB: for an indefinite comp the server
     *  sets current_period_end to a ~100-year sentinel, so don't render that
     *  as a renewal date when is_comp is true. */
    comp_expires_at?: string | null;
    /** Gifted Pro (a friend paid for it): when it ends, or null/absent when no
     *  gifted period is running. Already folded into effective_status. */
    gift_pro_until?: string | null;
    /** Legacy: the server always sends null (unlimited) since 2026-10-04 —
     *  server creation is open to every plan. Nothing reads it any more. */
    server_limit?: number | null;
    /** Days until current_period_end. Null for comps (their sentinel date would
     *  read as tens of thousands of days) and when no period end is set. */
    period_ends_in_days?: number | null;
    /** Plan price in minor units (250 = $2.50) + ISO currency, from Stripe.
     *  Null when billing isn't configured — callers keep a fallback label.
     *  Render these through `formatPlanPrice` from @cipherline/shared, which
     *  appends "+ tax": the price is tax-EXCLUSIVE, so the amount here is the
     *  base charge and never the total the card will be debited. */
    plan_amount?: number | null;
    plan_currency?: string | null;
    /** Stripe's tax_behavior on that Price — 'exclusive' is the intended value.
     *  DIAGNOSTIC ONLY. Do not branch price copy on it: every surface says
     *  "+ tax" unconditionally, because "plus tax where applicable" is true
     *  whether or not the customer's jurisdiction currently produces one. */
    plan_tax_behavior?: string | null;
    /** Whether the server sends automatic_tax to Stripe. When true, the in-app
     *  checkout may need a tax-location step before a subscription can be
     *  created — see InAppCheckout's TaxLocationStep. */
    automatic_tax?: boolean;
    /** Non-secret pk_* for initialising Stripe.js. */
    publishable_key?: string | null;
    /** Founding-member price lock: the public counter plus THIS account's number.
     *  Null/absent when the feature is off or the server is older. Render it via
     *  `founderPanel` from @cipherline/shared; `plan_amount` already reflects the
     *  price this account will be billed (the founder price while it applies). */
    founder?: FounderStatus | null;
}

interface SubscriptionContextValue {
    status: BillingStatus | null;
    /** Set when the last status fetch failed, so the UI can offer a retry. */
    statusError: string | null;
    /** Paid or in-trial — gets all premium features. */
    isPaid: boolean;
    /** Non-paying (lapsed trial / never subscribed) — on the limited free tier. */
    isFreeTier: boolean;
    /** May publish camera + screen-share in calls (audio is always allowed). */
    canPublishVideo: boolean;
    /** Max single-attachment upload size in bytes for the current tier. */
    maxUploadBytes: number;
    /** The interval the current plan bills on. 'month' for an older API / no subscription. */
    planInterval: BillingInterval;
    /** Server says yearly can be chosen (older API: always false, so every yearly surface hides). */
    isYearlyOffered: boolean;
    planPrices: PlanIntervalStatus['plan_prices'];
    /** A scheduled switch (yearly -> monthly at the end of the paid year), or null. */
    pendingInterval: BillingInterval | null;
    pendingIntervalAt: string | null;
    /** Read-only: what switching to `interval` would charge / when. Nothing changes. */
    previewIntervalChange: (interval: BillingInterval) => Promise<{ ok: boolean; preview?: IntervalChangePreview; message?: string }>;
    /**
     * Switch interval. monthly -> yearly charges now (prorated); yearly -> monthly
     * is scheduled for the end of the paid year; asking for the interval you are
     * ALREADY on while a switch is pending undoes it. Refreshes status on success.
     */
    changeInterval: (interval: BillingInterval) => Promise<{ ok: boolean; result?: IntervalChangeResult; message?: string }>;
    refresh: () => Promise<void>;
    extendTrial: () => Promise<{ ok: boolean; message?: string }>;
    /**
     * Show the pro-feature explainer for `reason`, whose upgrade button then
     * opens checkout. Use this instead of openInAppCheckout() at feature gates
     * so the user gets the "here's what Pro is" pitch before any card prompt.
     */
    promptUpgrade: (reason: UpgradeReason, detail?: string) => void;
    /** Open the animated in-app Stripe Payment Element checkout (upgrade path). */
    openInAppCheckout: (plan?: PlanTier) => void;
    /** Read-only: what moving the running subscription between Pro and Ultra would charge. */
    previewPlanChange: (plan: PlanTier) => Promise<{ ok: boolean; preview?: PlanChangePreview; message?: string }>;
    /** Move between Pro and Ultra. `consent` is the renewal consent for the new price, when the API asks for one. */
    changePlan: (plan: PlanTier, consent?: RenewalConsentPayload) => Promise<{ ok: boolean; message?: string }>;
    /**
     * Cancel at period end, or undo a pending cancellation. Refreshes status on
     * success so the pane reflects it immediately — the server writes through
     * from Stripe's response rather than waiting for the webhook, so there is
     * nothing to poll for.
     */
    setCancellation: (cancel: boolean) => Promise<{ ok: boolean; message?: string; settled?: boolean }>;
    /** The card that will be charged next renewal. `null` when none is on file. */
    fetchPaymentMethod: () => Promise<{ ok: boolean; paymentMethod?: PaymentMethodView | null; paypalAvailable?: boolean; message?: string }>;
    /** Past charges, newest first. */
    fetchInvoices: () => Promise<{ ok: boolean; invoices?: InvoiceView[]; message?: string }>;
    /**
     * A purchase just completed and the "you're Pro" celebration should play
     * (Dashboard renders it; utils/proCelebration.ts says exactly when this
     * turns on). It is already recorded as seen by the time it is true, so a
     * reload never replays it.
     */
    proCelebration: boolean;
    celebrationPlan: PlanTier;
    dismissProCelebration: () => void;
    /**
     * Play the Pro welcome NOW, for a Pro grant this device just watched happen
     * that the observed-transition rule cannot see: an accepted GIFT has no
     * Stripe subscription (`has_subscription` false), so `observeProStatus`
     * never treats it as a purchase. The gift card calls this exactly once,
     * after its unwrap animation has finished (owner 2026-11-17).
     */
    celebratePro: (plan?: PlanTier) => void;
}

const SubscriptionContext = createContext<SubscriptionContextValue | undefined>(undefined);

/**
 * The few fields the Dashboard reads (home-interactive 2026-12-18). Every status fetch (start-up, the 5-minute poll,
 * window focus) makes a new `status` object and so a new full value, which re-rendered the whole Dashboard even when
 * nothing it shows changed. This slice changes only when one of its own fields does.
 */
export type SubscriptionBasics = Pick<SubscriptionContextValue, 'isPaid' | 'maxUploadBytes' | 'proCelebration' | 'celebrationPlan' | 'dismissProCelebration'>;
const SubscriptionBasicsContext = createContext<SubscriptionBasics | undefined>(undefined);

export const SubscriptionProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const { isAuthenticated, token, userId } = useAuth();
    const [status, setStatus] = useState<BillingStatus | null>(null);
    /** Non-null when the last status fetch failed — lets the UI show an error
     *  and a retry instead of skeletons forever. */
    const [statusError, setStatusError] = useState<string | null>(null);
    /** Mirrors `status` for pollUntilActive, which needs the freshly-fetched
     *  value inside its own loop rather than the render-time closure. */
    const statusRef = useRef<BillingStatus | null>(null);
    useEffect(() => { statusRef.current = status; }, [status]);
    /** The plan the open checkout sells ('choose' = the two plan boxes); null = closed. */
    const [checkoutPlan, setCheckoutPlan] = useState<PlanTier | 'choose' | null>(null);
    const [upgradePrompt, setUpgradePrompt] = useState<{ reason: UpgradeReason; detail?: string } | null>(null);
    const [proCelebration, setProCelebration] = useState(false);
    /** Which plan the celebration is for: Ultra has its own, bigger one. */
    const [celebrationPlan, setCelebrationPlan] = useState<PlanTier>('pro');
    const dismissProCelebration = useCallback(() => setProCelebration(false), []);
    const celebratePro = useCallback((plan?: PlanTier) => { setCelebrationPlan(plan === 'plus' ? 'plus' : 'pro'); setProCelebration(true); }, []);

    const refresh = useCallback(async () => {
        if (!isAuthenticated || !token) {
            setStatus(null);
            return;
        }
        try {
            const res = await axios.get(`${API_BASE}/billing/status`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            setStatus(res.data);
            setStatusError(null);
        } catch (err) {
            console.warn('[SubscriptionContext] status fetch failed', err);
            // Record it. Previously this only warned, leaving `status` null
            // forever — which renders the whole Subscription pane as skeletons
            // with no error, no retry, and (because the refresh control lives
            // inside that pane) no way for the user to recover.
            setStatusError(t('Could not load your subscription status.'));
            throw err;
        }
    }, [isAuthenticated, token]);

    // Fire-and-forget callers (mount, the 5-minute timer, window focus, the
    // subscription-required event) use refreshQuietly: refresh() RETHROWS so
    // awaiting callers can react, and an unawaited rethrow is an unhandled
    // rejection - exactly what a focus-on-wake into a still-reconnecting network
    // produced (AxiosError: Network Error). The failure is already recorded in
    // statusError above; the next trigger retries.
    const refreshQuietly = useCallback(() => { refresh().catch(() => { /* recorded in statusError */ }); }, [refresh]);

    useEffect(() => { refreshQuietly(); }, [refreshQuietly]);

    // Celebrate a purchase this device OBSERVES: a payment on the website (which
    // is also where the in-app checkout's "open your account page" fallback
    // sends people), trial → paid while the app was closed. The
    // record is per account, so wait for this account's secureLocalStore
    // namespace: read cold right after a sign-in it would look like "no record".
    useEffect(() => {
        if (!status || !userId) return;
        let cancelled = false;
        const observe = () => {
            if (cancelled || !secureLocalStore.isAccountReady(userId)) return;
            // No "browser checkout pending" signal any more: the desktop no longer
            // opens hosted Stripe Checkout, so a free -> paid edge is simply
            // observed (a first-ever status read with no record does not celebrate).
            const celebrate = observeProStatus(secureLocalStore, userId, status, false);
            if (celebrate) { setCelebrationPlan(status.plan_tier === 'plus' ? 'plus' : 'pro'); setProCelebration(true); }
        };
        if (secureLocalStore.isAccountReady(userId)) observe();
        else void secureLocalStore.whenAccountReady().then(observe, () => { /* stays unobserved */ });
        return () => { cancelled = true; };
    }, [status, userId]);

    // Periodic refresh so the trial countdown updates and the read-only flip
    // happens promptly without a reload. Every 5 minutes.
    // Skipped while the window is hidden; caught up when it is shown again.
    useVisibleInterval(() => refreshQuietly(), 5 * 60_000, { enabled: isAuthenticated });

    // The realtime gateway emits `subscription_required` when it rejects a
    // write-like event from a lapsed account — re-fetch so the UI reflects
    // read-only without waiting for the 5-minute poll. A lapsed user typing
    // produces one such event PER keystroke, so throttle to ≤1 fetch/30s.
    useEffect(() => {
        let last = 0;
        const onRequired = () => {
            const now = Date.now();
            if (now - last < 30_000) return;
            last = now;
            refreshQuietly();
        };
        window.addEventListener('cipherline:subscription-required', onRequired);
        return () => window.removeEventListener('cipherline:subscription-required', onRequired);
    }, [refreshQuietly]);

    // Refresh when the window regains focus — the Stripe checkout completes in the
    // external browser, so this is how we notice "they just paid" when they come
    // back to the app (drives the Pro-welcome celebration). Throttled to ≤1/10s.
    useEffect(() => {
        if (!isAuthenticated) return;
        let last = 0;
        const onFocus = () => {
            const now = Date.now();
            if (now - last < 10_000) return;
            last = now;
            refreshQuietly();
        };
        window.addEventListener('focus', onFocus);
        return () => window.removeEventListener('focus', onFocus);
    }, [isAuthenticated, refreshQuietly]);

    const extendTrial = useCallback(async (): Promise<{ ok: boolean; message?: string }> => {
        if (!token) return { ok: false, message: t('not authenticated') };
        try {
            await axios.post(`${API_BASE}/billing/extend-trial`, {}, {
                headers: { Authorization: `Bearer ${token}` },
            });
            await refresh();
            return { ok: true };
        } catch (err: unknown) {
            const message = axios.isAxiosError(err) ? err.response?.data?.message : undefined;
            return { ok: false, message: message || t('Could not extend trial.') };
        }
    }, [token, refresh]);

    /**
     * Open the Stripe billing portal.
     *
     * Returns `{ ok: false, message }` rather than a bare null so callers can
     * TELL THE USER what happened. The previous `catch { return null }` is the
     * whole reason "Manage subscription" looked dead: a comp account has no
     * Stripe customer, the API 400s with a perfectly good explanation, and this
     * threw it on the floor — no toast, no log, no state change.
     */
    /**
     * Surface the API's own message rather than a generic one. The server has
     * the specific, useful wording — "Your subscription is complimentary, there
     * is no billing to manage", "That subscription is no longer active" — and
     * throwing it away is exactly what made the old portal button look dead.
     */
    const apiMessage = (err: unknown, fallback: string): string =>
        (axios.isAxiosError(err) ? err.response?.data?.message : undefined) || fallback;

    const setCancellation = useCallback(async (cancel: boolean): Promise<{ ok: boolean; message?: string; settled?: boolean }> => {
        if (!token) return { ok: false, message: t('You need to be signed in.') };
        try {
            const res = await axios.post(`${API_BASE}/billing/cancellation`, { cancel }, {
                headers: { Authorization: `Bearer ${token}` },
            });
            await refresh();
            // Never trust a 2xx alone: judge the response against the request
            // so the UI cannot announce "cancelled" beside a still-renewing plan.
            return cancellationOutcome(cancel, res.data);
        } catch (err: unknown) {
            console.warn('[SubscriptionContext] cancellation failed', err);
            return {
                ok: false,
                message: apiMessage(err, cancel
                    ? 'Could not cancel your subscription. Please try again.'
                    : 'Could not resume your subscription. Please try again.'),
            };
        }
    }, [token, refresh]);

    const previewIntervalChange = useCallback(async (interval: BillingInterval) => {
        if (!token) return { ok: false, message: t('You need to be signed in.') };
        try {
            const res = await axios.post<IntervalChangePreview>(`${API_BASE}/billing/interval-preview`, { interval }, {
                headers: { Authorization: `Bearer ${token}` },
            });
            return { ok: true, preview: res.data };
        } catch (err: unknown) {
            return { ok: false, message: apiErrorMessage(err, t('Could not work out that change. Please try again.')) };
        }
    }, [token]);

    const changeInterval = useCallback(async (interval: BillingInterval) => {
        if (!token) return { ok: false, message: t('You need to be signed in.') };
        try {
            const res = await axios.post<IntervalChangeResult>(`${API_BASE}/billing/interval`, { interval }, {
                headers: { Authorization: `Bearer ${token}` },
            });
            // Best effort: the server already applied it, so a failed re-read must not read as a failed switch.
            await refresh().catch(() => { /* statusError is recorded */ });
            return { ok: true, result: res.data };
        } catch (err: unknown) {
            console.warn('[SubscriptionContext] interval change failed', err);
            return { ok: false, message: apiErrorMessage(err, t('Could not change your billing interval. Please try again.')) };
        }
    }, [token, refresh]);

    const fetchPaymentMethod = useCallback(async () => {
        if (!token) return { ok: false, message: t('You need to be signed in.') };
        try {
            const res = await axios.get(`${API_BASE}/billing/payment-method`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            return { ok: true, paymentMethod: (res.data?.payment_method ?? null) as PaymentMethodView | null, paypalAvailable: res.data?.paypal_available === true };
        } catch (err: unknown) {
            return { ok: false, message: apiMessage(err, t('Could not load your payment method.')) };
        }
    }, [token]);

    const fetchInvoices = useCallback(async () => {
        if (!token) return { ok: false, message: t('You need to be signed in.') };
        try {
            const res = await axios.get(`${API_BASE}/billing/invoices`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            return { ok: true, invoices: (res.data?.invoices ?? []) as InvoiceView[] };
        } catch (err: unknown) {
            return { ok: false, message: apiMessage(err, t('Could not load your payment history.')) };
        }
    }, [token]);

    /**
     * Poll until the webhook has actually activated the subscription.
     *
     * Activation is entirely webhook-driven server-side (createSubscriptionIntent
     * deliberately writes no status), so the single refresh() fired ~2s after
     * confirmPayment races invoice.payment_succeeded. When it lost, the user
     * had paid and the app still said free tier — and none of the other refresh
     * triggers could rescue it: the focus listener can't fire because the
     * payment happened IN-APP so the window never lost focus, and the
     * subscription-required event only fires on rejection. The fallback was the
     * 5-minute poll.
     */
    const pollUntilActive = useCallback(async () => {
        const deadline = Date.now() + 60_000;
        while (Date.now() < deadline) {
            try {
                await refresh();
                if (statusRef.current?.effective_status === 'active') return true;
            } catch { /* transient — keep trying until the deadline */ }
            await new Promise(r => setTimeout(r, 2000));
        }
        return false;
    }, [refresh]);

    // Anything but a plan name (nothing, or a click event) lets the buyer pick.
    const openInAppCheckout = useCallback((plan?: PlanTier) => setCheckoutPlan(plan === 'plus' || plan === 'pro' ? plan : 'choose'), []);

    const previewPlanChange = useCallback(async (plan: PlanTier) => {
        if (!token) return { ok: false, message: t('You need to be signed in.') };
        try {
            const res = await axios.post<PlanChangePreview>(`${API_BASE}/billing/plan-preview`, { plan }, {
                headers: { Authorization: `Bearer ${token}` },
            });
            return { ok: true, preview: res.data };
        } catch (err: unknown) {
            return { ok: false, message: apiErrorMessage(err, t('Could not work out that change. Please try again.')) };
        }
    }, [token]);

    const changePlan = useCallback(async (plan: PlanTier, consent?: RenewalConsentPayload) => {
        if (!token) return { ok: false, message: t('You need to be signed in.') };
        try {
            await axios.post(`${API_BASE}/billing/plan`, { plan, platform: 'desktop', ...(consent ? { consent } : {}) }, {
                headers: { Authorization: `Bearer ${token}` },
            });
            // The server already applied it, so a failed re-read must not read as a failed switch.
            // A real move up only: "Keep Ultra" (cancelling a booked move down) is not a purchase.
            if (plan === 'plus' && status?.plan_tier !== 'plus') {
                if (userId) recordProPurchase(secureLocalStore, userId, 'plus');
                setCelebrationPlan('plus');
                setProCelebration(true);
            }
            await refresh().catch(() => { /* statusError is recorded */ });
            return { ok: true };
        } catch (err: unknown) {
            console.warn('[SubscriptionContext] plan change failed', err);
            return { ok: false, message: apiErrorMessage(err, t('That didn’t work. Please try again.')) };
        }
    }, [token, userId, refresh, status?.plan_tier]);

    // Calls read the plan's media limits from here (screen share FPS and bitrate, microphone quality, stereo).
    useEffect(() => { setPlanMedia(status?.media); }, [status?.media]);
    const promptUpgrade = useCallback((reason: UpgradeReason, detail?: string) => setUpgradePrompt({ reason, detail }), []);

    // Tier derivation. Until status loads we treat the account as free tier so
    // premium affordances stay gated (they flip on once a paid status arrives);
    // messaging/audio are never gated either way.
    const isPaid = !!status && status.effective_status === 'active';
    const isFreeTier = !isPaid;
    const canPublishVideo = isPaid;
    const maxUploadBytes = isPaid ? MAX_ATTACHMENT_BYTES : FREE_TIER_MAX_UPLOAD_BYTES;
    // Interval (yearly plans). Every field is optional on the wire: an older API
    // sends none, which reads as monthly-only with yearly hidden.
    const planInterval: BillingInterval = status?.plan_interval === 'year' ? 'year' : 'month';
    const isYearlyOffered = yearlyOffered(status);
    const planPrices = status?.plan_prices;
    const pendingInterval = status?.pending_interval ?? null;
    const pendingIntervalAt = status?.pending_interval_at ?? null;

    const value = useMemo(
        () => ({ status, statusError, isPaid, isFreeTier, canPublishVideo, maxUploadBytes, planInterval, isYearlyOffered, planPrices, pendingInterval, pendingIntervalAt, previewIntervalChange, changeInterval, refresh, extendTrial, promptUpgrade, openInAppCheckout, previewPlanChange, changePlan, setCancellation, fetchPaymentMethod, fetchInvoices, proCelebration, celebrationPlan, dismissProCelebration, celebratePro }),
        [status, statusError, isPaid, isFreeTier, canPublishVideo, maxUploadBytes, planInterval, isYearlyOffered, planPrices, pendingInterval, pendingIntervalAt, previewIntervalChange, changeInterval, refresh, extendTrial, promptUpgrade, openInAppCheckout, previewPlanChange, changePlan, setCancellation, fetchPaymentMethod, fetchInvoices, proCelebration, dismissProCelebration, celebrationPlan, celebratePro],
    );

    const basics = useMemo<SubscriptionBasics>(
        () => ({ isPaid, maxUploadBytes, proCelebration, celebrationPlan, dismissProCelebration }),
        [isPaid, maxUploadBytes, proCelebration, celebrationPlan, dismissProCelebration],
    );

    return (
        <SubscriptionContext.Provider value={value}>
            <SubscriptionBasicsContext.Provider value={basics}>{children}</SubscriptionBasicsContext.Provider>
            {/* Pro-feature explainer — shown first at every gate; its upgrade
                button opens the checkout below (handleUpgrade closes this,
                then calls openInAppCheckout, so the two never stack). */}
            <UpgradePromptModal
                open={!!upgradePrompt}
                reason={upgradePrompt?.reason ?? 'video'}
                detail={upgradePrompt?.detail}
                onClose={() => setUpgradePrompt(null)}
            />
            {checkoutPlan && (
                <InAppCheckout
                    context="upgrade"
                    plan={checkoutPlan === 'choose' ? undefined : checkoutPlan}
                    onSuccess={(bought) => {
                        // InAppCheckout reports success only once the SERVER says
                        // the subscription is active (POST /billing/activate or
                        // its status poll), so this is a confirmed purchase:
                        // record it and celebrate now. Recording first means the
                        // status refresh below sees 'pro' → 'pro' and cannot
                        // start a second celebration. The celebration layer sits
                        // above this modal (z 2200 > 2100), so the checkout stays
                        // mounted underneath until the veil has faded in fully
                        // and only then unmounts: no flash of the app between
                        // the two.
                        if (userId) recordProPurchase(secureLocalStore, userId, bought);
                        setCelebrationPlan(bought);
                        setProCelebration(true);
                        setTimeout(() => setCheckoutPlan(null), CHECKOUT_HANDOFF_MS);
                        // Bring the shared status (isPaid etc.) up to date. Poll
                        // rather than fetch once: one fetch can lose the race
                        // with the webhook.
                        void pollUntilActive();
                    }}
                    onClose={() => setCheckoutPlan(null)}
                />
            )}
        </SubscriptionContext.Provider>
    );
};

// eslint-disable-next-line react-refresh/only-export-components -- co-located helper export; splitting the file would only affect dev Fast Refresh, not runtime behaviour
export const useSubscription = (): SubscriptionContextValue => {
    const ctx = useContext(SubscriptionContext);
    if (!ctx) throw new Error('useSubscription must be used within a SubscriptionProvider');
    return ctx;
};

/** isPaid / maxUploadBytes / the Pro celebration only: re-renders when one of those changes, not on every status fetch. */
// eslint-disable-next-line react-refresh/only-export-components -- co-located hook, like useSubscription
export const useSubscriptionBasics = (): SubscriptionBasics => {
    const ctx = useContext(SubscriptionBasicsContext);
    if (!ctx) throw new Error('useSubscriptionBasics must be used within a SubscriptionProvider');
    return ctx;
};
