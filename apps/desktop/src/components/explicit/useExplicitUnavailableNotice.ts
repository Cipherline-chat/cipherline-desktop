/**
 * Shows the one-time "Explicit-image blur isn't working on this device" toast (decision D3: a personal-setting
 * check that could not run fails OPEN, so the viewer is told once instead of being left to assume they are protected).
 * Mounted once, by the Dashboard. Privacy rule: see utils/explicitBlur/classifier.ts; the toast names no image.
 */
import { useEffect } from 'react';
import { useToast } from '../../contexts/ToastContext';
import { UNAVAILABLE_NOTICE_TEXT, subscribeUnavailableNotice } from '../../utils/explicitBlur/settings';

export function useExplicitUnavailableNotice(): void {
    const toast = useToast();
    useEffect(() => subscribeUnavailableNotice(() => {
        toast.push({ kind: 'info', message: UNAVAILABLE_NOTICE_TEXT, key: 'explicit-blur-unavailable' });
    }), [toast]);
}
