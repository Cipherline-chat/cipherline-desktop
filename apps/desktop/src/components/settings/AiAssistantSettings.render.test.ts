// @vitest-environment jsdom
/**
 * Settings -> Advanced -> "Connect an AI assistant" and the connection prompt, rendered for real: off by default, the plain-language
 * can / cannot list BEFORE anything is turned on, the config snippets, the kill switch, the per-server "No AI changes" switch, the
 * connection approval with its match code, and the connected pill with Disconnect.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { McpState } from '../../utils/mcpAssistant/types';

const get = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), isAxiosError: () => false } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ userId: 'u1', token: 'tok' }) }));
vi.mock('../../utils/clipboard', () => ({ writeToClipboard: vi.fn(async () => true) }));
vi.mock('../../utils/mcpAssistant/wiring', () => ({ startMcpExecutor: () => () => undefined }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

// matchMedia must exist before the cl primitives (clPhysics) are evaluated.
const { AiAssistantSettings } = await import('./AiAssistantSettings');
const { AiAssistantHost } = await import('../mcp/AiAssistantHost');
const h = React.createElement as (...a: any[]) => React.ReactElement;
let host: HTMLDivElement; let root: Root;

const SID = '11111111-1111-4111-8111-111111111111';
const base = (over: Partial<McpState> = {}): McpState => ({
    enabled: false, listening: false, error: null, notice: null, enabled_at: null, last_used_at: null, auto_off_at: null, pending: [], connected: [],
    no_ai_servers: [], remembered: [], claude_config_path: null, consents: [], last_outcome: null, reviews_waiting: 0, relay: { available: true, command: '/r/cipherline-mcp', args: ['--bridge-file', '/b/bridge.json'], bridge_file: '/b/bridge.json' },
    snippets: { claude_desktop: '{"mcpServers":{}}', claude_code: 'claude mcp add cipherline -- /r/cipherline-mcp', generic: '{"command":"/r/cipherline-mcp"}' },
    activity: [], tools: [], ...over,
});

function installApi(state: McpState) {
    let push: ((s: McpState) => void) | null = null;
    const api = {
        getState: vi.fn(async () => state), setEnabled: vi.fn(async () => state), bindAccount: vi.fn(async () => state), signedOut: vi.fn(async () => state),
        decide: vi.fn(async () => true), disconnect: vi.fn(async () => 1), setNoAiChanges: vi.fn(async () => state), execResult: vi.fn(async () => true),
        getReviews: vi.fn(async () => []), decideChangeSet: vi.fn(async () => ({ ok: true })), decideConsent: vi.fn(async () => true), forget: vi.fn(async () => state),
        writeClaudeConfig: vi.fn(async () => ({ ok: true, path: '/c/claude_desktop_config.json', backup: null, replaced: false })),
        onState: vi.fn((cb: (s: McpState) => void) => { push = cb; return () => { push = null; }; }), onReviews: vi.fn(() => () => undefined), onExec: vi.fn(() => () => undefined),
    };
    (window as unknown as { aiAssistant?: unknown }).aiAssistant = api;
    return { api, push: (s: McpState) => act(() => push?.(s)) };
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const text = () => document.body.textContent ?? '';
const clickText = (needle: string) => {
    const el = [...document.body.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(needle));
    if (!el) throw new Error(`no button "${needle}"`);
    act(() => { el.click(); });
};

beforeEach(() => {
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    get.mockReset(); get.mockResolvedValue({ data: [{ server_id: SID, name: 'Raid Night' }] });
    delete (window as unknown as { aiAssistant?: unknown }).aiAssistant;
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

describe('AiAssistantSettings', () => {
    it('without the desktop bridge it says so and offers nothing', async () => {
        act(() => root.render(h(AiAssistantSettings)));
        await flush();
        expect(text()).toContain('Only available in the Cipherline desktop app');
        expect(document.querySelector('button.clt, [role="switch"]')).toBeNull();
    });

    it('OFF by default: nothing is listed to paste, and turning it on first shows exactly what the assistant can and cannot do', async () => {
        const { api } = installApi(base());
        act(() => root.render(h(AiAssistantSettings)));
        await flush();
        expect(text()).not.toContain('claude mcp add');
        expect(api.setEnabled).not.toHaveBeenCalled();
        const toggle = document.querySelector('[aria-label="Connect an AI assistant"]') as HTMLElement;
        act(() => { toggle.click(); });
        await flush();
        expect(api.setEnabled).not.toHaveBeenCalled(); // asking first
        for (const s of ['It can', 'It cannot', 'Apply or approve anything itself', 'Kick, ban, warn', 'Read your messages', 'contents of custom word lists', 'password, login or keys', 'Propose changes', 'press Apply', '14 days']) expect(text()).toContain(s);
        clickText('Turn on');
        await flush();
        expect(api.setEnabled).toHaveBeenCalledWith(true, 'u1');
    });

    it('ON: status, auto-off date, the three config snippets, the kill switch, and the per-server No AI changes switch', async () => {
        const { api } = installApi(base({ enabled: true, listening: true, auto_off_at: Date.UTC(2026, 11, 20), no_ai_servers: [] }));
        act(() => root.render(h(AiAssistantSettings)));
        await flush();
        for (const s of ['Ready: no assistant connected', 'Turns itself off on', 'claude mcp add cipherline', '"mcpServers"', 'Claude Desktop', 'Other assistants', 'No AI changes', 'Raid Night']) expect(text()).toContain(s);
        expect(text()).not.toContain('bridge key');
        const noAi = document.querySelector(`[aria-label="No AI changes in Raid Night"]`) as HTMLElement;
        act(() => { noAi.click(); });
        expect(api.setNoAiChanges).toHaveBeenCalledWith(SID, true);
        clickText('Turn off and disconnect everything');
        await flush();
        expect(api.setEnabled).toHaveBeenCalledWith(false, 'u1');
    });

    it('a build without the relay says the connector is not included instead of showing a broken snippet', async () => {
        installApi(base({ enabled: true, listening: true, relay: { available: false, command: null, args: [], bridge_file: '/b' }, snippets: { claude_desktop: null, claude_code: null, generic: null } }));
        act(() => root.render(h(AiAssistantSettings)));
        await flush();
        expect(text()).toContain('does not include the assistant connector');
        expect(text()).not.toContain('claude mcp add');
    });

    it('shows who is connected with a Disconnect, the recent activity ("via AI assistant"), and a notice after an auto-off', async () => {
        const { api } = installApi(base({
            enabled: true, listening: true, connected: [{ id: 3, name: 'Claude Desktop', version: '1', code: 'K7Q2', since: 1, calls: 4 }],
            activity: [{ at: 1_800_000_000_000, via: 'ai_assistant', client: 'Claude Desktop', tool: 'read_audit_log', server_id: SID, outcome: 'ok' }],
        }));
        act(() => root.render(h(AiAssistantSettings)));
        await flush();
        expect(text()).toContain('Connected: Claude Desktop');
        expect(text()).toContain('read_audit_log');
        expect(text()).toContain('via AI assistant');
        clickText('Disconnect');
        expect(api.disconnect).toHaveBeenCalledWith('all');
    });

    it('after the feature turned itself off it says why', async () => {
        installApi(base({ notice: 'Turned off: no AI assistant used it for 14 days.' }));
        act(() => root.render(h(AiAssistantSettings)));
        await flush();
        expect(text()).toContain('Turned off: no AI assistant used it for 14 days.');
    });
});

describe('AiAssistantHost', () => {
    it('renders nothing at all while the feature is off', async () => {
        installApi(base());
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        expect(host.innerHTML).toBe('');
        expect(text()).toBe('');
    });

    it('binds the signed-in account to main', async () => {
        const { api } = installApi(base({ enabled: true }));
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        expect(api.bindAccount).toHaveBeenCalledWith('u1');
    });

    it('a pending connection shows the match code and what it can and cannot do; Deny refuses it, Allow approves it', async () => {
        const pending = { id: 7, name: 'Claude Desktop', version: '1.0', code: 'K7Q2', since: 1, calls: 0 };
        const { api } = installApi(base({ enabled: true, listening: true, pending: [pending] }));
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        for (const s of ['Let Claude Desktop connect?', 'K7Q2', 'cannot', 'propose', 'press Apply here, in Cipherline', 'kick, ban, warn', 'Remember this assistant for 30 days', 'If you did not just start an AI assistant, choose Deny']) expect(text()).toContain(s);
        clickText('Deny');
        expect(api.decide).toHaveBeenCalledWith(7, 'deny');
        clickText('Allow for this session');
        await flush();
        expect(api.decide).toHaveBeenCalledWith(7, 'allow');
    });

    it('while connected a pill says so and Disconnect drops every assistant', async () => {
        const { api } = installApi(base({ enabled: true, listening: true, connected: [{ id: 1, name: 'Claude Code', version: '2', code: 'AAAA', since: 1, calls: 0 }] }));
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        expect(text()).toContain('AI assistant connected: Claude Code');
        clickText('Disconnect');
        expect(api.disconnect).toHaveBeenCalledWith('all');
    });
});
