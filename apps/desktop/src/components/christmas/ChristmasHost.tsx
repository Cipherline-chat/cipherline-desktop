/**
 * Decides WHEN to offer the Christmas set (the card is ChristmasDialog.tsx; the
 * rules are utils/christmas.ts). The same manners as monthOne/MonthOneHost.tsx:
 * never the first thing you see (longer for an account created this session),
 * never over typing, a call or another pop-up, claim state re-read right before
 * opening, "Not now" holds on this device.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { API_BASE } from '../../constants';
import { ChristmasDialog } from './ChristmasDialog';
import { claimSpotlight, otherDialogOpen, releaseSpotlight, spotlightOwner } from '../../utils/spotlight';
import { LAND_DELAY_MS, ONBOARDED_DELAY_MS, QUIET_KEY_MS, RETRY_MS } from '../../utils/monthOne';
import { OPEN_CHRISTMAS_EVENT, decideChristmas, readChristmasDismissed, writeChristmasDismissed } from '../../utils/christmas';

const SPOT = 'christmas';
/** Before the week starts, look this often (so an app left open over midnight still offers it). */
const IDLE_TICK_MS = 30_000;

export interface ChristmasHostProps {
    userId: string | null;
    token: string | null;
    claims: readonly string[] | undefined;
    currentEffect: string | null | undefined;
    currentDecoration: string | null | undefined;
    /** App loaded, unlocked, no call (live or ringing), not onboarding. */
    enabled: boolean;
    /** This account was created in this session (just finished onboarding). */
    freshAccount: boolean;
    /** AuthContext.refreshProfile: after a claim, so Settings and the card see it at once. */
    refreshProfile: () => Promise<void>;
}

export const ChristmasHost: React.FC<ChristmasHostProps> = ({ userId, token, claims, currentEffect, currentDecoration, enabled, freshAccount, refreshProfile }) => {
    const [open, setOpen] = useState<{ previousEffect: string | null; previousDecoration: string | null } | null>(null);
    const calmSince = useRef<number | null>(null);
    const lastKeyAt = useRef(-Infinity);
    const checking = useRef(false);
    // An older server refused the season: stay quiet until the next launch (Settings can still open the card).
    const unavailable = useRef(false);
    // Claimed on another device a minute ago? Ask the server right before offering.
    const refreshClaims = useCallback(async (): Promise<readonly string[] | undefined> => {
        const r = await axios.get(`${API_BASE}/auth/me`, { headers: { Authorization: `Bearer ${token}` }, timeout: 8000 });
        const c = (r.data as { cosmetic_claims?: unknown })?.cosmetic_claims;
        return Array.isArray(c) ? c.filter((x): x is string => typeof x === 'string') : undefined;
    }, [token]);
    const live = useRef({ claims, currentEffect, currentDecoration, enabled, freshAccount, refreshClaims, refreshProfile });
    useEffect(() => { live.current = { claims, currentEffect, currentDecoration, enabled, freshAccount, refreshClaims, refreshProfile }; });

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

    const show = useCallback(() => {
        if (!claimSpotlight(SPOT)) return false;
        setOpen({ previousEffect: live.current.currentEffect ?? null, previousDecoration: live.current.currentDecoration ?? null });
        return true;
    }, []);

    // The offer loop.
    useEffect(() => {
        if (!userId || !token || open) return;
        let timer: number | undefined;
        let cancelled = false;
        const tick = async () => {
            if (unavailable.current) return;
            if (cancelled || checking.current) return schedule();
            const now = Date.now();
            const L = live.current;
            const d = decideChristmas(now, L.claims, readChristmasDismissed());
            if (d === 'claimed' || d === 'dismissed') return;   // done for good
            if (d === 'not-now') return schedule(IDLE_TICK_MS);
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
            if (decideChristmas(Date.now(), fresh, readChristmasDismissed()) !== 'offer') return schedule();
            if (otherDialogOpen() || spotlightOwner()) return schedule();
            if (!show()) schedule();
        };
        function schedule(ms = RETRY_MS) { if (!cancelled) timer = window.setTimeout(() => void tick(), ms); }
        schedule();
        return () => { cancelled = true; if (timer !== undefined) window.clearTimeout(timer); };
    }, [userId, token, open, show]);

    // While open: step aside if another dialog shows up on top.
    useEffect(() => {
        if (!open) return;
        const t = window.setInterval(() => {
            const mine = document.querySelector('.xmas-card');
            if (mine && otherDialogOpen(mine)) { setOpen(null); releaseSpotlight(SPOT); calmSince.current = Date.now(); }
        }, 1000);
        return () => window.clearInterval(t);
    }, [open]);

    useEffect(() => () => releaseSpotlight(SPOT), []);

    // On demand (and, in a dev build only, ?christmas=preview): open now, whatever the date.
    useEffect(() => {
        const onOpen = () => show();
        window.addEventListener(OPEN_CHRISTMAS_EVENT, onOpen);
        if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('christmas') === 'preview') {
            const t = window.setTimeout(onOpen, 600);
            return () => { window.clearTimeout(t); window.removeEventListener(OPEN_CHRISTMAS_EVENT, onOpen); };
        }
        return () => window.removeEventListener(OPEN_CHRISTMAS_EVENT, onOpen);
    }, [show]);

    const finish = useCallback(() => { setOpen(null); releaseSpotlight(SPOT); }, []);
    const later = useCallback(() => { writeChristmasDismissed(); finish(); }, [finish]);
    const claimed = useCallback(() => { void live.current.refreshProfile().catch(() => undefined); }, []);

    const notAvailable = useCallback(() => { unavailable.current = true; }, []);

    if (!open || !userId || !token) return null;
    return (
        <ChristmasDialog
            userId={userId}
            token={token}
            previousEffect={open.previousEffect}
            previousDecoration={open.previousDecoration}
            onClaimed={claimed}
            onLater={later}
            onClose={finish}
            onUnavailable={notAvailable}
        />
    );
};

export default ChristmasHost;
