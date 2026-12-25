import { existsSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';

vi.mock('livekit-client', async (orig) => {
    const real = await orig<typeof import('livekit-client')>();
    class LocalAudioTrack { mediaStreamTrack: unknown; constructor(t: unknown) { this.mediaStreamTrack = t; } }
    return { ...real, LocalAudioTrack };
});
vi.mock('../../utils/secureLocalStore', () => {
    const m = new Map<string, string>();
    return { default: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } } };
});
vi.mock('../../utils/audioOutput', () => ({
    applyOutputDevice: vi.fn(), unregisterOutputDeviceTarget: vi.fn(),
    registerOutputAudioContext: vi.fn(), unregisterOutputAudioContext: vi.fn(),
}));

import { Encryption_Type, RoomEvent, Track } from 'livekit-client';
import secureLocalStore from '../../utils/secureLocalStore';
import { bridgeCallState, isMiniappSoundPublication, listenerGain, refusal, StartLimiter, MINIAPP_SOUND_TRACK_NAME, type CallSoundState } from './policy';
import { _resetSoundboardVolumeCache, getSoundboardVolume, setSoundboardVolume, SOUNDBOARD_VOLUME_KEY } from './soundboardVolume';
import { MiniappSoundPublisher } from './publisher';
import { MiniappSoundReceiver } from './receive';
import { callSoundHost, _setLiveCallForTest } from './index';
import { watchBoardUse } from './boardUse';
/** The SDK's harness, loaded by a computed path: it has its own compiler settings, so tsc here must not follow it. */
const sdk = async (path: string): Promise<any> => import(/* @vite-ignore */ new URL(`${"../../../../../packages/miniapps-sdk"}/${path}.ts`, import.meta.url).pathname); // eslint-disable-line @typescript-eslint/no-explicit-any

const me = { installId: 'i1', appName: 'Soundboard', serverId: 'srv', own: true };
const ok: CallSoundState = { inCall: true, canSpeak: true, serverMuted: false, listeningOnly: false, deafened: false };

describe('policy', () => {
    it('call.state answers in_call / can_speak', () => {
        expect(bridgeCallState(null)).toEqual({ in_call: false, can_speak: false });
        expect(bridgeCallState(ok)).toEqual({ in_call: true, can_speak: true });
        expect(bridgeCallState({ ...ok, canSpeak: false })).toEqual({ in_call: true, can_speak: false });
        expect(bridgeCallState({ ...ok, serverMuted: true }).can_speak).toBe(false);
        expect(bridgeCallState({ ...ok, listeningOnly: true }).can_speak).toBe(false);
        expect(bridgeCallState({ ...ok, deafened: true }).can_speak).toBe(false);
    });
    it('refuses outside a call, without SPEAK, when server-muted and when deafened', () => {
        expect(refusal(null)).toBe('not_in_call');
        expect(refusal({ ...ok, inCall: false })).toBe('not_in_call');
        expect(refusal({ ...ok, canSpeak: false })).toBe('cannot_speak');
        expect(refusal({ ...ok, serverMuted: true })).toBe('cannot_speak');
        expect(refusal({ ...ok, listeningOnly: true })).toBe('cannot_speak');
        expect(refusal({ ...ok, deafened: true })).toBe('deafened');
        expect(refusal(ok)).toBeNull();
    });
    it('allows one start per 200 ms and says how long is left', () => {
        let now = 1000;
        const l = new StartLimiter(undefined, () => now);
        expect(l.waitMs()).toBe(0);
        l.started();
        now += 150; expect(l.waitMs()).toBe(50);
        now += 50; expect(l.waitMs()).toBe(0);
    });
    it('recognises only the miniapp_sound audio track', () => {
        expect(isMiniappSoundPublication({ trackName: MINIAPP_SOUND_TRACK_NAME, kind: 'audio' })).toBe(true);
        expect(isMiniappSoundPublication({ trackName: 'microphone', kind: 'audio' })).toBe(false);
        expect(isMiniappSoundPublication({ trackName: 'screen_share_audio', kind: 'audio' })).toBe(false);
        expect(isMiniappSoundPublication({ trackName: MINIAPP_SOUND_TRACK_NAME, kind: 'video' })).toBe(false);
    });
    it('listener gain: soundboard volume, off when deafened or the person is muted', () => {
        expect(listenerGain({ soundboardVolume: 100, personVolume: 1, deafened: false })).toBe(1);
        expect(listenerGain({ soundboardVolume: 40, personVolume: 1.5, deafened: false })).toBeCloseTo(0.4);
        expect(listenerGain({ soundboardVolume: 0, personVolume: 1, deafened: false })).toBe(0);
        expect(listenerGain({ soundboardVolume: 100, personVolume: 0, deafened: false })).toBe(0);
        expect(listenerGain({ soundboardVolume: 100, personVolume: 1, deafened: true })).toBe(0);
    });
});

