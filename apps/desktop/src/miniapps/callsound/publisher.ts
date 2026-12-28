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
 * Graph:  source → gain(app volume) → MediaStreamDestination → LocalAudioTrack (published)
 *         source → gain(app volume) → monitorGain(my soundboard volume) → speakers (I hear it too)
 *
 * Delay (measured, docs/worklog 2026-12-24-tally-delay): publishing a track takes a negotiation on my side and then one
 * on every listener's, so a sound started right after publishing loses its beginning for them. Therefore:
 *   - `setReady(true)` publishes ahead (a soundboard is open and I may play; not in big calls). The track then carries
 *     silence, which Opus makes tiny packets of. Two ways of sending less were measured and are worse, do not bring
 *     them back: pausing the sender (replaceTrack(null), or encodings `active: false`) stops the RTP clock, so listeners
 *     read every resume as network delay and their jitter buffer grew past 1.5 s in a long call; DTX takes a steady
 *     sound for background noise and punches holes in it.
 *   - a track that was only just published holds the sound back until a listener has it (or a short limit).
 *   - I hear my own sound at once; only the copy for others waits.
 *   - decoded sounds are kept (soundCache.ts).
 */
import { LocalAudioTrack, RoomEvent, Track, type LocalTrackPublication, type Room } from 'livekit-client';
import { registerOutputAudioContext, unregisterOutputAudioContext } from '../../utils/audioOutput';
import {
    MINIAPP_SOUND_TRACK_NAME, SOUND_LISTENER_SETTLE_MS, SOUND_LISTENER_WAIT_MS,
    SOUND_TRACK_IDLE_MS, SOUND_UNREADY_GRACE_MS, StartLimiter,
} from './policy';
import { DecodedSounds, type SoundSource } from './soundCache';

export interface SoundPublisherDeps {
    createContext?: () => AudioContext;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (h: unknown) => void;
}

/** One sound being played: my copy, and the copy for the others (which may start a moment later). */
interface Playing { mine: AudioBufferSourceNode | null; theirs: AudioBufferSourceNode | null; theirsDue: boolean; nodes: AudioNode[] }

type Timer = 'idle' | 'unready' | 'window' | 'listeners';

export class MiniappSoundPublisher {
    private ctx: AudioContext | null = null;
    private dest: MediaStreamAudioDestinationNode | null = null;
    private sendGain: GainNode | null = null;
    private monitorGain: GainNode | null = null;
    /** How loud the playing app is for me alone (its own volume in the call); the others' copy is not touched. */
    private monitorScale = 1;
    private track: LocalAudioTrack | null = null;
    private publishing: Promise<void> | null = null;
    private unpublishing: Promise<void> | null = null;
    /** Resolves when somebody can hear the track published last (or the wait is over). */
    private heard: Promise<void> = Promise.resolve();
    private onHeard: (() => void) | null = null;
    /** Ends the wait of the press that is waiting for the window. */
    private wake: (() => void) | null = null;
    private current: Playing | null = null;
    private readonly timers = new Map<Timer, unknown>();
    /** Every press and every stop takes a number; only the newest may start. */
    private turn = 0;
    private ready = false;
    private disposed = false;
    private sounds: DecodedSounds | null = null;
    private readonly limiter: StartLimiter;
    private readonly offRoom: Array<() => void> = [];

    private readonly room: Room;
    private readonly deps: SoundPublisherDeps;

    constructor(room: Room, deps: SoundPublisherDeps = {}) {
        this.room = room;
        this.deps = deps;
        this.limiter = new StartLimiter(undefined, deps.now);
        const listen = (ev: RoomEvent, fn: (pub: LocalTrackPublication) => void) => {
            room.on?.(ev, fn);
            this.offRoom.push(() => { room.off?.(ev, fn); });
        };
        listen(RoomEvent.LocalTrackSubscribed, pub => {
            if (pub?.track === this.track && this.onHeard) this.after('listeners', SOUND_LISTENER_SETTLE_MS, this.onHeard);
        });
    }

    setMonitorScale(scale: number): void {
        this.monitorScale = scale;
        if (this.monitorGain) this.monitorGain.gain.value = scale;
    }

    /** Told when a sound starts and ends: the call shows whose it is. */
    onPlaying: ((playing: boolean) => void) | null = null;

    /** True when a sound is playing right now. */
    get playing(): boolean { return this.current !== null; }

