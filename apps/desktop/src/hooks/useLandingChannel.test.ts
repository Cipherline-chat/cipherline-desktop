// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.fn();
vi.mock('../utils/landingChannel', async (orig) => ({ ...(await orig<typeof import('../utils/landingChannel')>()), fetchLandingChannelId: (...a: unknown[]) => fetchMock(...a) }));
import { useLandingChannel } from './useLandingChannel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const SID = 's1';
const L = '11111111-1111-4111-8111-111111111111'; // landing
const D = '22222222-2222-4222-8222-222222222222'; // the app's default pick
const P = '33333333-3333-4333-8333-333333333333'; // the member's own pick
const ch = (id: string) => ({ channel_id: id, server_id: SID, kind: 'text' });
const channels = { [SID]: [ch(D), ch(L), ch(P)] };

type Api = ReturnType<typeof useLandingChannel<ReturnType<typeof ch>>>;
function mount(initialActive: string | null) {
    const select = vi.fn();
    const api: { cur: Api | null } = { cur: null };
    const host = document.createElement('div');
    const root = createRoot(host);
    const View = ({ active }: { active: string | null }) => {
        api.cur = useLandingChannel({ token: 't', serverChannels: channels, activeChannelId: active, select });
        return null;
    };
    const render = (active: string | null) => act(async () => { root.render(React.createElement(View, { active })); });
    return { select, api, render, start: () => render(initialActive), stop: () => act(async () => root.unmount()) };
}
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

afterEach(() => { fetchMock.mockReset(); });

describe('useLandingChannel never overrides the member', () => {
    it('no click: lands them in the landing channel (after the app default pick)', async () => {
        let resolve!: (v: string) => void;
        fetchMock.mockReturnValue(new Promise<string>((r) => { resolve = r; }));
        const m = mount(null);
        await m.start();
        act(() => m.api.cur!.openLanding(SID));
        act(() => m.api.cur!.markAuto(D)); // the app's own default pick
        await m.render(D);
        await act(async () => { resolve(L); });
        await flush();
        expect(m.select).toHaveBeenCalledTimes(1);
        expect(m.select.mock.calls[0][0].channel_id).toBe(L);
        await m.stop();
    });

    it('clicked a channel before the landing resolved: stays on their pick', async () => {
        let resolve!: (v: string) => void;
        fetchMock.mockReturnValue(new Promise<string>((r) => { resolve = r; }));
        const m = mount(null);
        await m.start();
        act(() => m.api.cur!.openLanding(SID));
        await m.render(P); // the member picked P themselves (not marked auto)
        await act(async () => { resolve(L); });
        await flush();
        expect(m.select).not.toHaveBeenCalled();
        await m.stop();
    });

    it('clicked after the app default pick but before the landing resolved: still stays on their pick', async () => {
        let resolve!: (v: string) => void;
        fetchMock.mockReturnValue(new Promise<string>((r) => { resolve = r; }));
        const m = mount(null);
        await m.start();
        act(() => m.api.cur!.openLanding(SID));
        act(() => m.api.cur!.markAuto(D));
        await m.render(D);
        await m.render(P);
        await act(async () => { resolve(L); });
        await flush();
        expect(m.select).not.toHaveBeenCalled();
        await m.stop();
    });

    it('does nothing when no landing channel is set', async () => {
        fetchMock.mockResolvedValue(null);
        const m = mount(D);
        await m.start();
        act(() => m.api.cur!.openLanding(SID));
        await flush();
        expect(m.select).not.toHaveBeenCalled();
        await m.stop();
    });
});
