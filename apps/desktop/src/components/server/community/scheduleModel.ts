/**
 * Scheduled and recurring messages (docs/plans/mod-automations-api.md section 7): the draft, the cron it becomes, real IANA time zones with DST (the shared
 * `nextScheduleRun` walks days in the zone, so 09:00 stays 09:00 local either side of a clock change), how many occurrences to pre-encrypt and when a
 * series needs topping up, the list as people read it, and one error map. Pure (no React, no I/O): unit-tested in scheduleModel.test.ts.
 *
 * The server never sees the words: the author's device encrypts every occurrence now (utils/scheduledMessages.ts). Release times are checked against the
 * series cron on the server, so this file builds them with the same shared function the API uses.
 */
import { AUTOMATION_LIMITS, isValidTimeZone, nextScheduleRun, nextScheduleRuns, scheduleProblem } from '@cipherline/shared';
import { formatDateTime } from '../../../utils/a11y/timeFormat';
import { mapAutomationError, type AutoError } from './automationsModel';
import * as i18n from '../../../i18n';

export type Repeat = 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
export const REPEAT_OPTIONS: ReadonlyArray<{ value: Repeat; label: string }> = [
    { value: 'none', get label() { return i18n.t('Once'); } }, { value: 'daily', get label() { return i18n.t('Every day'); } }, { value: 'weekdays', get label() { return i18n.t('Weekdays'); } }, { value: 'weekly', get label() { return i18n.t('Every week'); } }, { value: 'monthly', get label() { return i18n.t('Every month'); } },
];
export const WEEKDAYS: ReadonlyArray<{ n: number; short: string; long: string }> = [
    { n: 1, get short() { return i18n.t('Mon'); }, get long() { return i18n.t('Monday'); } }, { n: 2, get short() { return i18n.t('Tue'); }, get long() { return i18n.t('Tuesday'); } }, { n: 3, get short() { return i18n.t('Wed'); }, get long() { return i18n.t('Wednesday'); } }, { n: 4, get short() { return i18n.t('Thu'); }, get long() { return i18n.t('Thursday'); } },
    { n: 5, get short() { return i18n.t('Fri'); }, get long() { return i18n.t('Friday'); } }, { n: 6, get short() { return i18n.t('Sat'); }, get long() { return i18n.t('Saturday'); } }, { n: 0, get short() { return i18n.t('Sun'); }, get long() { return i18n.t('Sunday'); } },
];

export interface ScheduleDraft {
    repeat: Repeat;
    /** `YYYY-MM-DD` (the first day for a repeat: it starts on or after this day). */
    date: string;
    /** `HH:MM`, 24 hour, in `tz`. */
    time: string;
    /** An IANA zone, e.g. America/Chicago. */
    tz: string;
    /** Weekly: which days (0 = Sunday). */
    weekdays: number[];
    /** Monthly: day of the month, 1 to 28 (31 would skip short months, which people do not expect). */
    dom: number;
}

/** The zone this computer is in (a real IANA name), falling back to UTC. */
export function deviceZone(): string {
    try { const z = Intl.DateTimeFormat().resolvedOptions().timeZone; return z && isValidTimeZone(z) ? z : 'UTC'; } catch { return 'UTC'; }
}

