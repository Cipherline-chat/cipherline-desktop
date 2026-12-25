/**
 * The Dashboard chunk loader, shared by App (React.lazy) and main.tsx (early start). One import() promise, so starting it
 * early costs nothing extra: React.lazy picks up the same module when it renders.
 */
let pending: Promise<typeof import('../components/Dashboard')> | null = null;

export function loadDashboard(): Promise<typeof import('../components/Dashboard')> {
    if (!pending) {
        pending = import('../components/Dashboard').catch(err => reloadOnce(err));
        // A failed load (chunk missing after an update) may be retried by the next render.
        pending.catch(() => { pending = null; });
    }
    return pending;
}

/** A chunk that will not load (the app's files changed under it) is fixed by a reload. Once per window, so never a loop. */
function reloadOnce(err: unknown): Promise<never> {
    const KEY = 'cl_chunk_reload';
    if (typeof window === 'undefined' || window.sessionStorage.getItem(KEY)) throw err;
    window.sessionStorage.setItem(KEY, '1');
    window.location.reload();
    return new Promise<never>(() => { });
}

/** Start loading the Dashboard now when this device has a saved session (the next screen will be the Dashboard). */
export function preloadDashboardIfSignedIn(hasSession: boolean): void {
    if (hasSession) void loadDashboard().catch(() => undefined);
}
