import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./appsApi', () => {
    class AppsApiError extends Error {
        code: string;
        status: number | null;
        constructor(code: string, status: number | null) { super(code); this.code = code; this.status = status; }
    }
    return {
        AppsApiError,
        appsApi: { access: vi.fn(), devices: vi.fn(), epoch: vi.fn(), ack: vi.fn(), pending: vi.fn(), reactionHandOff: vi.fn(), webhookKey: vi.fn() },
    };
});

import { appsApi } from './appsApi';
import * as client from './appsClient';
import { appRowMessage } from './appRowMessages';
import {
    __resetBotReactionsForTests,
    applyBotReaction,
    botReactionsFor,
    botReactorName,
    mergeBotReactions,
    parseReactionBody,
    validBotEmoji,
} from './botReactions';

/** Bot reactions on the desktop (contract 9.5.b): drawing a bot's reactions, and handing members' reactions to a bot. */
const api = appsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const APP = UUID(1);
const CH = UUID(2);
const BOT = UUID(4);
const TARGET = UUID(60);
const DEV = { device_id: UUID(9), identity_pub_b64: 'i', prekey_pub_b64: 'p', prekey_sig_b64: 's', cert_b64: 'c', cert_created_at: 1 };
const SERVER_EMOJI = `<:party:${UUID(77)}>`;

function bridge(openBody: Record<string, unknown> = { content: 'posted' }) {
    const b = {
        setEnabled: vi.fn(async () => true),
        isEnabled: vi.fn(async () => true),
        pinRoot: vi.fn(async () => ({ status: 'same', pinned_root_b64: 'r', fingerprint: 'f', offered_fingerprint: 'f' })),
        noteAppDevices: vi.fn(async () => undefined),
        sealInvocation: vi.fn(async () => ({ sealed: [{ to: 'bot' }], skipped: [], self_fanout: [], self_skipped: [], stripped: 0, pending_id: 'p1' })),
        discardPending: vi.fn(async () => undefined),
        bindInteraction: vi.fn(async () => undefined),
        makeInboxKey: vi.fn(),
        verifyInboxKey: vi.fn(async () => true),
        openPost: vi.fn(async () => ({ body: openBody, franking: 'absent', signer: { kind: 'app', id: APP }, iat: 5, reconciled: { notify_user_ids: [], notify_role_ids: [], mentions_everyone: false, render_card_style: false, suppress_notifications: false, mismatches: [] } })),
    };
    return b;
}
async function start(b: ReturnType<typeof bridge>) {
    (window as unknown as { electronAPI: unknown }).electronAPI = { apps: b };
    api.access.mockResolvedValue({ enabled: true, use: true, dm: true, install: true, develop: false, webhook: false });
    await client.startApps({ token: 't', userId: UUID(7), deviceId: UUID(8) });
}
const row = (id: number, over: Record<string, unknown> = {}) => ({
    kind: 'app', message_id: UUID(id), channel_id: CH, server_id: UUID(3), created_at: `2026-12-11T10:00:${String(id % 60).padStart(2, '0')}.000Z`,
    sealed_post: { epoch: 3 }, declared: {}, app: { id: APP, name: 'Pollster', avatar: null, verified: false, bot_user_id: BOT },
    webhook_id: null, interaction_id: null, invoker_user_id: null, edited_at: null, deleted: false, franking_commitment_b64: null, edit_of: null, ...over,
});

beforeEach(() => {
    client.__resetAppsForTests();
    __resetBotReactionsForTests();
    for (const f of Object.values(api)) f.mockReset?.();
    api.ack.mockResolvedValue({});
    api.pending.mockResolvedValue({ items: [] });
    api.devices.mockResolvedValue({ root_pub_b64: 'ROOT', devices: [DEV] });
    api.reactionHandOff.mockResolvedValue({ delivered: true });
});

