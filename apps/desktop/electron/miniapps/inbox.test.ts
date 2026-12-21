/**
 * The Electron inbox against the SHARED golden vectors (packages/shared/miniapps/vectors/inbox-v1.json, written by a
 * reference implementation apart from every host), then the hostile cases of contract §16.3 to §16.5.
 */
import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createInbox, type InboxDeps } from './inbox';
import {
    INBOX_SHARE_INFO, buildInboxAad, checkCertStep, keyCode, parseCert, unwrapSecret, verifyChain, type InboxChainError, type SignedCert,
} from './inbox-core';
import { importReleasePubkey } from './release';

const V = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../packages/shared/miniapps/vectors/inbox-v1.json'), 'utf8'));
const hex = (s: string) => Buffer.from(s, 'hex');
const CHANNEL: string = V.channel_id;
const INSTALL: string = V.install_id;
const verifyEd = (ik: string, digest: Buffer, sig: string) => crypto.verify(null, digest, importReleasePubkey(ik), Buffer.from(sig, 'base64'));

const privOf = (seedHex: string, pubB64: string) => crypto.createPrivateKey({
    key: { kty: 'OKP', crv: 'Ed25519', d: hex(seedHex).toString('base64url'), x: Buffer.from(pubB64, 'base64').toString('base64url') }, format: 'jwk',
});

/** One member's device `n` of the vectors, with its own secure store. */
function device(n: number, extra: Partial<InboxDeps> = {}) {
    const me = V.identities[n];
    const map = new Map<string, string>();
    const priv = privOf(me.seed_hex, me.pub_b64);
    const inbox = createInbox({
        store: {
            get: (k) => map.get(k) ?? null, set: (k, v) => { map.set(k, v); }, delete: (k) => { map.delete(k); },
            keysWithPrefix: (p) => [...map.keys()].filter((k) => k.startsWith(p)),
        },
        identityPub: () => me.pub_b64,
        sign: (d) => crypto.sign(null, d, priv),
        signedPrekeys: () => [Buffer.from(hex(V.signed_prekeys[n].seed_hex))],
        ...extra,
    });
    const who = { channel_id: CHANNEL, install_id: INSTALL, me: { user_id: me.user_id, device_id: me.device_id } };
    const spk = () => {
        const pub = Buffer.from(V.signed_prekeys[n].pub_b64, 'base64');
        return { public: pub.toString('base64'), signature: crypto.sign(null, pub, priv).toString('base64') };
    };
    const asReader = (withSpk = true) => ({ u: me.user_id as string, d: [{ id: me.device_id as string, ik: me.pub_b64 as string, ...(withSpk ? { spk: spk() } : {}) }] });
    return { inbox, who, map, spk, asReader, user: me.user_id as string, dev: me.device_id as string, ik: me.pub_b64 as string };
}
const queue = (...values: Buffer[]) => () => Buffer.from(values.shift()!);
const giveFormKey = (d: ReturnType<typeof device>, generation: number) => {
    const k = V.form_keys[generation - 1];
    d.map.set(`miniapp_inbox_key:${d.user}:${INSTALL}:${k.pub_hash}`, JSON.stringify({ g: generation, k: k.seed_hex }));
};

const S = V.submission;
const item = () => ({
    id: S.ctx.submission_id, box: S.ctx.box, author_user_id: S.ctx.author_user_id, author_device_id: S.ctx.author_device_id, g: S.ctx.generation,
    cert_hash: S.ctx.cert_hash, t: S.ctx.sent_at, nonce: hex(S.nonce_hex).toString('base64'), ct: hex(S.ct_hex).toString('base64'),
    wrapped: hex(S.w_hex).toString('base64'), sig: hex(S.sig_hex).toString('base64'), author_ik: V.identities[4].pub_b64 as string,
});
const chain2: SignedCert[] = V.good_chain.slice(0, 2);

