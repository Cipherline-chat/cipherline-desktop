import { describe, expect, it, vi } from 'vitest';
import { KeyFastPaths, type ChannelEpochs, type KeyFastPathsDeps, type ServerKeyInfo } from './keyFastPaths';

const SV = 'srv-1';
const ANCHOR = 'anchor-chan';
const CH = 'open-chan';
const PRIV = 'private-chan';
const now = Date.parse('2026-12-19T12:00:00Z');
const iso = (h: number) => new Date(now - h * 3_600_000).toISOString();

function setup(o: {
    info?: Partial<ServerKeyInfo> | null;
    mode?: string;
    held?: Record<string, Record<number, string>>;
    epochs?: ChannelEpochs[];
    anchorBody?: unknown;
    putStored?: boolean;
} = {}) {
    const held = o.held ?? { [ANCHOR]: { 3: 'afp3' } };
    const puts: { path: string; body: unknown }[] = [];
    const info: ServerKeyInfo | null = o.info === null ? null : {
        mode: 'side', anchor_channel_id: ANCHOR, anchor_epoch: 3, anchor_created_at: iso(1), last_removal_at: iso(48),
        channels: [CH], ...(o.info ?? {}),
    };
    const get = vi.fn(async (p: string) => {
        if (p.endsWith('/key-fast-paths')) return { history_links: 'side', invite_keys: 'side', server_key: o.mode ?? 'side' };
        if (p.endsWith('/server-key')) return info ?? { mode: 'off' };
        if (p.endsWith('/server-key-anchor')) return { anchor: o.anchorBody ?? null };
        if (p.endsWith('/key-epochs')) return o.epochs ?? [];
        if (p.endsWith('/key-copies/status')) return { mode: 'side', server_id: SV, channels: [ANCHOR, CH], copies: [] };
        if (p.endsWith('/history-links')) return { links: [] };
        if (p.endsWith('/invite-anchors')) return { anchors: [] };
        throw new Error(`unexpected ${p}`);
    });
    const deps: KeyFastPathsDeps = {
        get,
        put: vi.fn(async (path: string, body: unknown) => { puts.push({ path, body }); return { stored: path.includes('key-copies') ? 1 : true }; }),
        keys: {
            listFingerprints: vi.fn(async (c: string) => ({ ...(held[c] ?? {}) })),
            makeInviteCopy: vi.fn(async () => 'K'.repeat(80)),
            mintDerived: vi.fn(async () => ({ epoch: 4, keyB64: 'k', rotatesAt: iso(0) })),
            deriveInstall: vi.fn(async (_s, c: string, e: number, _a, _ae, fp: string) => { held[c] = { ...(held[c] ?? {}), [e]: fp }; return 'stored' as const; }),
            makeInviteAnchor: vi.fn(async () => 'L'.repeat(80)),
            openInviteAnchor: vi.fn(async () => 'S'.repeat(43)),
            newInviteSecret: vi.fn(async () => 'N'.repeat(43)),
        },
        official: vi.fn(async () => null),
        now: () => now,
    };
    return { kfp: new KeyFastPaths(deps), deps, held, puts, get };
}

describe('planDerivedMint', () => {
    it('plans a derived mint for an open channel when this device holds the anchor key', async () => {
        const { kfp } = setup();
        expect(await kfp.planDerivedMint(SV, CH, 'periodic')).toEqual({ anchorChannelId: ANCHOR, anchorEpoch: 3 });
    });
    it('never for the anchor, a channel the server did not list (restricted), or when the switch is off', async () => {
        const a = setup();
        expect(await a.kfp.planDerivedMint(SV, ANCHOR, 'periodic')).toBeNull();
        expect(await a.kfp.planDerivedMint(SV, PRIV, 'periodic')).toBeNull();
        expect(await setup({ mode: 'off' }).kfp.planDerivedMint(SV, CH, 'periodic')).toBeNull();
        expect(await setup({ info: null }).kfp.planDerivedMint(SV, CH, 'periodic')).toBeNull();
    });
    it('not when this device does not hold the newest anchor key', async () => {
        expect(await setup({ held: { [ANCHOR]: { 2: 'afp2' } } }).kfp.planDerivedMint(SV, CH, 'periodic')).toBeNull();
    });
    it('a removal rotation derives only from an anchor made after the removal', async () => {
        const stale = setup({ info: { anchor_created_at: iso(10), last_removal_at: iso(2) } });
        expect(await stale.kfp.planDerivedMint(SV, CH, 'member_banned')).toBeNull();
        const fresh = setup({ info: { anchor_created_at: iso(1), last_removal_at: iso(2) } });
        expect(await fresh.kfp.planDerivedMint(SV, CH, 'member_banned')).toEqual({ anchorChannelId: ANCHOR, anchorEpoch: 3 });
        // a removal reads the answer fresh, never from a 30 s cache
        const g = setup();
        await g.kfp.planDerivedMint(SV, CH, 'periodic');
        const before = g.get.mock.calls.filter(c => String(c[0]).endsWith('/server-key')).length;
        await g.kfp.planDerivedMint(SV, CH, 'member_banned');
        expect(g.get.mock.calls.filter(c => String(c[0]).endsWith('/server-key')).length).toBe(before + 1);
    });
    it('never throws: an API error means a random key as before', async () => {
        const s = setup();
        s.deps.get = vi.fn(async () => { throw new Error('down'); });
        const k = new KeyFastPaths(s.deps);
        expect(await k.planDerivedMint(SV, CH, 'periodic')).toBeNull();
    });
});

