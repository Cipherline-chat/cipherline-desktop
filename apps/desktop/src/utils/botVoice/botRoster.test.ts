import { describe, expect, it, vi } from 'vitest';
import { applyBotVoiceEvent } from './botRoster';
import { requestDisconnect } from '../callMemberDisconnect';

const call = { call_id: 'c1', huddle_id: 'h', name: 'Call', spawner_user_id: 'a', spawned_at: '', participants: ['a'] };
const ev = (action: string, extra: Record<string, unknown> = {}) => ({ action, huddle_id: 'h', call_id: 'c1', bot_user_id: 'BOT', ...extra });

describe('applyBotVoiceEvent', () => {
    it('lists a bot apart from the people, once, and takes it off again', () => {
        const joined = applyBotVoiceEvent({ h: [call] }, ev('join'));
        expect(joined.h[0]).toMatchObject({ participants: ['a'], bots: ['bot'] });
        expect(applyBotVoiceEvent(joined, ev('join'))).toBe(joined);
        expect(applyBotVoiceEvent(joined, ev('leave')).h[0].bots).toEqual([]);
    });
    it('ignores key traffic, unknown calls and malformed events', () => {
        const calls = { h: [call] };
        for (const data of [ev('key_request'), ev('join', { call_id: 'other' }), ev('join', { huddle_id: 'x' }), ev('leave'), null]) {
            expect(applyBotVoiceEvent(calls, data)).toBe(calls);
        }
    });
});

describe('disconnecting a bot', () => {
    it('goes to the bot route as a remove', async () => {
        const post = vi.fn(async () => undefined);
        await requestDisconnect(post, 'https://api', 't', { kind: 'bot', callId: 'c1' }, 'b1');
        expect(post).toHaveBeenCalledWith('https://api/huddles/calls/c1/bots/b1/moderate', { action: 'remove' }, expect.anything());
    });
});
