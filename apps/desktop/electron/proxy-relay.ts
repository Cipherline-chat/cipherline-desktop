/**
 * SOCKS5 client + loopback relay + https agent, for the optional proxy (proxy-settings.ts).
 *
 * Why a relay: Chromium cannot authenticate to a SOCKS5 proxy. When the proxy needs a login, main runs this tiny
 * loopback SOCKS5 server (no auth, CONNECT only, 127.0.0.1) and points Chromium at it; each connection is passed on
 * to the real proxy with the user's login. UDP ASSOCIATE and BIND are refused, so UDP never leaves directly.
 * Host names are forwarded as names (the proxy resolves them: no local DNS lookup for proxied hosts).
 *
 * The https agent does the same for Node requests in main (uploads, link embeds, Drive): `https.globalAgent` is
 * replaced while the proxy is on, so no main-process request can go out directly.
 *
 * No `electron` import. Tests: proxy-relay.test.ts.
 */
import * as net from 'net';
import * as tls from 'tls';
import * as https from 'https';

export interface Upstream { host: string; port: number; username?: string; password?: string }

const REPLY_TEXT: Record<number, string> = {
    1: 'general failure', 2: 'not allowed by the proxy', 3: 'network unreachable', 4: 'host unreachable',
    5: 'connection refused', 6: 'TTL expired', 7: 'command not supported', 8: 'address type not supported',
};

/** Reads exactly n bytes from a socket (data is consumed only through this helper during a handshake). */
function reader(sock: net.Socket) {
    let buf = Buffer.alloc(0);
    let waiter: (() => void) | null = null;
    let err: Error | null = null;
    sock.on('data', (d) => { buf = Buffer.concat([buf, d]); waiter?.(); });
    const fail = (e: Error) => { err = err ?? e; waiter?.(); };
    sock.on('error', fail);
    sock.on('close', () => fail(new Error('connection closed')));
    return {
        async take(n: number): Promise<Buffer> {
            while (buf.length < n) {
                if (err) throw err;
                await new Promise<void>((r) => { waiter = r; });
                waiter = null;
            }
            const out = buf.subarray(0, n);
            buf = buf.subarray(n);
            return out;
        },
        /** Bytes read past the handshake. */
        rest(): Buffer { const r = buf; buf = Buffer.alloc(0); return r; },
        stop() { sock.removeAllListeners('data'); },
    };
}

function addressBytes(host: string): Buffer {
    const v = net.isIP(host);
    if (v === 4) return Buffer.concat([Buffer.from([1]), Buffer.from(host.split('.').map(Number))]);
    if (v === 6) {
        // Expand :: and parse to 16 bytes.
        const [head, tail = ''] = host.split('::');
        const h = head ? head.split(':') : [];
        const t = tail ? tail.split(':') : [];
        const groups = host.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
        const b = Buffer.alloc(16);
        groups.forEach((g, i) => b.writeUInt16BE(parseInt(g || '0', 16), i * 2));
        return Buffer.concat([Buffer.from([4]), b]);
    }
    const name = Buffer.from(host, 'utf8');
    if (name.length === 0 || name.length > 255) throw new Error('bad host name');
    return Buffer.concat([Buffer.from([3, name.length]), name]);
}

/** Opens a TCP connection to destHost:destPort THROUGH the SOCKS5 proxy. Resolves with the ready socket. */
export async function socks5Connect(up: Upstream, destHost: string, destPort: number, timeoutMs = 15000): Promise<net.Socket> {
    const sock = net.connect({ host: up.host, port: up.port });
    sock.setNoDelay(true);
    const timer = setTimeout(() => sock.destroy(new Error('proxy timed out')), timeoutMs);
    const r = reader(sock);
    try {
        await new Promise<void>((ok, bad) => { sock.once('connect', ok); sock.once('error', bad); });
        const useAuth = !!up.username;
        sock.write(Buffer.from(useAuth ? [5, 2, 0, 2] : [5, 1, 0]));
        const [ver, method] = await r.take(2);
        if (ver !== 5) throw new Error('not a SOCKS5 proxy');
        if (method === 2) {
            if (!useAuth) throw new Error('proxy needs a login');
            const u = Buffer.from(up.username!, 'utf8'), p = Buffer.from(up.password ?? '', 'utf8');
            if (u.length > 255 || p.length > 255) throw new Error('login too long');
            sock.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
            const [, status] = await r.take(2);
            if (status !== 0) throw new Error('proxy login refused');
        } else if (method !== 0) {
            throw new Error('proxy accepts no method we offer');
        }
        const port = Buffer.alloc(2); port.writeUInt16BE(destPort);
        sock.write(Buffer.concat([Buffer.from([5, 1, 0]), addressBytes(destHost), port]));
        const head = await r.take(4);
        if (head[0] !== 5) throw new Error('bad proxy reply');
        if (head[1] !== 0) throw new Error(`proxy: ${REPLY_TEXT[head[1]] ?? 'failed'}`);
        const atyp = head[3];
        await r.take(atyp === 1 ? 6 : atyp === 4 ? 18 : (await r.take(1))[0] + 2);
        r.stop();
        const extra = r.rest();
        if (extra.length) sock.unshift(extra);
        clearTimeout(timer);
        return sock;
    } catch (e) {
        clearTimeout(timer);
        sock.destroy();
        throw e instanceof Error ? e : new Error(String(e));
    }
}

