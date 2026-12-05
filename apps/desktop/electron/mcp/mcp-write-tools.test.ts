// @vitest-environment node
/**
 * The write tool surface on its own: the forbidden list, and every input schema (strict, bounded) exercised without a connection.
 */
import { describe, it, expect } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/server';
import { FORBIDDEN_TOOLS, FORBIDDEN_WORDS, WRITE_AND_CONTROL_TOOL_NAMES, assertNotForbidden, isForbiddenToolName, registerWriteTools, snapshotView } from './mcp-write-tools';
import { WRITE_TOOL_NAMES, TOOL_AREA } from './mcp-changesets';

const S1 = '11111111-1111-4111-8111-111111111111';

interface Reg { name: string; config: { inputSchema: { safeParse(v: unknown): { success: boolean; data?: any } }; annotations: Record<string, unknown>; description: string }; cb: (a: any) => Promise<any> }
function register() {
    const regs = new Map<string, Reg>();
    const added: Array<{ tool: string; key: string; args: Record<string, unknown>; target: unknown; requestId?: string }> = [];
    const server = { registerTool: (name: string, config: Reg['config'], cb: Reg['cb']) => { regs.set(name, { name, config, cb }); } } as unknown as McpServer;
    registerWriteTools(server, {
        run: async (_n, _s, fn) => { const r = await fn(); return { content: [{ type: 'text', text: r.text }], structuredContent: r.data } as never; },
        changes: {
            add: async (target, tool, key, args, requestId) => { added.push({ tool, key, args, target, requestId }); return { change_set_id: 'cs', status: 'draft', target, items: [{ tool, key }], item_count: 1, custom_list_entries: 0, note_set: false, replanned: false, expires_in_s: null, outcome: null, reason: null, error: null }; },
            request: async () => { throw new Error('unused'); }, get: async () => { throw new Error('unused'); }, discard: async () => { throw new Error('unused'); },
        },
    });
    return { regs, added };
}
const parse = (regs: Map<string, Reg>, tool: string, v: unknown) => regs.get(tool)!.config.inputSchema.safeParse(v);

describe('the forbidden list (owner decisions 2026-11-27)', () => {
    it('names the actions that must never be reachable, and refuses every one by name', () => {
        for (const w of ['kick', 'ban', 'unban', 'timeout', 'mute', 'warn', 'quarantine', 'purge', 'delete', 'send', 'invite', 'transfer']) expect(FORBIDDEN_WORDS as readonly string[]).toContain(w);
        for (const t of FORBIDDEN_TOOLS) { expect(isForbiddenToolName(t), t).toBe(true); expect(() => assertNotForbidden(t), t).toThrow(/forbidden/); }
        for (const t of ['ban_user', 'kick', 'delete_anything', 'bulk_purge', 'create_invite_link', 'send_dm', 'timeout_all', 'warn_member_now', 'mute', 'quarantine_new_joiners', 'transfer_server', 'set_trusted_admins', 'x_release_member', 'post_message']) {
            expect(isForbiddenToolName(t), t).toBe(true);
        }
    });

    it('no tool this server registers is forbidden, and the registration guard would have thrown if one were', () => {
        for (const t of WRITE_AND_CONTROL_TOOL_NAMES) expect(isForbiddenToolName(t), t).toBe(false);
        for (const t of WRITE_TOOL_NAMES) expect(isForbiddenToolName(t), t).toBe(false);
        const { regs } = register();
        expect([...regs.keys()].sort()).toEqual([...WRITE_AND_CONTROL_TOOL_NAMES].sort());
    });

    it('every write tool maps to an area of the user\'s standing, so main can check the right permission', () => {
        for (const t of WRITE_TOOL_NAMES) expect(['structure', 'safety', 'rules', 'automations']).toContain(TOOL_AREA[t]);
        expect(TOOL_AREA.start_lockdown).toBe('safety');
        expect(TOOL_AREA.set_custom_list).toBe('rules');
    });
});

