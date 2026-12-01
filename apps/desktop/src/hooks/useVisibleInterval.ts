import { useEffect, useRef } from 'react';
import { startVisibleInterval, type VisibleIntervalOptions } from '../utils/visibleInterval';

/**
 * Hook form of startVisibleInterval. The callback may change identity on every
 * render without restarting the timer.
 */
export function useVisibleInterval(
    callback: () => void,
    intervalMs: number,
    opts: Pick<VisibleIntervalOptions, 'immediate' | 'onVisible'> & { enabled?: boolean } = {},
): void {
    const { enabled = true, immediate, onVisible } = opts;
    const callbackRef = useRef(callback);
    useEffect(() => { callbackRef.current = callback; }, [callback]);
    useEffect(() => {
        if (!enabled) return;
        return startVisibleInterval(() => callbackRef.current(), intervalMs, { immediate, onVisible });
    }, [enabled, intervalMs, immediate, onVisible]);
}
