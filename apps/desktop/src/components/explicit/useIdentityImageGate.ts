/**
 * `const allowed = useIdentityImageGate();  if (!(await allowed(blob))) return;`
 *
 * The upload gate for pictures everyone sees: profile pictures and banners, server icons and banners, group pictures. An explicit picture is
 * REFUSED with a calm toast (no "Use anyway", and independent of the uploader's own blur setting). Local only: see utils/explicitBlur/sharedAssets.ts.
 * A check that cannot run lets the picture through (fail open, see utils/explicitBlur/sharedAssetGate.ts).
 */
import { useCallback, useEffect, useRef } from 'react';
import { useToast } from '../../contexts/ToastContext';
import { assertIdentityImageAllowed, isExplicitImageError } from '../../utils/explicitBlur/sharedAssetGate';
import { t } from '../../i18n';

export function useIdentityImageGate(): (blob: Blob) => Promise<boolean> {
    const toast = useToast();
    const toastRef = useRef(toast);
    useEffect(() => { toastRef.current = toast; });
    return useCallback(async (blob: Blob) => {
        try { await assertIdentityImageAllowed(blob); return true; }
        catch (e) {
            if (isExplicitImageError(e)) { toastRef.current.push({ kind: 'error', title: t('Picture not used'), message: e.message }); return false; }
            return true;
        }
    }, []);
}
