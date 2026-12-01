import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { startVisibleInterval } from './visibleInterval';

class FakeDocument extends EventTarget {
    hidden = false;
    setHidden(hidden: boolean) { this.hidden = hidden; this.dispatchEvent(new Event('visibilitychange')); }
}

// The implementation behind useVisibleInterval.
describe('startVisibleInterval', () => {
    let doc: FakeDocument;
    beforeEach(() => { vi.useFakeTimers(); doc = new FakeDocument(); vi.stubGlobal('document', doc); });
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

    it('runs every interval while visible, not at start unless asked', () => {
        const run = vi.fn();
        startVisibleInterval(run, 1000);
        expect(run).not.toHaveBeenCalled();
        vi.advanceTimersByTime(3000);
        expect(run).toHaveBeenCalledTimes(3);
    });

    it('skips ticks while hidden', () => {
        const run = vi.fn();
        startVisibleInterval(run, 1000);
        doc.setHidden(true);
        vi.advanceTimersByTime(10_000);
        expect(run).not.toHaveBeenCalled();
    });

    it('stale: runs once on becoming visible only if an interval has passed', () => {
        const run = vi.fn();
        startVisibleInterval(run, 1000);
        doc.setHidden(true);
        vi.advanceTimersByTime(500);
        doc.setHidden(false);
        expect(run).not.toHaveBeenCalled();
        doc.setHidden(true);
        vi.advanceTimersByTime(5000);
        doc.setHidden(false);
        expect(run).toHaveBeenCalledTimes(1);
        // the clock restarts: no tick right behind the catch-up
        vi.advanceTimersByTime(999);
        expect(run).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(1);
        expect(run).toHaveBeenCalledTimes(2);
    });

    it('always: runs on every return to visible', () => {
        const run = vi.fn();
        startVisibleInterval(run, 1000, { onVisible: 'always' });
        doc.setHidden(true);
        doc.setHidden(false);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('immediate: runs at start, or at the first visible moment', () => {
        const visible = vi.fn();
        startVisibleInterval(visible, 1000, { immediate: true });
        expect(visible).toHaveBeenCalledTimes(1);
        doc.setHidden(true);
        const hidden = vi.fn();
        startVisibleInterval(hidden, 1000, { immediate: true });
        expect(hidden).not.toHaveBeenCalled();
        doc.setHidden(false);
        expect(hidden).toHaveBeenCalledTimes(1);
    });

    it('runWhileHidden lets an owed retry through', () => {
        const run = vi.fn();
        let owed = false;
        startVisibleInterval(run, 1000, { runWhileHidden: () => owed });
        doc.setHidden(true);
        vi.advanceTimersByTime(2000);
        owed = true;
        vi.advanceTimersByTime(1000);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('stop() removes the timer and the listener', () => {
        const run = vi.fn();
        const stop = startVisibleInterval(run, 1000, { onVisible: 'always' });
        stop();
        vi.advanceTimersByTime(5000);
        doc.setHidden(false);
        expect(run).not.toHaveBeenCalled();
    });
});
