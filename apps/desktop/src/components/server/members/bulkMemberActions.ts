import axios from 'axios';
import { apiUrl } from '../../../utils/apiPath';
import { buildKickBody, type ModOptions } from '../../../utils/moderationOptions';
import { banMany, createPacer, PACE, type Progress, type Sleep } from '../../modmode/raidActions';
import { batches } from '../../modmode/raidSignals';
import { t } from '../../../i18n';

/**
 * Server Settings → Members bulk actions. Every one is an EXISTING route, called as-is, so the server applies the same
 * permission, role-hierarchy, owner / protected-role and audit rules it applies to one member:
 *   warn, time out  POST servers/:sid/members/bulk             (<= 200 a call, modBulk 2 / 60 s, MUTE_MEMBERS)
 *   ban             POST servers/:sid/bans/bulk                (<= 200 a call, modBulk 2 / 60 s) — raidActions.banMany
 *   kick            POST servers/:sid/members/:uid/kick        (one each, modAction 10 / 10 s)
 *   role add/remove PUT|DELETE servers/:sid/members/:uid/roles/:rid (one each, serverManage 15 / 10 s)
 * The client paces itself under each bucket so a big selection is worked through instead of 429ing, retries a 429 once,
 * and can be stopped between calls. No new endpoint, no new bucket.
 */

export const BULK_MEMBERS_MAX = 200;
/** The API's role-write bucket (roles.controller: serverManage 15 / 10 s). */
export const PACE_ROLES = { limit: 15, windowMs: 10_000 } as const;

export interface BulkOutcome { ok: string[]; refused: string[]; failed: string[] }
export type CaseAction = 'warn' | 'timeout';

const status = (e: unknown): number | null => (e as { response?: { status?: number } })?.response?.status ?? null;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const realSleep: Sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Module level, like raidActions: two runs in a row share the budget (the server counts per route and per account).
const pacers = {
    bulkCase: createPacer(PACE.modBulk.limit, PACE.modBulk.windowMs),
    kick: createPacer(PACE.modAction.limit, PACE.modAction.windowMs),
    roles: createPacer(PACE_ROLES.limit, PACE_ROLES.windowMs),
};

async function once429<T>(fn: () => Promise<T>, waitMs: number, sleep: Sleep): Promise<T> {
    try { return await fn(); } catch (e) {
        if (status(e) !== 429) throw e;
        await sleep(waitMs);
        return fn();
    }
}

/** A refusal the server gave on purpose (not a network blip): permission, hierarchy, protected role, not a member. */
export const isRefusal = (e: unknown): boolean => { const s = status(e); return s === 400 || s === 403 || s === 404 || s === 409; };

/** A whole-call refusal worth showing verbatim (e.g. REASON_REQUIRED). */
export function bulkErrorMessage(e: unknown): string | null {
    const d = (e as { response?: { data?: { code?: string; message?: string } } })?.response?.data;
    if (d?.code === 'REASON_REQUIRED') return t('This server requires a reason for moderation actions.');
    if (d?.code === 'MIGRATION_PENDING') return t('Warnings are not available on this server yet.');
    return typeof d?.message === 'string' ? d.message : null;
}

export interface RunOpts { onProgress?: (p: Progress) => void; stopped?: () => boolean; sleep?: Sleep }

/** Warn or time out, 200 per call. A whole-call refusal (missing reason, no permission) throws. */
export async function bulkCase(serverId: string, token: string, ids: readonly string[], body: { action: CaseAction; reason?: string; duration_seconds?: number }, o: RunOpts = {}): Promise<BulkOutcome> {
    const out: BulkOutcome = { ok: [], refused: [], failed: [] };
    const all = batches([...new Set(ids)], BULK_MEMBERS_MAX);
    let done = 0;
    for (const batch of all) {
        if (o.stopped?.()) break;
        const wait = pacers.bulkCase.waitMs();
        if (wait > 0) o.onProgress?.({ done, total: ids.length, waitingMs: wait });
        await pacers.bulkCase.take();
        const res = await once429(() => axios.post(apiUrl`/servers/${serverId}/members/bulk`, { user_ids: batch, ...body }, { headers: auth(token) }), PACE.modBulk.windowMs, o.sleep ?? realSleep);
        const results: Array<{ user_id: string; status: string }> = Array.isArray(res.data?.results) ? res.data.results : [];
        const byId = new Map(results.map(r => [r.user_id.toLowerCase(), r.status]));
        for (const id of batch) {
            const s = byId.get(id.toLowerCase());
            if (s === 'ok') out.ok.push(id);
            else if (s === 'forbidden' || s === 'protected' || s === 'not_member') out.refused.push(id);
            else out.failed.push(id);
        }
        done += batch.length;
        o.onProgress?.({ done, total: ids.length });
    }
    return out;
}