describe('parsing a bot\'s reaction marker', () => {
    it('accepts Unicode and server emojis; refuses personal emojis, text and bad ids', () => {
        for (const e of ['👍', '❤️', '👨‍👩‍👧', '🇺🇸', SERVER_EMOJI]) expect(validBotEmoji(e)).toBe(true);
        for (const e of [`<:mine:p_${'a'.repeat(32)}>`, 'hello', '', ' 👍', '<:x:1>', 42]) expect(validBotEmoji(e)).toBe(false);
        expect(parseReactionBody({ cl_reaction: { message_id: TARGET.toUpperCase(), emoji: '👍', action: 'add' } })).toEqual({ message_id: TARGET, emoji: '👍', action: 'add' });
        expect(parseReactionBody({ cl_reaction: { message_id: 'nope', emoji: '👍', action: 'add' } })).toBeNull();
        expect(parseReactionBody({ cl_reaction: { message_id: TARGET, emoji: '👍', action: 'toggle' } })).toBeNull();
        expect(parseReactionBody({ content: 'hi' })).toBeNull();
    });
});

describe('the store: latest marker wins per (message, emoji, bot)', () => {
    it('add then remove, in either arrival order, ends removed', () => {
        const m = { message_id: TARGET, emoji: '👍' } as const;
        applyBotReaction(CH, BOT, 'Pollster', { ...m, action: 'remove' }, 2000, 'b');
        applyBotReaction(CH, BOT, 'Pollster', { ...m, action: 'add' }, 1000, 'a'); // older: ignored
        expect(botReactionsFor(CH, TARGET)).toEqual({});
        applyBotReaction(CH, BOT, 'Pollster', { ...m, action: 'add' }, 3000, 'c');
        expect(botReactionsFor(CH, TARGET)).toEqual({ '👍': [BOT] });
        expect(botReactorName(BOT)).toBe('Pollster');
    });

    it('keeps its identity until the message changes (memoised rows), and is per channel', () => {
        applyBotReaction(CH, BOT, 'Pollster', { message_id: TARGET, emoji: '👍', action: 'add' }, 1, 'a');
        const first = botReactionsFor(CH, TARGET);
        expect(botReactionsFor(CH, TARGET)).toBe(first);
        applyBotReaction(CH, BOT, 'Pollster', { message_id: UUID(61), emoji: '👍', action: 'add' }, 2, 'b');
        expect(botReactionsFor(CH, TARGET)).toBe(first);
        expect(botReactionsFor(UUID(99), TARGET)).toEqual({});
    });

    it('merges over member reactions without duplicating, and returns the base itself when there is nothing', () => {
        const base = { '👍': [UUID(7)] };
        expect(mergeBotReactions(base, {})).toBe(base);
        expect(mergeBotReactions(base, { '👍': [BOT], '🎉': [BOT] })).toEqual({ '👍': [UUID(7), BOT], '🎉': [BOT] });
        expect(mergeBotReactions({ '👍': [BOT] }, { '👍': [BOT] })).toEqual({ '👍': [BOT] });
        expect(mergeBotReactions(undefined, { '👍': [BOT] })).toEqual({ '👍': [BOT] });
    });
});

describe('a bot\'s reaction row in the channel', () => {
    it('history: opened in main, folded onto its target, and never drawn as a row', async () => {
        const b = bridge({ cl_reaction: { message_id: TARGET, emoji: SERVER_EMOJI, action: 'add' } });
        await start(b);
        appRowMessage(CH, row(50));
        await vi.waitFor(() => expect(client.appRow(CH, UUID(50))?.reaction).toBe(true));
        expect(client.appRow(CH, UUID(50))?.body).toBeNull();
        expect(botReactionsFor(CH, TARGET)).toEqual({ [SERVER_EMOJI]: [BOT] });
    });

    it('live: the WS copy (action_type reaction) is opened but never inserted in the message list', async () => {
        const b = bridge({ cl_reaction: { message_id: TARGET, emoji: '👍', action: 'add' } });
        await start(b);
        const listed: string[] = [];
        const off = client.onLiveAppRow((_c, r) => listed.push((r as { message_id: string }).message_id));
        client.handleAppRowEvent('channel:app_message', { ...row(51), action_type: 'reaction' });
        client.handleAppRowEvent('channel:app_message', row(52, { app: { id: APP, name: 'Pollster', avatar: null, verified: false, bot_user_id: BOT } }));
        off();
        await vi.waitFor(() => expect(botReactionsFor(CH, TARGET)).toEqual({ '👍': [BOT] }));
        expect(listed).toEqual([UUID(52)]);
    });

    it('a webhook cannot react: a marker from a webhook row is hidden and ignored', async () => {
        const b = bridge({ cl_reaction: { message_id: TARGET, emoji: '👍', action: 'add' } });
        await start(b);
        api.webhookKey.mockResolvedValue({ signing_pub_b64: 'W' });
        appRowMessage(CH, row(53, { app: null, webhook_id: UUID(30), webhook: { id: UUID(30), name: 'Feed', avatar: null, cl_kind: 'sealed' } }));
        await vi.waitFor(() => expect(client.appRow(CH, UUID(53))?.reaction).toBe(true));
        expect(botReactionsFor(CH, TARGET)).toEqual({});
    });
});

