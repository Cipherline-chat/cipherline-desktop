/**
 * Decides WHEN to offer Month One (the dialog is MonthOneDialog.tsx; the rules
 * are utils/monthOne.ts). Renders nothing almost always.
 *
 * It offers only on Cipherline's birthday, only if this account has not
 * claimed it (on any device: `/auth/me` cosmetic_claims, re-read right before
 * opening), and only if this device has not said "Not now". It is never the
 * first thing you see, and never stacks with another pop-up:
 *   - it waits for `enabled` (app loaded, not locked, no call, not onboarding),
 *     then LAND_DELAY_MS more (ONBOARDED_DELAY_MS for an account created this
 *     session, so a brand-new member sees their home first);
 *   - then for a calm moment: the window in front, nobody typing, NO other
 *     dialog / moment / celebration on screen, and nobody else holding the
 *     spotlight (utils/spotlight.ts);
 *   - while it is open it holds the spotlight, so What's new, the trial offer,
 *     first-week nudges and ambient moments wait for it;
 *   - if something else opens anyway (a device approval, say), it steps aside
 *     and comes back at the next calm moment.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { API_BASE } from '../../constants';
import { MonthOneDialog } from './MonthOneDialog';
import { claimSpotlight, otherDialogOpen, releaseSpotlight, spotlightOwner } from '../../utils/spotlight';
import { seasonInstants } from '../../utils/profileCosmetics';
import {
    LAND_DELAY_MS, MONTH_ONE_SEASON, ONBOARDED_DELAY_MS, OPEN_MONTH_ONE_EVENT, QUIET_KEY_MS, RETRY_MS,
    decideMonthOne, readDismissed, writeDismissed,
} from '../../utils/monthOne';

const SPOT = 'month-one';
/** Before the day starts, look this often (so an app left open over midnight still offers it). */
const IDLE_TICK_MS = 30_000;

export interface MonthOneHostProps {
    userId: string | null;
    token: string | null;
    claims: readonly string[] | undefined;
    currentEffect: string | null | undefined;
    /** App loaded, unlocked, no call (live or ringing), not onboarding. */
    enabled: boolean;
    /** This account was created in this session (just finished onboarding). */
    freshAccount: boolean;
    /** AuthContext.refreshProfile: after a claim, so Settings and the card see it at once. */
    refreshProfile: () => Promise<void>;
}

export const MonthOneHost: React.FC<MonthOneHostProps> = ({ userId, token, claims, currentEffect, enabled, freshAccount, refreshProfile }) => {
    const [open, setOpen] = useState<{ previousEffect: string | null } | null>(null);
    const calmSince = useRef<number | null>(null);
    const lastKeyAt = useRef(-Infinity);
    const checking = useRef(false);
    // Claimed on another device a minute ago? Ask the server right before offering.
    const refreshClaims = useCallback(async (): Promise<readonly string[] | undefined> => {
        const r = await axios.get(`${API_BASE}/auth/me`, { headers: { Authorization: `Bearer ${token}` }, timeout: 8000 });
        const c = (r.data as { cosmetic_claims?: unknown })?.cosmetic_claims;
        return Array.isArray(c) ? c.filter((x): x is string => typeof x === 'string') : undefined;
    }, [token]);
    const live = useRef({ claims, currentEffect, enabled, freshAccount, refreshClaims, refreshProfile });
    useEffect(() => { live.current = { claims, currentEffect, enabled, freshAccount, refreshClaims, refreshProfile }; });

    useEffect(() => {
        if (enabled && calmSince.current === null) calmSince.current = Date.now();
        if (!enabled) calmSince.current = null;
    }, [enabled]);

    // Keystroke TIMING only (never the key): "is someone typing right now?"
    useEffect(() => {
        const onKey = () => { lastKeyAt.current = Date.now(); };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, []);

    const show = useCallback((previousEffect: string | null) => {
        if (!claimSpotlight(SPOT)) return false;
        setOpen({ previousEffect });
        return true;
    }, []);

    // The offer loop.
    useEffect(() => {
        if (!userId || !token || open) return;
        let timer: number | undefined;
        let cancelled = false;
        const w = seasonInstants(MONTH_ONE_SEASON);
        const tick = async () => {
            if (cancelled || checking.current) return schedule();
            const now = Date.now();
            const L = live.current;
            const d = decideMonthOne(now, L.claims, readDismissed());
            if (d === 'claimed' || d === 'dismissed' || (d === 'not-today' && w && now >= w.closesAt)) return;   // done for good
            if (d === 'not-today') return schedule(IDLE_TICK_MS);
            const since = calmSince.current;
            const wait = L.freshAccount ? ONBOARDED_DELAY_MS : LAND_DELAY_MS;
            const calm = L.enabled && since !== null && now - since >= wait
                && document.visibilityState === 'visible' && (typeof document.hasFocus !== 'function' || document.hasFocus())
                && now - lastKeyAt.current >= QUIET_KEY_MS
                && !otherDialogOpen() && !spotlightOwner();
            if (!calm) return schedule();
            // Claimed on the phone a minute ago? Ask the server, then decide again.
            checking.current = true;
            let fresh = L.claims;
            try { fresh = await L.refreshClaims(); } catch { /* use what we have */ }
            checking.current = false;
            if (cancelled) return;
            if (decideMonthOne(Date.now(), fresh, readDismissed()) !== 'offer') return schedule();
            if (otherDialogOpen() || spotlightOwner()) return schedule();
            if (!show(live.current.currentEffect ?? null)) schedule();
        };
        function schedule(ms = RETRY_MS) { if (!cancelled) timer = window.setTimeout(() => void tick(), ms); }
        schedule();
        return () => { cancelled = true; if (timer !== undefined) window.clearTimeout(timer); };
    }, [userId, token, open, show]);

    // While open: step aside if another dialog shows up on top.
    useEffect(() => {
        if (!open) return;
        const t = window.setInterval(() => {
            const mine = document.querySelector('.mo1-card');
            if (mine && otherDialogOpen(mine)) { setOpen(null); releaseSpotlight(SPOT); calmSince.current = Date.now(); }
        }, 1000);
        return () => window.clearInterval(t);
    }, [open]);

    useEffect(() => () => releaseSpotlight(SPOT), []);

    // On demand (and, in a dev build only, ?month-one=preview): open now, whatever the date.
    useEffect(() => {
        const onOpen = () => show(live.current.currentEffect ?? null);
        window.addEventListener(OPEN_MONTH_ONE_EVENT, onOpen);
        if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('month-one') === 'preview') {
            const t = window.setTimeout(onOpen, 600);
            return () => { window.clearTimeout(t); window.removeEventListener(OPEN_MONTH_ONE_EVENT, onOpen); };
        }
        return () => window.removeEventListener(OPEN_MONTH_ONE_EVENT, onOpen);
    }, [show]);

    const finish = useCallback(() => { setOpen(null); releaseSpotlight(SPOT); }, []);
    const later = useCallback(() => { writeDismissed(); finish(); }, [finish]);
    const claimed = useCallback(() => { void live.current.refreshProfile().catch(() => undefined); }, []);

    if (!open || !userId || !token) return null;
    return (
        <MonthOneDialog
            userId={userId}
            token={token}
            previousEffect={open.previousEffect}
            onClaimed={claimed}
            onLater={later}
            onClose={finish}
        />
    );
};

export default MonthOneHost;
