/** The calm sentence for a failed app call (Server Settings → Apps, App settings). */
import { isWithdrawn, MiniappsApiError } from '../api';
import { t } from '../../i18n';

/** What members and admins read when the maker took the installed version back. */
export const withdrawnText = (): string => t('The maker took this version back. A server admin can approve the new one.');

export function errText(e: unknown): string {
    const code = e instanceof MiniappsApiError ? e.code : '';
    if (code === 'FORBIDDEN' || code === 'MISSING_PERMISSIONS') return t('You do not have permission to do that.');
    if (code === 'OVERRIDE_HIERARCHY') return t('That role or member is at or above your highest role.');
    if (code === 'OVERRIDE_MISSING_PERMISSION') return t('You can only change permissions you have in this app yourself.');
    if (code === 'MIGRATION_PENDING') return t('App permissions are not switched on on this server yet.');
    if (code === 'RATE_LIMITED') return t('Slow down a little, then try again.');
    if (code === 'MINIAPP_DISABLED') return isWithdrawn(e) ? withdrawnText() : t('Cipherline turned this app off.');
    if (code === 'MINIAPP_STORAGE_FULL') return t('This server is out of storage.');
    if (code === 'MINIAPP_UNREVIEWED_OFF') return (e as MiniappsApiError).detail ?? t('The server owner has not turned on apps Cipherline hasn\'t reviewed.');
    if (code === 'MINIAPP_ADULTS_ONLY') return t('Only adults can do that.');
    if (code === 'MINIAPP_KEY_CHANGED') return t('This app is now signed by a different key than when it was added, so it is switched off.');
    if (code === 'MINIAPP_BAD_LINK') return t('This app link does not work. It may have been removed.');
    if (code === 'MINIAPP_DOMAINS_NOT_APPROVED') return t('This version reaches websites nobody approved yet.');
    if (code === 'MINIAPP_BOOST_LIMIT') return t('This server has all the apps it can run. Boost the server to add more.');
    if (code === 'MINIAPP_BOOST_LOCKED') return t('This app needs a boost. Boost the server to use it again.');
    if (code === 'OFFLINE') return t('You are offline. Try again when you are back.');
    return unknownAppError(e);
}

/** Never only "Try again": the server's own sentence when it gave one, and always the code a developer can quote. */
export function unknownAppError(e: unknown): string {
    if (!(e instanceof MiniappsApiError)) return t('That did not work. Try again.');
    const code = e.code === 'ERROR' ? String(e.status) : e.code;
    return e.detail ? t('That did not work: {reason} ({code})', { reason: e.detail, code }) : t('That did not work. Try again. (Error {code})', { code });
}
