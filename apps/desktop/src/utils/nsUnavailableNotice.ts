/**
 * The "Noise suppression unavailable" notice for one call.
 *
 * voiceProcessor fires `onNsUnavailable` from six places (worker error, init
 * catch, Light/Speex stage, ...), and the pipeline can be rebuilt many times in
 * a call, so the callback can fire repeatedly (reported 2026-11-27: ~12 stacked
 * identical toasts while the Windows mic was muted). Telemetry still counts
 * every occurrence; the user is told once, and the toast carries a dedupe key
 * so even a second handler instance can never stack a copy.
 */
import * as i18n from '../i18n';
export interface NsUnavailableToast {
    key: string;
    kind: 'warning';
    title: string;
    message: string;
}

export const NS_UNAVAILABLE_TOAST_KEY = 'call-ns-unavailable';

export function createNsUnavailableHandler(deps: {
    recordTelemetry: () => void;
    push: (t: NsUnavailableToast) => void;
}): () => void {
    let shown = false;
    return () => {
        deps.recordTelemetry();
        if (shown) return;
        shown = true;
        deps.push({
            key: NS_UNAVAILABLE_TOAST_KEY,
            kind: 'warning',
            title: i18n.t('Noise suppression unavailable'),
            message: i18n.t('Couldn\'t start noise suppression for this call — your voice is still being sent, just unprocessed.'),
        });
    };
}
