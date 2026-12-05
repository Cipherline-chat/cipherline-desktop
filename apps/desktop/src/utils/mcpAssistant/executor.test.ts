import { describe, it, expect, vi } from 'vitest';
import { Permissions } from '@cipherline/shared';
import { installMcpExecutor, runMcpOp, standingFor, type McpExecDeps, type McpRulesRuntime } from './executor';
import type { AiAssistantApi } from './types';

const S = '11111111-1111-4111-8111-111111111111';
const ME = 'me';

function deps(over: Partial<McpExecDeps> = {}): McpExecDeps & { calls: Array<{ path: string; params?: Record<string, unknown> }> } {
    const calls: Array<{ path: string; params?: Record<string, unknown> }> = [];
    return {
        calls,
        get: async (path, params) => { calls.push({ path, params }); return {}; },
        userId: () => ME, openRules: async () => null, now: () => 1_000_000, ...over,
    };
}

describe('standingFor', () => {
    it('owner > manager > moderator > member, and capabilities follow the bits', () => {
        expect(standingFor(true, 0n).standing).toBe('owner');
        expect(standingFor(false, Permissions.ADMINISTRATOR)).toMatchObject({ standing: 'manager', can: { safety: true, automations: true } });
        expect(standingFor(false, Permissions.MANAGE_SERVER).standing).toBe('manager');
        for (const b of [Permissions.VIEW_AUDIT_LOG, Permissions.KICK_MEMBERS, Permissions.BAN_MEMBERS, Permissions.MUTE_MEMBERS]) {
            expect(standingFor(false, b)).toMatchObject({ standing: 'moderator', can: { safety: false, rules: false, automations: false } });
        }
        expect(standingFor(false, Permissions.SEND_MESSAGES).standing).toBe('member');
        expect(standingFor(false, Permissions.MANAGE_ROLES).can.structure).toBe(true);
    });
});

