/**
 * MCP bridge wire protocol (docs/plans/mcp-and-templates.md 6.4.2 / 6.4.3, docs/plans/mod-phase5b-mcp.md).
 *
 * The relay (`cipherline-mcp`, a small native binary the AI tool launches over stdio) and the desktop app talk over a
 * per-user named pipe / unix socket, never TCP. This module is the pure part: the frame codec, the strict message
 * validators and the handshake MACs. No I/O, no `electron` import (the relay's Rust twin in
 * apps/desktop-host/mcp-relay/src/protocol.rs implements the same bytes; `bridge-protocol.test.ts` pins shared vectors).
 *
 *   frame   = u32 little-endian length N, then N bytes of UTF-8 JSON whose top level is an object
 *   hello   app -> relay   { t:'hello', proto:1, nonce_s }
 *   auth    relay -> app   { t:'auth',  proto:1, nonce_c, mac_c, client:{ name, version } }
 *   ok      app -> relay   { t:'ok', mac_s, code }
 *   rpc     both ways      { t:'rpc', msg:<one JSON-RPC 2.0 object> }     (only after `ok`)
 *   bye     both ways      { t:'bye', reason }
 *
 *   mac_c = HMAC-SHA256(key, "cipherline.mcp.bridge.v1\0client\0" || nonce_s || nonce_c)
 *   mac_s = HMAC-SHA256(key, "cipherline.mcp.bridge.v1\0server\0" || nonce_c || nonce_s)
 *
 * The relay sends NOTHING but `auth` until `mac_s` verifies, so a process squatting the endpoint learns no tool
 * arguments. Hardening: the declared length is checked from the header alone (we never buffer toward an oversize frame),
 * pre-auth frames are capped far lower than post-auth ones, unknown message types are errors, not skips.
 */
import { createHmac, createHash, timingSafeEqual, randomBytes } from 'crypto';

export const BRIDGE_PROTO = 1;
/** After authentication: a blueprint at the 1.1 MB API cap must fit (plan 6.4.2). */
export const MAX_FRAME_BYTES = 1024 * 1024;
/** Before authentication nothing legitimate is bigger than a few hundred bytes. */
export const MAX_PREAUTH_FRAME_BYTES = 4 * 1024;
export const HEADER_BYTES = 4;
export const NONCE_BYTES = 32;
export const MAC_BYTES = 32;

const LABEL = 'cipherline.mcp.bridge.v1';

export class BridgeProtocolError extends Error {
    constructor(readonly reason: 'oversize' | 'bad_json' | 'bad_shape' | 'bad_type' | 'bad_field', message: string) {
        super(message);
        this.name = 'BridgeProtocolError';
    }
}

export type BridgeMessage =
    | { t: 'hello'; proto: number; nonce_s: string }
    | { t: 'auth'; proto: number; nonce_c: string; mac_c: string; client: { name: string; version: string } }
    | { t: 'ok'; mac_s: string; code: string }
    | { t: 'rpc'; msg: Record<string, unknown> }
    | { t: 'bye'; reason: string };

export function encodeFrame(msg: BridgeMessage, maxBytes = MAX_FRAME_BYTES): Buffer {
    const body = Buffer.from(JSON.stringify(msg), 'utf8');
    if (body.length > maxBytes) throw new BridgeProtocolError('oversize', `frame of ${body.length} bytes exceeds ${maxBytes}`);
    const out = Buffer.allocUnsafe(HEADER_BYTES + body.length);
    out.writeUInt32LE(body.length, 0);
    body.copy(out, HEADER_BYTES);
    return out;
}

/** Incremental decoder. `setLimit` is lowered before authentication and raised after. Holds at most one header + one body. */
export class FrameDecoder {
    private buf: Buffer = Buffer.alloc(0);
    constructor(private limit: number = MAX_PREAUTH_FRAME_BYTES) {}
    setLimit(n: number): void { this.limit = n; }
    /** Throws BridgeProtocolError on an oversize or non-object frame. The caller then drops the connection. */
    push(chunk: Buffer): Array<Record<string, unknown>> {
        this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
        const out: Array<Record<string, unknown>> = [];
        for (;;) {
            if (this.buf.length < HEADER_BYTES) break;
            const len = this.buf.readUInt32LE(0);
            if (len > this.limit) throw new BridgeProtocolError('oversize', `declared frame length ${len} exceeds ${this.limit}`);
            if (this.buf.length < HEADER_BYTES + len) break;
            const body = this.buf.subarray(HEADER_BYTES, HEADER_BYTES + len);
            this.buf = this.buf.subarray(HEADER_BYTES + len);
            let v: unknown;
            try { v = JSON.parse(body.toString('utf8')); } catch { throw new BridgeProtocolError('bad_json', 'frame is not valid JSON'); }
            if (!v || typeof v !== 'object' || Array.isArray(v)) throw new BridgeProtocolError('bad_shape', 'frame must be a JSON object');
            out.push(v as Record<string, unknown>);
        }
        if (this.buf.length === 0) this.buf = Buffer.alloc(0);
        return out;
    }
}

