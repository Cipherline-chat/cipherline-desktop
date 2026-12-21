// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Owner report 2026-12-15: 767 cold-picture downloads in two minutes, 413 of them 429 (per-route bucket 300 / 60 s).
// Cold loads must go through one gate, and a 429 must hold them and go again, not leave a blank picture.

let blocked = true;
const get = vi.fn(async (url: string) => {
    if (/\/download$/.test(String(url))) {
        if (blocked) { blocked = false; throw Object.assign(new Error('429'), { response: { status: 429, headers: { 'retry-after': '5' } } }); }
        return { data: { download_url: 'https://blob.test/x', mime_type: 'image/jpeg' } };
    }
    return { data: new Blob(['x']) };
});
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => (get as (...x: unknown[]) => unknown)(...a) } }));
vi.mock('../utils/avatarKeyStore', () => ({ loadAvatarKey: async () => ({ keyB64: 'k', nonceB64: 'n' }), saveAvatarKey: async () => true, deleteAvatarKey: async () => {} }));
vi.mock('../utils/attachmentCache', () => ({ getAvatarBlob: async () => null, putAvatarBlob: async () => {}, deleteAvatarBlob: async () => {} }));
vi.mock('../utils/crypto', () => ({ importKeyFromBase64: async () => ({}), decryptBlob: async () => new Blob(['img'], { type: 'image/jpeg' }) }));
vi.mock('../contexts/HydrationContext', () => ({ useHydrationGeneration: () => 0 }));
vi.mock('../utils/downscaleImage', () => ({ downscaleStill: async (b: Blob) => b, targetEdgeForDpr: () => 128 }));

const mod = await import('./useEncryptedAvatar');
const gate = await import('../utils/avatarNetGate');

beforeEach(() => {
    blocked = true; get.mockClear();
    (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () => `blob:${Math.random()}`;
    (URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => {};
});

describe('cold picture requests', () => {
    it('a 429 starts a shared block from Retry-After and the refused load goes again after it', async () => {
        let t = 1_000_000;
        const waits: number[] = [];
        mod.__resetAvatarCaches();
        gate.__resetAvatarNetGate({ now: () => t, sleep: async ms => { waits.push(ms); t += ms; } });
        const url = await mod.loadAvatarToCache('a-1', 'tok');
        expect(url).not.toBeNull();
        expect(waits.some(w => w >= 5000)).toBe(true);
        expect(get.mock.calls.filter(c => /\/download$/.test(String(c[0]))).length).toBe(2);
    });

    it('is paced under the API bucket once the burst is spent', async () => {
        let t = 1_000_000;
        const waits: number[] = [];
        blocked = false;
        mod.__resetAvatarCaches();
        gate.__resetAvatarNetGate({ burst: 2, now: () => t, sleep: async ms => { waits.push(ms); t += ms; } });
        for (let i = 0; i < 5; i++) await mod.loadAvatarToCache(`b-${i}`, 'tok');
        expect(waits.length).toBe(3);
        expect(waits.every(w => w <= gate.NET_GATE_REFILL_MS)).toBe(true);
    });
});
