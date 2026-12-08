/**
 * The CLOUD AI connector's desktop routes (docs/plans/cloud-mcp.md sections 3.7 and 5), behind one interface so the host and the settings card and
 * their tests never touch axios directly. Every call uses the signed-in user's normal session (JWT; the attestation header is stamped by the global
 * axios interceptor in utils/httpBootstrap.ts). None of these routes is a server route, so none carries `X-Cipherline-Via`.
 *
 * Everything the API returns is read DEFENSIVELY: a change set whose shape is wrong is dropped (or, when only its items are unreadable, kept with
 * no items so the user can still reject it), never guessed at. The names in it (the assistant's self-reported `client_name`, the server names of a
 * connection) are shown as text only. Item ARGS are kept exactly as sent (e.g. `member_action`'s `member_user_id`, `edit_channel`'s `icon_name`):
 * batch.plan / batch.apply read them by tool, as for a local draft.
 *
 * Claim, release and result carry this device's id in `X-Device-Id` (the API records the claimer; another device gets 403 OTHER_DEVICE).
 *
 * Errors are thrown as `{ status, code? }` (status 0 = no answer).
 */
import axios from 'axios';
import { apiUrl } from '../apiPath';
import { DIRECT_TOOLS, type DraftItem } from './batch';

/**
 * The write tools a cloud change set may hold (docs/plans/cloud-mcp.md section 6): the 18 blueprint / filter / lockdown tools, the 14
 * direct ops, and `member_action` (cloud-only). A set with any other tool is unreadable: shown with Reject only, never applied.
 * cloudApi.test.ts pins this list to what the API can draft (apps/api/src/ai-connector/mcp/cloud-tools.ts).
 */
const BLUEPRINT_TOOLS = [
    'create_server_from_template', 'apply_blueprint', 'upsert_category', 'upsert_divider', 'upsert_channel', 'upsert_role', 'set_overrides', 'set_safety',
    'set_moderation_settings', 'upsert_content_rule', 'remove_content_rule', 'set_custom_list', 'upsert_automation', 'upsert_role_menu',
    'set_welcome', 'upsert_info_card', 'start_lockdown', 'end_lockdown',
] as const;
export const CLOUD_TOOLS: readonly string[] = [...BLUEPRINT_TOOLS, ...DIRECT_TOOLS];
const NEW_SERVER_TOOL = 'create_server_from_template';

const TIMEOUT_MS = 15_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isCloudUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

export interface CloudChangeSet {
    id: string;
    connection_id: string;
    /** The assistant's SELF-REPORTED name (from its OAuth registration). Never trusted, shown as text. */
    client_name: string;
    server_id: string | null;
    new_server: boolean;
    note: string | null;
    /** `[]` when the API sent items this app cannot read (the review then says so and only offers Reject). */
    items: DraftItem[];
    /** Epoch ms. */
    requested_at: number;
    expires_at: number;
}

export interface CloudConnection {
    id: string;
    client_name: string;
    created_at: number | null;
    last_used_at: number | null;
    server_scope: 'all' | 'selected';
    server_ids: string[];
    servers: Array<{ id: string; name: string }>;
}

/** The body of `POST /v1/ai/change-sets/:id/result` (section 5). */
export interface CloudOutcome {
    server_id?: string;
    title?: string;
    counts: Record<string, number>;
    ref_map: Record<string, Record<string, string>>;
    warnings: string[];
    steps: Record<string, unknown>;
    done: string[];
    failed: Array<{ key: string; code: string; message: string }>;
}
export type CloudResult =
    | { status: 'applied'; outcome: CloudOutcome }
    | { status: 'failed'; outcome?: CloudOutcome; error: { code: string; message: string } };

export interface CloudApiError { status: number; code?: string }

