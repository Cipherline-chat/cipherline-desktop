import { describe, it, expect, afterEach } from 'vitest';
import * as net from 'net';
import { socks5Connect, startSocksRelay } from './proxy-relay';

const closers: Array<() => void> = [];
afterEach(() => { while (closers.length) closers.pop()!(); });

/** A fake upstream SOCKS5 proxy that records what it was asked, then echoes. */
async function fakeUpstream(opts: { user?: string; pass?: string } = {}) {
    const seen: { dest?: string; user?: string; pass?: string; atyp?: number } = {};
    const server = net.createServer((s) => {
        let stage = 0; let buf = Buffer.alloc(0);
        s.on('error', () => s.destroy());
        s.on('data', (d) => {
            if (stage === 3) { s.write(d); return; }
            buf = Buffer.concat([buf, d]);
            if (stage === 0 && buf.length >= 2 + buf[1]) {
                const wantsAuth = !!opts.user;
                s.write(Buffer.from([5, wantsAuth ? 2 : 0])); buf = buf.subarray(2 + buf[1]); stage = wantsAuth ? 1 : 2;
            }
            if (stage === 1 && buf.length >= 2 && buf.length >= 3 + buf[1] + buf[2 + buf[1]]) {
                const ul = buf[1]; seen.user = buf.subarray(2, 2 + ul).toString(); const pl = buf[2 + ul]; seen.pass = buf.subarray(3 + ul, 3 + ul + pl).toString();
                const ok = seen.user === opts.user && seen.pass === opts.pass;
                s.write(Buffer.from([1, ok ? 0 : 1])); buf = buf.subarray(3 + ul + pl); stage = ok ? 2 : 9; if (!ok) s.end();
            }
            if (stage === 2 && buf.length >= 5) {
                seen.atyp = buf[3];
                const len = buf[3] === 3 ? buf[4] + 7 : buf[3] === 1 ? 10 : 22;
                if (buf.length < len) return;
                seen.dest = buf[3] === 3 ? `${buf.subarray(5, 5 + buf[4]).toString()}:${buf.readUInt16BE(5 + buf[4])}` : 'ip';
                s.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); buf = buf.subarray(len); stage = 3;
                if (buf.length) s.write(buf);
            }
        });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    closers.push(() => server.close());
    return { port: (server.address() as net.AddressInfo).port, seen };
}

const echo = (sock: net.Socket, msg: string) => new Promise<string>((ok, bad) => { sock.once('data', (d) => ok(d.toString())); sock.once('error', bad); sock.write(msg); });

describe('socks5Connect', () => {
    it('sends the host as a NAME (remote DNS) and carries data', async () => {
        const up = await fakeUpstream();
        const s = await socks5Connect({ host: '127.0.0.1', port: up.port }, 'api.example.test', 443);
        expect(await echo(s, 'hi')).toBe('hi');
        expect(up.seen.atyp).toBe(3);
        expect(up.seen.dest).toBe('api.example.test:443');
        s.destroy();
    });
    it('authenticates with username and password', async () => {
        const up = await fakeUpstream({ user: 'u', pass: 'p4ss' });
        const s = await socks5Connect({ host: '127.0.0.1', port: up.port, username: 'u', password: 'p4ss' }, 'a.test', 80);
        expect(up.seen.user).toBe('u'); expect(up.seen.pass).toBe('p4ss');
        s.destroy();
    });
    it('rejects a wrong password', async () => {
        const up = await fakeUpstream({ user: 'u', pass: 'right' });
        await expect(socks5Connect({ host: '127.0.0.1', port: up.port, username: 'u', password: 'wrong' }, 'a.test', 80)).rejects.toThrow(/login refused/);
    });
});

describe('startSocksRelay', () => {
    it('lets an unauthenticated local client reach the host through the authenticated upstream', async () => {
        const up = await fakeUpstream({ user: 'u', pass: 'pw' });
        const relay = await startSocksRelay({ host: '127.0.0.1', port: up.port, username: 'u', password: 'pw' });
        closers.push(relay.close);
        // Plain no-auth SOCKS5 client, like Chromium.
        const s = await socks5Connect({ host: '127.0.0.1', port: relay.port }, 'media.example.test', 443);
        expect(await echo(s, 'ping')).toBe('ping');
        expect(up.seen.user).toBe('u');
        expect(up.seen.dest).toBe('media.example.test:443');
        s.destroy();
    });
    it('refuses UDP ASSOCIATE so UDP can never leave', async () => {
        const up = await fakeUpstream();
        const relay = await startSocksRelay({ host: '127.0.0.1', port: up.port });
        closers.push(relay.close);
        const s = net.connect(relay.port, '127.0.0.1');
        const reply = await new Promise<Buffer>((ok) => {
            let step = 0;
            s.on('data', (d) => { if (step++ === 0) s.write(Buffer.from([5, 3, 0, 1, 0, 0, 0, 0, 0, 0])); else ok(d); });
            s.write(Buffer.from([5, 1, 0]));
        });
        expect(reply[1]).toBe(7);
        s.destroy();
    });
    it('closes the connection when the upstream is down (never goes direct)', async () => {
        const relay = await startSocksRelay({ host: '127.0.0.1', port: 1 });
        closers.push(relay.close);
        await expect(socks5Connect({ host: '127.0.0.1', port: relay.port }, 'a.test', 80)).rejects.toThrow();
    });
});
