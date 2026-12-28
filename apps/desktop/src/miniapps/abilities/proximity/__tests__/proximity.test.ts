// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AbilityDeps } from '../../types';

vi.mock('../../../runtime/records', () => ({
    // 'stranger' is not a member of the app's server.
    toAppUserIds: vi.fn(async (_t, _i, ids: string[]) => new Map(ids.filter((u) => u !== 'stranger').map((u) => [u, `app-${u}`]))),
}));

// Who said yes, as the server would answer: everybody but 'quiet'.
const server = vi.hoisted(() => ({
    saidNo: new Set<string>(['quiet']),
    proximityAgreed: vi.fn(async (_t: string, _i: string, ids: string[]) => ({ user_ids: ids.filter((u) => !server.saidNo.has(u)) })),
    giveMemberYes: vi.fn(async () => ({})),
}));
vi.mock('../../../api', () => ({ miniappsApi: server }));

import { grants } from '../../grants';
import { _pendingAsk, _resetAsk, answerAsk } from '../../status/ask';
import { proximity } from '../controller';
import { proximityAbility } from '../index';
import { applyMix, elementFactor, FAR_BELOW, isFar, isPanned, onGain, resetMix, setQuietProbe, sideGains, targetOf } from '../mix';

beforeEach(() => { vi.useFakeTimers(); _resetAsk(); server.saidNo = new Set(['quiet']); server.proximityAgreed.mockClear(); server.giveMemberYes.mockClear(); });
afterEach(() => { proximity.reset(); vi.useRealTimers(); });

describe('the mix', () => {
    it('is never louder than the member\'s own volume, on either side', () => {
        for (const v of [0, 0.3, 1]) for (const pan of [-1, -0.4, 0, 0.4, 1]) {
            const g = sideGains({ v, pan });
            expect(Math.max(g.l, g.r)).toBeCloseTo(v);
            expect(Math.min(g.l, g.r)).toBeGreaterThanOrEqual(0);
        }
    });

    it('steps the element factor over 120 ms and tells the chain each step', () => {
        const seen: number[] = [];
        const off = onGain((id) => seen.push(elementFactor(id)));
        applyMix(new Map([['bob', { v: 0, pan: 0 }]]));
        vi.advanceTimersByTime(200);
        off();
        expect(seen.length).toBeGreaterThanOrEqual(10);
        expect(seen.at(-1)).toBe(0);
        const steps = seen.map((v, i) => (i ? seen[i - 1]! - v : 1 - v));
        expect(Math.max(...steps)).toBeLessThanOrEqual(0.1);
        expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
    });

    it('an empty picture brings everybody back', () => {
        applyMix(new Map([['bob', { v: 0.2, pan: 1 }]]));
        vi.advanceTimersByTime(200);
        applyMix(new Map());
        vi.advanceTimersByTime(300);
        expect(elementFactor('bob')).toBe(1);
        expect(isPanned('bob')).toBe(false);
    });

    it('marks out of range with a gap between going and coming back', () => {
        applyMix(new Map([['bob', { v: FAR_BELOW - 0.01, pan: 0 }]]));
        expect(isFar('bob')).toBe(true);
        applyMix(new Map([['bob', { v: 0.07, pan: 0 }]]));
        expect(isFar('bob')).toBe(true);
        applyMix(new Map([['bob', { v: 0.2, pan: 0 }]]));
        expect(isFar('bob')).toBe(false);
    });

    it('moves somebody to the graph for pan only while they are quiet', () => {
        let quiet = false;
        setQuietProbe(() => quiet);
        applyMix(new Map([['bob', { v: 1, pan: -0.8 }]]));
        vi.advanceTimersByTime(1_000);
        expect(isPanned('bob')).toBe(false);
        quiet = true;
        vi.advanceTimersByTime(200);
        expect(isPanned('bob')).toBe(true);
        // A pan passing the middle does not move them back.
        quiet = false;
        applyMix(new Map([['bob', { v: 1, pan: 0 }]]));
        expect(isPanned('bob')).toBe(true);
        resetMix();
        expect(targetOf('bob')).toEqual({ v: 1, pan: 0 });
    });
});

let n = 0;
function frame(name = 'Track Day') {
    const emit = vi.fn();
    const deps = {
        view: { installId: `p-${++n}`, serverId: 'srv1', appId: 'cl.abilitycheck' }, manifest: { name }, me: { capabilities: ['call.proximity'] },
        token: 't', owner: {}, emit,
    } as unknown as AbilityDeps;
    const h = proximityAbility.handlers(deps);
    const call = async (m: string, p: Record<string, unknown> = {}) => h[m]!(p);
    return { deps, emit, call };
}
const inCall = (people = ['bob', 'cat', 'stranger'], key = 'c1', oneToOne = false) => proximity.setCall({ key, oneToOne, people }, () => true);
const yes = (f: ReturnType<typeof frame>) => grants.give(f.deps.view.installId, 'call.proximity', { app: 'x', server: 'y' });
async function on(f: ReturnType<typeof frame>) {
    yes(f);
    return f.call('call.proximity.start');
}

