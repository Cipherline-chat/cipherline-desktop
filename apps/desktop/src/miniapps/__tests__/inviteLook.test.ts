// How invites look (owner 2026-12-24): the server's icon anchors them and moves only while the invite is on screen and
// motion is allowed; a party's invite shows what is playing, from the room's card, only as a YouTube link would be
// shown in chat; a channel to send to wears its server's icon and says which server it is in.
// @vitest-environment jsdom
import { act, createElement as h, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { miniappsApi, type RoomRow } from '../api';
import { RoomInviteCard } from '../cards/RoomInviteCard';
import { InviteDialogHost } from '../cards/InviteDialog';
import { inviteTargets } from '../cards/inviteTargets';
import { closeCardDialog, openCardDialog, type CardDialog } from '../cards/postDialogState';
import { registerMiniappCardSender } from '../cards/sendCard';
import { _resetRoomStoreForTests, refreshRoom } from '../cards/roomStore';
import { registerMentionsLinks, type MentionsLinks } from '../mentions/host';
import { setMiniappsHostForTests, type MiniappsPlatformHost } from '../host';
import { videoIdOf } from '../../components/invite/InvitePicture';
import { useInviteMotion } from '../../components/invite/useInviteMotion';

const env = vi.hoisted(() => {
    const e = { reduced: false, images: true, youtube: true, seen: null as null | ((v: boolean) => void) };
    window.matchMedia = ((q: string) => ({ get matches() { return e.reduced && q.includes('reduce') && !q.includes('no-preference'); }, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    return e;
});
// The member's own yes to YouTube for this server (Watch Party's consent).
vi.mock('../media/youtubeConsent', () => ({ subscribeConsent: () => () => {}, createConsentStore: () => ({ get: () => (env.youtube ? 'granted' : 'unknown') }) }));
vi.mock('../runtime/records', async (real) => ({ ...await real<object>(), miniappsIdentity: () => ({ userId: 'me', deviceId: 'd' }) }));
vi.mock('../runtime/installData', () => ({ loadInstall: vi.fn(async () => ({ me: { channel_id: 'app' } })), peekInstall: () => null }));
vi.mock('../runtime/rooms', () => ({ openRoomCard: vi.fn(async (_s: unknown, sealed: unknown) => sealed) }));
vi.mock('../../hooks/usePrivacySettings', () => ({ useShowEmbeds: () => true, useImagesAutoLoad: () => env.images }));

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const fetchBinary = vi.fn(async () => ({ b64: PNG, mimeType: 'image/png' }));
let blobs = 0;

const SERVER = { serverId: 's1', name: 'Club', icon: null };
const links = (): MentionsLinks => ({
    channels: (s: string) => (s === 's1' ? [{ channel_id: 'c1', server_id: 's1', kind: 'text', name: 'general', topic: null, position: 0 }] : []),
    openChannel: () => true, openProfile: () => undefined,
    findApp: () => ({ serverId: 's1', serverName: 'Club', channelId: 'app', appId: 'cl.watchparty', name: 'Watch Party' }),
    servers: () => [SERVER],
}) as unknown as MentionsLinks;

const ROOM = 'room-0000-0001';
const INVITE = { room: ROOM, code: 'ABCDEFGHJKMNPQRSTUVWXYZ234' };
let row: RoomRow | { ended: true; session_id: string };
const live = (data?: unknown, over: Partial<RoomRow> = {}) => ({
    session_id: ROOM, install_id: 'inst1', created_by: 'u', join: 'open', max_members: 8, members: 3, here: 2, faces: [], me: 'none', can_manage: false, code: null,
    card: { title: 'Movie night', subtitle: 'Big Buck Bunny', data }, ...over,
}) as unknown as RoomRow;

let el: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)); }); };

beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    env.reduced = false; env.images = true; env.youtube = true; env.seen = null;
    fetchBinary.mockClear();
    URL.createObjectURL = () => `blob:picture-${++blobs}`;
    URL.revokeObjectURL = () => {};
    (window as unknown as { electronAPI: unknown }).electronAPI = { fetchBinary };
    setMiniappsHostForTests({} as MiniappsPlatformHost);
    registerMiniappCardSender({ token: 'tok', userId: 'me', deviceId: 'd', onSent: () => {} });
    registerMentionsLinks(links());
    _resetRoomStoreForTests();
    vi.spyOn(miniappsApi, 'room').mockImplementation(async () => row as Awaited<ReturnType<typeof miniappsApi.room>>);
    el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
});
afterEach(() => {
    act(() => { closeCardDialog(); root.unmount(); });
    el.remove();
    registerMentionsLinks(null); registerMiniappCardSender(null); setMiniappsHostForTests(null);
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    vi.unstubAllGlobals(); vi.restoreAllMocks();
});

const card = async (appId = 'cl.watchparty') => {
    act(() => root.render(h(RoomInviteCard, { installId: 'inst1', appId, appName: 'Watch Party', invite: INVITE, serverId: 's1', title: 'Movie night' })));
    await flush();
};
const pictures = () => Array.from(el.querySelectorAll('.inv-picture img')).map(i => i.getAttribute('src'));
const buttons = () => Array.from(el.querySelectorAll('.inv-action button')).map(b => b.textContent);

describe('the video id on a room card (an app wrote it)', () => {
    it('takes an 11-character YouTube id and nothing else', () => {
        expect(videoIdOf({ video: { youtube: 'aqz-KE_bpKQ' } })).toBe('aqz-KE_bpKQ');
        for (const bad of [null, 'x', {}, { video: 'aqz-KE_bpKQ' }, { video: { youtube: 'short' } }, { video: { youtube: 'aqz-KE_bpKQ/..' } }, { video: { youtube: 'https://evil' } }, { video: { youtube: 12345678901 } }]) {
            expect(videoIdOf(bad)).toBeNull();
        }
    });
});

describe('a party invite shows what is playing', () => {
    it('draws the picture, says who is here and how much space there is, and changes with the video', async () => {
        row = live({ video: { youtube: 'aaaaaaaaaaa' } });
        await card();
        expect(fetchBinary).toHaveBeenLastCalledWith('https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg');
        const first = pictures();
        expect(first).toHaveLength(1);
        expect(el.textContent).toContain('2 here now');
        expect(el.textContent).toContain('5 spots left');
        expect(buttons()).toEqual(['Join']);

        row = live({ video: { youtube: 'bbbbbbbbbbb' } });
        await act(async () => { await refreshRoom({ token: 'tok', installId: 'inst1', serverId: 's1', room: ROOM, code: INVITE.code }, 0); });
        await flush();
        expect(fetchBinary).toHaveBeenLastCalledWith('https://i.ytimg.com/vi/bbbbbbbbbbb/hqdefault.jpg');
        expect(pictures()).toHaveLength(2); // the old one stays under the new one
        expect(pictures()[1]).not.toBe(first[0]);
    });
    it('keeps the box and fetches nothing when pictures are not to load by themselves', async () => {
        env.images = false;
        row = live({ video: { youtube: 'ccccccccccc' } });
        await card();
        expect(fetchBinary).not.toHaveBeenCalled();
        expect(el.querySelector('.inv-picture')!.textContent).toContain('Video previews are off');
    });
    it('keeps the box when nothing is playing', async () => {
        row = live();
        await card();
        expect(el.querySelector('.inv-picture')!.textContent).toContain('Nothing playing yet');
    });
    it('shows no picture for a closed party, and nothing to press', async () => {
        row = { ended: true, session_id: ROOM };
        await card();
        expect(pictures()).toHaveLength(0);
        expect(el.textContent).toContain('This room has closed.');
        expect(buttons()).toEqual([]);
    });
    it('a full room has nothing to press either; my own says Open', async () => {
        row = live(undefined, { members: 8 });
        await card();
        expect(buttons()).toEqual([]);
        expect(el.textContent).toContain('This room is full.');
        act(() => root.unmount()); root = createRoot(el); _resetRoomStoreForTests();
        row = live(undefined, { me: 'owner' });
        await card();
        expect(buttons()).toEqual(['Open']);
    });
    it('an app that does not show video has no box', async () => {
        row = live({ video: { youtube: 'ddddddddddd' } });
        await card('cl.boardnight');
        expect(el.querySelector('.inv-picture')).toBeNull();
        expect(fetchBinary).not.toHaveBeenCalled();
    });
});

