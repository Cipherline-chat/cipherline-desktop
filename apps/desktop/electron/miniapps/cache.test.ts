import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppCache, DEFAULT_BUDGET_BYTES, MAX_BUDGET_BYTES, MIN_BUDGET_BYTES } from './cache';
import { buildRelease, newKeypair } from './__fixtures__/testkit';

const k = newKeypair();
const DAY = 86_400_000;
let root: string;
let t: number;
let cache: AppCache;
const mk = (now = () => t): AppCache => new AppCache({ root, verify: () => ({ pubkeys: [k.pubB64] }), now });

beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'cl-miniapps-')); t = 1_800_000_000_000; cache = mk(); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

const payload = (n: number): Record<string, Buffer> => ({ 'blob.webm': Buffer.alloc(n, 7) });

describe('store and open', () => {
    it('stores a verified bundle and serves only files in the release', async () => {
        const { rec, files } = buildRelease(k.priv);
        await cache.store(rec, files);
        const o = await cache.open(rec.bundle_hash);
        expect(o?.app_id).toBe('cl.test');
        expect((await cache.readFile(o!, 'app.js'))?.toString()).toBe('console.log(1)');
        expect(await cache.readFile(o!, 'secret.js')).toBeNull();
        expect(await cache.readFile(o!, '../release.json')).toBeNull();
    });
    it('refuses a bundle with a tampered file, a missing file or an extra file (M7)', async () => {
        const { rec, files } = buildRelease(k.priv);
        const bad = new Map(files); bad.set('app.js', Buffer.from('evil()'));
        await expect(cache.store(rec, bad)).rejects.toMatchObject({ code: 'MINIAPP_HASH_MISMATCH' });
        const miss = new Map(files); miss.delete('app.js');
        await expect(cache.store(rec, miss)).rejects.toMatchObject({ code: 'MINIAPP_HASH_MISMATCH' });
        const extra = new Map(files); extra.set('x.js', Buffer.from('x'));
        await expect(cache.store(rec, extra)).rejects.toMatchObject({ code: 'MINIAPP_HASH_MISMATCH' });
        expect(await cache.has(rec.bundle_hash)).toBe(false);
    });
    it('first open per app start re-hashes; a changed byte on disk deletes the bundle and misses', async () => {
        const { rec, files } = buildRelease(k.priv);
        await cache.store(rec, files);
        await fs.writeFile(path.join(root, 'cache', rec.bundle_hash, 'files', 'app.js'), 'tampered');
        const fresh = mk(); // a new app start
        expect(await fresh.open(rec.bundle_hash)).toBeNull();
        expect(await fresh.has(rec.bundle_hash)).toBe(false);
    });
    it('a release.json edited on disk fails the signature check and is deleted', async () => {
        const { rec, files } = buildRelease(k.priv);
        await cache.store(rec, files);
        const rp = path.join(root, 'cache', rec.bundle_hash, 'release.json');
        await fs.writeFile(rp, (await fs.readFile(rp, 'utf8')).replace('"1.0.0"', '"6.6.6"'));
        expect(await mk().open(rec.bundle_hash)).toBeNull();
        expect(await cache.has(rec.bundle_hash)).toBe(false);
    });
    it('a revoked release no longer opens', async () => {
        const { rec, files } = buildRelease(k.priv);
        await cache.store(rec, files);
        const c = new AppCache({ root, verify: () => ({ pubkeys: [k.pubB64], revoked: new Set([rec.release_id]) }), now: () => t });
        expect(await c.open(rec.bundle_hash)).toBeNull();
    });
    it('rejects non-hash bundle ids (no path traversal)', async () => {
        await expect(cache.open('../../etc')).rejects.toMatchObject({ code: 'MINIAPP_BAD_INPUT' });
    });
});

