/**
 * Buy boosts without leaving the app: how many, the terms, and Stripe's card form (the same one Pro uses). Someone who
 * already buys boosts changes the number on their saved card, or cancels. Nothing is charged before one button has
 * named the amount, tax included. With a method already saved, a first purchase starts
 * with the two buttons (SavedOrOther); the full list opens from the second. The API decides every rule and price.
 */
import { ClCheck } from '../../cl/ClCheck';
import { PayOptions } from '../../billing/PayOptions';
import { SavedOrOther } from '../../billing/SavedOrOther';
import { PayPalAppButton, canPayPalInApp } from '../../billing/PayPalAppButton';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { loadStripe } from '@stripe/stripe-js/pure';
import type { Stripe, StripeElementsOptions } from '@stripe/stripe-js';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { Minus, Plus, Rocket } from 'lucide-react';
import {
    apiErrorMessage, boostDisclosure, boostPriceIncludesTax, boostWithdrawalDisclosure, prepareOneStepSubscription,
    BOOST_DISCLOSURE_VERSION, BOOST_MAX_PER_ACCOUNT, BOOST_MIN_PURCHASE, BOOST_PRICE_CURRENCY, BOOST_PRICE_MINOR,
    boostEachMinor, boostSavingsMinor, boostTotalMinor, formatMoney,
    WITHDRAWAL_CONSENT_REQUIRED_CODE, WITHDRAWAL_CONSENT_STALE_CODE,
    type BoostQuote, type BoostSavedMethod, type MyBoosts, type SubscribeResult,
} from '@cipherline/shared';
import { ClButton, ClModal } from '../../cl';
import { DialogHeader, DialogBody, DialogFooter, DialogText, DialogError } from '../../dialog/DialogFrame';
import { API_BASE } from '../../../constants';
import { SERVER_BOOSTS_WINDOW_EVENT } from '../../../hooks/useServerBoosts';
import { openExternalLink } from '../../../utils/openExternalLink';
import { STRIPE_FONTS } from '../../billing/stripeAppearance';
import { stripeAppearanceFor } from '../../billing/stripeThemeAppearance';
import { desktopPaymentMethodTypes, DESKTOP_PAYMENT_ELEMENT_OPTIONS, PAY_METHODS_HEADERS, PAY_RETURN_URL } from '../../billing/checkoutPaymentMethods';
import { confirmPaymentInApp } from '../../billing/confirmInApp';
import { getTheme } from '../../../theme/engine';
import { t } from '../../../i18n';
import { BoostCelebration } from './BoostCelebration';
import { boostEndDay } from './MyBoostsHere';
import './boost-badge.css';

const POLL_MS = 2_000;
const POLL_TRIES = 20;

interface Loaded {
    mine: MyBoosts;
    canBuy: boolean;
    paypal: boolean;
    saved: BoostSavedMethod | null;
    /** Tax is added on top of the listed price. */
    tax: boolean;
    /** `null` = every method; missing (older API) = card + Link. */
    methods?: string[] | null;
    stripe: Stripe | null;
    currency: string;
}

/** An API without `prices=local` sells in USD only and refuses the field. */
const inCurrency = (currency: string) => (currency === BOOST_PRICE_CURRENCY ? {} : { currency });
const boosts = (count: number) => t('{count, plural, one {# boost} other {# boosts}}', { count });

