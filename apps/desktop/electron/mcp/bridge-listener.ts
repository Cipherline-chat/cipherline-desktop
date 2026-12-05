/**
 * The MCP bridge endpoint (docs/plans/mcp-and-templates.md 6.4.2-6.4.4, docs/plans/mod-phase5b-mcp.md).
 *
 * WHERE IT LISTENS: a per-user endpoint that only a local process can open, NEVER a TCP or loopback port (a web page can
 * reach a loopback port, and DNS rebinding makes that worse; it cannot open a named pipe or a unix socket):
 *   Windows        named pipe  \\?\pipe\cipherline-mcp-<16 random hex>   (random per "turn on": nothing to squat in advance)
 *   macOS / Linux  unix socket <dir>/bridge.sock, <dir> mode 0700 and owned by us, socket chmod 0600
 *
 * THE ENDPOINT'S OS PERMISSIONS ARE NOT TRUSTED ALONE. Node cannot set a security descriptor on a named pipe, so the
 * handshake authenticates: a per-install 32-byte key lives in a user-only file the relay reads, and both sides prove
 * knowledge of it with HMACs over fresh nonces (bridge-protocol.ts). Before `ok` the relay sends nothing but `auth`.
 * What this defends: other OS users, remote pipe clients, web pages, an endpoint squatter. What it does not: malware
 * running as the same user (it can read the key file and the app's own data; no local design defends against that).
 *
 * LIMITS (per plan 6.4.6): 4 concurrent connections, 10 s to authenticate, 30 min idle, frames <= 1 MiB (4 KiB before
 * auth), a per-connection token bucket (burst 30, refill 5/s, 30 consecutive refusals disconnect).
 *
 * LOGGING: ids and counts only. Never a tool argument, a result or a name.
 *
 * No `electron` import: unit-testable with injected paths (the rpc-ipc-server.ts pattern).
 */
import * as net from 'net';
import { promises as fsp } from 'fs';
import { join } from 'path';
import { randomBytes } from 'crypto';
import {
    BridgeProtocolError, FrameDecoder, MAX_FRAME_BYTES, MAX_PREAUTH_FRAME_BYTES, encodeFrame, parseMessage, newNonce,
    clientMac, serverMac, macEquals, matchCode, type BridgeMessage,
} from './bridge-protocol';

export const MAX_CONNECTIONS = 4;
export const HANDSHAKE_TIMEOUT_MS = 10_000;
export const IDLE_TIMEOUT_MS = 30 * 60_000;
export const RATE_BURST = 30;
export const RATE_REFILL_PER_SEC = 5;
export const RATE_DROP_AFTER = 30;
/** sun_path is 104 bytes on macOS and 108 on Linux; stay under the smaller one with room for the NUL. */
export const MAX_UNIX_PATH = 100;
const WRITE_BACKLOG_LIMIT = 4 * 1024 * 1024;

export interface BridgeClientInfo { name: string; version: string }

export interface BridgeSession {
    readonly id: number;
    readonly client: BridgeClientInfo;
    /** The 4-character match code the user compares with what the assistant says. */
    readonly code: string;
    readonly connectedAt: number;
    /** Send one JSON-RPC object to the relay. False when the connection is gone or backed up. */
    sendRpc(msg: Record<string, unknown>): boolean;
    close(reason: string): void;
}

export interface BridgeHandlers {
    /** The handshake completed: the peer knows the key. Authenticated, NOT yet approved by the user. */
    onSession(s: BridgeSession): void;
    /** One JSON-RPC object from an authenticated session, after the rate limit. */
    onRpc(s: BridgeSession, msg: Record<string, unknown>): void;
    onClose(s: BridgeSession, reason: string): void;
}

export interface BridgeListenerOptions {
    platform: NodeJS.Platform;
    /** The 32-byte bridge key (see bridge-keyfile.ts). */
    key: Buffer;
    handlers: BridgeHandlers;
    /** Unix only: the 0700 directory the socket lives in. */
    socketDir?: string;
    /** Windows only: the pipe name (without the \\?\pipe\ prefix). Default: cipherline-mcp-<16 random hex>. */
    pipeName?: string;
    log?: (line: string) => void;
    now?: () => number;
    maxConnections?: number;
    handshakeTimeoutMs?: number;
    idleTimeoutMs?: number;
    rateBurst?: number;
    rateRefillPerSec?: number;
    rateDropAfter?: number;
    /** Called when a request is refused by the rate limit; the default replies with a JSON-RPC error. */
    onRateLimited?: (s: BridgeSession, msg: Record<string, unknown>) => void;
}

