/** What the two questions tell a member about who else learns something. */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    (globalThis as { window?: unknown }).window = { location: { href: 'https://app.invalid/', origin: 'https://app.invalid' } };
});
vi.mock('../../store', () => ({ miniappsStore: {} }));
vi.mock('../../runtime/records', () => ({ toAppUserIds: async () => new Map() }));
vi.mock('../../api', () => ({ miniappsApi: {} }));
import { registerMentionsLinks } from '../../mentions/host';
import { giveMessageToApp } from '../message/give';
import { currentAsk, dropAsk, seenByWords } from '../message/sheetState';
import { proximityQuestion } from '../proximity';

afterEach(() => { dropAsk(); registerMentionsLinks(null); });

describe('the message hand-over', () => {
    it('names the server the app belongs to', () => {
        registerMentionsLinks({ findApp: () => ({ serverId: 's1', serverName: 'Chess Club', channelId: 'c1', appId: 'a.b', name: 'Notes' }) } as never);
        void giveMessageToApp({ installId: 'i1', serverId: 's1', channelId: 'c1', appId: 'a.b', name: 'Notes', goesTo: [], actions: [] }, 'a', 'Save', {
            token: 't', channelId: 'c1', rowNow: () => ({ id: 'm1', content: { type: 'text', text: 'hi' } }) as never,
            expiresAt: () => null, blocked: () => new Set(), author: () => ({ userId: null, name: 'Ann' }), writers: () => [], blobUrl: () => null, notice: (w) => { throw new Error(w); },
        });
        expect(currentAsk()?.ask.server).toBe('Chess Club');
        expect(seenByWords('Chess Club')).toBe('People who use this app in Chess Club may be able to see it.');
    });
});

describe('the proximity question', () => {
    it('says the app can show its players who is in the call with whom', () => {
        expect(proximityQuestion('Map', false)).toContain('Map can show its players who is in the call with whom.');
    });
    it('names its website too when it has one', () => {
        expect(proximityQuestion('Map', true)).toContain('Map can show its players, and its website, who is in the call with whom.');
    });
});
