import { withTimeFormat } from '../../../utils/a11y/timeFormat';
import * as i18n from '../../../i18n';

/**
 * The activity heatmap's pure model (Server Settings -> Insights). The server returns a 7 x 24 grid per metric in the
 * viewer's time zone (GET servers/:sid/insights/activity-heatmap); everything here is presentation: validating the
 * shape, shading, words, the busiest / quietest summaries and keyboard movement.
 *
 * `null` cells are the server's "fewer than 10" bucket (owner decision D14). They are NEVER a number here: they shade
 * as the quietest level, read as "fewer than 10", and count as 0 only when ranking windows (a quiet hour is quiet).
 */

export const HEATMAP_DAY_OPTIONS = [7, 14, 28] as const;
export type HeatmapDays = (typeof HEATMAP_DAY_OPTIONS)[number];
export type HeatMetric = 'messages' | 'joins';
export type HeatCell = number | null;
/** Row 0 = Monday ... row 6 = Sunday; column = local hour 0-23. */
export type HeatGrid = HeatCell[][];

export interface HeatmapResponse {
    days: HeatmapDays;
    tz: string;
    channel_id: string | null;
    from: string;
    to: string;
    min_cell: number;
    messages: HeatGrid;
    joins: HeatGrid | null;
    channels_counted: number;
}

export const DAY_LONG = [i18n.msg('Monday'), i18n.msg('Tuesday'), i18n.msg('Wednesday'), i18n.msg('Thursday'), i18n.msg('Friday'), i18n.msg('Saturday'), i18n.msg('Sunday')] as const;
export const DAY_SHORT = [i18n.msg('Mon'), i18n.msg('Tue'), i18n.msg('Wed'), i18n.msg('Thu'), i18n.msg('Fri'), i18n.msg('Sat'), i18n.msg('Sun')] as const;
/** Level 0 is the "fewer than 10" bucket; 1-4 are quartiles of this server's own exact cells. */
export const LEVEL_WORDS = ['quiet', 'light', 'steady', 'busy', 'busiest'] as const;
export const DEFAULT_MIN_CELL = 10;

const isGrid = (g: unknown): g is HeatGrid =>
    Array.isArray(g) && g.length === 7 && g.every(row => Array.isArray(row) && row.length === 24
        && row.every(v => v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 0)));

/** Shape check on the wire answer. A malformed answer is an ERROR, never an empty (all-zero) chart. */
export function parseHeatmap(data: unknown): HeatmapResponse | null {
    if (!data || typeof data !== 'object') return null;
    const d = data as Record<string, unknown>;
    if (!isGrid(d.messages)) return null;
    if (d.joins !== null && d.joins !== undefined && !isGrid(d.joins)) return null;
    if (typeof d.tz !== 'string' || !(HEATMAP_DAY_OPTIONS as readonly unknown[]).includes(d.days)) return null;
    return {
        days: d.days as HeatmapDays,
        tz: d.tz,
        channel_id: typeof d.channel_id === 'string' ? d.channel_id : null,
        from: typeof d.from === 'string' ? d.from : '',
        to: typeof d.to === 'string' ? d.to : '',
        min_cell: typeof d.min_cell === 'number' && d.min_cell > 0 ? d.min_cell : DEFAULT_MIN_CELL,
        messages: d.messages,
        joins: isGrid(d.joins) ? d.joins : null,
        channels_counted: typeof d.channels_counted === 'number' ? d.channels_counted : 0,
    };
}

/** True when every cell is in the low bucket (nothing to rank: the empty state). */
export const allLow = (g: HeatGrid): boolean => g.every(row => row.every(v => v === null));

/** Nearest-rank quantile over an ascending list. */
const quantile = (sorted: number[], p: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];

/**
 * Relative shading: low cells are level 0; exact cells split into four levels at this grid's own quartiles, so a
 * small server's chart reads as clearly as a big one's. With a single distinct value every exact cell is level 3.
 */
export function levelsFor(g: HeatGrid): number[][] {
    const vals = g.flat().filter((v): v is number => v !== null).sort((a, b) => a - b);
    if (vals.length === 0) return g.map(row => row.map(() => 0));
    if (vals[0] === vals[vals.length - 1]) return g.map(row => row.map(v => (v === null ? 0 : 3)));
    const t = [quantile(vals, 0.25), quantile(vals, 0.5), quantile(vals, 0.75)];
    const max = vals[vals.length - 1];
    return g.map(row => row.map(v => {
        if (v === null) return 0;
        if (v === max) return 4;
        return Math.min(4, 1 + t.filter(x => v > x).length);
    }));
}

