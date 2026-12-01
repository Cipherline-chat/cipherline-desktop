/**
 * visibleInterval — setInterval that skips its work while the page is hidden and
 * catches up when it becomes visible again.
 *
 * NOT for anything that keeps the connection alive (`presence:heartbeat`, the WS
 * liveness watchdog) or delivers messages: those must run while hidden.
 */
export interface VisibleIntervalOptions {
    /** Run once straight away (deferred to the first visible moment if hidden). */
    immediate?: boolean;
    /** On becoming visible: `stale` (default) runs only if a full interval has
     *  passed since the last run; `always` runs every time. */
    onVisible?: 'stale' | 'always';
    /** Let ticks run while hidden when this returns true (e.g. a retry is owed). */
    runWhileHidden?: () => boolean;
}

/** Returns the stop function. */
export function startVisibleInterval(run: () => void, intervalMs: number, opts: VisibleIntervalOptions = {}): () => void {
    const { immediate = false, onVisible = 'stale', runWhileHidden } = opts;
    // Without `immediate` the caller has just loaded the data itself.
    let lastRunAt = immediate ? Number.NEGATIVE_INFINITY : Date.now();
    let timer: ReturnType<typeof setInterval>;
    const fire = () => { lastRunAt = Date.now(); run(); };
    const tick = () => { if (!document.hidden || runWhileHidden?.()) fire(); };
    const arm = () => { timer = setInterval(tick, intervalMs); };
    const onVisibility = () => {
        if (document.hidden) return;
        if (onVisible === 'stale' && Date.now() - lastRunAt < intervalMs) return;
        // Restart the clock so a tick does not follow right behind this run.
        clearInterval(timer);
        arm();
        fire();
    };
    arm();
    document.addEventListener('visibilitychange', onVisibility);
    if (immediate && !document.hidden) fire();
    return () => {
        clearInterval(timer);
        document.removeEventListener('visibilitychange', onVisibility);
    };
}
