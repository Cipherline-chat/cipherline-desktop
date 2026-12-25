// @vitest-environment jsdom
/**
 * Calls in the REAL channel list (owner 2026-12-24): where they are drawn, created from a category's "+", folded away and
 * dragged. dnd-kit's DndContext is wrapped so the test drives its handlers (jsdom has no layout for a pointer gesture; the
 * gesture itself runs in a real browser in harness/calls-as-channels-shots.mjs).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DEFAULT_EVERYONE_PERMISSIONS, Permissions as P, TOP_BAND_BASE } from '@cipherline/shared';
import type { CategoryInfo, ChannelInfo, HuddleCallInfo, ServerInfo } from '../../hooks/useServers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({ matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});
type Handlers = { onDragStart: (e: unknown) => void; onDragOver: (e: unknown) => void; onDragMove: (e: unknown) => void; onDragEnd: (e: unknown) => void };
const dnd = vi.hoisted(() => ({ props: null as unknown, renders: 0 }));
vi.mock('@dnd-kit/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@dnd-kit/core')>();
    const R = await import('react');
    return { ...actual, DndContext: (props: React.ComponentProps<typeof actual.DndContext>) => { dnd.props = props; dnd.renders++; return R.createElement(actual.DndContext, props); } };
});
vi.mock('../EncryptedAvatar', () => ({ EncryptedAvatar: () => null }));
const http = vi.hoisted(() => ({ calls: [] as Array<{ method: string; url: string; body?: unknown }>, answer: (_u: string): unknown => [] }));
vi.mock('axios', async (importOriginal) => {
    const actual = await importOriginal<typeof import('axios')>();
    const rec = (method: string) => async (url: string, body?: unknown) => { http.calls.push({ method, url, body: method === 'GET' ? undefined : body }); return { data: http.answer(url) }; };
    return { ...actual, default: { ...actual.default, get: rec('GET'), patch: rec('PATCH'), post: rec('POST'), put: rec('PUT'), delete: rec('DELETE') } };
});

const { default: ServerChannelList } = await import('./ServerChannelList');
const { ServerCallsSection } = await import('./ServerCallsSection');
const { ToastProvider } = await import('../../contexts/ToastContext');
const { ALL_PERMISSIONS } = await import('@cipherline/shared');

const SERVER = { server_id: 's1', name: 'Night Owls', description: null, owner_user_id: 'owner', created_at: '' } as unknown as ServerInfo;
const cat = (id: string, position: number, kind = 'text', parent: string | null = null) => ({ category_id: id, server_id: 's1', name: id, position, kind, icon_name: null, parent_category_id: parent }) as unknown as CategoryInfo;
const ch = (id: string, kind: string, parent: string | null, position: number) => ({
    channel_id: id, server_id: 's1', kind, name: id, topic: null, icon_emoji: null, icon_name: null, position, parent_category_id: parent, active_call_session_id: null, member_limit: null, max_calls: null,
}) as unknown as ChannelInfo;
const live = (id: string, room: string, participants: string[]): HuddleCallInfo => ({ call_id: id, huddle_id: room, name: 'x', spawner_user_id: participants[0], spawned_at: '2026-12-24T10:00:00Z', participants } as HuddleCallInfo);

let host: HTMLDivElement, root: Root;
const joined = vi.fn(), selected = vi.fn();
async function show(channels: ChannelInfo[], categories: CategoryInfo[], over: { huddleCalls?: Record<string, HuddleCallInfo[]>; activeHuddleCallId?: string | null; onSelectChannel?: (c: ChannelInfo) => void } = {}) {
    const panel = {
        server: SERVER, channel: ch('', 'text', null, 0), token: 't', userId: 'owner', myPermissions: ALL_PERMISSIONS, allChannels: channels, voiceParticipants: {}, friendStatuses: {}, presenceAuthoritative: true,
        myStatus: 'online', myCurrentGame: null, globalFriends: null, conversations: [], sentFriendRequests: new Set(), setSentFriendRequests: () => {}, huddleCalls: {}, activeHuddleCallId: null, myCallEncryptionState: null,
        searchableMessages: [], channelPermissionsMap: {}, onOpenProfile: () => {}, onStartChat: () => {}, onOpenDMWithUser: async () => {}, onStartCall: () => {}, onBlock: () => {}, onJoinExistingHuddleCall: joined, ...over,
    } as unknown as React.ComponentProps<typeof ServerCallsSection>;
    await act(async () => {
        root.render(React.createElement(ToastProvider, null, React.createElement(ServerCallsSection, { ...panel, children: React.createElement(ServerChannelList, {
            server: SERVER, channels, categories, loading: false, activeChannelId: 'general', onSelectChannel: over.onSelectChannel ?? selected, token: 't', userId: 'owner', myPermissions: ALL_PERMISSIONS,
        } as never) })));
    });
    await settle();
}
const settle = (ms = 30) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
/** Menus and dialogs act once they have closed, so wait for the effect. */
const until = async (ok: () => unknown) => { for (let i = 0; i < 60 && !ok(); i++) await settle(25); };
/** Channel rows top to bottom. */
const drawn = () => [...host.querySelectorAll('[data-channel-id]')].map(e => e.getAttribute('data-channel-id'));
const header = (id: string) => [...host.querySelectorAll('[role="button"][aria-label]')].find(e => e.getAttribute('aria-label')!.startsWith(`${id},`)) as HTMLElement;
const text = () => document.body.textContent ?? '';
const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement;
const press = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const patches = () => http.calls.filter(c => c.method === 'PATCH');

