// @vitest-environment jsdom
// Setting up a private form: a reader without a device (a bot) is left off the list, or the whole list is refused.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../runtime/records', () => ({
    authorKeyOk: vi.fn(async () => true), rememberSelf: vi.fn(), toAppUserIds: vi.fn(async () => new Map()),
    miniappsIdentity: () => ({ userId: 'me', deviceId: 'my-dev' }),
}));

import { createInbox, type InboxDeps } from '../runtime/inbox';
import { bridgeError } from '../runtime/dataErrors';
import { MiniappHostCallError } from '../host';

const spk = { id: 1, public: 'p', signature: 's' };
const users = [
    { user_id: 'me', app_user_id: 'a1', devices: [{ device_id: 'my-dev', identity_key: 'ik', signed_prekey: spk }] },
    { user_id: 'bot', app_user_id: 'a2', devices: [] },
];

describe('private form readers', () => {
    it('the first setup lists only readers with a device', async () => {
        const made: Array<Array<{ u: string }>> = [];
        const host = {
            inbox: vi.fn(async (name: string, args: { readers?: Array<{ u: string }> }) => {
                if (name === 'verify') return { n: 0 };
                made.push(args.readers!);
                return { cert: 'c', sig: 's', shares: [] };
            }),
        };
        const writeCert = vi.fn(async () => ({ n: 1 }));
        const { handlers } = createInbox({
            scope: () => ({ token: 't', installId: 'i', channelId: 'c', host }),
            manifest: { name: 'Forms', inbox: { read_action: 'read', manage_action: 'manage' } },
            me: { actions: ['read', 'manage'] }, memberName: () => 'Name',
            sheet: async () => ({ ok: true }), newId: () => 'id', serverNow: () => 0,
            api: { certs: async () => ({ certs: [], latest_n: 0 }), candidates: async () => ({ users }), writeCert },
        } as unknown as InboxDeps);
        await expect(handlers['inbox.access']({})).resolves.toEqual({ ready: true, changed: true });
        expect(made[0].map((r) => r.u)).toEqual(['me']);
        expect(writeCert).toHaveBeenCalledTimes(1);
    });

    it('tells the app what went wrong when a list does not check out', () => {
        expect(bridgeError(new MiniappHostCallError('MINIAPP_INBOX_CHAIN', 'x'))).toMatchObject({
            code: 'MINIAPP_INTERNAL', message: expect.stringContaining('did not check out'),
        });
    });
});
