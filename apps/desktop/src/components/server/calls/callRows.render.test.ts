// @vitest-environment jsdom
/**
 * A server's calls as rows of its channel list (owner 2026-12-24, design B): the real host (ServerCallsSection, which is
 * ServerContextPanel section="calls") around the real rows, clicked and typed at. Only the network and pictures are fakes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DndContext } from '@dnd-kit/core';
import { DEFAULT_EVERYONE_PERMISSIONS, Permissions as P } from '@cipherline/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
    (window as unknown as { matchMedia: (q: string) => unknown }).matchMedia = (q: string) => ({
        matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    });
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
const faces = vi.hoisted(() => ({ renders: 0 }));
vi.mock('../../EncryptedAvatar', () => ({ EncryptedAvatar: ({ userId }: { userId: string }) => { faces.renders++; return React.createElement('i', { 'data-face': userId }); } }));
const net = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('axios', () => ({ default: { ...net, isAxiosError: () => false }, isAxiosError: () => false }));

import { ServerCallsSection, type ServerCallsSectionProps } from '../ServerCallsSection';
import { CallChannelRow } from './CallChannelRow';
import { useCallsActions, useCallSummaries, type CallsListActions } from './callsListContext';
import { ToastProvider } from '../../../contexts/ToastContext';
import { setCallParticipantSpeaking, clearCallSpeaking } from '../../../utils/callSpeakingStore';
import type { ChannelInfo, HuddleCallInfo } from '../../../hooks/useServers';

const ME = 'u-me';
const NAMES: Record<string, string> = { [ME]: 'Robin', ada: 'Ada', ben: 'Ben', cleo: 'Cleo', dev: 'Dev', eli: 'Eli', fay: 'Fay', gus: 'Gus', hal: 'Hal' };
const members = Object.entries(NAMES).map(([user_id, username], i) => ({ user_id, username, discriminator: i, nickname: null, avatar_url: null, status: 'online', joined_at: '2026-01-01T00:00:00Z', muted_until: null, role_ids: [] }));
const CAN = String(DEFAULT_EVERYONE_PERMISSIONS | P.VIEW_CHANNEL | P.CONNECT | P.START_CALLS);
const room = (id: string, over: Partial<ChannelInfo> = {}): ChannelInfo => ({
    channel_id: id, server_id: 's1', kind: 'huddle', name: id, topic: null, icon_emoji: null, icon_name: null, position: 1000, parent_category_id: null,
    active_call_session_id: null, member_limit: null, max_calls: null, my_permissions: CAN, can_start_call: true, ...over,
} as ChannelInfo);
const call = (id: string, huddle: string, participants: string[], name = `${NAMES[participants[0]] ?? 'Somebody'}'s Call`, at = '2026-12-24T10:00:00Z'): HuddleCallInfo =>
    ({ call_id: id, huddle_id: huddle, name, spawner_user_id: participants[0] ?? 'gone', spawned_at: at, participants } as HuddleCallInfo);

let root: Root, host: HTMLDivElement, actions: CallsListActions;
const spy = { start: vi.fn(), join: vi.fn(), leave: vi.fn(), voice: vi.fn(), profile: vi.fn(), channelMenu: vi.fn(), listRender: vi.fn() };
const NONE: never[] = [], EMPTY = {}, SET = new Set<string>(), noop = () => {};

/** Stands where the channel list stands: inside the host, reading only the summary. */
const List: React.FC<{ rooms: ChannelInfo[] }> = React.memo(({ rooms }) => {
    actions = useCallsActions()!;
    spy.listRender(useCallSummaries());
    return React.createElement(React.Fragment, null, rooms.map(ch => React.createElement(CallChannelRow, { key: ch.channel_id, ch, className: 'row', muted: false, onMenu: spy.channelMenu })));
});