describe('derive from the anchor (sweep and joiner)', () => {
    const eps = (): ChannelEpochs[] => [
        { channel_id: ANCHOR, epochs: [{ epoch: 3, fingerprint_b64: 'afp3', created_at: iso(5) }] },
        { channel_id: CH, epochs: [
            { epoch: 1, fingerprint_b64: 'f1', created_at: iso(30) },
            { epoch: 2, fingerprint_b64: 'f2', created_at: iso(20), server_key_ref: { channel_id: ANCHOR, epoch: 3 } },
        ] },
    ];
    it('installs the epoch the server says was derived, once, and only what is missing', async () => {
        const { kfp, deps, held } = setup({ epochs: eps(), held: { [ANCHOR]: { 3: 'afp3' }, [CH]: { 1: 'f1' } } });
        const rep = await kfp.run(SV, eps());
        expect(rep.derived).toBe(1);
        expect(deps.keys.deriveInstall).toHaveBeenCalledWith(SV, CH, 2, ANCHOR, 3, 'f2', expect.any(String));
        expect(held[CH][2]).toBe('f2');
        const again = await kfp.run(SV, eps());
        expect(again.derived ?? 0).toBe(0);
    });
    it('does nothing when the anchor epoch is not held, or the switch is off', async () => {
        const a = setup({ epochs: eps(), held: { [ANCHOR]: {}, [CH]: { 1: 'f1' } } });
        expect((await a.kfp.run(SV, eps())).derived ?? 0).toBe(0);
        const b = setup({ mode: 'off', epochs: eps(), held: { [ANCHOR]: { 3: 'afp3' }, [CH]: { 1: 'f1' } } });
        expect((await b.kfp.run(SV, eps())).derived ?? 0).toBe(0);
        expect(b.deps.keys.deriveInstall).not.toHaveBeenCalled();
    });
});

describe('inviteSecretFor', () => {
    it('makes a secret, locks it under the anchor key, stores it and writes the copies', async () => {
        const { kfp, puts, deps } = setup({ epochs: [{ channel_id: ANCHOR, epochs: [{ epoch: 3, fingerprint_b64: 'afp3', created_at: iso(5) }] }] });
        const secret = await kfp.inviteSecretFor(SV, 'code1234');
        expect(secret).toBe('N'.repeat(43));
        expect(deps.keys.makeInviteAnchor).toHaveBeenCalledWith('N'.repeat(43), 'code1234', SV, ANCHOR, 3);
        expect(puts.map(p => p.path)).toEqual(['/invites/code1234/server-key-anchor', '/invites/code1234/key-copies']);
        // the secret itself never goes to the server, only the locked bytes
        expect(JSON.stringify(puts)).not.toContain('N'.repeat(43));
    });
    it('any member opens an existing anchor instead of making a new secret', async () => {
        const { kfp, deps, puts } = setup({ anchorBody: { channel_id: ANCHOR, epoch: 2, ciphertext_b64: 'L'.repeat(80) } });
        expect(await kfp.inviteSecretFor(SV, 'code1234')).toBe('S'.repeat(43));
        expect(deps.keys.newInviteSecret).not.toHaveBeenCalled();
        expect(puts.some(p => p.path.endsWith('/server-key-anchor'))).toBe(false);
    });
    it('an anchor this device cannot open is never overwritten; the link is plain', async () => {
        const s = setup({ anchorBody: { channel_id: ANCHOR, epoch: 1, ciphertext_b64: 'L'.repeat(80) } });
        (s.deps.keys.openInviteAnchor as ReturnType<typeof vi.fn>).mockResolvedValue(null);
        expect(await s.kfp.inviteSecretFor(SV, 'code1234')).toBeNull();
        expect(s.puts).toEqual([]);
    });
    it('null (a plain link) when the switch is off or this device lacks the anchor key', async () => {
        expect(await setup({ mode: 'off' }).kfp.inviteSecretFor(SV, 'code1234')).toBeNull();
        expect(await setup({ held: { [ANCHOR]: {} } }).kfp.inviteSecretFor(SV, 'code1234')).toBeNull();
    });
});
