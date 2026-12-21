/**
 * Recover a call's video after a GPU process restart ("graphics driver reset").
 *
 * electron/gpu-restart.ts explains the main-process half: on Windows,
 * Chromium's GPU process exits on purpose (exit code 34,
 * RESULT_CODE_GPU_EXIT_ON_CONTEXT_LOST) when its D3D device is lost, and a new
 * one starts. The compositor recovers by itself; a call's video may not —
 * hardware decoders / encoders and the camera's D3D11 capture path live in the
 * dead process, and Chromium's WebRTC has no software H.265 at all. Prod,
 * 2026-10-11 (stable 1.0.20, NVIDIA + AMD, four displays): "after switching
 * displays cameras don't load" — both remote cameras froze ~20 s after the
 * GPU process died, and stayed frozen even across a leave + rejoin.
 *
 * Flow (main → `gpu:process-restarted` → here → `gpu:recovery-outcome` → main):
 *
 *   handleGpuRestarted(payload)
 *     ├─ validate the payload (parseGpuRestartedPayload) — dropped if malformed
 *     ├─ call event `gpu_process_restarted`
 *     ├─ no call registered → answer `not_in_call` (nothing of ours to fix)
 *     └─ in a call → the call's handler (GpuRecoveryController → runGpuVideoRecovery):
 *          settle (the new GPU process comes up)
 *          1. camera   — restartTrack(): re-acquire the capture on the new GPU
 *                        process. Same sender, so the E2EE transform and the
 *                        sender-codec pin (E2EESenderCodecPin) are untouched.
 *          2. hevc     — H.265 leaves this app session in both directions
 *                        (hevcNegotiation.markHevcGpuLost): advertise "no
 *                        H.265 decode" → every peer drops to H.264/VP8 through
 *                        the existing all-capable negotiation; our own camera
 *                        / share follow on SidebarConference's next tick.
 *          3. reattach — every remote video element gets a fresh srcObject
 *                        (new media player / frame sink in the renderer).
 *          4. share    — a NATIVE share (host capture + encode) is republished so its
 *                        stand-in track gets a fresh hardware encoder; any other share is
 *                        reported only: it cannot be re-acquired
 *                        without the picker; its encoder falls back to software
 *                        (H.264/VP8) or is moved off H.265 by step 2.
 *          5. verify   — remote video still not decoding over 3 s?
 *               → keyframe: pause + resume at the SFU (it asks the sender for
 *                 a keyframe on resume — remoteVideoDemand.ts), verify again;
 *               → resubscribe (cameras): unsubscribe + subscribe — a new
 *                 transceiver, a new decoder, a keyframe.
 *          6. watch    — 10 s: any remote video frozen for all of it, or the
 *                        camera restart failed → `restart_prompted` and the
 *                        in-app "Video stopped after a graphics driver reset —
 *                        Restart Cipherline to fix" prompt; else `recovered`.
 *
 * Every step is a `video_recovery {step, ok, …}` call event (callEventLog.ts
 * contract: counts / booleans / enums only, no identities). A newer restart
 * while one is running cancels the older run (its seq gets no answer — the
 * newer one answers for the same crash record).
 */
import { useSyncExternalStore } from 'react';
import { logCallEvent } from './callEventLog';
import { chromiumToNativeAvailability, runChromiumToNative } from './nativeShareRecovery';
import { setNextNativeShareSessionOverride } from './nativeSharePrefs';
import { fetchForegroundDiag, foregroundLogFields } from './foregroundInfo';

// ── Payload (main → renderer) ───────────────────────────────────────────────

export const GPU_GONE_REASONS = ['crashed', 'abnormal-exit', 'killed', 'oom', 'launch-failed', 'integrity-failure'] as const;
export type GpuGoneReason = (typeof GPU_GONE_REASONS)[number];

export interface GpuRestartedSignal {
    seq: number;
    reason: GpuGoneReason;
    exitCode: number | null;
    /** exit code 34 — Chromium exited the GPU process to recover a lost D3D device. */
    ctxLost: boolean;
}

const MAX_SEQ = 1_000_000;