const pad = (n: number): string => String(n).padStart(2, '0');
export const todayIn = (tz: string, now: Date = new Date()): string => {
    const p = parts(now, tz);
    return `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
};

export function blankSchedule(now: Date = new Date(), tz: string = deviceZone()): ScheduleDraft {
    // The next full hour that is at least 5 minutes away: opened at 12:59, 13:00 was refused as "at least a minute from now".
    const in1h = new Date(now.getTime() + 65 * 60_000);
    const p = parts(in1h, tz);
    return { repeat: 'none', date: `${p.y}-${pad(p.mo)}-${pad(p.d)}`, time: `${pad(p.h)}:00`, tz, weekdays: [p.dow], dom: Math.min(28, p.d) };
}

// ── Zones and formatting ────────────────────────────────────────────────────────────────────────────

const COMMON_ZONES = [
    'UTC', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'America/Toronto', 'America/Sao_Paulo',
    'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Athens', 'Europe/Moscow', 'Africa/Johannesburg', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Bangkok', 'Asia/Shanghai',
    'Asia/Tokyo', 'Australia/Sydney', 'Pacific/Auckland',
];
/** Every zone this runtime knows (sorted), or a short common list when it cannot enumerate. The device's zone is always present. */
export function listTimeZones(current: string = deviceZone()): string[] {
    let all: string[] = [];
    try { all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? []; } catch { all = []; }
    const set = new Set<string>(all.length ? all : COMMON_ZONES);
    set.add('UTC');
    if (isValidTimeZone(current)) set.add(current);
    return [...set].sort((a, b) => (a === 'UTC' ? -1 : b === 'UTC' ? 1 : a.localeCompare(b)));
}

function parts(t: Date, tz: string): { y: number; mo: number; d: number; h: number; mi: number; dow: number } {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' }).formatToParts(t); // time-format-ok: parsed into numbers, never shown
    const g = (k: string): string => f.find(x => x.type === k)?.value ?? '';
    const dowMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const h = Number(g('hour'));
    return { y: Number(g('year')), mo: Number(g('month')), d: Number(g('day')), h: h === 24 ? 0 : h, mi: Number(g('minute')), dow: dowMap[g('weekday')] ?? 0 };
}

/** "Mon, Mar 9, 9:00 AM CDT" in the given zone. */
export function formatInZone(t: Date, tz: string, withZone = true): string {
    try {
        return formatDateTime(t, undefined, {
            timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(withZone ? { timeZoneName: 'short' as const } : {}),
        });
    } catch { return t.toISOString(); }
}

// ── Draft -> cron / times ───────────────────────────────────────────────────────────────────────────

const timeParts = (time: string): { h: number; mi: number } | null => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
    if (!m) return null;
    const h = Number(m[1]), mi = Number(m[2]);
    return h >= 0 && h <= 23 && mi >= 0 && mi <= 59 ? { h, mi } : null;
};
const dateParts = (date: string): { y: number; mo: number; d: number } | null => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const t = new Date(Date.UTC(y, mo - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? { y, mo, d } : null;
};

/** The five-field cron for a repeat, in the draft's zone; null for Once or an unusable draft. */
export function cronFor(d: ScheduleDraft): string | null {
    const t = timeParts(d.time);
    if (!t || d.repeat === 'none') return null;
    const base = `${t.mi} ${t.h}`;
    switch (d.repeat) {
        case 'daily': return `${base} * * *`;
        case 'weekdays': return `${base} * * 1-5`;
        case 'weekly': return d.weekdays.length ? `${base} * * ${[...new Set(d.weekdays)].sort((a, b) => a - b).join(',')}` : null;
        case 'monthly': return d.dom >= 1 && d.dom <= 28 ? `${base} ${d.dom} * *` : null;
    }
    return null;
}

export interface OnceResolved { at: Date; /** The wall-clock time does not exist that day (the clocks skip ahead), so it lands where the shared rule puts it (see resolveOnce). */ adjusted: boolean }

/** The instant a date + time means in a zone. Handles the autumn repeat (first one) and the spring gap (the shared rule resolves a skipped time to the hour before the gap; flagged so the UI can say so). */
export function resolveOnce(date: string, time: string, tz: string): OnceResolved | null {
    const dp = dateParts(date), tp = timeParts(time);
    if (!dp || !tp || !isValidTimeZone(tz)) return null;
    const after = new Date(Date.UTC(dp.y, dp.mo - 1, dp.d) - 36 * 3_600_000);
    const at = nextScheduleRun(`${tp.mi} ${tp.h} ${dp.d} ${dp.mo} *`, tz, after);
    if (!at) return null;
    const p = parts(at, tz);
    if (p.y !== dp.y || p.mo !== dp.mo || p.d !== dp.d) return null;
    return { at, adjusted: p.h !== tp.h || p.mi !== tp.mi };
}

/** Everything that stops "Schedule", as sentences. Empty = ready. */
export function scheduleProblems(d: ScheduleDraft, now: Date = new Date()): string[] {
    const out: string[] = [];
    if (!isValidTimeZone(d.tz)) { out.push(i18n.t('Choose a time zone.')); return out; }
    if (!timeParts(d.time)) out.push(i18n.t('Choose a time like 09:00.'));
    if (!dateParts(d.date)) out.push(i18n.t('Choose a date.'));
    if (out.length) return out;
    if (d.repeat === 'weekly' && !d.weekdays.length) out.push(i18n.t('Choose at least one day of the week.'));
    if (d.repeat === 'monthly' && !(d.dom >= 1 && d.dom <= 28)) out.push(i18n.t('Choose a day of the month from 1 to 28.'));
    if (out.length) return out;
    const first = firstOccurrences(d, now, 1)[0];
    if (!first) { out.push(d.repeat === 'none' ? 'That time is not a real time in that zone.' : 'That schedule never runs.'); return out; }
    if (d.repeat === 'none') {
        if (first.getTime() < now.getTime() + 60_000) out.push(i18n.t('Choose a time at least a minute from now.'));
        if (first.getTime() > now.getTime() + AUTOMATION_LIMITS.scheduledMaxAheadDays * 86_400_000) out.push(i18n.t('A message can be scheduled at most a year ahead.'));
    } else { const cron = cronFor(d); const p = cron ? scheduleProblem(cron, d.tz) : 'Choose how often.'; if (p) out.push(p.charAt(0).toUpperCase() + p.slice(1) + '.'); }
    return out;
}

/** The first `n` release times. A repeat starts on or after the chosen day; the first is never in the past or inside the server's 30 second margin. */
export function firstOccurrences(d: ScheduleDraft, now: Date, n: number): Date[] {
    if (d.repeat === 'none') { const r = resolveOnce(d.date, d.time, d.tz); return r ? [r.at] : []; }
    const cron = cronFor(d), dp = dateParts(d.date);
    if (!cron || !dp || !isValidTimeZone(d.tz)) return [];
    // Start 36 hours before the chosen day (every zone's midnight is inside that), then drop runs whose LOCAL date is earlier than the chosen day.
    const startOfDay = new Date(Date.UTC(dp.y, dp.mo - 1, dp.d) - 36 * 3_600_000);
    const from = new Date(Math.max(startOfDay.getTime(), now.getTime() + 60_000));
    const want = Math.min(n, AUTOMATION_LIMITS.occurrencesPerCall);
    const out: Date[] = [];
    let cursor = new Date(from.getTime() - 1);
    for (let guard = 0; out.length < want && guard < want + 60; guard++) {
        const next = nextScheduleRun(cron, d.tz, cursor);
        if (!next) break;
        cursor = next;
        if (todayIn(d.tz, next) >= d.date.trim()) out.push(next);
    }
    return out;
}

/** The plain sentence for a repeat: "Every Monday and Friday at 9:00 AM (America/Chicago)". */
export function describeSchedule(d: ScheduleDraft): string {
    const t = timeParts(d.time);
    const clock = t ? formatDateTime(new Date(Date.UTC(2026, 0, 1, t.h, t.mi)), undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }) : d.time;
    switch (d.repeat) {
        case 'none': return `Once on ${d.date} at ${clock} (${d.tz})`;
        case 'daily': return `Every day at ${clock} (${d.tz})`;
        case 'weekdays': return `Every weekday at ${clock} (${d.tz})`;
        case 'weekly': {
            const names = WEEKDAYS.filter(w => d.weekdays.includes(w.n)).map(w => w.long);
            const list = names.length <= 1 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
            return `Every ${list} at ${clock} (${d.tz})`;
        }
        case 'monthly': return `On day ${d.dom} of every month at ${clock} (${d.tz})`;
    }
    return '';
}

// ── Series: how many to keep queued, and when to top up ─────────────────────────────────────────────

/** A recurring series keeps this many occurrences pre-encrypted; below `REFILL_BELOW` the server asks a manager's device to top it up. */
export const SERIES_QUEUE = AUTOMATION_LIMITS.occurrencesPerCall;
export const REFILL_BELOW = 4;

/** The release times to add so a series is back to a full queue: the next run times after its last queued one (or after now when empty). Empty when full. */
export function refillTimes(s: { cron: string; tz: string }, pending: readonly Date[], now: Date = new Date(), queue: number = SERIES_QUEUE): Date[] {
    const need = queue - pending.length;
    if (need <= 0) return [];
    const last = pending.reduce<number>((m, t) => Math.max(m, t.getTime()), 0);
    const from = new Date(Math.max(last, now.getTime() + 60_000));
    return nextScheduleRuns(s.cron, s.tz, Math.min(need, AUTOMATION_LIMITS.occurrencesPerCall), from);
}

// ── The list ────────────────────────────────────────────────────────────────────────────────────────

/** An automation that posts a scheduled message (the server reads this from the automation documents: ids and names only). */
export interface SchedAutomationRef { id: string; name: string }
export interface SchedMessageRow { id: string; channel_id: string; series_id: string | null; release_at: string; status: 'pending' | 'released' | 'failed' | string; failure_code?: string | null; created_by?: string | null; automations?: SchedAutomationRef[] }
export interface SchedSeriesRow { id: string; channel_id: string; cron: string; tz: string; paused: boolean; remaining: number; automations?: SchedAutomationRef[] }
export interface SchedList { pending_migration: boolean; messages: SchedMessageRow[]; series: SchedSeriesRow[]; refill_below?: number }

export interface SchedItem { id: string; kind: 'once' | 'series'; channel_id: string; next: Date | null; label: string; tz?: string; remaining?: number; paused?: boolean; low?: boolean; failed?: boolean; released?: boolean; created_by?: string | null; automations?: SchedAutomationRef[] }

export function toItems(list: SchedList, now: Date = new Date()): SchedItem[] {
    const below = list.refill_below ?? REFILL_BELOW;
    const pendingBy = new Map<string, Date[]>();
    for (const m of list.messages) if (m.series_id && m.status === 'pending') { const a = pendingBy.get(m.series_id) ?? []; a.push(new Date(m.release_at)); pendingBy.set(m.series_id, a); }
    const items: SchedItem[] = [];
    for (const m of list.messages) {
        if (m.series_id) continue;
        items.push({ id: m.id, kind: 'once', channel_id: m.channel_id, next: new Date(m.release_at), label: i18n.t('One-time message'), failed: m.status === 'failed', released: m.status === 'released', created_by: m.created_by, automations: m.automations ?? [] });
    }
    for (const s of list.series) {
        const times = (pendingBy.get(s.id) ?? []).sort((a, b) => a.getTime() - b.getTime());
        items.push({
            id: s.id, kind: 'series', channel_id: s.channel_id, next: times[0] ?? null, label: describeCron(s.cron, s.tz), tz: s.tz, remaining: s.remaining, paused: s.paused, low: !s.paused && s.remaining < below, automations: s.automations ?? [],
        });
    }
    return items.sort((a, b) => Number(a.released === true) - Number(b.released === true) || (a.next?.getTime() ?? Infinity) - (b.next?.getTime() ?? Infinity) || a.id.localeCompare(b.id)).filter(i => i.next === null || i.kind === 'series' || i.next.getTime() > now.getTime() - 7 * 86_400_000);
}

/**
 * The title of a scheduled row: the name of the card this device wrote (or the start of its text when it has no name). Only a device that kept the
 * card can say it; the server never reads message text, so any other device shows the plain fallback. Never longer than `max` characters.
 */
export function scheduledTitle(card: { title?: string; body?: string } | null | undefined, max = 60): string {
    const clip = (s: string) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}\u2026` : s);
    const t = (card?.title ?? '').replace(/\s+/g, ' ').trim();
    if (t) return clip(t);
    const b = (card?.body ?? '').replace(/\s+/g, ' ').trim();
    return b ? clip(b) : i18n.t('Scheduled message');
}

