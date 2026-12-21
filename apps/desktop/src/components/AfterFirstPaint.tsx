/**
 * Home clickable sooner (home-interactive, 2026-12-18): parts of the Dashboard that draw nothing on a normal launch
 * (one-time pop-ups, nudges, notices that wait for a calm moment) mount a little AFTER the Dashboard's first frame,
 * instead of inside the one long first build that the user waits on before any click works.
 *
 * Each `<AfterFirstPaint stage={n}>` renders nothing until its stage opens. Stages open in order, each in its own task
 * (an idle slot, with a deadline so a busy thread still gets them), so the user's first clicks can run between them.
 * Stage 1 waits for the live app to be on screen: last session's Home copy gone (utils/homeSnapshot.ts) and one frame
 * painted after the Dashboard mounted. Once open a stage stays open for the life of the window (a re-mounted
 * Dashboard, e.g. after an account switch, mounts everything at once, as before).
 *
 * Only for children that are safe to start late: nothing here may own state, listeners or registrations that a
 * click on the first frame depends on (the chat, the composer, server pages, the apps runtime, moderation and
 * rules enforcement all stay in the first build). The gate lives in this small component, so opening a stage
 * re-renders only its own children, never the Dashboard.
 */
import React, { useEffect, useSyncExternalStore } from 'react';
import { whenIdle } from '../utils/idleTasks';
import { isHomeSnapshotShowing, subscribeHomeSnapshot } from '../utils/homeSnapshot';

/** Highest stage used. */
export const AFTER_FIRST_PAINT_STAGES = 2;
/** Latest an idle slot is waited for, per stage (a thread that never idles still gets the hosts). */
export const AFTER_FIRST_PAINT_IDLE_DEADLINE_MS = 1_500;
/** Latest stage 1 waits for the Home copy to go (it lifts itself after 25 s anyway). */
export const AFTER_FIRST_PAINT_COPY_WAIT_MS = 8_000;

let opened = 0;
let started = false;
const listeners = new Set<() => void>();
const emit = () => { for (const l of [...listeners]) l(); };
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const getOpened = () => opened;

function openNext(): void {
    if (opened >= AFTER_FIRST_PAINT_STAGES) return;
    opened++;
    emit();
    if (opened < AFTER_FIRST_PAINT_STAGES) whenIdle(openNext, AFTER_FIRST_PAINT_IDLE_DEADLINE_MS);
}

/** After the copy is gone (or the wait ran out): a painted frame, then an idle slot, then stage 1. */
function start(): void {
    if (started) return;
    started = true;
    const afterFrame = () => {
        const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb: () => void) => setTimeout(cb, 16);
        raf(() => whenIdle(openNext, AFTER_FIRST_PAINT_IDLE_DEADLINE_MS));
    };
    if (!isHomeSnapshotShowing()) { afterFrame(); return; }
    let done = false;
    const go = () => { if (done) return; done = true; off(); clearTimeout(cap); afterFrame(); };
    const off = subscribeHomeSnapshot(() => { if (!isHomeSnapshotShowing()) go(); });
    const cap = setTimeout(go, AFTER_FIRST_PAINT_COPY_WAIT_MS);
}

export const AfterFirstPaint: React.FC<{ stage: 1 | 2; children: React.ReactNode }> = ({ stage, children }) => {
    const open = useSyncExternalStore(subscribe, getOpened, getOpened) >= stage;
    // Started from the first mounted gate's effect, i.e. after the Dashboard's first commit.
    useEffect(() => { start(); }, []);
    return open ? <>{children}</> : null;
};

/** Test seam: back to a fresh window. */
// eslint-disable-next-line react-refresh/only-export-components -- co-located test seam; only affects dev Fast Refresh
export function resetAfterFirstPaintForTests(): void {
    opened = 0;
    started = false;
    listeners.clear();
}
