// The invite dialog (contract §19.4): where it offers to send, sending, the live room card's join, and the pieces
// under them (presence watching, honest errors, large-server rights).
// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { Permissions } from '@cipherline/shared';
import { MiniappsApiError, miniappsApi } from '../api';
import { inviteSections, inviteTargets, oneAtATime, INVITE_SECTION_CAP } from '../cards/inviteTargets';
import { inviteContext, sendInvite } from '../cards/inviteSend';
import { InviteDialogHost } from '../cards/InviteDialog';
import { closeCardDialog, openCardDialog, rememberChannel, type CardDialog } from '../cards/postDialogState';
import { registerMentionsLinks, type MentionsLinks } from '../mentions/host';
import { joinAndOpenRoom, _resetRoomStoreForTests } from '../cards/roomStore';
import { registerMiniappNavigator } from '../cards/openMiniapp';
import { registerMiniappWsSender, watchSession } from '../runtime/presence';
import { apiErrorToMiniapp, storageError, storageFetch } from '../runtime/apiErrors';
import { createMemberGrants } from '../runtime/grants';

vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});
vi.mock('../runtime/installData', () => ({ loadInstall: vi.fn(async () => ({ me: { channel_id: 'app' } })), peekInstall: () => null, invalidateInstall: () => undefined }));

const see = String(Permissions.VIEW_CHANNEL | Permissions.SEND_MESSAGES);
const ch = (id: string, server: string, position: number, perms = see) => ({ channel_id: id, server_id: server, kind: 'text' as const, name: id, topic: null, position, parent_category_id: null, my_permissions: perms });
let sent: Array<{ to: string; content: Record<string, unknown> }> = [];
let failTo = new Set<string>();
let invite: string | null = 'inv1';
const links = (): MentionsLinks => ({
    channels: (s: string) => (s === 's1' ? [ch('general', 's1', 0), ch('movies', 's1', 1), ch('locked', 's1', 2, '0')] : [ch('lounge', 's2', 0)]),
    openChannel: () => true, openProfile: () => undefined,
    findApp: () => ({ serverId: 's1', serverName: 'Club', channelId: 'app', appId: 'cl.watchparty', name: 'Watch Party' }),
    servers: () => [{ serverId: 's1', name: 'Club' }, { serverId: 's2', name: 'Elsewhere' }],
    friends: () => [{ userId: 'u1', name: 'Robin', avatarId: null }, { userId: 'u2', name: 'Sam', avatarId: null }],
    conversations: () => [{ id: 'dm1', title: 'Robin', group: false, otherUserId: 'u1' }, { id: 'g1', title: 'Crew', group: true }],
    ensureDm: async (u: string) => `dm-${u}`,
    sendToConversation: async (to: string, content: Record<string, unknown>) => { sent.push({ to, content }); return !failTo.has(to); },
    makeInvite: async () => invite,
}) as unknown as MentionsLinks;
const open: CardDialog = {
    serverId: 's1', appChannelId: 'app', appName: 'Watch Party', owner: {}, link: 'https://cipherline.chat/app/x',
    card: { type: 'miniapp_card', install_id: 'inst1', app_id: 'cl.watchparty', title: 'Movie night', body: 'Part two', button: { label: 'Join', payload: '{}' } } as CardDialog['card'],
};

beforeEach(() => { sent = []; failTo = new Set(); invite = 'inv1'; registerMentionsLinks(links()); _resetRoomStoreForTests(); });
afterEach(() => { registerMentionsLinks(null); closeCardDialog(); vi.restoreAllMocks(); });