describe('runMcpOp', () => {
    it('refuses unknown ops and bad server ids without calling the API', async () => {
        const d = deps();
        expect(await runMcpOp(d, 'messages.read', { server_id: S })).toEqual({ ok: false, status: 400 });
        expect(await runMcpOp(d, 'audit.read', { server_id: '../../auth/me' })).toEqual({ ok: false, status: 400 });
        expect(await runMcpOp(d, 'audit.read', {})).toEqual({ ok: false, status: 400 });
        expect(await runMcpOp(d, 'rules.simulate', { server_id: S, samples: 'x' })).toEqual({ ok: false, status: 400 });
        expect(d.calls).toHaveLength(0);
    });

    it('servers.list: signed out is 401; a server whose permission lookup fails is skipped, not fatal', async () => {
        expect(await runMcpOp(deps({ userId: () => null }), 'servers.list', {})).toEqual({ ok: false, status: 401 });
        const d = deps({
            get: async (p) => {
                if (p === '/servers') return [{ server_id: S, name: 'A', owner_user_id: ME }, { server_id: '22222222-2222-4222-8222-222222222222', name: 'B', owner_user_id: 'x' }, { name: 'no id' }];
                if (p.includes('2222')) throw { status: 500 };
                return { permissions: '1' };
            },
        });
        const r = await runMcpOp(d, 'servers.list', {});
        expect(r).toMatchObject({ ok: true });
        expect((r as { data: unknown[] }).data).toHaveLength(1);
    });

    it('ids are URL-encoded into the path and only the documented query parameters are forwarded', async () => {
        const d = deps();
        await runMcpOp(d, 'audit.read', { server_id: S, limit: 20, before: '2026-01-01T00:00:00Z', action: 'role.update', admin: 1, extra: { a: 1 }, token: 'x' });
        expect(d.calls[0]).toEqual({ path: `/servers/${S}/audit_log`, params: { limit: 20, before: '2026-01-01T00:00:00Z', action: 'role.update' } });
        await runMcpOp(d, 'cases.list', { server_id: S, limit: 5, status: 'open', evil: 'x' });
        expect(d.calls[1].params).toEqual({ limit: 5, status: 'open' });
        await runMcpOp(d, 'runs.read', { server_id: S, automation_id: S, outcome: 'ok' });
        expect(d.calls[2]).toEqual({ path: `/servers/${S}/automations/runs`, params: { automation_id: S, outcome: 'ok' } });
    });

    it('API errors become {ok:false,status,code}; axios-shaped errors work too', async () => {
        const e1 = await runMcpOp(deps({ get: async () => { throw { status: 403 }; } }), 'cases.list', { server_id: S });
        expect(e1).toEqual({ ok: false, status: 403 });
        const e2 = await runMcpOp(deps({ get: async () => { throw { response: { status: 503, data: { code: 'MIGRATION_PENDING' } } }; } }), 'runs.read', { server_id: S });
        expect(e2).toEqual({ ok: false, status: 503, code: 'MIGRATION_PENDING' });
        expect(await runMcpOp(deps({ get: async () => { throw new Error('network'); } }), 'cases.list', { server_id: S })).toEqual({ ok: false, status: 0 });
    });

    function runtime(over: Partial<McpRulesRuntime> = {}): McpRulesRuntime & { seen: Array<{ ch: string; text: string; author: unknown }> } {
        const seen: Array<{ ch: string; text: string; author: unknown }> = [];
        return {
            seen, refresh: async () => undefined, getState: () => ({ phase: 'ready', version: 3, listsPending: true }),
            getDocument: () => ({ version: 3, rules: [], lists: [] }) as never,
            evaluate: (ch, m, _mode, author) => { seen.push({ ch, text: m.text, author }); return { outcome: 'allow', alert: false, hits: [], test_hits: [], actions: [], replies: [], fail_closed: [], skipped: [], truncated: false, rule_set_version: 3 }; },
            ...over,
        };
    }

    it('rules.simulate: author facts are converted to timestamps, the channel defaults to the nil id, 50 samples at most, text capped', async () => {
        const rt = runtime();
        const r = await runMcpOp(deps({ openRules: async () => rt }), 'rules.simulate', {
            server_id: S, samples: [
                { text: 'x'.repeat(9000), author: { account_age_days: 2, member_age_days: 1, verified: true, roles: [S, 'not-a-uuid'] } },
                ...Array.from({ length: 60 }, () => ({ text: 'a', channel_id: S })),
            ],
        });
        expect(r).toMatchObject({ ok: true, data: { rule_set_version: 3, lists_pending: true } });
        expect((r as { data: { results: unknown[] } }).data.results).toHaveLength(50);
        expect(rt.seen[0].ch).toBe('00000000-0000-0000-0000-000000000000');
        expect(rt.seen[0].text).toHaveLength(4000);
        expect(rt.seen[0].author).toEqual({ roles: [S], account_created_at: 1_000_000 - 172800, member_joined_at: 1_000_000 - 86400, verified: true });
        expect(rt.seen[1].ch).toBe(S);
    });

    it('rules.simulate: no engine, no rules and a null verdict are reported, never thrown', async () => {
        expect(await runMcpOp(deps(), 'rules.simulate', { server_id: S, samples: [{ text: 'a' }] })).toEqual({ ok: true, data: { unavailable: 'engine_unavailable' } });
        const none = runtime({ getState: () => ({ phase: 'none', version: 0, listsPending: false }) });
        expect(await runMcpOp(deps({ openRules: async () => none }), 'rules.simulate', { server_id: S, samples: [{ text: 'a' }] })).toEqual({ ok: true, data: { unavailable: 'no_rules' } });
        const nullV = runtime({ evaluate: () => null });
        const r = await runMcpOp(deps({ openRules: async () => nullV }), 'rules.simulate', { server_id: S, samples: [{ text: 'a' }] });
        expect((r as { data: { results: Array<{ skipped: unknown[] }> } }).data.results[0].skipped).toHaveLength(1);
    });

    it('server.snapshot: structure still returns when the rules runtime throws', async () => {
        const d = deps({ get: async () => ({ schema: 'cipherline.blueprint/v1' }), openRules: async () => { throw new Error('boom'); } });
        expect(await runMcpOp(d, 'server.snapshot', { server_id: S })).toEqual({ ok: true, data: { blueprint: { schema: 'cipherline.blueprint/v1' }, rules: null } });
    });
});

describe('installMcpExecutor', () => {
    const mkApi = () => {
        let cb: ((r: { request_id: string; op: string; args: Record<string, unknown> }) => void) | null = null;
        const execResult = vi.fn(async () => true);
        const api = { onExec: (f: typeof cb) => { cb = f; return () => { cb = null; }; }, execResult } as unknown as AiAssistantApi;
        return { api, execResult, fire: (r: { request_id: string; op: string; args: Record<string, unknown> }) => cb?.(r), active: () => cb !== null };
    };
    it('answers each request with its own id; a throwing op still answers (status 0); unsubscribe stops it', async () => {
        const m = mkApi();
        const off = installMcpExecutor(m.api, deps());
        m.fire({ request_id: 'r1', op: 'audit.read', args: { server_id: S } });
        await vi.waitFor(() => expect(m.execResult).toHaveBeenCalledWith('r1', { ok: true, data: {} }));
        m.fire({ request_id: 'r2', op: 'nope', args: {} });
        await vi.waitFor(() => expect(m.execResult).toHaveBeenCalledWith('r2', { ok: false, status: 400 }));
        off();
        expect(m.active()).toBe(false);
        expect(installMcpExecutor(undefined, deps())).toBeTypeOf('function');
    });
});
