// @vitest-environment jsdom
/** The "Apps" row of a message's menu, from the server's answers to the row (contract §40.2). */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextMenuItem } from '../../../components/primitives/ContextMenu';

const api = vi.hoisted(() => ({ installs: vi.fn(), me: vi.fn(), release: vi.fn(), probe: vi.fn() }));
vi.mock('../../api', async (real) => ({ ...(await real<typeof import('../../api')>()), miniappsApi: api }));

import { invalidateInstall } from '../../runtime/installData';
import { dispatchMiniappWs } from '../../runtime/wsBus';
import { _resetMessageAppsForTests, appsMenuItem, LOAD_LIMIT_MS, messageApps, messageAppsLoading, prefetchMessageApps, refreshMessageApps, withAppsRow } from '../message/menu';
import { useAppsForMessage, type ChatForApps } from '../message/useAppsForMessage';

const SV = '33333333-3333-4333-8333-333333333333', CH = '11111111-1111-4111-8111-111111111111';
const OUT = '44444444-4444-4444-8444-444444444444', BAD = '55555555-5555-4555-8555-555555555555';
const row = (install_id: string, over: Record<string, unknown> = {}) => ({ install_id, channel_id: CH, app_id: 'auxcord.outpost', release_id: 'r1', capabilities: ['message.pick'], can_use: true, blocked: null, ...over });
const me = () => ({ app_id: 'auxcord.outpost', release_id: 'r1', actions: [], abilities_off: [], abilities_blocked: [], trust: { kind: 'sandboxed', approved_domains: [] } });
const release = { release_id: 'r1', app_id: 'auxcord.outpost', manifest: { name: 'App Outpost', kind: 'sandboxed', platforms: ['desktop'], capabilities: ['message.pick'], message_actions: [{ id: 'lab', label: 'Try it in Outpost' }] } };
const labels = (item: ContextMenuItem | null) => (item && 'submenu' in item ? item.submenu!.map((x) => ('label' in x ? x.label : '-')) : []);
const shownNow = () => labels(appsMenuItem(messageApps(SV), () => {}));
const settle = () => messageAppsLoading(SV);

beforeEach(() => {
    _resetMessageAppsForTests(); invalidateInstall();
    api.installs.mockReset().mockResolvedValue({ installs: [row(OUT)] });
    api.me.mockReset().mockImplementation(async () => me());
    api.release.mockReset().mockResolvedValue(release);
    api.probe.mockReset().mockResolvedValue({ enabled: true });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the message menu\'s apps', () => {
    it('an app that takes messages is offered once read', async () => {
        prefetchMessageApps('t', SV);
        await settle();
        expect(shownNow()).toEqual(['Try it in Outpost']);
    });

    it('a row without capabilities, or an app that cannot be read, hides no other app', async () => {
        api.installs.mockResolvedValue({ installs: [row('x', { capabilities: undefined }), row(BAD), row('y', { capabilities: null }), row(OUT)] });
        api.me.mockImplementation(async (_t: string, id: string) => { if (id === BAD) throw new Error('boom'); return me(); });
        prefetchMessageApps('t', SV);
        await settle();
        expect(shownNow()).toEqual(['Try it in Outpost']);
        expect(console.warn).toHaveBeenCalled();
    });

    it('a failed read is logged, and the next menu asks again', async () => {
        api.installs.mockRejectedValueOnce(new Error('offline'));
        prefetchMessageApps('t', SV);
        await settle();
        expect(console.warn).toHaveBeenCalled();
        prefetchMessageApps('t', SV);
        await settle();
        expect(shownNow()).toEqual(['Try it in Outpost']);
    });

    it('a read that hangs is given up, not waited on for ever', async () => {
        vi.useFakeTimers();
        api.me.mockImplementationOnce(() => new Promise(() => {}));
        prefetchMessageApps('t', SV);
        await vi.advanceTimersByTimeAsync(LOAD_LIMIT_MS + 1);
        expect(messageAppsLoading(SV)).toBeNull();
    });

    it('an app installed or updated after the channel was opened is read again at once', async () => {
        api.installs.mockResolvedValueOnce({ installs: [] });
        prefetchMessageApps('t', SV);
        await settle();
        expect(shownNow()).toEqual([]);
        refreshMessageApps(SV); // the server's channel list changed
        await settle();
        expect(shownNow()).toEqual(['Try it in Outpost']);
        api.installs.mockResolvedValueOnce({ installs: [] });
        dispatchMiniappWs('miniapp:install', { install_id: OUT });
        await settle();
        expect(shownNow()).toEqual([]);
    });

    it('a change during a read wins over that read', async () => {
        let old!: (v: unknown) => void;
        api.installs.mockImplementationOnce(() => new Promise((done) => { old = done; }));
        prefetchMessageApps('t', SV);
        const first = settle()!;
        refreshMessageApps(SV);
        old({ installs: [] });
        await first;
        expect(shownNow()).toEqual(['Try it in Outpost']);
    });

    it('the row is put in, replaced or taken out of an open menu', () => {
        const a: ContextMenuItem = { label: 'a', onSelect: () => {} }, z: ContextMenuItem = { label: 'z', onSelect: () => {} };
        const n: ContextMenuItem = { label: 'Apps', onSelect: () => {} }, m: ContextMenuItem = { label: 'Apps', onSelect: () => {} };
        expect(withAppsRow([a, z], null, n, a)).toEqual([a, n, z]);
        expect(withAppsRow([a, n, z], n, m, a)[1]).toBe(m);
        expect(withAppsRow([a, n, z], n, null, a)).toEqual([a, z]);
    });

    it('a menu opened while reading is filled in, for a member\'s message and a bot\'s post', async () => {
        let done!: (v: unknown) => void;
        api.installs.mockImplementationOnce(() => new Promise((d) => { done = d; }));
        let hook!: ReturnType<typeof useAppsForMessage>;
        const Probe = () => { hook = useAppsForMessage('t', { server_id: SV, channel_id: CH }); return null; };
        const root = createRoot(document.createElement('div'));
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        await act(async () => { root.render(React.createElement(Probe)); });
        await act(async () => {});
        const chat: ChatForApps = { messages: [{ id: 'm1', content: { type: 'text', text: 'hi' } }, { id: 'p1', content: { type: 'system' } }], objectUrls: {}, authorOf: () => ({ userId: null, name: 'x' }), expiresAt: () => null, notice: () => {} };
        const post = { id: 'p1', content: { type: 'text', text: 'from a bot' } };
        const [forMessage, , later] = hook;
        expect(forMessage(chat.messages[0], chat)).toBeNull();
        const a = later(chat.messages[0], chat)!, b = later(post, chat, () => post)!;
        done({ installs: [row(OUT)] });
        expect(labels(await a)).toEqual(['Try it in Outpost']);
        expect(labels(await b)).toEqual(['Try it in Outpost']);
        await act(async () => { root.unmount(); });
    });

    it('a post\'s menu is one of the row\'s live handlers, so a row that did not re-render still uses today\'s', () => {
        const src = readFileSync(resolve(__dirname, '../../../components/ChatPane.tsx'), 'utf8');
        expect(src.match(/openAppPostMenu, openUndeliveredMenu, retrySend/g)).toHaveLength(2);
    });
});
