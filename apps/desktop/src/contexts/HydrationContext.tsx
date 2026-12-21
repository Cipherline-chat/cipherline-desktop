/**
 * HydrationContext — tracks whether the app's core data has landed, and gives
 * everything else a signal to retry on.
 *
 * Two jobs:
 *
 * 1. **Readiness**, so first paint can wait for conversations + friends +
 *    servers instead of rendering an empty shell the user has to refresh.
 *
 * 2. **A generation counter**, which is the retry mechanism for everything
 *    that isn't a core load. Components that fetch their own data (avatars,
 *    most of all) read `generation` and include it in their effect deps; when
 *    a re-hydration happens the number changes, their effect re-runs, and
 *    anything that previously failed gets another go. Successful loads sit in
 *    their own caches, so a bump costs almost nothing — only the blanks retry.
 *
 * Why a counter rather than each component subscribing to reconnect events:
 * there are many such components and only one rule ("something changed, try
 * again"). A number in a dep array can't be forgotten the way an event
 * listener can, and it composes with React's existing re-render path.
 */

import React, { createContext, useContext, useCallback, useMemo, useState, useEffect, useRef } from 'react';
import { isHydrationReady, type CoreLoad } from '../utils/hydrationGate';
import { markHomeBoot } from '../utils/homeBootMarks';

export type { CoreLoad };

/**
 * How long first paint may be held before we give up waiting and render
 * whatever we have. A slow or dead network must never strand the user on a
 * skeleton — retries keep running underneath, and OfflineScreen covers the
 * genuinely-offline case.
 */
export const HYDRATION_GATE_TIMEOUT_MS = 8_000;

interface HydrationValue {
    /** Bumped on every re-hydration. Put it in effect deps to retry on demand. */
    generation: number;
    /** True once every core load has settled, or the gate timed out. */
    ready: boolean;
    /** Which core loads have settled (resolved OR exhausted their retries). */
    settled: Record<CoreLoad, boolean>;
    /**
     * Mark a core load settled. Idempotent. `via: 'cache'` = last session's copy
     * is on screen (enough to lift the loading screen), not the network result:
     * only network settles end the boot burst (the post-boot retry pass below).
     */
    markSettled: (load: CoreLoad, via?: 'network' | 'cache') => void;
    /** Give up waiting and render. Called by the gate's timeout. */
    releaseGate: () => void;
    /** Bump the generation — retry everything that can retry. */
    bumpGeneration: () => void;
}

const HydrationContext = createContext<HydrationValue | null>(null);

/**
 * Narrow slices of the value (home-interactive 2026-12-18). Each settle of a core load (`settled`) and each generation
 * bump changes the full value, and every consumer of it re-renders: the Dashboard and App read it, so the whole app
 * re-rendered three times between the Dashboard's first build and the live Home taking over from the painted copy.
 *  - HydrationActionsContext: the setters only. Never changes, so reading it never re-renders anything.
 *  - HydrationReadyContext: `ready`. Changes once.
 * Consumers of `settled`/`generation` (the gate's progress bar, diagnostics, the avatar retry signal) keep the full value.
 */
export type HydrationActions = Pick<HydrationValue, 'markSettled' | 'releaseGate' | 'bumpGeneration'>;
export type HydrationCore = HydrationActions & Pick<HydrationValue, 'ready'>;
const HydrationActionsContext = createContext<HydrationActions | null>(null);
const HydrationReadyContext = createContext<boolean | null>(null);

