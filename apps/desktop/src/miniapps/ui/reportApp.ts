/** "Report this app": asked from the app's row menu and the narrow header's More menu; ReportAppDialog answers. */
import { t } from '../../i18n';
import { MiniappsApiError } from '../api';

/** The line for a report the server did not take. */
export function appReportFailure(e: unknown): string {
    const status = e instanceof MiniappsApiError ? e.status : null;
    const code = e instanceof MiniappsApiError ? e.code : '';
    if (status === 409) return t('You already reported this app. Our team is looking at it.');
    // A 404 with no app code is a server older than this button, not a missing app.
    if (status === 404 && code === 'MINIAPPS_NOT_AVAILABLE') return t('Reports for apps aren\'t open yet. Please try again later.');
    if (status === 404) return t('This app isn\'t here any more.');
    if (status === 410) return t('This app has been switched off.');
    if (status === 429) return t('You\'ve sent several reports. Try again in an hour.');
    if (status === 503 && code === 'MIGRATION_PENDING') return t('Couldn\'t send your report. Try again later.');
    return t('Couldn\'t send your report. Try again.');
}

let asked: { installId: string; name: string } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
export const openAppReport = (installId: string, name: string): void => { asked = { installId, name }; emit(); };
export const closeAppReport = (): void => { asked = null; emit(); };
export const currentAppReport = () => asked;
export const subscribeAppReport = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
