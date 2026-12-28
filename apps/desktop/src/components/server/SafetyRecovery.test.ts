// @vitest-environment jsdom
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
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a) } }));
const push = vi.fn();
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));
const hostMocks = { SafetyHost: null as unknown };
void hostMocks;

const { SafetyRecovery } = await import('./SafetyRecovery');
const { summariseDiff } = await import('../../utils/safetyRecovery');
const { SafetyHost } = await import('./SafetyHost');
const { memberStateStore } = await import('../../utils/modState/memberStateStore');
const { waitingStore } = await import('../../utils/modState/waitingStore');
const { JOIN_DECISION_EVENT, LOCKDOWN_EVENT, SAFETY_ALERT_EVENT } = await import('../../utils/safety');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const OWNER = 'owner-1';
let root: Root; let host: HTMLDivElement;
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
const btn = (re: RegExp, scope: ParentNode = document) => [...scope.querySelectorAll('button')].find(b => re.test(b.textContent ?? '') || re.test(b.getAttribute('aria-label') ?? '')) as HTMLButtonElement | undefined;
const click = async (el: Element | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await settle(); };

const snap = { id: 's1', cause: 'pre_action', label: 'Anti-nuke: channel delete over budget', created_at: new Date(Date.now() - 600_000).toISOString(), stats: { channels: 7, roles: 4 }, actor_username: null };
const diff = {
    snapshot: { id: 's1' },
    missing: { roles: [{ id: 'r1', name: 'Mods' }], categories: [], channels: [{ id: 'c1', name: 'general', with_messages: true }, { id: 'c2', name: 'plans', with_messages: false }], dividers: 0, overrides: 2, member_roles: 3 },
    changed: { roles: [{ id: 'r2', name: 'Member', fields: ['permissions'] }], categories: [], channels: [], overrides: 1 },
};

