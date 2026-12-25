import { useEffect, useRef } from 'react';
import { ensureOtherServerEmojis } from './index';

/** Long enough after launch that nothing on screen is still loading. */
export const OTHER_SERVER_EMOJI_PREFETCH_DELAY_MS = 4_000;

/**
 * Fetch every server's custom emojis once, a few seconds after launch, so the
 * picker's "Other servers" sections are already there the first time it opens.
 * One run per signed-in token presence; the picker refreshes stale lists.
 */
export function usePrefetchOtherServerEmojis(token: string | null, servers: readonly { server_id: string }[]): void {
    const done = useRef(false);
    const latest = useRef({ token, servers });
    useEffect(() => { latest.current = { token, servers }; });
    const ready = !!token && servers.length > 0;
    useEffect(() => {
        if (!ready) { done.current = false; return; }
        if (done.current) return;
        const timer = setTimeout(() => {
            done.current = true;
            const { token: t, servers: s } = latest.current;
            void ensureOtherServerEmojis(t, s.map(x => x.server_id));
        }, OTHER_SERVER_EMOJI_PREFETCH_DELAY_MS);
        return () => clearTimeout(timer);
    }, [ready]);
}
