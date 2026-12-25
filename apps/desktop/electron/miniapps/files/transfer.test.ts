/**
 * §32 transfers against a local server: throttled, broken, lying about lengths, redirecting somewhere private, endless.
 * The real SSRF guard runs (only DNS is made up); the real engine reads and writes real files. What differs from the app:
 * the connection is plain http to 127.0.0.1 instead of https to the checked address.
 */
import { promises as dns } from 'node:dns';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertPublicHttpUrl } from '../../net-guard';
import { cleanHeaders, realTransferDeps, Transfers, type TransferDeps, type TransferOwner } from './transfer';
import type { TransferView } from './types';

const HOST = 'files.cl-fixture.org';
const OTHER = 'cdn.cl-fixture.org';
const PRIVATE = 'inside.cl-fixture.org';
type Route = (req: http.IncomingMessage, res: http.ServerResponse) => void;
let server: http.Server;
let port = 0;
let dir = '';
let route: Route = (_req, res) => res.end();
let seen: Array<{ host: string; method: string; path: string; headers: http.IncomingHttpHeaders }> = [];
let marked: string[] = [];

beforeAll(async () => {
    server = http.createServer((req, res) => route(req, res));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as { port: number }).port;
});
afterAll(() => { server.closeAllConnections(); server.close(); });
beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cl-xfer-'));
    seen = []; marked = [];
    vi.spyOn(dns, 'lookup').mockImplementation((async (host: string) => [{ address: host === PRIVATE ? '10.1.2.3' : '93.184.216.34', family: 4 }]) as never);
});
afterEach(async () => { vi.restoreAllMocks(); server.closeAllConnections(); await fsp.rm(dir, { recursive: true, force: true }); });

