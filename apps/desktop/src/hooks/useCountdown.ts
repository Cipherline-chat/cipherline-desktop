/**
 * ONE shared clock for every member-facing countdown (SPEC section 9.2 `useCountdown`): re-renders once a second while under two
 * minutes, once a minute otherwise, and calls `onDone` exactly once when the end passes (the caller then confirms with the server).
 * The decision of WHEN to tick is the pure `nextTickMs` in utils/modState/formatUntil.ts.
 *
 * `until` null = no end (a hold): the hook is idle and `leftMs` is Infinity. Pass `enabled=false` to pause everything.
 */
import { useEffect, useRef, useState } from 'react';
import { nextTickMs, toMs, type Ts } from '../utils/modState/formatUntil';

export interface Countdown {
    /** Milliseconds left (never negative); Infinity when there is no end. */
    leftMs: number;
    /** True once the end has passed. */
    done: boolean;
    /** The clock reading the figures were computed from. Use it as `now` for the formatters so a render never mixes two readings. */
    now: number;
}

export function useCountdown(until: Ts | null | undefined, onDone?: () => void, enabled = true): Countdown {
    const end = until === null || until === undefined ? null : toMs(until);
    const [now, setNow] = useState(() => Date.now());
    const doneRef = useRef<number | null>(null);
    const onDoneRef = useRef(onDone);
    useEffect(() => { onDoneRef.current = onDone; });

    useEffect(() => {
        if (!enabled || end === null || !Number.isFinite(end)) return undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const step = () => {
            const t = Date.now();
            setNow(t);
            const left = end - t;
            if (left <= 0) {
                if (doneRef.current !== end) { doneRef.current = end; onDoneRef.current?.(); }
                return;
            }
            timer = setTimeout(step, nextTickMs(left));
        };
        // Resync immediately (the end may have changed), then follow the schedule.
        step();
        return () => { if (timer) clearTimeout(timer); };
    }, [end, enabled]);

    if (end === null || !Number.isFinite(end)) return { leftMs: Infinity, done: false, now };
    const leftMs = Math.max(0, end - now);
    return { leftMs, done: leftMs === 0, now };
}
