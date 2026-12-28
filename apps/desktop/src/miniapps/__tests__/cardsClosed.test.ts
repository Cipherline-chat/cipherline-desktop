// A tester can put an app card or an app link in an ordinary channel. Somebody apps are not open to gets one quiet line
// there: no app name, nothing to press.
// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { Miniapps } from '@cipherline/shared';

vi.hoisted(() => {
    // the theme code reads matchMedia as it loads
    window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});
const apps = vi.hoisted(() => ({ closed: true }));
vi.mock('../usable', () => ({ useAppsClosed: () => apps.closed, useMiniappsUsable: () => ({ enabled: false, canInstall: false }) }));

import { MiniappCardView } from '../cards/MiniappCardView';
import { AppLinkChip } from '../cards/AppLinkChip';
import { ToastProvider } from '../../contexts/ToastContext';

const CARD = { type: 'miniapp_card', install_id: 'inst1', app_id: 'cl.boardnight', title: 'Join my game in Table Flip', body: '', button: { label: 'Join', payload: '{}' }, server_id: 'srv1' };

function draw(node: React.ReactElement): HTMLElement {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const el = document.createElement('div');
    const root = createRoot(el);
    act(() => root.render(node));
    cleanup.push(() => act(() => root.unmount()));
    return el;
}
const cleanup: Array<() => void> = [];
afterEach(() => { cleanup.splice(0).forEach((f) => f()); apps.closed = true; });

describe('apps are not open to this account', () => {
    it('a card says nothing of the app and has nothing to press', () => {
        const el = draw(h(MiniappCardView, { content: CARD, serverId: 'srv1' }));
        expect(el.textContent).toBe('Apps are not available.');
        expect(el.querySelector('button')).toBeNull();
    });
    it('apps closing under a card already drawn swaps in the line instead of crashing the chat', () => {
        apps.closed = false;
        const el = document.createElement('div');
        const root = createRoot(el);
        cleanup.push(() => act(() => root.unmount()));
        const node = () => h(ToastProvider, null, h(MiniappCardView, { content: { ...CARD }, serverId: 'srv1' }));
        act(() => root.render(node()));
        expect(el.querySelector('button')).not.toBeNull();
        apps.closed = true;
        act(() => root.render(node()));
        expect(el.textContent).toBe('Apps are not available.');
    });
    it('an app link is the same quiet line', () => {
        const url = Miniapps.buildAppLink('abcdefgh12345678', 'Join my table', {});
        const el = draw(h(ToastProvider, null, h(AppLinkChip, { url, token: 't', currentServerId: null })));
        expect(el.textContent).toBe('Apps are not available.');
        expect(el.querySelector('button')).toBeNull();
    });
});