function make(over: Partial<TransferDeps> = {}) {
    const views: Array<TransferView & { at: number }> = [];
    const deps: TransferDeps = {
        ...realTransferDeps(async (f) => { marked.push(f); }),
        guard: assertPublicHttpUrl,
        request: (url, options) => {
            expect(typeof options.lookup).toBe('function'); // pinned to the checked address
            const headers = options.headers as Record<string, string>;
            seen.push({ host: url.hostname, method: options.method!, path: url.pathname, headers });
            return http.request({ host: '127.0.0.1', port, path: url.pathname + url.search, method: options.method, headers, agent: false });
        },
        ...over,
    };
    const t = new Transfers(deps, (v) => views.push({ ...v, at: Date.now() }));
    const end = async (id: string) => vi.waitFor(() => {
        const v = t.list().find((x) => x.id === id)!;
        expect(v.state).not.toBe('running');
        return v;
    }, { timeout: 60_000, interval: 10 });
    return { t, views, end };
}
const from = (over: Partial<TransferOwner> = {}): TransferOwner => ({ installId: 'i1', appName: 'Test', releaseId: 'r1', owner: 'o1', domains: [HOST, OTHER, PRIVATE], ...over });
const url = (p: string, host = HOST) => `https://${host}${p}`;
const dest = (n = 'out.bin') => path.join(dir, n);
const file = async (bytes: Buffer, name = 'in.bin') => {
    const p = path.join(dir, name);
    await fsp.writeFile(p, bytes);
    const st = await fsp.stat(p);
    return { h: 'f-aaaaaaaa', path: p, name, size: st.size, mtimeMs: st.mtimeMs, mime: 'application/octet-stream' };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const body = Buffer.from(Array.from({ length: 200_000 }, (_, i) => i % 251));

describe('download', () => {
    it('writes beside the place, marks it, then takes the name; sends no cookie and nothing of Cipherline', async () => {
        route = (_q, res) => { res.writeHead(200, { 'content-length': body.length, 'set-cookie': 'a=1' }); res.end(body); };
        const x = make();
        const v = await x.end(x.t.startDownload(from(), { url: url('/a'), dest: dest(), headers: { Authorization: 'Bearer t' } }));
        expect(v).toMatchObject({ state: 'done', done: body.length, total: body.length, status: 200, site: HOST, direction: 'down' });
        expect(await fsp.readFile(dest())).toEqual(body);
        expect(marked).toHaveLength(1);
        expect(marked[0].endsWith('.clpart')).toBe(true);
        expect(await fsp.readdir(dir)).toEqual(['out.bin']);
        expect(Object.keys(seen[0].headers).sort()).toEqual(['accept-encoding', 'authorization']);
    });

    it('a slow site: progress at most 10 times a second, and the last state always arrives', async () => {
        route = (_q, res) => {
            res.writeHead(200, { 'content-length': 100 * 1000 });
            let n = 0;
            const timer = setInterval(() => { res.write(Buffer.alloc(1000)); if (++n === 100) { clearInterval(timer); res.end(); } }, 10);
        };
        const x = make();
        const started = Date.now();
        await x.end(x.t.startDownload(from(), { url: url('/slow'), dest: dest() }));
        const seconds = (Date.now() - started) / 1000;
        const moving = x.views.filter((v) => v.state === 'running' && v.done > 0);
        expect(moving.length).toBeGreaterThan(2);
        expect(moving.length).toBeLessThanOrEqual(Math.ceil(seconds * 10) + 1);
        expect(x.views.at(-1)).toMatchObject({ state: 'done', done: 100_000 });
    });

    it('cut off without a validator: fails, and no half file is left', async () => {
        route = (_q, res) => { res.writeHead(200, { 'content-length': body.length }); res.write(body.subarray(0, 5000)); setTimeout(() => res.destroy(), 30); };
        const x = make();
        const id = x.t.startDownload(from(), { url: url('/cut'), dest: dest() });
        expect(await x.end(id)).toMatchObject({ state: 'failed', resumable: false });
        await sleep(30);
        expect(await fsp.readdir(dir)).toEqual([]);
        expect(() => x.t.resume(id)).toThrow('cannot go on');
    });

    const ranged = (content: () => Buffer, etag: () => string, cutFirst: number): Route => {
        let first = true;
        return (q, res) => {
            const all = content();
            const at = q.headers.range && q.headers['if-range'] === etag() ? Number(/bytes=(\d+)-/.exec(q.headers.range)![1]) : 0;
            res.writeHead(at ? 206 : 200, { etag: etag(), 'accept-ranges': 'bytes', 'content-length': all.length - at, ...(at ? { 'content-range': `bytes ${at}-${all.length - 1}/${all.length}` } : {}) });
            if (first) { first = false; res.write(all.subarray(0, cutFirst)); setTimeout(() => res.destroy(), 50); } else res.end(all.subarray(at));
        };
    };

    it('cut off with a strong validator: goes on with a range and ends with the same bytes', async () => {
        route = ranged(() => body, () => '"v1"', 70_000);
        const x = make();
        const id = x.t.startDownload(from(), { url: url('/r'), dest: dest() });
        const failed = await x.end(id);
        expect(failed).toMatchObject({ state: 'failed', resumable: true, total: body.length });
        expect(failed.done).toBeGreaterThan(0);
        x.t.resume(id);
        expect(await x.end(id)).toMatchObject({ state: 'done' });
        expect(seen[1].headers.range).toBe(`bytes=${failed.done}-`);
        expect(seen[1].headers['if-range']).toBe('"v1"');
        expect(await fsp.readFile(dest())).toEqual(body);
    });

    it('the file changed on the site before the resume: starts over, never a mix', async () => {
        let version = 1;
        route = ranged(() => (version === 1 ? body : Buffer.alloc(1234, 9)), () => `"v${version}"`, 70_000);
        const x = make();
        const id = x.t.startDownload(from(), { url: url('/r'), dest: dest() });
        await x.end(id);
        version = 2;
        x.t.resume(id);
        await x.end(id);
        expect(await fsp.readFile(dest())).toEqual(Buffer.alloc(1234, 9));
    });

    it('more bytes than the limit from a body that never ends: stopped, nothing left', async () => {
        route = (_q, res) => {
            res.writeHead(200);
            const pump = () => { while (!res.destroyed && res.write(Buffer.alloc(64 * 1024))) { /* until full */ } };
            res.on('drain', pump);
            pump();
        };
        const x = make({ maxBytes: 1024 * 1024 });
        expect(await x.end(x.t.startDownload(from(), { url: url('/endless'), dest: dest() }))).toMatchObject({ state: 'failed', fail: 'too_large' });
        await sleep(30);
        expect(await fsp.readdir(dir)).toEqual([]);
    });

    it('nothing moving ends as stalled', async () => {
        route = (_q, res) => { res.writeHead(200, { 'content-length': 10 }); res.write('abc'); };
        const x = make({ stallMs: 150 });
        expect(await x.end(x.t.startDownload(from(), { url: url('/stall'), dest: dest() }))).toMatchObject({ state: 'failed', fail: 'stalled' });
    });

    it.each([
        ['a site that was not approved', 'https://elsewhere.cl-fixture.org/x'],
        ['plain http', `http://${HOST}/x`],
        ['another port', `https://${HOST}:8443/x`],
        ['a bare private address', 'https://127.0.0.1/x'],
        ['an approved name that resolves to a private address', `https://${PRIVATE}/x`],
    ])('a redirect to %s is not followed', async (_what, location) => {
        route = (_q, res) => { res.writeHead(302, { location }); res.end(); };
        const x = make();
        expect(await x.end(x.t.startDownload(from(), { url: url('/go'), dest: dest() }))).toMatchObject({ state: 'failed', fail: 'not_approved' });
        expect(seen).toHaveLength(1); // nothing was sent to the second place
    });

    it('a redirect to another approved site goes there without the app\'s headers; a loop ends', async () => {
        route = (q, res) => { if (q.url === '/go') { res.writeHead(302, { location: url('/there', OTHER) }); res.end(); } else res.end('ok'); };
        const x = make();
        await x.end(x.t.startDownload(from(), { url: url('/go'), dest: dest(), headers: { authorization: 'Bearer t' } }));
        expect(seen.map((s) => [s.host, s.headers.authorization])).toEqual([[HOST, 'Bearer t'], [OTHER, undefined]]);
        route = (_q, res) => { res.writeHead(302, { location: url('/loop') }); res.end(); };
        seen = [];
        expect(await x.end(x.t.startDownload(from(), { url: url('/loop'), dest: dest('b') }))).toMatchObject({ state: 'failed', fail: 'redirect' });
        expect(seen).toHaveLength(6);
    });

    it('a first address that is not approved, or a header that is not allowed, is refused at once', () => {
        const x = make();
        expect(() => x.t.startDownload(from(), { url: 'https://nope.cl-fixture.org/x', dest: dest() })).toThrow('MINIAPP_SITE_NOT_APPROVED');
        for (const h of ['Cookie', 'Host', 'Origin', 'Range', 'X-Cipherline-Device', 'x-forwarded-for', 'referer', 'user-agent', 'proxy-authorization']) {
            expect(() => cleanHeaders({ [h]: 'x' })).toThrow('not allowed');
        }
        expect(() => cleanHeaders({ accept: 'a\r\nhost: b' })).toThrow('not allowed');
        expect(cleanHeaders({ 'X-Folder': 'mods', Accept: '*/*' })).toEqual({ 'x-folder': 'mods', accept: '*/*' });
        expect(seen).toEqual([]);
    });

    it('a squeezed body is refused unless it is the .gz that was asked for', async () => {
        route = (_q, res) => { res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': 3 }); res.end('abc'); };
        const x = make();
        expect(await x.end(x.t.startDownload(from(), { url: url('/z'), dest: dest('a.txt') }))).toMatchObject({ fail: 'encoding' });
        expect(await x.end(x.t.startDownload(from(), { url: url('/z'), dest: dest('a.tar.gz') }))).toMatchObject({ state: 'done' });
    });

    it('cancel stops it and takes the part file; a fourth at once is refused, another app is not affected', async () => {
        route = (_q, res) => { res.writeHead(200, { 'content-length': 10 }); res.write('abc'); };
        const x = make();
        const ids = [1, 2, 3].map((n) => x.t.startDownload(from(), { url: url('/h'), dest: dest(`${n}`) }));
        expect(() => x.t.startDownload(from(), { url: url('/h'), dest: dest('4') })).toThrow('at most 3');
        x.t.startDownload(from({ installId: 'i2' }), { url: url('/h'), dest: dest('5') });
        await sleep(80);
        x.t.cancelWhere(() => true);
        await sleep(80);
        expect(x.t.list().filter((v) => ids.includes(v.id)).map((v) => v.state)).toEqual(['canceled', 'canceled', 'canceled']);
        expect(await fsp.readdir(dir)).toEqual([]);
    });
});

describe('upload', () => {
    const take = (status = 200, reply = 'thanks') => {
        const got: Buffer[] = [];
        route = (q, res) => { q.on('data', (c: Buffer) => got.push(c)); q.on('end', () => { res.writeHead(status); res.end(reply); }); };
        return () => Buffer.concat(got);
    };

    it('PUT sends exactly the file; the site\'s answer comes back', async () => {
        const got = take(201, 'stored');
        const x = make();
        const v = await x.end(x.t.startUpload(from(), { file: await file(body), url: url('/u'), method: 'PUT' }));
        expect(v).toMatchObject({ state: 'done', status: 201, body: 'stored', done: body.length, direction: 'up' });
        expect(got()).toEqual(body);
        expect(seen[0].headers['content-length']).toBe(body.length);
        expect(seen[0].headers.cookie).toBeUndefined();
    });

    it('POST as a form, with the app\'s fields', async () => {
        const got = take();
        const x = make();
        await x.end(x.t.startUpload(from(), { file: await file(Buffer.from('DATA'), 'a".bin'), url: url('/u'), method: 'POST', form: { file_field: 'file', fields: { folder: 'mods' } } }));
        const text = got().toString();
        expect(text).toContain('name="folder"\r\n\r\nmods');
        expect(text).toContain('name="file"; filename="a%22.bin"');
        expect(text).toContain('DATA\r\n--cl');
    });

    it('a refusal by the site, and a redirect after a form', async () => {
        take(413, 'too big for us');
        const x = make();
        expect(await x.end(x.t.startUpload(from(), { file: await file(body), url: url('/u'), method: 'PUT' }))).toMatchObject({ state: 'failed', fail: 'status', status: 413, body: 'too big for us' });
        take(303);
        expect(await x.end(x.t.startUpload(from(), { file: await file(body), url: url('/u'), method: 'PUT' }))).toMatchObject({ state: 'done' });
        take(302);
        expect(await x.end(x.t.startUpload(from(), { file: await file(body), url: url('/u'), method: 'PUT' }))).toMatchObject({ fail: 'redirect' });
    });

    it('a 307 to an approved name that resolves privately sends the file nowhere else', async () => {
        route = (q, res) => { q.resume(); res.writeHead(307, { location: url('/x', PRIVATE) }); res.end(); };
        const x = make();
        expect(await x.end(x.t.startUpload(from(), { file: await file(body), url: url('/u'), method: 'PUT' }))).toMatchObject({ fail: 'not_approved' });
        expect(seen).toHaveLength(1);
    });

    it('a file that changed since it was picked is not sent', async () => {
        take();
        const x = make();
        const rec = await file(body);
        await fsp.writeFile(rec.path, 'something else');
        expect(await x.end(x.t.startUpload(from(), { file: rec, url: url('/u'), method: 'PUT' }))).toMatchObject({ fail: 'changed' });
        expect(seen).toEqual([]);
    });

    it('a site that reads nothing: stalls out', async () => {
        route = (q) => { q.pause(); };
        const x = make({ stallMs: 200, replyMs: 200 });
        expect(await x.end(x.t.startUpload(from(), { file: await file(Buffer.alloc(16 * 1024 * 1024)), url: url('/u'), method: 'PUT' }))).toMatchObject({ fail: 'stalled' });
    });
});

/** 2 GB each way without 2 GB on disk: the source is a sparse file, the sink throws the bytes away. */
describe('a 2 GB stream keeps memory flat', () => {
    const SIZE = 2 * 1024 ** 3;
    const watch = () => {
        const base = process.memoryUsage().rss;
        let peak = base;
        const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
        return () => { clearInterval(timer); return Math.round((peak - base) / 1024 / 1024); };
    };

    it('down', async () => {
        const chunk = Buffer.alloc(64 * 1024, 1);
        route = (_q, res) => {
            res.writeHead(200, { 'content-length': SIZE });
            let sent = 0;
            const pump = () => {
                while (sent < SIZE) { sent += chunk.length; if (!res.write(chunk)) return; }
                res.end();
            };
            res.on('drain', pump);
            pump();
        };
        let sunk = 0;
        const x = make({
            openSink: () => {
                const w = new Writable({ write(c: Buffer, _e, cb) { sunk += c.length; setImmediate(cb); } });
                w.on('finish', () => w.destroy());
                return w;
            },
            rename: async () => {},
        });
        const stop = watch();
        const started = Date.now();
        const v = await x.end(x.t.startDownload(from(), { url: url('/big'), dest: dest() }));
        const grew = stop();
        console.log(`2 GB down: ${((Date.now() - started) / 1000).toFixed(1)} s, peak memory +${grew} MB`);
        expect(v).toMatchObject({ state: 'done', done: SIZE });
        expect(sunk).toBe(SIZE);
        expect(grew).toBeLessThan(300);
    }, 180_000);

    it('up', async () => {
        const p = dest('sparse.bin');
        await fsp.writeFile(p, '');
        await fsp.truncate(p, SIZE);
        const st = fs.statSync(p);
        let got = 0;
        route = (q, res) => { q.on('data', (c: Buffer) => { got += c.length; }); q.on('end', () => res.end('ok')); };
        const x = make();
        const stop = watch();
        const started = Date.now();
        const v = await x.end(x.t.startUpload(from(), { file: { h: 'f-aaaaaaaa', path: p, name: 'sparse.bin', size: SIZE, mtimeMs: st.mtimeMs, mime: 'application/octet-stream' }, url: url('/u'), method: 'PUT' }));
        const grew = stop();
        console.log(`2 GB up: ${((Date.now() - started) / 1000).toFixed(1)} s, peak memory +${grew} MB`);
        expect(v).toMatchObject({ state: 'done', done: SIZE });
        expect(got).toBe(SIZE);
        expect(grew).toBeLessThan(300);
    }, 180_000);
});
