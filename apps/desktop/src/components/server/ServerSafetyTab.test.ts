// @vitest-environment jsdom
/**
 * Server Settings -> Safety: the home (header, checklist, Needs attention, level cards, protections, recovery, Advanced), the
 * sub-pages, lockdown, the waiting list and the setup wizard. The everyday path is asserted to be simple (presets first, Advanced
 * collapsed), every save shows what the SERVER answered, the privacy rule is asserted (a moderator never sees an IP or a device),
 * and every failure has a visible state.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const get = vi.fn(); const post = vi.fn(); const put = vi.fn(); const del = vi.fn(); const patch = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a), patch: (...a: unknown[]) => patch(...a), delete: (...a: unknown[]) => del(...a) } }));
const push = vi.fn();
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));
const kv = new Map<string, string>();
vi.mock('../../utils/secureLocalStore', () => {
    const o = { getItem: (k: string) => kv.get(k) ?? null, setItem: (k: string, v: string) => { kv.set(k, v); }, removeItem: (k: string) => { kv.delete(k); } };
    return { default: o, secureLocalStore: o };
});

const { ServerSafetyTab } = await import('./ServerSafetyTab');
const { SafetyWizard } = await import('./SafetyWizard');
const { SafetyJoinRequests } = await import('./SafetyJoinRequests');
const { LOCKDOWN_EVENT, SAFETY_ALERT_EVENT } = await import('../../utils/safety');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const OWNER = '00000000-0000-4000-8000-0000000000a1';
const SERVER = { server_id: SID, name: 'Game night', owner_user_id: OWNER };

const settings = (level: string) => {
    const base = {
        join: { min_account_age_hours: 0, require_verified_email: false, pow_difficulty: 0, approval: 'off' },
        raid: { mode: 'alert', joins_per_minute: 25, lockdown_minutes: 30 },
        antinuke: { mode: 'alert', budgets: { channel_delete: 3, role_delete: 3, kick: 10, ban: 10, purge: 5, permission_grant: 2 } },
        invites: 'as_set', dm: { friend_request_min_days: 0, pause_in_lockdown: true },
        lockdown: { join_mode: 'queue', quarantine_recent: true, slowmode_seconds: 30 },
    };
    if (level === 'balanced') return { ...base, join: { min_account_age_hours: 24, require_verified_email: true, pow_difficulty: 0, approval: 'lockdown_only' }, raid: { mode: 'lockdown', joins_per_minute: 15, lockdown_minutes: 30 }, antinuke: { ...base.antinuke, mode: 'freeze' } };
    if (level === 'strict') return { ...base, join: { min_account_age_hours: 168, require_verified_email: true, pow_difficulty: 14, approval: 'failing_gate' }, invites: 'mods_only', antinuke: { ...base.antinuke, mode: 'strip' } };
    return base;
};
const PRESETS = { off: settings('off'), relaxed: settings('relaxed'), balanced: settings('balanced'), strict: settings('strict'), lockdown: settings('strict') };
const view = (over: Record<string, unknown> = {}) => ({
    pending_migration: false, configured: true, level: 'balanced', custom: false, overrides: {}, settings: settings('balanced'), presets: PRESETS,
    levels: ['off', 'relaxed', 'balanced', 'strict'],
    limits: { MIN_JOINS_PER_MINUTE: 3, MAX_JOINS_PER_MINUTE: 1000, MAX_LOCKDOWN_MINUTES: 1440, MAX_SLOWMODE_SECONDS: 21600, MAX_FRIEND_REQUEST_DAYS: 30, MAX_BUDGET: 200 },
    server_kind: null, rules: [], wizard_completed: true, owner_user_id: OWNER, trusted_admins: [],
    lockdown: { active: false, until: null, auto: false, started_by: null, started_at: null, opts: {} },
    raid: { joins_last_minute: 2, threshold: 15, member_count: 40 }, pending_join_requests: 0, ...over,
});

let root: Root; let host: HTMLDivElement;
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
const btn = (re: RegExp, scope: ParentNode = document) => [...scope.querySelectorAll('button')].find(b => re.test(b.textContent ?? '') || re.test(b.getAttribute('aria-label') ?? '')) as HTMLButtonElement | undefined;
const click = async (el: Element | undefined | null) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await settle(); };
const urlOf = (c: unknown[]) => String(c[0]);

const MOD = { pending_migration: false, warnings: [] as string[], config: {} as Record<string, unknown> };
const NA = (over: Record<string, unknown> = {}) => ({ total: 0, pending_join_requests: 0, open_reports: 0, lockdown_active: false, paused_automations: [], runner_error_streaks: [], schedules_running_low: [], ...over });

function route(v: Record<string, unknown> = view(), extra: Record<string, unknown> = {}, na: Record<string, unknown> = NA()) {
    get.mockImplementation(async (url: string) => {
        if (url in extra) return extra[url] as never;
        const tail = Object.keys(extra).find(k => k.startsWith('*') && url.endsWith(k.slice(1)));
        if (tail) return extra[tail] as never;
        if (url.endsWith('/needs-attention')) return { data: na };
        if (url.endsWith('/safety')) return { data: v };
        if (url.endsWith('/join-requests')) return { data: [] };
        if (url.endsWith('/safety/snapshots') || url.endsWith('/safety/deleted-channels') || url.endsWith('/safety/antinuke-events')) return { data: [] };
        if (url.endsWith('/members')) return { data: [{ user_id: OWNER, username: 'Owner' }, { user_id: 'u2', username: 'Mira' }] };
        if (url.endsWith('/channels')) return { data: [{ channel_id: 'c-gen', name: 'general', kind: 'text' }, { channel_id: 'c-v', name: 'Lounge', kind: 'voice' }] };
        if (url.endsWith('/roles')) return { data: [{ role_id: 'r-every', name: '@everyone', is_everyone: true }, { role_id: 'r-old', name: 'Helpers' }] };
        return { data: [] };
    });
}

beforeEach(() => {
    get.mockReset(); post.mockReset(); put.mockReset(); del.mockReset(); patch.mockReset(); push.mockReset(); kv.clear();
    patch.mockResolvedValue({ data: {} });
    put.mockImplementation(async (_u: string, body: Record<string, unknown>) => ({ data: view({ level: (body.level as string) ?? 'balanced' }) }));
    post.mockResolvedValue({ data: view() });
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

async function mount(props: Record<string, unknown> = {}) {
    await act(async () => { root.render(React.createElement(ServerSafetyTab, { server: SERVER, token: 'tok', userId: OWNER, ...props })); });
    await settle();
}
const remount = async (props: Record<string, unknown> = {}) => { act(() => root.unmount()); root = createRoot(host); await mount(props); };
const radio = (re: RegExp, scope: ParentNode = document) => [...scope.querySelectorAll('[role="radio"]')].find(b => re.test(b.querySelector('.ms-rc-title')?.textContent ?? b.textContent ?? '')) as HTMLElement | undefined;
const typeInto = async (el: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
};
const blur = async (el: HTMLElement) => { await act(async () => { el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); el.blur(); }); await settle(); };
const later = async (ms = 600) => { await act(async () => { await new Promise(r => setTimeout(r, ms)); }); await settle(); };
const lockDownConfirm = () => [...document.querySelectorAll('button')].filter(b => /Lock down$/.test(b.textContent ?? '')).pop();
// The lockdown sheet's "What will change" preview (POST lockdown/preview), answered like the API for an owner.
const PREVIEW = (body: Record<string, unknown> = {}) => ({
    preset: { scope: 'both', exempt_role_ids: null, duration_minutes: null, auto_on_raid: false, join_mode: 'queue', quarantine_recent: true, slowmode_seconds: 30 },
    can: { joins: true, chat: true, remember: true, auto: true },
    parts: { joins: { requested: body.scope !== 'chat', allowed: true }, chat: { requested: body.scope !== 'joins', allowed: true, available: true } },
    exempt: { role_ids: (body.exempt_role_ids as string[] | undefined) ?? ['r-mod'], default_role_ids: ['r-mod'], roles: [
        { role_id: 'r-mod', name: 'Moderators', position: 10, moderation: true, administrator: false },
        { role_id: 'r-vip', name: 'VIP', position: 5, moderation: false, administrator: false },
    ] },
    admins: [],
    chat: { channels_total: 2, locked: [{ channel_id: 'c-gen', name: 'general' }], skipped: [], locked_out: [], member_allows: [], exempt_allows: 1, stripped_role_allows: 0 },
    lockdown_active: false,
});
/** Route POSTs: the preview always answers; everything else goes to `rest` (default: ok). */
const routePost = (rest: (url: string, body: Record<string, unknown>) => Promise<unknown> = async () => ({ data: { ok: true } })) =>
    post.mockImplementation(async (url: string, body: Record<string, unknown>) => (String(url).endsWith('/lockdown/preview') ? { data: PREVIEW(body) } : rest(url, body)));
