import { useEffect, useRef } from 'react';

/**
 * Ctrl/Cmd+Shift+L opens the lockdown dialog (SPEC 2.8: "global in a server"). The Safety page mounts it while it is open; the host
 * (Dashboard) can call it once, with its own `enabled`, to make it truly global. Never fires from a text field, so typing a capital L
 * with the modifiers held is not hijacked.
 */
export function useLockdownShortcut(onTrigger: () => void, enabled: boolean): void {
    const ref = useRef(onTrigger);
    useEffect(() => { ref.current = onTrigger; });
    useEffect(() => {
        if (!enabled) return;
        const h = (e: KeyboardEvent) => {
            if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey || e.key.toLowerCase() !== 'l') return;
            const t = e.target as HTMLElement | null;
            if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
            e.preventDefault();
            ref.current();
        };
        window.addEventListener('keydown', h);
        return () => window.removeEventListener('keydown', h);
    }, [enabled]);
}