/**
 * Narrow main's `gpu:process-restarted` payload. Mirrors
 * electron/gpu-restart.ts GpuRestartedPayload (v1); anything malformed → null
 * (the signal is ignored — never "repaired").
 */
export function parseGpuRestartedPayload(v: unknown): GpuRestartedSignal | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const p = v as Record<string, unknown>;
    if (p.v !== 1) return null;
    if (typeof p.seq !== 'number' || !Number.isInteger(p.seq) || p.seq < 1 || p.seq > MAX_SEQ) return null;
    if (typeof p.reason !== 'string' || !(GPU_GONE_REASONS as readonly string[]).includes(p.reason)) return null;
    let exitCode: number | null;
    if (p.exit_code === null) exitCode = null;
    else if (typeof p.exit_code === 'number' && Number.isInteger(p.exit_code)) exitCode = p.exit_code;
    else return null;
    if (typeof p.ctx_lost !== 'boolean') return null;
    return { seq: p.seq, reason: p.reason as GpuGoneReason, exitCode, ctxLost: p.ctx_lost };
}

// ── Outcome (renderer → main) ───────────────────────────────────────────────

export type GpuRecoveryOutcome = 'recovered' | 'restart_prompted' | 'not_in_call';

export interface GpuRecoveryBridge {
    onGpuProcessRestarted?: (cb: (payload: unknown) => void) => () => void;
    reportGpuRecovery?: (report: { seq: number; outcome: GpuRecoveryOutcome }) => Promise<void>;
}

// ── Timings ─────────────────────────────────────────────────────────────────

/** Let the new GPU process come up before touching anything. */
export const SETTLE_MS = 1500;
/** Window over which a remote video must decode at least one new frame. */
export const VERIFY_MS = 3000;
/** Pause → resume gap for the keyframe step. */
export const KEYFRAME_GAP_MS = 400;
/** Unsubscribe → subscribe gap for the resubscribe step. */
export const RESUBSCRIBE_GAP_MS = 600;
/** Frozen for this long after every step → the restart prompt. */
export const FROZEN_PROMPT_MS = 10_000;
/** Sampling period while watching. */
export const WATCH_SAMPLE_MS = 2000;

// ── Orchestration ───────────────────────────────────────────────────────────

/** One remote video the call is currently showing: subscribed, enabled, unmuted. */
export interface RemoteVideoSample {
    /** Internal key (a track sid) — never logged. */
    key: string;
    /** inbound-rtp framesDecoded. */
    frames: number;
    /** Camera (resubscribable) vs screen share (keyframe only). */
    camera: boolean;
}

export type CameraRestartResult = 'restarted' | 'none' | 'failed';

export interface GpuRecoveryDeps {
    sleep(ms: number): Promise<void>;
    now(): number;
    /** A newer restart, or the call ended: stop at the next step. */
    cancelled(): boolean;
    restartCamera(): Promise<CameraRestartResult>;
    /** Take H.265 out of the session; `was` = it was in use; decode/encode = what the probes say now. */
    reevaluateHevc(): Promise<{ was: boolean; decode: boolean; encode: boolean }>;
    /** Fresh srcObject on every remote video element; returns how many. */
    reattachRemoteVideo(): number;
    /** Our screen share, if any: 'live' | 'ended' | 'none'. */
    shareState(): 'live' | 'ended' | 'none';
    /** A NATIVE share (host-side capture and encode) restarts its stand-in track on a fresh hardware encoder (nativeShareRecovery.ts). Absent = nothing to do. */
    recoverNativeShare?(): 'republished' | 'none';
    sampleRemoteVideo(): Promise<RemoteVideoSample[]>;
    /** Pause + resume at the SFU (keyframe on resume). Returns how many. */
    requestKeyframes(keys: readonly string[]): Promise<number>;
    /** Unsubscribe + subscribe (cameras only). Returns how many. */
    resubscribe(keys: readonly string[]): Promise<number>;
}

/** Remote videos whose decoded-frame count did not move over `ms`. */
export async function frozenOver(deps: Pick<GpuRecoveryDeps, 'sleep' | 'sampleRemoteVideo'>, ms: number): Promise<RemoteVideoSample[]> {
    const before = new Map((await deps.sampleRemoteVideo()).map(s => [s.key, s.frames]));
    await deps.sleep(ms);
    const after = await deps.sampleRemoteVideo();
    return after.filter(s => before.has(s.key) && before.get(s.key) === s.frames);
}

