/** Bot pictures (contract 9.5.e): the React side of utils/apps/appImages.ts. */
import { useEffect, useState } from 'react';
import { loadAppImage, parseAppImage, peekAppImage, type AppImage, type AppImageSource } from '../../utils/apps/appImages';

/** The read route for a bot's icon. */
export const appIconSource = (appId: string): AppImageSource => ({ kind: 'app', appId, which: 'icon' });

/**
 * The decrypted picture's object URL, or null while it loads and whenever it can not be shown (the caller keeps its
 * letter tile). A picture already in the cache is returned on the first render, so there is no flash.
 */
export function useAppImage(image: AppImage | null | undefined, source: AppImageSource | null | undefined): string | null {
    const ref = parseAppImage(image);
    const k = ref && source
        ? `${ref.attachment_id}:${ref.sha256}|a:${source.appId}:${source.which}`
        : '';
    const [loaded, setLoaded] = useState<{ k: string; url: string | null } | null>(null);
    useEffect(() => {
        if (!k || !ref || !source || peekAppImage(ref) !== undefined) return;
        let live = true;
        void loadAppImage(ref, source).then((url) => { if (live) setLoaded({ k, url }); });
        return () => { live = false; };
    }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
    if (!k || !ref) return null;
    const cached = peekAppImage(ref);
    if (cached !== undefined) return cached;
    return loaded?.k === k ? loaded.url : null;
}