describe('soundboard volume setting', () => {
    beforeEach(() => { secureLocalStore.removeItem(SOUNDBOARD_VOLUME_KEY); _resetSoundboardVolumeCache(); });
    it('defaults to 100, clamps and persists', () => {
        expect(getSoundboardVolume()).toBe(100);
        setSoundboardVolume(150);
        expect(getSoundboardVolume()).toBe(100);
        setSoundboardVolume(-3);
        expect(getSoundboardVolume()).toBe(0);
        setSoundboardVolume(37.4);
        _resetSoundboardVolumeCache();
        expect(getSoundboardVolume()).toBe(37);
    });
});

// ---------------------------------------------------------------- fakes

class FakeNode {
    connections: unknown[] = [];
    gain = { value: 1 };
    connect(n: unknown) { this.connections.push(n); return n; }
    disconnect() { this.connections = []; }
}
class FakeSource extends FakeNode {
    buffer: unknown = null; started = false; stopped = false; onended: (() => void) | null = null;
    start() { this.started = true; }
    stop() { this.stopped = true; }
}
function fakeContext() {
    const sources: FakeSource[] = [];
    const ctx = {
        state: 'running', destination: new FakeNode(), sources, closed: false,
        createGain: () => new FakeNode(),
        createConstantSource: () => Object.assign(new FakeNode(), { offset: { value: 1 }, start: () => undefined }),
        createMediaStreamDestination: () => Object.assign(new FakeNode(), { channelCount: 2, stream: { getAudioTracks: () => [{ kind: 'audio' }] } }),
        createBufferSource: () => { const s = new FakeSource(); sources.push(s); return s; },
        decodeAudioData: async () => ({ duration: 1 }),
        resume: async () => undefined,
        close: async () => { ctx.closed = true; },
    };
    return ctx;
}
function fakeRoom() {
    const published: unknown[] = [];
    const unpublished: unknown[] = [];
    const room = Object.assign(new EventEmitter(), {
        remoteParticipants: new Map<string, unknown>(),
        localParticipant: {
            publishTrack: vi.fn(async (track: unknown, opts: unknown) => { published.push(opts); return { track }; }),
            unpublishTrack: vi.fn(async (track: unknown) => { unpublished.push(track); }),
        },
        published, unpublished,
    });
    return room;
}

