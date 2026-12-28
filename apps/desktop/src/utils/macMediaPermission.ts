/**
 * macOS refuses the screen, camera or microphone silently after the first
 * system prompt, so when a capture fails we ask the OS whether that is why and,
 * if it is, offer the right System Settings pane. Windows, Linux and older
 * preloads never get a toast.
 */
import { t } from '../i18n';
import type { ToastInput } from '../contexts/ToastContext';

export type MacMediaKind = 'screen' | 'camera' | 'microphone';

/** Is `status` (Electron getMediaAccessStatus) the reason a capture of `kind` failed? */
export function isMacMediaBlocked(kind: MacMediaKind, status: string | null | undefined): boolean {
    if (status === 'denied' || status === 'restricted') return true;
    // Camera and mic have a system prompt that may still be on screen; screen
    // recording only ever gets the one, so "not decided" means not allowed.
    return kind === 'screen' && status === 'not-determined';
}

export function macMediaBlockedToast(kind: MacMediaKind, onOpenSettings: () => void): ToastInput {
    const copy = kind === 'screen'
        ? { title: t('macOS needs permission to share your screen'), message: t('macOS blocked the capture. Turn on Cipherline under Privacy & Security → Screen Recording, then quit and reopen Cipherline.') }
        : kind === 'camera'
            ? { title: t('macOS needs permission to use your camera'), message: t('Turn on Cipherline under Privacy & Security → Camera, then quit and reopen Cipherline.') }
            : { title: t('macOS needs permission to use your microphone'), message: t('Turn on Cipherline under Privacy & Security → Microphone, then quit and reopen Cipherline.') };
    return {
        kind: 'warning',
        ...copy,
        key: `mac-media-${kind}`,
        durationMs: 20_000,
        action: { label: t('Open System Settings'), onClick: onOpenSettings },
    };
}

/** Toast if macOS is what's blocking `kind`. Resolves true when it showed one. Never throws. */
export async function warnIfMacMediaBlocked(kind: MacMediaKind, push: (toast: ToastInput) => void): Promise<boolean> {
    const api = window.electronAPI;
    if (api?.platform !== 'mac') return false;
    try {
        const status = kind === 'screen' ? await api.getScreenCaptureAccess?.() : await api.getMediaAccess?.(kind);
        if (!isMacMediaBlocked(kind, status)) return false;
    } catch {
        return false;
    }
    push(macMediaBlockedToast(kind, () => {
        void (kind === 'screen' ? api.openScreenRecordingSettings?.() : api.openMediaPrivacySettings?.(kind));
    }));
    return true;
}