describe('before this member’s own yes', () => {
    it('an app hears nothing: no call, no people, no count, no events', async () => {
        const f = frame();
        const nothing = { in_call: false, on: false, ids: [], others: 0 };
        expect(await f.call('call.people')).toEqual(nothing);
        inCall();
        expect(await f.call('call.people')).toEqual(nothing);
        inCall(['bob'], 'c2');
        proximity.setCall(null);
        await vi.advanceTimersByTimeAsync(10);
        expect(f.emit).not.toHaveBeenCalled();
        expect(server.proximityAgreed).not.toHaveBeenCalled();
    });

    it('is asked the same question in a call and out of one, and a "no" says nothing either way', async () => {
        for (const call of [true, false]) {
            if (call) inCall(); else proximity.setCall(null);
            const f = frame();
            const started = f.call('call.proximity.start');
            await vi.advanceTimersByTimeAsync(0);
            expect(_pendingAsk()?.body).toContain('knows when you are in a call, and who of the people who also agreed');
            answerAsk(false);
            expect(await started).toEqual({ on: false });
        }
        expect(server.giveMemberYes).not.toHaveBeenCalled();
    });

    it('is told after the yes, which the server keeps too', async () => {
        inCall();
        const f = frame();
        expect(await f.call('call.people')).toMatchObject({ in_call: false });
        const started = f.call('call.proximity.start');
        await vi.advanceTimersByTimeAsync(0);
        answerAsk(true);
        expect(await started).toEqual({ on: true });
        expect(server.giveMemberYes).toHaveBeenCalledWith('t', f.deps.view.installId, 'call.proximity', expect.objectContaining({ gives: 0 }));
        expect(f.emit).toHaveBeenLastCalledWith('call.people', expect.objectContaining({ in_call: true, ids: ['app-bob', 'app-cat'] }));
    });

    it('and nothing again as soon as the yes is taken back', async () => {
        inCall();
        const f = frame();
        await on(f);
        await f.call('call.people');
        grants.take(f.deps.view.installId, 'call.proximity');
        await vi.advanceTimersByTimeAsync(10);
        expect(f.emit).toHaveBeenLastCalledWith('call.people', { in_call: false, on: false, ids: [], others: 0 });
        f.emit.mockClear();
        inCall(['bob'], 'c3');
        await vi.advanceTimersByTimeAsync(10);
        expect(f.emit).not.toHaveBeenCalled();
    });
});

