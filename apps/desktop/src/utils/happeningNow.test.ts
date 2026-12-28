import { describe, it, expect } from 'vitest';
import { buildHappeningNow, happeningNowAction, isCallFull } from './happeningNow';
import type { ChannelInfo, HuddleCallInfo } from '../hooks/useServers';
import { Permissions } from '@cipherline/shared';

const ch = (id: string, server: string, kind: ChannelInfo['kind'], extra: Partial<ChannelInfo> = {}): ChannelInfo => ({
    channel_id: id, server_id: server, kind, name: id.toUpperCase(), topic: null, icon_emoji: null, icon_name: null,
    position: 0, parent_category_id: null, active_call_session_id: null, member_limit: null, max_calls: null, ...extra,
} as ChannelInfo);
const call = (id: string, huddle: string, participants: string[], name = ''): HuddleCallInfo => ({
    call_id: id, huddle_id: huddle, name, spawner_user_id: participants[0] ?? 'x', spawned_at: '2026-12-12T10:00:00Z', participants,
});
const servers = [{ server_id: 's1', name: 'Night Owls' }, { server_id: 's2', name: 'Game Night' }];
const noConnect = String(Permissions.VIEW_CHANNEL);

describe('buildHappeningNow', () => {
    const channels = [ch('h1', 's1', 'huddle'), ch('h2', 's2', 'huddle', { member_limit: 2 }), ch('v1', 's1', 'voice'), ch('t1', 's1', 'text')];

    it('lists live calls of every server, with the server name', () => {
        const rows = buildHappeningNow({
            voiceParticipants: { v1: ['a'] },
            huddleCalls: { h1: [call('c1', 'h1', ['a', 'b'], 'Late night chat')], h2: [call('c2', 'h2', ['c'])] },
            channels, servers, session: null,
        });
        expect(rows.map(r => [r.key, r.name, r.serverName, r.participantIds.length])).toEqual([
            ['voice-v1', 'V1', 'Night Owls', 1],
            ['huddle-c1', 'Late night chat', 'Night Owls', 2],
            ['huddle-c2', 'H2', 'Game Night', 1],
        ]);
    });

    it('a call carries the title of its card, and the stored name for joining it', () => {
        const calls = { h1: [call('c1', 'h1', ['a', 'b'], "Ana's Call")], h2: [call('c2', 'h2', ['c'], 'Quiet')] };
        const asked: string[] = [];
        const rows = buildHappeningNow({
            voiceParticipants: { v1: ['a'] }, huddleCalls: calls, channels, servers, session: null,
            callTitle: (c, stored, ids) => { asked.push(`${(c as ChannelInfo).channel_id}:${ids.join()}`); return stored === 'Quiet' ? stored : 'Elden Ring'; },
        });
        expect(rows.map(r => [r.key, r.name, r.storedName])).toEqual([['voice-v1', 'V1', 'V1'], ['huddle-c1', 'Elden Ring', "Ana's Call"], ['huddle-c2', 'Quiet', 'Quiet']]);
        expect(asked).toEqual(['h1:a,b', 'h2:c']);
    });

    it('with serverId, lists only that server\'s calls (owner 2026-12-13)', () => {
        const input = {
            voiceParticipants: { v1: ['a'] },
            huddleCalls: { h1: [call('c1', 'h1', ['a', 'b'])], h2: [call('c2', 'h2', ['c'])] },
            channels, servers, session: null,
        };
        expect(buildHappeningNow({ ...input, serverId: 's1' }).map(r => r.key)).toEqual(['voice-v1', 'huddle-c1']);
        expect(buildHappeningNow({ ...input, serverId: 's2' }).map(r => r.key)).toEqual(['huddle-c2']);
        expect(buildHappeningNow({ ...input, serverId: 's9' })).toEqual([]);
    });

    it('drops empty calls and calls it cannot attribute (fail closed)', () => {
        const rows = buildHappeningNow({
            voiceParticipants: { v1: [], gone: ['a'] },
            huddleCalls: { h1: [call('c1', 'h1', [])], unknown: [call('c9', 'unknown', ['a'])] },
            channels, servers, session: null,
        });
        expect(rows).toEqual([]);
    });

    it('never lists a text channel as a voice call', () => {
        expect(buildHappeningNow({ voiceParticipants: { t1: ['a'] }, huddleCalls: {}, channels, servers, session: null })).toEqual([]);
    });

    it('Return on your own call, matched by CALL id (a sibling call stays Join)', () => {
        const rows = buildHappeningNow({
            voiceParticipants: {},
            huddleCalls: { h1: [call('c1', 'h1', ['me']), call('c3', 'h1', ['b'])] },
            channels, servers, session: { voiceChannelId: null, huddleCallId: 'c1' },
        });
        expect(rows.map(r => [r.key, r.action])).toEqual([['huddle-c1', 'return'], ['huddle-c3', 'join']]);
    });

    it('Full when the call reached the channel member limit', () => {
        const rows = buildHappeningNow({
            voiceParticipants: {}, huddleCalls: { h2: [call('c2', 'h2', ['a', 'b'])] }, channels, servers, session: null,
        });
        expect(rows[0].action).toBe('full');
    });

    it('no button where the viewer may see but not CONNECT', () => {
        const rows = buildHappeningNow({
            voiceParticipants: {}, huddleCalls: { h1: [call('c1', 'h1', ['a'])] },
            channels: [ch('h1', 's1', 'huddle', { my_permissions: noConnect })], servers, session: null,
        });
        expect(rows[0].action).toBe('none');
    });
});

describe('isCallFull / happeningNowAction', () => {
    it('unlimited channels are never full', () => {
        expect(isCallFull({ member_limit: null }, 99)).toBe(false);
        expect(isCallFull({ member_limit: 0 }, 99)).toBe(false);
        expect(isCallFull({ member_limit: 3 }, 2)).toBe(false);
        expect(isCallFull({ member_limit: 3 }, 3)).toBe(true);
    });
    it('your own call is Return even when full or not joinable', () => {
        expect(happeningNowAction(true, true, false)).toBe('return');
        expect(happeningNowAction(false, true, true)).toBe('full');
        expect(happeningNowAction(false, false, true)).toBe('join');
        expect(happeningNowAction(false, false, false)).toBe('none');
    });
});
