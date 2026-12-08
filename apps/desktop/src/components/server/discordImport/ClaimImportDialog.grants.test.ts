// @vitest-environment jsdom
/**
 * The claim confirm names every role the claimant will get BEFORE Claim
 * (owner rule for D5b), flags Administrator, the channel permissions,
 * nickname and a Discord ban; a person with roles but no messages gets a
 * plain "Claim" (never "Claim 0 messages").
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ClaimableAuthor } from '../../../utils/discordClaims';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
vi.mock('axios', () => {
    const ax = { get: vi.fn(), post: vi.fn(async () => ({ data: {} })), put: vi.fn(), delete: vi.fn(), isAxiosError: () => false };
    return { default: ax, ...ax };
});

const { ClaimImportDialog } = await import('./ClaimImportDialog');

const author = (over: Partial<ClaimableAuthor> = {}): ClaimableAuthor => ({
    author_id: 'a1', server_id: 's1', server_name: 'Pixel Farm', claimed: false, claim_source: null, claimed_at: null,
    message_count: 0, imports: [], member: true,
    grants: {
        roles: [
            { role_id: 'r1', name: 'Boss', color: 0xff0000, position: 3000, administrator: true, state: 'pending' },
            { role_id: 'r2', name: 'Farmhand', color: 0x3498db, position: 1000, administrator: false, state: 'pending' },
        ],
        overrides: 2, nickname: 'Sammy', banned: false,
        granted_by: { user_id: 'u', username: 'owner', discriminator: null }, granted_at: '2026-11-22T00:00:00Z', given: false,
    },
    ...over,
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;
async function mount(a: ClaimableAuthor, mode: 'claim' | 'auto' = 'claim') {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root!.render(React.createElement(ClaimImportDialog, { open: true, mode, author: a, token: 'jwt', onClose: () => {} })); });
    return document.body;
}
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; });

describe('ClaimImportDialog with imported roles', () => {
    it('names every role, flags Administrator, lists channel permissions + nickname, and says who imported', async () => {
        const body = await mount(author());
        const roles = [...body.querySelectorAll('[data-claim-roles] li')].map(li => li.textContent?.trim());
        expect(roles).toEqual(['Boss', 'Farmhand']);
        expect(body.querySelector('[aria-label="Administrator"]')).not.toBeNull();
        expect(body.textContent).toMatch(/Administrator gives full control of Pixel Farm, the same as on Discord/);
        expect(body.querySelectorAll('.dlg-note').length).toBe(1); // the admin warning is the only callout
        expect(body.textContent).toMatch(/2 channels or categories/);
        expect(body.textContent).toMatch(/Sammy/);
        expect(body.textContent).toMatch(/@owner/);
        const claim = [...body.querySelectorAll('button')].find(b => /^Claim/.test(b.textContent ?? ''));
        expect(claim?.textContent).toBe('Claim'); // never "Claim 0 messages"
        expect(body.querySelector('[data-claim-review-toggle]')).toBeNull(); // nothing to review
    });
    it('a Discord ban is stated plainly', async () => {
        const a = author();
        const body = await mount({ ...a, grants: { ...a.grants!, banned: true } });
        expect(body.textContent).toMatch(/banned from the original server, so it is banned from Pixel Farm too/);
    });
    it('not a member yet: "you get them as soon as you join"', async () => {
        const body = await mount(author({ member: false }));
        expect(body.textContent).toMatch(/as soon as you join Pixel Farm/);
    });
    it('member since: the Discord join day is named before Claim (UTC day, never shifted by the time zone)', async () => {
        const a = author();
        const body = await mount({ ...a, grants: { ...a.grants!, member_since: '2019-04-02' } });
        expect(body.querySelector('[data-claim-member-since]')?.textContent).toBe('Apr 2, 2019on your profile in Pixel Farm');
        expect(body.querySelector('[data-claim-member-since]')?.closest('.claim-fact')?.querySelector('dt')?.textContent).toBe('Member since');
    });
    it('a member-since-only person still sees the grants block and a plain "Claim"', async () => {
        const body = await mount(author({ grants: { roles: [], overrides: 0, nickname: null, banned: false, granted_by: null, granted_at: null, given: false, member_since: '2016-01-05' } }));
        expect(body.querySelector('[data-claim-grants]')).not.toBeNull();
        expect(body.textContent).toMatch(/Member since\s*Jan 5, 2016/);
    });
    it('POSITIVE CONTROL: an author with messages and no grants keeps the old "Claim N messages" dialog, no roles block', async () => {
        const body = await mount(author({ message_count: 4, grants: null }));
        expect(body.querySelector('[data-claim-grants]')).toBeNull();
        expect([...body.querySelectorAll('button')].some(b => b.textContent === 'Claim 4 messages')).toBe(true);
    });
    it('colour 0 (Discord "no colour") maps to the neutral token, never black; real colours keep their hex', async () => {
        const { importedRoleColor: roleColor } = await import('../../../utils/discordClaims');
        expect(roleColor(0)).toBe('var(--cl-faint)');
        expect(roleColor(-1)).toBe('var(--cl-faint)');
        expect(roleColor(0x1000000)).toBe('var(--cl-faint)');
        expect(roleColor(0x3498db)).toBe('#3498db');
        expect(roleColor(1)).toBe('#000001');
        const body = await mount(author());
        const dot = body.querySelector('[data-claim-roles] .claim-role-dot') as HTMLElement;
        expect(dot.style.backgroundColor).toBe('rgb(255, 0, 0)'); // Boss, 0xff0000, rendered
    });
    it('a roles-only claim does not talk about deleting messages', async () => {
        const body = await mount(author());
        expect(body.textContent).toMatch(/You can undo this any time in Settings, Activity & Style, Discord\./);
        expect(body.textContent).not.toMatch(/delete these messages/);
    });
});

describe('ClaimImportDialog auto notice (roles came with you)', () => {
    const given = (over: Partial<ClaimableAuthor> = {}) => { const a = author(over); return { ...a, grants: { ...a.grants!, given: true } }; };
    it('says what you now have, keeps Report / Unclaim / OK, and OK takes first focus', async () => {
        vi.useFakeTimers();
        try {
            const body = await mount(given(), 'auto');
            await act(async () => { vi.advanceTimersByTime(200); });
            expect(body.textContent).toMatch(/Your Discord roles came with you/);
            expect(body.textContent).toMatch(/You now have/);
            expect(body.textContent).toMatch(/Not yours\?/);
            const labels = [...body.querySelectorAll('button')].map(b => b.textContent?.trim());
            expect(labels).toEqual(expect.arrayContaining(['Report', 'Unclaim', 'OK']));
            expect(document.activeElement?.textContent?.trim()).toBe('OK');
        } finally { vi.useRealTimers(); }
    });
    it('a non-admin claim shows no warning and no callout at all', async () => {
        const a = given();
        const body = await mount({ ...a, grants: { ...a.grants!, roles: [a.grants!.roles[1]] } }, 'auto');
        expect(body.querySelector('[aria-label="Administrator"]')).toBeNull();
        expect(body.textContent).not.toMatch(/Administrator gives/);
        expect(body.querySelectorAll('.dlg-note').length).toBe(0);
    });
    it('no nickname: the Nickname row is left out, the rest stays', async () => {
        const a = given();
        const body = await mount({ ...a, grants: { ...a.grants!, nickname: null } }, 'auto');
        const rows = [...body.querySelectorAll('.claim-fact > dt')].map(d => d.textContent);
        expect(rows).toEqual(['Roles', 'Channels']);
    });
    it('Report still unclaims + reports through the same call, then only OK is left', async () => {
        const axios = (await import('axios')).default as unknown as { post: ReturnType<typeof vi.fn> };
        axios.post.mockResolvedValueOnce({ data: { reported: true } });
        const body = await mount(given(), 'auto');
        const report = body.querySelector('[data-claim-report]') as HTMLButtonElement;
        await act(async () => { report.click(); });
        expect(axios.post).toHaveBeenCalled();
        expect(String(axios.post.mock.calls.at(-1)?.[0])).toMatch(/report/);
        expect(body.textContent).toMatch(/Unclaimed and reported/);
        expect([...body.querySelectorAll('button')].map(b => b.textContent?.trim())).toEqual(['OK']);
    });
});
