/**
 * The windows this one renderer draws into: always the app's own, and the call pop-out while it is open. For code that
 * listens on `window` and must also hear a key press or a click made in the other window.
 */
const extra = new Set<Window>();
const changed = new Set<() => void>();

const alive = (w: Window): boolean => { try { return !w.closed; } catch { return false; } };

export function addViewWindow(w: Window): () => void {
    extra.add(w);
    for (const l of [...changed]) l();
    return () => { if (extra.delete(w)) for (const l of [...changed]) l(); };
}

export const viewWindows = (): Window[] => (typeof window === 'undefined' ? [] : [window, ...[...extra].filter(alive)]);

export function onViewWindowsChange(l: () => void): () => void {
    changed.add(l);
    return () => { changed.delete(l); };
}

/** `addEventListener` on every window there is now or later. `from` says which one it came from. */
export function listenAllWindows<K extends keyof WindowEventMap>(
    type: K, fn: (e: WindowEventMap[K], from: Window) => void, options?: AddEventListenerOptions | boolean,
): () => void {
    const on = new Map<Window, (e: WindowEventMap[K]) => void>();
    const sync = () => {
        const now = viewWindows();
        for (const [w, l] of on) if (!now.includes(w)) { on.delete(w); try { w.removeEventListener(type, l as EventListener, options); } catch { /* the window is gone */ } }
        for (const w of now) if (!on.has(w)) {
            const l = (e: WindowEventMap[K]) => fn(e, w);
            on.set(w, l);
            w.addEventListener(type, l as EventListener, options);
        }
    };
    sync();
    const off = onViewWindowsChange(sync);
    return () => { off(); for (const [w, l] of on) try { w.removeEventListener(type, l as EventListener, options); } catch { /* the window is gone */ } on.clear(); };
}

/** Test-only. */
export function __resetViewWindowsForTests(): void { extra.clear(); changed.clear(); }
