/**
 * React side of utils/homeSnapshot.ts (instant Home).
 *  - useHomeSnapshotShowing: true while last session's Home is painted over the boot; the loading screens render
 *    nothing meanwhile (no animation burning the CPU the boot needs, and nothing to flash when the copy lifts).
 *  - useHomeSnapshotCapture: Dashboard keeps the copy current while Home is on screen.
 */
import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import { captureHomeSnapshot, isHomeSnapshotShowing, subscribeHomeSnapshot } from '../utils/homeSnapshot';
import { useHydrationReady } from '../contexts/HydrationContext';

export function useHomeSnapshotShowing(): boolean {
    return useSyncExternalStore(subscribeHomeSnapshot, isHomeSnapshotShowing, isHomeSnapshotShowing);
}

/** First capture this long after Home is settled on screen (pictures decoded, the network refresh landed). */
export const HOME_CAPTURE_SETTLE_MS = 6_000;
/** Then at most this often while Home stays on screen (plus when the window hides or the app quits). */
export const HOME_CAPTURE_EVERY_MS = 3 * 60_000;

const idle = (cb: () => void) => (typeof requestIdleCallback === 'function'
    ? requestIdleCallback(cb, { timeout: 5_000 })
    : setTimeout(cb, 200) as unknown as number);
const cancelIdle = (id: number) => (typeof cancelIdleCallback === 'function' ? cancelIdleCallback(id) : clearTimeout(id));

/**
 * `active`: Home is the open view, the app is past its loading screen, and nothing (a call, the lock) makes this
 * screen unlike what the next launch will open on.
 */
export function useHomeSnapshotCapture(userId: string | null, rootRef: RefObject<HTMLElement | null>, active: boolean, firstName: string): void {
    const last = useRef(0);
    const state = useRef({ userId, active, firstName });
    useEffect(() => { state.current = { userId, active, firstName }; }, [userId, active, firstName]);

    useEffect(() => {
        // Leaving (window hidden, app quitting): one last copy, synchronously, if Home is what was on screen.
        const onHide = () => {
            const s = state.current;
            const root = rootRef.current;
            if (!s.active || !s.userId || !root || Date.now() - last.current < 30_000) return;
            if (captureHomeSnapshot(s.userId, root, s.firstName) > 0) last.current = Date.now();
        };
        const onVis = () => { if (document.visibilityState === 'hidden') onHide(); };
        document.addEventListener('visibilitychange', onVis);
        window.addEventListener('pagehide', onHide);
        window.addEventListener('beforeunload', onHide);
        return () => {
            document.removeEventListener('visibilitychange', onVis);
            window.removeEventListener('pagehide', onHide);
            window.removeEventListener('beforeunload', onHide);
        };
    }, [rootRef]);

    useEffect(() => {
        if (!active || !userId) return;
        let idleId = 0;
        const due = last.current ? Math.max(HOME_CAPTURE_SETTLE_MS, HOME_CAPTURE_EVERY_MS - (Date.now() - last.current)) : HOME_CAPTURE_SETTLE_MS;
        const capture = () => {
            idleId = idle(() => {
                const root = rootRef.current;
                const s = state.current;
                if (!root || !s.active || !s.userId || document.visibilityState !== 'visible') return;
                if (captureHomeSnapshot(s.userId, root, s.firstName) > 0) last.current = Date.now();
            });
        };
        const first = setTimeout(capture, due);
        const every = setInterval(capture, HOME_CAPTURE_EVERY_MS);
        return () => { clearTimeout(first); clearInterval(every); if (idleId) cancelIdle(idleId); };
    }, [active, userId, rootRef]);
}

/**
 * The capture as a component that renders nothing (home-interactive 2026-12-18): it adds "past the loading screen"
 * (`ready`) itself, so the Dashboard does not read `ready` and is not re-rendered when the app becomes ready.
 */
export function HomeSnapshotCapture({ userId, rootRef, active, firstName }: {
    userId: string | null; rootRef: RefObject<HTMLElement | null>; active: boolean; firstName: string;
}): null {
    const ready = useHydrationReady();
    useHomeSnapshotCapture(userId, rootRef, active && ready, firstName);
    return null;
}
