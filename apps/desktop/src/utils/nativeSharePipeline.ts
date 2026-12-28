/**
 * The native (Linux hardware) screen share, from the renderer's side: one object that owns the whole thing for the life of a share.
 *
 *   portal ScreenCast -> PipeWire -> NVENC (helper, main-spawned) -> access units -> MessagePort -> E2EE worker
 *        -> replace the dummy track's encoded frame BEFORE LiveKit's cryptor (E2EE intact; see nativeShareWorker.ts)
 *
 * Shaped like HdrSharePipeline on purpose: SidebarConference already knows how to run a share whose track is a generated one (no
 * getDisplayMedia handshake, own size source, no Chromium-side retuning), so a native share reuses those branches instead of adding
 * parallel ones.
 *
 * Failure is always explicit: `startNativeSharePipeline` returns { ok: false, reason } for anything that goes wrong before publishing,
 * and `onSourceEnded` fires once if it goes wrong after (helper crash, compositor stopped the source, encoder error, injection watchdog).
 * The caller falls back to the Chromium path on either. Nothing here publishes a frame that did not come from the helper.
 */
import { getPlanMedia } from './planMedia';
import { parseLadderEvent, ladderLogFields, type LadderReport } from './nativeShareLadder';
import { FpsHoldGovernor } from './nativeShareAdapt';
import type { HdrSharePipeline, HdrStartInfo } from './hdrSharePipeline';
import { createGeneratorShareTrack, bridgeNativePort, dummyPublishOptions, dummySimulcastPublishOptions, DUMMY_SIMULCAST_W, DUMMY_SIMULCAST_H, startNativeBitrateLoop, readSenderReading, standInMaxFps } from './nativeShareDummy';
import { shareLowEncoding } from './screenShare';
import { NATIVE_STATUS_KIND, NATIVE_AU_KIND } from './nativeShareWorker';
import { logCallEvent } from './callEventLog';
import { nativePreviewHub, NATIVE_PREVIEW_FRAME_KIND, PREVIEW_W, PREVIEW_FPS } from './nativeSharePreview';
import type { NativeShareApi, NativeBackendName } from './nativeShareApi';
export type { NativeShareApi, NativeBackendInfo, NativeBackendName } from './nativeShareApi';


/** What the preload exposes as window.nativeShare (electron/preload.ts); every call is validated in main. */

export interface NativeShareParams {
    backend: NativeBackendName;
    /** MAX encode size; the helper encodes at the source size, scaled down into this box when larger. */
    maxWidth: number; maxHeight: number;
    fps: number; bitrateBps: number;
    /** Where the encoder is OPENED and the controller starts (the same number the connection's start-bitrate hint uses); default: the controller's own start (half the ceiling). */
    startBps?: number;
    source: 'monitor' | 'window' | 'any';
    restoreToken?: string | null;
    /** The consent grant minted for the user's pick (captureGrant.ts): lets main bind THIS native session so its audio can start. Absent = no audio. */
    grant?: { sourceId: string; token: string } | null;
}

interface WorkerLike {
    postMessage(msg: unknown, transfer?: Transferable[]): void;
    addEventListener(type: 'message', cb: (e: MessageEvent) => void): void;
    removeEventListener(type: 'message', cb: (e: MessageEvent) => void): void;
}

export interface NativeShareDeps {
    api: NativeShareApi;
    worker: WorkerLike;
    params: NativeShareParams;
    /** A new portal grant to remember (so the next share skips the chooser). */
    onRestoreToken?: (token: string) => void;
    /** The host's fallback ladder moved and the sender should be told (notice = a code for `ladderNoticeText`). */
    onLadderNotice?: (notice: string) => void;
    /** PLI/FIR -> intra-refresh instead of a full IDR (needs the encoder's support; off unless the caller asks). */
    intraRefresh?: boolean;
    /**
     * Publish the share with the lighter copy (a 720p simulcast low layer) available. The CALLER decides (setting on, hardware encoder - always true
     * here - and screenShare.shareHasLowerLayer for the size); WHEN the copy actually runs is the shared gate (shareLowLayer.ts) through
     * `setLowLayer`. Needs the E2EE worker like everything else here: both layers are injected in front of the call's cryptor.
     */
    lowerLayer?: boolean;
    /** The portal chooser waits on a person: the first-format wait is long, other failures return at once. */
    startTimeoutMs?: number;
    target?: Window;
}