describe('publisher: my sounds go out on their own track', () => {
    const sound = (key = 'i/a') => ({ key, load: async () => new ArrayBuffer(8) });
    const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

    it('publishes once as miniapp_sound (source Unknown, no DTX) and plays; one sound at a time', async () => {
        const room = fakeRoom(); const ctx = fakeContext();
        let now = 0;
        const timers = new Map<number, { ms: number; fn: () => void }>();
        let n = 0;
        const run = (ms: number) => { for (const [h, t] of [...timers]) if (t.ms === ms) { timers.delete(h); t.fn(); } };
        const p = new MiniappSoundPublisher(room as never, { createContext: () => ctx as never, now: () => now, setTimer: (fn, ms) => { timers.set(++n, { ms, fn }); return n; }, clearTimer: (h) => { timers.delete(h as number); } });
        expect(await p.play(sound())).toBe(true);
        expect(room.published).toEqual([expect.objectContaining({ name: 'miniapp_sound', source: Track.Source.Unknown, dtx: false })]);
        const first = [...ctx.sources];
        expect(first).toHaveLength(2); // mine, theirs
        expect(first.every(s => s.started)).toBe(true);
        now = 600;
        expect(await p.play(sound())).toBe(true);
        expect(first.every(s => s.stopped)).toBe(true);
        expect(room.published).toHaveLength(1);
        // idle: after the sound ends the track is unpublished by the idle timer (nothing holds it ready)
        ctx.sources[2].onended?.();
        ctx.sources[3].onended?.();
        expect(p.playing).toBe(false);
        run(30_000);
        await flush();
        expect(room.unpublished).toHaveLength(1);
        await p.dispose();
        expect(ctx.closed).toBe(true);
    });

    it('a press inside the 200 ms window starts when it ends, the newest wins, and stop cancels a waiting one', async () => {
        const room = fakeRoom(); const ctx = fakeContext();
        let now = 0;
        const waits: Array<() => void> = [];
        const p = new MiniappSoundPublisher(room as never, { createContext: () => ctx as never, now: () => now, setTimer: (fn, ms) => { if (ms <= 200) waits.push(fn); return fn; }, clearTimer: () => undefined });
        await p.play(sound('i/a'));
        expect(ctx.sources).toHaveLength(2);
        now = 50;
        const second = p.play(sound('i/b'));
        await flush();
        const third = p.play(sound('i/c'));
        expect(await second).toBe(true); // answered as soon as it is replaced
        await flush();
        expect(ctx.sources).toHaveLength(2); // nothing starts inside the window
        now = 200;
        for (const w of waits.splice(0)) w();
        expect(await third).toBe(true);
        void second; // replaced: it never starts
        expect(ctx.sources).toHaveLength(4);
        now = 210;
        const last = p.play(sound('i/d'));
        await flush();
        p.stop();
        now = 600;
        for (const w of waits.splice(0)) w();
        expect(await last).toBe(true);
        expect(ctx.sources).toHaveLength(4);
        await p.dispose();
    });

    it('decodes a sound once, and ahead of the press when asked', async () => {
        const room = fakeRoom(); const ctx = fakeContext();
        const decode = vi.spyOn(ctx, 'decodeAudioData');
        let now = 0;
        const p = new MiniappSoundPublisher(room as never, { createContext: () => ctx as never, now: () => now });
        const load = vi.fn(async () => new ArrayBuffer(8));
        p.setReady(true);
        await p.prepare([{ key: 'i/a', load }]);
        await p.play({ key: 'i/a', load });
        now = 500;
        await p.play({ key: 'i/a', load });
        expect(load).toHaveBeenCalledTimes(1);
        expect(decode).toHaveBeenCalledTimes(1);
        await p.dispose();
    });

    it('published ahead: the sender is left alone while silent (pausing it stops the RTP clock); given up when no longer ready', async () => {
        const room = fakeRoom(); const ctx = fakeContext();
        const sender = { replaceTrack: vi.fn(), setParameters: vi.fn() };
        room.localParticipant.publishTrack.mockImplementation(async (track: unknown) => { (track as { sender: unknown }).sender = sender; return { track }; });
        const timers = new Map<number, { ms: number; fn: () => void }>();
        let n = 0;
        const run = (ms: number) => { for (const [h, t] of [...timers]) if (t.ms === ms) { timers.delete(h); t.fn(); } };
        const p = new MiniappSoundPublisher(room as never, { createContext: () => ctx as never, setTimer: (fn, ms) => { timers.set(++n, { ms, fn }); return n; }, clearTimer: (h) => { timers.delete(h as number); } });
        p.setReady(true);
        await flush();
        expect(room.localParticipant.publishTrack).toHaveBeenCalledTimes(1);
        await p.play(sound());
        for (const s of ctx.sources) s.onended?.();
        for (const t of [...timers.values()]) t.fn();
        await flush();
        expect(sender.replaceTrack).not.toHaveBeenCalled();
        expect(sender.setParameters).not.toHaveBeenCalled();
        expect(room.unpublished).toHaveLength(0); // kept while ready
        p.setReady(false);
        run(2_000);
        await flush();
        expect(room.unpublished).toHaveLength(1);
        await p.dispose();
    });

    it('a sound on a track published just now is held for the others until one has it, while I hear it at once', async () => {
        const room = fakeRoom(); const ctx = fakeContext();
        room.remoteParticipants.set('bob', { identity: 'bob' });
        const timers: Array<{ ms: number; fn: () => void }> = [];
        const p = new MiniappSoundPublisher(room as never, { createContext: () => ctx as never, setTimer: (fn, ms) => { timers.push({ ms, fn }); return timers.length; }, clearTimer: () => undefined });
        const pressed = p.play(sound());
        await flush();
        expect(ctx.sources).toHaveLength(1); // mine
        expect(ctx.sources[0].started).toBe(true);
        timers.find(t => t.ms === 700)!.fn(); // nobody answered: the limit
        expect(await pressed).toBe(true);
        expect(ctx.sources).toHaveLength(2);
        await p.dispose();
    });
    it('the sound reaches the published stream and my own speakers, never the mic', async () => {
        const room = fakeRoom(); const ctx = fakeContext();
        const p = new MiniappSoundPublisher(room as never, { createContext: () => ctx as never });
        await p.play(sound(), 0.5);
        const [mine, theirs] = ctx.sources.map(s => s.connections[0] as FakeNode);
        expect([mine.gain.value, theirs.gain.value]).toEqual([0.5, 0.5]);
        expect(mine.connections[0]).not.toBe(theirs.connections[0]); // my speakers, the published stream
        await p.dispose();
        expect(room.unpublished).toHaveLength(1);
    });
});

