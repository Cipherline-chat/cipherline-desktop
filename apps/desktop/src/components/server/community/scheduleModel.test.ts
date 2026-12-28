import { describe, it, expect } from 'vitest';
import {
    REFILL_BELOW, SERIES_QUEUE, blankSchedule, cancelWarning, cronFor, describeCron, describeSchedule, failureWords, firstOccurrences, fromAutomationLine, mapScheduleError, refillTimes, resolveOnce, scheduleProblems, scheduledChoiceLabel, scheduledTitle, toItems,
    type ScheduleDraft, type SchedList,
} from './scheduleModel';

describe('the builder picker label for a saved message', () => {
    it('shows the card title with the channel and time', () => {
        expect(scheduledChoiceLabel({ title: 'Weekly rules', body: 'x' }, '#rules', 'Fri 9:00 AM')).toBe('Weekly rules · #rules · Fri 9:00 AM');
        expect(scheduledChoiceLabel({ title: '', body: 'Be kind.' }, '#rules', 'Fri 9:00 AM')).toBe('Be kind. · #rules · Fri 9:00 AM');
    });
    it('falls back to "Untitled message" plus the schedule when this device has no card or the card is empty', () => {
        expect(scheduledChoiceLabel(null, '#rules', 'Fri 9:00 AM')).toBe('Untitled message · #rules · Fri 9:00 AM');
        expect(scheduledChoiceLabel({ title: ' ', body: '' }, '#rules', 'no time set')).toBe('Untitled message · #rules · no time set');
    });
});

const CHI = 'America/Chicago';
const draft = (over: Partial<ScheduleDraft> = {}): ScheduleDraft => ({ repeat: 'none', date: '2027-01-15', time: '09:00', tz: CHI, weekdays: [1], dom: 1, ...over });
const NOW = new Date('2026-03-01T12:00:00Z');
const iso = (d: Date) => d.toISOString();

describe('cronFor', () => {
    it.each<[Partial<ScheduleDraft>, string | null]>([
        [{ repeat: 'none' }, null],
        [{ repeat: 'daily' }, '0 9 * * *'],
        [{ repeat: 'weekdays', time: '17:30' }, '30 17 * * 1-5'],
        [{ repeat: 'weekly', weekdays: [5, 1, 1] }, '0 9 * * 1,5'],
        [{ repeat: 'weekly', weekdays: [] }, null],
        [{ repeat: 'monthly', dom: 15 }, '0 9 15 * *'],
        [{ repeat: 'monthly', dom: 31 }, null],
        [{ repeat: 'monthly', dom: 0 }, null],
        [{ repeat: 'daily', time: '25:00' }, null],
    ])('%j -> %j', (over, cron) => expect(cronFor(draft(over))).toBe(cron));
});

describe('a one-time message across clock changes', () => {
    it('an ordinary day', () => expect(iso(resolveOnce('2027-01-15', '09:00', CHI)!.at)).toBe('2027-01-15T15:00:00.000Z'));
    it('summer is one hour earlier in UTC', () => expect(iso(resolveOnce('2026-07-15', '09:00', CHI)!.at)).toBe('2026-07-15T14:00:00.000Z'));
    it('spring gap: 02:30 does not exist on 2026-03-08; it is flagged and resolves where the shared rule (the one the server checks with) puts it', () => {
        const r = resolveOnce('2026-03-08', '02:30', CHI)!;
        expect(r.adjusted).toBe(true);
        // The shared localToUtc maps a skipped time to the hour BEFORE the gap (01:30 CST = 07:30Z), not after it as its comment says.
        expect(iso(r.at)).toBe('2026-03-08T07:30:00.000Z');
        expect(resolveOnce('2026-03-08', '03:30', CHI)!.adjusted).toBe(false);
    });
    it('autumn repeat: 01:30 on 2026-11-01 happens twice and the first one is used', () => {
        const r = resolveOnce('2026-11-01', '01:30', CHI)!;
        expect(r.adjusted).toBe(false);
        expect(iso(r.at)).toBe('2026-11-01T06:30:00.000Z');
    });
    it('Europe: the same wall time before and after the last Sunday of March', () => {
        expect(iso(resolveOnce('2026-03-28', '09:00', 'Europe/Berlin')!.at)).toBe('2026-03-28T08:00:00.000Z');
        expect(iso(resolveOnce('2026-03-29', '09:00', 'Europe/Berlin')!.at)).toBe('2026-03-29T07:00:00.000Z');
    });
    it('a zone with no daylight saving never moves', () => {
        expect(iso(resolveOnce('2026-03-08', '09:00', 'Asia/Kolkata')!.at)).toBe('2026-03-08T03:30:00.000Z');
        expect(iso(resolveOnce('2026-11-01', '09:00', 'Asia/Kolkata')!.at)).toBe('2026-11-01T03:30:00.000Z');
    });
    it.each([['2026-02-30', '09:00'], ['nope', '09:00'], ['2026-03-01', '9am'], ['2026-03-01', '24:00']])('%s %s is not a time', (d, t) => expect(resolveOnce(d, t, CHI)).toBeNull());
    it('an unknown zone', () => expect(resolveOnce('2026-03-01', '09:00', 'Mars/Olympus')).toBeNull());
});

