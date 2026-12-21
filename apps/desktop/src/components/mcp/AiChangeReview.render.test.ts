// @vitest-environment jsdom
/**
 * The "Review changes" window for an AI assistant's proposal, rendered for real (docs/plans/mod-phase5c-mcp.md): plain-language rows, the
 * assistant's note labelled as unchecked, red items that need their own tick, custom words shown to the user only, the Apply gate (a second on
 * screen, window focused, trusted click), reject with a reason, Esc hides without answering, a re-plan after a conflict starts the gate over.
 * The pill, toasts and the claim / apply flow around it are covered by CloudReviewHost.render.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { McpReview } from '../../utils/mcpAssistant/types';

const trust = vi.hoisted(() => ({ on: false }));
// jsdom never produces trusted events (isTrusted is always false for a synthesized click), which is exactly what the gate relies on in a real window.
vi.mock('./changeReviewModel', async (orig) => { const m = await orig<typeof import('./changeReviewModel')>(); return { ...m, isTrustedClick: (e: { isTrusted?: boolean }) => trust.on || m.isTrustedClick(e) }; });

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;

const { AiChangeReview } = await import('./AiChangeReview');
const { applyBlockedReason, viewOf, APPLY_DELAY_MS } = await import('./changeReviewModel');
const h = React.createElement as (...a: any[]) => React.ReactElement;
let host: HTMLDivElement; let root: Root;

const SID = '11111111-1111-4111-8111-111111111111';
const FP = 'a'.repeat(64);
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

/** The window the way its host mounts it: one review at a time, remounted per change set (not per fingerprint), "Leave this out" kept by fingerprint. */
function TestHost({ api, bind }: { api: Api; bind: (set: (r: McpReview[]) => void) => void }) {
    const [reviews, setReviews] = React.useState(api.initial);
    const [leftOut, setLeftOut] = React.useState<Record<string, string[]>>({});
    const [hidden, setHidden] = React.useState(false);
    React.useEffect(() => bind(setReviews), [bind]);
    const visible = reviews[0];
    if (!visible) return null;
    if (hidden) return h('button', { onClick: () => setHidden(false) }, 'Review');
    return h(AiChangeReview, {
        key: visible.change_set_id,
        review: visible,
        onDecide: (d: string, reason?: string, leaveOut?: string[]) => (leaveOut && leaveOut.length > 0
            ? api.decideChangeSet(visible.change_set_id, d, visible.fingerprint, reason, leaveOut)
            : api.decideChangeSet(visible.change_set_id, d, visible.fingerprint, reason)),
        leftOut: leftOut[visible.fingerprint],
        onLeftOutChange: (ids: string[]) => setLeftOut((m) => ({ ...m, [visible.fingerprint]: ids })),
        onHide: () => { api.onHide(); setHidden(true); },
    });
}
type Api = { initial: McpReview[]; decideChangeSet: ReturnType<typeof vi.fn<(...a: unknown[]) => Promise<{ ok: boolean }>>>; onHide: ReturnType<typeof vi.fn<() => void>> };

function install(reviews: McpReview[] = []) {
    const api: Api = { initial: reviews, decideChangeSet: vi.fn<(...a: unknown[]) => Promise<{ ok: boolean }>>(async () => ({ ok: true })), onHide: vi.fn<() => void>() };
    let set: ((r: McpReview[]) => void) | null = null;
    const bind = (s: (r: McpReview[]) => void) => { set = s; };
    return { api, el: () => h(TestHost, { api, bind }), pushReviews: (r: McpReview[]) => act(() => set?.(r)) };
}

const flush = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const text = () => document.body.textContent ?? '';
const btn = (needle: string) => { const all = [...document.body.querySelectorAll('button')]; return (all.find((b) => (b.textContent ?? '').trim() === needle) ?? all.find((b) => (b.textContent ?? '').trim().includes(needle))) as HTMLButtonElement | undefined; };
const click = (needle: string) => { const b = btn(needle); if (!b) throw new Error(`no button "${needle}"`); act(() => { b.click(); }); };
const applyBtn = () => document.querySelector('[data-testid="ai-review-apply"] button') as HTMLButtonElement;
/** The review is folded into dropdowns; open every one (and any that appear inside) so the test can read the rows. */
const openAll = () => { for (let i = 0; i < 5; i++) { const shut = [...document.body.querySelectorAll('.ccr-drop-btn[aria-expanded="false"]')] as HTMLButtonElement[]; if (!shut.length) return; for (const b of shut) act(() => b.click()); } };
const openDrop = (id: string) => { const b = document.querySelector(`[data-testid="ccr-drop-${id}"] .ccr-drop-btn`) as HTMLButtonElement; if (b.getAttribute('aria-expanded') === 'false') act(() => b.click()); };
const approveAll = () => document.querySelector('[data-testid="ai-review-approve-all"] [role="checkbox"]') as HTMLElement | null;

