// @vitest-environment jsdom
/**
 * A focused text channel opens with Enter and Space, like the button it is (it used to do nothing: with the right to
 * manage channels the focus sat on the drag wrapper, without it the row could not be focused at all). Through the REAL
 * ServerChannelList and dnd-kit's own keyboard sensor: not while something is dragged, not for keys typed into something
 * inside the row, and Shift+Space still picks a channel up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChannelInfo, ServerInfo } from '../../hooks/useServers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
});
vi.mock('axios', async (importOriginal) => {
    const actual = await importOriginal<typeof import('axios')>();
    const ok = () => Promise.resolve({ data: [] });
    return { ...actual, default: { ...actual.default, get: ok, patch: ok, post: ok, put: ok, delete: ok } };
});

const { default: ServerChannelList } = await import('./ServerChannelList');
const { ALL_PERMISSIONS } = await import('@cipherline/shared');

const SERVER = {
    server_id: 's1', name: 'Test', description: null, icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null,
    banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null, owner_user_id: 'owner', created_at: '',
} as ServerInfo;
const ch = (id: string, position: number): ChannelInfo => ({
    channel_id: id, server_id: 's1', kind: 'text', name: id, topic: null, icon_emoji: null, icon_name: null,
    position, parent_category_id: null, active_call_session_id: null, member_limit: null, max_calls: null,
});
const CHANNELS = [ch('general', 1000), ch('random', 2000)];

let host: HTMLDivElement;
let root: Root;
const opened: string[] = [];
const mount = (manager: boolean) => act(async () => {
    root.render(React.createElement(ServerChannelList, {
        server: SERVER, channels: CHANNELS, categories: [], loading: false, activeChannelId: 'general',
        onSelectChannel: (c: ChannelInfo) => { opened.push(c.channel_id); }, token: 't',
        userId: manager ? 'owner' : 'member', myPermissions: manager ? ALL_PERMISSIONS : 0n as never,
    }));
});
const row = (id: string) => host.querySelector<HTMLElement>(`[data-channel-id="${id}"]`)!;
const wait = () => act(async () => { await new Promise(r => setTimeout(r, 20)); });
const press = async (el: Element, key: string, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true, ...init });
    await act(async () => { el.dispatchEvent(e); });
    await wait();
    return e;
};
/** The dragged row is drawn faded in its place. */
const dragged = (id: string) => (row(id).parentElement as HTMLElement).style.opacity === '0.35';

beforeEach(() => {
    opened.length = 0;
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    Element.prototype.scrollIntoView = () => {};
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe.each([['a member who manages channels', true], ['any other member', false]])('text channel rows, %s', (_who, manager) => {
    it('are one named tab stop each, the open one marked', async () => {
        await mount(manager);
        for (const id of ['general', 'random']) {
            expect(row(id).tabIndex).toBe(0);
            expect(row(id).getAttribute('role')).toBe('button');
            expect(row(id).textContent).toBe(id);
            // No second stop on the drag wrapper around it.
            expect(row(id).parentElement!.closest('[tabindex="0"]')).toBeNull();
        }
        expect(row('general').getAttribute('aria-current')).toBe('page');
        expect(row('random').hasAttribute('aria-current')).toBe(false);
    });

    it.each(['Enter', ' '])('open with %j once, and nothing is picked up', async (key) => {
        await mount(manager);
        row('random').focus();
        expect(document.activeElement).toBe(row('random'));
        expect((await press(row('random'), key)).defaultPrevented).toBe(true); // Space must not scroll the list
        await press(row('random'), key, { repeat: true });
        expect(opened).toEqual(['random']);
        expect(dragged('random')).toBe(false);
    });

    it('leave other keys, and keys typed into something inside the row (a name being edited), alone', async () => {
        await mount(manager);
        for (const key of ['a', 'Escape', 'Tab', 'ArrowDown']) await press(row('random'), key);
        const field = row('random').appendChild(document.createElement('input'));
        for (const key of ['Enter', ' ']) expect((await press(field, key)).defaultPrevented).toBe(false);
        field.remove();
        expect(opened).toEqual([]);
    });
});

describe('moving a channel with the keyboard', () => {
    it.each(['Enter', ' '])('Shift+Space picks it up, %j drops it, and neither opens it', async (key) => {
        await mount(true);
        row('random').focus();
        await press(row('random'), ' ', { shiftKey: true });
        expect(dragged('random')).toBe(true);
        await press(row('random'), key);
        expect(dragged('random')).toBe(false);
        expect(opened).toEqual([]);
        // The control: the same key opens it once the drag is over.
        await press(row('random'), key);
        expect(opened).toEqual(['random']);
    });

    it('Escape cancels it; someone who may not move channels picks nothing up', async () => {
        await mount(true);
        await press(row('random'), ' ', { shiftKey: true });
        await press(row('random'), 'Escape');
        expect(dragged('random')).toBe(false);
        await mount(false);
        await press(row('random'), ' ', { shiftKey: true });
        expect(dragged('random')).toBe(false);
    });

    it('the row says how', async () => {
        await mount(true);
        expect(document.getElementById(row('random').getAttribute('aria-describedby')!)!.textContent).toContain('Shift and Space');
    });
});
