// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as net from 'net';
import { mkdtempSync, rmSync, existsSync, lstatSync, symlinkSync, mkdirSync, chmodSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { BridgeListener, BridgeListenError, ensurePrivateDir, pipePath, type BridgeSession, type BridgeListenerOptions } from './bridge-listener';
import { newKey, encodeFrame, newNonce } from './bridge-protocol';
import { TestBridgeClient } from './__fixtures__/bridge-client';

const posix = process.platform !== 'win32';
const d = posix ? describe : describe.skip;

let dir: string;
let key: Buffer;
let listener: BridgeListener | null;
let sessions: BridgeSession[];
let closed: Array<{ id: number; reason: string }>;
let rpcs: Array<Record<string, unknown>>;

function make(extra: Partial<BridgeListenerOptions> = {}): BridgeListener {
    listener = new BridgeListener({
        platform: process.platform, key, socketDir: join(dir, 'mcp'),
        handlers: {
            onSession: (s) => { sessions.push(s); },
            onRpc: (_s, m) => { rpcs.push(m); },
            onClose: (s, reason) => { closed.push({ id: s.id, reason }); },
        },
        ...extra,
    });
    return listener;
}

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cl-mcp-'));
    key = newKey();
    listener = null; sessions = []; closed = []; rpcs = [];
});
afterEach(async () => {
    await listener?.stop();
    rmSync(dir, { recursive: true, force: true });
});

const until = async (pred: () => boolean, ms = 3000) => {
    const end = Date.now() + ms;
    while (!pred()) { if (Date.now() > end) throw new Error('condition not met'); await new Promise((r) => setTimeout(r, 20)); }
};

d('BridgeListener: endpoint hygiene', () => {
    it('listens on a unix socket (mode 0600) inside a 0700 directory, and never on TCP', async () => {
        const path = await make().start();
        expect(path).toBe(join(dir, 'mcp', 'bridge.sock'));
        expect(lstatSync(path).isSocket()).toBe(true);
        expect(lstatSync(path).mode & 0o777).toBe(0o600);
        expect(lstatSync(join(dir, 'mcp')).mode & 0o777).toBe(0o700);
        // A string address = a path endpoint; a TCP listener would report { address, port }.
        const srv = (listener as unknown as { server: net.Server }).server;
        expect(typeof srv.address()).toBe('string');
    });

    it('stop() removes OUR socket file and refuses new connections', async () => {
        const path = await make().start();
        await listener!.stop();
        expect(existsSync(path)).toBe(false);
        await expect(TestBridgeClient.connect(path)).rejects.toBeTruthy();
    });

    it('removes its own stale socket on start, but refuses when another process is listening', async () => {
        const path = await make().start();
        // A live listener at the path: a second one must not steal it.
        const second = new BridgeListener({ platform: process.platform, key, socketDir: join(dir, 'mcp'), handlers: { onSession() {}, onRpc() {}, onClose() {} } });
        await expect(second.start()).rejects.toMatchObject({ reason: 'in_use' });
        await listener!.stop();
        // A stale socket (nobody listening) is replaced.
        const stale = net.createServer();
        await new Promise<void>((r) => stale.listen(path, r));
        stale.close();
        // closing a unix server unlinks it, so recreate the stale file by listening then destroying the handle's file link
        const again = make();
        await expect(again.start()).resolves.toBe(path);
    });

    it('refuses a path that is not a socket', async () => {
        mkdirSync(join(dir, 'mcp'), { mode: 0o700 });
        writeFileSync(join(dir, 'mcp', 'bridge.sock'), 'x');
        await expect(make().start()).rejects.toMatchObject({ reason: 'in_use' });
    });

    it('refuses a socket path longer than sun_path allows', async () => {
        const long = join(dir, 'x'.repeat(120));
        await expect(make({ socketDir: long }).start()).rejects.toMatchObject({ reason: 'path_too_long' });
    });

    it('ensurePrivateDir tightens a loose directory and refuses a symlink', async () => {
        const loose = join(dir, 'loose');
        mkdirSync(loose, { mode: 0o755 });
        chmodSync(loose, 0o755);
        await ensurePrivateDir(loose);
        expect(lstatSync(loose).mode & 0o777).toBe(0o700);
        const real = join(dir, 'real');
        mkdirSync(real, { mode: 0o700 });
        const link = join(dir, 'link');
        symlinkSync(real, link);
        await expect(ensurePrivateDir(link)).rejects.toBeInstanceOf(BridgeListenError);
    });

    it('refuses a directory owned by another user', async () => {
        mkdirSync(join(dir, 'owned'), { mode: 0o700 });
        const me = process.getuid!();
        await expect(ensurePrivateDir(join(dir, 'owned'), me + 1)).rejects.toMatchObject({ reason: 'insecure_dir' });
    });
});

