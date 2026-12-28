import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Bots } from '@cipherline/shared';

vi.mock('./appsApi', () => {
    class AppsApiError extends Error {
        code: string;
        status: number | null;
        constructor(code: string, status: number | null) { super(code); this.code = code; this.status = status; }
    }
    return {
        AppsApiError,
        appsApi: {
            access: vi.fn(), devices: vi.fn(), epoch: vi.fn(), publishInbox: vi.fn(), invoke: vi.fn(), autocomplete: vi.fn(),
            ack: vi.fn(), pending: vi.fn(), palette: vi.fn(), webhookKey: vi.fn(),
        },
    };
});

import { appsApi } from './appsApi';
import * as client from './appsClient';
import { appRowMessage, isAppRowContent, isRawAppRow } from './appRowMessages';

const api = appsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const APP = UUID(1);
const CH = UUID(2);
const DEV = { device_id: UUID(9), identity_pub_b64: 'i', prekey_pub_b64: 'p', prekey_sig_b64: 's', cert_b64: 'c', cert_created_at: 1 };

function bridge(over: Partial<AppsBridge> = {}): AppsBridge {
    return {
        setEnabled: vi.fn(async () => true),
        isEnabled: vi.fn(async () => true),
        pinRoot: vi.fn(async () => ({ status: 'same' as const, pinned_root_b64: 'r', fingerprint: 'f', offered_fingerprint: 'f' })),
        acceptRootChange: vi.fn(async () => ({ fingerprint: 'f2' })),
        certifiedDeviceKeys: vi.fn(),
        noteAppDevices: vi.fn(async () => undefined),
        sealInvocation: vi.fn(async () => ({ sealed: [{ x: 1 }], skipped: [], self_fanout: [], self_skipped: [], stripped: 0, pending_id: 'p1' })),
        bindInteraction: vi.fn(async () => undefined),
        discardPending: vi.fn(async () => undefined),
        openSelfFanout: vi.fn(),
        openReply: vi.fn(async () => ({ body: { content: 'only you', flags: 64 }, iat: 1 })),
        makeInboxKey: vi.fn(async () => ({ channel_id: CH, scope: 'channel' as const, epoch: 3, inbox_pub_b64: 'PUB', key_hash: 'FP' })),
        verifyInboxKey: vi.fn(async () => true),
        openPost: vi.fn(async () => ({ body: { content: 'posted' }, franking: 'ok' as const, signer: { kind: 'app' as const, id: APP }, iat: 5, reconciled: { notify_user_ids: [], notify_role_ids: [], mentions_everyone: false, render_card_style: false, suppress_notifications: false, mismatches: [] } })),
        rootFingerprint: vi.fn(),
        createSealedWebhookKey: vi.fn(),
        stripKeyFragments: vi.fn(),
        ...over,
    } as unknown as AppsBridge;
}

async function start(b: AppsBridge, access = { enabled: true, use: true, dm: true, install: true, develop: false, webhook: false }) {
    (window as unknown as { electronAPI: unknown }).electronAPI = { apps: b };
    api.access.mockResolvedValue(access);
    await client.startApps({ token: 't', userId: UUID(7), deviceId: UUID(8) });
}

beforeEach(() => {
    client.__resetAppsForTests();
    for (const f of Object.values(api)) f.mockReset?.();
    api.ack.mockResolvedValue({});
    api.pending.mockResolvedValue({ items: [] });
    api.devices.mockResolvedValue({ root_pub_b64: 'ROOT', devices: [DEV] });
    api.epoch.mockResolvedValue({ epoch: 3, fingerprint_b64: 'FP', inbox_pub_b64: null });
    api.publishInbox.mockResolvedValue({ ok: true, fingerprint_b64: 'FP', inbox_pub_b64: 'PUB' });
    api.invoke.mockResolvedValue({ id: UUID(100) });
});
afterEach(() => { vi.useRealTimers(); });

describe('access', () => {
    it('stays hidden when the server says no, or with no bridge', async () => {
        await start(bridge(), { enabled: true, use: false, dm: false, install: false, develop: false, webhook: false });
        expect(client.appsUsable()).toBe(false);
        client.__resetAppsForTests();
        (window as unknown as { electronAPI: unknown }).electronAPI = {};
        api.access.mockResolvedValue({ enabled: true, use: true });
        await client.startApps({ token: 't', userId: UUID(7), deviceId: UUID(8) });
        expect(client.appsUsable()).toBe(false);
    });
    it('is usable when allowed and the bridge exists', async () => {
        const b = bridge();
        await start(b);
        expect(client.appsUsable()).toBe(true);
        expect(b.setEnabled).toHaveBeenCalledWith(true);
    });
});