async function show(rooms: ChannelInfo[], over: Partial<ServerCallsSectionProps> = {}) {
    const props = {
        server: { server_id: 's1', name: 'Night Owls', owner_user_id: 'ada' }, channel: room('', { kind: 'text' }), token: 'tok', userId: ME,
        myPermissions: DEFAULT_EVERYONE_PERMISSIONS, allChannels: rooms, voiceParticipants: EMPTY, friendStatuses: EMPTY, presenceAuthoritative: true, myStatus: 'online', myCurrentGame: null,
        globalFriends: null, conversations: NONE, sentFriendRequests: SET, setSentFriendRequests: noop, huddleCalls: EMPTY, activeHuddleCallId: null, myCallEncryptionState: null,
        searchableMessages: NONE, channelPermissionsMap: EMPTY, onOpenProfile: spy.profile, onStartChat: noop, onOpenDMWithUser: async () => {}, onStartCall: noop, onBlock: noop,
        onSpawnHuddleCall: spy.start, onJoinExistingHuddleCall: spy.join, onLeaveHuddleCall: spy.leave, onJoinVoiceChannel: spy.voice, ...over,
    } as unknown as ServerCallsSectionProps;
    await act(async () => {
        root.render(React.createElement(ToastProvider, null, React.createElement(DndContext, null,
            React.createElement(ServerCallsSection, { ...props, children: React.createElement(List, { rooms }) }))));
    });
    await act(async () => { await Promise.resolve(); await new Promise(r => setTimeout(r, 0)); });
}
const row = (id: string) => host.querySelector(`[data-call-row="${id}"]`) as HTMLElement;
const names = () => [...host.querySelectorAll('[data-call-person]')].map(e => e.getAttribute('data-call-person'));
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const press = (el: Element, key: string, init: KeyboardEventInit = {}) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });
const rightClick = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); });
const items = (ch: ChannelInfo) => actions.channelMenuItems(ch) as Array<{ label?: string; disabled?: boolean }>;
const menu = () => [...document.querySelectorAll('[role="menuitem"]')].map(e => e.textContent?.trim() ?? '');
const has = (id: string) => host.querySelector(`[data-testid="${id}"]`);

beforeEach(() => {
    Object.values(spy).forEach(f => f.mockReset());
    for (const f of Object.values(net)) f.mockReset().mockResolvedValue({ data: [] });
    net.get.mockImplementation(async (u: string) => ({ data: /\/members/.test(u) ? members : [] }));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); document.body.innerHTML = ''; clearCallSpeaking(); });

describe('a click', () => {
    it('on an empty room starts a call', async () => {
        await show([room('lounge')]);
        expect(names()).toEqual([]);
        expect(has('call-start-hint')?.textContent).toBe('Start');
        await click(row('lounge'));
        expect(spy.start.mock.calls.map(c => c[0].channel_id)).toEqual(['lounge']);
        expect(spy.join).not.toHaveBeenCalled();
    });

    it('on a running call joins it; "+" starts another one instead', async () => {
        await show([room('lounge')], { huddleCalls: { lounge: [call('c1', 'lounge', ['ada', 'ben'])] } });
        expect(names()).toEqual(['ada', 'ben']);
        await click(row('lounge'));
        expect(spy.join).toHaveBeenCalledWith('c1', "Ada's Call");
        expect(spy.start).not.toHaveBeenCalled();
        await click(has('call-start-another')!);
        expect(spy.start).toHaveBeenCalledTimes(1);
        expect(spy.join).toHaveBeenCalledTimes(1);
    });

    it('on my own call folds the names: it never leaves, joins again or starts another', async () => {
        await show([room('lounge')], { huddleCalls: { lounge: [call('c1', 'lounge', ['ada', ME])] }, activeHuddleCallId: 'c1' });
        expect(names()).toEqual([ME, 'ada']); // you first
        expect(has('call-running-time')).not.toBeNull();
        expect(row('lounge').getAttribute('aria-expanded')).toBe('true');
        await click(row('lounge'));
        expect(row('lounge').getAttribute('aria-expanded')).toBe('false');
        expect(names()).toEqual([]);
        for (const f of [spy.start, spy.join, spy.leave]) expect(f).not.toHaveBeenCalled();
        await click(row('lounge'));
        expect(names()).toEqual([ME, 'ada']);
    });

    it('several calls in one room: each has its name, its people and its own join; the room itself only folds', async () => {
        await show([room('squads', { member_limit: 8 })], { huddleCalls: { squads: [call('c2', 'squads', ['cleo'], 'Late crew', '2026-12-24T11:00:00Z'), call('c1', 'squads', ['ada', 'ben'], 'Raid night')] } });
        const lines = [...host.querySelectorAll('[data-call-id]')] as HTMLElement[];
        expect(lines.map(l => l.getAttribute('data-call-id'))).toEqual(['c1', 'c2']); // oldest first
        expect(lines[0].textContent).toContain('Raid night');
        expect(names()).toEqual(['ada', 'ben', 'cleo']);
        await click(row('squads'));
        expect(spy.join).not.toHaveBeenCalled();
        expect(spy.start).not.toHaveBeenCalled();
        await click(row('squads'));
        await click(host.querySelector('[data-call-id="c2"]')!);
        expect(spy.join).toHaveBeenCalledWith('c2', 'Late crew');
    });

    it('on a person opens their profile, and does not join their call', async () => {
        await show([room('lounge')], { huddleCalls: { lounge: [call('c1', 'lounge', ['ada'])] } });
        await click(host.querySelector('[data-call-person="ada"] .cl-callrow-person')!);
        expect(spy.profile.mock.calls[0][0]).toBe('ada');
        expect(spy.join).not.toHaveBeenCalled();
    });
});

