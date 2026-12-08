// @vitest-environment jsdom
/**
 * The channel right-click "Notifications" submenu (owner 2026-12-07, "lets fix
 * all that"): this user's own level for one text channel — "<server level>
 * (server default)" / All Messages / @Mentions Only, the phone's "Notify me"
 * choices — on the REAL ServerChannelList in the REAL ContextMenu. The pick
 * goes up through onSetChannelNotif; the row's badge then reads that level
 * (offscreenUnread.channelBadgeKind, pinned in offscreenUnread.test.ts).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChannelInfo, ServerInfo } from '../../hooks/useServers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// clPhysics (pulled in by the component tree) reads matchMedia at import time.
vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
});

const { default: ServerChannelList } = await import('./ServerChannelList');

const SERVER = {
    server_id: 's1', name: 'Test', description: null, icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null,
    banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null, owner_user_id: 'u1', created_at: '',
} as ServerInfo;
const mk = (id: string, position: number, kind: 'text' | 'voice' = 'text'): ChannelInfo => ({
    channel_id: id, server_id: 's1', kind, name: id, topic: null, icon_emoji: null, icon_name: null,
    position, parent_category_id: null, active_call_session_id: null, member_limit: null, max_calls: null,
});
const CHANNELS = [mk('general', 0), mk('random', 1)];

type Props = Partial<React.ComponentProps<typeof ServerChannelList>>;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    document.body.innerHTML = '';
});

async function mount(props: Props) {
    await act(async () => {
        root.render(React.createElement(ServerChannelList, {
            server: SERVER, channels: CHANNELS, categories: [], loading: false,
            activeChannelId: null, onSelectChannel: () => {}, token: null, userId: null,
            ...props,
        }));
    });
}

/** Right-click a channel row, then open its "Notifications" flyout. */
async function openNotifications(channelId: string): Promise<HTMLButtonElement[]> {
    const row = host.querySelector<HTMLElement>(`[data-channel-id="${channelId}"]`)!;
    expect(row).not.toBeNull();
    await act(async () => {
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
    });
    const trigger = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find(b => b.textContent?.trim() === 'Notifications');
    expect(trigger, 'Notifications row in the channel menu').toBeTruthy();
    expect(trigger!.getAttribute('aria-haspopup')).toBe('menu');
    await act(async () => { trigger!.click(); });
    return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')];
}
const state = (items: HTMLButtonElement[]) => items.map(b => [b.textContent?.trim(), b.getAttribute('aria-checked')]);

describe('channel "Notifications" submenu', () => {
    it('offers server default (named by the server\'s level) / All Messages / @Mentions Only, default ticked', async () => {
        await mount({ serverNotifMode: 'mentions', onSetChannelNotif: () => {} });
        const items = await openNotifications('general');
        expect(state(items)).toEqual([
            ['@Mentions Only (server default)', 'true'],
            ['All Messages', 'false'],
            ['@Mentions Only', 'false'],
        ]);
    });

    it('ticks the channel\'s own level', async () => {
        await mount({ serverNotifMode: 'all', channelNotifPrefs: { general: 'mentions' }, onSetChannelNotif: () => {} });
        const items = await openNotifications('general');
        expect(state(items)).toEqual([
            ['All Messages (server default)', 'false'],
            ['All Messages', 'false'],
            ['@Mentions Only', 'true'],
        ]);
    });

    it('a pick goes up as (channel, level); server default clears it (null)', async () => {
        const onSet = vi.fn();
        await mount({ serverNotifMode: 'all', channelNotifPrefs: { random: 'all' }, onSetChannelNotif: onSet });
        let items = await openNotifications('random');
        await act(async () => { items[2].click(); });
        expect(onSet).toHaveBeenLastCalledWith('random', 'mentions');
        items = await openNotifications('random');
        await act(async () => { items[0].click(); });
        expect(onSet).toHaveBeenLastCalledWith('random', null);
        expect(onSet).toHaveBeenCalledTimes(2);
    });

    it('negative control: no onSetChannelNotif → no Notifications row (the mute rows stay)', async () => {
        await mount({});
        const row = host.querySelector<HTMLElement>('[data-channel-id="general"]')!;
        await act(async () => {
            row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
        });
        const labels = [...document.querySelectorAll('[role="menuitem"]')].map(b => b.textContent?.trim());
        expect(labels).toContain('Mute Channel');
        expect(labels).not.toContain('Notifications');
    });
});