describe('a daily repeat keeps its local time across the spring change', () => {
    it('09:00 Chicago is 15:00Z before 2026-03-08 and 14:00Z after', () => {
        const t = firstOccurrences(draft({ repeat: 'daily', date: '2026-03-06' }), NOW, 5).map(iso);
        expect(t).toEqual(['2026-03-06T15:00:00.000Z', '2026-03-07T15:00:00.000Z', '2026-03-08T14:00:00.000Z', '2026-03-09T14:00:00.000Z', '2026-03-10T14:00:00.000Z']);
    });
    it('and back across the autumn change', () => {
        const t = firstOccurrences(draft({ repeat: 'daily', date: '2026-10-30' }), new Date('2026-10-01T00:00:00Z'), 4).map(iso);
        expect(t).toEqual(['2026-10-30T14:00:00.000Z', '2026-10-31T14:00:00.000Z', '2026-11-01T15:00:00.000Z', '2026-11-02T15:00:00.000Z']);
    });
    it('a repeat starts on or after the chosen day and never in the past', () => {
        const t = firstOccurrences(draft({ repeat: 'daily', date: '2026-02-01' }), NOW, 2);
        expect(t[0].getTime()).toBeGreaterThan(NOW.getTime());
        expect(iso(t[0])).toBe('2026-03-01T15:00:00.000Z');
    });
    it('weekdays skip the weekend', () => {
        const t = firstOccurrences(draft({ repeat: 'weekdays', date: '2026-03-06' }), NOW, 3).map(iso);
        expect(t).toEqual(['2026-03-06T15:00:00.000Z', '2026-03-09T14:00:00.000Z', '2026-03-10T14:00:00.000Z']);
    });
    it('monthly on the 15th', () => {
        expect(firstOccurrences(draft({ repeat: 'monthly', dom: 15, date: '2026-03-01' }), NOW, 2).map(iso)).toEqual(['2026-03-15T14:00:00.000Z', '2026-04-15T14:00:00.000Z']);
    });
});

describe('scheduleProblems', () => {
    it('a good future time is ready', () => expect(scheduleProblems(draft(), NOW)).toEqual([]));
    it('too soon / in the past', () => {
        expect(scheduleProblems(draft({ date: '2026-03-01', time: '06:00' }), NOW)[0]).toMatch(/at least a minute/);
        expect(scheduleProblems(draft({ date: '2020-01-01' }), NOW)[0]).toMatch(/at least a minute/);
    });
    it('more than a year ahead', () => expect(scheduleProblems(draft({ date: '2028-06-01' }), NOW)[0]).toMatch(/a year ahead/));
    it('the one-year edge: 366 days ok, 367 not', () => {
        expect(scheduleProblems(draft({ date: '2027-03-01', time: '05:00' }), NOW)).toEqual([]);
        expect(scheduleProblems(draft({ date: '2027-03-03' }), NOW)[0]).toMatch(/a year ahead/);
    });
    it('bad parts are named', () => {
        expect(scheduleProblems(draft({ tz: 'Mars/Olympus' }), NOW)).toEqual(['Choose a time zone.']);
        expect(scheduleProblems(draft({ time: '' }), NOW)).toContain('Choose a time like 09:00.');
        expect(scheduleProblems(draft({ date: '' }), NOW)).toContain('Choose a date.');
        expect(scheduleProblems(draft({ repeat: 'weekly', weekdays: [] }), NOW)).toEqual(['Choose at least one day of the week.']);
        expect(scheduleProblems(draft({ repeat: 'monthly', dom: 31 }), NOW)).toEqual(['Choose a day of the month from 1 to 28.']);
    });
    it('a repeat that is valid has no problem', () => expect(scheduleProblems(draft({ repeat: 'weekly', weekdays: [1, 5] }), NOW)).toEqual([]));
});