const rect = { top: 0, left: 0, width: 200, height: 24, bottom: 24, right: 200 };
const active = (id: string, top = 30) => ({ id, rect: { current: { translated: { ...rect, top, bottom: top + 24 }, initial: rect } }, data: { current: {} } });
const over = (id: string) => ({ id, rect, data: { current: {} }, disabled: false });
const drag = async (id: string, target: string) => {
    const h = () => dnd.props as Handlers;
    await act(async () => { h().onDragStart({ active: active(id) }); });
    await act(async () => { h().onDragOver({ active: active(id), over: over(target) }); });
    await act(async () => { h().onDragEnd({ active: active(id), over: over(target) }); });
    await settle();
};

beforeEach(() => {
    joined.mockReset(); selected.mockReset();
    http.calls.length = 0;
    http.answer = (u) => (u.endsWith('/channels') ? ch('Movie night', 'huddle', 'Community', 9000) : u.endsWith('/roles') ? [{ role_id: 'ev', name: '@everyone', position: 0, is_everyone: true, permissions: String(DEFAULT_EVERYONE_PERMISSIONS | P.VIEW_CHANNEL | P.CONNECT | P.START_CALLS) }]
        : u.includes('/categories/Staff/overrides') ? [{ target_kind: 'role', target_id: 'ev', allow_bits: '0', deny_bits: String(P.VIEW_CHANNEL) }] : []);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; localStorage.clear(); });

const CATS = [cat('Community', 1000), cat('Staff', 2000)];
const MIXED = [ch('general', 'text', 'Community', 1000), ch('Lounge', 'huddle', 'Community', 2000), ch('memes', 'text', 'Community', 3000), ch('Late night', 'huddle', null, TOP_BAND_BASE + 1500), ch('rules', 'text', null, 500), ch('hidden', 'policy', null, 1)];