describe('host API for the bridge (call.state / call.playSound)', () => {
    it('refuses with a reason the router maps to an error code', async () => {
        _setLiveCallForTest(null);
        expect(callSoundHost.state(me)).toEqual({ in_call: false, can_speak: false });
        const s = { key: 'i/a', load: async () => new ArrayBuffer(4) };
        expect(await callSoundHost.play(me, s)).toBe('not_in_call');
        const publisher = { play: vi.fn(async () => true), stop: vi.fn() };
        const seen: unknown[] = [];
        const off = callSoundHost.onChange(me, s => seen.push(s));
        _setLiveCallForTest({ state: { ...ok, canSpeak: false }, publisher: publisher as never });
        expect(await callSoundHost.play(me, s)).toBe('cannot_speak');
        expect(publisher.play).not.toHaveBeenCalled();
        _setLiveCallForTest({ state: ok, publisher: publisher as never });
        expect(await callSoundHost.play(me, s)).toBeNull();
        publisher.play.mockResolvedValueOnce(false);
        expect(await callSoundHost.play(me, s)).toBe('not_in_call');
        expect(seen).toEqual([{ in_call: true, can_speak: false }, { in_call: true, can_speak: true }]);
        off();
        _setLiveCallForTest(null);
    });
});

// The harness is in packages/miniapps-sdk, which the public source tree does not carry.
describe.skipIf(!existsSync(new URL('../../../../../packages/miniapps-sdk/harness/fake-host.ts', import.meta.url)))('the fake hosts keep the real rule', () => {
    it('same presses, same sounds at the same times (real publisher and the SDK harness)', async () => {
        vi.useFakeTimers();
        try {
            const { FakeHost } = await sdk('harness/fake-host');
            const { connectMember, manifestWith } = await sdk('test/helpers');
            // [when, volume (tells the presses apart)]
            const presses = [[0, 0.1], [50, 0.2], [120, 0.3], [500, 0.4], [600, 0.5], [900, 0.6]] as const;
            const t0 = Date.now();

            const real: Array<[number, number]> = [];
            const ctx = fakeContext();
            const gain = ctx.createGain.bind(ctx);
            let level = 0;
            ctx.createGain = () => { const g = gain(); Object.defineProperty(g.gain, 'value', { set: (v: number) => { level = v; }, get: () => level }); return g; };
            const source = ctx.createBufferSource.bind(ctx);
            let n = 0;
            ctx.createBufferSource = () => { const src = source(); const start = src.start.bind(src); src.start = () => { if (n++ % 2 === 0) queueMicrotask(() => real.push([Date.now() - t0, level])); start(); }; return src; };
            const p = new MiniappSoundPublisher(fakeRoom() as never, { createContext: () => ctx as never });
            const sound = { key: 'i/a', load: async () => new ArrayBuffer(8) };

            const manifest = manifestWith({ capabilities: ['files', 'call.sound'], actions: [{ id: 'files.add', label: 'Add files', default: 'managers' }], files: { accept: ['audio'], max_bytes: 1000, upload_action: 'files.add', delete_any_action: 'files.add', max_audio_seconds: 10 } });
            const host = new FakeHost(manifest, { clock: { now: () => Date.now(), advance: () => undefined } });
            const ann = host.addMember({ name: 'Ann', manager: true });
            const { api } = await connectMember(ann);
            const file = await api.files.upload(new ArrayBuffer(4), 'a.opus');
            ann.inCall = true;
            const fake: Array<[number, number]> = [];
            const t1 = Date.now();
            const push = host.sounds.push.bind(host.sounds);
            host.sounds.push = (x: { volume?: number }) => { fake.push([Date.now() - t1, x.volume!]); return push(x); };

            const run = async (press: (volume: number) => Promise<unknown>) => {
                const all: Promise<unknown>[] = [];
                let at = 0;
                for (const [when, volume] of presses) {
                    await vi.advanceTimersByTimeAsync(when - at);
                    at = when;
                    all.push(press(volume));
                }
                await vi.advanceTimersByTimeAsync(2_000);
                await Promise.all(all); // every press is answered, the replaced ones too
            };
            await run((v) => { ann.click(); return api.call.playSound(file.id, v); });
            await vi.advanceTimersByTimeAsync(1_000);
            const t2 = Date.now() - t0;
            await run((v) => p.play(sound, v));
            const realFromStart = real.map(([t, v]) => [t - t2, v]);

            expect(realFromStart).toEqual([[0, 0.1], [200, 0.3], [500, 0.4], [700, 0.5], [900, 0.6]]);
            expect(fake).toEqual(realFromStart);
            await p.dispose();
        } finally { vi.useRealTimers(); }
    }, 30_000); // loads the SDK harness on first use: over 5 s on a busy machine
});

