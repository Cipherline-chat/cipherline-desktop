import { describe, it, expect, vi, beforeEach } from 'vitest';

const post = vi.fn();
vi.mock('axios', () => ({ default: { post: (...a: unknown[]) => post(...a) } }));

const { checkPick, fitWithin, uploadReportImages, REPORT_IMAGE_LIMITS } = await import('./reportImages');

describe('checkPick', () => {
    it('accepts the four image types', () => {
        for (const type of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) expect(checkPick({ type, size: 1000 }, 0)).toBeNull();
    });
    it('refuses other types, huge files and a fifth picture', () => {
        expect(checkPick({ type: 'image/svg+xml', size: 10 }, 0)).toBe('type');
        expect(checkPick({ type: 'application/pdf', size: 10 }, 0)).toBe('type');
        expect(checkPick({ type: 'image/png', size: REPORT_IMAGE_LIMITS.maxPickBytes + 1 }, 0)).toBe('size');
        expect(checkPick({ type: 'image/png', size: 10 }, REPORT_IMAGE_LIMITS.maxPerParent)).toBe('limit');
    });
});

describe('fitWithin', () => {
    it('never enlarges and keeps the aspect ratio', () => {
        expect(fitWithin(800, 600, 1920)).toEqual({ width: 800, height: 600 });
        expect(fitWithin(3840, 2160, 1920)).toEqual({ width: 1920, height: 1080 });
        expect(fitWithin(1000, 4000, 1920)).toEqual({ width: 480, height: 1920 });
    });
});

describe('uploadReportImages', () => {
    beforeEach(() => post.mockReset());
    const imgs = [{ blob: new Blob(['a'], { type: 'image/webp' }) }, { blob: new Blob(['b'], { type: 'image/webp' }) }];

    it('posts each picture raw to the kind/id route with the token', async () => {
        post.mockResolvedValue({ data: {} });
        const r = await uploadReportImages('suggestion', 'abc', imgs, 'tok');
        expect(r).toEqual({ sent: 2, failed: 0, message: null });
        expect(post).toHaveBeenCalledTimes(2);
        const [url, body, cfg] = post.mock.calls[0];
        expect(String(url)).toMatch(/\/report-images\/suggestion\/abc$/);
        expect(body).toBe(imgs[0].blob);
        expect(cfg.headers.Authorization).toBe('Bearer tok');
        expect(cfg.headers['Content-Type']).toBe('image/webp');
    });

    it('stops at the first failure and reports the rest as failed', async () => {
        post.mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce({ response: { status: 429 } });
        const r = await uploadReportImages('diagnostic', 'abc', [...imgs, ...imgs], 'tok');
        expect(r).toEqual({ sent: 1, failed: 3, message: 'rate_limited' });
        expect(post).toHaveBeenCalledTimes(2);
    });
});
