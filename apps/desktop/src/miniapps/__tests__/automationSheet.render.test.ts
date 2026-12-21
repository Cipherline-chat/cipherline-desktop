// @vitest-environment jsdom
/**
 * `automations.summary` and `automations.edit` (contract §17.2): what the app is told, who gets the sheet, and the sheet
 * itself (the same builder as Server Settings, with the trigger fixed to what the app named), saving through the ordinary
 * automations API.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AUTOMATION_SCHEMA, Permissions } from '@cipherline/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
const del = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a), delete: (...a: unknown[]) => del(...a), isCancel: () => false } }));
const push = vi.fn();
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));

const { createAutomationHandlers } = await import('../automations/host');
const { AutomationSheetHost } = await import('../automations/AutomationSheet');
const { currentSheet, dropSheet } = await import('../automations/sheetState');
const { matching, newAppDoc, summaryLines } = await import('../automations/appAutomations');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const INSTALL = '4d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6b';
const MEMBER = '5d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f60';
const apiErr = (status: number) => ({ response: { status, data: {} } });

const row = (id: string, trigger: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
    id, name: `Auto ${id}`, category: 'roles', trigger_kind: trigger.kind, enabled: true, mode: 'on', paused_reason: null, paused_at: null, version: 2, runs_on: 'server', updated_at: new Date().toISOString(),
    automation: { schema: AUTOMATION_SCHEMA, name: `Auto ${id}`, category: 'roles', enabled: true, mode: 'on', trigger, conditions: [], actions: [{ type: 'add_role', role_id: MEMBER }] },
    ...over,
});
const approvedRow = row('a1', { kind: 'app_submission_approved', install_id: INSTALL, box: 'signup' });
const otherBox = row('a2', { kind: 'app_submission_approved', install_id: INSTALL, box: 'other' });
const otherKind = row('a3', { kind: 'member_joined' });

let list: unknown;
let listFails: number | null;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    get.mockReset(); post.mockReset(); put.mockReset(); del.mockReset(); push.mockReset();
    listFails = null;
    list = { pending_migration: false, can_edit: true, automations: [approvedRow, otherBox, otherKind], limits: { automations: 50, schedules: 20 }, used: { total: 3, schedules: 0 } };
    get.mockImplementation(async (url: string) => {
        if (/\/automations$/.test(url)) { if (listFails) throw apiErr(listFails); return { data: list }; }
        if (/\/roles$/.test(url)) return { data: [
            { role_id: MEMBER, name: 'Member', position: 1, permissions: '0', is_everyone: false },
            { role_id: 'boss', name: 'Boss', position: 9, permissions: String(Permissions.ADMINISTRATOR), is_everyone: false },
            { role_id: 'e', name: '@everyone', position: 0, permissions: '0', is_everyone: true }] };
        if (/\/channels$/.test(url)) return { data: [{ channel_id: 'c1', name: 'sign-ups', kind: 'app' }] };
        if (/\/installs$/.test(url)) return { data: { installs: [{ install_id: INSTALL, channel_id: 'c1', app_id: 'app.cipherline.forms' }] } };
        if (/\/app-emails$/.test(url)) return { data: { addresses: [] } };
        if (/\/members$/.test(url)) return { data: [] };
        if (/\/scheduled-messages$/.test(url)) return { data: { pending_migration: false, series: [], messages: [] } };
        if (/\/templates$/.test(url)) return { data: [] };
        return { data: {} };
    });
    post.mockResolvedValue({ data: {} });
    put.mockResolvedValue({ data: {} });
    del.mockResolvedValue({ data: {} });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => dropSheet()); act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const settle = async (n = 20) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
const tick = async (ms = 20) => { await act(async () => { await new Promise(r => setTimeout(r, ms)); }); await settle(); };
const qa = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
const q = (sel: string) => document.querySelector<HTMLElement>(sel);
const btn = (re: RegExp) => qa('button').find(b => re.test((b.textContent ?? '').trim()));
const click = async (el: Element | null | undefined) => { expect(el, 'element to click').toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await tick(); };
const handlers = () => createAutomationHandlers({ serverId: SID, installId: INSTALL, appName: 'Forms', token: 'tok', userId: () => 'u1' });
/** Start `automations.edit` and draw the sheet the way the apps root does. */
async function openSheet(p: Record<string, unknown>) {
    const answer = handlers()['automations.edit'](p) as Promise<{ saved: boolean }>;
    await settle();
    await act(async () => { root.render(React.createElement(AutomationSheetHost)); });
    await tick();
    return { answer };
}