/** "8 PM" or "20:00". */
export function hourText(h: number, hour12 = true): string {
    const hh = ((h % 24) + 24) % 24;
    if (!hour12) return `${String(hh).padStart(2, '0')}:00`;
    return (hh < 12 ? i18n.t('{value} AM', { value: ((hh + 11) % 12) + 1 }) : i18n.t('{value} PM', { value: ((hh + 11) % 12) + 1 }));
}

/** Axis label: "12a", "3p" in 12-hour locales, "00", "15" otherwise. */
export function axisHourText(h: number, hour12 = true): string {
    if (!hour12) return String(h).padStart(2, '0');
    return `${((h + 11) % 12) + 1}${h < 12 ? 'a' : 'p'}`;
}

/** "8–9 PM", "11 AM–12 PM", "11 PM–12 AM", or "20:00–22:00". `span` hours long. */
export function hourRangeText(start: number, span = 1, hour12 = true): string {
    const a = ((start % 24) + 24) % 24;
    const b = (a + span) % 24;
    if (!hour12) return `${hourText(a, false)}–${hourText(b, false)}`;
    const [an, am] = hourText(a).split(' ');
    const [bn, bm] = hourText(b).split(' ');
    return am === bm && a < b ? `${an}–${bn} ${bm}` : `${an} ${am}–${bn} ${bm}`;
}

const unit = (metric: HeatMetric, n: number) => (metric === 'messages' ? (n === 1 ? 'message' : 'messages') : (n === 1 ? 'new member' : 'new members'));

/** What one cell says, for the tooltip and the screen-reader label. */
export function cellWords(day: number, hour: number, value: HeatCell, level: number, metric: HeatMetric, hour12 = true, minCell = DEFAULT_MIN_CELL) {
    const when = `${i18n.tDynamic(DAY_LONG[day])} ${hourRangeText(hour, 1, hour12)}`;
    const amount = value === null ? `fewer than ${minCell} ${unit(metric, 2)}` : `${new Intl.NumberFormat().format(value)} ${unit(metric, value)}`;
    const word = LEVEL_WORDS[level] ?? LEVEL_WORDS[0];
    return { when, amount, word, label: `${when}: ${amount}, ${word}` };
}

const at = (g: HeatGrid, i: number): number => g[Math.floor(i / 24) % 7][i % 24] ?? 0;
const wrap = (i: number) => ((i % 168) + 168) % 168;

export interface PeakWindow { day: number; hour: number; span: 1 | 2; endDay: number; endHour: number }

/**
 * The busiest stretch: the single busiest hour, widened to two hours when an adjacent hour (either side, across
 * midnight too) has at least 60% of it. Ties go to the earliest in the week. Null when nothing is above the low bucket.
 */
export function peakWindow(g: HeatGrid): PeakWindow | null {
    let best = -1;
    let bestV = 0;
    for (let i = 0; i < 168; i++) if (at(g, i) > bestV) { bestV = at(g, i); best = i; }
    if (best < 0) return null;
    const prev = at(g, wrap(best - 1));
    const next = at(g, wrap(best + 1));
    let start = best;
    let span: 1 | 2 = 1;
    if (Math.max(prev, next) >= bestV * 0.6) {
        span = 2;
        if (prev > next) start = wrap(best - 1);
    }
    const end = wrap(start + span);
    return { day: Math.floor(start / 24), hour: start % 24, span, endDay: Math.floor(end / 24), endHour: end % 24 };
}

/** "Fri 8–10 PM", or "Sat 11 PM–Sun 1 AM" across midnight. */
export function peakText(p: PeakWindow, hour12 = true): string {
    const crosses = p.endDay !== p.day && p.endHour !== 0;
    if (!crosses) return `${i18n.tDynamic(DAY_SHORT[p.day])} ${hourRangeText(p.hour, p.span, hour12)}`;
    return `${i18n.tDynamic(DAY_SHORT[p.day])} ${hourText(p.hour, hour12)}–${i18n.tDynamic(DAY_SHORT[p.endDay])} ${hourText(p.endHour, hour12)}`;
}

