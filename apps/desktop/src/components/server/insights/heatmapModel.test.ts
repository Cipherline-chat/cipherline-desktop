import { describe, it, expect } from 'vitest';
import {
    allLow, axisHourText, cellWords, timeZoneName, heatmapErrorText, hourRangeText, hourText, levelsFor, moveFocus, parseHeatmap, peakText, peakWindow, quietStretch, quietText,
    type HeatGrid,
} from './heatmapModel';

const empty = (): HeatGrid => Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => null as number | null));
const withCells = (cells: Array<[number, number, number | null]>): HeatGrid => {
    const g = empty();
    for (const [d, h, v] of cells) g[d][h] = v;
    return g;
};
const wire = (over: Record<string, unknown> = {}) => ({
    days: 28, tz: 'America/Chicago', channel_id: null, from: '2026-10-31T12:00:00.000Z', to: '2026-11-28T12:00:00.000Z', min_cell: 10,
    messages: empty(), joins: empty(), channels_counted: 3, ...over,
});

describe('parseHeatmap: a malformed answer is an error, never an empty chart', () => {
    it('accepts the documented shape', () => {
        const p = parseHeatmap(wire({ messages: withCells([[4, 20, 140]]) }));
        expect(p?.messages[4][20]).toBe(140);
        expect(p?.joins).not.toBeNull();
        expect(p?.channels_counted).toBe(3);
    });

    it('accepts joins: null (a channel filter)', () => {
        expect(parseHeatmap(wire({ joins: null }))?.joins).toBeNull();
    });

    it.each([
        ['no body', null],
        ['a string', 'oops'],
        ['6 rows', wire({ messages: empty().slice(0, 6) })],
        ['a 23-hour row', wire({ messages: [...empty().slice(0, 6), Array(23).fill(null)] })],
        ['a negative count', wire({ messages: withCells([[0, 0, -1]]) })],
        ['a fractional count', wire({ messages: withCells([[0, 0, 1.5]]) })],
        ['a string count', wire({ messages: withCells([[0, 0, '12' as unknown as number]]) })],
        ['a broken joins grid', wire({ joins: [[1]] })],
        ['a range that is not offered', wire({ days: 90 })],
        ['no zone', wire({ tz: undefined })],
    ])('rejects %s', (_l, body) => {
        expect(parseHeatmap(body)).toBeNull();
    });
});

describe('levelsFor: relative shading', () => {
    it('low cells are level 0, the busiest exact cell is level 4, the rest split at quartiles', () => {
        const g = withCells([[0, 0, 10], [0, 1, 20], [0, 2, 30], [0, 3, 40], [0, 4, 50], [0, 5, 60], [0, 6, 70], [0, 7, 80], [1, 0, null]]);
        const l = levelsFor(g);
        expect(l[1][0]).toBe(0);
        expect(l[6][23]).toBe(0);
        expect(l[0][7]).toBe(4);
        expect(l[0][0]).toBe(1);
        expect(l[0][1]).toBe(1);
        expect(l[0][2]).toBe(2);
        expect(l[0][4]).toBe(3);
        // Monotone: a bigger count never shades lighter.
        for (let h = 1; h < 8; h++) expect(l[0][h]).toBeGreaterThanOrEqual(l[0][h - 1]);
    });

    it('a single distinct value shades every exact cell the same (level 3), low cells stay 0', () => {
        const l = levelsFor(withCells([[2, 2, 12], [3, 3, 12]]));
        expect(l[2][2]).toBe(3);
        expect(l[3][3]).toBe(3);
        expect(l[0][0]).toBe(0);
    });

    it('an all-low grid is all level 0 and reads as empty', () => {
        expect(levelsFor(empty()).flat().every(v => v === 0)).toBe(true);
        expect(allLow(empty())).toBe(true);
        expect(allLow(withCells([[0, 0, 10]]))).toBe(false);
    });
});

describe('local-time words', () => {
    it('hours, 12-hour and 24-hour', () => {
        expect([0, 1, 11, 12, 13, 23].map(h => hourText(h))).toEqual(['12 AM', '1 AM', '11 AM', '12 PM', '1 PM', '11 PM']);
        expect(hourText(20, false)).toBe('20:00');
        expect([0, 3, 12, 15].map(h => axisHourText(h))).toEqual(['12a', '3a', '12p', '3p']);
        expect(axisHourText(15, false)).toBe('15');
    });

    it('ranges share the AM/PM when they can and spell it out across noon and midnight', () => {
        expect(hourRangeText(20)).toBe('8–9 PM');
        expect(hourRangeText(20, 2)).toBe('8–10 PM');
        expect(hourRangeText(11)).toBe('11 AM–12 PM');
        expect(hourRangeText(23)).toBe('11 PM–12 AM');
        expect(hourRangeText(22, 4)).toBe('10 PM–2 AM');
        expect(hourRangeText(3, 4)).toBe('3–7 AM');
        expect(hourRangeText(20, 1, false)).toBe('20:00–21:00');
    });

    it('a cell says when, how many (only at 10 or more) and how busy', () => {
        expect(cellWords(1, 20, 42, 3, 'messages').label).toBe('Tuesday 8–9 PM: 42 messages, busy');
        expect(cellWords(1, 3, null, 0, 'messages').label).toBe('Tuesday 3–4 AM: fewer than 10 messages, quiet');
        expect(cellWords(5, 15, 12, 4, 'joins').label).toBe('Saturday 3–4 PM: 12 new members, busiest');
        expect(cellWords(6, 0, null, 0, 'joins').amount).toBe('fewer than 10 new members');
        expect(cellWords(0, 9, 1200, 2, 'messages').amount).toBe(`${new Intl.NumberFormat().format(1200)} messages`);
    });
});

