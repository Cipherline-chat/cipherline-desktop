/**
 * Words and checks for the Webhooks page (WebhooksPanel.tsx), kept apart so the panel file exports only components.
 * The API checks everything again; these only explain refusals and catch mistakes before a round trip.
 */
import { AppsApiError } from '../../../utils/apps/appsApi';
import { t } from '../../../i18n';

export const WEBHOOK_DOCS_URL = 'https://cipherline.chat/developers/docs/webhooks';
export const WEBHOOK_NAME_MAX = 80;
export const AVATAR_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

/** A calm sentence for a refused call. Exported for tests. */
export function webhookErrorText(e: unknown): string {
    if (e instanceof AppsApiError) {
        switch (e.code) {
            case 'AGE_ADULT_REQUIRED': return t('Only adults can make or change webhooks.');
            case 'AGE_GATE_REQUIRED': return t('This channel is 18+. Confirm you are 18 or older in the channel first.');
            case 'APP_STAFF_PREVIEW': return t('Webhooks are in an early preview and not open to your account yet.');
            case 'WEBHOOK_LIMIT': return t('This channel already has 15 webhooks. Delete one first.');
            case 'PLAIN_SCAN_UNAVAILABLE': return t('Plain webhooks are not available yet. Make a Sealed one instead.');
            case 'PLAIN_WEBHOOKS_DISABLED': return t('This server does not allow plain webhooks.');
            case 'MIGRATION_PENDING': case 'UNAVAILABLE': return t('Webhooks are not available on this server yet.');
            case 'EMOJI_INVALID_IMAGE': return t('That file is not an image we can use. Try a PNG, JPEG, WebP or GIF.');
            case 'EMOJI_TOO_LARGE': return t('That image is too large, even after resizing. Try a smaller one.');
            case 'RATE_LIMITED': return t('Slow down a little, then try again.');
            case 'NOT_FOUND': return t('That webhook is gone. It may have been deleted.');
            case 'FORBIDDEN': case 'MANAGE_WEBHOOKS': case 'MANAGE_SERVER': return t('You do not have permission to manage webhooks here.');
            case 'OFFLINE': return t('You are offline. Check your connection and try again.');
        }
        if (e.status === 400 && e.message && e.message !== e.code && !/Invalid Form Body/i.test(e.message)) return e.message;
        if (e.status === 400) return t('Check the name: 1 to 80 characters, and not a reserved name.');
    }
    return t('That did not work. Try again.');
}

/** Client pre-check of an avatar file (the server checks again). Exported for tests. */
export function webhookAvatarFileError(f: { type: string; size: number }): string | null {
    if (!AVATAR_MIMES.includes(f.type)) return t('Pick a PNG, JPEG, WebP or GIF image.');
    if (f.size === 0) return t('That file is empty.');
    if (f.size > AVATAR_MAX_BYTES) return t('That image is over 5 MB. Pick a smaller one.');
    return null;
}

/** What the name field allows, mirrored from the API (webhookNameRefusal). Exported for tests. */
export function webhookNameError(raw: string): string | null {
    const name = raw.replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
    if (!name) return t('Give it a name.');
    if (name.length > WEBHOOK_NAME_MAX) return t('Names can be up to 80 characters.');
    if (/cipherline|clyde|^system$|^everyone$|^here$/i.test(name.replace(/[\s._-]/g, ''))) return t('That name is reserved. Pick another.');
    return null;
}
