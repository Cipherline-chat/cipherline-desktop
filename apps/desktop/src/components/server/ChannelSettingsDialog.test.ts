// @vitest-environment jsdom
/**
 * Behaviour of the rebuilt Create / Edit Channel dialog, driven through the
 * real DOM with an in-memory API:
 *
 *  - the wire payloads (incl. "no category" = parent_category_id OMITTED),
 *  - presets → override requests (@everyone applied first),
 *  - "Create another" keeps the dialog and its settings,
 *  - the explicit Deny / Inherit / Allow control (click + arrow keys),
 *  - hidden bits survive an edit,
 *  - UI gating mirrors the server's escalation rule,
 *  - a partial override failure leaves the dialog open as the new channel's editor,
 *  - the inherited-reason line.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DEFAULT_EVERYONE_PERMISSIONS, Permissions as P } from '@cipherline/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const s = (b: bigint) => b.toString(10);
const EV = '00000000-0000-4000-8000-000000000000';
const MOD = '00000000-0000-4000-8000-000000000002';
const HELPER = '00000000-0000-4000-8000-000000000003';
const REG = '00000000-0000-4000-8000-000000000004';
const CAT = '10000000-0000-4000-8000-000000000001';
const CH = '20000000-0000-4000-8000-000000000001';
const OWNER = 'u-owner';
const ME = 'u-me';

type Call = [string, string, unknown?];
let calls: Call[] = [];
let channelOverrides: Record<string, unknown[]> = {};
let failOverridePatch = false;
let failPost = false;
/** An API that predates `permission_overrides`: the create refuses the property (forbidNonWhitelisted). */
let legacyApi = false;
/** The create (with overrides) is refused as a whole, e.g. a bit the caller lacks. */
let refuseOverrides = false;
let myPerms = '';

const roles = [
    { role_id: EV, name: '@everyone', color: -1, position: 0, permissions: s(DEFAULT_EVERYONE_PERMISSIONS), mentionable: false, hoisted: false, is_everyone: true },
    { role_id: MOD, name: 'Moderator', color: 0x25e0c8, position: 40, permissions: s(P.MANAGE_CHANNELS | P.MANAGE_MESSAGES | P.KICK_MEMBERS), mentionable: false, hoisted: false, is_everyone: false },
    { role_id: HELPER, name: 'Helper', color: 0xffc94d, position: 30, permissions: s(P.MUTE_MEMBERS), mentionable: false, hoisted: false, is_everyone: false },
    { role_id: REG, name: 'Regulars', color: -1, position: 10, permissions: '0', mentionable: false, hoisted: false, is_everyone: false },
];
const members = [
    { user_id: OWNER, username: 'owner', nickname: null, role_ids: [], muted_until: null },
    { user_id: ME, username: 'marina', nickname: null, role_ids: [MOD], muted_until: null },
    { user_id: 'u-kai', username: 'kai', nickname: null, role_ids: [REG], muted_until: null },
];

const path = (u: string) => u.replace(/^.*\/v1/, '');
vi.mock('axios', () => ({
    default: {
        get: vi.fn(async (url: string) => {
            const p = path(url);
            calls.push(['GET', p]);
            if (/\/roles$/.test(p)) return { data: roles };
            if (/\/members$/.test(p)) return { data: members };
            if (/\/me\/permissions$/.test(p)) return { data: { permissions: myPerms } };
            if (/\/categories\/[^/]+\/overrides$/.test(p)) {
                return { data: [{ target_kind: 'role', target_id: EV, allow_bits: '0', deny_bits: s(P.SEND_MESSAGES) }] };
            }
            const m = /\/channels\/([^/]+)\/overrides$/.exec(p);
            if (m) return { data: channelOverrides[m[1]] ?? [] };
            throw new Error('unmocked GET ' + p);
        }),
        post: vi.fn(async (url: string, body: Record<string, unknown>) => {
            const p = path(url);
            calls.push(['POST', p, body]);
            if (failPost) throw { response: { status: 500, data: { message: 'boom' } } };
            if (legacyApi && 'permission_overrides' in body) {
                throw { response: { status: 400, data: { statusCode: 400, error: 'Bad Request', message: ['property permission_overrides should not exist'] } } };
            }
            if (refuseOverrides && 'permission_overrides' in body) {
                throw { response: { status: 403, data: { code: 'OVERRIDE_MISSING_PERMISSION', message: 'You can only change permissions you have here yourself' } } };
            }
            const id = `new-${calls.length}`;
            const { permission_overrides: _applied, ...row } = body;
            return { data: { channel_id: id, server_id: 's1', position: 1000, topic: null, icon_emoji: null, icon_name: null, active_call_session_id: null, member_limit: null, max_calls: null, parent_category_id: null, ...row } };
        }),
        patch: vi.fn(async (url: string, body: { target_kind: string; target_id: string }) => {
            const p = path(url);
            calls.push(['PATCH', p, body]);
            const m = /\/channels\/([^/]+)\/overrides$/.exec(p);
            if (m) {
                if (failOverridePatch && body.target_id !== EV) {
                    throw { response: { status: 403, data: { message: 'Cannot grant permissions you do not yourself have' } } };
                }
                const list = (channelOverrides[m[1]] ??= []) as { target_kind: string; target_id: string }[];
                const i = list.findIndex(o => o.target_kind === body.target_kind && o.target_id === body.target_id);
                if (i >= 0) list[i] = body; else list.push(body);
            }
            return { data: { ok: true } };
        }),
        delete: vi.fn(async (url: string) => { calls.push(['DELETE', path(url)]); return { data: { ok: true } }; }),
    },
}));

const { ChannelSettingsDialog } = await import('./ChannelSettingsDialog');

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    calls = [];
    channelOverrides = {};
    failOverridePatch = false;
    failPost = false;
    legacyApi = false;
    refuseOverrides = false;
    myPerms = s((1n << 30n) - 1n);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
});

