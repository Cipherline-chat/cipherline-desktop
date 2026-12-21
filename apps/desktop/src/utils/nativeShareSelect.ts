/**
 * Which encoder path a "Share screen" takes (Linux hardware screen share, ON by default since 2026-11-10). THE single decision point.
 * `native` only when ALL of: not switched off (Settings -> Advanced; CIPHERLINE_NATIVE_SHARE_ENCODER=1 forces it on), we are on Linux, the main
 * process reported a working hardware backend, and that hardware can sustain a worthwhile frame rate at the source size.
 * Everything else is the unchanged Chromium path. Pure so "no usable GPU = the normal path" is unit-tested.
 */
import { t } from '../i18n';
export interface NativeProbe {
    vaapi: boolean;
    nvenc: boolean;
    /** Cipherline Next on Windows: the host has a Media Foundation hardware H.264 encoder (share_encode.rs). */
    mf?: boolean;
    /** Frames/s the encoder sustained unpaced at the requested size in a short calibration run (absent = not measured). */
    sustainedFps?: number;
}

/** An encoder that cannot sustain this at the requested size is not worth the native path: Chromium's own choice is better. */
export const NATIVE_MIN_FPS = 24;
/** Paced sustainable rate = this share of the unpaced calibration, so a share never runs the encoder flat out (a stutter source). */
export const NATIVE_SUSTAIN_FACTOR = 0.85;

export interface ShareBackendDecision {
    path: 'native' | 'chromium';
    backend?: 'nvenc' | 'vaapi' | 'mf';
    reason: string;
    /** The frame rate the native path will run at (<= the requested one): capability-driven, so it lowers instead of stuttering. */
    fps?: number;
}

export function decideShareBackend(input: {
    flagOn: boolean; platform: string; probe: NativeProbe | null | undefined;
    /** window.electronAPI.isRustHost: Cipherline Next. Only Next's Windows host encodes natively on Windows. */
    rustHost?: boolean;
    /** The frame rate being asked for; with probe.sustainedFps it sets the ceiling. */
    wantFps?: number;
}): ShareBackendDecision {
    if (!input.flagOn) return { path: 'chromium', reason: t('flag off') };
    // Cipherline Next on Windows (the Rust host): the host's own hardware encoder, opt-in (nativeSharePrefs.ts). The encoder runs
    // on the GPU at the capture's rate; a share it cannot keep up with drops frames in the host and the stats show it.
    if (input.platform === 'windows' && input.rustHost === true) {
        if (!input.probe) return { path: 'chromium', reason: t('no probe result') };
        if (!input.probe.mf) return { path: 'chromium', reason: t('no native backend available') };
        const want = input.wantFps;
        return { path: 'native', backend: 'mf', reason: t('{backend} available', { backend: 'mf' }), ...(typeof want === 'number' && want > 0 ? { fps: want } : {}) };
    }
    if (input.platform !== 'linux') return { path: 'chromium', reason: t('not linux') };
    if (!input.probe) return { path: 'chromium', reason: t('no probe result') };
    // NVENC first (the one Chromium cannot reach on Linux, and on a hybrid laptop the dGPU encodes regardless of which GPU draws the desktop);
    // otherwise VA-API (Intel iHD/i965, AMD radeonsi: the helper has already picked the node that passed its self-test).
    const backend: 'nvenc' | 'vaapi' | null = input.probe.nvenc ? 'nvenc' : input.probe.vaapi ? 'vaapi' : null;
    if (!backend) return { path: 'chromium', reason: t('no native backend available') };
    const want = input.wantFps;
    const sustained = input.probe.sustainedFps;
    if (typeof want === 'number' && want > 0 && typeof sustained === 'number' && sustained > 0) {
        const ceiling = Math.floor(sustained * NATIVE_SUSTAIN_FACTOR);
        if (ceiling < NATIVE_MIN_FPS) return { path: 'chromium', reason: t('{backend} too slow at this size ({sustained} fps sustained)', { backend, sustained }) };
        return { path: 'native', backend, reason: ceiling < want ? t('{backend} available, fps lowered to what it sustains', { backend }) : t('{backend} available', { backend }), fps: Math.min(want, ceiling) };
    }
    return { path: 'native', backend, reason: t('{backend} available', { backend }), ...(typeof want === 'number' && want > 0 ? { fps: want } : {}) };
}
