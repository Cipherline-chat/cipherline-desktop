import { useEffect, useState } from 'react';
import { getMeta } from './discoveryApi';

/**
 * Whether this account may use Discover. The API keeps it to listed testers until the owner sets it public
 * (apps/api/src/common/preview-access.ts); for everyone else the rail button and the Server settings tab are hidden.
 * This is UX only: every Discover route enforces the same rule on the server.
 *
 * One request per signed-in token, shared by every caller. Until it answers, and if it fails, the answer is "no":
 * a button that appears a moment late is better than one that shows and then vanishes.
 */
const cache = new Map<string, Promise<boolean>>();

/** The cached answer for one token (exported for tests). */
export function askDiscoveryVisible(token: string): Promise<boolean> {
    let p = cache.get(token);
    if (!p) {
        p = getMeta(token).then(m => m.visible !== false, () => {
            cache.delete(token); // a network blip: ask again next time something mounts
            return false;
        });
        cache.set(token, p);
    }
    return p;
}

export function useDiscoveryVisible(token: string | null): boolean {
    const [state, setState] = useState<{ token: string | null; visible: boolean }>({ token: null, visible: false });
    useEffect(() => {
        if (!token) return;
        let live = true;
        void askDiscoveryVisible(token).then(v => { if (live) setState({ token, visible: v }); });
        return () => { live = false; };
    }, [token]);
    return !!token && state.token === token && state.visible;
}

/** Tests only. */
export function resetDiscoveryVisibleCache(): void { cache.clear(); }