const flush = async (ms = 0) => { await act(async () => { await new Promise(r => setTimeout(r, ms)); }); };
const categories = [{ category_id: CAT, server_id: 's1', name: 'Information', position: 1, kind: 'text' as const, icon_name: null }];
const channel = {
    channel_id: CH, server_id: 's1', kind: 'text' as const, name: 'announcements', topic: null, icon_emoji: null, icon_name: null,
    position: 1, parent_category_id: CAT, active_call_session_id: null, member_limit: null, max_calls: null,
};

async function mount(props: Record<string, unknown> = {}) {
    const handlers = {
        onClose: vi.fn(), onSaved: vi.fn(), onCreated: vi.fn(), onCreatedKeepOpen: vi.fn(),
    };
    await act(async () => {
        root.render(React.createElement(ChannelSettingsDialog, {
            serverId: 's1', token: 't', categories, canManage: true,
            ownerUserId: OWNER, currentUserId: OWNER,
            ...handlers, ...props,
        } as never));
    });
    await flush(10);
    return handlers;
}

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as T | null;
const byText = (t: string, tag = 'button') =>
    [...document.querySelectorAll(tag)].find(b => b.textContent?.trim() === t) as HTMLElement | undefined;
const radio = (name: string) =>
    [...document.querySelectorAll('[role="radio"]')].find(b => b.textContent?.trim() === name || b.getAttribute('aria-label') === name) as HTMLElement | undefined;
const nameInput = () => $<HTMLInputElement>('input[aria-label$="name"]')!;

async function typeName(v: string) {
    const input = nameInput();
    await act(async () => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        set.call(input, v);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
}
async function press(el: Element, key: string, init: KeyboardEventInit = {}) {
    await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init })); });
    await flush(5);
}
async function click(el: Element | undefined | null) {
    expect(el).toBeTruthy();
    await act(async () => { (el as HTMLElement).click(); });
    await flush(5);
}
const posts = () => calls.filter(c => c[0] === 'POST');
const patches = () => calls.filter(c => c[0] === 'PATCH' && /overrides$/.test(c[1]));

describe('create', () => {
    it('Enter creates a synced channel in its category: POST only, no overrides, then onSaved + onCreated', async () => {
        const h = await mount({ defaultKind: 'text', defaultCategoryId: CAT });
        expect(radio('Sync with ‘Information’')?.getAttribute('aria-checked')).toBe('true');
        await typeName('rules');
        await press(nameInput(), 'Enter');
        await flush(20);
        expect(posts()).toHaveLength(1);
        expect(posts()[0][2]).toEqual({ name: 'rules', kind: 'text', parent_category_id: CAT });
        expect(patches()).toHaveLength(0);
        expect(h.onSaved).toHaveBeenCalledTimes(1);
        expect(h.onCreated).toHaveBeenCalledTimes(1);
    });

    it('"No category" OMITS parent_category_id (never sends an empty string)', async () => {
        await mount({ defaultKind: 'text' });
        await typeName('general');
        await press(nameInput(), 'Enter');
        await flush(20);
        const body = posts()[0][2] as Record<string, unknown>;
        expect(body).not.toHaveProperty('parent_category_id');
        expect(body).toEqual({ name: 'general', kind: 'text' });
    });

    it('"Staff only" creates the channel WITH its overrides in ONE request (@everyone deny first) and PATCHes nothing', async () => {
        const h = await mount({ defaultKind: 'text' });
        await click(radio('Staff only'));
        await typeName('mod-chat');
        await press(nameInput(), 'Enter');
        await flush(30);
        expect(posts()).toHaveLength(1);
        expect(patches()).toHaveLength(0);
        const body = posts()[0][2] as { name: string; kind: string; permission_overrides: { target_id: string; allow_bits: string; deny_bits: string }[] };
        expect(body).toMatchObject({ name: 'mod-chat', kind: 'text' });
        const p = body.permission_overrides;
        expect(p[0]).toMatchObject({ target_kind: 'role', target_id: EV, allow_bits: '0', deny_bits: s(P.VIEW_CHANNEL) });
        expect(p.slice(1).map(x => x.target_id).sort()).toEqual([MOD, HELPER].sort());
        for (const x of p.slice(1)) expect(x).toMatchObject({ allow_bits: s(P.VIEW_CHANNEL), deny_bits: '0' });
        expect(h.onSaved).toHaveBeenCalledTimes(1);
        expect(h.onCreated).toHaveBeenCalledTimes(1);
    });

    it('an API that predates permission_overrides: retries the create without it, then falls back to the old PATCH sequence', async () => {
        legacyApi = true;
        const h = await mount({ defaultKind: 'text' });
        await click(radio('Staff only'));
        await typeName('mod-chat');
        await press(nameInput(), 'Enter');
        await flush(40);
        // First POST carried the field and was refused; the second is the old plain create.
        expect(posts()).toHaveLength(2);
        expect(posts()[0][2]).toHaveProperty('permission_overrides');
        expect(posts()[1][2]).toEqual({ name: 'mod-chat', kind: 'text' });
        const p = patches().map(c => c[2] as { target_id: string; allow_bits: string; deny_bits: string });
        expect(p[0]).toMatchObject({ target_id: EV, allow_bits: '0', deny_bits: s(P.VIEW_CHANNEL) });
        expect(p.slice(1).map(x => x.target_id).sort()).toEqual([MOD, HELPER].sort());
        expect(h.onSaved).toHaveBeenCalledTimes(1);
    });

    it('a create refused WITH its overrides is not retried without them: nothing is created, the error is shown, the dialog stays open', async () => {
        refuseOverrides = true;
        const h = await mount({ defaultKind: 'text' });
        await click(radio('Staff only'));
        await typeName('secret');
        await press(nameInput(), 'Enter');
        await flush(40);
        expect(posts()).toHaveLength(1); // no second, unrestricted POST
        expect(patches()).toHaveLength(0);
        expect(h.onSaved).not.toHaveBeenCalled();
        expect(h.onCreated).not.toHaveBeenCalled();
        expect(h.onClose).not.toHaveBeenCalled();
        expect(document.querySelector('[role="alert"]')?.textContent).toBeTruthy();
    });

    it('"Create another" keeps the dialog and its settings open for the next one', async () => {
        const h = await mount({ defaultKind: 'text' });
        await click(radio('Staff only'));
        await click([...document.querySelectorAll('[role="checkbox"]')].find(b => b.textContent?.includes('Create another')));
        await typeName('one');
        await press(nameInput(), 'Enter');
        await flush(30);
        expect(h.onCreatedKeepOpen).toHaveBeenCalledTimes(1);
        expect(h.onSaved).not.toHaveBeenCalled();
        expect(h.onClose).not.toHaveBeenCalled();
        expect(nameInput().value).toBe('');
        expect(radio('Staff only')?.getAttribute('aria-checked')).toBe('true');
        expect(document.body.textContent).toContain('Created #one');

        await typeName('two');
        await press(nameInput(), 'Enter');
        await flush(30);
        expect(posts().map(c => (c[2] as { name: string }).name)).toEqual(['one', 'two']);
        // Overrides ride with each create: 3 per channel, no PATCH at all.
        expect(posts().map(c => (c[2] as { permission_overrides: unknown[] }).permission_overrides.length)).toEqual([3, 3]);
        expect(patches()).toHaveLength(0);
    });

    it('(older API) a failed override keeps the dialog open as the new channel’s editor, only the failure still dirty', async () => {
        legacyApi = true;
        failOverridePatch = true;
        const h = await mount({ defaultKind: 'text' });
        await click(radio('Staff only'));
        await typeName('secret');
        await press(nameInput(), 'Enter');
        await flush(40);
        expect(h.onSaved).not.toHaveBeenCalled();
        expect(h.onCreated).toHaveBeenCalledTimes(1);
        expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/Created #secret, but 2 permission changes weren’t saved/);
        // The @everyone deny DID land and is now the baseline; Save retries the rest.
        failOverridePatch = false;
        calls = [];
        await click(byText('Save'));
        await flush(40);
        expect(patches().map(c => (c[2] as { target_id: string }).target_id).sort()).toEqual([MOD, HELPER].sort());
        expect(h.onSaved).toHaveBeenCalledTimes(1);
    });
});

