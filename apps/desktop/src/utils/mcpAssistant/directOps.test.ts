import { describe, it, expect, beforeEach } from 'vitest';
import { BLUEPRINT_FEATURES_DESKTOP, BLUEPRINT_SCHEMA, Permissions, type BlueprintV1, type Plan } from '@cipherline/shared';
import { runBatchOp, type McpBatchDeps } from './batchOps';
import { bundleRefs, directFingerprint, flattenRefMap, loadDirectState, prepareDirect, runDirect, durationText, type DirectIo, type DirectState } from './directOps';
import type { ApplyResult, BlueprintApi, PlanView } from '../blueprint/blueprintApi';
import { emptyPresetState } from '../rules/rulePresets';
import { viewOf } from '../../components/mcp/changeReviewModel';
import type { McpReview } from './types';

const S1 = '11111111-1111-4111-8111-111111111111';
const CS = '22222222-2222-4222-8222-222222222222';
const ROLE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CH2 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const AUTO = 'a0a0a0a0-a0a0-4a0a-8a0a-a0a0a0a0a0a0';
const MENU = 'b0b0b0b0-b0b0-4b0b-8b0b-b0b0b0b0b0b0';
const U1 = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1';
const U2 = 'd2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2';
const U3 = 'd3d3d3d3-d3d3-4d3d-8d3d-d3d3d3d3d3d3';
const EVERYONE = 'e0e0e0e0-e0e0-4e0e-8e0e-e0e0e0e0e0e0';
const MISSING = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

const CURRENT: BlueprintV1 = {
    schema: BLUEPRINT_SCHEMA, meta: { title: 'Raid Night', features: [] }, server: { name: 'Raid Night', description: 'old about', default_notification_level: 'all' },
    structure: {
        everyone_permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'],
        roles: [{ ref: 'r:mods', id: ROLE, name: 'Mods', color: '#112233', hoisted: false, mentionable: false, permissions: ['SEND_MESSAGES'], position: 2 }],
        categories: [{ ref: 'k:general', id: CAT, name: 'General', kind: 'text', position: 0, overrides: [] }],
        channels: [
            { ref: 'c:general', id: CH, name: 'general', kind: 'text', category: 'k:general', position: 0, topic: 'old topic', slowmode_seconds: 0, overrides: [] },
            { ref: 'c:off', id: CH2, name: 'off-topic', kind: 'text', category: 'k:general', position: 1, overrides: [] },
        ],
    },
    automations: [{ ref: 'a:greet', id: AUTO, doc: { name: 'Greet new people' } }],
    role_menus: [{ ref: 'm:colors', id: MENU, menu: { name: 'Colour roles' } }],
    activity: { enabled: false, leaderboard: false, tz: 'UTC' },
};

const state = (over: Partial<DirectState> = {}): DirectState => ({
    described: CURRENT, everyoneRoleId: EVERYONE, myPerms: Permissions.ADMINISTRATOR, unreadable: [], lists: null,
    members: new Map([[U1, { name: 'Alice the Great', username: 'alice', roleIds: [ROLE] }], [U2, { name: 'bob', username: 'bob', roleIds: [] }]]),
    bans: new Map([[U3, { name: 'carol' }]]),
    ...over,
});
const it_ = (tool: string, args: Record<string, unknown>, key = tool) => ({ key, tool, args });
const prep = (items: ReturnType<typeof it_>[], st: DirectState = state(), over: object = {}) => prepareDirect(items, { mode: 'plan', serverId: S1, state: st, ...over });
const one = (tool: string, args: Record<string, unknown>, st?: DirectState) => { const p = prep([it_(tool, args)], st); return { p, call: p.ops[0]?.calls[0], row: p.rows[0] }; };

