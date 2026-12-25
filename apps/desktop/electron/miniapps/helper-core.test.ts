import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ed25519Public, b64encode } from '../app-crypto';
import crypto from 'node:crypto';
import { checkWords, HelperCore, parsePairCode, passHash, type HelperCoreDeps } from './helper-core';

/** The vectors of packages/bot-protocol: what that code seals, this port opens, and the words match. */
const v = JSON.parse(readFileSync(resolve(__dirname, '../../../../packages/bot-protocol/helper-vectors/v1.json'), 'utf8'));
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');
const seed = Buffer.from(v.keys.device_seed, 'base64');
const devicePub = b64encode(ed25519Public(seed));
const signPub = b64encode(ed25519Public(Buffer.from(v.keys.helper_sign_seed, 'base64')));

function core(over: Partial<HelperCoreDeps> = {}) {
    const store = new Map<string, string>();
    return new HelperCore({
        getChannelKey: () => Buffer.from(v.keys.channel_key, 'base64'),
        sign: (b) => crypto.sign(null, b, crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: 'der', type: 'pkcs8' })),
        identityPub: () => devicePub,
        store: { get: (k) => store.get(k), set: (k, x) => void store.set(k, x) },
        now: () => v.now_ms,
        ...over,
    });
}
describe('helper-core against the protocol vectors', () => {
    const c = core();
    const rec = c.openRecord({ ctx: v.channel_ctx, record: v.record, author_pub: devicePub });

    it('reads the code, the pass hash and the words', () => {
        const code = parsePairCode(v.pairing.text)!;
        expect(code).toEqual(v.pairing.code);
        expect(passHash(code.pairing, code.pass)).toBe(v.pairing.passHash);
    });
    it('opens the record and finds the helper keys', () => {
        expect(rec.name).toBe('Race box');
        expect(rec.sign_pub).toBe(signPub);
    });
    it('opens a post sealed by the reference', () => {
        expect(c.openPost({ route: v.post_route, post: v.post }).value).toEqual({ answering: true });
        expect(() => c.openPost({ route: { ...v.post_route, name: 'other' }, post: v.post })).toThrow();
    });
    it('computes the words and checks the pairing mac', () => {
        const keys = c.openFromChannel('record', v.record, v.channel_ctx, devicePub) as { sign_pub: string; box_pub: string };
        expect(checkWords(v.pairing.code, keys.sign_pub, keys.box_pub)).toEqual(v.pairing.words);
        const a = { code: v.pairing.text, sign_pub: keys.sign_pub, box_pub: keys.box_pub, plugins: ['assetto-corsa'], mac: v.pairing.mac };
        expect(c.checkPairing(a)).toEqual({ ok: true, words: v.pairing.words });
        expect(c.checkPairing({ ...a, plugins: ['files'] }).ok).toBe(false);
    });
    it('refuses other keys under a pinned helper id, and an unchecked helper', () => {
        const pins = new Map([[`helper_pin_${v.channel_ctx.helper_id}`, 'x|y']]);
        const d = core({ store: { get: (k) => pins.get(k), set: () => undefined } });
        expect(() => d.openRecord({ ctx: v.channel_ctx, record: v.record, author_pub: devicePub })).toThrow('keys changed');
        expect(() => core().sealCall({ route: v.call_route, args: {} })).toThrow('not checked');
    });
    it('a record signed by somebody else is refused', () => {
        expect(() => core().openRecord({ ctx: v.channel_ctx, record: v.record, author_pub: b64encode(ed25519Public(Buffer.alloc(32, 7))) })).toThrow();
    });
});
