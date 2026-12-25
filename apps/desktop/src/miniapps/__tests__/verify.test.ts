// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { Miniapps } from '@cipherline/shared';
import { createVerifyHandlers } from '../verify/host';
import { confirmSetup, currentConfirm, dropConfirm } from '../verify/confirmState';
import { checkChannelOf, openCheckIfNeeded, resetGateForTests } from '../verify/gate';
import { createBridgeRouter, type Handler } from '../bridge/router';
import { dispatchMiniappWs, onVerifyChanged, watchVerify } from '../runtime/wsBus';
import { describeAuditEntry } from '../../components/server/auditLog';
import { miniappsStore } from '../store';
import { createAutomationHandlers } from '../automations/host';
import { currentSheet, dropSheet } from '../automations/sheetState';
import { appTriggerWords } from '../../components/server/community/automationsModel';

vi.mock('axios');
const http = vi.mocked(axios, true);
const I = '11111111-1111-4111-8111-111111111111';
const refuse = (status: number, data: unknown = {}) => Object.assign(new Error('x'), { response: { status, data } });
const codeOf = async (p: Promise<unknown> | unknown) => { try { await p; return 'ok'; } catch (e) { return (e as { code?: string }).code; } };
const plan = { done: false, lines: ['was done'], plan: ['Make the role "Verified".', 'Hide the channels.'], blocked: null, role: null, roles: [], can_undo: false, health: [] };
const view = { on: true, me: 'needed', can: { review: false, vouch: false, manage: false }, look: { accent: '', scene: 'gate', texts: {} }, doors: [], attempt: null, next_at: null, note: null, raid: false, help: true, keep_days: 30, server_name: 'S' };

beforeEach(() => { vi.resetAllMocks(); resetGateForTests(); miniappsStore.reset(); dropConfirm(); });
const mk = (confirm = vi.fn(async () => true)) => ({ h: createVerifyHandlers({ token: 'tok', installId: I, confirm }) as Record<string, Handler>, confirm });

describe('verify.* on the bridge', () => {
    it('answers every method of the contract, and nothing else', () => {
        expect(Object.keys(mk().h).sort()).toEqual(Object.keys(Miniapps.VERIFY_METHODS).sort());
    });

    it('calls this install only, with the token in the header and never in the address', async () => {
        http.get.mockResolvedValue({ data: view });
        await mk().h['verify.get']({});
        const [url, cfg] = http.get.mock.calls[0];
        expect(url).toMatch(new RegExp(`/miniapps/installs/${I}/verify$`));
        expect(url).not.toContain('tok');
        expect(cfg).toMatchObject({ headers: { Authorization: 'Bearer tok' } });
    });

    it('hands VERIFY_* through and maps the rest', async () => {
        const { h } = mk();
        for (const [answer, want] of [
            [refuse(409, { code: 'VERIFY_STALE', message: 'Old.' }), 'VERIFY_STALE'], [refuse(409, { code: 'VERIFY_MADE_UP' }), 'MINIAPP_INTERNAL'], [refuse(429), 'MINIAPP_RATE_LIMITED'],
            [refuse(403), 'MINIAPP_NOT_ALLOWED'], [refuse(404), 'MINIAPP_NOT_FOUND'], [refuse(503, { code: 'MIGRATION_PENDING' }), 'MINIAPP_UNSUPPORTED'], [new Error('net'), 'MINIAPP_OFFLINE'],
        ] as const) { http.post.mockRejectedValueOnce(answer); expect(await codeOf(h['verify.start']({ door: 'member' }))).toBe(want); }
    });

    it('works without a mouse click (keyboard, screen reader), and only with the capability', async () => {
        const all = Object.fromEntries(Object.keys(Miniapps.VERIFY_METHODS).map(m => [m, (() => ({})) as Handler]));
        const ask = async (capabilities: string[], m: string, p: unknown) => {
            const x = await createBridgeRouter({ capabilities: capabilities as never, handlers: all, stripKeyFragments: async v => v }).handle({ v: 1, id: 1, m, p });
            return x.ok ? 'ok' : x.e.code;
        };
        for (const [m, p] of [['verify.start', { door: 'member' }], ['verify.raid', { minutes: 30 }], ['verify.decide', { member: 'a'.repeat(26), door: 'member', decision: 'pass', tab: 'waiting' }]] as const) {
            expect([m, await ask(['verify'], m, p)]).toEqual([m, 'ok']);
            expect([m, await ask(['members.names'], m, p)]).toEqual([m, 'MINIAPP_NOT_ALLOWED']);
        }
        expect(await ask(['verify'], 'verify.decide', { member: 'a'.repeat(26), door: 'member', decision: 'everything', tab: 'waiting' })).toBe('MINIAPP_BAD_REQUEST');
    });
});