describe('invoke', () => {
    it('publishes the inbox key, seals, sends, binds, and marks no response after 3 s', async () => {
        const b = bridge();
        await start(b);
        vi.useFakeTimers();
        const r = await client.invoke({ serverId: UUID(3), channelId: CH, appId: APP, appName: 'Bot', type: Bots.InteractionType.ApplicationCommand, data: { name: 'ping' }, commandId: UUID(4), commandName: 'ping' });
        expect(r).toEqual({ ok: true, id: UUID(100), stripped: 0 });
        expect(api.publishInbox).toHaveBeenCalledWith('t', CH, 3, 'FP', 'PUB');
        expect((b.sealInvocation as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ inbox: { scope: 'channel', epoch: 3 }, own_devices: [], bot_devices: [DEV] });
        const body = api.invoke.mock.calls[0][1];
        expect(body).toMatchObject({ application_id: APP, channel_id: CH, guild_id: UUID(3), type: 2, sealed: [{ x: 1 }] });
        expect(body).not.toHaveProperty('data'); // the command data (options, values) is sealed; only routing ids travel
        expect(body).not.toHaveProperty('plain');
        expect(b.bindInteraction).toHaveBeenCalledWith('p1', UUID(100));
        expect(client.listPending(CH)[0].status).toBe('waiting');
        vi.advanceTimersByTime(Bots.INTERACTION_ACK_MS + 10);
        expect(client.listPending(CH)[0].status).toBe('no_response');
    });

    it('counts an edit of the post as the answer to its button', async () => {
        await start(bridge());
        vi.useFakeTimers();
        await client.invoke({ serverId: UUID(3), channelId: CH, appId: APP, appName: 'Bot', type: Bots.InteractionType.MessageComponent, data: { custom_id: 'roll' }, messageId: UUID(50), componentType: 2 });
        client.handleAppRowEvent('channel:app_message_update', { channel_id: CH, message_id: UUID(50), app_id: APP, interaction_id: UUID(99), sealed_post: {}, created_at: new Date().toISOString(), edited_at: new Date().toISOString() });
        vi.advanceTimersByTime(Bots.INTERACTION_ACK_MS + 10);
        expect(client.listPending(CH).filter(p => p.status === 'no_response')).toEqual([]);
    });

    it('refuses to seal to a published box this device cannot vouch for', async () => {
        const b = bridge({ verifyInboxKey: vi.fn(async () => false) });
        await start(b);
        api.epoch.mockResolvedValue({ epoch: 3, fingerprint_b64: 'FP', inbox_pub_b64: 'OTHER' });
        const r = await client.invoke({ serverId: UUID(3), channelId: CH, appId: APP, appName: 'Bot', type: 2, data: {} });
        expect(r).toEqual({ ok: false, code: 'NO_CHANNEL_KEY' });
        expect(b.sealInvocation).not.toHaveBeenCalled();
    });

    it('in a bot DM (no server) seals with no channel key and sends no server id', async () => {
        const b = bridge();
        await start(b);
        const r = await client.invoke({ serverId: null, channelId: CH, appId: APP, appName: 'Bot', type: Bots.InteractionType.MessageComponent, data: { custom_id: 'go' }, messageId: UUID(50), componentType: 2 });
        expect(r.ok).toBe(true);
        expect(api.epoch).not.toHaveBeenCalled();
        const sealed = (b.sealInvocation as ReturnType<typeof vi.fn>).mock.calls[0][0];
        expect(sealed).not.toHaveProperty('inbox');
        expect(sealed.ctx.guild_id).toBeNull();
        expect(api.invoke.mock.calls[0][1]).not.toHaveProperty('guild_id');
        // The bot's answer arrives as a DM message or an edit of one: the waiting row goes.
        client.settleAnswered(null, UUID(50));
        expect(client.listPending(CH)).toEqual([]);
    });

    it('blocks an app whose root key changed until the member accepts', async () => {
        const b = bridge({ pinRoot: vi.fn(async () => ({ status: 'changed' as const, pinned_root_b64: 'old', fingerprint: 'F1', offered_fingerprint: 'F2' })) });
        await start(b);
        const r = await client.invoke({ serverId: null, channelId: CH, appId: APP, appName: 'Bot', type: 2, data: {} });
        expect(r).toEqual({ ok: false, code: 'ROOT_CHANGED' });
        expect(client.listRootWarnings()[0]).toMatchObject({ appId: APP, pinnedFingerprint: 'F1', offeredFingerprint: 'F2' });
        await client.acceptRootChange(APP);
        expect(b.acceptRootChange).toHaveBeenCalledWith(APP, 'ROOT');
        expect(client.listRootWarnings()).toEqual([]);
    });

    it('discards the reply key when the send fails', async () => {
        const b = bridge();
        await start(b);
        const { AppsApiError } = await import('./appsApi');
        api.invoke.mockRejectedValue(new AppsApiError('RATE_LIMITED', 429));
        const r = await client.invoke({ serverId: null, channelId: CH, appId: APP, appName: 'Bot', type: 2, data: {} });
        expect(r).toEqual({ ok: false, code: 'RATE_LIMITED' });
        expect(b.discardPending).toHaveBeenCalledWith('p1');
    });
});

