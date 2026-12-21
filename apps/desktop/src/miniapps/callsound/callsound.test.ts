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
    it('allows one start per 500 ms', () => {
        let now = 1000;
        const l = new StartLimiter(500, () => now);
        expect(l.tryStart()).toBe(true);
        now += 499; expect(l.tryStart()).toBe(false);
        now += 1; expect(l.tryStart()).toBe(true);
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
    it('publishes once as miniapp_sound (source Unknown, no DTX), plays, and the next start within 500 ms is refused', async () => {
        const room = fakeRoom(); const ctx = fakeContext();
        let now = 0;
        const timers: Array<() => void> = [];
        const p = new MiniappSoundPublisher(room as never, { createContext: () => ctx as never, now: () => now, setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => undefined });
        expect(await p.play(new ArrayBuffer(8))).toBe(true);
        expect(room.published).toEqual([expect.objectContaining({ name: 'miniapp_sound', source: Track.Source.Unknown, dtx: false })]);
        expect(ctx.sources[0].started).toBe(true);
        now = 200;
        expect(await p.play(new ArrayBuffer(8))).toBe(false);
        now = 600;
        expect(await p.play(new ArrayBuffer(8))).toBe(true);
        // one sound at a time: the first was stopped when the second started
        expect(ctx.sources[0].stopped).toBe(true);
        expect(room.published).toHaveLength(1);
        // idle: after the sound ends the track is unpublished by the idle timer
        ctx.sources[1].onended?.();
        expect(timers).toHaveLength(1);
        timers[0]();
        await Promise.resolve(); await Promise.resolve();
        expect(room.unpublished).toHaveLength(1);
        await p.dispose();
        expect(ctx.closed).toBe(true);
    });
    it('the sound reaches the published stream and my own speakers, never the mic', async () => {
        const room = fakeRoom(); const ctx = fakeContext();
        const p = new MiniappSoundPublisher(room as never, { createContext: () => ctx as never });
        await p.play(new ArrayBuffer(8), 0.5);
        const send = ctx.sources[0].connections[0] as FakeNode;
        expect(send.gain.value).toBe(0.5);
        expect(send.connections).toHaveLength(2); // stream destination + monitor
        await p.dispose();
        expect(room.unpublished).toHaveLength(1);
    });
});

describe('host API for the bridge (call.state / call.playSound)', () => {
    it('refuses with a reason the router maps to an error code', async () => {
        _setLiveCallForTest(null);
        expect(callSoundHost.state()).toEqual({ in_call: false, can_speak: false });
        expect(await callSoundHost.play(new ArrayBuffer(4))).toBe('not_in_call');
        const publisher = { play: vi.fn(async () => true), stop: vi.fn() };
        const seen: unknown[] = [];
        const off = callSoundHost.onChange(s => seen.push(s));
        _setLiveCallForTest({ state: { ...ok, canSpeak: false }, publisher: publisher as never });
        expect(await callSoundHost.play(new ArrayBuffer(4))).toBe('cannot_speak');
        expect(publisher.play).not.toHaveBeenCalled();
        _setLiveCallForTest({ state: ok, publisher: publisher as never });
        expect(await callSoundHost.play(new ArrayBuffer(4))).toBeNull();
        publisher.play.mockResolvedValueOnce(false);
        expect(await callSoundHost.play(new ArrayBuffer(4))).toBe('rate_limited');
        expect(seen).toEqual([{ in_call: true, can_speak: false }, { in_call: true, can_speak: true }]);
        off();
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
