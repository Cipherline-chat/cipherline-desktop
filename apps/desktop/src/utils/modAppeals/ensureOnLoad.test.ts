import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createEnsureGate, ensureWhenAppealsOn, type EnsureDeps } from './ensureOnLoad';

const ok = { ok: true, channelId: 'c', epoch: 1, keys: { inboxSk: new Uint8Array(32), inboxPub: new Uint8Array(32) }, published: true } as const;
const deps = (o: Partial<EnsureDeps> = {}): EnsureDeps & { ready: ReturnType<typeof vi.fn> } => ({
    appealsOn: async () => true,
    ready: vi.fn(async () => ok),
    ...o,
}) as EnsureDeps & { ready: ReturnType<typeof vi.fn> };

describe('ensureWhenAppealsOn (trigger points)', () => {
    it('sets the box up when appeals are on', async () => {
        const d = deps();
        expect(await ensureWhenAppealsOn(d)).toBe('ready');
        expect(d.ready).toHaveBeenCalledTimes(1);
    });
    it('does nothing while appeals are off', async () => {
        const d = deps({ appealsOn: async () => false });
        expect(await ensureWhenAppealsOn(d)).toBe('appeals_off');
        expect(d.ready).not.toHaveBeenCalled();
    });
    it('does nothing when the settings cannot be read, and never throws', async () => {
        const d = deps({ appealsOn: async () => { throw new Error('403'); } });
        expect(await ensureWhenAppealsOn(d)).toBe('unknown');
        expect(d.ready).not.toHaveBeenCalled();
    });
    it('reports not_ready (never throws) when setup fails or the key is still syncing', async () => {
        expect(await ensureWhenAppealsOn(deps({ ready: vi.fn(async () => ({ ok: false, reason: 'syncing' }) as never) }))).toBe('not_ready');
        expect(await ensureWhenAppealsOn(deps({ ready: vi.fn(async () => { throw new Error('x'); }) }))).toBe('not_ready');
    });
});

describe('createEnsureGate (idempotency)', () => {
    it('two asks at once share ONE setup', async () => {
        const g = createEnsureGate();
        const d = deps();
        const [a, b] = await Promise.all([g.run('s1', d), g.run('s1', d)]);
        expect([a, b]).toEqual(['ready', 'ready']);
        expect(d.ready).toHaveBeenCalledTimes(1);
    });
    it('a finished server is not set up again, until a settings change invalidates it', async () => {
        const g = createEnsureGate();
        const d = deps();
        await g.run('s1', d); await g.run('s1', d);
        expect(d.ready).toHaveBeenCalledTimes(1);
        g.invalidate('s1');
        await g.run('s1', d);
        expect(d.ready).toHaveBeenCalledTimes(2);
    });
    it('a failure is not remembered: the next ask tries again; servers are independent', async () => {
        const g = createEnsureGate();
        const bad = deps({ ready: vi.fn(async () => ({ ok: false, reason: 'offline' }) as never) });
        expect(await g.run('s1', bad)).toBe('not_ready');
        const good = deps();
        expect(await g.run('s1', good)).toBe('ready');
        expect(await g.run('s2', good)).toBe('ready');
        expect(good.ready).toHaveBeenCalledTimes(2);
    });
});

describe('wiring', () => {
    it('Dashboard mounts the hook for moderators, and it re-runs on a safety change', () => {
        const dash = readFileSync(new URL('../../components/Dashboard.tsx', import.meta.url), 'utf8');
        expect(dash).toMatch(/useEnsureDropBox\(inboxServerId, token, canUseModInbox\)/);
        const hook = readFileSync(new URL('../../components/modinbox/useEnsureDropBox.ts', import.meta.url), 'utf8');
        expect(hook).toContain('SAFETY_CHANGED_EVENT');
    });
});