describe('certificate chain (shared vectors)', () => {
    for (const c of V.chain_cases) {
        it(`${c.name}: ${c.expect}`, () => {
            const run = () => verifyChain(c.chain, { c: CHANNEL, i: INSTALL }, verifyEd, c.pin ?? null);
            if (c.expect === 'ok') {
                const out = run();
                if (c.resets) expect(out.resets).toEqual(c.resets);
            } else {
                let reason = 'ok';
                try { run(); } catch (e) { reason = (e as InboxChainError).reason; }
                expect(reason).toBe(c.expect);
            }
        });
    }
    it('an empty answer after a pin is a rollback, and a second genesis never follows', () => {
        expect(() => verifyChain([], { c: CHANNEL, i: INSTALL }, verifyEd, { n: 1, hash: 'x' })).toThrow(/rollback/);
        const first = parseCert(V.good_chain[0].cert);
        expect(() => checkCertStep({ cert: first, hash: 'x' }, first)).toThrow();
        expect(keyCode('0'.repeat(64))).toBe('0000 0000 0000 0000 0000');
    });
});

describe('every byte equals the vector', () => {
    it('setting up and letting a second reader in', async () => {
        const c1 = parseCert(V.good_chain[0].cert);
        const a = device(0, { now: () => c1.t, random: queue(hex(V.form_keys[0].seed_hex)) });
        const made = a.inbox.makeCert({ ...a.who, certs: [], kind: 'genesis', readers: [a.asReader(false)] });
        expect({ cert: made.cert, sig: made.sig }).toEqual(V.good_chain[0]);
        expect(made.shares).toEqual([]);

        const c2 = parseCert(V.good_chain[1].cert);
        const b = device(1);
        const a2 = device(0, { now: () => c2.t, wrap: { ephemeral: queue(hex(V.share.eph_seed_hex)), nonce: queue(hex(V.share.nonce_hex)) } });
        giveFormKey(a2, 1);
        const added = a2.inbox.makeCert({ ...a2.who, certs: [V.good_chain[0]], kind: 'change', readers: [a2.asReader(), b.asReader()] });
        expect({ cert: added.cert, sig: added.sig }).toEqual(V.good_chain[1]);
        expect(added.shares).toEqual([{ g: 1, to_user_id: b.user, to_device_id: b.dev, wrapped: hex(V.share.out_hex).toString('base64') }]);
        expect(b.inbox.takeShares({ ...b.who, certs: chain2, shares: [{ g: 1, by_user_id: a.user, by_device_id: a.dev, wrapped: added.shares[0].wrapped }] })).toEqual({ have: [1] });
        expect(unwrapSecret(hex(V.signed_prekeys[1].seed_hex), INBOX_SHARE_INFO, hex(V.share.aad_hex), hex(V.share.out_hex))?.toString('hex')).toBe(V.share.secret_hex);
    });

    it('sending an answer with a file', () => {
        const f = V.file;
        const author = device(4, {
            now: () => S.ctx.sent_at, random: queue(hex(f.key_hex), hex(f.nonce_hex), hex(S.key_hex), hex(S.nonce_hex)),
            wrap: { ephemeral: queue(hex(S.w_eph_seed_hex)), nonce: queue(hex(S.w_nonce_hex)) },
        });
        const sealedFile = author.inbox.sealFile({ ...author.who, box: S.ctx.box, file_id: f.file_id, bytes: new Uint8Array(hex(f.plaintext_hex)), name: S.files[0].name, mime: S.files[0].mime });
        expect(Buffer.from(sealedFile.sealed).toString('hex')).toBe(f.ct_hex);
        const out = author.inbox.seal({ ...author.who, certs: chain2, cert_hash: S.ctx.cert_hash, box: S.ctx.box, submission_id: S.ctx.submission_id, body: S.body, file_ids: [f.file_id], a: S.h.a });
        expect(buildInboxAad(S.ctx).toString('hex')).toBe(S.aad_hex);
        expect(Buffer.from(out.ct, 'base64').toString('hex')).toBe(S.ct_hex);
        expect(Buffer.from(out.wrapped, 'base64').toString('hex')).toBe(S.w_hex);
        expect(Buffer.from(out.sig, 'base64').toString('hex')).toBe(S.sig_hex);
        expect(out).toMatchObject({ g: 1, cert_hash: S.ctx.cert_hash, t: S.ctx.sent_at });
        // The sending device reads its own answer back without holding the form key.
        const [mine] = author.inbox.open({ ...author.who, items: [item()] }).items;
        expect(mine).toMatchObject({ body: S.body, a: S.h.a, signed: true });
    });

    it('a reader opens it, the file, and writes a reason', () => {
        const r = device(0, { random: queue(hex(V.reason.nonce_hex)) });
        giveFormKey(r, 1);
        const [got] = r.inbox.open({ ...r.who, items: [item()] }).items;
        expect(got).toEqual({ id: S.ctx.submission_id, body: S.body, a: S.h.a, signed: true, files: [{ id: V.file.file_id, name: 'proof.webp', mime: 'image/webp', size: S.files[0].size }] });
        const file = r.inbox.openFile({ ...r.who, submission_id: S.ctx.submission_id, file_id: V.file.file_id, sealed: new Uint8Array(hex(V.file.ct_hex)) });
        expect(Buffer.from(file.bytes).toString('hex')).toBe(V.file.plaintext_hex);
        const swapped = new Uint8Array(hex(V.file.ct_hex)); swapped[0] ^= 1;
        expect(() => r.inbox.openFile({ ...r.who, submission_id: S.ctx.submission_id, file_id: V.file.file_id, sealed: swapped })).toThrow(/not the file/);

        const reason = r.inbox.sealReason({ ...r.who, item: item(), rev: V.reason.ctx.rev, reason: V.reason.text });
        expect(Buffer.from(reason.ct, 'base64').toString('hex')).toBe(V.reason.ct_hex);
        expect(Buffer.from(reason.sig, 'base64').toString('hex')).toBe(V.reason.sig_hex);
        const stored = { ...reason, by_user_id: r.user, by_device_id: r.dev };
        expect(r.inbox.openReason({ ...r.who, item: item(), rev: 1, reason: stored, by_ik: r.ik })).toEqual({ reason: V.reason.text });
        // Replayed against another revision, or signed by somebody else: nothing.
        expect(r.inbox.openReason({ ...r.who, item: item(), rev: 2, reason: stored, by_ik: r.ik })).toEqual({ reason: null });
        expect(r.inbox.openReason({ ...r.who, item: item(), rev: 1, reason: stored, by_ik: V.identities[3].pub_b64 })).toEqual({ reason: null });
    });
});

