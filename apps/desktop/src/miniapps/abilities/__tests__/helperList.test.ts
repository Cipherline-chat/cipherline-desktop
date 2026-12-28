import { describe, expect, it, vi } from 'vitest';
import { createHelperClient } from '../helper/core';
import type { HelperEnv } from '../helper/env';
import { createHelperManager } from '../helper/manage';

const record = { epoch: 1, nonce: 'n', ct: 'c', sig: 's' };
const note = { ...record, device_id: 'd' };

function world(over: { reply?: unknown; entries?: unknown[]; put?: () => Promise<void>; calls?: unknown[]; main?: (op: string, a: Record<string, unknown>) => Promise<unknown> } = {}) {
    const sent: Array<[string, string, unknown]> = [];
    const send = vi.fn(async (m: string, path: string, body?: unknown) => {
        sent.push([m, path, body]);
        if (path === 'helpers') return { me: 'u', may_manage: false, channel_id: 'c1', tier: 'free', helpers: [{ id: 'h1', name: 'Rig', online: true, last_seen_ms: 1, record, author_user_id: 'a', author_device_id: 'd', plugins: [] }] };
        if (path === 'helpers-log') return { entries: over.entries ?? [], next: null };
        if (path === 'helpers/h1/files') return { file_id: 'f1', urls: ['u'] };
        if (path === 'helpers/h1/calls') return { reply: 'sealed', log_id: 7 };
        return {};
    });
    const env = { rest: () => ({ send }), identity: () => ({ userId: 'u', deviceId: 'd' }), authorKey: async () => 'pub', epoch: async () => 1, appUserIds: async () => new Map([['u', 'au']]), put: over.put ?? (async () => undefined), picked: async () => ({ name: 'a', size: 3, mime: 'x/y', read: async () => new Uint8Array(3) }) } as unknown as HelperEnv;
    const main = vi.fn(over.main ?? (async (op: string, a: Record<string, unknown>) => {
        if (op === 'sealCall') return { sealed: 's', jti: 'j' };
        if (op === 'sealNote') return { ...record, value: a!.value };
        if (op === 'openReply') return over.reply ?? { ok: true, result: 1 };
        if (op === 'openNote') return { helper: 'h1', name: 'car.list', ok: true };
        return {};
    }));
    const deps = {
        view: { installId: 'i', channelId: 'c1', serverId: 's1' }, token: 't', host: { helper: main }, newId: () => 'idem-1', me: { app_user_id: 'au', actions: ['use'] },
        manifest: { name: 'App', helper: { calls: over.calls ?? [{ name: 'car.list', label: 'List the cars', action: 'use' }] } },
    } as never;
    return { client: createHelperClient(deps, env), sent, env };
}

describe('the list of what was done (§37)', () => {
    it('signs a call that changed nothing too, and never asks for a row to be taken off', async () => {
        const w = world();
        await w.client.handlers['helper.call']!({ name: 'car.list' } as never);
        await w.client.handlers['helper.call']!({ name: 'car.list', idem: 'idem-1' } as never);
        const calls = w.sent.filter(([, p]) => p === 'helpers/h1/calls');
        expect(calls.every(([, , b]) => !!(b as { note?: unknown }).note)).toBe(true);
        const done = w.sent.filter(([, p]) => p === 'helpers-log/7');
        expect(done).toHaveLength(2);
        expect(JSON.stringify(done)).not.toContain('remove');
    });

    it('shows a row nobody signed, and says so', async () => {
        const row = (id: number, over: object) => ({ id, at_ms: id, user_id: 'u', helper: 'h1', name: 'car.list', note, done: note, ...over });
        const w = world({ entries: [row(2, { note: null, done: null }), row(1, {})] });
        expect(await w.client.handlers['helper.log']!({} as never)).toMatchObject({ entries: [{ by: 'au', ok: false, unsigned: true }, { by: 'au', ok: true }] });
    });

    it('never drops a row: a note that does not open, or says something else, makes it an unsigned one', async () => {
        const row = (id: number, over: object) => ({ id, at_ms: id, user_id: 'u', helper: 'h1', name: 'car.list', note, done: note, ...over });
        const entries = [row(3, { note: { ...note, ct: 'noise' } }), row(2, { name: 'car.restart' }), row(1, {})];
        const main = async (op: string, a: Record<string, unknown>) => {
            if (op === 'openNote' && (a.note as { ct: string }).ct === 'noise') throw new Error('does not open');
            return op === 'openNote' ? { helper: 'h1', name: 'car.list', ok: true } : {};
        };
        const w = world({ entries, main });
        const app = await w.client.handlers['helper.log']!({} as never) as { entries: Array<{ name: string; unsigned?: boolean }> };
        expect(app.entries.map((e) => [e.name, !!e.unsigned])).toEqual([['car.list', true], ['car.restart', true], ['car.list', false]]);
        const manager = createHelperManager({ installId: 'i', token: 't', env: w.env, main: main as never });
        expect((await manager.log()).entries.map((e) => e.outcome)).toEqual(['unsigned', 'unsigned', 'done']);
    });

    it('gives a file’s place back when the upload fails or the helper does not take it, not while it may still be reading', async () => {
        const run = async (over: { reply?: unknown; put?: () => Promise<void> }) => {
            const w = world(over);
            await Promise.resolve(w.client.handlers['helper.sendFile']!({ name: 'car.list', h: 'x', args: {} } as never)).catch(() => undefined);
            return w.sent.filter(([m]) => m === 'delete').map(([, p]) => p);
        };
        expect(await run({})).toEqual([]);
        expect(await run({ put: async () => { throw new Error('offline'); } })).toEqual(['helper-files/f1']);
        expect(await run({ reply: { ok: false, error: { code: 'failed' } } })).toEqual(['helper-files/f1']);
        expect(await run({ reply: { ok: false, error: { code: 'timeout' } } })).toEqual([]);
    });

    it('does not take the helper’s own calls for a picked file', async () => {
        const w = world();
        await expect(w.client.handlers['helper.sendFile']!({ name: 'helper.info', h: 'x', args: {} } as never)).rejects.toMatchObject({ code: 'MINIAPP_HELPER_REFUSED' });
        expect(w.sent.filter(([m]) => m !== 'get')).toEqual([]);
    });
});

