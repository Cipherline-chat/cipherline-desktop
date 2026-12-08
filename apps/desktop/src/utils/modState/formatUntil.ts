/**
 * Plain times for the member experience (SPEC section 9.1 "Plain times in the viewer's locale and clock"). PURE: no React, no clock of
 * its own (every function takes `now`), so the same words come out in tests, in the harness and (ported) on the phone.
 *
 *   formatWhen(ts, now)  -> "4:40 PM"                       same calendar day
 *                           "Fri 4 Dec at 3:41 PM"          any other day
 *   formatLeft(ms)       -> "12 s" | "1:42" | "39 min" | "2 h 5 min" | "7 days"
 *   leftPhrase(ms)       -> "39 min left" | "in 7 days"      (a day or more reads as "in N days")
 *   untilPhrase(ts, now) -> "until 4:40 PM · 39 min left" | "until Fri 4 Dec at 3:41 PM · in 7 days"
 *
 * Never a raw duration alone ("3600 s"), never UTC. A time that has passed reads "now".
 */

import { formatClock, formatDateTime } from '../a11y/timeFormat';
import * as i18n from '../../i18n';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export type Ts = number | Date | string;
export const toMs = (t: Ts): number => (typeof t === 'number' ? t : new Date(t).getTime());

// The user's own clock (12 h / 24 h setting included) comes from the shared formatter; this file never formats a time itself.
function clock(ms: number, locale?: string): string {
    return formatClock(ms, locale);
}
const DAY_FMT: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };

const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();

/** "4:40 PM" when it is today, else "Fri 4 Dec at 3:41 PM", in the viewer's locale and clock. */
export function formatWhen(ts: Ts, now: number = Date.now(), locale?: string): string {
    const ms = toMs(ts);
    if (sameDay(ms, now)) return clock(ms, locale);
    return i18n.t('{ms} at {ms2}', { ms: formatDateTime(ms, locale, DAY_FMT), ms2: clock(ms, locale) });
}

/** "today at 4:40 PM" / "Fri 4 Dec at 3:41 PM": for a moment in the past or future that needs its day spelled out (a notice's age). */
export function formatDayTime(ts: Ts, now: number = Date.now(), locale?: string): string {
    const ms = toMs(ts);
    return sameDay(ms, now) ? i18n.t('today at {ms}', { ms: clock(ms, locale) }) : formatWhen(ms, now, locale);
}

/** "Fri 4 Dec": a date with no time (when a warning stops counting). */
export function formatDate(ts: Ts, locale?: string): string {
    return formatDateTime(toMs(ts), locale, DAY_FMT);
}

/** Time left as a short figure. Under a minute: seconds. Under two: m:ss. Then minutes, hours, days. */
export function formatLeft(ms: number): string {
    if (ms <= 0) return 'now';
    const s = Math.ceil(ms / 1000);
    if (s < 60) return `${s} s`;
    if (s < 120) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    const m = Math.ceil(s / 60);
    if (m < 60) return i18n.t('{m} min', { m });
    const h = Math.floor(m / 60);
    const mm = m % 60;
    if (h < 24) return mm ? i18n.t('{h} h {mm} min', { h, mm }) : `${h} h`;
    const d = Math.round(h / 24);
    return i18n.t('{d, plural, one {# day} other {# days}}', { d });
}

/** "39 min left", or "in 7 days" once it is a day or more away. */
export function leftPhrase(ms: number): string {
    if (ms <= 0) return 'now';
    return ms >= DAY ? i18n.t('in {ms}', { ms: formatLeft(ms) }) : i18n.t('{ms} left', { ms: formatLeft(ms) });
}

/** "until 4:40 PM · 39 min left". */
export function untilPhrase(ts: Ts, now: number = Date.now(), locale?: string): string {
    const ms = toMs(ts);
    return i18n.t('until {ms} · {leftPhrase}', { ms: formatWhen(ms, now, locale), leftPhrase: leftPhrase(ms - now) });
}

/**
 * How long to wait before the next visible change of `formatLeft(ms)`: every second under two minutes, then on the minute boundary
 * (never later than the moment the figure crosses under two minutes, so "2 min" turns into "1:59" on time).
 */
export function nextTickMs(leftMs: number): number {
    if (leftMs <= 0) return 0;
    if (leftMs <= 2 * MIN) return 1000;
    const toTwoMin = leftMs - 2 * MIN;
    const toBoundary = leftMs % MIN || MIN;
    return Math.max(250, Math.min(toTwoMin, toBoundary));
}

/** Fraction (0..1) of a countdown that has elapsed, for the draining ring. A missing/zero total reads as "all elapsed". */
export function ringElapsed(leftMs: number, totalMs: number): number {
    if (!(totalMs > 0)) return 1;
    return Math.min(1, Math.max(0, 1 - leftMs / totalMs));
}