describe('calls in the channel list', () => {
    it('stand between text channels, in a category and between categories; hidden kinds stay hidden', async () => {
        await show(MIXED, CATS);
        expect(drawn()).toEqual(['rules', 'general', 'Lounge', 'memes', 'Late night']);
        expect(host.querySelectorAll('[data-call-row]')).toHaveLength(2);
    });

    it('a server nobody has rearranged keeps its order: every call after all the text, as its old Calls block', async () => {
        await show([ch('general', 'text', 'Community', 1000), ch('Raid', 'huddle', 'Calls', 1000), ch('Loose', 'huddle', null, 1000)], [cat('Calls', 1000, 'huddle'), cat('Community', 1000)]);
        expect(drawn()).toEqual(['general', 'Loose', 'Raid']);
    });

    it('a click on a call never selects it as a channel', async () => {
        await show(MIXED, CATS, { huddleCalls: { Lounge: [live('c1', 'Lounge', ['ada'])] } });
        await press(host.querySelector('[data-call-row="Lounge"]')!);
        expect(joined).toHaveBeenCalledTimes(1);
        expect(selected).not.toHaveBeenCalled();
    });

    it('a folded category says how many calls run in it and keeps mine on screen', async () => {
        await show([...MIXED, ch('Side room', 'huddle', 'Community', 4000)], CATS, {
            huddleCalls: { Lounge: [live('c1', 'Lounge', ['ada'])], 'Side room': [live('c2', 'Side room', ['owner']), live('c3', 'Side room', ['ben'])] }, activeHuddleCallId: 'c2',
        });
        await press(header('Community'));
        await settle();
        expect(header('Community').querySelector('[data-testid="folded-calls"]')?.getAttribute('aria-label')).toBe('3 calls live');
        expect(drawn()).toEqual(['rules', 'Side room', 'Late night']);
    });
});