/** What the portal's Start said about the stream (the helper's `portal` event, re-validated here). */
export interface PortalStreamInfo {
    /** The stream's compositor rectangle (logical px) when the portal gave a position AND a size for a monitor stream; null otherwise. */
    rect: { x: number; y: number; width: number; height: number } | null;
    /** The capture was re-opened from our restore token with no chooser: a token was offered and Start answered faster than a person can. */
    restoredSilently: boolean;
    /** The grant token this capture ended up with (what the next share will offer). */
    restoreToken: string | null;
    /** The token this capture was started WITH (null when the chooser was asked for). */
    offeredToken: string | null;
}
/**
 * Should a native START that failed with `reason` switch native off for the rest of the session? Only a real encoder/helper failure should:
 * the person closing the chooser, the chooser outliving its timeout, or a stall verdict while still starting say nothing about the hardware,
 * and the next share (a fresh chooser) deserves a fresh try.
 */
export function startFailureLatchesNative(reason: string): boolean {
    return !(reason === 'portal_denied' || reason === 'start_timeout' || reason === 'injection_watchdog');
}
/** A person cannot read a chooser and click in under this; a restored grant answers in tens of ms. */
export const SILENT_RESTORE_MAX_MS = 1500;
const coord = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= -100000 && v <= 100000 ? v : null);
const dimension = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 65536 ? v : null);
/** The portal event -> PortalStreamInfo. Anything that is not exactly a monitor stream with a well-formed position and size gives no rect. */
export function readPortalStream(raw: Record<string, unknown> | null, offered: string | null | undefined): PortalStreamInfo | null {
    if (!raw) return null;
    const pos = raw.position && typeof raw.position === 'object' ? raw.position as Record<string, unknown> : null;
    const x = coord(pos?.x), y = coord(pos?.y), w = dimension(raw.width), h = dimension(raw.height);
    const monitor = raw.sourceType === 1;
    const startMs = typeof raw.startMs === 'number' && Number.isFinite(raw.startMs) ? raw.startMs : 0;
    return {
        rect: monitor && x !== null && y !== null && w !== null && h !== null ? { x, y, width: w, height: h } : null,
        restoredSilently: !!offered && startMs > 0 && startMs < SILENT_RESTORE_MAX_MS,
        restoreToken: typeof raw.restoreToken === 'string' && raw.restoreToken ? raw.restoreToken : null,
        offeredToken: offered || null,
    };
}

export interface NativeSharePipeline extends HdrSharePipeline {
    /** What the portal said about the stream (position, silent restore); null until it has said anything. */
    portalStream(): PortalStreamInfo | null;
    readonly publishOptions: ReturnType<typeof dummyPublishOptions>;
    readonly encoder: string;
    readonly gpu: string;
    /** Published as a 2-layer simulcast (the lighter copy is available; it runs only while the gate says so). */
    readonly lowerLayer: boolean;
    /** Ask the helper to start (or stop) the lighter copy's encoder session. No-op on a single-layer share or after the copy failed. */
    setLowLayer(on: boolean): void;
    /** What the sender's own stats cannot say about the copy (they describe the tiny dummy track): for the shared gate. */
    /** The host's latest ladder report (rung in use, every attempt and why it failed); null until the host sent one (older host, Linux helper). */
    ladder(): LadderReport | null;
    lowLayerFacts(): { hardware: boolean; topShort: number; encodeMs: number; blocked: string | null };
    /** Fires once if the copy cannot run (encoder session limit, open or encode error). The share carries on with its full layer. */
    onLowLayerFailed(cb: (code: string) => void): () => void;
    /**
     * Fires (at most once per pipeline) when the stand-in track's Chromium encoder emits a fraction of the frames it is fed while the native
     * encoder is fine and the sender's full layer is active: nothing can be sent in that state (every access unit waits for a stand-in frame).
     */
    onStandInStarved(cb: (d: StandInStarved) => void): () => void;
    /** After LiveKit published the track: lift the sender's frame-rate cap and start steering the helper's bitrate from the sender's estimate. */
    afterPublish(pc: RTCPeerConnection | null): Promise<void>;
    /** Latest encoder stats from the helper (encoded fps, resolution, encoder name) for the HUD / share_fps diagnostics. */
    liveStats(): { encoder: string; width: number; height: number; fps: number; effFps: number; dropped: number; encMsP95: number; kbps: number;
        /** The host's backpressure numbers for the last second (Cipherline Next); undefined from an older host or the Linux helper. */
        flow?: HostFlowStats;
        /** true = direct NVENC opened, false = the Media Foundation encoder ran; undefined = the host did not say (older host, Linux helper). */
        nv?: boolean; backend?: string; nvReason?: string };
}

export interface StandInStarved { pulls: number; aus: number; secs: number }

