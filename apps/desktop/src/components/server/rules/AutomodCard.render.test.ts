// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
    (window as unknown as { matchMedia: (q: string) => unknown }).matchMedia = (q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    });
});

const host = vi.hoisted(() => ({
    status: null as null | Record<string, unknown>,
    fail: null as null | unknown,
    flips: [] as Array<[string, boolean]>,
    synced: [] as Array<[string, boolean]>,
}));
vi.mock('../../../utils/rules/automodVerifierHost', () => ({
    fetchAutomodStatus: vi.fn(async () => { if (host.fail) throw host.fail; return host.status; }),
    setAutomodOnThisDevice: vi.fn(async (sid: string, on: boolean) => { host.flips.push([sid, on]); if (host.status) host.status.enabled_here = on; }),
    syncAutomodHere: vi.fn((sid: string, on: boolean) => { host.synced.push([sid, on]); }),
    onAutomodServersChanged: vi.fn(() => () => {}),
}));
const puts = vi.hoisted(() => [] as Array<{ url: string; body: unknown }>);
vi.mock('axios', () => ({
    default: { put: vi.fn(async (url: string, body: unknown) => { puts.push({ url, body }); return { data: {} }; }) },
}));

import { AutomodCard, AutomodInboxBar } from './AutomodCard';

const SID = '99999999-9999-4999-8999-999999999999';
let root: Root;
let el: HTMLDivElement;
beforeEach(() => {
    host.status = {
        available: true, enabled_here: false, my_devices: 0, verifier_devices: 1, waiting: 2,
        settings: { allow_kick_ban: false, bypass_action: 'delete_timeout', bypass_timeout_s: 3600 },
    };
    host.fail = null; host.flips.length = 0; host.synced.length = 0; puts.length = 0;
    el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
});
afterEach(() => { act(() => root.unmount()); el.remove(); document.body.innerHTML = ''; });

const flush = async () => { await act(async () => { await new Promise(r => setTimeout(r, 0)); }); };
async function render(node: React.ReactElement) { await act(async () => { root.render(node); }); await flush(); }

describe('Automod card', () => {
    it('owner: status sentence, this-device switch, bypass action + timeout, and the kick/ban switch', async () => {
        await render(React.createElement(AutomodCard, { serverId: SID, token: 't', isOwner: true }));
        expect(el.querySelector('[data-testid=automod-status]')!.textContent)
            .toBe('1 moderator device is running automod. 2 flagged messages are waiting for it.');
        expect(el.querySelector('[aria-label="Run automod on this device"]')).not.toBeNull();
        expect(el.querySelector('[aria-label="Let automod kick or ban"]')).not.toBeNull();
        expect(el.textContent).toContain('Time them out for');
        expect(el.querySelector('[data-testid=automod-kickban-readonly]')).toBeNull();
        expect(host.synced).toEqual([[SID, false]]);
    });

    it('a manager who is not the owner sees kick/ban as a sentence, never a switch', async () => {
        await render(React.createElement(AutomodCard, { serverId: SID, token: 't', isOwner: false }));
        expect(el.querySelector('[aria-label="Let automod kick or ban"]')).toBeNull();
        expect(el.querySelector('[data-testid=automod-kickban-readonly]')!.textContent).toBe('Automod may not kick or ban. Only the server owner can change that.');
    });

    it('turning kick/ban on saves PUT safety { mod: { automod: { allow_kick_ban } } }', async () => {
        await render(React.createElement(AutomodCard, { serverId: SID, token: 't', isOwner: true }));
        const sw = el.querySelector('[aria-label="Let automod kick or ban"]') as HTMLElement;
        await act(async () => { sw.click(); });
        await flush();
        expect(puts).toEqual([{ url: expect.stringContaining(`/servers/${SID}/safety`), body: { mod: { automod: { allow_kick_ban: true } } } }]);
    });

    it('the device switch goes through setAutomodOnThisDevice', async () => {
        await render(React.createElement(AutomodCard, { serverId: SID, token: 't', isOwner: false }));
        await act(async () => { (el.querySelector('[aria-label="Run automod on this device"]') as HTMLElement).click(); });
        await flush();
        expect(host.flips).toEqual([[SID, true]]);
    });

    it('hidden when automod is not available here (no tables yet) or the status call is refused', async () => {
        host.status = { ...host.status!, available: false };
        await render(React.createElement(AutomodCard, { serverId: SID, token: 't', isOwner: true }));
        expect(el.innerHTML).toBe('');
        host.fail = { response: { status: 403 } };
        await render(React.createElement(AutomodInboxBar, { serverId: SID, token: 't' }));
        expect(el.innerHTML).toBe('');
    });

    it('the Mod inbox bar shows the status and this device switch', async () => {
        await render(React.createElement(AutomodInboxBar, { serverId: SID, token: 't' }));
        expect(el.querySelector('[data-testid=automod-inbox-bar]')!.textContent).toContain('2 flagged messages are waiting for it.');
        await act(async () => { (el.querySelector('[aria-label="Run automod on this device while it’s open"]') as HTMLElement).click(); });
        await flush();
        expect(host.flips).toEqual([[SID, true]]);
    });
});
