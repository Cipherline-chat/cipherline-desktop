/**
 * "Direct ops" of an AI-proposed change set (docs/plans/cloud-mcp.md section 6): edits, renames, deletes, a few server-run settings and member actions.
 * The blueprint cannot express these (it only adds and modifies by name and never deletes), so each one is a plain REST call the user could have made
 * by hand, made with the user's own session and `X-Cipherline-Via: mcp`, only after the user ticked its red row and clicked Apply.
 *
 * Pure: `prepareDirect` turns draft items plus the server's CURRENT state into (a) review rows that carry the CURRENT names (never the assistant's words),
 * (b) the ordered REST calls, and (c) problems that block Apply. The same function builds the dry run (`batch.plan`) and the apply (`batch.apply`), and
 * `directFingerprint` is part of the plan fingerprint, so a state that moved between review and Apply re-plans instead of applying a list nobody saw.
 *
 * Owner decisions 2026-12-07: deletes (channels, categories, roles, automations, role pickers) and member actions (kick, ban, unban, timeout,
 * remove_timeout, warn, add_role, remove_role) are allowed, each only as a RED row. Still never: sending messages, invites, ownership, server delete,
 * trusted admins, purge / bulk, deleting messages.
 */
import { CHANNEL_ICON_NAMES, Permissions, isRef, mapRefFields, permBits, permsToString, type BlueprintV1 } from '@cipherline/shared';
import { categoryContents } from '../../components/server/categoryDelete';
import { DIRECT_TOOLS, dangerousPermissions, isDirectTool, type BatchGroup, type DirectTool, type DraftItem } from './batch';
import { isUuid } from './execShared';
import * as i18n from '../../i18n';

export { DIRECT_TOOLS, isDirectTool, type DirectTool };
export const DIRECT_GROUP: BatchGroup = 'direct';
export const MEMBER_ACTIONS = ['kick', 'ban', 'unban', 'timeout', 'remove_timeout', 'warn', 'add_role', 'remove_role'] as const;
export type MemberAction = (typeof MEMBER_ACTIONS)[number];

/** Header names: the label the API stamps into the audit rows ("via AI assistant"). A label only, never access control. */
export const VIA_HEADER = { 'X-Cipherline-Via': 'mcp' } as const;

// ------------------------------------------------------------------ IO (injected)

export interface DirectIo {
    /** GET one API route (path relative to the API base) with the user's session. Throws `{ status, code? }`. */
    get(path: string, params?: Record<string, unknown>): Promise<unknown>;
    /** A write with the user's session AND `X-Cipherline-Via: mcp`. Throws `{ status, code?, message? }`. */
    send(method: 'PATCH' | 'PUT' | 'POST' | 'DELETE', path: string, body?: Record<string, unknown>): Promise<unknown>;
}

export interface DirectCall { method: 'PATCH' | 'PUT' | 'POST' | 'DELETE'; path: string; body?: Record<string, unknown> }
export interface DirectOp { key: string; tool: DirectTool; calls: DirectCall[] }
/** One review row. `red` rows are also listed in the plan's `dangerous` (the existing tick mechanism). */
export interface DirectRow { key: string; tool: DirectTool; kind: 'edit' | 'delete' | 'member'; text: string; lines: string[]; red: boolean; target?: DirectTarget }
/**
 * WHAT a row acts on, so the review can place it in the server's tree (utils/blueprint/changeTree.ts). Display only: the calls above are what run,
 * and the review fingerprint covers the text and lines, never this. `id` is the server's id (or `pending:<ref>` for something this set adds).
 */
export interface DirectTarget {
    kind: 'channel' | 'category' | 'role' | 'everyone' | 'automation' | 'menu' | 'server' | 'member' | 'setting';
    id: string | null;
    name: string;
    /** The new name, when the row renames it. */
    rename?: string;
    /** The category it moves into (`id: null` = out of any category). */
    moveTo?: { id: string | null; name: string | null };
    /** A new position (reorder). */
    position?: number;
    /** A category deleted together with everything in it, and what that is. */
    withContents?: { channels: number; subcategories: number; dividers: number };
    /** How many members hold a role that is deleted (when the member list could be read). */
    holders?: number;
}
export interface DirectFailure { key: string; code: string; message: string }

// ------------------------------------------------------------------ the server's current state

export interface MemberInfo { name: string; username: string; roleIds: string[] }
export interface DirectState {
    described: BlueprintV1 | null;
    everyoneRoleId: string | null;
    members: Map<string, MemberInfo>;
    bans: Map<string, { name: string }>;
    lists: { categories: Array<{ category_id: string; parent_category_id?: string | null }>; channels: Array<{ channel_id: string; parent_category_id?: string | null }>; dividers: Array<{ divider_id: string; parent_category_id: string | null }> } | null;
    myPerms: bigint | null;
    /** What could not be read (a problem for the ops that need it, never silently skipped). */
    unreadable: string[];
}
export const emptyDirectState = (described: BlueprintV1 | null = null): DirectState => ({ described, everyoneRoleId: null, members: new Map(), bans: new Map(), lists: null, myPerms: null, unreadable: [] });

const enc = encodeURIComponent;
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const lc = (s: string) => s.toLowerCase();
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(rec) : []);

export const directItems = (items: readonly DraftItem[]): DraftItem[] => items.filter((i) => isDirectTool(i.tool));

