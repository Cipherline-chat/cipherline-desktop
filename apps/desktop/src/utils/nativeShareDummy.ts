/**
 * Renderer side of the native share encoder (SPIKE, off by default).
 * The "screen share" is published as a tiny animated canvas track that exists
 * only to give Chromium's RTP sender (and the SFU, and LiveKit's cryptor) a
 * stream to carry; the E2EE worker swaps each dummy frame's bytes for the
 * native encoder's access unit (utils/nativeShareWorker.ts).
 */
import { VideoPreset } from 'livekit-client';
import { BitrateController, type PathSignals } from './nativeShareInject';
import { markStandInTrack } from './nativeShareStandIn';

export interface DummyShare { track: MediaStreamTrack; stop(): void }

/** A small canvas whose pixels change every frame (a static canvas would make Chromium send almost nothing). */
export function createDummyShareTrack(fps: number, width = 128, height = 72): DummyShare {
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    let n = 0;
    const draw = () => {
        n++;
        ctx.fillStyle = `rgb(${(n * 7) % 256},${(n * 3) % 256},${(n * 11) % 256})`;
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = '#fff'; ctx.fillRect((n * 5) % width, (n * 3) % height, 16, 16);
    };
    draw();
    const stream = canvas.captureStream(fps);
    const timer = setInterval(draw, Math.max(1, Math.floor(1000 / fps) - 1));
    const track = markStandInTrack(stream.getVideoTracks()[0]);
    return { track, stop: () => { clearInterval(timer); track.stop(); } };
}

/**
 * The 1:1 variant: a MediaStreamTrackGenerator the NATIVE encoder drives. The worker posts `cl:native-au` for every access unit it
 * receives; `pushTick` writes exactly one tiny VideoFrame per call, so Chromium's encoder emits exactly one dummy frame per AU and the
 * injector's queue never overflows (no gaps, no forced IDRs from cadence mismatch). Frame content is a reused buffer with one pixel
 * changed per frame (identical frames invite encoder frame-skipping).
 */
export interface GeneratorShare { track: MediaStreamTrack; pushTick(): void; stop(): void; written(): number }
export function createGeneratorShareTrack(fps: number, width = 128, height = 72): GeneratorShare {
    const Gen = (globalThis as unknown as { MediaStreamTrackGenerator?: new (init: { kind: 'video' }) => MediaStreamTrack & { writable: WritableStream<VideoFrame> } }).MediaStreamTrackGenerator;
    if (!Gen) throw new Error('MediaStreamTrackGenerator unavailable');
    const gen = markStandInTrack(new Gen({ kind: 'video' }));
    const writer = gen.writable.getWriter();
    const buf = new Uint8Array(width * height * 4).fill(96);
    let n = 0, inflight = 0;
    return {
        track: gen,
        written: () => n,
        pushTick() {
            if (inflight > 8) return; // writer backed up: the encoder is the bottleneck; AU queue guard handles the rest
            buf[(n * 4) % buf.length] = (n * 7) & 255;
            const f = new VideoFrame(buf, { format: 'RGBA', codedWidth: width, codedHeight: height, timestamp: Math.round((n * 1e6) / fps) });
            n++; inflight++;
            writer.write(f).catch(() => { /* track stopped */ }).finally(() => { inflight--; f.close(); });
        },
        stop() { try { void writer.close(); } catch { /* closed */ } gen.stop(); },
    };
}

/**
 * The stand-in's maxFramerate. It only paces Chromium's encoder of the tiny dummy (the picture's real rate is the native encoder's), but
 * Chromium drops a stand-in frame that comes sooner than 1/maxFramerate after the previous one, so it must leave room for the worker's
 * catch-up ticks after a hitch (nativeShareWorker.ts TICK_MIN_GAP_MS = 5 ms, i.e. up to 200 a second). Measured 2026-12-16 (Chromium 131,
 * frames 3-5 ms apart): 120 lost a third to a half of them, 240 none.
 */
export const STANDIN_MAX_FPS = 240;
export function standInMaxFps(fps: number): number { return Math.max(STANDIN_MAX_FPS, Math.max(fps, 30) + 30); }

/**
 * LiveKit publish options for the dummy: H.264, ONE layer, frame rate over resolution. The encoding goes in `screenShareEncoding` as well:
 * the stand-in is published with source ScreenShare, and for that source LiveKit reads ONLY `screenShareEncoding` (computeVideoEncodings),
 * so with `videoEncoding` alone it picked its own screen-share preset for a 128x72 track (15 fps, 2.5 Mbps) and a one-layer native share
 * (720p, or the lighter copy turned off) carried at most 15 of its pictures a second (measured, scripts/call-test/native-sim, 2026-12-16).
 */
export function dummyPublishOptions(fps: number, maxBitrate = 400_000) {
    const encoding = { maxBitrate: Math.max(400_000, maxBitrate), maxFramerate: standInMaxFps(fps), priority: 'high' as RTCPriorityType };
    return {
        videoCodec: 'h264' as const,
        simulcast: false,
        backupCodec: false as const,
        degradationPreference: 'maintain-framerate' as const,
        videoEncoding: encoding,
        screenShareEncoding: encoding,
    };
}

/**
 * LiveKit publish options for the dummy WITH the lighter copy: a 2-layer simulcast (rids q = low, h = full), exactly how the Chromium share
 * publishes it (screenShare.buildScreenSharePublishOptions), so the SFU, the viewers' layer picking (remoteVideoQuality) and the gate
 * (shareLowLayer.ts) see no difference. `low` is the lighter copy's real ceiling (what the helper's second session is told), because
 * LiveKit advertises each layer's maxBitrate to the SFU for its allocation. The dummy track must be >= 480 px on its long side or LiveKit
 * collapses the simulcast to one layer (computeVideoEncodings) - see DUMMY_SIMULCAST_W/H.
 */
