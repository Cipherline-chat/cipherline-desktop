import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The two preload lanes, as promises rather than as an app.
 *
 * What is pinned here is the stuff that stops warming from turning into a boot
 * request storm, and the stuff that stops it from slowing down the thing it
 * exists to speed up:
 *   - the 6-at-a-time cap is process-wide, not per `preloadAvatars` call;
 *   - the same avatar asked for twice is one network pass;
 *   - background work joins foreground work, but never the other way round;
 *   - the rate budget is claimed only when a load really goes to the network.
 */

// ── Controllable network ─────────────────────────────────────────────────────
// One id can legitimately have MORE than one request outstanding (that is the
// whole point of the priority-inversion test), so this holds a LIST per id —
// keeping a single deferred silently stranded the first caller forever.
const pendingKeyRequests = new Map<string, Array<(v: unknown) => void>>();
const keyUrls: string[] = [];
/** ids whose /key call should hang until the test releases it. */
const hangingKeys = new Set<string>();

const idFromUrl = (u: string) => u.split('/attachments/')[1]?.split('/')[0] ?? '';

const axiosGet = vi.fn(async (u: string) => {
    if (u.includes('/key')) {
        keyUrls.push(u);
        const id = idFromUrl(u);
        if (hangingKeys.has(id)) {
            await new Promise(res => {
                const waiters = pendingKeyRequests.get(id) ?? [];
                waiters.push(res);
                pendingKeyRequests.set(id, waiters);
            });
        }
        return { data: { file_key_b64: 'K', file_nonce_b64: 'N' } };
    }
    if (u.includes('/download')) return { data: { download_url: 'https://media/x', mime_type: 'image/png' } };
    if (u.startsWith('https://media')) return { data: new Blob(['cipher']) };
    throw new Error('unexpected ' + u);
});
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => axiosGet(...(a as [string])) } }));

vi.mock('../utils/avatarKeyStore', () => ({
    loadAvatarKey: async () => null,
    saveAvatarKey: async () => true,
    deleteAvatarKey: async () => {},
}));

// ── Controllable IndexedDB tier ──────────────────────────────────────────────
const idbHits = new Set<string>();
vi.mock('../utils/attachmentCache', () => ({
    getAvatarBlob: async (id: string) => (idbHits.has(id) ? new Blob(['plain']) : null),
    putAvatarBlob: async () => {},
    deleteAvatarBlob: async () => {},
}));

vi.mock('../utils/crypto', () => ({
    importKeyFromBase64: async () => ({}),
    decryptBlob: async () => new Blob(['plain']),
}));

vi.mock('../contexts/HydrationContext', () => ({ useHydrationGeneration: () => 0 }));

import {
    preloadAvatarsBackground,
    preloadAvatar,
    __preloadInFlightCount,
    __preloadTuning,
} from './useEncryptedAvatar';

const TOKEN = 't';
/** Let queued microtasks and the mocked async cache reads settle. */
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };
const keyCallsFor = (id: string) => keyUrls.filter(u => idFromUrl(u) === id).length;

beforeEach(() => {
    (globalThis as { URL: typeof URL }).URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`);
    (globalThis as { URL: typeof URL }).URL.revokeObjectURL = vi.fn();
});

/**
 * Owner report 2026-12-11: after a restart, a server's chat and member list
 * showed almost no pictures for about a minute, then they all arrived. The
 * background warmer used to wait for its rate token while HOLDING one of the
 * six shared slots, so once its burst was spent every slot sat parked on the
 * 1.6 s refill and a foreground preload of an on-screen avatar queued behind
 * them. Own file: it deliberately drains the module-level rate budget.
 */
describe('background pacing never holds a slot', () => {
    it('a foreground preload starts at once even while the warm queue is rate-paced', async () => {
        const warm = Array.from({ length: 30 }, (_, i) => `WARM${i}`);
        void preloadAvatarsBackground(warm, TOKEN);
        await settle();
        // Burst spent, the rest are waiting for tokens.
        expect(keyUrls.length).toBeLessThanOrEqual(__preloadTuning.WARM_NETWORK_BURST);

        const fg = preloadAvatar('ONSCREEN1', TOKEN);
        await settle();
        expect(keyCallsFor('ONSCREEN1')).toBe(1);
        await fg;
        // Waiting warms hold no slot.
        expect(__preloadInFlightCount()).toBe(0);
    });
});