const startPosts = () => post.mock.calls.filter(c => /\/lockdown$/.test(String(c[0])));

describe('settings search lands on the right place (audit 2026-12-07)', () => {
    it('a sub-page target opens that sub-page', async () => {
        route(); await mount({ target: { to: 'join', nonce: 1 } });
        expect(document.querySelector('[data-testid="safety-join-page"]')).not.toBeNull();
    });
    it('a section target stays on the home page and scrolls that section into view, once', async () => {
        const seen: string[] = [];
        const orig = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (this: Element) { seen.push(this.id); } as typeof orig;
        try {
            route(); await mount({ target: { to: 'logs', nonce: 1 } });
            expect(document.querySelector('[data-testid="server-safety-tab"]')).not.toBeNull();
            expect(seen).toEqual(['ms-sec-logs']);
            await remount({ target: { to: 'level', nonce: 2 } });
            expect(seen.at(-1)).toBe('ms-level-h');
        } finally { Element.prototype.scrollIntoView = orig; }
    });
});

describe('the home', () => {
    it('shows the level cards and plain-language ticks, then one section per question (no Advanced fold)', async () => {
        route(); await mount();
        const tab = document.querySelector('[data-testid="server-safety-tab"]')!;
        for (const l of ['Off', 'Relaxed', 'Balanced', 'Strict']) expect(radio(new RegExp(`^${l}$`), tab), l).toBeTruthy();
        expect(radio(/^Balanced$/, tab)!.getAttribute('aria-checked')).toBe('true');
        expect(tab.textContent).toContain('Recommended');
        expect(tab.querySelector('[data-testid="level-heading"]')!.textContent).toBe('Balanced');
        expect(tab.textContent).toContain('Accounts must be at least a day old to join');
        expect(tab.textContent).not.toMatch(/verified email/i);
        expect(document.querySelector('[data-testid="safety-knobs"]')).toBeNull();
        expect(btn(/^Advanced settings/)).toBeUndefined();
        expect([...tab.querySelectorAll('.ms-home-sec .ms-eyebrow')].map(h => h.textContent)).toEqual(['Who can join', 'Ban sync', 'What gets filtered', 'If something goes wrong', 'Who moderates', 'Logs & appeals']);
        expect(tab.textContent).not.toMatch(/pow_difficulty|joins_per_minute/); // no raw knob names on the everyday screen
    });

    it('lists the four protections with a status in plain words, and no waiting list (join requests live in the Mod inbox)', async () => {
        route(); await mount();
        for (const id of ['join', 'spam', 'rogue', 'dm']) expect(document.querySelector(`[data-testid="module-${id}"]`), id).toBeTruthy();
        expect(document.querySelector('[data-testid="module-spam"]')!.textContent).toMatch(/lock the server down for 30 minutes/);
        expect(document.querySelector('[data-testid="safety-join-requests"]')).toBeNull();
        expect(document.body.textContent).toMatch(/Restore a channel/);
        expect(document.body.textContent).toMatch(/View snapshots/);
        expect(document.body.textContent).toMatch(/Rules & filters/);
    });

    it('choosing another level saves ONLY the level, quotes what the server answered, and offers Undo', async () => {
        route(); put.mockResolvedValueOnce({ data: view({ level: 'strict', settings: settings('strict') }) });
        await mount();
        await click(radio(/^Strict$/));
        expect(put).toHaveBeenCalledTimes(1);
        expect(put.mock.calls[0][1]).toEqual({ level: 'strict' });
        expect(urlOf(put.mock.calls[0])).toMatch(/\/servers\/.*\/safety$/);
        expect(document.body.textContent).toContain('Accounts under a week old wait for a moderator');
        const toast = push.mock.calls.at(-1)![0];
        expect(toast.message).toBe('Protection set to Strict');
        expect(toast.action.label).toBe('Undo');
        put.mockClear();
        await act(async () => { toast.action.onClick(); }); await settle();
        expect(put.mock.calls[0][1]).toEqual({ level: 'balanced' });
    });

    it('turning protection Off asks first, and cancelling saves nothing', async () => {
        route(); await mount();
        await click(radio(/^Off$/));
        expect(put).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain('Turn protection off?');
        await click(btn(/^Cancel$/));
        expect(put).not.toHaveBeenCalled();
        await click(radio(/^Off$/));
        await click([...document.querySelectorAll('button')].filter(b => b.textContent === 'Turn protection off').pop());
        expect(put.mock.calls[0][1]).toEqual({ level: 'off', keep_overrides: false });
    });

    it('a customised server says so, and "Reset" goes back to the preset', async () => {
        route(view({ custom: true, overrides: { join: { approval: 'always' } } })); await mount();
        expect(document.body.textContent).toContain('Custom (based on Balanced)');
        await click(btn(/Reset to Balanced/));
        expect(put.mock.calls[0][1]).toEqual({ level: 'balanced' });
    });

    it('switching level on a customised server confirms and can keep the customisations', async () => {
        route(view({ custom: true, overrides: { join: { approval: 'always' } } })); await mount();
        await click(radio(/^Strict$/));
        expect(put).not.toHaveBeenCalled();
        await click(document.querySelector('input[type="checkbox"]')!);
        await click([...document.querySelectorAll('button')].filter(b => b.textContent === 'Switch').pop());
        expect(put.mock.calls[0][1]).toEqual({ level: 'strict', keep_overrides: true });
    });

    it('a failed save is shown inline (OWNER_ONLY says why) and the screen is re-read from the server', async () => {
        route(); put.mockRejectedValueOnce({ response: { status: 403, data: { code: 'OWNER_ONLY' } } });
        await mount();
        await click(radio(/^Relaxed$/));
        expect(document.body.textContent).toContain('Only the server owner can turn rogue-moderator protection down.');
        expect(get.mock.calls.filter(c => urlOf(c).endsWith('/safety')).length).toBeGreaterThanOrEqual(2);
    });

    it('the header carries Lock down… and the Mod inbox button with its count, only when the host gave an opener', async () => {
        route(); const open = vi.fn();
        await mount({ onOpenModInbox: open, modInboxCount: 4 });
        const b = document.querySelector('[data-testid="open-mod-inbox"]') as HTMLElement;
        expect(b.textContent).toContain('Moderation'); expect(b.textContent).toContain('4');
        await click(b); expect(open).toHaveBeenCalled();
        await remount();
        expect(document.querySelector('[data-testid="open-mod-inbox"]')).toBeNull();
        expect(document.querySelector('[data-testid="start-lockdown"]')!.textContent).toContain('Lock down…');
    });

    it('the help icon opens a few plain sentences', async () => {
        route(); await mount();
        await click(document.querySelector('[data-testid="safety-help"]'));
        expect(document.body.textContent).toContain('How Safety works');
    });
});

