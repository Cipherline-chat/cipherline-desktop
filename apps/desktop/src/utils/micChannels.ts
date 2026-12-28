/**
 * What a two-channel microphone really carries. Many devices report "stereo" while only one side has sound (a mono
 * capsule wired to one side is heard in one ear only), so a two-channel mic on a mono call goes through a router here:
 *   - one side silent (or only hissing) → the live side is sent as mono, heard in both ears;
 *   - both sides live → mixed to mono.
 * It is decided ONCE, on the first real sound of a call, and then kept until the call ends or the microphone changes:
 * switching with the sound put an audible pop in one ear every time the person started talking.
 * A stereo call (Ultra) is never routed: left stays left and right stays right.
 */
import secureLocalStore from './secureLocalStore';

export type MicChannelMode = 'auto' | 'stereo' | 'mono';
export type MicLayout = 'left' | 'right' | 'same' | 'stereo';

/** Nothing is judged until one side is at least this loud (-50 dBFS): an idle mic's hiss says nothing. */
const SOUND_RMS = 0.003;
/** A side under this (-60 dBFS) is only hiss, however quiet the other side is. */
const HISS_RMS = 0.001;
/** One side this much quieter than the other (30 dB) is a dead side. */
const DEAD_RATIO = 0.0316;
/** The two sides differ by at least this share of the louder one: true stereo. */
const STEREO_DIFF = 0.25;
/** Windows with real sound that make up the one decision (about a second of talking). */
export const DECIDE_WINDOWS = 8;
const POLL_MS = 100;

/** The layout most windows agree on; a tie is read as two live sides. */
export function decideLayout(seen: readonly MicLayout[]): MicLayout {
    const count = (l: MicLayout) => seen.filter((x) => x === l).length;
    const half = seen.length / 2;
    if (count('left') > half) return 'left';
    if (count('right') > half) return 'right';
    return count('stereo') >= half ? 'stereo' : 'same';
}

/** Classify one window of samples; null while there is nothing to judge. */
export function classifyChannels(left: Float32Array, right: Float32Array): MicLayout | null {
    let l = 0, r = 0, d = 0;
    for (let i = 0; i < left.length; i++) {
        l += left[i] * left[i];
        r += right[i] * right[i];
        d += (left[i] - right[i]) * (left[i] - right[i]);
    }
    const rl = Math.sqrt(l / left.length), rr = Math.sqrt(r / right.length), rd = Math.sqrt(d / left.length);
    const loud = Math.max(rl, rr);
    if (loud < SOUND_RMS) return null;
    const floor = Math.max(loud * DEAD_RATIO, HISS_RMS);
    if (rl < floor) return 'right';
    if (rr < floor) return 'left';
    return rd > loud * STEREO_DIFF ? 'stereo' : 'same';
}

// ── What each microphone turned out to be (this device only; used to decide Auto at the next join) ──
// v2: the first version could record a hissing one-sided mic as stereo, so its answers are not read any more.
const STORE_KEY = 'cipherline_mic_layout_v2';

function readStore(): Record<string, MicLayout> {
    try {
        const v = JSON.parse(secureLocalStore.getItem(STORE_KEY) ?? '{}');
        return v && typeof v === 'object' ? v : {};
    } catch { return {}; }
}

export function rememberedMicLayout(deviceId: string): MicLayout | null {
    return readStore()[deviceId || 'default'] ?? null;
}

export function rememberMicLayout(deviceId: string, layout: MicLayout): void {
    const all = readStore();
    if (all[deviceId || 'default'] === layout) return;
    all[deviceId || 'default'] = layout;
    try { secureLocalStore.setItem(STORE_KEY, JSON.stringify(all)); } catch { /* a hint only */ }
}

/** The running call: the saved device choice it was opened with, and the one decision made for its current mic. */
let micKey = '';
let decided: { device: string; layout: MicLayout } | null = null;
let remembered = false;

/** A new call: forget the last call's decision. `deviceId` is the saved device choice the call is opened with. */
export function beginMicCall(deviceId: string): void {
    micKey = deviceId;
    decided = null;
    remembered = false;
}

/** Which physical microphone a track is. "default" keeps its id when the system default moves, hence the rest. */
export function micDeviceKey(track: MediaStreamTrack): string {
    const s = track.getSettings?.() ?? {};
    return `${s.deviceId ?? ''}|${s.groupId ?? ''}|${track.label ?? ''}`;
}

/** Left and right input gains of the mono mix for this layout. */
export function gainsFor(layout: MicLayout): { l: number; r: number } {
    if (layout === 'left') return { l: 1, r: 0 };
    if (layout === 'right') return { l: 0, r: 1 };
    return { l: 0.5, r: 0.5 };
}