describe('refill planning', () => {
    const series = { cron: '0 9 * * *', tz: CHI };
    it('an empty queue is filled to the full size, starting after now', () => {
        const t = refillTimes(series, [], NOW);
        expect(t).toHaveLength(SERIES_QUEUE);
        expect(t[0].getTime()).toBeGreaterThan(NOW.getTime());
    });
    it('a queue of 3 is topped up with exactly the missing ones, after the last queued', () => {
        const pending = refillTimes(series, [], NOW, 3);
        const add = refillTimes(series, pending, NOW);
        expect(add).toHaveLength(SERIES_QUEUE - 3);
        expect(add[0].getTime()).toBeGreaterThan(pending[2].getTime());
        const all = [...pending, ...add].map(iso);
        expect(new Set(all).size).toBe(SERIES_QUEUE);
    });
    it('a full queue needs nothing', () => expect(refillTimes(series, refillTimes(series, [], NOW), NOW)).toEqual([]));
    it('the added times keep 09:00 local across the autumn change', () => {
        const t = refillTimes(series, [], new Date('2026-10-28T12:00:00Z'));
        const byDay = Object.fromEntries(t.map(x => [x.toISOString().slice(0, 10), x.toISOString().slice(11, 16)]));
        expect(byDay['2026-10-31']).toBe('14:00');
        expect(byDay['2026-11-02']).toBe('15:00');
    });
    it('a queue that already ends in the far future is topped up after it, not from now', () => {
        const far = [new Date('2026-06-01T14:00:00Z')];
        expect(refillTimes(series, far, NOW, 3)[0].getTime()).toBeGreaterThan(far[0].getTime());
    });
});

describe('titles and the automations that post a message', () => {
    it('the title is the card name, else the start of its text, else a plain fallback', () => {
        expect(scheduledTitle({ title: '  Weekly   rules ', body: 'x' })).toBe('Weekly rules');
        expect(scheduledTitle({ title: '', body: 'Be kind to each other.' })).toBe('Be kind to each other.');
        expect(scheduledTitle({ title: '', body: 'a'.repeat(100) }, 20)).toBe(`${'a'.repeat(19)}\u2026`);
        expect(scheduledTitle(null)).toBe('Scheduled message');
        expect(scheduledTitle({ title: ' ', body: ' ' })).toBe('Scheduled message');
    });
    it('a row an automation posts says so, and cancelling it warns that the automation will stop', () => {
        expect(fromAutomationLine([{ id: 'a1', name: 'Weekly rules' }])).toBe('From automation: Weekly rules');
        expect(fromAutomationLine([{ id: 'a1', name: 'A' }, { id: 'a2', name: 'B' }])).toBe('From automation: A, B');
        expect(fromAutomationLine([])).toBeNull();
        expect(fromAutomationLine(undefined)).toBeNull();
        expect(cancelWarning([{ id: 'a1', name: 'Weekly rules' }])).toBe('The automation "Weekly rules" posts this message. If you cancel it, that automation will stop posting it.');
        expect(cancelWarning([{ id: 'a1', name: 'A' }, { id: 'a2', name: 'B' }])).toMatch(/"A", "B".*will stop posting it/);
        expect(cancelWarning([])).toBeNull();
    });
    it('items carry the automations of their row (a series gets its own)', () => {
        const list: SchedList = {
            pending_migration: false, refill_below: REFILL_BELOW,
            messages: [{ id: 'm1', channel_id: 'c', series_id: null, release_at: '2026-03-05T15:00:00Z', status: 'pending', automations: [{ id: 'a1', name: 'Weekly rules' }] }],
            series: [{ id: 's1', channel_id: 'c', cron: '0 9 * * 1', tz: 'UTC', paused: false, remaining: 9, automations: [{ id: 'a2', name: 'Monday' }] }],
        };
        const items = toItems(list, NOW);
        expect(items.find(i => i.id === 'm1')?.automations).toEqual([{ id: 'a1', name: 'Weekly rules' }]);
        expect(items.find(i => i.id === 's1')?.automations).toEqual([{ id: 'a2', name: 'Monday' }]);
    });
});

