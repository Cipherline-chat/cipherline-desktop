/**
 * The one request that goes to a server an app's maker runs (docs/plans/apps/hosting.md section 2). It carries nothing
 * about the member: no Authorization, no Cipherline headers, no cookies (Node's `https` keeps none). No redirect is
 * followed, every address of the host must be public, and the connection goes to the address that was checked.
 *
 * Node's `https`, not Electron's `net.fetch`: only this can pin the address. With the member's SOCKS proxy on,
 * `https.globalAgent` IS the proxy (main.ts) and is used, so the download never goes around it.
 * No `electron` import: tested under Vitest.
 */
import type http from 'node:http';
import https from 'node:https';
import { assertPublicHttpUrl, pinnedLookup, type ResolvedTarget } from '../net-guard';
import { MiniappHostError } from './errors';

/** One file from a maker's host, at most `maxBytes`. */
export type MakerFetch = (url: string, maxBytes: number) => Promise<Uint8Array>;

export interface MakerFetchDeps {
    guard: (url: string) => Promise<ResolvedTarget>;
    request: (url: URL, options: https.RequestOptions, onResponse: (res: http.IncomingMessage) => void) => http.ClientRequest;
    /** The whole request, and how long it may stand still. */
    totalMs: number;
    idleMs: number;
}

const DEFAULTS: MakerFetchDeps = {
    guard: assertPublicHttpUrl,
    // Without a proxy, a connection of our own: a pooled one could have been opened by a request that never passed the guard.
    request: (url, options, onResponse) => https.request(url, https.globalAgent.constructor === https.Agent ? { ...options, agent: new https.Agent({ keepAlive: false }) } : options, onResponse),
    totalMs: 120_000,
    idleMs: 30_000,
};

export function createMakerFetch(deps: Partial<MakerFetchDeps> = {}): MakerFetch {
    const d = { ...DEFAULTS, ...deps };
    return async (url, maxBytes) => {
        const failed = (why: string) => new MiniappHostError('MINIAPP_FETCH_FAILED', why);
        let target: ResolvedTarget;
        try { target = await d.guard(url); } catch { throw failed('the app’s host has no public address'); }
        return new Promise<Uint8Array>((resolve, reject) => {
            let over = false;
            const end = (e: MiniappHostError | null, b?: Uint8Array) => {
                if (over) return;
                over = true;
                clearTimeout(timer);
                if (e) { reject(e); req.destroy(); } else resolve(b!);
            };
            const req = d.request(new URL(url), { method: 'GET', lookup: pinnedLookup(target), headers: { 'Accept-Encoding': 'identity' } }, (res) => {
                // Anything but 200 ends it, a redirect included.
                if (res.statusCode !== 200) return end(failed(`status ${res.statusCode}`));
                if (Number(res.headers['content-length'] ?? 0) > maxBytes) return end(new MiniappHostError('MINIAPP_TOO_LARGE', 'file from the app’s host'));
                const chunks: Buffer[] = [];
                let total = 0;
                res.on('data', (c: Buffer) => {
                    total += c.length;
                    if (total > maxBytes) return end(new MiniappHostError('MINIAPP_TOO_LARGE', 'file from the app’s host'));
                    chunks.push(c);
                });
                res.on('end', () => (res.complete ? end(null, Buffer.concat(chunks)) : end(failed('cut off'))));
                res.on('error', () => end(failed('network')));
                res.on('aborted', () => end(failed('cut off')));
            });
            const timer = setTimeout(() => end(failed('timed out')), d.totalMs);
            req.setTimeout(d.idleMs, () => end(failed('timed out')));
            req.on('error', () => end(failed('network')));
            req.end();
        });
    };
}
