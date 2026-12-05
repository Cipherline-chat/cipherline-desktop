/**
 * The REST calls behind appeals (docs/plans/mod-ux-build3c-api.md). Every call returns a parsed, validated value and NEVER throws: a failure is
 * a typed `{ ok: false, code }` the UI turns into a calm sentence. The wire is never trusted (a malformed row is dropped), and nothing here ever
 * holds appeal text in the clear: sealing and opening happen in `dropBox.ts`, in the caller.
 */
import axios from 'axios';
import { apiUrl } from '../apiPath';
import type { SealedEnvelope, SealedReply } from './dropBox';

const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

export type AppealState = 'none' | 'pending' | 'accepted' | 'rejected';

export type ApiFail = { ok: false; code: string; status: number | null; nextAt: number | null; epoch: number | null };
const fail = (e: unknown): ApiFail => {
    const r = (e as { response?: { status?: number; data?: { code?: unknown; message?: unknown; next_at?: unknown; epoch?: unknown } } })?.response;
    const code = typeof r?.data?.code === 'string' ? r.data.code : r?.status === 429 ? 'RATE_LIMITED' : r?.status === 404 ? 'NOT_FOUND' : r?.status === 403 ? 'FORBIDDEN' : r?.status === 503 ? 'UNAVAILABLE' : 'ERROR';
    const nextAt = typeof r?.data?.next_at === 'string' ? Date.parse(r.data.next_at) : NaN;
    return { ok: false, code, status: r?.status ?? null, nextAt: Number.isFinite(nextAt) ? nextAt : null, epoch: typeof r?.data?.epoch === 'number' ? r.data.epoch : null };
};

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown, max = 100_000): string | null => (typeof v === 'string' && v.length <= max ? v : null);
const time = (v: unknown): number | null => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };
const isId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);

// ---- the appellant's sheet ---------------------------------------------------------------------------------------------------------

export interface AppealContext {
    caseNumber: number;
    action: string;
    appealsEnabled: boolean;
    eligible: boolean;
    appealable: boolean;
    state: AppealState;
    nextAt: number | null;
    inbox: { channelId: string; epoch: number; inboxPubB64: string } | null;
    /** Why there is no drop box to seal to: no moderator has published one yet, or the key rotated and the new one is not out. */
    inboxProblem: 'INBOX_NOT_READY' | 'INBOX_STALE' | null;
    appeal: { id: string; status: Exclude<AppealState, 'none'>; createdAt: number; decidedAt: number | null; ephPubB64: string | null; reply: SealedReply | null } | null;
}

export function parseAppealContext(raw: unknown): AppealContext | null {
    const d = rec(raw);
    const c = rec(d?.case);
    if (!d || !c || typeof c.case_number !== 'number') return null;
    const state = d.state === 'pending' || d.state === 'accepted' || d.state === 'rejected' ? d.state : 'none';
    const ib = rec(d.inbox);
    const inbox = ib && isId(ib.channel_id) && typeof ib.epoch === 'number' && typeof ib.inbox_pub_b64 === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(ib.inbox_pub_b64)
        ? { channelId: ib.channel_id, epoch: ib.epoch, inboxPubB64: ib.inbox_pub_b64 } : null;
    const ap = rec(d.appeal);
    const rp = rec(ap?.reply);
    const st = ap?.status;
    const apStatus: 'pending' | 'accepted' | 'rejected' | null = st === 'pending' || st === 'accepted' || st === 'rejected' ? st : null;
    const appeal = ap && isId(ap.id) && apStatus && time(ap.created_at) !== null
        ? {
            id: ap.id, status: apStatus, createdAt: time(ap.created_at) as number, decidedAt: time(ap.decided_at), ephPubB64: str(ap.eph_pub_b64, 64),
            reply: rp && str(rp.nonce_b64, 64) && str(rp.ct_b64, 13_000) ? { nonce_b64: rp.nonce_b64 as string, ct_b64: rp.ct_b64 as string } : null,
        } : null;
    return {
        caseNumber: c.case_number as number, action: typeof c.action === 'string' ? c.action.slice(0, 12) : '',
        appealsEnabled: d.appeals_enabled === true, eligible: d.eligible === true, appealable: d.appealable === true, state,
        nextAt: time(d.next_at), inbox,
        inboxProblem: d.inbox_problem === 'INBOX_NOT_READY' || d.inbox_problem === 'INBOX_STALE' ? d.inbox_problem : null,
        appeal,
    };
}

export async function fetchAppealContext(token: string, serverId: string, caseNumber: number): Promise<{ ok: true; ctx: AppealContext } | ApiFail> {
    try {
        const r = await axios.get(apiUrl`/servers/${serverId}/cases/${caseNumber}/appeal`, auth(token));
        const ctx = parseAppealContext(r.data);
        return ctx ? { ok: true, ctx } : { ok: false, code: 'ERROR', status: null, nextAt: null, epoch: null };
    } catch (e) { return fail(e); }
}

export async function submitAppeal(token: string, serverId: string, caseNumber: number, epoch: number, env: SealedEnvelope): Promise<{ ok: true; id: string } | ApiFail> {
    try {
        const r = await axios.post(apiUrl`/servers/${serverId}/cases/${caseNumber}/appeal`, { epoch, ...env }, auth(token));
        return { ok: true, id: isId(r.data?.id) ? r.data.id : '' };
    } catch (e) { return fail(e); }
}

