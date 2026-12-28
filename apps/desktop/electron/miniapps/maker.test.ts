/**
 * Self-hosted apps (docs/plans/apps/hosting.md): the address rules, the request to the maker's server, and that nothing
 * is asked of it before the member agreed to its hostname. Next's twin: `apps/desktop-host/src/miniapps/maker.rs`.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppCache } from './cache';
import { ensureRelease, type FetchLike } from './fetcher';
import { parseHostUrl } from './host-url';
import { createMakerFetch, type MakerFetchDeps } from './maker-fetch';
import { buildRelease, newKeypair } from './__fixtures__/testkit';

describe('host_url rules', () => {
    it('accepts a public https base and drops the trailing slash', () => {
        expect(parseHostUrl('https://apps.example.org')).toEqual({ base: 'https://apps.example.org', hostname: 'apps.example.org' });
        expect(parseHostUrl('https://apps.example.org/')).toEqual({ base: 'https://apps.example.org', hostname: 'apps.example.org' });
        expect(parseHostUrl('HTTPS://Apps.Example.ORG:8443/a/b/')).toEqual({ base: 'https://apps.example.org:8443/a/b', hostname: 'apps.example.org' });
        expect(parseHostUrl('https://apps.example.org./x')).toEqual({ base: 'https://apps.example.org./x', hostname: 'apps.example.org' });
        expect(parseHostUrl('https://notcipherline.chat')?.hostname).toBe('notcipherline.chat');
    });
    it('refuses everything else', () => {
        for (const bad of [
            undefined, null, 5, '', 'http://apps.example.org', 'ftp://apps.example.org', 'apps.example.org', 'https://', 'https://u@apps.example.org', 'https://u:p@apps.example.org',
            'https://@apps.example.org', 'https://apps.example.org/?a=1', 'https://apps.example.org?', 'https://apps.example.org/#x', 'https://apps.example.org\\@evil.example',
            'https://apps.example.org/a b', ' https://apps.example.org', 'https://127.0.0.1', 'https://8.8.8.8/x', 'https://2130706433', 'https://0x7f.1', 'https://[::1]',
            'https://[2606:4700::1111]', 'https://localhost', 'https://localhost./', 'https://a.localhost', 'https://printer.local', 'https://db.internal',
            'https://DB.Internal.', 'https://cipherline.chat', 'https://api.cipherline.chat/v1', 'https://CIPHERLINE.chat.', `https://a.example/${'x'.repeat(300)}`,
        ]) expect(parseHostUrl(bad), String(bad)).toBeNull();
    });
});

describe('the request to a maker’s server', () => {
    let server: http.Server;
    let port: number;
    const seen: http.IncomingHttpHeaders[] = [];
    beforeAll(async () => {
        server = http.createServer((req, res) => {
            seen.push(req.headers);
            if (req.url === '/moved') { res.writeHead(302, { location: '/a' }); return res.end(); }
            if (req.url === '/gone') { res.writeHead(410); return res.end(); }
            if (req.url === '/unsized') { res.writeHead(200); res.write('1234'); return res.end('5678'); }
            if (req.url === '/stall') { res.writeHead(200, { 'content-length': '4' }); return res.write('1'); }
            res.writeHead(200, { 'set-cookie': 'id=1' });
            res.end('ok');
        });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
        port = (server.address() as AddressInfo).port;
    });
    afterAll(() => { server.closeAllConnections(); server.close(); });
    afterEach(() => { seen.length = 0; });

    // The name resolves nowhere: the connection can only reach the server through the address the guard returned.
    const guard = vi.fn(async () => ({ ip: '127.0.0.1', family: 4, hostname: 'maker.invalid' }));
    const make = (o: Partial<MakerFetchDeps> = {}) => createMakerFetch({ guard, request: (u, opts, cb) => http.request(u, { ...opts, agent: false }, cb), ...o });
    const url = (p: string) => `http://maker.invalid:${port}${p}`;

    it('is pinned to the checked address and says nothing about the member', async () => {
        const f = make();
        expect(Buffer.from(await f(url('/a'), 10)).toString()).toBe('ok');
        await f(url('/a'), 10);
        expect(seen).toHaveLength(2);
        for (const h of seen) expect(Object.keys(h).sort()).toEqual(['accept-encoding', 'connection', 'host']);
    });
    it('follows no redirect, takes only 200, and stops at the signed size', async () => {
        const f = make();
        await expect(f(url('/moved'), 10)).rejects.toMatchObject({ code: 'MINIAPP_FETCH_FAILED' });
        expect(seen).toHaveLength(1);
        await expect(f(url('/gone'), 10)).rejects.toMatchObject({ code: 'MINIAPP_FETCH_FAILED' });
        await expect(f(url('/a'), 1)).rejects.toMatchObject({ code: 'MINIAPP_TOO_LARGE' });
        await expect(f(url('/unsized'), 5)).rejects.toMatchObject({ code: 'MINIAPP_TOO_LARGE' });
        await expect(make({ idleMs: 100 })(url('/stall'), 10)).rejects.toMatchObject({ code: 'MINIAPP_FETCH_FAILED' });
    });
    it('the real guard refuses private and unencrypted addresses before any request', async () => {
        const request = vi.fn();
        const f = createMakerFetch({ request });
        for (const u of ['https://127.0.0.1/a', 'https://10.1.2.3/a', 'https://localhost/a', 'https://[fd00::1]/a']) await expect(f(u, 10)).rejects.toMatchObject({ code: 'MINIAPP_FETCH_FAILED' });
        expect(request).not.toHaveBeenCalled();
    });
});

describe('ensureRelease for a self-hosted release', () => {
    const store = newKeypair();
    let root: string;
    let cache: AppCache;
    beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'cl-maker-')); cache = new AppCache({ root, verify: () => ({ pubkeys: [store.pubB64] }) }); });
    afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

    const built = buildRelease(store.priv);
    const HOST = 'https://apps.example.org/base';
    const api = (hostUrl: unknown) => vi.fn<FetchLike>(async (u) => {
        expect(u).toContain('/releases/'); // never a bundle from Cipherline
        const body = Buffer.from(JSON.stringify({ ...built.rec, host_url: hostUrl }));
        return { status: 200, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer };
    });
    const maker = () => vi.fn(async (u: string, _max: number) => built.files.get(decodeURIComponent(u.slice(HOST.length + 1)))!);
    const go = (o: { hostUrl?: unknown; approvedHost?: string; makerFetch?: ReturnType<typeof maker>; fetch?: FetchLike }) =>
        ensureRelease({ releaseId: built.rec.release_id, base: 'https://api.test/v1/miniapps', fetch: o.fetch ?? api(o.hostUrl ?? HOST), cache, verify: { pubkeys: [store.pubB64] }, makerFetch: o.makerFetch, approvedHost: o.approvedHost });

    it('asks nothing of the maker before the yes for that hostname', async () => {
        const own = maker();
        await expect(go({ makerFetch: own })).rejects.toMatchObject({ code: 'MINIAPP_HOST_CONSENT', message: expect.stringContaining('apps.example.org') });
        await expect(go({ makerFetch: own, approvedHost: 'other.example.org' })).rejects.toMatchObject({ code: 'MINIAPP_HOST_CONSENT' });
        expect(own).not.toHaveBeenCalled();
    });
    it('downloads every file from the maker, then needs no question for the cached copy', async () => {
        const own = maker();
        const rec = await go({ makerFetch: own, approvedHost: 'apps.example.org' });
        expect(rec.release_id).toBe(built.rec.release_id);
        expect('host_url' in rec).toBe(false);
        expect(own.mock.calls.map((c) => c[0]).sort()).toEqual(built.rec.files.map((f) => `${HOST}/${f.path}`).sort());
        for (const [u, max] of own.mock.calls) expect(max).toBe(built.rec.files.find((f) => u.endsWith(`/${f.path}`))!.bytes);
        await go({ makerFetch: own });
        expect(own).toHaveBeenCalledTimes(built.rec.files.length);
    });
    it('a bad address or changed bytes are refused', async () => {
        const own = maker();
        for (const hostUrl of ['https://10.0.0.1', 'http://apps.example.org', 5]) await expect(go({ hostUrl, makerFetch: own, approvedHost: '10.0.0.1' })).rejects.toMatchObject({ code: 'MINIAPP_BAD_RELEASE' });
        expect(own).not.toHaveBeenCalled();
        const tampered = vi.fn(async (_u: string, max: number) => new Uint8Array(max));
        await expect(go({ makerFetch: tampered, approvedHost: 'apps.example.org' })).rejects.toMatchObject({ code: 'MINIAPP_HASH_MISMATCH' });
    });
});
