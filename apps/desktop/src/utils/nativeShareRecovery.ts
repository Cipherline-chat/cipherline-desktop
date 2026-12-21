/**
 * After a GPU process crash, a NATIVE screen share (capture + encode in the Rust host / helper) is still healthy, but the tiny stand-in
 * track that carries its access units lost its Chromium hardware encoder: it comes back as software OpenH264, drops frames at the low
 * bitrate the stand-in is allowed, and the share trickles at 2-27 fps for the rest of the call (owner reports 12-13, 117f53ef). The
 * generic GPU recovery only reports a share ("a screen share cannot be re-acquired without the picker"), which is true for a Chromium
 * share and wrong for a native one: the host re-opens the same source by id, so a fresh publish builds a new stand-in on a new hardware
 * encoder and a new bitrate controller that starts at its floor instead of crawling up from the collapsed estimate.
 *
 * SidebarConference registers the republish; gpuRecovery asks for it. Rate-limited so a GPU crash loop cannot restart the share in a loop.
 */
export const NATIVE_SHARE_RECOVERY_COOLDOWN_MS = 20_000;

type Handler = () => boolean;
let handler: Handler | null = null;
let lastAt = -Infinity;

/** The live call panel's republish: returns true when a native share was running and was restarted. Returns an unregister function. */
export function registerNativeShareRecovery(h: Handler): () => void {
    handler = h;
    return () => { if (handler === h) handler = null; };
}

/** Restart the native share's stand-in after a GPU loss. 'none' = no native share, no panel, or one was restarted moments ago. */
export function recoverNativeShareAfterGpuLoss(now: number = performance.now()): 'republished' | 'none' {
    if (!handler || now - lastAt < NATIVE_SHARE_RECOVERY_COOLDOWN_MS) return 'none';
    let ok = false;
    try { ok = handler(); } catch { ok = false; }
    if (!ok) return 'none';
    lastAt = now;
    return 'republished';
}

/**
 * The stand-in itself starved: the native encoder is fine, but the tiny Chromium stand-in track that carries its access units sends
 * (almost) nothing. Two owner reports, two different shapes:
 *   - 12-13, 0.2.5-99, hardware ON: Chromium's encoder of the stand-in emitted a fraction of the frames it was fed (trickle).
 *   - 12-15, 0.2.5-107, hardware ON, camera already on, fresh call (uplink estimate 200-400 kbps): the stand-in sent NOTHING. The SFU log shows
 *     "publish time out" for both attempts (not one RTP packet arrived), so viewers never saw a share, while the sharer's own tile said
 *     "sharing". The old answer here flipped the stand-in to H.264 High, which puts its 240x135 low layer on the GPU's D3D12 encoder: that
 *     crashed the GPU process (exit 0xC000001D, 2.4 s after the encoder opened), which took the camera down with it, switched Chromium to
 *     software H.264 for the rest of the session (the "hardware OFF" share then ran 10 fps at 2560x1440 on OpenH264) and still did not start the share.
 * So the stand-in never moves to the GPU encoder again (nativeStandInPrefersHigh() is always false) and a starved stand-in is not retried:
 * the caller ends the native share, tells the user, and shares the normal Chromium way (which starts at any uplink estimate and ramps it).
 * A native share is held off for STAND_IN_HOLD_MS afterwards, so a new share is not started into the same low estimate.
 */
export const STAND_IN_HOLD_MS = 120_000;
let nativeHeldUntil = -Infinity;

/** Which Chromium encoder the stand-in is on: always Constrained Baseline (OpenH264). Kept as a function so the call sites read the same. */
export function nativeStandInPrefersHigh(): boolean { return false; }

/** The stand-in starved: hold native shares off for a while. 'fallback' = the caller must end the native share and share the normal way. */
export function recoverNativeShareStarved(now: number = performance.now()): 'fallback' {
    nativeHeldUntil = now + STAND_IN_HOLD_MS;
    return 'fallback';
}

/** True while a native share should not be started (a stand-in starved moments ago). */
export function nativeShareHeldOff(now: number = performance.now()): boolean { return now < nativeHeldUntil; }

/** Test hook. */
export function resetNativeShareRecovery(): void { handler = null; lastAt = -Infinity; nativeHeldUntil = -Infinity; }

/**
 * A CHROMIUM share (not native) whose hardware encoder was lost to a GPU process crash (gpuRecovery.ts EncoderLostWatch, owner report
 * 2026-12-17: CS2, 3-25 fps on OpenH264 for the rest of the session). On Next the host can encode on the GPU without Chromium's GPU
 * process at all, so the same share is republished through the native NVENC path - no restart, no picker.
 *   'auto'  - the person's setting already allows native: do it.
 *   'offer' - they switched it off themselves: ask first (one click, this app run only).
 *   'none'  - not Next / NVENC not proven / no Chromium share / native held off.
 * SidebarConference registers; gpuRecovery asks.
 */
export interface ChromiumToNative { availability(): 'auto' | 'offer' | 'none'; run(): boolean }
let chromiumToNative: ChromiumToNative | null = null;
export function registerChromiumToNative(h: ChromiumToNative): () => void {
    chromiumToNative = h;
    return () => { if (chromiumToNative === h) chromiumToNative = null; };
}
export function chromiumToNativeAvailability(): 'auto' | 'offer' | 'none' {
    try { return chromiumToNative?.availability() ?? 'none'; } catch { return 'none'; }
}
export function runChromiumToNative(): boolean {
    try { return chromiumToNative?.run() ?? false; } catch { return false; }
}