describe('replies', () => {
    it('shows a private reply and acks it; a replayed seq is ignored', async () => {
        const b = bridge();
        await start(b);
        await client.invoke({ serverId: null, channelId: CH, appId: APP, appName: 'Bot', type: 2, data: {} });
        const item = { interaction_id: UUID(100), application_id: APP, channel_id: CH, kind: 'message', sealed_reply: { e: 1 }, seq: 1 };
        await client.handleReply(item);
        expect(client.listEphemerals(CH)[0].body?.content).toBe('only you');
        expect(client.listPending(CH)).toEqual([]);
        expect(api.ack).toHaveBeenCalledWith('t', UUID(100), 1);
        await client.handleReply(item);
        expect(b.openReply).toHaveBeenCalledTimes(1);
        client.dismissEphemeral(UUID(100));
        expect(client.listEphemerals(CH)).toEqual([]);
    });
    it('opens a modal request', async () => {
        const b = bridge({ openReply: vi.fn(async () => ({ body: { custom_id: 'm', title: 'T', components: [] }, iat: 1 })) });
        await start(b);
        await client.handleReply({ interaction_id: UUID(101), application_id: APP, channel_id: CH, kind: 'modal', sealed_reply: {}, seq: 1 });
        expect(client.currentModal()).toMatchObject({ interactionId: UUID(101), appId: APP, channelId: CH });
    });
});

describe('app rows', () => {
    const raw = { kind: 'app', message_id: UUID(50), channel_id: CH, server_id: UUID(3), created_at: '2026-12-11T10:00:00.000Z', sealed_post: { epoch: 3 }, declared: {}, app: { id: APP, name: 'Bot', avatar: null, verified: false, bot_user_id: UUID(2) }, webhook_id: null, interaction_id: null, invoker_user_id: null, edited_at: null, deleted: false, franking_commitment_b64: null, edit_of: null };
    it('turns a served row into a system-typed list row and opens it in main', async () => {
        const b = bridge();
        await start(b);
        expect(isRawAppRow(raw)).toBe(true);
        const m = appRowMessage(CH, raw)!;
        expect(m).toMatchObject({ id: UUID(50), sender_user_id: null, content: { type: 'system', kind: 'app_row' } });
        expect(isAppRowContent(m.content)).toBe(true);
        await vi.waitFor(() => expect(client.appRow(CH, UUID(50))?.state).toBe('ok'));
        expect(client.appRow(CH, UUID(50))?.body?.content).toBe('posted');
        expect((b.openPost as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ message_id: UUID(50), channel_id: CH, expected_scope: 'channel', min_epoch: 3, bot_devices: [DEV] });
    });
    it('shows nothing when the post fails verification', async () => {
        const b = bridge({ openPost: vi.fn(async () => { throw new Error('[BOTP:BAD_SIGNATURE] no'); }) });
        await start(b);
        appRowMessage(CH, raw);
        await vi.waitFor(() => expect(client.appRow(CH, UUID(50))?.state).toBe('failed'));
        expect(client.appRow(CH, UUID(50))?.body).toBeNull();
        expect(client.appRow(CH, UUID(50))?.error).toBe('BAD_SIGNATURE');
    });
    it('drops rows when apps are off, and deleted rows', async () => {
        expect(appRowMessage(CH, raw)).toBeNull();
        await start(bridge());
        expect(appRowMessage(CH, { ...raw, deleted: true })).toBeNull();
        expect(appRowMessage(UUID(99), raw)).toBeNull();
    });
});