describe('an unused board is let go (a forgotten soundboard must not send silence for hours)', () => {
    const rig = () => {
        const publisher = { play: vi.fn(), stop: vi.fn(), setReady: vi.fn(), prepare: vi.fn(async () => undefined) };
        _setLiveCallForTest(null);
        _setLiveCallForTest({ state: ok, publisher: publisher as never, people: () => 3 });
        return () => publisher.setReady.mock.calls.at(-1)?.[0];
    };

    it('after 3 minutes without a use, at once on rest, and back on use', () => {
        vi.useFakeTimers();
        try {
            const ready = rig();
            const release = callSoundHost.hold(me);
            vi.advanceTimersByTime(179_000);
            callSoundHost.use('i1');
            vi.advanceTimersByTime(179_000);
            expect(ready()).toBe(true);
            vi.advanceTimersByTime(1_000);
            expect(ready()).toBe(false);
            callSoundHost.use('i1');
            expect(ready()).toBe(true);
            callSoundHost.rest('i1');
            expect(ready()).toBe(false);
            callSoundHost.use('nobody');
            expect(ready()).toBe(false);
            release();
            _setLiveCallForTest(null);
        } finally { vi.useRealTimers(); }
    });

    it('what the host sees counts as use; hidden rests', () => {
        const on = new Map<string, () => void>();
        const target = (where: string) => ({
            addEventListener: (t: string, fn: () => void) => { on.set(`${where}:${t}`, fn); },
            removeEventListener: (t: string) => { on.delete(`${where}:${t}`); },
        });
        const frame = target('frame') as never as HTMLElement;
        const doc = { ...target('doc'), hidden: false, activeElement: null as Element | null, elementFromPoint: (x: number) => (x === 1 ? frame : null) };
        let pointer!: (p: { x: number; y: number }) => void;
        let key!: () => void;
        const use = vi.fn(), rest = vi.fn();
        const off = watchBoardUse({ frame, doc, win: target('win'), pointerDown: (cb) => { pointer = cb; return () => undefined; }, frameKey: (cb) => { key = cb; return () => undefined; }, use, rest });
        expect(use).toHaveBeenCalledTimes(1); // came into view
        on.get('frame:mouseenter')!(); on.get('frame:mouseleave')!(); pointer({ x: 1, y: 0 });
        expect(use).toHaveBeenCalledTimes(4);
        pointer({ x: 2, y: 0 }); key(); on.get('win:blur')!(); // elsewhere
        expect(use).toHaveBeenCalledTimes(4);
        doc.activeElement = frame; key(); on.get('win:blur')!();
        expect(use).toHaveBeenCalledTimes(6);
        doc.hidden = true; on.get('doc:visibilitychange')!();
        expect(rest).toHaveBeenCalledTimes(1);
        on.get('frame:mouseenter')!();
        expect(use).toHaveBeenCalledTimes(6);
        off();
        expect(on.size).toBe(0);
    });
});