describe('peakWindow: the busiest stretch', () => {
    it('widens to two hours when the neighbour has at least 60% of the peak', () => {
        const p = peakWindow(withCells([[4, 20, 100], [4, 21, 70], [4, 19, 20]]))!;
        expect(peakText(p)).toBe('Fri 8–10 PM');
    });

    it('widens to the EARLIER hour when that neighbour is the bigger one', () => {
        expect(peakText(peakWindow(withCells([[4, 20, 100], [4, 19, 90], [4, 21, 61]]))!)).toBe('Fri 7–9 PM');
    });

    it('stays one hour when no neighbour comes close', () => {
        expect(peakText(peakWindow(withCells([[2, 9, 100], [2, 10, 40]]))!)).toBe('Wed 9–10 AM');
    });

    it('crosses midnight into the next day, and Sunday night into Monday', () => {
        expect(peakText(peakWindow(withCells([[5, 23, 100], [6, 0, 90]]))!)).toBe('Sat 11 PM–Sun 1 AM');
        expect(peakText(peakWindow(withCells([[6, 23, 100], [0, 0, 80]]))!)).toBe('Sun 11 PM–Mon 1 AM');
        expect(peakText(peakWindow(withCells([[4, 22, 70], [4, 23, 100]]))!)).toBe('Fri 10 PM–12 AM');
    });

    it('ties go to the earliest in the week; nothing above the low bucket gives no peak', () => {
        expect(peakText(peakWindow(withCells([[3, 8, 50], [1, 8, 50]]))!)).toBe('Tue 8–9 AM');
        expect(peakWindow(empty())).toBeNull();
    });
});

describe('quietStretch: when to plan coverage', () => {
    it('finds the 4-hour stretch of the day with the smallest weekly total, wrapping midnight', () => {
        const g = empty();
        for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) g[d][h] = (h >= 2 && h < 6) ? null : 50;
        const q = quietStretch(g)!;
        expect(quietText(q)).toBe('2–6 AM');
        expect(q.allLow).toBe(true);
        const w = empty();
        for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) w[d][h] = (h >= 22 || h < 2) ? 10 : 80;
        expect(quietText(quietStretch(w)!)).toBe('10 PM–2 AM');
    });

    it('counts low cells as 0 (a quiet hour is quiet) and needs at least some data', () => {
        expect(quietStretch(empty())).toBeNull();
        const q = quietStretch(withCells([[0, 12, 30]]))!;
        expect(q.start).toBe(0);
    });
});

describe('moveFocus: keyboard movement inside the 7 x 24 grid', () => {
    it('arrows move one cell and stop at the edges', () => {
        expect(moveFocus(0, 'ArrowRight')).toBe(1);
        expect(moveFocus(23, 'ArrowRight')).toBe(23);
        expect(moveFocus(0, 'ArrowLeft')).toBe(0);
        expect(moveFocus(5, 'ArrowDown')).toBe(29);
        expect(moveFocus(6 * 24 + 5, 'ArrowDown')).toBe(6 * 24 + 5);
        expect(moveFocus(29, 'ArrowUp')).toBe(5);
        expect(moveFocus(5, 'ArrowUp')).toBe(5);
    });

    it('Home / End go to the row ends, PageUp / PageDown to Monday / Sunday', () => {
        expect(moveFocus(30, 'Home')).toBe(24);
        expect(moveFocus(30, 'End')).toBe(47);
        expect(moveFocus(30, 'PageUp')).toBe(6);
        expect(moveFocus(30, 'PageDown')).toBe(150);
        expect(moveFocus(30, 'Enter')).toBeNull();
    });
});

describe('timeZoneName', () => {
    it('names a zone in words where the runtime can, and never as a bare offset', () => {
        expect(timeZoneName('America/Chicago', 'en-US')).toBe('Central Time');
        expect(timeZoneName('UTC', 'en-US')).toBe('UTC');
        expect(timeZoneName('Etc/UTC', 'en-US')).toBe('UTC');
        expect(timeZoneName('Not/A_Zone', 'en-US')).toBe('A Zone time');
        // offset-only zones come back from Intl as "GMT+05:00" / "GMT-03:00": the id reads better
        expect(timeZoneName('Etc/GMT-5', 'en-US')).toBe('GMT-5 time');
        expect(timeZoneName('Etc/GMT+3', 'en-US')).toBe('GMT+3 time');
    });
});

describe('errors', () => {
    it('says what happened in plain words', () => {
        expect(heatmapErrorText(403)).toMatch(/View audit log/);
        expect(heatmapErrorText(429)).toMatch(/Too many requests/);
        expect(heatmapErrorText(503, 'INSIGHTS_TIMEOUT')).toMatch(/shorter range/);
        expect(heatmapErrorText(400, 'CHANNEL_NOT_COUNTED')).toMatch(/not counted/);
        expect(heatmapErrorText(undefined)).toBe('Insights did not load.');
    });
});
