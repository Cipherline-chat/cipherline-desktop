// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { MiniappManifest } from '../contract';
import type { InstallMe } from '../api';

const UP = 'u'.repeat(22);
const OTHER = 'o'.repeat(22);
let ct = 'ct1';
let stored: { name: string; labels: string[]; mime: string; key: string } = { name: 'beep', labels: ['a'], mime: 'audio/webm', key: 'K' };
const fileMeta = vi.fn(async (_t: string, _i: string, _f: string, body: { body?: typeof stored }) => { ct = 'ct' + Math.random(); stored = body.body ?? stored; return { ok: true as const }; });
vi.mock('../api', () => ({
    miniappsApi: {
        files: async () => ({ files: [{ file_id: 'f1', uploader_user_id: 'srv-u', class: 'audio', bytes: 10, created_at: '2026-12-13', meta: { author_user_id: 'srv-u', author_device_id: 'd', epoch: 1, nonce: 'n', ct, sig: 's' } }] }),
        fileMeta: (...a: Parameters<typeof fileMeta>) => fileMeta(...a),
    },
}));
let uploaderApp = UP;
vi.mock('../runtime/records', () => ({
    toAppUserIds: async () => new Map([['srv-u', uploaderApp]]),
    openRecord: async () => ({ ok: true, signer: uploaderApp, body: stored }),
    sealHere: vi.fn(async (_s: unknown, _k: unknown, _t: unknown, body: unknown, id: string) => ({ client_event_id: id, epoch: 1, nonce: 'n', ct: 'ct2', sig: 's', author_device_id: 'd', body })),
}));

import { createShelfHandlers } from '../runtime/shelf';

const manifest = { id: 'cl.soundboard', name: 'S', version: '1', capabilities: ['files'], actions: [], files: { accept: ['audio'], max_bytes: 9 } } as unknown as MiniappManifest;
const scope = () => ({ token: 'T', host: {} as never, installId: 'i-rename', channelId: 'c', sessionId: 'i-rename' });
const me = (id: string) => ({ app_user_id: id, actions: [] } as unknown as InstallMe);

describe('files.rename / files.label', () => {
    it('only the uploader can change a file; the sealed meta is replaced', async () => {
        const h = createShelfHandlers({ scope, serverId: 's1', manifest, me: me(OTHER) });
        await expect(Promise.resolve(h['files.rename']({ id: 'f1', name: 'x' }))).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
        expect(fileMeta).not.toHaveBeenCalled();
        const mine = createShelfHandlers({ scope, serverId: 's1', manifest, me: me(UP) });
        await mine['files.rename']({ id: 'f1', name: 'boop' });
        expect(fileMeta).toHaveBeenCalledOnce();
        await mine['files.label']({ id: 'f1', labels: ['drums'] });
        expect(fileMeta).toHaveBeenCalledTimes(2);
        const list = await mine['files.list']({}) as Array<{ name: string; labels: string[] }>;
        expect(list[0].labels).toEqual(['drums']);
    });
});