/**
 * Remote videos that decoded NOTHING for at least `ms` (sampled every
 * WATCH_SAMPLE_MS). A video that advances even once restarts its clock; one
 * that goes away (unsubscribed, paused offscreen, left) is dropped.
 */
export async function watchFrozen(deps: Pick<GpuRecoveryDeps, 'sleep' | 'now' | 'sampleRemoteVideo' | 'cancelled'>, ms: number): Promise<string[]> {
    const start = deps.now();
    const state = new Map<string, { frames: number; since: number }>();
    for (const s of await deps.sampleRemoteVideo()) state.set(s.key, { frames: s.frames, since: start });
    while (deps.now() - start < ms) {
        await deps.sleep(WATCH_SAMPLE_MS);
        if (deps.cancelled()) return [];
        const t = deps.now();
        const seen = new Set<string>();
        for (const s of await deps.sampleRemoteVideo()) {
            seen.add(s.key);
            const st = state.get(s.key);
            if (!st) state.set(s.key, { frames: s.frames, since: t });
            else if (st.frames !== s.frames) { st.frames = s.frames; st.since = t; }
        }
        for (const k of [...state.keys()]) if (!seen.has(k)) state.delete(k);
    }
    const end = deps.now();
    return [...state.entries()].filter(([, st]) => end - st.since >= ms).map(([k]) => k);
}

/**
 * The in-call recovery sequence (module doc). Returns the outcome, or null
 * when cancelled (a newer restart took over, or the call ended).
 */
export async function runGpuVideoRecovery(deps: GpuRecoveryDeps): Promise<'recovered' | 'restart_prompted' | null> {
    await deps.sleep(SETTLE_MS);
    if (deps.cancelled()) return null;

    // 1. Camera first: the H.265 step below makes SidebarConference republish
    //    the camera from its CURRENT capture — so that capture must be the
    //    re-acquired one, not the one that died with the GPU process.
    let cam: CameraRestartResult = 'none';
    try { cam = await deps.restartCamera(); } catch { cam = 'failed'; }
    if (cam !== 'none') logCallEvent('video_recovery', { step: 'camera', ok: cam === 'restarted' });
    if (deps.cancelled()) return null;

    // 2. H.265 out of the session (both directions).
    try {
        const h = await deps.reevaluateHevc();
        logCallEvent('video_recovery', { step: 'hevc', ok: true, from: h.was ? 'h265' : 'base', to: 'base', decode: h.decode, encode: h.encode });
    } catch {
        logCallEvent('video_recovery', { step: 'hevc', ok: false });
    }
    if (deps.cancelled()) return null;

    // 3. Re-attach every remote video element.
    let reattached = 0;
    try { reattached = deps.reattachRemoteVideo(); } catch { /* counted as 0 */ }
    logCallEvent('video_recovery', { step: 'reattach', ok: true, count: reattached });

    // 4. Our screen share (report only).
    const share = deps.shareState();
    let nativeShare: 'republished' | 'none' = 'none';
    try { nativeShare = deps.recoverNativeShare?.() ?? 'none'; } catch { /* counted as none */ }
    if (share !== 'none') logCallEvent('video_recovery', { step: 'share', ok: share === 'live' || nativeShare === 'republished', to: nativeShare === 'republished' ? 'native_republish' : 'none' });

    // 5. Verify → keyframe → verify → resubscribe.
    let frozen = await frozenOver(deps, VERIFY_MS);
    if (deps.cancelled()) return null;
    if (frozen.length > 0) {
        const n = await deps.requestKeyframes(frozen.map(s => s.key)).catch(() => 0);
        logCallEvent('video_recovery', { step: 'keyframe', ok: n > 0, count: n, frozen: frozen.length });
        frozen = await frozenOver(deps, VERIFY_MS);
        if (deps.cancelled()) return null;
    }
    const cameras = frozen.filter(s => s.camera);
    if (cameras.length > 0) {
        const n = await deps.resubscribe(cameras.map(s => s.key)).catch(() => 0);
        logCallEvent('video_recovery', { step: 'resubscribe', ok: n > 0, count: n, frozen: frozen.length });
    }

    // 6. Watch: frozen for the whole window after every attempt → prompt.
    const stuck = await watchFrozen(deps, FROZEN_PROMPT_MS);
    if (deps.cancelled()) return null;
    const ok = stuck.length === 0 && cam !== 'failed';
    logCallEvent('video_recovery', { step: 'verify', ok, frozen: stuck.length, camera: cam !== 'failed' });
    return ok ? 'recovered' : 'restart_prompted';
}

