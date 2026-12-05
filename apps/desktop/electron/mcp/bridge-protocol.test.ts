// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
    FrameDecoder, encodeFrame, parseMessage, BridgeProtocolError, clientMac, serverMac, macEquals, matchCode, newNonce, newKey,
    MAX_PREAUTH_FRAME_BYTES, MAX_FRAME_BYTES,
} from './bridge-protocol';

const frame = (o: unknown): Buffer => {
    const body = Buffer.from(JSON.stringify(o));
    const h = Buffer.alloc(4);
    h.writeUInt32LE(body.length, 0);
    return Buffer.concat([h, body]);
};

describe('frame codec', () => {
    it('round-trips a message, including when split across chunks', () => {
        const buf = encodeFrame({ t: 'rpc', msg: { jsonrpc: '2.0', id: 1, method: 'ping' } });
        const d = new FrameDecoder(MAX_FRAME_BYTES);
        expect(d.push(buf.subarray(0, 3))).toEqual([]);
        expect(d.push(buf.subarray(3, 9))).toEqual([]);
        expect(d.push(buf.subarray(9))).toEqual([{ t: 'rpc', msg: { jsonrpc: '2.0', id: 1, method: 'ping' } }]);
    });

    it('decodes two frames delivered in one chunk', () => {
        const d = new FrameDecoder(MAX_FRAME_BYTES);
        expect(d.push(Buffer.concat([frame({ t: 'bye', reason: 'a' }), frame({ t: 'bye', reason: 'b' })]))).toHaveLength(2);
    });

    it('rejects an oversize frame from its header alone (never buffers toward it)', () => {
        const d = new FrameDecoder(MAX_PREAUTH_FRAME_BYTES);
        const h = Buffer.alloc(4);
        h.writeUInt32LE(MAX_PREAUTH_FRAME_BYTES + 1, 0);
        expect(() => d.push(h)).toThrow(BridgeProtocolError);
        const d2 = new FrameDecoder(MAX_FRAME_BYTES);
        h.writeUInt32LE(0xffffffff, 0);
        expect(() => d2.push(h)).toThrow(/exceeds/);
    });

    it('the limit can be raised after authentication', () => {
        const d = new FrameDecoder(MAX_PREAUTH_FRAME_BYTES);
        const big = frame({ t: 'rpc', msg: { x: 'y'.repeat(MAX_PREAUTH_FRAME_BYTES) } });
        expect(() => d.push(big)).toThrow();
        const d2 = new FrameDecoder(MAX_PREAUTH_FRAME_BYTES);
        d2.setLimit(MAX_FRAME_BYTES);
        expect(d2.push(big)).toHaveLength(1);
    });

    it('rejects invalid JSON, arrays, scalars and null as frame bodies', () => {
        for (const body of ['{not json', '[1]', '"s"', '5', 'null']) {
            const b = Buffer.from(body);
            const h = Buffer.alloc(4);
            h.writeUInt32LE(b.length, 0);
            expect(() => new FrameDecoder(1024).push(Buffer.concat([h, b])), body).toThrow(BridgeProtocolError);
        }
    });

    it('refuses to encode a frame over the cap', () => {
        expect(() => encodeFrame({ t: 'rpc', msg: { x: 'y'.repeat(2000) } }, 100)).toThrow(/exceeds/);
    });
});

describe('message validation', () => {
    const n = newNonce();
    it('accepts the well-formed handshake messages', () => {
        expect(parseMessage({ t: 'hello', proto: 1, nonce_s: n }).t).toBe('hello');
        expect(parseMessage({ t: 'auth', proto: 1, nonce_c: n, mac_c: n, client: { name: 'Claude Desktop', version: '1.2.3' } }).t).toBe('auth');
        expect(parseMessage({ t: 'ok', mac_s: n, code: 'K7Q2' }).t).toBe('ok');
        expect(parseMessage({ t: 'rpc', msg: { id: 1 } }).t).toBe('rpc');
        expect(parseMessage({ t: 'bye', reason: 'x' }).t).toBe('bye');
    });

    it('rejects unknown types, unknown fields, wrong proto, bad base64 and short nonces', () => {
        expect(() => parseMessage({ t: 'exec', cmd: 'rm' })).toThrow(/unknown message type/);
        expect(() => parseMessage({ t: 'rpc', msg: {}, extra: 1 })).toThrow(/unexpected field/);
        expect(() => parseMessage({ t: 'hello', proto: 2, nonce_s: n })).toThrow(/proto/);
        expect(() => parseMessage({ t: 'hello', proto: 1, nonce_s: '!!!' })).toThrow();
        expect(() => parseMessage({ t: 'hello', proto: 1, nonce_s: Buffer.alloc(8).toString('base64') })).toThrow();
        expect(() => parseMessage({ t: 'rpc', msg: [] })).toThrow(/object/);
        expect(() => parseMessage({ t: 'auth', proto: 1, nonce_c: n, mac_c: n, client: { name: 'x\u0000', version: '1' } })).toThrow();
        expect(() => parseMessage({ t: 'auth', proto: 1, nonce_c: n, mac_c: n, client: { name: 'x', version: '1', extra: 1 } })).toThrow();
    });
});

describe('handshake MACs', () => {
    // Fixed vector, mirrored by apps/desktop-host/mcp-relay/tests (the Rust relay must compute the same bytes).
    const key = Buffer.alloc(32, 7);
    const nonceS = Buffer.alloc(32, 1).toString('base64');
    const nonceC = Buffer.alloc(32, 2).toString('base64');
    it('matches the shared test vector', () => {
        expect(clientMac(key, nonceS, nonceC)).toBe('2MfFaofMT7R7Fp47PCzyVzPOVi0DmbkNW+E91mPQaZk=');
        expect(serverMac(key, nonceS, nonceC)).toBe('pAQsRz5eH/jotGzxSzNjp18d8ZqJhg1aQGZS2WGflBo=');
        expect(matchCode(nonceS, nonceC)).toBe('22RV');
    });

    it('client and server MACs differ (a reflected MAC does not verify)', () => {
        expect(clientMac(key, nonceS, nonceC)).not.toBe(serverMac(key, nonceS, nonceC));
    });

    it('a different key, nonce or order gives a different MAC; macEquals is exact', () => {
        const m = clientMac(key, nonceS, nonceC);
        expect(macEquals(m, clientMac(key, nonceS, nonceC))).toBe(true);
        expect(macEquals(m, clientMac(newKey(), nonceS, nonceC))).toBe(false);
        expect(macEquals(m, clientMac(key, nonceC, nonceS))).toBe(false);
        expect(macEquals(m, m.slice(0, 20))).toBe(false);
        expect(macEquals('', '')).toBe(false);
    });
});
