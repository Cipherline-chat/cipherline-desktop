/** `call.sound` reaches no further than the app's server, and needs a press (contract §9.3). */
import { describe, expect, it, vi } from 'vitest';
import { createBridgeRouter } from '../bridge/router';
import { callSoundHost, _setLiveCallForTest } from './index';
import type { CallSoundState } from './policy';

const ok: CallSoundState = { inCall: true, canSpeak: true, serverMuted: false, listeningOnly: false, deafened: false };
const sound = { key: 'i/a', load: async () => new ArrayBuffer(4) };
const theirs = { installId: 'i1', appId: 'ab.race', appName: 'Race Control', serverId: 'srv', own: false };
const ours = { installId: 'i2', appId: 'cl.soundboard', appName: 'Soundboard', serverId: 'srv', own: true };
const publisher = () => ({ play: vi.fn(async () => true), stop: vi.fn(), setReady: vi.fn(), prepare: vi.fn(async () => undefined) });
const inCall = (serverId: string | null, p = publisher()) => {
    _setLiveCallForTest(null);
    _setLiveCallForTest({ state: ok, publisher: p as never, people: () => 3, serverId } as never);
    return p;
};

describe('a sound needs a press', () => {
    it('one press, one sound, for every app', async () => {
        const played = vi.fn();
        const router = createBridgeRouter({ capabilities: ['files', 'call.sound'], stripKeyFragments: async (v) => v, handlers: { 'call.playSound': async () => { played(); } } });
        const play = (id: number) => router.handle({ v: 1, id, m: 'call.playSound', p: { file_id: '00000000-0000-4000-8000-000000000000' } });
        expect(await play(1)).toMatchObject({ ok: false, e: { code: 'MINIAPP_NOT_ALLOWED' } });
        router.activation.note(Date.now());
        expect(await play(2)).toMatchObject({ ok: true });
        expect(await play(3)).toMatchObject({ ok: false });
        expect(played).toHaveBeenCalledTimes(1);
    });
});

describe('an app that is not Cipherline’s hears only of calls in its own server', () => {
    for (const [name, serverId] of [['a private call', null], ['another server’s call', 'other']] as const) {
        it(`${name} reads as "not in a call": state, events, playing and stopping`, async () => {
            const p = publisher();
            _setLiveCallForTest(null);
            const seen: unknown[] = [];
            const off = callSoundHost.onChange(theirs as never, (s: unknown) => seen.push(s));
            inCall(serverId, p);
            expect(callSoundHost.state(theirs as never)).toEqual({ in_call: false, can_speak: false });
            expect(await callSoundHost.play(theirs as never, sound)).toBe('not_in_call');
            callSoundHost.stop(theirs.installId as never);
            expect([p.play.mock.calls.length, p.stop.mock.calls.length, seen]).toEqual([0, 0, []]);
            off();
        });
    }

    it('its own server’s call it does', () => {
        inCall('srv');
        expect(callSoundHost.state(theirs as never)).toEqual({ in_call: true, can_speak: true });
    });

    it('ours too stays in its own server: not a private call, not another server’s', async () => {
        for (const serverId of [null, 'other']) {
            const p = inCall(serverId);
            expect(await callSoundHost.play(ours as never, sound)).toBe('not_in_call');
            expect(p.play).not.toHaveBeenCalled();
        }
    });
});

describe('no sound track before the first press', () => {
    it('for an app that is not ours, not on opening, not on using it; after a press it stays ready', async () => {
        const p = inCall('srv');
        const release = callSoundHost.hold(theirs as never);
        callSoundHost.use(theirs.installId);
        expect(p.setReady.mock.calls.filter(([v]) => v)).toEqual([]);
        await callSoundHost.play(theirs as never, sound);
        expect(p.setReady.mock.calls.at(-1)).toEqual([true]);
        release();
    });

    it('ours is ready as soon as it is open', () => {
        const p = inCall('srv');
        const release = callSoundHost.hold(ours as never);
        expect(p.setReady.mock.calls.at(-1)).toEqual([true]);
        release();
    });
});

describe('the member sees whose sound plays and can stop it', () => {
    it('names the app while it plays', async () => {
        const p = inCall('srv') as ReturnType<typeof publisher> & { onPlaying?: (on: boolean) => void };
        p.play.mockImplementation(async () => { p.onPlaying?.(true); return true; });
        await callSoundHost.play(theirs as never, sound);
        expect(callSoundHost.playingApp()).toBe('Race Control');
        callSoundHost.stopByMember();
        expect(p.stop).toHaveBeenCalled();
    });
});