export const DUMMY_SIMULCAST_W = 480;
export const DUMMY_SIMULCAST_H = 270;
export function dummySimulcastPublishOptions(fps: number, full: { maxBitrate: number }, low: { maxBitrate: number; maxFramerate: number }) {
    return {
        videoCodec: 'h264' as const,
        simulcast: true,
        backupCodec: false as const,
        degradationPreference: 'maintain-framerate' as const,
        screenShareEncoding: { maxBitrate: full.maxBitrate, maxFramerate: standInMaxFps(fps), priority: 'high' as RTCPriorityType },
        screenShareSimulcastLayers: [new VideoPreset(1280, 720, low.maxBitrate, low.maxFramerate, 'high')],
    };
}

interface WorkerLike { postMessage(msg: unknown, transfer?: Transferable[]): void }

/** Forward the main-process port (handed over by the preload as window message `cl:native-share-port`) to the E2EE worker. */
export function bridgeNativePort(worker: WorkerLike, trackId: string, target: Window = window, tick = false, refresh = false, layers: 1 | 2 = 1, fps = 0): () => void {
    const onMsg = (ev: MessageEvent) => {
        if (ev.source !== target || ev.data?.kind !== 'cl:native-share-port' || !ev.ports?.length) return;
        worker.postMessage({ kind: 'cl:native-share', data: { trackId, port: ev.ports[0], tick, refresh, ...(fps > 0 ? { fps } : {}), ...(layers === 2 ? { layers } : {}) } }, [ev.ports[0]]);
        target.removeEventListener('message', onMsg);
    };
    target.addEventListener('message', onMsg);
    return () => target.removeEventListener('message', onMsg);
}

/** A bandwidth estimate alone, or with what the path says (loss, RTT) so the controller may probe above the estimate. */
export type SenderReading = number | (PathSignals & { estimateBps: number });

/**
 * Drive the native encoder's target from the sender's bandwidth estimate. `ceilingBps` (the share's real target) lets the controller
 * lead the estimate while the path is clean (BitrateController); without it, or without signals, it only follows. Returns the stop function.
 */
export function startNativeBitrateLoop(
    readEstimateBps: () => Promise<SenderReading | null>,
    worker: WorkerLike,
    trackId: string,
    intervalMs = 1000,
    ceilingBps: number | null = null,
    startBps: number | null = null,
    /** An extra ceiling from the fps-hold governor (nativeShareAdapt.ts): null = none. */
    capBps: () => number | null = () => null,
    /** Every target sent to the encoder (the governor steps down from the rate in effect). */
    onTarget: (bps: number) => void = () => {},
): () => void {
    const ctl = new BitrateController(() => Date.now(), undefined, ceilingBps, startBps);
    let lastSent = 0;
    const t = setInterval(async () => {
        try {
            const r = await readEstimateBps();
            let bps = r === null ? null : typeof r === 'number' ? ctl.update(r) : ctl.update(r.estimateBps, { lossPct: r.lossPct, rttMs: r.rttMs });
            const cap = capBps();
            // The controller only answers when ITS target moved; a governor step must reach the encoder even when it did not.
            if (bps === null && cap !== null && lastSent > cap) bps = cap;
            if (bps === null && cap === null && lastSent > 0 && ctl.current() > lastSent) bps = ctl.current();
            if (bps !== null && cap !== null) bps = Math.min(bps, cap);
            if (bps !== null && bps !== lastSent) { lastSent = bps; onTarget(bps); worker.postMessage({ kind: 'cl:native-bitrate', data: { trackId, bps } }); }
        } catch { /* stats unavailable: keep the current target */ }
    }, intervalMs);
    return () => clearInterval(t);
}

/** availableOutgoingBitrate of the selected candidate pair (falls back to the sum of outbound-rtp targetBitrate). */
export async function readSenderEstimateBps(pc: RTCPeerConnection): Promise<number | null> {
    return (await readSenderReading(pc))?.estimateBps ?? null;
}

/** The estimate plus the path signals: the receiver's reported loss (worst video layer) and the round-trip time. */
export async function readSenderReading(pc: RTCPeerConnection): Promise<(PathSignals & { estimateBps: number }) | null> {
    const stats = await pc.getStats();
    let avail: number | null = null, target = 0, loss: number | null = null, rtt: number | null = null;
    stats.forEach((r: Record<string, unknown>) => {
        if (r.type === 'candidate-pair' && (r.nominated || r.state === 'succeeded')) {
            if (typeof r.availableOutgoingBitrate === 'number') avail = r.availableOutgoingBitrate as number;
            if (typeof r.currentRoundTripTime === 'number' && r.currentRoundTripTime > 0) rtt = (r.currentRoundTripTime as number) * 1000;
        }
        if (r.type === 'outbound-rtp' && r.kind === 'video' && typeof r.targetBitrate === 'number') target += r.targetBitrate as number;
        if (r.type === 'remote-inbound-rtp' && r.kind === 'video' && typeof r.fractionLost === 'number') loss = Math.max(loss ?? 0, (r.fractionLost as number) * 100);
    });
    const estimateBps = avail ?? (target > 0 ? target : null);
    return estimateBps === null ? null : { estimateBps, lossPct: loss, rttMs: rtt };
}