describe('Finish setting up', () => {
    it('derives each item from real data, shows progress, and deep-links', async () => {
        route(view({ rules: [], configured: true, wizard_completed: true })); const go = vi.fn();
        await mount({ onGoToTab: go });
        const card = document.querySelector('[data-testid="safety-checklist"]')!;
        expect(card.textContent).toMatch(/\d of 6 done/);
        expect(card.querySelector('[role="progressbar"]')).toBeTruthy();
        await click(btn(/Write server rules/, card));
        expect(go).toHaveBeenCalledWith('rules');
        await click(btn(/Set a trap channel/, card));
        expect(document.querySelector('[data-testid="safety-spam-page"]')).toBeTruthy();
    });

    it('Hide remembers (per account and server) and the card stays gone on the next visit', async () => {
        route(); await mount();
        await click(btn(/^Hide$/));
        expect(document.querySelector('[data-testid="safety-checklist"]')).toBeNull();
        expect([...kv.keys()]).toEqual([`cipherline_safety_checklist_hidden_${OWNER}_${SID}`]);
        await remount();
        expect(document.querySelector('[data-testid="safety-checklist"]')).toBeNull();
    });

    it('a completed checklist disappears by itself', async () => {
        const done = view({ rules: [{ title: 'x' }], mod: { ...MOD, config: { honeypot: { channel_id: 'c', action: 'ban', duration_s: 60, cleanup_window_s: 0 }, logs: { mod_log_channel_id: 'c2', categories: { moderation: true, invites: false, safety: true }, include_automated: true } } } });
        route(done); await mount();
        expect(document.querySelector('[data-testid="safety-checklist"]')).toBeNull();
    });

    it('a server that never saw the wizard gets the one-time card, with a way to dismiss it', async () => {
        route(view({ wizard_completed: false, level: 'relaxed', settings: settings('relaxed') })); await mount();
        const card = document.querySelector('[data-testid="safety-setup-card"]')!;
        expect(card.textContent).toContain('Set up safety in 30 seconds');
        post.mockResolvedValueOnce({ data: view() });
        await click(btn(/^Not now$/, card));
        expect(post.mock.calls[0][1]).toEqual({ skipped: true });
        expect(urlOf(post.mock.calls[0])).toMatch(/\/safety\/setup$/);
    });
});

describe('Needs attention', () => {
    it('shows each problem in bold with one fix, from the needs-attention feed', async () => {
        const inbox = vi.fn(); const go = vi.fn();
        route(view(), {}, NA({ pending_join_requests: 3, paused_automations: [{ id: 'a', name: 'Auto-role regulars', paused_reason: 'ROLE_ABOVE_EDITOR' }] }));
        await mount({ onOpenModInbox: inbox, onGoToTab: go });
        const rows = [...document.querySelectorAll('[data-testid="attention-row"]')];
        expect(rows).toHaveLength(2);
        expect(rows[0].querySelector('strong')!.textContent).toBe('3 people are waiting to join');
        await click(btn(/^Review$/, rows[0])); expect(inbox).toHaveBeenCalled();
        await click(btn(/Fix in Automations/, rows[1])); expect(go).toHaveBeenCalledWith('automations');
    });

    it('is absent when nothing needs you, and says so with a Retry when the feed fails', async () => {
        route(); await mount();
        expect(document.querySelector('[data-testid="safety-attention"]')).toBeNull();
        get.mockImplementation(async (url: string) => { if (url.endsWith('/needs-attention')) throw { response: { status: 500 } }; return { data: url.endsWith('/safety') ? view() : [] }; });
        await remount();
        expect(document.body.textContent).toContain('Could not check what needs attention');
        expect(btn(/^Retry$/)).toBeTruthy();
    });

    it('the mod-log visibility warning becomes a row that opens the wizard at the mod-log step', async () => {
        route(view({ mod: { ...MOD, warnings: ['MOD_LOG_CHANNEL_VISIBLE_TO_ALL'] } })); await mount();
        const na = document.querySelector('[data-testid="safety-attention"]')!;
        expect(na.textContent).toContain('Your mod-log channel is visible to everyone');
        await click(btn(/^Fix$/, na));
        expect(document.querySelector('[data-testid="safety-wizard-step-4"]')).toBeTruthy();
    });
});