describe('where an invite can go', () => {
    it('puts the channel the member is in first, then people, groups, this server, other servers', () => {
        rememberChannel('s1', 'movies');
        const all = inviteTargets(links(), open);
        expect(all.map(t => `${t.section}:${t.name}`)).toEqual(['here:movies', 'people:Robin', 'people:Sam', 'groups:Crew', 'server:general', 'server:Watch Party', 'others:lounge']);
    });
    it('searches names and server names, and cuts a long list with a count', () => {
        const all = inviteTargets(links(), open);
        expect(inviteSections(all, 'elsewh').map(s => s.section)).toEqual(['others']);
        expect(inviteSections(all, '#gen')[0].rows.map(r => r.name)).toEqual(['general']);
        const many = Array.from({ length: 500 }, (_, i) => ({ key: `k${i}`, section: 'groups' as const, kind: 'group' as const, name: `g${i}`, conversationId: `${i}`, avatarId: null }));
        expect(inviteSections(many, '')[0]).toMatchObject({ more: 500 - INVITE_SECTION_CAP });
    });
});

describe('sending', () => {
    const target = (name: string) => inviteTargets(links(), open).find(t => t.name === name)!;
    it('a card that leaves the server names it and carries the invite, made once; a new friend gets a DM first', async () => {
        const made = vi.fn(async () => 'inv1');
        const ctx = inviteContext({ ...links(), makeInvite: made }, 's1', () => 'id');
        await sendInvite(ctx, open, target('Robin'));
        await sendInvite(ctx, open, target('Sam'));
        expect(sent.map(s => s.to)).toEqual(['dm1', 'dm-u2']);
        expect(sent[0].content).toMatchObject({ server_id: 's1', invite: 'inv1' });
        expect(made).toHaveBeenCalledTimes(1);
    });
    it('a refused send throws, so the row can offer Try again', async () => {
        failTo.add('g1');
        await expect(sendInvite(inviteContext(links(), 's1', () => 'id'), open, target('Crew'))).rejects.toThrow('It did not send.');
    });
    it('the words go first, as an ordinary message, once per place even when the card needs a second try', async () => {
        const note = { text: '  come and play  ', sent: new Set<string>() };
        const ctx = inviteContext(links(), 's1', () => 'id');
        let cards = 0;
        const flaky = { ...ctx, links: { ...links(), sendToConversation: async (to: string, content: Record<string, unknown>) => { sent.push({ to, content }); return content.type === 'text' || ++cards > 1; } } as unknown as MentionsLinks };
        await expect(sendInvite(flaky, open, target('Robin'), note)).rejects.toThrow('It did not send.');
        await sendInvite(flaky, open, target('Robin'), note);
        expect(sent.map(s => s.content.type)).toEqual(['text', 'miniapp_card', 'miniapp_card']);
        expect(sent[0].content).toMatchObject({ type: 'text', text: 'come and play' });
        await sendInvite(flaky, open, target('Crew'), note);
        expect(sent.filter(s => s.to === 'g1').map(s => s.content.type)).toEqual(['text', 'miniapp_card']);
    });
    it('slow mode takes one message at a time: the card goes, the words stay behind', () => {
        const slow = { ...links(), channels: (s: string) => links().channels(s).map(c => (c.channel_id === 'movies' ? { ...c, slowmode_seconds: 600 } : c)) } as MentionsLinks;
        expect(oneAtATime(slow, target('movies'))).toBe(true);
        expect(oneAtATime(slow, target('general'))).toBe(false);
        expect(oneAtATime(slow, target('Robin'))).toBe(false);
        const mod = { ...slow, channels: (s: string) => slow.channels(s).map(c => ({ ...c, my_permissions: String(BigInt(see) | Permissions.MANAGE_MESSAGES) })) } as MentionsLinks;
        expect(oneAtATime(mod, target('movies'))).toBe(false);
    });
    it('words that did not go stop the card; no words, no extra message', async () => {
        failTo.add('g1');
        const note = { text: 'hello', sent: new Set<string>() };
        await expect(sendInvite(inviteContext(links(), 's1', () => 'id'), open, target('Crew'), note)).rejects.toThrow('It did not send.');
        expect(sent.map(s => s.content.type)).toEqual(['text']);
        expect(note.sent.size).toBe(0);
        sent = [];
        await sendInvite(inviteContext(links(), 's1', () => 'id'), open, target('Robin'), { text: '   ', sent: new Set() });
        expect(sent.map(s => s.content.type)).toEqual(['miniapp_card']);
    });
});

