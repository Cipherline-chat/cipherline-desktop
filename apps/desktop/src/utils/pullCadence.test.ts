import { describe, it, expect } from 'vitest';
import { isPullDue, nextPullDelay, PULL_TICK_MS, WS_QUIET_LIMIT_MS } from './pullCadence';

describe('isPullDue', () => {
    const now = 1_000_000;
    const healthy = { confirmed: true, lastInboundAt: now };

    it('pulls on every tick while the socket is unconfirmed or quiet', () => {
        expect(isPullDue(now, now, { confirmed: false, lastInboundAt: now })).toBe(true);
        expect(isPullDue(now, now, { confirmed: true, lastInboundAt: now - WS_QUIET_LIMIT_MS - 1 })).toBe(true);
    });

    it('slows down on a healthy socket', () => {
        expect(isPullDue(now, now - 5_000, healthy)).toBe(false);
        expect(isPullDue(now, now - 10_000, healthy)).toBe(false);
        expect(isPullDue(now, now - 15_000, healthy)).toBe(true);
    });

    it('never leaves more than 15 s between pulls, even with early timer fires', () => {
        for (const drift of [-20, -1, 0, 1, 40]) {
            let last = 0;
            let worst = 0;
            for (let tick = 1; tick <= 60; tick++) {
                const t = tick * PULL_TICK_MS + (tick % 2 ? drift : -drift);
                if (isPullDue(t, last, { confirmed: true, lastInboundAt: t })) {
                    worst = Math.max(worst, t - last);
                    last = t;
                }
            }
            // two ticks drifting opposite ways can differ by twice the drift
            expect(worst).toBeLessThanOrEqual(15_000 + 2 * Math.abs(drift));
        }
    });

    it('sleeps one tick when in doubt, until the next pull when healthy', () => {
        const now = 100_000;
        expect(nextPullDelay(now, now, { confirmed: false, lastInboundAt: now })).toBe(PULL_TICK_MS);
        expect(nextPullDelay(now, now - 4_000, { confirmed: true, lastInboundAt: now })).toBe(11_000);
        expect(nextPullDelay(now, now - 20_000, { confirmed: true, lastInboundAt: now })).toBe(PULL_TICK_MS);
    });
});
