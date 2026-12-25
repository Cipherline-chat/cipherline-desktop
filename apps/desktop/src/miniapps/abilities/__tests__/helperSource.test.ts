import { afterEach, describe, expect, it, vi } from 'vitest';
import { helperLiveSource } from '../small/helperSource';
import type { HelperEnv } from '../helper/env';

const record = { epoch: 1, nonce: 'n', ct: 'c', sig: 's' };
const send = vi.fn(async (_m: string, path: string) => (path === 'helpers'
    ? { me: 'u', may_manage: false, channel_id: 'c1', tier: 'free', helpers: [{ id: 'h1', name: 'Rig', online: true, last_seen_ms: 1, record, author_user_id: 'a', author_device_id: 'd', plugins: [] }] }
    : { states: [{ helper: 'h1', name: 'ac.session', epoch: 1, post: 'sealed', at_ms: 50 }, { helper: 'stranger', name: 'ac.session', epoch: 1, post: 'x', at_ms: 60 }] }));
const env = (): HelperEnv => ({
    rest: () => ({ send: send as never }),
    identity: () => ({ userId: 'u', deviceId: 'd' }),
    authorKey: async () => 'pub',
} as unknown as HelperEnv);
const host = { helper: vi.fn(async (op: string) => (op === 'openPost' ? { value: 'Practice', n: 1 } : {})) };

afterEach(() => { vi.useRealTimers(); });

describe('live card values from a helper (§42, §37.1)', () => {
    it('reads the checked helper\'s state, one request for all cards of an app', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const source = helperLiveSource({ token: () => 't', host: () => host as never, env: async () => env() });
        const [a, b] = await Promise.all([source.read({ installId: 'i', name: 'ac.session' }), source.read({ installId: 'i', name: 'other' })]);
        expect(a).toEqual({ value: 'Practice', at_ms: 50 });
        expect(b).toBeNull();
        expect(await source.read({ installId: 'i', helper: 'stranger', name: 'ac.session' })).toBeNull();
        expect(send).toHaveBeenCalledTimes(2); // the list and the states, once
        vi.setSystemTime(Date.now() + 5000);
        await source.read({ installId: 'i', name: 'ac.session' });
        expect(send).toHaveBeenCalledTimes(4);
    });

    it('nothing when signed out or on a build without the helper bridge', async () => {
        expect(await helperLiveSource({ token: () => null, host: () => host as never }).read({ installId: 'i', name: 'n' })).toBeNull();
        expect(await helperLiveSource({ token: () => 't', host: () => ({}) as never }).read({ installId: 'i', name: 'n' })).toBeNull();
    });
});
