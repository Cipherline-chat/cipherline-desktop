// @vitest-environment jsdom
/** Ban by ID: paste ids, validation, the typed-count gate from 10 ids, one ban per id in turn, per-row results, "Replace" for an already-banned id, REASON_REQUIRED. */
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

const get = vi.fn();
const post = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), isCancel: () => false } }));
const push = vi.fn();
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));

const { BanByIdDialog } = await import('./BanByIdDialog');
const { resetModSettingsCache } = await import('./useModSettings');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const apiErr = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });
let settings: Record<string, unknown>;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    vi.useFakeTimers();
    resetModSettingsCache();
    get.mockReset(); post.mockReset(); push.mockReset();
    settings = { pending_migration: false, require_reason: false, confirm_recent_minutes: 10, default_timeout_s: null, ban_cleanup_default_s: null, reasons: [], ladder: { enabled: false, warn_expiry_days: null, steps: [] } };
    get.mockImplementation(async () => ({ data: settings }));
    post.mockResolvedValue({ data: { ok: true, case_number: 5 } });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.useRealTimers(); });

const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
const runTimers = async () => { for (let i = 0; i < 40; i++) { await act(async () => { await vi.advanceTimersByTimeAsync(1200); }); } };
async function mount(over: Record<string, unknown> = {}) {
    const onClose = vi.fn(); const onDone = vi.fn();
    await act(async () => { root.render(React.createElement(BanByIdDialog, { serverId: SID, serverName: 'Game night', token: 'tok', onClose, onDone, ...over } as never)); });
    await settle();
    await act(async () => { vi.advanceTimersByTime(60); });
    return { onClose, onDone };
}
const paste = async (value: string) => {
    const ta = document.querySelector('.mbi-ids') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(ta, value); ta.dispatchEvent(new Event('input', { bubbles: true })); });
};
const primary = () => [...document.querySelectorAll('.dlg-foot-actions button')].pop() as HTMLButtonElement;
const rowStatuses = () => [...document.querySelectorAll('.mbi-row')].map(r => (r as HTMLElement).dataset.status);

describe('BanByIdDialog', () => {
    it('counts valid ids, flags a bad one and keeps the button off until everything parses', async () => {
        await mount();
        expect(primary().disabled).toBe(true);
        await paste(`${id(1)}\n${id(2)}, ${id(1)}`);
        expect(document.querySelector('[data-testid="mbi-count"]')?.textContent).toBe('2 of 200 max');
        expect(primary().disabled).toBe(false);
        expect(primary().textContent?.trim()).toBe('Ban 2 people forever');
        await paste(`${id(1)}\nnope`);
        expect(document.querySelector('[data-testid="mbi-invalid"]')?.textContent).toMatch(/Not a user id: nope/);
        expect(primary().disabled).toBe(true);
    });

    it('bans each id with its own POST members/:uid/ban, in order, then shows per-row results', async () => {
        const { onDone } = await mount();
        post.mockImplementation(async (url: string) => {
            if (String(url).includes(id(2))) throw apiErr(409, { code: 'ALREADY_BANNED' });
            if (String(url).includes(id(3))) throw apiErr(404, { message: 'User not found' });
            if (String(url).includes(id(4))) throw apiErr(403, { code: 'PROTECTED_ROLE', message: 'Protected' });
            return { data: { ok: true, case_number: 5 } };
        });
        await paste([1, 2, 3, 4].map(id).join('\n'));
        await act(async () => { primary().click(); });
        await runTimers();
        expect(post.mock.calls.map(c => String(c[0]).match(/members\/([^/]+)\/ban/)?.[1])).toEqual([id(1), id(2), id(3), id(4)]);
        expect(post.mock.calls[0][1]).toEqual({});
        expect(rowStatuses()).toEqual(['banned', 'already', 'not_found', 'protected']);
        expect(document.querySelector('[data-testid="mbi-summary"]')?.textContent).toBe('1 banned, 1 already banned, 1 not found, 1 protected');
        expect(onDone).toHaveBeenCalledWith({ banned: 1, total: 4 });
    });

    it('"Replace" on an already-banned row re-sends THAT id with confirm_duplicate', async () => {
        await mount();
        post.mockRejectedValueOnce(apiErr(409, { code: 'ALREADY_BANNED' }));
        await paste(id(2));
        await act(async () => { primary().click(); });
        await runTimers();
        expect(rowStatuses()).toEqual(['already']);
        post.mockResolvedValueOnce({ data: { ok: true, case_number: 9 } });
        await act(async () => { (document.querySelector('.mbi-act') as HTMLButtonElement).click(); });
        await settle();
        expect(post.mock.calls[1][1]).toEqual({ confirm_duplicate: true });
        expect(rowStatuses()).toEqual(['banned']);
    });

    it('ten or more ids ask the moderator to type the count; nothing is sent until it matches', async () => {
        await mount();
        await paste(Array.from({ length: 10 }, (_, i) => id(i + 1)).join('\n'));
        await act(async () => { primary().click(); });
        await settle();
        expect(post).not.toHaveBeenCalled();
        expect(document.body.textContent).toMatch(/Type 10 to confirm/);
        const input = document.querySelector('.mk-tc-input') as HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        await act(async () => { setter.call(input, '10'); input.dispatchEvent(new Event('input', { bubbles: true })); });
        const confirm = [...document.querySelectorAll('button')].find(b => /^Ban 10 people$/.test(b.textContent ?? '')) as HTMLButtonElement;
        await act(async () => { confirm.click(); });
        await runTimers();
        expect(post).toHaveBeenCalledTimes(10);
    });

    it('server canned reasons and "reason required" apply; REASON_REQUIRED stops the run', async () => {
        settings = { ...settings, require_reason: true, reasons: [{ name: 'Raid', text: 'Part of a raid' }] };
        await mount();
        await paste(id(1));
        expect(primary().disabled).toBe(true);
        const chip = [...document.querySelectorAll('.modd-chip')].find(b => b.textContent === 'Raid') as HTMLButtonElement;
        await act(async () => { chip.click(); });
        expect(primary().disabled).toBe(false);
        post.mockRejectedValueOnce(apiErr(400, { code: 'REASON_REQUIRED', message: 'x' }));
        await act(async () => { primary().click(); });
        await runTimers();
        expect(document.body.textContent).toMatch(/asks for a reason/);
        expect(rowStatuses()).toEqual(['skipped']);
    });
});