describe('handing a member\'s reaction to the bot', () => {
    it('seals {type:reaction} to the bot\'s devices in the message context, drops the reply key, and posts it', async () => {
        const b = bridge();
        await start(b);
        appRowMessage(CH, row(54));
        await vi.waitFor(() => expect(client.appRow(CH, UUID(54))?.state).toBe('ok'));
        await expect(client.handOffReaction({ channelId: CH, serverId: UUID(3), messageId: UUID(54), emoji: '🔥', action: 'add' })).resolves.toBe(true);
        const req = (b.sealInvocation.mock.calls[0] as unknown as [Record<string, any>])[0];
        expect(req.plain).toEqual({ type: 'reaction', data: { message_id: UUID(54), emoji: '🔥', action: 'add' } });
        expect(req.ctx).toEqual({ application_id: APP, guild_id: UUID(3), channel_id: CH, kind: 'message', message_id: UUID(54) });
        expect(req.inbox).toBeUndefined(); // no channel key goes to the bot for a reaction
        expect(b.discardPending).toHaveBeenCalledWith('p1');
        expect(api.reactionHandOff).toHaveBeenCalledWith('t', { channel_id: CH, message_id: UUID(54), action: 'add', sealed: [{ to: 'bot' }] });
    });

    it('never hands a reaction on anything but a bot\'s own drawn post', async () => {
        const b = bridge();
        await start(b);
        // A member's message (not an app row at all).
        expect(await client.handOffReaction({ channelId: CH, serverId: UUID(3), messageId: UUID(70), emoji: '👍', action: 'add' })).toBe(false);
        // A webhook post.
        api.webhookKey.mockResolvedValue({ signing_pub_b64: 'W' });
        appRowMessage(CH, row(55, { app: null, webhook_id: UUID(30), webhook: { id: UUID(30), name: 'Feed', avatar: null, cl_kind: 'sealed' } }));
        await vi.waitFor(() => expect(client.appRow(CH, UUID(55))?.state).toBe('ok'));
        expect(await client.handOffReaction({ channelId: CH, serverId: UUID(3), messageId: UUID(55), emoji: '👍', action: 'add' })).toBe(false);
        expect(b.sealInvocation).not.toHaveBeenCalled();
        expect(api.reactionHandOff).not.toHaveBeenCalled();
    });

    it('a personal emoji is not handed (it belongs to the member)', async () => {
        const b = bridge();
        await start(b);
        appRowMessage(CH, row(56));
        await vi.waitFor(() => expect(client.appRow(CH, UUID(56))?.state).toBe('ok'));
        expect(await client.handOffReaction({ channelId: CH, serverId: UUID(3), messageId: UUID(56), emoji: `<:mine:p_${'a'.repeat(32)}>`, action: 'add' })).toBe(false);
        expect(api.reactionHandOff).not.toHaveBeenCalled();
    });

    it('a failed hand-off never throws (the reaction itself already landed)', async () => {
        const b = bridge();
        await start(b);
        appRowMessage(CH, row(57));
        await vi.waitFor(() => expect(client.appRow(CH, UUID(57))?.state).toBe('ok'));
        api.reactionHandOff.mockRejectedValueOnce(new Error('down'));
        await expect(client.handOffReaction({ channelId: CH, serverId: UUID(3), messageId: UUID(57), emoji: '👍', action: 'remove' })).resolves.toBe(false);
    });
});
