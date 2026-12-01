import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createWatchdogLatch, type LatchLease } from './watchdogLatch';

/** A run that stays pending until the test finishes it. */
function controlledRuns() {
    const runs: { lease: LatchLease; finish: () => void; fail: (e: Error) => void }[] = [];
    const run = (lease: LatchLease) => new Promise<void>((resolve, reject) => {
        runs.push({ lease, finish: resolve, fail: reject });
    });
    return { runs, run };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('createWatchdogLatch', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('never runs two at once, and coalesces requests into one more pass', async () => {
        const latch = createWatchdogLatch({ stallMs: 60_000 });
        const { runs, run } = controlledRuns();
        const done = latch.request(run);
        void latch.request(run);
        void latch.request(run);
        expect(runs).toHaveLength(1);
        runs[0].finish();
        await settle();
        expect(runs).toHaveLength(2);
        runs[1].finish();
        await done;
        expect(latch.held).toBe(false);
    });

    it('releases a hung run after stallMs so delivery resumes', async () => {
        const onStall = vi.fn();
        const latch = createWatchdogLatch({ stallMs: 60_000, onStall });
        const { runs, run } = controlledRuns();
        let resolved = false;
        void latch.request(run).then(() => { resolved = true; });
        await vi.advanceTimersByTimeAsync(59_999);
        expect(latch.held).toBe(true);
        expect(runs[0].lease.isCurrent()).toBe(true);
        await vi.advanceTimersByTimeAsync(1);
        expect(latch.held).toBe(false);
        expect(resolved).toBe(true);
        expect(onStall).toHaveBeenCalledTimes(1);
        expect(runs[0].lease.isCurrent()).toBe(false);
        void latch.request(run);
        expect(runs).toHaveLength(2);
    });

    it('starts the owed run itself when it releases', async () => {
        const latch = createWatchdogLatch({ stallMs: 60_000 });
        const { runs, run } = controlledRuns();
        void latch.request(run);
        void latch.request(run);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(runs).toHaveLength(2);
        expect(runs[1].lease.isCurrent()).toBe(true);
    });

    it('measures silence, not duration: a run that reports progress is kept', async () => {
        const latch = createWatchdogLatch({ stallMs: 60_000 });
        const { runs, run } = controlledRuns();
        void latch.request(run);
        for (let i = 0; i < 5; i++) {
            await vi.advanceTimersByTimeAsync(50_000);
            runs[0].lease.progress();
        }
        expect(runs[0].lease.isCurrent()).toBe(true);
    });

    it('a superseded run finishing late cannot release or re-run the new one', async () => {
        const latch = createWatchdogLatch({ stallMs: 60_000 });
        const { runs, run } = controlledRuns();
        void latch.request(run);
        await vi.advanceTimersByTimeAsync(60_000);
        void latch.request(run);
        runs[0].lease.progress();
        runs[0].finish();
        await settle();
        expect(latch.held).toBe(true);
        expect(runs).toHaveLength(2);
    });

    it('releases when a run throws', async () => {
        const latch = createWatchdogLatch({ stallMs: 60_000 });
        const { runs, run } = controlledRuns();
        const done = latch.request(run);
        runs[0].fail(new Error('boom'));
        await expect(done).rejects.toThrow('boom');
        expect(latch.held).toBe(false);
    });
});
