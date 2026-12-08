// @vitest-environment jsdom
/**
 * Report dialog, moderation phase 1:
 *  - all 12 API categories are selectable (the desktop showed 6);
 *  - a message read in a SERVER channel can also be reported to that server's moderators (metadata only);
 *  - child-safety categories and ncii can never be sent to the moderators alone;
 *  - the reporter's typed text / screenshots never go to the moderators.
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

const post = vi.fn();
vi.mock('axios', () => ({ default: { post: (...a: unknown[]) => post(...a) } }));
const { ReportModal } = await import('./ReportModal');
const { REPORT_CATEGORIES } = await import('../utils/reportCategories');

const SENDER = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const SERVER = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const CHANNEL = '4e5f6a7b-8c9d-4e0f-9a1b-2c3d4e5f6a7b';
const MESSAGE = '5f6a7b8c-9d0e-4f1a-8b2c-3d4e5f6a7b8c';
const PLATFORM_ID = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f6a7b8c9d';

const serverMessage = {
    content: { text: 'hello' }, sender_user_id: SENDER,
    id: MESSAGE, channelId: CHANNEL, serverId: SERVER, serverName: 'Game night',
};

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    vi.useFakeTimers();
    post.mockReset();
    post.mockImplementation(async (url: string) => (String(url).endsWith('/reports') && !String(url).includes('/servers/')
        ? { data: { id: PLATFORM_ID, evidence: 'none' } }
        : { data: { ok: true } }));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.useRealTimers(); });

async function mount(props: Record<string, unknown> = {}) {
    await act(async () => {
        root.render(React.createElement(ReportModal, { targetUserId: SENDER, targetUsername: 'Mira', token: 'tok', onClose: () => {}, ...props } as never));
    });
    await act(async () => { vi.advanceTimersByTime(80); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
}
async function openReasons() {
    await act(async () => { (document.querySelector('button.selt') as HTMLButtonElement).click(); });
    return [...document.querySelectorAll('[role="option"]')] as HTMLButtonElement[];
}
async function pickReason(label: string) {
    const opts = await openReasons();
    const opt = opts.find(o => o.textContent?.includes(label))!;
    await act(async () => { opt.click(); });
    await act(async () => { vi.advanceTimersByTime(400); });
}
/** An account report (no message) first says what it is about, then needs a description. */
async function pickSubject(label = 'Something else') {
    const r = [...document.querySelectorAll('[data-testid="report-subject"] [role="radio"]')].find(b => b.textContent?.includes(label)) as HTMLButtonElement;
    await act(async () => { r.click(); });
}
async function describe_(text = 'They keep messaging me after I said stop.') {
    const ta = document.querySelector('#report-description') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(ta, text); ta.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function submit() {
    await act(async () => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
}
// The design-system checkbox is a role=checkbox button inside the test-id wrapper.
const cb = (id: string) => document.querySelector(`[data-testid="${id}"] button[role="checkbox"]`) as HTMLButtonElement | null;
const on = (id: string) => cb(id)!.getAttribute('aria-checked') === 'true';
const urls = () => post.mock.calls.map(c => String(c[0]));

describe('all 12 report categories', () => {
    it('the dialog offers exactly the API\'s 12, after the placeholder', async () => {
        await mount();
        await pickSubject();
        const opts = (await openReasons()).map(o => o.textContent ?? '');
        const real = opts.filter(t => !/Select a reason/.test(t));
        expect(real).toHaveLength(12);
        expect(real).toEqual(REPORT_CATEGORIES.map(c => c.label));
        for (const label of ['Grooming', 'trafficking', 'without consent', 'Hate speech', 'Terrorism', 'Self-harm']) {
            expect(real.some(t => t.toLowerCase().includes(label.toLowerCase()))).toBe(true);
        }
    });

    it.each(REPORT_CATEGORIES.map(c => [c.label, c.value]))('"%s" is sent as report_type %s', async (label, value) => {
        await mount();
        await pickSubject();
        await pickReason(label as string);
        await describe_();
        await submit();
        expect(post).toHaveBeenCalledTimes(1);
        expect((post.mock.calls[0][1] as { report_type: string }).report_type).toBe(value);
    });
});

describe('report to this server\'s moderators', () => {
    it('is offered only for a message read in a server channel', async () => {
        await mount({ message: { content: { text: 'hi' }, sender_user_id: SENDER } }); // a DM
        expect(document.querySelector('[data-testid="report-destinations"]')).toBeNull();
        act(() => root.unmount());
        document.body.innerHTML = '';
        host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
        await mount({ message: serverMessage });
        expect(document.querySelector('[data-testid="report-destinations"]')).not.toBeNull();
        expect(document.body.textContent).toContain("Game night's moderators");
    });

    it('defaults to both; one submit files the platform report, then the mods report linked to it, metadata only', async () => {
        await mount({ message: serverMessage, initialSnippet: 'private words the reporter typed' });
        expect(on('report-to-platform')).toBe(true);
        expect(on('report-to-mods')).toBe(true);
        await pickReason('Harassment');
        await submit();
        expect(urls()).toHaveLength(2);
        expect(urls()[0]).toMatch(/\/reports$/);
        expect(urls()[1]).toContain(`/servers/${SERVER}/reports`);
        const modsBody = post.mock.calls[1][1] as Record<string, unknown>;
        expect(modsBody).toEqual({ category: 'harassment', channel_id: CHANNEL, message_id: MESSAGE, platform_report_id: PLATFORM_ID });
        // nothing the reporter typed or attached reaches the moderators
        expect(JSON.stringify(modsBody)).not.toMatch(/private words|snippet|description/);
        expect(document.body.textContent).toMatch(/Report sent/);
        expect(document.body.textContent).toMatch(/moderators were told too, without your name/);
    });

    it('mods only: unticking Cipherline sends ONLY the server report (no platform report, no evidence)', async () => {
        await mount({ message: serverMessage });
        await pickReason('Spam');
        await act(async () => { cb('report-to-platform')!.click(); });
        expect(on('report-to-platform')).toBe(false);
        await submit();
        expect(urls()).toHaveLength(1);
        expect(urls()[0]).toContain(`/servers/${SERVER}/reports`);
        expect(post.mock.calls[0][1]).toEqual({ category: 'spam', channel_id: CHANNEL, message_id: MESSAGE });
        expect(document.body.textContent).toMatch(/sent to Game night's moderators/);
    });

    it('cannot send to nobody: unticking the last destination re-ticks the other', async () => {
        await mount({ message: serverMessage });
        await act(async () => { cb('report-to-mods')!.click(); });
        expect(on('report-to-mods')).toBe(false);
        expect(on('report-to-platform')).toBe(true);
        await act(async () => { cb('report-to-platform')!.click(); });
        expect(on('report-to-mods')).toBe(true);
    });

    it.each(['Child sexual abuse', 'Grooming', 'trafficking', 'without consent'])('%s: Cipherline\'s team is locked on and cannot be unticked', async (label) => {
        await mount({ message: serverMessage });
        await pickReason(label);
        expect(on('report-to-platform')).toBe(true);
        expect(cb('report-to-platform')!.disabled).toBe(true);
        await act(async () => { cb('report-to-mods')!.click(); }); // mods optional, platform stays
        expect(on('report-to-platform')).toBe(true);
        await submit();
        expect(urls()[0]).toMatch(/\/reports$/);          // the platform report is always filed
        expect(urls()[0]).not.toContain('/servers/');
    });

    it('a child-safety report sent to both passes its platform report id to the moderators\' copy', async () => {
        await mount({ message: serverMessage });
        await pickReason('Grooming');
        await submit();
        expect(post.mock.calls[1][1]).toMatchObject({ category: 'grooming', platform_report_id: PLATFORM_ID });
    });

    it('if the moderators\' copy fails AFTER the platform report succeeded, the report still counts and the user is told', async () => {
        post.mockImplementation(async (url: string) => {
            if (String(url).includes('/servers/')) throw Object.assign(new Error('x'), { response: { status: 503, data: { code: 'MIGRATION_PENDING' } } });
            return { data: { id: PLATFORM_ID, evidence: 'none' } };
        });
        await mount({ message: serverMessage });
        await pickReason('Harassment');
        await submit();
        expect(document.body.textContent).toMatch(/Report sent/);
        expect(document.body.textContent).toMatch(/reached our team, but Game night's moderators could not receive it yet/);
    });

    it('mods-only that fails shows the error and does NOT claim success', async () => {
        post.mockImplementation(async () => { throw Object.assign(new Error('x'), { response: { status: 403, data: { message: 'You are not a member of this server' } } }); });
        await mount({ message: serverMessage });
        await pickReason('Spam');
        await act(async () => { cb('report-to-platform')!.click(); });
        await submit();
        expect(document.body.textContent).not.toMatch(/Report sent/);
        expect(document.body.textContent).toMatch(/not a member of this server/);
    });

    it('no screenshots are offered for the whole child-safety class (grooming and trafficking too, not only csam)', async () => {
        await mount({ message: serverMessage });
        await pickReason('Harassment');
        expect(document.querySelector('[data-testid="report-shots"]')).not.toBeNull();
        await pickReason('Grooming');
        expect(document.querySelector('[data-testid="report-shots"]')).toBeNull();
        expect(document.body.textContent).toMatch(/Do not capture or upload images/);
    });
});

describe('what "Report sent" says about the moderators is what actually happened (owner 2026-12-01: "the inbox doesn\'t show it")', () => {
    const modsAnswer = (data: Record<string, unknown>) => post.mockImplementation(async (url: string) => (String(url).includes('/servers/')
        ? { data } : { data: { id: PLATFORM_ID, evidence: 'none' } }));

    it('a PERSON reported from a server (member list / profile) reaches that server\'s moderators too, as a member report', async () => {
        await mount({ server: { serverId: SERVER, serverName: 'Game night' } });
        expect(document.body.textContent).toContain('Moderators never see who reported.');
        expect(document.querySelectorAll('.dlg-note')).toHaveLength(1); // one short privacy line, not two long notes
        // No message rides along here, so it first asks what the report is about.
        expect(document.querySelector('[data-testid="report-subject"]')).not.toBeNull();
        await pickSubject('Their profile');
        expect(cb('report-destinations')).not.toBeNull();
        await pickReason('Harassment');
        await describe_();
        await submit();
        const call = post.mock.calls.find(c => String(c[0]).includes(`/servers/${SERVER}/reports`));
        expect(call).toBeDefined();
        expect(call![1]).toMatchObject({ category: 'harassment', target_user_id: SENDER });
        expect(call![1]).not.toHaveProperty('message_id');
        expect(document.body.textContent).toContain("Game night's moderators were told too, without your name.");
    });

    it('without a server (a DM, the friends list) a person report goes to Cipherline only, as before', async () => {
        await mount();
        await pickSubject('Their profile');
        expect(cb('report-destinations')).toBeNull();
        await pickReason('Harassment');
        await describe_();
        await submit();
        expect(urls().some(u => u.includes('/servers/'))).toBe(false);
    });

    it('a repeat of a report the moderators still have says so, instead of claiming they were told', async () => {
        modsAnswer({ ok: true, duplicate: true, status: 'open' });
        await mount({ message: serverMessage });
        await pickReason('Spam');
        await submit();
        expect(document.body.textContent).toContain("You had already reported this to Game night's moderators, and they still have it.");
        expect(document.body.textContent).not.toContain('were told too');
    });

    it('a report of something the moderators had already handled is reopened, and the reporter is told "again"', async () => {
        modsAnswer({ ok: true, id: 'r1', status: 'open', reopened: true });
        await mount({ message: serverMessage });
        await pickReason('Spam');
        await submit();
        expect(document.body.textContent).toContain("Game night's moderators were told again, without your name.");
    });

    it('when the moderators\' copy fails, "Report sent" no longer also says they were told', async () => {
        post.mockImplementation(async (url: string) => {
            if (String(url).includes('/servers/')) throw Object.assign(new Error('x'), { response: { status: 500 } });
            return { data: { id: PLATFORM_ID, evidence: 'none' } };
        });
        await mount({ message: serverMessage });
        await pickReason('Spam');
        await submit();
        expect(document.body.textContent).toContain("could not be sent to Game night's moderators");
        expect(document.body.textContent).not.toContain('were told too');
    });
});
