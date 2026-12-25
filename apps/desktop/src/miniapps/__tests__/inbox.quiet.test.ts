// @vitest-environment jsdom
// Contract §16.5: in Cipherline's own apps, pressing Send sends. The host's sheet comes up only for a real warning.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createInbox, type InboxDeps } from '../runtime/inbox';
import { markOwnRelease, isOwnRelease, wrapRawHost, type RawMiniappsHost } from '../host';
import type { InboxSheet } from '../inbox/sheetState';

let keyOk = true;
vi.mock('../runtime/records', async (load) => ({
    ...(await load<object>()),
    miniappsIdentity: () => ({ userId: 'u1', deviceId: 'd1' }),
    authorKeyOk: async () => keyOk,
}));

const list = (over: object = {}) => ({
    n: 2, hash: 'h2', g: 1, code: '1234', kind: 'genesis', t: 0, by: { u: 'o', dv: 'od' },
    readers: [{ u: 'mod', d: [{ id: 'md', ik: 'ik' }] }], listed: false, has_key: false, have: [], resets: [] as number[],
    confirmed: null as null | { n: number; hash: string; readers: Array<{ u: string; d: string[] }> }, ...over,
});

function make(o: { own: boolean; v?: object }) {
    const sheets: InboxSheet[] = [], sent: unknown[] = [];
    const v = list(o.v);
    const host = { inbox: async (name: string) => (name === 'seal' ? { g: 1, cert_hash: v.hash, t: 1, nonce: 'n', ct: 'c', wrapped: 'w', sig: 's' } : v) };
    const api = {
        box: async () => ({ latest_n: 2, open: true, may_submit_action: true, per_member: 0, per_member_counts: 'all', mine: 0, full: false, total: null }),
        certs: async () => ({ latest_n: 2, certs: [{ cert: 'a', sig: 'a' }, { cert: 'b', sig: 'b' }] }),
        shares: async () => ({ shares: [] }),
        submit: async (_t: string, _i: string, b: unknown) => { sent.push(b); return { id: `s${sent.length}`, created: 1 }; },
    };
    let n = 0;
    const inbox = createInbox({
        scope: () => ({ token: 't', installId: 'i1', channelId: 'c', host }),
        manifest: { id: 'cl.forms', name: 'Forms' }, me: { actions: [], app_user_id: 'au' }, memberName: () => 'Sam',
        sheet: async (s: InboxSheet) => { sheets.push(s); return { ok: true }; },
        newId: () => `id${++n}`, serverNow: () => 1000, api, firstParty: () => o.own,
    } as unknown as InboxDeps);
    const send = (client: string) => inbox.handlers['inbox.submit']({ box: 'b', client_id: client, body: { a: 'x' } } as never);
    const info = () => inbox.handlers['inbox.info']({ box: 'b' } as never) as Promise<{ new_reader?: boolean }>;
    return { sheets, sent, send, info };
}

beforeEach(() => { keyOk = true; localStorage.clear(); });

describe('sending answers', () => {
    it('Cipherline\'s own app: one press, one answer, no second question', async () => {
        const x = make({ own: true });
        await x.send('c1'); await x.send('c1');
        expect(x.sheets).toEqual([]);
        expect(x.sent).toHaveLength(1);
    });
    it('an app by somebody else still shows the sheet every time', async () => {
        const x = make({ own: false });
        await x.send('c1'); await x.send('c2');
        expect(x.sheets.map((s) => s.kind)).toEqual(['send', 'send']);
    });
    it('a reset key is shown once, and then not again', async () => {
        const x = make({ own: true, v: { resets: [2], confirmed: { n: 1, hash: 'h1', readers: [{ u: 'mod', d: ['md'] }] } } });
        await x.send('c1'); await x.send('c2');
        expect(x.sheets).toHaveLength(1);
        expect(x.sheets[0]).toMatchObject({ kind: 'send', reset: true });
        expect(x.sent).toHaveLength(2);
    });
    it('a listed key this device does not know is shown once', async () => {
        keyOk = false;
        const x = make({ own: true });
        await x.send('c1'); await x.send('c2');
        expect(x.sheets).toHaveLength(1);
    });
    it('saying no to the warning sends nothing and asks again next time', async () => {
        keyOk = false;
        const x = make({ own: true });
        const sheets: unknown[] = [];
        const inbox = createInbox({
            scope: () => ({ token: 't', installId: 'i1', channelId: 'c', host: { inbox: async () => list() } }),
            manifest: { id: 'cl.forms', name: 'Forms' }, me: { actions: [], app_user_id: 'au' }, memberName: () => 'Sam',
            sheet: async (s: InboxSheet) => { sheets.push(s); return { ok: false }; }, newId: () => 'id', serverNow: () => 0, firstParty: () => true,
            api: { box: async () => ({ latest_n: 2, open: true, may_submit_action: true }), certs: async () => ({ latest_n: 2, certs: [{ cert: 'a', sig: 'a' }, { cert: 'b', sig: 'b' }] }) },
        } as unknown as InboxDeps);
        for (const c of ['c1', 'c2']) await expect(inbox.handlers['inbox.submit']({ box: 'b', client_id: c, body: {} } as never)).rejects.toMatchObject({ code: 'MINIAPP_CANCELLED' });
        expect(sheets).toHaveLength(2);
        expect(x.sent).toHaveLength(0);
    });
    it('somebody new on the list is mentioned by the app, not asked about', async () => {
        const x = make({ own: true, v: { confirmed: { n: 1, hash: 'h1', readers: [] } } });
        expect((await x.info()).new_reader).toBe(true);
        await x.send('c1');
        expect(x.sheets).toEqual([]);
    });
});

describe('which release is Cipherline\'s own', () => {
    const raw = (app_id: string) => ({ ensureRelease: async () => ({ ok: true, value: { bundle_hash: 'h', app_id } }), frameOpen: async () => ({ ok: true, value: { frameId: 'f', url: 'u' } }) }) as unknown as RawMiniappsHost;
    it('only one the host checked against the store keys, with a Cipherline id', async () => {
        await wrapRawHost(raw('cl.forms')).prepare({ release_id: 'r1', token: 't' });
        await wrapRawHost(raw('cl.forms')).prepare({ release_id: 'r2', token: 't', trust: { developer_key: 'k' } });
        await wrapRawHost(raw('com.acme.form')).prepare({ release_id: 'r3', token: 't' });
        expect([isOwnRelease('r1'), isOwnRelease('r2'), isOwnRelease('r3'), isOwnRelease('r4')]).toEqual([true, false, false, false]);
        markOwnRelease('r4', true);
        expect(isOwnRelease('r4')).toBe(true);
    });
});