describe('budget and eviction (M12)', () => {
    it('default 200 MB, clamped to 50 MB - 2 GB, persisted', async () => {
        expect(await cache.getBudget()).toBe(DEFAULT_BUDGET_BYTES);
        expect(await cache.setBudget(1)).toBe(MIN_BUDGET_BYTES);
        expect(await cache.setBudget(1e12)).toBe(MAX_BUDGET_BYTES);
        expect(await mk().getBudget()).toBe(MAX_BUDGET_BYTES);
        await expect(cache.setBudget(NaN)).rejects.toThrow();
    });
    it('evicts anything unused for 30 days, keeps newer', async () => {
        const a = buildRelease(k.priv, { app_id: 'cl.old', files: payload(10) });
        const b = buildRelease(k.priv, { app_id: 'cl.new', files: payload(11) });
        await cache.store(a.rec, a.files);
        t += 31 * DAY;
        await cache.store(b.rec, b.files);
        expect(await cache.has(a.rec.bundle_hash)).toBe(false);
        expect(await cache.has(b.rec.bundle_hash)).toBe(true);
    });
    it('never evicts a bundle in use, even when 30 days old', async () => {
        const a = buildRelease(k.priv, { files: payload(10) });
        await cache.store(a.rec, a.files);
        cache.pin(a.rec.bundle_hash);
        t += 40 * DAY;
        await cache.sweep();
        expect(await cache.has(a.rec.bundle_hash)).toBe(true);
        cache.unpin(a.rec.bundle_hash);
        await cache.sweep();
        expect(await cache.has(a.rec.bundle_hash)).toBe(false);
    });
    it('over budget: least recently used goes first (bundles and shelf files share the budget)', async () => {
        await cache.setBudget(MIN_BUDGET_BYTES);
        const half = Math.floor(MIN_BUDGET_BYTES / 2) - 1000;
        const a = buildRelease(k.priv, { app_id: 'cl.aaa', files: payload(half) });
        const b = buildRelease(k.priv, { app_id: 'cl.bbb', files: payload(half) });
        await cache.store(a.rec, a.files); t += 1000;
        await cache.store(b.rec, b.files); t += 1000;
        await cache.putShelfFile('inst-1', 'snd1', Buffer.alloc(half)); // pushes the total over 50 MB
        expect(await cache.has(a.rec.bundle_hash)).toBe(false); // oldest
        expect(await cache.has(b.rec.bundle_hash)).toBe(true);
        expect((await cache.getShelfFile('inst-1', 'snd1'))?.length).toBe(half);
    });
    it('status reports used bytes, budget and bundles; clear keeps pinned', async () => {
        const a = buildRelease(k.priv, { app_id: 'cl.aaa', files: payload(100) });
        const b = buildRelease(k.priv, { app_id: 'cl.bbb', files: payload(200) });
        await cache.store(a.rec, a.files); await cache.store(b.rec, b.files);
        cache.pin(a.rec.bundle_hash);
        const s = await cache.status();
        expect(s.bundles.map((x) => x.app_id).sort()).toEqual(['cl.aaa', 'cl.bbb']);
        expect(s.bundles.find((x) => x.app_id === 'cl.aaa')?.in_use).toBe(true);
        expect(s.used_bytes).toBeGreaterThan(300);
        await cache.clear();
        expect(await cache.has(a.rec.bundle_hash)).toBe(true);
        expect(await cache.has(b.rec.bundle_hash)).toBe(false);
    });
});

describe('shelf files', () => {
    it('round-trips, rejects bad names, removes by install', async () => {
        await cache.putShelfFile('inst-1', 'f1', Buffer.from('sealed'));
        expect((await cache.getShelfFile('inst-1', 'f1'))?.toString()).toBe('sealed');
        await expect(cache.putShelfFile('inst-1', '../x', Buffer.from('x'))).rejects.toMatchObject({ code: 'MINIAPP_BAD_INPUT' });
        await expect(cache.putShelfFile('../inst', 'x', Buffer.from('x'))).rejects.toMatchObject({ code: 'MINIAPP_BAD_INPUT' });
        await cache.removeInstallShelf('inst-1');
        expect(await cache.getShelfFile('inst-1', 'f1')).toBeNull();
    });
});
