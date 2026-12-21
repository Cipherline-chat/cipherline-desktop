import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppCache } from './cache';
import { MiniappsHost } from './host';
import { registerMiniappsIpc, type IpcLike } from './ipc';
import type { FetchLike } from './fetcher';
import { ReleaseFloor } from './release-floor';
import { buildRelease, newKeypair, resign } from './__fixtures__/testkit';

const k = newKeypair(); const dev = newKeypair();
let root: string; const handlers = new Map<string, (e: { sender: { id: number } }, ...a: unknown[]) => unknown>();
const ipc: IpcLike = { handle: (c, l) => { handlers.set(c, l); } };
const call = async (c: string, arg?: unknown, wc = 1): Promise<any> => handlers.get(c)!({ sender: { id: wc } }, arg);
const ctx = { channel_id: 'c1', epoch: 1, install_id: 'i1', session_id: 's1', kind: 'event', author_user_id: 'u1', author_device_id: 'd1', client_event_id: 'x1' };
let kept: string | null; let hostRef: MiniappsHost; let served: Map<string, Buffer>; let fetched: string[]; let tokenSeen: string[];

beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'cl-miniapps-i-')); handlers.clear(); fetched = []; tokenSeen = []; served = new Map();
    const cache = new AppCache({ root, verify: () => ({ pubkeys: [k.pubB64] }) });
    const host = new MiniappsHost(cache, { now: Date.now, frameProcessId: () => undefined, rendererProcessId: () => undefined, processMetrics: () => undefined, notifyStopped: () => undefined });
    const makeFetch = (token: string): FetchLike => async (url) => {
        tokenSeen.push(token); fetched.push(url);
        const b = served.get(new URL(url).pathname);
        return b ? { status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer } : { status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    };
    kept = null; hostRef = host;
    registerMiniappsIpc(ipc, {
        host, makeFetch, floor: new ReleaseFloor({ read: () => kept, write: (j) => { kept = j; } }), allowedApiOrigins: ['https://api.cipherline.chat'], verify: () => ({ pubkeys: [k.pubB64] }),
        crypto: { getChannelKey: () => Buffer.alloc(32, 3), signDigest: (d) => crypto.sign(null, d, dev.priv) },
    });
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

const publish = (b = buildRelease(k.priv)) => {
    served.set(`/v1/miniapps/releases/${b.rec.release_id}`, Buffer.from(JSON.stringify(b.rec)));
    for (const [p, bytes] of b.files) served.set(`/v1/miniapps/bundles/${b.rec.bundle_hash}/${p}`, Buffer.from(bytes));
    return b;
};

describe('download, verify, open frame', () => {
    it('fetches the record, then every file, verifies, caches, and opens a frame', async () => {
        const b = publish();
        const r = await call('miniapps:ensure-release', { release_id: b.rec.release_id, api_origin: 'https://api.cipherline.chat', token: 'tok' });
        expect(r).toMatchObject({ ok: true, value: { app_id: 'cl.test', bundle_hash: b.rec.bundle_hash } });
        expect(fetched[0]).toContain(`/releases/${b.rec.release_id}`);
        expect(fetched.length).toBe(1 + b.rec.files.length);
        const f = await call('miniapps:frame-open', { bundle_hash: b.rec.bundle_hash });
        expect(f.ok && f.value.url).toBe(`clapp://${b.rec.bundle_hash.slice(0, 32)}/index.html`);
        // second ensure is a cache hit: only the record is fetched
        fetched.length = 0;
        await call('miniapps:ensure-release', { release_id: b.rec.release_id, api_origin: 'https://api.cipherline.chat', token: 'tok' });
        expect(fetched.length).toBe(1);
    });
    it('a tampered file served by the API is refused and nothing is cached', async () => {
        const b = publish();
        served.set(`/v1/miniapps/bundles/${b.rec.bundle_hash}/app.js`, Buffer.from('console.log(2)')); // same length, other bytes
        const r = await call('miniapps:ensure-release', { release_id: b.rec.release_id, api_origin: 'https://api.cipherline.chat', token: 't' });
        expect(r).toMatchObject({ ok: false, code: 'MINIAPP_HASH_MISMATCH' });
        expect((await call('miniapps:frame-open', { bundle_hash: b.rec.bundle_hash })).ok).toBe(false);
    });
    it('a record signed by an unknown key is refused before any file is requested', async () => {
        const b = publish(buildRelease(newKeypair().priv));
        const r = await call('miniapps:ensure-release', { release_id: b.rec.release_id, api_origin: 'https://api.cipherline.chat', token: 't' });
        expect(r).toMatchObject({ ok: false, code: 'MINIAPP_BAD_SIGNATURE' });
        expect(fetched.length).toBe(1);
    });
    it('the API serving a different release than asked for is refused; 410 means removed', async () => {
        const a = publish(); const b = publish();
        served.set(`/v1/miniapps/releases/${a.rec.release_id}`, Buffer.from(JSON.stringify(b.rec)));
        expect(await call('miniapps:ensure-release', { release_id: a.rec.release_id, api_origin: 'https://api.cipherline.chat', token: 't' })).toMatchObject({ ok: false, code: 'MINIAPP_BAD_RELEASE' });
        expect(await call('miniapps:ensure-release', { release_id: crypto.randomUUID(), api_origin: 'https://api.cipherline.chat', token: 't' })).toMatchObject({ ok: false, code: 'MINIAPP_FETCH_FAILED' });
    });
    it('only allow-listed API origins, ids shaped like uuids, and well-formed arguments', async () => {
        const id = crypto.randomUUID();
        expect(await call('miniapps:ensure-release', { release_id: id, api_origin: 'https://evil.example', token: 't' })).toMatchObject({ ok: false, code: 'MINIAPP_BAD_INPUT' });
        expect(await call('miniapps:ensure-release', { release_id: '../x', api_origin: 'https://api.cipherline.chat', token: 't' })).toMatchObject({ ok: false, code: 'MINIAPP_BAD_INPUT' });
        expect(await call('miniapps:ensure-release', 'nope')).toMatchObject({ ok: false });
        expect(await call('miniapps:ensure-release', undefined)).toMatchObject({ ok: false });
        expect(tokenSeen).toEqual([]);
    });
});

describe('an older signed release (contract 3.2)', () => {
    const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
    const get = (b: ReturnType<typeof buildRelease>, install_id?: string) =>
        call('miniapps:ensure-release', { release_id: b.rec.release_id, api_origin: 'https://api.cipherline.chat', token: 't', ...(install_id ? { install_id } : {}) });
    it('is refused once this install ran a newer one, before any of its files is fetched, and after a restart too', async () => {
        const old = publish(buildRelease(k.priv, { version: '1.9.0' }));
        const now = publish(buildRelease(k.priv, { version: '1.10.0', files: { 'b.js': '2' } }));
        expect((await get(old, A)).ok).toBe(true);
        expect((await get(now, A)).ok).toBe(true);
        fetched.length = 0;
        expect(await get(old, A)).toMatchObject({ ok: false, code: 'MINIAPP_OLDER_RELEASE' });
        expect(fetched.length).toBe(1);
        expect((await get(now, A.toUpperCase())).ok).toBe(true); // the one it runs keeps running
        const again = new ReleaseFloor({ read: () => kept, write: () => undefined });
        expect(() => again.check(A, old.rec)).toThrow(/MINIAPP_OLDER_RELEASE/);
        expect((await get(old, B)).ok).toBe(true);  // another server's install that never updated
        expect((await get(old)).ok).toBe(true);     // a renderer that does not say which install (older web code)
    });
    it('a release that never arrived completely does not count', async () => {
        const old = publish(buildRelease(k.priv, { version: '1.0.0' }));
        const broken = publish(buildRelease(k.priv, { version: '2.0.0', files: { 'b.js': '2' } }));
        served.delete(`/v1/miniapps/bundles/${broken.rec.bundle_hash}/b.js`);
        expect((await get(broken, A)).ok).toBe(false);
        expect((await get(old, A)).ok).toBe(true);
    });
    it('the same version signed again later is an update, the earlier one is older', () => {
        const f = new ReleaseFloor({ read: () => null, write: () => undefined });
        const r = (version: string, signed_at: string, app_id = 'cl.test') => ({ app_id, version, signed_at });
        f.check(A, r('1.0.0', '2026-12-12T00:00:00Z')); f.record(A, r('1.0.0', '2026-12-12T00:00:00Z'));
        f.check(A, r('1.0.0', '2026-12-13T00:00:00.5Z')); f.record(A, r('1.0.0', '2026-12-13T00:00:00.5Z'));
        expect(() => f.check(A, r('1.0.0', '2026-12-13T00:00:00Z'))).toThrow(/MINIAPP_OLDER_RELEASE/);
        f.record(A, r('0.9.0', '2026-12-14T00:00:00Z')); // a slower download that finishes last
        expect(() => f.check(A, r('0.9.0', '2026-12-14T00:00:00Z'))).toThrow(/MINIAPP_OLDER_RELEASE/);
        expect(() => f.check(A, r('3.0.0', '2026-12-14T00:00:00Z', 'cl.other'))).toThrow(/MINIAPP_BAD_RELEASE/); // an install is one app
        expect(() => f.check(A, r('1.1', '2026-12-14T00:00:00Z'))).toThrow(/MINIAPP_BAD_RELEASE/);
        expect(() => f.check('i1', r('1.1.0', '2026-12-14T00:00:00Z'))).toThrow(/MINIAPP_BAD_INPUT/);
    });
    it('a damaged file is like a new device, and the list stays bounded', () => {
        for (const bad of ['{nope', '[]', 'null', JSON.stringify({ [A]: null, [B]: { app_id: 'cl.test', version: 'x', signed_at: '' } })]) {
            expect(() => new ReleaseFloor({ read: () => bad, write: () => undefined }).check(A, resign(k.priv, buildRelease(k.priv).rec))).not.toThrow();
        }
        let saved = '';
        const f = new ReleaseFloor({ read: () => null, write: (j) => { saved = j; } });
        for (let i = 0; i < 2003; i++) f.record(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, { app_id: 'cl.test', version: '1.0.0', signed_at: '2026-12-12T00:00:00Z' });
        const ids = Object.keys(JSON.parse(saved) as object);
        expect([ids.length, ids[0].slice(-4)]).toEqual([2000, '0003']);
    });
});

describe('seal/open over IPC (M1: no key material returned)', () => {
    it('round-trips and results carry no key-like fields', async () => {
        const s = await call('miniapps:seal', { ctx, type: 'move', body: { a: 1 } });
        expect(s.ok).toBe(true);
        expect(Object.keys(s.value).sort()).toEqual(['ciphertext_b64', 'nonce_b64', 'signature_b64']);
        const o = await call('miniapps:open', { ctx, sealed: s.value, author_identity_pub_b64: dev.pubB64 });
        expect(o).toEqual({ ok: true, value: { type: 'move', body: { a: 1 } } });
        expect(JSON.stringify(o)).not.toMatch(/key|secret|token/i);
    });
    it('errors are code + short message only, never a stack', async () => {
        const o = await call('miniapps:open', { ctx, sealed: { nonce_b64: 'AA==', ciphertext_b64: 'AA==', signature_b64: 'AA==' }, author_identity_pub_b64: dev.pubB64 });
        expect(o.ok).toBe(false);
        expect(Object.keys(o).sort()).toEqual(['code', 'message', 'ok']);
    });
    it('rejects malformed contexts', async () => {
        for (const bad of [null, [], { ...ctx, epoch: 'x' }, { ...ctx, channel_id: '../x' }, { ...ctx, kind: 'chat' }]) expect((await call('miniapps:seal', { ctx: bad, type: 't', body: 1 })).ok).toBe(false);
    });
});

describe('cache IPC', () => {
    it('budget and status and clear', async () => {
        expect((await call('miniapps:cache-set-budget', { budget_bytes: 10 })).value).toBe(50 * 1024 * 1024);
        expect((await call('miniapps:cache-set-budget', { budget_bytes: 'x' })).ok).toBe(false);
        expect((await call('miniapps:cache-status')).value).toMatchObject({ budget_bytes: 50 * 1024 * 1024, used_bytes: 0 });
        expect((await call('miniapps:cache-clear')).ok).toBe(true);
    });
    it('shelf put/get with validation', async () => {
        expect((await call('miniapps:shelf-put', { install_id: 'i1', name: 'a', sealed: new Uint8Array([1, 2]) })).ok).toBe(true);
        expect((await call('miniapps:shelf-get', { install_id: 'i1', name: 'a' })).value?.length).toBe(2);
        expect((await call('miniapps:shelf-put', { install_id: 'i1', name: 'a', sealed: 'str' })).ok).toBe(false);
        expect((await call('miniapps:shelf-get', { install_id: '../x', name: 'a' })).ok).toBe(false);
    });
});

describe('a renderer that reloads or goes away gives its frames back', () => {
    const fakeWc = (id: number) => {
        const on = new Map<string, Array<(...a: unknown[]) => void>>();
        return {
            id,
            on: (ev: string, fn: (...a: unknown[]) => void) => { on.set(ev, [...(on.get(ev) ?? []), fn]); },
            emit: (ev: string, ...a: unknown[]) => { for (const fn of on.get(ev) ?? []) fn(...a); },
            count: (ev: string) => (on.get(ev) ?? []).length,
        };
    };
    const open = async (wc: ReturnType<typeof fakeWc>, hash: string) => (handlers.get('miniapps:frame-open')! as any)({ sender: wc }, { bundle_hash: hash });
    const ready = async () => {
        const b = publish();
        await call('miniapps:ensure-release', { release_id: b.rec.release_id, api_origin: 'https://api.cipherline.chat', token: 't' });
        return b.rec.bundle_hash;
    };
    it('a main-frame reload frees every slot; a same-document or sub-frame navigation does not', async () => {
        const hash = await ready();
        const wc = fakeWc(7); const other = fakeWc(8);
        await open(wc, hash); await open(wc, hash); await open(other, hash);
        expect(wc.count('did-start-navigation')).toBe(1); // watched once, not per open
        wc.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
        wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
        expect(hostRef.frameCount()).toBe(3);
        wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
        expect(hostRef.frameCount()).toBe(1); // the other window keeps its frame
        // reload four times with an app open: the fifth open still works (before the fix it said TOO_MANY_FRAMES)
        for (let i = 0; i < 5; i++) {
            expect((await open(wc, hash)).ok).toBe(true);
            wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
        }
        expect(hostRef.frameCount()).toBe(1);
    });
    it('a crashed or destroyed renderer frees its slots', async () => {
        const hash = await ready();
        const a = fakeWc(9); const b = fakeWc(10);
        await open(a, hash); await open(b, hash);
        a.emit('render-process-gone', {}, { reason: 'crashed' });
        expect(hostRef.frameCount()).toBe(1);
        b.emit('destroyed');
        expect(hostRef.frameCount()).toBe(0);
    });
});
