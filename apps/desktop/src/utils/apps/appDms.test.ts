/**
 * Bot DMs: what a member's app accepts from a DM envelope (spec 11). A bot message must come from a device the
 * bot's pinned root certifies, with that device's key, as the bot's account, sealed for THIS conversation; a copy from
 * the member's other device must carry the member's own key. Anything else is shown as "could not be checked".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('./appsApi', () => {
    class AppsApiError extends Error {
        code: string;
        status: number | null;
        constructor(code: string, status: number | null) { super(code); this.code = code; this.status = status; }
    }
    return { AppsApiError, appsApi: {} };
});
vi.mock('../secureLocalStore', () => ({ secureLocalStore: { getItem: () => null, setItem: () => undefined } }));

import { appDmActivityAt, appDmThread, handleAppDmDelete, handleAppDmEvent, handleAppDmUpdate, openDmEnvelope, type AppDmThread } from './appDms';
import { appsApi } from './appsApi';
import * as apps from './appsClient';

const DM = '11111111-1111-4111-8111-111111111111';
const BOT_DEV = '22222222-2222-4222-8222-222222222222';
const BOT_USER = '33333333-3333-4333-8333-333333333333';
const ME = { userId: '44444444-4444-4444-8444-444444444444', deviceId: '55555555-5555-4555-8555-555555555555' };
const MY_OTHER = '66666666-6666-4666-8666-666666666666';

type Dec = { contentJson: string; senderPub?: string; senderUserId?: string; senderDeviceId?: string; boundConversationId?: string };
let next: Dec | Error;

beforeEach(() => {
    (globalThis as { window?: unknown }).window = globalThis.window ?? {};
    (window as unknown as { electronAPI: unknown }).electronAPI = {
        decryptMessage: vi.fn(async () => { if (next instanceof Error) throw next; return next; }),
    };
});
afterEach(() => { delete (window as unknown as { electronAPI?: unknown }).electronAPI; });

const wire = (over: Partial<{ direction: 'to_app' | 'to_user'; sender_device_id: string }> = {}) => ({
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', direction: 'to_user' as 'to_app' | 'to_user', sender_device_id: BOT_DEV,
    envelope_b64: 'eyJ2IjozfQ==', created_at: '2026-12-11T10:00:00.000Z', ...over,
});
const ctx = { dmId: DM, me: ME, botUserId: BOT_USER, botKeys: { [BOT_DEV]: 'BOTKEY' }, ownKeys: async () => ({ [MY_OTHER]: 'MYKEY' }) };
const fromBot = (o: Partial<Dec> = {}): Dec => ({ contentJson: JSON.stringify({ content: 'hi' }), senderPub: 'BOTKEY', senderUserId: BOT_USER, senderDeviceId: BOT_DEV, boundConversationId: DM, ...o });

describe('openDmEnvelope', () => {
    it('shows a bot message that passes every check', async () => {
        next = fromBot();
        const m = await openDmEnvelope(wire(), ctx);
        expect(m).toMatchObject({ state: 'ok', mine: false, raw: { content: 'hi' } });
    });

    it.each([
        ['a device the root did not certify', fromBot({ senderDeviceId: '77777777-7777-4777-8777-777777777777' }), wire({ sender_device_id: '77777777-7777-4777-8777-777777777777' })],
        ['the right device with another key', fromBot({ senderPub: 'OTHER' }), wire()],
        ['another account than the bot', fromBot({ senderUserId: ME.userId }), wire()],
        ['another conversation', fromBot({ boundConversationId: '88888888-8888-4888-8888-888888888888' }), wire()],
        ['no conversation binding', fromBot({ boundConversationId: undefined }), wire()],
        ['a sender device the server relabelled', fromBot(), wire({ sender_device_id: MY_OTHER })],
    ])('refuses %s', async (_n, dec, w) => {
        next = dec;
        const m = await openDmEnvelope(w, ctx);
        expect(m.state).toBe('unreadable');
        expect(m.raw).toBeUndefined();
        expect(m.text).toBeUndefined();
    });

    it('shows a copy from my other device only with my own key', async () => {
        next = { contentJson: JSON.stringify({ content: 'from my laptop' }), senderPub: 'MYKEY', senderUserId: ME.userId, senderDeviceId: MY_OTHER, boundConversationId: DM };
        expect(await openDmEnvelope(wire({ direction: 'to_app', sender_device_id: MY_OTHER }), ctx)).toMatchObject({ state: 'ok', mine: true, text: 'from my laptop' });
        next = { ...next, senderPub: 'FORGED' };
        expect((await openDmEnvelope(wire({ direction: 'to_app', sender_device_id: MY_OTHER }), ctx)).state).toBe('unreadable');
    });

    it('a replayed envelope is unreadable, never shown twice', async () => {
        next = new Error('[E2EE:REPLAY] Replay detected');
        expect(await openDmEnvelope(wire(), ctx)).toMatchObject({ state: 'unreadable', error: 'REPLAY' });
    });

    it('never decrypts an envelope this device sent (the server does not wrap it back)', async () => {
        next = fromBot();
        const m = await openDmEnvelope(wire({ direction: 'to_app', sender_device_id: ME.deviceId }), ctx);
        expect(m).toMatchObject({ state: 'unreadable', error: 'NOT_KEPT', mine: true });
        expect((window as unknown as { electronAPI: { decryptMessage: { mock: { calls: unknown[] } } } }).electronAPI.decryptMessage.mock.calls).toHaveLength(0);
    });
});

describe('appDmActivityAt (where a bot DM sorts in the list)', () => {
    const th = (over: Partial<AppDmThread>): AppDmThread => ({ appId: 'a', dmId: DM, name: 'B', verified: false, botUserId: null, messages: [], loading: false, error: null, blocked: null, unread: 0, ...over });
    const msg = (at: string) => ({ id: at, mine: false, at, state: 'ok' as const });
    const day = (d: number) => `2026-12-0${d}T00:00:00.000Z`;

    it('a DM with no message here sorts by when it was opened, never by now', () => {
        expect(appDmActivityAt(th({ openedAt: day(1) }))).toBe(Date.parse(day(1)));
        expect(appDmActivityAt(th({}))).toBe(0);
    });
    it('takes the newest of the local message and the server time', () => {
        expect(appDmActivityAt(th({ openedAt: day(1), messages: [msg(day(2))], lastMessageAt: day(4) }))).toBe(Date.parse(day(4)));
        expect(appDmActivityAt(th({ openedAt: day(1), messages: [msg(day(5))], lastMessageAt: day(4) }))).toBe(Date.parse(day(5)));
    });
});

describe('bot edits and deletes', () => {
    const APP = '99999999-9999-4999-8999-999999999999';
    const MSG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const update = (envelope_b64: string) => ({ ...wire(), envelope_b64, channel_id: DM, application_id: APP });

    beforeEach(async () => {
        const botDev = { device_id: BOT_DEV, identity_pub_b64: 'BOTKEY' };
        vi.spyOn(apps, 'appsSession').mockReturnValue({ token: 't', ...ME } as never);
        vi.spyOn(apps, 'appsAccess').mockReturnValue({ dm: true } as never);
        vi.spyOn(apps, 'appsUsable').mockReturnValue(true);
        vi.spyOn(apps, 'botDevices').mockResolvedValue([botDev] as never);
        vi.spyOn(apps, 'bridge').mockReturnValue({ certifiedDeviceKeys: async () => ({ keys: { [BOT_DEV]: 'BOTKEY' } }) } as never);
        Object.assign(appsApi, { dmStatus: vi.fn(async () => ({ name: 'Bot', bot_user_id: BOT_USER })) });
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it('an edit replaces the message under the same id, and a delete removes it', async () => {
        next = fromBot();
        await handleAppDmEvent(update('Zmlyc3Q='), null);
        next = fromBot({ contentJson: JSON.stringify({ content: 'changed' }) });
        await handleAppDmUpdate(update('c2Vjb25k'));
        expect(appDmThread(APP).messages).toMatchObject([{ id: MSG, raw: { content: 'changed' } }]);
        // An edit that cannot be checked leaves what is shown.
        next = fromBot({ senderPub: 'OTHER' });
        await handleAppDmUpdate(update('dGhpcmQ='));
        expect(appDmThread(APP).messages).toMatchObject([{ state: 'ok', raw: { content: 'changed' } }]);
        handleAppDmDelete({ id: MSG, application_id: APP });
        expect(appDmThread(APP).messages).toEqual([]);
    });
});