describe('getting ready: only while an app that may play is open, I may speak, and the call is not big', () => {
    it('follows hold, speak permission and the size of the call', () => {
        const publisher = { play: vi.fn(), stop: vi.fn(), setReady: vi.fn(), prepare: vi.fn(async () => undefined) };
        let people = 3;
        const call = { state: ok, publisher: publisher as never, people: () => people };
        _setLiveCallForTest(call);
        const release = callSoundHost.hold(me);
        expect(publisher.setReady).toHaveBeenLastCalledWith(true);
        const sounds = [{ key: 'i1/a', load: async () => new ArrayBuffer(1) }];
        callSoundHost.board('i1', sounds);
        expect(publisher.prepare).toHaveBeenLastCalledWith(sounds);
        people = 51; callSoundHost.board('i1', sounds);
        expect(publisher.setReady).toHaveBeenLastCalledWith(false);
        people = 50; call.state = { ...ok, deafened: true }; callSoundHost.board('i1', sounds);
        expect(publisher.setReady).toHaveBeenLastCalledWith(false);
        call.state = ok; callSoundHost.board('i1', sounds);
        expect(publisher.setReady).toHaveBeenLastCalledWith(true);
        release(); release();
        expect(publisher.setReady).toHaveBeenLastCalledWith(false);
        publisher.prepare.mockClear();
        callSoundHost.board('i1', sounds); // nothing holds it any more
        expect(publisher.prepare).not.toHaveBeenCalled();
        _setLiveCallForTest(null);
    });
});

// ---------------------------------------------------------------- receive side

function remotePub(_identity: string, sid: string, name = MINIAPP_SOUND_TRACK_NAME) {
    const el = { volume: 1, autoplay: false, srcObject: {}, remove: vi.fn() };
    const pub = {
        trackSid: sid, trackName: name, kind: 'audio', isDesired: true,
        setSubscribed: vi.fn(function (this: { isDesired: boolean }, v: boolean) { this.isDesired = v; }),
        track: { kind: 'audio', attach: vi.fn(() => el), detach: vi.fn() } as unknown,
        el,
    };
    return pub;
}