export interface ChannelRouter {
    /** One channel. */
    output: AudioNode;
    stop(): void;
}

export function createChannelRouter(ctx: AudioContext, source: AudioNode, device: string): ChannelRouter {
    const split = ctx.createChannelSplitter(2);
    source.connect(split);
    const left = ctx.createGain(), right = ctx.createGain();
    split.connect(left, 0); split.connect(right, 1);
    const sum = ctx.createGain();
    sum.channelCount = 1;
    sum.channelCountMode = 'explicit';
    left.connect(sum); right.connect(sum);

    const known = decided?.device === device ? decided.layout : null;
    const start = gainsFor(known ?? 'same');
    left.gain.value = start.l; right.gain.value = start.r;

    const meters: AnalyserNode[] = [];
    let timer: ReturnType<typeof setInterval> | undefined;
    const stopListening = () => {
        if (timer !== undefined) clearInterval(timer);
        timer = undefined;
        for (const m of meters) {
            try { m.disconnect(); } catch { /* already disconnected */ }
        }
    };
    if (!known) {
        for (const ch of [0, 1]) {
            const a = ctx.createAnalyser();
            a.fftSize = 2048;
            split.connect(a, ch);
            meters.push(a);
        }
        const l = new Float32Array(2048), r = new Float32Array(2048);
        const seen: MicLayout[] = [];
        timer = setInterval(() => {
            meters[0].getFloatTimeDomainData(l);
            meters[1].getFloatTimeDomainData(r);
            const now = classifyChannels(l, r);
            if (!now) return;
            seen.push(now);
            if (seen.length < DECIDE_WINDOWS) return;
            const layout = decideLayout(seen);
            decided = { device, layout };
            // Only the mic the call was joined with is what the saved choice stands for.
            if (!remembered) { remembered = true; rememberMicLayout(micKey, layout); }
            // A short ramp, not a jump: the one change of the call must not click.
            const g = gainsFor(layout);
            left.gain.setTargetAtTime(g.l, ctx.currentTime, 0.03);
            right.gain.setTargetAtTime(g.r, ctx.currentTime, 0.03);
            stopListening();
        }, POLL_MS);
    }

    return {
        output: sum,
        stop() {
            stopListening();
            for (const n of [split, left, right, sum]) {
                try { n.disconnect(); } catch { /* already disconnected */ }
            }
        },
    };
}

/** True when a capture track says it has more than one channel. */
export function isMultiChannel(track: MediaStreamTrack | undefined | null): boolean {
    const n = track?.getSettings?.().channelCount;
    return typeof n === 'number' && n > 1;
}

/**
 * LiveKit TrackProcessor for the channels alone: used on a two-channel mic when no voice effect is on, and on every
 * stereo call (the voice chain is mono). On a stereo call the mic goes through untouched.
 */
export class MicChannelProcessor {
    readonly name = 'cipherline-mic-channels';
    processedTrack?: MediaStreamTrack;
    private source?: MediaStreamAudioSourceNode;
    private router?: ChannelRouter;
    private destination?: MediaStreamAudioDestinationNode;
    readonly stereo: boolean;

    constructor(stereo: boolean) {
        this.stereo = stereo;
    }

    async init(opts: { track: MediaStreamTrack; audioContext?: AudioContext }): Promise<void> {
        const ctx = opts.audioContext;
        if (!ctx) throw new Error('MicChannelProcessor needs an AudioContext');
        if (ctx.state === 'suspended') await ctx.resume().catch(() => { /* retried by the gesture unlock */ });
        this.source = ctx.createMediaStreamSource(new MediaStream([opts.track]));
        this.destination = ctx.createMediaStreamDestination();
        this.destination.channelCount = this.stereo ? 2 : 1;
        if (this.stereo) {
            // Straight through: two channels stay as they are, and a one-channel mic is played on both sides.
            this.source.connect(this.destination);
        } else {
            this.router = createChannelRouter(ctx, this.source, micDeviceKey(opts.track));
            this.router.output.connect(this.destination);
        }
        this.processedTrack = this.destination.stream.getAudioTracks()[0];
    }

    async restart(opts: { track: MediaStreamTrack; audioContext?: AudioContext }): Promise<void> {
        const ctx = (opts.audioContext ?? this.source?.context) as AudioContext | undefined;
        await this.destroy();
        await this.init({ track: opts.track, audioContext: ctx });
    }

    async destroy(): Promise<void> {
        this.router?.stop();
        this.router = undefined;
        try { this.source?.disconnect(); } catch { /* already disconnected */ }
        this.source = undefined;
        this.processedTrack?.stop();
        this.processedTrack = undefined;
        this.destination = undefined;
    }
}