/** `cancelSome` opens it at "how many do you want to cancel?". */
export const BuyBoostsDialog: React.FC<{ token: string; onClose: () => void; onBought?: () => void; cancelSome?: boolean }> = ({ token, onClose, onBought, cancelSome }) => {
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [failed, setFailed] = useState(false);
    /** Picked by the buyer; null = the usual start. */
    const [count, setCount] = useState<number | null>(null);
    /** Bumped to read the account again (after a cancel or a change). */
    const [round, setRound] = useState(0);
    /** The buyer chose not to use the saved payment method. */
    const [another, setAnother] = useState(false);
    /** Why the saved method was dropped, shown over the full list. */
    const [refused, setRefused] = useState<string | null>(null);
    /** A charge is in flight: a stray Escape must not close the form under it. */
    const busy = useRef(false);
    const headers = { Authorization: `Bearer ${token}` };

    useEffect(() => {
        let gone = false;
        (async () => {
            try {
                const auth = { headers: { Authorization: `Bearer ${token}` } };
                const [info, mine] = await Promise.all([
                    axios.get<{ can_buy: boolean; price?: { currency: string }; publishable_key?: string | null; paypal?: boolean; tax?: boolean; saved_method?: BoostSavedMethod | null; payment_method_types?: string[] | null }>(`${API_BASE}/billing/boosts`, { params: { prices: 'local' }, headers: { ...auth.headers, ...PAY_METHODS_HEADERS } }),
                    axios.get<MyBoosts>(`${API_BASE}/boosts/me`, auth),
                ]);
                const running = mine.data.subscription?.status === 'active' || mine.data.subscription?.status === 'past_due';
                // Stripe.js is only fetched when a card form will actually show.
                const stripe = !running && info.data.can_buy && info.data.publishable_key
                    ? await loadStripe(info.data.publishable_key) : null;
                if (!gone) setLoaded({ mine: mine.data, canBuy: info.data.can_buy && (running || !!stripe), paypal: info.data.paypal === true, saved: info.data.saved_method ?? null, tax: info.data.tax === true, methods: info.data.payment_method_types, stripe, currency: mine.data.subscription?.currency ?? info.data.price?.currency ?? BOOST_PRICE_CURRENCY });
            } catch {
                if (!gone) setFailed(true);
            }
        })();
        return () => { gone = true; };
    }, [token, round]);
    const reload = useCallback(() => { setRound(n => n + 1); onBought?.(); }, [onBought]);

    const requestClose = useCallback(() => { if (!busy.current) onClose(); }, [onClose]);
    const setBusy = useCallback((b: boolean) => { busy.current = b; }, []);

    const sub = loaded?.mine.subscription;
    const running = sub && (sub.status === 'active' || sub.status === 'past_due') ? sub : null;
    // The number on the stepper is always how many are paid for afterwards; a subscriber starts at one more.
    const max = BOOST_MAX_PER_ACCOUNT;
    const picked = count ?? (running ? Math.min(max, running.quantity + 1) : BOOST_MIN_PURCHASE);
    const min = BOOST_MIN_PURCHASE;
    const saved = boostSavingsMinor(picked);
    const gifted = loaded?.mine.gifted ?? 0;
    const currency = loaded?.currency ?? BOOST_PRICE_CURRENCY;
    const money = (minor: number) => formatMoney(minor, currency);

    const stepper = (
        <>
        <div className="boost-buy-row">
            <span>{running ? t('Boosts you pay for') : t('Boosts')}</span>
            <span className="boost-buy-step">
                <ClButton variant="ghost" size="sm" ariaLabel={t('One fewer')} disabled={picked <= min} onClick={() => setCount(Math.max(min, picked - 1))}><Minus size={14} /></ClButton>
                <output aria-live="polite">{picked}</output>
                <ClButton variant="ghost" size="sm" ariaLabel={t('One more')} disabled={picked >= max} onClick={() => setCount(Math.min(max, picked + 1))}><Plus size={14} /></ClButton>
            </span>
        </div>
        <div className="boost-buy-row" data-testid="boost-price">
            <span><strong>{t('{price} a month', { price: money(boostTotalMinor(picked)) })}</strong>
                {running ? ` ${t('for {boosts}', { boosts: boosts(picked) })}` : ''}</span>
            {saved > 0 && (
                <span className="boost-buy-save">{t('{each} each. You save {saved}', { each: money(boostEachMinor(picked)), saved: money(saved) })}</span>
            )}
        </div>
        </>
    );

    const shared = { token, headers, count: picked, currency, stepper, onClose: requestClose, setBusy, onBought };
    const options: StripeElementsOptions = {
        mode: 'subscription',
        amount: boostTotalMinor(picked),
        currency,
        ...desktopPaymentMethodTypes(loaded?.methods),
        appearance: stripeAppearanceFor(getTheme()),
        fonts: STRIPE_FONTS,
    };

    return (
        <ClModal open onClose={requestClose} closeOnOverlay={false} cardClassName="dlg-card dlg-card--confirm" label={t('Get boosts')}>
            <DialogHeader
                icon={<Rocket size={18} strokeWidth={2.2} />}
                title={running ? t('Your boosts') : t('Get boosts')}
                subtitle={loaded ? t('{price} a month each, less when you buy more', { price: money(BOOST_PRICE_MINOR) }) : undefined}
            />
            {gifted > 0 && (
                <p className="boost-buy-given" data-testid="boost-given">{t('{count, plural, one {# boost was given to you. It costs nothing, and anything you buy is added on top.} other {# boosts were given to you. They cost nothing, and anything you buy is added on top.}}', { count: gifted })}</p>
            )}
            {loaded?.canBuy && !running && loaded.saved && !another ? (
                <SavedPurchase {...shared} saved={loaded.saved} onAnother={why => { setRefused(why ?? null); setAnother(true); }} />
            ) : loaded?.canBuy && !running && loaded.stripe ? (
                <Elements stripe={loaded.stripe} options={options}>
                    <NewPurchase {...shared} had={loaded.mine.paid} paypal={loaded.paypal} tax={loaded.tax} refused={refused} />
                </Elements>
            ) : loaded?.canBuy && running ? (
                <ChangeCount {...shared} sub={running} onChanged={reload} setCount={setCount} cancelSome={!!cancelSome} free={gifted + (loaded.mine.pro_free ?? 0)} />
            ) : (
                <>
                    <DialogBody>
                        <DialogText>
                            {failed ? t('Could not load. Check your connection and try again.')
                                : !loaded ? t('Loading…') : t('Boosts cannot be bought in the app right now.')}
                        </DialogText>
                    </DialogBody>
                    <DialogFooter>
                        <ClButton variant="ghost" size="sm" onClick={onClose}>{t('Close')}</ClButton>
                    </DialogFooter>
                </>
            )}
        </ClModal>
    );
};