describe('receiver: a listener can turn the soundboard down or off and still hear the speaker', () => {
    beforeEach(() => { secureLocalStore.removeItem(SOUNDBOARD_VOLUME_KEY); _resetSoundboardVolumeCache(); });

    it('plays soundboard tracks at the soundboard volume and leaves the mic publication alone', () => {
        const room = fakeRoom();
        const sound = remotePub('alice', 'TR_s');
        const mic = remotePub('alice', 'TR_m', 'microphone');
        room.remoteParticipants.set('alice', { identity: 'alice', trackPublications: new Map([['TR_s', sound], ['TR_m', mic]]) });
        const r = new MiniappSoundReceiver(room as never);
        expect((sound.track as { attach: ReturnType<typeof vi.fn> }).attach).toHaveBeenCalledTimes(1);
        expect(sound.el.volume).toBe(1);

        setSoundboardVolume(30);
        expect(sound.el.volume).toBeCloseTo(0.3);

        // Off: not received at all, element gone. The mic publication was never touched.
        setSoundboardVolume(0);
        expect(sound.setSubscribed).toHaveBeenLastCalledWith(false);
        expect(sound.el.remove).toHaveBeenCalled();
        expect(mic.setSubscribed).not.toHaveBeenCalled();
        expect((mic.track as { attach: ReturnType<typeof vi.fn> }).attach).not.toHaveBeenCalled();

        // Back on: subscribed again.
        setSoundboardVolume(80);
        expect(sound.setSubscribed).toHaveBeenLastCalledWith(true);
        r.dispose();
    });

    it('deafened = silent; a person muted to 0 = their sounds silent', () => {
        const room = fakeRoom();
        const a = remotePub('alice', 'A');
        const b = remotePub('bob', 'B');
        room.remoteParticipants.set('alice', { identity: 'alice', trackPublications: new Map([['A', a]]) });
        room.remoteParticipants.set('bob', { identity: 'bob', trackPublications: new Map([['B', b]]) });
        secureLocalStore.setItem('cipherline_vol_mic_bob', '0');
        const r = new MiniappSoundReceiver(room as never);
        expect(a.isDesired).toBe(true);
        expect(b.setSubscribed).toHaveBeenLastCalledWith(false);
        r.setDeafened(true);
        expect(a.setSubscribed).toHaveBeenLastCalledWith(false);
        r.setDeafened(false);
        expect(a.setSubscribed).toHaveBeenLastCalledWith(true);
        secureLocalStore.removeItem('cipherline_vol_mic_bob');
        r.dispose();
    });

    it('a phone\'s hidden sound connection plays as its owner: their mute silences it, and my own phone connection is never played back to me', () => {
        const room = fakeRoom();
        (room as { localParticipant?: unknown }).localParticipant = { identity: 'me' };
        const bob = remotePub('bob~share-audio', 'B');
        const mine = remotePub('me~share-audio', 'M');
        room.remoteParticipants.set('bob~share-audio', { identity: 'bob~share-audio', trackPublications: new Map([['B', bob]]) });
        room.remoteParticipants.set('me~share-audio', { identity: 'me~share-audio', trackPublications: new Map([['M', mine]]) });
        const r = new MiniappSoundReceiver(room as never);
        expect(bob.isDesired).toBe(true);
        expect(mine.setSubscribed).toHaveBeenLastCalledWith(false);
        secureLocalStore.setItem('cipherline_vol_mic_bob', '0');
        r.setDeafened(true); r.setDeafened(false);
        expect(bob.setSubscribed).toHaveBeenLastCalledWith(false);
        secureLocalStore.removeItem('cipherline_vol_mic_bob');
        r.dispose();
    });

    it('in an encrypted call a sound track that is not labelled encrypted is never received', () => {
        const room = fakeRoom();
        (room as { options?: unknown }).options = { encryption: {} };
        const good = { ...remotePub('alice', 'A'), trackInfo: { encryption: Encryption_Type.GCM } };
        const plain = { ...remotePub('eve', 'E'), trackInfo: { encryption: Encryption_Type.NONE } };
        room.remoteParticipants.set('alice', { identity: 'alice', trackPublications: new Map([['A', good]]) });
        room.remoteParticipants.set('eve', { identity: 'eve', trackPublications: new Map([['E', plain]]) });
        const r = new MiniappSoundReceiver(room as never);
        expect((good.track as { attach: ReturnType<typeof vi.fn> }).attach).toHaveBeenCalledTimes(1);
        expect((plain.track as { attach: ReturnType<typeof vi.fn> }).attach).not.toHaveBeenCalled();
        expect(plain.setSubscribed).toHaveBeenLastCalledWith(false);
        r.dispose();
    });

    it('a participant leaving drops their element', () => {
        const room = fakeRoom();
        const a = remotePub('alice', 'A');
        room.remoteParticipants.set('alice', { identity: 'alice', trackPublications: new Map([['A', a]]) });
        const r = new MiniappSoundReceiver(room as never);
        room.remoteParticipants.delete('alice');
        room.emit(RoomEvent.ParticipantDisconnected);
        expect(a.el.remove).toHaveBeenCalled();
        r.dispose();
    });
});
