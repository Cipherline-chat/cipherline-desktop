import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A reload of the window: the module starts over, sessionStorage stays. */
const load = async () => { vi.resetModules(); const { miniappsStore } = await import('../store'); miniappsStore.setAccount('u1'); return miniappsStore; };
const view = (sessionId: string, roomy = true) => ({ installId: 'i1', channelId: 'c1', serverId: 's', appId: 'cl.boardnight', releaseId: 'r', sessionId, layout: 'center' as const, roomy });

describe('the room comes back after a reload (apps tally A7)', () => {
    beforeEach(() => {
        const kept = new Map<string, string>();
        vi.stubGlobal('sessionStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('remembers the table the member was at', async () => {
        const before = await load();
        before.open(view('i1'));
        before.setSession('i1', 'table');
        expect((await load()).roomBeforeReload('i1')).toBe('table');
    });

    it('also after the frame was unloaded', async () => {
        const before = await load();
        before.open(view('table'));
        before.dropView('i1');
        expect((await load()).roomBeforeReload('i1')).toBe('table');
    });

    it('forgets it in the lobby and when the app is closed', async () => {
        let store = await load();
        store.open(view('table'));
        store.setSession('i1', 'i1');
        expect((await load()).roomBeforeReload('i1')).toBeUndefined();
        store = await load();
        store.open(view('table'));
        store.close('i1');
        expect((await load()).roomBeforeReload('i1')).toBeUndefined();
    });

    it('keeps nothing for an app without rooms, and nothing for another account', async () => {
        const before = await load();
        before.open(view('game', false));
        expect((await load()).roomBeforeReload('i1')).toBeUndefined();
        before.open(view('table'));
        const other = await load();
        other.setAccount('u2');
        expect(other.roomBeforeReload('i1')).toBeUndefined();
    });
});