interface FormProps {
    token: string;
    headers: { Authorization: string };
    count: number;
    currency: string;
    stepper: React.ReactNode;
    onClose: () => void;
    setBusy: (busy: boolean) => void;
    onBought?: () => void;
}

/** The terms for `total` boosts a month, with the EEA/UK box when the server asks for it. */
function useConsent(total: number, currency: string) {
    const [accepted, setAccepted] = useState(false);
    const [withdrawalShown, setWithdrawalShown] = useState(false);
    const [withdrawal, setWithdrawal] = useState(false);
    // A consent is to one number: changing it asks again.
    useEffect(() => { setAccepted(false); }, [total]);
    const words = withdrawalShown ? boostWithdrawalDisclosure() : null;
    return {
        ok: accepted && (!withdrawalShown || withdrawal),
        body: {
            accepted, disclosure_version: BOOST_DISCLOSURE_VERSION,
            ...(words && withdrawal ? { withdrawal: { accepted: true, disclosure_version: words.version } } : {}),
        },
        /** True when the refusal asked for the box, which is now shown. */
        askedFor(code: string | null | undefined) {
            if (code !== WITHDRAWAL_CONSENT_REQUIRED_CODE && code !== WITHDRAWAL_CONSENT_STALE_CODE) return false;
            setWithdrawalShown(true);
            setWithdrawal(false);
            return true;
        },
        fields: (locked: boolean) => (
            <>
                {/* The price and "until you cancel" stay on screen; the full wording opens. */}
                <details className="boost-buy-fold">
                    <summary>{t('{price} a month until you cancel.', { price: formatMoney(boostTotalMinor(total), currency) })} <span>{t('Terms')}</span></summary>
                    <p className="boost-buy-terms">{boostDisclosure(total, currency)}</p>
                </details>
                <label className="boost-buy-check">
                    <ClCheck data-testid="boost-consent" checked={accepted} disabled={locked} onChange={e => setAccepted(e.target.checked)} />
                    <span>{t('I agree to these terms.')}</span>
                </label>
                {words && (
                    <>
                        <p className="boost-buy-terms"><strong>{words.heading}.</strong> {words.body}</p>
                        <label className="boost-buy-check">
                            <ClCheck checked={withdrawal} disabled={locked} onChange={e => setWithdrawal(e.target.checked)} />
                            <span>{words.consentLabel}</span>
                        </label>
                    </>
                )}
            </>
        ),
    };
}