/** Reads exactly what the ops in `items` need (nothing for tools that do not need it). A read that fails is recorded, not thrown. */
export async function loadDirectState(io: DirectIo, serverId: string, items: readonly DraftItem[], described: BlueprintV1 | null): Promise<DirectState> {
    const st = emptyDirectState(described);
    const d = directItems(items);
    const has = (t: DirectTool) => d.some((i) => i.tool === t);
    const sid = enc(serverId);
    const memberOps = d.filter((i) => i.tool === 'member_action');
    const tasks: Array<Promise<void>> = [];
    const guard = (what: string, f: () => Promise<void>) => tasks.push(f().catch(() => { st.unreadable.push(what); }));
    guard('your permissions', async () => { const p = rec(await io.get(`/servers/${sid}/me/permissions`)); st.myPerms = typeof p.permissions === 'string' && /^\d{1,24}$/.test(p.permissions) ? BigInt(p.permissions) : null; });
    if (has('set_everyone_permissions')) guard('the roles', async () => { st.everyoneRoleId = rows(await io.get(`/servers/${sid}/roles`)).find((r) => r.is_everyone === true)?.role_id as string ?? null; });
    if (has('delete_role') || memberOps.length > 0) guard('the member list', async () => {
        for (const m of rows(await io.get(`/servers/${sid}/members`))) {
            if (!isUuid(m.user_id)) continue;
            const username = typeof m.username === 'string' ? m.username : 'unknown';
            const nick = typeof m.nickname === 'string' && m.nickname.trim() ? m.nickname : null;
            st.members.set(lc(m.user_id), { name: nick ?? username, username, roleIds: (Array.isArray(m.role_ids) ? m.role_ids : []).filter((x): x is string => typeof x === 'string').map(lc) });
        }
    });
    if (memberOps.some((i) => i.args.action === 'unban' || i.args.action === 'ban')) guard('the ban list', async () => {
        for (const b of rows(await io.get(`/servers/${sid}/bans`))) if (isUuid(b.user_id)) st.bans.set(lc(b.user_id), { name: typeof b.username === 'string' ? b.username : 'unknown' });
    });
    if (d.some((i) => i.tool === 'delete_category' && i.args.with_channels === true)) guard('the channel list', async () => {
        const [cats, chans, divs] = await Promise.all([io.get(`/servers/${sid}/categories`), io.get(`/servers/${sid}/channels`), io.get(`/servers/${sid}/dividers`)]);
        st.lists = {
            categories: rows(cats).filter((c) => typeof c.category_id === 'string').map((c) => ({ category_id: c.category_id as string, parent_category_id: (c.parent_category_id as string | null | undefined) ?? null })),
            channels: rows(chans).filter((c) => typeof c.channel_id === 'string').map((c) => ({ channel_id: c.channel_id as string, parent_category_id: (c.parent_category_id as string | null | undefined) ?? null })),
            dividers: rows(divs).filter((c) => typeof c.divider_id === 'string').map((c) => ({ divider_id: c.divider_id as string, parent_category_id: (c.parent_category_id as string | null | undefined) ?? null })),
        };
    });
    await Promise.all(tasks);
    return st;
}

// ------------------------------------------------------------------ resolution

interface Target { id: string; name: string; pending: boolean; cur: Record<string, unknown> | null }
type Kind = 'role' | 'category' | 'channel' | 'automation' | 'menu';
class Problem extends Error { constructor(m: string) { super(m); } }

export interface PrepareCtx {
    /** `plan`: refs the same change set creates are accepted as pending. `apply`: every ref must resolve (through the blueprint apply's ref_map or the server). */
    mode: 'plan' | 'apply';
    serverId: string;
    state: DirectState;
    /** Apply only: ref -> id from the blueprint apply (`ref_map`, flattened). */
    refMap?: Readonly<Record<string, string>>;
    /** Plan only: the refs the blueprint half of this change set creates. */
    pendingRefs?: ReadonlySet<string>;
}

/** Flatten the apply's `{ roles: { 'r:mods': id }, ... }` into one ref -> id map. */
export function flattenRefMap(m: Record<string, Record<string, string>> | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const g of Object.values(m ?? {})) for (const [r, id] of Object.entries(g ?? {})) out[lc(r)] = id;
    return out;
}

/** Every ref the blueprint half of a change set defines (used to tell "created in this set" from "does not exist"). */
export function bundleRefs(b: BlueprintV1 | null): Set<string> {
    const s = new Set<string>();
    for (const r of b?.structure?.roles ?? []) s.add(lc(r.ref));
    for (const c of b?.structure?.categories ?? []) s.add(lc(c.ref));
    for (const c of b?.structure?.channels ?? []) s.add(lc(c.ref));
    for (const a of b?.automations ?? []) s.add(lc(a.ref));
    for (const m of b?.role_menus ?? []) s.add(lc(m.ref));
    return s;
}

const LABEL: Record<Kind, string> = {
    get role() { return i18n.t('role'); }, get category() { return i18n.t('category'); }, get channel() { return i18n.t('channel'); },
    get automation() { return i18n.t('automation'); }, get menu() { return i18n.t('role picker'); },
};

function listOf(st: DirectState, kind: Kind): Array<{ ref: string; id?: string; name: string; raw: Record<string, unknown> }> {
    const b = st.described;
    const wrap = (l: ReadonlyArray<{ ref: string; id?: string; name?: string }> | undefined) => (l ?? []).map((x) => ({ ref: x.ref, id: x.id, name: String(x.name ?? x.ref), raw: x as unknown as Record<string, unknown> }));
    switch (kind) {
        case 'role': return wrap(b?.structure?.roles);
        case 'category': return wrap(b?.structure?.categories);
        case 'channel': return wrap(b?.structure?.channels);
        case 'automation': return (b?.automations ?? []).map((a) => ({ ref: a.ref, id: a.id, name: String(rec(a.doc).name ?? a.ref), raw: a as unknown as Record<string, unknown> }));
        case 'menu': return (b?.role_menus ?? []).map((m) => ({ ref: m.ref, id: m.id, name: String(rec(m.menu).name ?? m.ref), raw: m as unknown as Record<string, unknown> }));
    }
}

