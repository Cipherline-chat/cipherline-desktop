// @vitest-environment jsdom
/**
 * Unread marks while an in-chat app is open (owner 2026-12-24): "It should always match how it always looks, which is
 * channel dot on the right side in every scenario." The channel whose chat the app covers is a row like any other; it
 * used to keep a lit icon and lose its dot. On the REAL ServerChannelList, with the real app store.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChannelInfo, ServerInfo } from '../../hooks/useServers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
});

const { default: ServerChannelList } = await import('./ServerChannelList');
const { miniappsStore } = await import('../../miniapps/store');

const SERVER = {
    server_id: 's1', name: 'Test', description: null, icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null,
    banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null, owner_user_id: 'u1', created_at: '',
} as ServerInfo;
const mk = (id: string, position: number): ChannelInfo => ({
    channel_id: id, server_id: 's1', kind: 'text', name: id, topic: null, icon_emoji: null, icon_name: null,
    position, parent_category_id: null, active_call_session_id: null, member_limit: null, max_calls: null,
});
const APP = { installId: 'i1', serverId: 's1', channelId: 'c-app', appId: 'cl.boardnight', shape: 'text' as const };

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
    miniappsStore.reset();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    miniappsStore.reset();
});
/** `general` is the open channel; both channels have the same news. */
const mount = (over: { unread?: number; mentions?: number; mode?: 'all' | 'mentions' }) => act(async () => {
    const both = (n = 0): Record<string, number> => (n ? { general: n, random: n } : {});
    root.render(React.createElement(ServerChannelList, {
        server: SERVER, channels: [mk('general', 0), mk('random', 1)], categories: [], loading: false,
        activeChannelId: 'general', onSelectChannel: () => {}, token: null, userId: null,
        unreadCounts: both(over.unread), mentionCounts: both(over.mentions), serverNotifMode: over.mode ?? 'all',
    }));
});
const row = (id: string) => host.querySelector<HTMLElement>(`[data-channel-id="${id}"]`)!;
/** A row without what differs by channel, so two rows can be compared. */
const look = (id: string) => { const r = row(id).cloneNode(true) as HTMLElement; return r.outerHTML.split(id).join('X'); };

describe('the channel behind an open app', () => {
    it.each([
        ['counted unread', { unread: 3 }],
        ['a mention', { unread: 1, mentions: 1 }],
        ['a quiet dot (mentions only)', { unread: 2, mode: 'mentions' as const }],
        ['nothing new', {}],
    ])('looks exactly like every other channel: %s', async (_name, news) => {
        miniappsStore.openStage(APP);
        await mount(news);
        expect(look('general')).toBe(look('random'));
        expect(row('general').querySelector('svg')!.getAttribute('class')).toContain('text-cl-faint');
        expect(row('general').hasAttribute('data-unread-anchor')).toBe('unread' in news);
    });

    it('is the open channel again once its chat is beside the app, or the app is closed', async () => {
        miniappsStore.openStage(APP);
        await mount({ unread: 3 });
        await act(async () => { miniappsStore.showCompanion('s1'); });
        expect(row('general').className).toContain('cl-row-active');
        expect(row('general').hasAttribute('data-unread-anchor')).toBe(false);
        await act(async () => { miniappsStore.hideCompanion(); });
        expect(row('general').className).not.toContain('cl-row-active');
        await act(async () => { miniappsStore.closeStage(); });
        expect(row('general').className).toContain('cl-row-active');
    });

    it('stays the open channel with a side panel app', async () => {
        miniappsStore.openStage({ ...APP, shape: 'panel' });
        await mount({ unread: 3 });
        expect(row('general').className).toContain('cl-row-active');
        expect(row('general').hasAttribute('data-unread-anchor')).toBe(false);
    });
});

describe('Dashboard counts what arrives behind an app', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/Dashboard.tsx'), 'utf8');
    it('asks whether the chat is on screen wherever it decides that a message is being read', () => {
        for (const field of ['activeChannelId', 'isActiveConversation', 'active_conv_id']) {
            const uses = src.match(new RegExp(`${field}: (?:onScreen\\()?activeChannelRef\\.current.*`, 'g')) ?? [];
            expect(uses.length, field).toBeGreaterThan(0);
            for (const u of uses) expect(u).toContain('onScreen(activeChannelRef.current)');
        }
    });
});