beforeEach(() => {
    get.mockReset(); post.mockReset(); put.mockReset(); push.mockReset();
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

function routes(over: Record<string, unknown> = {}) {
    get.mockImplementation(async (url: string) => {
        if (url in over) return over[url] as never;
        if (url.endsWith('/safety/snapshots')) return { data: [snap] };
        if (url.endsWith('/safety/deleted-channels')) return { data: [{ id: 'a1', name: 'announcements', kind: 'text', deleted_at: new Date(Date.now() - 3_600_000).toISOString(), purge_at: new Date(Date.now() + 6 * 86_400_000).toISOString(), message_count: 120, messages_kept: true, deleted_by_username: 'Mal' }] };
        if (url.endsWith('/safety/antinuke-events')) return { data: [{ id: 'e1', actor_user_id: 'm1', actor_username: 'Mal', action: 'channel_delete', mode: 'strip', blocked: true, stripped_roles: 2, status: 'tripped', created_at: new Date().toISOString() }] };
        if (url.endsWith('/members')) return { data: [{ user_id: OWNER, username: 'Owner' }, { user_id: 'u2', username: 'Mira' }] };
        if (url.includes('/diff')) return { data: diff };
        return { data: [] };
    });
}
async function mount(props: Record<string, unknown> = {}) {
    await act(async () => { root.render(React.createElement(SafetyRecovery, { serverId: SID, token: 'tok', isOwner: true, canRestore: true, trustedAdmins: [], onTrustedChanged: vi.fn(), ...props })); });
    await settle();
}

describe('summariseDiff', () => {
    it('says in plain words what a restore would do', () => {
        const lines = summariseDiff(diff as never);
        expect(lines[0]).toBe('Bring back 2 channels: #general (with messages), #plans');
        expect(lines).toContain('Bring back 1 role: Mods');
        expect(lines).toContain('Restore 2 channel permissions');
        expect(lines).toContain('Give 3 role assignments back');
        expect(lines).toContain('Reset 1 changed role (Member)');
    });
    it('an unchanged server has nothing to say', () => {
        expect(summariseDiff({ missing: { roles: [], categories: [], channels: [], dividers: 0, overrides: 0, member_roles: 0 }, changed: { roles: [], categories: [], channels: [], overrides: 0 } } as never)).toEqual([]);
    });
});

describe('SafetyRecovery', () => {
    it('lists snapshots, deleted channels (kept 7 days, with messages) and anti-nuke trips', async () => {
        routes(); await mount();
        expect(document.querySelector('[data-testid="snapshot-row"]')!.textContent).toContain('Before a risky action');
        expect(document.querySelector('[data-testid="snapshot-row"]')!.textContent!.replace(/\s+/g, ' ')).toContain('7 channels, 4 roles');
        expect(document.querySelector('[data-testid="deleted-channel"]')!.textContent).toContain('#announcements');
        expect(document.querySelector('[data-testid="deleted-channel"]')!.textContent).toContain('120 messages kept');
        const ev = document.querySelector('[data-testid="antinuke-event"]')!;
        expect(ev.textContent!.replace(/\s+/g, ' ')).toContain('Mal went over the limit for deleting channels');
        expect(ev.textContent!.replace(/\s+/g, ' ')).toContain('2 roles removed');
        expect(document.body.textContent).toMatch(/Never messages/);
    });

    it('Restore a snapshot: Preview shows the diff in plain words, Restore posts, nothing before the confirm', async () => {
        routes(); post.mockResolvedValueOnce({ data: { ok: true, channels_restored: 2, roles_restored: 1, values_reset: 1 } });
        await mount();
        await click(btn(/Preview restore/));
        expect(document.body.textContent).toContain('Bring back 2 channels');
        expect(post).not.toHaveBeenCalled();
        await click([...document.querySelectorAll('button')].filter(b => b.textContent === 'Restore').pop());
        expect(post).toHaveBeenCalledTimes(1);
        expect(String(post.mock.calls[0][0])).toMatch(/\/safety\/snapshots\/s1\/restore$/);
        expect(post.mock.calls[0][1]).toEqual({ only_missing: false });
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
    });

    it('"only bring back what is missing" is passed through', async () => {
        routes(); post.mockResolvedValueOnce({ data: { ok: true } });
        await mount();
        await click(btn(/Preview restore/));
        await click(document.querySelector('input[type="checkbox"]')!);
        await click([...document.querySelectorAll('button')].filter(b => b.textContent === 'Restore').pop());
        expect(post.mock.calls[0][1]).toEqual({ only_missing: true });
    });

    it('a diff that fails to load says so inside the dialog', async () => {
        get.mockImplementation(async (url: string) => {
            if (url.includes('/diff')) throw { response: { status: 500, data: {} } };
            if (url.endsWith('/safety/snapshots')) return { data: [snap] };
            return { data: [] };
        });
        await mount();
        await click(btn(/Preview restore/));
        expect(document.body.textContent).toContain('Could not compare with this snapshot.');
    });

    it('only an authorised member sees Preview restore, and the rest is told who can', async () => {
        routes(); await mount({ canRestore: false, isOwner: false });
        expect(btn(/Preview restore/)).toBeUndefined();
        expect(document.body.textContent).toContain('Only the owner, a trusted admin or an administrator can restore a snapshot.');
        expect(document.body.textContent).not.toContain('Trusted admins'); // owner-only list
    });

    it('restoring a deleted channel is one click and says its messages came back', async () => {
        routes(); post.mockResolvedValueOnce({ data: { ok: true } });
        await mount();
        await click(btn(/Restore$/, document.querySelector('[data-testid="deleted-channel"]')!));
        expect(String(post.mock.calls[0][0])).toMatch(/\/safety\/deleted-channels\/a1\/restore$/);
        expect(push).toHaveBeenCalledWith({ kind: 'success', message: '#announcements is back with its messages.' });
    });

    it('re-reads when someone is let go elsewhere, so no stale Unfreeze button is left', async () => {
        routes(); await mount();
        expect(btn(/Unfreeze/)).toBeDefined();
        get.mockImplementation(async () => ({ data: [] }));
        await act(async () => { window.dispatchEvent(new CustomEvent('cipherline:server-blocked-changed', { detail: { server_id: SID } })); });
        await settle();
        expect(btn(/Unfreeze/)).toBeUndefined();
    });

    it('Unfreeze (owner only) posts and reports the roles given back', async () => {
        routes(); post.mockResolvedValueOnce({ data: { ok: true, roles_returned: 2 } });
        await mount();
        await click(btn(/Unfreeze and give roles back/));
        expect(String(post.mock.calls[0][0])).toMatch(/\/safety\/antinuke-events\/e1\/restore$/);
        expect(push.mock.calls[0][0].message).toContain('got 2 role(s) back');
        act(() => root.unmount()); root = createRoot(host);
        routes();
        await mount({ isOwner: false });
        expect(btn(/Unfreeze/)).toBeUndefined();
    });

    it('trusted admins: owner can add and remove; the list is saved whole', async () => {
        routes(); put.mockResolvedValue({ data: { ok: true } });
        const onChanged = vi.fn();
        await mount({ trustedAdmins: [{ user_id: 'u9', username: 'Zed', discriminator: '1' }], onTrustedChanged: onChanged });
        await click(btn(/Remove Zed from trusted admins/));
        expect(put.mock.calls[0][1]).toEqual({ user_ids: [] });
        expect(onChanged).toHaveBeenCalled();
    });

    it('a rate limit is explained, not shown as a mystery error', async () => {
        routes(); post.mockRejectedValueOnce({ response: { status: 429, data: {} } });
        await mount();
        await click(btn(/Save one now/));
        expect(push).toHaveBeenCalledWith({ kind: 'error', message: 'Slow down: this is limited to 2 a minute.' });
    });
});

describe('SafetyHost (banner, waiting requests, moderator pokes)', () => {
    async function mountHost(props: Record<string, unknown> = {}) {
        await act(async () => { root.render(React.createElement(SafetyHost, { token: 'tok', serverId: SID, serverName: 'Game night', onServersChanged: vi.fn(), ...props })); });
        await settle();
    }

    it('shows the lockdown banner for the server you are looking at, and clears it when the event says it ended', async () => {
        get.mockImplementation(async (url: string) => (url.endsWith('/safety/status') ? { data: { lockdown: { active: true, until: new Date(Date.now() + 20 * 60_000).toISOString() } } } : { data: [] }));
        await mountHost();
        // The banner is drawn by ChatPane (a calm full-width Wait-toned strip); SafetyHost only PUBLISHES the lockdown to the member-state store.
        expect(memberStateStore.get().lockdown[SID]).toBeDefined();
        await act(async () => { window.dispatchEvent(new CustomEvent(LOCKDOWN_EVENT, { detail: { server_id: SID, active: false, until: null } })); });
        expect(memberStateStore.get().lockdown[SID]).toBeUndefined();
        await act(async () => { window.dispatchEvent(new CustomEvent(LOCKDOWN_EVENT, { detail: { server_id: SID, active: true, until: null } })); });
        expect(memberStateStore.get().lockdown[SID]).toEqual({ until: null });
    });

    it('no banner for a server that is not in lockdown, and none for a different server\'s event', async () => {
        get.mockImplementation(async () => ({ data: { lockdown: { active: false, until: null } } }));
        await mountHost();
        await act(async () => { window.dispatchEvent(new CustomEvent(LOCKDOWN_EVENT, { detail: { server_id: '00000000-0000-4000-8000-0000000000ff', active: true, until: null } })); });
        expect(memberStateStore.get().lockdown[SID]).toBeUndefined();
        expect(memberStateStore.get().lockdown['00000000-0000-4000-8000-0000000000ff']).toBeUndefined();
    });

    it('restores waiting requests after a restart (for the rail tile, with NO pill at the top), and an approval reloads the server list with a toast', async () => {
        waitingStore.reset();
        const REQ = '00000000-0000-4000-8000-0000000000a1';
        get.mockImplementation(async (url: string) => (url.endsWith('/join-requests/mine') ? { data: [{ id: REQ, server_id: SID, server_name: 'Cool Club', status: 'pending' }] } : { data: { lockdown: { active: false } } }));
        const onServersChanged = vi.fn();
        await mountHost({ serverId: null, onServersChanged });
        expect(waitingStore.get()).toEqual([expect.objectContaining({ id: REQ, serverId: SID, serverName: 'Cool Club' })]);
        // Owner 2026-12-02: "I think it being in the server rail is enough" — the floating pill is gone.
        expect(document.querySelector('[data-testid="waiting-pill"]')).toBeNull();
        expect(document.body.textContent).not.toContain('Waiting for approval');
        await act(async () => { window.dispatchEvent(new CustomEvent(JOIN_DECISION_EVENT, { detail: { server_id: SID, request_id: REQ, decision: 'approved' } })); });
        expect(onServersChanged).toHaveBeenCalled();
        expect(push).toHaveBeenCalledWith({ kind: 'success', message: 'You are in: Cool Club.' });
        expect(waitingStore.get()).toEqual([]);
    });

    it('a decline is a toast AND stays as a turned-down request (audit 2026-12-07); moderator pokes are toasts (a raid is the host\'s card); a settings poke is silent', async () => {
        waitingStore.reset();
        const REQ = '00000000-0000-4000-8000-0000000000a2';
        let status = 'pending';
        get.mockImplementation(async (url: string) => (url.endsWith('/join-requests/mine')
            ? { data: [{ id: REQ, server_id: SID, server_name: 'Cool Club', status, ...(status === 'denied' ? { decided_at: new Date().toISOString() } : {}) }] }
            : { data: { lockdown: { active: false } } }));
        await mountHost();
        status = 'denied';
        await act(async () => { window.dispatchEvent(new CustomEvent(JOIN_DECISION_EVENT, { detail: { server_id: SID, request_id: REQ, decision: 'denied' } })); });
        await settle();
        expect(push).toHaveBeenCalledWith({ kind: 'info', message: 'Cool Club didn’t accept your request this time' });
        // Not gone: the rail draws a turned-down tile and the invite card / join dialog say so, even for someone who missed the toast.
        expect(waitingStore.get()).toEqual([expect.objectContaining({ id: REQ, serverId: SID, status: 'denied' })]);
        push.mockClear();
        // A raid is shown by LockdownDialogHost as a card with "Open Mod mode" / "Lock down" (LockdownSheet.render.test.ts), so no toast here.
        await act(async () => { window.dispatchEvent(new CustomEvent(SAFETY_ALERT_EVENT, { detail: { server_id: SID, kind: 'raid_detected' } })); });
        expect(push).not.toHaveBeenCalled();
        await act(async () => { window.dispatchEvent(new CustomEvent(SAFETY_ALERT_EVENT, { detail: { server_id: SID, kind: 'lockdown_started' } })); });
        expect(push).toHaveBeenCalledWith({ kind: 'warning', message: 'Another moderator locked down Game night.' }); // news, not a failure (2026-12-01)
        push.mockClear();
        await act(async () => { window.dispatchEvent(new CustomEvent(SAFETY_ALERT_EVENT, { detail: { server_id: SID, kind: 'settings_changed' } })); });
        expect(push).not.toHaveBeenCalled();
    });
});