describe('direct ops: one REST call per op, bodies in the API\'s own shapes', () => {
    it('update_server', () => {
        const { call, row } = one('update_server', { name: 'New', description: 'x', default_notification_level: 'mentions', system_channel: CH });
        expect(call).toEqual({ method: 'PATCH', path: `/servers/${S1}`, body: { name: 'New', description: 'x', default_notification_level: 'mentions', system_channel_id: CH } });
        expect(row).toMatchObject({ kind: 'edit', red: false, text: 'Change the server “Raid Night”' });
        expect(row.lines).toContain('Name: “Raid Night” → “New”');
        expect(one('update_server', { system_channel: null }).call!.body).toEqual({ system_channel_id: null });
    });
    it('edit_channel: topic null clears with "", category null is "", member_limit null stays null, before values come from the server', () => {
        const { call, row } = one('edit_channel', { channel: CH, name: 'chat', topic: null, category: null, slowmode_seconds: 30, member_limit: null, max_calls: 5 });
        expect(call).toEqual({ method: 'PATCH', path: `/servers/${S1}/channels/${CH}`, body: { name: 'chat', topic: '', parent_category_id: '', slowmode_seconds: 30, member_limit: null, max_calls: 5 } });
        expect(row.text).toBe('Change #general');
        expect(row.lines[0]).toBe('Name: “general” → “chat”');
        expect(row.lines[1]).toBe('Topic: “old topic” → none');
    });
    it('edit_category / edit_role (colour int, bit-string permissions) / set_everyone_permissions', () => {
        expect(one('edit_category', { category: CAT, name: 'Main', header_style: 'pill', header_color: '#aabbcc' }).call).toEqual({ method: 'PATCH', path: `/servers/${S1}/categories/${CAT}`, body: { name: 'Main', header_style: 'pill', header_color: '#aabbcc' } });
        expect(one('edit_category', { category: CAT, icon_emoji: '🔥' }).p.problems[0]).toMatch(/fixed list/);
        // icon_name (the cloud connector's field): an approved name is sent, null/'' clears with '', anything else is refused.
        expect(one('edit_category', { category: CAT, icon_name: 'Radio' }).call).toMatchObject({ body: { icon_name: 'Radio' } });
        expect(one('edit_category', { category: CAT, icon_name: null }).call).toMatchObject({ body: { icon_name: '' } });
        expect(one('edit_channel', { channel: CH, icon_name: 'Radio' }).call).toMatchObject({ body: { icon_name: 'Radio' } });
        expect(one('edit_channel', { channel: CH, icon_name: 'NotAnIcon' }).p.problems[0]).toMatch(/not one of the app/);
        const r = one('edit_role', { role: ROLE, color: '#ff0000', permissions: ['SEND_MESSAGES', 'VIEW_CHANNEL'], mentionable: true });
        expect(r.call!.body).toEqual({ color: 0xff0000, mentionable: true, permissions: (Permissions.SEND_MESSAGES | Permissions.VIEW_CHANNEL).toString() });
        expect(r.row.red).toBe(false);
        expect(one('edit_role', { role: ROLE, color: null }).call!.body).toEqual({ color: -1 });
        const e = one('set_everyone_permissions', { permissions: ['VIEW_CHANNEL'] });
        expect(e.call).toEqual({ method: 'PATCH', path: `/servers/${S1}/roles/${EVERYONE}`, body: { permissions: Permissions.VIEW_CHANNEL.toString() } });
        expect(e.row.lines).toEqual(['Everyone loses: send messages']);
    });
    it('a role that GAINS a dangerous permission is a red row; an unknown permission name is a problem, never ignored', () => {
        const r = one('edit_role', { role: ROLE, permissions: ['SEND_MESSAGES', 'KICK_MEMBERS'] });
        expect(r.row.red).toBe(true);
        expect(r.row.lines.join(' ')).toMatch(/Needs your OK: the role would be able to kick members/);
        expect(one('edit_role', { role: ROLE, permissions: ['NOT_A_PERM'] }).p.problems[0]).toMatch(/Unknown permission/);
        expect(one('set_everyone_permissions', { permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES', 'MENTION_EVERYONE'] }).row.red).toBe(true);
    });
    it('deletes are RED rows with the CURRENT names, never the assistant\'s', () => {
        const ch = one('delete_channel', { channel: CH });
        expect(ch.call).toEqual({ method: 'DELETE', path: `/servers/${S1}/channels/${CH}` });
        expect(ch.row).toMatchObject({ kind: 'delete', red: true, text: 'Delete the channel #general and all its messages' });
        expect(one('delete_category', { category: CAT }).call).toEqual({ method: 'DELETE', path: `/servers/${S1}/categories/${CAT}` });
        expect(one('delete_role', { role: ROLE }).row.text).toBe('Delete the role “Mods” (1 member has it)');
        expect(one('delete_automation', { automation: AUTO }).row.text).toBe('Delete the automation “Greet new people”');
        expect(one('delete_role_menu', { menu: MENU }).row.text).toBe('Delete the role picker “Colour roles”');
        expect(one('delete_channel', { channel: MISSING }).p.problems[0]).toMatch(/No channel with id/);
    });
    it('delete_category with_channels sends the counts the review showed (the API refuses when they moved)', () => {
        const lists = { categories: [{ category_id: CAT }], channels: [{ channel_id: CH, parent_category_id: CAT }, { channel_id: CH2, parent_category_id: CAT }], dividers: [] };
        const { call, row } = one('delete_category', { category: CAT, with_channels: true }, state({ lists }));
        expect(call).toEqual({ method: 'POST', path: `/servers/${S1}/categories/${CAT}/delete-with-contents`, body: { expected_channels: 2, expected_subcategories: 0, expected_dividers: 0 } });
        expect(row.text).toMatch(/AND everything in it \(2 channels\) with all their messages/);
        expect(one('delete_category', { category: CAT, with_channels: true }).p.problems[0]).toMatch(/could not read what is inside/);
    });
    it('automations, role menus, sticky roles, activity', () => {
        const doc = { name: 'Greet', actions: [{ type: 'add_role', role_id: 'r:mods' }] };
        const a = prep([it_('edit_automation', { automation: AUTO, doc, enabled: false })], state(), { mode: 'apply' });
        expect(a.ops[0].calls.map((c) => `${c.method} ${c.path.replace(`/servers/${S1}`, '')}`)).toEqual([`PUT /automations/${AUTO}`, `POST /automations/${AUTO}/pause`]);
        expect((a.ops[0].calls[0].body as any).automation.actions[0].role_id).toBe(ROLE); // refs become ids in the document, field by field
        expect(one('edit_automation', { automation: AUTO, enabled: true }).p.ops[0].calls.map((c) => c.path.split('/').pop())).toEqual(['resume']);
        expect(one('edit_role_menu', { menu: MENU, doc: { name: 'Colours' } }).call).toEqual({ method: 'PUT', path: `/servers/${S1}/role-menus/${MENU}`, body: { menu: { name: 'Colours' } } });
        const s = prep([it_('set_sticky_roles', { doc: { enabled: true, window_days: 7, blocked_roles: ['r:mods'], restore_after_kick: false } })], state(), { mode: 'apply' });
        expect(s.ops[0].calls[0]).toEqual({ method: 'PUT', path: `/servers/${S1}/automation-settings/sticky_roles`, body: { value: { enabled: true, window_days: 7, blocked_role_ids: [ROLE], restore_after_kick: false } } });
        const on = one('set_activity', { doc: { enabled: true, leaderboard: true, tz: 'UTC' } });
        expect(on.row.red).toBe(true); // counting ON is a disclosure
        expect(on.call!.body).toEqual({ value: { enabled: true, leaderboard: true, excluded_channel_ids: [], tz: 'UTC' } });
        const off = one('set_activity', { doc: { enabled: false, leaderboard: false, tz: 'UTC' } }, state({ described: { ...CURRENT, activity: { enabled: true, leaderboard: false, tz: 'UTC' } } }));
        expect(off.row.red).toBe(true);
        expect(off.call!.body).toMatchObject({ confirm_delete_totals: true });
        expect(one('set_activity', { doc: { enabled: false, leaderboard: false, tz: 'UTC' } }).row.red).toBe(false);
    });
});

describe('member actions: red rows with the real name, the API\'s routes and bodies', () => {
    const m = (args: Record<string, unknown>) => one('member_action', { member_user_id: U1, ...args });
    it('kick / ban (temporary, permanent) / timeout / remove_timeout / warn / roles', () => {
        expect(m({ action: 'kick', reason: 'spam' }).call).toEqual({ method: 'POST', path: `/servers/${S1}/members/${U1}/kick`, body: { reason: 'spam' } });
        const ban = m({ action: 'ban', duration_seconds: 604800, reason: 'raid' });
        expect(ban.call).toEqual({ method: 'POST', path: `/servers/${S1}/members/${U1}/ban`, body: { reason: 'raid', duration_seconds: 604800 } });
        expect(ban.row).toMatchObject({ kind: 'member', red: true, text: 'Ban Alice the Great (@alice) for 1 week. Reason: raid' });
        expect(m({ action: 'ban' }).row.text).toMatch(/for good/);
        expect(m({ action: 'timeout', duration_seconds: 3600 }).call).toEqual({ method: 'POST', path: `/servers/${S1}/members/${U1}/mute`, body: { duration_seconds: 3600 } });
        expect(m({ action: 'remove_timeout' }).call!.body).toEqual({ duration_seconds: 0 });
        expect(m({ action: 'warn', warn_expires_in_days: 30, reason: 'rude' }).call).toEqual({ method: 'POST', path: `/servers/${S1}/members/${U1}/warn`, body: { reason: 'rude', expires_in_days: 30 } });
        expect(m({ action: 'add_role', role: ROLE }).call).toEqual({ method: 'PUT', path: `/servers/${S1}/members/${U1}/roles/${ROLE}` });
        expect(m({ action: 'remove_role', role: 'r:mods' }).call).toEqual({ method: 'DELETE', path: `/servers/${S1}/members/${U1}/roles/${ROLE}` });
        for (const a of ['kick', 'ban', 'timeout', 'warn']) expect(m({ action: a, duration_seconds: 60 }).row.red).toBe(true);
    });
    it('unban needs the person on the ban list; others must be current members; the user\'s own permission is checked when knowable', () => {
        expect(one('member_action', { member_user_id: U3, action: 'unban' }).row.text).toBe('Lift the ban on carol.');
        expect(m({ action: 'unban' }).p.problems[0]).toMatch(/not on the ban list|not banned/);
        expect(one('member_action', { member_user_id: U3, action: 'kick' }).p.problems[0]).toMatch(/not a member/);
        expect(one('member_action', { action: 'kick' }).p.problems[0]).toMatch(/did not carry a member/);
        expect(m({ action: 'timeout' }).p.problems[0]).toMatch(/between 1 second and 28 days/);
        expect(m({ action: 'ban', duration_seconds: 5 }).p.problems[0]).toMatch(/between 1 minute and 1 year/);
        const weak = state({ myPerms: Permissions.KICK_MEMBERS });
        expect(one('member_action', { member_user_id: U1, action: 'kick' }, weak).p.problems).toEqual([]);
        expect(one('member_action', { member_user_id: U1, action: 'ban' }, weak).p.problems[0]).toMatch(/cannot ban members/);
        expect(one('delete_channel', { channel: CH }, weak).p.problems[0]).toMatch(/cannot manage channels/);
    });
});

describe('refs, ordering, fingerprint, partial failure', () => {
    it('a ref created by the same change set is pending in the plan and must resolve through the apply\'s ref_map', () => {
        const items = [it_('edit_channel', { channel: 'c:new', topic: 'hi' })];
        expect(prep(items).problems[0]).toMatch(/not a channel on this server or in this change set/);
        const bp = { ...CURRENT, structure: { roles: [], categories: [], channels: [{ ref: 'c:new', name: 'new', kind: 'text', category: null, position: 0, overrides: [] }] } } as BlueprintV1;
        expect(prep(items, state(), { pendingRefs: bundleRefs(bp) }).problems).toEqual([]);
        const ap = prepareDirect(items, { mode: 'apply', serverId: S1, state: state(), refMap: flattenRefMap({ channels: { 'c:new': CH2 } }) });
        expect(ap.ops[0].calls[0].path).toBe(`/servers/${S1}/channels/${CH2}`);
        expect(prepareDirect(items, { mode: 'apply', serverId: S1, state: state() }).failures[0]).toMatchObject({ key: 'edit_channel', code: 'NOT_APPLIED' });
    });
    it('the fingerprint is stable for the same state and changes when a shown name, count or value changes', () => {
        const items = [it_('delete_channel', { channel: CH }), it_('delete_role', { role: ROLE })];
        const a = prep(items).fingerprint!;
        expect(a).toMatch(/^[0-9a-f]{16}$/);
        expect(prep(items).fingerprint).toBe(a);
        const renamed = { ...CURRENT, structure: { ...CURRENT.structure!, channels: [{ ...CURRENT.structure!.channels[0], name: 'renamed' }, CURRENT.structure!.channels[1]] } };
        expect(prep(items, state({ described: renamed })).fingerprint).not.toBe(a);
        expect(prep(items, state({ members: new Map() })).fingerprint).not.toBe(a);
        expect(directFingerprint(prep(items))).toBe(a);
    });
    it('runDirect runs in drafted order, a failed op does not stop the later ones, and a failed call stops only its own op', async () => {
        const seen: string[] = [];
        const io: DirectIo = {
            get: async () => ({}),
            send: async (method, path) => { seen.push(`${method} ${path.replace(`/servers/${S1}`, '')}`); if (path.includes(CH)) throw { status: 403, code: 'FORBIDDEN' }; return {}; },
        };
        const p = prep([it_('edit_automation', { automation: AUTO, doc: { name: 'x' }, enabled: true }, 'e1'), it_('delete_channel', { channel: CH }, 'delete:ch'), it_('delete_role', { role: ROLE }, 'delete:role')]);
        const r = await runDirect(io, p.ops);
        expect(seen).toEqual([`PUT /automations/${AUTO}`, `POST /automations/${AUTO}/resume`, `DELETE /channels/${CH}`, `DELETE /roles/${ROLE}`]);
        expect(r.done).toEqual(['e1', 'delete:role']);
        expect(r.failed).toEqual([{ key: 'delete:ch', code: 'FORBIDDEN', message: 'Your account does not have permission to do this.' }]);
        const io2: DirectIo = { get: async () => ({}), send: async (_m, path) => { if (path.includes('/automations/') && !path.endsWith('resume')) throw { status: 500 }; return {}; } };
        const r2 = await runDirect(io2, p.ops);
        expect(r2.failed[0]).toMatchObject({ key: 'e1', code: 'HTTP_500' });
        expect(r2.done).toEqual(['delete:ch', 'delete:role']); // the resume of the failed op was never sent
    });
    it('loadDirectState reads only what the items need, and records (not throws) what it could not read', async () => {
        const got: string[] = [];
        const io: DirectIo = { get: async (path) => { got.push(path.replace(`/servers/${S1}`, '')); if (path.endsWith('/members')) throw { status: 500 }; return path.endsWith('/me/permissions') ? { permissions: Permissions.ADMINISTRATOR.toString() } : []; }, send: async () => ({}) };
        const st = await loadDirectState(io, S1, [it_('delete_channel', { channel: CH })], CURRENT);
        expect(got).toEqual(['/me/permissions']);
        expect(st.myPerms).toBe(Permissions.ADMINISTRATOR);
        const st2 = await loadDirectState(io, S1, [it_('member_action', { member_user_id: U1, action: 'kick' })], CURRENT);
        expect(st2.unreadable).toEqual(['the member list']);
        expect(prep([it_('member_action', { member_user_id: U1, action: 'kick' })], st2).problems.join(' ')).toMatch(/could not read the member list/);
    });
    it('durations read naturally', () => { expect([durationText(60), durationText(3600), durationText(86400), durationText(604800), durationText(90)]).toEqual(['1 minute', '1 hour', '1 day', '1 week', '90 seconds']); });
});

// ---------------------------------------------------------------- through batch.plan / batch.apply

const emptyPlan = (): Plan => ({ ops: [], left_alone: [], matched: { roles: {}, categories: {}, channels: {}, menus: {}, automations: {} }, counts: { new_roles: 0, new_categories: 0, new_dividers: 0, new_channels: 1, new_automations: 0, new_role_menus: 0, changed: 0, conflicts: 0, blocked: 0 }, warnings: [] });
const planView = (): PlanView => ({ ok: true, fingerprint: 'srv-fp', can_apply: true, plan: { ...emptyPlan(), ops: [{ op: 'create_channel', ref: 'c:new', name: 'new', kind: 'text', category: null }] }, blocked: [], warnings: [], title: 'T', template: null }) as unknown as PlanView;

describe('batch.plan / batch.apply with direct ops', () => {
    let order: string[]; let writes: Array<{ method: string; path: string; body?: unknown }>; let failPath: RegExp | null; let describedState: BlueprintV1; let applyCalls: Array<{ body: unknown }>; let applyReplayed: boolean;
    let deps: McpBatchDeps;
    beforeEach(() => {
        order = []; writes = []; failPath = null; describedState = CURRENT; applyCalls = []; applyReplayed = false;
        const bp = {
            capabilities: async () => ({ schema: 'cipherline.blueprint/v1', live: [...BLUEPRINT_FEATURES_DESKTOP], not_live: [], limits: { max_new_channels: 50, max_new_roles: 25, max_bytes: 1 } }),
            exportDescribed: async () => describedState, plan: async () => planView(),
            apply: async (_s: string, body: unknown) => { order.push('blueprint'); applyCalls.push({ body }); return { ok: true, apply_id: 'a', replayed: applyReplayed, title: 'Applied', snapshot_id: 's', undo_until: 'x', ref_map: { channels: { 'c:new': CH2 } }, counts: emptyPlan().counts, warnings: [], client_steps: { rules_to_publish: null, info_cards: [], welcome_text: null } } as unknown as ApplyResult; },
        };
        deps = {
            blueprint: () => bp as unknown as BlueprintApi,
            rules: { read: async () => ({ state: emptyPresetState(), fingerprint: 'rf' }), publish: async () => { order.push('rules'); return { ok: true as const }; } },
            clientSteps: async () => { order.push('clientSteps'); return { rules: 'none' as const, cards: [], pending: null }; },
            afterCreated: async () => null,
            lockdown: async () => { order.push('lockdown'); },
            direct: {
                get: async (path) => { if (path.endsWith('/me/permissions')) return { permissions: Permissions.ADMINISTRATOR.toString() }; if (path.endsWith('/members')) return [{ user_id: U1, username: 'alice', nickname: 'Alice the Great', role_ids: [ROLE] }]; return []; },
                send: async (method, path, body) => { order.push(`direct ${method}`); writes.push({ method, path, body }); if (failPath?.test(path)) throw { status: 404 }; return {}; },
            },
        };
    });
    const args = (items: unknown[], extra: object = {}) => ({ change_set_id: CS, server_id: S1, new_server: false, items, seq: 1, ...extra });
    const data = async (p: Promise<any>) => { const r = await p; if (!r.ok) throw new Error(JSON.stringify(r)); return r.data as any; };
    const DIRECT_ITEMS = [it_('edit_channel', { channel: CH, topic: 'new' }, `edit_channel:${CH}`), it_('delete_role', { role: ROLE }, `delete:${ROLE}`), it_('member_action', { member_user_id: U1, action: 'ban', duration_seconds: 604800, reason: 'raid' }, 'member:m_1:ban')];

    it('plan: rows carry current names, red rows are in `dangerous` under the direct group, and the fingerprint has a direct part', async () => {
        const d = await data(runBatchOp(deps, 'batch.plan', args(DIRECT_ITEMS)));
        expect(d.problems).toEqual([]);
        expect(d.can_apply).toBe(true);
        expect(d.direct.map((r: any) => [r.kind, r.red])).toEqual([['edit', false], ['delete', true], ['member', true]]);
        expect(d.dangerous).toEqual(['Delete the role “Mods” (1 member has it)', 'Ban Alice the Great (@alice) for 1 week. Reason: raid']);
        expect(d.dangerous_groups).toEqual(['direct', 'direct']);
        expect(d.plan_fingerprint).toMatch(/^none\.none\.d[0-9a-f]{16}$/);
        expect(d.changes).toBe(3);
        const bad = await data(runBatchOp(deps, 'batch.plan', args([it_('delete_channel', { channel: MISSING })])));
        expect(bad.can_apply).toBe(false);
        expect(bad.problems[0]).toMatch(/No channel with id/);
    });
    it('plan refuses to drop a red row: more than 30 red items is a problem, not a silent cut', async () => {
        const roles = Array.from({ length: 31 }, (_, i) => ({ ref: `r:x${i}`, id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, name: `Role ${i}`, color: null, hoisted: false, mentionable: false, permissions: [], position: 1 }));
        describedState = { ...CURRENT, structure: { ...CURRENT.structure!, roles } };
        const many = roles.map((r) => it_('delete_role', { role: r.id }, `delete:${r.id}`));
        const d = await data(runBatchOp(deps, 'batch.plan', args(many)));
        expect(d.can_apply).toBe(false);
    });
    it('plan works with a blueprint part and a pending ref in the same set; the review model shows the rows and requires the ticks', async () => {
        const items = [it_('upsert_channel', { channel: 'c:new', name: 'new' }), it_('edit_channel', { channel: 'c:new', topic: 'hello' }, 'edit_channel:c:new'), DIRECT_ITEMS[1]];
        const d = await data(runBatchOp(deps, 'batch.plan', args(items)));
        expect(d.problems).toEqual([]);
        const rv: McpReview = { change_set_id: CS, session_id: 1, client: 'Claude', code: 'ABCD', server_id: S1, new_server: false, note: null, payload: d, fingerprint: 'f', requested_at: 1, expires_at: 2, seq: 1, replanned: false, item_count: 3 };
        const v = viewOf(rv);
        expect(v.direct.map((r) => r.kind)).toEqual(['edit', 'delete']);
        expect(v.groups.map((g) => g.id)).toEqual(expect.arrayContaining(['structure', 'direct']));
        expect(v.dangerousGroups).toContain('direct');
        expect(v.dangerous).toHaveLength(1);
    });
    it('apply: AFTER the blueprint apply, BEFORE the device steps, with ref_map resolution, and reports done / failed per op', async () => {
        const items = [it_('upsert_channel', { channel: 'c:new', name: 'new' }), it_('edit_channel', { channel: 'c:new', topic: 'hello' }, 'edit_channel:c:new'), ...DIRECT_ITEMS.slice(1)];
        const plan = await data(runBatchOp(deps, 'batch.plan', args(items)));
        failPath = new RegExp(`/roles/${ROLE}$`);
        order = [];
        const out = await data(runBatchOp(deps, 'batch.apply', args(items, { plan_fingerprint: plan.plan_fingerprint, idempotency_key: 'k1' })));
        expect(order).toEqual(['blueprint', 'direct PATCH', 'direct DELETE', 'direct POST', 'clientSteps']);
        expect(writes[0]).toEqual({ method: 'PATCH', path: `/servers/${S1}/channels/${CH2}`, body: { topic: 'hello' } }); // c:new resolved through the apply's ref_map
        expect(out.done).toEqual(['edit_channel:c:new', 'member:m_1:ban']);
        expect(out.failed).toEqual([{ key: `delete:${ROLE}`, code: 'HTTP_404', message: 'It no longer exists.' }]);
        expect(out.warnings.join(' ')).toMatch(/1 of 3 edits, deletes or member actions did not go through/);
        expect(out.server_id).toBe(S1);
    });
    it('apply with ONLY direct ops makes no blueprint call; a stale direct fingerprint is a conflict BEFORE anything is changed', async () => {
        const plan = await data(runBatchOp(deps, 'batch.plan', args(DIRECT_ITEMS)));
        describedState = { ...CURRENT, structure: { ...CURRENT.structure!, channels: [{ ...CURRENT.structure!.channels[0], name: 'renamed-meanwhile' }, CURRENT.structure!.channels[1]] } };
        expect(await runBatchOp(deps, 'batch.apply', args(DIRECT_ITEMS, { plan_fingerprint: plan.plan_fingerprint, idempotency_key: 'k' }))).toEqual({ ok: false, status: 409, code: 'BLUEPRINT_CONFLICT' });
        expect(writes).toEqual([]);
        describedState = CURRENT;
        const out = await data(runBatchOp(deps, 'batch.apply', args(DIRECT_ITEMS, { plan_fingerprint: plan.plan_fingerprint, idempotency_key: 'k' })));
        expect(applyCalls).toEqual([]);
        expect(out.done).toHaveLength(3);
        expect(out.failed).toEqual([]);
        expect(await runBatchOp(deps, 'batch.apply', args(DIRECT_ITEMS, { idempotency_key: 'k' }))).toEqual({ ok: false, status: 409, code: 'BLUEPRINT_CONFLICT' });
    });
    it('"Leave this out" of the direct group sends nothing direct; leaving out the rest leaves only the direct ops; nothing left is NOTHING_TO_APPLY', async () => {
        const items = [it_('upsert_channel', { channel: 'c:new', name: 'new' }), DIRECT_ITEMS[1]];
        const plan = await data(runBatchOp(deps, 'batch.plan', args(items)));
        const a = (leave: string[]) => runBatchOp(deps, 'batch.apply', args(items, { plan_fingerprint: plan.plan_fingerprint, idempotency_key: 'k', leave_out: leave }));
        await data(a(['direct']));
        expect(writes).toEqual([]);
        await data(a(['structure']));
        expect(writes).toHaveLength(1);
        expect(await runBatchOp(deps, 'batch.apply', args([DIRECT_ITEMS[1]], { plan_fingerprint: 'none.none.d0000000000000000', idempotency_key: 'k', leave_out: ['direct'] }))).toEqual({ ok: false, status: 400, code: 'NOTHING_TO_APPLY' });
    });
    it('a replayed blueprint apply does not run the direct ops a second time; without a direct IO the items cannot be planned', async () => {
        const items = [it_('upsert_channel', { channel: 'c:new', name: 'new' }), DIRECT_ITEMS[1]];
        const plan = await data(runBatchOp(deps, 'batch.plan', args(items)));
        applyReplayed = true;
        const out = await data(runBatchOp(deps, 'batch.apply', args(items, { plan_fingerprint: plan.plan_fingerprint, idempotency_key: 'k' })));
        expect(writes).toEqual([]);
        expect(out.warnings.join(' ')).toMatch(/not run a second time/);
        const d = await data(runBatchOp({ ...deps, direct: undefined }, 'batch.plan', args(DIRECT_ITEMS)));
        expect(d.can_apply).toBe(false);
    });
    it('every outcome carries done / failed (empty without direct ops) so the shape is stable', async () => {
        const out = await data(runBatchOp(deps, 'batch.apply', args([it_('upsert_channel', { channel: 'c:new', name: 'new' })], { idempotency_key: 'k' })));
        expect(out.done).toEqual([]);
        expect(out.failed).toEqual([]);
    });
});
