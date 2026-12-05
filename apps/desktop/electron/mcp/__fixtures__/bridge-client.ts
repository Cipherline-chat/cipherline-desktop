/**
 * A test double for the relay's side of the bridge protocol: connects to the endpoint, answers the handshake with a given
 * key and speaks `rpc` frames. Used by the listener, service and integration tests. Never shipped (see tsconfig.electron.json).
 */
import * as net from 'net';
import { FrameDecoder, MAX_FRAME_BYTES, encodeFrame, parseMessage, newNonce, clientMac, serverMac, macEquals, type BridgeMessage } from '../bridge-protocol';

export class TestBridgeClient {
    readonly messages: BridgeMessage[] = [];
    readonly raw: Array<Record<string, unknown>> = [];
    private readonly dec = new FrameDecoder(MAX_FRAME_BYTES);
    private waiters: Array<() => void> = [];
    ended = false;
    code: string | null = null;
    serverVerified = false;
    readonly closed: Promise<void>;
    private constructor(readonly sock: net.Socket) {
        sock.on('data', (c: Buffer) => {
            try { for (const f of this.dec.push(c)) { this.raw.push(f); try { this.messages.push(parseMessage(f)); } catch { /* keep raw */ } } } catch { /* ignore */ }
            this.wake();
        });
        this.closed = new Promise((r) => sock.once('close', () => { this.ended = true; this.wake(); r(); }));
        sock.on('error', () => undefined);
    }
    static connect(path: string): Promise<TestBridgeClient> {
        return new Promise((resolve, reject) => {
            const s = net.createConnection({ path });
            s.once('connect', () => resolve(new TestBridgeClient(s)));
            s.once('error', reject);
        });
    }
    private wake() { const w = this.waiters; this.waiters = []; w.forEach((f) => f()); }
    sendRaw(buf: Buffer) { this.sock.write(buf); }
    send(msg: BridgeMessage) { this.sock.write(encodeFrame(msg)); }
    async next<T extends BridgeMessage['t']>(t: T, timeoutMs = 3000): Promise<Extract<BridgeMessage, { t: T }>> {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            const i = this.messages.findIndex((m) => m.t === t);
            if (i >= 0) return this.messages.splice(i, 1)[0] as Extract<BridgeMessage, { t: T }>;
            if (this.ended) throw new Error(`connection closed while waiting for ${t}`);
            if (Date.now() > deadline) throw new Error(`timed out waiting for ${t}`);
            await new Promise<void>((r) => { this.waiters.push(r); setTimeout(r, 50); });
        }
    }
    /** Full handshake with `key`. Resolves once `ok` is verified (or throws). */
    async handshake(key: Buffer, client = { name: 'Test Assistant', version: '1.0.0' }): Promise<string> {
        const hello = await this.next('hello');
        const nonceC = newNonce();
        this.send({ t: 'auth', proto: 1, nonce_c: nonceC, mac_c: clientMac(key, hello.nonce_s, nonceC), client });
        const ok = await this.next('ok');
        if (!macEquals(ok.mac_s, serverMac(key, hello.nonce_s, nonceC))) throw new Error('server MAC did not verify');
        this.serverVerified = true;
        this.code = ok.code;
        return ok.code;
    }
    rpc(msg: Record<string, unknown>) { this.send({ t: 'rpc', msg }); }
    /** Wait for the JSON-RPC response with this id. */
    async response(id: number | string, timeoutMs = 5000): Promise<Record<string, unknown>> {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            const i = this.messages.findIndex((m) => m.t === 'rpc' && (m.msg as { id?: unknown }).id === id);
            if (i >= 0) return (this.messages.splice(i, 1)[0] as Extract<BridgeMessage, { t: 'rpc' }>).msg;
            if (this.ended) throw new Error('connection closed while waiting for a response');
            if (Date.now() > deadline) throw new Error(`timed out waiting for response ${String(id)}`);
            await new Promise<void>((r) => { this.waiters.push(r); setTimeout(r, 50); });
        }
    }
    destroy() { this.sock.destroy(); }
}
