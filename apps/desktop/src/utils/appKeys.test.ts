import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
vi.mock('./secureLocalStore', () => ({ default: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } } }));
vi.mock('./holdKeyListeners', () => ({ attachFocusedHoldKey: () => () => {} }));

import { _resetAppKeys, openAppKeys, readAppKeys, setAppKeyBind } from './appKeys';

let state: (slot: string, down: boolean) => void = () => {};
const set = vi.fn(async (_slot: string, _combo: string | null) => ({ ok: true as const, watching: true }));
const keys = [{ id: 'squad', label: 'Squad' }, { id: 'all', label: 'Everyone' }];

beforeEach(() => {
    store.clear(); set.mockClear();
    vi.stubGlobal('window', { electronAPI: { setGlobalHoldKey: set, onGlobalHoldState: (cb: typeof state) => { state = cb; return () => {}; } } });
});
afterEach(() => { _resetAppKeys(); vi.unstubAllGlobals(); });

const flush = () => new Promise<void>(r => setTimeout(r, 0));

describe('app keys', () => {
    it('watches only keys the member set, tells the app down and up, and stops when the frame closes', async () => {
        const seen: Array<[string, boolean]> = [];
        const close = openAppKeys({ appId: 'a', name: 'A', keys, onKey: (id, down) => seen.push([id, down]) });
        expect(set).not.toHaveBeenCalled();
        setAppKeyBind('a', 'squad', 'numpad1');
        expect(set).toHaveBeenLastCalledWith('app-0', 'numpad1');
        await flush();
        state('push-to-talk', true);
        state('app-0', true);
        state('app-0', false);
        expect(seen).toEqual([['squad', true], ['squad', false]]);
        state('app-0', true);
        close();
        expect(seen.at(-1)).toEqual(['squad', false]);
        expect(set).toHaveBeenLastCalledWith('app-0', null);
    });
    it('one combo belongs to one app key', () => {
        openAppKeys({ appId: 'a', name: 'A', keys, onKey: () => {} });
        openAppKeys({ appId: 'b', name: 'B', keys, onKey: () => {} });
        setAppKeyBind('a', 'squad', 'f9');
        setAppKeyBind('b', 'all', 'f9');
        expect(readAppKeys().a.binds).toEqual({});
        expect(readAppKeys().b.binds).toEqual({ all: 'f9' });
    });
});
