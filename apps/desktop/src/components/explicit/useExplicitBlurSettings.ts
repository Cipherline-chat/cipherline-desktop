import { useCallback, useEffect, useMemo, useState } from 'react';
import {
    EXPLICIT_BLUR_CHANGED,
    loadExplicitBlurSettings,
    updateExplicitBlurSettings,
    type ExplicitBlurSettings,
} from '../../utils/explicitBlur/settings';

/** Read-only view of the settings, in sync with every other mounted instance. */
export function useExplicitBlurSettings(): ExplicitBlurSettings {
    const [s, setS] = useState<ExplicitBlurSettings>(loadExplicitBlurSettings);
    useEffect(() => {
        const on = () => setS(loadExplicitBlurSettings());
        window.addEventListener(EXPLICIT_BLUR_CHANGED, on);
        // The store hydrates before render, but an account rebind can change what is on disk.
        on();
        return () => window.removeEventListener(EXPLICIT_BLUR_CHANGED, on);
    }, []);
    return s;
}

/** Settings plus setters (the Privacy & safety pane). */
export function useExplicitBlurSettingsControls() {
    const settings = useExplicitBlurSettings();
    const update = useCallback((patch: Partial<ExplicitBlurSettings>) => { updateExplicitBlurSettings(patch); }, []);
    return useMemo(() => ({ settings, update }), [settings, update]);
}