describe('the set-up helper', () => {
    it('shows the server\'s list first and does nothing without a yes', async () => {
        const no = vi.fn(async () => false), { h } = mk(no);
        http.get.mockResolvedValue({ data: plan });
        expect(await codeOf(h['verify.setup']({ do: 'apply', plan: ['Nothing much'] }))).toBe('MINIAPP_CANCELLED');
        expect(no).toHaveBeenCalledWith({ what: 'apply', lines: plan.plan });
        expect(http.post).not.toHaveBeenCalled();
        no.mockResolvedValue(true);
        http.post.mockResolvedValue({ data: { ...plan, done: true, can_undo: true } });
        await h['verify.setup']({ do: 'apply', role: 'r1' });
        expect(http.post.mock.calls[0][0]).toMatch(/\/setup\/apply$/);
        expect(http.post.mock.calls[0][1]).toEqual({ role: 'r1' });
    });

    it('asks nothing when there is nothing to do, and looking never changes anything', async () => {
        const { h, confirm } = mk();
        http.get.mockResolvedValue({ data: { ...plan, blocked: 'No.' } });
        await h['verify.setup']({ do: 'apply' }); await h['verify.setup']({ do: 'undo' }); await h['verify.setup']({ do: 'plan' });
        expect(confirm).not.toHaveBeenCalled(); expect(http.post).not.toHaveBeenCalled();
    });

    it('one window at a time; closing the app answers no', async () => {
        const ask = confirmSetup(I, 'Verification'), a = ask({ what: 'apply', lines: ['x'] });
        expect(currentConfirm()?.lines).toEqual(['x']);
        expect(await codeOf(ask({ what: 'apply', lines: ['y'] }))).toBe('MINIAPP_RATE_LIMITED');
        dropConfirm('another-install'); expect(currentConfirm()).not.toBeNull();
        dropConfirm(I); expect(await a).toBe(false); expect(currentConfirm()).toBeNull();
    });
});

describe('newcomers land in the check', () => {
    const channel = { channel_id: 'c1', kind: 'app', miniapp_install_id: I, miniapp_app_id: 'cl.verification' };
    const go = (me: string, over: Partial<{ on: boolean; here: boolean }> = {}) => openCheckIfNeeded({ token: 't', userId: 'u', serverId: 's', channel, here: () => over.here ?? true }, async () => ({ on: over.on ?? true, me }));
    it('opens only when the server says the check is needed', async () => {
        for (const me of ['passed', 'exempt', 'waiting', 'blocked', '']) { expect(await go(me)).toBe(false); resetGateForTests(); }
        expect(await go('needed', { on: false })).toBe(false); resetGateForTests();
        expect(await go('needed', { here: false })).toBe(false); resetGateForTests();
        expect(miniappsStore.get().stage).toBeNull();
        expect(await go('needed')).toBe(true);
        expect(miniappsStore.get().stage).toMatchObject({ installId: I, channelId: 'c1', serverId: 's' });
    });
    it('once per session, and never over an app the member opened', async () => {
        expect(await go('needed')).toBe(true); miniappsStore.closeStage();
        expect(await go('needed')).toBe(false);
        resetGateForTests();
        miniappsStore.openStage({ installId: 'other', serverId: 's', channelId: 'c2', appId: 'cl.calendar' });
        expect(await go('needed')).toBe(false);
        expect(miniappsStore.get().stage?.installId).toBe('other');
    });
    it('finds only the official app', () => {
        expect(checkChannelOf([{ channel_id: 'x', kind: 'app', miniapp_install_id: 'i', miniapp_app_id: 'cl.calendar' }, { channel_id: 'y', kind: 'text' }])).toBeNull();
        expect(checkChannelOf([channel])).toBe(channel);
    });
    it('asks again later when the server did not answer', async () => {
        const down = vi.fn(async () => null);
        const a = { token: 't', userId: 'u', serverId: 's', channel, here: () => true };
        await openCheckIfNeeded(a, down); await openCheckIfNeeded(a, down);
        expect(down).toHaveBeenCalledTimes(2);
    });
});

