// @vitest-environment jsdom
/**
 * Channel search reaches past the loaded messages: the drop-down offers "Search older
 * messages", pulls one older page per press, and says so when there is nothing older.
 * Also pins the wiring that makes Home rows and search results land ON the message
 * (owner 2026-12-19).
 */
import { describe, it, expect, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.hoisted(() => {
    (window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({
        matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
    });
});
import { ChannelMessageSearch } from './ChannelMessageSearch';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

const type = (input: HTMLInputElement, v: string) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('ChannelMessageSearch — Search older messages', () => {
    it('shows the footer, loads one older page per press, then reports the whole channel', async () => {
        const answers: Array<'loaded' | 'none'> = ['loaded', 'none'];
        const onSearchOlder = vi.fn(async () => answers.shift() ?? 'none');
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        await act(async () => {
            root.render(React.createElement(ChannelMessageSearch, {
                channelId: 'c1', messages: [{ id: 'm1', sender_user_id: 'u', text: 'hello world', created_at: '2026-01-01' }],
                onJumpToMessage: () => {}, onSearchOlder,
            }));
        });
        await act(async () => { type(host.querySelector('input')!, 'hello'); });
        expect(host.textContent).toContain('Searching loaded messages only.');
        const btn = () => Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Search older messages'));
        await act(async () => { btn()!.click(); });
        expect(onSearchOlder).toHaveBeenCalledTimes(1);
        expect(btn()).toBeTruthy(); // more may remain
        await act(async () => { btn()!.click(); });
        expect(onSearchOlder).toHaveBeenCalledTimes(2);
        expect(host.textContent).toContain('Searched the whole channel.');
        expect(btn()).toBeUndefined();
        await act(async () => { root.unmount(); });
    });
    it('without a loader it stays a loaded-only search (no footer)', async () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        await act(async () => {
            root.render(React.createElement(ChannelMessageSearch, { channelId: 'c1', messages: [], onJumpToMessage: () => {} }));
        });
        await act(async () => { type(host.querySelector('input')!, 'x'); });
        expect(host.textContent).not.toContain('Search older messages');
        await act(async () => { root.unmount(); });
    });
});

describe('wiring: land ON the message', () => {
    const dash = src('Dashboard.tsx');
    const chat = src('ChatPane.tsx');
    it('Home DM/group rows and server rows go through the unread-jump openers', () => {
        expect(dash).toContain("openHomeConversation({ id: conv.id");
        expect(dash).toContain('if (openHomeServerAtMessage(serverId)) return;');
        expect(dash).toContain('pickUnreadJumpTarget(');
        expect(dash).toContain('setPendingChannelJump({ channelId: ch.channel_id, messageId: target');
    });
    it('search: filter click jumps, the bars can load older history', () => {
        expect(chat).toContain('onFeedClickWhileSearching');
        expect(chat).toContain('searchOlderRef.current = async');
        expect(dash).toContain('searchOlderRef={searchOlderRef}');
        expect(dash).toContain('onClearChatSearch={() => setChatSearch(\'\')}');
        expect(src('server/ServerContextPanel.tsx')).toContain('onSearchOlder={onSearchOlder}');
    });
});