/** What the server says `quantity` boosts cost, tax included: the one confirm button names it. */
function useQuote(headers: { Authorization: string }, quantity: number, currency: string, wanted: boolean, paidNow: number) {
    const [quote, setQuote] = useState<BoostQuote | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [round, setRound] = useState(0);
    const auth = headers.Authorization;
    useEffect(() => {
        setQuote(null); setError(null);
        if (!wanted) return;
        let gone = false;
        (async () => {
            try {
                const res = await axios.post<BoostQuote>(`${API_BASE}/billing/boosts/quote`, { quantity, ...inCurrency(currency) }, { headers: { Authorization: auth } });
                if (!gone) setQuote(res.data);
            } catch (e) {
                if (!gone) setError(apiErrorMessage(e, t('That did not work. Try again.')));
            }
        })();
        return () => { gone = true; };
    }, [auth, quantity, currency, wanted, paidNow, round]);
    return { quote: quote?.quantity === quantity ? quote : null, setQuote, error, retry: () => setRound(n => n + 1) };
}

/** The refusal that carries the figure to agree to: nothing was charged. */
const changedTotal = (e: unknown) => {
    const data = (e as { response?: { data?: { code?: string; amount_total?: number; amount_tax?: number; proration_date?: number } } })?.response?.data;
    return data?.code === 'boost_total_confirm' && typeof data.amount_total === 'number'
        ? { total: data.amount_total, tax: data.amount_tax ?? 0, proration_date: data.proration_date } : null;
};

/** The dialog body scrolls, so what a press answers is brought into view when it appears. */
const Shown: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div ref={intoView}>{children}</div>
);
const intoView = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'nearest' });

const Done: React.FC<{ late?: boolean; count: number; onClose: () => void }> = ({ late, count, onClose }) => (
    <>
        {!late && <Celebrate count={count} />}
        <DialogBody>
            <DialogText>
                {late ? t('Payment received. Your boosts will show up in a moment.')
                    : t('Your boosts are ready. Add them to a server from its menu or its boost bar.')}
            </DialogText>
        </DialogBody>
        <DialogFooter><ClButton size="sm" onClick={onClose}>{t('Done')}</ClButton></DialogFooter>
    </>
);

/** The purchase moment, over the dialog's own "ready" note. */
const Celebrate: React.FC<{ count: number }> = ({ count }) => {
    const [shown, setShown] = useState(true);
    return shown ? <BoostCelebration moment={{ kind: 'bought', count }} onClose={() => setShown(false)} /> : null;
};

const announce = () => window.dispatchEvent(new CustomEvent(SERVER_BOOSTS_WINDOW_EVENT, { detail: {} }));

