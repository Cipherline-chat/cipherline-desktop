// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { helperEnv } from '../helper/real';

afterEach(() => vi.unstubAllGlobals());

describe('the helper’s file pieces', () => {
    it('go up saying the content type their upload link signs, and carry no credentials', async () => {
        const fetch = vi.fn(async () => new Response(null, { status: 200 }));
        vi.stubGlobal('fetch', fetch);
        await helperEnv().put('https://storage.example/helper-files/a/0?X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost', new Uint8Array([1, 2, 3]));
        expect(fetch).toHaveBeenCalledWith(expect.stringContaining('helper-files'), expect.objectContaining({ method: 'PUT', credentials: 'omit', headers: { 'Content-Type': 'application/octet-stream' } }));
    });
});
