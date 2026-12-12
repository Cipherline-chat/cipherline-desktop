import { describe, expect, it, vi } from 'vitest';
import { KeyFastPaths, type ChannelEpochs, type KeyFastPathsDeps } from './keyFastPaths';

const SV = 'server-1';
const CH = 'chan-1';
const now = Date.parse('2026-12-10T00:00:00Z');
const day = 86_400_000;
const iso = (agoDays: number) => new Date(now - agoDays * day).toISOString();
const epochs = (n: number, ageDays = 1): ChannelEpochs[] => [{
    channel_id: CH,
    epochs: Array.from({ length: n }, (_, i) => ({ epoch: i + 1, fingerprint_b64: `fp${i + 1}`, created_at: iso(ageDays + (n - i)) })),
}];

function setup(o: {
    modes?: { history_links: string; invite_keys: string };
    held?: Record<number, string>;
    links?: { channel_id: string; epoch: number; prev_link_b64: string }[];
    modesError?: number;
} = {}) {
    const held: Record<number, string> = { ...(o.held ?? {}) };
    const puts: { path: string; body: unknown }[] = [];
    const get = vi.fn(async (path: string) => {
        if (path.endsWith('/key-fast-paths')) {
            if (o.modesError) throw Object.assign(new Error('x'), { response: { status: o.modesError } });
            return o.modes ?? { history_links: 'side', invite_keys: 'side' };
        }
        if (path.endsWith('/history-links')) return { links: o.links ?? [] };
        if (path.endsWith('/key-copies/status')) return { mode: 'side', server_id: SV, channels: [CH], copies: [] };
        if (path.endsWith('/key-copies')) return { copies: [{ channel_id: CH, epoch: 3, ciphertext_b64: 'C'.repeat(80) }] };
        if (path.endsWith('/key-epochs')) return epochs(3);
        throw new Error(`unexpected ${path}`);
    });
    const deps: KeyFastPathsDeps = {
        get,
        put: vi.fn(async (path: string, body: unknown) => { puts.push({ path, body }); return { stored: true, ...(path.includes('key-copies') ? { stored: 1 } : {}) }; }),
        keys: {
            listFingerprints: vi.fn(async () => ({ ...held })),
            makeHistoryLink: vi.fn(async (_c, older: number) => (held[older] && held[older + 1] ? `L${older}`.padEnd(80, 'x') : null)),
            openHistoryLink: vi.fn(async (_c, older: number, _l, fp: string) => {
                if (!held[older + 1]) return 'failed' as const;
                held[older] = fp; return 'stored' as const;
            }),
            makeInviteCopy: vi.fn(async () => 'K'.repeat(80)),
            openInviteCopy: vi.fn(async (_s, _c, _ch, epoch: number, _ct, fp: string) => { held[epoch] = fp; return 'stored' as const; }),
        },
        official: vi.fn(async () => ({ invite_code: 'zKKaUldlWXo', key_secret: 's'.repeat(43) })),
        now: () => now,
    };
    return { kfp: new KeyFastPaths(deps), deps, held, puts, get };
}