    /**
     * Play an opened shelf file (Opus/WebM) into the call. Resolves when the sound has STARTED for the others, or when a
     * newer press or a stop replaced it. A press less than 200 ms after the last start waits for the window to end.
     * False only when the call is already gone.
     */
    async play(sound: SoundSource, volume = 1): Promise<boolean> {
        if (this.disposed) return false;
        const turn = ++this.turn;
        const stale = () => turn !== this.turn || this.disposed;
        const ctx = this.ensureGraph();
        const buffer = await this.sounds!.get(sound);
        if (stale()) return true;
        // The press that was waiting is replaced: end its wait, so its call is answered.
        this.wake?.();
        const wait = this.limiter.waitMs();
        if (wait > 0) {
            await new Promise<void>(resolve => {
                this.wake = () => { this.wake = null; this.clear('window'); resolve(); };
                this.after('window', wait, () => this.wake?.());
            });
            if (stale()) return true;
        }
        this.limiter.started();
        if (ctx.state === 'suspended') await ctx.resume().catch(() => undefined);
        if (stale()) return true;

        this.silence();
        this.clear('idle');
        const level = Math.max(0, Math.min(1, volume));
        // `theirsDue`: my copy is not "over" before theirs has even started.
        const playing: Playing = { mine: null, theirs: null, theirsDue: true, nodes: [] };
        this.current = playing;
        this.onPlaying?.(true);
        const start = (to: AudioNode): AudioBufferSourceNode => {
            const src = ctx.createBufferSource();
            const gain = ctx.createGain();
            src.buffer = buffer;
            gain.gain.value = level;
            src.connect(gain);
            gain.connect(to);
            playing.nodes.push(src, gain);
            src.start();
            return src;
        };
        const over = () => {
            if (this.current !== playing || playing.mine || playing.theirs || playing.theirsDue) return;
            this.silence();
            this.afterSound();
        };
        playing.mine = start(this.monitorGain!);
        playing.mine.onended = () => { playing.mine = null; over(); };
        try {
            await this.ensurePublished();
            await this.heard;
        } catch (e) {
            if (this.current === playing) { this.silence(); this.afterSound(); }
            throw e;
        }
        if (stale() || this.current !== playing) return true;
        playing.theirs = start(this.sendGain!);
        playing.theirsDue = false;
        playing.theirs.onended = () => { playing.theirs = null; over(); };
        return true;
    }

    /** Decode these ahead of a press. */
    async prepare(sounds: readonly SoundSource[]): Promise<void> {
        if (this.disposed || !this.ready) return;
        this.ensureGraph();
        await this.sounds!.prepare(sounds, () => this.disposed || !this.ready);
    }

    /**
     * Publish ahead of the first sound (a soundboard is open and I may play), or give that up. Never sends anything
     * audible.
     */
    setReady(ready: boolean): void {
        if (this.disposed) return;
        const was = this.ready;
        this.ready = ready;
        if (ready) {
            this.clear('unready');
            this.clear('idle');
            this.ensureGraph();
            void this.ensurePublished()
                .catch(() => undefined); // the next press tries again and says why
        } else if (was && !this.current) {
            this.after('unready', SOUND_UNREADY_GRACE_MS, () => { if (!this.ready && !this.current) void this.unpublish(); });
        }
    }

    /** Stop the playing sound, and any press still on its way. */
    stop(): void {
        this.turn++;
        this.wake?.();
        if (!this.current) return;
        this.silence();
        this.afterSound();
    }

    /** Leave the call / unmount: stop, unpublish, close the context. */
    async dispose(): Promise<void> {
        if (this.disposed) return;
        this.disposed = true;
        this.turn++;
        this.wake?.();
        this.silence();
        for (const name of [...this.timers.keys()]) this.clear(name);
        this.onHeard?.();
        for (const off of this.offRoom.splice(0)) off();
        await this.unpublish();
        this.sounds?.clear();
        if (this.ctx) {
            unregisterOutputAudioContext(this.ctx);
            await this.ctx.close().catch(() => undefined);
        }
        this.ctx = null;
    }

    private silence(): void {
        const cur = this.current;
        this.current = null;
        if (!cur) return;
        this.onPlaying?.(false);
        for (const src of [cur.mine, cur.theirs]) {
            if (!src) continue;
            try { src.onended = null; src.stop(); } catch { /* already stopped */ }
        }
        for (const n of cur.nodes) { try { n.disconnect(); } catch { /* gone */ } }
    }

