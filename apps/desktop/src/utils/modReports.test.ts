import { describe, it, expect } from 'vitest';
import { ageLabel, untilLabel } from './modReports';

const NOW = Date.parse('2026-11-27T12:00:00Z');
const at = (ms: number) => new Date(NOW + ms).toISOString();

describe('untilLabel (a time in the FUTURE)', () => {
    it('counts forward in the same plain units as ageLabel counts back', () => {
        expect(untilLabel(at(7 * 86_400_000), NOW)).toBe('in 7 days');
        expect(untilLabel(at(3 * 3_600_000), NOW)).toBe('in 3 hours');
        expect(untilLabel(at(5 * 60_000), NOW)).toBe('in 5 minutes');
        expect(untilLabel(at(1 * 60_000), NOW)).toBe('in 1 minute');
    });
    it('is "soon" when it is under a minute away or already past, and empty for junk', () => {
        expect(untilLabel(at(20_000), NOW)).toBe('soon');
        expect(untilLabel(at(-5 * 60_000), NOW)).toBe('soon');
        expect(untilLabel('nope', NOW)).toBe('');
    });
    it('ageLabel clamps the future to "just now", which is why it cannot be used for this', () => {
        expect(ageLabel(at(7 * 86_400_000), NOW)).toBe('just now');
    });
});
