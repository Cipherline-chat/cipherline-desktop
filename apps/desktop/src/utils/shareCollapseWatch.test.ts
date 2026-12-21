import { describe, it, expect } from 'vitest';
import { ShareCollapseWatch, COLLAPSE_HOLD_MS, COLLAPSE_COOLDOWN_MS, COLLAPSE_MAX_REARMS } from './shareCollapseWatch';

const run = (w: ShareCollapseWatch, from: number, secs: number, avail: number, loss = 0) => {
    let fired = null as ReturnType<ShareCollapseWatch['observe']>;
    for (let i = 0; i < secs; i++) { const d = w.observe({ availKbps: avail, lossPct: loss }, from + i * 1000); if (d && !fired) fired = d; }
    return fired;
};

describe('ShareCollapseWatch', () => {
    it('fires once the estimate has sat far under the recent peak for the hold time (report 5bb01fe7: 57 -> 8.6 Mbps)', () => {
        const w = new ShareCollapseWatch(23_000);
        expect(run(w, 0, 20, 57_000)).toBeNull();
        const d = run(w, 20_000, 20, 8_600);
        expect(d).toEqual({ peakKbps: 57_000, availKbps: 8_600 });
    });
    it('does not fire before the hold time', () => {
        const w = new ShareCollapseWatch(23_000);
        run(w, 0, 20, 57_000);
        expect(run(w, 20_000, Math.floor(COLLAPSE_HOLD_MS / 1000), 8_600)).toBeNull();
    });
    it('a slow link that never carried the ceiling does not fire', () => {
        const w = new ShareCollapseWatch(23_000);
        expect(run(w, 0, 60, 6_000)).toBeNull();
    });
    it('loss above 1 % means a real problem: never re-arm', () => {
        const w = new ShareCollapseWatch(23_000);
        run(w, 0, 20, 57_000);
        expect(run(w, 20_000, 30, 8_600, 3)).toBeNull();
    });
    it('an estimate that is merely below the peak but at least half the ceiling does not fire', () => {
        const w = new ShareCollapseWatch(23_000);
        run(w, 0, 20, 57_000);
        expect(run(w, 20_000, 30, 14_000)).toBeNull();
    });
    it('a recovery inside the hold time resets it', () => {
        const w = new ShareCollapseWatch(23_000);
        run(w, 0, 20, 57_000);
        run(w, 20_000, 6, 8_600);
        run(w, 26_000, 1, 40_000);
        expect(run(w, 27_000, 6, 8_600)).toBeNull();
    });
    it('cools down between re-arms and stops after the cap', () => {
        const w = new ShareCollapseWatch(23_000);
        run(w, 0, 20, 57_000);
        let t = 20_000; let fires = 0;
        for (let i = 0; i < 400; i++) { if (w.observe({ availKbps: 8_600, lossPct: 0 }, t + i * 1000)) fires++; }
        // peak window is 180 s: the 57 Mbps readings age out, so the later ones judge against the (collapsed) readings
        expect(fires).toBeGreaterThanOrEqual(1);
        expect(fires).toBeLessThanOrEqual(COLLAPSE_MAX_REARMS);
        expect(COLLAPSE_COOLDOWN_MS).toBeGreaterThan(COLLAPSE_HOLD_MS);
    });
    it('missing readings never fire', () => {
        const w = new ShareCollapseWatch(23_000);
        expect(w.observe({}, 0)).toBeNull();
    });
});
