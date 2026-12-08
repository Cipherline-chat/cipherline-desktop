/**
 * Audit log state -> request, time words and day groups. Pure (no React, no I/O), unit-tested in
 * auditModel.test.ts. docs/design/moderation-ux/SPEC.md section 4.
 */
import type { AuditEntryLike } from '../auditLog';
import * as i18n from '../../../i18n';

/** One entry as `GET servers/:sid/audit_log` returns it. */
export interface AuditRow extends AuditEntryLike {
    /** Microsecond keyset cursor: send as `before` to get the next, older page. */
    cursor?: string;
    /** A system actor (Automod, Raid protection, timers) rather than a person or a deleted moderator. */
    automated?: boolean;
}

export type AuditViewId = 'everything' | 'moderation' | 'settings';
export type AuditWho = 'everyone' | 'people' | 'automated';
export type AuditRange = 'today' | '7d' | '30d' | '90d' | 'custom';

export interface AuditFilterState {
    view: AuditViewId;
    who: AuditWho;
    categories: string[];
    /** `u:<user id>` (a person) or `l:<label>` (an automated actor or a former moderator). */
    actor: string | null;
    member: string | null;
    channel: string | null;
    range: AuditRange;
    /** `YYYY-MM-DD` (local), only for `custom`. */
    from: string | null;
    to: string | null;
    q: string;
    /** Only entries made through an AI assistant (the API's `via=mcp` filter). */
    ai: boolean;
}

export const PAGE_SIZE = 40;
export const RETENTION_DAYS = 90;

export const DEFAULT_FILTERS: AuditFilterState = {
    view: 'everything', who: 'everyone', categories: [], actor: null, member: null, channel: null, range: '90d', from: null, to: null, q: '', ai: false,
};

const DAY = 86_400_000;

export function startOfLocalDay(d: Date): Date { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }

/** `YYYY-MM-DD` as a LOCAL date (never `new Date('YYYY-MM-DD')`, which is UTC and shifts the day). */
export function parseLocalDate(s: string): Date | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) || d.getMonth() !== Number(m[2]) - 1 ? null : d;
}

export function toLocalDateInput(d: Date): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** The query string parameters for the current filter state (the API validates them again). */
export function buildAuditParams(s: AuditFilterState, now: Date = new Date(), opts: { cursor?: string; limit?: number } = {}): Record<string, string> {
    const p: Record<string, string> = {};
    if (opts.limit !== undefined) p.limit = String(opts.limit);
    if (opts.cursor) p.before = opts.cursor;
    if (s.view !== 'everything') p.view = s.view;
    if (s.who === 'people') p.automated = 'false';
    if (s.who === 'automated') p.automated = 'true';
    if (s.ai) p.via = 'mcp';
    if (s.categories.length) p.categories = s.categories.join(',');
    if (s.actor?.startsWith('u:')) p.actor_user_id = s.actor.slice(2);
    else if (s.actor?.startsWith('l:')) p.actor_label = s.actor.slice(2);
    if (s.member) p.target_user_id = s.member;
    if (s.channel) p.channel_id = s.channel;
    const q = s.q.trim();
    if (q) p.q = q.slice(0, 100);
    if (s.range === 'today') p.from = startOfLocalDay(now).toISOString();
    else if (s.range === '7d') p.from = new Date(now.getTime() - 7 * DAY).toISOString();
    else if (s.range === '30d') p.from = new Date(now.getTime() - 30 * DAY).toISOString();
    else if (s.range === 'custom') {
        const f = s.from ? parseLocalDate(s.from) : null;
        const t = s.to ? parseLocalDate(s.to) : null;
        if (f) p.from = f.toISOString();
        // the whole of the last day
        if (t) p.to = new Date(t.getFullYear(), t.getMonth(), t.getDate(), 23, 59, 59, 999).toISOString();
    }
    return p;
}

export type FilterKey = 'view' | 'who' | 'categories' | 'actor' | 'member' | 'channel' | 'range' | 'q' | 'ai';

export interface FilterLookup {
    categoryLabel: (id: string) => string;
    actorLabel: (key: string) => string;
    memberLabel: (id: string) => string;
    channelLabel: (id: string) => string;
}

const RANGE_LABEL: Record<AuditRange, string> = { get today() { return i18n.t('Today'); }, get '7d'() { return i18n.t('Last 7 days'); }, get '30d'() { return i18n.t('Last 30 days'); }, get '90d'() { return i18n.t('Last 90 days'); }, get custom() { return i18n.t('Pick dates'); } };
export const rangeLabel = (s: AuditFilterState): string =>
    s.range === 'custom' ? i18n.t('{value} to {value2}', { value: s.from ?? '…', value2: s.to ?? 'today' }) : RANGE_LABEL[s.range];

