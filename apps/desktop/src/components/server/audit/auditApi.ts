import axios from 'axios';
import { apiUrl } from '../../../utils/apiPath';
import type { AuditRow } from './auditModel';
import * as i18n from '../../../i18n';

/** Network side of the audit log. Everything returns plain data; errors carry the server's message. */

export interface AuditFacets {
    total: number;
    categories: Record<string, number>;
    actors: Array<{ actor_user_id: string | null; label: string | null; automated: boolean; count: number }>;
}

export interface ApiFailure { message: string; pending: boolean; status: number | null }

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** A readable failure: the server's message, whether it is the "migration pending" kind, and the status. */
export function describeFailure(e: unknown, fallback: string): ApiFailure {
    const err = e as { response?: { status?: number; data?: { message?: string; code?: string } }; code?: string; name?: string };
    const data = err?.response?.data;
    return {
        message: (typeof data?.message === 'string' && data.message) || fallback,
        pending: data?.code === 'MIGRATION_PENDING',
        status: err?.response?.status ?? null,
    };
}

export const isCancel = (e: unknown): boolean => axios.isCancel(e) || (e as { code?: string })?.code === 'ERR_CANCELED';

export async function fetchAuditPage(serverId: string, token: string, params: Record<string, string>, signal?: AbortSignal): Promise<AuditRow[]> {
    const res = await axios.get(apiUrl`/servers/${serverId}/audit_log`, { headers: auth(token), params, signal });
    return Array.isArray(res.data) ? res.data as AuditRow[] : [];
}

export async function fetchAuditFacets(serverId: string, token: string, params: Record<string, string>, signal?: AbortSignal): Promise<AuditFacets> {
    const res = await axios.get(apiUrl`/servers/${serverId}/audit_log/facets`, { headers: auth(token), params, signal });
    const d = res.data ?? {};
    return { total: Number(d.total) || 0, categories: d.categories ?? {}, actors: Array.isArray(d.actors) ? d.actors : [] };
}

export async function fetchAuditEntry(serverId: string, token: string, id: string, signal?: AbortSignal): Promise<AuditRow> {
    const res = await axios.get(apiUrl`/servers/${serverId}/audit_log/${id}`, { headers: auth(token), signal });
    return res.data as AuditRow;
}

/** Streams the current filters as a file; returns it as a Blob plus the name the server suggested. */
export async function fetchAuditExport(serverId: string, token: string, format: 'csv' | 'json', params: Record<string, string>): Promise<{ blob: Blob; filename: string }> {
    const res = await axios.get(apiUrl`/servers/${serverId}/audit_log/export`, {
        headers: auth(token), params: { ...params, format }, responseType: 'blob',
    });
    const cd = String(res.headers?.['content-disposition'] ?? '');
    const m = /filename="([^"]+)"/.exec(cd);
    return { blob: res.data as Blob, filename: m?.[1] ?? `audit-log.${format}` };
}

// ── Undo: each is the existing route of the inverse action (its own throttle bucket, its own audit entry) ──

export const undoRequests = {
    unban: (serverId: string, token: string, userId: string) =>
        axios.post(apiUrl`/servers/${serverId}/members/${userId}/unban`, {}, { headers: auth(token) }),
    untimeout: (serverId: string, token: string, userId: string) =>
        axios.post(apiUrl`/servers/${serverId}/members/${userId}/mute`, { duration_seconds: 0 }, { headers: auth(token) }),
    safetyLevel: (serverId: string, token: string, level: string) =>
        axios.put(apiUrl`/servers/${serverId}/safety`, { level }, { headers: auth(token) }),
    /** The archive row is found by name and time (the log records the channel, the archive has its own id). */
    restoreChannel: async (serverId: string, token: string, name: string, deletedAt: string) => {
        const list = await axios.get(apiUrl`/servers/${serverId}/safety/deleted-channels`, { headers: auth(token) });
        const items = (Array.isArray(list.data) ? list.data : []) as Array<{ id: string; name: string; deleted_at: string }>;
        const t = new Date(deletedAt).getTime();
        const hit = items.find(i => i.name === name && Math.abs(new Date(i.deleted_at).getTime() - t) < 120_000);
        if (!hit) throw Object.assign(new Error('gone'), { response: { status: 404, data: { message: i18n.t('That channel can no longer be restored.') } } });
        return axios.post(apiUrl`/servers/${serverId}/safety/deleted-channels/${hit.id}/restore`, {}, { headers: auth(token) });
    },
};
