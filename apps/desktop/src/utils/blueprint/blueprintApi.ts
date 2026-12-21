/**
 * The template / blueprint routes (docs/plans/mod-phase5a-api.md), behind one interface so the dialogs and their tests never touch axios directly.
 * A failure is turned into a `BlueprintFailure` with a sentence a person can read; the codes are the API's `code` field (branch on codes, never on text).
 */
import axios from 'axios';
import type { BlueprintCapabilities, BlueprintPart, BlueprintV1, Op, Plan, Resolution } from '@cipherline/shared';
import { apiUrl } from '../apiPath';
import type { LiveLayout } from './changeTree';

export interface ClientSteps {
    rules_to_publish: { rules: Array<Record<string, unknown>>; lists: Array<Record<string, unknown>>; rule_ids: string[] } | null;
    /** `message_id` is never sent by the API: it is set on a PENDING card that was posted but not pinned, so a retry only pins it (never a second copy). */
    info_cards: Array<{ ref: string; channel_id: string; pin: 'top' | 'bottom' | null; card: Record<string, unknown>; fallback_text: string; message_id?: string }>;
    welcome_text: { channel_id: string; text: string } | null;
}

export interface PlanBody {
    bundle: BlueprintV1 | Record<string, unknown>;
    parts?: BlueprintPart[];
    merge?: { safety?: 'keep_stronger' | 'use_template'; objects?: Resolution };
    choices?: Record<string, Resolution>;
    source?: { kind: 'template' | 'file'; template_id?: string };
}

export interface PlanView {
    ok: true;
    fingerprint: string;
    can_apply: boolean;
    plan: Plan;
    blocked: Array<Extract<Op, { op: 'blocked' }>>;
    warnings: string[];
    title: string;
    template: { id: string; version: string } | null;
}

export interface ApplyResult {
    ok: true;
    apply_id: string;
    replayed: boolean;
    title: string;
    snapshot_id: string | null;
    undo_until: string;
    ref_map: Record<string, Record<string, string>>;
    counts: Plan['counts'];
    warnings: string[];
    client_steps: ClientSteps;
}
export interface CreateResult extends Omit<ApplyResult, 'snapshot_id' | 'undo_until'> { server_id: string; server: { server_id: string; name: string } & Record<string, unknown> }

export interface AppliedRow { id: string; kind: 'apply' | 'create'; title: string; source: string; snapshot_id: string | null; created_at: string; undone_at: string | null; undo_until: string; can_undo: boolean }

export { describeFailure, type BlueprintFailure, type BlueprintFailureCode } from './blueprintFailure';

export interface BlueprintApi {
    capabilities(): Promise<BlueprintCapabilities | null>;
    create(body: PlanBody & { name?: string; description?: string; icon_attachment?: string; icon_key_b64?: string; icon_nonce_b64?: string }, idempotencyKey: string): Promise<CreateResult>;
    plan(serverId: string, body: PlanBody): Promise<PlanView>;
    apply(serverId: string, body: PlanBody & { base_fingerprint?: string }, idempotencyKey: string): Promise<ApplyResult>;
    undo(serverId: string, applyId: string): Promise<{ ok: true; removed: Record<string, number>; kept: { channels: number; categories: number } }>;
    applies(serverId: string): Promise<AppliedRow[]>;
    exportDescribed(serverId: string): Promise<BlueprintV1>;
    /** The live channel list's layout (divider categories, sub-categories, dividers), for the review's channel preview. Display only. */
    channelLayout?(serverId: string): Promise<LiveLayout>;
    pinCard(serverId: string, channelId: string, messageId: string, position: 'top' | 'bottom'): Promise<void>;
}

