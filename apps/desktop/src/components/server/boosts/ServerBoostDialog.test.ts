// @vitest-environment jsdom
/** "Boost server" never leaves someone stuck: a failed load can be retried, and no spare boosts leads to buying. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
const get = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: vi.fn(), delete: vi.fn() } }));
vi.mock('./BuyBoostsDialog', () => ({ BuyBoostsDialog: () => createElement('div', { 'data-testid': 'buy' }) }));
const { ServerBoostDialog } = await import('./ServerBoostDialog');

const server = { enabled: true, boost_count: 0, level: 0, next_level_at: 2, app_limit: 2, apps_used: 0, storage_limit_bytes: 1e9, my_count: 0, my_movable: 0, my_ending: 0, ends_at: null, my_available: 0, boosters: [], announce_channel_id: null };
let root: Root; let host: HTMLDivElement;
const button = (re: RegExp) => [...document.querySelectorAll('button')].find(b => re.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
const mount = async () => { await act(async () => { root.render(createElement(ServerBoostDialog, { serverId: 's1', serverName: 'Alpha', token: 't', onClose: () => {} })); }); await act(async () => {}); };
beforeEach(() => { get.mockReset(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

describe('ServerBoostDialog', () => {
    it('no spare boosts: "Get boosts" works and there is no dead "Add a boost"', async () => {
        get.mockResolvedValue({ data: server });
        await mount();
        expect(button(/^Add a boost$/)).toBeUndefined();
        expect(button(/^Get boosts$/)!.disabled).toBe(false);
        await act(async () => { button(/^Get boosts$/)!.click(); });
        expect(document.querySelector('[data-testid="buy"]')).toBeTruthy();
    });

    it('a spare boost can be added', async () => {
        get.mockResolvedValue({ data: { ...server, my_available: 2 } });
        await mount();
        expect(button(/^Add a boost$/)!.disabled).toBe(false);
    });

    it('a failed load says so and can be tried again', async () => {
        get.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ data: server });
        await mount();
        expect(document.body.textContent).toContain('Could not load');
        await act(async () => { button(/^Try again$/)!.click(); });
        await act(async () => {});
        expect(button(/^Get boosts$/)).toBeTruthy();
    });
});