export const HydrationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [generation, setGeneration] = useState(0);
    const [settled, setSettled] = useState<Record<CoreLoad, boolean>>({
        conversations: false, friends: false, servers: false,
    });
    const [gateReleased, setGateReleased] = useState(false);

    // What the NETWORK has settled, apart from what a cache let the gate open on.
    const [networkSettled, setNetworkSettled] = useState<Record<CoreLoad, boolean>>({
        conversations: false, friends: false, servers: false,
    });
    const markSettled = useCallback((load: CoreLoad, via: 'network' | 'cache' = 'network') => {
        markHomeBoot(`settled-${load}`);
        setSettled(prev => (prev[load] ? prev : { ...prev, [load]: true }));
        if (via === 'network') setNetworkSettled(prev => (prev[load] ? prev : { ...prev, [load]: true }));
    }, []);

    const releaseGate = useCallback(() => setGateReleased(true), []);

    // Re-hydration must never re-raise the gate. Once the user is looking at
    // the app, yanking them back to a skeleton because the network blipped
    // would be worse than the stale data this whole change exists to fix —
    // so `settled` is only ever set, never cleared.
    const bumpGeneration = useCallback(() => setGeneration(g => g + 1), []);

    // Single source of truth for the rule — the same function the gate tests
    // exercise, so what's tested is what ships.
    const ready = isHydrationReady({ settled, gateReleased });

    // One retry pass for everything that failed DURING the boot burst. The
    // avatar hook retries on its own schedule, but all of those attempts land
    // inside the same congested window (cold API, core loads backing off, WS
    // connecting) that caused the first failure; nothing else bumped the
    // generation until an OS resume or a socket RE-connect. So, once the core
    // loads have first settled, wait for the burst to drain and bump once.
    //
    // Keyed on the NETWORK loads (or the gate's timeout), not on `ready`: since the
    // app can open from last session's cached lists (utils/bootListCache.ts),
    // `ready` comes BEFORE the burst, and bumping then left every avatar that
    // failed in the burst without its retry (owner 2026-11-19: profile pictures
    // missing after the fast start).
    const bootBurstDone = gateReleased || Object.values(networkSettled).every(Boolean);
    const postBootBumped = useRef(false);
    useEffect(() => {
        if (!bootBurstDone || postBootBumped.current) return;
        postBootBumped.current = true;
        const t = setTimeout(() => setGeneration(g => g + 1), 2_500);
        return () => clearTimeout(t);
    }, [bootBurstDone]);

    const value = useMemo<HydrationValue>(() => ({
        generation, ready, settled, markSettled, releaseGate, bumpGeneration,
    }), [generation, ready, settled, markSettled, releaseGate, bumpGeneration]);

    const actions = useMemo<HydrationActions>(() => ({ markSettled, releaseGate, bumpGeneration }), [markSettled, releaseGate, bumpGeneration]);

    return (
        <HydrationContext.Provider value={value}>
            <HydrationActionsContext.Provider value={actions}>
                <HydrationReadyContext.Provider value={ready}>{children}</HydrationReadyContext.Provider>
            </HydrationActionsContext.Provider>
        </HydrationContext.Provider>
    );
};

/**
 * Safe accessor — returns a benign default when there's no provider, so
 * components used outside the authenticated tree (and existing tests) don't
 * have to care.
 */
// eslint-disable-next-line react-refresh/only-export-components -- co-located helper export; splitting the file would only affect dev Fast Refresh, not runtime behaviour
export function useHydration(): HydrationValue {
    const ctx = useContext(HydrationContext);
    if (ctx) return ctx;
    return {
        generation: 0,
        ready: true,
        settled: { conversations: true, friends: true, servers: true },
        markSettled: () => {},
        releaseGate: () => {},
        bumpGeneration: () => {},
    };
}

/** The setters only: a stable value, reading it never re-renders (see HydrationActionsContext). */
// eslint-disable-next-line react-refresh/only-export-components -- co-located helper export; splitting the file would only affect dev Fast Refresh, not runtime behaviour
export function useHydrationActions(): HydrationActions {
    return useContext(HydrationActionsContext) ?? ACTIONS_FALLBACK;
}
const ACTIONS_FALLBACK: HydrationActions = { markSettled: () => {}, releaseGate: () => {}, bumpGeneration: () => {} };

/** `ready` alone: re-renders once, when the app becomes ready. */
// eslint-disable-next-line react-refresh/only-export-components -- co-located helper export; splitting the file would only affect dev Fast Refresh, not runtime behaviour
export function useHydrationReady(): boolean {
    return useContext(HydrationReadyContext) ?? true;
}

/** `ready` and the setters (App, which needs both). */
// eslint-disable-next-line react-refresh/only-export-components -- co-located helper export; splitting the file would only affect dev Fast Refresh, not runtime behaviour
export function useHydrationCore(): HydrationCore {
    return { ...useHydrationActions(), ready: useHydrationReady() };
}

/** Render-prop reader of `ready`, so a parent can hand it to a child without re-rendering itself when it flips. */
export const WhenHydrated: React.FC<{ children: (ready: boolean) => React.ReactNode }> = ({ children }) => <>{children(useHydrationReady())}</>;

/** Just the retry signal — the common case for a component that fetches. */
// eslint-disable-next-line react-refresh/only-export-components -- co-located helper export; splitting the file would only affect dev Fast Refresh, not runtime behaviour
export function useHydrationGeneration(): number {
    return useHydration().generation;
}
