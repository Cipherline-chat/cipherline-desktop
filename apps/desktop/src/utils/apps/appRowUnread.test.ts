import { describe, expect, it, vi } from 'vitest';
import { decideAppRowUnread } from './appRowMessages';
vi.mock('./appsApi', () => ({}));
vi.mock('./appsClient', () => ({ appsClient: {} }));

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const base = { userId: ME, windowFocused: false, isActiveConversation: false };

describe('decideAppRowUnread (bot posts count like member posts)', () => {
    it('a plain bot post counts unread but not as a mention in "all" mode', () => {
        const r = decideAppRowUnread({ ...base, declared: {}, mode: 'all' });
        expect(r).toMatchObject({ countsUnread: true, countsMention: false });
    });
    it('a bot post naming me counts as a mention', () => {
        const r = decideAppRowUnread({ ...base, declared: { mention_user_ids: [ME.toUpperCase()] }, mode: 'mentions' });
        expect(r.countsMention).toBe(true);
    });
    it('@everyone from a bot counts as a mention', () => {
        expect(decideAppRowUnread({ ...base, declared: { mentions_everyone: true }, mode: 'mentions' }).countsMention).toBe(true);
    });
    it('a suppressed post never counts as a mention', () => {
        const r = decideAppRowUnread({ ...base, declared: { mentions_everyone: true, mention_user_ids: [ME], suppress_notifications: true }, mode: 'all' });
        expect(r.countsMention).toBe(false);
    });
    it('"nothing" mode: a plain bot post adds no unread, a direct mention still badges (same as a member post)', () => {
        expect(decideAppRowUnread({ ...base, declared: {}, mode: 'none' }).countsUnread).toBe(false);
        expect(decideAppRowUnread({ ...base, declared: { mention_user_ids: [ME] }, mode: 'none' }).countsMention).toBe(true);
    });
    it('the open, focused channel does not count unread', () => {
        const r = decideAppRowUnread({ declared: {}, userId: ME, mode: 'all', windowFocused: true, isActiveConversation: true });
        expect(r.countsUnread).toBe(false);
    });
    it('junk in mention_user_ids is ignored', () => {
        const r = decideAppRowUnread({ ...base, declared: { mention_user_ids: [42, null, ME] as unknown as string[] }, mode: 'mentions' });
        expect(r.countsMention).toBe(true);
    });
});

describe('a bot post rings like a member\'s (owner, 2026-12-27)', () => {
    const away = { userId: ME, mode: 'all' as const, windowFocused: false, isActiveConversation: false };
    const ping = { ...away, declared: { mention_user_ids: [ME] } };
    it('sounds and pops up for a ping, and for any post at "All messages"', () => {
        expect(decideAppRowUnread(ping)).toMatchObject({ playsSound: true, showsToast: true, countsMention: true });
        expect(decideAppRowUnread({ ...away, declared: {} })).toMatchObject({ playsSound: true, showsToast: true });
        expect(decideAppRowUnread({ ...away, declared: {}, mode: 'mentions' }).playsSound).toBe(false);
    });
    it('a silent post makes no noise', () => {
        expect(decideAppRowUnread({ ...ping, declared: { mention_user_ids: [ME], suppress_notifications: true } }))
            .toMatchObject({ playsSound: false, showsToast: false, countsMention: false });
    });
    it('rings for a role you hold, not for another', () => {
        const declared = { mention_role_ids: ['r1'] };
        const base2 = { ...away, declared, mode: 'mentions' as const };
        expect(decideAppRowUnread({ ...base2, myRoleIds: new Set(['r1']) }).playsSound).toBe(true);
        expect(decideAppRowUnread({ ...base2, myRoleIds: new Set(['r2']) }).playsSound).toBe(false);
    });
    it('matches your keywords', () => {
        expect(decideAppRowUnread({ ...away, declared: {}, mode: 'mentions', text: 'the raid starts', keywords: ['raid'] }))
            .toMatchObject({ playsSound: true, countsMention: true });
    });
    it('follows Do Not Disturb, and in a muted channel only your own name counts', () => {
        expect(decideAppRowUnread({ ...ping, dndActive: true }).playsSound).toBe(false);
        expect(decideAppRowUnread({ ...ping, muted: true }).countsMention).toBe(true);
        expect(decideAppRowUnread({ ...away, declared: { mentions_everyone: true }, muted: true }).countsMention).toBe(false);
    });
});
