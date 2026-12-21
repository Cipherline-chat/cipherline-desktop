/**
 * Decides WHEN an admin pop-up opens (the dialog is AnnouncementPopupDialog;
 * the rules are utils/announcementPopups.ts). Renders nothing almost always.
 *
 * Who gets which pop-up is the server's decision (GET /v1/announcements/popups:
 * targeting, schedule, account age, already closed on another device). This
 * host only picks the moment, and never a bad one:
 *   - it waits for `enabled`: app loaded, unlocked, no call (live or ringing),
 *     not onboarding, not in Settings, device storage ready;
 *   - then LAND_DELAY_MS more, then a calm moment: the window in front, nobody
 *     typing, NO other dialog / moment on screen, nobody holding the spotlight
 *     (utils/spotlight.ts). While open it holds the spotlight itself, so What's
 *     new, Month One, the trial offer and the nudges wait for it;
 *   - something else opening on top (a device approval, an incoming call), or
 *     `enabled` dropping, makes it step aside unclosed; it returns at the next
 *     calm moment;
 *   - a pop-up with a new-account delay waits until this account has had the
 *     app open (signed in) for that long. The counter ticks only while such a
 *     pop-up is waiting.
 *
 * Live: open apps re-fetch on the content-free `announcements:changed` push, so
 * a pop-up an admin switches on reaches people already in the app; people who
 * open the app later fetch it at boot.
 *
 * Once per member: closing it (X, Escape, Got it, or a link button) is
 * remembered here at once and sent to the server, which then stops serving it
 * to this account's other devices too.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnnouncementPopupDialog } from './AnnouncementPopupDialog';
import { fetchPopupImage, postPopupSeen, useAnnouncementPopups } from '../../hooks/useAnnouncementPopups';
import { claimSpotlight, otherDialogOpen, releaseSpotlight, spotlightOwner } from '../../utils/spotlight';
import {
    addAppTimeMs, decidePopup, readAppTimeMs, readClosedPopups, rememberClosedPopup, type PopupView,
} from '../../utils/announcementPopups';
import secureLocalStore from '../../utils/secureLocalStore';

const SPOT = 'announcement-popup';
/** After the app becomes calm, wait this long before a pop-up arrives. */
export const POPUP_LAND_DELAY_MS = 4_000;
/** Nobody has typed for this long. */
export const POPUP_QUIET_KEY_MS = 2_500;
/** Re-check cadence while something is ready but the moment is not. */
export const POPUP_RETRY_MS = 2_000;
/** App-time counter granularity (only while a delayed pop-up waits). */
export const POPUP_APP_TICK_MS = 15_000;

export interface AnnouncementPopupHostProps {
    userId: string | null;
    token: string | null;
    wsConnectCount: number;
    /** App loaded, unlocked, no call (live or ringing), not onboarding, not in Settings. */
    enabled: boolean;
}

