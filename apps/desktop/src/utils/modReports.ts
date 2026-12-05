import { REPORT_CATEGORIES } from './reportCategories';

/** Display helpers for the Moderation tab's report list (kept out of the component file so it only exports components). */
const CATEGORY_LABEL = new Map(REPORT_CATEGORIES.map(c => [c.value, c.label] as const));
export const categoryLabel = (v: string): string => CATEGORY_LABEL.get(v) ?? v;

/** "3 minutes ago" for a timestamp; stable, no Intl.RelativeTimeFormat dependency. */
export function ageLabel(iso: string, now = Date.now()): string {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const s = Math.max(0, Math.round((now - t) / 1000));
    if (s < 60) return 'just now';
    const m = Math.round(s / 60);
    if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
    const h = Math.round(m / 60);
    if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`;
    return `${Math.round(h / 24)} days ago`;
}

/** "in 3 hours" / "in 6 days" for a timestamp in the future ("soon" under a minute, or if it already passed). */
export function untilLabel(iso: string, now = Date.now()): string {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const s = Math.round((t - now) / 1000);
    if (s < 60) return 'soon';
    const m = Math.round(s / 60);
    if (m < 60) return `in ${m} minute${m === 1 ? '' : 's'}`;
    const h = Math.round(m / 60);
    if (h < 48) return `in ${h} hour${h === 1 ? '' : 's'}`;
    return `in ${Math.round(h / 24)} days`;
}
