import { describe, it, expect } from 'vitest';
// easterEggs first: this is the import order that hit a cycle ("EGG_IDS before initialization").
import { costumeFor } from './easterEggs';
import { isChristmas } from './christmasDay';
import { CHRISTMAS_SEASON, decideChristmas } from './christmas';

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h);

describe('Christmas', () => {
    it('hat, snow and greeting: 24 to 26 December only', () => {
        expect([23, 24, 25, 26, 27].map((d) => isChristmas(at(2026, 12, d)))).toEqual([false, true, true, true, false]);
        expect(costumeFor(at(2026, 12, 25))).toBe('santa');
        expect(costumeFor(at(2026, 12, 31))).toBe('party');
    });
    it('the claim card: through New Year’s Eve, never once claimed or dismissed', () => {
        const decide = (d: Date, claims: string[] = [], no = false) => decideChristmas(d.getTime(), claims, no);
        expect(decide(at(2026, 12, 23, 23))).toBe('not-now');
        expect(decide(at(2026, 12, 24, 0))).toBe('offer');
        expect(decide(at(2026, 12, 31, 23))).toBe('offer');
        expect(decide(at(2027, 1, 1, 0))).toBe('not-now');
        expect(decide(at(2026, 12, 25), [CHRISTMAS_SEASON])).toBe('claimed');
        expect(decide(at(2026, 12, 25), [], true)).toBe('dismissed');
    });
});