/** A first purchase on the payment method already saved for Pro/Ultra: nothing to type again. */
const SavedPurchase: React.FC<FormProps & { saved: BoostSavedMethod; onAnother: (why?: string) => void }> = ({ headers, count, currency, stepper, onClose, setBusy, onBought, saved, onAnother }) => {
    const consent = useConsent(count, currency);
    const [working, setWorking] = useState(false);
    const [done, setDone] = useState<'paid' | 'pending' | null>(null);
    const [error, setError] = useState<string | null>(null);
    const { quote, setQuote, error: quoteError, retry } = useQuote(headers, count, currency, true, 0);

    const buy = async () => {
        if (!consent.ok || !quote || working) return;
        setWorking(true); setBusy(true); setError(null);
        try {
            const res = await axios.post<{ status: 'paid' | 'pending' }>(`${API_BASE}/billing/boosts/subscribe-saved`, { quantity: count, ...inCurrency(currency), ...consent.body, expected_total_minor: quote.due_now_minor }, { headers });
            announce();
            onBought?.();
            setDone(res.data.status);
        } catch (e) {
            const code = (e as { response?: { data?: { code?: string } } })?.response?.data?.code;
            const message = apiErrorMessage(e, t('That did not work. Try again.'));
            const changed = changedTotal(e);
            if (changed) {
                setQuote({ ...quote, due_now_minor: changed.total, monthly_minor: changed.total, due_now_tax_minor: changed.tax, monthly_tax_minor: changed.tax });
                setError(t('The price changed. Nothing was charged. Check the amount on the button and press it again.'));
                return;
            }
            if (code === 'SAVED_METHOD_UNUSABLE') { onAnother(message); return; }
            consent.askedFor(code);
            setError(message);
        } finally {
            setBusy(false); setWorking(false);
        }
    };

    if (done) return <Done late={done === 'pending'} count={count} onClose={onClose} />;
    return (
        <>
            <DialogBody>
                <div className="flex flex-col gap-3">
                    <fieldset disabled={working} className="m-0 p-0 border-0">{stepper}</fieldset>
                    {consent.fields(working)}
                    {error && <Shown><DialogError>{error}</DialogError></Shown>}
                    {quoteError && <Shown><DialogError>{quoteError}</DialogError><ClButton variant="ghost" size="sm" onClick={retry}>{t('Try again')}</ClButton></Shown>}
                    {quote && quote.monthly_tax_minor > 0 && (
                        <p className="m-0 text-sm" data-testid="boost-total">{boostPriceIncludesTax(quote.currency) ? t('Tax included.') : t('{price} plus {tax} tax.', { price: formatMoney(quote.monthly_minor - quote.monthly_tax_minor, quote.currency), tax: formatMoney(quote.monthly_tax_minor, quote.currency) })}</p>
                    )}
                    <SavedOrOther
                        saved={saved}
                        label={quote ? t('Pay {price} per month', { price: formatMoney(quote.due_now_minor, quote.currency) }) : t('Working out the price')}
                        busy={working || (!quote && !quoteError)}
                        disabled={!quote}
                        blocked={consent.ok ? null : t('Tick the box above first.')}
                        onPay={() => void buy()}
                        onOther={() => onAnother()}
                    />
                </div>
            </DialogBody>
            <DialogFooter>
                <ClButton variant="ghost" size="sm" disabled={working} onClick={onClose}>{t('Cancel')}</ClButton>
            </DialogFooter>
        </>
    );
};

