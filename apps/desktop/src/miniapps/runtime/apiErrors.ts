/**
 * The API's failures as the bridge's error codes (contract §6.5). Before this, every REST failure a handler did not
 * catch itself (a 403 on a delete, a 404 on a session, a 409 on a snapshot, a 429 on an append, being offline) reached
 * the app as an opaque MINIAPP_INTERNAL, so apps could not tell "you may not" from "try again" from "it broke".
 * The host's own validation still comes first; this only translates what the server says.
 */
import { MiniappsApiError } from '../api';
import { MiniappError } from '../contract';
import type { Handler } from '../bridge/router';

export function apiErrorToMiniapp(e: MiniappsApiError): MiniappError {
    const { code, status } = e;
    if (code === 'MINIAPP_STORAGE_FULL') return new MiniappError('MINIAPP_STORAGE_FULL', 'This server is out of storage');
    if (code === 'MINIAPP_SNAPSHOT_NEEDED') return new MiniappError('MINIAPP_STORAGE_FULL', 'A snapshot is needed before more events');
    if (code === 'MINIAPP_TOO_LARGE' || status === 413) return new MiniappError('MINIAPP_TOO_LARGE', 'Too large');
    if (code === 'MINIAPP_RATE_LIMITED' || code === 'RATE_LIMITED' || code === 'MINIAPP_SESSION_LIMIT' || status === 429) return new MiniappError('MINIAPP_RATE_LIMITED', 'Slow down');
    if (code === 'MINIAPP_ACTION_DENIED' || status === 403) return new MiniappError('MINIAPP_NOT_ALLOWED', 'Not allowed');
    if (status === 404 || status === 410) return new MiniappError('MINIAPP_NOT_FOUND', 'Not found');
    if (status === 400 || status === 409 || status === 422) return new MiniappError('MINIAPP_BAD_REQUEST', 'The server refused that request');
    if (status === null || status === 401 || code === 'OFFLINE') return new MiniappError('MINIAPP_OFFLINE', 'Cannot reach Cipherline right now');
    return new MiniappError('MINIAPP_INTERNAL', 'internal error');
}

/** Wraps every handler so a REST failure becomes its bridge code. MiniappErrors and unknown errors pass through. */
export function mapApiErrors(handlers: Record<string, Handler>): Record<string, Handler> {
    return Object.fromEntries(Object.entries(handlers).map(([name, fn]): [string, Handler] => [name, async (p) => {
        try { return await fn(p); } catch (e) {
            if (e instanceof MiniappsApiError) throw apiErrorToMiniapp(e);
            throw e;
        }
    }]));
}
