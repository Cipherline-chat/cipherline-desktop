// @vitest-environment jsdom
// Owner's reports 2026-12-27: a refused install said only "Try again", forms in an unreviewed app looked like a missing
// permission, and Server Settings → Apps could sit on "Loading apps…" behind one stuck request.
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { LIST_TIMEOUT_MS, loadServerApps, miniappsApi, MiniappsApiError } from '../api';
import { errText } from '../ui/appErrText';
import { createInbox, type InboxDeps } from '../runtime/inbox';

afterEach(() => vi.restoreAllMocks());

const refused = (status: number, data: object) => Promise.reject({ response: { status, data } });
const why = async () => errText(await miniappsApi.installFromLink('t', 's', 'l', { capabilities: [], understood: true }).catch((e) => e));

describe('the add dialog says what went wrong', () => {
    it('a refused field: the server\'s sentence and the status', async () => {
        vi.spyOn(axios, 'post').mockImplementation(() => refused(400, { statusCode: 400, message: ['capabilities must contain no more than 16 elements'] }));
        expect(await why()).toBe('That did not work: capabilities must contain no more than 16 elements (400)');
    });
    it('no sentence at all: the code', async () => {
        vi.spyOn(axios, 'post').mockImplementation(() => refused(500, {}));
        expect(await why()).toBe('That did not work. Try again. (Error 500)');
    });
});

describe('Server Settings → Apps', () => {
    it('list requests have a time limit, and one that got no answer is asked once more', async () => {
        let calls = 0;
        const get = vi.spyOn(axios, 'get').mockImplementation((url: string) => {
            if (url.includes('/installs') && ++calls === 1) return Promise.reject(new Error('timeout of 10000ms exceeded'));
            return Promise.resolve({ data: url.includes('catalog') ? { apps: [] } : { installs: [] } });
        });
        await expect(loadServerApps('t', 's')).resolves.toEqual({ catalog: [], installs: [] });
        expect(calls).toBe(2);
        expect(get.mock.calls.every(([, o]) => o?.timeout === LIST_TIMEOUT_MS)).toBe(true);
    });
    it('still no answer: an error the page can show, not an endless wait', async () => {
        vi.spyOn(axios, 'get').mockRejectedValue(new Error('timeout'));
        await expect(loadServerApps('t', 's')).rejects.toBeInstanceOf(MiniappsApiError);
    });
});

describe('forms in an app Cipherline has not reviewed', () => {
    const box = { open: false, opens_at: null, closes_at: null, per_member: 1, per_member_counts: 'all', max_total: null, mine: 0, total: null, full: false, may_submit_action: false, latest_n: 0, unavailable: 'not_reviewed' };
    const inbox = createInbox({
        scope: () => ({ token: 't', installId: 'i', channelId: 'c', host: { inbox: async () => ({ n: 0 }) } }),
        manifest: { id: 'acme.lab', name: 'Lab', inbox: { read_action: 'read', manage_action: 'manage' } }, me: { actions: ['read', 'manage'], app_user_id: 'au' },
        memberName: () => 'Sam', sheet: async () => ({ ok: false }), newId: () => 'id', serverNow: () => 0, firstParty: () => false,
        api: {
            box: async () => box,
            setBox: async () => { throw new MiniappsApiError('MINIAPP_NOT_REVIEWED', 403, 'Apps Cipherline has not reviewed cannot collect forms.'); },
        },
    } as unknown as InboxDeps);

    it('info answers with why_not instead of failing', async () => {
        await expect(inbox.handlers['inbox.info']({ box: 'b' } as never)).resolves.toMatchObject({ may_submit: false, why_not: 'not_available', needs_access: false });
    });
    it('the other calls say it is not supported, in words, not that the member lacks a permission', async () => {
        await expect(inbox.handlers['inbox.configure']({ box: 'b', open: true } as never)).rejects.toMatchObject({ code: 'MINIAPP_UNSUPPORTED', message: 'Apps Cipherline has not reviewed cannot collect forms.' });
        await expect(inbox.handlers['inbox.submit']({ box: 'b', client_id: 'c', body: {} } as never)).rejects.toMatchObject({ code: 'MINIAPP_UNSUPPORTED' });
    });
});
