import { describe, it, expect } from 'vitest';
import {
    DEFAULT_FILTERS, buildAuditParams, activeFilterChips, clearFilter, isFiltered, relativeTime, dayLabel, groupByDay, deletionDate,
    parseLocalDate, toLocalDateInput, type AuditFilterState,
} from './auditModel';

const NOW = new Date(2026, 10, 27, 15, 0, 0); // 27 Nov 2026, 15:00 local
const U = '22222222-2222-2222-2222-222222222222';
const lk = { categoryLabel: (x: string) => x.toUpperCase(), actorLabel: (x: string) => x.slice(2), memberLabel: (x: string) => x, channelLabel: (x: string) => `#${x}` };
const S = (o: Partial<AuditFilterState>): AuditFilterState => ({ ...DEFAULT_FILTERS, ...o });

describe('buildAuditParams', () => {
    it('sends nothing for the default state except what is asked (limit, cursor)', () => {
        expect(buildAuditParams(DEFAULT_FILTERS, NOW)).toEqual({});
        expect(buildAuditParams(DEFAULT_FILTERS, NOW, { limit: 40, cursor: 'c,1' })).toEqual({ limit: '40', before: 'c,1' });
    });

    it('maps every filter to the API parameter it is validated as', () => {
        const p = buildAuditParams(S({ view: 'moderation', who: 'automated', categories: ['members', 'safety'], actor: `u:${U}`, member: U, channel: U, q: '  wren  ' }), NOW);
        expect(p).toEqual({ view: 'moderation', automated: 'true', categories: 'members,safety', actor_user_id: U, target_user_id: U, channel_id: U, q: 'wren' });
    });

    it('People = automated=false, an automated actor is sent by its label', () => {
        expect(buildAuditParams(S({ who: 'people' }), NOW).automated).toBe('false');
        expect(buildAuditParams(S({ actor: 'l:Raid protection' }), NOW).actor_label).toBe('Raid protection');
    });

    it('date presets are relative to now; "Last 90 days" sends no bound (it is everything we keep)', () => {
        expect(buildAuditParams(S({ range: '90d' }), NOW).from).toBeUndefined();
        expect(new Date(buildAuditParams(S({ range: '7d' }), NOW).from).getTime()).toBe(NOW.getTime() - 7 * 86_400_000);
        expect(new Date(buildAuditParams(S({ range: 'today' }), NOW).from)).toEqual(new Date(2026, 10, 27));
    });

    it('custom dates use LOCAL midnight to the last millisecond of the end day (no UTC day shift)', () => {
        const p = buildAuditParams(S({ range: 'custom', from: '2026-11-20', to: '2026-11-22' }), NOW);
        expect(new Date(p.from)).toEqual(new Date(2026, 10, 20, 0, 0, 0, 0));
        expect(new Date(p.to)).toEqual(new Date(2026, 10, 22, 23, 59, 59, 999));
    });

    it('a malformed custom date is dropped, not sent', () => {
        expect(buildAuditParams(S({ range: 'custom', from: 'nope', to: '2026-02-31' }), NOW)).toEqual({});
    });

    it('the search is capped at 100 characters (the API limit)', () => {
        expect(buildAuditParams(S({ q: 'x'.repeat(300) }), NOW).q).toHaveLength(100);
    });
});

describe('local dates', () => {
    it('round-trips and rejects impossible dates', () => {
        expect(toLocalDateInput(parseLocalDate('2026-11-05')!)).toBe('2026-11-05');
        expect(parseLocalDate('2026-02-30')).toBeNull();
        expect(parseLocalDate('11/05/2026')).toBeNull();
    });
});

describe('active filter chips', () => {
    it('lists only what narrows the list, each clearable; view and who have their own controls', () => {
        const s = S({ view: 'moderation', who: 'people', categories: ['members'], member: 'Wren', q: 'spam', range: '7d' });
        const chips = activeFilterChips(s, lk);
        expect(chips.map(c => c.key)).toEqual(['categories', 'member', 'range', 'q']);
        expect(chips.find(c => c.key === 'q')!.label).toBe('“spam”');
        expect(clearFilter(s, 'categories').categories).toEqual([]);
        expect(clearFilter(s, 'range').range).toBe('90d');
        expect(activeFilterChips(S({}), lk)).toEqual([]);
    });
    it('isFiltered counts the view and the who switch too', () => {
        expect(isFiltered(DEFAULT_FILTERS)).toBe(false);
        expect(isFiltered(S({ view: 'settings' }))).toBe(true);
        expect(isFiltered(S({ who: 'automated' }))).toBe(true);
        expect(isFiltered(S({ q: 'x' }))).toBe(true);
    });
});

describe('time words', () => {
    const clock = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    it('relative for today, the clock time for earlier days', () => {
        expect(relativeTime(new Date(2026, 10, 27, 14, 59, 40), NOW, clock)).toBe('now');
        expect(relativeTime(new Date(2026, 10, 27, 14, 52, 0), NOW, clock)).toBe('8m');
        expect(relativeTime(new Date(2026, 10, 27, 13, 0, 0), NOW, clock)).toBe('2h');
        expect(relativeTime(new Date(2026, 10, 26, 23, 50, 0), NOW, clock)).toBe('23:50');
    });
    it('a future timestamp (clock skew) reads "now", never a negative', () => {
        expect(relativeTime(new Date(2026, 10, 27, 15, 0, 30), NOW, clock)).toBe('now');
    });
    const long = (d: Date) => d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    it('day labels', () => {
        expect(dayLabel(new Date(2026, 10, 27, 1), NOW, long)).toBe('Today');
        expect(dayLabel(new Date(2026, 10, 26, 23), NOW, long)).toBe('Yesterday');
        expect(dayLabel(new Date(2026, 10, 25, 10), NOW, long)).toBe('Wednesday 25 November');
    });
    it('groups consecutive items under one header per day, newest first, keeping order', () => {
        const items = [new Date(2026, 10, 27, 14), new Date(2026, 10, 27, 9), new Date(2026, 10, 26, 22), new Date(2026, 10, 25, 1)];
        const g = groupByDay(items, d => d, NOW, long);
        expect(g.map(x => [x.label, x.items.length])).toEqual([['Today', 2], ['Yesterday', 1], ['Wednesday 25 November', 1]]);
    });
    it('an entry is deleted 90 days after it was written', () => {
        expect(deletionDate(new Date(2026, 10, 27, 12)).getTime() - new Date(2026, 10, 27, 12).getTime()).toBe(90 * 86_400_000);
    });
});
