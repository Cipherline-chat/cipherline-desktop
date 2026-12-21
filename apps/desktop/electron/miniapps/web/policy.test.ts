import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import v from '../../../../../packages/shared/miniapps/vectors/web-v1.json';
import { isWithin, navDecision, presentedUrl, showsOthers, siteFor, strictSearchHost, webHostError, type WebNav } from './policy';
import { pageJson } from './page-scripts';
import { keyAllowed, requestDecision, webUserAgent } from './slot';
import { openArg, rectArg, sitesArg } from './ipc';

const shared = path.resolve(__dirname, '../../../../../packages/shared/miniapps/web.ts');

describe('web slot rules in the main process', () => {
    it('are an exact copy of the shared ones', () => {
        const copy = readFileSync(path.join(__dirname, 'policy.ts'), 'utf8');
        expect(copy.slice(copy.indexOf('policy.test.ts fails when the two differ.\n') + 42)).toBe(readFileSync(shared, 'utf8'));
    });
    it('Cipherline Next carries the same page scripts and headers', () => {
        expect(readFileSync(path.resolve(__dirname, '../../../../desktop-host/src/miniapps/web-page.json'), 'utf8')).toBe(pageJson());
    });
    it(`pass the shared vectors (${v.nav.length} addresses)`, () => {
        for (const h of v.hosts_ok) expect(webHostError(h), h).toBeNull();
        for (const h of v.hosts_bad) expect(webHostError(h), String(h)).not.toBeNull();
        for (const [h, r] of v.site_for) expect(siteFor(h as string, v.sites)?.host ?? null, String(h)).toBe(r);
        for (const n of v.nav) expect(navDecision({ ...n, sites: v.sites } as WebNav).ok, n.url).toBe(n.ok);
        for (const [a, b] of v.strict) expect(strictSearchHost(a)).toBe(b);
        for (const [u, yes] of v.shows_others) expect(showsOthers(new URL(u as string)), String(u)).toBe(yes);
        expect(isWithin('/a')).toBe(true);
        expect(presentedUrl('https://evil.example.org/', { link: true, press_ms: 5, typed: false }, v.sites)).toBeNull();
    });
});

describe('what a request may do', () => {
    const yes = () => ({ ok: true as const, host: 'club.org' }); const no = () => ({ ok: false as const, why: 'not_listed' as const });
    it('documents and frames follow the site list; http is asked again as https', () => {
        for (const t of ['mainFrame', 'subFrame']) { expect(requestDecision('https://club.org/', t, yes)).toBe('allow'); expect(requestDecision('https://evil.example.org/', t, no)).toBe('refuse'); expect(requestDecision('http://club.org/', t, yes)).toBe('upgrade'); }
    });
    it('everything else: public https on the normal port only', () => {
        for (const u of ['https://cdn.example.org/a.js', 'wss://live.example.org/s', 'data:text/css,x', 'blob:https://club.org/1']) expect(requestDecision(u, 'script', no), u).toBe('allow');
        for (const u of ['http://cdn.example.org/a.js', 'ws://live.example.org/', 'https://127.0.0.1/', 'https://[::1]/', 'https://localhost/', 'https://printer.local/', 'https://intranet/', 'https://cdn.example.org:8443/', 'https://a:b@cdn.example.org/', 'file:///etc/passwd', 'chrome://gpu', 'clapp://x/', 'ftp://example.org/', 'https://10.0.0.1./', 'nonsense']) expect(requestDecision(u, 'xhr', yes), u).toBe('refuse');
    });
});

describe('which keys reach the page', () => {
    const k = (key: string, m: Partial<{ control: boolean; meta: boolean; alt: boolean; shift: boolean }> = {}) => ({ key, control: false, meta: false, alt: false, shift: false, ...m });
    it('view: none', () => { for (const x of ['a', 'Tab', 'Enter', 'ArrowDown', ' ', 'Escape', 'F5']) expect(keyAllowed('view', k(x)), x).toBe(false); });
    it('scroll: only the keys that scroll', () => {
        for (const x of ['ArrowDown', 'PageUp', 'Home', ' ']) expect(keyAllowed('scroll', k(x)), x).toBe(true);
        for (const x of ['a', 'Tab', 'Enter', 'Escape', 'F5', 'Delete']) expect(keyAllowed('scroll', k(x)), x).toBe(false);
        expect(keyAllowed('scroll', k('ArrowLeft', { alt: true }))).toBe(false); // back
        expect(keyAllowed('scroll', k(' ', { control: true }))).toBe(false);
    });
    it('full: typing and copying, not pasting, printing, reloading or function keys', () => {
        for (const x of [k('a'), k('Enter'), k('Tab'), k('c', { control: true }), k('a', { meta: true }), k('@', { control: true, alt: true })]) expect(keyAllowed('full', x), JSON.stringify(x)).toBe(true);
        for (const x of [k('v', { control: true }), k('V', { control: true, shift: true }), k('v', { meta: true }), k('Insert', { shift: true }), k('p', { control: true }), k('r', { control: true }), k('F5'), k('F12'), k('BrowserBack'), k('PrintScreen'), k('s', { meta: true }), k('i', { control: true, shift: true })]) expect(keyAllowed('full', x), JSON.stringify(x)).toBe(false);
    });
    it('the browser name does not name us', () => {
        for (const p of ['win32', 'darwin', 'linux'] as const) for (const l of ['desktop', 'mobile'] as const) expect(webUserAgent(p, '142.0.7444.12', l)).not.toMatch(/electron|cipherline|wv|7444/i);
    });
});

describe('what the window may ask for', () => {
    const ok = { slot: 's-1', url: 'https://club.org/', sites: [{ host: 'club.org', subdomains: false }], links: 'site', input: 'scroll', sound: false, zoom: 1, layout: 'desktop', dark: false };
    it('accepts a plain opening and drops what it does not know', () => expect(openArg({ ...ok, preload: 'x', partition: 'persist:main' })).toEqual(ok));
    it.each([
        ['http', { url: 'http://club.org/' }], ['user info', { url: 'https://a@club.org/' }], ['address', { url: 'https://127.0.0.1/' }], ['file', { url: 'file:///x' }], ['no url', { url: undefined }], ['slot', { slot: '../x' }], ['links', { links: 'any' }], ['input', { input: 'all' }],
        ['zoom', { zoom: 99 }], ['zoom NaN', { zoom: Number.NaN }], ['sound', { sound: 1 }], ['site wildcard', { sites: [{ host: '*.org', subdomains: true }] }], ['site address', { sites: [{ host: '10.0.0.1', subdomains: false }] }], ['site flag', { sites: [{ host: 'club.org' }] }], ['too many sites', { sites: Array.from({ length: 500 }, (_, i) => ({ host: `a${i}.org`, subdomains: false })) }], ['within', { within: 'admin' }], ['start', { start: -1 }],
    ])('refuses: %s', (_n, p) => expect(() => openArg({ ...ok, ...p })).toThrow());
    it('rectangles are numbers in range', () => {
        expect(rectArg(null)).toBeNull(); expect(rectArg({ x: 1, y: 2, width: 3, height: 4, radius: 12 })).toEqual({ x: 1, y: 2, width: 3, height: 4, radius: 12 });
        for (const r of [{ x: '1', y: 0, width: 1, height: 1 }, { x: Infinity, y: 0, width: 1, height: 1 }, { x: 0, y: 0, width: -1, height: 1 }, undefined]) expect(() => rectArg(r)).toThrow();
        expect(() => sitesArg('club.org')).toThrow();
    });
});