function target(ctx: PrepareCtx, kind: Kind, x: unknown): Target {
    if (typeof x !== 'string' || !x) throw new Problem(i18n.t('A {kind} is missing.', { kind: LABEL[kind] }));
    const key = lc(x);
    if (kind === 'role' && key === 'r:everyone') {
        if (!ctx.state.everyoneRoleId && ctx.mode === 'apply') throw new Problem(i18n.t('Could not find the @everyone role.'));
        return { id: ctx.state.everyoneRoleId ?? 'everyone', name: '@everyone', pending: false, cur: null };
    }
    const found = listOf(ctx.state, kind).find((e) => lc(e.ref) === key || (e.id && lc(e.id) === key));
    if (found?.id) return { id: found.id, name: found.name, pending: false, cur: found.raw };
    if (isUuid(x)) throw new Problem(i18n.t('No {kind} with id {id} exists on this server.', { kind: LABEL[kind], id: x }));
    if (isRef(x)) {
        const mapped = ctx.refMap?.[key];
        if (mapped) return { id: mapped, name: x, pending: false, cur: null };
        if (ctx.mode === 'plan' && ctx.pendingRefs?.has(key)) return { id: `pending:${key}`, name: x, pending: true, cur: null };
        throw new Problem(ctx.mode === 'apply' ? i18n.t('{ref} was not created, so it cannot be used (was the part that adds it left out?).', { ref: x }) : i18n.t('{ref} is not a {kind} on this server or in this change set.', { ref: x, kind: LABEL[kind] }));
    }
    throw new Problem(i18n.t('{ref} is not a {kind} on this server.', { ref: x, kind: LABEL[kind] }));
}

/** Replace the refs inside a server-run document with ids, field by field, exactly as the blueprint apply does. Unresolved refs stay (the API then refuses the document). */
function substitute<T>(ctx: PrepareCtx, doc: T): T {
    if (ctx.mode === 'plan') return doc;
    const id = (s: string): string => {
        const k = lc(s);
        if (k === 'r:everyone' && ctx.state.everyoneRoleId) return ctx.state.everyoneRoleId;
        const hit = ctx.refMap?.[k] ?? (['role', 'category', 'channel', 'automation', 'menu'] as const).flatMap((kind) => listOf(ctx.state, kind)).find((e) => lc(e.ref) === k)?.id;
        return hit ?? s;
    };
    return mapRefFields(doc, (s) => (isRef(s) ? id(s) : s));
}

// ------------------------------------------------------------------ wording

const q = (s: unknown, max = 80): string => { const t = String(s ?? ''); return `“${t.length > max ? `${t.slice(0, max)}…` : t}”`; };
const none = (v: unknown): string => (v === null || v === undefined || v === '' ? i18n.t('none') : String(v));
const was = (label: string, from: string, to: string): string => i18n.t('{label}: {from} → {to}', { label, from, to });
const now = (label: string, value: string): string => i18n.t('{label}: {value}', { label, value });
const chg = (label: string, from: unknown, to: unknown): string => (from === undefined
    ? now(label, to === null || to === '' ? i18n.t('cleared') : q(to))
    : was(label, from === null || from === '' ? i18n.t('none') : q(from), to === null || to === '' ? i18n.t('none') : q(to)));
const onOff = (v: boolean): string => (v ? i18n.t('on') : i18n.t('off'));
const flag = (label: string, from: boolean | undefined, to: boolean): string => (from === undefined ? now(label, onOff(to)) : was(label, onOff(from), onOff(to)));
const ch = (t: Target): string => `#${t.name}`;
const permWords = (names: readonly string[]) => names.map((x) => x.toLowerCase().replace(/_/g, ' ')).join(', ');

export function durationText(seconds: number): string {
    if (seconds % 604800 === 0 && seconds >= 604800) return i18n.t('{count, plural, one {# week} other {# weeks}}', { count: seconds / 604800 });
    if (seconds % 86400 === 0 && seconds >= 86400) return i18n.t('{count, plural, one {# day} other {# days}}', { count: seconds / 86400 });
    if (seconds % 3600 === 0 && seconds >= 3600) return i18n.t('{count, plural, one {# hour} other {# hours}}', { count: seconds / 3600 });
    if (seconds % 60 === 0) return i18n.t('{count, plural, one {# minute} other {# minutes}}', { count: seconds / 60 });
    return i18n.t('{count, plural, one {# second} other {# seconds}}', { count: seconds });
}

const checkPerms = (names: readonly string[]): void => { const bad = names.filter((n) => permBits([n]) === 0n); if (bad.length) throw new Problem(i18n.t('{count, plural, one {Unknown permission: {bad}.} other {Unknown permissions: {bad}.}}', { bad: bad.slice(0, 5).join(', '), count: bad.length })); };
const colorInt = (hex: unknown): number => (typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex) ? parseInt(hex.slice(1), 16) : -1);

/** The permission a tool needs, when it is knowable from the user's own bits (the API stays the real gate). */
function needs(tool: DirectTool, action?: unknown): bigint | null {
    switch (tool) {
        case 'update_server': return Permissions.MANAGE_SERVER;
        case 'edit_channel': case 'edit_category': case 'delete_channel': case 'delete_category': return Permissions.MANAGE_CHANNELS;
        case 'edit_role': case 'delete_role': case 'set_everyone_permissions': return Permissions.MANAGE_ROLES;
        case 'member_action':
            switch (action) {
                case 'kick': return Permissions.KICK_MEMBERS;
                case 'ban': case 'unban': return Permissions.BAN_MEMBERS;
                case 'timeout': case 'remove_timeout': case 'warn': return Permissions.MUTE_MEMBERS;
                case 'add_role': case 'remove_role': return Permissions.MANAGE_ROLES;
            }
            return null;
        default: return null;
    }
}
const PERM_WORD: Array<[bigint, string]> = [
    [Permissions.MANAGE_SERVER, i18n.msg('manage the server')], [Permissions.MANAGE_CHANNELS, i18n.msg('manage channels')], [Permissions.MANAGE_ROLES, i18n.msg('manage roles')],
    [Permissions.KICK_MEMBERS, i18n.msg('kick members')], [Permissions.BAN_MEMBERS, i18n.msg('ban members')], [Permissions.MUTE_MEMBERS, i18n.msg('time out members')],
];

// ------------------------------------------------------------------ one item -> rows + calls

interface Built { calls: DirectCall[]; row: Omit<DirectRow, 'key' | 'tool'> }
const base = (ctx: PrepareCtx) => `/servers/${enc(ctx.serverId)}`;

/** An approved icon name, or '' to clear (the REST routes clear on '' and the channel route cannot take null). */
function iconName(v: unknown): string {
    if (v === null || v === '') return '';
    if (typeof v !== 'string' || !(CHANNEL_ICON_NAMES as readonly string[]).includes(v)) throw new Problem(i18n.t('“{icon}” is not one of the app’s icons.', { icon: String(v).slice(0, 40) }));
    return v;
}

