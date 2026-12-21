import { describe, it, expect } from 'vitest';
import * as fs from 'fs'; import * as os from 'os'; import * as path from 'path';
import { validateProxyConfig, parseProxyConfig, proxySwitches, readProxyFile, writeProxyFile, DEFAULT_PROXY, proxyServerUrl } from './proxy-settings';

const ok = { enabled: true, host: 'proxy.example.com', port: 1080, username: '' };
describe('proxy settings', () => {
    it('is OFF by default and for any garbage', () => {
        expect(DEFAULT_PROXY.enabled).toBe(false);
        expect(proxySwitches(DEFAULT_PROXY)).toEqual([]);
        for (const g of [null, 5, 'x', [], { enabled: 'yes' }, { enabled: true, host: 'a b', port: 1 }]) expect(parseProxyConfig(g).enabled).toBe(false);
    });
    it('refuses hosts that could inject a switch or a scheme', () => {
        for (const h of ['a.com --proxy-bypass-list=*', 'socks5://x', 'user@host', 'a/b', '"x"', '']) expect(() => validateProxyConfig({ ...ok, host: h })).toThrow();
    });
    it('checks ports, unknown keys and secret length', () => {
        for (const p of [0, 65536, 1.5, '1080']) expect(() => validateProxyConfig({ ...ok, port: p })).toThrow();
        expect(() => validateProxyConfig({ ...ok, evil: 1 })).toThrow();
        expect(() => validateProxyConfig({ ...ok, username: 'x'.repeat(256) })).toThrow();
    });
    it('accepts IPv4, IPv6 and names; builds bracketed IPv6', () => {
        for (const h of ['10.0.0.1', 'my-proxy.lan', '2001:db8::1']) expect(validateProxyConfig({ ...ok, host: h }).host).toBe(h);
        expect(proxyServerUrl('2001:db8::1', 1080)).toBe('socks5://[2001:db8::1]:1080');
    });
    it('direct switches without a login; dead port + WebRTC TCP-only with one', () => {
        const plain = Object.fromEntries(proxySwitches(ok));
        expect(plain['proxy-server']).toBe('socks5://proxy.example.com:1080');
        expect(plain['force-webrtc-ip-handling-policy']).toBe('disable_non_proxied_udp');
        const authed = Object.fromEntries(proxySwitches({ ...ok, username: 'u' }));
        expect(authed['proxy-server']).toBe('socks5://127.0.0.1:1');
    });
    it('round-trips through the file and survives a corrupt one', () => {
        const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'px-')), 'proxy-settings.json');
        writeProxyFile(f, ok);
        expect(readProxyFile(f)).toEqual(ok);
        fs.writeFileSync(f, '{nope');
        expect(readProxyFile(f).enabled).toBe(false);
    });
});