describe('the dialog', () => {
    let el: HTMLElement; let root: Root;
    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
    });
    afterEach(() => { act(() => root.unmount()); el.remove(); });
    const row = (key: string) => document.querySelector<HTMLButtonElement>(`[data-invite-row="${key}"] button`)!;

    it('stays open while several are sent: Sent stays, a failure offers Try again', async () => {
        failTo.add('g1');
        act(() => root.render(h(InviteDialogHost)));
        await act(async () => { await openCardDialog(open); });
        row('d:dm1').focus();
        await act(async () => { row('d:dm1').click(); });
        // the keyboard stays on the row after sending
        expect(document.activeElement).toBe(row('d:dm1'));
        await act(async () => { row('g:g1').click(); });
        expect(row('d:dm1').textContent).toContain('Sent');
        expect(row('g:g1').textContent).toContain('Try again');
        await act(async () => { row('d:dm1').click(); });
        expect(sent.filter(s => s.to === 'dm1')).toHaveLength(1);
        failTo.clear();
        await act(async () => { row('g:g1').click(); });
        expect(row('g:g1').textContent).toContain('Sent');
        expect(document.querySelector('.mapp-invite')).not.toBeNull();
        expect(document.querySelector<HTMLInputElement>('.mapp-invite-link')!.value).toBe(open.link);
    });
});

describe('joining a room from a chat', () => {
    const ref = { token: 't', installId: 'inst1', serverId: null, room: 'room-1', code: 'abcdefghijklmnopqrstuv' };
    const row = (over: Record<string, unknown> = {}) => ({ session_id: 'room-1', install_id: 'inst1', me: 'none', card: null, faces: [], ...over }) as never;
    let navigated: string[];
    beforeEach(() => { navigated = []; registerMiniappNavigator((s, i) => { navigated.push(`${s}/${i}`); return true; }); });
    afterEach(() => registerMiniappNavigator(null));

    it('joins with the code and opens the app in the room', async () => {
        vi.spyOn(miniappsApi, 'room').mockResolvedValue(row());
        const join = vi.spyOn(miniappsApi, 'joinRoom').mockResolvedValue(row({ me: 'member' }));
        expect(await joinAndOpenRoom(ref)).toBeNull();
        expect(join).toHaveBeenCalledWith('t', 'room-1', ref.code);
        expect(navigated).toEqual(['s1/inst1']);
    });
    it.each([
        ['MINIAPP_ROOM_FULL', 409, 'full'], ['MINIAPP_ROOM_ENDED', 410, 'ended'], ['MINIAPP_ROOM_CLOSED', 403, 'removed'], ['ERROR', 500, 'failed'],
    ])('says why for %s', async (code, status, why) => {
        vi.spyOn(miniappsApi, 'room').mockResolvedValue(row());
        vi.spyOn(miniappsApi, 'joinRoom').mockRejectedValue(new MiniappsApiError(code, status));
        expect(await joinAndOpenRoom(ref)).toBe(why);
        expect(navigated).toEqual([]);
    });
    // The server answers a room somebody may not see and one that is not there alike: what is true is asked of the app.
    it.each([
        [403, 'noaccess'], [404, 'noaccess'], [410, 'off'], [500, 'failed'],
    ])('the app itself answers %s: %s, never "the room has closed"', async (status, why) => {
        const { loadInstall } = await import('../runtime/installData');
        vi.mocked(loadInstall).mockRejectedValueOnce(new MiniappsApiError('X', status));
        expect(await joinAndOpenRoom(ref)).toBe(why);
        expect(navigated).toEqual([]);
    });
    it('says the app was turned off, or is not yours to open, when the join itself is refused', async () => {
        const { loadInstall } = await import('../runtime/installData');
        vi.spyOn(miniappsApi, 'room').mockResolvedValue(row());
        vi.spyOn(miniappsApi, 'joinRoom').mockRejectedValue(new MiniappsApiError('MINIAPP_DISABLED', 410));
        vi.mocked(loadInstall).mockResolvedValueOnce({ me: { channel_id: 'app' } } as never).mockRejectedValueOnce(new MiniappsApiError('MINIAPP_DISABLED', 410));
        expect(await joinAndOpenRoom(ref)).toBe('off');
    });
    it('a room that is gone is a dead invite', async () => {
        vi.spyOn(miniappsApi, 'room').mockRejectedValue(new MiniappsApiError('MINIAPPS_NOT_AVAILABLE', 404));
        expect(await joinAndOpenRoom(ref)).toBe('stale');
    });
});

