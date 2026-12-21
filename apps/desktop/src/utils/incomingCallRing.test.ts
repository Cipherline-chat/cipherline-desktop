import { describe, expect, it } from 'vitest';
import { callKnownEnded, isRingFresh, RING_FRESH_MS } from './incomingCallRing';

const NOW = Date.parse('2026-12-12T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe('isRingFresh', () => {
    it('rings for a call that just started', () => {
        expect(isRingFresh(ago(0), NOW)).toBe(true);
        expect(isRingFresh(ago(2_000), NOW)).toBe(true);
        expect(isRingFresh(ago(RING_FRESH_MS), NOW)).toBe(true);
    });
    it('does not ring for a call that started minutes ago (app opened late)', () => {
        expect(isRingFresh(ago(RING_FRESH_MS + 1), NOW)).toBe(false);
        expect(isRingFresh(ago(5 * 60_000), NOW)).toBe(false);
        expect(isRingFresh(ago(6 * 3600_000), NOW)).toBe(false);
    });
    it('tolerates a little clock skew, not a wildly future stamp', () => {
        expect(isRingFresh(ago(-60_000), NOW)).toBe(true);
        expect(isRingFresh(ago(-10 * 60_000), NOW)).toBe(false);
    });
    it('does not ring when the time is unknown or garbage', () => {
        for (const bad of [undefined, null, '', 'nope', NaN]) expect(isRingFresh(bad as never, NOW)).toBe(false);
    });
    it('accepts a numeric epoch', () => {
        expect(isRingFresh(NOW - 1000, NOW)).toBe(true);
        expect(isRingFresh(NOW - 400_000, NOW)).toBe(false);
    });
});

describe('callKnownEnded', () => {
    it('only a definite "not active" silences the ring', () => {
        expect(callKnownEnded({ active: false })).toBe(true);
        expect(callKnownEnded({ active: true })).toBe(false);
        expect(callKnownEnded(null)).toBe(false);
        expect(callKnownEnded(undefined)).toBe(false);
        expect(callKnownEnded({})).toBe(false);
    });
});