describe('when the icon of an invite may move', () => {
    let got = { animate: false, still: false };
    const Probe = () => {
        const ref = useRef<HTMLDivElement>(null);
        got = useInviteMotion(ref);
        return h('div', { ref });
    };
    const observe = () => vi.stubGlobal('IntersectionObserver', class {
        constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) { env.seen = v => cb([{ isIntersecting: v }]); }
        observe() {} disconnect() {}
    });
    it('only while it is on screen', () => {
        observe();
        act(() => root.render(h(Probe)));
        expect(got).toEqual({ animate: false, still: true });
        act(() => env.seen!(true));
        expect(got).toEqual({ animate: true, still: false });
        act(() => env.seen!(false));
        expect(got).toEqual({ animate: false, still: true });
    });
    it('never with reduced motion', () => {
        env.reduced = true;
        observe();
        act(() => root.render(h(Probe)));
        act(() => env.seen!(true));
        expect(got).toEqual({ animate: false, still: true });
    });
});

describe('a channel to send to', () => {
    const open: CardDialog = {
        serverId: 's1', appChannelId: 'app', appName: 'Watch Party', owner: {}, link: null,
        card: { type: 'miniapp_card', install_id: 'inst1', app_id: 'cl.watchparty', title: 'Movie night', body: '', button: { label: 'Join', payload: '{}' } } as CardDialog['card'],
    };
    it('carries its server\'s icon', () => {
        const icon = { attachmentId: 'a', keyB64: 'k', nonceB64: 'n' };
        const all = inviteTargets({ ...links(), servers: () => [{ ...SERVER, icon }] }, open);
        expect(all.filter(t => t.kind === 'channel' || t.kind === 'app').map(t => (t as { serverIcon: unknown }).serverIcon)).toEqual([icon, icon]);
    });
    it('shows that icon with a mark, and says channel and server', async () => {
        await openCardDialog(open);
        act(() => root.render(h(InviteDialogHost)));
        await flush();
        const rows = Array.from(document.querySelectorAll('[data-invite-row]'));
        expect(rows).toHaveLength(2);
        for (const r of rows) expect(r.querySelector('.sbi .sbi-badge')).not.toBeNull();
        expect(rows[0].querySelector('.sbi-badge--hash')).not.toBeNull();
        expect(rows[0].querySelector('.mapp-invite-name')!.textContent).toBe('general, channel in Club');
        expect(rows[0].querySelector('button')!.getAttribute('aria-label')).toBe('Send to general, channel in Club');
        expect(rows[1].querySelector('.mapp-invite-name')!.textContent).toContain('app chat in Club');
    });
});

describe('a finished game’s card', () => {
    it('says what a press does then, to a player and to a newcomer', async () => {
        for (const me of ['none', 'member'] as const) {
            _resetRoomStoreForTests();
            row = live({ g: 'four', x: 1 }, { me });
            act(() => root.render(h('div')));
            await card('cl.boardnight');
            expect(buttons()).toEqual(['See the result']);
        }
    });
    it('a game that is on still says Join, and only a game app’s own word makes it over', async () => {
        row = live({ g: 'four' });
        await card('cl.boardnight');
        expect(buttons()).toEqual(['Join']);
    });
});

describe('the video’s picture and YouTube', () => {
    it('is not fetched before this member said yes to YouTube for this server', async () => {
        env.youtube = false;
        row = live({ video: { youtube: 'aqz-KE-bpKQ' } });
        await card();
        expect(fetchBinary).not.toHaveBeenCalled();
        expect(pictures()).toEqual([]);
        expect(el.querySelector('.inv-picture')!.textContent).toContain('not on for you yet');
    });
});