/**
 * One line in the builder's "post a saved message" picker: "Weekly rules · #rules · Fri, Dec 4, 9:00 AM". The title is the card's own name; a
 * message this device did not write (or whose card has no name or text) has none to show, so it reads "Untitled message" and the channel and
 * time still tell it apart.
 */
export function scheduledChoiceLabel(card: { title?: string; body?: string } | null | undefined, channel: string, when: string): string {
    const named = card ? scheduledTitle(card) : '';
    const title = named && named !== 'Scheduled message' ? named : i18n.t('Untitled message');
    return `${title} \u00b7 ${channel} \u00b7 ${when}`;
}

/** The line under a row that an automation posts: "From automation: Weekly rules". Empty when none does. */
export function fromAutomationLine(refs: readonly SchedAutomationRef[] | undefined): string | null {
    const names = (refs ?? []).map(r => r.name).filter(Boolean);
    return names.length ? i18n.t('From automation: {names}', { names: names.join(', ') }) : null;
}

/** What cancelling will break: plain words for the confirm, or null when nothing posts it. */
export function cancelWarning(refs: readonly SchedAutomationRef[] | undefined): string | null {
    const names = (refs ?? []).map(r => r.name).filter(Boolean);
    if (!names.length) return null;
    return names.length === 1
        ? `The automation "${names[0]}" posts this message. If you cancel it, that automation will stop posting it.`
        : `These automations post this message: ${names.map(n => `"${n}"`).join(', ')}. If you cancel it, they will stop posting it.`;
}

