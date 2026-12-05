import { describe, expect, it } from 'vitest';
import { formatDate, formatDayTime, formatLeft, formatWhen, leftPhrase, nextTickMs, ringElapsed, untilPhrase } from './formatUntil';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
// A fixed local "now": 2026-11-27 15:01 in the machine's own zone, so same-day / other-day assertions hold in any timezone.
const NOW = new Date(2026, 10, 27, 15, 1, 0).getTime();
const at = (d: number, h: number, m: number) => new Date(2026, 10, d, h, m, 0).getTime();

describe('formatLeft: short figures that never read as a raw duration', () => {
    it.each([
        [0, 'now'], [-5, 'now'],
        [1, '1 s'], [12_000, '12 s'], [59_000, '59 s'],
        [60_000, '1:00'], [102_000, '1:42'], [119_000, '1:59'],
        [120_000, '2 min'], [39 * MIN, '39 min'], [59 * MIN, '59 min'],
        [60 * MIN, '1 h'], [2 * HOUR + 5 * MIN, '2 h 5 min'], [23 * HOUR, '23 h'],
        [DAY, '1 day'], [7 * DAY, '7 days'], [6 * DAY + 23 * HOUR, '7 days'],
    ])('%i ms -> %s', (ms, out) => { expect(formatLeft(ms)).toBe(out); });
    it('rounds a partial second up so the figure never reads 0 s while time remains', () => {
        expect(formatLeft(1)).toBe('1 s');
        expect(formatLeft(59_001)).toBe('1:00');
    });
});

describe('leftPhrase', () => {
    it('is "N left" under a day and "in N days" from a day up', () => {
        expect(leftPhrase(39 * MIN)).toBe('39 min left');
        expect(leftPhrase(23 * HOUR)).toBe('23 h left');
        expect(leftPhrase(DAY)).toBe('in 1 day');
        expect(leftPhrase(7 * DAY)).toBe('in 7 days');
        expect(leftPhrase(0)).toBe('now');
    });
});

describe('formatWhen: the viewer\'s own clock', () => {
    it('same day: just the time', () => {
        const s = formatWhen(at(27, 16, 40), NOW, 'en-US');
        expect(s).toMatch(/^4:40\s?PM$/);
    });
    it('another day: weekday, day, month and the time', () => {
        const s = formatWhen(new Date(2026, 11, 4, 15, 41).getTime(), new Date(2026, 11, 1).getTime(), 'en-US'); // Fri 4 Dec
        expect(s).toMatch(/Fri/);
        expect(s).toMatch(/at 3:41\s?PM$/);
    });
    it('never prints UTC or a raw duration', () => {
        for (const t of [at(27, 16, 40), at(30, 1, 5)]) expect(formatWhen(t, NOW, 'en-US')).not.toMatch(/UTC|GMT|\bs\b$/);
    });
    it('accepts a Date and an ISO string', () => {
        const d = new Date(at(27, 16, 40));
        expect(formatWhen(d, NOW, 'en-US')).toBe(formatWhen(d.toISOString(), NOW, 'en-US'));
    });
});

describe('formatDayTime / formatDate', () => {
    it('today reads "today at ..."; other days spell the day out', () => {
        expect(formatDayTime(at(27, 9, 5), NOW, 'en-US')).toMatch(/^today at 9:05\s?AM$/);
        expect(formatDayTime(at(30, 9, 5), NOW, 'en-US')).toMatch(/Mon.*at 9:05\s?AM$/);
    });
    it('a date has no time', () => {
        expect(formatDate(at(27, 9, 5), 'en-US')).toMatch(/^Fri,? Nov 27$|^Fri,? 27 Nov$/);
    });
});

describe('untilPhrase', () => {
    it('"until 4:40 PM · 39 min left"', () => {
        const t = NOW + 39 * MIN + 12_000;
        expect(untilPhrase(t, NOW, 'en-US')).toMatch(/^until .+ · 40 min left$/);
    });
    it('over a day: "in 7 days"', () => {
        expect(untilPhrase(NOW + 7 * DAY, NOW, 'en-US')).toMatch(/· in 7 days$/);
    });
});

describe('nextTickMs: every second under two minutes, then on the minute', () => {
    it('is 1 s at or under two minutes', () => {
        expect(nextTickMs(2 * MIN)).toBe(1000);
        expect(nextTickMs(45_000)).toBe(1000);
        expect(nextTickMs(1)).toBe(1000);
    });
    it('is zero when it is already over', () => { expect(nextTickMs(0)).toBe(0); expect(nextTickMs(-1)).toBe(0); });
    it('over two minutes: never later than the next minute boundary, never later than crossing under two minutes', () => {
        expect(nextTickMs(39 * MIN + 12_000)).toBe(12_000);
        expect(nextTickMs(39 * MIN)).toBe(MIN);
        expect(nextTickMs(2 * MIN + 30_000)).toBe(30_000);
        expect(nextTickMs(2 * MIN + 500)).toBe(500);
    });
    it('never spins faster than 250 ms', () => { expect(nextTickMs(2 * MIN + 10)).toBe(250); });
});

describe('ringElapsed', () => {
    it('drains from 0 to 1 and clamps', () => {
        expect(ringElapsed(HOUR, HOUR)).toBe(0);
        expect(ringElapsed(HOUR / 2, HOUR)).toBe(0.5);
        expect(ringElapsed(0, HOUR)).toBe(1);
        expect(ringElapsed(2 * HOUR, HOUR)).toBe(0);
        expect(ringElapsed(5, 0)).toBe(1);
    });
});