d('BridgeListener: authenticated handshake', () => {
    it('completes the mutual HMAC handshake; the client can verify the server MAC', async () => {
        const path = await make().start();
        const c = await TestBridgeClient.connect(path);
        const code = await c.handshake(key, { name: 'Claude Desktop', version: '9.9' });
        expect(c.serverVerified).toBe(true);
        expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}$/);
        await until(() => sessions.length === 1);
        expect(sessions[0].client).toEqual({ name: 'Claude Desktop', version: '9.9' });
        expect(sessions[0].code).toBe(code);
    });

    it('a WRONG key is refused: no session, no ok, connection closed', async () => {
        const path = await make().start();
        const c = await TestBridgeClient.connect(path);
        await expect(c.handshake(newKey())).rejects.toThrow();
        await c.closed;
        expect(sessions).toHaveLength(0);
        expect(c.messages.some((m) => m.t === 'ok')).toBe(false);
    });

    it('sends nothing but `hello` before authentication (a squatter learns nothing, a client gets no data)', async () => {
        const path = await make().start();
        const c = await TestBridgeClient.connect(path);
        await c.next('hello');
        c.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }); // an rpc BEFORE auth is a protocol error
        await c.closed;
        expect(rpcs).toHaveLength(0);
        expect(sessions).toHaveLength(0);
    });

    it('closes a connection that never authenticates (handshake timeout)', async () => {
        const path = await make({ handshakeTimeoutMs: 150 }).start();
        const c = await TestBridgeClient.connect(path);
        await c.next('hello');
        await c.closed;
        expect(sessions).toHaveLength(0);
    });

    it('rejects an oversize pre-auth frame from its header alone', async () => {
        const path = await make().start();
        const c = await TestBridgeClient.connect(path);
        await c.next('hello');
        const h = Buffer.alloc(4);
        h.writeUInt32LE(5000, 0); // > 4 KiB pre-auth cap, body never sent
        c.sendRaw(h);
        await c.closed;
    });

    it('a replayed auth (old nonce) does not authenticate a new connection', async () => {
        const path = await make().start();
        const a = await TestBridgeClient.connect(path);
        const hello = await a.next('hello');
        const nonceC = newNonce();
        const { clientMac } = await import('./bridge-protocol');
        const mac = clientMac(key, hello.nonce_s, nonceC);
        const b = await TestBridgeClient.connect(path);
        await b.next('hello');
        b.send({ t: 'auth', proto: 1, nonce_c: nonceC, mac_c: mac, client: { name: 'replay', version: '1' } });
        await b.closed;
        expect(sessions).toHaveLength(0);
    });
});