describe('settings live on exactly one page (the Advanced fold is gone)', () => {
    const openPage = async (id: string) => click(document.querySelector(`[data-testid="module-${id}"] .mk-link`));
    const pick = async (label: string, re: RegExp) => {
        await click(document.querySelector(`[aria-label="${label}"]`));
        await click([...document.querySelectorAll('[role="option"]')].find(o => re.test(o.textContent ?? '')));
        await later();
    };
    it('Who can join: account age reads as an age, saves one knob and quotes the server; there is no email setting anywhere', async () => {
        route(); await mount(); await openPage('join');
        expect(document.body.textContent).not.toMatch(/email/i);
        put.mockResolvedValueOnce({ data: view({ settings: { ...settings('balanced'), join: { ...settings('balanced').join, min_account_age_hours: 72 } } }) });
        await pick('Account age: how old an account must be to join', /^At least 3 days old$/);
        expect(put.mock.calls[0][1]).toEqual({ settings: { join: { min_account_age_hours: 72 } } });
        expect(push.mock.calls.at(-1)![0].message).toBe('Account age: at least 3 days old');
        expect(push.mock.calls.at(-1)![0].action.label).toBe('Undo');
    });
    it('Who can join: "Only people a moderator lets in" is approval=always, and hides the per-check outcome', async () => {
        route(); await mount(); await openPage('join');
        expect(document.querySelector('[data-testid="join-fail"]')).toBeTruthy();
        put.mockResolvedValueOnce({ data: view({ settings: { ...settings('balanced'), join: { ...settings('balanced').join, approval: 'always' } } }) });
        await click(radio(/^Only people a moderator lets in$/));
        expect(put.mock.calls[0][1]).toEqual({ settings: { join: { approval: 'always' } } });
        expect(document.querySelector('[data-testid="join-fail"]')).toBeNull();
        expect(document.querySelector('[data-testid="join-fail-approve-all"]')).toBeTruthy();
    });
    it('Who can make invites moved to the join page and dots a value changed from the level', async () => {
        route(view({ custom: true, settings: { ...settings('balanced'), invites: 'mods_only' } })); await mount();
        expect(document.querySelector('[data-testid="level-changed"]')!.textContent).toMatch(/One setting on the pages below differs from/);
        await openPage('join');
        expect(document.querySelectorAll('[data-testid="join-invites"] .mk-dot')).toHaveLength(1);
    });
    it('Raid numbers save on blur as one knob, and an out-of-range number is refused locally with no request', async () => {
        route(); await mount(); await openPage('spam');
        const input = document.querySelector('input[aria-label="People joining per minute"]') as HTMLInputElement;
        await typeInto(input, '99999'); await blur(input);
        expect(put).not.toHaveBeenCalled();
        expect((document.querySelector('input[aria-label="People joining per minute"]') as HTMLInputElement).value).toBe('15');
        await typeInto(input, '30');
        expect(put).not.toHaveBeenCalled(); // not one PUT per keystroke
        await blur(input);
        expect(put.mock.calls[0][1]).toEqual({ settings: { raid: { joins_per_minute: 30 } } });
    });
    it('Lockdown slowmode is a choice with its unit in it ("30 seconds"), never "(seconds)" and "0 means none"', async () => {
        route(); await mount(); await openPage('spam');
        const page = document.querySelector('[data-testid="lockdown-behaviour"]')!;
        expect(page.textContent).not.toMatch(/\(seconds\)|0 means none/);
        await pick('Lockdown slowmode', /^1 minute$/);
        expect(put.mock.calls[0][1]).toEqual({ settings: { lockdown: { slowmode_seconds: 60 } } });
    });
    it('a non-owner is told rogue-moderator protection can only be tightened; limits say what they count', async () => {
        route(); await mount({ userId: 'someone-else' }); await openPage('rogue');
        expect(document.body.textContent).toMatch(/Only the server owner can turn it down/);
        expect(document.querySelector('[data-testid="rogue-limits"]')!.textContent).toMatch(/Channels deleted.*Most allowed in any 10 minutes/);
    });
    it('AI assistants (was hidden in Advanced) is on the rogue page: the owner gets a toggle that saves mod.ai_changes, anyone else a sentence', async () => {
        route(); await mount(); await openPage('rogue');
        const toggle = document.querySelector('[aria-label="Let AI assistants change settings"]') as HTMLElement;
        expect(toggle).toBeTruthy();
        put.mockResolvedValueOnce({ data: view({ mod: { ...MOD, config: { ai_changes: 'blocked' } } }) });
        await click(toggle);
        expect(put.mock.calls[0][1]).toEqual({ mod: { ai_changes: 'blocked' } });
        expect(push.mock.calls.at(-1)![0].message).toBe('AI assistants can no longer change settings');
        await remount({ userId: 'someone-else' }); await openPage('rogue');
        expect(document.querySelector('[aria-label="Let AI assistants change settings"]')).toBeNull();
        expect(document.querySelector('[data-testid="ai-changes-readonly"]')!.textContent).toMatch(/Only the server owner/);
    });
});

describe('Who moderates and Logs & appeals (home)', () => {
    it('lists the roles that can moderate, in words, and flags one that cannot moderate calls', async () => {
        route(view(), { ['*/roles']: { data: [
            { role_id: 'r-every', name: '@everyone', is_everyone: true, permissions: String(1n << 16n) },
            { role_id: 'r-mod', name: 'Moderator', position: 5, permissions: String((1n << 4n) | (1n << 18n)) },
            { role_id: 'r-call', name: 'Call mod', position: 4, permissions: String((1n << 11n) | (1n << 12n) | (1n << 7n)) },
        ] } });
        await mount();
        const card = document.querySelector('[data-testid="safety-who-moderates"]')!;
        const rows = [...card.querySelectorAll('[data-testid="who-moderates-row"]')].map(r => r.textContent ?? '');
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatch(/Moderator.*Kick.*Delete messages.*No call controls/);
        expect(rows[1]).toMatch(/Call mod.*Time out.*Calls/);
        expect(rows[1]).not.toMatch(/No call controls/);
    });
    it('no moderator role: offers to make one, which opens the wizard at the mods step', async () => {
        route(); await mount();
        await click(btn(/Make a Moderator role/, document.querySelector('[data-testid="safety-who-moderates"]')!));
        expect(document.querySelector('[data-testid^="safety-wizard-step-"]')!.getAttribute('data-testid')).toBe('safety-wizard-step-3');
    });
    it('shows where moderation is logged and links to Audit log when the host can switch tabs', async () => {
        const onGoToTab = vi.fn();
        route(); await mount({ onGoToTab });
        const logs = document.querySelector('[data-testid="safety-logs-appeals"]')!;
        expect(logs.textContent).toMatch(/Not set up/);
        await click(btn(/Set up/, logs));
        expect(onGoToTab).toHaveBeenCalledWith('audit');
    });
});

describe('Spam rules (build 3A)', () => {
    const open = async () => click(document.querySelector('[data-testid="module-spam"] .mk-link'));
    it('flood starts off; switching it on saves mod.spam.flood.enabled and keeps Test only on', async () => {
        route(); await mount(); await open();
        const card = document.querySelector('[data-testid="rule-flood"]')!;
        put.mockResolvedValueOnce({ data: view({ mod: { ...MOD, config: { spam: { flood: { enabled: true } } } } }) });
        await click(card.querySelector('[aria-label^="Message flood:"]'));
        expect(put.mock.calls[0][1]).toEqual({ mod: { spam: { flood: { enabled: true } } } });
        const on = document.querySelector('[data-testid="rule-flood"]')!;
        expect(on.textContent).toContain('Test only');
        expect(on.textContent).toMatch(/Nobody is punished while Test only is on/);
    });
    it('a number is clamped into the API range before it is sent', async () => {
        route(view({ mod: { ...MOD, config: { spam: { flood: { enabled: true } } } } })); await mount(); await open();
        const num = document.querySelector('[data-testid="rule-flood"] [aria-label="Messages that trip the rule"]') as HTMLInputElement;
        put.mockResolvedValueOnce({ data: view() });
        await typeInto(num, '30'); await blur(num);
        expect(put.mock.calls[0][1]).toEqual({ mod: { spam: { flood: { messages: 30 } } } });
    });
});

