// @vitest-environment jsdom
/** "+ Create a role…" in an automation's role picker: a server with no roles makes one without leaving the recipe, and it is picked. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Permissions } from '@cipherline/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const get = vi.fn();
const post = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: vi.fn(), delete: vi.fn(), isCancel: () => false } }));
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push: vi.fn() }) }));
vi.mock('./messages/MessagesPanel', () => ({ MessagesPanel: () => null, default: () => null }));

const { AutomationsTab } = await import('./AutomationsTab');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const NEW_ROLE = '5d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f60';
const MANAGE = Permissions.MANAGE_SERVER;
const EVERYONE = { role_id: 'e', name: '@everyone', position: 0, permissions: '0', is_everyone: true };

let roles: Array<Record<string, unknown>>;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    get.mockReset(); post.mockReset();
    roles = [EVERYONE];
    get.mockImplementation(async (url: string) => {
        if (/\/automations\/runs$/.test(url)) return { data: { pending_migration: false, runs: [], retention_days: 30 } };
        if (/\/automations$/.test(url)) return { data: { pending_migration: false, automations: [], limits: { automations: 50, schedules: 20 }, used: { total: 0, schedules: 0 } } };
        if (/\/roles$/.test(url)) return { data: roles };
        if (/\/channels$/.test(url)) return { data: [] };
        throw new Error('unexpected GET ' + url);
    });
    post.mockImplementation(async (url: string, body: { name?: string }) => {
        if (/\/roles$/.test(url)) {
            const made = { role_id: NEW_ROLE, name: body.name, position: 1, permissions: '0', is_everyone: false };
            roles = [EVERYONE, made];
            return { data: made };
        }
        return { data: { ok: true } };
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const settle = async (n = 12) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
const wait = async (ms: number) => { await act(async () => { await new Promise(r => setTimeout(r, ms)); }); await settle(); };
async function mount(over: Record<string, unknown> = {}, perms: bigint = MANAGE) {
    await act(async () => { root.render(React.createElement(AutomationsTab, { server: { server_id: SID, name: 'Loop Lab' }, token: 'tok', userId: 'u1', myPermissions: perms, ...over } as never)); });
    await settle();
}
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const qa = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await settle(); };
const openWelcomeRole = async () => {
    const card = q('[data-testid=mcm-recipe-welcome_role]')!;
    await click(Array.from(card.querySelectorAll('button')).find(b => b.textContent === 'Set up'));
    return q('[data-testid=mcm-recipe-welcome_role]')!;
};
const picker = (card: Element) => card.querySelector<HTMLButtonElement>('button[aria-label="Role to give for Give new members a role"]');
const optionTexts = () => qa('[role=option]').map(o => o.textContent);
const chooseOption = async (text: string) => { await click(qa('[role=option]').find(o => o.textContent === text)); await wait(260); /* ClSelect defers onChange (the row flash) */ };
const typeInto = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
};
const createBtn = () => qa('button').find(b => b.textContent === 'Create role') as HTMLButtonElement | undefined;

