import { describe, expect, it } from 'vitest';
import {
    type AppealBinding, DropBoxError, INFO_REPLY, INFO_SEAL, INFO_SEED, appealAad, b64, deriveDropBox, dropBoxMatches, openAppeal, openFromDropBox,
    openReply, sealAppeal, sealReply, sealToDropBox, unb64,
} from './dropBox';

const CH = '22222222-2222-4222-8222-222222222222';
const SID = '11111111-1111-4111-8111-111111111111';
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const K1 = new Uint8Array(32).fill(1);
const K2 = new Uint8Array(32).fill(2);
const bind = (o: Partial<AppealBinding> = {}): AppealBinding => ({ serverId: SID, caseNumber: 7, epoch: 1, targetUserId: USER, ...o });

const rejects = async (p: Promise<unknown>, code?: string) => {
    let err: unknown;
    try { await p; } catch (e) { err = e; }
    expect(err).toBeInstanceOf(DropBoxError);
    if (code) expect((err as DropBoxError).code).toBe(code);
};

describe('drop-box derivation', () => {
    it('is deterministic: every moderator holding the epoch key derives the same drop box', async () => {
        const a = await deriveDropBox(K1, CH, 1), b = await deriveDropBox(K1, CH, 1);
        expect(b64(a.inboxPub)).toBe(b64(b.inboxPub));
        expect(b64(a.inboxSk)).toBe(b64(b.inboxSk));
    });
    it('pinned test vector (guards the construction against silent change)', async () => {
        const d = await deriveDropBox(K1, CH, 1);
        // K = 32 x 0x01, channel id above, epoch 1. If this changes the wire format changed: bump the version in the info strings instead.
        expect(b64(d.inboxPub)).toBe(PINNED_PUB);
    });
    it('is domain separated: another epoch, another channel or another key gives an unrelated drop box', async () => {
        const base = b64((await deriveDropBox(K1, CH, 1)).inboxPub);
        expect(b64((await deriveDropBox(K1, CH, 2)).inboxPub)).not.toBe(base);
        expect(b64((await deriveDropBox(K1, '33333333-3333-4333-8333-333333333333', 1)).inboxPub)).not.toBe(base);
        expect(b64((await deriveDropBox(K2, CH, 1)).inboxPub)).not.toBe(base);
    });
    it('the info strings are distinct per purpose and carry the version and the epoch', () => {
        expect(new Set([INFO_SEED(1), INFO_SEED(2), INFO_SEAL, INFO_REPLY]).size).toBe(4);
        for (const s of [INFO_SEED(1), INFO_SEAL, INFO_REPLY]) expect(s).toMatch(/^cipherline\/mod-inbox\/drop-box\/v1\//);
    });
    it('refuses a bad key length or epoch', async () => {
        await rejects(deriveDropBox(new Uint8Array(31), CH, 1), 'BAD_KEY');
        await rejects(deriveDropBox(K1, CH, 0), 'BAD_KEY');
    });
    it('a published key is checked against the moderator\'s own derivation (a swapped key is detected)', async () => {
        const mine = await deriveDropBox(K1, CH, 1), theirs = await deriveDropBox(K2, CH, 1);
        expect(dropBoxMatches(b64(mine.inboxPub), mine)).toBe(true);
        expect(dropBoxMatches(b64(theirs.inboxPub), mine)).toBe(false);
        expect(dropBoxMatches('not base64!!', mine)).toBe(false);
    });
});

describe('seal / open round trip', () => {
    it('a member seals an appeal and a moderator with the epoch key opens it', async () => {
        const box = await deriveDropBox(K1, CH, 1);
        const { envelope, replyKeyB64 } = await sealAppeal(b64(box.inboxPub), bind(), 'I was banned by mistake. Please look again.');
        const p = await openAppeal(box.inboxSk, envelope, bind());
        expect(p.text).toBe('I was banned by mistake. Please look again.');
        expect(p.reply_key_b64).toBe(replyKeyB64);
        expect(unb64(envelope.eph_pub_b64)).toHaveLength(32);
        expect(unb64(envelope.nonce_b64)).toHaveLength(12);
    });
    it('the ciphertext contains no plaintext, and two seals of the same text differ (fresh ephemeral key + nonce)', async () => {
        const box = await deriveDropBox(K1, CH, 1);
        const a = await sealAppeal(b64(box.inboxPub), bind(), 'please unban me');
        const b = await sealAppeal(b64(box.inboxPub), bind(), 'please unban me');
        expect(a.envelope.ciphertext_b64).not.toBe(b.envelope.ciphertext_b64);
        expect(a.envelope.eph_pub_b64).not.toBe(b.envelope.eph_pub_b64);
        expect(JSON.stringify(a.envelope)).not.toContain('unban');
        expect(atob(a.envelope.ciphertext_b64)).not.toContain('unban');
    });
    it('NEGATIVE: a non-moderator (a different epoch key) cannot open it', async () => {
        const box = await deriveDropBox(K1, CH, 1);
        const { envelope } = await sealAppeal(b64(box.inboxPub), bind(), 'secret');
        const outsider = await deriveDropBox(K2, CH, 1);
        await rejects(openAppeal(outsider.inboxSk, envelope, bind()), 'AUTH_FAILED');
    });
    it('NEGATIVE: the same key at the WRONG EPOCH cannot open it (a removed moderator holds only the old epoch)', async () => {
        const box1 = await deriveDropBox(K1, CH, 1);
        const box2 = await deriveDropBox(K1, CH, 2);
        const { envelope } = await sealAppeal(b64(box2.inboxPub), bind({ epoch: 2 }), 'sent after the rotation');
        await rejects(openAppeal(box1.inboxSk, envelope, bind({ epoch: 2 })), 'AUTH_FAILED');
        await rejects(openAppeal(box1.inboxSk, envelope, bind({ epoch: 1 })), 'AUTH_FAILED');
    });
    it('NEGATIVE: the server itself (it knows the public key, the ciphertext and the metadata) cannot open it', async () => {
        const box = await deriveDropBox(K1, CH, 1);
        const { envelope } = await sealAppeal(b64(box.inboxPub), bind(), 'secret');
        // The best the relay can do is guess a private key; the public key and the ephemeral public key give nothing.
        await rejects(openAppeal(unb64(envelope.eph_pub_b64), envelope, bind()), 'AUTH_FAILED');
        await rejects(openAppeal(box.inboxPub, envelope, bind()), 'AUTH_FAILED');
    });
    it('NEGATIVE: tampered ciphertext, nonce or ephemeral key is rejected', async () => {
        const box = await deriveDropBox(K1, CH, 1);
        const { envelope } = await sealAppeal(b64(box.inboxPub), bind(), 'secret');
        const flip = (b64s: string, i = 0): string => { const u = unb64(b64s); u[i] ^= 0x01; return b64(u); };
        await rejects(openAppeal(box.inboxSk, { ...envelope, ciphertext_b64: flip(envelope.ciphertext_b64, 3) }, bind()), 'AUTH_FAILED');
        await rejects(openAppeal(box.inboxSk, { ...envelope, ciphertext_b64: flip(envelope.ciphertext_b64, unb64(envelope.ciphertext_b64).length - 1) }, bind()), 'AUTH_FAILED');
        await rejects(openAppeal(box.inboxSk, { ...envelope, nonce_b64: flip(envelope.nonce_b64) }, bind()), 'AUTH_FAILED');
        await rejects(openAppeal(box.inboxSk, { ...envelope, eph_pub_b64: flip(envelope.eph_pub_b64) }, bind()), 'AUTH_FAILED');
    });
    it('NEGATIVE: truncated or malformed envelopes are rejected as such', async () => {
        const box = await deriveDropBox(K1, CH, 1);
        const { envelope } = await sealAppeal(b64(box.inboxPub), bind(), 'secret');
        await rejects(openAppeal(box.inboxSk, { ...envelope, ciphertext_b64: 'AAAA' }, bind()), 'BAD_ENVELOPE');
        await rejects(openAppeal(box.inboxSk, { ...envelope, nonce_b64: b64(new Uint8Array(11)) }, bind()), 'BAD_ENVELOPE');
        await rejects(openAppeal(box.inboxSk, { ...envelope, eph_pub_b64: 'not base64 ***' }, bind()), 'BAD_ENVELOPE');
        await rejects(openAppeal(box.inboxSk, { ...envelope, eph_pub_b64: b64(new Uint8Array(32)) }, bind()), 'BAD_ENVELOPE'); // low-order point
    });
    it('NEGATIVE: an envelope cannot be re-filed under another case, server, epoch or user (AAD binding)', async () => {
        const box = await deriveDropBox(K1, CH, 1);
        const { envelope } = await sealAppeal(b64(box.inboxPub), bind(), 'secret');
        await rejects(openAppeal(box.inboxSk, envelope, bind({ caseNumber: 8 })), 'AUTH_FAILED');
        await rejects(openAppeal(box.inboxSk, envelope, bind({ serverId: '99999999-9999-4999-8999-999999999999' })), 'AUTH_FAILED');
        await rejects(openAppeal(box.inboxSk, envelope, bind({ targetUserId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' })), 'AUTH_FAILED');
        expect(Buffer.from(appealAad(bind())).toString()).toContain('\u0000');
    });
    it('ids are compared case-insensitively (the server lower-cases them, a client may not)', async () => {
        const box = await deriveDropBox(K1, CH, 1);
        const { envelope } = await sealAppeal(b64(box.inboxPub), bind(), 'secret');
        await expect(openAppeal(box.inboxSk, envelope, bind({ serverId: SID.toUpperCase(), targetUserId: USER.toUpperCase() }))).resolves.toBeTruthy();
    });
    it('refuses to seal to a key of the wrong size, an empty appeal, or one that is too long', async () => {
        const box = await deriveDropBox(K1, CH, 1);
        await rejects(sealAppeal(b64(new Uint8Array(31)), bind(), 'x'), 'BAD_KEY');
        await rejects(sealAppeal(b64(new Uint8Array(32)), bind(), 'x'), 'BAD_KEY'); // all-zero point -> low order
        await rejects(sealAppeal(b64(box.inboxPub), bind(), '   '), 'BAD_PAYLOAD');
        await rejects(sealAppeal(b64(box.inboxPub), bind(), 'a'.repeat(2001)), 'TOO_LONG');
        await expect(sealAppeal(b64(box.inboxPub), bind(), 'a'.repeat(2000))).resolves.toBeTruthy();
    });
    it('a raw seal / open with an arbitrary AAD works and the AAD is enforced', async () => {
        const box = await deriveDropBox(K1, CH, 1);
        const aad = new TextEncoder().encode('x');
        const env = await sealToDropBox(b64(box.inboxPub), new TextEncoder().encode('hi'), aad);
        expect(new TextDecoder().decode(await openFromDropBox(box.inboxSk, env, aad))).toBe('hi');
        await rejects(openFromDropBox(box.inboxSk, env, new TextEncoder().encode('y')), 'AUTH_FAILED');
    });
    it('the sealed envelope fits the API size caps for a maximum-length appeal of 4-byte characters', async () => {
        const box = await deriveDropBox(K1, CH, 1);
        const { envelope } = await sealAppeal(b64(box.inboxPub), bind(), '\u{1F600}'.repeat(2000));
        expect(envelope.ciphertext_b64.length).toBeLessThanOrEqual(12_288);
    });
});

describe('the reply (sealed under the appellant\'s reply key)', () => {
    it('the appellant reads the moderator\'s answer; nobody without the reply key can', async () => {
        const box = await deriveDropBox(K1, CH, 1);
        const { envelope, replyKeyB64 } = await sealAppeal(b64(box.inboxPub), bind(), 'please');
        const appeal = await openAppeal(box.inboxSk, envelope, bind());
        const reply = await sealReply(appeal.reply_key_b64, SID, 7, envelope.eph_pub_b64, 'Thanks, we looked again and agree.');
        expect(await openReply(replyKeyB64, SID, 7, envelope.eph_pub_b64, reply)).toBe('Thanks, we looked again and agree.');
        const other = b64(new Uint8Array(32).fill(9));
        await rejects(openReply(other, SID, 7, envelope.eph_pub_b64, reply), 'AUTH_FAILED');
    });
    it('a reply is bound to its appeal: it cannot be replayed on another case or another appeal', async () => {
        const box = await deriveDropBox(K1, CH, 1);
        const a = await sealAppeal(b64(box.inboxPub), bind(), 'one');
        const b = await sealAppeal(b64(box.inboxPub), bind({ caseNumber: 8 }), 'two');
        const reply = await sealReply(a.replyKeyB64, SID, 7, a.envelope.eph_pub_b64, 'no');
        await rejects(openReply(a.replyKeyB64, SID, 8, a.envelope.eph_pub_b64, reply), 'AUTH_FAILED');
        await rejects(openReply(a.replyKeyB64, SID, 7, b.envelope.eph_pub_b64, reply), 'AUTH_FAILED');
    });
    it('tampering and malformed replies fail closed; oversize text is refused', async () => {
        const box = await deriveDropBox(K1, CH, 1);
        const a = await sealAppeal(b64(box.inboxPub), bind(), 'one');
        const reply = await sealReply(a.replyKeyB64, SID, 7, a.envelope.eph_pub_b64, 'ok');
        const ct = unb64(reply.ct_b64); ct[0] ^= 1;
        await rejects(openReply(a.replyKeyB64, SID, 7, a.envelope.eph_pub_b64, { ...reply, ct_b64: b64(ct) }), 'AUTH_FAILED');
        await rejects(openReply(a.replyKeyB64, SID, 7, a.envelope.eph_pub_b64, { nonce_b64: 'AA', ct_b64: reply.ct_b64 }), 'BAD_ENVELOPE');
        await rejects(sealReply(a.replyKeyB64, SID, 7, a.envelope.eph_pub_b64, 'a'.repeat(1001)), 'TOO_LONG');
    });
});

// Filled from the first run of the derivation above (kept in the file so a change is a deliberate, reviewed edit).
const PINNED_PUB = 'D51XDyC2ROKPIMc/6YOBXQkqQgRpu8rFZQESytlH/3c='; // cross-checked with Python cryptography (HKDF + X25519), not only this implementation
