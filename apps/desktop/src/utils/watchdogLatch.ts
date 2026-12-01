/**
 * watchdogLatch — a "one run at a time" latch that cannot stay stuck.
 *
 * The DM pull is serialised (two concurrent pulls would decrypt the same
 * envelopes). A plain boolean latch means one await that never settles stops all
 * delivery until restart. This latch behaves like that boolean — a request made
 * while a run is in flight makes it loop once more — but also releases itself
 * when the run reports no progress for `stallMs`.
 *
 * The released ("superseded") run is NOT cancelled; JavaScript cannot cancel an
 * await. It must check `lease.isCurrent()` before starting new work, and finish
 * only what it already holds. The caller is responsible for keeping a new run
 * off whatever the old one still holds.
 *
 * The watchdog measures silence, not total duration, so a long but healthy run
 * (draining a backlog) is never superseded.
 */
export interface LatchLease {
    /** False once the watchdog has released the latch from this run. */
    isCurrent(): boolean;
    /** Reset the stall clock: the run just got somewhere. */
    progress(): void;
}

export type LatchedRun = (lease: LatchLease) => Promise<void>;

export interface WatchdogLatch {
    /** Run now, or flag the in-flight run to go once more. Resolves when this
     *  run finishes or is released by the watchdog. */
    request(run: LatchedRun): Promise<void>;
    readonly held: boolean;
}

export function createWatchdogLatch(opts: { stallMs: number; onStall?: () => void }): WatchdogLatch {
    let holder: object | null = null;
    let again = false;
    let latest: LatchedRun;

    const request = (run: LatchedRun): Promise<void> => {
        latest = run;
        if (holder) { again = true; return Promise.resolve(); }
        const me = {};
        holder = me;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let release!: () => void;
        const released = new Promise<void>((r) => { release = r; });
        const expire = () => {
            if (holder !== me) return;
            holder = null;
            opts.onStall?.();
            release();
            // Something asked for a run while we were stuck: give it one now.
            if (again) { again = false; request(latest).catch(() => { /* the run reports its own errors */ }); }
        };
        const arm = () => {
            clearTimeout(timer);
            timer = setTimeout(expire, opts.stallMs);
        };
        const lease: LatchLease = {
            isCurrent: () => holder === me,
            progress: () => { if (holder === me) arm(); },
        };
        const body = (async () => {
            try {
                do {
                    again = false;
                    arm();
                    await latest(lease);
                } while (holder === me && again);
            } finally {
                clearTimeout(timer);
                if (holder === me) holder = null;
            }
        })();
        return Promise.race([body, released]);
    };

    return { request, get held() { return holder !== null; } };
}
