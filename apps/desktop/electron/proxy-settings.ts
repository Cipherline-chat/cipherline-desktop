/**
 * Optional SOCKS5 proxy ("Settings -> Advanced -> Network proxy"). OFF by default.
 *
 * The proxy is read BEFORE `app.ready` because it becomes Chromium command-line switches, so the non-secret
 * half lives in a small JSON file (<userData>/proxy-settings.json), the same pattern as startup-flags.ts. The
 * password is NOT in that file: it lives in SecureStore (key PROXY_PASSWORD_KEY), which needs `safeStorage`.
 * Changes apply on the NEXT launch (Chromium reads its switches once); Settings says so and offers a restart.
 *
 * Fail closed: when the proxy is on, every launch routes the renderer through it or the traffic goes nowhere.
 * Never falls back to a direct connection.
 *
 * Deliberately free of any `electron` import (proxy-settings.test.ts). Nothing here throws on a bad file.
 */
import * as fs from 'fs';

export const PROXY_SETTINGS_FILENAME = 'proxy-settings.json';
export const PROXY_PASSWORD_KEY = 'net:proxy-password';
export const PROXY_MAX_FILE_BYTES = 4 * 1024;

export interface ProxyConfig {
    enabled: boolean;
    host: string;
    port: number;
    /** Empty = no authentication. */
    username: string;
}

export const DEFAULT_PROXY: ProxyConfig = { enabled: false, host: '', port: 1080, username: '' };

// A DNS name, an IPv4 address or a bracket-free IPv6 address. No scheme, path, userinfo, spaces or quotes: this
// string ends up in a Chromium switch, so it must not be able to carry another switch.
const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|[0-9A-Fa-f:]{2,45})$/;

export function isValidProxyHost(h: unknown): h is string {
    return typeof h === 'string' && h.length > 0 && h.length <= 253 && HOST_RE.test(h) && (!h.includes(':') || h.split(':').length >= 3);
}
export function isValidProxyPort(p: unknown): p is number {
    return typeof p === 'number' && Number.isInteger(p) && p >= 1 && p <= 65535;
}
/** RFC 1929 limits user and password to 255 BYTES. No control characters. */
export function isValidProxySecret(s: unknown, allowEmpty = true): s is string {
    return typeof s === 'string' && (allowEmpty || s.length > 0) && Buffer.byteLength(s) <= 255 && ![...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
}

/** Fields of an untrusted object -> a valid config, or an Error naming the bad field. Never coerces. */
export function validateProxyConfig(v: unknown): ProxyConfig {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('proxy: expected an object');
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!['enabled', 'host', 'port', 'username', 'password'].includes(k)) throw new Error('proxy: unknown key');
    if (typeof o.enabled !== 'boolean') throw new Error('proxy: bad enabled');
    const host = typeof o.host === 'string' ? o.host.trim().replace(/^\[|\]$/g, '') : o.host;
    if (o.enabled && !isValidProxyHost(host)) throw new Error('proxy: bad host');
    if (!o.enabled && host !== '' && !isValidProxyHost(host)) throw new Error('proxy: bad host');
    if (!isValidProxyPort(o.port)) throw new Error('proxy: bad port');
    const username = o.username ?? '';
    if (!isValidProxySecret(username)) throw new Error('proxy: bad username');
    return { enabled: o.enabled, host: host as string, port: o.port, username };
}

/** What the file holds, field by field; anything off = the default (proxy OFF). */
export function parseProxyConfig(raw: unknown): ProxyConfig {
    try {
        const c = validateProxyConfig(raw);
        if (c.enabled && !c.host) return { ...DEFAULT_PROXY };
        return c;
    } catch { return { ...DEFAULT_PROXY }; }
}

export function readProxyFile(file: string): ProxyConfig {
    try {
        const st = fs.statSync(file);
        if (st.size > PROXY_MAX_FILE_BYTES) return { ...DEFAULT_PROXY };
        return parseProxyConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch { return { ...DEFAULT_PROXY }; }
}

export function writeProxyFile(file: string, c: ProxyConfig): void {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
}

/** The proxy is "on" for the launch. */
export const proxyActive = (c: ProxyConfig): boolean => c.enabled && isValidProxyHost(c.host) && isValidProxyPort(c.port);
export const proxyNeedsRelay = (c: ProxyConfig): boolean => proxyActive(c) && c.username.length > 0;

/** `socks5://host:port` for Chromium (an IPv6 literal goes in brackets). Remote DNS: Chromium never resolves a proxied host itself. */
export function proxyServerUrl(host: string, port: number): string {
    return `socks5://${host.includes(':') ? `[${host}]` : host}:${port}`;
}

/** The Chromium switches for the launch. Empty when the proxy is off. */
export function proxySwitches(c: ProxyConfig): Array<[string] | [string, string]> {
    if (!proxyActive(c)) return [];
    return [
        // Chromium cannot send SOCKS5 credentials. With a login it points at a dead local port until main has started the
        // authenticating loopback relay (proxy-relay.ts) and swapped it in with session.setProxy: closed, never direct.
        ['proxy-server', proxyNeedsRelay(c) ? 'socks5://127.0.0.1:1' : proxyServerUrl(c.host, c.port)],
        // WebRTC: no UDP outside the proxy (SOCKS5 carries TCP only here), so the real IP is never offered to a peer or a server.
        ['force-webrtc-ip-handling-policy', 'disable_non_proxied_udp'],
        ['disable-quic'],
    ];
}

/** What Settings shows about calls while the proxy is on. Kept here so Electron, Next and the tests share one wording. */
export const PROXY_CALLS_NOTE =
    'Calls and screen share are sent over TCP through the proxy only: this app never sends them over UDP outside it, so your real IP is not exposed. ' +
    'If the call server cannot be reached over TCP through your proxy, calls will not connect. They are never sent directly.';
