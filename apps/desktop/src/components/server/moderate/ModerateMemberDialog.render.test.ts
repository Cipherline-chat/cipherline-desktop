// @vitest-environment jsdom
/**
 * The Moderate member dialog over the REAL moderation contract (docs/plans/mod-phase25-api.md): only the actions the viewer may take,
 * the primary button names the outcome and is the ONLY thing that sends, the server's settings drive reasons / defaults / "require a
 * reason", the warn ladder is previewed, softban rides on Kick, and every 4xx code is handled in plain words.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Permissions } from '@cipherline/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const get = vi.fn();
const post = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), isCancel: () => false } }));
const push = vi.fn();
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));
vi.mock('../../EncryptedAvatar', () => ({ EncryptedAvatar: () => React.createElement('span') }));

const { ModerateMemberDialog } = await import('./ModerateMemberDialog');
const { resetModSettingsCache } = await import('./useModSettings');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const UID = '00000000-0000-4000-8000-0000000000c1';
const ALL = (1n << 40n) - 1n;
const apiErr = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });
const NOW = Date.now();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const aCase = (over: Record<string, unknown> = {}) => ({
    case_number: 1, action: 'warn', status: 'open', reason: null, duration_s: null, expires_at: null, created_at: ago(120), ended_at: null, target_user_id: UID, target_username: 'Wren',
    target_discriminator: 7, actor_user_id: 'm', actor_username: 'Kenji', actor_kind: 'user', actor_label: null, automatic: false, ladder_step: null, parent_case_number: null, report_id: null, ...over,
});
const LADDER = { enabled: true, warn_expiry_days: 30, steps: [{ count: 3, within_days: 30, action: 'timeout', duration_s: 3600 }] };

let cases: Record<string, unknown> | (() => never) = { pending_migration: false, cases: [], next_before: null, open_warns: 0 };
let settings: Record<string, unknown> | (() => never) = { pending_migration: false, require_reason: false, confirm_recent_minutes: 10, default_timeout_s: null, ban_cleanup_default_s: null, reasons: [], ladder: { enabled: false, warn_expiry_days: null, steps: [] } };

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    vi.useFakeTimers();
    resetModSettingsCache();
    get.mockReset(); post.mockReset(); push.mockReset();
    cases = { pending_migration: false, cases: [], next_before: null, open_warns: 0 };
    settings = { pending_migration: false, require_reason: false, confirm_recent_minutes: 10, default_timeout_s: null, ban_cleanup_default_s: null, reasons: [], ladder: { enabled: false, warn_expiry_days: null, steps: [] } };
    get.mockImplementation(async (url: string) => {
        const u = String(url);
        const v = u.endsWith('/mod-settings') ? settings : u.endsWith('/cases') ? cases : {};
        if (typeof v === 'function') return (v as () => never)();
        return { data: v };
    });
    post.mockResolvedValue({ data: { ok: true, case_number: 12 } });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.useRealTimers(); });

const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
async function mount(over: Record<string, unknown> = {}) {
    const onClose = vi.fn(); const onDone = vi.fn();
    await act(async () => {
        root.render(React.createElement(ModerateMemberDialog, {
            action: 'ban', serverId: SID, serverName: 'Game night', memberId: UID, memberName: 'Wren', token: 'tok',
            myPermissions: ALL, isOwner: true, onClose, onDone, ...over,
        } as never));
    });
    await settle();
    await act(async () => { vi.advanceTimersByTime(60); });
    return { onClose, onDone };
}
const seg = () => [...document.querySelectorAll('.modd-seg button')].map(b => b.textContent?.trim());
const primary = () => [...document.querySelectorAll('.dlg-foot-actions button')].pop() as HTMLButtonElement;
const chip = (re: RegExp) => [...document.querySelectorAll('.modd-chip')].find(b => re.test(b.textContent ?? '')) as HTMLButtonElement;
const type = async (value: string) => {
    const ta = document.querySelector('.modd-card textarea') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(ta, value); ta.dispatchEvent(new Event('input', { bubbles: true })); });
};
const clickSeg = async (label: string) => { await act(async () => { ([...document.querySelectorAll('.modd-seg button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement).click(); }); };
const text = () => document.body.textContent ?? '';

describe('actions offered', () => {
    it('everything for the owner, Warn included with no capability probe', async () => {
        await mount({ action: 'warn' });
        expect(seg()).toEqual(['Warn', 'Time out', 'Kick', 'Ban']);
    });
    it('a moderator who can only kick sees only Kick, and no clean-up option (a softban needs Ban)', async () => {
        await mount({ action: 'kick', myPermissions: Permissions.KICK_MEMBERS, isOwner: false });
        expect(seg()).toEqual(['Kick']);
        expect(document.querySelector('[aria-label="Clean-up"]')).toBeNull();
    });
    it('no permission at all: says so, offers no action and nothing can be sent', async () => {
        await mount({ myPermissions: 0n, isOwner: false });
        expect(text()).toMatch(/do not have permission/);
        expect(primary().disabled).toBe(true);
    });
    it('a server without its SQL hides Warn and explains', async () => {
        cases = { pending_migration: true, cases: [], next_before: null, open_warns: 0 };
        await mount({ action: 'warn' });
        expect(seg()).toEqual(['Time out', 'Kick', 'Ban']);
        expect(text()).toMatch(/Warnings are not available on this server yet/);
        expect(document.querySelector('[data-testid="modd-hist-unavailable"]')?.textContent).toBe("History isn't available on this server yet.");
    });
});

describe('sending', () => {
    it('the primary button names the outcome and only IT sends: ban for 7 days with clean-up', async () => {
        await mount();
        await act(async () => { chip(/^7 days$/).click(); });
        await type('Raid account');
        const clean = [...document.querySelectorAll('[aria-label="Clean-up"] button')].find(b => /Last hour/.test(b.textContent ?? '')) as HTMLButtonElement;
        await act(async () => { clean.click(); });
        expect(primary().textContent?.trim()).toBe('Ban Wren for 7 days');
        expect(post).not.toHaveBeenCalled();
        await act(async () => { primary().click(); });
        await settle();
        expect(String(post.mock.calls[0][0])).toContain(`/members/${UID}/ban`);
        expect(post.mock.calls[0][1]).toEqual({ reason: 'Raid account', duration_seconds: 604800, delete_message_seconds: 3600 });
        expect(push.mock.calls[0][0].message).toBe('Wren is banned for 7 days. Case #12.');
        expect(push.mock.calls[0][0].action).toBeUndefined();
    });

    it('a timeout posts to the mute route, the toast has Case #N and a working Undo, onDone carries the case number', async () => {
        const { onDone } = await mount({ action: 'timeout' });
        await act(async () => { chip(/^10 minutes$/).click(); });
        await act(async () => { primary().click(); });
        await settle();
        expect(String(post.mock.calls[0][0])).toContain(`/members/${UID}/mute`);
        expect(post.mock.calls[0][1]).toEqual({ duration_seconds: 600 });
        const toast = push.mock.calls[0][0];
        expect(toast.message).toBe('Wren is timed out for 10 minutes. Case #12.');
        expect(toast.durationMs).toBe(10_000);
        expect(onDone).toHaveBeenCalledWith({ action: 'timeout', caseNumber: 12 });
        await act(async () => { toast.action.onClick(); });
        await settle();
        expect(post.mock.calls[1][1]).toEqual({ duration_seconds: 0 });
    });

    it('Kick + a clean-up window is a softban: its own route, delete_message_seconds, the primary says so, no Undo', async () => {
        await mount({ action: 'kick' });
        expect(primary().textContent?.trim()).toBe('Kick Wren');
        const clean = [...document.querySelectorAll('[aria-label="Clean-up"] button')].find(b => /Last day/.test(b.textContent ?? '')) as HTMLButtonElement;
        await act(async () => { clean.click(); });
        expect(primary().textContent?.trim()).toBe('Kick Wren and delete messages');
        await type('Spam wave');
        await act(async () => { primary().click(); });
        await settle();
        expect(String(post.mock.calls[0][0])).toContain(`/members/${UID}/softban`);
        expect(post.mock.calls[0][1]).toEqual({ reason: 'Spam wave', delete_message_seconds: 86400 });
        expect(push.mock.calls[0][0].action).toBeUndefined();
        expect(push.mock.calls[0][0].message).toMatch(/Case #12/);
    });

    it('a plain kick sends no clean-up and no flags', async () => {
        await mount({ action: 'kick' });
        await act(async () => { primary().click(); });
        await settle();
        expect(String(post.mock.calls[0][0])).toContain('/kick');
        expect(post.mock.calls[0][1]).toEqual({});
    });

    it('a failed request keeps what was typed and can be retried', async () => {
        post.mockRejectedValueOnce(apiErr(500, { message: 'Something broke.' }));
        await mount({ action: 'kick' });
        await type('keep this text');
        await act(async () => { primary().click(); });
        await settle();
        expect(document.querySelector('[data-testid="modd-error"]')?.textContent).toBe('Something broke.');
        expect((document.querySelector('.modd-card textarea') as HTMLTextAreaElement).value).toBe('keep this text');
        await act(async () => { primary().click(); });
        await settle();
        expect(post).toHaveBeenCalledTimes(2);
    });

    it('switching action keeps the reason and resets the duration', async () => {
        await mount({ action: 'timeout' });
        await type('Spam');
        await clickSeg('Ban');
        expect((document.querySelector('.modd-card textarea') as HTMLTextAreaElement).value).toBe('Spam');
        expect(primary().textContent?.trim()).toBe('Ban Wren forever');
    });
});

describe("the server's settings", () => {
    it('its canned reasons replace the built-in ones', async () => {
        settings = { ...(settings as object), reasons: [{ name: 'Ads', text: 'Advertising in the wrong place' }] };
        await mount({ action: 'kick' });
        const labels = [...document.querySelectorAll('[aria-label="Reason"] .modd-chip')].map(b => b.textContent);
        expect(labels).toEqual(['Ads']);
        await act(async () => { chip(/^Ads$/).click(); });
        expect((document.querySelector('.modd-card textarea') as HTMLTextAreaElement).value).toBe('Advertising in the wrong place');
    });

    it('"require a reason" comes from the server: asterisk, disabled button and the footer says why, until one is typed', async () => {
        settings = { ...(settings as object), require_reason: true };
        await mount({ action: 'kick' });
        expect(document.querySelector('.modd-star')).not.toBeNull();
        expect(primary().disabled).toBe(true);
        expect(document.querySelector('.dlg-foot-hint, .dlg-foot')?.textContent).toMatch(/Add a reason first/);
        await type('Breaking the rules');
        expect(primary().disabled).toBe(false);
        await act(async () => { primary().click(); });
        await settle();
        expect(post.mock.calls[0][1]).toEqual({ reason: 'Breaking the rules' });
    });

    it('the prop still forces "required" on, even when the server does not ask', async () => {
        await mount({ action: 'kick', requireReason: true });
        expect(primary().disabled).toBe(true);
    });

    it('default lengths are pre-selected: timeout 10 minutes; ban clean-up last day', async () => {
        settings = { ...(settings as object), default_timeout_s: 600, ban_cleanup_default_s: 86400 };
        await mount({ action: 'timeout' });
        expect(primary().textContent?.trim()).toBe('Time out Wren for 10 minutes');
        await clickSeg('Ban');
        expect((document.querySelector('[aria-label="Clean-up"] [aria-pressed="true"], [aria-label="Clean-up"] .on') ?? document.body).textContent).toBeTruthy();
        await type('x');
        await act(async () => { primary().click(); });
        await settle();
        expect(post.mock.calls[0][1]).toMatchObject({ delete_message_seconds: 86400 });
    });

    it('asks once for the settings, however many parts need them', async () => {
        await mount({ action: 'warn' });
        expect(get.mock.calls.filter(c => String(c[0]).endsWith('/mod-settings'))).toHaveLength(1);
    });
});

describe('warn', () => {
    it('previews the ladder: this would be their 3rd warning in 30 days, so they will also be timed out for 1 hour', async () => {
        settings = { ...(settings as object), ladder: LADDER };
        cases = { pending_migration: false, cases: [aCase({ case_number: 5, created_at: ago(60 * 24 * 3) }), aCase({ case_number: 4, created_at: ago(60 * 24 * 9) })], next_before: null, open_warns: 2 };
        await mount({ action: 'warn' });
        expect(document.querySelector('[data-testid="modd-ladder"]')?.textContent).toBe('This would be their 3rd warning in 30 days, so they will also be timed out for 1 hour.');
        expect(document.querySelector('[data-testid="modd-open-warns"]')?.textContent).toBe('2 open warnings');
    });

    it('sends expires_in_days only when chosen, report_id when given, and the toast says what the ladder did', async () => {
        settings = { ...(settings as object), ladder: LADDER };
        post.mockResolvedValue({ data: { ok: true, case_number: 8, warns_open: 3, ladder: { step: 1, action: 'timeout', duration_s: 3600, case_number: 9, applied: true } } });
        const { onDone } = await mount({ action: 'warn', reportId: 'rep-1' });
        const labels = [...document.querySelectorAll('[aria-label="Expires after"] .modd-chip')].map(b => b.textContent);
        expect(labels).toEqual(['30 days (server default)', '7 days', '90 days']);
        await act(async () => { chip(/^7 days$/).click(); });
        await type('Invite links');
        await act(async () => { primary().click(); });
        await settle();
        expect(String(post.mock.calls[0][0])).toContain('/warn');
        expect(post.mock.calls[0][1]).toEqual({ reason: 'Invite links', expires_in_days: 7, report_id: 'rep-1' });
        expect(push.mock.calls[0][0].message).toBe('Wren was warned. Case #8. Also timed out for 1 hour.');
        expect(onDone).toHaveBeenCalledWith({ action: 'warn', caseNumber: 8 });
    });

    it('leaves expires_in_days out when the default is kept', async () => {
        await mount({ action: 'warn' });
        await act(async () => { primary().click(); });
        await settle();
        expect(post.mock.calls[0][1]).toEqual({});
    });

    it('a 503 MIGRATION_PENDING on warn is explained, not a generic failure', async () => {
        post.mockRejectedValueOnce(apiErr(503, { code: 'MIGRATION_PENDING', message: 'x' }));
        await mount({ action: 'warn' });
        await act(async () => { primary().click(); });
        await settle();
        expect(document.querySelector('[data-testid="modd-error"]')?.textContent).toMatch(/Warnings aren't available on this server yet/);
    });
});

describe('the 4xx codes', () => {
    it('RECENT_ACTION asks "Case #7 (warn) 2 minutes ago. Do it anyway?" then re-sends with confirm_recent', async () => {
        post.mockRejectedValueOnce(apiErr(409, { code: 'RECENT_ACTION', message: 'x', recent: { case_number: 7, action: 'warn', minutes_ago: '2.0' } }));
        await mount({ action: 'kick' });
        await act(async () => { primary().click(); });
        await settle();
        expect(document.querySelector('[data-testid="modd-confirm"]')?.textContent).toBe('Case #7 (warn) 2 minutes ago. Do it anyway?');
        expect(primary().textContent?.trim()).toBe('Do it anyway');
        await act(async () => { primary().click(); });
        await settle();
        expect(post.mock.calls[1][1]).toEqual({ confirm_recent: true });
    });

    it('ALREADY_BANNED asks to replace and re-sends confirm_duplicate; ALREADY_TIMED_OUT likewise', async () => {
        post.mockRejectedValueOnce(apiErr(409, { code: 'ALREADY_BANNED', message: 'x' }));
        await mount({ action: 'ban' });
        await act(async () => { primary().click(); });
        await settle();
        expect(document.querySelector('[data-testid="modd-confirm"]')?.textContent).toBe('Already banned. Replace the reason and length?');
        await act(async () => { primary().click(); });
        await settle();
        expect(post.mock.calls[1][1]).toEqual({ confirm_duplicate: true });
    });

    it('ALREADY_TIMED_OUT shows until when and sends confirm_duplicate', async () => {
        post.mockRejectedValueOnce(apiErr(409, { code: 'ALREADY_TIMED_OUT', message: 'x', muted_until: new Date(NOW + 3_600_000).toISOString() }));
        await mount({ action: 'timeout' });
        await act(async () => { primary().click(); });
        await settle();
        expect(document.querySelector('[data-testid="modd-confirm"]')?.textContent).toMatch(/^Already timed out until .+ Replace the length\?$/);
        await act(async () => { primary().click(); });
        await settle();
        expect(post.mock.calls[1][1]).toEqual({ duration_seconds: 3600, confirm_duplicate: true });
    });

    it('a softban of someone already banned says to unban instead and offers no confirm', async () => {
        post.mockRejectedValueOnce(apiErr(409, { code: 'ALREADY_BANNED', message: 'x' }));
        await mount({ action: 'kick' });
        const clean = [...document.querySelectorAll('[aria-label="Clean-up"] button')].find(b => /Last hour/.test(b.textContent ?? '')) as HTMLButtonElement;
        await act(async () => { clean.click(); });
        await act(async () => { primary().click(); });
        await settle();
        expect(document.querySelector('[data-testid="modd-error"]')?.textContent).toBe('Already banned. Unban them instead of kicking.');
        expect(document.querySelector('[data-testid="modd-confirm"]')).toBeNull();
    });

    it('PROTECTED_ROLE shows the message with no way to confirm', async () => {
        post.mockRejectedValueOnce(apiErr(403, { code: 'PROTECTED_ROLE', message: 'That member holds a protected role.' }));
        await mount({ action: 'ban' });
        await act(async () => { primary().click(); });
        await settle();
        expect(document.querySelector('[data-testid="modd-error"]')?.textContent).toBe('That member holds a protected role.');
        expect(document.querySelector('[data-testid="modd-confirm"]')).toBeNull();
        expect(primary().textContent?.trim()).toMatch(/^Ban Wren/);
    });

    it('REASON_REQUIRED focuses the reason field', async () => {
        post.mockRejectedValueOnce(apiErr(400, { code: 'REASON_REQUIRED', message: 'This server requires a reason for this action.' }));
        await mount({ action: 'kick' });
        await act(async () => { primary().click(); });
        await settle();
        expect(document.activeElement).toBe(document.querySelector('.modd-card textarea'));
        expect(document.querySelector('[data-testid="modd-error"]')?.textContent).toMatch(/requires a reason/);
    });

    it('404 and 429 are plain words', async () => {
        post.mockRejectedValueOnce(apiErr(404, { message: 'User not found' }));
        await mount({ action: 'kick' });
        await act(async () => { primary().click(); });
        await settle();
        expect(document.querySelector('[data-testid="modd-error"]')?.textContent).toBe('User not found');
        post.mockRejectedValueOnce(apiErr(429, {}));
        await act(async () => { primary().click(); });
        await settle();
        expect(document.querySelector('[data-testid="modd-error"]')?.textContent).toMatch(/Slow down/);
    });
});

describe('history column', () => {
    it('lists the real cases: label, who, reason, pardoned and ladder links; open warnings counted', async () => {
        cases = {
            pending_migration: false, next_before: null, open_warns: 1,
            cases: [aCase({ case_number: 59, action: 'timeout', duration_s: 3600, actor_username: null, actor_label: 'Automatic', actor_kind: 'ladder', ladder_step: 1, created_at: ago(35), reason: 'Automatic: warn ladder step 1' }),
                aCase({ case_number: 58, action: 'warn', status: 'revoked', created_at: ago(60 * 48), reason: 'Links' })],
        };
        await mount();
        const hist = document.querySelector('.modd-hist')!.textContent!;
        expect(hist).toMatch(/#59/);
        expect(hist).toMatch(/Timed out 1h/);
        expect(hist).toMatch(/Automatic · 35m/);
        expect(hist).toMatch(/Warned \(pardoned\)/);
        expect(hist).toMatch(/Kenji/);
        expect(document.querySelector('[data-testid="modd-open-warns"]')?.textContent).toBe('1 open warning');
    });

    it('pre-warns from the server\'s window ("confirm_recent_minutes"), informationally', async () => {
        cases = { pending_migration: false, next_before: null, open_warns: 1, cases: [aCase({ case_number: 7, created_at: ago(2) })] };
        await mount({ action: 'kick' });
        expect(document.querySelector('[data-testid="modd-recent"]')?.textContent).toMatch(/^Case #7 \(warn\) 2 minutes ago\./);
        resetModSettingsCache();
    });

    it('no pre-warning when the server turned the check off', async () => {
        settings = { ...(settings as object), confirm_recent_minutes: 0 };
        cases = { pending_migration: false, next_before: null, open_warns: 1, cases: [aCase({ case_number: 7, created_at: ago(2) })] };
        await mount({ action: 'kick' });
        expect(document.querySelector('[data-testid="modd-recent"]')).toBeNull();
    });

    it('a 403 says so instead of failing; a 500 offers a retry', async () => {
        cases = () => { throw apiErr(403, {}); };
        await mount();
        expect(text()).toMatch(/can't see this member's history/);
        await act(async () => { root.unmount(); });
        root = createRoot(host);
        cases = () => { throw apiErr(500, {}); };
        await mount();
        expect(text()).toMatch(/History did not load/);
    });

    it('an empty history says it is their first time', async () => {
        await mount();
        expect(text()).toMatch(/This is their first time/);
    });
});

describe('End timeout (closeout)', () => {
    const FUTURE = () => new Date(Date.now() + 38 * 60_000).toISOString();
    const timedCase = (over: Record<string, unknown> = {}) => aCase({ case_number: 21, action: 'timeout', status: 'open', duration_s: 3600, expires_at: FUTURE(), ...over });
    const btn = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
    const withTimeout = () => { cases = { pending_migration: false, next_before: null, open_warns: 0, cases: [timedCase()] }; };

    it('shows the timeout and an End timeout button to a moderator who can time out, while one is in force', async () => {
        withTimeout();
        await mount({ action: 'timeout' });
        expect(document.querySelector('[data-testid="modd-timed-out"]')?.textContent).toMatch(/^Wren is timed out until /);
        expect(btn('End timeout')).toBeTruthy();
    });

    it('is not offered without a timeout in force (none, expired, or already ended)', async () => {
        await mount({ action: 'timeout' });
        expect(btn('End timeout')).toBeUndefined();
        await act(async () => { root.unmount(); });
        root = createRoot(host);
        cases = { pending_migration: false, next_before: null, open_warns: 0, cases: [timedCase({ expires_at: ago(5) }), timedCase({ case_number: 22, status: 'revoked' })] };
        await mount({ action: 'timeout' });
        expect(btn('End timeout')).toBeUndefined();
    });

    it('is not offered to someone who cannot time out (Kick only), even with a timeout in force', async () => {
        withTimeout();
        await mount({ action: 'kick', isOwner: false, myPermissions: Permissions.KICK_MEMBERS });
        expect(btn('End timeout')).toBeUndefined();
        expect(document.querySelector('[data-testid="modd-timed-out"]')).toBeNull();
    });

    it('asks first, sends nothing until confirmed, then ends it through the mute route with length 0 and reports it', async () => {
        withTimeout();
        const { onDone, onClose } = await mount({ action: 'timeout' });
        await act(async () => { btn('End timeout')!.click(); });
        expect(document.querySelector('[data-testid="modd-end-confirm"]')?.textContent).toMatch(/End Wren's timeout now\? They will be told they can chat again/);
        expect(post).not.toHaveBeenCalled();
        expect(document.querySelector('.modd-seg')).toBeNull(); // the form is out of the way while confirming
        await act(async () => { btn('End timeout')!.click(); });
        await settle();
        expect(post).toHaveBeenCalledTimes(1);
        expect(String(post.mock.calls[0][0])).toMatch(/\/members\/[^/]+\/mute$/);
        expect(post.mock.calls[0][1]).toEqual({ duration_seconds: 0 });
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success', message: "Wren's timeout ended." }));
        expect(onDone).toHaveBeenCalledWith({ action: 'timeout', ended: true });
        await act(async () => { vi.advanceTimersByTime(400); });
        expect(onClose).toHaveBeenCalled();
    });

    it('Keep timeout goes back to the form without sending anything', async () => {
        withTimeout();
        await mount({ action: 'timeout' });
        await act(async () => { btn('End timeout')!.click(); });
        await act(async () => { btn('Keep timeout')!.click(); });
        expect(post).not.toHaveBeenCalled();
        expect(document.querySelector('.modd-seg')).not.toBeNull();
        expect(document.querySelector('[data-testid="modd-end-confirm"]')).toBeNull();
    });

    it('opens straight on the confirmation from the Members tab (endTimeoutFirst + the roster\'s own muted_until)', async () => {
        await mount({ action: 'timeout', endTimeoutFirst: true, timedOutUntil: FUTURE() });
        expect(document.querySelector('[data-testid="modd-end-confirm"]')).not.toBeNull();
    });

    it('a failure shows a calm error in the dialog, stays open, and can be retried', async () => {
        withTimeout();
        const { onClose } = await mount({ action: 'timeout' });
        await act(async () => { btn('End timeout')!.click(); });
        post.mockRejectedValueOnce(apiErr(500, {}));
        await act(async () => { btn('End timeout')!.click(); });
        await settle();
        expect(document.querySelector('[data-testid="modd-error"]')?.textContent).toMatch(/could not be ended/);
        expect(onClose).not.toHaveBeenCalled();
        await act(async () => { btn('End timeout')!.click(); });
        await settle();
        expect(post).toHaveBeenCalledTimes(2);
    });

    it('the End timeout controls are real buttons (keyboard reachable) and the note is announced', async () => {
        withTimeout();
        await mount({ action: 'timeout' });
        const b = btn('End timeout')!;
        expect(b.tagName).toBe('BUTTON');
        expect(b.disabled).toBe(false);
        expect(document.querySelector('[data-testid="modd-timed-out"]')?.closest('[role]')).not.toBeNull();
    });
});