it('miniapp:verify reaches the open app, a malformed one does not', () => {
    const got: string[] = [], off = onVerifyChanged(id => got.push(id));
    dispatchMiniappWs('miniapp:verify', { install_id: I }); dispatchMiniappWs('miniapp:verify', { install_id: 3 }); off(); dispatchMiniappWs('miniapp:verify', { install_id: I });
    expect(got).toEqual([I]);
});

it('the audit log says in words who decided what', () => {
    const line = (action: string, data_jsonb: unknown) => describeAuditEntry({ action, actor_username: 'ana', target_username: 'ben', data_jsonb } as never);
    expect(line('app.verify_decision', { decision: 'pass', door: 'Member' })).toMatchObject({ sentence: 'ana let ben through Verification', details: ['Door: Member'] });
    expect(line('app.verify_raid', { on: true, by: 'automatic' }).sentence).toBe('Verification switched raid mode on by itself');
    expect(line('app.verify_settings', { switched: 'off' }).sentence).toBe('ana switched Verification off');
    for (const decision of ['refuse', 'again', 'role', 'rerun', 'end', 'everybody again']) expect(line('app.verify_decision', { decision, count: 3 }).sentence).toContain('erif');
});

it('"after a pass" and "after a fail" keep which check and why, through the automations sheet', async () => {
    http.get.mockResolvedValue({ data: { automations: [], can_edit: true } });
    const h = createAutomationHandlers({ serverId: 's', installId: I, appName: 'Verification', token: 't', userId: () => 'u' });
    const ref = { on: 'failed', door: 'artist', why: 'timeout' };
    const done = h['automations.edit'](ref);
    await vi.waitFor(() => expect(currentSheet()).not.toBeNull());
    expect(currentSheet()!.req.ref).toEqual(ref);
    dropSheet(); await done;
    const names = { role: (x: string) => x, channel: (x: string) => x, app: () => 'Verification' };
    const words = (x: object) => appTriggerWords({ install_id: I, ...x } as never, names);
    expect(words({ kind: 'app_verification_failed', why: 'lost' })).toBe("someone's check in Verification runs out");
    expect(words({ kind: 'app_verification_failed', why: 'timeout' })).toContain('in time');
    expect(words({ kind: 'app_verification_passed', door: 'artist' })).toContain('one of the checks');
});

describe('the open app is told to look again (contract §28.1)', () => {
    it('spreads the question over the time the server names, once', () => {
        vi.useFakeTimers();
        try {
            vi.spyOn(Math, 'random').mockReturnValue(0.5);
            const got: string[] = [], off = onVerifyChanged(id => got.push(id));
            dispatchMiniappWs('miniapp:verify', { install_id: I, spread_ms: 10_000 }); dispatchMiniappWs('miniapp:verify', { install_id: I, spread_ms: 10_000 });
            expect(got).toEqual([]);
            vi.advanceTimersByTime(5_000);
            expect(got).toEqual([I]);
            // One about this member alone is not held back.
            dispatchMiniappWs('miniapp:verify', { install_id: I });
            expect(got).toEqual([I, I]);
            off();
        } finally { vi.useRealTimers(); vi.restoreAllMocks(); }
    });
    it('asks again after a reconnect, and for its own app only', () => {
        let n = 0;
        const off = watchVerify(I, () => n++);
        window.dispatchEvent(new Event('cipherline:ws-connected'));
        dispatchMiniappWs('miniapp:verify', { install_id: '22222222-2222-4222-8222-222222222222' });
        dispatchMiniappWs('miniapp:verify', { install_id: I });
        expect(n).toBe(2);
        off();
        window.dispatchEvent(new Event('cipherline:ws-connected'));
        expect(n).toBe(2);
    });
});