describe('who may do what', () => {
    it('locked: dim with a lock, the click says why, nothing starts or joins', async () => {
        await show([room('staff', { my_permissions: String(P.VIEW_CHANNEL), can_start_call: false })], { huddleCalls: { staff: [call('c1', 'staff', ['ada'])] }, channelPermissionsMap: { staff: P.VIEW_CHANNEL } });
        expect(row('staff').getAttribute('aria-disabled')).toBe('true');
        expect(row('staff').getAttribute('aria-label')).toMatch(/locked/);
        await click(row('staff'));
        expect(document.body.textContent).toContain("You don't have permission to connect");
        for (const f of [spy.start, spy.join]) expect(f).not.toHaveBeenCalled();
        expect(items(room('staff')).map(i => i.label)).not.toContain('Join call');
    });

    it('may join but not start: joins a running call, starts none, and the menu entry is greyed out rather than missing', async () => {
        const only = { can_start_call: false, my_permissions: String(DEFAULT_EVERYONE_PERMISSIONS | P.VIEW_CHANNEL | P.CONNECT) };
        const quiet = room('quiet', only), busy = room('busy', only);
        await show([quiet, busy], { huddleCalls: { busy: [call('c1', 'busy', ['ada'])] } });
        await click(row('quiet'));
        expect(spy.start).not.toHaveBeenCalled();
        expect(row('quiet').getAttribute('data-start-blocked')).toBe('true');
        expect(items(quiet).find(i => i.disabled)?.label).toMatch(/Start a new call/);
        expect(has('call-start-another')).toBeNull();
        await click(row('busy'));
        expect(spy.join).toHaveBeenCalledTimes(1);
        // A drop on an empty room would start a call there.
        await act(async () => actions.personDragEnd({ callId: 'c1', userId: ME }, 'hud:quiet'));
        expect(spy.start).not.toHaveBeenCalled();
    });

    it('while calls are held back: the row, "+" and the menu all wait, and the row counts down', async () => {
        const r = room('lounge'), b = room('busy');
        await show([r, b], { callCooldownSecs: 12, huddleCalls: { busy: [call('c1', 'busy', ['ada'])] } });
        await click(row('lounge'));
        await click(row('busy'));
        await act(async () => { actions.start(r); });
        for (const f of [spy.start, spy.join]) expect(f).not.toHaveBeenCalled();
        expect(has('call-start-another')).toBeNull();
        expect(row('lounge').textContent).toContain('12s');
        const labels = [...items(r), ...items(b)].map(i => i.label);
        expect(labels).not.toContain('Start a new call');
        expect(labels).not.toContain('Join call');
    });

    it('a room that holds only so many calls offers no other one once they run', async () => {
        const r = room('duo', { max_calls: 1 });
        await show([r], { huddleCalls: { duo: [call('c1', 'duo', ['ada'])] } });
        expect(has('call-start-another')).toBeNull();
        expect(items(r).map(i => i.label)).not.toContain('Start a new call');
    });

    it('full: shows n/limit and says so, and still lets the server decide', async () => {
        await show([room('duo', { member_limit: 2 })], { huddleCalls: { duo: [call('c1', 'duo', ['ada', 'ben'])] } });
        expect(row('duo').textContent).toContain('2/2');
        expect(has('call-join-hint')?.textContent).toBe('Full');
    });
});