export interface CloudApi {
    /** `GET /v1/ai/change-sets?status=awaiting_approval`: the user's own change sets waiting for review. */
    listAwaiting(): Promise<CloudChangeSet[]>;
    /** Atomically `awaiting_approval -> applying` for THIS device. Throws `{ status: 409, code: 'NOT_AWAITING' }` when another device took it or it expired. */
    claim(id: string): Promise<CloudChangeSet | null>;
    reject(id: string, reason?: string): Promise<void>;
    result(id: string, body: CloudResult): Promise<void>;
    /** `applying -> awaiting_approval` (hand a claimed set back). */
    release(id: string): Promise<void>;
    connections(): Promise<CloudConnection[]>;
    updateConnection(id: string, body: { server_scope: 'all' | 'selected'; server_ids?: string[] }): Promise<void>;
    disconnect(id: string): Promise<void>;
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const text = (v: unknown, max: number): string | null => (typeof v === 'string' ? v.slice(0, max) : null);
function time(v: unknown): number | null {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v; // seconds or ms
    if (typeof v === 'string' && v.length <= 40) { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
    return null;
}

/** A self-reported name as plain text: control, zero-width and bidi-override characters removed (they could disguise the name). */
function cleanName(s: string): string {
    let out = '';
    for (const ch of s) {
        const c = ch.codePointAt(0) ?? 0;
        if (c < 0x20 || c === 0x7f || (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff) continue;
        out += ch;
    }
    return out.trim();
}

/**
 * One item exactly like the local bridge's DraftItem, with a KNOWN tool; anything else makes the whole list unreadable (never a partial list: the
 * user approves all of it). For an existing-server set every item must name that server (`args.server_id`) and none may create a server, so the
 * review and the apply can only ever be about the server the review names.
 */
function itemsOf(v: unknown, serverId: string | null): DraftItem[] | null {
    if (!Array.isArray(v) || v.length > 300) return null;
    const out: DraftItem[] = [];
    for (const raw of v) {
        const o = rec(raw);
        if (typeof o.key !== 'string' || o.key.length === 0 || o.key.length > 200 || typeof o.tool !== 'string' || !CLOUD_TOOLS.includes(o.tool)) return null;
        if (!o.args || typeof o.args !== 'object' || Array.isArray(o.args)) return null;
        const args = o.args as Record<string, unknown>;
        if (serverId !== null && (o.tool === NEW_SERVER_TOOL || typeof args.server_id !== 'string' || args.server_id.toLowerCase() !== serverId)) return null;
        out.push({ key: o.key, tool: o.tool as DraftItem['tool'], args });
    }
    return out;
}

/** A change set from the API, or null when it cannot be one (wrong id, no target, no times). Unreadable ITEMS keep the set, with `items: []`. */
export function parseChangeSet(raw: unknown): CloudChangeSet | null {
    const o = rec(raw);
    if (!isCloudUuid(o.id)) return null;
    const newServer = o.new_server === true;
    const serverId = o.server_id === null || o.server_id === undefined ? null : isCloudUuid(o.server_id) ? o.server_id.toLowerCase() : undefined;
    if (serverId === undefined || (!newServer && serverId === null)) return null;
    const requested = time(o.requested_at);
    const expires = time(o.expires_at);
    if (requested === null || expires === null) return null;
    const name = cleanName(text(o.client_name, 60) ?? '');
    return {
        id: o.id.toLowerCase(), connection_id: text(o.connection_id, 64) ?? '', client_name: name || 'An AI assistant', server_id: serverId, new_server: newServer,
        note: text(o.note, 2000), items: itemsOf(o.items, newServer ? null : serverId) ?? [], requested_at: requested, expires_at: expires,
    };
}

export function parseConnection(raw: unknown): CloudConnection | null {
    const o = rec(raw);
    if (typeof o.id !== 'string' || o.id.length === 0 || o.id.length > 64) return null;
    const ids = Array.isArray(o.server_ids) ? o.server_ids.filter(isCloudUuid).slice(0, 500) : [];
    const servers = (Array.isArray(o.servers) ? o.servers : []).flatMap((s) => {
        const x = rec(s);
        return isCloudUuid(x.id) ? [{ id: x.id, name: text(x.name, 100) ?? '' }] : [];
    }).slice(0, 500);
    const name = cleanName(text(o.client_name, 100) ?? '');
    return {
        id: o.id, client_name: name || 'An AI assistant', created_at: time(o.created_at), last_used_at: time(o.last_used_at),
        server_scope: o.server_scope === 'all' ? 'all' : 'selected', server_ids: ids, servers,
    };
}

function toError(e: unknown): CloudApiError {
    const x = e as { response?: { status?: number; data?: { code?: unknown } } };
    const code = x.response?.data?.code;
    return { status: x.response?.status ?? 0, ...(typeof code === 'string' ? { code: code.slice(0, 64) } : {}) };
}

/**
 * The real routes with the given session. `token` and `deviceId` are read on every call, so a refreshed token is picked up. Claim, release and result
 * carry `X-Device-Id` (section 5: the API ties the claim to this device); claim and release have no body.
 */
export function realCloudApi(token: () => string | null, deviceId: () => string | null = () => null): CloudApi {
    const cfg = () => ({ headers: { Authorization: `Bearer ${token() ?? ''}` }, timeout: TIMEOUT_MS });
    const devCfg = () => {
        const dev = deviceId();
        return { headers: { Authorization: `Bearer ${token() ?? ''}`, ...(dev ? { 'X-Device-Id': dev } : {}) }, timeout: TIMEOUT_MS };
    };
    const call = async <T>(fn: () => Promise<T>): Promise<T> => { try { return await fn(); } catch (e) { throw toError(e); } };
    return {
        listAwaiting: () => call(async () => {
            const r = await axios.get(apiUrl`/ai/change-sets`, { ...cfg(), params: { status: 'awaiting_approval' } });
            const rows = Array.isArray(r.data) ? r.data : Array.isArray(rec(r.data).change_sets) ? rec(r.data).change_sets as unknown[] : [];
            return rows.slice(0, 50).map(parseChangeSet).filter((x): x is CloudChangeSet => !!x);
        }),
        claim: (id) => call(async () => parseChangeSet((await axios.post(apiUrl`/ai/change-sets/${id}/claim`, undefined, devCfg())).data)),
        reject: (id, reason) => call(async () => { await axios.post(apiUrl`/ai/change-sets/${id}/reject`, reason ? { reason: reason.slice(0, 300) } : {}, cfg()); }),
        result: (id, body) => call(async () => { await axios.post(apiUrl`/ai/change-sets/${id}/result`, body, devCfg()); }),
        release: (id) => call(async () => { await axios.post(apiUrl`/ai/change-sets/${id}/release`, undefined, devCfg()); }),
        connections: () => call(async () => {
            const r = await axios.get(apiUrl`/ai/connections`, cfg());
            const rows = Array.isArray(r.data) ? r.data : Array.isArray(rec(r.data).connections) ? rec(r.data).connections as unknown[] : [];
            return rows.slice(0, 100).map(parseConnection).filter((x): x is CloudConnection => !!x);
        }),
        updateConnection: (id, body) => call(async () => { await axios.patch(apiUrl`/ai/connections/${id}`, body, cfg()); }),
        disconnect: (id) => call(async () => { await axios.delete(apiUrl`/ai/connections/${id}`, cfg()); }),
    };
}

/** The address a person pastes into ChatGPT or Claude: `<MCP_PUBLIC_URL>/mcp` (VITE_MCP_PUBLIC_URL, default the production host). */
export function mcpConnectorUrl(base: string | undefined = import.meta.env.VITE_MCP_PUBLIC_URL as string | undefined): string {
    const b = (typeof base === 'string' && /^https?:\/\/[^\s/]+/i.test(base.trim()) ? base.trim() : 'https://mcp.cipherline.chat').replace(/\/+$/, '');
    return b.endsWith('/mcp') ? b : `${b}/mcp`;
}
