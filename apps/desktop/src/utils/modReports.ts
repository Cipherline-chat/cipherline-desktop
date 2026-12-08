import { REPORT_CATEGORIES } from './reportCategories';
import * as i18n from '../i18n';

/** Display helpers for the Moderation tab's report list (kept out of the component file so it only exports components). */
const CATEGORY_LABEL = new Map(REPORT_CATEGORIES.map(c => [c.value, c.label] as const));
export const categoryLabel = (v: string): string => CATEGORY_LABEL.get(v) ?? v;

/** "3 minutes ago" for a timestamp; stable, no Intl.RelativeTimeFormat dependency. */
export function ageLabel(iso: string, now = Date.now()): string {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const s = Math.max(0, Math.round((now - t) / 1000));
    if (s < 60) return i18n.t('just now');
    const m = Math.round(s / 60);
    if (m < 60) return i18n.t('{m, plural, one {# minute ago} other {# minutes ago}}', { m });
    const h = Math.round(m / 60);
    if (h < 48) return i18n.t('{h, plural, one {# hour ago} other {# hours ago}}', { h });
    return i18n.t('{round} days ago', { round: Math.round(h / 24) });
}

/** "in 3 hours" / "in 6 days" for a timestamp in the future ("soon" under a minute, or if it already passed). */
export function untilLabel(iso: string, now = Date.now()): string {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const s = Math.round((t - now) / 1000);
    if (s < 60) return 'soon';
    const m = Math.round(s / 60);
    if (m < 60) return i18n.t('{m, plural, one {in # minute} other {in # minutes}}', { m });
    const h = Math.round(m / 60);
    if (h < 48) return i18n.t('{h, plural, one {in # hour} other {in # hours}}', { h });
    return i18n.t('in {round} days', { round: Math.round(h / 24) });
}
