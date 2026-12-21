import { useEffect, useRef, useState } from 'react';
import { hasRecentInput, subscribeInputRecency } from '../utils/inputRecency';

/** How often the passage of time alone (input ageing past the window) is noticed. */
const RECHECK_MS = 5_000;

/**
 * Whether a person has had real input within the auto-read window
 * (utils/inputRecency.ts). Flips true the instant input returns (the store
 * notifies), and false within RECHECK_MS of it ageing out.
 */
export function useRecentInput(): boolean {
    const [recent, setRecent] = useState<boolean>(() => hasRecentInput());
    useEffect(() => {
        // The recheck only matters while input is recent (to notice it ageing out); the return of input is
        // announced by the store, so a quiet window has no timer at all.
        let id: ReturnType<typeof setInterval> | null = null;
        const sync = () => {
            const now = hasRecentInput();
            setRecent(now);
            if (now && id === null) id = setInterval(sync, RECHECK_MS);
            else if (!now && id !== null) { clearInterval(id); id = null; }
        };
        sync();
        const unsub = subscribeInputRecency(sync);
        return () => { unsub(); if (id !== null) clearInterval(id); };
    }, []);
    return recent;
}

/** Run `cb` each time input returns after a quiet spell (not-recent -> recent). */
export function useOnInputReturn(cb: () => void): void {
    const ref = useRef(cb);
    useEffect(() => { ref.current = cb; });
    useEffect(() => {
        let was = hasRecentInput();
        let id: ReturnType<typeof setInterval> | null = null;
        const check = () => {
            const now = hasRecentInput();
            if (now && !was) ref.current();
            was = now;
            // Poll only while recent (to notice it ageing out); the store announces its return.
            if (now && id === null) id = setInterval(check, RECHECK_MS);
            else if (!now && id !== null) { clearInterval(id); id = null; }
        };
        check();
        const unsub = subscribeInputRecency(check);
        return () => { unsub(); if (id !== null) clearInterval(id); };
    }, []);
}