describe('Create a role from the Role to give picker', () => {
    it('an empty server offers only "+ Create a role…", and the hint points at it', async () => {
        await mount({ canManageRoles: true });
        const card = await openWelcomeRole();
        expect(card.textContent).toContain('Choose Create a role in the list to make one.');
        await click(picker(card));
        expect(optionTexts()).toEqual(['+ Create a role…']);
    });

    it('creates the role with the Roles tab request, then picks it and keeps the recipe open', async () => {
        await mount({ canManageRoles: true });
        let card = await openWelcomeRole();
        await click(picker(card));
        await chooseOption('+ Create a role…');
        const form = q('[data-testid=mab-create-role]')!;
        expect(form).toBeTruthy();
        expect(createBtn()!.disabled).toBe(true); // empty name
        await typeInto(form.querySelector('input')!, '  Member ');
        expect(createBtn()!.disabled).toBe(false);
        await click(createBtn());
        await wait(300);
        expect(post).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`/servers/${SID}/roles$`)), { name: 'Member' }, expect.anything());
        expect(q('[data-testid=mab-create-role]')).toBeNull();
        card = q('[data-testid=mcm-recipe-welcome_role]')!;
        expect(card.classList.contains('is-open')).toBe(true);
        expect(picker(card)!.textContent).toContain('Member');
        // Turn on sends the new role.
        await click(Array.from(card.querySelectorAll('button')).find(b => b.textContent === 'Turn on'));
        const save = post.mock.calls.find(c => /\/automations$/.test(c[0] as string));
        expect(JSON.stringify(save?.[1])).toContain(NEW_ROLE);
    });

    it('cancelling leaves nothing created and nothing picked', async () => {
        await mount({ canManageRoles: true });
        const card = await openWelcomeRole();
        await click(picker(card));
        await chooseOption('+ Create a role…');
        await click(qa('button').find(b => b.textContent === 'Cancel'));
        await wait(300);
        expect(post).not.toHaveBeenCalled();
        expect(picker(q('[data-testid=mcm-recipe-welcome_role]')!)!.textContent).toContain('Pick a role');
    });

    it('a refusal stays in the dialog with the reason', async () => {
        post.mockRejectedValueOnce({ response: { status: 403, data: { message: 'Missing permission: MANAGE_ROLES' } } });
        await mount({ canManageRoles: true });
        const card = await openWelcomeRole();
        await click(picker(card));
        await chooseOption('+ Create a role…');
        await typeInto(q('[data-testid=mab-create-role]')!.querySelector('input')!, 'Member');
        await click(createBtn());
        expect(q('[data-testid=mab-create-role]')).toBeTruthy();
        expect(q('[data-testid=mab-create-role]')!.closest('[role=dialog]')?.textContent ?? document.body.textContent).toMatch(/permission|did not work|Failed/i);
    });

    it('an invalid name is explained and cannot be sent', async () => {
        await mount({ canManageRoles: true });
        const card = await openWelcomeRole();
        await click(picker(card));
        await chooseOption('+ Create a role…');
        await typeInto(q('[data-testid=mab-create-role]')!.querySelector('input')!, 'x'.repeat(51));
        expect(createBtn()!.disabled).toBe(true);
        expect(q('[data-testid=mab-create-role] [role=alert]')).toBeTruthy();
    });

    it('the days typed before creating the role are still there after it is picked (Give a role for a while)', async () => {
        await mount({ canManageRoles: true });
        const cardOf = () => q('[data-testid=mcm-recipe-timed_role]')!;
        await click(Array.from(cardOf().querySelectorAll('button')).find(b => b.textContent === 'Set up'));
        const days = () => cardOf().querySelector<HTMLInputElement>('input[aria-label="Lasts for for Give a role for a while"]')!;
        await typeInto(days(), '30');
        expect(days().value).toBe('30');
        await click(cardOf().querySelector('button[aria-label="Role to give for Give a role for a while"]'));
        await chooseOption('+ Create a role…');
        await typeInto(q('[data-testid=mab-create-role]')!.querySelector('input')!, 'Trial');
        await click(createBtn());
        await wait(300);
        expect(cardOf().classList.contains('is-open')).toBe(true);
        expect(cardOf().querySelector('button[aria-label="Role to give for Give a role for a while"]')!.textContent).toContain('Trial');
        expect(days().value).toBe('30');
    });

    it('the name field has the cursor when the dialog opens', async () => {
        await mount({ canManageRoles: true });
        const card = await openWelcomeRole();
        await click(picker(card));
        await chooseOption('+ Create a role…');
        await wait(150);
        expect(document.activeElement).toBe(q('[data-testid=mab-create-role]')!.querySelector('input'));
    });

    it('a name that already exists says so and can pick the existing role instead of making a twin', async () => {
        roles = [EVERYONE, { role_id: NEW_ROLE, name: 'Trial', position: 1, permissions: '0', is_everyone: false }];
        await mount({ canManageRoles: true });
        const card = await openWelcomeRole();
        await click(picker(card));
        expect(optionTexts()).toEqual(['Trial', '+ Create a role…']); // existing roles first, the create row last
        await chooseOption('+ Create a role…');
        await typeInto(q('[data-testid=mab-create-role]')!.querySelector('input')!, ' trial ');
        expect(q('[data-testid=mab-create-role-twin]')!.textContent).toContain('already a role called Trial');
        expect(createBtn()!.disabled).toBe(false); // still allowed, like the Roles tab
        await click(qa('button').find(b => b.textContent === 'Use the existing one'));
        await wait(300);
        expect(post).not.toHaveBeenCalled();
        expect(q('[data-testid=mab-create-role]')).toBeNull();
        expect(picker(q('[data-testid=mcm-recipe-welcome_role]')!)!.textContent).toContain('Trial');
    });

    it('Create still makes the role while the same-name warning shows', async () => {
        roles = [EVERYONE, { role_id: 'old-trial', name: 'Trial', position: 1, permissions: '0', is_everyone: false }];
        await mount({ canManageRoles: true });
        const card = await openWelcomeRole();
        await click(picker(card));
        await chooseOption('+ Create a role…');
        await typeInto(q('[data-testid=mab-create-role]')!.querySelector('input')!, 'Trial');
        expect(q('[data-testid=mab-create-role-twin]')).toBeTruthy();
        await click(createBtn());
        await wait(300);
        expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/roles$/), { name: 'Trial' }, expect.anything());
        expect(q('[data-testid=mab-create-role]')).toBeNull();
    });

    it('someone who cannot manage roles is not offered the row', async () => {
        await mount({ canManageRoles: false });
        const card = await openWelcomeRole();
        expect(card.textContent).toContain('Roles with powerful permissions are never offered.');
        await click(picker(card));
        expect(optionTexts()).not.toContain('+ Create a role…');
    });
});
