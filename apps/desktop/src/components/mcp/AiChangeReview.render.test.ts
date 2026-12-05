// @vitest-environment jsdom
/**
 * The "Review changes" window for an AI assistant's proposal, rendered for real (docs/plans/mod-phase5c-mcp.md): plain-language rows, the
 * assistant's note labelled as unchecked, red items that need their own tick, custom words shown to the user only, the Apply gate (a second on
 * screen, window focused, trusted click), reject with a reason, Esc hides without answering, a re-plan after a conflict starts the gate over,
 * the consent prompt, remembered assistants and one-click Claude Desktop config.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { McpReview, McpState } from '../../utils/mcpAssistant/types';

const trust = vi.hoisted(() => ({ on: false }));
const toasts = vi.hoisted(() => [] as Array<{ kind?: string; message: string }>);
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ push: (t: { kind?: string; message: string }) => { toasts.push(t); }, dismiss: () => undefined }) }));
vi.mock('axios', () => ({ default: { get: vi.fn(async () => ({ data: [{ server_id: '11111111-1111-4111-8111-111111111111', name: 'Raid Night' }] })), isAxiosError: () => false } }));
// jsdom never produces trusted events (isTrusted is always false for a synthesized click), which is exactly what the gate relies on in a real window.
vi.mock('./changeReviewModel', async (orig) => { const m = await orig<typeof import('./changeReviewModel')>(); return { ...m, isTrustedClick: (e: { isTrusted?: boolean }) => trust.on || m.isTrustedClick(e) }; });
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ userId: 'u1', token: 'tok' }) }));
vi.mock('../../utils/clipboard', () => ({ writeToClipboard: vi.fn(async () => true) }));
vi.mock('../../utils/mcpAssistant/wiring', () => ({ startMcpExecutor: () => () => undefined }));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;

const { AiAssistantHost } = await import('./AiAssistantHost');
const { AiAssistantSettings } = await import('../settings/AiAssistantSettings');
const { applyBlockedReason, viewOf, APPLY_DELAY_MS } = await import('./changeReviewModel');
const h = React.createElement as (...a: any[]) => React.ReactElement;
let host: HTMLDivElement; let root: Root;

const SID = '11111111-1111-4111-8111-111111111111';
const FP = 'a'.repeat(64);
const state = (over: Partial<McpState> = {}): McpState => ({
    enabled: true, listening: true, error: null, notice: null, enabled_at: 1, last_used_at: 1, auto_off_at: null, pending: [], connected: [{ id: 1, name: 'Claude Desktop', version: '1', code: 'K7Q2', since: 1, calls: 1 }],
    no_ai_servers: [], remembered: [], claude_config_path: null, consents: [], last_outcome: null, reviews_waiting: 0,
    relay: { available: true, command: '/r/cipherline-mcp', args: ['--bridge-file', '/b/bridge.json'], bridge_file: '/b/bridge.json' }, snippets: { claude_desktop: '{}', claude_code: 'x', generic: '{}' }, activity: [], tools: [], ...over,
});
const plan = {
    ops: [
        { op: 'create_channel', ref: 'c:announcements', name: 'announcements', kind: 'text', category: null },
        { op: 'update_role', ref: 'r:mods', id: 'x', name: 'Mods', fields: [{ field: 'permissions', from: ['SEND_MESSAGES'], to: ['SEND_MESSAGES', 'KICK_MEMBERS'] }] },
    ],
    left_alone: [], matched: { roles: {}, categories: {}, channels: {}, menus: {}, automations: {} }, counts: { new_roles: 0, new_categories: 0, new_channels: 1, new_automations: 0, new_role_menus: 0, changed: 1, conflicts: 0, blocked: 0 }, warnings: [],
};
const review = (over: Partial<McpReview> = {}, payload: Record<string, unknown> = {}): McpReview => ({
    change_set_id: '22222222-2222-4222-8222-222222222222', session_id: 1, client: 'Claude Desktop', code: 'K7Q2', server_id: SID, new_server: false, note: 'Adding an announcements channel',
    payload: { can_apply: true, problems: [], plan_fingerprint: 'p1', title: 'Changes proposed by an AI assistant', server_name: 'Raid Night', plan, warnings: [], filters: [], words: null, lockdown: null, dangerous: [], changes: 2, ...payload },
    fingerprint: FP, requested_at: Date.now(), expires_at: Date.now() + 9 * 60_000, seq: 1, replanned: false, item_count: 2, ...over,
});

function install(st: McpState, reviews: McpReview[] = []) {
    let pushState: ((s: McpState) => void) | null = null;
    let pushReviews: ((r: McpReview[]) => void) | null = null;
    const api = {
        getState: vi.fn(async () => st), setEnabled: vi.fn(async () => st), bindAccount: vi.fn(async () => st), signedOut: vi.fn(async () => st), decide: vi.fn(async () => true), disconnect: vi.fn(async () => 1),
        setNoAiChanges: vi.fn(async () => st), execResult: vi.fn(async () => true), getReviews: vi.fn(async () => reviews), decideChangeSet: vi.fn(async () => ({ ok: true })),
        decideConsent: vi.fn(async () => true), forget: vi.fn(async () => st), writeClaudeConfig: vi.fn(async () => ({ ok: true as const, path: '/c/claude_desktop_config.json', backup: '/c/b', replaced: false })),
        onState: vi.fn((cb: (s: McpState) => void) => { pushState = cb; return () => { pushState = null; }; }),
        onReviews: vi.fn((cb: (r: McpReview[]) => void) => { pushReviews = cb; return () => { pushReviews = null; }; }), onExec: vi.fn(() => () => undefined),
    };
    (window as unknown as { aiAssistant?: unknown }).aiAssistant = api;
    return { api, pushState: (s: McpState) => act(() => pushState?.(s)), pushReviews: (r: McpReview[]) => act(() => pushReviews?.(r)) };
}

const flush = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const text = () => document.body.textContent ?? '';
const btn = (needle: string) => [...document.body.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim().includes(needle)) as HTMLButtonElement | undefined;
const click = (needle: string) => { const b = btn(needle); if (!b) throw new Error(`no button "${needle}"`); act(() => { b.click(); }); };
const applyBtn = () => btn('Apply') as HTMLButtonElement;

beforeEach(() => { toasts.length = 0; trust.on = true; host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); delete (window as unknown as { aiAssistant?: unknown }).aiAssistant; vi.spyOn(document, 'hasFocus').mockReturnValue(true); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.restoreAllMocks(); });

describe('changeReviewModel', () => {
    it('reads the payload defensively: wrong types become empty, never a crash', () => {
        const v = viewOf(review({}, { plan: 'nope', filters: [{ text: 5 }, { text: 'ok', kind: 'add' }, { text: 'bad', kind: 'wat' }], words: 7, dangerous: [1, 'x'], summary: [], changes: 'many', problems: null }));
        expect(v.plan).toBeNull();
        expect(v.filters).toEqual([{ text: 'ok', kind: 'add', red: false }]);
        expect(v.words).toBeNull();
        expect(v.dangerous).toEqual(['x']);
        expect(v.summary).toBeNull();
        expect(v.problems).toEqual([]);
        expect(v.headline).toContain('Claude Desktop wants to make');
    });

    it('the headline names the assistant (self-reported), the count and the server; a new server says so', () => {
        expect(viewOf(review()).headline).toBe('Claude Desktop wants to make 2 changes to Raid Night');
        expect(viewOf(review({ new_server: true }, { new_server_name: 'Game Night', server_name: null, changes: 1 })).headline).toBe('Claude Desktop wants to make 1 change to a new server called Game Night');
    });

    it('Apply is blocked until: it can apply, a second has passed, the window is focused, every red row is ticked, and nothing is busy', () => {
        const v = viewOf(review({}, { dangerous: ['A', 'B'] }));
        const ok = { visibleForMs: APPLY_DELAY_MS, focused: true, ticked: 2, busy: false };
        expect(applyBlockedReason(v, ok)).toBeNull();
        expect(applyBlockedReason(v, { ...ok, visibleForMs: APPLY_DELAY_MS - 1 })).toMatch(/moment to read/);
        expect(applyBlockedReason(v, { ...ok, focused: false })).toMatch(/Click this window/);
        expect(applyBlockedReason(v, { ...ok, ticked: 1 })).toMatch(/Tick the 1 red item\b/);
        expect(applyBlockedReason(v, { ...ok, ticked: 0 })).toMatch(/Tick the 2 red items/);
        expect(applyBlockedReason(v, { ...ok, busy: true })).toBe('Working…');
        expect(applyBlockedReason(viewOf(review({}, { can_apply: false })), ok)).toMatch(/can’t be applied/);
    });
});

describe('the review window', () => {
    it('shows every change in words, the assistant\'s note marked as NOT checked, and the code; Apply starts disabled (a stray Enter cannot apply)', async () => {
        const { api } = install(state(), [review()]);
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        for (const s of ['Review changes', 'Claude Desktop wants to make 2 changes to Raid Night', 'Add #announcements', 'Change the role Mods', 'gains kick members', 'Assistant’s note (not checked by Cipherline):', 'Adding an announcements channel', '(code K7Q2)']) expect(text()).toContain(s);
        expect(applyBtn().disabled).toBe(true);
        click('Apply'); // disabled: nothing happens
        expect(api.decideChangeSet).not.toHaveBeenCalled();
    });

    it('after a second on screen with the window focused, Apply sends the decision with the review\'s EXACT fingerprint', async () => {
        const { api } = install(state(), [review()]);
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush(); await flush(1300);
        expect(applyBtn().disabled).toBe(false);
        click('Apply');
        await flush();
        expect(api.decideChangeSet).toHaveBeenCalledWith('22222222-2222-4222-8222-222222222222', 'approve', FP, undefined);
    });

    it('a SYNTHESIZED click (a script, not a person) never approves, even when every other condition is met', async () => {
        trust.on = false;
        const { api } = install(state(), [review()]);
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush(); await flush(1300);
        expect(applyBtn().disabled).toBe(false);
        click('Apply');
        await flush();
        expect(api.decideChangeSet).not.toHaveBeenCalled();
    });

    it('an unfocused window cannot Apply', async () => {
        vi.spyOn(document, 'hasFocus').mockReturnValue(false);
        install(state(), [review()]);
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush(); await flush(1300);
        expect(applyBtn().disabled).toBe(true);
        expect(text()).toContain('Click this window to continue');
        vi.mocked(document.hasFocus).mockReturnValue(true);
        act(() => { window.dispatchEvent(new Event('focus')); });
        expect(applyBtn().disabled).toBe(false);
    });

    it('red items each need their own tick before Apply is enabled', async () => {
        const { api } = install(state(), [review({}, { dangerous: ['A LOCKDOWN would start', 'The filter "Limit mentions" would be switched OFF.'] })]);
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush(); await flush(1300);
        expect(text()).toContain('Needs your OK');
        expect(applyBtn().disabled).toBe(true);
        const boxes = () => [...document.body.querySelectorAll('[data-testid="ai-review-red"] [role="checkbox"]')] as HTMLElement[];
        expect(boxes()).toHaveLength(2);
        act(() => boxes()[0].click());
        expect(applyBtn().disabled).toBe(true);
        expect(text()).toContain('Tick the 1 red item');
        act(() => boxes()[1].click());
        expect(applyBtn().disabled).toBe(false);
        click('Apply');
        await flush();
        expect(api.decideChangeSet).toHaveBeenCalledTimes(1);
    });

    it('a plan that cannot be applied lists why and keeps Apply disabled', async () => {
        install(state(), [review({}, { can_apply: false, problems: ['You cannot give a role above your own.'] })]);
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush(); await flush(1300);
        expect(text()).toContain('Can’t be applied');
        expect(text()).toContain('You cannot give a role above your own.');
        expect(applyBtn().disabled).toBe(true);
    });

    it('custom words are shown to the USER with the write-only explanation', async () => {
        install(state(), [review({}, { plan: null, filters: [{ text: 'Add to the custom blocked-words list: 2 added', kind: 'change', red: false }], words: { added: ['zebrafish', 'another'], removed: [], total_after: 2, mode: 'add' }, changes: 1 })]);
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        expect(document.querySelector('[data-testid="ai-review-words"]')?.textContent).toContain('zebrafish, another');
        expect(text()).toContain('can send words but can never read the list back');
    });

    it('Reject can carry a reason; it never applies', async () => {
        const { api } = install(state(), [review()]);
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        click('Reject');
        const input = document.querySelector('input[aria-label="Why you are rejecting this"]') as HTMLInputElement;
        expect(input).toBeTruthy();
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        act(() => { set.call(input, 'not what I asked for'); input.dispatchEvent(new Event('input', { bubbles: true })); });
        click('Send rejection');
        await flush();
        expect(api.decideChangeSet).toHaveBeenCalledWith('22222222-2222-4222-8222-222222222222', 'reject', FP, 'not what I asked for');
    });

    it('a stale answer from main is explained and the window stays', async () => {
        const { api } = install(state(), [review()]);
        api.decideChangeSet.mockResolvedValue({ ok: false, code: 'STALE_REVIEW' } as never);
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush(); await flush(1300);
        click('Apply');
        await flush();
        expect(text()).toContain('This list just changed');
        expect(text()).toContain('Review changes');
    });

    it('Esc hides the window WITHOUT answering; a pill brings it back; the request is never rejected by hiding', async () => {
        const { api } = install(state(), [review()]);
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        await flush(400);
        expect(text()).not.toContain('Review changes');
        expect(text()).toContain('AI changes are waiting for your review');
        expect(api.decideChangeSet).not.toHaveBeenCalled();
        click('Review');
        await flush();
        expect(text()).toContain('Review changes');
    });

    it('a re-planned review after a conflict (a NEW fingerprint) is shown again with the banner, and the gate starts over', async () => {
        const { pushReviews } = install(state(), [review()]);
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush(); await flush(1300);
        expect(applyBtn().disabled).toBe(false);
        pushReviews([review({ fingerprint: 'b'.repeat(64), replanned: true, seq: 2 })]);
        await flush(50);
        expect(text()).toContain('Someone changed this server while you were reviewing. Here’s the updated list.');
        expect(applyBtn().disabled).toBe(true); // read it again first
        await flush(); await flush(1300);
        expect(applyBtn().disabled).toBe(false);
    });

    it('a new server shows what will be created; the review disappears when main clears it', async () => {
        const { pushReviews } = install(state(), [review({ new_server: true, server_id: null }, { plan: null, new_server_name: 'Game Night', server_name: null, changes: 1, summary: { chips: [], protection: { label: 'Balanced protection' }, groups: [{ name: 'Start', channels: [{ name: 'welcome', kind: 'text' }, { name: 'Lobby', kind: 'huddle' }] }], roles: [{ name: 'Mods' }], filters: [{ label: 'Scam links' }], steps: [{ label: 'A welcome message' }] } })]);
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        expect(document.querySelector('[data-testid="ai-review-new-server"]')?.textContent).toContain('#welcome, Call channel Lobby');
        expect(text()).toContain('a new server called Game Night');
        pushReviews([]);
        await flush();
        expect(text()).not.toContain('Review changes');
    });

    it('a lockdown shows as a red row', async () => {
        install(state(), [review({}, { plan: null, lockdown: { action: 'start', text: 'Start a lockdown' }, dangerous: ['A LOCKDOWN would start'], changes: 1 })]);
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        expect(document.querySelector('[data-testid="ai-review-lockdown"] .tpl-row--red')).toBeTruthy();
    });
});

describe('telling the user how it ended', () => {
    const out = (over: Record<string, unknown>) => ({ id: 'cs-1', status: 'applied', at: 1, server_id: SID, title: 'T', code: null, needs_attention: false, ...over }) as McpState['last_outcome'];

    it('a toast when an approved change set is applied (once, not on every state push), a warning when part still needs finishing', async () => {
        const { pushState } = install(state());
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        expect(toasts).toHaveLength(0); // nothing yet
        pushState(state({ last_outcome: out({}) }));
        await flush();
        expect(toasts).toEqual([expect.objectContaining({ kind: 'success', message: 'The AI assistant’s changes were applied.' })]);
        pushState(state({ last_outcome: out({}) })); // the same outcome again
        await flush();
        expect(toasts).toHaveLength(1);
        pushState(state({ last_outcome: out({ id: 'cs-2', needs_attention: true }) }));
        await flush();
        expect(toasts[1]).toMatchObject({ kind: 'warning' });
        expect(toasts[1].message).toMatch(/still needs finishing/);
    });

    it('a failed apply and an expired review are reported plainly; an outcome that already existed when the window opened is not announced', async () => {
        const { pushState } = install(state({ last_outcome: out({ id: 'old' }) }));
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        expect(toasts).toHaveLength(0);
        pushState(state({ last_outcome: out({ id: 'cs-3', status: 'failed', code: 'FORBIDDEN' }) }));
        await flush();
        expect(toasts[0]).toMatchObject({ kind: 'error' });
        expect(toasts[0].message).toContain('(FORBIDDEN)');
        pushState(state({ last_outcome: out({ id: 'cs-4', status: 'expired' }) }));
        await flush();
        expect(toasts[1].message).toMatch(/expired without a review/);
    });
});

describe('prompts and settings added in 5c', () => {
    it('the connection prompt can remember the assistant for 30 days (reads only) and says changes are still reviewed', async () => {
        const { api } = install(state({ connected: [], pending: [{ id: 7, name: 'Claude Desktop', version: '1', code: 'K7Q2', since: 1, calls: 0 }] }));
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        expect(text()).toContain('every change is still reviewed');
        act(() => (document.querySelector('[role="checkbox"]') as HTMLElement).click());
        click('Allow for 30 days');
        await flush();
        expect(api.decide).toHaveBeenCalledWith(7, 'remember');
    });

    it('"show real usernames" asks the user with the count and the assistant\'s own words; the safe button is Don\'t show', async () => {
        const consent = { id: 4, kind: 'reveal_names' as const, client: 'Claude Desktop', code: 'K7Q2', server_id: SID, server_name: 'Raid Night', count: 2, reason: 'to tell you who banned whom', since: 1 };
        const { api } = install(state({ consents: [consent] }));
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        for (const s of ['Show 2 real usernames to Claude Desktop?', 'in Raid Night', 'to tell you who banned whom', 'not checked by Cipherline', 'this one request only']) expect(text()).toContain(s);
        click('Don’t show');
        expect(api.decideConsent).toHaveBeenCalledWith(4, 'deny');
        click('Show this once');
        expect(api.decideConsent).toHaveBeenCalledWith(4, 'allow');
    });

    it('settings: remembered assistants with Forget, and the "No AI changes" explanation says it is enforced', async () => {
        const { api } = install(state({ remembered: [{ name: 'Claude Desktop', until: Date.UTC(2026, 11, 20) }] }));
        act(() => root.render(h(AiAssistantSettings)));
        await flush();
        expect(document.querySelector('[data-testid="ai-remembered"]')?.textContent).toContain('Claude Desktop');
        click('Forget');
        expect(api.forget).toHaveBeenCalledWith('Claude Desktop');
        expect(text()).toContain('enforced inside the app');
    });

    it('settings: "Add to Claude Desktop" shows the file and what it does, writes only after the click, and reports the result', async () => {
        const { api } = install(state({ claude_config_path: '/home/u/.config/Claude/claude_desktop_config.json' }));
        act(() => root.render(h(AiAssistantSettings)));
        await flush();
        click('Add to Claude Desktop');
        await flush();
        expect(api.writeClaudeConfig).not.toHaveBeenCalled();
        for (const s of ['Add Cipherline to Claude Desktop?', '/home/u/.config/Claude/claude_desktop_config.json', 'never contains a password, token or key', 'copied next to it first']) expect(text()).toContain(s);
        click('Add it');
        await flush();
        expect(api.writeClaudeConfig).toHaveBeenCalledTimes(1);
        expect(text()).toContain('Added to /c/claude_desktop_config.json');
        expect(text()).toContain('Restart Claude Desktop');
    });

    it('settings: no Claude Desktop folder means no one-click button, only the copy buttons', async () => {
        install(state({ claude_config_path: null }));
        act(() => root.render(h(AiAssistantSettings)));
        await flush();
        expect(btn('Add to Claude Desktop')).toBeUndefined();
        expect(text()).toContain('Claude Desktop (add to claude_desktop_config.json');
    });
});

describe('"Leave this out"', () => {
    const grouped = (over: Record<string, unknown> = {}) => review({}, {
        filters: [{ text: 'Turn on invite links', kind: 'add', red: false }], lockdown: { action: 'start', text: 'Start a lockdown' },
        dangerous: ['The role Mods would be able to: kick members.', 'A LOCKDOWN would start'], dangerous_groups: ['structure', 'lockdown'], changes: 4, ...over,
    });
    const groupEl = (id: string) => document.querySelector(`[data-testid="ai-review-group"][data-group="${id}"]`) as HTMLElement;
    const toggle = (id: string) => groupEl(id).querySelector('button') as HTMLButtonElement;
    const mount = async (r: McpReview = grouped()) => {
        const ctx = install(state(), [r]);
        act(() => root.render(h(AiAssistantHost, { userId: 'u1' })));
        await flush();
        return ctx;
    };

    it('lists each group with its count and a toggle that reads "Leave this out"; nothing is left out at first', async () => {
        await mount();
        expect(text()).toContain('What to apply');
        expect(text()).toContain('3 of 3');
        expect([...document.querySelectorAll('[data-testid="ai-review-group"]')].map((e) => e.getAttribute('data-group'))).toEqual(['structure', 'filters', 'lockdown']);
        expect(groupEl('structure').textContent).toContain('2 changes, 1 needs your OK');
        for (const id of ['structure', 'filters', 'lockdown']) {
            expect(toggle(id).getAttribute('aria-pressed')).toBe('false');
            expect(toggle(id).textContent).toBe('Leave this out');
            expect(toggle(id).getAttribute('aria-label')).toMatch(/^Leave out /);
        }
        expect(applyBtn().textContent).toBe('Apply');
    });

    it('a review with a single group shows no choice at all', async () => {
        await mount(review());
        expect(document.querySelector('[data-testid="ai-review-groups"]')).toBeNull();
    });

    it('leaving a group out marks it "Left out" (pressed), updates the headline, the count and the Apply label, and removes its changes from the list', async () => {
        await mount();
        expect(text()).toContain('Add #announcements');
        act(() => toggle('structure').click());
        expect(toggle('structure').getAttribute('aria-pressed')).toBe('true');
        expect(toggle('structure').textContent).toBe('Left out');
        expect(groupEl('structure').getAttribute('data-left-out')).toBe('true');
        expect(text()).toContain('2 of 3');
        expect(text()).toContain('wants to make 2 changes to Raid Night');
        expect(applyBtn().textContent).toBe('Apply 2 of 3 groups');
        expect(text()).not.toContain('Add #announcements');
        act(() => toggle('structure').click());
        expect(toggle('structure').getAttribute('aria-pressed')).toBe('false');
        expect(text()).toContain('Add #announcements');
    });

    it('the last remaining group cannot be left out: its toggle is disabled and the window says why', async () => {
        await mount();
        act(() => toggle('structure').click());
        act(() => toggle('filters').click());
        expect(toggle('lockdown').disabled).toBe(true);
        expect(document.querySelector('[data-testid="ai-review-last-group"]')?.textContent).toContain('At least one group has to stay');
        act(() => toggle('lockdown').click());
        expect(applyBtn().textContent).toBe('Apply 1 of 3 groups');
        expect(toggle('structure').disabled).toBe(false); // a left-out group can always be put back
    });

    it('is reachable by keyboard: the toggle is a real button that responds to Enter / Space activation (click) and has a focus target', async () => {
        await mount();
        const b = toggle('filters');
        expect(b.tagName).toBe('BUTTON');
        expect(b.type).toBe('button');
        b.focus();
        expect(document.activeElement).toBe(b);
        act(() => b.click());
        expect(b.getAttribute('aria-pressed')).toBe('true');
    });

    it('the red rows of a left-out group need no tick (and say so); the rest still do', async () => {
        const { api } = await mount();
        await flush(1300);
        const boxes = () => [...document.body.querySelectorAll('[data-testid="ai-review-red"] [role="checkbox"]')] as HTMLElement[];
        expect(boxes()).toHaveLength(2);
        act(() => toggle('lockdown').click());
        expect(boxes()).toHaveLength(1);
        expect(document.querySelector('[data-testid="ai-review-red-left-out"]')?.textContent).toContain('Left out, so it will not happen');
        expect(applyBtn().disabled).toBe(true);
        act(() => boxes()[0].click());
        expect(applyBtn().disabled).toBe(false);
        click('Apply');
        await flush();
        expect(api.decideChangeSet).toHaveBeenCalledWith('22222222-2222-4222-8222-222222222222', 'approve', FP, undefined, ['lockdown']);
    });

    it('Apply with nothing left out sends the old four arguments; with groups left out it sends them in the fixed order', async () => {
        const { api } = await mount(grouped({ dangerous: [], dangerous_groups: [] }));
        await flush(1300);
        click('Apply');
        await flush();
        expect(api.decideChangeSet).toHaveBeenLastCalledWith('22222222-2222-4222-8222-222222222222', 'approve', FP, undefined);
        act(() => toggle('lockdown').click());
        act(() => toggle('structure').click());
        click('Apply 1 of 3 groups');
        await flush();
        expect(api.decideChangeSet).toHaveBeenLastCalledWith('22222222-2222-4222-8222-222222222222', 'approve', FP, undefined, ['structure', 'lockdown']);
    });

    it('Reject never sends a selection', async () => {
        const { api } = await mount();
        act(() => toggle('filters').click());
        click('Reject');
        click('Send rejection');
        await flush();
        expect(api.decideChangeSet).toHaveBeenCalledWith('22222222-2222-4222-8222-222222222222', 'reject', FP, undefined);
    });

    it('the choice survives closing the window with Esc and reopening it from the pill', async () => {
        await mount();
        act(() => toggle('filters').click());
        act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        await flush(400);
        expect(text()).not.toContain('Review changes');
        click('Review');
        await flush();
        expect(toggle('filters').getAttribute('aria-pressed')).toBe('true');
        expect(applyBtn().textContent).toBe('Apply 2 of 3 groups');
    });

    it('a re-planned review (a NEW fingerprint) starts with nothing left out', async () => {
        const { pushReviews } = await mount();
        act(() => toggle('filters').click());
        await pushReviews([grouped({}) && { ...grouped(), fingerprint: 'b'.repeat(64), replanned: true }]);
        await flush();
        expect(toggle('filters').getAttribute('aria-pressed')).toBe('false');
        expect(applyBtn().textContent).toBe('Apply');
    });

    it('leaving out filters hides the filter rows and the words from the list; leaving out the lockdown hides it', async () => {
        await mount(grouped({ words: { added: ['zebrafish'], removed: [], total_after: 1, mode: 'add' } }));
        expect(document.querySelector('[data-testid="ai-review-words"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="ai-review-lockdown"]')).not.toBeNull();
        act(() => toggle('filters').click());
        act(() => toggle('lockdown').click());
        expect(document.querySelector('[data-testid="ai-review-words"]')).toBeNull();
        expect(document.querySelector('[data-testid="ai-review-lockdown"]')).toBeNull();
        expect(text()).not.toContain('Turn on invite links');
    });

    it('a refused selection from main is explained', async () => {
        const { api } = await mount(grouped({ dangerous: [], dangerous_groups: [] }));
        api.decideChangeSet.mockResolvedValue({ ok: false, code: 'BAD_SELECTION' } as never);
        await flush(1300);
        act(() => toggle('filters').click());
        click('Apply 2 of 3 groups');
        await flush();
        expect(text()).toContain('That choice cannot be applied');
    });

    it('leaving structure out while keeping a group that may depend on it warns in plain words', async () => {
        await mount(grouped({ plan: { ...plan, ops: [...plan.ops, { op: 'set_welcome', channel: null, starting_roles: [], after: 'join' }] } }));
        act(() => toggle('structure').click());
        expect(text()).toContain('If they do, Cipherline will say so and apply nothing.');
    });
});