/** The removable chips under the filter pills (view and who have their own controls and never appear here). */
export function activeFilterChips(s: AuditFilterState, lk: FilterLookup): Array<{ key: FilterKey; label: string }> {
    const out: Array<{ key: FilterKey; label: string }> = [];
    if (s.categories.length) out.push({ key: 'categories', label: s.categories.map(lk.categoryLabel).join(', ') });
    if (s.actor) out.push({ key: 'actor', label: i18n.t('By {actorLabel}', { actorLabel: lk.actorLabel(s.actor) }) });
    if (s.member) out.push({ key: 'member', label: i18n.t('About {memberLabel}', { memberLabel: lk.memberLabel(s.member) }) });
    if (s.channel) out.push({ key: 'channel', label: lk.channelLabel(s.channel) });
    if (s.range !== '90d') out.push({ key: 'range', label: rangeLabel(s) });
    if (s.q.trim()) out.push({ key: 'q', label: `“${s.q.trim()}”` });
    if (s.ai) out.push({ key: 'ai', label: i18n.t('Made through an AI assistant') });
    return out;
}

export function clearFilter(s: AuditFilterState, key: FilterKey): AuditFilterState {
    switch (key) {
        case 'categories': return { ...s, categories: [] };
        case 'actor': return { ...s, actor: null };
        case 'member': return { ...s, member: null };
        case 'channel': return { ...s, channel: null };
        case 'range': return { ...s, range: '90d', from: null, to: null };
        case 'q': return { ...s, q: '' };
        case 'ai': return { ...s, ai: false };
        case 'view': return { ...s, view: 'everything' };
        case 'who': return { ...s, who: 'everyone' };
    }
}

/** True when anything narrows the list (including the view and the who switch). */
export function isFiltered(s: AuditFilterState): boolean {
    return s.view !== 'everything' || s.who !== 'everyone' || activeFilterChips(s, { categoryLabel: x => x, actorLabel: x => x, memberLabel: x => x, channelLabel: x => x }).length > 0;
}

// ── Time ─────────────────────────────────────────────────────────────────────

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/**
 * "now", "8m", "2h" for today; the clock time ("14:52") for any earlier day (the day header already says
 * which day). `clock` formats the time of day in the user's own 12/24 h setting.
 */
export function relativeTime(then: Date, now: Date, clock: (d: Date) => string): string {
    if (!sameDay(then, now)) return clock(then);
    const s = Math.max(0, Math.round((now.getTime() - then.getTime()) / 1000));
    if (s < 60) return 'now';
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m`;
    return `${Math.floor(m / 60)}h`;
}

export function dayLabel(d: Date, now: Date, longDate: (d: Date) => string): string {
    if (sameDay(d, now)) return i18n.t('Today');
    if (sameDay(d, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return i18n.t('Yesterday');
    return longDate(d);
}

export interface DayGroup<T> { key: string; label: string; items: T[] }

/** Groups items (already newest first) under a header per local day, keeping their order. */
export function groupByDay<T>(items: readonly T[], when: (t: T) => Date, now: Date, longDate: (d: Date) => string): DayGroup<T>[] {
    const out: DayGroup<T>[] = [];
    for (const it of items) {
        const d = when(it);
        const key = toLocalDateInput(d);
        const last = out[out.length - 1];
        if (last && last.key === key) last.items.push(it);
        else out.push({ key, label: dayLabel(d, now, longDate), items: [it] });
    }
    return out;
}

/** The day an entry is deleted automatically (90 days after it was written). */
export function deletionDate(created: Date): Date { return new Date(created.getTime() + RETENTION_DAYS * DAY); }

/** "just now", "48 minutes ago", "3 hours ago", "5 days ago": the plain-words age shown under the absolute time. */
export function agoPhrase(then: Date, now: Date): string {
    const s = Math.max(0, Math.round((now.getTime() - then.getTime()) / 1000));
    if (s < 60) return i18n.t('just now');
    const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'} ago`;
    const m = Math.floor(s / 60);
    if (m < 60) return unit(m, 'minute');
    const h = Math.floor(m / 60);
    if (h < 48) return unit(h, 'hour');
    return unit(Math.floor(h / 24), 'day');
}
