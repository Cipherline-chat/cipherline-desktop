// Contract §5.5 (the app's own tab) and §9.5 (Post in a channel, Copy link) on the desktop host, 2026-12-15.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Miniapps } from '@cipherline/shared';
import type { InstallMe } from '../api';
import type { MiniappManifest } from '../contract';
import type { MiniappsPlatformHost } from '../host';
import type { CardDialog } from '../cards/postDialogState';

const patched: Array<{ id: string; body: unknown }> = [];
const api = {
    members: async () => ({ members: [] }),
    sessions: async () => ({ sessions: [] }),
    memberGrants: async () => null,
    update: async (_t: string, id: string, body: unknown) => { patched.push({ id, body }); return {}; },
};
vi.mock('../api', () => ({ miniappsApi: api, MiniappsApiError: class extends Error {} }));
vi.mock('axios', () => ({ default: { get: async () => ({ data: [] }) } }));
const { createHostHandlers } = await import('../runtime/handlers');
const { _resetRecordsForTests } = await import('../runtime/records');

const manifest = (extra: Partial<MiniappManifest> = {}) => ({
    id: 'cl.forms', name: 'Forms', version: '1.0.0', capabilities: ['chat.post_card'], actions: [{ id: 'forms.manage', label: 'Make forms', default: 'managers' }],
    sessions: { shared: true },
    settings: [{ id: 'greeting', label: 'Greeting', type: 'text', default: 'Hi', max_length: 20 }, { id: 'loud', label: 'Loud', type: 'switch', default: false }],
    ...extra,
}) as unknown as MiniappManifest;

interface Opts { manage?: boolean; surface?: 'settings'; m?: MiniappManifest; session?: string }
const open = (o: Opts = {}) => {
    const opened: Array<[string, string | undefined]> = [];
    const dialogs: CardDialog[] = [];
    const copied: string[] = [];
    const toasts: string[] = [];
    const h = createHostHandlers({
        view: { installId: 'inst-0001', channelId: 'app-ch', serverId: 'srv', appId: 'cl.forms', releaseId: 'release-0001', sessionId: o.session ?? 'inst-0001', layout: 'center' },
        manifest: o.m ?? manifest({ settings_page: true }),
        me: { app_user_id: 'm'.repeat(26), actions: [], can_manage: o.manage ?? true, settings: { greeting: 'Hi', loud: false } } as unknown as InstallMe,
        settings: { greeting: 'Hi', loud: false }, token: 'T', host: {} as MiniappsPlatformHost, api: api as never, locale: 'en',
        theme: () => ({ mode: 'dark', tokens: {} }) as never, serverOffsetMs: () => 0,
        memberName: (u: string) => u, rosterIds: () => [], sendCard: async () => '', newId: () => 'msg-1',
        ui: { toast: (x: string) => toasts.push(x) } as never, openRecord: async () => ({ ok: false, reason: 'bad' }) as never,
        ...(o.surface ? { surface: o.surface } : {}),
        openAppSettings: (tab: string, action?: string) => opened.push([tab, action]),
        openCardDialog: async (d: CardDialog) => { dialogs.push(d); },
        loadAccess: async () => ({ actions: [], who: [] }),
        copyText: async (x: string) => { copied.push(x); return true; },
    } as never);
    return { h: h.handlers, opened, dialogs, copied, toasts };
};

beforeEach(() => { patched.length = 0; _resetRecordsForTests(); });

describe('context (§5.5)', () => {
    it('an app without settings_page gets the old context: no surface, no can_manage', async () => {
        const ctx = await open({ m: manifest(), surface: 'settings' }).h['app.ready']({}) as Record<string, any>;
        expect(ctx.surface).toBeUndefined();
        expect(ctx.me).not.toHaveProperty('can_manage');
        expect(Miniapps.validate(Miniapps.AppContextSchema, ctx)).toEqual([]);
    });
    it('a settings_page app learns where it runs and whether the member manages it; the features list the new methods', async () => {
        const ctx = await open({ surface: 'settings' }).h['app.ready']({}) as Record<string, any>;
        expect(ctx.surface).toBe('settings');
        expect(ctx.me.can_manage).toBe(true);
        expect(ctx.features).toEqual(expect.arrayContaining(['settings.set', 'access.get', 'ui.openPermissions', 'ui.openSettings', 'chat.copyLink']));
        expect(Miniapps.validate(Miniapps.AppContextSchema, ctx)).toEqual([]);
        const normal = await open({ manage: false }).h['app.ready']({}) as Record<string, any>;
        expect(normal.surface).toBeUndefined();
        expect(normal.me.can_manage).toBe(false);
    });
});