// ---- the moderators' side ----------------------------------------------------------------------------------------------------------

export interface AppealRow {
    id: string; caseNumber: number; status: 'pending' | 'accepted' | 'rejected'; createdAt: number; decidedAt: number | null;
    targetUserId: string; targetName: string | null; caseAction: string; caseReason: string | null; caseStatus: string;
    epoch: number; envelope: SealedEnvelope; reply: SealedReply | null;
}

export function parseAppealRow(raw: unknown): AppealRow | null {
    const d = rec(raw);
    if (!d || !isId(d.id) || typeof d.case_number !== 'number' || !isId(d.target_user_id) || typeof d.epoch !== 'number') return null;
    if (d.status !== 'pending' && d.status !== 'accepted' && d.status !== 'rejected') return null;
    const createdAt = time(d.created_at);
    const eph = str(d.eph_pub_b64, 64), nonce = str(d.nonce_b64, 32), ct = str(d.ciphertext_b64, 13_000);
    if (createdAt === null || !eph || !nonce || !ct) return null;
    const rp = rec(d.reply);
    const name = str(d.target_username, 64);
    return {
        id: d.id, caseNumber: d.case_number, status: d.status, createdAt, decidedAt: time(d.decided_at), targetUserId: d.target_user_id,
        targetName: name,
        caseAction: typeof d.case_action === 'string' ? d.case_action.slice(0, 12) : '', caseReason: str(d.case_reason, 500),
        caseStatus: typeof d.case_status === 'string' ? d.case_status.slice(0, 12) : '', epoch: d.epoch,
        envelope: { eph_pub_b64: eph, nonce_b64: nonce, ciphertext_b64: ct },
        reply: rp && str(rp.nonce_b64, 64) && str(rp.ct_b64, 13_000) ? { nonce_b64: rp.nonce_b64 as string, ct_b64: rp.ct_b64 as string } : null,
    };
}

export async function fetchAppeals(token: string, serverId: string, status: 'pending' | 'decided' | 'all'): Promise<{ ok: true; rows: AppealRow[]; pending: number; enabled: boolean } | ApiFail> {
    try {
        const r = await axios.get(apiUrl`/servers/${serverId}/appeals`, { ...auth(token), params: { status } });
        const rows = (Array.isArray(r.data?.appeals) ? r.data.appeals : []).map(parseAppealRow).filter((x: AppealRow | null): x is AppealRow => x !== null);
        return { ok: true, rows, enabled: r.data?.enabled === true, pending: typeof r.data?.pending_count === 'number' ? r.data.pending_count : rows.filter((x: AppealRow) => x.status === 'pending').length };
    } catch (e) { return fail(e); }
}

export async function decideAppeal(token: string, serverId: string, caseNumber: number, decision: 'accept' | 'reject', reply: SealedReply | null): Promise<{ ok: true } | ApiFail> {
    try {
        await axios.post(apiUrl`/servers/${serverId}/cases/${caseNumber}/appeal/decide`, { decision, ...(reply ? { reply_nonce_b64: reply.nonce_b64, reply_ct_b64: reply.ct_b64 } : {}) }, auth(token));
        return { ok: true };
    } catch (e) { return fail(e); }
}

// ---- the mod inbox key carrier -----------------------------------------------------------------------------------------------------

export async function ensureInboxChannel(token: string, serverId: string): Promise<{ ok: true; channelId: string } | ApiFail> {
    try {
        const r = await axios.post(apiUrl`/servers/${serverId}/mod-inbox/channel`, {}, auth(token));
        return isId(r.data?.channel_id) ? { ok: true, channelId: r.data.channel_id } : { ok: false, code: 'ERROR', status: null, nextAt: null, epoch: null };
    } catch (e) { return fail(e); }
}

export async function fetchInboxKeys(token: string, serverId: string): Promise<{ ok: true; channelId: string | null; latestEpoch: number | null; keys: Array<{ epoch: number; pubB64: string }> } | ApiFail> {
    try {
        const r = await axios.get(apiUrl`/servers/${serverId}/mod-inbox/keys`, auth(token));
        const keys = (Array.isArray(r.data?.keys) ? r.data.keys : []).flatMap((k: unknown) => {
            const o = rec(k);
            return o && typeof o.epoch === 'number' && typeof o.inbox_pub_b64 === 'string' ? [{ epoch: o.epoch, pubB64: o.inbox_pub_b64 }] : [];
        });
        return { ok: true, channelId: isId(r.data?.channel_id) ? r.data.channel_id : null, latestEpoch: typeof r.data?.latest_epoch === 'number' ? r.data.latest_epoch : null, keys };
    } catch (e) { return fail(e); }
}

export async function publishInboxKey(token: string, serverId: string, epoch: number, pubB64: string): Promise<{ ok: true; matches: boolean } | ApiFail> {
    try {
        const r = await axios.put(apiUrl`/servers/${serverId}/mod-inbox/keys/${epoch}`, { inbox_pub_b64: pubB64 }, auth(token));
        return { ok: true, matches: r.data?.matches === true };
    } catch (e) { return fail(e); }
}