/** Loopback SOCKS5 server that forwards CONNECT through `up`. Listens on 127.0.0.1 only, on a random port. */
export async function startSocksRelay(up: Upstream): Promise<{ port: number; close: () => void }> {
    const open = new Set<net.Socket>();
    const server = net.createServer((client) => {
        open.add(client);
        client.on('close', () => open.delete(client));
        client.on('error', () => client.destroy());
        void (async () => {
            const r = reader(client);
            try {
                const [ver, n] = await r.take(2);
                if (ver !== 5) throw new Error('not SOCKS5');
                const methods = await r.take(n);
                if (!methods.includes(0)) { client.end(Buffer.from([5, 0xff])); return; }
                client.write(Buffer.from([5, 0]));
                const [v2, cmd, , atyp] = await r.take(4);
                const refuse = (code: number) => client.end(Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]));
                if (v2 !== 5) throw new Error('bad request');
                let host: string;
                if (atyp === 1) host = [...(await r.take(4))].join('.');
                else if (atyp === 4) { const b = await r.take(16); host = Array.from({ length: 8 }, (_, i) => b.readUInt16BE(i * 2).toString(16)).join(':'); }
                else if (atyp === 3) { const l = (await r.take(1))[0]; host = (await r.take(l)).toString('utf8'); }
                else { refuse(8); return; }
                const port = (await r.take(2)).readUInt16BE(0);
                if (cmd !== 1) { refuse(7); return; } // CONNECT only: no UDP ASSOCIATE, no BIND
                r.stop();
                const early = r.rest();
                let remote: net.Socket;
                try { remote = await socks5Connect(up, host, port); } catch { refuse(1); return; }
                open.add(remote);
                remote.on('close', () => { open.delete(remote); client.destroy(); });
                remote.on('error', () => remote.destroy());
                client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
                if (early.length) remote.write(early);
                client.pipe(remote);
                remote.pipe(client);
                client.on('close', () => remote.destroy());
            } catch { client.destroy(); }
        })();
    });
    await new Promise<void>((ok, bad) => { server.once('error', bad); server.listen(0, '127.0.0.1', ok); });
    return { port: (server.address() as net.AddressInfo).port, close: () => { server.close(); for (const s of open) s.destroy(); } };
}

/**
 * An https.Agent whose connections go through the proxy. If the request carries a pinned `lookup` (SSRF guard), the
 * checked address is what is sent to the proxy; otherwise the host NAME is (remote DNS).
 */
export class SocksHttpsAgent extends https.Agent {
    constructor(private readonly upstream: Upstream) { super({ keepAlive: true }); }
    // @ts-expect-error: Node's Agent.createConnection is untyped for the async callback form.
    createConnection(options: https.RequestOptions & { servername?: string }, cb: (err: Error | null, s?: net.Socket) => void): void {
        const host = String(options.hostname ?? options.host ?? '');
        const port = Number(options.port) || 443;
        const resolve = (): Promise<string> => new Promise((ok, bad) => {
            const lookup = options.lookup as ((h: string, o: object, c: (e: Error | null, a: string | Array<{ address: string }>, f?: number) => void) => void) | undefined;
            if (!lookup || net.isIP(host)) return ok(host);
            lookup(host, { all: false }, (e, a) => (e ? bad(e) : ok(Array.isArray(a) ? a[0].address : a)));
        });
        resolve()
            .then((dest) => socks5Connect(this.upstream, dest, port))
            .then((raw) => {
                const secure = tls.connect({ socket: raw, servername: options.servername || (net.isIP(host) ? undefined : host), ALPNProtocols: ['http/1.1'] });
                secure.once('secureConnect', () => cb(null, secure));
                secure.once('error', (e) => cb(e));
            })
            .catch((e) => cb(e instanceof Error ? e : new Error(String(e))));
    }
}
