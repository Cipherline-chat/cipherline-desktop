import { describe, expect, it, vi } from 'vitest';
import { decideAppRowUnread } from './appRowMessages';
vi.mock('./appsApi', () => ({}));
vi.mock('./appsClient', () => ({ appsClient: {} }));

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const base = { userId: ME, windowFocused: false, isActiveConversation: false };

describe('decideAppRowUnread (bot posts count like member posts)', () => {
    it('a plain bot post counts unread but not as a mention in "all" mode', () => {
        const r = decideAppRowUnread({ ...base, declared: {}, mode: 'all' });
        expect(r).toEqual({ countsUnread: true, countsMention: false });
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