describe('people', () => {
    const crowd = ['ada', 'ben', 'cleo', 'dev', 'eli', 'fay', 'gus', 'hal'];
    it('five are named, "N more" opens in place, "Show less" closes', async () => {
        await show([room('lounge')], { huddleCalls: { lounge: [call('c1', 'lounge', crowd)] } });
        expect(names()).toEqual(crowd.slice(0, 5));
        expect(has('call-people-more')?.textContent).toContain('3 more');
        await click(has('call-people-more')!);
        expect(names()).toEqual(crowd);
        expect(spy.join).not.toHaveBeenCalled();
        await click(has('call-people-less')!);
        expect(names()).toHaveLength(5);
    });

    it('six are simply listed: "1 more" would take the same line as the name', async () => {
        await show([room('lounge')], { huddleCalls: { lounge: [call('c1', 'lounge', crowd.slice(0, 6))] } });
        expect(names()).toHaveLength(6);
        expect(has('call-people-more')).toBeNull();
    });

    it('right-click on somebody in another call opens the member menu, and never the channel menu', async () => {
        await show([room('lounge')], { huddleCalls: { lounge: [call('c1', 'lounge', ['ada'])] } });
        await rightClick(host.querySelector('[data-call-person="ada"] .cl-callrow-person')!);
        expect(menu().length).toBeGreaterThan(0);
        expect(spy.channelMenu).not.toHaveBeenCalled();
    });

    it('right-click on somebody in MY call opens the volume card', async () => {
        await show([room('lounge')], { huddleCalls: { lounge: [call('c1', 'lounge', ['ada', ME])] }, activeHuddleCallId: 'c1' });
        await rightClick(host.querySelector('[data-call-person="ada"] .cl-callrow-person')!);
        expect(document.body.textContent).toMatch(/Volume/i);
    });

    it('the voice channels of older servers: everyone listed, a click joins, my own is not left by a click', async () => {
        const v = room('Old voice', { kind: 'voice' });
        await show([v], { voiceParticipants: { 'Old voice': ['ada', 'ben'] } });
        expect(names()).toEqual(['ada', 'ben']);
        await click(row('Old voice'));
        expect(spy.voice).toHaveBeenCalledTimes(1);
        // Joined: I am listed at once, before the server's list says so.
        await show([v], { voiceParticipants: { 'Old voice': ['ada', 'ben'] }, activeVoiceChannelId: 'Old voice' });
        expect(names()).toEqual([ME, 'ada', 'ben']);
        await click(row('Old voice'));
        expect(spy.voice).toHaveBeenCalledTimes(1);
        expect(items(v).map(i => i.label)).toEqual(['Disconnect']);
    });
});

describe('dragging a person', () => {
    const calls = { lounge: [call('c1', 'lounge', [ME, 'ada'])], raid: [call('c2', 'raid', ['ben'], 'Raid night')] };
    const rooms = [room('lounge'), room('raid'), room('empty')];
    it('my own row onto another call is an ordinary join (so the "switch calls?" question is the same)', async () => {
        await show(rooms, { huddleCalls: calls, activeHuddleCallId: 'c1' });
        await act(async () => actions.personDragEnd({ callId: 'c1', userId: ME }, 'call:c2'));
        expect(spy.join).toHaveBeenCalledWith('c2', 'Raid night');
        await act(async () => actions.personDragEnd({ callId: 'c1', userId: ME }, 'hud:empty'));
        expect(spy.start.mock.calls[0][0].channel_id).toBe('empty');
    });

    it('somebody else moves only with "Manage Call Members", through the move endpoint', async () => {
        await show(rooms, { huddleCalls: calls, activeHuddleCallId: 'c1' });
        await act(async () => actions.personDragEnd({ callId: 'c1', userId: 'ada' }, 'call:c2'));
        expect(net.post).not.toHaveBeenCalled();
        await show(rooms, { huddleCalls: calls, activeHuddleCallId: 'c1', myPermissions: DEFAULT_EVERYONE_PERMISSIONS | P.MANAGE_CALL_MEMBERS });
        await act(async () => actions.personDragEnd({ callId: 'c1', userId: 'ada' }, 'call:c2'));
        expect(net.post).toHaveBeenCalledTimes(1);
        expect(spy.join).not.toHaveBeenCalled();
    });
});