describe('miniapp:watch', () => {
    it('goes on once per session, again after a reconnect, off when the last frame leaves', () => {
        const log: Array<[string, unknown]> = [];
        registerMiniappWsSender((e, d) => { log.push([e, d]); return true; });
        const a = watchSession('i', 's'); const b = watchSession('i', 's');
        window.dispatchEvent(new Event('cipherline:ws-connected'));
        a(); a();
        expect(log.map(l => (l[1] as { on: boolean }).on)).toEqual([true, true]);
        b();
        expect(log.at(-1)).toEqual(['miniapp:watch', { install_id: 'i', session_id: 's', on: false }]);
        window.dispatchEvent(new Event('cipherline:ws-connected'));
        expect(log).toHaveLength(3);
        registerMiniappWsSender(null);
    });
});

describe('honest errors', () => {
    it('OFFLINE only when nothing answered', async () => {
        expect(apiErrorToMiniapp(new MiniappsApiError('OFFLINE', null)).code).toBe('MINIAPP_OFFLINE');
        expect(apiErrorToMiniapp(new MiniappsApiError('ERROR', 500)).code).toBe('MINIAPP_INTERNAL');
        expect(apiErrorToMiniapp(new MiniappsApiError('ERROR', 401)).code).toBe('MINIAPP_INTERNAL');
        expect(apiErrorToMiniapp(new MiniappsApiError('MIGRATION_PENDING', 503)).code).toBe('MINIAPP_UNSUPPORTED');
        expect([403, 404, 413, 503].map(s => storageError(s, 'x').code)).toEqual(['MINIAPP_NOT_ALLOWED', 'MINIAPP_NOT_FOUND', 'MINIAPP_TOO_LARGE', 'MINIAPP_INTERNAL']);
        vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('network'));
        await expect(storageFetch('https://x.test/a', 'download failed')).rejects.toMatchObject({ code: 'MINIAPP_OFFLINE' });
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('', { status: 500 }));
        await expect(storageFetch('https://x.test/a', 'download failed')).rejects.toMatchObject({ code: 'MINIAPP_INTERNAL' });
    });
});

describe('rights in a very large server (§20.4)', () => {
    it('asks by name, in batches, for the members a truncated table left out', async () => {
        const asked: Array<string[] | undefined> = [];
        const users = Array.from({ length: 150 }, (_, i) => `u${i}`);
        const g = createMemberGrants({
            load: async (who) => { asked.push(who); return who ? { grants: who.map(u => ({ user_id: u, actions: ['post'] })), truncated: false } : { grants: [], truncated: true }; },
            toUserIds: async (ids) => new Map(ids.map(i => [i, i as string])),
            toAppUserIds: async (ids) => new Map(ids.map(i => [i, i as never])),
            own: { appUserId: 'me' as never, userId: () => 'self', actions: () => [] },
        });
        const rows = await g.actionsFor(users as never);
        expect(rows.every(r => r.actions.includes('post'))).toBe(true);
        expect(asked.map(a => a?.length)).toEqual([undefined, 100, 50]);
        await g.actionsFor(users.slice(0, 10) as never);
        expect(asked).toHaveLength(3);
    });
});
