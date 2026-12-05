// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { isStaleBearer } from '../utils/bootRefresh';

// Refresh-token races that end in a logout. The server answers a re-presented,
// already-rotated refresh token with a theft response that signs out EVERY device
// on the account, so the client must never lose, overwrite or double-spend one.
const store = new Map<string, string>();
const flushDurable = vi.fn(async (_keys: string[]) => {});
vi.mock('../utils/secureLocalStore', () => {
    const api = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
        whenAccountReady: async () => {},
        flushDurable: (k: string[]) => flushDurable(k),
    };
    return { default: api, secureLocalStore: api };
});
const post = vi.fn(); const get = vi.fn();
vi.mock('axios', () => ({ default: {
    post: (...a: unknown[]) => post(...a),
    get: (...a: unknown[]) => get(...a),
    isAxiosError: (e: unknown) => !!(e as { isAxiosError?: boolean } | null)?.isAxiosError,
} }));

import { AuthProvider, useAuth } from './AuthContext';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const jwt = (expInSeconds: number) => `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expInSeconds }))}.s`;
let latest: ReturnType<typeof useAuth> | null = null;
// eslint-disable-next-line react-hooks/globals -- test probe
const Probe: React.FC = () => { latest = useAuth(); return null; };
let root: Root | null = null;
const refreshCalls = () => (post.mock.calls as unknown[][]).filter(c => String(c[0]).includes('/auth/refresh'));

beforeEach(async () => {
    store.clear(); post.mockReset(); get.mockReset(); flushDurable.mockClear(); latest = null;
    // Fresh access token (7 d left): boot takes the no-refresh branch.
    store.set('cipherline_token', jwt(7 * 86400)); store.set('cipherline_user_id', 'u1');
    store.set('cipherline_device_id', 'd1'); store.set('cipherline_refresh_token', 'r0');
    get.mockResolvedValue({ data: { user_id: 'u1', username: 'x', email: null, discriminator: 1, bio: null, avatar_url: null, banner_url: null } });
    root = createRoot(document.createElement('div'));
    await act(async () => { root!.render(React.createElement(AuthProvider, null, React.createElement(Probe))); });
});
afterEach(async () => { await act(async () => { root?.unmount(); }); root = null; });

describe('refreshAccessToken races', () => {
    it('single-flight: concurrent callers share ONE request and all get its token', async () => {
        const newTok = jwt(7 * 86400);
        post.mockResolvedValue({ data: { access_token: newTok, refresh_token: 'r1' } });
        let out: (string | null)[] = [];
        await act(async () => { out = await Promise.all([latest!.refreshAccessToken(), latest!.refreshAccessToken(), latest!.refreshAccessToken()]); });
        expect(refreshCalls().length).toBe(1);
        expect(out).toEqual([newTok, newTok, newTok]);
        expect(store.get('cipherline_refresh_token')).toBe('r1');
    });

    it('waits until the rotated pair is durable before handing the token out', async () => {
        const newTok = jwt(7 * 86400);
        post.mockResolvedValue({ data: { access_token: newTok, refresh_token: 'r1' } });
        let release!: () => void;
        flushDurable.mockImplementationOnce(() => new Promise<void>(r => { release = r; }));
        let result: string | null = null; let done = false;
        await act(async () => { void latest!.refreshAccessToken().then(t => { result = t; done = true; }); });
        await act(async () => { await new Promise(r => setTimeout(r, 20)); });
        expect(flushDurable).toHaveBeenCalledWith(['cipherline_token', 'cipherline_refresh_token']);
        expect(done).toBe(false);
        await act(async () => { release(); await new Promise(r => setTimeout(r, 5)); });
        expect(done).toBe(true); expect(result).toBe(newTok);
    });

    it('a rejection of a refresh token that was replaced mid-flight does NOT sign out', async () => {
        const pairFromPasswordChange = jwt(7 * 86400);
        post.mockImplementation(async () => {
            // updateTokens() lands while the request is in flight; the old token is then rejected.
            latest!.updateTokens(pairFromPasswordChange, 'r-pw');
            throw { isAxiosError: true, response: { status: 401 } };
        });
        let out: string | null = null;
        await act(async () => { out = await latest!.refreshAccessToken(); });
        expect(out).toBe(pairFromPasswordChange);
        expect(store.get('cipherline_refresh_token')).toBe('r-pw');
        expect(latest!.isAuthenticated).toBe(true);
    });

    it('a success that lands after sign-out does not resurrect the session', async () => {
        post.mockImplementation(async () => {
            latest!.logout();
            return { data: { access_token: jwt(7 * 86400), refresh_token: 'r1' } };
        });
        await act(async () => { await latest!.refreshAccessToken(); });
        expect(store.has('cipherline_refresh_token')).toBe(false);
        expect(store.has('cipherline_token')).toBe(false);
    });

    it('control: a genuine 401 on the unchanged token still signs out', async () => {
        post.mockRejectedValue({ isAxiosError: true, response: { status: 401 } });
        await act(async () => { await latest!.refreshAccessToken(); });
        expect(latest!.isAuthenticated).toBe(false);
        expect(store.has('cipherline_refresh_token')).toBe(false);
    });

    it('a 400 or 403 from refresh keeps the session (proxy / WAF, not a verdict on the token)', async () => {
        for (const status of [400, 403]) {
            post.mockRejectedValueOnce({ isAxiosError: true, response: { status } });
            await act(async () => { await latest!.refreshAccessToken(); });
            expect(latest!.isAuthenticated).toBe(true);
            expect(store.get('cipherline_refresh_token')).toBe('r0');
        }
    });

    it('a slow refresh (20 s) is adopted through the same single flight and never re-sent', async () => {
        vi.useFakeTimers();
        try {
            const newTok = jwt(7 * 86400);
            post.mockImplementation(() => new Promise(r => setTimeout(() => r({ data: { access_token: newTok, refresh_token: 'r1' } }), 20_000)));
            let a: string | null = null; let b: string | null = null;
            await act(async () => { void latest!.refreshAccessToken().then(t => { a = t; }); });
            await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
            // Past boot's 15 s patience, a second caller still joins the in-flight request.
            await act(async () => { void latest!.refreshAccessToken().then(t => { b = t; }); });
            await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
            expect(refreshCalls().length).toBe(1);
            expect((post.mock.calls[0] as unknown[])[2]).toMatchObject({ timeout: 40_000 });
            expect(a).toBe(newTok); expect(b).toBe(newTok);
            expect(store.get('cipherline_refresh_token')).toBe('r1');
        } finally { vi.useRealTimers(); }
    });

    it('control: 5xx, 429 and network errors keep the session', async () => {
        for (const e of [{ isAxiosError: true, response: { status: 503 } }, { isAxiosError: true, response: { status: 429 } }, { isAxiosError: true }]) {
            post.mockRejectedValueOnce(e);
            await act(async () => { await latest!.refreshAccessToken(); });
            expect(latest!.isAuthenticated).toBe(true);
            expect(store.get('cipherline_refresh_token')).toBe('r0');
        }
    });
});

describe('isStaleBearer (401 retry without a second rotation)', () => {
    it('is stale only when the request used a different token than the stored one', () => {
        expect(isStaleBearer('Bearer old', 'new')).toBe(true);
        expect(isStaleBearer('Bearer same', 'same')).toBe(false);
        expect(isStaleBearer(undefined, 'new')).toBe(false);
        expect(isStaleBearer('Bearer old', null)).toBe(false);
    });
});
