import { describe, it, expect } from 'vitest';
import { jitteredDelay, outageDialDelayMs, LONG_OUTAGE_MS, OUTAGE_DIAL_SPREAD_MS } from './netJitter';

describe('jitteredDelay', () => {
    it('spans [0.5, 1) x the delay', () => {
        expect(jitteredDelay(1000, () => 0)).toBe(500);
        expect(jitteredDelay(1000, () => 0.999999)).toBeLessThan(1000);
        for (let i = 0; i < 200; i++) {
            const d = jitteredDelay(30_000);
            expect(d).toBeGreaterThanOrEqual(15_000);
            expect(d).toBeLessThan(30_000);
        }
    });
});

describe('outageDialDelayMs', () => {
    it('dials at once after a brief blip', () => {
        expect(outageDialDelayMs(0, () => 0.9)).toBe(0);
        expect(outageDialDelayMs(LONG_OUTAGE_MS, () => 0.9)).toBe(0);
    });

    it('spreads dials over up to a second after a long outage', () => {
        expect(outageDialDelayMs(LONG_OUTAGE_MS + 1, () => 0)).toBe(0);
        expect(outageDialDelayMs(LONG_OUTAGE_MS + 1, () => 0.5)).toBe(OUTAGE_DIAL_SPREAD_MS / 2);
        expect(outageDialDelayMs(3_600_000, () => 0.999999)).toBeLessThan(OUTAGE_DIAL_SPREAD_MS);
    });
});
