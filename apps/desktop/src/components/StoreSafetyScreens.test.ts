// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => {
    // ClButton's module reads this at import time, and jsdom has none.
    (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} });
    return { calls: [] as string[], canSave: true, info: null as unknown };
});
import StoreLostScreen from './StoreLostScreen';
import { StoreSafetyHost } from './StoreSafetyHost';
import { _resetStoreSafetyForTest, storeLoaded, storeOpened, storeSafetyBridge } from '../utils/storeSafety';
import { OPEN_SETTINGS_EVENT } from '../utils/openSettingsRequest';

let root: Root;
let host: HTMLDivElement;
const say = (name: string, answer?: () => unknown) => async () => { h.calls.push(name); return answer?.(); };
beforeEach(() => {
    h.calls = [];
    h.canSave = true;
    h.info = { lost: false, space: false, notice: null, hold: null };
    (window as unknown as { electronAPI: unknown }).electronAPI = {
        relaunchApp: say('relaunch'),
        storeSafety: { info: async () => h.info, opened: async () => 'restart', loaded: async () => 'ok', retry: say('retry', () => h.canSave), accept: say('accept', () => h.canSave), seenNotice: say('seen'), releaseHold: say('release'), forget: say('forget'), showFolder: say('folder') },
    };
    _resetStoreSafetyForTest();
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => {
    act(() => { root.unmount(); });
    host.remove();
    (window as unknown as { electronAPI: unknown }).electronAPI = undefined;
});
const show = (el: React.ReactElement) => act(async () => { root.render(el); });
const press = async (name: string) => {
    const b = [...document.querySelectorAll('button')].find(x => x.textContent === name);
    if (!b) throw new Error(`no "${name}" in: ${[...document.querySelectorAll('button')].map(x => x.textContent).join(', ')}`);
    await act(async () => { b.click(); });
};

describe('StoreLostScreen', () => {
    it('goes on only after the choice is written down', async () => {
        await show(React.createElement(StoreLostScreen));
        await press('Sign in and restore a backup');
        expect(h.calls).toEqual(['accept', 'relaunch']);
    });
    it('says so when the choice could not be saved, and does not restart', async () => {
        h.canSave = false;
        await show(React.createElement(StoreLostScreen));
        await press('Sign in and restore a backup');
        expect(h.calls).toEqual(['accept']);
        expect(document.querySelector('[role=alert]')?.textContent).toMatch(/free space/);
        // Trying again needs nothing written.
        await press('Restart and try again');
        expect(h.calls).toEqual(['accept', 'retry', 'relaunch']);
    });
    it('with a full disk, trying again comes first', async () => {
        await show(React.createElement(StoreLostScreen, { space: true }));
        expect([...document.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Restart and try again', 'Sign in without it', 'Show the kept files']);
    });
});

describe('StoreSafetyHost', () => {
    it('is silent when nothing happened', async () => {
        await storeLoaded('ok', 1);
        await show(React.createElement(StoreSafetyHost, { signedIn: true }));
        expect(document.querySelector('[role=dialog]')).toBeNull();
    });
    it('says what may be missing until it is read', async () => {
        h.info = { lost: false, space: false, notice: { kind: 'restored', at: Date.parse('2026-12-28T09:41:00Z') }, hold: null };
        await storeLoaded('ok', 1);
        await show(React.createElement(StoreSafetyHost, { signedIn: true }));
        expect(document.body.textContent).toMatch(/Everything up to .*2026.* is here/);
        await press('OK');
        expect(h.calls).toEqual(['seen']);
        expect(document.querySelector('[role=dialog]')).toBeNull();
    });
    it('opens the backups, and does not offer that to someone who is signed out', async () => {
        h.info = { lost: false, space: false, notice: { kind: 'cut', at: null }, hold: null };
        await storeLoaded('ok', 1);
        await show(React.createElement(StoreSafetyHost, { signedIn: false }));
        expect([...document.querySelectorAll('button')].map(b => b.textContent)).toEqual(['OK']);
        await show(React.createElement(StoreSafetyHost, { signedIn: true }));
        const opened = vi.fn();
        window.addEventListener(OPEN_SETTINGS_EVENT, opened, { once: true });
        await press('Open backups');
        expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ pane: 'storage' });
    });
    it('blocks the app when the store is lost while it runs', async () => {
        await storeLoaded('ok', 1);
        await show(React.createElement(StoreSafetyHost, { signedIn: true }));
        await act(async () => { await storeOpened(storeSafetyBridge()!, true).catch(() => {}); });
        expect(document.body.textContent).toMatch(/nothing new can be saved here/);
        await press('Restart now');
        expect(h.calls).toEqual(['relaunch']);
    });
});