describe('linking a game character (§37)', () => {
    it('asks in Cipherline’s own window whatever the app declares, and says what will be shown', async () => {
        const w = world({ calls: [{ name: 'minecraft.link.confirm', label: 'Link my character', action: 'use' }] });
        const confirm = vi.fn(async () => false);
        w.env.confirm = confirm;
        await expect(w.client.handlers['helper.call']!({ name: 'minecraft.link.confirm', args: { player: 'Alex' } } as never)).rejects.toMatchObject({ code: 'MINIAPP_CANCELLED' });
        expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ args: { player: 'Alex' }, note: expect.stringContaining('Cipherline name') }));
        expect(w.sent.some(([, p]) => p === 'helpers/h1/calls')).toBe(false);
    });
    it('asks with what is about to happen, not with what the list of things done will say', async () => {
        const asked = async (call: object) => {
            const w = world({ calls: [{ name: 'game.link.confirm', action: 'use', ...call }] });
            const confirm = vi.fn(async (_: { label: string }) => false);
            w.env.confirm = confirm;
            await Promise.resolve(w.client.handlers['helper.call']!({ name: 'game.link.confirm', args: {} } as never)).catch(() => undefined);
            return confirm.mock.calls[0]![0].label;
        };
        expect(await asked({ label: 'Accepted a player name', ask: 'Accept a player name' })).toBe('Accept a player name');
        expect(await asked({ label: 'Accept a player' })).toBe('Accept a player'); // one wording: the developer's, unchanged
    });
    it('still asks for another plug-in’s link, and promises no name for it', async () => {
        const w = world({ calls: [{ name: 'myplugin.link.confirm', label: 'Link', action: 'use' }] });
        const confirm = vi.fn(async (_: { note?: string }) => false);
        w.env.confirm = confirm;
        await expect(w.client.handlers['helper.call']!({ name: 'myplugin.link.confirm', args: {} } as never)).rejects.toMatchObject({ code: 'MINIAPP_CANCELLED' });
        expect(confirm.mock.calls[0]![0].note).toBeUndefined();
    });
});

describe('a helper that has just come online', () => {
    it('loses none of the states it says while the list is being read again', async () => {
        let n = 0;
        const w = world({ main: async (op) => (op === 'openPost' ? { value: 1, n: ++n, at: 5 } : {}) });
        await w.client.handlers['helper.list']!({} as never);
        await w.client.onPush({ what: 'changed', data: {} } as never);
        const push = (name: string) => w.client.onPush({ what: 'state', data: { helper: 'h1', name, epoch: 1, post: 'p' } } as never);
        const got = await Promise.all([push('car.a'), push('car.b')]);
        expect(got.map((x) => x[0]?.[0])).toEqual(['helper.state', 'helper.state']);
    });
});