/** A first purchase: card form, then the tax-inclusive total if it differs, then the charge. */
const NewPurchase: React.FC<FormProps & { had: number; paypal: boolean; tax: boolean; refused: string | null }> = ({ token, headers, count, currency, stepper, onClose, setBusy, onBought, had, paypal, tax, refused }) => {
    const stripe = useStripe();
    const elements = useElements();
    const consent = useConsent(count, currency);
    const [phase, setPhase] = useState<'form' | 'working' | 'confirm' | 'done' | 'late'>('form');
    const [quote, setQuote] = useState<SubscribeResult | null>(null);
    /** Bumped on a press with the box unticked, so the reason scrolls into view every time. */
    const [nudged, setNudged] = useState(0);
    const [error, setError] = useState<string | null>(refused);
    const alive = useRef(true);
    useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
    useEffect(() => { elements?.update({ amount: boostTotalMinor(count) }); }, [elements, count]);

    /** The API re-reads Stripe on GET /billing/boosts, so this needs no webhook to have landed. */
    const waitForBoosts = async () => {
        for (let i = 0; i < POLL_TRIES && alive.current; i++) {
            try {
                await axios.get(`${API_BASE}/billing/boosts`, { headers });
                const mine = (await axios.get<MyBoosts>(`${API_BASE}/boosts/me`, { headers })).data;
                if (mine.paid >= count && (mine.paid !== had || had === 0)) return true;
            } catch { /* transient: ask again */ }
            await new Promise(r => setTimeout(r, POLL_MS));
        }
        return false;
    };

    const charge = async (q: SubscribeResult) => {
        if (!stripe || !elements) return;
        setPhase('working'); setBusy(true); setError(null);
        const res = await confirmPaymentInApp(stripe, q.client_secret, () => stripe.confirmPayment({
            elements, clientSecret: q.client_secret, redirect: 'if_required', confirmParams: { return_url: PAY_RETURN_URL },
        }), t('Payment did not complete. Please try again.'));
        if (res.error || !['succeeded', 'processing'].includes(res.paymentIntent?.status ?? '')) {
            setBusy(false); setPhase('form'); setQuote(null);
            setError(res.error?.message || t('Payment did not complete. Please try again.'));
            return;
        }
        await finish();
    };

    const finish = async () => {
        setPhase('working'); setBusy(true);
        const seen = await waitForBoosts();
        setBusy(false);
        announce();
        onBought?.();
        if (alive.current) setPhase(seen ? 'done' : 'late');
    };

    const pay = async () => {
        if (!stripe || !elements || !consent.ok || phase === 'working') return;
        setPhase('working'); setBusy(true); setError(null);
        const out = await prepareOneStepSubscription({
            submit: () => elements.submit(),
            createToken: () => stripe.createConfirmationToken({ elements }),
            subscribe: async id => (await axios.post<SubscribeResult>(
                `${API_BASE}/billing/boosts/subscribe`,
                { confirmation_token_id: id, quantity: count, ...inCurrency(currency), ...consent.body },
                { headers: { ...headers, ...PAY_METHODS_HEADERS } },
            )).data,
        }, { amount: boostTotalMinor(count), currency });
        if (out.kind === 'error') {
            setBusy(false); setPhase('form');
            consent.askedFor(out.code);
            setError(out.message);
            return;
        }
        if (out.needsConfirm || tax) { setBusy(false); setQuote(out.result); setPhase('confirm'); return; }
        await charge(out.result);
    };

    if (phase === 'done' || phase === 'late') return <Done late={phase === 'late'} count={count} onClose={onClose} />;
    const locked = phase !== 'form';
    return (
        <>
            <DialogBody>
                <div className="flex flex-col gap-3">
                    <fieldset disabled={locked} className="m-0 p-0 border-0">{stepper}</fieldset>
                    <PayOptions
                        cardOnly={phase !== 'form'}
                        paypal={!paypal || !canPayPalInApp() ? undefined : (
                            <PayPalAppButton
                                token={token} api={`${API_BASE}/billing/boosts/paypal`} mode="subscribe"
                                onBlocked={consent.ok ? undefined : () => { setError(t('Tick the box below first, then click PayPal again.')); setNudged(n => n + 1); }}
                                quoteMinor={boostTotalMinor(count)}
                                formatTotal={formatMoney}
                                request={() => ({ quantity: count, ...inCurrency(currency), ...consent.body })}
                                onBusyChange={setBusy}
                                onWithdrawalRequired={() => consent.askedFor(WITHDRAWAL_CONSENT_REQUIRED_CODE)}
                                onDone={() => void finish()}
                            />
                        )}
                    >
                        <PaymentElement options={DESKTOP_PAYMENT_ELEMENT_OPTIONS} />
                    </PayOptions>
                    {consent.fields(locked)}
                    {phase === 'confirm' && quote && (
                        <Shown><DialogText>{t('With tax this is {total} per month. Nothing has been charged yet.', { total: formatMoney(quote.amount_total, quote.currency) })}</DialogText></Shown>
                    )}
                    {error && <Shown key={nudged}><DialogError>{error}</DialogError></Shown>}
                </div>
            </DialogBody>
            <DialogFooter>
                <ClButton variant="ghost" size="sm" disabled={phase === 'working'} onClick={onClose}>{t('Cancel')}</ClButton>
                {/* Live even with something missing: a press says what (the box), or Stripe marks the card fields. */}
                <ClButton size="sm" loading={phase === 'working'} disabled={phase === 'working'}
                    onClick={() => {
                        if (!consent.ok) { setError(t('Tick the box above first.')); setNudged(n => n + 1); return; }
                        void (phase === 'confirm' && quote ? charge(quote) : pay());
                    }}>
                    {phase === 'confirm' && quote
                        ? t('Pay {price} per month', { price: formatMoney(quote.amount_total, quote.currency) })
                        : tax ? t('Continue') : t('Pay {price} per month', { price: formatMoney(boostTotalMinor(count), currency) })}
                </ClButton>
            </DialogFooter>
        </>
    );
};