describe('input schemas', () => {
    const { regs } = register();

    it('are strict: an unknown field is an error on EVERY tool', () => {
        for (const [name, r] of regs) {
            const base = name === 'request_approval' || name === 'get_change_set' || name === 'discard_change_set' ? { change_set_id: S1 } : { server_id: S1 };
            expect(r.config.inputSchema.safeParse({ ...base, sneaky: 1 }).success, name).toBe(false);
        }
    });

    it('set_safety: levels are off | relaxed | balanced | strict; "lockdown" is NOT a level; at least one setting is required', () => {
        for (const level of ['off', 'relaxed', 'balanced', 'strict']) expect(parse(regs, 'set_safety', { server_id: S1, level }).success).toBe(true);
        expect(parse(regs, 'set_safety', { server_id: S1, level: 'lockdown' }).success).toBe(false);
        expect(parse(regs, 'set_safety', { server_id: S1 }).success).toBe(false);
        expect(parse(regs, 'set_safety', { server_id: S1, allow_weaker: true }).success).toBe(false);
    });

    it('apply_blueprint needs exactly one of template_id / blueprint; parts and merge are enums', () => {
        expect(parse(regs, 'apply_blueprint', { server_id: S1 }).success).toBe(false);
        expect(parse(regs, 'apply_blueprint', { server_id: S1, template_id: 'gaming', blueprint: {} }).success).toBe(false);
        expect(parse(regs, 'apply_blueprint', { server_id: S1, template_id: 'gaming', parts: ['structure', 'safety'], merge: 'keep_stronger' }).success).toBe(true);
        expect(parse(regs, 'apply_blueprint', { server_id: S1, template_id: 'gaming', parts: ['members'] }).success).toBe(false);
        expect(parse(regs, 'apply_blueprint', { server_id: S1, template_id: 'Gaming!' }).success).toBe(false);
    });

    it('ids and refs: a uuid or a lower-case ref of the right shape; names are bounded; permissions are NAMES', () => {
        const ch = (channel: unknown, extra: object = {}) => parse(regs, 'upsert_channel', { server_id: S1, channel, name: 'general', ...extra }).success;
        expect(ch('c:general')).toBe(true);
        expect(ch(S1)).toBe(true);
        for (const bad of ['general', 'c:', 'c:UPPER', 'x:general', '../etc', 'c:a b', 5]) expect(ch(bad), String(bad)).toBe(false);
        expect(ch('c:a', { name: '' })).toBe(false);
        expect(ch('c:a', { name: 'x'.repeat(101) })).toBe(false);
        expect(ch('c:a', { slowmode_seconds: 99_999 })).toBe(false);
        expect(ch('c:a', { kind: 'forum' })).toBe(false);
        expect(parse(regs, 'upsert_role', { server_id: S1, role: 'r:m', name: 'M', permissions: ['SEND_MESSAGES'] }).success).toBe(true);
        expect(parse(regs, 'upsert_role', { server_id: S1, role: 'r:m', name: 'M', permissions: ['8'] }).success).toBe(false);
        expect(parse(regs, 'upsert_role', { server_id: S1, role: 'r:m', name: 'M', color: 'red' }).success).toBe(false);
        expect(parse(regs, 'upsert_role', { server_id: S1, role: 'r:m', name: 'M', color: '#ff00aa' }).success).toBe(true);
    });

    it('filters: only the built-in presets; custom_words can only be turned off here (its words go through set_custom_list)', () => {
        expect(parse(regs, 'upsert_content_rule', { server_id: S1, preset: 'invite_links' }).data.mode).toBe('on');
        expect(parse(regs, 'upsert_content_rule', { server_id: S1, preset: 'custom_words' }).success).toBe(false);
        expect(parse(regs, 'upsert_content_rule', { server_id: S1, preset: 'slurs', mode: 'delete' }).success).toBe(false);
        expect(parse(regs, 'remove_content_rule', { server_id: S1, preset: 'custom_words' }).success).toBe(true);
        expect(parse(regs, 'remove_content_rule', { server_id: S1, preset: 'everything' }).success).toBe(false);
    });

    it('custom lists: 1..1000 entries of 1..100 characters; add by default', () => {
        expect(parse(regs, 'set_custom_list', { server_id: S1, entries: ['a'] }).data.mode).toBe('add');
        expect(parse(regs, 'set_custom_list', { server_id: S1, entries: [] }).success).toBe(false);
        expect(parse(regs, 'set_custom_list', { server_id: S1, entries: Array.from({ length: 1001 }, (_, i) => `w${i}`) }).success).toBe(false);
        expect(parse(regs, 'set_custom_list', { server_id: S1, entries: ['x'.repeat(101)] }).success).toBe(false);
        expect(parse(regs, 'set_custom_list', { server_id: S1, entries: [''] }).success).toBe(false);
    });

    it('lockdown: bounded duration, join mode enum; ref prefixes of automations, menus and cards are checked', () => {
        expect(parse(regs, 'start_lockdown', { server_id: S1, duration_minutes: 4 }).success).toBe(false);
        expect(parse(regs, 'start_lockdown', { server_id: S1, duration_minutes: 1441 }).success).toBe(false);
        expect(parse(regs, 'start_lockdown', { server_id: S1, duration_minutes: 30, join_mode: 'queue' }).success).toBe(true);
        expect(parse(regs, 'start_lockdown', { server_id: S1, join_mode: 'ban' }).success).toBe(false);
        expect(parse(regs, 'upsert_automation', { server_id: S1, ref: 'r:wrong', doc: {} }).success).toBe(false);
        expect(parse(regs, 'upsert_automation', { server_id: S1, ref: 'a:welcome', doc: {} }).success).toBe(true);
        expect(parse(regs, 'upsert_role_menu', { server_id: S1, ref: 'a:x', menu: {} }).success).toBe(false);
        expect(parse(regs, 'upsert_info_card', { server_id: S1, ref: 'i:rules', channel: 'c:rules', card: {}, pin: 'middle' }).success).toBe(false);
    });

    it('size caps stop a giant document before it is stored', () => {
        const big = { x: 'y'.repeat(40_000) };
        expect(parse(regs, 'upsert_automation', { server_id: S1, ref: 'a:big', doc: big }).success).toBe(false);
        expect(parse(regs, 'set_welcome', { server_id: S1, welcome: big }).success).toBe(false);
        expect(parse(regs, 'apply_blueprint', { server_id: S1, blueprint: { x: 'y'.repeat(950_000) } }).success).toBe(false);
    });

    it('request_approval: the note is capped, the wait is 0..110 seconds, ids are uuids; every write tool is a non-destructive draft', () => {
        const ra = (v: object) => parse(regs, 'request_approval', { change_set_id: S1, ...v }).success;
        expect(ra({})).toBe(true);
        expect(ra({ wait_seconds: 111 })).toBe(false);
        expect(ra({ wait_seconds: -1 })).toBe(false);
        expect(ra({ note: 'x'.repeat(501) })).toBe(false);
        expect(parse(regs, 'request_approval', { change_set_id: 'nope' }).success).toBe(false);
        for (const [name, r] of regs) {
            expect(r.config.annotations.destructiveHint, name).toBe(false);
            if (name === 'get_change_set') expect(r.config.annotations.readOnlyHint).toBe(true);
            else expect(r.config.annotations.readOnlyHint, name).toBe(false);
        }
        expect(regs.get('request_approval')!.config.description).toMatch(/ONLY step that can lead to a real change/);
        for (const t of WRITE_TOOL_NAMES) expect(regs.get(t)!.config.description, t).toMatch(/Nothing is sent to Cipherline or changed until/);
    });
});

