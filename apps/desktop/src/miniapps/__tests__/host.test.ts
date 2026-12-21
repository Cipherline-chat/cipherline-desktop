import { describe, expect, it, vi } from 'vitest';
import { MiniappHostCallError, wrapRawHost, type RawMiniappsHost } from '../host';

const ok = <T,>(value: T) => Promise.resolve({ ok: true as const, value });

describe('platform host adapter (P3/P4 surface)', () => {
    it('prepare = ensureRelease then frameOpen; the frame address always comes from the host', async () => {
        const raw = {
            ensureRelease: vi.fn(() => ok({ bundle_hash: 'h'.repeat(32), host: 'h', app_id: 'cl.boardnight', version: '1', release_id: 'r' })),
            frameOpen: vi.fn(() => ok({ frameId: 'f1', url: 'http://clapp.localhost/hhh/index.html', host: 'h' })),
        } as unknown as RawMiniappsHost;
        const h = wrapRawHost(raw);
        expect(await h.prepare({ release_id: 'r', token: 'T' })).toEqual({ frame_id: 'f1', frame_src: 'http://clapp.localhost/hhh/index.html' });
        expect((raw.frameOpen as ReturnType<typeof vi.fn>).mock.calls[0][0]).toEqual({ bundle_hash: 'h'.repeat(32) });
    });

    it('turns {ok:false} into a typed error and maps stop reasons', async () => {
        let cb: ((x: { frame_id: string; reason: string }) => void) | null = null;
        const raw = {
            open: () => Promise.resolve({ ok: false, code: 'MINIAPP_BAD_SIGNATURE', message: 'no' }),
            onFrameStopped: (f: typeof cb) => { cb = f; return () => undefined; },
        } as unknown as RawMiniappsHost;
        const h = wrapRawHost(raw);
        await expect(h.open({} as never, {} as never, 'pub')).rejects.toBeInstanceOf(MiniappHostCallError);
        const seen: string[] = [];
        h.onFrameStopped(e => seen.push(e.reason));
        cb!({ frame_id: 'f', reason: 'left_page' });
        cb!({ frame_id: 'f', reason: 'memory' });
        cb!({ frame_id: 'f', reason: 'weird' });
        expect(seen).toEqual(['navigated', 'memory', 'failed']);
    });
});