describe('settings.set, access.get and the opens need Manage (§5.5)', () => {
    it('a manager saves declared settings, merged with the saved ones, through PATCH', async () => {
        const { h } = open();
        expect(await h['settings.set']({ values: { greeting: 'Hello' } })).toEqual({ values: { greeting: 'Hello', loud: false } });
        expect(patched).toEqual([{ id: 'inst-0001', body: { settings: { greeting: 'Hello', loud: false } } }]);
    });
    it('undeclared ids and wrong values are refused before anything is sent', async () => {
        const { h } = open();
        await expect(h['settings.set']({ values: { other: 1 } })).rejects.toMatchObject({ code: 'MINIAPP_BAD_REQUEST' });
        await expect(h['settings.set']({ values: { loud: 'yes' } })).rejects.toMatchObject({ code: 'MINIAPP_BAD_REQUEST' });
        await expect(h['settings.set']({ values: { greeting: 'x'.repeat(21) } })).rejects.toMatchObject({ code: 'MINIAPP_BAD_REQUEST' });
        expect(patched).toEqual([]);
    });
    it('a member who does not manage the app is refused every one of them', async () => {
        const { h, opened } = open({ manage: false });
        for (const [m, p] of [['settings.set', { values: { greeting: 'x' } }], ['access.get', {}], ['ui.openSettings', {}], ['ui.openPermissions', {}], ['ui.unsaved', { unsaved: true }], ['ui.ownSettings', {}]] as const) {
            await expect(h[m](p as never)).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
        }
        expect(patched).toEqual([]);
        expect(opened).toEqual([]);
    });
    it('the opens go to App Settings, Permissions with the action asked for', async () => {
        const { h, opened } = open();
        await h['ui.openSettings']({});
        await h['ui.openPermissions']({ action: 'forms.manage' });
        expect(opened).toEqual([['settings', undefined], ['permissions', 'forms.manage']]);
    });
    it('ui.unsaved and ui.ownSettings are refused outside the settings page, where nothing would happen', async () => {
        const { h, opened } = open();
        await expect(h['ui.unsaved']({ unsaved: true })).rejects.toMatchObject({ code: 'MINIAPP_UNSUPPORTED', reason: 'not_here' });
        await expect(h['ui.ownSettings']({})).rejects.toMatchObject({ code: 'MINIAPP_UNSUPPORTED', reason: 'not_here' });
        expect(opened).toEqual([]);
    });
});

describe('cards and links (§9.5)', () => {
    it('chat.postCard opens the host dialog with the app channel and a link; nothing is posted by the app', async () => {
        const { h, dialogs } = open();
        expect(await h['chat.postCard']({ title: 'Sign-up', body: 'Fill it in', button: { label: 'Fill in', payload: { form: 'f1' } } })).toBeUndefined();
        expect(dialogs).toHaveLength(1);
        const d = dialogs[0];
        expect(d.appChannelId).toBe('app-ch');
        expect(d.serverId).toBe('srv');
        expect(d.card).toMatchObject({ type: 'miniapp_card', install_id: 'inst-0001', title: 'Sign-up', button: { label: 'Fill in', payload: '{"form":"f1"}' } });
        expect(d.card).not.toHaveProperty('client_msg_id');
        expect(Miniapps.parseAppLink(d.link!)).toEqual({ installId: 'inst-0001', title: 'Sign-up', payload: '{"form":"f1"}' });
    });
    it('a card whose payload is not an object gets no link', async () => {
        const { h, dialogs } = open();
        await h['chat.postCard']({ title: 'T', body: '', button: { label: 'Go', payload: [1, 2] } });
        expect(dialogs[0].link).toBeNull();
    });
    it('chat.copyLink copies a link that parses back and says so; a bad payload is refused', async () => {
        const { h, copied, toasts } = open();
        expect(await h['chat.copyLink']({ title: 'Sign-up', payload: { form: 'f1' } })).toEqual({ copied: true });
        expect(Miniapps.parseAppLink(copied[0])?.payload).toBe('{"form":"f1"}');
        expect(toasts).toHaveLength(1);
        await expect(h['chat.copyLink']({ title: 'x', payload: [1] })).rejects.toMatchObject({ code: 'MINIAPP_BAD_REQUEST' });
        // `$…` keys are Cipherline's own (a room invite, §19.4).
        await expect(h['chat.copyLink']({ title: 'x', payload: { $room: 'r', c: 'c' } })).rejects.toMatchObject({ code: 'MINIAPP_BAD_REQUEST' });
        expect(copied).toHaveLength(1);
    });
});