/** A cron we wrote ourselves, said back in words; anything else is shown as written. */
export function describeCron(cron: string, tz: string): string {
    const f = cron.trim().split(/\s+/);
    if (f.length !== 5) return `${cron} (${tz})`;
    const [mi, h, dom, mo, dow] = f;
    const clock = /^\d+$/.test(mi) && /^\d+$/.test(h) ? describeSchedule({ repeat: 'daily', date: '', time: `${h}:${mi.padStart(2, '0')}`, tz, weekdays: [], dom: 1 }).replace(/^Every day at /, '').replace(/ \(.*\)$/, '') : null;
    if (!clock || mo !== '*') return `${cron} (${tz})`;
    if (dom === '*' && dow === '*') return `Every day at ${clock} (${tz})`;
    if (dom === '*' && dow === '1-5') return `Every weekday at ${clock} (${tz})`;
    if (dom === '*' && /^[0-6](,[0-6])*$/.test(dow)) {
        const names = dow.split(',').map(n => WEEKDAYS.find(w => w.n === Number(n))?.long ?? '').filter(Boolean);
        const list = names.length <= 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
        return `Every ${list} at ${clock} (${tz})`;
    }
    if (/^\d+$/.test(dom) && dow === '*') return `On day ${dom} of every month at ${clock} (${tz})`;
    return `${cron} (${tz})`;
}