/** One window of the injector's counters. `senderActive` false = the SFU paused the layer (nobody watching): no pulls is then the right answer. */
export interface StarveWindow { pulls: number; aus: number; secs: number; senderActive: boolean }
/** A window counts as starved when AUs kept arriving (>= 20/s) and the stand-in answered under a quarter of them. */
export function windowStarved(w: StarveWindow): boolean {
    return w.senderActive && w.secs > 0 && w.aus / w.secs >= 20 && w.pulls < w.aus * 0.25;
}
/** Windows (about 2 s each) in a row before the watchdog fires: a 6 s freeze is the shortest one worth a republish. */
export const STARVE_WINDOWS = 3;
/** Windows in a row with NO stand-in frame at all (pulls 0) before the watchdog fires: nothing is reaching the SFU, so 4 s is plenty (owner 12-15: 2 attempts, 0 RTP packets). */
export const ZERO_FLOW_WINDOWS = 4;
/**
 * The low layer's maxBitrate as ADVERTISED on the stand-in. libwebrtc fills a simulcast layer up to its maxBitrate before it gives the next layer
 * anything, so a 2.5 Mbps low layer left the FULL layer (the one the native 90 fps encode rides on) with no bitrate at all whenever the uplink
 * estimate was under ~3 Mbps: it never started (call test 2026-12-15, estimate 300 kbps: full layer absent for 25 s; 150 kbps: starts after
 * ~4.5 s; 600 kbps: ~11 s; 1.2 Mbps: ~21 s). The stand-in only carries the native access units, so its own encoder output is irrelevant; the
 * real low-layer rate is set by the helper session, not by this number. Zero-flow window count 2 -> 4 (about 8 s) because the full layer can
 * legitimately take ~5-7 s to come up at a 300-500 kbps estimate.
 */
export const STANDIN_LOW_ADVERTISED_BPS = 150_000;
/** The limits on the stand-in's sender (kbps, frames a second) for the call log; null without encodings. */
export function standInLimits(encs: readonly { rid?: string; maxBitrate?: number; maxFramerate?: number }[] | undefined): Record<string, number> | null {
    if (!encs?.length) return null;
    const low = encs.length > 1 ? encs.find((e) => e.rid === 'q') ?? encs[0] : undefined;
    const full = encs.find((e) => e !== low)!;
    const kbps = (e: { maxBitrate?: number }) => Math.round((e.maxBitrate ?? 0) / 1000);
    return { full_max_kbps: kbps(full), full_max_fps: full.maxFramerate ?? 0, ...(low ? { low_max_kbps: kbps(low), low_max_fps: low.maxFramerate ?? 0 } : {}) };
}
/** At most this many `native_share_layers` rows a share (the share ceiling governor moves the full layer's limit on a congested link). */
const STANDIN_LIMIT_LOGS = 6;
/**
 * Once the stand-in has carried real pictures (LIVE_FLOWED_AUS of them), a starved stand-in is the RENDERER falling behind (a game loading
 * took the GPU and CPU for ~6 s in report cfb24828), not a share that cannot start: switching to the normal share then only restarts the
 * share inside the same starved renderer (that switch sent 0 kbps). So a live share is never switched for a trickle, and for a total stop
 * only after LIVE_ZERO_WINDOWS (~30 s) of nothing; it holds the last picture and carries on when the renderer is back (owner 12-15: the
 * share "stopped and restarted while I was loading a game").
 */
export const LIVE_FLOWED_AUS = 90;
export const LIVE_ZERO_WINDOWS = 15;
/** The watchdog's decision for the windows seen so far (exported for the test): `zeroRun` = consecutive starved windows with 0 pulls. */
export function starveVerdict(starveRun: number, zeroRun: number, live = false): boolean {
    if (live) return zeroRun >= LIVE_ZERO_WINDOWS;
    // a run of only zero windows (starveRun === zeroRun) waits for ZERO_FLOW_WINDOWS; a trickle needs STARVE_WINDOWS
    return (starveRun >= STARVE_WINDOWS && starveRun > zeroRun) || zeroRun >= ZERO_FLOW_WINDOWS;
}
/**
 * With backpressure the host holds pictures back while the stand-in is behind, so a starved stand-in no longer shows as "many AUs, few
 * pulls": the AUs stop too. A window then counts as starved when AUs still came (the host's window resets send a few each second) and NOT
 * ONE was carried.
 */
export function flowWindowStarved(w: StarveWindow): boolean {
    return w.senderActive && w.secs > 0 && w.aus > 0 && w.pulls === 0;
}
export const STARVE_REQUEST_MS = 2000;

export type NativeStartOutcome = { ok: true; pipeline: NativeSharePipeline } | { ok: false; reason: string; detail?: string };

