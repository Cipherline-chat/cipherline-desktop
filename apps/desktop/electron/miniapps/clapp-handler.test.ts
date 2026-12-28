import { describe, expect, it } from 'vitest';
import { clappCsp, injectPrelude, PRELUDE_JS, PRELUDE_PATH, serveClapp, type ClappDeps } from './clapp-handler';
import { hostForBundle } from './release';
import { buildRelease, newKeypair } from './__fixtures__/testkit';

const k = newKeypair();
const { rec, files } = buildRelease(k.priv, { files: { 'a/b.css': 'body{}', 'snd.opus': Buffer.alloc(100, 1) } });
const host = hostForBundle(rec.bundle_hash);
const deps: ClappDeps = {
    lookup: (h) => (h === host ? rec : null),
    read: async (_r, p) => files.get(p) ?? null,
    ancestors: () => ['http://127.0.0.1:42917'],
};
const get = (u: string, range: string | null = null, m = 'GET') => serveClapp(m, u, range, deps);

describe('CSP (contract §4.2)', () => {
    const csp = clappCsp(host, ['http://127.0.0.1:42917']);
    it('matches the contract and never allows eval or the network', () => {
        expect(csp).toContain(`script-src clapp://${host} 'wasm-unsafe-eval'`);
        expect(csp).toContain(`connect-src clapp://${host};`);
        expect(csp).toContain("default-src 'none'");
        for (const d of ["frame-src 'none'", "child-src 'none'", 'worker-src blob:', "object-src 'none'", "base-uri 'none'", "form-action 'none'"]) expect(csp).toContain(d);
        expect(csp).not.toContain("'unsafe-eval'");
        expect(csp.replace(/; frame-ancestors .*$/, '')).not.toMatch(/https?:|wss?:|\*/);
        expect(csp).toContain('frame-ancestors http://127.0.0.1:42917');
    });
    it('§34: a connected app gets https and wss to its sites, and nothing else on the network', () => {
        const net = clappCsp(host, [], ['live.clfixture.org', '*.edge.clfixture.org']);
        expect(net).toContain(`connect-src clapp://${host} https://live.clfixture.org https://*.edge.clfixture.org wss://live.clfixture.org wss://*.edge.clfixture.org;`);
        expect(net).not.toMatch(/(^|\s)(ws:|http:|wss:(?!\/\/))/);
        // Only connect-src takes wss.
        expect(net.split('; ').filter((d) => d.includes('wss://'))).toHaveLength(1);
    });
    it('no ancestors configured: nobody may frame it', () => { expect(clappCsp(host, [])).toContain("frame-ancestors 'none'"); });
});

describe('serving', () => {
    it('serves the entry at the root with the full header set', async () => {
        const r = await get(`clapp://${host}/`);
        expect(r.status).toBe(200);
        expect(Buffer.from(r.body!).toString()).toContain('<script');
        expect(r.headers['Content-Type']).toBe('text/html; charset=utf-8');
        expect(r.headers['X-Content-Type-Options']).toBe('nosniff');
        expect(r.headers['Cache-Control']).toBe('no-store');
        expect(r.headers['Cross-Origin-Resource-Policy']).toBe('cross-origin');
        expect(r.headers['Access-Control-Allow-Origin']).toBe('*');
        expect(r.headers['Content-Security-Policy']).toContain(`clapp://${host}`);
    });
    it('serves nested files and ignores query strings', async () => {
        const r = await get(`clapp://${host}/a/b.css?x=1`);
        expect(r.status).toBe(200);
        expect(r.headers['Content-Type']).toContain('text/css');
    });
    it('404 for a path not in the signed list, an unknown host, traversal and odd hosts', async () => {
        for (const u of [`clapp://${host}/nope.js`, `clapp://${host}/..%2fapp.js`, `clapp://${host}/%2e%2e/secret.js`, `clapp://${host}/a%5Cb.css`,
            `clapp://${'0'.repeat(32)}/index.html`, 'clapp://localhost/index.html', `clapp://u:p@${host}/index.html`, `clapp://${host}:81/index.html`, `clapp://${host.toUpperCase()}x/`]) {
            expect((await get(u)).status, u).toBe(404);
        }
        expect((await get(`clapp://${host}/%zz`)).status).toBe(400);
    });
    it('only GET and HEAD; HEAD has no body', async () => {
        expect((await get(`clapp://${host}/`, null, 'POST')).status).toBe(405);
        const h = await get(`clapp://${host}/`, null, 'HEAD');
        expect(h.status).toBe(200); expect(h.body).toBeNull();
    });
    it('byte ranges for media', async () => {
        const r = await get(`clapp://${host}/snd.opus`, 'bytes=10-19');
        expect(r.status).toBe(206);
        expect(r.body!.byteLength).toBe(10);
        expect(r.headers['Content-Range']).toBe('bytes 10-19/100');
        expect((await get(`clapp://${host}/snd.opus`, 'bytes=500-')).status).toBe(416);
    });
    it('every error response is still locked down', async () => {
        const r = await get(`clapp://${host}/nope`);
        expect(r.headers['Content-Security-Policy']).toBe("default-src 'none'");
    });
});

describe('prelude (WebRTC and WebTransport removed from the frame)', () => {
    it('is served for an open bundle, never for an unknown host, and is not a release file', async () => {
        const r = await get(`clapp://${host}/${PRELUDE_PATH}`);
        expect(r.status).toBe(200);
        expect(Buffer.from(r.body!).toString()).toBe(PRELUDE_JS);
        expect(PRELUDE_JS).toContain('RTCPeerConnection');
        expect((await get(`clapp://${'0'.repeat(32)}/${PRELUDE_PATH}`)).status).toBe(404);
    });
    it('is injected before the app script in every HTML response', async () => {
        const r = await get(`clapp://${host}/`);
        const html = Buffer.from(r.body!).toString();
        expect(html.indexOf(PRELUDE_PATH)).toBeGreaterThanOrEqual(0);
        expect(html.indexOf(PRELUDE_PATH)).toBeLessThan(html.indexOf('app.js'));
        expect(r.headers['Content-Length']).toBe(String(Buffer.byteLength(html)));
    });
    it('injectPrelude puts its own doctype and tag first, whatever the page starts with', () => {
        const head = `<!doctype html><script src="/${PRELUDE_PATH}"></script>`;
        const starts = ['<!doctype html><title>x</title>', '<p>hi', '<!-- unterminated <script>', '<!-- <head> --><!DOCTYPE html><body>',
            // A browser ends a comment at both of these; looking for `-->` alone put the app's script first.
            '<!--><script>a()</script><!-- --><p>', '<!-- --!><script>a()</script><!-- --><p>', '<!---><script>a()</script>-->'];
        for (const page of starts) expect(injectPrelude(page), page).toBe(head + page);
        expect(injectPrelude('\uFEFF<!doctype html>x')).toBe(`${head}<!doctype html>x`);
    });
});

describe('§32: the prelude tells the host about a file drag, and nothing about the files', () => {
    it('posts only the word', () => {
        expect(PRELUDE_JS).toContain("{cl:'filedrag'}");
        expect(PRELUDE_JS).not.toMatch(/dataTransfer\.(files|items)/);
    });
});