describe('what matches and how it reads', () => {
    it('matches only this app, this kind and this box', () => {
        const rows = [approvedRow, otherBox, otherKind, row('x', { kind: 'app_submission_approved', install_id: 'elsewhere', box: 'signup' })] as never[];
        expect(matching(rows, INSTALL, { on: 'approved', box: 'signup' }).map(r => r.id)).toEqual(['a1']);
        expect(matching(rows, INSTALL, { on: 'rejected', box: 'signup' })).toEqual([]);
    });
    it('keeps a line within the bridge limit and says when it is not really running', () => {
        const names = { role: () => 'x'.repeat(400) };
        const [long] = summaryLines([approvedRow as never], names as never);
        expect(Array.from(long).length).toBeLessThanOrEqual(200);
        const [off] = summaryLines([row('o', { kind: 'app_submission_approved', install_id: INSTALL, box: 'signup' }, { enabled: false }) as never], { role: () => 'Member' } as never);
        expect(off).toMatch(/\((Off|Paused)\)$/);
    });
    it('a role cannot be saved by accident: the draft has no role chosen', () => {
        const doc = newAppDoc(INSTALL, { on: 'approved', box: 'signup' });
        expect(doc).toMatchObject({ mode: 'on', trigger: { kind: 'app_submission_approved', install_id: INSTALL, box: 'signup' }, actions: [{ type: 'add_role', role_id: '' }] });
        expect(newAppDoc(INSTALL, { on: 'failed' }).actions).toEqual([{ type: 'alert_mods' }]);
    });
});

describe('automations.summary', () => {
    it('tells a manager what happens', async () => {
        const r = await handlers()['automations.summary']({ on: 'approved', box: 'signup' }) as { can_edit: boolean; lines: string[] };
        expect(r.can_edit).toBe(true);
        expect(r.lines).toHaveLength(1);
        expect(r.lines[0]).toContain('Member');
    });
    it('tells everybody else nothing', async () => {
        listFails = 403;
        expect(await handlers()['automations.summary']({ on: 'passed' })).toEqual({ can_edit: false, lines: [] });
        listFails = null;
        list = { pending_migration: false, can_edit: false, automations: [approvedRow] };
        expect(await handlers()['automations.summary']({ on: 'approved', box: 'signup' })).toEqual({ can_edit: false, lines: [] });
    });
    it('needs a box for a submission ref', async () => {
        await expect(handlers()['automations.summary']({ on: 'approved' })).rejects.toMatchObject({ code: 'MINIAPP_BAD_REQUEST' });
    });
});

describe('automations.edit', () => {
    it('opens nothing for somebody who may not change the server', async () => {
        list = { pending_migration: false, can_edit: false, automations: [] };
        await expect(handlers()['automations.edit']({ on: 'passed' })).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
        expect(currentSheet()).toBeNull();
    });
    it('with nothing set up, goes straight to the builder with the trigger fixed, saves it and answers saved', async () => {
        list = { pending_migration: false, can_edit: true, automations: [] };
        const { answer } = await openSheet({ on: 'rejected', box: 'signup' });
        expect(q('[data-testid=mab]')).toBeTruthy();
        expect(q('[data-testid=mab-app-when]')).toBeTruthy();
        expect(btn(/^Add another trigger$/)).toBeUndefined();
        // Only one sheet at a time.
        await expect(handlers()['automations.edit']({ on: 'passed' })).rejects.toMatchObject({ code: 'MINIAPP_RATE_LIMITED' });
        await click(btn(/^Save automation$/));
        const call = post.mock.calls.find(x => /\/automations$/.test(String(x[0])));
        expect(call, 'the save').toBeTruthy();
        const sent = (call![1] as { automation: { trigger: unknown; actions: unknown; mode: string } }).automation;
        expect(sent.trigger).toEqual({ kind: 'app_submission_rejected', install_id: INSTALL, box: 'signup' });
        expect(sent.actions).toEqual([{ type: 'alert_mods' }]);
        expect(sent.mode).toBe('on');
        await click(btn(/^Close$/));
        await expect(answer).resolves.toEqual({ saved: true });
        expect(currentSheet()).toBeNull();
    });
    it('lists what is there, and closing without a change answers not saved', async () => {
        const { answer } = await openSheet({ on: 'approved', box: 'signup' });
        expect(qa('.mapp-auto-list li')).toHaveLength(1);
        expect(q('.mapp-auto-list li')!.textContent).toContain('Member');
        expect(q('[data-testid=mab]')).toBeNull();
        await click(btn(/^Close$/));
        await expect(answer).resolves.toEqual({ saved: false });
    });
});