/** Someone who already buys boosts: a different number of them on the card they used before, or none. */
const ChangeCount: React.FC<FormProps & {
    sub: NonNullable<MyBoosts['subscription']>; onChanged: () => void; setCount: (n: number | null) => void; cancelSome: boolean; free: number;
}> = ({ headers, count, currency, stepper, onClose, setBusy, onBought, onChanged, sub, setCount, cancelSome, free }) => {
    const paid = sub.quantity;
    const added = count - paid;
    const ending = sub.cancel_at_period_end;
    const cancelMost = paid - BOOST_MIN_PURCHASE;
    /** Counting boosts to cancel instead of boosts to keep. */
    const [cancelling, setCancelling] = useState(cancelSome && !ending && cancelMost > 0);
    const picking = cancelling && added < 0;
    const consent = useConsent(count, currency);
    const [working, setWorking] = useState<'buy' | 'portal' | 'cancel' | null>(null);
    const [done, setDone] = useState<number | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [note, setNote] = useState<string | null>(null);
    const startCancelling = () => { setError(null); setNote(null); setCount(paid - Math.min(2, cancelMost)); setCancelling(true); };
    // Opened at "Cancel some": start counting once, on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect
    useEffect(() => { if (cancelling) startCancelling(); }, []);
    const [nudged, setNudged] = useState(0);
    const { quote, setQuote, error: quoteError, retry } = useQuote(headers, count, currency, added !== 0 && !(added > 0 && ending), paid);

    const change = async () => {
        if (!quote || working) return;
        setWorking('buy'); setBusy(true); setError(null); setNote(null);
        try {
            await axios.put(`${API_BASE}/billing/boosts/quantity`, {
                quantity: count, ...consent.body,
                ...(added > 0 ? { expected_total_minor: quote.due_now_minor, proration_date: quote.proration_date } : {}),
            }, { headers });
            announce();
            if (added > 0) { onBought?.(); setDone(added); return; }
            if (picking) { setCancelling(false); setNote(t('Canceled {boosts}. You now pay for {left}. The unused part is credited on your next bill.', { boosts: boosts(-added), left: boosts(count) })); }
            else setNote(t('You now pay for {boosts}. The unused part is credited on your next bill.', { boosts: boosts(count) }));
            onChanged();
        } catch (e) {
            const changed = changedTotal(e);
            if (changed) {
                setQuote({ ...quote, due_now_minor: changed.total, due_now_tax_minor: changed.tax, proration_date: changed.proration_date });
                setError(t('The price changed. Nothing was charged. Check the amount on the button and press it again.'));
                return;
            }
            consent.askedFor((e as { response?: { data?: { code?: string } } })?.response?.data?.code);
            setError(apiErrorMessage(e, t('That did not work. Try again.')));
        } finally {
            setBusy(false); setWorking(null);
        }
    };
    const setCancel = async (cancel: boolean) => {
        setWorking('cancel'); setBusy(true); setError(null); setNote(null);
        try {
            await axios.post(cancel ? `${API_BASE}/billing/boosts/cancel` : `${API_BASE}/billing/boosts/resume`, {}, { headers });
            announce();
            setNote(cancel ? t('Canceled. You will not be charged again.') : t('Your boosts will keep renewing.'));
            onChanged();
        } catch (e) {
            setError(apiErrorMessage(e, t('That did not work. Try again.')));
        } finally {
            setBusy(false); setWorking(null);
        }
    };
    const portal = async () => {
        setWorking('portal'); setError(null);
        try {
            const res = await axios.post<{ url: string }>(`${API_BASE}/billing/boosts/portal`, {}, { headers });
            openExternalLink(res.data.url, { source: 'app' });
        } catch (e) {
            setError(apiErrorMessage(e, t('That did not work. Try again.')));
        } finally {
            setWorking(null);
        }
    };

    if (done) return <Done count={done} onClose={onClose} />;
    const until = sub.current_period_end ? boostEndDay(sub.current_period_end) : null;
    return (
        <>
            <DialogBody>
                <div className="flex flex-col gap-3">
                    <div data-testid="boost-subscription" className="flex flex-col gap-2 items-start">
                        <DialogText>
                            {!ending ? t('You pay for {boosts} now.', { boosts: boosts(paid) })
                                : until ? t('Canceled. Your {boosts} stay until {date}. You will not be charged again.', { boosts: boosts(paid), date: until })
                                    : t('Canceled. You will not be charged again.')}
                        </DialogText>
                        <div className="flex flex-wrap gap-2">
                            {!ending && cancelMost > 0 && !picking && (
                                <ClButton variant="ghost" size="sm" disabled={working !== null} onClick={startCancelling}>{t('Cancel some')}</ClButton>
                            )}
                            <ClButton variant="ghost" size="sm" loading={working === 'cancel'} disabled={working !== null} onClick={() => { setCancelling(false); if (!ending) setCount(paid); void setCancel(!ending); }}>
                                {ending ? t('Keep my boosts') : t('Cancel all {count}', { count: paid })}
                            </ClButton>
                        </div>
                        {!ending && free > 0 && <p className="m-0 text-sm" data-testid="boost-free-stay">{t('{count, plural, one {Your # free boost is separate. Canceling here does not touch it.} other {Your # free boosts are separate. Canceling here does not touch them.}}', { count: free })}</p>}
                    </div>
                    {picking ? (
                        <>
                            <div className="boost-buy-row">
                                <span>{t('How many do you want to cancel?')}</span>
                                <span className="boost-buy-step">
                                    <ClButton variant="ghost" size="sm" ariaLabel={t('One fewer')} disabled={working !== null || -added <= 1} onClick={() => setCount(count + 1)}><Minus size={14} /></ClButton>
                                    <output aria-live="polite">{-added}</output>
                                    <ClButton variant="ghost" size="sm" ariaLabel={t('One more')} disabled={working !== null || -added >= cancelMost} onClick={() => setCount(count - 1)}><Plus size={14} /></ClButton>
                                </span>
                            </div>
                            <p className="m-0 text-sm" data-testid="boost-keep">{t('You keep {boosts} for {price} a month.', { boosts: boosts(count), price: formatMoney(boostTotalMinor(count), currency) })}</p>
                        </>
                    ) : stepper}
                    {quoteError && <Shown><DialogError>{quoteError}</DialogError><ClButton variant="ghost" size="sm" onClick={retry}>{t('Try again')}</ClButton></Shown>}
                    {quote && added > 0 && (
                        <p className="m-0 text-sm" data-testid="boost-quote">
                            <strong>{t('Today you pay {price} for the rest of this month. Then {monthly} per month.', { price: formatMoney(quote.due_now_minor, quote.currency), monthly: formatMoney(quote.monthly_minor, quote.currency) })}</strong>
                            {quote.monthly_tax_minor > 0 && ` ${t('Tax included.')}`}
                        </p>
                    )}
                    {quote && added < 0 && (
                        <p className="m-0 text-sm" data-testid="boost-quote">
                            <strong>{t('Nothing to pay now. From now it is {monthly} per month, and the unused part is credited on your next bill.', { monthly: formatMoney(quote.monthly_minor, quote.currency) })}</strong>
                        </p>
                    )}
                    {ending && added > 0 && <p className="m-0 text-sm">{t('To add boosts, press "Keep my boosts" first.')}</p>}
                    {added > 0 && !ending && consent.fields(working !== null)}
                    {note && <Shown><p className="m-0 text-sm" role="status"><strong>{note}</strong></p></Shown>}
                    {error && <Shown key={nudged}><DialogError>{error}</DialogError></Shown>}
                </div>
            </DialogBody>
            <DialogFooter>
                {picking
                    ? <ClButton variant="ghost" size="sm" disabled={working !== null} onClick={() => { setCancelling(false); setCount(paid); }}>{t('Never mind')}</ClButton>
                    : <ClButton variant="ghost" size="sm" loading={working === 'portal'} disabled={working !== null} onClick={() => void portal()}>{t('Change payment method')}</ClButton>}
                {added !== 0 && !(added > 0 && ending) ? (
                    <ClButton size="sm" loading={working === 'buy' || (!quote && !quoteError)} disabled={working !== null || !quote}
                        onClick={() => {
                            if (added > 0 && !consent.ok) { setError(t('Tick the box above first.')); setNudged(n => n + 1); return; }
                            void change();
                        }}>
                        {picking ? t('Cancel {boosts}', { boosts: boosts(-added) }) : added < 0 ? t('Lower to {boosts}', { boosts: boosts(count) })
                            : quote ? t('Pay {price} now', { price: formatMoney(quote.due_now_minor, quote.currency) }) : t('Working out the price')}
                    </ClButton>
                ) : (
                    <ClButton variant="ghost" size="sm" disabled={working !== null} onClick={onClose}>{t('Close')}</ClButton>
                )}
            </DialogFooter>
        </>
    );
};

export default BuyBoostsDialog;
