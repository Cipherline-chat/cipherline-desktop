import { describe, expect, it, vi } from 'vitest';
import { wrapRawHost, type RawMiniappsHost } from '../host';

const ok = <T,>(value: T) => Promise.resolve({ ok: true as const, value });
const rel = { bundle_hash: 'h', host: 'x', app_id: 'a', version: '1', release_id: 'r' };

describe('warming an app', () => {
    it('a press while it warms waits for the same download', async () => {
        let finish!: () => void;
        const ensureRelease = vi.fn(() => new Promise<{ ok: true; value: typeof rel }>((res) => { finish = () => res({ ok: true, value: rel }); }));
        const host = wrapRawHost({ ensureRelease, frameOpen: () => ok({ frameId: 'f', url: 'u', host: 'x' }) } as unknown as RawMiniappsHost);
        const req = { release_id: 'r', token: 't', trust: { install_id: 'i' } };
        const warm = host.warm!(req);
        const press = host.prepare(req);
        expect(ensureRelease).toHaveBeenCalledTimes(1);
        finish();
        await warm;
        expect(await press).toEqual({ frame_id: 'f', frame_src: 'u' });
        // Once it is done, the next open asks the host again (it checks for a removed release).
        void host.prepare(req);
        expect(ensureRelease).toHaveBeenCalledTimes(2);
    });
});