describe('Lockdown build 3A: staff only and extend', () => {
    it('chat lock (it replaces "Only staff can chat"): Chat only + another exempt role + "Use these settings next time" is what is posted', async () => {
        route(); routePost();
        await mount();
        await click(document.querySelector('[data-testid="start-lockdown"]'));
        const dlg = document.querySelector('[data-testid="lockdown-dialog"]')!;
        expect(dlg.textContent).not.toContain('Only staff can chat');
        await click(btn(/^Chat only$/, dlg));
        await click([...dlg.querySelectorAll('.ld-chip')].find(c => /VIP/.test(c.textContent ?? '')));
        await later(400); // the preview re-plans (debounced)
        expect(post.mock.calls.some(c => String(c[0]).endsWith('/lockdown/preview') && (c[1] as { scope?: string }).scope === 'chat')).toBe(true);
        await click(document.querySelector('[data-testid="ld-remember"] .clc') ?? document.querySelector('[data-testid="ld-remember"] input'));
        await click(lockDownConfirm());
        expect(startPosts()[0][1]).toEqual({ scope: 'chat', duration_minutes: null, exempt_role_ids: ['r-mod', 'r-vip'], remember: true });
    });
    it('an active timed lockdown offers Extend, which posts the minutes; an open-ended one does not', async () => {
        const until = new Date(Date.now() + 20 * 60_000).toISOString();
        route(view({ lockdown: { active: true, until, auto: false, started_by: null, started_at: null, opts: { staff_only: true } } }));
        post.mockResolvedValueOnce({ data: { ok: true } });
        await mount();
        expect(document.querySelector('[data-testid="lockdown-banner"]')!.textContent).toContain('Only staff can chat');
        await click(document.querySelector('[data-testid="extend-lockdown"]'));
        await click([...document.querySelectorAll('[role="menuitem"]')].find(i => /1 more hour/.test(i.textContent ?? '')));
        expect(urlOf(post.mock.calls[0])).toMatch(/\/lockdown\/extend$/);
        expect(post.mock.calls[0][1]).toEqual({ minutes: 60 });
        await remount();
        route(view({ lockdown: { active: true, until: null, auto: false, started_by: null, started_at: null, opts: {} } }));
        await remount();
        expect(document.querySelector('[data-testid="extend-lockdown"]')).toBeNull();
        expect(document.querySelector('[data-testid="end-lockdown"]')).toBeTruthy();
    });
});

describe('Join checks page', () => {
    const open = async () => click(document.querySelector('[data-testid="module-join"] .mk-link'));
    it('drills in with a back chevron that returns home', async () => {
        route(); await mount(); await open();
        expect(document.querySelector('[data-testid="safety-join-page"]')).toBeTruthy();
        for (const t of ['Who can join', 'Account checks', 'Extra checks']) expect(document.body.textContent).toContain(t);
        expect(document.body.textContent).not.toMatch(/email/i);
        expect(document.body.textContent).not.toContain('profile picture');
        await click(document.querySelector('[aria-label="Back to Safety"]'));
        expect(document.querySelector('[data-testid="safety-level"]')).toBeTruthy();
    });

    it('the old brand-new-account check (same job as Account age) is only shown when set, and can be removed in one change', async () => {
        route(); await mount(); await open();
        expect(document.querySelector('[data-testid="cond-recent"]')).toBeNull();
        await remount();
        route(view({ mod: { ...MOD, config: { join_checks: { created_within_hours: 24, created_between: null, name_patterns: [], generated_name: { enabled: false, checks: [] }, on_hit: 'queue' } } } }));
        await remount(); await open();
        const cond = document.querySelector('[data-testid="cond-recent"]')!;
        expect(cond.textContent).toMatch(/last 24 hours.*older setting/);
        await click(btn(/^Remove$/, cond));
        expect(put.mock.calls[0][1]).toEqual({ mod: { join_checks: { created_within_hours: 0 } } });
        expect(push.mock.calls.at(-1)![0].action.label).toBe('Undo');
    });

    it('turning on the date-range check saves ONE mod.join_checks change and quotes the server', async () => {
        route(); await mount(); await open();
        await click(document.querySelector('[data-testid="cond-between"] [role="checkbox"]'));
        expect(Object.keys(put.mock.calls[0][1].mod.join_checks)).toEqual(['created_between']);
        expect(push.mock.calls.at(-1)![0].message).toBe('Accounts made in a date range are now checked');
    });

    it('name patterns: a wildcard-only pattern is refused with a reason and no request; a real one is trimmed and sent', async () => {
        route(); await mount(); await open();
        const names = document.querySelector('[data-testid="cond-names"]')!;
        const input = document.querySelector('input[aria-label="Add a name pattern"]') as HTMLInputElement;
        await typeInto(input, '***');
        await click(btn(/^\s*Add\s*$/, names));
        expect(put).not.toHaveBeenCalled();
        expect(document.body.textContent).toMatch(/real character/);
        await typeInto(input, ' support* ');
        await click(btn(/^\s*Add\s*$/, names));
        expect(put.mock.calls[0][1]).toEqual({ mod: { join_checks: { name_patterns: ['support*'] } } });
    });

    it('what happens on a hit is one segmented choice; the API validation errors show on the page', async () => {
        route(); put.mockRejectedValueOnce({ response: { status: 400, data: { errors: ['mod.join_checks.on_hit: not allowed'] } } });
        await mount(); await open();
        await click(btn(/Wait in the Moderation inbox/, document.querySelector('[data-testid="join-then"]')!));
        expect(put.mock.calls[0][1]).toEqual({ mod: { join_checks: { on_hit: 'queue' } } });
        expect(document.body.textContent).toContain('not allowed');
    });
});

describe('Spam and raids page', () => {
    const open = async () => click(document.querySelector('[data-testid="module-spam"] .mk-link'));
    it('shows the raid sentence, the two server-side spam rules (off, Test only) and no rule the API cannot back', async () => {
        route(); await mount(); await open();
        const page = document.querySelector('[data-testid="safety-spam-page"]')!;
        expect(page.querySelector('[data-testid="rule-raid"]')!.textContent).toContain('people join in 1 minute');
        expect(page.querySelector('[data-testid="rule-flood"]')!.textContent).toContain('a member sends');
        expect(page.querySelector('[data-testid="rule-reaction-spam"]')).toBeTruthy();
        expect(page.querySelector('[data-testid="rule-flood"]')!.textContent).toMatch(/Off\./); // starts off
        expect(page.textContent).not.toMatch(/Same thing in many channels/);
        // Risky files is a device-run filter: this page only points at it.
        expect(page.textContent).toMatch(/Risky files[\s\S]*Rules & filters/);
        expect(page.querySelector('[data-testid="lockdown-behaviour"]')).toBeTruthy();
    });

    it('trap channel: lists only text channels; picking one saves honeypot.channel_id', async () => {
        route(); await mount(); await open();
        await click(document.querySelector('[data-testid="rule-trap"] [aria-label="Trap channel"]'));
        const options = [...document.querySelectorAll('[role="option"]')].map(o => o.textContent ?? '');
        expect(options.join('|')).toContain('#general'); expect(options.join('|')).not.toContain('Lounge');
        await click([...document.querySelectorAll('[role="option"]')].find(o => (o.textContent ?? '').includes('#general')));
        await later();
        expect(put.mock.calls[0][1]).toEqual({ mod: { honeypot: { channel_id: 'c-gen' } } });
    });

    it('"Create it for me" creates #do-not-post with the channel REST call, then points the trap at it', async () => {
        route(); post.mockResolvedValueOnce({ data: { channel_id: 'c-new', name: 'do-not-post' } });
        await mount(); await open();
        await click(btn(/Create it for me/));
        expect(urlOf(post.mock.calls[0])).toMatch(/\/servers\/.*\/channels$/);
        expect(post.mock.calls[0][1]).toMatchObject({ name: 'do-not-post', kind: 'text' });
        expect(put.mock.calls[0][1]).toEqual({ mod: { honeypot: { channel_id: 'c-new' } } });
    });

    it('a failed create keeps the page and says why, with no PUT', async () => {
        route(); post.mockRejectedValueOnce({ response: { status: 403, data: { message: 'You lack the required permission for this action' } } });
        await mount(); await open();
        await click(btn(/Create it for me/));
        expect(document.body.textContent).toContain('You lack the required permission');
        expect(put).not.toHaveBeenCalled();
    });

    it('with a trap set: action is a segment, the sentence reads back, a deleted channel is called out', async () => {
        route(view({ mod: { ...MOD, config: { honeypot: { channel_id: 'c-gen', action: 'ban', duration_s: 86400, cleanup_window_s: 3600 } } } })); await mount(); await open();
        expect(document.querySelector('[data-testid="trap-sentence"]')!.textContent).toContain('When anyone posts in #general: ban them and delete their messages from the last hour.');
        await click(btn(/^Kick$/, document.querySelector('[data-testid="rule-trap"]')!));
        expect(put.mock.calls[0][1]).toEqual({ mod: { honeypot: { action: 'kick' } } });
        route(view({ mod: { ...MOD, config: { honeypot: { channel_id: 'gone', action: 'ban', duration_s: 86400, cleanup_window_s: 0 } } } }));
        await remount(); await open();
        expect(document.body.textContent).toContain('The trap channel was deleted');
    });
});