// ── The call's handler (one call at a time) ────────────────────────────────

export type CallGpuRecoveryHandler = (signal: GpuRestartedSignal) => Promise<'recovered' | 'restart_prompted' | null>;
let callHandler: CallGpuRecoveryHandler | null = null;

/** The live call registers its recovery (GpuRecoveryController). Returns the unregister. */
export function registerCallGpuRecovery(handler: CallGpuRecoveryHandler): () => void {
    callHandler = handler;
    return () => { if (callHandler === handler) callHandler = null; };
}

/**
 * main's signal → the call's recovery (or `not_in_call`) → the answer to main,
 * and the prompt when video could not be confirmed. Never throws.
 */
export async function handleGpuRestarted(
    raw: unknown,
    report: (r: { seq: number; outcome: GpuRecoveryOutcome }) => unknown,
): Promise<GpuRecoveryOutcome | null> {
    const signal = parseGpuRestartedPayload(raw);
    if (!signal) return null;
    const handler = callHandler;
    encoderLost.noteRestart();
    logCallEvent('gpu_process_restarted', {
        count: signal.seq, reason: signal.reason, exit_code: signal.exitCode ?? -1, ctx_lost: signal.ctxLost, in_call: !!handler,
    });
    // What was in front when it crashed (the 2026-12-17 crash came with a game in front; whether the game triggers it is unproven).
    void fetchForegroundDiag(undefined).then(fg => { if (fg) logCallEvent('gpu_restart_foreground', { count: signal.seq, ...foregroundLogFields(fg) }); }).catch(() => {});
    console.warn(`[GPU] GPU process restarted (#${signal.seq}, ${signal.reason}, exit ${signal.exitCode}${signal.ctxLost ? ' = context lost' : ''})${handler ? ' — recovering call video' : ''}`);
    let outcome: GpuRecoveryOutcome | null;
    if (!handler) {
        outcome = 'not_in_call';
    } else {
        try { outcome = await handler(signal); } catch (e) { console.warn('[GPU] recovery failed:', e); outcome = 'restart_prompted'; }
    }
    if (!outcome) return null; // superseded by a newer restart, or the call ended mid-run
    if (outcome === 'restart_prompted') showGpuRestartPrompt({ inCall: true });
    try { await report({ seq: signal.seq, outcome }); } catch { /* an older main: nothing to tell */ }
    return outcome;
}

/** Subscribe to main's signal (App root, once). Returns the unsubscribe. */
export function installGpuRestartListener(api: GpuRecoveryBridge | undefined): () => void {
    if (!api?.onGpuProcessRestarted) return () => {};
    return api.onGpuProcessRestarted(raw => {
        void handleGpuRestarted(raw, r => api.reportGpuRecovery?.(r));
    });
}

// ── The restart prompt (store) ─────────────────────────────────────────────

export interface GpuRestartPromptState {
    inCall: boolean;
    /** 'video' (default): remote video froze after a reset. 'encoder': our share lost its hardware encoder for good (see EncoderLostWatch). */
    reason?: 'video' | 'encoder';
    /** 'encoder' only: Next can move the share to the host's NVENC without a restart, but the person switched that off: ask. */
    nativeOffer?: boolean;
}
let promptState: GpuRestartPromptState | null = null;
const promptListeners = new Set<() => void>();
const emitPrompt = () => { for (const l of [...promptListeners]) { try { l(); } catch { /* isolate */ } } };

