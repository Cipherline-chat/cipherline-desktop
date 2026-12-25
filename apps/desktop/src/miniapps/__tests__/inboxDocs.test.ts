// @vitest-environment jsdom
// "Who can see this form" (contract §26), the host side: what it will open, what an app is told, and who may change a list.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../runtime/records', () => ({
    askForAppKey: vi.fn(), authorKeyOk: vi.fn(async () => true), rememberSelf: vi.fn(),
    sealHere: vi.fn(async (_s: unknown, _k: unknown, _t: unknown, body: unknown) => ({ author_device_id: 'dev', client_event_id: 'evt', epoch: 1, nonce: 'n', ct: JSON.stringify(body), sig: 's' })),
    toAppUserIds: vi.fn(async (_t: string, _i: string, ids: string[]) => new Map(ids.map((u) => [u, `app-${u}`]))),
    toUserIds: vi.fn(async (_t: string, _i: string, ids: string[]) => new Map(ids.map((a) => [a, a.slice(4)]))),
}));

import { createInboxDocs, docSessionId, type InboxDocsDeps } from '../runtime/inboxDocs';

const sealed = { author_user_id: 'u1', author_device_id: 'dev', client_event_id: 'evt', epoch: 1, nonce: 'n', ct: 'c', sig: 's' };
function setup(over: { actions?: string[]; opened?: { type?: string; h?: { a?: string }; body?: unknown }; answer?: Record<string, unknown> } = {}) {
    const calls: Array<[string, unknown]> = [];
    const api = {
        docs: vi.fn(async () => ({
            docs: [{ box: 'f1', rev: 2, also: ['f1-n'], role_ids: ['r1', 'gone'], user_ids: ['u7'], record: sealed }],
            hidden: ['f2'], authors: { u1: { app_user_id: 'app-u1', devices: { dev: 'pub' } } },
        })),
        putDoc: vi.fn(async (_t: string, _i: string, box: string, body: unknown) => { calls.push([box, body]); return { rev: 3 }; }),
        deleteDoc: vi.fn(async () => ({})),
        docFilter: vi.fn(async () => ({ user_ids: ['u7'] })),
    };
    const open = vi.fn(async () => ({ type: 'inbox.doc', h: { a: 'app-u1' }, body: { box: 'f1', rev: 2, doc: { title: 'T' } }, ...over.opened }));
    const sheet = vi.fn(async () => (over.answer ?? { ok: false }) as never);
    const d = {
        scope: () => ({ token: 't', installId: 'i', channelId: 'c', sessionId: 'i', self: 'app-me', host: { open } }),
        manifest: { name: 'Forms', inbox: { manage_action: 'forms.manage' } },
        me: { actions: over.actions ?? ['forms.manage'] },
        serverId: 's', token: 't', loadRoster: async () => {}, newId: () => 'evt', sheet, api,
        roles: () => [{ role_id: 'r1', name: 'Moderators', color: 0xff8800 }, { role_id: 'all', name: '@everyone', color: -1, is_everyone: true }],
    } as unknown as InboxDocsDeps;
    return { h: createInboxDocs(d).handlers, api, open, sheet, calls };
}
const run = (h: ReturnType<typeof setup>['h'], m: string, p: unknown) => h[m](p as never) as Promise<any>;

describe('inbox documents', () => {
    it('opens a form under its own session id and tells the app names and a count, never ids', async () => {
        const t = setup();
        const r = await run(t.h, 'inbox.docs', {});
        expect((t.open.mock.calls[0] as unknown as [{ session_id: string }])[0].session_id).toBe(docSessionId('f1'));
        expect(r).toEqual({ docs: [{ box: 'f1', rev: 2, body: { title: 'T' }, audience: { roles: [{ name: 'Moderators', color: '#ff8800' }], people: 1 } }], hidden: ['f2'], more: false });
        expect(JSON.stringify(r)).not.toMatch(/u7|r1/);
        expect((await run(t.h, 'inbox.docs', { have: [{ box: 'f1', rev: 2 }] })).docs[0].body).toBeUndefined();
        expect(t.open).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['another author than the one who signed', { h: { a: 'app-u2' } }],
        ['another form', { body: { box: 'f9', rev: 2, doc: {} } }],
        ['another version', { body: { box: 'f1', rev: 1, doc: {} } }],
        ['another kind of record', { type: 'form.new' }],
    ])('refuses a record that is %s', async (_n, opened) => {
        expect((await run(setup({ opened }).h, 'inbox.docs', {})).docs).toEqual([]);
    });

    it('somebody who may not edit forms can neither save, delete nor open the window', async () => {
        const t = setup({ actions: [] });
        for (const m of ['inbox.doc.put', 'inbox.doc.delete', 'inbox.audience']) await expect(run(t.h, m, { box: 'f1', rev: 2, body: {} })).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
        expect([t.api.putDoc.mock.calls.length, t.api.deleteDoc.mock.calls.length, t.sheet.mock.calls.length]).toEqual([0, 0, 0]);
    });

    it('the window saves what was picked, sealed, and says nothing of who to the app', async () => {
        const t = setup({ answer: { ok: true, restricted: true, roleIds: ['r1', 'gone'], userIds: ['u8'] } });
        const r = await run(t.h, 'inbox.audience', { box: 'f1', rev: 2, body: { title: 'T' }, also: ['f1-n'] });
        expect(r).toEqual({ changed: true, restricted: true, rev: 3, audience: { roles: [{ name: 'Moderators', color: '#ff8800' }], people: 1 } });
        expect(t.calls[0][1]).toMatchObject({ rev: 2, role_ids: ['r1'], user_ids: ['u8'], also: ['f1-n'], ct: JSON.stringify({ box: 'f1', rev: 3, doc: { title: 'T' } }) });
        expect(await run(setup().h, 'inbox.audience', { box: 'f1', rev: 2, body: {} })).toMatchObject({ changed: false, restricted: true });
        await expect(run(setup().h, 'inbox.audience', { box: 'f1', rev: 1, body: {} })).rejects.toMatchObject({ code: 'MINIAPP_BAD_REQUEST' });
        const all = setup({ answer: { ok: true, restricted: false } });
        expect(await run(all.h, 'inbox.audience', { box: 'f1', rev: 2, body: {} })).toEqual({ changed: true, restricted: false, rev: 2 });
        expect(all.api.putDoc).not.toHaveBeenCalled();
    });

    it('answers "who may see it" in the app\'s own ids', async () => {
        expect(await run(setup().h, 'inbox.doc.filter', { box: 'f1', ids: ['app-u7', 'app-u8'] })).toEqual({ ids: ['app-u7'] });
    });
});