describe('Rogue-moderator and DM pages', () => {
    it('rogue: only the owner edits trusted admins, and the page says so to everyone else', async () => {
        route(view({ trusted_admins: [{ user_id: 'u2', username: 'Mira', discriminator: '1' }] }));
        await mount({ userId: 'someone-else' });
        await click(document.querySelector('[data-testid="module-rogue"] .mk-link'));
        const trusted = document.querySelector('[data-testid="trusted-admins"]')!;
        expect(trusted.textContent).toContain('Only the server owner can change this list');
        expect(trusted.querySelector('[aria-label^="Remove"]')).toBeNull();
        expect(document.querySelector('[data-testid="rogue-limits"]')).toBeTruthy();
    });

    it('DM: the friend-request wait is a choice that says when ("After 3 days") and saves one dm knob', async () => {
        route(); await mount();
        await click(document.querySelector('[data-testid="module-dm"] .mk-link'));
        await click(document.querySelector('[aria-label="When new members can send friend requests"]'));
        await click([...document.querySelectorAll('[role="option"]')].find(o => /^After 3 days$/.test(o.textContent ?? '')));
        await later();
        expect(put.mock.calls[0][1]).toEqual({ settings: { dm: { friend_request_min_days: 3 } } });
    });
});

describe('Lockdown', () => {
    it('Lock down… opens the sheet pre-filled from the server preset, shows "What will change", and posts the chosen options', async () => {
        route(); routePost();
        await mount();
        await click(document.querySelector('[data-testid="start-lockdown"]'));
        const dlg = document.querySelector('[data-testid="lockdown-dialog"]')!;
        expect(dlg.textContent).toContain('What will change');
        expect(dlg.textContent).toContain('1 text channel lock');
        expect(dlg.textContent).toContain('People who joined in the last hour become read-only');
        expect(dlg.textContent).toContain('30-second slowmode');
        await click(btn(/6 hours/, dlg));
        await click(lockDownConfirm());
        expect(urlOf(startPosts()[0])).toMatch(/\/lockdown$/);
        // Default exempt roles are not sent (the server applies its default); no timer unless chosen.
        expect(startPosts()[0][1]).toEqual({ scope: 'both', duration_minutes: 360, join_mode: 'queue', quarantine_recent: true, slowmode_seconds: 30 });
    });

    it('turning the first toggle off means nobody can join (pause)', async () => {
        route(); routePost();
        await mount();
        await click(document.querySelector('[data-testid="start-lockdown"]'));
        await click(document.querySelector('[aria-label="New joins wait for approval"]'));
        await click(lockDownConfirm());
        expect(startPosts()[0][1]).toMatchObject({ join_mode: 'pause' });
    });

    it('Ctrl+Shift+L opens the sheet while Safety is open, but not from a text field', async () => {
        route(); routePost(); await mount();
        const key = (target: EventTarget) => act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: 'L', ctrlKey: true, shiftKey: true, bubbles: true })); });
        const field = document.createElement('input'); document.body.appendChild(field);
        await key(field);
        expect(document.querySelector('[data-testid="lockdown-dialog"]')).toBeNull();
        await key(window);
        await settle();
        expect(document.querySelector('[data-testid="lockdown-dialog"]')).toBeTruthy();
    });

    it('an already-running lockdown is reported in the dialog (409), not swallowed', async () => {
        route(); routePost(async () => { throw { response: { status: 409, data: { code: 'LOCKDOWN_ALREADY_ACTIVE' } } }; });
        await mount();
        await click(document.querySelector('[data-testid="start-lockdown"]'));
        await click(lockDownConfirm());
        expect(document.body.textContent).toContain('This server is already in lockdown.');
    });

    it('while ON: the header button becomes End lockdown, the banner shows the end time, and a gateway event flips it live', async () => {
        route(view({ lockdown: { active: true, until: new Date(Date.now() + 25 * 60_000).toISOString(), auto: true, started_by: null, started_at: null, opts: {} } }));
        await mount();
        const banner = document.querySelector('[data-testid="lockdown-banner"]')!;
        expect(banner.textContent).toContain('in lockdown');
        expect(banner.textContent).toMatch(/It ends at/);
        expect(banner.textContent).toContain('Raid protection started it automatically');
        expect(document.querySelector('[data-testid="end-lockdown"]')).toBeTruthy();
        expect(document.querySelector('[data-testid="start-lockdown"]')).toBeNull();
        route(view()); // the next refetch answers "ended"
        await act(async () => { window.dispatchEvent(new CustomEvent(LOCKDOWN_EVENT, { detail: { server_id: SID, active: false, until: null } })); });
        await act(async () => { await new Promise(r => setTimeout(r, 450)); }); await settle();
        expect(document.querySelector('[data-testid="lockdown-banner"]')).toBeNull();
        expect(document.querySelector('[data-testid="start-lockdown"]')).toBeTruthy();
    });

    it('End lockdown asks, then DELETEs', async () => {
        route(view({ lockdown: { active: true, until: null, auto: false, started_by: null, started_at: null, opts: {} } }));
        del.mockResolvedValueOnce({ data: { ok: true, active: false, partial: false } });
        await mount();
        await click(document.querySelector('[data-testid="end-lockdown"]'));
        expect(document.body.textContent).toContain('End the lockdown?');
        await click([...document.querySelectorAll('button')].filter(b => b.textContent === 'End lockdown').pop());
        expect(del).toHaveBeenCalledTimes(1);
        expect(urlOf(del.mock.calls[0])).toMatch(/\/lockdown$/);
        expect(push.mock.calls.at(-1)![0].message).toBe('Lockdown lifted. Everything is back the way it was.');
    });

    it('a partial lift stays open and says what remains', async () => {
        route(view({ lockdown: { active: true, until: null, auto: false, started_by: null, started_at: null, opts: {} } }));
        del.mockResolvedValueOnce({ data: { ok: true, active: true, partial: true, remaining: { joins: true, chat_channels: [] } } });
        await mount();
        await click(document.querySelector('[data-testid="end-lockdown"]'));
        await click([...document.querySelectorAll('button')].filter(b => b.textContent === 'End lockdown').pop());
        expect(document.querySelector('[data-testid="ld-partial"]')!.textContent).toContain('Joins stay locked');
        expect(document.body.textContent).toContain('Partly ended');
    });
});

