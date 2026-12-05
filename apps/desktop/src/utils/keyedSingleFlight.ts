/**
 * One run in flight per key, plus ONE trailing rerun when more calls arrived meanwhile.
 *
 * Why: the channel-key sweep (`requestMissingChannelKeys`) is called from many places (role-change refresh, channel-list echo, server open,
 * reconnect, the periodic tick). Run in parallel for one server, each copy listed the channels, saw the same keyless ones and filed its own
 * batch of key requests: ten role changes to one member meant dozens of POSTs in under a second, all refused by the API's rate limit.
 * Callers get a promise for the run that will cover their call (the in-flight one, or the trailing rerun when they arrived mid-run).
 * The trailing rerun uses the NEWEST `fn` handed in (it closes over the newest token / device) and is `background` only if every
 * call it stands for was.
 */
export class KeyedSingleFlight {
    private readonly state = new Map<string, { dirty: boolean; background: boolean; fn: (background: boolean) => Promise<void>; done: Promise<void> }>();

    run(key: string, background: boolean, fn: (background: boolean) => Promise<void>): Promise<void> {
        const cur = this.state.get(key);
        if (cur) {
            cur.dirty = true;
            cur.background = cur.background && background;
            cur.fn = fn;
            return cur.done;
        }
        const entry = { dirty: false, background: true, fn, done: Promise.resolve() };
        this.state.set(key, entry);
        entry.done = (async () => {
            let bg = background;
            try {
                for (;;) {
                    try { await entry.fn(bg); } catch { /* the sweep reports its own failures */ }
                    if (!entry.dirty) break;
                    entry.dirty = false;
                    bg = entry.background;
                    entry.background = true;
                }
            } finally {
                if (this.state.get(key) === entry) this.state.delete(key);
            }
        })();
        return entry.done;
    }

    /** Sign-out / account switch: forget everything (a run in flight finishes on its own). */
    clear(): void { this.state.clear(); }
}