beforeEach(() => { trust.on = true; host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); vi.spyOn(document, 'hasFocus').mockReturnValue(true); });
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
        expect(applyBlockedReason(v, { ...ok, ticked: 1 })).toMatch(/^1 change needs your OK/);
        expect(applyBlockedReason(v, { ...ok, ticked: 0 })).toMatch(/^2 changes need your OK/);
        expect(applyBlockedReason(v, { ...ok, busy: true })).toBe('Working…');
        expect(applyBlockedReason(viewOf(review({}, { can_apply: false })), ok)).toMatch(/can’t be applied/);
    });
});

describe('the review window', () => {
    it('shows every change in words, the assistant\'s note marked as NOT checked, and the code; Apply starts disabled (a stray Enter cannot apply)', async () => {
        const { api, el } = install([review()]);
        act(() => root.render(el()));
        await flush();
        openAll();
        for (const s of ['Review changes', 'Claude Desktop wants to make 2 changes to Raid Night', 'announcements', 'Mods', 'gains kick members', 'Assistant’s note (not checked by Cipherline):', 'Adding an announcements channel', '(code K7Q2']) expect(text()).toContain(s);
        expect(applyBtn().disabled).toBe(true);
        click('Apply'); // disabled: nothing happens
        expect(api.decideChangeSet).not.toHaveBeenCalled();
    });

    it('after a second on screen with the window focused, Apply sends the decision with the review\'s EXACT fingerprint', async () => {
        const { api, el } = install([review()]);
        act(() => root.render(el()));
        await flush(); await flush(1300);
        expect(applyBtn().disabled).toBe(false);
        click('Apply');
        await flush();
        expect(api.decideChangeSet).toHaveBeenCalledWith('22222222-2222-4222-8222-222222222222', 'approve', FP, undefined);
    });

    it('a SYNTHESIZED click (a script, not a person) never approves, even when every other condition is met', async () => {
        trust.on = false;
        const { api, el } = install([review()]);
        act(() => root.render(el()));
        await flush(); await flush(1300);
        expect(applyBtn().disabled).toBe(false);
        click('Apply');
        await flush();
        expect(api.decideChangeSet).not.toHaveBeenCalled();
    });

    it('an unfocused window cannot Apply', async () => {
        vi.spyOn(document, 'hasFocus').mockReturnValue(false);
        const { el } = install([review()]);
        act(() => root.render(el()));
        await flush(); await flush(1300);
        expect(applyBtn().disabled).toBe(true);
        expect(text()).toContain('Click this window to continue');
        vi.mocked(document.hasFocus).mockReturnValue(true);
        act(() => { window.dispatchEvent(new Event('focus')); });
        expect(applyBtn().disabled).toBe(false);
    });

    it('red items the plan carries are approved with "Approve all changes" next to Apply; until then Apply stays off and says why', async () => {
        const { api, el } = install([review({}, { dangerous: ['A LOCKDOWN would start', 'The filter "Limit mentions" would be switched OFF.'] })]);
        act(() => root.render(el()));
        await flush(); await flush(1300);
        expect(applyBtn().disabled).toBe(true);
        expect(text()).toContain('2 changes need your OK: tick them, or tick “Approve all changes”.');
        expect(approveAll()).not.toBeNull();
        act(() => approveAll()!.click());
        expect(applyBtn().disabled).toBe(false);
        act(() => approveAll()!.click()); // and off again
        expect(applyBtn().disabled).toBe(true);
        act(() => approveAll()!.click());
        click('Apply');
        await flush();
        expect(api.decideChangeSet).toHaveBeenCalledTimes(1);
    });

    it('a review with nothing red has no "Approve all changes" box', async () => {
        const { el } = install([review()]);
        act(() => root.render(el()));
        await flush();
        expect(approveAll()).toBeNull();
    });

    it('edits, deletes and member actions: rows with real names, long names wrap, each red row needs its tick, leaving the group out drops the ticks', async () => {
        const long = 'Delete the channel #' + 'very-long-channel-name-'.repeat(8) + ' and all its messages';
        const direct = [
            { key: 'edit_channel:c', kind: 'edit', text: 'Change #general', lines: ['Topic: “old” → “new”'], red: false },
            { key: 'delete:c', kind: 'delete', text: long, lines: [], red: true },
            { key: 'member:m:ban', kind: 'member', text: 'Ban Alice the Great (@alice) for 1 week. Reason: raid', lines: [], red: true },
        ];
        const { api, el } = install([review({}, { plan: null, filters: [], lockdown: null, direct, dangerous: [long, 'Ban Alice the Great (@alice) for 1 week. Reason: raid'], dangerous_groups: ['direct', 'direct'], changes: 3 })]);
        act(() => root.render(el()));
        await flush(); await flush(1300);
        // The delete sits in the "Delete" dropdown with its own tick; the edit and the ban sit in their own dropdowns, the ban with a tick.
        expect(document.querySelector('[data-testid="ccr-drop-deletes"]')).not.toBeNull();
        openAll();
        const del = [...document.body.querySelectorAll('[data-testid="ccr-delete"]')] as HTMLElement[];
        expect(del).toHaveLength(1);
        expect(del[0].textContent).toContain('very-long-channel-name-');
        const items = [...document.body.querySelectorAll('[data-testid="ccr-item"]')] as HTMLElement[];
        const edit = items.find((r) => (r.textContent ?? '').includes('Topic: “old” → “new”'))!;
        const ban = items.find((r) => (r.textContent ?? '').includes('Alice the Great'))!;
        expect(edit).toBeTruthy(); expect(ban).toBeTruthy();
        expect(edit.classList.contains('ccr-item--red')).toBe(false);
        expect(ban.classList.contains('ccr-item--red')).toBe(true);
        const boxes = () => [del[0].querySelector('[role="checkbox"]'), ban.querySelector('[role="checkbox"]')] as HTMLElement[];
        expect(boxes().every(Boolean)).toBe(true);
        expect(edit.querySelector('[role="checkbox"]')).toBeNull();
        expect(applyBtn().disabled).toBe(true);
        act(() => boxes()[0].click());
        expect(applyBtn().disabled).toBe(true);
        expect(text()).toContain('1 change needs your OK');
        act(() => boxes()[1].click());
        expect(applyBtn().disabled).toBe(false);
        // "Approve all changes" shows the two ticks as all ticked; unticking it clears both
        expect(approveAll()!.getAttribute('aria-checked')).toBe('true');
        act(() => approveAll()!.click());
        expect(applyBtn().disabled).toBe(true);
        expect(boxes()[0].getAttribute('aria-checked')).toBe('false');
        act(() => approveAll()!.click());
        click('Apply');
        await flush();
        expect(api.decideChangeSet).toHaveBeenCalledTimes(1);
    });

    it('the 7-day undo line is honest: a plan alone keeps "Nothing is deleted"; a plan with direct edits says those are not undoable; a 24 h set counts hours', async () => {
        const { el } = install([review()]);
        act(() => root.render(el()));
        await flush(); await flush(1300);
        expect(text()).toContain('Nothing is deleted, and you can undo this for 7 days.');
        expect(text()).toMatch(/Expires in \d+ min/);
        act(() => root.unmount());
        root = createRoot(host);

        const direct = [{ key: 'delete:c', kind: 'delete', text: 'Delete the channel #old and all its messages', lines: [], red: true }];
        const second = install([review({ expires_at: Date.now() + 24 * 3_600_000 }, { direct, dangerous: ['Delete the channel #old and all its messages'], dangerous_groups: ['direct'], changes: 3 })]);
        act(() => root.render(second.el()));
        await flush(); await flush(1300);
        expect(document.querySelector('[data-testid="tpl-review"]')).not.toBeNull();
        expect(text()).not.toContain('Nothing is deleted');
        expect(text()).toContain('Changes from the plan can be undone for 7 days. Edits, deletes and member actions cannot be undone.');
        // The footer shows the reason Apply is blocked until the red row is ticked; then the expiry.
        act(() => approveAll()!.click());
        expect(text()).toContain('Expires in about 24 hours');
    });

    it('a plan that cannot be applied lists why and keeps Apply disabled', async () => {
        const { el } = install([review({}, { can_apply: false, problems: ['You cannot give a role above your own.'] })]);
        act(() => root.render(el()));
        await flush(); await flush(1300);
        expect(text()).toContain('Can’t be applied');
        expect(text()).toContain('You cannot give a role above your own.');
        expect(applyBtn().disabled).toBe(true);
    });

    it('custom words are shown to the USER with the write-only explanation', async () => {
        const { el } = install([review({}, { plan: null, filters: [{ text: 'Add to the custom blocked-words list: 2 added', kind: 'change', red: false }], words: { added: ['zebrafish', 'another'], removed: [], total_after: 2, mode: 'add' }, changes: 1 })]);
        act(() => root.render(el()));
        await flush();
        openDrop('words');
        expect(document.querySelector('[data-testid="ai-review-words"]')?.textContent).toContain('zebrafish, another');
        expect(text()).toContain('can send words but can never read the list back');
    });

    it('Reject can carry a reason; it never applies', async () => {
        const { api, el } = install([review()]);
        act(() => root.render(el()));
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
        const { api, el } = install([review()]);
        api.decideChangeSet.mockResolvedValue({ ok: false, code: 'STALE_REVIEW' } as never);
        act(() => root.render(el()));
        await flush(); await flush(1300);
        click('Apply');
        await flush();
        expect(text()).toContain('This list just changed');
        expect(text()).toContain('Review changes');
    });

    it('Esc hides the window WITHOUT answering: the request is never rejected by hiding', async () => {
        const { api, el } = install([review()]);
        act(() => root.render(el()));
        await flush();
        act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        await flush(400);
        expect(api.onHide).toHaveBeenCalled();
        expect(api.decideChangeSet).not.toHaveBeenCalled();
    });

    it('a re-planned review after a conflict (a NEW fingerprint) is shown again with the banner, and the gate starts over', async () => {
        const { pushReviews, el } = install([review()]);
        act(() => root.render(el()));
        await flush(); await flush(1300);
        expect(applyBtn().disabled).toBe(false);
        pushReviews([review({ fingerprint: 'b'.repeat(64), replanned: true, seq: 2 })]);
        await flush(50);
        expect(text()).toContain('Someone changed this server while you were reviewing. Here’s the updated list.');
        expect(applyBtn().disabled).toBe(true); // read it again first
        await flush(); await flush(1300);
        expect(applyBtn().disabled).toBe(false);
    });

    it('a review that answers the person\'s own "Use the assistant\'s" click keeps the window: ticks, open dropdowns and the gate stay; a re-plan they did not cause starts over', async () => {
        const direct = [
            { key: 'delete:c', kind: 'delete', text: 'Delete the channel #old and all its messages', lines: [], red: true },
            { key: 'member:m:ban', kind: 'member', text: 'Ban Bob', lines: [], red: true },
        ];
        const payload = { plan: null, filters: [], lockdown: null, direct, dangerous: ['Delete the channel #old and all its messages', 'Ban Bob'], dangerous_groups: ['direct', 'direct'], changes: 2 };
        const { pushReviews, el } = install([review({}, payload)]);
        act(() => root.render(el()));
        await flush(); await flush(1300);
        const card = document.querySelector('.dlg-card');
        openDrop('deletes');
        act(() => (document.querySelector('[data-testid="ccr-delete"] [role="checkbox"]') as HTMLElement).click());
        act(() => approveAll()!.click());
        expect(applyBtn().disabled).toBe(false);
        // the answer comes back as a new review of the same change set, with answered_from = the review that was clicked
        pushReviews([review({ fingerprint: 'c'.repeat(64), seq: 2, answered_from: FP }, payload)]);
        await flush(50);
        expect(document.querySelector('.dlg-card')).toBe(card); // the same window, not a reload
        expect(document.querySelector('[data-testid="ccr-drop-deletes"]')?.getAttribute('data-open')).toBe('true');
        expect(approveAll()!.getAttribute('aria-checked')).toBe('true');
        expect(applyBtn().disabled).toBe(false);
        // a re-plan because someone else changed the server: ticks and the gate start over
        pushReviews([review({ fingerprint: 'd'.repeat(64), seq: 3, replanned: true }, payload)]);
        await flush(50);
        expect(approveAll()!.getAttribute('aria-checked')).toBe('false');
        expect(applyBtn().disabled).toBe(true);
    });

    it('the channel preview draws the server\'s divider categories, sub-categories and dividers (from the live list the host passes)', async () => {
        const current_structure = {
            categories: [{ id: 'k1', ref: 'k:start', name: 'Start Here', kind: 'text', position: 0, parent: null }, { id: 'k2', ref: 'k:games', name: 'Games', kind: 'text', position: 1, parent: null }, { id: 'k3', ref: 'k:mc', name: 'Minecraft', kind: 'text', position: 5, parent: 'k:games' }],
            channels: [{ id: 'c1', ref: 'c:welcome', name: 'welcome', kind: 'text', category: 'k:start', position: 0 }, { id: 'c2', ref: 'c:mc', name: 'mc-chat', kind: 'text', category: 'k:mc', position: 0 }],
            roles: [],
        };
        const liveLayout = { categories: [{ category_id: 'k1', header_style: 'pill', header_color: '#5fd3a5' }], dividers: [{ divider_id: 'd1', parent_category_id: 'k2', position: 9, style: 'label', label: 'Voice rooms', color: null }] };
        const r = review({}, { current_structure, plan: { ...plan, ops: [{ op: 'create_channel', ref: 'c:announcements', name: 'announcements', kind: 'text', category: 'k:start' }], matched: { ...plan.matched, categories: { 'k:start': 'k1' } } } });
        act(() => root.render(h(AiChangeReview, { review: r, onDecide: async () => ({ ok: true }), onHide: () => {}, liveLayout })));
        await flush();
        const pv = document.querySelector('[data-testid="ccr-preview"]')!;
        expect(pv.querySelector('[data-kind="divider-category"]')?.textContent).toContain('Start Here');
        expect(pv.querySelector('[data-kind="subcategory"]')?.textContent).toContain('Minecraft');
        expect(pv.querySelector('[data-kind="divider"]')?.textContent).toContain('Voice rooms');
        expect(pv.textContent).toContain('1 divider');
    });

    it('a new server shows what will be created; the review disappears when main clears it', async () => {
        const { pushReviews, el } = install([review({ new_server: true, server_id: null }, { plan: null, new_server_name: 'Game Night', server_name: null, changes: 1, summary: { chips: [], protection: { label: 'Balanced protection' }, groups: [{ name: 'Start', channels: [{ name: 'welcome', kind: 'text' }, { name: 'Lobby', kind: 'huddle' }] }], roles: [{ name: 'Mods' }], filters: [{ label: 'Scam links' }], steps: [{ label: 'A welcome message' }] } })]);
        act(() => root.render(el()));
        await flush();
        expect(document.querySelector('[data-testid="ai-review-new-server"]')?.textContent).toContain('#welcome, Call channel Lobby');
        expect(text()).toContain('a new server called Game Night');
        pushReviews([]);
        await flush();
        expect(text()).not.toContain('Review changes');
    });

    it('a lockdown shows as a red row', async () => {
        const { el } = install([review({}, { plan: null, lockdown: { action: 'start', text: 'Start a lockdown' }, dangerous: ['A LOCKDOWN would start'], changes: 1 })]);
        act(() => root.render(el()));
        await flush();
        openAll();
        expect(document.querySelector('[data-key="dev:lockdown"].ccr-item--red')).toBeTruthy();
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
        const ctx = install([r]);
        const { el } = ctx;
        act(() => root.render(el()));
        await flush();
        if (document.querySelector('[data-testid="ccr-drop-groups"]')) openDrop('groups');
        return ctx;
    };

    it('lists each group with its count and a toggle that reads "Leave this out"; nothing is left out at first', async () => {
        await mount();
        expect(text()).toContain('Apply only part of it');
        expect(text()).toContain('Leave out a group you do not want');
        expect(document.querySelector('[data-testid="ai-review-groups"]')?.getAttribute('aria-label')).toBe('What to apply');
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
        expect(text()).toContain('announcements');
        act(() => toggle('structure').click());
        expect(toggle('structure').getAttribute('aria-pressed')).toBe('true');
        expect(toggle('structure').textContent).toBe('Left out');
        expect(groupEl('structure').getAttribute('data-left-out')).toBe('true');
        expect(text()).toContain('2 of 3');
        expect(text()).toContain('wants to make 2 changes to Raid Night');
        expect(applyBtn().textContent).toBe('Apply 2 of 3 groups');
        const preview = () => document.querySelector('[data-testid="ccr-preview"]')?.textContent ?? '';
        expect(preview()).not.toContain('announcements');
        act(() => toggle('structure').click());
        expect(toggle('structure').getAttribute('aria-pressed')).toBe('false');
        expect(preview()).toContain('announcements');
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

    it('the red rows of a left-out group need no OK; the rest still do', async () => {
        const { api } = await mount();
        await flush(1300);
        expect(text()).toContain('2 changes need your OK');
        act(() => toggle('lockdown').click());
        expect(text()).toContain('1 change needs your OK');
        expect(applyBtn().disabled).toBe(true);
        act(() => approveAll()!.click());
        expect(applyBtn().disabled).toBe(false);
        act(() => applyBtn().click());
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
        expect(api.decideChangeSet).toHaveBeenCalledWith('22222222-2222-4222-8222-222222222222', 'reject', FP, 'Rejected in the app (no reason given).');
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
        openAll();
        expect(document.querySelector('[data-testid="ai-review-words"]')).not.toBeNull();
        expect(document.querySelector('[data-key="dev:lockdown"]')).not.toBeNull();
        act(() => toggle('filters').click());
        act(() => toggle('lockdown').click());
        expect(document.querySelector('[data-testid="ai-review-words"]')).toBeNull();
        expect(document.querySelector('[data-key="dev:lockdown"]')).toBeNull();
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
});

describe('Cipherline\'s recommended settings and the confirmations before Apply (owner 2026-12-12)', () => {
    const lowReview = (over: Record<string, unknown> = {}) => review({}, { dangerous: ['Applying this can make your server less protected than it is now.'], dangerous_groups: ['safety'], below_recommended: { safety: ['Protection level Relaxed. Cipherline recommends at least Balanced.'] }, assist: [], ...over });
    const mount = (r: McpReview, extra: Record<string, unknown> = {}) => {
        const onDecide = vi.fn(async () => ({ ok: true }));
        const onAssist = vi.fn();
        act(() => root.render(h(AiChangeReview, { review: r, onDecide, onHide: () => {}, onAssist, ...extra })));
        return { onDecide, onAssist };
    };
    const assistBox = () => document.querySelector('[data-testid="ai-review-assist-group"] [role="checkbox"]') as HTMLElement;

    it('offers the recommended settings per group with the AI\'s weaker values in words', async () => {
        mount(lowReview());
        await flush();
        expect(document.querySelector('[data-testid="ai-review-assist"]')).not.toBeNull();
        expect(text()).toContain('Use Cipherline’s recommended settings instead of the AI’s');
        expect(text()).toContain('Protection level Relaxed');
    });

    it('"Approve all changes" alone enables Apply and picks the recommended settings', async () => {
        const { onAssist } = mount(lowReview());
        await flush(); await flush(1300);
        expect(applyBtn().disabled).toBe(true);
        act(() => approveAll()!.click());
        expect(onAssist).toHaveBeenCalledWith(['safety']);
        expect(applyBtn().disabled).toBe(false);
    });

    it('applying with the AI\'s lower settings asks first and says the server\'s security is being lowered', async () => {
        const { onDecide } = mount(lowReview()); // the recommended re-plan never arrives: the AI's lower settings are still the ones on screen
        await flush(); await flush(1300);
        act(() => approveAll()!.click());
        click('Apply');
        await flush();
        expect(onDecide).not.toHaveBeenCalled();
        expect(document.querySelector('[data-testid="ai-review-lower-ask"]')).not.toBeNull();
        expect(text()).toContain('Lower this server’s security?');
        click('Keep recommended');
        expect(document.querySelector('[data-testid="ai-review-lower-ask"]')).toBeNull();
        click('Apply');
        await flush();
        act(() => (document.querySelector('[data-testid="ai-review-lower-confirm"] button') as HTMLButtonElement).click());
        await flush();
        expect(onDecide).toHaveBeenCalledTimes(1);
    });

    it('unticking a recommended group asks before lowering; "Keep recommended" changes nothing', async () => {
        const { onAssist } = mount(lowReview({ assist: ['safety'], below_recommended: { safety: ['Protection level Relaxed. Cipherline recommends at least Balanced.'] } }));
        await flush();
        expect(assistBox().getAttribute('aria-checked')).toBe('true');
        act(() => assistBox().click());
        expect(text()).toContain('Lower this server’s security?');
        click('Keep recommended');
        expect(onAssist).not.toHaveBeenCalled();
        act(() => assistBox().click());
        act(() => (document.querySelector('[data-testid="ai-review-lower-confirm"] button') as HTMLButtonElement).click());
        expect(onAssist).toHaveBeenCalledWith([]);
    });

    it('a plan without weaker settings shows no recommended block', async () => {
        mount(review());
        await flush();
        expect(document.querySelector('[data-testid="ai-review-assist"]')).toBeNull();
    });
});