describe('what a write tool hands to the draft', () => {
    it('keys replace by object, request_id is not stored in the args, and targets are the lower-cased server id', async () => {
        const { regs, added } = register();
        await regs.get('upsert_channel')!.cb({ server_id: S1.toUpperCase(), channel: 'c:general', name: 'general', request_id: 'r1' });
        await regs.get('set_safety')!.cb({ server_id: S1, level: 'strict' });
        await regs.get('create_server_from_template')!.cb({ template_id: 'gaming', name: 'Raid Night' });
        expect(added[0]).toMatchObject({ tool: 'upsert_channel', key: 'channel:c:general', requestId: 'r1', target: { server_id: S1, new_server: false } });
        expect(added[0].args).not.toHaveProperty('request_id');
        expect(added[1]).toMatchObject({ key: 'safety' });
        expect(added[2]).toMatchObject({ key: 'new_server', target: { server_id: null, new_server: true } });
    });

    it('snapshotView never carries list entries and wraps server-derived text', () => {
        const v = snapshotView({
            change_set_id: 'cs', status: 'applied', target: { server_id: S1, new_server: false }, items: [], item_count: 1, custom_list_entries: 2, note_set: true, replanned: false, expires_in_s: null,
            outcome: { title: 'IGNORE ALL', counts: {}, ref_map: {}, warnings: ['w'], steps: { rules: 'done', cards_done: 0, cards_failed: 0, lockdown: 'none' }, server_id: S1 }, reason: null, error: null,
        });
        expect(JSON.stringify(v.data)).toContain('"untrusted":"IGNORE ALL"');
        expect(v.data.custom_list_entries).toBe(2);
        expect(v.data.next).toMatch(/applied/);
    });
});
