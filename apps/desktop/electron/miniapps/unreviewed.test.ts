/**
 * Apps store S5 ("Not reviewed" apps, connected apps) on the Electron host: developer-key verification, the device's
 * own key pin, the developer-signed cache sidecar, domain approval, the CSP and the network guard for connected apps.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppCache } from './cache';
import { clappCsp, serveClapp } from './clapp-handler';
import { ensureRelease, type FetchLike } from './fetcher';
import { decideFrameRequest } from './guards';
import { DeveloperKeyPins } from './pins';
import { hostForBundle, verifyReleaseRecord } from './release';
import { buildRelease, newKeypair, resign } from './__fixtures__/testkit';

const store = newKeypair();   // Cipherline's key
const dev = newKeypair();     // the developer's key
const other = newKeypair();   // someone else
const code = (fn: () => unknown): string | undefined => { try { fn(); } catch (e) { return (e as { code?: string }).code; } return undefined; };
const QUIZ = { kind: 'connected', domains: ['quiz.example.org', '*.cdn.quiz.org'] };

describe('release: connected apps and developer keys', () => {
    it('a connected app with valid domains verifies; bad domain lists do not (even when signed)', () => {
        const { rec } = buildRelease(dev.priv, { manifest: QUIZ });
        expect(verifyReleaseRecord(rec, { pubkeys: [dev.pubB64] }).manifest.kind).toBe('connected');
        for (const domains of [undefined, [], ['10.0.0.1'], ['api.cipherline.chat'], ['https://quiz.example.org']]) {
            const r = resign(dev.priv, { ...rec, manifest: { ...rec.manifest, domains } as any });
            expect(code(() => verifyReleaseRecord(r, { pubkeys: [dev.pubB64] }))).toBe('MINIAPP_BAD_RELEASE');
        }
        const onDeviceWithDomains = resign(dev.priv, { ...rec, manifest: { ...rec.manifest, kind: 'on_device' } });
        expect(code(() => verifyReleaseRecord(onDeviceWithDomains, { pubkeys: [dev.pubB64] }))).toBe('MINIAPP_BAD_RELEASE');
    });
    it('a developer-signed release never passes as Cipherline-signed, and the other way round', () => {
        const d = buildRelease(dev.priv).rec;
        const c = buildRelease(store.priv).rec;
        expect(code(() => verifyReleaseRecord(d, { pubkeys: [store.pubB64] }))).toBe('MINIAPP_BAD_SIGNATURE');
        expect(code(() => verifyReleaseRecord(c, { pubkeys: [dev.pubB64] }))).toBe('MINIAPP_BAD_SIGNATURE');
    });
});

describe('device pins', () => {
    const INSTALL = '11111111-1111-4111-8111-111111111111';
    it('first key wins; a different key for the same install is refused; survives a restart', () => {
        let saved: string | null = null;
        const st = { read: () => saved, write: (j: string) => { saved = j; } };
        const p = new DeveloperKeyPins(st);
        p.check(INSTALL, dev.pubB64);
        p.check(INSTALL, dev.pubB64);
        expect(code(() => p.check(INSTALL, other.pubB64))).toBe('MINIAPP_KEY_CHANGED');
        const again = new DeveloperKeyPins(st);
        expect(code(() => again.check(INSTALL, other.pubB64))).toBe('MINIAPP_KEY_CHANGED');
        expect(again.get(INSTALL)).toBe(dev.pubB64);
    });
    it('refuses malformed input and ignores a corrupt file', () => {
        const p = new DeveloperKeyPins({ read: () => '{nope', write: () => undefined });
        expect(code(() => p.check('not-a-uuid', dev.pubB64))).toBe('MINIAPP_BAD_INPUT');
        expect(code(() => p.check(INSTALL, 'short'))).toBe('MINIAPP_BAD_INPUT');
    });
});

describe('cache + fetch for a developer-signed bundle', () => {
    let root: string;
    let cache: AppCache;
    beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'cl-s5-')); cache = new AppCache({ root, verify: () => ({ pubkeys: [store.pubB64] }) }); });
    afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

    const serve = (built: ReturnType<typeof buildRelease>): FetchLike => async (url) => {
        const u = new URL(url);
        const body = u.pathname.includes('/releases/') ? Buffer.from(JSON.stringify(built.rec)) : Buffer.from(built.files.get(decodeURIComponent(u.pathname.split(`/bundles/${built.rec.bundle_hash}/`)[1]))!);
        return { status: 200, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer };
    };
    const fetchIt = (built: ReturnType<typeof buildRelease>, o: { developerKey?: string; approvedDomains?: string[] }) =>
        ensureRelease({ releaseId: built.rec.release_id, base: 'https://api.test/v1/miniapps', fetch: serve(built), cache, verify: { pubkeys: [store.pubB64] }, ...o });

    it('the same files published again open under the new release’s own record', async () => {
        const first = buildRelease(store.priv);
        const again = buildRelease(store.priv);
        expect(again.rec.bundle_hash).toBe(first.rec.bundle_hash);
        await fetchIt(first, {});
        expect((await fetchIt(again, {})).release_id).toBe(again.rec.release_id);
        expect((await cache.open(again.rec.bundle_hash))?.release_id).toBe(again.rec.release_id);
    });

    it('verifies against the pinned developer key only, stores the sidecar, re-opens after a restart', async () => {
        const built = buildRelease(dev.priv);
        await expect(fetchIt(built, {})).rejects.toMatchObject({ code: 'MINIAPP_BAD_SIGNATURE' });          // not Cipherline-signed
        await expect(fetchIt(built, { developerKey: other.pubB64 })).rejects.toMatchObject({ code: 'MINIAPP_BAD_SIGNATURE' });
        const rec = await fetchIt(built, { developerKey: dev.pubB64 });
        expect(await cache.developerKeyOf(rec.bundle_hash)).toBe(dev.pubB64);
        const fresh = new AppCache({ root, verify: () => ({ pubkeys: [store.pubB64] }) });
        expect((await fresh.open(rec.bundle_hash))?.release_id).toBe(rec.release_id);
        // Asking for this bundle under a different pinned key never returns it.
        expect(await fresh.open(rec.bundle_hash, other.pubB64)).toBeNull();
    });
    it('a connected app needs every domain approved', async () => {
        const built = buildRelease(dev.priv, { manifest: QUIZ });
        await expect(fetchIt(built, { developerKey: dev.pubB64, approvedDomains: ['quiz.example.org'] })).rejects.toMatchObject({ code: 'MINIAPP_DOMAINS_NOT_APPROVED' });
        await expect(fetchIt(built, { developerKey: dev.pubB64, approvedDomains: QUIZ.domains })).resolves.toBeTruthy();
        // Already downloaded, then a site is no longer on this install's list: the copy on disk opens nothing either.
        await expect(fetchIt(built, { developerKey: dev.pubB64, approvedDomains: QUIZ.domains.slice(1) })).rejects.toMatchObject({ code: 'MINIAPP_DOMAINS_NOT_APPROVED' });
        await expect(fetchIt(built, { developerKey: dev.pubB64 })).rejects.toMatchObject({ code: 'MINIAPP_DOMAINS_NOT_APPROVED' });
    });
});

describe('frame CSP and network guard for connected apps (M4 stays true for on-device apps)', () => {
    const quiz = buildRelease(dev.priv, { manifest: QUIZ }).rec;
    const board = buildRelease(store.priv).rec;
    const qh = hostForBundle(quiz.bundle_hash), bh = hostForBundle(board.bundle_hash);
    const domainsFor = (h: string) => (h === qh ? QUIZ.domains : []);

    it('CSP lists the domains for connect/img/media only, never script/frame/worker', async () => {
        const r = await serveClapp('GET', `clapp://${qh}/index.html`, null, { lookup: (h) => (h === qh ? quiz : null), read: async () => Buffer.from('<p>'), ancestors: () => ['https://app'] });
        const csp = r.headers['Content-Security-Policy'];
        for (const dir of ['connect-src', 'img-src', 'media-src']) expect(csp).toMatch(new RegExp(`${dir} [^;]*https://quiz\\.example\\.org https://\\*\\.cdn\\.quiz\\.org`));
        for (const dir of ['script-src', 'frame-src', 'worker-src', 'form-action', 'font-src', 'style-src']) expect(csp.split('; ').find((x) => x.startsWith(dir))).not.toMatch(/https:/);
        expect(clappCsp(bh, ['https://app']).split('; ').find((x) => x.startsWith('connect-src'))).toBe(`connect-src clapp://${bh}`);
    });
    it('the guard lets a connected frame reach exactly its https domains', () => {
        const f = (url: string, frameHost: string) => decideFrameRequest({ url, frameUrl: `clapp://${frameHost}/index.html`, domainsFor });
        expect(f('https://quiz.example.org/api', qh)).toBe('allow');
        expect(f('https://img.cdn.quiz.org/a.png', qh)).toBe('allow');
        expect(f('http://quiz.example.org/api', qh)).toBe('block');
        expect(f('wss://quiz.example.org/ws', qh)).toBe('allow'); // §34
        expect(f('ws://quiz.example.org/ws', qh)).toBe('block');
        expect(f('https://quiz.example.org:8443/', qh)).toBe('block');
        expect(f('https://evil.example.org/', qh)).toBe('block');
        expect(f('https://api.cipherline.chat/v1/me', qh)).toBe('block');
        // an on-device frame (and another app) still reaches nothing (M4)
        expect(f('https://quiz.example.org/api', bh)).toBe('block');
        expect(f(`clapp://${bh}/app.js`, qh)).toBe('block');
        expect(decideFrameRequest({ url: 'https://quiz.example.org/', frameUrl: 'https://app/index.html', domainsFor })).toBe('not_app_frame');
    });
});
