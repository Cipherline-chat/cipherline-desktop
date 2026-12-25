/**
 * Desktop, phone or both is the maker's choice (docs/plans/apps/app-platforms.md): the words for it, the same ones
 * everywhere. Plain functions, so that lists and logs can use them; the screens are in platforms.tsx.
 */
import { t } from '../i18n';

/** Absent (an older API, or the first apps): the desktop. */
export function appRunsOnDesktop(raw: unknown): boolean {
    if (!Array.isArray(raw)) return true;
    return raw.includes('desktop');
}

/** The same three labels everywhere. */
export function platformLabel(raw: unknown): string {
    const list = Array.isArray(raw) ? raw : ['desktop'];
    if (!list.includes('phone')) return t('Desktop only');
    return list.includes('desktop') ? t('Desktop and phone') : t('Phone only');
}

/** Where the new version runs that the old one did not, and the other way round; null = the same. */
export function platformDiff(have: readonly string[], next: readonly string[]): { added: string[]; removed: string[] } | null {
    const added = next.filter((p) => !have.includes(p)), removed = have.filter((p) => !next.includes(p));
    return added.length || removed.length ? { added, removed } : null;
}

/** What an update said about where the app runs. */
export function platformChangeWords(change: { added: string[]; removed: string[] }): string {
    const phoneIn = change.added.includes('phone'), phoneOut = change.removed.includes('phone');
    const deskIn = change.added.includes('desktop'), deskOut = change.removed.includes('desktop');
    if (phoneIn) return deskOut ? t('Now runs on phones only.') : t('Now also runs on phones.');
    if (deskIn) return phoneOut ? t('Now runs on desktop only.') : t('Now also runs on desktop.');
    if (phoneOut) return t('No longer runs on phones.');
    return deskOut ? t('No longer runs on desktop.') : '';
}
