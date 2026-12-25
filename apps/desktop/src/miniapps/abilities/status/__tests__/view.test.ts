/** The reader's side of an app's status: what a member who can use the app gets out of the sealed part. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const w = vi.hoisted(() => ({ body: {} as unknown, member: true, appId: 'cl.trackday', off: [] as string[], blocked: [] as string[], handed: vi.fn(async (..._a: unknown[]) => ({ ok: true })) }));
vi.mock('../../../host', () => ({ miniappsHost: () => ({}) }));
vi.mock('../../../mentions/host', () => ({ mentionsLinks: () => ({ findApp: () => (w.member ? { serverId: 'srv1' } : undefined) }) }));
vi.mock('../../../runtime/installData', () => ({ loadInstall: async () => ({ me: { app_id: w.appId, channel_id: 'ch1', abilities_off: w.off, abilities_blocked: w.blocked } }) }));
vi.mock('../../../runtime/records', () => ({ openRecord: async () => ({ ok: true, type: 'status.join', body: w.body }), sealHere: vi.fn() }));
vi.mock('../../../cards/roomStore', () => ({ joinAndOpenRoom: vi.fn() }));
vi.mock('../../../api', () => ({ miniappsApi: {} }));

import { openJoin, openStatus, pressJoin } from '../join';
import { setStatusLinks } from '../links';
import { setAbilitiesOff } from '../../off';
import { openAppLinkForMember } from '../../links/open';

const blob = btoa(JSON.stringify([1, 'ch1', 1, 'inst1', 'dev1', 'id1', 'n', 'ct', 'sig'])).replace(/=+$/, '');
const open = () => openStatus('t', 'them', 'cl.trackday', blob);

beforeEach(() => { w.body = { text: 'Racing at Spa', detail: 'P3', party: { size: 2, max: 8 } }; w.member = true; w.appId = 'cl.trackday'; w.off = []; w.blocked = []; setAbilitiesOff([]); setStatusLinks({ accepts: () => true, open: async (url, from) => { await w.handed(url, from); } }); });

describe('reading a status', () => {
    it('gives the lines to somebody who can use the app', async () => {
        expect(await open()).toMatchObject({ text: 'Racing at Spa', detail: 'P3', partySize: 2, partyMax: 8, target: null });
    });
    it('gives nothing to anybody else, or for another app', async () => {
        w.member = false;
        expect(await open()).toBeNull();
        w.member = true; w.appId = 'cl.other';
        expect(await open()).toBeNull();
    });
    it('holds another program to the rules an app is held to', async () => {
        w.body = { text: 'see https://evil.example' };
        expect(await open()).toBeNull();
        w.body = { text: 'Racing', detail: 'www.evil.net', party: { size: 9, max: 2 }, since: 1 };
        expect(await open()).toMatchObject({ text: 'Racing', detail: null, partySize: null, since: null });
    });
});

describe('Join under the off switches and blocks', () => {
    const join = () => openJoin('t', 'them', 'cl.trackday', blob);
    beforeEach(() => { w.body = { text: 'Racing', join: { link: 'steam://connect/203.0.113.7:9600' } }; });
    it('is not offered when links are off for everybody or blocked for this member', async () => {
        expect(await join()).not.toBeNull();
        w.off = ['links'];
        expect(await join()).toBeNull();
        w.off = []; w.blocked = ['links'];
        expect(await join()).toBeNull();
        w.blocked = ['status'];
        expect(await join()).toBeNull();
    });
    it('shows nothing of a status while status is off', async () => {
        w.off = ['status'];
        expect(await open()).toBeNull();
    });
    it('a button already drawn opens nothing once the switch is thrown', async () => {
        const j = (await join())!;
        setAbilitiesOff(['status']);
        expect(await pressJoin('t', j, { appId: 'cl.trackday', app: 'Track Day' })).toBe(false);
        expect(w.handed).not.toHaveBeenCalled();
    });
    it('the link window itself refuses while links are off', async () => {
        const handed = vi.fn(async () => ({ ok: true }));
        vi.stubGlobal('window', { electronAPI: { miniapps: { openLink: handed } } });
        setAbilitiesOff(['links']);
        await expect(openAppLinkForMember({ url: 'https://example.com/', owner: {}, installId: 'i', appId: 'a.b', app: 'A', serverName: '', toast: () => undefined }))
            .rejects.toMatchObject({ code: 'MINIAPP_UNSUPPORTED', message: 'links are switched off' });
    });
});