function member(ctx: PrepareCtx, a: Record<string, unknown>): { id: string; label: string } {
    const id = typeof a.member_user_id === 'string' && isUuid(a.member_user_id) ? lc(a.member_user_id) : null;
    if (!id) throw new Problem(i18n.t('Cipherline could not tell which member this is (the request did not carry a member).'));
    const action = a.action;
    const m = ctx.state.members.get(id);
    const b = ctx.state.bans.get(id);
    if (action === 'unban') { if (!b) throw new Problem(m ? i18n.t('{name} is not banned.', { name: m.name }) : i18n.t('That person is not on the ban list of this server.')); return { id, label: b.name }; }
    if (action === 'ban' && !m && !b) throw new Problem(i18n.t('That person is not a member of this server.'));
    if (action === 'ban' && !m && b) throw new Problem(i18n.t('{name} is already banned.', { name: b.name }));
    if (!m) { if (ctx.state.unreadable.includes('the member list')) throw new Problem(i18n.t('Cipherline could not read the member list, so it cannot show you who this is.')); throw new Problem(i18n.t('That person is not a member of this server (they may have left).')); }
    return { id, label: m.name === m.username ? `${m.name}` : `${m.name} (@${m.username})` };
}

/** The tree target of an edit: who, and whether it is renamed, moved or reordered. */
function targetOf(kind: 'channel' | 'category' | 'role' | 'everyone', t: Target, a: Record<string, unknown>, moveTo?: DirectTarget['moveTo']): DirectTarget {
    return {
        kind, id: t.id, name: t.name,
        ...(typeof a.name === 'string' && a.name !== t.name ? { rename: a.name } : {}),
        ...(moveTo ? { moveTo } : {}),
        ...(typeof a.position === 'number' ? { position: a.position } : {}),
    };
}