describe('KeyFastPaths', () => {
    it('off: reads the modes and nothing else', async () => {
        const { kfp, get, puts } = setup({ modes: { history_links: 'off', invite_keys: 'off' }, held: { 3: 'fp3' } });
        await kfp.run(SV, epochs(3));
        expect(get).toHaveBeenCalledTimes(1);
        expect(puts).toEqual([]);
    });

    it('an API without the routes is remembered as off for the session', async () => {
        const { kfp, get } = setup({ modesError: 404 });
        await kfp.run(SV, epochs(3));
        await kfp.run(SV, epochs(3));
        expect(get).toHaveBeenCalledTimes(1);
    });

    it('walks back from the newest held key through every link', async () => {
        const links = [3, 2].map((e) => ({ channel_id: CH, epoch: e, prev_link_b64: `link${e}` }));
        const { kfp, held } = setup({ held: { 3: 'fp3' }, links });
        const r = await kfp.run(SV, epochs(3));
        expect(r.linksOpened).toBe(2);
        expect(held).toEqual({ 1: 'fp1', 2: 'fp2', 3: 'fp3' });
    });

    it('never walks from a key whose fingerprint differs from the server (a lost race)', async () => {
        const links = [{ channel_id: CH, epoch: 3, prev_link_b64: 'link3' }];
        const { kfp, held } = setup({ held: { 3: 'DIVERGED' }, links });
        await kfp.run(SV, epochs(3));
        expect(held[2]).toBeUndefined();
    });

    it('a chain gap stops the walk there (the old path asks for the rest)', async () => {
        const links = [{ channel_id: CH, epoch: 3, prev_link_b64: 'link3' }]; // no link on 2
        const { kfp, held } = setup({ held: { 3: 'fp3' }, links });
        await kfp.run(SV, epochs(3));
        expect(held).toEqual({ 2: 'fp2', 3: 'fp3' });
    });

    it('fills missing links between neighbouring versions it holds, never one that exists', async () => {
        const { kfp, puts } = setup({ held: { 1: 'fp1', 2: 'fp2', 3: 'fp3' }, links: [{ channel_id: CH, epoch: 3, prev_link_b64: 'x' }] });
        const r = await kfp.run(SV, epochs(3));
        const linkPuts = puts.filter((p) => p.path.includes('prev-link'));
        expect(linkPuts.map((p) => p.path)).toEqual([`/servers/${SV}/channels/${CH}/epochs/2/prev-link`]);
        expect(r.linksWritten).toBe(1);
    });

    it('does not write links for versions near the 90-day limit', async () => {
        const { kfp, puts } = setup({ held: { 1: 'fp1', 2: 'fp2', 3: 'fp3' } });
        await kfp.run(SV, epochs(3, 89));
        expect(puts.filter((p) => p.path.includes('prev-link'))).toEqual([]);
    });

    it('members refresh the official copies with the newest key they hold (matching fingerprint only)', async () => {
        const { kfp, puts } = setup({ held: { 3: 'fp3' }, modes: { history_links: 'off', invite_keys: 'side' } });
        await kfp.run(SV, epochs(3));
        expect(puts).toEqual([{ path: '/invites/zKKaUldlWXo/key-copies', body: { copies: [{ channel_id: CH, epoch: 3, ciphertext_b64: 'K'.repeat(80) }] } }]);
        await kfp.run(SV, epochs(3)); // inside the 10-minute spacing
        expect(puts).toHaveLength(1);
    });

    it('no copy is written from a key that is not the server\'s newest', async () => {
        const { kfp, puts } = setup({ held: { 2: 'fp2' }, modes: { history_links: 'off', invite_keys: 'side' } });
        await kfp.run(SV, epochs(3));
        expect(puts).toEqual([]);
    });

    it('the joiner opens the copies, then walks the links', async () => {
        const links = [3, 2].map((e) => ({ channel_id: CH, epoch: e, prev_link_b64: `link${e}` }));
        const { kfp, held } = setup({ links });
        const r = await kfp.afterJoin(SV, 'zKKaUldlWXo', 's'.repeat(43));
        expect(r).toEqual({ installed: 1, failed: 0 });
        expect(held).toEqual({ 1: 'fp1', 2: 'fp2', 3: 'fp3' });
    });

    it('first mode waits for the fast path at most FIRST_WAIT_MS', async () => {
        vi.useFakeTimers();
        const { kfp, deps } = setup({ modes: { history_links: 'first', invite_keys: 'off' } });
        (deps.get as ReturnType<typeof vi.fn>).mockImplementation(async (p: string) => {
            if (p.endsWith('/key-fast-paths')) return { history_links: 'first', invite_keys: 'off' };
            return new Promise(() => undefined); // never answers
        });
        await kfp.modesFor(SV); // modes known from an earlier sweep
        let done = false;
        void kfp.beforeAsks(SV, epochs(3)).then(() => { done = true; });
        await vi.advanceTimersByTimeAsync(2900);
        expect(done).toBe(false);
        await vi.advanceTimersByTimeAsync(200);
        expect(done).toBe(true);
        vi.useRealTimers();
    });

    it('side mode never makes the sweep wait', async () => {
        const { kfp, deps } = setup();
        (deps.get as ReturnType<typeof vi.fn>).mockImplementation(async (p: string) => {
            if (p.endsWith('/key-fast-paths')) return { history_links: 'side', invite_keys: 'off' };
            return new Promise(() => undefined);
        });
        await expect(kfp.beforeAsks(SV, epochs(3))).resolves.toBeUndefined();
    });
});