describe('hostile', () => {
    const reader = () => { const r = device(0); giveFormKey(r, 1); return r; };

    it('somebody who is not a reader opens nothing, and can not sign the list', () => {
        const stranger = device(5);
        expect(stranger.inbox.open({ ...stranger.who, items: [item()] }).items[0]).toMatchObject({ body: null, files: [], signed: false });
        expect(() => stranger.inbox.makeCert({ ...stranger.who, certs: chain2, kind: 'change', readers: [stranger.asReader()] })).toThrow(/not on the reader list/);
        expect(stranger.inbox.takeShares({ ...stranger.who, certs: chain2, shares: [{ g: 1, by_user_id: V.identities[0].user_id, by_device_id: V.identities[0].device_id, wrapped: hex(V.share.out_hex).toString('base64') }] })).toEqual({ have: [] });
    });

    it('any field the server moves makes the answer unreadable', () => {
        const r = reader();
        for (const c of V.open_fail) {
            const changed = {
                ...item(), box: c.ctx.box, author_user_id: c.ctx.author_user_id, author_device_id: c.ctx.author_device_id, id: c.ctx.submission_id,
                g: c.ctx.generation, cert_hash: c.ctx.cert_hash, t: c.ctx.sent_at,
            };
            const other = { ...r.who, install_id: c.ctx.install_id, channel_id: c.ctx.channel_id };
            expect([c.name, r.inbox.open({ ...other, items: [changed] }).items[0].body]).toEqual([c.name, null]);
        }
    });

    it('a forged author does not come out signed', () => {
        const r = reader();
        const [got] = r.inbox.open({ ...r.who, items: [{ ...item(), author_ik: V.identities[3].pub_b64 }] }).items;
        expect(got.signed).toBe(false);
    });

    it('the send is refused when the list moved since it was shown, was rolled back, or was swapped', () => {
        const a = device(4);
        const send = (certs: SignedCert[], hash: string) => a.inbox.seal({ ...a.who, certs, cert_hash: hash, box: 'f12', submission_id: S.ctx.submission_id, body: {}, a: S.h.a });
        expect(() => send(V.good_chain.slice(0, 3), S.ctx.cert_hash)).toThrow(/changed since it was shown/);
        expect(() => send(chain2, S.ctx.cert_hash)).toThrow(/rollback/);
        const forked = V.chain_cases.find((c: { expect: string }) => c.expect === 'fork');
        const b = device(5);
        b.inbox.verify({ ...b.who, certs: chain2 });
        expect(() => b.inbox.verify({ ...b.who, certs: forked.chain })).toThrow(/fork/);
        b.inbox.forget(b.who);
        expect(b.inbox.verify({ ...b.who, certs: forked.chain })).toMatchObject({ n: 2 });
    });

    it('a removal only takes devices away, and the removed reader gets no new key', () => {
        const a = device(0);
        const b = device(1);
        giveFormKey(a, 1);
        const remove = (readers: unknown[]) => a.inbox.makeCert({ ...a.who, certs: chain2, kind: 'change', mode: 'removal', readers, history: true });
        expect(() => remove([a.asReader(), b.asReader(), device(2).asReader()])).toThrow(/only takes devices away/);
        expect(() => remove([a.asReader(), b.asReader()])).toThrow(/only takes devices away/);
        const out = remove([a.asReader()]);
        expect(out).toMatchObject({ n: 3, g: 2, shares: [] });
        const chain3 = [...chain2, { cert: out.cert, sig: out.sig }];
        const view = a.inbox.verify({ ...a.who, certs: chain3 });
        expect(view).toMatchObject({ g: 2, has_key: true, have: [1, 2] });
        // An answer sent after the removal is closed to the removed reader, who still holds only generation 1.
        giveFormKey(b, 1);
        const author = device(4);
        const sealed = author.inbox.seal({ ...author.who, certs: chain3, cert_hash: (view as { hash: string }).hash, box: 'f12', submission_id: S.ctx.submission_id, body: { q: 'later' }, a: S.h.a });
        const later = { ...item(), ...sealed, box: 'f12' };
        expect(b.inbox.open({ ...b.who, items: [later] }).items[0].body).toBeNull();
        expect(a.inbox.open({ ...a.who, items: [later] }).items[0].body).toEqual({ q: 'later' });
    });

    it('a device whose prekey is not signed by the listed identity gets no share', () => {
        const a = device(0);
        const b = device(1);
        giveFormKey(a, 1);
        const lying = { u: b.user, d: [{ id: b.dev, ik: b.ik, spk: device(3).spk() }] };
        const out = a.inbox.makeCert({ ...a.who, certs: [V.good_chain[0]], kind: 'change', readers: [a.asReader(), lying] });
        expect(out.shares).toEqual([]);
        expect(out.unshared).toEqual([b.dev]);
    });

    it('a share whose key does not match the certificate is not kept', () => {
        const b = device(1);
        const other = device(0, { wrap: { ephemeral: queue(crypto.randomBytes(32)), nonce: queue(crypto.randomBytes(12)) }, random: queue(crypto.randomBytes(32)) });
        const fake = other.inbox.makeCert({ ...other.who, certs: [], kind: 'genesis', readers: [other.asReader(), b.asReader()] });
        expect(b.inbox.takeShares({ ...b.who, certs: chain2, shares: [{ g: 1, by_user_id: other.user, by_device_id: other.dev, wrapped: fake.shares[0].wrapped }] })).toEqual({ have: [] });
    });

    it('bad input is refused, never guessed at', async () => {
        const a = device(0);
        await expect(a.inbox.run('nope', {})).rejects.toThrow(/op/);
        await expect(a.inbox.run('__proto__', {})).rejects.toThrow(/op/);
        await expect(a.inbox.run('verify', null)).rejects.toThrow(/args/);
        await expect(a.inbox.run('verify', { ...a.who, install_id: 'a:b', certs: [] })).rejects.toThrow(/install_id/);
        await expect(a.inbox.run('verify', { ...a.who, certs: [] })).resolves.toEqual({ n: 0 });
        expect(() => a.inbox.seal({ ...a.who, certs: [], cert_hash: 'x', box: 'b', submission_id: 's', body: {}, a: S.h.a })).toThrow(/set the form up/);
    });
});