function buildOne(ctx: PrepareCtx, it: DraftItem): Built {
    const a = it.args;
    const root = base(ctx);
    const tool = it.tool as DirectTool;
    const need = needs(tool, a.action);
    if (need !== null && ctx.state.myPerms !== null && (ctx.state.myPerms & Permissions.ADMINISTRATOR) === 0n && (ctx.state.myPerms & need) === 0n) {
        throw new Problem(i18n.t('Your account cannot {action} on this server, so this cannot be applied.', { action: i18n.tDynamic(PERM_WORD.find(([b]) => b === need)?.[1] ?? i18n.msg('do this')) }));
    }
    switch (tool) {
        case 'update_server': {
            const s = ctx.state.described?.server;
            const body: Record<string, unknown> = {};
            const lines: string[] = [];
            if (a.name !== undefined) { body.name = a.name; lines.push(chg(i18n.t('Name'), s?.name, a.name)); }
            if (a.description !== undefined) { body.description = a.description ?? ''; lines.push(chg(i18n.t('Description'), s?.description ?? undefined, a.description)); }
            if (a.default_notification_level !== undefined) { body.default_notification_level = a.default_notification_level; lines.push(s?.default_notification_level ? was(i18n.t('Default notifications'), String(s.default_notification_level), String(a.default_notification_level)) : now(i18n.t('Default notifications'), String(a.default_notification_level))); }
            if (a.system_channel !== undefined) {
                if (a.system_channel === null) { body.system_channel_id = null; lines.push(i18n.t('Welcome and system messages: turned off')); }
                else { const c = target(ctx, 'channel', a.system_channel); body.system_channel_id = c.id; lines.push(i18n.t('Welcome and system messages go to {channel}', { channel: ch(c) })); }
            }
            if (!lines.length) throw new Problem(i18n.t('The server change does not change anything.'));
            return { calls: [{ method: 'PATCH', path: root, body }], row: { kind: 'edit', text: s?.name ? i18n.t('Change the server {name}', { name: q(s.name) }) : i18n.t('Change the server settings'), lines, red: false, target: { kind: 'server', id: null, name: s?.name ?? '', ...(typeof a.name === 'string' && a.name !== s?.name ? { rename: a.name } : {}) } } };
        }
        case 'edit_channel': {
            const c = target(ctx, 'channel', a.channel);
            const cur = c.cur ?? {};
            const body: Record<string, unknown> = {};
            const lines: string[] = [];
            if (a.name !== undefined) { body.name = a.name; lines.push(chg(i18n.t('Name'), cur.name, a.name)); }
            if (a.topic !== undefined) { body.topic = a.topic ?? ''; lines.push(chg(i18n.t('Topic'), c.cur ? (cur.topic ?? null) : undefined, a.topic)); }
            if (a.category !== undefined) {
                if (a.category === null) { body.parent_category_id = ''; lines.push(i18n.t('Moved out of its category')); }
                else { const k = target(ctx, 'category', a.category); body.parent_category_id = k.id; lines.push(i18n.t('Moved into the category {name}', { name: q(k.name) })); }
            }
            if (a.position !== undefined) { body.position = a.position; lines.push(was(i18n.t('Position'), String(cur.position ?? '?'), String(a.position))); }
            if (a.slowmode_seconds !== undefined) { body.slowmode_seconds = a.slowmode_seconds; const slow = (n: number) => (n > 0 ? durationText(n) : i18n.t('off')); const to = slow(Number(a.slowmode_seconds) || 0); lines.push(c.cur ? was(i18n.t('Slow mode'), slow(Number(cur.slowmode_seconds ?? 0) || 0), to) : now(i18n.t('Slow mode'), to)); }
            if (a.age_restricted !== undefined) { body.age_restricted = a.age_restricted; lines.push(flag(i18n.t('Age-restricted'), c.cur ? cur.age_restricted === true : undefined, a.age_restricted === true)); }
            if (a.member_limit !== undefined) { body.member_limit = a.member_limit; lines.push(c.cur ? was(i18n.t('Call size limit'), none(cur.member_limit), none(a.member_limit)) : now(i18n.t('Call size limit'), none(a.member_limit))); }
            if (a.max_calls !== undefined) { body.max_calls = a.max_calls; lines.push(now(i18n.t('Most calls at once'), a.max_calls === null || a.max_calls === undefined ? i18n.t('no limit') : String(a.max_calls))); }
            if (a.end_call_when_starter_leaves !== undefined) { body.end_call_when_starter_leaves = a.end_call_when_starter_leaves; lines.push(flag(i18n.t('End a call when whoever started it leaves'), undefined, !!a.end_call_when_starter_leaves)); }
            if (a.icon_emoji !== undefined) { body.icon_emoji = a.icon_emoji ?? ''; lines.push(chg(i18n.t('Icon'), undefined, a.icon_emoji)); }
            if (a.icon_name !== undefined) { body.icon_name = iconName(a.icon_name); lines.push(body.icon_name ? now(i18n.t('Icon'), String(body.icon_name)) : i18n.t('Icon removed')); }
            if (!lines.length) throw new Problem(i18n.t('The change to {channel} does not change anything.', { channel: ch(c) }));
            const moveTo = a.category === undefined ? undefined : a.category === null ? { id: null, name: null } : (() => { const k = target(ctx, 'category', a.category); return { id: k.id, name: k.name }; })();
            return { calls: [{ method: 'PATCH', path: `${root}/channels/${enc(c.id)}`, body }], row: { kind: 'edit', text: i18n.t('Change {channel}', { channel: ch(c) }), lines, red: false, target: targetOf('channel', c, a, moveTo) } };
        }
        case 'edit_category': {
            const c = target(ctx, 'category', a.category);
            const cur = c.cur ?? {};
            const body: Record<string, unknown> = {};
            const lines: string[] = [];
            if (a.name !== undefined) { body.name = a.name; lines.push(chg(i18n.t('Name'), cur.name, a.name)); }
            if (a.position !== undefined) { body.position = a.position; lines.push(was(i18n.t('Position'), String(cur.position ?? '?'), String(a.position))); }
            if (a.icon_emoji !== undefined) {
                if (a.icon_emoji !== '' && a.icon_emoji !== null) throw new Problem(i18n.t('Category icons are chosen from a fixed list now, so an emoji cannot be set. Only clearing the icon is supported.'));
                body.icon_emoji = ''; lines.push(i18n.t('Icon removed'));
            }
            if (a.icon_name !== undefined) { body.icon_name = iconName(a.icon_name); lines.push(body.icon_name ? now(i18n.t('Icon'), String(body.icon_name)) : i18n.t('Icon removed')); }
            if (a.header_style !== undefined) { body.header_style = a.header_style; lines.push(a.header_style === null ? i18n.t('Shown as an ordinary category') : i18n.t('Shown as a divider ({style})', { style: String(a.header_style) })); }
            if (a.header_color !== undefined) { body.header_color = a.header_color; lines.push(now(i18n.t('Divider colour'), a.header_color === null || a.header_color === undefined ? i18n.t('default') : String(a.header_color))); }
            if (!lines.length) throw new Problem(i18n.t('The change to the category {name} does not change anything.', { name: q(c.name) }));
            return { calls: [{ method: 'PATCH', path: `${root}/categories/${enc(c.id)}`, body }], row: { kind: 'edit', text: i18n.t('Change the category {name}', { name: q(c.name) }), lines, red: false, target: targetOf('category', c, a) } };
        }
        case 'edit_role': {
            const r = target(ctx, 'role', a.role);
            const cur = r.cur ?? {};
            const body: Record<string, unknown> = {};
            const lines: string[] = [];
            let red = false;
            if (a.name !== undefined) { body.name = a.name; lines.push(chg(i18n.t('Name'), cur.name, a.name)); }
            if (a.color !== undefined) { body.color = colorInt(a.color); lines.push(r.cur ? was(i18n.t('Colour'), none(cur.color), none(a.color)) : now(i18n.t('Colour'), none(a.color))); }
            if (a.secondary_color !== undefined) { body.secondary_color = colorInt(a.secondary_color); lines.push(now(i18n.t('Second colour (gradient)'), none(a.secondary_color))); }
            if (a.hoisted !== undefined) { body.hoisted = a.hoisted; lines.push(flag(i18n.t('Shown separately in the member list'), r.cur ? cur.hoisted === true : undefined, a.hoisted === true)); }
            if (a.mentionable !== undefined) { body.mentionable = a.mentionable; lines.push(flag(i18n.t('Anyone can mention it'), r.cur ? cur.mentionable === true : undefined, a.mentionable === true)); }
            if (a.icon_emoji !== undefined) { body.icon_emoji = a.icon_emoji ?? ''; lines.push(chg(i18n.t('Icon'), undefined, a.icon_emoji)); }
            if (a.permissions !== undefined) {
                const want = a.permissions as string[];
                checkPerms(want);
                body.permissions = permsToString(permBits(want));
                if (r.cur) {
                    const before = new Set((cur.permissions as string[] | undefined) ?? []);
                    const added = want.filter((x) => !before.has(x));
                    const removed = [...before].filter((x) => !want.includes(x));
                    if (added.length) lines.push(now(i18n.t('Gains'), permWords(added)));
                    if (removed.length) lines.push(now(i18n.t('Loses'), permWords(removed)));
                    if (!added.length && !removed.length) lines.push(i18n.t('Permissions: no change'));
                    const bad = dangerousPermissions(added);
                    if (bad.length) { red = true; lines.push(i18n.t('Needs your OK: the role would be able to {permissions}.', { permissions: permWords(bad) })); }
                } else {
                    lines.push(now(i18n.t('Permissions set to'), want.length ? permWords(want) : i18n.t('none')));
                    const bad = dangerousPermissions(want);
                    if (bad.length) { red = true; lines.push(i18n.t('Needs your OK: the role would be able to {permissions}.', { permissions: permWords(bad) })); }
                }
            }
            if (!lines.length) throw new Problem(i18n.t('The change to the role {name} does not change anything.', { name: q(r.name) }));
            return { calls: [{ method: 'PATCH', path: `${root}/roles/${enc(r.id)}`, body }], row: { kind: 'edit', text: i18n.t('Change the role {name}', { name: q(r.name) }), lines, red, target: targetOf(r.name === '@everyone' ? 'everyone' : 'role', r, a) } };
        }
        case 'set_everyone_permissions': {
            const want = a.permissions as string[];
            checkPerms(want);
            const before = new Set<string>(ctx.state.described?.structure?.everyone_permissions ?? []);
            const added = want.filter((x) => !before.has(x));
            const removed = [...before].filter((x) => !want.includes(x));
            const lines = [added.length ? now(i18n.t('Everyone gains'), permWords(added)) : '', removed.length ? now(i18n.t('Everyone loses'), permWords(removed)) : ''].filter(Boolean);
            if (!lines.length) throw new Problem(i18n.t('What @everyone can do is already set like this.'));
            const bad = dangerousPermissions(added);
            if (bad.length) lines.push(i18n.t('Needs your OK: every member would be able to {permissions}.', { permissions: permWords(bad) }));
            if (!ctx.state.everyoneRoleId && ctx.mode === 'apply') throw new Problem(i18n.t('Could not find the @everyone role.'));
            return { calls: [{ method: 'PATCH', path: `${root}/roles/${enc(ctx.state.everyoneRoleId ?? 'everyone')}`, body: { permissions: permsToString(permBits(want)) } }], row: { kind: 'edit', text: i18n.t('Change what everyone can do'), lines, red: bad.length > 0, target: { kind: 'everyone', id: ctx.state.everyoneRoleId, name: '@everyone' } } };
        }
        case 'delete_channel': {
            const c = target(ctx, 'channel', a.channel);
            if (c.pending) throw new Problem(i18n.t('{name} is added by this same change set; there is nothing to delete yet.', { name: c.name }));
            const text = c.cur?.kind === 'huddle' ? i18n.t('Delete the call channel {channel} and all its messages', { channel: ch(c) }) : i18n.t('Delete the channel {channel} and all its messages', { channel: ch(c) });
            return { calls: [{ method: 'DELETE', path: `${root}/channels/${enc(c.id)}` }], row: { kind: 'delete', text, lines: [], red: true, target: { kind: 'channel', id: c.id, name: c.name } } };
        }
        case 'delete_category': {
            const c = target(ctx, 'category', a.category);
            if (c.pending) throw new Problem(i18n.t('{name} is added by this same change set; there is nothing to delete yet.', { name: c.name }));
            if (a.with_channels === true) {
                if (!ctx.state.lists) throw new Problem(i18n.t('Cipherline could not read what is inside the category, so it cannot show you what would be deleted.'));
                const n = categoryContents(c.id, ctx.state.lists);
                const inside = [
                    n.channels ? i18n.t('{count, plural, one {# channel} other {# channels}}', { count: n.channels }) : '',
                    n.subcategories ? i18n.t('{count, plural, one {# sub-category} other {# sub-categories}}', { count: n.subcategories }) : '',
                    n.dividers ? i18n.t('{count, plural, one {# divider} other {# dividers}}', { count: n.dividers }) : '',
                ].filter(Boolean).join(', ');
                return {
                    calls: [{ method: 'POST', path: `${root}/categories/${enc(c.id)}/delete-with-contents`, body: { expected_channels: n.channels, expected_subcategories: n.subcategories, expected_dividers: n.dividers } }],
                    row: { kind: 'delete', text: inside ? i18n.t('Delete the category {name} AND everything in it ({contents}) with all their messages', { name: q(c.name), contents: inside }) : i18n.t('Delete the category {name} AND everything in it (it is empty)', { name: q(c.name) }), lines: [], red: true, target: { kind: 'category', id: c.id, name: c.name, withContents: n } },
                };
            }
            return { calls: [{ method: 'DELETE', path: `${root}/categories/${enc(c.id)}` }], row: { kind: 'delete', text: i18n.t('Delete the category {name} (its channels are kept and move out of it)', { name: q(c.name) }), lines: [], red: true, target: { kind: 'category', id: c.id, name: c.name } } };
        }
        case 'delete_role': {
            const r = target(ctx, 'role', a.role);
            if (r.pending) throw new Problem(i18n.t('{name} is added by this same change set; there is nothing to delete yet.', { name: r.name }));
            const n = [...ctx.state.members.values()].filter((m) => m.roleIds.includes(lc(r.id))).length;
            const known = ctx.state.members.size > 0 || !ctx.state.unreadable.includes('the member list');
            return { calls: [{ method: 'DELETE', path: `${root}/roles/${enc(r.id)}` }], row: { kind: 'delete', text: known ? i18n.t('{count, plural, one {Delete the role {name} (# member has it)} other {Delete the role {name} (# members have it)}}', { count: n, name: q(r.name) }) : i18n.t('Delete the role {name}', { name: q(r.name) }), lines: [], red: true, target: { kind: 'role', id: r.id, name: r.name, ...(known ? { holders: n } : {}) } } };
        }
        case 'edit_automation': {
            const t = target(ctx, 'automation', a.automation);
            const calls: DirectCall[] = [];
            const lines: string[] = [];
            const after = rec(a.doc).name;
            if (a.doc !== undefined) { calls.push({ method: 'PUT', path: `${root}/automations/${enc(t.id)}`, body: { automation: substitute(ctx, a.doc) as Record<string, unknown> } }); lines.push(after !== undefined && after !== t.name ? chg(i18n.t('Name'), t.name, after) : i18n.t('The steps are replaced with the assistant’s version')); }
            if (a.enabled !== undefined) { calls.push({ method: 'POST', path: `${root}/automations/${enc(t.id)}/${a.enabled ? 'resume' : 'pause'}` }); lines.push(a.enabled ? i18n.t('Turned on') : i18n.t('Paused')); }
            if (!calls.length) throw new Problem(i18n.t('The change to the automation {name} does not change anything.', { name: q(t.name) }));
            return { calls, row: { kind: 'edit', text: i18n.t('Change the automation {name}', { name: q(t.name) }), lines, red: false, target: { kind: 'automation', id: t.id, name: t.name, ...(typeof after === 'string' && after !== t.name ? { rename: after } : {}) } } };
        }
        case 'delete_automation': {
            const t = target(ctx, 'automation', a.automation);
            if (t.pending) throw new Problem(i18n.t('{name} is added by this same change set; there is nothing to delete yet.', { name: t.name }));
            return { calls: [{ method: 'DELETE', path: `${root}/automations/${enc(t.id)}` }], row: { kind: 'delete', text: i18n.t('Delete the automation {name}', { name: q(t.name) }), lines: [], red: true, target: { kind: 'automation', id: t.id, name: t.name } } };
        }
        case 'edit_role_menu': {
            const t = target(ctx, 'menu', a.menu);
            const after = rec(a.doc).name;
            return { calls: [{ method: 'PUT', path: `${root}/role-menus/${enc(t.id)}`, body: { menu: substitute(ctx, a.doc) as Record<string, unknown> } }], row: { kind: 'edit', text: i18n.t('Change the role picker {name}', { name: q(t.name) }), lines: [after !== undefined && after !== t.name ? chg(i18n.t('Name'), t.name, after) : i18n.t('The options are replaced with the assistant’s version')], red: false, target: { kind: 'menu', id: t.id, name: t.name, ...(typeof after === 'string' && after !== t.name ? { rename: after } : {}) } } };
        }
        case 'delete_role_menu': {
            const t = target(ctx, 'menu', a.menu);
            if (t.pending) throw new Problem(i18n.t('{name} is added by this same change set; there is nothing to delete yet.', { name: t.name }));
            return { calls: [{ method: 'DELETE', path: `${root}/role-menus/${enc(t.id)}` }], row: { kind: 'delete', text: i18n.t('Delete the role picker {name}', { name: q(t.name) }), lines: [], red: true, target: { kind: 'menu', id: t.id, name: t.name } } };
        }
        case 'set_sticky_roles': {
            const d = rec(a.doc);
            const was = ctx.state.described?.sticky_roles;
            const value = substitute(ctx, { enabled: d.enabled === true, window_days: d.window_days, blocked_role_ids: Array.isArray(d.blocked_roles) ? d.blocked_roles : [], restore_after_kick: d.restore_after_kick === true });
            const lines = [flag(i18n.t('Returning members get their roles back'), was?.enabled, d.enabled === true)];
            if (d.window_days !== undefined) lines.push(i18n.t('{count, plural, one {For # day after they leave} other {For # days after they leave}}', { count: Number(d.window_days) }));
            return { calls: [{ method: 'PUT', path: `${root}/automation-settings/sticky_roles`, body: { value } }], row: { kind: 'edit', text: i18n.t('Change returning-member roles'), lines, red: false, target: { kind: 'setting', id: 'sticky_roles', name: i18n.t('Returning-member roles') } } };
        }
        case 'set_activity': {
            const d = rec(a.doc);
            const was = ctx.state.described?.activity;
            const on = d.enabled === true;
            const value = substitute(ctx, { enabled: on, leaderboard: d.leaderboard === true, excluded_channel_ids: Array.isArray(d.excluded_channels) ? d.excluded_channels : [], tz: d.tz });
            const lines = [flag(i18n.t('Count member activity'), was?.enabled, on), flag(i18n.t('Show a leaderboard'), was?.leaderboard, d.leaderboard === true)];
            // Counting ON is a disclosure to the members (red). Turning it OFF deletes every member's totals for good, which the API only does when told so on purpose.
            const turningOff = !on && was?.enabled === true;
            const red = (on && was?.enabled !== true) || turningOff;
            if (on && was?.enabled !== true) lines.push(i18n.t('Needs your OK: members’ message activity will be counted and members are told.'));
            if (turningOff) lines.push(i18n.t('Needs your OK: turning counting off deletes everyone’s totals for good.'));
            return {
                calls: [{ method: 'PUT', path: `${root}/automation-settings/activity`, body: { value, ...(turningOff ? { confirm_delete_totals: true } : {}) } }],
                row: { kind: 'edit', text: i18n.t('Change activity counting'), lines, red, target: { kind: 'setting', id: 'activity', name: i18n.t('Activity counting') } },
            };
        }
        case 'member_action': {
            const act = a.action as MemberAction;
            if (!(MEMBER_ACTIONS as readonly string[]).includes(act)) throw new Problem(i18n.t('“{action}” is not a member action Cipherline can take.', { action: String(act) }));
            const who = member(ctx, a);
            const mp = `${root}/members/${enc(who.id)}`;
            const reason = typeof a.reason === 'string' && a.reason.trim() ? a.reason.trim().slice(0, 500) : undefined;
            const why = reason ? ` ${i18n.t('Reason: {reason}', { reason: reason.length > 200 ? `${reason.slice(0, 200)}…` : reason })}` : '';
            const rb = reason ? { reason } : {};
            const role = (): Target => { if (a.role === undefined) throw new Problem(i18n.t('That action needs a role.')); return target(ctx, 'role', a.role); };
            switch (act) {
                case 'kick': return { calls: [{ method: 'POST', path: `${mp}/kick`, body: rb }], row: { kind: 'member', text: i18n.t('Remove {member} from the server (they can rejoin with an invite).', { member: who.label }) + why, lines: [], red: true } };
                case 'ban': {
                    const secs = a.duration_seconds === undefined || a.duration_seconds === null ? null : Number(a.duration_seconds);
                    if (secs !== null && (!Number.isInteger(secs) || secs < 60 || secs > 31_536_000)) throw new Problem(i18n.t('A temporary ban must last between 1 minute and 1 year.'));
                    return { calls: [{ method: 'POST', path: `${mp}/ban`, body: { ...rb, ...(secs !== null ? { duration_seconds: secs } : {}) } }], row: { kind: 'member', text: (secs === null ? i18n.t('Ban {member} for good.', { member: who.label }) : i18n.t('Ban {member} for {duration}.', { member: who.label, duration: durationText(secs) })) + why, lines: [], red: true } };
                }
                case 'unban': return { calls: [{ method: 'POST', path: `${mp}/unban` }], row: { kind: 'member', text: i18n.t('Lift the ban on {member}.', { member: who.label }), lines: [], red: true } };
                case 'timeout': {
                    const secs = Number(a.duration_seconds);
                    if (!Number.isInteger(secs) || secs < 1 || secs > 60 * 60 * 24 * 28) throw new Problem(i18n.t('A timeout must last between 1 second and 28 days.'));
                    return { calls: [{ method: 'POST', path: `${mp}/mute`, body: { duration_seconds: secs, ...rb } }], row: { kind: 'member', text: i18n.t('Time out {member} for {duration}.', { member: who.label, duration: durationText(secs) }) + why, lines: [], red: true } };
                }
                case 'remove_timeout': return { calls: [{ method: 'POST', path: `${mp}/mute`, body: { duration_seconds: 0, ...rb } }], row: { kind: 'member', text: i18n.t('End the timeout of {member}.', { member: who.label }) + why, lines: [], red: true } };
                case 'warn': {
                    const days = a.warn_expires_in_days;
                    if (days !== undefined && days !== null && (!Number.isInteger(days) || (days as number) < 1 || (days as number) > 365)) throw new Problem(i18n.t('A warning can expire after 1 to 365 days.'));
                    return { calls: [{ method: 'POST', path: `${mp}/warn`, body: { ...rb, ...(typeof days === 'number' ? { expires_in_days: days } : {}) } }], row: { kind: 'member', text: i18n.t('Warn {member}.', { member: who.label }) + why, lines: [], red: true } };
                }
                case 'add_role': { const r = role(); return { calls: [{ method: 'PUT', path: `${mp}/roles/${enc(r.id)}` }], row: { kind: 'member', text: i18n.t('Give the role {role} to {member}.', { role: q(r.name), member: who.label }), lines: [], red: true } }; }
                case 'remove_role': { const r = role(); return { calls: [{ method: 'DELETE', path: `${mp}/roles/${enc(r.id)}` }], row: { kind: 'member', text: i18n.t('Take the role {role} from {member}.', { role: q(r.name), member: who.label }), lines: [], red: true } }; }
            }
            throw new Problem(i18n.t('That member action is not available.'));
        }
    }
    throw new Problem(i18n.t('Unknown change "{tool}".', { tool: String(tool) }));
}

