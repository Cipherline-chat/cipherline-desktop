/** A bot DM drawn as an ordinary DM: which messages are plain text, which side they sit on, and when it can be written to. */
import { describe, expect, it, vi } from 'vitest';
vi.mock('./appsApi', () => ({ AppsApiError: class extends Error {}, appsApi: {} }));
vi.mock('../secureLocalStore', () => ({ secureLocalStore: { getItem: () => null, setItem: () => undefined } }));

import type { AppDmThread } from './appDms';
import { botChatMessages, botChatOf } from './appDmChat';

const me = { userId: 'me', deviceId: 'dev' };
const thread = (over: Partial<AppDmThread> = {}): AppDmThread => ({
    appId: 'app', dmId: 'dm', name: 'Party Bot', verified: true, botUserId: 'bot', loading: false, error: null, blocked: false, unread: 0,
    messages: [
        { id: '1', mine: false, at: '2026-12-27T10:00:00Z', state: 'ok', raw: { content: 'hello' } },
        { id: '2', mine: true, at: '2026-12-27T10:01:00Z', state: 'ok', text: 'hi' },
        { id: '3', mine: true, at: '2026-12-27T10:02:00Z', state: 'failed', text: 'lost', error: 'OFFLINE' },
    ],
    ...over,
});

describe('bot DM as a normal DM', () => {
    it('is a chat of type dm, writable only when open and not blocked', () => {
        expect(botChatOf(thread())).toMatchObject({ id: 'dm', type: 'dm', title: 'Party Bot', other_user_id: 'bot', botApp: { ready: true } });
        expect(botChatOf(thread({ blocked: true }))?.botApp.ready).toBe(false);
        expect(botChatOf(thread({ error: 'CANNOT_DM' }))?.botApp.ready).toBe(false);
        expect(botChatOf(thread({ dmId: null }))).toBeNull();
    });

    it('shows words as text messages on the right side, and anything unsent as app_dm', () => {
        const [bot, mine, failed] = botChatMessages(thread(), me);
        expect(bot).toMatchObject({ sender_user_id: 'bot', content: { type: 'text', text: 'hello' } });
        expect(mine).toMatchObject({ sender_user_id: 'me', sender_device_id: 'dev', content: { type: 'text', text: 'hi' } });
        expect(failed.content).toMatchObject({ type: 'app_dm', state: 'failed', error: 'OFFLINE' });
    });
});