describe('names: emoji and punctuation (shared display-name rule)', () => {
    const alert = () => document.querySelector('#channel-name-error');
    const createBtn = () => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Create') as HTMLButtonElement | undefined;

    it('keeps emoji, "!" and "?" as typed and sends them trimmed, with no inline error', async () => {
        await mount({ defaultKind: 'text' });
        await typeName('  \u{1F3AE} game night!? (EU) \u{1F468}\u200D\u{1F469}\u200D\u{1F467}  ');
        expect(nameInput().value).toBe('  \u{1F3AE} game night!? (EU) \u{1F468}\u200D\u{1F469}\u200D\u{1F467}  ');
        expect(alert()).toBeNull();
        await press(nameInput(), 'Enter');
        await flush(20);
        expect(posts()).toHaveLength(1);
        expect(posts()[0][2]).toEqual({ name: '\u{1F3AE} game night!? (EU) \u{1F468}\u200D\u{1F469}\u200D\u{1F467}', kind: 'text' });
    });

    it('a rejected character is NOT silently deleted: it stays, an inline error says why, and nothing is sent', async () => {
        await mount({ defaultKind: 'text' });
        await typeName('abc\u202Edef');
        expect(nameInput().value).toBe('abc\u202Edef');
        expect(alert()?.textContent).toMatch(/direction-control/);
        expect(nameInput().getAttribute('aria-invalid')).toBe('true');
        expect(createBtn()?.disabled).toBe(true);
        await press(nameInput(), 'Enter');
        await flush(20);
        expect(posts()).toHaveLength(0);
        // Fixing it clears the error and re-enables Create (control).
        await typeName('abcdef');
        expect(alert()).toBeNull();
        expect(createBtn()?.disabled).toBe(false);
    });

    it('over-length is counted in characters, not UTF-16 units: 50 emoji fit, 51 do not', async () => {
        await mount({ defaultKind: 'text' });
        await typeName('\u{1F525}'.repeat(50));
        expect(alert()).toBeNull();
        await typeName('\u{1F525}'.repeat(51));
        expect(alert()?.textContent).toMatch(/50 characters/);
    });
});

