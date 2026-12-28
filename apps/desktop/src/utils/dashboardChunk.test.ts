// The app's files change under a running window after an update, and the Dashboard chunk then will not load (report 6aa37840).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const gone = () => { throw new TypeError('Failed to fetch dynamically imported module'); };
let reload: ReturnType<typeof vi.fn>;
let store: Map<string, string>;

/** A fresh module, as after a page load; sessionStorage (the `store`) outlives the reload. */
async function freshLoader(chunk: () => unknown) {
    vi.resetModules();
    vi.doMock('../components/Dashboard', chunk as () => Record<string, unknown>);
    return (await import('./dashboardChunk')).loadDashboard;
}
/** Resolves to 'pending' when the promise has not settled shortly. */
const settled = (p: Promise<unknown>) => Promise.race([p.then(() => 'loaded', () => 'failed'), new Promise((r) => setTimeout(() => r('pending'), 200))]);

describe('loading the Dashboard after an update', () => {
    beforeEach(() => {
        reload = vi.fn();
        store = new Map();
        vi.stubGlobal('window', {
            location: { reload },
            sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } },
        });
    });
    afterEach(() => { vi.unstubAllGlobals(); vi.doUnmock('../components/Dashboard'); });

    it('reloads the window, and shows no error while the reload happens', async () => {
        const load = await freshLoader(gone);
        expect(await settled(load())).toBe('pending');
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reloads only once per window: a chunk that is still missing is an error, not a loop', async () => {
        await settled((await freshLoader(gone))());
        const load = await freshLoader(gone);
        expect(await settled(load())).toBe('failed');
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('a chunk that loads is not reloaded, and is asked for once', async () => {
        const load = await freshLoader(() => ({ default: () => null }));
        const first = load();
        expect(load()).toBe(first);
        expect(await settled(first)).toBe('loaded');
        expect(reload).not.toHaveBeenCalled();
    });
});