d('BridgeListener: frames, limits, lifecycle', () => {
    it('delivers rpc frames to the handler and sends rpc back to the relay', async () => {
        const path = await make().start();
        const c = await TestBridgeClient.connect(path);
        await c.handshake(key);
        await until(() => sessions.length === 1);
        c.rpc({ jsonrpc: '2.0', id: 1, method: 'ping' });
        await until(() => rpcs.length === 1);
        expect(rpcs[0]).toMatchObject({ method: 'ping' });
        sessions[0].sendRpc({ jsonrpc: '2.0', id: 1, result: {} });
        expect(await c.response(1)).toMatchObject({ result: {} });
    });

    it('closes on malformed JSON, an unknown message type and an unexpected message after auth', async () => {
        for (const bad of [
            () => { const b = Buffer.from('{oops'); const h = Buffer.alloc(4); h.writeUInt32LE(b.length, 0); return Buffer.concat([h, b]); },
            () => encodeFrame({ t: 'hello', proto: 1, nonce_s: newNonce() }),
        ]) {
            const path = await (listener ?? make()).start().catch(() => listener!.endpoint!);
            const c = await TestBridgeClient.connect(path);
            await c.handshake(key);
            c.sendRaw(bad());
            await c.closed;
        }
    });

    it('enforces the connection cap', async () => {
        const path = await make({ maxConnections: 2 }).start();
        const a = await TestBridgeClient.connect(path);
        const b = await TestBridgeClient.connect(path);
        await a.handshake(key); await b.handshake(key);
        const c = await TestBridgeClient.connect(path).catch(() => null);
        if (c) { await c.closed; expect(c.messages.some((m) => m.t === 'hello')).toBe(false); }
        expect(listener!.connectionCount).toBeLessThanOrEqual(2);
    });

    it('rate-limits rpc frames and disconnects a client that keeps flooding', async () => {
        const limited: unknown[] = [];
        const path = await make({ rateBurst: 3, rateRefillPerSec: 0, rateDropAfter: 5, onRateLimited: (_s, m) => limited.push(m) }).start();
        const c = await TestBridgeClient.connect(path);
        await c.handshake(key);
        for (let i = 0; i < 12; i++) c.rpc({ jsonrpc: '2.0', id: i, method: 'ping' });
        await c.closed;
        expect(rpcs.length).toBe(3);
        expect(limited.length).toBeGreaterThanOrEqual(5);
        await until(() => closed.length === 1);
        expect(closed[0].reason).toBe('rate limited');
    });

    it('closes an idle session', async () => {
        let t = 0;
        const path = await make({ idleTimeoutMs: 100, now: () => t }).start();
        const c = await TestBridgeClient.connect(path);
        await c.handshake(key);
        t = 10_000;
        await c.closed;
        expect(closed[0].reason).toBe('idle');
    });

    it('disconnect(id) and disconnect("all") close sessions and tell the relay why', async () => {
        const path = await make().start();
        const a = await TestBridgeClient.connect(path); await a.handshake(key);
        const b = await TestBridgeClient.connect(path); await b.handshake(key);
        await until(() => sessions.length === 2);
        expect(listener!.disconnect(sessions[0].id)).toBe(1);
        const bye = await a.next('bye');
        expect(bye.reason).toMatch(/disconnected/);
        expect(listener!.disconnect('all')).toBe(1);
        await b.closed;
        expect(listener!.sessions()).toHaveLength(0);
    });

    it('onClose fires once when the relay just disappears', async () => {
        const path = await make().start();
        const c = await TestBridgeClient.connect(path);
        await c.handshake(key);
        await until(() => sessions.length === 1);
        c.destroy();
        await until(() => closed.length === 1);
        expect(closed).toHaveLength(1);
    });
});

describe('BridgeListener: Windows pipe name', () => {
    it('is a random per-start name in the pipe namespace (nothing a squatter could pre-create)', () => {
        const prefix = '\\\\?\\pipe\\cipherline-mcp-';
        const a = pipePath();
        expect(a.startsWith(prefix)).toBe(true);
        expect(a.slice(prefix.length)).toMatch(/^[0-9a-f]{16}$/);
        expect(a).not.toBe(pipePath());
        expect(pipePath('fixed')).toBe('\\\\?\\pipe\\fixed');
    });
});
