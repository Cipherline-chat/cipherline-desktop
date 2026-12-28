/** API and platform-host refusals of the topic and inbox calls as the bridge's codes (contract §16.7). */
import type { Miniapps } from '@cipherline/shared';
import { MiniappError, type MiniappErrorCode } from '../contract';

type RefusalReason = Miniapps.RefusalReason;
import { MiniappsApiError } from '../api';
import { MiniappHostCallError } from '../host';
import { apiErrorToMiniapp } from './apiErrors';

const API: Record<string, MiniappErrorCode> = {
    MINIAPP_TOPIC_FULL: 'MINIAPP_TOPIC_FULL', MINIAPP_TOO_LARGE: 'MINIAPP_TOO_LARGE',
    MINIAPP_RATE_LIMITED: 'MINIAPP_RATE_LIMITED', RATE_LIMITED: 'MINIAPP_RATE_LIMITED', MINIAPP_INBOX_NOT_READY: 'MINIAPP_INBOX_NOT_READY', MINIAPP_INBOX_DOC_CHANGED: 'MINIAPP_INBOX_DOC_CHANGED',
    MINIAPP_ACTION_DENIED: 'MINIAPP_NOT_ALLOWED', FORBIDDEN: 'MINIAPP_NOT_ALLOWED', MINIAPP_INBOX_CLOSED: 'MINIAPP_NOT_ALLOWED',
    MINIAPP_INBOX_LIMIT: 'MINIAPP_NOT_ALLOWED', MINIAPP_INBOX_FULL: 'MINIAPP_NOT_ALLOWED', NOT_FOUND: 'MINIAPP_NOT_FOUND',
    BAD_REQUEST: 'MINIAPP_BAD_REQUEST', MIGRATION_PENDING: 'MINIAPP_UNSUPPORTED', MINIAPP_NOT_REVIEWED: 'MINIAPP_UNSUPPORTED', OFFLINE: 'MINIAPP_OFFLINE',
};

const WHY: Record<string, RefusalReason> = {
    MINIAPP_ACTION_DENIED: 'no_action', FORBIDDEN: 'no_action', MINIAPP_INBOX_CLOSED: 'closed', MINIAPP_INBOX_LIMIT: 'limit', MINIAPP_INBOX_FULL: 'limit',
    MIGRATION_PENDING: 'old_version', MINIAPP_NOT_REVIEWED: 'not_reviewed',
};

export function bridgeError(e: unknown): unknown {
    if (e instanceof MiniappError) return e;
    if (e instanceof MiniappsApiError) {
        // Only the names these calls have of their own; the rest goes by the HTTP status like everywhere else. The API's plain
        // 404 is MINIAPPS_NOT_AVAILABLE, and an app has to hear "that is gone" for it, or it keeps showing what was deleted.
        const own = API[e.code];
        // Not the member's permissions: say so in words, the API's own.
        return own ? new MiniappError(own, (e.code === 'MINIAPP_NOT_REVIEWED' && e.detail) || e.code, WHY[e.code]) : apiErrorToMiniapp(e);
    }
    if (e instanceof MiniappHostCallError) {
        if (e.code === 'MINIAPP_INBOX_NOT_READY') return new MiniappError('MINIAPP_INBOX_NOT_READY', 'nobody has set the form up yet');
        if (e.code === 'MINIAPP_TOO_LARGE') return new MiniappError('MINIAPP_TOO_LARGE', 'too large');
        if (e.code === 'MINIAPP_NO_KEY') return new MiniappError('MINIAPP_OFFLINE', 'this channel\'s key has not arrived yet');
        if (e.code === 'MINIAPP_INBOX_CHAIN') return new MiniappError('MINIAPP_INTERNAL', 'the list of people who can read this form did not check out');
        return new MiniappError('MINIAPP_INTERNAL', e.code);
    }
    return e;
}

/** Wraps every handler so API refusals reach the app as the contract's codes. */
export function mapped<T extends Record<string, (p: Record<string, unknown>) => unknown>>(handlers: T): T {
    return Object.fromEntries(Object.entries(handlers).map(([m, h]) => [m, async (p: Record<string, unknown>) => {
        try { return await h(p); } catch (e) { throw bridgeError(e); }
    }])) as T;
}