describe('the list as people read it', () => {
    const base: SchedList = {
        pending_migration: false,
        messages: [
            { id: 'm1', channel_id: 'c1', series_id: null, release_at: '2026-03-05T15:00:00Z', status: 'pending' },
            { id: 'm2', channel_id: 'c1', series_id: null, release_at: '2026-03-02T15:00:00Z', status: 'failed', failure_code: 'SENDER_DEVICE_GONE' },
            { id: 's1a', channel_id: 'c2', series_id: 's1', release_at: '2026-03-03T15:00:00Z', status: 'pending' },
            { id: 's1b', channel_id: 'c2', series_id: 's1', release_at: '2026-03-04T15:00:00Z', status: 'pending' },
        ],
        series: [{ id: 's1', channel_id: 'c2', cron: '0 9 * * 1,5', tz: CHI, paused: false, remaining: 2 }],
        refill_below: REFILL_BELOW,
    };
    it('one-offs and series, soonest first, with a series marked low under the threshold', () => {
        const items = toItems(base, NOW);
        expect(items.map(i => i.id)).toEqual(['m2', 's1', 'm1']);
        const s = items.find(i => i.id === 's1')!;
        expect(s).toMatchObject({ kind: 'series', remaining: 2, low: true, label: 'Every Monday and Friday at 9:00 AM (America/Chicago)' });
        expect(s.next?.toISOString()).toBe('2026-03-03T15:00:00.000Z');
        expect(items.find(i => i.id === 'm2')?.failed).toBe(true);
    });
    it('a paused series is not "low"', () => expect(toItems({ ...base, series: [{ ...base.series[0], paused: true, remaining: 0 }] }, NOW).find(i => i.id === 's1')?.low).toBe(false));
    it('rows we wrote are said in words; others are shown as written', () => {
        expect(describeCron('30 17 * * 1-5', 'UTC')).toBe('Every weekday at 5:30 PM (UTC)');
        expect(describeCron('0 9 15 * *', 'UTC')).toBe('On day 15 of every month at 9:00 AM (UTC)');
        expect(describeCron('*/5 * * * *', 'UTC')).toBe('*/5 * * * * (UTC)');
    });
    it('the sentence for a draft', () => {
        expect(describeSchedule(draft({ repeat: 'daily' }))).toBe('Every day at 9:00 AM (America/Chicago)');
        expect(describeSchedule(draft({ repeat: 'weekly', weekdays: [0, 6, 3] }))).toBe('Every Wednesday, Saturday and Sunday at 9:00 AM (America/Chicago)');
    });
});

describe('errors', () => {
    const http = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });
    it.each([
        ['RELEASE_IN_PAST', 'invalid', /too soon/], ['RELEASE_TOO_FAR', 'invalid', /a year ahead/], ['NOT_A_RUN_TIME', 'invalid', /time zone/], ['SCHEDULE_CAP', 'cap', /most scheduled/], ['MIGRATION_PENDING', 'pending', /aren't switched on/],
    ])('%s', (code, kind, re) => { const m = mapScheduleError(http(409, { code })); expect(m.kind).toBe(kind); expect(m.message).toMatch(re); });
    it('SCHEDULE uses the server sentence', () => expect(mapScheduleError(http(400, { code: 'SCHEDULE', message: 'minimum interval is one hour' })).message).toBe('minimum interval is one hour'));
    it('404 and 403 and a network failure', () => {
        expect(mapScheduleError(http(404)).kind).toBe('not_found');
        expect(mapScheduleError(http(403)).kind).toBe('forbidden');
        expect(mapScheduleError(new Error('Network Error')).message).toMatch(/did not schedule/);
    });
    it('failure words', () => {
        expect(failureWords('SENDER_LOST_PERMISSION')).toMatch(/can no longer post/);
        expect(failureWords('SOMETHING_NEW')).toBe('It could not be posted.');
        expect(failureWords(null)).toBe('It could not be posted.');
    });
});

describe('blankSchedule', () => {
    it('suggests a time the form accepts at every minute of an hour', () => {
        for (let m = 0; m < 60; m++) {
            const now = new Date(Date.UTC(2026, 6, 15, 14, m, 59));
            const b = blankSchedule(now, CHI);
            expect(scheduleProblems(b, now), `minute ${m}`).toEqual([]);
        }
    });
    it('starts an hour from now on the hour in the given zone', () => {
        const b = blankSchedule(new Date('2026-07-15T14:20:00Z'), CHI);
        expect(b).toMatchObject({ repeat: 'none', date: '2026-07-15', time: '10:00', tz: CHI });
    });
});