describe('permissions tab', () => {
    async function openPerms(props: Record<string, unknown> = {}) {
        const h = await mount({ channel, onDelete: vi.fn(), ...props });
        await click([...document.querySelectorAll('[role="tab"]')].find(t => t.textContent?.includes('Permissions')));
        await flush(10);
        return h;
    }
    const group = (label: string) => document.querySelector(`[role="radiogroup"][aria-label="${label}"]`) as HTMLElement;
    const seg = (label: string, which: 'Deny' | 'Inherit' | 'Allow') =>
        group(label).querySelector(`[aria-label="${which}"]`) as HTMLButtonElement;

    it('each state is one click; the row explains what it inherits and why', async () => {
        await openPerms();
        // @everyone is selected by default; the category denies Send Messages.
        const row = group('Send Messages for @everyone').closest('div.flex') as HTMLElement;
        expect(row.textContent).toContain('Inherits');
        expect(row.textContent).toContain('Denied by category ‘Information’ (@everyone)');
        expect(seg('Send Messages for @everyone', 'Inherit').getAttribute('aria-checked')).toBe('true');

        await click(seg('Send Messages for @everyone', 'Allow'));
        expect(seg('Send Messages for @everyone', 'Allow').getAttribute('aria-checked')).toBe('true');
        expect(row.textContent).toContain('Allowed by this channel (@everyone)');
        await click(seg('Send Messages for @everyone', 'Deny'));
        expect(seg('Send Messages for @everyone', 'Deny').getAttribute('aria-checked')).toBe('true');
    });

    it('arrow keys move AND select within the control; letter shortcuts work', async () => {
        await openPerms();
        const g = group('Embed Links for @everyone');
        const inherit = seg('Embed Links for @everyone', 'Inherit');
        expect(inherit.tabIndex).toBe(0);
        expect(seg('Embed Links for @everyone', 'Deny').tabIndex).toBe(-1);
        await press(inherit, 'ArrowRight');
        expect(seg('Embed Links for @everyone', 'Allow').getAttribute('aria-checked')).toBe('true');
        await press(seg('Embed Links for @everyone', 'Allow'), 'd');
        expect(seg('Embed Links for @everyone', 'Deny').getAttribute('aria-checked')).toBe('true');
        expect(g.querySelectorAll('[aria-checked="true"]')).toHaveLength(1);
    });

    it('saving an edit preserves bits the editor does not show', async () => {
        channelOverrides[CH] = [{ target_kind: 'role', target_id: REG, allow_bits: s(P.MANAGE_CHANNELS), deny_bits: '0' }];
        await openPerms();
        await click([...document.querySelectorAll('[data-target]')].find(b => b.textContent?.includes('Regulars')));
        await click(seg('Attach Files for @Regulars', 'Deny'));
        calls = [];
        await click(byText('Save'));
        await flush(30);
        expect(patches()).toHaveLength(1);
        expect(patches()[0][2]).toMatchObject({ target_id: REG, allow_bits: s(P.MANAGE_CHANNELS), deny_bits: s(P.ATTACH_FILES) });
    });

    it('bulk actions and undo', async () => {
        await openPerms();
        await click([...document.querySelectorAll('[data-target]')].find(b => b.textContent?.includes('Regulars')));
        await click(byText('Deny all'));
        const denied = [...document.querySelectorAll('[role="radiogroup"][aria-label$="for @Regulars"] [aria-label="Deny"][aria-checked="true"]')];
        expect(denied.length).toBeGreaterThanOrEqual(8);
        await click([...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Undo'));
        expect(seg('Send Messages for @Regulars', 'Inherit').getAttribute('aria-checked')).toBe('true');
    });

    it('copy one role and paste onto another', async () => {
        channelOverrides[CH] = [{ target_kind: 'role', target_id: MOD, allow_bits: s(P.SEND_MESSAGES), deny_bits: s(P.ADD_REACTIONS) }];
        await openPerms();
        const target = (n: string) => [...document.querySelectorAll('[data-target]')].find(b => b.textContent?.includes(n));
        await click(target('Moderator'));
        await click(byText('Copy'));
        await click(target('Regulars'));
        await click(byText('Paste'));
        expect(seg('Send Messages for @Regulars', 'Allow').getAttribute('aria-checked')).toBe('true');
        expect(seg('Add Reactions for @Regulars', 'Deny').getAttribute('aria-checked')).toBe('true');
    });

    it('gates what the server would reject: bits you lack HERE are unchangeable either way, roles at or above you locked', async () => {
        // Marina holds Moderator (MANAGE_CHANNELS | MANAGE_MESSAGES | KICK). What gates the
        // editor is what she holds IN this channel — resolved from her roles and the
        // channel's tiers, exactly as the server does — not the server-wide read.
        myPerms = s(DEFAULT_EVERYONE_PERMISSIONS | P.MANAGE_CHANNELS | P.MANAGE_MESSAGES | P.KICK_MEMBERS);
        // A role at or above the moderator is locked; give Helper a higher position for this case.
        const helper = roles.find(r => r.role_id === HELPER)!;
        const orig = helper.position;
        helper.position = 90;
        try {
            await openPerms({ currentUserId: ME, myPermissions: undefined });
            await flush(10);
            // The category denies Send Messages to @everyone, so Marina does not hold it in
            // this channel: neither Allow NOR Deny may be set (the server checks both sides).
            const allowSend = seg('Send Messages for @everyone', 'Allow');
            expect(allowSend.getAttribute('aria-disabled')).toBe('true');
            expect(allowSend.title).toMatch(/can’t change/);
            await click(allowSend);
            expect(allowSend.getAttribute('aria-checked')).toBe('false');
            expect(seg('Send Messages for @everyone', 'Deny').getAttribute('aria-disabled')).toBe('true');
            // Bits she does hold here stay fully editable, in both directions.
            expect(seg('Manage Messages for @everyone', 'Allow').getAttribute('aria-disabled')).toBeNull();
            expect(seg('Attach Files for @everyone', 'Deny').getAttribute('aria-disabled')).toBeNull();

            await click([...document.querySelectorAll('[data-target]')].find(b => b.textContent?.includes('Helper')));
            expect(document.body.textContent).toContain('Read-only for you — At or above your highest role');
            expect(seg('Send Messages for @Helper', 'Deny').getAttribute('aria-disabled')).toBe('true');
            // Her own role is EQUAL to her highest, so the server refuses it too — locked.
            await click([...document.querySelectorAll('[data-target]')].find(b => b.textContent?.includes('Moderator')));
            expect(document.body.textContent).toContain('Read-only for you — At or above your highest role');
        } finally {
            helper.position = orig;
        }
    });
});

describe('Call names (Calls channels)', () => {
    const huddle = {
        ...channel, kind: 'huddle' as const, name: 'General', parent_category_id: null,
    };
    const naming = (over: Record<string, unknown> = {}) => ({
        style: 'host', fixed_name: null, template: null, game: 'replace', starter_can_rename: true, locked: false, ...over,
    });
    const section = () => $('[data-testid="call-naming"]');
    const example = () => $('[data-testid="call-naming-example"]')?.textContent ?? '';
    const toggle = (label: string) => $<HTMLButtonElement>(`button[role="switch"][aria-label="${label}"]`)!;
    const select = (label: string) => $<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    const channelPatches = () => calls.filter(c => c[0] === 'PATCH' && !/overrides$/.test(c[1]));
    const saveBtn = () => [...document.querySelectorAll('button')].find(b => /^Save/.test(b.textContent?.trim() ?? '')) as HTMLButtonElement;
    const remount = () => { act(() => root.unmount()); root = createRoot(host); calls = []; };

    it('is shown for a Calls channel only, in create and edit', async () => {
        await mount({ defaultKind: 'text' });
        expect(section()).toBeNull();
        // The type radio's text is its title + description ("Calls" + "Members start…").
        await click([...document.querySelectorAll('[role="radio"]')].find(b => b.textContent?.startsWith('Calls')));
        expect(section()).toBeTruthy();
        remount();
        await mount({ channel: huddle });
        expect(section()).toBeTruthy();
    });

    it('creating with the defaults sends NO call_naming (an older API would reject the field)', async () => {
        await mount({ defaultKind: 'huddle' });
        expect(example()).toContain("Alex's Call");
        expect(example()).toContain('Elden Ring');
        await typeName('Lounge');
        await press(nameInput(), 'Enter');
        await flush(20);
        expect(posts()[0][2]).not.toHaveProperty('call_naming');
    });

    it('"Never change call names" disables the automatic options with a note, and is sent on create', async () => {
        await mount({ defaultKind: 'huddle' });
        expect(toggle('Show the game being played').disabled).toBe(false);
        expect(toggle('Call starters can rename their call').disabled).toBe(false);
        await click(toggle('Never change call names'));
        expect(toggle('Show the game being played').disabled).toBe(true);
        expect(toggle('Call starters can rename their call').disabled).toBe(true);
        expect(section()!.textContent).toContain('Off while “Never change call names” is on.');
        expect(example()).toContain('never changes');
        // The name style still applies — it is the name the call keeps.
        expect(select('Name new calls').disabled).toBe(false);
        await typeName('Lounge');
        await press(nameInput(), 'Enter');
        await flush(20);
        expect((posts()[0][2] as Record<string, unknown>).call_naming).toEqual(naming({ locked: true }));
    });

    it('the game option is a plain on/off toggle: on by default, off sends game: "off"', async () => {
        await mount({ defaultKind: 'huddle' });
        expect(toggle('Show the game being played').getAttribute('aria-checked')).toBe('true');
        await click(toggle('Show the game being played'));
        expect(toggle('Show the game being played').getAttribute('aria-checked')).toBe('false');
        await typeName('Lounge');
        await press(nameInput(), 'Enter');
        await flush(20);
        expect((posts()[0][2] as Record<string, unknown>).call_naming).toEqual(naming({ game: 'off' }));
    });

    it('edit: only a change to the setting sends call_naming', async () => {
        await mount({ channel: { ...huddle, call_naming: naming({ game: 'off' }) } });
        await typeName('General two');
        await click(saveBtn());
        await flush(20);
        expect(channelPatches()).toHaveLength(1);
        expect(channelPatches()[0][2]).not.toHaveProperty('call_naming');

        remount();
        const h = await mount({ channel: { ...huddle, call_naming: naming({ game: 'off' }) } });
        await click(toggle('Call starters can rename their call'));
        await click(saveBtn());
        await flush(20);
        expect((channelPatches()[0][2] as Record<string, unknown>).call_naming).toEqual(naming({ game: 'off', starter_can_rename: false }));
        expect(h.onSaved.mock.calls[0][0].call_naming).toEqual(naming({ game: 'off', starter_can_rename: false }));
    });

    it('a bad template blocks saving and says why', async () => {
        await mount({ channel: { ...huddle, call_naming: naming({ style: 'template', template: 'Squad {n}' }) } });
        expect(example()).toContain('Squad 1');
        const tpl = $<HTMLInputElement>('input[aria-label="Call name pattern"]')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(tpl, '{game} night');
            tpl.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(section()!.querySelector('[role="alert"]')?.textContent).toMatch(/Unknown placeholder \{game\}/);
        expect(saveBtn().disabled).toBe(true);
        await click(saveBtn());
        expect(channelPatches()).toHaveLength(0);
    });
});

describe('Call behavior: "End call when the starter leaves" (Calls channels)', () => {
    const LABEL = 'End call when the starter leaves';
    const huddle = {
        ...channel, kind: 'huddle' as const, name: 'General', parent_category_id: null,
    };
    const card = () => $('[data-testid="call-behavior"]');
    const sw = () => $<HTMLButtonElement>(`button[role="switch"][aria-label="${LABEL}"]`)!;
    const channelPatches = () => calls.filter(c => c[0] === 'PATCH' && !/overrides$/.test(c[1]));
    const saveBtn = () => [...document.querySelectorAll('button')].find(b => /^Save/.test(b.textContent?.trim() ?? '')) as HTMLButtonElement;
    const cancelBtn = () => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Cancel') as HTMLButtonElement;
    const remount = () => { act(() => root.unmount()); root = createRoot(host); calls = []; };

    it('is shown for a Calls channel only, as its own "Call behavior" card between Call limits and Call names', async () => {
        await mount({ defaultKind: 'text' });
        expect(card()).toBeNull();
        expect(document.body.textContent).not.toContain('Call behavior');
        remount();
        await mount({ channel: huddle });
        expect(card()).toBeTruthy();
        const text = document.body.textContent ?? '';
        expect(text.indexOf('Call limits')).toBeGreaterThan(-1);
        expect(text.indexOf('Call behavior')).toBeGreaterThan(text.indexOf('Call limits'));
        expect(text.indexOf('Call names')).toBeGreaterThan(text.indexOf('Call behavior'));
        // NOT inside the Call names card - it is not about names.
        expect($('[data-testid="call-naming"]')!.contains(sw())).toBe(false);
        expect(card()!.contains(sw())).toBe(true);
    });

    it('the row: title, sub-copy, and a ClToggle switch that is OFF by default', async () => {
        await mount({ channel: huddle });
        expect(card()!.textContent).toContain(LABEL);
        expect(card()!.textContent).toContain('Everyone is disconnected when whoever started the call leaves.');
        expect(sw().getAttribute('aria-checked')).toBe('false');
        expect(sw().disabled).toBe(false);
        expect(card()!.querySelector('input[type="checkbox"]')).toBeNull();
        // same row chrome as the call-name switches (the shared Row)
        const namingTitle = $('[data-testid="call-naming"] .font-semibold')!;
        const title = card()!.querySelector('.font-semibold')!;
        expect(title.textContent).toBe(LABEL);
        expect(title.className).toBe(namingTitle.className);
    });

    it('reflects the channel as the server sent it', async () => {
        await mount({ channel: { ...huddle, end_call_when_starter_leaves: true } });
        expect(sw().getAttribute('aria-checked')).toBe('true');
        remount();
        await mount({ channel: { ...huddle, end_call_when_starter_leaves: false } });
        expect(sw().getAttribute('aria-checked')).toBe('false');
        remount();
        await mount({ channel: huddle }); // an older API: field absent = off
        expect(sw().getAttribute('aria-checked')).toBe('false');
    });

    it('toggling it makes the dialog dirty and enables Save; toggling back clears it', async () => {
        await mount({ channel: huddle });
        expect(saveBtn().disabled).toBe(true);
        await click(sw());
        expect(sw().getAttribute('aria-checked')).toBe('true');
        expect(saveBtn().disabled).toBe(false);
        expect(document.body.textContent).toContain('Unsaved changes');
        await click(sw());
        expect(sw().getAttribute('aria-checked')).toBe('false');
        expect(saveBtn().disabled).toBe(true);
    });

    it('create: left off sends NO field (an older API would reject it); switched on sends true', async () => {
        await mount({ defaultKind: 'huddle' });
        await typeName('Lounge');
        await press(nameInput(), 'Enter');
        await flush(20);
        expect(posts()[0][2]).not.toHaveProperty('end_call_when_starter_leaves');

        remount();
        await mount({ defaultKind: 'huddle' });
        await click(sw());
        await typeName('Lounge');
        await press(nameInput(), 'Enter');
        await flush(20);
        expect((posts()[0][2] as Record<string, unknown>).end_call_when_starter_leaves).toBe(true);
    });

    it('edit: an unrelated change does not send the field; flipping it sends exactly the new value and onSaved carries it', async () => {
        await mount({ channel: huddle });
        await typeName('General two');
        await click(saveBtn());
        await flush(20);
        expect(channelPatches()).toHaveLength(1);
        expect(channelPatches()[0][2]).not.toHaveProperty('end_call_when_starter_leaves');

        remount();
        const h = await mount({ channel: huddle });
        await click(sw());
        await click(saveBtn());
        await flush(20);
        expect(channelPatches()).toHaveLength(1);
        expect((channelPatches()[0][2] as Record<string, unknown>).end_call_when_starter_leaves).toBe(true);
        expect(h.onSaved.mock.calls[0][0].end_call_when_starter_leaves).toBe(true);

        remount();
        const h2 = await mount({ channel: { ...huddle, end_call_when_starter_leaves: true } });
        await click(sw());
        await click(saveBtn());
        await flush(20);
        expect((channelPatches()[0][2] as Record<string, unknown>).end_call_when_starter_leaves).toBe(false);
        expect(h2.onSaved.mock.calls[0][0].end_call_when_starter_leaves).toBe(false);
    });

    it('Cancel reverts it: nothing is sent, and re-opening the channel shows the stored value', async () => {
        const h = await mount({ channel: huddle });
        await click(sw());
        expect(sw().getAttribute('aria-checked')).toBe('true');
        await click(cancelBtn());
        // dirty -> asks before discarding
        const discard = byText('Discard');
        expect(discard).toBeTruthy();
        await click(discard);
        await flush(300);
        expect(h.onClose).toHaveBeenCalled();
        expect(channelPatches()).toHaveLength(0);
        expect(h.onSaved).not.toHaveBeenCalled();

        remount();
        await mount({ channel: huddle });
        expect(sw().getAttribute('aria-checked')).toBe('false');
    });

    it('the switch is disabled while a save is in flight (the section honours `disabled`)', async () => {
        const { CallBehaviorSection } = await import('./CallBehaviorSection');
        await act(async () => {
            root.render(React.createElement(CallBehaviorSection, { value: false, onChange: () => {}, disabled: true }));
        });
        expect(sw().disabled).toBe(true);
    });
});

describe('navigate into the new channel (optimistic create)', () => {
    const makeOptimism = () => ({
        addPending: vi.fn(), settle: vi.fn(), dropPending: vi.fn(), patch: vi.fn(), committed: vi.fn(), fail: vi.fn(),
    });
    const optimismProps = (extra: Record<string, unknown> = {}) => ({ defaultKind: 'text', optimism: makeOptimism(), onNavigateToCreated: vi.fn(), ...extra });

    it('opens the REAL channel (not the pending temp id) after the key work settles', async () => {
        const order: string[] = [];
        const props = optimismProps({
            onCreated: vi.fn(async () => { await new Promise(r => setTimeout(r, 15)); order.push('keyed'); }),
            onNavigateToCreated: vi.fn(() => { order.push('navigate'); }),
        });
        await mount(props);
        await typeName('fresh');
        await press(nameInput(), 'Enter');
        await flush(60);
        const nav = props.onNavigateToCreated as ReturnType<typeof vi.fn>;
        expect(nav).toHaveBeenCalledTimes(1);
        const target = nav.mock.calls[0][0] as { channel_id: string };
        expect(target.channel_id).toMatch(/^new-/);
        expect(target.channel_id.startsWith('pending:')).toBe(false);
        expect(order).toEqual(['keyed', 'navigate']);
    });

    it('does not navigate when "Create another" is checked', async () => {
        const props = optimismProps();
        const h = await mount(props);
        await click([...document.querySelectorAll('[role="checkbox"]')].find(b => b.textContent?.includes('Create another')));
        await typeName('one');
        await press(nameInput(), 'Enter');
        await flush(40);
                expect(props.onNavigateToCreated).not.toHaveBeenCalled();
        expect(h.onClose).not.toHaveBeenCalled();
    });

    it('does not navigate when the server refuses (placeholder dropped, error shown)', async () => {
        failPost = true;
        const props = optimismProps();
        await mount(props);
        await typeName('nope');
        await press(nameInput(), 'Enter');
        await flush(40);
        const o = props.optimism as ReturnType<typeof makeOptimism>;
        expect(o.dropPending).toHaveBeenCalledTimes(1);
        expect(o.fail).toHaveBeenCalledTimes(1);
        expect(props.onNavigateToCreated).not.toHaveBeenCalled();
    });

    it('navigates to a Calls channel too (the caller only reveals it, never joins)', async () => {
        const props = optimismProps({ defaultKind: 'huddle' });
        await mount(props);
        await typeName('lounge');
        await press(nameInput(), 'Enter');
        await flush(40);
        const nav = props.onNavigateToCreated as ReturnType<typeof vi.fn>;
        expect(nav).toHaveBeenCalledTimes(1);
        expect((nav.mock.calls[0][0] as { kind: string }).kind).toBe('huddle');
    });

    it('still navigates if key minting rejects (the normal open path re-asks)', async () => {
        const props = optimismProps({ onCreated: vi.fn(async () => { throw new Error('mint failed'); }) });
        await mount(props);
        await typeName('x-chan');
        await press(nameInput(), 'Enter');
        await flush(40);
        expect(props.onNavigateToCreated).toHaveBeenCalledTimes(1);
    });
});

describe('navigate into the new channel (override-carrying create, waits for server)', () => {
    it('navigates after the overrides landed and the dialog closed', async () => {
        const onNavigateToCreated = vi.fn();
        const h = await mount({ defaultKind: 'text', onNavigateToCreated });
        await click(radio('Staff only'));
        await typeName('mods');
        await press(nameInput(), 'Enter');
        await flush(60);
        expect(h.onSaved).toHaveBeenCalledTimes(1);
        expect(onNavigateToCreated).toHaveBeenCalledTimes(1);
    });

    it('does not navigate when some overrides failed (older API; dialog stays open as the editor)', async () => {
        legacyApi = true;
        failOverridePatch = true;
        const onNavigateToCreated = vi.fn();
        await mount({ defaultKind: 'text', onNavigateToCreated });
        await click(radio('Staff only'));
        await typeName('secret2');
        await press(nameInput(), 'Enter');
        await flush(60);
        expect(onNavigateToCreated).not.toHaveBeenCalled();
    });

    it('does not navigate with Create another checked', async () => {
        const onNavigateToCreated = vi.fn();
        await mount({ defaultKind: 'text', onNavigateToCreated });
        await click(radio('Staff only'));
        await click([...document.querySelectorAll('[role="checkbox"]')].find(b => b.textContent?.includes('Create another')));
        await typeName('three');
        await press(nameInput(), 'Enter');
        await flush(60);
        expect(onNavigateToCreated).not.toHaveBeenCalled();
    });
});

describe('Moderation: Slowmode + Age-restricted (text channels)', () => {
    // jsdom has no scrollIntoView; ClSelect calls it when its menu opens.
    beforeEach(() => { (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {}; });
    const card = () => $('[data-testid="channel-moderation"]');
    const ageSw = () => $<HTMLButtonElement>('button[role="switch"][aria-label="Age-restricted"]')!;
    const slowTrigger = () => $<HTMLButtonElement>('[data-testid="slowmode-picker"] button[aria-label="Slowmode"]')!;
    const channelPatches = () => calls.filter(c => c[0] === 'PATCH' && !/overrides$/.test(c[1]));
    const saveBtn = () => [...document.querySelectorAll('button')].find(b => /^Save/.test(b.textContent?.trim() ?? '')) as HTMLButtonElement;
    const remount = () => { act(() => root.unmount()); root = createRoot(host); calls = []; };
    const pickSlow = async (label: string) => {
        await click(slowTrigger());
        const opt = [...document.querySelectorAll('[role="option"]')].find(o => o.textContent?.trim() === label);
        await click(opt);
        await flush(260); // ClSelect defers onChange 170 ms (row flash) before closing
    };

    it('is shown for a text channel, not for a Calls channel', async () => {
        await mount({ defaultKind: 'text' });
        expect(card()).toBeTruthy();
        expect(card()!.textContent).toContain('Slowmode');
        expect(card()!.textContent).toContain('Age-restricted');
        remount();
        await mount({ defaultKind: 'huddle' });
        expect(card()).toBeNull();
    });

    it('offers exactly the Discord ladder, Off first', async () => {
        await mount({ defaultKind: 'text' });
        await click(slowTrigger());
        const labels = [...document.querySelectorAll('[role="option"]')].map(o => o.textContent?.trim());
        expect(labels).toEqual(['Off', '5 seconds', '10 seconds', '15 seconds', '30 seconds', '1 minute', '2 minutes', '5 minutes', '10 minutes', '15 minutes', '30 minutes', '1 hour', '2 hours', '6 hours']);
    });

    it('reflects the channel as the server sent it (absent = off)', async () => {
        await mount({ channel: { ...channel, slowmode_seconds: 300, age_restricted: true } });
        expect(slowTrigger().textContent).toContain('5 minutes');
        expect(ageSw().getAttribute('aria-checked')).toBe('true');
        remount();
        await mount({ channel });
        expect(slowTrigger().textContent).toContain('Off');
        expect(ageSw().getAttribute('aria-checked')).toBe('false');
    });

    it('create: left alone sends NEITHER field (an older API rejects unknown ones); set sends them', async () => {
        await mount({ defaultKind: 'text' });
        await typeName('plain');
        await press(nameInput(), 'Enter');
        await flush(20);
        const plain = posts()[0][2] as Record<string, unknown>;
        expect(plain).not.toHaveProperty('slowmode_seconds');
        expect(plain).not.toHaveProperty('age_restricted');

        remount();
        await mount({ defaultKind: 'text' });
        await pickSlow('30 seconds');
        await click(ageSw());
        await typeName('spicy');
        await press(nameInput(), 'Enter');
        await flush(20);
        expect(posts()[0][2]).toMatchObject({ name: 'spicy', kind: 'text', slowmode_seconds: 30, age_restricted: true });
    });

    it('edit: an unrelated change sends neither; a change sends exactly the new values and onSaved carries them', async () => {
        await mount({ channel });
        await typeName('renamed');
        await click(saveBtn());
        await flush(20);
        expect(channelPatches()[0][2]).not.toHaveProperty('slowmode_seconds');
        expect(channelPatches()[0][2]).not.toHaveProperty('age_restricted');

        remount();
        const h = await mount({ channel });
        await pickSlow('1 hour');
        await click(ageSw());
        expect(saveBtn().disabled).toBe(false);
        await click(saveBtn());
        await flush(20);
        expect(channelPatches()).toHaveLength(1);
        expect(channelPatches()[0][2]).toMatchObject({ slowmode_seconds: 3600, age_restricted: true });
        expect(h.onSaved.mock.calls[0][0]).toMatchObject({ slowmode_seconds: 3600, age_restricted: true });

        remount();
        await mount({ channel: { ...channel, slowmode_seconds: 3600, age_restricted: true } });
        await pickSlow('Off');
        await click(saveBtn());
        await flush(20);
        expect(channelPatches()[0][2]).toMatchObject({ slowmode_seconds: 0 });
        expect(channelPatches()[0][2]).not.toHaveProperty('age_restricted');
    });

    it('both controls are keyboard reachable', async () => {
        await mount({ channel });
        slowTrigger().focus();
        expect(document.activeElement).toBe(slowTrigger());
        ageSw().focus();
        expect(document.activeElement).toBe(ageSw());
    });
});

describe('a call is a channel like any other: any category, or none (owner 2026-12-24)', () => {
    beforeEach(() => { (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {}; });
    const cats = [...categories, { ...categories[0], category_id: 'cat-calls', name: 'Old calls', kind: 'huddle' as const, position: 5 }, { ...categories[0], category_id: 'cat-sub', name: 'Inner', parent_category_id: CAT, position: 9 }];
    const lounge = { ...channel, kind: 'huddle' as const, name: 'Lounge', parent_category_id: null as string | null };
    const edits = () => calls.filter(c => c[0] === 'PATCH' && !/overrides$/.test(c[1]));
    const options = () => [...document.querySelectorAll('[role="option"]')].map(o => o.textContent?.trim());
    const pick = async (label: string) => {
        await click($('button[aria-label="Category"]'));
        await click([...document.querySelectorAll('[role="option"]')].find(o => o.textContent?.includes(label)));
        await flush(260);
    };
    const save = () => click([...document.querySelectorAll('button')].find(b => /^Save/.test(b.textContent?.trim() ?? '')));

    it.each(['text', 'huddle'] as const)('%s: every category is offered, sub-categories right after theirs', async (kind) => {
        await mount({ defaultKind: kind, categories: cats });
        await click($('button[aria-label="Category"]'));
        const o = options();
        expect(o).toHaveLength(4);
        expect(o.findIndex(x => x?.includes('Inner'))).toBe(o.findIndex(x => x?.includes('Information')) + 1);
        expect(o.some(x => x?.includes('Old calls'))).toBe(true);
    });

    it('a new call goes into the text category it was asked for', async () => {
        await mount({ defaultKind: 'huddle', defaultCategoryId: CAT, categories: cats });
        await typeName('Movie night');
        await press(nameInput(), 'Enter');
        await flush(20);
        expect(posts()[0][2]).toMatchObject({ kind: 'huddle', parent_category_id: CAT });
    });

    it('into a category with other permissions: the dialog says who is affected before Save, and sends the new place', async () => {
        channelOverrides[CH] = [];
        await mount({ channel: lounge, categories: cats });
        expect($('[data-testid="call-move-note"]')).toBeNull();
        await pick('Information');
        await flush(30);
        // This category only denies sending messages: nothing for a call, so there is nothing to say.
        expect($('[data-testid="call-move-note"]')).toBeNull();
        await save();
        await flush(30);
        expect(edits().map(c => (c[2] as Record<string, unknown>).parent_category_id)).toEqual([CAT]);
    });

    it('out of its category sends null; an edit that does not move it sends no category at all', async () => {
        await mount({ channel: { ...lounge, parent_category_id: CAT }, categories: cats });
        await typeName('Lounge 2');
        await save();
        await flush(30);
        expect(edits()[0][2]).not.toHaveProperty('parent_category_id');
        calls = [];
        await act(async () => { root.unmount(); });
        root = createRoot(host);
        await mount({ channel: { ...lounge, parent_category_id: CAT }, categories: cats });
        await click($('button[aria-label="Category"]'));
        await click(document.querySelectorAll('[role="option"]')[0]); // "No category"
        await flush(260);
        await save();
        await flush(30);
        expect((edits()[0][2] as Record<string, unknown>).parent_category_id).toBeNull();
    });
});
