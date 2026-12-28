// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./appsClient', () => ({ appsUsable: () => true, appsAccess: () => null, appsSession: () => null, botDevices: vi.fn(), bridge: () => null, subscribeApps: () => () => {} }));

import { parseFriendsPayload } from '../friendsSync';
import { OPEN_APP_DM_EVENT } from './appDms';
import { botOf, messageIfBot, __resetBotPeopleForTests } from './botPeople';

const BOT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const APP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const payload = {
    accepted: [{ user_id: 'u1', username: 'sam' }, { user_id: BOT, username: 'helper', bot: { application_id: APP, name: 'Helper' } }],
};

afterEach(() => __resetBotPeopleForTests());

describe('bot friends', () => {
    it('are kept apart from the people, also after a cached list is read again', () => {
        const once = parseFriendsPayload(payload)!;
        expect(once.accepted.map((f) => f.user_id)).toEqual(['u1']);
        expect(once.bots?.map((f) => f.user_id)).toEqual([BOT]);
        const again = parseFriendsPayload(JSON.parse(JSON.stringify(once)))!;
        expect(again.accepted).toHaveLength(1);
        expect(again.bots).toHaveLength(1);
    });

    it('Message opens the bot DM for a bot and leaves a person to their own chat', () => {
        parseFriendsPayload(payload);
        const opened = vi.fn();
        window.addEventListener(OPEN_APP_DM_EVENT, opened);
        expect(messageIfBot('u1')).toBe(false);
        expect(messageIfBot(BOT)).toBe(true);
        expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ appId: APP, name: 'Helper' });
        expect(botOf(BOT)?.appId).toBe(APP);
        window.removeEventListener(OPEN_APP_DM_EVENT, opened);
    });
});
