/**
 * Call-engine breadcrumbs mirrored into MAIN's perf log, so a renderer crash
 * no longer erases what the call was doing.
 *
 * Why: the 2026-10-24 auto crash report (staging.174, renderer_gone
 * exit 0xC0000005, ~25 s into a screen share) carried main's perf log — window
 * focus, picker enumeration, process metrics — and NOTHING about the call:
 * call events live in the renderer that had just died, and the report is built
 * by the next renderer. Main keeps these rows (electron/freeze-monitor.ts
 * FreezeMonitor.breadcrumb), and every report already includes that log as
 * `perf_log`, so no wire-schema change is needed.
 *
 * Only an allowlist of kinds is mirrored, and only scalar details that are
 * already in the call-event log (no new data leaves the renderer): numbers,
 * booleans and short identifier-like strings. Free-text-ish fields (the
 * foreground exe / state) are not mirrored.
 */
import type { CallEventDetail } from './callEventLog';

export const BREADCRUMB_KINDS: ReadonlySet<string> = new Set([
    'call_join', 'call_leave',
    'share_picker', 'share_codec', 'share_hdr', 'share_start', 'share_window_fallback', 'share_start_check', 'share_fallback',
    'share_low_layer', 'share_fps', 'share_clamp', 'h265_switch',
    // Hardware (native) screen share: which path, why it fell back or ended, and the injector's counters.
    'native_share_select', 'native_share_fallback', 'native_share_ended', 'native_share_helper_error', 'native_share_low_failed', 'native_share_ladder', 'native_share_inject', 'native_standin_starved',
    'share_codec_drift', 'share_capture_stall', 'share_crop',
    // Share rates at both ends (shareNetStats.ts / shareRxStats.ts): numbers, a
    // refresh rate and a decoder name only. share_rx_snap / share_tx_snap are
    // report-time only and never reach the call log, so they are not here.
    'share_net', 'share_display', 'share_rx_fps', 'share_rx_start',
    'camera_codec', 'camera_start_check', 'camera_codec_drift', 'camera_stop', 'camera_track', 'share_end', 'share_swap_abort',
    'ns_load_fallback', 'audio_render', 'e2ee_audio_lag', 'av_sync_applied',
    'gpu_process_restarted', 'video_recovery', 'mic_device_switch',
]);

const SKIP_KEYS = new Set(['fg_exe', 'fg_state', 'fg_cover', 'enc']);
const SAFE_STR = /^[a-z0-9_.:-]{1,32}$/i;
const MAX_DETAIL = 200;

/** `k=v k=v` from a sanitized call-event detail, or '' when nothing is safe. */
export function formatBreadcrumbDetail(detail: CallEventDetail | undefined): string {
    if (!detail) return '';
    const parts: string[] = [];
    for (const [k, v] of Object.entries(detail)) {
        if (SKIP_KEYS.has(k) || !/^[a-z][a-z0-9_]{0,31}$/.test(k)) continue;
        let s: string;
        if (typeof v === 'number') { if (!Number.isFinite(v)) continue; s = String(Math.round(v * 10) / 10); }
        else if (typeof v === 'boolean') s = v ? '1' : '0';
        else if (typeof v === 'string' && SAFE_STR.test(v)) s = v;
        else continue;
        const part = `${k}=${s}`;
        if (parts.join(' ').length + part.length + 1 > MAX_DETAIL) break;
        parts.push(part);
    }
    return parts.join(' ');
}

type Bridge = { perfBreadcrumb?: (name: string, detail: string) => void };
const bridge = (): Bridge | undefined =>
    (typeof window !== 'undefined' ? (window as unknown as { electronAPI?: Bridge }).electronAPI : undefined);

/** Mirror one call event to main, if its kind is on the list. Never throws. */
export function mirrorBreadcrumb(kind: string, detail: CallEventDetail | undefined, send: Bridge['perfBreadcrumb'] = bridge()?.perfBreadcrumb): boolean {
    if (!BREADCRUMB_KINDS.has(kind) || typeof send !== 'function') return false;
    try { send(`call:${kind}`, formatBreadcrumbDetail(detail)); return true; } catch { return false; }
}