export interface DirectPrepared {
    ops: DirectOp[]; rows: DirectRow[]; problems: string[];
    /** The same problems with the item they belong to, so an apply can report them per op instead of stopping. */
    failures: DirectFailure[];
    fingerprint: string | null;
}

/** Turn the direct items of a change set into review rows and REST calls. A problem is a plain sentence (no assistant text but the reason, shown as such). */
export function prepareDirect(items: readonly DraftItem[], ctx: PrepareCtx): DirectPrepared {
    const out: DirectPrepared = { ops: [], rows: [], problems: [], failures: [], fingerprint: null };
    const seen = new Set<string>();
    for (const it of directItems(items)) {
        if (seen.has(it.key)) { const m = 'The same change appears twice in this change set.'; out.problems.push(m); out.failures.push({ key: it.key, code: 'DUPLICATE', message: m }); continue; }
        seen.add(it.key);
        try {
            const b = buildOne(ctx, it);
            out.ops.push({ key: it.key, tool: it.tool as DirectTool, calls: b.calls });
            out.rows.push({ key: it.key, tool: it.tool as DirectTool, ...b.row });
        } catch (e) {
            if (e instanceof Problem) { out.problems.push(e.message); out.failures.push({ key: it.key, code: 'NOT_APPLIED', message: e.message.slice(0, 300) }); } else throw e;
        }
    }
    if (ctx.state.unreadable.length && out.ops.length) out.problems.push(i18n.t('Cipherline could not read {unreadable}, so some of these changes cannot be checked against the server right now.', { unreadable: ctx.state.unreadable.join(', ') }));
    if (out.ops.length || out.rows.length) out.fingerprint = directFingerprint(out);
    return out;
}

