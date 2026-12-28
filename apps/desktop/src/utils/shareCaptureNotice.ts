/**
 * What the Windows host says about a share's capture when it is not going the usual way (apps/desktop-host/src/share.rs): the usual
 * capture method gave no picture and another one took over (`capture_fallback`), or none of them gave one and the share ended
 * (`capture_failed`). The host sends a code; the words are here.
 */
import { t } from '../i18n';

export type ShareCaptureNotice = 'capture_fallback' | 'capture_failed';

/** The code in a host message, or null for anything else (a newer host may know more codes). */
export function parseShareCaptureNotice(raw: unknown): ShareCaptureNotice | null {
    const code = raw && typeof raw === 'object' ? (raw as { code?: unknown }).code : null;
    return code === 'capture_fallback' || code === 'capture_failed' ? code : null;
}

export function shareCaptureNoticeText(code: ShareCaptureNotice): string {
    return code === 'capture_fallback'
        ? t("The usual way to capture your screen didn't work on this PC, so Cipherline switched to another one.")
        : t("Your screen share ended because Windows didn't give Cipherline a picture of it. Try sharing a different screen or window.");
}

/** A native share's end that is not the shared source going away (or a stop): it is started again the normal way, once. */
export function nativeEndIsOwn(reason: string): boolean {
    return /^(source_ended|stopped)/.test(reason) && reason !== 'source_ended:capture_failed';
}