const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const b64Len = (s: unknown, bytes: number): s is string => typeof s === 'string' && B64_RE.test(s) && Buffer.from(s, 'base64').length === bytes && s.length <= 64;
const hasControl = (s: string): boolean => { for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c < 32 || c === 127) return true; } return false; };
const shortStr = (s: unknown, max: number): s is string => typeof s === 'string' && s.length >= 1 && s.length <= max && !hasControl(s);

/** Strictly validate one decoded frame. Unknown `t`, unknown or mistyped fields: error. Never coerces. */
export function parseMessage(o: Record<string, unknown>): BridgeMessage {
    const allow = (keys: string[]) => {
        for (const k of Object.keys(o)) if (!keys.includes(k)) throw new BridgeProtocolError('bad_field', `unexpected field "${k.slice(0, 32)}"`);
    };
    switch (o.t) {
        case 'hello':
            allow(['t', 'proto', 'nonce_s']);
            if (o.proto !== BRIDGE_PROTO) throw new BridgeProtocolError('bad_field', 'unsupported proto');
            if (!b64Len(o.nonce_s, NONCE_BYTES)) throw new BridgeProtocolError('bad_field', 'bad nonce_s');
            return { t: 'hello', proto: BRIDGE_PROTO, nonce_s: o.nonce_s };
        case 'auth': {
            allow(['t', 'proto', 'nonce_c', 'mac_c', 'client']);
            if (o.proto !== BRIDGE_PROTO) throw new BridgeProtocolError('bad_field', 'unsupported proto');
            if (!b64Len(o.nonce_c, NONCE_BYTES) || !b64Len(o.mac_c, MAC_BYTES)) throw new BridgeProtocolError('bad_field', 'bad nonce or mac');
            const c = o.client;
            if (!c || typeof c !== 'object' || Array.isArray(c)) throw new BridgeProtocolError('bad_field', 'bad client');
            const { name, version, ...rest } = c as Record<string, unknown>;
            if (Object.keys(rest).length || !shortStr(name, 64) || !shortStr(version, 32)) throw new BridgeProtocolError('bad_field', 'bad client');
            return { t: 'auth', proto: BRIDGE_PROTO, nonce_c: o.nonce_c, mac_c: o.mac_c, client: { name, version } };
        }
        case 'ok':
            allow(['t', 'mac_s', 'code']);
            if (!b64Len(o.mac_s, MAC_BYTES) || !shortStr(o.code, 8)) throw new BridgeProtocolError('bad_field', 'bad ok');
            return { t: 'ok', mac_s: o.mac_s, code: o.code };
        case 'rpc':
            allow(['t', 'msg']);
            if (!o.msg || typeof o.msg !== 'object' || Array.isArray(o.msg)) throw new BridgeProtocolError('bad_field', 'rpc.msg must be an object');
            return { t: 'rpc', msg: o.msg as Record<string, unknown> };
        case 'bye':
            allow(['t', 'reason']);
            return { t: 'bye', reason: typeof o.reason === 'string' ? o.reason.slice(0, 200) : '' };
        default:
            throw new BridgeProtocolError('bad_type', 'unknown message type');
    }
}

// ----- handshake MACs --------------------------------------------------------------------------------------------

export const newNonce = (): string => randomBytes(NONCE_BYTES).toString('base64');
export const newKey = (): Buffer => randomBytes(32);

const mac = (key: Buffer, side: 'client' | 'server', a: string, b: string): string =>
    createHmac('sha256', key).update(`${LABEL}\0${side}\0`).update(Buffer.from(a, 'base64')).update(Buffer.from(b, 'base64')).digest('base64');

/** mac_c = HMAC(key, LABEL \0 "client" \0 nonce_s || nonce_c) */
export const clientMac = (key: Buffer, nonceS: string, nonceC: string): string => mac(key, 'client', nonceS, nonceC);
/** mac_s = HMAC(key, LABEL \0 "server" \0 nonce_c || nonce_s) */
export const serverMac = (key: Buffer, nonceS: string, nonceC: string): string => mac(key, 'server', nonceC, nonceS);

/** Constant-time comparison of two base64 MACs. False on any length mismatch. */
export function macEquals(a: string, b: string): boolean {
    const x = Buffer.from(a, 'base64');
    const y = Buffer.from(b, 'base64');
    return x.length === y.length && x.length === MAC_BYTES && timingSafeEqual(x, y);
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** The 4-character match code both sides can compute from the nonces (no 0/O/1/I). The assistant relays it to the user. */
export function matchCode(nonceS: string, nonceC: string): string {
    const h = createHash('sha256').update(Buffer.from(nonceS, 'base64')).update(Buffer.from(nonceC, 'base64')).digest();
    let s = '';
    for (let i = 0; i < 4; i++) s += CODE_ALPHABET[h[i] % CODE_ALPHABET.length];
    return s;
}
