// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Miniapps } from '@cipherline/shared';

vi.hoisted(() => {
    // the theme code reads matchMedia as it loads
    window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});

const store = vi.hoisted(() => ({ join: vi.fn(async (): Promise<string | null> => null) }));
vi.mock('../cards/roomStore', async (importOriginal) => ({ ...(await importOriginal<typeof import('../cards/roomStore')>()), joinAndOpenRoom: store.join }));

import { AFTER_JOIN_MS, forgetAfterJoin, openAfterJoin } from '../cards/afterJoin';
import { openMiniapp, registerMiniappNavigator } from '../cards/openMiniapp';
import { registerMentionsLinks } from '../mentions/host';

describe('joining a server from an app card', () => {
    beforeEach(() => { vi.useFakeTimers(); store.join.mockReset().mockResolvedValue(null); });
    afterEach(() => { forgetAfterJoin(); registerMentionsLinks(null); registerMiniappNavigator(null); vi.useRealTimers(); });
    const want = { installId: 'i1', payload: '{"room":"r"}', sessionId: 'r' };
    const listed = () => registerMentionsLinks({ channels: () => [], openChannel: () => true, openProfile: () => undefined, findApp: () => ({ serverId: 's1', serverName: 'Club', channelId: 'c', appId: 'cl.watchparty', name: 'Watch Party' }) });

    it('opens what the card was about as soon as the app is there, once', async () => {
        let at: { serverId: string } | null = null; const open = vi.fn(async () => true);
        openAfterJoin(want, { find: () => at as never, open });
        await vi.advanceTimersByTimeAsync(5000);
        expect(open).not.toHaveBeenCalled();
        at = { serverId: 's1' };
        await vi.advanceTimersByTimeAsync(5000);
        expect(open.mock.calls).toEqual([['s1', want]]);
    });
    it('a later card replaces it, and it is forgotten after five minutes', async () => {
        let at: { serverId: string } | null = null; const open = vi.fn(async () => true);
        openAfterJoin(want, { find: () => at as never, open });
        openAfterJoin({ ...want, installId: 'i2' }, { find: () => at as never, open });
        await vi.advanceTimersByTimeAsync(AFTER_JOIN_MS + 1000);
        at = { serverId: 's1' };
        await vi.advanceTimersByTimeAsync(10_000);
        expect(open).not.toHaveBeenCalled();
    });
    it('a room invite is joined with its code, so the member lands in the room and not in the lobby', async () => {
        const nav = vi.fn(() => true); registerMiniappNavigator(nav);
        openAfterJoin({ installId: 'i1', payload: JSON.stringify(Miniapps.roomInvitePayload({ room: '11111111-1111-4111-8111-111111111111', code: 'abcdefghijklmnopqrstuv' })), sessionId: null });
        listed();
        await vi.advanceTimersByTimeAsync(3000);
        expect(store.join.mock.calls).toEqual([[expect.objectContaining({ installId: 'i1', serverId: 's1', room: '11111111-1111-4111-8111-111111111111', code: 'abcdefghijklmnopqrstuv' })]]);
        expect(nav).not.toHaveBeenCalled(); // joinAndOpenRoom opened it
    });
    it('keeps trying less and less often while it can not be opened yet', async () => {
        store.join.mockResolvedValue('failed'); listed();
        openAfterJoin({ installId: 'i1', payload: JSON.stringify(Miniapps.roomInvitePayload({ room: '11111111-1111-4111-8111-111111111111', code: 'abcdefghijklmnopqrstuv' })), sessionId: null });
        await vi.advanceTimersByTimeAsync(AFTER_JOIN_MS + 5000);
        expect(store.join.mock.calls.length).toBeGreaterThan(8);
        expect(store.join.mock.calls.length).toBeLessThan(50);
    });
    it('is forgotten when the member opens something else', async () => {
        const open = vi.fn(async () => true); let at: { serverId: string } | null = null;
        openAfterJoin(want, { find: () => at as never, open });
        openMiniapp('s2', 'other', null);
        at = { serverId: 's1' };
        await vi.advanceTimersByTimeAsync(10_000);
        expect(open).not.toHaveBeenCalled();
    });
});
