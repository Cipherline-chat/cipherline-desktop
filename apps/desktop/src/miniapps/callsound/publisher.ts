/**
 * My soundboard sounds, sent into the call on their OWN LiveKit track (contract §9.3).
 *
 * Why a separate track and not the mic: noise suppression, the gate and AGC would chew a sound effect, and listeners
 * could not turn sounds down without turning me down. The track is named `miniapp_sound` with source Unknown, so the
 * mic chains (Microphone) and share-audio chains (ScreenShareAudio, or Unknown named like "screen audio") never pick it
 * up, and Next's native share-audio publication (SidebarConference `nativeAudioPubRef`) is a different publication
 * the share code tracks by reference. The call's E2EE key provider encrypts every track of the room, this one too.
 *
 * Same in Electron and Next: the mic in Next is plain web audio in WebView2 (utils/clAudioNative.ts), and this file
 * uses only Web Audio + livekit-client.
 *
 * Graph:  AudioBufferSourceNode → gain(app volume) ─┬→ MediaStreamDestination → LocalAudioTrack (published)
 *                                                   └→ monitorGain(my soundboard volume) → speakers (I hear it too)
 */
import { LocalAudioTrack, Track, type LocalTrackPublication, type Room } from 'livekit-client';
import { registerOutputAudioContext, unregisterOutputAudioContext } from '../../utils/audioOutput';
import { MINIAPP_SOUND_TRACK_NAME, SOUND_TRACK_IDLE_MS, StartLimiter } from './policy';
import { getSoundboardVolume, subscribeSoundboardVolume } from './soundboardVolume';

export interface SoundPublisherDeps {
    createContext?: () => AudioContext;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (h: unknown) => void;
}

export class MiniappSoundPublisher {
    private ctx: AudioContext | null = null;
    private dest: MediaStreamAudioDestinationNode | null = null;
    private sendGain: GainNode | null = null;
    private monitorGain: GainNode | null = null;
    private track: LocalAudioTrack | null = null;
    private pub: LocalTrackPublication | null = null;
    private publishing: Promise<void> | null = null;
    private current: AudioBufferSourceNode | null = null;
    private idleTimer: unknown = null;
    private disposed = false;
    private readonly limiter: StartLimiter;
    private readonly offVolume: () => void;

    private readonly room: Room;
    private readonly deps: SoundPublisherDeps;

    constructor(room: Room, deps: SoundPublisherDeps = {}) {
        this.room = room;
        this.deps = deps;
        this.limiter = new StartLimiter(undefined, deps.now);
        this.offVolume = subscribeSoundboardVolume(v => { if (this.monitorGain) this.monitorGain.gain.value = v / 100; });
    }

    /** True when a sound is playing right now. */
    get playing(): boolean { return this.current !== null; }

    /**
     * Play an opened shelf file (Opus/WebM bytes) into the call. Resolves when the sound has STARTED.
     * Returns false when refused by the 500 ms limiter (the caller answers MINIAPP_RATE_LIMITED).
     */
    async play(bytes: ArrayBuffer, volume = 1): Promise<boolean> {
        if (this.disposed) return false;
        if (!this.limiter.tryStart()) return false;
        const ctx = this.ensureGraph();
        const buffer = await ctx.decodeAudioData(bytes.slice(0));
        await this.ensurePublished();
        if (this.disposed) return false;
        if (ctx.state === 'suspended') await ctx.resume().catch(() => undefined);
        this.stop();
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        this.sendGain!.gain.value = Math.max(0, Math.min(1, volume));
        src.connect(this.sendGain!);
        src.onended = () => { if (this.current === src) { this.current = null; this.armIdle(); } };
        this.current = src;
        this.clearIdle();
        src.start();
        return true;
    }

    /** Stop the playing sound (if any). */
    stop(): void {
        const cur = this.current;
        this.current = null;
        if (cur) { try { cur.onended = null; cur.stop(); cur.disconnect(); } catch { /* already stopped */ } }
    }

    /** Leave the call / unmount: stop, unpublish, close the context. */
    async dispose(): Promise<void> {
        if (this.disposed) return;
        this.disposed = true;
        this.stop();
        this.clearIdle();
        this.offVolume();
        await this.unpublish();
        if (this.ctx) {
            unregisterOutputAudioContext(this.ctx);
            await this.ctx.close().catch(() => undefined);
        }
        this.ctx = null;
    }

    private ensureGraph(): AudioContext {
        if (this.ctx) return this.ctx;
        const ctx = this.deps.createContext ? this.deps.createContext() : new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
        this.ctx = ctx;
        registerOutputAudioContext(ctx);
        this.dest = ctx.createMediaStreamDestination();
        this.dest.channelCount = 1;
        this.sendGain = ctx.createGain();
        this.monitorGain = ctx.createGain();
        this.monitorGain.gain.value = getSoundboardVolume() / 100;
        this.sendGain.connect(this.dest);
        this.sendGain.connect(this.monitorGain);
        this.monitorGain.connect(ctx.destination);
        return ctx;
    }

    private ensurePublished(): Promise<void> {
        if (this.pub) return Promise.resolve();
        if (this.publishing) return this.publishing;
        const mst = this.dest!.stream.getAudioTracks()[0];
        this.publishing = (async () => {
            const track = new LocalAudioTrack(mst, undefined, false);
            this.track = track;
            this.pub = await this.room.localParticipant.publishTrack(track, {
                name: MINIAPP_SOUND_TRACK_NAME,
                source: Track.Source.Unknown,
                // Sound effects are not speech: no DTX (it would gate quiet tails), no RED needed for short clips.
                dtx: false,
                red: false,
                audioPreset: { maxBitrate: 64_000 },
                stopMicTrackOnMute: false,
            });
        })().finally(() => { this.publishing = null; });
        return this.publishing;
    }

    private async unpublish(): Promise<void> {
        if (this.publishing) await this.publishing.catch(() => undefined);
        const track = this.track;
        this.pub = null;
        this.track = null;
        // stopOnUnpublish=false: the MediaStreamTrack belongs to our destination node; a new publish reuses it.
        if (track) await this.room.localParticipant.unpublishTrack(track, false).catch(() => undefined);
    }

    private armIdle(): void {
        this.clearIdle();
        const set = this.deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
        this.idleTimer = set(() => { this.idleTimer = null; if (!this.current) void this.unpublish(); }, SOUND_TRACK_IDLE_MS);
    }

    private clearIdle(): void {
        if (this.idleTimer === null) return;
        const clear = this.deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
        clear(this.idleTimer);
        this.idleTimer = null;
    }
}
