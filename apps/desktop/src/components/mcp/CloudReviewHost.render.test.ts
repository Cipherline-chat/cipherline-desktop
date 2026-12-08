// @vitest-environment jsdom
/**
 * The CLOUD review host and the settings block, rendered for real (docs/plans/cloud-mcp.md section 8), with the cloud API and the renderer
 * pipeline mocked: a waiting change set opens the SAME review window (the gate: a second on screen, focus, trusted click), Apply claims -> applies
 * -> reports the result, a claim 409 toasts and goes away, Reject sends the reason, Esc keeps it waiting behind a pill, the WS poke refetches, a window not in front gets an OS notification. Then the "Use from ChatGPT or Claude on the web" card.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { createHash } from 'node:crypto';
import type { CloudApi, CloudChangeSet, CloudConnection } from '../../utils/mcpAssistant/cloudApi';
import type { McpExecEnvelope } from '../../utils/mcpAssistant/types';

const trust = vi.hoisted(() => ({ on: true }));
const toasts = vi.hoisted(() => [] as Array<{ kind?: string; message: string }>);
const clip = vi.hoisted(() => ({ writes: [] as string[] }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ push: (t: { kind?: string; message: string }) => { toasts.push(t); }, dismiss: () => undefined }) }));
vi.mock('./changeReviewModel', async (orig) => { const m = await orig<typeof import('./changeReviewModel')>(); return { ...m, isTrustedClick: (e: { isTrusted?: boolean }) => trust.on || m.isTrustedClick(e) }; });
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ userId: 'u1', token: 'tok' }) }));
vi.mock('../../utils/clipboard', () => ({ writeToClipboard: vi.fn(async (t: string) => { clip.writes.push(t); return true; }) }));
vi.mock('../../utils/mcpAssistant/wiring', () => ({ realBatchDeps: () => ({}) }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;

const { CloudReviewHost, notifyCloudReview } = await import('./CloudReviewHost');
const { CloudAiSettings } = await import('../settings/CloudAiSettings');
const { AI_CHANGE_SET_EVENT } = await import('../../utils/mcpAssistant/cloudEvents');
const h = React.createElement as (...a: any[]) => React.ReactElement;
let host: HTMLDivElement; let root: Root;

const SID = '11111111-1111-4111-8111-111111111111';
const A = '3f2a0000-0000-4000-8000-00000000000a';
const plan = {
    ops: [{ op: 'create_channel', ref: 'c:announcements', name: 'announcements', kind: 'text', category: null }],
    left_alone: [], matched: { roles: {}, categories: {}, channels: {}, menus: {}, automations: {} }, counts: { new_roles: 0, new_categories: 0, new_channels: 1, new_automations: 0, new_role_menus: 0, changed: 0, conflicts: 0, blocked: 0 }, warnings: [],
};
const cs = (over: Partial<CloudChangeSet> = {}): CloudChangeSet => ({
    id: A, connection_id: 'c1', client_name: 'ChatGPT', server_id: SID, new_server: false, note: 'Adding announcements',
    items: [{ key: 'channel:announcements', tool: 'upsert_channel', args: { server_id: SID, name: 'announcements' } }], requested_at: Date.now() - 1000, expires_at: Date.now() + 24 * 3600_000, ...over,
});
// The live channel layout read for the preview (a real request would leave jsdom); its use is covered by changeTree.test.ts and AiChangeReview.render.test.ts.
const loadLayout = async () => ({ categories: [], dividers: [] });
const planOk: McpExecEnvelope = { ok: true, data: { can_apply: true, problems: [], plan_fingerprint: 'p1.none', title: 'Changes', server_name: 'Raid Night', plan, warnings: [], filters: [], words: null, lockdown: null, dangerous: [], changes: 1 } };
const applyOk: McpExecEnvelope = { ok: true, data: { title: 'Changes', counts: { new_channels: 1 }, ref_map: {}, warnings: [], steps: { rules: 'none', cards_done: 0, cards_failed: 0, lockdown: 'none' }, server_id: SID } };

function cloud(list: CloudChangeSet[] = [cs()]) {
    const api = {
        listAwaiting: vi.fn(async () => list), claim: vi.fn(async () => list[0] ?? null), reject: vi.fn(async () => undefined), result: vi.fn(async () => undefined),
        release: vi.fn(async () => undefined), connections: vi.fn(async (): Promise<CloudConnection[]> => []), updateConnection: vi.fn(async () => undefined), disconnect: vi.fn(async () => undefined),
    } satisfies CloudApi;
    const deps = {
        plan: vi.fn(async (): Promise<McpExecEnvelope> => planOk), apply: vi.fn(async (): Promise<McpExecEnvelope> => applyOk),
        sha256Hex: async (s: string) => createHash('sha256').update(s).digest('hex'), sleep: async () => undefined,
    };
    return { api, deps };
}

const flush = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const text = () => document.body.textContent ?? '';
const btn = (needle: string) => [...document.body.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim().includes(needle)) as HTMLButtonElement | undefined;
const click = (needle: string) => { const b = btn(needle); if (!b) throw new Error(`no button "${needle}"`); act(() => { b.click(); }); };

beforeEach(() => {
    toasts.length = 0; clip.writes.length = 0; trust.on = true;
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.restoreAllMocks(); });

describe('CloudReviewHost', () => {
    it('shows a waiting change set in the review window: "<client> (web)", the code, the note marked unchecked; Apply waits a second', async () => {
        const { api, deps } = cloud();
        act(() => root.render(h(CloudReviewHost, { token: 'tok', userId: 'u1', api, deps, loadLayout })));
        await flush();
        expect(deps.plan).toHaveBeenCalledWith(expect.objectContaining({ change_set_id: A, server_id: SID, new_server: false, seq: 1 }));
        for (const s of ['Review changes', 'ChatGPT (web) wants to make 1 change to Raid Night', 'Your channels after this', 'announcementsNew', '(code 3F2A', 'Assistant’s note (not checked by Cipherline):']) expect(text()).toContain(s);
        expect(btn('Apply')!.disabled).toBe(true);
        click('Apply');
        expect(api.claim).not.toHaveBeenCalled();
    });

    it('Apply (after a second, focused, trusted): claim -> apply -> result; a success toast; the window closes', async () => {
        const { api, deps } = cloud();
        act(() => root.render(h(CloudReviewHost, { token: 'tok', userId: 'u1', api, deps, loadLayout })));
        await flush(); await flush(1300);
        click('Apply');
        await flush();
        expect(api.claim).toHaveBeenCalledWith(A);
        expect(deps.apply).toHaveBeenCalledWith(expect.objectContaining({ change_set_id: A, idempotency_key: `cs-${A}.1`, plan_fingerprint: 'p1.none', via: 'mcp' }));
        expect(api.result).toHaveBeenCalledWith(A, expect.objectContaining({ status: 'applied' }));
        expect(toasts.at(-1)).toMatchObject({ kind: 'success', message: 'ChatGPT’s changes were applied.' });
        expect(text()).not.toContain('Review changes');
    });

    it('a script-made click never applies', async () => {
        trust.on = false;
        const { api, deps } = cloud();
        act(() => root.render(h(CloudReviewHost, { token: 'tok', userId: 'u1', api, deps, loadLayout })));
        await flush(); await flush(1300);
        click('Apply');
        await flush();
        expect(api.claim).not.toHaveBeenCalled();
        expect(deps.apply).not.toHaveBeenCalled();
    });

    it('claim 409: a toast says another device handled it, nothing is applied, the window goes away', async () => {
        const { api, deps } = cloud();
        api.claim.mockRejectedValueOnce({ status: 409 });
        act(() => root.render(h(CloudReviewHost, { token: 'tok', userId: 'u1', api, deps, loadLayout })));
        await flush(); await flush(1300);
        click('Apply');
        await flush();
        expect(deps.apply).not.toHaveBeenCalled();
        expect(toasts.at(-1)?.message).toContain('already handled on another device');
        expect(text()).not.toContain('Review changes');
    });

    it('Reject sends the typed reason', async () => {
        const { api, deps } = cloud();
        act(() => root.render(h(CloudReviewHost, { token: 'tok', userId: 'u1', api, deps, loadLayout })));
        await flush();
        click('Reject');
        const input = document.querySelector('input[aria-label="Why you are rejecting this"]') as HTMLInputElement;
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        act(() => { set.call(input, 'wrong server'); input.dispatchEvent(new Event('input', { bubbles: true })); });
        click('Send rejection');
        await flush();
        expect(api.reject).toHaveBeenCalledWith(A, 'wrong server');
        expect(api.claim).not.toHaveBeenCalled();
        expect(text()).not.toContain('Review changes');
    });

    it('Esc keeps it waiting behind a pill (never a rejection); Review brings it back', async () => {
        const { api, deps } = cloud();
        act(() => root.render(h(CloudReviewHost, { token: 'tok', userId: 'u1', api, deps, loadLayout })));
        await flush();
        act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        await flush(400);
        expect(text()).not.toContain('Review changes');
        expect(document.querySelector('[data-testid="ai-cloud-review-waiting"]')?.textContent).toContain('waiting for your review');
        expect(api.reject).not.toHaveBeenCalled();
        click('Review');
        await flush();
        expect(text()).toContain('Review changes');
    });

    it('the ai:change_set poke (and a reconnect) refetches the waiting list', async () => {
        const { api, deps } = cloud([]);
        act(() => root.render(h(CloudReviewHost, { token: 'tok', userId: 'u1', api, deps, loadLayout })));
        await flush();
        expect(api.listAwaiting).toHaveBeenCalledTimes(1);
        act(() => { window.dispatchEvent(new CustomEvent(AI_CHANGE_SET_EVENT, { detail: { id: A, status: 'awaiting_approval' } })); });
        await flush();
        act(() => { window.dispatchEvent(new CustomEvent('cipherline:ws-connected')); });
        await flush();
        expect(api.listAwaiting).toHaveBeenCalledTimes(3);
    });

    it('signed out: nothing is fetched or shown', async () => {
        const { api, deps } = cloud();
        act(() => root.render(h(CloudReviewHost, { token: null, userId: null, api, deps, loadLayout })));
        await flush();
        expect(api.listAwaiting).not.toHaveBeenCalled();
        expect(text()).toBe('');
    });

    it('a review that arrives while Cipherline is not in front raises an OS notification (and never applies)', async () => {
        vi.spyOn(document, 'hasFocus').mockReturnValue(false);
        const notifShow = vi.fn(async () => undefined);
        const notifFlashTaskbar = vi.fn(async () => undefined);
        (window as unknown as { electronAPI?: unknown }).electronAPI = { notifShow, notifFlashTaskbar };
        const { api, deps } = cloud();
        act(() => root.render(h(CloudReviewHost, { token: 'tok', userId: 'u1', api, deps, loadLayout })));
        await flush(); await flush(1300);
        expect(notifShow).toHaveBeenCalledWith({ id: `ai-review-${A}`, title: 'AI changes to review', body: 'ChatGPT wants to make 1 change to Raid Night · Review', conv_id: '' });
        expect(notifFlashTaskbar).toHaveBeenCalled();
        expect(btn('Apply')!.disabled).toBe(true); // not focused: the gate holds
        expect(api.claim).not.toHaveBeenCalled();
    });

    it('notifyCloudReview does nothing when the window is in front', () => {
        const notifShow = vi.fn(async () => undefined);
        expect(notifyCloudReview({ change_set_id: A } as never, 'ChatGPT', { notifShow }, true)).toBe(false);
        expect(notifShow).not.toHaveBeenCalled();
    });
});

describe('CloudAiSettings: "Use from ChatGPT or Claude on the web"', () => {
    const conn = (over: Partial<CloudConnection> = {}): CloudConnection => ({ id: 'c1', client_name: 'Claude', created_at: Date.UTC(2026, 11, 1), last_used_at: Date.UTC(2026, 11, 6), server_scope: 'selected', server_ids: [SID], servers: [{ id: SID, name: 'Raid Night' }], ...over });

    it('shows the address with Copy, the steps for Claude and ChatGPT, and the connected assistants', async () => {
        const { api } = cloud();
        api.connections.mockResolvedValueOnce([conn(), conn({ id: 'c2', client_name: 'ChatGPT', server_scope: 'all', last_used_at: null })]);
        act(() => root.render(h(CloudAiSettings, { api, url: 'https://mcp.cipherline.chat/mcp' })));
        await flush();
        expect(document.querySelector('[data-testid="cloud-ai-url"]')?.textContent).toBe('https://mcp.cipherline.chat/mcp');
        click('Copy');
        await flush();
        expect(clip.writes).toEqual(['https://mcp.cipherline.chat/mcp']);
        expect(text()).toContain('Copied');
        expect(document.querySelector('[data-testid="cloud-ai-howto-claude"]')?.textContent).toContain('Add custom connector');
        expect(document.querySelector('[data-testid="cloud-ai-howto-chatgpt"]')?.textContent).toContain('Developer mode');
        const rows = [...document.querySelectorAll('[data-testid="cloud-ai-connection"]')].map((r) => r.textContent ?? '');
        expect(rows[0]).toContain('Servers: Raid Night');
        expect(rows[0]).toContain('Last used');
        expect(rows[1]).toContain('All servers you manage');
        expect(rows[1]).toContain('Not used yet');
    });

    it('Disconnect asks first, then removes the connection', async () => {
        const { api } = cloud();
        api.connections.mockResolvedValueOnce([conn()]);
        act(() => root.render(h(CloudAiSettings, { api, url: 'https://x/mcp' })));
        await flush();
        act(() => { (document.querySelector('button[aria-label="Disconnect Claude"]') as HTMLButtonElement).click(); });
        await flush();
        expect(text()).toContain('Disconnect Claude?');
        expect(api.disconnect).not.toHaveBeenCalled();
        const confirmBtn = [...document.querySelectorAll('button')].filter((b) => (b.textContent ?? '').trim() === 'Disconnect').at(-1)!;
        act(() => { confirmBtn.click(); });
        await flush();
        expect(api.disconnect).toHaveBeenCalledWith('c1');
        expect(document.querySelectorAll('[data-testid="cloud-ai-connection"]')).toHaveLength(0);
        expect(text()).toContain('Claude was disconnected');
    });

    it('loading, empty, error (with Try again) and not-available-yet states', async () => {
        const { api } = cloud();
        let resolve!: (v: CloudConnection[]) => void;
        api.connections.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
        act(() => root.render(h(CloudAiSettings, { api, url: 'https://x/mcp' })));
        expect(text()).toContain('Loading connected assistants');
        await act(async () => { resolve([]); });
        expect(document.querySelector('[data-testid="cloud-ai-empty"]')).toBeTruthy();

        api.connections.mockRejectedValueOnce({ status: 500 });
        click('Refresh');
        await flush();
        expect(text()).toContain('could not load your connected assistants');
        api.connections.mockResolvedValueOnce([conn()]);
        click('Try again');
        await flush();
        expect(document.querySelectorAll('[data-testid="cloud-ai-connection"]')).toHaveLength(1);

        act(() => root.unmount());
        root = createRoot(host);
        api.connections.mockRejectedValueOnce({ status: 404 });
        act(() => root.render(h(CloudAiSettings, { api, url: 'https://x/mcp' })));
        await flush();
        expect(document.querySelector('[data-testid="cloud-ai-unavailable"]')).toBeTruthy();
        expect(document.querySelector('[data-testid="cloud-ai-url"]')).toBeNull();
    });
});
