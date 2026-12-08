import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { buildBanBody, buildKickBody, BULK_BAN_MAX, type ModOptions } from '../../utils/moderationOptions';
import { deleteChannelMessage, type DeleteDeps } from '../modinbox/deleteChannelMessage';
import { batches } from './raidSignals';
import * as i18n from '../../i18n';

/**
 * Raid clean-up actions. Every one is an EXISTING moderation route, called as-is, so the server enforces the same
 * permissions, role hierarchy, owner/protected-role immunity, audit rows and cases as anywhere else:
 *   ban       POST servers/:sid/bans/bulk            (<= 200 ids a call, modBulk 2 / 60 s)
 *   kick      POST servers/:sid/members/:uid/kick    (modAction 10 / 10 s)
 *   delete    an encrypted `delete` action per message, POST channels/:cid/messages (message 5 / 3 s)
 *   undo ban  POST servers/:sid/members/:uid/unban   (modAction 10 / 10 s)
 * The client paces itself under each bucket (createPacer) so a big raid is worked through in order instead of 429ing,
 * and still treats a 429 as "wait and retry once".
 */

export type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** A sliding-window pacer: `take()` resolves once another call fits in `limit` per `windowMs` (plus a small margin). */
export function createPacer(limit: number, windowMs: number, opts: { now?: () => number; sleep?: Sleep; marginMs?: number } = {}) {
    const now = opts.now ?? (() => Date.now());
    const sleep = opts.sleep ?? realSleep;
    const margin = opts.marginMs ?? 250;
    const stamps: number[] = [];
    return {
        async take(): Promise<void> {
            for (;;) {
                const t = now();
                while (stamps.length && t - stamps[0] >= windowMs + margin) stamps.shift();
                if (stamps.length < limit) { stamps.push(t); return; }
                await sleep(stamps[0] + windowMs + margin - t);
            }
        },
        /** ms until the next call would be allowed (0 = now). */
        waitMs(): number {
            const t = now();
            const live = stamps.filter(s => t - s < windowMs + margin);
            return live.length < limit ? 0 : live[0] + windowMs + margin - t;
        },
    };
}

/** The buckets, as the API declares them (moderation-throttle.spec.ts / app.module.ts). */
export const PACE = {
    modBulk: { limit: 2, windowMs: 60_000 },
    modAction: { limit: 10, windowMs: 10_000 },
    message: { limit: 5, windowMs: 3_000 },
} as const;

// Module-level so two runs in a row share the budget (the server's counter is per route and per account).
const pacers = {
    bulkBan: createPacer(PACE.modBulk.limit, PACE.modBulk.windowMs),
    bulkDelete: createPacer(PACE.modBulk.limit, PACE.modBulk.windowMs), // its own route, so its own server counter
    modAction: createPacer(PACE.modAction.limit, PACE.modAction.windowMs),
    message: createPacer(PACE.message.limit, PACE.message.windowMs),
};

const status = (e: unknown): number | null => (e as { response?: { status?: number } })?.response?.status ?? null;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function withRetry429<T>(fn: () => Promise<T>, waitMs: number, sleep: Sleep = realSleep): Promise<T> {
    try { return await fn(); } catch (e) {
        if (status(e) !== 429) throw e;
        await sleep(waitMs);
        return fn();
    }
}

export interface Progress { done: number; total: number; waitingMs?: number }

export interface BanOutcome { banned: string[]; refused: string[]; failed: string[] }

/** Ban `ids` in batches of 200. `deleteMessageSeconds` lets the SERVER remove their recent messages (it reads no content). */
export async function banMany(serverId: string, token: string, ids: readonly string[], o: ModOptions, onProgress?: (p: Progress) => void): Promise<BanOutcome> {
    const out: BanOutcome = { banned: [], refused: [], failed: [] };
    const all = batches([...new Set(ids)], BULK_BAN_MAX);
    let done = 0;
    for (const batch of all) {
        const wait = pacers.bulkBan.waitMs();
        if (wait > 0) onProgress?.({ done, total: ids.length, waitingMs: wait });
        await pacers.bulkBan.take();
        try {
            const res = await withRetry429(
                () => axios.post(apiUrl`/servers/${serverId}/bans/bulk`, { user_ids: batch, ...buildBanBody(o) }, { headers: auth(token) }),
                PACE.modBulk.windowMs,
            );
            const results: Array<{ user_id: string; status: string }> = Array.isArray(res.data?.results) ? res.data.results : [];
            const byId = new Map(results.map(r => [r.user_id, r.status]));
            for (const id of batch) {
                const s = byId.get(id);
                if (s === 'banned') out.banned.push(id);
                else if (s === 'forbidden' || s === 'protected') out.refused.push(id);
                else out.failed.push(id);
            }
        } catch {
            out.failed.push(...batch);
        }
        done += batch.length;
        onProgress?.({ done, total: ids.length });
    }
    return out;
}

export interface SimpleOutcome { ok: string[]; failed: string[] }

export async function kickMany(serverId: string, token: string, ids: readonly string[], reason: string, onProgress?: (p: Progress) => void): Promise<SimpleOutcome> {
    const out: SimpleOutcome = { ok: [], failed: [] };
    let done = 0;
    for (const id of new Set(ids)) {
        await pacers.modAction.take();
        try {
            await withRetry429(() => axios.post(apiUrl`/servers/${serverId}/members/${id}/kick`, buildKickBody({ reason }), { headers: auth(token) }), PACE.modAction.windowMs);
            out.ok.push(id);
        } catch { out.failed.push(id); }
        onProgress?.({ done: ++done, total: ids.length });
    }
    return out;
}

