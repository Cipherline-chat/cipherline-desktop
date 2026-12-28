import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchPicture, toPicture, toScreenshots, MAX_SCREENSHOTS } from './storePictures';

const sha = 'a'.repeat(64);
const pic = { url: `/store/apps/media/${sha}.jpg`, sha256: sha, width: 1200, height: 630 };

afterEach(() => vi.unstubAllGlobals());

describe('store pictures from the API', () => {
    it('takes a picture that looks as it should', () => {
        expect(toPicture({ ...pic, extra: 1 })).toEqual(pic);
    });

    it('takes no address but the store’s own picture route', () => {
        for (const url of ['https://elsewhere.example/x.jpg', '//elsewhere.example/x.jpg', `/store/apps/media/${sha}.jpg?x=1`, '/v1/users/me']) {
            expect(toPicture({ ...pic, url })).toBeNull();
        }
        expect(toPicture({ ...pic, width: 0 })).toBeNull();
        expect(toPicture(null)).toBeNull();
    });

    it('keeps at most six screenshots and drops the broken ones', () => {
        const list = [{ url: 'nope' }, ...Array.from({ length: 9 }, (_, i) => ({ ...pic, caption: i ? `c${i}` : 5 }))];
        const got = toScreenshots(list);
        expect(got.length).toBeLessThanOrEqual(MAX_SCREENSHOTS);
        expect(got[0].caption).toBe('');
        expect(toScreenshots(undefined)).toEqual([]);
    });

    it('refuses bytes that are not the listed picture', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]))));
        await expect(fetchPicture(pic)).rejects.toThrow('hash');
    });
});