export const newIdempotencyKey = (): string => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** `via: 'mcp'` labels every request as made for an AI-assistant-proposed change the user approved (`X-Cipherline-Via`; the API stamps it into the audit rows). A label only. */
export function realBlueprintApi(token: string | null, opts: { via?: 'mcp' } = {}): BlueprintApi {
    const auth = { headers: { Authorization: `Bearer ${token ?? ''}`, ...(opts.via ? { 'X-Cipherline-Via': opts.via } : {}) } };
    const idem = (key: string) => ({ headers: { ...auth.headers, 'Idempotency-Key': key } });
    return {
        async capabilities() {
            try { return (await axios.get(apiUrl`/server-blueprints/capabilities`, auth)).data as BlueprintCapabilities; }
            catch { return null; } // fail CLOSED: an API that cannot answer shows no templates
        },
        create: async (body, key) => (await axios.post(apiUrl`/server-blueprints`, body, idem(key))).data as CreateResult,
        plan: async (sid, body) => (await axios.post(apiUrl`/servers/${sid}/blueprint/plan`, body, auth)).data as PlanView,
        apply: async (sid, body, key) => (await axios.post(apiUrl`/servers/${sid}/blueprint/apply`, body, idem(key))).data as ApplyResult,
        undo: async (sid, applyId) => (await axios.post(apiUrl`/servers/${sid}/blueprint/undo`, { apply_id: applyId }, auth)).data,
        applies: async (sid) => ((await axios.get(apiUrl`/servers/${sid}/blueprint/applies`, auth)).data?.applies ?? []) as AppliedRow[],
        exportDescribed: async (sid) => (await axios.get(apiUrl`/servers/${sid}/blueprint`, auth)).data as BlueprintV1,
        channelLayout: (sid) => fetchLiveLayout(sid, token),
        async pinCard(sid, channelId, messageId, position) { await axios.put(apiUrl`/servers/${sid}/channels/${channelId}/info-card`, { message_id: messageId, position }, auth); },
    };
}

/**
 * The server's channel list as the app loads it: `tree=1` categories (sub-category parents, divider-category looks) and every divider (both
 * lists). Read-only; a failed half comes back empty, so the preview just draws less.
 */
export async function fetchLiveLayout(serverId: string, token: string | null): Promise<LiveLayout> {
    const auth = { headers: { Authorization: `Bearer ${token ?? ''}` } };
    const list = (r: { data?: unknown }): Array<Record<string, unknown>> => (Array.isArray(r.data) ? r.data.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);
    const [cats, divs] = await Promise.all([
        axios.get(apiUrl`/servers/${serverId}/categories?tree=1`, auth).catch(() => ({ data: [] })),
        axios.get(apiUrl`/servers/${serverId}/dividers?list=all`, auth).catch(() => ({ data: [] })),
    ]);
    const str = (v: unknown) => (typeof v === 'string' ? v : null);
    return {
        categories: list(cats).filter((c) => typeof c.category_id === 'string').map((c) => ({
            category_id: c.category_id as string, parent_category_id: str(c.parent_category_id), header_style: str(c.header_style), header_color: str(c.header_color), icon_name: str(c.icon_name),
        })),
        dividers: list(divs).filter((d) => typeof d.divider_id === 'string').map((d) => ({
            divider_id: d.divider_id as string, parent_category_id: str(d.parent_category_id), position: typeof d.position === 'number' ? d.position : 0,
            style: str(d.style) ?? 'line', label: str(d.label), color: str(d.color),
        })),
    };
}

/** What deleting channels / categories would destroy (GET servers/:sid/delete-impact, API 2026-12-12). Counts only. */
export interface DeleteImpact { messages: number; channels: Array<{ channel_id: string; messages: number }> }
/**
 * Asked once when a person presses Apply on a review that deletes channels. Null when it cannot be answered (an API that predates the route,
 * offline, no permission): the confirmation then says plainly that the count is unknown. Never throws.
 */
export async function fetchDeleteImpact(serverId: string, token: string | null, ids: { channels: string[]; categories: string[] }): Promise<DeleteImpact | null> {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const ch = [...new Set(ids.channels.filter((x) => uuid.test(x)))].slice(0, 50);
    const cats = [...new Set(ids.categories.filter((x) => uuid.test(x)))].slice(0, 50);
    if (!ch.length && !cats.length) return null;
    const q = [ch.length ? `channels=${ch.join(',')}` : '', cats.length ? `categories=${cats.join(',')}` : ''].filter(Boolean).join('&');
    try {
        const r = await axios.get(`${apiUrl`/servers/${serverId}/delete-impact`}?${q}`, { headers: { Authorization: `Bearer ${token ?? ''}` } });
        const d = r.data as { messages?: unknown; channels?: unknown };
        if (typeof d?.messages !== 'number' || !Number.isFinite(d.messages) || !Array.isArray(d.channels)) return null;
        const channels = d.channels.flatMap((c) => {
            const o = c as { channel_id?: unknown; messages?: unknown };
            return typeof o?.channel_id === 'string' && typeof o.messages === 'number' && Number.isFinite(o.messages) ? [{ channel_id: o.channel_id, messages: Math.max(0, Math.floor(o.messages)) }] : [];
        });
        return { messages: Math.max(0, Math.floor(d.messages)), channels };
    } catch { return null; }
}