export interface QuietStretch { start: number; length: number; allLow: boolean }

/**
 * The quietest stretch of the DAY (the same hours across the week): the `length`-hour window, wrapping midnight,
 * with the smallest weekly total. Low cells count as 0. Null when nothing at all is above the low bucket (no
 * pattern to read). Ties go to the earliest start hour.
 */
export function quietStretch(g: HeatGrid, length = 4): QuietStretch | null {
    if (allLow(g)) return null;
    const perHour = Array.from({ length: 24 }, (_, h) => g.reduce((s, row) => s + (row[h] ?? 0), 0));
    let best = 0;
    let bestSum = Infinity;
    for (let h = 0; h < 24; h++) {
        let s = 0;
        for (let k = 0; k < length; k++) s += perHour[(h + k) % 24];
        if (s < bestSum) { bestSum = s; best = h; }
    }
    let low = true;
    for (let k = 0; k < length; k++) for (let d = 0; d < 7; d++) if (g[d][(best + k) % 24] !== null) low = false;
    return { start: best, length, allLow: low };
}

export function quietText(q: QuietStretch, hour12 = true): string {
    return hourRangeText(q.start, q.length, hour12);
}

/** Roving focus inside the 7 x 24 grid. Returns the new cell index (day * 24 + hour), or null for an unhandled key. */
export function moveFocus(index: number, key: string): number | null {
    const day = Math.floor(index / 24);
    const hour = index % 24;
    switch (key) {
        case 'ArrowRight': return day * 24 + Math.min(23, hour + 1);
        case 'ArrowLeft': return day * 24 + Math.max(0, hour - 1);
        case 'ArrowDown': return Math.min(6, day + 1) * 24 + hour;
        case 'ArrowUp': return Math.max(0, day - 1) * 24 + hour;
        case 'Home': return day * 24;
        case 'End': return day * 24 + 23;
        case 'PageUp': return hour;
        case 'PageDown': return 6 * 24 + hour;
        default: return null;
    }
}

/** True when times show with AM / PM: Settings -> Accessibility -> Time format, else (Automatic) this locale. */
export function prefersHour12(locale?: string): boolean {
    try {
        const hc = new Intl.DateTimeFormat(locale, withTimeFormat({ hour: 'numeric' })).resolvedOptions().hourCycle;
        return hc === 'h11' || hc === 'h12';
    } catch {
        return true;
    }
}

/** The viewer's IANA zone, or UTC when the runtime cannot say. */
export function localTimeZone(): string {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
        return 'UTC';
    }
}

/** "Central Time" for America/Chicago where the runtime can name it; the zone id otherwise. */
export function timeZoneName(tz: string, locale?: string): string {
    try {
        const part = new Intl.DateTimeFormat(locale, { timeZone: tz, timeZoneName: 'longGeneric' }).formatToParts(new Date()).find(p => p.type === 'timeZoneName'); // time-format-ok: zone name only, no clock
        // A zone with no generic name comes back as a bare offset ("GMT+05:45"); the zone id reads better.
        if (part?.value && !/^(GMT|UTC)([+\-−]|$)/.test(part.value)) return part.value;
    } catch {
        /* fall through to the id */
    }
    if (/^(Etc\/)?(UTC|UCT|GMT|Zulu|Universal)$/i.test(tz)) return 'UTC';
    return tz.split('/').pop()!.replace(/_/g, ' ') + ' time';
}

/** Errors in the panel's own words. 400 UNKNOWN_TIME_ZONE is handled by the hook (it retries in UTC). */
export function heatmapErrorText(status: number | undefined, code?: string): string {
    if (status === 403) return i18n.t('You need the View audit log permission to see insights for this server.');
    if (status === 404) return i18n.t('That channel is not available any more.');
    if (status === 429) return i18n.t('Too many requests. Wait a minute, then try again.');
    if (status === 503 && code === 'INSIGHTS_TIMEOUT') return i18n.t('That took too long. Try a shorter range or one channel.');
    if (status === 400 && code === 'CHANNEL_NOT_COUNTED') return i18n.t('That channel is not counted. Only text channels other than the moderation log are.');
    return i18n.t('Insights did not load.');
}