// ── Errors ──────────────────────────────────────────────────────────────────────────────────────────

const SCHED_WORD: Record<string, string> = {
    get RELEASE_IN_PAST() { return i18n.t('That time is too soon. Choose a time at least a minute from now.'); },
    get RELEASE_TOO_FAR() { return i18n.t('A message can be scheduled at most a year ahead.'); },
    get NOT_A_RUN_TIME() { return i18n.t('The server did not agree with that schedule. Check the time zone and try again.'); },
    get SCHEDULE() { return i18n.t('That schedule is not valid.'); },
    get ONE_OFF_NEEDS_ONE() { return i18n.t('A one-time message has exactly one time.'); },
    get SCHEDULE_CAP() { return i18n.t('This server already has the most scheduled messages it can have. Cancel one first.'); },
    get MIGRATION_PENDING() { return i18n.t('Scheduled messages aren\'t switched on for this server yet. Nothing was saved.'); },
};
export function mapScheduleError(e: unknown): AutoError {
    const r = (e as { response?: { status?: number; data?: { code?: string; message?: string } } })?.response;
    const code = r?.data?.code ?? '';
    if (code && SCHED_WORD[code]) return { kind: code === 'SCHEDULE_CAP' ? 'cap' : code === 'MIGRATION_PENDING' ? 'pending' : 'invalid', code, message: code === 'SCHEDULE' && r?.data?.message ? r.data.message : SCHED_WORD[code] };
    if (r?.status === 404) return { kind: 'not_found', code: 'NOT_FOUND', message: i18n.t('That scheduled message is gone. The list has been refreshed.') };
    if (r?.status === 403) return { kind: 'forbidden', code: 'FORBIDDEN', message: i18n.t('You cannot post in that channel, so you cannot schedule a message there.') };
    return mapAutomationError(e, i18n.t('The message did not schedule. Check your connection and try again.'));
}

export const FAILURE_WORD: Record<string, string> = {
    get SENDER_DEVICE_GONE() { return i18n.t('The device that wrote it was removed, so it could not be posted.'); },
    get SENDER_LOST_PERMISSION() { return i18n.t('The author can no longer post in that channel, so it could not be posted.'); },
};
export const failureWords = (code: string | null | undefined): string => (code ? (FAILURE_WORD[code] ?? i18n.t('It could not be posted.')) : i18n.t('It could not be posted.'));
