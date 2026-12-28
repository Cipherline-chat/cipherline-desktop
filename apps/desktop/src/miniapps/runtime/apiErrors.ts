/**
 * The API's failures as the bridge's error codes (contract §6.5). Before this, every REST failure a handler did not
 * catch itself (a 403 on a delete, a 404 on a session, a 409 on a snapshot, a 429 on an append, being offline) reached
 * the app as an opaque MINIAPP_INTERNAL, so apps could not tell "you may not" from "try again" from "it broke".
 * The host's own validation still comes first; this only translates what the server says.
 */
import { MiniappsApiError } from '../api';
import { MiniappError } from '../contract';
import type { Handler } from '../bridge/router';
import { Miniapps } from '@cipherline/shared';

export function apiErrorToMiniapp(e: MiniappsApiError): MiniappError {
    const { code, status } = e;
    // §19: the room's own refusals keep their names, so the app can say which it was.
    if (code === 'MINIAPP_ROOM_ENDED') return new MiniappError('MINIAPP_ROOM_ENDED', 'This room has closed');
    if (code === 'MINIAPP_ROOM_FULL') return new MiniappError('MINIAPP_ROOM_FULL', 'This room is full');
    if (code === 'MINIAPP_ROOM_CLOSED') return new MiniappError('MINIAPP_ROOM_CLOSED', 'This room only takes people with its invite link');
    if (code === 'MINIAPP_ROOM_LIMIT') return new MiniappError('MINIAPP_ROOM_LIMIT', 'You already run as many rooms as one person can');
    // §35, §41: names the contract promises to the app.
    if (code === 'MINIAPP_SITE_NOT_APPROVED') return new MiniappError('MINIAPP_SITE_NOT_APPROVED', Miniapps.ServerWords.siteNotApproved);
    if (code === 'MINIAPP_RULE_LIMIT') return new MiniappError('MINIAPP_RULE_LIMIT', Miniapps.ServerWords.ruleLimit);
    if (code === 'MIGRATION_PENDING') return new MiniappError('MINIAPP_UNSUPPORTED', 'This server cannot do that yet', 'old_version');
    if (code === 'MINIAPP_ABILITY_OFF') return new MiniappError('MINIAPP_UNSUPPORTED', Miniapps.BridgeWords.switchedOff('this ability'), 'switched_off');
    if (code === 'MINIAPP_STORAGE_FULL') return new MiniappError('MINIAPP_STORAGE_FULL', Miniapps.ServerWords.storageFull);
    if (code === 'MINIAPP_SNAPSHOT_NEEDED') return new MiniappError('MINIAPP_STORAGE_FULL', Miniapps.ServerWords.snapshotNeeded);
    if (code === 'MINIAPP_TOO_LARGE' || status === 413) return new MiniappError('MINIAPP_TOO_LARGE', 'Too large');
    if (code === 'MINIAPP_RATE_LIMITED' || code === 'RATE_LIMITED' || code === 'MINIAPP_SESSION_LIMIT' || status === 429) return new MiniappError('MINIAPP_RATE_LIMITED', 'Slow down');
    if (code === 'MINIAPP_ACTION_DENIED' || status === 403) return new MiniappError('MINIAPP_NOT_ALLOWED', 'Not allowed', 'no_action');
    if (status === 404 || status === 410) return new MiniappError('MINIAPP_NOT_FOUND', 'Not found');
    if (status === 400 || status === 409 || status === 422) return new MiniappError('MINIAPP_BAD_REQUEST', 'The server refused that request');
    // OFFLINE means one thing: nothing came back. A server that answered with a failure is not the member's network.
    if (status === null || code === 'OFFLINE') return new MiniappError('MINIAPP_OFFLINE', 'Cannot reach Cipherline right now');
    return new MiniappError('MINIAPP_INTERNAL', 'internal error');
}

/** A storage (presigned URL) answer that was not OK: the network worked, the storage said no. */
export function storageError(status: number, what: string): MiniappError {
    if (status === 404 || status === 410) return new MiniappError('MINIAPP_NOT_FOUND', `${what}: the file is no longer there`);
    if (status === 403) return new MiniappError('MINIAPP_NOT_ALLOWED', `${what}: the storage refused it`, 'no_action');
    if (status === 413) return new MiniappError('MINIAPP_TOO_LARGE', 'Too large');
    return new MiniappError('MINIAPP_INTERNAL', `${what}`);
}

/** `fetch` for those URLs: only a request that never got an answer is "offline". */
export async function storageFetch(url: string, what: string, init?: RequestInit): Promise<Response> {
    let r: Response;
    try { r = await (init ? fetch(url, init) : fetch(url)); } catch { throw new MiniappError('MINIAPP_OFFLINE', what); }
    if (!r.ok) throw storageError(r.status, what);
    return r;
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