    private afterSound(): void {
        if (this.disposed) return;
        if (!this.ready) this.after('idle', SOUND_TRACK_IDLE_MS, () => { if (!this.current && !this.ready) void this.unpublish(); });
    }

    private ensureGraph(): AudioContext {
        if (this.ctx) {
            // A track the server took away (server mute) was stopped with it: the next one needs a new destination.
            if (this.dest!.stream.getAudioTracks()[0]?.readyState === 'ended') this.newDestination(this.ctx);
            return this.ctx;
        }
        const ctx = this.deps.createContext ? this.deps.createContext() : new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
        this.ctx = ctx;
        registerOutputAudioContext(ctx);
        this.sendGain = ctx.createGain();
        this.monitorGain = ctx.createGain();
        this.monitorGain.gain.value = this.monitorScale;
        this.monitorGain.connect(ctx.destination);
        this.newDestination(ctx);
        this.sounds = new DecodedSounds(data => ctx.decodeAudioData(data));
        return ctx;
    }

    private newDestination(ctx: AudioContext): void {
        this.sendGain!.disconnect();
        this.dest = ctx.createMediaStreamDestination();
        this.dest.channelCount = 1;
        this.sendGain!.connect(this.dest);
        // A source that always plays, silently. With nothing playing the graph does not feed the track steadily, and
        // listeners then lost the first tenth of a second of the next sound.
        const keepAlive = ctx.createConstantSource();
        keepAlive.offset.value = 0;
        keepAlive.connect(this.dest);
        keepAlive.start();
    }

    /** My track is in the room. The server takes it out by itself when I may no longer publish. */
    private isPublished(): boolean {
        if (!this.track) return false;
        const pubs = this.room.localParticipant.trackPublications;
        return pubs ? [...pubs.values()].some(p => p.track === this.track) : true;
    }

    private ensurePublished(): Promise<void> {
        if (this.publishing) return this.publishing;
        if (this.isPublished()) return Promise.resolve();
        this.publishing = (async () => {
            await this.unpublishing;
            if (this.disposed) return;
            this.ensureGraph();
            const track = new LocalAudioTrack(this.dest!.stream.getAudioTracks()[0], undefined, false);
            this.track = track;
            const others = this.room.remoteParticipants.size > 0;
            this.heard = !others ? Promise.resolve() : new Promise<void>(resolve => {
                this.onHeard = () => { this.onHeard = null; this.clear('listeners'); resolve(); };
            });
            try {
                await this.room.localParticipant.publishTrack(track, {
                    name: MINIAPP_SOUND_TRACK_NAME,
                    source: Track.Source.Unknown,
                    // Sound effects are not speech: no DTX (see above), no RED needed for short clips.
                    dtx: false,
                    red: false,
                    audioPreset: { maxBitrate: 64_000 },
                    stopMicTrackOnMute: false,
                });
            } catch (e) {
                this.track = null;
                this.onHeard?.();
                throw e;
            }
            // (A listener may already have answered: then only the short margin is left.)
            if (this.onHeard && !this.timers.has('listeners')) this.after('listeners', SOUND_LISTENER_WAIT_MS, this.onHeard);
        })().finally(() => { this.publishing = null; });
        return this.publishing;
    }

    private unpublish(): Promise<void> {
        const run = (async () => {
            if (this.publishing) await this.publishing.catch(() => undefined);
            const track = this.track;
            this.track = null;
            this.onHeard?.();
            // stopOnUnpublish=false: the MediaStreamTrack belongs to our destination node; a new publish reuses it.
            if (track) await this.room.localParticipant.unpublishTrack(track, false).catch(() => undefined);
        })();
        this.unpublishing = run;
        return run;
    }

    private after(name: Timer, ms: number, fn: () => void): void {
        this.clear(name);
        const set = this.deps.setTimer ?? ((f: () => void, t: number) => setTimeout(f, t));
        this.timers.set(name, set(() => { this.timers.delete(name); fn(); }, ms));
    }

    private clear(name: Timer): void {
        const h = this.timers.get(name);
        if (h === undefined) return;
        this.timers.delete(name);
        const clear = this.deps.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
        clear(h);
    }
}