describe('creating a call', () => {
    it('from a category\'s "+": the dialog opens on Call, in that category, and sends just that', async () => {
        await show(MIXED, CATS);
        const plus = [...header('Community').querySelectorAll('button')].find(b => /add|create/i.test(b.getAttribute('aria-label') ?? b.title ?? ''))!;
        await press(plus);
        const items = [...document.querySelectorAll('[role="menuitem"]')];
        expect(items.map(i => i.textContent?.trim())).toEqual(['Create Channel', 'Create Call', 'Add Divider', 'Create Sub-category']);
        await press(items[1]);
        const field = () => document.querySelector('input[aria-label="Calls channel name"]') as HTMLInputElement;
        await until(field);
        const name = field();
        expect(name, [...document.querySelectorAll('input')].map(i => i.getAttribute('aria-label')).join()).not.toBeNull();
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Movie night');
            name.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => { name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
        const post = () => http.calls.find(c => c.method === 'POST' && c.url.endsWith('/channels'));
        await until(post);
        expect(post()?.body).toMatchObject({ name: 'Movie night', kind: 'huddle', parent_category_id: 'Community' });
    });
});

describe('dragging a call', () => {
    it('among the text channels of its own category: saved at once, no question', async () => {
        await show(MIXED, CATS);
        await drag('ch:Lounge', 'ch:memes');
        expect(text()).not.toContain('follows the permissions');
        expect(patches()).toHaveLength(1);
        expect(patches()[0].url).toMatch(/\/channel-layout$/);
        expect(drawn()).toEqual(['rules', 'general', 'memes', 'Lounge', 'Late night']);
    });

    it('into a category others cannot see: says who loses it, saves only after "Move it"', async () => {
        await show(MIXED, CATS);
        await drag('ch:Lounge', 'cat:Staff');
        expect(text()).toContain('Move Lounge to ‘Staff’?');
        expect(text()).toContain('No longer able to see it: @everyone');
        expect(patches()).toEqual([]);
        await press(button('Move it'));
        await until(() => patches().length);
        expect(patches()).toHaveLength(1);
        expect(JSON.stringify(patches()[0].body)).toContain('"parent_category_id":"Staff"');
    });

    it('"Cancel" puts it back and sends nothing', async () => {
        await show(MIXED, CATS);
        await drag('ch:Lounge', 'cat:Staff');
        await press(button('Cancel'));
        await until(() => !button('Cancel'));
        await settle(400);
        expect(patches()).toEqual([]);
        expect(drawn()).toEqual(['rules', 'general', 'Lounge', 'memes', 'Late night']);
    });

    it('a text channel moves as it always did: no question', async () => {
        await show(MIXED, CATS);
        await drag('ch:memes', 'cat:Staff');
        expect(patches()).toHaveLength(1);
        expect(text()).not.toContain('follows the permissions');
    });

    it('a person picked up out of a call is no layout change', async () => {
        await show(MIXED, CATS, { huddleCalls: { Lounge: [live('c1', 'Lounge', ['ada'])], 'Late night': [live('c2', 'Late night', ['ben'])] } });
        await drag('pt:c1:owner', 'call:c2');
        expect(patches()).toEqual([]);
        expect(joined).toHaveBeenCalledWith('c2', 'x');
    });
});

describe('beside a call with many people in it (a tall row)', () => {
    const line = () => host.querySelector('[data-drop-indicator]')?.closest('[class*="relative"]') as HTMLElement | null;
    const tall = { ...rect, top: 100, height: 300, bottom: 400 };
    const at = (id: string, top: number, height = 32) => ({ id, rect: { current: { translated: { ...rect, top, height, bottom: top + height }, initial: rect } }, data: { current: {} } });
    const edge = () => { const c = host.querySelector('[data-drop-indicator]')?.className ?? ''; return /(^|\s)-?(top|bottom)-/.exec(c)?.[2] ?? null; };
    const world = () => [[ch('general', 'text', 'Community', 1000), ch('Lounge', 'huddle', 'Games', 1000)], [cat('Community', 1000), cat('Games', 2000)]] as const;

    it('the line follows the pointer from its upper to its lower half, without leaving the row', async () => {
        await show([...world()[0]], [...world()[1]], { huddleCalls: { Lounge: [live('c1', 'Lounge', ['a', 'b', 'c'])] } });
        const h = () => dnd.props as Handlers, over = { id: 'ch:Lounge', rect: tall, data: { current: {} }, disabled: false };
        await act(async () => { h().onDragStart({ active: at('ch:general', 0) }); });
        await act(async () => { h().onDragOver({ active: at('ch:general', 110), over }); });
        expect(line()).not.toBeNull();
        expect(edge()).toBe('top');
        await act(async () => { h().onDragMove({ active: at('ch:general', 350), over }); });
        expect(edge()).toBe('bottom');
        await act(async () => { h().onDragEnd({ active: at('ch:general', 350), over }); });
        await settle();
        expect(drawn()).toEqual(['Lounge', 'general']);
    });

    it('a tall call is placed by its own row, the part in the hand, not by the middle of its names', async () => {
        await show([...world()[0]], [...world()[1]], { huddleCalls: { Lounge: [live('c1', 'Lounge', ['a', 'b', 'c'])] } });
        const h = () => dnd.props as Handlers, over = { id: 'ch:general', rect: { ...rect, top: 100, height: 32, bottom: 132 }, data: { current: {} }, disabled: false };
        await act(async () => { h().onDragStart({ active: at('ch:Lounge', 200, 300) }); });
        await act(async () => { h().onDragEnd({ active: at('ch:Lounge', 95, 300), over }); });
        await settle();
        expect(drawn()).toEqual(['Lounge', 'general']);
    });
});

describe('what redraws the list', () => {
    const text = [ch('general', 'text', null, 1000), ch('Lounge', 'huddle', null, 2000)], cats: CategoryInfo[] = [], calls = { Lounge: [live('c1', 'Lounge', ['a'])] };

    it('not the screen around it (new inline functions every time), and a click still runs the newest one', async () => {
        await show(text, cats, { huddleCalls: calls });
        const n = dnd.renders;
        const newest = vi.fn();
        await show(text, cats, { huddleCalls: calls, onSelectChannel: newest });
        await show(text, cats, { huddleCalls: { Lounge: [live('c1', 'Lounge', ['a', 'b'])] }, onSelectChannel: newest }); // somebody joined
        expect(dnd.renders).toBe(n);
        await press(host.querySelector('[data-channel-id="general"] [role="button"], [data-channel-id="general"]')!);
        expect(newest).toHaveBeenCalledTimes(1);
        expect(selected).not.toHaveBeenCalled();
    });

    it('a new channel does, and so does another language', async () => {
        await show(text, cats);
        let n = dnd.renders;
        await show([...text, ch('memes', 'text', null, 3000)], cats);
        expect(dnd.renders).toBeGreaterThan(n);
        n = dnd.renders;
        const { setActiveCatalog } = await import('../../i18n/core');
        await act(async () => { setActiveCatalog('de', {}); });
        expect(dnd.renders).toBeGreaterThan(n);
        await act(async () => { setActiveCatalog('en', {}); });
    });
});