/** One request per member (the API has no bulk kick), paced under modAction. */
export async function bulkKick(serverId: string, token: string, ids: readonly string[], reason: string | undefined, o: RunOpts = {}): Promise<BulkOutcome> {
    const out: BulkOutcome = { ok: [], refused: [], failed: [] };
    const uniq = [...new Set(ids)];
    let done = 0;
    for (const id of uniq) {
        if (o.stopped?.()) break;
        const wait = pacers.kick.waitMs();
        if (wait > 0) o.onProgress?.({ done, total: uniq.length, waitingMs: wait });
        await pacers.kick.take();
        try {
            await once429(() => axios.post(apiUrl`/servers/${serverId}/members/${id}/kick`, buildKickBody({ reason }), { headers: auth(token) }), PACE.modAction.windowMs, o.sleep ?? realSleep);
            out.ok.push(id);
        } catch (e) { (isRefusal(e) ? out.refused : out.failed).push(id); }
        o.onProgress?.({ done: ++done, total: uniq.length });
    }
    return out;
}

/** 200 per call through the raid view's helper (same route, same pacing). */
export async function bulkBan(serverId: string, token: string, ids: readonly string[], opts: ModOptions, o: RunOpts = {}): Promise<BulkOutcome> {
    const r = await banMany(serverId, token, ids, opts, o.onProgress);
    return { ok: r.banned, refused: r.refused, failed: r.failed };
}

/** Add or remove one role for each member, paced under serverManage. Members already in that state are skipped by the caller. */
export async function bulkRole(serverId: string, token: string, ids: readonly string[], roleId: string, assign: boolean, o: RunOpts = {}): Promise<BulkOutcome> {
    const out: BulkOutcome = { ok: [], refused: [], failed: [] };
    const uniq = [...new Set(ids)];
    let done = 0;
    for (const id of uniq) {
        if (o.stopped?.()) break;
        const wait = pacers.roles.waitMs();
        if (wait > 0) o.onProgress?.({ done, total: uniq.length, waitingMs: wait });
        await pacers.roles.take();
        try {
            await once429(
                () => (assign
                    ? axios.put(apiUrl`/servers/${serverId}/members/${id}/roles/${roleId}`, {}, { headers: auth(token) })
                    : axios.delete(apiUrl`/servers/${serverId}/members/${id}/roles/${roleId}`, { headers: auth(token) })),
                PACE_ROLES.windowMs, o.sleep ?? realSleep,
            );
            out.ok.push(id);
        } catch (e) { (isRefusal(e) ? out.refused : out.failed).push(id); }
        o.onProgress?.({ done: ++done, total: uniq.length });
    }
    return out;
}

/** Roughly how long a run takes at the bucket's pace (the dialog says "about 2 minutes" before a long one). */
export function estimateSeconds(kind: 'warn' | 'timeout' | 'kick' | 'ban' | 'role', n: number): number {
    if (n <= 0) return 0;
    if (kind === 'warn' || kind === 'timeout' || kind === 'ban') {
        const calls = Math.ceil(n / BULK_MEMBERS_MAX);
        return Math.max(0, Math.ceil(calls / PACE.modBulk.limit) - 1) * (PACE.modBulk.windowMs / 1000);
    }
    const pace = kind === 'kick' ? PACE.modAction : PACE_ROLES;
    return Math.max(0, Math.ceil(n / pace.limit) - 1) * (pace.windowMs / 1000);
}