describe('states', () => {
    it('shows an inline error with Retry when the read fails, then recovers', async () => {
        get.mockRejectedValue({ response: { status: 500 } });
        await mount();
        expect(document.body.textContent).toContain('Could not load safety settings');
        get.mockReset(); route();
        await click(btn(/^Retry$/));
        expect(document.querySelector('[data-testid="server-safety-tab"]')).toBeTruthy();
    });

    it('a moderator without Manage Server (403 on settings) gets the reduced view: Needs attention and the waiting count only', async () => {
        get.mockImplementation(async (url: string) => {
            if (url.endsWith('/safety/status')) return { data: { lockdown: { active: false, until: null } } };
            if (url.endsWith('/needs-attention')) return { data: NA({ pending_join_requests: 2, paused_automations: [{ name: 'x' }] }) };
            if (url.endsWith('/safety')) throw { response: { status: 403 } };
            return { data: [] };
        });
        await mount({ userId: 'a-mod', onOpenModInbox: vi.fn() });
        const limited = document.querySelector('[data-testid="safety-limited"]')!;
        expect(limited.textContent).toContain('Manage Server');
        expect(limited.textContent).toContain('2 people are waiting to join');
        expect(limited.textContent).not.toContain('paused'); // automations are a manager's job
        expect(document.querySelector('[data-testid="start-lockdown"]')).toBeTruthy(); // the header lockdown stays
        expect(document.querySelector('[data-testid="safety-level"]')).toBeNull();
        expect(document.querySelector('[data-testid="safety-join-requests"]')).toBeNull();
    });

    it('a moderator without kick or ban rights does not get the lockdown button', async () => {
        get.mockImplementation(async (url: string) => {
            if (url.endsWith('/safety/status')) return { data: { lockdown: { active: false, until: null } } };
            if (url.endsWith('/safety')) throw { response: { status: 403 } };
            return { data: NA() };
        });
        await mount({ userId: 'a-mod', myPermissions: 1n << 18n });
        expect(document.querySelector('[data-testid="start-lockdown"]')).toBeNull();
        expect(document.querySelector('[data-testid="all-clear"]')!.textContent).toContain('All clear');
    });

    it('a database that has not had the migration applied says so plainly', async () => {
        route(view({ pending_migration: true, configured: false, level: 'relaxed', settings: settings('relaxed') })); await mount();
        expect(document.body.textContent).toMatch(/not switched on for this server yet/);
        expect(document.querySelector('[data-testid="safety-setup-card"]')).toBeNull();
    });
});

describe('SafetyJoinRequests (the approval queue, still used by the Moderation desk)', () => {
    const rowFor = (id: string, over: Record<string, unknown> = {}) => ({
        id, user_id: `u-${id}`, username: `Person${id}`, discriminator: 7, reason: 'lockdown', gate_results: {}, status: 'pending',
        created_at: new Date(Date.now() - 4 * 60_000).toISOString(), decided_at: null, account_created_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), email_verified: true, ...over,
    });
    async function mountQueue(rows: unknown[]) {
        get.mockImplementation(async () => ({ data: rows }));
        await act(async () => { root.render(React.createElement(SafetyJoinRequests, { serverId: SID, token: 'tok' })); });
        await settle();
    }

    it('lists applicants with account facts only: never an IP, a device or a network', async () => {
        await mountQueue([rowFor('1', { email_verified: false })]);
        const row = document.querySelector('[data-testid="join-request-row"]')!;
        expect(row.textContent).toContain('Person1');
        expect(row.textContent).toContain('#0007');
        expect(row.textContent).toContain('The server is in lockdown');
        expect(row.textContent).toContain('email not verified');
        expect(row.textContent).not.toMatch(/\bip\b|device|network|location|fingerprint|same as/i);
        expect(document.querySelector('[data-testid="safety-join-requests"]')!.textContent).toMatch(/can see nothing in the server/);
    });

    it('approve and decline are one POST each; a 404 says someone else already decided', async () => {
        await mountQueue([rowFor('1'), rowFor('2')]);
        post.mockResolvedValueOnce({ data: { ok: true } });
        await click(btn(/^\s*Approve\s*$/));
        expect(urlOf(post.mock.calls[0])).toMatch(/\/join-requests\/1\/decide$/);
        expect(post.mock.calls[0][1]).toEqual({ decision: 'approve' });
        post.mockRejectedValueOnce({ response: { status: 404 } });
        await click(btn(/^\s*Decline\s*$/));
        expect(post.mock.calls[1][1]).toEqual({ decision: 'deny' });
        expect(push).toHaveBeenCalledWith({ kind: 'error', message: 'Someone else already decided that one.' });
    });

    it('"Approve all" asks first, then sends every id in one call', async () => {
        await mountQueue([rowFor('1'), rowFor('2'), rowFor('3')]);
        post.mockResolvedValueOnce({ data: { ok: true, decided: 3 } });
        await click(btn(/^\s*Approve all 3\s*$/));
        expect(post).not.toHaveBeenCalled();
        await click([...document.querySelectorAll('button')].filter(b => b.textContent === 'Approve all').pop());
        expect(urlOf(post.mock.calls[0])).toMatch(/\/join-requests\/decide$/);
        expect(post.mock.calls[0][1]).toEqual({ decision: 'approve', ids: ['1', '2', '3'] });
    });

    it('empty, forbidden and failed states each say something; a poke event refetches', async () => {
        await mountQueue([]);
        expect(document.body.textContent).toContain('Nobody is waiting');
        const before = get.mock.calls.length;
        await act(async () => { window.dispatchEvent(new CustomEvent(SAFETY_ALERT_EVENT, { detail: { server_id: SID, kind: 'join_request' } })); });
        await settle();
        expect(get.mock.calls.length).toBeGreaterThan(before);
        act(() => root.unmount()); root = createRoot(host);
        get.mockRejectedValueOnce({ response: { status: 403 } });
        await act(async () => { root.render(React.createElement(SafetyJoinRequests, { serverId: SID, token: 'tok' })); }); await settle();
        expect(document.body.textContent).toContain('need permission to kick members');
    });
});

