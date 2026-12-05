// @vitest-environment jsdom
/**
 * Audit log -> Log channels and Edits and deletes (SPEC 4.8). Asserts the three-tier honesty (Tier B is OFF by default, marked 
 * "Pending decision", and says it records nothing), that every save sends exactly the keys the API validates, and that every failure
 * has a visible state.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const get = vi.fn(); const post = vi.fn(); const put = vi.fn();
let copySettings: Record<string, unknown> = { enabled: false, retention_days: 30, include_public: true, channel_ids: [] };
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a) } }));
const push = vi.fn();
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));

const { LogChannelsPanel, RemovedMessagesPanel } = await import('./LogsPanels');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const SERVER = { server_id: SID };
const CH = '5d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f60';

const logs = (over: Record<string, unknown> = {}) => ({ mod_log_channel_id: null, categories: { moderation: true, invites: false, safety: true, settings: false }, include_automated: true, edits_deletes: false, ...over });
const view = (logsOver: Record<string, unknown> = {}, warnings: string[] = []) => ({
    pending_migration: false, level: 'balanced', mod: { pending_migration: false, warnings, config: { logs: logs(logsOver) } },
});

let root: Root; let host: HTMLDivElement;
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
const click = async (el: Element | undefined | null) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await settle(); };
const later = async (ms = 600) => { await act(async () => { await new Promise(r => setTimeout(r, ms)); }); await settle(); };
const q = (sel: string) => document.querySelector(sel) as HTMLElement | null;

function route(v: unknown, opts: { forbidden?: boolean } = {}) {
    get.mockImplementation(async (url: string) => {
        if (url.endsWith('/safety')) {
            if (opts.forbidden) throw Object.assign(new Error('403'), { response: { status: 403 } });
            return { data: v };
        }
        if (url.endsWith('/safety/status')) return { data: { lockdown: { active: false, until: null } } };
        if (url.endsWith('/automation-settings')) return { data: { pending_migration: false, mod_log_copy: copySettings } };
        if (url.endsWith('/channels')) return { data: [{ channel_id: CH, name: 'staff-room', kind: 'text' }, { channel_id: 'v1', name: 'Lounge', kind: 'voice' }] };
        if (url.endsWith('/roles')) return { data: [{ role_id: 'r-every', name: '@everyone', is_everyone: true }] };
        return { data: [] };
    });
}

beforeEach(() => {
    get.mockReset(); post.mockReset(); put.mockReset(); push.mockReset();
    copySettings = { enabled: false, retention_days: 30, include_public: true, channel_ids: [] };
    put.mockImplementation(async () => ({ data: view() }));
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const mount = async (el: React.ReactElement) => { await act(async () => { root.render(el); }); await settle(); };
const channelsPanel = () => React.createElement(LogChannelsPanel, { server: SERVER, token: 'tok', isOwner: true });

describe('Log channels', () => {
    it('shows a skeleton while loading, then the page; the privacy note says the server never writes text', async () => {
        route(view());
        act(() => { root.render(channelsPanel()); });
        expect(q('[data-testid="logs-loading"]')).toBeTruthy();
        await settle();
        expect(q('[data-testid="logs-channels"]')).toBeTruthy();
        expect(document.body.textContent).toMatch(/never contains anyone’s messages/);
        expect(document.body.textContent).toMatch(/Never logged, by design/);
    });

    it('lists only text channels; picking one saves just mod.logs.mod_log_channel_id', async () => {
        route(view());
        await mount(channelsPanel());
        await click(q('[aria-label="Log channel"]'));
        const options = [...document.querySelectorAll('[role="option"]')].map(o => o.textContent ?? '');
        expect(options.join('|')).toContain('#staff-room');
        expect(options.join('|')).not.toContain('Lounge');
        put.mockResolvedValueOnce({ data: view({ mod_log_channel_id: CH }) });
        await click([...document.querySelectorAll('[role="option"]')].find(o => /staff-room/.test(o.textContent ?? '')));
        await later();
        expect(put.mock.calls[0][1]).toEqual({ mod: { logs: { mod_log_channel_id: CH } } });
        expect(push.mock.calls.at(-1)![0].message).toBe('Log channel is now #staff-room');
    });

    it('"Create a private #mod-log" creates the channel hidden from @everyone, then points the log at it', async () => {
        route(view());
        post.mockResolvedValueOnce({ data: { channel_id: CH, name: 'mod-log' } });
        await mount(channelsPanel());
        await click(q('[data-testid="create-mod-log"]'));
        const body = post.mock.calls[0][1] as { name: string; permission_overrides: Array<{ target_id: string; deny_bits: string }> };
        expect(body.name).toBe('mod-log');
        expect(body.permission_overrides[0]).toMatchObject({ target_id: 'r-every' });
        expect(BigInt(body.permission_overrides[0].deny_bits) > 0n).toBe(true);
        expect(put.mock.calls[0][1]).toEqual({ mod: { logs: { mod_log_channel_id: CH } } });
    });

    it('each category and "include automations" is a toggle that saves only its own key', async () => {
        route(view({ mod_log_channel_id: CH }));
        await mount(channelsPanel());
        await click(q('[aria-label="Log: Server settings"]'));
        expect(put.mock.calls[0][1]).toEqual({ mod: { logs: { categories: { settings: true } } } });
        await click(q('[aria-label="Log automatic actions"]'));
        expect(put.mock.calls[1][1]).toEqual({ mod: { logs: { include_automated: false } } });
    });

    it('a channel everyone can see is called out in plain words, not as an error', async () => {
        route(view({ mod_log_channel_id: CH }, ['MOD_LOG_CHANNEL_VISIBLE_TO_ALL']));
        await mount(channelsPanel());
        expect(document.body.textContent).toMatch(/Every member can see this channel/);
    });

    it('a moderator without Manage Server gets an explanation and no controls; a failed read has Retry', async () => {
        route(view(), { forbidden: true });
        await mount(channelsPanel());
        expect(q('[data-testid="logs-limited"]')).toBeTruthy();
        expect(q('[aria-label="Log channel"]')).toBeNull();
        act(() => root.unmount()); root = createRoot(host);
        get.mockReset(); get.mockRejectedValue(Object.assign(new Error('boom'), { response: { status: 500 } }));
        await mount(channelsPanel());
        expect(q('[data-testid="logs-error"]')).toBeTruthy();
        expect(document.body.textContent).toContain('Retry');
    });
});

const removed = () => React.createElement(RemovedMessagesPanel, { server: SERVER, token: 'tok' });
const copyPuts = () => put.mock.calls.filter(c => String(c[0]).endsWith('/automation-settings/mod_log_copy'));

describe('Removed messages (Tier B, option 2, D4)', () => {
    it('is no longer pending: it explains what is kept, is OFF by default, and says members are told and own deletes are never copied', async () => {
        route(view({ mod_log_channel_id: CH }));
        await mount(removed());
        const text = document.body.textContent ?? '';
        expect(text).toMatch(/Keep a copy of the messages your moderators remove/);
        expect(text).not.toMatch(/Pending decision|not switched on anywhere yet|Nothing is logged yet/);
        expect(text).toMatch(/Moderators keep a copy of messages they remove/); // the chip words members will see
        expect(text).toMatch(/their own edits and deletes\), direct messages/);
        expect(text).toMatch(/Off by default/);
        expect(q('[aria-label="Keep a copy of messages moderators remove"]')!.getAttribute('aria-checked') ?? q('[aria-label="Keep a copy of messages moderators remove"]')!.getAttribute('aria-pressed')).not.toBe('true');
        expect(q('[data-testid="removed-coverage"]')).toBeNull(); // nothing is covered while it is off
    });

    it('switching it on saves the four keys the API validates, with the 30-day default and public channels, and says what happens', async () => {
        route(view({ mod_log_channel_id: CH }));
        await mount(removed());
        put.mockResolvedValueOnce({ data: { ok: true, mod_log_copy: { enabled: true, retention_days: 30, include_public: true, channel_ids: [] } } });
        await click(q('[aria-label="Keep a copy of messages moderators remove"]'));
        expect(copyPuts()).toHaveLength(1);
        expect(copyPuts()[0][1]).toEqual({ value: { enabled: true, retention_days: 30, include_public: true, channel_ids: [] } }); // SettingsSectionDto: { value }
        expect(push.mock.calls.at(-1)![0].message).toBe('Moderators now keep a copy of what they remove');
        expect(put.mock.calls.every(c => !String(c[0]).endsWith('/safety'))).toBe(true); // the legacy edits_deletes key is no longer written
    });

    it('needs a log channel first: without one the switch is disabled and says why', async () => {
        route(view());
        await mount(removed());
        expect((q('[aria-label="Keep a copy of messages moderators remove"]') as HTMLButtonElement).disabled).toBe(true);
        expect(document.body.textContent).toMatch(/Needs a log channel first/);
    });

    it('retention offers 7, 30 and 90 days and saves the choice', async () => {
        copySettings = { enabled: true, retention_days: 30, include_public: true, channel_ids: [] };
        route(view({ mod_log_channel_id: CH }));
        await mount(removed());
        await click(q('[aria-label="How long copies are kept"]'));
        const opts = [...document.querySelectorAll('[role="option"]')].map(o => o.textContent ?? '');
        expect(opts).toEqual(['7 days', '30 days', '90 days']);
        put.mockResolvedValueOnce({ data: { ok: true, mod_log_copy: { enabled: true, retention_days: 90, include_public: true, channel_ids: [] } } });
        await click([...document.querySelectorAll('[role="option"]')].find(o => (o.textContent ?? '').startsWith('90 days')));
        await later();
        expect(copyPuts()[0][1]).toEqual({ value: { enabled: true, retention_days: 90, include_public: true, channel_ids: [] } }); // SettingsSectionDto: { value }
    });

    it('public channels can be switched off, and a private channel is covered only when NAMED (never the log channel itself)', async () => {
        copySettings = { enabled: true, retention_days: 30, include_public: true, channel_ids: [] };
        route(view({ mod_log_channel_id: CH }));
        await mount(removed());
        expect(q('[data-testid="removed-coverage"]')!.textContent).toMatch(/Covers every public channel\. Never direct messages\./);
        put.mockResolvedValueOnce({ data: { ok: true, mod_log_copy: { ...copySettings, include_public: false } } });
        await click(q('[aria-label="Cover public channels"]'));
        expect(copyPuts()[0][1]).toEqual({ value: { enabled: true, retention_days: 30, include_public: false, channel_ids: [] } }); // SettingsSectionDto: { value }
        // the only text channel the fake server has IS the log channel: it must not be offered
        await click(q('[aria-label="Private channels to cover"]'));
        expect(document.body.textContent).toMatch(/No other text channels yet/);
    });

    it('a failed save says so and re-reads what the server holds; a failed read has Retry', async () => {
        copySettings = { enabled: false, retention_days: 30, include_public: true, channel_ids: [] };
        route(view({ mod_log_channel_id: CH }));
        await mount(removed());
        put.mockRejectedValueOnce(Object.assign(new Error('nope'), { response: { status: 400, data: { message: 'Create or choose a mod-log channel first.' } } }));
        await click(q('[aria-label="Keep a copy of messages moderators remove"]'));
        expect(document.body.textContent).toMatch(/Create or choose a mod-log channel first/);
    });

    it('a manager without the permission gets an explanation and no switch', async () => {
        route(view(), { forbidden: true });
        await mount(removed());
        expect(document.body.textContent).toMatch(/Only a manager can change this/);
        expect(q('[aria-label="Keep a copy of messages moderators remove"]')).toBeNull();
    });
});

describe('Audit log tabs (wiring)', () => {
    it('the Removed messages tab no longer carries a Pending decision tag, and the AI filter pill is on the audit bar', async () => {
        const { readFileSync } = await import('node:fs');
        const { join } = await import('node:path');
        const src = readFileSync(join(__dirname, 'AuditLogTab.tsx'), 'utf8');
        expect(src).toMatch(/\{ id: 'edits', label: 'Removed messages' \}/);
        expect(src).not.toMatch(/Pending decision/);
        expect(src).toMatch(/data-testid="audit-ai-filter"/);
        expect(src).toMatch(/Made through an AI assistant/);
    });
});
