import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppCache } from './cache';
import { MiniappsHost, type HostEnv, type FrameStopReason } from './host';
import { MAX_FRAMES } from './monitor';
import { buildRelease, newKeypair } from './__fixtures__/testkit';

const k = newKeypair();
let root: string; let cache: AppCache; let host: MiniappsHost;
let now = 0; let pids: Record<string, number>; let rpid = 100; let metrics: Record<number, { cpuPct: number; memBytes: number }>; let stopped: Array<[number, string, FrameStopReason]>;
const env: HostEnv = {
    now: () => now,
    frameProcessId: (_w, h) => pids[h], rendererProcessId: () => rpid, processMetrics: (p) => metrics[p],
    notifyStopped: (w, f, r) => stopped.push([w, f, r]),
};
const install = async (id: string) => { const b = buildRelease(k.priv, { app_id: id }); await cache.store(b.rec, b.files); return b.rec; };

beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'cl-miniapps-h-')); now = 1; pids = {}; metrics = {}; stopped = []; rpid = 100;
    cache = new AppCache({ root, verify: () => ({ pubkeys: [k.pubB64], revoked: host?.revokedIds() }), now: () => 1_800_000_000_000 });
    host = new MiniappsHost(cache, env);
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe('frames', () => {
    it('opens a cached bundle, pins it, exposes it to the scheme, and closing unpins', async () => {
        const rec = await install('cl.aaa');
        const f = await host.openFrame(1, rec.bundle_hash);
        expect(f.url).toBe(`clapp://${rec.bundle_hash.slice(0, 32)}/index.html`);
        expect(host.lookupHost(f.host)?.app_id).toBe('cl.aaa');
        expect(cache.isPinned(rec.bundle_hash)).toBe(true);
        host.closeFrame(f.frameId);
        expect(cache.isPinned(rec.bundle_hash)).toBe(false);
        expect(host.lookupHost(f.host)).toBeNull();
    });
    it('refuses a bundle that is not cached', async () => {
        await expect(host.openFrame(1, 'f'.repeat(64))).rejects.toMatchObject({ code: 'MINIAPP_NOT_CACHED' });
    });
    it(`allows ${MAX_FRAMES} frames, then says close one`, async () => {
        const recs = [];
        for (let i = 0; i < MAX_FRAMES + 1; i++) recs.push(await install(`cl.app${i}`));
        for (let i = 0; i < MAX_FRAMES; i++) await host.openFrame(1, recs[i].bundle_hash);
        await expect(host.openFrame(1, recs[MAX_FRAMES].bundle_hash)).rejects.toMatchObject({ code: 'MINIAPP_TOO_MANY_FRAMES' });
    });
    it('two frames of one bundle share a host entry, which lives until the last closes', async () => {
        const rec = await install('cl.aaa');
        const a = await host.openFrame(1, rec.bundle_hash); const b = await host.openFrame(1, rec.bundle_hash);
        host.closeFrame(a.frameId);
        expect(host.lookupHost(a.host)).not.toBeNull();
        host.closeFrame(b.frameId);
        expect(host.lookupHost(a.host)).toBeNull();
        expect(cache.isPinned(rec.bundle_hash)).toBe(false);
    });
    it('closeFramesOf closes only that window\'s frames and unpins their bundles', async () => {
        const rec = await install('cl.aaa');
        await host.openFrame(1, rec.bundle_hash); await host.openFrame(1, rec.bundle_hash);
        const keep = await host.openFrame(2, rec.bundle_hash);
        expect(host.closeFramesOf(1)).toBe(2);
        expect(host.frameCount()).toBe(1);
        expect(host.owns(2, keep.frameId)).toBe(true);
        expect(cache.isPinned(rec.bundle_hash)).toBe(true);
        expect(host.closeFramesOf(2)).toBe(1);
        expect(cache.isPinned(rec.bundle_hash)).toBe(false);
        expect(host.closeFramesOf(2)).toBe(0);
    });
    it('a window can only close or touch its own frames', async () => {
        const f = await host.openFrame(1, (await install('cl.aaa')).bundle_hash);
        expect(host.owns(2, f.frameId)).toBe(false);
        expect(host.owns(1, f.frameId)).toBe(true);
    });
});

describe('kill switch (M11 host half)', () => {
    it('revoking a release closes its frames now and refuses new loads', async () => {
        const rec = await install('cl.aaa'); const other = await install('cl.bbb');
        const a = await host.openFrame(1, rec.bundle_hash); await host.openFrame(1, other.bundle_hash);
        expect(host.revokeRelease(rec.release_id)).toBe(1);
        expect(stopped).toEqual([[1, a.frameId, 'revoked']]);
        expect(host.frameCount()).toBe(1);
        await expect(host.openFrame(1, rec.bundle_hash)).rejects.toMatchObject({ code: 'MINIAPP_NOT_CACHED' }); // cache.open refuses a revoked release
    });
});

describe('tick: isolation and limits', () => {
    it('M2: a frame sharing the renderer process is stopped (fail closed)', async () => {
        const rec = await install('cl.aaa'); const f = await host.openFrame(1, rec.bundle_hash);
        pids[f.host] = rpid;
        host.tick();
        expect(stopped).toEqual([[1, f.frameId, 'isolation']]);
    });
    it('M12: memory and CPU kills', async () => {
        const rec = await install('cl.aaa'); const f = await host.openFrame(1, rec.bundle_hash);
        pids[f.host] = 200; metrics[200] = { cpuPct: 99, memBytes: 10 };
        host.tick(); now += 19_000; host.tick(); expect(stopped).toEqual([]);
        now += 2_000; host.tick();
        expect(stopped.map((s) => s[2])).toEqual(['busy']); // a warning: the frame stays
        host.closeFrame(f.frameId);
        const g = await host.openFrame(1, rec.bundle_hash); pids[g.host] = 201; metrics[201] = { cpuPct: 1, memBytes: 5 * 1024 * 1024 * 1024 };
        host.tick();
        expect(stopped.map((s) => s[2])).toEqual(['busy', 'memory']);
    });
    it('a frame that has not loaded yet is left alone; hidden frames unload after 60 s', async () => {
        const rec = await install('cl.aaa'); const f = await host.openFrame(1, rec.bundle_hash);
        host.tick(); expect(stopped).toEqual([]);
        pids[f.host] = 200; metrics[200] = { cpuPct: 0, memBytes: 1 };
        host.setVisible(1, f.frameId, false); host.tick(); now += 61_000; host.tick();
        expect(stopped.map((s) => s[2])).toEqual(['hidden_unload']);
    });
    it('stopByUrl closes frames of that host (navigation / window.open guard)', async () => {
        const rec = await install('cl.aaa'); const f = await host.openFrame(1, rec.bundle_hash);
        host.stopByUrl(`clapp://${f.host}/index.html`, 'left_page');
        expect(stopped).toEqual([[1, f.frameId, 'left_page']]);
    });
});