export const AnnouncementPopupHost: React.FC<AnnouncementPopupHostProps> = ({ userId, token, wsConnectCount, enabled }) => {
    const popups = useAnnouncementPopups(token, wsConnectCount);
    const [open, setOpen] = useState<{ popup: PopupView; imageUrl: string | null } | null>(null);
    const [closedTick, setClosedTick] = useState(0);
    const [storeReady, setStoreReady] = useState(false);
    const calmSince = useRef<number | null>(null);
    const lastKeyAt = useRef(-Infinity);
    const loading = useRef(false);
    const enabledRef = useRef(enabled);
    enabledRef.current = enabled;

    useEffect(() => {
        let cancelled = false;
        void secureLocalStore.whenAccountReady().catch(() => undefined).then(() => { if (!cancelled) setStoreReady(true); });
        return () => { cancelled = true; };
    }, [userId]);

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

    // The new-account delay: count signed-in, app-open time while a delayed pop-up waits.
    const waiting = !!userId && storeReady
        && decidePopup(popups, readClosedPopups(userId), readAppTimeMs(userId)).kind === 'wait';
    useEffect(() => {
        if (!waiting || !userId) return;
        let last = Date.now();
        const t = window.setInterval(() => {
            const now = Date.now();
            // A sleeping laptop is not app time: count at most one tick per tick.
            addAppTimeMs(userId, Math.min(now - last, POPUP_APP_TICK_MS * 2));
            last = now;
            setClosedTick((n) => n + 1);   // re-decide
        }, POPUP_APP_TICK_MS);
        return () => window.clearInterval(t);
    }, [waiting, userId]);

    // The offer loop.
    useEffect(() => {
        if (!userId || !token || !storeReady || open || popups.length === 0) return;
        let timer: number | undefined;
        let cancelled = false;
        const tick = async () => {
            if (cancelled || loading.current) return;
            const d = decidePopup(popups, readClosedPopups(userId), readAppTimeMs(userId));
            if (d.kind !== 'show') return;                 // nothing ready; the app-time tick re-runs this
            const now = Date.now();
            const since = calmSince.current;
            const calm = enabledRef.current && since !== null && now - since >= POPUP_LAND_DELAY_MS
                && document.visibilityState === 'visible' && (typeof document.hasFocus !== 'function' || document.hasFocus())
                && now - lastKeyAt.current >= POPUP_QUIET_KEY_MS
                && !otherDialogOpen() && !spotlightOwner();
            if (!calm) return schedule();
            loading.current = true;
            const imageUrl = d.popup.image_version && !d.popup.video ? await fetchPopupImage(token, d.popup.id) : null;
            loading.current = false;
            if (cancelled) { if (imageUrl) URL.revokeObjectURL(imageUrl); return; }
            if (!enabledRef.current || otherDialogOpen() || !claimSpotlight(SPOT)) {
                if (imageUrl) URL.revokeObjectURL(imageUrl);
                return schedule();
            }
            setOpen({ popup: d.popup, imageUrl });
        };
        function schedule(ms = POPUP_RETRY_MS) { if (!cancelled) timer = window.setTimeout(() => void tick(), ms); }
        schedule(500);
        return () => { cancelled = true; if (timer !== undefined) window.clearTimeout(timer); };
    }, [userId, token, storeReady, open, popups, closedTick]);

    const stepAside = useCallback(() => {
        setOpen((o) => { if (o?.imageUrl) URL.revokeObjectURL(o.imageUrl); return null; });
        releaseSpotlight(SPOT);
        calmSince.current = enabledRef.current ? Date.now() : null;
    }, []);

    // While open: step aside if another dialog shows up on top, or the moment stops being calm.
    useEffect(() => {
        if (!open) return;
        if (!enabled) { stepAside(); return; }
        const t = window.setInterval(() => {
            const mine = document.querySelector('.apop-card');
            if (mine && otherDialogOpen(mine)) stepAside();
        }, 1000);
        return () => window.clearInterval(t);
    }, [open, enabled, stepAside]);

    // The pop-up was switched off or ended while it is on screen: take it down (unclosed).
    useEffect(() => {
        if (open && !popups.some((p) => p.id === open.popup.id)) stepAside();
    }, [open, popups, stepAside]);

    useEffect(() => () => releaseSpotlight(SPOT), []);

    const close = useCallback(() => {
        const o = open;
        if (!o || !userId) return;
        rememberClosedPopup(userId, o.popup.id);
        if (token) void postPopupSeen(token, o.popup.id);
        if (o.imageUrl) URL.revokeObjectURL(o.imageUrl);
        setOpen(null);
        releaseSpotlight(SPOT);
        calmSince.current = Date.now();   // the next one (if any) waits a full beat
        setClosedTick((n) => n + 1);
    }, [open, userId, token]);

    if (!open || !userId) return null;
    return <AnnouncementPopupDialog key={open.popup.id} popup={open.popup} imageUrl={open.imageUrl} onClose={close} />;
};

export default AnnouncementPopupHost;