/** Same server state and same items give the same fingerprint; any name, count or value the review showed changing gives another one. (A change detector, not a security hash.) */
export function directFingerprint(p: Pick<DirectPrepared, 'ops' | 'rows'>): string {
    const s = JSON.stringify([p.rows.map((r) => [r.key, r.text, r.lines, r.red]), p.ops.map((o) => [o.key, o.calls])]);
    let h1 = 0xcbf29ce4 >>> 0, h2 = 0x84222325 >>> 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
        h2 = (h2 ^ (h2 >>> 13)) >>> 0;
    }
    return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

// ------------------------------------------------------------------ the apply

const FRIENDLY: Record<number, string> = {
    get 400() { return i18n.t('The server refused the values (they are not valid any more).'); }, get 401() { return i18n.t('You are signed out.'); },
    get 403() { return i18n.t('Your account does not have permission to do this.'); }, get 404() { return i18n.t('It no longer exists.'); },
    get 409() { return i18n.t('It changed or was already done.'); }, get 429() { return i18n.t('Cipherline is being rate-limited; try again in a moment.'); },
};
/** A short, plain reason for a failed call. Never the raw server text (it can contain member-written names). */
export function failureOf(key: string, e: unknown): DirectFailure {
    const x = rec(e);
    const status = typeof x.status === 'number' ? x.status : 0;
    const code = typeof x.code === 'string' && /^[A-Z_]{2,40}$/.test(x.code) ? x.code : status ? `HTTP_${status}` : 'NETWORK';
    return { key, code, message: FRIENDLY[status] ?? (status >= 500 ? i18n.t('The server had a problem; nothing was changed by this step.') : i18n.t('Cipherline could not reach the server.')) };
}

/**
 * Run the prepared ops in order. A failure of one op does NOT stop the others (each is independent); every op is reported as done or failed.
 * Within one op the calls are in order and stop at its first failure (a rename whose edit failed does not then pause the automation).
 */
export async function runDirect(io: DirectIo, ops: readonly DirectOp[]): Promise<{ done: string[]; failed: DirectFailure[] }> {
    const done: string[] = [];
    const failed: DirectFailure[] = [];
    for (const op of ops) {
        try {
            for (const c of op.calls) await io.send(c.method, c.path, c.body);
            done.push(op.key);
        } catch (e) { failed.push(failureOf(op.key, e)); }
    }
    return { done, failed };
}
