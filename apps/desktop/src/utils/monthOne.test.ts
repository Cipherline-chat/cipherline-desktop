import { describe, expect, it } from 'vitest';
import { MONTH_ONE_COPY, MONTH_ONE_EFFECT, MONTH_ONE_SEASON, claimDeadline, claimStillOpen, decideMonthOne } from './monthOne';
import { PROFILE_EFFECTS, isSeasonOpenLocal, seasonStatus, unlockHint } from './profileCosmetics';
import { EFFECT_PROGRAMS } from '../components/cosmetics/effects/programs';

const at = (iso: string) => Date.parse(iso);

describe('Month One: when it is offered', () => {
    it('only on Dec 14 2026, midnight to midnight US Central', () => {
        expect(decideMonthOne(at('2026-12-14T05:59:59Z'), [], false)).toBe('not-today');   // 11:59:59 PM Dec 13 CST
        expect(decideMonthOne(at('2026-12-14T06:00:00Z'), [], false)).toBe('offer');       // midnight CST
        expect(decideMonthOne(at('2026-12-15T05:59:59Z'), [], false)).toBe('offer');       // 11:59:59 PM Dec 14 CST
        expect(decideMonthOne(at('2026-12-15T06:00:00Z'), [], false)).toBe('not-today');
    });
    it('claimed on ANY device beats everything; "Not now" holds on this device', () => {
        const noon = at('2026-12-14T18:00:00Z');
        expect(decideMonthOne(noon, [MONTH_ONE_SEASON], false)).toBe('claimed');
        expect(decideMonthOne(noon, ['halloween-2026', MONTH_ONE_SEASON], true)).toBe('claimed');
        expect(decideMonthOne(noon, ['halloween-2026'], true)).toBe('dismissed');
        expect(decideMonthOne(noon, null, false)).toBe('offer');
    });
    it('a card opened before midnight can still be claimed for an hour (the server grace)', () => {
        expect(claimStillOpen(at('2026-12-15T06:30:00Z'))).toBe(true);
        expect(claimStillOpen(at('2026-12-15T07:00:00Z'))).toBe(false);
        expect(claimStillOpen(at('2026-12-14T05:00:00Z'))).toBe(false);
    });
    it('the picker follows the same fixed instants, not the device calendar', () => {
        expect(isSeasonOpenLocal(MONTH_ONE_SEASON, new Date('2026-12-14T05:00:00Z'))).toBe(false);
        expect(isSeasonOpenLocal(MONTH_ONE_SEASON, new Date('2026-12-14T12:00:00Z'))).toBe(true);
        expect(seasonStatus(MONTH_ONE_SEASON, new Date('2026-12-10T00:00:00Z'))).toBe('upcoming');
        expect(seasonStatus(MONTH_ONE_SEASON, new Date('2026-12-16T00:00:00Z'))).toBe('over');
        const item = PROFILE_EFFECTS.find(e => e.id === MONTH_ONE_EFFECT)!;
        expect(unlockHint(item.rule, new Set(), 0, new Date('2026-12-14T12:00:00Z'))).toMatch(/one-month birthday: free to claim until/);
    });
    it('the effect exists, follows the pointer, and the copy is the copy', () => {
        expect(EFFECT_PROGRAMS[MONTH_ONE_EFFECT]?.pointer).toBe(true);
        expect(MONTH_ONE_COPY.title).toBe('Cipherline is 1 month old!');
    });
});

describe('Month One: "until ... tonight" is only said where it is true', () => {
    // 10:00 AM CT on the day = 16:00Z.
    const DAY = Date.parse('2026-12-14T16:00:00Z');
    const en = (timeZone: string, now = DAY) => claimDeadline(now, { timeZone, locale: 'en-US' });

    it('US Central: 11:59 PM tonight', () => {
        expect(en('America/Chicago')).toEqual({ until: '11:59 PM', tonight: true });
    });
    it('US Eastern: past midnight, so the weekday and no "tonight"', () => {
        expect(en('America/New_York')).toEqual({ until: 'Tue 12:59 AM', tonight: false });
    });
    it('Paris: next morning, weekday and no "tonight"', () => {
        expect(en('Europe/Paris')).toEqual({ until: 'Tue 6:59 AM', tonight: false });
    });
    it('Tokyo: next afternoon, weekday and no "tonight"', () => {
        expect(en('Asia/Tokyo')).toEqual({ until: 'Tue 2:59 PM', tonight: false });
    });
    it('Los Angeles: 9:59 PM tonight', () => {
        expect(en('America/Los_Angeles')).toEqual({ until: '9:59 PM', tonight: true });
    });
    it('evening hour but on a different day than now is not "tonight"', () => {
        // Honolulu: last minute is 7:59 PM Mon; opened late Sunday local (Mon 06:30Z) -> different day.
        expect(en('Pacific/Honolulu', Date.parse('2026-12-14T06:30:00Z'))).toEqual({ until: 'Mon 7:59 PM', tonight: false });
        expect(en('Pacific/Honolulu')).toEqual({ until: '7:59 PM', tonight: true });
    });
});