export function showGpuRestartPrompt(s: GpuRestartPromptState): void { promptState = { ...s }; emitPrompt(); }
export function dismissGpuRestartPrompt(): void { if (promptState) { promptState = null; emitPrompt(); } }
export function getGpuRestartPrompt(): GpuRestartPromptState | null { return promptState; }
export function subscribeGpuRestartPrompt(cb: () => void): () => void {
    promptListeners.add(cb);
    return () => { promptListeners.delete(cb); };
}
export function useGpuRestartPrompt(): GpuRestartPromptState | null {
    return useSyncExternalStore(subscribeGpuRestartPrompt, getGpuRestartPrompt, () => null);
}

// ── Hardware encoder lost for the session ──────────────────────────────────

/** Consecutive software samples (after a GPU process restart) that mean the hardware encoder is not coming back. */
export const ENCODER_LOST_SAMPLES = 3;

/**
 * Owner report 2026-12-17 (Next 0.2.5-113, RTX 2080 Ti, CS2): the GPU process crashed (0xC000001D) in the middle of a share that was
 * running on Chromium's D3D12 hardware encoder. The renderer's WebRTC encoder factory keeps the dead GPU channel, so every
 * later share on that page (three of them) ran 2560x1440@90 on OpenH264 on the CPU, next to the game: 3-25 fps sent against
 * 59-80 before the crash. Nothing in-page can bring the hardware encoder back; a new page (relaunch) does.
 *
 * Counts samples only: hardware seen in this app session, a GPU process restart since, then software for ENCODER_LOST_SAMPLES in a
 * row. Fires at most twice per restart (a first move that did not stick gets a second answer). `hw: null` (unknown) changes nothing. A person who never had a hardware encoder never sees it.
 */
export class EncoderLostWatch {
    private sawHardware = false;
    private restarts = 0;
    /** Times it fired since the last restart: the 2nd is the answer to a first move (native) that did not stick. */
    fires = 0;
    private softRun = 0;

    /** A GPU process restart happened (main's signal). */
    noteRestart(): void { this.restarts++; this.softRun = 0; this.fires = 0; }
    /** One share-encoder sample. Returns true exactly when the prompt should be shown now. */
    observe(hw: boolean | null | undefined): boolean {
        if (hw === true) { this.sawHardware = true; this.softRun = 0; return false; }
        if (hw !== false) return false;
        if (this.restarts === 0 || !this.sawHardware || this.fires >= 2) return false;
        this.softRun++;
        if (this.softRun < ENCODER_LOST_SAMPLES) return false;
        this.fires++;
        this.softRun = 0;
        return true;
    }
}
const encoderLost = new EncoderLostWatch();

/** SidebarConference's share sample hook. Shows the restart prompt when the hardware encoder is lost. Returns true when it did. */
export function noteShareEncoderForGpuLoss(hw: boolean | null | undefined): boolean {
    if (!encoderLost.observe(hw)) return false;
    const native = encoderLost.fires > 1 ? 'none' : chromiumToNativeAvailability();   // a second fire means the native move did not stick: ask for the restart
    if (native === 'auto' && runChromiumToNative()) {
        logCallEvent('share_encoder_lost', { why: 'gpu_restart_software', action: 'native' });
        return true;
    }
    logCallEvent('share_encoder_lost', { why: 'gpu_restart_software', action: native === 'offer' ? 'offer_native' : 'prompt_restart' });
    showGpuRestartPrompt({ inCall: true, reason: 'encoder', nativeOffer: native === 'offer' });
    return true;
}

/** The prompt's "use the graphics card" button (Next, setting off): this app run only; true when the share was moved. */
export function acceptNativeOffer(): boolean {
    setNextNativeShareSessionOverride(true);
    const ok = runChromiumToNative();
    logCallEvent('share_encoder_lost', { why: 'gpu_restart_software', action: ok ? 'native_accepted' : 'native_failed' });
    if (!ok) setNextNativeShareSessionOverride(false);
    else dismissGpuRestartPrompt();
    return ok;
}

export function __resetGpuRecoveryForTests(): void {
    Object.assign(encoderLost, { sawHardware: false, restarts: 0, fires: 0, softRun: 0 });
    callHandler = null;
    promptState = null;
    promptListeners.clear();
}
