/**
 * The REST calls behind the member experience (docs/plans/mod-member-api.md). Each returns parsed, validated values (never raw wire
 * objects) and none throws: a failed read leaves the UI at its last known state, because the SERVER enforces everything and this only
 * explains. The 30-day notice list is the one place a failure is visible (the Home card keeps what it has).
 */
import axios from 'axios';
import { apiUrl } from '../apiPath';
import { parseModNotices, parseRestriction, type MemberRestriction, type ModNotice } from './memberState';

const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

/** `GET /v1/me/mod-notices`. `pending` = the API's database does not have the table yet (shows nothing, says nothing). */
export async function fetchModNotices(token: string): Promise<{ notices: ModNotice[]; pending: boolean } | null> {
    try {
        const r = await axios.get(apiUrl`/me/mod-notices`, auth(token));
        return { notices: parseModNotices(r.data), pending: r.data?.pending_migration === true };
    } catch { return null; }
}

export async function ackModNotice(token: string, id: string): Promise<boolean> {
    try { await axios.post(apiUrl`/me/mod-notices/${id}/ack`, {}, auth(token)); return true; } catch { return false; }
}

export async function ackAllModNotices(token: string): Promise<boolean> {
    try { await axios.post(apiUrl`/me/mod-notices/ack-all`, {}, auth(token)); return true; } catch { return false; }
}

/** `GET /v1/servers/:id/me` -> my restriction there. `undefined` = could not read (keep what we have); `null` = none. */
export async function fetchMyRestriction(token: string, serverId: string): Promise<MemberRestriction | null | undefined> {
    try {
        const r = await axios.get(apiUrl`/servers/${serverId}/me`, auth(token));
        return parseRestriction(r.data?.restriction);
    } catch { return undefined; }
}

/** `GET /v1/servers/:sid/channels/:cid/lock` -> is this channel paused by a moderator? Any failure reads as "not paused". */
export async function fetchChannelLock(token: string, serverId: string, channelId: string): Promise<{ until: number | null; note: string | null; by?: 'moderator' | 'automation'; lockdown?: true } | null> {
    try {
        const r = await axios.get(apiUrl`/servers/${serverId}/channels/${channelId}/lock`, auth(token));
        if (r.data?.locked !== true) return null;
        const t = typeof r.data.expires_at === 'string' ? Date.parse(r.data.expires_at) : NaN;
        const by = r.data.by === 'moderator' || r.data.by === 'automation' ? (r.data.by as 'moderator' | 'automation') : undefined;
        // `lockdown: true` = the server lockdown holds this channel (every chat channel at once), not a one-channel pause.
        if (r.data.lockdown === true) return { until: Number.isFinite(t) ? t : null, note: null, lockdown: true };
        return { until: Number.isFinite(t) ? t : null, ...(by ? { by } : {}), note: typeof r.data.reason === 'string' && r.data.reason.trim() ? r.data.reason.slice(0, 500) : null };
    } catch { return null; }
}
