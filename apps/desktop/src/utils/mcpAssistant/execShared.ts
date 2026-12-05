/** Small helpers shared by the MCP executor ops (executor.ts, batchOps.ts). */
import type { McpExecEnvelope } from './types';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const NIL_UUID = '00000000-0000-0000-0000-000000000000';
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
export const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});


export function failure(e: unknown): McpExecEnvelope {
    const x = e as { status?: unknown; code?: unknown; response?: { status?: unknown; data?: { code?: unknown } } };
    const status = typeof x?.status === 'number' ? x.status : typeof x?.response?.status === 'number' ? x.response.status : 0;
    // The SERVER's code (response body, e.g. AI_CHANGES_DISABLED, BLUEPRINT_CONFLICT) wins over axios's own error code (ERR_BAD_REQUEST for every 4xx), which says nothing.
    const bodyCode = x?.response?.data?.code;
    const code = typeof bodyCode === 'string' && /^[A-Z_]+$/.test(bodyCode) ? bodyCode : typeof x?.code === 'string' && /^[A-Z_]+$/.test(x.code) ? x.code : undefined;
    return { ok: false, status, ...(code ? { code } : {}) };
}

