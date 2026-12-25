// @vitest-environment jsdom
/** Contract §25: app marks are kept apart from the chat's counts and added where badges are drawn. */
import { describe, expect, it } from 'vitest';
import { createAppMarks, withAppMarks, type AppMark } from '../marks/store';
import { channelBadgeKind } from '../../components/server/offscreenUnread';
import { serverRailBadgeStates, trayBadgeCount } from '../../utils/unreadBadges';

const mark = (channel_id: string, news: number, direct: number, latest_at = '2026-12-24T10:00:00.000Z'): AppMark =>
    ({ server_id: 's1', channel_id, install_id: `i-${channel_id}`, news, direct, latest_at });
const all = () => true;

describe('the marks store', () => {
    it('takes the server\'s answer whole, and counts live pushes once', () => {
        const m = createAppMarks();
        m.load([mark('a', 1, 0), mark('b', 0, 2)]);
        const p = { server_id: 's1', channel_id: 'a', install_id: 'i-a', news_id: 'n1', at: '2026-12-24T10:01:00.000Z' };
        m.add(p); m.add(p);
        expect(m.get().a.news).toBe(2);
        m.load([mark('a', 3, 0)]);
        expect(Object.keys(m.get())).toEqual(['a']);
    });
    it('an answer that was already on its way does not light a row again after it was read', () => {
        const m = createAppMarks();
        m.load([mark('a', 1, 0)]);
        m.clear(['a']);
        m.load([mark('a', 1, 0)]);
        expect(m.get()).toEqual({});
        m.load([mark('a', 1, 0, '2026-12-24T11:00:00.000Z')]);
        expect(m.get().a.news).toBe(1);
    });
    it('a read on another device clears up to its own time', () => {
        const m = createAppMarks();
        m.load([mark('a', 1, 0)]);
        m.clear(['a'], '2026-12-24T12:00:00.000Z');
        m.add({ server_id: 's1', channel_id: 'a', install_id: 'i-a', news_id: 'late', at: '2026-12-24T11:59:00.000Z' });
        expect(m.get()).toEqual({});
        m.readElsewhere('a');
        expect(m.readElsewhereWithin('a', 1000)).toBe(true);
        expect(m.readElsewhereWithin('b', 1000)).toBe(false);
    });
});

describe('the counts every badge reads', () => {
    it('adds news to the channel\'s own count and aimed notices like mentions; one post that names me is one', () => {
        const chat = { t: 2 };
        const got = withAppMarks(chat, {}, { a: mark('a', 1, 0), b: mark('b', 1, 1), c: mark('c', 0, 3) }, all);
        expect(got.unread).toEqual({ t: 2, a: 1, b: 1, c: 3 });
        expect(got.mentions).toEqual({ b: 1, c: 3 });
        expect(chat).toEqual({ t: 2 });
    });
    it('leaves out channels the list does not have, and returns the same maps when there is nothing', () => {
        const u = {}, m = {};
        const got = withAppMarks(u, m, { gone: mark('gone', 5, 5) }, () => false);
        expect(got.unread).toBe(u);
        expect(got.mentions).toBe(m);
    });
    it('follows the channel rules everywhere: row, server tile and tray', () => {
        const { unread, mentions } = withAppMarks({}, {}, { a: mark('a', 2, 0), b: mark('b', 0, 1) }, all);
        const kind = (id: string, extra = {}) => channelBadgeKind({ unread: unread[id] ?? 0, mentions: mentions[id] ?? 0, serverNotifMode: 'all', channelMuted: false, active: false, ...extra });
        expect(kind('a')).toBe('unread');
        expect(kind('a', { serverNotifMode: 'mentions' })).toBe('quiet');
        expect(kind('a', { channelMuted: true })).toBeNull();
        expect(kind('b', { channelMuted: true })).toBe('mention');
        expect(serverRailBadgeStates(unread, mentions, () => 's1', () => 'all').s1).toEqual({ count: 1, tone: 'alert' });
        expect(trayBadgeCount({ unreadCounts: {}, mentionCounts: {}, channelUnreadCounts: unread, channelMentionCounts: mentions, conversationMode: () => 'all', channelMode: () => 'all', showBadgeCount: true, onlyMentions: false, includesMuted: false })).toBe(3);
    });
});
