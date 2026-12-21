import { describe, expect, it } from 'vitest';
import { accountKind, isWithin, navDecision, parseTypedSite, presentedUrl, showsOthers, siteFor, strictSearchHost, validateManifest, validateParams, webHostError, type WebNav } from '../index';
import v from '../vectors/web-v1.json';

describe('web slot rules (shared vectors, contract §9.7)', () => {
    it.each(v.hosts_ok)('host %s', (h) => expect(webHostError(h)).toBeNull());
    it.each(v.hosts_bad)('not a host %j', (h) => expect(webHostError(h)).not.toBeNull());
    it.each(v.site_for)('rule for %s = %s', (h, r) => expect(siteFor(h as string, v.sites)?.host ?? null).toBe(r));
    it.each(v.account)('%s is %s', (u, k) => expect(accountKind(new URL(u as string))).toBe(k));
    it.each(v.nav.map((n) => [`${n.kind} ${n.links} ${n.url}`, n] as const))('%s', (_t, n) => {
        const d = navDecision({ ...n, sites: v.sites } as WebNav);
        expect(d).toEqual(n.ok ? { ok: true, host: n.host } : { ok: false, why: n.why });
    });
    it.each(v.strict)('strict search %s -> %s', (a, b) => expect(strictSearchHost(a)).toBe(b));
    it.each(v.shows_others)('%s shows other sites: %s', (u, yes) => {
        expect(showsOthers(new URL(u as string))).toBe(yes);
        const host = new URL(u as string).hostname;
        expect(navDecision({ url: u as string, sites: [{ host, subdomains: false }], links: 'site', start: `https://${host}/`, kind: 'link' }).ok).toBe(!yes);
    });
    it.each(v.presented)('presented $url link=$link press=$press_ms typed=$typed', ({ url, link, press_ms, typed, out }) => expect(presentedUrl(url, { link, press_ms, typed }, v.sites)).toBe(out));
    it('what an admin types', () => {
        expect(parseTypedSite(' Club.org/cal ')).toEqual({ host: 'club.org', url: 'https://club.org/cal' });
        expect(parseTypedSite('http://club.org')).toEqual({ host: 'club.org', url: 'https://club.org/' });
        expect(parseTypedSite('bücher.de')?.host).toBe('xn--bcher-kva.de');
        for (const bad of ['', 'club', 'javascript:alert(1)', 'ftp://club.org', '192.168.1.1', 'a b.org', 'https://u:p@club.org', 'https://club.org:8443']) expect(parseTypedSite(bad), bad).toBeNull();
    });
    it('path starts', () => {
        for (const ok of ['/', '/cal', '/cal/2026', '/a%20b']) expect(isWithin(ok), ok).toBe(true);
        for (const bad of ['', 'cal', '/a/../b', '/%2e%2e/b', '/a b', '/a?x=1', '/a#b']) expect(isWithin(bad), bad).toBe(false);
    });
});

describe('web.page in the manifest and the bridge', () => {
    const base = {
        manifest_version: 1, id: 'cl.kiosk', name: 'Kiosk', version: '1.0.0', description: 'x', icon: 'icon.png', age_rating: '13+', kind: 'on_device', bridge: 1,
        entry: 'index.html', platforms: ['desktop'], sessions: { shared: true }, layouts: ['center'], capabilities: ['web.page'],
        actions: [{ id: 'kiosk.manage', label: 'Change', default: 'managers' }], web: { manage_action: 'kiosk.manage' },
    };
    const errs = (o: object) => { const r = validateManifest({ ...base, ...o }); return r.ok ? [] : r.errors; };
    it('accepts ours, refuses a missing half, an unknown action and any outside app', () => {
        expect(errs({})).toEqual([]);
        expect(errs({ web: undefined }).join()).toMatch(/requires a web declaration/);
        expect(errs({ capabilities: [] }).join()).toMatch(/requires the "web.page"/);
        expect(errs({ web: { manage_action: 'nope' } }).join()).toMatch(/declared action/);
        expect(errs({ id: 'dev.somebody', name: 'Frame it' }).join()).toMatch(/Cipherline apps only/);
    });
    it('web.open takes an address and options, nothing else', () => {
        const ok = { url: 'https://club.org/', links: 'site', input: 'view' };
        expect(validateParams('web.open', ok)).toEqual([]);
        for (const bad of [{ ...ok, headers: {} }, { ...ok, input: 'all' }, { ...ok, zoom: 9 }, { ...ok, refresh_min: 0 }, { ...ok, script: 'x' }, { links: 'site', input: 'view' }]) expect(validateParams('web.open', bad)).not.toEqual([]);
    });
});