describe('drop box publication (contract 8.2) outside invocations', () => {
    it('registration carries this device\'s box only when bots are on and it derives from the registered key', async () => {
        expect(await client.inboxPubForRegistration(CH, 3, 'FP')).toBeUndefined(); // not started: an old API would refuse the field
        const b = bridge();
        await start(b);
        expect(await client.inboxPubForRegistration(CH, 3, 'FP')).toBe('PUB');
        expect(b.makeInboxKey).toHaveBeenCalledWith(CH, 'channel', 3);
        expect(await client.inboxPubForRegistration(CH, 3, 'OTHER_FP')).toBeUndefined(); // main holds a different key
    });

    it('never throws when main holds no key for that epoch', async () => {
        await start(bridge({ makeInboxKey: vi.fn(async () => { throw new Error('BOTP:CONTEXT_MISMATCH'); }) }));
        expect(await client.inboxPubForRegistration(CH, 3, 'FP')).toBeUndefined();
    });

    it('stays out when bots are off for this account', async () => {
        const b = bridge();
        await start(b, { enabled: true, use: false, dm: false, install: false, develop: false, webhook: false });
        expect(await client.inboxPubForRegistration(CH, 3, 'FP')).toBeUndefined();
        client.warmInbox(CH);
        expect(api.epoch).not.toHaveBeenCalled();
    });

    it('opening a channel backfills a missing box, at most once per channel every 10 minutes', async () => {
        await start(bridge());
        client.warmInbox(CH, 1_000);
        await vi.waitFor(() => expect(api.publishInbox).toHaveBeenCalledWith('t', CH, 3, 'FP', 'PUB'));
        client.warmInbox(CH, 2_000);
        client.warmInbox(CH, 1_000 + 9 * 60_000);
        expect(api.epoch).toHaveBeenCalledTimes(1);
        client.warmInbox(CH, 1_000 + 11 * 60_000);
        await vi.waitFor(() => expect(api.epoch).toHaveBeenCalledTimes(2));
    });

    it('a box another member already published is checked, not overwritten', async () => {
        const b = bridge();
        await start(b);
        api.epoch.mockResolvedValue({ epoch: 3, fingerprint_b64: 'FP', inbox_pub_b64: 'PUB' });
        client.warmInbox(CH, 1_000);
        await vi.waitFor(() => expect(api.epoch).toHaveBeenCalled());
        await new Promise(r => setTimeout(r, 0));
        expect(api.publishInbox).not.toHaveBeenCalled();
    });
});

describe('palette per channel (item 11: command permissions can turn a command off in one channel)', () => {
    const SERVER = UUID(50);
    const CH2 = UUID(51);
    const pal = (name: string) => ({ server_id: SERVER, applications: [{ id: APP, name: 'Bot', avatar: null, verified: false, bot_user_id: UUID(3), commands: [{ id: UUID(60), name, description: 'd', type: 1, options: [] }] }] });
    it('asks with the channel id, caches per channel, and an invalidation clears every channel of the server', async () => {
        await start(bridge());
        api.palette.mockImplementation(async (_t: string, _s: string, ch?: string) => pal(ch === CH ? 'here' : 'there'));
        await client.loadPalette(SERVER, false, CH);
        await client.loadPalette(SERVER, false, CH2);
        expect(api.palette).toHaveBeenCalledWith('t', SERVER, CH);
        expect(api.palette).toHaveBeenCalledWith('t', SERVER, CH2);
        expect(client.cachedPalette(SERVER, CH)?.[0].commands[0].name).toBe('here');
        expect(client.cachedPalette(SERVER, CH2)?.[0].commands[0].name).toBe('there');
        await client.loadPalette(SERVER, false, CH); // cached: no new request
        expect(api.palette).toHaveBeenCalledTimes(2);
        client.invalidatePalette(SERVER);
        expect(client.cachedPalette(SERVER, CH)).toBeNull();
        expect(client.cachedPalette(SERVER, CH2)).toBeNull();
    });
});