interface FormatEv { event: 'format'; srcW: number; srcH: number; w: number; h: number; encoder: string; gpu: string; nv?: boolean; backend?: string; nvReason?: string; sinceStartMs?: number; encOpenMs?: number; flow?: boolean }
/** The host's frame-level backpressure numbers for the last stats window (Cipherline Next). */
export interface HostFlowStats { on: boolean; maxOut: number; out: number; resets: number; heldFlow: number; heldPeak: number; limiterDrops: number }
interface StatsEv { event: 'stats'; nv?: boolean; backend?: string; encoder: string; w: number; h: number; fps: number; dropped: number; encMsP95: number; kbps: number; effFps: number; low?: boolean; lowFps?: number; lowKbps?: number; flow?: HostFlowStats }
/** Which encoder actually ran, from the host's `stats` / `format` events (the stats event carries nv + backend, `format` also the reason NVENC did not open). */
export function backendFacts(s: Partial<StatsEv> | null, fm: Partial<FormatEv> | null): { nv?: boolean; backend?: string; nvReason?: string } {
    const nv = typeof s?.nv === 'boolean' ? s.nv : typeof fm?.nv === 'boolean' ? fm.nv : undefined;
    const backend = (s?.backend || fm?.backend || '').slice(0, 64);
    const nvReason = (fm?.nvReason || '').slice(0, 120);
    return { ...(nv !== undefined ? { nv } : {}), ...(backend ? { backend } : {}), ...(nvReason ? { nvReason } : {}) };
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';

export async function startNativeSharePipeline(d: NativeShareDeps): Promise<NativeStartOutcome> {
    const { api, worker, params } = d;
    const target = d.target ?? window;
    let gen: ReturnType<typeof createGeneratorShareTrack>;
    const dual = d.lowerLayer === true;
    try { gen = dual ? createGeneratorShareTrack(params.fps, DUMMY_SIMULCAST_W, DUMMY_SIMULCAST_H) : createGeneratorShareTrack(params.fps); } catch (e) { return { ok: false, reason: 'no_track_generator', detail: String((e as Error).message) }; }
    const trackId = gen.track.id;

    let userStopped = false, ended = false, started = false;
    let endReason = '';
    let fmt: FormatEv | null = null, stats: StatsEv | null = null;
    const endCbs = new Set<(reason: string) => void>();
    let wake: (() => void) | null = null;
    let stopBitrate: (() => void) | null = null;
    let activeTimer: ReturnType<typeof setInterval> | null = null;
    // Stand-in starvation watchdog (see onStandInStarved). The counters come from the worker's stats reply, asked every STARVE_REQUEST_MS.
    const starveCbs = new Set<(d: StandInStarved) => void>();
    let prevInj: { t: number; pulls: number; aus: number } | null = null, starveRun = 0, zeroRun = 0, starveFired = false, senderActive = true, statsReq = 0;
    // Backpressure (host `flow` in its format event): switched on once; `flowed` = the stand-in has carried real pictures (a live share).
    let flowOn = false, flowed = false, stalledLogged = false;
    // What libwebrtc gives each stand-in layer right now (kbps), for the call log: a full layer at 0 is paused, and nothing can be carried.
    let layerKbps: { full: number; low: number } | null = null;
    let flowTotals: HostFlowStats | null = null;
    // "Adapt, don't degrade": the bitrate steps down while the carried frame rate falls short of what the source offers (nativeShareAdapt.ts).
    const governor = new FpsHoldGovernor(Math.max(400_000, params.bitrateBps));
    let targetBps = params.startBps ?? params.bitrateBps;
    let prevCarried: { t: number; replaced: number } | null = null;
    // The lighter copy: wanted = the gate asked for it; failed = the helper could not run it (latched for the share: never retried).
    let lowWanted = false, lowFailed: string | null = null;
    const lowFailCbs = new Set<(code: string) => void>();
    const sendLow = () => {
        const f0 = fmt as FormatEv | null;
        if (!dual || lowFailed || !started || ended || !f0) return;
        if (!lowWanted) { worker.postMessage({ kind: 'cl:native-low', data: { trackId, on: false } }); return; }
        const lo = shareLowEncoding(f0.w, f0.h, params.fps, 'h264');
        const w = Math.max(16, Math.floor(f0.w / lo.scaleResolutionDownBy) & ~1), h = Math.max(16, Math.floor(f0.h / lo.scaleResolutionDownBy) & ~1);
        worker.postMessage({ kind: 'cl:native-low', data: { trackId, on: true, w: Math.min(w, f0.w), h: Math.min(h, f0.h), fps: Math.max(1, Math.round(lo.maxFramerate)), bps: lo.maxBitrate } });
    };

    const end = (reason: string) => {
        if (userStopped || ended) return;
        ended = true; endReason = reason;
        logCallEvent('native_share_ended', { reason, started });
        if (wake) wake();
        for (const cb of [...endCbs]) { try { cb(reason); } catch { /* listener failed: the share is ending anyway */ } }
    };

    const onWorkerMsg = (e: MessageEvent) => {
        const m = e.data as { kind?: unknown; data?: { trackId?: unknown; state?: unknown; w?: unknown; h?: unknown; rgba?: unknown } } | undefined;
        if (!isObj(m) || !isObj(m.data) || m.data.trackId !== trackId) return;
        if (m.kind === NATIVE_PREVIEW_FRAME_KIND) {
            const { w, h, rgba } = m.data;
            if (typeof w === 'number' && typeof h === 'number' && rgba instanceof ArrayBuffer && rgba.byteLength === w * h * 4) nativePreviewHub.push({ w, h, rgba: new Uint8ClampedArray(rgba) });
        } else if (m.kind === NATIVE_AU_KIND) gen.pushTick();                          // 1:1 pacing: one dummy frame per access unit
        else if (m.kind === NATIVE_STATUS_KIND && m.data.state === 'dead') end('injection_watchdog');
        else if (m.kind === NATIVE_STATUS_KIND && m.data.state === 'ok') {
            const st = (m.data as { stats?: Record<string, unknown> }).stats;
            if (isObj(st)) {
                const n = (k: string) => (typeof st[k] === 'number' ? st[k] as number : 0);
                // The call log keeps its 10 s rhythm (every 5th reply); the starvation watchdog reads every reply.
                const fl = (m.data as { flow?: Record<string, unknown> }).flow;
                const fn = (k: string) => (isObj(fl) && typeof fl[k] === 'number' ? fl[k] as number : 0);
                if (statsReq++ % (10_000 / STARVE_REQUEST_MS) === 0) logCallEvent('native_share_inject', { replaced: n('replaced'), dropped: n('dropped'), gaps: n('gaps'), idr_asks: n('idrRequests'), delta_discarded: n('deltaDiscarded'), pli: n('pliSeen'), gap_overflow: n('gapOverflow'), gap_age: n('gapAge'), max_depth: n('maxDepth'), max_wait_ms: n('maxWaitMs'), written: gen.written(), au_in: n('auIn'),
                    ...(flowOn ? { flow: true, acks: fn('acks'), ticks: fn('ticks'), lost_ticks: fn('lostTicks'), queued: fn('queued') } : {}) });
                if (n('replaced') >= LIVE_FLOWED_AUS) flowed = true;
                {
                    const tn = performance.now(), rep = n('replaced');
                    if (!prevCarried) prevCarried = { t: tn, replaced: rep };
                    else if (tn - prevCarried.t >= STARVE_REQUEST_MS * 0.75 && flowed && flowOn && senderActive) {   // the governor only with backpressure (off by default since 0.2.5-110)
                        const carriedFps = (rep - prevCarried.replaced) / ((tn - prevCarried.t) / 1000);
                        prevCarried = { t: tn, replaced: rep };
                        const st0 = stats as StatsEv | null;
                        const capFps = st0 && typeof (st0 as { capFps?: unknown }).capFps === 'number' ? (st0 as { capFps: number }).capFps : null;
                        const step = governor.window({ carriedFps, targetFps: params.fps, captureFps: capFps, currentBps: targetBps });
                        if (step.changed) logCallEvent('native_share_adapt', { dir: step.dir ?? '', cap_kbps: step.capBps === null ? 0 : Math.round(step.capBps / 1000), carried_fps: Math.round(carriedFps), offered_fps: Math.round(step.offered) });
                    } else if (tn - prevCarried.t >= STARVE_REQUEST_MS * 0.75) prevCarried = { t: tn, replaced: rep };
                }
                const now = performance.now(), pulls = n('replaced') + n('dropped'), aus = n('auIn');
                if (!prevInj) prevInj = { t: now, pulls, aus };
                else if (now - prevInj.t >= STARVE_REQUEST_MS * 0.75) {
                    const w: StarveWindow = { pulls: pulls - prevInj.pulls, aus: aus - prevInj.aus, secs: (now - prevInj.t) / 1000, senderActive };
                    prevInj = { t: now, pulls, aus };
                    const starved = flowOn ? flowWindowStarved(w) || windowStarved(w) : windowStarved(w);
                    starveRun = starved ? starveRun + 1 : 0;
                    zeroRun = starved && w.pulls === 0 ? zeroRun + 1 : 0;
                    // A live share that hitches: say so in the report (once per hitch), keep the share.
                    if (flowed && starved && !stalledLogged) { stalledLogged = true; logCallEvent('native_standin_stalled', { pulls: w.pulls, aus: w.aus, secs: Math.round(w.secs * 10) / 10, flow: flowOn, ...(layerKbps ? { full_kbps: layerKbps.full, low_kbps: layerKbps.low } : {}) }); }
                    if (!starved) stalledLogged = false;
                    if (starveVerdict(starveRun, zeroRun, flowed) && !starveFired && !ended && !userStopped) {
                        starveFired = true;
                        const d: StandInStarved = { pulls: w.pulls, aus: w.aus, secs: Math.round(w.secs * Math.max(starveRun, 1)) };
                        for (const cb of [...starveCbs]) { try { cb(d); } catch { /* listener failed: the share is unaffected */ } }
                    }
                }
            }
        }
    };
    worker.addEventListener('message', onWorkerMsg);
    const unbridge = bridgeNativePort(worker, trackId, target, true, d.intraRefresh === true, dual ? 2 : 1, params.fps);

    let portalRaw: Record<string, unknown> | null = null;
    let ladderRep: LadderReport | null = null;
    const offEvent = api.onEvent((raw) => {
        if (!isObj(raw)) return;
        switch (raw.event) {
            case 'portal': portalRaw = raw; if (typeof raw.restoreToken === 'string' && raw.restoreToken) d.onRestoreToken?.(raw.restoreToken); break;
            case 'format':
                fmt = raw as unknown as FormatEv;
                // The host holds pictures back while the page is behind (frame-level backpressure): the worker schedules ticks and acks.
                if (raw.flow === true && !flowOn) { flowOn = true; worker.postMessage({ kind: 'cl:native-flow', data: { trackId } }); logCallEvent('native_share_flow', { on: true }); }
                if (wake) wake(); if (started && lowWanted) sendLow();   // a new source size: the copy is re-asked at the new size
                break;
            case 'stats': {
                stats = raw as unknown as StatsEv;
                // The host's backpressure numbers are per second; the call log samples every 10 s, so keep totals (max for maxOut).
                const fl = isObj(raw.flow) ? raw.flow as Record<string, unknown> : null;
                if (fl) {
                    const k = (x: string) => (typeof fl[x] === 'number' && Number.isFinite(fl[x]) ? fl[x] as number : 0);
                    flowTotals = { on: fl.on === true, out: k('out'), maxOut: Math.max(flowTotals?.maxOut ?? 0, k('maxOut')), resets: (flowTotals?.resets ?? 0) + k('resets'),
                        heldFlow: (flowTotals?.heldFlow ?? 0) + k('heldFlow'), heldPeak: (flowTotals?.heldPeak ?? 0) + k('heldPeak'), limiterDrops: k('limiterDrops') };
                }
                break;
            }
            case 'ladder': {
                const e = parseLadderEvent(raw);
                if (e.report) ladderRep = e.report;
                logCallEvent('native_share_ladder', ladderLogFields(e));
                if (e.notice) d.onLadderNotice?.(e.notice);
                break;
            }
            case 'fps_limited': logCallEvent('native_share_fps_limited', { fps: Number(raw.fps) || 0, requested: Number(raw.requested) || 0, enc_ms_p95: Number(raw.encMsP95) || 0 }); break;
            case 'ended': end(`source_ended:${typeof raw.reason === 'string' ? raw.reason.slice(0, 100) : ''}`); break;
            case 'low': logCallEvent('native_share_low', { on: raw.state === 'on', reason: String(raw.reason ?? '').slice(0, 40), w: Number(raw.w) || 0, h: Number(raw.h) || 0 }); break;
            case 'low_failed': {
                lowFailed = String(raw.code ?? 'low_failed').slice(0, 40); lowWanted = false;
                logCallEvent('native_share_low_failed', { code: lowFailed, msg: String(raw.message ?? '').slice(0, 160) });
                for (const cb of [...lowFailCbs]) { try { cb(lowFailed); } catch { /* listener failed: the share is unaffected */ } }
                break;
            }
            case 'error': logCallEvent('native_share_helper_error', { code: String(raw.code ?? ''), msg: String(raw.message ?? '').slice(0, 200) }); break;
            default: break;
        }
    });
    const offExit = api.onExit((x) => end(x.reason || `exit_${x.code}`));

    let stopped = false;
    let statsTimer: ReturnType<typeof setInterval> | null = null;
    const teardown = () => {
        if (stopped) return; stopped = true;
        if (statsTimer) clearInterval(statsTimer);
        if (activeTimer) clearInterval(activeTimer);
        try { nativePreviewHub.setSource(null); } catch { /* a tile's callback failed: the share is ending anyway */ }
        try { stopBitrate?.(); } catch { /* not running */ }
        try { offEvent(); offExit(); } catch { /* already unsubscribed */ }
        worker.removeEventListener('message', onWorkerMsg);
        try { unbridge(); } catch { /* done */ }
        try { void api.stop(); } catch { /* helper already gone */ }
        try { gen.stop(); } catch { /* already stopped */ }
    };

    const fail = (reason: string, detail?: string): NativeStartOutcome => { userStopped = true; teardown(); return { ok: false, reason, ...(detail ? { detail } : {}) }; };

    let res: { ok: boolean; error?: string };
    const tBegin = performance.now();
    try {
        res = await api.start({
            backend: params.backend, width: params.maxWidth, height: params.maxHeight, fps: params.fps, bitrateBps: params.startBps ?? params.bitrateBps,
            capBps: getPlanMedia().share_max_bps,
            capture: { source: params.source, persist: true, ...(params.restoreToken ? { restoreToken: params.restoreToken } : {}) },
            ...(params.grant ? { grant: params.grant } : {}),
        });
    } catch (e) { return fail('start_threw', String((e as Error).message)); }
    if (!res.ok) return fail('start_rejected', res.error);

    const tStarted = performance.now();
    // Wait for the helper's first `format` event (portal granted + first frame + encoder open), a failure, or the timeout.
    const timeoutMs = d.startTimeoutMs ?? 130_000;
    await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, timeoutMs);
        wake = () => { clearTimeout(t); resolve(); };
        if (fmt || ended) wake();
    });
    wake = null;
    if (ended) return fail(endReason || 'helper_failed');
    const f = fmt as FormatEv | null;
    if (!f) return fail('start_timeout');
    if (!(f.w >= 2 && f.h >= 2)) return fail('bad_format');
    // The port was handed to the page at start; let the worker bind it before the sender's encode stream begins (measured need: harness).
    const tFormat = performance.now();
    await new Promise((r) => setTimeout(r, 300));
    if (ended) return fail(endReason || 'helper_failed');
    started = true;
    // Where the start-up time went, so the next report says it (owner 2026-12-14: 2.4 s hardware vs 0.4 s Chromium): the host's
    // start call, the wait for its first format (capture + first frame + encoder open), the host's own clock and encoder-open time.
    { const f1 = fmt as FormatEv | null; logCallEvent('native_share_start_timing', { api_ms: Math.round(tStarted - tBegin), fmt_ms: Math.round(tFormat - tStarted), host_ms: f1?.sinceStartMs ?? NaN, enc_open_ms: f1?.encOpenMs ?? NaN, fixed_wait_ms: 300 }); }
    worker.postMessage({ kind: 'cl:native-arm', data: { trackId } });
    // The injector's counters into the call log every 10 s (native_share_inject): the first thing to read when a native share stutters.
    statsTimer = setInterval(() => { if (!ended && !stopped) worker.postMessage({ kind: 'cl:native-stats-req', data: { trackId } }); }, STARVE_REQUEST_MS);   // from here AUs are owed: the worker's stall watchdog (idle through the chooser) starts
    // The sharer's own tile asks for thumbnails only while it is on screen (nativeSharePreview.ts); until then the helper does nothing extra.
    nativePreviewHub.setSource({ request: (on) => { if (!ended && !userStopped) worker.postMessage({ kind: 'cl:native-preview', data: { trackId, on, w: PREVIEW_W, fps: PREVIEW_FPS } }); } });

    const lowEnc = shareLowEncoding(f.w, f.h, params.fps, 'h264');
    const info: HdrStartInfo = { width: f.w, height: f.h, srcWidth: f.srcW || f.w, srcHeight: f.srcH || f.h, hdr: false, inputFormat: 'bgrx', sdrWhiteNits: 0, peakNits: 0, knee: 0 };
    const pipeline: NativeSharePipeline = {
        track: gen.track,
        session: 0,
        info,
        publishOptions: (dual ? dummySimulcastPublishOptions(params.fps, { maxBitrate: Math.max(400_000, params.bitrateBps) }, { ...lowEnc, maxBitrate: Math.min(lowEnc.maxBitrate, STANDIN_LOW_ADVERTISED_BPS) }) : dummyPublishOptions(params.fps, params.bitrateBps)) as ReturnType<typeof dummyPublishOptions>,
        lowerLayer: dual,
        setLowLayer(on) { if (!dual || lowFailed || userStopped || ended || lowWanted === on) return; lowWanted = on; sendLow(); },
        ladder: () => ladderRep,
        lowLayerFacts: () => {
            const s = stats as StatsEv | null, fm = fmt as FormatEv | null;
            return { hardware: (s?.encoder || fm?.encoder || f.encoder) !== 'pcm', topShort: Math.min(fm?.w ?? f.w, fm?.h ?? f.h), encodeMs: s?.encMsP95 ?? 0, blocked: lowFailed ? `lighter copy failed (${lowFailed})` : null };
        },
        onLowLayerFailed(cb) { lowFailCbs.add(cb); if (lowFailed) queueMicrotask(() => { if (lowFailCbs.has(cb) && lowFailed) cb(lowFailed); }); return () => { lowFailCbs.delete(cb); }; },
        onStandInStarved(cb) { starveCbs.add(cb); return () => { starveCbs.delete(cb); }; },
        encoder: f.encoder,
        gpu: f.gpu,
        portalStream: () => readPortalStream(portalRaw, params.restoreToken),
        onSourceEnded(cb) {
            endCbs.add(cb);
            if (ended) queueMicrotask(() => { if (endCbs.delete(cb)) cb(endReason); });
            return () => { endCbs.delete(cb); };
        },
        captureSettings: () => ({ width: (fmt as FormatEv | null)?.w ?? info.width, height: (fmt as FormatEv | null)?.h ?? info.height, frameRate: (stats as StatsEv | null)?.fps ?? 0 }),
        stats: () => ({ written: gen.written(), dropped: (stats as StatsEv | null)?.dropped ?? 0 }),
        liveStats: () => {
            const s = stats as StatsEv | null, fm = fmt as FormatEv | null;
            return { encoder: s?.encoder || fm?.encoder || f.encoder, width: s?.w || fm?.w || f.w, height: s?.h || fm?.h || f.h, fps: s?.fps ?? 0, effFps: s?.effFps ?? 0, dropped: s?.dropped ?? 0, encMsP95: s?.encMsP95 ?? 0, kbps: s?.kbps ?? 0,
                ...(flowTotals ? { flow: { ...flowTotals } } : {}),
                ...backendFacts(s, fm) };
        },
        async afterPublish(pc) {
            if (!pc || userStopped || ended) return;
            // LiveKit's screen-share preset caps the sender at 15 fps; the dummy must be allowed to run FASTER than the native encoder
            // (standInMaxFps). A ceiling equal to the share's rate (120 until 2026-12-26) drops stand-ins that arrive a little early: their
            // units back up in the injector, overflow, and the picture freezes until a key frame (report fd330b1e, a 120 fps share).
            const snd = pc.getSenders().find((x) => x.track?.id === trackId);
            if (snd) {
                try {
                    const prm = snd.getParameters();
                    if (prm.encodings?.length) {
                        // Two layers (rids q = low, h = full): neither is frame-rate capped (the helper paces each), and the low one keeps a
                        // real 2:1 step below the full one so the two dummy layers differ in size even though LiveKit computed a scale of 1 for both.
                        prm.encodings = prm.encodings.map((e, i) => {
                            const isLow = prm.encodings.length > 1 && (e.rid === 'q' || (!e.rid && i === 0));
                            const next = { ...e, maxFramerate: standInMaxFps(params.fps), ...(isLow ? { scaleResolutionDownBy: 2 } : { maxBitrate: Math.max(400_000, params.bitrateBps) }) };
                            if (!isLow) delete (next as { scaleResolutionDownBy?: number }).scaleResolutionDownBy;
                            return next;
                        });
                        await snd.setParameters(prm);
                    }
                } catch (e) { logCallEvent('native_share_sender_params_failed', { msg: String((e as Error).message).slice(0, 120) }); }
            }
            // Is the full layer being sent at all? (The SFU pauses a layer nobody watches: no pulls is then not a starvation.)
            const sndStats = pc.getSenders().find((x) => x.track?.id === trackId);
            // The limits really on the sender go to the call log, once and again whenever something changes them: this share's limits were
            // overwritten right after the publish and no report could show it (nativeShareStandIn.ts).
            let limitsSeen = '', limitsLogged = 0;
            const noteLimits = () => {
                const l = standInLimits(sndStats!.getParameters().encodings);
                const key = JSON.stringify(l);
                if (!l || key === limitsSeen || limitsLogged >= STANDIN_LIMIT_LOGS) return;
                limitsSeen = key; limitsLogged++;
                logCallEvent('native_share_layers', { ...l });
            };
            if (sndStats) activeTimer = setInterval(() => {
                try { noteLimits(); } catch { /* diagnostics only */ }
                void sndStats.getStats().then((rep) => {
                    let seen = false, act = false, full = 0, low = 0;
                    rep.forEach((r: Record<string, unknown>) => {
                        if (r.type !== 'outbound-rtp' || r.kind !== 'video') return;
                        const kbps = typeof r.targetBitrate === 'number' ? Math.round(r.targetBitrate / 1000) : 0;
                        if (r.rid === 'q') { low = kbps; return; }
                        seen = true; full = kbps; if (r.active !== false) act = true;
                    });
                    senderActive = !seen || act;   // unknown = assume active: better a republish than a silent freeze
                    layerKbps = seen ? { full, low } : null;
                }).catch(() => { /* stats unavailable: keep the last answer */ });
            }, 1000);
            stopBitrate = startNativeBitrateLoop(() => readSenderReading(pc), worker as unknown as { postMessage(msg: unknown, transfer?: Transferable[]): void }, trackId, 1000, params.bitrateBps, params.startBps ?? null,
                () => governor.capBps(), (b) => { targetBps = b; });
        },
        stop() { userStopped = true; teardown(); },
    };
    return { ok: true, pipeline };
}
