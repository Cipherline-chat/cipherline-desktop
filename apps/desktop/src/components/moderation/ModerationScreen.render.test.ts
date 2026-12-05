// @vitest-environment jsdom
/**
 * The Moderation screen (owner's UX round 2026-12-02, marks 30 / 38 / 39): ONE screen with an Inbox tab (the old Mod inbox) and a Live
 * tab (the old Lockdown mode), the lockdown bar across the top of both tabs, Lock down in the header, and the stacking that keeps the
 * channel's message box from showing through. The two tab bodies are mocked here (they have their own tests: modInbox.*,
 * RaidView.render.test.ts); what is tested is the screen around them. Also guards the member-side mount points in ChatPane / Dashboard.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Permissions } from '@cipherline/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const post = vi.fn();
vi.mock('axios', () => ({ default: { post: (...a: unknown[]) => post(...a), get: vi.fn(), isCancel: () => false } }));
const push = vi.fn();
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));
vi.mock('../../utils/secureLocalStore', () => ({ default: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }, secureLocalStore: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } }));
// The tab bodies: stand-ins that report whether they are the active (keyboard-owning) tab.
vi.mock('../modinbox/ModInbox', () => ({
    ModInbox: (p: { active?: boolean }) => React.createElement('div', { 'data-testid': 'inbox-body', 'data-active': String(p.active) }),
}));
vi.mock('../modmode/RaidView', () => ({
    RaidView: (p: { active?: boolean }) => React.createElement('div', { 'data-testid': 'live-body', 'data-active': String(p.active) }),
}));

const { ModerationScreen } = await import('./ModerationScreen');
const { ModerationLockdownBarView } = await import('./ModerationLockdownBar');
const model = await import('./moderationModel');
const { isLockdownActive, setLockdownActive, setLockdownDetail, resetLockdownStoresForTests } = await import('../server/lockdown/lockdownModStore');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const MOD_PERMS = Permissions.BAN_MEMBERS | Permissions.KICK_MEMBERS | Permissions.MANAGE_MESSAGES;

let root: Root;
let host: HTMLDivElement;
let closed = 0;
const flush = async (n = 4) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
const q = (sel: string) => document.querySelector(sel) as HTMLElement | null;
const click = async (el: Element | null) => { if (!el) throw new Error('no element'); await act(async () => { (el as HTMLElement).click(); }); await flush(2); };
const keyOn = async (el: Element, k: string) => { await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }); await flush(2); };

async function mount(over: Record<string, unknown> = {}) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const props = {
        serverId: SID, serverName: 'Northwind', token: 't', userId: 'me', deviceId: 'd', myPermissions: MOD_PERMS, isOwner: false,
        channels: [], voiceParticipants: {}, huddleCalls: {}, onClose: () => { closed++; }, ...over,
    };
    await act(async () => { root.render(React.createElement(ModerationScreen, props as never)); });
    await flush();
    return props;
}
const rerender = async (props: Record<string, unknown>) => { await act(async () => { root.render(React.createElement(ModerationScreen, props as never)); }); await flush(); };

beforeEach(() => { closed = 0; post.mockReset(); push.mockReset(); resetLockdownStoresForTests(); });
afterEach(async () => { await act(async () => { root?.unmount(); }); host?.remove(); resetLockdownStoresForTests(); });

describe('moderationModel', () => {
    it('opening tab: an explicit request wins; otherwise Live while locked down, else the Inbox', () => {
        expect(model.openingTab(undefined, false)).toBe('inbox');
        expect(model.openingTab(null, true)).toBe('live');
        expect(model.openingTab('inbox', true)).toBe('inbox');
        expect(model.openingTab('live', false)).toBe('live');
    });
    it('tab keys: arrows wrap, Home / End jump, anything else is not a tab key', () => {
        expect(model.tabAfterKey('inbox', 'ArrowRight')).toBe('live');
        expect(model.tabAfterKey('live', 'ArrowRight')).toBe('inbox');
        expect(model.tabAfterKey('inbox', 'ArrowLeft')).toBe('live');
        expect(model.tabAfterKey('live', 'Home')).toBe('inbox');
        expect(model.tabAfterKey('inbox', 'End')).toBe('live');
        expect(model.tabAfterKey('inbox', 'Enter')).toBeNull();
    });
    it('the shield: one accessible name that carries the count and the lockdown; badges cap at 99+', () => {
        expect(model.shieldLabel(0, false)).toBe('Moderation');
        expect(model.shieldLabel(3, false)).toBe('Moderation, 3 waiting');
        expect(model.shieldLabel(140, true)).toBe('Moderation, 99+ waiting, server locked down');
        expect(model.shieldTitle(true)).toMatch(/locked down/);
        expect(model.shieldTitle(false)).toBe('Moderation (Ctrl+Shift+M)');
        expect(model.badgeText(7)).toBe('7');
        expect(model.badgeText(100)).toBe('99+');
    });
    it('extend: plain words for the result and for each refusal the API gives', () => {
        expect(model.extendedText(30)).toBe('Lockdown extended by 30 minutes');
        expect(model.extendedText(60)).toBe('Lockdown extended by 1 hour');
        expect(model.extendedText(360)).toBe('Lockdown extended by 6 hours');
        expect(model.extendErrorText(409, 'NOT_IN_LOCKDOWN')).toBe('The lockdown already ended.');
        expect(model.extendErrorText(403, undefined)).toMatch(/can’t extend/);
        expect(model.extendErrorText(429, undefined)).toMatch(/Slow down/);
        expect(model.extendErrorText(undefined, undefined)).toMatch(/Could not extend/);
    });
});

describe('ModerationLockdownBarView (mark 30: the chat\'s red bar becomes the top bar of the screen)', () => {
    const now = Date.parse('2026-12-02T17:00:00Z');
    const detail = { scope: { joins: true, chat: true }, staff_only: true, started_by_name: 'kay', started_at: '2026-12-02T16:40:00Z', auto: false, can_lift: true };
    it('says what is locked, who locked it and when it ends, with Extend and End lockdown', () => {
        const out = renderToStaticMarkup(React.createElement(ModerationLockdownBarView, { until: Date.parse('2026-12-02T18:00:00Z'), now, detail, onEnd: () => undefined, onExtend: () => undefined }));
        expect(out).toContain('Locked down');
        expect(out).toMatch(/data-testid="moderation-lockdown-what">Chat and joins locked · Only staff can chat</);
        expect(out).toMatch(/data-testid="moderation-lockdown-who">Locked by kay at [^<]+ · Ends /);
        expect(out).toContain('data-testid="moderation-extend"');
        expect(out).toContain('aria-haspopup="menu"');
        expect(out).toContain('data-testid="moderation-end-lockdown"');
    });
    it('no right to extend (or no end time) = no Extend; no right to end = no End; detail not loaded yet = a generic line', () => {
        const out = renderToStaticMarkup(React.createElement(ModerationLockdownBarView, { until: null, now, detail: null }));
        expect(out).toContain('Joins and chat are restricted');
        expect(out).not.toContain('moderation-extend');
        expect(out).not.toContain('moderation-end-lockdown');
    });
});

describe('ModerationScreen', () => {
    it('opens on the Inbox when the server is not locked down: one tab mounted, the Live tab not yet; Lock down in the header', async () => {
        await mount({ inboxCount: 3 });
        expect(q('[data-testid="moderation-screen"]')?.getAttribute('aria-label')).toBe('Moderation, Northwind');
        expect(q('[data-testid="moderation-tab-inbox"]')?.getAttribute('aria-selected')).toBe('true');
        expect(q('[data-testid="moderation-tab-inbox"] .mod-screen-count')?.textContent).toBe('3');
        expect(q('[data-testid="inbox-body"]')?.getAttribute('data-active')).toBe('true');
        expect(q('[data-testid="live-body"]')).toBeNull();
        expect(q('[data-testid="moderation-lockdown-bar"]')).toBeNull();
        expect(q('[data-testid="moderation-lock-down"]')).not.toBeNull();
    });
    it('Lock down opens the one lockdown sheet (lockdownBus) for this server', async () => {
        const asked: string[] = [];
        const on = (ev: Event) => { asked.push((ev as CustomEvent<{ serverId: string }>).detail.serverId); };
        window.addEventListener('cipherline:open-lockdown', on);
        try {
            await mount();
            await click(q('[data-testid="moderation-lock-down"]'));
            expect(asked).toEqual([SID]);
        } finally { window.removeEventListener('cipherline:open-lockdown', on); }
    });
    it('a member with only manage-messages cannot lock down: no Lock down button', async () => {
        await mount({ myPermissions: Permissions.MANAGE_MESSAGES });
        expect(q('[data-testid="moderation-lock-down"]')).toBeNull();
    });
    it('switching tabs keeps the first tab mounted but hidden, and only the visible tab owns the keyboard', async () => {
        await mount();
        await click(q('[data-testid="moderation-tab-live"]'));
        expect(q('[data-testid="moderation-screen"]')?.getAttribute('data-tab')).toBe('live');
        expect(q('[data-testid="live-body"]')?.getAttribute('data-active')).toBe('true');
        expect(q('[data-testid="inbox-body"]')?.getAttribute('data-active')).toBe('false');
        expect(q('#modscr-panel-inbox')?.hidden).toBe(true);
        expect(q('#modscr-panel-live')?.hidden).toBe(false);
    });
    it('WAI-ARIA tabs: arrows move and select, focus follows, roving tabindex', async () => {
        await mount();
        const inbox = q('[data-testid="moderation-tab-inbox"]')!;
        await keyOn(inbox, 'ArrowRight');
        const live = q('[data-testid="moderation-tab-live"]')!;
        expect(live.getAttribute('aria-selected')).toBe('true');
        expect(live.tabIndex).toBe(0);
        expect(inbox.tabIndex).toBe(-1);
        expect(document.activeElement).toBe(live);
        await keyOn(live, 'Home');
        expect(q('[data-testid="moderation-tab-inbox"]')?.getAttribute('aria-selected')).toBe('true');
    });
    it('during a lockdown: opens on Live, the Live tab carries a red dot, the bar sits across the top of BOTH tabs, and Lock down gives way to it', async () => {
        setLockdownActive(SID, Date.now() + 3_600_000);
        setLockdownDetail(SID, { scope: { joins: true, chat: false }, staff_only: true, started_by_name: 'kay', started_at: new Date().toISOString(), can_lift: true });
        await mount();
        expect(q('[data-testid="moderation-screen"]')?.getAttribute('data-tab')).toBe('live');
        expect(q('[data-testid="moderation-screen"]')?.getAttribute('data-lockdown')).toBe('on');
        expect(q('[data-testid="moderation-tab-live"] .mod-screen-dot')?.getAttribute('aria-label')).toBe('locked down');
        expect(q('[data-testid="moderation-lockdown-bar"]')).not.toBeNull();
        expect(q('[data-testid="moderation-lock-down"]')).toBeNull();
        await click(q('[data-testid="moderation-tab-inbox"]'));
        expect(q('[data-testid="moderation-lockdown-bar"]')).not.toBeNull(); // same bar on the Inbox tab
    });
    it('End lockdown opens the one lift confirm; Extend posts the existing route and moves the end time at once', async () => {
        const until = Date.now() + 3_600_000;
        setLockdownActive(SID, until);
        setLockdownDetail(SID, { scope: { joins: true, chat: true }, can_lift: true });
        const lifts: string[] = [];
        const on = (ev: Event) => { lifts.push((ev as CustomEvent<{ serverId: string }>).detail.serverId); };
        window.addEventListener('cipherline:open-lift-lockdown', on);
        const newUntil = new Date(until + 30 * 60_000).toISOString();
        post.mockResolvedValue({ data: { ok: true, active: true, until: newUntil } });
        try {
            await mount();
            await click(q('[data-testid="moderation-end-lockdown"]'));
            expect(lifts).toEqual([SID]);
            await click(q('[data-testid="moderation-extend"]'));
            const item = [...document.querySelectorAll('[role="menuitem"]')].find(b => /30 more minutes/.test(b.textContent ?? ''));
            await click(item ?? null);
            await flush(6);
            expect(post).toHaveBeenCalledTimes(1);
            expect(String(post.mock.calls[0][0])).toMatch(new RegExp(`/servers/${SID}/lockdown/extend$`));
            expect(post.mock.calls[0][1]).toEqual({ minutes: 30 });
            expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success', message: 'Lockdown extended by 30 minutes' }));
            // The end time moved right away (the `server:lockdown` event confirms it later): still locked past the old end.
            expect(isLockdownActive(SID, until + 10 * 60_000)).toBe(true);
        } finally { window.removeEventListener('cipherline:open-lift-lockdown', on); }
    });
    it('a refused extend says why in plain words and changes nothing', async () => {
        setLockdownActive(SID, Date.now() + 3_600_000);
        setLockdownDetail(SID, { scope: { joins: true, chat: true }, can_lift: true });
        post.mockRejectedValue({ response: { status: 409, data: { code: 'NOT_IN_LOCKDOWN' } } });
        await mount();
        await click(q('[data-testid="moderation-extend"]'));
        await click([...document.querySelectorAll('[role="menuitem"]')].find(b => /1 more hour/.test(b.textContent ?? '')) ?? null);
        await flush(6);
        expect(post.mock.calls[0][1]).toEqual({ minutes: 60 });
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error', message: 'The lockdown already ended.' }));
    });
    it('a later request (the raid card while the screen is open) switches to the Live tab', async () => {
        const props = await mount({ tabRequest: null });
        expect(q('[data-testid="moderation-screen"]')?.getAttribute('data-tab')).toBe('inbox');
        await rerender({ ...props, tabRequest: { tab: 'live', nonce: 1 } });
        expect(q('[data-testid="moderation-screen"]')?.getAttribute('data-tab')).toBe('live');
        // The same request again does nothing; the moderator can go back to the Inbox.
        await click(q('[data-testid="moderation-tab-inbox"]'));
        await rerender({ ...props, tabRequest: { tab: 'live', nonce: 1 } });
        expect(q('[data-testid="moderation-screen"]')?.getAttribute('data-tab')).toBe('inbox');
    });
    it('the close button closes it', async () => {
        await mount();
        await click(q('.mod-screen-x'));
        expect(closed).toBe(1);
    });
});

describe('mount points (source guards)', () => {
    const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');
    it('the screen stacks above the composer: .mod-screen z-index beats ChatPane\'s composer wrapper (mark 39)', () => {
        const css = read('../../styles/moderation-screen.css');
        const chat = read('../ChatPane.tsx');
        const scr = /\.mod-screen\{[^}]*z-index:(\d+)/.exec(css);
        const wrap = /ref=\{composerWrapRef\} className="[^"]*\bz-(\d+)\b/.exec(chat);
        expect(Number(scr![1])).toBeGreaterThan(Number(wrap![1]));
    });
    it('ChatPane says each member state once: the timeline goes through visibleTimeline + clearChatAgain, the lockdown strip gets saidBelow', () => {
        const chat = read('../ChatPane.tsx');
        expect(chat).toContain('<TimelineNotices notices={shownTimeline}');
        expect(chat).toContain('visibleTimeline(modTimeline, composerKind)');
        expect(chat).toContain('clearChatAgain(st, rulesServerId, composerKind)');
        expect(chat).toMatch(/saidBelow=\{earlyComposerState\.kind === 'lockdown' \|\| earlyComposerState\.kind === 'paused'\}/);
    });
    it('Dashboard: the removed page is a rounded card and pane 4 stays away from it unless a call needs it (mark 37)', () => {
        const dash = read('../Dashboard.tsx');
        expect(dash).toMatch(/className="view-enter app-pane-solo"[^>]*data-testid="removed-page-host"/);
        expect(dash).toContain("(callPaneActive || !!globalIncomingCall || (!(activeTab === 'servers' && (removedHere || waitingHere)) && (");
    });
    it('Dashboard: the waiting room is the same rounded card and pane 4 stays away from it too (after-gallery, screen 36)', () => {
        const dash = read('../Dashboard.tsx');
        expect(dash).toMatch(/className="view-enter app-pane-solo"[^>]*data-testid="waiting-page-host"/);
        expect(dash).toContain("!(activeTab === 'servers' && (removedHere || waitingHere))");
    });
});