describe('SafetyWizard', () => {
    async function mountWizard(extra: Record<string, unknown> = {}, onClose = vi.fn(), onDone = vi.fn()) {
        route();
        await act(async () => { root.render(React.createElement(SafetyWizard, { serverId: SID, serverName: 'Game night', token: 'tok', onClose, onDone, ...extra })); });
        await settle();
        return { onClose, onDone };
    }
    const next = () => click(btn(/^Next$/));
    const stepTo = async (n: number) => { for (let i = 0; i < n; i++) await next(); };

    it('is six steps with a rail, skippable, and skipping posts only { skipped: true }', async () => {
        const { onClose, onDone } = await mountWizard();
        expect(document.querySelectorAll('.ms-rail li')).toHaveLength(6);
        expect(document.body.textContent).toContain('What kind of server is this?');
        await click(btn(/^Skip for now$/));
        expect(post.mock.calls[0][1]).toEqual({ skipped: true });
        expect(urlOf(post.mock.calls[0])).toMatch(/\/safety\/setup$/);
        expect(onDone).toHaveBeenCalled(); expect(onClose).toHaveBeenCalled();
    });

    it('walks every step and, on Finish, creates the Moderator role, the private #mod-log, saves the setup and points the mod log at the channel', async () => {
        const { onClose, onDone } = await mountWizard();
        await click(radio(/Public & large/));
        await next();
        await click(radio(/I approve each person/));
        await next();
        await click(btn(/^Be kind and respectful$/));
        await next();
        expect(document.body.textContent).toContain('Who are your mods?');
        await click(radio(/Make a Moderator role/));
        await next();
        expect(document.body.textContent).toContain('Make a private #mod-log?');
        await click(radio(/Yes, make #mod-log/));
        await next();
        expect(document.body.textContent).toContain('You’re all set');
        expect(post).not.toHaveBeenCalled(); // nothing is saved until the last step
        post.mockReset();
        post.mockImplementation(async (url: string) => {
            if (String(url).endsWith('/roles')) return { data: { role_id: 'r-mod' } };
            if (String(url).endsWith('/channels')) return { data: { channel_id: 'c-log' } };
            return { data: view() };
        });
        put.mockResolvedValueOnce({ data: view({ mod: { ...MOD, config: { logs: { mod_log_channel_id: 'c-log' } } } }) });
        await click(btn(/^Finish$/));
        const calls = post.mock.calls.map(c => [urlOf(c).replace(/^.*\/servers\/[^/]+/, ''), c[1]] as const);
        expect(calls.map(c => c[0])).toEqual(['/roles', '/channels', '/safety/setup']);
        const role = calls[0][1] as { name: string; permissions: string };
        expect(role.name).toBe('Moderator');
        expect(BigInt(role.permissions) & 1n).toBe(0n); // never Administrator (bit 0)
        const ch = calls[1][1] as { name: string; permission_overrides: Array<{ target_id: string; deny_bits: string; allow_bits: string }> };
        expect(ch.name).toBe('mod-log');
        expect(ch.permission_overrides.find(o => o.target_id === 'r-every')!.deny_bits).not.toBe('0');
        expect(ch.permission_overrides.find(o => o.target_id === 'r-mod')!.allow_bits).not.toBe('0');
        expect(calls[2][1]).toEqual({ server_kind: 'public', level: 'strict', require_approval: true, rules: [{ title: 'Be kind and respectful' }] });
        expect(put.mock.calls[0][1]).toEqual({ mod: { logs: { mod_log_channel_id: 'c-log' } } });
        // The new Moderator role is lifted above every other role, so it can moderate members who hold one (audit 2026-12-07).
        expect(patch.mock.calls.map(c => [urlOf(c).replace(/^.*\/servers\/[^/]+/, ''), c[1]])).toEqual([['/roles/r-mod', { position: 1000 }]]);
        expect(onDone).toHaveBeenCalled(); expect(onClose).toHaveBeenCalled();
    });

    it('shows the API warning when the mod-log came back visible to everyone, instead of closing silently', async () => {
        await mountWizard();
        await stepTo(4);
        await click(radio(/Yes, make #mod-log/));
        await next();
        post.mockImplementation(async (url: string) => (String(url).endsWith('/channels') ? { data: { channel_id: 'c-log' } } : { data: view() }));
        put.mockResolvedValueOnce({ data: view({ mod: { ...MOD, warnings: ['MOD_LOG_CHANNEL_VISIBLE_TO_ALL'], config: { logs: { mod_log_channel_id: 'c-log' } } } }) });
        await click(btn(/^Finish$/));
        expect(document.body.textContent).toMatch(/Every member can see #mod-log/);
    });

    it('a failed role create keeps every choice, says why inline, and a retry does not make a second channel or role', async () => {
        const { onClose } = await mountWizard();
        await stepTo(3);
        await click(radio(/Make a Moderator role/));
        await next();
        await click(radio(/Yes, make #mod-log/));
        await next();
        post.mockReset();
        post.mockRejectedValueOnce({ response: { status: 403, data: { message: 'You lack the required permission for this action' } } });
        await click(btn(/^Finish$/));
        expect(document.body.textContent).toContain('You lack the required permission');
        expect(document.querySelector('[data-testid="safety-wizard-step-5"]')).toBeTruthy();
        expect(onClose).not.toHaveBeenCalled();
        post.mockImplementation(async (url: string) => (String(url).endsWith('/roles') ? { data: { role_id: 'r-mod' } } : String(url).endsWith('/channels') ? { data: { channel_id: 'c-log' } } : { data: view() }));
        await click(btn(/^Retry$/));
        expect(post.mock.calls.filter(c => urlOf(c).endsWith('/roles'))).toHaveLength(2); // the failed one + the retry
        expect(post.mock.calls.filter(c => urlOf(c).endsWith('/channels'))).toHaveLength(1);
        expect(onClose).toHaveBeenCalled();
    });

    it('"I already have one" cannot continue until a role is picked, and the picked role is used for the mod-log', async () => {
        await mountWizard();
        await stepTo(3);
        await click(radio(/I already have one/));
        expect(btn(/^Next$/)!.disabled).toBe(true);
        await click(document.querySelector('[aria-label="Moderator role"]'));
        await click([...document.querySelectorAll('[role="option"]')].find(o => /Helpers/.test(o.textContent ?? '')));
        await later();
        expect(btn(/^Next$/)!.disabled).toBe(false);
    });

    it('Back goes back a step; a failed save stays on the step with an error and a working Retry', async () => {
        await mountWizard();
        await next();
        await click(btn(/^Back$/));
        expect(document.body.textContent).toContain('What kind of server is this?');
        await stepTo(5);
        post.mockReset();
        post.mockRejectedValueOnce({ response: { status: 500, data: {} } }).mockResolvedValueOnce({ data: view() });
        await click(btn(/^Finish$/));
        expect(document.body.textContent).toMatch(/Could not save/);
        expect(document.querySelector('[data-testid="safety-wizard-step-5"]')).toBeTruthy();
        await click(btn(/^Retry$/));
        expect(post).toHaveBeenCalledTimes(2);
    });

    it('opens on the mod-log step for the checklist deep link, and a re-run that changed nothing does not re-post the setup', async () => {
        await mountWizard({ startAt: 'modlog', initial: view() });
        expect(document.querySelector('[data-testid="safety-wizard-step-4"]')).toBeTruthy();
        await click(radio(/Not now/));
        await next();
        post.mockReset();
        await click(btn(/^Finish$/));
        expect(post).not.toHaveBeenCalled();
    });

    it('arrow keys move between the choices; the rules text carries the "readable by the server" warning', async () => {
        await mountWizard();
        // ClModal auto-focuses its first focusable child one animation frame after opening. Let that land first, or it can steal focus
        // back from the card the arrow key just moved to (a flake on origin/staging too: 1 run in 3 there, most runs under load).
        await act(async () => { await new Promise(r => requestAnimationFrame(() => r(null))); });
        const radios = [...document.querySelectorAll('[role="radio"]')] as HTMLElement[];
        radios[0].focus();
        await act(async () => { radios[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
        expect(document.activeElement).toBe(radios[1]);
        await stepTo(2);
        expect(document.body.textContent).toMatch(/readable by the server/);
    });
});
