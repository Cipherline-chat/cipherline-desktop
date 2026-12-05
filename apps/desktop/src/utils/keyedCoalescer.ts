/**
 * Trailing coalescer, one timer per key. A burst of N events for the same key ("a moderator changed this member's roles ten times in a few
 * seconds", each one a `server:permissions_changed`) runs the work ONCE, `delayMs` after the last event, instead of N times. `maxWaitMs` bounds
 * how long a never-ending burst can postpone the run, so the screen still catches up while events keep coming.
 *
 * Why it exists: every role-change event used to refetch permissions, channels, categories, dividers, the key sweep (pull, list, key-epochs,
 * key-requests) and the roster. Ten events were ten full rounds, and the rounds tripped API throttle buckets for a member who had done nothing.
 * PURE apart from the timers, which are injectable so a test needs no real clock.
 */
export interface CoalescerOpts {
    delayMs: number;
    maxWaitMs: number;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (h: unknown) => void;
}

export interface KeyedCoalescer {
    /** Note one event for `key`; the work runs once the key has been quiet for `delayMs` (or `maxWaitMs` after the first unserved event). */
    push(key: string): void;
    /** Drop everything pending (unmount / account change). */
    cancel(): void;
    /** Keys with a run still scheduled. */
    pending(): number;
}

export function createKeyedCoalescer(run: (key: string) => void, opts: CoalescerOpts): KeyedCoalescer {
    const now = opts.now ?? (() => Date.now());
    const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    const state = new Map<string, { handle: unknown; firstAt: number }>();

    const fire = (key: string) => {
        state.delete(key);
        run(key);
    };

    return {
        push(key) {
            const cur = state.get(key);
            const t = now();
            const firstAt = cur?.firstAt ?? t;
            if (cur) clearTimer(cur.handle);
            const wait = Math.max(0, Math.min(opts.delayMs, firstAt + opts.maxWaitMs - t));
            state.set(key, { handle: setTimer(() => fire(key), wait), firstAt });
        },
        cancel() {
            for (const s of state.values()) clearTimer(s.handle);
            state.clear();
        },
        pending: () => state.size,
    };
}
