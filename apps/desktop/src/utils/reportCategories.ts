/**
 * Report categories, shared by the platform report (POST /v1/reports) and the "report to this
 * server's mods" route (POST /v1/servers/:sid/reports). The list MUST equal the API's
 * `REPORT_TYPES` (apps/api/src/reports/report-types.ts) exactly and in the same order;
 * reportCategories.test.ts reads that file and fails on any drift, so a category can never again be
 * reachable from the API but not from the app (the desktop showed 6 of 12).
 */
import { t } from '../i18n';
export interface ReportCategory { value: string; label: string; /** Short helper line shown under the picker. */ hint?: string }

export const REPORT_CATEGORIES: readonly ReportCategory[] = [
    { value: 'csam',          get label() { return t('Child sexual abuse material (CSAM)'); } },
    { value: 'grooming',      get label() { return t('Grooming or enticement of a minor'); } },
    { value: 'trafficking',   get label() { return t('Human trafficking or exploitation'); } },
    { value: 'ncii',          get label() { return t('Intimate images shared without consent'); } },
    { value: 'harassment',    get label() { return t('Harassment or bullying'); } },
    { value: 'violence',      get label() { return t('Threats or incitement to violence'); } },
    { value: 'hate',          get label() { return t('Hate speech or discrimination'); } },
    { value: 'terrorism',     get label() { return t('Terrorism or violent extremism'); } },
    { value: 'self_harm',     get label() { return t('Self-harm or suicide'); } },
    { value: 'spam',          get label() { return t('Spam or unsolicited messages'); } },
    { value: 'impersonation', get label() { return t('Impersonation'); } },
    { value: 'other',         get label() { return t('Other violation'); } },
] as const;

/** Child-safety class: ALWAYS filed with Cipherline's Trust & Safety team, whatever else is chosen. */
const CHILD_SAFETY = ['csam', 'grooming', 'trafficking'];

export function isChildSafetyCategory(v: string): boolean {
    return CHILD_SAFETY.includes(v);
}

/** Categories that must reach the platform (child safety, and non-consensual intimate images: 48 h removal duty). */
export function mustReachPlatform(v: string): boolean {
    return isChildSafetyCategory(v) || v === 'ncii';
}
