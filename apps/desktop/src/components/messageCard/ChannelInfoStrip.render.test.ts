// @vitest-environment jsdom
/** The channel's pinned info card: nothing without one, loading / error / gone states, collapse, position, and Unpin only for managers. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Permissions } from '@cipherline/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({ matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;

const get = vi.fn();
const del = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), delete: (...a: unknown[]) => del(...a) } }));
const push = vi.fn();
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));
vi.mock('../../utils/openExternalLink', () => ({ openExternalLink: () => ({ ok: true }) }));

const { ChannelInfoStrip } = await import('./ChannelInfoStrip');
const { invalidateInfoCards } = await import('../../utils/infoCards');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const CH = '7d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f62';
const MSG = '9d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f64';
const cardContent = { client_msg_id: 'x', type: 'card', card: { title: 'Server rules', body: 'Be kind.' }, fallback_text: 'Server rules' };
const row = { id: MSG, epoch: 1, nonce_b64: 'n', ciphertext_b64: 'c', signature_b64: 's', sender_device_id: 'd' };

let root: Root; let host: HTMLDivElement;
let cards: unknown; let rows: unknown;
beforeEach(() => {
    get.mockReset(); del.mockReset(); push.mockReset(); invalidateInfoCards();
    cards = { pending_migration: false, cards: [{ channel_id: CH, message_id: MSG, position: 'top' }] };
    rows = [row];
    get.mockImplementation(async (url: string) => {
        if (/\/info-cards$/.test(url)) { if (cards instanceof Error) throw cards; return { data: cards }; }
        if (/\/messages$/.test(url)) { if (rows instanceof Error) throw rows; return { data: rows }; }
        throw new Error('unexpected GET ' + url);
    });
    (window as unknown as { electronAPI?: unknown }).electronAPI = { decryptChannelMessage: vi.fn(async () => JSON.stringify(cardContent)) };
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; delete (window as unknown as { electronAPI?: unknown }).electronAPI; });

const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
async function mount(over: Record<string, unknown> = {}) {
    await act(async () => { root.render(React.createElement(ChannelInfoStrip, { serverId: SID, channelId: CH, token: 'tok', myUserId: 'u1', perms: 0n, ...over } as never)); });
    await settle();
}
const q = (s: string) => document.querySelector<HTMLElement>(s);
const btn = (re: RegExp) => Array.from(document.querySelectorAll<HTMLElement>('button')).find(b => re.test(b.textContent ?? ''));

describe('ChannelInfoStrip', () => {
    it('shows nothing when the channel has no card', async () => {
        cards = { pending_migration: false, cards: [] };
        await mount();
        expect(q('[data-testid="channel-info-strip"]')).toBeNull();
    });
    it('shows nothing when the list cannot be read (a strip that is only an error is noise)', async () => {
        cards = new Error('down');
        await mount();
        expect(q('[data-testid="channel-info-strip"]')).toBeNull();
    });
    it('fetches the pinned message by id, decrypts it and draws it with the safe renderer', async () => {
        await mount();
        expect(q('[data-testid="cis-card"] .icard-title')?.textContent).toBe('Server rules');
        expect(get.mock.calls.some(c => /\/channels\/.+\/messages$/.test(String(c[0])) && (c[1] as { params: { ids: string } }).params.ids === MSG)).toBe(true);
    });
    it('uses a copy already on screen instead of fetching', async () => {
        await mount({ messages: [{ id: MSG, content: cardContent }] });
        expect(q('[data-testid="cis-card"]')).not.toBeNull();
        expect(get.mock.calls.some(c => /\/messages$/.test(String(c[0])))).toBe(false);
    });
    it('collapses and expands from the keyboard-reachable toggle', async () => {
        await mount();
        const t = q('.cis-toggle')!;
        expect(t.getAttribute('aria-expanded')).toBe('true');
        await act(async () => { t.click(); });
        expect(t.getAttribute('aria-expanded')).toBe('false');
        expect(q('[data-testid="cis-card"]')).toBeNull();
        expect(q('.cis-title')?.textContent).toBe('Server rules');
        await act(async () => { t.click(); });
        expect(q('[data-testid="cis-card"]')).not.toBeNull();
    });
    it('a bottom card is ordered after the feed', async () => {
        cards = { pending_migration: false, cards: [{ channel_id: CH, message_id: MSG, position: 'bottom' }] };
        await mount();
        expect(q('[data-testid="channel-info-strip"]')?.getAttribute('data-position')).toBe('bottom');
        expect(q('[data-testid="channel-info-strip"]')?.style.order).toBe('99');
    });
    it('a card this device cannot open yet says so and can try again', async () => {
        (window as unknown as { electronAPI: { decryptChannelMessage: unknown } }).electronAPI.decryptChannelMessage = vi.fn(async () => { throw new Error('no key'); });
        await mount();
        expect(q('[data-testid="cis-error"]')?.textContent).toMatch(/could not be opened/);
        (window as unknown as { electronAPI: { decryptChannelMessage: unknown } }).electronAPI.decryptChannelMessage = vi.fn(async () => JSON.stringify(cardContent));
        await act(async () => { btn(/Try again/)!.click(); });
        await settle();
        expect(q('[data-testid="cis-card"]')).not.toBeNull();
    });
    it('a deleted pinned message is hidden from members but shown (with Unpin) to managers', async () => {
        rows = [];
        await mount();
        expect(q('[data-testid="channel-info-strip"]')).toBeNull();
        await mount({ perms: Permissions.MANAGE_SERVER });
        expect(q('[data-testid="cis-error"]')?.textContent).toMatch(/is gone/);
        expect(btn(/Unpin info card/)).toBeTruthy();
    });
    it('members get no Unpin; managers get it, with a confirm, and the strip disappears after', async () => {
        await mount();
        expect(btn(/Unpin info card/)).toBeUndefined();
        await mount({ perms: Permissions.MANAGE_SERVER });
        del.mockResolvedValue({ data: { ok: true } });
        await act(async () => { btn(/Unpin info card/)!.click(); });
        expect(del).not.toHaveBeenCalled();
        await act(async () => { btn(/^Unpin$/)!.click(); });
        await settle();
        expect(String(del.mock.calls[0][0])).toContain(`/servers/${SID}/channels/${CH}/info-card`);
        expect(q('[data-testid="channel-info-strip"]')).toBeNull();
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
    });
    it('a failed unpin keeps the strip and tells the manager', async () => {
        await mount({ perms: Permissions.ADMINISTRATOR });
        del.mockRejectedValue(new Error('down'));
        await act(async () => { btn(/Unpin info card/)!.click(); });
        await act(async () => { btn(/^Unpin$/)!.click(); });
        await settle();
        expect(q('[data-testid="channel-info-strip"]')).not.toBeNull();
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
    });
});