/** Undo a ban made from the raid view: the existing unban route, one per account. */
export async function unbanMany(serverId: string, token: string, ids: readonly string[], onProgress?: (p: Progress) => void): Promise<SimpleOutcome> {
    const out: SimpleOutcome = { ok: [], failed: [] };
    let done = 0;
    for (const id of new Set(ids)) {
        await pacers.modAction.take();
        try {
            await withRetry429(() => axios.post(apiUrl`/servers/${serverId}/members/${id}/unban`, {}, { headers: auth(token) }), PACE.modAction.windowMs);
            out.ok.push(id);
        } catch { out.failed.push(id); }
        onProgress?.({ done: ++done, total: ids.length });
    }
    return out;
}

/** Most messages one "Delete" run removes (each is its own encrypted action, ~1.6 / s under the message bucket). */
export const DELETE_RUN_MAX = 300;

/** Delete messages THIS DEVICE saw during the session, for everyone (MANAGE_MESSAGES, re-checked by the server). */
export async function deleteSeenMessages(targets: ReadonlyArray<{ channelId: string; messageId: string }>, deps: DeleteDeps, onProgress?: (p: Progress) => void): Promise<SimpleOutcome> {
    const out: SimpleOutcome = { ok: [], failed: [] };
    const list = targets.slice(0, DELETE_RUN_MAX);
    let done = 0;
    for (const t of list) {
        await pacers.message.take();
        try {
            await withRetry429(() => deleteChannelMessage(t.channelId, t.messageId, deps), PACE.message.windowMs);
            out.ok.push(t.messageId);
        } catch { out.failed.push(t.messageId); }
        onProgress?.({ done: ++done, total: list.length });
    }
    return out;
}

/** What "Delete messages" offers: the server's clean-up windows (apps/api BAN_CLEANUP_WINDOWS_SECONDS). */
export const DELETE_WINDOWS: ReadonlyArray<{ id: string; label: string; span: string; seconds: number }> = [
    { id: '1h', get label() { return i18n.t('Last hour'); }, span: 'the last hour', seconds: 3600 },
    { id: '1d', get label() { return i18n.t('Last 24 hours'); }, span: 'the last 24 hours', seconds: 86400 },
    { id: '7d', get label() { return i18n.t('Last 7 days'); }, span: 'the last 7 days', seconds: 7 * 86400 },
];
export const spanOf = (seconds: number): string => DELETE_WINDOWS.find(w => w.seconds === seconds)?.span ?? 'that time';

/** Most members one request covers (apps/api DELETE_MEMBER_MESSAGES_MAX_USERS). */
export const DELETE_MEMBERS_MAX = 200;
export interface DeleteOutcome { deleted: number; failedMembers: number }

/**
 * Delete these members' messages from the last `windowSeconds`, on the SERVER (POST members/delete-messages): every text channel this
 * moderator may manage, whether or not this device ever saw the messages (the old "messages this device saw" delete said "0 messages"
 * for everything posted before the view was opened). The server reads no content: sender device and time only.
 */
export async function deleteRecentMessages(serverId: string, token: string, ids: readonly string[], windowSeconds: number, onProgress?: (p: Progress) => void): Promise<DeleteOutcome> {
    const out: DeleteOutcome = { deleted: 0, failedMembers: 0 };
    const unique = [...new Set(ids)];
    let done = 0;
    for (const batch of batches(unique, DELETE_MEMBERS_MAX)) {
        const wait = pacers.bulkDelete.waitMs();
        if (wait > 0) onProgress?.({ done, total: unique.length, waitingMs: wait });
        await pacers.bulkDelete.take();
        try {
            const res = await withRetry429(
                () => axios.post(apiUrl`/servers/${serverId}/members/delete-messages`, { user_ids: batch, window_seconds: windowSeconds }, { headers: auth(token) }),
                PACE.modBulk.windowMs,
            );
            out.deleted += Number(res.data?.deleted) || 0;
        } catch { out.failedMembers += batch.length; }
        done += batch.length;
        onProgress?.({ done, total: unique.length });
    }
    return out;
}

/** Voice: server mute / deafen (needs the call's room id) and disconnect — the existing routes. */
export function voiceMute(serverId: string, token: string, userId: string, roomName: string, track: 'audio' | 'deafen', muted: boolean) {
    return axios.patch(apiUrl`/servers/${serverId}/members/${userId}/call-mute`, { track_type: track, muted, room_name: roomName }, { headers: auth(token) });
}

export const banDurations: Array<{ id: string; label: string; seconds: number | undefined }> = [
    { id: 'perm', get label() { return i18n.t('Permanent'); }, seconds: undefined },
    { id: '1h', get label() { return i18n.t('1 hour'); }, seconds: 3600 },
    { id: '1d', get label() { return i18n.t('1 day'); }, seconds: 86400 },
    { id: '7d', get label() { return i18n.t('7 days'); }, seconds: 7 * 86400 },
];

/** "Also delete their recent messages" = the server's 24 h clean-up window. */
export const RECENT_MESSAGES_SECONDS = 86400;
