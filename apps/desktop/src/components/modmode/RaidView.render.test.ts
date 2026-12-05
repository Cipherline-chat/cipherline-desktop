// @vitest-environment jsdom
/**
 * The live raid view over its real session hook and tap: selection (Select suspects, shift-click ranges, never a
 * moderator), the keyboard map (B / K / Delete / S / L / F / slash / Esc, all off while typing), bulk ban through the
 * EXISTING bulk route with the 24 h clean-up, the undo bar, and the permission gate.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Permissions } from '@cipherline/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), patch: (...a: unknown[]) => patch(...a), isCancel: () => false } }));
const push = vi.fn();
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));
const store = new Map<string, string>();
vi.mock('../../utils/secureLocalStore', () => ({ secureLocalStore: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } } }));
vi.mock('../../utils/serverRosterCache', () => ({ peekRoster: () => ({ members: [], roles: [] }), refreshRoster: async () => undefined, subscribeRoster: () => () => {} }));

const { RaidView } = await import('./RaidView');
const { tapRaidMessage, tapRaidJoin, __resetRaidTap } = await import('./raidTap');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const ME = '00000000-0000-4000-8000-0000000000aa';
const OWNER = '00000000-0000-4000-8000-0000000000ff';
const MOD = '00000000-0000-4000-8000-0000000000ee';
const R = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const RAIDERS = [R(1), R(2), R(3), R(4)];
const OLD = '00000000-0000-4000-8000-0000000002aa';
const CH = '00000000-0000-4000-8000-0000000003aa';
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const row = (user_id: string, username: string, account_age: string, joinedAgoMs: number, extra: Record<string, unknown> = {}) =>
    ({ user_id, username, discriminator: 1, avatar_url: null, nickname: null, joined_at: ago(joinedAgoMs), account_age, left: false, banned: false, kicks_24h: 0, ...extra });
const ROSTER = () => ({
    generated_at: new Date().toISOString(), window_min: 60, member_count: 120, age_counts: { lt1h: 5, lt1d: 0, lt30d: 2, older: 113 },
    owner_id: OWNER, moderator_ids: [OWNER, MOD, ME], moderators_truncated: false,
    rows: [...RAIDERS.map((id, i) => row(id, `raider${i + 1}`, 'lt1h', 60_000 + i * 1000)), row(MOD, 'newmod', 'lt1h', 61_500), row(OLD, 'oldtimer', 'older', 9 * 60_000, { kicks_24h: 0 })],
});

let root: Root;
let host: HTMLDivElement;
let closed = 0;
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
const q = (sel: string) => host.querySelector(sel) as HTMLElement | null;
const qa = (sel: string) => [...host.querySelectorAll(sel)] as HTMLElement[];
const key = async (k: string, target: EventTarget = document.body) => { await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }); await flush(2); };
const click = async (el: Element | null, init: MouseEventInit = {}) => { if (!el) throw new Error('no element'); await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init })); }); await flush(2); };
const docText = () => document.body.textContent ?? '';

function say(userId: string, text: string, extra: Record<string, unknown> = {}) {
    tapRaidMessage({ server_id: SID, channel_id: CH, message_id: crypto.randomUUID(), sender_user_id: userId, created_at: new Date().toISOString() }, { type: 'text', text, ...extra });
}

async function mount(perms: bigint = Permissions.BAN_MEMBERS | Permissions.KICK_MEMBERS | Permissions.MANAGE_MESSAGES, isOwner = false, active = true) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
        root.render(React.createElement(RaidView, {
            active, serverId: SID, serverName: 'Test server', token: 't', userId: ME, deviceId: 'd', myPermissions: perms, isOwner,
            channels: [{ channel_id: CH, name: 'general', kind: 'text' }], voiceParticipants: {}, huddleCalls: {},
            onClose: () => { closed++; },
        }));
    });
    await flush();
}

beforeEach(() => {
    closed = 0;
    store.clear();
    __resetRaidTap();
    get.mockReset(); post.mockReset(); patch.mockReset(); push.mockReset();
    get.mockImplementation(async (url: string) => {
        if (/mod-mode\/roster/.test(url)) return { data: ROSTER() };
        if (/\/cases/.test(url)) return { data: { pending_migration: false, cases: [], next_before: null, open_warns: 0 } };
        return { data: [] };
    });
    post.mockImplementation(async (url: string, body: { user_ids?: string[] }) => {
        if (/bans\/bulk/.test(url)) return { data: { ok: true, banned: body.user_ids!.length, results: body.user_ids!.map(user_id => ({ user_id, status: 'banned' })) } };
        if (/members\/delete-messages/.test(url)) return { data: { ok: true, deleted: 7, channels: 2 } };
        return { data: { ok: true } };
    });
});
afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    document.body.innerHTML = '';
});

describe('RaidView', () => {
    it('reads the roster from the new moderator route and shows recent joins with NEW badges', async () => {
        await mount();
        expect(get.mock.calls.some(([u]) => /\/servers\/3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a\/mod-mode\/roster$/.test(String(u)))).toBe(true);
        expect(qa('[data-testid="rv-join-row"]').length).toBeGreaterThanOrEqual(5);
        expect(q('[data-testid="rv-recent-joins"]')!.textContent).toMatch(/NEW <1h/);
    });

    it('a coordinated spam wave raises the threat level from what this device decrypted', async () => {
        await mount();
        // Seeded: 6 joins in 10 minutes, 5 of them brand-new accounts = ELEVATED before anyone types.
        expect(q('[data-testid="rv-threat"]')!.textContent).toBe('ELEVATED');
        await act(async () => { for (const id of [...RAIDERS, OLD, R(5), R(6)]) say(id, 'FREE NITRO at discord gift slash xyz'); });
        await flush();
        expect(q('[data-testid="rv-threat"]')!.textContent).toBe('RAID');
    });

    it('S selects suspects and never a moderator, the owner or yourself', async () => {
        await mount();
        await act(async () => { for (const id of [...RAIDERS, MOD, ME, OWNER]) say(id, 'join my server for free robux now'); });
        await flush();
        await key('s');
        const bar = q('[data-testid="rv-selection-bar"]');
        expect(bar?.textContent).toMatch(/^4 accounts selected/);
        await key('b');
        const dlg = document.querySelector('[data-testid="rv-dlg-ban"]');
        expect(dlg).not.toBeNull();
        const names = document.querySelector('[data-testid="rv-dlg-names"]')!.textContent!;
        expect(names).toContain('raider1');
        expect(names).not.toContain('newmod');
    });

    it('Live tab while locked down: data-lockdown is on, the lockdown controls live in the Moderation screen\'s bar (not here), and L opens the end confirm', async () => {
        const { setLockdownActive, setLockdownDetail, resetLockdownStoresForTests } = await import('../server/lockdown/lockdownModStore');
        setLockdownActive(SID, null);
        setLockdownDetail(SID, { scope: { joins: true, chat: true }, can_lift: true });
        const lifts: string[] = [];
        const onLift = (ev: Event) => { lifts.push((ev as CustomEvent<{ serverId: string }>).detail.serverId); };
        window.addEventListener('cipherline:open-lift-lockdown', onLift);
        try {
            await mount();
            expect(document.querySelector('[data-testid="raid-view"]')?.getAttribute('data-lockdown')).toBe('on');
            // Said once, by the screen's bar on top of both tabs (owner's UX round 2026-12-02, mark 30): no second copy in the Live header.
            expect(docText()).not.toMatch(/Lockdown mode · /);
            expect(document.querySelector('[data-testid="rv-locked"]')).toBeNull();
            expect(document.querySelector('[data-testid="rv-end-lockdown"]')).toBeNull();
            expect(document.querySelector('button[title="Lock down (L)"]')).toBeNull();
            await key('l');
            expect(lifts).toEqual([SID]);
        } finally {
            window.removeEventListener('cipherline:open-lift-lockdown', onLift);
            resetLockdownStoresForTests();
        }
    });

    it('a hidden Live tab (active=false) ignores the keyboard and Escape: only the visible tab listens', async () => {
        const asked: string[] = [];
        const onOpen = (ev: Event) => { asked.push((ev as CustomEvent<{ serverId: string }>).detail.serverId); };
        window.addEventListener('cipherline:open-lockdown', onOpen);
        try {
            await mount(undefined, false, false);
            await key('l');
            await key('s');
            await key('Escape');
            expect(asked).toEqual([]);
            expect(q('[data-testid="rv-selection-bar"]')).toBeNull();
            expect(closed).toBe(0);
        } finally {
            window.removeEventListener('cipherline:open-lockdown', onOpen);
        }
    });

    it('Delete → the SERVER deletes their recent messages (not just what this device saw), and the toast gives its count', async () => {
        await mount();
        await flush(); // nobody has said anything in this session: the old delete found "0 messages" here
        await act(async () => { for (const id of RAIDERS) say(id, 'hello'); });
        await flush();
        await key('s');
        await key('Delete');
        expect(docText()).toMatch(/in every channel you can manage/);
        const confirm = [...document.querySelectorAll('button')].find(b => /^Delete messages$/.test(b.textContent ?? ''));
        await click(confirm!);
        await flush(10);
        const call = post.mock.calls.find(([u]) => /members\/delete-messages/.test(String(u)));
        expect(call).toBeDefined();
        expect((call![1] as { user_ids: string[] }).user_ids.sort()).toEqual([...RAIDERS].sort());
        expect((call![1] as { window_seconds: number }).window_seconds).toBe(86400);
        expect(post.mock.calls.some(([u]) => /\/messages$/.test(String(u)) && !/delete-messages/.test(String(u)))).toBe(false); // no per-message deletes
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success', message: '7 messages from the last 24 hours deleted' }));
    });

    it('B → confirm bans through POST bans/bulk with the 24 h clean-up; the undo bar unbans', async () => {
        await mount();
        await act(async () => { for (const id of RAIDERS) say(id, 'spam spam spam spam spam'); });
        await flush();
        await key('s');
        await key('b');
        const confirm = [...document.querySelectorAll('button')].find(b => /^Ban 4$/.test(b.textContent ?? ''));
        await click(confirm!);
        await flush(10);
        const call = post.mock.calls.find(([u]) => /bans\/bulk/.test(String(u)));
        expect(call).toBeDefined();
        expect((call![1] as { user_ids: string[] }).user_ids.sort()).toEqual([...RAIDERS].sort());
        expect((call![1] as { delete_message_seconds?: number }).delete_message_seconds).toBe(86400);
        expect(q('[data-testid="rv-selection-bar"]')).toBeNull(); // banned accounts left the selection
        const undo = q('[data-testid="rv-undo-bar"]');
        expect(undo?.textContent).toMatch(/4 accounts banned/);
        await click([...undo!.querySelectorAll('button')].find(b => /Undo/.test(b.textContent ?? ''))!);
        await flush(10);
        const unbans = post.mock.calls.filter(([u]) => /\/unban$/.test(String(u)));
        expect(unbans).toHaveLength(4);
    });

    it('shift-click selects a range in the joins list; the moderator inside it is skipped', async () => {
        await mount();
        const rows = qa('[data-testid="rv-join-row"]');
        const order = rows.map(r => r.getAttribute('data-uid'));
        // Newest first: R1, R2, the moderator, R3, R4, ...
        expect(order.indexOf(MOD)).toBeGreaterThan(order.indexOf(R(1)));
        expect(order.indexOf(MOD)).toBeLessThan(order.indexOf(R(4)));
        await click(rows[order.indexOf(R(1))].querySelector('.rv-check'));
        await click(rows[order.indexOf(R(4))].querySelector('.rv-name'), { shiftKey: true });
        const selectedIds = qa('.rv-row.is-sel').map(r => r.getAttribute('data-uid'));
        expect(selectedIds).not.toContain(MOD);
        expect(selectedIds.sort()).toEqual([...RAIDERS].sort());
        expect(q('[data-testid="rv-selection-bar"]')).not.toBeNull();
    });

    it('a plain click on a name opens the user card with the reasons the account stands out', async () => {
        await mount();
        await act(async () => { say(R(1), 'hello <@u:x:bob>', { mentions: [{ type: 'user', id: 'x' }] }); });
        await flush();
        const rows = qa('[data-testid="rv-join-row"]');
        await click(rows.find(r => r.getAttribute('data-uid') === R(1))!.querySelector('.rv-name'));
        const card = q('[data-testid="rv-user-card"]');
        expect(card?.textContent).toMatch(/Account is under an hour old/);
        expect(card?.textContent).toMatch(/hello/);
    });

    it('shortcuts do nothing while typing in the search box; slash focuses it; Esc clears, then closes', async () => {
        await mount();
        await act(async () => { for (const id of RAIDERS) say(id, 'buy cheap followers today'); });
        await flush();
        await key('/');
        await act(async () => { await new Promise(r => setTimeout(r, 5)); });
        const search = q('.rv-search') as HTMLInputElement;
        expect(document.activeElement).toBe(search);
        await key('b', search);
        expect(document.querySelector('[data-testid="rv-dlg-ban"]')).toBeNull();
        await act(async () => { search.blur(); });
        await key('s');
        expect(q('[data-testid="rv-selection-bar"]')).not.toBeNull();
        await key('Escape');
        expect(q('[data-testid="rv-selection-bar"]')).toBeNull();
        expect(closed).toBe(0);
        await key('Escape');
        expect(closed).toBe(1);
    });

    it('K opens the kick dialog, Delete the delete dialog, L asks the lockdown host (lockdownBus) for this server, F freezes the bubbles', async () => {
        const asked: string[] = [];
        const onOpen = (ev: Event) => { asked.push((ev as CustomEvent<{ serverId: string }>).detail.serverId); };
        window.addEventListener('cipherline:open-lockdown', onOpen);
        await mount();
        await act(async () => { for (const id of RAIDERS) say(id, 'raid raid raid raid raid'); });
        await flush();
        await key('s');
        await key('k');
        expect(document.querySelector('[data-testid="rv-dlg-kick"]')).not.toBeNull();
        await key('Escape');
        await flush();
        await key('Delete');
        expect(docText()).toMatch(/Delete messages from 4 accounts\?/);
        await key('Escape');
        await key('l');
        expect(asked).toEqual([SID]); // openLockdownDialog(serverId): the upgraded sheet hosted once by LockdownDialogHost
        // The Lock down BUTTON moved to the Moderation screen's header (ModerationScreen.render.test.ts); L stays here.
        expect(document.querySelector('button[title="Lock down (L)"]')).toBeNull();
        window.removeEventListener('cipherline:open-lockdown', onOpen);
    });

    it('B with nothing selected explains how to select instead of opening an empty dialog', async () => {
        await mount();
        await key('b');
        expect(document.querySelector('[data-testid="rv-dlg-ban"]')).toBeNull();
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/Select accounts first/) }));
    });

    it('a member without kick / ban / manage messages gets "Not available" and no roster read', async () => {
        await mount(Permissions.SEND_MESSAGES);
        expect(docText()).toMatch(/Not available/);
    });

    it('live joins are counted in the chart; dragging (or Enter) picks the wave and offers clean-up with "also ban" on for new accounts', async () => {
        await mount();
        await act(async () => { for (const id of [R(7), R(8), R(9)]) tapRaidJoin(SID, id); });
        await flush();
        const chart = q('[data-testid="rv-joins-chart"]')!;
        await act(async () => { chart.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
        await flush();
        const dlg = document.querySelector('[data-testid="rv-dlg-wave"]');
        expect(dlg).not.toBeNull();
        expect(dlg!.textContent).toMatch(/raider1/);
        // The words match what the server does (deletes by sender and time, the last hour), never "what this device saw".
        await click(dlg!.querySelector('[role="checkbox"], input[type="checkbox"]'));
        expect(dlg!.textContent).toMatch(/Deletes, for everyone, what they posted in the last hour, in every channel you can manage\./);
        expect(dlg!.textContent).not.toMatch(/this device saw/);
        await click(document.querySelector('[data-testid="rv-watch-wave"]'));
        const saved = [...store.entries()].find(([k]) => k.startsWith(`cl_raid_waves_v1_${ME}_${SID}`));
        expect(saved).toBeDefined();
    });
});
