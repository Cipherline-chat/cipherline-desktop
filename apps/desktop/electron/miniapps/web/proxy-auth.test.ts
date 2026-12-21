import http from 'node:http';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { startSnapshotProxy, type SnapshotProxy } from '../../unfurl/snapshot-proxy';

const open: Array<{ close: () => unknown }> = [];
afterEach(async () => { for (const o of open.splice(0)) await o.close(); });

const echo = () => new Promise<number>((ok) => { const s = net.createServer((c) => { c.on('error', () => undefined); c.pipe(c); }); open.push(s); s.listen(0, '127.0.0.1', () => ok((s.address() as net.AddressInfo).port)); });
const connect = (p: SnapshotProxy, target: string, headers: Record<string, string> = {}) => new Promise<{ code: number; realm?: string; socket?: net.Socket }>((ok, no) => {
    const r = http.request({ host: '127.0.0.1', port: p.port, method: 'CONNECT', path: target, headers });
    r.on('connect', (res, socket) => { open.push({ close: () => socket.destroy() }); ok({ code: res.statusCode ?? 0, realm: res.headers['proxy-authenticate'], socket }); });
    r.on('error', no); r.end();
});
const basic = (u: string, p: string) => ({ 'Proxy-Authorization': `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}` });

describe("the web slot's proxy", () => {
    const start = async (o: Partial<Parameters<typeof startSnapshotProxy>[0]> = {}) => {
        const port = await echo(); const asked: string[] = [];
        const p = await startSnapshotProxy({ maxBytes: 1e9, auth: { user: 'u', pass: 'p' }, resolve: async (h) => { asked.push(h); return { ip: '127.0.0.1', port }; }, ...o }); open.push(p);
        return { p, asked };
    };
    it('another program on this computer gets nothing, and no name is looked up for it', async () => {
        const { p, asked } = await start();
        for (const h of [{}, basic('u', 'x'), basic('', ''), { 'Proxy-Authorization': 'Basic %%%' }, { 'Proxy-Authorization': 'Bearer p' }, basic('u', 'pp')]) { const r = await connect(p, 'club.org:443', h as Record<string, string>); expect(r.code).toBe(407); expect(r.realm).toContain('cipherline-web-slot'); }
        expect(asked).toEqual([]);
        expect((await connect(p, 'club.org:443', basic('u', 'p'))).code).toBe(200);
        expect(asked).toEqual(['club.org']);
    });
    it('has a limit on open connections, and gives them back', async () => {
        const { p } = await start({ maxTunnels: 2 });
        const a = await connect(p, 'a.org:443', basic('u', 'p')); await connect(p, 'b.org:443', basic('u', 'p'));
        expect((await connect(p, 'c.org:443', basic('u', 'p')).catch(() => ({ code: 0 }))).code).not.toBe(200);
        a.socket?.destroy(); await new Promise((r) => setTimeout(r, 100));
        expect((await connect(p, 'c.org:443', basic('u', 'p'))).code).toBe(200);
    });
    it('closes a connection nobody uses', async () => {
        const { p } = await start({ idleMs: 150 });
        const a = await connect(p, 'a.org:443', basic('u', 'p'));
        a.socket?.resume();
        await expect(new Promise((ok) => a.socket?.once('close', () => ok('closed')))).resolves.toBe('closed');
    });
    it('says why a name was refused without saying which to a log', async () => {
        const why: string[] = [];
        const { p } = await start({ resolve: async () => { throw new Error('private'); }, onRefused: (_h, w) => why.push(w) });
        expect((await connect(p, 'lan.org:443', basic('u', 'p')).catch(() => ({ code: 0 }))).code).not.toBe(200);
        expect(why).toEqual(['private']);
    });
});
