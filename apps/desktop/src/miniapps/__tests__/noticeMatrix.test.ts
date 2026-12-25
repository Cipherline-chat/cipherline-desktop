// @vitest-environment jsdom
/**
 * Contract §25.6/§25.7, every combination: where I am × addressed to me or not × muted. The sound and pop-up follow the
 * message rules (resolveNotification) and the channel list's mark the channel rules (channelBadgeKind).
 */
import { describe, expect, it } from 'vitest';
import { appInFront, setLooking, verdict, type ScreenState } from '../notify/looking';
import { withAppMarks } from '../marks/store';
import { channelBadgeKind } from '../../components/server/offscreenUnread';
import { resolveNotification } from '../../utils/notificationDecision';

const APP = 'i1', CH = 'c1';
const on = (stage: boolean): ScreenState => ({
    stage: stage ? { installId: APP, serverId: 's1' } : null,
    views: { [APP]: { sessionId: APP, hiddenSince: null, stopped: null } },
});
const WHERE = {
    'the form in front of me': { s: on(true), focused: true, places: ['answers:f1'] },
    'the app open on another form': { s: on(true), focused: true, places: ['answers:f2'] },
    'another channel': { s: on(false), focused: true, places: ['answers:f1'] },
    'the window in the background': { s: on(true), focused: false, places: ['answers:f1'] },
} as const;

/** What a member who chose `level` for the app gets when an answer (`direct: false`) or a decision (`true`) arrives. */
function arrive(where: keyof typeof WHERE, direct: boolean, muted: boolean, level: 'all' | 'direct' | 'none') {
    const w = WHERE[where];
    setLooking(APP, APP, w.places);
    const view = appInFront(w.s, APP, w.focused);
    // The server sends the notice only to those whose choice covers it.
    const delivered = level === 'all' || (level === 'direct' && direct);
    const is = verdict(APP, view, { about: 'answers:f1' });
    const sound = delivered && is === 'tell' && resolveNotification({
        text: 'New answer', directMention: direct, keywords: [], mode: muted ? 'none' : 'all', windowFocused: w.focused,
        isActiveConversation: false, suppressWhenActiveConv: true, dndActive: false, dndLetMentionsThrough: true,
    }).playsSound;
    // Unread: news for an answer, a direct notice for a decision. An app in front is read at once.
    const marks = { [CH]: { server_id: 's1', channel_id: CH, install_id: APP, news: direct ? 0 : 1, direct: direct && delivered ? 1 : 0, latest_at: '2026-12-24T00:00:00Z' } };
    const { unread, mentions } = withAppMarks({}, {}, marks, () => !view);
    const mark = channelBadgeKind({ unread: unread[CH] ?? 0, mentions: mentions[CH] ?? 0, serverNotifMode: 'all', channelMuted: muted, active: false });
    return { sound, mark };
}

const none = { sound: false, mark: null };
describe('an answer in a form I made (nobody addressed)', () => {
    it.each([
        ['the form in front of me', false, 'direct', none],
        ['the form in front of me', false, 'all', none],
        ['the app open on another form', false, 'direct', none], // the app's own list marks the form
        ['another channel', false, 'direct', { sound: false, mark: 'unread' }],
        ['another channel', false, 'all', { sound: true, mark: 'unread' }],
        ['another channel', false, 'none', { sound: false, mark: 'unread' }],
        ['another channel', true, 'all', none],
        ['the window in the background', false, 'direct', { sound: false, mark: 'unread' }],
        ['the window in the background', false, 'all', { sound: true, mark: 'unread' }],
        ['the window in the background', true, 'all', none],
    ] as const)('%s, muted %s, level %s', (where, muted, level, want) => {
        expect(arrive(where, false, muted, level)).toEqual(want);
    });
});
describe('a decision on my answer (addressed to me)', () => {
    it.each([
        ['the form in front of me', false, none],
        ['another channel', false, { sound: true, mark: 'mention' }],
        ['the window in the background', false, { sound: true, mark: 'mention' }],
        ['another channel', true, { sound: false, mark: 'mention' }],
        ['the window in the background', true, { sound: false, mark: 'mention' }],
    ] as const)('%s, muted %s', (where, muted, want) => {
        const got = arrive(where, true, muted, 'direct');
        // A muted channel is as quiet or loud for this as a mention in a muted text channel.
        const text = resolveNotification({
            text: 'x', directMention: true, keywords: [], mode: muted ? 'none' : 'all', windowFocused: false,
            isActiveConversation: false, suppressWhenActiveConv: true, dndActive: false, dndLetMentionsThrough: true,
        }).playsSound;
        expect(got).toEqual(muted ? { sound: text, mark: want.mark } : want);
    });
});
