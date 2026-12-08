import { nextScheduleRuns } from '@cipherline/shared';
import { formatClock } from '../../../utils/a11y/timeFormat';
import { msg, t } from '../../../i18n';

// A schedule read aloud. Lives in its own file so both the list summaries (automationsModel) and the builder (automationBuilderModel) use it.

export type CronMode = 'hourly' | 'daily' | 'weekly' | 'custom';
export interface CronParts { mode: CronMode; hour: number; minute: number; dow: number }
const digits = (s: string): number | null => (/^\d{1,2}$/.test(s) ? Number(s) : null);
export function partsFromCron(cron: string): CronParts {
    const f2 = cron.trim().split(/\s+/);
    const base: CronParts = { mode: 'custom', hour: 9, minute: 0, dow: 1 };
    if (f2.length !== 5 || f2[2] !== '*' || f2[3] !== '*') return base;
    const m = digits(f2[0]), h = digits(f2[1]);
    if (m !== null && m <= 59 && f2[1] === '*' && f2[4] === '*') return { ...base, mode: 'hourly', minute: m };
    if (m === null || h === null || m > 59 || h > 23) return base;
    if (f2[4] === '*') return { ...base, mode: 'daily', hour: h, minute: m };
    const d = digits(f2[4]);
    if (d !== null && d <= 7) return { ...base, mode: 'weekly', hour: h, minute: m, dow: d === 7 ? 0 : d };
    return base;
}
export const WEEKDAYS = [msg('Sunday'), msg('Monday'), msg('Tuesday'), msg('Wednesday'), msg('Thursday'), msg('Friday'), msg('Saturday')];
export const hm = (h: number, m: number): string => `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;

/** The clock time of the next run in the viewer's own zone ("10:00 AM"), or null when the schedule has no single clock time or the zones agree. */
function viewerClock(cron: string, tz: string, viewer: string, now: Date): string | null {
    if (!tz || tz === viewer) return null;
    try {
        const next = nextScheduleRuns(cron, tz, 1, now)[0];
        if (!next) return null;
        // Through the shared formatter, so the reader's 12/24-hour setting applies.
        const parts = formatClock(next, 'en-US', { hour: 'numeric', minute: '2-digit', timeZone: viewer });
        return parts.replace(/\s?(AM|PM)$/i, ' $1').replace(/^0/, '');
    } catch { return null; }
}
/**
 * A schedule read aloud: "every day at 9:00 AM (America/Chicago)". The zone it runs in is always named, never guessed; when that is not the
 * viewer's own zone, a daily or weekly time also says what it is on the viewer's clock ("10:00 AM your time"). Anything unusual shows the raw cron.
 */
export const viewerZone = (): string => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
export function cronPhrase(cron: string, tz: string, opts: { /** The reader's zone: when given and different, a daily or weekly time also says what it is on their clock. */ viewer?: string; now?: Date } = {}): string {
    const z = tz || 'UTC';
    const zone = ` (${z})`;
    const p = partsFromCron(cron);
    const mine = (): string => { if (!opts.viewer) return ''; const v = viewerClock(cron, z, opts.viewer, opts.now ?? new Date()); return v ? `, ${v} your time` : ''; };
    if (p.mode === 'daily') return t('every day at {hour}{zone}{mine}', { hour: hm(p.hour, p.minute), zone, mine: mine() });
    if (p.mode === 'weekly') return t('every {WEEKDAYS} at {hour}{zone}{mine}', { WEEKDAYS: WEEKDAYS[p.dow], hour: hm(p.hour, p.minute), zone, mine: mine() });
    if (p.mode === 'hourly') return t('every hour at :{string}{zone}', { string: String(p.minute).padStart(2, '0'), zone });
    return t('on the schedule "{cron}"{zone}', { cron, zone });
}