describe('keyboard and screen readers', () => {
    it('Enter joins, arrows fold and unfold, Shift+F10 opens the menu, and the label says it all', async () => {
        await show([room('lounge', { member_limit: 10 })], { huddleCalls: { lounge: [call('c1', 'lounge', ['ada', 'ben'])] } });
        const r = row('lounge');
        expect(r.getAttribute('role')).toBe('button');
        expect(r.tabIndex).toBe(0);
        expect(r.getAttribute('aria-label')).toBe('lounge, call, 2/10 in call, Click to join');
        await press(r, 'ArrowLeft');
        expect(names()).toEqual([]);
        await press(r, 'ArrowRight');
        expect(names()).toEqual(['ada', 'ben']);
        await press(r, 'F10', { shiftKey: true });
        expect(spy.channelMenu).toHaveBeenCalledTimes(1);
        await press(r, 'Enter');
        expect(spy.join).toHaveBeenCalledTimes(1);
        await press(host.querySelector('[data-call-person="ada"]')!, 'Enter');
        expect(spy.profile).toHaveBeenCalledTimes(1);
        expect(spy.join).toHaveBeenCalledTimes(1); // the person's Enter is not the row's
    });
});

describe('what gets redrawn', () => {
    it('talking redraws one face and never the list or a row', async () => {
        await show([room('lounge'), room('raid')], { huddleCalls: { lounge: [call('c1', 'lounge', [ME, 'ada', 'ben'])], raid: [call('c2', 'raid', ['cleo', 'dev'])] }, activeHuddleCallId: 'c1' });
        spy.listRender.mockClear();
        faces.renders = 0;
        await act(async () => setCallParticipantSpeaking('ada', true));
        expect(faces.renders).toBe(1);
        expect(spy.listRender).not.toHaveBeenCalled();
        await act(async () => setCallParticipantSpeaking('ada', false));
        expect(faces.renders).toBe(2);
    });

    it('somebody joining a running call draws their row, not the list', async () => {
        const rooms = [room('lounge'), room('raid')];
        const raid = [call('c2', 'raid', ['cleo', 'dev'])];
        await show(rooms, { huddleCalls: { lounge: [call('c1', 'lounge', ['ada'])], raid } });
        spy.listRender.mockClear();
        faces.renders = 0;
        await show(rooms, { huddleCalls: { lounge: [call('c1', 'lounge', ['ada', 'ben'])], raid } });
        expect(names()).toContain('ben');
        const seen = spy.listRender.mock.calls.map(c => c[0]);
        expect(new Set(seen).size).toBeLessThanOrEqual(1); // the summary the list reads kept its identity
        expect(faces.renders).toBe(1);
    });
});

describe('fifty rooms', () => {
    it('a join redraws its own room and nothing else', async () => {
        const drawn: Record<string, number> = {};
        const counted = (id: string) => { const r = room(id); Object.defineProperty(r, 'name', { enumerable: true, get: () => { drawn[id] = (drawn[id] ?? 0) + 1; return id; } }); return r; };
        const rooms = [counted('lounge'), counted('raid')], raid = [call('c2', 'raid', ['cleo', 'dev'])];
        await show(rooms, { huddleCalls: { lounge: [call('c1', 'lounge', ['ada'])], raid } });
        const before = { ...drawn }, lists = spy.listRender.mock.calls.length;
        await show(rooms, { huddleCalls: { lounge: [call('c1', 'lounge', ['ada', 'ben'])], raid } });
        expect(names()).toEqual(['ada', 'ben', 'cleo', 'dev']);
        expect(drawn.lounge).toBeGreaterThan(before.lounge);
        // The host reads every room's name for its summary; the row itself would read it several times more.
        expect(drawn.raid - before.raid).toBeLessThan(2);
        expect(spy.listRender.mock.calls.length).toBe(lists);
    });
});