describe('proximity', () => {
    it('another server’s call is "not in a call", a private group call is not', async () => {
        const f = frame();
        yes(f);
        for (const serverId of ['srv2', null]) {
            proximity.setCall({ key: `s-${serverId}`, oneToOne: false, people: ['bob'], serverId });
            expect(await f.call('call.people')).toEqual({ in_call: false, on: false, ids: [], others: 0 });
            await expect(f.call('call.proximity.start')).rejects.toMatchObject({ code: 'MINIAPP_NOT_IN_CALL' });
        }
        proximity.setCall({ key: 'mine', oneToOne: false, people: ['bob'], serverId: 'srv1' });
        expect(await f.call('call.people')).toMatchObject({ in_call: true, ids: ['app-bob'] });
        inCall(['bob'], 'group');
        expect(await f.call('call.people')).toMatchObject({ in_call: true, ids: ['app-bob'] });
    });

    it('places only those who agreed; the others are heard normally, also one who takes it back mid-call', async () => {
        inCall(['bob', 'cat', 'quiet']);
        const f = frame();
        await on(f);
        await f.call('call.proximity.set', { v: { 'app-bob': 0, 'app-cat': 0.5, 'app-quiet': 0 } });
        vi.advanceTimersByTime(300);
        expect([targetOf('bob').v, targetOf('cat').v, targetOf('quiet').v]).toEqual([0, 0.5, 1]);
        server.saidNo.add('bob');
        await proximityAbility.onPush!({ install_id: f.deps.view.installId, ability: 'proximity', what: 'people', data: {} }, f.deps);
        await vi.advanceTimersByTimeAsync(10);
        expect(f.emit).toHaveBeenLastCalledWith('call.people', expect.objectContaining({ ids: ['app-cat'], others: 2 }));
        expect([targetOf('bob').v, targetOf('cat').v]).toEqual([1, 0.5]);
    });

    it('names nobody when the server cannot say who agreed', async () => {
        inCall();
        const f = frame();
        yes(f);
        const usual = server.proximityAgreed.getMockImplementation()!;
        // Only for this frame: frames of earlier tests still listen.
        server.proximityAgreed.mockImplementation(async (t, i, ids) => { if (i === f.deps.view.installId) throw new Error('offline'); return usual(t, i, ids); });
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(await f.call('call.people')).toEqual({ in_call: true, on: false, ids: [], others: 3, unchecked: true });
        expect(log).toHaveBeenCalledWith('[apps] proximity: could not check who agreed (ERROR)');
        log.mockRestore();
        server.proximityAgreed.mockImplementation(usual);
    });

    it('tells the member who has not pressed Turn on, and when that could not be checked; then asks again', async () => {
        inCall(['bob', 'quiet', 'stranger']);
        const f = frame();
        await on(f);
        // 'stranger' is not a member of the app's server, so could never press it.
        expect(proximity.waiting()).toBe(1);
        const usual = server.proximityAgreed.getMockImplementation()!;
        server.proximityAgreed.mockImplementation(async (t, i, ids) => { if (i === f.deps.view.installId) throw new Error('offline'); return usual(t, i, ids); });
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        await proximityAbility.onPush!({ install_id: f.deps.view.installId, ability: 'proximity', what: 'people', data: {} }, f.deps);
        await vi.advanceTimersByTimeAsync(10);
        expect(proximity.waiting()).toBeNull();
        server.proximityAgreed.mockImplementation(usual);
        server.saidNo.clear();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(proximity.waiting()).toBe(0);
        log.mockRestore();
    });

    it('lists members of the server, and only counts the others', async () => {
        inCall(['bob', 'cat', 'quiet', 'stranger']);
        const f = frame();
        yes(f);
        expect(await f.call('call.people')).toEqual({ in_call: true, on: false, ids: ['app-bob', 'app-cat'], others: 2 });
        // Only members of the app's server are asked about at all.
        expect(server.proximityAgreed.mock.calls[0]![2]).toEqual(['bob', 'cat', 'quiet']);
    });

    it('is not offered in a one-to-one call or outside a call', async () => {
        const f = frame();
        yes(f);
        await expect(f.call('call.proximity.start')).rejects.toMatchObject({ code: 'MINIAPP_NOT_IN_CALL' });
        inCall(['bob'], 'dm', true);
        expect(await f.call('call.people')).toEqual({ in_call: false, on: false, ids: [], others: 0 });
        await expect(f.call('call.proximity.start')).rejects.toMatchObject({ code: 'MINIAPP_NOT_IN_CALL' });
    });

    it('asks first; "no" leaves it off', async () => {
        inCall();
        const f = frame();
        const started = f.call('call.proximity.start');
        await vi.advanceTimersByTimeAsync(0);
        expect(_pendingAsk()?.body).toContain('not secrecy');
        answerAsk(false);
        expect(await started).toEqual({ on: false });
        expect(await f.call('call.proximity.set', { v: {} })).toEqual({ applied: false });
    });

    it('sets only people it was told about', async () => {
        inCall();
        const f = frame();
        expect(await on(f)).toEqual({ on: true });
        expect(await f.call('call.proximity.set', { v: { 'app-bob': 0.5, 'app-stranger': 0, nobody: 0 } })).toEqual({ applied: true });
        expect(targetOf('bob').v).toBe(0.5);
        expect(targetOf('stranger').v).toBe(1);
    });

    it('allows 10 updates a second', async () => {
        inCall();
        const f = frame();
        await on(f);
        let refused = 0;
        for (let i = 0; i < 30; i++) await f.call('call.proximity.set', { v: {} }).catch((e) => { expect(e.code).toBe('MINIAPP_RATE_LIMITED'); refused++; });
        expect(refused).toBe(18);
    });

    it('is off after 5 s of silence, when the app crashes, when the member says Off and when the call changes', async () => {
        for (const end of [
            () => vi.advanceTimersByTime(5_000),
            (f: ReturnType<typeof frame>) => proximityAbility.dispose(f.deps.owner),
            () => proximity.release('member'),
            () => inCall(['bob'], 'c2'),
            () => proximity.setCall(null),
            (f: ReturnType<typeof frame>) => grants.take(f.deps.view.installId, 'call.proximity'),
        ]) {
            inCall();
            const f = frame();
            await on(f);
            await f.call('call.proximity.set', { v: { 'app-bob': 0 } });
            vi.advanceTimersByTime(200);
            expect(elementFactor('bob')).toBe(0);
            end(f);
            vi.advanceTimersByTime(300);
            expect(proximity.holder()).toBeNull();
            expect(elementFactor('bob')).toBe(1);
            expect(isFar('bob')).toBe(false);
            proximity.reset();
        }
    });

    it('two apps: the member chooses, and the loser is told', async () => {
        inCall();
        const a = frame('A'), b = frame('B');
        await on(a);
        const keep = on(b);
        await vi.advanceTimersByTimeAsync(0);
        expect(_pendingAsk()?.body).toContain('A is changing');
        answerAsk(false);
        expect(await keep).toEqual({ on: false });
        expect(proximity.holder()?.app).toBe('A');
        const take = on(b);
        await vi.advanceTimersByTimeAsync(0);
        answerAsk(true);
        expect(await take).toEqual({ on: true });
        await vi.advanceTimersByTimeAsync(0);
        expect(a.emit).toHaveBeenLastCalledWith('call.people', expect.objectContaining({ on: false }));
        expect(await a.call('call.proximity.set', { v: {} })).toEqual({ applied: false });
    });
});
