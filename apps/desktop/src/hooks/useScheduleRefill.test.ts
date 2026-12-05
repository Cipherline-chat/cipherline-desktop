// @vitest-environment jsdom
/** server:schedule_refill -> this device tops the series up only when it holds the card; one run per series; stops listening on unmount. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const get = vi.fn(); const post = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) } }));
const mem = new Map<string, string>();
vi.mock('../utils/secureLocalStore', () => ({ secureLocalStore: { whenAccountReady: async () => {}, getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } } }));
vi.mock('../utils/channelSeal', () => ({ sealChannelContent: async () => ({ epoch: 1, nonce_b64: 'n', ciphertext_b64: 'c', signature_b64: 's' }) }));

const { useScheduleRefill } = await import('./useScheduleRefill');
const { SCHEDULE_REFILL_EVENT } = await import('../utils/modEvents');
const { sourceKey } = await import('../utils/scheduledMessages');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const CH = '7d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f62';
const SER = '9d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f64';

const Host: React.FC<{ token: string | null }> = ({ token }) => { useScheduleRefill(token, 'u1', 'dev1'); return null; };
let root: Root; let host: HTMLDivElement;
beforeEach(() => {
    get.mockReset(); post.mockReset(); mem.clear();
    get.mockResolvedValue({ data: { pending_migration: false, messages: [], series: [{ id: SER, channel_id: CH, cron: '0 9 * * *', tz: 'UTC', paused: false, remaining: 0 }] } });
    post.mockResolvedValue({ data: { ok: true, ids: [] } });
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const fire = async (detail: unknown) => { await act(async () => { window.dispatchEvent(new CustomEvent(SCHEDULE_REFILL_EVENT, { detail })); }); for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve(); }); };
const holdCard = () => mem.set(sourceKey('u1', SER), JSON.stringify({ v: 1, kind: 'series', server_id: SID, channel_id: CH, card: { title: 'Tip', body: '' }, cron: '0 9 * * *', tz: 'UTC', saved_at: 1 }));

describe('useScheduleRefill', () => {
    it('a device that holds the card seals the missing occurrences and posts the refill', async () => {
        holdCard();
        await act(async () => { root.render(React.createElement(Host, { token: 'tok' })); });
        await fire({ server_id: SID, schedule_id: SER, remaining: 3 });
        expect(post).toHaveBeenCalledTimes(1);
        expect(String(post.mock.calls[0][0])).toMatch(new RegExp(`series/${SER}/refill$`));
        expect((post.mock.calls[0][1] as { occurrences: unknown[] }).occurrences).toHaveLength(12);
    });
    it('a device without the card does nothing at all', async () => {
        await act(async () => { root.render(React.createElement(Host, { token: 'tok' })); });
        await fire({ server_id: SID, schedule_id: SER, remaining: 3 });
        expect(get).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
    });
    it('two events for one series at once make one refill', async () => {
        holdCard();
        await act(async () => { root.render(React.createElement(Host, { token: 'tok' })); });
        await act(async () => {
            const d = { server_id: SID, schedule_id: SER, remaining: 3 };
            window.dispatchEvent(new CustomEvent(SCHEDULE_REFILL_EVENT, { detail: d }));
            window.dispatchEvent(new CustomEvent(SCHEDULE_REFILL_EVENT, { detail: d }));
        });
        for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve(); });
        expect(post).toHaveBeenCalledTimes(1);
    });
    it('ignores a malformed event, and nothing runs when signed out or after unmount', async () => {
        holdCard();
        await act(async () => { root.render(React.createElement(Host, { token: 'tok' })); });
        await fire({ server_id: 'nope', schedule_id: SER, remaining: 3 });
        expect(get).not.toHaveBeenCalled();
        await act(async () => { root.render(React.createElement(Host, { token: null })); });
        await fire({ server_id: SID, schedule_id: SER, remaining: 3 });
        expect(get).not.toHaveBeenCalled();
        await act(async () => { root.render(React.createElement(Host, { token: 'tok' })); });
        await act(async () => { root.unmount(); });
        root = createRoot(host);
        await fire({ server_id: SID, schedule_id: SER, remaining: 3 });
        expect(get).not.toHaveBeenCalled();
    });
});