interface Conn {
    id: number;
    socket: net.Socket;
    decoder: FrameDecoder;
    nonceS: string;
    session: BridgeSession | null;
    tokens: number;
    refilledAt: number;
    overBudget: number;
    lastFrameAt: number;
    handshakeTimer: ReturnType<typeof setTimeout> | null;
    closed: boolean;
}

/** The Windows pipe endpoint: a random per-start name, so there is nothing to pre-create or squat. */
export function pipePath(name?: string): string {
    return `\\\\?\\pipe\\${name ?? `cipherline-mcp-${randomBytes(8).toString('hex')}`}`;
}

export class BridgeListenError extends Error {
    constructor(readonly reason: 'insecure_dir' | 'path_too_long' | 'in_use' | 'listen_failed', message: string) {
        super(message);
        this.name = 'BridgeListenError';
    }
}

/** Create `dir` (0700), and refuse one that is a symlink, someone else's, or group/world accessible and cannot be fixed. */
export async function ensurePrivateDir(dir: string, uid: number | null = typeof process.getuid === 'function' ? process.getuid() : null): Promise<void> {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const st = await fsp.lstat(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new BridgeListenError('insecure_dir', 'the bridge directory is not a plain directory');
    if (uid !== null && st.uid !== uid) throw new BridgeListenError('insecure_dir', 'the bridge directory is owned by another user');
    if ((st.mode & 0o077) !== 0) {
        try { await fsp.chmod(dir, 0o700); } catch { /* checked below */ }
        const again = await fsp.lstat(dir);
        if ((again.mode & 0o077) !== 0) throw new BridgeListenError('insecure_dir', 'the bridge directory is accessible to other users');
    }
}

export class BridgeListener {
    private readonly o: Required<Omit<BridgeListenerOptions, 'socketDir' | 'pipeName' | 'log' | 'onRateLimited'>>
        & Pick<BridgeListenerOptions, 'socketDir' | 'pipeName' | 'log' | 'onRateLimited'>;
    private server: net.Server | null = null;
    private _endpoint: string | null = null;
    private ownIdentity: { dev: number; ino: number } | null = null;
    private readonly conns = new Map<number, Conn>();
    private nextId = 1;
    private idleTimer: ReturnType<typeof setInterval> | null = null;

    constructor(opts: BridgeListenerOptions) {
        this.o = {
            now: () => Date.now(),
            maxConnections: MAX_CONNECTIONS,
            handshakeTimeoutMs: HANDSHAKE_TIMEOUT_MS,
            idleTimeoutMs: IDLE_TIMEOUT_MS,
            rateBurst: RATE_BURST,
            rateRefillPerSec: RATE_REFILL_PER_SEC,
            rateDropAfter: RATE_DROP_AFTER,
            ...opts,
        };
    }

    get endpoint(): string | null { return this._endpoint; }
    get listening(): boolean { return this.server !== null; }
    get connectionCount(): number { return this.conns.size; }
    sessions(): BridgeSession[] { return [...this.conns.values()].flatMap((c) => (c.session ? [c.session] : [])); }

    async start(): Promise<string> {
        if (this.server) return this._endpoint!;
        let path: string;
        if (this.o.platform === 'win32') {
            path = pipePath(this.o.pipeName);
        } else {
            if (!this.o.socketDir) throw new BridgeListenError('listen_failed', 'socketDir is required off Windows');
            path = join(this.o.socketDir, 'bridge.sock');
            if (Buffer.byteLength(path) > MAX_UNIX_PATH) throw new BridgeListenError('path_too_long', 'the socket path is too long for sun_path');
            await ensurePrivateDir(this.o.socketDir);
            await this.removeStaleSocket(path);
        }
        await new Promise<void>((resolve, reject) => {
            const server = net.createServer({ pauseOnConnect: false }, (s) => this.accept(s));
            server.maxConnections = this.o.maxConnections;
            const onError = (e: NodeJS.ErrnoException) => {
                server.close();
                reject(new BridgeListenError(e.code === 'EADDRINUSE' ? 'in_use' : 'listen_failed', `listen failed: ${e.code ?? 'error'}`));
            };
            server.once('error', onError);
            server.listen({ path, readableAll: false, writableAll: false }, () => {
                server.off('error', onError);
                server.on('error', (e) => this.log(`server error: ${(e as Error).message}`));
                this.server = server;
                this._endpoint = path;
                resolve();
            });
        });
        if (this.o.platform !== 'win32') {
            try {
                await fsp.chmod(path, 0o600);
                const st = await fsp.lstat(path);
                this.ownIdentity = { dev: st.dev, ino: st.ino };
            } catch (e) {
                await this.stop();
                throw new BridgeListenError('listen_failed', `could not secure the socket: ${(e as Error).message}`);
            }
        }
        this.idleTimer = setInterval(() => this.sweep(), Math.min(5_000, this.o.idleTimeoutMs, this.o.handshakeTimeoutMs));
        this.idleTimer.unref?.();
        this.log('listening');
        return path;
    }

    async stop(): Promise<void> {
        if (this.idleTimer) clearInterval(this.idleTimer);
        this.idleTimer = null;
        const server = this.server;
        const path = this._endpoint;
        const own = this.ownIdentity;
        this.server = null;
        this._endpoint = null;
        this.ownIdentity = null;
        for (const c of [...this.conns.values()]) this.closeConn(c, 'bridge stopped', true);
        if (server) await new Promise<void>((r) => server.close(() => r()));
        if (path && own && this.o.platform !== 'win32') {
            try {
                const st = await fsp.lstat(path);
                if (st.dev === own.dev && st.ino === own.ino) await fsp.unlink(path);
            } catch { /* already gone */ }
        }
    }

    /** Disconnect one session (by id) or all of them. Returns how many were closed. */
    disconnect(id: number | 'all', reason = 'disconnected by the user'): number {
        let n = 0;
        for (const c of [...this.conns.values()]) {
            if (!c.session) continue;
            if (id === 'all' || c.session.id === id) { this.closeConn(c, reason, true); n++; }
        }
        return n;
    }

    // ── internals ───────────────────────────────────────────────────────────────

    /** Our own dir is 0700, so a stale socket in it is ours: remove it unless something is live there. */
    private async removeStaleSocket(path: string): Promise<void> {
        let st;
        try { st = await fsp.lstat(path); } catch { return; }
        if (!st.isSocket()) throw new BridgeListenError('in_use', 'something that is not a socket is in the way');
        const live = await new Promise<boolean>((resolve) => {
            const s = net.createConnection({ path });
            const t = setTimeout(() => { s.destroy(); resolve(false); }, 500);
            s.once('connect', () => { clearTimeout(t); s.destroy(); resolve(true); });
            s.once('error', () => { clearTimeout(t); resolve(false); });
        });
        if (live) throw new BridgeListenError('in_use', 'another process is already listening there');
        await fsp.unlink(path);
    }

    private accept(socket: net.Socket): void {
        if (!this.server || this.conns.size >= this.o.maxConnections) { socket.destroy(); return; }
        const now = this.o.now();
        const c: Conn = {
            id: this.nextId++, socket, decoder: new FrameDecoder(MAX_PREAUTH_FRAME_BYTES), nonceS: newNonce(), session: null,
            tokens: this.o.rateBurst, refilledAt: now, overBudget: 0, lastFrameAt: now, handshakeTimer: null, closed: false,
        };
        this.conns.set(c.id, c);
        c.handshakeTimer = setTimeout(() => { if (!c.session) this.closeConn(c, 'handshake timeout', false); }, this.o.handshakeTimeoutMs);
        c.handshakeTimer.unref?.();
        socket.on('data', (chunk: Buffer) => this.onData(c, chunk));
        socket.on('error', () => this.dropConn(c, 'socket error'));
        socket.on('close', () => this.dropConn(c, 'socket closed'));
        this.writeRaw(c, { t: 'hello', proto: 1, nonce_s: c.nonceS });
    }

    private onData(c: Conn, chunk: Buffer): void {
        if (c.closed) return;
        let frames: Array<Record<string, unknown>>;
        try { frames = c.decoder.push(chunk); } catch (e) {
            this.closeConn(c, e instanceof BridgeProtocolError ? `protocol error: ${e.reason}` : 'protocol error', false);
            return;
        }
        for (const raw of frames) {
            if (c.closed) return;
            let msg: BridgeMessage;
            try { msg = parseMessage(raw); } catch (e) {
                this.closeConn(c, e instanceof BridgeProtocolError ? `protocol error: ${e.reason}` : 'protocol error', false);
                return;
            }
            c.lastFrameAt = this.o.now();
            if (!c.session) { this.onHandshake(c, msg); continue; }
            if (msg.t === 'bye') { this.dropConn(c, 'relay said bye'); c.socket.destroy(); return; }
            if (msg.t !== 'rpc') { this.closeConn(c, 'protocol error: unexpected message', false); return; }
            if (!this.takeToken(c)) {
                c.overBudget++;
                try { this.o.onRateLimited?.(c.session, msg.msg); } catch { /* ignore */ }
                if (c.overBudget >= this.o.rateDropAfter) { this.closeConn(c, 'rate limited', false); return; }
                continue;
            }
            c.overBudget = 0;
            try { this.o.handlers.onRpc(c.session, msg.msg); } catch (e) { this.log(`onRpc threw: ${(e as Error).message}`); }
        }
    }

    private onHandshake(c: Conn, msg: BridgeMessage): void {
        if (msg.t !== 'auth') { this.closeConn(c, 'handshake: expected auth', false); return; }
        const expected = clientMac(this.o.key, c.nonceS, msg.nonce_c);
        if (!macEquals(expected, msg.mac_c)) {
            // Say nothing about why. The relay of a different install (or a squatter) learns nothing.
            this.log(`connection ${c.id}: authentication failed`);
            this.closeConn(c, 'authentication failed', false);
            return;
        }
        if (c.handshakeTimer) { clearTimeout(c.handshakeTimer); c.handshakeTimer = null; }
        const code = matchCode(c.nonceS, msg.nonce_c);
        const conn = c;
        const session: BridgeSession = {
            id: c.id, client: msg.client, code, connectedAt: this.o.now(),
            sendRpc: (m) => this.writeRaw(conn, { t: 'rpc', msg: m }),
            close: (reason) => this.closeConn(conn, reason, true),
        };
        // Reply FIRST (the relay is silent until it verifies mac_s), then the post-auth frame limit applies.
        this.writeRaw(c, { t: 'ok', mac_s: serverMac(this.o.key, c.nonceS, msg.nonce_c), code });
        c.decoder.setLimit(MAX_FRAME_BYTES);
        c.session = session;
        this.log(`connection ${c.id}: authenticated`);
        try { this.o.handlers.onSession(session); } catch (e) { this.log(`onSession threw: ${(e as Error).message}`); }
    }

    private takeToken(c: Conn): boolean {
        const now = this.o.now();
        const add = ((now - c.refilledAt) / 1000) * this.o.rateRefillPerSec;
        if (add > 0) { c.tokens = Math.min(this.o.rateBurst, c.tokens + add); c.refilledAt = now; }
        if (c.tokens < 1) return false;
        c.tokens -= 1;
        return true;
    }

    private writeRaw(c: Conn, msg: BridgeMessage): boolean {
        if (c.closed || c.socket.destroyed) return false;
        if (c.socket.writableLength > WRITE_BACKLOG_LIMIT) { this.dropConn(c, 'peer not reading'); c.socket.destroy(); return false; }
        try { return c.socket.write(encodeFrame(msg)) || true; } catch { this.dropConn(c, 'encode failed'); return false; }
    }

    private closeConn(c: Conn, reason: string, notify: boolean): void {
        if (c.closed) return;
        if (notify && !c.socket.destroyed) { try { c.socket.end(encodeFrame({ t: 'bye', reason })); } catch { /* ignore */ } }
        this.dropConn(c, reason);
        const s = c.socket;
        setTimeout(() => s.destroy(), notify ? 200 : 0).unref?.();
    }

    private dropConn(c: Conn, reason: string): void {
        if (c.closed) return;
        c.closed = true;
        if (c.handshakeTimer) clearTimeout(c.handshakeTimer);
        this.conns.delete(c.id);
        if (c.session) { try { this.o.handlers.onClose(c.session, reason); } catch { /* ignore */ } }
    }

    private sweep(): void {
        const now = this.o.now();
        for (const c of [...this.conns.values()]) {
            if (c.session && now - c.lastFrameAt > this.o.idleTimeoutMs) this.closeConn(c, 'idle', true);
        }
    }

    private log(line: string): void { this.o.log?.(`[McpBridge] ${line}`); }
}
