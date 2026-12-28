// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
const tabs = { servers: false, apps: true, bots: true };
vi.mock('../../utils/secureLocalStore', () => ({
    default: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, whenAccountReady: () => Promise.resolve() },
}));
vi.mock('../discover/store/useStoreTabs', () => ({ useStoreTabs: () => tabs }));
vi.mock('./AppsAnnouncementDialog', () => ({
    AppsAnnouncementDialog: (p: { onBrowse: (t: 'bots') => void }) =>
        React.createElement('button', { id: 'aan', onClick: () => p.onBrowse('bots') }),
}));

import { AppsAnnouncementHost, APPS_ANNOUNCE_DELAY_MS } from './AppsAnnouncementHost';
import { OPEN_DISCOVER_EVENT } from '../../utils/openDiscover';
import { __resetSpotlight } from '../../utils/spotlight';

let root: Root;
let el: HTMLDivElement;
const mount = async (enabled = true) => {
    await act(async () => { root.render(React.createElement(AppsAnnouncementHost, { token: 't', enabled })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(APPS_ANNOUNCE_DELAY_MS + 50); });
};
const shown = () => !!el.querySelector('#aan');

beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    store.clear(); tabs.apps = true; tabs.bots = true; __resetSpotlight();
    el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
});
afterEach(() => { act(() => root.unmount()); el.remove(); vi.useRealTimers(); });

describe('AppsAnnouncementHost', () => {
    it('shows once to someone who updated, and Browse opens Discover', async () => {
        store.set('cipherline_whats_new_seen', '0.2.7');
        const seen: unknown[] = [];
        const on = (e: Event) => seen.push((e as CustomEvent).detail);
        window.addEventListener(OPEN_DISCOVER_EVENT, on);
        await mount();
        expect(shown()).toBe(true);
        expect(store.get('cipherline_apps_announce')).toBe('done');
        await act(async () => { (el.querySelector('#aan') as HTMLButtonElement).click(); });
        expect(seen).toEqual([{ tab: 'bots' }]);
        expect(shown()).toBe(false);
        window.removeEventListener(OPEN_DISCOVER_EVENT, on);
    });
    it('never shows on a fresh install', async () => {
        await mount();
        expect(shown()).toBe(false);
    });
    it('waits while apps and bots are not open to the account', async () => {
        store.set('cipherline_whats_new_seen', '0.2.7');
        tabs.bots = false;
        await mount();
        expect(shown()).toBe(false);
        expect(store.get('cipherline_apps_announce')).toBe('pending');
    });
    it('waits for a calm moment', async () => {
        store.set('cipherline_whats_new_seen', '0.2.7');
        await mount(false);
        expect(shown()).toBe(false);
    });
});
